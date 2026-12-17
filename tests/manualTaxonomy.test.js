'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {ManualIndex} = require('../extension/manualIndex');

const examples = [
  ['doc.drivers', 'analog', 'zh-CN/hardware/peripherals/adc.rst', 'hardware/drivers/dac.rst', '硬件/外设/模拟外设/采样.md'],
  ['doc.drivers', 'dma', 'kernel/drivers/dma.rst', '内核/驱动/直接内存访问.md'],
  ['doc.drivers', 'input', 'services/input/gpio-kbd.rst'],
  ['doc.drivers', 'sensor', 'hardware/peripherals/sent.rst'],
  ['doc.drivers', 'motion', 'hardware/peripherals/stepper/index.rst'],
  ['doc.drivers', 'diagnostics', 'hardware/peripherals/edac/index.rst'],
  ['doc.drivers', 'ipc', 'hardware/peripherals/mbox.rst'],
  ['doc.drivers', 'storage', 'hardware/peripherals/otp/api.rst'],
  ['doc.drivers', 'timer', 'hardware/peripherals/watchdog.rst'],
  ['doc.drivers', 'general', 'hardware/peripherals/index.rst', '驱动/自定义/index.md'],
  ['doc.drivers', 'virtualization', '驱动/模拟器/index.md'],
  ['doc.hardware', 'virtualization', 'hardware/emulator/bus_emulators.rst', '硬件/虚拟化/概览.md'],
  ['doc.hardware', 'memory', 'hardware/cache/guide.rst', '硬件/缓存/配置.md'],
  ['doc.hardware', 'firmware', 'hardware/firmware/arm-scmi.rst'],
  ['api.hardware', 'virtualization', 'xen/dom0/domctl.h', 'xen/memory.h'],
  ['api.hardware', 'firmware', 'acpi/acpi.h', 'sip_svc/sip_svc.h'],
  ['api.hardware', 'memory', 'cache.h'],
  ['api.hardware', 'arch', 'arch/xtensa/cache.h'],
  ['api.drivers', 'virtualization', 'drivers/virtio/virtqueue.h', 'drivers/emul.h'],
  ['api.drivers', 'memory', 'drivers/mm/rat.h', 'drivers/misc/flexram/nxp_flexram.h'],
  ['api.drivers', 'display', 'drivers/misc/ft8xx/ft8xx_memory.h', 'drivers/misc/grove_lcd/grove_lcd.h'],
  ['api.drivers', 'controller', 'drivers/bluetooth/hci_nxp_setup.h'],
  ['api.drivers', 'events', 'drivers/misc/interconn/renesas_elc/renesas_elc.h'],
  ['api.drivers', 'radio', 'drivers/lora.h'],
  ['api.drivers', 'analog', 'drivers/adc/adc_emul.h', 'drivers/comparator/nrf_comp.h'],
  ['api.drivers', 'dma', 'drivers/dma.h'],
  ['api.drivers', 'input', 'input/input_touch.h'],
  ['api.drivers', 'interrupts', 'drivers/interrupt_controller/gpio_intc_stm32.h', 'drivers/misc/renesas_ra_external_interrupt/renesas_ra_external_interrupt.h'],
  ['api.drivers', 'firmware', 'drivers/firmware/scmi/clk.h'],
  ['api.drivers', 'mfd', 'drivers/mfd/ds3231.h'],
  ['api.drivers', 'sensor', 'drivers/sensor/adc.h'],
  ['api.build', 'analog', 'dt-bindings/adc/adc.h'],
  ['api.build', 'dma', 'dt-bindings/dma/dma_smartbond.h'],
  ['api.build', 'interrupts', 'dt-bindings/interrupt-controller/arm-gic.h'],
  ['api.build', 'power', 'dt-bindings/reset/ch32-common.h'],
  ['api.build', 'bindings', 'dt-bindings/misc/dma.h'],
  ['api.build', 'memory', 'dt-bindings/memory-attr/memory-attr-arm.h', 'dt-bindings/reserved-memory/nordic-owned-memory.h'],
  ['api.build', 'events', 'dt-bindings/misc/renesas/ra-elc/ra8t1-elc.h'],
  ['doc.build', 'snippets', 'build/snippets/using.rst', '构建/构建片段/编写.md'],
  ['doc.kernel', 'utilities', 'kernel/cleanup.rst', 'kernel/util/index.rst'],
  ['api.kernel', 'utilities', 'cleanup.h'],
  ['api.kernel', 'userspace', 'internal/syscall_handler.h'],
  ['doc.services', 'management', 'services/device_mgmt/index.rst', '服务/设备管理/升级.md'],
  ['doc.services', 'diagnostics', 'services/observability.rst', 'services/cpu_load/index.rst'],
  ['api.services', 'diagnostics', 'sys/cpu_load.h', 'task_wdt/task_wdt.h'],
  ['doc.services', 'utilities', 'services/binary_descriptors/index.rst', 'services/uuid/index.rst'],
  ['api.services', 'utilities', 'sys/util_utf8.h', 'sys/util_macro.h', 'bindesc.h'],
  ['doc.services', 'virtualization', 'services/virtualization/ivshmem.rst'],
  ['doc.wireless', 'testing', 'services/connectivity/bluetooth/autopts/autopts-linux.rst'],
  ['api.wireless', 'testing', 'bluetooth/testing.h'],
  ['doc.wireless', 'packets', 'services/connectivity/bluetooth/api/data_buffer.rst'],
  ['api.wireless', 'packets', 'bluetooth/buf.h'],
  ['api.wireless', 'audio', 'bluetooth/sbc.h'],
  ['doc.network', 'ethernet', 'services/connectivity/networking/api/mac_config.rst'],
  ['doc.network', 'timer', 'services/connectivity/networking/api/net_time.rst'],
  ['api.network', 'timer', 'net/net_timeout.h'],
  ['doc.network', 'interfaces', 'services/connectivity/networking/conn_mgr/index.rst', '网络/连接管理.md'],
  ['doc.network', 'packets', 'services/connectivity/networking/api/net_pkt.rst', 'services/net_buf/index.rst'],
  ['doc.network', 'monitoring', 'services/connectivity/networking/net_pkt_processing_stats.rst'],
  ['doc.network', 'hosts', 'services/connectivity/networking/qemu_setup.rst'],
  ['doc.network', 'radio', 'services/connectivity/networking/api/thread.rst'],
  ['doc.network', 'modem', 'services/connectivity/modem/index.rst'],
  ['api.network', 'interfaces', 'net/net_if.h', 'net/conn_mgr/connectivity_wifi_mgmt.h'],
  ['api.network', 'packets', 'net/net_pkt_filter.h', 'net_buf.h'],
  ['api.network', 'monitoring', 'net/prometheus/collector.h'],
  ['api.network', 'modem', 'modem/ppp.h'],
  ['api.network', 'radio', 'net/openthread.h', 'lorawan/lorawan.h'],
  ['api.network', 'protocols', 'net/ppp.h']
];

