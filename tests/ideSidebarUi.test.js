'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { sidebar_html } = require('../extension/ideSidebar');

// Run in the parser before the sidebar script can change any attribute.
function inspect_shell(hasProject) {
  const project = document.querySelector('#ide-project');
  const empty = document.querySelector('#ide-empty');
  if (project.checkVisibility() !== hasProject || empty.checkVisibility() === hasProject)
    return 'incorrect initial workspace panel';
  const panel = hasProject ? project : empty;
  const links = hasProject ? ['goBuild', 'goWorkspace', 'studio', 'uml', 'goModules', 'goConfiguration', 'kconfig', 'devicetree'] : ['openFolder'];
  for (const action of [...links, 'guide', 'searchManual']) {
    const button = panel.querySelector('[data-action="' + action + '"]');
    if (!button?.checkVisibility() || button.disabled) return action + ' missing before script';
  }
  if (hasProject) {
    if (!project.querySelector('#ide-target progress')?.checkVisibility()) return 'missing target progress before script';
    for (const action of ['configure', 'clearConfiguration', 'build', 'debug', 'chooseBuild', 'chooseBoard']) {
      if (!project.querySelector('[data-action="' + action + '"]')?.disabled) return action + ' enabled before script';
    }
  }
  return 'pass';
}

