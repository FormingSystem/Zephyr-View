'use strict';

const {cacheEntries}=require('./cmake_cache');
const {createHash}=require('node:crypto');
const {setImmediate:yield_host}=require('node:timers/promises');
const {inspect_buffer}=require('./liveSourceGraph');
const {contains_uri,source_pattern,source_suffixes,supports_source}=require('./sourceDocument');
const {studio_index_cache}=require('./studio_index_cache');
const {StudioIndexWorker}=require('./studio_index_worker');
const {interrupt_config,bind_interrupts}=require('./studio_interrupts');
const {function_flow}=require('./source_control_flow');
const {image_macros,source_macros}=require('./studio_build_macros');
const {compiler_branches}=require('./compilerBranchEvidence');
const {check_translation_unit,checked_graph}=require('./compilerSyntax');
const {object_links,object_schema}=require('./source_object_index');
const {work_api,work_bindings}=require('./source_work_items');
const {studio_object_rename}=require('./studio_object_rename');
const {StudioObjectHighlights,object_range}=require('./studio_object_highlights');
const {linked_archive_symbols,attach_linked_archives}=require('./studio_linked_libraries');
const {database_entries,resolve_uri,uri_key,object_output,include_roots,search_candidates,build_defines}=require('./sourceHeaderDiscovery');

const translation_unit=/\.(c|cc|cpp|cxx)$/i;
const macro_header=/\.(h|hh|hpp|hxx|inl|ipp|tcc|tpp|inc|def)$/i;
const watch_sources='**/*.{'+[...source_suffixes,'inc','def'].flatMap(s=>[s,s.toUpperCase()]).join(',')+'}';
// A header can occur in several compilation contexts. Keep the strongest proven membership.
const membership={browsed:0,dependency:1,application:2};
const exclude='**/{.git,.west,.cache,.venv,node_modules,build,build-*,cmake-build-*,CMakeFiles}/**';
const rename_suffixes=[...source_suffixes,'s','asm','ld','lds','inc'];
const rename_pattern='**/*.{'+rename_suffixes.flatMap(s=>[s,s.toUpperCase()]).join(',')+'}';
const fingerprint=text=>createHash('sha256').update(text).digest('hex');

/** Resolve the image that actually belongs to the selected application, including a sysbuild child. */
async function application_image(api,application,build,current,allow_domains=true) {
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
      const image=await application_image(api,application,child,current,false).catch(()=>undefined);
      if (image) return image;
    }
    return;
  }
  const owner=resolve_uri(build,cache.get('APPLICATION_SOURCE_DIR') || cache.get('CMAKE_HOME_DIRECTORY'));
  if (owner && uri_key(owner)===uri_key(application)) return build;
}

/** Only admit compilation units inside the authorized source roots. */
async function compiled_sources(api,application,build,catalog,current,fresh) {
  if (!build) return;
  const entries=await database_entries(api,resolve_uri(build,'compile_commands.json'),()=>!current(),true,fresh);
  if (!entries.length) return;
  const files=new Map(),dependencies=new Map(),scope=catalog.scope(),contexts=new Map(),root_sets=new Map();
  const app_objects=resolve_uri(build,'CMakeFiles/app.dir'),defines=new Set(),macroEntries=new Map();
  let slice=Date.now();
  for (const entry of entries) {
    if (Date.now()-slice>=12) {
      await yield_host();
      if (!current()) return;
      slice=Date.now();
    }
    if (typeof entry?.directory!=='string' || typeof entry.file!=='string' || !translation_unit.test(entry.file)) continue;
    const directory=resolve_uri(build,entry.directory),uri=resolve_uri(directory,entry.file);
    if (!uri || contains_uri(build,uri) || !catalog.root_for(uri,scope)) continue;
    const key=uri_key(uri);
    if (!macroEntries.has(key)) macroEntries.set(key,[]);
    macroEntries.get(key).push(entry);
    for (const name of build_defines(entry,directory)) defines.add(name);
    const roots=include_roots(entry,directory) || {ambiguous:true,skipCurrent:true};
    const signature=JSON.stringify([roots.skipCurrent,...[roots.quote,roots.normal,roots.system].map(list=>list?.map(uri_key))]);
    if (!root_sets.has(signature)) root_sets.set(signature,roots);
    if (!contexts.has(key)) contexts.set(key,new Set());
    contexts.get(key).add(root_sets.get(signature));
    if (files.has(key)) continue;
    const output=resolve_uri(directory,object_output(entry,directory));
    if (contains_uri(application,uri) || (output && contains_uri(app_objects,output))) {
      files.set(key,uri);dependencies.delete(key);
    } else dependencies.set(key,uri);
  }
  const sorted=map=>[...map.values()].sort((a,b)=>a.path.localeCompare(b.path));
  return {application:sorted(files),dependencies:sorted(dependencies),build,contexts,defines,macroEntries};
}

