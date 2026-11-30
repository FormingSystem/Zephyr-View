'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ConfigurationWindow } = require('../extension/configurationWindow');
const { WorkbenchEditors } = require('../extension/workbenchEditors');

function fixture() {
  const groups = { activeTabGroup: {viewColumn: 2}, all: [] };
  groups.all.push(groups.activeTabGroup);
  const editors = new WorkbenchEditors((viewType = 'zephyrWorkbench.home') => {
    const placement = new ConfigurationWindow();
    return {
      viewType, panel: {active: true, viewColumn: 2}, page: undefined, placement, visits: [],
      get detached() { return placement.detached; },
      get originColumn() { return placement.homeGroup?.viewColumn; },
      setConfigurationTitle(active) { this.configurationTitle = active; },
      open(page, options) { this.page = page; this.visits.push([page, options]); },
      dispose() { this.closed = true; placement.close(); }
    };
  });
  const diagram = editors.configuration;
  const scope = 'app@board';
  const draft = {studioMapView: {scope}, studioDraftsV1: [[scope, [['prj.conf', {text: 'CONFIG_GPIO=y'}]]]]};
  const move = {panel: diagram.panel, groups, scope, state: draft, execute: async () => {}};
  return {editors, diagram, groups, draft, move};
}

test('sidebar page indication follows the active tab and clears in the source editor',()=>{
  const {editors}=fixture();
  editors.open('modules');
  assert.equal(editors.sidebarDestination({viewType:'mainThreadWebview-zephyrWorkbench.home'}),'goModules');
  editors.open('configuration');
  assert.equal(editors.sidebarDestination({viewType:'zephyrWorkbench.home'}),'goConfiguration');
  assert.equal(editors.sidebarDestination({viewType:'zephyrWorkbench.umlModeling'}),'uml');
  assert.equal(editors.sidebarDestination({viewType:'zephyrWorkbench.visualProgram'}),'studio');
  assert.equal(editors.sidebarDestination({uri:'main.c'}),undefined);
});

test('detached graph keeps its panel, scope and draft while the main window navigates and returns', async () => {
  const {editors, diagram, draft, move} = fixture();
  editors.open();
  editors.open('configuration');
  await diagram.placement.move({...move, detach:true});
  diagram.placement.ready(diagram.panel);
  const before = diagram.placement.forTarget(diagram.panel, move.scope);
  editors.open(); // Activity Bar.
  const main = editors.main;
  editors.open('workspace');
  editors.open('build', {readiness: 'build'}); // Status bar or an unavailable build.
  assert.deepEqual(main.visits.map(([page]) => page), ['build','workspace','build']);
  assert.ok(main.visits.every(([, options]) => options.column === 2));
  assert.equal(main.visits[2][1].readiness, 'build');
  assert.equal(diagram.page, 'configuration');
  assert.equal(diagram.placement.forTarget(diagram.panel, move.scope), before);
  assert.equal(before.state, draft);
  editors.open('configuration', {inspector:'kconfig'});
  assert.equal(editors.main, main);
  assert.deepEqual(diagram.visits.at(-1), ['configuration', {inspector:'kconfig'}]);
  assert.equal(diagram.configurationTitle, true);
  assert.equal(editors.each(item => item.viewType).length, 2);
  diagram.panel.active = false;
  assert.equal(diagram.placement.returnColumn(diagram.panel,move.groups,move.scope,{}), undefined);
  assert.equal(diagram.placement.returnColumn(diagram.panel,move.groups,'wrong target',draft), undefined);
  assert.equal(diagram.placement.returnColumn(diagram.panel,move.groups,move.scope,draft), 2);
  assert.ok(diagram.placement.close());
  const restored = {viewColumn:2};
  diagram.placement.ready(restored);
  assert.deepEqual(diagram.placement.forTarget(restored,move.scope).state.studioDraftsV1, draft.studioDraftsV1);
  editors.rejoined();
  assert.equal(main.closed, true);
  assert.equal(diagram.closed, undefined);
  assert.equal(diagram.configurationTitle, false);
  assert.deepEqual(editors.each(item => item.viewType), ['zephyrWorkbench.home']);
  editors.open('build');
  assert.equal(diagram.page, 'build');
});

test('closing a detached configuration keeps the main editor and restores the last graph draft on request', async () => {
  const {editors, diagram, draft, move} = fixture();
  editors.open('configuration');
  await diagram.placement.move({...move, detach:true});
  editors.open();
  const main = editors.main;
  diagram.placement.remember(diagram.panel, move.scope, draft);
  assert.ok(diagram.placement.close());
  editors.open('workspace');
  assert.equal(editors.main, main);
  assert.equal(main.closed, undefined);
  editors.open('configuration');
  diagram.placement.ready(diagram.panel);
  assert.equal(diagram.placement.forTarget(diagram.panel, move.scope).state.studioMapView.scope, move.scope);
  assert.equal(main.closed, true);
  assert.equal(editors.main, undefined);
});
