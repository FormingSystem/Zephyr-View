'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const vscode=require('vscode');

const wait=ms=>new Promise(done=>setTimeout(done,ms));
async function until(read,detail,timeout=18000){
  const end=Date.now()+timeout;
  while(Date.now()<end){const result=read();if(result)return result;await wait(70);}
  throw Error(detail);
}

async function verify_window(uri) {
  const extension=vscode.extensions.getExtension('zephyr-workbench-preview.zephyr-workbench-preview');
  const {ProgramStudioWindow}=require(path.join(extension.extensionPath,extension.packageJSON.main)).programStudioWindow;
  const window_action=new ProgramStudioWindow('zephyrWorkbench.visualProgram');
  const groups=()=>vscode.window.tabGroups.all;
  const studio=()=>groups().find(group=>group.tabs.some(tab=>tab.input instanceof vscode.TabInputCustom && tab.input.uri.toString()===uri.toString()));
  await vscode.commands.executeCommand('vscode.openWith',uri,'zephyrWorkbench.visualProgram',{preview:false});
  const home=await until(studio,'Design did not open');
  await window_action.open(uri.toString(),()=>window_action.show(uri));
  const floating=await until(()=>{const g=studio();return g!==home && g;},'Design did not move to an auxiliary editor window');
  const count=groups().length;
  await window_action.open(uri.toString(),()=>window_action.show(uri));
  await wait(200);
  assert.equal(studio(),floating,'The studio should reveal the same floating group');
  assert.equal(groups().length,count,'Opening the studio twice should reuse the same window');
  await vscode.window.tabGroups.close(floating.tabs.filter(t=>t.input?.uri?.toString()===uri.toString()));
  await verify_project_studio(extension,uri);
}

/** Exercise the normal registered project command against a selected, exported application. */
async function verify_project_studio(extension,design) {
  const {target}=await extension.activate(),folder=target.folder();
  const app=vscode.Uri.joinPath(design,'..'),source=vscode.Uri.joinPath(app,'src','main.c');
  const key='buildSetup.app:'+folder.uri.toString(),state=target.context.workspaceState,old=state.get(key);
  const tabs=()=>vscode.window.tabGroups.all.flatMap(group=>group.tabs);
  const panels=()=>tabs().filter(tab=>tab.input instanceof vscode.TabInputWebview &&
    tab.input.viewType.endsWith('zephyrWorkbench.projectStudio'));
  try {
    await state.update(key,app.fsPath);
    await vscode.commands.executeCommand('zephyrWorkbench.openProgrammingStudio');
    const panel=await until(()=>panels()[0],'Expected the selected application to open as a project panel');
    const editor=await until(()=>vscode.window.visibleTextEditors.find(item=>item.document.uri.toString()===source.toString() &&
      item.viewColumn!==panel.group.viewColumn),'Expected native C source beside the project flow',30000);
    assert.equal(editor.document.languageId,'c');
    await vscode.commands.executeCommand('zephyrWorkbench.openProgrammingStudio',source);
    assert.equal(panels().length,1,'Reopening the same application should reuse the flow panel');
    assert.ok(!tabs().some(tab=>tab.input instanceof vscode.TabInputCustom && tab.input.uri.scheme==='untitled'),
      'Opening an existing application must not create an untitled design');
  } finally {
    await state.update(key,old);
    if (panels().length) await vscode.window.tabGroups.close(panels());
  }
}

async function verify_adapter(extension,folder) {
  const fs=require('node:fs/promises');
  const host=require(path.join(extension.extensionPath,extension.packageJSON.main));
  const {ThreadDebug}=host.threadDebug;
  const {ProgramDebugControls}=host.programDebugControls;
  const file=path.join(folder.uri.fsPath,'studio-debug-fixture.js');
  await fs.writeFile(file,"const input = 1;\nlet value = input + 2;\ndebugger;\nvalue += 1;\nsetInterval(() => value++, 250);\n");
  const runtime=new ThreadDebug(vscode.debug);
  let state,located;
  const name='Studio adapter acceptance';
  const controls=new ProgramDebugControls({runtime,folder,send:s=>{state=s;},showFrame:frame=>{located=frame;},
    report:message=>console.log('Adapter:',message),launch:scope=>vscode.debug.startDebugging(scope,{
      type:'pwa-node',request:'launch',name,program:file,console:'internalConsole',skipFiles:['<node_internals>/**']
    })});
  try {
    assert.equal(await controls.handle({op:'start'}),true);
    const stopped=await until(()=>runtime.matching(folder).find(r=>r.phase==='stopped'),'Expected a real adapter to stop in the Node test application',30000);
    if(runtime.current(folder)!==stopped)await controls.handle({op:'session',id:stopped.session.id,token:state.token});
    await until(()=>state?.frame?.path===file && state.frame.line===3,'Expected the debugger statement frame');
    await controls.handle({op:'frame',token:state.token});
    assert.equal(located.line,3);
    await controls.handle({op:'next',token:state.token});
    await until(()=>state?.frame?.path===file && state.frame.line===4,'Single step did not advance to the next source line');
    await controls.handle({op:'continue',token:state.token});
    await until(()=>state.phase==='running','Continue did not resume the test session');
    await controls.handle({op:'pause',token:state.token});
    await until(()=>state.phase==='stopped','Pause did not suspend the test session');
    await controls.handle({op:'stop',token:state.token});
    await until(()=>!runtime.matching(folder).length,'Stop did not finish the test session');
  } finally {
    controls.dispose();
    for(const record of runtime.matching(folder)) await vscode.debug.stopDebugging(record.session);
    runtime.dispose();
  }
}

module.exports={verify_window,verify_adapter};
