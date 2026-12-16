'use strict';

function localScope(model) {
  if (!model.path.length) return;
  const scope=model.scopes.find(item=>item.variablesReference===model.path[0].ref);
  if (scope && (scope.presentationHint==='locals' || /^locals?$/i.test(scope.name)) &&
      model.scopes.filter(item=>item.name===scope.name).length===1) return scope.name;
}

// Never replay a DAP reference or a row number at a later stop. Preserve
// only adapter-supplied identities and limit automatic reads to four levels.
const maxFollowDepth=4;
const arrayPageSize=100;

// Only our adapter guarantees that a reported array has no named siblings.
// Other adapters may mix fields and indexed entries or ignore DAP ranges.
function arrayPage(session,row,start=0) {
  const total=row.indexedVariables;
  if (session.type==='zephyr-gdb' && Number.isSafeInteger(total) && total>arrayPageSize && !row.namedVariables)
    return {start,total,size:arrayPageSize};
}

function variableKey({ref,page}) {
  return page ? ref+'@'+page.start : ref;
}

// Index only pages that were actually displayed. Reuse their validated DAP
// names, never infer an array or an offset by parsing watch expressions.
function cachedWatchPages(cache,index,model) {
  const item=model.path.at(-1);
  if (!item?.page || !model.watches.length || model.editStale) return;
  const pages=[];
  for (const [key,rows] of cache) {
    if (rows===model.variables || typeof key!=='string' || !key.startsWith(item.ref+'@')) continue;
    const page=index.get(rows);
    if (page) pages.push(page);
  }
  if (!pages.length) return;
  return model.watches.map(({expression,error,invalidated})=>{
    if (error || invalidated) return null;
    let start=null;
    for (const page of pages) {
      if (!page.names.has(expression)) continue;
      if (start!==null) return null;
      start=page.start;
    }
    return start;
  });
}

function childKey(rows,index,parent) {
  const row=rows[index];
  if (!row?.name || !row.type || row.presentationHint?.lazy || !(row.variablesReference>0) ||
      /^(?:<optimized out>|<unavailable>|<not available>)$/i.test(row.value)) return;
  // GDB/MI reports fields and array indices relative to their parent. Only
  // accept these below an identified local, never as an expression to run.
  const relative=parent?.key && row.evaluateName==null && /^(?:[a-zA-Z_]\w*|\d+|\[\d+\])$/.test(row.name);
  if (!row.evaluateName && !relative) return;
  if (rows.some((other,i)=>i!==index && (other.name===row.name ||
      (row.evaluateName && other.evaluateName===row.evaluateName)))) return;
  return JSON.stringify([row.evaluateName,row.type,row.memoryReference]);
}

function followable(model,scope) {
  return Boolean(scope && model.path.length>1 && model.path.length<=maxFollowDepth+1 &&
    model.path.slice(1).every(item=>item.key));
}

// Keep only comparable text, never handles. Two locals with the same spelling
// may be shadowing one another and must not be paired by their array position.
function readings(rows,frame=false) {
  const values=new Map();
  for (const row of rows) {
    const key=row.expression ?? row.name;
    const readable=key && !values.has(key) && !row.error && !row.presentationHint?.lazy &&
      (!frame || ((row.type || row.evaluateName) && row.value && row.value!==row.type)) &&
      typeof row.value==='string' && !/^(?:…|\.\.\.|<optimized out>|<unavailable>|<not available>)$/i.test(row.value);
    values.set(key,readable ? {value:row.value,type:row.type,evaluateName:row.evaluateName} : undefined);
  }
  return values;
}

function compare(rows,now,then) {
  if (!then || !now) return rows;
  return rows.map(row=>{
    const key=row.expression ?? row.name, before=then.get(key), after=now.get(key);
    return before && after && before.type===after.type && before.evaluateName===after.evaluateName &&
      before.value!==after.value ? {...row,previous:before.value} : row;
  });
}

// A watch refresh starts only after the scopes and variables are complete.
// Their handles can already be used for frame navigation, but a pending
// write, scope change or explicit add-watch action must still finish first.
function frameReady(model) {
  return Boolean(model && (!model.busy || model.watchProgress!==undefined));
}

function defaultScope(scopes) {
  return scopes.find(s=>s.presentationHint==='locals') || scopes.find(s=>!s.expensive);
}

