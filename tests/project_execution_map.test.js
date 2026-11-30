'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
require('../extension/media/threadStudio/project_panorama_layout');
require('../extension/media/threadStudio/project_panorama_model');
require('../extension/media/threadStudio/project_execution_map');
const {compose,keyForRelation}=ZephyrProjectExecutionMap;
const t=(_,en)=>en;

function file(path,source) {
  const uri=name=>({path:name,scheme:'file',toString:()=>'file://'+name,with:change=>uri(change.path)});
  const text=source.join('\n');
  return {uri:uri('/app/'+path),path,text,applicationRoot:true,graph:inspect_buffer(path,text).graph};
}
function fixture(app,other=[],setup=()=>{},owner='main') {
  const files=[file('main.c',app),file('worker.c',other)],index=build_project_flow(files);
  const fn=index.functions.find(n=>n.name===owner);
  setup(index,fn);
  const full=ZephyrPanoramaModel(index,t),project=ZephyrPanoramaModel.conditional_paths(ZephyrPanoramaModel.application(full,()=>true),t);
  const def=files[0].graph.symbols.find(n=>n.name===owner),cfg=function_flow(files[0].text,def);
  const group={uri:fn.uri,path:fn.path,nodes:[]},nodes=new Map();
  for (const item of cfg.nodes) {
    const sites=fn.calls.filter(s=>s.line>=item.line && s.line<=item.endLine && (s.line!==item.line || s.column>=item.column) &&
      (s.line!==item.endLine || s.column<item.endColumn));
    const row={...fn,line:item.line,column:item.column,endLine:item.endLine,endColumn:item.endColumn,step:item.id,sites};
    const node={...item,key:item.id,row,file:group};nodes.set(node.key,node);group.nodes.push(node);
  }
  const control={nodes,groups:new Map([[fn.uri,group]]),edges:cfg.edges.map(e=>({...e,kind:'flow',row:nodes.get(e.from).row}))};
  const body=ZephyrPanoramaLayout(control,true,cfg.entry,true);
  const combine=(overlay=true)=>compose(project,ZephyrPanoramaLayout(project,overlay,fn.id),control,body,fn.id,cfg.entry);
  return {project,body,control,index,fn,entry:cfg.entry,combine};
}

test('hello world has one source-ordered body and each guarded printf keeps its own source, macro and linked library',()=>{
  const src=['int main(void) {',' int value = 10;',' printf("Hello %s", CONFIG_BOARD_TARGET);',' printf("%d", value);',
    ' if (value) { printf("true"); } else { printf("false"); }',' while (1);',' return 0;','}'];
  const f=fixture(src,[],(_,fn)=>fn.calls.forEach(s=>{s.linkedArchive='libc.a(printf.o)';}));
  assert.ok([...f.project.nodes.values()].some(n=>n.kind==='guard-runtime'));
  const {data,layout}=f.combine(),calls=[...data.nodes.values()].flatMap(n=>n.relations);
  assert.deepEqual([...data.nodes.keys()],[...f.control.nodes.keys()]);
  assert.equal(data.projectKeys.get(f.fn.id),f.entry);assert.equal(data.nodes.get(f.entry).relationKey,f.fn.id);
  assert.equal(layout.relationBounds.w,0);assert.equal(layout.w,f.body.w);
  assert.deepEqual(calls.map(r=>[r.row.line,r.row.column,r.row.args]),f.fn.calls.map(s=>[s.line,s.column,s.args]));
  assert.equal(new Set(calls.map(r=>r.row.id)).size,4);
  assert.ok(calls.every(r=>r.row.linkedArchive==='libc.a(printf.o)' && r.resolution==='libc.a(printf.o)' && r.peer===undefined));
  assert.deepEqual(calls[0].row.macros,['CONFIG_BOARD_TARGET']);
  assert.deepEqual(calls.slice(2).map(r=>r.row.guards.at(-1).branch),['true','false']);
  const value=[...data.nodes.values()].find(n=>n.control==='if'),loop=[...data.nodes.values()].find(n=>n.control==='while');
  const arms=data.edges.filter(e=>e.from===value.key);
  assert.deepEqual(arms.map(e=>data.nodes.get(e.to).relations[0].row.args).sort(),['"false"','"true"']);
  for (const arm of arms) assert.equal(layout.positions.get(arm.to).x-layout.positions.get(value.key).x,20);
  assert.ok(data.edges.some(e=>e.from===loop.key && e.to===loop.key));
  assert.ok([...data.nodes.values()].some(n=>n.control==='return' && n.unreachable));
  for (const [k,b] of f.body.positions) assert.deepEqual(layout.positions.get(k),b);
});

