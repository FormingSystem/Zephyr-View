'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {findProgram, locateProgram, pathKey, platformBinDirectories} = require('../extension/hostExecutables');
const {host, uri, vscode, workspace_state} = require('./integration/adaptive-build-host.cjs');
const {resolve} = require('../extension/environment');

test('Windows installation data supplements PATH before the standard installation paths', async t => {
  const available = new Set();
  const probes = [];
  t.mock.method(fs, 'access', async file => {
    probes.push(file);
    if (!available.has(file)) throw Error('missing');
  });
  t.mock.method(fs, 'stat', async () => ({isFile:() => true}));
  const options = {
    platform:'win32', env:{Path:'C:/inherited', ProgramFiles:'C:/Program Files', LOCALAPPDATA:'C:/user'},
    directories:['C:/custom'], systemPath:['C:/inherited', 'D:/new'],
    registered:['relative', 'E:/7-zip']
  };
  const paths = [
    ['directory', 'C:\\custom'], ['path', 'C:\\inherited'], ['systemPath', 'D:\\new'],
    ['registered', 'E:\\7-zip'], ['platform', 'C:\\user\\Microsoft\\WinGet\\Links'],
    ['platform', 'C:\\Program Files\\7-Zip']
  ].map(([origin,dir]) => ({origin, file:path.win32.join(dir,'7z.exe')}));
  for (const {file} of paths) available.add(file);
  for (const expected of paths) {
    probes.length = 0;
    assert.deepEqual(await locateProgram('7z', options), expected);
    assert.equal(probes.length, new Set(probes).size);
    available.delete(expected.file);
  }
  available.add(paths[3].file);
  assert.equal(await findProgram('7z', {...options, includeHostPath:false}), undefined);
  assert.equal(await findProgram('7z', options), paths[3].file);
});

test('standard directory discovery uses host roots and preserves the source of Homebrew paths', async t => {
  const env = {ProgramFiles:'D:/programs', LOCALAPPDATA:'E:/profile'};
  assert.ok(platformBinDirectories('cmake', env, 'win32').includes('D:\\programs\\CMake\\bin'));
  assert.ok(platformBinDirectories('git', env, 'win32').includes('E:\\profile\\Programs\\Git\\cmd'));
  assert.ok(platformBinDirectories('python', env, 'win32').includes('E:\\profile\\Python\\bin'));
  assert.deepEqual(platformBinDirectories('git', {ProgramFiles:'relative'}, 'win32'), []);
  t.mock.method(fs, 'access', async () => {});
  t.mock.method(fs, 'stat', async () => ({isFile:() => true}));
  const locate = PATH => locateProgram('cmake', {env:{PATH}, platform:'darwin', arch:'arm64'});
  assert.deepEqual(await locate('/usr/bin'), {origin:'platform', file:'/opt/homebrew/bin/cmake'});
  assert.deepEqual(await locate('/opt/homebrew/bin:/usr/bin'), {origin:'path', file:'/opt/homebrew/bin/cmake'});
});

test('workspace discovery and the build agree on tool sources, including broken explicit selections', async t => {
  t.mock.method(require('node:child_process'), 'execFile', (_file,_args,_options,done) => done(null,'Python 3.11.5'));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'host tools '));
  t.after(() => fs.rm(root, {force:true, recursive:true}));
  const windows = process.platform === 'win32';
  const dir = name => path.join(root, name);
  async function executable(folder, name) {
    const file = path.join(folder, name + (windows ? '.exe' : ''));
    await fs.mkdir(folder, {recursive:true});
    await fs.writeFile(file, 'test', {mode:0o755});
    return file;
  }
  const key = pathKey(process.env);
  const venv = path.join(root, '.venv', windows ? 'Scripts' : 'bin');
  const custom = dir('custom'), inherited = dir('inherited'), updated = dir('updated');
  const registered = dir('registered'), selected = dir('manual');
  const cmake = await executable(selected, 'cmake');
  const python = windows ? 'python' : 'python3';
  await Promise.all([
    executable(venv, python), executable(custom, python), executable(custom, 'cmake'),
    executable(custom, 'git'), executable(inherited, 'ninja'), executable(updated, 'dtc'),
    executable(registered, 'gperf')
  ]);
  for (const [name, value] of [[key, inherited], ['HOMEBREW_PREFIX', dir('brew')], ['ZEPHYR_BASE', '']]) {
    const old = process.env[name];
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
    process.env[name] = value;
  }
  vscode.workspace.getConfiguration = () => ({
    get: (name, fallback) => name === 'toolDirectories' ? [custom] : fallback
  });
  const folder = {uri:uri(root)};
  const context = workspace_state();
  const preferences = 'environment.v1:' + folder.uri.toString();
  await context.workspaceState.update(preferences, {cmake});
  async function inspect() {
    const provider = {folder:() => folder, buildDir:() => uri(dir('build'))};
    const paths = {path:['relative', updated], programs:{gperf:[registered]}};
    const state = await host.inspectWorkspace(provider, context, undefined, paths);
    return Object.assign(state, resolve(context, state));
  }
  const initial = await inspect();
  assert.equal(initial.toolOrigins.cmake, 'override');
  assert.equal(initial.tools.cmake, cmake);
  assert.equal(initial.toolOrigins.python, 'venv');
  assert.equal(initial.toolOrigins.git, 'directory');
  assert.equal(initial.toolOrigins.ninja, 'path');
  assert.equal(initial.toolOrigins.dtc, 'systemPath');
  assert.equal(initial.toolOrigins.gperf, 'registered');
  assert.deepEqual(initial.invalidTools, []);
  const order = [selected, venv, custom, inherited, updated, registered];
  const buildPath = s => host.buildEnv(s)[key].split(path.delimiter);
  assert.deepEqual(buildPath(initial).slice(0, order.length), order);
  await fs.unlink(cmake);
  const stale = await inspect();
  assert.deepEqual(stale.invalidTools, ['cmake']);
  assert.equal(stale.tools.cmake, undefined);
  assert.equal(stale.saved.cmake, cmake);
  assert.ok(!buildPath(stale).includes(selected));
  assert.equal(process.env[key], inherited);
  await context.workspaceState.update(preferences, {});
  const restored = await inspect();
  assert.deepEqual(restored.invalidTools, []);
  assert.equal(restored.toolOrigins.cmake, 'directory');
});
