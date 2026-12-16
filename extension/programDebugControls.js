'use strict';

// Control only the adapter associated with the design's workspace and suspension token.
const {isDebugMotion}=require('./threadDebug');
const stack_page_size = 32;
const retainedFrames = 8 * stack_page_size;
const {StudioDebugInspector,frameReady}=require('./studio_debug_inspector');

// Keep only the preceding thread's stack pages, never its inspection or an
// old lookup object whose in-flight replies could become current again.
function swapStoppedStack(record,lookup,next) {
  const {thread,frames,hasMore,stackError}=lookup.data;
  if (!record.all || record.resumed.size || lookup.record!==record || lookup.valueVersion!==record.valueVersion ||
      lookup.loading || stackError || !frames?.length || frames.length>retainedFrames || !record.isStopped(thread.id)) return;
  const ids=new Set();
  for (const {id} of frames) {
    if (!Number.isSafeInteger(id) || ids.has(id)) return;
    ids.add(id);
  }
  const saved=lookup.previousStack;
  next.previousStack={threadId:thread.id,frames,hasMore,stackTotal:lookup.data.stackTotal};
  // Some adapters recycle frame handles across threads even at one stop.
  // Ask the adapter again before allowing a handle to address a scope.
  if (saved?.threadId!==next.data.thread.id || saved.frames.some(frame=>ids.has(frame.id))) return;
  Object.assign(next.data,{frames:saved.frames,frame:saved.frames[0],hasMore:saved.hasMore,stackTotal:saved.stackTotal});
  return true;
}

// Frame handles and the executing instruction change on every step. Compare
// frame zero only when its source and every caller's return site are known.
function stepContext(record,{thread,frames,hasMore},frame) {
  if (hasMore || frames[0]!==frame || record.pauseEvent?.threadId!==thread.id ||
      !frame.path || !frame.name || frame.name==='??' || frame.sourceReference || !(frame.line>0)) return;
  const callers=[];
  for (const caller of frames.slice(1)) {
    if (!caller.instructionPointerReference && !(caller.path && caller.line>0 && !caller.sourceReference)) return;
    callers.push([caller.name,caller.path,caller.line,caller.instructionPointerReference]);
  }
  return {key:JSON.stringify([thread.id,thread.name,frame.path,frame.name,callers]),
    token:record.token,from:record.stepFrom,line:frame.line};
}

/** Give the debugger a source editor group while keeping the Studio controls visible. */
async function launchBesideStudio(api, panel, launch) {
  const groups = api.window.tabGroups;
  if (groups?.activeTabGroup && panel.viewColumn === groups.activeTabGroup.viewColumn) {
    const command = groups.all.length === 1 ? 'workbench.action.newGroupRight' : 'workbench.action.focusNextGroup';
    await api.commands.executeCommand(command);
  }
  return launch();
}

class ProgramDebugControls {
  constructor({runtime,folder,launch,profiles,target,showFrame,report,send,isVisible=() => true}) {
    Object.assign(this,{runtime,folder,launch,profiles,target,showFrame,report,send,isVisible});
    this.subscription = runtime.onDidChange(() => this.refresh());
    this.inspector=new StudioDebugInspector((updates,done)=>this.watchProgress(updates,done));
    this.launchSubscription=target?.launchChanged?.event(()=>this.refresh());
  }

  current(token) {
    const record = this.runtime.current(this.folder);
    if (record && record.token === token) return record;
  }

  state() {
    const snapshot = this.runtime.snapshot(this.folder);
    const selected = snapshot.sessions.find(s => s.id === snapshot.sessionId);
    const starting=!selected && this.target?.pending_launch?.(this.folder);
    const finishing=!selected && !starting && this.target?.host_session_active?.(this.folder);
    return {type:'debugState',active:Boolean(selected),paused:snapshot.phase==='stopped',
      phase:starting ? 'starting' : snapshot.phase,reason:snapshot.reason,sessionId:snapshot.sessionId,
      stopping:Boolean(this.runtime.current(this.folder)?.stopping || starting?.cancelled || finishing),
      launchId:starting?.id,capabilities:this.runtime.current(this.folder)?.capabilities,
      profiles:!selected && this.folder ? this.profiles?.(this.folder) : undefined,
      sessions:snapshot.sessions,token:snapshot.token,name:selected?.name || ''};
  }

  refresh() {
    if (this.closed || !this.isVisible()) return;
    const state = this.state();
    if (!state.active) this.inspecting=false;
    if (state.token !== this.location?.token) {
      this.location = undefined;
      this.inspector.release(this.inspecting && state.sessionId===this.inspector.session?.id);
    }
    this.send({...state,...this.location?.data});
    const record = this.current(state.token);
    if (!state.paused || !record || record.stopping || this.location) return;
    const lookup = this.location = {token:state.token,data:{}};
    this.read_threads(record,lookup).catch(error => this.failed(lookup,error));
  }

