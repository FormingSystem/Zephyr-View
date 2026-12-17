'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {ManualIndex} = require('../extension/manualIndex');
const {catalogPage} = require('../extension/manualCatalog');

test('Zephyr subsystem paths keep their topic and filter by family in both languages', () => {
  const index = new ManualIndex();
  const paths = [
    ['doc/build/cmake-ref/index.rst', 'doc.build', 'cmake'],
    ['doc/build/kconfig/zh-CN/tips.md', 'doc.build', 'kconfig'],
    ['doc/build/dts/bindings-syntax.rst', 'doc.build', 'bindings'],
    ['doc/zh/build/dts/howtos.md', 'doc.build', 'devicetree'],
    ['doc/构建/设备树/语法.md', 'doc.build', 'devicetree'],
    ['doc/develop/toolchains/zephyr_sdk.rst', 'doc.build', 'toolchain'],
    ['doc/develop/west/build-flash-debug.rst', 'doc.build', 'west'],
    ['doc/build/sysbuild/index.rst', 'doc.build', 'sysbuild'],
    ['doc/build/signing/index.rst', 'doc.build', 'flashing'],
    ['doc/hardware/peripherals/uart.rst', 'doc.drivers', 'serial'],
    ['doc/hardware/peripherals/i2c_eeprom_target.rst', 'doc.drivers', 'bus'],
    ['doc/kernel/services/threads/workqueue.rst', 'doc.kernel', 'threads'],
    ['doc/kernel/services/synchronization/mutexes.rst', 'doc.kernel', 'sync'],
    ['doc/kernel/services/data_passing/message_queues.rst', 'doc.kernel', 'ipc'],
    ['doc/services/connectivity/bluetooth/api/mesh/index.rst', 'doc.wireless', 'mesh'],
    ['doc/services/connectivity/networking/api/mqtt.rst', 'doc.network', 'protocols'],
    ['doc/services/connectivity/networking/api/wifi_crypto.rst', 'doc.network', 'wifi'],
    ['doc/services/connectivity/usb/index.rst', 'doc.network', 'usb'],
    ['doc/services/connectivity/modbus/index.rst', 'doc.network', 'fieldbus'],
    ['doc/services/device_mgmt/index.rst', 'doc.services', 'management'],
    ['doc/services/pm/index.rst', 'doc.services', 'power'],
    ['doc/develop/twister/index.rst', 'doc.debug', 'testing'],
    ['doc/develop/sca/index.rst', 'doc.debug', 'testing'],
    ['doc/services/debugging/gdbstub.rst', 'doc.debug', 'debugging'],
    ['doc/services/profiling/index.rst', 'doc.debug', 'tracing'],
    ['doc/develop/manifest/index.rst', 'doc.project', 'manifest'],
    ['doc/develop/tools/vscode.rst', 'doc.project', 'develop'],
    ['doc/contribute/index.rst', 'doc.project', 'contribute'],
    ['doc/hardware/porting/board_porting.rst', 'doc.hardware', 'boards'],
    ['doc/hardware/porting/soc_porting.rst', 'doc.hardware', 'porting'],
    ['doc/hardware/arch/risc-v.rst', 'doc.hardware', 'arch'],
    ['include/zephyr/logging/log.h', 'api.debug', 'logging'],
    ['include/zephyr/devicetree/gpio.h', 'api.build', 'devicetree'],
    ['include/zephyr/dt-bindings/gpio/gpio.h', 'api.build', 'gpio'],
    ['include/zephyr/dt-bindings/clock/stm32_common_clocks.h', 'api.build', 'timer'],
    ['include/zephyr/dt-bindings/dt-util.h', 'api.build', 'bindings'],
    ['include/zephyr/drivers/gpio.h', 'api.drivers', 'gpio'],
    ['include/zephyr/drivers/sensor/clock.h', 'api.drivers', 'sensor'],
    ['include/zephyr/drivers/flash.h', 'api.drivers', 'storage'],
    ['include/zephyr/drivers/display.h', 'api.drivers', 'display'],
    ['include/zephyr/net/socket_service.h', 'api.network', 'sockets'],
    ['include/zephyr/net/ethernet.h', 'api.network', 'ethernet'],
    ['include/zephyr/net/ipv4_nat.h', 'api.network', 'ip'],
    ['include/zephyr/bluetooth/gatt.h', 'api.wireless', 'gatt'],
    ['include/zephyr/bluetooth/audio/bap.h', 'api.wireless', 'audio'],
    ['include/zephyr/kernel/mm.h', 'api.kernel', 'memory']
  ];
  for (const [file] of paths) {
    if (file.endsWith('.h')) index.add('api', file, '/** SPI, GPIO, UART. */ int example(void);');
    else index.add('doc', file, 'SPI, GPIO, UART\n===============');
  }
  for (const [file, topic, facet] of paths) {
    const {catalog} = catalogPage(index, topic, '', 0, facet);
    assert.equal(catalog.subtopic, facet);
    assert.ok(catalog.entries.some(book => book.file === file), file);
    assert.equal(catalog.facets.find(row => row.id === facet).count, catalog.entries.length);
    assert.equal(catalog.facets.reduce((n, row) => n + row.count, 0), catalog.groups.find(group => group.id === topic).count);
  }
});