/** 将同一批文件的词法证据连接起来。导航句柄仅在当前索引版本内有效。 */
function* project_links(files,irq_config,is_application=()=>false,editorCalls) {
  const functions=[],entries=[],objects=[],bindings=[],locations=new Map(),by_name=new Map(),channels=new Map();
  const included=new Map(),object_sources=new Map();
  let omitted=0;
  function location(file,row) {
    const id=locations.size+1;
    locations.set(id,{file,row,line:row.line,column:row.column || 0});
    return {id,uri:file.uri.toString(),path:file.path,line:row.line,column:row.column || 0};
  }
  for (const file of files) {
    yield;
    const predicates=new Map();
    function context(site) {
      const guards=site.guards?.map(guard=>{
        const key=guard.line+':'+guard.column;
        if (!predicates.has(key)) predicates.set(key,location(file,guard).id);
        return {...guard,id:predicates.get(key)};
      });
      return {guards,macros:site.macros};
    }
    const directory=resolve_uri(file.uri,'..');
    const direct=(file.graph.includes || []).filter(row=>row.quoted && !row.conditional)
      .map(row=>resolve_uri(directory,row.name)).filter(Boolean);
    included.set(uri_key(file.uri),file.links || new Set(direct.map(uri_key)));
    const object_index=file.object_index || file.graph.object_index;
    const callbacks=new Map();
    for (const use of object_index?.uses || []) {
      if (use.callback) callbacks.set(use.line+':'+use.column,use.callback);
    }
    for (const declaration of object_index?.declarations || []) {
      if (!object_sources.has(declaration.name)) object_sources.set(declaration.name,new Set());
      object_sources.get(declaration.name).add(uri_key(file.uri));
    }
    const owners=new Map();
    for (const symbol of file.graph.symbols.filter(row=>row.kind==='function')) {
      const fn={...location(file,symbol),name:symbol.name,signature:symbol.signature,end:symbol.endLine,
        file_local:symbol.file_local,conditional:!!symbol.conditional,forwardAt:symbol.forwardAt,calls:[]};
      owners.set(symbol.id,fn);functions.push(fn);
      if (!by_name.has(fn.name)) by_name.set(fn.name,[]);
      by_name.get(fn.name).push(fn);
    }
    for (const entry of file.graph.entries) {
      entries.push({...location(file,entry),...context(entry),name:entry.source.name,target:entry.destination.name,api:entry.operation,conditional:entry.conditional});
    }
    for (const object of file.graph.symbols.filter(is_kernel_object)) {
      objects.push({...location(file,object),name:object.name,kind:object.kind,conditional:object.conditional,external:object.external,file_local:object.file_local,handler:object.handler});
    }
    for (const irq of file.graph.interrupts || []) bindings.push({...irq,...location(file,irq),...context(irq)});
    const sites=[...file.graph.calls,...file.graph.signals,...file.graph.macroSites].sort((a,b)=>a.line-b.line || a.column-b.column);
    for (const site of sites) {
      const incoming=site.direction==='in';
      const owner=owners.get((incoming?site.destination:site.source).id);
      if (!owner) {omitted++;continue;}
      owner.calls.push({...location(file,site),...context(site),name:site.operation,args:site.arguments,direction:site.direction,
        conditional:site.conditional,shadowed:site.shadowed,concurrency:site.concurrency,lookup:site.direction==='call' && !site.lookupName,
        callback:callbacks.get(site.line+':'+site.column),
        object:['in','out','access'].includes(site.direction)?(incoming?site.source:site.destination).name:undefined});
      record_queue(channels,file,site,owner);
    }
    omitted+=file.graph.omitted;
  }
  function matches(name,uri) {
    const inTarget=build_members.has(uri);
    const named=(by_name.get(name) || []).filter(fn=>!inTarget || build_members.has(fn.uri));
    const local=named.filter(fn=>fn.uri===uri);
    const source=files_by_uri.get(uri);
    return (local.length?local:named.filter(fn=>!fn.file_local || visible_files(source).has(uri_key(locations.get(fn.id).file.uri)))).map(fn=>fn.id);
  }
  const files_by_uri=new Map(files.map(file=>[file.uri.toString(),uri_key(file.uri)]));
  const build_members=new Set(files.filter(f=>f.inBuild!==false).map(f=>f.uri.toString()));
  const visible_files=include_closure(included);
  for (const entry of entries) entry.targets=matches(entry.target,entry.uri);
  for (const irq of bindings) irq.targets=matches(irq.handler,irq.uri);
  for (const obj of objects) if (obj.handler) obj.targets=matches(obj.handler,obj.uri);
  function work_definitions(name,uri) {
    const scope=visible_files(files_by_uri.get(uri));
    if ([...(object_sources.get(name) || [])].some(file=>scope.has(file))) return;
    // Unlike function browsing, a binding cannot prefer a local overload.
    return (by_name.get(name) || []).filter(fn=>build_members.has(fn.uri) &&
      (!fn.file_local || scope.has(files_by_uri.get(fn.uri))));
  }
  const work=work_bindings(objects,locations,build_members,work_definitions);
  bind_project_objects(objects,functions,visible_files,locations,build_members,work);
  for (const fn of functions) for (const call of fn.calls) if (call.lookup) {
    yield;
    call.targets=matches(call.name,fn.uri);
    // The graph prefers same-file matches. F12 must not hide competing definitions
    // (including a C++ overload in a different translation unit).
    if (editorCalls && call.targets.length && !call.shadowed && !call.callback &&
        call.targets.length===by_name.get(call.name).length && build_members.has(fn.uri)) {
      const key=files_by_uri.get(fn.uri);
      if (!editorCalls.has(key)) editorCalls.set(key,[]);
      editorCalls.get(key).push(call);
    }
    if (call.callback) {
      const uri=files_by_uri.get(fn.uri),visible=visible_files(uri);
      const has_object=name=>[...(object_sources.get(name) || [])].some(source=>source===uri || visible.has(source));
      if (!has_object(call.name) && !has_object(call.callback)) call.callbackTargets=matches(call.callback,fn.uri);
    }
  }
  const queues=[...channels.values()].filter(q=>q.senders.size && q.receivers.size)
    .map(q=>({...q,senders:[...q.senders],receivers:[...q.receivers]}));
  const documents=new Map(files.map(file=>[uri_key(file.uri),{
    ...location(file,{kind:'file',line:1}),application:is_application(file.uri),
    applicationRoot:file.applicationRoot,inBuild:file.inBuild
  }]));
  const documents_view=[...documents].map(([key,row])=>({...row,includes:[...(included.get(key) || [])]
    .map(id=>documents.get(id)?.uri).filter(Boolean)}));
  // A file opened for inspection cannot supply an object definition or an IRQ peer to the image.
  const browsed=files.filter(f=>f.inBuild===false);
  const target=browsed.length?files.filter(f=>f.inBuild!==false):files;
  let trackedObjects=yield* object_links(target,functions);
  const interrupts=bind_interrupts(bindings.filter(irq=>build_members.has(irq.uri)),irq_config);
  if (browsed.length) {
    trackedObjects=trackedObjects.concat(yield* object_links(browsed,functions));
    const extraIrqs=bind_interrupts(bindings.filter(irq=>!build_members.has(irq.uri)),irq_config);
    interrupts.bindings=interrupts.bindings.concat(extraIrqs.bindings);
  }
  const kernel=new Map(objects.filter(o=>!o.external).map(o=>[JSON.stringify([o.uri,o.line,o.name]),o]));
  for (const obj of trackedObjects) {
    const decl=kernel.get(JSON.stringify([obj.uri,obj.line,obj.name]));
    if (decl) {obj.kernelId=decl.id;decl.trackedKey=obj.key;}
  }
  return {files:documents_view,functions,entries,objects,locations,omitted,queues,trackedObjects,interrupts,workItems:work.result()};
}

