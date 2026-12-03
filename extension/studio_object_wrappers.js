'use strict';

const actions=new Set(['acquire','release','read','write','readwrite','access']);
const object_ref=o=>JSON.stringify([o.uri,o.name,o.kind,!!o.file_local]);
const fn_ref=f=>JSON.stringify([f.uri,f.name,f.signature]);
const forwards=(fn,site)=>fn?.forwardAt?.line===site.line && fn.forwardAt?.column===site.column;
const pending=new Map();

// Only propagate beyond a caller if it delegates its entire body to the callee.
// Other known callers are use sites, even when they have no known path from main.
function wrapper_index(model) {
  const functions=new Map(),identities=new Map(),incoming=new Map();
  const build=new Map((model.files || []).map(f=>[f.uri,f.inBuild!==false]));
  for (const fn of model.functions) {
    functions.set(fn.id,fn);
    const key=fn_ref(fn);
    identities.set(key,identities.has(key)?null:fn);
    if (fn.conditional) continue;
    for (const site of fn.calls) {
      if (site.direction!=='call' || site.targets?.length!==1 || site.conditional || site.shadowed) continue;
      const id=site.targets[0];
      if (!incoming.has(id)) incoming.set(id,[]);
      incoming.get(id).push({site,fn});
    }
  }
  return {functions,identities,incoming,build};
}

function resolve_wrappers(index,item,records) {
  const roots=[],links=[],sites=new Set(),queue=[],visited=new Set();
  function root(fn,operation,source,extra) {
    roots.push({id:fn?.id,operation,source,...extra});
    if (fn) queue.push(fn.id);
  }
  for (const [useIndex,use] of item.uses.entries()) {
    if (use.role!=='api') continue;
    const fn=index.functions.get(use.owner);
    if (!fn?.forwardAt || fn.conditional) continue;
    const site=fn.calls.find(s=>forwards(fn,s) && s.name===use.operation && !s.conditional && !s.shadowed);
    if (site && site.object_id!==undefined && site.object_id===item.kernelId)
      root(fn,use.operation,'auto',{use:useIndex});
  }
  for (const record of records) {
    const fn=index.identities.get(record.fn);
    root(fn,record.action,'manual',{ref:record.fn,name:record.name,path:record.path});
  }
  for (let i=0;i<queue.length;i++) {
    const id=queue[i];if (visited.has(id)) continue;
    visited.add(id);
    for (const {site,fn} of index.incoming.get(id) || []) {
      if (index.build.get(fn.uri)!==index.build.get(item.uri) || sites.has(site.id)) continue;
      const forwarding=forwards(fn,site);
      links.push({from:fn.id,to:id,site:site.id,forwarding});sites.add(site.id);
      if (forwarding) queue.push(fn.id);
    }
  }
  return {roots,links,sites};
}

class object_wrappers {
  constructor(flow,state,send) {
    this.flow=flow;this.state=state;this.send=send;
    this.prefix='objectWrappers.v1:'+flow.application.toString()+':';
  }
  async handle(message) {
    const {key,request,revision,change,fn,operation,ref}=message,{flow}=this;
    const current=()=>flow.api.workspace.isTrusted && !flow.disposed && flow.serial===revision &&
      flow.indexed_model?.revision===revision && flow.by_object?.has(key);
    if (!current()) return;
    const item=flow.by_object.get(key),object=object_ref(item),store=this.prefix+object,model=flow.indexed_model;
    if (this.model!==model) {this.model=model;this.index=wrapper_index(model);this.selection=undefined;}
    const unique=model.trackedObjects.filter(o=>object_ref(o)===object).length===1;
    const records=()=>unique && this.state?this.state.get(store,[]):[];
    let error;
    if (change) {
      const update=async()=>{
        if (!current()) return;
        if (!unique || !this.state || !actions.has(operation)) {error='identity';return;}
        const rows=records();
        if (change==='add') {
          const f=this.index.functions.get(fn);
          if (!f || this.index.identities.get(fn_ref(f))!==f || this.index.build.get(f.uri)!==this.index.build.get(item.uri)) {error='identity';return;}
          const record={fn:fn_ref(f),action:operation,name:f.name,path:f.path};
          if (rows.some(r=>r.fn===record.fn && r.action===operation)) {error='duplicate';return;}
          await this.state.update(store,[...rows,record]);
        } else if (change==='remove') {
          const retained=rows.filter(r=>r.fn!==ref || r.action!==operation);
          if (retained.length!==rows.length) await this.state.update(store,retained.length?retained:undefined);
        }
      };
      const work=(pending.get(store) || Promise.resolve()).then(update);
      const settled=work.catch(()=>{error='save';});
      pending.set(store,settled);
      await settled;if (pending.get(store)===settled) pending.delete(store);
    }
    if (!current()) return;
    const {sites,...data}=resolve_wrappers(this.index,item,records());
    this.selection={revision,key,sites};
    await this.send({type:'projectObjectWrappers',revision,key,request,...data,error});
  }
  accept(item,site) {
    return this.selection?.key===item.key && this.selection.revision===this.flow.serial && this.selection.sites.has(site);
  }
}
module.exports={object_wrappers};
