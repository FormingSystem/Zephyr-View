'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

function uri(file) {
  const fsPath = path.normalize(file);
  return {scheme:'file',fsPath,path:fsPath.split(path.sep).join('/'),toString:() => fsPath};
}

class Emitter {
  constructor() {
    this.handlers = [];
    this.event = callback => { this.handlers.push(callback); return {dispose() {}}; };
  }
  fire(value) { this.handlers.forEach(callback => callback(value)); }
}

const editorChanged = new Emitter(), sessionChanged = new Emitter(), sessionStarted=new Emitter();
const commands = new Map(), launches = [];
const ignore = () => ({dispose() {}});
const vscode = {
  EventEmitter:Emitter, TreeItem:class {constructor(label){this.label=label;}}, ThemeIcon:class {},
  Uri:{file:uri, parse:uri, joinPath:(base,...parts)=>uri(path.join(base.fsPath,...parts))},
  FileType:{File:1,Directory:2}, l10n:{t:(text,...args)=>text.replace(/\{(\d+)\}/g,(_,index)=>args[index])},
  commands:{registerCommand:(id,run)=>commands.set(id,run),executeCommand:async()=>{}},
  languages:{registerCodeLensProvider:ignore},
  window:{onDidChangeActiveTextEditor:editorChanged.event,registerTreeDataProvider:ignore,registerCustomEditorProvider:ignore},
  debug:{onDidChangeActiveDebugSession:sessionChanged.event,onDidStartDebugSession:sessionStarted.event,onDidTerminateDebugSession:ignore,
    startDebugging:(folder,name)=>launches.push([folder.name,name])},
  workspace:{
    getWorkspaceFolder(file) {
      return this.workspaceFolders.find(folder => file.fsPath.startsWith(folder.uri.fsPath+path.sep));
    },
    getConfiguration(section,folder) {
      return {get:(name,otherwise)=>section==='launch' && name==='configurations'
        ? [{type:'cortex-debug',request:'launch',name:'launch '+path.basename(folder.fsPath)}] : otherwise};
    },
    asRelativePath:file=>file.fsPath, onDidChangeWorkspaceFolders:ignore, onDidCloseTextDocument:ignore,
    onDidChangeConfiguration:ignore,
    createFileSystemWatcher:()=>({onDidCreate:ignore,onDidChange:ignore,onDidDelete:ignore}),
    fs:{
      async readFile(file) {
        try {return await fs.readFile(file.fsPath);}
        catch(error) {if(error.code==='ENOENT')error.code='FileNotFound';throw error;}
      },
      async stat(file) {
        const stat=await fs.stat(file.fsPath);
        return {type:stat.isFile()?1:2,mtime:stat.mtimeMs};
      }
    }
  }
};

let activate,automatic_configuration,qemu_directories;
const loader=Module._load;
try {
  Module._load=function(name,parent,...rest) {
    if(name==='vscode')return vscode;
    if(name==='./workbench' && parent.filename===require.resolve('../extension/extension'))return {registerWorkbench(){}};
    // A real west workspace may contain the repository's .cache. Isolate the fixture's parent.
    if(name==='./westWorkspace' && parent.filename===require.resolve('../extension/workspace')) {
      const west=loader.call(this,name,parent,...rest);
      return {...west,async westTopdir(folder) {
        const root=await west.westTopdir(folder);
        if (root && path.relative(os.tmpdir(),root).split(path.sep)[0].startsWith('zephyr-workspace-roots-')) return root;
      }};
    }
    return loader.call(this,name,parent,...rest);
  };
  ({activate}=require('../extension/extension'));
  ({automatic_configuration,qemu_directories}=require('../extension/automatic_debug'));
} finally {Module._load=loader;}

async function automaticTarget(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-arm-debug-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const binary=async name=>{
    const file=path.join(root,name+(process.platform==='win32'?'.exe':''));
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,'tool',{mode:0o755});
    return file;
  };
  const host=await binary('host/gdb'),qemu=await binary('host/qemu-system-arm');
  const cross='arm-zephyr-eabi/bin/arm-zephyr-eabi-gdb';
  const sdk=await binary('current/gnu/'+cross);
  await binary('other/gnu/'+cross);
  const buildDir=uri(path.join(root,'build'));
  await fs.mkdir(path.join(buildDir.fsPath,'zephyr'),{recursive:true});
  const header=Buffer.alloc(20);
  header.set([0x7f,69,76,70,1,1]);header.writeUInt16LE(40,18);
  await fs.writeFile(path.join(buildDir.fsPath,'zephyr','zephyr.elf'),header);
  const cache=new Map([['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','llvm'],
    ['CMAKE_GDB',host],['QEMU',qemu],['Zephyr-sdk_DIR',path.join(root,'current','cmake')],
    ['ZEPHYR_SDK_INSTALL_DIR',path.join(root,'other')]]);
  const target={buildDir,cache,generated:true,board:'mps2/an386',runnerData:{config:{gdb:host}}};
  const configure=(environment,inventory)=>automatic_configuration(vscode,{},{
    target,environment,setup:{app:root,cacheStatus:'current'},...inventory
  });
  return {root,target,cache,configure,binary,host,qemu,sdk,cross};
}

