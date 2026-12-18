'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {verifyInstalledRuntime} = require('./installedRuntime.cjs');
const {downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath, runTests} = require('@vscode/test-electron');

async function verify(vsix, directory, signal) {
  const platform = /^Zephyr-View-(Windows|Linux|macOS)-/.exec(path.basename(vsix))?.[1];
  if (platform) {
    const host = {win32: 'Windows', linux: 'Linux', darwin: 'macOS'}[process.platform];
    assert.equal(platform, host, 'Install the VSIX labelled for this test host');
  }
  const executable = process.env.VSCODE_EXECUTABLE_PATH || await downloadAndUnzipVSCode({
    version: 'stable', cachePath: path.join(directory, 'downloads')
  });
  // Only fixed relative arguments reach the Windows CLI batch wrapper.
  await fs.copyFile(vsix, path.join(directory, 'workbench.vsix'));
  signal.throwIfAborted();
  const install = ['--extensions-dir=extensions', '--user-data-dir=profile', '--install-extension', 'workbench.vsix'];
  const cli = resolveCliPathFromVSCodeExecutablePath(executable);
  if (process.platform === 'win32') {
    execFileSync(process.env.ComSpec, ['/d', '/v:off', '/s', '/c', '""%ZEPHYR_TEST_CLI%" ' + install.join(' ') + '"'], {
      cwd: directory, env: {...process.env, ZEPHYR_TEST_CLI: cli}, stdio: 'inherit', windowsVerbatimArguments: true
    });
  } else {
    execFileSync(cli, install, {cwd: directory, stdio: 'inherit'});
  }
  const project = path.join(directory, 'Zephyr project 工程');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'prj.conf'), 'CONFIG_PRINTK=y\n');
  const installed = path.join(directory, 'extensions');
  const [record] = JSON.parse(await fs.readFile(path.join(installed, 'extensions.json'), 'utf8'));
  assert.equal(record.identifier.id, 'zephyr-workbench-preview.zephyr-workbench-preview');
  await verifyInstalledRuntime(path.join(installed, record.relativeLocation), project);
  const harness = path.join(directory, 'test-harness');
  await fs.mkdir(harness);
  await fs.writeFile(path.join(harness, 'package.json'), JSON.stringify({
    name: 'zephyr-test-harness', publisher: 'workbench-tests', version: '0.0.1', engines: {vscode: '^1.85.0'}
  }));
  const suite = path.join(harness, 'workbench_suite.cjs');
  await fs.copyFile(require.resolve('./workbench_suite.cjs'), suite);
  await fs.copyFile(require.resolve('./programStudio.cjs'),path.join(harness,'programStudio.cjs'));
  const evidence = path.join(directory, 'native-result.json');
  signal.throwIfAborted();
  await runTests({
    vscodeExecutablePath: executable,
    extensionDevelopmentPath: harness,
    extensionTestsPath: suite,
    extensionTestsEnv: {NODE_PATH: '', ZEPHYR_TEST_INSTALLED: path.join(installed, record.relativeLocation),
      ZEPHYR_TEST_DISPLAY_NAME: platform ? `Zephyr View (${platform})` : 'Zephyr View',
      ZEPHYR_TEST_VERSION: record.version, ZEPHYR_TEST_EVIDENCE: evidence},
    launchArgs: [project, '--disable-updates', '--disable-gpu', '--extensions-dir=' + installed,
      '--user-data-dir=' + path.join(directory, 'profile')]
  });
  console.log('Installed workbench:', JSON.parse(await fs.readFile(evidence, 'utf8')));
}

async function main() {
  const vsix = process.argv[2];
  assert.ok(vsix, 'Pass the path to the VSIX to test.');
  const cache = path.resolve(__dirname, '../../.cache');
  await fs.mkdir(cache, {recursive: true});
  // Keep a space and a multibyte character in the installation path, but
  // leave room for VS Code's node-cdp socket under macOS's 104-byte limit.
  const directory = await fs.mkdtemp(path.join(cache, '测 '));
  const controller = new AbortController();
  // test-electron closes its own VS Code process on Ctrl+C. Keep control until cleanup completes.
  const interrupt = () => { process.exitCode = 130; controller.abort(); };
  process.on('SIGINT', interrupt);
  try {
    const tmp = path.join(directory, 'tmp');
    await fs.mkdir(tmp);
    Object.assign(process.env, {
      TMPDIR: tmp, TEMP: tmp, TMP: tmp,
      GIT_CONFIG_GLOBAL: path.join(directory, 'gitconfig'),
      WEST_CONFIG_GLOBAL: path.join(directory, 'westconfig'),
      GIT_CEILING_DIRECTORIES: [directory, process.env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(path.delimiter)
    });
    await verify(path.resolve(vsix), directory, controller.signal);
  } finally {
    try {
      await fs.rm(directory, {recursive: true, force: true, maxRetries: 6, retryDelay: 300});
    } finally {
      process.off('SIGINT', interrupt);
    }
  }
}

main().catch(error => { console.error(error); process.exitCode ||= 1; });