function exercise(hasProject) {
  const element = name => document.getElementById('ide-' + name);
  const button = action => document.querySelector('[data-action="' + action + '"]');
  const messages = window.actions;
  const check = (truth, reason) => { if (!truth) throw Error(reason); };
  const deliver = snapshot => window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', snapshot } }));
  const empty = { folder: '', folders: [], rows: [] };
  const project = {
    folder: 'file:///alpha',
    folders: ['alpha', 'beta'].map(label => ({ label, id: 'file:///' + label })),
    app: 'projects/application/' + 'a'.repeat(80), board: 'nrf5340dk/nrf5340/cpuapp', method: 'CMake',
    buildDir: '/application/build', state: 'Ready', busy: false,
    rows: [{ label: 'CMakeCache.txt', value: '<img src=x onerror=alert(1)>', kind: 'file', action: 'openRow', id: 'cache' },
      {label:'Debug runner',value:'pyocd',action:'openRow',id:'runner'},
      {label:'Debug session',value:'Firmware launch'}]
  };
  try {
    check(window.shellResult === 'pass', window.shellResult || 'initial shell was not inspected');
    check(messages.length === 1 && messages[0].action === 'ready', 'ready handshake');
    if (!hasProject) {
      check(element('empty').checkVisibility() && !element('project').checkVisibility(), 'empty startup panel');
      button('searchManual').click();
      check(messages.at(-1).action === 'searchManual' && !messages.at(-1).folder, 'open manual before workspace discovery');
      return parent.postMessage('pass', '*');
    }
    const loading=element('loading').querySelector('progress');
    check(loading.checkVisibility() && loading.position===-1,'project discovery is visible while waiting for the host');
    check(element('target').contains(loading) && !element('tools').contains(loading),'progress is local to the target');
    check(element('folder').value===project.folder && !element('folder').disabled,'workspace is available immediately');
    check(element('folder').selectedOptions[0].label.includes('<img src=x') && !document.querySelector('img'),'literal project label');
    for (const tool of element('tools').querySelectorAll('button')) {
      const icon = tool.querySelector('.studio-tool-icon');
      check(icon?.checkVisibility() && icon.offsetWidth > 0 && getComputedStyle(icon).maskImage.includes('data:image/svg+xml'),
        tool.dataset.action + ' has an embedded icon');
    }
    const nav = name => element('project').querySelector('[data-action="' + name + '"]');
    for (const name of ['goBuild','goWorkspace','studio','uml','goModules','goConfiguration','kconfig','devicetree','guide','searchManual']) {
      const item = nav(name);
      check(item.checkVisibility() && !item.disabled, name+' available during project inspection');
      item.click();
      check(messages.at(-1).action===name && messages.at(-1).folder===project.folder,name+' dispatched before target');
    }
    for (const name of ['configure','clearConfiguration','build','debug','chooseBuild','chooseBoard'])
      check(button(name).disabled, name+' unavailable until target is known');
    check(document.documentElement.scrollWidth<=innerWidth,'no overflow on first paint');
    const link = nav('guide');
    link.focus();
    deliver(project);
    check(document.activeElement===link && !loading.checkVisibility(),'completion preserves navigation focus');
    deliver({...project,failed:true,state:'Cannot read'});
    check(!loading.checkVisibility() && !element('error').hidden && button('build').disabled,'failed inspection is retryable');
    button('retry').click();
    check(messages.at(-1).action==='retry','retry the target separately');
    deliver(empty);
    check(!loading.checkVisibility(),'discovery stops on the first response');
    check(element('project').hidden && !element('empty').hidden, 'empty workspace');
    element('empty').querySelector('[data-action="searchManual"]').click();
    check(messages.at(-1).action==='searchManual','manual available without a workspace');
    button('openFolder').click();
    check(messages.at(-1).action === 'openFolder', 'open workspace action');
    deliver(project);
    const clear = button('clearConfiguration');
    check(clear.disabled && button('configure').nextElementSibling===clear, 'clear beside Configure requires an owned configuration');
    const config=button('configure'),build=button('build'),debug=button('debug');
    const top=node=>node.getBoundingClientRect().top;
    if (innerWidth===310) {
      check(top(config)===top(clear) && top(build)===top(debug) && top(config)<top(build),'keep action pairs on two rows');
    }
    if (innerWidth===390) check(top(config)===top(debug),'short Chinese labels fit one row');
    if (innerWidth===164) check(top(config)<top(clear) && top(build)<top(debug),'very narrow panels stack whole labels');
    check([config,clear,build,debug].every(b=>b.clientHeight<40 && b.clientHeight>=24),'legible single-line action labels');
    deliver({...project,clearScope:'alpha:target'});
    clear.click();
    check(messages.at(-1).action==='clearConfiguration' && messages.at(-1).id==='alpha:target','reset uses displayed target');
    check(!element('project').hidden && element('empty').hidden, 'active workspace');
    check(button('goBuild').checkVisibility(), 'the explicit Build page link is visible');
    button('goBuild').click();
    check(messages.at(-1).action==='goBuild' && messages.at(-1).folder===project.folder, 'open Build for this workspace');
    deliver({...project,busy:true,debugId:'session-33'});
    check(clear.disabled,'clear unavailable during builds');
    element('project').querySelector('[data-action="searchManual"]').click();
    check(messages.at(-1).action==='searchManual' && messages.at(-1).folder===project.folder,'manual available during a build');
    check(button('debug').hidden && !button('stopDebug').hidden && !button('stopDebug').disabled,'stop remains available');
    button('stopDebug').click();
    check(messages.at(-1).action==='stopDebug' && messages.at(-1).id==='session-33','stable debug session ID');
    const motion={name:'Zephyr ARM',phase:'running',token:'session-33:2'};
    deliver({...project,debugId:'session-33',motion});
    check(button('pause').checkVisibility() && !button('next').checkVisibility(),'running target shows pause');
    button('pause').click();
    check(messages.at(-1).id===motion.token && messages.at(-1).action==='pause','pause uses the displayed target');
    deliver({...project,debugId:'session-33',motion:{...motion,phase:'stopped',token:'session-33:3'}});
    for (const name of ['continue','next','stepIn','stepOut']) {
      check(button(name).checkVisibility() && !button(name).disabled,'paused target shows '+name);
      button(name).click();
      check(messages.at(-1).id==='session-33:3' && messages.at(-1).action===name,'step belongs to current stop');
    }
    check(!button('pause').checkVisibility() && element('session-state').textContent.includes('Zephyr ARM'),'session label');
    deliver(project);
    check(!element('session').checkVisibility(),'session controls disappear after stop');
    check(element('folder').value === project.folder && element('folder').options.length === 2, 'inline workspace list');
    check(element('app').textContent === project.app && element('board').textContent === project.board, 'target and board');
    check(!element('details').open, 'secondary target metadata starts collapsed');
    const tools=element('tools');
    deliver({...project, destination:'goModules', board:'',canConfigure:false,canBuild:false});
    check(button('goModules').getAttribute('aria-current')==='page' && !button('build').classList.contains('primary'),'actual page and blocked target');
    check(button('chooseBoard').textContent===button('chooseBoard').dataset.choose,'empty board action');
    button('chooseBoard').click();
    check(messages.at(-1).action==='chooseBoard','choose the board from the target');
    deliver({...project,canConfigure:true,canBuild:false});
    check(!button('goModules').hasAttribute('aria-current') && button('configure').classList.contains('primary'),'editor change clears nav and marks next action');
    for (const name of ['studio','uml','goConfiguration','kconfig','devicetree','goModules']) {
      const item=button(name);
      check(tools.contains(item) && item.checkVisibility() && !item.closest('details') &&
        item.getBoundingClientRect().height>=24, name+' has a visible, directly clickable module entry');
      item.click();
      check(messages.at(-1).action===name && messages.at(-1).folder===project.folder,name+' opens for the selected project');
    }
    const action = button('build');
    check(action.getBoundingClientRect().height > 0 && action.offsetTop < element('tools').offsetTop, 'persistent build before tool group');
    action.focus();
    deliver(project);
    check(document.activeElement === action, 'refresh preserves keyboard focus');
    for (const name of ['configure', 'build', 'debug']) {
      button(name).click();
      check(messages.at(-1).action === name && messages.at(-1).folder === project.folder, name + ' scoped to workspace');
    }
    check(element('launch-field').hidden && messages.at(-1).id === '', 'no launch picker without configurations');
    const launches = [{id:'north',label:'Probe A'},{id:'south',label:'Probe B'}];
    const oldFolder = 'file:///legacy';
    deliver({ ...project, folder:oldFolder, launches });
    check(messages.at(-1).action === 'selectLaunch' && messages.at(-1).id === 'south', 'migrate previous sidebar choice');
    deliver({ ...project, folder:oldFolder, launches, selectedLaunch:'south' });
    const migrated = messages.length;
    deliver({ ...project, folder:oldFolder, launches });
    check(messages.length === migrated && element('launch').value === 'north', 'removed host selection cannot revive a migrated preference');
    deliver({ ...project, folder:'file:///unvisited', launches });
    check(messages.length === migrated+1 && messages.at(-1).id === 'south', 'each folder migrates independently');
    deliver({ ...project, launches });
    check(!element('launch-field').hidden && element('launch').value === 'north', 'multiple debug configurations inline');
    element('launch').value = 'south';
    element('launch').dispatchEvent(new Event('change', { bubbles: true }));
    check(messages.at(-1).action === 'selectLaunch' && messages.at(-1).id === 'south', 'share choice with the build page');
    button('debug').click();
    check(messages.at(-1).id === 'south', 'start chosen launch configuration');
    deliver({ ...project, folder:'file:///beta', launches });
    check(element('launch').value === 'north', 'launch selection belongs to its workspace');
    deliver({ ...project, launches, selectedLaunch:'south' });
    check(element('launch').value === 'south', 'restore host selection on returning to workspace');
    deliver({ ...project, launches, selectedLaunch:'north' });
    check(element('launch').value === 'north', 'apply build page choice without changing workspace');
    deliver({ ...project, launches: launches.slice(0, 1) });
    button('debug').click();
    check(element('launch-field').hidden && messages.at(-1).id === 'north', 'use the single configuration automatically');
    element('folder').value = 'file:///beta';
    element('folder').dispatchEvent(new Event('change', { bubbles: true }));
    check(messages.at(-1).action === 'selectFolder' && messages.at(-1).id === 'file:///beta', 'choose project inline');
    check(element('folder').value === project.folder, 'old target remains active until host switches');
    element('details').querySelector('summary').click();
    check(button('openRow').textContent === 'CMakeCache.txt' && button('openRow').title.includes('<img'), 'compact file and full path tooltip');
    check(button('openRow').getAttribute('aria-label').includes('<img') && !element('rows').querySelector('img'), 'file path available to screen readers');
    button('openRow').click();
    check(messages.at(-1).id === 'cache', 'open target file row');
    const runner = element('rows').querySelector('[data-id="runner"]');
    check(runner.textContent === 'pyocd' && runner.offsetHeight > 0, 'show runner value beside label');
    check(runner.parentElement.previousElementSibling.textContent === 'Debug runner' &&
      !runner.parentElement.previousElementSibling.classList.contains('sr-only'), 'show runner label');
    runner.click();
    check(messages.at(-1).id === 'runner', 'runner opens its metadata');
    check(element('rows').lastElementChild.textContent === 'Firmware launch', 'show debug session name');
    check(document.documentElement.scrollWidth <= innerWidth, 'no horizontal overflow at ' + innerWidth);
    deliver({ ...project, busy: true });
    check(button('build').disabled && button('debug').disabled, 'task state disables conflicting actions');
    check(button('studio').checkVisibility() && element('details').open, 'refresh preserves navigation and target details');
    parent.postMessage('pass', '*');
  } catch (error) { parent.postMessage(error.message, '*'); }
}

