'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {create_ide_context} = require('../extension/ideContext');

class Emitter {
  listeners = new Set();
  event = listener => {
    this.listeners.add(listener);
    return {dispose:() => this.listeners.delete(listener)};
  };
  fire() { for (const listener of this.listeners) listener(); }
  dispose() { this.listeners.clear(); }
}

function target_data(folder) {
  const build = folder.uri + '/build';
  const file = build + '/CMakeCache.txt';
  return {
    snapshot:{folder, build, setup:{board:folder.name, cacheStatus:'current',canBuild:true,canConfigure:true},target:{generated:true}},
    evaluatedMethod:'west', app:'samples/hello_world', buildDir:'build', westDefault:true,
    rows:[{label:'CMakeCache.txt',description:'build/CMakeCache.txt',kind:'file',command:{command:'vscode.open',arguments:[file]}},
      {label:'Injected command',command:{command:'workbench.action.closeWindow'}},
      {label:'Debug runner',description:'pyocd',command:{command:'vscode.open',arguments:[build+'/zephyr/runners.yaml']}}]
  };
}

function fixture(t) {
  const folders = ['one','two'].map(name => ({name,uri:'file:///' + name}));
  const changed = new Emitter();
  const status = {visible:false,hide(){this.visible=false;},show(){this.visible=true;},dispose(){}};
  const calls = [], commands = new Map();
  const vscode = {EventEmitter:Emitter,l10n:{t:text=>text},StatusBarAlignment:{Left:1},workspace:{workspaceFolders:folders},
    window:{createStatusBarItem:()=>status},commands:{
      registerCommand:(id,fn)=>{commands.set(id,fn); return {dispose:()=>commands.delete(id)};},
      executeCommand:(...args)=>calls.push(args)
    }};
  const state = {folder:folders[0],active:false,count:0,inspect:async folder=>target_data(folder)};
  const provider = {folder:()=>state.folder, launch_profile:()=>({choices:[]}), onDidChangeTreeData:changed.event, detectedFolders:new Set(),
    ideTarget:folder=>{state.count++;return state.inspect(folder);}};
  const ide = create_ide_context(vscode,{},provider,{
    method:(_folder,west) => state.method || (west ? 'west' : 'CMake'),
    busy:build => state.active && build === state.folder.uri + '/build',
    openBuild:()=>calls.push(['build settings'])
  });
  t.after(()=>ide.dispose());
  return {ide,state,changed,status,provider,folders,calls,commands};
}

test('navigation is synchronous and never starts a target probe', async t => {
  const {ide,state,folders,provider,changed}=fixture(t);
  await ide.refresh();
  provider.detectedFolders.add(folders[1].uri);
  state.folder=folders[1];
  const nav=ide.navigation();
  assert.equal(nav.folder,folders[1].uri);
  assert.deepEqual(nav.folders,folders.map(folder=>({id:folder.uri,label:folder.name})));
  assert.equal(state.count,0);
  changed.fire();
  assert.notEqual(ide.navigation().revision,nav.revision);
  assert.equal((await ide.read()).revision,ide.navigation().revision);
  assert.equal(state.count,1);
});

test('status follows the selected Zephyr root, shares its snapshot, and reflects tasks without re-reading files',async t=>{
  const {ide,state,status,provider,folders,calls,commands} = fixture(t);
  await ide.refresh();
  assert.equal(status.visible,false);
  assert.equal(state.count,0);
  provider.detectedFolders.add(folders[0].uri);
  await ide.refresh();
  assert.equal(status.visible,true);
  assert.equal((await ide.read()).canBuild,true);
  state.active = true;
  await ide.refresh();
  assert.match(status.text,/sync~spin/);
  assert.equal((await ide.read()).state,'Task running');
  state.active = false;
  state.method = 'CMake';
  await ide.refresh();
  const model = await ide.read();
  assert.equal(model.canBuild,undefined);
  assert.equal(model.state,'Configuration detected');
  assert.equal(state.count,1);
  commands.get(status.command)();
  assert.deepEqual(calls,[['build settings']]);
  state.folder = folders[1];
  await ide.refresh();
  assert.equal(status.visible,false);
  ide.enter();
  await ide.refresh();
  assert.equal(status.visible,true);
  assert.equal((await ide.read()).board,'two');
});

