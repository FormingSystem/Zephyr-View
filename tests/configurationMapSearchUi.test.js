'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {pathToFileURL} = require('node:url');
const {promisify} = require('node:util');

function exercise_search() {
  const get = selector => document.querySelector(selector);
  const check = (value,message) => { if (!value) throw Error(message); };
  const key = (field,code) => field.dispatchEvent(new KeyboardEvent('keydown',{key:code,bubbles:true,cancelable:true}));
  const sensors = Array.from({length:50},(_,i) => ({path:'/bus'+i+'/sensor',name:'sensor',status:'okay'}));
  let opened;
  const tree = createConfigurationTree(entry => { opened = entry; });
  const root = get('main');
  root.innerHTML = tree.markup({devicetree:{catalog:{nodes:sensors}}});
  tree.attach(root);
  const input = get('[data-map-search]'), list = get('.map-search-results');
  input.focus();
  input.value = 'sensor';
  input.dispatchEvent(new Event('input'));
  check(list.querySelectorAll('[data-map-result]').length === 40,'initial batch');
  check(list.textContent.includes('/bus1/sensor'),'identical names need their DTS path');
  key(input,'ArrowDown');
  key(document.activeElement,'ArrowDown');
  check(document.activeElement.dataset.mapResult === 'hardware:/bus1/sensor','arrow down to second match');
  key(document.activeElement,'Escape');
  check(document.activeElement === input && list.hidden && input.value === 'sensor','escape returns to query');
  key(input,'ArrowDown');
  key(document.activeElement,'End');
  check(document.activeElement.hasAttribute('data-map-more'),'more results reachable by keyboard');
  document.activeElement.click();
  check(list.querySelectorAll('[data-map-result]').length === 50,'all results accessible');
  check(document.activeElement.dataset.mapResult === 'hardware:/bus40/sensor','focus after loading another batch');
  document.activeElement.click();
  check(opened?.action.record.path === '/bus40/sensor' && list.hidden,'selected result opens its own node');
  const rect = get('[aria-selected="true"]').getBoundingClientRect();
  const stage = get('.config-map-stage').getBoundingClientRect();
  check(rect.top >= stage.top && rect.bottom <= stage.bottom,'selected node outside canvas');
  check(rect.left >= stage.left && rect.right <= stage.right,'selected node outside horizontal viewport');
  input.focus();
  check(!list.hidden,'unchanged search can be reopened');
  input.value = 'missing serial';
  input.dispatchEvent(new Event('input'));
  check(!list.querySelector('button') && !!list.querySelector('[role="status"]').textContent,'no matches');
}

const chrome = process.env.ZEPHYR_TEST_CHROME;
test('keyboard search reaches a collapsed DTS node beyond the first page of identical names',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to run the renderer'}, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-map-search-'));
    t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
    const url = name => pathToFileURL(path.resolve(__dirname,'../extension/media/design',name)).href;
    const styles = ['workbench.css','configuration-map-navigation.css'].map(file=>'<link rel="stylesheet" href="'+url(file)+'">');
    const scripts = ['pathDisplay.js','build-context.js','configuration-tree.js'].map(file=>'<script src="'+url(file)+'"></script>');
    const page = path.join(dir,'map.html');
    await fs.writeFile(page,'<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+styles.join('')+
      '<style>main{width:380px}</style><main></main><pre id="report"></pre>'+scripts.join('')+
      '<script>try{('+exercise_search.toString()+')();report.textContent="passed"}catch(e){report.textContent=e.stack}</script></html>');
    const {stdout} = await promisify(execFile)(chrome,['--headless','--disable-gpu','--disable-extensions','--no-first-run',
      '--user-data-dir='+path.join(dir,'profile'),'--window-size=960,700','--virtual-time-budget=3200',
      '--dump-dom',pathToFileURL(page).href],{timeout:30000,windowsHide:true,maxBuffer:1024*1024});
    assert.equal(stdout.match(/<pre id="report">([^<]*)<\/pre>/)?.[1],'passed');
  });
