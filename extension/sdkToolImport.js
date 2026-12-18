'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const {taskEnvironment} = require('./buildSetup');
const {programs, useInstalled} = require('./environment');
const {t, select, exists} = require('./installationDialogs');
const {sdkHostTools} = require('./sdkHostTools');
const {sdkPlan} = require('./sdkInstall');

async function chooseSdk(context, s, current, name) {
  if (name !== undefined) {
    if (programs.includes(name) && s.sdkRoot && s.sdkTools?.[name]) return {sdkRoot: s.sdkRoot, steps: []};
    return;
  }
  const sources = [
    ['existing', t('选择已安装的 SDK 目录…', 'Choose an installed SDK folder…')],
    ['local', t('从本地完整发布包安装并导入…', 'Install and import from a local full release bundle…')]
  ];
  if (s.sdkRoot) sources.unshift(['current', t('当前 SDK', 'Current SDK') + ' · ' + s.sdkRoot]);
  const mode = await select(t('从 Zephyr SDK 导入主机工具', 'Import host tools from a Zephyr SDK'), sources);
  if (!mode || !current()) return;
  if (mode === 'current') return {sdkRoot: s.sdkRoot, steps: []};
  return sdkPlan(context, s, {mode, hostOnly: true});
}

async function installBundle(s, plan, current, env) {
  const title = t('安装完整 SDK 并选择主机工具', 'Install the full SDK and select host tools');
  const accept = t('安装', 'Install');
  const detail = [plan.detail, t(
    '安装目录将保留。仅导入稍后勾选的工具，不切换当前 SDK，也不注册 CMake 包。',
    'The installation folder will be kept. Only selected tools will be imported. The active SDK and CMake registry will stay unchanged.'
  )].join('\n');
  if (await vscode.window.showInformationMessage(title, {modal: true, detail}, accept) !== accept || !current()) return;
  if (await exists(plan.newLocation)) throw Error(t('安装目录已存在', 'The installation directory already exists') + ' · ' + plan.newLocation);
  for (const step of plan.steps) {
    if (!current()) return;
    await require('./componentInstall').runStep(s.folder, env, title, step);
  }
  return current();
}

async function chooseTools(s, tools, name, version) {
  if (name !== undefined) {
    if (tools[name] !== s.sdkTools[name]) throw Error(t(
      'SDK 中的工具已变更，请重新检测。', 'The SDK tool changed. Detect tools again.'));
    return [name];
  }
  const items = Object.entries(tools).map(([label, file]) => {
    const previous = s.saved?.[label] || s.tools[label];
    const replacing = previous && previous !== file;
    return {label, detail: file, picked: !replacing,
      description: replacing ? t('替换', 'Replace') + ' · ' + previous : undefined};
  });
  if (!items.length) {
    void vscode.window.showWarningMessage(t('此 SDK 中未发现可导入的主机工具。', 'No supported host tools were found in this SDK.'));
    return;
  }
  const selected = await vscode.window.showQuickPick(items, {
    title: 'Zephyr SDK ' + version + ' · ' + t('验证并用于当前工作区', 'Verify and use in this workspace'),
    placeHolder: t('仅运行并导入勾选的工具，保留其余配置', 'Run and import only checked tools. Keep other settings.'),
    canPickMany: true, matchOnDetail: true
  });
  return selected?.map(item => item.label);
}

async function verifySelection(s, env, active, sdkRoot, names, tools) {
  return vscode.window.withProgress({
    location: vscode.ProgressLocation.Window, title: t('验证 SDK 主机工具', 'Verify SDK host tools')
  }, async progress => {
    // The picker may have stayed open while an SDK was removed or replaced.
    const available = await sdkHostTools(sdkRoot, names);
    const patch = {};
    const details = [];
    for (const key of names) {
      if (!active()) return;
      const file = tools[key];
      if (!file || file !== available[key]) throw Error(t(
        'SDK 中的工具已变更，请重新检测。', 'The SDK tool changed. Detect tools again.'));
      progress.report({message: key});
      const verified = await require('./componentInstall').verifyHost({name: key, file}, env, s.pythonMinimum);
      if (!verified || verified.file !== file) throw Error(t(
        '工具验证失败，工作区配置未更改。', 'Tool verification failed. Workspace settings are unchanged.') + ' · ' + file);
      patch[key] = file;
      details.push(verified.version);
    }
    return {patch, details};
  });
}

async function importSdkTools(context, s, current, name) {
  const active = () => s.folder && vscode.workspace.isTrusted && current();
  if (!active()) return;
  try {
    const plan = await chooseSdk(context, s, active, name);
    if (!plan || !active()) return;
    const env = taskEnvironment(context, s);
    if (plan.steps.length && !await installBundle(s, plan, active, env)) return;
    const {sdkRoot} = plan;
    const tools = await sdkHostTools(sdkRoot, programs);
    const readVersion = async () => (await fs.readFile(path.join(sdkRoot, 'sdk_version'), 'utf8').catch(() => '')).trim();
    const version = await readVersion();
    const changed = t('SDK 版本已变更，请重新选择。', 'The SDK version changed. Select it again.');
    if (!version || (plan.sdkVersion && plan.sdkVersion !== version)) throw Error(changed);
    if (!active()) return;
    const names = await chooseTools(s, tools, name, version);
    if (!names?.length || !active()) return;
    if (version !== await readVersion()) throw Error(changed);
    const result = await verifySelection(s, env, active, sdkRoot, names, tools);
    if (!result || !active()) return;
    if (version !== await readVersion()) throw Error(changed);
    if (!active()) return;
    await useInstalled(context, s.folder, result.patch);
    if (active()) void vscode.window.showInformationMessage(t('已导入主机工具', 'Imported host tools') + ' · ' + result.details.join(', '));
    return true;
  } catch (error) {
    if (active()) void vscode.window.showErrorMessage(error.message);
  }
}

module.exports = {importSdkTools};
