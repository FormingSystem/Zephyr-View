'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {macPythonDownload, macPythonVersions} = require('../extension/macPythonDownloads');
const {windowsDownload, pythonVersions} = require('../extension/windowsDownloads');

test('macOS universal2 packages match Windows releases and python.org Sigstore digests', () => {
  // Raw SHA2_256 digest fields from the official .pkg.sigstore files.
  const digests = {
    '3.13.17': 'MFNZKvZhKCae+rN/54UaSJSSCyfEQq7smc5NNNF8B+M=',
    '3.14.11': 'zom3qvZWfoD7CP8umWJsV3nr9Ay6gbyuR3BgpLfu+/k=',
    '3.12.10': 'g3PljaTqFGs+scH5g08ZoxlEC2tnmwYFCx+e4yN6qOQ='
  };
  const series = macPythonVersions();
  assert.deepEqual(series, pythonVersions('arm64'));
  assert.deepEqual(series, pythonVersions('x64'));
  assert.deepEqual(macPythonDownload(), macPythonDownload(series[0]));
  for (const key of series) {
    const {version} = windowsDownload('python', 'arm64', key);
    const filename = 'python-' + version + '-macos11.pkg';
    assert.deepEqual(macPythonDownload(key), {
      filename, version, url: 'https://www.python.org/ftp/python/' + version + '/' + filename,
      sha256: Buffer.from(digests[version], 'base64').toString('hex')
    });
  }
});

test('unsupported Python series never produce a macOS installer URL', () => {
  for (const key of ['3.11', 'latest', '3.13.17', '../3.13', 'constructor', ['3.13'], null]) {
    assert.equal(macPythonDownload(key), undefined);
  }
});
