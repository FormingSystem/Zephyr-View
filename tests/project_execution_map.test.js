'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');
require('../extension/media/threadStudio/project_panorama_layout');
require('../extension/media/threadStudio/project_panorama_model');
require('../extension/media/threadStudio/project_execution_map');
const {compose,keyForRelation}=ZephyrProjectExecutionMap;
const t=(_,en)=>en;

function project_fixture() {
  const files=['main.c','task.c'].map(path=>({uri:'file:///'+path,path,applicationRoot:true}));
  // Two real source locations have a single callee; it in turn calls main.
  const calls=files.map((f,i)=>({uri:f.uri,path:f.path,line:2,column:0,end:7,id:i,name:i?'worker':'main',calls:[]}));
  for (const [i,line] of [3,4].entries()) calls[0].calls.push({...files[0],id:2+i,name:'worker',line,column:4,targets:[1],direction:'call'});
  calls[1].calls.push({...files[1],id:4,name:'main',line:3,column:4,targets:[0],direction:'call'});
  const graph=ZephyrPanoramaModel({files,functions:calls},t);
  return ZephyrPanoramaModel.conditional_paths(ZephyrPanoramaModel.application(graph,()=>true),t);
}

function control_fixture() {
  const source=['int main(int x) {','  while (x) {','    if (x < 0) goto out;','    else worker();',
    '    --x;','  }','out: return 0;','}'].join('\n');
  const definition=inspect_buffer('main.c',source).graph.symbols.find(node=>node.name==='main');
  const graph=function_flow(source,definition);
  const file={uri:'file:///main.c',path:'main.c',nodes:[]};
  const nodes=new Map();
  for (const item of graph.nodes) {
    const node={...item,key:item.id,file,row:{uri:file.uri,path:file.path,step:item.id,line:item.line,column:item.column}};
    nodes.set(node.key,node);
    file.nodes.push(node);
  }
  return {nodes,entry:graph.entry,groups:new Map([[file.uri,file]]),
    edges:graph.edges.map(edge=>({...edge,kind:'flow',row:nodes.get(edge.from).row}))};
}

test('one canvas retains if/else, loop and goto edges alongside separate repeated cross-file calls',()=>{
  const project=project_fixture(),control=control_fixture();
  const relations=ZephyrPanoramaLayout(project,true,0),cfg=ZephyrPanoramaLayout(control,true,control.entry,true);
  const entryNeighbors=[...cfg.adjacent.get(control.entry)];
  const {data,layout}=compose(project,relations,control,cfg,0,control.entry);
  const main=keyForRelation(0),worker=keyForRelation(1);
  assert.equal(data.nodes.size,control.nodes.size+project.nodes.size);
  assert.equal(layout.pairs.size,cfg.pairs.size+relations.pairs.size+1);
  const connectors=data.edges.filter(e=>e.kind==='function-body');
  assert.deepEqual(connectors,[{from:main,to:control.entry,kind:'function-body',row:project.nodes.get(0).row,detail:''}]);
  assert.ok(layout.adjacent.get(main).some(([to,dir])=>to===control.entry && dir===1));
  const step=kind=>[...control.nodes.values()].find(node=>node.control===kind).key;
  const from=key=>data.edges.filter(e=>e.from===key && e.kind==='flow');
  assert.deepEqual(from(step('if')).map(e=>e.label).sort(),['no','yes']);
  assert.deepEqual(from(step('goto')).map(e=>e.to),[step('label')]);
  assert.ok(data.edges.some(e=>e.to===step('while') && e.role==='back'));
  for (const [id,pair] of cfg.pairs) assert.equal(layout.pairs.get(id),pair);
  assert.deepEqual(cfg.adjacent.get(control.entry),entryNeighbors);
  const group=data.groups.get('file:///main.c');
  assert.ok(group.document.applicationRoot);
  assert.ok(group.nodes.includes(data.nodes.get(main)) && group.nodes.includes(data.nodes.get(control.entry)));
  assert.equal(data.nodes.get(main).relationKey,0);
  const sites=[...data.nodes.values()].filter(n=>n.kind==='site');
  assert.deepEqual(sites.map(n=>[n.row.line,n.target]),[[3,worker],[4,worker]]);
  assert.equal(data.edges.filter(e=>e.from===worker && e.to===main && e.kind==='call').length,1);
  // Project cards and hit boxes move together. The local SVG math for curves and text still agrees.
  const dx=layout.relationBounds.x;
  assert.ok(layout.positions.get(main).x>=layout.controlBounds.w);
  for (const p of relations.pairs.values()) {
    const k=JSON.stringify([keyForRelation(p.from),keyForRelation(p.to),p.kind]),mapped=layout.pairs.get(k);
    assert.equal(mapped.d,p.d);
    assert.deepEqual(mapped.translate,{x:dx,y:0});
    assert.deepEqual(mapped.box,{...p.box,x:p.box.x+dx});
    assert.deepEqual(mapped.links.map(e=>e.row),p.links.map(e=>e.row));
    assert.ok(mapped.links.every(link=>data.edges.includes(link)));
  }
});

