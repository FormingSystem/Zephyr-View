'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {clearToolchainDiscovery} = require('../extension/toolchainDiscoveryCache');

const vscode = {workspace:{isTrusted:true}, l10n:{t:value=>value}, window:{}};
const loader=Module._load;
let selection,catalog,environment;
try{
  Module._load=function(name,parent,...rest){
    if(name==='vscode')return vscode;
    if(name==='./boardCatalog' && parent.filename.endsWith('compiler_catalog.js'))
      return {readBoards: async s=>[s.board_record]};
    return loader.call(this,name,parent,...rest);
  };
  selection=require('../extension/compiler_selection');
  catalog=require('../extension/compiler_catalog');
  environment=require('../extension/environment');
}finally{Module._load=loader;}

test('configure accepts equivalent boolean cache values while preserving explicit strings', () => {
  const cache = new Map([['FLAG','TRUE'], ['DISABLED','0']]);
  const types = new Map([['FLAG','BOOL'], ['DISABLED','BOOL']]);
  const matches = (name,value,type) => selection.definition_matches(cache,{name,value,type},types);
  assert.equal(matches('FLAG','ON','BOOL'),true);
  assert.equal(matches('DISABLED','off'),true);
  assert.equal(matches('FLAG','0'),false);
  assert.equal(matches('FLAG','ON','STRING'),false);
  assert.equal(matches('MISSING','OFF','BOOL'),false);
});

const exe=process.platform==='win32'?'.exe':'';
const host_image=process.platform==='win32'?Buffer.from('MZ\0\0'):Buffer.from('#!/bin/sh\n');
const uri=file=>({scheme:'file',fsPath:file,toString:()=>file});
async function put(dir,name,contents='') {
  const file=path.join(dir,name);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,contents,{mode:0o755});
  return file;
}

// Exercise warm-cache limits on settled fixtures without sleeping on CI.
function settledClock(t) {
  const now=Date.now;
  t.mock.method(Date,'now',()=>now()+1000);
}

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-compiler-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const sdk=path.join(root,'zephyr-sdk-test'),base=path.join(root,'zephyr'),board=path.join(root,'board');
  const app=path.join(root,'app'),build=uri(path.join(root,'build'));
  await Promise.all([
    put(sdk,'sdk_version','1.0'),put(sdk,'cmake/Zephyr-sdkConfig.cmake','# package'),
    put(sdk,'cmake/zephyr/gnu/target.cmake','if(CONFIG_ARM64)\nset(CROSS_COMPILE_TARGET_arm aarch64-zephyr-elf)\nelse()\nset(CROSS_COMPILE_TARGET_arm arm-zephyr-eabi)\nendif()'),
    put(sdk,'cmake/zephyr/llvm/generic.cmake','# LLVM bootstrap'),
    put(sdk,'cmake/zephyr/llvm/target.cmake','if("${ARCH}" STREQUAL "arm")\nset(triple arm-none-eabi)\nendif()'),
    put(base,'cmake/toolchain/zephyr/generic.cmake','if(TOOLCHAIN_VARIANT_COMPILER STREQUAL "llvm")\ninclude(${ZEPHYR_SDK_INSTALL_DIR}/cmake/zephyr/llvm/generic.cmake)\nendif()'),
    put(base,'cmake/modules/FindHostTools.cmake','set(TOOLCHAIN_VARIANT_COMPILER ${_compiler})'),
    put(base,'scripts/list_boards.py','# board catalog'),put(base,'arch/arm64/Kconfig','# arm64'),
    put(board,'cpu.yaml','identifier: example/soc/cpu\narch: arm\n'),put(board,'other.yaml','identifier: example/soc/radio\narch: riscv\n')
  ]);
  const gcc=await put(sdk,'gnu/arm-zephyr-eabi/bin/arm-zephyr-eabi-gcc'+exe,host_image);
  const cross=await put(root,'external tool/bin/arm-none-eabi-gcc'+exe,host_image);
  const other=await put(root,'external tool/bin/powerpc-other-gcc'+exe,host_image);
  await put(root,'external tool/bin/foreign-elf-gcc'+exe,process.platform==='win32'?Buffer.from([0x7f,69,76,70]):Buffer.from('MZ\0\0'));
  await put(root,'external tool/bin/gcc'+exe);
  const s={folder:{uri:uri(root)},build,setup:{app,board:'example//cpu',cacheStatus:'absent',argsText:''},
    target:{cache:new Map()},tools:{},manifest:{},board_record:{name:'example',socs:['soc'],directories:[board]},
    environment:{ZEPHYR_SDK_INSTALL_DIR:root,ZEPHYR_BASE:base,PATH:path.dirname(cross)}};
  const values=new Map(),context={workspaceState:{keys:()=>[...values.keys()],get:(key,fallback)=>values.get(key)??fallback,update:(key,value)=>values.set(key,value)}};
  return {root,sdk,base,gcc,cross,other,s,context,values};
}

test('an incomplete LLVM bootstrap cannot be offered when the checkout requires it',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const families=async()=>(await catalog.sdk_catalog(sdk,base,{arch:'arm'})).options.map(o=>o.family);
  const file=path.join(sdk,'cmake/zephyr/llvm/generic.cmake');
  assert.deepEqual(await families(),['gnu','llvm']);
  await fs.unlink(file);
  assert.deepEqual(await families(),['gnu']);
  assert.ok((await catalog.toolchain_variants(base)).includes('zephyr/llvm'),'checkout capability remains');
  await fs.mkdir(file);
  assert.deepEqual(await families(),['gnu'],'a directory cannot be included');
  await fs.rmdir(file);
  await fs.writeFile(file,'');
  assert.deepEqual(await families(),['gnu','llvm'],'the next discovery sees an SDK repair, even an empty include');
  await fs.unlink(file);
  const sdkFile='${ZEPHYR_SDK_INSTALL_DIR}/cmake/zephyr/llvm/generic.cmake';
  for (const [command,required] of [
    ['include("'+sdkFile+'")',true],
    ['include('+sdkFile+' OPTIONAL)',false],
    ['include(${VENDOR_ROOT}/llvm/generic.cmake)',false],
    ['include('+sdkFile+' OPTIONAL)\nendif()\nfunction(unused)\ninclude('+sdkFile+')\nendfunction()\nif(FALSE)',false],
    ['if(EXISTS "'+sdkFile+'")\ninclude('+sdkFile+')\nendif()',false],
    ['include('+sdkFile+' OPTIONAL)\nelse()\ninclude('+sdkFile+')',false]
  ]) {
    await put(base,'cmake/toolchain/zephyr/generic.cmake',[
      'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL "gnu")',
      'elseif(TOOLCHAIN_VARIANT_COMPILER STREQUAL "llvm")',command,'endif()'
    ].join('\n'));
    assert.deepEqual(await families(),required?['gnu']:['gnu','llvm'],command);
  }
});

test('LLVM requires the final local clang config even with a working driver and target',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const dir='cmake/zephyr/llvm/',target=dir+'target.cmake';
  const rule=await fs.readFile(path.join(sdk,target),'utf8');
  const config='--config=${ZEPHYR_SDK_INSTALL_DIR}/'+dir+'clang_compiler_rt.cfg';
  const append='list(APPEND TOOLCHAIN_C_FLAGS '+config+')';
  const families=async()=>(await catalog.sdk_catalog(sdk,base,{arch:'arm'})).options.map(o=>o.family);
  await put(sdk,target,[rule,append,'list(APPEND TOOLCHAIN_LD_FLAGS '+config+')'].join('\n'));
  assert.deepEqual(await families(),['gnu']);
  const file=await put(sdk,dir+'clang_compiler_rt.cfg','--rtlib=compiler-rt');
  assert.deepEqual(await families(),['gnu','llvm']);
  await fs.unlink(file);
  assert.deepEqual(await families(),['gnu'],'a cached target does not outlive the required config');
  await fs.mkdir(file);
  assert.deepEqual(await families(),['gnu'],'a directory is not a configuration file');
  await fs.rmdir(file);
  for (const statement of [
    'if(CONFIG_VENDOR)\n'+append+'\nendif()',
    'set(ZEPHYR_SDK_INSTALL_DIR ${VENDOR_ROOT})\n'+append,
    append+'\nlist(REMOVE_ITEM TOOLCHAIN_C_FLAGS '+config+')',
    append.replace('clang_compiler_rt','${BOARD}'),append.replace('clang_compiler_rt','../outside'),
    append.replace('ZEPHYR_SDK_INSTALL_DIR','VENDOR_ROOT')
  ]) {
    await put(sdk,target,rule+'\n'+statement);
    assert.deepEqual(await families(),['gnu','llvm'],statement);
  }
  await put(sdk,target,rule+'\nlist(APPEND TOOLCHAIN_C_FLAGS "'+config+'" "'+config.replace('compiler_rt','board')+'")');
  await put(sdk,dir+'clang_compiler_rt.cfg','');
  assert.deepEqual(await families(),['gnu'],'all explicit Clang configuration files must exist');
  await put(sdk,dir+'clang_board.cfg','');
  assert.deepEqual(await families(),['gnu','llvm']);
});

test('C++ builds require a host-compatible driver from the same SDK family and image',async t=>{
  const {sdk,s,context,root,gcc}=await fixture(t);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  const choices=()=>selection.compiler_choices(context,s);
  const families=async()=>(await choices()).options.filter(o=>o.source==='sdk').map(o=>o.family);
  const both=['gnu','llvm'];
  assert.deepEqual(await families(),both,'board metadata alone has no C++ requirement');
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.buildDir=uri(path.join(root,'image'));
  const config=await put(s.target.buildDir.fsPath,'zephyr/.config','CONFIG_ARCH="arm"\nCONFIG_CPP=y\n');
  await put(root,'external tool/bin/clang++'+exe,host_image);
  assert.deepEqual(await families(),[],'a PATH tool is not a driver from the selected SDK');
  const clangxx=await put(path.dirname(clang),'clang++'+exe,host_image);
  assert.deepEqual(await families(),['llvm']);
  assert.equal((await choices()).recommendedId,'sdk:llvm');
  const gxx=await put(path.dirname(gcc),'arm-zephyr-eabi-g++'+exe,host_image);
  assert.deepEqual(await families(),both,'a repair is visible even if CMake and Kconfig files are unchanged');
  await fs.writeFile(clangxx,'unsupported');
  assert.deepEqual(await families(),['gnu']);
  await fs.unlink(gxx);
  assert.deepEqual(await families(),[]);
  await fs.writeFile(config,'CONFIG_ARCH="arm"\n# CONFIG_CPP is not set\n');
  assert.deepEqual(await families(),both,'C-only image still accepts both C drivers');
});

test('qualified board metadata recommends only the installed SDK architecture and distinguishes external tools',async t=>{
  const {s,context,gcc,other,sdk}=await fixture(t);
  const choices=await selection.compiler_choices(context,s);
  assert.equal(choices.architecture,'arm');
  assert.equal(choices.architecture_source,'board metadata');
  assert.equal(choices.recommendedId,'sdk:gnu');
  assert.equal(choices.options.find(row=>row.id==='sdk:gnu').path,gcc);
  assert.ok(!choices.options.some(row=>row.id==='sdk:llvm'));
  assert.equal(choices.options.find(row=>row.path===other).compatibility,'unverified');
  assert.equal(choices.options.filter(row=>row.source!=='sdk').length,2);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  const llvm=(await selection.compiler_choices(context,s)).options.find(row=>row.id==='sdk:llvm');
  assert.equal(llvm.path,clang);
  assert.equal(llvm.variant,'zephyr/llvm');
  s.setup.board='example//radio';
  const radio=await selection.compiler_choices(context,s);
  assert.equal(radio.architecture,'riscv');
  assert.equal(radio.recommendedId,undefined);
  assert.ok(!radio.options.some(row=>row.source==='sdk'));
});

test('legacy board identifiers and a detected source checkout resolve an installed compiler before configuration', async t=>{
  const {s,context,gcc,base}=await fixture(t);
  delete s.environment.ZEPHYR_BASE;
  s.checkout=base;
  s.setup.board='legacy_board';
  s.board_record={...s.board_record,name:'legacy_board',socs:[],qualifiers:[],revisions:[]};
  await put(s.board_record.directories[0],'legacy_board.yaml','identifier: legacy_board\narch: arm\n');
  const choices=await selection.compiler_choices(context,s);
  assert.equal(choices.target,'legacy_board');
  assert.equal(choices.architecture,'arm');
  assert.equal(choices.options.find(item=>item.id===choices.recommendedId)?.path,gcc);
  s.setup.board='legacy_board/unknown';
  assert.equal((await selection.compiler_choices(context,s)).recommendedId,undefined);
});

test('an incomplete cache for this target is identified separately; foreign and unresolved entries are suppressed',async t=>{
  const {s,context,cross}=await fixture(t);
  s.target.cache.set('CMAKE_C_COMPILER',cross);
  s.setup.cacheStatus='current';
  let choices=await selection.compiler_choices(context,s);
  assert.equal(choices.incompleteCompiler,cross);
  assert.equal(choices.configured,undefined);
  s.setup.cacheStatus='conflict';
  choices=await selection.compiler_choices(context,s);
  assert.equal(choices.incompleteCompiler,undefined);
  assert.equal(choices.configured,undefined);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache.set('CMAKE_C_COMPILER','CMAKE_C_COMPILER-NOTFOUND');
  choices=await selection.compiler_choices(context,s);
  assert.equal(choices.configured,undefined);
  assert.equal(choices.incompleteCompiler,undefined);
});

test('Twister board defaults and external variant overrides follow the exact revision and CPU', async t => {
  const {s, root} = await fixture(t);
  const board = s.board_record;
  board.revisions = ['A', 'B'];
  board.defaultRevision = 'A';
  board.qualifiers = ['soc/cpu', 'soc/radio'];
  board.directories.push(path.join(root, 'extra-board-root'));
  await put(board.directories[0], 'twister.yaml', 'arch: arm\nvariants:\n  "example@B/soc/cpu":\n    arch: arm64\n');
  await put(board.directories[1], 'twister.yaml', 'arch: x86\nvariants:\n  "example@A/soc/radio":\n    arch: riscv\n');
  for (const [target, arch] of [['example//cpu', 'arm'], ['example@B//cpu', 'arm64'],
    ['example//radio', 'riscv'], ['example@B//radio', 'arm'], ['example@C//cpu', undefined],
    ['example/soc/other', undefined]]) {
    assert.equal(await catalog.platform_architecture(board, target), arch, target);
  }
});

test('C++ cross-compile choices require a usable g++ beside the exact external GCC prefix',async t=>{
  const {s,context,cross,other,root}=await fixture(t);
  const prefix=catalog.cross_prefix(cross);
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='cross-compile';
  s.environment.CROSS_COMPILE=prefix;
  s.target.buildDir=uri(path.join(root,'application-image'));
  s.target.generated=true;
  const config=await put(s.target.buildDir.fsPath,'zephyr/.config','CONFIG_ARCH="arm"\nCONFIG_CPP=y\n');
  const choices=()=>selection.compiler_choices(context,s);
  const id='cross:'+path.normalize(cross);
  assert.equal((await choices()).recommendedId,id,'an unconfirmed image cannot impose a C++ requirement');
  s.setup.cacheStatus='current';
  await put(path.dirname(other),'powerpc-other-g++'+exe,host_image);
  await put(root,'another/bin/arm-none-eabi-g++'+exe,host_image);
  const missing=await choices();
  assert.equal(missing.recommendedId,undefined,'neither another prefix nor another root supplies this driver');
  assert.ok(!missing.options.some(row=>row.path===cross));
  assert.ok(missing.options.some(row=>row.path===other),'a complete independent prefix remains available');
  const driver=prefix+'g++'+exe;
  await fs.writeFile(driver,host_image,{mode:0o755});
  assert.equal((await choices()).recommendedId,id,'repair is observed immediately');
  await fs.writeFile(driver,'not an executable');
  assert.equal((await choices()).recommendedId,undefined,'recheck the companion even when GCC has not changed');
  await fs.writeFile(config,'CONFIG_ARCH="arm"\n# CONFIG_CPP is not set\n');
  assert.equal((await choices()).recommendedId,id,'C-only cross builds still accept GCC alone');
});

test('Windows casing aliases do not make an explicit cross compiler ambiguous', {skip:process.platform!=='win32'},async t=>{
  const {s,context,cross}=await fixture(t);
  const bin=path.dirname(cross),alias=path.join(path.dirname(bin),'BIN');
  const drive=bin.replace(/^[A-Za-z]:/,value=>value===value.toUpperCase() ? value.toLowerCase() : value.toUpperCase());
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='cross-compile';
  s.environment.CROSS_COMPILE=catalog.cross_prefix(cross);
  s.environment.PATH=[drive,alias].join(path.delimiter);
  const matching=rows=>rows.filter(row=>row.label===path.basename(cross));
  const accesses=[],access=fs.access;
  t.mock.method(fs,'access',(file,...args)=>{
    if (path.basename(file)===path.basename(cross)) accesses.push(file);
    return access(file,...args);
  });
  const view=await selection.compiler_choices(context,s);
  assert.equal(view.recommendedId,'cross:'+cross);
  assert.deepEqual(matching(view.options).map(row=>row.path),[cross],'keep the explicit prefix spelling');
  assert.deepEqual(accesses,[cross],'probe the driver only once');

  // Case-sensitive Windows subtrees may resolve BIN and bin differently.
  // Simulate two physical directories without needing elevated permissions.
  await put(alias,path.basename(cross),host_image);
  const realpath=fs.realpath;
  t.mock.method(fs,'realpath',file=>file===alias ? Promise.resolve(alias) : realpath(file));
  const distinct=await catalog.cross_catalog(s,{PATH:alias},s.environment.CROSS_COMPILE,[],undefined,{arch:'arm'});
  assert.equal(matching(distinct).length,2,'do not persist a previous alias decision');
});

test('an unresolved requested GNU prefix cannot recommend another compiler simply because its architecture matches', async t=>{
  const {s,context,cross}=await fixture(t);
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='cross-compile';
  s.environment.CROSS_COMPILE='not-installed-';
  assert.equal((await selection.compiler_choices(context,s)).recommendedId,undefined);
  s.environment.CROSS_COMPILE=path.basename(catalog.cross_prefix(cross));
  const resolved=await selection.compiler_choices(context,s);
  assert.equal(resolved.options.find(item=>item.id===resolved.recommendedId)?.path,cross);
});

test('cross compiler discovery follows Zephyr board-qualified prefixes and cache precedence',async t=>{
  const {s,context,root,cross}=await fixture(t);
  const local=await put(root,'private tools/arm-dev-gcc'+exe,host_image);
  const scoped='CROSS_COMPILE_example_soc_cpu',prefix=catalog.cross_prefix(local);
  const options=()=>selection.compiler_choices(context,s);
  const recommended=async()=>{
    const view=await options();
    return view.options.find(row=>row.id===view.recommendedId)?.path;
  };
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='cross-compile';
  s.environment.CROSS_COMPILE=catalog.cross_prefix(cross);
  s.environment.CROSS_COMPILE_example_soc_radio='unused-';
  s.environment[scoped]=prefix;
  assert.equal(await recommended(),local,'resolve an omitted SoC and discover the qualified directory outside PATH');
  s.setup.board='example@1.2.0/soc/cpu';
  assert.equal(await recommended(),local,'board revision is not part of the variable name');
  s.environment[scoped]='missing-';
  assert.equal(await recommended(),undefined,'an absent board tool cannot fall back to a different global compiler');
  s.environment[scoped]='';
  assert.equal(await recommended(),undefined,'a defined empty prefix still masks lower priorities');
  s.environment[scoped]=prefix;
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',cross],['ZEPHYR_TOOLCHAIN_VARIANT','cross-compile'],
    ['CROSS_COMPILE',catalog.cross_prefix(cross)]]);
  const plan=(args=[])=>selection.compiler_request(context,s,s.setup,args);
  assert.equal(await recommended(),cross,'even the global cache value precedes a board environment value');
  assert.equal(plan().conflict,false);
  s.target.cache.set(scoped,prefix);
  assert.equal(await recommended(),local);
  assert.equal(plan().conflict,true,'the qualified prefix conflicts with the recorded C driver');
  delete s.environment.ZEPHYR_TOOLCHAIN_VARIANT;
  assert.equal(plan().conflict,true,'keep the current cache variant when only a prefix is provided');
  assert.equal(plan(['-D'+scoped+'='+catalog.cross_prefix(cross)]).conflict,false,'a matching -D update wins');
  s.target.cache.delete(scoped);
  s.setup.argsText=scoped+'='+prefix;
  const explicit=await options();
  assert.equal(explicit.reason,'explicit');
  assert.equal(explicit.options.find(row=>row.path===local)?.source,'prefix');
  assert.equal(explicit.recommendedId,undefined,'do not override a manual board definition');
});

