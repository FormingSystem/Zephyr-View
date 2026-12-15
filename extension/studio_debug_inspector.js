'use strict';

function localScope(model) {
  if (model.path.length!==1) return;
  const scope=model.scopes.find(item=>item.variablesReference===model.path[0].ref);
  if (scope && (scope.presentationHint==='locals' || /^locals?$/i.test(scope.name)) &&
      model.scopes.filter(item=>item.name===scope.name).length===1) return scope.name;
}

// Keep only comparable text, never handles. Two locals with the same spelling
// may be shadowing one another and must not be paired by their array position.
function readings(rows) {
  const values=new Map();
  for (const row of rows) {
    const key=row.expression ?? row.name;
    const readable=key && !values.has(key) && !row.error && !row.presentationHint?.lazy &&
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

// DAP supplies the expression. A display name alone cannot identify a field,
// register or shadowed local, and the inspector never invents an expression.
function watchCandidates(variables) {
  const counts=new Map();
  for (const {evaluateName} of variables) counts.set(evaluateName,(counts.get(evaluateName)||0)+1);
  return variables.map(({evaluateName:name,value,type,presentationHint})=>
    typeof name==='string' && counts.get(name)===1 && !presentationHint?.lazy &&
    /^(?:\$?[a-zA-Z_]\w*)(?:(?:\.|->|::)[a-zA-Z_]\w*|\[\d+\])*$/.test(name) &&
    typeof value==='string' && value!==type && !/^(?:|…|\.\.\.|<.*>)$/.test(value) ? name : null);
}

/** Own the Studio inspector's frame handles for one suspension, and watches for one session. */
class StudioDebugInspector {
  constructor() {
    this.watches=new Set();
    this.nextViewId=0;
  }

  release(keepSample=false) {
    this.model=this.current=this.publish=this.cache=this.version=undefined;
    if (!keepSample) this.sample=undefined;
  }

  async open(record,frame,current,publish,context) {
    const {session}=record;
    if (this.session!==session) this.watches.clear();
    const previous=this.session===session && context?.from && this.sample?.token===context.from &&
      this.sample.key===context.key && this.sample.version===record.valueVersion ? this.sample : undefined;
    this.sample=context;
    if (context) context.version=record.valueVersion;
    this.session=session;
    const model={frameId:frame.id,pc:frame.instructionPointerReference,scopes:[],variables:[],path:[],watches:[]};
    this.model=model;
    this.current=()=>this.model===model && current();
    this.version=()=>record.valueVersion;
    this.cache=new Map();
    let candidateRows,shownPath;
    this.publish=()=>{
      if (shownPath!==model.path || candidateRows!==model.variables) {
        shownPath=model.path;
        model.viewId=++this.nextViewId;
      }
      if (candidateRows!==model.variables) {
        candidateRows=model.variables;
        model.watchCandidates=watchCandidates(model.variables);
        this.candidateVersion=this.cache.version;
      }
      if (!context || this.sample!==context || context.version!==record.valueVersion ||
          (!previous && (model.busy || model.error))) return publish(model);
      const scope=localScope(model);
      const locals=scope && readings(model.variables), watches=readings(model.watches);
      if (!model.busy && !model.error) {
        context.watches=watches;
        if (scope) Object.assign(context,{scope,locals});
      }
      if (!previous) return publish(model);
      publish({...model,previousLine:previous.line,
        variables:compare(model.variables,locals,scope===previous.scope && previous.locals),
        watches:compare(model.watches,watches,previous.watches)});
    };
    await this.read(async valid=>{
      try {
        const {scopes=[]}=await session.customRequest('scopes',{frameId:frame.id});
        if (!valid()) return;
        const scope=scopes.find(s=>s.presentationHint==='locals') || scopes.find(s=>!s.expensive);
        model.scopes=scopes;
        if (scope) model.path=[{name:scope.name,ref:scope.variablesReference}];
      } catch(error) {
        if (!valid()) return;
        model.error=error.message;
      }
      return this.refresh_values(model,valid);
    });
  }

  async variables(path) {
    const ref=path.at(-1).ref, cache=this.cache, version=this.version();
    if (cache.version!==version) {cache.clear();cache.version=version;}
    const {variables=[]}=await this.session.customRequest('variables',{variablesReference:ref});
    // Share the previous 8 × 512 row budget across branches, including larger
    // arrays. A write or a new inspection invalidates the whole cache.
    if (variables.length<=4096) {
      let rows=variables.length;
      for (const items of cache.values()) rows+=items.length;
      while (cache.size>=8 || rows>4096) {
        const oldest=cache.keys().next().value;
        rows-=cache.get(oldest).length;
        cache.delete(oldest);
      }
      cache.set(ref,variables);
    }
    return variables;
  }

  navigate(op,id) {
    const {model,cache}=this;
    if (!id || id.frameId!==model.frameId || id.viewId!==model.viewId ||
        !Number.isSafeInteger(id.index) || id.index<0) return;
    let path;
    if (op==='parent') {
      if (id.index>=model.path.length-1) return;
      path=model.path.slice(0,id.index+1);
    } else {
      const scope=op==='scope';
      const row=(scope ? model.scopes : model.variables)[id.index];
      if (!(row?.variablesReference>0) || (!scope && this.candidateVersion!==this.version())) return;
      const item={name:row.name,ref:row.variablesReference};
      path=scope ? [item] : [...model.path,{...item,index:id.index}];
    }
    const ref=path.at(-1).ref;
    if (cache.version!==this.version() || !cache.has(ref))
      return this.read(async()=>({path,variables:await this.variables(path)}));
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

  async refresh_values(model,valid) {
    let variables=[];
    try {
      if (model.path.length) variables=await this.variables(model.path);
    } catch(error) {
      if (!valid()) return;
      model.error=error.message;
    }
    if (!valid()) return;
    model.variables=variables;
    if (!this.watches.size) return;
    // Make locals readable even if one watch takes a long time. A failed
    // locals request still permits independent watches on globals.
    const expressions=[...this.watches];
    model.watches=expressions.map(expression=>({expression,value:'…'}));
    this.publish(model);
    return {watches:await Promise.all(expressions.map(expression=>this.watch(expression,model.frameId)))};
  }

  async read(operation) {
    const model=this.model,revision=this.revision=Symbol();
    const valid=()=>this.revision===revision && this.model===model && this.current();
    model.busy=true;delete model.error;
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

  async act(op,id,capabilities) {
    if (!this.current?.() || this.model.busy) return;
    const {model,session}=this;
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
    if (op==='scope' || op==='expand' || op==='parent') return this.navigate(op,id);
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
      this.watches.add(expression);
      return this.read(async()=>({watches:[...model.watches,await this.watch(expression,model.frameId)]}));
    }
    if (op==='setValue' && capabilities.supportsSetVariable && typeof id?.value==='string' &&
        model.variables.some(row=>row.name===id.name) && model.path.length) {
      return this.read(async valid=>{
        await session.customRequest('setVariable',{variablesReference:model.path.at(-1).ref,name:id.name,value:id.value});
        if (!valid()) return;
        this.cache.clear();
        this.sample=undefined;
        model.variables=[];
        model.watches=[];
        delete model.listing;
        delete model.unreadableBytes;
        delete model.listingKind;
        this.publish(model);
        return this.refresh_values(model,valid);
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

module.exports={StudioDebugInspector};