// Bound both deep branches in one frame and recent roots across frames.
// A large array must not multiply the row budget by the number of frames.
function retain(cache,key,value,rowsOf) {
  cache.delete(key);
  let rows=rowsOf(value);
  if (rows>4096) return;
  for (const item of cache.values()) rows+=rowsOf(item);
  while (cache.size>=8 || rows>4096) {
    const oldest=cache.keys().next().value;
    rows-=rowsOf(cache.get(oldest));
    cache.delete(oldest);
  }
  cache.set(key,value);
}

// The old current() predicate is bound to the same stopped thread and stack.
// Keep only one set of readable root locals, never handles or expanded fields.
function frameBaseline(inspector,record,frame) {
  const {model,frame:prior,session,cache}=inspector;
  if (!frameReady(model) || model.error || model.path.length!==1 || model.variables.length>4096 ||
      session!==record.session || !inspector.current() || cache.version!==record.valueVersion ||
      prior.id===frame.id || prior.name!==frame.name || !frame.name || /^(?:\?+|<?unknown>?)$/i.test(frame.name)) return;
  const source=item=>item.sourceReference>0 ? item.sourceReference : item.path?.replaceAll('\\','/');
  const scope=localScope(model);
  if (!scope || !source(frame) || source(prior)!==source(frame)) return;
  return {id:prior.id,scope,version:record.valueVersion,values:readings(model.variables,true)};
}

// Keep source positions on the host. Only pins in the webview keep value
// history, and only for the chain verified by stepContext. An unreadable
// watch breaks its own history without interrupting other expressions.
const maxWatchStops=12;
function watchStep(context,previous,rows) {
  if (!rows.length) return;
  context.stops??=[{token:context.token,line:context.line},...(previous?.stops || []).slice(0,maxWatchStops-1)];
  const unreadable=[];
  for (const [index,{expression}] of rows.entries()) {
    const value=context.watches.get(expression);
    if (!value) unreadable.push(index);
    else value.depth=Math.min(maxWatchStops,1+(previous?.watches?.get(expression)?.depth || 0));
  }
  return {line:context.line,from:context.stops[1]?.token,count:context.stops.length,unreadable};
}

// DAP supplies the expression. A display name alone cannot identify a field,
// register or shadowed local, and the inspector never invents an expression.
function watchCandidates(variables) {
  const counts=new Map();
  for (const {evaluateName} of variables) counts.set(evaluateName,(counts.get(evaluateName)||0)+1);
  return variables.map(({evaluateName:name,value,type,presentationHint,variablesReference})=>
    typeof name==='string' && counts.get(name)===1 && !presentationHint?.lazy &&
    /^(?:\$?[a-zA-Z_]\w*)(?:(?:\.|->|::)[a-zA-Z_]\w*|\[\d+\])*$/.test(name) &&
    // GDB aggregate placeholders are not readings. Watch a real element
    // instead of re-evaluating an entire array at every subsequent stop.
    !(variablesReference>0 && /^(?:\{\.\.\.\}|\[\d+\])$/.test(value)) &&
    typeof value==='string' && value!==type && !/^(?:|…|\.\.\.|<.*>)$/.test(value) ? name : null);
}

// DAP setVariable addresses a child by name, not by its displayed index.
// An adapter cannot distinguish two children with the same name here.
function blockedEdits(variables) {
  const first=new Map(),blocked=new Set();
  for (const [i,{name,value,presentationHint}] of variables.entries()) {
    if (!name || typeof value!=='string' || presentationHint?.attributes?.includes('readOnly')) blocked.add(i);
    if (first.has(name)) {
      blocked.add(first.get(name));blocked.add(i);
    } else first.set(name,i);
  }
  return [...blocked];
}

// A write can reorder or replace children. Use the refreshed variables,
// never the requested expression or the setVariable acknowledgement.
function readbackIndex(variables,before) {
  const named=row=>row.name===before.name;
  const index=variables.findIndex(named);
  if (index<0 || variables.findLastIndex(named)!==index) return -1;
  const row=variables[index];
  return row.type===before.type && row.evaluateName===before.evaluateName &&
    row.memoryReference===before.memoryReference && readings([row]).get(row.name) ? index : -1;
}

