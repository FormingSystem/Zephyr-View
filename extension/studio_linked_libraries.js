'use strict';

const {resolve_uri}=require('./sourceHeaderDiscovery');
const basename=path=>path.replaceAll('\\','/').split('/').pop();

/** GNU ld records which input requested an archive symbol and which text sections survived linking. */
function archive_references(text) {
  const requests=new Map(),definitions=new Map();
  let phase,provider,section,object;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('Archive member included to satisfy reference')) {phase='requests';continue;}
    if (line.trim()==='Linker script and memory map') {phase='image';continue;}
    if (phase==='requests') {
      if (!line.trim()) {provider=undefined;continue;}
      const member=/^(\S.*?\.a\([^()]+\))\s*(.*)$/.exec(line);
      if (member) provider=member[1];
      else if (!/^\s/.test(line)) {phase=undefined;continue;}
      const reason=(member?member[2]:line).trim();
      const ref=/^(.+\.(?:o|obj)\)?)\s+\(([A-Za-z_]\w*)\)$/.exec(reason);
      if (provider && ref) {
        const caller=ref[1].replace(/^.*\.a\((.*)\)$/,'$1');
        if (!requests.has(ref[2])) requests.set(ref[2],[]);
        requests.get(ref[2]).push({provider,caller:basename(caller).replace(/\.(o|obj)$/,'')});
        provider=undefined;
      }
      continue;
    }
    if (phase!=='image') continue;
    if (!/^\s/.test(line) || /^\s+\./.test(line)) {
      section=/^ \.text(?:\.|\s|$)/.test(line);object=undefined;
    }
    if (!section) continue;
    const input=/\b0x[\da-f]+\s+0x([\da-f]+)\s+(.+\.(?:o|obj)\)?)(?:\s*)$/i.exec(line);
    if (input) {object=parseInt(input[1],16)>0?input[2]:undefined;continue;}
    const symbol=/^\s+0x[\da-f]+\s+([A-Za-z_]\w*)\s*$/i.exec(line);
    if (object && symbol && requests.has(symbol[1])) {
      if (!definitions.has(symbol[1])) definitions.set(symbol[1],new Set());
      definitions.get(symbol[1]).add(object);
    }
  }
  const result=new Map();
  for (const [symbol,refs] of requests) {
    const providers=definitions.get(symbol);
    if (providers?.size!==1) continue;
    for (const {provider,caller} of refs) {
      if (!providers.has(provider)) continue;
      const member=/^(.*\.a)\(([^()]+)\)$/.exec(provider);
      result.set(JSON.stringify([caller,symbol]),basename(member[1])+'('+basename(member[2])+')');
    }
  }
  return result;
}

async function linked_archive_symbols(api,build) {
  if (!build) return;
  try {
    const bytes=await api.workspace.fs.readFile(resolve_uri(build,'zephyr/zephyr.map'));
    return archive_references(Buffer.from(bytes).toString('utf8'));
  } catch {return undefined;}
}

function attach_linked_archives(functions,symbols,files) {
  if (!symbols?.size) return;
  // Archive tables often retain only the object basename. Never guess between same-named source files.
  const owners=new Map();
  for (const file of files || functions) {
    if (file.inBuild===false) continue;
    const name=basename(file.path);
    if (!owners.has(name)) owners.set(name,file.uri);
    else if (owners.get(name)!==file.uri) owners.set(name,undefined);
  }
  for (const fn of functions) {
    const name=basename(fn.path);
    if (owners.get(name)!==fn.uri) continue;
    for (const site of fn.calls) {
      if (!site.lookup || site.direction!=='call' || site.targets?.length || site.shadowed) continue;
      const archive=symbols.get(JSON.stringify([name,site.name]));
      if (archive) site.linkedArchive=archive;
    }
  }
}

module.exports={archive_references,linked_archive_symbols,attach_linked_archives};
