'use strict';

/** The graph stays mounted while its source pane shows generated text, a draft, or an actual project file. */
globalThis.ZephyrDesignerSource=class designer_source {
  constructor(pane,send,attached) {
    const {el,button}=ThreadStudioUI;
    this.pane=pane;this.t=pane.context.t;this.send=send;this.attached=attached;
    this.serial=0;this.drafts=new Map();
    const t=this.t;
    this.name=el('strong','');
    this.position=el('output','vp-line-location');
    this.back=button(t('返回预览','Back to preview'),()=>this.close());
    this.original=button(t('打开原文件','Open original'),()=>send('original',{uri:this.source.uri,line:this.line,
      selection:this.buffer.visible?this.buffer.document_selection():undefined}));
    this.buffer=new ZephyrSourceBuffer(t,send,line=>{this.line=line;this.position.textContent='L'+line;},()=>{},'buffer');
    this.draft=el('textarea','ps-source-input');this.draft.spellcheck=false;this.draft.wrap='off';
    this.syntax=globalThis.ZephyrStudioSyntax?.editor(this.draft,'draft');
    this.draft.setAttribute('aria-label',t('编辑生成源码草稿','Edit generated source draft'));
    for (const event of ['click','keyup','select','input']) this.draft.addEventListener(event,()=>this.show_draft_line());
    this.draft.oninput=()=>{
      this.drafts.get(this.file).text=this.draft.value;
    };
    this.draft.onkeydown=event=>{
      if ((event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='s') {event.preventDefault();this.save_draft();}
    };
    this.save=button(t('保存到设计','Save to design'),()=>this.save_draft());
    this.keep=button(t('保留我的源码','Keep my source'),()=>this.resolve_draft(true));
    this.reload=button(t('采用当前设计','Use current design'),()=>this.resolve_draft(false));
    this.notice=el('span','vp-muted');this.notice.setAttribute('role','status');
    this.tools=el('div','vp-code-tools',this.back,this.original);
    this.root=el('div','vp-source-edit',el('div','vp-file-info',this.name,this.position),this.tools,
      this.notice,this.buffer.element,this.buffer.footer,this.syntax?.root || this.draft,el('div','vp-code-tools',this.save,this.keep,this.reload));
    this.root.hidden=true;
    pane.root.append(this.root);
    this.resize=new ResizeObserver(()=>this.reveal_pending_line());
    this.resize.observe(this.buffer.input);
  }

  close() {
    ++this.serial;this.pending_preview=undefined;
    this.leave_editor();this.root.hidden=true;this.pane.body.hidden=false;
    this.pane.update_title();
  }

  remember_position() {
    if (this.draft_entry && this.draft.clientHeight) this.draft_entry.selection=ZephyrSourceBuffer.selection(this.draft);
    this.buffer.remember_position();
  }

  leave_editor() {
    this.remember_position();
    this.draft_entry=undefined;this.pending_location=undefined;
    this.buffer.show(undefined,true);
  }

  display(name,draft) {
    this.leave_editor();
    this.name.textContent=this.name.title=name;this.pane.body.hidden=true;this.root.hidden=false;
    this.notice.textContent='';this.position.textContent='';
    this.keep.hidden=this.reload.hidden=true;
    this.save.hidden=this.draft.hidden=!draft;
    this.original.hidden=true;
    this.pane.update_title();
  }

  edit(file,step,source,line,initialLine) {
    const id=++this.serial;
    this.file=file;
    if (this.attached) {
      this.display(file,false);
      this.pending_preview={file,source,line,initialLine};
      this.notice.textContent=this.t('正在读取工程文件…','Opening project file…');
      this.send('generated',{file,step,protocol:source.protocol,request:id,line:line||initialLine});
      return;
    }
    this.edit_draft(file,source,line,initialLine);
  }

  edit_draft(file,source,line,initialLine=1) {
    this.file=file;this.display(file,true);
    const previous=this.pane.context.graph.sourceEdits?.[file];
    let item=this.drafts.get(file);
    if (!item || item.text===(item.base??item.generated)) {
      item={base:previous,text:source.files[file],generated:source.generated[file],selection:item?.selection};
      this.drafts.set(file,item);
    }
    this.draft_entry=item;this.draft.value=item.text;
    this.syntax?.update(file);
    this.notice.textContent=this.t('源码草稿随设计保存，导出时写入此文件。','Saved with the design and written to this file on export.');
    this.draft.focus({preventScroll:true});
    if (!line && item.selection) ZephyrSourceBuffer.restore(this.draft,item.selection);
    else {
      const offset=this.draft.value.split('\n').slice(0,(line||initialLine)-1).reduce((length,row)=>length+row.length+1,0);
      this.draft.setSelectionRange(offset,offset);
      this.draft.scrollTop=Math.max(0,((line||initialLine)-.5)*parseFloat(getComputedStyle(this.draft).lineHeight)-this.draft.clientHeight/2);
    }
    this.show_draft_line();
  }

  show_draft_line() {
    if (this.draft_entry) this.position.textContent='L'+(ZephyrSourceBuffer.document_selection(this.draft).active.line+1);
  }

  save_draft() {
    const file=this.file,item=this.drafts.get(file),context=this.pane.context;
    if (!item) return;
    if (context.graph.sourceEdits?.[file]!==item.base || context.sources()?.generated[file]!==item.generated) {
      this.notice.textContent=this.t('设计已更改。选择要使用的源码版本。','The design changed. Choose which source to use.');
      this.keep.hidden=this.reload.hidden=false;
      return;
    }
    const text=this.draft.value;
    if (new TextEncoder().encode(text).length>256*1024) {
      this.notice.textContent=this.t('草稿超过 256 KiB。请在原生编辑器中编辑大文件。','Draft exceeds 256 KiB. Use the native editor for large files.');
      return;
    }
    context.change(graph=>{
      const edits={...graph.sourceEdits};
      if (text===item.generated) delete edits[file];else edits[file]=text;
      if (Object.keys(edits).length) graph.sourceEdits=edits;else delete graph.sourceEdits;
    });
    item.base=context.graph.sourceEdits?.[file];
    this.notice.textContent=this.t('已写入设计文档','Applied to design document');
  }

  resolve_draft(keep) {
    const context=this.pane.context,file=this.file,source=context.sources();
    if (!source || !this.drafts.has(file)) return;
    this.keep.hidden=this.reload.hidden=true;
    if (!keep) {this.drafts.delete(file);return this.edit_draft(file,source,1);}
    Object.assign(this.drafts.get(file),{base:context.graph.sourceEdits?.[file],generated:source.generated[file]});
    this.save_draft();
  }

  receive(message) {
    if (message.type==='designerBuffer') {this.buffer.receive(message);return;}
    if (message.request!==undefined && message.request!==this.serial) return;
    const preview=message.request===undefined?undefined:this.pending_preview;
    this.pending_preview=undefined;
    if (message.issue==='missing' && preview) {
      return this.edit_draft(preview.file,preview.source,preview.line,preview.initialLine);
    }
    if (message.request===undefined) ++this.serial;
    const source=message.source;
    if (source) {
      this.display(source.name,false);this.source=source;this.line=message.line||1;this.original.hidden=false;
      this.position.textContent='L'+this.line;
    }
    if (!source || message.issue) {
      this.notice.textContent=message.issue==='size'?this.t('文件超过 256 KiB，可打开原文件。','Over 256 KiB. Open the original file.'):
        this.t('未能读取工程文件。','Could not read the project file.');
      return;
    }
    if (this.buffer.files.has(source.uri)) this.buffer.receive({uri:source.uri,version:source.current,text:source.text,dirty:source.dirty});
    const resume=preview?!preview.line:message.line===undefined;
    const selection=resume?this.buffer.files.get(source.uri)?.selection:undefined;
    if (message.unverifiedLine && !selection) this.notice.textContent=this.t('无法核对预览行，已打开工程文件开头。','Preview location could not be verified. Opened the start of the project file.');
    this.buffer.show(source,true);
    const line=this.line;
    if (!this.buffer.visible) this.buffer.toggle(source,{},line);
    this.pending_location={line,selection};
    this.reveal_pending_line();
  }

  reveal_pending_line() {
    if (!this.pending_location || !this.buffer.input.clientHeight) return;
    const {line,selection}=this.pending_location;this.pending_location=undefined;
    if (!selection) return this.buffer.locate(line);
    this.buffer.input.focus({preventScroll:true});this.buffer.restore(selection);this.buffer.report_line();
  }

  dispose() {this.resize.disconnect();}
};
