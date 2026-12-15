'use strict';

const path=require('node:path').posix;
const {uml_templates}=require('./umlTemplates');
const {model_uri,preview_model}=require('./plantumlPreview');
const {require_canvas_editor,open_canvas}=require('./umletModeling');

const filters={UML:['puml','plantuml','uxf'],PlantUML:['puml','plantuml'],UMLet:['uxf']};
const is_canvas=uri=>/\.uxf$/i.test(uri.path);
const windows_folder=uri=>/^\/[a-z]:\//i.test(uri?.path) || (uri?.scheme==='file' && !!uri.authority);

/** Remote URI strings retain the provider and authority when edited in the form. */
function folder_text(uri) {
  if (!uri) return '';
  if (uri.scheme!=='file') return uri.toString();
  return uri.authority ? '//'+uri.authority+uri.path : uri.path.replace(/^\/(?=[a-z]:\/)/i,'');
}

function folder_uri(vscode,base,input,t) {
  const value=typeof input==='string' ? input.trim() : '';
  if (!value) return base;
  const invalid=()=>Error(t('请选择有效目录，或输入绝对路径或工作区相对路径。',
    'Choose a directory or enter an absolute or workspace-relative path.'));
  if (/[\0\r\n]/.test(value) || /^[a-z]:(?![\\/])/i.test(value)) throw invalid();
  const {Uri}=vscode;
  if (/^[\w+.-]+:\/\//.test(value) && !/^[a-z]:/i.test(value)) {
    let uri;
    try {uri=Uri.parse(value,true);} catch {throw invalid();}
    if (uri.query || uri.fragment || !uri.path.startsWith('/') ||
        !['file','vscode-remote',base?.scheme].includes(uri.scheme)) throw invalid();
    return uri;
  }
  const windows=windows_folder(base) || /^(?:[a-z]:[\\/]|\\\\)/i.test(value);
  const name=windows ? value.replaceAll('\\','/') : value;
  if (name.startsWith('//')) {
    if (!/^\/\/[^/]+\/[^/]+/.test(name)) throw invalid();
    return Uri.file(name);
  }
  if (/^[a-z]:\//i.test(name)) return base && base.scheme!=='file'
    ? base.with({path:'/'+path.normalize(name)}) : Uri.file(name);
  if (name.startsWith('/')) return base ? base.with({path:path.normalize(name)}) : Uri.file(name);
  if (!base) throw Error(t('未打开工作区，请选择目录或输入绝对路径。',
    'Choose a directory or enter an absolute path when no workspace is open.'));
  return Uri.joinPath(base,name);
}

/** Browsing remains available even if the current draft path is invalid or missing. */
async function pick_location(vscode,base,input,options,t) {
  let start;
  try {
    start=folder_uri(vscode,base,input,t);
    if (start && !((await vscode.workspace.fs.stat(start)).type & vscode.FileType.Directory)) start=base;
  } catch {start=base;}
  return (await vscode.window.showOpenDialog({...options,defaultUri:start,canSelectMany:false}))?.[0];
}

function browse_folder(vscode,base,input,t) {
  return pick_location(vscode,base,input,{title:t('选择图文件目录','Choose diagram folder'),
    canSelectFiles:false,canSelectFolders:true},t);
}

async function open_diagram(vscode,uri,preview,t) {
  if (is_canvas(uri)) return open_canvas(vscode,uri);
  if (!model_uri(uri)) throw Error(t('请选择 .puml、.plantuml 或 .uxf 文件。','Choose a .puml, .plantuml or .uxf file.'));
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri),{preview:false});
  if (preview) await preview_model(vscode,uri,t);
}

async function open_existing(vscode,base,t,typed_folder) {
  const uri=await pick_location(vscode,base,typed_folder,{title:t('打开 UML 图','Open UML diagram'),
    filters,canSelectFiles:true,canSelectFolders:false},t);
  if (!uri) return;
  if (is_canvas(uri)) await require_canvas_editor(vscode,t);
  try {await open_diagram(vscode,uri,false,t);}
  catch (error) {throw Error(t('无法打开图文件。','Could not open the diagram.')+' '+error.message);}
  return uri;
}

