'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const Module = require('node:module');

test('the diagram sends only the current, trusted call name to its own workspace manual',async()=>{
  const commands=[], notices=[];
  const api={
    workspace:{isTrusted:true},env:{language:'en'},
    commands:{executeCommand:(...args)=>commands.push(args)}
  };
  const load=Module._load;
  let Studio;
  try {
    Module._load=function(name,...args){return name==='vscode'?api:load.call(this,name,...args);};
    Studio=require('../extension/studio_application_panel').studio_application_panel;
  } finally {Module._load=load;}
  const folder={uri:'file:///app'};
  const flow={serial:8,revision:8,locations:new Map([
    [2,{row:{operation:'k_mutex_unlock',direction:'out'}}],
    [3,{row:{operation:'k_mutex_lock',direction:'in'}}],
    [4,{row:{operation:'thread_entry',direction:'call'}}]
  ])};
  const panel={visible:true,webview:{postMessage:value=>notices.push(value)}};
  const studio={api,flow,panel,folder,target:{folder:()=>folder}};
  const lookup=(id,revision=8)=>Studio.prototype.handle.call(studio,
    {action:'projectFlow',op:'manual',revision,id,operation:'untrusted_name'});
  for (const value of [4,9,'3',null]) await lookup(value);
  await lookup(3,7);
  flow.serial=9;await lookup(3);flow.serial=8;
  api.workspace.isTrusted=false;await lookup(3);api.workspace.isTrusted=true;
  studio.target.folder=()=>({uri:'file:///other'});
  await lookup(3);
  assert.equal(commands.length,0);
  assert.match(notices[0].notice,/workspace/);
  studio.target.folder=()=>folder;
  await lookup(3);await lookup(2);
  assert.deepEqual(commands,[
    ['zephyrWorkbench.searchManual',{apiName:'k_mutex_lock'}],
    ['zephyrWorkbench.searchManual',{apiName:'k_mutex_unlock'}]
  ]);
});
