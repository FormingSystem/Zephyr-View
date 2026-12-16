'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ManualIndex}=require('../extension/manualIndex');

test('manual error pages share filtered positions until the header index changes',()=>{
  const index=new ManualIndex();
  const header=Array.from({length:64},(_,i)=>
    '/** @retval -EBUSY Retry. */ int '+(i%3?'send':'close')+'_'+i+'(void);').join('\n');
  index.add('api','device.h',header);
  const request={kind:'error',query:'EBUSY',subset:'send'};
  const ranking=page=>index.pageRankings.get(index.search({...request,page}).items);
  const first=ranking(0);
  assert.equal(first.ranked.length,64);
  assert.equal(first.ids.length,42);
  const next=ranking(1);
  assert.equal(first.ranked,next.ranked);
  assert.equal(first.original,next.original);
  assert.equal(first.ids,next.ids);
  assert.equal(index.search({...request,page:2}).items.length,2);
  index.add('api','more.h','/** @retval -EBUSY Busy. */ int send_again(void);');
  const updated=ranking(0);
  assert.notEqual(updated.ranked,first.ranked);
  assert.equal(updated.ids.length,43);
  assert.equal(index.search({query:'-EIO',kind:'error'}).counts.error,0);
});

test('hot manual rankings survive churn within the 24-query budget',()=>{
  const index=new ManualIndex();
  index.add('api','device.h','/** Busy. */ int send(void);');
  const hot=index.rank('send');
  const cold=index.rank('busy');
  for (let i=0;i<22;i++) index.rank('item'+i);
  assert.equal(index.rank('send'),hot);
  index.rank('another');
  assert.equal(index.cache.size,24);
  assert.equal(index.rank('send'),hot);
  assert.notEqual(index.rank('busy'),cold);
});
