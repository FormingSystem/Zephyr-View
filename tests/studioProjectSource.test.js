'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {EventEmitter,once}=require('node:events');
const Module=require('node:module');
const path=require('node:path').posix;

class Uri {
  constructor(name,scheme='vscode-remote',authority='wsl+studio') {
    this.path=name; this.fsPath=name;this.scheme=scheme;this.authority=authority;
  }
  static joinPath(base,...segments) { return base.with({path:path.join(base.path,...segments)}); }
  with({path:name}) { return new Uri(name,this.scheme,this.authority); }
  toString() { return this.scheme+'://'+this.authority+this.path; }
}
class SourceBreakpoint { constructor(location) {this.location=location;} }
class Location { constructor(uri,start) {this.uri=uri;this.range={start};} }
function document(uri,text) {
  return {uri,text,fileName:uri.path,languageId:'c',version:1,isDirty:false,
    get lineCount(){return this.text.split('\n').length;},lineAt(line){return {range:{start:{line},end:{line}}};},
    offsetAt(){return this.text.length;},getText(){return this.text;}};
}

function fixture(t,sessions,initial_scheme,native=false) {
  const folder={uri:new Uri('/work')}, peer={uri:new Uri('/other')};
  const events=new EventEmitter(),docs=new Map(),messages=[];
  const on=name=>listener=>{events.on(name,listener);return {dispose:()=>events.off(name,listener)};};
  const workspace={isTrusted:true,fs:{stat:async uri=>{
    if (docs.has(uri.toString())) return {type:1};
    if ([...docs.values()].some(doc=>doc.uri.path.startsWith(uri.path+'/'))) return {type:2};
    throw Error('No file');
  }},
    onDidChangeTextDocument:on('change'),onDidSaveTextDocument:on('save'),onDidCloseTextDocument:on('close'),
    asRelativePath:uri=>uri.path,openTextDocument:async uri=>docs.get(uri.toString()),
    getWorkspaceFolder:uri=>uri.path.startsWith('/work/') ? folder : peer,
    getConfiguration:()=>({get:()=>undefined}),findFiles:async()=>Array.from(docs.values(),d=>d.uri)};
  const window={visibleTextEditors:[],showOpenDialog:async()=>undefined};
  const tabs=[{viewColumn:1},{viewColumn:2},{viewColumn:3}],opens=[];
  window.onDidChangeActiveTextEditor=on('active');
  window.onDidChangeTextEditorSelection=on('selection');
  window.tabGroups={all:tabs};
  window.showTextDocument=async(doc,options)=>{
    const viewColumn=options.viewColumn===-2 ? 2 : options.viewColumn;
    const active=options.selection?.start || {line:0,character:0};
    const editor={document:doc,selection:{active,anchor:active},viewColumn};
    opens.push({doc,options});window.activeTextEditor=editor;
    events.emit('active',editor);return editor;
  };
  const debug={breakpoints:[],onDidChangeBreakpoints:on('points'),
    addBreakpoints(points){this.breakpoints.push(...points);events.emit('points');},
    removeBreakpoints(points){this.breakpoints=this.breakpoints.filter(p=>!points.includes(p));events.emit('points');}};
  const vscode={Uri,FileType:{File:1},env:{language:'en'},SourceBreakpoint,Location,workspace,window,debug,
    ViewColumn:{Beside:-2},Range:class{constructor(start,end){Object.assign(this,{start,end});}},
    commands:{},Position:class {constructor(line,character){Object.assign(this,{line,character});}},
    extensions:{getExtension:()=>undefined},
    RelativePattern:class {constructor(base,pattern){Object.assign(this,{base,pattern});}}};
  const mod=require.resolve('../extension/studioProjectSourceHost'),dialogs=require.resolve('../extension/fileDialogs');
  const load=Module._load;
  let ctor;
  try {
    delete require.cache[mod];delete require.cache[dialogs];
    Module._load=function(id,...args){return id==='vscode' ? vscode : load.call(this,id,...args);};
    ctor=require(mod).studio_project_sources;
  } finally {Module._load=load;}
  const panel={visible:true,active:true,viewColumn:1,onDidDispose:on('dispose'),webview:{postMessage:async msg=>{
    messages.push(msg);events.emit('rendered',msg);
  }}};
  const design_path='/work/apps/current/design.zephyr-program.json';
  const target={selection:{folder:folder.uri.toString(),app:'apps/current'},folder:()=>folder};
  const recreate=(scheme,name=design_path)=>new ctor(panel,{uri:new Uri(name,scheme)},target,sessions,
    native?{native,folder,application:new Uri('/work/apps/current')}:{});
  const host=recreate(initial_scheme);
  t.after(()=>host.dispose());
  const add=(name,text,scheme)=>{const doc=document(new Uri(name,scheme),text);docs.set(doc.uri.toString(),doc);return doc;};
  return {host,recreate,add,events,workspace,window,debug,opens,commands:vscode.commands,messages,last:()=>messages.at(-1)};
}