test('official SDK family and external prefix travel with the selected app/board into a fresh build',async t=>{
  const {s,context,gcc,cross,other}=await fixture(t);
  const choices=await selection.compiler_choices(context,s);
  const args=['-DKEEP=value'];
  const plan=()=>selection.compiler_request(context,s,s.setup,args);
  await selection.select_compiler(context,s,'sdk:gnu',choices.scope);
  assert.deepEqual(plan().args,['-DZEPHYR_TOOLCHAIN_VARIANT=zephyr/gnu',...args]);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',gcc],['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','gnu']]);
  assert.ok(!plan().conflict);
  assert.ok(selection.definition_matches(s.target.cache,{name:'ZEPHYR_TOOLCHAIN_VARIANT',value:'zephyr/gnu'}));
  const external=choices.options.find(row=>row.path===other);
  assert.ok(await selection.select_compiler(context,s,external.id,choices.scope));
  assert.ok(plan().conflict);
  const cmake_prefix_arg='-DCROSS_COMPILE='+external.prefix.split(path.sep).join('/');
  assert.deepEqual(plan().args,['-DZEPHYR_TOOLCHAIN_VARIANT=cross-compile',cmake_prefix_arg,...args]);
  s.build=uri(s.build.fsPath+' 2');
  s.setup.cacheStatus='absent';
  assert.ok(!plan().conflict);
  assert.ok(plan().args.includes(cmake_prefix_arg));
  assert.ok(!await selection.select_compiler(context,s,'auto',choices.scope));
  s.setup.board='example//radio';
  assert.deepEqual(plan().args,args);
  s.setup.board='example//cpu';
  s.setup.argsText='CROSS_COMPILE=own-input-';
  const protected_args=['-DCROSS_COMPILE=own-input-'];
  assert.deepEqual(selection.compiler_request(context,s,s.setup,protected_args).args,protected_args);
  const protected_view=await selection.compiler_choices(context,s);
  assert.equal(protected_view.reason,'explicit');
  assert.ok(await selection.select_compiler(context,s,'cross:'+cross,protected_view.scope));
  assert.equal((await selection.compiler_choices(context,s)).overridden,true);
  assert.equal(protected_view.configured,undefined);
});

test('manual parameters keep their text, order and board scope while an explicit picker choice takes precedence',async t=>{
  const {s,context,cross,gcc}=await fixture(t);
  const original=['-DKEEP=with space','-DZEPHYR_TOOLCHAIN_VARIANT:STRING=zephyr/llvm',
    '-DCROSS_COMPILE_example_soc_radio=keep-radio-','-DCROSS_COMPILE_example_soc_cpu=prior-cpu-',
    '-DCMAKE_C_COMPILER:FILEPATH='+gcc,'-DCROSS_COMPILE_another_board=keep-board-','-DKEEP2=v'];
  s.setup.argsText=original.map(arg=>arg.slice(2)).join('\r\n');
  const original_text=s.setup.argsText;
  const view=await selection.compiler_choices(context,s);
  assert.equal(view.reason,'explicit');
  assert.equal(view.target,'example/soc/cpu');
  assert.deepEqual(view.requestedDefinitions,[original[1],original[3],original[4]].map(arg=>arg.slice(2)));
  vscode.window.showInputBox=async()=>'arm-none-eabi-';
  assert.ok(await selection.choose_external_compiler(context,s,view.scope,true,()=>true));
  const plan=args=>selection.compiler_request(context,s,s.setup,args);
  const retained=[original[0],original[2],original[5],original[6]];
  const selected=['-DZEPHYR_TOOLCHAIN_VARIANT=cross-compile','-DCROSS_COMPILE='+catalog.cross_prefix(cross).split(path.sep).join('/')];
  assert.deepEqual(plan(original).args,[...selected,...retained]);
  assert.equal(s.setup.argsText,original_text);
  const active=await selection.compiler_choices(context,s);
  assert.equal(active.overridden,true);
  assert.notEqual(active.reason,'explicit');
  assert.deepEqual(active.requestedDefinitions,view.requestedDefinitions);
  assert.equal(active.mode,'cross');
  assert.deepEqual(plan([...original,'-DOTHER=2']).args,[...selected,...retained,'-DOTHER=2']);
  const revised=original.map(arg=>arg.replace('prior-cpu-','edited-cpu-'));
  s.setup.argsText=revised.join('\n');
  assert.deepEqual(plan(revised).args,revised);
  assert.equal((await selection.compiler_choices(context,s)).overridden,false);
  await selection.forget_changed_choices(context,s,revised);
  s.setup.argsText=original_text;
  assert.deepEqual(plan(original).args,original);
  await selection.select_compiler(context,s,'sdk:gnu',view.scope);
  assert.deepEqual(plan(original).args,['-DZEPHYR_TOOLCHAIN_VARIANT=zephyr/gnu',...retained]);
  await selection.select_compiler(context,s,'auto',view.scope);
  assert.deepEqual(plan(original).args,original);
  assert.equal(s.setup.argsText,original_text);
});

test('a manually selected external GCC inside an SDK retains its selectable row',async t=>{
  const {s,context,gcc,sdk}=await fixture(t);
  await put(sdk,'gnu/arm-zephyr-eabi/bin/powerpc-other-gcc'+exe,host_image);
  const view=await selection.compiler_choices(context,s);
  vscode.window.showInputBox=async()=>catalog.cross_prefix(gcc);
  await selection.choose_external_compiler(context,s,view.scope,true,()=>true);
  const options=(await selection.compiler_choices(context,s)).options;
  const row=options.find(option=>option.selected);
  assert.equal(row.path,gcc);
  assert.equal(row.source,'prefix');
  assert.equal(row.variant,'cross-compile');
  assert.equal(options.filter(option=>option.source!=='sdk' && option.path.startsWith(sdk)).length,1);
});

test('a previous SDK of the same family cannot silently supply the compiler for a new selection',async t=>{
  const {s,context,gcc,root}=await fixture(t);
  const view=await selection.compiler_choices(context,s);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',path.join(root,'previous-sdk','arm-zephyr-eabi-gcc'+exe)],
    ['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','gnu']]);
  await selection.select_compiler(context,s,'sdk:gnu',view.scope);
  assert.ok(selection.compiler_request(context,s,s.setup,[]).conflict);
  s.target.cache.set('CMAKE_C_COMPILER',gcc);
  assert.ok(!selection.compiler_request(context,s,s.setup,[]).conflict);
  s.setup.cacheStatus='absent';
  assert.ok(!selection.compiler_request(context,s,s.setup,[]).conflict);
});

test('typed cross prefixes use discovery PATH rules and check each driver just once',async t=>{
  const {s,cross,root}=await fixture(t);
  const windows=process.platform==='win32';
  const bin=path.dirname(cross),prefix=catalog.cross_prefix(cross);
  const quote=value=>windows ? '"'+value+'"' : value;
  const missing=path.join(root,'empty tools');
  const dirs=[missing,missing+path.sep,quote(bin)].join(path.delimiter);
  s.environment=windows ? {Path:dirs} : {PATH:dirs};
  let input=path.basename(prefix);
  vscode.window.showInputBox=async()=>input;
  const opened=[],checked=[],access=fs.access,open=fs.open;
  t.mock.method(fs,'access',(file,...args)=>{checked.push(file);return access(file,...args);});
  t.mock.method(fs,'open',(file,...args)=>{opened.push(file);return open(file,...args);});
  const selected=await selection.pick_cross_compiler(s,true);
  assert.equal(selected.path,cross);
  assert.deepEqual(checked,[path.join(root,path.basename(cross)),path.join(missing,path.basename(cross)),cross]);
  assert.deepEqual(opened,[cross]);
  input=quote(prefix);
  assert.equal((await selection.pick_cross_compiler(s,true)).prefix,prefix);
  await fs.writeFile(cross,'invalid');
  await assert.rejects(selection.pick_cross_compiler(s,true),/tool prefix/,'recheck on the next selection');
  input=path.join('empty tools',path.basename(prefix));
  await fs.writeFile(cross,host_image);
  await assert.rejects(selection.pick_cross_compiler(s,true),/tool prefix/,'explicit paths do not fall back to PATH');
});

test('manual prefixed GCC selection checks the host executable, file prefix and target scope',async t=>{
  const {s,context,cross}=await fixture(t);
  const view=await selection.compiler_choices(context,s);
  vscode.window.showInputBox=async()=>'arm-none-eabi-';
  assert.ok(await selection.choose_external_compiler(context,s,view.scope,true,()=>true));
  const picked=await selection.compiler_choices(context,s);
  assert.equal(picked.mode,'cross');
  assert.equal(picked.options.find(row=>row.selected).path,cross);
  vscode.window.showInputBox=async()=>'gcc';
  await assert.rejects(selection.choose_external_compiler(context,s,view.scope,true,()=>true),/tool prefix/);
  assert.ok(!catalog.cross_prefix(path.join(s.build.fsPath,'arm-none-eabi-clang'+exe)));
  assert.ok(!catalog.cross_prefix(path.join(s.build.fsPath,'arm-none-eabi-gcc-14'+exe)));
  const saved=s.setup.board;
  vscode.window.showInputBox=async()=>{s.setup.board='another';return 'arm-none-eabi-';};
  assert.ok(!await selection.choose_external_compiler(context,s,view.scope,true,()=>true));
  s.setup.board=saved;
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',cross],['ZEPHYR_TOOLCHAIN_VARIANT','cross-compile']]);
  await selection.select_compiler(context,s,'auto',view.scope);
  assert.equal((await selection.compiler_choices(context,s)).variant,'zephyr');
  await selection.select_compiler(context,s,'auto',view.scope);
  assert.ok(selection.compiler_request(context,s,s.setup,[]).conflict);
  s.build=uri(s.build.fsPath+'-fresh');
  assert.deepEqual(selection.compiler_request(context,s,s.setup,[]).args,[]);
});

test('SDK views share target flags until the generated configuration changes',async t=>{
  settledClock(t);
  const {s,root}=await fixture(t);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.buildDir=uri(path.join(root,'image'));
  const image=arch=>[
    'CONFIG_ARCH="'+arch+'"','CONFIG_BOARD_TARGET="example/soc/cpu"',
    'CONFIG_SOC_TOOLCHAIN_NAME="dsp"','CONFIG_64BIT=y','CONFIG_APP_TEXT="private"'
  ].join('\r\n');
  const file=await put(s.target.buildDir.fsPath,'zephyr/.config',image('arm'));
  const read=fs.readFile,stat=fs.stat;
  let reads=0,checks=0;
  t.mock.method(fs,'stat',(path,...args)=>{
    if (path===file) checks++;
    return stat(path,...args);
  });
  t.mock.method(fs,'readFile',(path,...args)=>{
    if (path===file) reads++;
    return read(path,...args);
  });
  const scan=()=>catalog.board_facts(s,s.environment);
  const [first,second]=await Promise.all([scan(),scan()]);
  assert.equal(first.arch,'arm');
  assert.equal(first.target,'example/soc/cpu');
  assert.equal(first.config.get('CONFIG_SOC_TOOLCHAIN_NAME'),'dsp');
  assert.equal(first.config.get('CONFIG_64BIT'),'y');
  assert.equal(first.config.get('CONFIG_APP_TEXT'),'');
  assert.equal(first,second);
  assert.equal(checks,1,'simultaneous readers share one configuration version check');
  assert.equal(await scan(),first);
  assert.equal(checks,2,'the next refresh checks for edits immediately');
  assert.equal(reads,1);
  clearToolchainDiscovery();
  assert.equal((await scan()).arch,'arm');
  assert.equal(reads,2);
  await put(root,'reconfigured',image('arc'));
  await fs.rename(path.join(root,'reconfigured'),file);
  assert.equal((await scan()).arch,'arc','same size replacement takes effect immediately');
  assert.equal(reads,3);
  s.setup.readiness={build:['configureFailed']};
  assert.notEqual((await scan()).source,'.config');
  s.setup.readiness=undefined;
  await fs.unlink(file);
  assert.notEqual((await scan()).source,'.config');
  await fs.writeFile(file,'CONFIG_APP_TEXT="partial"');
  assert.notEqual((await scan()).source,'.config');
  await fs.writeFile(file,image('riscv'));
  assert.equal((await scan()).arch,'riscv');
});

test('LLVM target labels follow nested ARCH and Kconfig branches without guessing a default',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if("${ARCH}" STREQUAL "arm")',
    '  if(DEFINED CONFIG_MAINLINE)','    set(triple armv8m.main-none-eabi)',
    '  elseif(DEFINED CONFIG_BASELINE)','    set(triple armv8m.base-none-eabi)',
    '  else()','    set(triple "arm-none-eabi")','  endif()',
    'elseif(ARCH STREQUAL arm64)','  set(triple aarch64-none-elf)',
    'elseif(ARCH STREQUAL riscv)',
    '  if(CONFIG_64BIT)','    set(triple riscv64-none-elf)',
    '  else()','    set(triple riscv32-none-elf)','  endif()','endif()',
    'if(DEFINED triple)','set(CMAKE_C_COMPILER_TARGET ${triple})','unset(triple)','endif()'
  ].join('\n'));
  const label=async(arch,config)=>(await catalog.sdk_catalog(sdk,base,{arch,config})).options
    .find(row=>row.family==='llvm')?.label;
  assert.equal(await label('arm'),'LLVM · Clang','different CPU targets need the generated build flags');
  assert.equal(await label('arm',new Map([['CONFIG_MAINLINE','y'],['CONFIG_BASELINE','y']])),
    'LLVM · Clang · armv8m.main-none-eabi');
  assert.equal(await label('arm',new Map([['CONFIG_BASELINE','y']])),
    'LLVM · Clang · armv8m.base-none-eabi');
  assert.equal(await label('arm',new Map()),'LLVM · Clang · arm-none-eabi');
  assert.equal(await label('arm64'),'LLVM · Clang · aarch64-none-elf');
  assert.equal(await label('riscv'),'LLVM · Clang');
  assert.equal(await label('riscv',new Map()),'LLVM · Clang · riscv32-none-elf');
  assert.equal(await label('riscv',new Map([['CONFIG_64BIT','y']])),'LLVM · Clang · riscv64-none-elf');
  assert.equal(await label('arc'),undefined);
  await fs.writeFile(file,'if(ARCH STREQUAL arm)\nset(triple ${vendor_triple})\nendif()');
  assert.equal(await label('arm',new Map()),'LLVM · Clang');
});

test('LLVM picker respects the actual C compiler target, including reversed ARCH comparisons',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    '#[=[','if(ARCH STREQUAL arc)','set(CMAKE_C_COMPILER_TARGET unused)','endif()',']=]',
    'if("arm" STREQUAL "${ARCH}")',
    '  set(triple unused-arm-helper)',
    '  if(CONFIG_ARMV8_M_MAINLINE)',
    '    set(CMAKE_C_COMPILER_TARGET "armv8m.main-none-eabi")',
    '  else()',
    '    set(CMAKE_C_COMPILER_TARGET arm-none-eabi)',
    '  endif()',
    'elseif(arm64 STREQUAL ARCH)',
    '  set(triple aarch64-none-elf)',
    '  set(CMAKE_C_COMPILER_TARGET "${triple}")',
    '  unset(triple)',
    'elseif(ARCH STREQUAL riscv)',
    '  set(CMAKE_CXX_COMPILER_TARGET riscv64-none-elf)',
    '  set(CMAKE_C_COMPILER_TARGET ${vendor_target})',
    'endif()'
  ].join('\n'));
  const label=async(arch,config)=>(await catalog.sdk_catalog(sdk,base,{arch,config})).options
    .find(row=>row.family==='llvm')?.label;
  assert.equal(await label('arm'),'LLVM · Clang','unknown config must not promote an unrelated helper');
  assert.equal(await label('arm',new Map()),'LLVM · Clang · arm-none-eabi');
  assert.equal(await label('arm',new Map([['CONFIG_ARMV8_M_MAINLINE','y']])),'LLVM · Clang · armv8m.main-none-eabi');
  assert.equal(await label('arm64'),'LLVM · Clang · aarch64-none-elf');
  assert.equal(await label('riscv'),'LLVM · Clang');
  assert.equal(await label('arc'),undefined);
  for (const assignment of [
    'set(CMAKE_C_COMPILER_TARGET ${vendor_target})',
    'set(CMAKE_C_COMPILER_TARGET one)\nset(CMAKE_C_COMPILER_TARGET two)',
    'set(CMAKE_C_COMPILER_TARGET one)\nunset(CMAKE_C_COMPILER_TARGET)',
    'unset(triple)\nset(CMAKE_C_COMPILER_TARGET ${triple})'
  ]) {
    await fs.writeFile(file,'if(ARCH STREQUAL arm)\nset(triple stale)\n'+assignment+'\nendif()');
    assert.equal(await label('arm'),'LLVM · Clang',assignment);
  }
});

test('LLVM helper guards distinguish a known target, false constants and an unresolved triple',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const label=async(value,guard)=>{
    await put(sdk,'cmake/zephyr/llvm/target.cmake',[
      'if(ARCH STREQUAL arm)','set(triple '+value+')','endif()',
      'if('+guard+')','set(CMAKE_C_COMPILER_TARGET selected-${ARCH})','else()',
      'set(CMAKE_C_COMPILER_TARGET fallback-${ARCH})','endif()'
    ].join('\n'));
    return (await catalog.sdk_catalog(sdk,base,{arch:'arm',config:new Map()})).options.find(o=>o.family==='llvm')?.label;
  };
  await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if(ARCH STREQUAL arm)','set(triple armv8m.main-none-eabi)','endif()',
    'if(triple)','set(CMAKE_C_COMPILER_TARGET ${triple})','unset(triple)','endif()'
  ].join('\n'));
  const arm=await catalog.sdk_catalog(sdk,base,{arch:'arm'});
  assert.equal(arm.options.find(o=>o.family==='llvm')?.label,'LLVM · Clang · armv8m.main-none-eabi');
  const yes='LLVM · Clang · selected-arm',no='LLVM · Clang · fallback-arm';
  assert.equal(await label('armv8m.main-none-eabi','triple'),yes);
  assert.equal(await label('armv8m.main-none-eabi','NOT "${triple}" STREQUAL ""'),yes);
  assert.equal(await label('arm-none-eabi','"arm-none-eabi" STREQUAL triple'),yes);
  assert.equal(await label('arm-none-eabi','triple STREQUAL "armv7m-none-eabi"'),no);
  assert.equal(await label('OFF','triple'),no);
  assert.equal(await label('OFF','NOT triple STREQUAL ""'),yes);
  assert.equal(await label('""','DEFINED triple AND NOT triple'),yes);
  assert.equal(await label('""','triple STREQUAL ""'),yes);
  for (const guard of ['triple','NOT triple STREQUAL ""','"${triple}" STREQUAL "arm"'])
    assert.equal(await label('${UNKNOWN}',guard),'LLVM · Clang');
  for (const guard of ['"triple"','triple STREQUAL "${DYNAMIC}"','triple STREQUAL vendor_value'])
    assert.equal(await label('arm-none-eabi',guard),'LLVM · Clang');
});

test('LLVM targets shared by multiple architectures honor compound flag tests and unknown inputs',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if("arm" STREQUAL ARCH OR',
    '   "${ARCH}" STREQUAL "arm64")',
    '  if(DEFINED CONFIG_64BIT AND NOT CONFIG_FORCE_32)',
    '    set(triple aarch64-none-elf)',
    '  elseif(CONFIG_V7 OR CONFIG_V8)',
    '    set(triple armv7m-none-eabi)',
    '  else()','    set(triple arm-none-eabi)','  endif()',
    'elseif(ARCH STREQUAL riscv OR VENDOR_ARCH)',
    '  set(triple vendor-unknown)',
    'endif()'
  ].join('\n'));
  const label=async(arch,flags)=>(await catalog.sdk_catalog(sdk,base,{
    arch,config:flags && new Map(flags.map(flag=>[flag,'y']))
  })).options.find(option=>option.family==='llvm')?.label;
  assert.equal(await label('arm'),'LLVM · Clang','no build flags');
  assert.equal(await label('arm64',['CONFIG_64BIT']),'LLVM · Clang · aarch64-none-elf');
  assert.equal(await label('arm',['CONFIG_64BIT','CONFIG_FORCE_32','CONFIG_V8']),'LLVM · Clang · armv7m-none-eabi');
  assert.equal(await label('arm',[]),'LLVM · Clang · arm-none-eabi');
  assert.equal(await label('riscv',[]),undefined,'a vendor variable does not declare a supported architecture');
  assert.equal(await label('x86',[]),undefined);
  const gnu='if(CONFIG_OPTION OR VENDOR_UNKNOWN)\nset(CROSS_COMPILE_TARGET_arc arc-custom)\nelse()\nset(CROSS_COMPILE_TARGET_arc arc-default)\nendif()';
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arc',config:new Map()}),undefined);
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arc',config:new Map([['CONFIG_OPTION','y']])}),'arc-custom');
});

