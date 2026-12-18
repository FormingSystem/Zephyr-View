'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {hostBinDirectories} = require('./hostExecutables');
const {readBoards} = require('./boardCatalog');
const {platformTarget, readPlatformArchitectures} = require('./platformArchitecture');
const {hasCurrentBuild} = require('./target');
const {compilerDirectories,compilerImages,toolchainDeclarations,buildArchitectures,sdkConstraints,sdkTargetRules,toolchainFamilies,probeCompilerPath} = require('./toolchainDiscoveryCache');

const unavailable = error=>['ENOENT','ENOTDIR','EACCES','EPERM','EISDIR'].includes(error.code);

async function text(file) {
  try {return await fs.readFile(file, 'utf8');}
  catch (error) {if (unavailable(error)) return ''; throw error;}
}

function fileVersion(file,info) {
  return JSON.stringify([file,...[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].map(String)]);
}

// Windows can give two writes (including directory changes) the same
// timestamp within a ~16 ms tick. Decide at stat time, before a slow read
// can span that tick. Until two ticks have elapsed, share pending I/O only.
function settledVersion(info) {
  return process.platform!=='win32' || Date.now()-Math.max(Number(info.mtimeMs),Number(info.ctimeMs))>32;
}

// Several SDKs use one checkout and several views read one generated config.
// Share only the pending stat: a later probe must see file replacement even
// while a slow read of the preceding version is still in flight.
function metadataVersion(file) {
  const source=probe_path(file);
  return probeCompilerPath('metadata-stat',source,async()=>{
    let info;
    try {info=await fs.stat(source,{bigint:true});}
    catch (error) {if (unavailable(error)) return; throw error;}
    if (info.isFile()) return {source,key:fileVersion(source,info),size:info.size,settled:settledVersion(info)};
  });
}

async function declaration(file) {
  return readDeclaration(await metadataVersion(file));
}

async function readDeclaration(version) {
  if (!version) return '';
  const {source,key,size}=version;
  if (size>64n*1024n) return probeCompilerPath('large-declaration',key,()=>text(source));
  return toolchainDeclarations.read(key,()=>text(source),value=>version.settled && Boolean(value));
}

// Reading four bytes distinguishes the host format without running a compiler.
async function hostFormat(file) {
  const handle=await fs.open(file,'r');
  try {
    const header=Buffer.alloc(4);
    await handle.read(header,0,4,0);
    if (process.platform==='win32') return header.toString('ascii',0,2)==='MZ';
    if (header.toString('ascii',0,2)==='#!') return true;
    if (process.platform==='darwin')
      return [0xfeedface,0xcefaedfe,0xfeedfacf,0xcffaedfe,0xcafebabe,0xbebafeca,0xcafebabf,0xbfbafeca].includes(header.readUInt32BE());
    return header.equals(Buffer.from([0x7f,0x45,0x4c,0x46]));
  } finally {await handle.close();}
}

// Always recheck access and file identity, even on a warm picker. Only
// discovery may reuse a successful format check for this exact version.
async function executable(file, cache) {
  if (process.platform === 'win32' ? !/\.exe$/i.test(file) : /\.exe$/i.test(file)) return false;
  try {
    const access=()=>fs.access(file,fs.constants.X_OK | fs.constants.R_OK);
    if (cache) await probeCompilerPath('image-access',probe_path(file),access);
    else await access();
    const version=await metadataVersion(file);
    if (!version) return false;
    if (!cache) return await hostFormat(file);
    return await cache.read(version.key,()=>hostFormat(file),value=>version.settled && Boolean(value));
  } catch {return false;}
}

/** Twister records the architecture for a qualified target in the board's platform YAML. */
async function platform_architecture(record, board) {
  const architecture = await readPlatformArchitectures(record);
  return architecture(board);
}

// Keep only target identity strings and flag states. Never retain arbitrary
// application strings just because a toolchain script names a Kconfig key.
const boardFields=new Set(['CONFIG_BOARD','CONFIG_BOARD_REVISION','CONFIG_BOARD_TARGET']);
const targetFields=new Set(['CONFIG_ARCH',...boardFields,
  'CONFIG_SOC_TOOLCHAIN_NAME','CONFIG_SOC','CONFIG_SOC_SERIES','CONFIG_SOC_FAMILY']);

// Zephyr's soc.cmake and its legacy soc_vars component publish these
// aliases before SDK selection. Keep the cached program image-independent.
const socAliases=new Map([
  ['SOC_TOOLCHAIN_NAME','CONFIG_SOC_TOOLCHAIN_NAME'],
  ['SOC_NAME','CONFIG_SOC'],
  ['SOC_SERIES','CONFIG_SOC_SERIES'],
  ['SOC_FAMILY','CONFIG_SOC_FAMILY']
]);

const qualifierFields=new Set(['BOARD_QUALIFIERS','NORMALIZED_BOARD_QUALIFIERS','NORMALIZED_BOARD_TARGET']);

// boards/Kconfig stores board@revision/qualifiers. boards.cmake leaves the
// revision out of NORMALIZED_BOARD_TARGET, including on multi-core images.
function boardQualifier(name,config,shadowed) {
  if (!config || shadowed.has('BOARD_QUALIFIERS')) return;
  for (const field of boardFields) if (shadowed.has(field)) return;
  const board=config.get('CONFIG_BOARD'),revision=config.get('CONFIG_BOARD_REVISION');
  if (!board || !/^[\w-]+$/.test(board) || typeof revision!=='string' || !/^[\w.-]*$/.test(revision)) return;
  const target=config.get('CONFIG_BOARD_TARGET'),prefix=board+(revision?'@'+revision:'')+'/';
  if (!target?.startsWith(prefix)) return;
  const qualifiers=target.slice(prefix.length);
  if (!/^[\w-]+(?:\/[\w-]+)*$/.test(qualifiers)) return;
  if (name==='BOARD_QUALIFIERS') return qualifiers;
  const normalized=qualifiers.replaceAll('/','_');
  return name==='NORMALIZED_BOARD_TARGET' ? board+'_'+normalized : normalized;
}

function identityValue(name,facts,shadowed) {
  if (shadowed.has(name)) return;
  if (name==='ARCH') return facts.arch;
  if (qualifierFields.has(name)) return boardQualifier(name,facts.config,shadowed);
  const field=socAliases.get(name) ?? name;
  if (!targetFields.has(field) || shadowed.has(field)) return;
  const value=facts.config?.get(field);
  // An empty unquoted expansion in set(SOC_NAME ${CONFIG_SOC}) unsets
  // the alias. Do not infer a target from missing image information.
  if (value || field===name) return value;
}

