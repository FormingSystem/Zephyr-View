'use strict';

const path=require('node:path');
const {uri_key}=require('./sourceHeaderDiscovery');

/** Report only the source location of frame zero for the thread that generated a DAP stop. */
class StudioDebugPause {
  constructor(api,runtime,folder,application,send,selectedImage,onFrame) {
    Object.assign(this,{api,runtime,folder,application,send,selectedImage,onFrame});
    this.subscriptions=[runtime.onDidChange(()=>this.refresh()),
      api.workspace.onDidChangeTextDocument(event=>{
        if (event.contentChanges.length && this.source && uri_key(event.document.uri)===uri_key(this.source)) this.refresh(true);
      })];
  }

  current() {
    const record=this.runtime.current(this.folder);
    const session=record?.session,cwd=session?.configuration?.cwd;
    if (!this.api.workspace.isTrusted || this.application.scheme!=='file' || session?.type!=='zephyr-gdb' ||
        !cwd || !path.isAbsolute(cwd) || uri_key(this.api.Uri.file(cwd))!==uri_key(this.application)) return;
    if (!record.stopping && record.pauseEvent && record.isStopped(record.pauseEvent.threadId)) return record;
  }

  refresh(force=false) {
    const record=this.current(),event=record?.pauseEvent;
    if (this.closed || (!force && this.event===event)) return;
    this.event=event;
    const lookup=this.lookup=Symbol();
    this.source=undefined;
    this.onFrame?.();
    this.send({type:'projectDebugPause',location:null});
    if (event) this.read(record,event,lookup).catch(()=>{});
  }

  async read(record,event,lookup) {
    const image=record.session.configuration.executable,selected=await this.selectedImage();
    if (!selected || !image || !path.isAbsolute(image) || uri_key(this.api.Uri.file(image))!==uri_key(this.api.Uri.file(selected)) ||
        this.lookup!==lookup || this.closed) return;
    const response=await record.session.customRequest('stackTrace',{threadId:event.threadId,startFrame:0,levels:1});
    if (this.lookup!==lookup || this.closed) return;
    const frame=response?.stackFrames?.[0],file=frame?.source?.path;
    if (!file || !path.isAbsolute(file) || frame.source.sourceReference>0 || !Number.isSafeInteger(frame.line) || frame.line<1) return;
    const source=this.source=this.api.Uri.file(file);
    const ws=this.api.workspace;
    const [src,elf,currentImage]=await Promise.all([ws.fs.stat(source),ws.fs.stat(this.api.Uri.file(image)),this.selectedImage()]);
    if (selected!==currentImage || src.mtime>elf.mtime || ws.textDocuments.some(d=>d.isDirty && uri_key(d.uri)===uri_key(source))) return;
    if (this.closed || this.lookup!==lookup || this.current()!==record || record.pauseEvent!==event) return;
    this.send({type:'projectDebugPause',location:{uri:source.toString(),line:frame.line,caseInsensitive:process.platform==='win32'}});
    if (Number.isSafeInteger(frame.id)) this.onFrame?.({session:record.session,frame,source,imageTime:elf.mtime,
      current:()=>!this.closed && this.lookup===lookup && this.current()===record && record.pauseEvent===event});
  }

  dispose() {this.closed=true;this.onFrame?.();for (const d of this.subscriptions) d.dispose();}
}

module.exports={StudioDebugPause};
