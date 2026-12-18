'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {image_macros,source_macros}=require('../extension/studio_build_macros');
const {build_branches}=require('../extension/source_build_branches');
const {studio_project_flow}=require('../extension/studio_project_flow');

function uri(path) {
  return {path,scheme:'vscode-remote',authority:'ssh',toString:()=>'vscode-remote://ssh'+path,with:({path})=>uri(path)};
}
const build=uri('/work/build/app');
const header='zephyr/include/generated/zephyr/autoconf.h';
function image(files) {
  const api={workspace:{fs:{readFile:async u=>{
    const name=u.path.slice(build.path.length+1);
    if (!Object.hasOwn(files,name)) throw Error('missing');
    return Buffer.from(files[name]);
  }}}};
  return image_macros(api,build);
}
const entry=flags=>({directory:build.path,arguments:['cc',...flags]});
const trace_state=context=>build_branches('#if defined(CONFIG_TRACE)\n  trace();\n#endif',context).byLine[2];

test('image-generated definitions take precedence over .config and distinguish defined-to-zero from absent',async()=>{
  const config=await image({[header]:'#define CONFIG_LEVEL 0\n#define CONFIG_MSG "hello world"\n','zephyr/.config':'CONFIG_LEVEL=7\nCONFIG_EXTRA=y\n'});
  assert.equal(config.completeConfig,true);
  assert.deepEqual([...config.macros],[['CONFIG_LEVEL','0'],['CONFIG_MSG','"hello world"']]);
  assert.equal(config.header,build.with({path:build.path+'/'+header}).toString());
  const fallback=await image({'zephyr/.config':'CONFIG_MODULE=m\nCONFIG_LEVEL=0x10\n# CONFIG_OFF is not set\nCONFIG_ON=y\nCONFIG_EMPTY=""\n'});
  assert.deepEqual([...fallback.macros],[['CONFIG_MODULE_MODULE','1'],['CONFIG_LEVEL','0x10'],['CONFIG_OFF',null],['CONFIG_ON','1'],['CONFIG_EMPTY','""']]);
  assert.equal((await image({[header]:'','zephyr/.config':''})).completeConfig,false);
});

test('each translation unit gets ordered -D/-U options and forced image header overrides',async()=>{
  const config=await image({[header]:'#define CONFIG_CHIP 1\n'});
  const cmd={directory:build.path,command:'cc -D ALPHA=0 -DALPHA=19 -UBETA -DBETA -DCLASS(X)=X -UCONFIG_CHIP -imacros '+header};
  const one=source_macros([cmd],build,config);
  assert.deepEqual([...one.macros],[['ALPHA','19'],['BETA','1'],['CLASS',true],['CONFIG_CHIP','1']]);
  const other=source_macros([entry(['/U','ALPHA','/DBETA=5'])],build,config);
  assert.deepEqual([...other.macros],[['ALPHA',null],['BETA','5']]);
  assert.deepEqual([...config.macros],[['CONFIG_CHIP','1']]);
});

test('POSIX compiler and source paths beginning with /U or /D preserve sysbuild image macros',async()=>{
  const config=await image({'zephyr/.config':'CONFIG_IMAGE=1\n'});
  for (const root of ['/Users/runner','/Data/work']) {
    const dir=uri(root+'/build/image');
    const args=[root+'/sdk/bin/cc','/UOLD','/DROOT=/Users/project','-imacros',header,
      '-I',root+'/include','-c',root+'/src/main.c','-o',root+'/main.o'];
    for (const row of [{file:root+'/src/main.c',arguments:args},{file:'../../src/main.c',command:args.join(' ')}]) {
      const ctx=source_macros([{directory:dir.path,...row}],dir,config);
      assert.equal(ctx.completeConfig,true);
      assert.deepEqual([...ctx.macros],[['OLD',null],['ROOT','/Users/project'],['CONFIG_IMAGE','1']]);
    }
  }
});

test('conflicting commands and opaque compiler arguments cannot prove a branch disabled',async()=>{
  const config=await image({'zephyr/.config':'CONFIG_KEEP=y\n'});
  const merged=source_macros([entry(['-DX=0','-DVALUE=2','-DCONFIG_EXTRA','-imacros',header]),entry(['-UX','-DVALUE=3','-imacros',header])],build,config);
  assert.equal(merged.macros.has('X'),false);
  assert.equal(merged.macros.has('CONFIG_EXTRA'),false);
  assert.equal(merged.macros.get('VALUE'),true);
  assert.equal(merged.macros.get('CONFIG_KEEP'),'1');
  assert.equal(merged.completeConfig,false);
  for (const args of [['@options'],['-Wp,-DX'],['-Xpreprocessor','-DX'],['-imacros','/other/build/autoconf.h']]) {
    const ctx=source_macros([entry(args)],build,config);
    assert.equal(ctx.completeConfig,false);assert.equal(ctx.macros.size,0);
  }
});

test('a disabled .config option emits no directive in autoconf.h and preserves a command-line definition',async()=>{
  const config=await image({'zephyr/.config':'# CONFIG_TRACE is not set\nCONFIG_ON=y\n'});
  const normal=source_macros([entry(['-imacros',header])],build,config);
  const override=source_macros([entry(['-DCONFIG_TRACE=0','-imacros',header])],build,config);
  assert.equal(trace_state(normal),'inactive');
  assert.equal(trace_state(override),'active');
  assert.equal(override.macros.get('CONFIG_TRACE'),'0');
});

