'use strict';

// Keep the same subject order in the document and header lists. The path
// (not words from the article) decides where a book lives in the catalog.
const subjects = [
  ['intro', /^(?:introduction|(?:develop\/)?getting[ _-]started|入门|简介|快速开始)/],
  ['kernel', /^(?:kernel(?!\/drivers)|synchronization|threads|sys_clock|timing|内核|线程|同步)/],
  ['build', /^(?:build|kconfig|cmake|west|devicetree|dt-bindings|toolchain|linker|develop\/(?:west|toolchains|application|flash_debug)|构建|配置|设备树)/],
  ['drivers', /^(?:(?:kernel|hardware)\/drivers|hardware\/(?:peripherals|pinctrl)|drivers?|device(?!tree)|sensor|sensing|gpio|can[./]|pinctrl|input|display|video|驱动|设备(?!树))/],
  ['hardware', /^(?:hardware|boards?|soc|arch|platform|cpu|硬件|移植|开发板)/],
  ['wireless', /^(?:bluetooth|connectivity\/bluetooth|蓝牙)/],
  ['network', /^(?:net|connectivity|wifi|usb|modem|modbus|lorawan|canbus|网络|通信|连接)/],
  ['storage', /^(?:storage|file_system|fs[./]|disk|settings|flash|存储|文件系统)/],
  ['security', /^(?:security|safety|crypto|authentication|psa|tfm|jwt|可信|安全|加密)/],
  ['debug', /^(?:develop\/(?:test|debug|optim)|test|debug|logging|tracing|profiling|instrumentation|ztest|调试|测试|日志)/],
  ['examples', /^(?:samples?|examples?|demos?|示例|例程)/],
  ['services', /^(?:libraries|lib[./]|sys[./]|posix|os|pm[./]|mem_mgmt|ipc|zbus|shell|系统服务|服务|库)/],
  ['project', /^(?:develop|project|releases?|contribut|migration|项目|贡献|发布|开发)/],
  ['other']
];

function subject(file) {
  const key = file.toLowerCase().replace(/^(?:doc|include\/zephyr)\//, '')
    .replace(/^(?:zh(?:[-_]cn)?|en(?:[-_]us)?)\//, '');
  if (/^index\./.test(key)) return 'intro';
  const relative = key.replace(/^(?:reference|services|subsystems)\//, '');
  const id = subjects.find(([, pattern]) => pattern?.test(relative))?.[0];
  return id || (/^(?:services|subsystems)\//.test(key) ? 'services' : 'other');
}

function buildCatalog(index) {
  const buckets = new Map([['guide', []]]);
  for (const kind of ['doc', 'api']) {
    for (const [id] of subjects) buckets.set(kind + '.' + id, []);
  }
  for (const [file, source] of index.sources) {
    if (!source.count) continue;
    const key = source.kind === 'guide' ? 'guide' : source.kind + '.' + subject(file);
    buckets.get(key).push(file);
  }
  const groups = [];
  for (const [id, files] of buckets) {
    if (!files.length) continue;
    groups.push({id, count: files.length});
    if (id.startsWith('doc.')) files.sort((a, b) => Number(isIndex(b)) - Number(isIndex(a)));
  }
  return {buckets, groups, hits: new WeakMap()};
}

function isIndex(file) {
  return /\/(?:index|readme)(?:\.[\w-]+)?\.(md|rst)$/i.test(file);
}

// Cache a single jump destination per matching file with its existing
// ranking. Page changes only copy the next twenty titles to the webview.
function destinations(index, term, catalog) {
  const ranking = index.rank(term);
  let matches = catalog.hits.get(ranking);
  if (!matches) {
    matches = new Map();
    for (const id of ranking.all) {
      const {file} = index.rows[id];
      if (!matches.has(file)) matches.set(file, id - index.sources.get(file).start);
    }
    catalog.hits.set(ranking, matches);
  }
  return matches;
}

function catalogPage(index, topic, term, page) {
  const catalog = index.catalog ??= buildCatalog(index);
  const active = topic || catalog.groups[0]?.id;
  const matches = term && destinations(index, term, catalog);
  const books = catalog.buckets.get(active) || [];
  const files = matches ? books.filter(file => matches.has(file)) : books;
  const start = Math.min(Math.max(0, Math.trunc(page) || 0), Math.max(0, Math.ceil(files.length / 20) - 1)) * 20;
  const entries = files.slice(start, start + 20).map(file => {
    const {kind, count, firstHeading = 0} = index.sources.get(file);
    const title = kind === 'api' ? file.split('/').at(-1) : index.chapter(file, firstHeading).title;
    const position = matches ? matches.get(file) : firstHeading;
    const hit = matches && index.chapter(file, position).title;
    return {file, kind, title, count, index: position, ...(hit && hit !== title && {hit})};
  });
  return {
    catalog: {groups: catalog.groups, active, entries}, items: [], start,
    counts: {catalog: files.length}, files: index.files, partial: index.partial
  };
}

module.exports = {catalogPage};
