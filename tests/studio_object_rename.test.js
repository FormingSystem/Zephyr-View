'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {studio_object_rename}=require('../extension/studio_object_rename');
const {index_object_file,link_project_objects}=require('../extension/source_object_index');
const {inspect_buffer}=require('../extension/liveSourceGraph');
class Range {
  constructor(l,c,end,e) {this.start={line:l,character:c};this.end={line:end,character:e};}
}
class Edits {
  constructor() {this.changes=new Map();}
  replace(uri,range,newText) {
    if (!this.changes.has(uri)) this.changes.set(uri,[]);
    this.changes.get(uri).push({range,newText});
  }
  entries() {return [...this.changes];}
}
function fixture(sources,select) {
  const docs=new Map(),files=[],writes=[],workspace={isTrusted:true},commands={executeCommand:async()=>undefined};
  for (const [path,text] of Object.entries(sources)) {
    const uri={path:'/'+path,toString:()=>'file:///'+path},graph=inspect_buffer(path,text,{unlimited:true}).graph;
    files.push({uri,path,graph,object_index:index_object_file(text,graph,path),
      links:new Set([...text.matchAll(/#include "([^"]+)"/g)].map(m=>'file:///'+m[1])),
      digest:createHash('sha256').update(text).digest('hex')});
    const doc={uri,version:1,text,lineCount:text.split('\n').length,getText(){return this.text;},lineAt(i){return {text:this.text.split('\n')[i]};}};
    docs.set(uri.toString(),doc);
  }
  workspace.textDocuments=[...docs.values()];workspace.openTextDocument=async u=>docs.get(u.toString());
  workspace.applyEdit=async e=>{
    writes.push(e);
    for (const [uri,edits] of e.entries()) {
      const doc=docs.get(uri.toString()),lines=doc.text.split('\n');
      for (const {range:{start,end},newText} of edits.sort((a,b)=>b.range.start.character-a.range.start.character)) {
        const l=lines[start.line];lines[start.line]=l.slice(0,start.character)+newText+l.slice(end.character);
      }
      doc.text=lines.join('\n');doc.version++;
    }
    return true;
  };
  const ctx={files,items:link_project_objects(files,[]),revision:7,complete:true},item=ctx.items.find(select);
  assert.ok(item);const settings={revision:7,key:item.key};
  const controller=new studio_object_rename({Range,WorkspaceEdit:Edits,commands,workspace},{context:()=>ctx,authorized:async()=>true});
  const preview=name=>controller.preview({...settings,name}),apply=ticket=>controller.apply({...settings,ticket});
  const provider=name=>{
    const changes=new Edits();
    for (const r of item.uses) changes.replace(docs.get(r.uri).uri,new Range(r.line-1,r.column,r.line-1,r.column+item.name.length),name);
    return changes;
  };
  return {ctx,item,preview,apply,commands,docs,writes,workspace,provider,controller};
}

test('rename a global and its extern together while preserving locals, members, strings and file statics',async()=>{
  const f=fixture({'a.c':'int count;\nvoid f(int count) { count++; }\nstruct S { int count; };\nvoid g(struct S *s){ count += s->count; {int count=2;count++;} puts("count"); } // count',
    'shared.h':'extern int count;', 'b.c':'#include "shared.h"\nint read(void){return count;}',
    'other.c':'static int count;\nint other(void){return count;}'},o=>o.path==='a.c');
  const p=await f.preview('event_count');assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.mode,'index');
  assert.equal(p.count,4);assert.deepEqual(p.files.map(o=>o.path),['a.c','shared.h','b.c']);
  assert.equal(f.writes.length,0);assert.equal((await f.apply(p.ticket)).ok,true);assert.equal(f.writes.length,1);
  const a=f.docs.get('file:///a.c').text;
  assert.match(a,/int event_count;/);assert.match(a,/int count\) \{ count\+\+/);assert.match(a,/event_count \+= s->count;/);
  assert.match(a,/int count=2;count\+\+/);assert.match(a,/puts\("count"\); \} \/\/ count/);
  assert.match(f.docs.get('file:///other.c').text,/return count;/);assert.match(f.docs.get('file:///b.c').text,/return event_count;/);
  assert.equal((await f.apply(p.ticket)).ok,false);
});

test('native provider must describe the entire indexed identity and nothing else',async()=>{
  const f=fixture({'s.c':'K_SEM_DEFINE(ready,0,1);\nvoid f(void){k_sem_give(&ready);}',
    'o.c':'static int ready;'},o=>o.path==='s.c');
  f.commands.executeCommand=async(cmd,uri,pos,name)=>{
    assert.equal(cmd,'vscode.executeDocumentRenameProvider');assert.equal(pos.character,13);
    const edit=f.provider(name);edit.replace(f.docs.get('file:///o.c').uri,new Range(0,11,0,16),name);return edit;
  };
  assert.equal((await f.preview('sensor_ready')).code,'provider');
  f.commands.executeCommand=async(_cmd,uri,pos,name)=>{const e=new Edits();e.replace(uri,new Range(0,pos.character,0,pos.character+5),name);return e;};
  assert.equal((await f.preview('sensor_ready')).code,'provider');
  f.commands.executeCommand=async(_cmd,_uri,_pos,name)=>f.provider(name);
  const p=await f.preview('sensor_ready');assert.equal(p.mode,'provider');
  assert.equal((await f.apply(p.ticket)).ok,true);assert.equal(f.writes.length,1);
  assert.match(f.docs.get('file:///s.c').text,/K_SEM_DEFINE\(sensor_ready,0,1\)/);
});

test('renaming an object reached through a pointer leaves the alias spelling intact',async()=>{
  const source='static int count;\nvoid run(void) { int *alias=&count; *alias += 1; }';
  const f=fixture({'counter.c':source},o=>o.name==='count');
  assert.ok(f.item.uses.some(u=>u.spelling==='alias' && u.role==='readwrite'));
  const preview=await f.preview('ticks');assert.ok(preview.ok,preview.message);
  assert.equal(preview.count,2);assert.equal((await f.apply(preview.ticket)).ok,true);
  assert.equal(f.docs.get('file:///counter.c').text,'static int ticks;\nvoid run(void) { int *alias=&ticks; *alias += 1; }');
});

test('a changed buffer, invalid identifier, captured name, incomplete scan, and stale ticket leave every file untouched',async()=>{
  const f=fixture({'main.c':'int total;\nvoid update(int next){total=next;}'},o=>o.name==='total');
  assert.equal((await f.preview('next')).code,'collision');assert.equal((await f.preview('for')).code,'invalid');
  const p=await f.preview('packets');assert.ok(p.ok);const doc=f.docs.get('file:///main.c');
  doc.version++;assert.equal((await f.apply(p.ticket)).code,'stale');
  const q=await f.preview('packets');assert.ok(q.ok);f.ctx.revision++;
  assert.equal((await f.apply(q.ticket)).code,'stale');f.ctx.revision--;f.ctx.complete=false;
  assert.equal((await f.preview('packets')).code,'incomplete');assert.equal(f.writes.length,0);
});

test('reject inactive, generated or unknown name occurrences before a lexical edit',async()=>{
  for (const source of ['int total;\n#define FEATURE 0\n#if FEATURE\nint t=total;\n#endif','int total;\n#define JOIN(a,b) a ## b\nint f(void){return JOIN(tot,al);}']) {
    const f=fixture({'main.c':source},o=>o.name==='total');
    assert.equal((await f.preview('new_total')).ok,false);assert.equal(f.writes.length,0);
  }
});

test('scan alternate configurations again before apply and guard build-time macro collisions',async()=>{
  const f=fixture({'main.c':'int ready;\nint get(void) {return ready;}'},o=>o.name==='ready');
  f.ctx.defines=new Set(['CONFIG_READY']);assert.equal((await f.preview('CONFIG_READY')).code,'collision');
  const extra={path:'/unused.c',toString:()=>'file:///unused.c'};
  f.controller.unindexed=async()=>[extra];f.workspace.fs={readFile:async()=>Buffer.from('// ready in human text\nint Ready;')};
  const preview=await f.preview('board_ready');assert.ok(preview.ok,JSON.stringify(preview));
  f.workspace.fs.readFile=async()=>Buffer.from('extern int ready;');
  assert.equal((await f.apply(preview.ticket)).code,'unindexed');assert.equal(f.writes.length,0);
});

test('no partial semantic rename when a different configuration may refer to the same symbol',async()=>{
  const f=fixture({'s.c':'int counter;\n#define FEATURE 0\n#if FEATURE\nint f(void){return counter;}\n#endif'},o=>o.name==='counter');
  f.commands.executeCommand=async(_cmd,_uri,_pos,name)=>f.provider(name);
  assert.equal((await f.preview('running_total')).code,'ambiguous');
  assert.equal(f.writes.length,0);
});

test('literal dead code is preserved when it spells the old or new identifier',async()=>{
  const source=['int total;','#if (0)','int counter = total;','#if 1','int other=total;','#endif',
    '#else','int read(void) {return total;}','#endif'].join('\n');
  for (const native of [false,true]) {
    const f=fixture({'live.c':source},o=>o.name==='total');
    if (native) f.commands.executeCommand=async(_cmd,_uri,_pos,name)=>f.provider(name);
    const p=await f.preview('counter');assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.count,2);
    assert.equal((await f.apply(p.ticket)).ok,true);
    assert.equal(f.docs.get('file:///live.c').text,source.replace('int total;','int counter;').replace('return total;','return counter;'));
  }
});

