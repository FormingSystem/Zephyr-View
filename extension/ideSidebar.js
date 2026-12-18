'use strict';

const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const {isDebugMotion}=require('./threadDebug');
const {target_read_error}=require('./ideContext');

const view_id = 'zephyrWorkbench.navigation';
const navigation_actions = new Set([
  'goBuild', 'goWorkspace', 'goConfiguration', 'goModules', 'studio', 'uml',
  'kconfig', 'devicetree', 'guide', 'searchManual', 'refresh'
]);
const run_actions = new Set(['configure', 'build', 'debug']);

function button(action, label, class_name = '') {
  const disabled = navigation_actions.has(action) || action === 'openFolder' || action === 'retry' ? '' : ' disabled';
  return `<button type="button" data-action="${action}" class="${class_name}"${disabled}>${label}</button>`;
}

function target_fields(t) {
  return `<div class="section-heading">
    <h2>${t('当前目标', 'Current target')}</h2>
  </div>
  <dl class="facts">
    <dt>${t('应用', 'Application')}</dt><dd id="ide-app">—</dd>
    <dt>${t('开发板 / CPU', 'Board / CPU')}</dt><dd><button type="button" id="ide-board" data-action="chooseBoard" class="link" data-choose="${t('选择开发板…', 'Choose board…')}" disabled>—</button></dd>
    <dt>${t('构建方式', 'Build method')}</dt><dd id="ide-method">—</dd>
  </dl>
  <div class="launch-field" id="ide-launch-field" hidden>
    <label for="ide-launch">${t('启动配置', 'Launch configuration')}</label><select id="ide-launch"></select>
  </div>
  <div class="actions" role="group" aria-label="${t('目标操作', 'Target actions')}">
    ${button('configure', t('配置', 'Configure'))}
    ${button('clearConfiguration', t('清除配置', 'Clear configuration'))}
    ${button('build', t('构建', 'Build'))}
    <button type="button" data-action="debug" data-auto="${t('自动调试','Auto debug')}" data-launch="${t('调试','Debug')}" disabled>${t('自动调试','Auto debug')}</button>
    <button type="button" data-action="stopDebug" hidden data-stop="${t('停止调试','Stop debugging')}" data-cancel="${t('取消启动','Cancel launch')}"></button>
  </div>
  <section id="ide-session" hidden aria-labelledby="ide-session-state">
    <p id="ide-session-state" class="state" role="status" data-running="${t('运行中','Running')}" data-stopped="${t('已暂停','Paused')}" data-stopping="${t('正在停止…','Stopping…')}"></p>
    <div class="actions" role="group" aria-label="${t('调试控制','Debug controls')}">
      ${button('pause',t('暂停','Pause'))}${button('continue',t('继续','Continue'))}
      ${button('next',t('逐过程','Step over'))}${button('stepIn',t('步入','Step into'))}${button('stepOut',t('跳出','Step out'))}
    </div>
  </section>
  <p id="ide-loading" class="state" role="status"><label>${t('正在读取构建目标…', 'Reading build target…')}<progress></progress></label></p>
  <p id="ide-state" class="state" role="status"></p>`;
}

function target_details(t) {
  return `<details id="ide-details">
    <summary>${t('目标详情', 'Target details')}</summary>
    <div class="section-heading">
      <h3>${t('构建目录', 'Build directory')}</h3>
      ${button('chooseBuild', t('选择…', 'Choose…'), 'link')}
    </div>
    <p id="ide-build-dir" class="path"></p>
    <dl id="ide-rows" class="extra-facts"></dl>
    ${button('refresh', t('刷新目标信息', 'Refresh target'), 'link')}
  </details>`;
}

function tools_section(t) {
  const tool=(action,icon,label)=>button(action,
    `<span aria-hidden="true" class="studio-tool-icon" data-icon="${icon}"></span><span>${label}</span>`, 'tool');
  return `<nav id="ide-tools" aria-label="${t('工程工具', 'Project tools')}">
    <section aria-labelledby="design-heading">
      <h2 id="design-heading">${t('设计与分析', 'Design and analysis')}</h2>
      ${tool('studio','graph',t('编程工作室','Programming Studio'))}
      ${tool('uml','type-hierarchy',t('UML 建模','UML modeling'))}
    </section>
    <section aria-labelledby="configuration-heading">
      <h2 id="configuration-heading">${t('配置与依赖', 'Configuration and dependencies')}</h2>
      ${tool('goConfiguration','target',t('工程配置','Project configuration'))}
      ${tool('kconfig','file-code','Kconfig')}
      ${tool('devicetree','type-hierarchy',t('设备树','Devicetree'))}
      ${tool('goModules','tools',t('模块','Modules'))}
    </section>
  </nav>`;
}

