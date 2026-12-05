'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {test} = require('node:test');
const Module = require('node:module');
const loader = Module._load;
let current_image, sync_cpp, register_editor_build_context;
try {
  Module._load = function(name, ...args) { return name === 'vscode' ? {} : loader.call(this, name, ...args); };
  ({current_image, sync_cpp, register_editor_build_context} = require('../extension/editorBuildContext'));
} finally { Module._load = loader; }
const {clangd_edit, sync_clangd} = require('../extension/editorClangdConfig');

const uri = fsPath => ({scheme:'file', fsPath, path:fsPath, toString:() => fsPath});
const folder = {uri:uri(path.resolve('ws'))};
const image = uri(path.join(folder.uri.fsPath, 'build', 'watch'));
const db = '${workspaceFolder}/build/watch/compile_commands.json';

test('cpptools receives a portable per-folder database and releases only its own setting', async () => {
  for (const workspaceFile of [undefined, 'project.code-workspace']) {
    const scope = workspaceFile ? 'workspaceFolderValue' : 'workspaceValue';
    const inspected = {defaultValue:['']};
    let provider = '';
    const config = {
      inspect:() => inspected, get:() => provider,
      update:async (key, value, target) => {
        assert.equal(key, 'default.compileCommands');
        assert.equal(target, 3);
        inspected[scope] = value;
      }
    };
    const api = {ConfigurationTarget:{WorkspaceFolder:3}, workspace:{workspaceFile, getConfiguration:() => config}};
    assert.equal(await sync_cpp(api, folder, undefined, image.fsPath), db);
    assert.equal(inspected[scope], db);
    inspected[scope] = ['my.json'];
    assert.equal(await sync_cpp(api, folder, db, undefined), undefined);
    assert.deepEqual(inspected[scope], ['my.json']);
    inspected[scope] = db;
    provider = 'another.provider';
    assert.equal(await sync_cpp(api, folder, db, image.fsPath), undefined);
    assert.equal(inspected[scope], undefined);
    provider = '';
    inspected.globalValue = ['global.json'];
    await sync_cpp(api, folder, undefined, image.fsPath);
    assert.equal(inspected[scope], undefined);
  }
});

test('only the selected generated image supplies editor commands', async () => {
  const snapshot = {setup:{cacheStatus:'current', readiness:{build:[]}}, target:{generated:true, buildDir:image}};
  const api = {Uri:{joinPath:(base, name) => uri(path.join(base.fsPath, name))}, FileType:{File:1},
    workspace:{fs:{stat:async file => {
      assert.equal(file.fsPath, path.join(image.fsPath, 'compile_commands.json'));
      return {size:200, type:1};
    }, readFile:async () => Buffer.from(JSON.stringify([{directory:image.fsPath, file:'main.c', command:'cc -c main.c'}]))}}};
  assert.equal(await current_image(api, snapshot), image.fsPath);
  for (const cacheStatus of ['absent','conflict','unknown']) {
    assert.equal(await current_image(api, {...snapshot, setup:{...snapshot.setup, cacheStatus}}), undefined);
  }
  snapshot.setup.readiness.build = ['configureFailed'];
  assert.equal(await current_image(api, snapshot), undefined);
  snapshot.setup.readiness.build = [];
  api.workspace.fs.stat = async () => { throw Object.assign(new Error(), {code:'FileNotFound'}); };
  assert.equal(await current_image(api, snapshot), undefined);
});

