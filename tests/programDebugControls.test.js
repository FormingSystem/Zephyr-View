'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: turn} = require('node:timers/promises');
const {ThreadDebug} = require('../extension/threadDebug');
const {ProgramDebugControls, launchBesideStudio} = require('../extension/programDebugControls');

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
  return {folder,controls,connect,calls,state,command,opened,states,errors,runtime,pauseFailures};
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
  await act('scope',60);assert.equal(h.state().inspection.variables[0].name,'r0');
  await act('scope',50);await act('watchAdd','counter');await act('setValue',{name:'counter',value:'7'});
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
