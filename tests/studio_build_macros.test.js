'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {image_macros,source_macros}=require('../extension/studio_build_macros');
const {build_branches}=require('../extension/source_build_branches');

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
