'use strict';

const extension_id='theumletteam.umlet';
const view_type='uxfCustoms.umletEditor';

/** Check the optional editor before creating a canvas on disk. */
async function require_canvas_editor(vscode,t) {
  if (vscode.extensions.getExtension(extension_id)) return;
  const message=t('拖放画布需要 UMLet 扩展。','The drag-and-drop canvas requires UMLet.');
  const details=t('查看 UMLet 扩展','View UMLet extension');
  if (await vscode.window.showInformationMessage(message,details)===details) {
    await vscode.commands.executeCommand('extension.open',extension_id);
  }
  throw Error(message);
}

const open_canvas=(vscode,uri)=>vscode.commands.executeCommand('vscode.openWith',uri,view_type);

module.exports={require_canvas_editor,open_canvas};
