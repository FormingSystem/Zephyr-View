'use strict';

// Called by gdb_adapter.py --workbench with an isolated profile and a real linked ARM image.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

async function observe(work) {
  const folder = path.join(work, 'extensions','tests.dap-observer-1.0.0');
  await fs.mkdir(folder, {recursive:true});
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({
    name:'dap-observer', publisher:'tests', version:'1.0.0', engines:{vscode:'^1.85.0'}, main:'./observer.cjs',activationEvents:['*']
  }));
  const trace = path.join(work,'dap.log');
  await fs.writeFile(path.join(folder,'observer.cjs'),[
    "const fs=require('node:fs'),vscode=require('vscode');",
    "const log=m=>fs.appendFileSync("+JSON.stringify(trace)+",JSON.stringify(m)+'\\n');",
    "exports.activate=ctx=>{ctx.subscriptions.push(vscode.debug.registerDebugAdapterTrackerFactory('zephyr-gdb',{",
    "createDebugAdapterTracker:s=>{ const record=m=>log({...m,session:s.id}),extension=vscode.extensions.getExtension('zephyr-workbench-preview.zephyr-workbench-preview');",
    "record({extensionPath:extension.extensionPath,version:extension.packageJSON.version});return {onWillReceiveMessage:record,onDidSendMessage:record,onExit:(code,signal)=>record({code,signal})} } }));log('ready')};"
  ].join('\n'));
  return trace;
}

async function install(work, vsix, checkout) {
  const {resolveCliPathFromVSCodeExecutablePath} = require('@vscode/test-electron');
  const cli = resolveCliPathFromVSCodeExecutablePath(process.env.VSCODE_EXECUTABLE_PATH);
  await fs.copyFile(vsix,path.join(work, 'workbench.vsix'));
  const args = ['--extensions-dir=extensions','--user-data-dir=user','--install-extension','workbench.vsix'];
  if(process.platform==='win32') {
    execFileSync(process.env.ComSpec,['/d','/v:off','/s','/c','""%ZEPHYR_TEST_CLI%" '+args.join(' ')+'"'],{
      cwd:work,env:{...process.env,ZEPHYR_TEST_CLI:cli},stdio:'pipe',windowsHide:true,windowsVerbatimArguments:true
    });
  } else {
    execFileSync(cli,args,{cwd:work});
  }
  const records=JSON.parse(await fs.readFile(path.join(work,'extensions/extensions.json'), 'utf8'));
  const installed=records.find(row=>row.identifier.id===checkout.publisher+'.'+checkout.name);
  assert.equal(installed?.version,checkout.version,'Official CLI did not install the expected version');
  return fs.realpath(path.join(work,'extensions',installed.relativeLocation));
}