/** Own the Studio inspector's frame handles for one suspension, and watches for one session. */
class StudioDebugInspector {
  constructor(reportWatches) {
    this.reportWatches=reportWatches;
    this.watches=new Set();
    this.arrayIndex=new WeakMap();
    this.roots=new Map();
    this.nextViewId=0;
  }

  release(keepSample=false) {
    this.roots.clear();
    this.memoryPages=undefined;
    this.frame=this.baseline=this.back=undefined;
    this.model=this.current=this.publish=this.cache=this.version=undefined;
    if (!keepSample) this.sample=undefined;
  }

  // Retain one completed view in its own bounded reference cache. A new
  // selection never inherits the old view's handles, watches or step chain.
  rememberFrame(record) {
    const {model,cache}=this;
    if (!frameReady(model) || model.error || !this.current() || this.session!==record.session ||
        !model.path.length || model.path.length>32 || cache.version!==record.valueVersion ||
        cache.get(variableKey(model.path.at(-1)))!==model.variables) return;
    const {frameId,viewId,scopes,path}=model;
    return {frameId,viewId,scopes,path,cache};
  }

  // Normal selection opens the default scope, even after browsing a child.
  // Only explicit Back restores the branch and its filters. Key by the
  // actual frame in this stack, never a function name or a recycled DAP id.
  rememberRoot({scopes,cache}) {
    const scope=defaultScope(scopes);
    if (!(scope?.variablesReference>0)) return;
    const variables=cache.get(scope.variablesReference);
    if (!variables) return;
    const path=[{name:scope.name,ref:scope.variablesReference}];
    if (!localScope({scopes,path})) return;
    retain(this.roots,this.frame,{scopes,path,variables},root=>root.variables.length+root.scopes.length);
  }

