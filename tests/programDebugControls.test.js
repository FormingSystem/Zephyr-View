'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: turn} = require('node:timers/promises');
const {ThreadDebug} = require('../extension/threadDebug');
const {ProgramDebugControls, launchBesideStudio} = require('../extension/programDebugControls');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

test('a Studio launch reserves one source group and reuses the existing split on relaunch', async () => {
  const studio={viewColumn:1}, source={viewColumn:2};
  const groups={activeTabGroup:studio, all:[studio]}, commands=[];
  const api={window:{tabGroups:groups},commands:{async executeCommand(command) {
    commands.push(command);
    if (command==='workbench.action.newGroupRight') groups.all.push(source);
    groups.activeTabGroup=source;
  }}};
  const launch=()=>assert.equal(groups.activeTabGroup,source);
  await launchBesideStudio(api,studio,launch);
  groups.activeTabGroup=studio;
  await launchBesideStudio(api,studio,launch);
  await launchBesideStudio(api,studio,launch);
  assert.deepEqual(commands,['workbench.action.newGroupRight','workbench.action.focusNextGroup']);
  assert.equal(groups.all.length,2);
});

function fixture() {
  const folder = {uri:'fixture:app'}, calls=[],opened=[],states=[],errors=[];
  const listen = () => ({dispose(){}});
  const debug = {registerDebugAdapterTrackerFactory:listen,onDidStartDebugSession:listen,
    onDidTerminateDebugSession:listen,onDidChangeActiveDebugSession:listen,stopDebugging:s => calls.push([s.id,'stop'])};
  const pauseFailures=[];
  const runtime = new ThreadDebug(debug,()=>{},{pauseTimeout:40,reportPauseFailure:(name,error)=>pauseFailures.push([name,error.message])});
  function connect(id,workspaceFolder=folder) {
    const results = {threads:() => ({threads:[{id:4,name:'worker'}]}),
      stackTrace:() => ({stackFrames:[{name:'spin',line:5,source:{path:'src/main.c'}}]})};
    const session={id,name:id,type:'test',configuration:{},workspaceFolder,async customRequest(op,args) {
      calls.push([id,op,args]);return results[op]?.(args);
    }};
    const tracker = runtime.tracker(session);
    const event=(event,body) => tracker.onDidSendMessage({type:'event',event,body});
    return {results,session,event,tracker};
  }
  const controls = new ProgramDebugControls({runtime,folder,send:s => states.push(s),
    launch:target => calls.push(['launch',target]),showFrame:(f,scope)=>opened.push([f,scope]),report:e=>errors.push(e)});
  const state=() => states.at(-1);
  const command=(op,token=state()?.token,id)=>controls.handle({op,token,id});
  const browse=(op,index)=>{
    const {inspection:{frameId,viewId},token,thread}=state();
    return controls.handle({op,token,threadId:thread.id,id:{frameId,viewId,index}});
  };
  return {folder,controls,connect,calls,state,command,browse,opened,states,errors,runtime,pauseFailures};
}

test('studio controls use the selected workspace session and stopped thread, including return to source',async()=>{
  const h=fixture();
  await h.command('start');assert.deepEqual(h.calls.at(-1),['launch',h.folder]);
  const a=h.connect('first'), b=h.connect('second');
  h.connect('foreign',{uri:'fixture:other'}).event('stopped',{threadId:4});h.controls.refresh();
  assert.deepEqual(h.state().sessions.map(s=>s.id),['first','second']);
  await h.command('session',h.state().token,'second');
  b.event('stopped',{threadId:4,reason:'breakpoint'});await turn();
  assert.equal(h.state().frame.name,'spin');assert.equal(h.state().thread.name,'worker');
  await h.command('frame');assert.deepEqual(h.opened,[[h.state().frame,h.folder]]);
  for (const op of ['next','stepIn','stepOut','continue']) {
    await h.command(op);assert.deepEqual(h.calls.at(-1),['second',op,{threadId:4}]);
  }
  const expired=h.state().token;
  b.event('continued',{allThreadsContinued:true});a.event('stopped',{threadId:4});
  const before=h.calls.length;await h.command('continue',expired);assert.equal(h.calls.length,before);
  const pausing=h.command('pause');
  assert.deepEqual(h.calls.at(-1),['second','pause',{threadId:4}]);
  b.event('stopped',{threadId:4});await pausing;
  await h.command('stop');assert.deepEqual(h.calls.at(-1),['second','stop']);
  await h.command('session',h.state().token,'foreign');assert.equal(h.state().sessionId,'second');
});

test('late frames and adapter errors never resurrect a previous suspension',async()=>{
  const h=fixture(),a=h.connect('A');let release;
  a.results.stackTrace=()=>new Promise(resolve=>{release=resolve;});
  a.event('stopped',{threadId:4});await turn();
  a.event('continued',{allThreadsContinued:true});release({stackFrames:[{name:'stale'}]});await turn();
  assert.equal(h.state().frame,undefined);
  a.results.stackTrace=()=>{throw Error('Stack unavailable');};
  a.event('stopped',{threadId:4});await turn();
  assert.equal(h.state().thread.id,4);assert.deepEqual(h.errors,['Stack unavailable']);
  h.controls.dispose();const before=h.states.length;a.event('terminated',{});
  assert.equal(h.states.length,before);
});

test('the runtime stack distinguishes recursive frames, selected threads, continuations and stale selections',async()=>{
  const h=fixture(),a=h.connect('gdb');
  a.results.threads=()=>({threads:[{id:4,name:'sensor'},{id:7,name:'idle'}]});
  const page=(start,count)=>Array.from({length:count},(_,n)=>({id:start+n,name:'recur',source:{path:'driver.cpp'},line:start+n+1}));
  a.results.stackTrace=()=>({stackFrames:page(0,32),totalFrames:33});
  a.event('stopped',{threadId:4,allThreadsStopped:true});await turn();
  const token=h.state().token;
  assert.equal(h.state().frames.length,32);assert.equal(h.state().hasMore,true);
  a.results.stackTrace=()=>({stackFrames:page(32,1),totalFrames:33});
  await h.controls.handle({op:'moreFrames',threadId:4,token});
  assert.equal(h.state().hasMore,false);assert.equal(h.state().frames[32].line,33);
  await h.controls.handle({op:'frame',threadId:4,id:32,token});
  assert.equal(h.opened[0][0].line,33);
  await h.controls.handle({op:'thread',id:7,token});
  assert.equal(h.state().thread.id,7);
  await h.controls.handle({op:'frame',threadId:4,id:32,token});
  a.event('continued',{allThreadsContinued:true});
  await h.controls.handle({op:'frame',threadId:7,id:32,token});
  assert.equal(h.opened.length,1);assert.equal(h.state().frames,undefined);
  h.controls.dispose();
});

test('explicit depth requests coalesce stack pages, respect adapter limits and reject obsolete depths',async t=>{
  const h=fixture(),a=h.connect('gdb'),reads=[];
  t.after(()=>h.controls.dispose());
  a.results.stackTrace=({startFrame,levels})=>{
    reads.push([startFrame,levels]);
    const count=startFrame===160 ? 32 : levels;
    return {totalFrames:400,stackFrames:Array.from({length:count},(_,i)=>({id:1000+startFrame+i,name:'recur'}))};
  };
  a.event('stopped',{threadId:4});await turn();
  const token=h.state().token;
  const load=(id,threadId=4)=>h.controls.handle({op:'moreFrames',id,threadId,token});
  for (const invalid of [-1,31,400,1.5,'100',null]) await load(invalid);
  await load(155,7);
  assert.deepEqual(reads,[[0,32]]);
  await Promise.all([load(155),load(155)]);
  assert.deepEqual(reads,[[0,32],[32,128]]);
  assert.equal(h.state().frames[155].id,1155);
  await load(155);await load(399);
  assert.equal(h.state().frames.length,192);
  assert.equal(h.state().hasMore,true);
  await load(229);await load();
  assert.deepEqual(reads.slice(2),[[160,128],[192,64],[256,32]]);
  assert.equal(h.state().frames[229].id,1229);
  assert.equal(h.state().stackTotal,400);
  a.event('continued',{allThreadsContinued:true});
  await load(300);
  assert.equal(reads.length,5);
});

test('switching two halted threads restores loaded stack pages until a write, new stop or invalidation',async t=>{
  const h=fixture(),a=h.connect('gdb'),requests=[];
  t.after(()=>h.controls.dispose());
  a.results.threads=()=>({threads:[{id:4,name:'sensor'},{id:7,name:'worker'}]});
  a.results.stackTrace=({threadId,startFrame,levels})=>{
    requests.push([threadId,startFrame]);
    return {totalFrames:80,stackFrames:Array.from({length:Math.min(levels,80-startFrame)},(_,i)=>({
      id:threadId*100+startFrame+i,name:'worker',line:startFrame+i+1,source:{path:'worker.c'}}))};
  };
  const choose=id=>h.command('thread',h.state().token,id);
  const more=()=>h.controls.handle({op:'moreFrames',threadId:4,token:h.state().token});
  const stop=()=>a.event('stopped',{threadId:4,allThreadsStopped:true});
  stop();await turn();await more();
  await choose(7);await choose(4);
  assert.equal(h.state().restoredStack,true);
  assert.equal(h.state().frames[63].id,463);
  assert.equal(h.state().hasMore,true);
  await more();await choose(7);await choose(4);
  assert.equal(h.state().frames.length,80);
  assert.equal(h.state().hasMore,false);
  assert.deepEqual(requests,[[4,0],[4,32],[7,0],[4,64]]);
  a.tracker.onDidSendMessage({type:'response',command:'setVariable',success:true});
  await choose(7);assert.equal(h.state().restoredStack,undefined);
  await choose(4);assert.equal(h.state().frames.length,32);
  a.event('invalidated',{areas:['stacks']});await turn();await choose(7);
  a.event('continued',{allThreadsContinued:true});stop();await turn();await choose(7);
  assert.deepEqual(requests.slice(4),[[7,0],[4,0],[4,0],[7,0],[4,0],[7,0]]);
});

test('thread switches re-read ambiguous, partial, oversized and pending stacks and ignore stale replies',async t=>{
  const h=fixture(),a=h.connect('gdb');
  t.after(()=>h.controls.dispose());
  a.results.threads=()=>({threads:[{id:4},{id:7},{id:9}]});
  const choose=id=>h.command('thread',h.state().token,id);
  const run=async response=>{
    a.results.stackTrace=response;
    a.event('stopped',{threadId:4,allThreadsStopped:true});await turn();
    await choose(7);await choose(4);
    assert.equal(h.state().restoredStack,undefined);
  };
  await run(()=>({stackFrames:[{id:0}]}));
  await run(({threadId})=>({stackFrames:Array.from({length:257},(_,i)=>({id:threadId*1000+i}))}));
  a.results.stackTrace=({threadId})=>({stackFrames:[{id:threadId}]});
  a.event('continued',{threadId:9,allThreadsContinued:false});await turn();
  await choose(7);await choose(4);
  assert.equal(h.state().restoredStack,undefined);
  a.event('stopped',{threadId:4,allThreadsStopped:true});await turn();
  let resolve;
  a.results.stackTrace=({threadId})=>threadId===7?new Promise(done=>{resolve=done;}):{stackFrames:[{id:42}]};
  const pending=choose(7);
  await choose(4);
  resolve({stackFrames:[{id:99}]});await pending;
  assert.equal(h.state().frames[0].id,42);
  assert.equal(h.state().thread.id,4);
});

test('inspect a caller once and ignore an old selection when another thread reuses the same handle',async t=>{
  const h=inspecting(t);
  h.results.threads=()=>({threads:[{id:4,name:'sensor'},{id:7,name:'idle'}]});
  h.event('stopped',{threadId:4,allThreadsStopped:true});await turn();
  const request={op:'inspect',threadId:4,token:h.state().token,id:7};
  await h.controls.handle(request);
  assert.equal(h.state().inspection.frameId,7);
  await h.act('inspectClose');
  await h.act('thread',7);
  await h.controls.handle(request);
  assert.equal(h.state().inspection,undefined);
  assert.deepEqual(h.calls('scopes'),[{frameId:7}]);
  await h.controls.handle({...request,threadId:7});
  assert.equal(h.state().inspection.frameId,7);
  assert.equal(h.calls('scopes').length,2);
});

test('filter loaded frames, inspect an exact recursion depth and return to its row without a second request',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
      const frames=Array.from({length:34},(_,index)=>({id:100+index,name:'recursive_read',line:index+1,
        path:index===33 ? undefined : 'D:\\project\\src\\sample.cpp'}));
      const first={active:true,paused:true,token:'s1',sessionId:'A',thread:{id:7,name:'sensor'},frame:frames[0],
        frames:frames.slice(0,32),stackTotal:34,hasMore:true};
      const next={...first,frames,hasMore:false};
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const q=s=>root.querySelector(s),stack=q('.studio-stack'),search=q('.studio-stack input');
      const visible=()=>stack.querySelectorAll('li:not([hidden])');
      const query=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      const escape=node=>node.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      bar.trust(true);bar.update(first);
      check(!stack.querySelector('li'),'no hidden stack rendering');
      q('[data-debug-panel=stack]').click();
      const source=q('[data-frame="112"]');
      query('READ src/sample #12 L13');
      check(visible().length===1 && visible()[0].contains(source),'function, path, absolute depth and line');
      query('L1');check(visible().length===1 && visible()[0].contains(q('[data-frame="100"]')),'exact line');
      const more=bar.stack.more;
      query('read #34');more.click();
      check(more.hidden && !actions.length && stack.innerText.includes('Total frames · 34'),'avoid out of range reads');
      query('#32');check(!visible().length && stack.innerText.includes('0 / 32+') && !actions.length,'loaded rows only');
      check(more.textContent==='Load toward #32' && more.title.includes('four pages'),'explain bounded paging');
      stack.querySelector(':scope > button').click();
      check(actions.at(-1).op==='moreFrames' && actions.at(-1).threadId===7 && actions.at(-1).id===32,'explicit page request');
      bar.update({...first,loadingStack:true});bar.update(next);
      check(visible().length===1 && source.isConnected && search.value==='#32','appended rows inherit query');
      query('#33');check(q('[data-frame="133"]').disabled && !visible()[0].querySelector('.studio-inspect-frame').disabled,
        'even a frame without sources can have locals');
      escape(search);check(!search.value && !stack.hidden,'first escape clears');
      query('recursive');stack.scrollTop=source.parentNode.offsetTop-stack.offsetTop-115;
      const scroll=stack.scrollTop,inspect=source.parentNode.querySelector('.studio-inspect-frame');
      inspect.click();
      const op=actions.at(-1);
      check(scroll>0 && op.op==='inspect' && op.id===112 && op.threadId===7 && op.token==='s1','direct frame inspection');
      const back=q('.studio-back-stack');
      check(back.checkVisibility() && document.activeElement===back,'can return while waiting');
      const inspection={frameId:112,viewId:3,path:[],scopes:[],variables:[],watches:[]};
      bar.update({...next,inspection});
      const chooser=q('.studio-inspector select');
      bar.update({...next,inspection:{...inspection,watches:[{expression:'i',value:'4'}]}});
      check(chooser.value==='112' && chooser.isConnected && source.isConnected,'watch updates reuse both frame controls');
      back.click();bar.update(next);
      check(stack.scrollTop===scroll && document.activeElement===inspect && search.value==='recursive','exact stack return');
      check(actions.map(x=>x.op).join()==='moreFrames,inspect,inspectClose','no source jump or extra requests');
      inspect.click();escape(back);check(!stack.hidden && document.activeElement===inspect,'keyboard return');
      bar.update({...next,thread:{id:8,name:'other'}});
      inspect.click();
      check(!source.isConnected && !search.value && actions.at(-1).op==='inspectClose','thread change invalidates handles');
      q('.studio-inspect-frame').click();
      bar.update({active:true,sessionId:'A',token:'s2',paused:false});bar.update({...next,token:'s3',inspection});
      check(!back.checkVisibility() && !stack.querySelector('li'),'no stale return after resume');
    }}));

test('filtered stacks walk loaded matches, open sources in place and reveal neighbours on clear',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:48},(_,i)=>({id:47-i,name:i%2?'relay':'receive',path:i===2?'':'src/io.c',line:10+i}));
      const show=(count,token='s1')=>bar.update({active:true,paused:true,sessionId:'gdb',token,
        thread:{id:1,name:'sensor'},frames:frames.slice(0,count),hasMore:count<48});
      bar.trust(true);show(32);root.querySelector('[data-debug-panel=stack]').click();
      const q=s=>root.querySelector(s),panel=q('.studio-stack'),search=q('.studio-stack input');
      panel.style.width='min(100%,280px)';
      const nav=q('.studio-stack-nav'),[up,down]=nav.children;
      const check=(ok,why)=>{if(!ok)throw Error(why+' '+JSON.stringify(actions));};
      const type=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      const hit=()=>q('.studio-stack-match')?.value;
      const key=(target,key,options={})=>target.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,...options}));
      type('receive');search.focus();
      key(search,'ArrowDown',{isComposing:true});key(search,'ArrowDown',{shiftKey:true});
      check(hit()===undefined && !nav.hidden,'respect IME and selection');
      key(search,'ArrowUp');check(hit()===30 && document.activeElement===search,'wrap from first to last loaded match');
      key(search,'Enter');check(!panel.hidden && actions.at(-1).id===17,'open source in place');
      const row=q('.studio-stack-match'),top=panel.scrollTop;
      const counter=q('.studio-stack-context'),width=counter.offsetWidth;
      check(counter.textContent==='Context 16 / 32+','unfinished stack reports more frames');
      show(48);check(q('.studio-stack-match')===row && panel.scrollTop===top,'append does not reset the match');
      check(counter.textContent==='Context 24 / 48' && counter.offsetWidth===width,'last page keeps counter width without announcing more');
      down.click();check(hit()===32,'pick up newly appended matches');
      up.click();check(hit()===30,'go back');
      const source=q('[data-frame="47"]');
      source.click();check(hit()===0 && actions.at(-1).id===47,'start from a clicked result');
      key(source,'ArrowDown');key(search,'Enter');
      check(hit()===2 && actions.length===2,'no source request when location missing');
      key(search,'ArrowUp');up.click();
      check(hit()===46 && !actions.some(a=>a.op!=='frame'),'local navigation only');
      key(search,'Escape');
      const current=q('.studio-stack-match').getBoundingClientRect();
      check(!search.value && !panel.hidden && nav.hidden && hit()===46 && panel.scrollWidth<=panel.clientWidth &&
        current.top>=q('.studio-stack-tools').getBoundingClientRect().bottom &&
        current.bottom<=panel.getBoundingClientRect().bottom,'clear keeps the frame in the complete stack');
      type('#46');check(nav.hidden && hit()===undefined,'single result needs no arrows');
      key(search,'Enter');check(hit()===46 && actions.at(-1).id===1,'enter selects the only match');
      show(32,'s2');source.click();
      check(hit()===undefined && !search.value && actions.length===3,'no stale frame or selection');
      q('[data-frame="47"]').click();check(panel.hidden,'unfiltered source still closes the panel');
    }}));

test('stack keyboard inspection keeps its column and reuses loaded matches, including frames without source',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.querySelector('#commands'),(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:64},(_,i)=>({id:63-i,name:i%2?'reader':'relay',path:i===63?'':'src/main.c',line:i+1}));
      const state={active:true,paused:true,sessionId:'A',token:'stop',thread:{id:8,name:'queue'},frames,hasMore:true};
      bar.trust(true);bar.update(state);bar.panelButtons.stack.click();
      const {panel,search,rows}=bar.stack;
      panel.style.width='min(100%,280px)';
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const key=(key,options={})=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,...options}));
      rows[1].inspect.focus();key('End');
      check(document.activeElement===rows[63].inspect && panel.scrollTop>0,'reach the last loaded frame without paging');
      key('Home');key('ArrowDown');
      check(document.activeElement===rows[1].inspect && !actions.length,'keep the inspect column in the full stack');
      search.focus();search.value='reader';search.dispatchEvent(new Event('input'));
      const matches=bar.stack.filtered.items;
      key('ArrowUp');key('Enter',{shiftKey:true,isComposing:true});key('Enter',{ctrlKey:true,shiftKey:true});
      key('Enter');check(!actions.length,'no implicit fallback for a missing source or modified input');
      key('Enter',{shiftKey:true});
      check(actions.length===1 && actions[0].op==='inspect' && actions[0].id===0 && actions[0].threadId===8,
        'inspect the exact source-less recursion depth');
      bar.backToStack.click();
      check(document.activeElement===rows[63].inspect && matches===bar.stack.filtered.items && panel.scrollWidth<=panel.clientWidth,
        'return to the same filtered rows without a new read');
      key('ArrowUp');check(document.activeElement===rows[61].inspect,'move to the preceding matching inspect action');
      key('Home');check(document.activeElement===rows[1].inspect,'first match');
      key('End');check(document.activeElement===rows[63].inspect && actions.length===2,'last match without another request');
    }}));

test('seeking in a deep stack follows loaded matches and stays local until an explicit inspection',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.querySelector('#commands'),(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:512},(_,i)=>({id:900-i,name:i%2?'reader':'relay',path:'src/io.c',line:i+1}));
      const show=(n,token='one')=>bar.update({active:true,paused:true,sessionId:'A',token,thread:{id:8,name:'queue'},
        frames:frames.slice(0,n),hasMore:n<frames.length});
      bar.trust(true);show(32);bar.panelButtons.stack.click();
      const stack=bar.stack,{panel,search,rows,seek,scrubber}=stack;
      panel.style.width='min(100%,280px)';
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const type=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      const slide=value=>{seek.value=value;seek.dispatchEvent(new Event('input',{bubbles:true}));};
      check(scrubber.hidden,'short initial page stays compact');
      show(480);seek.focus();slide(304);
      check(stack.selected===rows[304] && seek.max==='479' && panel.scrollTop>0 && document.activeElement===seek &&
        seek.getAttribute('aria-valuetext')==='#304 · relay · io.c:305','slider uses absolute depth and describes the source');
      type('reader');const matches=stack.filtered.items;
      check(seek.max==='239' && !scrubber.hidden && seek.value==='0','only seek through matches');
      let reads=0;
      for (const row of rows) {
        const text=row.text;
        Object.defineProperty(row,'text',{get(){reads++;return text;}});
      }
      for (let i=0;i<240;i+=13) slide(i);
      slide(201);stack.context.click();show(512);
      check(stack.selected===rows[403] && seek.max==='255' && seek.value==='201' && !reads &&
        !actions.length && matches===stack.filtered.items,'context and page append keep the filtered rank without reads');
      stack.navigation.lastChild.click();
      check(seek.value==='202' && stack.selected===rows[405] && panel.scrollWidth<=panel.clientWidth,'follow the arrows');
      seek.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}));
      check(actions.length===1 && actions[0].op==='inspect' && actions[0].id===495,'inspect only on demand');
      bar.backToStack.click();type('#183');
      check(scrubber.hidden,'hide on short matches');
      show(32,'two');slide(7);
      check(!stack.selected && !stack.seekRow && actions.length===2,'no stale slider state at the next stop');
    }}));

test('restoring a cleared stack search reuses its exact depth, context and scroll without reading old frames',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.querySelector('#commands'),(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:512},(_,i)=>({id:i,name:i%2?'reader':'relay',path:'src/io.c',line:i+1}));
      const show=(n,token='one')=>bar.update({active:true,paused:true,sessionId:'A',token,thread:{id:8,name:'queue'},
        frames:frames.slice(0,n),hasMore:n<frames.length});
      bar.trust(true);show(480);bar.panelButtons.stack.click();
      const stack=bar.stack,{panel,search,rows,restore}=stack;
      panel.style.width='min(100%,280px)';
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const type=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      type('Reader  io.c');stack.navigation.firstChild.click();stack.context.click();
      const match=stack.selected,original=stack.filtered,scroll=panel.scrollTop;
      check(match.node.value===479 && scroll>0 && restore.hidden,'deep match in context');
      let reads=0;
      for (const row of rows) {
        const text=row.text;
        Object.defineProperty(row,'text',{get(){reads++;return text;}});
      }
      stack.clear.click();
      check(!restore.hidden && restore.title.endsWith('Reader  io.c') && stack.selected===match &&
        panel.scrollWidth<=panel.clientWidth,'clear retains the selected frame and offers a compact return');
      show(512);panel.scrollTop=0;restore.click();
      check(search.value==='Reader  io.c' && document.activeElement===search && stack.expanded && stack.selected===match &&
        stack.filtered===original && panel.scrollTop===scroll && rows.every(row=>!row.node.hidden) && !reads,'restore the same view');
      stack.context.click();type('');restore.click();stack.navigation.lastChild.click();
      check(!stack.expanded && rows[480].node.hidden && stack.selected===rows[481] && !reads && !actions.length,
        'native clear and restore preserve match ranks and append new pages locally');
      stack.clear.click();show(16,'two');restore.click();
      check(restore.hidden && !search.value && !stack.selected && !stack.recent.size,'another stop invalidates the return action');
    }}));

test('removing a stack search term restores the matching depth and scans only newly loaded frames',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.querySelector('#commands'),(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:512},(_,i)=>({id:i,name:i%2?'reader':'relay',path:'src/io.c',line:i+1}));
      const show=(n,token='one')=>bar.update({active:true,paused:true,sessionId:'A',token,thread:{id:8,name:'queue'},
        frames:frames.slice(0,n),hasMore:n<frames.length});
      bar.trust(true);show(480);bar.panelButtons.stack.click();
      const stack=bar.stack,{panel,search,rows,broaden}=stack;
      panel.style.width='min(100%,280px)';
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const type=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      type('reader');stack.navigation.firstChild.click();
      const anchor=stack.selected,original=stack.filtered;
      check(anchor.node.value===479 && broaden.hidden,'choose a later match');
      type('reader io.c');
      check(stack.selected===anchor && !broaden.hidden && panel.scrollWidth<=panel.clientWidth,'narrow without losing selection');
      type('reader io.c L999');show(512);
      check(!stack.selected && !stack.filtered.items.length && broaden.title.includes('l999'),'empty result offers undo');
      let reads=0;
      for (const row of stack.rows) {
        const text=row.text;
        Object.defineProperty(row,'text',{get(){reads++;return text;}});
      }
      broaden.click();
      check(stack.selected===anchor && stack.filtered.items.length===256 && document.activeElement===search &&
        reads===48,'test two terms only on the 32 newly loaded rows');
      broaden.click();
      check(stack.filtered===original && stack.selected===anchor && reads===80 && !actions.length &&
        search.value.trim()==='reader' && broaden.hidden,'reuse the root query without debugger reads');
      stack.navigation.lastChild.click();
      check(stack.selected.node.value===481,'restored rank includes the appended page');
      for (let i=0;i<9;i++) type('reader #'+i);
      check(stack.recent.size<=6,'bounded search history');
      show(16,'two');
      check(!stack.recent.size && !search.value && !rows[479].node.isConnected,'next stop discards cached handles');
    }}));

test('stack context toggles neighbours without losing search, selection or appended frames',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:64},(_,i)=>({id:63-i,name:i%4?'call':'relay',path:'src/io.c',line:i+1}));
      const show=(count,token='s1',inspection)=>bar.update({active:true,paused:true,token,sessionId:'gdb',
        thread:{id:1,name:'sensor'},frame:frames[0],frames:frames.slice(0,count),hasMore:count<64,inspection});
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const q=s=>root.querySelector(s),panel=q('.studio-stack'),search=q('.studio-stack input');
      const context=q('.studio-stack-context'),tools=q('.studio-stack-tools');
      const type=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      const visible=()=>panel.querySelectorAll('li:not([hidden])').length;
      const centered=node=>node.getBoundingClientRect().top>=tools.getBoundingClientRect().bottom-1 &&
        node.getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom+1;
      bar.trust(true);show(32);q('[data-debug-panel=stack]').click();
      panel.style.width='min(100%,280px)';
      panel.scrollTop=9999;context.click();
      check(centered(q('[data-frame="63"]')) && context.textContent==='#0 / 32+','locate stack top locally');
      type('relay');q('.studio-stack-nav button').click();
      const row=q('.studio-stack-match');
      check(row.value===28 && visible()===8 && context.textContent==='Context 8 / 32+','select deep match');
      context.click();
      check(visible()===32 && centered(row) && search.value==='relay' && !actions.length &&
        context.getAttribute('aria-expanded')==='true' && panel.scrollWidth<=panel.clientWidth,'show neighbourhood');
      q('[data-frame="36"]').click();
      check(actions.at(-1).id===36 && q('.studio-stack-match')===row,'neighbour source preserves anchor');
      show(64);
      check(visible()===64 && context.textContent==='Matches 16 / 64','new frames join expanded results');
      context.click();
      check(visible()===16 && centered(row) && q('.studio-stack-match')===row && actions.length===1,'restore exact match');
      q('.studio-stack-nav button:last-child').click();
      check(q('.studio-stack-match').value===32,'continue in loaded order');
      context.click();type('#61');
      check(visible()===1 && context.getAttribute('aria-expanded')==='false','new filter leaves context mode');
      context.click();
      check(q('.studio-stack-match').value===61 && visible()===64,'first match works without navigation arrows');
      const neighbour=q('[data-frame="3"]').parentNode.querySelector('.studio-inspect-frame');
      neighbour.click();
      show(64,'s1',{frameId:3,viewId:1,path:[],scopes:[],variables:[],watches:[]});
      q('[data-debug-panel=stack]').click();type('#61');
      check(visible()===1 && context.getAttribute('aria-expanded')==='false','preview has independent filter');
      q('.studio-back-inspector').click();q('.studio-back-stack').click();
      check(visible()===64 && q('.studio-stack-match').value===61 && document.activeElement===neighbour &&
        actions.map(a=>a.op).join()==='frame,inspect,inspectClose','restore search context after inspecting a neighbour');
      type('#99');check(context.disabled && !visible(),'no empty context');
      show(32,'s2');
      check(!search.value && !row.isConnected && !context.hasAttribute('aria-expanded') && actions.length===3,
        'new stop invalidates the context');
    }}));