function fixture(language, dark, hasProject = true, fontFamily = '') {
  const html = sidebar_html({env: {language}}, hasProject ? {
    folder:'file:///alpha', folders:[{id:'file:///alpha',label:'Watch "</script><img src=x onerror=alert(1)> & 100%'}], pending:true
  } : {folder:'', folders:[]});
  const nonce = html.match(/script nonce="([^"]+)"/)[1];
  const font = fontFamily ? `--vscode-font-family:${fontFamily},sans-serif` : '';
  const theme = `<style nonce="${nonce}">.vscode-dark{--vscode-sideBar-background:#242424;--vscode-sideBar-foreground:#eee;${font}}</style>`;
  const before = `<script nonce="${nonce}">let state = {tools:false,launchByFolder:{'file:///legacy':'south','file:///unvisited':'south'}};
    window.actions = []; window.acquireVsCodeApi = () => ({
      postMessage: m => actions.push(m), getState: () => state, setState: s => state = s
    });
    window.shellResult = (${inspect_shell.toString()})(${hasProject});</script>`;
  const after = `<script nonce="${nonce}">(${exercise.toString()})(${hasProject});</script>`;
  return html.replace('<body>', '<body class="vscode-' + (dark ? 'dark' : 'light') + '">')
    .replace('</head>', theme + '</head>')
    .replace('<script nonce=', before + '<script nonce=').replace('</body>', after + '</body>');
}