  async open(record,frame,current,publish,context,returning=false) {
    const {session}=record;
    if (this.session!==session) this.watches.clear();
    const sameStack=this.session===session && this.current?.();
    if (!sameStack || this.rootsVersion!==record.valueVersion) {
      this.roots.clear();
      this.rootsVersion=record.valueVersion;
    }
    const saved=returning && sameStack && this.back?.frameId===frame.id &&
      this.back.cache.version===record.valueVersion ? this.back : undefined;
    const root=!returning && this.roots.get(frame);
    this.roots.delete(frame);
    this.back=this.rememberFrame(record);
    if (this.back) this.rememberRoot(this.back);
    const previous=this.session===session && context?.from && this.sample?.token===context.from &&
      this.sample.key===context.key && this.sample.version===record.valueVersion ? this.sample : undefined;
    const interrupted=this.session===session && (this.sample?.followingPending || this.sample?.follow && !previous);
    this.baseline=previous ? undefined : frameBaseline(this,record,frame);
    this.frame=frame;
    this.sample=context;
    if (context) {
      context.version=record.valueVersion;
      context.followingPending=Boolean(previous?.follow);
    }
    this.session=session;
    const model={frameId:frame.id,pc:frame.instructionPointerReference,scopes:[],variables:[],path:[],watches:[]};
    if (interrupted) model.followNotice='context';
    this.model=model;
    this.current=()=>this.model===model && current();
    this.version=()=>record.valueVersion;
    this.cache=saved?.cache || new Map();
    if (this.back) model.back={frameId:this.back.frameId,viewId:this.back.viewId};
    let candidateRows,shownPath,compared,localValues,stepDelta;
    this.publish=()=>{
      if (this.back && this.back.cache.version!==record.valueVersion) this.back=undefined;
      if (!this.back) delete model.back;
      if (context && context.version!==record.valueVersion && model.following) {
        this.stopFollowing('write');
        model.canFollow=false;
        model.variables=[];
        model.watches=[];
      }
      if (shownPath!==model.path || candidateRows!==model.variables) {
        shownPath=model.path;
        model.viewId=++this.nextViewId;
      }
      const base=this.baseline;
      if (base && (record.valueVersion!==base.version || model.error)) this.baseline=compared=undefined;
      if (candidateRows!==model.variables) {
        candidateRows=model.variables;
        localValues=stepDelta=undefined;
        model.watchCandidates=watchCandidates(model.variables);
        const page=model.path.at(-1)?.page;
        if (page && !this.arrayIndex.has(model.variables)) {
          const names=new Set(model.watchCandidates.filter(Boolean));
          this.arrayIndex.set(model.variables,{start:page.start,names});
        }
        delete model.editStale;
        if (record.capabilities?.supportsSetVariable) model.blockedEdits=blockedEdits(model.variables);
        this.candidateVersion=this.cache.version;
        compared=undefined;
        if (this.baseline && model.path.length===1 && localScope(model)===base.scope) {
          const rows=compare(model.variables,readings(model.variables,true),base.values);
          if (rows.some(row=>row.previous!==undefined)) compared=rows;
        }
      }
      if (this.cache.version===record.valueVersion && model.path.at(-1)?.page)
        model.watchPages=cachedWatchPages(this.cache,this.arrayIndex,model);
      else delete model.watchPages;
      const display=()=>compared ? publish({...model,variables:compared,comparedFrameId:base.id}) : publish(model);
      delete model.watchStep;
      if (!context || this.sample!==context || context.version!==record.valueVersion ||
          (!previous && (model.busy || model.error))) return display();
      const scope=localScope(model);
      model.canFollow=followable(model,scope);
      const root=model.path.length===1;
      // A watch refresh can publish the same locals while pending and
      // again on completion. Reuse only this table and its exact baseline.
      const locals=scope && (root || model.following || model.followFrom) && (localValues??=readings(model.variables));
      const watches=readings(model.watches);
      if (model.following) context.follow={viewId:model.viewId,values:locals,
        steps:model.path.slice(1).map(({name,key,page})=>({name,key,page}))};
      if (!model.busy && !model.error) {
        context.watches=watches;
        model.watchStep=watchStep(context,previous,model.watches);
        if (scope && root) Object.assign(context,{scope,locals});
      }
      if (!previous) return display();
      const before=root ? scope===previous.scope && previous.locals :
        model.followFrom && previous.follow?.values;
      if (locals && before && stepDelta?.before!==before)
        stepDelta={before,rows:compare(model.variables,locals,before)};
      publish({...model,previousLine:previous.line,
        variables:locals && before ? stepDelta.rows : model.variables,
        watches:compare(model.watches,watches,previous.watches)});
    };
    if (root || saved) {
      const view=saved || root;
      model.scopes=view.scopes;
      model.path=view.path;
      if (root) {
        this.cache.version=record.valueVersion;
        this.cache.set(root.path[0].ref,root.variables);
      } else model.restoredViewId=saved.viewId;
      model.variables=this.cache.get(variableKey(model.path.at(-1)));
      if (this.watches.size) return this.readWatches(model);
      model.busy=false;
      return this.publish();
    }
    await this.read(async valid=>{
      try {
        const {scopes=[]}=await session.customRequest('scopes',{frameId:frame.id});
        if (!valid()) return;
        const scope=defaultScope(scopes);
        model.scopes=scopes;
        if (scope) model.path=[{name:scope.name,ref:scope.variablesReference}];
      } catch(error) {
        if (!valid()) return;
        model.error=error.message;
      }
      return this.refresh_values(model,valid,previous);
    });
  }

  comparisonFrame(id,{inspection,frames,frame}) {
    // Use the host's published comparison, never a source path, line or
    // historical frame handle supplied by the webview.
    if (!this.current?.() || !frameReady(this.model) || !id || !inspection || this.model.error ||
        id?.frameId!==inspection.frameId || id?.viewId!==inspection.viewId) return;
    if (inspection.comparedFrameId!==undefined) {
      if (!this.baseline || this.baseline.version!==this.version() || this.baseline.id!==inspection.comparedFrameId) return;
      return frames.find(item=>item.id===inspection.comparedFrameId);
    }
    if (inspection.previousLine>0 && frame.id===inspection.frameId && this.sample?.version===this.version())
      return {...frame,line:inspection.previousLine};
  }

  watchLine(id) {
    const {sample,model}=this;
    const depth=sample?.watches?.get(id?.expression)?.depth;
    if (!depth || !this.current?.() || !model?.watchStep || model.busy ||
        id.viewId!==model.viewId || id.frameId!==model.frameId || sample.version!==this.version()) return;
    const index=sample.stops.findIndex(stop=>stop.token===id.stop);
    if (index>=0 && index<depth) return sample.stops[index].line;
  }