test('ARM automatic debug resolves LLVM host gdb against the configured SDK and respects explicit tools',async t=>{
  const {target,cache,configure,binary,host,sdk,cross}=await automaticTarget(t);
  const debuggerPath=async()=> (await configure()).gdbPath;
  assert.equal(await debuggerPath(),sdk);
  target.commandDefinitions=['CMAKE_GDB'];
  assert.equal(await debuggerPath(),host,'an explicit -D definition wins');
  const python=await binary('current/gnu/'+cross+'-py');
  cache.set('CMAKE_GDB',python);
  assert.equal(await debuggerPath(),python,'a stale runner cannot override -DCMAKE_GDB');
  target.runnerData.config.gdb=python;
  assert.equal(await debuggerPath(),python,'an explicit Python GDB must not be replaced by plain GDB');
  await fs.unlink(python);
  await assert.rejects(debuggerPath,/CMAKE_GDB is unavailable/);
  cache.set('CMAKE_GDB',host);
  target.commandDefinitions=[];
  assert.equal(await debuggerPath(),sdk,'automatic discovery can still prefer the plain sibling');
  const multi=await binary('host/gdb-multiarch');
  target.runnerData.config.gdb=multi;
  assert.equal(await debuggerPath(),multi);
  delete target.runnerData.config.gdb;
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','cross-compile');
  assert.equal(await debuggerPath(),host);
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','zephyr');
  await fs.unlink(sdk);
  assert.equal(await debuggerPath(),host,'never pick a GDB from another installation');
  cache.set('CMAKE_GDB','CMAKE_GDB-NOTFOUND');
  const legacy=await binary('current/'+cross);
  assert.equal(await debuggerPath(),legacy);
});

test('IAR and ArmClang images can reuse their own SDK debugger without launching a vendor mdb',async t=>{
  const {root,target,cache,configure,binary,sdk,host}=await automaticTarget(t);
  const mdb=await binary('armclang/bin/mdb');
  const multi=await binary('tools/gdb-multiarch');
  const missing=path.join(root,'uninstalled','arm-zephyr-eabi-gdb');
  const debuggerPath=async()=> (await configure()).gdbPath;
  cache.delete('TOOLCHAIN_VARIANT_COMPILER');
  for (const [variant,recorded] of [['iar','CMAKE_GDB-NOTFOUND'],['armclang',mdb]]) {
    cache.set('ZEPHYR_TOOLCHAIN_VARIANT',variant);
    cache.set('CMAKE_GDB',recorded);
    target.runnerData.config.gdb=recorded;
    assert.equal(await debuggerPath(),sdk);
    target.runnerData.config.gdb=host;
    assert.equal(await debuggerPath(),sdk,'a native host gdb is not preferred over SDK ARM GDB');
    target.runnerData.config.gdb=multi;
    assert.equal(await debuggerPath(),multi,'keep a recorded multiarch debugger');
    target.runnerData.config.gdb=missing;
    cache.set('CMAKE_GDB',multi);
    assert.equal(await debuggerPath(),multi,'recover the cached debugger after a runner moves');
    cache.set('CMAKE_GDB',missing);
    target.commandDefinitions=['CMAKE_GDB'];
    await assert.rejects(debuggerPath,/CMAKE_GDB is unavailable/);
    target.commandDefinitions=[];
  }
  await fs.unlink(sdk);
  cache.set('CMAKE_GDB',mdb);
  await assert.rejects(debuggerPath,/-DCMAKE_GDB/,'do not launch mdb or use a different SDK');
});

test('automatic ARM debugging recovers missing runner metadata from the image cross-toolchain',async t=>{
  const {root,target,cache,configure,binary,sdk,host}=await automaticTarget(t);
  const debuggerPath=async()=> (await configure({PATH:path.dirname(host)})).gdbPath;
  cache.delete('TOOLCHAIN_VARIANT_COMPILER');
  assert.equal(await debuggerPath(),sdk,'Zephyr GCC should also prefer its SDK over a host-only GDB');
  cache.set('CMAKE_GDB','CMAKE_GDB-NOTFOUND');
  target.runnerData.config.gdb=path.join(root,'moved','arm-none-eabi-gdb');
  assert.equal(await debuggerPath(),sdk);

  const arm=await binary('Arm GNU/bin/arm-none-eabi-gdb');
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','gnuarmemb');
  cache.set('GNUARMEMB_TOOLCHAIN_PATH',path.join(root,'Arm GNU'));
  assert.equal(await debuggerPath(),arm,'the emulator SDK does not own the GNU Arm toolchain');
  cache.delete('GNUARMEMB_TOOLCHAIN_PATH');
  cache.set('CMAKE_C_COMPILER',await binary('Arm GNU/bin/arm-none-eabi-gcc'));
  assert.equal(await debuggerPath(),arm);

  const prefix='arm-custom-eabi-';
  const cross=await binary('cross tools/bin/'+prefix+'gdb');
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','cross-compile');
  cache.set('CROSS_COMPILE',path.join(root,'cross tools/bin',prefix));
  assert.equal(await debuggerPath(),cross);
  cache.set('CROSS_COMPILE',prefix);
  await assert.rejects(debuggerPath,/ARM GDB/,'never infer a different prefix or use PATH');
  cache.set('CMAKE_C_COMPILER',await binary('cross tools/bin/'+prefix+'gcc-14.1'));
  assert.equal(await debuggerPath(),cross,'resolve a relative prefix only beside its matching compiler');
  target.commandDefinitions=['CMAKE_GDB'];
  await assert.rejects(debuggerPath,/CMAKE_GDB is unavailable/);
  target.commandDefinitions=[];
  const multi=await binary('custom/gdb-multiarch');
  cache.set('CMAKE_GDB',multi);
  assert.equal(await debuggerPath(),multi);
  cache.set('CMAKE_GDB',host);
  assert.equal(await debuggerPath(),cross);
  await fs.unlink(cross);
  assert.equal(await debuggerPath(),host,'a later launch sees an uninstalled tool');
});

