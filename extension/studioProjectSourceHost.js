'use strict';

const path = require('node:path');
const vscode = require('vscode');
const {pickFile,resolveDirectory} = require('./fileDialogs');
const {studio_header_graph} = require('./studioHeaderGraph');
const {studio_source_buffers,show_source_selection} = require('./studioSourceBuffer');
const {studio_definitions} = require('./studioDefinitions');
const {studio_call_hierarchy} = require('./studioCallHierarchy');
const {studio_file_search}=require('./studioFileSearch');
const {studio_project_files} = require('./studioProjectFiles');
const {studio_native_editors} = require('./studioNativeEditors');
const {document_outline}=require('./studioDocumentOutline');
const {containingCheckout} = require('./checkout');
const {resolve_uri}=require('./sourceHeaderDiscovery');
const {export_class_diagram} = require('./studioClassExport');
const {bounded_source_text,read_source_document,source_suffixes,supports_source,contains_uri} = require('./sourceDocument');

const t = (zh,en) => vscode.env.language.startsWith('zh') ? zh : en;

function breakpoints_at(document) {
  return vscode.debug.breakpoints.filter(point => point instanceof vscode.SourceBreakpoint &&
    point.location.uri.toString() === document.uri.toString());
}

/** Bind the studio source browser to documents explicitly opened in this window. */
class studio_project_sources {
  constructor(panel, design, target, sessions, options={}) {
    this.panel=panel;
    this.design=design;
    this.target=target;
    this.folder=options.folder || vscode.workspace.getWorkspaceFolder?.(design.uri) || target.folder();
    this.application=options.application;
    this.initial_source=options.initial_source;
    this.initial_source_explicit=options.initial_source_explicit;
    this.catalog=new studio_project_files(vscode,()=>this.file_roots());
    this.file_search=new studio_file_search(this.catalog,uri=>vscode.workspace.asRelativePath(uri,false),
      ()=>vscode.window.visibleTextEditors.map(editor=>editor.document.uri));
    let design_key=design.uri;
    // Starting a debugger saves an associated untitled document and reopens its custom editor as a file.
    if (design_key.scheme==='untitled' && design_key.path.startsWith('/') && this.folder &&
        (!design_key.authority || design_key.authority===this.folder.uri.authority)) {
      const saved=this.folder.uri.with({path:design_key.path,query:'',fragment:''});
      if (contains_uri(this.folder.uri,saved)) design_key=saved;
    }
    this.session=sessions?.attach(this.folder?.uri,design_key);
    this.request=0;
    this.listeners=[];
    this.headers=new studio_header_graph(vscode,()=>this.schedule(),{unlimited:!!options.native});
    this.buffers=new studio_source_buffers(vscode,message=>panel.webview.postMessage(message));
    this.definitions=new studio_definitions(vscode,this);
    this.hierarchy=new studio_call_hierarchy(vscode,this);
    if (options.native) this.native=new studio_native_editors(vscode,panel,
      editor=>this.follow_editor(editor),editor=>this.cursor(editor));
    panel.onDidDispose(()=>this.dispose());
  }

  listen() {
    if (this.listeners.length) return;
    const {workspace,debug} = vscode;
    this.listeners.push(
      workspace.onDidChangeTextDocument(e=>{
        if (e.contentChanges.length) {
          this.refresh_reader(e.document);
          this.hierarchy.changed(e.document.uri);
        }
        if (this.active && e.contentChanges.length && this.affects(e.document)) this.schedule(e.document!==this.document);
      }),
      workspace.onDidSaveTextDocument(d=>{
        this.refresh_reader(d);
        if (this.active && this.affects(d)) this.schedule(d!==this.document);
      }),
      workspace.onDidCloseTextDocument(d=>{
        if (this.linked_source?.doc===d) this.close_linked_source();
        if (this.buffers.document(d.uri.toString())===d) {
          this.buffers.notify(d,{issue:'unavailable'});
          this.buffers.release(d.uri.toString());
        }
        if (d!==this.document) {if (this.active && this.headers.affects(d.uri)) this.schedule();return;}
        this.headers.reset();
        this.document=this.snapshot=this.localSnapshot=undefined; this.render();
      }),
      debug.onDidChangeBreakpoints(()=>{this.render(false);this.post_linked_source();})
    );
    const refresh=()=>{if (this.active) this.schedule();};
    if (this.target.onDidRefreshTarget) this.listeners.push(this.target.onDidRefreshTarget(refresh));
    if (workspace.onDidChangeConfiguration) this.listeners.push(workspace.onDidChangeConfiguration(e=>{
      if (e.affectsConfiguration('zephyrWorkbench',this.folder?.uri)) refresh();
    }));
  }