  async variables(path) {
    const item=path.at(-1), cache=this.cache, version=this.version();
    if (cache.version!==version) {cache.clear();cache.version=version;}
    const args={variablesReference:item.ref};
    if (item.page) {
      const {start,total,size}=item.page;
      Object.assign(args,{filter:'indexed',start,count:Math.min(total-start,size)});
    }
    const {variables=[]}=await this.session.customRequest('variables',args);
    retain(cache,variableKey(item),variables,items=>items.length);
    return variables;
  }

  navigate(op,id) {
    const {model,cache}=this;
    if (!id || id.frameId!==model.frameId || id.viewId!==model.viewId ||
        !Number.isSafeInteger(id.index) || id.index<0) return;
    let path;
    if (op==='arrayPage') {
      const item=model.path.at(-1),page=item?.page;
      if (!page || this.candidateVersion!==this.version() || id.index>=page.total ||
          id.index%page.size || page.start===id.index) return;
      path=[...model.path.slice(0,-1),{...item,page:{...page,start:id.index}}];
    } else if (op==='parent') {
      if (id.index>=model.path.length-1) return;
      path=model.path.slice(0,id.index+1);
    } else {
      const scope=op==='scope';
      const row=(scope ? model.scopes : model.variables)[id.index];
      if (!(row?.variablesReference>0) || (!scope && this.candidateVersion!==this.version())) return;
      const item={name:row.name,ref:row.variablesReference};
      if (!scope) {
        item.index=id.index;
        item.key=childKey(model.variables,id.index,model.path.at(-1));
        const page=arrayPage(this.session,row);
        if (page) item.page=page;
      }
      path=scope ? [item] : [...model.path,item];
    }
    if (op!=='arrayPage') this.stopFollowing();
    const ref=variableKey(path.at(-1));
    if (cache.version!==this.version() || !cache.has(ref)) {
      if (id.cachedOnly) return;
      return this.read(async()=>({path,variables:await this.variables(path)}));
    }
    // A cache hit needs neither a busy state nor another copy of the old rows.
    const variables=cache.get(ref);
    cache.delete(ref);cache.set(ref,variables);
    delete model.error;
    Object.assign(model,{path,variables});
    this.publish(model);
  }

  async watch(expression,frameId) {
    try {
      const {result}=await this.session.customRequest('evaluate',{expression,frameId,context:'watch'});
      return {expression,value:result};
    } catch (error) {return {expression,error:error.message};}
  }

  stopFollowing(notice) {
    if (this.sample) delete this.sample.follow;
    delete this.model.following;
    delete this.model.followFrom;
    this.model.followNotice=notice;
  }

  async followPath(model,valid,previous) {
    const {follow,scope}=previous;
    if (!scope || localScope(model)!==scope || model.error) return 'scope';
    let variables=model.variables;
    const path=[...model.path];
    for (const {name,key,page} of follow.steps) {
      if (this.sample.version!==this.version()) return 'write';
      const index=variables.findIndex(row=>row.name===name);
      if (childKey(variables,index,path.at(-1))!==key) return 'missing';
      const item={name,index,key,ref:variables[index].variablesReference};
      const fresh=arrayPage(this.session,variables[index],page?.start);
      if (fresh?.total!==page?.total) return 'missing';
      if (fresh) item.page=fresh;
      path.push(item);
      variables=await this.variables(path);
      if (!valid()) return;
      if (this.sample.version!==this.version()) return 'write';
    }
    Object.assign(this.sample,{scope,locals:readings(model.variables)});
    Object.assign(model,{variables,path,following:true,followFrom:follow.viewId});
  }

  async refresh_values(model,valid,previous,write) {
    let variables=[];
    try {
      if (model.path.length) variables=await this.variables(model.path);
    } catch(error) {
      if (!valid()) return;
      model.error=error.message;
    }
    if (!valid()) return;
    model.variables=variables;
    if (write) model.writeResult={from:write.from,
      index:this.version()===write.version ? readbackIndex(variables,write.row) : -1};
    if (previous?.follow) {
      try {
        model.followNotice=await this.followPath(model,valid,previous);
      } catch (error) {
        if (!valid()) return;
        model.error=error.message;
        model.followNotice='missing';
      }
      if (!valid()) return;
      this.sample.followingPending=false;
      if (this.sample.version!==this.version()) {
        model.variables=[];
        model.followNotice='write';
      }
    }
    if (this.watches.size) return this.readWatches(model,valid);
  }

