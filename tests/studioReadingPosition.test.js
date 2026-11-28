'use strict';

const test=require('node:test');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function exercise() {
  const q=selector=>document.querySelector(selector);
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  ZephyrStudioProjectSource.bind({postMessage(){}},q('main'),q('header'),(zh,en)=>en);
  const show=(name,count)=>{
    const source={uri:'file:///project/'+name,name,current:1,version:1,
      text:Array.from({length:count},(_,index)=>'int line_'+index+';').join('\n')};
    window.dispatchEvent(new MessageEvent('message',{data:{type:'projectSource',source,breakpoints:[],trusted:true}}));
  };
  const selected=()=>Number(q('.ps-listing .current').dataset.line);
  const listing=q('.ps-listing');
  q('[data-studio-mode="source"]').click();
  show('drivers/display.c',185);
  const pane=name=>q('button[data-source-pane="'+name+'"]').click();
  pane('source');
  q('[aria-label="Next lines"]').click();
  q('.ps-listing [data-line="97"]').click();
  listing.scrollTop=107;
  const top=listing.scrollTop,first=listing.firstElementChild.dataset.line;
  check(top>0 && selected()===97,'fixture has a scrolled source listing on its second page');
  pane('graph');show('src/main.cpp',12);pane('source');
  check(selected()===1,'new source opens at the first line');
  q('.ps-listing [data-line="6"]').click();
  pane('graph');show('drivers/display.c',185);pane('source');
  check(selected()===97 && listing.firstElementChild.dataset.line===first && listing.scrollTop===top,'return restores file row, page and scroll');
  q('[data-studio-mode="design"]').click();q('[data-studio-mode="source"]').click();
  show('drivers/display.c',185);
  check(selected()===97 && listing.scrollTop===top,'design round trip restores source position');
  show('src/main.cpp',4);
  check(selected()===4,'remembered line clamps after the file shrinks');
  window.dispatchEvent(new MessageEvent('message',{data:{type:'projectLocation',uri:'file:///project/src/main.cpp',line:2}}));
  check(selected()===2,'explicit navigation takes precedence');
  show('drivers/display.c',185);
  const edit=q('.ps-reader button[aria-pressed="false"]'),input=q('.ps-source-input');
  edit.click();
  const start=input.value.indexOf('line_104');
  input.setSelectionRange(start,start+8,'backward');input.scrollTop=640;
  const editing_top=input.scrollTop;
  pane('graph');show('src/main.cpp',4);show('drivers/display.c',185);pane('source');
  check(input.selectionStart===start && input.selectionDirection==='backward' && editing_top>0 &&
    input.scrollTop===editing_top,'compact file picker preserves a scrolled editor selection');
}

test('reading positions belong to each source file across file and mode switches',browser_required,t=>
  exercise_webview(t,{scripts:['ui','classDiagram','call_paths','projectCallTree','sourceRelations','programDesk','resultList',
    'sourceWorkspace','sourceBuffer','studioProjectSource'],styles:['studioProjectSource'],
    body:'<style>.ps-grid{height:420px}.ps-listing{height:100px;overflow:auto}.vp-source-line{display:block}</style><header></header><main></main>',exercise}));
