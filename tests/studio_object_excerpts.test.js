'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {object_excerpts}=require('../extension/studio_object_excerpts');

test('expanded rows get actual source lines once per file, never lines from a different index snapshot',async()=>{
  const text='int count;\nif (count) {\n  save(count);\n}\n',uri={toString:()=>'file:///app/main.c'};
  const item={name:'count',uses:[{uri:String(uri),line:2,column:4},{uri:String(uri),line:3,column:7}]};
  let reads=0;
  const workspace={isTrusted:true,textDocuments:[],fs:{readFile:async()=>{reads++;return Buffer.from(text);}}};
  const messages=[],flow={api:{workspace},revision:2,serial:2,by_object:new Map([['count',item]]),
    file_by_uri:new Map([[String(uri),{uri,digest:createHash('sha256').update(text).digest('hex')}]]),
    sources:{catalog:{authorized:async()=>true}},send:m=>messages.push(m)};
  const request={revision:2,key:'count',uses:[1,0,1,99]};
  await object_excerpts(flow,request);
  assert.equal(reads,1);assert.deepEqual(messages[0].snippets,[{use:1,text:'save(count);'},{use:0,text:'if (count) {'}]);
  workspace.textDocuments.push({uri,getText:()=>text.replace('save','other')});
  await object_excerpts(flow,request);assert.equal(reads,1);assert.deepEqual(messages.at(-1).snippets,[]);
  await object_excerpts(flow,{...request,revision:1});assert.equal(messages.length,2);
});
