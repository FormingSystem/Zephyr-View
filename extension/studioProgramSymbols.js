'use strict';

const path=require('node:path');
const fs=require('node:fs/promises');
const {contains_uri,source_suffixes,source_pattern,bounded_source_text}=require('./sourceDocument');
const {lexical_index,provider_index}=require('./studioProgramIndex');
const {make_insertion}=require('./studioProgramTypes');

const replies={listFiles:'files',openFile:'index',browse:'index',index:'index',createType:'created',reveal:'revealed'};
const excluded='**/{.git,.west,.venv,node_modules,build,build-*}/**';
const cpp_extensions=new Set(['cc','cpp','cxx','hpp','hxx','hh']);

/** File handles are minted by discovery or the native picker, and scoped again before each write. */
class studio_program_symbols {
  constructor(api,host) {
    this.api=api;this.host=host;this.files=new Map();this.file_ids=new Map();this.generation=0;
  }

  root() {return this.host.application_root?.() || this.host.folder?.uri;}

  allowed(uri) {
    return uri && ['file','vscode-remote'].includes(uri.scheme) && !uri.query && !uri.fragment &&
      source_suffixes.includes(path.posix.extname(uri.path).slice(1).toLowerCase()) && contains_uri(this.root(),uri);
  }

  async authorized(uri) {
    if (!this.allowed(uri)) return false;
    if (uri.scheme!=='file') {
      const {workspace,FileType}=this.api;
      const rootPath=path.posix.resolve(this.root().path);
      let current=uri;
      // A remote provider may expose a linked directory whose target is outside the project.
      while (workspace.fs && current.path!==rootPath) {
        if ((await workspace.fs.stat(current)).type & FileType.SymbolicLink) return false;
        const parent=path.posix.dirname(current.path);
        if (parent===current.path) return false;
        current=current.with({path:parent});
      }
      return true;
    }
    const [root,file]=await Promise.all([fs.realpath(this.root().fsPath),fs.realpath(uri.fsPath)]);
    const relative=path.relative(root,file);
    return relative!=='' && relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
  }

  register(uri) {
    let id=this.file_ids.get(String(uri));
    if (!id) {
      id=this.files.size+1;this.files.set(id,uri);this.file_ids.set(String(uri),id);
    }
    return {id,path:this.api.workspace.asRelativePath(uri,false)};
  }

  async list() {
    const root=this.root();
    if (!root) return {status:'unavailable',files:[]};
    const found=await this.api.workspace.findFiles(new this.api.RelativePattern(root,source_pattern),excluded);
    const files=found.filter(uri=>this.allowed(uri)).map(uri=>this.register(uri));
    files.sort((a,b)=>a.path.localeCompare(b.path));
    return {status:'ok',files};
  }

  current(generation) {return !this.disposed && this.api.workspace.isTrusted && generation===this.generation;}

  async indexed(doc,view,generation) {
    const version=doc.version,text=bounded_source_text(doc);
    if (text===undefined) return {status:'unavailable'};
    const lexical=lexical_index(text);
    const provider=await this.api.commands.executeCommand('vscode.executeDocumentSymbolProvider',doc.uri).catch(()=>undefined);
    if (!this.current(generation) || !this.allowed(doc.uri) || doc.version!==version || doc.isClosed) return {status:'stale'};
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
    const browsing=message.op==='browse';
    const uri=browsing ? (await this.api.window.showOpenDialog({defaultUri:this.root(),canSelectFiles:true,canSelectFolders:false,
      canSelectMany:false,filters:{'C/C++':source_suffixes}}))?.[0] : this.files.get(message.id ?? message.file);
    if (!uri) return {status:browsing ? 'cancelled' : 'unavailable'};
    if (!await this.authorized(uri)) return {status:'outside'};
    if (!this.current(generation)) return {status:'stale'};
    const doc=await this.api.workspace.openTextDocument(uri);
    if (!this.current(generation) || doc.isClosed) return {status:'stale'};
    const answer=await this.indexed(doc,this.register(uri),generation);
    if (answer.status==='ok' && message.op!=='index') await this.host.show(doc,1);
    return answer;
  }

  selected(message) {
    const selected=this.selection;
    if (selected && this.current(selected.generation) && !selected.doc.isClosed && this.allowed(selected.doc.uri) &&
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
      if (!await this.authorized(selected.doc.uri)) return {status:'outside'};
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
      else if (op==='listFiles') answer=await this.list();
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
