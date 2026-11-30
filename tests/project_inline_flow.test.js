'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
require('../extension/media/threadStudio/source_uml_model');
require('../extension/media/threadStudio/project_inline_flow');
require('../extension/media/threadStudio/project_panorama_layout');
require('../extension/media/threadStudio/project_execution_map');
const {compose,blockKey}=ZephyrProjectInlineFlow,t=(_,en)=>en;
const contents={
  'main.c':['int main(int x) {',' if (x) { work(x); } else { work(-x); }',' x = work(1) + work(2);',
    ' while (x) { if (x < 0) goto done; --x; }','done: return x;','}'],
  'worker.c':['int work(int x) {',' return core(x);','}'],
  'core.c':['int core(int x) {',' if (x) return work(x - 1);',' return core(0);','}']
};

function fixture(sources=contents) {
  const uri=name=>({scheme:'file',path:name,toString:()=>'file://'+name,with:({path})=>uri(path)});
  const files=Object.entries(sources).map(([path,lines])=>{
    const text=lines.join('\n');return {path,uri:uri('/app/'+path),text,graph:inspect_buffer(path,text).graph,applicationRoot:true};
  });
  const model=build_project_flow(files),functions=new Map(model.functions.map(f=>[f.id,f])),graphs=new Map(),raw=new Map();
  for (const fn of functions.values()) {
    const file=files.find(f=>f.path===fn.path),definition=file.graph.symbols.find(n=>n.name===fn.name);
    const cfg=function_flow(file.text,definition),data=ZephyrSourceUml.activity(fn,cfg,t);
    for (const n of data.nodes.values()) {
      n.row.sites=fn.calls.filter(s=>s.line>=n.line && s.line<=n.endLine &&
        (s.line!==n.line || s.column>=n.column) && (s.line!==n.endLine || s.column<n.endColumn));
    }
    graphs.set(fn.id,{data,entry:cfg.entry});raw.set(fn.id,cfg);
  }
  const root=model.functions.find(f=>f.name==='main'),render=(options={})=>compose({root,graphs,functions,...options});
  return {root,raw,graphs,functions,model,render};
}
const nodesOf=(data,name)=>[...data.nodes.values()].filter(n=>n.name===name);
const allCalls=data=>[...data.nodes.values()].flatMap(n=>n.inlineCalls);

test('two calls to one cross-file function expand independently under their own source site, including calls within one expression',()=>{
  const f=fixture(),initial=f.render(),body=f.graphs.get(f.root.id),expanded=new Set();
  const calls=allCalls(initial.data);
  assert.deepEqual(calls.map(c=>c.site.args),['x','-x','1','2']);
  assert.ok(calls.every(c=>c.state==='collapsed' && c.parentPath.length===0));
  const row=nodesOf(initial.data,'x = work(1) + work(2);')[0],original=body.data.nodes.get(row.key);
  assert.deepEqual(row.inlineCalls.map(c=>c.site.column),[5,15]);
  assert.equal(original.inlineCalls,undefined);
  for (const c of row.inlineCalls) expanded.add(c.key);
  const result=f.render({expanded}),instances=nodesOf(result.data,'work'),view=result.data.nodes.get(row.key);
  assert.equal(instances.length,2);
  const binds=result.data.edges.filter(e=>e.kind==='inline-call');
  assert.deepEqual(binds.map(e=>[e.from,e.to,e.row.column]),view.inlineCalls.map(c=>[row.key,c.entryKey,c.site.column]));
  for (const child of instances) {
    assert.equal(child.ownerId,view.inlineCalls[0].targetId);
    assert.equal(child.row.path,'worker.c');assert.equal(child.row.id,child.ownerId);
    assert.equal(child.row.step,child.stepId);
    assert.deepEqual(child.row.inlinePath,[view.inlineCalls.find(c=>c.entryKey===child.key).site.id]);
    const box=result.layout.positions.get(child.key),parent=result.layout.positions.get(row.key);
    assert.equal(box.x-parent.x,18);assert.ok(box.y>=parent.y+parent.h);
  }
  const flow=result.data.edges.filter(e=>e.kind==='flow');
  assert.ok(flow.every(e=>result.data.nodes.get(e.from).instance===result.data.nodes.get(e.to).instance));
  assert.deepEqual(flow.filter(e=>result.data.nodes.get(e.from).row.inlinePath.length===0).map(e=>[e.from,e.to,e.label,e.role]),
    body.data.edges.map(e=>[e.from,e.to,e.label,e.role]));
  expanded.delete(view.inlineCalls[0].key);
  const collapsed=f.render({expanded});
  assert.deepEqual(nodesOf(collapsed.data,'work').map(n=>n.key),[view.inlineCalls[1].entryKey]);
  assert.ok(collapsed.data.edges.every(e=>collapsed.data.nodes.has(e.from) && collapsed.data.nodes.has(e.to)));
});

test('nested calls point direct and mutual recursion back to the right open instance and never request an ancestor',()=>{
  const f=fixture(),outer=allCalls(f.render().data)[0],expanded=new Set([outer.key]);
  const first=f.render({expanded}),inner=allCalls(first.data).find(c=>c.site.name==='core');
  expanded.add(inner.key);
  const view=f.render({expanded});
  const refs=allCalls(view.data).filter(c=>c.state==='recursive');
  assert.deepEqual(refs.map(c=>[c.site.name,c.referenceKey]),[['work',allCalls(view.data).find(c=>c.key===outer.key).entryKey],
    ['core',allCalls(view.data).find(c=>c.key===inner.key).entryKey]]);
  for (const c of refs) expanded.add(c.key);
  const retry=f.render({expanded});assert.equal(retry.data.nodes.size,view.data.nodes.size);
  assert.deepEqual(retry.requests,[]);assert.equal(retry.data.edges.filter(e=>e.kind==='inline-reference').length,2);
  expanded.delete(outer.key);assert.equal(f.render({expanded}).data.nodes.size,f.render().data.nodes.size);
});