test('only a confirmed stack return restores that thread’s search, scroll and selector focus',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
      const threads=[{id:4,name:'worker'},{id:7,name:'idle'}];
      const show=(index,count,restoredStack=false,token='s1')=>bar.update({active:true,paused:true,sessionId:'gdb',token,
        threads,thread:threads[index],restoredStack,frames:Array.from({length:count},(_,i)=>({
          id:index*100+i,name:i%2?'relay':'receive',path:'src/io.c',line:i+1}))});
      bar.trust(true);show(0,64);
      root.querySelector('[data-debug-panel=stack]').click();
      const stack=root.querySelector('.studio-stack'),input=stack.querySelector('input');
      const type=value=>{input.value=value;input.dispatchEvent(new Event('input'));};
      const check=(ok,why)=>{if(!ok)throw Error(why);};
      const choose=index=>{
        const picker=stack.querySelector('select');
        picker.focus();picker.value=String(threads[index].id);picker.dispatchEvent(new Event('change'));
        check(actions.at(-1).op==='thread' && actions.at(-1).id===threads[index].id,'select thread');
      };
      type('relay');stack.scrollTop=180;
      choose(1);show(1,0);show(1,32);
      check(!input.value && !stack.scrollTop,'a fresh stack starts with no filter');
      type('#10');choose(0);show(0,64,true);
      check(input.value==='relay' && stack.scrollTop===180 && stack.querySelectorAll('li:not([hidden])').length===32,
        'filtered pages and scroll restored');
      check(document.activeElement===stack.querySelector('select'),'thread selector retains keyboard focus');
      choose(1);show(1,32,true);
      check(input.value==='#10' && stack.querySelectorAll('li:not([hidden])').length===1,'other filter restored independently');
      choose(0);show(0,32);
      check(!input.value && !stack.scrollTop,'a new read discards the old filter');
      show(1,32,true,'s2');
      check(!input.value && actions.length===4,'no old filter or request at another stop');
    }}));

test('the stack toolbar reveals the inspected frame in context without replacing the filtered entry point',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:64},(_,i)=>({id:63-i,name:i%2?'relay':'visit',path:'src/log.c',line:i+1}));
      const paused={active:true,paused:true,token:'s1',sessionId:'a',thread:{id:7,name:'worker'},frame:frames[0],frames};
      const show=depth=>bar.update({...paused,inspection:{frameId:frames[depth].id,viewId:depth,
        path:[{name:'Locals',ref:4},{name:'request',ref:10}],scopes:[],watches:[],
        variables:Array.from({length:40},(_,i)=>({name:'item'+i,value:String(i)}))}});
      const q=s=>root.querySelector(s),check=(ok,why)=>{if(!ok)throw Error(why+' '+JSON.stringify(actions));};
      const stack=q('.studio-stack'),panel=q('.studio-inspector'),inspect=q('[data-debug-panel=inspector]');
      const toggle=q('[data-debug-panel=stack]'),search=q('.studio-stack input'),query=q('.studio-value-tools input');
      const type=(input,text)=>{input.value=text;input.dispatchEvent(new Event('input'));};
      const back=q('.studio-back-inspector'),escape=()=>back.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      bar.trust(true);bar.update(paused);toggle.click();type(search,'#4');
      stack.style.width='min(100%,295px)';
      const origin=q('[data-frame="59"]').parentNode.querySelector('.studio-inspect-frame');
      origin.click();show(4);
      const choice=q('.studio-inspected-frame select');
      choice.value='18';choice.dispatchEvent(new Event('change'));show(45);
      type(query,'item');panel.scrollTop=86;
      const table=q('.studio-debug-values');
      toggle.click();
      const current=q('.studio-stack [aria-current]');
      check(current.contains(q('[data-frame="18"]')) && current.contains(document.activeElement) &&
        back.textContent.includes('#45') && !search.value && !stack.hidden && panel.hidden,'real inspected depth outside query');
      check(current.getBoundingClientRect().top>=q('.studio-stack-tools').getBoundingClientRect().bottom &&
        current.getBoundingClientRect().bottom<=stack.getBoundingClientRect().bottom &&
        stack.scrollWidth<=stack.clientWidth,'highlight fits below sticky search');
      stack.scrollTop=0;q('.studio-stack-context').click();
      check(stack.scrollTop>0 && q('.studio-stack-match')===current && q('.studio-stack-context').textContent==='#45 / 64',
        'return to inspected depth without another read');
      type(search,'relay');show(45);back.click();
      check(panel.scrollTop===86 && !panel.hidden && table===q('.studio-debug-values') && query.value==='item' &&
        choice.value==='18' && search.value==='#4' && !current.hasAttribute('aria-current'),'restore both views');
      toggle.click();escape();toggle.click();inspect.click();
      toggle.click();current.querySelector('.studio-inspect-frame').click();
      check(actions.map(a=>a.op).join()==='inspect,inspect' && !panel.hidden,'all return paths avoid extra DAP requests');
      toggle.click();q('[data-frame="0"]').parentNode.querySelector('.studio-inspect-frame').click();
      check(actions.at(-1).id===0 && actions.at(-1).threadId===7 && actions.length===3,'select a different frame once');
      show(63);toggle.click();check(back.textContent.includes('#63'),'zero handle is a real frame');back.click();
      q('.studio-back-stack').click();
      check(!stack.hidden && search.value==='#4' && document.activeElement===origin &&
        q('.studio-stack-match')===origin.parentNode && actions.at(-1).op==='inspectClose',
        'explicit back still restores the original filtered row and closes inspection');
      origin.click();show(4);toggle.click();
      bar.update({...paused,paused:false,token:'s2'});bar.update({...paused,token:'s3'});
      check(back.hidden && !stack.querySelector('li') && !search.value,'no stale row, query or return after resume');
      paused.token='s4';paused.threads=[paused.thread,{id:9,name:'main'}];
      show(4);toggle.click();
      const thread=q('.studio-stack-thread select');
      thread.value='9';thread.dispatchEvent(new Event('change'));
      check(actions.at(-2).op==='inspectClose' && actions.at(-1).op==='thread' && actions.at(-1).id===9 &&
        back.hidden && !stack.hidden && !stack.querySelector('[aria-current]'),'thread selection ends the inspection');
    }}));

test('the inspector steps through loaded frames in stack order and reveals the inspected source without closing',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
      const frames=[
        {id:57,name:'recursive',line:6,path:'D:\\project\\src\\'+'very_long_name'.repeat(8)+'.cpp'},
        {id:0,name:'recursive',line:24,sourceReference:22,sourceName:'generated.cpp'},
        {id:11,name:'bridge',line:0}
      ];
      const paused={active:true,paused:true,token:'s1',sessionId:'A',thread:{id:7},frame:frames[0],
        frames:frames.slice(0,2),hasMore:true};
      const state=(id,extra={})=>({...paused,inspection:{frameId:id,viewId:1,path:[],scopes:[],variables:[],watches:[]},...extra});
      const check=(ok,why)=>{if (!ok) throw Error(why+' '+JSON.stringify(actions));};
      const q=s=>root.querySelector(s);
      bar.trust(true);bar.update(paused);q('[data-debug-panel=inspector]').click();bar.update(state(57));
      const panel=q('.studio-inspector'),choice=q('.studio-inspected-frame select'),source=q('.studio-frame-source');
      const previous=q('.studio-frame-previous'),next=q('.studio-frame-next'),first=choice.options[0];
      panel.style.width='min(100%,290px)';
      check(previous.disabled && !next.disabled && choice.selectedIndex===0 && source.title.includes('L6') &&
        panel.scrollWidth<=panel.clientWidth,'fit a long source at stack depth zero');
      next.click();
      check(actions.at(-1).op==='inspect' && actions.at(-1).id===0 && actions.at(-1).threadId===7,'frame ids are not ordinals');
      const parent=state(0);
      bar.update({...parent,inspection:{...parent.inspection,busy:true}});
      previous.click();source.click();
      check(actions.length===2,'no overlapping reads or source jumps while busy');
      bar.update(parent);
      check(choice.selectedIndex===1 && first===choice.options[0] && next.disabled && !previous.disabled,
        'reuse the choices and do not fetch an unloaded caller');
      source.click();
      check(!panel.hidden && source.title.includes('generated.cpp L24') && actions.at(-1).op==='frame' &&
        actions.at(-1).id===0 && actions.at(-1).threadId===7,'use the loaded frame even for adapter-owned sources');
      q('[data-debug=frame]').click();
      check(actions.at(-1).op==='frame' && actions.at(-1).id===undefined,'pause location stays separate');
      bar.update(state(0,{frames,hasMore:false}));
      check(choice.length===3 && !next.disabled && choice.options[0]===first,'append a loaded page in place');
      next.click();bar.update(state(11,{frames,hasMore:false}));
      source.click();next.click();
      check(source.disabled && next.disabled && actions.length===5,'no source or unobserved frame');
      previous.click();
      check(actions.at(-1).id===0 && actions.at(-1).op==='inspect','move back toward the pause');
      bar.update(state(0,{frames,hasMore:false}));
      choice.value='57';choice.dispatchEvent(new Event('change'));
      check(actions.at(-1).id===57 && actions.length===7,'direct selection still works');
      bar.update(state(0,{thread:{id:9}}));
      previous.click();source.click();choice.dispatchEvent(new Event('change'));
      check(!choice.isConnected && actions.length===7,'old controls cannot use handles in another thread');
      bar.update(state(11,{token:'s2',frames:[frames[2]],frame:frames[2]}));
      check(q('[data-debug=frame]').disabled && q('.studio-frame-previous').hidden && q('.studio-frame-next').hidden,
        'a single frame with no source offers no unavailable navigation');
    }}));

test('inspect only the original stack matches across functions and return without searching the stack again',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.querySelector('#commands'),(_,en)=>en,(_,a)=>actions.push(a));
      const frames=Array.from({length:64},(_,i)=>({id:63-i,name:i%2?'push':'pull',path:i%9?'src/ui.c':'src/queue.c',line:i+1}));
      const state={active:true,paused:true,sessionId:'A',token:'stop',thread:{id:8,name:'queue'},frames,frame:frames[0]};
      const inspect=(depth,extra={})=>bar.update({...state,inspection:{frameId:frames[depth].id,viewId:depth+1,
        path:[],scopes:[],watches:[],variables:[]},...extra});
      const check=(ok,why)=>{if (!ok) throw Error(why+' '+JSON.stringify(actions));};
      bar.trust(true);bar.update(state);bar.panelButtons.stack.click();
      const {search,rows}=bar.stack;
      search.value='queue.c';search.dispatchEvent(new Event('input'));
      const initial=bar.stack.filtered;
      rows[45].inspect.click();inspect(45);
      bar.inspector.panel.style.width='min(100%,276px)';
      const {results,matches,choice,next,previous}=bar.inspector.framePicker;
      const original=choice.options[45];
      check(!results.hidden && results.textContent==='Filtered 6/8' && results.title.includes('queue.c'),'show original matches');
      results.click();
      check(choice.length===8 && choice.options[5]===original && actions.length===1 &&
        next.title.includes('#54 pull') && previous.title.includes('#36 pull'),'reuse actual loaded matches');
      next.click();
      check(actions.at(-1).id===9 && actions.at(-1).threadId===8,'correct handle for a different function');
      inspect(54);
      check(results.textContent==='Filtered 7/8' && choice.selectedIndex===6 &&
        bar.inspector.panel.scrollWidth<=bar.inspector.panel.clientWidth,'follow search even across function names');
      matches.click();
      check(choice.length===4 && results.getAttribute('aria-pressed')==='false','same-name scope remains independent');
      results.click();results.click();
      check(choice.length===64 && choice.options[45]===original && actions.length===2,'restore the full list in place');
      bar.backToStack.click();
      check(search.value==='queue.c' && bar.stack.filtered===initial && document.activeElement===rows[45].inspect,
        'back preserves the original search and inspected entry');
      rows[36].inspect.click();inspect(36);
      const stale=bar.inspector.framePicker.results;
      inspect(36,{token:'new'});
      stale.click();
      check(!stale.isConnected && bar.inspector.framePicker.results.hidden,'the search cannot cross a stop');
    }}));

test('the inspector skips intervening frames by name and source without losing depth, selection or thread boundaries',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
      const frames=[
        {id:12,name:'walk',path:'D:\\src\\tree.cc',line:18},
        {id:21,name:'relay',path:'D:/src/tree.cc',line:8},
        {id:0,name:'walk',path:'D:/src/tree.cc',line:12},
        {id:23,name:'walk',path:'D:/lib/tree.cc',line:18},
        {id:35,name:'walk',sourceName:'tree.cc',line:12},
        {id:13,name:'walk',path:'D:/src/tree.cc',line:21},
        {id:37,name:'walk',sourceReference:7,sourceName:'tree.cc',line:12},
        {id:38,name:'walk',sourceReference:8,sourceName:'tree.cc',line:12},
        {id:39,name:'walk',sourceReference:7,sourceName:'tree.cc',line:21},
        {id:40,name:'walk',sourceName:'tree.cc',line:12},
        {id:41,name:'??',path:'D:/src/tree.cc',line:18},
        {id:42,name:'??',path:'D:/src/tree.cc',line:21}
      ];
      const paused={active:true,paused:true,sessionId:'A',token:'s1',thread:{id:8},frame:frames[0],frames};
      const show=(id,extra={})=>bar.update({...paused,inspection:{
        frameId:id,viewId:1,path:[],scopes:[],variables:[],watches:[]},...extra});
      const q=s=>root.querySelector(s);
      const check=(ok,why)=>{if (!ok) throw Error(why+' '+JSON.stringify(actions));};
      bar.trust(true);bar.update(paused);q('[data-debug-panel=inspector]').click();
      show(12,{frames:frames.slice(0,3),hasMore:true});
      const choice=q('.studio-inspected-frame select'),matches=q('.studio-frame-matches');
      const next=q('.studio-frame-next'),previous=q('.studio-frame-previous'),first=choice.options[0];
      check(matches.textContent==='Matches 1/2' && choice.length===3 && next.title.includes('#1 relay'),'default stack');
      matches.click();
      check(choice.length===2 && previous.disabled && next.title.includes('#2 walk') && actions.length===1,'filter locally');
      next.click();
      check(actions.at(-1).id===0 && actions.at(-1).threadId===8,'skip the relay using the real handle');
      show(0,{frames:frames.slice(0,3),hasMore:true});
      check(next.disabled && !previous.disabled && choice.selectedIndex===1,'stop at last loaded match');
      show(0);
      check(choice.length===3 && !next.disabled && matches.textContent==='Matches 2/3' &&
        choice.options[2].textContent==='#5 walk' && first===choice.options[0],'append matches without renumbering');
      choice.value='13';choice.dispatchEvent(new Event('change'));
      check(actions.at(-1).id===13 && choice.value==='0','translate filtered ordinal and wait for confirmation');
      show(13);
      matches.click();
      check(choice.length===frames.length && choice.selectedIndex===5 && matches.getAttribute('aria-pressed')==='false' &&
        first===choice.options[0] && actions.length===3,'restore full stack and reuse selection without a read');
      matches.click();show(37);
      check(choice.length===frames.length && matches.textContent==='Matches 1/2','switching groups restores all frames');
      matches.click();previous.click();
      check(choice.length===2 && choice.options[1].value==='39' && actions.length===3,'match by adapter source handle');
      show(35);check(matches.hidden && choice.length===frames.length,'source name alone cannot match');
      show(41);check(matches.hidden,'unknown function names cannot match');
      show(12);matches.click();show(12,{thread:{id:9}});
      matches.click();next.click();
      check(!choice.isConnected && q('.studio-inspected-frame select').length===frames.length && actions.length===3,
        'stale filter and actions cannot cross threads');
      q('.studio-frame-matches').click();show(12,{thread:{id:9},token:'s2'});
      check(q('.studio-inspected-frame select').length===frames.length,'new stop clears the frame filter');
    }}));

test('direct same-source frame switches compare only readable unambiguous root locals without extra DAP requests',async()=>{
  const h=fixture(),a=h.connect('gdb');
  const frame=(id,path,line)=>({id,name:'walk',line,source:{path}});
  a.results.threads=()=>({threads:[{id:4,name:'a'},{id:5,name:'b'}]});
  a.results.stackTrace=()=>({stackFrames:[frame(0,'D:\\src\\walk.cc',19),frame(51,'D:/lib/walk.cc',15),
    frame(4,'D:/src/walk.cc',12)]});
  a.results.scopes=({frameId})=>({scopes:[{name:'Locals',variablesReference:frameId+1},
    {name:'Registers',variablesReference:99}]});
  a.results.variables=({variablesReference:ref})=>{
    const top=ref===1,value=top?'33':'34';
    const row=(name,extra)=>({name,type:'int',value,...extra});
    const rows=[row('input'),row('same',{value:'42'}),row('hidden'),row('pending',{presentationHint:{lazy:top}}),
      row('bad',{value:top?'<optimized out>':value}),row('error',{error:top?'not readable':undefined}),
      row('typed',{type:top?'int':'long'}),row('scoped',{evaluateName:top?'a::v':'b::v'}),
      {name:'noIdentity',value},row('ptr',{variablesReference:700,value:'0'})];
    if (top) rows.push(row('hidden'));
    return {variables:top?rows:rows.reverse()};
  };
  a.event('stopped',{threadId:4,allThreadsStopped:true});await turn();
  const inspect=async id=>{await h.command('inspect',undefined,id);return h.state().inspection;};
  const changes=model=>model.variables.filter(row=>row.previous!==undefined).map(row=>[row.name,row.previous,row.value]);
  await inspect(0);
  const start=h.calls.length;
  const caller=await inspect(4);
  assert.deepEqual(h.calls.slice(start).map(call=>call[1]),['scopes','variables']);
  assert.equal(caller.previousLine,undefined);
  assert.equal(caller.comparedFrameId,0);
  assert.deepEqual(changes(caller),[['input','33','34']]);
  const source={op:'comparisonSource',threadId:4,token:h.state().token,
    id:{frameId:4,viewId:caller.viewId,line:1234,path:'ignored'}};
  await h.controls.handle(source);
  assert.deepEqual(h.opened[0][0],h.state().frames[0]);
  assert.equal(h.state().inspection,caller);
  assert.equal(h.calls.length,start+2);
  await h.browse('expand',0);
  await h.controls.handle(source);
  assert.equal(h.opened.length,1);
  assert.equal(h.state().inspection.comparedFrameId,undefined);
  await h.browse('parent',0);
  assert.deepEqual(changes(h.state().inspection),[['input','33','34']]);
  const back=await inspect(0);
  assert.equal(back.comparedFrameId,4);
  assert.deepEqual(changes(back),[['input','34','33']]);
  a.tracker.onDidSendMessage({type:'response',command:'setVariable',success:true});
  assert.equal((await inspect(4)).comparedFrameId,undefined);
  assert.equal((await inspect(51)).comparedFrameId,undefined);
  assert.equal((await inspect(0)).comparedFrameId,undefined);
  await h.browse('scope',1);
  assert.equal((await inspect(4)).comparedFrameId,undefined);
  await h.command('thread',undefined,5);
  assert.equal(h.state().thread.id,5);
  assert.equal(h.state().inspection.comparedFrameId,undefined);
  assert.equal((await inspect(4)).comparedFrameId,0);
  a.event('continued',{threadId:5,allThreadsContinued:true});
  a.event('stopped',{threadId:5});await turn();
  assert.equal(h.state().inspection.comparedFrameId,undefined);
});

test('the inspector labels, filters and navigates frame differences separately from step changes',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const root=document.getElementById('commands'),actions=[];
      const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
      const frames=[0,40,13,14].map((id,index)=>({id,name:index===1?'relay':'walk',path:'src/tree.cc',line:index+10}));
      const paused={active:true,paused:true,token:'s1',sessionId:'A',thread:{id:4},frame:frames[0],frames};
      const show=(frameId,extra={})=>bar.update({...paused,inspection:{
        frameId,viewId:frameId,path:[],scopes:[],variables:[],watches:[{expression:'t',value:'4'}],...extra}});
      const variables=[{name:'a',previous:'33',value:'34'},{name:'same',value:'42'},
        {name:'b',previous:'long_'.repeat(55),value:'new'}];
      const q=s=>root.querySelector(s),check=(ok,why)=>{if(!ok)throw Error(why);};
      bar.trust(true);bar.update(paused);q('[data-debug-panel=inspector]').click();show(0);
      const panel=q('.studio-inspector'),tools=q('.studio-step-changes'),filter=tools.querySelector(':scope > button');
      panel.style.width='min(100%,290px)';
      q('.studio-frame-matches').click();q('.studio-frame-next').click();
      show(13,{busy:true});show(13,{comparedFrameId:0,variables});
      check(!tools.hidden && tools.textContent.includes('vs #0 · 2 differences') &&
        filter.textContent==='Differences only' && q('.studio-frame-pair').getAttribute('aria-label')==='a · #0 33 · #2 34',
        'reference is real depth zero, no step or renumbering');
      filter.click();
      check(root.querySelectorAll('dd:not([hidden])').length===2 && q('.studio-watch-row').hidden,'filter only comparable locals');
      q('[aria-label="Next difference"]').click();
      check(q('dd[aria-current]').textContent.includes('33') && panel.scrollWidth<=panel.clientWidth,'local navigation fits');
      q('.studio-frame-next').click();show(14,{busy:true});show(14,{comparedFrameId:13,variables});
      check(filter.getAttribute('aria-pressed')==='true' && tools.textContent.includes('vs #2') &&
        actions.length===3,'carry the filter through a busy notification without extra requests');
      const source=q('.studio-change-source');
      source.click();
      check(source.title.includes('comparison frame') && actions.at(-1).op==='comparisonSource' &&
        actions.at(-1).id.frameId===14 && filter.getAttribute('aria-pressed')==='true','reveal without switching frame');
      q('[data-values=watches]').click();
      source.click();
      check(tools.hidden && !q('.studio-watch-row').hidden && actions.length===4,'hidden comparison cannot navigate');
      q('[data-values=all]').click();
      show(14,{variables:[{name:'a',value:'34'}]});
      check(tools.hidden && !q('.studio-frame-pair'),'unchanged view id cannot retain an invalidated baseline');
      show(0,{previousLine:6,variables});
      check(filter.textContent==='Changes only' && tools.textContent.includes('Previous step L6') &&
        q('.studio-value-pair').textContent.includes('33 → 34'),'restore step semantics');
    }}));

test('a debugger-owned source uses its session reference; only the latest frame click at that stop may finish',async()=>{
  const h=fixture(),a=h.connect('gdb'),pending=[];
  a.results.stackTrace=()=>({stackFrames:[
    {id:3,name:'inlined',line:7,source:{name:'generated.cpp',sourceReference:18}},
    {id:5,name:'main',line:12,source:{path:'src/main.c'}}]});
  h.controls.showFrame=(frame,scope,current,session)=>pending.push({frame,scope,current,session});
  a.event('stopped',{threadId:4});await turn();
  const select=id=>h.controls.handle({op:'frame',threadId:4,token:h.state().token,id});
  await select(3);
  assert.equal(pending[0].frame.sourceReference,18);assert.equal(pending[0].session,a.session);
  await select(5);
  assert.equal(pending[0].current(),false);assert.equal(pending[1].current(),true);
  a.event('continued',{allThreadsContinued:true});
  assert.equal(pending[1].current(),false);
  h.controls.dispose();
});

test('stop interrupts a pending step using stable session identity and waits for a halt event, not pause acknowledgement',async()=>{
  const h=fixture(),a=h.connect('arm'),other=h.connect('other',{uri:'fixture:other'});
  a.event('stopped',{threadId:4});await turn();
  const original=h.state();let finishStep;
  a.results.next=()=>{
    a.tracker.onWillReceiveMessage({type:'request',seq:13,command:'next',arguments:{threadId:4}});
    return new Promise(resolve=>{finishStep=resolve;});
  };
  const step=h.command('next');
  assert.notEqual(h.state().token,original.token);
  await h.controls.handle({op:'stop',token:original.token,sessionId:other.session.id});
  assert.ok(!h.calls.some(row=>row[1]==='stop' || row[1]==='pause'));
  const exit=()=>h.controls.handle({op:'stop',token:original.token,sessionId:original.sessionId});
  const first=exit(),second=exit();
  await turn();
  assert.deepEqual(h.calls.at(-1),['arm','pause',{threadId:4}]);
  assert.equal(h.state().stopping,true);
  assert.ok(!h.calls.some(row=>row[1]==='stop'));
  a.event('stopped',{threadId:4,reason:'pause'});
  await Promise.all([first,second]);
  assert.deepEqual(h.calls.filter(row=>row[1]==='stop'),[['arm','stop']]);
  a.event('terminated');finishStep();await step;
  assert.deepEqual(h.pauseFailures,[]);assert.equal(h.state().active,false);
});

test('a hung adapter thread query cannot block exit; its late reply cannot interrupt a replacement',async()=>{
  const h=fixture(),a=h.connect('slow');
  a.event('continued',{allThreadsContinued:true});
  let respond;
  a.results.threads=()=>new Promise(resolve=>{respond=resolve;});
  await h.controls.handle({op:'stop',sessionId:'slow'});
  assert.deepEqual(h.pauseFailures,[['slow','Target pause timed out']]);
  assert.deepEqual(h.calls.at(-1),['slow','stop']);
  a.event('terminated');
  h.connect('replacement').event('continued',{threadId:9});
  respond({threads:[{id:4}]});await turn();
  assert.ok(!h.calls.some(([,op])=>op==='pause'));
  await h.controls.handle({op:'stop',sessionId:'slow'});
  assert.equal(h.state().sessionId,'replacement');
});

function editRequest(state,index,value) {
  const {token,thread,inspection:{frameId,viewId,variables,path}}=state;
  return {op:'setValue',token,threadId:thread.id,
    id:{frameId,viewId,ref:path.at(-1).ref,index,name:variables[index].name,value}};
}

test('the studio inspector addresses the requested frame and scope, updates watches, and discards stale memory data',async()=>{
  const h=fixture(),a=h.connect('arm');let value='5';
  a.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{
    supportsReadMemoryRequest:true,supportsDisassembleRequest:true,supportsSetVariable:true}});
  a.results.stackTrace=()=>({stackFrames:[{id:12,name:'f',instructionPointerReference:'0x2000'}]});
  a.results.scopes=({frameId})=>{assert.equal(frameId,12);return {scopes:[
    {name:'Locals',variablesReference:50},{name:'Registers',variablesReference:60,expensive:true}]};};
  a.results.variables=({variablesReference})=>({variables:[{name:variablesReference===50?'counter':'r0',value,variablesReference:0}]});
  a.results.evaluate=({expression,frameId})=>{assert.equal(expression,'counter');assert.equal(frameId,12);return {result:value};};
  a.results.setVariable=args=>{assert.deepEqual(args,{variablesReference:50,name:'counter',value:'7'});value='7';return {value};};
  a.results.disassemble=args=>{assert.equal(args.memoryReference,'0x2000');return {instructions:[{address:'0x2000',instruction:'mov r0, r1'}]};};
  a.event('stopped',{threadId:4});await turn();
  const act=(op,id)=>h.controls.handle({op,id,token:h.state().token});
  await act('inspect',12);assert.equal(h.state().inspection.variables[0].name,'counter');
  await h.browse('scope',1);assert.equal(h.state().inspection.variables[0].name,'r0');
  await h.browse('scope',0);await act('watchAdd','counter');await h.controls.handle(editRequest(h.state(),0,'7'));
  assert.equal(h.state().inspection.watches[0].value,'7');
  assert.equal(h.state().inspection.variables[0].value,'7');
  await act('assembly','');assert.deepEqual(h.state().inspection.listing,['0x2000  mov r0, r1']);
  a.results.readMemory=args=>{assert.deepEqual(args,{memoryReference:'0x3000',count:64});
    return {address:'0x3000',data:'3q2+7w==',unreadableBytes:60};};
  await act('memory','0x3000');assert.deepEqual(h.state().inspection.listing,['0x3000  de ad be ef']);
  assert.equal(h.state().inspection.unreadableBytes,60);
  let finish;
  a.results.readMemory=()=>new Promise(resolve=>{finish=resolve;});
  const pending=act('memory','0x3000');
  a.event('continued',{threadId:4});a.event('stopped',{threadId:4});await turn();
  finish({address:'0x3000',data:'AQ=='});await pending;
  assert.equal(h.state().inspection.listing,undefined);
  assert.deepEqual(h.state().inspection.watches,[{expression:'counter',value:'7'}]);
});