// Keep the synchronous API for standalone consumers. The live studio shares
// the same traversal, yielding to editor events between batches of symbols.
function build_project_flow(...args) {
  const links=project_links(...args);
  let step;
  do {step=links.next();} while (!step.done);
  return step.value;
}

async function link_in_background(current,...args) {
  const links=project_links(...args);
  while (current()) {
    const start=Date.now();
    do {
      const step=links.next();
      if (step.done) return step.value;
    } while (Date.now()-start<12);
    await yield_host();
  }
}

// Link an extern only through a visible declaration and a unique, type-compatible definition.
function include_closure(included) {
  const visible=new Map();
  return function (uri) {
    if (visible.has(uri)) return visible.get(uri);
    const seen=new Set(),pending=[uri];
    while (pending.length) {
      const next=pending.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      for (const child of included.get(next) || []) pending.push(child);
    }
    visible.set(uri,seen);return seen;
  };
}

function bind_project_objects(objects,functions,visible_files,locations,build_members,work) {
  const names=new Map();
  for (const obj of objects) {
    if (!names.has(obj.name)) names.set(obj.name,[]);
    names.get(obj.name).push(obj);
  }
  const family=obj=>obj.kind.toLowerCase().replace(/^struct /,'').replace(/_define$/,'');
  for (const fn of functions) for (const call of fn.calls) {
    const named=names.get(call.object)?.filter(obj=>!build_members.has(fn.uri) || build_members.has(obj.uri));
    if (!named || call.shadowed) continue;
    const workCall=work_api.has(call.name);
    if (workCall && work.local(call,call.object)) {call.shadowed=true;continue;}
    if (call.conditional && !workCall) continue;
    const local=named.filter(obj=>obj.uri===fn.uri && obj.line<=call.line);
    const scope=visible_files(uri_key(locations.get(fn.id).file.uri));
    const seen=local.length?local:named.filter(obj=>(!workCall || obj.uri!==fn.uri) && scope.has(uri_key(locations.get(obj.id).file.uri)));
    if (!seen.length || seen.some(obj=>obj.conditional && (!workCall || obj.external))) continue;
    const definitions=seen.filter(obj=>!obj.external);
    const candidates=definitions.length?definitions:named.filter(obj=>!obj.external && !obj.file_local &&
      seen.every(decl=>family(decl)===family(obj)));
    if (candidates.length===1) {
      if (!call.conditional && !candidates[0].conditional) call.object_id=candidates[0].id;
      if (workCall) work.use(candidates[0],call);
    }
  }
}

function is_kernel_object(row) {return /^(?:K_\w+_DEFINE|struct k_\w+)$/.test(row.kind);}