test('literal architecture lists gate SDK targets at the point of use across builds',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const rules=[
    'set(cores "arm;arm64")',
    'if((ARCH IN_LIST cores) AND CONFIG_FAST)',
    '  set(triple tuned)',
    'endif()',
    'list(APPEND cores riscv)',
    'if(("${ARCH}" IN_LIST cores) AND NOT CONFIG_FAST)',
    '  set(triple common)',
    'endif()'
  ].join('\n');
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',rules);
  const label=async(arch,fast)=>(await catalog.sdk_catalog(sdk,base,{
    arch,config:fast===undefined ? undefined : new Map(fast ? [['CONFIG_FAST','y']] : [])
  })).options.find(row=>row.family==='llvm')?.label;
  assert.deepEqual(await Promise.all([label('arm',true),label('arm64',false),label('riscv',true),
    label('riscv',false),label('arm'),label('x86',false)]),
    ['LLVM · Clang · tuned','LLVM · Clang · common',undefined,'LLVM · Clang · common',undefined,undefined]);
  const gnu=rules.replaceAll('set(triple','set(CROSS_COMPILE_TARGET_riscv');
  assert.equal(catalog.sdk_triplet(gnu,{arch:'riscv',config:new Map()}),'common');
  assert.equal(catalog.sdk_triplet(gnu,{arch:'riscv'}),undefined);
  for (const edit of ['set(cores "${VENDOR}")','unset(cores)','if(EXT)\nlist(APPEND cores arm)\nendif()',
    'list(REMOVE_ITEM cores arm)']) {
    await fs.writeFile(file,'set(cores arm)\n'+edit+'\nif(ARCH IN_LIST cores)\nset(triple unsafe)\nendif()');
    assert.equal(await label('arm',true),undefined);
  }
  await fs.writeFile(file,'set(cores arm)\nif(NOT ARCH IN_LIST cores)\nset(triple unknown)\nendif()');
  assert.equal(await label('x86',true),undefined);
  await fs.writeFile(file,rules.replace('arm;arm64','x86'));
  assert.equal(await label('arm',true),undefined);
  assert.equal(await label('x86',true),'LLVM · Clang · tuned');
});

test('grouped ARCH and Kconfig checks select GNU and LLVM targets, ignoring quoted samples',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const script=[
    'message(STATUS "Example: if(ARCH STREQUAL arc) set(triple unused) endif()")',
    'if((ARCH STREQUAL arm) OR (("arm64" STREQUAL "${ARCH}")))',
    '  if((CONFIG_V8 OR DEFINED CONFIG_V7) AND NOT (CONFIG_SMALL OR CONFIG_BASE))',
    '    set(triple arm-main)',
    '  else()','    set(triple arm-base)','  endif()',
    'elseif((ARCH STREQUAL riscv) OR VENDOR_ARCH)','  set(triple other)','endif()'
  ].join('\n');
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',script);
  const label=async(arch,flags)=>(await catalog.sdk_catalog(sdk,base,{
    arch,config:flags && new Map(flags.map(name=>['CONFIG_'+name,'y']))
  })).options.find(row=>row.family==='llvm')?.label;
  assert.equal(await label('arm'),'LLVM · Clang','missing build flags');
  assert.equal(await label('arm',['V8']),'LLVM · Clang · arm-main');
  assert.equal(await label('arm64',['V7']),'LLVM · Clang · arm-main');
  assert.equal(await label('arm',['V8','BASE']),'LLVM · Clang · arm-base');
  assert.equal(await label('riscv',[]),undefined,'unknown alternative');
  assert.equal(await label('arc',[]),undefined,'quoted example');
  const gnu=script.replaceAll('set(triple ','set(CROSS_COMPILE_TARGET_arm ');
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm'}),undefined);
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm',config:new Map()}),'arm-base');
  await fs.writeFile(file,'if((ARCH STREQUAL arm)\nset(triple partial)\nendif()');
  assert.equal(await label('arm',[]),undefined,'incomplete outer command');
});

test('LLVM discovery requires guarded targets, not unrelated ARCH flags or disabled assignments',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if(ARCH STREQUAL x86)','  list(APPEND TOOLCHAIN_C_FLAGS -m32)','endif()',
    'if((ARCH STREQUAL arm OR ARCH STREQUAL arm64) AND CONFIG_BOARD_LLVM)',
    '  set(triple arm-vendor)','elseif(CONFIG_ALLOW AND "riscv" STREQUAL ARCH)',
    '  set(triple riscv-vendor)','elseif(ARCH STREQUAL mips OR CONFIG_OTHER)',
    '  set(triple mystery)','endif()',
    'if(DEFINED triple)','  set(CMAKE_C_COMPILER_TARGET ${triple})','endif()'
  ].join('\n'));
  const label=async(arch,flags)=>(await catalog.sdk_catalog(sdk,base,{
    arch,config:flags && new Map(flags.map(name=>['CONFIG_'+name,'y']))
  })).options.find(row=>row.family==='llvm')?.label;
  assert.equal(await label('x86',[]),undefined,'flags alone are not a target');
  assert.equal(await label('arm'),undefined,'missing Kconfig facts cannot enable a conditional target');
  assert.equal(await label('arm',[]),undefined);
  assert.equal(await label('arm',['BOARD_LLVM']),'LLVM · Clang · arm-vendor');
  assert.equal(await label('arm64',['BOARD_LLVM']),'LLVM · Clang · arm-vendor');
  assert.equal(await label('riscv',['ALLOW']),'LLVM · Clang · riscv-vendor');
  assert.equal(await label('mips',[]),undefined,'an OR branch can match without testing ARCH');
  assert.equal(await label('sparc',['OTHER']),undefined);
  await fs.writeFile(file,[
    'if(ARCH STREQUAL arm)','  if(CONFIG_USE_V8)','    set(triple arm-v8)','  endif()','endif()',
    'if(NOT (ARCH STREQUAL arm64))','  set(triple unknown)','endif()'
  ].join('\n'));
  assert.equal(await label('arm',[]),undefined,'a known inactive assignment cannot select an SDK');
  assert.equal(await label('arm',['USE_V8']),'LLVM · Clang','two distinct targets do not resolve a triple');
  assert.equal(await label('x86',[]),undefined);
  await fs.writeFile(file,'if(ARCH STREQUAL arm)\nset(triple incomplete)\n');
  assert.equal(await label('arm',[]),undefined,'unclosed guard');
});

test('a guarded LLVM helper cannot enable a disabled C target',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if(ARCH STREQUAL arm)','  set(triple arm-none-eabi)','endif()',
    'if(ARCH STREQUAL arm64)','  set(CMAKE_C_COMPILER_TARGET aarch64-none-elf)',
    'elseif(DEFINED triple AND CONFIG_ENABLE_LLVM)','  set(CMAKE_C_COMPILER_TARGET ${triple})','endif()'
  ].join('\n'));
  const label=async(arch,config)=>(await catalog.sdk_catalog(sdk,base,{arch,config})).options.find(o=>o.family==='llvm')?.label;
  const off=new Map(),on=new Map([['CONFIG_ENABLE_LLVM','y']]);
  assert.equal(await label('arm',off),undefined,'all assignments to the real target are disabled');
  assert.equal(await label('arm',on),'LLVM · Clang · arm-none-eabi');
  assert.equal(await label('arm'),'LLVM · Clang','unconfirmed config keeps an architecture candidate without guessing a target');
  assert.equal(await label('arm64',off),'LLVM · Clang · aarch64-none-elf');
  assert.equal(await label('arm',off),undefined,'active decisions never carry across cached programs');
  for (const reset of ['unset(CMAKE_C_COMPILER_TARGET)','set(CMAKE_C_COMPILER_TARGET)','set(CMAKE_C_COMPILER_TARGET "")']) {
    await fs.writeFile(file,['if(ARCH STREQUAL arm)','set(triple arm-none-eabi)',
      'set(CMAKE_CXX_COMPILER_TARGET ${triple})',reset,'endif()'].join('\n'));
    assert.equal(await label('arm',on),undefined,reset);
  }
  await fs.writeFile(file,'if(ARCH STREQUAL arm)\nset(triple "")\nset(CMAKE_C_COMPILER_TARGET "${triple}")\nendif()');
  assert.equal(await label('arm',on),undefined,'a known empty helper does not supply a target');
  await fs.writeFile(file,'if(ARCH STREQUAL arm)\nset(triple arm-none-eabi)\nendif()');
  assert.equal(await label('arm',off),'LLVM · Clang · arm-none-eabi','legacy metadata still declares the target directly');
});

test('LLVM targets follow ordered string edits to an initialized triple',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const label=async(commands,config=new Map(),direct=true)=>{
    await put(sdk,'cmake/zephyr/llvm/target.cmake',[
      'if(ARCH STREQUAL riscv)',...commands,'endif()',
      ...(direct?['if(DEFINED triple)','set(CMAKE_C_COMPILER_TARGET ${triple})','endif()']:[])
    ].join('\n'));
    return (await catalog.sdk_catalog(sdk,base,{arch:'riscv',config})).options.find(o=>o.family==='llvm')?.label;
  };
  const grow=['set(triple riscv)','if(CONFIG_64BIT)','string(APPEND triple 64 "-none" -elf)',
    'else()','string(APPEND triple 32 -none-elf)','endif()'];
  const rv64='LLVM · Clang · riscv64-none-elf',rv32='LLVM · Clang · riscv32-none-elf';
  const wide=new Map([['CONFIG_64BIT','y']]);
  assert.equal(await label(grow,wide),rv64);
  assert.equal(await label(grow),rv32);
  assert.equal(await label(['set(triple -none-elf)','string(PREPEND triple "${ARCH}" 64)']),rv64);
  assert.equal(await label(['set(triple "")','string(APPEND triple riscv32 -none -elf)']),rv32);
  assert.equal(await label(['set(triple riscv32-none-elf)','string(APPEND triple "")']),rv32);
  assert.equal(await label(['set(triple riscv)','string(APPEND triple ${VENDOR})','set(triple riscv32-none-elf)']),rv32);
  for (const edit of ['string(APPEND triple ${VENDOR})','string(PREPEND triple ../)',
    'string(APPEND triple "'+'x'.repeat(256)+'")','if(VENDOR)\nstring(APPEND triple 64)\nendif()',
    'foreach(item IN LISTS vendor)\nstring(APPEND triple 64)\nendforeach()'])
    assert.equal(await label(['set(triple riscv)',edit]),'LLVM · Clang',edit);
  assert.equal(await label(grow,wide,false),rv64,'legacy triple without a direct assignment');
  const direct=grow.map(cmd=>cmd.replace('triple','CMAKE_C_COMPILER_TARGET'));
  assert.equal(await label(direct,wide,false),rv64,'extend the final compiler target');
  assert.equal(await label([...direct,'string(APPEND CMAKE_C_COMPILER_TARGET ${SDK_SUFFIX})'],wide,false),
    'LLVM · Clang','an unconfirmed edit must invalidate the former target');
  assert.equal(await label(['set(triple riscv)','string(APPEND triple 64)','string(PREPEND triple tool-)',
    'string(APPEND triple -none-elf)']),'LLVM · Clang · tool-riscv64-none-elf');
  const gnu='set(CROSS_COMPILE_TARGET_arm arm)\nstring(APPEND CROSS_COMPILE_TARGET_arm -zephyr -eabi)';
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm'}),'arm-zephyr-eabi');
});

async function llvmTargetLabel(t) {
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  return async(commands,direct=false)=>{
    const lines=['if(ARCH STREQUAL riscv)',...commands,'endif()'];
    if (!direct) lines.push('if(DEFINED triple)','set(CMAKE_C_COMPILER_TARGET ${triple})','endif()');
    await put(sdk,'cmake/zephyr/llvm/target.cmake',lines.join('\n'));
    return (await catalog.sdk_catalog(sdk,base,{arch:'riscv',config:new Map()})).options.find(o=>o.family==='llvm')?.label;
  };
}

test('LLVM CONCAT assembles a fresh target without reusing a stale prefix',async t=>{
  const label=await llvmTargetLabel(t);
  const rv64='LLVM · Clang · riscv64-none-elf';
  assert.equal(await label(['set(triple obsolete)','string(CONCAT triple "${ARCH}" 64 -none -elf)']),rv64);
  assert.equal(await label(['set(triple 64)','string(CONCAT triple riscv ${triple} -none-elf)']),rv64);
  assert.equal(await label(['string(CONCAT triple riscv 64)','string(APPEND triple -none-elf)']),rv64);
  const direct='string(CONCAT CMAKE_C_COMPILER_TARGET "" riscv64 -none -elf)';
  assert.equal(await label([direct],true),rv64);
  assert.equal(await label(['set(CMAKE_C_COMPILER_TARGET obsolete)',direct],true),rv64);
  assert.equal(await label([direct,'string(CONCAT CMAKE_C_COMPILER_TARGET "")'],true),undefined);
  assert.equal(await label(['set(triple obsolete)','string(CONCAT triple "" "")']),undefined);
  for (const value of ['${SDK_CPU}','../bad','"a;b"','x'.repeat(256)])
    assert.equal(await label(['set(triple obsolete)','string(CONCAT triple riscv '+value+')']),'LLVM · Clang',value);
  assert.equal(await label(['set(triple good)','if(VENDOR)','string(CONCAT triple riscv 32)','endif()']),'LLVM · Clang');
  const gnu='string(CONCAT CROSS_COMPILE_TARGET_arm "${ARCH}" -zephyr -eabi)';
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm'}),'arm-zephyr-eabi');
});

test('case conversion uses the resolved LLVM target and does not retain a stale spelling',async t=>{
  const label=await llvmTargetLabel(t);
  const rv64='LLVM · Clang · riscv64-none-elf',initial='set(triple RISCV64-None-ELF)';
  const lower='string(TOLOWER "${triple}" triple)';
  assert.equal(await label([initial,lower]),rv64);
  assert.equal(await label(['string(TOLOWER "${ARCH}64-NONE-ELF" triple)']),rv64);
  assert.equal(await label([initial,lower,'string(TOUPPER ${triple} triple)']),'LLVM · Clang · RISCV64-NONE-ELF');
  assert.equal(await label([initial,'string(TOLOWER "${triple}" CMAKE_C_COMPILER_TARGET)'],true),rv64);
  assert.equal(await label(['set(CMAKE_C_COMPILER_TARGET RISCV64-none-elf)',
    'string(TOLOWER "${CMAKE_C_COMPILER_TARGET}" CMAKE_C_COMPILER_TARGET)'],true),rv64);
  assert.equal(await label([initial,'string(TOLOWER "" triple)']),undefined);
  assert.equal(await label(['set(triple "")','string(TOLOWER "${triple}" CMAKE_C_COMPILER_TARGET)'],true),undefined);
  for (const edit of ['string(TOLOWER "${CPU}" triple)','string(TOUPPER ../target triple)',
    'if(VENDOR)\n'+lower+'\nendif()','macro(rewrite)\n'+lower+'\nendmacro()'])
    assert.equal(await label([initial,edit]),'LLVM · Clang',edit);
  const gnu='set(CROSS_COMPILE_TARGET_arm ARM-zephyr-EABI)\nstring(TOLOWER "${CROSS_COMPILE_TARGET_arm}" CROSS_COMPILE_TARGET_arm)';
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm'}),'arm-zephyr-eabi');
});

async function llvmFlagLabels(t) {
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const on=new Map([['CONFIG_64BIT','y']]),off=new Map();
  const label=async(edit,config,guard='CONFIG_64BIT')=>{
    await put(sdk,'cmake/zephyr/llvm/target.cmake',[
      'if(ARCH STREQUAL riscv)',edit,'if('+guard+')','set(triple riscv64-none-elf)',
      'else()','set(triple riscv32-none-elf)','endif()','endif()',
      'if(DEFINED triple)','set(CMAKE_C_COMPILER_TARGET ${triple})','endif()'
    ].join('\n'));
    return (await catalog.sdk_catalog(sdk,base,{arch:'riscv',config})).options.find(o=>o.family==='llvm')?.label;
  };
  const rv64='LLVM · Clang · riscv64-none-elf',rv32='LLVM · Clang · riscv32-none-elf';
  return {label,on,off,rv32,rv64};
}

test('LLVM target guards follow local CONFIG flags instead of stale build values',async t=>{
  const {label,on,off,rv32,rv64}=await llvmFlagLabels(t);
  assert.equal(await label('set(CONFIG_64BIT OFF)',on),rv32);
  assert.equal(await label('set(CONFIG_64BIT "y")',off),rv64);
  assert.equal(await label('set(CONFIG_64BIT 0)',on),rv32);
  assert.equal(await label('set(CONFIG_64BIT NOTFOUND)',on),rv32);
  assert.equal(await label('set(CONFIG_64BIT NotFound)',off),rv64);
  assert.equal(await label('set(CONFIG_64BIT "")',on),rv32);
  assert.equal(await label('set(CONFIG_64BIT "")',off,'DEFINED CONFIG_64BIT'),rv64);
  const conditional='if(CONFIG_FORCE_SMALL)\nset(CONFIG_64BIT n)\nendif()';
  assert.equal(await label(conditional,new Map([...on,['CONFIG_FORCE_SMALL','y']])),rv32);
  assert.equal(await label(conditional,on),rv64);
  assert.equal(await label('set(CONFIG_64BIT OFF)\nset(CONFIG_64BIT ON)',off),rv64);
  for (const edit of ['set(CONFIG_64BIT ${VENDOR})','unset(CONFIG_64BIT)','set(CONFIG_64BIT)',
    'set(CONFIG_64BIT ON CACHE BOOL "flag")','set(CONFIG_64BIT OFF PARENT_SCOPE)',
    'if(VENDOR)\nset(CONFIG_64BIT n)\nendif()','macro(choose_cpu)\nset(CONFIG_64BIT n)\nendmacro()',
    'foreach(cpu IN LISTS cores)\nset(CONFIG_64BIT n)\nendforeach()']) {
    assert.equal(await label(edit,on),'LLVM · Clang',edit);
  }
  assert.equal(on.get('CONFIG_64BIT'),'y','no decision mutates the shared image facts');
});

test('LLVM distinguishes exact CONFIG y from CMake truth and unknown expressions',async t=>{
  const {label,on,off,rv32,rv64}=await llvmFlagLabels(t);
  const guard='CONFIG_64BIT STREQUAL "y"';
  for (const expression of [guard,'"y" STREQUAL CONFIG_64BIT','"${CONFIG_64BIT}" STREQUAL "y"',
    'DEFINED CONFIG_64BIT AND ("y" STREQUAL "${CONFIG_64BIT}")']) {
    assert.equal(await label('',on,expression),rv64,expression);
    assert.equal(await label('',off,expression),rv32,expression);
    assert.equal(await label('',undefined,expression),'LLVM · Clang',expression);
  }
  assert.equal(await label('',on,'NOT '+guard),rv32);
  assert.equal(await label('set(CONFIG_64BIT "y")',off,guard),rv64);
  for (const value of ['Y','ON','1','YES','""'])
    assert.equal(await label('set(CONFIG_64BIT '+value+')',on,guard),rv32,value);
  for (const edit of ['set(CONFIG_64BIT ${VENDOR})','unset(CONFIG_64BIT)'])
    assert.equal(await label(edit,on,guard),'LLVM · Clang',edit);
  for (const expression of ['CONFIG_64BIT STREQUAL y','${CONFIG_64BIT} STREQUAL "y"','"CONFIG_64BIT" STREQUAL "y"'])
    assert.equal(await label('',on,expression),'LLVM · Clang',expression);
  assert.equal(await label('',new Map([['CONFIG_64BIT','']]),guard),'LLVM · Clang','redacted Kconfig value');
});