async function buildFacts(file) {
  const version=await metadataVersion(file);
  if (!version?.size) return;
  const {source,key,size}=version;
  return buildArchitectures.read(key,async()=>{
    const output=await text(source);
    const selected=new Map();
    for (const [,name,raw] of output.matchAll(/^(CONFIG_\w+)=(.*)$/gm)) {
      const value=raw.trim();
      // These Kconfig strings can include an empty revision. An incomplete
      // write must not select a default SDK or match a target prefix.
      if (boardFields.has(name) && !/^"[^"]*"$/.test(value)) continue;
      if (targetFields.has(name))
        selected.set(name,value.replace(/^"(.*)"$/,'$1'));
      else selected.set(name,value==='y' ? 'y' : '');
    }
    const arch=selected.get('CONFIG_ARCH');
    if (!arch) return;
    const config=Object.freeze({get:name=>selected.get(name),has:name=>selected.has(name)});
    return Object.freeze({arch,source:'.config',config,target:selected.get('CONFIG_BOARD_TARGET')});
  },value=>version.settled && Boolean(value) && size<=4n*1024n*1024n);
}

async function board_facts(s, env) {
  if (hasCurrentBuild(s)) {
    const facts=await buildFacts(path.join((s.target.buildDir || s.build).fsPath,'zephyr','.config'));
    if (facts) return facts;
  }
  if (!s.setup.board) return {};
  const name = s.setup.board.split(/[@/]/,1)[0];
  try {
    const [record] = await readBoards(s,env,name);
    const arch = record && await platform_architecture(record,s.setup.board);
    return {arch,source:arch && 'board metadata',target:record && platformTarget(s.setup.board,record)};
  } catch {return {};}
}

// Interpret only the literal tests used by the SDK. Unknown CMake conditions
// stay unknown, so an unconfigured board cannot silently inherit a fallback.
function architectureField(word) {
  if (word==='ARCH' || word==='CONFIG_ARCH') return word;
  return /^\$\{(ARCH|CONFIG_ARCH)\}$/.exec(literal(word))?.[1];
}

// CONFIG_ARCH is evidence only from this image. Do not fold it into ARCH
// alternatives: a board hint or a local set() may give different answers.
function architectureTest([left,operator,right],lists) {
  const a=architectureField(left), b=architectureField(right);
  let values,field=a;
  if (operator==='STREQUAL') {
    if (!!a===!!b) return;
    field=a || b;
    const literal=/^(?:"([\w-]+)"|([\w-]+))$/.exec(a ? right : left);
    if (literal) values=[literal[1] || literal[2]];
  } else if (a && operator==='IN_LIST') return listTest(a,right,lists);
  else if (a && operator==='MATCHES') values=fixedMatches(right);
  if (values) return field==='ARCH' ? {names:values} : {field,equals:values};
}

// Updates replace the Set. Every guard before the next edit shares a snapshot.
function listTest(field,name,lists) {
  const members=lists?.get(name);
  if (members) return {field,members};
}

// Recognize complete literal matches only. Never compile an SDK expression
// as a regular expression. Without the group, ^arm|arm64$ also accepts armv7.
function fixedMatches(word) {
  const pattern=literal(word);
  if (!pattern.startsWith('^') || !pattern.endsWith('$')) return;
  const body=pattern.slice(1,-1);
  const names=body.startsWith('(') && body.endsWith(')') ? body.slice(1,-1).split('|') : [body];
  if (names.every(name=>/^[\w-]+$/.test(name))) return names;
}

function targetField(word) {
  const name=/^"\$\{(\w+)\}"$/.exec(word)?.[1] ?? word;
  if (targetFields.has(name) || socAliases.has(name) || qualifierFields.has(name)) return name;
}

// Limit version ordering to dotted numeric revisions. A vendor's named
// revision, absent value or expression cannot safely select a fallback.
const numericRevision=/^\d{1,9}(?:\.\d{1,9}){0,3}$/;
const revisionTests=new Map([
  ['VERSION_LESS',order=>order<0],
  ['VERSION_LESS_EQUAL',order=>order<=0],
  ['VERSION_EQUAL',order=>order===0],
  ['VERSION_GREATER_EQUAL',order=>order>=0],
  ['VERSION_GREATER',order=>order>0]
]);

// A family test can refine an architecture-specific target. It cannot
// by itself declare architecture support.
function fieldComparison([left,operator,right],lists) {
  const compare=revisionTests.get(operator);
  if (compare) {
    const field='CONFIG_BOARD_REVISION';
    const reversed=targetField(right)===field;
    const version=literal(reversed ? left : right);
    if (targetField(reversed ? right : left)!==field || !numericRevision.test(version)) return;
    return {field,revision:text=>{
      if (!numericRevision.test(text)) return;
      return compare(reversed ? compare_versions(version,text) : compare_versions(text,version));
    }};
  }
  if (operator==='STREQUAL') {
    // The local LLVM helper can be compared before assigning the C target.
    // Only quoted constants are literals. A bare name may be a CMake variable.
    const helper=word=>word==='triple' || word==='"${triple}"';
    if (helper(right) || targetField(right)) [left,right]=[right,left];
    if (helper(left) && /^"[\w.-]*"$/.test(right)) return {field:'triple',equals:[literal(right)]};
    if (left==='"y"') [left,right]=[right,left];
    if (right==='"y"' && !targetField(left)) {
      const flag=/^"\$\{(CONFIG_\w+)\}"$/.exec(left)?.[1] ?? left;
      if (/^CONFIG_\w+$/.test(flag)) return {enabledFlag:flag};
    }
  }
  const field=targetField(left);
  if (!field || typeof right!=='string') return;
  if (operator==='IN_LIST') return listTest(field,right,lists);
  if (!right.startsWith('"')) return;
  const value=literal(right);
  if (operator==='STREQUAL' && (/^[\w./@+-]+$/.test(value) ||
      (field==='CONFIG_BOARD_REVISION' && right==='""'))) return {field,equals:[value]};
  if (operator!=='MATCHES') return;
  const equals=fixedMatches(right);
  if (equals) return {field,equals};
  // A board often has a revision and one or more qualifiers. Only
  // accept literal fragments, never execute a vendor pattern as JS.
  // Anchors must cover the entire choice. In ^a|b$ they bind to different
  // arms, so only accept alternatives inside a single literal group.
  // A quoted revision pattern can spell a literal dot as [.] or \\.
  // Bare dots are wildcards. Keep ARCH and compiler-family patterns strict.
  // boards/Kconfig also embeds the revision in board@revision/qualifiers.
  const dotted=field==='CONFIG_BOARD_REVISION' || field==='CONFIG_BOARD_TARGET';
  const parts=dotted ? value.split(/\\\\\.|\[\.\]/) : [value];
  if (parts.some(part=>part.includes('.'))) return;
  const fragment=/^(\^)?(?:([\w./@-]+)|\(([\w./@-]+(?:\|[\w./@-]+)+)\))(\$)?$/.exec(parts.join('.'));
  if (!fragment) return;
  const [,start,text,group,end]=fragment;
  const choices=group ? group.split('|') : [text];
  if (start && end) return {field,equals:choices};
  if (start) return {field,prefix:choices};
  if (end) return {field,suffix:choices};
  return {field,contains:choices};
}

