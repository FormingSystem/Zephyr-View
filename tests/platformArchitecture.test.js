'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {performance} = require('node:perf_hooks');
const test = require('node:test');
const {readPlatformArchitectures} = require('../extension/platformArchitecture');
const {clearToolchainDiscovery} = require('../extension/toolchainDiscoveryCache');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'board-arch-'));
  t.after(async () => {
    clearToolchainDiscovery();
    await fs.rm(root, {recursive: true, force: true});
  });
  const read = fs.readFile, reads = [];
  t.mock.method(fs, 'readFile', (file, ...args) => {
    reads.push(file);
    return read(file, ...args);
  });
  const board = {name: 'demo', socs: ['mcu'], directories: [root]};
  return {root, board, reads, file: path.join(root, 'twister.yaml')};
}

test('overlapping architecture queries share YAML reads but apply each board revision and root order', async t => {
  const {root, board, reads, file} = await fixture(t);
  const other = path.join(root, 'other board');
  await fs.mkdir(other);
  await fs.writeFile(file, 'arch: arm\nvariants:\n  demo@2/mcu/cpu:\n    arch: riscv\n');
  await fs.writeFile(path.join(other, 'twister.yaml'), 'arch: x86\n');
  const lookup = async (revision, directories) => {
    const architecture = await readPlatformArchitectures({...board, directories, revisions: ['1', '2'], defaultRevision: revision});
    return architecture('demo//cpu');
  };
  const alias = process.platform === 'win32' ? root.replace(/^[A-Z]:/, drive => drive.toLowerCase()) : root + '/.';
  for (let i = 0; i < 3; i++) {
    const results = await Promise.all([lookup('1', [root, other]), lookup('1', [other, root]), lookup('2', [alias])]);
    assert.deepEqual(results, ['arm', 'x86', 'riscv']);
  }
  assert.equal(reads.length, 2);
  await fs.writeFile(path.join(other, 'twister.yaml'), 'arch: x86\nvariants:\n  demo@2/mcu/cpu:\n    arch: arm\n');
  assert.equal(await lookup('2', [root, other]), undefined, 'a new conflicting override must suppress the recommendation');
  assert.equal(reads.length, 3);
  assert.equal(await lookup('2', [root]), 'riscv');
});

test('legacy directories discover added, replaced and removed descriptors while reusing unchanged siblings', async t => {
  const {root, board, reads, file} = await fixture(t);
  const legacy = path.join(root, 'cpu.yaml');
  const lookup = async () => (await readPlatformArchitectures(board))('demo//cpu');
  await fs.writeFile(path.join(root, 'radio.yaml'), 'identifier: demo/mcu/radio\narch: arm\n');
  assert.equal(await lookup(), undefined);
  await fs.writeFile(legacy, 'identifier: demo/mcu/cpu\narch: arm\n');
  assert.equal(await lookup(), 'arm');
  const replacement = path.join(root, 'replacement');
  await fs.writeFile(replacement, 'identifier: demo/mcu/cpu\narch: x86\n');
  await fs.rename(replacement, legacy);
  assert.equal(await lookup(), 'x86');
  await fs.unlink(legacy);
  assert.equal(await lookup(), undefined);
  await fs.writeFile(file, 'arch: riscv\n');
  assert.equal(await lookup(), 'riscv');
  await fs.unlink(file);
  assert.equal(await lookup(), undefined);
  assert.deepEqual(reads.map(name => path.basename(name)), ['radio.yaml', 'cpu.yaml', 'cpu.yaml', 'twister.yaml']);
});

test('manual refresh and expiry re-read metadata, oversized and malformed files never stay cached', async t => {
  const {board, reads, file} = await fixture(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const lookup = async () => (await readPlatformArchitectures(board))('demo//cpu');
  await fs.writeFile(file, 'arch: arm\n');
  assert.equal(await lookup(), 'arm');
  assert.equal(await lookup(), 'arm');
  now += 5100;
  assert.equal(await lookup(), 'arm');
  clearToolchainDiscovery();
  assert.equal(await lookup(), 'arm');
  assert.equal(reads.length, 3);
  await fs.writeFile(file, 'arch: x86\n#' + ' '.repeat(65536));
  assert.equal(await lookup(), 'x86');
  assert.equal(await lookup(), 'x86');
  assert.equal(reads.length, 5);
  await fs.writeFile(file, 'arch: [');
  assert.equal(await lookup(), undefined);
  assert.equal(await lookup(), undefined);
  assert.equal(reads.length, 7, 'parse invalid Twister metadata once per request and retry on the next');
  await fs.writeFile(file, 'arch: riscv\n');
  assert.equal(await lookup(), 'riscv');
});
