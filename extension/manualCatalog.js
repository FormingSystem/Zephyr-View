'use strict';

// Keep the same subject order in the document and header lists. The path
// (not words from the article) decides where a book lives in the catalog.
const subjects = [
  ['intro', /^(?:introduction|(?:develop\/)?getting[ _-]started|入门|简介|快速开始)/],
  ['kernel', /^(?:kernel|synchronization|threads|sys_clock|timing|app_memory|spinlock|irq|shared_irq|sw_isr|(?:internal\/)?syscall|multi_heap|fatal|sleep|init[.]|cleanup[.]|内核|线程|同步)/],
  ['build', /^(?:build|kconfig|cmake|west|devicetree|dt-bindings|toolchain|linker|sysbuild|dts[./]|develop\/(?:west|toolchains|application|flash_debug)|构建|配置|设备树)/],
  ['drivers', /^(?:hardware\/pinctrl|drivers?|device[./]|sensor|sensing|gpio|can[./]|pinctrl|input|display|video|audio|gnss|驱动|输入设备|设备(?!树|管理))/],
  ['hardware', /^(?:hardware|boards?|soc|arch|platform|cpu[./]|acpi|sip_svc|xen|cache[.]|硬件|移植|开发板)/],
  ['wireless', /^(?:bluetooth|connectivity\/bluetooth|蓝牙)/],
  ['network', /^(?:net|connectivity|wifi|usb|modem|modbus|lorawan|canbus|网络|通信|连接)/],
  ['storage', /^(?:storage|file_system|fs[./]|disk|settings|flash|zvfs|nvmem|kvss|retention|sd[./]|存储|文件系统)/],
  ['security', /^(?:security|safety|crypto|authentication|psa|tfm|jwt|data\/jwt|可信|安全|加密)/],
  ['debug', /^(?:develop\/(?:test|debug|optim|twister|sca)|test|debug|logging|tracing|profiling|instrumentation|ztest|dap\/|调试|测试|日志)/],
  ['examples', /^(?:samples?|examples?|demos?|示例|例程)/],
  ['services', /^(?:libraries|lib[./]|sys[./]|posix|os|pm[./]|mem_mgmt|ipc|zbus|shell|mgmt|rtio|llext|smf|task_wdt|cpu_freq|cpu_load|console|math|data\/|dsp|dfu|pmci|portability|random|stats|bindesc[.]|系统服务|服务|设备管理|库)/],
  ['project', /^(?:develop|project|releases?|contribut|migration|项目|贡献|发布|开发)/],
  ['other']
];

// Match the subsystem at the start of its own path. A vendor header named
// "clock.h" inside drivers/sensor still belongs to the sensor family.
const peripherals = [
  ['gpio', /^(?:gpio|tgpio|timeaware_gpio|pinctrl|引脚)/],
  ['input', /^(?:input|ps2|输入)/],
  ['analog', /^(?:(?:analog|adc|dac|comparator|opamp)[./_-]|模拟外设|模数转换|数模转换|比较器|运放)/],
  ['motion', /^(?:motion_actuation|stepper|haptics|buzzer|运动控制|步进电机)/],
  ['interrupts', /^(?:interrupt[-_]controller|misc\/renesas_r[ax]_external_interrupt|中断)/],
  ['events', /^(?:misc\/(?:renesas\/ra-elc|interconn\/renesas_elc)\/|事件链接)/],
  ['dma', /^(?:dma[./_-]|直接内存访问)/],
  ['ipc', /^(?:ipm|(?:misc\/)?mbox|hwspinlock|邮箱|核间通信)/],
  ['mfd', /^(?:mfd[./]|多功能设备)/],
  ['firmware', /^(?:firmware|sip_svc|固件)/],
  ['diagnostics', /^(?:system_diagnostics|hwinfo|edac|coredump|debug|swdp|crc|entropy|peci|mux[./]|系统诊断)/],
  ['memory', /^(?:mm[./]|cache[./]|misc\/flexram\/|memory-(?:attr|controller)\/|reserved-memory\/|内存|缓存)/],
  ['controller', /^bluetooth(?:[.]|\/hci)/],
  ['radio', /^lora[./]/],
  ['modem', /^(?:modem|cellular|调制解调器)/],
  ['serial', /^(?:serial|uart|console|串口)/],
  ['bus', /^(?:communication[./]|i[23]c|m?spi|espi|qspi|xspi|smbus|pcie|w1|pulse_io|dali|总线)/],
  ['sensor', /^(?:sensor|sensing|emul_sensor|gnss|biometrics|psi5|sent[./]|传感器)/],
  ['timer', /^(?:clock|counter|rtc|pwm|timer|timing|ptp_clock|watchdog|看门狗|时钟|定时器)/],
  ['display', /^(?:auxdisplay|display|video|mipi|led|lvgl|misc\/(?:ft8xx|grove_lcd)\/|显示|视频)/],
  ['audio', /^(?:audio|i2s|dai|音频)/],
  ['power', /^(?:power|charger|regulator|battery|(?:emul_)?fuel_gauge|pm_cpu|bc12|reset|tcpc|wuc|电源|复位)/],
  ['storage', /^(?:storage|disk|loopback_disk|eeprom|flash|nvmem|sdhc|memory_storage|memc|otp|(?:emul_)?bbram|retained_mem|存储)/],
  ['virtualization', /^(?:virtio|virtualization|emul[._/]|模拟器|虚拟化|仿真)/],
  ['fieldbus', /^(?:can[./_]|modbus)/],
  ['usb', /^usb/],
  ['wifi', /^wifi/],
  ['ethernet', /^(?:ethernet|mdio)/]
];