function* conditionTerms(args) {
  let start=0;
  for (let i=0;i<=args.length;i++) {
    if (i!==args.length && args[i]!=='AND' && args[i]!=='OR') continue;
    yield {words:args.slice(start,i),operator:args[i]};
    start=i+1;
  }
}

// CMake evaluates AND and OR left to right within each group. Compile the
// groups once, then resolve flags against each build without reparsing.
function targetCondition(args,lists) {
  const terms=[];
  let alternatives=true;
  const names=[];
  for (const {words,operator} of conditionTerms(args)) {
    if (!words.length) return {};
    const negative=words[0]==='NOT';
    if (negative) words.shift();
    let test;
    if (words.length===1 && Array.isArray(words[0])) test=targetCondition(words[0],lists);
    else if (!words.some(Array.isArray)) {
      // Snapshot lists here. A later APPEND cannot change an earlier test.
      if (words.length===3) test=architectureTest(words,lists) ?? fieldComparison(words,lists);
      test??={expression:words.join(' ')};
    } else return {};
    if (negative) test.negative=true;
    terms.push(test);
    // Only positive alternatives of literal ARCH comparisons declare
    // support. A vendor variable mixed with ARCH is not sufficient evidence.
    if (!negative && test.names) {
      for (const name of test.names) names.push(name);
    } else alternatives=false;
    if (operator==='AND') alternatives=false;
    if (operator) terms.push(operator);
  }
  return alternatives && names.length ? {names} : {terms};
}

function condition({names,terms,expression,negative,enabledFlag,field,revision,members,equals,contains,prefix,suffix},facts,triple,shadowed) {
  let value;
  if (names) {
    if (!shadowed.has('ARCH')) value=names.includes(facts.arch);
  } else if (enabledFlag) {
    // STREQUAL is case sensitive. ON and Y are true, but neither is y.
    if (shadowed.has(enabledFlag)) {
      const local=shadowed.get(enabledFlag);
      if (local!==undefined) value=local==='y';
    } else if (facts.config) {
      // A present but redacted .config value is not evidence for either arm.
      if (!facts.config.has(enabledFlag)) value=false;
      else if (facts.config.get(enabledFlag)==='y') value=true;
    }
  } else if (field) {
    const text=field==='triple' ? triple : identityValue(field,facts,shadowed);
    if (text!==undefined) {
      if (revision) value=revision(text);
      else if (members) value=members.has(text);
      else if (equals) value=equals.includes(text);
      else if (prefix) value=prefix.some(part=>text.startsWith(part));
      else if (suffix) value=suffix.some(part=>text.endsWith(part));
      else value=contains.some(part=>text.includes(part));
    }
  } else if (expression) value=flagValue(expression,facts,triple,shadowed);
  else if (terms?.length) {
    value=condition(terms[0],facts,triple,shadowed);
    for (let i=1;i<terms.length;i+=2) {
      const other=condition(terms[i+1],facts,triple,shadowed);
      const decisive=terms[i]==='OR';
      if (value===decisive || other===decisive) value=decisive;
      else if (value===undefined || other===undefined) value=undefined;
    }
  }
  return value===undefined || !negative ? value : !value;
}

function enabledValue(value) {
  // CMake folds boolean keywords, but its NOTFOUND suffix is case sensitive.
  return Boolean(value) && !/^(?:0|off|no|false|n|ignore)$/i.test(value) && !/(?:^|-)NOTFOUND$/.test(value);
}

function flagValue(expression,facts,triple,shadowed) {
  if (triple!==undefined) {
    if (expression==='DEFINED triple') return true;
    if (expression==='triple') return enabledValue(triple);
  }
  const test=/^(DEFINED\s+)?(\w+)$/.exec(expression);
  if (!test) return;
  const [,defined,flag]=test;
  if (socAliases.has(flag) || qualifierFields.has(flag)) {
    const value=identityValue(flag,facts,shadowed);
    if (value!==undefined) return !!defined || enabledValue(value);
    return;
  }
  if (!flag.startsWith('CONFIG_')) return;
  if (shadowed.has(flag)) {
    const value=shadowed.get(flag);
    return value===undefined ? undefined : !!defined || enabledValue(value);
  }
  if (facts.config) {
    if (defined) return facts.config.has(flag);
    const value=facts.config.get(flag);
    if (value===undefined && boardFields.has(flag)) return;
    if (targetFields.has(flag)) return enabledValue(value);
    return value==='y';
  }
  if (!defined && facts.split_arm && flag==='CONFIG_ARM64') return facts.arch==='arm64';
}

// Each branch remembers whether a preceding arm of this same if-chain won.
// Keep nested decisions separate, including inactive outer branches.
function nextBranch(taken, matches) {
  if (taken===true) return {taken:true,active:false};
  if (taken===false) return {taken:matches,active:matches};
  return {taken:matches===true ? true : undefined,active:matches===false ? false : undefined};
}

// Ignore both kinds of CMake comments without treating a quoted # as
// the end of a command. Bracket arguments are opaque, not declarations.
function cmakeCode(script='') {
  return script.replace(/"(?:\\[\s\S]|[^"\\])*"|#?\[(=*)\[[\s\S]*?\]\1\]|#[^\n]*/g,
    part=>part.startsWith('"') ? part : ' ');
}

// A quoted example or an argument of message() is never a command. Do
// not publish nested fragments from an incomplete edit of target.cmake.
function* cmakeCommands(script) {
  const tokens=cmakeCode(script).matchAll(/"(?:\\[\s\S]|[^"\\])*"|[()]|(?:\\[\s\S]|[^\s()"\\])+/g);
  const stack=[];
  let command;
  for (const [word] of tokens) {
    if (word==='(') {
      if (stack.length>=64) return;
      stack.push([]);
    } else if (word===')') {
      if (!stack.length) return;
      const args=stack.pop();
      if (stack.length) stack.at(-1).push(args);
      else {
        yield {command,args};
        command=undefined;
      }
    } else if (stack.length) stack.at(-1).push(word);
    else command=word.toLowerCase();
  }
}

// For a true AND, either operand can require ARCH. For a true OR, both
// must require it. Keep CMake's left-to-right order, including nested groups.
function requiresArchitecture(test) {
  if (test.negative) return false;
  if (test.names || (test.field==='CONFIG_ARCH' && test.equals?.length)) return true;
  if (test.members?.size && (test.field==='ARCH' || test.field==='CONFIG_ARCH')) return true;
  if (!test.terms) return false;
  const {terms}=test;
  let required=requiresArchitecture(terms[0]);
  for (let i=1;i<terms.length;i+=2) {
    const other=requiresArchitecture(terms[i+1]);
    required=terms[i]==='AND' ? required || other : required && other;
  }
  return required;
}