/** 只连接同一已识别声明的 get/put。不同翻译单元的同名变量不构成对象身份证据。 */
function record_queue(channels,file,site,owner) {
  if (site.conditional || !['k_msgq_put','k_msgq_put_front','k_msgq_get'].includes(site.operation)) return;
  const input=site.direction==='in',object=input?site.source:site.destination;
  if (object.kind!=='object' || object.conditional) return;
  const key=JSON.stringify([file.uri.toString(),object.line,object.name]);
  if (!channels.has(key)) channels.set(key,{name:object.name,path:file.path,line:object.line,senders:new Set(),receivers:new Set()});
  channels.get(key)[input?'receivers':'senders'].add(owner.id);
}

function matching_sites(graph,row) {
  if (['runtime','preprocessor','constexpr'].includes(row.kind)) {
    const matches=new Map();
    for (const site of [...graph.calls,...graph.macroSites,...graph.signals,...graph.entries,...(graph.interrupts || [])]) {
      for (const guard of site.guards || []) if (guard.kind===row.kind && guard.label===row.label) {
        matches.set(guard.line+':'+guard.column,guard);
      }
    }
    return [...matches.values()];
  }
  if (row.kind==='irq') return (graph.interrupts || []).filter(item=>item.api===row.api && item.number===row.number &&
    item.expression===row.expression && item.priority===row.priority && item.flags===row.flags);
  if (row.kind==='function') return graph.symbols.filter(fn=>fn.kind==='function' && fn.name===row.name && fn.signature===row.signature);
  if (is_kernel_object(row)) return graph.symbols.filter(object=>object.kind===row.kind && object.name===row.name);
  const rows=row.direction==='entry'?graph.entries:row.direction==='unexpanded'?graph.macroSites:
    ['out','in','access'].includes(row.direction)?graph.signals:graph.calls;
  return rows.filter(site=>site.direction===row.direction && site.operation===row.operation &&
    site.source.name===row.source.name && site.destination.name===row.destination.name && site.arguments===row.arguments);
}

class studio_project_flow {
  constructor(api,{application,folder,target,sources,send,progress}) {
    Object.assign(this,{api,application,folder,target,sources,send,progress});
    this.serial=0;this.cache=new Map();this.listeners=[];
    this.disk=new studio_index_cache(folder.uri,()=>api.workspace.isTrusted);
    this.dirty=new Set();this.extra=new Map();this.include_dependencies=true;
    this.rename=new studio_object_rename(api,{context:()=>!this.disposed && this.serial===this.revision && api.workspace.isTrusted?this.object_context:undefined,
      readable:uri=>this.sources.catalog.authorized(uri,'project'),
      unindexed:(ctx,item)=>this.unindexed_sources(ctx,item),
      authorized:uri=>(contains_uri(this.folder.uri,uri) || contains_uri(this.application,uri)) && this.sources.catalog.authorized(uri)});
  }

  async unindexed_sources(ctx,item) {
    const {workspace,RelativePattern}=this.api;
    const found=await workspace.findFiles(new RelativePattern(this.application,rename_pattern),exclude,Number.MAX_SAFE_INTEGER);
    const owner=item && ctx.files.find(file=>file.uri.toString()===item.uri);
    const indexed=new Set(),remaining=new Map();
    for (const file of ctx.files) {
      if (owner && file.inBuild!==owner.inBuild) remaining.set(uri_key(file.uri),file.uri);
      else indexed.add(uri_key(file.uri));
    }
    for (const uri of [...found,...workspace.textDocuments.map(doc=>doc.uri)]) {
      if (!contains_uri(this.application,uri) || contains_uri(this.catalog?.build,uri) ||
          !rename_suffixes.includes(uri.path.split('.').pop().toLowerCase()) || indexed.has(uri_key(uri))) continue;
      if (this.sources.catalog.root_for && !this.sources.catalog.root_for(uri,this.sources.catalog.scope(),'project')) continue;
      remaining.set(uri_key(uri),uri);
    }
    return [...remaining.values()];
  }

  listen() {
    if (this.listeners.length) return;
    const {workspace,RelativePattern}=this.api;
    const changed=(uri,membership=false)=>{
      if (this.catalog?.imageMacros?.stdint?.key===uri_key(uri)) {this.schedule();return;}
      if (this.watchMacroHeaders && macro_header.test(uri.path)) {
        this.schedule(membership?undefined:uri);return;
      }
      if (!supports_source({uri})) return;
      if (contains_uri(this.application,uri) || this.catalog?.keys.has(uri_key(uri)) || (membership && this.catalog?.probes.has(uri_key(uri)))) this.schedule(membership?undefined:uri);
    };
    this.listeners.push(workspace.onDidChangeTextDocument(event=>{if (event.contentChanges.length) changed(event.document.uri);}));
    for (const listen of [workspace.onDidSaveTextDocument,workspace.onDidCloseTextDocument]) {
      if (listen) this.listeners.push(listen(doc=>changed(doc.uri)));
    }
    for (const root of this.sources.catalog.scope().roots) {
      const watcher=workspace.createFileSystemWatcher(new RelativePattern(root,watch_sources));
      watcher.onDidChange(changed);watcher.onDidDelete(uri=>changed(uri,true));watcher.onDidCreate(uri=>changed(uri,true));
      this.listeners.push(watcher);
    }
    if (this.target.onDidRefreshTarget) this.listeners.push(this.target.onDidRefreshTarget(()=>this.schedule()));
  }