test('project diagrams use the same native group for source and configuration and preserve the current file on a bad path',async t=>{
  const h=fixture(t,undefined,undefined,true);
  const main=h.add('/work/apps/current/src/main.c','int main(void) {\n\treturn 0;\n}');
  const conf=h.add('/work/apps/current/prj.conf','CONFIG_GPIO=y');conf.languageId='ini';
  h.add('/work/prj.conf','CONFIG_SERIAL=y').languageId='ini';
  await h.host.handle({op:'enter'});
  assert.equal(h.opens[0].doc,main);
  assert.equal(h.opens[0].options.viewColumn,-2);
  assert.equal(h.messages.find(m=>m.type==='projectSource').source.text,undefined);
  await h.host.handle({op:'openPath',path:'prj.conf',request:2});
  assert.equal(h.last().ok,false);assert.match(h.last().message,/Several files/);
  assert.equal(h.host.document,main);
  await h.host.handle({op:'openPath',path:'apps/current/prj.conf',request:3});
  assert.deepEqual(h.last(),{type:'projectPathResult',request:3,ok:true});
  assert.equal(h.opens[1].doc,conf);
  assert.equal(h.opens[1].options.viewColumn,2);
  assert.equal(h.messages.filter(m=>m.type==='projectSource').at(-1).source.issue,'unsupported');
  await h.host.handle({op:'browse',request:4});
  assert.equal(h.last().cancelled,true);
  assert.equal(h.host.document,conf);
  const editor={document:conf,viewColumn:2,selection:{active:{line:0,character:4}}};
  h.events.emit('selection',{textEditor:editor});
  assert.deepEqual(h.last(),{type:'projectLocation',uri:conf.uri.toString(),line:1,column:4});
  const count=h.messages.length;
  h.events.emit('selection',{textEditor:{...editor,viewColumn:3}});
  assert.equal(h.messages.length,count);
});

test('native project configuration uses the language provider outline and ignores a reply for a closed file',async t=>{
  const h=fixture(t,undefined,undefined,true);
  h.add('/work/apps/current/src/main.c','int main(void) {}');
  const config=h.add('/work/apps/current/layout.json','{\n  "enabled":true\n}');
  config.languageId='json';
  const pending=[];
  h.commands.executeCommand=async(command,uri)=>{
    assert.equal(command,'vscode.executeDocumentSymbolProvider');
    assert.equal(uri,config.uri);
    return new Promise(resolve=>pending.push(resolve));
  };
  await h.host.handle({op:'enter'});
  await h.host.handle({op:'openPath',path:'layout.json',request:1});
  const symbol={name:'enabled',selectionRange:{start:{line:1,character:3}}};
  const rendered=once(h.events,'rendered');
  pending.shift()([symbol]);
  const [reply]=await rendered;
  assert.deepEqual(reply.source.outline,[{name:'enabled',detail:'',line:2,column:3,depth:0}]);
  config.version++;
  await h.host.render();
  await h.host.handle({op:'openPath',path:'src/main.c',request:2});
  const count=h.messages.length;
  pending.shift()([symbol]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.messages.length,count);
});

