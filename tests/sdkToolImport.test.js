'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const path = require('node:path');
const {test} = require('node:test');

const programs = ['cmake', 'dtc', 'gperf', 'openocd', 'python'];
const binary = name => process.platform === 'win32' ? name + '.exe' : name === 'python' ? 'python3' : name;

async function sdk(root, version = '1.0.1') {
  await fs.mkdir(path.join(root, 'cmake'), {recursive: true});
  await fs.writeFile(path.join(root, 'cmake/Zephyr-sdkConfig.cmake'), '');
  await fs.writeFile(path.join(root, 'sdk_version'), version);
  await fs.mkdir(path.join(root, 'hosttools/bin'), {recursive: true});
  const tools = {};
  for (const name of ['dtc', 'openocd', 'python']) {
    tools[name] = path.join(root, 'hosttools/bin', binary(name));
    await fs.writeFile(tools[name], 'test fixture only', {mode: 0o755});
  }
  return tools;
}

async function fixture(t) {
  const cache = path.resolve(__dirname, '../.cache');
  await fs.mkdir(cache, {recursive: true});
  const root = await fs.mkdtemp(path.join(cache, 'sdk-import-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const active = path.join(root, 'active');
  const other = path.join(root, 'another SDK');
  const s = {
    folder: {uri: {fsPath: root}}, sdkRoot: active, sdkTools: await sdk(active), pythonMinimum: '3.12',
    tools: {cmake: 'cmake', python: 'python', dtc: 'my dtc'}, saved: {dtc:'my dtc'},
    environment: {ZEPHYR_SDK_INSTALL_DIR: active}
  };
  const archive = path.join(root, 'zephyr-sdk-1.0.1_windows-x86_64_llvm.7z');
  const checksums = path.join(root, 'sha256.sum');
  await fs.writeFile(archive, 'fixture');
  await fs.writeFile(checksums, 'fixture');
  const host = {
    s, archive, checksums, other: await sdk(other), mode: 'current', selected: ['dtc', 'openocd'],
    valid: true, pickers: [], steps: [], verified: [], saved: [], errors: [], messages: [], warnings: []
  };
  const vscode = {
    workspace: {isTrusted: true}, env: {language: 'en'}, ProgressLocation: {Window: 10},
    window: {
      withProgress: (options, task) => task({report() {}}),
      async showQuickPick(items, options) {
        host.pickers.push({items, options});
        if (!options.canPickMany) return items.find(item => item.id === host.mode);
        if (host.cancelSelection) return;
        if (host.changeOnPick) await host.changeOnPick();
        return items.filter(item => host.selected.includes(item.label));
      },
      showInputBox: options => options.value,
      showInformationMessage(message, options, accept) {
        host.messages.push({message, options});
        if (!host.cancelInstall) return accept;
      },
      showErrorMessage: value => host.errors.push(value),
      showWarningMessage: value => host.warnings.push(value)
    }
  };
  const env = {PATH: 'test-path'};
  const mocks = {
    vscode, './compiler_catalog': {},
    './buildSetup': {taskEnvironment: () => env},
    './environment': {programs, useInstalled: (_, folder, patch) => host.saved.push({folder, patch})},
    './fileDialogs': {
      pickFile: () => ({fsPath: host.archive}),
      pickDirectory: () => ({fsPath: host.mode === 'local' ? root : other})
    },
    './componentInstall': {
      async runStep(folder, environment, title, step) {
        host.steps.push({folder, environment, title, step});
        const destination = step.args[step.args.indexOf('--destination') + 1];
        host.installed = await sdk(destination, host.version);
      },
      verifyHost({name, file}, environment, minimum) {
        host.verified.push({name, file, environment, minimum});
        if (host.stopOn === name) host.valid = false;
        if (host.failing !== name) return {file, version: name + ' 1.0'};
      }
    }
  };
  const load = Module._load;
  t.mock.method(Module, '_load', function(name, ...args) {
    return Object.hasOwn(mocks, name) ? mocks[name] : load.call(this, name, ...args);
  });
  for (const name of ['sdkToolImport', 'sdkInstall', 'installationDialogs']) {
    delete require.cache[require.resolve('../extension/' + name)];
  }
  const {importSdkTools} = require('../extension/sdkToolImport');
  host.run = name => importSdkTools({}, s, () => host.valid, name);
  host.vscode = vscode;
  return host;
}

test('current SDK lists present tools, preserves existing choices by default, and applies just the checked tools', async t => {
  const host = await fixture(t);
  assert.equal(await host.run(), true);
  const {s} = host;
  assert.deepEqual(host.pickers[0].items.map(item => item.id), ['current', 'existing', 'local']);
  assert.deepEqual(host.pickers[1].items.map(item => [item.label, item.picked]), [
    ['dtc', false], ['openocd', true], ['python', false]
  ]);
  assert.deepEqual(host.verified.map(tool => tool.name), host.selected);
  assert.deepEqual(host.saved, [{folder: s.folder, patch: {dtc: s.sdkTools.dtc, openocd: s.sdkTools.openocd}}]);
  assert.deepEqual(host.steps, []);
});

test('a single tool must still belong to the detected SDK, without a second picker', async t => {
  const host = await fixture(t);
  await host.run('constructor');
  await host.run('gperf');
  host.s.sdkTools.dtc = host.other.dtc;
  await host.run('dtc');
  assert.deepEqual(host.verified, []);
  assert.equal(await host.run('openocd'), true);
  assert.deepEqual(host.pickers, []);
  assert.deepEqual(host.saved[0].patch, {openocd: host.s.sdkTools.openocd});
});

test('existing SDK import needs no compiler or installation and respects the checkout Python minimum', async t => {
  const host = await fixture(t);
  host.mode = 'existing';
  host.s.tools = {};
  host.selected = ['python'];
  assert.equal(await host.run(), true);
  assert.deepEqual(host.steps, []);
  assert.deepEqual(host.verified, [{name: 'python', file: host.other.python, environment: {PATH: 'test-path'}, minimum: '3.12'}]);
  assert.deepEqual(host.saved[0].patch, {python: host.other.python});
});

test('cancel, failed verification, lost trust and a changed workspace never publish a partial selection', async t => {
  const host = await fixture(t);
  host.cancelSelection = true;
  await host.run();
  assert.equal(host.verified.length, 0);
  host.cancelSelection = false;
  host.failing = 'openocd';
  await host.run();
  assert.deepEqual(host.verified.map(tool => tool.name), host.selected);
  assert.match(host.errors[0], /verification failed/);
  host.failing = undefined;
  host.stopOn = 'dtc';
  await host.run();
  host.valid = true;
  host.vscode.workspace.isTrusted = false;
  await host.run('openocd');
  assert.equal(host.verified.length, 3);
  assert.deepEqual(host.saved, []);
});

test('local full SDK uses the checksum installer after confirmation without SDK switching or registration', async t => {
  const host = await fixture(t);
  host.mode = 'local';
  host.cancelInstall = true;
  await host.run();
  assert.deepEqual(host.steps, []);
  assert.equal(host.messages[0].options.modal, true);
  host.cancelInstall = false;
  assert.equal(await host.run(), true);
  assert.equal(host.steps.length, 1);
  assert.equal(host.steps[0].step.program, 'python');
  const args = host.steps[0].step.args;
  assert.match(args[0], /install_sdk\.py$/);
  assert.deepEqual(args.slice(1, 5), ['--archive', host.archive, '--checksums', host.checksums]);
  assert.ok(!args.includes('--register'));
  assert.deepEqual(host.saved[0].patch, {dtc: host.installed.dtc, openocd: host.installed.openocd});
  assert.equal(host.pickers.length, 3);
});

test('a mismatched SDK version is rejected both after local extraction and during selection', async t => {
  const host = await fixture(t);
  host.mode = 'local';
  host.version = '0.17.0';
  await host.run();
  host.mode = 'current';
  host.changeOnPick = () => fs.writeFile(path.join(host.s.sdkRoot, 'sdk_version'), '1.2.3');
  await host.run();
  assert.equal(host.errors.length, 2);
  assert.ok(host.errors.every(message => /SDK version changed/.test(message)));
  assert.deepEqual(host.verified, []);
  assert.deepEqual(host.saved, []);
});

test('tools removed while the picker is open cannot be launched or saved', async t => {
  const host = await fixture(t);
  host.changeOnPick = () => fs.unlink(host.s.sdkTools.dtc);
  await host.run();
  assert.match(host.errors[0], /SDK tool changed/);
  assert.deepEqual(host.verified, []);
  assert.deepEqual(host.saved, []);
});
