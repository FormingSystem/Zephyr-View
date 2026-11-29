'use strict';

function cacheEntries(text) {
  const cache = new Map();
  const cacheTypes = new Map();
  const commandDefinitions = [];
  let commandLineHelp = false;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^#/][^:]*):(\w+)=(.*)$/.exec(line);
    if (match) {
      const [, name, type, value] = match;
      cache.set(name, value);
      cacheTypes.set(name, type);
      if (commandLineHelp || type === 'UNINITIALIZED') commandDefinitions.push(name);
    }
    commandLineHelp = line.startsWith('//No help, variable specified on the command line.');
  }
  return {cache, cacheTypes, commandDefinitions};
}

module.exports={cacheEntries};
