'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const {test} = require('node:test');
const {buildVariables, cacheStatus, previewPlan} = require('../extension/buildVariables');

const app = path.resolve('fixture', 'hello world');
const build = path.join(app, 'build');
const uri = file => ({fsPath: path.normalize(file), scheme: 'file', toString: () => file});
const files = new Map();
const vscode = {
  Uri: {file: uri, joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts))},
  FileType: {File: 1},
  l10n: {t: text => text},
  workspace: {fs: {
    readFile: async file => Buffer.from(files.get(file.fsPath) ?? ''),
    stat: async file => ({type: files.has(file.fsPath) ? 1 : 0})
  }}
};

// Only substitute VS Code's file service; use the actual target parser and configure planner.
const load = Module._load;
let setup, readTarget;
try {
  Module._load = function(request, ...rest) {
    return request === 'vscode' ? vscode : load.call(this, request, ...rest);
  };
  setup = require('../extension/buildSetup');
  ({readTarget} = require('../extension/target'));
} finally {
  Module._load = load;
}

async function inspect(options = {}) {
  const {cache, directory = build, application = app, board = 'mps2/an386', args = '',
    method = 'CMake', environment = {}, westGenerator, tools = {cmake: 'cmake', west: 'west'},
    manifest = {root: uri(app), uri: uri(path.join(app,'west.yml')), projects: []}, generated = false,
    sourceCheckout = false, applicationExists = true} = options;
  files.clear();
  if(applicationExists)files.set(path.join(application, 'CMakeLists.txt'), '');
  if(sourceCheckout){
    files.set(path.join(application,'share/zephyr-package/cmake/ZephyrConfig.cmake'),'');
    files.set(path.join(application,'VERSION'),'');
  }
  if(generated)files.set(path.join(directory,'build.ninja'),'');
  if (cache) files.set(path.join(directory, 'CMakeCache.txt'), cache);
  const folder = {uri: uri(app)}, buildDir = uri(directory);
  const s = {folder, build: buildDir, target: await readTarget(folder, buildDir),
    tools, manifest, environment};
  const settings = new Map([['buildSetup.app:' + app, application]]);
  if (board !== null) settings.set('buildSetup.board:' + app, board);
  const context = {workspaceState: {get(key, fallback) {
    return key.startsWith('buildSetup.arguments:') ? args : settings.get(key) ?? fallback;
  }}};
  s.setup = await setup.describe(context, s, method);
  const variables = buildVariables(s, method, environment, westGenerator);
  return {...s.setup, status: variables.status, rows: Object.fromEntries(variables.rows.map(r => [r.name, r]))};
}

const cache = [
  'APPLICATION_SOURCE_DIR:PATH=' + app, 'CMAKE_CACHEFILE_DIR:INTERNAL=' + build,
  'CACHED_BOARD:STRING=mps2/an386', 'CMAKE_GENERATOR:INTERNAL=Ninja',
  'CONF_FILE:STRING=old.conf', 'EMPTY:STRING=', 'ZERO:STRING=0', 'OPTION:BOOL=OFF',
  '//No help, variable specified on the command line.', 'BOARD-LIB:STRING=codec',
  'ZEPHYR_BASE:PATH=' + app, 'UNRELATED:INTERNAL=private'
].join('\r\n');

test('the build comparison qualifies a compiler family only from the same CMake cache as its variant',async()=>{
  const name='ZEPHYR_TOOLCHAIN_VARIANT',family='TOOLCHAIN_VARIANT_COMPILER';
  for (const method of ['west','CMake']) {
    const args=name+'=zephyr/llvm';
    const input=[cache,name+':STRING=zephyr',family+':STRING=gnu'].join('\r\n');
    const {rows}=await inspect({cache:input,method,args});
    assert.equal(rows[name].planned.value,'zephyr/llvm');
    assert.equal(rows[name].configured.value,'zephyr/gnu');
    assert.equal(rows[name].configured.source,name+' + '+family);
  }
  const image={cache:new Map([[name,'zephyr'],[family,'llvm']]),cacheTypes:new Map(),commandDefinitions:[]};
  const system={cache:new Map([[name,'host']]),cacheTypes:new Map(),commandDefinitions:[name]};
  const snapshot={setup:{cacheStatus:'current',plan:{configure:[]}},target:{...image,system},build:uri(build)};
  const read=()=>buildVariables(snapshot,'CMake',{}).rows.find(row=>row.name===name)?.configured;
  assert.equal(read().value,'host');
  system.cache.set(family,'gnu');
  assert.equal(read().value,'host/gnu');
  assert.equal(read().source,'sysbuild · '+name+' + '+family);
  system.commandDefinitions=[];
  assert.equal(read().value,'zephyr/llvm');
  snapshot.setup.cacheStatus='conflict';
  assert.equal(read(),undefined);
});

