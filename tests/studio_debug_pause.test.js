'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {pathToFileURL}=require('node:url');
const {setImmediate:turn}=require('node:timers/promises');
const {ProgramDebugControls}=require('../extension/programDebugControls');
const {ThreadDebug}=require('../extension/threadDebug');
const {StudioDebugPause}=require('../extension/studio_debug_pause');
const {StudioObjectRuntime}=require('../extension/studio_object_runtime');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {function_flow}=require('../extension/source_control_flow');
const {DebugAdapter}=require('../extension/debug/adapter');

const file=name=>({fsPath:name,path:pathToFileURL(name).pathname,scheme:'file',toString:()=>pathToFileURL(name).href});
function fixture(t,app,customRequest,workspace={},config={}) {
  const messages=[],noEvent=()=>({dispose(){}}),folder={uri:file(app)};
  const debug={registerDebugAdapterTrackerFactory:noEvent,onDidStartDebugSession:noEvent,
    onDidTerminateDebugSession:noEvent,onDidChangeActiveDebugSession:noEvent};
  const runtime=new ThreadDebug(debug);
  const api={Uri:{file},workspace:{isTrusted:true,textDocuments:[],onDidChangeTextDocument:noEvent,
    fs:{stat:async()=>({mtime:123})},...workspace}};
  const image=path.join(app,'zephyr.elf');
  const session={id:'session',type:'zephyr-gdb',workspaceFolder:folder,
    configuration:{cwd:app,executable:image,...config},customRequest};
  const tracker=runtime.tracker(session);
  const view=new StudioDebugPause(api,runtime,folder,folder.uri,m=>messages.push(m),async()=>image);
  t.after(()=>{view.dispose();runtime.dispose();});
  const event=(event,body)=>tracker.onDidSendMessage({type:'event',event,body});
  return {messages,tracker,event,view,session,api,runtime,folder};
}

test('only the stopped thread and matching application image supply a pause line; resumed requests cannot repaint it',async t=>{
  const app=path.resolve('tests'),source=path.join(app,'main.c'),pending=[],calls=[];
  const row={line:13,source:{path:source}};
  const h=fixture(t,app,(command,args)=>{
    calls.push({command,args});return new Promise(resolve=>pending.push(resolve));
  });
  h.event('stopped',{threadId:4,allThreadsStopped:true});await turn();
  assert.deepEqual(calls,[{command:'stackTrace',args:{threadId:4,startFrame:0,levels:1}}]);
  h.event('continued',{threadId:4});pending.shift()({stackFrames:[row]});await turn();
  assert.equal(h.messages.at(-1).location,null);
  h.event('stopped',{threadId:3});await turn();
  pending.shift()({stackFrames:[row,{line:49,source:{path:source}}]});await turn();
  assert.equal(h.messages.at(-1).location.uri,file(source).toString());
  assert.equal(h.messages.at(-1).location.line,13);
  h.event('terminated',{});assert.equal(h.messages.at(-1).location,null);
});