test('renaming around for shadows, tag members and labels edits only distinct live uses',async()=>{
  const source=['int total;', 'struct S { int total; };', 'void f(struct S *s) {',
    ' for(int total=0;total<2;total++) s->total = total;', ' total++; goto total;', ' total: return;', '}'].join('\n');
  const f=fixture({'timer.c':source},o=>o.name==='total'),preview=await f.preview('tick_count');
  assert.equal(preview.ok,true,JSON.stringify(preview));assert.equal(preview.count,2);
  assert.ok((await f.apply(preview.ticket)).ok);
  assert.equal(f.docs.get('file:///timer.c').text,source.replace('int total;','int tick_count;').replace(' total++; goto',' tick_count++; goto'));
});

test('token generation in a different indexed header cannot hide a required use',async()=>{
  const f=fixture({'counter.c':'int counter;', 'gen.h':'#define JOIN(a,b) a ## b', 'use.c':'int f(void){return JOIN(coun,ter);}'},o=>o.name==='counter');
  assert.equal((await f.preview('ticks')).code,'ambiguous');
});

test('a new identifier may already denote an unrelated file static, field, or parameter',async()=>{
  const main=['int counter;', 'struct Report { int samples; };',
    'int pass(int samples) {return samples;}', 'int read(struct Report *r){return counter + r->samples;}',
    'int next(void){counter++; {int samples=0;samples++;} return counter;}'].join('\n');
  const worker='static int samples;\nint worker(void){return samples;}';
  for (const native of [true,false]) {
    const f=fixture({'app.c':main,'worker.c':worker},o=>o.name==='counter');
    if (native) f.commands.executeCommand=async(_cmd,_uri,_pos,name)=>f.provider(name);
    const p=await f.preview('samples');assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.count,4);
    assert.equal((await f.apply(p.ticket)).ok,true);
    assert.equal(f.docs.get('file:///app.c').text,main.replaceAll('counter','samples'));
    assert.equal(f.docs.get('file:///worker.c').text,worker);
  }
});

