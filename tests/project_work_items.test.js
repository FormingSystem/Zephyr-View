'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');
const {index_object_file}=require('../extension/source_object_index');
const {build_project_flow,studio_project_flow}=require('../extension/studio_project_flow');
const {pack_model,unpack_model}=require('../extension/media/threadStudio/project_object_transfer');

const uri=path=>({path,scheme:'vscode-remote',authority:'workspace',toString:()=>'vscode-remote://workspace'+path,
  with:({path})=>uri(path)});
function file(path,lines,inBuild=true) {
  const text=lines.join('\n'),{graph}=inspect_buffer(path,text,{unlimited:true});
  graph.includes=direct_includes(text);
  graph.object_index=index_object_file(text,graph,path);
  return {uri:uri('/app/'+path),path,inBuild,graph:JSON.parse(JSON.stringify(graph))};
}
const calls=model=>model.functions.flatMap(fn=>fn.calls);
const object=(model,id)=>model.objects.find(row=>row.id===id);
const submitted=(model,item)=>item.submissions.map(id=>calls(model).find(site=>site.id===id));

test('work definitions retain registration and submission handles without adding a synchronous call',()=>{
  const model=build_project_flow([file('events.c',[
    'static void save_work_fn(struct k_work *w) { commit_config(); }',
    'static void save_user(struct k_work_user *w) {}',
    'static K_WORK_DEFINE(save_work, save_work_fn);',
    'K_WORK_DELAYABLE_DEFINE(retry, &save_work_fn);',
    'K_WORK_USER_DEFINE(user_work, save_user);',
    'static struct k_work_q my_queue;',
    'void key_isr(void) {',
    '  k_work_submit(&save_work); k_work_submit_to_queue(&my_queue, &save_work);',
    '  k_work_schedule(&retry, K_MSEC(10)); k_work_reschedule(&retry, K_NO_WAIT);',
    '  k_work_schedule_for_queue(select_queue(a,b), &retry, K_SECONDS(1));',
    '  k_work_reschedule_for_queue(&my_queue, &retry, K_NO_WAIT);',
    '  k_work_user_submit_to_queue(&user_queue, &user_work);',
    '  k_work_cancel(&save_work); k_work_cancel_delayable(&retry); k_work_flush(&save_work, &sync);',
    '  k_work_submit(&retry); k_work_schedule(&save_work, K_NO_WAIT);',
    '  k_work_queue_start(&my_queue, stack, size, 1, NULL);',
    '}'
  ])]);
  const [save,retry,user]=model.workItems;
  assert.equal(model.workItems.length,3);
  for (const row of model.workItems) {
    assert.equal(row.objectId,row.registrationId);
    assert.equal(model.locations.get(row.registrationId).row.name,object(model,row.objectId).name);
    assert.equal(model.locations.get(row.handlerId).row.kind,'function');
    for (const site of submitted(model,row)) {
      assert.equal(site.object_id,row.objectId);
      assert.equal(site.object,object(model,row.objectId).name);
      assert.equal(model.locations.get(site.id).row.operation,site.name);
      assert.equal(site.targets,undefined);
    }
  }
  assert.deepEqual(submitted(model,save).map(c=>c.name),['k_work_submit','k_work_submit_to_queue']);
  assert.notEqual(submitted(model,save)[0].column,submitted(model,save)[1].column);
  assert.deepEqual(submitted(model,retry).map(c=>c.name),[
    'k_work_schedule','k_work_reschedule','k_work_schedule_for_queue','k_work_reschedule_for_queue'
  ]);
  assert.deepEqual(submitted(model,user).map(c=>c.name),['k_work_user_submit_to_queue']);
  const roles=name=>model.trackedObjects.find(obj=>obj.name===name).uses.filter(u=>u.operation==='k_work_submit_to_queue');
  assert.equal(roles('save_work')[0].role,'api');
  assert.equal(roles('my_queue')[0].role,'address');
});

