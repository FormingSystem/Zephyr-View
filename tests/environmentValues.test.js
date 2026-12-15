'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {environmentRows, hostEnvironment} = require('../extension/environmentValues');

function rows(cacheStatus, cache, environment, origins = {}) {
  const state = {setup: {cacheStatus}, target: {cache: new Map(cache)}, locations: {origins}};
  return new Map(environmentRows(state, environment, 'win32').map(row => [row.name, row]));
}

test('Windows compares paths using native separators and preserves literal option values', () => {
  const env = hostEnvironment({zephyr_base: 'C:/sdk/zephyr', CMake_Build_Type: 'Debug', CMAKE_BUILD_PARALLEL_LEVEL: '08'}, 'win32');
  const fields = rows('current', [
    ['ZEPHYR_BASE', 'c:\\SDK\\zephyr'], ['CMAKE_BUILD_TYPE', 'debug'], ['CMAKE_BUILD_PARALLEL_LEVEL', '8']
  ], env, {ZEPHYR_BASE: 'workspace'});
  assert.equal(fields.get('ZEPHYR_BASE').matches, true);
  assert.equal(fields.get('ZEPHYR_BASE').source, 'workspace');
  assert.equal(fields.get('CMAKE_BUILD_TYPE').matches, false);
  assert.equal(fields.get('CMAKE_BUILD_PARALLEL_LEVEL').matches, false);
  assert.equal(hostEnvironment({zephyr_base: '/tmp/zephyr'}, 'linux').ZEPHYR_BASE, undefined);
});

test('unset, empty and cache-only values remain distinct and belong to the selected target', () => {
  const cache = [['CACHED_BOARD', 'qemu_cortex_m3'], ['DTC_OVERLAY_FILE', '']];
  const env = {CONF_FILE: '', PRIVATE_FIXTURE_SETTING: 'unrelated host value'};
  const current = rows('current', cache, env);
  assert.equal(current.get('BOARD').value, undefined);
  assert.equal(current.get('BOARD').cached, 'qemu_cortex_m3');
  assert.equal(current.get('DTC_OVERLAY_FILE').cached, '');
  assert.equal(current.get('CONF_FILE').value, '');
  assert.equal(current.has('PRIVATE_FIXTURE_SETTING'), false);
  for (const status of ['absent', 'unknown', 'conflict']) {
    assert.equal(rows(status, cache, env).get('BOARD').cached, undefined);
  }
});

test('only the selected vendor path and previous workspace choices get directory controls', () => {
  const paths = {
    armclang:'ARMCLANG', arcmwdt:'ARCMWDT', iar:'IAR', gnuarmemb:'GNUARMEMB', 'host/llvm':'LLVM',
    oneApi:'ONEAPI', hexagon:'HEXAGON', tricore:'TRICORE', xc32:'XC32', xcc:'XTENSA', 'xt-clang':'XTENSA', 'cross-compile':'CROSS_COMPILE'
  };
  for (const [variant, prefix] of Object.entries(paths)) {
    const key = prefix + '_TOOLCHAIN_PATH';
    const env = hostEnvironment({ZEPHYR_TOOLCHAIN_VARIANT:variant, [key.toLowerCase()]:'C:\\Vendor SDK'},'win32');
    const fields = rows('current', [['ZEPHYR_TOOLCHAIN_VARIANT','host'], [key,'c:/Vendor SDK']],env);
    assert.deepEqual([...fields.values()].filter(f=>f.toolchainDirectory).map(f=>f.name), [key]);
    assert.equal(fields.get(key).matches,true);
  }
  const env = {ZEPHYR_TOOLCHAIN_VARIANT:'zephyr/llvm',IAR_TOOLCHAIN_PATH:'C:/iar',OTHER_TOOLCHAIN_PATH:'private'};
  const fields = rows('current', [], env, {IAR_TOOLCHAIN_PATH:'override'});
  assert.equal(fields.get('IAR_TOOLCHAIN_PATH').toolchainDirectory,'saved');
  assert.ok(!fields.has('LLVM_TOOLCHAIN_PATH') && !fields.has('OTHER_TOOLCHAIN_PATH'));
  const cache = [['ZEPHYR_TOOLCHAIN_VARIANT','host'],['TOOLCHAIN_VARIANT_COMPILER','llvm']];
  assert.equal(rows('current',cache,{}).get('LLVM_TOOLCHAIN_PATH').toolchainDirectory,'active');
  assert.equal(rows('conflict',cache,{}).has('LLVM_TOOLCHAIN_PATH'),false);
  const one = rows('absent',[],{ZEPHYR_TOOLCHAIN_VARIANT:'oneApi',ONEAPI_ROOT:'local'});
  assert.equal(one.get('ONEAPI_TOOLCHAIN_PATH').oneApiRootSet,true);
  assert.equal(one.has('ONEAPI_ROOT'),false);
});
