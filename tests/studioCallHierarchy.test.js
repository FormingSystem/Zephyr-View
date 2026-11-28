'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {studio_call_hierarchy}=require('../extension/studioCallHierarchy');
const {inspect_buffer}=require('../extension/liveSourceGraph');

function uri(path,scheme='file',authority='') {
  return {path,scheme,authority,toString(){return scheme+'://'+authority+path;}};
}
const at=(line,character)=>({start:{line,character}});
const node=(name,uri,line,column)=>({name,uri,kind:11,selectionRange:at(line,column)});
function doc(file,text) {
  const lines=text.split('\n');
  return {uri:uri(file),languageId:'cpp',version:1,isClosed:false,lineCount:lines.length,lineAt:i=>({text:lines[i]})};
}
function deferred() {
  let resolve;
  const promise=new Promise(r=>{resolve=r;});
  return {resolve,promise};
}
function fixture() {
  const source='int main(void) { return fx(); }';
  const root=doc('/app/main.c',source), child=doc('/app/other.c','int fx(){\n  return main();\n}');
  const entry=node('main',root.uri,0,4), other=node('fx',child.uri,0,4);
  const messages=[],opens=[],calls=[],replies=new Map(),docs=new Map([root,child].map(d=>[String(d.uri),d]));
  const api={Position:class {constructor(line,character){this.line=line;this.character=character;}},
    workspace:{isTrusted:true,asRelativePath:u=>u.path.slice(1),openTextDocument:async u=>docs.get(String(u))},
    commands:{executeCommand(command,...args){calls.push({command,args});return replies.get(command)?.(...args);}}};
  const graph=inspect_buffer(root.uri.path,source).graph;
  const host={document:root,snapshot:{graph,version:1},active:true,panel:{webview:{postMessage:m=>messages.push(m)}},
    reveal_hierarchy_document:(...args)=>opens.push(args)};
  const h=new studio_call_hierarchy(api,host);
  const command=(suffix,fn)=>replies.set('vscode.'+suffix,fn);
  command('prepareCallHierarchy',()=>[entry]);
  const prepare=async(request=1,overrides={})=>{
    await h.prepare({request,version:1,symbol:graph.symbols[0].id,uri:String(root.uri),...overrides});
    return messages.at(-1);
  };
  const expand=async(session,id,direction,request=3)=>{
    await h.expand({session,id,direction,request});return messages.at(-1);
  };
  return {h,api,host,root,child,entry,other,messages,opens,calls,command,prepare,expand};
}

test('prepare uses the source identifier column and returns distinct overloads',async()=>{
  const {prepare,entry,command,calls}=fixture();
  command('prepareCallHierarchy',()=>[entry,{...entry},node('main',entry.uri,2,4)]);
  const answer=await prepare();
  assert.equal(answer.status,'ok');assert.equal(answer.items.length,2);
  assert.deepEqual(calls.map(c=>[c.command,c.args[1].line,c.args[1].character]),[['vscode.prepareCallHierarchy',0,4]]);
  assert.notEqual(answer.items[0].id,answer.items[1].id);
  const code='int run(int n) { return n; } int run(char c) { return c; }';
  const rows=inspect_buffer('test.cpp',code).graph.symbols.filter(r=>r.name==='run');
  assert.deepEqual(rows.map(r=>r.column),[code.indexOf('run'),code.lastIndexOf('run')]);
});

