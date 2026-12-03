'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {setImmediate:turn}=require('node:timers/promises');
const {StudioObjectRuntime}=require('../extension/studio_object_runtime');

test('a local pointer uses only its owning stopped frame and ignores stale results after resume',async()=>{
  const uri={scheme:'file',path:'/src/test.c',fsPath:'/src/test.c',toString(){return 'file://'+this.path;}};
  const workspace={isTrusted:true,textDocuments:[],fs:{stat:async()=>({mtime:1})}};
  const messages=[],calls=[],pending=[];
  const item={name:'p',key:'local',isPointer:true,owner:3,scope:{startLine:4,endLine:8}};
  const selected={revision:2,item,definition:{uri},owner:{row:{name:'work'}}};
  const paused={source:uri,imageTime:2,current:()=>true,frame:{id:42,name:'work',line:5},
    session:{customRequest:(command,args)=>{
      if (command==='scopes') {assert.equal(args.frameId,42);return {scopes:[{presentationHint:'locals',variablesReference:7}]};}
      if (command==='variables') {assert.equal(args.variablesReference,7);return {variables:[{name:'p'}]};}
      calls.push({command,args});return new Promise(done=>pending.push(done));
    }}};
  const view=new StudioObjectRuntime({workspace},m=>messages.push(m));
  view.select(selected);view.stopped({...paused,frame:{...paused.frame,name:'other'}});
  await turn();assert.equal(messages.at(-1).reason,'scope');assert.equal(calls.length,0);
  view.stopped({...paused,frame:{...paused.frame,line:9}});
  await turn();assert.equal(messages.at(-1).reason,'scope');assert.equal(calls.length,0);
  view.stopped(paused);await turn();
  assert.deepEqual(calls.map(c=>[c.command,c.args.frameId,c.args.expression]),[
    ['evaluate',42,'(void*)&(p)'],['evaluate',42,'(void*)(p)']]);
  view.stopped();pending.shift()({result:'0x100 <p>'});pending.shift()({result:'0x220 <wrong>'});
  await turn();assert.equal(messages.at(-1).state,'idle');
  view.stopped(paused);await turn();pending.shift()({result:'0x100 <p>'});pending.shift()({result:'0x0'});
  await turn();assert.equal(messages.at(-1).state,'resolved');assert.equal(messages.at(-1).targetAddress,'0x0');
  workspace.textDocuments=[{uri,isDirty:true}];view.select(selected);
  await turn();assert.equal(messages.at(-1).reason,'source');assert.equal(calls.length,4);
});
