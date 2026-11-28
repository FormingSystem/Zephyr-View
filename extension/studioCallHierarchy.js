'use strict';

const {source_pattern,supports_source}=require('./sourceDocument');

const directions=new Map([
  ['incoming','vscode.provideIncomingCalls'],
  ['outgoing','vscode.provideOutgoingCalls']
]);

function valid_position(point) {
  return Number.isSafeInteger(point?.line) && point.line>=0 &&
    Number.isSafeInteger(point.character) && point.character>=0;
}

/** Keep provider-owned CallHierarchyItems (including adapter-specific identity) on the host. */
class hierarchy_items {
  constructor(workspace,root) {
    this.workspace=workspace;
    this.root=root;
    this.ids=new Map();
    this.locations=new Map();
    this.files=new Set([root.toString()]);
  }

  location(uri,point,item) {
    if (!uri || uri.scheme!==this.root.scheme || uri.authority!==this.root.authority || !valid_position(point)) return;
    const file=uri.toString();
    const key=JSON.stringify([file,point.line,point.character,item?.name,item?.kind]);
    const cached=this.ids.get(key);
    if (cached) return this.locations.get(cached).view;
    const id=this.locations.size+1;
    const view={id,uri:file,path:this.workspace.asRelativePath(uri,false),line:point.line+1,column:point.character};
    if (item) Object.assign(view,{name:item.name,detail:item.detail || ''});
    this.ids.set(key,id);
    this.files.add(file);
    this.locations.set(id,{uri,point,item,view});
    return view;
  }

  node(item) {
    if (typeof item?.name==='string') return this.location(item.uri,item.selectionRange?.start,item);
  }

  edges(parent,incoming,calls) {
    const grouped=new Map();
    for (const call of calls || []) {
      const related=incoming ? call.from : call.to;
      const item=this.node(related);
      if (!item) continue;
      if (!grouped.has(item.id)) grouped.set(item.id,{item,sites:new Map()});
      const sites=grouped.get(item.id).sites;
      const caller=incoming ? related.uri : parent.uri;
      for (const range of call.fromRanges || []) {
        const site=this.location(caller,range?.start);
        if (site) sites.set(site.id,site);
      }
    }
    return Array.from(grouped.values(),({item,sites})=>({item,sites:[...sites.values()]}));
  }
}

/** Serve a lazily expanded, versioned project tree for one studio editor. */
class studio_call_hierarchy {
  constructor(api,host) {
    this.api=api;this.host=host;this.serial=0;
  }

  post(kind,fields) {
    return this.host.panel.webview.postMessage({type:'projectHierarchy',kind,...fields});
  }

  current(tree) {
    const {host}=this;
    return tree && this.tree===tree && host.active && !host.disposed && this.api.workspace.isTrusted &&
      tree.doc===host.document && !tree.doc.isClosed && tree.doc.version===tree.version;
  }

  close() {
    this.tree=undefined;
    this.watcher?.dispose();this.watcher=undefined;
  }

  cancel_navigation() {if (this.tree) this.tree.navigation=undefined;}

  changed(uri) {
    const tree=this.tree;
    if (!tree) return;
    const file=uri.toString();
    if (!tree.items.files.has(file)) {
      for (const pending of tree.pending) pending.add(file);
      return;
    }
    this.close();
    this.post('invalidated',{session:tree.session,request:tree.request,status:'stale'});
  }

  watch_workspace() {
    const {workspace,RelativePattern}=this.api;
    if (!this.host.folder || !workspace.createFileSystemWatcher) return;
    this.watcher=workspace.createFileSystemWatcher(new RelativePattern(this.host.folder,source_pattern));
    this.watcher.onDidChange(uri=>this.changed(uri));
    this.watcher.onDidDelete(uri=>this.changed(uri));
  }

  /** Catch changes to newly discovered documents while the language service was answering. */
  async query(tree,command,...args) {
    const changed=new Set();
    tree.pending.add(changed);
    try {
      const result=await this.api.commands.executeCommand(command,...args);
      return {result,changed};
    } finally {tree.pending.delete(changed);}
  }

  valid_result(tree,changed) {
    if (!this.current(tree)) return false;
    for (const file of changed) {
      if (tree.items.files.has(file)) {this.changed(file);return false;}
    }
    return true;
  }

  async prepare({uri,version,symbol,request}) {
    if (!Number.isSafeInteger(request)) return;
    this.close();
    const {host,api}=this,doc=host.document,session=++this.serial;
    const reply=(status,items=[])=>this.post('roots',{request,session,status,items});
    if (!api.workspace.isTrusted) return reply('restricted');
    if (!doc || doc.uri.toString()!==uri || doc.version!==version || host.snapshot?.version!==version ||
        host.snapshot.issue || doc.isClosed || !['file','vscode-remote'].includes(doc.uri.scheme)) return reply('stale');
    const fn=host.snapshot.graph?.symbols.find(entry=>entry.id===symbol && entry.kind==='function');
    if (!fn || !Number.isInteger(fn.column)) return reply('unavailable');
    const tree=this.tree={doc,version,session,request,
      items:new hierarchy_items(api.workspace,doc.uri),branches:new Map(),pending:new Set()};
    this.watch_workspace();
    try {
      const position=new api.Position(fn.line-1,fn.column);
      const {result,changed}=await this.query(tree,'vscode.prepareCallHierarchy',doc.uri,position);
      if (!this.current(tree)) return;
      const items=new Set((result || []).map(item=>tree.items.node(item)).filter(Boolean));
      if (this.valid_result(tree,changed)) return reply(items.size ? 'ok' : 'unavailable',[...items]);
    } catch {
      if (this.current(tree)) return reply('error');
    }
  }

  async read_branch(tree,item,direction) {
    const {result,changed}=await this.query(tree,directions.get(direction),item);
    if (!this.current(tree)) return;
    const edges=tree.items.edges(item,direction==='incoming',result);
    if (this.valid_result(tree,changed)) return edges;
  }

  async expand({session,id,direction,request}) {
    const tree=this.tree;
    if (!this.current(tree) || tree.session!==session || !Number.isSafeInteger(request) || !directions.has(direction)) return;
    const item=tree.items.locations.get(id)?.item;
    if (!item) return;
    const key=id+':'+direction;
    const reply=(status,edges=[])=>this.post('children',{session,id,direction,request,status,edges});
    try {
      if (!tree.branches.has(key)) tree.branches.set(key,this.read_branch(tree,item,direction));
      const edges=await tree.branches.get(key);
      if (this.current(tree) && edges) return reply('ok',edges);
    } catch {
      tree.branches.delete(key);
      if (this.current(tree)) return reply('error');
    }
  }

  async reveal({session,id,navigationId}) {
    const tree=this.tree;
    if (!this.current(tree) || tree.session!==session || !Number.isSafeInteger(navigationId)) return;
    const location=tree.items.locations.get(id);
    if (!location) return;
    const navigation=tree.navigation=Symbol();
    const current=()=>this.current(tree) && tree.navigation===navigation;
    const fail=status=>this.post('reveal',{session,navigationId,status});
    try {
      const doc=await this.api.workspace.openTextDocument(location.uri);
      if (!current()) return;
      if (!supports_source(doc) || doc.isClosed) return fail('error');
      const {line,character}=location.point;
      if (line>=doc.lineCount || character>doc.lineAt(line).text.length) {
        this.changed(location.uri);
        return;
      }
      await this.host.reveal_hierarchy_document(doc,line+1,character,navigationId);
    } catch {
      if (current()) return fail('error');
    }
  }
}

module.exports={studio_call_hierarchy};
