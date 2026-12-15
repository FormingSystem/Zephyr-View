'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {findProgram, hostBinDirectories, taskSearchPath} = require('../extension/hostExecutables');

test('macOS GUI discovery adds the native Homebrew prefix while honoring explicit search order', () => {
  const env = {PATH:'/work/tools:/usr/bin:/bin'};
  assert.deepEqual(hostBinDirectories(env, 'darwin', 'arm64'), ['/work/tools','/opt/homebrew/bin','/usr/bin','/bin']);
  assert.deepEqual(hostBinDirectories(env, 'darwin', 'x64'), ['/work/tools','/usr/local/bin','/usr/bin','/bin']);
  assert.deepEqual(hostBinDirectories({...env,HOMEBREW_PREFIX:'/Volumes/Tools'}, 'darwin', 'arm64'),
    ['/work/tools','/Volumes/Tools/bin','/usr/bin','/bin']);
  assert.deepEqual(hostBinDirectories({PATH:'/usr/bin:/opt/homebrew/bin'}, 'darwin', 'arm64'),
    ['/usr/bin','/opt/homebrew/bin']);
});

test('task subprocesses see the selected virtual environment and the same Homebrew precedence', () => {
  const env = {PATH:'/my/tools:/usr/bin'};
  assert.equal(taskSearchPath(env, ['/app/.venv/bin'], ['/opt/homebrew/bin'], 'darwin', 'arm64'),
    '/app/.venv/bin:/my/tools:/opt/homebrew/bin:/usr/bin');
  assert.equal(taskSearchPath(env, [], [], 'darwin', 'arm64'), env.PATH);
});

test('Windows accepts quoted Path entries and Unix keeps PATH case sensitive', () => {
  assert.deepEqual(hostBinDirectories({Path:'"C:\\Program Files\\CMake\\bin";relative;D:\\custom'}, 'win32', 'x64'),
    ['C:\\Program Files\\CMake\\bin','D:\\custom']);
  assert.deepEqual(hostBinDirectories({Path:'/other',PATH:'./local:/usr/bin'}, 'linux', 'x64'), ['/usr/bin']);
});

test('overlapping searches probe each Windows candidate once and preserve the requested path spelling', async t => {
  const probes = [];
  t.mock.method(fs, 'access', async file => {
    probes.push(file);
    if (file.toLowerCase().startsWith('c:')) throw Error('missing');
  });
  t.mock.method(fs, 'stat', async () => ({isFile:() => true}));
  const env = {Path:'"c:/工具 A/bin";C:/工具 A/./bin;C:/工具 A/bin/;D:/fallback'};
  const search = dir => findProgram('west', {platform:'win32', directories:[dir], env});
  assert.deepEqual(await Promise.all([search('C:\\工具 A\\bin'), search('c:/工具 A/bin/')]),
    ['D:\\fallback\\west.exe', 'D:\\fallback\\west.exe']);
  assert.deepEqual(probes, ['C:\\工具 A\\bin\\west.exe', 'D:\\fallback\\west.exe']);
  probes.length = 0;
  assert.deepEqual(await Promise.all([search('d:/local'), search('D:/local')]),
    ['d:\\local\\west.exe', 'D:\\local\\west.exe']);
  assert.deepEqual(probes, ['d:\\local\\west.exe']);
});

test('Windows Python checks with different Store alias roots do not share results', async t => {
  const access = t.mock.method(fs, 'access', async () => {}).mock;
  t.mock.method(fs, 'stat', async () => ({size:1, isFile:() => true}));
  const search = root => findProgram('python', {platform:'win32',
    env:{Path:'C:/first/Microsoft/WindowsApps', LOCALAPPDATA:root}});
  await Promise.all([search('C:/first'), search('C:/second'), search('C:/second')]);
  assert.equal(access.callCount(), 2);
});

test('a completed miss or hit never masks a later install, removal or a different workspace', async t => {
  const probes = [], tools = new Set(['/other/bin/west', '/Project/bin/west']);
  t.mock.method(fs, 'access', async file => {
    probes.push(file);
    if (!tools.has(file)) throw Error('missing');
  });
  t.mock.method(fs, 'stat', async () => ({isFile:() => true}));
  const search = directories => findProgram('west', {directories, platform:'linux', includeHostPath:false});
  const first = ['/project/bin', '/project/./bin/'];
  assert.deepEqual(await Promise.all([search(first), search(['/other/bin']), search(['/project/bin', '/Project/bin'])]),
    [undefined, '/other/bin/west', '/Project/bin/west']);
  assert.deepEqual(probes, ['/project/bin/west', '/other/bin/west', '/Project/bin/west']);
  tools.add('/project/bin/west');
  assert.equal(await search(first), '/project/bin/west');
  tools.delete('/project/bin/west');
  assert.equal(await search(first), undefined);
  assert.equal(probes.length, 5);
});

test('explicit directories take priority, ignore directories named like programs, and can disable host fallback', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'zephyr host tools '));
  t.after(() => fs.rm(temp, {recursive:true,force:true}));
  const filename = process.platform === 'win32' ? 'west.exe' : 'west';
  const dirs = ['invalid', 'venv', 'system'].map(name => path.join(temp, name));
  await Promise.all(dirs.map(dir => fs.mkdir(dir)));
  await fs.mkdir(path.join(dirs[0], filename));
  for (const dir of dirs.slice(1)) await fs.writeFile(path.join(dir,filename), 'fixture', {mode:0o755});
  const env = {PATH:dirs[2]};
  assert.equal(await findProgram('west', {directories:dirs.slice(0,2),env}),path.join(dirs[1],filename));
  assert.equal(await findProgram('west', {directories:[dirs[0]],env}),path.join(dirs[2],filename));
  assert.equal(await findProgram('west', {directories:[dirs[0]],env,includeHostPath:false}),undefined);
});