test('a hierarchy location binds the side reader to a real document while leaving the original graph mounted',async t=>{
  const h=fixture(t),main=h.add('/work/apps/current/src/main.c','int main(void) {}');
  const cpp=h.add('/work/apps/current/src/helper.cpp','int helper() {return 1;}');
  await h.host.handle({op:'enter'});
  const rootUri=main.uri.toString(),uri=cpp.uri.toString();
  assert.equal(h.host.reveal_hierarchy_document(cpp,1,4,6),true);
  assert.equal(h.host.document,main);
  assert.equal(h.last().source.text,cpp.text);
  assert.equal(h.last().column,4);
  await h.host.handle({op:'bufferEnter',uri,rootUri,hierarchyNavigation:5,request:1});
  assert.equal(h.last().issue,'unavailable');
  await h.host.handle({op:'bufferEnter',uri,rootUri,hierarchyNavigation:6,request:2});
  assert.equal(h.last().version,1);
  cpp.text='int helper() {return 2;}';cpp.version++;
  h.events.emit('change',{document:cpp,contentChanges:[{}]});
  assert.equal(h.last().source.text,cpp.text);
  await h.host.handle({op:'leaveHeader'});
  assert.equal(h.host.resolve_document({uri,rootUri,hierarchyNavigation:6}),undefined);
  assert.equal(h.host.document,main);
});

test('the default document belongs to the active app even when another app in the same folder is visible',async t=>{
  const h=fixture(t);
  const external=h.add('/other/src/main.c','void unrelated(void) {}');
  const sibling=h.add('/work/apps/current-demo/src/main.c','void unrelated(void) {}');
  const main=h.add('/work/apps/current/src/main.c','void target(void) {}');
  h.window.visibleTextEditors=[external,sibling].map(document=>({document}));
  await h.host.handle({op:'enter'});
  assert.equal(h.last().source.uri,main.uri.toString());
  assert.equal(h.last().source.graph.symbols[0].name,'target');
});

test('the source browser lists project-wide C++ files without opening a peer workspace',async t=>{
  const h=fixture(t);
  h.add('/work/apps/current/src/main.c','int main(void) {}');
  const header=h.add('/work/drivers/board.hpp','struct Board {};');
  h.add('/other/drivers/board.hpp','struct Other {};');
  h.add('/work/board.txt','other');
  await h.host.handle({op:'enter'});await h.host.handle({op:'list'});
  const paths=h.last().files.map(file=>file.label);
  assert.deepEqual(paths,['/work/apps/current/src/main.c','/work/drivers/board.hpp']);
  await h.host.handle({op:'pick',uri:header.uri.toString()});
  assert.equal(h.last().source.uri,header.uri.toString());
});

test('a debugger saving an associated untitled design restores its exact workspace source and presentation',async t=>{
  const {studio_source_sessions}=require('../extension/studioSourceSessions');
  const h=fixture(t,new studio_source_sessions(),'untitled');
  h.add('/work/apps/current/src/main.c','int main(void) {}');
  const cpp=h.add('/work/apps/current/src/pipeline.cpp','void poll() {\n sample();\n}');
  const file=cpp.uri.toString();
  await h.host.ready();
  const token=h.last().token;
  await h.host.handle({op:'enter'});
  await h.host.handle({op:'list',request:1});
  await h.host.handle({op:'pick',uri:file});
  await h.host.handle({op:'remember',token,root:file,file,line:2,tab:'calls',editing:true,pane:'source'});
  const next=h.recreate('vscode-remote');
  t.after(()=>next.dispose());
  // The obsolete panel must not clear the new panel's state while VS Code is replacing it.
  await h.host.handle({op:'leave'});
  h.host.dispose();
  const at=h.messages.length;
  await next.ready({root:'file:///outside/forged.cpp',file:'file:///outside/forged.cpp',line:8});
  const restored=h.messages.slice(at);
  assert.equal(restored.find(m=>m.type==='projectSource').source.uri,file);
  const view=restored.find(m=>m.type==='openProjectSource').view;
  assert.deepEqual(view,{root:file,file,line:2,anchor:undefined,tab:'calls',editing:true,pane:'source'});
  const forged={op:'remember',token:restored[0].token,root:file,file:'file:///outside/forged.cpp',line:11};
  await next.handle(forged);
  await next.handle({...forged,token,file,line:3});
  assert.equal(next.session.read().view.line,2);
  const other=h.recreate('vscode-remote','/work/apps/current/another.zephyr-program.json');
  t.after(()=>other.dispose());
  const before=h.messages.length;await other.ready({...view,key:next.session.key});
  assert.deepEqual(h.messages.slice(before).map(m=>m.type),['projectViewSession']);
  await next.handle({op:'leave'});
  const closed=h.recreate('vscode-remote');t.after(()=>closed.dispose());
  await closed.ready();assert.equal(h.last().type,'projectViewSession');assert.ok(!closed.active);
});

