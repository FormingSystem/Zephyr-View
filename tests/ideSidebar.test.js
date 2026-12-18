'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create_ide_sidebar } = require('../extension/ideSidebar');

function event() {
  const listeners = new Set();
  return {
    subscribe(callback) {
      listeners.add(callback);
      return { dispose: () => listeners.delete(callback) };
    },
    fire(value) { return Promise.all([...listeners].map(callback => callback(value))); }
  };
}

function create_host(read, dispatch, onVisible, navigation, initiallyVisible = false) {
  const messages = [];
  const contexts = [], startupVisibility = event();
  const startup = {
    visible: initiallyVisible, onDidChangeVisibility: startupVisibility.subscribe,
    dispose() { this.disposed = true; },
    show(visible) {
      this.visible = visible;
      return startupVisibility.fire({visible});
    }
  };
  const receive = event(), visibility = event(), disposal = event();
  const view = {
    visible: true, onDidChangeVisibility: visibility.subscribe, onDidDispose: disposal.subscribe,
    webview: {
      options: {},
      onDidReceiveMessage: receive.subscribe, postMessage: async data => { messages.push(data); return true; }
    }
  };
  let registered;
  const messagesZh = require('../extension/l10n/bundle.l10n.zh-cn.json');
  const vscode = {
    env: { language: 'zh-cn' },
    l10n: { t: key => messagesZh[key] ?? key },
    commands: {executeCommand: async (...args) => contexts.push(args)},
    window: {
      registerWebviewViewProvider(id, provider) {
        assert.equal(id, 'zephyrWorkbench.navigation');
        registered = provider;
        return { dispose() { registered = undefined; } };
      },
      createTreeView(id, options) {
        assert.ok(registered, 'the project console must already be registered');
        assert.equal(id, 'zephyrWorkbench.starting');
        assert.deepEqual(options.treeDataProvider.getChildren(), []);
        return startup;
      }
    }
  };
  const panel = create_ide_sidebar(vscode, { read, dispatch, onVisible, navigation });
  registered.resolveWebviewView(view);
  return { messages, panel, send: receive.fire, view, visibility, disposal, contexts, startup };
}

function project(folder = 'file:///first') {
  return {
    folder, folders: ['first', 'second'].map(label => ({ id: 'file:///' + label, label })),
    rows: [{ label: 'CMake', value: 'CMakeCache.txt', action: 'file', id: 'cache' }]
  };
}

test('a native welcome covers the first click until the host can display the console', async () => {
  const {views, viewsWelcome, commands, menus} = require('../extension/package.json').contributes;
  const panels = views['zephyr-workbench'];
  const ready = 'zephyrWorkbench.sidebarReady';
  const welcome = viewsWelcome.find(entry => entry.view === 'zephyrWorkbench.starting');
  for (const state of [false, true]) {
    const visible = panels.filter(panel => panel.when === (state ? ready : '!' + ready));
    assert.deepEqual(visible.map(panel => panel.id), [state ? 'zephyrWorkbench.navigation' : welcome.view]);
  }
  const key = welcome.contents.slice(1,-1);
  const open = 'zephyrWorkbench.showWorkspace';
  assert.ok(commands.some(item => item.command === open));
  assert.ok(menus['view/title'].some(item => item.command === open && item.when === 'view == zephyrWorkbench.navigation'));
  for (const file of ['package.nls.json', 'package.nls.zh-cn.json']) {
    const labels = require('../extension/' + file);
    const message = labels[key];
    assert.deepEqual(message.split('\n').filter(line => line.startsWith('[')),
      ['[' + labels.showWorkspace + '](command:' + open + ')'], 'Only Workspace is a primary button');
    assert.match(message, /\(command:workbench\.action\.showRuntimeExtensions\)/);
    assert.equal(/[\u4e00-\u9fff]/.test(message), file.includes('zh-cn'));
  }
  for (const restored of [false, true]) {
    const {startup, contexts, panel} = create_host(() => assert.fail('unexpected read'), null, null, null, restored);
    assert.equal(contexts.length, Number(restored));
    await startup.show(true);
    await startup.show(false);
    await startup.show(true);
    assert.deepEqual(contexts, [['setContext', ready, true]]);
    panel.dispose();
    assert.ok(startup.disposed);
  }
});