test('an SDK parent or absent package path resolves from image-specific ARM binutils for GDB and QEMU',async t=>{
  const {root,target,cache,configure,binary,sdk,cross}=await automaticTarget(t);
  cache.delete('Zephyr-sdk_DIR');
  cache.delete('ZEPHYR_SDK_INSTALL_DIR');
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','iar');
  cache.set('CMAKE_GDB','CMAKE_GDB-NOTFOUND');
  delete target.runnerData.config.gdb;
  cache.delete('QEMU');
  const emulator=await binary(path.join(path.relative(root,qemu_directories(path.join(root,'current'))[0]),'qemu-system-arm'));
  cache.set('CMAKE_OBJCOPY',await binary('current/gnu/arm-zephyr-eabi/bin/arm-zephyr-eabi-objcopy'));
  const active=async()=>{const config=await configure({PATH:''});return [config.gdbPath,config.serverpath];};
  assert.deepEqual(await active(),[sdk,emulator]);
  cache.set('ZEPHYR_SDK_INSTALL_DIR',root);
  assert.deepEqual(await active(),[sdk,emulator],'do not pick the other SDK under the same parent');
  const other=path.join(root,'other');
  cache.set('ZEPHYR_SDK_INSTALL_DIR',other);
  await assert.rejects(active,/qemu-system-arm/,'a stale object tool outside the configured root is ignored');
  cache.set('ZEPHYR_SDK_INSTALL_DIR',root);
  cache.set('Zephyr-sdk_DIR',path.join(other,'cmake'));
  await assert.rejects(active,/qemu-system-arm/,'the resolved package remains authoritative');
  cache.delete('Zephyr-sdk_DIR');
  cache.delete('CMAKE_OBJCOPY');
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','zephyr');
  cache.set('CMAKE_C_COMPILER',await binary('current/arm-zephyr-eabi/bin/arm-zephyr-eabi-gcc'));
  await fs.unlink(sdk);
  const legacy=await binary('current/'+cross);
  assert.deepEqual(await active(),[legacy,emulator]);
  cache.set('CMAKE_C_COMPILER',await binary('current/arm-zephyr-eabi/bin/gcc'));
  await assert.rejects(active,/ARM GDB/,'plain host compiler is not evidence of SDK ownership');
});

test('qualified Zephyr families and split LLVM metadata use the image SDK, not host tools',async t=>{
  const {root,cache,configure,binary,host,sdk}=await automaticTarget(t);
  const active=async()=>configure({PATH:''});
  for (const variant of ['zephyr/gnu','zephyr/llvm']) {
    cache.set('ZEPHYR_TOOLCHAIN_VARIANT',variant);
    assert.equal((await active()).gdbPath,sdk);
  }
  cache.delete('Zephyr-sdk_DIR');
  cache.delete('ZEPHYR_SDK_INSTALL_DIR');
  cache.set('CMAKE_C_COMPILER',await binary('current/llvm/bin/clang'));
  assert.equal((await active()).gdbPath,host,'plain LLVM is not evidence of a Zephyr SDK');
  await fs.writeFile(path.join(root,'current/sdk_version'),'1.0.1\n');
  cache.set('TOOLCHAIN_VARIANT_COMPILER','gnu');
  assert.equal((await active()).gdbPath,sdk,'the qualified variant wins over a stale family');
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','zephyr/gnu');
  assert.equal((await active()).gdbPath,host,'a stale Clang path does not identify a GNU SDK');
  cache.set('ZEPHYR_TOOLCHAIN_VARIANT','zephyr');
  cache.set('TOOLCHAIN_VARIANT_COMPILER','llvm');
  cache.set('ZEPHYR_SDK_INSTALL_DIR',root);
  cache.delete('QEMU');
  const emulator=await binary(path.join(path.relative(root,qemu_directories(path.join(root,'current'))[0]),'qemu-system-arm'));
  const resolved=await active();
  assert.equal(resolved.gdbPath,sdk);
  assert.equal(resolved.serverpath,emulator);
  cache.set('ZEPHYR_SDK_INSTALL_DIR',path.join(root,'other'));
  await assert.rejects(active,/qemu-system-arm/,'do not use the compiler outside the selected SDK');
});

test('ARM emulator discovery matches current and legacy host tool directories',()=>{
  const sdk=path.resolve('sdk');
  assert.deepEqual(qemu_directories(sdk,'win32'),[path.join(sdk,'hosttools/qemu')]);
  assert.deepEqual(qemu_directories(sdk,'darwin'),[path.join(sdk,'hosttools/usr/bin')]);
  for (const machine of ['x86_64','aarch64']) {
    const folder='sysroots/'+machine+'-pokysdk-linux/usr/bin';
    assert.deepEqual(qemu_directories(sdk,'linux',machine),[path.join(sdk,'hosttools',folder),path.join(sdk,folder)]);
  }
});

test('automatic debug reuses SDK inventory only for the selected image and respects QEMU overrides',async t=>{
  const {root,cache,configure,binary,qemu}=await automaticTarget(t);
  const installed=await binary('current/hosttools/bin/qemu-system-arm');
  const inventory={sdkRoot:path.join(root,'current'),sdkTools:{'qemu-system-arm':installed}};
  const server=async (env={PATH:''})=>(await configure(env,inventory)).serverpath;
  assert.equal(await server(),qemu);
  cache.delete('QEMU');
  assert.equal(await server(),installed);
  await assert.rejects(server({QEMU_BIN_PATH:path.join(root,'missing')}),/QEMU_BIN_PATH/);
  inventory.sdkRoot=path.join(root,'other');
  await assert.rejects(server(),/qemu-system-arm/);
});

