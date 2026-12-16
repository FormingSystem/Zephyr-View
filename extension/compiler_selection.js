'use strict';

const path = require('node:path');
const vscode = require('vscode');
const {toolchainDirectory,compilerVariant}=require('./environmentValues');
const {compilerLanguages, toolPaths, sameToolPath, displayedValue, parseDefinition} = require('./buildVariables');
const {hasCurrentBuild} = require('./target');
const {boardCatalogBase} = require('./boardCatalog');
const {hostBinDirectories} = require('./hostExecutables');
const {registered_sdk} = require('./sdkRegistry');
const {board_facts,sdk_directories,sdk_catalog,cross_catalog,cross_prefix,executable,same_sdk_parent} = require('./compiler_catalog');

const sdk_key = 'ZEPHYR_SDK_INSTALL_DIR';
const variant_key = 'ZEPHYR_TOOLCHAIN_VARIANT';
const prefix_key = 'CROSS_COMPILE';
const family_key = 'TOOLCHAIN_VARIANT_COMPILER';
const compiler_key = 'CMAKE_C_COMPILER';
const same_file = (left,right) => Boolean(left && right && !path.relative(left,right));
const cmake_prefix = value => process.platform==='win32' && typeof value==='string' ? value.replaceAll('\\','/') : value;
const key = (s,target) => 'compiler.v1:'+JSON.stringify([s.folder.uri.toString(),path.normalize(target.app),target.board]);
const scope = s => JSON.stringify([key(s,s.setup),s.build.fsPath]);
const compiler_inputs = new Set([variant_key,prefix_key,family_key,...Object.keys(compilerLanguages),'CMAKE_TOOLCHAIN_FILE']);

function compiler_definitions(args) {
  return new Map(args.map(parseDefinition).filter(Boolean).map(entry=>[entry.name,entry.value]));
}

function manual_args(text) {
  return (text || '').split(/\r?\n/).filter(line=>line.trim()).map(line=>'-D'+line.trimStart().replace(/^-D/,''));
}

function board_prefix_key(target) {
  const identifier=(target || '').replace(/@[^/]*/,'');
  const normalized=(identifier.includes('/') ? identifier : identifier+'/').replaceAll('/','_');
  return prefix_key+'_'+normalized;
}

// zephyr_get checks the cache (including -D updates) before the environment,
// then the qualified board key before the global key within each scope.
function cross_prefix_for(target,{defs,cache,env,saved}) {
  const scoped=board_prefix_key(target);
  return defs?.get(scoped) ?? cache?.get(scoped) ?? defs?.get(prefix_key) ?? cache?.get(prefix_key) ??
    saved?.[scoped] ?? env?.[scoped] ?? saved?.[prefix_key] ?? env?.[prefix_key];
}

/** Only the active board's qualified prefix may be replaced; unrelated board declarations pass through. */
function project_compiler_inputs(args,target) {
  const scoped=board_prefix_key(target);
  const retained=[],replaced=[];
  for (const arg of args) {
    const entry=parseDefinition(arg);
    if (entry && (compiler_inputs.has(entry.name) || entry.name===scoped)) replaced.push(arg);
    else retained.push(arg);
  }
  return {retained,replaced};
}

function signature(inputs) {
  return JSON.stringify(inputs.map(arg=>{
    const {name,type,value}=parseDefinition(arg);
    return [name,type || '',value];
  }));
}

function effective_choice(record,inputs,s,defs) {
  // A version pin belongs to the parent directory the user selected.
  // A new root or explicit project definition must take precedence.
  if (record?.sdkRoot && (defs.has(sdk_key) || !same_sdk_parent(record.sdk_hint,s.environment?.[sdk_key]))) return;
  return record?.variant && (record.signature || '[]')===signature(inputs) ? record : undefined;
}

/** A later edit to compiler inputs gives that application back to its manual definitions. */
async function forget_changed_choices(context,s,args) {
  const prefix='compiler.v1:'+JSON.stringify([s.folder.uri.toString(),path.normalize(s.setup.app)]).slice(0,-1)+',';
  const keys=context.workspaceState.keys?.() || [key(s,s.setup)];
  const updates=[];
  for(const name of keys.filter(candidate=>candidate.startsWith(prefix))){
    const record=context.workspaceState.get(name);
    if(!record?.variant)continue;
    const board=record.target || JSON.parse(name.slice('compiler.v1:'.length))[2];
    const {replaced}=project_compiler_inputs(args,board);
    if(!effective_choice(record,replaced,s,compiler_definitions(args)))updates.push(context.workspaceState.update(name,undefined));
  }
  await Promise.all(updates);
}

