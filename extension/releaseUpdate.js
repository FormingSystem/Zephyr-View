'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const {t} = require('./installationDialogs');

const repository = 'FormingSystem/Zephyr-View';
const api = 'https://api.github.com/repos/' + repository;
const releases = 'https://github.com/' + repository + '/releases';
const platforms = {win32: 'Windows', linux: 'Linux', darwin: 'macOS'};
const workflow = 'native-platforms.yml';
const interval = 24 * 60 * 60 * 1000;
const lastCheck = 'zephyrWorkbench.lastGitHubUpdateCheck';

function version(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value)) return;
  const parts = value.split('.').map(Number);
  if (parts.every(Number.isSafeInteger)) return parts;
}

function newer(left, right) {
  return (left[0] - right[0] || left[1] - right[1] || left[2] - right[2]) > 0;
}

async function github(endpoint, signal) {
  signal.throwIfAborted();
  const request = new AbortController();
  const abort = () => request.abort();
  const timeout = setTimeout(abort, 20000);
  signal.addEventListener('abort', abort, {once: true});
  try {
    const response = await fetch(api + endpoint, {
      signal: request.signal, redirect: 'error', credentials: 'omit',
      headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'Zephyr-View'}
    });
    if (!response.ok) throw Error('GitHub HTTP ' + response.status);
    return await response.json();
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

async function latestRelease(current, signal) {
  let highest = version(current);
  if (!highest) throw Error('Invalid installed version');
  let selected;
  // The GitHub "latest" endpoint excludes previews. Preview tags here also
  // use a numeric package version, with prerelease set on the release itself.
  for (let page = 1; ; page++) {
    const entries = await github('/releases?per_page=100&page=' + page, signal);
    if (!Array.isArray(entries)) throw Error('Invalid release listing');
    for (const release of entries) {
      const tag = release.tag_name;
      if (release.draft !== false || !tag?.startsWith('v') || !Number.isSafeInteger(release.id) ||
          release.url !== api + '/releases/' + release.id || release.html_url !== releases + '/tag/' + tag ||
          !Number.isFinite(Date.parse(release.published_at))) continue;
      const candidate = version(tag.slice(1));
      if (candidate && newer(candidate, highest)) {
        highest = candidate;
        selected = release;
      }
    }
    if (entries.length < 100) return selected;
  }
}

function platformAsset(release, platform) {
  const tag = release.tag_name;
  const files = new Map();
  for (const os of Object.values(platforms)) {
    const filename = 'Zephyr-View-' + os + '-' + tag.slice(1) + '.vsix';
    const matches = release.assets.filter(entry => entry.name === filename);
    const asset = matches[0];
    if (matches.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) ||
        asset.url !== api + '/releases/assets/' + asset.id ||
        asset.browser_download_url !== releases + '/download/' + tag + '/' + filename ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size) || asset.size < 4 ||
        !(Date.parse(asset.updated_at) <= Date.parse(release.published_at))) return;
    files.set(os, asset);
  }
  return files.get(platforms[platform]);
}

async function verified(release, signal) {
  const tag = release.tag_name;
  const ref = await github('/git/ref/tags/' + tag, signal);
  const sha = ref.object?.sha;
  if (ref.ref !== 'refs/tags/' + tag || ref.object?.type !== 'commit' || !/^[a-f0-9]{40}$/.test(sha)) return false;
  if (/^[a-f0-9]{40}$/.test(release.target_commitish) && release.target_commitish !== sha) return false;
  const result = await github('/actions/workflows/' + workflow + '/runs?event=release&branch=' + tag +
    '&head_sha=' + sha + '&per_page=1', signal);
  const run = result.workflow_runs[0];
  // Only the release event downloads and installs the published files. The
  // tag push builds new archives from source and cannot validate these assets.
  return run?.event === 'release' && run.head_repository?.full_name === repository &&
    run.path === '.github/workflows/' + workflow && run.head_branch === tag && run.head_sha === sha &&
    Date.parse(run.created_at) >= Date.parse(release.published_at) &&
    run.status === 'completed' && run.conclusion === 'success';
}

async function progress(title, controller, operation) {
  return vscode.window.withProgress({title, location: vscode.ProgressLocation.Notification, cancellable: true},
    async (reporter, token) => {
      const cancel = token.onCancellationRequested(() => controller.abort());
      try {
        return await operation(reporter);
      } finally {
        cancel.dispose();
      }
    });
}

