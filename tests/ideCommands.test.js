'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {create_ide_commands} = require('../extension/ideCommands');

function fixture() {
  let folder = 'workspace-alpha';
  const calls = [];
  const host = {folder:() => folder};
  for (const op of ['open','openRow','openSource','openSourceFile','selectFolder','selectLaunch','debug','execute','run']) {
    host[op] = (...args) => calls.push([op,...args]);
  }
  return {host, calls, route:create_ide_commands(host), select:id => {folder = id;}};
}

test('home and sidebar actions resolve to existing project operations', () => {
  const {route,host,calls} = fixture();
  for (const [action,id] of [['goHome'],['goBuild'],['openSourceFile','file-id'],['openSource'],['selectLaunch','gdb'],['debug','gdb'],['uml']]) {
    route(action,id,host.folder());
  }
  assert.deepEqual(calls,[
    ['open','home'], ['open','build'], ['openSourceFile','file-id','workspace-alpha'],
    ['openSource','workspace-alpha'], ['selectLaunch','gdb','workspace-alpha'], ['debug','gdb','workspace-alpha'], ['execute','zephyrWorkbench.umlModeling']
  ]);
});

test('changing workspace invalidates buttons from the previous view', () => {
  const {route,calls,select} = fixture();
  select('workspace-beta');
  for (const action of ['build','openSourceFile','selectFolder','selectLaunch','debug','openRow','uml','goHome']) {
    route(action,'old-id','workspace-alpha');
  }
  route('arbitrary.command','','workspace-beta');
  assert.deepEqual(calls,[]);
});

test('repeated clicks share build preparation and a failed attempt can be retried', async () => {
  const {host,route} = fixture();
  const started = [];
  let reject;
  host.run = action => {started.push(action); return new Promise((_,fail) => { reject = fail; });};
  const pending = route('configure','',host.folder());
  await route('build','',host.folder());
  assert.deepEqual(started,['configure']);
  reject(new Error('Build directory removed'));
  await assert.rejects(pending,/Build directory removed/);
  host.run = action => started.push(action);
  await route('build','',host.folder());
  assert.deepEqual(started,['configure','build']);
});
