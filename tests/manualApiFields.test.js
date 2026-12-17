'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {ManualIndex}=require('../extension/manualIndex');
const {loadEditions}=require('../extension/manualEditions');
const {contractKey}=require('../extension/manualApiFields');
const {build}=require('../tools/build_manual_fields_zh.cjs');

const file='include/zephyr/fixture.h';
const source=[
  '/** @brief Read an item.',
  ' *',
  ' * @note @a timeout must be set to K_NO_WAIT if called from ISR.',
  ' * @isr_ok',
  ' * @param[out] value Item address.',
  ' * @param timeout Maximum wait.',
  ' * @retval 0 Item ready.',
  ' * @retval -EBUSY The channel is busy.',
  ' */',
  'int read_item(int *value,',
  '              k_timeout_t timeout);'
].join('\n');

function translatedFields(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'manual-api-fields-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const item={status:'translated',path:'doxygen/html/group__example.html',
    source_url:'https://example.invalid/group__example.html',translation:'example.md'};
  fs.writeFileSync(path.join(root,'inventory.json'),JSON.stringify({records:[item]}));
  fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
  fs.writeFileSync(path.join(root,file),'/* SPDX-License-Identifier: Apache-2.0 */\n'+source);
  fs.writeFileSync(path.join(root,item.translation),[
    'source_url: '+item.source_url,'<!-- SPDX-License-Identifier: Apache-2.0 -->','# 示例',
    '### \x60read_item()\x60','\x60\x60\x60c','int read_item ( int * value, k_timeout_t timeout )','\x60\x60\x60',
    '**参数（Parameters）**','| \x60[out] value\x60 | 数据地址（Address）。 |',
    '| \x60timeout\x60 | 等待时长。 |','| \x60other\x60 | 非本地参数。 |',
    '**返回值（Return Values）**','| \x600\x60 | 读取成功。 |',
    '| \x60-EBUSY\x60 | 通道正在使用。 |','| \x60-ENOENT\x60 | 非本地错误。 |',
    '> 译注','| \x60-EBUSY\x60 | 不采集译注。 |'
  ].join('\n'));
  return build(root,root);
}

async function indexWith(text,chinese,fields) {
  const index=new ManualIndex();
  index.editions=await loadEditions(chinese);
  index.editions.fields=chinese ? fields : undefined;
  index.add('api',file,text);
  return index;
}

test('translated Doxygen fields use the current contract and preserve CRLF source positions',async t=>{
  const fields=translatedFields(t);
  assert.deepEqual(Object.keys(fields),['read_item']);
  for (const eol of ['\n','\r\n']) {
    const input=source.replace(/\n/g,eol);
    for (const chinese of [true,false]) {
      const index=await indexWith(input,chinese,fields);
      const [row]=index.rows;
      const fieldsFound=row.body.split('\n').filter(line=>/^@(param|retval)\b(.*)$/.test(line));
      assert.equal(fieldsFound.length,4);
      assert.equal(row.line,10);
      assert.equal(row.isr.line,4);
      const [item]=index.search({kind:'error',query:'-EBUSY'}).items;
      assert.equal(item.line,8);
      assert.equal(item.error.column,source.split('\n')[7].indexOf('-EBUSY'));
      if (chinese) {
        assert.match(row.body,/@param \[out\] value 数据地址。/);
        assert.match(row.body,/@note 从中断调用时，timeout 必须为 K_NO_WAIT。/);
        assert.match(row.body,/@retval 0 读取成功。/);
        assert.match(item.snippet,/通道正在使用/);
        assert.doesNotMatch(row.body,/channel|Item|非本地|Address|译注/);
      } else {
        assert.match(item.snippet,/The channel is busy/);
        assert.doesNotMatch(row.body,/\p{Script=Han}/u);
      }
    }
  }
});

test('a changed comment, signature or absent field pack never supplies another SDK’s return reason',async t=>{
  const fields=translatedFields(t);
  for (const [text,data] of [
    [source.replace('channel is busy','queue is full'),fields],
    [source.replace('int *value','long *value'),fields],
    [source,undefined]
  ]) {
    const index=await indexWith(text,true,data);
    const [row]=index.rows;
    assert.equal(row.errors.get('-EBUSY').reason,'');
    assert.match(row.body,/@param \[out\] value\n@param timeout\n@retval 0\n/);
    assert.match(row.body,/@retval -EBUSY/);
    assert.doesNotMatch(row.body,/通道正在使用|channel|queue is full|中断调用|数据地址/);
  }
});