test('dynamic registration points to the initializer while a visible extern identifies the defining object',()=>{
  const model=build_project_flow([
    file('events.h',['extern struct k_work save;']),
    file('events.c',[
      'struct k_work save;',
      'static struct k_work_delayable later;',
      'static struct k_work_user user_job;',
      'static void callback(struct k_work *work) {}',
      'static void user_cb(struct k_work_user *work) {}',
      'void setup(void) { k_work_init(&save, &callback); k_work_init_delayable(&later, callback);',
      '  k_work_user_init(&user_job, user_cb); }',
      'void request(void) { k_work_reschedule(&later, K_NO_WAIT); }'
    ]),
    file('send.c',['#include "events.h"','void send(void) { k_work_submit(&save); }']),
    file('other.c',['void missing_decl(void) { k_work_submit(&save); }'])
  ]);
  assert.deepEqual(model.workItems.map(row=>[
    object(model,row.objectId).name,model.locations.get(row.handlerId).row.name,
    model.locations.get(row.registrationId).row.operation,submitted(model,row).map(site=>site.path)
  ]),[
    ['save','callback','k_work_init',['send.c']],
    ['later','callback','k_work_init_delayable',['events.c']],
    ['user_job','user_cb','k_work_user_init',[]]
  ]);
});

test('file-local names, local shadows and excluded sources cannot cross-link work queues',()=>{
  const source=[
    'static void handle(struct k_work *work) {}',
    'static K_WORK_DEFINE(job, handle);',
    'static void publish(void) { k_work_submit_to_queue(&queue, &job); }',
    'static void param(struct k_work job) { k_work_submit(&job); }',
    'static void scoped(void) { struct k_work job; k_work_submit(&job); }',
    'static void another(void) { struct k_work unused, job; k_work_submit(&job); }',
    'static void local(void) { K_WORK_DEFINE(job, handle); k_work_submit(&job); }',
    'static void unknown(struct k_work *p) { k_work_submit(p); k_work_submit(&frame.job); }'
  ];
  const model=build_project_flow([file('a.c',source),file('b.c',source),file('excluded.c',source,false)]);
  assert.deepEqual(model.workItems.map(row=>[
    object(model,row.objectId).path,model.locations.get(row.handlerId).file.path,
    submitted(model,row).map(site=>[site.path,site.line])
  ]),[['a.c','a.c',[['a.c',3]]],['b.c','b.c',[['b.c',3]]]]);
});

test('overloads, shadows and possible rebindings suppress a handler while guarded sites retain their state',()=>{
  const source=[
    'static void handler(struct k_work *w) {}',
    'static void alternate(struct k_work *w) {}',
    'void ambiguous(struct k_work *w) {}',
    'K_WORK_DEFINE(first, handler);',
    'K_WORK_DEFINE(overload, ambiguous);',
    'K_WORK_DEFINE(missing, unknown);',
    'struct k_work pointer;',
    'struct k_work second;',
    'K_WORK_DEFINE(maybe, handler);',
    'K_WORK_DEFINE(valid, handler);',
    'void init(void (*handler)(struct k_work *)) {',
    '  k_work_init(&pointer, handler); k_work_init(&first, alternate);',
    '  k_work_init(&second, alternate); k_work_init(&second, handler);',
    '#ifdef CONDITIONAL',
    '  k_work_init(&maybe, alternate); k_work_submit(&valid);',
    '#endif',
    '  k_work_submit(&valid);',
    '}',
    'struct k_work local_pointer;',
    'void shadow(void) { void (*handler)(struct k_work *) = alternate; k_work_init(&local_pointer, handler); }'
  ];
  const model=build_project_flow([file('work.cpp',source),file('other.cpp',['void ambiguous(int n) {}'])]);
  assert.equal(model.workItems.length,1);
  assert.equal(object(model,model.workItems[0].objectId).name,'valid');
  assert.deepEqual(submitted(model,model.workItems[0]).map(site=>[site.line,site.conditional]),[[15,true],[17,false]]);
});