  schedule(uri) {
    this.clear_object_trace();
    ++this.serial;clearTimeout(this.timer);
    if (uri) this.dirty.add(uri_key(uri));
    else this.catalog=undefined;
    this.timer=setTimeout(()=>this.refresh(this.include_dependencies,true),220);
  }

  async include_source(uri) {
    if (!uri || !supports_source({uri}) || !this.api.workspace.isTrusted || this.disposed) return;
    const key=uri_key(uri);
    if (this.extra.has(key) || this.catalog?.keys.has(key) || !await this.sources.catalog.authorized(uri) || this.disposed) return;
    this.extra.set(key,uri);this.schedule();
  }

  watch_build(build) {
    const key=build && uri_key(build);
    if (this.build_key===key) return;
    this.build_watcher?.dispose();
    this.build_key=key;
    if (!build) return;
    const watcher=this.api.workspace.createFileSystemWatcher(new this.api.RelativePattern(build,'**/{compile_commands.json,CMakeCache.txt,domains.yaml,*.h,*.hpp,*.inc,*.def,.config,zephyr.map}'));
    for (const listen of [watcher.onDidChange,watcher.onDidCreate,watcher.onDidDelete]) listen(()=>this.schedule());
    this.build_watcher=watcher;
  }

  async discover(current,fresh) {
    const build=await this.target.buildDir?.(this.folder);
    if (current()) this.watch_build(build);
    const macroBuild=await application_image(this.api,this.application,build,current).catch(()=>undefined);
    const compiled=await compiled_sources(this.api,this.application,macroBuild,this.sources.catalog,current,fresh).catch(()=>undefined);
    const found=compiled?compiled.application:await this.api.workspace.findFiles(new this.api.RelativePattern(this.application,source_pattern),exclude,Number.MAX_SAFE_INTEGER);
    const sources=found.filter(uri=>translation_unit.test(uri.path) && (compiled || contains_uri(this.application,uri)));
    const dependencies=this.include_dependencies && compiled?compiled.dependencies:[];
    const ordered=[...sources,...dependencies];
    const unique=new Map([...ordered,...this.extra.values()].filter(uri=>!contains_uri(build,uri)).map(uri=>[uri_key(uri),uri]));
    return {uris:[...unique.values()],keys:new Set(unique.keys()),mode:compiled?'database':'application',
      application_sources:new Set(sources.map(uri_key)),dependency_sources:new Set(dependencies.map(uri_key)),
      macroBuild,macroEntries:compiled?.macroEntries,imageMacros:await image_macros(this.api,macroBuild),
      linkedArchives:compiled && await linked_archive_symbols(this.api,compiled.build),
      irq_config:await interrupt_config(this.api,compiled?.build,compiled?.defines),contexts:compiled?.contexts,defines:compiled?.defines,build,probes:new Map(),
      dependency_count:compiled?.dependencies.length || 0};
  }

  analyze_application() {
    if (this.analyzing || this.disposed) return;
    this.analyzing=true;
    this.send({type:'projectAnalysisState',status:'running',applicationUri:this.application.toString()});
    return this.refresh(true);
  }

  finish_analysis(status,counts) {
    if (!this.analyzing) return;
    this.analyzing=false;
    this.send({type:'projectAnalysisState',status,applicationUri:this.application.toString(),...counts});
  }

  async refresh(include_dependencies=this.include_dependencies,incremental=false) {
    this.clear_object_trace();
    const fresh=!!this.analyzing;
    this.include_dependencies=fresh || include_dependencies===true;
    if (fresh || !incremental) this.catalog=undefined;
    clearTimeout(this.timer);
    const revision=++this.serial,current=()=>revision===this.serial && !this.disposed;
    if (!this.api.workspace.isTrusted) {
      this.send({type:'projectFlow',status:'restricted'});this.finish_analysis('restricted');return;
    }
    try {
      this.listen();
      const report=(stage,counts={})=>{
        if (current()) this.progress?.({type:'projectAnalysisProgress',revision,stage,...counts});
      };
      report('discover');
      const reuse=incremental && this.catalog;
      const catalog=reuse || await this.discover(current,fresh);
      if (!current()) return;
      const result=await this.scan(catalog,current,reuse && this.dirty,fresh,report);
      if (!result || !current()) return;
      const {files,...counts}=result;
      report('link',{scanned:files.length,...counts});
      await yield_host();
      const editorCalls=catalog.mode==='database'?new Map():undefined;
      const linked=await link_in_background(current,files,catalog.irq_config,
        uri=>contains_uri(this.application,uri) || catalog.application_sources.has(uri_key(uri)),editorCalls);
      if (!linked || !current()) return;
      this.catalog=catalog;this.dirty.clear();
      const {locations,...view}=linked;
      attach_linked_archives(view.functions,catalog.linkedArchives,view.files);
      this.previous={revision:this.revision,locations:this.locations};
      this.locations=locations;this.editorCalls=editorCalls;this.revision=revision;
      this.compilerEvidence=new Map();
      this.syntaxChecks=new Map();
      this.flowGraphs=new WeakMap();
      this.object_context={revision,items:view.trackedObjects,files,defines:catalog.defines,complete:!counts.skipped && !counts.stale && (!catalog.dependency_count || this.include_dependencies)};
      this.by_object=new Map(view.trackedObjects.map(obj=>[obj.key,obj]));
      this.file_by_uri=new Map(files.map(file=>[file.uri.toString(),file]));
      const summary={...counts,mode:catalog.mode,scanned:files.length,applicationFiles:files.filter(f=>f.applicationRoot).length};
      this.indexed_model={type:'projectFlow',status:'ready',revision,applicationUri:this.application.toString(),
        dependency_count:catalog.dependency_count,include_dependencies:this.include_dependencies,...summary,...view};
      this.send(this.indexed_model);
      this.finish_analysis('ready',summary);
    } catch {
      if (current()) {this.send({type:'projectFlow',status:'error'});this.finish_analysis('error');}
    }
  }

