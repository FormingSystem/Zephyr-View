'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {compiler_branches,preprocessing_command}=require('../extension/compilerBranchEvidence');
const {check_translation_unit}=require('../extension/compilerSyntax');
const cc=process.env.ZEPHYR_TEST_CC;
const clang=process.env.ZEPHYR_TEST_CLANG;

test('compiler probe rejects wrappers, response files, unsupported front ends and flags',()=>{
  const directory=__dirname,file=path.join(directory,'unit.c'),compiler=path.join(directory,'arm-zephyr-eabi-gcc');
  const plan=(flags,tool=compiler,src=file)=>preprocessing_command({directory,file:src,arguments:[tool,...flags,'-c',src]});
  for (const flags of [['@commands.rsp'],['-fplugin=extra'],['-I-'],['-save-temps'],['-specs=custom.specs'],['-Xpreprocessor','-v'],['-include-pch','obj.pch']]) {
    assert.equal(plan(flags),undefined,flags.join(' '));
  }
  assert.equal(plan([],path.join(directory,'ccache')),undefined);
  assert.equal(plan([],compiler,path.join(directory,'startup.S')),undefined);
  assert.ok(plan([],path.join(directory,'g++')).args.includes('c++'));
});

test('Zephyr LLVM keeps target options without replaying arbitrary Clang configs',async t=>{
  const cache=path.resolve(__dirname,'../.cache');await fs.mkdir(cache,{recursive:true});
  const directory=await fs.mkdtemp(path.join(cache,'llvm sdk '));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const config=path.join(directory,'cmake','zephyr','llvm','clang_compiler_rt.cfg');
  const compiler=path.join(directory,'llvm','bin','clang.exe'),file=path.join(directory,'main.c');
  const plan=(args,tool=compiler)=>preprocessing_command({directory,file,arguments:[tool,...args,'-c',file]});
  const target=['--target=armv7m-none-eabi','-mcpu=cortex-m4','-mthumb','-fno-lto',
    '-fno-builtin-malloc','-fomit-frame-pointer','-D__ZEPHYR__=1','-Werror'];
  const flags=[...target,'-fcolor-diagnostics','--config='+config,'-o','main.obj'];
  assert.equal(plan(flags),undefined);
  const content='# SPDX-License-Identifier: Apache-2.0\r\n\r\n--rtlib=compiler-rt\r\n';
  await fs.mkdir(path.dirname(config),{recursive:true});
  await fs.writeFile(config,content);
  const expected=[...target,'-E','-x','c','-'];
  assert.deepEqual(plan(flags).args,expected);
  const command=[compiler,...flags,'-c',file].map(arg=>'"'+arg+'"').join(' ');
  assert.deepEqual(preprocessing_command({directory,file,command}).args,expected);
  const cpp=path.join(path.dirname(compiler),'arm-none-eabi-clang++-19.exe');
  assert.deepEqual(plan(['--config',config,'-fno-color-diagnostics'],cpp).args,
    ['-E','-x','c++','-']);
  assert.equal(plan(['--config',config],path.join(path.dirname(compiler),'gcc')),undefined);
  const other=path.join(directory,path.basename(config));
  await fs.writeFile(other,content);
  assert.equal(plan(['--config='+other]),undefined);
  for (const extra of ['-DFEATURE','@more.cfg','-o original.o','-fplugin=extra','#'+' '.repeat(4100)]) {
    await fs.writeFile(config,content+extra);
    assert.equal(plan(flags),undefined);
  }
});