test('editing observes the unsaved document version; a new incomplete file never inherits another file’s graph',async t=>{
  const h=fixture(t),main=h.add('/work/apps/current/src/main.c','void task(void) {k_sem_take(&sem,K_FOREVER);}');
  await h.host.handle({op:'enter'});
  assert.equal(h.last().source.graph.signals[0].direction,'in');
  main.text='void task(void) {k_sem_give(&sem);}';main.version++;main.isDirty=true;
  const refreshed=once(h.events,'rendered',{signal:AbortSignal.timeout(3000)});
  h.events.emit('change',{document:main,contentChanges:[{}]});
  const [edit]=await refreshed;
  assert.equal(edit.source.dirty,true);assert.equal(edit.source.current,2);
  assert.equal(edit.source.text,main.text);assert.equal(edit.source.graph.signals[0].direction,'out');
  const broken=h.add('/work/apps/current/src/draft.h','struct partial {');
  await h.host.handle({op:'list'});
  assert.ok(h.last().files.some(file=>file.uri===broken.uri.toString()));
  await h.host.handle({op:'pick',uri:broken.uri.toString()});
  assert.equal(h.last().source.issue,'incomplete');assert.equal(h.last().source.uri,broken.uri.toString());
  assert.equal(h.last().source.graph,undefined);
  await h.host.handle({op:'browse'});assert.equal(h.last().source.uri,broken.uri.toString());
});

test('source breakpoints require the bound URI, revision, valid line and trusted workspace',async t=>{
  const h=fixture(t),main=h.add('/work/apps/current/src/main.c','void example(void) {\n action();\n}');
  await h.host.handle({op:'enter'});
  const request={op:'breakpoint',line:2,uri:main.uri.toString(),version:main.version};
  for (const update of [{line:0},{line:4},{line:NaN},{uri:'file:///unrelated.c'},{version:99}]) {
    await h.host.handle({...request,...update});
  }
  h.workspace.isTrusted=false;await h.host.handle(request);
  assert.deepEqual(h.debug.breakpoints,[]);
  h.workspace.isTrusted=true;await h.host.handle(request);
  assert.equal(h.debug.breakpoints[0].location.uri,main.uri);
  assert.deepEqual(h.last().breakpoints,[2]);
  await h.host.handle(request);assert.deepEqual(h.debug.breakpoints,[]);
  await h.host.handle({op:'leave'});await h.host.handle(request);assert.deepEqual(h.debug.breakpoints,[]);
});

test('studio export serializes the bound source model and refuses a stale revision',async t=>{
  const h=fixture(t);
  const doc=h.add('/work/apps/current/src/main.c','struct Pin { int n; };\nstruct Board { struct Pin pin; };');
  await h.host.handle({op:'enter'});
  const target=Uri.joinPath(doc.uri,'..','board.puml');
  const writes=[];
  let prompts=0;
  h.window.showSaveDialog=async()=>{prompts++;return target;};
  h.workspace.textDocuments=[doc];
  h.workspace.fs.writeFile=async(uri,bytes)=>writes.push([uri.toString(),bytes.toString()]);
  h.window.showInformationMessage=async()=>undefined;
  const message={op:'exportClassDiagram',uri:doc.uri.toString(),version:doc.version};
  await h.host.handle({...message,version:0});
  assert.equal(prompts,0);
  await h.host.handle(message);
  assert.equal(writes[0][0],target.toString());
  assert.match(writes[0][1],/T2 \*-- T1 : pin/);
});