test('sidebar startup needs no resource requests and keeps workspace labels out of executable markup', t => {
  const label = 'Watch "</script><img src=x onerror=alert(1)> & 100%';
  const folder = 'file:///watch';
  const navigation = {folder, folders: [{id: folder, label}]};
  const host = create_host(() => assert.fail('unexpected target read'), () => {}, undefined, () => navigation);
  t.after(() => host.panel.dispose());
  const {html, options} = host.view.webview;
  assert.deepEqual(options.localResourceRoots, []);
  assert.doesNotMatch(html, /<link\b|<script\b[^>]*\bsrc\s*=|@import\b|unsafe-inline/i);
  const nonce = html.match(/<script nonce="([^"]+)"/)[1];
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/i)[1];
  for (const type of ['style', 'script']) {
    assert.ok(html.includes(`<${type} nonce="${nonce}"`));
    assert.ok(policy.includes(`${type}-src 'nonce-${nonce}'`));
  }
  assert.ok(!html.includes('<img src=x'));
  const encoded = html.match(/data-navigation="([^"]+)"/)[1];
  assert.deepEqual(JSON.parse(decodeURIComponent(encoded)).folders, navigation.folders);
});

test('the first paint grants project navigation before inspection, but no target operations', async t => {
  const actions = [];
  const {folder, folders} = project();
  const navigation = {folder, folders, revision:1, debugId:'active', motion:{phase:'running',token:'pause-1'}};
  let complete;
  const host = create_host(() => new Promise(resolve => { complete = resolve; }),
    (...args) => actions.push(args), undefined, () => navigation);
  t.after(() => host.panel.dispose());
  const initial = JSON.parse(decodeURIComponent(host.view.webview.html.match(/data-navigation="([^"]+)"/)[1]));
  assert.deepEqual(initial, {...navigation, pending:true});
  const loading = host.send({action:'ready'});
  const click = (action, id = '') => host.send({action, id, folder});
  const links = ['guide','searchManual','goBuild','goWorkspace','goConfiguration','goModules','kconfig','devicetree','studio','uml'];
  for (const link of links) await click(link);
  for (const action of ['configure','build','clearConfiguration','debug','selectLaunch','chooseBoard','chooseBuild','openRow','other'])
    await click(action,'unknown');
  await click('build');
  await click('debug');
  await click('pause','old');
  await click('pause','pause-1');
  await click('stopDebug','active');
  await click('selectFolder',folders[1].id);
  await host.send({action:'goBuild', folder:folders[1].id});
  assert.deepEqual(actions.map(([action]) => action), [...links,'pause','stopDebug','selectFolder']);
  assert.ok(actions.every(([, , id]) => id === folder));
  complete({...project(),revision:1});
  await loading;
  await click('build');
  assert.equal(actions.at(-1)[0],'build');
});

test('a new project or target revision revokes stale actions while navigation survives failure and retry', async t => {
  const calls = [], reads = [];
  let nav = {folder:project().folder,folders:project().folders,revision:1};
  const host = create_host(() => new Promise(resolve => reads.push(resolve)),
    action => calls.push(action), undefined, () => nav);
  t.after(() => host.panel.dispose());
  async function start() {
    const load = host.panel.refresh();
    await new Promise(resolve => setImmediate(resolve));
    return {load, finish:reads.shift()};
  }
  const first = host.send({action:'ready'});
  await new Promise(resolve => setImmediate(resolve));
  reads.shift()({...project(), revision:1, clearScope:'alpha'});
  await first;
  const count = host.messages.length;
  const tab = await start();
  assert.equal(host.messages.length, count, 'a tab change does not blank a complete target');
  nav = {...nav,revision:2};
  const sameRoot = await start();
  assert.equal(host.messages.at(-1).snapshot.pending,true);
  await host.send({action:'clearConfiguration',id:'alpha',folder:nav.folder});
  await host.send({action:'build',folder:nav.folder});
  await host.send({action:'guide',folder:nav.folder});
  nav = {...nav,folder:nav.folders[1].id};
  const second = await start();
  assert.equal(host.messages.at(-1).snapshot.folder,nav.folder);
  await host.send({action:'goBuild',folder:project().folder});
  second.finish({...nav,failed:true,state:'Unavailable'});
  await second.load;
  tab.finish(project());
  sameRoot.finish(project());
  await Promise.all([tab.load,sameRoot.load]);
  assert.equal(host.messages.at(-1).snapshot.failed,true);
  await host.send({action:'debug',folder:nav.folder});
  await host.send({action:'searchManual',folder:nav.folder});
  const retry = host.send({action:'retry'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.messages.at(-1).snapshot.pending,true);
  reads.shift()({...project(nav.folder),...nav});
  await retry;
  await host.send({action:'build',folder:nav.folder});
  assert.deepEqual(calls,['guide','searchManual','build']);
});

test('a recreated sidebar document receives the current workspace even when the last delivery succeeded', async t => {
  let reads = 0;
  const calls = [];
  const nav = {...project(), revision: 1};
  const host = create_host(async () => ({...nav, app: 'watch', read: ++reads}),
    (...args) => calls.push(args), undefined, () => nav);
  t.after(() => host.panel.dispose());
  await host.send({action:'ready'});
  const first = host.messages.at(-1);
  host.messages.length = 0;
  await host.send({action:'ready'});
  assert.deepEqual(host.messages, [first]);
  assert.equal(reads, 1);
  nav.folder = 'file:///second';
  nav.revision++;
  host.messages.length = 0;
  await host.send({action:'ready'});
  assert.equal(host.messages[0].snapshot.folder, nav.folder);
  assert.equal(host.messages.at(-1).snapshot.read, 2);
  await host.send({action:'goWorkspace', folder:'file:///first'});
  await host.send({action:'goWorkspace', folder:nav.folder});
  assert.deepEqual(calls, [['goWorkspace', '', nav.folder]]);
});

test('returning to the sidebar refreshes the target without replacing the active editor', async () => {
  let reveals = 0, reads = 0;
  const host = create_host(async () => { reads++; return project(); }, () => {}, () => { reveals++; });
  assert.equal(reveals, 1);
  assert.equal(reads, 0);
  await host.send({ action: 'ready' });
  await host.send({ action: 'ready' });
  await host.panel.refresh();
  assert.deepEqual([reveals, reads], [1, 2]);
  host.view.visible = false;
  await host.visibility.fire();
  await host.panel.refresh();
  host.view.visible = true;
  await host.visibility.fire();
  assert.deepEqual([reveals, reads], [1, 3]);
  assert.equal(host.messages.at(-1).snapshot.folder, 'file:///first');
  host.panel.dispose();
  await host.visibility.fire();
  await host.panel.refresh();
  assert.deepEqual([reveals, reads], [1, 3]);
});

test('unchanged tab notifications skip sidebar posts but navigation and new pause tokens still propagate', async () => {
  let destination='goBuild', token='arm:1';
  const host=create_host(async()=>({...project(),destination,motion:{phase:'stopped',token}}),()=>{});
  await host.send({action:'ready'});
  for (let i=0;i<24;i++) await host.panel.refresh();
  assert.equal(host.messages.length,1);
  destination='goWorkspace';
  await host.panel.refresh();
  token='arm:2';
  await host.panel.refresh();
  assert.equal(host.messages.length,3);
  assert.equal(host.messages[1].snapshot.destination,'goWorkspace');
  assert.equal(host.messages[2].snapshot.motion.token,'arm:2');
  host.panel.dispose();
});

test('the sidebar retries undelivered snapshots and resends identical data after an error or hide', async t => {
  t.mock.method(console,'error',()=>{});
  let fail=false;
  const host=create_host(async()=>{
    if (fail) throw Error('temporary failure');
    return project();
  },()=>{});
  const post=host.view.webview.postMessage;
  host.view.webview.postMessage=async()=>false;
  await host.send({action:'ready'});
  host.view.webview.postMessage=post;
  await host.panel.refresh();
  assert.equal(host.messages.length,1);
  fail=true;
  await host.panel.refresh();
  fail=false;
  await host.send({action:'retry'});
  host.view.visible=false;await host.visibility.fire();
  host.view.visible=true;await host.visibility.fire();
  assert.deepEqual(host.messages.map(item=>item.type),['state','error','state','state']);
  host.panel.dispose();
});

test('a late sidebar delivery acknowledgement cannot confirm a newer failed send', async () => {
  let folder='file:///first',finish;
  const host=create_host(async()=>project(folder),()=>{});
  const post=host.view.webview.postMessage;
  host.view.webview.postMessage=()=>new Promise(resolve=>{finish=resolve;});
  const first=host.send({action:'ready'});
  await new Promise(resolve=>setImmediate(resolve));
  folder='file:///second';
  host.view.webview.postMessage=async()=>false;
  await host.panel.refresh();
  finish(true);
  await first;
  host.view.webview.postMessage=post;
  await host.panel.refresh();
  assert.equal(host.messages[0].snapshot.folder,folder);
  host.panel.dispose();
});

test('sidebar dispatch resolves actions, folders and file rows only against the last host snapshot', async () => {
  const actions = [];
  let state = project();
  const host = create_host(async () => state, (...args) => actions.push(args));
  const send = (action, id = '', folder = state.folder) => host.send({ action, id, folder });
  await send('ready');
  await send('build', '', 'file:///second');
  await send('selectFolder', 'file:///unknown');
  await send('openRow', 'unknown');
  await send('externalCommand');
  assert.deepEqual(actions, []);
  await send('goBuild');
  await send('goWorkspace');
  await send('selectFolder', 'file:///second');
  await send('openRow', 'cache');
  assert.deepEqual(actions.map(([action, id]) => [action, id]), [
    ['goBuild', ''], ['goWorkspace', ''], ['selectFolder', 'file:///second'], ['openRow', 'cache']
  ]);
  assert.ok(actions.every(([, , folder]) => folder === state.folder));
  state = { ...project('file:///second'), busy: true };
  await host.panel.refresh();
  for (const action of ['configure', 'build', 'debug']) await send(action);
  assert.equal(actions.length, 4);
  state = { folder: '', folders: [], rows: [] };
  await host.panel.refresh();
  await send('configure');
  await send('openFolder');
  assert.deepEqual(actions.slice(4), [['openFolder', '', '']]);
  host.panel.dispose();
});

test('configuration reset follows the displayed application even inside the same workspace', async () => {
  let model = {...project(), clearScope:'alpha'};
  const calls = [];
  const host = create_host(async () => model, (...args) => calls.push(args));
  await host.send({action:'ready'});
  const click = id => host.send({action:'clearConfiguration', id, folder:model.folder});
  model = {...model, clearScope:'beta'};
  await host.panel.refresh();
  await click('alpha');
  await click('beta');
  model.busy = true;
  await host.panel.refresh();
  await click('beta');
  assert.deepEqual(calls, [['clearConfiguration','beta',model.folder]]);
  host.panel.dispose();
});

test('motion buttons validate the displayed stop and phase even when a button message is stale', async () => {
  let motion={token:'session:1',phase:'stopped'};
  const calls=[];
  const host=create_host(async()=>({...project(),motion}),(...args)=>calls.push(args));
  await host.send({action:'ready'});
  const click=(action,id)=>host.send({action,id,folder:project().folder});
  await click('next','session:0');
  await click('pause',motion.token);
  await click('next',motion.token);
  motion={token:'session:2',phase:'running'};
  await host.panel.refresh();
  await click('stepIn',motion.token);
  await click('pause',motion.token);
  motion.stopping=true;
  await host.panel.refresh();
  await click('pause',motion.token);
  assert.deepEqual(calls,[['next','session:1',project().folder],['pause','session:2',project().folder]]);
  host.panel.dispose();
});

test('a slow read cannot replace the active folder and a failed read can be retried', async t => {
  const diagnostics=t.mock.method(console,'error',()=>{});
  let finish_first, calls = 0;
  const host = create_host(async () => {
    calls++;
    if (calls === 1) return new Promise(resolve => { finish_first = resolve; });
    if (calls === 2) throw Error('Workspace scan failed');
    return project('file:///second');
  }, () => {});
  const slow = host.send({ action: 'ready' });
  await host.panel.refresh();
  assert.deepEqual(host.messages.at(-1), { type: 'error', message: '无法读取构建目标' });
  assert.equal(diagnostics.mock.calls[0].arguments[1].message,'Workspace scan failed');
  await host.send({ action: 'retry' });
  finish_first(project());
  await slow;
  assert.equal(host.messages.at(-1).snapshot.folder, 'file:///second');
  await host.disposal.fire();
  await host.panel.refresh();
  assert.equal(calls, 3);
});