test('Zephyr SDK Clang checks ARM and Kconfig branches and maps unsaved C/C++ errors',{
  skip:!clang && 'Set ZEPHYR_TEST_CLANG to the Zephyr SDK LLVM clang executable'
},async t=>{
  const cache=path.resolve(__dirname,'../.cache');await fs.mkdir(cache,{recursive:true});
  const directory=await fs.mkdtemp(path.join(cache,'macro-clang-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const config=path.resolve(path.dirname(clang),'../../cmake/zephyr/llvm/clang_compiler_rt.cfg');
  await fs.writeFile(path.join(directory,'autoconf.h'),'#define CONFIG_BOARD "mps2"\n');
  for (const cpp of [false,true]) {
    const compiler=cpp?clang.replace(/clang(?=(?:\.exe)?$)/i,'clang++'):clang;
    const file=path.join(directory,cpp?'demo.cpp':'main.c');
    const source=['#if defined(__clang__) && defined(__ARM_ARCH_7EM__) && defined(CONFIG_BOARD) && '+
      (cpp?'':'!')+'defined(__cplusplus)','int demo(void) { return 0; }','#else','#error wrong branch','#endif',''].join('\n');
    await fs.writeFile(file,source);
    const entry={directory,file,arguments:[compiler,'--target=armv7m-none-eabi','-mcpu=cortex-m4','-mthumb',
      '-imacros','autoconf.h','-fcolor-diagnostics','--config='+config,'-Werror','-o','demo.o','-c',file]};
    assert.deepEqual(await compiler_branches(entry,source),new Map([[1,true],[3,false]]));
    assert.equal((await check_translation_unit(entry,source)).status,'checked');
    const dirty=await check_translation_unit(entry,source.replace('return 0','return unknown_value'),true);
    assert.equal(dirty.status,'errors');
    assert.ok(dirty.diagnostics.some(d=>d.local && d.line===2 && d.message.includes('unknown_value')));
  }
  assert.deepEqual((await fs.readdir(directory)).sort(),['autoconf.h','demo.cpp','main.c']);
});

test('instrumented arms match actual GCC with competing quoted headers, Kconfig and source lines',{
  skip:!cc && 'Set ZEPHYR_TEST_CC to a GCC toolchain'
},async t=>{
  const cache=path.resolve(__dirname,'../.cache');await fs.mkdir(cache,{recursive:true});
  const root=await fs.mkdtemp(path.join(cache,'macro-gcc-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const build=path.join(root,'build'),src=path.join(root,'src'),include=path.join(build,'generated');
  await Promise.all([fs.mkdir(include,{recursive:true}),fs.mkdir(src)]);
  const file=path.join(src,'watch.c');
  await Promise.all([
    fs.writeFile(path.join(src,'board.h'),'#define BOARD 1\n#define SOURCE_LINE __LINE__\n'),
    fs.writeFile(path.join(build,'board.h'),'#define BOARD 77\n'),
    fs.writeFile(path.join(include,'flags.h'),'#define CONFIG_FROM_BUILD 1\n'),
    fs.writeFile(path.join(include,'platform.h'),'#define ACTIVE_LEVEL 12\n')
  ]);
  const lines=['#include "board.h"','#include <platform.h>',
    '#if BOARD == 1 && CONFIG_FROM_BUILD','int observed_3;','#else','int observed_5;','#endif',
    '#if SELECT == 0','int observed_8;','#elif SOURCE_LINE == 10 && ACTIVE_LEVEL == 12','int observed_10;',
    '#else','int observed_12;','#endif','#if SELECT == 1 && \\','    BOARD == 1','int observed_15;','#endif',
    '#ifdef FEATURE','#if !BOARD','int observed_20;','#elif BOARD','int observed_22;','#endif','#endif'];
  const text=lines.join('\r\n')+'\r\n';
  await fs.writeFile(file,text);
  const saved=Object.fromEntries(['TMPDIR','TMP','TEMP'].map(k=>[k,process.env[k]]));
  for (const key of Object.keys(saved)) process.env[key]=root;
  t.after(()=>{for (const [key,value] of Object.entries(saved)) {
    if (value===undefined) delete process.env[key];else process.env[key]=value;
  }});
  for (const select of [1,0]) {
    const options=['-pedantic-errors','-Igenerated','-imacros','generated/flags.h','-DSELECT='+select,'-DFEATURE=0'];
    // The mps2/an386 command has two forced inputs and sets ARM half-float and thread-pointer modes.
    if (path.basename(cc).startsWith('arm-')) options.push('-mcpu=cortex-m4','-mthumb','-mfpu=fpv4-sp-d16',
      '-mfloat-abi=hard','-mfp16-format=ieee','-mtp=soft','-imacros','generated/platform.h');
    const expected=execFileSync(cc,[...options,'-E',file],{cwd:build,encoding:'utf8',windowsHide:true});
    const numbers=[...expected.matchAll(/int observed_(\d+);/g)].map(m=>Number(m[1]));
    assert.deepEqual(numbers,select?[3,10,15,22]:[3,8,22]);
    const entry={file,directory:build,arguments:[cc,...options,'-c',file,'-MMD','-MF','watch.d','-o','watch.o']};
    const arms=await compiler_branches(entry,text);assert.ok(arms);
    // The parent #ifdef at L19 has no unconditional statement of its own.
    assert.deepEqual([...arms].filter(([,active])=>active).map(([line])=>line),[...numbers.slice(0,-1),19,22]);
    for (const line of [3,5,8,10,12,15,20,22]) assert.equal(arms.get(line),numbers.includes(line),'directive at '+line);
    assert.equal(await compiler_branches({...entry,arguments:[cc,'-include','missing.h',file]},text),undefined);
  }
  assert.deepEqual((await fs.readdir(build)).sort(),['board.h','generated']);
});
