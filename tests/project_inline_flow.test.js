'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
require('../extension/media/threadStudio/source_uml_model');
require('../extension/media/threadStudio/project_inline_flow');
require('../extension/media/threadStudio/project_panorama_layout');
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

test('serial statements, nested joins, switch fallthrough and loop back preserve the owning route',()=>{
  const f=fixture({'main.c':['int main(int x) {',
    ' if (x) {', '  ++x;', '  if (x>2) --x; else x=4;', '  x*=2;', ' } else x=1;',
    ' while (x) { x--; }',' switch (x) { case 1: x=2; case 2: x=3; break; default: x=5; }',' return x;','}']});
  const view=f.render(),{nodes,edges}=view.data;
  const color=(from,to)=>edges.find(e=>nodes.get(e.from).name===from && nodes.get(e.to).name===to).routeColor;
  const yes=color('if (x)','++x;'),no=color('if (x)','x=1;');
  assert.equal(new Set([0,yes,no]).size,3);
  assert.equal(color('++x;','if (x>2)'),yes);
  assert.equal(color('x*=2;','while (x)'),yes);
  assert.equal(color('x=1;','while (x)'),no);
  const nestedYes=color('if (x>2)','--x;'),nestedNo=color('if (x>2)','x=4;');
  assert.equal(new Set([yes,nestedYes,nestedNo]).size,3);
  assert.equal(color('--x;','x*=2;'),nestedYes);
  assert.equal(color('x=4;','x*=2;'),nestedNo);
  assert.equal(color('while (x)','x--;'),color('x--;','while (x)'));
  assert.equal(color('while (x)','switch (x)'),0);
  assert.equal(color('switch (x)','x=2;'),color('x=2;','x=3;'));
  assert.equal(color('switch (x)','x=3;'),color('x=3;','break;'));
  assert.notEqual(color('switch (x)','x=2;'),color('switch (x)','x=3;'));
  const fallback=ZephyrPanoramaLayout(f.graphs.get(f.root.id).data,true,view.entry,true);
  for (const p of fallback.pairs.values()) assert.equal(p.routeColor,color(nodes.get(p.from).name,nodes.get(p.to).name));
});

test('nested alternatives share only their overlapping rails and one arrow into the continuation',()=>{
  const f=fixture({'main.c':['int main(int x) {',
    ' if (x) { if (x>2) a(); else b(); } else { if (x<0) c(); else d(); }',
    ' done(); return x;','}']});
  const view=f.render(),{positions,pairs,mergeStems}=view.layout;
  const done=nodesOf(view.data,'done();')[0],target=positions.get(done.key),tx=center(target);
  const legs=[...pairs.values()].filter(p=>p.to===done.key).sort((a,b)=>positions.get(a.from).x-positions.get(b.from).x);
  const rails=mergeStems.filter(s=>s.horizontal),arrows=mergeStems.filter(s=>!s.horizontal);
  assert.equal(legs.length,4);assert.equal(rails.length,2);assert.equal(arrows.length,1);
  const y=legs[0].mergePoint.y;
  assert.equal(arrows[0].d,'M '+tx+' '+y+' V '+target.y);
  for (const [outer,inner] of [[legs[0],legs[1]],[legs[3],legs[2]]]) {
    const bend=center(positions.get(inner.from)),rail=rails.find(s=>s.d==='M '+bend+' '+y+' H '+tx);
    assert.equal(rail.routeColor,done.routeColor);
    assert.ok(rail.box.x<=Math.min(tx,bend) && rail.box.x+rail.box.w>=Math.max(tx,bend));
    assert.notEqual(outer.routeColor,inner.routeColor);
    assert.ok(outer.inkD.endsWith(' V '+y+' H '+bend));
    assert.ok(inner.inkD.endsWith(' V '+y));
    for (const p of [outer,inner]) assert.ok(p.d.endsWith(' H '+tx+' V '+target.y),'complete pointer path');
  }
  verify_wires(view);
  const test=nodesOf(view.data,'if (x)')[0];
  const folded=f.render({collapsedBlocks:new Set([test.inlineBlock.key])});
  assert.equal(folded.layout.mergeStems.length,1,'no shared horizontal span for opposite sides');
  verify_wires(folded);
});

