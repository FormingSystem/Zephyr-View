'use strict';

const fs = require('node:fs/promises');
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
async function sync_clangd(folder, previous, image) {
  const file = path.join(folder, '.clangd');
  let input, stat;
  try {
    stat = await fs.lstat(file);
    if (!stat.isFile()) return;
    const bytes = await fs.readFile(file);
    input = bytes.toString('utf8');
    if (!Buffer.from(input).equals(bytes)) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const directory = image && (path.relative(folder, image) || '.').split(path.sep).join('/');
  const {text, record} = clangd_edit(input, previous, directory);
  if (text === input) return record;
  if (input === undefined) {
    await fs.writeFile(file, text, {flag:'wx'});
  } else {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      if (text !== undefined) await fs.writeFile(temp, text, {flag:'wx', mode:stat.mode});
      const current = await fs.lstat(file);
      if (current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs || current.size !== stat.size) return previous;
      if (text === undefined) await fs.unlink(file);
      else await fs.rename(temp, file);
    } finally { await fs.rm(temp, {force:true}); }
  }
  return record;
}

module.exports = {clangd_edit, sync_clangd};
