'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {assignments} = require('./media/kconfigFields');
const {hasCurrentBuild,displayedValue} = require('./buildVariables');
const {sameCheckout} = require('./checkout');

function settingName(query) {
  const name = query.trim();
  return /^CONFIG_\w+$/i.test(name) ? name : undefined;
}

async function configurationSource(snapshot,root) {
  if (!root || !snapshot?.setup || !hasCurrentBuild(snapshot)) return;
  const {target} = snapshot;
  const dir = target.buildDir;
  if (dir?.scheme !== 'file' || !target.zephyrBase || target.conflictingRunnerMetadata) return;
  for (const base of [target.zephyrBase,target.system?.cache?.get('ZEPHYR_BASE')]) {
    if (base && (!path.isAbsolute(base) || !await sameCheckout(base,root).catch(()=>false))) return;
  }
  // readTarget resolves the main image for sysbuild. Never take a sibling
  // image, the system's _sysbuild/.config or the application's prj.conf.
  const file = path.join(dir.fsPath,'zephyr','.config');
  const board = target.board;
  const app = target.app?.fsPath;
  return {key:JSON.stringify([file,app,board,root]),dir,file,board,app:app && path.basename(app)};
}

function indexSettings(text) {
  const rows = new Map();
  let offset=0, line=1;
  for (const entry of assignments(text)) {
    while (offset<entry.start) if (text[offset++]==='\n') line++;
    const {key,value} = entry;
    if (rows.has(key) || !value || !/^\s*(?:#.*)?$/.test(entry.suffix)) {
      rows.set(key,{name:key,state:'ambiguous'});
      continue;
    }
    const {hidden} = displayedValue(key,value);
    const column = entry.indent.length + (entry.unset ? 2 : 0);
    const row = {name:key,line,column,state:hidden?'hidden':'found'};
    if (!hidden) row.value=value.length>180 ? value.slice(0,179)+'…' : value;
    rows.set(key,row);
  }
  return rows;
}

async function fileStamp(source) {
  const [root,file] = await Promise.all([fs.realpath(source.dir.fsPath),fs.realpath(source.file)]);
  if (path.relative(root,file)!==path.join('zephyr','.config')) return;
  const stat=await fs.stat(file,{bigint:true});
  if (stat.isFile() && stat.size>0 && stat.size<=4*1024*1024) {
    return [stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join('/');
  }
}

// One bounded, lazily opened image per manual. All names in a section share
// the same stamp and parse. Navigation still checks the file without a watcher.
class ManualConfiguration {
  constructor(api,changed) {
    this.api=api;
    this.changed=changed;
  }

  select(source) {
    if (source?.key===this.source?.key) return false;
    this.watcher?.dispose();
    this.watcher=this.cache=undefined;
    this.source=source;
    return true;
  }

  watch() {
    const {workspace,RelativePattern}=this.api;
    if (this.watcher || !RelativePattern || !workspace.createFileSystemWatcher) return;
    try {
      this.watcher=workspace.createFileSystemWatcher(new RelativePattern(this.source.dir,'zephyr/.config'));
    } catch { return; } // Lookups still check the file stamp without a watcher.
    const watcher=this.watcher;
    const notify=()=>{
      if (this.watcher!==watcher) return;
      this.invalidate();
    };
    watcher.onDidCreate(notify);
    watcher.onDidChange(notify);
    watcher.onDidDelete(notify);
  }

  invalidate() {
    this.cache=undefined;
    this.changed();
  }

  async lookup(name) {
    if (name) {
      const result=await this.lookupMany([name]);
      if (result) return {...result.rows[0],board:result.board,app:result.app};
    }
    return {name,state:'unavailable'};
  }

  async lookupMany(names) {
    const source=this.source;
    if (!names.length || !source || !this.api.workspace.isTrusted) return;
    try {
      this.watch();
      const stamp=await fileStamp(source);
      if (stamp && source===this.source) {
        if (this.cache?.stamp!==stamp) {
          const rows=fs.readFile(source.file,'utf8').then(indexSettings);
          this.cache={stamp,rows};
        }
        const cached=this.cache;
        const rows=await cached.rows;
        if (cached!==this.cache || source!==this.source || !this.api.workspace.isTrusted) return;
        const matches=names.map(name=>rows.get(name) || rows.get(name.toUpperCase()) || {name,state:'absent'});
        return {rows:matches,board:source.board,app:source.app};
      }
    } catch { /* A build can replace the file between stat and read. */ }
    if (source===this.source) this.cache=undefined;
  }
}

module.exports={ManualConfiguration,configurationSource,settingName};