test('conditional registration is retained only for a unique work object and handler',()=>{
  const model=build_project_flow([file('options.c',[
    'void handle(struct k_work *work) {}',
    'static struct k_work dynamic;',
    '#ifdef CONFIG_SAVE',
    'K_WORK_DEFINE(job, handle);',
    'void setup(void) { k_work_init(&dynamic, handle); }',
    'void send(void) { k_work_submit(&job); k_work_submit(&dynamic); }',
    '#endif',
    '#if 0',
    'K_WORK_DEFINE(removed, handle);',
    '#endif'
  ])]);
  assert.equal(model.workItems.length,2);
  for (const row of model.workItems) {
    assert.equal(model.locations.get(row.registrationId).row.conditional,true);
    assert.equal(row.submissions.length,1);
    assert.equal(submitted(model,row)[0].conditional,true);
  }
});

test('application lookalikes, C++ methods and duplicate definitions are not Zephyr work evidence',()=>{
  const model=build_project_flow([
    file('custom.c',[
      'static void cb(struct k_work *work) {}',
      'K_WORK_DEFINE(job, cb);',
      'K_WORK_DEFINE(duplicate, cb);',
      'struct k_work dynamic;',
      'int k_work_submit(struct k_work *p) { return 0; }',
      'void k_work_init(struct k_work *p, void (*fn)(struct k_work *)) {}',
      'void send(void) { k_work_init(&dynamic, cb); k_work_submit(&job); }'
    ]),
    file('foreign.cpp',[
      'static void other(struct k_work *work) {}',
      'K_WORK_DEFINE(duplicate, other);',
      'K_WORK_DEFINE(owned, other);',
      'void send_cpp() { q.k_work_submit(&owned); q->k_work_submit(&owned); ns::k_work_submit(&owned); }'
    ])
  ]);
  assert.deepEqual(model.workItems.map(row=>[object(model,row.objectId).name,row.submissions]),[['job',[]],['owned',[]]]);
});

test('indexing the Zephyr kernel implementation preserves only the unqualified work API',()=>{
  const kernel=file('zephyr/kernel/work.c',['int k_work_submit(struct k_work *work) { return 0; }']);
  kernel.applicationRoot=false;
  const model=build_project_flow([kernel,file('send.cpp',[
    'static void handler(struct k_work *work) {}',
    'static K_WORK_DEFINE(job, handler);',
    'void send() { ns::k_work_submit(&job); queue.k_work_submit(&job); queue->k_work_submit(&job);',
    '  k_work_submit(&job); }'
  ])]);
  assert.deepEqual(submitted(model,model.workItems[0]).map(site=>site.line),[4]);
});

test('projectFlow sends work evidence through the packed webview protocol with live location handles',async()=>{
  const source=file('app.c',[
    'void save(struct k_work *w) {}',
    'K_WORK_DEFINE(job, save);',
    'void post(void) { k_work_submit(&job); }',
    ...Array.from({length:128},(_,n)=>'int value_'+n+';')
  ]);
  let message;
  const flow={
    serial:0,application:uri('/app'),dirty:new Set(),api:{workspace:{isTrusted:true}},
    listen(){},clear_object_trace(){},finish_analysis(){},
    discover:async()=>({mode:'application'}),scan:async()=>({files:[source]}),
    send:value=>{message=pack_model(value);}
  };
  await studio_project_flow.prototype.refresh.call(flow);
  assert.equal(message.status,'ready');
  assert.equal(message.objectTable.version,1);
  const received=unpack_model(JSON.parse(JSON.stringify(message)));
  assert.deepEqual(received.workItems,flow.indexed_model.workItems);
  const [row]=received.workItems;
  assert.equal(flow.locations.get(row.objectId).row.name,'job');
  assert.equal(flow.locations.get(row.handlerId).row.name,'save');
  assert.equal(flow.locations.get(row.submissions[0]).line,3);
});