test('SDK rules reuse parsed programs, never board decisions, and follow edits and explicit refresh',async t=>{
  const {sdk,base}=await fixture(t);
  const {sdkTargetRules}=require('../extension/toolchainDiscoveryCache');
  clearToolchainDiscovery();
  t.after(clearToolchainDiscovery);
  const read=sdkTargetRules.read.bind(sdkTargetRules);
  let parsed=0;
  t.mock.method(sdkTargetRules,'read',(key,load)=>read(key,()=>{parsed++;return load();}));
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const file=await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if(ARCH STREQUAL arm)','if(CONFIG_V8)','set(triple armv8m-none-eabi)',
    'else()','set(triple armv7m-none-eabi)','endif()','endif()'
  ].join('\n'));
  const scan=async(useV8=false)=>(await catalog.sdk_catalog(sdk,base,{
    arch:'arm',config:new Map(useV8?[['CONFIG_V8','y']]:[])
  })).options.find(row=>row.family==='llvm')?.label;
  assert.equal(await scan(),'LLVM · Clang · armv7m-none-eabi');
  assert.equal(await scan(true),'LLVM · Clang · armv8m-none-eabi');
  assert.equal(parsed,2,'one GNU and one LLVM program for two different builds');
  const changed='if(ARCH STREQUAL arm)\nset(CMAKE_C_COMPILER_TARGET arm-other)\nendif()';
  await fs.writeFile(file,changed);
  assert.equal(await scan(),'LLVM · Clang · arm-other');
  assert.equal(parsed,3,'only the changed SDK script is reparsed');
  clearToolchainDiscovery();
  assert.equal(await scan(),'LLVM · Clang · arm-other');
  assert.equal(parsed,5);
  await fs.writeFile(file,'#'+'字'.repeat(23000)+'\n'+changed.replace('arm-other','arm-large'));
  assert.equal(await scan(),'LLVM · Clang · arm-large');
  assert.equal(parsed,5,'oversized scripts in bytes bypass the shared parser cache');
});

test('target identity guards follow the selected image independently of the SDK program cache',async t=>{
  const {s,root,sdk,base}=await fixture(t);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.buildDir=uri(path.join(root,'image'));
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const rules=[
    'if(ARCH STREQUAL arm)',
    '  if((CONFIG_SOC_FAMILY MATCHES "microchip" OR CONFIG_SOC_FAMILY MATCHES "atmel") AND CONFIG_SOC)',
    '    if("sam1" STREQUAL "${CONFIG_SOC}" AND CONFIG_SOC_SERIES MATCHES "^(s1|s2)$")',
    '      set(CMAKE_C_COMPILER_TARGET arm-special)',
    '    else()','      set(CMAKE_C_COMPILER_TARGET arm-mcu)','    endif()',
    '  elseif(CONFIG_BOARD_TARGET STREQUAL "example/soc/cpu")',
    '    set(CMAKE_C_COMPILER_TARGET arm-board)',
    '  else()','    set(CMAKE_C_COMPILER_TARGET arm-other)','  endif()','endif()'
  ].join('\n');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',rules);
  const gnu=rules.replaceAll('CMAKE_C_COMPILER_TARGET','CROSS_COMPILE_TARGET_arm');
  const check=async(family,soc,expected)=>{
    await put(s.target.buildDir.fsPath,'zephyr/.config',[
      'CONFIG_ARCH="arm"','CONFIG_BOARD_TARGET="example/soc/cpu"','CONFIG_SOC_SERIES="s1"',
      'CONFIG_SOC="'+soc+'"','CONFIG_SOC_FAMILY="'+family+'"','CONFIG_APP_TEXT="private"'
    ].join('\n'));
    const facts=await catalog.board_facts(s,s.environment);
    assert.equal(facts.config.get('CONFIG_APP_TEXT'),'');
    assert.equal(catalog.sdk_triplet(gnu,facts),expected);
    const row=(await catalog.sdk_catalog(sdk,base,facts)).options.find(row=>row.family==='llvm');
    assert.equal(row.label,'LLVM · Clang · '+expected);
  };
  await check('microchip_sam','sam1','arm-special');
  await check('atmel','sam2','arm-mcu');
  await check('other','sam2','arm-board');
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm'}),undefined);
  for (const condition of ['CONFIG_APP_TEXT STREQUAL "private"','CONFIG_SOC STREQUAL "${dynamic}"',
    'CONFIG_SOC MATCHES "a.*"','CONFIG_SOC STREQUAL value','CONFIG_SOC_SERIES STREQUAL "s1"']) {
    const script=['if('+condition+')','set(CROSS_COMPILE_TARGET_arm one)','else()',
      'set(CROSS_COMPILE_TARGET_arm two)','endif()'].join('\n');
    assert.equal(catalog.sdk_triplet(script,{arch:'arm',config:new Map([['CONFIG_SOC','sam1']])}),undefined,condition);
  }
});

test('board and revision selectors follow each generated image without using its board target as a substitute',async t=>{
  const {s,root,sdk,base}=await fixture(t);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const script=[
    'set(newer "2.0;2.1.0")',
    'if(ARCH STREQUAL arm)',
    '  if(CONFIG_BOARD STREQUAL "kit" AND ("" STREQUAL "${CONFIG_BOARD_REVISION}"))',
    '    set(triple kit-original)',
    '  elseif("kit" STREQUAL "${CONFIG_BOARD}" AND CONFIG_BOARD_REVISION IN_LIST newer)',
    '    set(triple kit-new)',
    '  elseif(CONFIG_BOARD STREQUAL "kit" AND CONFIG_BOARD_REVISION STREQUAL "1.0.2")',
    '    set(triple "${CONFIG_BOARD}-${CONFIG_BOARD_REVISION}")',
    '  else()','    set(triple arm-default)','  endif()','endif()'
  ].join('\n');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',script);
  const gnu=script.replaceAll('set(triple','set(CROSS_COMPILE_TARGET_arm');
  await put(sdk,'cmake/zephyr/gnu/target.cmake',gnu);
  const cases=[
    ['kit','""','kit-original'],['kit','"1.0.2"','kit-1.0.2'],['kit','"2.1.0"','kit-new'],
    ['kit','"1.0.20"','arm-default'],['other','""','arm-default'],['kit',undefined],['kit','']
  ];
  await Promise.all(cases.map(async([board,raw,expected],i)=>{
    const buildDir=uri(path.join(root,'image-'+i));
    await put(buildDir.fsPath,'zephyr/.config',[
      'CONFIG_ARCH="arm"','CONFIG_BOARD="'+board+'"','CONFIG_BOARD_TARGET="kit@1.0.2/soc/cpu"',
      'CONFIG_BOARD_DEPRECATED_RELEASE="not-a-selector"','CONFIG_APP_TEXT="private"',
      raw===undefined?'':'CONFIG_BOARD_REVISION='+raw
    ].join('\n'));
    const facts=await catalog.board_facts({...s,target:{...s.target,buildDir}},s.environment);
    assert.equal(facts.config.get('CONFIG_BOARD'),board);
    assert.equal(facts.config.get('CONFIG_BOARD_REVISION'),raw?JSON.parse(raw):undefined);
    assert.equal(facts.config.get('CONFIG_BOARD_DEPRECATED_RELEASE'),'');
    assert.equal(facts.config.get('CONFIG_APP_TEXT'),'');
    const {triplet,options}=await catalog.sdk_catalog(sdk,base,facts);
    assert.equal(triplet,expected,'image '+i);
    assert.equal(options.find(row=>row.family==='llvm')?.label,expected?'LLVM · Clang · '+expected:'LLVM · Clang');
  }));
});

test('revision conditions distinguish literal dots, unset values and CMake rewrites from empty strings',()=>{
  const pick=(guard,prefix='',revision='1.2.0')=>{
    const config=new Map([['CONFIG_BOARD','kit'],['CONFIG_ARCH','arm']]);
    if (revision!==null) config.set('CONFIG_BOARD_REVISION',revision);
    return catalog.sdk_triplet([prefix,'if('+guard+')','set(CROSS_COMPILE_TARGET_arm hit)','else()',
      'set(CROSS_COMPILE_TARGET_arm miss)','endif()'].join('\n'),{arch:'arm',config});
  };
  const threshold='CONFIG_BOARD_REVISION VERSION_LESS "1.10"';
  assert.equal(pick(threshold),'hit');
  assert.equal(pick(threshold,'','1.10.1'),'miss');
  assert.equal(pick(threshold,'set(CONFIG_BOARD_REVISION "1.2")'),undefined);
  assert.equal(pick('"1.10" VERSION_GREATER "${CONFIG_BOARD_REVISION}"'),'hit');
  assert.equal(pick('NOT CONFIG_BOARD_REVISION VERSION_EQUAL 1.02'),'miss');
  assert.equal(pick('CONFIG_BOARD_REVISION VERSION_GREATER_EQUAL 1.2.0.0'),'hit');
  assert.equal(pick('CONFIG_BOARD_REVISION VERSION_LESS_EQUAL "1.1.99"'),'miss');
  for (const revision of [null,'','rev-A','1.2b','1.1.1.1.1','1234567890'])
    assert.equal(pick(threshold,'',revision),undefined);
  assert.equal(pick('CONFIG_BOARD_REVISION VERSION_GREATER "${MIN_REV}"'),undefined);
  const empty='CONFIG_BOARD_REVISION STREQUAL ""';
  assert.equal(pick(empty,'',''),'hit');
  assert.equal(pick(empty),'miss');
  assert.equal(pick(empty,'',null),undefined);
  assert.equal(pick('NOT CONFIG_BOARD_REVISION','',null),undefined);
  assert.equal(pick('NOT CONFIG_BOARD_REVISION','',''),'hit');
  assert.equal(pick('CONFIG_BOARD STREQUAL ""'),undefined);
  assert.equal(pick('CONFIG_BOARD_REVISION MATCHES "^1[.]2[.]0$"'),'hit');
  const exact='CONFIG_BOARD_REVISION MATCHES "^(1\\\\.2\\\\.0|2\\\\.1)$"';
  assert.equal(pick(exact),'hit');
  assert.equal(pick(exact,'','1a2b0'),'miss');
  for (const guard of ['CONFIG_BOARD_REVISION MATCHES "^1.2.0$"','CONFIG_BOARD_REVISION MATCHES "^1.*"',
    'ARCH MATCHES "^arm[.]v7$"','ARCH MATCHES "^arm\\\\.v7$"','CONFIG_BOARD_REVISION STREQUAL "${VALUE}"'])
    assert.equal(pick(guard),undefined,guard);
  for (const guard of [empty,exact,'DEFINED CONFIG_BOARD_REVISION','CONFIG_BOARD_REVISION'])
    for (const edit of ['set(CONFIG_BOARD_REVISION "1.2.0")','unset(CONFIG_BOARD_REVISION)',
      'if(VENDOR_FLAG)\nset(CONFIG_BOARD_REVISION "")\nendif()'])
      assert.equal(pick(guard,edit),undefined,guard+' after '+edit);
  assert.equal(pick('CONFIG_BOARD STREQUAL "kit"','unset(CONFIG_BOARD)'),undefined);
  assert.equal(pick('ARCH STREQUAL arm AND ('+exact+' OR '+empty+')','if(CONFIG_OFF)\nunset(CONFIG_BOARD_REVISION)\nendif()'),'hit');
  assert.equal(pick('ARCH STREQUAL arm OR '+empty,'unset(CONFIG_BOARD_REVISION)'),'hit');
});

test('SDK image guards distinguish board qualifiers, prefixes and exact names without running patterns',()=>{
  const config=new Map([['CONFIG_BOARD_TARGET','kit@2/mcu/cpu0'],['CONFIG_SOC_FAMILY','vendor_m4']]);
  const pick=(guard,prefix='')=>catalog.sdk_triplet([prefix,'if('+guard+')',
    'set(CROSS_COMPILE_TARGET_arm qualified)','else()','set(CROSS_COMPILE_TARGET_arm standard)','endif()'
  ].join('\n'),{arch:'arm',config});
  const board=pattern=>pick('CONFIG_BOARD_TARGET MATCHES "'+pattern+'"');
  for (const pattern of ['^kit@','/cpu0$','^kit@2/mcu/cpu0$','/mcu/']) assert.equal(board(pattern),'qualified');
  for (const pattern of ['^mcu','^kit$','cpu1$','kit@2/mcu$']) assert.equal(board(pattern),'standard');
  for (const pattern of ['^(dev|kit@)','(/cpu0|/cpu1)$','(/dsp/|/mcu/)','^(kit@2/mcu/cpu0|other)$'])
    assert.equal(board(pattern),'qualified',pattern);
  for (const pattern of ['^(dev|mcu)','(/mcu|/cpu1)$','(m4|cpu3)','^(kit|cpu0)$'])
    assert.equal(board(pattern),'standard',pattern);
  for (const pattern of ['(kit|)','^(kit|m.*)','(kit|mcu)0','^(kit|(mcu|cpu))','^(kit|mcu$)'])
    assert.equal(board(pattern),undefined,pattern);
  assert.equal(pick('NOT CONFIG_SOC_FAMILY MATCHES "^(other|vendor_)"'),'standard');
  for (const pattern of ['^kit.*','^kit|mcu$','[0-9]$','^${VAR}','cpu.$','^','$$']) assert.equal(board(pattern),undefined);
  assert.equal(pick('ARCH STREQUAL arm AND "${CONFIG_SOC_FAMILY}" MATCHES "^vendor_"'),'qualified');
  assert.equal(pick('NOT CONFIG_SOC_FAMILY MATCHES "_m4$"'),'standard');
  assert.equal(pick('CONFIG_SOC MATCHES "^m"'),undefined);
  for (const guard of ['DEFINED CONFIG_BOARD_TARGET','CONFIG_BOARD_TARGET','CONFIG_BOARD_TARGET MATCHES "^kit"'])
    assert.equal(pick(guard,'set(CONFIG_BOARD_TARGET other)'),undefined);
  assert.equal(pick('ARCH STREQUAL arm','unset(ARCH)'),undefined);
  assert.equal(pick('ARCH STREQUAL arm OR CONFIG_BOARD_TARGET MATCHES "^kit"','unset(CONFIG_BOARD_TARGET)'),'qualified');
  assert.equal(pick('CONFIG_BOARD_TARGET MATCHES "^kit"','if(CONFIG_OFF)\nunset(CONFIG_BOARD_TARGET)\nendif()'),'qualified');
});

test('SDK target selectors match literal revision dots in qualified board targets per image',async t=>{
  const {root,sdk,base,s}=await fixture(t);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const pattern='^(kit@1[.]2[.]0/soc/cpu|kit@2[.]1/soc/radio)$';
  const rule=pattern=>[
    'if(ARCH STREQUAL "arm")','if(CONFIG_BOARD_TARGET MATCHES "'+pattern+'")',
    'set(triple arm-qualified)','else()','set(triple arm-default)','endif()','endif()'
  ].join('\n');
  const gnu=pattern=>rule(pattern).replaceAll('set(triple','set(CROSS_COMPILE_TARGET_arm');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',rule(pattern));
  await put(sdk,'cmake/zephyr/gnu/target.cmake',gnu(pattern));
  const cases=[
    ['"kit@1.2.0/soc/cpu"','arm-qualified'],['"kit@2.1/soc/radio"','arm-qualified'],
    ['"kit@1.2.01/soc/cpu"','arm-default'],['"kit@1x2x0/soc/cpu"','arm-default'],
    ['"kit/soc/cpu"','arm-default'],['"kit@1.2.0/soc/cpu'],['kit@1.2.0/soc/cpu']
  ];
  await Promise.all(cases.map(async([raw,expected],i)=>{
    const buildDir=uri(path.join(root,'qualified-'+i));
    await put(buildDir.fsPath,'zephyr/.config','CONFIG_ARCH="arm"\nCONFIG_BOARD_TARGET='+raw);
    const facts=await catalog.board_facts({...s,target:{...s.target,buildDir}},s.environment);
    const {triplet,options}=await catalog.sdk_catalog(sdk,base,facts);
    assert.equal(triplet,expected,raw);
    assert.equal(options.find(row=>row.family==='llvm')?.label,expected?'LLVM · Clang · '+expected:'LLVM · Clang');
  }));
  const facts={arch:'arm',config:new Map([['CONFIG_BOARD_TARGET','kit@1.2.0/soc/cpu']])};
  const escaped=gnu('^kit@1\\\\.2\\\\.0/');
  assert.equal(catalog.sdk_triplet(escaped,facts),'arm-qualified');
  assert.equal(catalog.sdk_triplet('set(CONFIG_BOARD_TARGET other)\n'+escaped,facts),undefined);
  for (const unsafe of ['^kit@1.2.0/','^kit@1[.]2.0/','^kit@[0-9][.]2/','^kit@1[.].*'])
    assert.equal(catalog.sdk_triplet(gnu(unsafe),facts),undefined,unsafe);
});

test('board qualifiers select GNU and LLVM targets from consistent image identities only',async t=>{
  const {root,sdk,base,s}=await fixture(t);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const selector=[
    'if(ARCH STREQUAL "arm")',
    '  if(BOARD_QUALIFIERS STREQUAL "soc/cpu/ns" AND NORMALIZED_BOARD_TARGET STREQUAL "kit_soc_cpu_ns")',
    '    set(triple "arm-${NORMALIZED_BOARD_QUALIFIERS}")',
    '  elseif(DEFINED NORMALIZED_BOARD_QUALIFIERS AND "${BOARD_QUALIFIERS}" MATCHES "/radio$")',
    '    set(triple "${NORMALIZED_BOARD_TARGET}-radio")',
    '  else()','    set(triple arm-generic)','  endif()','endif()'
  ].join('\n');
  const script=selector.replaceAll('set(triple','set(CROSS_COMPILE_TARGET_arm');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',selector);
  await put(sdk,'cmake/zephyr/gnu/target.cmake',script);
  const cases=[
    ['kit@1.0/soc/cpu/ns','1.0','arm-soc_cpu_ns'],
    ['kit/soc/cpu/ns','','arm-soc_cpu_ns'],
    ['kit@1.0/soc/radio','1.0','kit_soc_radio-radio'],
    ['kit/soc/cpu','','arm-generic'],
    ['different/soc/cpu/ns',''],['kit@1.0/soc/cpu/ns','2.0'],
    ['kit/soc/cpu/ns',undefined],['kit@1.0//cpu/ns','1.0'],['kit/soc/../escape','']
  ];
  await Promise.all(cases.map(async([target,revision,expected],i)=>{
    const buildDir=uri(path.join(root,'image-'+i));
    await put(buildDir.fsPath,'zephyr/.config',[
      'CONFIG_ARCH="arm"','CONFIG_BOARD="kit"','CONFIG_BOARD_TARGET="'+target+'"',
      revision===undefined?'':'CONFIG_BOARD_REVISION="'+revision+'"'
    ].join('\n'));
    const facts=await catalog.board_facts({...s,target:{...s.target,buildDir}},s.environment);
    const {triplet,options}=await catalog.sdk_catalog(sdk,base,facts);
    assert.equal(triplet,expected,target);
    assert.equal(options.find(row=>row.family==='llvm')?.label,expected?'LLVM · Clang · '+expected:'LLVM · Clang');
    if (i) return;
    for (const key of ['BOARD_QUALIFIERS','NORMALIZED_BOARD_TARGET','NORMALIZED_BOARD_QUALIFIERS','CONFIG_BOARD_TARGET'])
      assert.equal(catalog.sdk_triplet('unset('+key+')\n'+script,facts),undefined,key);
    assert.equal(catalog.sdk_triplet('if(CONFIG_OFF)\nunset(BOARD_QUALIFIERS)\nendif()\n'+script,facts),expected);
  }));
  assert.equal(catalog.sdk_triplet(script,{arch:'arm',target:'kit/soc/cpu/ns'}),undefined);
});

test('exact CONFIG_ARCH guards can select LLVM only for the configured image',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const path='cmake/zephyr/llvm/target.cmake';
  const select=async(arch,configured=arch)=>{
    const config=new Map([['CONFIG_ARCH',configured]]);
    const {options}=await catalog.sdk_catalog(sdk,base,{arch,config:configured ? config : undefined});
    return options.find(row=>row.family==='llvm')?.label;
  };
  const rule=(guard,pre='')=>[pre,'set(cores arm xtensa)','if('+guard+')',
    '  set(CMAKE_C_COMPILER_TARGET "${CONFIG_ARCH}-vendor")','endif()','list(APPEND cores riscv)'].join('\n');
  for (const guard of ['CONFIG_ARCH STREQUAL arm','"arm" STREQUAL "${CONFIG_ARCH}"',
    '${CONFIG_ARCH} MATCHES "^(arm|xtensa)$"','CONFIG_ARCH IN_LIST cores',
    '(ARCH STREQUAL xtensa OR CONFIG_ARCH STREQUAL "arm") AND NOT CONFIG_DISABLED']) {
    const script=rule(guard);
    await put(sdk,path,script);
    assert.equal(await select('arm'),'LLVM · Clang · arm-vendor',guard);
    assert.equal(await select('arm',null),undefined,guard);
    assert.equal(await select('riscv'),undefined,guard);
    const gnu=script.replace('CMAKE_C_COMPILER_TARGET','CROSS_COMPILE_TARGET_arm');
    assert.equal(catalog.sdk_triplet(gnu,{arch:'arm',config:new Map([['CONFIG_ARCH','arm']])}),'arm-vendor',guard);
  }
  await put(sdk,path,rule('CONFIG_ARCH IN_LIST cores','unset(ARCH)'));
  assert.equal(await select('xtensa'),'LLVM · Clang · xtensa-vendor');
  for (const script of [rule('CONFIG_ARCH MATCHES "^arm"'),rule('NOT CONFIG_ARCH STREQUAL "riscv"'),
    rule('CONFIG_ARCH STREQUAL "arm" OR CONFIG_FAST'),rule('CONFIG_ARCH STREQUAL arm','unset(CONFIG_ARCH)')]) {
    await put(sdk,path,script);
    assert.equal(await select('arm'),undefined,script);
  }
});

