'use strict';

const path = require('node:path');
const {randomUUID} = require('node:crypto');
const yaml = require('js-yaml');

const marker = '# Zephyr View: selected build';
const generated = /(\r?\n---\r?\n)?^# Zephyr View: selected build\r?\n(CompileFlags:\r?\n)  CompilationDatabase: "(?:[^"\\\r\n]|\\.)*"(?:\r?\n|$)/m;

function fragments(text) {
  try {
    return yaml.loadAll(text, {schema:yaml.FAILSAFE_SCHEMA});
  } catch {
    return undefined;
  }
}

function remove_binding(text, match) {
  const [block, separator = '', flags] = match;
  const head = text.slice(0, match.index), tail = text.slice(match.index + block.length);
  if (!tail) return head;
  // Appended options can share both our YAML document and our CompileFlags mapping.
  // Parse only to decide which headers they need. Never reserialize the user's text.
  const doc = fragments(text.slice(match.index + separator.length))?.[0];
  if (!doc?.CompileFlags) return;
  if (Object.keys(doc.CompileFlags).length > 1) return head + separator + flags + tail;
  if (Object.keys(doc).length > 1) return head + separator + tail;
  // A following document or comment still needs a fresh line after the original file.
  const newline = separator && !head.endsWith('\n') ? separator.split('---')[0] : '';
  return head + newline + tail;
}

const normalized = text => text.replaceAll('\r\n', '\n').replace(/\n$/, '');

/** Only the generated lines are ours, even when an editor normalizes line endings. */
function clangd_edit(input, previous, directory) {
  let base = input ?? '';
  const match = generated.exec(base);
  // Opening the same folder in another .code-workspace starts a new workspaceState.
  if (!previous && match) previous = {fragment:match[0], created:match[0] === base};
  if (previous && base.includes(marker)) {
    if (!match || normalized(match[0]) !== normalized(previous.fragment) ||
        base.indexOf(marker) !== base.lastIndexOf(marker)) {
      return {text:input, record:previous};
    }
    base = remove_binding(base, match);
  }
  const docs = base === undefined ? undefined : fragments(base);
  if (!docs) return previous ? {text:input, record:previous} : {text:input};
  const hasDatabase = docs.some(doc => doc?.CompileFlags && Object.hasOwn(doc.CompileFlags, 'CompilationDatabase'));
  const created = input === undefined || (previous?.created && !base);
  if (!directory || base.includes(marker) || hasDatabase) {
    return {text:created && !base ? undefined : base};
  }
  const nl = input?.includes('\r\n') ? '\r\n' : '\n';
  const prefix = base ? nl + '---' + nl : '';
  const fragment = prefix + [marker, 'CompileFlags:', '  CompilationDatabase: ' + JSON.stringify(directory), ''].join(nl);
  return {text:base + fragment, record:{fragment, created:Boolean(created)}};
}

/** Keep unrelated YAML byte-for-byte. A missing file is created exclusively. */
async function sync_clangd(api, folder, previous, image, suppressFallback = false) {
  const fs = api.workspace.fs, file = api.Uri.joinPath(folder, '.clangd');
  let input, stat;
  try {
    stat = await fs.stat(file);
    if (stat.type !== api.FileType.File) return;
    const bytes = Buffer.from(await fs.readFile(file));
    input = bytes.toString('utf8');
    if (!Buffer.from(input).equals(bytes)) return;
  } catch (error) {
    if (!['FileNotFound','ENOENT'].includes(error.code)) throw error;
  }
  const directory = suppressFallback ? 'None' : image && (path.relative(folder.fsPath, image) || '.').split(path.sep).join('/');
  const {text, record} = clangd_edit(input, previous, directory);
  if (text === input) return record;
  const temp = api.Uri.joinPath(folder, '.clangd.' + randomUUID() + '.tmp');
  let staged = false;
  try {
    if (text !== undefined) {
      if (stat) { await fs.copy(file, temp, {overwrite:false}); staged = true; }
      await fs.writeFile(temp, Buffer.from(text));
      staged = true;
    }
    if (stat) {
      const current = await fs.stat(file);
      if (current.type !== stat.type || current.mtime !== stat.mtime || current.size !== stat.size ||
          !Buffer.from(await fs.readFile(file)).equals(Buffer.from(input))) return previous;
    }
    if (text === undefined) await fs.delete(file);
    else { await fs.rename(temp, file, {overwrite:Boolean(stat)}); staged = false; }
  } finally {
    if (staged) await fs.delete(temp);
  }
  return record;
}

module.exports = {clangd_edit, sync_clangd};