  failed(lookup,error) {
    if (this.closed || this.location!==lookup) return;
    lookup.data.stackError=String(error.message || error);
    this.send({...this.state(),...lookup.data});
    this.report(lookup.data.stackError);
  }

  async read_threads(record,lookup) {
    const {threads=[]} = await record.session.customRequest('threads',{});
    if (this.closed || this.location!==lookup || this.current(lookup.token)!==record) return;
    const selected = this.runtime.debug.activeStackItem;
    const stopped = threads.filter(t => Number.isSafeInteger(t.id) && record.isStopped(t.id));
    const thread = stopped.find(t => selected?.session?.id===record.session.id && t.id===selected.threadId)
      || stopped.find(t => record.stopped.has(t.id)) || stopped[0];
    lookup.data.threads=stopped.map(({id,name})=>({id,name}));
    if (thread) return this.select_thread(record,lookup,thread.id);
    this.send({...this.state(),...lookup.data,frames:[]});
  }

  select_thread(record,lookup,id) {
    const {threads}=lookup.data;
    const thread=threads?.find(item=>item.id===id);
    if (!thread || !record.isStopped(id)) return;
    if (lookup.data.thread===thread && !lookup.data.stackError) return;
    record.lastThreadId=id;
    const selected=this.location={token:lookup.token,record,valueVersion:record.valueVersion,data:{threads,thread}};
    if (swapStoppedStack(record,lookup,selected)) {
      if (this.inspecting) return this.inspect_frame(record,selected,selected.data.frame.id);
      this.send({...this.state(),...selected.data,restoredStack:true});
      return;
    }
    return this.read_stack(record,selected).catch(error=>this.failed(selected,error));
  }

  async read_stack(record,lookup,depth) {
    if (lookup.loading) return;
    const data=lookup.data, previous=data.frames || [];
    if (depth!==undefined && (!Number.isSafeInteger(depth) || depth<previous.length ||
      (data.stackTotal!==undefined && depth>=data.stackTotal))) return;
    // Keep a contiguous stack so array offsets remain absolute depths even
    // for adapters that cap a request. Never loop while the user is typing.
    const pages=depth===undefined ? 1 : Math.min(4,1+Math.floor((depth-previous.length)/stack_page_size));
    lookup.loading=true;
    delete data.stackError;
    this.send({...this.state(),...data,loadingStack:true});
    try {
      const response=await record.session.customRequest('stackTrace',{
        threadId:data.thread.id,startFrame:previous.length,levels:pages*stack_page_size});
      if (this.closed || this.location!==lookup || this.current(lookup.token)!==record) return;
      const seen=new Set(previous.map(frame=>frame.id));
      const page=(response?.stackFrames || []).filter(frame=>!seen.has(frame.id)).map(frame=>({
        id:frame.id,name:frame.name,path:frame.source?.path,sourceName:frame.source?.name,
        sourceReference:frame.source?.sourceReference || 0,line:frame.line,instructionPointerReference:frame.instructionPointerReference
      }));
      data.frames=previous.concat(page);
      data.frame=data.frames[0];
      if (Number.isSafeInteger(response?.totalFrames) && response.totalFrames>=data.frames.length)
        data.stackTotal=response.totalFrames;
      data.hasMore=page.length>0 && (data.stackTotal!==undefined
        ? data.frames.length<data.stackTotal : page.length>=stack_page_size && page.length<=pages*stack_page_size);
      // The first inspector update includes the stack. Sending a bare frame
      // first would ask the open webview to request the same inspection again.
      if (this.inspecting && !previous.length && data.frame && !record.stopping)
        return this.inspect_frame(record,lookup,data.frame.id);
      this.send({...this.state(),...data});
    } finally {lookup.loading=false;}
  }

  inspect_frame(record,location,id,returning=false) {
    const frame=location.data.frames?.find(f=>f.id===id);
    if (!frame) return;
    const shown=location.data.inspection;
    if (this.inspecting && shown && shown.frameId===id) return;
    this.inspecting=true;
    const current=()=>!this.closed && this.inspecting && this.location===location && this.current(location.token)===record &&
      !record.stopping && record.isStopped(location.data.thread.id);
    return this.inspector.open(record,frame,current,inspection=>{
      if (!current()) return;
      location.data.inspection=inspection;
      this.send({...this.state(),...location.data});
    },stepContext(record,location.data,frame),returning);
  }

  // The inspector already verified this read against the active stop. Keep
  // the snapshot fresh for a reopened webview but send only changed watches.
  watchProgress(updates,done) {
    const {token,data}=this.location;
    const {inspection,thread}=data;
    for (const {index,row} of updates) inspection.watches[index]=row;
    inspection.watchProgress=done;
    this.send({type:'debugState',token,sessionId:this.inspector.session.id,threadId:thread.id,
      watchBatch:{frameId:inspection.frameId,viewId:inspection.viewId,updates,done}});
  }

