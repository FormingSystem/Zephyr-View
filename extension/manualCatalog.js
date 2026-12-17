'use strict';

// Keep the same subject order in the document and header lists. The path
// (not words from the article) decides where a book lives in the catalog.
const subjects = [
  ['intro', /^(?:introduction|(?:develop\/)?getting[ _-]started|入门|简介|快速开始)/],
  ['kernel', /^(?:kernel(?!\/drivers)|synchronization|threads|sys_clock|timing|app_memory|spinlock|irq|shared_irq|sw_isr|syscall|multi_heap|fatal|sleep|init[.]|内核|线程|同步)/],
  ['build', /^(?:build|kconfig|cmake|west|devicetree|dt-bindings|toolchain|linker|sysbuild|dts[./]|develop\/(?:west|toolchains|application|flash_debug)|构建|配置|设备树)/],
  ['drivers', /^(?:(?:kernel|hardware)\/drivers|hardware\/(?:peripherals|pinctrl)|drivers?|device[./]|sensor|sensing|gpio|can[./]|pinctrl|input|display|video|audio|gnss|驱动|设备(?!树))/],
  ['hardware', /^(?:hardware|boards?|soc|arch|platform|cpu[./]|acpi|xen|cache[.]|硬件|移植|开发板)/],
  ['wireless', /^(?:bluetooth|connectivity\/bluetooth|蓝牙)/],
  ['network', /^(?:net|connectivity|wifi|usb|modem|modbus|lorawan|canbus|网络|通信|连接)/],
  ['storage', /^(?:storage|file_system|fs[./]|disk|settings|flash|zvfs|nvmem|kvss|retention|sd[./]|存储|文件系统)/],
  ['security', /^(?:security|safety|crypto|authentication|psa|tfm|jwt|data\/jwt|可信|安全|加密)/],
  ['debug', /^(?:develop\/(?:test|debug|optim|twister|sca)|test|debug|logging|tracing|profiling|instrumentation|ztest|dap\/|调试|测试|日志)/],
  ['examples', /^(?:samples?|examples?|demos?|示例|例程)/],
  ['services', /^(?:libraries|lib[./]|sys[./]|posix|os|pm[./]|mem_mgmt|ipc|zbus|shell|mgmt|rtio|llext|smf|task_wdt|cpu_freq|cpu_load|console|math|data\/|dsp|dfu|pmci|portability|random|stats|系统服务|服务|库)/],
  ['project', /^(?:develop|project|releases?|contribut|migration|项目|贡献|发布|开发)/],
  ['other']
];

