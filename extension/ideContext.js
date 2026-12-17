'use strict';

const {configurationResetScope} = require('./buildConfigurationReset');

const rowCommands = new Set(['vscode.open', 'zephyrWorkbench.inspectDevicetree']);

// Filesystem providers report in the host's language. Keep the original
// diagnostic in the extension log and show the target error in the UI locale.
function target_read_error(vscode, error) {
  const message = vscode.l10n.t('Unable to read build target');
  console.error('Zephyr View · ' + message, error);
  return new Error(message, {cause:error});
}

function target_state(vscode, snapshot, busy, canBuild) {
  const {t} = vscode.l10n;
  const {setup,target} = snapshot;
  if (busy) return t('Task running');
  if (setup.readiness?.build?.includes('configureFailed')) return t('Last configuration failed');
  if (setup.cacheStatus === 'conflict') return t('Build directory belongs to another target');
  if (canBuild === true) return t('Ready to build');
  if (!setup.board && !target.generated) return setup.projectBoard ?
    t('Choose a board or configure to read the project BOARD') : t('Choose the board for this application');
  if (setup.cacheStatus !== 'current' || !target.generated) return t('Configure this target first');
  return canBuild === false ? t('Check build settings') : t('Configuration detected');
}

function target_rows(target) {
  const commands = new Map();
  const rows = target.rows.map(item => {
    const row = {label:item.label, value:item.description || ''};
    const command = item.command;
    if (!rowCommands.has(command?.command)) return row;
    const id = JSON.stringify([target.snapshot.build.toString(), command.command, item.label, command.arguments?.[0]?.toString()]);
    commands.set(id, command);
    if (item.kind === 'file') row.kind = 'file';
    return {...row, id, action:'openRow'};
  });
  return {rows, commands};
}

/** Share a folder-scoped snapshot between the IDE sidebar and the status bar. */
function create_ide_context(vscode, context, provider, options) {
  const updates = new vscode.EventEmitter();
  const status = vscode.window.createStatusBarItem('zephyrView.buildTarget', vscode.StatusBarAlignment.Left, 20);
  const statusCommand = 'zephyrWorkbench.openBuildStatus';
  status.name = vscode.l10n.t('Zephyr View build target');
  status.command = statusCommand;
  const entered = new Set();
  let entry, statusFolder, disposed = false, renderVersion = 0, revision = 0;

  // Folder selection is already known to VS Code. No build or manifest I/O here.
  function navigation() {
    const folder = provider.folder()?.uri.toString() || '';
    const folders = (vscode.workspace.workspaceFolders || []).map(root => ({id:root.uri.toString(),label:root.name}));
    return {folder, folders, revision};
  }

  function available(folder) {
    return Boolean(folder && (provider.manual || entered.has(folder) || provider.detectedFolders.has(folder)));
  }

  function current_entry() {
    const folder = provider.folder();
    const id = folder?.uri.toString() || '';
    const visible = available(id);
    if (!entry || entry.id !== id || entry.visible !== visible) {
      const target = visible ? provider.ideTarget(folder).then(data => ({...data,...target_rows(data)})).catch(error => {
        console.error('Zephyr View build target', error);
        return undefined;
      }) : undefined;
      entry = {id, visible, target};
    }
    return entry;
  }

  function read() {
    const current = current_entry();
    // The status bar and sidebar request the same presentation in a burst.
    // Share the pending work, never a completed task or debugger state.
    current.pending ??= read_model(current);
    return current.pending;
  }

  async function read_model(current) {
    const data = await current.target;
    current.pending = undefined;
    if (current !== current_entry()) return read();
    const model = {...navigation(), app:'', board:'', buildDir:'', method:'', state:'',
      busy:false, rows:[], launches:[], available:current.visible};
    if (!data) {
      // Do not let a transient filesystem failure poison later refreshes.
      if (current.visible) entry = undefined;
      return {...model, failed:current.visible, state:current.visible ? vscode.l10n.t('Unable to read build target') : ''};
    }
    const {folder, build, setup} = data.snapshot;
    const busy = options.busy(build);
    const method = options.method(folder,data.westDefault);
    const evaluated = data.evaluatedMethod === method;
    const canBuild = evaluated ? setup.canBuild : undefined;
    const launch = provider.launch_profile(folder);
    return {...model, app:data.app, board:setup.board || '', buildDir:data.buildDir,
      method, canBuild, canConfigure:evaluated ? setup.canConfigure : undefined,
      clearScope:vscode.workspace.isTrusted ? configurationResetScope(data.snapshot) : undefined,
      state:target_state(vscode,data.snapshot,busy,canBuild), busy, rows:data.rows,
      launches:launch.choices, selectedLaunch:launch.selected,debugId:launch.debugId,starting:launch.starting};
  }

  async function open_row(id, folder) {
    const current = current_entry();
    if (typeof id !== 'string' || !folder || folder !== current.id) return;
    const data = await current.target;
    const command = data?.commands.get(id);
    if (!command || disposed || current !== current_entry()) return;
    return vscode.commands.executeCommand(command.command,...(command.arguments || []));
  }

  // Task start/end only changes the presentation. Files are read again after target invalidation.
  async function refresh() {
    const version = ++renderVersion;
    const folder = provider.folder()?.uri.toString();
    if (statusFolder !== folder) status.hide();
    updates.fire();
    try {
      const model = await read();
      if (disposed || version !== renderVersion) return;
      if (!model.available) return status.hide();
      const name = model.board || model.method || 'Zephyr View';
      status.text = (model.busy ? '$(sync~spin) ' : '$(circuit-board) ') + name.replaceAll('$(', '\\$(');
      status.tooltip = [model.app, model.board, model.method, model.state].filter(Boolean).join(' · ');
      status.accessibilityInformation = {label:status.name + ' · ' + status.tooltip};
      statusFolder = model.folder;
      status.show();
    } catch (error) {
      if (disposed || version !== renderVersion) return;
      status.hide();
      console.error('Zephyr View build target',error);
    }
  }

  function enter() {
    const id = provider.folder()?.uri.toString();
    if (id && !entered.has(id)) {
      entered.add(id);
      void refresh();
    }
  }

  const listener = provider.onDidChangeTreeData(() => { revision++; entry = undefined; void refresh(); });
  const launchListener=provider.launchChanged?.event(()=>void refresh());
  const command = vscode.commands.registerCommand(statusCommand,options.openBuild);
  void refresh();
  return {navigation, read, open_row, enter, refresh, onDidChange:updates.event, dispose() {
    disposed = true;
    listener.dispose();
    launchListener?.dispose();
    command.dispose();
    status.dispose();
    updates.dispose();
  }};
}

module.exports = {create_ide_context, target_read_error};
