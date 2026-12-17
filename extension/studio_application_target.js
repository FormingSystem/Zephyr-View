'use strict';

const {resolveDirectory}=require('./fileDialogs');
const {isApplication}=require('./applicationCatalog');

function configured_application(api,folder,target,context) {
  const key=folder.uri.toString(),selection=target.selection;
  const configured=api.workspace.getConfiguration('zephyrWorkbench',folder.uri).get('locations')?.application;
  const value=context.workspaceState.get('buildSetup.app:'+key) || configured ||
    (selection?.folder===key && selection.app) || target.sidebarApplication?.(folder);
  if (typeof value==='string' && value.trim()) return resolveDirectory(folder.uri,value);
}

/** Resolve the selected application before loading the studio and its analyzers. */
async function selected_application(api,folder,target,context) {
  if (!folder) return;
  let uri=configured_application(api,folder,target,context);
  if (!uri && target.prepareStudioApplication && api.workspace.isTrusted!==false) {
    await target.prepareStudioApplication(folder);
    // A newer selection or build refresh may have replaced the pending read.
    uri=configured_application(api,folder,target,context);
  }
  if (uri) {
    const stat=await api.workspace.fs.stat(uri).catch(()=>undefined);
    return stat?.type & api.FileType.Directory ? uri : undefined;
  }
  const cmake=api.Uri.joinPath(folder.uri,'CMakeLists.txt');
  const bytes=await api.workspace.fs.readFile(cmake).catch(()=>undefined);
  if (bytes && isApplication(Buffer.from(bytes).toString('utf8'))) return folder.uri;
}

module.exports={configured_application,selected_application};