function inspecting(t) {
  const h=fixture(),a=h.connect('arm');
  t.after(()=>{h.controls.dispose();h.runtime.dispose();});
  // Webviews receive snapshots. Mutating an old model cannot publish a new value.
  h.controls.send=state=>h.states.push(structuredClone(state));
  a.results.stackTrace=()=>({stackFrames:[{id:4,name:'main'},{id:7,name:'caller'}]});
  a.results.scopes=({frameId})=>({scopes:[{name:'Locals',variablesReference:frameId+10}]});
  a.results.variables=({variablesReference})=>({variables:[{name:'counter',value:String(variablesReference-10)}]});
  a.results.evaluate=({frameId,expression})=>({result:expression+'@'+frameId});
  const act=(op,id)=>h.command(op,h.state().token,id);
  const calls=op=>h.calls.filter(row=>row[1]===op).map(row=>row[2]);
  return {...h,...a,act,calls};
}

function frameReturn({token,thread,inspection:{viewId,back}}) {
  return {op:'inspectBack',threadId:thread.id,token,id:{viewId,backViewId:back.viewId}};
}

test('ordinary frame selection reuses only root locals and compares the frames just selected',async t=>{
  const h=inspecting(t);
  h.results.stackTrace=()=>({stackFrames:[4,7,9].map(id=>({id,name:'visit',source:{path:'tree.c'}}))});
  h.results.variables=({variablesReference:ref})=>({variables:[
    {name:'index',type:'int',evaluateName:'index',value:String(ref)},
    {name:'job',value:'{...}',variablesReference:81}]});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  const first=h.state().inspection;
  await h.controls.handle({op:'watchVariable',token:h.state().token,threadId:4,
    id:{frameId:4,ref:14,index:0,expression:'index'}});
  await h.browse('expand',1);
  await h.act('inspect',7);await h.act('inspect',9);
  for (const [id,prior] of [[4,9],[7,4],[9,7]]) {
    await h.act('inspect',id);
    const view=h.state().inspection;
    assert.equal(view.restoredViewId,undefined);
    assert.notEqual(view.viewId,first.viewId);
    assert.deepEqual(view.path,[{name:'Locals',ref:id+10}]);
    assert.equal(view.variables[0].value,String(id+10));
    assert.equal(view.variables[0].previous,String(prior+10));
    assert.equal(view.watches[0].value,'index@'+id);
  }
  assert.equal(h.calls('scopes').length,3);
  assert.equal(h.calls('variables').length,4);
  assert.deepEqual(h.calls('evaluate').map(row=>row.frameId),[7,9,4,7,9]);
});

test('cached roots expire on writes, free-form evaluation, thread change and resume',async t=>{
  const h=inspecting(t);
  h.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{supportsSetVariable:true}});
  h.results.threads=()=>({threads:[{id:4},{id:8}]});
  let value='before';
  h.results.variables=()=>({variables:[{name:'item',value}]});
  const stop=async()=>{h.event('stopped',{threadId:4,allThreadsStopped:true});await turn();};
  await stop();await h.act('inspect');await h.act('inspect',7);
  h.results.setVariable=args=>{value=args.value;return {value};};
  await h.controls.handle(editRequest(h.state(),0,'changed'));
  await h.act('inspect',4);
  assert.equal(h.state().inspection.variables[0].value,'changed');
  await h.act('inspect',7);
  value='after write';
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  await h.act('inspect',4);
  assert.equal(h.state().inspection.variables[0].value,value);
  await h.act('inspect',7);
  value='after evaluation';
  await h.act('watchAdd','probe()');await h.act('inspect',4);
  assert.equal(h.state().inspection.variables[0].value,value);
  await h.act('inspect',7);
  value='other thread';
  await h.act('thread',8);
  assert.equal(h.state().thread.id,8);
  assert.equal(h.state().inspection.variables[0].value,value);
  await h.act('inspect',7);
  value='next stop';
  h.event('continued',{allThreadsContinued:true});await stop();
  assert.equal(h.state().inspection.variables[0].value,value);
});

test('recent frame roots share a bounded budget and omit unconfirmed default scopes',async t=>{
  const h=inspecting(t);
  h.results.stackTrace=()=>({stackFrames:Array.from({length:13},(_,id)=>({id,name:'visit'}))});
  h.results.scopes=({frameId})=>({scopes:[{name:frameId===12 ? 'Globals' : 'Locals',variablesReference:frameId+10}]});
  h.results.variables=({variablesReference:ref})=>({variables:Array(ref>=20 ? 2100 : 1).fill({name:'n',value:'1'})});
  h.event('stopped',{threadId:4});await turn();
  for (let i=0;i<10;i++) await h.act('inspect',i);
  await h.act('inspect',1);
  assert.equal(h.calls('scopes').length,10,'eight inactive frames plus the current frame');
  await h.act('inspect',0);
  assert.equal(h.calls('scopes').length,11,'oldest no longer parked');
  for (const id of [10,11,4,10,12,4,12]) await h.act('inspect',id);
  const reads=id=>h.calls('scopes').filter(item=>item.frameId===id).length;
  assert.equal(reads(10),2,'two large frames cannot both stay in the cache');
  assert.equal(reads(12),2,'other scopes are not treated as locals');
});

test('returning swaps two bounded frame views and never replays a handle in a new context',async t=>{
  const h=inspecting(t);
  h.results.variables=({variablesReference:ref})=>({variables:[ref===14 ?
    {name:'job',value:'{...}',variablesReference:93} : {name:'counter',value:String(ref)}]});
  h.event('stopped',{threadId:4});await turn();
  await h.act('inspect');await h.browse('expand',0);
  const first=h.state().inspection;
  await h.act('inspect',7);
  const other=h.state().inspection,action=frameReturn(h.state()),start=h.states.length;
  assert.deepEqual(other.back,{frameId:4,viewId:first.viewId});
  await h.controls.handle({...action,threadId:8});
  await h.controls.handle({...action,id:{...action.id,backViewId:-1}});
  assert.equal(h.states.length,start);
  await h.controls.handle(action);
  const returned=h.state().inspection;
  assert.equal(returned.restoredViewId,first.viewId);
  assert.notEqual(returned.viewId,first.viewId);
  assert.deepEqual(returned.variables,first.variables);
  assert.deepEqual(returned.path,first.path);
  await h.controls.handle(action);
  assert.equal(h.states.length,start+1,'a duplicate return is stale, a cache hit sends only the completed view');
  await h.browse('parent',0);
  await h.controls.handle(frameReturn(h.state()));
  assert.deepEqual(h.state().inspection.variables,other.variables);
  assert.equal(h.state().inspection.restoredViewId,other.viewId);
  assert.equal(h.calls('scopes').length,2);
  assert.equal(h.calls('variables').length,3);
  const stale=frameReturn(h.state());
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  await h.controls.handle(stale);
  assert.equal(h.state().inspection.restoredViewId,undefined);
  assert.equal(h.state().inspection.back,undefined);
  assert.equal(h.calls('scopes').length,3,'a stale click loads the requested frame afresh');
  await h.act('inspect',7);
  const closed=frameReturn(h.state());
  await h.act('inspectClose');await h.act('inspect',7);
  assert.equal(h.state().inspection.back,undefined);
  await h.controls.handle(closed);
  assert.equal(h.state().inspection.frameId,7);
  await h.act('inspect',4);
  const resumed=frameReturn(h.state());
  h.event('continued',{threadId:4});h.event('stopped',{threadId:4});await turn();
  await h.controls.handle(resumed);
  assert.equal(h.state().inspection.frameId,4);
  assert.equal(h.state().inspection.back,undefined);
});

test('frame return refreshes watches and excludes failed or oversized reads',async t=>{
  const h=inspecting(t);
  h.event('stopped',{threadId:4});await turn();
  await h.act('inspect');await h.act('watchAdd','counter');
  await h.act('inspect',7);await h.act('inspect',4);
  let complete;
  h.results.evaluate=()=>new Promise(resolve=>{complete=resolve;});
  const count=h.calls('variables').length;
  const pending=h.controls.handle(frameReturn(h.state()));await turn();
  assert.equal(h.state().inspection.variables[0].value,'7');
  assert.equal(h.state().inspection.watches[0].value,'…');
  assert.equal(h.calls('variables').length,count);
  assert.equal(h.calls('evaluate').at(-1).frameId,7);
  complete({result:'fresh'});await pending;
  assert.equal(h.state().inspection.watches[0].value,'fresh');
  await h.act('watchRemove','counter');
  await h.act('inspectClose');
  h.results.variables=()=>({variables:Array(4097).fill({name:'row',value:'large'})});
  await h.act('inspect',4);
  h.results.variables=()=>{throw Error('not readable');};
  await h.act('inspect',7);
  assert.equal(h.state().inspection.back,undefined);
  await h.act('inspect',4);
  assert.equal(h.state().inspection.back,undefined);
});

test('frame return restores the member, local search, group and parent filter from the confirmed view',
  browser_required,async t=>{
    const h=inspecting(t);
    h.results.variables=({variablesReference:ref})=>({variables:ref===14 ?
      [{name:'job',value:'{...}',variablesReference:93}] :
      Array.from({length:60},(_,i)=>({name:'count'+i,value:String(ref+i)}))});
    h.event('stopped',{threadId:4});await turn();
    const initial=h.state(),steps=[];
    await h.act('inspect');steps.push(h.state());
    await h.browse('expand',0);steps.push(h.state());
    await h.act('inspect',7);steps.push(h.state());
    for (let i=0;i<3;i++) {await h.controls.handle(frameReturn(h.state()));steps.push(h.state());}
    await h.browse('parent',0);steps.push(h.state());
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial,steps},exercise:({initial,steps})=>{
        const root=document.getElementById('commands'),actions=[];
        const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,a)=>{actions.push(a);bar.update(steps.shift());});
        const q=s=>root.querySelector(s),check=(ok,why)=>{if(!ok)throw Error(why);};
        bar.trust(true);bar.update(initial);q('[data-debug-panel=inspector]').click();
        const panel=q('.studio-inspector'),back=q('.studio-frame-back'),input=q('.studio-value-tools input');
        panel.style.width='min(100%,295px)';
        const search=text=>{input.value=text;input.dispatchEvent(new Event('input'));};
        check(back.hidden,'nothing to return to');
        search('job');q('dt button').click();search('count');q('[data-values=variables]').click();
        const match=bar.inspector.valueMatches;
        match.root.lastChild.click();match.root.lastChild.click();
        panel.scrollTop=84;
        q('.studio-frame-next').click();
        check(back.title.includes('Back to #0 main') && !input.value && !match.row,'distinct caller');
        search('count42');back.click();
        check(actions.at(-1).op==='inspectBack' && actions.at(-1).threadId===4 && input.value==='count' &&
          panel.scrollTop===84 && q('[data-values=variables]').getAttribute('aria-pressed')==='true','member view');
        check(panel.scrollWidth<=panel.clientWidth && back.title.includes('Back to #1 caller'),'compact return target');
        check(match.row===bar.inspector.rows[1] && match.rank===1,'restore the exact hit in the confirmed member view');
        match.root.lastChild.click();
        check(match.row===bar.inspector.rows[2],'continue from the restored hit');
        back.click();check(input.value==='count42','second view filter');
        back.click();check(match.row===bar.inspector.rows[2],'remember the new ordinal on the next round trip');
        q('.studio-variable-path button').click();
        check(input.value==='job' && document.activeElement===q('dt button'),'parent filter and original expanded row');
      }});
  });

test('opening the inspector while threads load starts one read, including on the next stop',async t=>{
  const h=inspecting(t);
  h.event('stopped',{threadId:4});
  await h.act('inspect');await turn();
  assert.equal(h.state().inspection?.frameId,4);
  h.event('continued',{threadId:4});
  h.event('stopped',{threadId:4});await turn();
  const token=h.state().token;
  assert.ok(!h.states.some(s=>s.token===token && s.frame && !s.inspection),'avoid prompting the webview for another inspect');
  await h.act('inspect');
  assert.equal(h.calls('scopes').length,2);
  assert.equal(h.calls('variables').length,2);
  await h.act('inspectClose');
  assert.equal(h.state().inspection,undefined);
  await h.act('inspect');
  assert.equal(h.calls('scopes').length,3,'explicitly reopening reads fresh values');
});

test('watch edits only evaluate new expressions and delayed replies cannot replace a different frame',async t=>{
  const h=inspecting(t);
  h.event('stopped',{threadId:4});await turn();
  await h.act('inspect');
  await h.act('watchAdd','counter');await h.act('watchAdd',' total ');
  await h.act('watchAdd','total');await h.act('watchRemove','counter');
  assert.deepEqual(h.calls('evaluate').map(row=>row.expression),['counter','total']);
  assert.deepEqual(h.state().inspection.watches,[{expression:'total',value:'total@4'}]);
  let finish;
  h.results.evaluate=({frameId})=>frameId===7?new Promise(resolve=>{finish=resolve;}):{result:'fresh'};
  const pending=h.act('inspect',7);await turn();
  assert.equal(h.state().inspection.variables[0].value,'7','locals arrive before a slow watch');
  assert.deepEqual(h.state().inspection.watches,[{expression:'total',value:'…'}]);
  await h.act('inspect',7);
  assert.equal(h.calls('evaluate').length,3,'coalesce duplicate frame reads');
  await h.act('inspect',4);
  finish({result:'stale'});await pending;
  assert.equal(h.state().inspection.frameId,4);
  assert.equal(h.state().inspection.variables[0].value,'4');
  assert.deepEqual(h.state().inspection.watches,[{expression:'total',value:'fresh'}]);
});

test('navigate verified frames during one pending watch, without repeating locals or accepting its stale result',
  browser_required,async t=>{
    const h=inspecting(t);
    h.results.stackTrace=()=>({stackFrames:[4,7].map(id=>({id,name:'process',line:id,source:{path:'src/main.c'}}))});
    h.results.variables=({variablesReference})=>({variables:[
      {name:'index',evaluateName:'index',value:String(variablesReference),type:'int'}]});
    h.event('stopped',{threadId:4});await turn();
    const initial=h.state();
    await h.act('inspect');
    await h.controls.handle({op:'watchVariable',token:initial.token,threadId:4,
      id:{frameId:4,ref:14,index:0,expression:'index'}});
    const first=h.state();
    let release;
    h.results.evaluate=()=>new Promise(resolve=>{release=resolve;});
    const pending=h.act('inspect',7);await turn();
    const reading=h.state();
    assert.equal(reading.inspection.watchProgress,0);
    assert.equal(reading.inspection.busy,true);
    await h.controls.handle({...frameReturn(reading),threadId:8});
    await h.browse('scope',0);
    assert.equal(h.state(),reading);
    h.results.evaluate=({frameId})=>({result:'fresh@'+frameId});
    await h.controls.handle(frameReturn(reading));
    const swapped=h.state();
    assert.equal(swapped.inspection.restoredViewId,first.inspection.viewId);
    assert.equal(swapped.inspection.variables[0].previous,'17');
    assert.equal(swapped.inspection.back.viewId,reading.inspection.viewId);
    await h.controls.handle(frameReturn(swapped));
    const ready=h.state();
    assert.equal(ready.inspection.restoredViewId,reading.inspection.viewId);
    assert.equal(ready.inspection.watches[0].value,'fresh@7');
    assert.equal(h.calls('scopes').length,2);
    assert.equal(h.calls('variables').length,2);
    release({result:'late@7'});await pending;
    assert.equal(h.state(),ready,'the same thread and frame can now have a new view');
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial,first,reading,swapped},
      exercise:({initial,first,reading,swapped})=>{
        const host=document.getElementById('commands'),actions=[];
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        const click=key=>host.querySelector('[data-debug-panel="'+key+'"]').click();
        bar.trust(true);bar.update(initial);click('inspector');bar.update(first);
        const {panel,framePicker:picker,watchStatus,watchForm,search}=bar.inspector;
        const check=(ok,why)=>{if (!ok) throw Error(why+' '+JSON.stringify(actions));};
        panel.style.width='min(100%,305px)';
        search.value='index';search.dispatchEvent(new Event('input'));
        picker.next.click();bar.update(reading);
        check(picker.enabled() && watchStatus.innerText==='Reading watches 0/1','show single pending watch');
        check(watchForm.querySelector('input').matches(':disabled') && panel.scrollWidth<=panel.clientWidth,'value lock and fit');
        picker.source.click();
        check(actions.at(-1).op==='frame' && actions.at(-1).id===7,'source available');
        click('stack');check(panel.hidden,'stack preview');
        click('inspector');check(!panel.hidden && actions.length===3,'return without closing the inspector');
        picker.back.click();
        check(actions.at(-1).op==='inspectBack' && actions.at(-1).id.viewId===reading.inspection.viewId,'return before watch');
        bar.update(swapped);
        check(search.value==='index' && watchStatus.hidden,'return with filter');
        bar.update({...swapped,inspection:{...swapped.inspection,busy:true}});
        picker.source.click();picker.next.click();picker.back.click();
        check(!picker.enabled() && actions.length===4,'other reads and mutations remain exclusive');
      }});
  });

test('a slow watch does not hide ready watches, pins, or filtered results while a frame is still loading',
  browser_required,async t=>{
    const h=inspecting(t);
    h.event('stopped',{threadId:4});await turn();
    const initial=h.state();
    await h.act('inspect');
    for (const name of ['slow','count','missing']) await h.act('watchAdd',name);
    const before=h.state();
    let release,notify;
    const reported=new Promise(resolve=>{notify=resolve;});
    const send=h.controls.send;
    h.controls.send=state=>{send(state);if(state.watchBatch)notify();};
    h.results.evaluate=({expression})=>{
      if (expression==='slow') return new Promise(resolve=>{release=resolve;});
      if (expression==='missing') throw Error('No symbol');
      return {result:'42'};
    };
    const reading=h.act('inspect',7);await turn();
    const pending=h.state();
    assert.equal(pending.inspection.watchProgress,0);
    await reported;
    const batch=h.state();
    assert.equal(batch.watchBatch.done,2);
    assert.equal(batch.inspection,undefined,'no duplicate locals');
    assert.equal(batch.frames,undefined,'no duplicate stack');
    h.controls.refresh();
    assert.deepEqual(h.state().inspection.watches.map(row=>row.value || row.error),['…','42','No symbol']);
    release({result:'ready'});await reading;
    const ready=h.state();
    assert.equal(ready.inspection.watchProgress,undefined);
    assert.deepEqual(ready.inspection.watches.map(row=>row.value || row.error),['ready','42','No symbol']);
    assert.equal(h.states.filter(state=>state.watchBatch).length,1);
    assert.equal(h.calls('evaluate').length,6);
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial,before,pending,batch,ready},
      exercise:({initial,before,pending,batch,ready})=>{
        const host=document.getElementById('commands'),actions=[];
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action.op));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(before);
        const {panel,search,watchStatus,pinBar}=bar.inspector;
        const check=(ok,why)=>{if(!ok)throw Error(why+' '+panel.innerText.slice(0,260));};
        panel.querySelectorAll('.studio-pin-watch')[1].click();bar.update(pending);
        panel.style.width='min(100%,310px)';
        const table=panel.querySelector('dl'),rows=panel.querySelectorAll('.studio-watch-row');
        search.value='42';search.dispatchEvent(new Event('input'));search.focus();
        bar.update({...batch,threadId:8});bar.update({...batch,token:'old'});
        bar.update({...batch,watchBatch:{...batch.watchBatch,viewId:-1}});
        check(rows[1].hidden && !pinBar.textContent.includes('42'),'reject old progress');
        bar.update(batch);
        check(watchStatus.textContent==='Reading watches 2/3' && pinBar.textContent.includes('count = 42') &&
          !rows[1].hidden && rows[2].textContent.includes('No symbol'),'ready values and errors visible');
        check(table===panel.querySelector('dl') && rows[1].isConnected && document.activeElement===search &&
          panel.scrollWidth<=panel.clientWidth,'incremental update keeps table, focus and narrow width');
        check(!bar.inspector.pins.get('count').samples.length,'pending reads never enter history');
        bar.update(ready);bar.update(batch);
        check(watchStatus.hidden && panel.textContent.includes('slow = ready') && actions.join()==='inspect','finish only once');
      }});
  });

test('watch progress preserves a local seek and invalidates a mixed seek only if the visible order changes',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.getElementById('commands'),(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:100},(_,i)=>({name:'sensor_'+i,type:'int',value:'ok'}));
      const watches=Array.from({length:40},(_,i)=>({expression:'sensor_watch'+i,value:'…'}));
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();
      bar.update({...state,inspection:{frameId:5,viewId:1,variables,watches,busy:true,watchProgress:0,scopes:[],path:[]}});
      const {rows,panel,search,valueMatches:nav}=bar.inspector;
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const batch=(done,index,value)=>bar.update({sessionId:'A',threadId:9,token:state.token,watchBatch:{
        frameId:5,viewId:1,done,updates:[{index,row:{expression:watches[index].expression,value}}]}});
      const drag=value=>{
        nav.seek.dispatchEvent(new PointerEvent('pointerdown'));
        nav.seek.value=value;
        nav.seek.dispatchEvent(new Event('input'));
      };
      const release=()=>nav.seek.dispatchEvent(new Event('change'));
      search.value='sensor int';search.dispatchEvent(new Event('input'));
      const group=kind=>panel.querySelector('[data-values="'+kind+'"]');
      group('variables').click();drag(81);
      let reads=0;
      const untouched=rows.at(-1),text=untouched.text;
      Object.defineProperty(untouched,'text',{get(){reads++;return text;}});
      for (let i=0;i<10;i++) batch(i+1,i,'int '+i);
      check(!reads && nav.seeking && nav.preview.textContent.includes('sensor_80') && group('watches').textContent==='Watches 10' &&
        group('all').textContent==='All 110','update other group counts without rescanning or disturbing the drag');
      release();check(nav.row===rows[80] && nav.rank===80,'commit the requested local');
      group('all').click();reads=0;drag(103);batch(11,10,'other');
      check(!reads && nav.seeking && nav.preview.textContent.includes('sensor_watch2'),'unchanged membership preserves a mixed preview');
      batch(12,11,'int 11');release();
      check(!nav.seeking && !nav.row && nav.count===111 && !rows[111].nodes[0].hidden &&
        actions.join()==='inspect','a changed order invalidates the pending release');
    }}));

test('final watch delivery preserves both kinds of local seek only in the same inspection',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.getElementById('commands'),(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:80},(_,i)=>({name:'sensor_'+i,type:'int',value:'ok',previous:'wait'}));
      const show=(viewId,busy=false)=>bar.update({...state,inspection:{frameId:5,viewId,busy,previousLine:8,
        variables,watches:[{expression:'sensor_watch',value:busy?'…':'int 1'}],scopes:[],path:[],
        watchProgress:busy?0:undefined}});
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();show(1,true);
      const {panel,search,jump,valueMatches:nav,broaden}=bar.inspector;
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const drag=(target,value)=>{
        target.seek.dispatchEvent(new PointerEvent('pointerdown'));
        target.seek.value=value;
        target.seek.dispatchEvent(new Event('input'));
      };
      const release=target=>target.seek.dispatchEvent(new Event('change'));
      search.value='sensor int';search.dispatchEvent(new Event('input'));
      panel.querySelector('[data-values="variables"]').click();
      drag(nav,72);show(1);
      check(nav.seeking && nav.preview.textContent.includes('sensor_71'),'final watches must not cancel local seek');
      release(nav);check(nav.rank===71,'release selects the previewed local');
      const changes=jump.visible;
      drag(jump,61);show(1);
      check(jump.visible===changes && jump.seeking && jump.preview.textContent.includes('sensor_60'),
        'reuse the same ordered changes while dragging');
      check(broaden.textContent==='↶ 72 / 80','preserve the previous match counter');
      release(jump);check(jump.current===changes[60],'release selects the previewed change');
      drag(nav,38);show(2);release(nav);
      check(!nav.seeking && !nav.row && !jump.current && actions.join()==='inspect',
        'the same names in a different view do not inherit a drag or start a request');
    }}));

test('watch seeks survive value refreshes and hidden insertions, but never inherit a reordered match',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.getElementById('commands'),(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=[{name:'sensor',value:'ok'}];
      const rows=Array.from({length:40},(_,i)=>({expression:'sensor_watch'+i,value:String(i)}));
      const show=watches=>bar.update({...state,inspection:{frameId:5,viewId:1,variables,watches,scopes:[],path:[]}});
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();show(rows);
      const db=bar.inspector,{panel,search,valueMatches:nav}=db;
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const drag=value=>{
        nav.seek.dispatchEvent(new PointerEvent('pointerdown'));
        nav.seek.value=value;
        nav.seek.dispatchEvent(new Event('input'));
      };
      const release=()=>nav.seek.dispatchEvent(new Event('change'));
      search.value='sensor';search.dispatchEvent(new Event('input'));
      let rebuilt=0;
      const text=db.rowText.bind(db);
      db.rowText=row=>{rebuilt++;return text(row);};
      drag(31);
      rows[29]={...rows[29],value:'ready'};
      show([{expression:'other',value:'0'},...rows]);
      check(rebuilt===2 && nav.seeking && nav.preview.textContent.includes('sensor_watch29'),
        'only index new or updated rows while preserving the mixed preview');
      release();check(nav.row===db.rows[31] && nav.row.text.includes('ready'),'use the updated index');
      panel.querySelector('[data-values="watches"]').click();
      drag(38);show(rows);release();
      check(nav.rank===37 && nav.row===db.rows[38],'watch group follows the same visible expression');
      drag(8);rows[37]={...rows[37],value:'new'};show(rows);
      check(nav.seeking && nav.row===db.rows[38] && nav.row.nodes[0].classList.contains('studio-current-value'),
        'the selected watch keeps its highlight after repaint');
      show([...rows].reverse());release();
      check(!nav.seeking && nav.rank===2 && nav.row.expression==='sensor_watch37' && actions.join()==='inspect',
        'reject a release over the reordered list and keep the earlier selection');
    }}));

test('fast watches have no progress traffic and obsolete batches cannot overwrite a new stop or a write',async t=>{
  const h=inspecting(t);
  h.event('stopped',{threadId:4});await turn();
  await h.act('inspect');await h.act('watchAdd','x');await h.act('watchAdd','y');
  await h.act('inspect',7);
  let release;
  h.results.evaluate=({expression})=>expression==='x' ? new Promise(resolve=>{release=resolve;}) : {result:'old'};
  const first=h.act('inspect',4);await turn();
  h.tracker.onDidSendMessage({type:'response',success:true,command:'writeMemory'});
  release({result:'late'});await first;
  assert.ok(h.state().inspection.watches.every(row=>row.invalidated && !row.value));
  const second=h.act('inspect',7);await turn();
  h.event('continued',{threadId:4});
  await new Promise(resolve=>setTimeout(resolve,120));
  release({result:'late'});await second;
  assert.equal(h.states.some(state=>state.watchBatch),false);
  assert.equal(h.state().inspection,undefined);
});

test('editing a local requires a unique writable child in the exact paused thread and variable view',async t=>{
  const h=inspecting(t);
  h.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{supportsSetVariable:true}});
  h.results.variables=()=>({variables:[
    {name:'x',value:'1'},{name:'y',value:'0',presentationHint:{attributes:['readOnly']}},
    {name:'z',value:'3'},{name:'x',value:'5'}]});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  const state=h.state(),write=editRequest(state,2,'7');
  assert.deepEqual([...state.inspection.blockedEdits].sort(),[0,1,3]);
  const apply=request=>h.controls.handle(request);
  for (const index of [0,1,3]) await apply(editRequest(state,index,'7'));
  await apply({...write,threadId:9});
  for (const change of [{frameId:7},{viewId:0},{ref:88},{name:'x'},{index:3},{value:'3'},{value:'  '}])
    await apply({...write,id:{...write.id,...change}});
  await h.act('inspect',7);
  await apply(write);
  assert.equal(h.calls('setVariable').length,0);
  assert.equal(h.calls('variables').length,2);
  const updated=editRequest(h.state(),2,'7');
  h.results.setVariable=()=>{throw Error('Invalid value');};
  await apply(updated);
  assert.deepEqual(h.calls('setVariable'),[{variablesReference:17,name:'z',value:'7'}]);
  assert.equal(h.state().inspection.error,'Invalid value');
  assert.equal(h.state().inspection.viewId,updated.id.viewId);
  h.tracker.onDidSendMessage({type:'response',command:'setExpression',success:true});
  await apply(updated);
  assert.equal(h.state().inspection.editStale,true);
  assert.equal(h.calls('setVariable').length,1);
});

test('a variable preview reads only its adapter handle, without locking or republishing the table',async t=>{
  const h=inspecting(t);
  h.results.variables=()=>({variables:[{name:'address',value:'0x1010'},
    {name:'buffer',value:'0x2020',memoryReference:'opaque:buffer'}]});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  const {token,inspection:{frameId,viewId}}=h.state();
  const id={frameId,viewId,index:1,request:1};
  const read=(overrides={},threadId=4)=>h.controls.handle({op:'memoryVariable',token,threadId,id:{...id,...overrides}});
  await read();
  h.event('capabilities',{capabilities:{supportsReadMemoryRequest:true}});
  await read({},8);
  for (const bad of [{index:0},{index:8},{index:'1'},{frameId:7},{viewId:-1},{request:'1'}]) await read(bad);
  assert.deepEqual(h.calls('readMemory'),[]);
  let finish;
  h.results.readMemory=()=>new Promise(resolve=>{finish=resolve;});
  const before=h.states.length;
  const pending=read({memoryReference:'0x3000'});
  assert.equal(h.states.length,before);
  assert.deepEqual(h.calls('readMemory'),[{memoryReference:'opaque:buffer',count:16}]);
  finish({address:'0x4040',data:'3q2+7w==',unreadableBytes:12});await pending;
  assert.deepEqual(h.state(),{type:'debugState',token,threadId:4,sessionId:'arm',
    memoryPreview:{...id,address:'0x4040',hex:'deadbeef'}});
  const late=read();
  await h.act('inspect',7);
  finish({address:'0x2020',data:'AQ=='});await late;
  assert.equal(h.state().inspection.frameId,7);
  const other={frameId:7,viewId:h.state().inspection.viewId};
  const written=read(other);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  finish({address:'0x4040',data:'AQ=='});await written;
  assert.deepEqual(h.state().memoryPreview,{...id,...other,stale:true});
  await read(other);
  assert.equal(h.calls('readMemory').length,3);
});

