'use strict';

const {uri_key}=require('./sourceHeaderDiscovery');
const {has_cpp_service}=require('./studio_language_service');
const {source_macros}=require('./studio_build_macros');
const {build_branches}=require('./source_build_branches');

function inclusion(flow,file,text,rows) {
  if (!rows.some(row=>row.conditional)) return rows.map(()=>'active');
  const {macroEntries,macroBuild,imageMacros}=flow.catalog;
  const context=source_macros(macroEntries.get(uri_key(file.uri)),macroBuild,imageMacros);
  const {byLine}=build_branches(text,context);
  return rows.map(row=>byLine[row.line] || (row.conditional?'unknown':'active'));
}

// A direct call can have several lexical definitions in mutually exclusive
// branches of one file. Never choose between different files or unknown arms.
async function resolve_call(api,flow,source,call,current) {
  const targets=call.targets.map(id=>flow.locations.get(id));
  const file=targets[0]?.file;
  if (!source || !file || targets.some(loc=>loc?.file!==file || loc.row.kind!=='function' || loc.row.name!==call.name)) return;
  const {macroEntries,defines}=flow.catalog;
  if (defines?.has(call.name) || !macroEntries.has(uri_key(source.uri)) || !macroEntries.has(uri_key(file.uri))) return;
  const caller=await flow.indexed_text(source);
  if (!current() || caller===undefined || inclusion(flow,source,caller,[call])[0]!=='active') return;
  const text=source===file?caller:await flow.indexed_text(file);
  if (!current() || text===undefined) return;
  const states=inclusion(flow,file,text,targets.map(loc=>loc.row));
  const active=targets.filter((_,i)=>states[i]==='active');
  if (active.length!==1 || states.includes('unknown')) return;
  const {line,column}=active[0];
  return new api.Location(file.uri,new api.Range(line-1,column,line-1,column+call.name.length));
}

/** Use only the selected Studio's current build. No scans, compiler launches or
 * recursive language-service requests on hover, Ctrl+click or Go to Definition. */
function register_studio_definitions(api,panels,selected) {
  function owner(uri) {
    if (!api.workspace.isTrusted || has_cpp_service(api,uri)) return;
    const key=uri_key(uri);
    let match;
    for (const {flow} of panels.values()) {
      if (flow.disposed || flow.serial!==flow.revision || !flow.editorCalls?.has(key) ||
          uri_key(selected(flow.folder))!==uri_key(flow.application)) continue;
      if (match) return;
      match=flow;
    }
    return match;
  }

  const selector=['file','vscode-remote'].flatMap(scheme=>['c','cpp'].map(language=>({scheme,language})));
  return api.languages.registerDefinitionProvider(selector,{
    async provideDefinition(doc,position,token) {
      if (token.isCancellationRequested) return;
      const flow=owner(doc.uri);
      if (!flow) return;
      const key=uri_key(doc.uri),word=doc.getWordRangeAtPosition(position,/[A-Za-z_]\w*/);
      if (!word) return;
      const call=flow.editorCalls.get(key).find(site=>site.line===position.line+1 &&
        site.column===word.start.character && site.name===doc.getText(word));
      if (!call) return;
      const version=doc.version,revision=flow.revision;
      const current=()=>!token.isCancellationRequested && !doc.isClosed && doc.version===version &&
        flow.revision===revision && flow===owner(doc.uri);
      try {
        return await resolve_call(api,flow,flow.cache.get(key),call,current);
      } catch (error) {
        // The target may disappear between the filesystem watcher and this request.
        if (!['FileNotFound','FileNotADirectory','NoPermissions','ENOENT','ENOTDIR','EACCES'].includes(error.code)) throw error;
      }
    }
  });
}

module.exports={register_studio_definitions};
