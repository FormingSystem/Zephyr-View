'use strict';

const {ProbeCache} = require('./probeCache');

const singleBoards = new ProbeCache(16, 5000);
const registeredSdks = new ProbeCache(4, 5000);
const westModuleDiscovery = new ProbeCache(16, 5000);
const compilerDirectories = new ProbeCache(128, 5000);
const toolchainDeclarations = new ProbeCache(128, 5000);
const toolchainFamilies = new ProbeCache(32, 5000);
const sdkConstraints = new ProbeCache(16, 5000);
const sdkTargetRules = new ProbeCache(16, 5000);
const platformDescriptors = new ProbeCache(128, 5000);
const compilerImages = new ProbeCache(128, 5000);
const compilerProbes = new ProbeCache(128, 0);
const buildArchitectures = new ProbeCache(16, 5000);

// Share only unfinished I/O. A subsequent refresh must see a newly created
// bin directory or a replaced compiler even if the cached names are unchanged.
function probeCompilerPath(kind, file, load) {
  return compilerProbes.read(kind + ':' + file, load, () => false);
}

function clearToolchainDiscovery() {
  const caches = [singleBoards, registeredSdks, compilerDirectories, compilerProbes, toolchainDeclarations,
    westModuleDiscovery, platformDescriptors, buildArchitectures, compilerImages, toolchainFamilies, sdkConstraints, sdkTargetRules];
  for (const cache of caches) cache.clear();
}

module.exports = {singleBoards, registeredSdks, compilerDirectories, toolchainDeclarations, probeCompilerPath, westModuleDiscovery,
  platformDescriptors, buildArchitectures, compilerImages, toolchainFamilies, sdkConstraints, sdkTargetRules, clearToolchainDiscovery};