  async index_file(uri,doc,previous,counts,fresh) {
    const revision=this.serial,current=()=>!this.disposed && revision===this.serial && this.api.workspace.isTrusted;
    if (!await this.sources.catalog.authorized(uri)) return;
    const text=doc?doc.getText():Buffer.from(await this.api.workspace.fs.readFile(uri)).toString('utf8');
    const saved=!doc?.isDirty,digest=fingerprint(text);
    let graph=fresh?undefined:previous?.digest===digest?previous.graph:await this.disk.read(uri,digest);
    let stored=!!graph && (previous?.digest!==digest || previous.stored);
    if (!current()) return;
    if (graph) counts.reused++;else counts.parsed++;
    if (graph?.object_index?.schema!==object_schema) {
      this.indexer ??=new StudioIndexWorker();
      graph=await this.indexer.index({path:uri.path,text,graph},current);
      if (!current()) return;
      if (!graph) return previous && {...previous,stale:true};
      stored=false;
    }
    if (saved && !stored) stored=await this.disk.write(uri,digest,graph);
    return {uri,path:this.api.workspace.asRelativePath(uri,false),digest,graph,stored,object_index:graph.object_index};
  }

  async scan(catalog,current,dirty,fresh,report=()=>{}) {
    const cache=new Map(),visited=new Map(),counts={parsed:0,reused:0,skipped:0,stale:0};
    const open=new Map(this.api.workspace.textDocuments.filter(doc=>!doc.isClosed).map(doc=>[uri_key(doc.uri),doc]));
    const queue=catalog.uris.flatMap(uri=>{
      const key=uri_key(uri),origin=catalog.application_sources.has(key)?membership.application:
        catalog.dependency_sources.has(key)?membership.dependency:membership.browsed;
      return [...(catalog.contexts?.get(key) || [undefined])].map(roots=>({uri,roots,origin}));
    });
    const scope=this.sources.catalog.scope();
    // Overlap independent file and cache reads. Consume in discovery order so
    // symbol handles and include precedence never depend on I/O completion.
    const pending=new Map(),units=queue.length;
    let cursor=0,lastReport=0,slice=Date.now();
    const preload=async (uri,key)=>{
      const file=this.cache.get(key);
      if (file && dirty && !dirty.has(key)) {counts.reused++;return file;}
      return this.index_file(uri,open.get(key),file,counts,fresh);
    };
    for (let i=0;i<queue.length;i++) {
      if (Date.now()-slice>=12) {await yield_host();slice=Date.now();}
      if (!current()) return;
      if (i===0 || i===units || Date.now()-lastReport>=100) {
        report(i<units?'sources':'headers',{scanned:cache.size,completed:i,total:units,...counts});
        lastReport=Date.now();
      }
      while (cursor<queue.length && cursor<i+6) {
        const next=queue[cursor++].uri,id=uri_key(next);
        if (!pending.has(id) && !cache.has(id)) pending.set(id,preload(next,id).catch(()=>undefined));
      }
      const {uri,roots,origin}=queue[i],key=uri_key(uri);
      if (!visited.has(key)) visited.set(key,new Map());
      if (visited.get(key).get(roots)>=origin) continue;
      visited.get(key).set(roots,origin);
      try {
        let file=cache.get(key);
        if (!file) {
          file=await pending.get(key);
          if (!current()) return;
          pending.delete(key);
          if (!file) {counts.skipped++;continue;}
          file={...file,links:new Set(),applicationRoot:false,inBuild:false};cache.set(key,file);if (file.stale) counts.stale++;
        }
        if (origin>membership.browsed) file.inBuild=true;
        if (origin===membership.application && (catalog.application_sources.has(key) || contains_uri(this.application,uri))) file.applicationRoot=true;
        for (const inc of file.graph.includes || []) {
          if (!current()) return;
          const candidates=search_candidates({document:{uri},application:this.application,folder:this.folder},inc,roots);
          for (const candidate of candidates) {
            if (!current()) return;
            const id=uri_key(candidate);
            let exists=open.has(id) || catalog.probes.get(id);
            if (!exists && !catalog.probes.has(id)) {
              exists=!!((await this.api.workspace.fs?.stat(candidate).catch(()=>undefined))?.type & this.api.FileType.File);
              catalog.probes.set(id,exists);
            }
            if (!exists) continue;
            if (!contains_uri(catalog.build,candidate) && supports_source({uri:candidate}) &&
                (contains_uri(this.application,candidate) || this.sources.catalog.root_for?.(candidate,scope))) {
              if (!inc.conditional) file.links.add(id);
              queue.push({uri:candidate,roots,origin:inc.conditional?Math.min(origin,membership.dependency):origin});
            }
            break;
          }
        }
      } catch {counts.skipped++;}
    }
    if (current()) {this.cache=cache;catalog.keys=new Set(cache.keys());}
    return {files:[...cache.values()],...counts};
  }