test('SDK identity lists use immutable local membership and per-build facts for LLVM and GNU',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const program=[
    'set(common s1 s2)','set(series ${common} s3)','list(APPEND common s4)',
    'set(boards "example/soc/cpu;dev@2/arm")',
    'if(ARCH STREQUAL arm)',
    '  if(CONFIG_SOC_SERIES IN_LIST series AND "${CONFIG_BOARD_TARGET}" IN_LIST boards)',
    '    set(triple tuned)','  elseif(NOT CONFIG_SOC_SERIES IN_LIST common)',
    '    set(triple other)','  else()','    set(triple fallback)','  endif()','endif()',
    'list(APPEND series s4)'
  ].join('\n');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',program);
  const gnu=program.replaceAll('set(triple','set(CROSS_COMPILE_TARGET_arm');
  for (const [series,board,expected] of [['s2','example/soc/cpu','tuned'],['s4','dev@2/arm','fallback'],
    ['s3','dev@2/arm','tuned'],['s1','other','fallback'],['s5','other','other']]) {
    const facts={arch:'arm',config:new Map([['CONFIG_SOC_SERIES',series],['CONFIG_BOARD_TARGET',board]])};
    assert.equal(catalog.sdk_triplet(gnu,facts),expected);
    const {options}=await catalog.sdk_catalog(sdk,base,facts);
    assert.equal(options.find(row=>row.family==='llvm')?.label,'LLVM · Clang · '+expected);
  }
  const known={arch:'arm',config:new Map([['CONFIG_SOC_SERIES','s1'],['CONFIG_BOARD_TARGET','dev@2/arm']])};
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm',config:new Map()}),undefined);
  for (const invalid of ['${VENDOR}','prefix${common}','${common} ${UNKNOWN}','${common} PARENT_SCOPE']) {
    assert.equal(catalog.sdk_triplet(gnu.replace('${common} s3',invalid),known),undefined);
  }
  assert.equal(catalog.sdk_triplet(gnu.replace('CONFIG_SOC_SERIES IN_LIST series','CONFIG_APP_TEXT IN_LIST series'),known),undefined);
});

test('vendor target templates use the current image for each parallel SDK lookup',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/gnu/target.cmake',
    'set("CROSS_COMPILE_TARGET_${ARCH}" "${ARCH}-${CONFIG_SOC_TOOLCHAIN_NAME}_zephyr-elf")');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    'if(ARCH STREQUAL xtensa)',
    '  set(triple "${ARCH}-${CONFIG_SOC_SERIES}")',
    '  set("CMAKE_C_COMPILER_TARGET" "${triple}-${CONFIG_SOC}-elf")',
    'endif()'
  ].join('\n'));
  const names=['dsp_0','dsp-v1','audio.v2'];
  for (const name of names) {
    const target='xtensa-'+name+'_zephyr-elf';
    await put(sdk,'gnu/'+target+'/bin/'+target+'-gcc'+exe,host_image);
  }
  const choices=async name=>{
    const config=name ? new Map([['CONFIG_SOC_TOOLCHAIN_NAME',name],['CONFIG_SOC_SERIES','s1'],['CONFIG_SOC',name]]) : undefined;
    const result=await catalog.sdk_catalog(sdk,base,{arch:'xtensa',config});
    return result.options.map(option=>option.label);
  };
  const rows=await Promise.all([...names,undefined].map(choices));
  assert.deepEqual(rows.pop(),['LLVM · Clang']);
  assert.deepEqual(rows,names.map(name=>['GNU · xtensa-'+name+'_zephyr-elf','LLVM · Clang · xtensa-s1-'+name+'-elf']));
});

test('legacy SoC selectors and target templates use the same per-image alias values',async t=>{
  const {sdk,base}=await fixture(t);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const guard='DEFINED SOC_NAME AND SOC_TOOLCHAIN_NAME AND SOC_SERIES IN_LIST series AND "dsp" STREQUAL "${SOC_FAMILY}"';
  const script=['set(series s1 s2)','if(ARCH STREQUAL xtensa AND ('+guard+'))',
    '  set(triple "${SOC_NAME}-${SOC_SERIES}-${SOC_TOOLCHAIN_NAME}")',
    '  set(CMAKE_C_COMPILER_TARGET "${triple}-elf")','endif()'].join('\n');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',script);
  const facts=name=>({arch:'xtensa',config:new Map([['CONFIG_SOC',name],['CONFIG_SOC_FAMILY','dsp'],
    ['CONFIG_SOC_SERIES','s2'],['CONFIG_SOC_TOOLCHAIN_NAME','audio']])});
  const labels=await Promise.all(['m1','m2'].map(async name=>{
    const result=await catalog.sdk_catalog(sdk,base,facts(name));
    return result.options.find(row=>row.family==='llvm').label;
  }));
  assert.deepEqual(labels,['LLVM · Clang · m1-s2-audio-elf','LLVM · Clang · m2-s2-audio-elf']);

  const pick=(prefix,guard='SOC_NAME MATCHES "^m1$"')=>catalog.sdk_triplet([prefix,'if('+guard+')',
    'set(CROSS_COMPILE_TARGET_xtensa "${SOC_FAMILY}-${SOC_NAME}")','else()',
    'set(CROSS_COMPILE_TARGET_xtensa other)','endif()'].join('\n'),facts('m1'));
  assert.equal(pick(''),'dsp-m1');
  assert.equal(pick('','SOC_NAME STREQUAL "m2"'),'other');
  assert.equal(pick('set(SOC_NAME other)\nset(SOC_NAME ${CONFIG_SOC})'),'dsp-m1');
  for (const prefix of ['unset(SOC_NAME)','set(SOC_NAME ${CONFIG_BOARD})','set(CONFIG_SOC other)',
    'unset(SOC_FAMILY)','if(VENDOR)\nset(SOC_NAME changed)\nendif()'])
    assert.equal(pick(prefix),undefined,prefix);
  assert.equal(pick('','NOT SOC_UNKNOWN'),undefined);
});

test('target substitutions reject missing, shadowed, computed and non-identity fields',()=>{
  const facts={arch:'arm',config:new Map([['CONFIG_SOC','mcu'],['CONFIG_SOC_TOOLCHAIN_NAME','v2'],
    ['CONFIG_APP_TEXT','private'],['CONFIG_BOARD_TARGET','example/soc/cpu']])};
  const triplet=(template,prefix='')=>catalog.sdk_triplet(prefix+'\nset(CROSS_COMPILE_TARGET_arm '+template+')',facts);
  assert.equal(triplet('${ARCH}-${SOC_TOOLCHAIN_NAME}-${CONFIG_SOC}'),'arm-v2-mcu');
  const alias='set(SOC_TOOLCHAIN_NAME "${CONFIG_SOC_TOOLCHAIN_NAME}")';
  assert.equal(triplet('${ARCH}-${SOC_TOOLCHAIN_NAME}',alias),'arm-v2');
  assert.equal(triplet('${ARCH}-${SOC_TOOLCHAIN_NAME}','set(CONFIG_SOC_TOOLCHAIN_NAME other)\n'+alias),undefined);
  assert.equal(triplet('${ARCH}-${SOC_TOOLCHAIN_NAME}','unset(SOC_TOOLCHAIN_NAME)'),undefined);
  for (const token of ['${CONFIG_SOC_SERIES}','${CONFIG_APP_TEXT}','${CONFIG_BOARD_TARGET}',
    '${UNKNOWN}','${CONFIG_${suffix}}','${triple}','$ENV{CC}','../gcc','..','.'])
    assert.equal(triplet(token),undefined,token);
  for (const prefix of ['set(CONFIG_SOC other)','unset(CONFIG_SOC)','if(CONFIG_SOC)\nset(CONFIG_SOC m)\nendif()'])
    assert.equal(triplet('${ARCH}-${CONFIG_SOC}',prefix),undefined);
  assert.equal(triplet('${ARCH}-${CONFIG_SOC}','if(CONFIG_OFF)\nset(CONFIG_SOC m)\nendif()'),'arm-mcu');
});

test('conditional SDK triplets remain unknown until their Kconfig conditions are known',()=>{
  const script='if(CONFIG_ISA_ARCV3)\nset(CROSS_COMPILE_TARGET_arc arc64-zephyr-elf)\nelse()\nset(CROSS_COMPILE_TARGET_arc arc-zephyr-elf)\nendif()';
  assert.equal(catalog.sdk_triplet(script,{arch:'arc'}),undefined);
  assert.equal(catalog.sdk_triplet(script,{arch:'arc',config:new Map()}),'arc-zephyr-elf');
  assert.equal(catalog.sdk_triplet(script,{arch:'arc',config:new Map([['CONFIG_ISA_ARCV3','y']])}),'arc64-zephyr-elf');
});

test('SDK version constraints and recorded SDK family remain visible to discovery',async t=>{
  assert.ok(catalog.incompatible_sdk('find_package(Zephyr-sdk 1.0)','','0.17.1'));
  assert.ok(!catalog.incompatible_sdk('find_package(Zephyr-sdk 0.16...<0.18)','','0.17.1'));
  assert.ok(catalog.incompatible_sdk('find_package(Zephyr-sdk 0.16...<0.18)','','0.18'));
  assert.ok(catalog.incompatible_sdk('find_package(Zephyr-sdk 0.16)','set(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION 1.0)','1.0.1'));
  const {s,context,sdk,base}=await fixture(t);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',clang],['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','llvm']]);
  const cached=await selection.compiler_choices(context,s);
  assert.equal(cached.variant,'zephyr/llvm');
  assert.equal(cached.recommendedId,'sdk:llvm');
  assert.equal(cached.configured,clang);
  await put(base,'cmake/modules/FindHostTools.cmake','find_package(Zephyr-sdk 5.0)');
  const incompatible=await selection.compiler_choices(context,s);
  assert.equal(incompatible.reason,'unsupported');
  assert.ok(!incompatible.options.some(row=>row.source==='sdk'));
});

test('concurrent SDK catalogs share scripts and image checks while preserving target configurations and paths',async t=>{
  settledClock(t);
  const {sdk,base,gcc}=await fixture(t);
  const alias=process.platform==='win32'?sdk.replace(/^[A-Z]:/,drive=>drive.toLowerCase()):sdk+'/.';
  await put(sdk,'cmake/Zephyr-sdkConfigVersion.cmake','# package version');
  const wide=await put(sdk,'gnu/aarch64-zephyr-elf/bin/aarch64-zephyr-elf-gcc'+exe,host_image);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  const read=fs.readFile,open=fs.open;
  let reads=0,images=0,active=0,peak=0;
  t.mock.method(fs,'readFile',async (...args)=>{
    reads++;peak=Math.max(peak,++active);
    try {return await read(...args);}
    finally {active--;}
  });
  t.mock.method(fs,'open',(...args)=>{images++;return open(...args);});
  const scan=(root=sdk,config=new Map(),arch='arm')=>catalog.sdk_catalog(root,base,{arch,config});
  const wider=new Map([['CONFIG_ARM64','y']]);
  const [first,second,third,other]=await Promise.all([scan(),scan(alias),scan(sdk,wider),scan(sdk,undefined,'riscv')]);
  assert.deepEqual(first.options.map(row=>row.path),[gcc,clang]);
  assert.deepEqual(second.options.map(row=>row.path),[gcc,clang].map(file=>path.join(alias,path.relative(sdk,file))));
  assert.deepEqual(third.options.map(row=>row.path),[wide,clang]);
  assert.deepEqual(other.options,[]);
  assert.equal(reads,7,'one checkout and SDK metadata snapshot');
  assert.equal(images,3,'each distinct image header once');
  assert.equal(peak,3,'parallelize the three independent files within each stage');
  await fs.writeFile(gcc,'invalid');
  await fs.unlink(clang);
  assert.deepEqual((await scan()).options,[],'a fresh scan rechecks removal and replacement');
  assert.equal(reads,7,'unchanged declarations survive a refresh even though executables are checked again');
});

test('parallel SDKs share checkout version probes but a new version wins during a slow content read',async t=>{
  const {root,base,sdk}=await fixture(t);
  const dirs=[sdk,path.join(root,'second'),path.join(root,'third')];
  await Promise.all(dirs.slice(1).map(dir=>fs.cp(sdk,dir,{recursive:true})));
  const script=path.join(base,'cmake/toolchain/zephyr/generic.cmake');
  const host=path.join(base,'cmake/modules/FindHostTools.cmake');
  const checked=[],stat=fs.stat,read=fs.readFile;
  t.mock.method(fs,'stat',(file,...args)=>{
    if (file===script || file===host) checked.push(file);
    return stat(file,...args);
  });
  const scan=dir=>catalog.sdk_catalog(dir,base,{arch:'arm',config:new Map()});
  const batch=()=>Promise.all(dirs.map(scan));
  const first=await batch();
  assert.deepEqual(first.map(result=>result.options[0].variant),['zephyr/gnu','zephyr/gnu','zephyr/gnu']);
  assert.deepEqual(checked,[script,host]);
  assert.deepEqual(await batch(),first);
  assert.deepEqual(checked,[script,host,script,host]);

  let release,started,largeReads=0;
  const ready=new Promise(resolve=>{started=resolve;});
  const pending=new Promise(resolve=>{release=resolve;});
  await fs.writeFile(host,'find_package(Zephyr-sdk 2.0)');
  t.mock.method(fs,'readFile',async(file,...args)=>{
    const value=await read(file,...args);
    if (file===script) largeReads++;
    if (file===host && value.includes('2.0')) {started();await pending;}
    return value;
  });
  const old=scan(sdk);
  await ready;
  await put(root,'replacement','find_package(Zephyr-sdk 1.0)');
  await fs.rename(path.join(root,'replacement'),host);
  try {assert.equal((await scan(dirs[1])).options[0].variant,'zephyr');}
  finally {release();}
  assert.equal((await old).reason,'unsupported');
  largeReads=0;
  await fs.appendFile(script,'\n#'+'x'.repeat(65536));
  await batch();
  assert.equal(largeReads,1,'an oversized declaration is read once per parallel batch');
  await batch();
  assert.equal(largeReads,2,'a completed oversized read is not retained');
});

test('Windows SDK refreshes see edits made within a single filesystem tick', {skip:process.platform!=='win32'},async t=>{
  const {root,base,sdk,s,gcc}=await fixture(t);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  const config=await put(s.build.fsPath,'zephyr/.config','CONFIG_ARCH="arm"');
  const rule=arch=>'if(ARCH STREQUAL arm)\nset(triple '+arch+'-none-eabi)\nendif()';
  const script=await put(sdk,'cmake/zephyr/llvm/target.cmake',rule('armv7'));
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const stat=fs.stat;
  const tick=Date.now();
  let now=tick;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(fs,'stat',async(file,options)=>{
    const info=await stat(file,options);
    if (options?.bigint && [root,config,script,gcc].includes(file)) {
      info.mtimeMs=info.ctimeMs=BigInt(tick);
      info.mtimeNs=info.ctimeNs=BigInt(tick)*1000000n;
    }
    return info;
  });
  const families=async()=>(await catalog.sdk_catalog(sdk,base,{arch:'arm'})).options.map(row=>row.label);
  const facts=()=>catalog.board_facts(s,s.environment);
  assert.equal((await facts()).arch,'arm');
  assert.deepEqual(await families(),['GNU · arm-zephyr-eabi','LLVM · Clang · armv7-none-eabi']);
  assert.deepEqual(await catalog.sdk_directories(root),[sdk]);

  await fs.writeFile(config,'CONFIG_ARCH="arc"');
  await fs.writeFile(script,rule('armv8'));
  await fs.writeFile(gcc,Buffer.alloc(host_image.length));
  const other=path.join(root,'zephyr-sdk-extra');
  await put(other,'sdk_version','1.0');
  await put(other,'cmake/Zephyr-sdkConfig.cmake','# package');
  now+=1000;
  const current=await facts();
  assert.equal(current.arch,'arc');
  assert.deepEqual(await families(),['LLVM · Clang · armv8-none-eabi']);
  assert.deepEqual(new Set(await catalog.sdk_directories(root)),new Set([sdk,other]));
  assert.equal(await facts(),current,'the settled version is reusable');
});

test('checkout, package and compiler views share only current declarations across SDK refreshes',async t=>{
  settledClock(t);
  const {base,root,sdk}=await fixture(t);
  const host=await put(base,'cmake/modules/FindHostTools.cmake',
    'find_package(Zephyr-sdk 1.0)\nset(TOOLCHAIN_VARIANT_COMPILER gnu)');
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const vendor=path.join(root,'external');
  const script=await put(vendor,'cmake/toolchain/vendor/generic.cmake','if(TOOLCHAIN_VARIANT_COMPILER STREQUAL dsp)');
  const version=path.join(sdk,'sdk_version');
  const reads=new Map(),read=fs.readFile;
  t.mock.method(fs,'readFile',(file,...rest)=>{
    reads.set(file,(reads.get(file)||0)+1);
    return read(file,...rest);
  });
  const scan=()=>catalog.sdk_catalog(sdk,base,{arch:'arm',config:new Map()});
  const external=()=>catalog.toolchain_variants(base,vendor);
  const refresh=()=>Promise.all([catalog.toolchain_variants(base),external(),catalog.sdk_directories(root),scan()]);
  const first=await refresh();
  assert.ok(first[0].includes('zephyr/llvm'));
  assert.deepEqual(first[1],['vendor','vendor/dsp']);
  assert.deepEqual(first[2],[sdk]);
  assert.deepEqual(first[3].options.map(row=>row.family),['gnu','llvm']);
  assert.deepEqual(await refresh(),first);
  assert.equal(reads.get(script),2,'external integration is checked on each refresh');
  for (const file of [host,version,path.join(base,'cmake/toolchain/zephyr/generic.cmake')])
    assert.equal(reads.get(file),1,file);

  await fs.writeFile(version,'0.9');
  const later=new Date(Date.now()+5000);
  await fs.utimes(version,later,later);
  assert.equal((await scan()).reason,'unsupported','same-size metadata edit invalidates the version gate');
  assert.equal(reads.get(version),2);
  const other=path.join(root,'zephyr-sdk-second');
  await put(other,'sdk_version','1.0');
  const config=await put(other,'cmake/Zephyr-sdkConfig.cmake','# ready');
  await fs.utimes(root,later,later);
  assert.deepEqual(new Set(await catalog.sdk_directories(root)),new Set([sdk,other]));
  await fs.unlink(config);
  assert.deepEqual(await catalog.sdk_directories(root),[sdk]);
  await fs.unlink(script);
  assert.deepEqual(await external(),[]);
  await fs.writeFile(script,'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL risc)');
  assert.deepEqual(await external(),['vendor','vendor/risc']);
  assert.equal(reads.get(host),1,'only changed declarations are read again');
  clearToolchainDiscovery();
  await external();
  assert.equal(reads.get(host),2,'explicit refresh invalidates declaration snapshots too');
});

test('warm SDK and variant pickers share names but recheck children and retry unreadable directories',async t=>{
  settledClock(t);
  const {base,root,sdk}=await fixture(t);
  const parent=path.join(base,'cmake','toolchain');
  const vendor=path.join(parent,'vendor');
  const extra=path.join(root,'zephyr-sdk-extra');
  await fs.mkdir(vendor);
  await put(extra,'sdk_version','1.0');
  const list=fs.readdir;
  let reads=0;
  t.mock.method(fs,'readdir',async(dir,...args)=>{
    if ((dir===parent || dir===root) && ++reads===1) throw Object.assign(Error('busy'),{code:'EACCES'});
    return list(dir,...args);
  });
  const variants=()=>catalog.toolchain_variants(base);
  assert.deepEqual(await variants(),['cross-compile','zephyr']);
  assert.ok((await variants()).includes('zephyr/llvm'));
  assert.deepEqual(await catalog.sdk_directories(root),[sdk]);
  assert.equal(reads,3);
  const script=await put(vendor,'generic.cmake','set(COMPILER custom)');
  await put(extra,'cmake/Zephyr-sdkConfig.cmake','# complete');
  assert.ok((await variants()).includes('vendor'));
  assert.equal(await catalog.sdk_directory(root),undefined,'newly complete installation prevents implicit choice');
  await fs.unlink(script);
  assert.ok(!(await variants()).includes('vendor'));
  assert.equal(reads,3,'no repeat directory listing for unchanged parent directories');
  await put(parent,'new-compiler/generic.cmake','set(COMPILER custom)');
  const later=new Date(Date.now()+5000);
  await fs.utimes(parent,later,later);
  assert.ok((await variants()).includes('new-compiler'));
  assert.equal(reads,4);
  clearToolchainDiscovery();
  await Promise.all([variants(),catalog.sdk_directories(root)]);
  assert.equal(reads,6,'explicit refresh invalidates both directory snapshots');
});