// One small document lets the webview paint without requesting more resources
// from a busy extension host. Cache only bundled files, never workspace state.
let assets;
function sidebar_assets() {
  if (assets) return assets;
  const read = file => readFileSync(path.join(__dirname, 'media', file), 'utf8');
  const icons = read('threadStudio/toolIcons.css').replace(
    '@import url("codicons/icons.css");', () => read('threadStudio/codicons/icons.css')
  );
  assets = {css: icons + '\n' + read('ideSidebar.css'), script: read('ideSidebar.js')};
  return assets;
}

function sidebar_html(vscode, navigation = {folder:'', folders:[]}) {
  const chinese = /^zh\b/i.test(vscode.env.language);
  const t = (zh, en) => chinese ? zh : en;
  const {css, script} = sidebar_assets();
  const nonce = randomBytes(20).toString('hex');
  return `<!doctype html><html lang="${t('zh-CN', 'en')}"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${t('工程面板', 'Project panel')}</title>
    <style nonce="${nonce}">${css}</style></head>
    <body><main data-unset="${t('未设置', 'Not set')}" data-navigation="${encodeURIComponent(JSON.stringify(navigation))}">
      <section id="ide-empty"${navigation.folder ? ' hidden' : ''}><h2>${t('尚未打开工作区', 'No workspace open')}</h2>
        <p>${t('打开应用或 Zephyr 工作区目录即可选择构建目标。', 'Open an application or a Zephyr workspace folder to choose a target.')}</p>
        ${button('openFolder', t('打开文件夹…', 'Open folder…'), 'primary')}
        ${button('guide', t('使用手册', 'User guide'), 'link')}
        ${button('searchManual', t('查 Zephyr 手册', 'Search Zephyr manual'), 'link')}
      </section>
      <div id="ide-project"${navigation.folder ? '' : ' hidden'}>
        ${button('goBuild', t('打开构建页', 'Open Build'), 'link')}
        <div class="section-heading"><label for="ide-folder">${t('工程', 'Project')}</label>
          ${button('goWorkspace', t('工作区', 'Workspace'), 'link')}</div>
        <select id="ide-folder"></select>
        <section id="ide-target" class="target" aria-busy="true">${target_fields(t)}</section>
        ${tools_section(t)}${target_details(t)}
        ${button('guide', t('使用手册', 'User guide'), 'link guide')}
        ${button('searchManual', t('查 Zephyr 手册', 'Search Zephyr manual'), 'link guide')}
      </div>
      <div id="ide-error" role="alert" hidden><span id="ide-error-text"></span>
        ${button('retry', t('重新读取', 'Retry'), 'link')}</div>
    </main><script nonce="${nonce}">${script}</script></body></html>`;
}

function permitted(message, snapshot) {
  if (!snapshot || message.folder !== snapshot.folder) return false;
  if (message.action === 'openFolder') return !snapshot.folder;
  if (message.action === 'selectFolder') return snapshot.folders.some(folder => folder.id === message.id);
  if (!snapshot.folder) return message.action === 'guide' || message.action === 'searchManual';
  if (navigation_actions.has(message.action)) return true;
  if (message.action === 'stopDebug') return Boolean(snapshot.debugId && snapshot.debugId===message.id);
  if (isDebugMotion(message.action)) {
    const session=snapshot.motion;
    return Boolean(session && !session.stopping && session.token===message.id &&
      session.phase===(message.action==='pause' ? 'running' : 'stopped'));
  }
  if (snapshot.pending || snapshot.failed) return false;
  if (message.action === 'clearConfiguration') {
    return !snapshot.busy && Boolean(snapshot.clearScope) && message.id === snapshot.clearScope;
  }
  if (message.action === 'selectLaunch') return snapshot.launches?.some(item => item.id === message.id);
  if (message.action === 'openRow') {
    return typeof message.id === 'string' && snapshot.rows?.some(row => row.action && row.id === message.id);
  }
  if (message.action === 'debug' && message.id && !snapshot.launches?.some(item => item.id === message.id)) return false;
  if (message.action === 'debug' && snapshot.debugId) return false;
  if (message.action === 'chooseBoard' || message.action === 'chooseBuild') return true;
  return run_actions.has(message.action) && !snapshot.busy;
}

/** Own the sidebar bridge for one resolved WebviewView. Only the host model grants an action a target. */
class SidebarSession {
  constructor(view, callbacks) {
    this.view = view;
    this.callbacks = callbacks;
    this.generation = 0;
    this.snapshot = this.navigation();
    this.listeners = [
      view.webview.onDidReceiveMessage(message => this.receive(message)),
      view.onDidChangeVisibility(() => this.visibility()),
      view.onDidDispose(() => this.dispose())
    ];
  }

