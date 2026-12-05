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
  const owner=name=>graph.nodes[graph.nodes.find(n=>n.name===name).enclosingLoop]?.control;
  assert.equal(owner('break;'),'while');assert.equal(owner('take();'),'for');assert.equal(owner('work();'),'do');
  assert.equal(owner('pending()'),undefined);
});

test('an explicit else belongs only to its matching if, including dangling else and else-if chains',()=>{
  const g=indexed('void f(int a,int b,int c) { if (a) if (b) yes(); else if (c) maybe(); else no(); }','f');
  assert.deepEqual(g.nodes.filter(n=>n.control==='if').map(n=>[n.name,!!n.hasElse]),
    [['a',false],['b',true],['c',true]]);
  const edges=relations(g);
  has_edge(edges,'a','b','yes');has_edge(edges,'a','','no');
  has_edge(edges,'b','c','no');has_edge(edges,'c','no();','no');
});

test('Zephyr array and list traversal retain distinct zero-entry, continue and break paths',()=>{
  // Shapes used in sockets/echo_service and zbus/hello_world, nested to distinguish jump owners.
  const outer='ARRAY_FOR_EACH_PTR(select_table(a,b), slot)';
  const inner='SYS_SLIST_FOR_EACH_CONTAINER_SAFE(&slot->list, it, next, node)';
  const source=['void remove_client(void) {','  '+outer+' {','    '+inner+' {',
    '      if (busy(it)) continue;','      close_client(it); break;','    }',
    '    release(slot);','  }','  unlock();','}'].join('\n');
  const graph=indexed(source,'remove_client');
  const get=name=>graph.nodes.find(n=>n.name===name);
  const outgoing=name=>graph.edges.filter(e=>e.from===get(name).id)
    .map(e=>[graph.nodes[e.to].name,e.label,e.role]);
  assert.deepEqual([get(outer).control,get(outer).line,get(outer).column,get(outer).endColumn],
    ['for',2,2,2+outer.length]);
  assert.deepEqual(outgoing(outer),[[inner,'yes',undefined],['unlock();','no',undefined]]);
  assert.deepEqual(outgoing(inner),[['busy(it)','yes',undefined],['release(slot);','no',undefined]]);
  assert.deepEqual(outgoing('continue;'),[[inner,'loop','continue']]);
  assert.deepEqual(outgoing('break;'),[['release(slot);','','break']]);
  assert.deepEqual(outgoing('release(slot);'),[[outer,'loop','back']]);
  const calls=inspect_buffer('main.c',source).graph.calls;
  const guards=name=>(calls.find(c=>c.operation===name).guards || []).map(g=>[g.label,g.branch]);
  assert.deepEqual(guards('busy'),[[outer,'body'],[inner,'body']]);
  assert.deepEqual(guards('close_client'),[[outer,'body'],[inner,'body']]);
  assert.deepEqual(guards('release'),[[outer,'body']]);
  assert.deepEqual(guards('unlock'),[]);
});

test('iterator-only definitions annotate call guards and preserve the possible empty collection',()=>{
  for (const header of ['ARRAY_FOR_EACH(table, i)','SYS_DLIST_FOR_EACH_NODE_SAFE(&pending, item, tmp)',
    'SYS_SFLIST_ITERATE_FROM_NODE(&queue, item)','STRUCT_SECTION_FOREACH_REVERSE(device, item)',
    'TYPE_SECTION_FOREACH(struct device, devices, item)','RB_FOR_EACH(&tree, node)',
    'RB_FOR_EACH_CONTAINER(&tree, obj, node)','MIN_HEAP_FOREACH(&heap, elem)']) {
    const source='void run(void) { '+header+' consume(); finish(); }';
    const calls=inspect_buffer('main.c',source).graph.calls;
    const body=calls.find(c=>c.operation==='consume'),finish=calls.find(c=>c.operation==='finish');
    assert.deepEqual(body.guards.map(g=>[g.label,g.branch,g.kind]),[[header,'body','runtime']]);
    assert.equal(finish.guards,undefined);
    const edges=relations(indexed(source,'run'));
    has_edge(edges,header,'consume();','yes');has_edge(edges,header,'finish();','no');
    has_edge(edges,'consume();',header,'loop');
  }
});

