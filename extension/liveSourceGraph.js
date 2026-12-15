'use strict';

const {read_source_buffer} = require('./threadSource');
const {annotate_relations}=require('./source_relation_context');
const max_bytes = 256 * 1024;
const max_relations = 1000;

// Only flip arrows for APIs that explicitly deliver data, a resource or a permit to the caller.
const inbound = new Set(['k_msgq_get','k_msgq_peek','k_msgq_peek_at','k_fifo_get','k_lifo_get','k_queue_get',
  'k_pipe_get','k_pipe_read','k_sem_take','k_stack_pop','k_mem_slab_alloc','k_event_wait','k_event_wait_all',
  'k_event_wait_safe','k_event_wait_all_safe','k_poll_signal_check']);
const outbound = new Set(['k_msgq_put','k_msgq_put_front','k_fifo_put','k_lifo_put','k_queue_append','k_queue_prepend',
  'k_pipe_put','k_pipe_write','k_sem_give','k_stack_push','k_event_post','k_event_set','k_poll_signal_raise']);

function node(name,kind,line,conditional=false) { return conditional ? {name,kind,line,conditional} : {name,kind,line}; }

function declaration_index(rows) {
  const by_name = new Map();
  for (const row of rows) by_name.set(row.name, by_name.has(row.name) ? undefined : row);
  return by_name;
}

/** Build per-file static relationships. An unresolved symbol still links to its use site. */
function diagram(records,types,unlimited) {
  const limit=unlimited?Infinity:max_relations;
  const functions = declaration_index(records.functions), objects = declaration_index(records.objects);
  const owners = new Map(records.functions.map(row=>[row.id,row]));
  const function_node = record => ({...node(record.name,'function',record.line,record.conditional),id:record.id});
  function target(name,line) {
    const definition=functions.get(name);
    if (definition) return function_node(definition);
    const use=node(name,'reference',line);
    if (functions.has(name)) use.ambiguous=true;
    return use;
  }
  const entries = [], calls = [], signals = [], macroSites = [];
  const diagnostics=new Map();
  for (const {id,rule,messages} of records.diagnostics) {
    if (!diagnostics.has(id)) diagnostics.set(id,[]);
    diagnostics.get(id).push({rule,messages});
  }
  let total = 0;
  function relation(group,source,destination,operation,at,direction,declaration) {
    total++;
    if (group.length >= limit) return;
    const args=(at.args || []).join(', ');
    const preview=unlimited?args:direction==='unexpanded' && args.length>240 ? args.slice(0,239)+'…' : args.slice(0,240);
    const site={source,destination,operation,line:at.line,column:at.column,lookupName:at.lookupName,
      conditional:at.conditional,shadowed:at.shadowed,direction,arguments:preview};
    if (at.work) site.work=at.work;
    if (declaration || diagnostics.has(at.id)) site.concurrency={
      declaration:declaration && {line:declaration.line,kind:declaration.api,conditional:declaration.conditional},
      diagnostics:diagnostics.get(at.id)};
    group.push(site);
  }
  for (const thread of records.threads) {
    relation(entries,node(thread.name,'thread',thread.line),target(thread.entry,thread.line),
      thread.api,thread,'entry');
  }
  for (const site of records.macroSites) {
    relation(macroSites,function_node(owners.get(site.ownerId)),node(site.name,'reference',site.line),
      site.name,site,'unexpanded');
  }
  for (const call of records.calls) {
    const fn = owners.get(call.ownerId) || functions.get(call.owner);
    const actor = fn ? function_node(fn) : node(call.owner,'reference',call.line);
    const objectName=call.object || call.member;
    if (!objectName) {
      const callee=call.indirect || call.memberUse ? node(call.name,'reference',call.line) : target(call.name,call.line);
      relation(calls,actor,callee,call.name,call,call.indirect?'indirect':'call');
      continue;
    }
    const object = !call.shadowed && objects.get(objectName);
    const endpoint = node(objectName,object ? 'object' : 'reference',object?.line || call.line,object?.conditional);
    const receives = inbound.has(call.name);
    relation(signals, receives ? endpoint : actor, receives ? actor : endpoint, call.name,call,
      receives ? 'in' : outbound.has(call.name) ? 'out' : 'access',object);
  }
  const symbols = [...types,...records.functions.map(r=>({...function_node(r),column:r.column,endLine:r.endLine,signature:r.signature,file_local:r.fileLocal,forwardAt:r.forwardAt})),
    ...records.objects.map(r=>({...node(r.name,r.api,r.line,r.conditional),column:r.column,external:r.external,file_local:r.fileLocal,
      handler:r.args.length===2 && /^K_WORK(?:_DELAYABLE|_USER)?_DEFINE$/.test(r.api)?/^\s*&?\s*([A-Za-z_]\w*)\s*$/.exec(r.args[1])?.[1]:undefined}))].sort((a,b)=>a.line-b.line);
  return {entries,calls,signals,macroSites,interrupts:records.interrupts,symbols:symbols.slice(0,limit),
    omitted:total-entries.length-calls.length-signals.length-macroSites.length+Math.max(0,symbols.length-limit)};
}

function inspect_buffer(file, source, {unlimited=false}={}) {
  if (!unlimited && Buffer.byteLength(source,'utf8') > max_bytes) return {issue:'size'};
  const lexical=read_source_buffer(file,source,false,{unlimited});
  const {records,types,class_diagram,coverage,issue,line}=lexical;
  if (issue) return {issue,line};
  const graph={...diagram(records,types,unlimited),class_diagram,coverage};
  annotate_relations(graph,source,lexical);
  return {graph};
}

module.exports = {inspect_buffer,max_bytes};
