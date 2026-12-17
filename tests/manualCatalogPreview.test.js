'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {ManualIndex} = require('../extension/manualIndex');

function browse(index, topic, query = '', subtopic) {
  return index.search({kind: 'catalog', topic, query, subtopic}).catalog;
}

test('catalog leads keep visible prose, not source markup, code, breadcrumbs or duplicated headings', () => {
  const index = new ManualIndex();
  index.add('doc', 'doc/kernel/threads.md', [
    '# Threads', '', '[English](threads.en.md) | **简体中文**', '',
    '![diagram](task.png)', '', '~~~c', 'return -EINVAL;', '~~~', '',
    '| Caption | Example |', '|---|---|', '| A | B |', '',
    '用 **互斥锁** 保护 [共享缓冲区](buffers.md)，再调用 `k_yield()`。继续执行。'
  ].join('\n'));
  index.add('doc', 'doc/kernel/locks.rst', [
    '.. _locks:', '', 'Locks', '=====', '', '.. contents::', '    :local:', '',
    '.. code-block:: c', '', '    return -EINVAL;', '',
    'Use :c:func:`k_mutex_lock` to protect a :ref:`resource <shared_resource>`',
    'with a **mutex**. A second sentence stays in the reader.'
  ].join('\n'));
  index.add('doc', 'doc/kernel/intro.rst', [
    'Kernel', '======', '', '.. toctree::', '   :maxdepth: 2', '', '   locks.rst', '   threads.md'
  ].join('\n'));
  index.add('doc', 'doc/kernel/start.rst', [
    'Start ``here``', '==============', '', 'Overview', '--------', 'Read the ``kernel`` manual.'
  ].join('\n'));
  const leads = Object.fromEntries(browse(index, 'doc.kernel').entries.map(row => [row.title, row.summary]));
  assert.deepEqual(leads, {
    Threads: '用 互斥锁 保护 共享缓冲区，再调用 k_yield()。',
    Locks: 'Use k_mutex_lock to protect a resource with a mutex.',
    Kernel: undefined, 'Start here': 'Read the kernel manual.'
  });
});

test('summary is limited to a short opening and follows the ranked chapter', () => {
  const index = new ManualIndex();
  index.add('doc', 'doc/build/cmake.md', [
    '# Build', '', 'First ' + 'step '.repeat(800), '', '## Failure', '',
    'Verify the build directory. More detail here.'
  ].join('\n'));
  const opening = browse(index, 'doc.build').entries[0].summary;
  assert.ok(opening.length <= 160 && opening.endsWith('…'));
  const [entry] = browse(index, 'doc.build', 'failure').entries;
  assert.equal(entry.summary, 'Verify the build directory.');
  assert.equal(entry.index, 1);
});

test('API shortcuts point at real relative declarations and prefer ranked symbols when filtered', () => {
  const index = new ManualIndex();
  index.add('guide', 'guides/start.md', '# Start\n\n## Select a target');
  const file = 'include/zephyr/drivers/gpio.h';
  index.add('api', file, [
    '/** Output flag. */ #define GPIO_OUTPUT 1',
    '/** Check a pin. */ int gpio_check(void);',
    '/** Write a pin. */ int gpio_write(void);',
    '/** Set up a pin. */ int gpio_configure(void);',
    '/** Duplicate. */ int gpio_write(void);'
  ].join('\n'));
  index.add('api', 'include/zephyr/drivers/flags.h', '/** Flags. */ #define GPIO_FLAGS 0x1U');
  const initial = browse(index, 'api.drivers');
  const pins = initial.entries.find(entry => entry.file === file);
  assert.deepEqual(pins.symbols, [
    {name: 'gpio_configure', index: 3}, {name: 'gpio_check', index: 1}, {name: 'gpio_write', index: 2}
  ]);
  assert.deepEqual(initial.entries[0].symbols, [{name: 'GPIO_FLAGS', index: 0}]);
  for (const symbol of pins.symbols) {
    assert.equal(index.chapter(file, symbol.index).title, symbol.name);
  }
  const [match] = browse(index, 'api.drivers', 'gpio_write').entries;
  assert.deepEqual(match.symbols, [{name: 'gpio_write', index: match.index}]);
  assert.equal(match.hit, match.symbols[0].name);
});

test('a single ranking supplies file counts across sources, even when the current topic has no results', () => {
  const index = new ManualIndex();
  index.add('guide', 'guides/start.md', '# Mutex\n\n## Mutex use');
  index.add('doc', 'doc/build/cmake.md', '# Build');
  index.add('doc', 'doc/kernel/locks.md', '# Mutex\n\n## Mutex example');
  index.add('doc', 'doc/kernel/threads.md', '# Thread mutex');
  index.add('api', 'include/zephyr/kernel.h', '/** Mutex. */ void k_mutex_take(void);');
  const initial = browse(index, 'doc.build');
  assert.ok(!Object.hasOwn(initial, 'matches'));
  const empty = browse(index, 'doc.build', '互斥锁');
  assert.equal(empty.entries.length, 0);
  assert.equal(empty.groups, initial.groups);
  assert.deepEqual(empty.matches, {guide: 1, 'doc.kernel': 2, 'api.kernel': 1});
  const one = browse(index, 'doc.kernel', '互斥锁', 'sync');
  assert.equal(one.entries.length, 1);
  assert.equal(one.matches, empty.matches);
  index.add('doc', 'doc/build/kconfig.md', '# Mutex options');
  assert.equal(browse(index, 'doc.build', '互斥锁').matches['doc.build'], 1);
  assert.deepEqual(browse(index, 'doc.build', 'missing').matches, {});
});