test('same-line calls link individual source columns to the cross-file definition, preserving callers, goto and return',()=>{
  const f=fixture(['int main(int x) {',' if (x) goto done;',' worker() + worker();','done: return 0;','}'],
    ['int worker(void) { return 1; }','int caller(void) { return main(7); }']);
  const {data,layout}=f.combine();
  const stmt=[...data.nodes.values()].find(n=>n.name==='worker() + worker();');
  const worker=keyForRelation(f.index.functions.find(n=>n.name==='worker').id);
  const caller=keyForRelation(f.index.functions.find(n=>n.name==='caller').id);
  assert.deepEqual(stmt.relations.map(e=>[e.kind,e.direction,e.peer,e.row.column]),[['call','out',worker,1],['call','out',worker,12]]);
  const paths=[...layout.pairs.values()].filter(p=>p.from===stmt.key && p.to===worker);
  assert.equal(paths.length,2);assert.notEqual(paths[0].d,paths[1].d);
  assert.deepEqual(paths.map(p=>p.links[0].row.column),[1,12]);assert.equal(data.nodes.get(worker).row.path,'worker.c');
  assert.ok(data.edges.some(e=>e.from===caller && e.to===f.entry && e.row.args==='7'));
  assert.ok(data.edges.some(e=>e.role==='goto' && data.nodes.get(e.to).control==='label'));
  assert.ok(data.edges.some(e=>data.nodes.get(e.from).control==='return' && data.nodes.get(e.to).kind==='end'));
  assert.ok(layout.positions.get(worker).x>=layout.controlBounds.w);
  assert.deepEqual(f.control.nodes.get(stmt.key).relations,undefined);
  assert.ok(paths.every(p=>!f.body.pairs.has(p.key)));
});

test('unmapped coordinates retain their original guarded relationship, including when a peer call matches',()=>{
  const f=fixture(['int main(int x) {',' if (x) { worker(); worker(); }','}'],['void worker(void) {}']);
  const step=[...f.control.nodes.values()].find(n=>n.row.sites.some(s=>s.id===f.fn.calls[1].id));
  const correct=step.row.sites[0];
  // Stale/synthetic handles at the same source location must not absorb the guard or the real target.
  step.row.sites=[{...correct,column:correct.column-1},{...correct,uri:'file:///other.c'},{...correct,id:correct.id+1000}];
  const {data}=f.combine(),nodes=[...data.nodes.values()];
  const guard=nodes.find(n=>n.kind==='guard-runtime');
  assert.ok(guard && data.edges.some(e=>e.from===f.entry && e.to===guard.key));
  assert.ok(data.edges.some(e=>e.from===guard.key && e.row.id===correct.id));
  assert.ok(nodes.some(n=>n.relations?.some(r=>r.row.id===f.fn.calls[0].id)));
});

