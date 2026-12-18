'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const Module = require('node:module');
const path = require('node:path');
const {test} = require('node:test');

const repository = 'FormingSystem/Zephyr-View';
const api = 'https://api.github.com/repos/' + repository;
const base = 'https://github.com/' + repository + '/releases';
const sha = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const published = '2026-10-01T12:00:00Z';
const platform = {win32:'Windows', linux:'Linux', darwin:'macOS'}[process.platform];
const disposable = {dispose() {}};

function release(version = '0.5.10') {
  const tag = 'v' + version;
  return {
    id: 30, tag_name: tag, draft: false, prerelease: true, target_commitish: sha,
    url: api + '/releases/30', html_url: base + '/tag/' + tag, published_at: published,
    assets: ['Windows', 'Linux', 'macOS'].map((os, i) => {
      const name = 'Zephyr-View-' + os + '-' + version + '.vsix';
      return {id: i + 1, url: api + '/releases/assets/' + (i + 1), name, state: 'uploaded',
        browser_download_url: base + '/download/' + tag + '/' + name,
        updated_at: published, digest: 'sha256:' + digest, size: 4};
    })
  };
}

async function fixture(t, choices = []) {
  const cache = path.resolve(__dirname, '../.cache');
  await fs.mkdir(cache, {recursive: true});
  const root = await fs.mkdtemp(path.join(cache, 'release-check-'));
  const state = new Map();
  const context = {
    subscriptions: [], extensionMode: 1, extension: {packageJSON: {version: '0.5.9'}},
    globalStorageUri: {scheme: 'file', fsPath: root},
    globalState: {get: (name, fallback) => state.get(name) ?? fallback, update: (name, value) => state.set(name, value)}
  };
  const host = {
    root, context, pages: [[release()]], enabled: false, choices, language: 'en',
    info: [], warnings: [], errors: [], requests: [], actions: [], downloads: [], links: [], progress: [],
    ref: {ref: 'refs/tags/v0.5.10', object: {type: 'commit', sha}},
    run: {event: 'release', head_repository: {full_name: repository}, path: '.github/workflows/native-platforms.yml',
      head_branch: 'v0.5.10', head_sha: sha, created_at: published, status: 'completed', conclusion: 'success'},
    dispose() { for (const item of context.subscriptions) item.dispose(); }
  };
  const vscode = {
    env: {openExternal: url => host.links.push(url)},
    Uri: {file: fsPath => ({scheme: 'file', fsPath}), parse: url => url},
    ExtensionMode: {Production: 1}, ProgressLocation: {Notification: 15},
    workspace: {
      getConfiguration: section => ({get: (name, fallback) =>
        section === 'zephyrWorkbench' && name === 'checkGitHubUpdates' ? host.enabled : fallback}),
      onDidChangeConfiguration(fn) { host.changed = () => fn({affectsConfiguration: () => true}); return disposable; }
    },
    window: {
      withProgress(options, fn) {
        return fn({report: value => host.progress.push(value)}, {
          onCancellationRequested(cancel) { host.cancel = cancel; return disposable; }
        });
      },
      showInformationMessage(text, ...actions) { host.info.push([text, ...actions]); return host.choices.shift(); },
      showWarningMessage: text => host.warnings.push(text),
      showErrorMessage: text => host.errors.push(text)
    },
    commands: {
      registerCommand(id, run) {
        assert.equal(id, 'zephyrWorkbench.checkForUpdates');
        host.check = run;
        return disposable;
      },
      async executeCommand(id, uri) {
        if (uri) await fs.access(uri.fsPath);
        host.actions.push([id, uri]);
        if (host.failInstall) throw Error('installation failed');
      }
    }
  };
  const download = async (entry, file, options) => {
    host.downloads.push({entry, file});
    await fs.writeFile(file, host.bytes || Buffer.from('PK\x03\x04'), {flag: 'wx'});
    options.onProgress(2, 4);
    options.onProgress(4, 4);
    if (host.cancelDownload) host.cancel();
    if (host.badHash) throw Error('SHA-256 mismatch');
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    host.requests.push({url, options});
    const endpoint = url.slice(api.length);
    let data;
    if (endpoint.startsWith('/releases?')) data = host.pages[Number(new URL(url).searchParams.get('page')) - 1];
    if (endpoint === '/git/ref/tags/v0.5.10') data = host.ref;
    if (endpoint === '/actions/workflows/native-platforms.yml/runs?event=release&branch=v0.5.10&head_sha=' + sha + '&per_page=1') {
      data = {workflow_runs: [host.run]};
    }
    return {ok: !!data && !host.offline, status: 403, json: async () => data};
  });
  const load = Module._load;
  t.mock.method(Module, '_load', function(name, ...args) {
    if (name === 'vscode') return vscode;
    if (name === './installationDialogs') return {t: (zh, en) => host.language === 'zh' ? zh : en};
    if (name === './downloadFile') return {downloadFile: download};
    return load.call(this, name, ...args);
  });
  const moduleId = require.resolve('../extension/releaseUpdate');
  t.after(async () => {
    host.dispose();
    delete require.cache[moduleId];
    await fs.rm(root, {recursive: true, force: true});
  });
  require(moduleId).registerReleaseUpdates(context);
  return host;
}

