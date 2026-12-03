'use strict';

const {command_args,resolve_uri,uri_key}=require('./sourceHeaderDiscovery');

const auto_paths=['zephyr/include/generated/zephyr/autoconf.h','zephyr/include/generated/autoconf.h'];
const empty=()=>({macros:new Map(),completeConfig:false});

/** Read the generated image inputs from disk. Editor changes to prj.conf take effect after configuration. */
async function image_macros(api,build) {
  if (!build) return empty();
  for (const name of [...auto_paths,'zephyr/.config']) {
    const uri=resolve_uri(build,name);
    let text;
    try {text=Buffer.from(await api.workspace.fs.readFile(uri)).toString('utf8');} catch {continue;}
    const macros=new Map();
    if (name.endsWith('.h')) {
      for (const row of text.matchAll(/^[ \t]*#[ \t]*define[ \t]+(CONFIG_\w+)(?:[ \t]+([^\r\n]*))?\r?$/gm)) macros.set(row[1],(row[2] || '').trim());
    } else {
      for (const row of text.matchAll(/^(?:# (CONFIG_\w+) is not set|(CONFIG_\w+)=(.*))\r?$/gm)) {
        const value=row[3]?.trim();
        if (value==='m') macros.set(row[2]+'_MODULE','1');
        else macros.set(row[1] || row[2],row[1] || value==='n'?null:value==='y'?'1':value);
      }
    }
    // A missing, truncated-to-zero or non-Kconfig file cannot prove a symbol absent.
    if (macros.size) return {macros,completeConfig:true,header:name.endsWith('.h')?uri_key(uri):undefined};
  }
  return empty();
}

function translation_macros(entry,build,config) {
  const dir=resolve_uri(build,entry.directory);
  const windows=/^\/[a-z]:\//i.test(dir.path) || !!(dir.scheme==='file' && dir.authority);
  const args=entry.arguments || command_args(entry.command,windows);
  const flags=new Map();
  let forced=false;
  for (let i=0;i<args.length;i++) {
    const arg=args[i];
    if (typeof arg!=='string' || arg.startsWith('@') || arg.startsWith('-Wp,') || arg==='-Xpreprocessor') return empty();
    const header=/^(-imacros|-include(?!-)|\/FI)(.*)$/.exec(arg);
    if (header) {
      const filename=header[2] || args[++i];
      const uri=typeof filename==='string' && resolve_uri(dir,filename);
      if (uri && (config.header===uri_key(uri) || !config.header && auto_paths.some(name=>uri_key(resolve_uri(build,name))===uri_key(uri)))) forced=true;
      else if (/(?:^|[/\\])autoconf\.h$/i.test(filename || '')) return empty();
      continue;
    }
    const option=/^[-/]([DU])(.*)$/.exec(arg);
    if (!option) continue;
    const raw=option[2] || args[++i],match=typeof raw==='string' && /^([A-Za-z_]\w*)(\([^)]*\))?(?:=(.*))?$/.exec(raw);
    if (!match) return empty();
    flags.set(match[1],option[1]==='U'?null:match[2]?true:match[3]??'1');
  }
  // GNU preprocessors apply -D/-U in order, before forced macro headers.
  const macros=new Map(forced?[...flags,...config.macros]:[...config.macros,...flags]);
  return {macros,completeConfig:config.completeConfig};
}

/** Keep only facts shared by all compilation commands for the same source path. */
function source_macros(entries,build,config) {
  if (!entries?.length) return config || empty();
  const contexts=entries.map(entry=>translation_macros(entry,build,config || empty()));
  if (contexts.length===1) return contexts[0];
  const macros=new Map(),names=new Set(contexts.flatMap(ctx=>[...ctx.macros.keys()]));
  let completeConfig=contexts.every(ctx=>ctx.completeConfig);
  for (const name of names) {
    const isConfig=name.startsWith('CONFIG_');
    const values=contexts.map(ctx=>ctx.macros.has(name)?ctx.macros.get(name):isConfig && ctx.completeConfig?null:undefined);
    if (values[0]!==undefined && values.every(v=>v===values[0])) macros.set(name,values[0]);
    else if (values.every(v=>v!==null && v!==undefined)) macros.set(name,true);
    else if (isConfig) completeConfig=false;
  }
  return {macros,completeConfig};
}

module.exports={image_macros,source_macros};
