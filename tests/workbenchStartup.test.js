'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const {test} = require('node:test');

class Emitter {
  listeners = new Set();
  event = listener => {
    this.listeners.add(listener);
    return {dispose:() => this.listeners.delete(listener)};
  };
  fire = value => Promise.all([...this.listeners].map(listener => listener(value)));
  dispose() { this.listeners.clear(); }
}

const idle = () => ({dispose() {}});
const uri = fsPath => ({fsPath, scheme:'file', toString:() => fsPath});
const joinPath = (root,...names) => uri(path.join(root.fsPath,...names));

function view() {
  const input = new Emitter(), visibility = new Emitter(), disposal = new Emitter(), messages = [];
  return {
    visible:true, onDidDispose:disposal.event, onDidChangeVisibility:visibility.event, onDidChangeViewState:visibility.event,
    webview:{onDidReceiveMessage:input.event, asWebviewUri:String, postMessage:async message => messages.push(message)},
    dispose:disposal.fire, send:input.fire, messages,
    reveal() { return this.show(true); },
    show(visible) { this.visible = visible; return visibility.fire({webviewPanel:this}); }
  };
}

// Exercise the real workbench registration, sidebar bridge and editor lifecycle.
// Count environment probes at their boundary without running west or inspecting a host SDK.
function setup(t) {
  const folder = {name:'Watch', uri:uri(path.resolve('watch'))}, build = joinPath(folder.uri, 'build');
  const context = {subscriptions:[], extensionUri:uri(path.resolve(__dirname,'../extension')),
    extension:{packageJSON:{displayName:'Zephyr View'}}, workspaceState:{get:(_, fallback) => fallback}};
  const refresh = new Emitter(), sidebar = view(), panels = [], probes = [], selections = [], tasks = [];
  const state = {app:'watch', sidebar, panels, probes, selections, tasks, refresh:refresh.fire,
    send:(action,id) => sidebar.send({action,id,folder:folder.uri.toString()})};
  const provider = {
    folder:() => folder, detectedFolders:new Set(), onDidChangeTreeData:idle, onDidRefreshTarget:refresh.event,
    launch_profile:() => ({choices:[]}), showSelection:s => selections.push(s?.setup.app),
    ideTarget:async () => ({snapshot:{folder,build,setup:{app:state.app},target:{}},app:state.app,rows:[]})
  };
  const api = {
    EventEmitter:Emitter, ConfigurationTarget:{Global:1}, ViewColumn:{Active:1}, StatusBarAlignment:{Left:1},
    Uri:{joinPath}, env:{language:'en'}, l10n:{t:text=>text},
    workspace:{isTrusted:true,workspaceFolders:[folder],registerTextDocumentContentProvider:idle,onDidChangeConfiguration:idle,
      getConfiguration:() => ({inspect:() => ({}),get:() => undefined})},
    window:{
      tabGroups:{onDidChangeTabs:idle,onDidChangeTabGroups:idle},showErrorMessage:message=>{
        if (!state.captureError) assert.fail(message);
        state.error=message;
      },
      createStatusBarItem:()=>({show() {},hide() {},dispose() {}}),
      registerWebviewViewProvider(_,bridge) { state.resolve = () => bridge.resolveWebviewView(sidebar); return idle(); },
      createWebviewPanel() { const panel = view(); panels.push(panel); return panel; }
    },
    commands:{registerCommand:idle},
    debug:{registerDebugAdapterTrackerFactory:idle,onDidStartDebugSession:idle,onDidTerminateDebugSession:idle,onDidChangeActiveDebugSession:idle},
    Task:class { constructor(definition) { this.definition = definition; } }, ProcessExecution:class {},
    TaskRevealKind:{}, TaskPanelKind:{}, tasks:{onDidEndTask:idle,onDidEndTaskProcess:idle,executeTask:task=>tasks.push(task)}
  };
  const mocks = {
    './workspace':{inspectWorkspace:async () => {
      const app = state.app;
      probes.push(app);
      if (state.captureError) throw Error('Unavailable build folder');
      await state.pending;
      return {folder,build,app,manifest:{projects:[]},tools:{},saved:{},target:{}};
    },buildFiles:async s=>state.files?.(s) ?? []},
    './workspaceLocations':{createDiscovery:()=>({apply:async()=>{},reset(){}})},
    './effectiveManifest':{createManifestResolver:()=>({resolve:async manifest=>manifest,clear(){}})},
    './environment':{resolve:()=>({}),compiler_choices:async(_,s)=>state.compiler?.(s) ?? [],variants:async()=>[]},
    './buildSetup':{
      taskEnvironment:()=>({}),applyLastConfigureResult() {},variables:async(_,s)=>state.variables?.(s) ?? [],
      describe:async (_,s)=>({app:s.app,readiness:{configure:[],build:[]},canBuild:true,
        plan:{executable:'cmake',configure:[],build:[]}})
    },
    './configurationFiles':{describeFiles:async()=>({})},
    './modules':{scope:()=>'',clearStatusCache(){},moduleBuildRecord:async()=>({modules:[]}),rows:async()=>[]}
  };
  const loader = Module._load, source = require.resolve('../extension/workbench');
  try {
    Module._load = function(name,parent,...rest) {
      if (name === 'vscode') return api;
      if (parent.filename === source && mocks[name]) return mocks[name];
      return loader.call(this,name,parent,...rest);
    };
    require(source).registerWorkbench(context,provider);
  } finally { Module._load = loader;delete require.cache[source]; }
  t.after(()=>context.subscriptions.forEach(subscription=>subscription.dispose()));
  state.resolve();
  return state;
}