test('folded conditions preserve the original edges as evidence, including goto targets, loopbacks and both arms',()=>{
  const f=fixture(),full=f.render(),nodes=[...full.data.nodes.values()];
  const outer=nodes.find(n=>n.control==='if'),loop=nodes.find(n=>n.control==='while');
  const top=f.render({collapsedBlocks:new Set([outer.inlineBlock.key,loop.inlineBlock.key])});
  const folds=[...top.data.nodes.values()].filter(n=>n.inlineFold);
  assert.deepEqual(folds.filter(n=>n.inlineFold.key===outer.inlineBlock.key).map(n=>n.inlineFold.arm),['yes','no']);
  assert.equal(folds.find(n=>n.inlineFold.key===loop.inlineBlock.key).inlineFold.count,3);
  assert.ok(top.data.edges.some(e=>e.kind==='folded-flow' && e.role==='goto' && top.data.nodes.get(e.to).control==='label'));
  assert.ok(top.data.edges.some(e=>e.kind==='folded-flow' && e.role==='back' && e.to===loop.key));
  assert.deepEqual(top.data.edges.filter(e=>e.from===outer.key).map(e=>e.label),['yes','no']);
  for (const edge of top.data.edges.filter(e=>e.kind==='folded-flow')) {
    assert.ok(full.data.edges.some(e=>e.from===edge.originalFrom && e.to===edge.originalTo && e.label===edge.label && e.role===edge.role));
  }
  assert.deepEqual([...f.render().data.nodes.keys()],[...full.data.nodes.keys()]);
});

test('a goto into a folded loop keeps the body reachable and case summaries retain real dispatch, fallthrough and break',()=>{
  const f=fixture({'main.c':['int main(int n) {',' goto inside;',' while (0) {','  dead();',
    '  inside: live();','  break;',' }',' switch(n) {',' case 1: a();',' case 2: b(); break;',
    ' default: fallback();',' }',' return 0;','}']});
  const full=f.render(),nodes=[...full.data.nodes.values()],loop=nodes.find(n=>n.control==='while'),sw=nodes.find(n=>n.control==='switch');
  assert.equal(nodes.find(n=>n.name==='dead();').unreachable,true);
  const folded=f.render({collapsedBlocks:new Set([loop.inlineBlock.key,sw.inlineBlock.key])}),folds=[...folded.data.nodes.values()].filter(n=>n.inlineFold);
  const body=folds.find(n=>n.inlineFold.arm==='body');
  assert.equal(body.unreachable,false);
  assert.deepEqual(folds.filter(n=>n.inlineFold.key===sw.inlineBlock.key).map(n=>n.inlineFold.arm),['case 1','case 2','default']);
  const links=folded.data.edges.filter(e=>e.kind==='folded-flow');
  assert.ok(links.some(e=>e.to===body.key && e.role==='goto' && full.data.nodes.get(e.originalTo).control==='label'));
  assert.ok(links.some(e=>e.role==='break' && e.from===body.key && e.to===sw.key));
  assert.ok(links.some(e=>e.role==='fallthrough' && folded.data.nodes.get(e.from).inlineFold.arm==='case 1' && folded.data.nodes.get(e.to).inlineFold.arm==='case 2'));
  assert.deepEqual(links.filter(e=>e.from===sw.key).map(e=>[e.label,folded.data.nodes.get(e.to).inlineFold.arm]),[['1','case 1'],['2','case 2'],['default','default']]);
});

test('controller states distinguish missing, in-flight and failed definitions, and source-ordered controls fit their cards',()=>{
  const f=fixture(),local=new Map([[f.root.id,f.graphs.get(f.root.id)]]),calls=allCalls(f.render().data),[first,second,third]=calls;
  const records=new Map([[first.key,{status:'ready',graph:f.raw.get(first.targetId)}],[second.key,{status:'loading'}],
    [third.key,{status:'error',message:'Unavailable'}]]);
  const rendered=f.render({graphs:local,calls:{get:path=>records.get(JSON.stringify(path))},projectGraph:fn=>f.graphs.get(fn.id)});
  const states=allCalls(rendered.data).filter(c=>c.parentPath.length===0);
  assert.deepEqual(states.map(c=>c.state),['expanded','loading','error','collapsed']);
  assert.deepEqual(rendered.requests,[first.targetId]);assert.equal(states[2].error,'Unavailable');
  let bottom=0;
  for (const n of rendered.data.nodes.values()) {
    const box=rendered.layout.positions.get(n.key);
    assert.ok(box.y>=bottom);bottom=box.y+box.h;
    assert.ok(box.h>=52+22*(n.inlineCalls.length+(n.inlineBlock?1:0)));
  }
  for (const p of rendered.layout.pairs.values()) {
    assert.ok(p.d.startsWith('M ') && p.box.x>=0 && p.box.x+p.box.w<=rendered.layout.w && p.box.y+p.box.h<=rendered.layout.h);
  }
  const relation=ZephyrPanoramaModel(f.model,t),relLayout=ZephyrPanoramaLayout(relation,true,f.root.id);
  const whole=ZephyrProjectExecutionMap.compose(relation,relLayout,rendered.data,rendered.layout,f.root.id,rendered.entry);
  for (const [key,box] of rendered.layout.positions) assert.deepEqual(whole.layout.positions.get(key),box);
  assert.ok(whole.data.edges.some(e=>e.kind==='function-body' && e.to===rendered.entry));
});
