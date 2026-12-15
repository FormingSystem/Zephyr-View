'use strict';

const {test}=require('node:test');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {index_object_file}=require('../extension/source_object_index');
const {function_flow}=require('../extension/source_control_flow');
function project(name) {
  const uri=path=>({scheme:'file',path,toString:()=>'file://'+path,with:({path})=>uri(path)});
  const path='main.c',text=['K_SEM_DEFINE(first, 0, 1);','K_SEM_DEFINE(second, 0, 1);','int '+name+';',
    'int main(void) {',' k_sem_take(&first,K_FOREVER);',' k_sem_give(&second);',' return '+name+' + '+name+';', '}'].join('\n');
  const graph=inspect_buffer(path,text).graph;
  graph.object_index=index_object_file(text,graph,path);
  const {locations,...model}=build_project_flow([{path,text,uri:uri('/app/main.c'),graph,applicationRoot:true,inBuild:true}]);
  const control=function_flow(text,locations.get(model.functions[0].id).row);
  return {model:{...model,type:'projectFlow',status:'ready',mode:'database',scanned:1,applicationUri:'file:///app'},control};
}

function exercise([{model:initial},{model:updated},{model:renamed,control}]) {
  const check=(ok,reason)=>{if (!ok) throw Error(reason);};
  const q=s=>document.querySelector(s);
  let error;
  window.addEventListener('error',event=>{error=event.error || Error(event.message);});
  const receive=data=>{window.dispatchEvent(new MessageEvent('message',{data}));if (error) throw error;};
  const button=(root,name)=>[...document.querySelectorAll(root+' button')].find(b=>b.textContent===name);
  const tab=name=>button('.project-views',name).click();
  const selected=()=>q('.concurrency-object strong')?.textContent;
  const last=op=>messages.findLast(m=>m.op===op);
  const uri='file:///app/main.c';
  receive({type:'openProjectStudio',application:'test',trusted:true});
  receive({...initial,revision:1});receive({...updated,revision:2});
  receive({type:'projectLocation',uri,line:6,column:13});
  check(!q('.concurrency-select') && !q('.trace-results li'),'hidden panes skip the initial and replacement indexes');
  tab('Concurrency');
  check(selected()==='second','the source cursor selects the right object on first open');
  q('.concurrency-object').click();
  const pinned=q('.concurrency-object');
  tab('Project panorama');tab('Concurrency');
  check(pinned===q('.concurrency-object') && pinned.getAttribute('aria-pressed')==='true','unchanged revision keeps the pinned card');
  tab('Project panorama');
  receive({...updated,revision:3});
  receive({type:'projectLocation',uri,line:5,column:13});
  check(pinned===q('.concurrency-object') && !q('.trace-results li'),'hidden panels ignore redraws and cursor movements');
  receive({type:'trackAtLocation',uri,line:7,column:9});
  check(q('.trace-heading h2')?.textContent==='total' && last('objectFocus').revision===3,'tracking uses the latest revision');
  check(q('.trace-access-list [aria-current=location]')?.textContent.includes('Read'),'tracked occurrence is selected');
  button('.trace-heading','Rename…').click();
  const input=q('.trace-rename input');
  input.value='count';input.dispatchEvent(new Event('input'));
  button('.trace-rename','Preview rename').click();
  const preview=last('renamePreview');
  receive({...preview,type:'projectObjectRename',phase:'preview',token:'preview',edits:[]});
  button('.trace-rename','Apply rename').click();
  const apply=last('renameApply');
  tab('Project panorama');
  receive({...renamed,revision:4});
  receive({...apply,type:'projectObjectRename',phase:'applied'});
  check(q('.trace-heading h2')?.textContent==='total','a hidden panel waits for activation after rename');
  tab('Object trace');
  check(q('.trace-heading h2')?.textContent==='count' && last('objectFocus').revision===4,'applied rename follows the new declaration');
  tab('Concurrency');
  check(selected()==='first','latest hidden cursor wins across multiple refreshes');
  button('.project-views','Project panorama').click();
  receive({...updated,revision:5});
  receive({type:'projectFlow',status:'restricted'});
  tab('Concurrency');
  check(!q('.concurrency-object') && q('.concurrency-status').textContent.includes('Trust'),'restricted state drops the deferred graph');
  tab('Object trace');
  check(!q('.trace-body').checkVisibility() && !q('.trace-results li'),'a restricted index clears stale object actions');
  receive({...renamed,revision:6});
  check(q('.trace-heading h2')?.textContent==='count' && last('objectFocus').revision===6,'active object selection rehydrates on refresh');
  button('.trace-heading','Concurrency').click();
  check(selected()==='count','cross-view navigation opens the tracked object in a newly hydrated graph');
  receive({...renamed,revision:7});
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true}));
  check(q('.trace-body').checkVisibility() && last('objectFocus').revision===7,'back resolves the object against the newest model');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',altKey:true}));
  check(q('.concurrency-object').checkVisibility() && selected()==='count','forward restores the requested object');
  q('.concurrency-site').click();
  const current=()=>q('.concurrency-occurrence[aria-current]')?.textContent;
  check(current()==='L7:9' && !button('.concurrency-inspector','Look up API'),'tracked data reads are not API calls');
  q('.concurrency-next').click();
  check(current()==='L7:17' && last('objectLocation').revision===7,'walk to the second tracked read in the refreshed graph');
  tab('Project panorama');tab('Concurrency');
  check(current()==='L7:17','temporarily hiding the pane preserves the selected occurrence');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true}));
  check(current()==='L7:9','back walks individual accesses inside a tracked object');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',altKey:true}));
  check(current()==='L7:17','forward restores the exact read, not only the function group');
  const picker=q('.concurrency-select select');
  picker.value=[...picker.options].find(option=>option.text.startsWith('second ·')).value;
  picker.dispatchEvent(new Event('change'));
  check(selected()==='second','a manual selection still works');
  tab('Object trace');
  button('.trace-heading','Concurrency').click();
  check(selected()==='count','the existing picker accepts the tracked object');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true}));
  check(q('.trace-body').checkVisibility() && q('.trace-heading h2').textContent==='count',
    'cross-view back skips the previously visible concurrency object even with a populated picker');
  tab('Project panorama');
  const request=last('controlFlow');
  tab('Call graph');
  receive({...request,type:'projectControlFlow',graph:control});
  const requests=messages.filter(m=>m.op==='controlFlow').length;
  button('.function-modes','Control flow').click();
  check([...document.querySelectorAll('.flow-step')].some(n=>n.checkVisibility() && n.textContent.includes('count')),
    'a control-flow response arriving while hidden paints on the first click');
  check(messages.filter(m=>m.op==='controlFlow').length===requests,'revealing the graph reuses the control-flow response');
}

test('only active studio panes build secondary graphs and lazy selection tracks source and rename revisions',browser_required,t=>
  exercise_webview(t,{scripts:['ui','classDiagram','call_paths','projectCallTree','sourceRelations','resultList','studioToolbar',
    'project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','flowRoutePalette','project_inline_flow',
    'project_panorama_modules','project_panorama','project_function_graph','project_flow','project_concurrency','project_object_trace',
    'source_uml_model','source_uml_view','project_studio'],
    styles:['toolIcons','sourceRelations','classDiagram','project_flow','project_concurrency','project_panorama','project_object_trace','project_studio','project_diagram','flowRouteColors'],
    body:'<main id="project-studio"></main><script>const messages=[];function acquireVsCodeApi(){return {postMessage:m=>messages.push(m),getState:()=>({}),setState(){}};}</script>',
    input:[project('before'),project('total'),project('count')],exercise}));