  clear_object_trace() {
    this.traceRequest=undefined;
    this.highlights?.clear();
    this.onObjectFocus?.();
  }

  async object_location({op,revision,key,use,site,trace,preserveFocus}) {
    if (this.disposed || !this.api.workspace.isTrusted || revision!==this.revision || revision!==this.serial) return;
    const object=this.by_object?.get(key);
    if (!object) return;
    let location=use===undefined?(object.uses.find(u=>u.role==='definition') || object):
      Number.isSafeInteger(use)?object.uses[use]:undefined;
    if (site!==undefined) {
      if (use!==undefined || !Number.isSafeInteger(site) || !this.acceptWrapperSite?.(object,site)) return;
      const call=this.locations?.get(site);
      if (!call?.row.operation) return;
      location={uri:call.file.uri.toString(),line:call.line,column:call.column,spelling:call.row.operation};
    }
    if (!location) return;
    if (trace && this.highlights?.item && this.highlights.item!==object) this.clear_object_trace();
    const latest=this.navigation=Symbol(),source_request=this.sources.request;
    this.traceRequest=latest;
    const file=this.file_by_uri?.get(location.uri);
    if (!file || !await this.sources.catalog.authorized(file.uri)) return;
    const current=()=>!this.disposed && revision===this.serial && this.navigation===latest && this.traceRequest===latest;
    if (!current()) return;
    const highlight=()=>{
      if (!trace) return;
      if (!this.highlights && this.api.window?.createTextEditorDecorationType)
        this.highlights=new StudioObjectHighlights(this.api,editor=>this.sources.native?.owns(editor));
      this.highlights?.set(object,location,this.file_by_uri);
      this.onObjectFocus?.({item:object,location,file,definition:this.file_by_uri.get(object.uri),
        owner:object.owner && this.locations?.get(object.owner),revision});
    };
    if (op==='objectFocus') {highlight();return;}
    const doc=await this.api.workspace.openTextDocument(file.uri);
    if (!current() || source_request!==this.sources.request) return;
    if (fingerprint(doc.getText())!==file.digest) {this.schedule(file.uri);return;}
    if (trace && this.api.Range) {
      const range=object_range(this.api,doc,location,object.name);
      if (!range) return;
      const shown=await this.sources.reveal_document(doc,undefined,false,undefined,range);
      if (shown && current()) highlight();
      return shown;
    }
    return this.sources.reveal_document(doc,location.line,false,location.column,undefined,
      {preserveFocus:op==='objectLocation' && preserveFocus===true});
  }

  async rename_object({op,revision,key,name,request,token}) {
    const result=op==='renamePreview'?await this.rename.preview({revision,key,name}):await this.rename.apply({revision,key,ticket:token});
    if (this.disposed) return;
    await this.send({type:'projectObjectRename',op,revision,key,request,name:result.name,
      phase:!result.ok?'error':op==='renameApply'?'applied':'preview',
      token:result.ticket,edits:result.edits,message:result.message});
    if (result.ok && op==='renameApply') await this.refresh(this.include_dependencies);
  }

  async indexed_text(file) {
    if (!file?.inBuild || file.stale || !await this.sources.catalog.authorized(file.uri)) return;
    const workspace=this.api.workspace,key=uri_key(file.uri);
    const doc=workspace.textDocuments.find(doc=>!doc.isClosed && uri_key(doc.uri)===key);
    const text=doc?doc.getText():Buffer.from(await workspace.fs.readFile(file.uri)).toString('utf8');
    if (fingerprint(text)===file.digest) return text;
  }

  async read_control_flow(loc) {
    if (!await this.sources.catalog.authorized(loc.file.uri)) return {};
    const doc=await this.api.workspace.openTextDocument(loc.file.uri);
    const text=doc.getText();
    if (fingerprint(text)!==loc.file.digest) return {doc,graph:{issue:'stale'}};
    const graphs=this.flowGraphs;
    if (!graphs?.has(loc)) {
      const pending=this.build_control_flow(loc,doc,text);
      graphs?.set(loc,pending);
      return {doc,graph:await pending};
    }
    return {doc,graph:await graphs.get(loc)};
  }

