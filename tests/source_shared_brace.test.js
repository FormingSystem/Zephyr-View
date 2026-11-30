'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');

function inspect(source) {
  const {graph}=inspect_buffer('src/main.c',source,{unlimited:true});
  const main=graph.symbols.find(s=>s.kind==='function' && s.name==='main');
  return {graph,main,flow:function_flow(source,main)};
}

const loops=['int main(void) {','#ifndef CONFIG_COVERAGE','  while (1) {','#else',
  '  for (int k = 0; k < 5; k++) {','#endif','    if (skip) continue;',
  '    if (stop) break;','#ifdef CONFIG_SENSOR_ASYNC_API','    print_accels_rtio(sensor);',
  '#else','    print_accels(sensor);','#endif','    k_msleep(1000);','  }',
  '  return 0;','}','void neighbor(void) { neighbor_call(); }'].join('\r\n');

// Source shapes from Zephyr samples/sensor/accel_polling and samples/drivers/mspi/mspi_flash.
test('alternative loop headers share physical call sites while retaining each increment, exit and build guard',()=>{
  const {graph,main,flow}=inspect(loops);
  assert.deepEqual([main.line,main.endLine],[1,17]);
  const node=name=>{
    const matches=flow.nodes.filter(n=>n.name===name);
    assert.equal(matches.length,1,name);return matches[0];
  };
  const edges=n=>flow.edges.filter(e=>e.from===n.id).map(e=>[e.to,e.label,e.role]);
  const decisions=flow.nodes.filter(n=>n.control==='preprocessor' && n.line===2);
  const [initial,back]=decisions;
  assert.equal(decisions.length,2);
  assert.deepEqual(decisions.map(n=>[n.name,n.column]),[['#ifndef CONFIG_COVERAGE',0],['#ifndef CONFIG_COVERAGE',0]]);
  assert.deepEqual(edges(initial),[[node('1').id,'yes',undefined],[node('int k = 0').id,'no',undefined]]);
  assert.deepEqual(edges(node('1')),[[node('skip').id,'yes',undefined]]);
  assert.deepEqual(edges(node('k < 5')),[[node('skip').id,'yes',undefined],[node('return 0;').id,'no',undefined]]);
  assert.deepEqual(edges(node('continue;')),[[back.id,'loop','continue']]);
  assert.deepEqual(edges(node('break;')),[[node('return 0;').id,'','break']]);
  assert.deepEqual(edges(node('k_msleep(1000);')),[[back.id,'loop','back']]);
  assert.deepEqual(edges(back),[[node('1').id,'yes',undefined],[node('k++').id,'no',undefined]]);
  assert.deepEqual(edges(node('k++')),[[node('k < 5').id,'loop','back']]);
  const sourceLines=loops.split('\r\n');
  for (const [name,line,variant] of [['print_accels_rtio',10,'true'],['print_accels',12,'false'],['k_msleep',14]]) {
    const sites=graph.calls.filter(s=>s.operation===name);
    assert.equal(sites.length,1);
    assert.deepEqual([sites[0].line,sites[0].column,sites[0].source.name],[line,4,'main']);
    const spelling=sourceLines[line-1].trim(),statement=node(spelling);
    assert.deepEqual([statement.line,statement.column,statement.endLine,statement.endColumn],[line,4,line,4+spelling.length]);
    const [runtime,config]=sites[0].guards;
    assert.equal(runtime.label,'#ifndef CONFIG_COVERAGE → while (1) / #else → for (int k = 0; k < 5; k++)');
    assert.equal(runtime.branch,'body');
    assert.deepEqual(config && [config.label,config.branch],variant && ['#ifdef CONFIG_SENSOR_ASYNC_API',variant]);
  }
  assert.equal(graph.calls.find(s=>s.operation==='neighbor_call').source.name,'neighbor');
  assert.equal(flow.nodes.some(n=>n.name.includes('neighbor')),false);
});

test('a known source configuration produces only its actual loop and reachability',()=>{
  const source=loops.replace('    if (stop) break;','');
  for (const [directive,kind,unreachable] of [['#undef CONFIG_COVERAGE','while',true],['#define CONFIG_COVERAGE 1','for',false]]) {
    const {flow}=inspect(directive+'\n'+source);
    assert.deepEqual(flow.nodes.filter(n=>['for','while'].includes(n.control)).map(n=>n.control),[kind]);
    assert.equal(flow.nodes.some(n=>n.name==='#ifndef CONFIG_COVERAGE'),false);
    assert.equal(!!flow.nodes.find(n=>n.name==='return 0;').unreachable,unreachable);
  }
});

test('a shared brace later in the file preserves both real definitions of a configuration-dependent callback',()=>{
  const declarations=['#if CONFIG_QDEC_TRIGGER','static void trigger_init(void) { register_trigger(); }',
    '#else','static void trigger_init(void) { }','#endif',''];
  const {graph}=inspect(declarations.join('\n')+loops);
  const versions=graph.symbols.filter(s=>s.name==='trigger_init');
  assert.deepEqual(versions.map(s=>[s.line,s.endLine,s.conditional]),[[2,2,true],[4,4,true]]);
  assert.notEqual(versions[0].id,versions[1].id);
  const use=graph.calls.find(s=>s.operation==='register_trigger');
  assert.equal(use.source.id,versions[0].id);
  assert.deepEqual(use.guards.map(g=>[g.label,g.branch]),[['#if CONFIG_QDEC_TRIGGER','true']]);
});

test('alignment alternatives initialize the same array once and retain exact shared source positions',()=>{
  const source=['int main(void) {','#if CONFIG_DCACHE',
    '  const uint8_t expected[]__aligned(CONFIG_DCACHE_LINE_SIZE) = {','#else',
    '  const uint8_t expected[] = {','#endif','    0x55, read_value()};',
    '  return verify(expected);','}','void neighbor(void) { next(); }'].join('\n');
  const {graph,flow}=inspect(source),find=name=>flow.nodes.find(n=>n.name===name);
  const armA=find('const uint8_t expected[]__aligned(CONFIG_DCACHE_LINE_SIZE) =');
  const armB=find('const uint8_t expected[] ='),shared=find('0x55, read_value()');
  assert.deepEqual([armA.line,armB.line,shared.line,shared.column,shared.endColumn],[3,5,7,4,22]);
  assert.deepEqual(flow.edges.filter(e=>e.from===find('#if CONFIG_DCACHE').id).map(e=>[e.label,e.to]),
    [['yes',armA.id],['no',armB.id]]);
  assert.deepEqual(flow.edges.filter(e=>e.to===shared.id).map(e=>e.from),[armA.id,armB.id]);
  assert.deepEqual(flow.edges.filter(e=>e.from===shared.id).map(e=>e.to),[find('return verify(expected);').id]);
  assert.deepEqual(graph.calls.map(s=>[s.source.name,s.operation,s.line,s.guards]),
    [['main','read_value',7,undefined],['main','verify',8,undefined],['neighbor','next',10,undefined]]);
});

test('unrelated selection and iteration headers do not masquerade as a shared loop',()=>{
  const {flow}=inspect(loops.replace('while (1)','if (enabled)'));
  assert.equal(flow?.nodes,undefined);
});