  async readWatches(model,valid) {
    const expressions=[...this.watches];
    model.watches=expressions.map(expression=>({expression,value:'…'}));
    model.watchProgress=0;
    // A slow evaluation must not hide faster replies. Batch only unfinished
    // reads and let the final, ordered snapshot own comparisons and history.
    const read=async active=>{
      const version=this.version();
      let timer,done=0,updates=[];
      const flush=()=>{
        timer=undefined;
        if (!active() || version!==this.version()) return;
        this.reportWatches?.(updates,done);
        updates=[];
      };
      try {
        const watches=await Promise.all(expressions.map(async(expression,index)=>{
          const row=await this.watch(expression,model.frameId);
          updates.push({index,row});
          if (++done<expressions.length && !timer) timer=setTimeout(flush,80);
          return row;
        }));
        if (!active()) return;
        if (version!==this.version()) return {watches:expressions.map(expression=>({expression,invalidated:true}))};
        return {watches};
      } finally {
        clearTimeout(timer);
        delete model.watchProgress;
      }
    };
    if (!valid) return this.read(read);
    this.publish(model);
    return read(valid);
  }

  async read(operation) {
    const model=this.model,revision=this.revision=Symbol();
    const valid=()=>this.revision===revision && this.model===model && this.current();
    model.busy=true;delete model.error;delete model.writeResult;
    this.publish(model);
    try {
      const update=await operation(valid);
      if (valid()) Object.assign(model,update);
    } catch(error) {
      if (valid()) model.error=error.message;
    } finally {
      if (valid()) {model.busy=false;this.publish(model);}
    }
  }

  // Cache only explicitly visited pages. A new preview, refresh or variable
  // view starts a fresh window, even for the same opaque adapter handle.
  async previewMemory(id) {
    const {model,current,candidateVersion}=this;
    if (!current?.() || !id || id.frameId!==model.frameId || id.viewId!==model.viewId ||
        !Number.isSafeInteger(id.index) || !Number.isSafeInteger(id.request)) return;
    // Only the adapter knows what this handle means. Never parse the
    // displayed value, evaluate the name or accept an address from the UI.
    const memoryReference=model.variables[id.index]?.memoryReference;
    if (typeof memoryReference!=='string' || !memoryReference) return;
    const {frameId,viewId,index,request,offset=0}=id;
    if (!Number.isSafeInteger(offset) || offset%16!==0) return;
    const reply={frameId,viewId,index,request};
    if (model.busy || candidateVersion!==this.version()) return {...reply,stale:true};
    const prior=this.memoryPages;
    const continuing=prior && id.offset!==undefined && prior.viewId===viewId &&
      prior.index===index && prior.memoryReference===memoryReference;
    const previous=continuing && id.refresh && prior.pages.get(offset);
    if (!continuing || id.refresh)
      this.memoryPages={viewId,index,memoryReference,pages:new Map()};
    const {pages}=this.memoryPages;
    const cached=pages.get(offset);
    if (cached) {
      retain(pages,offset,cached,()=>1);
      return {...reply,...cached,cached:true};
    }
    let result;
    try {
      const args={memoryReference,count:16};
      if (offset) args.offset=offset;
      const {address,data}=await this.session.customRequest('readMemory',args);
      const bytes=Buffer.from(data || '','base64').subarray(0,16);
      result={address,hex:bytes.toString('hex')};
    } catch (error) {
      result={error:String(error.message || error)};
    }
    if (!current() || model.viewId!==viewId) return;
    if (candidateVersion!==this.version()) return {...reply,stale:true};
    if (result.hex) {
      retain(pages,offset,result,()=>1);
      // A handle can resolve to another address on reread. Compare only
      // the common prefix at the same address, and never cache a delta.
      if (previous && result.address && previous.address===result.address)
        reply.previousHex=previous.hex.slice(0,result.hex.length);
    }
    return {...reply,...result};
  }