test('incoming object reads and outgoing writes retain source sites and honor the concurrency overlay',()=>{
  const f=fixture(['K_SEM_DEFINE(ready,0,1);','int main(void) {',' k_sem_take(&ready, K_FOREVER);',' k_sem_give(&ready);',' return 0;','}']);
  const {data}=f.combine(),nodes=[...data.nodes.values()],obj=nodes.find(n=>n.kind==='object');
  const read=nodes.find(n=>n.name==='k_sem_take(&ready, K_FOREVER);'),write=nodes.find(n=>n.name==='k_sem_give(&ready);');
  assert.ok(data.edges.some(e=>e.from===obj.key && e.to===read.key && e.row.line===3));
  assert.ok(data.edges.some(e=>e.to===obj.key && e.from===write.key && e.row.line===4));
  assert.deepEqual([read.relations[0].direction,write.relations[0].direction],['in','out']);
  assert.equal(f.combine(false).data.nodes.has(obj.key),false);
  f.project.handoffs=()=>[[obj.relationKey,f.fn.id],[obj.relationKey,'absent']];
  assert.deepEqual(f.combine().data.handoffs(obj.key),[[obj.key,f.entry]]);
});

test('a recursive call lands on the same entry with a complete outside route, including two calls from one statement',()=>{
  const f=fixture(['int main(int x) {',' if (x) return main(x-1) + main(x-2);',' return 0;','}']);
  const {data,layout}=f.combine(),stmt=[...data.nodes.values()].find(n=>n.relations?.length===2);
  const entry=layout.positions.get(f.entry);
  const routes=[...layout.pairs.values()].filter(p=>p.from===stmt.key && p.to===f.entry);
  assert.equal(routes.length,2);assert.notEqual(routes[0].d,routes[1].d);
  for (const p of routes) {
    assert.equal(p.d.split(' ').at(-1),String(entry.x+entry.w));
    assert.ok(p.box.x+p.box.w<=layout.w && p.box.x+p.box.w>layout.controlBounds.w);
  }
});

test('an actual IRQ-to-consumer handoff follows the open handler to its precise message-queue write',()=>{
  const f=fixture(['K_MSGQ_DEFINE(queue, sizeof(int), 8, 4);','void adc_isr(const void *arg) {',' int sample = 1;',
    ' k_msgq_put(&queue, &sample, K_NO_WAIT);','}','int main(void) { IRQ_CONNECT(18, 2, adc_isr, NULL, 0); return 0; }'],
    ['extern struct k_msgq queue;','void consume(void *a, void *b, void *c) { int n; k_msgq_get(&queue, &n, K_FOREVER); }',
      'K_THREAD_DEFINE(consumer, 1024, consume, NULL, NULL, NULL, 5, 0, 0);'],undefined,'adc_isr');
  const {data,layout}=f.combine(),irq=[...data.nodes.values()].find(n=>n.kind==='irq');
  const [route]=data.handoffs(irq.key);
  assert.deepEqual(route.map(k=>data.nodes.get(k).name),['IRQ 18','adc_isr','int sample = 1;','k_msgq_put(&queue, &sample, K_NO_WAIT);','queue','consume','consumer']);
  for (let i=1;i<route.length;i++) assert.ok(layout.adjacent.get(route[i-1]).some(([k])=>k===route[i]));
});

test('a missing owner or empty function body leaves the external relationship graph intact',()=>{
  const f=fixture(['int main(void) { return worker(); }'],['int worker(void) { return 1; }']);
  const empty={nodes:new Map(),groups:new Map(),edges:[]},blank=ZephyrPanoramaLayout(empty,true);
  const relations=ZephyrPanoramaLayout(f.project,true,f.fn.id);
  for (const [body,layout,owner] of [[f.control,f.body,999],[empty,blank,f.fn.id]]) {
    const combined=compose(f.project,relations,body,layout,owner,f.entry);
    assert.ok(combined.data.nodes.has(keyForRelation(f.fn.id)));
    assert.equal(combined.layout.positions.size,body.nodes.size+f.project.nodes.size);
    assert.equal(combined.data.edges.length,body.edges.length+f.project.edges.length);
  }
});