  async handle(message) {
    if (this.disposed) return;
    if (message.op==='remember') return this.remember(message);
    if (['bufferChange','bufferSave'].includes(message.op)) return this.buffers.handle(message);
    if (message.op==='leave') {
      this.hierarchy.close();
      this.session?.update({open:false});
      this.active=false;++this.request;this.choices=this.location=this.editing_header=this.linked_source=undefined;
      this.headers.reset();return;
    }
    if (!this.panel.visible) return;
    if (message.op==='enter') {
      this.listen(); this.active=true;
      this.session?.update({open:true});
      const initial=this.initial_source;
      this.initial_source=undefined;
      if (initial && (this.initial_source_explicit || contains_uri(this.application_root(),initial.document.uri)) &&
          await this.focus_editor(initial)) return;
      if (!this.document) return this.select(false);
      return this.render();
    }
    if (!this.active) return;
    if (this.native && message.op==='openPath') return this.select(this.resolve_path(message.path),true,message.request);
    if (message.op==='hierarchyPrepare') return this.hierarchy.prepare(message);
    if (message.op==='hierarchyExpand') return this.hierarchy.expand(message);
    if (message.op==='hierarchyReveal') return this.hierarchy.reveal(message);
    if (message.op==='hierarchyClose') return this.hierarchy.close();
    if (message.op==='definition') return this.definitions.find(message);
    if (message.op==='chooseDefinition') return this.definitions.select(message.id,message.index);
    if (message.op==='backDefinition') return this.definitions.back();
    if (message.op==='bufferEnter') {
      const doc=this.resolve_document(message);
      if (doc && this.buffers.bind(doc)) {
        if (doc!==this.document && !message.hierarchyNavigation) this.editing_header={doc,root:this.document};
        return this.buffers.notify(doc,{request:message.request});
      }
      return this.panel.webview.postMessage({type:'projectBuffer',uri:message.uri,request:message.request,issue:'unavailable'});
    }
    if (message.op==='leaveHeader' || message.op==='revealHeader') {
      this.hierarchy.cancel_navigation();
      if (message.op==='revealHeader') return this.reveal_header(message);
      this.linked_source=this.editing_header=undefined;
      return this.headers.leave_header();
    }
    if (message.op==='list') {
      this.definitions.query=undefined;
      return this.list_files(message);
    }
    if (message.op==='pick' && this.choices?.has(message.uri))
      return this.select(this.choices.get(message.uri),true,this.native && message.request);
    if (message.op==='browse') return this.select(pickFile({defaultUri:this.application_root(),
      filters:this.native ? undefined : {'C / C++':source_suffixes}}),true,this.native && message.request);
    if (message.op==='exportClassDiagram') return this.export_diagram(message);
    if (message.op==='edit' || message.op==='breakpoint') return this.at_line(message);
  }

  export_diagram({uri,version,graphRevision}) {
    const doc=this.document, ticket=this.request;
    if (!doc) return;
    const current_graph=()=>{
      if (this.disposed || !this.active || ticket!==this.request || doc!==this.document ||
          doc.isClosed || doc.uri.toString()!==uri || doc.version!==version) return;
      const snapshot=this.snapshot;
      if (snapshot?.issue || snapshot?.version!==version || snapshot.graphRevision!==this.headers.revision) return;
      if (graphRevision!==undefined ? graphRevision===snapshot.graphRevision : !this.headers.lines?.size) return snapshot.graph.class_diagram;
    };
    return export_class_diagram(vscode,doc.uri,current_graph,t);
  }