function linked_fixture(t) {
  const h=fixture(t), dir='/work/apps/current/src/';
  const main=h.add(dir+'main.c','#include "board.h"\nstruct App { struct Pin pin; };');
  const header=h.add(dir+'board.h','struct Pin {\n  int level;\n};');
  h.workspace.textDocuments=[main,header];
  const request=()=>({uri:main.uri.toString(),version:main.version,graphRevision:h.host.snapshot.graphRevision});
  const reveal=()=>({op:'revealHeader',...request(),file:header.uri.toString(),line:1,navigationId:1});
  return {...h,main,header,request,reveal};
}

function disk_header_fixture(t,diskText,editorText,openDuringScan=false) {
  const h=linked_fixture(t);
  h.header.text=editorText;
  h.workspace.textDocuments=[h.main];
  const open=()=>{
    if (!h.workspace.textDocuments.includes(h.header)) h.workspace.textDocuments.push(h.header);
  };
  h.workspace.fs.readFile=async uri=>{
    assert.equal(uri.toString(),h.header.uri.toString());
    if (openDuringScan) open();
    return Buffer.from(diskText);
  };
  const openDocument=h.workspace.openTextDocument;
  h.workspace.openTextDocument=async uri=>{
    if (uri.toString()===h.header.uri.toString()) open();
    return openDocument(uri);
  };
  return h;
}

test('the first header click selects the declaration and member on the editor’s logical lines',async t=>{
  const lines=['// Header','#ifndef PIN_H','#define PIN_H','struct Pin {','  int level;','};','#endif',''];
  const cases=[
    ['LF',lines.join('\n'),'\r\n'],
    ['CRLF',lines.join('\r\n'),'\n'],
    ['CR',lines.join('\r'),'\n'],
    ['mixed',lines[0]+'\r\n'+lines[1]+'\n'+lines[2]+'\r'+lines.slice(3).join('\r\n'),'\r\n']
  ];
  for (const [name,diskText,editorEol] of cases) {
    await t.test(name,async t=>{
      const h=disk_header_fixture(t,diskText,lines.join(editorEol),name==='mixed');
      await h.host.handle({op:'enter'});
      const pin=h.last()?.source.graph.class_diagram.nodes.find(node=>node.name==='Pin');
      assert.equal(pin?.line,4);assert.equal(pin.members[0].line,5);
      for (const line of [pin.line,pin.members[0].line]) {
        await h.host.handle({...h.reveal(),line});
        assert.equal(h.last().type,'projectHeader');assert.equal(h.last().line,line);
        assert.equal(h.last().source.text.split(editorEol)[line-1],lines[line-1]);
      }
    });
  }
});

test('a first header click discards a changed declaration and rebuilds from the editor',async t=>{
  const h=disk_header_fixture(t,'struct Pin {\r\n  int level;\n};','struct Pin {\r\n  int state;\r\n};');
  await h.host.handle({op:'enter'});
  const before=h.last();
  const refreshed=once(h.events,'rendered',{signal:AbortSignal.timeout(3000)});
  await h.host.handle({...h.reveal(),line:2});
  assert.equal(h.last(),before);
  const [after]=await refreshed;
  assert.equal(after.type,'projectSource');assert.notEqual(after.source.graphRevision,before.source.graphRevision);
  const pin=after.source.graph.class_diagram.nodes.find(node=>node.name==='Pin');
  assert.match(pin.members[0].name,/\bstate\b/);
});

