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

test('a concrete member belongs to its root instance, including accesses via a rebound pointer',()=>{
  const source=['struct device {struct state {int count;} state;};',
    'static struct device left, right;',
    'void transfer(int choose, struct device *external) {',
    '  struct device *p = &left;',
    '  p->state.count = 2; right.state.count += 1;',
    '  p = &right;',
    '  consume(p->state.count, left.state.count);',
    '  if (choose) p = &left;',
    '  p->state.count++; external->state.count += 2;',
    '  { struct device left; left.state.count = 3; }',
    '}'].join('\n');
  const {items,functions}=fixture({'device.c':source});
  const concrete=name=>items.find(o=>o.name===name && o.owner===undefined);
  const occurrences=o=>o.uses.filter(u=>u.role!=='definition');
  const left=concrete('left.state.count'),right=concrete('right.state.count');
  assert.notEqual(left.key,right.key);
  assert.equal(left.type,'int');
  assert.deepEqual(left.memberPath,['state','count']);assert.equal(left.rootKey,concrete('left').key);
  assert.deepEqual(occurrences(left).map(u=>[u.line,u.role,u.expression]),[[5,'write','p->state.count'],[7,'read','left.state.count']]);
  assert.deepEqual(occurrences(right).map(u=>[u.line,u.role,u.expression]),[[5,'readwrite','right.state.count'],[7,'read','p->state.count']]);
  for (const u of [...occurrences(left),...occurrences(right)]) {
    assert.equal(u.spelling,'count');assert.equal(source.split('\n')[u.line-1].slice(u.column,u.endColumn),'count');
    assert.equal(u.owner,functions[0].id);
  }
  assert.equal(occurrences(left)[0].viaPointer,'p');assert.equal(left.debugExpression,'left.state.count');
  const shadow=items.find(o=>o.name===left.name && o.owner===functions[0].id);
  assert.notEqual(shadow.key,left.key);assert.equal(occurrences(shadow)[0].line,10);assert.equal(shadow.scope.endLine,10);
  for (const name of ['external','p']) {
    const pointer=items.find(o=>o.name===name);assert.equal(pointer.isPointer,true);
    assert.equal(pointer.uses.find(u=>u.line===9).targetUnknown,true);
  }
});

test('address aliases support scalar/kernel accesses and become unknown after escapes, alternative paths, macros or loops',()=>{
  const {items}=fixture({'locks.c':['int a,b; K_MUTEX_DEFINE(lock);',
    'void f(int flag) {',' int *p = &a;',' int *q = p;',' *q += 2; *p = 1;',
    ' {int *p=&b; *p=9;}',' if (flag) { p=&b; *p=3; } else *p=4;',
    ' *p=5;',' p=&a; escape(&p); *p=6;',' struct k_mutex *m = &lock; k_mutex_lock(m,0);',
    ' int *r=&b; while(flag) { *r=7; r=&a; }',' int *z=&b; CHANGE(z); *z=8;',
    '}'].join('\n')});
  const aliasUses=n=>items.find(o=>o.name===n).uses.filter(u=>u.viaPointer).map(u=>[u.line,u.role,u.spelling]);
  assert.deepEqual(aliasUses('a'),[[5,'readwrite','q'],[5,'write','p'],[7,'write','p']]);
  assert.deepEqual(aliasUses('b'),[[6,'write','p'],[7,'write','p']]);
  assert.deepEqual(aliasUses('lock'),[[10,'api','m']]);
});

test('the project model exposes a typed field and exact alias occurrences for the editor and debugger',()=>{
  const {build_project_flow}=require('../extension/studio_project_flow');
  const path='ui.c',uri={path:'/ui.c',toString(){return 'file://'+this.path;},with(fields){return {...this,...fields};}};
  const text=['struct view { int flags; int *active; }; static struct view view;',
    'void draw(int index) { struct view *p = &view;',
    ' p[0].flags = 1; p[index].flags = 2; p->flags += 3;',
    ' use(view.active); }'].join('\n');
  const graph=inspect_buffer(path,text,{unlimited:true}).graph,object_index=index_object_file(text,graph,path);
  const {trackedObjects,functions}=build_project_flow([{path,uri,graph,object_index}]);
  const get=name=>trackedObjects.find(o=>o.name===name);
  const flags=get('view.flags');
  assert.equal(flags.renameable,false);assert.equal(flags.type,'int');assert.equal(get('view.active').isPointer,true);
  assert.deepEqual(flags.uses.slice(1).map(u=>[u.role,u.column,u.endColumn,u.expression]),[
    ['write',6,11,'p[0].flags'],['readwrite',40,45,'p->flags']]);
  assert.ok(flags.uses.slice(1).every(u=>u.owner===functions[0].id));
  const base=get('view');assert.equal(base.uses.filter(u=>u.viaPointer==='p').length,2);
  const unresolved=get('p').uses.find(u=>u.targetUnknown===true);
  assert.equal(text.split('\n')[2][unresolved.column],'p');
});

test('an included typedef supplies member types and aliases do not outlive automatic storage',()=>{
  const {items}=fixture({'state.h':'typedef struct { int *cursor; } report_t;',
    'update.c':'#include "state.h"\nvoid f(void) { report_t a; use(a.cursor); int *p; { int temporary; p=&temporary; } *p=1; }'});
  const member=items.find(o=>o.name==='a.cursor'),temp=items.find(o=>o.name==='temporary');
  assert.ok(member?.isPointer);assert.equal(member.type,'int*');
  assert.ok(temp);assert.deepEqual(temp.uses.map(u=>u.role),['definition','address']);
  assert.ok(items.find(o=>o.name==='p').uses.at(-1).targetUnknown);
});

test('a C callback declared as a function parameter preserves the enclosing source index',()=>{
  const {items,functions}=fixture({'callbacks.c':'int status;\nvoid visit(void callback(int), int n){ callback(n); status=n; }'});
  assert.equal(functions[0].name,'visit');assert.deepEqual(items.find(o=>o.name==='status').uses.map(u=>u.role),['definition','write']);
});