test('temporarily unreadable and oversized toolchain declarations cannot poison the next picker',async t=>{
  const {base,root}=await fixture(t);
  const file=await put(root,'cmake/toolchain/custom/generic.cmake','if(TOOLCHAIN_VARIANT_COMPILER STREQUAL local)');
  let attempts=0;
  const read=fs.readFile;
  t.mock.method(fs,'readFile',async (source,...rest)=>{
    if (source===file && ++attempts===1) throw Object.assign(Error('denied'),{code:'EACCES'});
    return read(source,...rest);
  });
  const scan=()=>catalog.toolchain_variants(base,root);
  assert.deepEqual(await scan(),[]);
  assert.deepEqual(await scan(),['custom','custom/local']);
  assert.equal(attempts,2);
  await fs.writeFile(file,'#'+'x'.repeat(65536)+'\nif(TOOLCHAIN_VARIANT_COMPILER STREQUAL remote)');
  assert.deepEqual(await scan(),['custom','custom/remote']);
  assert.deepEqual(await scan(),['custom','custom/remote']);
  assert.equal(attempts,4,'large files remain readable but do not occupy the metadata cache');
});

test('SDK gates are independent per checkout and installation and refresh without masking legacy targets',async t=>{
  const {sdk,base,root}=await fixture(t);
  const other=path.join(root,'older zephyr'),legacy=path.join(root,'legacy sdk');
  await put(other,'cmake/toolchain/zephyr/generic.cmake','# old integration');
  const host=await put(other,'cmake/modules/FindHostTools.cmake','find_package(Zephyr-sdk 0.15...<0.18)');
  await put(legacy,'sdk_version','0.16');
  await put(legacy,'cmake/zephyr/target.cmake','set(CROSS_COMPILE_TARGET_arm old-arm)');
  const compiler=await put(legacy,'old-arm/bin/old-arm-gcc'+exe,host_image);
  const scan=(dir,checkout)=>catalog.sdk_catalog(dir,checkout,{arch:'arm',config:new Map()});
  const [modern,unsupported,old]=await Promise.all([scan(sdk,base),scan(sdk,other),scan(legacy,other)]);
  assert.equal(modern.options[0].variant,'zephyr/gnu');
  assert.deepEqual(unsupported,{options:[],reason:'unsupported'});
  assert.equal(old.options[0].path,compiler);
  assert.equal(old.options[0].variant,'zephyr');
  await fs.writeFile(host,'find_package(Zephyr-sdk 1.0)');
  const read=fs.readFile,files=[];
  t.mock.method(fs,'readFile',(...args)=>{files.push(args[0]);return read(...args);});
  assert.equal((await scan(legacy,other)).reason,'unsupported');
  assert.ok(!files.some(name=>name.endsWith('target.cmake')),'stop before probing incompatible compilers');
  assert.equal((await scan(sdk,other)).options[0].variant,'zephyr');
  assert.ok(!files.some(name=>name.includes(path.sep+'llvm'+path.sep)),'checkout did not opt into LLVM');
});

test('an interrupted SDK metadata read fails all waiters and the next scan retries',async t=>{
  const {sdk,base,gcc}=await fixture(t);
  const read=fs.readFile;
  let attempts=0;
  t.mock.method(fs,'readFile',async (file,...args)=>{
    if (file.endsWith('generic.cmake') && ++attempts===1) throw Object.assign(Error('offline mount'),{code:'EIO'});
    return read(file,...args);
  });
  const scan=()=>catalog.sdk_catalog(sdk,base,{arch:'arm'});
  const results=await Promise.allSettled([scan(),scan()]);
  assert.deepEqual(results.map(result=>result.reason?.code),['EIO','EIO']);
  assert.equal((await scan()).options[0].path,gcc);
  assert.equal(attempts,2);
});

test('warm SDK pickers reuse valid image headers but recheck versions, access and explicit selections', async t=>{
  settledClock(t);
  const {sdk,base,gcc}=await fixture(t);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  const scan=async()=>(await catalog.sdk_catalog(sdk,base,{arch:'arm',config:new Map()})).options.map(row=>row.path);
  const open=fs.open, access=fs.access;
  const reads=[];
  let denied=false,failOnce=true;
  t.mock.method(fs,'open',async(file,...args)=>{
    reads.push(file);
    if (file===clang && failOnce) {failOnce=false; throw Error('busy');}
    return open(file,...args);
  });
  t.mock.method(fs,'access',async(file,...args)=>{
    if (denied && file===gcc) throw Error('permission changed');
    return access(file,...args);
  });
  assert.deepEqual(await scan(),[gcc]);
  assert.deepEqual(await scan(),[gcc,clang]);
  assert.deepEqual(await scan(),[gcc,clang]);
  assert.equal(reads.length,3);
  denied=true;
  assert.deepEqual(await scan(),[clang]);
  denied=false;
  assert.equal(await catalog.executable(gcc),true);
  assert.equal(reads.length,4,'manual selection reads the file directly');
  await fs.writeFile(gcc,Buffer.alloc(host_image.length));
  const later=new Date(Date.now()+5000);
  await fs.utimes(gcc,later,later);
  assert.deepEqual(await scan(),[clang]);
  assert.equal(reads.length,5,'same-length replacement has a different version');
  clearToolchainDiscovery();
  assert.deepEqual(await scan(),[clang]);
  assert.equal(reads.length,7);
});

test('a warm compiler scan observes a replaced or removed binary and a different search path', async t => {
  const {s,context,cross,root} = await fixture(t);
  const paths = async () => (await selection.compiler_choices(context,s)).options.map(row=>row.path);
  assert.ok((await paths()).includes(cross));
  await fs.writeFile(cross,'invalid');
  assert.ok(!(await paths()).includes(cross));
  await fs.writeFile(cross,host_image);
  assert.ok((await paths()).includes(cross));
  await fs.rm(cross);
  assert.ok(!(await paths()).includes(cross));
  const custom = await put(root,'custom/compiler/arm-new-gcc'+exe,host_image);
  s.environment.PATH=path.dirname(custom);
  assert.ok((await paths()).includes(custom));
});

test('overlapping compiler scans bound directory probes and share I/O without sharing target decisions', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-compiler-probes-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const modules=64;
  await Promise.all(Array.from({length:modules},(_,i)=>fs.mkdir(path.join(root,'mod'+i))));
  const gcc=await put(root,'tools/bin/arm-cross-gcc'+exe,host_image);
  const bin=path.dirname(gcc);
  const s={folder:{uri:uri(root)},manifest:{root:uri(root+path.sep)}};
  const env={PATH:[bin,bin+path.sep,bin+path.sep+'.'].join(path.delimiter),HOMEBREW_PREFIX:root};
  const scan=arch=>catalog.cross_catalog(s,env,undefined,undefined,undefined,{arch});
  const stat=fs.stat,open=fs.open;
  let active=0,peak=0,dirs=0,images=0;
  t.mock.method(fs,'stat',async (file,options)=>{
    if (!options?.bigint || file===gcc) return stat(file,options);
    dirs++;
    peak=Math.max(peak,++active);
    try {return await stat(file,options);}
    finally {active--;}
  });
  t.mock.method(fs,'open',(...args)=>{
    images++;
    return open(...args);
  });
  const views=await Promise.all(['arm','riscv','arm'].map(scan));
  assert.deepEqual(views.map(rows=>rows.map(row=>row.compatibility)),[['architecture'],['unverified'],['architecture']]);
  assert.equal(dirs,modules+3,'one probe per workspace root, root/bin and child bin path');
  assert.equal(images,1,'only one compiler header read during overlapping refreshes');
  assert.ok(peak>1 && peak<=8,'avoid both serial discovery and an unbounded burst');

  await fs.writeFile(gcc,'invalid');
  const installed=await put(root,'mod31/bin/riscv-cross-gcc'+exe,host_image);
  assert.deepEqual((await scan('riscv')).map(row=>row.path),[installed],
    'recheck a changed image and a previously missing bin directory immediately');
  assert.equal(images,3);
});

test('parallel SDK discovery stops after ambiguity and preserves each CMake package preference', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr sdk versions '));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const hint=path.join(root,'packages'),outside=path.join(root,'packages-old','cmake');
  const dirs=Array.from({length:32},(_,index)=>path.join(hint,'zephyr-sdk-0.'+index));
  await Promise.all(dirs.map(async dir=>{
    await put(dir,'sdk_version','0.17');
    await put(dir,'cmake/Zephyr-sdkConfig.cmake','# package');
  }));
  const readFile=fs.readFile,readdir=fs.readdir;
  let active=0,peak=0,reads=0,listings=0;
  t.mock.method(fs,'readFile',async (file,options)=>{
    assert.ok(file.startsWith(hint+path.sep),'never probe a cached package outside the explicit root');
    reads++;
    peak=Math.max(peak,++active);
    try {return await readFile(file,options);}
    finally {active--;}
  });
  t.mock.method(fs,'readdir',(...args)=>{listings++;return readdir(...args);});
  const results=await Promise.all([undefined,outside,undefined].map(recorded=>catalog.sdk_directory(hint,recorded)));
  assert.deepEqual(results,[undefined,undefined,undefined]);
  assert.equal(listings,1,'ignore an out-of-scope preference when coalescing probes');
  assert.ok(peak>1 && peak<=4,'cap the number of package checks in flight');
  assert.ok(reads<=9,'one check of the root plus at most four metadata pairs');

  const chosen=[dirs[5],dirs[24]];
  assert.deepEqual(await Promise.all(chosen.map(dir=>catalog.sdk_directory(hint,path.join(dir,'cmake')))),chosen);
  assert.equal(listings,1,'explicit valid packages avoid a directory scan');
  assert.equal(await catalog.sdk_directory(undefined,path.join(chosen[0],'cmake')),chosen[0]);
});

test('SDK parent matches CMake package prefixes without losing case or silently choosing a version',async t=>{
  const {root}=await fixture(t),store=path.join(root,'store');
  const names=['Zephyr-SDK-1.0.1','ZEPHYR-sdk','zephyr-sdk_2.0','zephyr-sdk-0.17','Zephyr-sdkVendor'];
  const dirs=names.map(name=>path.join(store,name));
  for (const dir of [...dirs,path.join(store,'other-zephyr-sdk-1.0')]) {
    await put(dir,'sdk_version','1.0');
    await put(dir,'cmake/Zephyr-sdkConfig.cmake','# package');
  }
  await put(store,'Zephyr-SDK-3/sdk_version','3');
  assert.deepEqual(new Set(await catalog.sdk_directories(store)),new Set(dirs));
  assert.equal(await catalog.sdk_directory(store),undefined,'the lowercase installation is not the sole candidate');
  for (const dir of dirs) assert.equal(await catalog.sdk_directory(store,path.join(dir,'cmake')),dir);

  const single=path.join(store,'separate'),sdk=path.join(single,'Zephyr-SDK2.0');
  await put(sdk,'sdk_version','2.0');
  await put(sdk,'cmake/Zephyr-sdkConfig.cmake','# package');
  assert.equal(await catalog.sdk_directory(single),sdk);
});

test('CMake spelling of the same SDK directory does not create an extra version',async t=>{
  const {root,sdk,s,context}=await fixture(t);
  const alias=process.platform==='win32' ? sdk.replaceAll('\\','/').replace(/^[A-Z]:/,d=>d.toLowerCase()) : sdk+'/.';
  const recorded=alias+'/cmake';
  assert.deepEqual(await catalog.sdk_directories(root,recorded),[sdk]);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache.set('Zephyr-sdk_DIR',recorded);
  const choices=await selection.compiler_choices(context,s);
  assert.deepEqual(choices.options.filter(row=>row.source==='sdk').map(row=>row.id),['sdk:gnu']);
  const other=path.join(root,'zephyr-sdk-2');
  await put(other,'sdk_version','2');
  await put(other,'cmake/Zephyr-sdkConfig.cmake','# package');
  assert.deepEqual(await catalog.sdk_directories(root,recorded),[sdk,other]);
});

test('SDK discovery resolves local directory aliases once and rechecks junction targets',async t=>{
  const {root,sdk}=await fixture(t);
  const parent=path.join(root,'store');
  const version=path.join(parent,'zephyr-sdk-1.0');
  const vendor=path.join(parent,'vendor','llvm-sdk');
  for (const dir of [version,vendor]) {
    await put(dir,'sdk_version','1.0');
    await put(dir,'cmake/Zephyr-sdkConfig.cmake','# package');
  }
  const realpath=fs.realpath,read=fs.readFile;
  let resolved=0;
  t.mock.method(fs,'realpath',async(...args)=>{resolved++;return realpath(...args);});
  assert.deepEqual(await catalog.sdk_directories(parent),[version]);
  assert.equal(resolved,0,'ordinary installations need no extra probes');
  const links=[];
  const link=async(name,target)=>{
    const alias=path.join(parent,'zephyr-sdk-'+name);
    await fs.symlink(target,alias,process.platform==='win32'?'junction':'dir');
    links.push(alias);
    return alias;
  };
  try {
    const first=await link('latest',version);
    await link('also-latest',version);
    const outside=await link('outside',sdk);
    const broken=await link('missing',path.join(parent,'missing'));
    t.mock.method(fs,'readFile',(file,...rest)=>{
      for (const rejected of [outside,broken]) assert.ok(!file.startsWith(rejected+path.sep));
      return read(file,...rest);
    });
    assert.deepEqual(await catalog.sdk_directories(parent),[version]);
    assert.equal(await catalog.sdk_directory(parent),version);
    assert.deepEqual(await catalog.sdk_directories(parent,path.join(first,'cmake')),[first]);
    assert.deepEqual(await catalog.sdk_directories(parent,path.join(outside,'cmake')),[version]);
    await fs.unlink(first);
    await fs.symlink(vendor,first,process.platform==='win32'?'junction':'dir');
    assert.equal(await catalog.sdk_directory(parent),undefined,'a second physical installation is ambiguous');
    assert.deepEqual(await catalog.sdk_directories(parent),[version,first]);
    assert.equal(await catalog.sdk_directory(parent,path.join(first,'cmake')),first);
    assert.equal(await catalog.sdk_directory(first),first,'explicit links still work as standalone roots');
  } finally {
    for (const alias of links) await fs.unlink(alias);
  }
});

test('a new SDK snapshot sees an incomplete installation, a late match and a second valid SDK immediately', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-sdk-install-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dirs=Array.from({length:12},(_,i)=>path.join(root,'zephyr-sdk-'+i));
  await Promise.all(dirs.map(dir=>put(dir,'sdk_version','1.0')));
  assert.equal(await catalog.sdk_directory(root),undefined);
  const ordered=(await fs.readdir(root,{withFileTypes:true})).map(entry=>path.join(root,entry.name));
  const last=ordered.at(-1);
  await put(last,'cmake/Zephyr-sdkConfig.cmake','# installed');
  assert.equal(await catalog.sdk_directory(root),last);
  const added=await put(ordered[0],'cmake/Zephyr-sdkConfig.cmake','# also installed');
  assert.equal(await catalog.sdk_directory(root),undefined);
  await fs.writeFile(added,'');
  assert.equal(await catalog.sdk_directory(root,path.join(ordered[0],'cmake')),last);
  assert.equal(await catalog.sdk_directory(last,path.join(ordered[0],'cmake')),last);
});

test('an LLVM-only SDK can be applied explicitly, with no GNU or architecture substitution',async t=>{
  const {context,s,sdk,gcc}=await fixture(t);
  await fs.unlink(gcc);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/llvm/target.cmake',[
    '# if("${ARCH}" STREQUAL "riscv")','if(ARCH STREQUAL arm)','set(triple arm-none-eabi)',
    'elseif("${ARCH}" STREQUAL "arm64")','set(triple aarch64-none-elf)','endif()'
  ].join('\n'));
  const choices=await selection.compiler_choices(context,s);
  assert.equal(choices.recommendedId,'sdk:llvm');
  assert.equal(choices.options.find(o=>o.id===choices.recommendedId).path,clang);
  const args=['-DKEEP=1'];
  const plan=()=>selection.compiler_request(context,s,s.setup,args);
  assert.deepEqual(plan().args,args,'automatic leaves the project untouched');
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='zephyr/gnu';
  assert.equal((await selection.compiler_choices(context,s)).recommendedId,undefined);
  delete s.environment.ZEPHYR_TOOLCHAIN_VARIANT;
  s.setup.board='example//radio';
  assert.equal((await selection.compiler_choices(context,s)).recommendedId,undefined);
  s.setup.board='example//cpu';
  assert.equal(await selection.select_compiler(context,s,'sdk:llvm',choices.scope),true);
  assert.deepEqual(plan().args,['-DZEPHYR_TOOLCHAIN_VARIANT=zephyr/llvm',...args]);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',gcc],['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','gnu']]);
  assert.equal(plan().conflict,true);
  s.target.cache.set('CMAKE_C_COMPILER',clang);
  s.target.cache.set('TOOLCHAIN_VARIANT_COMPILER','llvm');
  assert.equal(plan().conflict,false);
});

test('SDK compatibility reads literal CMake commands, quoted ranges and exact version requests',()=>{
  const host=[
    'message(STATUS "example: find_package(Zephyr-sdk 9.1)")',
    'message(find_package(Zephyr-sdk 8.0))',
    'FIND_PACKAGE("Zephyr-sdk" # vendor SDK',
    '  "1.2...<2.0" REQUIRED)'
  ].join('\n');
  const floor='message("set(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION 9.9)")';
  const mismatch=catalog.incompatible_sdk;
  assert.equal(mismatch(host,floor,'1.2.0'),false);
  assert.equal(mismatch(host,floor,'1.1.9'),true);
  assert.equal(mismatch(host,floor,'2.0.0'),true);
  assert.equal(mismatch(host.replace('<2.0','2.0'),floor,'2.0.0'),false);
  assert.equal(mismatch(host,'SET(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION "1.3")','1.4'),true);
  assert.equal(mismatch('find_package(Zephyr-sdk "1.2" EXACT REQUIRED)','','1.2.0'),false);
  assert.equal(mismatch('find_package(Zephyr-sdk 1.2 EXACT)','','1.2.1'),true);
  assert.equal(mismatch('find_package(Zephyr-sdk ${VERSION})','','1.2'),false);
  assert.equal(mismatch('find_package(Zephyr-sdk "2.0"','','1.2'),false);
});

test('SDK EXACT honors a package version file comparing the original strings',async t=>{
  const {base,sdk}=await fixture(t);
  const request='find_package(Zephyr-sdk 1.0 EXACT)';
  const guard='if(PACKAGE_FIND_VERSION STREQUAL PACKAGE_VERSION)';
  const exact=guard+'\n  set(PACKAGE_VERSION_EXACT TRUE)\nendif()';
  const mismatch=catalog.incompatible_sdk;
  assert.equal(mismatch(request,exact,'1.0.0'),true);
  assert.equal(mismatch(request,exact,'1.0'),false);
  assert.equal(mismatch('find_package(Zephyr-sdk 1.0)',exact,'1.0.0'),false);
  assert.equal(mismatch(request,exact.replace(guard,'if("${PACKAGE_VERSION}" STREQUAL "${PACKAGE_FIND_VERSION}")'),'1.0.0'),true);
  for (const other of [exact.replace('STREQUAL','VERSION_EQUAL'),exact.replace('TRUE','${VENDOR}'),
    exact.replace(guard,'if(PACKAGE_VERSION STREQUAL "PACKAGE_FIND_VERSION")'),
    exact+'\nset(PACKAGE_VERSION_EXACT TRUE)',exact+'\nunset(PACKAGE_VERSION_EXACT)',
    exact.replace('endif()',''),'function(example)\n'+exact+'\nendfunction()',
    'message([=['+exact+']=])','if(PACKAGE_FIND_VERSION STREQUAL PACKAGE_VERSION)\nendif()'])
    assert.equal(mismatch(request,other,'1.0.0'),false,other);
  await put(base,'cmake/modules/FindHostTools.cmake','set(TOOLCHAIN_VARIANT_COMPILER ${_compiler})\n'+request);
  await put(sdk,'cmake/Zephyr-sdkConfigVersion.cmake',exact);
  await put(sdk,'sdk_version','1.0.0');
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/llvm/target.cmake','if(ARCH STREQUAL arm)\nset(triple arm-none-eabi)\nendif()');
  const options=()=>catalog.sdk_catalog(sdk,base,{arch:'arm'});
  assert.equal((await options()).reason,'unsupported');
  await put(sdk,'sdk_version','1.0');
  assert.ok((await options()).options.some(item=>item.family==='llvm'),'refresh the exact version gate after SDK selection');
});