async function main() {
  const [work, configFile, source] = process.argv.slice(2);
  const config = JSON.parse(await fs.readFile(configFile, 'utf8'));
  const project = path.join(work, 'workspace');
  const profile = path.join(work, 'user');
  const evidence = process.env.ZEPHYR_DEBUG_EVIDENCE;
  const trace = await observe(work);
  const checkout=path.resolve(__dirname, '../../extension');
  const manifest=JSON.parse(await fs.readFile(path.join(checkout,'package.json'),'utf8'));
  const vsix=process.env.ZEPHYR_DEBUG_VSIX;
  await fs.mkdir(path.join(project, '.vscode'), { recursive: true });
  await fs.mkdir(path.join(profile, 'User'), { recursive: true });
  await fs.writeFile(path.join(project, '.vscode', 'launch.json'),
    JSON.stringify({ version:'0.2.0', configurations:[config] }));
  await fs.writeFile(path.join(profile, 'User', 'settings.json'), JSON.stringify({
    'security.workspace.trust.enabled':false, 'update.mode':'none', 'extensions.autoUpdate':false,
    'telemetry.telemetryLevel':'off', 'workbench.startupEditor':'none', 'debug.toolBarLocation':'floating',
    'workbench.secondarySideBar.defaultVisibility':'hidden'
  }));
  const tested=vsix ? await install(work,vsix,manifest) : await fs.realpath(checkout);
  const sourceArgs=vsix ? [] : ['--extensionDevelopmentPath='+checkout];
  const app = await _electron.launch({
    executablePath:process.env.VSCODE_EXECUTABLE_PATH, env:{...process.env, VSCODE_SKIP_PRELAUNCH:'1'},
    args:['--new-window','--locale=en','--skip-welcome','--disable-updates','--disable-workspace-trust',
      '--user-data-dir='+profile, '--extensions-dir='+path.join(work, 'extensions'),
      ...sourceArgs, project]
  });
  try {
    const page = await app.firstWindow({ timeout:60000 });
    page.setDefaultTimeout(18000);
    const click = async (scope, name) => {
      await scope.locator('[aria-label^="' + name + '" i]:visible, [title^="' + name + '" i]:visible').first().click();
    };
    const toolbar = page.locator('.debug-toolbar:visible');
    const wire = async () => (await fs.readFile(trace, 'utf8').catch(()=>'')).trim().split('\n')
      .filter(Boolean).map(row=>JSON.parse(row));
    async function waitWire(extract, message) {
      const until = Date.now()+18000;
      while (Date.now()<until) {
        const result = extract(await wire());
        if (result) return result;
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw Error(message);
    }
    const start = async () => {
      const cursor=(await wire()).length;
      await click(page.locator('.sidebar'), 'Start Debugging');
      return waitWire(rows=>rows.slice(cursor).find(m=>m.command==='initialize')?.session, 'Missing new DAP session');
    };
    const frame = async (session, line) => {
      await waitWire(rows=>rows.some(m=>m.session===session && m.type==='response' && m.command==='stackTrace' &&
        m.body?.stackFrames?.some(f=>f.name==='main' && f.line===line && path.basename(f.source?.path || '')===path.basename(source))),
      'Current session did not report ARM source line '+line);
      await page.waitForFunction(({file, line}) => {
        for (const el of document.querySelectorAll('.monaco-list-row')) {
          const label = el.getAttribute('aria-label') || '';
          const text = label + ' ' + el.innerText;
          if (text.includes(file) && /\bmain\b/.test(text) && new RegExp('\\b' + line + '(?::1)?\\b').test(text)) return true;
        }
        return false;
      }, {file:path.basename(source), line}, {timeout:20000});
    };
    const lines = (await fs.readFile(source, 'utf8')).split(/\r?\n/);
    const initial = lines.findIndex(line => line.trim() === 'observed = 0;') + 1;
    const stepped = lines.findIndex(line => line.trim() === 'gate = 0;') + 1;
    assert.ok(initial && stepped);
    await click(page, 'Run and Debug');
    await waitWire(rows=>rows.includes('ready'),'The read-only DAP observer did not activate');
    const first=await start();
    await frame(first, initial);
    await click(toolbar, 'Step Over');
    await frame(first, stepped);
    if (evidence) {
      await fs.mkdir(evidence, {recursive:true});
      await page.screenshot({path:path.join(evidence, 'vscode-arm-step.png')});
    }
    await click(toolbar, 'Stop');
    await toolbar.waitFor({state:'hidden'});
    const second=await start();
    await frame(second, initial);
    await click(toolbar, 'Continue');
    await toolbar.locator('[aria-label^="Pause" i]:visible').waitFor();
    await click(toolbar, 'Stop');
    await toolbar.waitFor({state:'hidden'});
    const third=await start();
    await frame(third, initial);
    await click(toolbar, 'Stop');
    await toolbar.waitFor({state:'hidden'});
    assert.equal(new Set([first, second, third]).size, 3);
    const packets = await waitWire(rows=>rows.filter(m=>m.event==='terminated').length===3 && rows, 'Incomplete shutdown');
    const stopped = packets.filter(m => m.event === 'stopped').map(m => m.body.reason);
    assert.ok(stopped.includes('pause') && stopped.includes('step'), 'Missing core halt or single-step event');
    assert.equal(packets.filter(m => m.event === 'terminated').length, 3);
    for (const session of [first, second, third]) {
      const debugExtension=packets.find(m=>m.session===session && m.extensionPath);
      assert.equal(await fs.realpath(debugExtension.extensionPath), tested);
      assert.equal(debugExtension.version, manifest.version);
    }
    if (evidence) {
      const result = {test:'VS Code Run and Debug toolbar with real ARM firmware',
        installation:vsix ? path.basename(vsix) : 'development checkout', version:manifest.version,
        source:path.basename(source), initialLine:initial, steppedLine:stepped, terminatedSessions:3, stopReasons:stopped};
      await fs.writeFile(path.join(evidence,'vscode-arm.json'),JSON.stringify(result,null,2)+'\n');
    }
    console.log('Workbench: mouse start, step to confirmed source line, stop, run/stop and relaunch passed');
  } catch (error) {
    const page = app.windows()[0];
    if (page) {
      const detail = await page.locator('body').innerText({timeout:2000}).catch(()=> '');
      console.error(detail.slice(-4000));
      console.error('Adapter trace:',(await fs.readFile(trace, 'utf8').catch(()=> '')).slice(-6000));
    }
    throw error;
  } finally {
    await app.close();
  }
}

if (require.main===module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports={observe,install};
