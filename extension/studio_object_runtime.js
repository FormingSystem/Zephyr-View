'use strict';

const {uri_key}=require('./sourceHeaderDiscovery');
const identifier=/^[A-Za-z_]\w*$/;

// Qualify file objects in GDB so a same-named local in frame zero cannot
// replace the selected declaration. Expressions are assembled from indexed names.
function debugger_expression({item,definition,owner},paused) {
  const root=item.rootName || item.name,fields=item.memberPath || [];
  if (!identifier.test(root) || !Array.isArray(fields) || !fields.every(field=>identifier.test(field))) return;
  let base=root;
  if (item.owner!==undefined) {
    if (uri_key(paused.source)!==uri_key(definition.uri) || owner?.row.name!==paused.frame.name) return;
    // Without an unambiguous lexical binding at this stop, withhold the value.
    if (item.runtimeAmbiguous) return;
    if (item.scope) {
      if (paused.frame.line<item.scope.startLine || paused.frame.line>item.scope.endLine) return;
    } else if (!item.uses.some(row=>row.line===paused.frame.line && row.uri===item.uri)) return;
  } else {
    const file=definition.uri.fsPath?.replaceAll('\\','/');
    if (!file || /['\r\n\0]/.test(file)) return;
    base="'"+file+"'::"+root;
  }
  return [base,...fields].join('.');
}

function address_of(reply) {
  const value=/^(?:\([^()]*\)\s*)?(0x[0-9a-f]+)(?:\s+<([^>]+)>)?(?:\s|$)/i.exec(reply?.result || '');
  if (!value) return;
  return {address:'0x'+BigInt(value[1]).toString(16),symbol:value[2]};
}

class StudioObjectRuntime {
  constructor(api,send) {this.api=api;this.send=send;}
  select(selection) {
    this.selection=selection;
    this.refresh();
  }
  stopped(paused) {this.paused=paused;this.refresh();}
  refresh() {
    const ticket=this.ticket=Symbol(),selected=this.selection,paused=this.paused;
    if (!selected) return;
    const report=(state,details)=>this.send({type:'projectObjectRuntime',revision:selected.revision,key:selected.item.key,state,...details});
    report('idle');
    if (!paused?.current() || !this.api.workspace.isTrusted) return;
    const current=()=>this.ticket===ticket && paused.current() && this.api.workspace.isTrusted;
    this.inspect(selected,paused,current).then(result=>{
      if (current()) report(result?.state || 'unavailable',result);
    }).catch(()=>{if (current()) report('unavailable',{reason:'symbols'});});
  }

  async inspect(selection,paused,current) {
    const {item,definition}=selection,workspace=this.api.workspace;
    if (!definition || definition.inBuild===false || definition.stale) return {reason:'image'};
    if (workspace.textDocuments.some(doc=>doc.isDirty && uri_key(doc.uri)===uri_key(definition.uri)) ||
        (await workspace.fs.stat(definition.uri)).mtime>paused.imageTime) return {reason:'source'};
    const expression=debugger_expression(selection,paused);
    if (!expression || !current()) return {reason:'scope'};
    if (item.owner!==undefined) {
      // An unqualified name can resolve to a global when an optimized local
      // disappeared. Require the debugger to expose that local in this frame.
      const {scopes}=await paused.session.customRequest('scopes',{frameId:paused.frame.id});
      const locals=scopes?.find(s=>s.presentationHint==='locals');
      if (!locals?.variablesReference || !current()) return {reason:'scope'};
      const {variables}=await paused.session.customRequest('variables',{variablesReference:locals.variablesReference});
      if (!variables?.some(v=>v.name===(item.rootName || item.name))) return {reason:'scope'};
    }
    const evaluate=async text=>{
      if (!current()) return;
      const reply=await paused.session.customRequest('evaluate',{expression:text,frameId:paused.frame.id,context:'watch'});
      return address_of(reply);
    };
    const [storage,target]=await Promise.all([
      evaluate('(void*)&('+expression+')').catch(()=>undefined),
      item.isPointer?evaluate('(void*)('+expression+')').catch(()=>undefined):undefined
    ]);
    if (!storage && !target) return {reason:'symbols'};
    return {state:'resolved',expression:item.debugExpression || item.name,address:storage?.address,
      targetAddress:target?.address,symbol:target?.symbol,reason:item.isPointer && !target?'symbols':undefined};
  }
}

module.exports={StudioObjectRuntime};
