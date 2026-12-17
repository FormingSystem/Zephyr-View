'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {ManualIndex} = require('../extension/manualIndex');

const header='include/zephyr/kernel.h';
const mutex='/** Acquire a mutex.\n * @retval -EBUSY Taken.\n */ int k_mutex_lock(struct k_mutex *m, int timeout);';

function fixture() {
  const index=new ManualIndex();
  index.add('api',header,[mutex,
    '/** Define a mutex. */\n#define K_MUTEX_DEFINE(name) int name',
    '/** @see K_MUTEX_DEFINE */ int vendor_Enable(void);'
  ].join('\n'));
  index.add('doc','doc/kernel/services/synchronization/mutexes.rst','Mutexes\n=======\nShared resources.');
  index.add('guide','usage.md','# Locks\n\n```c\nk_mutex_lock(&shared, 0);\n```');
  return index;
}

test('a single pasted call uses the public symbol and keeps examples, filters and case-sensitive links',()=>{
  const index=fixture();
  const expected=index.search({query:'k_mutex_lock'});
  assert.equal(expected.items[0].exampleCount,1);
  for (const query of ['k_mutex_lock();','k_mutex_lock(&m, K_NO_WAIT);',
    ' k_mutex_lock (table[get(i)],\n K_MSEC(50)) ; ', 'k_mutex_lock(call(");"), 0)']) {
    const request=Object.freeze({query});
    assert.deepEqual(index.search(request),expected);
    assert.equal(request.query,query);
    assert.equal(index.search({query,kind:'example'}).counts.example,1);
    assert.equal(index.search({query,kind:'api'}).items[0].title,'k_mutex_lock');
  }
  const macro=index.search({query:'K_MUTEX_DEFINE(my_lock);'});
  assert.equal(macro.items[0].title,'K_MUTEX_DEFINE');
  assert.equal(macro.counts.backlink,1);
});

test('a partial call, multiple statements and unknown names remain literal',()=>{
  const index=fixture();
  index.add('guide','vendor.md','# Vendor\nunknown_lock(&local);\n\n# Other\nunknown_lock');
  for (const query of ['k_mutex_lock(&m, 0','k_mutex_lock(a); k_mutex_lock(b);',
    'k_mutex_lock(a) + k_mutex_lock(b)', 'k_mutex_lock([bad)', 'k_mutex_lock("unterminated)',
    'k_mutex_lock(a; b)', 'k_mutex_lock(/* ) */a)', 'k_mutex_lock(a) + 1']) {
    assert.equal(index.search({query}).counts.api,0,query);
  }
  assert.equal(index.search({query:'unknown_lock(&local);'}).counts.all,1);
  assert.equal(index.search({query:'k_mutex_lock(&m, 0);',within:header}).counts.api,0);
});

test('known return fields and bounded usage questions resolve without swallowing unknown phrases',()=>{
  const index=fixture();
  for (const query of ['k_mutex_lock的返回值','k_mutex_lock() 的返回码是什么？','What does k_mutex_lock return?']) {
    const [item]=index.search({query}).items;
    assert.equal(item.title,'k_mutex_lock');
    assert.equal(item.focusReturns,true);
  }
  for (const query of ['如何使用互斥锁？','互斥锁怎么用','How to use a mutex?']) {
    assert.equal(index.search({query}).items[0].title,'Mutexes');
  }
  assert.equal(index.search({query:'互斥锁定怎么用'}).counts.all,0);
  assert.equal(index.search({query:'k_mutex_lock的返回值详细介绍'}).counts.all,0);
});

test('only empty global and API searches offer real, unmodified one-edit names',()=>{
  const index=fixture();
  for (const query of ['k_mutex_lok','k_mutex_lockk','k_mutex_lack','K_MUTXE_LOCK','k_mutex_lok()']) {
    for (const kind of ['all','api']) {
      const page=index.search({kind,query});
      assert.deepEqual(page.suggestions,['k_mutex_lock']);
      assert.equal(page.counts[kind],0);
      assert.deepEqual(page.items,[]);
    }
  }
  assert.deepEqual(index.search({query:'K_MUTEX_DEFINX'}).suggestions,['K_MUTEX_DEFINE']);
  assert.deepEqual(index.search({query:'vendor_enabel'}).suggestions,['vendor_Enable']);
  for (const request of [{kind:'doc'},{kind:'guide'},{kind:'example'},{kind:'error'},{within:header},
    {subset:'nope'},{topic:'doc.kernel'},{query:'k_mutex_lock'},{query:'k_mutx_lok'},
    {query:'k_mutex_lok -EBUSY'},{query:'k_mutex_lo'}]) {
    assert.equal(Object.hasOwn(index.search({query:'k_mutex_lok',...request}),'suggestions'),false);
  }
  index.add('api','alternatives.h',['a','b','c','d'].map(c=>'/** Other. */ int k_mutex_lo'+c+'k(void);').join('\n'));
  const choices=index.search({query:'k_mutex_lok'}).suggestions;
  assert.equal(new Set(choices).size,3);
  assert.equal(choices.length,3);
  assert.ok(choices.every(name=>index.symbols.has(name)));
});

test('replacing a header retires stale spelling suggestions and call targets',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-lookup-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file='lock.h';
  const index=new ManualIndex();
  index.add('api',file,mutex);
  const suggest=()=>index.search({query:'k_mutex_lok'}).suggestions;
  const call=()=>index.search({query:'k_mutex_lock(&m, 0);'}).counts.api;
  assert.deepEqual(suggest(),['k_mutex_lock']);
  assert.equal(call(),1);
  await fs.writeFile(path.join(root,file),mutex.replace('k_mutex_lock','k_mutex_log'));
  assert.equal(await index.updateFile(root,file),true);
  assert.deepEqual(suggest(),['k_mutex_log']);
  assert.equal(call(),0);
});
