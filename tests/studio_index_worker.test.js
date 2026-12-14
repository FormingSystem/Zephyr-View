'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {Worker}=require('node:worker_threads');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');
const {index_object_file,object_schema}=require('../extension/source_object_index');
const {StudioIndexWorker}=require('../extension/studio_index_worker');
const {studio_project_flow}=require('../extension/studio_project_flow');

const source={path:'/app/main.c',text:'#include "lock.h"\nK_MUTEX_DEFINE(lock);\nvoid take(void) { k_mutex_lock(&lock, K_FOREVER); }'};
const cpp={path:'/app/item.cpp',text:'struct Item { int value; }; Item item;\nint read() { return item.value; }'};

function expected({path,text}) {
  const {graph}=inspect_buffer(path,text,{unlimited:true});
  graph.includes=direct_includes(text);
  graph.object_index=index_object_file(text,graph,path);
  return graph;
}

test('a lazy worker serializes concurrent C and C++ requests without mixing results',async t=>{
  const indexer=new StudioIndexWorker();
  t.after(()=>indexer.dispose());
  assert.equal(indexer.worker,undefined);
  const first=indexer.index(source),second=indexer.index(cpp);
  await Promise.resolve();
  const worker=indexer.worker;
  assert.ok(worker instanceof Worker && worker.threadId>0);
  assert.deepEqual(await first,expected(source));
  assert.deepEqual(await second,expected(cpp));
  assert.equal(await indexer.index({...source,text:'/*'}),undefined);
  assert.deepEqual(await indexer.index(source),expected(source));
  assert.equal(indexer.worker,worker);
  assert.ok(!indexer.unavailable);
});

test('an idle thread exits and only the next cache miss restarts it',async t=>{
  const indexer=new StudioIndexWorker(15);
  t.after(()=>indexer.dispose());
  await indexer.index(source);
  const worker=indexer.worker;
  worker.ref();
  await once(worker,'exit');
  assert.equal(indexer.worker,undefined);
  assert.deepEqual(await indexer.index(cpp),expected(cpp));
  assert.notEqual(indexer.worker,worker);
});

test('unexpected worker exit falls back for the in-flight and queued files',async t=>{
  const indexer=new StudioIndexWorker();
  t.after(()=>indexer.dispose());
  const first=indexer.index(source),second=indexer.index(cpp);
  await Promise.resolve();
  await indexer.worker.terminate();
  assert.deepEqual(await first,expected(source));
  assert.deepEqual(await second,expected(cpp));
  assert.equal(indexer.worker,undefined);
});

test('startup failure keeps the existing parser and skips obsolete queued revisions',async t=>{
  const indexer=new StudioIndexWorker();
  t.after(()=>indexer.dispose());
  let launches=0,current=true;
  indexer.start=()=>{launches++;throw Error('Worker unavailable');};
  const first=indexer.index(source),obsolete=indexer.index(cpp,()=>current);
  current=false;
  assert.deepEqual(await first,expected(source));
  assert.equal(await obsolete,undefined);
  assert.deepEqual(await indexer.index(cpp),expected(cpp));
  assert.equal(launches,1);
});

test('disposing a busy indexer settles all requests without a local retry',async()=>{
  const indexer=new StudioIndexWorker();
  const first=indexer.index(source),second=indexer.index(cpp);
  await Promise.resolve();
  const exited=once(indexer.worker,'exit');
  indexer.dispose();
  assert.deepEqual(await Promise.all([first,second,indexer.index(source)]),[undefined,undefined,undefined]);
  await exited;
  assert.equal(indexer.worker,undefined);
});

test('cache hits need no worker, schema upgrades preserve lexical data, and dirty buffers stay in memory',async t=>{
  const uri={path:source.path,toString:()=>'file://'+source.path};
  const writes=[],counts={reused:0,parsed:0},cached=expected(source);
  const flow=Object.assign(Object.create(studio_project_flow.prototype),{
    api:{workspace:{isTrusted:true,asRelativePath:u=>u.path}},
    sources:{catalog:{authorized:async()=>true}},
    disk:{read:async()=>cached,write:async(...args)=>{writes.push(args);return true;}}
  });
  t.after(()=>flow.indexer?.dispose());
  const doc={getText:()=>source.text};
  const hit=await flow.index_file(uri,doc,undefined,counts,false);
  assert.equal(hit.graph,cached);assert.equal(flow.indexer,undefined);
  cached.object_index={schema:0};cached.coverage='reused lexical data';
  const upgraded=await flow.index_file(uri,doc,hit,counts,false);
  assert.equal(upgraded.graph.coverage,cached.coverage);
  assert.equal(upgraded.object_index.schema,object_schema);
  assert.equal(writes.length,1);
  const fresh=await flow.index_file(uri,{...doc,isDirty:true},upgraded,counts,true);
  assert.deepEqual(fresh.graph,expected(source));
  const stale=await flow.index_file(uri,{getText:()=>'/*'},fresh,counts,true);
  assert.ok(stale.stale);assert.equal(stale.graph,fresh.graph);
  assert.equal(writes.length,1);
  assert.deepEqual(counts,{reused:2,parsed:2});
});
