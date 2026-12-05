'use strict';

const path = require('node:path');
const {sync_clangd} = require('./editorClangdConfig');
const {database_entries} = require('./sourceHeaderDiscovery');
const {hasCurrentBuild, resolvePath} = require('./target');
const {cacheEntries} = require('./cmake_cache');

const cpp_id = 'ms-vscode.cpptools';
const clangd_id = 'llvm-vs-code-extensions.vscode-clangd';
const cpp_setting = 'default.compileCommands';
const build_inputs = '**/{compile_commands.json,CMakeCache.txt,domains.yaml,build.ninja,Makefile,cmake.check_cache,.config,*.h,*.hpp,*.inc}';
const compiler_input = /(?:^|[\\/])(?:compile_commands\.json|\.config|[^\\/]+\.(?:h|hpp|inc))$/i;

function portable_database(folder, image) {
  const relative = path.relative(folder, path.join(image, 'compile_commands.json'));
  return (path.isAbsolute(relative) ? relative : '${workspaceFolder}/' + relative).split(path.sep).join('/');
}

async function sync_cpp(api, folder, previous, image) {
  const config = api.workspace.getConfiguration('C_Cpp', folder.uri);
  const inspected = config.inspect(cpp_setting);
  if (!inspected) return previous;
  const local = inspected.workspaceFolderValue ?? (!api.workspace.workspaceFile ? inspected.workspaceValue : undefined);
  const owns = previous !== undefined && local === previous;
  const explicit = local !== undefined || inspected.workspaceValue !== undefined || inspected.globalValue !== undefined;
  if (!owns && explicit) return;
  // An inherited provider or a newly defined parent database takes precedence over our default.
  const inherited = inspected.globalValue !== undefined ||
    (api.workspace.workspaceFile && inspected.workspaceValue !== undefined);
  const desired = image && !inherited && !config.get('default.configurationProvider')
    ? portable_database(folder.uri.fsPath, image) : undefined;
  if (local !== desired) await config.update(cpp_setting, desired, api.ConfigurationTarget.WorkspaceFolder);
  return desired;
}

async function current_image(api, snapshot) {
  if (!hasCurrentBuild(snapshot)) return;
  const image = snapshot.target.buildDir;
  const database = api.Uri.joinPath(image, 'compile_commands.json');
  try {
    const disk = {workspace:{fs:api.workspace.fs, textDocuments:[]}};
    const entries = await database_entries(disk, database, undefined, true);
    if (entries.some(entry => typeof entry?.file === 'string' && typeof entry.directory === 'string' &&
      (typeof entry.command === 'string' || Array.isArray(entry.arguments)))) return image.fsPath;
  } catch (error) {
    if (!(error instanceof SyntaxError) && !['FileNotFound','ENOENT','ENOTDIR','FileNotADirectory'].includes(error.code)) throw error;
  }
}

/** clangd also searches <source>/build automatically when there is no selected database. */
async function conflicting_default_database(api, folder, snapshot) {
  const locations = new Set([folder.uri.fsPath, snapshot.setup.app].filter(Boolean));
  for (const root of locations) {
    for (const dir of [root, path.join(root, 'build')]) {
      // Only suppress a generated Zephyr database. A manually supplied database remains authoritative.
      const location = folder.uri.scheme === 'file' ? api.Uri.file(dir) : resolvePath(folder.uri, dir);
      const child = name => api.Uri.joinPath(location, name);
      try {
        const stat = await api.workspace.fs.stat(child('compile_commands.json'));
        if (!stat.size || !(stat.type & api.FileType.File)) continue;
        const bytes = await api.workspace.fs.readFile(child('CMakeCache.txt'));
        const {cache} = cacheEntries(Buffer.from(bytes).toString('utf8'));
        if (cache.has('APPLICATION_SOURCE_DIR') && (cache.has('CACHED_BOARD') || cache.has('BOARD'))) return location;
      } catch (error) {
        if (!['FileNotFound','ENOENT','ENOTDIR','FileNotADirectory'].includes(error.code)) throw error;
      }
    }
  }
}