test('a different Zephyr checkout blocks configure and build without adopting the old board or variables', async () => {
  const other = path.resolve('fixture','其他 source');
  for (const method of ['CMake','west']) {
    for (const input of [{environment:{ZEPHYR_BASE:other}}, {args:'ZEPHYR_BASE:PATH='+other}]) {
      const result = await inspect({cache,generated:true,method,board:null,...input});
      assert.equal(result.status,'conflict');
      assert.equal(result.board,'');
      assert.equal(result.canConfigure,false);
      assert.equal(result.canBuild,false);
      assert.ok(result.readiness.configure.includes('sourceCheckout'));
      assert.ok(result.readiness.build.includes('sourceCheckout'));
      assert.equal(result.rows.CMAKE_GENERATOR.configured,undefined);
    }
  }
  const result = await inspect({cache,generated:true,environment:{ZEPHYR_BASE:other},args:'ZEPHYR_BASE='+app});
  assert.equal(result.status,'current');
  assert.equal(result.canBuild,true);
});

test('a checkout alias can reuse its cache and sysbuild detects an inconsistent main-image source', async t => {
  const fs = require('node:fs/promises');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'zephyr-cache-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source = path.join(root,'source'), alias = path.join(root,'alias');
  await fs.mkdir(source);
  await fs.symlink(source,alias,process.platform === 'win32' ? 'junction' : 'dir');
  const target = {cacheFile:uri(path.join(build,'CMakeCache.txt')),app:uri(app),board:'a',
    cache:new Map([['ZEPHYR_BASE',source],['APPLICATION_SOURCE_DIR',app],['CMAKE_CACHEFILE_DIR',build]])};
  assert.equal(cacheStatus(target,app,'a',build,alias),'current');
  target.system = {cache:new Map([['ZEPHYR_BASE',path.join(root,'different')],['CMAKE_CACHEFILE_DIR',build]])};
  assert.equal(cacheStatus(target,app,'a',build,alias),'conflict');
});

test('switching source checkouts leaves the old application behind unless explicitly selected', () => {
  const other = path.resolve('fixture','另一个 checkout'), oldApp = path.join(other,'samples','hello_world');
  const target = {cacheFile:uri(path.join(build,'CMakeCache.txt')),app:uri(oldApp),board:'old_target',
    cache:new Map([['APPLICATION_SOURCE_DIR',oldApp],['CMAKE_CACHEFILE_DIR',build],['ZEPHYR_BASE',other]])};
  const s = {folder:{uri:uri(app)},target,build:uri(build),checkout:app,environment:{}};
  const state = new Map();
  const context = {workspaceState:{get:(key,fallback)=>state.get(key) ?? fallback}};
  const fresh = setup.selectedTarget(context,s);
  assert.equal(fresh.app,app);
  assert.equal(fresh.cacheStatus,'conflict');
  assert.equal(fresh.board,'');
  const explicit = path.resolve('fixture','external application');
  state.set('buildSetup.app:'+s.folder.uri.toString(),explicit);
  assert.equal(setup.selectedTarget(context,s).app,explicit);
  state.clear();
  s.checkout=other;
  assert.equal(setup.selectedTarget(context,s).app,oldApp);
});

test('planned definitions and typed cached values preserve empty, 0, OFF and embedded equals', async () => {
  const args = 'CONF_FILE=new.conf\r\nEMPTY:STRING=\r\nZERO=0\nOPTION:BOOL=OFF\nSPACED \t=  part =value';
  const {rows, status} = await inspect({cache, args});
  assert.equal(status, 'current');
  assert.equal(rows.CONF_FILE.planned.value, 'new.conf');
  assert.equal(rows.CONF_FILE.configured.value, 'old.conf');
  for (const [name, value] of [['EMPTY', ''], ['ZERO', '0'], ['OPTION', 'OFF']]) {
    assert.equal(rows[name].planned.value, value);
    assert.equal(rows[name].configured.value, value);
  }
  assert.equal(rows.OPTION.configured.type, 'BOOL');
  assert.equal(rows.SPACED.planned.value, '  part =value');
  assert.equal(rows['BOARD-LIB'].configured.value, 'codec');
  assert.equal(rows.UNRELATED, undefined);
});

