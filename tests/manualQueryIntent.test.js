'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {ManualIndex}=require('../extension/manualIndex');
const {loadEditions}=require('../extension/manualEditions');

const header='include/zephyr/kernel.h';
const mutexChapter='doc/kernel/services/synchronization/mutexes.rst';
const memory='doc/kernel/memory_management/';
const titles=page=>page.items.map(item=>item.title);
const lock=[
  '/** Take the lock.',
  ' * @param timeout Maximum wait.',
  ' * @retval -EBUSY Already owned by @p other.',
  ' */ int k_mutex_lock(struct k_mutex *mutex, k_timeout_t timeout);'
].join('\n');

test('technical expressions keep kernel chapters and public APIs ahead of scattered mentions',async()=>{
  const index=new ManualIndex();
  index.add('guide','walk.md','# 互斥锁\n互斥锁超时和串口中断。\n# 如何分配内存');
  index.add('doc','doc/vendor.md','# 互斥量\n串口与中断。\n# 减少内存分配');
  index.add('api',header,[
    '/** Interrupt-driven UART. */ void uart_test(void);',lock,
    '/** Request a block. */ void *k_heap_alloc(void);'
  ].join('\n'));
  index.add('doc',mutexChapter,'互斥量\n======\n可设置超时。');
  index.add('doc',memory+'heap.rst','内存堆\n======\n动态申请。');
  index.add('doc',memory+'index.rst','内存管理\n========\n选择分配方式。');
  index.add('doc','doc/bulk.md',Array.from({length:1024},(_,i)=>'# Note '+i+'\n').join(''));
  const page=query=>index.search({query});
  const verify=()=>{
    assert.equal(page('互斥').items.some(row=>row.title==='k_mutex_lock'),false);
    for (const word of ['互斥锁','互斥量','mutex'])
      assert.deepEqual(titles(page(word)).slice(0,2),['互斥量','k_mutex_lock']);
    assert.deepEqual(titles(page('互斥锁超时')),titles(page('互斥锁 超时')));
    assert.ok(titles(page('互斥锁超时')).includes('k_mutex_lock'));
    assert.deepEqual(titles(page('串口中断')),titles(page('串口 中断')));
    assert.ok(titles(page('串口中断')).includes('uart_test'));
    for (const query of ['如何分配内存','内存分配','动态内存分配','memory allocation','how to allocate memory?'])
      assert.deepEqual(titles(page(query)).slice(0,3),['内存管理','内存堆','k_heap_alloc']);
    assert.deepEqual(titles(index.search({within:header,query:'互斥量超时'})),['k_mutex_lock']);
    assert.equal(index.search({within:memory+'index.rst',query:'k_mutex_lock'}).counts.all,0);
    assert.equal(page('互斥锁定').counts.all,0);
  };
  verify();
  index.clearResults();
  await index.prepare();
  assert.ok(index.filter);
  verify();
});

test('API result summaries select the matching prose or field without changing the full card',()=>{
  const index=new ManualIndex();
  index.add('api',header,[
    '/** 获取互斥锁。请检查 @p owner。',
    ' * @warning 中断中禁止加锁。',
    ' * @param[in] timeout 等待时长。',
    ' *           可用 K_NO_WAIT。',
    ' * \\retval -EBUSY 被占用。',
    ' */ __syscall int k_mutex_lock(void);',
    '/** @param x Mail user@example.org. */ int write_addr(int x);'
  ].join('\n'));
  const hit=query=>index.search({kind:'api',query}).items[0];
  for (const query of ['k_mutex_lock','互斥锁']) {
    assert.equal(hit(query).snippet,'获取互斥锁。请检查 owner。');
    assert.match(hit(query).preview,/^__syscall[\s\S]*@warning[\s\S]*@param\[in\]/);
  }
  assert.equal(hit('中断中禁止').snippet,'中断中禁止加锁。');
  assert.equal(hit('K_NO_WAIT').snippet,'timeout 等待时长。 可用 K_NO_WAIT。');
  assert.equal(hit('被占用').snippet,'-EBUSY 被占用。');
  assert.equal(hit('write_addr').snippet,'x Mail user@example.org.');
});