function mode(variant) {
  if (/^zephyr(?:\/|$)/.test(variant)) return 'sdk';
  return variant === 'cross-compile' ? 'cross' : 'other';
}

function variant_matches(cache, value) {
  const [variant,family]=value.split('/');
  return cache.get(variant_key)===variant && (!family || cache.get(family_key)===family);
}

function matches_selection(cache, choice, environment={}) {
  if (!variant_matches(cache,choice.variant)) return false;
  const actual = cache.get(compiler_key);
  if (choice.prefix) return actual ? same_file(cross_prefix(actual),choice.prefix) : same_file(cache.get(prefix_key),choice.prefix);
  if (!choice.path || !actual) return true;
  const hint=environment.ZEPHYR_SDK_INSTALL_DIR || '';
  if (hint && choice.sdk_hint!==undefined && !same_file(hint,choice.sdk_hint)) {
    const relative=path.relative(hint,actual);
    return !path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep);
  }
  return same_file(actual,choice.path);
}

// Group only equivalent executable paths recorded by this image. A shared
// basename or an SDK recommendation is not evidence of a shared driver.
function recorded_compilers(cache) {
  const groups=[];
  for (const [name,language] of Object.entries(compilerLanguages)) {
    const file=cache.get(name);
    if (!file || /(^|-)NOTFOUND$/.test(file) || displayedValue(name,file).hidden) continue;
    let group=groups.find(item=>sameToolPath(item.file,file));
    if (!group) {
      group={file,languages:[]};
      groups.push(group);
    }
    group.languages.push(language);
  }
  return groups;
}

function changed_compilers(cache,defs) {
  return Object.keys(compilerLanguages).filter(name=>{
    const requested=defs.get(name), recorded=cache.get(name);
    return requested && path.isAbsolute(requested) && recorded && path.isAbsolute(recorded) &&
      !sameToolPath(requested,recorded);
  });
}

/** Add official CMake inputs to both build modes. A previously generated compiler cannot be changed in-place. */
function compiler_request(context,s,target,args) {
  const record=context.workspaceState.get(key(s,target));
  const {retained,replaced}=project_compiler_inputs(args,record?.target || target.board);
  const defs=compiler_definitions(args);
  const choice=effective_choice(record,replaced,s,defs);
  const explicit=replaced[0]?.slice(2);
  const cache=s.target.cache;
  const generated=target.cacheStatus==='current' && s.target.generated;
  const cached=generated && cache.get(compiler_key);
  if (!choice && (!record?.reset_build || explicit)) {
    const variant=defs.get(variant_key) || s.saved?.[variant_key] || s.environment?.[variant_key] ||
      (generated && cache.get(variant_key));
    const prefix=cross_prefix_for(record?.target || target.board,{defs,cache:generated?cache:undefined,env:s.environment,saved:s.saved});
    const toolchain=defs.get('CMAKE_TOOLCHAIN_FILE');
    const changed=(variant && !variant_matches(cache,variant)) ||
      (defs.has(family_key) && cache.get(family_key)!==defs.get(family_key)) ||
      (toolchain && !sameToolPath(cache.get('CMAKE_TOOLCHAIN_FILE'),toolchain)) ||
      (variant==='cross-compile' && prefix && path.isAbsolute(prefix) && !same_file(prefix,cross_prefix(cached || '')));
    return {args,explicit,conflict:Boolean((cached && changed) || (generated && changed_compilers(cache,defs).length))};
  }
  if (record.reset_build) {
    const conflict=cached && same_file(s.build.fsPath,record.reset_build) && matches_selection(s.target.cache,record.previous,s.environment);
    return {args,conflict:Boolean(conflict)};
  }
  const additions=['-D'+variant_key+'='+record.variant];
  if(record.sdkRoot)additions.push('-D'+sdk_key+'='+cmake_prefix(record.sdkRoot));
  if(record.prefix)additions.push('-D'+prefix_key+'='+cmake_prefix(record.prefix));
  const stale_files=record.previous_files && same_file(s.build.fsPath,record.previous_files.build) &&
    record.previous_files.inputs.some(([name,value])=>cache.get(name)===value);
  const conflict=cached && (stale_files || !matches_selection(s.target.cache,record,s.environment));
  return {args:[...additions,...retained],conflict:Boolean(conflict)};
}

