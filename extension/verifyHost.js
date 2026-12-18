'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const execute = require('node:util').promisify(require('node:child_process').execFile);
const {hostPlan} = require('./componentCatalog');
const {hostBinDirectories, platformBinDirectories, usableProgram} = require('./hostExecutables');
const {verifyPython, locatePython} = require('./pythonDiscovery');
const {readHostPaths, invalidateHostPaths} = require('./windowsHostPaths');

const signatures = {
  cmake: /^cmake3? version /i,
  git: /^git version /i,
  dtc: /^(?:Version:\s*)?DTC\s+/i,
  gperf: /^(?:GNU )?gperf\s+/i,
  wget: /^(?:GNU )?Wget2?\s+/i,
  '7z': /^7-Zip(?:\s+\([zr]\))?(?:\s+\[\d+\])?\s+/i,
  openocd: /^(?:xPack )?(?:Open On-Chip Debugger|OpenOCD)\s+/i,
  west: /^West version:\s*v?/i,
  ninja: /^/
};

function versionLabel(name, output, expected) {
  for (const line of output.split(/\r?\n/).map(value => value.trim())) {
    const header = signatures[name].exec(line);
    if (!header) continue;
    const number = /^\d+(?:\.\d+)+(?:[.+-][\w.+-]+)?(?=\s|$)/.exec(line.slice(header[0].length))?.[0];
    if (!number) continue;
    // Git for Windows reports e.g. 2.56.1.windows.2 for installer 2.56.1.2.
    const release = name === 'git' ? number.replace('.windows.', '.') : number;
    if (expected && release !== expected && !(name === 'git' && number === expected + '.windows.1')) continue;
    return header[0] + number;
  }
}

async function probe(name, file, env, expected) {
  if (!await usableProgram(file, name, env, process.platform)) return;
  const options = {env: {...env, LC_ALL: 'C'}, windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024};
  try {
    const {stdout, stderr} = await execute(file, name === '7z' ? ['i'] : ['--version'], options);
    const version = versionLabel(name, stdout + '\n' + stderr, expected);
    if (!version) return;
    // Ninja prints only a number. Confirm its tool interface without starting a build.
    if (name === 'ninja') {
      const result = await execute(file, ['-t', 'list'], options);
      if (!/^ninja subtools:/im.test(result.stdout)) return;
    }
    return {file, version};
  } catch { /* A missing dependency or a stale launcher must not be persisted. */ }
}

const key = file => process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);

async function searchPaths({name, location, brew}, env) {
  if (location) return {directories: ['', 'bin', 'cmd'].map(child => path.join(location, child))};
  invalidateHostPaths();
  const paths = await readHostPaths();
  const inherited = hostBinDirectories(env);
  const previous = new Set(inherited.map(key));
  const fresh = (paths.path || []).filter(dir => !previous.has(key(dir)));
  const registered = paths.programs?.[name] || [];
  const directories = [...fresh, ...registered.map(item => name === 'python' && /\.exe$/i.test(item)
    ? path.dirname(item) : item), ...platformBinDirectories(name, env), ...inherited];
  if (brew) {
    const formula = hostPlan(name, 'brew')?.args[1];
    const result = formula && await execute(brew, ['--prefix', formula], {env, timeout: 10000}).catch(() => undefined);
    const prefix = result?.stdout.trim();
    if (prefix && path.isAbsolute(prefix)) directories.unshift(path.join(prefix, 'bin'));
  }
  return {directories: directories.filter(dir => path.isAbsolute(dir)), registered};
}

async function pythonChoices(plan, env, minimum, search) {
  const {file, location, series, expectedVersion} = plan;
  const matches = version => !!version && (!series || version.startsWith(series + '.')) &&
    (!expectedVersion || expectedVersion === version);
  if (file) {
    const version = await verifyPython(file, minimum);
    return matches(version) ? [{file, version}] : [];
  }
  const result = await locatePython({env, minimum, ...search});
  return result.choices.filter(choice => matches(choice.version) &&
    (!location || search.directories.some(dir => !path.relative(dir, path.dirname(choice.file)))));
}

async function programChoices(plan, env, search) {
  const {file, name, expectedVersion} = plan;
  if (file) return [await probe(name, file, env, expectedVersion)].filter(Boolean);
  const binary = process.platform === 'win32' ? name + '.exe' : name;
  const files = [...new Set(search.directories.map(dir => path.join(dir, binary)))];
  const resolved = await Promise.all(files.map(candidate => fs.realpath(candidate).catch(() => undefined)));
  const unique = new Map();
  resolved.forEach((target, index) => {
    if (target && !unique.has(key(target))) unique.set(key(target), files[index]);
  });
  const candidates = [...unique.values()];
  const choices = [];
  for (let i = 0; i < candidates.length; i += 4) {
    const batch = candidates.slice(i, i + 4).map(candidate => probe(name, candidate, env, expectedVersion));
    choices.push(...(await Promise.all(batch)).filter(Boolean));
  }
  return choices;
}

async function verifyHost(plan, env, minimum = '3') {
  const {name, file, location} = plan;
  if (typeof name !== 'string' || (name !== 'python' && !Object.hasOwn(signatures, name))) return;
  if ([file, location].some(value => value !== undefined && (typeof value !== 'string' || !path.isAbsolute(value)))) return;
  const search = file ? undefined : await searchPaths(plan, env);
  const choices = name === 'python' ? await pythonChoices(plan, env, minimum, search) :
    await programChoices(plan, env, search);
  if (choices.length < 2) return choices[0];
  const {t} = require('./installationDialogs');
  const selected = await require('vscode').window.showQuickPick(
    choices.map(choice => ({label: choice.version, detail: choice.file, choice})),
    {title: name + ' · ' + t('选择此工作区使用的程序', 'Choose the executable for this workspace'), matchOnDetail: true});
  return selected?.choice;
}

module.exports = {verifyHost};
