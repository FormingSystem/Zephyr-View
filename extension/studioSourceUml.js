'use strict';

const {posix:path,win32}=require('node:path');
const {createHash}=require('node:crypto');
const {write_new,open_diagram}=require('./umlModelFiles');
const {model_uri}=require('./plantumlPreview');
const {uri_key}=require('./sourceHeaderDiscovery');

const origin_marker="' zephyr-view-source-v1 ";
const signature_key=row=>createHash('sha256').update((row.signature || '').replace(/\s+/g,' ').trim()).digest('hex');

function relative_source(base,file) {
  if (/^\/[a-z]:\//i.test(base.path))
    return win32.relative(base.path.slice(1),file.path.slice(1)).replaceAll('\\','/');
  if (base.scheme==='file' && base.authority && file.authority)
    return win32.relative('//'+base.authority+base.path,'//'+file.authority+file.path).replaceAll('\\','/');
  return path.relative(base.path,file.path);
}

function application_origin(folder,application) {
  return {workspace:path.basename(folder.path),application:relative_source(folder,application) || '.'};
}

function origin_at(document) {
  if (!model_uri(document.uri) || document.lineCount<2) return;
  const line=document.lineAt(1).text;
  if (!line.startsWith(origin_marker)) return;
  try {
    const origin=JSON.parse(Buffer.from(line.slice(origin_marker.length),'base64url').toString('utf8'));
    if (typeof origin?.workspace!=='string' || typeof origin.application!=='string') return;
    if (origin.kind==='communication' || origin.kind==='activity' && typeof origin.file==='string' &&
        typeof origin.name==='string' && /^[a-f0-9]{64}$/.test(origin.signature)) return origin;
  } catch { /* A hand-edited model can have no source reference. */ }
}

// Source paths from a design are matched against the current index, never opened directly.
function origin_function(flow,origin) {
  const matches=flow.indexed_model.functions.filter(fn=>{
    if (fn.name!==origin.name) return false;
    const loc=flow.locations.get(fn.id);
    return loc && relative_source(flow.application,loc.file.uri)===origin.file &&
      signature_key(loc.row)===origin.signature;
  });
  return matches.length===1?matches[0].id:undefined;
}

/** Export the revision displayed in the studio, using the host's index and source handles. */
async function export_source_uml(api,application,flow,{kind,id,revision}) {
  const t=(zh,en)=>api.env.language.startsWith('zh')?zh:en;
  const index=flow.indexed_model;
  const check_current=()=>{
    if (!api.workspace.isTrusted || !index || flow.disposed || flow.serial!==revision || index.revision!==revision)
      throw Error(t('源码索引已变化，请在最新的 UML 图上重新保存。','The source index changed. Save again from the updated UML diagram.'));
  };
  check_current();
  const fn=kind==='activity' && index.functions.find(row=>row.id===id);
  if (kind!=='communication' && !fn) throw Error(t('请选择要保存的函数活动图或应用通信图。','Choose a function activity or application communication diagram to save.'));
  const stem=(fn?fn.name:path.basename(application.path)).replace(/[^\p{L}\p{N}_.-]+/gu,'_') || 'application';
  const destination=await api.window.showSaveDialog({
    defaultUri:api.Uri.joinPath(application,stem+'-'+kind+'.puml'),
    filters:{PlantUML:['puml','plantuml']},saveLabel:t('另存 UML 设计图','Save UML design as')
  });
  if (!destination) return;
  check_current();
  if (!model_uri(destination)) throw Error(t('请选择 .puml 或 .plantuml 文件。','Choose a .puml or .plantuml file.'));
  if (api.workspace.textDocuments.some(doc=>doc.isDirty && (uri_key(doc.uri)===uri_key(destination) ||
      doc.uri.scheme==='untitled' && destination.scheme==='file' && uri_key(doc.uri.with({scheme:'file'}))===uri_key(destination))))
    throw Error(t('图文件有未保存的编辑，请另选文件名。','The diagram has unsaved edits. Choose another filename.'));

  const uml=require('./media/threadStudio/source_uml_model');
  const origin={...application_origin(flow.folder.uri,application),kind};
  let diagram;
  if (fn) {
    const loc=flow.locations.get(fn.id);
    const result=loc && await flow.read_control_flow(loc);
    if (result?.graph?.nodes) {
      diagram=uml.activity(fn,result.graph,t);
      Object.assign(origin,{file:relative_source(application,loc.file.uri),name:fn.name,signature:signature_key(loc.row)});
    }
  } else diagram=uml.communication(index,t);
  check_current();
  if (!diagram?.nodes.size) throw Error(t('当前源码没有可保存的图。','No diagram is available for the current source.'));
  const marker=origin_marker+Buffer.from(JSON.stringify(origin)).toString('base64url');
  const source=uml.plantuml(diagram).replace(/\n/,'\n'+marker+'\n');
  await write_new(api,destination,source,t);
  try {await open_diagram(api,destination,false,t);}
  catch (error) {throw Error(t('图已保存，打开文件失败。','Diagram saved, but the file could not be opened.')+' '+error.message);}
  return destination;
}

module.exports={application_origin,origin_at,origin_function,export_source_uml};
