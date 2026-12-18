'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const run = promisify(execFile);

function pathKey(env, platform = process.platform) {
  if (platform !== 'win32') return 'PATH';
  return Object.keys(env).find(key => key.toUpperCase() === 'PATH') || 'Path';
}

function pathEntries(env, platform, arch, detected) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const entries = (env[pathKey(env, platform)] || '').split(paths.delimiter)
    .map(dir => windows ? dir.replace(/^"|"$/g, '') : dir).filter(Boolean)
    .map(directory => ({directory, origin:'path'}));
  if (platform === 'darwin') {
    const prefix = paths.isAbsolute(env.HOMEBREW_PREFIX || '') ? env.HOMEBREW_PREFIX :
      (arch === 'arm64' ? '/opt/homebrew' : '/usr/local');
    const brew = paths.join(prefix, 'bin');
    // Finder can start the host with just Apple's system PATH; prefer the installed toolchain there.
    if (!entries.some(entry => entry.directory === brew) && (!detected || detected.includes(brew))) {
      const system = entries.findIndex(({directory}) => ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].includes(directory));
      entries.splice(system < 0 ? entries.length : system, 0, {directory:brew, origin:'platform'});
    }
  }
  return entries;
}

function hostBinDirectories(env = process.env, platform = process.platform, arch = process.arch) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const directories = pathEntries(env, platform, arch).map(entry => entry.directory);
  return [...new Set(directories.filter(dir => paths.isAbsolute(dir)))];
}

function taskSearchPath(env, preferred, detected, platform = process.platform, arch = process.arch) {
  const delimiter = platform === 'win32' ? ';' : ':';
  const inherited = pathEntries(env, platform, arch, detected).map(entry => entry.directory);
  return [...new Set([...preferred, ...inherited, ...detected])].join(delimiter);
}

// The editor may have started before the installer updated PATH. Check only
// known executable directories and only after the configured search path.
function platformBinDirectories(name, env = process.env, platform = process.platform) {
  if (platform === 'darwin' && name === 'cmake') return ['/Applications/CMake.app/Contents/bin'];
  if (platform !== 'win32') return [];
  const directories = new Set();
  function add(root, ...parts) {
    if (root && path.win32.isAbsolute(root)) directories.add(path.win32.join(root, ...parts));
  }
  const local = env.LOCALAPPDATA;
  if (name === 'winget') add(local, 'Microsoft', 'WindowsApps');
  if (['cmake','git','python','west','ninja','dtc','gperf','wget','7z'].includes(name)) {
    add(local, 'Microsoft', 'WinGet', 'Links');
  }
  if (name === 'git') add(local, 'Programs', 'Git', 'cmd');
  if (name === 'python' || name === 'west') {
    add(local, 'Python', 'bin');
    add(local, 'Programs', 'Python', 'Python312', name === 'west' ? 'Scripts' : '');
  }
  for (const root of [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']]) {
    if (name === 'git') add(root, 'Git', 'cmd');
    if (name === 'cmake') add(root, 'CMake', 'bin');
    if (name === '7z') add(root, '7-Zip');
    if (name === 'python' || name === 'west') add(root, 'Python312', name === 'west' ? 'Scripts' : '');
  }
  return [...directories];
}

async function usableProgram(file, name, env = process.env, platform = process.platform) {
  try {
    await fs.access(file, fs.constants.X_OK);
    // App Installer exposes winget.exe as an execution alias. stat can fail
    // with EACCES even when the alias works. Only launch the host's own alias,
    // never a candidate supplied by a workspace directory or an alternate env.
    if (platform === 'win32' && /^winget(?:\.exe)?$/i.test(name) && process.env.LOCALAPPDATA) {
      const alias = path.win32.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe');
      if (path.win32.isAbsolute(alias) && path.win32.isAbsolute(file) && !path.win32.relative(alias, file)) {
        const {stdout} = await run(alias, ['--version'], {windowsHide:true, timeout:3000, maxBuffer:8192});
        return /^v\d+\.\d+\.\d+(?:\.\d+)?(?:[-+][\w.-]+)?$/.test(stdout.trim());
      }
    }
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    // Windows also ships a Store redirect called python.exe. Real Store interpreters answer --version.
    if (platform === 'win32' && stat.size === 0 && /^python3?$/i.test(name) && env.LOCALAPPDATA &&
        path.win32.relative(path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps'), path.win32.dirname(file)) === '') {
      const {stdout, stderr} = await run(file, ['--version'], {windowsHide:true, timeout:3000});
      return /^Python 3\./.test((stdout + stderr).trim());
    }
    return true;
  } catch {
    return false;
  }
}

// Overlapping panel refreshes can hit the same tool on PATH. Only share the
// pending check, so a later refresh always sees a new install or removal.
const pendingChecks = new Map();

async function locateProgram(name, {
  override, venvDirectories = [], directories = [], systemPath = [], registered = [],
  env = process.env, platform = process.platform, arch = process.arch, includeHostPath = true
} = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const filename = platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? name + '.exe' : name;
  // LOCALAPPDATA determines how usableProgram handles Windows Store aliases.
  const scope = JSON.stringify([platform, name, platform === 'win32' ? env.LOCALAPPDATA : undefined]);
  const seen = new Set();
  function available(file) {
    // join already folds separators and dot segments. On Windows only fold
    // the drive letter, since directories can be case sensitive.
    const candidate = platform === 'win32' ? file.replace(/^[a-z]:/, drive => drive.toUpperCase()) : file;
    if (seen.has(candidate)) return false;
    seen.add(candidate);
    const key = scope + candidate;
    if (!pendingChecks.has(key))
      pendingChecks.set(key, usableProgram(file, name, env, platform).finally(() => pendingChecks.delete(key)));
    return pendingChecks.get(key);
  }
  if (override) {
    // An explicit selection is binding. Never silently run a different program.
    const valid = typeof override === 'string' && paths.isAbsolute(override) && await available(override);
    return {origin:'override', file:valid ? override : undefined};
  }
  const search = [];
  function add(entries, origin) {
    for (const directory of entries) search.push({directory, origin});
  }
  add(venvDirectories, 'venv');
  add(directories, 'directory');
  if (includeHostPath) {
    search.push(...pathEntries(env, platform, arch));
    add(systemPath, 'systemPath');
    add(registered, 'registered');
    add(platformBinDirectories(name, env, platform), 'platform');
  }
  for (const {directory, origin} of search) {
    if (!paths.isAbsolute(directory)) continue;
    const file = paths.join(directory, filename);
    if (await available(file)) return {file, origin};
  }
}

async function findProgram(name, options) {
  return (await locateProgram(name, options))?.file;
}

module.exports = {findProgram, locateProgram, hostBinDirectories, platformBinDirectories, pathKey, taskSearchPath, usableProgram};