test('a shared break rail stays dim only until an active loop exit joins it',()=>{
  const f=fixture({'main.c':['int main(int x) {',
    ' while (x) { if (x<0) break; if (x>8) break; --x; } done(); return x;','}']});
  const cfg=f.graphs.get(f.root.id).data;
  for (const edge of cfg.edges) if (cfg.nodes.get(edge.from).name==='break;') edge.compileState='inactive';
  const view=f.render(),rails=view.layout.mergeStems.filter(s=>s.horizontal);
  assert.equal(rails.length,2);
  assert.equal(rails[0].compileState,'inactive');
  assert.notEqual(rails[1].compileState,'inactive');
  assert.equal(rails[0].d.split(' H ')[1],rails[1].d.split(' ')[1]);
  verify_wires(view);
});

test('folded branches and separate call instances keep caller route colors and shared return color',()=>{
  const f=fixture({'main.c':['int main(int x) { if (x) return work(1); else return work(2); }'],
    'worker.c':['int work(int x) { return x + 1; }']});
  const original=f.render(),decision=nodesOf(original.data,'if (x)')[0];
  const branches=[...original.layout.pairs.values()].filter(pair=>pair.from===decision.key);
  assert.notEqual(branches[0].routeColor,branches[1].routeColor);
  assert.equal(original.layout.returnBuses[0].routeColor,0);
  const expanded=f.render({expanded:new Set(allCalls(original.data).map(c=>c.key))});
  for (const branch of branches) {
    const call=expanded.data.edges.find(e=>e.from===branch.to && e.kind==='inline-call');
    assert.equal(call.routeColor,branch.routeColor);
    assert.equal(expanded.data.edges.find(e=>e.from===call.to).routeColor,branch.routeColor);
  }
  const folded=f.render({collapsedBlocks:new Set([decision.inlineBlock.key])});
  for (const branch of branches) {
    const arm=folded.data.edges.find(e=>e.from===decision.key && e.label===branch.links[0].label);
    assert.equal(arm.routeColor,branch.routeColor);
    assert.equal(folded.data.edges.find(e=>e.from===arm.to).routeColor,branch.routeColor);
  }
});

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
    assert.equal(center(box),center(parent));assert.ok(box.y>=parent.y+parent.h);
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

test('one inline action shares a statement row and multiple cross-file calls each get a separate row below the text',()=>{
  const f=fixture({'main.c':['int main(int x) {',' x = work(1);',' x = work(2) + work(3);',
    ' x = work(4) + work(5) + work(6);',' return x;','}'],
    'worker.c':['int work(int x) { return x; }']});
  const view=f.render(),rows=[...view.data.nodes.values()].filter(n=>n.name.startsWith('x = work'));
  assert.deepEqual(rows.map(n=>n.inlineCalls.map(c=>c.state)),[['collapsed'],['collapsed','collapsed'],
    ['collapsed','collapsed','collapsed']]);
  const base=view.layout.positions.get(rows[0].key).h;
  assert.equal(base,54);
  const expanded=f.render({expanded:new Set(rows.flatMap(n=>n.inlineCalls.map(c=>c.key)))});
  for (const v of [view,expanded]) {
    for (const n of rows.slice(1)) {
      const box=v.layout.positions.get(n.key);
      assert.equal(box.h-n.inlineCalls.length*22,base,'the entire text row must stay above every action');
    }
    verify_wires(v);
  }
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
  for (const n of rendered.data.nodes.values()) {
    const box=rendered.layout.positions.get(n.key);
    const actions=n.inlineCalls.filter(c=>c.state!=='unresolved').length+Number(!!n.inlineBlock);
    assert.ok(box.h>=40+(actions>1?22*actions:0));
  }
  for (const p of rendered.layout.pairs.values()) {
    assert.ok(p.d.startsWith('M ') && p.box.x>=0 && p.box.x+p.box.w<=rendered.layout.w && p.box.y+p.box.h<=rendered.layout.h);
  }
  assert.equal(rendered.layout.positions.size,rendered.data.nodes.size);
  assert.ok(rendered.data.edges.every(e=>e.kind!=='function-body'));
});