test('a burst of status and sidebar requests computes one launch profile and releases it for the next refresh',async t=>{
  const {ide,state,provider}=fixture(t);
  await ide.refresh();
  provider.detectedFolders.add(state.folder.uri);
  let calls=0;
  provider.launch_profile=()=>({choices:[],selected:'profile-'+(++calls)});
  const readers=Array.from({length:31},()=>ide.read());
  await ide.refresh();
  const models=await Promise.all(readers);
  assert.equal(calls,1);
  assert.ok(models.every(model=>model.selectedLaunch==='profile-1'));
  state.active=true;
  const fresh=await ide.read();
  assert.equal(fresh.selectedLaunch,'profile-2');
  assert.equal(fresh.busy,true);
  assert.equal(state.count,1);
});

test('a transient build inspection failure is shared once and the next refresh can recover',async t=>{
  const {ide,state,provider,status}=fixture(t);
  await ide.refresh();
  provider.detectedFolders.add(state.folder.uri);
  const errors=t.mock.method(console,'error',()=>{});
  state.inspect=async()=>{throw Error('connection interrupted');};
  const [first,second]=await Promise.all([ide.read(),ide.read()]);
  assert.equal(first.state,'Unable to read build target');
  assert.equal(first.failed,true);
  assert.equal(second.state,first.state);
  assert.equal(state.count,1);
  assert.equal(errors.mock.callCount(),1);
  state.inspect=async folder=>target_data(folder);
  const [model]=await Promise.all([ide.read(),ide.refresh()]);
  assert.equal(model.state,'Ready to build');
  assert.match(status.text,/one/);
  assert.equal(state.count,2);
});

test('a late inspection cannot publish the previous folder or execute its file action',async t=>{
  const {ide,state,status,provider,folders,calls} = fixture(t);
  for (const folder of folders) provider.detectedFolders.add(folder.uri);
  let release;
  state.inspect = folder => new Promise(resolve=>{release=()=>resolve(target_data(folder));});
  const first = ide.read();
  state.folder = folders[1];
  state.inspect = async folder=>target_data(folder);
  await ide.refresh();
  release();
  const latest = await first;
  assert.equal(latest.board,'two');
  assert.match(status.text,/two/);
  const file = latest.rows[0];
  assert.equal(file.kind,'file');
  assert.equal(latest.rows[2].kind,undefined);
  assert.equal(latest.rows[2].value,'pyocd');
  await ide.open_row(file.id,folders[0].uri);
  await ide.open_row('workbench.action.closeWindow',folders[1].uri);
  assert.equal(latest.rows[1].action,undefined);
  assert.deepEqual(calls,[]);
  await ide.open_row(file.id,folders[1].uri);
  assert.deepEqual(calls,[['vscode.open','file:///two/build/CMakeCache.txt']]);
});

test('no cache or an incomplete configure never promises a ready build',async t=>{
  const {ide,state,changed,provider} = fixture(t);
  provider.detectedFolders.add(state.folder.uri);
  const data = target_data(state.folder);
  data.evaluatedMethod = undefined;
  data.snapshot.setup.cacheStatus = 'absent';
  state.inspect = async ()=>data;
  assert.equal((await ide.read()).state,'Configure this target first');
  data.snapshot.setup.board = '';
  data.snapshot.setup.projectBoard = true;
  data.snapshot.target.generated = false;
  changed.fire();
  assert.equal((await ide.read()).state,'Choose a board or configure to read the project BOARD');
  data.snapshot.setup.board = 'my_board';
  data.snapshot.setup.cacheStatus = 'current';
  data.snapshot.target.generated = false;
  changed.fire();
  assert.equal((await ide.read()).state,'Configure this target first');
  data.snapshot.setup.readiness = {build:['configureFailed']};
  changed.fire();
  assert.equal((await ide.read()).state,'Last configuration failed');
});
