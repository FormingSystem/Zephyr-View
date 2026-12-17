'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const guide = /^(?:GETTING_STARTED(?:\.en)?|guides\/[^/]+)\.md$/i;
const image = /\.(?:png|gif|jpe?g|webp)$/i;
const guideMedia = /^(?:guides\/media|media\/guide)\//;
const documentFile = /\.(?:md|rst)$/i;
const source = /(?:\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|inc|s|conf|cmake|dts|dtsi|overlay|ya?ml)|_defconfig|\/(?:CMakeLists\.txt|Kconfig(?:\.[\w.-]+)?))$/i;

// doc/build and its localized editions contain the build system manuals.
// A build directory elsewhere in the tree still contains generated output.
function manualDirectory(directory) {
  const parts=directory.split('/');
  return parts.every((name,i)=>{
    if (name==='build') return parts[0]==='doc' &&
      (i===1 || (i===2 && /^(?:en|zh(?:-cn)?)$/i.test(parts[1])));
    return !/^[._]|^(releases|images)$/.test(name);
  });
}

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

// Only bundled raster assets go directly into the result list. Never fetch a
// remote image while preparing a search page.
function guideImage(api,webview,extensionUri,item,src) {
  if (item?.kind!=='guide' || !validSource(item) || typeof src!=='string') return;
  try {
    const file=relativeFile(item.file,src);
    if (!guideMedia.test(file) || !image.test(file)) return;
    return webview.asWebviewUri(api.Uri.joinPath(extensionUri,...file.split('/'))).toString();
  } catch {return undefined;}
}

const pictureTypes=new Map([
  ['.svg','svg+xml'],['.png','png'],['.gif','gif'],['.jpg','jpeg'],['.jpeg','jpeg'],['.webp','webp']
]);

function documentPicture(item,src) {
  if (item?.kind!=='doc' || !validSource(item) || typeof src!=='string' || !src) return;
  try {
    // Sphinx interprets a leading slash relative to the documentation root.
    const absolute=item.file.endsWith('.rst') && src.startsWith('/');
    const file=absolute ? relativeFile('doc/index.rst',src.slice(1)) : relativeFile(item.file,src);
    if (file?.startsWith('doc/') && pictureTypes.has(path.posix.extname(file).toLowerCase())) return file;
  } catch {return undefined;}
}

// Cache only successful reads, scoped to one checkout. Recheck aliases and
// file metadata on each visit, even when the chapter's text hasn't changed.
function pictureReader(root) {
  const cache=new Map(), pending=new Map();
  const limit=4*1024*1024;
  let bytes=0;

  async function load(file,stat,key) {
    const handle=await fs.open(file,'r');
    try {
      const buffer=Buffer.alloc(stat.size+1);
      let offset=0;
      while (offset<buffer.length) {
        const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);
        if (!bytesRead) break;
        offset+=bytesRead;
      }
      if (offset!==stat.size) return;
      const mime=pictureTypes.get(path.extname(file).toLowerCase());
      const src='data:image/'+mime+';base64,'+buffer.toString('base64',0,offset);
      cache.set(key,src);
      bytes+=src.length;
      while (cache.size>16 || bytes>8*1024*1024) {
        const oldest=cache.keys().next().value;
        bytes-=cache.get(oldest).length;
        cache.delete(oldest);
      }
      return src;
    } finally {await handle.close();}
  }

  return async (item,index,current)=>{
    const file=documentPicture(item,item.markdown.images[index]);
    if (!file || !root || !current()) return;
    try {
      const local=file.split('/').join(path.sep);
      const [directory,resolved]=await Promise.all([fs.realpath(root),fs.realpath(path.join(root,local))]);
      if (path.relative(directory,resolved)!==local) return;
      const stat=await fs.stat(resolved);
      if (!stat.isFile() || !stat.size || stat.size>limit || !current()) return;
      const key=JSON.stringify([resolved,stat.size,stat.mtimeMs,stat.ctimeMs]);
      if (cache.has(key)) {
        const src=cache.get(key);
        cache.delete(key);
        cache.set(key,src);
        return src;
      }
      if (!pending.has(key)) pending.set(key,load(resolved,stat,key).finally(()=>pending.delete(key)));
      return await pending.get(key);
    } catch {return undefined;}
  };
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