test('manual check includes previews, compares versions numerically and installs only the host VSIX after consent', async t => {
  const host = await fixture(t, ['Download and Install']);
  host.pages = [Array(100).fill(release('0.5.8')), [release(), {...release('1.0.0'), draft: true}, release('0.5.9')]];
  assert.equal(host.requests.length, 0);
  await host.check();
  assert.deepEqual(host.errors, []);
  assert.equal(host.requests.length, 4);
  for (const {url, options} of host.requests) {
    assert.ok(url.startsWith(api + '/'));
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(Object.keys(options.headers), ['Accept', 'User-Agent']);
  }
  assert.match(host.info[0][0], /0\.5\.9 → v0\.5\.10 · Preview/);
  const name = 'Zephyr-View-' + platform + '-0.5.10.vsix';
  const [{entry, file}] = host.downloads;
  assert.deepEqual(entry, {url: release().assets.find(item=>item.name===name).url, sha256: digest});
  assert.equal(path.basename(file), name);
  assert.equal(path.dirname(path.dirname(file)), host.root);
  assert.deepEqual(host.progress.map(item => item.increment), [50, 50]);
  assert.deepEqual(host.actions, [['workbench.extensions.installExtension', {scheme: 'file', fsPath: file}]]);
  assert.deepEqual(await fs.readdir(host.root), []);
  host.choices.push('Reload Window');
  await host.check();
  assert.equal(host.actions[1][0], 'workbench.action.reloadWindow');
  assert.equal(host.downloads.length, 1);
});

test('release notes, dismissals, older or untrusted releases cannot initiate a download', async t => {
  const host = await fixture(t, ['发行说明']);
  host.language = 'zh';
  await host.check();
  assert.deepEqual(host.links, [base + '/tag/v0.5.10']);
  assert.match(host.info[0][0], /预发布版/);
  await host.check();
  host.pages = [[release('0.5.9'), release('0.5.8'), release('0.5.010'), {...release(), url: 'https://example.invalid'}]];
  await host.check();
  assert.match(host.info.at(-1)[0], /已是最新版本/);
  assert.deepEqual(host.downloads, []);
});

test('all platform files must match their release and precede publication', async t => {
  const host = await fixture(t);
  for (const change of [
    list => list.pop(), list => list.push(list[0]),
    list => list[0].name = 'other.vsix',
    list => list[0].state = 'new',
    list => list[0].browser_download_url += '?other',
    list => list[0].url = 'https://example.invalid/',
    list => list[0].digest = 'sha256:1234',
    list => list[0].updated_at = '2026-10-01T12:00:02Z'
  ]) {
    const next = release();
    change(next.assets);
    host.pages = [[next]];
    await host.check();
  }
  assert.equal(host.warnings.length, 8);
  assert.equal(host.requests.length, 8);
  assert.deepEqual(host.info, []);
});

test('tag, commit, repository, workflow and completed release run must all agree', async t => {
  const host = await fixture(t);
  const run = host.run;
  for (const mismatch of [{event:'push'}, {head_repository:{full_name:'other'}}, {head_branch:'v0.5.8'},
    {head_sha:'f'.repeat(40)}, {path:'another.yml'}, {status:'in_progress'}, {conclusion:'failure'},
    {created_at:'2026-09-30T12:00:02Z'}]) {
    host.run = {...run, ...mismatch};
    await host.check();
  }
  host.run = run;
  host.ref.object.sha = 'c'.repeat(40);
  await host.check();
  assert.equal(host.warnings.length, 9);
  assert.deepEqual(host.info, []);
  assert.deepEqual(host.downloads, []);
});

test('a retired preview or an intervening extension upgrade cannot overwrite the installed version', async t => {
  const host = await fixture(t);
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  host.choices.push({then(resolve) {
    clock += 70000;
    host.pages = [[]];
    resolve('Download and Install');
  }});
  await host.check();
  assert.equal(host.downloads.length, 0);
  host.pages = [[release()]];
  host.choices.push({then(resolve) {
    host.context.extension.packageJSON.version = '0.5.11';
    resolve('Download and Install');
  }});
  await host.check();
  assert.equal(host.actions.length, 0);
  assert.equal(host.errors.length, 2);
  assert.deepEqual(await fs.readdir(host.root), []);
});

test('failed checks and failed, corrupt or canceled downloads never trigger an install or leave temporary files', async t => {
  const host = await fixture(t, Array(5).fill('Download and Install'));
  host.offline = true;
  await host.check();
  host.offline = false;
  for (const error of [{badHash:true}, {cancelDownload:true}, {bytes:'HTML'}, {bytes:'PK\x03\x04extra'}]) {
    Object.assign(host, error);
    await host.check();
    for (const key of Object.keys(error)) delete host[key];
  }
  assert.deepEqual(host.actions, []);
  assert.equal(host.errors.length, 4);
  host.failInstall = true;
  await host.check();
  assert.equal(host.errors.length, 5);
  assert.deepEqual(await fs.readdir(host.root), []);
});

test('background checks are optional, delayed, throttled and require explicit confirmation', async t => {
  const timeout = globalThis.setTimeout;
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
    if (delay === 60000 || delay === 86400000) return timers.push({delay, fn});
    return timeout(fn, delay, ...args);
  });
  const host = await fixture(t);
  assert.equal(timers.length, 0);
  host.enabled = true;
  host.context.extensionMode = 3;
  host.changed();
  assert.equal(timers.length, 0);
  host.context.extensionMode = 1;
  host.changed();
  assert.equal(timers[0].delay, 60000);
  assert.equal(host.requests.length, 0);
  timers[0].fn();
  await new Promise(setImmediate);
  assert.equal(host.info.length, 1);
  assert.equal(timers[1].delay, 86400000);
  timers[1].fn();
  await new Promise(setImmediate);
  assert.equal(host.requests.length, 3);
  assert.equal(host.downloads.length, 0);
  host.dispose();
  await host.check();
  assert.equal(host.requests.length, 3);
});