// The standard LLVM package appends --config to its final compiler
// flags. Only retain literal local names in a trailing run of unconditional
// appends. Later transformations or vendor roots require CMake to decide.
function collectCompilerConfigs(files,command,args,depth) {
  if ((command==='set' || command==='unset') && literal(args[0])==='ZEPHYR_SDK_INSTALL_DIR') return;
  if (depth || command!=='list' || literal(args[0])!=='APPEND') files.clear();
  else if (literal(args[1])==='TOOLCHAIN_C_FLAGS') {
    for (const arg of args.slice(2)) {
      const file=/^--config=\$\{ZEPHYR_SDK_INSTALL_DIR\}\/cmake\/zephyr\/llvm\/([\w.+-]{1,128}\.cfg)$/.exec(literal(arg));
      if (file) files.add(file[1]);
      if (files.size>4) return;
    }
  }
  return files;
}

function targetRules(script) {
  const steps=[];
  let direct=false,indirect=0;
  let configs=script.includes('--config=') ? new Set() : undefined;
  for (const {command,args,lists,depth} of commandsWithLists(script,Boolean(configs))) {
    if (configs) configs=collectCompilerConfigs(configs,command,args,depth);
    if (['function','macro','block','foreach','while'].includes(command)) indirect++;
    else if (['endfunction','endmacro','endblock','endforeach','endwhile'].includes(command)) indirect--;
    else if (command==='if' || command==='elseif') {
      const test=targetCondition(args,lists);
      steps.push({command,guard:requiresArchitecture(test),...test});
    } else if (command==='string') {
      const operation=literal(args[0]);
      const convert=operation==='TOLOWER' || operation==='TOUPPER';
      if (!convert && !['APPEND','PREPEND','CONCAT'].includes(operation)) continue;
      // Unlike CONCAT, case conversions put the output variable last.
      const words=convert ? [args[2],args[1],...args.slice(3)] : args.slice(1);
      const replace=convert || operation==='CONCAT';
      if (replace && literal(words[0])==='CMAKE_C_COMPILER_TARGET') direct=true;
      steps.push({command:operation,args:words,replace,indirect:indirect!==0});
    } else if (command==='set' || command==='unset') {
      if (literal(args[0])==='CMAKE_C_COMPILER_TARGET') direct=true;
      steps.push({command,args,indirect:indirect!==0});
    } else if (command==='else' || command==='endif') steps.push({command});
  }
  return {steps,variable:direct?'CMAKE_C_COMPILER_TARGET':'triple',configs};
}

// Script contents are independent of paths and build flags. Keep only
// small programs and evaluate each board against its own generated flags.
function parsedScript(cache,script,parse) {
  if (!script || script.length>65536 || Buffer.byteLength(script)>65536) return parse(script);
  return cache.read(script,()=>parse(script));
}

function readTargetRules(script) {
  return parsedScript(sdkTargetRules,script,targetRules);
}

// Expand only target identities from this image, never arbitrary CMake
// variables. A compiler target is one path component, even when assembled
// from several fields. Keep cached SDK programs independent of the build.
function targetValue(word,facts,triple,shadowed) {
  const pattern=literal(word);
  if (pattern.length>512) return;
  const token=pattern.replace(/\$\{(\w+)\}/g,(_,key)=>{
    if (key==='triple') return triple || '?';
    const value=identityValue(key,facts,shadowed);
    return typeof value==='string' && value.length<=255 && /^[\w.-]+$/.test(value) ? value : '?';
  });
  if (token.length<=255 && /^[\w.-]+$/.test(token) && token!=='.' && token!=='..') return token;
}

// PREPEND preserves word order. CONCAT starts fresh, but its arguments
// can still read the previous triple. Never expand across word boundaries.
function assembleTarget(current,step,facts,triple,shadowed) {
  if (current===undefined || step.indirect) return;
  let text='';
  for (const word of step.args.slice(1)) {
    if (word==='""') continue;
    const part=targetValue(word,facts,triple,shadowed);
    if (!part || current.length+text.length+part.length>255) return;
    text+=part;
  }
  return step.command==='APPEND' ? current+text : text+current;
}

// Convert only a proven ASCII target, including in-place assignments.
function replaceTarget(step,facts,triple,shadowed,current,name) {
  if (step.command==='CONCAT') return assembleTarget('',step,facts,triple,shadowed);
  if (step.indirect || step.args.length!==2) return;
  const word=step.args[1];
  if (word==='""' || word==='"${triple}"' && triple==='') return '';
  const input=literal(word)==='${'+name+'}' ? current : targetValue(word,facts,triple,shadowed);
  if (input!==undefined) return step.command==='TOLOWER' ? input.toLowerCase() : input.toUpperCase();
}

// A literal set(CONFIG_* OFF) masks the generated flag but remains DEFINED.
// Keep only boolean spellings so STREQUAL can distinguish y from ON.
function localFlag(word) {
  if (word==='""') return '';
  const value=literal(word);
  if (/^(?:0|1|on|off|yes|no|true|false|y|n|ignore|notfound)$/i.test(value)) return value;
}

function targetSelection(rules, facts, variable) {
  if (!facts.arch) return {};
  const branches=[], candidates=new Set(), shadowed=new Map();
  let triple,guarded=false,assigned=false;
  function branch(taken,step) {
    const matches=step.command==='else' ? true : condition(step,facts,triple,shadowed);
    const next=nextBranch(taken,matches);
    next.guarded=step.guard && next.active;
    branches.push(next);
  }
  for (const step of rules.steps) {
    const {command}=step;
    if (command==='if') branch(false,step);
    else if (command==='endif') {
      if (!branches.pop()) return {};
    } else if (command==='elseif' || command==='else') {
      const previous=branches.pop();
      if (!previous) return {};
      branch(previous.taken,step);
    } else if (!branches.some(branch=>branch.active===false)) {
      const [key,triplet,...extra]=step.args;
      let name=literal(key);
      const source=socAliases.get(name);
      if (name==='ARCH' || source || targetFields.has(name) || qualifierFields.has(name)) {
        const alias=source && command==='set' && !extra.length &&
          literal(triplet)==='${'+source+'}' && branches.every(branch=>branch.active);
        if (alias) shadowed.delete(name);
        else shadowed.set(name,undefined);
        continue;
      }
      if (/^CONFIG_\w+$/.test(name)) {
        const local=command==='set' && !step.indirect && !extra.length && branches.every(branch=>branch.active);
        shadowed.set(name,local ? localFlag(triplet) : undefined);
        continue;
      }
      if (name==='CROSS_COMPILE_TARGET_${ARCH}' && !shadowed.has('ARCH'))
        name='CROSS_COMPILE_TARGET_'+facts.arch;
      const helper=variable==='CMAKE_C_COMPILER_TARGET' && name==='triple';
      if (!helper && name!==variable) continue;
      const prior=helper ? triple : candidates.size===1 ? candidates.values().next().value : undefined;
      if (command==='APPEND' || command==='PREPEND') {
        const updated=branches.every(branch=>branch.active) ? assembleTarget(prior,step,facts,triple,shadowed) : undefined;
        if (helper) triple=updated;
        else {
          candidates.clear();
          candidates.add(updated);
        }
        continue;
      }
      // An architecture check around flags alone is not evidence of a
      // compiler target. A nested CPU choice may still await the first build.
      const writes=step.replace || command==='set' && Boolean(triplet);
      if (writes && branches.some(item=>item.guarded)) guarded=true;
      const known=(step.replace || command==='set' && typeof triplet==='string' && !extra.length) && branches.every(branch=>branch.active);
      let resolved;
      if (known) resolved=step.replace ? replaceTarget(step,facts,triple,shadowed,prior,name) :
        targetValue(triplet,facts,triple,shadowed);
      if (helper) {
        // An explicitly empty helper is defined but false. An unknown
        // expansion or unset can still expose another value from the cache.
        triple=known && !step.replace && triplet==='""' ? '' : resolved;
        continue;
      }
      // A guarded helper alone is not sufficient when the SDK explicitly
      // assigns the C target. Its assignment can have a separate board gate.
      const empty=step.replace ? resolved==='' : triplet==='""' || (triple==='' && literal(triplet)==='${triple}');
      if (step.replace && known && !step.indirect) {
        candidates.clear();
        assigned=false;
      }
      if (writes && !empty) assigned=true;
      candidates.add(resolved);
    }
  }
  if (branches.length) return {};
  return {supported:guarded && assigned,target:candidates.size===1 ? [...candidates][0] : undefined};
}

