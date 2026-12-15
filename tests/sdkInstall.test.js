'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const path=require('node:path');

const modern='--install-dir DIR --version VERSION --gnu-toolchains TARGET --no-gnu-toolchains --llvm';
const legacy='--install-dir DIR --version VERSION --toolchains TARGET --no-toolchains';
const assets=['toolchain_gnu_windows-x86_64_arm-zephyr-eabi.7z','toolchain_llvm_windows-x86_64.7z',
  'toolchain_gnu_windows-x86_64_riscv64-zephyr-elf.7z','toolchain_gnu_windows-x86_64_arm-zephyr-eabi.7z.sha256',
  'toolchain_gnu_linux-x86_64_arc-zephyr-elf.tar.xz','toolchain_windows-x86_64_old.7z',
  'zephyr-sdk-1.0.1_windows-x86_64_gnu.7z','zephyr-sdk-1.0.1_windows-x86_64_llvm.7z',
  'zephyr-sdk-1.0.1_windows-x86_64_minimal.7z'];

// Exercise the actual picker and plan. No network, installation, or CMake registration.
async function plan(t,{help=modern,names=assets,version='1.0.1',variant='zephyr/llvm',mode='west',
  registered=false,choose=items=>items.filter(item=>item.picked)}={}) {
  const west='west',python='python',location=path.resolve('sdk location');
  const env={ZEPHYR_TOOLCHAIN_VARIANT:variant};
  const s={environment:env,folder:{uri:{}},tools:{west,python,cmake:'cmake'},manifest:{root:{fsPath:process.cwd()}},
    compilerChoices:{variant,triplet:'arm-zephyr-eabi'},setup:{board:'mps2/an386'}};
  const vscode={env:{language:'en'},window:{
    showInputBox:async options=>options.value || version,
    showQuickPick:async(items,options)=>{
      if(options.canPickMany)return choose(items);
      if(options.title==='Zephyr SDK')return items.find(item=>item.id===mode);
      if(options.title==='Choose an official toolchain bundle')return choose(items);
      return items[0];
    }
  }};
  function execFile(program,args,opts,done){
    if(program===python){
      assert.equal(args[1],'--print-host');
      return done(null,{stdout:'windows-x86_64\n'});
    }
    assert.equal(program,west);
    assert.equal(opts.env,env);
    if(args.join(' ')==='sdk install --help')return done(null,{stdout:help});
    assert.deepEqual(args,['sdk','list']);
    done(null,{stdout:registered?version+':\n  path: '+location+'\n':''});
  }
  t.mock.method(globalThis,'fetch',async url=>{
    assert.ok(url.endsWith('/tags/v'+version));
    return {ok:true,json:async()=>({assets:names.map(name=>({name}))})};
  });
  const mocks={vscode,'node:child_process':{execFile},'./buildSetup':{taskEnvironment:()=>env},
    './compiler_catalog':{},'./fileDialogs':{pickDirectory:async()=>({fsPath:path.dirname(location)})}};
  const original=Module._load;
  let sdkPlan;
  try{
    for(const name of ['sdkInstall','installationDialogs'])delete require.cache[require.resolve('../extension/'+name)];
    Module._load=function(name,...rest){
      return Object.hasOwn(mocks,name)?mocks[name]:original.call(this,name,...rest);
    };
    ({sdkPlan}=require('../extension/sdkInstall'));
  }finally{Module._load=original;}
  return sdkPlan({},s);
}

test('west selects LLVM alone without implicit installation of every GNU target', async t=>{
  const result=await plan(t,{registered:true});
  assert.deepEqual(result.steps[0].args,['sdk','install','--version','1.0.1','--no-gnu-toolchains','--llvm']);
  assert.ok(result.detail.includes('LLVM · Clang'));
  assert.equal(result.newLocation,undefined);
  assert.equal(result.patch.ZEPHYR_SDK_INSTALL_DIR,path.resolve('sdk location'));
});

test('west passes only selected targets in mixed plans and filters host, archive and SDK generation', async t=>{
  const result=await plan(t,{variant:'zephyr/gnu',choose:items=>{
    assert.deepEqual(items.map(x=>x.label),['LLVM · Clang','GNU · arm-zephyr-eabi','GNU · riscv64-zephyr-elf']);
    assert.deepEqual(items.map(x=>x.picked),[false,true,false]);
    return items.slice(0,2);
  }});
  assert.deepEqual(result.steps[0].args,['sdk','install','--version','1.0.1','--install-dir',result.newLocation,
    '--gnu-toolchains','arm-zephyr-eabi','--llvm']);
});

test('a release with only an LLVM component is usable and cancellation creates no plan', async t=>{
  const names=['toolchain_llvm_windows-x86_64.7z'];
  assert.deepEqual((await plan(t,{names})).steps[0].args.slice(-2),['--no-gnu-toolchains','--llvm']);
  assert.equal(await plan(t,{names,choose:()=>[]}),undefined);
});

test('west lacks exact LLVM and GNU suppression flags or matching archive', async t=>{
  for(const help of [modern.replace('--llvm','--llvm-path'),modern.replace('--no-gnu-toolchains','--no-gnu-toolchains-extra')]){
    const result=await plan(t,{help,variant:'zephyr'});
    assert.deepEqual(result.steps[0].args.slice(-2),['--gnu-toolchains','arm-zephyr-eabi']);
    await assert.rejects(plan(t,{help,names:['toolchain_llvm_windows-x86_64.7z']}),/full bundle/);
  }
  await assert.rejects(plan(t,{names:['toolchain_llvm_linux-aarch64.tar.xz','toolchain_llvm_windows-x86_64.7z.sig']}),/full bundle/);
  await assert.rejects(plan(t,{help:legacy}),/full bundle/);
});

test('GNU targets before 1.0.0 use legacy archive names on both generations of west', async t=>{
  const names=[...assets,'toolchain_windows-x86_64_arm-zephyr-eabi.7z'];
  for(const [help,flag,version] of [[legacy,'--toolchains','0.17.4'],[modern,'--gnu-toolchains','1.0.0-rc1']]){
    const result=await plan(t,{version,help,names,variant:'zephyr',choose:items=>{
      assert.ok(items.every(item=>item.family==='gnu'));
      return items.filter(item=>item.picked);
    }});
    assert.deepEqual(result.steps[0].args.slice(-2),[flag,'arm-zephyr-eabi']);
  }
});

test('official full bundles put the active SDK family first and install the exact release filename', async t=>{
  for(const [variant,family] of [['zephyr/llvm','llvm'],['zephyr/gnu','gnu']]){
    const result=await plan(t,{mode:'online',variant,choose:items=>{
      assert.equal(items.length,2);
      assert.ok(items[0].label.toLowerCase().startsWith(family));
      return items[0];
    }});
    assert.deepEqual(result.steps[0].args.slice(1,3),['--release','zephyr-sdk-1.0.1_windows-x86_64_'+family+'.7z']);
  }
});
