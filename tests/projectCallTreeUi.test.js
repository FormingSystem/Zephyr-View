'use strict';

const {test}=require('node:test');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const {inspect_buffer}=require('../extension/liveSourceGraph');

/** Exercise the project scope through the normal relations toolbar and host message boundary. */
function exercise(graph) {
  const q=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)];
  const check=(yes,reason)=>{if(!yes) throw Error(reason);};
  const calls=[],origin='file:///project/main.c',other='file:///project/driver.cpp';
  const state={uri:origin,graph,current:3,version:3};
  const view=ZephyrSourceRelations.mount({nav:q('nav'),container:q('main'),t:(_,en)=>en,onLine:()=>{},
    onHierarchy:(op,data)=>calls.push({op,...data})});
  const last=()=>calls.at(-1);
  const reply=(kind,props)=>view.receive_hierarchy({type:'projectHierarchy',kind,...props});
  const result=(request,edges)=>reply('children',{...request,status:'ok',edges});
  const item=(id,name,uri,line)=>({id,name,uri,path:uri.split('/').pop(),line,column:2});
  const main=item(1,'main',origin,1), second=item(2,'poll',other,38), site=item(3,'',origin,4);
  const jump=id=>q('[data-source-pick="project:'+id+'"]');
  const set=(node,value)=>{node.value=value;node.dispatchEvent(new Event('change'));};
  view.update(state);q('[data-mode="paths"]').click();q('[data-call-scope="project"]').click();
  check(last().op==='hierarchyPrepare' && last().uri===origin && last().version===3,'prepare the chosen root revision');
  const previous=last();
  reply('roots',{request:previous.request,session:1,status:'unavailable',items:[]});
  check(q('.project-call-status').textContent.includes('C/C++'),'unsupported provider guidance');
  q('.project-refresh').click();
  const request=last().request;
  reply('roots',{request:previous.request,session:1,status:'ok',items:[main]});
  check(last().op==='hierarchyPrepare','ignore old preparation');
  reply('roots',{request,session:4,status:'ok',items:[main,{...main,id:99,line:8}]});
  check(!q('.project-call-tree .call-function'),'ambiguous roots require an inline choice');
  set(q('.project-roots select'),'1');
  check(last().op==='hierarchyExpand' && last().direction==='outgoing' && last().id===1,'load the first level on demand');
  result(last(),[{item:second,sites:[site]}]);
  jump(3).click();check(last().id===3 && last().op==='hierarchyReveal','outgoing site uses its parent source');
  const toggle=q('.project-call-tree .call-expand');
  toggle.click();const pending=last();toggle.click();toggle.click();
  check(last()===pending && pending.id===2,'reopening a pending branch does not duplicate the query');
  result(pending,[{item:main,sites:[]}]);
  check(q('.project-call-tree').textContent.includes('Recursive') && all('.project-call-tree .call-expand').length===1,'recursion is terminal');
  jump(2).click();view.update({...state});
  check(q('.project-call-tree').textContent.includes('Recursive') && last().id===2,'source navigation retains path');
  const reader=q('textarea'), n=calls.length;
  reader.focus();
  check(view.follow_line(38,other,origin) && document.activeElement===reader && calls.length===n,'exact reverse selection without fetching');
  check(!view.follow_line(38,origin,origin),'matching line from another file must not select a function');
  set(q('[aria-label="Call direction"]'),'incoming');
  check(last().direction==='incoming','look up callers separately');
  const caller_site=item(7,'',other,42);
  const many=Array.from({length:49},(_,i)=>({item:item(100+i,'function'+i,other,500+i),sites:[]}));
  result(last(),[{item:second,sites:[caller_site,item(8,'',other,44)]},...many]);
  q('.project-call-tree details').open=true;
  q('.project-call-tree details').dispatchEvent(new Event('toggle'));
  jump(7).click();
  check(last().id===7 && jump(7).dataset.uri===other,'incoming call site points into the caller file');
  const more=q('.project-more button');check(!jump(148),'wide branches start bounded');
  more.click();check(document.activeElement.closest('.call-step'),'move focus into the new page');
  q('.project-more button').click();check(jump(148),'all provider edges reachable');
  reply('invalidated',{session:4,status:'stale'});
  check(!jump(1) && q('.project-call-status').textContent.includes('changed'),'invalidate older source locations');
  reply('children',{...pending,status:'ok',edges:[{item:second,sites:[]}]});
  check(!jump(2),'late branch cannot reopen the graph');
  q('.project-refresh').click();reply('roots',{request:last().request,session:6,status:'ok',items:[main]});
  result(last(),[]);
  check(q('.project-call-tree').textContent.includes('No callers returned'),'successful empty provider response');
  q('[data-call-scope="file"]').click();
  check(q('.call-function') && !q('.project-call-tree'),'return to the local/offline graph');
  check(document.documentElement.scrollWidth<=innerWidth,'page fits the window');
}

test('project call hierarchy resolves, expands, navigates and invalidates independently of the lexical file graph',
  browser_required,t=>exercise_webview(t,{exercise,styles:['sourceRelations'],body:'<nav></nav><main></main><textarea></textarea>',
    scripts:['ui','classDiagram','call_paths','projectCallTree','sourceRelations'],input:inspect_buffer('main.c','int main(void) {return poll();}').graph}));
