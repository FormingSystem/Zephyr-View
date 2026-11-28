'use strict';

/** Keep the editable working copy and its VS Code document version together per source URI. */
globalThis.ZephyrSourceBuffer=class source_buffer {
  constructor(t,send,on_line,refresh,channel='projectBuffer') {
    const {el,button}=ThreadStudioUI;
    this.t=t;this.send=send;this.on_line=on_line;this.refresh=refresh;
    this.files=new Map();this.serial=0;
    this.input=el('textarea','ps-source-input');
    this.syntax=globalThis.ZephyrStudioSyntax?.editor(this.input,channel);
    this.element=this.syntax?.root || this.input;
    this.input.spellcheck=false;this.input.wrap='off';
    this.input.setAttribute('aria-label',t('编辑工程源码','Edit project source'));
    this.input.oninput=()=>this.type();
    for (const event of ['click','keyup','pointerup']) this.input.addEventListener(event,()=>this.report_line(true));
    this.input.onkeydown=event=>{
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='s') {
        event.preventDefault();this.save_file();
      }
    };
    this.save=button(t('保存','Save'),()=>this.save_file());
    this.discard=button(t('采用文件内容','Use file contents'),()=>this.resolve(false));
    this.retry=button(t('应用我的修改','Apply my changes'),()=>this.resolve(true));
    this.message=el('small','ps-buffer-status');
    this.message.setAttribute('role','status');
    this.footer=el('div','ps-buffer-controls',this.message,this.discard,this.retry,this.save);
  }

  get visible() {return Boolean(this.file?.editing);}

  remember_position() {
    if (this.visible && this.input.clientHeight) this.file.selection=this.selection();
  }

  show(source,trusted,context) {
    const changed=source?.uri!==this.uri;
    if (changed) {
      this.remember_position();
      this.uri=source?.uri;
      this.file=this.files.get(this.uri);
      if (this.file) this.input.value=this.file.value;
    }
    this.trusted=trusted;
    if (this.file) this.file.trusted=trusted;
    this.draw();
    if (changed && this.visible) this.restore(this.file.selection);
    if (trusted && this.visible && !this.file.pending && this.file.issue==='unavailable')
      this.request(this.file,'bufferEnter',context);
  }

  toggle(source,context,line,column) {
    if (!source || !this.trusted) return;
    let file=this.file;
    if (file?.editing) {
      if (file.issue && file.value!==file.base) return this.input.focus();
      file.editing=false;this.draw();this.refresh();return;
    }
    if (!file) {
      const text=source.text.replace(/\r\n?/g,'\n');
      file={uri:source.uri,base:text,value:text,version:source.current,dirty:source.dirty,trusted:this.trusted};
      this.files.set(file.uri,file);this.file=file;
    }
    file.editing=true;
    this.input.value=file.value;
    this.draw();this.refresh();this.locate(line,column);
    if (!file.pending) this.request(file,'bufferEnter',context);
  }

  request(file,op,fields={}) {
    const request=++this.serial;
    file.pending={request,op,text:file.value};
    this.send(op,{uri:file.uri,request,version:file.version,...fields});
    this.draw();
  }

  type() {
    const file=this.file;
    if (!file || !this.visible) return;
    file.value=this.input.value;
    if (file.issue==='size' && file.base!==undefined) file.issue=undefined;
    this.report_line(true);
    this.flush(file);
  }

  flush(file) {
    if (!file.trusted || file.pending || file.issue) return this.draw();
    if (file.value!==file.base) return this.request(file,'bufferChange',{text:file.value});
    if (file.save_requested) {
      file.save_requested=false;
      this.request(file,'bufferSave');
    } else this.draw();
  }

  save_file() {
    if (!this.file || this.file.issue) return;
    this.file.save_requested=true;this.flush(this.file);
  }

  receive(message) {
    const file=this.files.get(message.uri);
    if (!file) return;
    if (message.request!==undefined && message.request!==file.pending?.request) return;
    if (file.issue==='unavailable' && message.request===undefined && !message.issue && !file.pending) return;
    if (message.request===undefined && file.pending && message.issue!=='unavailable') {
      if (!file.observed || file.observed.version<=message.version) file.observed=message;
      return;
    }
    const pending=message.request===undefined ? undefined : file.pending;
    if (pending || message.issue==='unavailable') file.pending=undefined;
    this.accept_snapshot(file,message,pending?.op);
    if (message.issue) {file.issue=message.issue;file.save_requested=false;}
    const observed=file.observed;
    file.observed=undefined;
    if (message.issue!=='unavailable' && observed?.version>file.version) return this.receive(observed);
    this.flush(file);
    if (file===this.file) this.refresh();
  }

  accept_snapshot(file,message,operation) {
    if (typeof message.text!=='string' || !Number.isSafeInteger(message.version)) return;
    // Versions restart when VS Code reopens a closed TextDocument.
    const reopened=operation==='bufferEnter' && file.issue==='unavailable' && !message.issue;
    if (!reopened && message.version<file.version) return;
    const next=message.text.replace(/\r\n?/g,'\n');
    const edited=file.value!==file.base;
    if (reopened) {
      file.issue=edited && file.value!==next ? 'conflict' : undefined;
      if (!file.issue) this.replace_value(file,next);
    } else if (operation!=='bufferChange') {
      if (!edited && !file.issue) this.replace_value(file,next);
      else if (next!==file.base && next!==file.value) file.issue='conflict';
    }
    file.version=message.version;file.base=next;file.dirty=message.dirty;
  }

  replace_value(file,text) {
    file.value=text;
    if (file!==this.file || this.input.value===text) return;
    const selection=this.selection();
    this.input.value=text;
    this.restore(selection);
  }

  selection() {return source_buffer.selection(this.input);}
  restore(selection) {source_buffer.restore(this.input,selection);}
  document_selection() {return source_buffer.document_selection(this.input);}

  static selection(input) {
    const {selectionStart:start,selectionEnd:end,selectionDirection:direction,scrollTop,scrollLeft}=input;
    return {start,end,direction,scrollTop,scrollLeft};
  }

  static restore(input,selection) {
    if (!selection) return;
    const {start,end,direction,scrollTop,scrollLeft}=selection;
    input.setSelectionRange(start,end,direction);
    input.scrollTop=scrollTop;input.scrollLeft=scrollLeft;
  }

  /** VS Code positions count UTF-16 code units within an LF-normalized textarea. */
  static document_selection(input) {
    const position=offset=>{
      const lines=input.value.slice(0,offset).split('\n');
      return {line:lines.length-1,character:lines.at(-1).length};
    };
    const start=position(input.selectionStart);
    const end=input.selectionEnd===input.selectionStart?start:position(input.selectionEnd);
    return input.selectionDirection==='backward'?{anchor:end,active:start}:{anchor:start,active:end};
  }

  resolve(keep_local) {
    const file=this.file;
    if (!file || file.issue==='unavailable') return;
    if (!keep_local) this.replace_value(file,file.base);
    else if (file.issue==='save') file.save_requested=true;
    file.issue=undefined;
    this.flush(file);
  }

  locate(line,column) {
    if (!this.visible) return;
    const lines=this.input.value.split('\n');
    line=Math.min(lines.length,Math.max(1,line));
    let offset=0;
    for (let i=1;i<line;i++) offset+=lines[i-1].length+1;
    // Chromium restores the old caret when a blurred textarea regains focus.
    this.input.focus({preventScroll:true});
    const caret=Number.isSafeInteger(column)?offset+Math.max(0,Math.min(column,lines[line-1].length)):undefined;
    this.input.setSelectionRange(caret??offset,caret??(offset+lines[line-1].length));
    this.input.scrollTop=Math.max(0,(line-.5)*parseFloat(getComputedStyle(this.input).lineHeight)-this.input.clientHeight/2);
    this.report_line();
  }

  report_line(user=false) {
    if (!this.visible) return;
    const end=this.input.selectionDirection==='backward'?this.input.selectionStart:this.input.selectionEnd;
    const line=this.input.value.slice(0,end).split('\n').length;
    this.on_line(line,this.input.value.split('\n').length,user);
  }

  draw() {
    const file=this.file, t=this.t;
    this.footer.hidden=this.input.hidden=!this.visible;
    if (!this.visible) return;
    this.syntax?.update(this.uri);
    this.input.readOnly=!this.trusted;
    this.save.disabled=!this.trusted || Boolean(file.issue) || !(file.dirty || file.pending || file.value!==file.base);
    this.discard.hidden=this.retry.hidden=!['conflict','write','save'].includes(file.issue);
    this.retry.disabled=!this.trusted;
    const issues={conflict:t('文件已更改，已保留你的修改。','The file changed. Your edits are retained.'),
      unavailable:t('文件已关闭或不可编辑，可复制当前文本。','File unavailable. Your text is available to copy.'),
      write:t('未能更新编辑器缓冲区。','Could not update the editor buffer.'),
      save:t('未能保存文件。','Could not save the file.'),
      size:t('文本超过 256 KiB，可缩短或复制。','Text exceeds 256 KiB. Shorten it or copy it.')};
    this.message.textContent=issues[file.issue] || (file.pending?t('正在同步…','Syncing…'):
      file.dirty?t('未保存','Unsaved'):t('已保存','Saved'));
  }
};