  application_root() {
    if (this.application) return this.application;
    const folder=this.folder;
    if (!folder) return;
    const selection=this.target.selection;
    if (selection?.folder===folder.uri.toString() && selection.app) return resolveDirectory(folder.uri,selection.app);
    const preferred=vscode.workspace.getConfiguration('zephyrWorkbench',folder.uri).get('locations')?.application;
    return preferred ? resolveDirectory(folder.uri,preferred) : folder.uri;
  }

  file_roots() {
    if (this.application) return {project:this.folder?.uri,application:this.application};
    const uri=this.design.uri;
    const saved=['file','vscode-remote'].includes(uri.scheme);
    if (saved && !contains_uri(this.folder?.uri,uri)) return {project:vscode.Uri.joinPath(uri,'..')};
    return {project:this.folder?.uri,application:this.application_root()};
  }

  async default_uri() {
    const app=this.application_root();
    const designRoot=!this.native && ['file','vscode-remote'].includes(this.design.uri.scheme) ? vscode.Uri.joinPath(this.design.uri,'..') : undefined;
    const roots=new Map();
    for (const root of [designRoot,app]) {
      if (!root || (app && root.toString()!==app.toString() && contains_uri(root,app))) continue;
      roots.set(root.toString(),root);
    }
    const editors=[vscode.window.activeTextEditor,...vscode.window.visibleTextEditors];
    for (const root of roots.values()) {
      const visible=editors.find(editor=>supports_source(editor?.document) && contains_uri(root,editor.document.uri));
      if (visible) return visible.document.uri;
      for (const name of ['main.c','main.cpp','main.cc','main.cxx']) {
        const main=vscode.Uri.joinPath(root,'src',name);
        if ((await vscode.workspace.fs.stat(main).catch(()=>null))?.type & vscode.FileType.File) return main;
      }
    }
  }

  async list_files(message) {
    const ticket=this.request;
    this.choice_query=message;
    const page=await this.file_search.page(this.native?'project':'source',message).catch(()=>undefined);
    if (this.disposed || !this.active || ticket!==this.request || this.choice_query!==message) return;
    if (!page) return this.panel.webview.postMessage({type:'projectChoices',error:true,request:message.request});
    const session=message.session??message.request;
    if (!this.choices || session!==this.choice_session) {this.choice_session=session;this.choices=new Map();}
    const files=page.files.map(({uri,path})=>{
      this.choices.set(uri.toString(),uri);
      return {uri:uri.toString(),label:path};
    });
    return this.panel.webview.postMessage({type:'projectChoices',...page,files,request:message.request});
  }

  /** Try the application and the workspace for a typed relative path. Never guess between two files. */
  async resolve_path(value) {
    if (typeof value!=='string' || !value.trim()) return;
    const candidates=new Map();
    for (const base of [this.application_root(),...this.catalog.scope().roots]) {
      if (!base) continue;
      const uri=resolve_uri(base,value.trim().replaceAll('\\','/'));
      if (!uri || candidates.has(uri.toString()) || !await this.catalog.authorized(uri,'project').catch(()=>false)) continue;
      const stat=await vscode.workspace.fs.stat(uri).catch(()=>undefined);
      if (stat && (stat.type & vscode.FileType.File)) candidates.set(uri.toString(),uri);
    }
    if (candidates.size===1) return candidates.values().next().value;
    throw Error(candidates.size ? t('有多个同名文件，请从搜索结果选择完整路径。','Several files match. Choose a full path from the results.') :
      t('当前工程中找不到这个文本文件。','No text file at that path in this project.'));
  }

