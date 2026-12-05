'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {index_object_file}=require('../extension/source_object_index');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');
const {activity,communication,plantuml}=require('../extension/media/threadStudio/source_uml_model');
const pipeline=require('./helpers/panorama_fixture');

class Uri {
  constructor(path) {this.scheme='file';this.authority='';this.path=path;}
  with({path}) {return new Uri(path);}
  toString() {return 'file://'+this.path;}
}

function project(sources,rootFiles=Object.keys(sources)) {
  const files=Object.entries(sources).map(([path,text])=>{
    const {graph}=inspect_buffer(path,text,{unlimited:true});
    graph.includes=direct_includes(text);
    return {path,text,graph,uri:new Uri('/app/'+path),applicationRoot:rootFiles.includes(path),
      object_index:index_object_file(text,graph,path)};
  });
  return build_project_flow(files);
}

test('activity preserves switch arms, goto label and source positions without creating a reachable exit',()=>{
  const text=['void poll(int channel) {','retry:','  switch (channel) {',
    '  case 1: reset(); goto retry;', '  default: break;','  }','  while (1) service();','  return;','}'].join('\n');
  const source=project({'poll.c':text}),fn=source.functions[0];
  const cfg=function_flow(text,source.locations.get(fn.id).row);
  const diagram=activity(fn,cfg);
  assert.equal(diagram.nodes.size,cfg.nodes.length);
  assert.deepEqual(diagram.edges.map(({from,to,role,label})=>[from,to,role,label]),cfg.edges.map(({from,to,role,label})=>[from,to,role,label]));
  const step=control=>[...diagram.nodes.values()].find(node=>node.control===control);
  const go=step('goto'),label=step('label'),ret=step('return'),loop=step('while');
  assert.equal(go.row.step,go.key);
  assert.deepEqual([go.row.id,go.row.path,go.row.line,go.row.column],[fn.id,'poll.c',4,19]);
  assert.ok(diagram.edges.some(e=>e.from===go.key && e.to===label.key && e.detail==='goto retry'));
  assert.ok(ret.unreachable);
  assert.ok(!diagram.edges.some(e=>e.from===loop.key && e.to===ret.key));
  assert.ok(diagram.edges.some(e=>e.role==='back' && e.detail==='Loop back'));
  const puml=plantuml(diagram);
  assert.match(puml,/<<choice>>/);
  assert.match(puml,/goto retry/);
  assert.match(puml,/case 1/);
  assert.match(puml,/Unreachable from function entry/);
  assert.equal((puml.match(/^N\d+ --> N\d+/gm) || []).length,cfg.edges.filter(edge=>edge.from!==ret.key).length);
  assert.equal((puml.match(/<<end>>/g) || []).length,1);
  assert.match(puml,/note right of N\d+ : return;\\nL8:3/);
  assert.equal(activity(fn,{issue:'conditional'}),undefined);
});

test('communication keeps the cross-file IRQ → queue → worker path and omits unrelated dependencies',()=>{
  const model=project({...pipeline,'unused.c':'void unrelated(void) { bogus(); }'},['main.c']);
  const out=communication(model);
  const find=(name,kind)=>[...out.nodes.values()].find(n=>n.name===name && n.kind===kind)?.key;
  const worker=find('worker','fn'),reader=find('read_sample','fn'),queue=find('samples','object');
  const irq=find('adc_isr','fn'),registered=out.edges.find(e=>e.kind==='irq' && e.to===irq).from;
  const edge=(from,to,kind)=>out.edges.find(e=>e.from===from && e.to===to && e.kind===kind);
  assert.equal(find('unrelated','fn'),undefined);
  assert.ok(edge(registered,irq,'irq'));
  assert.equal(edge(irq,queue,'io').row.name,'k_msgq_put');
  assert.equal(edge(queue,reader,'io').row.name,'k_msgq_get');
  assert.ok(edge(worker,reader,'call'));
  assert.ok(edge(find('consumer','task'),worker,'entry'));
  assert.ok(out.handoffs(registered).some(ids=>ids.includes(queue) && ids.includes(worker)));
  assert.ok(plantuml(out).includes('<<task>>'));
});

test('UML shows coincident IRQ registrations without a direction while keeping handler bindings directed',()=>{
  const row={path:'irq.c',line:10},node={kind:'irq',key:1,name:'IRQ 7',row};
  const nodes=new Map([[1,node],[2,{...node,key:2}],[3,{...node,key:3,kind:'fn',name:'interrupt'}]]);
  const edges=[{from:1,to:2,kind:'overlap',row,detail:'Repeated IRQ'},{from:1,to:3,kind:'irq',row,detail:'ISR'}];
  const result=plantuml({type:'communication',nodes,edges,title:'IRQs'});
  assert.match(result,/N1 \.\. N2 : Repeated IRQ/);
  assert.match(result,/N1 --> N3 : ISR/);
});

test('repeated static calls remain separate messages with guards and source positions even on one line',()=>{
  const model=project({'app.c':['void sink(int n) {}','int main(void) {',
    '  if (ready()) { sink(1); sink(2); }','  return 0;','}'].join('\n')});
  const out=communication(model),calls=out.edges.filter(e=>e.row.name==='sink');
  assert.deepEqual(calls.map(e=>[e.row.line,e.row.column,e.row.args]),[[3,17,'1'],[3,26,'2']]);
  assert.ok(calls.every(e=>e.from===out.entry && out.nodes.get(e.to).name==='sink'));
  assert.equal(calls[0].to,calls[1].to);
  assert.deepEqual(calls.map(e=>e.detail),['sink(1)','sink(2)']);
  assert.ok(out.edges.some(e=>e.row.name==='ready' && out.nodes.get(e.to).kind==='ref'));
  const puml=plantuml(out);
  for (const call of calls) assert.ok(puml.includes('sink('+call.row.args+')'));
  assert.ok(puml.includes('if (ready()) · true'));
  assert.doesNotMatch(puml,/participant|autonumber|@startsequence/);
});

test('source and paths cannot add PlantUML directives, preprocessors or link markup',()=>{
  const file='a"\n@enduml\n!include http://x.puml\n[[link]].c';
  const text='void main(void) { log("%getenv(secret) [[link]] <img:file>"); }';
  const model=project({[file]:text}),fn=model.functions[0];
  for (const diagram of [communication(model),activity(fn,function_flow(text,model.locations.get(fn.id).row))]) {
    const puml=plantuml(diagram);
    assert.equal(puml.match(/^@enduml$/gm).length,1);
    assert.doesNotMatch(puml,/!include|%getenv|\[\[|<img:/);
    assert.match(puml,/<U\+0022>/);
  }
});

