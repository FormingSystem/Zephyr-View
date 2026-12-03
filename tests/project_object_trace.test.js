'use strict';
const {test}=require('node:test');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function exercise() {
  const check=(ok,reason)=>{if (!ok) throw Error(reason);},messages=[],jumps=[];
  const t=(_,en)=>en,history=ZephyrProjectDiagram.history(window);
  const trace=ZephyrProjectObjectTrace.mount({t,send:(op,fields)=>messages.push({op,...fields}),history,activate:()=>{},
    reveal:row=>jumps.push(row),showFunction:(fn,mode)=>jumps.push([fn.name,mode]),showPanorama:item=>jumps.push(item.key),
    showConcurrency:item=>jumps.push(item.key)});
  document.body.append(trace.root);
  const q=s=>trace.root.querySelector(s),all=s=>[...trace.root.querySelectorAll(s)],last=()=>messages.at(-1);
  const click=(selector,name)=>all(selector).find(b=>b.textContent===name).click();
  const path='src/state.c',uri='file:///app/'+path;
  const here=(line,column)=>({uri,path,line,column});
  const other={uri:'file:///app/src/other.c',path:'src/other.c'};
  const counter={...here(1,4),kind:'global',key:'counter:state',name:'counter',file_local:false,
    uses:[{...here(1,4),role:'definition'},{...other,line:1,column:11,role:'declaration'},
      {...here(5,7),role:'read',owner:21},{...here(5,17),role:'write',owner:21},{...here(6,4),role:'readwrite',owner:21}]};
  const shadow={...other,line:2,column:4,kind:'global',key:'counter:other',name:'counter',file_local:true,
    uses:[{...other,line:2,column:4,role:'definition'}]};
  const model={status:'ready',revision:1,trackedObjects:[counter,shadow],entries:[],interrupts:{bindings:[
    {...here(3,2),id:7,handler:'handler',vector:18,targets:[11]}]},functions:[
      {...here(4,4),id:11,name:'handler',calls:[{...here(4,20),id:31,name:'change',direction:'call',targets:[21]}]},
      {...here(5,0),id:21,name:'change',calls:[]}]};
  trace.at_location({uri,line:5,column:18});trace.update(model);
  check(trace.item===counter,'deferred native cursor hit on write occurrence');
  check(q('.trace-access-list [aria-current=location]').textContent.includes('Write'),'native selection highlights the matching use');
  check(all('.pan-edge[data-kind=readwrite]').length===1 && q('.pan-edge[data-kind=readwrite] .diagram-ink').hasAttribute('marker-start'),'one bidirectional edge for compound access');
  check(all('.pan-node strong').some(n=>n.textContent==='IRQ 18') && all('.pan-node strong').some(n=>n.textContent==='change'),'entry, direct call and object rendered');
  const edge=q('.pan-edge[data-kind=write]');edge.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  check(edge.getAttribute('aria-pressed')==='true' && q('.pan-inspector').textContent.includes('Write'),'pin write with source evidence');
  q('.pan-inspector button').click();check(last().op==='objectLocation' && last().key===counter.key && last().use===3,'physical symbol-use handle');
  q('.trace-owner').click();check(jumps.at(-1).join('/')==='change/flow','inspect accessing function');
  click('.trace-heading button','Project panorama');check(jumps.at(-1)===counter.key,'panorama identity');
  click('.trace-heading button','Concurrency');check(jumps.at(-1)===counter.key,'concurrency identity');
  const sel=q('.trace-sites select');sel.value='declaration';sel.dispatchEvent(new Event('change'));
  q('.trace-sites .trace-location').click();check(last().use===1,'extern declaration uses original index after filter');
  trace.search.search.focus();trace.search.search.value='other.c';trace.search.search.dispatchEvent(new Event('input'));
  check(trace.search.filtered.length===1,'disambiguate equal names by path');
  q('.trace-results li button').click();check(trace.item.key===shadow.key,'separate identity for file-static symbol');
  trace.at_location({uri,line:5,column:15});check(trace.body.hidden && trace.status.textContent.includes('uniquely'),'no nearest-name guess');
  trace.at_location({uri,line:5,column:18});
  click('.trace-heading button','Rename…');
  const edit=value=>{const input=q('.trace-rename input');input.value=value;input.dispatchEvent(new Event('input'));};
  edit('samples');click('.trace-rename button','Preview rename');const request=last();check(request.name==='samples' && request.key===counter.key,'prepare rename');
  const preview=(msg,token)=>trace.result({...msg,phase:'preview',token,edits:[counter,counter.uses[2]]});
  edit('next_count');preview(request,'expired');check(q('.trace-preview').hidden,'late preview cannot apply after typing');
  click('.trace-rename button','Preview rename');preview(last(),'token');
  check(q('.trace-preview').childElementCount===2,'exact preview locations');
  all('.trace-preview button').at(-1).click();check(last().op==='objectLocation' && last().use===2,'inspect a proposed edit at its precise native reference');
  trace.update({...model,revision:2});check(q('.trace-preview').hidden && q('.trace-rename input').value==='next_count','incremental revision invalidates preview and preserves draft');
  click('.trace-rename button','Preview rename');trace.result({...last(),phase:'error',message:'Name conflict'});
  check(q('.trace-rename-message').textContent==='Name conflict' && q('.trace-rename input').value==='next_count','inline validation');
  click('.trace-rename button','Preview rename');preview(last(),'token-new');click('.trace-rename button','Apply rename');
  const apply=last();check(apply.token==='token-new' && apply.revision===2 && apply.op==='renameApply','apply authorized preview');
  const renamed={...counter,key:'next_count:state',name:'next_count'};
  trace.update({...model,revision:3,trackedObjects:[renamed,shadow]});
  trace.result({...apply,phase:'applied'});
  check(trace.item.key===renamed.key && q('.trace-heading h2').textContent==='next_count','follow new identity despite index preceding applied response');
  trace.update({...model,revision:4});trace.choose(counter.key);
  click('.trace-heading button','Rename…');edit('draft_count');click('.trace-rename button','Preview rename');const stale=last();preview(stale,'superseded');
  const moved={...counter,key:'counter:state:2',line:2,uses:counter.uses.map(u=>u.uri===uri?{...u,line:u.line+1}:u)};
  trace.update({status:'stale'});trace.update({...model,revision:5,trackedObjects:[shadow,moved]});
  check(trace.item.key===moved.key && q('.trace-heading .trace-location').textContent.includes('L2:'),'follow the same unique declaration after a line insertion');
  preview(stale,'late');check(q('.trace-preview').hidden && q('.trace-rename input').value==='draft_count','keep the name draft but invalidate old tickets after relocation');
  click('.trace-rename button','Preview rename');check(last().key===moved.key && last().revision===5,'fresh preview for relocated definition');
  const twin={...moved,key:'counter:conditional',line:12};
  trace.update({...model,revision:6,trackedObjects:[moved,twin,shadow]});
  trace.update({...model,revision:7,trackedObjects:[counter,shadow]});
  check(trace.body.hidden && !trace.item,'previously ambiguous declaration cannot be followed');
  trace.choose(counter.key);trace.update({...model,revision:8,trackedObjects:[moved,twin,shadow]});
  check(trace.body.hidden && !trace.item,'new ambiguous declarations cannot receive the tracking focus');
  trace.choose(moved.key);trace.update({...model,revision:9,trackedObjects:[shadow]});
  check(trace.body.hidden && !trace.item,'never follow a same-name object in another file');
  check(document.documentElement.scrollWidth<=innerWidth,'compact and desktop widths fit');
}
test('object tracing follows exact definitions, access sites and IRQ paths and safely stages a renamed identity',browser_required,t=>
  exercise_webview(t,{scripts:['ui','resultList','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama','project_object_trace'],
    styles:['project_panorama','project_diagram','project_object_trace'],exercise}));