  async select(selected,checkProject=false,path_request) {
    const ticket=++this.request;
    let document;
    try {
      const uri=await (selected || this.default_uri());
      if (uri) {
        if (checkProject && !await this.catalog.authorized(uri,this.native?'project':'source'))
          throw Error(t('请选择当前工程中的文件。','Choose a file in this project.'));
        document=await vscode.workspace.openTextDocument(uri);
      } else if (checkProject) {
        if (path_request!==undefined && ticket===this.request && !this.disposed)
          await this.panel.webview.postMessage({type:'projectPathResult',request:path_request,ok:false,cancelled:true});
        return;
      }
    } catch (error) {
      if (ticket===this.request && this.active && !this.disposed) {
        const message=t('无法打开文件','Could not open file')+' · '+error.message;
        await this.panel.webview.postMessage(path_request===undefined ? {notice:message} :
          {type:'projectPathResult',request:path_request,ok:false,message});
      }
      return;
    }
    if (ticket!==this.request || !this.active || this.disposed) return;
    if (document && this.native) {
      const ok=await this.reveal_document(document);
      if (path_request!==undefined && ok) await this.panel.webview.postMessage({type:'projectPathResult',request:path_request,ok:true});
      return ok;
    }
    if (document && supports_source(document)) {
      if (document!==this.document) {
        this.hierarchy.close();
        this.linked_source=undefined;
        this.headers.reset();this.localSnapshot=this.snapshot=this.editing_header=undefined;
        this.definitions.history=[];
      }
      this.document=document;
    }
    return this.render();
  }

  affects(document) {return document===this.document || this.headers.affects(document.uri);}

  remember(message) {
    const entry=this.session?.read(), root=this.document;
    if (!entry?.token || !this.active || message.token!==entry.token || !this.can_restore(root?.uri) ||
        message.root!==root.uri.toString()) return;
    const header=this.headers.displayed?.doc || this.editing_header?.doc;
    const doc=message.file===root.uri.toString() ? root : header;
    if (!doc || doc.uri.toString()!==message.file || !Number.isSafeInteger(message.line)) return;
    const line=Math.max(1,Math.min(message.line,doc.lineCount));
    const tab=['paths','calls','signals','symbols','entries','class_diagram'].includes(message.tab)?message.tab:undefined;
    const anchor=doc!==root ? this.headers.displayed?.line ?? entry.view?.anchor : undefined;
    this.session.update({open:true,uri:root.uri,view:{root:message.root,file:message.file,line,anchor,tab,
      editing:message.editing===true,pane:message.pane==='source'?'source':'graph'}});
  }

  can_restore(uri) {
    return uri && this.folder && ['file','vscode-remote'].includes(uri.scheme) && contains_uri(this.folder.uri,uri);
  }

  async ready(local) {
    const entry=this.session?.read();
    const token=this.session?.handshake();
    if (entry) await this.panel.webview.postMessage({type:'projectViewSession',key:this.session.key,token});
    if (!this.active && !entry?.open) return;
    const ticket=this.request;
    if (!this.document && this.can_restore(entry?.uri)) {
      const doc=await vscode.workspace.openTextDocument(entry.uri).then(value=>value,()=>undefined);
      if (ticket!==this.request || this.disposed || entry.token!==token) return;
      if (supports_source(doc)) this.document=doc;
    }
    this.listen();this.active=true;
    const previous=entry?.view;
    // Local presentation may outlive the iframe. It cannot select a path or a different design.
    const view=previous || (local && this.session && local.key===this.session.key && local.root===this.document?.uri.toString() &&
      local?.file===local.root ? local : undefined);
    await this.panel.webview.postMessage({type:'openProjectSource',view});
    if (!this.document) return this.select(false);
    return this.render();
  }

  cursor(editor,stepRequest) {
    if (!this.active || this.disposed || ![this.document,this.linked_source?.doc,this.headers.displayed?.doc].includes(editor.document)) return;
    const {line,character}=editor.selection.active;
    void this.panel.webview.postMessage({type:'projectLocation',uri:editor.document.uri.toString(),line:line+1,column:character,
      ...(Number.isSafeInteger(stepRequest) && {stepRequest})});
  }

  /** An explicit editor-title action can originate outside the paired editor group. */
  async focus_editor(editor) {
    if (!this.native || !editor?.document || editor.document.isClosed) return false;
    const ticket=this.request;
    if (!await this.catalog.authorized(editor.document.uri,'project').catch(()=>false) || ticket!==this.request) return false;
    return this.reveal_document(editor.document,undefined,false,undefined,editor.selection);
  }

