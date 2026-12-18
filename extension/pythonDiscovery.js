'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathEntries, platformBinDirectories} = require('./hostExecutables');

const numeric = new Intl.Collator('en', {numeric:true});
const versions = new Map();

async function pythonMinimum(checkout) {
  if (!checkout || !path.isAbsolute(checkout)) return '3';
  const file = path.join(checkout, 'cmake', 'modules', 'python.cmake');
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const code = text.replace(/#\[(=*)\[[\s\S]*?\]\1\]/g, '').replace(/#.*/g, '');
  const minimum = /^\s*set\s*\(\s*PYTHON_MINIMUM_REQUIRED\s+"?(3\.\d+(?:\.\d+)?)"?(?=\s|\))/im;
  const required = /^\s*find_package\s*\(\s*Python3\s+(3\.\d+(?:\.\d+)?)(?=\s|\))/im;
  return minimum.exec(code)?.[1] || required.exec(code)?.[1] || '3';
}

function compatible(version, minimum) {
  return Boolean(version && version.startsWith('3.') && numeric.compare(version, minimum) >= 0);
}

function probe(file) {
  const options = {windowsHide:true, timeout:2500, maxBuffer:4096, cwd:path.dirname(file)};
  return new Promise(resolve => {
    try {
      childProcess.execFile(file, ['--version'], options, (error,stdout,stderr) => {
        const output = (stdout || stderr || '').trim();
        resolve(error ? undefined : /^Python (\d+\.\d+\.\d+)$/.exec(output)?.[1]);
      });
    } catch { resolve(undefined); }
  });
}

async function versionOf(file, platform, fresh = false) {
  try {
    if (platform === 'win32' && !/\.exe$/i.test(file)) return;
    const stat = await fs.stat(file);
    if (!stat.isFile() || (platform === 'win32' && !stat.size && /[\\/]WindowsApps[\\/]/i.test(file))) return;
    await fs.access(file, fs.constants.X_OK);
    // Share pending checks and short-lived results. Replacements and removals
    // are visible immediately, even when the executable path did not change.
    const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
    const prior = versions.get(file);
    if (!fresh && prior?.stamp === stamp && prior.expires > Date.now()) return prior.value;
    if (versions.size >= 128) versions.delete(versions.keys().next().value);
    const value = probe(file);
    versions.set(file, {stamp, value, expires:Date.now() + 30000});
    return await value;
  } catch { return undefined; }
}

async function verifyPython(file, minimum = '3') {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return;
  const version = await versionOf(file, process.platform, true);
  if (compatible(version, minimum)) return version;
}

async function matchingNames(directory, pattern) {
  const names = await fs.readdir(directory).catch(() => []);
  return names.filter(name => pattern.test(name)).sort((a,b) => numeric.compare(b,a));
}

async function installs(env, platform, paths) {
  const locations = new Set(platformBinDirectories('python', env, platform));
  const roots = new Set();
  if (platform === 'win32') {
    if (env.LOCALAPPDATA) {
      roots.add(paths.join(env.LOCALAPPDATA, 'Programs', 'Python'));
      roots.add(paths.join(env.LOCALAPPDATA, 'Python'));
    }
    for (const root of [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']]) roots.add(root);
  } else {
    if (env.PYENV_ROOT || env.HOME) roots.add(paths.join(env.PYENV_ROOT || paths.join(env.HOME,'.pyenv'), 'versions'));
    if (platform === 'darwin') roots.add('/Library/Frameworks/Python.framework/Versions');
  }
  const pattern = platform === 'win32' ? /^python(?:core-)?3\.?\d+t?(?:-(?:32|64|arm64))?$/i : /^3\.\d+(?:\.\d+)?$/;
  const directories = await Promise.all([...roots].filter(root => root && paths.isAbsolute(root)).map(async root =>
    (await matchingNames(root, pattern)).map(name => paths.join(root, name, platform === 'win32' ? '' : 'bin'))));
  return [...locations, ...directories.flat()];
}

async function candidates({override, venvDirectories = [], directories = [], systemPath = [], registered = [],
  env = process.env, platform = process.platform, arch = process.arch}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const names = windows ? ['python.exe','python3.exe'] : ['python3','python'];
  const entries = new Map();
  function add(value, origin, file = false) {
    if (typeof value !== 'string' || !paths.isAbsolute(value)) return;
    const absolute = paths.normalize(value);
    const key = windows ? absolute.toLowerCase() : absolute;
    if (!entries.has(key)) entries.set(key, {absolute,origin,file});
  }
  add(override,'override',true);
  for (const dir of venvDirectories) add(dir,'venv');
  for (const dir of directories) add(dir,'directory');
  for (const {directory,origin} of pathEntries(env,platform,arch)) add(directory,origin);
  for (const dir of systemPath) add(dir,'systemPath');
  for (const file of registered) add(file,'registered',/\.exe$/i.test(file));
  for (const dir of await installs(env,platform,paths)) add(dir,'platform');
  const rows = await Promise.all([...entries.values()].map(async ({absolute,origin,file}) => {
    if (file) return [{file:absolute,origin}];
    const versioned = windows ? [] : await matchingNames(absolute, /^python3\.\d+$/);
    return [...names, ...versioned].map(name => ({file:paths.join(absolute,name),origin}));
  }));
  const unique = new Map();
  for (const item of rows.flat()) {
    const key = windows ? item.file.toLowerCase() : item.file;
    if (!unique.has(key)) unique.set(key,item);
  }
  return [...unique.values()];
}

async function discoverPython(options = {}) {
  const {platform = process.platform} = options;
  const found = await candidates(options);
  const available = [];
  // Bound subprocess fan-out even on hosts with many side-by-side versions.
  for (let i = 0; i < found.length; i += 4) {
    const batch = found.slice(i,i+4);
    const results = await Promise.all(batch.map(({file}) => versionOf(file,platform)));
    batch.forEach((candidate,index) => {
      if (results[index]) available.push({...candidate,version:results[index]});
    });
  }
  return available;
}

function selectPython(available, minimum = '3', override) {
  const choices = [];
  const seen = new Set();
  let selected, incompatible;
  for (const {file,origin,version} of available) {
    if (compatible(version,minimum)) {
      // python, python3 and python3.x typically name the same interpreter.
      const key = path.dirname(file) + '\0' + version;
      if (!seen.has(key)) choices.push({file,version});
      seen.add(key);
      if (!override || origin === 'override') selected ??= {file,origin,version};
    } else if (!override || origin === 'override') incompatible ??= version;
  }
  return {...(selected || {origin:override ? 'override' : undefined, version:incompatible}),choices};
}

async function locatePython(options = {}) {
  return selectPython(await discoverPython(options), options.minimum, options.override);
}

module.exports = {discoverPython, selectPython, locatePython, pythonMinimum, verifyPython};