function sdk_triplet(script, facts) {
  return targetSelection(targetRules(script),facts,'CROSS_COMPILE_TARGET_'+facts.arch).target;
}

function compare_versions(left,right) {
  const a=left.split('.').map(Number), b=right.split('.').map(Number);
  for(let i=0;i<Math.max(a.length,b.length);i++){
    const difference=(a[i]||0)-(b[i]||0);
    if(difference)return difference;
  }
  return 0;
}

// Read only literal command arguments. Text printed by a vendor installer
// can contain example find_package() calls for unrelated SDK versions.
function literal(arg) {
  if (typeof arg!=='string') return '';
  return arg.startsWith('"') ? arg.slice(1,-1) : arg;
}

// Zephyr SDK 1.0.1 compares the original strings for PACKAGE_VERSION_EXACT.
// A VERSION_EQUAL package can instead accept trailing zero components.
function exactVersionGuard(args) {
  if (args.length!==3 || args[1]!=='STREQUAL') return false;
  const name=word=>/^"\$\{(\w+)\}"$/.exec(word)?.[1] ?? word;
  const a=name(args[0]),b=name(args[2]);
  return a==='PACKAGE_FIND_VERSION' && b==='PACKAGE_VERSION' ||
    b==='PACKAGE_FIND_VERSION' && a==='PACKAGE_VERSION';
}

function sdkRequirements(script) {
  const rules={};
  let guarded=false,pending=false,indirect=0;
  for (const {command,args} of cmakeCommands(script)) {
    // Recognize only a complete if / set / endif with a single writer.
    if (pending) rules.textExact=command==='endif';
    pending=false;
    if (['function','macro','block','foreach','while'].includes(command)) indirect++;
    else if (['endfunction','endmacro','endblock','endforeach','endwhile'].includes(command)) indirect--;
    if ((command==='set' || command==='unset') && literal(args[0])==='PACKAGE_VERSION_EXACT') {
      pending=rules.textExact===undefined && guarded && command==='set' &&
        args.length===2 && literal(args[1])==='TRUE';
      rules.textExact=false;
    }
    guarded=!indirect && command==='if' && exactVersionGuard(args);
    if (command==='find_package' && literal(args[0])==='Zephyr-sdk' && !rules.minimum) {
      const range=/^(\d+(?:\.\d+)*)(?:\.\.\.(<?)(\d+(?:\.\d+)*))?$/.exec(literal(args[1]));
      if (!range) continue;
      rules.minimum=range[1];
      rules.exclusive=range[2]==='<';
      rules.maximum=range[3];
      rules.exact=!rules.maximum && args.slice(2).some(arg=>literal(arg)==='EXACT');
    } else if (command==='set') {
      const name=literal(args[0]);
      if (name==='TOOLCHAIN_VARIANT_COMPILER' && args.length>1) rules.families=true;
      if (name==='ZEPHYR_SDK_MINIMUM_COMPATIBLE_VERSION' && args.length===2 &&
          /^\d+(?:\.\d+)*$/.test(literal(args[1]))) rules.floor=literal(args[1]);
    }
  }
  return rules;
}

function readRequirements(script) {
  return parsedScript(sdkConstraints,script,sdkRequirements);
}

function versionMismatch({minimum,maximum,exclusive,exact},{floor,textExact},installed) {
  if (!minimum || !/^\d+(?:\.\d+)*$/.test(installed)) return false;
  if (exact && textExact && installed!==minimum) return true;
  const lower=compare_versions(installed,minimum);
  if (lower<0 || (exact && lower!==0) || (floor && compare_versions(minimum,floor)<0)) return true;
  if (!maximum) return false;
  const upper=compare_versions(installed,maximum);
  return exclusive ? upper>=0 : upper>0;
}

function incompatible_sdk(host_tools,version_script,installed) {
  return versionMismatch(sdkRequirements(host_tools),sdkRequirements(version_script),installed);
}

// A negated group is not a positive declaration of a compiler family.
function* compilerTests(args) {
  for (const {words} of conditionTerms(args)) {
    if (words.length===1 && Array.isArray(words[0])) yield* compilerTests(words[0]);
    else if (words.length===3 && !words.some(Array.isArray) &&
             (words[1]==='STREQUAL' || words[1]==='IN_LIST' || words[1]==='MATCHES')) yield words;
  }
}