test('automatic debug respects QEMU overrides and recovers from a stale probe in the configured SDK',async t=>{
  const {root,target,cache,configure,binary,qemu}=await automaticTarget(t);
  const environment={PATH:path.dirname(qemu),QEMU_BIN_PATH:path.join(root,'missing')};
  const server=async()=> (await configure(environment)).serverpath;
  const relative=path.relative(root,qemu_directories(path.join(root,'current'))[0]);
  const installed=await binary(path.join(relative,'qemu-system-arm'));
  assert.equal(await server(),qemu,'a valid recorded program wins before discovery');
  cache.set('QEMU',path.join(root,'missing','qemu-system-arm'));
  target.commandDefinitions=['QEMU'];
  await assert.rejects(server,/-DQEMU/);
  target.commandDefinitions=[];
  await assert.rejects(server,/QEMU_BIN_PATH/);
  const alternate=await binary('chosen tools/qemu-system-arm');
  environment.QEMU_BIN_PATH+=';'+path.dirname(alternate);
  assert.equal(await server(),alternate,'an explicit directory overrides the SDK and PATH');
  delete environment.QEMU_BIN_PATH;
  assert.equal(await server(),installed,'recover in the package that supplied the target');
  await fs.unlink(installed);
  assert.equal(await server(),qemu,'a later probe sees a removal and searches the supplied PATH');
});

async function makeFolder(root,name) {
  const directory=path.join(root,name),build=path.join(directory,'build');
  await fs.mkdir(path.join(build,'zephyr'),{recursive:true});
  await Promise.all([
    fs.writeFile(path.join(directory,'prj.conf'),''),
    fs.writeFile(path.join(build,'CMakeCache.txt'),['APPLICATION_SOURCE_DIR:PATH='+directory,
      'CACHED_BOARD:STRING=board_'+name,'CMAKE_GENERATOR:INTERNAL=Ninja','CMAKE_CACHEFILE_DIR:INTERNAL='+build].join('\n')),
    fs.writeFile(path.join(build,'build.ninja'),''),
    fs.writeFile(path.join(build,'zephyr','runners.yaml'),'debug-runner: runner_'+name)
  ]);
  return {uri:uri(directory),name};
}

async function setup(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-workspace-roots-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const [a,b]=await Promise.all(['A','B'].map(name=>makeFolder(directory,name)));
  vscode.workspace.workspaceFolders=[a,b];
  vscode.window.activeTextEditor=undefined;
  vscode.debug.activeDebugSession=undefined;
  launches.length=0;
  editorChanged.handlers.length=sessionChanged.handlers.length=sessionStarted.handlers.length=0;
  const saved=new Map();
  const state={get:(key,fallback)=>saved.has(key)?saved.get(key):fallback,update:(key,value)=>saved.set(key,value)};
  const {target}=activate({subscriptions:[],workspaceState:state,extensionUri:uri(directory)});
  const row=async name=>(await target.getChildren()).find(item=>item.label===name);
  const edit=folder=>editorChanged.fire(folder && {document:{uri:uri(path.join(folder.uri.fsPath,'main.c'))}});
  const debug=session=>{vscode.debug.activeDebugSession=session;sessionChanged.fire(session);};
  return {a,b,target,row,edit,debug,saved,directory};
}

test('build metadata bursts invalidate immediately and probe each workspace only once',async t=>{
  const created=new Emitter(),changed=new Emitter(),deleted=new Emitter();
  const watch=vscode.workspace.createFileSystemWatcher;
  t.mock.method(vscode.workspace,'createFileSystemWatcher',pattern=>
    typeof pattern==='string' && pattern.includes('runners.yaml')
      ? {onDidCreate:created.event,onDidChange:changed.event,onDidDelete:deleted.event}
      : watch(pattern));
  const {target}=await setup(t);
  await target.refresh();
  const stats=t.mock.method(vscode.workspace.fs,'stat');
  const notifications=[];
  target.onDidRefreshTarget(rescan=>notifications.push(rescan));
  const detected=new Promise(resolve=>target.onDidRefreshTarget(resolve));
  target.ideTargetCache={};
  target.workbenchSnapshot={};
  for(let i=0;i<4;i++){
    created.fire();
    changed.fire();
    deleted.fire();
  }
  assert.equal(target.ideTargetCache,undefined);
  assert.equal(target.workbenchSnapshot,undefined);
  await detected;
  assert.equal(stats.mock.callCount(),2);
  assert.deepEqual(notifications,[false]);

  const stale=target.refresh(true);
  changed.fire();
  await stale;
  assert.deepEqual(notifications,[false]);
  await target.refresh();
  assert.equal(target.fileRefreshTimer,undefined);
  assert.deepEqual(notifications,[false,true]);
  deleted.fire();
  for(const item of target.context.subscriptions) item?.dispose?.();
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(stats.mock.callCount(),6);
  assert.deepEqual(notifications,[false,true]);
});

test('concurrent target readers share only an in-flight snapshot of the same workspace and build',async t=>{
  const {target,a,b}=await setup(t);
  await target.refresh();
  const build=await target.buildDir(a);
  const reads=t.mock.method(vscode.workspace.fs,'readFile');
  const count=name=>reads.mock.calls.filter(call=>path.basename(call.arguments[0].fsPath)===name).length;
  const [tree,ide,snapshot]=await Promise.all([target.getChildren(),target.ideTarget(a),target.targetSnapshot(a,build)]);
  assert.equal(tree.find(row=>row.label==='Debug runner').description,'runner_A');
  assert.deepEqual(['CMakeCache.txt','runners.yaml','build_info.yml'].map(count),[1,1,1]);
  assert.equal(ide.snapshot,snapshot);
  await fs.writeFile(path.join(build.fsPath,'zephyr','runners.yaml'),'debug-runner: updated');
  const [fresh,other,image]=await Promise.all([target.targetSnapshot(a,build),
    target.targetSnapshot(b,build),target.targetSnapshot(b,uri(path.join(build.fsPath,'image')))]);
  assert.equal(fresh.target.runner,'updated');
  assert.equal(other.folder,b);
  assert.equal(image.target.runner,undefined);
  assert.equal(count('CMakeCache.txt'),4);
});