test('target and directory changes suppress all stale cache entries', async () => {
  for (const change of [{application: path.join(app, 'other')}, {board: 'other/cpu'}, {directory: build + '-copied'}]) {
    const {status, rows} = await inspect({cache, ...change});
    assert.equal(status, 'conflict');
    assert.ok(Object.values(rows).every(row => !row.configured));
  }
  assert.equal((await inspect({directory: build + '-new'})).status, 'absent');
  assert.equal((await inspect({cache: 'CMAKE_GENERATOR:INTERNAL=Ninja'})).status, 'unknown');
});

test('only a cache for the same application and directory supplies a default board', async () => {
  const current = await inspect({cache, board: null});
  assert.equal(current.rows.BOARD.planned.value, 'mps2/an386');
  for (const changed of [{application: path.join(app, 'other')}, {directory: build + '-copied'}]) {
    const missing = await inspect({cache, board: null, ...changed});
    assert.equal(missing.rows.BOARD.planned, undefined);
    assert.ok(!missing.plan.configure.includes('-DBOARD=mps2/an386'));
    const inherited = await inspect({cache, board: null, environment: {BOARD: 'from-env/cpu'}, ...changed});
    assert.equal(inherited.rows.BOARD.planned.value, 'from-env/cpu');
    assert.equal(inherited.rows.BOARD.configured, undefined);
    const explicit = await inspect({cache, board: 'manual/cpu', environment: {BOARD: 'from-env/cpu'}, ...changed});
    assert.equal(explicit.rows.BOARD.planned.value, 'manual/cpu');
  }
});

test('generator source follows the actual CMake command, environment, west configuration or cache', async () => {
  const fresh = await inspect();
  assert.ok(fresh.plan.configure.includes('-G'));
  assert.equal(fresh.rows.CMAKE_GENERATOR.planned.source, '-G');
  assert.equal(fresh.rows.CMAKE_GENERATOR.planned.value, 'Ninja');
  const environment = {CMAKE_GENERATOR: 'Unix Makefiles'};
  const custom = await inspect({environment});
  assert.ok(!custom.plan.configure.includes('-G'));
  assert.equal(custom.rows.CMAKE_GENERATOR.planned.source, 'env');
  const west = await inspect({method: 'west', environment, westGenerator: 'Ninja Multi-Config', cache});
  assert.equal(west.rows.CMAKE_GENERATOR.planned.source, 'west config');
  assert.equal(west.rows.CMAKE_GENERATOR.planned.value, 'Ninja Multi-Config');
  assert.equal(west.rows.CMAKE_GENERATOR.configured.value, 'Ninja');
  assert.equal((await inspect({method: 'west', environment})).rows.CMAKE_GENERATOR.planned, undefined);
});

test('credential values stay out of summaries and previews while the actual arguments are retained', async () => {
  const {rows, plan} = await inspect({args: 'API_TOKEN=private-value\nCUSTOM_URL=https://example.test/repo?token=private-value'});
  assert.equal(rows.API_TOKEN.planned.hidden, true);
  assert.equal(rows.CUSTOM_URL.planned.hidden, true);
  assert.ok(!JSON.stringify([rows, previewPlan(plan)]).includes('private-value'));
  assert.ok(plan.configure.some(arg => arg.includes('private-value')));
});