// Resolve only literal local lists. Never run vendor CMake during discovery.
// A conditional edit or unknown transformation invalidates the entire list;
// a subsequent unconditional set() can establish it again.
function updateLiteralList(lists,command,args,nested) {
  const list=command==='list';
  const name=literal(args[list ? 1 : 0]);
  if (!name) return;
  const previous=lists.get(name);
  if (list && ['LENGTH','GET','JOIN','SUBLIST','FIND'].includes(args[0])) {
    lists.delete(literal(args.at(-1)));
    return;
  }
  if (list && !previous) return;
  const operation=list && args[0];
  if (list && args.length===2 && ['REMOVE_DUPLICATES','REVERSE','SORT'].includes(operation)) return;
  lists.delete(name);
  if (nested || command==='unset') return;
  // set(name "") defines an empty local list. set(name) may expose a cache entry.
  if (command==='set' && args.length===2 && args[1]==='""') {
    lists.set(name,new Set());
    return;
  }
  if (operation==='FILTER') {
    const [,,mode,syntax,pattern]=args;
    if (args.length!==5 || syntax!=='REGEX' || !['INCLUDE','EXCLUDE'].includes(mode)) return;
    // A full literal match is a membership test. Never compile a vendor
    // expression or mutate an earlier IN_LIST guard's snapshot.
    const names=fixedMatches(pattern);
    if (!names || names.length>4096) return;
    const selected=new Set(names),filtered=new Set();
    for (const value of previous) if (selected.has(value)===(mode==='INCLUDE')) filtered.add(value);
    lists.set(name,filtered);
    return;
  }
  const remove=operation==='REMOVE_ITEM';
  if (list && !remove && !['APPEND','PREPEND'].includes(operation)) return;
  // Membership ignores order and duplicates. Copy only previously settled
  // local values, never expand a generator, environment or computed name.
  const entries=list ? new Set(previous) : new Set();
  const apply=value=>remove ? entries.delete(value) : entries.add(value);
  let budget=4096;
  for (const word of args.slice(list ? 2 : 1)) {
    // Quoted removal is a single argument. A membership set cannot
    // reconstruct the original order and duplicates of a quoted variable.
    if (remove && typeof word==='string' && word.startsWith('"')) {
      if (word.includes('$') || word.includes('\\')) return;
      if (word.includes(';')) continue;
    }
    for (const token of literal(word).split(';')) {
      const reference=/^\$\{(\w+)\}$/.exec(token)?.[1];
      if (reference) {
        const source=reference===name ? previous : lists.get(reference);
        if (!source || (budget-=source.size)<0) return;
        for (const value of source) apply(value);
      } else {
        if (--budget<0 || !/^[\w./@+-]+$/.test(token) || ['CACHE','PARENT_SCOPE'].includes(token)) return;
        apply(token);
      }
    }
  }
  if ((entries.size || list) && entries.size<=4096) lists.set(name,entries);
}

function* commandsWithLists(script,trackDepth=false) {
  const lists=script.includes('IN_LIST') ? new Map() : undefined;
  if (!lists && !trackDepth) return yield* cmakeCommands(script);
  let depth=0;
  for (const {command,args} of cmakeCommands(script)) {
    if (['if','function','macro','foreach','while','block'].includes(command)) depth++;
    if (['endif','endfunction','endmacro','endforeach','endwhile','endblock'].includes(command)) depth--;
    if (lists && (command==='set' || command==='unset' || command==='list'))
      updateLiteralList(lists,command,args,depth!==0);
    yield {command,args,lists,depth};
  }
}

// Only positive comparisons with an explicit family name or list count.
function integrationRules(script) {
  const families=new Set();
  let llvm=false,byFamily=false,requiresLlvmBootstrap=false;
  let llvmBranch=false;
  const selector=/^(?:TOOLCHAIN_VARIANT_COMPILER|\$\{TOOLCHAIN_VARIANT_COMPILER\}|"\$\{TOOLCHAIN_VARIANT_COMPILER\}")$/;
  for (const {command,args,lists,depth} of commandsWithLists(script,true)) {
    if (!depth || (depth===1 && ['if','elseif','else'].includes(command))) llvmBranch=false;
    if (command==='include') {
      const file=literal(args[0]);
      // Zephyr loads this SDK file before target selection. Limit the
      // requirement to an unguarded include in the direct LLVM branch.
      if (depth===1 && llvmBranch && args.length===1 &&
          file==='${ZEPHYR_SDK_INSTALL_DIR}/cmake/zephyr/llvm/generic.cmake') requiresLlvmBootstrap=true;
      if (file.endsWith('/llvm/generic.cmake')) llvm=true;
      if (file.endsWith('/${TOOLCHAIN_VARIANT_COMPILER}/generic.cmake')) byFamily=true;
    }
    if (command!=='if' && command!=='elseif') continue;
    for (const [left,operator,right] of compilerTests(args)) {
      if (operator==='IN_LIST' || operator==='MATCHES') {
        if (!selector.test(left)) continue;
        const names=operator==='IN_LIST' ? lists.get(right) : fixedMatches(right);
        for (const family of names || []) if (/^[\w.+-]+$/.test(family)) families.add(family);
        continue;
      }
      if (selector.test(left)===selector.test(right)) continue;
      const family=selector.test(left) ? right : left;
      const literal=/^(?:"([\w.+-]+)"|([\w.+-]+))$/.exec(family);
      if (!literal) continue;
      const name=literal[1] || literal[2];
      families.add(name);
      if (depth===1 && args.length===3 && name==='llvm') llvmBranch=true;
    }
  }
  return {families,llvm:families.has('llvm') && (llvm || byFamily),requiresLlvmBootstrap};
}

function readIntegration(script) {
  return parsedScript(toolchainFamilies,script,integrationRules);
}

// Workspace variants describe checkout capabilities. Only the board-specific
// compiler picker should claim that a matching compiler is actually installed.
async function toolchain_variants(base,root=base) {
  if (!root) return ['cross-compile','zephyr'];
  return probeCompilerPath('variants',JSON.stringify([base,root]),async()=>{
    const location=path.join(root,'cmake','toolchain');
    const [dirs,host]=await Promise.all([
      candidateNames(location,'variants'),base ? declaration(path.join(base,'cmake','modules','FindHostTools.cmake')) : ''
    ]);
    const choices=new Set(root===base?['cross-compile','zephyr']:[]);
    const {families}=await readRequirements(host);
    const pending=dirs.values();
    async function worker() {
      for(const name of pending) {
        const version=await metadataVersion(path.join(location,name,'generic.cmake'));
        if (!version) continue;
        // An external toolchain root can regenerate a selector in place
        // (e.g. gnu -> iar) within one filesystem tick. Share pending I/O
        // across pickers, then reuse only the parser keyed by actual text.
        const integration=root===base ? await readDeclaration(version)
          : await probeCompilerPath('external-variant',version.source,()=>text(version.source));
        if(!integration)continue;
        choices.add(name);
        if (!families || !integration.includes('TOOLCHAIN_VARIANT_COMPILER')) continue;
        // Only the literal family names are shared. The root, variant name
        // and support in this checkout still come from the current refresh.
        const {families:names}=await readIntegration(integration);
        for (const family of names) choices.add(name+'/'+family);
      }
    }
    await Promise.all(Array.from({length:Math.min(dirs.length,4)},worker));
    return [...choices].sort();
  });
}

// find_package checks <config>-version.cmake before <config>Version.cmake.
// Probe both names in parallel on slow mounts but read only the winner.
async function sdkVersionScript(sdk) {
  const [preferred,alternate]=await Promise.all([
    metadataVersion(path.join(sdk,'cmake','Zephyr-sdkConfig-version.cmake')),
    metadataVersion(path.join(sdk,'cmake','Zephyr-sdkConfigVersion.cmake'))
  ]);
  return readDeclaration(preferred ?? alternate);
}

