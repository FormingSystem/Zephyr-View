'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const {Worker} = require('node:worker_threads');
const {randomBytes} = require('node:crypto');
const {isZephyrSource} = require('./checkout');

function selectedTerm(editor, resource) {
  if (!editor || !['c','cpp'].includes(editor.document.languageId)) return '';
  const {document,selection} = editor;
  if (resource && resource.toString() !== document.uri.toString()) return '';
  if (!selection.isEmpty && selection.isSingleLine) {
    const text = document.getText(selection).trim();
    return text.match(/^([a-zA-Z_]\w{0,119})\s*\(.*\)\s*;?$/)?.[1] || text.slice(0,120);
  }
  if (!resource) return '';
  const range = document.getWordRangeAtPosition(selection.active);
  return range ? document.getText(range).slice(0,120) : '';
}

async function sourceRoot(target, folder, trusted) {
  if (!trusted || folder?.uri.scheme !== 'file') return;
  const build = await target.buildDir(folder);
  const snapshot = await target.targetSnapshot(folder,build);
  // Do not silently fall back to the last application's cache if the
  // chosen SDK disappeared, or import a conflicting build from another app.
  const buildSource = snapshot.setup?.cacheStatus==='conflict' ? undefined : snapshot.target?.zephyrBase;
  const source = snapshot.environment?.ZEPHYR_BASE || snapshot.explicit || buildSource || snapshot.checkout;
  if (source) {
    const root = path.resolve(folder.uri.fsPath,source);
    return await isZephyrSource(root) ? root : undefined;
  }
  // A west topdir can be opened before the Build page has resolved its SDK.
  // Reuse the on-disk manifest reader without probing tools or guessing among
  // sibling checkouts. Never silently switch away from a configured SDK.
  const manifest = snapshot.manifest || await require('./workspace').workspaceManifest(folder);
  if (!manifest.invalid && manifest.checkout && await isZephyrSource(manifest.checkout)) return manifest.checkout;
}

async function sourceVersion(root) {
  if (!root) return;
  const file = path.join(root,'VERSION');
  try {
    if ((await fs.stat(file)).size > 4096) return;
    const text = await fs.readFile(file,'utf8');
    const fields = new Map();
    for (const [,key,value] of text.matchAll(/^[ \t]*(\w+)[ \t]*=[ \t]*([\w.-]+)[ \t]*\r?$/gm)) {
      fields.set(key,value);
    }
    const version = ['VERSION_MAJOR','VERSION_MINOR','PATCHLEVEL'].map(key=>fields.get(key));
    if (!version.every(value=>/^\d+$/.test(value))) return;
    const extra = fields.get('EXTRAVERSION'), tweak = fields.get('VERSION_TWEAK');
    return version.join('.') + (extra ? '-'+extra : '') + (Number(tweak)>0 ? '+'+tweak : '');
  } catch { return; } // An incomplete VERSION must not disable guide search.
}

function markup(api,media,webview,chinese) {
  const asset = name => webview.asWebviewUri(api.Uri.joinPath(media,name));
  const nonce = randomBytes(16).toString('hex');
  return '<!doctype html><html lang="'+(chinese?'zh-CN':'en')+'"><head><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src '+webview.cspSource+
    '; script-src \'nonce-'+nonce+'\'"><link rel="stylesheet" href="'+asset('manualSearch.css')+'"></head>'+
    '<body><main></main><script nonce="'+nonce+'" src="'+asset('manualSearch.js')+'"></script></body></html>';
}

