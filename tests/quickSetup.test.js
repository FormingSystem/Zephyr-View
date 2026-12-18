'use strict';

const assert=require('node:assert/strict');
const Module=require('node:module');
const {test}=require('node:test');

// Exercise the installation coordinator without launching Python, pip or a host installer.
function fixture({lang='en',accept=true,source=true,invalid=false,method='CMake',cancelAfter}={}){
  const prompts=[],steps=[],picks=[],reports=[];
  const token={isCancellationRequested:false};
  const current={folder:{},environment:source?{ZEPHYR_BASE:'/checkout'}:{},setup:{},
    tools:{cmake:'cmake',ninja:'ninja'},invalidTools:invalid?['python']:[]};
  const inspect={venv:true,missing:['PyYAML']};
  const vscode={env:{language:lang},ProgressLocation:{Notification:15},window:{
    withProgress(options,work){
      assert.equal(options.location,15);
      assert.equal(options.cancellable,true);
      return work({report:({message})=>reports.push(message)},token);
    },
    async showInformationMessage(title,options,button){
      if(options?.modal)prompts.push({title,detail:options.detail});
      if(accept)return button;
    },
    async showQuickPick(rows){
      picks.push(rows);
      return rows.filter(row=>row.id==='dependencies');
    }
  }};
  const mocks={
    vscode,
    'node:child_process':{execFile(_file,_args,_options,done){done(null,{stdout:JSON.stringify(inspect)});}},
    'node:fs/promises':{stat:async()=>({isFile:()=>true})},
    './hostExecutables':{usableProgram:async()=>true},
    './discoverLocations':{isZephyrSource:async root=>root==='/checkout'},
    './environment':{compiler_choices:async()=>current.detectedCompiler,useInstalled:async(_context,_folder,patch)=>{
      Object.assign(current.environment,patch);
      // The new checkout requires Python 3.11; the bootstrap 3.9 is no longer usable.
      current.pythonMinimum='3.11';
      if(current.tools.python==='/python3.9')delete current.tools.python;
    }},
    './componentInstall':{
      with_install_lock:(_folder,run)=>run(),
      async install_one(_context,_state,id,_current,options){
        steps.push({id,minimum:current.pythonMinimum,...options});
        if(id==='git' || id==='west')current.tools[id]=id;
        if(id==='python'){
          current.tools.python=current.pythonMinimum?'/python3.12':'/python3.9';
          current.invalidTools=[];
        }
        if(id==='dependencies')inspect.missing=[];
        if(id==='ZEPHYR_SDK_INSTALL_DIR')current.detectedCompiler.options=[{source:'sdk'}];
        if(id===cancelAfter)token.isCancellationRequested=true;
        return true;
      }
    }
  };
  const file=require.resolve('../extension/guidedSetup');
  const dialogs=require.resolve('../extension/installationDialogs');
  const previous=[file,dialogs].map(id=>[id,require.cache[id]]);
  const original=Module._load;
  let runSetup;
  try{
    Module._load=function(name,parent,...args){
      if(name==='vscode' || (parent.filename===file && Object.hasOwn(mocks,name)))return mocks[name];
      return original.call(this,name,parent,...args);
    };
    delete require.cache[dialogs];
    delete require.cache[file];
    runSetup=require(file).installMissing;
  }finally{
    Module._load=original;
    for(const [id,cached] of previous){
      if(cached)require.cache[id]=cached;
      else delete require.cache[id];
    }
  }
  let reads=0;
  const refresh=async()=>{reads++;return current;};
  async function run(quick=true){
    const sourceFile=require.resolve('../extension/sourceSetup');
    const previous=require.cache[sourceFile];
    try{
      require.cache[sourceFile]={exports:{acquireSource:async()=>{
        steps.push({id:'source'});
        return '/checkout';
      }}};
      return await runSetup({},current,method,refresh,()=>true,{quick});
    }finally{
      if(previous)require.cache[sourceFile]=previous;
      else delete require.cache[sourceFile];
    }
  }
  return {current,run,prompts,steps,picks,reports,reads:()=>reads};
}

test('quick setup confirms once, includes CMake Python requirements and verifies each step',async()=>{
  const f=fixture();
  await f.run();
  assert.equal(f.prompts.length,1);
  assert.deepEqual(f.picks,[]);
  assert.match(f.prompts[0].detail,/\.venv.*pip/);
  if(process.platform==='win32')assert.match(f.prompts[0].detail,/verified hashes/);
  assert.doesNotMatch(f.prompts[0].detail,/dtc|gperf/);
  assert.deepEqual(f.steps.map(step=>step.id),['python','dependencies']);
  assert.ok(f.steps.every(step=>step.guided && step.automatic));
  assert.deepEqual(f.reports,['Step 1/2 · Python','Step 2/2 · Zephyr Python dependencies']);
  assert.equal(f.reads(),3);
});

test('CMake reads the checkout minimum before choosing its first Python',async()=>{
  const f=fixture({source:false,lang:'zh-CN'});
  await f.run();
  assert.deepEqual(f.steps.map(step=>step.id),['git','source','python','dependencies']);
  assert.equal(f.steps[2].minimum,'3.11');
  assert.equal(f.reports[2],'步骤 3/4 · Python');
});

test('west bootstraps first, then repairs an interpreter rejected by the checkout before running pip',async()=>{
  const f=fixture({source:false,method:'west'});
  await f.run();
  assert.deepEqual(f.steps.map(step=>step.id),['git','python','west','source','python','dependencies']);
  assert.equal(f.steps[4].minimum,'3.11');
  assert.equal(f.reports[4],'Step 5/6 · Python');
  assert.equal(f.prompts.length,1);
});

test('cancelling progress prevents the next installation from starting',async()=>{
  const f=fixture({cancelAfter:'python'});
  await f.run();
  assert.deepEqual(f.steps.map(step=>step.id),['python']);
  assert.equal(f.reports.length,1);
});

test('quick setup cancellation before source acquisition includes Git but leaves the machine untouched',async()=>{
  const f=fixture({source:false,accept:false,lang:'zh-CN'});
  await f.run();
  assert.match(f.prompts[0].title,/一键搭建/);
  assert.match(f.prompts[0].detail,/git/i);
  assert.match(f.prompts[0].detail,/目录/);
  assert.deepEqual(f.steps,[]);
  assert.equal(f.reads(),0);
});

test('quick setup preserves manual choice on a broken override and skips optional tools',async()=>{
  const f=fixture({invalid:true});
  await f.run();
  assert.equal(f.steps[0].automatic,false);
  assert.equal(f.steps[1].automatic,true);
  await f.run();
  assert.equal(f.prompts.length,1);
  assert.equal(f.steps.length,2);
});

test('quick setup checks the workspace board even if the Build page has never been opened',async()=>{
  const f=fixture();
  f.current.setup.board='qemu_cortex_m3';
  f.current.detectedCompiler={mode:'sdk',triplet:'arm-zephyr-eabi',options:[]};
  await f.run();
  assert.deepEqual(f.steps.map(item=>item.id),['python','dependencies','ZEPHYR_SDK_INSTALL_DIR']);
  assert.match(f.prompts[0].detail,/Zephyr SDK/);
});

test('custom setup keeps the checklist and does not silently install Python packages',async()=>{
  const f=fixture();
  f.current.tools.python='/python';
  await f.run(false);
  assert.equal(f.picks.length,1);
  assert.equal(f.prompts.length,0);
  assert.deepEqual(f.steps.map(step=>[step.id,step.automatic]),[['dependencies',false]]);
});
