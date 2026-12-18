'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const {venvBinary} = require('../extension/componentCatalog');

async function setup(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'setup-'));
  const target=path.join(root,'.venv');
  const state={root,target,tasks:[],patches:[],errors:[],answers:[]};
  const install=require.resolve('../extension/componentInstall');
  const vscode={
    env:{language:'en'},window:{
      showQuickPick:async rows=>rows.find(row=>row.id===state.answers.shift()),
      showErrorMessage:async message=>{state.errors.push(message);},
      showInformationMessage:assert.fail
    },
    Task:class {constructor(_definition,_folder,_title,_source,step){this.step=step;}},
    ProcessExecution:class {constructor(file,args){Object.assign(this,{file,args});}},
    TaskRevealKind:{},TaskPanelKind:{}
  };
  const mocks={
    vscode,
    './buildSetup':{taskEnvironment:()=>({})},
    './pythonDiscovery':{verifyPython:async(file,min)=>file===venvBinary(target,'python') && min==='3.12' && !state.invalid?'3.13.1':undefined},
    './taskCompletion':{executeAndWait:async task=>{state.tasks.push(task.step);return 0;}},
    './environment':{useInstalled:async(_context,_folder,patch)=>state.patches.push(patch)}
  };
  const original=Module._load;
  Module._load=function(name,...args){return mocks[name]||original.call(this,name,...args);};
  delete require.cache[install];
  t.after(async()=>{
    Module._load=original;
    delete require.cache[install];
    await fs.rm(root,{recursive:true,force:true});
  });
  state.s={folder:{uri:{fsPath:root}},tools:{python:path.join(root,'chosen-python')},pythonMinimum:'3.12'};
  state.run=options=>require(install).install_one({},state.s,'west',()=>true,{guided:true,...options});
  return state;
}

test('quick setup creates a project venv using the selected interpreter and only binds it after verification',async t=>{
  const state=await setup(t);
  assert.equal(await state.run({automatic:true}),true);
  assert.equal(state.tasks[0].file,state.s.tools.python);
  assert.deepEqual(state.tasks[0].args.slice(1),['--destination',state.target]);
  assert.deepEqual(state.patches,[{python:venvBinary(state.target,'python')}]);
  assert.deepEqual(state.errors,[]);
});

test('an incompatible existing venv is rejected before running pip or changing workspace settings',async t=>{
  const state=await setup(t);
  state.invalid=true;
  await fs.mkdir(state.target);
  assert.equal(await state.run({automatic:true,activeVenv:state.target}),undefined);
  assert.match(state.errors[0],/3\.12/);
  assert.deepEqual(state.tasks,[]);
  assert.deepEqual(state.patches,[]);
});