async function followRealMember(h,waitLine,targets) {
  let state,opened,preview;
  const controls=new ProgramDebugControls({runtime:h.runtime,folder:h.folder,
    showFrame:(frame,folder,current)=>{if (current()) opened=frame;},
    send:message=>{
      if (message.memoryPreview) preview=message.memoryPreview;
      else state=message;
    },report:message=>assert.fail(message)});
  const act=(op,id)=>controls.handle({op,id,token:state.token,threadId:state.thread?.id});
  const ready=async()=>{
    for (let i=0;i<250;i++) {
      if (state.inspection && !state.inspection.busy) {
        assert.ifError(state.inspection.error);
        return state.inspection;
      }
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail('Inspector did not become ready: '+JSON.stringify(state));
  };
  try {
    controls.refresh();
    await act('inspect');
    const root=await ready(),pointer=root.variables.findIndex(row=>row.name==='local_target');
    assert.notEqual(pointer,-1);
    await act('memoryVariable',{frameId:root.frameId,viewId:root.viewId,index:pointer,request:1});
    assert.equal(BigInt(preview.address),BigInt(root.variables[pointer].memoryReference));
    assert.match(preview.hex,/^00000000[\da-f]{24}$/);
    const base=preview;
    const variable={frameId:root.frameId,viewId:root.viewId,index:pointer};
    await act('memoryVariable',{...variable,request:2,offset:16});
    assert.equal(BigInt(preview.address),BigInt(base.address)+16n);
    assert.equal(preview.hex.length,32);
    await act('memoryVariable',{...variable,request:3,offset:0});
    assert.equal(preview.cached,true);
    assert.equal(preview.hex,base.hex);
    await act('memoryVariable',{...variable,request:4,offset:0,refresh:true});
    assert.equal(preview.cached,undefined);
    assert.equal(preview.previousHex,base.hex);
    assert.equal(preview.hex,base.hex);
    assert.equal(state.inspection,root);
    for (const name of ['packet','fields','1']) {
      const {viewId,frameId,variables}=await ready();
      const index=variables.findIndex(row=>row.name===name);
      assert.notEqual(index,-1,JSON.stringify(variables));
      await act('expand',{viewId,frameId,index});
    }
    const {viewId,frameId,variables}=await ready();
    assert.equal(variables.find(row=>row.name==='value').value,'20');
    await act('followPath',{viewId,frameId,enabled:true});
    assert.equal(state.inspection.following,true,JSON.stringify(state.inspection.path));
    const expression='packet.fields[1].value';
    const peer='packet.fields[0].value';
    await act('watchAdd',expression);
    await act('watchAdd',peer);
    assert.deepEqual(state.inspection.watches,[{expression,value:'20'},{expression:peer,value:'10'}]);
    const from=state.token,lineBefore=state.frame.line;
    await act('next');
    await waitLine(targets[0]);
    const next=await ready();
    assert.equal(next.following,true,JSON.stringify(next));
    assert.notEqual(next.frameId,frameId);
    assert.deepEqual(next.path.map(item=>item.name),['Locals','packet','fields','1']);
    const field=next.variables.find(row=>row.name==='value');
    assert.deepEqual([field.previous,field.value],['20','21']);
    assert.deepEqual(next.watches,[{expression,previous:'20',value:'21'},{expression:peer,value:'10'}]);
    assert.equal(next.watchStep.from,from);
    const beforePeerChange=state.token;
    await act('next');
    await waitLine(targets[1]);
    const unchanged=await ready();
    assert.deepEqual(unchanged.watches,[{expression,value:'21'},{expression:peer,previous:'10',value:'11'}]);
    await act('next');
    await waitLine(targets[2]);
    const latest=await ready();
    assert.deepEqual(latest.watches,[{expression,previous:'21',value:'22'},{expression:peer,value:'11'}]);
    assert.equal(latest.watchStep.count,4);
    await act('watchSource',{expression:peer,stop:beforePeerChange,viewId:latest.viewId,frameId:latest.frameId});
    assert.equal(opened.line,targets[0]);
    await act('watchSource',{expression:peer,stop:latest.watchStep.from,viewId:latest.viewId,frameId:latest.frameId});
    assert.equal(opened.line,targets[1]);
    assert.equal(state.frame.line,targets[2]);
    await act('watchSource',{expression,stop:from,viewId:latest.viewId,frameId:latest.frameId});
    assert.equal(opened.line,lineBefore);
    assert.equal(state.frame.line,targets[2]);
    // Mutate the selected child only after the step comparisons. A rejected
    // expression must leave this view usable for the corrected write.
    const edit={frameId:latest.frameId,viewId:latest.viewId,ref:latest.path.at(-1).ref,
      index:latest.variables.findIndex(row=>row.name==='value'),name:'value'};
    await act('setValue',{...edit,value:'22'});
    assert.equal(state.inspection.watchStep.count,4);
    await act('setValue',{...edit,value:'unknown_probe_symbol'});
    assert.ok(state.inspection.error);
    assert.equal(state.inspection.viewId,latest.viewId);
    await act('setValue',{...edit,value:'31'});
    const written=await ready();
    assert.deepEqual(written.writeResult,{from:edit.viewId,index:edit.index});
    assert.equal(written.variables[edit.index].value,'31');
    assert.deepEqual(written.watches,[{expression,value:'31'},{expression:peer,value:'11'}]);
    assert.notEqual(written.viewId,edit.viewId);
    await act('setValue',{...edit,value:'99'});
    assert.equal(state.inspection.variables[edit.index].value,'31');
    const caller=state.frames.find(frame=>frame.name==='main');
    assert.ok(caller);
    await act('inspect',caller.id);
    const parent=await ready();
    assert.equal(parent.frameId,caller.id);
    assert.equal(parent.variables.find(row=>row.name==='seed').value,'35');
    assert.equal(parent.watches[0].previous,undefined);
    assert.ok(parent.watches[0].error);
    await act('frame',caller.id);
    assert.equal(opened.id,caller.id);
    assert.equal(opened.line,caller.line);
    await act('frame');
    assert.equal(opened.id,state.frame.id);
    assert.equal(state.inspection,parent);
    assert.equal(state.frame.name,'transform');
    // Hold one real evaluate reply after GDB has answered. Both frames
    // have confirmed locals, so navigation need not wait or reread them.
    const request=h.session.customRequest,reads=[];
    let release,waiting=false;
    const gate=new Promise(resolve=>{release=resolve;});
    h.session.customRequest=async(op,args)=>{
      if (op==='scopes' || op==='variables') reads.push(op);
      const reply=await request(op,args);
      if (op==='evaluate' && args.frameId===written.frameId && args.expression===peer) {
        waiting=true;await gate;
      }
      return reply;
    };
    const back=()=>act('inspectBack',{viewId:state.inspection.viewId,backViewId:state.inspection.back.viewId});
    const blocked=back();
    try {
      assert.equal(state.inspection.frameId,written.frameId);
      assert.equal(state.inspection.busy,true);
      assert.equal(state.inspection.watchProgress,0);
      assert.equal(state.inspection.variables[edit.index].value,'31');
      for (let i=0;!waiting && i<150;i++) await new Promise(resolve=>setTimeout(resolve,20));
      assert.equal(waiting,true,'GDB returned a watch value held for frame navigation');
      await back();
      assert.equal(state.inspection.frameId,caller.id);
      assert.equal(state.inspection.restoredViewId,parent.viewId);
      assert.deepEqual(reads,[]);
    } finally {
      release();await blocked;
      h.session.customRequest=request;
    }
    assert.equal(state.inspection.frameId,caller.id);
    assert.ok(state.inspection.watches[0].error);
    // After the nested write, open transform's default locals once. Ordinary
    // frame arrows should then only evaluate watches, even across a miss in main.
    await act('inspect',written.frameId);
    assert.equal((await ready()).path.length,1);
    h.session.customRequest=(op,args)=>{
      if (op==='scopes' || op==='variables') reads.push(op);
      return request(op,args);
    };
    try {
      await act('inspect',caller.id);
      assert.equal((await ready()).variables.find(row=>row.name==='seed').value,'35');
      assert.ok(state.inspection.watches[0].error);
      await act('inspect',written.frameId);
      assert.equal((await ready()).watches[0].value,'31');
      assert.equal(state.inspection.restoredViewId,undefined);
      assert.deepEqual(reads,[]);
    } finally {h.session.customRequest=request;}
    await act('inspectClose');
    assert.equal(state.inspection,undefined);
  } finally {controls.dispose();}
}

const {ZEPHYR_TEST_GCC:gcc,ZEPHYR_TEST_GDB:gdbPath,ZEPHYR_TEST_QEMU:serverpath}=process.env;
test('ARM GDB and QEMU expose the top line, follow a local array member across a step and clear on resume',
  {skip:!gcc || !gdbPath || !serverpath?'Set ZEPHYR_TEST_GCC, ZEPHYR_TEST_GDB and ZEPHYR_TEST_QEMU':false},async t=>{
    const cache=path.resolve(__dirname,'../.cache');
    await fs.mkdir(cache,{recursive:true});
    const app=await fs.mkdtemp(path.join(cache,'pause-target-'));
    t.after(()=>fs.rm(app,{recursive:true,force:true,maxRetries:3}));
    const fixtureFile=path.resolve(__dirname,'native/fixtures/gdb_probe.c'),source=path.join(app,'main.c'),elf=path.join(app,'zephyr.elf');
    const input=await fs.readFile(fixtureFile,'utf8');
    await fs.writeFile(source,input.replace('volatile uint32_t gate;','volatile uint32_t gate;\nstatic volatile uint32_t *watch_target;')
      .replace('    gate = 0;','    gate = 0;\n    watch_target = &observed;')
      .replace('    transform(35);','    volatile uint32_t seed = 35;\n    transform(seed);')
      .replace('    observed = result;',[
        '    volatile uint32_t *local_target = watch_target;',
        '    struct sample { int value; };',
        '    volatile struct { struct sample fields[2]; } packet = {{{10}, {20}}};',
        '    packet.fields[1].value = 21;',
        '    packet.fields[0].value = 11;',
        '    packet.fields[1].value = 22;',
        '    observed = result;'
      ].join('\n'))
      .replace('    wait_for_gate();','    watch_target = &gate;\n    wait_for_gate();'));
    const lines=(await fs.readFile(source,'utf8')).split(/\r?\n/);
    const line=statement=>{const n=lines.findIndex(l=>l.trim()===statement)+1;assert.ok(n);return n;};
    await require('node:util').promisify(require('node:child_process').execFile)(gcc,[
      '-mcpu=cortex-m4','-mthumb','-g3','-O0','-ffreestanding','-nostdlib','-T',fixtureFile.replace(/\.c$/,'.ld'),source,'-o',elf
    ],{cwd:app,windowsHide:true,env:{...process.env,TMP:app,TEMP:app,TMPDIR:app}});
    let seq=0;
    const responses=new Map();
    const request=async(command,args={})=>{
      const msg={type:'request',seq:++seq,command,arguments:args};h.tracker.onWillReceiveMessage(msg);
      await adapter.receive(msg);
      const response=responses.get(msg.seq);assert.ok(response?.success,response?.message || command);
      return response.body;
    };
    const h=fixture(t,app,request,{fs:{stat:uri=>fs.stat(uri.fsPath)}});
    const inspected=[];
    const runtime=new StudioObjectRuntime(h.api,msg=>inspected.push(msg));
    h.view.onFrame=frame=>runtime.stopped(frame);
    const globalSelection={revision:1,item:{key:'p',name:'watch_target',isPointer:true},definition:{uri:file(source)}};
    runtime.select(globalSelection);
    const waitTarget=async symbol=>{
      for (let i=0;i<200;i++) {
        const msg=inspected.at(-1);
        if (msg?.state==='resolved' && msg.symbol===symbol) {
          assert.match(msg.address,/^0x[0-9a-f]+$/);assert.notEqual(msg.address,msg.targetAddress);return msg;
        }
        await new Promise(done=>setTimeout(done,20));
      }
      assert.fail('Expected pointer to '+symbol+'; got '+JSON.stringify(inspected.slice(-3)));
    };
    const adapter=new DebugAdapter(msg=>{
      h.tracker.onDidSendMessage(msg);if (msg.type==='response') responses.set(msg.request_seq,msg);
    });
    const waitLine=async expected=>{
      for (let i=0;i<300;i++) {
        const at=h.messages.at(-1)?.location;
        if (at?.line===expected && at.uri===file(source).toString()) return;
        await new Promise(done=>setTimeout(done,25));
      }
      assert.fail('Expected top frame at '+source+' L'+expected+'; received '+JSON.stringify(h.messages));
    };
    try {
      await request('initialize',{linesStartAt1:true,columnsStartAt1:true,pathFormat:'path'});
      await request('launch',{request:'launch',cwd:app,executable:elf,gdbPath,serverpath,servertype:'qemu',
        machine:'mps2-an386',cpu:'cortex-m4',runToEntryPoint:'main'});
      await request('configurationDone');await waitLine(line('observed = 0;'));
      const target=line('packet.fields[1].value = 21;');
      const second=line('while (gate == 0) {');
      const points=await request('setBreakpoints',{source:{path:source},breakpoints:[{line:target},{line:second}]});
      assert.equal(points.breakpoints[0].verified,true);
      await request('continue',{threadId:1});await waitLine(target);
      const first=await waitTarget('observed');
      await followRealMember(h,waitLine,['packet.fields[0].value = 11;', 'packet.fields[1].value = 22;',
        'observed = result;'].map(line));
      runtime.select({...globalSelection,owner:{row:{name:'transform'}},item:{owner:1,key:'local',name:'local_target',
        isPointer:true,scope:{startLine:line('volatile uint32_t *local_target = watch_target;'),endLine:line('return result;')}}});
      const local=await waitTarget('observed');assert.equal(local.key,'local');
      assert.equal(local.targetAddress,first.targetAddress);assert.notEqual(local.address,first.address);
      runtime.select(globalSelection);
      await request('continue',{threadId:1});await waitLine(second);
      const rebound=await waitTarget('gate');
      assert.equal(rebound.address,first.address);assert.notEqual(rebound.targetAddress,first.targetAddress);
      await request('setBreakpoints',{source:{path:source},breakpoints:[]});
      await request('continue',{threadId:1});assert.equal(h.messages.at(-1).location,null);
      assert.equal(inspected.at(-1).state,'idle');
      await request('terminate');assert.equal(h.messages.at(-1).location,null);
    } finally {await adapter.close();}
  });

test('an unresolved image, foreign debugger, different ELF or application, missing source, and stale text stay unmarked',async t=>{
  const app=path.resolve('tests'),source=path.join(app,'main.c');
  let frame={line:5,source:{path:source}},dirty=false,newer=false;
  const h=fixture(t,app,async()=>({stackFrames:[frame]}),{
    fs:{stat:async uri=>({mtime:newer && uri.fsPath===source?200:100})}
  });
  async function stopped() {
    h.api.workspace.textDocuments=dirty?[{uri:file(source),isDirty:true}]:[];
    h.event('stopped',{threadId:2});await turn();assert.equal(h.messages.at(-1)?.location,null);
  }
  h.session.type='cppdbg';h.view.refresh(true);await stopped();
  h.session.type='zephyr-gdb';h.session.configuration.cwd=path.join(app,'other');await stopped();
  h.session.configuration.cwd=app;h.session.configuration.executable=path.join(app,'other','zephyr.elf');await stopped();
  h.session.configuration.executable=path.join(app,'zephyr.elf');const selected=h.view.selectedImage;
  h.view.selectedImage=async()=>undefined;await stopped();h.view.selectedImage=selected;
  dirty=true;await stopped();dirty=false;newer=true;await stopped();newer=false;
  for (const source of [{path:'main.c'},{path:path.join(app,'main.c'),sourceReference:12},{}]) {
    frame={line:5,source};await stopped();
  }
});

test('flowchart marks just the exact executable source row, independent of selection and static build coloring',browser_required,async t=>{
  const text=['int main(void) {','  step_a();','  step_b(); step_c();','  return 0;','}'].join('\n');
  const parsed=inspect_buffer('main.c',text).graph,chart=function_flow(text,parsed.symbols.find(fn=>fn.name==='main'));
  const uri={scheme:'file',path:'/app/main.c',with(parts){return {...this,...parts};},toString(){return 'file://'+this.path;}};
  const project=require('../extension/studio_project_flow').build_project_flow([{path:'main.c',uri,graph:parsed}]);
  const {locations,...model}=project;
  await exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_layout','project_panorama','project_function_graph','project_flow'],
    styles:['project_flow','project_panorama','project_diagram','project_debug_pause'],input:{graph:chart,model},exercise:({graph,model})=>{
      const flow=ZephyrProjectFlow.mount({t:(_,en)=>en,send:()=>{}}),uri='file:///app/main.c';
      document.body.append(flow.root);flow.update({...model,status:'ready',revision:1});flow.set_mode('flow');
      const fn=model.functions[0];
      flow.control.control(graph,fn);
      const check=(condition,message)=>{if(!condition) throw Error(message);};
      const marked=()=>flow.control.scene.querySelector('.debug-paused-step');
      flow.set_pause({uri,line:2});
      check(marked()?.innerText.includes('step_a') && marked().ariaDescription==='Debugger paused · L2','exact current row');
      flow.control.select(graph.nodes.find(n=>n.control==='return').id,false,false);
      check(marked()?.innerText.includes('step_a'),'selecting another row must preserve the frame');
      flow.set_pause({uri:'file:///different/main.c',line:2});check(!marked(),'different file with same basename');
      flow.set_pause({uri,line:3});check(!marked(),'separate statements on the same debugger line are ambiguous');
      const inactive={...graph,nodes:graph.nodes.map(n=>n.line===2?{...n,compileState:'inactive'}:n)};
      flow.control.control(inactive,fn);
      flow.set_pause({uri,line:2});check(!marked(),'a statically excluded node cannot be marked');
      const panorama=document.createElement('section');document.body.append(panorama);flow.present_path(panorama);
      flow.control.control(graph,fn);
      flow.set_pause({uri,line:2});check(marked(),'mark must survive replacing the plot');
      check(panorama.querySelector('.debug-paused-step')===marked(),'application panorama receives the same stop');
      flow.set_pause(null);check(!marked() && !flow.root.querySelector('.pan-pause-label'),'continue clears marker and caption');
    }});
});