test('a replaced or failed target inspection cannot evict the next read or poison a retry',async t=>{
  const {target,a}=await setup(t);
  await target.refresh();
  const build=await target.buildDir(a);
  const readFile=vscode.workspace.fs.readFile;
  const pending=[];
  t.mock.method(vscode.workspace.fs,'readFile',file=>
    path.basename(file.fsPath)==='CMakeCache.txt' ? new Promise((resolve,reject)=>pending.push({resolve,reject})) : readFile(file));
  const stale=target.targetSnapshot(a,build);
  await target.refresh();
  const fresh=target.targetSnapshot(a,build);
  assert.equal(pending.length,2);
  pending[0].reject(new Error('old target'));
  await assert.rejects(stale,/old target/);
  const shared=target.targetSnapshot(a,build);
  assert.equal(pending.length,2);
  pending[1].resolve('');
  assert.equal(await fresh,await shared);
  const failed=target.ideTarget(a);
  await new Promise(resolve=>setImmediate(resolve));
  pending[2].reject(new Error('transient failure'));
  await assert.rejects(failed,/transient failure/);
  const retry=target.ideTarget(a);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pending.length,4);
  pending[3].resolve('');
  assert.equal((await retry).snapshot.folder,a);
});

test('an editor, explicit root selection, and scoped debug sessions own the target across focus changes',async t=>{
  const {a,b,row,edit,debug,directory}=await setup(t);
  assert.equal((await row('Application')).description,'Current directory');
  assert.equal((await row('Refresh debug target')).command.command,'zephyrWorkbench.refresh');
  edit(b);
  edit(undefined);
  edit({uri:uri(path.join(directory,'outside'))});
  assert.equal((await row('Workspace folder')).description,'B');
  assert.equal((await row('Debug runner')).description,'runner_B');
  vscode.window.showWorkspaceFolderPick=async()=>a;
  await commands.get((await row('Workspace folder')).command.command)();
  assert.equal((await row('Workspace folder')).description,'A');
  const executable=path.join(b.uri.fsPath,'build','zephyr','zephyr.elf');
  debug({name:'B session',configuration:{executable},workspaceFolder:b});
  assert.equal((await row('Debug session')).description,'B session');
  edit(a);
  assert.equal((await row('Debug session')).description,'Idle');
  assert.equal((await row('Build directory')).description,a.uri.path+'/build');
  assert.equal((await row('Workspace folder')).tooltip,a.uri.path);
  const cache=await row('CMakeCache.txt');
  assert.equal(cache.description,a.uri.path+'/build/CMakeCache.txt');
  assert.equal(cache.command.arguments[0].fsPath,path.join(a.uri.fsPath,'build','CMakeCache.txt'));
  debug({name:'Unscoped session',configuration:{executable}});
  debug(undefined);
  assert.equal((await row('Workspace folder')).description,'A');
  vscode.window.showQuickPick=()=>assert.fail('A single launch configuration must start directly');
  await commands.get('zephyrWorkbench.launch')();
  assert.deepEqual(launches,[['A','launch A']]);
  const originalConfig=vscode.workspace.getConfiguration;
  t.after(()=>{vscode.workspace.getConfiguration=originalConfig;});
  vscode.workspace.getConfiguration=(section,uri)=>section==='launch'?{get:(key,otherwise)=>key==='configurations'?
    [{name:'M4',type:'cortex-debug',request:'launch'},{name:'M0',type:'cortex-debug',request:'attach'}]:otherwise}:originalConfig(section,uri);
  vscode.window.showQuickPick=async options=>{edit(b);return options[0];};
  await commands.get('zephyrWorkbench.launch')();
  assert.equal(launches.length,1);
});

test('the IDE selector persists only open folders and shares the native target rows',async t=>{
  const {a,b,target,saved,directory}=await setup(t);
  assert.equal(await target.selectWorkspace(uri(path.join(directory,'outside')).toString()),false);
  assert.equal(target.folder(),a);
  assert.equal(await target.selectWorkspace(b.uri.toString()),true);
  assert.equal(saved.get('debug.workspaceFolder'),b.uri.toString());
  const state=await target.ideTarget(b);
  assert.equal(state.snapshot.setup.board,'board_B');
  assert.equal(state.westDefault,false);
  assert.equal(state.app,'Current directory');
  assert.equal(state.rows.some(row=>row.label==='Application'),false);
  const runner = state.rows.find(row=>row.label==='Debug runner');
  assert.equal(runner.description,'runner_B');
  assert.equal(runner.kind,undefined);
  assert.equal(runner.command.command,'vscode.open');
  assert.equal(state.rows.find(row=>row.label==='CMakeCache.txt').kind,'file');
  await fs.mkdir(path.join(b.uri.fsPath,'.west'));
  await fs.writeFile(path.join(b.uri.fsPath,'.west','config'),'[manifest]\npath = .\n');
  await fs.writeFile(path.join(b.uri.fsPath,'west.yml'),'manifest: {projects: []}\n');
  await target.refresh();
  assert.equal((await target.ideTarget(b)).westDefault,true);
});

async function studioSelection(t) {
  const {selected_application}=require('../extension/studio_application_target');
  const {a,b,target,saved}=await setup(t);
  await target.refresh();
  const app=path.join(a.uri.fsPath,'apps','watch'),other=path.join(a.uri.fsPath,'other');
  await fs.mkdir(app,{recursive:true});
  await fs.mkdir(other);
  const file=path.join(a.uri.fsPath,'build','CMakeCache.txt');
  const original=await fs.readFile(file,'utf8');
  await fs.writeFile(file,original.replace('APPLICATION_SOURCE_DIR:PATH='+a.uri.fsPath,'APPLICATION_SOURCE_DIR:PATH='+app));
  const selected=folder=>selected_application(vscode,folder,target,target.context);
  return {a,b,target,saved,app,other,selected,file};
}

