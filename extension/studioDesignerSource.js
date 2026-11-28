'use strict';

const {studio_source_buffers}=require('./studioSourceBuffer');
const {bounded_source_text}=require('./sourceDocument');
const {designFile,generatedBody,step_source_line}=require('./visualProgramFiles');
const model=require('./media/threadStudio/programModel');
const path=require('node:path').posix;

/** Keep the designer on screen while the right pane edits a real VS Code working copy. */
class studio_designer_source {
  constructor(api,panel,design,post,read_graph) {
    this.api=api;this.panel=panel;this.design=design;this.post=post;this.read_graph=read_graph;
    this.buffers=new studio_source_buffers(api,message=>post({...message,type:'designerBuffer'}));
    this.listeners=[];
  }

  listen() {
    if (this.listeners.length) return;
    const api=this.api;
    this.listeners=[
      api.workspace.onDidChangeTextDocument(event=>this.buffers.notify(event.document)),
      api.workspace.onDidSaveTextDocument(doc=>this.buffers.notify(doc)),
      api.workspace.onDidCloseTextDocument(doc=>{
        this.buffers.notify(doc,{issue:'unavailable'});this.buffers.release(doc.uri.toString());
      })
    ];
  }

  async handle(message) {
    if (message.op==='bufferSave' || message.op==='bufferChange') return this.buffers.handle(message);
    if (!this.panel.visible || !this.api.workspace.isTrusted) return;
    if (message.op==='bufferEnter') return this.buffers.notify(this.buffers.document(message.uri),{request:message.request});
    if (message.op==='original') {
      const doc=this.buffers.document(message.uri);
      if (!doc || doc.isClosed) return;
      const row=Math.max(1,Math.min(Number.isSafeInteger(message.line)?message.line:1,doc.lineCount));
      return this.api.window.showTextDocument(doc,{viewColumn:this.api.ViewColumn.Beside,preview:false,selection:doc.lineAt(row-1).range});
    }
    if (message.op!=='generated' || path.basename(this.design.uri.path)!==designFile ||
        !['file','vscode-remote'].includes(this.design.uri.scheme)) return;
    if (!['src/main.c','src/user_hooks.c','prj.conf','CMakeLists.txt'].includes(message.file)) return;
    const request=message.request;
    try {
      const uri=this.api.Uri.joinPath(this.design.uri,'..',message.file);
      const doc=await this.api.workspace.openTextDocument(uri);
      const text=bounded_source_text(doc);
      const line=text!==undefined && message.designVersion===this.design.version && generated_line(this.read_graph(),text,doc.lineCount,message);
      await this.show(doc,line||1,request);
    } catch (error) {
      const missing=error.code==='FileNotFound' || error.code==='ENOENT';
      await this.post({type:'designerFile',request,issue:missing?'missing':'unavailable'});
    }
  }

  async show(doc,line,request) {
    if (!this.panel.visible || this.disposed || !this.buffers.bind(doc)) return;
    this.listen();
    const text=bounded_source_text(doc);
    await this.post({type:'designerFile',request,line,issue:text===undefined?'size':undefined,source:{
      uri:doc.uri.toString(),name:this.api.workspace.asRelativePath(doc.uri,false),
      current:doc.version,text:text??'',dirty:doc.isDirty}});
  }

  dispose() {
    this.disposed=true;
    for (const listener of this.listeners) listener.dispose();
    this.buffers.clear();
  }
}

function generated_line(graph,text,lineCount,{file,line,step,protocol}) {
  const expected=model.source_files(graph,protocol).files[file];
  const actual=text.replace(/\r\n/g,'\n');
  if (Number.isSafeInteger(line) && line>0 && line<=lineCount &&
      (actual===expected || (file==='src/main.c' && generatedBody(actual)===expected))) return line;
  return file==='src/main.c' && step_source_line(graph,actual,step,protocol);
}

module.exports={studio_designer_source};
