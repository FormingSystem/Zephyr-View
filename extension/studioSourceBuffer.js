'use strict';

const {max_bytes}=require('./liveSourceGraph');
const writing_documents=new WeakSet();

/** Map a studio selection onto the current document before opening its native editor. */
function editor_selection(api,doc,selection) {
  const valid=position=>position && ['line','character'].every(key=>Number.isSafeInteger(position[key]) && position[key]>=0);
  if (!valid(selection?.anchor) || !valid(selection.active)) return;
  const position=({line,character})=>doc.validatePosition(new api.Position(line,character));
  return new api.Selection(position(selection.anchor),position(selection.active));
}

/** showTextDocument receives a Range; restore the active end of a backwards selection afterward. */
async function show_source_selection(api,doc,view_column,fallback,selection) {
  const exact=editor_selection(api,doc,selection);
  const editor=await api.window.showTextDocument(doc,{viewColumn:view_column,preview:false,selection:exact??fallback});
  if (exact?.isReversed && editor) editor.selection=exact;
  return editor;
}

/** Replace only the changed UTF-16 range, so native Undo and editor selections remain useful. */
function changed_range(before,after) {
  let start=0, old_end=before.length, new_end=after.length;
  while (start<old_end && start<new_end && before[start]===after[start]) start++;
  while (old_end>start && new_end>start && before[old_end-1]===after[new_end-1]) {old_end--;new_end--;}
  return {start,end:old_end,text:after.slice(start,new_end)};
}

/** Only documents explicitly selected in this studio may receive inline editing requests. */
class studio_source_buffers {
  constructor(vscode,post) {
    this.api=vscode;
    this.post=post;
    this.documents=new Map();
  }

  bind(doc) {
    if (doc && !doc.isClosed && this.api.workspace.isTrusted && ['file','vscode-remote'].includes(doc.uri.scheme)) {
      this.documents.set(doc.uri.toString(),doc);
      return true;
    }
    return false;
  }

  release(uri) {this.documents.delete(uri);}
  clear() {this.documents.clear();}
  document(uri) {return this.documents.get(uri);}

  notify(doc,extra={}) {
    if (!doc || this.document(doc.uri.toString())!==doc) return;
    const text=doc.getText(), large=Buffer.byteLength(text)>max_bytes;
    this.post({type:'projectBuffer',uri:doc.uri.toString(),version:doc.version,dirty:doc.isDirty,
      text:large ? undefined : text,issue:large ? 'size' : undefined,...extra});
  }

  async handle(message) {
    const {uri,request,version,op}=message, doc=this.document(uri);
    if (!Number.isSafeInteger(request) || !Number.isSafeInteger(version)) return;
    const reply=issue=>this.post({type:'projectBuffer',uri,request,issue});
    if (!doc || doc.isClosed || !this.api.workspace.isTrusted) return reply('unavailable');
    if (writing_documents.has(doc) || version!==doc.version) return this.notify(doc,{request,issue:'conflict'});
    writing_documents.add(doc);
    try {
      if (op==='bufferSave') {
        if (!await doc.save()) return this.notify(doc,{request,issue:'save'});
      } else {
        const text=message.text;
        if (typeof text!=='string' || Buffer.byteLength(text)>max_bytes) return this.notify(doc,{request,issue:'size'});
        const next=doc.eol===this.api.EndOfLine.CRLF ? text.replace(/\r\n?|\n/g,'\r\n') : text.replace(/\r\n?/g,'\n');
        if (Buffer.byteLength(next)>max_bytes) return this.notify(doc,{request,issue:'size'});
        if (!await this.apply(doc,next)) return this.notify(doc,{request,issue:'conflict'});
      }
      this.notify(doc,{request});
    } catch {
      this.notify(doc,{request,issue:op==='bufferSave'?'save':'write'});
    } finally {writing_documents.delete(doc);}
  }

  async apply(doc,next) {
    const before=doc.getText();
    if (before===next) return true;
    const change=changed_range(before,next), edit=new this.api.WorkspaceEdit();
    edit.replace(doc.uri,new this.api.Range(doc.positionAt(change.start),doc.positionAt(change.end)),change.text);
    return await this.api.workspace.applyEdit(edit) && doc.getText()===next;
  }
}

module.exports={studio_source_buffers,changed_range,editor_selection,show_source_selection};
