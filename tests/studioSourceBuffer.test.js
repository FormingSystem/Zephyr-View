'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {studio_source_buffers,changed_range,editor_selection,show_source_selection}=require('../extension/studioSourceBuffer');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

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

test('native editor selection retains direction and clamps positions to the current document',async()=>{
  class Selection {
    constructor(anchor,active) {Object.assign(this,{anchor,active});}
    get isReversed() {return this.anchor.line>this.active.line;}
  }
  class Position {constructor(line,character) {this.line=line;this.character=character;}}
  const api={Selection,Position};
  const doc={validatePosition:({line,character})=>new Position(Math.min(2,line),Math.min(5,character))};
  const backward={anchor:{line:7,character:2},active:{line:0,character:11}};
  assert.deepEqual(editor_selection(api,doc,backward),new Selection(new Position(2,2),new Position(0,5)));
  assert.equal(editor_selection(api,doc,{...backward,anchor:{line:1,character:-1}}),undefined);
  assert.equal(editor_selection(api,doc),undefined);
  let options;
  const native={};
  api.window={async showTextDocument(doc,args) {options=args;return native;}};
  await show_source_selection(api,doc,-2,undefined,backward);
  assert.equal(native.selection,options.selection);
  assert.deepEqual(native.selection,new Selection(new Position(2,2),new Position(0,5)));
});

test('source editor restores the selection and scroll, and rebinds a reopened file without losing queued edits',browser_required,t=>
  exercise_webview(t,{scripts:['ui','sourceBuffer'],body:'<main></main>',exercise:async function(){
    const messages=[],check=(ok,why)=>{if (!ok) throw Error(why);};
    let cursor_line;
    const buffer=new ZephyrSourceBuffer((cn,en)=>en,(op,fields)=>messages.push({...fields,op}),line=>cursor_line=line,()=>{});
    const {input}=buffer;
    Object.assign(input.style,{height:'60px',width:'180px',lineHeight:'18px'});
    document.querySelector('main').append(buffer.element,buffer.footer);
    const a={uri:'file:///app/main.cpp',text:('/* 😀 */ '+'x'.repeat(100)+'\n').repeat(160),current:7};
    const b={uri:'file:///app/helper.cpp',text:'int other;',current:2};
    const ack=(source,more={})=>buffer.receive({uri:source.uri,request:messages.at(-1).request,
      text:source.text,version:source.current,dirty:false,...more});
    buffer.show(a,true);buffer.toggle(a,{},1);ack(a);
    const anchor=a.text.indexOf('\n')+4;
    input.setSelectionRange(3,anchor,'backward');input.scrollTop=420;input.scrollLeft=90;
    const view={top:input.scrollTop,left:input.scrollLeft};
    check(view.top>0 && view.left>0,'scrollable C++ fixture');
    buffer.show(b,true);buffer.toggle(b,{},1);ack(b);buffer.show(undefined,true);buffer.show(a,true);
    check(input.scrollTop===view.top && input.scrollLeft===view.left,'restored both scroll axes after hidden input');
    check(input.selectionStart===3 && input.selectionEnd===anchor && input.selectionDirection==='backward','restored backwards selection');
    const range=buffer.document_selection();
    check(range.anchor.line===1 && range.anchor.character===3 && range.active.line===0 && range.active.character===3,'UTF-16 positions');
    input.setSelectionRange(3,anchor,'forward');buffer.report_line();
    check(cursor_line===2,'cursor line follows the active end');
    input.value='int unsent;';input.dispatchEvent(new Event('input'));
    const old=messages.at(-1);
    buffer.show(b,true);
    buffer.receive({uri:a.uri,issue:'unavailable',text:a.text,version:a.current});
    buffer.show({...a,current:1,text:'int reopened;'},true);
    check(messages.at(-1).op==='bufferEnter','reopening explicitly binds the new document');
    ack(a,{version:1,text:'int reopened;'});
    buffer.receive({uri:a.uri,request:old.request,text:'old callback',version:8});
    check(input.value==='int unsent;' && buffer.file.version===1 && !buffer.retry.hidden,'retained edits on the new version');
    buffer.retry.click();
    check(messages.at(-1).text==='int unsent;' && messages.at(-1).version===1,'retry targets new working copy');
    ack(a,{text:'int unsent;',version:2,dirty:true});
    buffer.receive({uri:a.uri,issue:'unavailable',text:'int unsent;',version:2});
    buffer.show(undefined,true);
    buffer.receive({uri:a.uri,text:'int disk;',version:2});
    buffer.show({...a,text:'int disk;',current:2},true);
    ack(a,{version:2,text:'int disk;'});
    check(input.value==='int disk;' && !buffer.file.issue,'reopening a clean buffer adopts disk state');
    input.value='int mine;';input.dispatchEvent(new Event('input'));
    buffer.receive({uri:a.uri,text:'int latest;',version:4,dirty:true});
    ack(a,{version:3,text:'int earlier;',issue:'conflict'});
    buffer.discard.click();
    check(input.value==='int latest;' && buffer.file.version===4,'use current host text after out-of-order conflict');
  }}));
