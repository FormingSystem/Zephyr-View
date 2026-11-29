'use strict';

const {cacheEntries}=require('./cmake_cache');
const {createHash}=require('node:crypto');
const {inspect_buffer}=require('./liveSourceGraph');
const {contains_uri,source_pattern,supports_source}=require('./sourceDocument');
const {studio_index_cache}=require('./studio_index_cache');
const {database_entries,resolve_uri,uri_key,object_output,direct_includes}=require('./sourceHeaderDiscovery');

const translation_unit=/\.(c|cc|cpp|cxx)$/i;
const header_glob='**/*.{h,hh,hpp,hxx,ipp,inl,tcc,H,HH,HPP,HXX,IPP,INL,TCC}';
const exclude='**/{.git,.west,.cache,.venv,node_modules,build,build-*,cmake-build-*,CMakeFiles}/**';
const fingerprint=text=>createHash('sha256').update(text).digest('hex');

/** 只采用归属于当前应用的编译数据库，过滤生成文件和工程授权边界之外的路径。 */
async function compiled_sources(api,application,build,catalog,current,allow_domains=true) {
  if (!build) return;
  const cache_file=resolve_uri(build,'CMakeCache.txt');
  const {cache}=cacheEntries(Buffer.from(await api.workspace.fs.readFile(cache_file)).toString('utf8'));
  if (allow_domains && cache.get('CMAKE_PROJECT_NAME')==='sysbuild_toplevel') {
    const text=Buffer.from(await api.workspace.fs.readFile(resolve_uri(build,'domains.yaml'))).toString('utf8');
    const system=require('./sysbuild').imageDomains(text,build.fsPath);
    if (!system) return;
    const domains=[system.main,...system.domains.filter(domain=>domain!==system.main)];
    for (const domain of domains) {
      if (!current()) return;
      const child=resolve_uri(build,domain.dir);
      if (!contains_uri(build,child)) continue;
      const compiled=await compiled_sources(api,application,child,catalog,current,false).catch(()=>undefined);
      if (compiled) return compiled;
    }
    return;
  }
  const owner=resolve_uri(build,cache.get('APPLICATION_SOURCE_DIR') || cache.get('CMAKE_HOME_DIRECTORY'));
  if (!owner || uri_key(owner)!==uri_key(application)) return;
  const entries=await database_entries(api,resolve_uri(build,'compile_commands.json'),()=>!current(),true);
  if (!entries.length) return;
  const files=new Map(),dependencies=new Map(),scope=catalog.scope();
  const app_objects=resolve_uri(build,'CMakeFiles/app.dir');
  for (const entry of entries) {
    if (typeof entry?.directory!=='string' || typeof entry.file!=='string' || !translation_unit.test(entry.file)) continue;
    const directory=resolve_uri(build,entry.directory),uri=resolve_uri(directory,entry.file);
    if (!uri || contains_uri(build,uri) || !catalog.root_for(uri,scope)) continue;
    const key=uri_key(uri);
    if (files.has(key)) continue;
    const output=resolve_uri(directory,object_output(entry,directory));
    if (contains_uri(application,uri) || (output && contains_uri(app_objects,output))) {
      files.set(key,uri);dependencies.delete(key);
    } else dependencies.set(key,uri);
  }
  const sorted=map=>[...map.values()].sort((a,b)=>a.path.localeCompare(b.path));
  return {application:sorted(files),dependencies:sorted(dependencies)};
}

