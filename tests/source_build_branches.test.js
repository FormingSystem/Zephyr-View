'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');
const {build_condition}=require('../extension/source_build_expression');

function setup(lines) {
  const text=lines.join('\n'),definition=inspect_buffer('sample.c',text).graph.symbols.find(n=>n.name==='run');
  assert.ok(definition);
  return (entries=[],options={})=>{
    const graph=function_flow(text,definition,{macros:new Map(entries),...options});
    const at=line=>graph.nodes.find(n=>n.line===line);
    const edge=(from,to)=>graph.edges.find(e=>e.from===at(from).id && e.to===at(to).id);
    return {graph,at,edge};
  };
}

test('Kconfig omission and defined-zero select different branches and preserve the join',()=>{
  const build=setup(['void run(void) {','#if defined(CONFIG_HI3322_TRNG)',' use_trng();','#else',' use_default();','#endif',' next();','}']);
  for (const [entries,yes,no,result] of [[[],'inactive','active','false'],[[['CONFIG_HI3322_TRNG','0']],'active','inactive','true']]) {
    const {at,edge,graph}=build(entries,{completeConfig:true});
    assert.equal(at(2).conditionState,result);
    assert.equal(at(3).compileState,yes);assert.equal(at(5).compileState,no);
    assert.equal(edge(2,3).compileState,yes);assert.equal(edge(2,5).compileState,no);
    assert.equal(edge(3,7).compileState,yes);assert.equal(edge(5,7).compileState,no);
    assert.equal(at(7).compileState,undefined);
    assert.equal(at(3).unreachable,undefined);
    assert.equal(graph.nodes.filter(n=>n.line===7).length,1);
  }
  const {at}=build();
  assert.equal(at(2).conditionState,'unknown');assert.equal(at(3).compileState,'unknown');
});

test('local definitions, nested parents and mutually exclusive elifs use directive order',()=>{
  const build=setup(['#define LEVEL (BASE + 1)','void run(void) {','#if LEVEL == 4',' a();','#elif LEVEL == 3',
    '#ifndef OVERRIDE',' b();','#else',' c();','#endif','#else',' d();','#endif','#undef LEVEL',
    '#ifdef LEVEL',' impossible();','#endif',' if (0) runtime_only();','}']);
  let {at,edge}=build([['BASE','2'],['OVERRIDE',null]]);
  assert.equal(at(2).compileState,undefined);
  assert.equal(at(4).compileState,'inactive');assert.equal(at(5).compileState,'active');
  assert.equal(at(7).compileState,'active');assert.equal(at(9).compileState,'inactive');
  assert.equal(at(12).compileState,'inactive');assert.equal(at(16).compileState,'inactive');
  assert.equal(edge(15,18).compileState,'active');assert.equal(at(18).compileState,undefined);
  ({at}=build([['BASE','3'],['OVERRIDE',null]]));
  assert.equal(at(4).compileState,'active');assert.equal(at(5).compileState,'inactive');
  assert.equal(at(5).conditionState,'unknown');assert.equal(at(7).compileState,'inactive');
});

test('compiler observations resolve actual includes while retaining an unresolved runtime condition',()=>{
  const build=setup(['#include "board.h"','void run(void) {','#if BOARD_HAS(RNG)',' if (ready()) start();',
    '#elif BOARD_HAS(RTC)',' alternate();','#else',' fallback();','#endif',' done();','}']);
  const {at,edge}=build([],{compilerArms:new Map([[3,false],[5,true],[7,false]])});
  assert.equal(at(3).conditionState,'false');assert.equal(at(4).compileState,'inactive');
  assert.equal(at(4).conditionState,undefined);assert.equal(at(5).conditionState,'true');
  assert.equal(at(6).compileState,'active');assert.equal(at(8).compileState,'inactive');
  assert.equal(edge(6,10).compileState,'active');
});

test('a conditional else prefix in render_watch keeps shared code outside both build arms',()=>{
  const build=setup(['void run(void) {',' int input_rc;','#ifdef WATCH_MOVIE_SCANOUT_THREAD',
    ' if (has_movie()) input_rc = wait_movie();',' else','#endif','    input_rc = wait_input();',' consume(input_rc);','}']);
  for (const value of ['1',null,undefined]) {
    const {graph,at,edge}=build([['WATCH_MOVIE_SCANOUT_THREAD',value]]);
    const test=at(4),movie=graph.nodes.find(n=>n.name==='input_rc = wait_movie();'),shared=at(7);
    assert.equal(test.sharedElse,true);
    assert.equal(test.compileState,value===undefined?'unknown':value===null?'inactive':'active');
    assert.equal(movie.compileState,test.compileState);
    assert.equal(edge(3,7).label,'no');assert.equal(edge(3,7).compileState,value===undefined?'unknown':value===null?'active':'inactive');
    assert.equal(edge(4,7).label,'no');assert.equal(shared.compileState,undefined);
    assert.ok(graph.edges.some(e=>e.from===movie.id && e.to===at(8).id));
    assert.ok(!graph.edges.some(e=>e.from===movie.id && e.to===shared.id));
  }
});

test('unsupported source-spanning choices are projected only with evidence and keep real columns',()=>{
  const build=setup(['int run(int n) {',' switch(n) {','#ifdef EXTRA',' case 4: return 4;','#endif',' default: break;',' }',
    '#ifdef OTHER',' side();','#endif','   return n;','}']);
  assert.equal(build().graph.issue,'conditional');
  const {graph,at}=build([['EXTRA','1']]);
  assert.deepEqual(graph.projectedConditions,[{line:3,label:'#ifdef EXTRA'}]);
  assert.equal(at(4).name,'return 4;');assert.equal(at(9).compileState,'unknown');assert.equal(at(11).column,3);
  assert.equal(build([['EXTRA',null]]).graph.nodes.some(n=>n.line===4),false);
});

test('integer preprocessor evaluation expands replacement tokens before applying C precedence',()=>{
  const macros=new Map([['PART','1+2'],['ZERO','0'],['NO',null],['F',true],['CYCLE','CYCLE'],['EMPTY','']]);
  const result=s=>build_condition(s,key=>macros.get(key));
  for (const term of ['4*PART == 6','(7 >> 1) == 3','0xffU == 0377','~0ULL == -1',
    'defined ZERO && !ZERO','!defined(NO)','(0 || 1) && (3 & 1)','0x14 % 3 == 2','F(foo(1)) || 1']) {
    assert.equal(result(term),true,term);
  }
  for (const term of ['4*PART == 12','(-1 < 1u)','defined(NO)','UNKNOWN && 0']) assert.equal(result(term),false,term);
  for (const term of ['UNKNOWN','F(1)','CYCLE','EMPTY','1/0','(2 + )','1 << 1000','9223372036854775807 + 1']) {
    assert.equal(result(term),undefined,term);
  }
});
