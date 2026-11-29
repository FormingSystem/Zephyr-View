'use strict';

const {createHash}=require('node:crypto');
const {inspect_buffer,max_bytes}=require('./liveSourceGraph');
const {contains_uri,bounded_source_text}=require('./sourceDocument');
const {database_entries,resolve_uri,uri_key}=require('./sourceHeaderDiscovery');

const file_limit=80, byte_limit=4*1024*1024, node_limit=2000;
const translation_unit=/\.(c|cc|cpp|cxx)$/i;
const source_glob='**/*.{c,cc,cpp,cxx,C,CC,CPP,CXX}';
const exclude='**/{.git,.west,.cache,.venv,node_modules,build,build-*,cmake-build-*,CMakeFiles}/**';
const fingerprint=text=>createHash('sha256').update(text).digest('hex');

/** 只采用归属于当前应用的编译数据库，过滤生成文件和工程授权边界之外的路径。 */
async function compiled_sources(api,application,build,catalog,current) {
  if (!build) return;
  const {cacheEntries}=require('./target');
  const cache_file=resolve_uri(build,'CMakeCache.txt');
  if ((await api.workspace.fs.stat(cache_file)).size>4*1024*1024) return;
  const {cache}=cacheEntries(Buffer.from(await api.workspace.fs.readFile(cache_file)).toString('utf8'));
  const owner=resolve_uri(build,cache.get('APPLICATION_SOURCE_DIR') || cache.get('CMAKE_HOME_DIRECTORY'));
  if (!owner || uri_key(owner)!==uri_key(application)) return;
  const entries=await database_entries(api,resolve_uri(build,'compile_commands.json'),()=>!current());
  if (!entries.length) return;
  const files=new Map(),scope=catalog.scope();
  for (const entry of entries) {
    if (typeof entry?.directory!=='string' || typeof entry.file!=='string' || !translation_unit.test(entry.file)) continue;
    const uri=resolve_uri(resolve_uri(build,entry.directory),entry.file);
    if (uri && !contains_uri(build,uri) && catalog.root_for(uri,scope)) files.set(uri_key(uri),uri);
  }
  return [...files.values()].sort((a,b)=>Number(contains_uri(application,b))-Number(contains_uri(application,a)) ||
    a.path.localeCompare(b.path));
}

async function read_unit(api,uri) {
  const doc=api.workspace.textDocuments.find(item=>uri_key(item.uri)===uri_key(uri) && !item.isClosed);
  if (doc) return bounded_source_text(doc);
  const stat=await api.workspace.fs.stat(uri);
  if (stat.size>max_bytes || !(stat.type & api.FileType.File)) return;
  const bytes=await api.workspace.fs.readFile(uri);
  if (bytes.byteLength<=max_bytes) return Buffer.from(bytes).toString('utf8');
}