function center(box) {return box.x+box.w/2;}

// Check the rendered SVG orthogonal segments, not just the semantic link endpoints.
function verify_wires(view) {
  const {positions,pairs,w,h}=view.layout;
  for (const [key,pair] of pairs) {
    const {box,d}=pair;
    assert.ok(box.x>=0 && box.y>=0 && box.x+box.w<=w && box.y+box.h<=h,key);
    const tokens=d.split(' ');
    assert.equal(tokens.shift(),'M',key);
    let x=Number(tokens.shift()),y=Number(tokens.shift());
    while (tokens.length) {
      const op=tokens.shift(),v=Number(tokens.shift());
      assert.ok((op==='H' || op==='V') && Number.isFinite(v),key);
      const tx=op==='H'?v:x,ty=op==='V'?v:y;
      for (const [id,b] of positions) {
        if (id===pair.from || id===pair.to) continue;
        const crosses=Math.min(x,tx)<b.x+b.w && Math.max(x,tx)>b.x &&
          Math.min(y,ty)<b.y+b.h && Math.max(y,ty)>b.y;
        assert.ok(!crosses,key+' crosses '+view.data.nodes.get(id).name);
      }
      x=tx;y=ty;
    }
  }
}

test('switch captions follow the destination legs and stacked labels preserve separate paths',()=>{
  const f=fixture({'main.c':['int main(int n) {',' switch(n) {',' case 1: case 2: return 3;',
    ' case 4: return 5;', ' case 6: return 7;', ' default: return 8;', ' }','}']});
  const {layout,data}=f.render();
  const arms=[...layout.pairs.values()].filter(pair=>data.nodes.get(pair.from).control==='switch');
  assert.deepEqual(arms.map(pair=>pair.caseCaption),['case 1, 2','','case 4','case 6','default']);
  assert.equal(arms[0].to,arms[1].to);
  assert.notEqual(arms[0].key,arms[1].key);
  for (const arm of arms) {
    const box=layout.positions.get(arm.to),point=arm.captionPoint;
    assert.ok(point.x>center(box) && point.x+(arm.captionWidth ?? 0)<=box.x+box.w);
    assert.ok(point.y<box.y && point.y>=box.y-15);
  }
});

test('hello_world has one vertical spine, opposite decision exits, an actual join, and no path out of while (1)',()=>{
  const f=fixture({'main.c':['int main(void) {',' int value = 0;',' printf("hello");',' value = 10;',
    ' printf("%d",value);',' if (value) { printf("true"); } else { printf("false"); }',' while (1);',' return 0;','}']});
  const view=f.render(),all=[...view.data.nodes.values()],get=name=>all.find(n=>n.name.includes(name)),
    pos=n=>view.layout.positions.get(n.key),loop=get('while'),test=get('if ('),dead=get('return 0'),yes=get('"true"'),no=get('"false"');
  const mainX=center(pos(test));
  for (const n of [all[0],get('int value'),get('hello'),get('value = 10'),get('"%d"'),loop,dead]) assert.equal(center(pos(n)),mainX);
  assert.ok(center(pos(yes))<mainX && center(pos(no))>mainX);
  assert.equal(pos(yes).y,pos(no).y);assert.ok(pos(loop).y>pos(no).y+pos(no).h);
  const pairs=[...view.layout.pairs.values()],edges=from=>pairs.filter(p=>p.from===from.key);
  assert.deepEqual(edges(test).map(p=>p.to),[yes.key,no.key]);
  for (const [dest,port] of [[yes,pos(test).x],[no,pos(test).x+pos(test).w]]) {
    const p=edges(test).find(e=>e.to===dest.key);
    assert.ok(p.d.startsWith('M '+port+' '+(pos(test).y+pos(test).h/2)+' H '));
    assert.ok((p.captionPoint.x-port)*(center(pos(dest))-port)>0);
  }
  assert.deepEqual(edges(yes).map(p=>p.to),[loop.key]);assert.deepEqual(edges(no).map(p=>p.to),[loop.key]);
  assert.deepEqual(edges(yes)[0].mergePoint,edges(no)[0].mergePoint);
  assert.equal(edges(yes)[0].mergePoint.x,mainX);
  assert.deepEqual(edges(loop).map(p=>[p.to,p.links[0].role]),[[loop.key,'back']]);
  assert.ok(dead.unreachable && pos(dead).startsUnreachable);
  const folded=f.render({collapsedBlocks:new Set([test.inlineBlock.key])});
  const summaries=[...folded.data.nodes.values()].filter(n=>n.inlineFold);
  assert.equal(folded.layout.positions.get(summaries[0].key).y,folded.layout.positions.get(summaries[1].key).y);
  verify_wires(view);verify_wires(folded);
});