  async handle({op='start',token,id,threadId,sessionId,launchId}) {
    if (this.closed || !this.folder) return;
    if (op==='start') {
      if (this.starting || this.runtime.current(this.folder) || this.target?.pending_launch?.(this.folder)) return;
      this.starting=true;
      try {return await this.launch(this.folder,id);}
      finally {this.starting=false;}
    }
    if (op==='stop' && launchId) return this.target?.cancel_launch(this.folder,launchId);
    if (op==='stop' || op==='pause') {
      const live=this.runtime.current(this.folder);
      if (!live || (sessionId ? live.session.id!==sessionId : live.token!==token)) return;
      if (op==='stop') return this.runtime.stop(this.folder,live.session.id);
      return this.runtime.pause(this.folder,live.session.id);
    }
    const record = this.current(token);
    if (!record) return;
    if (op==='session') return this.runtime.request(this.folder,'session',id,token);
    const location = this.location;
    if (op==='inspectClose') {
      this.inspecting=false;
      this.inspector.release();
      if (location?.token===token && location.data.inspection) {
        delete location.data.inspection;
        this.send({...this.state(),...location.data});
      }
      return;
    }
    if (record.phase!=='stopped' || record.stopping || location?.token!==token) return;
    if (op==='thread') return this.select_thread(record,location,id);
    // A frame ID can be reused when selecting another thread at the same stop.
    if (op==='inspect' && threadId!==undefined && threadId!==location.data.thread?.id) return;
    if (op==='inspect' && id===undefined && !location.data.frame) {
      // A click during thread discovery or stack loading belongs to this stop.
      this.inspecting=true;
      return;
    }
    const thread = location.data.thread;
    if (!thread || !record.isStopped(thread.id)) return;
    if (op==='inspect') return this.inspect_frame(record,location,id ?? location.data.frame?.id);
    if (op==='inspectBack') {
      const shown=location.data.inspection;
      if (!this.inspecting || threadId!==thread.id || !shown?.back || !frameReady(shown) ||
          shown.viewId!==id?.viewId || shown.back.viewId!==id?.backViewId) return;
      return this.inspect_frame(record,location,shown.back.frameId,true);
    }
    if (op==='memoryVariable' && this.inspecting && threadId===thread.id && record.capabilities.supportsReadMemoryRequest) {
      const memoryPreview=await this.inspector.previewMemory(id);
      if (memoryPreview && this.location===location && this.current(token)===record)
        this.send({type:'debugState',token,sessionId:record.session.id,threadId,memoryPreview});
      return;
    }
    if (this.inspecting && threadId===thread.id && ['scope','expand','parent','arrayPage','watchVariable','followPath','setValue'].includes(op))
      return this.inspector.act(op,id,record.capabilities);
    if (this.inspecting && ['watchAdd','watchRemove','memory','assembly'].includes(op))
      return this.inspector.act(op,id,record.capabilities);
    if (op==='moreFrames' && threadId===thread.id && location.data.hasMore)
      return this.read_stack(record,location,id).catch(error=>this.failed(location,error));
    if (op==='frame' || op==='watchSource' || op==='comparisonSource') {
      let frame,validate;
      if (op==='comparisonSource') {
        if (threadId!==thread.id || !this.inspecting) return;
        frame=this.inspector.comparisonFrame(id,location.data);
        validate=()=>{
          const target=this.inspector.comparisonFrame(id,location.data);
          return Boolean(target && target.id===frame.id && target.line===frame.line);
        };
      } else if (op==='watchSource') {
        if (threadId!==thread.id || !this.inspecting) return;
        const line=this.inspector.watchLine(id);
        if (!line) return;
        // The verified step chain is in this top frame's source file. Never
        // accept a path or line from the page, or re-use an old DAP handle.
        frame={...location.data.frame,line};
        validate=()=>this.inspector.watchLine(id)===frame.line;
      } else frame=id===undefined ? location.data.frame : threadId===thread.id && location.data.frames?.find(item=>item.id===id);
      if ((frame?.path || frame?.sourceReference>0) && frame.line>0) {
        const navigation=this.frameNavigation=Symbol();
        return this.showFrame(frame,this.folder,()=>!this.closed && this.frameNavigation===navigation &&
          this.current(token)===record && this.location===location && record.isStopped(thread.id) &&
          (!validate || validate()),record.session);
      }
    }
    if (isDebugMotion(op)) return this.runtime.control(this.folder,op,token,thread.id);
  }

  dispose() { this.closed=true; this.inspector.release(); this.subscription.dispose(); this.launchSubscription?.dispose(); }
}

module.exports = {ProgramDebugControls, launchBesideStudio};