test('readiness lists every missing input and isolates west-only requirements', async () => {
  const empty = await setup.describe({}, {}, 'CMake');
  assert.deepEqual(empty.readiness, {configure:['folder'], build:['folder']});
  const missing = {tools:{}, manifest:{projects:[]}, board:null, applicationExists:false};
  const west = await inspect({...missing, method:'west'});
  assert.deepEqual(west.readiness.configure, ['cmake','west','workspace','application']);
  assert.deepEqual(west.readiness.build, [...west.readiness.configure,'configureFirst']);
  const direct = await inspect(missing);
  assert.deepEqual(direct.readiness.configure, ['cmake','application']);
  assert.equal(direct.canConfigure,false);
  assert.equal((await inspect({sourceCheckout:true})).readiness.configure.includes('application'),true);
  for(const manifest of [{root:uri(app), projects:[]}, {root:uri(app), uri:uri('west.yml'), invalid:true, projects:[]}]){
    assert.deepEqual((await inspect({method:'west', manifest})).readiness.configure,['manifest']);
  }
});

test('project-owned targets leave BOARD resolution to Zephyr in both configure routes', async () => {
  for (const method of ['CMake','west']) {
    const project=await inspect({method,board:null});
    assert.equal(project.canConfigure,true);
    assert.ok(!project.plan.configure.some(arg=>arg==='-b' || arg.startsWith('-DBOARD=')));
    const input=await inspect({method,board:null,args:'BOARD:STRING=lab_alias//cpu'});
    assert.equal(input.board,'lab_alias//cpu');
    assert.equal(input.rows.BOARD.planned.source,'-D');
    assert.ok(input.plan.configure.includes('-DBOARD:STRING=lab_alias//cpu'));
    assert.ok(!input.plan.configure.includes('-b'));
    const conflict=await inspect({method,board:'another',args:'BOARD=lab_alias'});
    assert.equal(conflict.canConfigure,false);
    assert.ok(conflict.readiness.configure.includes('arguments'));
  }
});

test('configure, build and reconfigure respond to the active target and toolchain', async () => {
  const ready = await inspect({cache,generated:true});
  assert.deepEqual(ready.readiness,{configure:[],build:[]});
  assert(ready.canConfigure && ready.canBuild);
  assert.deepEqual((await inspect({cache,generated:true,args:'ZERO=1'})).readiness.build,['reconfigure']);
  assert.deepEqual((await inspect({args:'missing_equals', directory:app})).readiness.configure,['directory','arguments']);
  assert.deepEqual((await inspect({cache,board:'another'})).readiness.configure,['directory']);
  assert.deepEqual((await inspect()).readiness.configure,[]); // CMake may discover the SDK and Ninja.
  assert.deepEqual((await inspect({args:'CMAKE_MAKE_PROGRAM='+process.execPath})).readiness.configure,[]);
  const broken = await inspect({args:'CMAKE_MAKE_PROGRAM='+path.join(build,'missing-build-tool')});
  assert.deepEqual(broken.readiness.configure,['ninja']);
});

test('west config supplies a default board only in a usable west workspace', async t => {
  const fs = require('node:fs/promises');
  const tmp = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'zephyr-west-default-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  // Node executes this local west stand-in with the same config command and workspace cwd.
  await fs.writeFile(path.join(tmp,'config'),"console.log(process.argv[2]==='build.board'?'local/cpu':'Ninja');");
  const options = {method:'west', board:null, tools:{west:process.execPath,cmake:'cmake'},
    manifest:{root:uri(tmp),uri:uri(path.join(tmp,'west.yml')),projects:[]}};
  vscode.workspace.isTrusted=true;
  try {
    const west=await inspect(options);
    assert.equal(west.board,'local/cpu');
    assert.deepEqual(west.readiness.configure,[]);
    assert.equal((await inspect({...options,environment:{BOARD:'env/cpu'}})).board,'env/cpu');
    assert.equal((await inspect({...options,cache})).board,'mps2/an386');
    assert.equal((await inspect({...options,method:'CMake'})).board,'');
    vscode.workspace.isTrusted=false;
    const untrusted=await inspect(options);
    assert.equal(untrusted.board,''); assert(untrusted.readiness.configure.includes('trust'));
  } finally {delete vscode.workspace.isTrusted;}
});

