'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {queryWindowsPaths} = require('../extension/windowsHostPaths');

test('fresh machine and user PATH and registered tools survive a stale editor PATH', async () => {
  const before = process.env.PATH;
  const result = await queryWindowsPaths('C:\\Windows', async (exe,args,options) => {
    assert.match(exe,/^C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    assert.ok(args.includes('-NoProfile') && options.windowsHide && options.timeout);
    return {stdout:JSON.stringify({path:['"F:\\new bin"', '', 'F:\\new bin','..','C:foo',null],
      programs:{'7z':['F:\\7-Zip','\\relative'], python:['D:\\Python\\python.exe']}})};
  });
  assert.deepEqual(result.path,['F:\\new bin']);
  assert.deepEqual(result.programs['7z'],['F:\\7-Zip']);
  assert.deepEqual(result.programs.python,['D:\\Python\\python.exe']);
  assert.equal(before,process.env.PATH);
  assert.deepEqual(await queryWindowsPaths('C:\\Windows',async()=>{throw Error('not allowed');}),{});
});