test('a variable retains eight visited memory pages until refresh, reopen or write',async t=>{
  const h=inspecting(t);
  h.results.variables=()=>({variables:[{name:'buffer',value:'0x2020',memoryReference:'opaque:buffer'}]});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  const {token,inspection:{frameId,viewId}}=h.state();
  h.event('capabilities',{capabilities:{supportsReadMemoryRequest:true}});
  let request=0;
  const read=async(offset,refresh=false)=>{
    const id={frameId,viewId,index:0,request:++request,offset,refresh};
    await h.controls.handle({op:'memoryVariable',token,threadId:4,id});
    return h.state().memoryPreview;
  };
  h.results.readMemory=()=>({address:'0x2020',data:'AQ=='});
  for (const invalid of [-1,'16',NaN,Number.MAX_SAFE_INTEGER+1]) await read(invalid);
  assert.equal(h.calls('readMemory').length,0);
  await read();
  for (let i=1;i<8;i++) await read(i*16);
  assert.equal((await read(0)).cached,true);
  await read(-16);
  assert.deepEqual(h.calls('readMemory').at(-1),{memoryReference:'opaque:buffer',offset:-16,count:16});
  assert.equal((await read(0)).cached,true);
  assert.equal((await read(16)).cached,undefined);
  assert.equal(h.calls('readMemory').length,10);
  await read(16,true);
  await read(0);
  await read();
  assert.equal(h.calls('readMemory').length,13);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  assert.equal((await read(0)).stale,true);
});

test('refresh compares only readable bytes at the same address in the current variable preview',async t=>{
  const h=inspecting(t);
  h.results.variables=()=>({variables:['buffer','alias'].map(name=>({name,value:'ptr',memoryReference:'opaque:buffer'}))});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  const {token,inspection:{frameId,viewId}}=h.state();
  h.event('capabilities',{capabilities:{supportsReadMemoryRequest:true}});
  let request=0;
  const read=async(hex,{offset=0,address='0x2040',index=0,refresh=true,open=false}={})=>{
    const id={frameId,viewId,index,request:++request,offset:open?undefined:offset,refresh};
    h.results.readMemory=()=>({address,data:Buffer.from(hex,'hex').toString('base64')});
    await h.controls.handle({op:'memoryVariable',token,threadId:4,id});
    return h.state().memoryPreview;
  };
  assert.equal((await read('01020304',{open:true})).previousHex,undefined);
  assert.equal((await read('0105')).previousHex,'0102');
  assert.equal((await read('070809')).previousHex,'0105');
  const cached=await read('ffffff',{refresh:false});
  assert.equal(cached.hex,'070809');
  assert.equal(cached.previousHex,undefined);
  assert.equal(h.calls('readMemory').length,3);
  assert.equal((await read('ab',{offset:16})).previousHex,undefined);
  assert.equal((await read('cd',{offset:16,address:'0x2060'})).previousHex,undefined);
  assert.equal((await read('ef',{offset:16,address:'0x2060',index:1})).previousHex,undefined);
  assert.equal((await read('',{offset:16,address:'0x2060',index:1})).previousHex,undefined);
  assert.equal((await read('42',{offset:16,address:'0x2060',index:1})).previousHex,undefined);
  assert.equal((await read('11',{index:1})).previousHex,undefined);
  assert.equal((await read('22',{index:1,open:true})).previousHex,undefined);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  const afterWrite=await read('ff',{index:1});
  assert.equal(afterWrite.stale,true);
  assert.equal(afterWrite.previousHex,undefined);
});

test('memory stays inline with its filtered variable, rejects late replies and closes without extra reads',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:async()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsSetVariable:true},inspection:{frameId:4,viewId:13,
          variables:[{name:'number',value:'0x400'},{name:'local_target',value:'0x20000000 <observed>',
            memoryReference:'ptr:1'}],scopes:[],path:[{name:'Locals',ref:88}],watches:[]}};
      const {panel,search,address}=bar.inspector;
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const toggles=()=>panel.querySelectorAll('.studio-peek-memory');
      const box=()=>panel.querySelector('.studio-memory-preview');
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update(state);
      expect(!toggles().length,'unsupported');
      bar.update({...state,capabilities:{supportsReadMemoryRequest:true,supportsSetVariable:true}});
      expect(toggles().length===1,'only explicit adapter references');
      const toggle=toggles()[0];
      address.value='0x5555';
      search.value='local';search.dispatchEvent(new Event('input'));
      toggle.click();
      const first=actions.at(-1);
      expect(first.op==='memoryVariable' && first.id.index===1 && first.threadId===9 && !first.id.memoryReference,'request identity');
      toggle.click();toggle.click();
      const reply=(id,change={})=>bar.update({token:state.token,sessionId:'A',threadId:9,
        memoryPreview:{...id,address:'0x20000000',hex:'deadbeef',...change}});
      reply(first.id);
      expect(box().querySelector('[role=status]').textContent==='Reading memory…','ignore cancelled');
      search.focus();
      reply(actions.at(-1).id);
      expect(box().textContent.includes('4 / 16 bytes') && box().textContent.includes('de ad be ef'),'partial result');
      expect(document.activeElement===search && address.value==='0x5555' && toggles()[0]===toggle,'preserve focus, draft and table');
      toggle.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      expect(!box() && document.activeElement===toggle && !panel.hidden && search.value==='local','return to variable');
      toggle.click();reply(actions.at(-1).id,{hex:'',error:'unmapped'});
      expect(box().textContent.includes('unmapped'),'local error');
      const [previous,base,next,refresh]=box().querySelectorAll('button');
      previous.click();next.click();
      expect(actions.at(-1).id.offset===-16,'one request at a time');
      reply(actions.at(-1).id);
      base.click();
      expect(actions.at(-1).id.offset===0,'return to base');
      reply(actions.at(-1).id,{cached:true});
      expect(box().textContent.includes('Cached'),'distinguish cached bytes');
      next.click();reply(actions.at(-1).id);
      refresh.click();
      expect(actions.at(-1).id.offset===16 && actions.at(-1).id.refresh,'refresh at current offset');
      const current=actions.at(-1).id;
      reply(current,{hex:'deadbeef',previousHex:'00adbe01'});
      const changes=box().querySelector('details');
      expect(changes.querySelector('summary').textContent==='2 / 4 bytes changed','count changed bytes');
      expect([...box().querySelectorAll('mark')].map(n=>n.textContent).join(' ')==='de ef','mark only changed bytes');
      panel.style.width='290px';
      panel.scrollTop=0;
      const summary=changes.querySelector('summary');
      panel.style.maxHeight=(summary.getBoundingClientRect().bottom-panel.getBoundingClientRect().top+6)+'px';
      summary.focus({preventScroll:true});
      const opened=new Promise(done=>changes.addEventListener('toggle',done,{once:true}));
      summary.click();
      await opened;
      expect(changes.open && changes.innerText.includes('+16 · 00 → de') && changes.innerText.includes('+19 · 01 → ef'),
        'old values and exact offsets relative to base');
      expect(changes.getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom &&
        summary.getBoundingClientRect().top>=bar.inspector.tools.getBoundingClientRect().bottom,
        'reveal expanded changes below the sticky filter');
      expect(panel.scrollWidth<=panel.clientWidth && box().scrollWidth<=box().clientWidth,'wrap narrow preview');
      refresh.click();
      reply(actions.at(-1).id,{previousHex:'dead'});
      reply(current,{previousHex:'00000000'});
      expect(!box().querySelector('mark,details') && box().textContent.includes('No change in 2 compared bytes'),
        'partial comparison ignores missing bytes and late replies');
      refresh.click();
      reply(actions.at(-1).id,{stale:true});
      expect(!box().querySelector('button'),'stale handle has no more actions');
      search.value='number';search.dispatchEvent(new Event('input'));
      expect(!box() && toggle.getAttribute('aria-expanded')==='false' && actions.length===10,'filter closes without reading');
    }}));

test('memory offset seeks the exact signed byte and reuses the displayed page without losing changes',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsReadMemoryRequest:true},inspection:{frameId:4,viewId:13,
          variables:[{name:'ptr',value:'0x20000000',memoryReference:'ptr:1'}],
          scopes:[],path:[{name:'Locals',ref:88}],watches:[]}};
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update(state);
      const {panel}=bar.inspector;
      panel.style.width='290px';
      panel.querySelector('.studio-peek-memory').click();
      const box=panel.querySelector('.studio-memory-preview');
      const [previous,base,next,refresh,seek]=box.querySelectorAll('button');
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const reply=(hex,previousHex)=>bar.update({token:state.token,sessionId:'A',threadId:9,
        memoryPreview:{...actions.at(-1).id,address:'0x20000000',hex,previousHex}});
      const target=()=>box.querySelector('.studio-memory-target');
      const submit=text=>{
        if (!box.querySelector('form')) seek.click();
        const input=box.querySelector('input');
        input.value=text;input.dispatchEvent(new Event('input'));
        input.form.requestSubmit();
        return input;
      };
      reply('aabb');
      const count=actions.length;
      for (const invalid of ['','+','1.2','1e3','--1','0xg','9007199254740992']) {
        const input=submit(invalid);
        expect(input.getAttribute('aria-invalid')==='true' && input.value===invalid && actions.length===count,
          'preserve invalid draft without sending');
      }
      expect(box.scrollWidth<=box.clientWidth,'narrow error wraps');
      box.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      expect(!box.querySelector('form') && document.activeElement===seek,'escape returns to offset');
      submit(' +0x103 ');
      expect(actions.at(-1).id.offset===256 && actions.length===count+1,'one aligned read');
      reply('deadbeef');
      expect(target().textContent==='ef' && box.innerText.includes('+259 · ef'),'exact byte');
      refresh.click();
      reply('deadbeff','deadbeef');
      expect(target().matches('mark') && target().textContent==='ff','refresh retains target and delta');
      submit('257');
      expect(actions.length===count+2 && target().textContent==='ad' && box.querySelector('mark').textContent==='ff',
        'same page is local and retains changes');
      submit('260');
      expect(!target() && box.innerText.includes('+260 · Unavailable'),'missing byte is never guessed');
      submit('-0x1');
      expect(actions.at(-1).id.offset===-16,'negative offset rounds down');
      reply('ab'.repeat(15)+'cc');
      expect(target().textContent==='cc' && actions.length===count+3,'last byte before base');
      next.click();reply('aabb');
      expect(!target() && actions.at(-1).id.offset===0,'paging to an unmarked page leaves it unmarked');
      submit('1');base.click();
      expect(!target() && actions.length===count+4,'base clears page-zero target locally');
      submit('9007199254740991');reply('aa');
      expect(next.disabled && !previous.disabled,'page limits prevent an unsafe request');
    }}));

test('memory history restores exact byte and page views, branches locally and expires with the preview',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsReadMemoryRequest:true},inspection:{frameId:4,viewId:13,
          variables:['left','right'].map(name=>({name,value:'0x20000000',memoryReference:'ptr:'+name})),
          scopes:[],path:[{name:'Locals',ref:88}],watches:[]}};
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update(state);
      const {panel}=bar.inspector;
      panel.style.width='290px';
      const [left,right]=panel.querySelectorAll('.studio-peek-memory');
      left.click();
      const box=panel.querySelector('.studio-memory-preview');
      const [previous,base,next,refresh,seek]=box.querySelectorAll('.studio-memory-nav > button');
      const trail=box.querySelector('.studio-memory-history');
      const [back,forward]=trail.querySelectorAll('button');
      const count=()=>trail.querySelector('small').textContent;
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const reply=(change={})=>bar.update({token:state.token,sessionId:'A',threadId:9,
        memoryPreview:{...actions.at(-1).id,address:'0x20000000',hex:'00112233',...change}});
      const go=n=>{
        seek.click();
        const input=box.querySelector('input');
        input.value=String(n);input.form.requestSubmit();
      };
      reply();
      const initial=actions.length;
      expect(trail.hidden,'hide until first move');
      go(0);go(3);go(3);
      expect(!trail.hidden && count()==='3 / 3' && back.title==='Back · Byte +0','explicit zero differs from page zero');
      back.focus();back.click();
      expect(box.innerText.includes('+0 · 00') && forward.title==='Forward · Byte +3','back locally');
      back.click();back.click();
      expect(count()==='1 / 3' && !box.querySelector('.studio-memory-target') && document.activeElement===back &&
        back.getAttribute('aria-disabled')==='true' && actions.length===initial,'base without target, no read or focus loss');
      forward.click();refresh.click();forward.click();
      expect(count()==='2 / 3' && actions.length===initial+1,'busy and refresh retain forward trail');
      reply({hex:'00112244',previousHex:'00112233'});
      forward.click();
      expect(box.querySelector('mark.studio-memory-target')?.textContent==='44' && actions.length===initial+1,
        'forward uses refreshed bytes and retains changes');
      previous.click();reply({hex:'',error:'unmapped'});
      expect(count()==='4 / 4' && box.innerText.includes('unmapped'),'can leave failed page');
      back.click();back.click();
      expect(count()==='3 / 4' && forward.title==='Forward · Page -16' && actions.at(-1).id.offset===0,
        'cross-page travel requests the existing page once');
      reply({cached:true});
      expect(box.innerText.includes('+3 · 33') && box.innerText.includes('Cached'),'restore exact byte from host cache');
      next.click();reply();
      expect(count()==='4 / 4' && forward.getAttribute('aria-disabled')==='true','fresh navigation replaces forward branch');
      base.click();reply();
      const n=actions.length;
      for (let i=0;i<39;i++) go(i%4);
      for (let i=0;i<34;i++) back.click();
      expect(count()==='1 / 32' && actions.length===n && box.scrollWidth<=box.clientWidth,
        'bounded same-page history with no requests or overflow');
      right.click();reply();forward.click();
      expect(panel.querySelector('.studio-memory-history').hidden && actions.length===n+1,'new variable clears history');
      bar.update({...state,token:'A:3'});
      expect(!panel.querySelector('.studio-memory-preview'),'next stop clears preview');
    }}));

test('select displayed bytes by pointer or arrows with one tab stop and no additional memory reads',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsReadMemoryRequest:true},inspection:{frameId:4,viewId:13,
          variables:[{name:'ptr',value:'0x20000000',memoryReference:'ptr:1'}],
          scopes:[],path:[{name:'Locals',ref:88}],watches:[]}};
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update(state);
      const {panel}=bar.inspector;
      panel.style.width='290px';
      panel.querySelector('.studio-peek-memory').click();
      const box=panel.querySelector('.studio-memory-preview');
      const [previous,,,refresh]=box.querySelectorAll('.studio-memory-nav > button');
      const [back,forward]=box.querySelectorAll('.studio-memory-history button');
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const reply=(hex,previousHex)=>bar.update({token:state.token,sessionId:'A',threadId:9,
        memoryPreview:{...actions.at(-1).id,address:'0x20000000',hex,previousHex}});
      const hex='00616263646566ff807f2041';
      reply(hex);
      previous.click();reply(hex);
      const initial=actions.length;
      const cells=box.querySelectorAll('.studio-memory-cell');
      const info=()=>box.querySelector('.studio-memory-location').textContent;
      const tabs=()=>box.querySelectorAll('.studio-memory-cell[tabindex="0"]');
      const move=(key,extra={})=>document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
      expect(cells.length===12 && tabs().length===1 && tabs()[0]===cells[0],'only real bytes and one tab stop');
      cells[7].firstChild.click();
      expect(info()==='-9 · ff · uint8 255 · int8 -1' && document.activeElement===cells[7],'decode selected byte');
      move('ArrowRight');move('ArrowDown');
      expect(info()==='-8 · 80 · uint8 128 · int8 -128' && tabs()[0]===cells[8],'cross row, stop at missing byte');
      move('ArrowUp');move('ArrowLeft');
      expect(info()==='-16 · 00 · uint8 0 · int8 0','first byte, no wrapping or phantom read');
      move('ArrowDown');move('End');
      expect(info()==='-5 · 41 · uint8 65 · int8 65 · ASCII A','last available byte');
      move('ArrowLeft');
      expect(info().endsWith('ASCII ␠') && move('Home',{ctrlKey:true}) && tabs()[0]===cells[10],
        'visible space, leave modified keys alone');
      move('Home');back.click();forward.click();
      expect(tabs().length===1 && tabs()[0]===cells[0] && cells[0].getAttribute('aria-current')==='true' &&
        actions.length===initial && box.scrollWidth<=box.clientWidth,'reuse byte controls and restore the exact target');
      cells[11].click();refresh.click();reply('0042',hex);
      expect(info()==='-5 · Unavailable' && tabs().length===1 && !box.querySelector('.studio-memory-target'),
        'a short refresh drops the missing selection');
      cells[0].click();
      expect(info()==='-5 · Unavailable','ignore stale cells');
      box.querySelector('mark').click();
      expect(info().endsWith('ASCII B') && box.querySelector('mark.studio-memory-target') &&
        box.querySelector('summary').textContent==='1 / 2 bytes changed' && actions.length===initial+1,
        'selection and change marks coexist without another read');
    }}));

test('memory paging restores the page selection while Page Up and Page Down follow the focused byte',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsReadMemoryRequest:true},inspection:{frameId:4,viewId:13,
          variables:[{name:'ptr',value:'0x20000000',memoryReference:'ptr:1'}],
          scopes:[],path:[{name:'Locals',ref:88}],watches:[]}};
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update(state);
      const {panel}=bar.inspector;
      panel.querySelector('.studio-peek-memory').click();
      const box=panel.querySelector('.studio-memory-preview');
      const [previous,base,next,refresh,seek]=box.querySelectorAll('.studio-memory-nav > button');
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const reply=(hex='0011223344556677',overrides={})=>bar.update({token:state.token,sessionId:'A',threadId:9,
        memoryPreview:{...actions.at(-1).id,address:'0x20000000',hex,...overrides}});
      const cell=i=>box.querySelectorAll('.studio-memory-cell')[i];
      const info=()=>box.querySelector('.studio-memory-location').textContent;
      const move=(key,extra)=>document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
      reply();cell(3).click();
      const initial=actions.length;
      next.click();reply();
      expect(!info(),'new page does not guess a selection');
      cell(7).click();previous.click();reply('001122ff',{cached:true});
      expect(info().startsWith('+3 · ff') && box.innerText.includes('Cached'),'restore position with current page data');
      next.click();reply();
      expect(info().startsWith('+23 · 77') && actions.length===initial+3,'remember each page independently');
      cell(5).click();
      expect(move('PageUp',{ctrlKey:true}) && move('PageDown',{shiftKey:true}) && actions.length===initial+3,
        'modified page keys stay with the host');
      expect(!move('PageUp') && actions.at(-1).id.offset===0,'one aligned page request');
      reply(undefined,{request:0});
      expect(!cell(0),'ignore late replies');
      reply();
      expect(info().startsWith('+5 · 55') && document.activeElement===cell(5),'keyboard keeps byte and focus');
      move('PageUp');reply();
      expect(info().startsWith('-11 · 55') && document.activeElement===cell(5),'continue across base');
      move('PageDown');seek.focus();reply();
      expect(info().startsWith('+5 · 55') && document.activeElement===seek,'late reply does not steal focus');
      cell(5).click();move('PageDown');reply('abcd');
      expect(info()==='+21 · Unavailable' && document.activeElement===next && !box.querySelector('.studio-memory-target'),
        'short page must not silently select another byte');
      refresh.click();reply('0011223344aa');
      expect(info().startsWith('+21 · aa') && document.activeElement===next,'refresh resolves target without moving focus');
      base.click();reply();next.click();reply();previous.click();reply();
      expect(!info(),'explicit base resets the remembered page-zero selection');
    }}));

test('memory change navigation wraps among fresh bytes and keeps the comparison list local',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:async()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsReadMemoryRequest:true},inspection:{frameId:4,viewId:13,
          variables:[{name:'ptr',value:'0x20000000',memoryReference:'ptr:1'}],
          scopes:[],path:[{name:'Locals',ref:88}],watches:[]}};
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update(state);
      const {panel,tools}=bar.inspector;
      panel.style.width='290px';
      panel.querySelector('.studio-peek-memory').click();
      const box=panel.querySelector('.studio-memory-preview');
      const [previous,,,refresh,seek]=box.querySelectorAll('.studio-memory-nav > button');
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const reply=(hex,previousHex)=>bar.update({token:state.token,sessionId:'A',threadId:9,
        memoryPreview:{...actions.at(-1).id,address:'0x20000000',hex,previousHex}});
      const key=(node,key,extra)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
      const jump=()=>box.querySelector('.studio-memory-cycle');
      const target=()=>box.querySelector('.studio-memory-cell[aria-current]')?.value;
      reply('0000');previous.click();reply('0000000000');
      refresh.click();reply('001100330055','0000000000');
      const initial=actions.length;
      expect(jump().textContent==='Next' && jump().title.includes('Shift+F3'),'discover next and previous');
      jump().click();
      expect(target()==='1' && box.querySelector('summary').textContent==='2 / 5 bytes changed','first common changed byte');
      jump().dispatchEvent(new MouseEvent('click',{shiftKey:true}));
      expect(target()==='3' && box.innerText.includes('-13 · 33'),'shift click wraps backwards');
      key(document.activeElement,'F3');
      expect(target()==='1' && key(document.activeElement,'F3',{ctrlKey:true}),'F3 wraps, modified keys pass through');
      box.querySelectorAll('.studio-memory-cell')[2].click();
      key(document.activeElement,'F3',{shiftKey:true});
      expect(target()==='1','previous change from a steady byte');
      seek.click();
      expect(key(box.querySelector('input'),'F3') && target()==='1','leave the offset draft alone');
      seek.click();
      expect(actions.length===initial,'no calls during change navigation');
      refresh.click();reply('11'.repeat(16),'00'.repeat(16));
      const details=box.querySelector('details');
      const opened=new Promise(done=>details.addEventListener('toggle',done,{once:true}));
      details.querySelector('summary').click();await opened;
      const cells=details.querySelectorAll('.studio-memory-delta button');
      cells[1].focus();key(cells[1],'End');
      expect(document.activeElement===cells[15] && target()==='1' &&
        [...cells].filter(cell=>cell.tabIndex===0).length===1,'one tab stop, no visit before activation');
      cells[15].click();
      expect(target()==='15' && cells[15].getAttribute('aria-current')==='true' && details.open &&
        document.activeElement.getBoundingClientRect().top>=tools.getBoundingClientRect().bottom &&
        box.scrollWidth<=box.clientWidth,'locate the last change above a long list and retain details');
      box.querySelector('.studio-memory-history button').click();
      expect(target()==='1' && cells[1].getAttribute('aria-current')==='true','restore change through history');
      refresh.click();reply('1100','0000');
      expect(jump().textContent==='Locate','single change');
      jump().click();cells[15].click();
      expect(target()==='0' && actions.length===initial+2,'old rows cannot navigate a new page');
      refresh.click();reply('1100','1100');
      expect(!jump() && key(refresh,'F3'),'no changes leave no shortcut or button');
    }}));

test('narrow variable rows keep the identifier, address and actions readable through filtering and editing',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:4,name:'transform',line:16};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsSetVariable:true}};
      const variables=[{name:'input',value:'35'},
        {name:'local_target',value:'0x20000000 <observed>',variablesReference:8},
        {name:'very_long_name_'.repeat(5),value:'0x'+'a'.repeat(96),variablesReference:17}];
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      bar.update({...state,inspection:{frameId:4,viewId:13,variables,scopes:[],path:[{name:'Locals',ref:88}],
        watchCandidates:['input','local_target'],watches:[]}});
      const {panel,search}=bar.inspector;
      const [short,term,long]=panel.querySelectorAll('dt');
      const cell=term.nextElementSibling,expand=term.querySelector('button');
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
      const singleLine=node=>{
        const range=document.createRange();range.selectNodeContents(node);
        const boxes=Array.from(range.getClientRects());
        return boxes.length && boxes.every(box=>box.top===boxes[0].top);
      };
      for (const width of [290,430,820]) {
        panel.style.width=width+'px';
        expect(singleLine(expand) && singleLine(cell.querySelector('code')),'preserve identifier and pointer');
        expect(short.nextElementSibling.getBoundingClientRect().top<short.getBoundingClientRect().bottom,
          'keep short scalars on one row');
        expect(panel.scrollWidth<=panel.clientWidth && long.clientHeight>term.clientHeight,'wrap oversized rows');
      }
      panel.style.width='290px';
      const {tools}=bar.inspector,edit=cell.querySelector('.studio-edit-variable');
      edit.click();
      const rowHeight=term.parentElement.offsetHeight;
      bar.inspector.editing.form.querySelector('[type=button]').click();
      panel.style.maxHeight=(tools.offsetHeight+rowHeight+10)+'px';
      edit.click();
      expect(term.getBoundingClientRect().top>=tools.getBoundingClientRect().bottom-1 &&
        cell.getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom+1,'reveal name and editor together');
      bar.inspector.editing.form.querySelector('[type=button]').click();
      search.value='local_target';search.dispatchEvent(new Event('input'));
      expect(short.hidden && long.hidden && !term.hidden && !cell.hidden,'filter the pair together');
      cell.querySelector('.studio-edit-variable').click();
      const {form,value}=bar.inspector.editing;
      expect(value.value===variables[1].value && value.clientWidth>75 && panel.scrollWidth<=panel.clientWidth,'full editor');
      form.querySelector('[type=button]').click();
      cell.querySelector('.studio-watch-variable').click();expand.click();
      const [,watch,child]=actions;
      expect(watch.op==='watchVariable' && watch.id.expression==='local_target' && watch.id.index===1,'watch this row');
      expect(child.op==='expand' && child.id.index===1 && child.id.viewId===13,'expand this row');
    }}));

test('inline editing preserves values and supports cancel, retry and stale draft rejection',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:5,name:'process',line:10,path:'/src/main.c'};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsSetVariable:true}};
      const inspection={frameId:5,viewId:11,variables:[{name:'count',value:'20',previous:'18'},{name:'ro',value:'3'}],
        blockedEdits:[1],scopes:[],path:[{name:'Locals',ref:88}],watches:[],previousLine:9};
      const update=patch=>bar.update({...state,inspection:{...inspection,...patch}});
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();update();
      const {panel}=bar.inspector;
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,180));};
      const edits=panel.querySelectorAll('.studio-edit-variable'),edit=edits[0];
      expect(edits.length===1,'read-only child');
      for (const width of [300,840]) {
        panel.style.width=width+'px';
        edit.click();
        const {form,value}=bar.inspector.editing;
        expect(value===document.activeElement && value.selectionEnd===2 && value.value==='20','focus and select');
        expect(form.parentElement.querySelector('code').innerText.includes('18 → 20'),'preserve comparison');
        expect(panel.scrollWidth<=panel.clientWidth && value.clientWidth>70,'usable width');
        value.value='7';form.querySelector('button[type=button]').click();
        expect(!form.isConnected && document.activeElement===edit && actions.length===1,'cancel locally');
      }
      edit.click();bar.inspector.editing.form.requestSubmit();
      edit.click();bar.inspector.editing.value.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      expect(document.activeElement===edit && !panel.hidden && actions.length===1,'Escape and unchanged value');
      edit.click();
      const {form,value,save}=bar.inspector.editing;
      value.value='bad';form.requestSubmit();form.requestSubmit();
      const action=actions[1];
      expect(actions.length===2 && action.op==='setValue' && action.threadId===9 && action.id.viewId===11 &&
        action.id.name==='count' && action.id.index===0 && action.id.frameId===5 && action.id.ref===88,'send once');
      update({busy:true});update({error:'Invalid value'});
      expect(form.innerText.includes('Invalid value') && value.value==='bad' && !save.disabled,'retain failed input');
      value.value='22';form.requestSubmit();
      expect(actions.length===3 && actions[2].id.value==='22','retry');
      update({viewId:12});
      form.dispatchEvent(new Event('submit',{cancelable:true}));
      expect(!form.isConnected && !bar.inspector.editing && actions.length===3,'discard old view');
      const current=panel.querySelector('.studio-edit-variable');
      current.click();
      const draft=bar.inspector.editing;
      draft.value.value='9';draft.form.requestSubmit();
      update({viewId:12,editStale:true});
      expect(draft.value.readOnly && draft.save.disabled && draft.error.innerText.includes('Reopen'),'external write');
      draft.form.querySelector('button[type=button]').click();
      expect(current.disabled && panel.innerText.includes('Reopen'),'reinspect before writing again');
    }}));

