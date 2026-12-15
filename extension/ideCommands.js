'use strict';
const {isDebugMotion}=require('./threadDebug');

const pages = new Map([
  ['goBuild','build'], ['goWorkspace','workspace'],
  ['goConfiguration','configuration'], ['goModules','modules']
]);
const tools = new Map([
  ['studio','openProgrammingStudio'], ['uml','umlModeling'],
  ['kconfig','kconfig'], ['devicetree','inspectDevicetree'], ['chooseBuild','chooseBuild'], ['refresh','refresh']
]);

/** Route the IDE controls against the workspace that was displayed when the user clicked. */
function create_ide_commands(host) {
  const preparing = new Set();
  async function start(action, folder, ...args) {
    if (preparing.has(folder)) return;
    preparing.add(folder);
    try { return await host.run(action,...args); }
    finally { preparing.delete(folder); }
  }
  return (action, id, displayed_folder) => {
    if (host.folder() !== displayed_folder) return;
    if (action === 'openFolder') return host.execute('vscode.openFolder');
    if (pages.has(action)) return host.open(pages.get(action));
    if (action === 'searchManual') return host.execute('zephyrWorkbench.searchManual');
    if (action === 'guide') return host.execute('zephyrWorkbench.gettingStarted');
    if (action === 'configure' || action === 'build') return start(action,displayed_folder);
    if (!displayed_folder) return;
    if (action === 'clearConfiguration' && id) return start(action,displayed_folder,id);
    if (action === 'chooseBoard') return host.open('build', {pickBoard:true});
    if (action === 'debug') return host.debug(id,displayed_folder);
    if (action === 'stopDebug') return host.stopDebug(id,displayed_folder);
    if (isDebugMotion(action)) return host.controlDebug(action,id);
    if (action === 'selectLaunch') return host.selectLaunch(id,displayed_folder);
    if (action === 'selectFolder') return host.selectFolder(id);
    if (action === 'openRow') return host.openRow(id,displayed_folder);
    if (tools.has(action)) return host.execute('zephyrWorkbench.' + tools.get(action));
  };
}

module.exports = {create_ide_commands};