const families = {
  build: [
    ['bindings', /^(?:dts|devicetree|设备树)\/(?:bindings|绑定)/],
    ['devicetree', /^(?:dts|devicetree|设备树)/],
    ['kconfig', /^(?:kconfig|配置)/],
    ['cmake', /^(?:cmake|zephyr_cmake)/],
    ['west', /^west/],
    ['toolchain', /^(?:toolchain|linker|工具链)/],
    ['sysbuild', /^sysbuild/],
    ['snippets', /^(?:snippets[./]|构建片段)/],
    ['flashing', /^(?:flash|signing|烧录|签名)/]
  ],
  kernel: [
    ['threads', /^(?:thread|scheduling|smp|other\/thread_local_storage|线程|调度)/],
    ['sync', /^(?:synchronization|spinlock|locks?|polling|other\/atomic|同步)/],
    ['memory', /^(?:app_memory|memory|(?:internal\/)?mm[./]|multi_heap|内存)/],
    ['timer', /^(?:timing|timeutil|sys_clock|sleep|时钟|定时器)/],
    ['ipc', /^(?:data_passing|ipc|消息)/],
    ['structures', /^(?:data_structures|数据结构)/],
    ['userspace', /^(?:usermode|(?:internal\/)?syscall|用户态|用户空间|系统调用)/],
    ['utilities', /^(?:cleanup|util[./]|iterable_sections|通用工具)/],
    ['diagnostics', /^(?:(?:other\/)?fatal|stats[./]|系统诊断)/],
    ['interrupts', /^(?:interrupts|irq|shared_irq|sw_isr|中断)/]
  ],
  drivers: peripherals,
  hardware: [
    ['boards', /^(?:(?:porting\/)?(?:board|shield)|开发板)/],
    ['arch', /^(?:arch|cpu[./]|体系结构)/],
    ['memory', /^(?:cache[./]|barriers[./]|缓存|内存)/],
    ['firmware', /^(?:acpi|firmware|sip_svc|固件)/],
    ['virtualization', /^(?:emulator|virtualization|xen[./]|虚拟化|模拟器|仿真)/],
    ['porting', /^(?:porting|soc|移植)/]
  ],
  wireless: [
    ['mesh', /^mesh/],
    ['audio', /^(?:audio|sbc[.]|音频)/],
    ['testing', /^(?:autopts|bluetooth-qual|testing|测试)/],
    ['packets', /^(?:buf[.]|data_buffer|数据缓冲区)/],
    ['crypto', /^(?:crypto[.]|ead[.]|加密)/],
    ['develop', /^(?:bluetooth-(?:tools|dev)|开发)/],
    ['console', /^(?:bluetooth-shell|控制台)/],
    ['classic', /^(?:classic|经典蓝牙)/],
    ['gatt', /^(?:gatt|att[./]|services[./]|uuid|属性|服务)/],
    ['controller', /^(?:controller|bluetooth-ctlr|hci|控制器)/],
    ['connection', /^(?:conn[./]|connection|gap|l2cap|iso[./]|cs[.]|连接)/]
  ],
  network: [
    ['usb', /^usb/],
    ['fieldbus', /^(?:canbus|modbus|socketcan)/],
    ['wifi', /^wifi/],
    ['ethernet', /^(?:ethernet|eth_bridge|mac_config|dsa|lldp|mdio|mii|phy|vlan|tsn|8021q)/],
    ['timer', /^(?:net_time(?:out)?[./]|网络时钟)/],
    ['sockets', /^(?:socket|socks5|套接字)/],
    ['ip', /^(?:ip[46v_./]|net_ip|icmp|igmp|mld|dhcp|m?dns|udp|tcp|dplpmtud)/],
    ['protocols', /^(?:protocols|coap|http|mqtt|lwm2m|quic|websocket|t?ftp|sntp|g?ptp|ppp|ocpp|ssh|rtp|mcp[./]|wireguard|trickle|协议)/],
    ['interfaces', /^(?:conn_mgr|net_(?:if|l2|linkaddr|config|context|event|mgmt|offload|hostname|core)|system_mgmt|hostname|offloaded_netdev|virtual[._]|loopback|网络接口|连接管理)/],
    ['monitoring', /^(?:capture|latmon|net_(?:shell|stats|pkt_processing_stats)|network_(?:monitoring|tracing)|prometheus|promiscuous|zperf|抓包|网络诊断)/],
    ['packets', /^(?:net_(?:buf|pkt)|buf_mgmt|traffic-class|数据包|缓冲区)/],
    ['radio', /^(?:ieee802154|(?:open)?thread[./]|lora|低功耗无线)/],
    ['modem', /^(?:modem|调制解调器)/],
    ['hosts', /^(?:networking_with_|native_sim_setup|qemu_|armfvp_|主机联网)/]
  ],
  storage: [
    ['flash', /^(?:(?:fs\/)?fcb|flash|stream[./_]|nvmem|闪存)/],
    ['filesystems', /^(?:file_system|fs[./]|zvfs|文件系统)/],
    ['block', /^(?:disk|sd[./]|磁盘|块设备)/],
    ['persistent', /^(?:settings|retention|secure_storage|kvss|nvs[./]|zms[./]|设置|持久化)/]
  ],
  security: [
    ['safety', /^(?:safety|功能安全)/],
    ['advisories', /^(?:vulnerabilities|reporting|漏洞)/],
    ['hardening', /^(?:standards|control-flow-integrity|hardening|secure-coding|sensor-threat|标准|加固)/],
    ['authentication', /^(?:authentication|(?:data\/)?jwt|身份认证)/],
    ['crypto', /^(?:crypto|psa|加密|密码学)/],
    ['trusted', /^(?:tfm|可信固件)/]
  ],
  services: [
    ['power', /^(?:pm[./]|power|cpu_freq|sys\/poweroff|电源)/],
    ['ipc', /^(?:ipc|zbus|messaging|sys\/winstream|消息)/],
    ['memory', /^(?:mem_mgmt|memory_management|sys\/(?:mem_|(?:sys_|multi_)?heap)|内存)/],
    ['management', /^(?:mgmt|pmci|dfu|device_management|device_mgmt[./]|设备管理)/],
    ['diagnostics', /^(?:observability|task_wdt|stats[./]|(?:sys\/)?cpu_load|系统诊断)/],
    ['utilities', /^(?:binary_descriptors|bindesc[.]|uuid[./]|sys\/(?:util[._]|uuid[.]|iterable_sections)|通用工具)/],
    ['virtualization', /^(?:virtualization|虚拟化)/],
    ['portability', /^(?:portability|posix|兼容层)/],
    ['extensions', /^(?:llext|可加载扩展)/],
    ['console', /^(?:shell|console|formatted_output|sys\/(?:cbprintf|printk)|控制台)/],
    ['rtio', /^rtio[./]/],
    ['serialization', /^(?:serialization|data\/(?:cobs|json)|crc|sys\/(?:base64|byteorder|crc)|序列化)/],
    ['algorithms', /^(?:algorithms|dsp|math|sys\/(?:math|linear_range|minmax)|算法)/],
    ['structures', /^(?:sys\/(?:bitarray|dlist|hash_map|min_heap|[ms]psc_|rb[./]|ring|set[./]|sf?list)|数据结构)/],
    ['sync', /^(?:notify[.]|sys\/(?:atomic|barrier|mutex|sem[./]|notify))/],
    ['timer', /^sys\/(?:clock|time)/]
  ],
  debug: [
    ['testing', /^(?:test|twister|ztest|sca|测试)/],
    ['logging', /^(?:logging|日志)/],
    ['tracing', /^(?:tracing|profiling|instrumentation|optim)/],
    ['debugging', /^(?:debug|dap\/|调试)/]
  ],
  project: [
    ['manifest', /^manifest/],
    ['develop', /^(?:api|languages|modules|tools|env_vars|beyond-gsg|开发)/],
    ['contribute', /^(?:contribut|贡献)/]
  ]
};

