'use strict';

const {win32} = require('node:path');

const literalVariables = new Set([
  'ZEPHYR_TOOLCHAIN_VARIANT', 'BOARD', 'SHIELD', 'CMAKE_GENERATOR', 'CMAKE_BUILD_TYPE',
  'CMAKE_BUILD_PARALLEL_LEVEL', 'FILE_SUFFIX', 'SNIPPET'
]);

// Keep vendor installation directories separate from the root containing
// cmake/toolchain. In particular, zephyr/llvm uses the Zephyr SDK directory.
const variantPaths = new Map([
  ['armclang', 'ARMCLANG_TOOLCHAIN_PATH'],
  ['arcmwdt', 'ARCMWDT_TOOLCHAIN_PATH'],
  ['cross-compile', 'CROSS_COMPILE_TOOLCHAIN_PATH'],
  ['gnuarmemb', 'GNUARMEMB_TOOLCHAIN_PATH'],
  ['hexagon', 'HEXAGON_TOOLCHAIN_PATH'],
  ['host/llvm', 'LLVM_TOOLCHAIN_PATH'],
  ['llvm', 'LLVM_TOOLCHAIN_PATH'],
  ['iar', 'IAR_TOOLCHAIN_PATH'],
  ['oneApi', 'ONEAPI_TOOLCHAIN_PATH'],
  ['tricore', 'TRICORE_TOOLCHAIN_PATH'],
  ['xc32', 'XC32_TOOLCHAIN_PATH'],
  ['xcc', 'XTENSA_TOOLCHAIN_PATH'],
  ['xt-clang', 'XTENSA_TOOLCHAIN_PATH']
]);
const compilerPaths = new Set(variantPaths.values());
const toolchainDirectories = Object.freeze(['TOOLCHAIN_ROOT', ...compilerPaths]);

// The webview receives only named build inputs. The task still inherits the full host environment.
const names = [
  'ZEPHYR_BASE', 'ZEPHYR_TOOLCHAIN_VARIANT', 'ZEPHYR_SDK_INSTALL_DIR', 'CROSS_COMPILE',
  'BOARD', 'BOARD_ROOT', 'SOC_ROOT', 'ARCH_ROOT', 'DTS_ROOT', 'SHIELD',
  ...toolchainDirectories,
  'ZEPHYR_MODULES', 'EXTRA_ZEPHYR_MODULES', 'ZEPHYR_EXTRA_MODULES',
  'VIRTUAL_ENV', 'WEST_PYTHON', 'CMAKE_GENERATOR', 'CMAKE_BUILD_TYPE', 'CMAKE_BUILD_PARALLEL_LEVEL',
  'CMAKE_PREFIX_PATH', 'CMAKE_TOOLCHAIN_FILE',
  'CONF_FILE', 'EXTRA_CONF_FILE', 'DTC_OVERLAY_FILE', 'EXTRA_DTC_OVERLAY_FILE',
  'APPLICATION_CONFIG_DIR', 'FILE_SUFFIX', 'ZEPHYR_BOARD_ALIASES', 'DTS_SOURCE', 'SNIPPET'
];

const canonical = new Set(names);

function hostEnvironment(input, platform = process.platform) {
  const env = {...input};
  if (platform !== 'win32') return env;
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === key || !canonical.has(upper)) continue;
    if (!Object.hasOwn(env, upper)) env[upper] = env[key];
    delete env[key];
  }
  return env;
}

function comparable(name, value, platform) {
  if (platform !== 'win32' || !value || literalVariables.has(name)) return value;
  return value.split(';').map(part => part && win32.normalize(part).toLowerCase()).join(';');
}

function toolchainDirectory(variant) {
  return variantPaths.get(variant);
}

// FindHostTools splits e.g. zephyr/llvm into two cache entries. A cache-only
// environment suggestion must round-trip the family, never just "zephyr".
function compilerVariant(variant, family) {
  const literal = value => value && /^[\w.+-]+$/.test(value) && !/(?:^|-)NOTFOUND$/.test(value);
  if (!literal(variant) || !literal(family) || family === 'default') return;
  return variant + '/' + family;
}

function qualifiedVariant(cache) {
  const value=compilerVariant(cache?.get('ZEPHYR_TOOLCHAIN_VARIANT'),cache?.get('TOOLCHAIN_VARIANT_COMPILER'));
  if (value) return {value, source: 'ZEPHYR_TOOLCHAIN_VARIANT + TOOLCHAIN_VARIANT_COMPILER'};
}

function environmentRows(state, taskEnvironment, platform = process.platform) {
  const cache = state.setup?.cacheStatus === 'current' ? state.target.cache : undefined;
  const configured = cache?.get('ZEPHYR_TOOLCHAIN_VARIANT');
  const qualified = qualifiedVariant(cache);
  const variant = taskEnvironment.ZEPHYR_TOOLCHAIN_VARIANT ||
    (configured === 'host' && qualified ? qualified.value : configured);
  const active = toolchainDirectory(variant);
  const fields = [];
  for (const name of names) {
    const value = taskEnvironment[name];
    const split = name === 'ZEPHYR_TOOLCHAIN_VARIANT' && qualified;
    const cacheKey = split ? split.source : name === 'BOARD' && cache?.has('CACHED_BOARD') ? 'CACHED_BOARD' : name;
    const cached = split ? split.value : cache?.get(cacheKey);
    const source = state.locations?.origins[name] || state.environmentOrigins?.[name] || 'host';
    const matches = cached !== undefined && value !== undefined &&
      comparable(name, value, platform) === comparable(name, cached, platform);
    const field = {name, value, source, cacheKey, cached, matches};
    if (compilerPaths.has(name)) {
      if (name === active) field.toolchainDirectory = 'active';
      else if (source === 'override') field.toolchainDirectory = 'saved';
      else if (value === undefined && cached === undefined) continue;
      if (name === 'ONEAPI_TOOLCHAIN_PATH' && taskEnvironment.ONEAPI_ROOT !== undefined) {
        field.oneApiRootSet = true;
      }
    }
    fields.push(field);
  }
  return fields;
}

module.exports = {hostEnvironment, environmentRows, toolchainDirectories, toolchainDirectory, compilerVariant, qualifiedVariant};