test('file statics sharing an external declaration, genuine captures, externs and macros still conflict',async()=>{
  const sources=[
    {'main.c':'int counter;\nint f(int samples){return counter + samples;}'},
    {'main.c':'int counter;\nint f(void){{int samples=0;counter++;}return counter;}'},
    {'main.c':'int counter;\nint f(void){return counter;}','other.c':'int samples;'},
    {'main.c':'int counter;\nint f(void){return counter;}','other.c':'extern int samples;'},
    {'main.c':'int counter;\nint f(void){return counter;}','empty.h':'#define samples 1'},
    {'main.c':'int counter;','shared.h':'extern int counter;', 'other.c':'#include "shared.h"\nstatic int samples;'},
    {'main.c':'int counter;\n#include "included.c"','included.c':'static int samples;'},
    {'main.c':'int counter;\n#define MODULE "worker.c"\n#include MODULE','worker.c':'static int samples;'},
    {'main.c':'int counter;\nvoid run(int samples){\n#include "body.h"\n}','body.h':'extern int counter;'}
  ];
  for (const files of sources) {
    const f=fixture(files,o=>o.name==='counter');
    f.commands.executeCommand=async(_cmd,_uri,_pos,name)=>f.provider(name);
    assert.equal((await f.preview('samples')).code,'collision',JSON.stringify(files));assert.equal(f.writes.length,0);
  }
});