test('build file inspection overlaps compiler discovery and publishes one coherent result',async t=>{
  const host=setup(t);
  await host.send('ready');
  await host.send('goBuild');
  const [panel]=host.panels;
  const pending=new Map();
  for (const name of ['files','compiler','variables'])
    host[name]=s=>new Promise(finish=>pending.set(name,{s,finish}));
  const load=panel.send({action:'ready'});
  for(let i=0;i<15 && pending.size<3;i++) await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pending.size,3);
  assert.equal(new Set([...pending.values()].map(job=>job.s)).size,1);
  pending.get('variables').finish(['defs']);
  pending.get('files').finish([uri('/app/src.c')]);
  for (let i=0;i<60 && !panel.messages.at(-1)?.targetProgress;i++)
    await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(panel.messages.at(-1).targetProgress,'compiler');
  assert.ok(!panel.messages.some(m=>m.page==='build'));
  pending.get('compiler').finish(['llvm']);
  await load;
  const built=panel.messages.filter(m=>m.page==='build');
  assert.equal(built.length,1);
  assert.deepEqual(built[0].files,['/app/src.c']);
  assert.deepEqual(built[0].compilerChoices,['llvm']);
  assert.deepEqual(built[0].buildVariables,['defs']);
});

test('late build discovery after switching pages cannot overwrite the visible page',async t=>{
  const host=setup(t);
  await host.send('ready');
  await host.send('goBuild');
  const [panel]=host.panels;
  let release;
  host.files=()=>new Promise(resolve=>{release=resolve;});
  host.compiler=()=>['clang'];
  const load=panel.send({action:'ready'});
  for(let i=0;i<15 && !release;i++) await new Promise(resolve=>setImmediate(resolve));
  await host.send('goWorkspace');
  const result=panel.messages.at(-1);
  assert.equal(result.page,'workspace');
  assert.equal(result.compilerChoices,undefined);
  release([]);
  await load;
  assert.equal(panel.messages.at(-1),result);
  assert.deepEqual(host.selections,['watch']);
});

for (const [action,page] of [['goWorkspace','workspace'],['goModules','modules']]) {
  test(page+' refreshes coalesce and hidden tabs do not repeat environment or board discovery',async t=>{
    const host=setup(t);
    await host.send('ready');
    await host.send(action);
    const [panel]=host.panels;
    await panel.send({action:'ready'});
    assert.equal(panel.messages.at(-1).page,page);
    assert.equal(panel.messages.at(-1).devicetree.detectionStatus,'selectBoard','sidebar needs board information');
    host.app='visible';
    await Promise.all(Array.from({length:10},()=>host.refresh()));
    assert.deepEqual(host.probes,['watch','visible']);
    let finish;
    host.app='pending';
    host.pending=new Promise(resolve=>{finish=resolve;});
    const pending=host.refresh();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(host.probes.at(-1),'pending');
    await panel.show(false);
    finish();
    await pending;
    host.app='hidden';
    for (let n=0;n<5;n++) await host.refresh();
    assert.deepEqual(host.probes,['watch','visible','pending']);
    assert.deepEqual(host.selections,['watch','visible']);
    host.app='latest';
    await panel.show(true);
    assert.deepEqual(host.probes,['watch','visible','pending','latest']);
    assert.equal(panel.messages.at(-1).app,'latest');
    await host.send('goBuild');
    assert.equal(panel.messages.at(-1).devicetree.detectionStatus,'selectBoard');
  });
}

