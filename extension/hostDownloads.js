'use strict';
const {windowsDownload,pythonVersions} = require('./windowsDownloads');
const {macPythonDownload,macPythonVersions} = require('./macPythonDownloads');

const assets = {
  ninja: {
    repository:'ninja-build/ninja',version:'1.13.2',
    darwin:['ninja-mac.zip','c99048673aa765960a99cf10c6ddb9f1fad506099ff0a0e137ad8960a88f321b'],
    linux_x64:['ninja-linux.zip','5749cbc4e668273514150a80e387a957f933c6ed3f5f11e03fb30955e2bbead6'],
    linux_arm64:['ninja-linux-aarch64.zip','fd2cacc8050a7f12a16a2e48f9e06fca5c14fc4c2bee2babb67b58be17a607fc']
  },
  cmake: {
    repository:'Kitware/CMake',version:'3.31.10',
    darwin:['cmake-3.31.10-macos-universal.dmg','dfb08721dccf5a2e0a368fd006c1a3ffb8c9e063229e24bc9d882585e4ef1068'],
    linux_x64:['cmake-3.31.10-linux-x86_64.tar.gz','3cb3dd247b6a1de2d0f4b20c6fd4326c9024e894cebc9dc8699758887e566ca7'],
    linux_arm64:['cmake-3.31.10-linux-aarch64.tar.gz','a343c6294f770742904e6a6792e0956b5ff8212abfb63cac99237de2e210fa0f']
  }
};

function pythonSeries(minimum = '3',arch = process.arch,platform = process.platform) {
  if(!['x64','arm64'].includes(arch))return [];
  const choices = platform==='darwin' ? macPythonVersions() : platform==='win32' ? pythonVersions(arch) : [];
  return choices.filter(series => {
    const {version} = hostDownload('python',series,platform,arch);
    return version.localeCompare(minimum,'en',{numeric:true}) >= 0;
  });
}

function hostDownload(name,series,platform = process.platform,arch = process.arch) {
  if (platform === 'win32') return windowsDownload(name,arch,series);
  if (platform === 'darwin' && name === 'python' && ['x64','arm64'].includes(arch))return macPythonDownload(series);
  if (!['x64','arm64'].includes(arch) || !['darwin','linux'].includes(platform) || !Object.hasOwn(assets,name)) return;
  const entry = assets[name];
  const [filename,sha256] = entry[platform === 'darwin' ? platform : platform+'_'+arch];
  const {version,repository} = entry;
  const url = 'https://github.com/'+repository+'/releases/download/v'+version+'/'+filename;
  return {url,filename,sha256,version};
}

module.exports = {hostDownload,pythonSeries};
