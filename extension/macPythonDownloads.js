'use strict';

// python.org ships one universal2 installer per release for Intel and Apple Silicon.
// SHA-256 is the messageSignature.messageDigest in each <url>.sigstore bundle.
// The 3.12.10 release table itself lists only MD5.
const releases = new Map([
  ['3.13', {
    version: '3.13.17',
    sha256: '3053592af66128269efab37fe7851a4894920b27c442aeec99ce4d34d17c07e3'
  }],
  ['3.14', {
    version: '3.14.11',
    sha256: 'ce89b7aaf6567e80fb08ff2e99626c5779ebf40cba81bcae477060a4b7eefbf9'
  }],
  ['3.12', {
    version: '3.12.10',
    sha256: '8373e58da4ea146b3eb1c1f9834f19a319440b6b679b06050b1f9ee3237aa8e4'
  }]
]);

function macPythonVersions() {
  return [...releases.keys()];
}

function macPythonDownload(series = '3.13') {
  const release = releases.get(series);
  if (!release) return;
  const {version, sha256} = release;
  const filename = 'python-' + version + '-macos11.pkg';
  const url = 'https://www.python.org/ftp/python/' + version + '/' + filename;
  return {filename, url, version, sha256};
}

module.exports = {macPythonDownload, macPythonVersions};
