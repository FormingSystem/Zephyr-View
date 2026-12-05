'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');
const {analyze_exits}=require('../extension/source_exit_analysis');

function check(source,context) {
  const definition=inspect_buffer('sample.cpp',source).graph.symbols.find(s=>s.kind==='function');
  assert.ok(definition,'sample function indexed');
  const graph=function_flow(source,definition,context);
  assert.ok(graph?.exitAnalysis,'function has a checked CFG');
  return {...graph.exitAnalysis,nodes:graph.nodes};
}

test('void exits retain distinct exact locations for each guard and for reaching the closing brace',()=>{
  const result=check([
    'static WATCH_UI_CODE void',
    'maintain_display(int now) {',
    '  if (!now) return /* no panel */;',
    '  if (busy) return;',
    '  update();',
    '}'
  ].join('\n'));
  assert.equal(result.returnType,'void');
  assert.deepEqual(result.rows.map(({kind,state,step})=>[kind,state,result.nodes[step].line,result.nodes[step].column]),[
    ['entry','reachable',2,0],['returnVoid','reachable',3,12],['returnVoid','reachable',4,12],['fallthrough','reachable',6,0]
  ]);
  assert.equal(result.rows.some(r=>r.issue),false);
});

test('diagnostics separate missing values, possible fallthrough, known nonvoid literals and unknown expression types',()=>{
  const result=check('int *pick(int kind) { if (kind < 0) return; if (kind) return lookup(kind); }');
  assert.equal(result.returnType,'value');
  assert.deepEqual(result.rows.filter(r=>r.issue).map(r=>r.issue),['missingReturnValue','missingReturn']);
  const fall=result.rows.find(r=>r.kind==='fallthrough');
  assert.equal(result.nodes[fall.from].name,'kind');assert.equal(fall.label,'no');
  assert.ok(check('void read(int n) { if (n) return 7; return service(); }').rows.filter(r=>r.issue).length===1);
  assert.equal(check('void read() { return 7; }').rows.find(r=>r.kind==='returnValue').issue,'valueInVoid');
  for (const source of ['int main() {}','Result fetch() { return; }','Unit::Unit() : value{0} {}']) {
    assert.equal(check(source).rows.some(r=>r.issue),false,source);
  }
  const thrown=check('int read() { throw failure(); }');
  assert.deepEqual(thrown.rows.map(r=>r.kind),['entry','throw']);
});

test('reachable, excluded, unreachable and unresolved exits are distinguished with and without build evidence',()=>{
  const text=['int read(int x) {','#if FEATURE','return;','#else','return 8;','#endif','}',''].join('\n');
  const result=context=>check(text,context).rows.filter(r=>r.kind.startsWith('return')).map(r=>[r.kind,r.state,r.issue]);
  assert.deepEqual(result({macros:new Map([['FEATURE','1']])}),[
    ['returnVoid','reachable','missingReturnValue'],['returnValue','inactive',undefined]
  ]);
  assert.deepEqual(result({macros:new Map(),compilerArms:new Map([[2,false],[4,true]])}),[
    ['returnVoid','inactive',undefined],['returnValue','reachable',undefined]
  ]);
  for (const context of [undefined,{macros:new Map()}])
    assert.deepEqual(result(context),[['returnVoid','conditional',undefined],['returnValue','conditional',undefined]]);
  const outer=check('#ifdef OPTION\nint read() { return; }\n#endif',{macros:new Map([['OPTION',null]])});
  assert.ok(outer.rows.every(r=>r.state==='inactive' && !r.issue));
  const dead=check('int read() { if (false) return; return 1; more(); }');
  assert.deepEqual(dead.rows.filter(r=>r.kind==='unreachable').map(r=>dead.nodes[r.step].name),['more();']);
  assert.equal(dead.rows.find(r=>r.kind==='returnVoid').state,'unreachable');
  assert.ok(dead.rows.every(r=>!r.issue));
});

test('loops with no possible CFG exit differ from cycles with a break, return or goto escape',()=>{
  for (const source of ['int f() { for (;;) { run(); } }','int f() { start: run(); goto start; }']) {
    const result=check(source);
    assert.deepEqual(result.rows.map(r=>r.kind),['entry','cycle']);
    assert.equal(result.rows[1].closed,true);
  }
  const result=check('int f(int n) { while (true) { if (n < 0) return 1; if (n > 0) break; } return 2; }');
  assert.equal(result.rows.find(r=>r.kind==='cycle').closed,false);
  assert.equal(result.rows.filter(r=>r.kind==='returnValue' && r.state==='reachable').length,2);
  assert.ok(check('int f() { do {run();} while(false); return 2; }').rows.every(r=>r.kind!=='cycle'));
});

test('large straight-line and cyclic flow use iterative traversal',()=>{
  const nodes=Array.from({length:12000},(_,id)=>({id,name:'step',line:id+1,column:0,kind:'statement'}));
  const edges=nodes.slice(1).map(({id})=>({from:id-1,to:id,label:''}));
  edges.push({from:nodes.length-1,to:2,label:'loop'});
  const {rows}=analyze_exits({entry:0,nodes,edges},'void','work');
  assert.deepEqual(rows,[{kind:'entry',step:0,state:'reachable'},{kind:'cycle',step:2,closed:true,state:'reachable'}]);
});