test('SDK compatibility follows CMake precedence for -version.cmake before Version.cmake',async t=>{
  settledClock(t);
  const {base,sdk}=await fixture(t);
  await put(base,'cmake/modules/FindHostTools.cmake',
    'find_package(Zephyr-sdk 1.0)\nset(TOOLCHAIN_VARIANT_COMPILER ${_compiler})');
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const floor=version=>'set(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION '+version+')';
  const classic=await put(sdk,'cmake/Zephyr-sdkConfigVersion.cmake',floor('1.1'));
  const dash=await put(sdk,'cmake/Zephyr-sdkConfig-version.cmake',floor('1.0'));
  const read=fs.readFile,seen=[];
  t.mock.method(fs,'readFile',async (name,...args)=>{
    if (name===classic || name===dash) seen.push(name);
    return read(name,...args);
  });
  const pick=()=>catalog.sdk_catalog(sdk,base,{arch:'arm'});
  const variants=async()=> (await pick()).options.map(row=>row.family);
  assert.deepEqual(await variants(),['gnu','llvm']);
  assert.deepEqual(await variants(),['gnu','llvm']);
  assert.deepEqual(seen,[dash],'read and cache only the selected script');
  await fs.unlink(dash);
  assert.equal((await pick()).reason,'unsupported','fall back to Version.cmake after removal');
  await fs.writeFile(classic,floor('1.0'));
  const later=new Date(Date.now()+5000);
  await fs.utimes(classic,later,later);
  assert.deepEqual(await variants(),['gnu','llvm']);
  await fs.writeFile(dash,floor('1.1'));
  assert.equal((await pick()).reason,'unsupported','a new -version.cmake supersedes a cached Version.cmake');
  await fs.unlink(classic);
  assert.equal((await pick()).reason,'unsupported','the alternative name works on its own');
});

test('SDK choices reuse parsed checkout requirements and notice version and family edits',async t=>{
  const {base,sdk}=await fixture(t);
  const {sdkConstraints}=require('../extension/toolchainDiscoveryCache');
  clearToolchainDiscovery();
  t.after(clearToolchainDiscovery);
  let parses=0;
  const read=sdkConstraints.read.bind(sdkConstraints);
  t.mock.method(sdkConstraints,'read',(key,load)=>read(key,()=>{parses++;return load();}));
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const config=await put(sdk,'cmake/Zephyr-sdkConfigVersion.cmake',
    'set(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION "1.0")');
  const host=await put(base,'cmake/modules/FindHostTools.cmake',
    'find_package(Zephyr-sdk "1.0...<2.0")\nmessage("set(TOOLCHAIN_VARIANT_COMPILER llvm)")');
  const choose=()=>catalog.sdk_catalog(sdk,base,{arch:'arm',config:new Map()});
  const variants=async()=> (await choose()).options.map(row=>row.variant);
  assert.deepEqual(await variants(),['zephyr']);
  assert.deepEqual(await variants(),['zephyr']);
  assert.ok(!(await catalog.toolchain_variants(base)).includes('zephyr/llvm'));
  assert.equal(parses,2);
  await fs.appendFile(host,'\nset(TOOLCHAIN_VARIANT_COMPILER ${_compiler})');
  assert.ok((await catalog.toolchain_variants(base)).includes('zephyr/llvm'));
  assert.deepEqual(await variants(),['zephyr/gnu','zephyr/llvm']);
  assert.equal(parses,3);
  const rule='if(TOOLCHAIN_VARIANT_COMPILER STREQUAL llvm)\n';
  const integration=await put(base,'cmake/toolchain/zephyr/generic.cmake',
    rule+'message("include(${root}/llvm/generic.cmake)")\nendif()');
  assert.deepEqual(await variants(),['zephyr/gnu']);
  await fs.writeFile(integration,rule+'include("${root}/${TOOLCHAIN_VARIANT_COMPILER}/generic.cmake")\nendif()');
  assert.deepEqual(await variants(),['zephyr/gnu','zephyr/llvm']);
  await fs.writeFile(config,'set(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION "1.1.0")');
  assert.equal((await choose()).reason,'unsupported');
  assert.equal(parses,4);
  await fs.unlink(config);
  assert.deepEqual(await variants(),['zephyr/gnu','zephyr/llvm']);
  clearToolchainDiscovery();
  await choose();
  assert.equal(parses,5);
});

test('external SDK directives refresh even when a same-size rewrite shares the same file timestamps',async t=>{
  const {base,root}=await fixture(t);
  const rule=family=>'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL '+family+')\nendif()';
  const script=await put(root,'cmake/toolchain/vendor/generic.cmake',rule('gnu'));
  const stat=fs.stat,read=fs.readFile;
  const stamp=await stat(script,{bigint:true});
  // Reproduce two writes in one clock tick without relying on filesystem timing.
  t.mock.method(fs,'stat',async(file,...args)=>file===script ? stamp : stat(file,...args));
  let reads=0;
  t.mock.method(fs,'readFile',(file,...args)=>{
    if (file===script) reads++;
    return read(file,...args);
  });
  const variants=()=>catalog.toolchain_variants(base,root);
  assert.deepEqual(await variants(),['vendor','vendor/gnu']);
  await fs.writeFile(script,rule('iar'));
  assert.equal((await stat(script,{bigint:true})).size,stamp.size);
  const batch=await Promise.all(Array.from({length:8},variants));
  assert.deepEqual(batch,Array.from({length:8},()=>['vendor','vendor/iar']));
  assert.equal(reads,2,'one fresh vendor file per batch across concurrent requests');
});

test('variant pickers share parsed families by content but recheck each integration and checkout',async t=>{
  const {base,root}=await fixture(t);
  const {toolchainFamilies}=require('../extension/toolchainDiscoveryCache');
  clearToolchainDiscovery();
  t.after(clearToolchainDiscovery);
  let parsed=0;
  const read=toolchainFamilies.read.bind(toolchainFamilies);
  t.mock.method(toolchainFamilies,'read',(key,load)=>read(key,()=>{parsed++;return load();}));
  const generic='if(TOOLCHAIN_VARIANT_COMPILER STREQUAL llvm)\nendif()';
  await put(root,'cmake/toolchain/first/generic.cmake',generic);
  const second=await put(root,'cmake/toolchain/second/generic.cmake',generic);
  const variants=()=>catalog.toolchain_variants(base,root);
  const expected=['first','first/llvm','second','second/llvm'];
  assert.deepEqual(await variants(),expected);
  assert.deepEqual(await variants(),expected);
  assert.equal(parsed,1);
  await fs.writeFile(second,generic.replace('llvm','armclang'));
  assert.deepEqual(await variants(),['first','first/llvm','second','second/armclang']);
  assert.equal(parsed,2);
  await fs.unlink(second);
  assert.deepEqual(await variants(),['first','first/llvm']);
  clearToolchainDiscovery();
  assert.deepEqual(await variants(),['first','first/llvm']);
  assert.equal(parsed,3);
  await put(base,'cmake/modules/FindHostTools.cmake','# legacy checkout');
  assert.deepEqual(await variants(),['first']);
});

test('vendor family discovery follows balanced condition groups and skips negated tests and quoted examples',async t=>{
  const {base,root}=await fixture(t);
  const file='cmake/toolchain/vendor/generic.cmake';
  await put(root,file,[
    'message(STATUS "Example:',
    'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL sample)',
    '")',
    'IF((TOOLCHAIN_VARIANT_COMPILER STREQUAL "gnu") OR',
    '   (DEFINED SDK AND ( "llvm" STREQUAL "${TOOLCHAIN_VARIANT_COMPILER}" )))',
    'elseif(NOT ((TOOLCHAIN_VARIANT_COMPILER STREQUAL reserved) OR',
    '            ("hidden" STREQUAL TOOLCHAIN_VARIANT_COMPILER))',
    '       AND (DEFINED SDK OR NOTE STREQUAL "text ) # (") # )',
    '       AND (TOOLCHAIN_VARIANT_COMPILER STREQUAL armclang))',
    'elseif((NOT TOOLCHAIN_VARIANT_COMPILER STREQUAL disabled) AND',
    '       ("dsp-v2" STREQUAL ${TOOLCHAIN_VARIANT_COMPILER}))',
    'elseif((TOOLCHAIN_VARIANT_COMPILER STREQUAL "${DYNAMIC}"))',
    'endif()'
  ].join('\n'));
  const variants=()=>catalog.toolchain_variants(base,root);
  assert.deepEqual(await variants(),['vendor','vendor/armclang','vendor/dsp-v2','vendor/gnu','vendor/llvm']);
  await put(root,file,'if((TOOLCHAIN_VARIANT_COMPILER STREQUAL incomplete)');
  assert.deepEqual(await variants(),['vendor'],'do not infer a family from a partial command during a save');
});

test('fixed MATCHES choices gate compiler families and per-build architecture targets',async t=>{
  const {base,root,sdk}=await fixture(t);
  const generic=[
    'if(DEFINED SDK AND ("${TOOLCHAIN_VARIANT_COMPILER}" MATCHES "^(llvm|gnu|armclang)$"))',
    '  include(${SDK}/${TOOLCHAIN_VARIANT_COMPILER}/generic.cmake)',
    'elseif(TOOLCHAIN_VARIANT_COMPILER MATCHES ^dsp-v2$)',
    'endif()'
  ].join('\n');
  const file=await put(root,'cmake/toolchain/vendor/generic.cmake',generic);
  const variants=()=>catalog.toolchain_variants(base,root);
  assert.deepEqual(await variants(),['vendor','vendor/armclang','vendor/dsp-v2','vendor/gnu','vendor/llvm']);
  await fs.writeFile(file,generic.replace('llvm|gnu|armclang','iar'));
  assert.deepEqual(await variants(),['vendor','vendor/dsp-v2','vendor/iar']);
  await put(base,'cmake/toolchain/zephyr/generic.cmake',generic);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const targets=[
    'if(("${ARCH}" MATCHES "^(arm|arm64)$") AND CONFIG_FAST)',
    '  set(CMAKE_C_COMPILER_TARGET arm-fast)',
    'elseif(ARCH MATCHES ^riscv$)',
    '  set(CMAKE_C_COMPILER_TARGET riscv-vendor)',
    'endif()'
  ].join('\n');
  await put(sdk,'cmake/zephyr/llvm/target.cmake',targets);
  const config=new Map([['CONFIG_FAST','y']]);
  const target=async(arch,config)=>(await catalog.sdk_catalog(sdk,base,{arch,config}))
    .options.find(option=>option.family==='llvm')?.label;
  assert.deepEqual(await Promise.all([target('arm',config),target('arm64',config),target('arm'),
    target('arm',new Map()),target('armv7',config),target('riscv')]),
    ['LLVM · Clang · arm-fast','LLVM · Clang · arm-fast',undefined,undefined,undefined,'LLVM · Clang · riscv-vendor']);
  const gnu=targets.replaceAll('CMAKE_C_COMPILER_TARGET','CROSS_COMPILE_TARGET_arm');
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm',config}),'arm-fast');
  assert.equal(catalog.sdk_triplet(gnu,{arch:'arm',config:new Map()}),undefined);
});

test('open-ended or dynamic MATCHES stay unknown, including in a fallback branch',async t=>{
  const {base,root}=await fixture(t);
  const generic=[];
  for (const pattern of ['arm','^arm','arm$','^arm|arm64$','^(arm|)$','^(arm|${OTHER})$',
    '^arm.*$','^arm.v7$','^arm[0-9]$','^arm(v7)?$','^((arm|arm64)+)+$','^arm($']) {
    generic.push('if(TOOLCHAIN_VARIANT_COMPILER MATCHES "'+pattern+'")','endif()');
    const rules=['if(ARCH MATCHES "'+pattern+'")','  set(CROSS_COMPILE_TARGET_arm guess)',
      'else()','  set(CROSS_COMPILE_TARGET_arm fallback)','endif()'].join('\n');
    assert.equal(catalog.sdk_triplet(rules,{arch:'arm'}),undefined,pattern);
  }
  generic.push('if(NOT (TOOLCHAIN_VARIANT_COMPILER MATCHES "^(gnu|llvm)$"))',
    'elseif("^dsp$" MATCHES TOOLCHAIN_VARIANT_COMPILER)','endif()');
  await put(root,'cmake/toolchain/vendor/generic.cmake',generic.join('\n'));
  assert.deepEqual(await catalog.toolchain_variants(base,root),['vendor']);
});

test('vendor IN_LIST gates follow literal declarations, compound tests and checkout edits',async t=>{
  const {base,root,sdk}=await fixture(t);
  const file='cmake/toolchain/vendor/generic.cmake';
  const rules=[
    'set(drivers "gnu;llvm" armclang)',
    'list(APPEND drivers "dsp-v2" llvm)',
    'list(PREPEND drivers xt-clang)',
    'if(DEFINED SDK AND ("${TOOLCHAIN_VARIANT_COMPILER}" IN_LIST drivers))',
    '  include(${SDK}/${TOOLCHAIN_VARIANT_COMPILER}/generic.cmake)',
    'endif()'
  ].join('\n');
  const variants=()=>catalog.toolchain_variants(base,root);
  await put(root,file,rules);
  assert.deepEqual(await variants(),['vendor','vendor/armclang','vendor/dsp-v2','vendor/gnu','vendor/llvm','vendor/xt-clang']);
  await put(root,file,'set(tools armclang iar)\n'+rules.replace('"gnu;llvm" armclang','"${tools}" bad/name'));
  assert.deepEqual(await variants(),['vendor','vendor/armclang','vendor/dsp-v2','vendor/iar','vendor/llvm','vendor/xt-clang']);
  await put(root,file,rules.replace('"gnu;llvm" armclang','iar').replace('dsp-v2" llvm','dsp-v2"'));
  assert.deepEqual(await variants(),['vendor','vendor/dsp-v2','vendor/iar','vendor/xt-clang']);
  await put(base,'cmake/toolchain/zephyr/generic.cmake',rules);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  const choices=await catalog.sdk_catalog(sdk,base,{arch:'arm',config:new Map()});
  assert.deepEqual(choices.options.map(option=>option.variant),['zephyr/gnu','zephyr/llvm']);
});

test('SDK membership survives vendor pruning, order changes and later appends without leaking stale members',async t=>{
  const {base,root,sdk}=await fixture(t);
  const vendor='cmake/toolchain/custom/generic.cmake';
  const variants=async commands=>{
    await put(root,vendor,['set(drivers llvm iar gnu llvm armclang)','set(skip llvm gnu)',commands,
      'if(TOOLCHAIN_VARIANT_COMPILER IN_LIST drivers)','endif()'].join('\n'));
    return catalog.toolchain_variants(base,root);
  };
  const pruned=['custom','custom/armclang','custom/iar'];
  for (const names of ['llvm gnu','"llvm" gnu','llvm;gnu','${skip}']) {
    assert.deepEqual(await variants('list(REMOVE_ITEM drivers '+names+')\nlist(REMOVE_DUPLICATES drivers)\nlist(SORT drivers)\nlist(REVERSE drivers)'),pruned);
  }
  assert.deepEqual(await variants('list(REMOVE_ITEM drivers "llvm;gnu")'),[...pruned,'custom/gnu','custom/llvm'].sort());
  for (const mutation of ['list(REMOVE_ITEM drivers ${UNKNOWN})','list(REMOVE_ITEM drivers "${skip}")',
    'if(NATIVE)\nlist(REMOVE_ITEM drivers llvm)\nendif()','list(REMOVE_AT drivers 1)'])
    assert.deepEqual(await variants(mutation),['custom']);
  const program=['set(cores arm arm64)','if(ARCH IN_LIST cores AND CONFIG_FAST)','set(triple fast)','endif()',
    'list(REMOVE_ITEM cores arm)','if(CONFIG_ARCH IN_LIST cores AND NOT CONFIG_FAST)','set(triple standard)','endif()',
    'list(REMOVE_ITEM cores arm64)','list(APPEND cores xtensa)','if(ARCH IN_LIST cores)','set(triple dsp)','endif()'].join('\n');
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/llvm/target.cmake',program);
  for (const [arch,fast,expected] of [['arm',true,'fast'],['arm',false,undefined],['arm64',false,'standard'],['xtensa',false,'dsp']]) {
    const config=new Map([['CONFIG_ARCH',arch]]);
    if (fast) config.set('CONFIG_FAST','y');
    const facts={arch,config};
    const {options}=await catalog.sdk_catalog(sdk,base,facts);
    assert.equal(options.find(row=>row.family==='llvm')?.label,expected && 'LLVM · Clang · '+expected);
    assert.equal(catalog.sdk_triplet(program.replaceAll('set(triple','set(CROSS_COMPILE_TARGET_'+arch),facts),expected);
  }
});

test('explicitly empty SDK lists mask stale members and support later appends',async t=>{
  const {base,root,sdk}=await fixture(t);
  const variants=async assignment=>{
    await put(root,'cmake/toolchain/vendor/generic.cmake',[
      'set(drivers stale)',assignment,'list(APPEND drivers llvm)','list(PREPEND drivers iar armclang)',
      'if(TOOLCHAIN_VARIANT_COMPILER IN_LIST drivers)','endif()'
    ].join('\n'));
    return catalog.toolchain_variants(base,root);
  };
  assert.deepEqual(await variants('set(drivers "")'),['vendor','vendor/armclang','vendor/iar','vendor/llvm']);
  for (const unknown of ['set(drivers)','unset(drivers)','set(drivers "${DYNAMIC}")','set(drivers "" PARENT_SCOPE)',
    'set(drivers "" CACHE STRING "toolchains")','if(UNKNOWN)\nset(drivers "")\nendif()'])
    assert.deepEqual(await variants(unknown),['vendor'],unknown);
  const program=[
    'set(cores arm x86)','if(ARCH IN_LIST cores)','set(triple before)','endif()',
    'set(cores "")','if(ARCH IN_LIST cores)','set(triple stale)','endif()',
    'list(APPEND cores xtensa)','list(PREPEND cores arm64)','if(CONFIG_ARCH IN_LIST cores)','set(triple after)','endif()'
  ].join('\n');
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/llvm/target.cmake',program);
  for (const [arch,expected] of [['arm','before'],['arm64','after'],['xtensa','after'],['riscv',undefined]]) {
    const facts={arch,config:new Map([['CONFIG_ARCH',arch]])};
    const {options}=await catalog.sdk_catalog(sdk,base,facts);
    assert.equal(options.find(row=>row.family==='llvm')?.label,expected && 'LLVM · Clang · '+expected);
    assert.equal(catalog.sdk_triplet(program.replaceAll('set(triple','set(CROSS_COMPILE_TARGET_'+arch),facts),expected);
  }
});

test('literal list filters retain exact vendor families and independent LLVM target guards',async t=>{
  const {base,root,sdk}=await fixture(t);
  const variants=async command=>{
    await put(root,'cmake/toolchain/vendor/generic.cmake',[
      'set(drivers llvm armclang armclang64 iar xt-clang llvm)',command,
      'if(TOOLCHAIN_VARIANT_COMPILER IN_LIST drivers)','endif()'
    ].join('\n'));
    return catalog.toolchain_variants(base,root);
  };
  assert.deepEqual(await variants('list(FILTER drivers INCLUDE REGEX "^(llvm|armclang|xt-clang)$")'),
    ['vendor','vendor/armclang','vendor/llvm','vendor/xt-clang']);
  assert.deepEqual(await variants('list(FILTER drivers EXCLUDE REGEX ^armclang$)'),
    ['vendor','vendor/armclang64','vendor/iar','vendor/llvm','vendor/xt-clang']);
  assert.deepEqual(await variants('list(FILTER drivers INCLUDE REGEX "^absent$")\nlist(APPEND drivers iar)'),
    ['vendor','vendor/iar']);
  const script=[
    'set(cores arm arm64 xtensa riscv)', 'list(FILTER cores INCLUDE REGEX "^(arm|arm64|xtensa)$")',
    'if(ARCH IN_LIST cores AND CONFIG_FAST)', 'set(triple fast)', 'endif()',
    'list(FILTER cores EXCLUDE REGEX "^(arm|xtensa)$")',
    'if(CONFIG_ARCH IN_LIST cores AND NOT CONFIG_FAST)', 'set(triple standard)', 'endif()'
  ].join('\n');
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(sdk,'cmake/zephyr/llvm/target.cmake',script);
  for (const [arch,fast,expected] of [['arm',true,'fast'],['arm',false,undefined],['arm64',false,'standard'],
    ['xtensa',true,'fast'],['riscv',true,undefined]]) {
    const config=new Map([['CONFIG_ARCH',arch]]);
    if (fast) config.set('CONFIG_FAST','y');
    const {options}=await catalog.sdk_catalog(sdk,base,{arch,config});
    assert.equal(options.find(row=>row.family==='llvm')?.label,expected && 'LLVM · Clang · '+expected);
  }
});

