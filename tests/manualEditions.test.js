'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {ManualIndex}=require('../extension/manualIndex');
const {loadEditions}=require('../extension/manualEditions');

const memory='doc/kernel/memory_management/';
const chapters={
  index:'Memory Management', heap:'Memory Heaps', slabs:'Memory Slabs',
  shared_multi_heap:'Shared Multi Heap', sys_mem_blocks:'Memory Blocks Allocator',
  virtual_memory:'Virtual Memory', demand_paging:'Demand Paging'
};

async function manual(chinese) {
  const index=new ManualIndex();
  index.editions=await loadEditions(chinese);
  return index;
}

test('directory, article links, search and Markdown agree on the selected edition',async()=>{
  for (const chinese of [true,false]) {
    const index=await manual(chinese);
    for (const [file,title] of Object.entries(chapters)) {
      index.add('doc',memory+file+'.rst','.. _test:\r\n\r\n'+title+'\r\n########################\r\n\r\nOriginal English description.');
    }
    const {entries}=index.search({kind:'catalog',topic:'doc.kernel',subtopic:'memory'}).catalog;
    assert.equal(entries.length,7);
    assert.equal(entries[0].file,memory+'index.rst');
    assert.equal(entries[0].title,chinese?'内存管理':'Memory management');
    assert.ok(entries.every(entry=>/\p{Script=Han}/u.test(entry.title)===chinese));
    assert.ok(entries.every(entry=>/\p{Script=Han}/u.test(entry.summary)===chinese));
    const intro=index.search({kind:'doc',within:entries[0].file}).items[0];
    assert.equal(intro.edition,'guide');
    assert.match(intro.preview,chinese?/采样线程/:/sampling buffer/);
    assert.deepEqual(intro.markdown.tokens.filter(t=>t.chapter).map(t=>t.chapter.file).sort(),
      entries.slice(1).map(e=>e.file).sort());
    const heap=index.search({kind:'doc',within:memory+'heap.rst'}).items[0];
    if (chinese) {
      assert.equal(heap.title,'内存堆');
      assert.equal(heap.edition,'translation');
      assert.ok(heap.version);
      assert.ok(heap.markdown);
      assert.equal(index.search({kind:'doc',query:'Original English'}).items.length,0);
    } else {
      assert.equal(heap.title,'Memory Heaps');
      assert.match(heap.preview,/Original English/);
      assert.doesNotMatch(heap.preview,/\p{Script=Han}/u);
      assert.equal(index.editions.docs,undefined);
    }
  }
});

test('unmatched titles do not substitute another manual, and saves re-evaluate language',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-edition-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=await manual(true);
  const file=memory+'heap.rst';
  index.add('doc',file,'New vendor allocator\n####################\n\nBoard specific.');
  const read=()=>index.search({kind:'doc',within:file}).items[0];
  assert.equal(read().edition,'missing');
  assert.doesNotMatch(read().preview,/Board specific|内存堆/);
  await fs.mkdir(path.join(root,memory),{recursive:true});
  await fs.writeFile(path.join(root,file),'Memory Heaps\n############\n\nEnglish.');
  assert.equal(await index.updateFile(root,file),true);
  assert.equal(read().edition,'translation');
  await fs.writeFile(path.join(root,file),'产品专用分配器\n##############\n\n项目自带文档。');
  assert.equal(await index.updateFile(root,file),true);
  assert.equal(read().edition,undefined);
  assert.match(read().preview,/项目自带/);
  const english=await manual(false);
  english.add('doc','doc/a.zh.md','# 仅中文\n\n无英文');
  assert.doesNotMatch(english.search({kind:'doc'}).items[0].preview,/\p{Script=Han}/u);
});

test('skip title-only sections on direct read and keep them in the outline',async()=>{
  const index=await manual(true);
  const file='doc/hardware/arch/tricore.rst';
  index.add('doc',file,'TriCore AURIX Developer Guide\n#############################\n');
  const {entries}=index.search({kind:'catalog',topic:'doc.hardware'}).catalog;
  const {title,index:at}=entries.find(e=>e.file===file);
  assert.match(title,/开发指南/);
  assert.ok(at>0);
  const items=index.search({kind:'doc',within:file}).items;
  assert.equal(items[0].title,title);
  assert.match(items[at].preview,/架构/);
  assert.doesNotMatch(items[0].preview,/Copyright/);
});

test('localized API summaries retain declarations, tagged references and source positions',async()=>{
  const file='include/zephyr/kernel.h';
  const text=[
    '/** @brief Original description.',
    ' * @retval -EBUSY Original reason.',
    ' * @see k_mutex_unlock Original note.',
    ' * @isr_ok',
    ' * @kconfig_dep{CONFIG_LOCAL_TEST}',
    ' */',
    'int k_mutex_lock(struct k_mutex *mutex, k_timeout_t timeout);',
    '/** Original custom text. */',
    'int my_no_translation(void);'
  ].join('\n');
  for (const chinese of [true,false]) {
    const index=await manual(chinese);
    index.add('api',file,text);
    const [lock,custom]=index.search({kind:'api',within:file}).items;
    assert.equal(lock.line,7);
    assert.equal(lock.isr.line,4);
    assert.equal(lock.dependencies[0].line,5);
    assert.deepEqual(lock.errorCodes,['-EBUSY']);
    assert.match(lock.preview,/int k_mutex_lock\(/);
    if (chinese) {
      assert.equal(lock.edition,'api');
      assert.match(lock.preview,/互斥/);
      assert.equal(custom.edition,'missing');
      assert.doesNotMatch(JSON.stringify([lock,custom]),/Original/);
      assert.equal(index.rows[0].links.get('k_mutex_unlock').snippet,'k_mutex_unlock');
      assert.equal(index.rows[0].errors.get('-EBUSY').reason,'');
      assert.equal(index.search({kind:'api',query:'打开原文'}).items.length,0);
    } else {
      assert.match(lock.preview,/Original description/);
      assert.match(custom.preview,/Original custom/);
    }
  }
});

test('standalone language switchers stay out of the reader without shifting guide line numbers',()=>{
  const index=new ManualIndex();
  index.add('guide','guides/task.en.md','# Tasks\n\n[简体中文](task.md) | **English**\n\n## Step\n\nGo.');
  const items=index.search({kind:'guide',within:'guides/task.en.md'}).items;
  assert.doesNotMatch(items[0].preview,/简体中文|English/);
  assert.equal(items[1].line,5);
});
