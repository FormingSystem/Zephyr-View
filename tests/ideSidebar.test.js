'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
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

function create_host(read, dispatch, onVisible) {
  const messages = [];
  const receive = event(), visibility = event(), disposal = event();
  const view = {
    visible: true, onDidChangeVisibility: visibility.subscribe, onDidDispose: disposal.subscribe,
    webview: {
      options: {}, cspSource: 'test:', asWebviewUri: file => file,
      onDidReceiveMessage: receive.subscribe, postMessage: async data => { messages.push(data); return true; }
    }
  };
  let registered;
  const vscode = {
    env: { language: 'zh-cn' }, Uri: { joinPath: path.join },
    window: { registerWebviewViewProvider(id, provider) {
      assert.equal(id, 'zephyrWorkbench.navigation');
      registered = provider;
      return { dispose() { registered = undefined; } };
    } }
  };
  const panel = create_ide_sidebar(vscode, { extensionUri: '/extension' }, { read, dispatch, onVisible });
  registered.resolveWebviewView(view);
  return { messages, panel, send: receive.fire, view, visibility, disposal };
}

function project(folder = 'file:///first') {
  return {
    folder, folders: ['first', 'second'].map(label => ({ id: 'file:///' + label, label })),
    rows: [{ label: 'CMake', value: 'CMakeCache.txt', action: 'file', id: 'cache' }]
  };
}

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

test('the sidebar retries undelivered snapshots and resends identical data after an error or hide', async () => {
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

test('a slow read cannot replace the active folder and a failed read can be retried', async () => {
  let finish_first, calls = 0;
  const host = create_host(async () => {
    calls++;
    if (calls === 1) return new Promise(resolve => { finish_first = resolve; });
    if (calls === 2) throw Error('Workspace scan failed');
    return project('file:///second');
  }, () => {});
  const slow = host.send({ action: 'ready' });
  await host.panel.refresh();
  assert.deepEqual(host.messages.at(-1), { type: 'error', message: 'Workspace scan failed' });
  await host.send({ action: 'retry' });
  finish_first(project());
  await slow;
  assert.equal(host.messages.at(-1).snapshot.folder, 'file:///second');
  await host.disposal.fire();
  await host.panel.refresh();
  assert.equal(calls, 3);
});