/** Zephyr stores zephyr/gnu as two cache fields, and CMake normalizes paths on Windows. */
function definition_matches(cache,entry,types) {
  if(entry.name===variant_key)return variant_matches(cache,entry.value);
  if(entry.name===prefix_key && path.isAbsolute(entry.value))return same_file(cache.get(prefix_key),entry.value);
  const cached=cache.get(entry.name);
  if (cached===entry.value) return true;
  if (toolPaths.has(entry.name)) return sameToolPath(cached,entry.value);
  if (cached===undefined || (entry.type ?? types?.get(entry.name))!=='BOOL') return false;
  // CMake may write TRUE to a BOOL entry passed as ON. String and path entries retain literal spelling.
  const truthy=/^(1|ON|YES|TRUE|Y)$/i, falsy=/^(0|OFF|NO|FALSE|N|IGNORE|NOTFOUND|)$/i;
  return (truthy.test(cached) && truthy.test(entry.value)) || (falsy.test(cached) && falsy.test(entry.value));
}

function default_variant(s, cache, defs) {
  const cached=cache?.get(variant_key);
  const variant=defs?.get(variant_key) || s.environment[variant_key] || cached || 'zephyr';
  // A combined variant already supplies the compiler. Reuse a cached
  // family only when it belongs to the same toolchain as this request.
  if (variant.includes('/')) return variant;
  const family=defs?.get(family_key) ?? (cached===variant ? cache.get(family_key) : undefined);
  return compilerVariant(variant,family) || variant;
}

// A family change can reuse a configured SDK, but never select a different
// installation by directory order. Keep an explicit pin separate from a
// stale CMake driver while the new target is waiting for configuration.
function versionedRecommendation(options, variant, configured, saved) {
  if (saved?.sdkRoot) return options.find(row=>row.id===saved.id)?.id;
  // Adding a second installation turns a family ID into a versioned ID.
  // Suggest the original executable only. Applying the suggestion is what
  // pins its directory, so discovery never changes configure arguments.
  if (saved) return options.find(row=>row.variant===saved.variant &&
    same_sdk_parent(row.path,saved.path))?.id;
  const current=options.find(row=>same_file(row.path,configured));
  if (!current) return;
  const family=variant.split('/')[1];
  if (!family || current.family===family) return current.id;
  return options.find(row=>row.sdkRoot===current.sdkRoot && row.family===family)?.id;
}

function recommendation(options, variant, configured, env_prefix) {
  if(mode(variant)==='sdk') {
    const family=variant.split('/')[1];
    const sdk=options.filter(row=>row.source==='sdk');
    if(family)return sdk.find(row=>row.family===family)?.id;
    // A recommendation is not a configure override. The user can explicitly
    // apply Clang even when the checkout's implicit default is GCC.
    return (sdk.find(row=>same_file(row.path,configured)) || sdk.find(row=>row.family==='gnu') ||
      (sdk.length===1 ? sdk[0] : undefined))?.id;
  }
  if(mode(variant)==='cross'){
    if(env_prefix!==undefined){
      if(!env_prefix)return;
      const matching=options.filter(row=>row.prefix && (path.isAbsolute(env_prefix) ? same_file(row.prefix,env_prefix) :
        path.basename(env_prefix)===env_prefix && same_file(path.basename(row.prefix),env_prefix)));
      return matching.length===1 ? matching[0].id : undefined;
    }
    const known=options.find(row=>row.prefix && same_file(row.path,configured));
    const matching=options.filter(row=>row.prefix && row.compatibility==='architecture');
    return known?.id || (matching.length===1 ? matching[0].id : undefined);
  }
}

// Match every compatible package under an explicit parent, but never pick
// an installation by filesystem order. Bound reads across large SDK stores.
async function installed_compilers(s,env,base,defs,cache,facts,saved) {
  // The versioned ID includes the path. Preserve its original spelling only
  // after effective_choice confirms this is still the same SDK parent.
  const hint=defs.get(sdk_key) || (saved?.sdkRoot && saved.sdk_hint) || env[sdk_key] || cache?.get(sdk_key);
  const parent=Boolean(env[sdk_key] && !defs.has(sdk_key));
  let roots=await sdk_directories(hint && path.resolve(s.setup.app,hint),cache?.get('Zephyr-sdk_DIR'),parent);
  if (!roots.length && !hint) roots=await sdk_directories(await registered_sdk(base,s.tools?.cmake,env),undefined,false);
  const multiple=roots.length>1 || Boolean(saved?.sdkRoot);
  const options=[],triplets=new Set();
  let incompatible=0;
  for(let start=0;start<roots.length;start+=3) {
    const batch=roots.slice(start,start+3);
    const results=await Promise.all(batch.map(root=>sdk_catalog(root,base,facts)));
    for(const [i,result] of results.entries()) {
      if(result.reason==='unsupported')incompatible++;
      if(result.triplet)triplets.add(result.triplet);
      const sdkRoot=batch[i];
      for(const row of result.options) {
        options.push(multiple?{...row,sdkRoot,id:row.id+'@'+sdkRoot,label:path.basename(sdkRoot)+' · '+row.label}:row);
      }
    }
  }
  const reason=!roots.length?'sdk':incompatible===roots.length?'unsupported':multiple?'versions':undefined;
  return {roots,options,multiple,reason,triplet:triplets.size===1?[...triplets][0]:undefined};
}