function createManual(api,context,target) {
  const chinese = /^zh\b/i.test(api.env.language);
  const t = (zh,en) => chinese ? zh : en;
  let panel, worker, ready, session = 0, root, items = new Map(), revision = 0;
  let pendingRefresh, fromDiagram;
  let request = {query:'',kind:'all',page:0,sequence:0};
  const post = message => panel?.webview.postMessage(message);
  function stop() {
    session++;
    items.clear();
    worker?.terminate();
    worker = undefined;
    root = undefined;
  }
  function fail(error) {
    stop();
    post({type:'error',message:error.message});
  }
  function refresh(force = false) {
    pendingRefresh = updateIndex(force);
    return pendingRefresh;
  }
  async function updateIndex(force) {
    if (!ready) return;
    const folder = target.folder(), current = ++revision;
    const base = await sourceRoot(target,folder,api.workspace.isTrusted).catch(()=>undefined);
    if (!ready || current !== revision) return;
    if (!force && worker && base === root) return;
    const version = await sourceVersion(base);
    if (!ready || current !== revision) return;
    stop();
    root = base;
    request.page = 0;
    post({type:'index',root,version,session});
    const active = worker = new Worker(path.join(__dirname,'manualIndex.js'),{
      workerData:{task:'zephyr-view:manual',root,extension:context.extensionUri.fsPath,chinese,request},execArgv:[]
    });
    active.on('message', data => {
      if (worker !== active) return;
      if (data.rebuild) return refresh(true).catch(fail);
      if (data.error) return fail(new Error(data.error));
      publishPage(active,data).catch(fail);
    });
    active.on('error', error => {if (worker === active) fail(error);});
    active.on('exit', () => {
      if (worker === active) fail(new Error(t('索引已停止，请重试。','Index stopped. Try again.')));
    });
  }

  async function publishPage(active,data) {
    // A query can finish while the build selection is changing. Only the
    // worker belonging to the final resolved checkout may publish that page.
    let pending;
    do {
      pending = pendingRefresh;
      await pending;
    } while (pending !== pendingRefresh);
    if (worker !== active || data.sequence !== request.sequence) return;
    items = new Map(data.items.map(item=>[item.id,item]));
    post({...data,...request,type:'results',session});
  }

  async function receive(message) {
    if (message?.type === 'ready') {
      ready = true;
      post({type:'query',query:request.query,kind:request.kind,page:request.page});
      return refresh(true);
    }
    if (!ready || !message) return;
    if (message.type === 'reload') return refresh(true);
    if (message.type === 'search' && typeof message.query === 'string' &&
        ['all','api','doc','guide'].includes(message.kind)) {
      request = {query:message.query.slice(0,120), kind:message.kind, page:Number.isSafeInteger(message.page) ? message.page : 0,
        sequence:request.sequence+1};
      items.clear();
      worker?.postMessage(request);
      return;
    }
    if (message.type !== 'open') return;
    // A workspace switch can still be resolving the new source tree.
    const pending = pendingRefresh;
    await pending;
    if (pending !== pendingRefresh || message.session !== session || message.sequence !== request.sequence) return;
    const row = items.get(message.id);
    if (!row || (row.kind !== 'guide' && (!root || !api.workspace.isTrusted))) return;
    const base = row.kind === 'guide' ? context.extensionUri : api.Uri.file(root);
    const uri = api.Uri.joinPath(base,...row.file.split('/'));
    const pos = new api.Position(row.line-1,0);
    const visible = api.window.visibleTextEditors?.find(editor=>editor.document.uri.toString()===uri.toString());
    const viewColumn = visible?.viewColumn ?? (fromDiagram ? panel.viewColumn : undefined) ?? api.ViewColumn.Beside;
    await api.window.showTextDocument(uri,{selection:new api.Range(pos,pos),viewColumn,preview:true});
  }

  function open(resource) {
    const fromStudio = typeof resource?.apiName === 'string' && /^[A-Za-z_]\w{0,119}$/.test(resource.apiName);
    const query = fromStudio ? resource.apiName : selectedTerm(api.window.activeTextEditor,resource);
    // Beside is relative to the active group, which may already be the source pane.
    const sourceColumn = fromStudio && Number.isInteger(resource.sourceColumn) &&
      resource.sourceColumn > 0 && resource.sourceColumn <= 9 && resource.sourceColumn !== resource.diagramColumn
      ? resource.sourceColumn : undefined;
    const beside = sourceColumn ?? api.ViewColumn.Beside;
    if (query) request = {query,kind:'all',page:0,sequence:request.sequence+1};
    else if (!panel) request = {query:'',kind:'all',page:0,sequence:0};
    if (panel) {
      if (fromStudio) fromDiagram = true;
      const coversDiagram = fromStudio && resource.diagramColumn && panel.viewColumn === resource.diagramColumn;
      panel.reveal(coversDiagram ? beside : panel.viewColumn);
      if (ready) {
        post({type:'query',query:request.query,kind:request.kind,page:request.page});
        if (query) worker?.postMessage(request);
        return refresh().catch(fail);
      }
      return;
    }
    fromDiagram = fromStudio;
    const media = api.Uri.joinPath(context.extensionUri,'media');
    panel = api.window.createWebviewPanel('zephyrWorkbench.manual',t('Zephyr 手册','Zephyr manual'),
      fromStudio ? beside : api.ViewColumn.Active,{enableScripts:true,localResourceRoots:[media],retainContextWhenHidden:true});
    const update = () => refresh().catch(fail);
    const listeners = [
      panel.webview.onDidReceiveMessage(message=>receive(message).catch(error=>{
        if (message?.type === 'open') return api.window.showWarningMessage(error.message);
        fail(error);
      })),
      target.onDidChangeTreeData(update),
      api.workspace.onDidChangeWorkspaceFolders(update),
      api.workspace.onDidSaveTextDocument(document=>{
        if (!api.workspace.isTrusted || document.uri.scheme !== 'file') return;
        if (/(?:^|[\\/])(?:\.west[\\/]config|west\.yml)$/.test(document.uri.fsPath)) {
          update();
          return;
        }
        if (!root) return;
        const file = path.relative(root,document.uri.fsPath).split(path.sep).join('/');
        if (file==='VERSION') return refresh(true).catch(fail);
        if (!/^(doc\/.*\.(rst|md)|include\/zephyr\/.*\.h)$/.test(file) ||
            file.split('/').slice(0,-1).some(dir=>/^[._]|^(build|releases|images)$/.test(dir))) return;
        request = {...request,sequence:request.sequence+1};
        items.clear();
        post({type:'updating',session});
        worker.postMessage({...request,changed:file});
      })
    ];
    if (api.workspace.onDidGrantWorkspaceTrust) listeners.push(api.workspace.onDidGrantWorkspaceTrust(update));
    panel.onDidDispose(()=>{
      for (const listener of listeners) listener.dispose();
      ready = false;
      revision++;
      panel = undefined;
      stop();
    });
    panel.webview.html = markup(api,media,panel.webview,chinese);
  }

  return {open,dispose:()=>panel?.dispose()};
}

module.exports = {createManual,selectedTerm,sourceRoot,markup};
