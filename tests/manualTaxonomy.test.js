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
  ['doc.drivers', 'general', 'hardware/peripherals/index.rst', '驱动/模拟器/index.md'],
  ['api.drivers', 'analog', 'drivers/adc/adc_emul.h', 'drivers/comparator/nrf_comp.h'],
  ['api.drivers', 'dma', 'drivers/dma.h'],
  ['api.drivers', 'input', 'input/input_touch.h'],
  ['api.drivers', 'interrupts', 'drivers/interrupt_controller/gpio_intc_stm32.h'],
  ['api.drivers', 'firmware', 'drivers/firmware/scmi/clk.h'],
  ['api.drivers', 'mfd', 'drivers/mfd/ds3231.h'],
  ['api.drivers', 'sensor', 'drivers/sensor/adc.h'],
  ['api.build', 'analog', 'dt-bindings/adc/adc.h'],
  ['api.build', 'dma', 'dt-bindings/dma/dma_smartbond.h'],
  ['api.build', 'interrupts', 'dt-bindings/interrupt-controller/arm-gic.h'],
  ['api.build', 'power', 'dt-bindings/reset/ch32-common.h'],
  ['api.build', 'bindings', 'dt-bindings/misc/dma.h'],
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

test('driver, binding and network filters follow the owning subsystem across different manual roots', () => {
  const index = new ManualIndex();
  const expected = new Map();
  for (const [topic, facet, ...paths] of examples) {
    const api = topic.startsWith('api.');
    const files = paths.map(file => (api ? 'include/zephyr/' : 'doc/') + file);
    for (const file of files) {
      index.add(api ? 'api' : 'doc', file, api ? '/** Lookup. */ int lookup(void);' : 'Lookup\n======');
    }
    expected.set(topic + '/' + facet, files.sort());
  }
  for (const query of ['', 'lookup']) {
    for (const [key, files] of expected) {
      const [topic, subtopic] = key.split('/');
      const {catalog} = index.search({kind:'catalog', topic, subtopic, query});
      assert.deepEqual(catalog.entries.map(book => book.file).sort(), files, key);
    }
  }
});

test('new hardware and connectivity filters have localized labels in both languages', () => {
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