test('Studio can open the sidebar build application before opening Build, without overriding a later selection',async t=>{
  const {a,b,target,saved,app,other,selected}=await studioSelection(t);
  const info=await target.ideTarget(a);
  assert.equal(info.snapshot.setup.app,app);
  assert.equal((await selected(a))?.fsPath,app);
  assert.equal(await selected(b),undefined);
  saved.set('buildSetup.app:'+a.uri.toString(),other);
  assert.equal((await selected(a))?.fsPath,other);
  saved.delete('buildSetup.app:'+a.uri.toString());
  await fs.unlink(path.join(a.uri.fsPath,'build','build.ninja'));
  await target.refresh();
  await target.ideTarget(a);
  assert.equal(await selected(a),undefined);
});

test('Studio can start alone or during a slow sidebar read, sharing one build snapshot',async t=>{
  const {a,b,target,app,selected}=await studioSelection(t);
  const snapshots=t.mock.method(target,'targetSnapshot');
  const rows=t.mock.method(target,'targetRows');
  assert.equal((await selected(a))?.fsPath,app);
  assert.equal(rows.mock.callCount(),0);
  assert.equal((await target.ideTarget(a)).snapshot.setup.app,app);
  assert.equal(snapshots.mock.callCount(),1);
  await target.refresh();
  const gate=Promise.withResolvers();
  t.mock.method(target,'targetRows',()=>gate.promise);
  const sidebar=target.ideTarget(a);
  try {
    assert.equal((await selected(a))?.fsPath,app);
    assert.equal(await selected(b),undefined);
    assert.equal(target.folder(),a);
    assert.equal(snapshots.mock.callCount(),2);
  } finally {
    gate.resolve([]);
    await sidebar;
  }
});

test('pending Studio opens honor explicit choices and reject replaced or foreign build results',async t=>{
  const {a,b,target,saved,app,other,selected,file}=await studioSelection(t);
  const snapshot=target.targetSnapshot.bind(target);
  const gate=Promise.withResolvers(),ready=Promise.withResolvers();
  const pending=t.mock.method(target,'targetSnapshot',async(...args)=>{
    const result=await snapshot(...args);
    ready.resolve();
    await gate.promise;
    return result;
  });
  const opening=selected(a);
  await ready.promise;
  const key='buildSetup.app:'+a.uri.toString();
  saved.set(key,other);
  assert.equal((await selected(a))?.fsPath,other);
  gate.resolve();
  assert.equal((await opening)?.fsPath,other);
  assert.equal(pending.mock.callCount(),1);
  saved.delete(key);
  await target.refresh();
  const stale=selected(a);
  await target.refresh();
  assert.equal(await stale,undefined);
  assert.equal(target.sidebarApplication(a),undefined);
  await fs.writeFile(file,(await fs.readFile(file,'utf8')).replace(app,b.uri.fsPath));
  assert.equal(await selected(a),undefined);
  assert.equal(target.sidebarApplication(a),undefined);
  assert.equal(target.folder(),a);
});

test('debug entry points report the current missing ELF and preserve single, saved and compound launches',async t=>{
  const {a,b,target}=await setup(t);
  const originalConfig=vscode.workspace.getConfiguration, originalExecute=vscode.commands.executeCommand;
  const executed=[],warnings=[];
  const config={configurations:[],compounds:[]};
  const oldTrust=vscode.workspace.isTrusted,oldWarning=vscode.window.showWarningMessage;
  t.after(()=>{vscode.workspace.getConfiguration=originalConfig;vscode.commands.executeCommand=originalExecute;
    vscode.workspace.isTrusted=oldTrust;vscode.window.showWarningMessage=oldWarning;});
  vscode.workspace.isTrusted=true;
  vscode.window.showWarningMessage=message=>warnings.push(message);
  vscode.workspace.getConfiguration=(section,uri)=>section==='launch' ? {get:key=>config[key]} : originalConfig(section,uri);
  vscode.commands.executeCommand=async command=>{executed.push(command);};
  const folder=a.uri.toString();
  await target.launchWorkspace('',folder);
  assert.deepEqual(executed.filter(command=>command !== 'setContext'),[]);
  assert.match(warnings[0],/ELF/);
  config.configurations.push({type:'cortex-debug',request:'launch',name:'M4'});
  await target.launchWorkspace('',folder);
  assert.deepEqual(launches,[['A','M4']]);
  config.configurations.push({type:'cppdbg',request:'attach',name:'M0'});
  config.configurations.push({type:'cppdbg',request:'launch',name:'Hidden',presentation:{hidden:true}});
  config.compounds.push({name:'Both cores',configurations:['M0','M4']});
  assert.deepEqual(target.launch_profile(a).choices.map(option=>option.id),['M4','M0','Both cores']);
  assert.equal(await target.select_launch('M0',b.uri.toString()),undefined);
  assert.equal(await target.select_launch('Hidden',folder),undefined);
  assert.equal(await target.select_launch('Both cores',folder),'Both cores');
  assert.equal(target.launch_profile(a).selected,'Both cores');
  assert.equal(target.launch_profile(b).selected,undefined);
  await target.launchWorkspace('',folder);
  await target.launchWorkspace('Hidden',folder);
  await target.launchWorkspace('M0',b.uri.toString());
  assert.deepEqual(launches,[['A','M4'],['A','Both cores']]);
  vscode.window.showQuickPick=()=>assert.fail('Use the saved compound directly');
  await commands.get('zephyrWorkbench.launch')();
  assert.deepEqual(launches[2],['A','Both cores']);
  config.compounds.length = 0;
  assert.equal(target.launch_profile(a).selected,undefined);
});

