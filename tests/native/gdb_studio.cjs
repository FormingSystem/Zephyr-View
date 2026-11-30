'use strict';

// Mouse-only acceptance of a built Zephyr application's automatic QEMU launch from Studio.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {_electron}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
const {observe,install}=require('./gdb_workbench.cjs');

async function until(read,label,timeout=30000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {
    const value=await read();
    if (value) return value;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error(label);
}

async function main() {
  const [work,project]=process.argv.slice(2);
  assert.ok(work && project,'Usage: node gdb_studio.cjs <isolated-run-directory> <built-Zephyr-application>');
  const profile=path.join(work,'user'),trace=await observe(work),evidence=process.env.ZEPHYR_DEBUG_EVIDENCE;
  const checkout=path.resolve(__dirname,'../../extension'),manifest=require(path.join(checkout,'package.json'));
  const vsix=process.env.ZEPHYR_DEBUG_VSIX;
  const tested=vsix ? await install(work,vsix,manifest) : await fs.realpath(checkout);
  await fs.mkdir(path.join(profile,'User'),{recursive:true});
  await fs.writeFile(path.join(profile,'User','settings.json'),JSON.stringify({'security.workspace.trust.enabled':false,
    'workbench.startupEditor':'none','workbench.secondarySideBar.defaultVisibility':'hidden','update.mode':'none',
    'extensions.autoCheckUpdates':false,'extensions.autoUpdate':false,'telemetry.telemetryLevel':'off'}));
  const app=await _electron.launch({executablePath:process.env.VSCODE_EXECUTABLE_PATH,
    env:{...process.env,VSCODE_SKIP_PRELAUNCH:'1'},args:['--new-window','--locale=en','--skip-welcome',
      '--disable-updates','--disable-workspace-trust','--user-data-dir='+profile,'--extensions-dir='+path.join(work,'extensions'),
      ...(vsix ? [] : ['--extensionDevelopmentPath='+checkout]),project]});
  const rows=async()=>(await fs.readFile(trace,'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
  const waitWire=(cb,label)=>until(async()=>cb(await rows()),label);
  let page;
  try {
    page=await app.firstWindow({timeout:60000});
    page.setDefaultTimeout(15000);
    const findFrame=selector=>until(async()=>{
      for(const frame of page.frames()) if(await frame.locator(selector).count().catch(()=>0)) return frame;
    },'Webview did not open: '+selector);
    const icon=page.locator('.activitybar [aria-label^="Zephyr" i]').first();
    await icon.waitFor({timeout:60000});await icon.click();
    const sidebar=await findFrame('#ide-tools');
    if (await sidebar.locator('#ide-tools').getAttribute('open')===null) await sidebar.locator('#ide-tools summary').click();
    await sidebar.locator('[data-action="studio"]').click();
    const studio=await findFrame('#project-studio .studio-debug');
    const start=studio.locator('.studio-debug-start');
    const action=op=>studio.locator('[data-debug="'+op+'"]');
    const show=async()=>{
      await studio.locator('.studio-debug').waitFor({state:'visible',timeout:3500});
    };
    async function startSession(){
      await show();const cursor=(await rows()).length;
      await start.click();
      const init=await waitWire(items=>items.slice(cursor).find(m=>m.type==='request' && m.command==='initialize'),'Missing native initialization');
      const session=init.session;
      const loaded=(await rows()).find(m=>m.session===session && m.extensionPath);
      assert.equal(loaded?.version,manifest.version);
      assert.equal(await fs.realpath(loaded.extensionPath),tested);
      const frame=await waitWire(items=>items.filter(m=>m.session===session && m.command==='stackTrace' && m.success)
        .flatMap(m=>m.body.stackFrames).find(f=>f.name==='main' && f.line>0),'No main source frame');
      const launch=(await rows()).find(m=>m.session===session && m.type==='request' && m.command==='launch');
      assert.equal(path.relative(path.dirname(launch.arguments.executable),path.join(project,'build','zephyr')),'');
      assert.equal(path.basename(launch.arguments.executable),'zephyr.elf');
      return {session,frame};
    }
    const first=await startSession();
    await show();await studio.locator('.studio-debug .studio-menu summary').click();await action('next').click();
    const step=await waitWire(items=>items.filter(m=>m.session===first.session && m.command==='stackTrace' && m.success)
      .flatMap(m=>m.body.stackFrames).find(f=>f.name==='main' && f.line!==first.frame.line),'Step did not move to a different application source line');
    await show();await studio.locator('.studio-inspector summary').click();
    await waitWire(items=>items.find(m=>m.session===first.session && m.command==='variables' && m.success),'Inspector did not read the live scope');
    if(evidence) {await fs.mkdir(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,'studio-arm-step.png')});}
    await studio.locator('.studio-inspector summary').click();
    const resumeCursor=(await rows()).length;
    await action('continue').click();
    await waitWire(items=>items.slice(resumeCursor).find(m=>m.session===first.session && m.event==='continued'),'Missing continued event');
    const stopCursor=(await rows()).length;
    await action('stop').click();
    await waitWire(items=>items.find(m=>m.session===first.session && m.event==='terminated'),'First session did not terminate');
    const shutdown=(await rows()).slice(stopCursor).filter(m=>m.session===first.session && m.type==='event');
    const halt=shutdown.findIndex(m=>m.event==='stopped' && m.body.reason==='pause');
    assert.ok(halt>=0 && halt<shutdown.findIndex(m=>m.event==='terminated'),'Expected CPU halt before end of session');
    const second=await startSession();assert.notEqual(second.session,first.session);
    await show();await action('stop').click();
    await waitWire(items=>items.find(m=>m.session===second.session && m.event==='terminated'),'Second session did not terminate');
    await start.waitFor({state:'visible'});
    const report={test:'Programming Studio automatic QEMU debugger',extensionVersion:manifest.version,installedVsix:Boolean(vsix),application:path.basename(project),source:path.basename(step.source.path),
      originalLine:first.frame.line,steppedLine:step.line,stoppedSessions:2,restarted:true};
    if(evidence)await fs.writeFile(path.join(evidence,'studio-arm.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report));
  } catch(error) {
    if (page) {
      console.error((await page.locator('body').innerText().catch(()=>'')).slice(-3000));
      for(const f of page.frames()) if(f.url().includes('/fake.html')) console.error((await f.locator('body').innerText().catch(()=>'')).slice(0,600));
      console.error('DAP events:',(await rows()).map(m=>m.event || m.command).slice(-35));
    }
    throw error;
  } finally {await app.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