test('nested decision lanes, early return, goto and in-place callees keep source-level transfers clear of other shapes',()=>{
  const f=fixture({'main.c':['int main(int x) {',' if (x) {','  if (x>1) x = work(x);',
    '  else { ++x; if (x>4) goto finish; }',' } else {','  x = -x;','  if (x>8) return 1;',
    ' }',' while (x>0) { if (x==5) break; --x; }','finish: return x;','}'],
    'worker.c':['int work(int x) {',' if (x<10) return 0; else return 1;','}']});
  const call=allCalls(f.render().data)[0],view=f.render({expanded:new Set([call.key])});
  verify_wires(view);
  const n=[...view.data.nodes.values()].find(n=>n.name==='return 1;' && n.row.path==='main.c');
  assert.deepEqual(view.data.edges.filter(e=>e.from===n.key).map(e=>view.data.nodes.get(e.to).kind),['end']);
});

test('watch startup keeps both successful guard checks vertical and routes the macro past them locally',()=>{
  const f=fixture({'main.c':['int main(void) {','#ifdef SAMPLE_QUEUE',' int queue_rc = bind_queue();',
    ' if (queue_rc) {','  report_queue();','  return queue_rc;',' }','#endif',' if (!attach()) {',
    '  report_attach();','  return -12;',' }',' enable();',' render_watch();',' return 0;','}']});
  const verify=(view,folded=false)=>{
    const steps=[...view.data.nodes.values()],get=name=>steps.find(n=>n.name===name);
    const box=n=>view.layout.positions.get(n.key);
    const pairs=[...view.layout.pairs.values()],from=(src,label)=>pairs.find(p=>p.from===src.key && p.links[0].label===label);
    const queue=get('if (queue_rc)'),attach=get('if (!attach())'),gate=get('#ifdef SAMPLE_QUEUE'),x=center(box(gate));
    for (const [guard,success,body] of [[queue,attach,'report_queue();'],[attach,get('enable();'),'report_attach();']]) {
      assert.equal(center(box(guard)),x);assert.equal(center(box(success)),x);
      const straight=from(guard,'no'),early=from(guard,'yes');
      assert.equal(straight.to,success.key);
      assert.match(straight.d,new RegExp('^M '+x+' '+(box(guard).y+box(guard).h)+'(?: V [\\d.]+)+$'));
      const error=view.data.nodes.get(early.to);
      if (folded && guard===queue) assert.equal(error.inlineFold.arm,'yes');
      else assert.equal(error.name,body);
      assert.ok(box(error).x+box(error).w<x,'the early-exit block leaves the entire continuation clear');
      assert.ok(early.d.startsWith('M '+box(guard).x+' '+(box(guard).y+box(guard).h/2)+' H '));
    }
    const bypass=from(gate,'no');
    assert.equal(bypass.to,attach.key);
    const port=box(gate).x+box(gate).w;
    assert.ok(bypass.d.startsWith('M '+port+' '+(box(gate).y+box(gate).h/2)+' H '));
    assert.ok(bypass.captionPoint.x>port && bypass.captionPoint.x<x+box(gate).w);
    verify_wires(view);
    const segments=pairs.filter(p=>view.data.nodes.get(p.to).kind!=='end').flatMap(pair=>{
      const [,sx,sy,...commands]=pair.d.split(' ');
      const result=[];let px=Number(sx),py=Number(sy);
      for (let i=0;i<commands.length;i+=2) {
        const horizontal=commands[i]==='H',value=Number(commands[i+1]);
        const previous=horizontal?px:py;
        result.push({horizontal,fixed:horizontal?py:px,lo:Math.min(previous,value),hi:Math.max(previous,value)});
        if (horizontal) px=value;else py=value;
      }
      return result;
    });
    const inside=(value,seg)=>seg.lo<value && value<seg.hi;
    for (const h of segments.filter(s=>s.horizontal)) {
      assert.ok(!segments.some(v=>!v.horizontal && inside(v.fixed,h) && inside(h.fixed,v)),'no unrelated path crosses at a right angle');
    }
  };
  const initial=f.render();verify(initial);
  const queue=[...initial.data.nodes.values()].find(n=>n.name==='if (queue_rc)');
  verify(f.render({collapsedBlocks:new Set([queue.inlineBlock.key])}),true);
});