  async act(op,id,capabilities) {
    if (!this.current?.() || this.model.busy) return;
    const {model,session}=this;
    if (op==='followPath') {
      if (!id || id.frameId!==model.frameId || id.viewId!==model.viewId || typeof id.enabled!=='boolean' ||
          id.enabled===Boolean(model.following)) return;
      if (!id.enabled) {
        // Keep the comparison already on screen until the user moves away.
        delete this.sample.follow;
        model.following=false;
      } else if (model.canFollow && !model.error && this.sample) {
        if (this.sample.version===this.version()) model.following=true;
        else {
          this.stopFollowing('write');
          model.canFollow=false;
          model.variables=[];
        }
      } else return;
      return this.publish(model);
    }
    if (op==='watchVariable') {
      if (!id || id.frameId!==model.frameId || id.ref!==model.path.at(-1)?.ref ||
          !Number.isSafeInteger(id.index) || !id.expression || id.expression!==model.watchCandidates[id.index] ||
          this.candidateVersion!==this.version() || this.watches.has(id.expression)) return;
      const {expression,index}=id;
      this.watches.add(expression);
      model.watches=[...model.watches,{expression,value:model.variables[index].value}];
      this.publish(model);
      return;
    }
    if (op==='scope' || op==='expand' || op==='parent' || op==='arrayPage') return this.navigate(op,id);
    if (op==='watchAdd' || op==='watchRemove') {
      if (typeof id!=='string' || !id.trim()) return;
      const expression=id.trim();
      if (op==='watchRemove') {
        if (!this.watches.delete(expression)) return;
        model.watches=model.watches.filter(row=>row.expression!==expression);
        this.publish(model);
        return;
      }
      if (this.watches.has(expression)) return;
      this.cache.clear();
      this.roots.clear();
      this.back=undefined;
      this.watches.add(expression);
      return this.read(async()=>({watches:[...model.watches,await this.watch(expression,model.frameId)]}));
    }
    if (op==='setValue' && capabilities.supportsSetVariable) {
      if (!id || id.frameId!==model.frameId || id.viewId!==model.viewId || !id.ref ||
          id.ref!==model.path.at(-1)?.ref || !Number.isSafeInteger(id.index) ||
          typeof id.value!=='string' || !id.value.trim() ||
          (model.blockedEdits ?? blockedEdits(model.variables)).includes(id.index)) return;
      const row=model.variables[id.index];
      if (!row || row.name!==id.name || row.value===id.value) return;
      if (this.candidateVersion!==this.version()) {
        model.editStale=true;
        return this.publish();
      }
      return this.read(async valid=>{
        await session.customRequest('setVariable',{variablesReference:id.ref,name:row.name,value:id.value});
        if (!valid()) return;
        this.cache.clear();
        this.roots.clear();
        this.stopFollowing(model.following ? 'write' : undefined);
        model.canFollow=false;
        this.sample=this.baseline=this.back=undefined;
        model.variables=[];
        model.watches=[];
        delete model.listing;
        delete model.unreadableBytes;
        delete model.listingKind;
        model.writeResult={from:id.viewId};
        this.publish(model);
        return this.refresh_values(model,valid,undefined,{from:id.viewId,row,version:this.version()});
      });
    }
    const address=typeof id==='string' && (id.trim() || model.pc);
    if (!address || !/^(?:0x[\da-f]+|\d+)$/i.test(address)) return;
    if (op==='memory' && capabilities.supportsReadMemoryRequest) {
      return this.read(async()=>{
        const {address:base,data,unreadableBytes}=await session.customRequest('readMemory',{memoryReference:address,count:64});
        const bytes=Buffer.from(data || '','base64');
        const lines=[];
        for(let offset=0;offset<bytes.length;offset+=16) {
          const hex=bytes.subarray(offset,offset+16).toString('hex').match(/../g).join(' ');
          lines.push('0x'+(BigInt(base)+BigInt(offset)).toString(16)+'  '+hex);
        }
        return {listing:lines,unreadableBytes,listingKind:'memory'};
      });
    }
    if (op==='assembly' && capabilities.supportsDisassembleRequest) {
      return this.read(async()=>{
        const {instructions=[]}=await session.customRequest('disassemble',{memoryReference:address,instructionCount:16});
        return {listing:instructions.map(i=>i.address+'  '+i.instruction),unreadableBytes:0,listingKind:'assembly'};
      });
    }
  }
}

module.exports={StudioDebugInspector,frameReady};
