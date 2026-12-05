'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {studio_project_flow,build_project_flow}=require('../extension/studio_project_flow');

// The coordinator runs through its normal mount and message entry points. Only the DOM, camera
// and native editor are substituted here. The index, host authorization, hashes and CFG are real.
function element() {
  return {children:[],value:'',setAttribute(){},removeAttribute(){},addEventListener(){},
    append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;}};
}
global.ThreadStudioUI={el:element,button:element,toolIcon:()=>''};
global.ZephyrProjectFunctionGraph={mount:()=>({root:element(),set_model(){},set_owner(){},follow(){}})};
global.ZephyrProjectExecutionMap={keyForRelation:id=>'relation:'+id};
global.ZephyrProjectPanorama={mount:options=>({...options,root:element(),info:element(),bookmark(){},
  clear(){this.data=undefined;},select(key){this.selected=key;},
  control(graph,fn){
    this.main=graph.entry;this.selected=graph.entry;
    this.data={nodes:new Map([[ZephyrProjectExecutionMap.keyForRelation(fn.id),{row:fn}]]),edges:[]};
  }})};
require('../extension/media/threadStudio/project_flow');

function fixture() {
  const sources={
    'main.c':'int main(void) {\n  work(1); work(2); other();\n  unknown(); return 0;\n}',
    'work.c':'void work(int n) {\n  leaf(n); main(); work(n);\n}',
    'other.c':'void other(void) { return; }',
    'leaf.c':'void leaf(int value) {\n  if (value) return;\n}'
  };
  const files=Object.entries(sources).map(([path,text])=>({
    uri:{path:'/app/'+path,scheme:'file',authority:'',with(parts){return {...this,...parts};},toString(){return 'file://'+this.path;}},path,
    graph:inspect_buffer(path,text).graph,digest:createHash('sha256').update(text).digest('hex')
  }));
  const {locations,...project}=build_project_flow(files);
  const model={...project,status:'ready',revision:1},requests=[],responses=[],opened=[];
  const view=ZephyrProjectFlow.mount({t:(_,en)=>en,history:{visit(){}},send:(op,msg)=>requests.push({op,...msg})});
  const host=Object.assign(Object.create(studio_project_flow.prototype),{revision:1,serial:1,locations,
    api:{workspace:{isTrusted:true,openTextDocument:async uri=>({uri,getText:()=>sources[uri.path.slice(5)]})}},
    sources:{catalog:{authorized:()=>true},reveal_document:(doc,line,_,column)=>opened.push([doc.uri.path,line,column])},
    send:message=>responses.push(message)});
  view.update(model);view.present_path(element());
  const answer=async request=>{
    await host.control_flow(request);
    const message=responses.findLast(m=>m.request===request.request && m.revision===request.revision);
    assert.ok(message,'host replied to the indexed function request');return message;
  };
  return {view,host,model,requests,opened,sources,answer,calls:view.control.inlineCalls,
    fn:Object.fromEntries(project.functions.map(f=>[f.name,f]))};
}

test('sibling calls share a parse, keep independent instances and accept child responses in either order',async()=>{
  const {view,calls,model,requests,answer,fn}=fixture();
  assert.equal(view.receive_control(await answer(requests[0])),true);
  const [first,second,other,missing]=fn.main.calls;
  assert.equal(calls.toggle([],missing),false);
  assert.equal(calls.toggle([],{...first,targets:[fn.other.id]}),false);
  assert.equal(calls.toggle([],first),true);assert.equal(calls.toggle([],second),true);
  assert.equal(calls.toggle([],other),true);
  assert.deepEqual(requests.map(({id})=>id),[fn.main.id,fn.work.id,fn.other.id]);
  const [workReply,otherReply]=await Promise.all(requests.slice(1).map(answer));
  view.receive_control({...workReply,request:otherReply.request});
  assert.equal(calls.get([first.id]).status,'loading');
  assert.equal(view.receive_control(otherReply),false);
  assert.equal(calls.get([other.id]).status,'ready');
  assert.equal(calls.get([second.id]).status,'loading');
  assert.equal(view.receive_control(workReply),false);
  assert.equal(calls.get([first.id]).graph,calls.get([second.id]).graph);
  const [leaf,mutual,self]=fn.work.calls;
  assert.equal(calls.toggle([first.id],mutual),false);assert.equal(calls.toggle([first.id],self),false);
  assert.equal(calls.toggle([first.id],other),false);
  assert.equal(calls.toggle([second.id],leaf),true);
  const leafReply=await answer(requests.at(-1));view.receive_control(leafReply);
  assert.deepEqual(calls.get([second.id,leaf.id]).graph.nodes.map(n=>n.kind),leafReply.graph.nodes.map(n=>n.kind));
  calls.toggle([],first);
  assert.ok(!calls.get([first.id]) && calls.get([second.id,leaf.id]));
  calls.toggle([],second);assert.ok(!calls.get([second.id,leaf.id]));
  calls.toggle([],first);assert.equal(requests.length,4);
  assert.equal(view.selected,fn.main.id);assert.equal(view.control_request.id,fn.main.id);
  assert.deepEqual([...view.charts.keys()],[fn.main.id]);
  assert.equal(calls.functions.get(fn.work.id),model.functions.find(f=>f.name==='work'));
});

