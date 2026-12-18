'use strict';

const {command_args,resolve_uri,uri_key}=require('./sourceHeaderDiscovery');
const {cacheEntries}=require('./cmake_cache');
const {header_guard}=require('./sourcePreprocessor');
const {mask}=require('./threadSource');

const auto_paths=['zephyr/include/generated/zephyr/autoconf.h','zephyr/include/generated/autoconf.h'];
const empty=()=>({macros:new Map(),completeConfig:false});

// Zephyr's second -imacros header fixes integer ABI spellings. Accept only its
// bounded set of writes, never a same-named file containing e.g. another include.
function stdint_writes(text) {
  if (text.length>65536 || /\\|\?\?|%:|_Pragma\b/.test(text)) return;
  let incomplete=false;
  const syntax=mask(text.replace(/\r(?!\n)/g,'\n'),()=>{incomplete=true;});
  const guard=header_guard(syntax);
  if (incomplete || guard!=='ZEPHYR_INCLUDE_TOOLCHAIN_ZEPHYR_STDINT_H_') return;
  const writes=new Set([guard]);
  for (const line of syntax.trim().split(/\r?\n/).slice(1)) {
    const row=line.trim();
    if (!row || /^#\s*(?:if|endif|error)\b/.test(row)) continue;
    const name=/^#\s*(?:define|undef)\s+(\w+)(?=[\s(]|$)/.exec(row)?.[1];
    if (name===guard) continue;
    if (!/^__U?INT(?:(?:(?:_(?:FAST|LEAST))?(?:32|64)|PTR)_TYPE__|(?:32|64)_C)$/.test(name)) return;
    writes.add(name);
  }
  if (writes.has('__INT32_TYPE__')) return writes;
}

async function stdint_header(workspace,build) {
  if (!workspace.isTrusted) return;
  let header;
  try {
    const bytes=await workspace.fs.readFile(resolve_uri(build,'CMakeCache.txt'));
    const base=cacheEntries(Buffer.from(bytes).toString('utf8')).cache.get('ZEPHYR_BASE');
    if (!/^(?:\/(?!\/)|[a-z]:[\\/])/i.test(base)) return;
    const uri=resolve_uri(resolve_uri(build,base),'include/zephyr/toolchain/zephyr_stdint.h');
    if (!uri || !workspace.getWorkspaceFolder?.(uri)) return;
    header={key:uri_key(uri)};
    if (workspace.textDocuments?.some(doc=>doc.isDirty && !doc.isClosed && uri_key(doc.uri)===header.key)) return header;
    header.writes=stdint_writes(Buffer.from(await workspace.fs.readFile(uri)).toString('utf8'));
  } catch { /* Keep watching a missing header without assuming anything about its writes. */ }
  return header;
}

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
    if (macros.size) {
      const header=name.endsWith('.h')?uri_key(uri):undefined;
      const stdint=header && await stdint_header(api.workspace,build);
      return {macros,completeConfig:true,header,stdint};
    }
  }
  return empty();
}

function translation_macros(entry,build,config) {
  const dir=resolve_uri(build,entry.directory);
  const windows=/^\/[a-z]:\//i.test(dir.path) || !!(dir.scheme==='file' && dir.authority);
  const args=entry.arguments || command_args(entry.command,windows);
  const flags=new Map();
  let forced=false,usesStdint=false;
  for (let i=0;i<args.length;i++) {
    const arg=args[i];
    if (typeof arg!=='string' || arg.startsWith('@') || arg.startsWith('-Wp,') || arg==='-Xpreprocessor' || arg.startsWith('-include-')) return empty();
    const header=/^(-imacros|-include(?!-)|\/FI)(.*)$/.exec(arg);
    if (header) {
      const filename=header[2] || args[++i];
      const uri=typeof filename==='string' && resolve_uri(dir,filename);
      if (!uri || !config.completeConfig) return empty();
      if (header[1]==='-imacros' && config.stdint?.writes && config.stdint.key===uri_key(uri)) {
        usesStdint=true;
        continue;
      }
      const isImageHeader=config.header?config.header===uri_key(uri):auto_paths.some(name=>uri_key(resolve_uri(build,name))===uri_key(uri));
      // Another forced header may define, replace, or undefine any command-line or image macro.
      if (!isImageHeader) return empty();
      forced=true;
      continue;
    }
    // POSIX paths such as /Users/... can name the compiler, a source or
    // another option's operand. A slash after '=' is valid in /DNAME=/path.
    if (!windows && /^\/[DU][^=/]*\//.test(arg)) continue;
    const option=/^[-/]([DU])(.*)$/.exec(arg);
    if (!option) continue;
    const raw=option[2] || args[++i],match=typeof raw==='string' && /^([A-Za-z_]\w*)(\([^)]*\))?(?:=(.*))?$/.exec(raw);
    if (!match) return empty();
    flags.set(match[1],option[1]==='U'?null:match[2]?true:match[3]??'1');
  }
  if (!forced) return usesStdint?empty():{macros:flags,completeConfig:false};
  if (usesStdint) for (const name of config.stdint.writes) flags.delete(name);
  // GNU preprocessors apply -D/-U before forced macro headers. A disabled Kconfig
  // symbol contributes no #define to autoconf.h, so an earlier -D survives.
  for (const [name,value] of config.macros) {
    if (value!==null || !flags.has(name)) flags.set(name,value);
  }
  return {macros:flags,completeConfig:true};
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
