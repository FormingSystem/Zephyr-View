'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');

function flow(lines) {
  const text=lines.join('\n'),fn=inspect_buffer('main.c',text).graph.symbols.find(s=>s.name==='main');
  const graph=function_flow(text,fn),reading=graph.nodes.toSorted((a,b)=>a.layoutOrder-b.layoutOrder);
  assert.deepEqual(reading.map(n=>n.layoutOrder),reading.map((_,i)=>i));
  assert.ok(reading.every(n=>Number.isInteger(n.layoutDepth) && n.layoutDepth>=0));
  assert.deepEqual([reading[0].kind,reading.at(-1).kind],['start','end']);
  const outgoing=node=>graph.edges.filter(e=>e.from===node.id).map(e=>[reading.find(n=>n.id===e.to).name,e.label,e.role]);
  return {graph,reading:reading.slice(1,-1),outgoing};
}

test('same-line dangling else, braces and else-if show their lexical owner and restore the baseline',()=>{
  const {reading,outgoing}=flow(['void main(void) {',
    'if(a) if(b) first(); else second(); else if(c) third(); else { if(d) fourth(); } last();','}']);
  assert.deepEqual(reading.map(n=>[n.name,n.layoutDepth,n.branchTag]),[
    ['a',0,undefined],['b',1,undefined],['first();',2,undefined],['second();',2,'else'],
    ['c',0,'else'],['third();',1,undefined],['d',1,'else'],['fourth();',2,undefined],['last();',0,undefined]]);
  assert.deepEqual(outgoing(reading[2]),[['last();','',undefined]]);
  assert.deepEqual(outgoing(reading[3]),[['last();','',undefined]]);
  assert.deepEqual(outgoing(reading[4]),[['third();','yes',undefined],['d','no',undefined]]);
  assert.ok(reading.every(n=>n.line===2));
});

test('for-update follows its own body, do-test follows the inner loop and switch labels mark only real cases',()=>{
  const {reading,outgoing}=flow(['void main(void) { for(int i=0; i<n; i++) {',
    'do { switch (v) { case 0: ; case 1: work(); break; default: continue; } } while(repeat);',
    '} switch (empty) { case 3: } done(); }']);
  assert.deepEqual(reading.map(n=>[n.name,n.layoutDepth]),[['int i=0',0],['i<n',0],['do',1],['v',2],
    ['work();',3],['break;',3],['continue;',3],['repeat',1],['i++',1],['empty',0],['done();',0]]);
  assert.deepEqual(reading.filter(n=>n.branchTag).map(n=>[n.name,n.branchTag]),[
    ['work();','case 0 / case 1'],['continue;','default']]);
  assert.deepEqual(outgoing(reading[8]),[['i<n','loop','back']]);
  assert.deepEqual(outgoing(reading[6]),[['repeat','','continue']]);
  assert.equal(reading[8].line,1);
});

test('goto and early exits keep skipped source in place and never acquire sequential presentation edges',()=>{
  const {reading,outgoing}=flow(['void main(void) {','if (a) return; else live();',
    'goto done; skipped();','done: target();','while(1);','return;','}']);
  assert.deepEqual(reading.map(n=>n.name),['a','return;','live();','goto done;','skipped();','done','target();','1','return;']);
  assert.deepEqual(reading.filter(n=>n.unreachable).map(n=>[n.name,n.line]),[['skipped();',3],['return;',6]]);
  assert.deepEqual(outgoing(reading[3]),[['done','','goto']]);
  assert.deepEqual(outgoing(reading[7]),[['1','yes','back']]);
  assert.deepEqual(reading.map(n=>n.layoutDepth),[0,1,1,0,0,0,0,0,0]);
});

test('conditional compilation places the shared loop and its second dispatch at their own reading stages',()=>{
  const {reading}=flow(['int main(void) {','#ifndef CONFIG_COVERAGE','while (1) {','#else',
    'for (int k=0; k<n; k++) {','#endif','#ifdef CONFIG_A','work();','#else','alternate();','#endif',
    '}','done();','}']);
  assert.deepEqual(reading.map(n=>[n.name,n.layoutDepth]),[['#ifndef CONFIG_COVERAGE',0],['1',1],
    ['int k=0',1],['k<n',1],['#ifdef CONFIG_A',1],['work();',2],['alternate();',2],
    ['#ifndef CONFIG_COVERAGE',0],['k++',1],['done();',0]]);
  assert.deepEqual(reading.filter(n=>n.branchTag).map(n=>[n.name,n.branchTag]),[
    ['int k=0','#else'],['alternate();','#else']]);
  const choices=reading.filter(n=>n.name==='#ifndef CONFIG_COVERAGE');
  assert.deepEqual(choices.map(n=>[n.line,n.column,n.layoutPhase]),[[2,0,undefined],[2,0,'recheck']]);
  assert.notEqual(choices[0].id,choices[1].id);
});