test('an else that returns uses the opposite side and keeps the continuing true arm on the spine',()=>{
  const f=fixture({'main.c':['int main(int ok) {',' if (ok) { prepare(); } else { report(); return 1; }',' finish(); return 0;','}']});
  const view=f.render(),node=name=>[...view.data.nodes.values()].find(n=>n.name===name);
  const at=name=>view.layout.positions.get(node(name).key),spine=center(at('if (ok)'));
  assert.equal(center(at('prepare();')),spine);assert.equal(center(at('finish();')),spine);
  assert.ok(at('report();').x>spine);assert.equal(center(at('return 1;')),center(at('report();')));
  verify_wires(view);
});

test('nested optional blocks reserve local bypass lanes on the less crowded side',()=>{
  const f=fixture({'main.c':['int main(void) {','#ifdef BOARD',' if (ready()) {','  if (sample()) record();',' }',
    '#endif',' publish();',' return 0;','}']});
  const view=f.render(),rows=[...view.data.nodes.values()];
  const node=name=>rows.find(n=>n.name===name),box=name=>view.layout.positions.get(node(name).key);
  const skip=name=>[...view.layout.pairs.values()].find(p=>p.from===node(name).key && p.links[0].label==='no');
  const spine=center(box('publish();')),lanes=new Set(),sides=new Set();
  for (const name of ['#ifdef BOARD','if (ready())','if (sample())']) {
    assert.equal(center(box(name)),spine);
    const edge=skip(name);assert.equal(edge.to,node('publish();').key);
    const side=edge.d.match(/ H ([\d.]+) V /);assert.ok(side,edge.d);
    lanes.add(Number(side[1]));sides.add(Math.sign(Number(side[1])-spine));
  }
  assert.equal(lanes.size,3,'overlapping skips have separate vertical lanes');
  assert.equal(sides.size,2,'reserve both sides of the decisions when one side is occupied');
  verify_wires(view);
});

