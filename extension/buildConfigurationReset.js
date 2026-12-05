'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {cacheEntries}=require('./cmake_cache');
const {imageDomains}=require('./sysbuild');

// Generated configuration only. In particular, retain object files, Ninja's
// dependency/command logs and content-stable generated compiler input headers.
const kconfigFiles=['.config','.config.old','.cmake.dotconfig.checksum','.config-trace.json','.config-trace.pickle',
  'misc/generated/extra_kconfig_options.conf'];
const cmakeFiles=['compile_commands.json','build_info.yml','CMakeCache.txt'];
const imageFiles=[...kconfigFiles.map(name=>'zephyr/'+name),'zephyr/zephyr.dts','zephyr/runners.yaml',...cmakeFiles];
const systemFiles=[...kconfigFiles.map(name=>'_sysbuild/'+name),'domains.yaml',...cmakeFiles];
const same=(a,b)=>Boolean(a && b && path.isAbsolute(a) && path.isAbsolute(b) && !path.relative(a,b));
function inside(root,item) {
  const relative=path.relative(root,item);
  return relative!=='' && relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
}

function recordedDirectory(cache,dir) {
  const recorded=cache?.get('CMAKE_CACHEFILE_DIR');
  return !recorded || same(dir,recorded);
}

function imageOwner(cache,dir,app,board) {
  if (!cache || cache.get('CMAKE_PROJECT_NAME')==='sysbuild_toplevel') return false;
  const selected=cache.get('CACHED_BOARD') || cache.get('BOARD');
  return same(app,cache.get('APPLICATION_SOURCE_DIR') || cache.get('CMAKE_HOME_DIRECTORY')) &&
    recordedDirectory(cache,dir) && (!board || !selected || board===selected);
}

function systemOwner(cache,root,app,board) {
  const recorded=cache?.get('CACHED_BOARD') || cache?.get('BOARD');
  return cache?.get('CMAKE_PROJECT_NAME')==='sysbuild_toplevel' &&
    same(app,cache.get('APP_DIR')) && recordedDirectory(cache,root) && (!board || !recorded || board===recorded);
}

/** Use the same selection and cache as the Configure button, including failed configurations. */
function canClearConfiguration(s) {
  const root=s?.build?.fsPath,app=s?.setup?.app,target=s?.target;
  if (!root || !app || !['file','vscode-remote'].includes(s.build.scheme) || !target?.cacheFile ||
      !path.isAbsolute(root) || root===path.parse(root).root || !path.isAbsolute(app) ||
      same(root,app) || inside(root,app) || s.setup.cacheStatus==='conflict') return false;
  if (!target.system) return imageOwner(target.cache,root,app,s.setup.board);
  const hasImage=!same(target.buildDir?.fsPath,root);
  if (!systemOwner(target.system.cache,root,app,hasImage?undefined:s.setup.board)) return false;
  const main=target.system.main?.dir;
  if (hasImage)
    return Boolean(main && inside(root,main) && same(main,target.buildDir?.fsPath) && imageOwner(target.cache,main,app,s.setup.board));
  return !main || inside(root,main);
}

/** Bind a displayed action to its exact application, board and build tree. */
function configurationResetScope(s) {
  return canClearConfiguration(s)
    ? JSON.stringify([s.folder?.uri.toString(), s.setup.app, s.setup.board, s.build.fsPath, Boolean(s.target.system),s.target.system?.main?.dir])
    : undefined;
}

function ownershipError() {
  return Error('The generated configuration no longer matches the selected application, board or build directory.');
}

/** Resolve the parent too, so a zephyr/ or _sysbuild/ junction cannot redirect a reset. */
async function localFile(root,file) {
  try {
    const stat=await fs.lstat(file);
    if (!stat.isFile() || !same(await fs.realpath(file),file) || !inside(root,file)) throw ownershipError();
    return true;
  } catch (error) {
    if (error.code==='ENOENT') return false;
    throw error;
  }
}

async function localText(root,file) {
  return await localFile(root,file)?fs.readFile(file,'utf8'):'';
}

async function configurationFiles(s,root) {
  const {app,board}=s.setup,system=s.target.system;
  const cacheAt=async dir=>cacheEntries(await localText(root,path.join(dir,'CMakeCache.txt'))).cache;
  const rootCache=await cacheAt(root);
  if (!system) {
    if (!imageOwner(rootCache,s.build.fsPath,app,board)) throw ownershipError();
    return imageFiles.map(name=>path.join(root,name));
  }
  if (!systemOwner(rootCache,s.build.fsPath,app,same(s.target.buildDir?.fsPath,s.build.fsPath)?board:undefined)) throw ownershipError();
  const domainText=await localText(root,path.join(root,'domains.yaml'));
  const image=imageDomains(domainText,s.build.fsPath)?.main?.dir;
  if ((domainText && !image) || (!!image!==!!system.main) || (image && !same(image,system.main.dir))) throw ownershipError();
  const files=[];
  if (image) {
    if (!inside(s.build.fsPath,image)) throw ownershipError();
    const dir=path.join(root,path.relative(s.build.fsPath,image)),cache=await cacheAt(dir);
    if (cache.size) {
      if (!imageOwner(cache,image,app,board)) throw ownershipError();
      files.push(...imageFiles.map(name=>path.join(dir,name)));
    } else if (!same(s.target.buildDir?.fsPath,s.build.fsPath)) throw ownershipError();
  }
  return files.concat(systemFiles.map(name=>path.join(root,name)));
}

/** Stage the verified files by rename. A locked file or a failed rename restores prior entries. */
async function clearConfiguration(s,stillCurrent=()=>true) {
  if (!canClearConfiguration(s) || !stillCurrent()) throw ownershipError();
  const root=await fs.realpath(s.build.fsPath),app=await fs.realpath(s.setup.app);
  if (same(root,app) || inside(root,app) || root===path.parse(root).root || await localFile(root,path.join(root,'CMakeLists.txt')))
    throw ownershipError();
  const candidates=await configurationFiles(s,root);
  const files=[];
  for (const file of candidates) if (await localFile(root,file)) files.push(file);
  if (!stillCurrent() || !files.length) throw ownershipError();
  const staging=await fs.mkdtemp(path.join(root,'.zephyr-view-reset-')),moved=[];
  try {
    for (const file of files) {
      const backup=path.join(staging,String(moved.length));
      await fs.rename(file,backup);moved.push({file,backup});
    }
  } catch (error) {
    for (const {file,backup} of moved.reverse()) await fs.rename(backup,file);
    await fs.rmdir(staging);
    throw error;
  }
  for (const {backup} of moved) await fs.unlink(backup);
  await fs.rmdir(staging);
  return files.length;
}

module.exports={canClearConfiguration,clearConfiguration,configurationResetScope};