test('object picks navigate, group repeated accesses and retain exact per-column, per-file and paused-frame evidence',browser_required,t=>
  exercise_webview(t,{scripts:['ui','resultList','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama','project_object_trace'],
    styles:['project_panorama','project_diagram','project_object_trace'],exercise:()=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const messages=[],trace=ZephyrProjectObjectTrace.mount({t:(_,en)=>en,send:(op,params)=>messages.push({op,...params}),
        history:ZephyrProjectDiagram.history(window),reveal(){},showFunction(){},showPanorama(){},showConcurrency(){}});
      document.body.append(trace.root);
      const uri=path=>'file:///project/'+path,at=(path,line,column)=>({path,uri:uri(path),line,column});
      const fns=['ui/frame.c','events/input.c'].map((path,id)=>({...at(path,1,5),id,name:'update',calls:[]}));
      const item={...at('state.c',12,6),key:'target',name:'white_until_ms',kind:'global',uses:[]};
      item.uses=[{...item,role:'definition'},{...at(fns[1].path,42,15),role:'write',owner:1},
        {...at(fns[1].path,42,2),role:'read',owner:1},{...at(fns[0].path,42,15),role:'read',owner:0},
        ...Array.from({length:34},(_,i)=>({...at(fns[1].path,50+i,8),role:'read',owner:1}))];
      trace.update({status:'ready',revision:7,functions:fns,trackedObjects:[item],entries:[]});
      const root=trace.root,find=s=>root.querySelector(s),last=()=>messages.at(-1);
      trace.search.search.focus();find('.trace-results button').click();
      check(last().op==='objectLocation' && last().key==='target' && last().trace && last().use===undefined,'picking an object reveals its native definition');
      const peer=[...root.querySelectorAll('.pan-node.fn')].find(n=>n.dataset.tip.includes(fns[1].path));
      check(peer.textContent.includes('Read 35') && peer.textContent.includes('Write 1') &&
        !find('.pan-edge[data-kind=write] text'),'access totals belong to the function, clear of overlapping arrow labels');
      peer.click();
      const group=id=>find('.trace-group-toggle[data-group="'+id+'"]').closest('.trace-group');
      check(last().use===2 && last().trace && last().op==='objectLocation','single click navigates to the first access in source order, including the original column');
      check(group(1).querySelector('.trace-group-toggle').getAttribute('aria-expanded')==='true' && group(0).querySelector('.trace-group-toggle').getAttribute('aria-expanded')==='false','same-named functions remain separate across files');
      const rows=()=>[...group(1).querySelectorAll('.trace-location')],selected=()=>find('.trace-access-list [aria-current=location]');
      check(rows().length===30 && rows()[0].dataset.use==='2' && rows()[1].dataset.use==='1' && selected()===rows()[0],'first page of grouped uses is source-ordered');
      const sourceRequests=messages.filter(m=>m.op==='objectExcerpts');
      check(sourceRequests.every(r=>r.uses.length<=30 && !r.uses.includes(37) && !r.uses.includes(3)),'only visible pages and expanded owners request source text');
      const preserved=rows()[0];preserved.focus();
      trace.show_excerpts({key:item.key,revision:6,snippets:[{use:2,text:'obsolete'}]});
      check(!preserved.textContent.includes('obsolete'),'late excerpt cannot annotate another revision');
      trace.show_excerpts({key:item.key,revision:7,snippets:[{use:1,text:'white_until_ms = now + 10;'},{use:2,text:'if (now < white_until_ms) {'}]});
      check(rows()[0]===preserved && document.activeElement===preserved && preserved.textContent.includes('if (now <') && rows()[1].textContent.includes('now + 10'),'real source previews attach to their exact rows and preserve keyboard focus');
      check(group(1).querySelector('header [data-role=read]').textContent==='Read 35','unpaginated per-role count');
      check(getComputedStyle(rows()[0].querySelector('.trace-role')).color!==getComputedStyle(rows()[1].querySelector('.trace-role')).color,'read and write categories or the current selection have different color treatments');
      const write=group(1).querySelector('[data-use="1"]');write.click();
      check(last().use===1 && selected().textContent.includes('L42:16') && find('.pan-edge[data-kind=write]').getAttribute('aria-pressed')==='true','choosing another column updates both the native location and the pinned graph relationship');
      group(1).querySelector('.trace-pages button:last-child').click();rows().at(-1).click();
      check(last().use===37 && selected().textContent.includes('L83:9'),'paging preserves original indices');
      const edge=find('.pan-edge[data-kind=write]');edge.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
      check(last().use===1 && selected().textContent.includes('Write') && rows().length===30,'keyboard edge selection goes straight to the matching use and restores its page');
      trace.runtime_result({key:item.key,revision:7,state:'resolved',address:'0x110',targetAddress:'0x0'});
      check(!find('.trace-runtime').hidden && find('.trace-runtime').textContent.includes('Null pointer'),'paused frame displays resolved storage and null pointee');
      trace.clear_focus();trace.runtime_result({key:item.key,revision:7,state:'resolved',address:'0x111'});
      check(last().op==='objectTraceClear' && find('.trace-runtime').hidden,'leaving trace clears editor decoration and stale runtime information');
      trace.show();check(last().op==='objectFocus' && last().use===1,'returning to the tab restores decoration without moving the editor');
    }}));

