'use strict';

const path = require('node:path');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {create_ide_sources} = require('../extension/ideSources');

class Uri {
  constructor(location,scheme='vscode-remote',authority='ssh-remote+device') {
    this.path = location;
    this.fsPath = location;
    this.scheme = scheme;
    this.authority = authority;
  }
  with({path:location}) { return new Uri(location,this.scheme,this.authority); }
  static file(file) { return new Uri(file.replaceAll('\\','/'),'file',''); }
  static joinPath(base,...segments) { return base.with({path:path.posix.join(base.path,...segments)}); }
  toString() { return this.scheme + '://' + this.authority + this.path; }
}

function fixture(root = new Uri('/workspace'), app = '/external/app') {
  const directories = new Map(), files = new Set(), scans = [], opened = [];
  const missing = () => Object.assign(Error('Missing'),{code:'FileNotFound'});
  const state = {folder:{uri:root}, app};
  const fs = {
    async readDirectory(uri) {
      scans.push(uri.toString());
      if (!directories.has(uri.path)) throw missing();
      return directories.get(uri.path);
    },
    async stat(uri) {
      if (directories.has(uri.path)) return {type:2};
      if (files.has(uri.path)) return {type:1};
      throw missing();
    }
  };
  const window = {showTextDocument:async uri=>opened.push(uri.toString())};
  const source = create_ide_sources({Uri,window,workspace:{fs},FileType:{File:1,Directory:2},l10n:{t:key=>key}},
    {folder:()=>state.folder,ideTarget:async()=>({snapshot:{setup:{app:state.app}}})});
  return {source,state,fs,scans,opened,window,directories,files,id:root.toString()};
}

test('suggestions use the selected remote application and prioritize entry points in a bounded one-level list',async()=>{
  const h = fixture();
  h.directories.set('/external/app/src',[
    ['z.cpp',1],['Beta.hpp',1],['folder.c',2],['readme.txt',1],['main.cpp',1],['alpha.c',1],['main.c',1]]);
  const entries = await h.source.list(h.id);
  assert.deepEqual(entries.map(file=>file.label),['src/main.c','src/main.cpp','src/alpha.c','src/Beta.hpp']);
  assert.ok(entries.every(file=>file.id.startsWith('vscode-remote://ssh-remote+device/external/app/src/')));
  await h.source.list(h.id);
  assert.equal(h.scans.length,1);
  h.files.add('/external/app/src/main.c');
  await h.source.open(entries[0].id,h.id);
  await h.source.open('/external/app/src/unlisted.c',h.id);
  h.files.clear();
  await h.source.open(entries[0].id,h.id);
  assert.deepEqual(h.opened,[entries[0].id]);
});

test('a flat application advertises real root files, and an empty application yields an empty list',async()=>{
  const h = fixture();
  h.directories.set('/external/app',[['configuration.h',1],['main.c',1],['src_backup',2]]);
  const entries = await h.source.list(h.id);
  assert.deepEqual(entries.map(file=>file.label),['main.c','configuration.h']);
  h.state.app='/another/app';
  assert.deepEqual(await h.source.list(h.id),[]);
  h.files.add('/external/app/main.c');
  await h.source.open(entries[0].id,h.id);
  assert.deepEqual(h.opened,[]);
});

test('a remote Windows application on a different drive retains its remote authority',async()=>{
  const h = fixture(new Uri('/C:/workspace'),'D:\\apps\\firmware');
  h.directories.set('/D:/apps/firmware/src',[['main.c',1]]);
  const [entry] = await h.source.list(h.id);
  assert.equal(entry.id,'vscode-remote://ssh-remote+device/D:/apps/firmware/src/main.c');
});

test('an inaccessible source directory and a closed workspace leave the rest of the IDE available',async()=>{
  const h = fixture();
  h.fs.readDirectory = async () => {throw Object.assign(Error('Not readable'),{code:'NoPermissions'});};
  assert.deepEqual(await h.source.list(h.id),[]);
  h.state.folder = undefined;
  assert.deepEqual(await h.source.list(h.id),[]);
  assert.deepEqual(await h.source.list(''),[]);
});

test('a native Windows application on a different volume is opened with a file URI',{skip:process.platform!=='win32'},async()=>{
  const h = fixture(Uri.file('C:\\work'),'F:\\apps\\firmware');
  h.directories.set('F:/apps/firmware/src',[['main.cpp',1]]);
  const [entry] = await h.source.list(h.id);
  assert.equal(entry.id,'file://F:/apps/firmware/src/main.cpp');
});

test('changing the target while a native source dialog is open discards its result',async()=>{
  const h = fixture();
  h.directories.set('/external/app/src',[]);
  h.window.showOpenDialog = async options => {
    assert.equal(options.defaultUri.path,'/external/app/src');
    assert.equal(options.canSelectFolders,false);
    h.state.app = '/other';
    h.source.invalidate();
    return [new Uri('/external/app/src/selected.c')];
  };
  await h.source.browse(h.id);
  assert.deepEqual(h.opened,[]);
  h.window.showOpenDialog = async options => {
    assert.equal(options.defaultUri.path,'/other');
    return [new Uri('/other/headers/selected.h')];
  };
  await h.source.browse(h.id);
  assert.deepEqual(h.opened,['vscode-remote://ssh-remote+device/other/headers/selected.h']);
});
