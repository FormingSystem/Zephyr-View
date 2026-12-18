'use strict';

// Pin each release URL together with its published SHA-256. Resolving these
// downloads does not invoke WinGet or contact the network during discovery.
const releases = 'https://github.com';
const ossPackages = 'https://github.com/oss-winget/oss-winget-storage/raw/96ea1b934342f45628a488d3b50d0c37cf06012c/packages';
const packages = {
  // GitHub release assets and their digest fields for the exact tags below.
  cmake: {
    version: '4.5.1',
    base: `${releases}/Kitware/CMake/releases/download/v4.5.1`,
    x64: ['cmake-4.5.1-windows-x86_64.msi', '0041a25845bc8c399b42d20f836616cb0b7020a8605348c089563bbc0c023356'],
    arm64: ['cmake-4.5.1-windows-arm64.msi', '3a8f53140c781dc816a341543d76a20c5ae61304718ccff36d56cbb800e08108']
  },
  ninja: {
    version: '1.13.2',
    base: `${releases}/ninja-build/ninja/releases/download/v1.13.2`,
    x64: ['ninja-win.zip', '07fc8261b42b20e71d1720b39068c2e14ffcee6396b76fb7a795fb460b78dc65'],
    arm64: ['ninja-winarm64.zip', 'e52f0bdef9dfb1003229dbd6508a508c4073fd017247002adc66e5e806cb0391']
  },
  git: {
    version: '2.56.1.2',
    base: `${releases}/git-for-windows/git/releases/download/v2.56.1.windows.2`,
    x64: ['Git-2.56.1.2-64-bit.exe', '4666c08263a3d9e2b2631cc27a4b4b4fac67ce9815470b8fe10219dc09bd8b1f'],
    arm64: ['Git-2.56.1.2-arm64.exe', '5ff5bb442ad5cfead030b4a3e490dc7e7d74b83f3a6b1ed85c8e66529c36cbff']
  },
  '7z': {
    version: '26.06',
    base: `${releases}/ip7z/7zip/releases/download/26.06`,
    x64: ['7z2606-x64.exe', '9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec'],
    arm64: ['7z2606-arm64.exe', '036a00d478ef81f4b4b85fb37b0f934d558341f3f51aa7d36d2a26454740e625']
  },
  winget: {
    version: '1.30.320',
    base: `${releases}/microsoft/winget-cli/releases/download/v1.30.320`,
    neutral: ['Microsoft.DesktopAppInstaller_8wekyb3d8bbwe.msixbundle',
      'b2e5161a4e767b18965712a709ddb1b9c01e277a315deb0e125637fa2e627a3c']
  },

  // InstallerUrl and InstallerSha256 from microsoft/winget-pkgs for
  // oss-winget.dtc, oss-winget.gperf and JernejSimoncic.Wget.
  dtc: {
    version: '1.6.1',
    base: `${ossPackages}/dtc/1.6.1`,
    x64: ['dtc-msys2-1.6.1-x86_64.zip', '7aac366f989fd2450d5e641e118734653ea29d0ddb7dbfa33521d57afe852ae3']
  },
  gperf: {
    version: '3.1',
    base: `${ossPackages}/gperf/3.1`,
    x64: ['gperf-3.1-win64_x64.zip', '5cf7adac20cdcc1ac2ca31816b0e2e261781d88c3d57049f7eae1fb85119f237']
  },
  wget: {
    version: '1.25.0',
    base: 'https://eternallybored.org/misc/wget/1.25.0/64',
    x64: ['wget.exe', '28068376aab98ff7747ae1792fcb902aadbadc3ef25ca0422724387984cbcd5d']
  }
};

// Official .exe installers from python.org, verified against InstallerSha256 in
// microsoft/winget-pkgs/manifests/p/Python/Python/3/<minor>/<version>/.
const python = new Map([
  ['3.13', {
    version: '3.13.17',
    x64: '5da012101ba2e17113a9a1cd901e9ce1441086f2b7ecb5de06ec94163899a190',
    arm64: '3089a1977c32b26f5078e5a7d0285b7a861b8c96250c5dac3b6af59fbe9e9a75'
  }],
  ['3.14', {
    version: '3.14.11',
    x64: '6151191bc5710e215e92edd214056313415330105e563c8028b78054539dabae',
    arm64: '8cdefcf24ce2315a4c36d39a635fa89662d361abcf8a4f9409b45643d5e2742e'
  }],
  ['3.12', {
    version: '3.12.10',
    x64: '67b5635e80ea51072b87941312d00ec8927c4db9ba18938f7ad2d27b328b95fb',
    arm64: '377ac8fd478987940088e879441e702a71b53164d2a1e6f1d51ff77a7e470258'
  }]
]);

function pythonVersions(arch = process.arch) {
  if (arch !== 'x64' && arch !== 'arm64') return [];
  return [...python.keys()].filter(key => python.get(key)[arch]);
}

function windowsDownload(name, arch = process.arch, version = '3.13') {
  if (arch !== 'x64' && arch !== 'arm64') return;
  if (name === 'python') {
    const release = python.get(version);
    if (!release?.[arch]) return;
    const filename = 'python-' + release.version + (arch === 'x64' ? '-amd64.exe' : '-arm64.exe');
    const url = 'https://www.python.org/ftp/python/' + release.version + '/' + filename;
    return {url, filename, sha256: release[arch], version: release.version};
  }
  if (typeof name !== 'string' || !Object.hasOwn(packages, name)) return;
  const tool = packages[name];
  const asset = tool[arch] || tool.neutral;
  if (!asset) return;
  const [filename, sha256] = asset;
  return {url: tool.base + '/' + filename, filename, sha256, version: tool.version};
}

module.exports = {windowsDownload, pythonVersions};