test('a directly included type opens its own buffer; edits and breakpoints stay bound to that header',async t=>{
  const h=linked_fixture(t);
  await h.host.handle({op:'enter'});
  const initial=h.last();
  const node=initial.source.graph.class_diagram.nodes.find(n=>n.name==='Pin');
  assert.equal(node.file,h.header.uri.toString());
  await h.host.handle({...h.reveal(),line:3});assert.equal(h.last(),initial);
  await h.host.handle({...h.reveal(),file:h.main.uri.toString()});assert.equal(h.last(),initial);
  await h.host.handle(h.reveal());
  assert.equal(h.last().type,'projectHeader');assert.equal(h.last().source.text,h.header.text);
  const act={op:'breakpoint',uri:node.file,line:2,version:h.header.version,
    rootUri:h.main.uri.toString(),graphRevision:h.request().graphRevision};
  await h.host.handle(act);
  assert.equal(h.debug.breakpoints[0].location.uri,h.header.uri);
  assert.deepEqual(h.last().breakpoints,[2]);assert.equal(h.last().navigationId,1);
  await h.host.handle({op:'leaveHeader'});
  await h.host.handle(act);assert.equal(h.debug.breakpoints.length,1);
  await h.host.handle(h.reveal());
  const event=once(h.events,'rendered',{signal:AbortSignal.timeout(3000)});
  h.header.text='\n'+h.header.text;h.header.version++;h.header.isDirty=true;
  h.events.emit('change',{document:h.header,contentChanges:[{}]});
  await h.host.handle(act);assert.equal(h.debug.breakpoints.length,1);
  const [fresh]=await event;
  assert.notEqual(fresh.source.graphRevision,act.graphRevision);
  assert.equal(fresh.source.graph.class_diagram.nodes.find(n=>n.name==='Pin').line,2);
  await h.host.handle({...h.reveal(),line:2,navigationId:3});
  assert.equal(h.last().source.dirty,true);assert.equal(h.last().line,2);
});

test('dependency edits during export invalidate the diagram even if the source revision is unchanged',async t=>{
  const h=linked_fixture(t);
  await h.host.handle({op:'enter'});
  let writes=0,warnings=0;
  h.workspace.fs.writeFile=async()=>writes++;
  h.window.showWarningMessage=async()=>warnings++;
  h.window.showSaveDialog=async()=>{
    h.header.text+='\n';h.header.version++;
    h.events.emit('change',{document:h.header,contentChanges:[{}]});
    return Uri.joinPath(h.main.uri,'..','result.puml');
  };
  await h.host.handle({op:'exportClassDiagram',...h.request()});
  assert.equal(writes,0);assert.equal(warnings,1);
});

test('editing an included header updates the live UML before explicit file save',async t=>{
  const h=linked_fixture(t), doc=h.header, uri=doc.uri.toString(), api=h.host.buffers.api;
  const original=doc.text;
  let disk=original;
  api.EndOfLine={CRLF:2};
  api.Range=class {constructor(start,end){Object.assign(this,{start,end});}};
  api.WorkspaceEdit=class {replace(uri,range,text){Object.assign(this,range,{uri,text});}};
  doc.positionAt=offset=>offset;
  doc.save=async()=>{disk=doc.text;doc.isDirty=false;h.events.emit('save',doc);return true;};
  h.workspace.applyEdit=async({uri:target,start,end,text})=>{
    assert.equal(target,doc.uri);
    doc.text=doc.text.slice(0,start)+text+doc.text.slice(end);
    doc.version++;doc.isDirty=true;
    h.events.emit('change',{document:doc,contentChanges:[{}]});
    return true;
  };
  await h.host.handle({op:'enter'});
  const context={rootUri:h.main.uri.toString(),graphRevision:h.request().graphRevision};
  await h.host.handle({op:'bufferEnter',uri,...context,request:1});
  assert.equal(h.last().issue,'unavailable');
  await h.host.handle(h.reveal());
  await h.host.handle({op:'bufferEnter',uri,...context,request:2});
  assert.equal(h.last().text,original);
  const updated=original.replace('level','voltage');
  await h.host.handle({op:'bufferChange',uri,version:1,request:3,text:updated});
  assert.equal(h.last().text,updated);assert.equal(h.last().dirty,true);
  assert.equal(disk,original);
  const [graph]=await once(h.events,'rendered',{signal:AbortSignal.timeout(3000)});
  const pin=graph.source.graph.class_diagram.nodes.find(node=>node.file===uri);
  assert.equal(pin.members[0].name,'int voltage');
  assert.notEqual(graph.source.graphRevision,context.graphRevision);
  assert.equal(graph.source.headerVersions[uri],doc.version);
  await h.host.handle({op:'breakpoint',...context,uri,version:doc.version,line:doc.lineCount+1});
  assert.equal(h.debug.breakpoints.length,0);
  const opened=[];
  api.ViewColumn={Beside:-2};h.window.showTextDocument=async(d,options)=>opened.push([d,options.selection.start.line]);
  await h.host.handle({op:'edit',...context,liveBuffer:true,uri,version:1,line:99});
  assert.deepEqual(opened,[[doc,doc.lineCount-1]]);
  await h.host.handle({op:'leaveHeader'});
  await h.host.handle({op:'edit',...context,liveBuffer:true,uri,version:1,line:1});
  assert.equal(opened.length,1);
  await h.host.handle({op:'bufferSave',uri,version:2,request:4});
  assert.equal(disk,updated);assert.equal(h.last().dirty,false);
});