function classify(file) {
  const key = file.toLowerCase().replace(/^(?:doc|include\/zephyr)\//, '')
    .replace(/(^|\/)(?:zh(?:[-_]cn)?|en(?:[-_]us)?)\//, '$1')
    .replace(/\.(?:zh(?:[-_]cn)?|en(?:[-_]us)?)(?=\.(?:md|rst)$)/, '');
  // Driver manuals live under both kernel and hardware. Normalize only
  // their catalog key. File paths used for navigation stay unchanged.
  const relative = key.replace(/^(?:reference|services|subsystems|参考|服务|子系统)\//, '')
    .replace(/^(?:(?:kernel|hardware)\/drivers|hardware\/peripherals|(?:内核|硬件)\/驱动|硬件\/外设)(?=[./])/, 'drivers');
  const fallback = /^(?:services|subsystems|服务|子系统)\//.test(key) ? 'services' : 'other';
  const subject = /^index\./.test(key) ? 'intro' : subjects.find(([, pattern]) => pattern?.test(relative))?.[0] || fallback;
  const binding = relative.startsWith('dt-bindings/');
  const stem = binding || subject === 'drivers'
    ? relative.replace(/^(?:dt-bindings|hardware|drivers?|驱动)\//, '')
    : relative.replace(/^(?:storage|security|存储|安全|系统服务|服务|库)\//, '')
      .replace(/^(?:build|develop|kernel(?:\/services)?|hardware|构建|内核|硬件)\//, '')
      .replace(/^connectivity\//, '')
      .replace(/^(?:networking|network|net|网络)\/(?:api\/)?/, '')
      .replace(/^(?:bluetooth|蓝牙)\/(?:api\/|shell\/(?:host\/)?)?/, '');
  const rules = binding ? peripherals : families[subject];
  const facet = rules?.find(([, pattern]) => pattern.test(stem))?.[0] || (binding ? 'bindings' : 'general');
  // Put a section's own landing page ahead of nested indexes, then sort
  // numbered books naturally (e.g. release-notes-3.9 before 3.10).
  const priority = /(?:^|\/)(?:index|readme)\.(md|rst)$/.test(key) ? key.split('/').length : Number.MAX_SAFE_INTEGER;
  return {file, subject, facet, key, priority};
}

const byName = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});

function section(books, matches) {
  const files = [], byFacet = new Map();
  for (const {file, facet} of books) {
    // Keep sibling filters in the same order even when the first matching
    // file changes. Count files, including a multi-hit book only once.
    if (!byFacet.has(facet)) byFacet.set(facet, []);
    if (matches && !matches.has(file)) continue;
    files.push(file);
    byFacet.get(facet).push(file);
  }
  const facets = [];
  for (const [id, items] of byFacet) {
    if (items.length) facets.push({id, count: items.length});
  }
  return {files, byFacet, facets};
}

function buildCatalog(index) {
  const buckets = new Map([['guide', []]]);
  const topics = new Map();
  const directory = {};
  for (const kind of ['doc', 'api']) {
    for (const [id] of subjects) buckets.set(kind + '.' + id, []);
  }
  for (const [file, source] of index.sources) {
    if (!source.count) continue;
    const book = source.kind === 'guide' ? {file, facet: 'general'} : classify(file);
    const id = book.subject ? source.kind + '.' + book.subject : 'guide';
    buckets.get(id).push(book);
    topics.set(file, id);
    // A chapter or declaration never adds a second file to the home directory.
    if (book.subject) {
      const section = directory[book.subject] ??= {};
      const counts = section[book.facet] ??= {};
      counts[source.kind] = (counts[source.kind] || 0) + 1;
    }
  }
  const groups = [];
  for (const [id, books] of buckets) {
    if (!books.length) continue;
    groups.push({id, count: books.length});
    if (id !== 'guide') {
      books.sort((a, b) => a.priority - b.priority || byName.compare(a.key, b.key));
    }
  }
  return {buckets, groups, topics, directory, sections: new Map(), previews: new Map(), hits: new WeakMap()};
}

// Extract a single line of prose from an indexed heading. Only inspect the
// opening blocks of visible chapters, never the complete source document.
function sentence(text, row) {
  text = text.trim().replace(/\s+/g, ' ');
  if (!text || text === row.title || text === row.file ||
      /^(?:简体中文|中文|English)\s*[|·]|^https?:\/\/|^[^\s]+\.(?:rst|md|h)$/.test(text)) return;
  const end = /[。！？]|(?<!\be\.g|\bi\.e)[.!?](?=\s|$)/i.exec(text);
  if (end) text = text.slice(0, end.index + 1);
  if (text.length < 4 || (!end && (!/\s|\p{Script=Han}/u.test(text) || /[:：]$/.test(text)))) return;
  if (text.length <= 160) return text;
  const prefix = text.slice(0, 159).replace(/[\uD800-\uDBFF]$/, '');
  return prefix.replace(/\s\S{0,20}$/, '').trimEnd() + '…';
}

function markdownLead(row) {
  const {ranges, references} = row.markdown;
  for (const {start, end, heading, grouped} of ranges.slice(0, 12)) {
    if (heading || grouped) continue;
    const block = row.body.slice(start, Math.min(end, start + 768));
    if (/^(?:\s{4}|\t)|^\s*(?:\x60{3}|~{3}|>|<|!\[|---|:::)/.test(block)) continue;
    const clean = require('./manualMarkdown').cellLabel(block, {references});
    const summary = sentence(clean, row);
    if (summary) return summary;
  }
}

function rstText(text) {
  const {rstLabel} = require('./manualTables');
  return rstLabel(text.replace(/:rfc:\x60(\d+)\x60/gi, 'RFC $1')
    .replace(/(?::[\w:.-]+:)?\x60([^<>\x60]+?)\s*<[^<>\x60]+>\x60_{0,2}/g, '$1')
    .replace(/\\?\s*\[#?[\w.-]+\]_/g, '').replace(/\x60([^\x60]+)\x60_{1,2}/g, '$1'))
    .replace(/(^|\s)\*{1,2}([^*]+)\*{1,2}/g, '$1$2');
}

function rstLead(row) {
  const opening = row.body.slice(0, 2048).replace(/^[^\n]+\n([=~^*#"+_-])\1{2,}[ \t]*\n+/, '');
  for (const block of opening.split(/\n[ \t]*\n/)) {
    // Skip directives, indented examples, tables and lists.
    if (/^(?:\s|\.\.|[|+*=-]{2}|[-+*] |\d+\. |\||:\w+: )/.test(block) ||
        /\n([=~^*#"+_-])\1{2,}/.test(block)) continue;
    const summary = sentence(rstText(block), row);
    if (summary) return summary;
  }
}

function documentLead(index, source, position, searching) {
  const row = index.rows[source.start + position];
  const lead = row.markdown ? markdownLead(row) : rstLead(row);
  if (lead || searching || position + 1 >= source.count) return lead;
  // Many peripheral pages introduce the device under an Overview heading.
  const next = index.rows[source.start + position + 1];
  if (/^(?:overview|introduction|basics|概述|简介|基础)$/i.test(next.title)) {
    return next.markdown ? markdownLead(next) : rstLead(next);
  }
}

function addSymbol(symbols, name, index) {
  if (symbols.length < 3 && name.length <= 100 && !symbols.some(symbol => symbol.name === name)) {
    symbols.push({name, index});
  }
}

function representativeSymbols(index, source) {
  // Prefer setup calls, then ordinary operations, then macros and types.
  // Preserve declaration order within each category.
  const setup = [], operations = [], others = [];
  for (let offset = 0; offset < source.count; offset++) {
    const {title, body, signatureLength} = index.rows[source.start + offset];
    const prototype = body.slice(0, signatureLength);
    const call = !/^#|^typedef\b/.test(prototype) && !title.startsWith('_') && prototype.includes('(');
    const bucket = !call ? others : /_(?:init|create|open|configure)$/.test(title) ? setup : operations;
    addSymbol(bucket, title, offset);
    if (setup.length === 3) break;
  }
  return [...setup, ...operations, ...others].slice(0, 3);
}

function preview(index, source, position, hit) {
  if (source.kind === 'api') {
    const symbols = hit ? hit.symbols : representativeSymbols(index, source);
    return symbols?.length ? {symbols} : {};
  }
  const summary = documentLead(index, source, position, !!hit);
  return summary ? {summary} : {};
}

// A title alone makes the first click appear to open an empty page.
// Keep the title in the outline and land on the first section with content.
function readingStart(index, source, first) {
  if (source.kind!=='doc') return first;
  for (let at=first; at<source.count; at++) {
    const row=index.rows[source.start+at];
    if (row.markdown ? row.markdown.ranges.some(range=>!range.heading)
      : row.body.replace(/^[^\n]+\n([=~^*#"+_-])\1{2,}\s*/, '').trim()) return at;
  }
  return first;
}

function chapterTitle(index, file, position) {
  const {title} = index.chapter(file, position);
  return file.endsWith('.rst') && !index.sources.get(file).edition ? rstText(title) || title : title;
}

// Reuse one ranking for file counts, chapter destinations and API links.
// Only the visible page of previews crosses the worker boundary.
function destinations(index, term, catalog) {
  const ranking = index.rank(term);
  let result = catalog.hits.get(ranking);
  if (!result) {
    const matches = new Map(), totals = {};
    for (const id of ranking.all) {
      const {file, kind, title} = index.rows[id];
      let hit = matches.get(file);
      if (!hit) {
        const topic = catalog.topics.get(file);
        totals[topic] = (totals[topic] || 0) + 1;
        hit = {index: id - index.sources.get(file).start};
        matches.set(file, hit);
      }
      if (kind === 'api' && (hit.symbols?.length ?? 0) < 3) {
        addSymbol(hit.symbols ??= [], title, id - index.sources.get(file).start);
      }
    }
    result = {matches, totals, sections: new Map(), previews: new Map()};
    catalog.hits.set(ranking, result);
  }
  return result;
}

function catalogPage(index, topic, term, page, subtopic = '') {
  const catalog = index.catalog ??= buildCatalog(index);
  const active = topic || catalog.groups[0]?.id;
  const {matches, totals, sections, previews} = term ? destinations(index, term, catalog) : catalog;
  function sectionFor(id) {
    if (!sections.has(id)) {
      const books = catalog.buckets.get(id);
      if (!books) return;
      sections.set(id, section(books, matches));
    }
    return sections.get(id);
  }
  const current = sectionFor(active) || section([]);
  const [kind, subject] = (active || '').split('.');
  const paired = (kind === 'doc' ? 'api.' : 'doc.') + subject;
  const pairedFilter = subtopic && subject && sectionFor(paired)?.byFacet.get(subtopic)?.length;
  const files = subtopic ? current.byFacet.get(subtopic) || [] : current.files;
  const start = Math.min(Math.max(0, Math.trunc(page) || 0), Math.max(0, Math.ceil(files.length / 20) - 1)) * 20;
  const entries = files.slice(start, start + 20).map(file => {
    const source = index.sources.get(file);
    const {kind, count, firstHeading = 0} = source;
    const title = kind === 'api' ? file.split('/').at(-1) : chapterTitle(index, file, firstHeading);
    const target = matches?.get(file);
    const position = target?.index ?? readingStart(index, source, firstHeading);
    const hit = matches && chapterTitle(index, file, position);
    if (!previews.has(file)) previews.set(file, preview(index, source, target?.index ?? firstHeading, target));
    return {file, kind, title, count, index: position, ...(hit && hit !== title && {hit}), ...previews.get(file)};
  });
  return {
    catalog: {groups: catalog.groups, active, entries, facets: current.facets, subtopic,
      ...(active === 'guide' && !term && {directory: catalog.directory}),
      ...(pairedFilter && {pairedFilter: subtopic}), ...(totals && {matches: totals})},
    items: [], start,
    counts: {catalog: files.length}, files: index.files, partial: index.partial
  };
}

module.exports = {catalogPage};
