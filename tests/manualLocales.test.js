'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {ManualIndex,collect}=require('../extension/manualIndex');
const {ManualLocales}=require('../extension/manualLocales');
const {manualDirectory}=require('../extension/manualMarkdownLinks');

test('pair only explicit editions, keeping lone sources and ambiguous original formats',()=>{
  const files=['doc/start.en.md','doc/start.md','doc/help.rst','doc/help.zh.md',
    'doc/both.rst','doc/both.md','doc/only.zh-CN.md','doc/onlyEnglish.en.rst',
    'doc/en.md','doc/zh.md','doc/en/detail.md','doc/zh/detail.md','doc/detail.md'];
  const shared=files.slice(4,10).concat('doc/detail.md');
  for (const chinese of [true,false]) {
    const localized=new ManualLocales(chinese);
    const expected=chinese ? ['doc/start.md','doc/help.zh.md','doc/zh/detail.md'] :
      ['doc/start.en.md','doc/help.rst','doc/en/detail.md'];
    assert.deepEqual(localized.select(files).sort(),[...expected,...shared].sort());
    assert.deepEqual(localized.select([...files].reverse()).sort(),[...expected,...shared].sort());
  }
});

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-manual-locales-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  async function write(file,text) {
    const target=path.join(root,file);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,text);
  }
  await fs.mkdir(path.join(root,'include','zephyr'),{recursive:true});
  await fs.mkdir(path.join(root,'guides'));
  await write('GETTING_STARTED.md','# 入门');
  await write('GETTING_STARTED.en.md','# Start');

  await write('doc/pin.en.md','# Pins\n\n## UART\n\nEnglishMarker');
  await write('doc/pin.zh.md','# 引脚\n\n备用译文');
  await write('doc/pin.zh-CN.md','# 管脚\n\n配置\n\n## UART\n\n中文标记');
  await write('doc/en/kernel/jobs.rst','.. _jobs:\n\nWork items\n==========');
  await write('doc/zh/kernel/jobs.rst','.. _jobs:\n\n工作项\n======');
  await write('doc/zh/only.md','# 仅中文');
  async function scan(chinese) {
    await write('doc/index.md',chinese
      ? '# 首页\n\n[UART](pin.md#uart) [线程](en/kernel/jobs.rst#jobs)'
      : '# Home\n\n[UART](pin.md#uart) [Threads](en/kernel/jobs.rst#jobs)');
    const index=new ManualIndex();
    await collect(index,{root,extension:root,chinese},()=>{});
    assert.equal(index.partial,false);
    return index;
  }
  return {root,write,scan};
}

function chapters(index) {
  const item=index.search({query:'UART',kind:'doc',within:'doc/index.md'}).items[0];
  return item.markdown.tokens.filter(token=>token.chapter).map(token=>token.chapter);
}

test('only build manuals directly under doc or its language directories enter the index',async t=>{
  const {scan,write}=await fixture(t);
  for (const root of ['doc/en','doc/zh','doc/zh-CN','doc/example','doc/example/zh','doc/en/example']) {
    await write(root+'/build/index.md','# Build');
  }
  assert.equal(manualDirectory('doc/build/kconfig'),true);
  assert.equal(manualDirectory('doc/zh/build/devicetree'),true);
  assert.equal(manualDirectory('doc/en/build/demo/build'),false);
  assert.equal(manualDirectory('include/en/build'),false);
  for (const chinese of [true,false]) {
    const index=await scan(chinese);
    assert.deepEqual([...index.sources.keys()].filter(file=>file.includes('/build/')),
      [chinese?'doc/zh-CN/build/index.md':'doc/en/build/index.md']);
  }
});

test('Markdown fragments and Sphinx links open the selected edition at its own source line',async t=>{
  const {scan}=await fixture(t);
  for (const chinese of [true,false]) {
    const index=await scan(chinese);
    const pin=chinese?'doc/pin.zh-CN.md':'doc/pin.en.md';
    const jobs=chinese?'doc/zh/kernel/jobs.rst':'doc/en/kernel/jobs.rst';
    assert.deepEqual([...index.sources.keys()].filter(f=>f.startsWith('doc/')).sort(),
      ['doc/index.md','doc/zh/only.md',pin,jobs].sort());
    const [first,second]=chapters(index);
    assert.equal(first.file,pin);
    assert.equal(first.line,chinese?5:3);
    assert.equal(second.file,jobs);
    assert.equal(second.title,chinese?'工作项':'Work items');
    assert.equal(index.rstChapter('doc/index.rst','doc','pin').chapter.file,pin);
    assert.equal(index.rstChapter('doc/index.rst','doc','/zh/kernel/jobs').chapter.file,jobs);
    assert.equal(index.search({query:chinese?'EnglishMarker':'中文标记',kind:'doc'}).items.length,0);
  }
});

test('saving a translation preserves aliases, updates chapter lines and detects new alternatives',async t=>{
  const {root,write,scan}=await fixture(t);
  const index=await scan(true);
  assert.equal(chapters(index)[0].line,5);
  await write('doc/pin.zh-CN.md','# 引脚\n\n## UART');
  assert.equal(await index.updateFile(root,'doc/pin.zh-CN.md'),true);
  assert.equal(chapters(index)[0].line,3);
  await write('doc/pin.en.md','# Changed');
  assert.equal(await index.updateFile(root,'doc/pin.en.md'),true);
  assert.equal(index.sources.has('doc/pin.en.md'),false);
  await write('doc/en/only.md','# New translation');
  assert.equal(await index.updateFile(root,'doc/en/only.md'),false);
  assert.equal((await scan(false)).sources.has('doc/zh/only.md'),false);
});
