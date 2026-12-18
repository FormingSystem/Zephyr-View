'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const {test} = require('node:test');

const root = 'C:\\Users\\Test User\\AppData\\Local';
const alias = root + '\\Microsoft\\WindowsApps\\winget.exe';

function windowsHost(t) {
  const originalRoot = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = root;
  t.after(() => {
    if (originalRoot === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = originalRoot;
  });
  const calls = [];
  const status = {stdout:'v1.30.320\r\n', error:null};
  function execFile(file, args, options, done) {
    calls.push({file, args, options});
    done(status.error, {stdout:status.stdout, stderr:''});
  }
  t.mock.method(fs, 'access', async () => {});
  t.mock.method(fs, 'stat', async () => { throw Object.assign(Error('denied'), {code:'EACCES'}); });
  const original = Module._load;
  const source = require.resolve('../extension/hostExecutables');
  delete require.cache[source];
  try {
    Module._load = function(name, ...rest) {
      return name === 'node:child_process' ? {execFile} : original.call(this, name, ...rest);
    };
    const {findProgram} = require(source);
    const find = (env = {LOCALAPPDATA:root}) => findProgram('winget', {platform:'win32', env});
    return {calls, status, find};
  } finally {
    Module._load = original;
    delete require.cache[source];
  }
}

test('the WinGet execution alias can run even when stat denies access', async t => {
  const {calls, find} = windowsHost(t);
  assert.deepEqual(await Promise.all([find(), find()]), [alias, alias]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, alias);
  assert.deepEqual(calls[0].args, ['--version']);
  assert.equal(calls[0].options.windowsHide, true);
  assert.ok(calls[0].options.timeout > 0 && calls[0].options.timeout <= 3000);
  assert.ok(calls[0].options.maxBuffer <= 8192);
});

test('a broken WinGet alias is rechecked after recovery and lookalikes never launch', async t => {
  const {calls, status, find} = windowsHost(t);
  const other = 'D:\\workspace';
  assert.equal(await find({Path:other + '\\bin', LOCALAPPDATA:other}), undefined);
  assert.equal(calls.length, 0);
  status.stdout = 'Windows Package Manager help';
  assert.equal(await find(), undefined);
  status.error = Error('timeout');
  status.stdout = 'v1.30.320';
  assert.equal(await find(), undefined);
  status.error = null;
  assert.equal(await find(), alias);
});
