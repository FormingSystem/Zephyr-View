'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {localFile} = require('./checkout');
const {sdkVersion} = require('./componentCatalog');

function qemu_directories(root, platform = process.platform, machine = os.machine()) {
  if (!root) return [];
  if (platform === 'win32') return [path.join(root, 'hosttools', 'qemu')];
  if (platform === 'darwin') return [path.join(root, 'hosttools', 'usr', 'bin')];
  if (platform !== 'linux') return [];
  // Linux SDK 1.x moved the native Poky sysroot under hosttools.
  const bin = path.join('sysroots', machine + '-pokysdk-linux', 'usr', 'bin');
  return [path.join(root, 'hosttools', bin), path.join(root, bin)];
}

function directories(root, name, platform, machine) {
  const host = path.join(root, 'hosttools');
  const common = [path.join(host, name, 'bin'), path.join(host, 'bin')];
  const native = qemu_directories(root, platform, machine);
  if (name.startsWith('qemu-')) return [...native, ...common];
  return platform === 'win32' ? common : [...common, ...native];
}

async function findSdkTool(root, name, platform, machine) {
  const binary = name === 'python' && platform !== 'win32' ? 'python3' : name;
  const filename = binary + (platform === 'win32' ? '.exe' : '');
  for (const dir of directories(root, name, platform, machine)) {
    const file = path.join(dir, filename);
    if (!await localFile(root, path.relative(root, file))) continue;
    try {
      await fs.access(file, fs.constants.X_OK);
      return file;
    } catch { /* An incomplete installation can contain non-executable files. */ }
  }
}

async function sdkInventory(root, names, {platform = process.platform, arch = process.arch} = {}) {
  const result = {sdkRoot:undefined, sdkTools:{}};
  if (typeof root !== 'string' || !path.isAbsolute(root)) return result;
  root = path.normalize(root);
  if (!await localFile(root, 'sdk_version') || !await localFile(root, 'cmake/Zephyr-sdkConfig.cmake')) return result;
  const version = await fs.readFile(path.join(root, 'sdk_version'), 'utf8').catch(() => '');
  if (!sdkVersion(version.trim())) return result;
  result.sdkRoot = root;
  const machine = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch;
  const programs = [...new Set(names)].filter(name => typeof name === 'string' && /^[\w][\w.+-]*$/.test(name));
  const entries = await Promise.all(programs.map(async name =>
    [name, await findSdkTool(root, name, platform, machine)]));
  result.sdkTools = Object.fromEntries(entries.filter(([,file]) => file));
  return result;
}

async function sdkHostTools(root, names, options) {
  return (await sdkInventory(root, names, options)).sdkTools;
}

module.exports = {sdkHostTools, sdkInventory, qemu_directories};
