'use strict';

const assert=require('node:assert/strict');
const Module=require('node:module');
const {test}=require('node:test');

// Exercise the installation coordinator without launching Python, pip or a host installer.
function fixture({lang='en',accept=true,source=true,invalid=false}={}){
  const prompts=[],steps=[],picks=[];
  const current={folder:{},environment:source?{ZEPHYR_BASE:'/checkout'}:{},setup:{},
    tools:{cmake:'cmake',ninja:'ninja'},invalidTools:invalid?['python']:[]};
  const inspect={venv:true,missing:['PyYAML']};
  const vscode={env:{language:lang},window:{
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
    './discoverLocations':{isZephyrSource:async()=>source},
    './componentInstall':{
      with_install_lock:(_folder,run)=>run(),
      async install_one(_context,_state,id,_current,options){
        steps.push({id,...options});
        if(id==='python'){
          current.tools.python='/python';
          current.invalidTools=[];
        }
        if(id==='dependencies')inspect.missing=[];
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
  const run=(quick=true)=>runSetup({},current,'CMake',refresh,()=>true,{quick});
  return {current,run,prompts,steps,picks,reads:()=>reads};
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
  assert.equal(f.reads(),3);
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

test('custom setup keeps the checklist and does not silently install Python packages',async()=>{
  const f=fixture();
  f.current.tools.python='/python';
  await f.run(false);
  assert.equal(f.picks.length,1);
  assert.equal(f.prompts.length,0);
  assert.deepEqual(f.steps.map(step=>[step.id,step.automatic]),[['dependencies',false]]);
});
