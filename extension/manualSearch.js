'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const {Worker} = require('node:worker_threads');
const {ManualBookmarks,bookmarkKey}=require('./manualBookmarks');
const {randomBytes} = require('node:crypto');
const {isZephyrSource,sameCheckout} = require('./checkout');
const {ManualConfiguration,configurationSource,settingName} = require('./manualConfiguration');
const {manualDirectory,guideImage,openManualLink,documentPicture,pictureReader} = require('./manualMarkdownLinks');

// File associations can make generated .config files open in C/C++ mode.
// A configuration selection must never pass its value to the C text search.
function configurationKind(document) {
  const file=path.win32.basename(document.fileName || '');
  if (/(?:\.conf|^\.config|_defconfig)$/i.test(file)) return 'assignment';
  if (/^Kconfig(\..*)?$/i.test(file) || document.languageId==='kconfig') return 'kconfig';
}

function configurationTerm(document,selection,kind) {
  const {line,character}=selection.active;
  const text=document.lineAt(line).text;
  // Values may include credentials. Only use the key, even if the click
  // or the editor selection covers the right hand side of the assignment.
  const assignment=text.match(/^\s*(?:#\s*(CONFIG_\w+)\s+is not set\b|(CONFIG_\w+)\s*=)/);
  if (assignment) return assignment[1] || assignment[2];
  if (kind!=='kconfig') return '';
  const declaration=text.match(/^\s*(?:menu)?config\s+([A-Za-z_]\w*)\b/);
  if (declaration) return 'CONFIG_'+declaration[1];
  // Recognize identifiers in Kconfig expressions, excluding prompts and comments.
  if (!/^\s*(?:depends\s+on|visible\s+if|select|imply|default|if|range|def_bool|def_tristate)\s+/.test(text)) return '';
  const position=selection.isEmpty ? character : selection.start.character;
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"?|#.*|\b[A-Z_]\w*\b/g)) {
    if (position>=match.index && position<=match.index+match[0].length && /^[A-Z_]/.test(match[0]))
      return 'CONFIG_'+match[0];
  }
  return '';
}

function selectedTerm(editor, resource) {
  if (!editor) return '';
  const {document,selection} = editor;
  if (resource && resource.toString() !== document.uri.toString()) return '';
  const kind=configurationKind(document);
  if (kind) {
    if ((!resource && selection.isEmpty) || (!selection.isEmpty && !selection.isSingleLine)) return '';
    const symbol=configurationTerm(document,selection,kind);
    return symbol.length<=120 ? symbol : '';
  }
  if (!['c','cpp'].includes(document.languageId)) return '';
  if (!selection.isEmpty && selection.isSingleLine) {
    const text = document.getText(selection).trim();
    return text.match(/^([a-zA-Z_]\w{0,119})\s*\(.*\)\s*;?$/)?.[1] || text.slice(0,120);
  }
  if (!resource) return '';
  const range = document.getWordRangeAtPosition(selection.active);
  return range ? document.getText(range).slice(0,120) : '';
}

async function sourceRoot(target, folder, trusted) {
  return (await manualTarget(target,folder,trusted))?.root;
}

async function manualTarget(target,folder,trusted) {
  if (!trusted || folder?.uri.scheme !== 'file') return;
  const build = await target.buildDir(folder);
  const source = target.manualSource && await target.manualSource(folder,build);
  const read = () => target.targetSnapshot(folder,build);
  // The selected or enclosing Zephyr tree is independent of generated files.
  // Only a build-derived source needs a validated snapshot to choose its tree.
  if (source) return {root:await checkoutRoot({explicit:source},folder), read};
  const snapshot = await read();
  return {root:await checkoutRoot(snapshot,folder), read:() => snapshot};
}

async function checkoutRoot(snapshot,folder) {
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

function manualFile(root,filename) {
  const file=path.relative(root,filename).split(path.sep).join('/');
  if (file==='VERSION') return file;
  if (!/^(doc\/.*\.(rst|md)|include\/zephyr\/.*\.h)$/.test(file) ||
      !manualDirectory(path.posix.dirname(file))) return;
  return file;
}

// A checkout opened through a junction may have editors using its real path
// (and vice versa). Resolve only plausible manual saves outside the usual path.
async function aliasedManualFile(root,filename) {
  if (!/(?:^|[\\/])(?:VERSION|doc[\\/].*\.(?:md|rst)|include[\\/]zephyr[\\/].*\.h)$/i.test(filename)) return;
  try {
    const [base,file]=await Promise.all([fs.realpath(root),fs.realpath(filename)]);
    return manualFile(base,file);
  } catch { return; }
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
    '; img-src '+webview.cspSource+' data:; script-src \'nonce-'+nonce+'\'"><link rel="stylesheet" href="'+asset('manualSearch.css')+'">'+
    '<link rel="stylesheet" href="'+asset('manualBookmarks.css')+'">'+
    '<link rel="stylesheet" href="'+asset('manualContents.css')+'"></head>'+
    '<body><main></main><script nonce="'+nonce+'" src="'+asset('manualTopics.js')+'"></script>'+
    '<script nonce="'+nonce+'" src="'+asset('manualPassage.js')+'"></script>'+
    '<script nonce="'+nonce+'" src="'+asset('manualLayout.js')+'"></script>'+
    '<script nonce="'+nonce+'" src="'+asset('manualBookmarks.js')+'"></script>'+
    '<script nonce="'+nonce+'" src="'+asset('manualContents.js')+'"></script>'+
    '<script nonce="'+nonce+'" src="'+asset('manualSearch.js')+'"></script></body></html>';
}

function createManual(api,context,target) {
  const chinese = /^zh\b/i.test(api.env.language);
  const t = (zh,en) => chinese ? zh : en;
  let panel, worker, ready, session = 0, root, items = new Map(), revision = 0;
  let prepareImage, pendingRefresh, fromDiagram, setting, latestPage, section, readPicture;
  const saved=new ManualBookmarks(context.workspaceState,chinese);
  const configuration = new ManualConfiguration(api,refreshSetting);
  let request = {query:'',kind:'catalog',page:0,sequence:0};
  const post = message => panel?.webview.postMessage(message);
  // The worker owns link targets. The webview receives only their indices and
  // displayable guide images, with null placeholders to preserve numbering.
  function displayItem(item) {
    if (!item.markdown) return item;
    const {tokens,images,ranks}=item.markdown;
    const pictures=[];
    if (api.workspace.isTrusted && item.kind==='doc') {
      images.forEach((src,i)=>{if (documentPicture(item,src)) pictures.push(i);});
    }
    return {...item,markdown:{tokens,...(ranks && {ranks}),...(pictures.length && {pictures}),images:images.map(src=>
      guideImage(api,panel.webview,context.extensionUri,item,src) ?? null)}};
  }
  function requestedSetting() {
    // A catalog query only filters indexed documents, even for CONFIG_*.
    return request.kind==='catalog' ? undefined : settingName(request.query);
  }
  function refreshSetting() {
    if (!ready || !worker || (!requestedSetting() && !section)) return;
    section = setting = undefined;
    request = {...request,sequence:request.sequence+1};
    items.clear();
    post({type:'updating',session});
    worker.postMessage(request);
  }
  function stop() {
    session++;
    configuration.select(undefined);
    section = setting = undefined;
    items.clear();
    worker?.terminate();
    worker = undefined;
    root = readPicture = prepareImage = undefined;
  }
  function fail(error) {
    stop();
    const message=t('无法读取手册，请重建索引。','Cannot read the manual. Rebuild the index.');
    console.error('Zephyr View · '+message,error);
    post({type:'error',message});
  }
  function refresh(force = false) {
    pendingRefresh = updateIndex(force);
    return pendingRefresh;
  }
  // A CONFIG_ lookup, section comparison and link to .config share one
  // validated image. Ordinary document links only wait for the checkout.
  function bindImage(current, base, read) {
    let pending;
    async function select() {
      const snapshot = base && api.workspace.isTrusted && await read();
      const image = await configurationSource(snapshot,base);
      if (ready && revision === current && api.workspace.isTrusted) return configuration.select(image);
    }
    prepareImage = () => pending ??= select().catch(() => {
      if (ready && revision === current) return configuration.select(undefined);
    });
  }
  async function updateIndex(force) {
    if (!ready) return;
    const folder = target.folder(), current = ++revision;
    const {root:base,read} = await manualTarget(target,folder,api.workspace.isTrusted).catch(()=>undefined) || {};
    if (!ready || current !== revision) return;
    if (!force && worker && base === root) {
      bindImage(current,base,read);
      if (section || requestedSetting()) {
        const hit = section || setting;
        void prepareImage().then(changed => {
          if (changed && hit && hit === (section || setting) && current === revision) refreshSetting();
        });
      } else configuration.select(undefined);
      return;
    }
    const version = await sourceVersion(base);
    await saved.pending;
    if (!ready || current !== revision) return;
    stop();
    root = base;
    bindImage(current,base,read);
    request.page = 0;
    // A new checkout must never inherit a file scope from the last checkout.
    delete request.within;
    delete request.group;
    delete request.subset;
    delete request.topic;
    delete request.subtopic;
    saved.select(root);
    post({type:'index',root,version,session,saved:saved.list});
    const active = worker = new Worker(path.join(__dirname,'manualIndex.js'),{
      workerData:{task:'zephyr-view:manual',root,extension:context.extensionUri.fsPath,chinese,request},execArgv:[]
    });
    active.on('message', data => {
      if (worker !== active) return;
      if (data.rebuild) return refresh(true).catch(fail);
      if (data.error) return fail(new Error(data.error));
      if (data.type==='catalogOutline') {
        if (request.kind==='catalog' && data.sequence===request.sequence) post({...data,session});
        return;
      }
      if (data.type==='bookmarkTarget') {
        if (data.sequence===request.sequence && saved.get(data.key)) post({...data,session});
        return;
      }
      if (data.type==='resultPage') {
        if (data.sequence===request.sequence && (items.size || (data.edit && request.subset))) post({...data,session});
        return;
      }
      if (data.type==='matchPage' || data.type==='exampleApi') {
        if (data.sequence===request.sequence && items.has(data.id)) post({...data,session});
        return;
      }
      if (data.type==='occurrence') {
        const {item,sequence}=data;
        if (sequence!==request.sequence || !items.has(item.id)) return;
        if (section?.item.id===item.id) section=undefined;
        // Keep the verified link destinations in the host. A compact reply
        // changes only the hit, never the resources available to the reader.
        if (item.windowId && !item.markdown) {
          const prior=items.get(item.id);
          if (prior.windowId!==item.windowId) return;
          // Copy and API requests only need the original code and its names.
          items.set(item.id,{...item,markdown:prior.markdown,preview:prior.preview,
            examples:item.exampleOffsets ? prior.examples : item.examples});
          post({...data,session});
        } else {
          items.set(item.id,item);
          post({...data,item:displayItem(item),session});
        }
        return;
      }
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
    if (worker !== active || data.sequence !== request.sequence) return;
    const page=latestPage=Symbol();
    const name = requestedSetting();
    let pending,row;
    do {
      pending = pendingRefresh;
      await pending;
      if (worker !== active || data.sequence !== request.sequence || page !== latestPage) return;
      if (name) {
        await prepareImage?.();
        if (pending === pendingRefresh) row=await configuration.lookup(name);
      }
    } while (pending !== pendingRefresh);
    if (worker !== active || data.sequence !== request.sequence || page !== latestPage) return;
    section = undefined;
    setting = row && {sequence:data.sequence,row};
    items = new Map(data.items.map(item=>[item.id,item]));
    post({...data,...request,items:data.items.map(displayItem),type:'results',session,setting:row});
  }

  async function openResource(message) {
    const {id,index,at,sequence}=message;
    const item=items.get(id),pending=pendingRefresh;
    const current=()=>pending===pendingRefresh && message.session===session && sequence===request.sequence &&
      items.get(id)===item && at===(item.point?.at ?? 0) && message.inSection===item.inSection;
    if (!item?.markdown || !current()) return;
    await pending;
    if (!current()) return;
    if (message.type==='manualPicture') {
      const {ticket}=message;
      const trusted=()=>current() && api.workspace.isTrusted;
      if (!trusted() || !Number.isSafeInteger(ticket) || !Number.isSafeInteger(index) ||
          index<0 || index>=item.markdown.images.length || item.kind!=='doc') return;
      readPicture ??= pictureReader(root);
      const src=await readPicture(item,index,trusted);
      if (trusted()) post({type:'manualPicture',session,sequence,id,index,ticket,src});
      return;
    }
    const image=message.type==='manualImage';
    const urls=image ? item.markdown.images : item.markdown.links;
    const href=Number.isSafeInteger(index) && index>=0 ? urls[index] : undefined;
    const allowed=href && (!image || guideImage(api,panel.webview,context.extensionUri,item,href));
    if (allowed && await openManualLink(api,context.extensionUri,root,item,href,current)) return;
    if (!current()) return;
    const restricted=item.kind!=='guide' && !api.workspace.isTrusted;
    return api.window.showWarningMessage(restricted
      ? t('此链接只能在受信任的工作区中打开。','This link requires a trusted workspace.')
      : t('无法打开此手册链接。目标不存在或不受支持。','Cannot open this manual link. The target is missing or unsupported.'));
  }

  async function compareSettings(item) {
    if (!item?.settings?.length) return;
    // The page, not the webview message, determines which symbols can be read.
    const hit=section={item,sequence:request.sequence};
    let pending,result;
    do {
      pending=pendingRefresh;
      await pending;
      if (hit!==section || hit.sequence!==request.sequence) return;
      await prepareImage?.();
      if (pending === pendingRefresh) result=await configuration.lookupMany(item.settings);
    } while (pending!==pendingRefresh);
    if (hit!==section || hit.sequence!==request.sequence) return;
    hit.rows=result?.rows;
    // Arbitrary strings belong only in an explicit single-symbol lookup.
    const rows=result?.rows.map(({name,state,value,line})=>{
      if (state==='found' && !/^(?:[ynm]|-?\d+|0x[\da-f]+)$/i.test(value)) return {name,state:'set',line};
      return {name,state,value,line};
    });
    post({type:'sectionSettings',session,sequence:hit.sequence,id:item.id,rows,app:result?.app,board:result?.board});
  }

  async function handleBookmark(message) {
    const {type,sequence,id}=message;
    if (message.session!==session || sequence!==request.sequence) return;
    const item=type==='saveBookmark' ? items.get(id) : undefined;
    if (type==='saveBookmark' && !item) return;
    const key=item ? bookmarkKey(item) : message.key;
    if (!item && !saved.get(key)) return;
    if (type==='openBookmark') {
      worker?.postMessage({type:'resolveBookmark',entry:saved.get(key),sequence});
      return;
    }
    const error=await saved.change(key,item);
    if (session===message.session) post({type:'bookmarks',session,saved:saved.list,error});
  }

  async function receive(message) {
    if (message?.type === 'ready') {
      ready = true;
      post({type:'query',query:request.query,kind:request.kind,page:request.page,within:request.within,group:request.group,subset:request.subset,topic:request.topic,subtopic:request.subtopic});
      return refresh(true);
    }
    if (!ready || !message) return;
    if (['saveBookmark','removeBookmark','openBookmark'].includes(message.type)) return handleBookmark(message);
    if (['manualLink','manualImage','manualPicture'].includes(message.type)) return openResource(message);
    if (message.type === 'reload') return refresh(true);
    if (message.type === 'search' && typeof message.query === 'string' &&
        ['catalog','all','api','doc','guide','example','error','type','isr','dependency','backlink'].includes(message.kind)) {
      request = {query:message.query.slice(0,120), kind:message.kind, page:Number.isSafeInteger(message.page) ? message.page : 0,
        topic:message.kind==='catalog' && typeof message.topic==='string' &&
          /^(?:guide|(?:doc|api)\.[a-z]{1,24})$/.test(message.topic) ? message.topic : undefined,
        subtopic:message.kind==='catalog' && typeof message.topic==='string' &&
          /^(?:doc|api)\.[a-z]{1,24}$/.test(message.topic) && typeof message.subtopic==='string' &&
          /^[a-z][a-z0-9-]{0,35}$/.test(message.subtopic) ? message.subtopic : undefined,
        subset:message.kind!=='catalog' && typeof message.subset==='string' && message.subset.length<=120 ? message.subset.trim() || undefined : undefined,
        group:message.kind==='api' && typeof message.within==='string' && typeof message.group==='string'
          && /^[\w.-]+$/.test(message.group) ? message.group : undefined,
        within:!['catalog','example','error','type','isr','dependency','backlink'].includes(message.kind) && typeof message.within==='string' ? message.within : undefined,
        sequence:request.sequence+1};
      section=undefined;
      items.clear();
      worker?.postMessage(request);
      return;
    }
    if (message.type==='catalogOutline') {
      const {slot,sequence,ticket,at,filter}=message;
      if (request.kind==='catalog' && message.session===session && sequence===request.sequence &&
          Number.isSafeInteger(slot) && slot>=0 && slot<20 && Number.isSafeInteger(ticket) &&
          Number.isSafeInteger(at) && at>=0 && typeof filter==='string' && filter.length<=120)
        worker?.postMessage({type:'catalogOutline',slot,sequence,ticket,at,filter});
      return;
    }
    if (message.type==='resultPage') {
      const {sequence,at,filter='',anchor}=message;
      const edit=message.edit===true;
      if ((edit ? request.subset : items.size) && message.session===session && sequence===request.sequence &&
          Number.isSafeInteger(at) && at>=0 && typeof filter==='string' && filter.length<=120)
        worker?.postMessage({type:'resultPage',sequence,at,filter,anchor,edit});
      return;
    }
    if (message.type==='occurrence' || message.type==='matchPage') {
      const {sequence,at,id}=message;
      const item=items.get(id);
      const canExpand=item?.expandable || (request.kind==='example' && typeof id==='string');
      if (!item || message.session!==session || sequence!==request.sequence || !Number.isSafeInteger(at) ||
          at<0 || at>=(item.point?.total ?? (canExpand ? 1 : 0))) return;
      const {filter=''}=message;
      if (typeof filter!=='string' || filter.length>120 || (filter && !item.point)) return;
      const windowId=message.windowId===item.windowId ? item.windowId : undefined;
      if (message.type==='matchPage') {
        if (item.point?.total>1)
          worker?.postMessage({type:'matchPage',id,at,sequence,filter,anchor:message.anchor,windowId});
      } else {
        worker?.postMessage({type:'occurrence',id,at,sequence,filter,windowId,keepScope:message.keepScope===true,
          inSection:Boolean(canExpand && message.inSection===true)});
      }
      return;
    }
    if (message.type==='compareSettings') {
      if (message.session!==session || message.sequence!==request.sequence) return;
      if (message.id===null) {section=undefined;return;}
      const item=items.get(message.id);
      if ((item?.point?.at ?? 0)===(message.at ?? 0) && item?.inSection===message.inSection) return compareSettings(item);
      return;
    }
    if (message.type==='exampleApi') {
      const {sequence,id,index,at,choice,name}=message;
      const item=items.get(id);
      if (!api.workspace.isTrusted || !root || message.session!==session || sequence!==request.sequence ||
          !item || at!==(item.point?.at ?? 0) || message.inSection!==item.inSection ||
          !Number.isSafeInteger(index) || !Number.isSafeInteger(choice) || choice<0 ||
          !item.examples?.[index]?.apis?.some(api=>api.name===name && choice<api.total)) return;
      worker?.postMessage({type:'exampleApi',sequence,id,index,at,inSection:item.inSection,name,choice});
      return;
    }
    if (message.type==='copyExample') {
      const {sequence,id,index,at}=message;
      const item=items.get(id);
      if (message.session!==session || sequence!==request.sequence || !item ||
          (item.kind!=='guide' && !api.workspace.isTrusted) || !Number.isSafeInteger(index) ||
          at!==(item.point?.at ?? 0) || message.inSection!==item.inSection) return;
      const example=item.examples?.[index];
      if (!example) return;
      const pending=pendingRefresh;
      await pending;
      if (pending!==pendingRefresh || items.get(id)!==item || sequence!==request.sequence ||
          (item.kind!=='guide' && !api.workspace.isTrusted)) return;
      const reply={type:'exampleCopied',session,sequence,id,index,at,...(item.inSection && {inSection:true})};
      try {
        await api.env.clipboard.writeText(example.code);
        post({...reply,ok:true});
      } catch { post({...reply,ok:false}); }
      return;
    }
    if (message.type !== 'open' && message.type !== 'openSetting') return;
    // A workspace switch can still be resolving the new source tree.
    const pending = pendingRefresh;
    await pending;
    if (pending !== pendingRefresh || message.session !== session || message.sequence !== request.sequence) return;
    if (message.type==='openSetting') {
      const fromSection=message.id!==undefined;
      const hit=fromSection ? section : setting;
      if (!api.workspace.isTrusted || hit?.sequence!==request.sequence) return;
      const original=fromSection
        ? hit.item.id===message.id && Number.isInteger(message.index) && hit.rows?.[message.index]
        : hit.row;
      if (!original?.line) return;
      await prepareImage?.();
      if (pending!==pendingRefresh || !api.workspace.isTrusted) return;
      const fresh=await configuration.lookup(original.name);
      if (pending!==pendingRefresh || hit.sequence!==request.sequence || message.session!==session ||
          !api.workspace.isTrusted || (fromSection && hit!==section)) return;
      if (fresh.line!==original.line || fresh.column!==original.column || fresh.name!==original.name ||
          fresh.state!==original.state || fresh.value!==original.value) return refreshSetting();
      return reveal(api.Uri.file(configuration.source.file),fresh.line,fresh.column,fresh.name.length);
    }
    const row = items.get(message.id);
    if (!row || (row.kind !== 'guide' && (!root || !api.workspace.isTrusted))) return;
    const base = row.kind === 'guide' ? context.extensionUri : api.Uri.file(root);
    const uri = api.Uri.joinPath(base,...row.file.split('/'));
    if ((message.at ?? 0)!==(row.point?.at ?? 0)) return;
    // Bundled reading editions have their own lines. Only the original
    // document, never a translated line number, is a valid editor target.
    if (row.kind==='doc' && row.edition) return reveal(uri,1,0,0);
    if (message.annotation==='dependency') {
      const dep=row.dependencies?.find(({name})=>name===message.name);
      if (dep) return reveal(uri,dep.line,dep.column,dep.name.length);
      return;
    }
    if (message.annotation==='isr') {
      if (row.isr) return reveal(uri,row.isr.line,row.isr.column,row.isr.marker.length);
      return;
    }
    const ref=row.linkRef || row.typeRef;
    if (ref) return reveal(uri,row.line,ref.column,ref.name.length);
    if (row.error) return reveal(uri,row.error.line,row.error.column,row.error.code.length);
    if (row.edition) return reveal(uri,row.line,0,0);
    return reveal(uri,row.line,row.point?.column ?? 0,row.point ? row.match.length : 0);
  }

  async function reveal(uri,line,column,width) {
    const pos = new api.Position(line-1,column);
    const end = width ? new api.Position(line-1,column+width) : pos;
    const visible = api.window.visibleTextEditors?.find(editor=>editor.document.uri.toString()===uri.toString());
    const viewColumn = visible?.viewColumn ?? (fromDiagram ? panel.viewColumn : undefined) ?? api.ViewColumn.Beside;
    await api.window.showTextDocument(uri,{selection:new api.Range(pos,end),viewColumn,preview:true});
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
    else if (!panel) request = {query:'',kind:'catalog',page:0,sequence:0};
    if (panel) {
      if (fromStudio) fromDiagram = true;
      const coversDiagram = fromStudio && resource.diagramColumn && panel.viewColumn === resource.diagramColumn;
      panel.reveal(coversDiagram ? beside : panel.viewColumn);
      if (ready) {
        post({type:'query',query:request.query,kind:request.kind,page:request.page,within:request.within,group:request.group,subset:request.subset,topic:request.topic,subtopic:request.subtopic});
        if (query) worker?.postMessage(request);
        return refresh().catch(fail);
      }
      return;
    }
    fromDiagram = fromStudio;
    const media = api.Uri.joinPath(context.extensionUri,'media');
    const guideMedia = api.Uri.joinPath(context.extensionUri,'guides','media');
    panel = api.window.createWebviewPanel('zephyrWorkbench.manual',t('Zephyr 手册','Zephyr manual'),
      fromStudio ? beside : api.ViewColumn.Active,{enableScripts:true,localResourceRoots:[media,guideMedia],retainContextWhenHidden:true});
    const update = () => refresh().catch(fail);
    const listeners = [
      panel.webview.onDidReceiveMessage(message=>receive(message).catch(error=>{
        if (message?.type === 'open' || message?.type === 'openSetting') {
          const warning=t('无法打开原文，请重建索引后重试。','Cannot open the source. Rebuild the index and try again.');
          console.error('Zephyr View · '+warning,error);
          return api.window.showWarningMessage(warning);
        }
        fail(error);
      })),
      target.onDidChangeTreeData(update),
      api.workspace.onDidChangeWorkspaceFolders(update),
      api.workspace.onDidSaveTextDocument(async document=>{
        if (!api.workspace.isTrusted || document.uri.scheme !== 'file') return;
        if (/(?:^|[\\/])(?:\.west[\\/]config|west\.yml)$/.test(document.uri.fsPath)) {
          update();
          return;
        }
        if (!root) return;
        const source=configuration.source;
        if (source && /(?:^|[\\/])\.config$/i.test(document.uri.fsPath)) {
          // A watcher may miss saves made through a different build alias.
          // Resolve only .config candidates and discard an obsolete selection.
          const same=!path.relative(source.file,document.uri.fsPath) ||
            await sameCheckout(source.file,document.uri.fsPath).catch(()=>false);
          if (same && source===configuration.source && api.workspace.isTrusted) configuration.invalidate();
          return;
        }
        const active=worker;
        const file=manualFile(root,document.uri.fsPath) || await aliasedManualFile(root,document.uri.fsPath);
        if (!file || worker!==active || !api.workspace.isTrusted) return;
        if (file==='VERSION') return refresh(true).catch(fail);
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