test('automatic debug uses the current ARM ELF, generated QEMU path and a single pending launch',async t=>{
  const {a,target}=await setup(t);
  const originalConfig=vscode.workspace.getConfiguration,oldExtensions=vscode.extensions,oldTrust=vscode.workspace.isTrusted;
  const oldWarning=vscode.window.showWarningMessage,warnings=[];
  t.after(()=>{vscode.workspace.getConfiguration=originalConfig;vscode.extensions=oldExtensions;
    vscode.workspace.isTrusted=oldTrust;vscode.window.showWarningMessage=oldWarning;});
  vscode.workspace.getConfiguration=(section,uri)=>section==='launch'?{get:(_key,otherwise)=>otherwise}:originalConfig(section,uri);
  vscode.workspace.isTrusted=true;
  vscode.window.showWarningMessage=message=>warnings.push(message);
  vscode.extensions={getExtension:()=>assert.fail('QEMU debug must work without an installed third-party debugger')};
  const directory=path.join(a.uri.fsPath,'build'),binary=path.join(directory,'zephyr','zephyr.elf');
  const header=Buffer.alloc(20);
  Buffer.from([0x7f,69,76,70,1,1]).copy(header);header.writeUInt16LE(40,18);
  await fs.writeFile(binary,header);
  const cache=path.join(directory,'CMakeCache.txt');
  const tools='\nCMAKE_GDB:FILEPATH='+process.execPath+'\nQEMU:FILEPATH='+process.execPath;
  await fs.writeFile(cache,(await fs.readFile(cache,'utf8')).replace('board_A','mps2/an386')+tools);
  await Promise.all([target.launchWorkspace('',a.uri.toString()),commands.get('zephyrWorkbench.launch')()]);
  assert.equal(launches.length,1);
  const config=launches[0][1];
  assert.equal(config.type,'zephyr-gdb');
  assert.equal(config.machine,'mps2-an386');
  assert.equal(config.runToEntryPoint,'main');
  assert.equal(config.executable,binary);
  assert.equal(config.serverpath,process.execPath);
  // A studio launch can be cancelled during preparation, and again while VS Code is starting the adapter.
  const preparing=target.launch_automatic(a), first=target.pending_launch(a);
  target.cancel_launch(a,first.id);
  await preparing;
  assert.equal(launches.length,1);
  const oldStart=vscode.debug.startDebugging,oldStop=vscode.debug.stopDebugging,stopped=[];
  t.after(()=>{vscode.debug.startDebugging=oldStart;vscode.debug.stopDebugging=oldStop;});
  let started,releaseStart;
  const dispatched=new Promise(resolve=>{started=resolve;});
  vscode.debug.startDebugging=(_folder,selected)=>{started(selected);return new Promise(resolve=>{releaseStart=resolve;});};
  vscode.debug.stopDebugging=session=>stopped.push(session.id);
  const pending=target.launch_automatic(a), owned=await dispatched;
  target.cancel_launch(a,first.id);
  assert.equal(target.pending_launch(a).cancelled,false);
  target.cancel_launch(a,owned.zephyrLaunchId);
  releaseStart(true);await pending;
  sessionStarted.fire({id:'other',name:owned.name,workspaceFolder:a,configuration:{...owned,zephyrLaunchId:'different'}});
  assert.deepEqual(stopped,[]);
  sessionStarted.fire({id:'owned',name:owned.name,workspaceFolder:a,configuration:owned});
  assert.deepEqual(stopped,['owned']);
  target.debug_sessions.clear();
  await fs.writeFile(cache,(await fs.readFile(cache,'utf8')).replace('mps2/an386','other'));
  await target.launchWorkspace('',a.uri.toString());
  assert.match(warnings.pop(),/No automatic debugger/);
  assert.equal(launches.length,1);
});

test('the directory prompt displays forward slashes and accepts the native path as well as its displayed value',async t=>{
  const {inputDirectory}=require('../extension/fileDialogs');
  const {a}=await setup(t);
  const directory=path.join(a.uri.fsPath,'build','zephyr');
  for(const input of ['build/zephyr',path.join('build','zephyr')]){
    vscode.window.showInputBox=async options=>{
      assert.equal(options.value,'build/zephyr');
      assert.ok(options.prompt.includes(a.uri.path));
      assert.equal(options.validateInput(input),undefined);
      return input;
    };
    const selected=await inputDirectory({baseUri:a.uri,defaultUri:uri(directory),title:'Build'});
    assert.equal(selected.fsPath,directory);
  }
});

test('manual checkout selection skips the pending build without overriding a selected SDK', async t => {
  const {target,a,b,saved}=await setup(t);
  const {sourceRoot}=require('../extension/manualSearch');
  const key='buildSetup.base:'+a.uri.toString();
  const trusted=vscode.workspace.isTrusted;
  vscode.workspace.isTrusted=true;
  t.after(()=>{vscode.workspace.isTrusted=trusted;});
  const original=vscode.workspace.getConfiguration;
  t.mock.method(vscode.workspace,'getConfiguration',(scope,uri)=>scope==='zephyrWorkbench'
    ? {get:name=>name==='locations' ? {ZEPHYR_BASE:saved.get(key)} : undefined}
    : original(scope,uri));
  for (const folder of [a,b]) {
    const packageDir=path.join(folder.uri.fsPath,'share','zephyr-package','cmake');
    await fs.mkdir(packageDir,{recursive:true});
    await fs.writeFile(path.join(packageDir,'ZephyrConfig.cmake'),'');
    await fs.writeFile(path.join(folder.uri.fsPath,'VERSION'),'');
  }
  const snapshots=t.mock.method(target,'targetSnapshot',()=>{throw Error('unexpected build lookup');});
  assert.equal(await sourceRoot(target,a,false),undefined);
  assert.equal(await sourceRoot(target,a,true),a.uri.fsPath);
  saved.set(key,b.uri.fsPath);
  assert.equal(await sourceRoot(target,a,true),b.uri.fsPath);
  saved.set(key,path.join(b.uri.fsPath,'missing'));
  assert.equal(await sourceRoot(target,a,true),undefined);
  const folder=a.uri.toString(), build=(await target.buildDir(a)).toString();
  target.selection={folder,build,source:a.uri.fsPath};
  assert.equal(await sourceRoot(target,a,true),a.uri.fsPath);
  target.selection.build='other';
  assert.equal(await sourceRoot(target,a,true),undefined);
  assert.equal(snapshots.mock.callCount(),0);
});