  navigation() {
    const navigation = this.callbacks.navigation?.();
    return navigation && {...navigation, pending:Boolean(navigation.folder)};
  }

  async receive(message) {
    if (this.disposed || !message || typeof message.action !== 'string') return;
    try {
      if (message.action === 'ready') {
        // VS Code can recreate the document without replacing its WebviewView.
        // A successful delivery to the previous document does not cover this one.
        this.delivery = undefined;
        if (this.ready && this.view.visible && this.snapshot) {
          const nav = this.navigation();
          if (!nav || (nav.folder === this.snapshot.folder && nav.revision === this.snapshot.revision)) {
            return await this.publish(this.snapshot);
          }
        }
        this.ready = true;
        return await this.refresh();
      }
      if (message.action === 'retry') return await this.refresh();
      if (!this.ready || !this.view.visible || !permitted(message, this.snapshot)) return;
      await this.callbacks.dispatch(message.action, message.id || '', this.snapshot.folder);
    } catch (error) {
      await this.show_error(error);
    }
  }

  async visibility() {
    if (!this.view.visible) {
      this.present = false;
      this.delivery = undefined;
      this.generation++;
      return;
    }
    if (this.present || this.disposed) return;
    this.present = true;
    await Promise.all([this.refresh(), this.callbacks.onVisible?.()]).catch(error => this.show_error(this.callbacks.readError(error)));
  }

  async refresh() {
    if (this.disposed || !this.ready || !this.view.visible) return;
    const generation = ++this.generation;
    try {
      // Keep the last complete target on tab changes. A different project or
      // target revision must revoke its actions before the next read starts.
      const nav = this.navigation();
      if (nav && (this.snapshot.pending || this.snapshot.failed ||
          nav.folder !== this.snapshot.folder || nav.revision !== this.snapshot.revision)) {
        await this.publish(nav);
        if (generation !== this.generation) return;
      }
      const snapshot = await this.callbacks.read();
      if (generation === this.generation) await this.publish(snapshot);
    } catch (error) {
      if (generation === this.generation) await this.show_error(this.callbacks.readError(error));
    }
  }

  async publish(snapshot) {
    // Tab and debug events can refresh the same presentation repeatedly.
    // Match the full JSON payload (including action tokens) only after
    // delivery. A late acknowledgement belongs to its own attempt.
    const json = JSON.stringify(snapshot);
    if (this.delivery?.sent && this.delivery.json === json) return;
    const delivery = this.delivery = {json};
    this.snapshot = snapshot;
    const sent = await this.view.webview.postMessage({ type: 'state', snapshot });
    delivery.sent = sent === true;
  }

  async show_error(error) {
    if (!this.disposed && this.view.visible) {
      this.delivery = undefined;
      await this.view.webview.postMessage({ type: 'error', message: error.message || String(error) });
    }
  }

  dispose() {
    this.generation++;
    this.disposed = true;
    for (const listener of this.listeners.splice(0)) listener.dispose();
  }
}

// VS Code can render viewsWelcome even when the extension host cannot run.
// Hand over on the first visible request, not just when activation finishes:
// another startup extension can still occupy the host before the first click.
function startup_view(vscode) {
  const view = vscode.window.createTreeView('zephyrWorkbench.starting', {
    treeDataProvider: {getChildren: () => [], getTreeItem: item => item}
  });
  let requested = false;
  async function reveal() {
    if (!view.visible || requested) return;
    requested = true;
    try {
      await vscode.commands.executeCommand('setContext', 'zephyrWorkbench.sidebarReady', true);
    } catch (error) {
      requested = false;
      console.warn('[Zephyr View] Could not open the project console:', error);
    }
  }
  const visibility = view.onDidChangeVisibility(reveal);
  void reveal();
  return {dispose() { visibility.dispose(); view.dispose(); }};
}

/** Register the sidebar provider before the native startup view can hand over. */
function create_ide_sidebar(vscode, callbacks) {
  let session, entered = false;
  const provider = vscode.window.registerWebviewViewProvider(view_id, {
    resolveWebviewView(view) {
      session?.dispose();
      view.webview.options = { enableScripts: true, localResourceRoots: [] };
      session = new SidebarSession(view, {...callbacks, readError:error=>target_read_error(vscode,error), onVisible() {
        if (entered) return;
        entered = true;
        return callbacks.onVisible?.();
      }});
      view.webview.html = sidebar_html(vscode, session.snapshot);
      void session.visibility();
    }
  }, { webviewOptions: { retainContextWhenHidden: true } });
  const startup = startup_view(vscode);
  return {
    refresh: () => session?.refresh(),
    dispose() {
      startup.dispose();
      session?.dispose();
      provider.dispose();
    }
  };
}

module.exports = { create_ide_sidebar, sidebar_html };