  async follow_editor(editor) {
    if (!this.active || this.disposed || editor.document===this.document ||
        this.headers.displayed?.doc===editor.document || this.linked_source?.doc===editor.document) return;
    const ticket=this.request;
    if (!await this.catalog.authorized(editor.document.uri,'project').catch(()=>false) ||
        this.disposed || ticket!==this.request || vscode.window.activeTextEditor!==editor || !this.native.owns(editor)) return;
    ++this.request;
    this.set_native_document(editor.document);
    await this.render();
    this.cursor(editor);
  }

  set_native_document(doc) {
    if (this.document!==doc) {
      this.hierarchy.close();
      this.headers.reset();
      this.definitions.query=undefined;
      this.localSnapshot=this.snapshot=this.linked_source=this.editing_header=undefined;
    }
    this.document=doc;
  }

  /** Follow a host-resolved design step or debugger frame in the same studio. */
  async reveal_document(document,line,edit=false,column,selection,{preserveFocus=false,stepRequest}={}) {
    if (this.disposed || !this.panel.visible || (!this.native && !supports_source(document))) return false;
    this.listen();this.active=true;
    const ticket=++this.request;
    if (this.native) {
      this.set_native_document(document);
      const editor=await this.show_native(document,line,column,ticket,selection,preserveFocus);
      if (!editor || this.disposed || ticket!==this.request) return false;
      await this.render();
      if (ticket===this.request && !this.disposed) this.cursor(editor,stepRequest);
      return true;
    }
    this.headers.reset();
    this.localSnapshot=this.snapshot=this.editing_header=undefined;
    this.linked_source=undefined;
    this.document=document;
    this.location={uri:document.uri.toString(),line:Math.max(1,Math.min(line || 1,document.lineCount)),edit};
    await this.panel.webview.postMessage({type:'openProjectSource'});
    await this.render();
    return true;
  }

  async show_native(doc,line,column,ticket=this.request,selection,preserveFocus=false) {
    let range=selection;
    if (Number.isSafeInteger(line)) {
      const pos=doc.validatePosition(new vscode.Position(Math.max(0,line-1),Math.max(0,column || 0)));
      range=new vscode.Range(pos,pos);
    }
    const editor=await this.native.show(doc,range,()=>!this.disposed && this.active && ticket===this.request,preserveFocus);
    if (editor && selection?.isReversed) editor.selection=selection;
    return editor;
  }

