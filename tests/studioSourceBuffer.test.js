'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {studio_source_buffers,changed_range}=require('../extension/studioSourceBuffer');

function fixture() {
  const messages=[], operations=[];
  const doc={uri:{scheme:'file',toString:()=> 'file:///project/main.cpp'},version:4,eol:2,isDirty:false,
    text:'int sensor() {\r\n  return 0;\r\n}\r\n',positionAt:i=>i,getText(){return this.text;},
    async save(){this.disk=this.text;this.isDirty=false;return true;}};
  doc.disk=doc.text;
  const api={EndOfLine:{CRLF:2},workspace:{isTrusted:true,
    async applyEdit(edit){
      const {start,end,text}=edit;
      doc.text=doc.text.slice(0,start)+text+doc.text.slice(end);
      doc.version++;doc.isDirty=true;operations.push(edit);return true;
    }},
    Range:class {constructor(start,end){Object.assign(this,{start,end});}},
    WorkspaceEdit:class {replace(uri,range,text){Object.assign(this,range,{uri,text});}}};
  const host=new studio_source_buffers(api,m=>messages.push(m));
  const call=(op,request,version,text)=>host.handle({uri:doc.uri.toString(),op,request,version,text});
  return {doc,messages,operations,api,host,call};
}

test('C++ inline editing preserves CRLF and updates only a changed range until Save',async()=>{
  const {doc,messages,operations,host,call}=fixture();
  host.bind(doc);
  const original=doc.disk;
  await call('bufferChange',2,4,doc.text.replace('0','10').replaceAll('\r\n','\n'));
  assert.equal(doc.disk,original);
  assert.equal(doc.text,original.replace('0','10'));
  assert.equal(operations[0].start,original.indexOf('0'));
  assert.equal(operations[0].start,operations[0].end);
  assert.equal(operations[0].text,'1');
  assert.equal(messages.at(-1).request,2);assert.equal(messages.at(-1).dirty,true);
  await call('bufferSave',3,doc.version);
  assert.equal(doc.disk,doc.text);assert.equal(messages.at(-1).dirty,false);
});

test('only the bound, trusted, current document version accepts a change or save',async()=>{
  const {doc,messages,host,api,call}=fixture();
  const original=doc.text;
  await call('bufferChange',1,4,'unbound');
  assert.equal(messages.at(-1).issue,'unavailable');
  host.bind(doc);doc.version++;
  await call('bufferChange',2,4,'outdated');
  assert.equal(messages.at(-1).issue,'conflict');assert.equal(messages.at(-1).text,original);
  api.workspace.isTrusted=false;
  await call('bufferChange',3,5,'untrusted');
  assert.equal(messages.at(-1).issue,'unavailable');
  api.workspace.isTrusted=true;
  await call('bufferChange',4,5,'x'.repeat(270000));
  assert.equal(messages.at(-1).issue,'size');assert.equal(doc.text,original);
  host.release(doc.uri.toString());
  await call('bufferSave',5,5);
  assert.equal(messages.at(-1).issue,'unavailable');
  assert.deepEqual(changed_range('old',''),{start:0,end:3,text:''});
});

test('two studios cannot write the same pending document version concurrently',async()=>{
  const {doc,host,api,call}=fixture(), second_messages=[];
  const second=new studio_source_buffers(api,m=>second_messages.push(m));
  host.bind(doc);second.bind(doc);
  let finish;
  const apply=api.workspace.applyEdit;
  api.workspace.applyEdit=edit=>new Promise(resolve=>{finish=async()=>resolve(await apply(edit));});
  const first=call('bufferChange',1,4,'int first;');
  await second.handle({op:'bufferChange',uri:doc.uri.toString(),request:2,version:4,text:'int other;'});
  assert.equal(second_messages.at(-1).issue,'conflict');
  await finish();await first;
  assert.equal(doc.text,'int first;');
});
