'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {windowsDownload, pythonVersions} = require('../extension/windowsDownloads');

test('Python choices and direct installers use the same minor series and architecture', () => {
  const checksums = new Set();
  for (const arch of ['x64', 'arm64']) {
    const versions = pythonVersions(arch);
    assert.deepEqual(versions, ['3.13', '3.14', '3.12']);
    assert.deepEqual(windowsDownload('python', arch), windowsDownload('python', arch, versions[0]));
    for (const series of versions) {
      const item = windowsDownload('python', arch, series);
      assert.equal(item.version.split('.').slice(0, 2).join('.'), series);
      assert.equal(item.filename, 'python-' + item.version + (arch === 'x64' ? '-amd64.exe' : '-arm64.exe'));
      assert.equal(item.url, 'https://www.python.org/ftp/python/' + item.version + '/' + item.filename);
      assert.match(item.sha256, /^[a-f0-9]{64}$/);
      assert.ok(!checksums.has(item.sha256));
      checksums.add(item.sha256);
    }
    for (const invalid of ['3.11', 'latest', '../3.13', 'constructor', ['3.13'], null]) {
      assert.equal(windowsDownload('python', arch, invalid), undefined);
    }
  }
  assert.deepEqual(pythonVersions('ia32'), []);
  assert.equal(windowsDownload('python', 'ia32', '3.13'), undefined);
});

test('the Windows catalog names actual HTTPS files and pins their SHA-256', () => {
  const expected = {
    cmake: ['github.com/Kitware/CMake/releases/download/', /-windows-x86_64\.msi$/],
    git: ['github.com/git-for-windows/git/releases/download/', /-64-bit\.exe$/],
    '7z': ['github.com/ip7z/7zip/releases/download/', /-x64\.exe$/],
    ninja: ['github.com/ninja-build/ninja/releases/download/', /^ninja-win\.zip$/],
    python: ['www.python.org/ftp/python/', /-amd64\.exe$/],
    dtc: ['github.com/oss-winget/oss-winget-storage/raw/', /^dtc-.*-x86_64\.zip$/],
    gperf: ['github.com/oss-winget/oss-winget-storage/raw/', /^gperf-.*_x64\.zip$/],
    wget: ['eternallybored.org/misc/wget/', /^wget\.exe$/],
    winget: ['github.com/microsoft/winget-cli/releases/download/',
      /^Microsoft\.DesktopAppInstaller_8wekyb3d8bbwe\.msixbundle$/]
  };
  for (const [name, [source, filename]] of Object.entries(expected)) {
    const item = windowsDownload(name, 'x64');
    assert.ok(item.url.startsWith('https://' + source), name);
    assert.match(item.filename, filename);
    assert.equal(item.url.split('/').at(-1), item.filename);
    assert.match(item.sha256, /^[a-f0-9]{64}$/);
    assert.match(item.version, /^\d+(\.\d+)+$/);
  }
});

test('ARM64 only receives native files or the multi-architecture App Installer bundle', () => {
  for (const name of ['cmake', 'git', '7z', 'ninja', 'python']) {
    const native = windowsDownload(name, 'arm64');
    const x64 = windowsDownload(name, 'x64');
    assert.match(native.filename, /arm64\.(exe|msi|zip)$/);
    assert.ok(native.url.endsWith('/' + native.filename));
    assert.match(native.sha256, /^[a-f0-9]{64}$/);
    assert.notEqual(native.sha256, x64.sha256);
    assert.equal(native.version, x64.version);
  }
  assert.deepEqual(windowsDownload('winget', 'arm64'), windowsDownload('winget', 'x64'));
  for (const name of ['wget', 'gperf', 'dtc']) assert.equal(windowsDownload(name, 'arm64'), undefined);
});

test('unknown keys cannot select a file and callers cannot change later downloads', () => {
  for (const arch of ['neutral', 'ia32', 'base', 'constructor', null]) {
    assert.equal(windowsDownload('winget', arch), undefined);
  }
  for (const name of ['constructor', '__proto__', '../git', ['ninja'], undefined]) {
    assert.equal(windowsDownload(name, 'x64'), undefined);
  }
  const item = windowsDownload('winget', 'x64');
  item.url = 'https://example.invalid/';
  assert.notEqual(windowsDownload('winget', 'x64').url, item.url);
});
