'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const {test} = require('node:test');

test('Zephyr source trees, workspace roots and applications can activate before startup finishes', () => {
  const {activationEvents} = require('../extension/package.json');
  const markers = activationEvents.filter(event => event.startsWith('workspaceContains:'));
  for (const file of ['Kconfig.zephyr', 'zephyr/Kconfig.zephyr', 'prj.conf']) {
    assert.ok(markers.includes('workspaceContains:' + file), file);
  }
  assert.ok(markers.every(event => !event.includes('*')), 'no recursive scan on workspace open');
  assert.ok(!activationEvents.includes('*'), 'other projects do not need eager activation');
  assert.ok(activationEvents.includes('onStartupFinished'), 'retain detection for custom layouts');
});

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
const uri = fsPath => ({fsPath, path:fsPath, scheme:'file', toString:() => fsPath});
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
function setup(t, targetRead, language='en') {
  const location = require('../extension/package.json').l10n;
  const translations = language==='en' ? {} :
    require(path.resolve(__dirname,'../extension',location,'bundle.l10n.'+language+'.json'));
  const folder = {name:'Watch', uri:uri(path.resolve('watch'))}, build = joinPath(folder.uri, 'build');
  const context = {subscriptions:[], extensionUri:uri(path.resolve(__dirname,'../extension')),
    extension:{packageJSON:{displayName:'Zephyr View'}}, workspaceState:{get:(_, fallback) => fallback}};
  const refresh = new Emitter(), sidebar = view(), panels = [], probes = [], selections = [], tasks = [];
  const state = {app:'watch', folder, commands:[], sidebar, panels, probes, selections, tasks, refresh:refresh.fire,
    send:(action,id) => sidebar.send({action,id,folder:folder.uri.toString()})};
  const provider = {
    folder:() => state.folder, detectedFolders:new Set(), onDidChangeTreeData:idle, onDidRefreshTarget:refresh.event,
    launch_profile:() => ({choices:[]}), showSelection:s => selections.push(s?.setup.app),
    async ideTarget() {
      await targetRead;
      return {snapshot:{folder,build,setup:{app:state.app},target:{}},app:state.app,rows:[]};
    }
  };
  const api = {
    EventEmitter:Emitter, ConfigurationTarget:{Global:1}, ViewColumn:{Active:1}, StatusBarAlignment:{Left:1},
    Uri:{joinPath}, env:{language}, l10n:{t:text=>translations[text] ?? text},
    workspace:{isTrusted:true,workspaceFolders:[folder],registerTextDocumentContentProvider:idle,onDidChangeConfiguration:idle,
      getConfiguration:() => ({inspect:() => ({}),get:() => undefined})},
    window:{
      tabGroups:{onDidChangeTabs:idle,onDidChangeTabGroups:idle},showErrorMessage:message=>{
        if (!state.captureError) assert.fail(message);
        state.error=message;
      },
      createStatusBarItem:()=>state.status={show() {},hide() {},dispose() {}},
      createTreeView:()=>({visible:false,onDidChangeVisibility:idle,dispose() {}}),
      registerWebviewViewProvider(_,bridge) { state.resolve = () => bridge.resolveWebviewView(sidebar); return idle(); },
      createWebviewPanel() { const panel = view(); panels.push(panel); return panel; }
    },
    commands:{
      registerCommand(name, run) {
        if (name === 'zephyrWorkbench.showWorkspace') state.openWorkspace = run;
        return idle();
      },
      executeCommand:(...args)=>state.commands.push(args)
    },
    debug:{registerDebugAdapterTrackerFactory:idle,onDidStartDebugSession:idle,onDidTerminateDebugSession:idle,onDidChangeActiveDebugSession:idle},
    Task:class { constructor(definition) { this.definition = definition; } }, ProcessExecution:class {},
    TaskRevealKind:{}, TaskPanelKind:{}, tasks:{onDidEndTask:idle,onDidEndTaskProcess:idle,executeTask:task=>tasks.push(task)}
  };
  const mocks = {
    './windowsHostPaths':{readHostPaths:async()=>({}),invalidateHostPaths(){}},
    './hostProvision':{hostState:async()=>({hostDownloads:{ninja:{filename:'ninja.zip'}}})},
    './workspace':{applySdkHostTools:async()=>{},inspectWorkspace:async () => {
      const app = state.app;
      probes.push(app);
      if (state.captureError) throw Error(language==='en'?'无法读取构建目录':'Unavailable build folder');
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

for (const language of ['en','zh-cn']) {
  test(language+' localizes initial navigation, build status and stale project errors',async t=>{
    const zh=language==='zh-cn';
    const host=setup(t,undefined,language);
    await host.send('ready');
    const sidebar=host.sidebar.webview.html;
    assert.ok(sidebar.includes(zh?'正在读取构建目标…':'Reading build target…'));
    assert.ok(sidebar.includes(zh?'aria-label="目标操作"':'aria-label="Target actions"'));
    assert.equal(host.status.name,zh?'Zephyr View 构建目标':'Zephyr View build target');
    const state=host.sidebar.messages.at(-1).snapshot.state;
    assert.equal(state,zh?'请选择此应用使用的开发板':'Choose the board for this application');
    await host.send('goBuild');
    const [panel]=host.panels;
    const html=panel.webview.html;
    assert.ok(html.includes(zh?'请再次点击侧栏中的入口':'select the page again in the sidebar'));
    assert.ok(html.includes(zh?'aria-label="关闭"':'aria-label="Close"'));
    assert.ok(html.includes(zh?'aria-label="工作台外观"':'aria-label="Workbench appearance"'));
    if (!zh) assert.doesNotMatch(html.replace(/(?:href|src)="[^"]*"/g,''),/[\u4e00-\u9fff]/u);
    const diagnostics=t.mock.method(console,'error',()=>{});
    host.captureError=true;
    await panel.send({action:'ready'});
    assert.equal(host.error,'Zephyr View · '+(zh?'无法读取构建目标':'Unable to read build target'));
    assert.equal(diagnostics.mock.calls[0].arguments[1].message,zh?'Unavailable build folder':'无法读取构建目录');
    assert.equal(panel.messages.at(-1).targetLoadFailed,true);
    host.captureError=false;
    await panel.send({action:'refresh'});
    assert.equal(panel.messages.at(-1).app,'watch');
    await panel.send({action:'module',op:'inspect',request:7,scope:'replaced'});
    assert.deepEqual(panel.messages.at(-1),{reply:7,error:zh?'工程已切换，请在当前工程中重试。':
      'The selected project has changed. Retry in the current project.'});
  });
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
    assert.equal(panel.messages.at(-1).hostDownloads?.ninja?.filename,page==='workspace'?'ninja.zip':undefined);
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

test('only slow refreshes announce the active destination, and later failures still allow retry',async t=>{
  t.mock.method(console,'error',()=>{});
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

test('during a slow or failed refresh only visible page links can use the delivered target', async t => {
  t.mock.method(console,'error',()=>{});
  const host = setup(t);
  const file = uri('/watch/main.c');
  host.files = () => [file];
  await host.send('ready');
  await host.send('goBuild');
  const [panel] = host.panels;
  await panel.send({action:'ready'});
  const {version} = panel.messages.at(-1);
  const link = {action:'file', id:0, version};
  let finish;
  host.pending = new Promise(resolve => { finish = resolve; });
  const waiting = host.refresh();
  await new Promise(resolve => setImmediate(resolve));
  await panel.send(link);
  await panel.send({action:'showTerminal', version});
  await panel.send({action:'manageTrust', version});
  assert.deepEqual(host.commands, [
    ['vscode.open', file], ['workbench.action.terminal.focus'], ['workbench.trust.manage']
  ]);
  await panel.send({...link, version:version - 1});
  await panel.send({...link, version:version + 1});
  await panel.send({...link, id:1});
  await panel.send({action:'build', version});
  await panel.send({action:'build', version:version + 1});
  const folder = host.folder;
  host.folder = {uri:uri('/other')};
  await panel.send(link);
  host.folder = folder;
  assert.equal(host.commands.length, 3);
  assert.deepEqual(host.tasks, []);
  assert.deepEqual(host.probes, ['watch', 'watch']);
  host.files = () => [uri('/watch/new.c')];
  finish();
  await waiting;
  const next = panel.messages.at(-1).version;
  await panel.send(link);
  assert.equal(host.commands.length, 3);
  host.captureError = true;
  await host.send('goModules');
  assert.equal(panel.messages.at(-1).targetLoadFailed, true);
  await panel.send({...link, version:next});
  assert.equal(host.commands.at(-1)[1].fsPath, '/watch/new.c');
  await panel.send({action:'configure', version:next});
  assert.deepEqual(host.tasks, []);
  await panel.show(false);
  await panel.send({...link, version:next});
  assert.equal(host.commands.length, 4);
});

test('a failed delivery or late acknowledgement cannot remap displayed file indices', async t => {
  const host = setup(t);
  host.files = s => [uri('/' + s.app + '.c')];
  await host.send('ready');
  await host.send('goBuild');
  const [panel] = host.panels;
  await panel.send({action:'ready'});
  const link = {action:'file', id:0, version:panel.messages.at(-1).version};
  const post = panel.webview.postMessage;
  panel.webview.postMessage = async () => false;
  host.app = 'not-delivered';
  await host.refresh();
  await panel.send(link);
  assert.equal(host.commands.at(-1)[1].fsPath, '/watch.c');
  let acknowledge;
  panel.webview.postMessage = message => {
    post(message);
    return new Promise(resolve => { acknowledge = resolve; });
  };
  const waiting = host.refresh();
  for (let i = 0; i < 15 && !acknowledge; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(acknowledge);
  const delayed = panel.messages.at(-1).version;
  panel.webview.postMessage = post;
  host.app = 'new';
  await host.refresh();
  const newest = panel.messages.at(-1).version;
  acknowledge(true);
  await waiting;
  await panel.send({...link, version:delayed});
  await panel.send({...link, version:newest});
  assert.deepEqual(host.commands.map(([, file]) => file.fsPath), ['/watch.c', '/new.c']);
});

test('the native Workspace command opens before sidebar ready and reuses a working editor after diagnostics', async t => {
  const host = setup(t);
  await host.openWorkspace();
  const [panel] = host.panels;
  await panel.send({action:'ready'});
  assert.equal(panel.messages.at(-1).page, 'workspace');
  const document = panel.webview.html;
  await panel.show(false);
  await panel.show(true);
  await host.send('ready');
  await host.send('goBuild');
  assert.equal(panel.messages.at(-1).page, 'build');
  await host.openWorkspace();
  assert.equal(panel.messages.at(-1).page, 'workspace');
  assert.equal(panel.webview.html, document);
  assert.equal(host.panels.length, 1);
});

test('reopening an interrupted workbench retries startup and only sends the latest page', async t => {
  const host = setup(t);
  await host.send('ready');
  await host.send('goBuild');
  const [panel] = host.panels;
  const interrupted = panel.webview.html;
  await panel.show(false);
  await panel.show(true);
  assert.equal(panel.webview.html, interrupted, 'passive visibility must not restart the document');
  await host.send('goWorkspace');
  assert.notEqual(panel.webview.html, interrupted);
  const post = panel.webview.postMessage;
  let attempts = 0;
  panel.webview.postMessage = async data => data.page && ++attempts === 1 ? false : post(data);
  await panel.send({action:'ready'});
  assert.equal(panel.messages.at(-1).page, 'workspace');
  assert.equal(attempts, 2);
  assert.equal(host.panels.length, 1);
  assert.equal(host.probes.length, 1);
});

test('guides, Build and Workspace open while the first sidebar target is unresolved', async t => {
  const gate = Promise.withResolvers();
  const host = setup(t, gate.promise);
  const loading = host.send('ready');
  await host.send('guide');
  await host.send('searchManual');
  assert.deepEqual(host.commands,[['zephyrWorkbench.gettingStarted'],['zephyrWorkbench.searchManual']]);
  await host.send('build');
  assert.equal(host.probes.length,0);
  await host.send('goBuild');
  const [panel] = host.panels;
  await panel.send({action:'ready'});
  assert.equal(panel.messages.at(-1).page,'build');
  await host.send('goWorkspace');
  assert.equal(panel.messages.at(-1).page,'workspace');
  assert.equal(host.sidebar.messages.at(-1).snapshot.pending,true);
  gate.resolve();
  await loading;
  assert.equal(host.sidebar.messages.at(-1).snapshot.app,'watch');
  assert.equal(panel.messages.at(-1).page,'workspace');
  assert.equal(host.tasks.length,0);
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