test('clangd preserves YAML bytes and user overrides across target switches and clear', async t => {
  const cache = path.resolve(__dirname, '../.cache');
  await fs.mkdir(cache, {recursive:true});
  const root = await fs.mkdtemp(path.join(cache, 'editor-build-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const file = path.join(root, '.clangd');
  const a = path.join(root, 'build A'), b = path.join(root, 'build B');
  const initial = '\uFEFF# local\r\nIndex:\r\n  Background: Skip';
  await fs.writeFile(file, initial);
  let binding = await sync_clangd(root, undefined, a);
  assert.ok((await fs.readFile(file, 'utf8')).startsWith(initial));
  assert.match(binding.fragment, /CompilationDatabase: "build A"/);
  binding = await sync_clangd(root, binding, b);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /build A/);
  await sync_clangd(root, binding, undefined);
  assert.equal(await fs.readFile(file, 'utf8'), initial);
  await fs.unlink(file);
  binding = await sync_clangd(root, undefined, b);
  assert.equal(binding.created, true);
  await sync_clangd(root, binding, undefined);
  await assert.rejects(fs.stat(file), {code:'ENOENT'});
  for (const user of ['CompileFlags: {CompilationDatabase: "my build"}', 'invalid: [']) {
    assert.deepEqual(clangd_edit(user, undefined, b), {text:user});
  }
  const own = clangd_edit(undefined, undefined, 'build A');
  const custom = own.text.replace('build A', 'custom');
  assert.deepEqual(clangd_edit(custom, own.record, b), {text:custom, record:own.record});
  const reopened = clangd_edit(own.text, undefined, 'build B');
  assert.equal(reopened.text, clangd_edit(undefined, undefined, 'build B').text);
  const userTail = 'Index:\n  Background: Skip\n';
  assert.equal(clangd_edit(reopened.text + userTail, reopened.record, undefined).text, userTail);
});

test('trusted workspace refresh binds each nested root independently and releases a cleared selection', async t => {
  const roots = ['project','project/module'].map(dir => ({name:dir, uri:uri(path.resolve(dir))}));
  const settings = new Map(), values = new Map(), callbacks = {}, watches = [];
  const listen = name => callback => { callbacks[name] = callback; return {dispose() {}}; };
  let installed = false, stale = false;
  const api = {
    Uri:{joinPath:(base, name) => uri(path.join(base.fsPath, name))},
    RelativePattern:class { constructor(base, pattern) { Object.assign(this, {base,pattern}); } },
    ConfigurationTarget:{WorkspaceFolder:3},
    extensions:{getExtension:id => installed && id === 'ms-vscode.cpptools', onDidChange:listen('extensions')},
    workspace:{workspaceFolders:roots, workspaceFile:'multi', isTrusted:false, textDocuments:[],
      onDidGrantWorkspaceTrust:listen('trust'), onDidChangeWorkspaceFolders:listen('folders'),
      onDidSaveTextDocument:listen('save'), onDidChangeConfiguration:listen('config'),
      fs:{stat:async () => ({size:80, mtime:1}), readFile:async () => Buffer.from('[{"directory":"build","file":"x.c","arguments":["cc","x.c"]}]')},
      getConfiguration:(section, resource) => ({
        inspect:() => ({workspaceFolderValue:values.get(resource.fsPath)}), get:() => '',
        update:async (key, value) => { values.set(resource.fsPath, value); }
      }),
      createFileSystemWatcher:pattern => {
        const watcher = {onDidCreate:listen('create'), onDidChange:listen('database'), onDidDelete:listen('delete'),
          dispose() { this.closed = true; }, pattern};
        watches.push(watcher);
        return watcher;
      }
    }
  };
  const target = {onDidChangeTreeData:listen('target'), detectedFolders:new Set(), manual:false,
    buildDir:async root => uri(path.join(root.uri.fsPath, root === roots[0] ? 'build A' : 'build B')),
    sidebarSnapshot:async (root, build, cache) => ({setup:{cacheStatus:stale && root === roots[0] ? 'absent' : 'current',
      readiness:{build:[]}}, target:cache})};
  const context = {subscriptions:[], workspaceState:{get:key => settings.get(key), update:async (key, value) => settings.set(key, value)}};
  let inspected = 0;
  register_editor_build_context(api, context, target, async (root, buildDir) => {
    inspected++;
    return {generated:true, buildDir, cache:new Map([['ZEPHYR_BASE','zephyr']])};
  });
  t.after(() => context.subscriptions.forEach(subscription => subscription.dispose()));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(check) {
    for (let i = 0; i < 100 && !check(); i++) await sleep(20);
    assert.ok(check());
  }
  await sleep(200);
  assert.equal(inspected, 0);
  api.workspace.isTrusted = true;
  callbacks.trust();
  await sleep(200);
  assert.equal(inspected, 0);
  installed = true;
  callbacks.extensions();
  await until(() => values.size === 2);
  assert.equal(values.get(roots[0].uri.fsPath), '${workspaceFolder}/build A/compile_commands.json');
  assert.equal(values.get(roots[1].uri.fsPath), '${workspaceFolder}/build B/compile_commands.json');
  stale = true;
  callbacks.delete();
  await until(() => values.get(roots[0].uri.fsPath) === undefined);
  assert.ok(values.get(roots[1].uri.fsPath));
  api.workspace.workspaceFolders = roots.slice(1);
  callbacks.folders();
  await until(() => watches[0].closed);
});
