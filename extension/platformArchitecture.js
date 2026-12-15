'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const yaml = require('js-yaml');
const {platformDescriptors, probeCompilerPath} = require('./toolchainDiscoveryCache');

function platformTarget(identifier, board) {
  if (typeof identifier !== 'string') return;
  const match = /^([^@/]+)(?:@([^@/]+))?(?:\/([^@]+))?$/.exec(identifier);
  if (!match) return;
  const [, name, revision, qualifiers = ''] = match;
  const parts = qualifiers.split('/');
  if (name !== board.name || (revision && !board.revisions?.includes(revision))) return;
  if (!board.socs.length && !board.qualifiers?.length && !revision && !qualifiers) return name;
  if (!parts[0] && board.socs.length === 1) parts[0] = board.socs[0];
  if (board.qualifiers && !board.qualifiers.includes(parts.join('/'))) return;
  const effective = revision || board.defaultRevision;
  return [name + (effective ? '@' + effective : ''), ...parts].join('/');
}

// Only file-local facts are reusable. A board's revision, SoC and root
// priority can change between two requests for the same descriptor.
async function architectureFields(file) {
  const data = yaml.load(await fs.readFile(file, 'utf8'), {schema: yaml.FAILSAFE_SCHEMA});
  if (!data) return;
  const variants = [];
  for (const [target, variant] of Object.entries(data.variants || {})) {
    if (typeof variant?.arch === 'string') variants.push([target, variant.arch]);
  }
  const identifier = typeof data.identifier === 'string' ? data.identifier : undefined;
  const arch = typeof data.arch === 'string' ? data.arch : undefined;
  return {identifier, arch, variants};
}

function readDescriptor(file) {
  // Windows drive letters are insensitive but a mounted directory may distinguish case.
  const source = process.platform === 'win32'
    ? path.resolve(file).replace(/^[a-z]:/, drive => drive.toUpperCase()) : path.resolve(file);
  return probeCompilerPath('platform', source, async () => {
    try {
      const info = await fs.stat(source, {bigint: true});
      // Oversized descriptors may share an active read but never occupy the cache.
      if (info.size > 64n * 1024n) return await architectureFields(source);
      const signature = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String);
      const version = JSON.stringify([source, ...signature]);
      return await platformDescriptors.read(version, () => architectureFields(source), Boolean);
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof yaml.YAMLException) return undefined;
      throw error;
    }
  });
}

/** Twister applies defaults from the primary board directory and variants from all board roots. */
async function readPlatformArchitectures(board) {
  const platforms = await Promise.all(board.directories.map(dir => readDescriptor(path.join(dir, 'twister.yaml'))));
  const overrides = new Map();
  function remember(identifier, arch) {
    const target = platformTarget(identifier, board);
    if (target && typeof arch === 'string') {
      overrides.set(target, overrides.has(target) && overrides.get(target) !== arch ? undefined : arch);
    }
  }
  const defaults = platforms[0];
  if (defaults) {
    for (const descriptor of platforms) {
      for (const [target, arch] of descriptor?.variants || []) remember(target, arch);
    }
  } else {
    for (const [index, dir] of board.directories.entries()) {
      const entries = await fs.readdir(dir, {withFileTypes: true});
      const files = entries.filter(file => file.isFile() && file.name.endsWith('.yaml'));
      const descriptors = await Promise.all(files.map(file =>
        file.name === 'twister.yaml' ? platforms[index] : readDescriptor(path.join(dir, file.name))));
      for (const data of descriptors) {
        remember(data?.identifier, data?.arch);
      }
    }
  }
  return identifier => {
    const target = platformTarget(identifier, board);
    if (target) return overrides.has(target) ? overrides.get(target) : defaults?.arch;
  };
}

module.exports = {platformTarget, readPlatformArchitectures};