test('write readback verifies the refreshed child before slow watches, with no extra debugger reads',async t=>{
  const h=inspecting(t);
  h.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{supportsSetVariable:true}});
  const first={name:'counter',type:'int',evaluateName:'s.counter',value:'20'};
  const current={...first,value:'31'};
  let variables=[first],finish;
  h.results.variables=()=>({variables});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');await h.act('watchAdd','counter');
  h.results.setVariable=()=>({value:'ignored acknowledgement'});
  h.results.evaluate=()=>new Promise(resolve=>{finish=resolve;});
  variables=[{name:'peer',value:'90'},current];
  const request=editRequest(h.state(),0,'0x1f');
  const pending=h.controls.handle(request);
  await turn();
  const reading=h.state().inspection;
  assert.equal(reading.busy,true);
  assert.deepEqual(reading.writeResult,{from:request.id.viewId,index:1});
  assert.equal(reading.variables[1].value,'31');
  finish({result:'31'});await pending;
  assert.equal(h.state().inspection.viewId,reading.viewId);
  assert.equal(h.calls('variables').length,2);
  assert.equal(h.calls('evaluate').length,2);
  await h.act('watchRemove','counter');
  for (const replacement of [[],[current,current],[{...current,type:'long'}],
    [{...current,evaluateName:'peer.counter'}],[{...current,value:'<unavailable>'}]]) {
    variables=[first];await h.act('inspectClose');await h.act('inspect',4);
    variables=replacement;
    await h.controls.handle(editRequest(h.state(),0,'31'));
    assert.equal(h.state().inspection.writeResult.index,-1);
  }
});

test('readback locates a reordered local, retains the query, and respects a reader who moved on',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',
    exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      const frame={id:5,name:'process',line:10,path:'/src/main.c'};
      const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],
        thread:{id:9},capabilities:{supportsSetVariable:true}};
      const rows=Array.from({length:300},(_,index)=>({name:'peer'+index,value:'20'}));
      const before=[{name:'counter',value:'20'},...rows],after=[...rows,{name:'counter',value:'31'}];
      const update=(viewId,variables,patch)=>bar.update({...state,inspection:{frameId:5,viewId,variables,
        scopes:[],path:[{name:'Locals',ref:88}],watches:[],...patch}});
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
      const {panel,search,values,tools}=bar.inspector;
      const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(-160));};
      const write=()=>{
        update(11,before);
        values.querySelector('.studio-edit-variable').click();
        const {form,value}=bar.inspector.editing;
        value.value='0x1f';form.requestSubmit();
        update(11,before,{busy:true});
        update(12,[],{busy:true,writeResult:{from:11}});
      };
      const result={writeResult:{from:11,index:300}};
      for (const width of [305,860]) {
        panel.style.width=width+'px';
        update(11,before);
        search.value='20';search.dispatchEvent(new Event('input'));
        write();update(13,after,{...result,busy:true});
        const row=values.querySelector('dd.studio-readback');
        expect(row?.querySelector('code').textContent==='31' && row.innerText.includes('Was 20'),'actual readback');
        expect(row===document.activeElement && row.previousElementSibling.innerText.includes('Outside filter'),'auto locate');
        expect(row.getBoundingClientRect().top>=tools.getBoundingClientRect().bottom-1 &&
          row.getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom+1,'visible row');
        update(13,after,result);
        expect(row.isConnected && !row.hidden && panel.scrollWidth<=panel.clientWidth,'retain until watches finish');
        if (width===305) row.querySelector('.studio-back-variable').click();
        else row.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(row.hidden && search.value==='20' && document.activeElement===search,'return to search');
      }
      write();search.focus();update(13,after,result);
      expect(!bar.inspector.readback && document.activeElement===search,'do not steal focus');
      write();update(13,[],{writeResult:{from:11,index:-1},error:'No locals'});
      expect(!bar.inspector.readback && panel.innerText.includes('Readback unavailable'),'no guessed value');
      write();update(13,after,{writeResult:{from:9,index:300}});
      expect(!bar.inspector.readback && actions.length===6,'require the matching write and no extra requests');
    }}));

test('a successful write followed by a failed local refresh clears old values and refreshes watches',async t=>{
  const h=inspecting(t);
  h.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{
    supportsSetVariable:true,supportsReadMemoryRequest:true}});
  h.event('stopped',{threadId:4});await turn();
  await h.act('inspect');await h.act('watchAdd','counter');
  h.results.readMemory=()=>({address:'0x3000',data:'BA==',unreadableBytes:63});
  await h.act('memory','0x3000');
  assert.deepEqual(h.state().inspection.listing,['0x3000  04']);
  h.results.setVariable=()=>({value:'9'});
  h.results.variables=()=>{throw Error('Locals unavailable');};
  h.results.evaluate=()=>({result:'9'});
  await h.controls.handle(editRequest(h.state(),0,'9'));
  assert.equal(h.state().inspection.error,'Locals unavailable');
  assert.equal(h.state().inspection.writeResult.index,-1);
  assert.equal(h.state().inspection.listing,undefined);
  assert.equal(h.state().inspection.unreadableBytes,undefined);
  assert.deepEqual(h.state().inspection.variables,[]);
  assert.deepEqual(h.state().inspection.watches,[{expression:'counter',value:'9'}]);
  assert.equal(h.state().inspection.busy,false);
});

test('watch values survive a scope error but never cross a closed inspector or a session change',async t=>{
  const h=inspecting(t);
  h.results.scopes=()=>({scopes:[{name:'Other',variablesReference:8},
    {name:'Locals',presentationHint:'locals',variablesReference:14}]});
  h.event('stopped',{threadId:4});await turn();
  await h.act('inspect');await h.act('watchAdd','total');
  assert.equal(h.state().inspection.path[0].name,'Locals');
  h.results.scopes=()=>{throw Error('No symbols');};
  await h.act('inspect',7);
  assert.equal(h.state().inspection.error,'No symbols');
  assert.deepEqual(h.state().inspection.variables,[]);
  assert.deepEqual(h.state().inspection.watches,[{expression:'total',value:'total@7'}]);
  let finish;
  h.results.evaluate=()=>new Promise(resolve=>{finish=resolve;});
  const pending=h.act('inspect',4);await turn();
  await h.act('inspectClose');
  finish({result:'stale'});await pending;
  assert.equal(h.state().inspection,undefined);
  h.results.evaluate=()=>({result:'live'});
  await h.act('inspect',7);
  assert.equal(h.state().inspection.watches[0].value,'live');
  h.event('terminated');
  const next=h.connect('replacement');
  next.results.stackTrace=h.results.stackTrace;
  next.results.scopes=()=>({scopes:[]});
  next.event('stopped',{threadId:4});await turn();
  assert.equal(h.state().inspection,undefined);
  await h.act('inspect');
  assert.deepEqual(h.state().inspection.watches,[]);
});

test('the open inspector shows locals before watches without requesting another read after a step',
  browser_required,async t=>{
    const h=inspecting(t);
    h.event('stopped',{threadId:4});await turn();
    const first=h.state();
    await h.act('inspect');await h.act('watchAdd','total');
    const initial=h.state();
    let finish;
    h.results.evaluate=()=>new Promise(resolve=>{finish=resolve;});
    const index=h.states.length;
    h.event('continued',{threadId:4});h.event('stopped',{threadId:4});await turn();
    const loading=h.states.slice(index);
    finish({result:'33'});await turn();
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{first,initial,loading,ready:h.state()},
      exercise:({first,initial,loading,ready})=>{
        const actions=[],root=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(first);root.querySelector('[data-debug-panel=inspector]').click();
        bar.update(initial);
        const text=()=>root.querySelector('.studio-inspector').innerText;
        if (!text().includes('total = total@4')) throw Error(text());
        for (const state of loading) bar.update(state);
        if (!text().includes('counter') || !text().includes('total = …') || text().includes('total@4')) throw Error(text());
        bar.update(ready);
        if (!text().includes('total = 33')) throw Error(text());
        if (actions.filter(a=>a.op==='inspect').length!==1) throw Error('duplicate inspection');
      }});
  });

async function pausedCounter(t) {
  const h=inspecting(t);
  h.line=20;
  h.locals=()=>[{name:'pending',evaluateName:'pending',value:'false'},
    {name:'count',evaluateName:'count',type:'int',value:String(h.line-18)}];
  h.frames=()=>[
    {id:h.line,name:'worker',line:h.line,source:{path:'src/jobs.c'},instructionPointerReference:'0x'+h.line},
    {id:h.line+1,name:'main',line:65,source:{path:'src/main.c'},instructionPointerReference:'0x1244'}
  ];
  h.results.stackTrace=()=>({stackFrames:h.frames()});
  h.results.variables=()=>({variables:h.locals()});
  h.results.evaluate=()=>({result:String((h.line-18)*2)});
  h.event('stopped',{threadId:4,reason:'breakpoint'});await turn();
  h.initial=h.state();
  await h.act('inspect');await h.act('watchAdd','count * 2');
  h.step=async({command='next',threadId=4,reason='step',intervene}={})=>{
    h.tracker.onWillReceiveMessage({type:'request',seq:h.line,command,arguments:{threadId:4}});
    h.event('continued',{threadId:4,allThreadsContinued:true});
    intervene?.();
    h.line++;
    h.event('stopped',{threadId,reason});await turn();
    return h.state().inspection;
  };
  return h;
}

test('a step compares readable locals and watches across fresh DAP handles, even while a watch is pending',async t=>{
  const h=await pausedCounter(t);
  let finish;
  h.results.evaluate=()=>new Promise(resolve=>{finish=resolve;});
  const partial=await h.step();
  assert.equal(partial.frameId,21);
  assert.equal(partial.previousLine,20);
  assert.deepEqual(partial.variables.map(v=>v.previous),[undefined,'2']);
  assert.deepEqual(partial.watches,[{expression:'count * 2',value:'…'}]);
  finish({result:'6'});await turn();
  assert.deepEqual(h.state().inspection.watches,[{expression:'count * 2',value:'6',previous:'4'}]);
  h.results.evaluate=()=>{throw Error('Out of scope');};
  const failed=await h.step();
  assert.equal(failed.watches[0].previous,undefined);
  assert.equal(failed.variables[1].previous,'3');
  h.results.evaluate=()=>({result:'10'});
  assert.equal((await h.step()).watches[0].previous,undefined);
  assert.equal(h.calls('variables').length,4);
  assert.equal(h.calls('evaluate').length,4);
});

test('previous step source uses a verified view while watches load and reuses the compared locals',async t=>{
  const h=await pausedCounter(t);
  let finish,current;
  h.results.evaluate=()=>new Promise(resolve=>{finish=resolve;});
  h.controls.showFrame=(frame,folder,valid)=>{current=valid;h.opened.push(frame);};
  const partial=await h.step();
  const {token,frame}=h.state(),{frameId,viewId}=partial;
  const table=()=>h.controls.location.data.inspection.variables;
  const locals=table();
  const jump=(changes={},threadId=4)=>h.controls.handle({op:'comparisonSource',threadId,token,
    id:{frameId,viewId,line:900,path:'ignored.c',...changes}});
  await jump({frameId:20});await jump({viewId:viewId+1});await jump({},7);
  assert.equal(h.opened.length,0);
  await jump();
  assert.deepEqual(h.opened,[{...frame,line:20}]);
  assert.equal(current(),true);
  finish({result:'6'});await turn();
  assert.equal(table(),locals);
  assert.equal(h.state().inspection.watches[0].previous,'4');
  await h.act('watchRemove','count * 2');
  assert.equal(table(),locals);
  await jump();
  assert.equal(h.opened.length,2);
  assert.equal(h.calls('variables').length,2);
  assert.equal(h.calls('evaluate').length,2);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  assert.equal(current(),false);
  await jump();await h.step();await jump();
  assert.equal(h.opened.length,2);
});

test('step deltas exclude shadowed, unavailable, newly visible and retyped variables',async t=>{
  const h=await pausedCounter(t);
  h.locals=()=>[{name:'count',type:'int',value:'4'}, {name:'count',type:'int',value:'5'},
    {name:'pending',value:'<optimized out>'},{name:'newName',value:'2'}];
  assert.ok((await h.step()).variables.every(row=>row.previous===undefined));
  h.locals=()=>[{name:'count',type:'int',value:'6'},{name:'newName',type:'char',value:'3'},{name:'pending',value:'true'}];
  assert.ok((await h.step()).variables.every(row=>row.previous===undefined));
});

test('changed frames, callers, incomplete stacks and unrelated stops never use the preceding sample',async t=>{
  const h=await pausedCounter(t);
  const unrelated=async options=>{
    const view=await h.step(options);
    assert.equal(view.previousLine,undefined);
    assert.ok([...view.variables,...view.watches].every(row=>row.previous===undefined));
  };
  await unrelated({command:'continue'});
  await unrelated({reason:'breakpoint'});
  await unrelated({intervene:()=>h.event('invalidated',{areas:['stacks']})});
  const original=h.frames;
  h.frames=()=>{const frames=original();frames[1].instructionPointerReference='0x333';return frames;};
  await unrelated();
  h.frames=()=>[...original(),original()[1]];
  await unrelated({command:'stepIn'});
  h.results.stackTrace=()=>({stackFrames:original(),totalFrames:70});
  await unrelated();await unrelated();
  h.results.stackTrace=()=>({stackFrames:original()});
  await unrelated();
  await h.act('inspect',h.line+1);
  await unrelated();
  h.results.threads=()=>({threads:[{id:7,name:'worker'}]});
  await unrelated({threadId:7});
});

test('a write, an unobserved stop or a different session breaks a step comparison even with identical symbols',async t=>{
  const h=await pausedCounter(t);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  assert.equal((await h.step()).previousLine,undefined);
  h.event('stopped',{threadId:4,reason:'step'});
  await turn();
  assert.equal(h.state().inspection.previousLine,undefined);
  const other=h.connect('other');
  Object.assign(other.results,h.results);
  other.event('stopped',{threadId:4,reason:'step'});
  await h.act('session','other');await turn();
  assert.equal(h.state().inspection.previousLine,undefined);
  assert.equal(h.state().inspection.watches.length,0);
  await h.act('session','arm');await turn();
  assert.equal(h.state().inspection.previousLine,undefined);
});

test('a scope and its children share only the current frame reads, with invalidation on writes and resume',async t=>{
  const h=inspecting(t);
  let value='1';
  h.results.variables=({variablesReference})=>({variables:[variablesReference===14
    ? {name:'job',value:'{...}',variablesReference:77} : {name:'count',value}]});
  h.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{supportsSetVariable:true}});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  await h.browse('expand',0);await h.browse('parent',0);await h.browse('expand',0);
  assert.equal(h.calls('variables').length,2);
  h.results.setVariable=()=>{value='2';return {value};};
  await h.controls.handle(editRequest(h.state(),0,'2'));await h.browse('parent',0);await h.browse('expand',0);
  assert.equal(h.state().inspection.variables[0].value,'2');
  assert.equal(h.calls('variables').length,4);
  value='3';
  h.tracker.onDidSendMessage({type:'response',command:'setExpression',success:true});
  await h.browse('parent',0);await h.browse('expand',0);
  assert.equal(h.state().inspection.variables[0].value,'3');
  assert.equal(h.calls('variables').length,6);
  h.event('continued',{threadId:4});h.event('stopped',{threadId:4});await turn();
  await h.browse('expand',0);
  assert.equal(h.calls('variables').length,8);
});

test('the inspector can isolate changed rows locally and expose old and new values at either width',
  browser_required,async t=>{
    const h=await pausedCounter(t);
    await h.step();
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready:h.state()},
      exercise:({initial,ready})=>{
        const actions=[],root=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);root.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const panel=root.querySelector('.studio-inspector'),filter=panel.querySelector('.studio-step-changes > button');
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
        expect(panel.innerText.includes('Previous step L20 · 2 changed'),'summary');
        expect(panel.innerText.includes('2 → 3') && panel.innerText.includes('count * 2 = 4 → 6'),'values');
        expect(panel.querySelector('.studio-value-pair').getAttribute('aria-label').includes('current value 3'),'screen reader');
        filter.focus();filter.click();
        expect(document.activeElement===filter && filter.getAttribute('aria-pressed')==='true','pressed');
        expect(!panel.innerText.includes('pending') && panel.innerText.includes('count'),'filter');
        filter.click();
        expect(panel.innerText.includes('pending') && actions.length===1,'restore without DAP');
        const source=panel.querySelector('.studio-change-source');
        source.click();
        expect(source.title==='Reveal previous step source L20' && actions.at(-1).op==='comparisonSource' &&
          actions.at(-1).threadId===4 && actions.at(-1).id.viewId===ready.inspection.viewId &&
          !panel.hidden,'open the verified previous line while keeping the inspector');
        expect(panel.scrollWidth<=panel.clientWidth,'horizontal overflow');
        panel.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(panel.hidden && actions.at(-1).op==='inspectClose','escape');
      }});
  });

async function changedRows(t) {
  const h=await pausedCounter(t);
  h.locals=()=>Array.from({length:100},(_,i)=>({
    name:i===0 ? 'count' : 'sample_'+i,type:'int',
    value:[0,40,99].includes(i) ? String(h.line+i) : String(i)
  }));
  await h.act('watchAdd','count');
  h.results.evaluate=({expression})=>({result:String(expression==='count' ? h.line : h.line*2)});
  await h.step();
  let finish;
  const read=h.results.evaluate;
  h.results.evaluate=args=>args.expression==='count' ? new Promise(resolve=>{finish=()=>resolve(read(args));}) : read(args);
  const before=h.calls('variables').length;
  await h.step();
  const pending=h.state();
  finish();await turn();
  assert.equal(h.calls('variables').length,before+1);
  const ready=h.state();
  h.results.evaluate=read;
  await h.step();
  return {initial:h.initial,pending,ready,next:h.state()};
}

test('move between visible changed locals and watches without re-rendering the list or sending more requests',
  browser_required,async t=>{
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header><div style="height:200vh"></div>',input:await changedRows(t),
      exercise:({initial,pending,ready,next})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        const {panel,search,filter,tools}=bar.inspector;
        const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
        const key=(key,target=document.activeElement)=>target.dispatchEvent(
          new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,200));};
        const nav=panel.querySelector('.studio-change-nav'),number=()=>nav.querySelector('output').textContent;
        const up=nav.querySelector('[aria-label="Previous change"]'),down=nav.querySelector('[aria-label="Next change"]');
        const current=()=>panel.querySelector('.studio-current-change[aria-current]');
        const check=(position,name)=>{
          const row=current(),rect=row?.getBoundingClientRect();
          expect(row && document.activeElement===row && number()===position,'position '+position);
          expect(row.querySelector('code').getAttribute('aria-label').includes(name),'row '+name);
          expect(rect.top>=tools.getBoundingClientRect().bottom-1 && rect.bottom<=panel.getBoundingClientRect().bottom+1,'visible '+name);
          expect(!window.scrollY && panel.scrollWidth<=panel.clientWidth,'only the inspector scrolls');
        };
        bar.update(pending);
        expect(number()==='– / 3','locals while a watch is pending');
        down.click();check('1 / 3','count');
        expect(up.disabled,'first item');
        key('ArrowDown');check('2 / 3','sample_40');
        bar.update(ready);check('2 / 5','sample_40');
        const table=panel.querySelector('dl');
        key('End');check('5 / 5','count =');
        expect(down.disabled,'last item');
        key('ArrowDown');check('5 / 5','count =');
        up.click();check('4 / 5','count * 2');
        key('Home');check('1 / 5','count');
        panel.querySelectorAll('dd .studio-value-pair')[2].click();check('3 / 5','sample_99');
        query('count');filter.click();
        expect(number()==='– / 3' && !current(),'clear excluded change');
        up.click();check('3 / 3','count =');
        key('ArrowUp');check('2 / 3','count * 2');
        query('count *');expect(number()==='1 / 1' && up.disabled && down.disabled,'only visible watch');
        nav.querySelector('output').click();check('1 / 1','count * 2');
        query('absent');expect(number()==='0 / 0' && !current() && panel.innerText.includes('No matches'),'empty');
        query('count');search.focus();
        expect(key('End',search) && !current(),'do not intercept typing');
        down.focus();key('End');check('3 / 3','count =');
        expect(panel.querySelector('dl')===table && actions.length===1,'no table rebuild or DAP request');
        bar.update(next);
        expect(!current() && number()==='– / 3' && search.value==='count' && filter.getAttribute('aria-pressed')==='true',
          'fresh selection on step, keep query and changes only');
      }});
  });

test('seeking a long change list previews only and commits one visible local or watch in the same view',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:500},(_,i)=>({name:'sensor_'+i,value:'ok',previous:i%2?'wait':undefined}));
      const watches=[{expression:'queue_count',value:'10',previous:'5'}];
      const show=viewId=>bar.update({...state,inspection:{frameId:5,viewId,variables,scopes:[],path:[],watches,previousLine:9}});
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();show(1);
      const {panel,jump,search}=bar.inspector,{seek,preview}=jump,table=panel.querySelector('dl');
      panel.style.width='min(100%,272px)';
      const query=value=>{search.value=value;search.dispatchEvent(new Event('input'));};
      const slide=value=>{
        seek.dispatchEvent(new PointerEvent('pointerdown'));
        seek.value=value;seek.dispatchEvent(new Event('input'));
      };
      const commit=()=>seek.dispatchEvent(new Event('change'));
      const top=panel.scrollTop;
      slide(224);
      check(!seek.hidden && !preview.hidden && preview.textContent.includes('sensor_447') &&
        !jump.current && panel.scrollTop===top && panel.scrollWidth<=panel.clientWidth,'preview only');
      seek.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      seek.value=235;seek.dispatchEvent(new Event('input'));commit();
      check(preview.hidden && !jump.current && seek.value==='0','ignore later events in a cancelled drag');
      slide(251);commit();
      check(jump.current.key==='Watch queue_count' && panel.scrollTop>top && document.activeElement===seek &&
        seek.getAttribute('aria-valuetext').includes('251 / 251'),'one jump to the last watch');
      query('sensor_1');
      slide(12);commit();
      check(jump.current===jump.visible[11] && jump.current.key==='Variable sensor_111' &&
        table.isConnected && actions.join()==='inspect','filtered ordinal and table reuse');
      slide(13);query('sensor_499');commit();
      check(seek.hidden && !jump.current,'no seek control on a short result');
      query('');slide(55);show(2);seek.value=56;commit();
      check(!jump.current && seek.value==='0','a late release cannot select in a new view');
    }}));

test('refreshing changed watches preserves a pending drag but reordered expressions cancel it',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.getElementById('commands'),(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:400},(_,i)=>({name:'sensor_'+i,value:'ok',previous:'wait'}));
      const watches=Array.from({length:40},(_,i)=>({expression:'queue_'+i,value:'2',previous:'1'}));
      const refresh=()=>bar.update({...state,inspection:{frameId:5,viewId:1,variables,scopes:[],path:[],watches,previousLine:9}});
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();refresh();
      const {jump,panel}=bar.inspector,{seek,visible}=jump;
      const drag=value=>{
        seek.dispatchEvent(new PointerEvent('pointerdown'));
        seek.value=value;seek.dispatchEvent(new Event('input'));
      };
      const release=()=>seek.dispatchEvent(new Event('change'));
      drag(420);release();drag(433);
      watches[19]={...watches[19],value:'3'};
      watches[32]={...watches[32],value:'4'};
      refresh();
      check(jump.visible===visible && jump.current===visible[419] && jump.current.cell.isConnected &&
        jump.seeking && jump.preview.textContent.includes('queue_32'),'refresh the selection without losing the preview');
      release();
      check(jump.current===visible[432] && jump.current.cell.textContent.includes('4'),'use the updated destination');
      panel.querySelector('[data-values="watches"]').click();
      drag(12);refresh();release();
      check(jump.current.expression==='queue_11','preserve the watch-only change order');
      drag(8);watches.reverse();refresh();release();
      check(!jump.seeking && jump.current.expression==='queue_11' && seek.value==='29' && actions.join()==='inspect',
        'ignore the stale release after a reorder');
    }}));

test('quick watch reuses a verified displayed value once, rejects stale rows and evaluates on the next stop',async t=>{
  const h=await pausedCounter(t);
  const id={frameId:20,ref:30,index:1,expression:'count'};
  const action={op:'watchVariable',token:h.state().token,threadId:4,id};
  for (const args of [{threadId:2},{id:{...id,frameId:21}},{id:{...id,ref:40}},{id:{...id,expression:'pending'}}])
    await h.controls.handle({...action,...args});
  assert.equal(h.state().inspection.watches.length,1);
  await h.controls.handle(action);await h.controls.handle(action);
  assert.deepEqual(h.state().inspection.watches.at(-1),{expression:'count',value:'2'});
  assert.equal(h.state().inspection.watches.length,2);
  assert.equal(h.calls('variables').length,1);
  assert.equal(h.calls('evaluate').length,1);
  h.results.evaluate=({expression})=>({result:expression==='count'?'3':'6'});
  const next=await h.step();
  assert.deepEqual(next.watches.at(-1),{expression:'count',value:'3',previous:'2'});
  assert.equal(h.calls('evaluate').length,3);
  await h.act('watchRemove','count');await h.controls.handle(action);
  assert.equal(h.state().inspection.watches.length,1);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  await h.controls.handle({...action,token:h.state().token,id:{...id,frameId:21,ref:31}});
  assert.equal(h.state().inspection.watches.length,1);
});

async function linkedWatch(t) {
  const h=await pausedCounter(t);
  await h.act('watchRemove','count * 2');
  h.locals=()=>Array.from({length:250},(_,i)=>({
    name:'sensor_'+i,type:'sensor_t',evaluateName:'sensor_'+i,value:String(h.line+i)
  }));
  await h.step();await h.step();
  const ready=h.state();
  const {thread,token,inspection:{frameId,path}}=ready;
  const calls=h.calls('evaluate').length;
  await h.controls.handle({op:'watchVariable',token,threadId:thread.id,
    id:{frameId,index:125,expression:'sensor_125',ref:path[0].ref}});
  const watched=h.state();
  assert.equal(h.calls('evaluate').length,calls);
  await h.act('watchRemove','sensor_125');
  const removed=h.state();
  await h.step();
  return {initial:h.initial,ready,watched,removed,next:h.state()};
}

test('reveal a filtered watch and return to the same variable without rebuilding the table or reading again',
  browser_required,async t=>{
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header><div style="height:200vh"></div>',input:await linkedWatch(t),
      exercise:({initial,ready,watched,removed,next})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action.op));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();bar.update(ready);
        const {panel,search,filter,tools}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(-160));};
        search.value='sensor_t';search.dispatchEvent(new Event('input'));filter.click();
        const quick=panel.querySelectorAll('.studio-watch-variable')[125];
        quick.scrollIntoView({block:'center'});quick.focus({preventScroll:true});
        const top=panel.scrollTop;
        const returned=()=>{
          expect(document.activeElement===quick && top>0 && Math.abs(panel.scrollTop-top)<2,'return to row');
          expect(search.value==='sensor_t' && filter.getAttribute('aria-pressed')==='true','preserve filters');
          expect(!panel.hidden && !panel.querySelector('.studio-located-watch'),'end visit');
        };
        quick.click();bar.update(watched);returned();
        expect(quick.title==='Reveal watch sensor_125','reuse button');
        const located=()=>{
          const row=panel.querySelector('.studio-located-watch'),rect=row?.getBoundingClientRect();
          expect(row?.innerText.includes('Outside filter') && row.innerText.includes('sensor_125 = 147'),'watch');
          expect(rect.top>=tools.getBoundingClientRect().bottom-1 && rect.bottom<=panel.getBoundingClientRect().bottom+1,'visible');
          expect(panel.scrollWidth<=panel.clientWidth && document.activeElement===row.querySelector('.studio-back-variable'),'focus');
          return row;
        };
        quick.click();located();bar.update(watched);located();
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        returned();expect(panel.querySelector('.studio-watch-row').hidden,'hide again');
        quick.click();located().querySelector('.studio-back-variable').click();returned();
        expect(actions.join()==='inspect,watchVariable','local navigation');
        quick.click();located().querySelector('.studio-watch-link').click();returned();
        quick.click();located().querySelector('.studio-variable-actions button').click();bar.update(removed);returned();
        expect(quick.title==='Watch sensor_125' && actions.at(-1)==='watchRemove','remove and refocus');
        bar.update(watched);quick.click();located();bar.update(next);
        expect(!quick.isConnected && !panel.querySelector('.studio-located-watch'),'forget previous pause');
      }});
  });

test('a verified watch reveals its loaded variable and returns without losing filters or reading again',
  browser_required,async t=>{
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:await linkedWatch(t),
      exercise:({initial,watched,next})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action.op));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        const {panel,search,tools,values}=bar.inspector;
        const check=(ok,why)=>{if (!ok) throw Error(why);};
        const q=s=>panel.querySelector(s);
        const type=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
        panel.style.width='min(100%,295px)';
        const model=watched.inspection;
        const watches=[{expression:'sensor_125 + 1',value:'148'},...model.watches];
        const show=extra=>bar.update({...watched,inspection:{...model,watches,...extra}});
        show();
        const link=q('.studio-watch-link'),table=q('dl'),quick=table.querySelectorAll('.studio-watch-variable')[125];
        check(link.textContent==='sensor_125' && panel.querySelectorAll('.studio-watch-link').length===1,
          'do not infer a link from a similar expression');
        link.scrollIntoView({block:'center'});link.focus({preventScroll:true});
        const top=panel.scrollTop;
        link.click();
        check(q('.studio-located-variable').contains(quick) && document.activeElement===quick &&
          quick.getBoundingClientRect().top>=tools.getBoundingClientRect().bottom-1 &&
          quick.getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom+1,'reveal exact local');
        quick.click();
        check(document.activeElement===link && Math.abs(panel.scrollTop-top)<2 && !q('.studio-located-variable'),
          'return to same watch');
        q('[data-values=watches]').click();type('sensor');
        link.click();show();
        check(q('.studio-located-variable').innerText.includes('Outside filter') && !values.hidden &&
          !table.children[0].checkVisibility() && quick.checkVisibility() && panel.scrollWidth<=panel.clientWidth &&
          document.activeElement===quick,
          'reveal only the linked row in a narrow watch group');
        quick.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
        check(document.activeElement===link && values.hidden && search.value==='sensor' && !panel.hidden,
          'Escape keeps the watch group and query');
        link.click();type('sensor_125');
        check(values.hidden && !q('.studio-located-variable') && table===q('dl'),'search clears temporary row');
        show({editStale:true});link.click();
        check(link.disabled && values.hidden,'invalidated values are not navigable');
        show();link.click();bar.update(next);link.click();
        check(!link.isConnected && !q('.studio-located-variable') && actions.join()==='inspect',
          'new stop clears old references, no additional requests');
      }});
  });

