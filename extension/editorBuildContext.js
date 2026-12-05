'use strict';

const path = require('node:path');
const {sync_clangd} = require('./editorClangdConfig');
const {database_entries} = require('./sourceHeaderDiscovery');
const {hasCurrentBuild} = require('./target');

const cpp_id = 'ms-vscode.cpptools';
const clangd_id = 'llvm-vs-code-extensions.vscode-clangd';
const cpp_setting = 'default.compileCommands';
const build_inputs = '**/{compile_commands.json,CMakeCache.txt,domains.yaml,build.ninja,Makefile,cmake.check_cache}';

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

/** Keep each language service attached to the compilation database for its workspace folder. */
function register_editor_build_context(api, context, target, readTarget) {
  if (!api.extensions) return;
  const watchers = new Map();
  let timer, active = true, generation = 0, pending = Promise.resolve();
  const settings = context.workspaceState;
  const state_key = (folder, service) => 'editor.build.' + service + ':' + folder.uri.toString();

  function watch_build(folder, build) {
    const key = folder.uri.toString(), prior = watchers.get(key);
    if (prior?.directory === build.toString()) return;
    prior?.watcher.dispose();
    const watcher = api.workspace.createFileSystemWatcher(new api.RelativePattern(build, build_inputs));
    watcher.onDidCreate(schedule);
    watcher.onDidChange(schedule);
    watcher.onDidDelete(schedule);
    watchers.set(key, {directory:build.toString(), watcher});
  }

  async function update_folder(folder, revision) {
    if (!['file','vscode-remote'].includes(folder.uri.scheme)) return;
    const cpp = api.extensions.getExtension(cpp_id), clangd = api.extensions.getExtension(clangd_id);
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
      const result = await sync_cpp(api, folder, oldCpp, image);
      if (result !== oldCpp) await settings.update(state_key(folder, 'cpp'), result);
    }
    if (clangd || oldClangd) {
      const uri = api.Uri.joinPath(folder.uri, '.clangd').toString();
      if (api.workspace.textDocuments.some(doc => doc.uri.toString() === uri && doc.isDirty)) return;
      const args = api.workspace.getConfiguration('clangd', folder.uri).get('arguments', []);
      const custom = args.some(arg => /^--?compile-commands-dir(?:=|$)/.test(arg) || /^--?enable-config=(?:false|0)$/.test(arg));
      const result = await sync_clangd(folder.uri.fsPath, oldClangd, clangd && !custom ? image : undefined);
      if (JSON.stringify(result) !== JSON.stringify(oldClangd)) await settings.update(state_key(folder, 'clangd'), result);
    }
  }

  async function update(revision) {
    if (revision !== generation || !active || !api.workspace.isTrusted) return;
    const folders = api.workspace.workspaceFolders || [];
    for (const [key, item] of watchers) if (!folders.some(folder => folder.uri.toString() === key)) {
      item.watcher.dispose();
      watchers.delete(key);
    }
    await Promise.all(folders.map(folder => update_folder(folder, revision).catch(error =>
      console.warn('[Zephyr View] Editor build context:', folder.name, error.message))));
  }

  function schedule() {
    const revision = ++generation;
    clearTimeout(timer);
    timer = setTimeout(() => { pending = pending.then(() => update(revision)); }, 150);
  }

  context.subscriptions.push(target.onDidChangeTreeData(schedule), api.extensions.onDidChange(schedule),
    api.workspace.onDidGrantWorkspaceTrust(schedule), api.workspace.onDidChangeWorkspaceFolders(schedule),
    api.workspace.onDidSaveTextDocument(doc => { if (path.basename(doc.uri.path) === '.clangd') schedule(); }),
    api.workspace.onDidChangeConfiguration(event => {
      if (['C_Cpp.default','clangd.arguments','zephyrWorkbench.locations'].some(key => event.affectsConfiguration(key))) schedule();
    }), {dispose() {
      active = false;
      clearTimeout(timer);
      for (const item of watchers.values()) item.watcher.dispose();
    }});
  schedule();
}

module.exports = {register_editor_build_context, current_image, sync_cpp};