test('configuration-selected initializer data stays in one action with the original source range',()=>{
  const text=['void setup(void) {','  struct cfg options = {','#ifdef CONFIG_FAST',
    '    .length = ARRAY_SIZE(items),','#else','    .length = 1,','#endif','  };',
    '  flags = BASE','#ifdef CONFIG_IRQ','    | ENABLE_IRQ','#endif','    ;','  start();','}'].join('\n');
  const graph=indexed(text,'setup'),[init,flags,start]=graph.nodes.filter(n=>n.kind==='step');
  assert.match(init.name,/#ifdef CONFIG_FAST[\s\S]*#else/);
  assert.match(flags.name,/#ifdef CONFIG_IRQ/);
  assert.deepEqual([init.line,init.endLine,flags.line,flags.endLine,start.name],[2,8,9,13,'start();']);
  assert.ok(graph.edges.some(e=>e.from===init.id && e.to===flags.id));
  assert.ok(graph.edges.some(e=>e.from===flags.id && e.to===start.id));
  for (const entry of ['query_device()','({ jump(); 1; })']) {
    assert.deepEqual(indexed(text.replace('ARRAY_SIZE(items)',entry),'setup'),{issue:'conditional'});
  }
});

test('an unresolved build-selected switch label identifies its exact source position',()=>{
  const text=['int mode(int v) {',' switch (v) {','#ifdef CONFIG_A','  case 1: return 1;',
    '#endif','  default: return 0;',' }','}'].join('\n');
  assert.deepEqual(indexed(text,'mode'),{issue:'conditional',diagnostic:{
    line:4,column:2,label:'case',directive:'#ifdef CONFIG_A'
  }});
});

test('diagnostic navigation verifies the switch label against the indexed file revision',async()=>{
  let text=['void route(int n) {',' switch (n) {','#if FEATURE',' case 9: return;',
    '#endif',' default: return;',' }','}'].join('\n');
  const uri={path:'/app/route.c',scheme:'file',toString:()=>'file:///app/route.c',
    with:({path})=>({scheme:'file',path})};
  const digest=createHash('sha256').update(text).digest('hex');
  const model=build_project_flow([{uri,path:'route.c',digest,graph:inspect_buffer(uri.path,text).graph}]);
  const opened=[];
  const host=Object.assign(Object.create(studio_project_flow.prototype),{locations:model.locations,revision:3,serial:3,
    api:{workspace:{isTrusted:true,openTextDocument:async()=>({getText:()=>text})}},
    sources:{catalog:{authorized:async()=>true},reveal_document:(_doc,line,_edit,column)=>opened.push([line,column])}});
  const req={op:'flowLocation',id:model.functions[0].id,revision:3,step:'diagnostic'};
  await host.control_flow({...req,line:999,column:999});
  text='\n'+text;
  await host.control_flow(req);
  assert.deepEqual(opened,[[4,1]]);
});

test('compile-time repetition, local macro overrides and unrelated call syntax do not imply iteration',()=>{
  for (const prefix of ['DT_FOREACH_CHILD(node, expand)','APP_FOR_EACH(table, i)',
    'ARRAY_FOR_EACH(table)','ARRAY_FOR_EACH(table,)','ARRAY_FOR_EACH(table,i,extra)']) {
    const source='void run(void) { '+prefix+' { use(); } finish(); }';
    assert.deepEqual(indexed(source,'run'),{issue:'unsupported'});
  }
  const override='#define ARRAY_FOR_EACH(a, i) if (enabled)\nvoid run(void) { ARRAY_FOR_EACH(items,i) { use(); } }';
  assert.deepEqual(indexed(override,'run'),{issue:'unsupported'});
  const ordinary=indexed('void run(void) { ARRAY_FOR_EACH(a,i); ARRAY_FOR_EACH(a,i) + count(); finish(); }','run');
  assert.equal(ordinary.nodes.some(n=>n.control==='for'),false);
});

test('hello_world branches join at the empty infinite loop and never reach the return',()=>{
  const source=['int main(void) {','  int value=0;','  printf("hello");','  value=10;',
    '  printf("%d", value);','  if (value) { printf("true"); } else { printf("false"); }',
    '  while (1);','  return 0;','}'].join('\n');
  const {nodes,edges}=indexed(source,'main');
  const get=name=>nodes.find(n=>n.name===name);
  const next=node=>edges.filter(e=>e.from===node.id).map(e=>[nodes[e.to].name,e.label,e.role]);
  const call=get('printf("%d", value);'),test=get('value'),loop=get('1');
  assert.deepEqual([test.control,test.header],['if','if (value)']);
  assert.deepEqual([loop.control,loop.header,loop.line,loop.column],['while','while (1);',7,2]);
  assert.deepEqual(next(call),[['value','',undefined]]);
  assert.deepEqual(next(test),[['printf("true");','yes',undefined],['printf("false");','no',undefined]]);
  for (const name of ['printf("true");','printf("false");']) assert.deepEqual(next(get(name)),[['1','',undefined]]);
  assert.deepEqual(next(loop),[['1','yes','back']]);
  assert.deepEqual(nodes.filter(n=>n.unreachable).map(n=>n.name).sort(),['','return 0;']);
  assert.equal(nodes.filter(n=>n.name.startsWith('printf(') && !n.unreachable).length,4);
});

test('literal loops keep real exits, unknown conditions and goto targets in the reachable graph',()=>{
  const body=['void run(int enabled) {','  if (enabled) goto cleanup;',
    '  while ((0x01UL)) { if (enabled) break; continue; }',
    '  for (; 0U; ) never_for();','  do once(); while (0);',
    '  while (0) never_while();','  while (MAY_SPIN) poll();',
    '  do tick(); while (1);','  lost();','cleanup: finish();','}'].join('\n');
  const {nodes,edges}=indexed(body,'run');
  const node=name=>nodes.find(n=>n.name===name);
  const outgoing=name=>edges.filter(e=>e.from===node(name).id);
  const target=(name,role)=>nodes[outgoing(name).find(e=>e.role===role).to].name;
  assert.deepEqual(nodes.filter(n=>n.unreachable).map(n=>n.name),['never_for();','never_while();','lost();']);
  assert.deepEqual([node('cleanup').control,node('cleanup').column,node('cleanup').endColumn],['label',0,8]);
  assert.equal(target('goto cleanup;','goto'),'cleanup');
  assert.equal(target('break;','break'),'0U');
  assert.equal(target('continue;','continue'),'(0x01UL)');
  assert.deepEqual(outgoing('0U').map(e=>e.label),['no']);
  assert.equal(node('once();').unreachable,undefined);
  assert.deepEqual(outgoing('MAY_SPIN').map(e=>e.label).sort(),['no','yes']);
  assert.deepEqual(outgoing('1').map(e=>[e.label,e.role]),[['yes','back']]);
  for (const statement of ['for (;;) ;','for (; (1); ) {}']) {
    const infinite=indexed('void wait(void) { '+statement+' after(); }','wait');
    const test=infinite.nodes.find(n=>n.control==='for');
    assert.equal(infinite.nodes.find(n=>n.name==='after();').unreachable,true);
    assert.deepEqual(infinite.edges.filter(e=>e.from===test.id),[{from:test.id,to:test.id,label:'yes',role:'back'}]);
  }
});

test('switch distinguishes stacked dispatch, fallthrough, default and an unmatched value',()=>{
  const graph=indexed('void f(int n) { switch (n) {case 1: case 2: one(); case 3: two(); break;} after(); }','f');
  const {nodes,edges}=graph;
  assert.deepEqual(nodes.find(n=>n.control==='switch').header,'switch (n)');
  const routes=edges.filter(e=>e.role).map(e=>[nodes[e.from].name,nodes[e.to].name,e.role,e.label]);
  for (const [to,role,label] of [['one();','case','1'],['one();','case','2'],['two();','case','3'],['after();','unmatched','default']]) {
    assert.ok(routes.some(([a,b,r,l])=>a==='n' && b===to && r===role && l===label));
  }
  assert.ok(routes.some(([a,b,r])=>a==='one();' && b==='two();' && r==='fallthrough'));
  assert.ok(routes.some(([a,b,r])=>a==='break;' && b==='after();' && r==='break'));
  const with_default=indexed('void f(int n) { switch(n) { default: react(); }}','f');
  assert.deepEqual(with_default.edges.filter(e=>e.from===with_default.nodes.find(n=>n.control==='switch').id)
    .map(e=>e.role),['default']);
});

test('inline scopes identify the lexical owner even when control returns, jumps or enters at a label',()=>{
  const source=['int route(int active, int skip, int mode) {',
    ' if (active) goto resume;',
    ' if (skip) { return -1; never(); } else if (mode) {',
    '   for (int i=0; i<mode; ++i) {',
    '     switch (i) {',
    '       case 1: case 2: take();',
    '       case 3: if (skip) continue; break;',
    '       default: resume: record();',
    '     } flush();',
    '   }',
    ' } else recover();',
    ' finish(); return 0;',
    '}'].join('\n');
  const cfg=indexed(source,'route'),node=(name,line)=>cfg.nodes.find(n=>n.name===name && (!line || n.line===line));
  const arm=(owner,name)=>({owner:owner.id,arm:name});
  const early=node('active'),skip=node('skip',3),mode=node('mode'),loop=node('i<mode'),dispatch=node('i');
  const alternative=[arm(skip,'no')],inside=[...alternative,arm(mode,'yes')],body=[...inside,arm(loop,'body')];
  const fallback=[...body,arm(dispatch,'default')];
  assert.deepEqual(node('goto resume;').inlineScopes,[arm(early,'yes')]);
  assert.deepEqual(skip.inlineScopes,[],'normal successor of a one-armed if');
  assert.deepEqual(node('return -1;').inlineScopes,[arm(skip,'yes')]);
  assert.deepEqual(node('never();').inlineScopes,[arm(skip,'yes')]);
  assert.equal(node('never();').unreachable,true);
  assert.deepEqual(mode.inlineScopes,alternative);
  assert.deepEqual(loop.inlineScopes,inside);
  assert.deepEqual(dispatch.inlineScopes,body);
  assert.deepEqual(node('take();').inlineScopes,[...body,arm(dispatch,'case 1 / case 2')]);
  assert.deepEqual(node('continue;').inlineScopes,[...body,arm(dispatch,'case 3'),arm(node('skip',7),'yes')]);
  assert.deepEqual(node('break;').inlineScopes,[...body,arm(dispatch,'case 3')]);
  assert.deepEqual(node('resume').inlineScopes,fallback);
  assert.deepEqual(node('record();').inlineScopes,fallback);
  assert.deepEqual(node('flush();').inlineScopes,body);
  assert.deepEqual(node('++i').inlineScopes,body);
  assert.ok(node('flush();').inlineOrder<node('++i').inlineOrder);
  assert.deepEqual(node('recover();').inlineScopes,[...alternative,arm(mode,'no')]);
  for (const root of [cfg.nodes[cfg.entry],node('finish();'),node('return 0;'),node('')]) assert.deepEqual(root.inlineScopes,[]);
  assert.ok(cfg.edges.some(e=>e.role==='goto' && e.from===node('goto resume;').id && e.to===node('resume').id));
  assert.deepEqual(cfg.nodes.map(n=>n.inlineOrder).sort((a,b)=>a-b),cfg.nodes.map((_,i)=>i));
});

test('inline scopes represent preprocessor alternatives and loops without inventing an else',()=>{
  const source=['void run(int state) {','#if A',' first();','#elif B',' do {',
    '   while (state) { if (ready()) break; poll(); }',' } while (more());',
    '#else',' last();','#endif',' done();','}'].join('\n');
  const {nodes}=indexed(source,'run'),get=name=>nodes.find(n=>n.name===name);
  const scopes=name=>get(name).inlineScopes.map(s=>[nodes[s.owner].name,s.arm]);
  const second=[['#if A','no'],['#elif B','yes']];
  assert.deepEqual(scopes('first();'),[['#if A','yes']]);
  assert.deepEqual(scopes('#elif B'),[['#if A','no']]);
  assert.deepEqual(scopes('more()'),second);
  assert.deepEqual(scopes('break;'),[...second,['do','body'],['state','body'],['ready()','yes']]);
  assert.deepEqual(scopes('poll();'),[...second,['do','body'],['state','body']]);
  assert.deepEqual(scopes('last();'),[['#if A','no'],['#elif B','no']]);
  assert.deepEqual(scopes('done();'),[]);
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

test('one call site retains its lexical runtime arm, parameter macros and complete preprocessing path',()=>{
  const source=['#define SCALE(x) ((x)*2)','enum { LIMIT = 3 };','void run(void) {',
    '  out(CONFIG_BOARD_TARGET); out("CONFIG_OTHER", LIMIT);',
    '#if defined(BOARD_A)','  if (first()) out(1); else if (value) out(SCALE(value)); else out(3);',
    '#elif defined(BOARD_B)','#ifdef FEATURE','  out(4);','#endif','#else','  out(5);','#endif',
    '  out(6);','}'].join('\r\n');
  const calls=inspect_buffer('main.c',source).graph.calls;
  const arms=call=>(call.guards || []).map(g=>[g.label,g.branch]);
  const outs=calls.filter(c=>c.operation==='out'),board=['#if defined(BOARD_A)','true'];
  assert.equal(outs.length,8);
  assert.deepEqual(outs[0].macros,['CONFIG_BOARD_TARGET']);assert.equal(outs[1].macros,undefined);
  assert.deepEqual(arms(calls.find(c=>c.operation==='first')),[board]);
  assert.deepEqual(arms(outs[2]),[board,['if (first())','true']]);
  assert.deepEqual(arms(outs[3]),[board,['if (first())','false'],['if (value)','true']]);
  assert.deepEqual(outs[3].macros,['SCALE']);
  assert.deepEqual(arms(outs[4]),[board,['if (first())','false'],['if (value)','false']]);
  assert.deepEqual(arms(outs[5]),[['#if defined(BOARD_A)','false'],['#elif defined(BOARD_B)','true'],['#ifdef FEATURE','true']]);
  assert.deepEqual(arms(outs[6]),[['#if defined(BOARD_A)','false'],['#elif defined(BOARD_B)','false']]);
  assert.deepEqual(arms(outs[7]),[]);
  assert.equal(outs[4].guards[2].line,6);assert.equal(outs[4].guards[2].column,source.split('\r\n')[5].indexOf('if (value)'));
});

test('loop bodies, switch fallthrough and file guards retain their individual scope',()=>{
  const source=['#ifndef DEMO_H','#define DEMO_H','static inline void run(int n) {',
    ' for (int i=0;i<n;++i) while (ready()) consume();',
    ' do sample(); while (again());',' switch (n) {case 1: case 2: take(); break; default: skip();}',
    ' done();','}','#endif'].join('\n');
  const calls=inspect_buffer('demo.h',source).graph.calls;
  const guards=name=>(calls.find(c=>c.operation===name).guards || []).map(g=>g.label+' '+g.branch);
  assert.deepEqual(guards('ready'),['for (int i=0;i<n;++i) body']);
  assert.deepEqual(guards('consume'),['for (int i=0;i<n;++i) body','while (ready()) body']);
  assert.deepEqual(guards('sample'),['do … while (again()) body']);
  assert.deepEqual(guards('take'),['switch (n) case 1 / case 2']);
  assert.deepEqual(guards('skip'),['switch (n) default']);
  assert.deepEqual(guards('done'),[]);
  const cpp=inspect_buffer('demo.cpp','void run() { if constexpr (enabled) start(); }').graph;
  assert.equal(cpp.calls.find(c=>c.operation==='start').guards[0].kind,'constexpr');
});

test('guard source handles are shared across arms and relocate only a unique predicate',async()=>{
  const source='void run(void) {\n  if (ready) log(1); else log(2);\n}';
  const uri={path:'/app/main.c',scheme:'file',toString:()=>'file:///app/main.c',with:({path})=>({scheme:'file',path})};
  const graph=inspect_buffer('main.c',source).graph,digest=createHash('sha256').update(source).digest('hex');
  const model=build_project_flow([{uri,path:'main.c',digest,graph}]);
  const guards=model.functions[0].calls.map(site=>site.guards[0]);
  assert.equal(guards[0].id,guards[1].id);assert.deepEqual(guards.map(g=>g.branch),['true','false']);
  let text=source;
  const doc={getText:()=>text},messages=[],opened=[];
  const host=Object.assign(Object.create(studio_project_flow.prototype),{locations:model.locations,revision:1,
    api:{workspace:{isTrusted:true,openTextDocument:async()=>doc}},send:m=>messages.push(m),
    sources:{catalog:{authorized:async()=>true},reveal_document:(_doc,line,_edit,col)=>opened.push([line,col])}});
  const request={id:guards[0].id,revision:1,op:'reveal'};
  await host.reveal(request);text='\n'+source;await host.reveal(request);
  assert.deepEqual(opened,[[2,2],[3,2]]);
  text=text.replace('log(2);','log(2); if (ready) log(3);');await host.reveal(request);
  assert.equal(opened.length,2);assert.equal(messages.at(-1).status,'stale');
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

test('an empty loop returns beside its own node and disconnected statements follow the live diagram',()=>{
  const graph=indexed('int f(int x) {\n if (x) a(); else b();\n while (1);\n return 0;\n}','f');
  const {positions,pairs}=layout(graph);
  const at=name=>graph.nodes.find(n=>n.name===name).id;
  const loop=at('1'),box=positions.get(loop);
  const self=[...pairs.values()].find(p=>p.from===loop && p.to===loop);
  assert.ok(self.box.x+self.box.w>box.x+box.w);
  assert.ok(self.box.x+self.box.w<box.x+box.w+60,'loop can be read without panning to the far edge of a branch lane');
  assert.ok(positions.get(at('return 0;')).y>box.y);
  assert.ok(positions.get(at('')).y>positions.get(at('return 0;')).y);
  const arms=[...pairs.values()].filter(p=>p.from===at('x'));
  assert.equal(arms.length,2);
  assert.ok(Math.abs(arms[0].captionPoint.x-arms[1].captionPoint.x)>40,'the two exit labels are visually separate');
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
  const host=Object.assign(Object.create(studio_project_flow.prototype),{locations:model.locations,revision:11,serial:11,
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