/** 将同一批文件的词法证据连接起来。导航句柄仅在当前索引版本内有效。 */
function build_project_flow(files) {
  const functions=[],entries=[],locations=new Map(),by_name=new Map(),channels=new Map();
  let omitted=0;
  function location(file,row) {
    const id=locations.size+1;
    locations.set(id,{file,row,line:row.line,column:row.column || 0});
    return {id,uri:file.uri.toString(),path:file.path,line:row.line,column:row.column || 0};
  }
  for (const file of files) {
    const owners=new Map();
    for (const symbol of file.graph.symbols.filter(row=>row.kind==='function')) {
      if (locations.size>=node_limit) {omitted++;continue;}
      const fn={...location(file,symbol),name:symbol.name,end:symbol.endLine,
        file_local:symbol.file_local,conditional:!!symbol.conditional,calls:[]};
      owners.set(symbol.id,fn);functions.push(fn);
      if (!by_name.has(fn.name)) by_name.set(fn.name,[]);
      by_name.get(fn.name).push(fn);
    }
    for (const entry of file.graph.entries) {
      if (locations.size>=node_limit) {omitted++;continue;}
      entries.push({...location(file,entry),name:entry.source.name,target:entry.destination.name,api:entry.operation});
    }
    const sites=[...file.graph.calls,...file.graph.signals,...file.graph.macroSites].sort((a,b)=>a.line-b.line || a.column-b.column);
    for (const site of sites) {
      const incoming=site.direction==='in';
      const owner=owners.get((incoming?site.destination:site.source).id);
      if (!owner || locations.size>=node_limit) {omitted++;continue;}
      owner.calls.push({...location(file,site),name:site.operation,args:site.arguments,direction:site.direction,
        conditional:site.conditional,lookup:site.direction==='call' && !site.lookupName,
        object:['in','out','access'].includes(site.direction)?(incoming?site.source:site.destination).name:undefined});
      record_queue(channels,file,site,owner);
    }
    omitted+=file.graph.omitted;
  }
  function matches(name,uri) {
    const named=by_name.get(name) || [];
    const local=named.filter(fn=>fn.uri===uri);
    return (local.length?local:named.filter(fn=>!fn.file_local)).map(fn=>fn.id);
  }
  for (const entry of entries) entry.targets=matches(entry.target,entry.uri);
  for (const fn of functions) for (const call of fn.calls) if (call.lookup) call.targets=matches(call.name,fn.uri);
  const queues=[...channels.values()].filter(q=>q.senders.size && q.receivers.size)
    .map(q=>({...q,senders:[...q.senders],receivers:[...q.receivers]}));
  return {functions,entries,locations,omitted,queues};
}

/** 只连接同一已识别声明的 get/put。不同翻译单元的同名变量不构成对象身份证据。 */
function record_queue(channels,file,site,owner) {
  if (site.conditional || !['k_msgq_put','k_msgq_get'].includes(site.operation)) return;
  const input=site.direction==='in',object=input?site.source:site.destination;
  if (object.kind!=='object' || object.conditional) return;
  const key=JSON.stringify([file.uri.toString(),object.line,object.name]);
  if (!channels.has(key)) channels.set(key,{name:object.name,path:file.path,line:object.line,senders:new Set(),receivers:new Set()});
  channels.get(key)[input?'receivers':'senders'].add(owner.id);
}

function matching_sites(graph,row) {
  if (row.kind==='function') return graph.symbols.filter(fn=>fn.kind==='function' && fn.name===row.name && fn.signature===row.signature);
  if (row.arguments?.length>=240) return [];
  const rows=row.direction==='entry'?graph.entries:row.direction==='unexpanded'?graph.macroSites:
    ['out','in','access'].includes(row.direction)?graph.signals:graph.calls;
  return rows.filter(site=>site.direction===row.direction && site.operation===row.operation &&
    site.source.name===row.source.name && site.destination.name===row.destination.name && site.arguments===row.arguments);
}

class studio_project_flow {
  constructor(api,{application,folder,target,sources,send}) {
    Object.assign(this,{api,application,folder,target,sources,send});
    this.serial=0;this.cache=new Map();this.listeners=[];
  }

  listen() {
    if (this.listeners.length) return;
    const {workspace,RelativePattern}=this.api;
    const changed=uri=>{
      if (!translation_unit.test(uri.path)) return;
      if (contains_uri(this.application,uri) || this.cache.has(uri_key(uri))) this.schedule();
    };
    this.listeners.push(workspace.onDidChangeTextDocument(event=>{if (event.contentChanges.length) changed(event.document.uri);}));
    for (const root of this.sources.catalog.scope().roots) {
      const watcher=workspace.createFileSystemWatcher(new RelativePattern(root,source_glob));
      watcher.onDidChange(changed);watcher.onDidDelete(changed);watcher.onDidCreate(changed);
      this.listeners.push(watcher);
    }
    if (this.target.onDidRefreshTarget) this.listeners.push(this.target.onDidRefreshTarget(()=>this.schedule()));
  }

