'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');

function analyze(text,name,path='sample.cpp') {
  const definition=inspect_buffer(path,text).graph.symbols.find(row=>row.kind==='function' && row.name===name);
  assert.ok(definition,'indexed '+name);
  return function_flow(text,definition);
}

test('range-for evaluates the range once, continues traversal, breaks and skips an empty range',()=>{
  const source=['int sum(int (&items)[3]) noexcept {','  int total = 0;',
    '  for (const int &v : items) {','    if (!v) continue;','    if (v < 0) break;',
    '    total += v;','  }','  return total;','}'].join('\n');
  const graph=analyze(source,'sum'),node=name=>graph.nodes.find(n=>n.name===name);
  const testNode=node('const int &v : items'),range=node('items'),ret=node('return total;');
  const edge=(from,to)=>graph.edges.find(e=>e.from===from.id && e.to===to.id);
  assert.ok(edge(range,testNode));assert.equal(edge(testNode,node('!v')).label,'yes');
  assert.equal(edge(testNode,ret).label,'no');assert.equal(edge(node('break;'),ret).role,'break');
  assert.equal(edge(node('continue;'),testNode).role,'continue');assert.equal(edge(node('total += v;'),testNode).role,'back');
  assert.deepEqual(graph.edges.filter(e=>e.to===range.id).map(e=>e.from),[node('int total = 0;').id]);
  assert.equal(graph.exitAnalysis.returnType,'value');
  assert.ok(graph.exitAnalysis.rows.every(r=>!r.issue));
});

test('C++20 init-statement, scoped names and structured bindings have independent execution spans',()=>{
  const text=['void f() noexcept(false) {',
    '  for (auto owner = ns::items(); auto [key,value] : owner.values()) {','    use(key);','  }',
    '  for (ns::Item const &item : ns::items().values()) use(item);','}'].join('\n');
  const graph=analyze(text,'f'),first=graph.nodes.find(n=>n.control==='for');
  const initial=graph.nodes.find(n=>n.name==='auto owner = ns::items()');
  const range=graph.nodes.find(n=>n.name==='owner.values()');
  assert.deepEqual(graph.edges.filter(e=>e.to===range.id).map(e=>e.from),[initial.id]);
  assert.equal(text.split('\n')[1].slice(first.column,first.endColumn),'auto [key,value]');
  assert.equal(text.split('\n')[range.line-1].slice(range.column,range.endColumn),'owner.values()');
  assert.equal(graph.nodes.filter(n=>n.control==='for').length,2);
  assert.equal(graph.nodes.find(n=>n.name==='use(key);').enclosingLoop,first.id);
  assert.ok(graph.exitAnalysis.rows.every(r=>!r.issue));
});

test('valid unmodelled exception handlers report their first exact source token; constructors have no inferred value',()=>{
  const source=['void guarded() noexcept {','    try { work(); } catch (...) { recover(); }','}'].join('\n');
  assert.deepEqual(analyze(source,'guarded'),{issue:'unsupported',limitation:{label:'try',line:2,column:4}});
  const ctor=analyze('Unit::Unit() noexcept : count{0} { setup(); }','Unit::Unit');
  assert.equal(ctor.exitAnalysis.returnType,'unknown');assert.ok(ctor.exitAnalysis.rows.every(r=>!r.issue));
  const alias=analyze('Status probe() noexcept { work(); }','probe');
  assert.equal(alias.exitAnalysis.returnType,'unknown');assert.ok(alias.exitAnalysis.rows.every(r=>!r.issue));
});

test('ordinary C for, including a conditional expression, retains its three control clauses',()=>{
  const graph=analyze('int f(int n) { for (int i = 0; n ? i < n : i < 5; ++i) run(i); return 0; }','f','sample.c');
  assert.deepEqual(graph.nodes.filter(n=>n.control==='for').map(n=>n.name),['n ? i < n : i < 5']);
  const update=graph.nodes.find(n=>n.name==='++i');
  assert.equal(graph.edges.find(e=>e.from===update.id).role,'back');
});
