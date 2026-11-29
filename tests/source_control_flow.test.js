'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');
const {studio_project_flow,build_project_flow}=require('../extension/studio_project_flow');
require('../extension/media/threadStudio/project_panorama_layout');

function indexed(source,name,path='test.c') {
  const symbol=inspect_buffer(path,source).graph.symbols.find(row=>row.kind==='function' && row.name===name);
  assert.ok(symbol,'indexed function '+name);return function_flow(source,symbol);
}

function relations(graph) {
  return graph.edges.map(({from,to,label})=>[graph.nodes[from].name,graph.nodes[to].name,label]);
}
function has_edge(edges,from,to,label) {
  assert.ok(edges.some(([a,b,c])=>a===from && b===to && (label===undefined || c===label)),from+' → '+to+' '+(label || ''));
}

test('function CFG distinguishes each conditional branch, fallthrough, goto and return',()=>{
  const source=[
    'int decide(int x) {',
    '  switch (x) {',
    '  case 1: case 2: handle();',
    '  case 3: check(); break;',
    '  default: goto cleanup;',
    '  }',
    '  if (x < 3) return 0;',
    'cleanup:',
    '  done(); return 1;',
    '}'
  ].join('\n');
  const graph=indexed(source,'decide'),edges=relations(graph);
  has_edge(edges,'x','handle();','1');has_edge(edges,'x','handle();','2');has_edge(edges,'x','check();','3');
  has_edge(edges,'handle();','check();');has_edge(edges,'check();','break;');has_edge(edges,'break;','x < 3');
  has_edge(edges,'x','goto cleanup;','default');has_edge(edges,'goto cleanup;','cleanup');
  has_edge(edges,'x < 3','return 0;','yes');has_edge(edges,'x < 3','cleanup','no');
  assert.deepEqual(edges.filter(([from])=>from==='return 0;' || from==='return 1;'),[['return 0;','','return'],['return 1;','','return']]);
  assert.deepEqual(graph.nodes.filter(n=>n.name==='done();').map(n=>[n.line,n.column]),[[9,2]]);
});

test('for, while and do loops bind continue and break to the nearest enclosing construct',()=>{
  const source=[
    'void pump(void) {',
    '  for (int i=0; i<n; ++i) {',
    '    while (ready()) {',
    '      if (busy()) continue;',
    '      break;',
    '    }',
    '    take();',
    '  }',
    '  do { if (again()) continue; work(); } while (pending());',
    '}'
  ].join('\n');
  const graph=indexed(source,'pump'),edges=relations(graph);
  has_edge(edges,'int i=0','i<n');has_edge(edges,'i<n','ready()','yes');
  has_edge(edges,'continue;','ready()','loop');has_edge(edges,'break;','take();');has_edge(edges,'take();','++i');
  has_edge(edges,'++i','i<n','loop');has_edge(edges,'i<n','do','no');
  has_edge(edges,'continue;','pending()');has_edge(edges,'work();','pending()');
  has_edge(edges,'pending()','do','yes');has_edge(edges,'pending()','','no');
});

test('flow identifies constructors and direct ISRs using the index body span',()=>{
  const graph=indexed('Unit::Unit() : value{1} { ready(); } void other() { fail(); }','Unit::Unit','unit.cpp');
  assert.deepEqual(graph.nodes.map(n=>n.name),['Unit::Unit','','ready();']);
  const isr=indexed('ISR_DIRECT_DECLARE(uart_irq) { k_sem_give(&rx); return 1; }','uart_irq');
  assert.deepEqual(isr.nodes.map(n=>n.name),['uart_irq','','k_sem_give(&rx);','return 1;']);
});

test('executable intervals distinguish calls in a guard, its body and adjacent statements',()=>{
  const lines=['void f(void) {','\tif (ready() &&','\t    check()) use(a(), b()); done();',
    '\tfor (init(); more(); next()) take();',
    '\tint n = sizeof unused() + sizeof(typeof(hidden())) + count();','}'];
  const graph=indexed(lines.join('\r\n'),'f');
  const text=({line,column,endLine,endColumn})=>lines.slice(line-1,endLine)
    .map((s,i)=>s.slice(i===0?column:0,line+i===endLine?endColumn:undefined)).join('\n');
  const spans=graph.nodes.filter(n=>n.endLine!==undefined).map(text);
  assert.deepEqual(spans,['if (ready() &&\n\t    check())','use(a(), b());','done();',
    'init()','more()','next()','take();',lines[4].trim()]);
  const excluded=graph.nodes.at(-1).excludedCallRanges.map(text);
  assert.deepEqual(excluded,['sizeof unused()','sizeof(typeof(hidden()))']);
  assert.equal(graph.nodes.find(n=>n.kind==='start').endLine,undefined);
  assert.equal(graph.nodes.find(n=>n.kind==='end').endLine,undefined);
});