const chrome = process.env.ZEPHYR_TEST_CHROME;
test('sidebar displays narrow and wide target panels, inline workspace selection and scoped actions',
  { skip: !chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable' }, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zephyr-ide-sidebar-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
    const frames = [['zh-cn', 390], ['en', 164], ['en', 310], ['empty', 310], ['wide-font', 164]];
    await fs.writeFile(path.join(dir, 'zh-cn.html'), fixture('zh-cn', false));
    await fs.writeFile(path.join(dir, 'en.html'), fixture('en', true));
    await fs.writeFile(path.join(dir, 'wide-font.html'), fixture('en', true, true, '"DejaVu Sans", Verdana, system-ui'));
    await fs.writeFile(path.join(dir, 'empty.html'), fixture('en', true, false));
    const runner = path.join(dir, 'index.html');
    await fs.writeFile(runner, '<!doctype html><script>const results=[];onmessage=e=>{results.push(e.data);'
      + 'document.body.dataset.results=results.join(";")};</script><body>'
      + frames.map(([lang, width]) => '<iframe width="' + width + '" height="800" src="' + lang + '.html"></iframe>').join(''));
    const { stdout } = await promisify(execFile)(chrome, [
      '--headless', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(dir, 'profile'),
      '--virtual-time-budget=3000', '--dump-dom', pathToFileURL(runner).href
    ], { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
    assert.equal(stdout.match(/data-results="([^"]+)"/)?.[1], frames.map(() => 'pass').join(';'));
  });
