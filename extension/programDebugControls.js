'use strict';

// Control only the adapter associated with the design's workspace and suspension token.
const stepCommands = new Set(['continue','next','stepIn','stepOut']);
const stack_page_size = 32;

class ProgramDebugControls {
  constructor({runtime,folder,launch,profiles,showFrame,report,send,isVisible=() => true}) {
    Object.assign(this,{runtime,folder,launch,profiles,showFrame,report,send,isVisible});
    this.subscription = runtime.onDidChange(() => this.refresh());
  }

  current(token) {
    const record = this.runtime.current(this.folder);
    if (record && record.token === token) return record;
  }

  state() {
    const snapshot = this.runtime.snapshot(this.folder);
    const selected = snapshot.sessions.find(s => s.id === snapshot.sessionId);
    return {type:'debugState',active:Boolean(selected),paused:snapshot.phase==='stopped',
      phase:snapshot.phase,reason:snapshot.reason,sessionId:snapshot.sessionId,
      profiles:!selected && this.folder ? this.profiles?.(this.folder) : undefined,
      sessions:snapshot.sessions,token:snapshot.token,name:selected?.name || ''};
  }

  refresh() {
    if (this.closed || !this.isVisible()) return;
    const state = this.state();
    if (state.token !== this.location?.token) this.location = undefined;
    this.send({...state,...this.location?.data});
    const record = this.current(state.token);
    if (!state.paused || !record || this.location) return;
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
    const selected=this.location={token:lookup.token,data:{threads,thread}};
    return this.read_stack(record,selected).catch(error=>this.failed(selected,error));
  }

  async read_stack(record,lookup) {
    if (lookup.loading) return;
    lookup.loading=true;
    const data=lookup.data, previous=data.frames || [];
    delete data.stackError;
    this.send({...this.state(),...data,loadingStack:true});
    try {
      const response=await record.session.customRequest('stackTrace',{
        threadId:data.thread.id,startFrame:previous.length,levels:stack_page_size});
      if (this.closed || this.location!==lookup || this.current(lookup.token)!==record) return;
      const seen=new Set(previous.map(frame=>frame.id));
      const page=(response?.stackFrames || []).filter(frame=>!seen.has(frame.id)).map(frame=>({
        id:frame.id,name:frame.name,path:frame.source?.path,sourceName:frame.source?.name,
        sourceReference:frame.source?.sourceReference || 0,line:frame.line
      }));
      data.frames=previous.concat(page);
      data.frame=data.frames[0];
      data.hasMore=page.length>0 && (Number.isSafeInteger(response?.totalFrames)
        ? data.frames.length<response.totalFrames : page.length===stack_page_size);
      this.send({...this.state(),...data});
    } finally {lookup.loading=false;}
  }

  async handle({op='start',token,id,threadId}) {
    if (this.closed || !this.folder) return;
    if (op==='start') return this.launch(this.folder,id);
    const record = this.current(token);
    if (!record) return;
    if (op==='session') return this.runtime.request(this.folder,'session',id,token);
    if (op==='stop') return this.runtime.debug.stopDebugging(record.session);
    if (op==='pause' && record.phase!=='stopped') {
      const {threads=[]} = await record.session.customRequest('threads',{});
      const thread = threads.find(t => Number.isSafeInteger(t.id));
      if (!this.closed && this.current(token)===record && thread)
        return record.session.customRequest('pause',{threadId:thread.id});
      return;
    }
    const location = this.location;
    if (record.phase!=='stopped' || location?.token!==token) return;
    if (op==='thread') return this.select_thread(record,location,id);
    const thread = location.data.thread;
    if (!thread || !record.isStopped(thread.id)) return;
    if (op==='moreFrames' && threadId===thread.id && location.data.hasMore)
      return this.read_stack(record,location).catch(error=>this.failed(location,error));
    if (op==='frame') {
      const frame=id===undefined ? location.data.frame : threadId===thread.id && location.data.frames?.find(item=>item.id===id);
      if ((frame?.path || frame?.sourceReference>0) && frame.line>0) {
        const navigation=this.frameNavigation=Symbol();
        return this.showFrame(frame,this.folder,()=>!this.closed && this.frameNavigation===navigation &&
          this.current(token)===record && this.location===location && record.isStopped(thread.id),record.session);
      }
    }
    if (thread && record.isStopped(thread.id) && stepCommands.has(op))
      return record.session.customRequest(op,{threadId:thread.id});
  }

  dispose() { this.closed=true; this.subscription.dispose(); }
}

module.exports = {ProgramDebugControls};
