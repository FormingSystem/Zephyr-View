'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {index_object_file,link_project_objects}=require('../extension/source_object_index');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');

function fixture(sources) {
  const files=[],functions=[];
  for(const [path,text] of Object.entries(sources)) {
    const uri={path:'/'+path,toString:()=>'file:///'+path},graph=inspect_buffer(path,text,{unlimited:true}).graph;
    assert.ok(graph,'file grammar: '+path);
    graph.includes=direct_includes(text);
    const object_index=index_object_file(text,graph,path);
    const includes=[...text.matchAll(/#include "([^"]+)"/g)].map(m=>'file:///'+m[1]);
    files.push({uri,path,graph,links:new Set(includes),object_index});
    for (const row of graph.symbols.filter(s=>s.kind==='function'))
      functions.push({...row,uri:uri.toString(),id:functions.length+1});
  }
  return {items:link_project_objects(files,functions),functions};
}

test('link the written semaphore name across its definition, extern and participating functions',()=>{
  const {items,functions}=fixture({
    'signals.h':'extern struct k_sem ready;',
    'sender.c':'#include "signals.h"\nK_SEM_DEFINE(ready, 0, 1);\nvoid release(void) { k_sem_give(&ready); }',
    'receiver.c':'#include "signals.h"\nvoid wait(void) { k_sem_take(&ready, K_FOREVER); }',
    'other.c':'static struct k_sem ready;\nvoid private_wait(void) { k_sem_take(&ready, K_FOREVER); }'
  });
  assert.equal(items.length,2);
  const sem=items.find(o=>o.path==='sender.c');
  assert.equal(sem.kind,'k_sem');assert.equal(sem.column,13);assert.equal(sem.uncertain,0);
  assert.deepEqual(sem.uses.map(u=>[u.role,u.path,u.operation]),[
    ['definition','sender.c',undefined],['declaration','signals.h',undefined],
    ['api','sender.c','k_sem_give'],['api','receiver.c','k_sem_take']]);
  assert.deepEqual(sem.uses.filter(u=>u.owner).map(u=>functions.find(f=>f.id===u.owner).name),['release','wait']);
  for (const o of items) assert.ok(o.uses.every(u=>o===sem?u.path!=='other.c':u.path==='other.c'));
});

test('block, parameter, for-init, type-member and label scopes preserve object identity',()=>{
  const text=[
    'int value, other;', 'struct S { int value; };',
    'void shadow(int value) { value++; }',
    'void count(struct S *p) {',
    '  value = 0; { int value = 3; value++; } value++;',
    '  for (int value=0; value < 3; ++value) p->value=value;',
    '  value += other; notify(&value);',
    '  /* value = 9; */ puts("value"); goto value;',
    '  value: return;', '}'
  ].join('\n');
  const obj=fixture({'counter.c':text}).items.find(o=>o.name==='value');
  assert.deepEqual(obj.uses.map(u=>[u.line,u.role]),[[1,'definition'],[5,'write'],[5,'readwrite'],[7,'readwrite'],[7,'address']]);
  for(const u of obj.uses) assert.equal(text.split('\n')[u.line-1].slice(u.column,u.column+5),'value');
});

test('unrelated externs, competing linkage and conditional uses do not become definite transfer edges',()=>{
  const {items}=fixture({
    'one.c':'int value;\nvoid first(void){value++;}',
    'two.c':'int value;\nvoid second(void){value++;}',
    'header.h':'extern int value;',
    'other.c':'#include "header.h"\nvoid f(void){value++;}',
    'private.c':'static int value;\nvoid only(void){\n#if FEATURE\nvalue++;\n#endif\n}'
  });
  for(const item of items) assert.equal(item.uses.length,1);
  assert.ok(items.every(o=>o.uncertain));
});

test('members, typedefs, function prototypes, macro payloads and disabled code are not attributed as reads',()=>{
  const text=['typedef int alias;', 'int tick;', 'int proto(int tick);', '#define READ_TICK() (tick)',
    'static alias persistent;', 'int *pointer = &tick;', '#if 0','int disabled;', '#endif',
    'int sample(void){return tick;}'].join('\n');
  const {items}=fixture({'clock.c':text});
  assert.deepEqual(items.map(o=>o.name),['tick','persistent','pointer']);
  const tick=items[0];assert.ok(tick.uncertain);
  assert.deepEqual(tick.uses.map(u=>u.role),['definition','address','read']);
});

test('read, write, compound update, subobject, unevaluated and callable uses refer to the actual identifier',()=>{
  const text=['int value, data[4], *ptr;', 'void (*hook)(int);', 'static int *refs[] = { &value };',
    'void f(void){','  data[1] += value; ptr[2] = value; *ptr=1;', '  hook(sizeof(value));','}'].join('\n');
  const {items}=fixture({'array.c':text});
  const roles=name=>items.find(o=>o.name===name).uses.map(u=>u.role);
  assert.deepEqual(roles('value'),['definition','address','read','read','reference']);
  assert.deepEqual(roles('data'),['definition','readwrite']);
  assert.deepEqual(roles('ptr'),['definition','read','read']);
  assert.deepEqual(roles('hook'),['definition','read']);
});

test('a block extern does not escape its scope and a later include does not authorize an earlier access',()=>{
  const {items}=fixture({
    'header.h':'extern int edge;',
    'source.c':'int edge;',
    'uses.c':'void early(void){edge++;}\nvoid local(void){extern int edge; edge++;}\n#include "header.h"\nvoid f(void){edge++;}',
    'enums.c':'static int edge; void f(void) { {enum {edge=1}; log(edge);} log(edge); }'
  });
  const external=items.find(o=>o.path==='source.c');
  assert.deepEqual(external.uses.map(u=>[u.role,u.path,u.line]),[
    ['definition','source.c',1],['declaration','header.h',1],['declaration','uses.c',2],['readwrite','uses.c',2],['readwrite','uses.c',4]]);
  assert.deepEqual(items.find(o=>o.path==='enums.c').uses.map(u=>u.role),['definition','read']);
});

test('C++ members and lambda bindings do not impersonate a plain global',()=>{
  const text=['int count;', 'struct Counter { int count; void inc(){ count++; } };',
    'int use(void) {', '  auto op=[count=3](int x){return count+x;};', '  return count;', '}'].join('\n');
  const {items}=fixture({'plain.cpp':text});
  assert.deepEqual(items.map(i=>i.name),['count']);
  assert.deepEqual(items[0].uses.map(u=>u.line),[1,5]);
});

test('a local typedef introduces local objects within the declaring scope',()=>{
  const text=['int value;', 'void f(void){', '  typedef int Index;',
    '  { Index value; ++value; }', '  value=3;', '}'].join('\n');
  const {items}=fixture({'localtypes.c':text});
  assert.deepEqual(items[0].uses.map(u=>[u.line,u.role]),[[1,'definition'],[5,'write']]);
});