test('late failure from a replaced view does not disturb a successful page',async t=>{
  const host=setup(t);
  await host.send('ready');
  await host.send('goBuild');
  const [panel]=host.panels;
  let fail;
  host.pending=new Promise((_,reject)=>{fail=reject;});
  const pending=panel.send({action:'ready'});
  await new Promise(resolve=>setImmediate(()=>setImmediate(resolve)));
  assert.deepEqual(host.probes,['watch']);
  host.pending=undefined;
  await host.send('goWorkspace');
  const current=panel.messages.at(-1);
  assert.equal(current.page,'workspace');
  fail(Error('Old target failed'));
  await pending;
  assert.equal(panel.messages.at(-1),current);
});

test('a failed initial target read stops the progress indicator and can be retried',async t=>{
  const host=setup(t);
  await host.send('ready');
  await host.send('goBuild');
  const [panel]=host.panels;
  host.captureError=true;
  await panel.send({action:'ready'});
  assert.match(host.error,/Unavailable build folder/);
  assert.equal(panel.messages.at(-1).targetLoadFailed,true);
  host.captureError=false;
  await panel.send({action:'refresh'});
  assert.equal(panel.messages.at(-1).app,'watch');
});

test('only slow refreshes announce the active destination, and later failures still allow retry',async t=>{
  const host=setup(t);
  await host.send('ready');
  await host.send('goBuild');
  const [panel]=host.panels;
  await panel.send({action:'ready'});
  assert.ok(!panel.messages.some(message=>message.targetProgress));
  let release;
  host.pending=new Promise(resolve=>{release=resolve;});
  const waiting=host.send('goWorkspace');
  for (let i=0;i<60 && !panel.messages.at(-1).targetProgress;i++)
    await new Promise(resolve=>setTimeout(resolve,15));
  const update=panel.messages.at(-1);
  assert.equal(update.destination,'workspace');
  assert.equal(update.targetProgress,'target');
  release();
  await waiting;
  const steps=panel.messages.filter(message=>message.version===update.version && message.targetProgress);
  assert.deepEqual(steps.map(message=>message.targetProgress),['target','manifest','tools','plan','board','contents']);
  assert.equal(panel.messages.at(-1).page,'workspace');
  host.captureError=true;
  await host.send('goModules');
  assert.ok(panel.messages.at(-1).targetLoadFailed);
  assert.equal(panel.messages.at(-1).destination,'modules');
  host.captureError=false;
  await panel.send({action:'refresh'});
  assert.equal(panel.messages.at(-1).page,'modules');
});

test('opening the sidebar leaves the editor alone, and hidden Build only probes for an explicit task', async t => {
  const host = setup(t);
  await host.send('ready');
  assert.equal(host.sidebar.messages.at(-1).snapshot.app,'watch');
  assert.equal(host.panels.length,0);
  await host.send('goBuild');
  assert.equal(host.panels.length,1);
  const [panel] = host.panels;
  await panel.send({action:'ready'});
  assert.deepEqual(host.probes,['watch']);
  assert.equal(panel.messages.at(-1).app,'watch');
  await panel.show(false);
  await panel.send({action:'build',version:panel.messages.at(-1).version});
  assert.equal(host.tasks.length,0);
  host.app = 'new';
  await host.refresh();
  await host.refresh();
  assert.deepEqual(host.probes,['watch']);
  await host.send('build');
  assert.deepEqual(host.probes,['watch','new']);
  assert.equal(host.tasks[0].definition.action,'build');
  assert.deepEqual(host.selections,['watch']);
  await panel.show(true);
  assert.deepEqual(host.selections,['watch','new']);
  assert.equal(panel.messages.at(-1).app,'new');
  let release;
  host.pending = new Promise(resolve=>{release=resolve;});
  host.app = 'stale';
  const pending = host.refresh();
  await panel.show(false);
  release();
  await pending;
  assert.deepEqual(host.selections,['watch','new']);
  assert.equal(panel.messages.at(-1).app,'new');
});
