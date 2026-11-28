'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {lexical_index,provider_index}=require('../extension/studioProgramIndex');
const {make_insertion}=require('../extension/studioProgramTypes');
const {studio_program_symbols}=require('../extension/studioProgramSymbols');
const {studio_project_files}=require('../extension/studioProjectFiles');

const kinds={File:0,Module:1,Namespace:2,Package:3,Class:4,Method:5,Field:7,Constructor:8,Enum:9,
  Interface:10,Function:11,Variable:12,Constant:13,Struct:22};
const symbol=(name,kind,line,character,children)=>({name,kind,selectionRange:{start:{line,character}},children});

test('offline C and C++ indexes preserve declaration scope and exact positions',()=>{
  const code=['#define FAKE(x) x','// int ignored;','typedef struct Pair { int field; } Pair;',
    'int first, second[2] = {1,2};','static int (*hook)(int);','enum Colour { RED, BLUE };',
    'struct Pair copy(struct Pair p){static int local; return p;}',
    'namespace test { using Alias = int; class Driver { int member; }; static int private_value; }',
    '#if 0','int disabled;','#endif','FAKE(oops);'].join('\n');
  const index=lexical_index(code);
  for (const [name,kind] of [['Pair','type'],['first','global'],['second','global'],['hook','static'],['Colour','type'],
    ['copy','function'],['Alias','type'],['Driver','type'],['private_value','static']]) {
    const row=index.rows.find(r=>r.name===name);
    assert.equal(row?.kind,kind,name);
    assert.equal(code.split('\n')[row.line-1].slice(row.column,row.column+name.length),name);
  }
  for (const name of ['ignored','field','member','local','disabled','oops']) assert.ok(!index.names.has(name),name);
  assert.ok(index.names.has('RED'));
  assert.equal(index.rows.find(r=>r.name==='Alias').detail,'test');
  assert.equal(index.rows.find(r=>r.name==='Driver').spelling,'class test::Driver');
  assert.equal(index.rows.find(r=>r.name==='Alias').spelling,'test::Alias');
  assert.deepEqual(index.rows.filter(r=>r.name==='Pair').map(r=>r.spelling),['struct Pair','Pair']);
});

test('language symbols do not treat class fields or function-local static variables as globals',()=>{
  const doc={uri:'file:///main.c',lineCount:8};
  const lexical=lexical_index('struct A { int x; };\nstatic int hidden;\nint global;\nint main(){static int local;}');
  const flat={name:'local',kind:kinds.Variable,containerName:'main',location:{uri:doc.uri,range:{start:{line:3,character:23}}}};
  const rows=provider_index({SymbolKind:kinds},doc,[
    symbol('A',kinds.Struct,0,7,[symbol('x',kinds.Variable,0,15)]),symbol('hidden',kinds.Variable,1,11),
    symbol('global',kinds.Variable,2,4),symbol('main',kinds.Function,3,4,[symbol('local',kinds.Variable,3,22)]),flat
  ],lexical);
  assert.deepEqual(rows.map(r=>[r.name,r.kind]),[['A','type'],['hidden','static'],['global','global'],['main','function']]);
  assert.equal(rows[0].spelling,'struct A');
});

const alias={kind:'alias',name:'Counter',target:'unsigned long'};
test('provider macros stay out of file variables while declarations using macros retain their storage class',()=>{
  const code=['#ifndef SENSOR_TELEMETRY_H','/* guard */ #define SENSOR_TELEMETRY_H',
    '#define ALIAS \\','    backing','#define DEFAULT 1','extern int state;',
    'static const int threshold = DEFAULT;','#undef ALIAS','int ALIAS;','#endif'].join('\r\n');
  const doc={uri:'file:///telemetry.h',lineCount:10};
  const result=provider_index({SymbolKind:kinds},doc,[
    symbol('SENSOR_TELEMETRY_H',kinds.Variable,1,20),symbol('ALIAS',kinds.Constant,2,8),
    symbol('backing',kinds.Variable,3,4),symbol('DEFAULT',kinds.Constant,4,8),
    symbol('state',kinds.Variable,5,11),symbol('threshold',kinds.Constant,6,17),symbol('ALIAS',kinds.Variable,8,4)
  ],lexical_index(code));
  assert.deepEqual(result.map(row=>[row.name,row.kind]),[['state','global'],['threshold','static'],['ALIAS','global']]);
});

