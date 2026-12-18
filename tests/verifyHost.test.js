'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const path = require('node:path');
const {test} = require('node:test');

const executable = name => process.platform === 'win32' ? name + '.exe' : name;

async function fixture(t) {
  const cache = path.resolve(__dirname, '../.cache');
  await fs.mkdir(cache, {recursive: true});
  const root = await fs.mkdtemp(path.join(cache, 'verify-host-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const outputs = new Map();
  const host = {
    root, calls: [], prompts: [], refreshes: 0, registry: {}, python: [],
    async tool(dir, name, stdout, stderr = '') {
      const file = path.join(root, dir, executable(name));
      await fs.mkdir(path.dirname(file), {recursive: true});
      await fs.writeFile(file, 'test fixture only', {mode: 0o755});
      outputs.set(file, {stdout, stderr});
      return file;
    }
  };
  const mocks = {
    './windowsHostPaths': {
      invalidateHostPaths() { host.refreshes++; },
      readHostPaths: async () => host.registry
    },
    './pythonDiscovery': {
      verifyPython(file, minimum) {
        host.minimum = minimum;
        return host.python.find(item => item.file === file)?.version;
      },
      locatePython(options) { host.pythonOptions = options; return {choices: host.python}; }
    },
    './installationDialogs': {t: (zh, en) => host.chinese ? zh : en},
    vscode: {window: {showQuickPick(items, options) {
      host.prompts.push({items, options});
      return items[host.pick];
    }}},
    'node:child_process': {execFile(file, args, options, done) {
      host.calls.push({file, args, options});
      if (args[0] === '-t') return done(null, {stdout: host.subtools || ''});
      if (outputs.has(file)) return done(null, outputs.get(file));
      done(Error('no such fixture'));
    }}
  };
  const load = Module._load;
  t.mock.method(Module, '_load', function(name, ...args) {
    return Object.hasOwn(mocks, name) ? mocks[name] : load.call(this, name, ...args);
  });
  const moduleId = require.resolve('../extension/verifyHost');
  delete require.cache[moduleId];
  t.after(() => { delete require.cache[moduleId]; });
  const {verifyHost} = require(moduleId);
  host.verify = (plan, env = {}, minimum) => verifyHost(plan, env, minimum);
  return host;
}

test('recognizes host-specific banners on either stream and checks pinned releases', async t => {
  const host = await fixture(t);
  for (const [name, expectedVersion, banner, stream] of [
    ['cmake', '4.5.1', 'cmake version 4.5.1\n\nCMake suite maintained and supported by Kitware.'],
    ['git', '2.56.1.2', 'git version 2.56.1.windows.2'],
    ['git', '2.40.0', 'git version 2.40.0.windows.1'],
    ['git', '2.49.0', 'git version 2.49.0 (Apple Git-154)'],
    ['7z', '26.06', '\r\n7-Zip 26.06 (x64) : Copyright\r\nFormats:'],
    ['7z', '23.01', '7-Zip (z) 23.01 (arm64) : Copyright'],
    ['7z', '16.02', '7-Zip [64] 16.02 : Copyright'],
    ['west', '1.5.0', 'West version: v1.5.0'],
    ['dtc', '1.6.1', 'Version: DTC 1.6.1'],
    ['gperf', '3.1', 'GNU gperf 3.1\nCopyright'],
    ['wget', '1.25.0', 'GNU Wget 1.25.0 built on mingw32.'],
    ['openocd', '0.12.0', 'Open On-Chip Debugger 0.12.0\nLicensed under GNU GPL v2', 'stderr'],
    ['openocd', undefined, 'xPack Open On-Chip Debugger 0.12.0+dev-01674', 'stderr']
  ]) {
    const file = await host.tool('portable', name, stream ? 'info' : banner, stream ? banner : '');
    const result = await host.verify({name, file, expectedVersion});
    assert.equal(result?.file, file, name);
    assert.ok(banner.includes(result.version));
    assert.deepEqual(host.calls.at(-1).args, name === '7z' ? ['i'] : ['--version']);
    assert.equal(host.calls.at(-1).options.env.LC_ALL, 'C');
    assert.equal(await host.verify({name, file, expectedVersion: '9.99.9'}), undefined);
  }
  assert.equal(host.refreshes, 0);
  assert.equal(host.prompts.length, 0);
});

test('node, an unrelated tool or an invalid explicit selection cannot be saved as the requested program', async t => {
  const host = await fixture(t);
  const node = await host.tool('node', 'node', 'v24.19.0');
  const git = await host.tool('existing', 'git', 'git version 2.56.1');
  for (const name of ['cmake', 'git', 'dtc', 'gperf', 'wget', 'west', '7z', 'openocd', 'ninja']) {
    assert.equal(await host.verify({name, file: node}), undefined);
  }
  assert.equal(await host.verify({name: 'cmake', file: git}), undefined);
  assert.equal(await host.verify({name: 'constructor', file: git}), undefined);
  assert.equal(await host.verify({name: 'git', file: 'git'}, {PATH: path.dirname(git)}), undefined);
  assert.equal(host.refreshes, 0);
});

test('a bare numeric version needs Ninja subtool support', async t => {
  const host = await fixture(t);
  const file = await host.tool('tools', 'ninja', '1.13.2\n');
  assert.equal(await host.verify({name: 'ninja', file}), undefined);
  host.subtools = 'ninja subtools:\n  browse   browse dependency graph\n';
  assert.deepEqual(await host.verify({name: 'ninja', file}), {file, version: '1.13.2'});
  assert.deepEqual(host.calls.at(-1).args, ['-t', 'list']);
});

test('fresh PATH and registry entries precede the old build PATH, requiring a choice when ambiguous', async t => {
  const host = await fixture(t);
  const old = await host.tool('previous', 'cmake', 'cmake version 3.20.0');
  const fresh = await host.tool('new install', 'cmake', 'cmake version 4.5.1');
  const registered = await host.tool('registered', 'cmake', 'cmake version 3.31.10');
  host.registry = {path: [path.dirname(old), path.dirname(fresh)], programs: {cmake: [path.dirname(registered)]}};
  const env = {PATH: path.dirname(old)};
  host.chinese = true;
  assert.equal(await host.verify({name: 'cmake'}, env), undefined);
  assert.equal(host.refreshes, 1);
  assert.match(host.prompts[0].options.title, /工作区/);
  assert.deepEqual(host.prompts[0].items.map(item => item.detail), [fresh, registered, old]);
  host.pick = 1;
  assert.equal((await host.verify({name: 'cmake'}, env)).file, registered);
  assert.equal((await host.verify({name: 'cmake', expectedVersion: '4.5.1'}, env)).file, fresh);
  assert.equal(await host.verify({name: 'cmake', expectedVersion: '4.6.0'}, env), undefined);
  assert.equal(host.prompts.length, 2);
});

test('custom locations never fall back to unrelated PATH tools and Homebrew uses the actual formula name', async t => {
  const host = await fixture(t);
  const root = path.join(host.root, 'custom');
  const elsewhere = await host.tool('path', 'openocd', 'Open On-Chip Debugger 0.10.0');
  const env = {PATH: path.dirname(elsewhere)};
  assert.equal(await host.verify({name: 'openocd', location: root}, env), undefined);
  const file = await host.tool('custom/bin', 'openocd', 'Open On-Chip Debugger 0.12.0');
  assert.equal((await host.verify({name: 'openocd', location: root}, env)).file, file);
  const brew = await host.tool('homebrew', 'brew', root + '\n');
  assert.equal((await host.verify({name: 'openocd', brew})).file, file);
  assert.deepEqual(host.calls.find(call => call.file === brew).args, ['--prefix', 'open-ocd']);
});

test('Python verification honors checkout minimum, explicit location, series and selected patch', async t => {
  const host = await fixture(t);
  const location = path.join(host.root, 'selected');
  const file = path.join(location, executable('python'));
  const other = path.join(host.root, 'other', executable('python'));
  host.python = [{file: other, version: '3.13.10'}, {file, version: '3.13.17'}];
  assert.equal((await host.verify({name: 'python', location}, {}, '3.12')).file, file);
  assert.equal(host.pythonOptions.minimum, '3.12');
  assert.equal(await host.verify({name: 'python', file, series: '3.14'}, {}, '3.12'), undefined);
  assert.equal(host.minimum, '3.12');
  assert.equal((await host.verify({name: 'python', series: '3.13', expectedVersion: '3.13.17'})).file, file);
  host.pick = 0;
  assert.equal((await host.verify({name: 'python', series: '3.13'})).file, other);
  assert.equal(host.prompts.length, 1);
});
