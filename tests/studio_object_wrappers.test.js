'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {index_object_file}=require('../extension/source_object_index');
const {build_project_flow}=require('../extension/studio_project_flow');
const {object_wrappers}=require('../extension/studio_object_wrappers');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function file(path,text) {
  const makeUri=p=>({scheme:'file',path:p,toString:()=>'file://'+p,with:({path})=>makeUri(path)});
  const graph=inspect_buffer(path,text,{unlimited:true}).graph;
  return {uri:makeUri('/work/'+path),path,graph,inBuild:true,object_index:index_object_file(text,graph,path)};
}
function setup(state=new Map(),prefix='') {
  const files=[file('os.c',prefix+'static K_MUTEX_DEFINE(fs_lock);\n'+
    'void yaffsfs_Lock(void) { k_mutex_lock(&fs_lock, K_FOREVER); }\n'+
    'void yaffsfs_Unlock(void) { k_mutex_unlock(&fs_lock); }\n'+
    'void conditional(int ok) { if (ok) k_mutex_lock(&fs_lock, K_FOREVER); }\n'),
    file('business.c','void begin(void) { yaffsfs_Lock(); }\n'+
    'void busy(void) { begin(); begin(); yaffsfs_Unlock(); }\n'+
    'void outside(void) { busy(); }\nvoid use_custom(void) { custom(); }\nvoid custom(void) {}\n'),
    file('decoy.c','static K_MUTEX_DEFINE(fs_lock);\nstatic void yaffsfs_Lock(void) { k_mutex_lock(&fs_lock, K_FOREVER); }\n'+
      'static void local(void) { yaffsfs_Lock(); }\n')];
  const model=build_project_flow(files),item=model.trackedObjects.find(o=>o.path==='os.c');
  model.revision=1;
  const flow={api:{workspace:{isTrusted:true}},application:'file:///work/',serial:1,indexed_model:model,by_object:new Map([[item.key,item]])};
  const messages=[],host=new object_wrappers(flow,{get:(k,def)=>state.get(k) || def,update:async(k,v)=>v?state.set(k,v):state.delete(k)},m=>messages.push(m));
  const send=async fields=>{await host.handle({key:item.key,revision:flow.serial,request:messages.length+1,...fields});return messages.at(-1);};
  return {flow,host,send,messages,item,model,fn:name=>model.functions.find(f=>f.name===name)};
}

test('YAFFS wrappers expose exact business call sites across two files without crossing same-name statics or incidental calls',async()=>{
  const {send,fn,host,item,flow}=setup(),data=await send({});
  assert.deepEqual(data.roots.map(r=>[r.id,r.operation]),[[fn('yaffsfs_Lock').id,'k_mutex_lock'],[fn('yaffsfs_Unlock').id,'k_mutex_unlock']]);
  assert.deepEqual(data.links.map(l=>[l.from,l.to]).sort(),[[fn('begin').id,fn('yaffsfs_Lock').id],
    [fn('busy').id,fn('yaffsfs_Unlock').id],[fn('busy').id,fn('begin').id],[fn('busy').id,fn('begin').id]].sort());
  const uses=fn('busy').calls.filter(c=>c.name==='begin');
  assert.notEqual(uses[0].column,uses[1].column);
  assert.ok(uses.every(c=>host.accept(item,c.id)));
  assert.equal(host.accept(item,fn('local').calls[0].id),false);
  flow.serial++;assert.equal(host.accept(item,uses[0].id),false);
});

test('manual wrapper relationships survive reindex and restart, are scoped and removable, and stale requests cannot mutate them',async()=>{
  const state=new Map(),a=setup(state);
  const add={change:'add',fn:a.fn('custom').id,operation:'release'};
  const added=await a.send(add);
  assert.equal(added.roots.at(-1).source,'manual');assert.equal((await a.send(add)).error,'duplicate');
  const b=setup(state,'\n\n'),next=await b.send({});
  assert.equal(next.roots.at(-1).id,b.fn('custom').id);
  assert.ok(b.host.accept(b.item,b.fn('use_custom').calls[0].id));
  b.flow.serial++;await b.send({change:'remove',ref:next.roots.at(-1).ref,operation:'release'});
  assert.equal(state.size,1);
  b.flow.serial--;await b.send({change:'remove',ref:next.roots.at(-1).ref,operation:'release'});
  assert.equal(state.size,0);assert.equal(b.host.accept(b.item,b.fn('use_custom').calls[0].id),false);
});

test('a manually bound recursive forwarding cycle terminates and repeated updates remain distinct from automatic proof',async()=>{
  const {flow,item,send,fn,messages}=setup(),a=fn('custom'),b=fn('use_custom'),state=flow.indexed_model;
  const indirect={...b.calls[0],id:1001,uri:a.uri,line:a.line,column:20,name:b.name,targets:[b.id]};
  a.forwardAt={line:a.line,column:20};a.calls=[indirect];
  await Promise.all([send({change:'add',fn:a.id,operation:'read'}),send({change:'add',fn:a.id,operation:'write'})]);
  const all=await send({});
  assert.deepEqual(all.roots.filter(r=>r.id===a.id).map(r=>r.operation).sort(),['read','write']);
  assert.equal(all.links.filter(l=>[a.id,b.id].includes(l.from)).length,2);
  const latest=messages.length;
  state.revision=2;await send({change:'remove',ref:all.roots.at(-1).ref,operation:'write'});
  assert.equal(messages.length,latest);
  assert.equal(state.trackedObjects.find(o=>o.key===item.key).uses.some(u=>u.owner===a.id),false);
});

