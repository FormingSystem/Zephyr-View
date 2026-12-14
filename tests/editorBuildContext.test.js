'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {test} = require('node:test');
const Module = require('node:module');
const loader = Module._load;
const mockVscode = {};
let current_image, sync_cpp, register_editor_build_context;
try {
  Module._load = function(name, ...args) { return name === 'vscode' ? mockVscode : loader.call(this, name, ...args); };
  ({current_image, sync_cpp, register_editor_build_context} = require('../extension/editorBuildContext'));
} finally { Module._load = loader; }
const {clangd_edit, sync_clangd} = require('../extension/editorClangdConfig');
const yaml = Module.createRequire(require.resolve('../extension/editorClangdConfig'))('js-yaml');

const uri = fsPath => ({scheme:'file', fsPath, path:fsPath, toString:() => fsPath});
const folder = {uri:uri(path.resolve('ws'))};
const image = uri(path.join(folder.uri.fsPath, 'build', 'watch'));
const db = '${workspaceFolder}/build/watch/compile_commands.json';
const disk = {
  stat:async file => {
    const s = await fs.lstat(file.fsPath);
    return {type:s.isFile() ? 1 : 2, size:s.size, mtime:s.mtimeMs};
  },
  readFile:file => fs.readFile(file.fsPath), writeFile:(file, data) => fs.writeFile(file.fsPath, data),
  copy:(from, to) => fs.copyFile(from.fsPath, to.fsPath, fs.constants.COPYFILE_EXCL),
  rename:(from, to) => fs.rename(from.fsPath, to.fsPath), delete:file => fs.unlink(file.fsPath)
};
const diskApi = {workspace:{fs:disk}, FileType:{File:1}, Uri:{joinPath:(base, ...parts) => uri(path.join(base.fsPath, ...parts))}};

test('remote sysbuild, cross-volume database paths and clangd writes retain the SSH authority', async () => {
  const {readTarget} = require('../extension/target');
  const win = process.platform === 'win32';
  const root = win ? 'X:\\source' : '/source', build = win ? 'Y:\\out' : '/out';
  const child = path.join(build, 'watch');
  const remote = fsPath => {
    fsPath = path.normalize(fsPath.replace(/^\/(?=[a-z]:\/)/i, ''));
    const normalized = fsPath.split(path.sep).join('/');
    return {fsPath, path:normalized.startsWith('/') ? normalized : '/' + normalized,
      scheme:'vscode-remote', authority:'ssh-remote+embedded',
      with:change => remote(change.path), toString() { return 'vscode-remote://' + this.authority + this.path; }};
  };
  const files = new Map();
  const key = uri => {
    assert.equal(uri.authority, 'ssh-remote+embedded');
    assert.equal(uri.scheme, 'vscode-remote');
    return uri.fsPath;
  };
  const missing = () => Object.assign(Error('missing'), {code:'FileNotFound'});
  const api = {Uri:{joinPath:(dir, ...names) => remote(path.join(key(dir), ...names))}, FileType:{File:1},
    workspace:{fs:{
      readFile:async uri => { const value = files.get(key(uri)); if (value === undefined) throw missing(); return Buffer.from(value); },
      stat:async uri => { const value = files.get(key(uri)); if (value === undefined) throw missing(); return {type:1,size:value.length,mtime:1}; },
      writeFile:async (uri, data) => files.set(key(uri), Buffer.from(data).toString()),
      rename:async (from, to) => { files.set(key(to), files.get(key(from))); files.delete(key(from)); },
      delete:async uri => files.delete(key(uri))
    }}};
  Object.assign(mockVscode, api);
  files.set(path.join(build, 'CMakeCache.txt'), 'CMAKE_PROJECT_NAME:STATIC=sysbuild_toplevel');
  files.set(path.join(build, 'domains.yaml'), ['default: watch','build_dir: ' + build,'domains:',
    '  - name: watch','    build_dir: ' + child].join('\n'));
  files.set(path.join(child, 'CMakeCache.txt'), 'APPLICATION_SOURCE_DIR:PATH=' + root + '\nBOARD:STRING=a\nCMAKE_GENERATOR:INTERNAL=Ninja');
  files.set(path.join(child, 'build.ninja'), 'ninja');
  files.set(path.join(child, 'compile_commands.json'), '[{"file":"x.c","directory":"build","command":"cc x.c"}]');
  const folder = {uri:remote(root)}, target = await readTarget(folder, remote(build));
  assert.equal(target.buildDir.authority, folder.uri.authority);
  const selected = await current_image(api, {target, setup:{cacheStatus:'current'}});
  assert.equal(selected, child);
  const expected = win ? 'Y:/out/watch' : '../out/watch';
  const record = await sync_clangd(api, folder.uri, undefined, selected);
  assert.ok(files.get(path.join(root, '.clangd')).includes(JSON.stringify(expected)));
  await sync_clangd(api, folder.uri, record, undefined);
  assert.equal(files.has(path.join(root, '.clangd')), false);
  const cppApi = {workspace:{getConfiguration:() => ({inspect:() => ({}), get:() => undefined, update:async () => {}})},
    ConfigurationTarget:{WorkspaceFolder:3}};
  const bound = await sync_cpp(cppApi, folder, undefined, selected);
  assert.equal(bound, (win ? '' : '${workspaceFolder}/') + expected + '/compile_commands.json');
});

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
  let binding = await sync_clangd(diskApi, uri(root), undefined, a);
  assert.ok((await fs.readFile(file, 'utf8')).startsWith(initial));
  assert.match(binding.fragment, /CompilationDatabase: "build A"/);
  binding = await sync_clangd(diskApi, uri(root), binding, b);
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /build A/);
  await sync_clangd(diskApi, uri(root), binding, undefined);
  assert.equal(await fs.readFile(file, 'utf8'), initial);
  await fs.unlink(file);
  binding = await sync_clangd(diskApi, uri(root), undefined, b);
  assert.equal(binding.created, true);
  await sync_clangd(diskApi, uri(root), binding, undefined);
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

