'use strict';

/** Own the Studio inspector's frame handles for one suspension, and watches for one session. */
class StudioDebugInspector {
  constructor() {
    this.watches=new Set();
  }

  async open(session,frame,current,publish) {
    if (this.session!==session) this.watches.clear();
    this.session=session;
    const model={frameId:frame.id,pc:frame.instructionPointerReference,scopes:[],variables:[],path:[],watches:[]};
    this.model=model;
    this.current=()=>this.model===model && current();
    this.publish=publish;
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
    const {variables=[]}=await this.session.customRequest('variables',{variablesReference:path.at(-1).ref});
    return variables;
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
    if (op==='scope' || op==='expand' || op==='parent') {
      const rows=op==='scope' ? model.scopes : model.variables;
      const row=rows.find(r=>r.variablesReference===id && id>0);
      let path=op==='scope' ? [] : model.path.slice();
      if (op==='parent' && path.length>1) path.pop();
      else if (row) path.push({ref:id,name:row.name});
      else return;
      return this.read(async()=>({path,variables:await this.variables(path)}));
    }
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
      this.watches.add(expression);
      return this.read(async()=>({watches:[...model.watches,await this.watch(expression,model.frameId)]}));
    }
    if (op==='setValue' && capabilities.supportsSetVariable && typeof id?.value==='string' &&
        model.variables.some(row=>row.name===id.name) && model.path.length) {
      return this.read(async valid=>{
        await session.customRequest('setVariable',{variablesReference:model.path.at(-1).ref,name:id.name,value:id.value});
        if (!valid()) return;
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
