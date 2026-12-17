'use strict';

const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');
const path = require('node:path');
const {promisify} = require('node:util');
const {localizedFields} = require('./manualApiFields');
const gunzip = promisify(require('node:zlib').gunzip);

const han = /\p{Script=Han}/u;
const memoryIndex = 'doc/kernel/memory_management/index';
let translations;

async function unpack(name) {
  const file = await fs.readFile(path.join(__dirname, 'manual', name + '.json.gz'));
  return JSON.parse(await gunzip(file));
}

// Only the manual worker needs these resources. Keep a single immutable copy
// while the worker rescans files. No SDK paths or network access are required.
async function chineseResources() {
  const [docs, apis, fields, tricore] = await Promise.all([
    unpack('zh-cn'), unpack('api-zh-cn'),
    unpack('api-fields-zh-cn').catch(() => undefined),
    fs.readFile(path.join(__dirname, 'manual', 'tricore.md'), 'utf8')
  ]);
  docs.pages['doc/hardware/arch/tricore'] = readingText(tricore).replace(/<!--[\s\S]*?-->\s*/, '');
  docs.titles['doc/hardware/arch/tricore'] = 'TriCore AURIX Developer Guide';
  return [docs, apis, fields];
}

async function loadEditions(chinese = false) {
  const guide = fs.readFile(path.join(__dirname, 'guides', 'topics',
    chinese ? 'kernel-memory.md' : 'kernel-memory.en.md'), 'utf8');
  const data = chinese ? (translations ??= chineseResources()) : [];
  const [memory, [docs, apis, fields]] = await Promise.all([guide, data]);
  const localGuide = readingText(memory).replace(
    /\]\(https:\/\/docs\.zephyrproject\.org\/latest\/kernel\/memory_management\/(\w+)\.html\)/g, ']($1.rst)');
  return new ManualEditions(chinese, localGuide, docs, apis, fields);
}

// Repository editions include language switchers for standalone reading.
// Leave empty lines in their place so source links keep their line numbers.
function readingText(text) {
  return text.replace(/^(?:\*\*简体中文\*\* \| \[English\]\([^)]+\)|\[简体中文\]\([^)]+\) \| \*\*English\*\*)$/gm, '');
}

function documentKey(file) {
  return file.replace(/\/(?:en|zh(?:-cn)?)\//i, '/').replace(/(?:\.(?:en|zh(?:-cn)?))?\.(?:rst|md)$/i, '');
}

function language(file, text) {
  const tag = /\.(en|zh(?:-cn)?)\.(?:rst|md)$/i.exec(file) || /\/(en|zh(?:-cn)?)\//i.exec(file);
  if (tag) return tag[1].toLowerCase() !== 'en';
  // Look at prose, not a Chinese project path, code comments or link URLs.
  const sample = text.slice(0, 24000);
  if (!han.test(sample)) return false;
  const prose = sample.replace(/<!--[\s\S]*?-->|\]\([^)]+\)/g, '');
  let fence;
  let literalIndent;
  for (const line of prose.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    if (fence) {
      if (trimmed.startsWith(fence) && !trimmed.slice(fence.length).trim()) fence = undefined;
      continue;
    }
    fence = /^(?:\x60{3,}|~{3,})/.exec(trimmed)?.[0];
    if (fence) continue;
    const indent = line.length - trimmed.length;
    if (literalIndent !== undefined && indent > literalIndent) continue;
    literalIndent = undefined;
    if (file.endsWith('.rst')) {
      if (/^\.\.\s+(?:code(?:-block)?|sourcecode|literalinclude|parsed-literal)::/.test(trimmed)) {
        literalIndent = indent;
        continue;
      }
      if (/::\s*$/.test(trimmed) && !trimmed.startsWith('.. ')) literalIndent = indent;
      if (/^\.\. _[^:]+:/.test(trimmed)) continue;
    }
    if (han.test(trimmed.replace(/\x60+[^\x60]+\x60+/g, ''))) return true;
  }
  return false;
}

function matchesReference(text, fingerprint) {
  if (!fingerprint) return false;
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return createHash('sha256').update(source).digest('hex') === fingerprint;
}

// A vendor fork may use the same filename for a different manual.
function sameChapter(text, title) {
  if (!title) return false;
  const heading = text.match(/^([^\r\n]+)\r?\n[=#+*\-^~]{3,}\s*$/m)?.[1];
  if (!heading) return text.startsWith('.. cmake-module::') && text.includes('/' + title + '.cmake');
  const normalize = value => value.replace(/:rfc:/g, 'RFC ').replace(/[\x60*]/g, '')
    .replace(/’/g, "'").trim().toLowerCase();
  return normalize(heading) === normalize(title);
}

class ManualEditions {
  constructor(chinese, memory, docs, apis, fields) {
    this.chinese = chinese;
    this.memory = memory;
    this.docs = docs;
    this.apis = apis;
    this.fields = fields;
  }

  document(file, text) {
    const key = documentKey(file);
    const originalChinese = language(file, text);
    // Keep project-authored translations and technical identifiers intact.
    if (key === memoryIndex && !originalChinese && sameChapter(text, 'Memory Management')) {
      return {text: this.memory, edition: 'guide',
        referenceOnly: this.chinese && !matchesReference(text, this.docs.fingerprints?.[key])};
    }
    if (originalChinese === this.chinese) return;
    if (this.docs?.pages[key] && file.endsWith('.rst') && sameChapter(text, this.docs.titles[key])) {
      const version = key === 'doc/hardware/arch/tricore' ? undefined : this.docs.version;
      // A matching title alone does not establish that a vendor checkout
      // agrees with the reference text. Flag all sections, even deep links.
      return {text: this.docs.pages[key], edition: 'translation', version,
        referenceOnly: !matchesReference(text, this.docs.fingerprints?.[key])};
    }
    const heading = this.chinese ? '暂无中文译文' : 'English edition unavailable';
    const note = this.chinese
      ? '本地手册尚未收录这一页的中文正文。可用“打开原文”查阅工程中的文件。'
      : 'The local manual has no English text for this page. Use “Open file” to read the project source.';
    return {text: '# ' + heading + ' · ' + path.posix.basename(file) + '\n\n' + note, edition: 'missing'};
  }

  api(name, comment, tags, signature) {
    if (!comment || han.test(comment) === this.chinese) return;
    const details = localizedFields(name, signature, comment, tags, this.fields, this.chinese);
    const translation = details.brief || (this.apis && Object.hasOwn(this.apis, name) && this.apis[name]);
    const lines = [translation || (this.chinese
      ? '暂无中文摘要。可用“打开原文”查阅头文件。'
      : 'English description unavailable. Use “Open file” to read the header.')];
    // Retain structured references and the original header coordinates.
    // Never reuse foreign prose in error cards or backlink snippets.
    lines.push(...details.lines);
    if (tags?.links) for (const link of tags.links.values()) {
      link.snippet = link.name;
      lines.push('@see ' + link.name);
    }
    if (tags?.dependencies) lines.push('@kconfig_dep{' + tags.dependencies.map(dep => dep.name).join(', ') + '}');
    return {text: lines.join('\n'), edition: translation ? 'api' : 'missing', version: translation ? this.docs.version : undefined};
  }

  groupTitle(title, id) {
    return han.test(title) === this.chinese ? title : id;
  }
}

module.exports = {loadEditions, readingText};
