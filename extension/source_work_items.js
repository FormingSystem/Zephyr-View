'use strict';

// Match actual Zephyr signatures. Queue control and cancellation operations do
// not submit work. Queue-specific variants pass the work object at index 1.
const work_api=new Map([
  ['k_work_init',                  {kind:'k_work',          args:2,init:true}],
  ['k_work_init_delayable',        {kind:'k_work_delayable',args:2,init:true}],
  ['k_work_user_init',             {kind:'k_work_user',     args:2,init:true}],
  ['k_work_submit',                {kind:'k_work',          args:1}],
  ['k_work_submit_to_queue',       {kind:'k_work',          args:2,queue:true}],
  ['k_work_user_submit_to_queue',  {kind:'k_work_user',     args:2,queue:true}],
  ['k_work_schedule',              {kind:'k_work_delayable',args:2}],
  ['k_work_reschedule',            {kind:'k_work_delayable',args:2}],
  ['k_work_schedule_for_queue',    {kind:'k_work_delayable',args:3,queue:true}],
  ['k_work_reschedule_for_queue',  {kind:'k_work_delayable',args:3,queue:true}]
]);

/** Index registration evidence separately from calls. A submission is not a
 * synchronous edge from its caller to the queue's eventual handler. */
function work_bindings(objects,locations,buildMembers,resolve) {
  const work=new Map(),definitions=new Map();
  const usable=row=>buildMembers.has(row.uri) && !locations.get(row.id).file.stale;
  // The object reader also covers multi-declarator locals and C++ scopes.
  function local(call,name) {
    const {file}=locations.get(call.id);
    const index=file.object_index || file.graph.object_index;
    return index?.localObjects?.some(({name:spelling,scope})=>spelling===name && scope &&
      (call.line>scope.startLine || call.line===scope.startLine && call.column>=scope.startColumn) &&
      (call.line<scope.endLine || call.line===scope.endLine && call.column<scope.endColumn));
  }
  function register(item,source,name) {
    const handlers=name && resolve(name,source.uri);
    // A second initialization may replace the first one on any execution path.
    if (item.registrationId!==undefined || handlers?.length!==1 || !usable(handlers[0])) {
      item.invalid=true;
      return;
    }
    item.registrationId=source.id;
    item.handlerId=handlers[0].id;
  }

  for (const obj of objects) {
    if (obj.external || !usable(obj)) continue;
    const kind=obj.kind.toLowerCase().replace(/^struct /,'').replace(/_define$/,'');
    if (!/^k_work(?:_delayable|_user)?$/.test(kind)) continue;
    const item={kind,objectId:obj.id,submissions:[]};
    const key=JSON.stringify([obj.file_local?obj.uri:null,obj.name]);
    if (definitions.has(key)) definitions.get(key).invalid=item.invalid=true;
    definitions.set(key,item);
    work.set(obj.id,item);
    if (obj.kind.endsWith('_DEFINE')) register(item,obj,obj.handler);
  }

  function kernel_api(call) {
    const candidates=resolve(call.name,call.uri);
    if (!candidates || candidates.length>1) return false;
    if (!candidates.length) return true;
    // A user-defined function with the same spelling is not a Zephyr API.
    const file=locations.get(candidates[0].id).file;
    return file.applicationRoot===false && /\/(?:kernel\/work\.c|include\/zephyr\/kernel\.h)$/.test(file.uri.path);
  }

  function use(obj,call) {
    const item=work.get(obj.id),api=work_api.get(call.name);
    if (!item || !api || !usable(call) || obj.file_local && obj.uri!==call.uri || !kernel_api(call)) return;
    const evidence=locations.get(call.id).row.work;
    if (api.init) {
      const handler=api.kind===item.kind && evidence?.handler;
      register(item,call,handler && !local(call,handler)?handler:undefined);
    } else if (evidence && api.kind===item.kind) item.submissions.push(call.id);
  }
  function result() {
    const rows=[];
    for (const {invalid,objectId,handlerId,registrationId,submissions} of work.values()) {
      if (registrationId!==undefined && !invalid) rows.push({objectId,handlerId,registrationId,submissions});
    }
    return rows;
  }
  return {use,result,local};
}

module.exports={work_api,work_bindings};
