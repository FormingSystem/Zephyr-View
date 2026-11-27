'use strict';

const path = require('node:path');
const {source_suffixes} = require('./sourceDocument');

function application_uri(vscode, root, app) {
  if (!app) return root;
  if (root.scheme === 'file') return vscode.Uri.file(path.resolve(root.fsPath,app));
  // Keep the remote host/authority, including for applications on another Windows drive.
  if (/^[A-Za-z]:[\\/]/.test(app)) return root.with({path:'/' + app.replaceAll('\\','/')});
  if (app.startsWith('/')) return root.with({path:app});
  if (app.startsWith('\\\\')) return root.with({path:app.replaceAll('\\','/')});
  return vscode.Uri.joinPath(root,...app.split(/[\\/]/));
}

const sourceName = new RegExp('\\.(' + source_suffixes.join('|') + ')$', 'i');
const nameOrder = new Intl.Collator('en', {sensitivity:'base'});
const priority = name => /^(main\.c|main\.cpp)$/i.test(name) ? 0 : 1;
const missing = new Set(['FileNotFound','FileNotADirectory','ENOENT','ENOTDIR']);
const denied = new Set(['NoPermissions','EACCES','EPERM']);

async function scan(vscode, app) {
  const src = vscode.Uri.joinPath(app,'src');
  let directory = src, entries;
  try {
    entries = await vscode.workspace.fs.readDirectory(src);
  } catch (error) {
    if (!missing.has(error.code)) throw error;
    directory = app;
    entries = await vscode.workspace.fs.readDirectory(app);
  }
  const files = entries.filter(([name,type]) => (type & vscode.FileType.File) && sourceName.test(name))
    .map(([name]) => name)
    .sort((a,b) => priority(a) - priority(b) || nameOrder.compare(a,b) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0,4);
  return files.map(name => {
    const uri = vscode.Uri.joinPath(directory,name);
    return {id:uri.toString(), label:directory === src ? 'src/' + name : name, uri};
  });
}

/** Keep suggested files bound to the selected application throughout a click or modal file dialog. */
function create_ide_sources(vscode, provider) {
  let revision = 0, cached, published;
  function invalidate() { ++revision; cached = published = undefined; }

  function current(folder, version) {
    return revision === version && provider.folder()?.uri.toString() === folder;
  }

  async function application(folder, version) {
    if (!folder || !current(folder,version)) return;
    const root = provider.folder();
    const data = await provider.ideTarget(root);
    if (current(folder,version)) return application_uri(vscode,root.uri,data.snapshot.setup.app);
  }

  async function inspect(folder, version) {
    const app = await application(folder,version);
    if (!app) return;
    const key = JSON.stringify([folder,app.toString()]);
    if (cached?.key !== key) cached = {key, result:scan(vscode,app)};
    const entry = cached;
    try {
      const files = await entry.result;
      if (current(folder,version) && entry === cached) return {app, files};
    } catch (error) {
      if (entry === cached) cached = undefined;
      if (!missing.has(error.code)) throw error;
    }
  }

  async function list(folder) {
    const version = revision;
    const result = await inspect(folder,version).catch(error => {
      if (!denied.has(error.code)) console.warn('Zephyr View application source',error);
    });
    if (!result || !current(folder,version)) return [];
    published = {folder,...result};
    return result.files.map(({id,label}) => ({id,label}));
  }

  async function open(id, folder) {
    const version = revision, previous = published;
    if (!previous || previous.folder !== folder) return;
    const file = previous.files.find(entry => entry.id === id);
    if (!file) return;
    const app = await application(folder,version);
    if (app?.toString() !== previous.app.toString()) return;
    const stat = await vscode.workspace.fs.stat(file.uri).catch(() => undefined);
    if (current(folder,version) && (stat?.type & vscode.FileType.File)) {
      return vscode.window.showTextDocument(file.uri,{preview:false});
    }
  }

  async function browse(folder) {
    const version = revision;
    const initial = await application(folder,version);
    if (!initial) return;
    const src = vscode.Uri.joinPath(initial,'src');
    const stat = await vscode.workspace.fs.stat(src).catch(() => undefined);
    if (!current(folder,version)) return;
    const files = await vscode.window.showOpenDialog({
      defaultUri:stat?.type & vscode.FileType.Directory ? src : initial,
      canSelectMany:false, canSelectFiles:true, canSelectFolders:false,
      title:vscode.l10n.t('Open application source'), filters:{'C / C++':[...source_suffixes,'inc','S','s'],'*':['*']}
    });
    if (!files?.length) return;
    const app = await application(folder,version);
    if (app?.toString() === initial.toString()) return vscode.window.showTextDocument(files[0],{preview:false});
  }

  return {list, open, browse, invalidate};
}

module.exports = {create_ide_sources};