test('ambiguous or conditional list filters invalidate membership, including fallback targets',()=>{
  for (const command of [
    'list(FILTER cores INCLUDE REGEX "^arm|xtensa$")','list(FILTER cores INCLUDE REGEX "arm")',
    'list(FILTER cores INCLUDE REGEX "^arm.*$")','list(FILTER cores EXCLUDE REGEX "^${ARCH}$")',
    'list(FILTER cores EXCLUDE REGEX "^arm$" extra)','list(FILTER cores INCLUDE PREDICATE vendor)',
    'if(UNKNOWN)\nlist(FILTER cores INCLUDE REGEX "^arm$")\nendif()'
  ]) {
    const script=['set(cores arm xtensa)',command,'if(ARCH IN_LIST cores)','set(CROSS_COMPILE_TARGET_arm yes)',
      'else()','set(CROSS_COMPILE_TARGET_arm no)','endif()'].join('\n');
    assert.equal(catalog.sdk_triplet(script,{arch:'arm',config:new Map()}),undefined,command);
  }
});

test('do not offer dynamic, invalidated, negated or reversed compiler lists',async t=>{
  const {base,root}=await fixture(t);
  const lines=[];
  for (const mutation of ['unset(names)','list(REMOVE_ITEM names hidden)','set(names CACHE STRING label)',
    'if(OPTION)\nlist(APPEND names maybe)\nendif()', 'set(names "${DYNAMIC}")',
    'list(APPEND names ${OTHER})', 'list(FIND names hidden names)']) {
    lines.push('set(names hidden)',mutation,'if(TOOLCHAIN_VARIANT_COMPILER IN_LIST names)','endif()');
  }
  lines.push('set(names hidden)','if(NOT TOOLCHAIN_VARIANT_COMPILER IN_LIST names)',
    'elseif(names IN_LIST TOOLCHAIN_VARIANT_COMPILER)','endif()',
    'set(names visible)','if(TOOLCHAIN_VARIANT_COMPILER IN_LIST names)','endif()');
  await put(root,'cmake/toolchain/vendor/generic.cmake',lines.join('\n'));
  assert.deepEqual(await catalog.toolchain_variants(base,root),['vendor','vendor/visible']);
});

test('vendor families accept reversed and compound checks without offering commented SDKs',async t=>{
  const {base,root,sdk}=await fixture(t);
  await put(root,'cmake/toolchain/vendor/generic.cmake',[
    'if("llvm" STREQUAL "${TOOLCHAIN_VARIANT_COMPILER}" OR',
    '   TOOLCHAIN_VARIANT_COMPILER STREQUAL "armclang")',
    'elseif(DEFINED SDK AND dsp-v2 STREQUAL ${TOOLCHAIN_VARIANT_COMPILER})',
    'elseif(NOT TOOLCHAIN_VARIANT_COMPILER STREQUAL unavailable)',
    'elseif("${UNKNOWN}" STREQUAL TOOLCHAIN_VARIANT_COMPILER)',
    'endif()',
    '#[=[', 'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL "unused")', ']=]',
    'message([[\nif(TOOLCHAIN_VARIANT_COMPILER STREQUAL sample)\n]])'
  ].join('\n'));
  const variants=()=>catalog.toolchain_variants(base,root);
  assert.deepEqual(await variants(),['vendor','vendor/armclang','vendor/dsp-v2','vendor/llvm']);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  await put(base,'cmake/modules/FindHostTools.cmake',
    '#[[\nfind_package(Zephyr-sdk 9.0)\nset(TOOLCHAIN_VARIANT_COMPILER llvm)\n]]\nfind_package(Zephyr-sdk 1.0)');
  assert.deepEqual(await variants(),['vendor']);
  const choices=await catalog.sdk_catalog(sdk,base,{arch:'arm',config:new Map()});
  assert.deepEqual(choices.options.map(option=>option.variant),['zephyr']);
  assert.equal(catalog.incompatible_sdk('find_package(Zephyr-sdk 1.0)',
    '# set(ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION 2.0)','1.0'),false);
});

test('custom integration roots and compiler directories stay scoped to the trusted folder',async t=>{
  const {s,root,context}=await fixture(t);
  const dialogs=require.resolve('../extension/fileDialogs');
  const original=require.cache[dialogs];
  vscode.Uri={file:uri};
  t.after(()=>{
    if(original)require.cache[dialogs]=original;
    else delete require.cache[dialogs];
    delete vscode.Uri;
    vscode.workspace.isTrusted=true;
  });
  const integration=path.join(root,'custom integration'), compiler=path.join(root,'Arm SDK');
  await put(integration,'cmake/toolchain/armclang/generic.cmake','zephyr_get(ARMCLANG_TOOLCHAIN_PATH)');
  let calls=0;
  require.cache[dialogs]={loaded:true,exports:{
    pickDirectory:async()=>{calls++;return uri(integration);},
    inputDirectory:async({baseUri})=>{calls++;assert.equal(baseUri,s.folder.uri);return uri(compiler);}
  }};
  const choose=(name,typed=false,current)=>environment.configure(context,s,name,false,undefined,typed,current);
  const key='ARMCLANG_TOOLCHAIN_PATH';
  const resolve=()=>environment.resolve(context,s);
  const old=resolve().environment[key];
  vscode.workspace.isTrusted=false;
  await choose(key,true);
  vscode.workspace.isTrusted=true;
  await choose('OTHER_TOOLCHAIN_PATH');
  assert.equal(calls,0);
  await choose('TOOLCHAIN_ROOT');
  Object.assign(s,resolve());
  assert.deepEqual(await environment.variants(s),['armclang']);
  await choose(key,true,()=>false);
  assert.equal(resolve().environment[key],old);
  await choose(key,true);
  assert.equal(resolve().environment[key],compiler);
  assert.equal(resolve().environmentOrigins[key],'override');
  assert.equal(environment.resolve(context,{folder:{uri:uri(root+'/other')},tools:{}}).environment[key],old);
  await environment.configure(context,s,key,true);
  assert.equal(resolve().environment[key],old);
  assert.equal(resolve().environment.TOOLCHAIN_ROOT,integration);
});

test('workspace variant discovery follows checkout rules and verified out-of-tree toolchain roots',async t=>{
  const {s,context,base,root}=await fixture(t);
  const variants=()=>environment.variants(s);
  const choose=(name,current)=>environment.configure(context,s,'ZEPHYR_TOOLCHAIN_VARIANT',false,name,false,current);
  const value=()=>environment.overrides(context,s.folder).ZEPHYR_TOOLCHAIN_VARIANT;
  await put(base,'cmake/toolchain/armclang/generic.cmake','set(COMPILER armclang)');
  await put(base,'cmake/toolchain/docs/README','not a variant');
  await put(base,'cmake/toolchain/host/generic.cmake',[
    'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL "gnu" OR NOT DEFINED TOOLCHAIN_VARIANT_COMPILER)',
    'elseif(TOOLCHAIN_VARIANT_COMPILER STREQUAL "llvm")','endif()',
    '# if(TOOLCHAIN_VARIANT_COMPILER STREQUAL "unused")'
  ].join('\n'));
  assert.deepEqual(await variants(),['armclang','cross-compile','host','host/gnu','host/llvm','zephyr','zephyr/llvm']);
  await choose('host/llvm');
  assert.equal(value(),'host/llvm');
  await choose('host/other');
  assert.equal(value(),'host/llvm');
  let current=0;
  await choose('zephyr/llvm',()=>++current===1);
  assert.equal(value(),'host/llvm','ignore the result if the selected workspace changed');
  s.environment.TOOLCHAIN_ROOT=path.join(root,'vendor tools');
  await put(s.environment.TOOLCHAIN_ROOT,'cmake/toolchain/vendor/generic.cmake',
    'if(TOOLCHAIN_VARIANT_COMPILER STREQUAL dsp)\nendif()');
  assert.deepEqual(await variants(),['vendor','vendor/dsp']);
  await choose('vendor/dsp');
  assert.equal(value(),'vendor/dsp');
  await put(base,'cmake/modules/FindHostTools.cmake','# no TOOLCHAIN_VARIANT_COMPILER');
  assert.deepEqual(await variants(),['vendor']);
  delete s.environment.ZEPHYR_BASE;
  delete s.environment.TOOLCHAIN_ROOT;
  s.checkout=base;
  assert.deepEqual(await variants(),['armclang','cross-compile','host','zephyr']);
});

test('a shared SDK parent offers independent target pins and honors explicit project roots',async t=>{
  const {root,sdk,s,context}=await fixture(t);
  const second=path.join(root,'Zephyr-SDK-1.2.0');
  await put(second,'sdk_version','1.2.0');
  await put(second,'cmake/zephyr/llvm/generic.cmake','# LLVM bootstrap');
  await put(second,'cmake/Zephyr-sdkConfig.cmake','# package');
  await put(second,'cmake/zephyr/llvm/target.cmake','if(ARCH STREQUAL "arm")\nset(triple arm-none-eabi)\nendif()');
  const clang=await put(second,'llvm/bin/clang'+exe,host_image);
  const options=()=>selection.compiler_choices(context,s);
  const plan=(args=['-DKEEP=1'])=>selection.compiler_request(context,s,s.setup,args);
  const initial=await options();
  const rows=initial.options.filter(item=>item.source==='sdk');
  assert.equal(rows.length,2);
  assert.equal(initial.reason,'versions');
  assert.equal(initial.recommendedId,undefined,'never implicitly choose a directory');
  const llvm=rows.find(o=>o.sdkRoot===second);
  assert.equal(llvm.path,clang);
  assert.match(llvm.label,/Zephyr-SDK-1\.2\.0/);
  assert.equal(await selection.select_compiler(context,s,'sdk:llvm',initial.scope),false);
  assert.equal(await selection.select_compiler(context,s,llvm.id,initial.scope),true);
  assert.equal((await options()).options.find(o=>o.selected).path,clang);
  assert.deepEqual(plan().args,['-DZEPHYR_TOOLCHAIN_VARIANT=zephyr/llvm',
    '-DZEPHYR_SDK_INSTALL_DIR='+selection.cmake_prefix(second),'-DKEEP=1']);
  const pinned=plan().args;
  const spellings=[root+path.sep,root+path.sep+'.',sdk+path.sep+'..'];
  if (process.platform==='win32') {
    spellings.push(root.replaceAll('\\','/'),root.replace(/^[A-Za-z]:/,drive=>
      drive===drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()));
  }
  for (const hint of spellings) {
    s.environment.ZEPHYR_SDK_INSTALL_DIR=hint;
    await selection.forget_changed_choices(context,s,['-DKEEP=1']);
    const view=await options();
    assert.equal(view.recommendedId,llvm.id,'retain the version ID under '+hint);
    assert.deepEqual(view.options.filter(o=>o.selected).map(o=>o.path),[clang]);
    assert.deepEqual(plan().args,pinned,'do not silently switch to an unpinned SDK');
  }
  s.environment.ZEPHYR_SDK_INSTALL_DIR=path.join(path.dirname(root),path.basename(root).toUpperCase());
  assert.deepEqual(plan().args,['-DKEEP=1'],'a different directory case can denote a distinct SDK store');
  s.environment.ZEPHYR_SDK_INSTALL_DIR=root;
  const explicit=['-DZEPHYR_SDK_INSTALL_DIR:PATH='+sdk];
  assert.deepEqual(plan(explicit).args,explicit,'a later project override wins');
  s.environment.ZEPHYR_SDK_INSTALL_DIR=sdk;
  assert.deepEqual(plan().args,['-DKEEP=1']);
  s.environment.ZEPHYR_SDK_INSTALL_DIR=root;
  s.setup.board='example//radio';
  assert.deepEqual(plan().args,['-DKEEP=1']);
  s.setup.board='example//cpu';
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['Zephyr-sdk_DIR',second.replaceAll('\\','/')+'/./cmake'],['CMAKE_C_COMPILER',clang],
    ['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','llvm']]);
  assert.equal(plan().conflict,false);
  const configured=await options();
  assert.equal(configured.options.filter(o=>o.source==='sdk').length,2,'keep alternatives after configure');
  assert.equal(configured.options.find(o=>o.selected)?.id,llvm.id,'retain the pin across CMake path spellings');
  assert.equal(configured.recommendedId,llvm.id);
  assert.ok(await selection.select_compiler(context,s,'auto',configured.scope));
  assert.ok(plan().conflict,'unpinning a version needs a clean configure');
  assert.equal((await options()).recommendedId,undefined,'do not recommend the SDK being unpinned');
  assert.deepEqual(plan().args,['-DKEEP=1']);
  await fs.writeFile(clang,'absent');
  assert.equal(await selection.select_compiler(context,s,llvm.id,initial.scope),false);
});

test('adding another SDK offers the saved driver for explicit pinning without silently changing arguments',async t=>{
  const {root,sdk,s,context,gcc}=await fixture(t);
  const clang=await put(sdk,'llvm/bin/clang'+exe,host_image);
  const options=()=>selection.compiler_choices(context,s);
  const plan=()=>selection.compiler_request(context,s,s.setup,[]).args;
  const before=await options();
  assert.ok(await selection.select_compiler(context,s,'sdk:llvm',before.scope));
  const args=plan();
  assert.deepEqual(args,['-DZEPHYR_TOOLCHAIN_VARIANT=zephyr/llvm']);
  // The directory that sorts first and a stale cache are both wrong.
  const second=path.join(root,'zephyr-sdk-0.9');
  await fs.cp(sdk,second,{recursive:true});
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',gcc.replace(sdk,second)],['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],
    ['TOOLCHAIN_VARIANT_COMPILER','gnu'],['Zephyr-sdk_DIR',path.join(second,'cmake')]]);
  const view=await options();
  assert.equal(view.options.filter(row=>row.family==='llvm').length,2);
  assert.equal(view.reason,'versions');
  assert.equal(view.options.find(row=>row.id===view.recommendedId)?.path,clang);
  assert.ok(!view.options.some(row=>row.selected));
  assert.deepEqual(plan(),args);
  await fs.unlink(clang);
  assert.equal((await options()).recommendedId,undefined,'never substitute the other Clang');
  assert.equal(await selection.select_compiler(context,s,view.recommendedId,view.scope),false);
  await put(sdk,'llvm/bin/clang'+exe,host_image);
  assert.ok(await selection.select_compiler(context,s,view.recommendedId,view.scope));
  assert.deepEqual(plan(),[...args,'-DZEPHYR_SDK_INSTALL_DIR='+selection.cmake_prefix(sdk)]);
  const pinned=await options();
  assert.equal(pinned.options.find(row=>row.selected)?.path,clang);
  assert.equal(pinned.reason,undefined);
});

test('multiple SDKs: prefer the requested family in the current installation, never a stale driver',async t=>{
  const {root,sdk,s,context,gcc}=await fixture(t);
  const second=path.join(root,'zephyr-sdk-0.9');
  await put(second,'sdk_version','0.9');
  await put(second,'cmake/zephyr/llvm/generic.cmake','# LLVM bootstrap');
  await put(second,'cmake/Zephyr-sdkConfig.cmake','# package');
  await put(second,'cmake/zephyr/llvm/target.cmake','if(ARCH STREQUAL "arm")\nset(triple arm-none-eabi)\nendif()');
  const other=await put(second,'llvm/bin/clang'+exe,host_image);
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['CMAKE_C_COMPILER',gcc],['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],
    ['TOOLCHAIN_VARIANT_COMPILER','gnu'],['Zephyr-sdk_DIR',path.join(sdk,'cmake')]]);
  const options=()=>selection.compiler_choices(context,s);
  const suggested=async()=>{
    const model=await options();
    assert.equal(model.configured,gcc);
    return model.options.find(row=>row.id===model.recommendedId)?.path;
  };
  assert.equal(await suggested(),gcc);
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='zephyr/llvm';
  assert.equal(await suggested(),undefined,'another SDK supplies LLVM but the current one does not');
  const local=await put(sdk,'llvm/bin/clang'+exe,host_image);
  assert.equal(await suggested(),local);
  assert.ok(selection.compiler_request(context,s,s.setup,[]).conflict);
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='zephyr/dsp';
  assert.equal(await suggested(),undefined,'do not substitute GNU or LLVM');
  delete s.environment.ZEPHYR_TOOLCHAIN_VARIANT;
  const model=await options(),pin=model.options.find(row=>row.path===other);
  assert.ok(await selection.select_compiler(context,s,pin.id,model.scope));
  assert.equal(await suggested(),other,'distinguish the unapplied pin from the configured image');
  await fs.unlink(other);
  assert.equal(await suggested(),undefined,'missing pin must not fall back to a different installation');
});

test('split CMake compiler definitions guide discovery without rewriting the project arguments',async t=>{
  const {s,context}=await fixture(t);
  const choices=async(...args)=>{
    s.setup.argsText=args.join('\n');
    const result=await selection.compiler_choices(context,s);
    assert.deepEqual(result.requestedDefinitions,args);
    const original=args.map(arg=>'-D'+arg);
    assert.deepEqual(selection.compiler_request(context,s,s.setup,original).args,original);
    return result;
  };
  const sdk='ZEPHYR_TOOLCHAIN_VARIANT=zephyr',clang='TOOLCHAIN_VARIANT_COMPILER:STRING=llvm';
  assert.equal((await choices(sdk,clang)).variant,'zephyr/llvm');
  assert.equal((await choices(clang)).variant,'zephyr/llvm');
  assert.equal((await choices(sdk+'/gnu',clang)).variant,'zephyr/gnu');
  const host=await choices('ZEPHYR_TOOLCHAIN_VARIANT=host',clang);
  assert.equal(host.directoryKey,'LLVM_TOOLCHAIN_PATH');
  s.setup.cacheStatus='current';
  s.target.generated=true;
  s.target.cache=new Map([['ZEPHYR_TOOLCHAIN_VARIANT','zephyr'],['TOOLCHAIN_VARIANT_COMPILER','gnu']]);
  assert.equal((await choices(clang)).variant,'zephyr/llvm');
  assert.equal((await choices('ZEPHYR_TOOLCHAIN_VARIANT=host')).variant,'host');
});

test('the effective target variant selects its directory without replacing the SDK LLVM root', async t => {
  const {s,context}=await fixture(t);
  s.environment.ZEPHYR_TOOLCHAIN_VARIANT='iar';
  assert.equal((await selection.compiler_choices(context,s)).directoryKey,'IAR_TOOLCHAIN_PATH');
  for (const [variant,key] of [['armclang','ARMCLANG_TOOLCHAIN_PATH'],['host/llvm','LLVM_TOOLCHAIN_PATH'],['zephyr/llvm',undefined]]) {
    s.setup.argsText='ZEPHYR_TOOLCHAIN_VARIANT='+variant;
    const choices=await selection.compiler_choices(context,s);
    assert.equal(choices.directoryKey,key);
    assert.equal(choices.recommendedId,undefined);
  }
});

test('language drivers are grouped by recorded path and scoped to the current image', async t=>{
  const {s,context,gcc,root}=await fixture(t);
  const other=path.join(root,'other',path.basename(gcc));
  const cache=s.target.cache;
  cache.set('CMAKE_C_COMPILER',gcc);
  cache.set('CMAKE_ASM_COMPILER',gcc.replaceAll('\\','/'));
  cache.set('CMAKE_CXX_COMPILER',other);
  s.setup.cacheStatus='current';
  s.setup.argsText='CMAKE_CXX_COMPILER:FILEPATH='+gcc;
  const model=()=>selection.compiler_choices(context,s);
  const incomplete=await model();
  assert.equal(incomplete.incomplete,true);
  assert.equal(incomplete.changedCompilers,undefined);
  s.target.generated=true;
  const current=await model();
  assert.deepEqual(current.drivers,[{file:gcc,languages:['C','ASM']},{file:other,languages:['C++']}]);
  assert.deepEqual(current.changedCompilers,['CMAKE_CXX_COMPILER']);
  cache.set('CMAKE_CXX_COMPILER','CMAKE_CXX_COMPILER-NOTFOUND');
  cache.set('CMAKE_ASM_COMPILER','https://user@example.org/driver');
  assert.deepEqual((await model()).drivers,[{file:gcc,languages:['C']}]);
  s.setup.cacheStatus='conflict';
  assert.equal((await model()).drivers,undefined);
});
