'use strict';

const path=require('node:path');
const {studio_file_search}=require('./studioFileSearch');
const {source_suffixes,bounded_source_text}=require('./sourceDocument');
const {lexical_index,provider_index}=require('./studioProgramIndex');
const {make_insertion}=require('./studioProgramTypes');

const replies={listFiles:'files',listProjectFiles:'files',openFile:'index',browse:'index',openSource:'opened',browseSource:'opened',
  index:'index',createType:'created',reveal:'revealed'};
const cpp_extensions=new Set(['cc','cpp','cxx','hpp','hxx','hh','ipp','inl','tcc','tpp']);

/** File handles are minted by discovery or the native picker, and scoped again before each write. */
class studio_program_symbols {
  constructor(api,host) {
    this.api=api;this.host=host;this.files=new Map();this.file_ids=new Map();this.generation=0;
  }

  register(uri,path=this.api.workspace.asRelativePath(uri,false)) {
    let id=this.file_ids.get(String(uri));
    if (!id) {
      id=this.files.size+1;this.files.set(id,uri);this.file_ids.set(String(uri),id);
    }
    return {id,path};
  }

  async list(kind,message) {
    const catalog=this.host.catalog;
    if (this.search?.catalog!==catalog) this.search=new studio_file_search(catalog,uri=>this.api.workspace.asRelativePath(uri,false));
    const page=await this.search.page(kind,message);
    return {status:'ok',...page,files:page.files.map(({uri,path})=>this.register(uri,path))};
  }

  current(generation) {return !this.disposed && this.api.workspace.isTrusted && generation===this.generation;}

  async indexed(doc,view,generation) {
    const version=doc.version,text=bounded_source_text(doc);
    if (text===undefined) return {status:'unavailable'};
    const lexical=lexical_index(text);
    const provider=await this.api.commands.executeCommand('vscode.executeDocumentSymbolProvider',doc.uri).catch(()=>undefined);
    if (!this.current(generation) || !this.host.catalog.root_for(doc.uri) || doc.version!==version || doc.isClosed) return {status:'stale'};
    let rows=provider_index(this.api,doc,provider,lexical),source='provider';
    if (!rows.length) {rows=lexical.rows;source='lexical';}
    for (const row of rows) lexical.names.add(row.name);
    const symbols=rows.map((row,i)=>({...row,id:i+1})).sort((a,b)=>a.line-b.line || a.column-b.column);
    const language=doc.languageId==='cpp' || cpp_extensions.has(path.extname(doc.uri.path).slice(1).toLowerCase()) ? 'cpp' : 'c';
    const file={...view,version,language};
    this.selection={doc,file,version,symbols,names:lexical.names,generation};
    return {status:'ok',file,source,symbols};
  }

  async open(message) {
    const generation=++this.generation;
    const before=this.selection;
    try {return await this.open_selection(message,generation);}
    finally {
      // A cancelled picker or an unreadable file leaves the previous form usable.
      if (before && before===this.selection && this.current(generation)) before.generation=generation;
    }
  }

  async open_selection(message,generation) {
    const browsing=message.op==='browse' || message.op==='browseSource';
    const direct=replies[message.op]==='opened';
    const uri=browsing ? (await this.api.window.showOpenDialog({defaultUri:this.host.catalog.scope().roots[0],canSelectFiles:true,canSelectFolders:false,
      canSelectMany:false,filters:direct?undefined:{'C/C++':source_suffixes}}))?.[0] : this.files.get(message.id ?? message.file);
    if (!uri) return {status:browsing ? 'cancelled' : 'unavailable'};
    if (!await this.host.catalog.authorized(uri,direct?'project':'source')) return {status:'outside'};
    if (!this.current(generation)) return {status:'stale'};
    const doc=await this.api.workspace.openTextDocument(uri);
    if (!this.current(generation) || doc.isClosed) return {status:'stale'};
    if (direct) {
      if (doc.lineAt(0).text?.includes('\0')) return {status:'binary'};
      await this.host.show(doc,1);
      return {status:'ok'};
    }
    const answer=await this.indexed(doc,this.register(uri),generation);
    if (answer.status==='ok' && message.op!=='index') await this.host.show(doc,1);
    return answer;
  }

  selected(message) {
    const selected=this.selection;
    if (selected && this.current(selected.generation) && !selected.doc.isClosed && this.host.catalog.root_for(selected.doc.uri) &&
        selected.file.id===message.file && selected.version===message.version && selected.doc.version===message.version) return selected;
  }

  async reveal(message) {
    const selected=this.selected(message);
    if (!selected) return {status:'stale'};
    const symbol=selected.symbols.find(row=>row.id===message.id);
    if (!symbol) return {status:'invalid'};
    await this.host.show(selected.doc,symbol.line);
    return {status:'ok',file:selected.file,line:symbol.line};
  }

  async create(message) {
    const selected=this.selected(message);
    if (!selected || this.writing) return {status:'stale'};
    this.writing=true;
    try {
      if (!await this.host.catalog.authorized(selected.doc.uri)) return {status:'outside'};
      if (!this.current(selected.generation) || selected!==this.selected(message)) return {status:'stale'};
      const {doc,file,names,generation}=selected;
      const eol=doc.eol===this.api.EndOfLine.CRLF ? '\r\n' : '\n';
      const change=make_insertion(doc.getText(),message.form,file.language==='cpp',names,eol);
      if (change.status!=='ok') return change;
      const edit=new this.api.WorkspaceEdit();
      edit.insert(doc.uri,doc.positionAt(change.offset),change.text);
      if (!await this.api.workspace.applyEdit(edit)) return {status:'error'};
      if (!this.current(generation) || doc.isClosed) return {status:'stale'};
      const result=await this.indexed(doc,file,generation);
      if (result.status==='ok') await this.host.show(doc,change.line);
      return {...result,line:change.line};
    } finally {this.writing=false;}
  }

  async handle(message) {
    const {op,request}=message;
    if (this.disposed || !Object.hasOwn(replies,op) || !Number.isSafeInteger(request)) return;
    let answer;
    try {
      if (!this.api.workspace.isTrusted) answer={status:'restricted'};
      else if (replies[op]==='files') answer=await this.list(op==='listProjectFiles'?'project':'source',message);
      else if (op==='reveal') answer=await this.reveal(message);
      else if (op==='createType') answer=await this.create(message);
      else answer=await this.open(message);
    } catch {answer={status:'error'};}
    if (!this.api.workspace.isTrusted) answer={status:'restricted'};
    if (!this.disposed) return this.host.panel.webview.postMessage({type:'programSymbols',kind:replies[op],request,...answer});
  }

  dispose() {this.disposed=true;this.generation++;this.files.clear();this.file_ids.clear();this.selection=undefined;}
}

module.exports={studio_program_symbols};
