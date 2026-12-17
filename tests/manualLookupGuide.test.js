'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {ManualIndex, collect} = require('../extension/manualIndex');

test('both lookup guides open each task from the table and keep follow-up links in the same language', async () => {
  const extension = path.resolve(__dirname, '../extension');
  for (const chinese of [true, false]) {
    const index = new ManualIndex();
    await collect(index, {extension, chinese}, () => {});
    const file = chinese ? 'guides/manual-lookup.md' : 'guides/manual-lookup.en.md';
    const alternate = chinese ? 'manual-lookup.en.md' : 'manual-lookup.md';
    const {items, counts} = index.search({kind: 'guide', within: file});
    const home = items[0].markdown;
    assert.equal(items.length, counts.guide);
    assert.equal(home.tokens[0].tag, 'h1');
    const start = home.tokens.findIndex(t => t.tag === 'table' && t.nesting === 1);
    const end = home.tokens.findIndex(t => t.tag === 'table' && t.nesting === -1);
    assert.ok(start >= 0 && end > start);
    const tasks = home.tokens.slice(start, end).filter(t => t.chapter).map(t => t.chapter);
    assert.ok(tasks.length >= 6);
    assert.deepEqual(tasks, items.slice(1).map((_, i) => index.chapter(file, i + 1)));

    for (const item of items) {
      assert.ok(item.markdown && !item.clipped, item.title);
      for (const token of item.markdown.tokens) {
        if (token.tag !== 'a' || token.nesting !== 1) continue;
        const href = item.markdown.links[token.index];
        if (href === alternate) continue;
        assert.ok(token.chapter, href);
        assert.equal(token.chapter.file.endsWith('.en.md'), !chinese, href);
        assert.deepEqual(token.chapter, index.chapter(token.chapter.file, token.chapter.index));
      }
    }
  }
});