/** 将同一批文件的词法证据连接起来。导航句柄仅在当前索引版本内有效。 */
function build_project_flow(files) {
  const functions=[],entries=[],objects=[],locations=new Map(),by_name=new Map(),channels=new Map();
  const included=new Map();
  let omitted=0;
  function location(file,row) {
    const id=locations.size+1;
    locations.set(id,{file,row,line:row.line,column:row.column || 0});
    return {id,uri:file.uri.toString(),path:file.path,line:row.line,column:row.column || 0};
  }
  for (const file of files) {
    const directory=resolve_uri(file.uri,'..');
    const direct=(file.graph.includes || []).filter(row=>row.quoted && !row.conditional)
      .map(row=>resolve_uri(directory,row.name)).filter(Boolean);
    included.set(file.uri.toString(),new Set(direct.map(uri_key)));
    const owners=new Map();
    for (const symbol of file.graph.symbols.filter(row=>row.kind==='function')) {
      const fn={...location(file,symbol),name:symbol.name,end:symbol.endLine,
        file_local:symbol.file_local,conditional:!!symbol.conditional,calls:[]};
      owners.set(symbol.id,fn);functions.push(fn);
      if (!by_name.has(fn.name)) by_name.set(fn.name,[]);
      by_name.get(fn.name).push(fn);
    }
    for (const entry of file.graph.entries) {
      entries.push({...location(file,entry),name:entry.source.name,target:entry.destination.name,api:entry.operation,conditional:entry.conditional});
    }
    for (const object of file.graph.symbols.filter(is_kernel_object)) {
      objects.push({...location(file,object),name:object.name,kind:object.kind,conditional:object.conditional});
    }
    const sites=[...file.graph.calls,...file.graph.signals,...file.graph.macroSites].sort((a,b)=>a.line-b.line || a.column-b.column);
    for (const site of sites) {
      const incoming=site.direction==='in';
      const owner=owners.get((incoming?site.destination:site.source).id);
      if (!owner) {omitted++;continue;}
      owner.calls.push({...location(file,site),name:site.operation,args:site.arguments,direction:site.direction,
        conditional:site.conditional,concurrency:site.concurrency,lookup:site.direction==='call' && !site.lookupName,
        object:['in','out','access'].includes(site.direction)?(incoming?site.source:site.destination).name:undefined});
      record_queue(channels,file,site,owner);
    }
    omitted+=file.graph.omitted;
  }
  function matches(name,uri) {
    const named=by_name.get(name) || [];
    const local=named.filter(fn=>fn.uri===uri);
    return (local.length?local:named.filter(fn=>!fn.file_local || included.get(uri)?.has(uri_key(locations.get(fn.id).file.uri)))).map(fn=>fn.id);
  }
  for (const entry of entries) entry.targets=matches(entry.target,entry.uri);
  for (const fn of functions) for (const call of fn.calls) if (call.lookup) call.targets=matches(call.name,fn.uri);
  const queues=[...channels.values()].filter(q=>q.senders.size && q.receivers.size)
    .map(q=>({...q,senders:[...q.senders],receivers:[...q.receivers]}));
  return {functions,entries,objects,locations,omitted,queues};
}

