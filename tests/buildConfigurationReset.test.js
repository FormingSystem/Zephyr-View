'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {host,uri,vscode,workspace_state}=require('./integration/adaptive-build-host.cjs');
const {canClearConfiguration,clearConfiguration,configurationResetScope}=require('../extension/buildConfigurationReset');

async function fixture(t) {
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const dir=await fs.mkdtemp(path.join(cache,'reset-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const app=path.join(dir,'app'),build=path.join(app,'build'),board='alpha/cpu0';
  async function write(file,text) {
    await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,text);
  }
  function imageCache(root,source=app,selected=board) {
    return ['APPLICATION_SOURCE_DIR:PATH='+source,'CMAKE_CACHEFILE_DIR:INTERNAL='+root,
      'CACHED_BOARD:STRING='+selected,'CMAKE_GENERATOR:INTERNAL=Ninja'].join('\n');
  }
  async function generate(root,source=app) {
    await write(path.join(root,'CMakeCache.txt'),imageCache(root,source));
    for (const file of ['build.ninja','zephyr/.config','zephyr/.config.old','zephyr/.cmake.dotconfig.checksum',
      'zephyr/include/generated/zephyr/autoconf.h','compile_commands.json','app/CMakeFiles/app.dir/main.c.obj',
      '.ninja_log','app/libapp.a','board.conf']) await write(path.join(root,file),file);
  }
  await write(path.join(app,'CMakeLists.txt'),'find_package(Zephyr)');
  await write(path.join(app,'prj.conf'),'CONFIG_LOG=y');
  await generate(build);
  const folder={uri:uri(app)};
  async function snapshot() {
    const target=await host.readTarget(folder,uri(build));
    return {target,folder,build:uri(build),setup:{app,board,cacheStatus:target.cacheFile?'current':'absent'}};
  }
  return {dir,app,build,board,write,generate,imageCache,snapshot};
}
const exists=file=>fs.access(file).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
const read=file=>fs.readFile(file,'utf8');

test('reset removes only generated configuration for the selected application and leaves incremental outputs',async t=>{
  const {app,build,generate,snapshot}=await fixture(t);
  const other=path.join(app,'other-build');await generate(other);
  const s=await snapshot();
  assert.equal(canClearConfiguration(s),true);
  assert.ok(await clearConfiguration(s)>0);
  for (const file of ['CMakeCache.txt','zephyr/.config','zephyr/.config.old','compile_commands.json','zephyr/.cmake.dotconfig.checksum'])
    assert.equal(await exists(path.join(build,file)),false,file);
  for (const file of ['build.ninja','app/CMakeFiles/app.dir/main.c.obj','.ninja_log','app/libapp.a','board.conf',
    'zephyr/include/generated/zephyr/autoconf.h']) assert.equal(await read(path.join(build,file)),file,file);
  assert.equal(await read(path.join(app,'prj.conf')),'CONFIG_LOG=y');
  assert.equal(await read(path.join(other,'zephyr/.config')),'zephyr/.config');
  assert.equal((await snapshot()).target.generated,false);
  assert.equal(canClearConfiguration(await snapshot()),false);
  assert.deepEqual((await fs.readdir(build)).filter(name=>name.startsWith('.zephyr-view-reset-')),[]);
});

test('re-read the owner and board, and stop before mutation if the selection changes',async t=>{
  const {app,build,write,imageCache,snapshot}=await fixture(t),s=await snapshot();
  const untouched=()=>read(path.join(build,'zephyr/.config'));
  for (const cache of [imageCache(build,path.join(app,'another')),imageCache(build,app,'other'),
    imageCache(path.join(build,'old')), 'CMAKE_PROJECT_NAME:STATIC=sysbuild_toplevel\nAPP_DIR:PATH='+app]) {
    await write(path.join(build,'CMakeCache.txt'),cache);
    await assert.rejects(clearConfiguration(s));assert.equal(await untouched(),'zephyr/.config');
  }
  await write(path.join(build,'CMakeCache.txt'),imageCache(build));
  let call=0;await assert.rejects(clearConfiguration(s,()=>++call===1));
  assert.equal(await untouched(),'zephyr/.config');
  assert.equal(canClearConfiguration({...s,setup:{...s.setup,cacheStatus:'conflict'}}),false);
  assert.equal(canClearConfiguration({...s,setup:{...s.setup,app:build}}),false);
});

test('sysbuild resets its system and default application configuration, keeping other domains intact',async t=>{
  const {dir,app,build,generate,write,snapshot}=await fixture(t);
  const main=path.join(build,'images','app'),other=path.join(build,'images','coprocessor');
  await generate(main);await generate(other,path.join(dir,'remote-source'));
  const domains={default:'app',build_dir:build,domains:[{name:'app',build_dir:main},{name:'coprocessor',build_dir:other}]};
  await write(path.join(build,'CMakeCache.txt'),['CMAKE_PROJECT_NAME:STATIC=sysbuild_toplevel','APP_DIR:PATH='+app,
    'CMAKE_CACHEFILE_DIR:INTERNAL='+build].join('\n'));
  await write(path.join(build,'domains.yaml'),JSON.stringify(domains));
  await write(path.join(build,'_sysbuild','.config'),'system');
  const s=await snapshot();assert.ok(canClearConfiguration(s));
  const otherMain={...s.target.system,main:{name:'app',dir:other}};
  assert.notEqual(configurationResetScope(s),configurationResetScope({...s,target:{...s.target,system:otherMain}}));
  await write(path.join(build,'domains.yaml'),JSON.stringify({...domains,default:'coprocessor'}));
  await assert.rejects(clearConfiguration(s));
  await write(path.join(build,'domains.yaml'),JSON.stringify(domains));
  await clearConfiguration(s);
  for(const file of [path.join(main,'zephyr/.config'),path.join(main,'CMakeCache.txt'),path.join(build,'_sysbuild/.config'),
    path.join(build,'CMakeCache.txt'),path.join(build,'domains.yaml')]) assert.equal(await exists(file),false,file);
  assert.equal(await read(path.join(main,'app/libapp.a')),'app/libapp.a');
  assert.equal(await read(path.join(other,'zephyr/.config')),'zephyr/.config');assert.ok(await exists(path.join(other,'CMakeCache.txt')));
});

test('a failed rename restores generated configuration and leaves an immediately retryable target',async t=>{
  const {build,snapshot}=await fixture(t),s=await snapshot();
  const rename=fs.rename;let attempt=0;
  const lock=t.mock.method(fs,'rename',async (...args)=>{
    if (++attempt===2) throw Object.assign(Error('busy config'),{code:'EBUSY'});
    return rename(...args);
  });
  await assert.rejects(clearConfiguration(s),{code:'EBUSY'});
  lock.mock.restore();
  assert.equal(await read(path.join(build,'zephyr/.config')),'zephyr/.config');
  assert.equal((await snapshot()).target.generated,true);
  assert.deepEqual((await fs.readdir(build)).filter(name=>name.startsWith('.zephyr-view-reset-')),[]);
  assert.ok(await clearConfiguration(s)>0);
});

test('a linked configuration directory never causes a deletion in another project',async t=>{
  const {dir,build,write,snapshot}=await fixture(t),s=await snapshot();
  const foreign=path.join(dir,'foreign');
  await write(path.join(foreign,'.config'),'foreign config');
  await fs.rename(path.join(build,'zephyr'),path.join(build,'zephyr-original'));
  await fs.symlink(foreign,path.join(build,'zephyr'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(clearConfiguration(s));
  assert.equal(await read(path.join(foreign,'.config')),'foreign config');
  assert.ok(await exists(path.join(build,'CMakeCache.txt')));
});

test('a reset retains the inferred application and image mode without pinning the previous board',async t=>{
  const {dir,app,build,board,snapshot,write}=await fixture(t),s=await snapshot(),ctx=workspace_state();
  s.folder={uri:uri(dir)};
  s.setup={...s.setup,system:true,projectBoard:true};
  const unrelated={...s,setup:{...s.setup,app:dir}};
  await ctx.workspaceState.update(host.taskScope(s),{action:'configure'});
  await ctx.workspaceState.update(host.taskScope(unrelated),{action:'build'});
  await clearConfiguration(s);
  await host.rememberClearedTarget(ctx,s);
  assert.equal(ctx.workspaceState.get(host.taskScope(s)),undefined);
  assert.equal(ctx.workspaceState.get(host.taskScope(unrelated)).action,'build');
  s.target=await host.readTarget(s.folder,s.build);
  Object.assign(s,{environment:{},manifest:{projects:[]},tools:{},saved:{}});
  const otherApp=path.join(dir,'applications','other');
  await write(path.join(otherApp,'CMakeLists.txt'),'find_package(Zephyr REQUIRED)');
  const settings={};
  vscode.workspace.getConfiguration=()=>({get:(name,fallback)=>settings[name]??fallback});
  const discovery=host.createDiscovery();
  await discovery.apply(ctx,s);
  assert.equal(s.application,app);
  assert.ok(!s.locations.groups.some(group=>group.key==='application'));
  settings.locations={application:otherApp};
  const changed={...s,application:undefined};
  await discovery.apply(ctx,changed);
  assert.equal(host.selectedTarget(ctx,changed).app,otherApp);
  delete settings.locations;
  s.setup=await host.describe(ctx,s,'CMake');
  assert.equal(s.setup.app,app);assert.equal(s.setup.system,true);
  assert.equal(s.setup.projectBoard,true);assert.equal(s.setup.board,'');
  assert.ok(!s.setup.plan.configure.includes('-DBOARD='+board));
  await host.saveSystem(ctx,s,false);
  assert.equal((await host.describe(ctx,s,'CMake')).system,false);
  assert.equal(host.selectedTarget(ctx,{...s,application:dir}).app,dir);
  assert.equal(host.selectedTarget(ctx,{...s,application:undefined,build:uri(path.join(dir,'another-build'))}).app,dir);
  await host.applyChoice(ctx,s,'board','beta');
  await host.rememberClearedTarget(ctx,s);
  assert.equal(host.selectedTarget(ctx,s).board,'beta');
});