test('only anchored return tags describe errors, with no guessed translation from an errno',async()=>{
  const text=[
    '/** @brief Return details.',
    ' * @code',
    ' * @return -EPERM Example.',
    ' * @param fake Example.',
    ' * @endcode',
    ' * @return -EAGAIN Waiting period timed out.',
    ' * @returns -EBUSY Vendor-specific condition.',
    ' * @return If it fails, -EINVAL may be reported.',
    ' */',
    'int fetch(void);',
    '/** 本地说明。',' * @retval -EBUSY 正在读取。',' */',
    'int local_read(void);'
  ].join('\r\n');
  for (const chinese of [true,false]) {
    const {rows:[fetch,local]}=await indexWith(text,chinese);
    assert.deepEqual([...fetch.errors.keys()],['-EAGAIN','-EBUSY']);
    assert.equal(fetch.errors.get('-EAGAIN').line,6);
    assert.equal(fetch.errors.get('-EAGAIN').reason,chinese?'等待超时。':'Waiting period timed out.');
    assert.equal(fetch.errors.get('-EBUSY').reason,chinese?'':'Vendor-specific condition.');
    if (chinese) assert.doesNotMatch(fetch.body,/fake/);
    assert.equal(local.errors.get('-EBUSY').reason,chinese?'正在读取。':'');
    assert.equal(/\p{Script=Han}/u.test(local.body),chinese);
  }
});

test('a translated return sentence does not produce a duplicate missing value',async()=>{
  const signature='int probe(void);';
  const comment='Probe.\n@return 0 on success, negative errno otherwise.';
  const fields={probe:{key:contractKey(signature,comment),result:'成功返回 0，失败返回负错误码。'}};
  const index=await indexWith('/** '+comment+' */\n'+signature,true,fields);
  assert.match(index.rows[0].body,/@return 成功返回 0/);
  assert.doesNotMatch(index.rows[0].body,/@retval 0/);
  const error='Probe.\n@return -EINVAL if null pointers, otherwise 0';
  fields.probe.key=contractKey(signature,error);
  fields.probe.result='空指针返回 -EINVAL，否则返回 0。';
  const checked=await indexWith('/** '+error+' */\n'+signature,true,fields);
  assert.match(checked.rows[0].body,/@retval -EINVAL 空指针/);
  assert.doesNotMatch(checked.rows[0].body,/@return /);
  assert.equal(checked.rows[0].errors.get('-EINVAL').reason,fields.probe.result);
});

test('packaged fields distinguish mutex, semaphore and slab waiting rules from poll submission',async()=>{
  const {fields}=await loadEditions(true);
  assert.equal((await loadEditions(false)).fields,undefined);
  assert.match(fields.k_mutex_lock.notes.join(' '),/中断中禁止加锁/);
  assert.match(new Map(fields.k_mutex_lock.values).get('-EBUSY'),/不等待/);
  assert.match(new Map(fields.k_sem_take.values).get('-EAGAIN'),/重置/);
  assert.match(fields.k_sem_take.notes[0],/K_NO_WAIT/);
  assert.match(fields.k_mem_slab_alloc.notes.join(' '),/CONFIG_MULTITHREADING=n/);
  assert.match(fields.k_heap_alloc.result,/NULL/);
  assert.equal(fields.k_thread_stack_space_get.values.length,6);
  for (const name of ['k_work_poll_submit','k_work_poll_submit_to_queue'])
    assert.doesNotMatch(JSON.stringify(fields[name]),/K_NO_WAIT/);
  for (const entry of Object.values(fields)) {
    assert.match(entry.key,/^[\w-]{43}$/);
    for (const [,text] of [...entry.params||[],...entry.values||[]]) {
      assert.match(text,/\p{Script=Han}/u);
      assert.doesNotMatch(text,/译注|原文|https?:|\x60|\]\(/);
    }
  }
});