async function compiler_choices(context,s) {
  if(!s?.folder || !s.setup?.app || !s.build)return {mode:'other',reason:'selectBoard',options:[]};
  const env=s.environment || process.env;
  const cache=hasCurrentBuild(s) ? s.target.cache : undefined;
  const record=context.workspaceState.get(key(s,s.setup));
  const facts=vscode.workspace.isTrusted && s.setup.board ? await board_facts(s,env) : {};
  const target=facts.target || record?.target || s.setup.board;
  const args=manual_args(s.setup.argsText);
  const {replaced}=project_compiler_inputs(args,target);
  const defs=compiler_definitions(args);
  const saved=effective_choice(record,replaced,s,defs);
  const requestedDefinitions=replaced.map(arg=>arg.slice(2)), requested=requestedDefinitions[0];
  const resetting=record?.reset_build && same_file(record.reset_build,s.build.fsPath);
  const variant=saved?.variant || default_variant(s,resetting?undefined:cache,defs);
  const result={scope:scope(s),target,mode:mode(variant),variant,requested,requestedDefinitions,overridden:Boolean(saved),options:[]};
  if(!vscode.workspace.isTrusted)return {...result,reason:'trust'};
  if(s.setup.cacheStatus==='current') {
    result.drivers=recorded_compilers(s.target.cache);
    result.incomplete=!cache;
    const recorded=result.drivers.find(item=>item.languages.includes('C'))?.file;
    if (recorded) {
      if(cache)result.configured=recorded;
      else result.incompleteCompiler=recorded;
    }
    if (!saved && s.target.generated) result.changedCompilers=changed_compilers(s.target.cache,defs);
  }
  if(!s.setup.board)return {...result,reason:'selectBoard'};
  result.directoryKey=toolchainDirectory(variant);
  const base=await boardCatalogBase(s,env);
  const {roots,options,triplet,multiple,reason:sdkReason}=await installed_compilers(s,env,base,defs,cache,facts,saved);
  const prefix=saved?.prefix ?? cross_prefix_for(target,{defs,cache,env,saved:s.saved});
  const external=await cross_catalog(s,env,prefix,roots,triplet,facts);
  const choices=[...options,...external].map(row=>({...row,selected:row.id===saved?.id,
    compatibility:same_file(row.path,result.configured)?'configured':row.compatibility,
    setting:variant_key+'='+row.variant+(row.sdkRoot?' · '+sdk_key+'='+cmake_prefix(row.sdkRoot):'')+
      (row.prefix?' · '+prefix_key+'='+cmake_prefix(row.prefix):'')}));
  const recommend=multiple && result.mode==='sdk'
    ? versionedRecommendation(options,variant,resetting ? undefined : result.configured,saved)
    : recommendation(choices,variant,result.configured,prefix);
  const offerPin=!saved ? options.length>0 : !saved.sdkRoot && Boolean(recommend);
  const reason=requested && !saved?'explicit':!facts.arch?'architecture':
    result.mode==='sdk' && sdkReason && (sdkReason!=='versions' || offerPin)?sdkReason:
    !choices.length && !result.directoryKey?'unavailable':undefined;
  return {...result,reason,architecture:facts.arch,architecture_source:facts.source,triplet,options:choices,
    recommendedId:requested && !saved?undefined:recommend};
}

function can_save(s, requested_scope, still_current) {
  return Boolean(s?.folder && s.setup?.app && s.setup.board && s.build && vscode.workspace.isTrusted &&
    scope(s)===requested_scope && (!still_current || still_current()));
}