  schedule() {
    ++this.serial;clearTimeout(this.timer);
    this.timer=setTimeout(()=>this.refresh(),220);
  }

  async refresh() {
    clearTimeout(this.timer);
    const revision=++this.serial,current=()=>revision===this.serial && !this.disposed;
    if (!this.api.workspace.isTrusted) return this.send({type:'projectFlow',status:'restricted'});
    this.listen();
    try {
      const build=await this.target.buildDir?.(this.folder);
      let uris=await compiled_sources(this.api,this.application,build,this.sources.catalog,current).catch(()=>undefined);
      const mode=uris?'database':'application';
      if (!uris) uris=await this.api.workspace.findFiles(new this.api.RelativePattern(this.application,source_glob),exclude,file_limit+1);
      if (!current()) return;
      const result=await this.scan(uris,current);
      if (!result || !current()) return;
      const {locations,...view}=build_project_flow(result.files);
      this.previous={revision:this.revision,locations:this.locations};
      this.locations=locations;this.revision=revision;
      this.send({type:'projectFlow',status:'ready',revision,mode,scanned:result.files.length,
        file_limit,skipped:result.skipped,truncated:uris.length>file_limit,stale:result.stale,...view});
    } catch {
      if (current()) this.send({type:'projectFlow',status:'error'});
    }
  }

  async scan(uris,current) {
    const files=[],cache=new Map();
    let skipped=0,stale=0,total=0;
    for (const uri of uris.slice(0,file_limit)) {
      if (!current()) return;
      try {
        if (!await this.sources.catalog.authorized(uri)) {skipped++;continue;}
        const key=uri_key(uri),text=await read_unit(this.api,uri);
        if (text===undefined || (total+=Buffer.byteLength(text))>byte_limit) {skipped++;continue;}
        const digest=fingerprint(text);
        let file=this.cache.get(key);
        if (file?.digest!==digest) {
          const {graph}=inspect_buffer(uri.path,text);
          if (graph) file={uri,path:this.api.workspace.asRelativePath(uri,false),digest,graph};
          else stale++;
        }
        if (file) {files.push(file);cache.set(key,file);} else skipped++;
      } catch {skipped++;}
    }
    if (current()) this.cache=cache;
    return {files,skipped,stale};
  }

  async reveal({revision,id}) {
    if (!this.api.workspace.isTrusted || this.disposed || !Number.isSafeInteger(revision) || !Number.isSafeInteger(id)) return;
    const latest=this.navigation=Symbol();
    const source_request=this.sources.request;
    const locations=revision===this.revision?this.locations:revision===this.previous?.revision?this.previous.locations:undefined;
    const loc=locations?.get(id);
    if (!loc) {this.send({type:'projectFlow',status:'stale'});return;}
    if (!await this.sources.catalog.authorized(loc.file.uri)) return;
    const doc=await this.api.workspace.openTextDocument(loc.file.uri);
    if (latest!==this.navigation || this.disposed || source_request!==this.sources.request) return;
    const text=bounded_source_text(doc);
    let row=loc.row;
    if (text===undefined || fingerprint(text)!==loc.file.digest) {
      const graph=text!==undefined && inspect_buffer(loc.file.uri.path,text).graph;
      const old=matching_sites(loc.file.graph,row),matches=graph && matching_sites(graph,row);
      if (old.length!==1 || matches?.length!==1 || graph.omitted || loc.file.graph.omitted) {
        this.send({type:'projectFlow',status:'stale'});return;
      }
      row=matches[0];
    }
    return this.sources.reveal_document(doc,row.line,false,row.column || 0);
  }

  dispose() {
    this.disposed=true;++this.serial;clearTimeout(this.timer);
    this.listeners.splice(0).forEach(item=>item.dispose());this.cache.clear();this.locations?.clear();
  }
}

module.exports={studio_project_flow,build_project_flow};
