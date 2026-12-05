'use strict';

const path = require('node:path');
const {randomUUID} = require('node:crypto');
const yaml = require('js-yaml');

const marker = '# Zephyr View: selected build';
const generated = /(?:\r?\n---\r?\n)?^# Zephyr View: selected build\r?\nCompileFlags:\r?\n  CompilationDatabase: "(?:[^"\\\r\n]|\\.)*"\r?\n/m;

function has_database(text) {
  try {
    return yaml.loadAll(text, {schema:yaml.FAILSAFE_SCHEMA}).some(fragment =>
      fragment?.CompileFlags && Object.hasOwn(fragment.CompileFlags, 'CompilationDatabase'));
  } catch {
    return true;
  }
}

/** Remove only the exact fragment previously installed by this workspace. */
function clangd_edit(input, previous, directory) {
  let base = input ?? '';
  if (!previous) {
    // Opening the same folder in another .code-workspace starts a new workspaceState.
    const match = generated.exec(base);
    if (match) previous = {fragment:match[0], created:match[0] === base};
  }
  if (previous) {
    const start = base.indexOf(previous.fragment);
    if (start >= 0 && base.indexOf(previous.fragment, start + 1) < 0) {
      const tail = base.slice(start + previous.fragment.length);
      base = base.slice(0, start) + tail;
    } else if (input !== undefined && base.includes(marker)) {
      return {text:input, record:previous};
    }
  }
  const created = input === undefined || (previous?.created && !base);
  if (!directory || base.includes(marker) || has_database(base)) {
    return {text:created && !base ? undefined : base};
  }
  const nl = base.includes('\r\n') ? '\r\n' : '\n';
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
