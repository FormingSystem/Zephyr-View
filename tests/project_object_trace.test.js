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