test('pinned watches stay visible across filters and steps, reveal the full row and discard stale values',
  browser_required,async t=>{
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:await changedRows(t),
      exercise:({initial,pending,ready,next})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action.op));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,search,filter,pinBar}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,240));};
        const control=i=>panel.querySelectorAll('.studio-pin-watch')[i];
        const pin=i=>pinBar.querySelectorAll('.studio-pin-reveal')[i];
        const table=panel.querySelector('dl');
        control(1).click();control(0).click();
        const count=pin(0);
        expect(count.textContent==='count = 21 → 22' && pin(1).textContent==='count * 2 = 42 → 44','pin order');
        const samples=Array.from(pinBar.querySelectorAll('code'));
        bar.update(ready);
        expect(samples.every(node=>node.isConnected),'same-value refresh preserves the displayed pin nodes');
        panel.querySelector('[data-values=variables]').click();
        search.value='sample_';search.dispatchEvent(new Event('input'));
        panel.scrollTop=440;
        const top=panel.scrollTop;
        expect(top>0 && count.getBoundingClientRect().top>=panel.getBoundingClientRect().top,'sticky');
        count.click();
        const visit=panel.querySelector('.studio-located-watch');
        expect(visit.innerText.includes('Outside filter') && document.activeElement.textContent==='Back to pin','visit');
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(document.activeElement===count && Math.abs(panel.scrollTop-top)<2 && table.isConnected && visit.hidden,'return');
        count.click();pin(1).click();
        expect(count.getAttribute('aria-pressed')==='false' && pin(1).getAttribute('aria-pressed')==='true' &&
          pin(1).title.includes('Click again to return') && visit.hidden,'only the active pin offers the return action');
        bar.update(ready);
        expect(pin(1).getAttribute('aria-pressed')==='true' && document.activeElement.textContent==='Back to pin',
          'a same-view update keeps the visit open');
        document.activeElement.click();
        expect(Math.abs(panel.scrollTop-top)<2 && document.activeElement===pin(1) && !panel.querySelector('.studio-located-watch'),
          'back from the second pin restores the first reading position');
        pin(1).click();count.click();count.click();
        expect(Math.abs(panel.scrollTop-top)<2 && document.activeElement===count && count.title.startsWith('Reveal watch') &&
          !pinBar.querySelector('[aria-pressed=true]') && search.value==='sample_' && visit.hidden,
          'clicking the same pin again restores the reading position and search');
        filter.click();
        expect(pinBar.childElementCount===2 && control(1).getAttribute('aria-pressed')==='true','pins outside changes');
        bar.update({active:true,sessionId:next.sessionId,token:'running'});
        expect(!pinBar.textContent.includes('22'),'no stale values on resume');
        bar.update(pending);
        expect(count.textContent==='count = …' && count.disabled,'pending');
        bar.update(next);
        expect(count===pin(0) && count.textContent==='count = 22 → 23' && !count.disabled,'new sample');
        expect(pinBar.childElementCount===2 && panel.scrollWidth<=panel.clientWidth,'no overflow');
        const caller={...next,inspection:{...next.inspection,frameId:next.frames[1].id,previousLine:undefined,
          watches:[{expression:'count',error:'Not in scope'},{expression:'count * 2',value:'4'}]}};
        bar.update(caller);
        expect(count.textContent==='count = Not in scope' && !pinBar.textContent.includes('→'),'no stale caller delta');
        control(1).click();
        expect(pinBar.childElementCount===1 && count===pin(0),'unpin from row');
        pinBar.querySelector('.studio-unpin').click();
        expect(!pinBar.checkVisibility() && control(0).getAttribute('aria-pressed')==='false','unpin from header');
        control(0).click();
        bar.update({...caller,inspection:{...caller.inspection,watches:[caller.inspection.watches[1]]}});
        expect(!pinBar.childElementCount,'removed watch also disappears');
        control(0).click();bar.update({...next,sessionId:'different'});
        expect(!pinBar.childElementCount && actions.join()==='inspect','session isolation and no extra DAP requests');
        panel.style.width='320px';
        const long={expression:'long_expression'.repeat(8),previous:'previous'.repeat(14),value:'current'.repeat(16)};
        bar.update({...next,inspection:{...next.inspection,watches:[long,...next.inspection.watches]}});
        control(0).click();control(1).click();
        expect(pinBar.scrollLeft>0 && pin(0).title.includes(long.value),'new pin in view and full value in title');
        const wheel=()=>pinBar.dispatchEvent(new WheelEvent('wheel',{deltaY:-900,cancelable:true}));
        expect(!wheel() && !pinBar.scrollLeft && wheel(),'horizontal wheel yields at the boundary');
        expect([...pin(0).querySelectorAll('code')].every(node=>node.clientWidth>20),'reserve text for both values');
        expect(panel.scrollWidth<=panel.clientWidth,'long values stay inside panel');
      }});
  });

test('watch source jumps resolve only retained stop tokens in the current verified frame',async t=>{
  const h=await pausedCounter(t);
  const stops=[h.state().token];
  for (let n=0;n<13;n++) {await h.step();stops.push(h.state().token);}
  const {token,inspection:{frameId,viewId,watchStep}}=h.state();
  assert.equal(watchStep.count,12);
  assert.equal(watchStep.from,stops.at(-2));
  const id={expression:'count * 2',stop:stops[2],frameId,viewId,line:900,path:'wrong.c'};
  const jump=(changes={},threadId=4)=>h.controls.handle({op:'watchSource',threadId,token,id:{...id,...changes}});
  let current;
  h.controls.showFrame=(frame,folder,valid)=>{current=valid;h.opened.push(frame);};
  const reads=h.calls('evaluate').length;
  await jump({stop:stops[1]});
  await jump({expression:'not registered'});
  await jump({frameId:frameId+1});
  await jump({viewId:viewId-1});
  await jump({},7);
  assert.deepEqual(h.opened,[]);
  await jump();
  assert.deepEqual(h.opened,[{...h.state().frame,line:22}]);
  assert.equal(h.state().frame.line,33);
  assert.equal(current(),true);
  await jump({stop:stops.at(-1)});
  assert.equal(h.opened[1].line,33);
  assert.equal(h.calls('evaluate').length,reads);
  h.tracker.onDidSendMessage({type:'response',command:'writeMemory',success:true});
  assert.equal(current(),false);
  await jump();
  await h.step();
  assert.equal(h.state().inspection.watchStep.count,1);
  await jump();
  assert.equal(h.opened.length,2);
});

test('pin history distinguishes loop stops, caps samples and clears on a failed read or interrupted step',
  browser_required,async t=>{
    const h=await pausedCounter(t);
    const ready=h.state(),frames=h.frames;
    h.frames=()=>{const rows=frames();rows[0].line=h.line===22 ? 21 : h.line;return rows;};
    h.results.evaluate=()=>({result:h.line<23?'6':String(h.line*2)});
    await h.step();const first=h.state();
    await h.step();const second=h.state();
    const after=h.states.length;
    for (let i=0;i<12;i++) await h.step();
    const steps=h.states.slice(after);
    h.results.evaluate=()=>({result:'<unavailable>'});
    await h.step();const failed=h.state();
    h.results.evaluate=()=>({result:'long value '.repeat(50)});
    await h.step();const recovered=h.state();
    await h.step();const again=h.state();
    assert.deepEqual(failed.inspection.watchStep.unreadable,[0]);
    const id={expression:'count * 2',frameId:again.inspection.frameId,viewId:again.inspection.viewId,stop:failed.token};
    assert.equal(h.controls.inspector.watchLine(id),undefined);
    assert.equal(h.controls.inspector.watchLine({...id,stop:recovered.token}),recovered.frame.line);
    await h.step({command:'continue'});const interrupted=h.state();
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,first,second,steps,failed,recovered,again,interrupted},
      exercise:({initial,ready,first,second,steps,failed,recovered,again,interrupted})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,search,history}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,270));};
        panel.style.width='min(100%,320px)';
        panel.querySelector('.studio-pin-watch').click();
        const button=panel.querySelector('.studio-history-button');
        expect(button.hidden,'a single value has no trail');
        bar.update(first);bar.update(second);bar.update(second);
        search.value='pending';search.dispatchEvent(new Event('input'));
        expect(button.textContent==='History 3','count distinct stops, not publications');
        button.click();
        const rows=()=>[...panel.querySelectorAll('.studio-stop-list button')];
        expect(!history.root.hidden && history.back===document.activeElement,'open in place');
        expect(rows().map(row=>row.querySelector('span').textContent).join()==='L21,L21,L20','same line stays separate');
        expect(!rows()[0].classList.contains('studio-value-change') && rows()[1].classList.contains('studio-value-change'),
          'do not imply a change on a repeated value');
        rows()[2].click();
        const action=actions.at(-1);
        expect(action.op==='watchSource' && action.token===second.token && action.threadId===4 &&
          action.id.stop===ready.token && action.id.viewId===second.inspection.viewId,'send old stop with current frame');
        rows()[2].dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(document.activeElement===button && !panel.hidden && search.value==='pending','restore pin and filter');
        const changes=new MutationObserver(()=>{});
        changes.observe(button,{attributes:true,childList:true,subtree:true});
        bar.update(second);bar.update(second);
        expect(document.activeElement===button && !changes.takeRecords().length,
          'a repeated stop preserves the focused history button without hiding or relabeling it');
        changes.disconnect();
        button.click();
        for (const state of steps) {
          bar.update(state);
          if (!state.inspection || state.inspection.busy) expect(!rows().length,'hide old stops while pending');
        }
        expect(rows().length===12 && rows()[0].textContent.includes('L34') && rows().at(-1).textContent.includes('L23'),'bounded trail');
        expect(button.textContent==='History 12' && button.getAttribute('aria-label').endsWith(' · 12'),
          'advance the visible and accessible count as real steps arrive');
        bar.update(failed);
        expect(button.hidden && history.root.hidden && !rows().length,'unreadable breaks the chain');
        bar.update(recovered);expect(button.hidden,'start a fresh chain');
        bar.update(again);button.click();
        expect(rows().length===2 && rows()[0].querySelector('code').textContent.length===257 &&
          panel.scrollWidth<=panel.clientWidth,'long sample is clipped and wraps');
        history.back.click();
        bar.update(interrupted);
        expect(button.hidden && actions.map(a=>a.op).join()==='inspect,watchSource','continue resets with no extra reads');
      }});
  });

test('pin history compares consecutive stops, skips plateaus and reveals either line without another read',
  browser_required,async t=>{
    const h=await pausedCounter(t),ready=h.state(),frames=h.frames;
    // Consecutive iterations stop on the same source line.
    h.frames=()=>{const rows=frames();rows[0].line=Math.min(h.line,22);return rows;};
    const prefix='a'.repeat(300),steps=[];
    for (const result of ['4','6','6','8','9',prefix+'a',prefix+'b',...Array(11).fill('stable')]) {
      h.results.evaluate=()=>({result});
      await h.step();steps.push(h.state());
    }
    await h.step({threadId:9});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps,other:h.state()},
      exercise:({initial,ready,steps,other})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,history}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,270));};
        const pairs=()=>[...history.list.querySelectorAll('.studio-stop-pair')];
        const sites=()=>[...history.list.querySelectorAll('button')];
        const key=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        panel.style.width='min(100%,320px)';
        panel.querySelector('.studio-pin-watch').click();
        bar.update(steps[0]);panel.querySelector('.studio-history-button').click();
        expect(history.changes.disabled && sites().length===2,'unchanged stops stay readable');
        for (const state of steps.slice(1,5)) bar.update(state);
        expect(history.changes.textContent==='Changes only 3','count transitions, not distinct values or lines');
        history.changes.click();
        expect(pairs().length===3 && sites().map(s=>s.querySelector('code').textContent).join()==='8,9,6,8,4,6',
          'show the actual predecessors in newest first order');
        const [before,after,older]=sites();
        before.focus();key('ArrowRight');expect(document.activeElement===after,'after');
        key('ArrowLeft');key('ArrowDown');expect(document.activeElement===older,'before in an older pair');
        key('End');expect(document.activeElement===sites()[4],'earliest before');
        key('Home');expect(document.activeElement===before && actions.length===1,'focus alone makes no requests');
        before.click();after.click();older.click();
        expect(actions.slice(1).every(a=>a.op==='watchSource' && a.token===steps[4].token) &&
          actions.slice(1).map(a=>a.id.stop).join()===[steps[3],steps[4],steps[2]].map(s=>s.token).join(),
          'the last unchanged stop before a change is a distinct target');
        history.all.click();
        expect(sites().length===6 && sites()[2].hasAttribute('aria-current'),'keep selected stop on return to list');
        history.changes.click();
        bar.update(steps[5]);bar.update(steps[6]);
        expect(pairs()[0].textContent.includes('change in omitted text') && panel.scrollWidth<=panel.clientWidth,
          'use full-value evidence even when displayed prefixes match');
        for (const state of steps.slice(7)) bar.update(state);
        expect(pairs().length===1 && history.changes.textContent==='Changes only 1','exclude evicted changes');
        bar.update(other);before.click();after.click();
        expect(history.root.hidden && !sites().length && actions.length===4,'no stale jumps on another thread');
      }});
  });

test('watch history returns to current source without losing a historical pair or realigning unchanged peers',
  browser_required,async t=>{
    const h=await pausedCounter(t);
    h.results.evaluate=()=>({result:h.line<22?'4':'8'});
    await h.act('watchAdd','peer');
    const ready=h.state(),steps=[];
    for(let i=0;i<4;i++) {await h.step();steps.push(h.state());}
    await h.step({command:'continue'});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps,interrupted:h.state()},
      exercise:({initial,ready,steps,interrupted})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,history}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,320));};
        panel.style.width='min(100%,300px)';
        for (const pin of panel.querySelectorAll('.studio-pin-watch')) pin.click();
        for (const step of steps.slice(0,3)) bar.update(step);
        panel.querySelector('.studio-history-button').click();
        history.together.click();history.older.click();
        const alignment=history.aligned,marker=history.jumps.firstChild;
        history.list.querySelectorAll('.studio-pair-watch')[1].click();
        history.changes.click();
        const selected=history.list.querySelector('button');
        selected.click();
        const top=panel.scrollTop;
        expect(!history.list.innerText.includes('L23') && history.source.title.startsWith('Reveal current stop') &&
          history.source.textContent.includes('Now L23'),'current plateau remains reachable from a historical pair');
        history.source.click();
        const jump=actions.at(-1);
        expect(actions.length===3 && jump.op==='watchSource' && jump.id.stop===steps[2].token &&
          jump.id.expression==='peer' && jump.id.viewId===steps[2].inspection.viewId &&
          jump.id.frameId===steps[2].inspection.frameId && jump.threadId===4,'reveal the latest verified stop for the peer');
        expect(selected.isConnected && selected.hasAttribute('aria-current') && history.comparing &&
          panel.scrollTop===top && panel.scrollWidth<=panel.clientWidth,'leave the selected pair, filter and scroll in place');
        history.back.click();
        expect(history.pair===1 && history.aligned===alignment && history.jumps.firstChild===marker,
          'reuse the alignment and markers on return');
        bar.update(steps[3]);
        expect(history.aligned!==alignment && !marker.isConnected && history.source.textContent.includes('Now L24'),
          'a new stop rebuilds alignment and refreshes the shortcut');
        bar.update(interrupted);history.source.click();
        expect(actions.length===3 && !history.aligned && history.root.hidden,'discard stale source and marker data');
      }});
  });

test('stack preview preserves the active watch comparison and returns to the same source and history row',
  browser_required,async t=>{
    const h=await pausedCounter(t);
    h.results.evaluate=()=>({result:String(h.line)});
    await h.act('watchAdd','peer');
    const ready=h.state(),steps=[];
    for (let i=0;i<10;i++) {await h.step();steps.push(h.state());}
    const current=h.state();
    await h.step({threadId:9});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps,current,other:h.state()},
      exercise:({initial,ready,steps,current,other})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);bar.panelButtons.inspector.click();
        bar.update(ready);
        const {panel,history}=bar.inspector,{stack,backToInspector}=bar;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+host.innerText.slice(0,320));};
        panel.style.width=stack.panel.style.width='min(100%,300px)';
        for (const pin of panel.querySelectorAll('.studio-pin-watch')) pin.click();
        for (const step of steps) bar.update(step);
        panel.querySelector('.studio-history-button').click();
        history.together.click();history.older.click();
        const alignment=history.aligned;
        history.list.querySelectorAll('.studio-pair-watch')[1].click();
        history.changes.click();
        const selected=history.list.lastElementChild.querySelector('button');
        selected.click();panel.scrollTop=panel.scrollHeight;
        const top=panel.scrollTop;
        const preview=()=>bar.panelButtons.stack.click();
        preview();
        expect(panel.hidden && !stack.panel.hidden && !backToInspector.hidden &&
          backToInspector.textContent.includes('Back to watch history') && stack.panel.scrollWidth<=stack.panel.clientWidth,
          'show an explicit way back instead of closing inspection');
        stack.rows[1].source.click();
        bar.update(current);backToInspector.click();
        expect(top>0 && panel.scrollTop===top && history.review?.peer.expression==='peer' && history.pair===1 &&
          selected.hasAttribute('aria-current') && document.activeElement===selected && history.aligned===alignment,
          'preserve comparison, focus and scroll through a stack source visit');
        preview();
        stack.panel.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        preview();bar.panelButtons.inspector.click();
        preview();stack.rows[0].inspect.click();
        expect(!panel.hidden && history.comparing && history.aligned===alignment &&
          actions.map(a=>a.op).join()==='inspect,watchSource,frame','all return paths reuse the same stopped frame');
        preview();stack.rows[1].inspect.click();
        expect(actions.length===4 && actions[3].op==='inspect' && actions[3].id===current.frames[1].id,
          'only an explicit different frame needs an inspection');
        preview();bar.update(other);backToInspector.click();
        expect(backToInspector.hidden && history.root.hidden && !history.aligned,'drop the preview when the stop changes');
      }});
  });

test('compare a historical change directly, keeping repeated loop stops, keyboard columns and the cached list',
  browser_required,async t=>{
    const h=await pausedCounter(t),frames=h.frames;
    h.frames=()=>{const rows=frames();rows[0].line=20;return rows;};
    h.results.evaluate=({expression})=>({result:String(h.line*(expression==='peer'?10:1))});
    await h.act('watchAdd','peer');
    const ready=h.state(),steps=[];
    for (let i=0;i<12;i++) {await h.step();steps.push(h.state());}
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps},
      exercise:({initial,ready,steps})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);bar.panelButtons.inspector.click();bar.update(ready);
        const {panel,history}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,320));};
        const key=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        panel.style.width='min(100%,300px)';
        for (const pin of panel.querySelectorAll('.studio-pin-watch')) pin.click();
        for (const step of steps.slice(0,11)) bar.update(step);
        panel.querySelector('.studio-history-button').click();
        history.changes.click();
        const links=history.list.querySelectorAll('.studio-compare-step');
        const target=links[9];
        expect(links.length===11 && target.title.includes('−10 L20 → −9 L20') &&
          panel.scrollWidth<=panel.clientWidth,'disambiguate same-line changes at narrow widths');
        links[8].focus();key('ArrowDown');expect(document.activeElement===target,'follow comparison column');
        key('ArrowLeft');expect(document.activeElement===target.previousElementSibling,'older source');
        key('ArrowRight');expect(document.activeElement===target.nextElementSibling,'newer source');
        panel.scrollTop=panel.scrollHeight;
        const top=panel.scrollTop;
        target.click();
        const index=history.aligned;
        expect(history.pair===9 && history.list.lastElementChild.textContent==='peer210→220' &&
          history.back.textContent.includes('Back to changes') && actions.length===1,'compare the exact pair without revealing source');
        history.newer.click();history.list.lastElementChild.click();history.back.click();
        expect(history.pair===8 && history.aligned===index,'return from a nested peer to the browsed step');
        key('Escape');
        expect(target.isConnected && document.activeElement===target && panel.scrollTop===top && history.pair===9,
          'restore the original change without rebuilding it');
        target.click();expect(history.aligned===index,'retain one comparison alignment');
        bar.update(steps[11]);target.click();
        expect(!target.isConnected && !history.changeOrigin && history.pair===0 && history.aligned!==index &&
          actions.length===1,'a new stop releases the old action and rows');
      }});
  });

test('paired pins match exact stops across loop iterations, late pins and gaps without reading the debugger',
  browser_required,async t=>{
    const h=await pausedCounter(t),frames=h.frames;
    h.frames=()=>{const rows=frames();rows[0].line=20;return rows;};
    h.results.evaluate=({expression})=>{
      if (expression==='count * 2') return {result:h.line<22?'4':'8'};
      if (expression==='missing' && h.line===22) return {result:'<unavailable>'};
      if (expression==='stable') return {result:'9'};
      return {result:String(h.line)};
    };
    for (const name of ['stable','late','moving','missing']) await h.act('watchAdd',name);
    const ready=h.state(),steps=[];
    for (let i=0;i<4;i++) {await h.step();steps.push(h.state());}
    await h.step({command:'continue'});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps,interrupted:h.state()},
      exercise:({initial,ready,steps,interrupted})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,history}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,350));};
        const pin=index=>panel.querySelectorAll('.studio-pin-watch')[index].click();
        const group=()=>[...history.list.querySelectorAll('.studio-pair-watch')];
        const readings=()=>Object.fromEntries(group().map(row=>[row.firstChild.textContent,row.lastChild.textContent]));
        const sites=()=>[...history.stops.querySelectorAll('button')];
        const key=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        const jumps=()=>[...history.jumps.children];
        const counts=()=>jumps().map(jump=>jump.textContent).join();
        panel.style.width='min(100%,300px)';
        for (const index of [0,1,3,4]) pin(index);
        bar.update(steps[0]);pin(2);
        bar.update(steps[1]);bar.update(steps[2]);
        panel.querySelector('.studio-history-button').click();
        history.together.click();
        expect(group().length===5 && group()[0].firstChild.textContent==='count * 2' &&
          readings()['count * 2']==='8→8' && readings().moving==='22→23','latest pair and stable anchor');
        expect(group()[1].classList.contains('studio-value-change') && readings().missing==='Not recorded→23',
          'prioritize changes, never backfill an absent value');
        const strip=jumps();
        expect(counts()==='1,3,2' && strip[0].title==='−3 L20 → −2 L20 · Changed 1/3 · Not recorded 2\nmoving' &&
          strip[2].getAttribute('aria-pressed')==='true','count only peers recorded at both ends in token order');
        expect(strip[1].classList.contains('studio-anchor-change') && !strip[0].classList.contains('studio-anchor-change'),
          'distinguish a change to the selected watch from changes to other pins');
        expect(history.nextChange.disabled && history.previousChange.title.includes('count * 2 · −2 L20 → −1 L20'),
          'target the selected watch by stop, even when other watches changed on the same line');
        history.previousChange.focus();history.previousChange.click();
        expect(document.activeElement===strip[1] && history.previousChange.disabled && history.nextChange.disabled &&
          readings()['count * 2']==='4→8',
          'one confirmed change remains reachable despite an unrelated missing peer');
        strip[0].focus();strip[0].click();
        expect(readings().moving==='20→21' && history.older.disabled,'jump straight to the earliest pair');
        expect(!history.nextChange.disabled && history.previousChange.disabled,'advance to the first change');
        key('ArrowRight');
        expect(document.activeElement===strip[1] && readings().moving==='21→22','follow the active transition');
        key('Home');
        expect(document.activeElement===strip[0],'jump to oldest retained pair');
        key('End');
        expect(document.activeElement===strip[2] && history.newer.disabled && actions.length===1,
          'move locally to the latest pair without rebuilding the strip');
        history.older.click();history.older.click();
        expect(history.older.disabled && readings().late==='Not recorded→21' && readings().missing==='Not recorded→Not recorded',
          'sampling starts at pin time and resumes only after a readable stop');
        const row=name=>group().find(item=>item.firstChild.textContent===name);
        row('late').click();
        expect(row('late').disabled && row('missing').disabled && history.name.textContent==='count * 2',
          'never open an unrelated pair when one or both records are absent');
        expect(readings().moving==='20→21' && panel.scrollWidth<=panel.clientWidth,'oldest pair and compact layout');
        row('moving').focus();key('ArrowRight');
        expect(document.activeElement===row('moving') && readings().moving==='21→22' && actions.length===1,
          'switching pairs follows the same expression without reading');
        sites()[0].click();sites()[1].click();
        expect(actions.slice(1).every(a=>a.op==='watchSource' && a.token===steps[2].token) &&
          actions[1].id.stop===steps[0].token && actions[2].id.stop===steps[1].token,'same line, different stop tokens');
        history.changes.click();
        history.list.querySelector('.studio-stop-pair button').click();
        history.together.click();
        expect(readings()['count * 2']==='4→8','keep both ends when entering through the older half');
        panel.scrollTop=panel.scrollHeight;
        const top=panel.scrollTop;
        const late=row('late');
        late.click();
        const highlighted=()=>[...history.list.querySelectorAll('.studio-pair-stop')];
        const values=()=>highlighted().map(item=>item.querySelector('code').textContent).join();
        expect(history.together.hidden && history.name.textContent==='late' && values()==='22,21' &&
          document.activeElement===highlighted()[0] && actions.length===4,'drill into the exact pair of a shorter history locally');
        const picker=history.peers,first=picker.options[0];
        const choose=value=>{picker.value=value;picker.dispatchEvent(new Event('change'));};
        expect(!picker.hidden && picker.value==='late' && picker.length===4 &&
          ![...picker.options].some(o=>o.value==='missing') && picker.title.includes('−2 L20 → −1 L20'),
          'offer only peers observed at both ends of this exact transition');
        picker.focus();history.changes.click();
        choose('stable');
        expect(values()==='9,9' && !history.comparing && history.changes.disabled && picker.value==='stable' &&
          panel.scrollWidth<=panel.clientWidth,'switch to an unchanged peer without hiding the selected pair');
        choose('count * 2');
        expect(values()==='8,4' && history.pivot.hidden && picker.options[0]===first && actions.length===4,
          'reuse the matching peers on the original watch without requesting another read');
        choose('late');
        expect(values()==='22,21' && !history.pivot.hidden && document.activeElement===picker,
          'the same pair remains selected even when a pin has a shorter history');
        const old=highlighted()[1];
        bar.update(steps[2]);
        expect(old===highlighted()[1] && panel.scrollWidth<=panel.clientWidth,'duplicate publish preserves peer details');
        history.changes.click();
        expect(values()==='21,22','select exactly one transition even across repeated lines and consecutive changes');
        highlighted()[1].focus();highlighted()[1].click();
        expect(actions.length===5 && actions[4].id.expression==='late' && actions[4].id.stop===steps[1].token,
          'only an explicit source click sends the peer token');
        key('Escape');
        expect(document.activeElement===row('late') && panel.scrollTop===top && history.name.textContent==='count * 2' &&
          sites()[0].hasAttribute('aria-current') && readings().moving==='21→22','return to the original focused comparison');
        old.click();late.click();
        expect(actions.length===5 && !history.review,'detached controls cannot resurrect a visit');
        row('stable').click();
        expect(history.changes.disabled && values()==='9,9','stable peer records are still available');
        expect(picker.options[0]===first,'the picker is reused on revisiting the same pair');
        choose('moving');
        history.back.click();
        expect(document.activeElement===row('moving') && picker.hidden,'mouse return restores the switched row focus');
        const stale=sites()[0];
        row('moving').click();
        const stalePeer=highlighted()[0];
        bar.update(steps[3]);
        expect(!picker.length && !picker.title,'new data discards old peer eligibility');
        stalePeer.click();strip[1].click();
        expect(counts()==='1,3,2,3','append the new pair and ignore detached controls');
        expect(readings().missing==='23→24' && history.newer.disabled && !history.review,'follow both watches on the next step');
        const anchored=group()[0],{inspection}=steps[3];
        bar.update(steps[3]);
        expect(group()[0]===anchored,'a duplicate publication preserves the comparison');
        row('moving').click();
        bar.update({...steps[3],inspection:{...inspection,watchStep:{...inspection.watchStep,unreadable:[3]}}});
        expect(counts()==='–,2,1,2','an incomplete pair with no known changes is not a confirmed zero');
        expect(!history.review && readings().moving==='Not recorded→Not recorded','a failed peer cannot leave stale details');
        row('stable').click();
        bar.update(interrupted);stale.click();
        history.previousChange.click();history.nextChange.click();
        expect(!jumps().length && !history.aligned && !history.changedPairs.length,'release the comparison index');
        expect(history.root.hidden && !history.review && !group().length && !sites().length && actions.length===5,'clear on resume');
      }});
  });

