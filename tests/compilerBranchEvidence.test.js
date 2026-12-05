'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {compiler_branches,preprocessing_command}=require('../extension/compilerBranchEvidence');
const cc=process.env.ZEPHYR_TEST_CC;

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
