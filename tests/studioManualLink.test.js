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
    [4,{row:{operation:'thread_entry',direction:'entry'}}],
    [5,{row:{operation:'k_msleep',direction:'call'}}],
    [6,{row:{operation:'DT_ALIAS',direction:'unexpanded'}}],
    [7,{row:{operation:'fp',direction:'indirect'}}],
    [8,{row:{operation:'k_msleep',direction:'call',shadowed:true}}],
    [9,{row:{operation:'invalid()',direction:'call'}}]
  ])};
  const panel={visible:true,viewColumn:1,webview:{postMessage:value=>notices.push(value)}};
  const studio={api,flow,panel,folder,target:{folder:()=>folder}};
  const lookup=(id,revision=8)=>Studio.prototype.handle.call(studio,
    {action:'projectFlow',op:'manual',revision,id,operation:'untrusted_name'});
  for (const value of [4,7,8,9,10,'3',null]) await lookup(value);
  await lookup(3,7);
  flow.serial=9;await lookup(3);flow.serial=8;
  api.workspace.isTrusted=false;await lookup(3);api.workspace.isTrusted=true;
  studio.target.folder=()=>({uri:'file:///other'});
  await lookup(3);
  assert.equal(commands.length,0);
  assert.match(notices[0].notice,/workspace/);
  studio.target.folder=()=>folder;
  const source='file:///app/main.c';
  flow.locations.get(3).file={uri:source};
  api.workspace.getWorkspaceFolder=uri=>uri.startsWith('file:///app/') ? folder : {uri:'file:///other'};
  const editor=(viewColumn,uri,languageId='c')=>({viewColumn,document:{uri,languageId}});
  api.window={visibleTextEditors:[editor(1,source),editor(2,'file:///other/a.c'),editor(3,'file:///app/doc.md','markdown')]};
  await lookup(3);
  api.window.visibleTextEditors.push(editor(4,'file:///app/b.cpp','cpp'),editor(5,source));
  await lookup(3);await lookup(2);await lookup(5);await lookup(6);
  assert.deepEqual(commands,[
    ['zephyrWorkbench.searchManual',{apiName:'k_mutex_lock',diagramColumn:1,sourceColumn:undefined}],
    ['zephyrWorkbench.searchManual',{apiName:'k_mutex_lock',diagramColumn:1,sourceColumn:5}],
    ['zephyrWorkbench.searchManual',{apiName:'k_mutex_unlock',diagramColumn:1,sourceColumn:4}],
    ['zephyrWorkbench.searchManual',{apiName:'k_msleep',diagramColumn:1,sourceColumn:4}],
    ['zephyrWorkbench.searchManual',{apiName:'DT_ALIAS',diagramColumn:1,sourceColumn:4}]
  ]);
});
