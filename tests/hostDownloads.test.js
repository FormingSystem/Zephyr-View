'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {hostDownload,pythonSeries} = require('../extension/hostDownloads');

test('downloads are pinned to the host and never substitute another architecture',()=>{
  for(const platform of ['linux','darwin','win32']) {
    for(const tool of ['cmake','ninja']) {
      for(const arch of ['x64','arm64']) {
        const asset=hostDownload(tool,undefined,platform,arch);
        assert.match(asset.sha256,/^[a-f0-9]{64}$/);
        assert.ok(asset.url.startsWith('https://') && asset.url.endsWith('/'+asset.filename));
      }
      assert.equal(hostDownload(tool,undefined,platform,'ia32'),undefined);
    }
  }
  assert.equal(hostDownload('winget',undefined,'darwin','x64'),undefined);
  assert.equal(hostDownload('unknown',undefined,'linux','x64'),undefined);
});

test('Python series are selected by checkout minimum, including patch levels',()=>{
  for(const platform of ['darwin','win32']){
    assert.deepEqual(pythonSeries('3.12.11','x64',platform),['3.13','3.14']);
    assert.deepEqual(pythonSeries('3.14','arm64',platform),['3.14']);
    assert.deepEqual(pythonSeries('3.15','x64',platform),[]);
  }
  assert.deepEqual(pythonSeries('3.12','x64','linux'),[]);
  assert.match(hostDownload('python','3.13','darwin','arm64').filename,/macos11\.pkg$/);
  assert.equal(hostDownload('python','3.14','win32','x64').version.split('.').slice(0,2).join('.'),'3.14');
});