test('late headers cannot reopen after return; restricted workspaces stay in the root file',async t=>{
  const h=linked_fixture(t);
  await h.host.handle({op:'enter'});
  let finish;
  h.workspace.openTextDocument=()=>new Promise(resolve=>{finish=resolve;});
  const request=h.host.handle(h.reveal());
  await h.host.handle({op:'leaveHeader'});
  finish(h.header);await request;
  assert.equal(h.last().type,'projectSource');
  h.workspace.isTrusted=false;
  await h.host.render();
  assert.equal(h.last().source.graph.class_diagram.nodes.some(n=>n.file),false);
});

test('leaving while a picker is open does not apply the late selection on reentry',async t=>{
  const h=fixture(t),main=h.add('/work/apps/current/src/main.c','void current(void) {}');
  const temp=h.add('/work/apps/current/src/temp.c','void next(void) {}');
  await h.host.handle({op:'enter'});
  const pending=once(h.events,'choices');let settle;
  h.window.showOpenDialog=()=>new Promise(resolve=>{settle=resolve;h.events.emit('choices');});
  const pick=h.host.handle({op:'browse'});await pending;
  await h.host.handle({op:'leave'});
  settle([temp.uri]);await pick;
  await h.host.handle({op:'enter'});assert.equal(h.last().source.uri,main.uri.toString());
});

test('a C++ main and a debugger-selected C implementation open at their real application locations',async t=>{
  const h=fixture(t),cpp=h.add('/work/apps/current/src/main.cpp','int main() {}');
  const c=h.add('/work/apps/current/drivers/sensor.c','int read(void) {\nreturn 2;\n}');
  await h.host.handle({op:'enter'});
  assert.equal(h.last().source.uri,cpp.uri.toString());
  await h.host.reveal_document(c,2,true);
  assert.deepEqual(h.last(),{type:'projectLocation',uri:c.uri.toString(),line:2,edit:true});
});

test('language definitions resolve the exact C++ token, offer ambiguous results and return to the call',async t=>{
  const h=fixture(t),cpp=h.add('/work/apps/current/src/main.cpp','int main() {\n  return sensor_read();\n}');
  const c=h.add('/work/apps/current/src/sensor.c','int sensor_read(void) { return 4; }');
  const alt=h.add('/work/apps/current/src/mock.c','int sensor_read(void) { return 0; }');
  const range={start:{line:0,character:4}};
  const query={op:'definition',uri:cpp.uri.toString(),version:1,line:2,column:9,name:'sensor_read'};
  let answer=[{uri:c.uri,range},{targetUri:alt.uri,targetSelectionRange:range}];
  h.commands.executeCommand=async(command,uri,position)=>{
    assert.equal(command,'vscode.executeDefinitionProvider');assert.equal(uri,cpp.uri);
    assert.deepEqual([position.line,position.character],[1,9]);return answer;
  };
  await h.host.handle({op:'enter'});await h.host.handle(query);
  assert.equal(h.last().type,'projectDefinitions');assert.equal(h.last().files.length,2);
  await h.host.handle({op:'chooseDefinition',id:h.last().id,index:0});
  assert.equal(h.last().uri,c.uri.toString());
  await h.host.handle({op:'backDefinition'});
  assert.equal(h.last().uri,cpp.uri.toString());assert.equal(h.last().line,2);
  answer=[{uri:alt.uri,range}];await h.host.handle(query);
  assert.equal(h.last().uri,alt.uri.toString());
});

