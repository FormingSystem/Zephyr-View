'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {sdkHostTools} = require('../extension/sdkHostTools');
const {host, uri, vscode, workspace_state} = require('./integration/adaptive-build-host.cjs');
const {resolve} = require('../extension/environment');
const {pathKey} = require('../extension/hostExecutables');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sdk tools '));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  async function write(name, data = 'tool') {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file, data, {mode:0o755});
    return file;
  }
  await write('sdk_version', '1.0.1\n');
  await write('cmake/Zephyr-sdkConfig.cmake');
  return {root, write};
}

test('SDK tools are host binaries, never inherited, cross-target or assumed bundled files', async t => {
  const {root, write} = await fixture(t);
  const wget = await write('hosttools/wget/bin/wget.exe');
  const openocd = await write('hosttools/openocd/bin/openocd.exe');
  const qemu = await write('hosttools/qemu/qemu-system-arm.exe');
  await write('gnu/arm-zephyr-eabi/bin/7z.exe');
  await write('hosttools/bin/cmake.exe/data');
  const names = ['wget','7z','cmake','openocd','qemu-system-arm','../wget'];
  const windows = () => sdkHostTools(root, names, {platform:'win32'});
  assert.deepEqual(await windows(), {wget,openocd,'qemu-system-arm':qemu});
  await fs.unlink(wget);
  assert.deepEqual(await windows(), {openocd,'qemu-system-arm':qemu});
  await write('sdk_version', 'broken');
  assert.deepEqual(await windows(), {});
  assert.deepEqual(await sdkHostTools('.', names), {});
});

test('SDK discovery supports both generations of native Linux sysroots and macOS host tools', async t => {
  const {root, write} = await fixture(t);
  const gperf = await write('hosttools/bin/gperf');
  const arm = await write('hosttools/sysroots/aarch64-pokysdk-linux/usr/bin/dtc');
  const intel = await write('sysroots/x86_64-pokysdk-linux/usr/bin/dtc');
  const mac = await write('hosttools/usr/bin/dtc');
  const tools = (platform,arch) => sdkHostTools(root, ['gperf','dtc'], {platform,arch});
  assert.deepEqual(await tools('linux','arm64'), {gperf,dtc:arm});
  assert.deepEqual(await tools('linux','x64'), {gperf,dtc:intel});
  assert.deepEqual(await tools('darwin','arm64'), {gperf,dtc:mac});
});

test('SDK fallback follows the active build, preserves host tools and never replaces a broken selection', async t => {
  t.mock.method(require('node:child_process'), 'execFile', (_file,_args,_options,done) => done(null,'Python 3.11.5'));
  const {root, write} = await fixture(t);
  const other = await fixture(t);
  const binary = name => name + (process.platform === 'win32' ? '.exe' : '');
  const wget = await write(binary('hosttools/wget/bin/wget'));
  const openocd = await write(binary('hosttools/openocd/bin/openocd'));
  await write(binary('hosttools/bin/gperf'));
  const preferred = await other.write(binary('hosttools/bin/wget'));
  const folder = {uri:uri(path.join(root,'app'))};
  const build = uri(path.join(root,'app/build'));
  await write('app/build/CMakeCache.txt', [
    'ZEPHYR_SDK_INSTALL_DIR:PATH=' + root, 'APPLICATION_SOURCE_DIR:PATH=' + folder.uri.fsPath,
    'CMAKE_CACHEFILE_DIR:PATH=' + build.fsPath, 'BOARD:STRING=test_board'
  ].join('\n'));
  await write('app/build/CMakeFiles/cmake.check_cache');
  const context = workspace_state();
  const discovery = host.createDiscovery();
  vscode.workspace.getConfiguration = () => ({get:(_,fallback) => fallback});
  const inspect = async (app,manual) => {
    context.workspaceState.update('buildSetup.app:' + folder.uri.toString(), app);
    const prefs = {gperf:path.join(root,'missing'), ZEPHYR_SDK_INSTALL_DIR:manual};
    context.workspaceState.update('environment.v1:' + folder.uri.toString(), prefs);
    const s = await host.inspectWorkspace({folder:() => folder,buildDir:() => build}, context, discovery);
    Object.assign(s, resolve(context,s));
    delete s.environment.ZEPHYR_BASE;
    if (!manual) delete s.environment.ZEPHYR_SDK_INSTALL_DIR;
    s.tools = {openocd:path.join(root,'platform',binary('openocd'))};
    s.toolOrigins = {openocd:'platform',gperf:'override'};
    await discovery.apply(context,s);
    await host.applySdkHostTools(s);
    return s;
  };
  const s = await inspect();
  assert.equal(s.sdkRoot, root);
  assert.equal(s.sdkTools.openocd, openocd);
  assert.equal(s.toolOrigins.openocd, 'platform');
  assert.equal(s.tools.wget, wget);
  assert.equal(s.toolOrigins.wget, 'sdk');
  assert.equal(s.tools.gperf, undefined);
  const env = host.buildEnv(s);
  assert.deepEqual(env[pathKey(env)].split(path.delimiter).slice(-2), [path.join(root,'platform'),path.dirname(wget)]);
  assert.equal((await inspect(path.join(root,'another'))).sdkRoot, undefined);
  assert.equal((await inspect(undefined,other.root)).tools.wget, preferred);
  assert.equal((await inspect(undefined,path.join(root,'missing'))).tools.wget, undefined);
  vscode.workspace.isTrusted = false;
  t.after(() => { vscode.workspace.isTrusted = true; });
  await host.applySdkHostTools(s);
  assert.equal(s.sdkRoot, undefined);
  assert.equal(s.tools.wget, undefined);
});