test('an exact symbol, return field and errno resolve regardless of the input order',()=>{
  const index=new ManualIndex();
  index.add('guide','walk.md','# k_mutex_lock\nk_mutex_lock returns -EBUSY.');
  index.add('api',header,lock);
  const page=(query,kind='all')=>index.search({query,kind});
  for (const query of ['k_mutex_lock() 返回值','返回码 k_mutex_lock','k_mutex_lock() return values','returns k_mutex_lock']) {
    const [result]=page(query).items;
    assert.equal(result.title,'k_mutex_lock');
    assert.equal(result.focusReturns,true);
    assert.equal(result.snippet,'Take the lock.');
  }
  assert.equal(page('k_mutex_lock()').items[0].focusReturns,undefined);
  for (const query of ['-EBUSY k_mutex_lock','k_mutex_lock() -EBUSY','k_mutex_lock EBUSY']) {
    const [result]=page(query).items;
    assert.equal(result.matchedReturnCode,'-EBUSY');
    assert.equal(result.line,4,'general search keeps declaration navigation');
    assert.equal(result.snippet,'-EBUSY Already owned by other.');
    assert.equal(page(query,'error').items[0].line,3,'error filter retains the original annotation line');
  }
});

test('a late errno match preserves the whole API card in both query orders',()=>{
  const index=new ManualIndex();
  const detail='Another thread may have taken the lock. '.repeat(21);
  index.add('api',header,lock.replace('Take the lock.',detail));
  const card=query=>index.search({query,kind:'all'}).items[0];
  const byName=card('k_mutex_lock -EBUSY');
  const byCode=card('-EBUSY k_mutex_lock');
  assert.ok(byName.declaration>0 && byCode.declaration===byName.declaration);
  assert.equal(byCode.preview,byName.preview);
  assert.equal(byCode.matchedReturnCode,'-EBUSY');
  assert.ok(!byCode.clipped);

  const large=new ManualIndex();
  large.add('api',header,lock.replace('Take the lock.',detail.repeat(6)));
  const [excerpt]=large.search({query:'-EBUSY k_mutex_lock',kind:'all'}).items;
  assert.ok(excerpt.clipped && !excerpt.declaration && excerpt.preview.includes('-EBUSY'));
});

test('a missing translation retains exact annotation filters through indexed header updates',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-fields-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file='local.h';
  const source=[
    '/** Original vendor API.',
    ' * @retval -EBUSY Original vendor note.',
    ' * @kconfig_dep{CONFIG_NVMEM, CONFIG_CTL}',
    ' */ int vendor_claim(void);',
    '/** Original different API.',
    ' * @retval -EBUSY_OTHER Different.',
    ' * @kconfig_dep{CONFIG_NVMEM_EXTRA}',
    ' */ int vendor_other(void);'
  ].join('\r\n');
  for (const chinese of [true,false]) {
    const index=new ManualIndex();
    index.editions=await loadEditions(chinese);
    index.add('guide','bulk.md',Array.from({length:1024},(_,i)=>'# Heading '+i+'\n').join(''));
    index.add('api',file,source);
    const search=(query,kind)=>index.search({query,kind});
    const verify=()=>{
      for (const query of ['CONFIG_NVMEM','vendor CONFIG_NVMEM','CONFIG_NVMEM vendor','CONFIG_CTL CONFIG_NVMEM'])
        assert.deepEqual(titles(search(query,'dependency')),['vendor_claim']);
      assert.equal(search('CONFIG_NVMEM CONFIG_NVMEM_EXTRA','dependency').counts.dependency,0);
      for (const query of ['-EBUSY','vendor_claim -EBUSY','-EBUSY vendor_claim']) {
        const result=search(query,'error');
        assert.deepEqual(titles(result),['vendor_claim']);
        assert.equal(result.items[0].matchedReturnCode,'-EBUSY');
        assert.equal(result.items[0].error.line,2);
        if (chinese) {
          assert.equal(result.items[0].edition,'missing');
          assert.equal(result.items[0].snippet,'-EBUSY');
          assert.doesNotMatch(JSON.stringify(result),/Original/);
        }
      }
      assert.equal(search('打开原文','api').counts.api,0);
    };
    verify();
    index.clearResults();
    await index.prepare();
    verify();
    await fs.writeFile(path.join(root,file),source.replace('-EBUSY ','-EIO ').replace('CONFIG_NVMEM,','CONFIG_BUS,'));
    assert.ok(await index.updateFile(root,file));
    assert.equal(search('-EBUSY','error').counts.error,0);
    assert.equal(search('CONFIG_NVMEM','dependency').counts.dependency,0);
    assert.deepEqual(titles(search('vendor -EIO','error')),['vendor_claim']);
    assert.deepEqual(titles(search('vendor CONFIG_BUS','dependency')),['vendor_claim']);
  }
});