test('watch comparison can follow another pin at the exact pair without rebuilding a debugger session',
  browser_required,async t=>{
    const h=await pausedCounter(t),frames=h.frames;
    h.frames=()=>{const rows=frames();rows[0].line=20;return rows;};
    h.results.evaluate=({expression})=>{
      if (expression==='count * 2') return {result:h.line<23?'4':'6'};
      if (expression==='late') return {result:h.line<22?'10':h.line<24?'11':'12'};
      if (expression==='gap' && h.line===22) return {result:'<unavailable>'};
      return {result:'9'};
    };
    for (const name of ['s0','s1','s2','s3','gap','late']) await h.act('watchAdd',name);
    const ready=h.state(),steps=[];
    for (let i=0;i<4;i++) {await h.step();steps.push(h.state());}
    await h.step({threadId:9});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps,other:h.state()},
      exercise:({initial,ready,steps,other})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,history,pinBar}=bar.inspector;
        panel.style.width='min(100%,300px)';
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,300));};
        const rows=()=>[...history.list.querySelectorAll('.studio-pair-watch')];
        const row=name=>rows().find(item=>item.firstChild.textContent===name);
        const shiftClick=node=>node.dispatchEvent(new MouseEvent('click',{shiftKey:true,bubbles:true}));
        const open=button=>{button.click();history.together.click();};
        const pin=i=>panel.querySelectorAll('.studio-pin-watch')[i].click();
        for (let i=0;i<6;i++) pin(i);
        bar.update(steps[0]);pin(6);
        for (const step of steps.slice(1)) bar.update(step);
        pinBar.scrollLeft=0;
        open(pinBar.querySelector('.studio-history-button'));
        history.older.click();
        history.list.querySelector('.studio-pair-steady').click();
        const stale=row('late');
        stale.click();
        expect(!history.pivot.hidden && history.together.hidden && panel.scrollWidth<=panel.clientWidth,
          'offer a reference switch only while visiting another pin');
        history.list.firstElementChild.click();
        expect(actions[1].id.stop===steps[3].token,'an explicit source visit can be outside the comparison');
        history.pivot.click();
        expect(rows()[0]===row('late') && document.activeElement===row('late') && rows().length===7 &&
          row('late').lastChild.textContent==='11→11' && row('count * 2').lastChild.textContent==='4→6',
          'keep both original loop stops and expanded peers, independent of source selection');
        expect(history.jumps.childElementCount===3 && history.name.textContent==='late' &&
          !history.previousChange.disabled && !history.nextChange.disabled,'rebuild change navigation for the late pin');
        shiftClick(row('gap'));shiftClick(stale);
        history.previousChange.click();
        expect(history.older.disabled && row('late').lastChild.textContent==='10→11','stop at first retained peer pair');
        history.nextChange.click();
        expect(history.newer.disabled && row('late').lastChild.textContent==='11→12','skip the unchanged pair');
        history.back.click();
        const last=pinBar.lastElementChild.querySelector('.studio-history-button');
        expect(document.activeElement===last && last.getBoundingClientRect().right<=pinBar.getBoundingClientRect().right+1,
          'return to the new reference even outside the initial horizontal viewport');
        open(last);history.older.click();
        shiftClick(row('count * 2'));
        expect(rows()[0]===row('count * 2') && history.jumps.childElementCount===4 &&
          row('count * 2').lastChild.textContent==='4→6','shift-click a peer to switch directly');
        row('count * 2').click();
        expect(history.pivot.hidden,'do not offer to switch to the same watch');
        history.back.click();
        history.list.querySelector('.studio-pair-steady').click();row('late').click();
        expect(actions.length===2,'comparison switches must not request source or debugger data');
        bar.update(other);
        history.pivot.click();
        expect(history.root.hidden && !rows().length && actions.length===2,'ignore a stale switch while waiting for a frame');
        bar.update({...other,thread:{id:9}});
        history.pivot.click();
        expect(!history.pin && history.root.hidden && actions.length===2,'clear the comparison when the thread changes');
      }});
  });

test('a large watch comparison folds only verified unchanged peers, preserving focus and the local choice',
  browser_required,async t=>{
    const h=await pausedCounter(t),prefix='v'.repeat(300);
    h.results.evaluate=({expression})=>{
      if (expression==='count * 2') return {result:'4'};
      if (expression==='gap' && h.line===21) return {result:'<unavailable>'};
      if (expression==='moving') return {result:prefix+(h.line<22?'a':'b')};
      if (expression==='s3' && h.line===23) return {result:'12'};
      return {result:'11'};
    };
    for (const name of ['s0','s1','s2','s3','moving','gap']) await h.act('watchAdd',name);
    const ready=h.state(),steps=[];
    for (let i=0;i<3;i++) {await h.step();steps.push(h.state());}
    await h.step({command:'continue'});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps,interrupted:h.state()},
      exercise:({initial,ready,steps,interrupted})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,history}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,320));};
        const toggle=()=>history.list.querySelector('.studio-pair-steady');
        const rows=()=>[...history.list.querySelectorAll('.studio-pair-watch')];
        const names=()=>rows().map(row=>row.firstChild.textContent).join();
        const key=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        const open=()=>{panel.querySelector('.studio-history-button').click();history.together.click();};
        panel.style.width='min(100%,300px)';
        for (const pin of panel.querySelectorAll('.studio-pin-watch')) pin.click();
        bar.update(steps[0]);bar.update(steps[1]);open();
        expect(names()==='count * 2,moving,gap' && rows().at(-1).disabled &&
          toggle().textContent==='Unchanged this step 4' && toggle().getAttribute('aria-expanded')==='false',
          'keep the stable anchor, clipped change and missing peer visible');
        toggle().click();
        const cached=rows()[3];
        expect(cached.firstChild.textContent==='s0' && rows().length===7,'expand on demand');
        toggle().click();cached.click();
        expect(!cached.isConnected && !history.review,'hidden rows cannot receive focus or drill into stale history');
        toggle().click();
        expect(cached===rows()[3],'reuse the same pair without rebuilding steady rows');
        cached.click();history.back.click();
        expect(document.activeElement===rows()[3] && rows().length===7,'restore an expanded peer on return');
        toggle().click();
        const stale=toggle();
        rows()[1].focus();key('ArrowLeft');
        expect(names()==='count * 2,gap' && document.activeElement===toggle() && toggle().textContent.endsWith('5'),
          'move focus to the group if the focused peer becomes steady');
        key('ArrowRight');stale.click();
        expect(names()==='count * 2,moving,gap' && document.activeElement===toggle(),'ignore obsolete toggles');
        toggle().click();bar.update(steps[2]);
        expect(names()==='count * 2,s3,s0,s1,s2,moving,gap' && toggle().getAttribute('aria-expanded')==='true',
          'preserve the manual choice on step, recomputing membership by stop');
        history.back.click();open();
        expect(names()==='count * 2,s3' && panel.scrollWidth<=panel.clientWidth,'new visit starts compact');
        const last=toggle();
        bar.update(interrupted);last.click();
        expect(!rows().length && !toggle() && actions.length===1,'no extra debug requests and no stale rows after resume');
      }});
  });

test('pinned watch overview retains complete-value changes within the stop limit at narrow widths',
  browser_required,async t=>{
    const h=await pausedCounter(t),prefix='X'.repeat(320);
    h.results.evaluate=({expression})=>({result:expression==='stable'?'9':prefix+Math.floor(h.line/4)});
    await h.act('watchAdd','stable');
    const ready=h.state(),steps=[];
    for (let i=0;i<14;i++) {await h.step();steps.push(h.state());}
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,steps},
      exercise:({initial,ready,steps})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        bar.update(ready);
        const {panel,history}=bar.inspector;
        panel.style.width='min(100%,300px)';
        for (const index of [0,1]) panel.querySelectorAll('.studio-pin-watch')[index].click();
        bar.update(steps[0]);
        panel.querySelectorAll('.studio-history-button')[1].click();
        history.together.click();
        if (history.track.offsetWidth) throw Error('one pair needs no navigation strip');
        for (const step of steps.slice(1)) bar.update(step);
        let jumps=[...history.jumps.children];
        const counts=jumps.map(jump=>jump.textContent).join();
        if (counts!=='1,0,0,0,1,0,0,0,1,0,0') throw Error('retained transitions '+counts);
        if (history.previousChange.offsetWidth || history.nextChange.offsetWidth)
          throw Error('a stable watch has no change shortcuts even when a peer changes');
        jumps[0].click();
        if (!history.list.innerText.includes('change in omitted text') || actions.length!==1)
          throw Error('use host changes for clipped text');
        history.back.click();
        panel.querySelector('.studio-history-button').click();
        history.together.click();
        jumps=[...history.jumps.children];
        const selected=()=>jumps.findIndex(node=>node.getAttribute('aria-pressed')==='true');
        if (selected()!==10 || !history.nextChange.disabled || !history.previousChange.offsetWidth)
          throw Error('start on the latest pair even after a plateau');
        history.previousChange.click();history.previousChange.click();
        if (selected()!==4 || !history.list.innerText.includes('change in omitted text'))
          throw Error('skip unchanged pairs in reverse order');
        const skip=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
          {key,shiftKey:true,bubbles:true,cancelable:true}));
        jumps[4].focus();skip('ArrowLeft');skip('ArrowLeft');
        if (document.activeElement!==jumps[0] || !history.previousChange.disabled)
          throw Error('stop at the oldest retained pair and preserve marker focus');
        skip('ArrowRight');history.nextChange.click();
        if (selected()!==8 || !history.nextChange.disabled || actions.length!==1)
          throw Error('forward skips stay local and never wrap around');
        if (panel.scrollWidth>panel.clientWidth || jumps.some(jump=>jump.offsetWidth<14))
          throw Error('fit all retained steps at 300px without horizontal overflow');
        history.stops.lastElementChild.click();
        if (actions.length!==2 || actions[1].op!=='watchSource' || actions[1].id.stop!==steps[11].token ||
            actions[1].token!==steps[13].token)
          throw Error('only an explicit source request may reveal the chosen change, without moving execution');
      }});
  });

test('quick watch accepts named fields and registers but never guesses shadowed or missing expressions',async t=>{
  const h=inspecting(t);
  h.results.variables=()=>({variables:[
    {name:'x',evaluateName:'x',value:'1'},{name:'x',evaluateName:'x',value:'2'},
    {name:'field',value:'11'},{name:'first',evaluateName:'items[0].id',value:'5'},
    {name:'r0',evaluateName:'$r0',value:'0x114'},{name:'lazy',evaluateName:'lazy',value:'<optimized out>'},
    {name:'call',evaluateName:'foo()',value:'0'},{name:'sub',evaluateName:'p->field',value:'9'},
    {name:'bank',evaluateName:'ptr->bank',value:'[2]',variablesReference:53},
    {name:'1',evaluateName:'ptr->bank[1]',value:'{...}',variablesReference:54},
    {name:'127',evaluateName:'ptr->bank[1].samples[127]',value:'991'}]});
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  assert.deepEqual(h.state().inspection.watchCandidates,[null,null,null,'items[0].id','$r0',null,null,'p->field',
    null,null,'ptr->bank[1].samples[127]']);
});

test('filter variables and watches locally, combine with changes and keep the query only on the same thread',
  browser_required,async t=>{
    const h=await pausedCounter(t);
    await h.step();const ready=h.state();
    await h.controls.handle({op:'watchVariable',threadId:4,token:ready.token,id:{frameId:21,ref:31,index:1,expression:'count'}});
    const watched=h.state();
    const start=h.states.length;
    h.results.evaluate=({expression})=>({result:expression==='count'?'4':'8'});
    await h.step();
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,ready,watched,steps:h.states.slice(start)},
      exercise:({initial,ready,watched,steps})=>{
        const actions=[],root=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(root,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);root.querySelector('[data-debug-panel=inspector]').click();bar.update(ready);
        const panel=root.querySelector('.studio-inspector'),search=panel.querySelector('input[type=search]');
        const filter=panel.querySelector('.studio-step-changes > button');
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
        const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
        const watch=()=>[...panel.querySelectorAll('.studio-watch-variable')].find(item=>item.checkVisibility());
        query('FALSE');expect(panel.innerText.includes('pending') && panel.innerText.includes('1 / 3'),'value');
        filter.click();expect(panel.innerText.includes('No matches'),'intersection');
        search.focus();search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(!panel.hidden && !search.value && document.activeElement===search && panel.innerText.includes('pending'),'clear');
        query('int');expect(panel.innerText.includes('1 / 3') && watch().title==='Watch count','type');
        query('COUNT');expect(panel.innerText.includes('2 / 3') && actions.length===1,'no requests');
        watch().click();
        const action=actions.at(-1);
        expect(action.op==='watchVariable' && action.id.expression==='count' && action.threadId===4,'frame bound watch');
        bar.update(watched);expect(watch().title==='Reveal watch count' && panel.innerText.includes('count = 3'),'watch state');
        filter.click();
        for (const step of steps) bar.update(step);
        expect(search.value==='COUNT' && filter.getAttribute('aria-pressed')==='true','retain during step');
        expect(panel.innerText.includes('count = 3 → 4') && !panel.innerText.includes('pending'),'updated values');
        expect(panel.scrollWidth<=panel.clientWidth,'narrow layout');
        panel.querySelector('.studio-value-tools .studio-inspector-input button').click();
        expect(search.value==='' && panel.innerText.includes('pending'),'clear both');
        query('xyz');bar.update({...steps.at(-1),thread:{id:6}});
        expect(!search.value && actions.length===2,'new thread');
        query('xyz');bar.update({...steps.at(-1),thread:{id:6},sessionId:'other'});
        expect(!search.value && actions.length===2,'new session');
      }});
  });

test('ordinary value matches navigate cached locals and watches without requesting another inspection',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:400},(_,i)=>({name:'sensor_'+i,type:i%2?'int':'bool',value:'ok',
        previous:i%3===0?'wait':undefined}));
      const show=(viewId,expressions)=>bar.update({...state,inspection:{frameId:5,viewId,previousLine:9,
        variables,scopes:[],path:[],watches:expressions.map(expression=>({expression,value:'int ok'}))}});
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();show(1,['sensor_x','sensor_y']);
      const {panel,search,rows,valueMatches,filter,matches,broaden}=bar.inspector;
      const {root}=valueMatches,[prev,reveal,next]=root.children;
      const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const arrow=options=>search.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,...options}));
      panel.style.width='min(100%,280px)';
      check(root.hidden,'unfiltered table needs no extra controls');
      query('sensor int');search.focus();
      let reads=0;
      for (const row of rows.slice(0,400)) {
        const text=row.text;
        Object.defineProperty(row,'text',{get(){reads++;return text;}});
      }
      const {seek,preview,scrubber}=valueMatches;
      const slide=ordinal=>{
        seek.dispatchEvent(new PointerEvent('pointerdown'));
        seek.value=ordinal;seek.dispatchEvent(new Event('input'));
      };
      const commit=()=>seek.dispatchEvent(new Event('change'));
      const top=panel.scrollTop;
      slide(193);
      check(!scrubber.hidden && !preview.hidden && preview.textContent.includes('sensor_385') &&
        !valueMatches.row && !reads && panel.scrollTop===top && panel.scrollWidth<=panel.clientWidth,'preview a filtered ordinal');
      seek.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      seek.value=194;commit();
      check(preview.hidden && seek.value==='0' && !valueMatches.row,'cancel a drag without jumping');
      slide(201);show(1,['sensor_y','sensor_x']);seek.value=201;commit();
      check(seek.value==='0' && !valueMatches.row,'ignore a release after watches reorder');
      show(1,['sensor_x','sensor_y']);
      arrow({isComposing:true});arrow({shiftKey:true});arrow({key:'Enter',isComposing:true});arrow({key:'Enter',ctrlKey:true});
      check(!valueMatches.row && !root.hidden,'ignore composition and modified arrows');
      check(reveal.title.includes('Reveal first matching value') && reveal.title.includes('sensor_1'),'first target');
      arrow({key:'Enter'});
      check(valueMatches.row===rows[1] && document.activeElement===search && matches.textContent.includes('1 / 202'),
        'first visible local and original input focus');
      arrow();
      check(valueMatches.row===rows[3] && reveal.title.includes('sensor_3'),'advance from the revealed result');
      slide(201);commit();
      check(valueMatches.row===rows[400] && document.activeElement===seek && seek.getAttribute('aria-valuetext').includes('sensor_x') &&
        !reads && panel.scrollTop>top,'release once to reach a watch without rescanning');
      next.click();
      check(seek.value==='202','arrows continue from the chosen match');
      slide(1);commit();
      prev.click();
      check(valueMatches.row===rows[401] && panel.scrollTop>0 && panel.scrollWidth<=panel.clientWidth,'wrap to the last watch');
      show(1,['sensor_y','sensor_x']);
      check(valueMatches.row===rows[400] && matches.textContent.includes('201 / 202'),'late watch results track the expression');
      panel.scrollTop=0;
      const picked=valueMatches.selection;
      reveal.click();
      check(panel.scrollTop>0 && picked===valueMatches.selection && reveal.title.includes('sensor_y') &&
        reveal.title.includes('201 / 202') && !reads,'locate the same watch without changing selection or reading the locals');
      panel.scrollTop=0;search.focus();arrow({key:'Enter'});
      check(document.activeElement===search && panel.scrollTop>0 && seek.value==='201','Enter reveals without advancing');
      slide(2);slide(201);commit();
      check(!valueMatches.seeking && preview.hidden && picked===valueMatches.selection,'release a seek back on the current hit');
      prev.click();
      check(valueMatches.row===rows[399] && !reads && actions.join()==='inspect','return to the last local without rescanning');
      panel.querySelector('[data-values=watches]').click();next.click();
      check(valueMatches.row===rows[400] && !reads && scrubber.hidden,'restrict navigation to the selected group');
      panel.querySelector('[data-values=all]').click();
      check(valueMatches.row===rows[399] && matches.textContent.includes('200 / 202') && !reads,
        'recover the original all-values result and its exact highlighted variable');
      show(1,['sensor_x','sensor_y']);
      panel.querySelector('[data-values=watches]').click();
      check(valueMatches.row===rows[401] && !reads,'track an earlier watch by expression after leaving the group');
      show(1,['sensor_x','sensor_z']);
      check(!valueMatches.row,'never transfer selection to a different watch');
      panel.querySelector('[data-values=variables]').click();filter.click();
      check(root.hidden && !panel.querySelector('.studio-current-value'),'changed values use their own navigator');
      reveal.click();arrow({key:'Enter'});
      check(!valueMatches.row,'hidden locate action is inactive');
      filter.click();next.click();query('sensor int missing');reads=0;broaden.click();
      check(valueMatches.row===rows[1] && !reads,'undo a narrower search without rescanning local values');
      next.click();
      check(valueMatches.row===rows[3],'continue at the next match');
      broaden.click();
      check(search.value.trim()==='sensor' && !valueMatches.row,'broaden without retaining a wrong ordinal');
      next.click();show(2,[]);
      check(!valueMatches.row && !panel.querySelector('.studio-current-value') && actions.join()==='inspect','new view invalidates selection');
    }}));

test('changes only follows a picked value and returns to the exact local or watch without scanning the query twice',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],bar=ZephyrStudioToolbar.mount(document.getElementById('commands'),(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:400},(_,i)=>({name:'sensor_'+i,type:i%2?'int':'bool',value:'ok',
        previous:i%4===3?'wait':undefined}));
      const show=(viewId,names)=>bar.update({...state,inspection:{frameId:5,viewId,previousLine:9,variables,scopes:[],path:[],
        watches:names.map(expression=>({expression,value:'int ok',previous:'wait'}))}});
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();show(1,['sensor_399','sensor_y']);
      const {panel,search,filter,rows,jump,valueMatches}=bar.inspector;
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      panel.style.width='min(100%,280px)';
      search.value='sensor int';search.dispatchEvent(new Event('input'));
      let reads=0;
      for (const row of rows.slice(0,variables.length)) {
        const text=row.text;
        Object.defineProperty(row,'text',{get(){reads++;return text;}});
      }
      valueMatches.visit(99);filter.focus();filter.click();
      check(!reads && jump.current===rows[199] && jump.current.index===49 && document.activeElement===filter,
        'activate the same change and retain focus');
      jump.next.click();filter.click();
      check(valueMatches.rank===101 && valueMatches.row===rows[203] && !reads,'continue from a later local');
      valueMatches.visit(199);filter.click();jump.next.click();
      check(jump.current===rows[400],'same name belongs to a different watch');
      show(1,['sensor_y','sensor_399']);filter.click();
      check(valueMatches.row===rows[401] && valueMatches.rank===201 && !reads,'follow expression after watches reorder');
      filter.click();jump.previous.click();filter.click();
      check(valueMatches.row===rows[400] && panel.scrollWidth<=panel.clientWidth,'start a round trip from a watch');
      valueMatches.visit(0);filter.click();filter.click();
      check(valueMatches.row===rows[1],'an unchanged match keeps its original place');
      valueMatches.visit(99);filter.click();show(2,['sensor_x']);filter.click();
      check(!valueMatches.row && !jump.current && actions.join()==='inspect','a new view cannot inherit the selected row');
    }}));

test('combined value filters narrow just the candidates and undo locally without retaining a previous view',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:400},(_,i)=>({name:'sensor_'+i,type:i%2?'int':'bool',value:'ok',
        previous:i%3===0?'wait':undefined}));
      const show=(viewId,value,rows=variables)=>bar.update({...state,inspection:{frameId:5,viewId,previousLine:9,
        variables:rows,scopes:[],path:[],watches:[{expression:'sensor_18',value}]}});
      bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();show(1,'pending');
      const {panel,search,filter,broaden,rows,jump}=bar.inspector;
      panel.style.width='min(100%,285px)';
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
      const group=kind=>panel.querySelector('[data-values="'+kind+'"]');
      const count=()=>panel.querySelectorAll('dd:not([hidden])').length;
      let reads=0;
      for (const row of rows.slice(0,variables.length)) {
        const text=row.text;
        Object.defineProperty(row,'text',{get(){reads++;return text;}});
      }
      query('sensor_18');
      check(count()===11 && reads===400,'initial scan');
      reads=0;query('Sensor_18   INT');
      check(count()===5 && reads<=22 && broaden.title.endsWith('INT'),'narrow only earlier candidates');
      group('variables').click();filter.click();
      check(count()===2 && jump.visible.length===2,'changes in the narrowed group');
      query('Sensor_18   INT missing');reads=0;
      check(!count() && broaden.textContent.includes('No matches') && panel.scrollWidth<=panel.clientWidth,
        'recover from no matches at narrow widths');
      broaden.click();
      check(!reads && count()===2 && search.value==='Sensor_18   INT ' && document.activeElement===search &&
        search.selectionStart===search.value.length && filter.getAttribute('aria-pressed')==='true' &&
        group('variables').getAttribute('aria-pressed')==='true','undo term without rereading or changing group');
      filter.click();
      check(!reads && count()===5 && jump.visible.every((row,i)=>row.index===i),'reuse earlier change indices');
      broaden.click();broaden.click();
      check(!reads && !broaden.isConnected && count()===11 && search.value.trim()==='Sensor_18','reuse broad result');
      query('sensor_18 pending');group('all').click();reads=0;show(1,'done');
      check(!reads && group('watches').textContent==='Watches 0','watch updates bypass the local cache');
      query('sensor_18');show(2,'done',[{name:'replacement',type:'int',value:'new'}]);
      check(!count() && !rows[18].nodes[0].isConnected,'new variable view drops cached hits');
      for (let i=0;i<30;i++) query('replacement '+i);
      check(bar.inspector.localFilters.recent.length<=8 && actions.join()==='inspect','bounded view, no new request');
    }}));

test('restoring long variable filters keeps independent scroll positions and cached changes within one view',
  browser_required,t=>exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',exercise:()=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,a)=>actions.push(a.op));
      const frame={id:5,name:'process',line:10,path:'src/main.c'};
      const state={active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
      const variables=Array.from({length:500},(_,i)=>({name:'sensor_'+i,type:i%2?'int':'bool',value:'ok',
        previous:i%3===0?'wait':undefined}));
      const show=viewId=>bar.update({...state,inspection:{frameId:5,viewId,previousLine:9,
        variables,scopes:[],path:[],watches:[]}});
      bar.trust(true);bar.update(state);bar.panelButtons.inspector.click();show(1);
      const {panel,search,filter,broaden,clear,restore,rows,jump,valueMatches}=bar.inspector;
      panel.style.width='min(100%,280px)';
      const check=(ok,why)=>{if (!ok) throw Error(why+' at '+panel.scrollTop);};
      const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
      const group=name=>panel.querySelector('[data-values="'+name+'"]').click();
      panel.scrollTop=1711;
      query('sensor');panel.scrollTop=903;
      group('variables');panel.scrollTop=673;
      filter.click();panel.scrollTop=491;
      query('sensor int');panel.scrollTop=150;
      let reads=0;
      for (const row of rows) {
        const changed=row.changed;
        Object.defineProperty(row,'changed',{get(){reads++;return changed;}});
      }
      jump.next.click();panel.scrollTop=150;
      clear.click();
      check(!restore.hidden && clear.hidden && !bar.inspector.onlyChanges && panel.scrollTop===1711,
        'clear temporarily reveals all values at their own reading position');
      restore.click();
      check(restore.hidden && panel.scrollTop===150 && jump.current===rows[3] && bar.inspector.onlyChanges &&
        bar.inspector.group==='variables' && search.value==='sensor int' && !reads && document.activeElement===search,
        'restore combined changes, group and terms without reindexing');
      broaden.click();
      check(panel.scrollTop===491 && jump.visible.every((row,i)=>row.index===i) && reads===0,
        'return to the filtered changes without scanning the rows');
      filter.click();
      check(panel.scrollTop===673 && reads===0,'return from changes to the same variable');
      valueMatches.root.firstChild.click();
      const offset=panel.scrollTop;
      search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      restore.click();
      check(search.value.trim()==='sensor' && panel.scrollTop===offset && valueMatches.row===rows[499] && !reads,
        'Escape can be undone at the same match');
      group('all');
      check(panel.scrollTop===903,'a different scope has its own place');
      for (let i=0;i<12;i++) query('sensor '+i);
      reads=0;clear.click();
      check(!reads && panel.scrollTop===1711 && document.activeElement===search && actions.join()==='inspect',
        'return to the unfiltered list even after many keystrokes');
      query('sensor int');
      check(restore.hidden,'another query supersedes the cleared filter');
      show(2);clear.click();
      check(panel.scrollTop===0 && !rows[0].nodes[0].isConnected,'a fresh inspection forgets earlier offsets');
      show(3);restore.click();
      check(restore.hidden && !search.value,'do not restore a cleared filter across inspection views');
    }}));

test('locate an added or existing watch without rebuilding siblings, re-evaluation or stealing focus',
  browser_required,async t=>{
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',
      exercise:()=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        const frame={id:5,name:'process',line:10,path:'/src/main.c'};
        const state={phase:'stopped',active:true,paused:true,sessionId:'A',token:'A:2',frame,frames:[frame],thread:{id:9}};
        const show=(watches,busy=false,viewId=17)=>bar.update({...state,inspection:{frameId:5,busy,viewId,
          variables:[],scopes:[],path:[],watches:watches.map(row=>({...row}))}});
        bar.trust(true);bar.update(state);host.querySelector('[data-debug-panel=inspector]').click();
        const rows=Array.from({length:320},(_,i)=>({expression:'entry'+i,value:String(i)}));
        show(rows);
        const {panel,watch,watchRows,watchForm,search,back}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,150));};
        const submit=text=>{watch.value=text;watch.focus();watchForm.requestSubmit();};
        const original=[...watchRows.children];
        const located=()=>watchRows.querySelector('.studio-located-watch');
        search.value='entry1';search.dispatchEvent(new Event('input'));
        submit(' entry319 ');
        expect(located()===original[319] && located().innerText.includes('Outside filter') && panel.scrollTop>0,'outside filter');
        expect(document.activeElement===back && back.textContent==='Back to input' && actions.length===1,'no second read');
        back.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(original[319].hidden && !located() && document.activeElement===watch && watch.selectionEnd===10 &&
          watch.selectionStart===0 && !panel.scrollTop && search.value==='entry1','restore filter and expression');
        submit(' status ');show(rows,true);
        const added=[...rows,{expression:'status',value:'3'}];
        show(added);
        expect(located()===watchRows.lastElementChild && located().innerText.includes('status = 3') &&
          actions.length===2 && actions.at(-1).id==='status' && original.every(row=>row.isConnected),'reveal reply');
        back.click();
        expect(!watch.value && document.activeElement===watch && !located(),'ready for another');
        const pin=original[120].querySelector('.studio-pin-watch');
        pin.focus();
        const removed=added.filter((_,i)=>i!==50);
        show(removed);
        expect(!original[50].isConnected && document.activeElement===pin && watchRows.children[119]===original[120],
          'keep unaffected controls and order');
        original[50].querySelector('button').click();
        expect(actions.length===2,'detached control');
        submit('bad');show(removed,true);
        const failed=[...removed,{expression:'bad',error:'unknown symbol'}];
        show(failed);
        expect(located().innerText.includes('unknown symbol'),'locate failed watch');
        back.click();
        expect(watch.value==='bad' && watch.selectionEnd===3,'correct failed expression');
        submit('slow');show(failed,true);search.focus();
        const resolved=[...failed,{expression:'slow',value:'ok'}];
        show(resolved);
        expect(document.activeElement===search && !located(),'do not interrupt search');
        submit('extra');show(resolved,true);
        panel.dispatchEvent(new WheelEvent('wheel',{deltaY:100}));
        const refreshed=[...resolved,{expression:'extra',value:'5'}];
        refreshed[119]={expression:'entry120',value:'121',previous:'120'};
        show(refreshed);
        expect(!located() && !pin.isConnected && watchRows.children[119].querySelector('strong')?.innerText==='121' &&
          original[121].isConnected,'scroll cancels reveal and only changed values are replaced');
        submit('other');show(refreshed,true);
        show([...refreshed,{expression:'other',value:'new view'}],false,18);
        expect(!located() && !original[121].isConnected,'do not reveal in another scope');
      }});
  });