test('clangd keeps appended options outside earlier If scopes when rebinding or clearing', () => {
  const initial = 'If:\n  PathMatch: src/.*\nIndex:\n  Background: Skip';
  const diagnostics = 'Diagnostics:\n  UnusedIncludes: None\n';
  for (const end of ['', '\n']) {
    const own = clangd_edit(initial + end, undefined, 'build A');
    for (const tail of [diagnostics, '---\n' + diagnostics]) {
      const input = own.text + tail;
      const expected = [yaml.load(initial), yaml.load(diagnostics)];
      for (const record of [own.record, undefined]) {
        const switched = clangd_edit(input, record, 'build B');
        assert.deepEqual(yaml.loadAll(switched.text), [...expected, {CompileFlags:{CompilationDatabase:'build B'}}]);
        const cleared = clangd_edit(switched.text, switched.record, undefined);
        assert.deepEqual(yaml.loadAll(cleared.text), expected);
        assert.ok(cleared.text.startsWith(initial + end));
        assert.ok(cleared.text.endsWith(tail));
        assert.deepEqual(clangd_edit(input, record, undefined), cleared);
      }
    }
  }
});

test('clangd keeps user flags under CompileFlags and respects an added database', () => {
  const flags = '  # local flags\r\n  Add: [-DFEATURE=1]\r\n  Remove: [-Werror]\r\n';
  for (const initial of [undefined, 'If:\r\n  PathMatch: test/.*']) {
    const own = clangd_edit(initial, undefined, 'build A');
    const input = own.text + flags;
    const switched = clangd_edit(input, own.record, 'build B');
    const expected = yaml.loadAll(input);
    delete expected.at(-1).CompileFlags.CompilationDatabase;
    const cleared = clangd_edit(switched.text, switched.record, undefined);
    assert.deepEqual(yaml.loadAll(cleared.text), expected);
    assert.ok(cleared.text.endsWith(flags));
    const manual = '---\r\nCompileFlags: {CompilationDatabase: manual}\r\n';
    assert.deepEqual(clangd_edit(input + manual, own.record, 'build B'), {text:cleared.text + manual});
    const invalid = input + '  Remove: [';
    assert.equal(clangd_edit(invalid, own.record, undefined).text, invalid);
  }
});