test('only effective explicit local module directories can block the plan', async t => {
  const fs = require('node:fs/promises');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'zephyr-modules-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const present = path.join(root,'present;module');
  const missing = path.join(root,'missing module');
  const file = path.join(root,'file');
  await fs.mkdir(present);await fs.writeFile(file,'');
  const escapePath=value=>value.replaceAll(';','\\;');
  const args=[
    'ZEPHYR_MODULES='+path.join(root,'overridden-entry'),
    'ZEPHYR_MODULES:STRING='+[escapePath(present),missing,'relative/module'].join(';'),
    'EXTRA_ZEPHYR_MODULES='+[file,missing,path.join(root,'${CONFIG_CHOICE}')].join(';')
  ].join('\n');
  const result=await inspect({args});
  assert.deepEqual(result.missingModules,[missing,file]);
  assert.deepEqual(result.readiness.configure,['modules']);
  assert(result.readiness.build.includes('modules'));
  const known=await inspect({args:'ZEPHYR_MODULES='+escapePath(present)});
  assert.deepEqual(known.missingModules,[]);
  const optional=await inspect({method:'west',manifest:{root:uri(root),uri:uri(path.join(root,'west.yml')),
    projects:[{name:'optional',path:path.join(root,'optional'),revision:'main'}]}});
  assert.deepEqual(optional.missingModules,[]);
  assert.equal(optional.canConfigure,true);
});

test('a failed configure invalidates old build files until another successful configure', () => {
  const ready = {readiness: {configure: [], build: []}, canBuild: true};
  setup.applyLastConfigureResult(ready, {action: 'configure', code: 1});
  assert.deepEqual(ready.readiness.build, ['configureFailed']);
  assert.equal(ready.canBuild, false);
  const missing = {readiness: {configure: ['board'], build: ['board','configureFirst']}, canBuild: false};
  setup.applyLastConfigureResult(missing, {action: 'configure', code: 1});
  assert.deepEqual(missing.readiness.build, ['board','configureFailed']);
  const fresh = {readiness: {configure: [], build: []}, canBuild: true};
  setup.applyLastConfigureResult(fresh, undefined);
  assert.equal(fresh.canBuild, true);
});

test('vendor directories compare the planned input with the current target only', async () => {
  const key = 'ARMCLANG_TOOLCHAIN_PATH';
  const options = {cache:cache+'\n'+key+':PATH='+app, environment:{[key]:build}};
  for (const method of ['west','CMake']) {
    const run = extra => inspect({...options,method,...extra}).then(result => result.rows[key]);
    const changed = await run();
    assert.equal(changed.planned.source,'env');
    assert.equal(changed.matches,false);
    const explicit = await run({args:key+':PATH='+app+path.sep});
    assert.equal(explicit.planned.source,'-D');
    assert.equal(explicit.matches,true);
    const foreign = await run({board:'other'});
    assert.equal(foreign.configured,undefined);
    assert.equal(foreign.matches,undefined);
    const hidden = await run({args:key+'=https://user@example.org/dir'});
    assert.equal(hidden.planned.hidden,true);
    assert.equal(hidden.matches,undefined);
  }
});

test('language changes respect the selected image and equivalent tool paths keep incremental builds ready',async()=>{
  const driver=path.join(app,'toolchain','driver');
  const same=app+'/toolchain/bin/../driver';
  const other=path.join(app,'another','driver');
  const records=['C','CXX','ASM'].map(lang=>'CMAKE_'+lang+'_COMPILER:FILEPATH='+driver);
  const options={cache:[cache,...records,'IAR_TOOLCHAIN_PATH:PATH='+app].join('\n'),generated:true};
  for (const method of ['CMake','west']) {
    const run=(args,changes)=>inspect({...options,method,args,...changes});
    const current=await run('CMAKE_CXX_COMPILER:FILEPATH='+same+'\nIAR_TOOLCHAIN_PATH:PATH='+app+'/./');
    assert.equal(current.rows.CMAKE_ASM_COMPILER.configured.value,driver);
    assert.equal(current.canBuild,true,JSON.stringify(current.readiness));
    for (const language of ['C','CXX','ASM']) {
      const arg='CMAKE_'+language+'_COMPILER:FILEPATH='+other;
      const changed=await run(arg);
      assert.ok(changed.readiness.configure.includes('compilerDirectory'));
      assert.equal(changed.canBuild,false);
      assert.ok(!(await run(arg,{generated:false})).readiness.configure.includes('compilerDirectory'));
      assert.ok(!(await run(arg,{board:'other'})).readiness.configure.includes('compilerDirectory'));
    }
    const relative=await run('CMAKE_CXX_COMPILER=clang++');
    assert.ok(!relative.readiness.configure.includes('compilerDirectory'));
  }
});