function save_choice(context,s,row,catalog) {
  const inputs=project_compiler_inputs(manual_args(s.setup.argsText),catalog.target).replaced;
  const record={id:row.id,variant:row.variant,prefix:row.prefix,path:row.path,target:catalog.target,signature:signature(inputs)};
  if(row.sdkRoot)record.sdkRoot=row.sdkRoot;
  if(row.source==='sdk')record.sdk_hint=s.environment.ZEPHYR_SDK_INSTALL_DIR || '';
  if (catalog.configured) {
    const compiler_files=new Set(['CMAKE_TOOLCHAIN_FILE','CMAKE_CXX_COMPILER','CMAKE_ASM_COMPILER']);
    if (!same_file(catalog.configured,row.path))compiler_files.add(compiler_key);
    const previous=[...compiler_definitions(inputs)].filter(([name,value])=>compiler_files.has(name) &&
      s.target.cache.get(name)!==undefined && (same_file(value,s.target.cache.get(name)) || value===s.target.cache.get(name)));
    if(previous.length)record.previous_files={build:s.build.fsPath,inputs:previous.map(([name])=>[name,s.target.cache.get(name)])};
  }
  return context.workspaceState.update(key(s,s.setup),record);
}

async function select_compiler(context,s,id,requested_scope,still_current) {
  if(!can_save(s,requested_scope,still_current))return false;
  const catalog=await compiler_choices(context,s);
  if(!can_save(s,requested_scope,still_current))return false;
  if(id==='auto'){
    const old=context.workspaceState.get(key(s,s.setup));
    if(!old?.variant)return true;
    const inherited=default_variant(s,undefined);
    const default_match=!old.sdkRoot && (old.variant===inherited || (inherited==='zephyr' && old.variant==='zephyr/gnu')) &&
      (!old.prefix || same_file(old.prefix,cross_prefix_for(catalog.target,{env:s.environment,saved:s.saved})));
    const reset=old?.variant && !default_match && catalog.configured && matches_selection(s.target.cache,old,s.environment);
    await context.workspaceState.update(key(s,s.setup),reset?{reset_build:s.build.fsPath,previous:old}:undefined);
    return true;
  }
  const row=catalog.options.find(option=>option.id===id);
  if(!row)return false;
  await save_choice(context,s,row,catalog);
  return true;
}

async function pick_cross_compiler(s,typed) {
  const invalid=()=>Error(vscode.l10n.t('Select an executable with a GCC tool prefix ending in a dash.'));
  const pick=(prefix,file)=>({id:'cross:'+path.normalize(file),path:file,variant:'cross-compile',prefix});
  if(typed){
    const value=await vscode.window.showInputBox({title:'CROSS_COMPILE',prompt:vscode.l10n.t('Enter a GCC tool prefix ending in a dash.')});
    if(!value?.trim())return false;
    const input=process.platform==='win32' ? value.trim().replace(/^"([^"]+)"$/,'$1') : value.trim();
    if(!input.endsWith('-'))throw invalid();
    // Follow discovery's host PATH rules, including quoted Windows entries.
    // Explicit relative paths are always resolved from the selected project.
    const paths=input===path.basename(input) ? hostBinDirectories(s.environment) : [];
    const seen=new Set();
    for(const dir of [s.folder.uri.fsPath,...paths]){
      const prefix=path.resolve(dir,input);
      if(seen.has(prefix))continue;
      seen.add(prefix);
      const file=prefix+(process.platform==='win32'?'gcc.exe':'gcc');
      if(await executable(file))return pick(prefix,file);
    }
    throw invalid();
  }
  const picked=await require('./fileDialogs').pickFile({title:vscode.l10n.t('Select the cross GCC executable'),defaultUri:s.folder.uri});
  if(!picked || picked.scheme!=='file')return false;
  const prefix=cross_prefix(picked.fsPath);
  if(!prefix || !await executable(picked.fsPath))throw invalid();
  return pick(prefix,picked.fsPath);
}

async function choose_external_compiler(context,s,requested_scope,typed,still_current) {
  if(!can_save(s,requested_scope,still_current))return false;
  const catalog=await compiler_choices(context,s);
  if(!can_save(s,requested_scope,still_current))return false;
  const selected=await pick_cross_compiler(s,typed);
  if(!selected)return false;
  if(!can_save(s,requested_scope,still_current))return false;
  await save_choice(context,s,selected,catalog);
  return true;
}

module.exports={compiler_choices,select_compiler,choose_external_compiler,pick_cross_compiler,compiler_request,definition_matches,cmake_prefix,forget_changed_choices};