/** Keep each language service attached to the compilation database for its workspace folder. */
function register_editor_build_context(api, context, target, readTarget) {
  if (!api.extensions) return;
  const watchers = new Map();
  const defaults = new Map();
  const clangdInputs = new Map();
  const reparseFolders = new Set();
  let timer, reparseTimer, active = true, generation = 0, pending = Promise.resolve();
  const settings = context.workspaceState;
  const state_key = (folder, service) => 'editor.build.' + service + ':' + folder.uri.toString();

  function watch_build(folder, build) {
    const key = folder.uri.toString(), prior = watchers.get(key);
    if (prior?.directory === build.toString()) return;
    prior?.watcher.dispose();
    const watcher = api.workspace.createFileSystemWatcher(new api.RelativePattern(build, build_inputs));
    function changed(uri) {
      if (uri && compiler_input.test(uri.fsPath)) clangdInputs.set(uri.fsPath, generation + 1);
      schedule();
    }
    watcher.onDidCreate(changed);
    watcher.onDidChange(changed);
    watcher.onDidDelete(changed);
    watchers.set(key, {directory:build.toString(), watcher});
  }

  function watch_default(folder, location) {
    const key = folder.uri.toString(), prior = defaults.get(key);
    if (prior?.directory === location?.toString()) return;
    prior?.watcher.dispose();
    defaults.delete(key);
    if (!location) return;
    const watcher = api.workspace.createFileSystemWatcher(new api.RelativePattern(location, '{compile_commands.json,CMakeCache.txt}'));
    watcher.onDidDelete(schedule);
    watcher.onDidChange(schedule);
    watcher.onDidCreate(schedule);
    defaults.set(key, {directory:location.toString(), location, watcher});
  }

  async function refresh_clangd(folders) {
    const extension = api.extensions.getExtension(clangd_id);
    if (!extension?.isActive) return;
    const client = extension.exports?.getApi?.(1)?.languageClient;
    if (!client?.sendNotification) return api.commands.executeCommand('clangd.restart');
    for (const folder of folders) reparseFolders.add(folder.uri.toString());
    clearTimeout(reparseTimer);
    // clangd caches project configuration and existing databases for five seconds.
    // A protocol reparse preserves the running client's editor decorations and unsaved buffers.
    reparseTimer = setTimeout(async () => {
      const selected = new Set(reparseFolders);
      reparseFolders.clear();
      try {
        const docs = api.workspace.textDocuments.filter(doc => ['c','cpp'].includes(doc.languageId) &&
          selected.has(api.workspace.getWorkspaceFolder(doc.uri)?.uri.toString()));
        for (const doc of docs) {
          if (!active || doc.isClosed || !client.isRunning()) continue;
          const textDocument = client.code2ProtocolConverter.asVersionedTextDocumentIdentifier(doc);
          await client.sendNotification('textDocument/didChange', {textDocument, contentChanges:[], forceRebuild:true, wantDiagnostics:true});
        }
      } catch (error) { console.warn('[Zephyr View] Could not reparse clangd documents:', error.message); }
    }, 5300);
  }

  async function update_folder(folder, revision, inputs) {
    if (!['file','vscode-remote'].includes(folder.uri.scheme)) return;
    const cpp = api.extensions.getExtension(cpp_id);
    const engine = cpp && api.workspace.getConfiguration('C_Cpp', folder.uri).get('intelliSenseEngine', 'default');
    const useCpp = cpp && (!engine || engine.toLowerCase() === 'default');
    const clangd = !useCpp && api.extensions.getExtension(clangd_id);
    const oldClangd = settings.get(state_key(folder, 'clangd'));
    if (!cpp && !clangd && !oldClangd) return;
    const build = await target.buildDir(folder);
    const cache = await readTarget(folder, build);
    const known = cache.cache.has('ZEPHYR_BASE') || target.detectedFolders.has(folder.uri.toString()) ||
      (target.manual && target.folder()?.uri.toString() === folder.uri.toString());
    const oldCpp = settings.get(state_key(folder, 'cpp'));
    if (!known && !oldCpp && !oldClangd) return;
    if (revision !== generation || !active) return;
    watch_build(folder, build);
    const selected = target.selection;
    const selection = selected?.folder === folder.uri.toString() && selected.build === build.toString() ? selected : undefined;
    const snapshot = await target.sidebarSnapshot(folder, build, cache, selection);
    const image = known && await current_image(api, snapshot) || undefined;
    if (revision !== generation || !active) return;
    if (cpp) {
      const result = await sync_cpp(api, folder, oldCpp, useCpp ? image : undefined);
      if (result !== oldCpp) await settings.update(state_key(folder, 'cpp'), result);
    }
    if (clangd || oldClangd) {
      const uri = api.Uri.joinPath(folder.uri, '.clangd').toString();
      if (api.workspace.textDocuments.some(doc => doc.uri.toString() === uri && doc.isDirty)) return;
      const args = api.workspace.getConfiguration('clangd', folder.uri).get('arguments', []);
      const custom = args.some(arg => /^--?compile-commands-dir(?:=|$)/.test(arg) || /^--?enable-config=(?:false|0)$/.test(arg));
      const fallback = clangd && known && !custom && !image ? await conflicting_default_database(api, folder, snapshot) : undefined;
      const result = await sync_clangd(api, folder.uri, oldClangd, clangd && !custom ? image : undefined, Boolean(fallback));
      const remembered = !image && !custom && clangd && known ? defaults.get(folder.uri.toString())?.location : undefined;
      watch_default(folder, (result && fallback) || remembered);
      const rebound = JSON.stringify(result) !== JSON.stringify(oldClangd);
      if (rebound) await settings.update(state_key(folder, 'clangd'), result);
      return rebound || (result && image && inputs.some(file => {
        const relative = path.relative(image, file);
        return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
      }));
    }
  }

  async function update(revision) {
    if (revision !== generation || !active || !api.workspace.isTrusted) return;
    const folders = api.workspace.workspaceFolders || [];
    for (const group of [watchers, defaults]) for (const [key, item] of group) if (!folders.some(folder => folder.uri.toString() === key)) {
      item.watcher.dispose();
      group.delete(key);
    }
    const changedFiles = new Map(clangdInputs);
    const inputs = [...changedFiles.keys()];
    const changes = await Promise.all(folders.map(folder => update_folder(folder, revision, inputs).catch(error =>
      console.warn('[Zephyr View] Editor build context:', folder.name, error.message))));
    const reload = changes.some(Boolean);
    if (revision === generation || reload) for (const [file, stamp] of changedFiles) {
      if (clangdInputs.get(file) === stamp) clangdInputs.delete(file);
    }
    if (active && reload) {
      try { await refresh_clangd(folders.filter((_, i) => changes[i])); }
      catch (error) { console.warn('[Zephyr View] Could not refresh clangd:', error.message); }
    }
  }

  function schedule() {
    const revision = ++generation;
    clearTimeout(timer);
    timer = setTimeout(() => { pending = pending.then(() => update(revision)); }, clangdInputs.size ? 650 : 150);
  }

  context.subscriptions.push(target.onDidChangeTreeData(schedule), api.extensions.onDidChange(schedule),
    api.workspace.onDidGrantWorkspaceTrust(schedule), api.workspace.onDidChangeWorkspaceFolders(schedule),
    api.workspace.onDidSaveTextDocument(doc => { if (path.basename(doc.uri.path) === '.clangd') schedule(); }),
    api.workspace.onDidChangeConfiguration(event => {
      if (['C_Cpp.default','C_Cpp.intelliSenseEngine','clangd.arguments','zephyrWorkbench.locations']
        .some(key => event.affectsConfiguration(key))) schedule();
    }), {dispose() {
      active = false;
      clearTimeout(timer);
      clearTimeout(reparseTimer);
      for (const item of watchers.values()) item.watcher.dispose();
      for (const item of defaults.values()) item.watcher.dispose();
    }});
  schedule();
}

module.exports = {register_editor_build_context, current_image, sync_cpp};