test('calls retain opaque provider items, distinct call sites, correct owning documents and recursive identities',async()=>{
  const {prepare,expand,entry,other,command,calls,h,opens,root,child}=fixture();
  const {items:[main],session}=await prepare();
  command('provideOutgoingCalls',target=>{
    if (target===other) return [{to:entry,fromRanges:[at(1,9)]}];
    assert.equal(target,entry);
    return [{to:other,fromRanges:[at(0,24),at(0,24)]},{to:{...other},fromRanges:[at(0,25)]},
      {to:node('foreign',uri('/file','command'),1,0),fromRanges:[]}];
  });
  command('provideIncomingCalls',target=>{
    assert.equal(target,entry);return [{from:other,fromRanges:[at(1,9),at(1,9)]}];
  });
  const outgoing=(await expand(session,main.id,'outgoing')).edges;
  const incoming=(await expand(session,main.id,'incoming')).edges;
  assert.equal(outgoing.length,1);
  assert.deepEqual(outgoing[0].sites.map(s=>[s.uri,s.line,s.column]),[[String(root.uri),1,24],[String(root.uri),1,25]]);
  assert.deepEqual(incoming[0].sites.map(s=>[s.uri,s.line,s.column]),[[String(child.uri),2,9]]);
  assert.equal(incoming[0].item.id,outgoing[0].item.id);
  assert.equal((await expand(session,outgoing[0].item.id,'outgoing')).edges[0].item.id,main.id);
  await expand(session,main.id,'outgoing');
  assert.equal(calls.length,4);
  for (const [i,target] of [outgoing[0].sites[0],incoming[0].sites[0],incoming[0].item].entries()) {
    await h.reveal({session,id:target.id,navigationId:i});
  }
  assert.deepEqual(opens,[[root,1,24,0],[child,2,9,1],[child,1,4,2]]);
});

test('only issued handles may navigate and a later click wins',async()=>{
  const {prepare,expand,h,api,command,other,child,root,opens}=fixture();
  const {items:[main],session}=await prepare();
  command('provideIncomingCalls',()=>[{from:other,fromRanges:[]}]);
  const [edge]=(await expand(session,main.id,'incoming')).edges;
  const delay=deferred();let opened=0;
  api.workspace.openTextDocument=u=>{opened++;return String(u)===String(child.uri) ? delay.promise : root;};
  await h.reveal({session,id:'file:///etc/passwd',navigationId:0});
  await h.reveal({session:session+1,id:main.id,navigationId:0});
  const old=h.reveal({session,id:edge.item.id,navigationId:1});
  await h.reveal({session,id:main.id,navigationId:2});delay.resolve(child);await old;
  assert.equal(opened,2);assert.deepEqual(opens,[[root,1,4,2]]);
  api.workspace.isTrusted=false;
  await h.reveal({session,id:main.id,navigationId:3});
  assert.equal(opened,2);
});

test('edits during discovery invalidate newly discovered target positions',async()=>{
  const {prepare,expand,command,other,child,h,messages}=fixture();
  const {items:[root],session}=await prepare();
  const delay=deferred();command('provideOutgoingCalls',()=>delay.promise);
  const pending=expand(session,root.id,'outgoing');
  h.changed(child.uri);delay.resolve([{to:other,fromRanges:[]}]);await pending;
  assert.equal(messages.at(-1).kind,'invalidated');
  assert.equal(messages.some(m=>m.kind==='children'),false);
});

test('provider absence, failures, an empty branch and stale or untrusted requests stay distinguishable',async()=>{
  const {prepare,expand,api,command,entry,calls}=fixture();
  command('prepareCallHierarchy',()=>[]);
  assert.equal((await prepare()).status,'unavailable');
  command('prepareCallHierarchy',()=>{throw Error('language service busy');});
  assert.equal((await prepare()).status,'error');
  command('prepareCallHierarchy',()=>[entry]);
  const {items:[main],session}=await prepare();
  command('provideIncomingCalls',()=>{throw Error('index busy');});
  assert.equal((await expand(session,main.id,'incoming')).status,'error');
  command('provideIncomingCalls',()=>[]);
  assert.deepEqual((await expand(session,main.id,'incoming')).edges,[]);
  const count=calls.length;
  assert.equal((await prepare(4,{version:99})).status,'stale');
  assert.equal((await prepare(5,{symbol:'forged'})).status,'unavailable');
  api.workspace.isTrusted=false;
  assert.equal((await prepare(6)).status,'restricted');
  assert.equal(calls.length,count);
});
