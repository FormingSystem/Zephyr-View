'use strict';

const {supports_source}=require('./sourceDocument');

/** Resolve a validated call-site token through the window's C/C++ language service. */
class studio_definitions {
  constructor(api,host) {
    this.api=api;this.host=host;this.serial=0;this.history=[];
  }

  current(query) {
    const {host}=this;
    return query===this.query && host.active && !host.disposed && this.api.workspace.isTrusted &&
      host.request===query.ticket && host.document===query.doc && query.doc.version===query.version;
  }

  async find({uri,version,line,name,column}) {
    const {host,api}=this, doc=host.document, graph=host.snapshot?.graph;
    this.query=undefined;
    if (!api.workspace.isTrusted || !doc || doc.version!==version || doc.uri.toString()!==uri ||
        !graph || host.snapshot.issue || host.snapshot.version!==version || !Number.isInteger(column) ||
        !graph.calls.some(site=>site.direction!=='indirect' && site.line===line &&
          (site.lookupName || site.operation)===name && site.column===column)) return;
    const query=this.query={doc,version,line,column,ticket:host.request,id:++this.serial};
    let results;
    try {
      results=await api.commands.executeCommand('vscode.executeDefinitionProvider',doc.uri,new api.Position(line-1,column));
    } catch {results=[];}
    if (!this.current(query)) return;
    const unique=new Map();
    for (const result of results || []) {
      const target=result.targetUri || result.uri, range=result.targetSelectionRange || result.range || result.targetRange;
      if (target?.scheme!==doc.uri.scheme || target.authority!==doc.uri.authority || !range) continue;
      const row=range.start.line+1;
      const column=range.start.character+1;
      unique.set(JSON.stringify([target.toString(),row,column]),{uri:target,line:row,column});
    }
    query.targets=[...unique.values()];
    if (query.targets.length===1) return this.select(query.id,0);
    return host.panel.webview.postMessage({type:'projectDefinitions',id:query.id,name,
      files:query.targets.map(({uri,line,column},index)=>({uri:index,label:api.workspace.asRelativePath(uri,false)+' · L'+line+':'+column}))});
  }

  async select(id,index) {
    const query=this.query;
    if (!query || query.id!==id || !this.current(query) || !Number.isSafeInteger(index)) return;
    const selected=query.targets[index];
    if (!selected) return;
    const document=await this.api.workspace.openTextDocument(selected.uri);
    if (!this.current(query)) return;
    this.query=undefined;
    if (!supports_source(document)) {
      const selection=document.lineAt(Math.min(selected.line,document.lineCount)-1).range;
      return this.api.window.showTextDocument(document,{selection,preview:true,viewColumn:this.api.ViewColumn.Beside});
    }
    this.history.push({uri:query.doc.uri,line:query.line,column:query.column});
    if (this.history.length>40) this.history.shift();
    return this.host.reveal_document(document,selected.line,false,selected.column-1);
  }

  async back() {
    const last=this.history.at(-1), ticket=this.host.request;
    if (!last) return;
    const doc=await this.api.workspace.openTextDocument(last.uri);
    if (ticket!==this.host.request || this.host.disposed || !this.host.active) return;
    this.history.pop();
    return this.host.reveal_document(doc,last.line,false,last.column);
  }
}

module.exports={studio_definitions};