test('combine value terms and local or watch groups without losing scroll or leaking caller filters',
  browser_required,async t=>{
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:await changedRows(t),
      exercise:({initial,pending,ready,next})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        const {panel,search,filter,values,watchForm,clear,jump}=bar.inspector;
        const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText.slice(0,200));};
        const group=kind=>panel.querySelector('[data-values="'+kind+'"]');
        const active=kind=>group(kind).getAttribute('aria-pressed')==='true';
        bar.update(pending);
        query('SAMPLE_40   int 62 61');
        expect(group('variables').textContent==='Variables 1' && panel.innerText.includes('61 → 62'),'combine name, type, old and new');
        query('count');filter.click();group('watches').click();
        expect(values.hidden && !watchForm.hidden && active('watches') && jump.visible.length===0,'pending values have no deltas');
        const table=values.querySelector('dl');
        bar.update(ready);
        expect(table.isConnected && jump.visible.length===2 && group('variables').textContent==='Variables 1' &&
          group('watches').textContent==='Watches 2' && panel.innerText.includes('2 changed'),'late watches');
        jump.next.click();
        expect(document.activeElement.classList.contains('studio-watch-row'),'step through watches only');
        group('variables').click();
        expect(!values.hidden && watchForm.hidden && jump.visible.length===1 && !jump.current,'step through locals only');
        query('count * 44');
        expect(panel.innerText.includes('No matches') && group('watches').textContent==='Watches 1','other group count');
        group('watches').click();
        expect(panel.innerText.includes('42 → 44'),'matching expression');
        bar.update(next);
        expect(active('watches') && search.value==='count * 44' && panel.innerText.includes('44 → 46'),'step with fresh values');
        search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        expect(active('all') && clear.hidden && !watchForm.hidden && !values.hidden && !search.value,'complete reset');
        group('variables').click();panel.scrollTop=800;
        const scroll=panel.scrollTop;
        group('watches').click();expect(panel.scrollTop===0,'watches start at top');
        group('variables').click();expect(scroll>0 && panel.scrollTop===scroll,'original position');
        expect(!table.isConnected && panel.scrollWidth<=panel.clientWidth && actions.length===1,'local filtering and step invalidation');
        query('count');
        const caller={...next,inspection:{...next.inspection,frameId:next.frames[1].id}};
        bar.update(caller);
        expect(!search.value && active('all'),'caller starts unfiltered');
        group('watches').click();query('something');
        bar.update({active:true,sessionId:next.sessionId,token:'running'});
        bar.update({...next,token:'fresh'});
        expect(!search.value && active('all'),'return to frame zero after running clears caller filters');
      }});
  });

async function pagedRing(t,type='zephyr-gdb',namedVariables=0) {
  const h=await pausedCounter(t);
  await h.act('watchRemove','count * 2');
  h.session.type=type;
  h.total=2048;
  h.tracker.onDidSendMessage({type:'response',command:'initialize',success:true,body:{supportsSetVariable:true}});
  h.results.variables=({variablesReference:ref,start=0,count=h.total})=>{
    if (ref===h.line+10) return {variables:[{name:'ring',type:'int [2048]',evaluateName:'ring',
      indexedVariables:h.total,namedVariables,variablesReference:h.line*100}]};
    return {variables:Array.from({length:count},(_,i)=>({name:String(start+i),type:'int',
      value:String(h.edited ?? h.line),evaluateName:'ring['+(start+i)+']'}))};
  };
  await h.step();h.root=h.state();
  await h.browse('expand',0);h.first=h.state();
  return h;
}

test('Studio reads only visited GDB array pages, follows the offset and invalidates cached rows on write',async t=>{
  const h=await pagedRing(t);
  const request=()=>h.calls('variables').at(-1);
  const read=start=>h.browse('arrayPage',start);
  assert.deepEqual(request(),{variablesReference:2100,start:0,count:100,filter:'indexed'});
  const stale=editRequest(h.first,0,'77');
  const state=h.states.length;
  for (const start of [-1,0,1,2048,2100,'100']) await read(start);
  assert.equal(h.states.length,state);
  await read(2000);
  assert.deepEqual(request(),{variablesReference:2100,start:2000,count:48,filter:'indexed'});
  assert.equal(h.state().inspection.watchCandidates.at(-1),'ring[2047]');
  const count=h.calls('variables').length;
  await read(0);await read(2000);
  assert.equal(h.calls('variables').length,count);
  await h.controls.handle(stale);
  assert.equal(h.calls('setVariable').length,0);
  const {token,inspection:{frameId,viewId}}=h.state();
  await h.controls.handle({op:'followPath',threadId:4,token,id:{frameId,viewId,enabled:true}});
  const next=await h.step();
  assert.deepEqual(request(),{variablesReference:2200,start:2000,count:48,filter:'indexed'});
  assert.equal(next.variables[0].previous,'21');
  await read(0);await read(2000);
  h.results.setVariable=({name,value})=>{assert.equal(name,'2047');h.edited=value;return {value};};
  await h.controls.handle(editRequest(h.state(),47,'77'));
  assert.equal(request().start,2000);
  assert.equal(h.state().inspection.writeResult.index,47);
  assert.equal(h.state().inspection.variables[47].value,'77');
  await read(0);
  assert.equal(request().start,0);
  assert.equal(h.state().inspection.variables[0].value,'77');
  await read(2000);
  await h.act('inspect',23);
  await h.controls.handle(frameReturn(h.state()));
  assert.equal(h.state().inspection.variables[0].name,'2000');
});

test('Studio keeps mixed and third-party variable collections intact',async t=>{
  for (const h of [await pagedRing(t,'other'),await pagedRing(t,'zephyr-gdb',1)]) {
    assert.deepEqual(h.calls('variables').at(-1),{variablesReference:2100});
    assert.equal(h.first.inspection.variables.length,2048);
    await h.browse('arrayPage',100);
    assert.equal(h.state(),h.first);
  }
});

test('array scrubber previews indices without requests and restores the filtered page',browser_required,async t=>{
  const h=await pagedRing(t);
  const {initial,root,first}=h;
  await h.browse('arrayPage',2000);const end=h.state();
  await h.browse('arrayPage',0);const returned=h.state();
  await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',input:{initial,root,first,end,returned},
    exercise:({initial,root,first,end,returned})=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
      const {panel,search}=bar.inspector;
      const check=(ok,label)=>{if (!ok) throw Error(label+' '+panel.innerText.slice(0,280));};
      bar.update(root);check(!bar.inspector.pages,'root scope');
      bar.update(first);
      const {pages}=bar.inspector;
      check(!pages.root.hidden && pages.previous.disabled && pages.label.textContent==='0–99 / 2048','first page');
      search.value='71';search.dispatchEvent(new Event('input'));
      const n=actions.length;
      pages.seek.focus();
      for (const index of [2,11,20]) {
        pages.seek.value=index;pages.seek.dispatchEvent(new Event('input'));
      }
      check(actions.length===n && pages.label.textContent==='2000–2047 / 2048','preview');
      pages.seek.dispatchEvent(new Event('change'));
      check(actions.length===n+1 && actions.at(-1).op==='arrayPage' && actions.at(-1).id.index===2000,'commit');
      bar.update(end);
      check(!search.value && pages.next.disabled && panel.querySelectorAll('dt').length===48,'partial page');
      check(panel.scrollWidth<=panel.clientWidth && document.activeElement===pages.seek,'layout and focus');
      pages.previous.click();check(actions.at(-1).id.index===1900,'previous');
      pages.seek.dispatchEvent(new PointerEvent('pointerdown'));
      const before=actions.length;
      bar.update(returned);
      pages.seek.value=2;pages.seek.dispatchEvent(new Event('change'));
      check(actions.length===before,'a stale drag cannot read a page in a different view');
      check(search.value==='71' && pages.previous.disabled && pages.seek.value==='0','return');
    }});
});

test('array index jump validates the exact row, restores filters and drops late responses',browser_required,async t=>{
  const h=await pagedRing(t);
  const {initial,first}=h;
  await h.browse('arrayPage',2000);const end=h.state();
  await h.browse('arrayPage',0);const start=h.state();
  await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
    body:'<header id="commands"></header>',input:{initial,first,end,start},
    exercise:({initial,first,end,start})=>{
      const actions=[],host=document.getElementById('commands');
      const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
      bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();bar.update(first);
      const {panel,search,restore,pages,tools}=bar.inspector;
      panel.style.width='290px';
      const check=(ok,label)=>{if (!ok) throw Error(label+' '+panel.innerText.slice(0,180));};
      const jump=value=>{
        pages.label.click();
        check(document.activeElement===pages.index && panel.scrollWidth<=panel.clientWidth,'open in place');
        pages.index.value=value;pages.index.dispatchEvent(new Event('input'));
        pages.go.click();
      };
      const chosen=()=>panel.querySelector('.studio-array-target dt');
      const count=actions.length;
      jump('2048');check(!chosen() && pages.go.disabled && pages.index.getAttribute('aria-invalid')==='true','bound');
      pages.index.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!panel.hidden && document.activeElement===pages.label,'escape');
      search.value='nomatch';search.dispatchEvent(new Event('input'));
      jump('71');
      check(chosen()?.innerText==='71' && !restore.hidden && actions.length===count,'local filtered jump');
      restore.click();check(!chosen() && search.value==='nomatch','recover filter');
      jump('2047');
      check(actions.length===count+1 && actions.at(-1).op==='arrayPage' && actions.at(-1).id.index===2000,'one page');
      bar.update({...first,inspection:{...first.inspection,busy:true}});
      bar.update(end);
      const term=chosen();
      check(term?.innerText==='2047' && term.getBoundingClientRect().top>=tools.getBoundingClientRect().bottom-1 &&
        term.getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom+1,'last exact index');
      jump('2000');check(chosen()?.innerText==='2000' && actions.length===count+1,'reuse page');
      jump('12');bar.update({...start,token:'other-stop'});
      check(!chosen() && panel.scrollWidth<=panel.clientWidth,'stale stop');
      pages.label.click();pages.index.value='100';
      bar.update(end);
      pages.go.click();
      check(actions.length===count+2,'a stale form cannot seek on another page');
    }});
});

async function twoArrayPages(t) {
  const h=await pagedRing(t);
  const {token,inspection:{frameId,path}}=h.first;
  await h.controls.handle({op:'watchVariable',threadId:4,token,
    id:{frameId,ref:path.at(-1).ref,index:71,expression:'ring[71]'}});
  await h.browse('arrayPage',2000);
  h.last=h.state();
  return h;
}

test('cross-page array watches point only to retained pages of this stop and expire on eviction',async t=>{
  const h=await twoArrayPages(t);
  assert.deepEqual(h.last.inspection.watchPages,[0]);
  const reads=h.calls('variables').length,evals=h.calls('evaluate').length;
  const jump=async index=>{
    const {token,inspection:{frameId,viewId}}=h.state();
    await h.controls.handle({op:'arrayPage',threadId:4,token,id:{frameId,viewId,index,cachedOnly:true}});
  };
  await jump(1300);
  assert.equal(h.state(),h.last,'a missing destination must not read target memory');
  await jump(0);
  assert.equal(h.state().inspection.watchCandidates[71],'ring[71]');
  await jump(2000);
  assert.equal(h.calls('variables').length,reads);
  assert.equal(h.calls('evaluate').length,evals);
  for (let index=100;index<=800;index+=100) await h.browse('arrayPage',index);
  const evicted=h.state();
  assert.equal(evicted.inspection.watchPages?.[0] ?? null,null);
  await jump(0);assert.equal(h.state(),evicted);
  await h.browse('arrayPage',0);
  assert.equal(h.state().inspection.watchCandidates[71],'ring[71]');
  await h.browse('arrayPage',2000);assert.deepEqual(h.state().inspection.watchPages,[0]);
  await h.step();
  await h.browse('expand',0);
  assert.equal(h.state().inspection.watchPages?.[0] ?? null,null);
});

test('a cached watch jumps to the other array page and Escape returns to the watched row and filter',
  browser_required,async t=>{
    const h=await twoArrayPages(t);
    await h.browse('arrayPage',0);const origin=h.state();
    await h.browse('arrayPage',2000);const back=h.state();
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial:h.initial,last:h.last,origin,back},
      exercise:({initial,last,origin,back})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();bar.update(last);
        const {panel,search}=bar.inspector;
        panel.style.width='290px';
        const check=(ok,label)=>{if (!ok) throw Error(label);};
        const link=()=>panel.querySelector('.studio-watch-link');
        panel.querySelector('[data-values=watches]').click();
        search.value='ring[71]';search.dispatchEvent(new Event('input'));
        const old=link();
        check(old?.textContent==='ring[71]' && old.title.includes('cached'),'cached link');
        old.click();
        check(actions.at(-1).op==='arrayPage' && actions.at(-1).id.index===0 && actions.at(-1).id.cachedOnly,'seek');
        bar.update(origin);
        const row=panel.querySelector('.studio-located-variable');
        check(row?.querySelector('dt').textContent==='71' && row.contains(document.activeElement),'focused row');
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
        check(actions.at(-1).id.index===2000 && actions.at(-1).id.cachedOnly,'return');
        bar.update(back);
        check(document.activeElement===link() && search.value==='ring[71]' && bar.inspector.values.hidden,
          'restore watch group, filter and focus');
        old.click();
        check(actions.length===3 && panel.scrollWidth<=panel.clientWidth,'stale links have no effect');
      }});
  });

async function packetTree(t,size=40) {
  const h=inspecting(t);
  const child=(name,ref)=>({name,value:'{…}',variablesReference:ref});
  h.results.variables=({variablesReference:ref})=>{
    const rows={
      14:[{name:'status',value:'0'},child('packet',30)],
      30:[{name:'count',value:String(size)},child('samples',40)],
      50:[{name:'temperature',value:'24',type:'int'}, {name:'humidity',value:'62',type:'int'}]
    };
    return {variables:ref===40 ? Array.from({length:size},(_,n)=>child('['+n+']',n===24 ? 50 : 100+n)) : rows[ref]};
  };
  h.event('stopped',{threadId:4});await turn();
  const initial=h.state();
  await h.act('inspect');const root=h.state();
  await h.browse('expand',1);const packet=h.state();
  await h.browse('expand',1);const samples=h.state();
  await h.browse('expand',24);const item=h.state();
  return {...h,initial,root,packet,samples,item};
}

async function followFixture(t) {
  const h=await pausedCounter(t);
  await h.act('watchRemove','count * 2');
  h.tree=()=>{
    const base=h.line*100;
    const sensor=n=>({name:'['+n+']',type:'sensor',evaluateName:'packet.samples['+n+']',
      value:'{…}',variablesReference:base+10+n,memoryReference:'0x400'+n});
    return {
      [h.line+10]:[{name:'packet',evaluateName:'packet',type:'frame',value:'{…}',variablesReference:base}],
      [base]:[{name:'samples',evaluateName:'packet.samples',type:'sensor[2]',value:'{…}',variablesReference:base+1}],
      [base+1]:h.line%2 ? [sensor(0),sensor(1)] : [sensor(1),sensor(0)],
      [base+11]:[{name:'temperature',type:'int',evaluateName:'packet.samples[1].temperature',value:String(h.line)},
        {name:'humidity',type:'int',value:'52'}]
    };
  };
  h.results.variables=({variablesReference:ref})=>({variables:h.tree()[ref]});
  h.follow=(enabled=true,changes={})=>{
    const {thread,token,inspection:{viewId,frameId}}=h.state();
    return h.controls.handle({op:'followPath',threadId:thread.id,token,id:{viewId,frameId,enabled},...changes});
  };
  await h.step();h.root=h.state();
  await h.browse('expand',0);h.packet=h.state();
  await h.browse('expand',0);h.samples=h.state();
  await h.browse('expand',1);h.sensor=h.state();
  return h;
}

test('following a nested local resolves fresh handles by identity, compares fields and reuses each parent',async t=>{
  const h=await followFixture(t);
  const count=h.calls('variables').length;
  await h.follow(true,{threadId:7});
  await h.follow(true,{id:{viewId:h.samples.inspection.viewId,frameId:h.line,enabled:true}});
  assert.ok(!h.state().inspection.following);
  await h.follow();
  assert.equal(h.state().inspection.following,true);
  const next=await h.step();
  assert.deepEqual(next.path.map(item=>item.ref),[32,2200,2201,2211]);
  assert.equal(next.path.at(-1).index,0);
  assert.equal(next.variables[0].previous,'21');
  assert.equal(next.variables[0].value,'22');
  assert.equal(next.variables[1].previous,undefined);
  assert.equal(h.calls('variables').length,count+4);
  assert.equal(h.calls('evaluate').length,1,'only the initial watch, no generated expression');
  const again=await h.step({command:'stepIn'});
  assert.equal(again.variables[0].previous,'22');
  await h.browse('parent',2);await h.browse('expand',1);
  assert.ok(!h.state().inspection.following);
  assert.equal(h.calls('variables').length,count+8);
  await h.follow();await h.follow(false);
  assert.equal((await h.step()).path.length,1);
  assert.equal(h.calls('variables').length,count+9);
});

test('relative members need a verified root and unique typed names, and never become watch expressions',async t=>{
  const h=await followFixture(t);
  const tree=h.tree;
  let rootKnown=true, member='samples', duplicate=false;
  h.tree=()=>{
    const rows=tree(), base=h.line*100;
    if (!rootKnown) delete rows[h.line+10][0].evaluateName;
    rows[base][0].name=member;
    for (const ref of [base,base+1]) for (const row of rows[ref]) delete row.evaluateName;
    if (duplicate) rows[base+1][1].name=rows[base+1][0].name;
    return rows;
  };
  const open=async()=>{
    await h.step();
    for (const i of [0,0,h.line%2 ? 1 : 0]) await h.browse('expand',i);
    await h.follow();
    return h.state().inspection;
  };
  assert.equal((await open()).following,true);
  const next=await h.step();
  assert.equal(next.following,true);
  assert.equal(next.variables[0].previous,'22');
  duplicate=true;
  assert.equal((await h.step()).followNotice,'missing');
  duplicate=false;
  member='get()';
  assert.equal((await open()).canFollow,false);
  member='samples';
  rootKnown=false;
  assert.equal((await open()).canFollow,false);
  assert.equal(h.calls('evaluate').length,1);
});

test('following stops on a missing, shadowed, lazy, moved or retyped child before reading the wrong item',async t=>{
  for (const replacement of [[],[{},{}],[{name:'[8]'}],[{type:'other'}],[{evaluateName:undefined}],
    [{memoryReference:'0x4012'}],[{presentationHint:{lazy:true}}],[{variablesReference:0}]]) {
    const h=await followFixture(t);
    await h.follow();
    const tree=h.tree;
    h.tree=()=>{
      const rows=tree(),sensor=rows[2201][0];
      rows[2201]=replacement.map(changes=>({...sensor,...changes}));
      return rows;
    };
    const next=await h.step();
    assert.equal(next.followNotice,'missing');
    assert.deepEqual(next.path.map(item=>item.name),['Locals']);
    assert.equal(next.variables[0].name,'packet');
    assert.equal(h.calls('variables').at(-1).variablesReference,2201);
    assert.ok(!next.following);
    assert.equal((await h.step()).followNotice,undefined);
  }
});

test('unverified or excessively deep paths remain manual, and a new step abandons an unfinished restore',async t=>{
  const h=await followFixture(t);
  await h.follow();
  const read=h.results.variables;
  let finish;
  h.results.variables=args=>args.variablesReference===2200 ? new Promise(resolve=>{finish=()=>resolve(read(args));}) : read(args);
  await h.step();
  assert.equal(h.state().inspection.busy,true);
  const newest=await h.step();
  assert.equal(newest.followNotice,'context');
  assert.equal(newest.path.length,1);
  const count=h.calls('variables').length;
  finish();await turn();
  assert.equal(h.calls('variables').length,count);
  assert.equal(h.state().inspection,newest);
  h.results.variables=({variablesReference:ref})=>({variables:[{name:'p',type:'struct link',
    value:'{…}',evaluateName:'list'+ref,variablesReference:ref+1}]});
  for (let n=0;n<4;n++) await h.browse('expand',0);
  assert.equal(h.state().inspection.canFollow,true);
  await h.browse('expand',0);await h.follow();
  assert.equal(h.state().inspection.canFollow,false);
  assert.ok(!h.state().inspection.following);
  h.results.variables=()=>({variables:[{name:'p',type:'link',value:'{…}',variablesReference:77}]});
  await h.step();await h.browse('expand',0);await h.follow();
  assert.equal(h.state().inspection.canFollow,false);
  assert.ok(!h.state().inspection.following);
});

test('following refuses unrelated stops, changed callers and values invalidated between reads',async t=>{
  for (const scenario of ['continue','caller','thread','write','abandon']) {
    const h=await followFixture(t);
    await h.follow();
    const count=h.calls('variables').length;
    if (scenario==='caller') {
      const frames=h.frames;
      h.frames=()=>{const rows=frames();rows[1].instructionPointerReference='0x4444';return rows;};
    }
    if (scenario==='thread') h.results.threads=()=>({threads:[{id:9,name:'other'}]});
    if (scenario==='write' || scenario==='abandon') {
      const read=h.results.variables;
      let done;
      h.results.variables=args=>args.variablesReference===2200 ? new Promise(resolve=>{done=()=>resolve(read(args));}) : read(args);
      await h.step();
      if (scenario==='write') h.tracker.onDidSendMessage({type:'response',command:'setExpression',success:true});
      else await h.act('inspectClose');
      done();await turn();
      if (scenario==='write') {
        assert.equal(h.state().inspection.followNotice,'write');
        assert.deepEqual(h.state().inspection.variables,[]);
      } else assert.equal(h.state().inspection,undefined);
      assert.equal(h.calls('variables').length,count+2);
      continue;
    }
    const view=await h.step({threadId:scenario==='thread' ? 9 : 4,command:scenario==='continue' ? 'continue' : 'next'});
    assert.equal(view.followNotice,'context');
    assert.equal(view.path.length,1);
    assert.equal(h.calls('variables').length,count+1);
  }
});

test('a followed path keeps its own filter and rebinds ancestor focus, with visible fallback after interruption',
  browser_required,async t=>{
    const h=await followFixture(t);
    const {initial,root,packet,samples,sensor}=h;
    await h.follow();const following=h.state(),start=h.states.length;
    await h.step();const updates=h.states.slice(start);
    await h.browse('parent',2);const parent=h.state();
    await h.browse('expand',0);await h.follow();
    await h.step({reason:'breakpoint'});
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial,root,packet,samples,sensor,following,updates,parent,lost:h.state()},
      exercise:({initial,root,packet,samples,sensor,following,updates,parent,lost})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        const {panel,search,trail,follow}=bar.inspector;
        const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
        const expand=index=>panel.querySelectorAll('dt')[index].querySelector('button');
        bar.update(root);query('packet');expand(0).click();bar.update(packet);expand(0).click();
        bar.update(samples);query('[1]');expand(1).click();bar.update(sensor);query('temp');
        follow.focus();follow.click();
        expect(actions.at(-1).op==='followPath' && actions.at(-1).id.enabled,'follow');
        bar.update(following);
        expect(follow.getAttribute('aria-pressed')==='true' && document.activeElement===follow,'keyboard');
        for (const state of updates) bar.update(state);
        expect(search.value==='temp' && panel.innerText.includes('21 → 22') && !panel.innerText.includes('humidity'),'verified path');
        expect(panel.scrollWidth<=panel.clientWidth && follow.textContent==='Stop following','narrow layout');
        follow.click();expect(!actions.at(-1).id.enabled,'stop');
        trail.querySelectorAll('button')[2].click();bar.update(parent);
        expect(search.value==='[1]' && document.activeElement===expand(0),'fresh index');
        bar.update(lost);
        expect(panel.innerText.includes('Stopped following') && !panel.innerText.includes('temperature'),'reason');
      }});
  });

test('a deep inspection jumps straight to an ancestor and reuses a large array without transient reads',async t=>{
  const h=await packetTree(t,900);
  assert.deepEqual(h.state().inspection.path.map(p=>p.name),['Locals','packet','samples','[24]']);
  const stale={op:'parent',token:h.state().token,threadId:4,id:{frameId:4,viewId:h.item.inspection.viewId,index:0}};
  const count=h.states.length;
  for (const id of [{...stale.id,index:-1},{...stale.id,index:3},{...stale.id,frameId:7}])
    await h.controls.handle({...stale,id});
  await h.controls.handle({...stale,threadId:7});
  assert.equal(h.states.length,count);
  await h.browse('parent',1);
  assert.equal(h.state().inspection.path.at(-1).name,'packet');
  await h.controls.handle(stale);
  await h.browse('expand',1);await h.browse('expand',24);
  assert.equal(h.states.length,count+3);
  assert.ok(h.states.slice(count).every(s=>!s.inspection.busy));
  assert.equal(h.state().inspection.variables[0].name,'temperature');
  assert.equal(h.calls('variables').length,4);
  await h.act('inspect',7);await h.controls.handle(stale);
  assert.equal(h.state().inspection.frameId,7);
  h.event('continued',{threadId:4});h.event('stopped',{threadId:4});await turn();
  const fresh=h.state();
  await h.controls.handle(stale);
  assert.equal(h.state(),fresh);
});

test('late array replies are discarded when inspection moves to another frame',async t=>{
  const h=inspecting(t);
  let resolve;
  h.results.variables=({variablesReference:ref})=>ref===77 ? new Promise(done=>{resolve=done;}) :
    {variables:[{name:'data',value:'{…}',variablesReference:77}]};
  h.event('stopped',{threadId:4});await turn();await h.act('inspect');
  const pending=h.browse('expand',0);
  await h.act('inspect',7);
  const current=h.state();
  resolve({variables:[{name:'stale'}]});await pending;
  assert.equal(h.state(),current);
  assert.equal(current.inspection.frameId,7);
  assert.equal(current.inspection.path.length,1);
});

test('inspector breadcrumbs restore each level’s filter, scroll and keyboard focus without filtering children',
  browser_required,async t=>{
    const h=await packetTree(t);
    const {initial,root,packet,samples,item}=h;
    await h.browse('parent',2);const returned=h.state();
    await h.browse('expand',24);const revisited=h.state();
    await h.browse('parent',0);const home=h.state();
    await exercise_webview(t,{scripts:['ui','studioToolbar'],styles:['programView','programEditor'],
      body:'<header id="commands"></header>',input:{initial,root,packet,samples,item,returned,revisited,home},
      exercise:({initial,root,packet,samples,item,returned,revisited,home})=>{
        const actions=[],host=document.getElementById('commands');
        const bar=ZephyrStudioToolbar.mount(host,(_,en)=>en,(_,action)=>actions.push(action));
        bar.trust(true);bar.update(initial);host.querySelector('[data-debug-panel=inspector]').click();
        const {panel,search,trail}=bar.inspector;
        const expect=(ok,why)=>{if (!ok) throw Error(why+' '+panel.innerText);};
        const query=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
        const expand=index=>panel.querySelectorAll('dt')[index].querySelector('button');
        const withChanges=state=>({...state,inspection:{...state.inspection,previousLine:4,
          variables:state.inspection.variables.map(row=>row.name==='packet'?{...row,previous:'0'}:row)}});
        bar.update(withChanges(root));query('packet');bar.inspector.filter.click();expand(1).click();
        expect(actions.at(-1).id.viewId===root.inspection.viewId && actions.at(-1).id.index===1,'bound to row');
        bar.update(packet);
        expect(!search.value && !bar.inspector.onlyChanges && panel.innerText.includes('samples'),'clear parent filters');
        expand(1).click();bar.update(samples);query('[');
        const group=kind=>panel.querySelector('[data-values="'+kind+'"]');
        group('variables').click();
        expand(24).scrollIntoView({block:'center'});const top=panel.scrollTop;
        expect(top>0,'scroll fixture');
        expand(24).click();bar.update(item);
        expect(!search.value && panel.scrollTop===0 && panel.innerText.includes('humidity') &&
          group('all').getAttribute('aria-pressed')==='true','clear in child');
        expect(trail.querySelector('[aria-current=location]').textContent==='[24]','current');
        query('temp');trail.querySelectorAll('button')[2].click();bar.update(returned);
        expect(search.value==='[' && Math.abs(panel.scrollTop-top)<2 && document.activeElement===expand(24) &&
          group('variables').getAttribute('aria-pressed')==='true','restore array');
        expand(24).click();bar.update(revisited);
        expect(search.value==='temp' && !panel.innerText.includes('humidity'),'restore member');
        expect(panel.scrollWidth<=panel.clientWidth,'narrow layout');
        trail.querySelector('button').click();
        expect(actions.at(-1).op==='parent' && actions.at(-1).id.index===0,'direct ancestor');
        bar.update(withChanges(home));
        expect(search.value==='packet' && bar.inspector.onlyChanges && trail.hidden && document.activeElement===expand(1),'root');
        bar.update(packet);query('child only');bar.update({...root,token:'next'});
        expect(!search.value.includes('child'),'drop nested query on a new stop');
      }});
  });
