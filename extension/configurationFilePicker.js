'use strict';

const {window, Uri, l10n} = require('vscode');
const {selectFiles} = require('./configurationFiles');

const extensions = {dts: 'dts', kconfig: 'conf', overlay: 'overlay'};

/** The webview can reorder known inputs. Only a native file dialog can introduce an external file. */
function allowed_selection(group, kind, files) {
  if (!Array.isArray(files) || !files.length || (kind === 'dts' && files.length !== 1)) return false;
  const allowed = new Set([...group.files,...group.candidates]);
  for (const missing of group.missing) allowed.delete(missing);
  for (const file of files) {
    if (!allowed.delete(file)) return false;
  }
  return true;
}

async function browse_files(group, kind, app) {
  const uris = await window.showOpenDialog({
    title: l10n.t('Select build inputs · {0}', group.variable),
    defaultUri: Uri.file(app), filters: {[group.variable]: [extensions[kind]], [l10n.t('All files')]: ['*']},
    canSelectFiles: true, canSelectFolders: false, canSelectMany: kind !== 'dts'
  });
  return uris?.map(uri => uri.fsPath);
}

async function choose_configuration_files(context, snapshot, request, still_current) {
  const {kind, action} = request || {};
  if (!Object.hasOwn(extensions, kind) || !still_current()) return false;
  const group = snapshot.configurationFiles?.[kind];
  if (!group) return false;
  const app = snapshot.setup.app;
  let selection;
  if (action === 'reset') selection = null;
  else if (action === 'apply' && allowed_selection(group,kind,request.files)) selection = request.files;
  else if (action === 'browse') selection = await browse_files(group, kind, app);
  if ((selection !== null && !selection?.length) || !still_current()) return false;
  return selectFiles(context, snapshot, kind, selection, still_current);
}

/** Only a missing file explicitly selected in this picker can prevent configuration. */
function apply_file_readiness(setup, groups) {
  if (setup.readiness.configure.includes('application')) return;
  const issues = Object.entries(groups).filter(([,group]) => group.source === 'manual' && group.missing.length);
  if (!issues.length) return;
  const actions = issues.map(([kind]) => 'files-' + kind);
  setup.readiness.configure.unshift(...actions);
  setup.readiness.build.unshift(...actions);
  setup.canConfigure = setup.canBuild = false;
}

module.exports = {choose_configuration_files, apply_file_readiness};