test('the two task-destroy guards feed independent peer returns and one shared exit arrow',()=>{
  const view=fixture({'main.cpp':['int main(int *task) {',' if (!task) return -EINVAL;',
    ' if (dispatching) return -EBUSY;',' task->Deinit();',' delete task;',' return 0;','}']}).render();
  const {positions,pairs,returnBuses}=view.layout;
  const node=name=>nodesOf(view.data,name)[0],box=name=>positions.get(node(name).key);
  const [bus]=returnBuses,order=['return -EINVAL;','return 0;','return -EBUSY;'];
  assert.equal(returnBuses.length,1);assert.equal(bus.stems.length,3);
  assert.equal(new Set(order.map(s=>box(s).y)).size,1);
  assert.ok(center(box(order[0]))<center(box(order[1])) && center(box(order[1]))<center(box(order[2])));
  const spine=center(box(order[1]));
  for (const name of ['if (!task)','if (dispatching)','task->Deinit();','delete task;','Exit'])
    assert.equal(center(box(name)),spine);
  const dest=(name,label)=>[...pairs.values()].find(p=>p.from===node(name).key && p.links[0].label===label);
  assert.equal(dest('if (!task)','no').to,node('if (dispatching)').key);
  assert.equal(dest('if (dispatching)','no').to,node('task->Deinit();').key);
  for (const [guard,ret,sign] of [['if (!task)',order[0],-1],['if (dispatching)',order[2],1]]) {
    const wire=dest(guard,'yes'),g=box(guard),r=box(ret);
    assert.equal(wire.to,node(ret).key);
    assert.equal(wire.d,'M '+(spine+sign*g.w/2)+' '+(g.y+g.h/2)+' H '+center(r)+' V '+r.y);
  }
  for (const key of bus.stems) {
    const p=pairs.get(key),b=positions.get(p.from);
    assert.equal(p.to,bus.to);assert.equal(p.links[0].row.step,p.from);
    assert.equal(p.d,'M '+center(b)+' '+(b.y+b.h)+' V '+bus.join.y);
    assert.deepEqual(p.returnJoin,{x:center(b),y:bus.join.y});
    assert.equal(view.data.nodes.get(p.from).localExit,undefined);
  }
  assert.equal(bus.railD,'M '+center(box(order[0]))+' '+bus.join.y+' H '+center(box(order[2])));
  assert.equal(bus.d,'M '+spine+' '+bus.join.y+' V '+box('Exit').y);
  verify_wires(view);
});

test('a guard before nested flash operations reaches its peer return on its own side',()=>{
  const view=fixture({'main.c':[
    'int main(struct region *region, unsigned block) {',
    ' if (!in_region(region, block)) return -ERANGE;',
    ' k_mutex_lock(&fmc_lock, K_FOREVER);',
    ' int rc = prepare_write(block);',
    ' if (rc == 1) { rc = 0; } else if (!rc) {',
    '  rc = write_enable();',
    '  if (!rc) {',
    '   sys_write8(0, BUFFER);',
    '   sys_write8(0, BUFFER + 1);',
    '   rc = load_and_execute(block * HI3322_NAND_BLOCK_PAGES, HI3322_NAND_PAGE_SIZE, 2);',
    '  }',
    '  if (!rc) { rc = bad_locked(block); rc = rc == 1 ? 0 : (rc < 0 ? rc : -EIO); }',
    ' }',
    ' k_mutex_unlock(&fmc_lock);',
    ' return rc;',
    '}'
  ]}).render();
  const {positions,pairs,returnBuses}=view.layout,node=name=>nodesOf(view.data,name)[0];
  const guard=node('if (!in_region(region, block))'),error=node('return -ERANGE;');
  const g=positions.get(guard.key),r=positions.get(error.key);
  const branch=label=>[...pairs.values()].find(p=>p.from===guard.key && p.links[0].label===label);
  assert.equal(branch('yes').to,error.key);
  assert.equal(branch('no').to,node('k_mutex_lock(&fmc_lock, K_FOREVER);').key);
  assert.ok(center(r)<g.x);
  assert.equal(branch('yes').d,'M '+g.x+' '+(g.y+g.h/2)+' H '+center(r)+' V '+r.y);
  assert.doesNotMatch(branch('no').d,/ H /);
  assert.equal(r.y,positions.get(node('return rc;').key).y);
  assert.equal(returnBuses.length,1);
  verify_wires(view);
});