test('catalog filters follow the owning subsystem across different manual roots', () => {
  const index = new ManualIndex();
  const expected = new Map();
  for (const [topic, facet, ...paths] of examples) {
    const api = topic.startsWith('api.');
    const files = paths.map(file => (api ? 'include/zephyr/' : 'doc/') + file);
    for (const file of files) {
      index.add(api ? 'api' : 'doc', file, api ? '/** Lookup. */ int lookup(void);' : 'Lookup\n======');
    }
    const key = topic + '/' + facet;
    assert.ok(!expected.has(key), 'duplicate fixture group ' + key);
    expected.set(key, files.sort());
  }
  for (const query of ['', 'lookup']) {
    for (const [key, files] of expected) {
      const [topic, subtopic] = key.split('/');
      const {catalog} = index.search({kind:'catalog', topic, subtopic, query});
      assert.deepEqual(catalog.entries.map(book => book.file).sort(), files, key);
      const peer = topic.replace(/^(doc|api)/, kind => kind === 'doc' ? 'api' : 'doc');
      assert.equal(catalog.pairedFilter, expected.has(peer + '/' + subtopic) ? subtopic : undefined, key);
    }
  }
});

test('catalog filters have localized labels in both languages', () => {
  const code = fs.readFileSync(require.resolve('../extension/media/manualTopics.js'), 'utf8');
  const view = vm.runInNewContext(code + '\ncreateManualTopics');
  const el = () => ({setAttribute() {}});
  const zh = view({el, t:cn => cn});
  const en = view({el, t:(_, english) => english});
  for (const [topic, facet] of examples) {
    const chinese = zh.name(topic, facet).split(' · ').at(-1);
    const english = en.name(topic, facet).split(' · ').at(-1);
    assert.notEqual(chinese, '其他', facet);
    assert.notEqual(english, 'Other', facet);
    assert.match(chinese, /\p{Script=Han}/u, facet);
    assert.doesNotMatch(english, /\p{Script=Han}/u, facet);
  }
});