test('native object picker resolves a root declaration, pointer operand and member token against the real C index',browser_required,t=>{
  const path='state.c',uri='file:///state.c';
  const lines=['struct Model { int count; };','static struct Model model;','void update(void) {',
    ' struct Model *p = &model;', ' p->count = 1;','}'];
  const source=lines.join('\n'),graph=require('../extension/liveSourceGraph').inspect_buffer(path,source,{unlimited:true}).graph;
  const {index_object_file,link_project_objects}=require('../extension/source_object_index');
  const functions=graph.symbols.filter(s=>s.kind==='function').map((s,id)=>({...s,id,uri,path,calls:[]}));
  const items=link_project_objects([{uri:{path:'/state.c',toString:()=>uri},path,graph,links:new Set(),
    object_index:index_object_file(source,graph,path)}],functions);
  const model={revision:1,status:'ready',functions,trackedObjects:items,entries:[]};
  return exercise_webview(t,{scripts:['ui','resultList','project_diagram','project_panorama_model','project_panorama_layout',
    'project_panorama_modules','project_panorama','project_object_trace'],input:{model,uri,lines},exercise:({model,uri,lines})=>{
    const trace=ZephyrProjectObjectTrace.mount({t:(_,en)=>en,send(){},history:ZephyrProjectDiagram.history(window)});
    document.body.append(trace.root);trace.update(model);
    for (const [name,line,token] of [['model',2,'model'],['p',5,'p'],['model.count',5,'count']]) {
      trace.at_location({uri,line,column:lines[line-1].indexOf(token)});
      if (trace.item?.name!==name) throw Error('wrong tracked object for '+token+' on line '+line);
    }
    const member=trace.item;
    trace.update({...model,revision:2,trackedObjects:[...model.trackedObjects,{...member,key:member.key+'-alternative'}]});
    trace.at_location({uri,line:5,column:lines[4].indexOf('count')});
    const candidates=trace.root.querySelectorAll('.trace-candidates li button');
    if (candidates.length!==2 || trace.item) throw Error('ambiguous paths need an explicit choice');
    candidates[1].click();if (trace.item.key!==member.key+'-alternative') throw Error('wrong candidate');
  }});
});
