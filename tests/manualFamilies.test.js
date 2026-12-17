'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {ManualIndex} = require('../extension/manualIndex');

// Use the same ambiguous words in every book. Only the enclosing subsystem
// should decide its place in the directory, including local translations.
const books = [
  ['kernel', 'structures', 'kernel/data_structures/ring_buffers.rst'],
  ['kernel', 'userspace', 'kernel/usermode/memory_domain.rst', '内核/用户态/概述.md', 'syscall.h'],
  ['kernel', 'interrupts', 'kernel/services/interrupts.rst', 'irq_offload.h', 'sw_isr_table.h'],
  ['kernel', 'sync', 'kernel/services/other/atomic.rst'],
  ['kernel', 'memory', 'kernel/internal/mm.h'],
  ['wireless', 'classic', 'services/connectivity/bluetooth/shell/classic/l2cap.rst', 'bluetooth/classic/hfp_ag.h'],
  ['wireless', 'connection', 'services/connectivity/bluetooth/shell/host/gap.rst', 'bluetooth/l2cap.h'],
  ['wireless', 'controller', 'services/connectivity/bluetooth/api/hci_raw.rst', 'bluetooth/controller.h'],
  ['wireless', 'audio', 'services/connectivity/bluetooth/shell/audio/bap.rst'],
  ['wireless', 'gatt', 'services/connectivity/bluetooth/shell/host/gatt.rst', 'bluetooth/services/hrs.h'],
  ['storage', 'general', 'services/storage/index.rst'],
  ['storage', 'flash', 'services/storage/stream/stream_flash.rst', 'fs/fcb.h', 'storage/flash_map.h'],
  ['storage', 'filesystems', 'zh-CN/services/storage/file_system/index.md', 'fs/littlefs.h'],
  ['storage', 'block', 'services/storage/disk/nvme.rst', '存储/磁盘/分区.md', 'sd/sdio.h'],
  ['storage', 'persistent', 'services/storage/settings/index.rst', 'kvss/nvs.h', 'retention/bootmode.h'],
  ['security', 'safety', 'safety/safety_requirements/getting_started/index.rst'],
  ['security', 'advisories', 'security/vulnerabilities/2025.rst', '安全/漏洞/报告.md'],
  ['security', 'hardening', 'security/standards/etsi-303645.rst'],
  ['security', 'authentication', 'services/authentication/fido2/index.rst', 'data/jwt.h'],
  ['security', 'crypto', 'services/crypto/psa_crypto.zh-CN.md', 'psa/key_ids.h'],
  ['security', 'trusted', 'services/tfm/build.rst'],
  ['services', 'management', 'services/device_mgmt/smp_groups/smp_group_1.rst', 'mgmt/mcumgr/transport/smp_shell.h'],
  ['services', 'portability', 'services/portability/posix/index.rst', 'posix/sys/eventfd.h'],
  ['services', 'extensions', 'services/llext/build.rst', 'llext/fs_loader.h'],
  ['services', 'console', 'services/shell/index.rst', 'shell/shell_mqtt.h'],
  ['services', 'rtio', 'services/rtio/index.rst', 'rtio/sqe.h'],
  ['services', 'serialization', 'services/serialization/cbor.rst', 'data/json.h'],
  ['services', 'algorithms', 'services/dsp/index.rst', 'math/interpolation.h'],
  ['services', 'structures', 'sys/ring_buffer.h'],
  ['drivers', 'storage', 'drivers/storage/disk.h']
];

test('manual filters partition documents and headers by subsystem, independent of nested names', () => {
  const index = new ManualIndex();
  const expected = new Map();
  for (const [subject, facet, ...paths] of books) {
    for (const path of paths) {
      const api = path.endsWith('.h');
      const file = (api ? 'include/zephyr/' : 'doc/') + path;
      const kind = api ? 'api' : 'doc';
      index.add(kind, file, api ? '/** Shell and flash. */ int lookup(void);' : 'Shell and flash\n===============');
      expected.set(file, [kind + '.' + subject, facet]);
    }
  }
  const query = {kind:'catalog', page:0, query:''};
  for (const {id:topic, count} of index.search(query).catalog.groups) {
    const {facets} = index.search({...query, topic}).catalog;
    assert.equal(facets.reduce((sum, row) => sum + row.count, 0), count);
    for (const {id:subtopic, count:size} of facets) {
      const {entries} = index.search({...query, topic, subtopic}).catalog;
      assert.equal(entries.length, size);
      for (const {file} of entries) {
        assert.deepEqual(expected.get(file), [topic, subtopic], file);
        expected.delete(file);
      }
    }
  }
  assert.deepEqual([...expected.keys()], []);
});

test('the webview has a localized breadcrumb for every new family', () => {
  const code = fs.readFileSync(require.resolve('../extension/media/manualTopics.js'), 'utf8');
  const {createManualTopics} = vm.runInNewContext(code + '\n({createManualTopics})');
  const el = () => ({setAttribute() {}});
  const zh = createManualTopics({el, t:chinese => chinese});
  const en = createManualTopics({el, t:(_, english) => english});
  for (const [subject, facet] of books) {
    const topic = 'doc.' + subject;
    const chinese = zh.name(topic, facet).split(' · ').at(-1);
    const english = en.name(topic, facet).split(' · ').at(-1);
    assert.notEqual(chinese, '其他', facet);
    assert.notEqual(english, 'Other', facet);
    assert.match(chinese, /\p{Script=Han}/u, facet);
    assert.doesNotMatch(english, /\p{Script=Han}/u, facet);
  }
});