// Zephyr's file role names a checkout-relative path. Keep its namespace
// distinct from ordinary Markdown links and from other west modules.
const zephyrPrefix='zephyr-file:';
function zephyrResource(target) {
  const match=/^([\w.,/+-]+?)(?:#(L([1-9]\d*)(?:-L([1-9]\d*))?))?$/.exec(target);
  if (!match || (match[4] && Number(match[4])<Number(match[3]))) return;
  const file=match[1].replace(/\/$/,''),fragment=match[2] || '';
  if (file.split('/').some(part=>!part || part.startsWith('.') || part.endsWith('.'))) return;
  if (match[1].endsWith('/') && (fragment || path.posix.extname(file))) return;
  if (documentFile.test(file) && file.startsWith('doc/')) return {file,fragment,kind:fragment?'source':'document'};
  if (/(?:^|\/)(?:Makefile|README(?:\.en)?\.rst)$/i.test(file) ||
      source.test('/'+file) || /\.(?:py|sh|toml|txt|defconfig|in|tmpl)$/i.test(file) ||
      /^(?:VERSION|LICENSE)$/.test(file)) return {file,fragment,kind:'source'};
  if (!fragment && !path.posix.extname(file)) return {file,fragment,kind:'folder'};
}

function zephyrFile(content) {
  const named=/^([^<>]+?)\s*<([^<>]+)>$/.exec(content);
  const target=named?.[2] ?? content;
  const resource=zephyrResource(target);
  if (resource) return {href:zephyrPrefix+target,caption:named?.[1] ?? content,target,folder:resource.kind==='folder'};
}

// Both the worker and the host interpret local links the same way.
// This step does not read the filesystem or grant access to a path.
function localResource(item,href) {
  if (!validSource(item) || !href || /[\\\x00-\x1f\x7f]/.test(href)) return;
  try {
    if (item.kind==='doc' && item.file.endsWith('.rst') && href.startsWith(zephyrPrefix))
      return zephyrResource(href.slice(zephyrPrefix.length));
    const hash=href.indexOf('#');
    const file=relativeFile(item.file,hash<0 ? href : href.slice(0,hash));
    const kind=file && resourceKind(file,item.kind==='guide');
    if (!kind) return;
    const fragment=hash<0 ? '' : decodeURIComponent(href.slice(hash+1));
    if (!/[\x00-\x1f\x7f]/.test(fragment)) return {file,fragment,kind};
  } catch { /* An invalid percent escape cannot name a chapter. */ }
}

function lineOf(text,fragment) {
  const line=/^L([1-9]\d*)$/i.exec(fragment);
  if (line) return Number(line[1])<=text.lineCount ? Number(line[1])-1 : -1;
  const name=fragment.toLowerCase();
  let match=-1;
  for (let i=0;i<text.lineCount;i++) {
    const label=/^\s*\.\.\s+_(.+):\s*$/.exec(text.lineAt(i).text);
    if (label?.[1].toLowerCase()!==name) continue;
    if (match!==-1) return -1;
    match=i;
  }
  return match;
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
    const resource=localResource(item,href);
    if (!resource) return false;
    const {file,kind,fragment}=resource;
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
      const command=kind==='image'?'vscode.open':bundled?'revealFileInOS':'revealInExplorer';
      await api.commands.executeCommand(command,uri);
    } else if (kind==='document' && /\.md$/i.test(file)) {
      await api.commands.executeCommand('markdown.showPreview',fragment ? uri.with({fragment}) : uri);
    } else {
      const options={viewColumn:api.ViewColumn.Beside,preview:true};
      if (fragment) {
        const text=await api.workspace.openTextDocument(uri);
        const range=kind==='source' && /^L([1-9]\d*)-L([1-9]\d*)$/i.exec(fragment);
        const line=range ? Number(range[1])-1 : lineOf(text,fragment);
        const end=range ? Number(range[2])-1 : line;
        if (line<0 || end<line || end>=text.lineCount || !current()) return false;
        options.selection=new api.Range(line,0,end,range?text.lineAt(end).text.length:0);
      }
      await api.window.showTextDocument(uri,options);
    }
    return true;
  } catch {return false;}
}

module.exports={manualDirectory,guideImage,openManualLink,documentPicture,pictureReader,localResource,zephyrFile};