function is_kernel_object(row) {return /^(?:K_\w+_DEFINE|struct k_\w+)$/.test(row.kind);}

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
  if (is_kernel_object(row)) return graph.symbols.filter(object=>object.kind===row.kind && object.name===row.name);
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
    this.disk=new studio_index_cache(folder.uri,()=>api.workspace.isTrusted);
    this.dirty=new Set();
  }

  listen() {
    if (this.listeners.length) return;
    const {workspace,RelativePattern}=this.api;
    const changed=(uri,membership=false)=>{
      if (!supports_source({uri})) return;
      if (contains_uri(this.application,uri) || this.catalog?.keys.has(uri_key(uri))) this.schedule(membership?undefined:uri);
    };
    this.listeners.push(workspace.onDidChangeTextDocument(event=>{if (event.contentChanges.length) changed(event.document.uri);}));
    for (const listen of [workspace.onDidSaveTextDocument,workspace.onDidCloseTextDocument]) {
      if (listen) this.listeners.push(listen(doc=>changed(doc.uri)));
    }
    for (const root of this.sources.catalog.scope().roots) {
      const watcher=workspace.createFileSystemWatcher(new RelativePattern(root,source_pattern));
      watcher.onDidChange(changed);watcher.onDidDelete(uri=>changed(uri,true));watcher.onDidCreate(uri=>changed(uri,true));
      this.listeners.push(watcher);
    }
    if (this.target.onDidRefreshTarget) this.listeners.push(this.target.onDidRefreshTarget(()=>this.schedule()));
  }

  schedule(uri) {
    ++this.serial;clearTimeout(this.timer);
    if (uri) this.dirty.add(uri_key(uri));
    else this.catalog=undefined;
    this.timer=setTimeout(()=>this.refresh(this.include_dependencies,true),220);
  }

  watch_build(build) {
    const key=build && uri_key(build);
    if (this.build_key===key) return;
    this.build_watcher?.dispose();
    this.build_key=key;
    if (!build) return;
    const watcher=this.api.workspace.createFileSystemWatcher(new this.api.RelativePattern(build,'**/{compile_commands.json,CMakeCache.txt,domains.yaml}'));
    for (const listen of [watcher.onDidChange,watcher.onDidCreate,watcher.onDidDelete]) listen(()=>this.schedule());
    this.build_watcher=watcher;
  }

  async discover(current) {
    const build=await this.target.buildDir?.(this.folder);
    if (current()) this.watch_build(build);
    const compiled=await compiled_sources(this.api,this.application,build,this.sources.catalog,current).catch(()=>undefined);
    const pattern=compiled?header_glob:source_pattern;
    const found=await this.api.workspace.findFiles(new this.api.RelativePattern(this.application,pattern),exclude,Number.MAX_SAFE_INTEGER);
    const ordered=compiled?[...compiled.application,...found,...(this.include_dependencies?compiled.dependencies:[])]:found;
    const unique=new Map(ordered.filter(uri=>!contains_uri(build,uri)).map(uri=>[uri_key(uri),uri]));
    return {uris:[...unique.values()],keys:new Set(unique.keys()),mode:compiled?'database':'application',
      dependency_count:compiled?.dependencies.length || 0};
  }

  async refresh(include_dependencies=this.include_dependencies,incremental=false) {
    this.include_dependencies=include_dependencies===true;
    if (!incremental) this.catalog=undefined;
    clearTimeout(this.timer);
    const revision=++this.serial,current=()=>revision===this.serial && !this.disposed;
    if (!this.api.workspace.isTrusted) return this.send({type:'projectFlow',status:'restricted'});
    this.listen();
    try {
      const reuse=incremental && this.catalog;
      const catalog=reuse || await this.discover(current);
      if (!current()) return;
      const result=await this.scan(catalog.uris,current,reuse && this.dirty);
      if (!result || !current()) return;
      this.catalog=catalog;this.dirty.clear();
      const {files,...counts}=result;
      const {locations,...view}=build_project_flow(files);
      this.previous={revision:this.revision,locations:this.locations};
      this.locations=locations;this.revision=revision;
      this.send({type:'projectFlow',status:'ready',revision,mode:catalog.mode,scanned:files.length,
        dependency_count:catalog.dependency_count,include_dependencies:this.include_dependencies,...counts,...view});
    } catch {
      if (current()) this.send({type:'projectFlow',status:'error'});
    }
  }

  async index_file(uri,doc,previous,counts) {
    if (!await this.sources.catalog.authorized(uri)) return;
    const text=doc?doc.getText():Buffer.from(await this.api.workspace.fs.readFile(uri)).toString('utf8');
    const saved=!doc?.isDirty,digest=fingerprint(text);
    let graph=previous?.digest===digest?previous.graph:await this.disk.read(uri,digest);
    let stored=!!graph && (previous?.digest!==digest || previous.stored);
    if (graph) counts.reused++;
    else {
      counts.parsed++;
      graph=inspect_buffer(uri.path,text,{unlimited:true}).graph;
      if (!graph) return previous && {...previous,stale:true};
      graph.includes=direct_includes(text);
    }
    if (saved && !stored) stored=await this.disk.write(uri,digest,graph);
    return {uri,path:this.api.workspace.asRelativePath(uri,false),digest,graph,stored};
  }

  async scan(uris,current,dirty) {
    const files=[],cache=new Map(),counts={parsed:0,reused:0,skipped:0,stale:0};
    const open=new Map(this.api.workspace.textDocuments.filter(doc=>!doc.isClosed).map(doc=>[uri_key(doc.uri),doc]));
    for (const uri of uris) {
      if (!current()) return;
      try {
        const key=uri_key(uri);
        let file=this.cache.get(key);
        if (file && dirty && !dirty.has(key)) counts.reused++;
        else file=await this.index_file(uri,open.get(key),file,counts);
        if (file) {files.push(file);cache.set(key,file);if (file.stale) counts.stale++;}
        else counts.skipped++;
      } catch {counts.skipped++;}
    }
    if (current()) this.cache=cache;
    return {files,...counts};
  }

  async reveal({revision,id,op}) {
    if (!this.api.workspace.isTrusted || this.disposed || !Number.isSafeInteger(revision) || !Number.isSafeInteger(id)) return;
    const latest=this.navigation=Symbol();
    const source_request=this.sources.request;
    const locations=revision===this.revision?this.locations:revision===this.previous?.revision?this.previous.locations:undefined;
    const loc=locations?.get(id);
    if (!loc) {this.send({type:'projectFlow',status:'stale'});return;}
    if (!await this.sources.catalog.authorized(loc.file.uri)) return;
    const doc=await this.api.workspace.openTextDocument(loc.file.uri);
    if (latest!==this.navigation || this.disposed || source_request!==this.sources.request) return;
    const text=doc.getText();
    let row=loc.row;
    if (fingerprint(text)!==loc.file.digest) {
      const graph=inspect_buffer(loc.file.uri.path,text,{unlimited:true}).graph;
      const old=matching_sites(loc.file.graph,row),matches=graph && matching_sites(graph,row);
      if (old.length!==1 || matches?.length!==1 || graph.omitted || loc.file.graph.omitted) {
        this.send({type:'projectFlow',status:'stale'});return;
      }
      row=matches[0];
    }
    if (op!=='definition') return this.sources.reveal_document(doc,row.line,false,row.column || 0);
    if (row.direction!=='call') return;
    const version=doc.version;
    const opened=await this.sources.reveal_document(doc,row.line,false,row.column);
    if (opened && latest===this.navigation && !this.disposed && doc.version===version) {
      return this.sources.definitions.find({uri:doc.uri.toString(),version,line:row.line,
        column:row.column,name:row.lookupName || row.operation});
    }
  }

  dispose() {
    this.disposed=true;++this.serial;clearTimeout(this.timer);
    this.build_watcher?.dispose();
    this.listeners.splice(0).forEach(item=>item.dispose());this.cache.clear();this.locations?.clear();
  }
}

module.exports={studio_project_flow,build_project_flow};