test('catalog landing pages precede nested indexes and numeric filenames sort naturally', () => {
  const index = new ManualIndex();
  for (const file of ['cmake/part10.md', 'kconfig/index.rst', 'cmake/part2.md', 'cmake/index.rst', 'index.zh-CN.md']) {
    index.add('doc', 'doc/build/' + file, 'Build\n=====');
  }
  const {catalog} = catalogPage(index, 'doc.build', '', 0);
  assert.deepEqual(catalog.entries.map(book => book.file), [
    'doc/build/index.zh-CN.md', 'doc/build/cmake/index.rst', 'doc/build/kconfig/index.rst',
    'doc/build/cmake/part2.md', 'doc/build/cmake/part10.md'
  ]);
});

test('catalog search partitions matching books once, preserves sibling counts and retires stale pages', () => {
  const index = new ManualIndex();
  for (let i = 0; i < 23; i++) {
    index.add('doc', 'doc/build/dts/part' + i + '.md', '# Tree\n\n## needle\n\n## needle again');
  }
  index.add('doc', 'doc/build/dts/index.md', '# Device tree');
  index.add('doc', 'doc/build/kconfig/index.md', '# needle');
  index.add('doc', 'doc/build/cmake/index.md', '# Package');
  index.add('doc', 'doc/kernel/index.md', '# needle');
  const browse = (subtopic, page = 0) => index.search({kind: 'catalog', topic: 'doc.build', query: 'needle', page, subtopic});
  const first = browse('devicetree');
  const last = browse('devicetree', 100);
  assert.equal(first.catalog.entries.length, 20);
  assert.equal(first.catalog.entries[0].index, 1);
  assert.equal(first.counts.catalog, 23);
  assert.equal(last.start, 20);
  assert.equal(last.catalog.entries.length, 3);
  assert.equal(first.catalog.facets, last.catalog.facets);
  assert.deepEqual(first.catalog.facets, [{id: 'devicetree', count: 23}, {id: 'kconfig', count: 1}]);
  assert.deepEqual(first.catalog.groups, [{id: 'doc.kernel', count: 1}, {id: 'doc.build', count: 26}]);
  assert.equal(browse('kconfig').counts.catalog, 1);
  assert.equal(browse('').counts.catalog, 24);
  for (const facet of ['constructor', '__proto__', 'cmake', 'gpio']) {
    const empty = browse(facet);
    assert.equal(empty.catalog.subtopic, facet);
    assert.equal(empty.counts.catalog, 0);
    assert.deepEqual(empty.catalog.entries, []);
    assert.equal(empty.catalog.facets, first.catalog.facets);
  }
  index.add('doc', 'doc/build/kconfig/tips.md', '# needle');
  assert.equal(browse('kconfig').counts.catalog, 2);
  assert.equal(catalogPage(index, 'doc.build', '', 0, 'cmake').counts.catalog, 1);
});