test('a command that omits autoconf.h or has an additional forced header keeps unsupported image facts unknown',async()=>{
  const config=await image({[header]:'#define CONFIG_TRACE 1\n'});
  const noHeader=flags=>source_macros([entry(flags)],build,config);
  assert.equal(trace_state(noHeader([])),'unknown');
  assert.equal(trace_state(noHeader(['-UCONFIG_TRACE'])),'inactive');
  assert.equal(trace_state(noHeader(['-DCONFIG_TRACE=0'])),'active');
  for (const flags of [['-imacros',header,'-include','board.h'],['-imacros','board.h','-include',header],['-include-pch','board.pch']]) {
    const ctx=noHeader(['-UCONFIG_TRACE',...flags]);
    assert.equal(trace_state(ctx),'unknown');
    assert.equal(ctx.completeConfig,false);
  }
});

const stdint='include/zephyr/toolchain/zephyr_stdint.h';
const abiHeader=[
  '/* Zephyr integer ABI */',
  '#ifndef ZEPHYR_INCLUDE_TOOLCHAIN_ZEPHYR_STDINT_H_',
  '#define ZEPHYR_INCLUDE_TOOLCHAIN_ZEPHYR_STDINT_H_',
  '#if __SIZEOF_INT__ != 4',
  '#error "unexpected int width"',
  '#endif',
  '#undef __INT32_TYPE__',
  '#define __INT32_TYPE__ int',
  '#define __UINT_FAST32_TYPE__ __UINT32_TYPE__',
  '#define __UINT32_C(c) c ## U',
  '#endif /* ZEPHYR_INCLUDE_TOOLCHAIN_ZEPHYR_STDINT_H_ */'
].join('\r\n');

function toolchain({root='/work',text=abiHeader,dirty=false,trusted=true,inside=true}={}) {
  const imageRoot=uri(root+'/build/app'),base=root+'/zephyr',abi=uri(base+'/'+stdint);
  const files=new Map([
    [imageRoot.path+'/'+header,'#define CONFIG_TRACE 1\n#define CONFIG_LEVEL 0\n'],
    [imageRoot.path+'/CMakeCache.txt','ZEPHYR_BASE:PATH='+base.replace(/^\/([a-z]:)/i,'$1')],
    [abi.path,text]
  ]);
  const workspace={
    isTrusted:trusted,getWorkspaceFolder:()=>inside?{uri:uri(root)}:undefined,
    textDocuments:[{isDirty:dirty,uri:abi}],
    fs:{readFile:async u=>Buffer.from(files.get(u.path))}
  };
  return image_macros({workspace},imageRoot);
}

test('verified Zephyr -imacros pair keeps image and command facts except ABI macro overrides',async()=>{
  const config=await toolchain();
  const cmd=entry(['-DLOCAL=9','-UDEBUG','-D__INT32_TYPE__=0','-D__UINT32_C=1',
    '-imacros',header,'-imacros','/work/zephyr/'+stdint]);
  const ctx=source_macros([cmd],build,config);
  assert.equal(ctx.completeConfig,true);
  assert.deepEqual([...ctx.macros],[['LOCAL','9'],['DEBUG',null],['CONFIG_TRACE','1'],['CONFIG_LEVEL','0']]);
  assert.equal(trace_state(ctx),'active');
  assert.equal(build_branches('#ifdef CONFIG_ABSENT\nfoo();\n#endif',ctx).byLine[2],'inactive');
  assert.equal(build_branches('#ifdef NOT_IN_CONFIG\nfoo();\n#endif',ctx).byLine[2],'unknown');

  const windows=await toolchain({root:'/f:/work'});
  const row={directory:'F:/work/build/app',command:'cc -imacros '+header+' -imacros F:\\work\\zephyr\\'+stdint};
  assert.equal(trace_state(source_macros([row],uri('/f:/work/build/app'),windows)),'active');
});

test('a path collision, unverified ABI header or other forced input cannot prove a branch',async()=>{
  const config=await toolchain();
  const imageFlags=['-DCONFIG_TRACE','-imacros',header],abi='/work/zephyr/'+stdint;
  const pair=[...imageFlags,'-imacros',abi];
  function checkUnknown(input,flags=pair) {
    const ctx=source_macros([entry(flags)],build,input);
    assert.equal(ctx.macros.size,0);
    assert.equal(ctx.completeConfig,false);
    assert.equal(trace_state(ctx),'unknown');
  }
  for (const flags of [
    [...imageFlags,'-imacros','/work/shadow/zephyr/'+stdint],
    [...imageFlags,'-include',abi],['-DCONFIG_TRACE','-imacros',abi],
    [...pair,'-imacros','other.h'],[...pair,'@other.rsp']
  ]) checkUnknown(config,flags);
  for (const options of [{dirty:true},{trusted:false},{inside:false},{text:null},{text:'#define OTHER 1'}]) {
    checkUnknown(await toolchain(options));
  }
  for (const directive of ['#undef CONFIG_TRACE','#include "other.h"','#pragma push_macro("CONFIG_TRACE")','#def\\\nine LOCAL 0']) {
    checkUnknown(await toolchain({text:abiHeader.replace('#undef __INT32_TYPE__',directive)}));
  }
});

test('a change to the pinned toolchain header invalidates cached macro evidence',async()=>{
  const imageMacros=await toolchain(),scheduled=[];
  let save;
  const workspace={onDidChangeTextDocument:()=>({}),onDidSaveTextDocument:fn=>{save=fn;}};
  const flow={
    listeners:[],api:{workspace},target:{},sources:{catalog:{scope:()=>({roots:[]})}},
    watchMacroHeaders:true,catalog:{imageMacros},schedule:changed=>scheduled.push(changed)
  };
  studio_project_flow.prototype.listen.call(flow);
  const other=uri('/work/shadow/zephyr/'+stdint);
  save({uri:other});
  save({uri:uri('/work/zephyr/'+stdint)});
  assert.deepEqual(scheduled,[other,undefined]);
});