test('cancelled, obsolete and unauthorized child requests cannot redraw an unrelated root or stay loading',async()=>{
  const {view,host,model,calls,requests,answer,fn}=fixture();
  view.receive_control(await answer(requests[0]));
  const [work]=fn.main.calls;
  calls.toggle([],work);const cancelled=await answer(requests.at(-1));
  calls.toggle([],work);calls.toggle([],work);
  let paints=0;view.control.inlineChanged=()=>paints++;
  view.receive_control(cancelled);assert.equal(paints,0);assert.equal(calls.get([work.id]).status,'loading');
  host.sources.catalog.authorized=()=>false;
  const unavailable=await answer(requests.at(-1));view.receive_control(unavailable);
  assert.equal(calls.get([work.id]).status,'error');assert.equal(calls.get([work.id]).graph.issue,'unavailable');
  host.sources.catalog.authorized=()=>true;
  calls.toggle([],work);assert.equal(calls.get([work.id]).status,'loading');
  const late=await answer(requests.at(-1));
  view.update({...structuredClone(model),revision:2});host.serial=host.revision=2;
  view.receive_control(late);assert.equal(calls.entries().length,0);
  view.receive_control(await answer(requests.at(-1)));
  assert.equal(calls.toggle([],work),false,'old menu cannot follow a reused site ID');
  calls.toggle([],calls.functions.get(fn.main.id).calls[0]);const inFlight=await answer(requests.at(-1));
  view.control.details(fn.other,'flow');const root=await answer(requests.at(-1));
  view.receive_control(inFlight);assert.equal(calls.entries().length,0);
  view.receive_control(root);
  assert.equal(view.selected,fn.other.id);
  assert.equal(view.control.selected,ZephyrProjectExecutionMap.keyForRelation(fn.other.id));
});

test('an expanded step reveals its own document and coordinates, keeps the caller focused, and rejects stale text',async()=>{
  const {view,host,calls,requests,answer,sources,opened,fn}=fixture();
  view.receive_control(await answer(requests[0]));
  const [first,second]=fn.main.calls;
  calls.toggle([],first);calls.toggle([],second);view.receive_control(await answer(requests.at(-1)));
  const step=calls.get([second.id]).graph.nodes.find(n=>n.name.includes('leaf'));
  const nodeFor=site=>{
    const row={...fn.work,line:step.line,column:step.column,step:step.id,inlinePath:[site.id]};
    const node={key:'occurrence:'+site.id,row};view.control.data.nodes.set(node.key,node);return node;
  };
  nodeFor(first);const clicked=nodeFor(second);
  const edgeRow={...clicked.row};
  view.control.data.edges.push({row:edgeRow});
  view.control.reveal(edgeRow);const jump=requests.at(-1);
  assert.deepEqual(jump,{op:'flowLocation',revision:1,id:fn.work.id,step:step.id});
  await host.control_flow(jump);assert.deepEqual(opened,[['/app/work.c',2,2]]);
  view.focus_file(fn.work.uri,step.line,step.column);
  assert.equal(view.selected,fn.main.id);assert.equal(view.control.selected,clicked.key);
  view.control.data.nodes.delete(clicked.key);
  view.control.reveal(edgeRow);assert.deepEqual(requests.at(-1),jump,'folded edge opens its original step');
  sources['work.c']='\n'+sources['work.c'];await host.control_flow(jump);
  assert.equal(opened.length,1);
  view.present_path(undefined);assert.equal(calls.entries().length,0);
  const count=requests.length;view.control.reveal(clicked.row);assert.equal(requests.length,count);
});

test('history restores exact ready call instances for the same root and revision without issuing requests',async()=>{
  const {view,calls,requests,answer,model,fn}=fixture();
  view.receive_control(await answer(requests[0]));
  const [first,second,other]=fn.main.calls,leaf=fn.work.calls[0];
  calls.toggle([],second);view.receive_control(await answer(requests.at(-1)));
  calls.toggle([second.id],leaf);view.receive_control(await answer(requests.at(-1)));
  calls.toggle([],other);const late=await answer(requests.at(-1));
  const saved=calls.snapshot();
  view.choose(fn.other.id);assert.equal(calls.restore(saved),false);
  assert.equal(view.receive_control(late),false);
  view.choose(fn.main.id);
  const before=requests.length;assert.equal(calls.restore({}),false);
  assert.equal(calls.restore(saved),true);
  assert.equal(requests.length,before);
  assert.deepEqual(calls.entries().map(e=>e.path),[[second.id],[second.id,leaf.id]]);
  assert.ok(!calls.get([first.id]) && !calls.get([other.id]));
  view.present_path(undefined);assert.equal(calls.restore(saved),false);
  view.present_path(element());view.update({...model,revision:2});
  assert.equal(calls.restore(saved),false);assert.equal(calls.entries().length,0);
});
