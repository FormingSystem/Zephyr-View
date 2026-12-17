'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {loadEditions} = require('../extension/manualEditions');
const {ManualIndex} = require('../extension/manualIndex');
const {documentPicture} = require('../extension/manualMarkdownLinks');

test('sample comments do not change an English document into a Chinese one', async () => {
  const chinese = await loadEditions(true);
  const english = await loadEditions(false);
  const key = 'doc/kernel/memory_management/heap.rst';
  for (const example of [
    '.. code-block:: c\n   :linenos:\n\n   // 中文注释\n   int i;',
    'Example::\n\n   中文示例',
    '.. sourcecode:: cpp\n\n    // 在此初始化',
    'CPU name is \x60\x60中文路径\x60\x60.'
  ]) {
    const source = 'Memory Heaps\n############\n\nEnglish text.\n\n' + example;
    assert.equal(english.document(key, source), undefined);
    assert.equal(chinese.document(key, source).edition, 'translation');
    assert.equal(chinese.document(key, source + '\n\n本地中文正文。'), undefined);
  }
  const markdown = '# English\n\n   ~~~c\n// 不是正文\n   ~~~';
  assert.equal(chinese.document('doc/demo.md', markdown).edition, 'missing');
  assert.equal(english.document('doc/demo.md', markdown), undefined);
});

test('same-title vendor chapters mark deep links as reference material until the file matches', async t => {
  const index = new ManualIndex();
  const key = 'doc/kernel/memory_management/heap';
  const file = key + '.rst';
  const source = 'Memory Heaps\n############\n\nAllocator documentation.\n';
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-edition-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  index.editions = await loadEditions(true);
  // Use a small in-memory fingerprint fixture, leaving the shared archive untouched.
  const digest = createHash('sha256').update(source).digest('hex');
  index.editions.docs = {...index.editions.docs, fingerprints:{[key]:digest}};
  index.add('doc', file, source + '\nLocal vendor restriction.');
  const read = () => index.search({kind:'doc', within:file}).items;
  assert.ok(read().length > 1);
  assert.ok(read().every(item => item.referenceOnly && item.edition === 'translation'));
  await fs.mkdir(path.dirname(path.join(root,file)), {recursive:true});
  await fs.writeFile(path.join(root,file), '\uFEFF' + source.replace(/\n/g, '\r\n'));
  assert.equal(await index.updateFile(root,file), true);
  assert.ok(read().every(item => !item.referenceOnly));
});

test('thread pictures and CMake topic links remain actionable in the Chinese edition', async () => {
  const index = new ManualIndex();
  index.editions = await loadEditions(true);
  const thread = 'doc/kernel/services/threads/index.rst';
  const cmake = 'doc/build/cmake-ref/index.rst';
  const module = 'doc/build/cmake-ref/module/arch.rst';
  index.add('doc', thread, 'Threads\n#######\n');
  index.add('doc', cmake, 'CMake Reference\n===============\n');
  index.add('doc', module, 'arch\n====\n');
  const rows = within => index.search({kind:'doc', within}).items;
  const pictures = rows(thread).flatMap(item =>
    item.markdown.images.map(src => documentPicture(item, src)));
  assert.ok(pictures.includes('doc/kernel/services/threads/thread_states.svg'));
  assert.ok(pictures.includes('doc/kernel/services/threads/priorities.svg'));
  assert.ok(rows(cmake).some(item => item.markdown.tokens.some(token => token.chapter?.file === module)));
});

test('title-only sections lead to direct children without growing the cached token list', () => {
  const index = new ManualIndex();
  const file = 'doc/kernel/topics.md';
  const topics = Array.from({length:14}, (_,i) => '## Topic ' + i + '\n\n### Details\n\nText.');
  index.add('doc', file, '# Index\n\n' + topics.join('\n\n'));
  const links = id => index.preview(id, '', 0).markdown.tokens.filter(t => t.chapter).map(t => t.chapter);
  const first = links(0);
  assert.equal(first.length, 12);
  assert.deepEqual(first, links(0));
  assert.ok(first.every((c,i) => c.file === file && c.title === 'Topic ' + i && c.index === 2*i+1));
  assert.deepEqual(links(1), [index.chapter(file, 2)]);
  assert.deepEqual(links(2), []);
  const rst = 'doc/kernel/threads.rst';
  index.add('doc', rst, 'Threads\n=======\n\nScheduling\n----------\n\nIntroduction.\n\nDetails\n~~~~~~~\n\nText.');
  assert.deepEqual(links(index.sources.get(rst).start), [index.chapter(rst, 1)]);
  assert.deepEqual(links(index.sources.get(rst).start+1), []);
});