test('clangd recognizes a generated fragment after line ending edits', () => {
  const own = clangd_edit(undefined, undefined, 'build A');
  for (const input of [own.text.trimEnd(), own.text.replaceAll('\n', '\r\n')]) {
    const switched = clangd_edit(input, own.record, 'build B');
    assert.equal(yaml.load(switched.text).CompileFlags.CompilationDatabase, 'build B');
    assert.deepEqual(clangd_edit(input, own.record, undefined), {text:undefined});
    const manual = input.replace('build A', 'manual');
    assert.equal(clangd_edit(manual, own.record, 'build B').text, manual);
  }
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

test('active clangd reloads once for generated inputs and suppresses its stale default Zephyr database', async t => {
  const cache = path.resolve(__dirname, '../.cache');
  await fs.mkdir(cache, {recursive:true});
  const temp = await fs.mkdtemp(path.join(cache, 'editor-clangd-'));
  t.after(() => fs.rm(temp, {recursive:true, force:true}));
  const root = {name:'project', uri:uri(temp)}, defaultBuild = path.join(temp, 'build');
  await fs.mkdir(defaultBuild);
  await fs.writeFile(path.join(defaultBuild, 'CMakeCache.txt'), 'APPLICATION_SOURCE_DIR:PATH=' + temp + '\nBOARD:STRING=old\n');
  await fs.writeFile(path.join(defaultBuild, 'compile_commands.json'), '[{"file":"x.c","directory":"build","command":"cc x.c"}]');
  let selected = defaultBuild, refresh, changed, defaultChanged, configChanged, restarts = 0;
  let microsoftInstalled = false, engine = 'default', ownedCpp;
  const idle = () => ({dispose() {}});
  const workspace = {isTrusted:true, workspaceFolders:[root], textDocuments:[],
    onDidGrantWorkspaceTrust:idle, onDidChangeWorkspaceFolders:idle, onDidSaveTextDocument:idle,
    onDidChangeConfiguration:callback => { configChanged = callback; return idle(); },
    getConfiguration:section => section === 'clangd' ? {get:() => []} : {
      get:key => key === 'intelliSenseEngine' ? engine : undefined,
      inspect:() => ({workspaceValue:ownedCpp}), update:async (_, value) => { ownedCpp = value; }
    },
    fs:disk,
    createFileSystemWatcher:pattern => ({onDidCreate:idle, onDidChange:callback => {
      if (pattern.glob.includes('*.h')) changed = callback; else defaultChanged = callback;
    }, onDidDelete:idle, dispose() {}})
  };
  const api = {workspace, FileType:{File:1}, ConfigurationTarget:{WorkspaceFolder:3}, RelativePattern:class { constructor(dir, glob) { this.glob = glob; } },
    Uri:{file:uri, joinPath:(base, ...parts) => uri(path.join(base.fsPath, ...parts))},
    extensions:{getExtension:id => id.includes('clangd') ? {isActive:true} : microsoftInstalled, onDidChange:idle},
    commands:{executeCommand:async cmd => {assert.equal(cmd, 'clangd.restart'); restarts++;}}};
  const target = {manual:false, detectedFolders:new Set([temp]), onDidChangeTreeData:callback => { refresh = callback; return idle(); },
    buildDir:async () => uri(selected), sidebarSnapshot:async (folder, build, target) =>
      ({target, setup:{app:temp, cacheStatus:target.generated ? 'current' : 'absent', readiness:{build:[]}}})};
  const state = new Map(), context = {subscriptions:[], workspaceState:{get:key => state.get(key), update:async (k, v) => state.set(k, v)}};
  register_editor_build_context(api, context, target, async (_, buildDir) =>
    ({buildDir, cache:new Map(), generated:buildDir.fsPath === defaultBuild}));
  t.after(() => context.subscriptions.forEach(subscription => subscription.dispose()));
  async function expect_restarts(count) {
    for (let i = 0; i < 120 && restarts < count; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(restarts, count);
  }
  await expect_restarts(1);
  changed(uri(path.join(selected, 'compile_commands.json')));
  changed(uri(path.join(selected, 'include', 'autoconf.h')));
  await expect_restarts(2);
  selected = path.join(temp, 'unconfigured');
  refresh();
  await expect_restarts(3);
  assert.match(await fs.readFile(path.join(temp, '.clangd'), 'utf8'), /CompilationDatabase: "None"/);
  await fs.unlink(path.join(defaultBuild, 'compile_commands.json'));
  defaultChanged();
  await expect_restarts(4);
  await assert.rejects(fs.stat(path.join(temp, '.clangd')), {code:'ENOENT'});
  await fs.writeFile(path.join(defaultBuild, 'compile_commands.json'), '[{}]');
  defaultChanged();
  await expect_restarts(5);
  assert.match(await fs.readFile(path.join(temp, '.clangd'), 'utf8'), /CompilationDatabase: "None"/);
  // When both native services are available, Microsoft IntelliSense owns the database by default.
  await fs.writeFile(path.join(defaultBuild, 'compile_commands.json'), '[{"file":"x.c","directory":"build","command":"cc x.c"}]');
  microsoftInstalled = true;
  selected = defaultBuild;
  refresh();
  await expect_restarts(6);
  assert.equal(ownedCpp, '${workspaceFolder}/build/compile_commands.json');
  await assert.rejects(fs.stat(path.join(temp, '.clangd')), {code:'ENOENT'});
  const settingChanged = {affectsConfiguration:key => key === 'C_Cpp.intelliSenseEngine'};
  engine = 'disabled';
  configChanged(settingChanged);
  await expect_restarts(7);
  assert.equal(ownedCpp, undefined);
  assert.match(await fs.readFile(path.join(temp, '.clangd'), 'utf8'), /CompilationDatabase: "build"/);
  engine = 'default';
  configChanged(settingChanged);
  await expect_restarts(8);
  assert.equal(ownedCpp, '${workspaceFolder}/build/compile_commands.json');
  await assert.rejects(fs.stat(path.join(temp, '.clangd')), {code:'ENOENT'});
});