// A checkout determines which SDK versions and compiler families it can use.
// Resolve these gates before touching optional toolchains on a slow mount.
async function sdk_metadata(sdk, base) {
  const integration = await declaration(path.join(base,'cmake','toolchain','zephyr','generic.cmake'));
  if (!integration) return;
  const [host_tools,version,version_script] = await Promise.all([
    declaration(path.join(base,'cmake','modules','FindHostTools.cmake')),
    declaration(path.join(sdk,'sdk_version')),
    sdkVersionScript(sdk)
  ]);
  const [host,compatibility,rules]=await Promise.all([
    readRequirements(host_tools),readRequirements(version_script),readIntegration(integration)
  ]);
  if (versionMismatch(host,compatibility,version.trim())) return {reason:'unsupported'};
  const families=Boolean(host.families && rules.families.size);
  const sdk_cmake = path.join(sdk,'cmake','zephyr');
  const checkBootstrap=families && rules.llvm && rules.requiresLlvmBootstrap;
  const [modern,llvm,arm64,bootstrap] = await Promise.all([
    declaration(path.join(sdk_cmake,'gnu','target.cmake')),
    families && rules.llvm ? declaration(path.join(sdk_cmake,'llvm','target.cmake')) : '',
    declaration(path.join(base,'arch','arm64','Kconfig')),
    checkBootstrap ? metadataVersion(path.join(sdk_cmake,'llvm','generic.cmake')) : true
  ]);
  const script = modern || await declaration(path.join(sdk_cmake,'target.cmake'));
  const [gnuRules,llvmRules]=await Promise.all([readTargetRules(script),readTargetRules(bootstrap ? llvm : '')]);
  return {families,modern:Boolean(modern),gnuRules,llvmRules,split_arm:Boolean(arm64)};
}

function probe_path(file) {
  const absolute = path.resolve(file);
  return process.platform === 'win32' ? absolute.replace(/^[a-z]:/,drive=>drive.toUpperCase()) : absolute;
}

// Pinning changes the build arguments. Treat only the drive letter as
// case-insensitive so Windows folders that differ by case stay independent.
function same_sdk_parent(left,right) {
  return left===right || Boolean(left && right && path.isAbsolute(left) && path.isAbsolute(right) &&
    probe_path(left)===probe_path(right));
}

function probe_image(file) {
  return file && executable(file,compilerImages);
}

const executableSuffix=process.platform==='win32' ? '.exe' : '';
const requiresCpp=facts=>facts.config?.get('CONFIG_CPP')==='y';

async function sdk_catalog(sdk, base, facts) {
  if (!sdk || !facts.arch || !base) return {options:[]};
  // Share an in-flight metadata query but resolve the triplet per build.
  // Two simultaneous builds of the same board can differ through Kconfig.
  const key = JSON.stringify([probe_path(sdk),probe_path(base)]);
  const metadata = await probeCompilerPath('sdk-metadata',key,()=>sdk_metadata(sdk,base));
  if (!metadata) return {options:[]};
  if (metadata.reason) return {options:[],reason:metadata.reason};
  const {families,modern,gnuRules,llvmRules,split_arm} = metadata;
  const triplet = targetSelection(gnuRules,{...facts,split_arm},'CROSS_COMPILE_TARGET_'+facts.arch).target;
  const {supported,target}=targetSelection(llvmRules,facts,llvmRules.variable);
  const options = [];
  const gcc = triplet && path.join(sdk,modern?'gnu':'',triplet,'bin',triplet+'-gcc'+executableSuffix);
  const clang = supported && path.join(sdk,'llvm','bin','clang'+executableSuffix);
  // Match Zephyr's C++ driver lookup inside this exact package. A board
  // hint alone says nothing about the selected application's languages.
  const cpp=requiresCpp(facts);
  const gxx=cpp && gcc && path.join(path.dirname(gcc),triplet+'-g++'+executableSuffix);
  const clangxx=cpp && clang && path.join(path.dirname(clang),'clang++'+executableSuffix);
  // Check the files with the compiler image on each discovery so repairing
  // a package takes effect even when its target script did not change.
  const configs=clang && llvmRules.configs ? [...llvmRules.configs] : [];
  const [gnu,llvm,gnuCpp,llvmCpp,...available] = await Promise.all([
    probe_image(gcc),probe_image(clang),probe_image(gxx),probe_image(clangxx),
    ...configs.map(name=>metadataVersion(path.join(sdk,'cmake','zephyr','llvm',name)))]);
  if (gnu && (!cpp || gnuCpp)) options.push({id:'sdk:gnu',family:'gnu',label:'GNU · '+triplet,path:gcc,
    source:'sdk',compatibility:'sdk',variant:families?'zephyr/gnu':'zephyr'});
  if (llvm && (!cpp || llvmCpp) && available.every(Boolean)) {
    const label=target ? 'LLVM · Clang · '+target : 'LLVM · Clang';
    options.push({id:'sdk:llvm',family:'llvm',label,path:clang,
      source:'sdk',compatibility:'sdk',variant:'zephyr/llvm'});
  }
  return {options,triplet};
}

function cross_prefix(file) {
  const suffix = process.platform === 'win32' ? /gcc\.exe$/i : /gcc$/;
  const name = path.basename(file);
  if (!suffix.test(name) || !name.replace(suffix,'').endsWith('-')) return;
  return file.replace(suffix,'');
}

// A parent timestamp does not change when an existing installation gains
// generic.cmake or its package descriptor. Cache names, never validity.
const candidates = {
  bin:item=>cross_prefix(item.name),
  root:item=>item.isDirectory() && !item.name.startsWith('.'),
  variants:item=>item.isDirectory() && /^[\w][\w.+-]*$/.test(item.name),
  // find_package(Zephyr-sdk CONFIG) probes <name>* without regard to case.
  // Keep the actual path and let select_sdk verify both package files.
  packages:item=>(item.isDirectory() || item.isSymbolicLink()) && /^zephyr-sdk/i.test(item.name)
};

function candidateNames(dir, kind='bin') {
  return probeCompilerPath('names-'+kind,dir,()=>readCandidateNames(dir,kind));
}

async function readCandidateNames(dir, kind) {
  try {
    const info=await fs.stat(dir,{bigint:true});
    if (!info.isDirectory()) return [];
    const key=kind+':'+fileVersion(dir,info);
    const settled=settledVersion(info);
    return await compilerDirectories.read(key,async()=>{
      const files=await fs.readdir(dir,{withFileTypes:true});
      const entries=files.filter(candidates[kind]);
      if (kind==='packages') return entries.map(item=>({name:item.name,link:item.isSymbolicLink()}));
      return entries.map(item=>item.name);
    },()=>settled);
  } catch (error) {
    if (unavailable(error)) return [];
    throw error;
  }
}

