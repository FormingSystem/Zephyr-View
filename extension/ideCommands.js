'use strict';

const pages = new Map([
  ['goHome','home'], ['goBuild','build'], ['goWorkspace','workspace'],
  ['goConfiguration','configuration'], ['goModules','modules']
]);
const tools = new Map([
  ['studio','openProgrammingStudio'], ['uml','umlModeling'],
  ['kconfig','kconfig'], ['chooseBuild','chooseBuild'], ['refresh','refresh']
]);

/** Route the IDE controls against the workspace that was displayed when the user clicked. */
function create_ide_commands(host) {
  const preparing = new Set();
  async function start(action, folder) {
    if (preparing.has(folder)) return;
    preparing.add(folder);
    try { return await host.run(action); }
    finally { preparing.delete(folder); }
  }
  return (action, id, displayed_folder) => {
    if (host.folder() !== displayed_folder) return;
    if (action === 'openFolder') return host.execute('vscode.openFolder');
    if (pages.has(action)) return host.open(pages.get(action));
    if (action === 'guide') return host.execute('zephyrWorkbench.gettingStarted');
    if (action === 'configure' || action === 'build') return start(action,displayed_folder);
    if (!displayed_folder) return;
    if (action === 'openSourceFile') return host.openSourceFile(id,displayed_folder);
    if (action === 'openSource') return host.openSource(displayed_folder);
    if (action === 'debug') return host.debug(id,displayed_folder);
    if (action === 'selectLaunch') return host.selectLaunch(id,displayed_folder);
    if (action === 'selectFolder') return host.selectFolder(id);
    if (action === 'openRow') return host.openRow(id,displayed_folder);
    if (tools.has(action)) return host.execute('zephyrWorkbench.' + tools.get(action));
  };
}

module.exports = {create_ide_commands};