async function install(context, release, asset, controller) {
  const root = context.globalStorageUri;
  if (root.scheme !== 'file') throw Error('Local storage required');
  await fs.mkdir(root.fsPath, {recursive: true});
  const temporary = await fs.mkdtemp(path.join(root.fsPath, 'update-'));
  try {
    const file = path.join(temporary, asset.name);
    const {signal} = controller;
    await progress(t('下载并校验', 'Download and verify') + ' ' + asset.name, controller, async reporter => {
      let last = 0;
      await require('./downloadFile').downloadFile({
        url: asset.browser_download_url, sha256: asset.digest.slice('sha256:'.length)
      }, file, {signal, onProgress(received) {
        const percent = Math.min(100, Math.floor(received / asset.size * 100));
        if (percent > last) reporter.report({increment: percent - last, message: percent + '%'});
        last = percent;
      }});
      const archive = await fs.open(file, 'r');
      try {
        const signature = Buffer.alloc(4);
        await archive.read(signature);
        if (signature.readUInt32LE() !== 0x04034b50 || (await archive.stat()).size !== asset.size) {
          throw Error('Invalid VSIX');
        }
      } finally {
        await archive.close();
      }
    });
    signal.throwIfAborted();
    const extension = vscode.extensions?.getExtension(context.extension.id) ?? context.extension;
    if (!newer(version(release.tag_name.slice(1)), version(extension.packageJSON.version))) {
      throw Error('The installed version changed during download');
    }
    await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(file));
  } finally {
    await fs.rm(temporary, {recursive: true, force: true, maxRetries: 3});
  }
}

function registerReleaseUpdates(context) {
  const {window, workspace, commands} = vscode;
  const enabled = () => context.extensionMode !== undefined && context.extensionMode === vscode.ExtensionMode.Production &&
    workspace.getConfiguration('zephyrWorkbench').get('checkGitHubUpdates', false) === true;
  let active, timer, installed, disposed = false;

  async function reload() {
    const action = t('重新加载窗口', 'Reload Window');
    if (await window.showInformationMessage(t('已安装 Zephyr View ', 'Installed Zephyr View ') + installed, action) === action &&
        !disposed) await commands.executeCommand('workbench.action.reloadWindow');
  }

  async function check(background) {
    if (active || disposed) return;
    if (installed) return background ? undefined : reload();
    const current = context.extension.packageJSON.version;
    const controller = active = new AbortController();
    const {signal} = controller;
    let requested = false;
    try {
      if (background) {
        if (!enabled() || Date.now() - context.globalState.get(lastCheck, 0) < interval) return;
        await context.globalState.update(lastCheck, Date.now());
      }
      const lookup = async () => {
        const release = await latestRelease(current, signal);
        if (!release) return;
        const asset = platformAsset(release, process.platform);
        if (!asset || !await verified(release, signal)) return {release};
        return {release, asset};
      };
      const result = background ? await lookup() :
        await progress(t('检查 Zephyr View 更新', 'Check for Zephyr View updates'), controller, lookup);
      if (signal.aborted || (background && !enabled())) return;
      if (!result) {
        if (!background) void window.showInformationMessage(t('Zephyr View 已是最新版本', 'Zephyr View is up to date') + ' · ' + current);
        return;
      }
      const {release, asset} = result;
      if (!asset) {
        if (!background) void window.showWarningMessage(release.tag_name + ' · ' +
          t('尚无通过验证的本平台安装包。', 'No verified package is available for this platform yet.'));
        return;
      }
      const update = t('下载并安装', 'Download and Install');
      const notes = t('发行说明', 'Release Notes');
      const label = release.prerelease ? t('预发布版', 'Preview') : t('正式版', 'Stable');
      const offered = Date.now();
      const choice = await window.showInformationMessage(
        'Zephyr View · ' + current + ' → ' + release.tag_name + ' · ' + label + ' · ' + platforms[process.platform],
        update, notes);
      if (signal.aborted) return;
      if (choice === notes) return vscode.env.openExternal(vscode.Uri.parse(release.html_url));
      if (choice !== update) return;
      requested = true;
      // A notification can stay open for hours while a preview is retired or replaced.
      if (Date.now() - offered >= 60000) {
        const fresh = await progress(t('重新核验发行版本', 'Recheck the release'), controller, lookup);
        if (fresh?.release.id !== release.id || fresh?.asset?.id !== asset.id || fresh.asset.digest !== asset.digest) {
          throw Error('Release changed');
        }
      }
      await install(context, release, asset, controller);
      installed = release.tag_name;
      if (!signal.aborted) await reload();
    } catch (error) {
      if (signal.aborted || error.name === 'Canceled' || (background && !requested)) return;
      const message = requested ?
        t('Zephyr View 更新失败，请重试或从 GitHub 发行页安装。', 'Zephyr View update failed. Retry or install from GitHub Releases.') :
        t('无法检查更新，请检查网络或稍后重试。', 'Could not check for updates. Check your connection or try again later.');
      void window.showErrorMessage(message);
    } finally {
      active = undefined;
    }
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (disposed || installed || !enabled()) return;
    timer = setTimeout(() => { void check(true); schedule(interval); }, delay);
  }
  context.subscriptions.push(
    commands.registerCommand('zephyrWorkbench.checkForUpdates', () => check(false)),
    workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('zephyrWorkbench.checkGitHubUpdates')) schedule(60000);
    }),
    {dispose() { disposed = true; clearTimeout(timer); active?.abort(); }}
  );
  schedule(60000);
}

module.exports = {registerReleaseUpdates};