// Match the subsystem at the start of its own path. A vendor header named
// "clock.h" inside drivers/sensor still belongs to the sensor family.
const peripherals = [
  ['gpio', /^(?:gpio|tgpio|timeaware_gpio|pinctrl|引脚)/],
  ['serial', /^(?:serial|uart|console|串口)/],
  ['bus', /^(?:i[23]c|m?spi|espi|qspi|xspi|smbus|pcie|w1|总线)/],
  ['sensor', /^(?:sensor|sensing|emul_sensor|gnss|biometrics|传感器)/],
  ['timer', /^(?:clock|counter|rtc|pwm|timer|timing|ptp_clock|时钟|定时器)/],
  ['display', /^(?:auxdisplay|display|video|mipi|led|lvgl|显示|视频)/],
  ['audio', /^(?:audio|i2s|dai|音频)/],
  ['power', /^(?:power|charger|regulator|battery|fuel_gauge|pm_cpu|电源)/],
  ['storage', /^(?:storage|disk|loopback_disk|eeprom|flash|nvmem|sdhc|存储)/],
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
    ['flashing', /^(?:flash|signing|烧录|签名)/]
  ],
  kernel: [
    ['threads', /^(?:thread|scheduling|smp|线程|调度)/],
    ['sync', /^(?:synchronization|spinlock|locks?|同步)/],
    ['memory', /^(?:app_memory|memory|mm[./]|multi_heap|内存)/],
    ['timer', /^(?:timing|timeutil|sys_clock|sleep|时钟|定时器)/],
    ['ipc', /^(?:data_passing|ipc|消息)/]
  ],
  drivers: peripherals,
  hardware: [
    ['boards', /^(?:(?:porting\/)?(?:board|shield)|开发板)/],
    ['arch', /^(?:arch|cpu[./]|体系结构)/],
    ['porting', /^(?:porting|soc|移植)/]
  ],
  wireless: [
    ['mesh', /^mesh/],
    ['audio', /^(?:audio|音频)/],
    ['gatt', /^gatt/]
  ],
  network: [
    ['usb', /^usb/],
    ['fieldbus', /^(?:canbus|modbus|socketcan)/],
    ['wifi', /^wifi/],
    ['ethernet', /^(?:ethernet|eth_bridge|dsa|lldp|mdio|mii|phy|vlan|tsn|8021q)/],
    ['sockets', /^(?:socket|socks5|套接字)/],
    ['ip', /^(?:ip[46v_./]|net_ip|icmp|igmp|mld|dhcp|m?dns|udp|tcp)/],
    ['protocols', /^(?:protocols|coap|http|mqtt|lwm2m|quic|websocket|t?ftp|sntp|g?ptp|ppp|ocpp|ssh|rtp|协议)/]
  ],
  services: [
    ['power', /^(?:pm[./]|power|cpu_freq|电源)/],
    ['ipc', /^(?:ipc|zbus|messaging|消息)/],
    ['memory', /^(?:mem_mgmt|memory_management|内存)/]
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
  const relative = key.replace(/^(?:reference|services|subsystems)\//, '');
  const fallback = /^(?:services|subsystems)\//.test(key) ? 'services' : 'other';
  const subject = /^index\./.test(key) ? 'intro' : subjects.find(([, pattern]) => pattern?.test(relative))?.[0] || fallback;
  const binding = relative.startsWith('dt-bindings/');
  const stem = relative.replace(/^(?:build|develop|dt-bindings|kernel(?:\/services)?|hardware(?:\/peripherals)?|drivers?|构建|内核|驱动)\//, '')
    .replace(/^connectivity\//, '')
    .replace(/^(?:networking|net|bluetooth|网络|蓝牙)\/(?:api\/)?/, '');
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
  for (const kind of ['doc', 'api']) {
    for (const [id] of subjects) buckets.set(kind + '.' + id, []);
  }
  for (const [file, source] of index.sources) {
    if (!source.count) continue;
    const book = source.kind === 'guide' ? {file, facet: 'general'} : classify(file);
    const id = book.subject ? source.kind + '.' + book.subject : 'guide';
    buckets.get(id).push(book);
    topics.set(file, id);
  }
  const groups = [];
  for (const [id, books] of buckets) {
    if (!books.length) continue;
    groups.push({id, count: books.length});
    if (id !== 'guide') {
      books.sort((a, b) => a.priority - b.priority || byName.compare(a.key, b.key));
    }
  }
  return {buckets, groups, topics, sections: new Map(), previews: new Map(), hits: new WeakMap()};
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

function chapterTitle(index, file, position) {
  const {title} = index.chapter(file, position);
  return file.endsWith('.rst') ? rstText(title) || title : title;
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
  const books = catalog.buckets.get(active) || [];
  let current = sections.get(active);
  if (!current) {
    current = section(books, matches);
    if (books.length) sections.set(active, current);
  }
  const files = subtopic ? current.byFacet.get(subtopic) || [] : current.files;
  const start = Math.min(Math.max(0, Math.trunc(page) || 0), Math.max(0, Math.ceil(files.length / 20) - 1)) * 20;
  const entries = files.slice(start, start + 20).map(file => {
    const source = index.sources.get(file);
    const {kind, count, firstHeading = 0} = source;
    const title = kind === 'api' ? file.split('/').at(-1) : chapterTitle(index, file, firstHeading);
    const target = matches?.get(file);
    const position = target?.index ?? firstHeading;
    const hit = matches && chapterTitle(index, file, position);
    if (!previews.has(file)) previews.set(file, preview(index, source, position, target));
    return {file, kind, title, count, index: position, ...(hit && hit !== title && {hit}), ...previews.get(file)};
  });
  return {
    catalog: {groups: catalog.groups, active, entries, facets: current.facets, subtopic, ...(totals && {matches: totals})},
    items: [], start,
    counts: {catalog: files.length}, files: index.files, partial: index.partial
  };
}

module.exports = {catalogPage};