test('handoff handles stay in the relationship namespace and never cross missing endpoints',()=>{
  const project=project_fixture(),control=control_fixture(),queries=[];
  project.handoffs=id=>{queries.push(id);return [[id,1],[id,'absent']];};
  const {data}=compose(project,ZephyrPanoramaLayout(project,true,0),control,ZephyrPanoramaLayout(control,true,control.entry,true),0,control.entry);
  assert.deepEqual(data.handoffs(keyForRelation(0)),[[keyForRelation(0),keyForRelation(1)]]);
  assert.deepEqual(data.handoffs(control.entry),[]);
  assert.deepEqual(queries,[0]);
  assert.notEqual(keyForRelation(0),keyForRelation('0'));
});

test('missing owner, empty relationships or empty CFG produce only evidenced edges',()=>{
  const project=project_fixture(),empty={nodes:new Map(),groups:new Map(),edges:[]};
  const control=control_fixture(),relations=ZephyrPanoramaLayout(project,true,0),cfg=ZephyrPanoramaLayout(control,true,control.entry,true);
  const blank=ZephyrPanoramaLayout(empty,true);
  for (const [data,relLayout,body,flowLayout,id] of [[empty,blank,control,cfg,0],[project,relations,empty,blank,0],
    [project,relations,control,cfg,99]]) {
    const result=compose(data,relLayout,body,flowLayout,id,control.entry);
    assert.ok(result.data.edges.every(edge=>edge.kind!=='function-body'));
    assert.equal(result.layout.positions.size,relLayout.positions.size+flowLayout.positions.size);
    if (!body.nodes.size) assert.deepEqual(result.layout.positions.get(keyForRelation(0)),relations.positions.get(0));
  }
});

test('project relationship outline keeps both call sites below their condition and cross-file definitions separate',()=>{
  const branch=(id,arm,line)=>({id,name:'worker',direction:'call',targets:[1],uri:'file:///main.c',path:'main.c',line,column:4,
    guards:[{id:7,label:'if (ready)',kind:'runtime',line:2,column:2,branch:arm}]});
  const functions=[
    {id:0,name:'main',uri:'file:///main.c',path:'main.c',line:1,column:4,calls:[branch(12,'false',6),branch(10,'true',3)]},
    {id:1,name:'worker',uri:'file:///worker.c',path:'worker.c',line:1,column:4,calls:[]}
  ];
  const data=ZephyrPanoramaModel.conditional_paths(ZephyrPanoramaModel({functions},t),t);
  const layout=ZephyrPanoramaLayout(data,true,0,false,true);
  const at=key=>layout.positions.get(key),condition=at('guard:0:7'),yes=at('site:10'),no=at('site:12');
  assert.ok(condition.y>=at(0).y+at(0).h);
  assert.ok(yes.y>=condition.y+condition.h && no.y>=yes.y+yes.h);
  assert.equal(yes.x-condition.x,20);
  assert.deepEqual([yes.x,yes.branch,no.branch],[no.x,'true','false']);
  assert.ok(at(1).x>no.x+no.w);
  assert.deepEqual([...layout.pairs.values()].filter(p=>p.to===1).map(p=>p.links[0].row.line).sort(),[3,6]);
  assert.equal(layout.positions.size,data.nodes.size);
});
