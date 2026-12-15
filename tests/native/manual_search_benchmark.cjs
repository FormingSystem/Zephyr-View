'use strict';

// node tests/native/manual_search_benchmark.cjs <Zephyr checkout>
// Compare ranking on the same parsed rows with cold query caches. This is not
// a webview latency measurement. Never set a machine-dependent CI threshold.
const assert = require('node:assert/strict');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const {ManualIndex,collect} = require('../../extension/manualIndex');

const queries = [
  'CONFIG_SERIAL','K_FOREVER','k_mutex_lock','K_MUTEX_DEFINE','k_sem_take','k_thread_create','k_work_submit',
  'k_poll','k_timer_start','arch_irq_lock','CONFIG_BT','GPIO_DT_SPEC_GET','bt_gatt','CONFIG_LOG','k_msgq_put',
  'k_fifo_get','K_TIMEOUT_EQ','k_heap_alloc','KERNEL_VERSION','clock control','uart','timer','gpio',
  'message queue','signal','互斥锁','线程','信号量','串口','设备树','k_mutex_unlock','CONFIG_THREAD_NAME',
  'k_thread_join','k_yield','ztest','k_sleep','network','spinlock','sys_clock','irq_connect'
].map(term=>term.toLowerCase());

const rounded = ms => Math.round(ms*100)/100;
function measure(index) {
  index.cache.clear();
  const start=performance.now();
  const results=queries.map(query=>index.rank(query));
  return {ms:rounded(performance.now()-start),results};
}

async function main() {
  if (!process.argv[2]) throw Error('Pass the Zephyr checkout as the first argument.');
  const index=new ManualIndex();
  const root=path.resolve(process.argv[2]);
  const start=performance.now();
  await collect(index,{root,extension:path.resolve(__dirname,'../../extension'),chinese:true},()=>{});
  const scanMs=rounded(performance.now()-start);
  const expected=measure(index).results;
  const begin=performance.now();
  await index.prepare();
  const prepareMs=rounded(performance.now()-begin);
  const filter=index.filter;
  assert.ok(filter,'Need a Zephyr source tree with at least 1024 indexed rows.');
  assert.deepEqual(measure(index).results,expected);
  const original=[],filtered=[];
  for (let round=0;round<6;round++) {
    for (const enabled of [round%2,1-round%2]) {
      index.filter=enabled?filter:undefined;
      const {ms,results}=measure(index);
      assert.deepEqual(results,expected);
      (enabled?filtered:original).push(ms);
    }
  }
  console.log(JSON.stringify({node:process.version,files:index.files,rows:index.rows.length,
    partial:index.partial,queries:queries.length,scanMs,prepareMs,filterBytes:filter.byteLength,
    originalMs:original,filteredMs:filtered,sameResults:true},null,2));
}

main().catch(error=>{console.error(error);process.exitCode=1;});