test('opening two instances of a callee produces two independent rows of return alternatives',()=>{
  const f=fixture({'main.c':['int main(int n) {',' return work(n) + work(0);','}'],
    'worker.c':['int work(int n) {',' if(n) return -1;',' return 0;','}']});
  const expanded=new Set(allCalls(f.render().data).map(c=>c.key));
  const view=f.render({expanded}),{returnBuses,pairs,positions}=view.layout;
  assert.equal(returnBuses.length,2);assert.notEqual(returnBuses[0].to,returnBuses[1].to);
  assert.deepEqual(returnBuses.map(b=>b.stems.length),[2,2]);
  for (const b of returnBuses) {
    const to=view.data.nodes.get(b.to),nodes=b.stems.map(key=>view.data.nodes.get(pairs.get(key).from));
    assert.ok(nodes.every(n=>n.instance===to.instance && n.row.path==='worker.c'));
    assert.equal(positions.get(nodes[0].key).y,positions.get(nodes[1].key).y);
  }
  verify_wires(view);
});

test('wide, dead, folded and implicit exits keep each source alternative and its reachability',()=>{
  const guards=Array.from({length:4},(_,i)=>' if(n=='+i+') return '+i+';');
  const many=fixture({'main.c':['int main(int n){',...guards,' return -1;','}']}).render();
  assert.equal(many.layout.returnBuses.length,0);
  const returns=[...many.data.nodes.values()].filter(n=>n.control==='return');
  assert.equal(returns.length,5);
  assert.ok(returns.every(n=>many.layout.positions.has(n.key)));
  for (const n of returns) {
    const edge=many.data.edges.find(e=>e.from===n.key && e.label==='return');
    assert.ok(edge && (n.localExit===edge.to || [...many.layout.pairs.values()].some(p=>p.from===n.key && p.to===edge.to)));
  }
  const small=fixture({'main.c':['int main(int n){',...guards.slice(0,3),' return -1;','}']}).render();
  assert.equal(small.layout.returnBuses[0].stems.length,4);
  const dead=fixture({'main.c':['int main(int n){',' if(n) return 1;',' return 0;',' return -1;','}']}).render();
  assert.equal(dead.layout.returnBuses.length,0);
  assert.ok(nodesOf(dead.data,'return -1;')[0].unreachable);
  const inferred=fixture({'main.c':['int main(int n){',' if(n>0) return 1;',' if(n<0) return -1;','}']}).render();
  assert.equal(inferred.layout.returnBuses.length,0);
  assert.ok(inferred.data.edges.some(e=>e.label==='no' && inferred.data.nodes.get(e.to).kind==='end'));
  const f=fixture({'main.c':['int main(int n){',' if(n) return 1;',' return 0;','}']});
  const branch=nodesOf(f.render().data,'if(n)')[0];
  const folded=f.render({collapsedBlocks:new Set([branch.inlineBlock.key])});
  assert.equal(folded.layout.returnBuses.length,0);
  assert.ok(folded.data.edges.some(e=>e.kind==='folded-flow' && e.label==='return' &&
    e.originalName==='return 1;' && e.originalUnreachable===false));
  for (const view of [small,many,dead,inferred,folded]) verify_wires(view);
});

test('returns within a search loop stay local if collecting them would cross the loop wires',()=>{
  const f=fixture({'main.c':['int main(int n){',' if (n < 0) return 0;',
    ' for (int i=0; i<n; ++i) {','  if (invalid(i)) return 0;','  if (match(i)) return 1;',' }',
    ' return 0;','}']});
  const view=f.render(),sources=[...view.data.nodes.values()].filter(n=>n.control==='return');
  assert.equal(sources.length,4);assert.equal(view.layout.returnBuses.length,0);
  assert.equal(new Set(sources.map(n=>view.layout.positions.get(n.key).y)).size,4);
  assert.ok(view.data.edges.some(e=>e.role==='back'));
  for (const n of sources) assert.ok(view.data.edges.some(e=>e.from===n.key && e.label==='return'));
  verify_wires(view);
});
