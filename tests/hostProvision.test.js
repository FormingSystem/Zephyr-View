'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

function fixture(t) {
  const file = require.resolve('../extension/hostProvision');
  const state = {downloads:[],opened:[],messages:[],manager:undefined};
  const vscode = {
    env:{language:'en',openExternal:uri=>state.opened.push(uri)},
    Uri:{file:fsPath=>({fsPath,scheme:'file'})},ProgressLocation:{Notification:15},
    window:{
      showQuickPick:async items=>items.find(item=>item.id==='3.14'),
      showInformationMessage:async text=>{state.messages.push(text);return state.choice;},
      withProgress:async(_,callback)=>callback({report(){}},{onCancellationRequested:()=>({dispose(){}})})
    }
  };
  const mocks={
    vscode,
    './fileDialogs':{saveFileAs:async({defaultUri})=>state.cancel?undefined:defaultUri},
    './hostExecutables':{findProgram:async()=>state.manager},
    './environment':{programs:['cmake','python']},
    './windowsHostPaths':{readHostPaths:async()=>({})},
    './downloadFile':{downloadFile:async(asset,dest)=>state.downloads.push({asset,dest})}
  };
  const load=Module._load;
  Module._load=function(name,...args){return mocks[name]||load.call(this,name,...args);};
  delete require.cache[file];
  t.after(()=>{Module._load=load;delete require.cache[file];});
  return Object.assign(state,require(file));
}

test('a mismatched portable package never reaches an installer or deletes the original',async t=>{
  const host=fixture(t);
  const fsPath=await fs.mkdtemp(path.join(os.tmpdir(),'provision-'));
  t.after(()=>fs.rm(fsPath,{recursive:true,force:true}));
  const archive=path.join(fsPath,'ninja.zip');
  await fs.writeFile(archive,'not a package');
  const context={globalStorageUri:{scheme:'file',fsPath}};
  await assert.rejects(host.installDownload(context,'ninja',undefined,()=>true,assert.fail,archive),/SHA-256/);
  assert.deepEqual(await fs.readdir(fsPath),['ninja.zip']);
  assert.equal(await fs.readFile(archive,'utf8'),'not a package');
});

test('a click downloads the package without navigating and cancel leaves no transfer',async t=>{
  const host=fixture(t);
  await host.saveDownload({},'cmake',()=>true);
  assert.equal(host.downloads.length,1);
  assert.ok(host.downloads[0].dest.endsWith(host.downloads[0].asset.filename));
  assert.match(host.messages[0],/SHA-256/);
  host.cancel=true;
  await host.saveDownload({},'cmake',()=>true);
  assert.equal(host.downloads.length,1);
  assert.deepEqual(host.opened,[]);
});

test('WinGet acquisition and explicit Python series are independent of an existing interpreter',
  {skip:process.platform!=='win32'},async t=>{
    const host=fixture(t);
    assert.ok((await host.hostState({})).hostDownloads.winget);
    await host.saveDownload({},'winget',()=>true);
    assert.match(host.downloads[0].dest,/\.msixbundle$/);
    assert.deepEqual(host.opened,[]);
    host.manager='C:\\Apps\\winget.exe';
    const state=await host.hostState({pythonMinimum:'3.14'});
    assert.equal(state.hostManager.file,host.manager);
    assert.equal(state.hostDownloads.winget,undefined);
    assert.match(state.hostDownloads.python.version,/^3\.14\./);
    await host.saveDownload({pythonMinimum:'3.12'},'python',()=>true);
    assert.match(host.downloads[1].asset.version,/^3\.14\./);
  });