  schedule(dependencies=true) {
    this.headers.invalidate(dependencies);
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.render(),190);
  }

  async header_context() {
    const folder=this.folder, doc=this.document;
    const selection=this.target.selection;
    const selected=folder && selection?.folder===folder.uri.toString() && selection.source;
    const configured=folder?.uri.scheme==='file' && this.target.context ?
      require('./workspace').explicitSource(folder,this.target.context) :
      folder && vscode.workspace.getConfiguration('zephyrWorkbench',folder.uri).get('locations')?.ZEPHYR_BASE;
    const enclosing=doc.uri.scheme==='file' && await containingCheckout(path.dirname(doc.uri.fsPath));
    const zephyrBase=enclosing ? vscode.Uri.file(enclosing) : folder && (selected || configured) ?
      resolveDirectory(folder.uri,selected || configured) : undefined;
    return {folder,application:this.application_root(),build:folder && await this.target.buildDir?.(folder),zephyrBase};
  }

  async render(read=true) {
    if (!this.active || this.disposed) return;
    if (this.native && this.document && !supports_source(this.document)) {
      this.read_outline(this.document);
    } else if (this.document && read) {
      const doc=this.document;
      if (this.localSnapshot?.current!==doc.version || this.localSnapshot.dirty!==doc.isDirty)
        this.localSnapshot=read_source_document(doc,this.localSnapshot,{unlimited:!!this.native});
      const source=await this.headers.analyze(this.localSnapshot,doc,()=>this.header_context());
      if (!source || !this.active || this.disposed || doc!==this.document) return;
      if (source.issue && this.snapshot?.graph) source.graph=this.snapshot.graph;
      this.snapshot=source;
    }
    if (this.document && this.snapshot?.graphRevision!==this.headers.revision) return;
    const lines=this.document ? breakpoints_at(this.document).map(bp=>bp.location.range.start.line+1) : [];
    if (this.can_restore(this.document?.uri)) {
      const uri=this.document.uri, prior=this.session?.read();
      this.session?.update({open:true,uri,view:prior?.view?.root===uri.toString() ? prior.view : undefined});
    } else this.session?.update({open:true,uri:undefined,view:undefined});
    const headerVersions=Object.fromEntries([...this.headers.files].filter(([,header])=>header.version!==undefined)
      .map(([uri,header])=>[uri,header.version]));
    void this.panel.webview.postMessage({type:'projectSource', source:this.snapshot && {...this.snapshot,
      ...(this.native ? {text:undefined} : {}),headerVersions,displayPath:vscode.workspace.asRelativePath(this.document.uri,false)},breakpoints:lines,
      trusted:vscode.workspace.isTrusted,canReturn:this.definitions.history.length>0});
    if (read && this.location && this.snapshot?.uri===this.location.uri) {
      void this.panel.webview.postMessage({type:'projectLocation',...this.location});
      this.location=undefined;
    }
    if (!read) this.post_header();
  }

  read_outline(doc) {
    const {version}=doc, uri=doc.uri.toString();
    if (this.snapshot?.uri===uri && this.snapshot.current===version) {
      this.snapshot.dirty=doc.isDirty;
      this.snapshot.graphRevision=this.headers.revision;
      return;
    }
    const snapshot=this.snapshot={uri,name:path.posix.basename(doc.uri.path),current:version,
      dirty:doc.isDirty,issue:'unsupported',graphRevision:this.headers.revision};
    if (!vscode.workspace.isTrusted) return;
    void document_outline(vscode,doc).then(outline=>{
      if (!outline.length || this.disposed || !this.active || !this.panel.visible || this.document!==doc ||
          doc.isClosed || doc.version!==version || this.snapshot!==snapshot) return;
      snapshot.outline=outline;
      return this.render(false);
    });
  }

  async reveal_header({uri,version,graphRevision,file,line,navigationId}) {
    if (!this.document || this.snapshot?.issue || uri!==this.document.uri.toString() ||
        version!==this.document.version || graphRevision!==this.headers.revision ||
        this.snapshot?.graphRevision!==graphRevision || !Number.isSafeInteger(navigationId)) return;
    if (await this.headers.reveal(file,line,navigationId)) {
      this.linked_source=undefined;
      if (this.editing_header?.doc.uri.toString()!==file) this.editing_header=undefined;
      if (this.native) return this.show_native(this.headers.displayed.doc,line);
      this.post_header();
    }
  }

  post_header() {
    if (this.native) return;
    const current=this.headers.displayed;
    if (!current || current.doc.isClosed || current.version!==current.doc.version) return;
    const {doc,line,navigationId}=current;
    void this.panel.webview.postMessage({type:'projectHeader',rootUri:this.document.uri.toString(),
      graphRevision:this.headers.revision,navigationId,line,trusted:vscode.workspace.isTrusted,
      breakpoints:breakpoints_at(doc).map(bp=>bp.location.range.start.line+1),
      source:{uri:doc.uri.toString(),name:path.posix.basename(doc.uri.path),text:doc.getText(),current:doc.version,
        dirty:doc.isDirty,displayPath:vscode.workspace.asRelativePath(doc.uri,false)}});
  }

  /** A language-service location changes the reader while the original graph stays mounted. */
  reveal_hierarchy_document(doc,line,column,navigationId) {
    if (this.disposed || !this.active || !this.panel.visible || !this.document || !vscode.workspace.isTrusted ||
        !supports_source(doc) || doc.isClosed || !Number.isSafeInteger(navigationId)) return false;
    this.headers.leave_header();
    this.editing_header=undefined;
    this.linked_source={root:this.document,doc,line,column,navigationId};
    if (this.native) return this.show_native(doc,line,column);
    this.post_linked_source();
    return true;
  }

  refresh_reader(doc) {
    this.buffers.notify(doc);
    if (this.linked_source?.doc===doc) this.post_linked_source();
  }

  close_linked_source() {
    const {root,navigationId}=this.linked_source;
    this.linked_source=undefined;
    void this.panel.webview.postMessage({type:'projectHierarchySource',closed:true,rootUri:root.uri.toString(),navigationId});
  }

  post_linked_source() {
    if (this.native) return;
    const link=this.linked_source;
    if (!link || link.root!==this.document || !this.active || link.doc.isClosed || !vscode.workspace.isTrusted) return;
    const {doc,line,column,navigationId}=link;
    const text=bounded_source_text(doc);
    void this.panel.webview.postMessage({type:'projectHierarchySource',rootUri:link.root.uri.toString(),
      navigationId,line,column,trusted:true,breakpoints:breakpoints_at(doc).map(bp=>bp.location.range.start.line+1),
      source:{uri:doc.uri.toString(),name:path.posix.basename(doc.uri.path),displayPath:vscode.workspace.asRelativePath(doc.uri,false),
        current:doc.version,dirty:doc.isDirty,lineCount:doc.lineCount,issue:text===undefined?'size':undefined,text:text??''}});
  }

  resolve_document({uri,rootUri,graphRevision,hierarchyNavigation}) {
    let doc=this.document;
    if (hierarchyNavigation!==undefined) {
      const link=this.linked_source;
      if (link && link.root===doc && rootUri===doc.uri.toString() && hierarchyNavigation===link.navigationId &&
          uri===link.doc.uri.toString() && !link.doc.isClosed && vscode.workspace.isTrusted) return link.doc;
      return;
    }
    if (doc && uri!==doc.uri.toString()) {
      const pinned=this.editing_header;
      if (vscode.workspace.isTrusted && rootUri===doc.uri.toString() && pinned?.root===doc &&
          pinned.doc.uri.toString()===uri && !pinned.doc.isClosed) return pinned.doc;
      if (rootUri!==doc.uri.toString() || graphRevision!==this.headers.revision ||
          !vscode.workspace.isTrusted || this.headers.displayed?.version!==this.headers.displayed?.doc.version) return;
      doc=this.headers.displayed?.doc;
    }
    if (doc && doc.uri.toString()===uri && !doc.isClosed) return doc;
  }

  async at_line(message) {
    let {op,uri,version,line,column,liveBuffer}=message;
    const doc=this.resolve_document(message);
    if (!doc || !Number.isSafeInteger(line) || line<1) return;
    // Opening the native editor also provides access to a newer revision during conflict resolution.
    if (op==='edit' && liveBuffer && this.buffers.document(uri)===doc) line=Math.min(line,doc.lineCount);
    else if (doc.version!==version || line>doc.lineCount) return;
    const range=doc.lineAt(line-1).range;
    if (op==='edit') {
      if (this.native) return this.show_native(doc,line,column);
      const found=vscode.window.visibleTextEditors.find(editor=>editor.document===doc);
      const caret=Number.isSafeInteger(column) && column>=0 ? range.start.with(undefined,Math.min(column,range.end.character)) : undefined;
      return show_source_selection(vscode,doc,found?.viewColumn ?? vscode.ViewColumn.Beside,
        caret?new vscode.Range(caret,caret):range,liveBuffer ? message.selection : undefined);
    }
    if (!vscode.workspace.isTrusted || !['file','vscode-remote'].includes(doc.uri.scheme)) return;
    const existing=breakpoints_at(doc).filter(bp=>bp.location.range.start.line===line-1);
    if (existing.length) vscode.debug.removeBreakpoints(existing);
    else vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(doc.uri,range.start))]);
  }

  dispose() {
    this.disposed=true; ++this.request;
    this.native?.dispose();
    this.hierarchy.close();
    this.buffers.clear();
    this.headers.reset();
    clearTimeout(this.timer);
    this.listeners.splice(0).forEach(item=>item.dispose());
  }
}

module.exports={studio_project_sources};