test('source preprocessing preserves viable statement alternatives and rejects split expressions',()=>{
  const head='#if CONFIG_MODE\nint task(void) {\n';
  const graph=indexed(head+'  return 3;\n}\n#endif','task');
  assert.deepEqual(graph.nodes.map(n=>n.name),['task','','return 3;']);
  const known=indexed('int f(void) {\n#if 0\n  ignore();\n#else\n  use();\n#endif\n}','f');
  assert.deepEqual(known.nodes.map(n=>n.name),['f','','use();']);
  const conditional=indexed('int f(void) {\n#if 0\n  gone();\n#elif CONFIG_A\n  a();\n#elif CONFIG_B\n  b();\n#else\n  c();\n#endif\n  d();\n}','f');
  const edges=relations(conditional);
  has_edge(edges,'#elif CONFIG_A','a();','yes');has_edge(edges,'#elif CONFIG_A','#elif CONFIG_B','no');
  has_edge(edges,'#elif CONFIG_B','b();','yes');has_edge(edges,'#elif CONFIG_B','c();','no');
  for (const name of ['a();','b();','c();']) has_edge(edges,name,'d();');
  assert.ok(!conditional.nodes.some(n=>n.name.includes('gone')));
  assert.deepEqual(indexed('int f(void) {\n return\n#if CONFIG_A\n  42\n#else\n  9\n#endif\n;\n}','f'),{issue:'conditional'});
  assert.deepEqual(indexed('int run(void) { goto *ptr; }','run'),{issue:'unsupported'});
});

function layout(graph) {
  const nodes=new Map(graph.nodes.map(n=>[n.id,{...n,key:n.id}]));
  const edges=graph.edges.map(e=>({...e,kind:'flow'}));
  return globalThis.ZephyrPanoramaLayout({nodes,edges},true,graph.entry,true);
}

test('top-down layout preserves directed joins, distinct case paths, loopbacks and accurate fit bounds',()=>{
  const graph=indexed('int f(int n) { while(n) { switch(n) { case 1: case 2: g(); break; } --n; } return n; }','f');
  const arranged=layout(graph),[first,second]=[...arranged.pairs.values()].filter(e=>['1','2'].includes(e.links[0].label));
  assert.notEqual(first.key,second.key);assert.notEqual(first.d,second.d);
  for (const edge of arranged.pairs.values()) {
    const from=arranged.positions.get(edge.from),to=arranged.positions.get(edge.to);
    if (edge.links[0].label==='loop') assert.ok(from.y>to.y);
    else assert.ok(to.y>from.y || (from.y===to.y && edge.from===edge.to));
    assert.ok(edge.box.x>=0 && edge.box.y>=0 && edge.box.x+edge.box.w<=arranged.w && edge.box.y+edge.box.h<=arranged.h);
  }
  const empty=layout(indexed('void empty(void) {}','empty'));
  assert.ok(empty.w<400 && empty.h<220);
});

test('the project layout retains disconnected functions with a clear area around the application',()=>{
  const nodes=new Map(),edges=[{from:0,to:1,kind:'call'},{from:0,to:1,kind:'call'}];
  for (let i=0;i<2600;i++) nodes.set(i,{key:i,kind:'fn'});
  const arrange=()=>globalThis.ZephyrPanoramaLayout({nodes,edges},true,0);
  const {positions,pairs}=arrange(),root=positions.get(0),callee=positions.get(1);
  assert.equal(positions.size,2600);assert.ok(callee.x>root.x && callee.y===root.y);
  assert.equal(pairs.size,1);assert.equal([...pairs.values()][0].links.length,2);
  assert.ok(positions.get(2).y>root.y+root.h+300);
});

test('host sends only current indexed function flow and reveals verified step coordinates',async()=>{
  const source='void worker(void) {\n\tif (rx_ready())\n\t\tconsume();\n}';
  const doc={getText:()=>source},uri={path:'/app/main.c',scheme:'file',toString:()=>'file:///app/main.c',
    with:({path})=>({scheme:'file',path})};
  const digest=createHash('sha256').update(source).digest('hex');
  const model=build_project_flow([{uri,path:'main.c',digest,graph:inspect_buffer('main.c',source).graph}]);
  const messages=[],opened=[];
  const host=Object.assign(Object.create(studio_project_flow.prototype),{locations:model.locations,revision:11,
    api:{workspace:{isTrusted:true,openTextDocument:async()=>doc}},send:msg=>messages.push(msg),
    sources:{catalog:{authorized:async()=>true},reveal_document:(_doc,line,edit,col)=>opened.push([line,edit,col])}});
  const request={id:model.functions[0].id,revision:11,request:3,op:'controlFlow'};
  await host.control_flow(request);
  const reply=messages[0];
  assert.deepEqual([reply.id,reply.revision,reply.request,reply.type],[request.id,11,3,'projectControlFlow']);
  const step=reply.graph.nodes.find(n=>n.name==='consume();').id;
  await host.control_flow({...request,op:'flowLocation',step});assert.deepEqual(opened,[[3,false,2]]);
  await host.control_flow({...request,op:'flowLocation',step:-1});
  doc.getText=()=>source.replace('consume','take');
  await host.control_flow({...request,op:'flowLocation',step});assert.equal(opened.length,1);
  await host.control_flow(request);assert.deepEqual(messages.at(-1).graph,{issue:'stale'});
  await host.control_flow({...request,id:model.functions[0].calls[0].id});await host.control_flow({...request,revision:10});
  host.api.workspace.isTrusted=false;await host.control_flow(request);assert.equal(messages.length,2);
});