// PATH and an explicit prefix can spell the same Windows directory with
// different casing. Only resolve collisions, since separate case-sensitive
// installations must still be offered as separate choices.
function crossDirectoryGroups(dirs) {
  const groups=new Map();
  for (const dir of dirs) {
    const key=process.platform==='win32' ? dir.toLowerCase() : dir;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(dir);
  }
  return [...groups.values()];
}

async function cross_catalog(s, env, prefix, sdk, triplet, facts) {
  // Prefer the spelling supplied by CROSS_COMPILE for a stable selection ID.
  const directory = dir=>path.join(dir,'.');
  const dirs = new Set();
  if (prefix && path.isAbsolute(prefix)) dirs.add(directory(path.dirname(prefix)));
  for (const dir of hostBinDirectories(env)) dirs.add(directory(dir));
  const roots = new Set([s.folder.uri.fsPath,s.manifest?.root?.fsPath].filter(Boolean).map(directory));
  for (const root of roots) {
    dirs.add(path.join(root,'bin'));
    for (const name of await candidateNames(root,'root')) dirs.add(path.join(root,name,'bin'));
  }
  const installations=[].concat(sdk || []);
  const cpp=requiresCpp(facts);
  async function scan(dir) {
    const in_sdk=installations.some(root=>under(root,dir));
    if (in_sdk && (!prefix || path.relative(path.dirname(prefix),dir))) return [];
    const items = [];
    for (const name of await candidateNames(dir)) {
      const file = path.join(dir,name), value = cross_prefix(file);
      if (in_sdk && path.relative(value,prefix)) continue;
      if (!await probe_image(file)) continue;
      // Applying this candidate saves an absolute CROSS_COMPILE prefix.
      // A different PATH entry cannot supply its C++ driver.
      if (cpp && !await probe_image(value+'g++'+executableSuffix)) continue;
      const machine = name.split('-')[0];
      const matches = machine === (triplet?.split('-')[0] || facts.arch);
      items.push({id:'cross:'+path.normalize(file),family:'gnu',source:prefix && path.normalize(value)===path.normalize(prefix)?'prefix':'path',
        compatibility:matches?'architecture':'unverified',label:name,path:file,prefix:value,variant:'cross-compile'});
    }
    return items;
  }
  async function scanGroup(group) {
    if (group.length===1) return scan(group[0]);
    const seen=new Set(), result=[];
    for (const dir of group) {
      const real=await physicalDirectory(dir);
      if (real && seen.has(real)) continue;
      if (real) seen.add(real);
      result.push(...await scan(dir));
    }
    return result;
  }
  // A large workspace can contribute hundreds of mostly absent bin paths.
  // Keep a limited number of reads in flight and preserve the search order.
  const groups=crossDirectoryGroups(dirs), pending=groups.entries(), rows=[];
  async function worker() {
    for (const [index,group] of pending) rows[index]=await scanGroup(group);
  }
  await Promise.all(Array.from({length:Math.min(8,groups.length)},worker));
  return [...new Map(rows.flat().map(row=>[path.normalize(row.path),row])).values()]
    .sort((a,b)=>a.label.localeCompare(b.label)||a.path.localeCompare(b.path));
}

function under(parent,child) {
  const relative=path.relative(parent,child);
  return !path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep);
}

/** CMake can be given the SDK itself or a directory containing versioned SDK installations. */
async function sdk_directory(hint,package_dir) {
  const matches=await sdk_directories(hint,package_dir,false);
  return matches[0];
}

async function sdk_directories(hint,package_dir,all=true) {
  const recorded=package_dir && path.dirname(package_dir);
  // A CMake record outside the explicit search root cannot be selected.
  // Exclude it before any disk access, including when it points to a slow mount.
  const preferred=recorded && (!hint || (path.relative(hint,recorded) && under(hint,recorded))) ? recorded : undefined;
  return probeCompilerPath('sdk',JSON.stringify([hint,preferred,all]),()=>select_sdk(hint,preferred,all));
}

// Check junctions and symbolic links again on every refresh. An existing
// link can move independently of a cached parent directory listing.
async function physicalDirectory(dir) {
  return probeCompilerPath('package-realpath',dir,async()=>{
    try {return await fs.realpath(dir);}
    catch (error) {
      if (unavailable(error) || error.code==='ELOOP') return;
      throw error;
    }
  });
}

async function select_sdk(hint,preferred,all) {
  const valid=async dir=>dir && Boolean(await declaration(path.join(dir,'sdk_version'))) &&
    Boolean(await declaration(path.join(dir,'cmake','Zephyr-sdkConfig.cmake')));
  if (!hint) return await valid(preferred) ? [preferred] : [];
  if (await valid(hint)) return [hint];

  // Keep the configured spelling for CMake and stable selection IDs. Use
  // physical paths only to confine automatic discovery and deduplicate.
  const matches=[],seen=new Set();
  let root;
  async function identify(dir) {
    root ??= physicalDirectory(hint);
    const [base,real]=await Promise.all([root,physicalDirectory(dir)]);
    if (base && real && under(base,real)) return path.relative(base,real);
  }
  const key=name=>process.platform==='win32' ? name.toLowerCase() : name;
  if (preferred) {
    const relative=await identify(preferred);
    if (relative && await valid(preferred)) {
      if (!all) return [preferred];
      matches.push(preferred);
      seen.add(key(relative));
    }
  }
  const entries=await candidateNames(hint,'packages');
  const dirs=[],links=[];
  for (const {name,link} of entries) {
    const dir=path.join(hint,name);
    if (matches.length && !path.relative(dir,preferred)) matches[0]=dir;
    else if (link) links.push(dir);
    else if (!seen.has(key(name))) {
      dirs.push(dir);
      seen.add(key(name));
    }
  }
  // Check ordinary packages first. Delay resolving aliases until they are
  // needed so two distinct SDKs still end an automatic scan immediately.
  const batchSize=4;
  for (const paths of [dirs,links]) {
    for (let start=0;start<paths.length;start+=batchSize) {
      let batch=paths.slice(start,start+batchSize);
      if (paths===links) {
        const targets=await Promise.all(batch.map(identify));
        batch=batch.filter((dir,i)=>{
          const relative=targets[i];
          if (!relative || seen.has(key(relative))) return false;
          seen.add(key(relative));
          return true;
        });
      }
      const results=await Promise.all(batch.map(valid));
      for (const [index,found] of results.entries()) {
        if (!found) continue;
        if (!all && matches.length) return [];
        matches.push(batch[index]);
      }
    }
  }
  return matches;
}

module.exports = {sdk_directories,toolchain_variants,board_facts,platform_architecture,sdk_directory,sdk_catalog,sdk_triplet,incompatible_sdk,cross_catalog,cross_prefix,executable,same_sdk_parent};