test('the debug sidebar discards generated runner data from a sibling Zephyr checkout', async t => {
  const {a,b,row}=await setup(t);
  const packageDir=path.join(a.uri.fsPath,'share','zephyr-package','cmake');
  await fs.mkdir(packageDir,{recursive:true});
  await fs.writeFile(path.join(packageDir,'ZephyrConfig.cmake'),'');
  await fs.writeFile(path.join(a.uri.fsPath,'VERSION'),'');
  await fs.appendFile(path.join(a.uri.fsPath,'build','CMakeCache.txt'),'\nZEPHYR_BASE:PATH='+b.uri.fsPath);
  const runner=await row('Debug runner');
  assert.equal(runner.command,undefined);
  assert.equal(runner.description,'Build directory belongs to another target');
});

test('debugging a declared sysbuild image only switches the debug sidebar to that image',async t=>{
  const {a,debug,target,row}=await setup(t);
  const root=path.join(a.uri.fsPath,'build'), image=path.join(root,'remote');
  await fs.mkdir(image);
  await fs.writeFile(path.join(image,'CMakeCache.txt'),'CACHED_BOARD:STRING=net');
  const domains={build_dir:root,default:'main',domains:[{name:'main',build_dir:path.join(root,'main')},{name:'remote',build_dir:image}]};
  await fs.writeFile(path.join(root,'domains.yaml'),JSON.stringify(domains));
  debug({name:'Network CPU',configuration:{executable:path.join(image,'zephyr','zephyr.elf')},workspaceFolder:a});
  assert.equal((await target.buildDir(a)).fsPath,root);
  assert.equal((await row('Build directory')).description,uri(image).path);
});

test('sidebar runner reports only evidence from the selected app, board and successful generation',async t=>{
  const {a,row,saved}=await setup(t);
  const runner=()=>row('Debug runner');
  const build=path.join(a.uri.fsPath,'build'),file=path.join(build,'zephyr','runners.yaml');
  const boardKey='buildSetup.board:'+a.uri;
  const failureKey='build.failure:'+JSON.stringify([a.uri.toString(),a.uri.fsPath,'board_A',build]);
  assert.equal((await runner()).command.arguments[0].fsPath,file);
  saved.set(boardKey,'next_board');
  assert.equal((await runner()).description,'Build directory belongs to another target');
  assert.equal((await runner()).command,undefined);
  saved.delete(boardKey);
  const appKey='buildSetup.app:'+a.uri;
  saved.set(appKey,path.join(a.uri.fsPath,'other-app'));
  assert.equal((await runner()).description,'Build directory belongs to another target');
  saved.delete(appKey);
  saved.set(failureKey,{action:'configure',time:Date.now()+5000});
  assert.equal((await runner()).description,'Last configuration failed');
  saved.set(failureKey,{action:'configure',time:0});
  assert.equal((await runner()).description,'runner_A');
  await fs.writeFile(path.join(build,'build_info.yml'),'cmake: {board: {name: other}}');
  assert.equal((await runner()).description,'Build metadata does not match this target');
  await fs.unlink(path.join(build,'build_info.yml'));
  const boardDir=path.join(a.uri.fsPath,'boards','board_A');
  await fs.appendFile(path.join(build,'CMakeCache.txt'),'\nBOARD_DIR:PATH='+boardDir);
  await fs.writeFile(file,'debug-runner: stale\nconfig:\n  board_dir: '+path.join(boardDir,'..','board_B'));
  assert.equal((await runner()).description,'Build metadata does not match this target');
  assert.equal((await runner()).command,undefined);
  await fs.writeFile(file,'debug-runner: [');
  assert.equal((await runner()).description,'Unable to parse runners.yaml');
  await fs.writeFile(file,'runners: [qemu]');
  assert.equal((await runner()).description,'No debug runner specified');
  await fs.writeFile(file,'');
  assert.equal((await runner()).description,'No debug runner specified');
  await fs.unlink(file);
  assert.equal((await runner()).description,'No runners.yaml generated');
  await fs.unlink(path.join(build,'build.ninja'));
  assert.equal((await runner()).description,'Configure this target first');
});

test('HC32 auto attach honors board probe IDs in separate and legacy runner arguments',()=>{
  const {runner_settings}=require('../extension/hc32_debug_connection');
  const settings=(...args)=>runner_settings({runnerData:{args:{pyocd:args}}});
  for (const args of [['--dev-id','cmsisdap:A1'],['--board-id=A1'],['-i','A1']]) {
    assert.match(settings(...args).uid,/A1$/);
    assert.equal(settings(...args).invalidPin,false);
  }
  assert.equal(settings('--dev-id','A1','--board-id=B2').invalidPin,true);
  assert.equal(settings('--dev-id').invalidPin,true);
});