function file_name(value,canvas,folder,t) {
  const name=typeof value==='string' ? value.trim() : '';
  const reserved=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
  if (!name || /^\.+$|^\.(puml|plantuml|uxf)$/i.test(name) || /[\\/\x00-\x1f]/.test(name) ||
      (windows_folder(folder) && (/[<>:"|?*]/.test(name) || reserved.test(name)))) {
    throw Error(t('请输入单个有效文件名，并在目录栏选择位置。','Enter a valid filename and select its folder separately.'));
  }
  const suffix=path.extname(name).toLowerCase();
  if (!suffix) return name+(canvas ? '.uxf' : '.puml');
  if (!(canvas ? filters.UMLet : filters.PlantUML).includes(suffix.slice(1))) {
    throw Error(canvas ? t('画布文件需要 .uxf 扩展名。','Use the .uxf extension for a canvas.') :
      t('图文件需要 .puml 或 .plantuml 扩展名。','Use a .puml or .plantuml extension for a diagram.'));
  }
  return name;
}

class DiagramConflict extends Error {
  constructor(uri,canOpen,t) {
    super(t('文件已存在。请更改文件名或打开已有图。','This file already exists. Change its name or open the existing diagram.'));
    this.uri=uri;
    this.canOpen=canOpen;
  }

  // Read once on conflict, even for a remote folder with many numbered files.
  // A suggestion never reserves the name. Creating it still uses write_new.
  async suggest(vscode) {
    const name=path.basename(this.uri.path),ext=path.extname(name);
    const stem=name.slice(0,-ext.length);
    let entries;
    try {entries=await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(this.uri,'..'));}
    catch {return;} // A provider may allow opening a known file but not listing its parent.
    const taken=new Set(entries.map(([entry])=>entry.toLowerCase()));
    taken.add(name.toLowerCase());
    const numbered=/^(.+)-[1-9]\d*$/.exec(stem);
    const base=numbered && taken.has((numbered[1]+ext).toLowerCase())?numbered[1]:stem;
    for (let i=2;;i++) {
      const next=base+'-'+i+ext;
      if (!taken.has(next.toLowerCase())) return next;
    }
  }
}

/** An exclusive create also protects the target if another process wins after the stat check. */
async function write_new(vscode,uri,source,t) {
  const check=async()=>{
    const existing=await vscode.workspace.fs.stat(uri).catch(()=>undefined);
    if (existing) throw new DiagramConflict(uri,Boolean(existing.type & vscode.FileType.File),t);
  };
  await check();
  const edit=new vscode.WorkspaceEdit();
  edit.createFile(uri,{overwrite:false,contents:Buffer.from(source,'utf8')});
  const message=t('无法新建图文件。请选择可写目录和未使用的文件名。',
    'Could not create the diagram. Choose a writable folder and an unused filename.');
  const created=await vscode.workspace.applyEdit(edit).then(Boolean,()=>false);
  if (!created) {
    await check();
    throw Error(message);
  }
}

async function create_diagram(vscode,base,form,t) {
  const canvas=form.template==='umlet';
  const model=uml_templates.find(item=>item.id===form.template);
  if (!canvas && !model) throw Error(t('请选择图种。','Choose a diagram type.'));
  const folder=folder_uri(vscode,base,form.folder,t);
  if (!folder) throw Error(t('请选择存放图文件的目录。','Choose a folder for the diagram.'));
  const uri=vscode.Uri.joinPath(folder,file_name(form.name,canvas,folder,t));
  const parent=await vscode.workspace.fs.stat(folder).catch(()=>undefined);
  if (!(parent?.type & vscode.FileType.Directory)) {
    throw Error(t('请选择可访问的现有目录。','Choose an existing, accessible directory.'));
  }
  if (canvas) await require_canvas_editor(vscode,t);
  await write_new(vscode,uri,model?.source || '',t);
  try {await open_diagram(vscode,uri,form.preview===true,t);}
  catch (error) {throw Error(t('文件已创建，但打开或预览失败。','File created, but opening or preview failed.')+' '+error.message);}
  return uri;
}

module.exports={browse_folder,open_existing,create_diagram,folder_text,write_new,open_diagram,DiagramConflict};