  async build_control_flow(loc,doc,text) {
    const [context,syntax]=await Promise.all([this.macro_context(loc.file,text),this.syntax_context(loc.file,doc,text)]);
    const graph=function_flow(text,loc.row,context);
    if (graph?.nodes) {
      if (context.compilerArms?.size) graph.buildEvidence='compiler';
      else if (context.completeConfig || context.macros.size) graph.buildEvidence='configuration';
    }
    return checked_graph(graph,syntax,loc.row);
  }

  async syntax_context(file,doc,text) {
    const key=uri_key(file.uri),entries=this.catalog?.macroEntries?.get(key);
    if (!this.api.workspace.isTrusted || file.uri.scheme!=='file' || !entries?.length) return {status:'noCommand'};
    if (entries.length!==1) return {status:'ambiguous'};
    this.watchMacroHeaders=true;
    if (this.api.workspace.textDocuments.some(d=>d.isDirty && !d.isClosed && macro_header.test(d.uri.path))) return {status:'dirtyHeader'};
    const cache=this.syntaxChecks;
    if (cache?.has(key)) return cache.get(key);
    const pending=check_translation_unit(entries[0],text,doc.isDirty).catch(()=>({status:'unavailable'}));
    cache?.set(key,pending);
    return pending;
  }

  async macro_context(file,text) {
    const key=uri_key(file.uri),catalog=this.catalog,entries=catalog?.macroEntries?.get(key);
    const config=file.inBuild?catalog?.imageMacros:undefined;
    const context=source_macros(entries,catalog?.macroBuild,config);
    if (file.uri.scheme!=='file' || entries?.length!==1 || !/^[ \t]*#[ \t]*(?:if|elif)/m.test(text)) return context;
    this.watchMacroHeaders=true;
    const dirtyHeader=this.api.workspace.textDocuments.some(doc=>doc.isDirty && !doc.isClosed && macro_header.test(doc.uri.path));
    if (dirtyHeader) return context;
    if (!this.compilerEvidence.has(key)) {
      this.compilerEvidence.set(key,compiler_branches(entries[0],text).catch(()=>undefined));
    }
    return {...context,compilerArms:await this.compilerEvidence.get(key)};
  }

  async control_flow({revision,id,request,step,op,preserveFocus,stepRequest}) {
    if (!this.api.workspace.isTrusted || this.disposed || revision!==this.revision || revision!==this.serial || !Number.isSafeInteger(id)) return;
    const serial=this.serial;
    const loc=this.locations?.get(id);
    if (loc?.row.kind!=='function') return;
    const latest=op==='flowLocation'?(this.navigation=Symbol()):undefined;
    const source_request=this.sources.request;
    let doc,graph;
    try {
      ({doc,graph}=await this.read_control_flow(loc));
      if (!doc) graph={issue:'unavailable'};
    } catch {graph={issue:'unavailable'};}
    if (this.disposed || serial!==this.serial || revision!==this.revision) return;
    if (op==='flowLocation') {
      const index=typeof step==='string' && /^syntax:(\d+)$/.exec(step);
      const diagnostic=index && graph?.syntax?.diagnostics?.[Number(index[1])];
      const row=index?(diagnostic?.local && {line:diagnostic.line,column:0}):
        step==='diagnostic'?graph?.diagnostic:step==='limitation'?graph?.limitation:Number.isSafeInteger(step) && graph?.nodes?.[step];
      if (row && this.navigation===latest && this.sources.request===source_request)
        return this.sources.reveal_document(doc,row.line,false,row.column,undefined,{preserveFocus:preserveFocus===true,stepRequest});
      return;
    }
    this.send({type:'projectControlFlow',id,revision,request,graph:graph || {issue:'unsupported'}});
  }

  async reveal({revision,id,op,preserveFocus}) {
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
    if (row.kind!=='file' && fingerprint(text)!==loc.file.digest) {
      const graph=inspect_buffer(loc.file.uri.path,text,{unlimited:true}).graph;
      const old=matching_sites(loc.file.graph,row),matches=graph && matching_sites(graph,row);
      if (old.length!==1 || matches?.length!==1 || graph.omitted || loc.file.graph.omitted) {
        this.send({type:'projectFlow',status:'stale'});return;
      }
      row=matches[0];
    }
    if (op!=='definition') return this.sources.reveal_document(doc,row.line,false,row.column || 0,undefined,
      {preserveFocus:op==='reveal' && preserveFocus===true});
    if (row.direction!=='call') return;
    const version=doc.version;
    const opened=await this.sources.reveal_document(doc,row.line,false,row.column);
    if (opened && latest===this.navigation && !this.disposed && doc.version===version) {
      return this.sources.definitions.find({uri:doc.uri.toString(),version,line:row.line,
        column:row.column,name:row.lookupName || row.operation});
    }
  }

  dispose() {
    this.indexer?.dispose();
    this.highlights?.dispose();
    this.disposed=true;this.indexed_model=undefined;this.editorCalls=undefined;++this.serial;clearTimeout(this.timer);
    this.rename.cancel();this.object_context=undefined;this.by_object?.clear();this.file_by_uri?.clear();
    this.build_watcher?.dispose();
    this.listeners.splice(0).forEach(item=>item.dispose());this.cache.clear();this.locations?.clear();
  }
}

module.exports={studio_project_flow,build_project_flow};
