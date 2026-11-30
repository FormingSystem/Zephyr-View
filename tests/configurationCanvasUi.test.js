'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {pathToFileURL} = require('node:url');
const {promisify} = require('node:util');

/** Run inside the real design page at the iframe's editor dimensions. */
function exercise_canvas() {
  const get = selector => document.querySelector(selector);
  const check = (value, message) => { if (!value) throw new Error(message); };
  const viewport = {width:innerWidth,height:innerHeight,detached:Boolean(location.search)};
  const stage = get('.config-map-stage');
  const rect = element => element.getBoundingClientRect();
  const key = (element, name) => element.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
  try {
    const inspector = get('#canvas-inspector'), drafts = get('#canvas-drafts');
    const dock = get('.canvas-dock'), grip = get('.canvas-divider');
    check(inspector.hidden && drafts.hidden && grip.hidden,'initial drawers');
    check(getComputedStyle(stage).backgroundImage==='none','plain canvas background');
    const full = rect(stage).height;
    if (innerHeight>=594) check(full > innerHeight * .55 && rect(dock).bottom <= innerHeight+1,'graph and dock must fit');
    check(document.documentElement.scrollHeight <= innerHeight+1,'outer page overflows');
    const editor=name=>get('[data-fragment-kind="'+name+'"]');
    check(editor('kconfig').checkVisibility() && editor('device').checkVisibility(),'both configuration editors visible');
    editor('kconfig').click();
    check(!get('#canvas-inspector').hidden && editor('kconfig').getAttribute('aria-expanded')==='true','open Kconfig directly');
    editor('device').click();
    check(editor('device').getAttribute('aria-expanded')==='true' && get('.overlay-editor button').checkVisibility(),'open overlay editor directly');
    key(editor('device'),'Escape');
    check(get('#canvas-inspector').hidden && document.activeElement===editor('device'),'restore focus to the active editor button');
    editor('device').click();
    const records=Array.from({length:60},()=>document.createElement('p'));
    records.forEach((record,index)=>{record.textContent='Device property '+index;});
    get('#canvas-inspector').append(...records);
    if(innerHeight>=594) check(get('#main').scrollHeight<=get('#main').clientHeight+1,'inspector content length expanded the editor');
    const handle = get('.canvas-divider');
    key(handle,'End');
    const large = rect(get('#canvas-inspector')).height;
    check(rect(get('.config-map-stage')).height >= 38,'small window lost the graph at maximum drawer height');
    check(rect(get('.map-toolbar')).bottom <= rect(get('.config-map-stage')).top + 1,'graph toolbar overlaps stage');
    key(handle,'Home');
    const small = rect(get('#canvas-inspector')).height;
    check(small > 0 && large > small*1.5,'proportional resizing');
    key(handle,'Enter');
    check(handle.getAttribute('aria-valuetext').includes('%'),'auto size description');
    get('[data-canvas-pane="drafts"]').click();
    check(get('#canvas-inspector').hidden && !get('#canvas-drafts').hidden,'exclusive draft panel');
    const fragment = document.createElement('select');
    fragment.add(new Option('shared/modules/'+'a'.repeat(128)+'/board.overlay'));
    get('.map-draft-actions').prepend(fragment);
    check(rect(fragment).right <= rect(get('#canvas-drafts')).right+1 && get('#main').scrollWidth<=get('#main').clientWidth+1,
      'a long filename stretches the canvas');
    const toggle = get('[data-canvas-pane="drafts"]');
    toggle.focus(); key(toggle,'Escape');
    check(get('#canvas-drafts').hidden && document.activeElement===toggle,'dismiss and restore keyboard focus');
    check(Math.abs(rect(get('.config-map-stage')).height-full)<2,'restore canvas height');
    if (!location.search) {
      get('nav [data-act="page:build"]').click();
      check(!document.documentElement.hasAttribute('data-configuration-workspace'),'release viewport on exit');
    }
    parent.postMessage({...viewport,ok:true},'*');
  } catch (error) {
    parent.postMessage({...viewport,error:error.message},'*');
  }
}

const chrome = process.env.ZEPHYR_TEST_CHROME;
test('the editor and detached graph fit their viewport and share an accessible resizable inspector',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to run the renderer'}, async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-config-canvas-'));
    t.after(()=>fs.rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
    const design = path.resolve(__dirname,'../design');
    const template = await fs.readFile(path.join(design,'index.html'),'utf8');
    const view = template.replace('<title>','<base href="'+pathToFileURL(design+path.sep).href+'"><title>')
      .replace('</body>','<script>('+exercise_canvas.toString()+')()</script></body>');
    await fs.writeFile(path.join(temp,'view.html'),view);
    const cases = [[360,594,false],[612,594,false],[1440,594,false],[1440,594,true],[640,280,false],[360,432,false],[360,300,true]];
    const frames = cases.map(([width,height,detached])=>'<iframe width="'+width+'" height="'+height+'" src="view.html'+
      (detached?'?view=configuration':'')+'#graph"></iframe>').join('');
    const runner = path.join(temp,'index.html');
    await fs.writeFile(runner,'<!doctype html><pre id="reports"></pre><script>const results=[];'+
      'onmessage=e=>{results.push(e.data);reports.textContent=JSON.stringify(results)}</script>'+frames);
    const {stdout} = await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run','--disable-extensions',
      '--user-data-dir='+path.join(temp,'profile'),'--window-size=1920,1080','--virtual-time-budget=3000','--dump-dom',
      pathToFileURL(runner).href],{timeout:30000,windowsHide:true});
    const reports = JSON.parse(stdout.match(/<pre id="reports">([^<]*)<\/pre>/)?.[1] || '[]');
    for (const [width,height,detached] of cases) {
      assert.deepEqual(reports.find(report=>report.width===width && report.height===height && report.detached===detached),
        {width,height,detached,ok:true});
    }
  });
