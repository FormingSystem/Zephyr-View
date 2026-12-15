'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {create_ide_commands} = require('../extension/ideCommands');

function fixture() {
  let folder = 'workspace-alpha';
  const calls = [];
  const host = {folder:() => folder};
  for (const op of ['open','openRow','selectFolder','selectLaunch','debug','stopDebug','controlDebug','execute','run']) {
    host[op] = (...args) => calls.push([op,...args]);
  }
  return {host, calls, route:create_ide_commands(host), select:id => {folder = id;}};
}

test('manual stays available before choosing a project',()=>{
  const {route,select,calls}=fixture();
  select('');
  route('searchManual','','');
  assert.deepEqual(calls,[['execute','zephyrWorkbench.searchManual']]);
});

test('sidebar actions resolve to existing project operations', () => {
  const {route,host,calls} = fixture();
  for (const [action,id] of [['goBuild'],['goConfiguration'],['selectLaunch','gdb'],['debug','gdb'],['stopDebug','session-33'],['uml']]) {
    route(action,id,host.folder());
  }
  assert.deepEqual(calls,[
    ['open','build'], ['open','configuration'], ['selectLaunch','gdb','workspace-alpha'], ['debug','gdb','workspace-alpha'],
    ['stopDebug','session-33','workspace-alpha'],['execute','zephyrWorkbench.umlModeling']
  ]);
});

test('changing workspace invalidates buttons from the previous view', () => {
  const {route,calls,select} = fixture();
  select('workspace-beta');
  for (const action of ['build','chooseBoard','devicetree','openSourceFile','selectFolder','selectLaunch','debug','stopDebug','openRow','uml','goWorkspace']) {
    route(action,'old-id','workspace-alpha');
  }
  route('arbitrary.command','','workspace-beta');
  route('next','stale:8','workspace-alpha');
  assert.deepEqual(calls,[]);
  route('next','current:9','workspace-beta');
  assert.deepEqual(calls,[['controlDebug','next','current:9']]);
});

test('board selection opens the Build picker and Devicetree opens its own workspace route',()=>{
  const {route,host,calls}=fixture();
  route('chooseBoard','',host.folder());
  route('devicetree','',host.folder());
  assert.deepEqual(calls,[['open','build',{pickBoard:true}],['execute','zephyrWorkbench.inspectDevicetree']]);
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
