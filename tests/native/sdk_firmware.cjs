'use strict';

// Set ZEPHYR_BASE and ZEPHYR_SDK_INSTALL_DIR, then run
// node tests/native/sdk_firmware.cjs <python> <cmsis module> <cmsis_6 module>
// Set ZEPHYR_TEST_QEMU to qemu-system-arm to boot both images as well.
// Set ZEPHYR_TEST_LLD_SINGLE_THREAD=1 to check the Windows LLD workaround on a fresh build.
// Set ZEPHYR_TEST_SPLIT_FAMILY=1 to use project definitions instead of a picker override.
const assert=require('node:assert/strict');
const {execFile,spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const run=promisify(execFile);
const Module=require('node:module');
const {findProgram}=require('../../extension/hostExecutables');
const {cacheEntries}=require('../../extension/cmake_cache');

// Supply only the VS Code filesystem and workspace state. Resolve the actual
// board, compiler choices, command line and task environment in the extension.
const uri=file=>({fsPath:file,scheme:'file',toString:()=>file});
const vscode={
  Uri:{file:uri},FileType:{File:1},l10n:{t:text=>text},
  workspace:{isTrusted:true,fs:{stat:async file=>({type:(await fs.stat(file.fsPath)).isFile()?1:2})}}
};
const load=Module._load;
let setup,selection;
try {
  Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
  setup=require('../../extension/buildSetup');
  selection=require('../../extension/compiler_selection');
} finally {Module._load=load;}

const board='mps2/an386';
const lldFlag='-Wl,--threads=1';
const cmakePath=file=>path.resolve(file).split(path.sep).join('/');
async function sample(app) {
  await fs.mkdir(app);
  await Promise.all([
    fs.writeFile(path.join(app,'CMakeLists.txt'),[
      'cmake_minimum_required(VERSION 3.20.0)',
      'find_package(Zephyr REQUIRED HINTS $ENV{ZEPHYR_BASE})',
      'project(sdk_check LANGUAGES C CXX)',
      'target_sources(app PRIVATE main.c answer.cpp)',''
    ].join('\n')),
    fs.writeFile(path.join(app,'prj.conf'),'CONFIG_CPP=y\nCONFIG_MINIMAL_LIBC=y\n'),
    fs.writeFile(path.join(app,'main.c'),[
      '#include <zephyr/sys/printk.h>','extern int answer(void);',
      'int main(void)','{','\tprintk("SDK check %d\\n", answer());','\treturn 0;','}',''
    ].join('\n')),
    fs.writeFile(path.join(app,'answer.cpp'),'extern "C" int answer(void)\n{\n\treturn 42;\n}\n')
  ]);
}

async function boot(qemu,image,options) {
  const emulator=spawn(qemu,['-machine','mps2-an386','-cpu','cortex-m4','-display','none',
    '-monitor','none','-serial','stdio','-kernel',image],options);
  let output='';
  const receive=data=>{
    output=(output+data).slice(-2048);
    if(output.includes('SDK check 42')) emulator.kill();
  };
  emulator.stdout.on('data',receive);
  emulator.stderr.on('data',receive);
  const timeout=setTimeout(()=>emulator.kill(),15000);
  try {
    await once(emulator,'close');
  } finally {
    clearTimeout(timeout);
  }
  assert.match(output,/SDK check 42/);
  return 'SDK check 42';
}

async function verifyBuild(build,app,selected,options,singleThread,context,s) {
  const {cache}=cacheEntries(await fs.readFile(path.join(build,'CMakeCache.txt'),'utf8'));
  const sdk=options.env.ZEPHYR_SDK_INSTALL_DIR;
  const relative=file=>path.relative(sdk,file).split(path.sep).join('/');
  const c=cache.get('CMAKE_C_COMPILER'),cpp=cache.get('CMAKE_CXX_COMPILER');
  assert.equal(cache.get('BOARD'),board);
  assert.equal(cache.get('ZEPHYR_TOOLCHAIN_VARIANT'),'zephyr');
  assert.equal(cache.get('TOOLCHAIN_VARIANT_COMPILER'),selected.family);
  assert.equal(relative(cache.get('Zephyr-sdk_DIR')),'cmake');
  assert.equal(path.relative(selected.path,c),'');
  const expectedCpp=c.replace(/(gcc|clang)(?=\.exe$|$)/,selected.family==='gnu'?'g++':'clang++');
  assert.equal(path.relative(expectedCpp,cpp),'');
  const readback=await selection.compiler_choices(context,{...s,
    setup:{...s.setup,cacheStatus:'current'},target:{...s.target,cache,generated:true}});
  assert.equal(readback.variant,'zephyr/'+selected.family);
  const drivers=readback.drivers.map(({file,languages})=>({file:relative(file),languages}));
  for (const [language,key] of [['C','C'],['C++','CXX'],['ASM','ASM']]) {
    const recorded=cache.get('CMAKE_'+key+'_COMPILER');
    const groups=drivers.filter(group=>group.languages.includes(language));
    if (!recorded || recorded.endsWith('-NOTFOUND')) assert.equal(groups.length,0);
    else assert.deepEqual(groups.map(group=>group.file),[relative(recorded)]);
  }
  assert.equal(new Set(drivers.map(driver=>driver.file)).size,drivers.length);
  if(singleThread) {
    assert.ok(cache.get('CMAKE_EXE_LINKER_FLAGS').includes(lldFlag));
    const ninja=await fs.readFile(path.join(build,'build.ninja'),'utf8');
    const finalLink=ninja.split(/\r?\n\r?\n/).find(block=>/^build zephyr\/zephyr\.elf\b/m.test(block));
    assert.ok(finalLink?.match(/^ +LINK_FLAGS = (.*)$/m)?.[1].includes(lldFlag),'Missing flag at final ELF link');
  }

  const commands=JSON.parse(await fs.readFile(path.join(build,'compile_commands.json'),'utf8'));
  const compileCommands={};
  for(const [name,compiler] of [['main.c',c],['answer.cpp',cpp]]) {
    const command=commands.find(row=>!path.relative(path.join(app,name),path.resolve(row.directory,row.file)));
    assert.ok(command,'Missing compile command for '+name);
    const driver=command.arguments?.[0] ?? command.command.match(/^(?:"[^"]+"|\S+)/)[0].replaceAll('"','');
    assert.equal(path.relative(compiler,driver),'');
    compileCommands[name]=relative(driver);
  }

  const image=path.join(build,'zephyr','zephyr.elf');
  const elf=await fs.readFile(image);
  assert.equal(elf.readUInt32BE(0),0x7f454c46);
  assert.equal(elf[4],1,'expected ELF32');
  assert.equal(elf[5],1,'expected little endian');
  assert.equal(elf.readUInt16LE(16),2,'expected executable');
  assert.equal(elf.readUInt16LE(18),40,'expected ARM');
  const version=(await run(c,['--version'],options)).stdout.split(/\r?\n/)[0];
  const qemu=options.env.ZEPHYR_TEST_QEMU;
  return {
    version,cache:{ZEPHYR_TOOLCHAIN_VARIANT:cache.get('ZEPHYR_TOOLCHAIN_VARIANT'),
      TOOLCHAIN_VARIANT_COMPILER:cache.get('TOOLCHAIN_VARIANT_COMPILER'),CMAKE_C_COMPILER:relative(c),CMAKE_CXX_COMPILER:relative(cpp)},
    linkerFlags:singleThread?cache.get('CMAKE_EXE_LINKER_FLAGS'):undefined,
    compileCommands,drivers,elf:{machine:'ARM',bytes:elf.length,entry:'0x'+elf.readUInt32LE(24).toString(16)},
    qemu:qemu?await boot(qemu,image,options):undefined
  };
}

async function buildFamily(work,env,tools,modules,family) {
  const app=path.join(work,'app'),build=path.join(work,family);
  const state=new Map([['buildSetup.board:'+app,board],['buildSetup.parallelJobs:'+app,8]]);
  const context={workspaceState:{keys:()=>[...state.keys()],get:(key,value)=>state.get(key)??value,
    update:async(key,value)=>state.set(key,value)}};
  const s={folder:{uri:uri(app)},build:uri(build),application:app,tools,environment:env,
    inputs:[],manifest:{projects:[]},target:{app:uri(app),cache:new Map()}};
  s.setup=await setup.describe(context,s,'CMake');
  const definitions=[
    'Python3_EXECUTABLE='+cmakePath(tools.python),'USER_CACHE_DIR='+cmakePath(path.join(work,'cache-'+family)),
    'ZEPHYR_MODULES='+modules.map(cmakePath).join(';'),'CMAKE_EXPORT_COMPILE_COMMANDS=ON'
  ];
  const singleThread=family==='llvm' && env.ZEPHYR_TEST_LLD_SINGLE_THREAD==='1';
  if(singleThread) definitions.push('CMAKE_EXE_LINKER_FLAGS_INIT='+lldFlag);
  const split=env.ZEPHYR_TEST_SPLIT_FAMILY==='1';
  const compiler='TOOLCHAIN_VARIANT_COMPILER:STRING='+family;
  if(split) definitions.push('ZEPHYR_TOOLCHAIN_VARIANT=zephyr',compiler);
  await setup.saveArguments(context,s,definitions.join('\n'));
  s.setup=await setup.describe(context,s,'CMake');
  const catalog=await selection.compiler_choices(context,s);
  const id='sdk:'+family;
  const selected=catalog.options.find(row=>row.id===id);
  assert.ok(selected,JSON.stringify({family,arch:catalog.architecture,reason:catalog.reason,ids:catalog.options.map(row=>row.id)}));
  if(split) assert.equal(catalog.variant,'zephyr/'+family);
  else assert.ok(await selection.select_compiler(context,s,id,catalog.scope));
  s.setup=await setup.describe(context,s,'CMake');
  const {plan}=s.setup;
  assert.ok(s.setup.canConfigure,JSON.stringify(s.setup.readiness));
  const argument=plan.configure.find(arg=>arg.startsWith('-DZEPHYR_TOOLCHAIN_VARIANT='));
  assert.equal(argument,'-DZEPHYR_TOOLCHAIN_VARIANT=zephyr'+(split?'':'/'+family));
  if (split) assert.ok(plan.configure.includes('-D'+compiler));
  const options={cwd:app,env:setup.taskEnvironment(context,s),windowsHide:true,maxBuffer:16*1024*1024};
  for (const args of [plan.configure,plan.build]) {
    console.error(family,args===plan.configure?'configuring':'building');
    try {
      await run(plan.executable,args,options);
    } catch(error) {
      const log=path.join(build,'CMakeFiles','CMakeConfigureLog.yaml');
      const detail=await fs.readFile(log,'utf8').catch(()=>'');
      if(detail) console.error(detail.slice(-3500));
      throw error;
    }
  }
  return {family,argument,...await verifyBuild(build,app,selected,options,singleThread,context,s)};
}

async function main() {
  const [python,...modules]=process.argv.slice(2);
  assert.ok(python && modules.length && process.env.ZEPHYR_BASE && process.env.ZEPHYR_SDK_INSTALL_DIR,
    'Set ZEPHYR_BASE and ZEPHYR_SDK_INSTALL_DIR and supply the Python executable and local modules');
  const tools={python:path.resolve(python),cmake:await findProgram('cmake'),ninja:await findProgram('ninja')};
  assert.ok(tools.cmake && tools.ninja,'CMake and Ninja are required');
  const root=path.resolve(__dirname,'../../.cache');
  await fs.mkdir(root,{recursive:true});
  assert.equal((await fs.lstat(root)).isSymbolicLink(),false);
  const work=await fs.mkdtemp(path.join(root,'sdk-check-'));
  try {
    const env={...process.env,PYTHONDONTWRITEBYTECODE:'1',CCACHE_DISABLE:'1'};
    for (const name of ['HOME','TEMP','TMP','TMPDIR','USERPROFILE','LOCALAPPDATA','APPDATA','XDG_CACHE_HOME']) env[name]=work;
    for (const name of ['ZEPHYR_TOOLCHAIN_VARIANT','CROSS_COMPILE','TOOLCHAIN_ROOT','CMAKE_GENERATOR','CC','CXX']) delete env[name];
    await sample(path.join(work,'app'));
    const results=[];
    for (const family of ['gnu','llvm']) results.push(await buildFamily(work,env,tools,modules,family));
    const sdk=(await fs.readFile(path.join(env.ZEPHYR_SDK_INSTALL_DIR,'sdk_version'),'utf8')).trim();
    console.log(JSON.stringify({board,sdk,results},null,2));
  } finally {
    await fs.rm(work,{recursive:true,force:true,maxRetries:5});
  }
}

main().catch(error=>{
  for(const log of [error.stdout,error.stderr]) if(log) console.error(log.slice(-1800));
  console.error(error.stack);
  process.exitCode=1;
});