test('a C++ member definition request uses the method token at the selected call site',async t=>{
  const h=fixture(t), line='  input->process(); output->process();';
  const doc=h.add('/work/apps/current/src/main.cpp','void run(Stage *input, Stage *output) {\n'+line+'\n}');
  const target=h.add('/work/apps/current/src/output.cpp','int Output::process() { return 42; }');
  await h.host.handle({op:'enter'});
  const site=h.host.snapshot.graph.calls.find(row=>row.operation==='output->process');
  assert.equal(site.lookupName,'process');
  assert.equal(site.column,line.lastIndexOf('process'));
  const query={op:'definition',uri:doc.uri.toString(),version:doc.version,line:site.line,name:site.lookupName,column:site.column};
  const calls=[];
  h.commands.executeCommand=async(command,uri,position)=>{
    calls.push([command,uri,position.line,position.character]);
    return [{targetUri:target.uri,targetSelectionRange:{start:{line:0,character:12}}}];
  };
  await h.host.handle({...query,column:line.indexOf('output')});
  await h.host.handle({...query,name:'output'});
  assert.deepEqual(calls,[]);
  await h.host.handle(query);
  assert.deepEqual(calls,[['vscode.executeDefinitionProvider',doc.uri,1,line.lastIndexOf('process')]]);
  assert.equal(h.last().uri,target.uri.toString());
  await h.host.handle({op:'backDefinition'});
  assert.equal(h.last().uri,doc.uri.toString());
  assert.equal(h.last().line,site.line);
});

test('a delayed language-provider result cannot replace a newer source location',async t=>{
  for (const change of ['edited buffer','switched source','newer query']) {
    await t.test(change,async t=>{
      const h=fixture(t);
      const doc=h.add('/work/apps/current/src/main.c','void run() { slow(); fast(); }');
      const target=h.add('/work/apps/current/src/worker.c','void slow() {}');
      const range={start:{line:0,character:5}};
      await h.host.handle({op:'enter'});
      const query=name=>({op:'definition',uri:doc.uri.toString(),version:doc.version,line:1,name,column:doc.text.indexOf(name)});
      let complete;
      h.commands.executeCommand=()=>new Promise(resolve=>{complete=resolve;});
      const lookup=h.host.handle(query('slow'));
      assert.equal(typeof complete,'function');
      if(change==='edited buffer') {
        doc.version++;
        doc.text='\n'+doc.text;
        h.events.emit('change',{document:doc,contentChanges:[{}]});
      } else if(change==='switched source') {
        await h.host.reveal_document(target,1);
      } else {
        h.commands.executeCommand=async()=>[];
        await h.host.handle(query('fast'));
        assert.equal(h.last().name,'fast');
      }
      const before=h.last();
      complete([{uri:target.uri,range}]);await lookup;
      assert.equal(h.last(),before);
      await h.host.handle({op:'backDefinition'});
      assert.equal(h.last(),before);
    });
  }
});

test('document-symbol provider traversal includes late and deeply nested symbols with no repeated reference loop',async()=>{
  const {document_outline}=require('../extension/studioDocumentOutline');
  const uri=new Uri('/workspace/tree.json'),doc={uri,lineCount:300};
  const leaf=i=>({name:'field'+i,range:{start:{line:i,character:3}}});
  const root=leaf(220);let tail=root;
  for (let i=221;i<260;i++) {const child=leaf(i);tail.children=[child];tail=child;}
  tail.children=[root];
  const source=[...Array.from({length:220},(_,i)=>leaf(i)),root,root];
  const rows=await document_outline({commands:{executeCommand:async()=>source}},doc);
  assert.equal(rows.length,260);assert.deepEqual(rows.at(-1),{name:'field259',detail:'',line:260,column:3,depth:39});
});