test('new types retain surrounding CRLF source and stay inside complete include guards',()=>{
  const head=['/* #endif */','#pragma once','#if ! defined (APP_MODEL)','#define APP_MODEL','#if FOO','int present;','#endif',''];
  const source=head.join('\r\n')+'#endif /* APP_MODEL */\r\n';
  const generated=make_insertion(source,alias,false,new Set(),'\r\n');
  const after=source.slice(0,generated.offset)+generated.text+source.slice(generated.offset);
  assert.equal(generated.line,9);
  assert.match(after,/#if FOO\r\nint present;\r\n#endif\r\n\r\ntypedef unsigned long Counter;\r\n\r\n#endif/);
  assert.equal(after.replace(generated.text,''),source);
  assert.equal(make_insertion('#ifndef F\n#define F\n',alias,false,new Set(),'\n').status,'invalid');
});

test('type forms reject code injection, reserved names, duplicate members, macro and declaration conflicts',()=>{
  const attempt=(form,cpp=false)=>make_insertion('#define RED 1\n',form,cpp,new Set(['Present']),'\n');
  for (const form of [{...alias,name:'while'},{...alias,target:'int; int injected'},{...alias,target:'extern int'},
    {kind:'struct',name:'A',fields:[{name:'v',type:'void'}]},
    {kind:'struct',name:'A',fields:[{name:'v',type:'int'},{name:'v',type:'int'}]},
    {kind:'enum',name:'State',members:[{name:'OK',value:'1, INJECTED'}]}]) assert.equal(attempt(form).status,'invalid');
  assert.equal(attempt({...alias,name:'Present'}).status,'conflict');
  assert.equal(attempt({kind:'enum',name:'Mode',members:[{name:'RED'}]}).status,'conflict');
  assert.equal(attempt({kind:'enum',name:'Mode',members:[{name:'NEG',value:'-1'},{name:'HIGH',value:'0x10'}]}).status,'ok');
  assert.equal(attempt({...alias,target:'std::size_t'}).status,'invalid');
  assert.equal(attempt({...alias,target:'std::size_t'},true).status,'ok');
  assert.equal(attempt({kind:'struct',name:'Value',fields:[{name:'next',type:'const struct Value *'}]}).status,'ok');
});

function uri(path,authority='ssh-remote+dev') {
  return {scheme:'vscode-remote',authority,path,with:fields=>uri(fields.path,authority),
    toString(){return this.scheme+'://'+this.authority+path;}};
}
function document(path,content) {
  const doc={uri:uri(path),languageId:'cpp',version:1,isDirty:true,eol:1,
    getText(){return content;},get lineCount(){return content.split('\n').length;},
    positionAt(offset){const lines=content.slice(0,offset).split('\n');return {line:lines.length-1,character:lines.at(-1).length};},
    offsetAt(p){return content.split('\n').slice(0,p.line).reduce((n,l)=>n+l.length+1,0)+p.character;},
    lineAt(i){const text=content.split('\n')[i];return {text,range:{end:{line:i,character:text.length}}};},
    edit(offset,text){content=content.slice(0,offset)+text+content.slice(offset);this.version++;}};
  return doc;
}
function fixture() {
  const root=uri('/workspace/app'),doc=document(root.path+'/src/main.cpp','int original;\n');
  const messages=[],shows=[],edits=[];
  const api={SymbolKind:kinds,EndOfLine:{CRLF:2},FileType:{SymbolicLink:64},RelativePattern:class{},WorkspaceEdit:class{
    insert(uri,at,text){Object.assign(this,{uri,at,text});}},
    workspace:{isTrusted:true,fs:{stat:async()=>({type:1})},asRelativePath:u=>u.path,findFiles:async()=>[doc.uri,uri('/workspace/app-other/foreign.cpp')],
      openTextDocument:async()=>doc,applyEdit:async edit=>{edits.push(edit);doc.edit(doc.offsetAt(edit.at),edit.text);return true;}},
    commands:{executeCommand:async()=>[]},window:{showOpenDialog:async()=>undefined}};
  const catalog=new studio_project_files(api,()=>({project:root}));
  const service=new studio_program_symbols(api,{catalog,
    panel:{webview:{postMessage:m=>messages.push(m)}},show:(d,line)=>{shows.push([d,line]);}});
  let request=0;
  async function send(op,fields={}) {await service.handle({op,request:++request,...fields});return messages.at(-1);}
  return {api,doc,send,shows,edits,service};
}

test('select, browse cancellation, reveal and create use authenticated files and live unsaved buffers',async()=>{
  const {api,doc,send,shows,edits}=fixture();
  assert.equal((await send('openFile',{id:String(doc.uri)})).status,'unavailable');
  const {files}=await send('listFiles');assert.equal(files.length,1);
  const [file]=files;
  const index=await send('openFile',{id:file.id});
  assert.equal(index.source,'lexical');
  const selection={file:file.id,version:index.file.version};
  assert.equal((await send('reveal',{...selection,id:index.symbols[0].id})).line,1);
  assert.equal((await send('browse')).status,'cancelled');
  api.window.showOpenDialog=async()=>[uri('/workspace/other/la.cpp')];
  assert.equal((await send('browse')).status,'outside');
  assert.equal((await send('createType',{...selection,form:{...alias,name:'original'}})).status,'conflict');
  const created=await send('createType',{...selection,form:alias});
  assert.equal(created.status,'ok');assert.equal(created.file.version,2);
  assert.equal(created.symbols.find(s=>s.name==='Counter').kind,'type');
  assert.equal(doc.getText(),'int original;\n\ntypedef unsigned long Counter;\n');assert.equal(doc.isDirty,true);
  assert.deepEqual(shows.at(-1),[doc,3]);assert.equal(edits.length,1);
  assert.equal((await send('createType',{...selection,form:{...alias,name:'Duplicate'}})).status,'stale');
  assert.equal((await send('reveal',{...selection,id:index.symbols[0].id})).status,'stale');
  api.workspace.isTrusted=false;assert.equal((await send('createType',{file:file.id,version:2,form:alias})).status,'restricted');
  assert.equal(edits.length,1);
});

test('changing the document while its language provider is running cannot publish an obsolete index',async()=>{
  const {api,doc,send,shows}=fixture();
  const {files:[f]}=await send('listFiles');
  api.commands.executeCommand=async()=>{doc.edit(0,'// changed\n');return [symbol('old',kinds.Function,0,0)];};
  assert.equal((await send('openFile',{id:f.id})).status,'stale');
  assert.equal(shows.length,0);
});

test('the project picker edits shared sources outside the app and isolates other workspace folders',async()=>{
  const {api,service,send,shows}=fixture();
  const project=uri('/firmware'),app=uri('/firmware/apps/demo'),shared=document('/firmware/hal/driver.hpp','struct Driver {};');
  const nested=uri('/firmware/unrelated'),other=uri('/other');
  api.workspace.workspaceFolders=[project,nested,other].map(uri=>({uri}));
  const roots=[];
  api.RelativePattern=class {constructor(base){roots.push(base.path);}};
  const config=document('/firmware/boards/Kconfig.custom','config BOARD_TEST\n\tbool');
  api.workspace.findFiles=async()=>[shared.uri,uri(nested.path+'/test.h'),uri(other.path+'/other.cpp'),config.uri,
    uri('/firmware/.git/config'),uri('/firmware/image.elf')];
  service.host.catalog=new studio_project_files(api,()=>({project,application:app}));
  let indexing=0;
  api.commands.executeCommand=async()=>{indexing++;return [];};
  api.workspace.openTextDocument=async()=>shared;
  const {files}=await send('listFiles');
  assert.deepEqual(roots,[project.path]);
  assert.deepEqual(files.map(f=>f.path),[shared.uri.path]);
  assert.equal((await send('openSource',{id:files[0].id})).status,'ok');
  assert.deepEqual(shows.at(-1),[shared,undefined],'a plain file choice does not request a cursor jump');
  assert.equal(indexing,0);
  const projectFiles=(await send('listProjectFiles')).files;
  assert.deepEqual(projectFiles.map(f=>f.path),[config.uri.path,shared.uri.path]);
  api.workspace.openTextDocument=async uri=>String(uri)===String(config.uri)?config:shared;
  assert.equal((await send('openSource',{id:projectFiles[0].id})).status,'ok');
  assert.deepEqual(shows.at(-1),[config,undefined]);
  assert.equal((await send('openFile',{id:projectFiles[0].id})).status,'outside','types require a C/C++ file');
  api.window.showOpenDialog=async options=>{assert.equal(options.defaultUri,project);return [shared.uri];};
  assert.equal((await send('browseSource')).status,'ok');
  api.window.showOpenDialog=async()=>[uri(nested.path+'/test.h')];
  assert.equal((await send('browseSource')).status,'outside');
  api.window.showOpenDialog=async()=>[shared.uri];
  const file=(await send('browse')).file;
  api.workspace.applyEdit=async edit=>{shared.edit(shared.offsetAt(edit.at),edit.text);return true;};
  assert.equal((await send('createType',{file:file.id,version:file.version,form:alias})).status,'ok');
  api.workspace.fs.stat=async u=>({type:u.path==='/firmware/hal'?64:1});
  assert.equal((await send('browseSource')).status,'outside','linked directories cannot escape the project');
});

test('file paging searches the whole project once per session and refreshes changed paths',async()=>{
  const {api,send,service}=fixture();
  let found=Array.from({length:300},(_,i)=>uri('/workspace/app/src/chip/sensor_'+i+'.h'));
  found.push(uri('/workspace/app/really/long/tree/temperature.c'),uri('/workspace/app/sensors/temperature_monitor.c'));
  let scans=0;
  api.workspace.findFiles=async(_include,_exclude,maxResults)=>{scans++;return found.slice(0,maxResults??200);};
  const page=(query,offset=0,session=1)=>send('listProjectFiles',{session,query,offset});
  const first=await page('');
  assert.equal(first.total,302);assert.equal(first.files.length,32);
  assert.equal(service.files.size,32);
  const second=await page('',32);
  assert.equal(second.files.length,32);
  assert.equal(new Set(first.files.concat(second.files).map(row=>row.id)).size,64);
  assert.equal((await page('Temperature')).files[0].path,'/workspace/app/really/long/tree/temperature.c');
  assert.equal((await page('lgtre tmpr')).total,1);
  assert.equal((await page('src\\chip\\sensor_299.h')).total,1);
  assert.equal(scans,1);
  found=[uri('/workspace/app/new_board.c')];
  assert.deepEqual((await page('',0,2)).files.map(row=>row.path),['/workspace/app/new_board.c']);
  assert.equal((await page('temperature',0,2)).total,0);
  assert.equal(scans,2);
});