test('wrapper controls extend the same trace map and open the precise indirect call',browser_required,async t=>{
  const {item,model,send,fn}=setup(),data=await send({});
  const view={functions:model.functions,files:model.files,revision:1};
  await exercise_webview(t,{scripts:['ui','resultList','project_object_wrappers'],input:{item,view,data,
    caller:fn('busy').id,delegate:fn('begin').id},exercise:({item,view,data,caller,delegate})=>{
    const root=document.createElement('section');document.body.append(root);
    const messages=[],controller=ZephyrTraceWrappers.mount({root,t:(_,en)=>en,changed(){},reveal(){},openUse(){},
      send:(op,fields)=>messages.push({op,...fields})});
    controller.update(view,item);controller.result({...data,request:messages.at(-1).request});
    const buttons=()=>[...root.querySelectorAll('button')];
    buttons().find(b=>b.textContent==='Show callers').click();
    const occurrences=buttons().filter(b=>b.textContent.startsWith('busy ·'));
    if (occurrences.length!==3) throw Error('two distinct begin sites and one unlock site expected');
    occurrences[1].click();
    if (occurrences[1].getAttribute('aria-current')!=='location' || occurrences[0].hasAttribute('aria-current')) throw Error('indirect location selection');
    if (messages.at(-1).op!=='objectLocation' || !data.links.some(l=>l.from===caller && l.to===delegate && l.site===messages.at(-1).site)) throw Error('wrong site');
    const visibleSite=data.links.find(l=>l.from===caller && l.to===delegate).site;
    const graph={groups:new Map(),nodes:new Map([[caller,{kind:'fn',row:view.functions.find(f=>f.id===caller)}]]),
      edges:[{from:caller,to:delegate,kind:'call',row:{id:visibleSite}}]};
    controller.project(graph);
    if (graph.edges.filter(e=>e.from===caller && e.to===delegate).length!==2) throw Error('map dropped occurrences');
    if (graph.nodes.get(caller).row.wrapperSite!==visibleSite || graph.edges[0].row.wrapperSite!==visibleSite) throw Error('existing map cannot reveal a wrapper call');
    buttons().find(b=>b.textContent==='Hide callers').click();controller.mark(visibleSite);
    if (!root.querySelector('[data-wrapper-site="'+visibleSite+'"][aria-current=location]')) throw Error('graph pick did not reopen the wrapper chain');
    buttons().find(b=>b.textContent==='Add wrapper relationship').click();
    const search=root.querySelector('input');search.value='custom';search.dispatchEvent(new Event('input'));
    root.querySelectorAll('.zv-symbol-results button')[1].click();
    buttons().find(b=>b.textContent==='Save relationship').click();
    if (messages.at(-1).change!=='add' || messages.at(-1).fn!==view.functions.find(f=>f.name==='custom').id) throw Error('manual form sent wrong function');
  }});
});

test('returning to the object tab restores the last indirect source occurrence from the graph or list',browser_required,async t=>{
  const {item,model,send,fn}=setup(),data=await send({});
  await exercise_webview(t,{scripts:['ui','resultList','project_diagram','project_panorama_model','project_panorama_layout',
    'project_panorama_modules','project_panorama','project_object_wrappers','project_object_trace'],
    input:{item,model,data,site:fn('begin').calls[0].id},exercise:({item,model,data,site})=>{
      const messages=[],trace=ZephyrProjectObjectTrace.mount({t:(_,en)=>en,
        send:(op,params)=>messages.push({op,...params}),history:ZephyrProjectDiagram.history(window)});
      document.body.append(trace.root);trace.update({...model,status:'ready'});trace.choose(item.key);
      const request=messages.find(m=>m.op==='objectWrappers').request;
      trace.wrapperForm.result({...data,request});
      const node=[...trace.root.querySelectorAll('.pan-node.fn')].find(el=>el.textContent.includes('begin'));
      node.click();
      const current=()=>trace.root.querySelector('[data-wrapper-site="'+site+'"]');
      if (messages.at(-1).site!==site || current()?.getAttribute('aria-current')!=='location' ||
          trace.root.querySelector('.trace-access-list [aria-current]')) throw Error('graph picks must mark precisely one indirect occurrence');
      trace.clear_focus();trace.show();
      if (messages.at(-1).op!=='objectFocus' || messages.at(-1).site!==site) throw Error('restore indirect occurrence without moving the editor');
      trace.root.querySelector('.trace-heading .trace-location').click();
      if (current().hasAttribute('aria-current') || messages.at(-1).site!==undefined) throw Error('return to direct definition');
      current().click();trace.clear_focus();trace.show();
      if (messages.at(-1).site!==site) throw Error('restore selected indirect list location');
    }});
});
