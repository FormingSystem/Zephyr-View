'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const guide = /^(?:GETTING_STARTED(?:\.en)?|guides\/[^/]+)\.md$/i;
const image = /\.(?:png|gif|jpe?g|webp)$/i;
const guideMedia = /^(?:guides\/media|media\/guide)\//;
const documentFile = /\.(?:md|rst)$/i;
const source = /(?:\.(?:c|cpp|h|hpp|conf|cmake|dts|dtsi|overlay|ya?ml)|_defconfig|\/(?:CMakeLists\.txt|Kconfig(?:\.[\w.-]+)?))$/i;

function validSource(item) {
  const file=item?.file;
  if (typeof file!=='string' || path.posix.normalize(file)!==file || /[\\:\0]/.test(file)) return false;
  if (item.kind==='guide') return guide.test(file);
  if (item.kind==='doc') return file.startsWith('doc/') && documentFile.test(file);
  return item.kind==='api' && /^include\/zephyr\/.*\.h$/i.test(file);
}

// Markdown paths use '/' even when the VS Code host runs on Windows.
function relativeFile(file,link) {
  if (!link) return file;
  const decoded=decodeURIComponent(link);
  if (/^\/|[\\:?#\x00-\x1f\x7f]/.test(decoded)) return;
  const target=path.posix.join(path.posix.dirname(file),decoded).replace(/\/$/,'');
  if (target.split('/').some(part=>part.startsWith('.') || /[. ]$/.test(part))) return;
  return target;
}

// Render only shipped raster assets. Never read the workspace or fetch a
// remote image while preparing a search page.
function guideImage(api,webview,extensionUri,item,src) {
  if (item?.kind!=='guide' || !validSource(item) || typeof src!=='string') return;
  try {
    const file=relativeFile(item.file,src);
    if (!guideMedia.test(file) || !image.test(file)) return;
    return webview.asWebviewUri(api.Uri.joinPath(extensionUri,...file.split('/'))).toString();
  } catch {return undefined;}
}

function resourceKind(file,bundled) {
  if (/^README(?:\.en)?\.(?:md|rst)$/i.test(file)) return 'document';
  if (bundled) {
    if (guide.test(file)) return 'document';
    if (guideMedia.test(file) && image.test(file)) return 'image';
    if (!file.startsWith('examples/')) return;
  } else if (!/^(?:doc|include\/zephyr|samples)\//.test(file)) return;
  if (documentFile.test(file)) return 'document';
  if (source.test(file)) return 'source';
  if (bundled && !path.posix.extname(file)) return 'folder';
}

function lineOf(text,fragment) {
  const line=/^L([1-9]\d*)$/i.exec(fragment);
  if (line) return Number(line[1])<=text.lineCount ? Number(line[1])-1 : -1;
  const name=fragment.toLowerCase();
  for (let i=0;i<text.lineCount;i++) {
    const label=/^\s*\.\.\s+_([^:]+):\s*$/.exec(text.lineAt(i).text);
    if (label?.[1].toLowerCase()===name) return i;
  }
  return -1;
}

async function openManualLink(api,extensionUri,root,item,href,isCurrent) {
  if (!validSource(item) || typeof href!=='string' || !href || /[\\\x00-\x1f\x7f]/.test(href)) return false;
  const bundled=item.kind==='guide';
  const current=()=>isCurrent() && (bundled || (root && api.workspace.isTrusted));
  try {
    if (!current()) return false;
    if (/^https?:\/\/[^/]/i.test(href)) {
      const url=new URL(href);
      if (url.username || url.password) return false;
      return Boolean(await api.env.openExternal(api.Uri.parse(url.href,true)));
    }
    const hash=href.indexOf('#');
    const fragment=hash<0 ? '' : decodeURIComponent(href.slice(hash+1));
    if (/[\x00-\x1f\x7f]/.test(fragment)) return false;
    const file=relativeFile(item.file,hash<0?href:href.slice(0,hash));
    const kind=file && resourceKind(file,bundled);
    if (!kind) return false;
    const base=bundled ? extensionUri.fsPath : root;
    if (!path.isAbsolute(base)) return false;
    const target=path.join(base,...file.split('/'));
    const [directory,resolved]=await Promise.all([fs.realpath(base),fs.realpath(target)]);
    // The checkout itself may be an alias. Do not follow links inside it
    // into another checkout or a different class of resource.
    if (path.relative(directory,resolved)!==file.split('/').join(path.sep)) return false;
    const stat=await fs.stat(resolved);
    if (!(kind==='folder' ? stat.isDirectory() : stat.isFile()) || !current()) return false;
    const uri=bundled ? api.Uri.joinPath(extensionUri,...file.split('/')) : api.Uri.file(target);
    if (kind==='image' || kind==='folder') {
      if (fragment) return false;
      await api.commands.executeCommand(kind==='image'?'vscode.open':'revealFileInOS',uri);
    } else if (/\.md$/i.test(file)) {
      await api.commands.executeCommand('markdown.showPreview',fragment ? uri.with({fragment}) : uri);
    } else {
      const options={viewColumn:api.ViewColumn.Beside,preview:true};
      if (fragment) {
        const text=await api.workspace.openTextDocument(uri);
        const line=lineOf(text,fragment);
        if (line<0 || !current()) return false;
        options.selection=new api.Range(line,0,line,0);
      }
      await api.window.showTextDocument(uri,options);
    }
    return true;
  } catch {return false;}
}

module.exports={guideImage,openManualLink};
