'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {register_uml_modeling}=require('../extension/umlModeling');
const {preview_model}=require('../extension/plantumlPreview');
const en=(_zh,text)=>text;
const uri=path=>({scheme:'file',path,fsPath:path,toString:()=>'file://'+path});

function test_panel() {
  const listeners=[], messages=[];
  const panel={messages,viewColumn:1,visible:true,reveals:0,
    reveal(){this.reveals++;},
    onDidChangeViewState(fn){panel.change_visibility=async visible=>{panel.visible=visible;await fn();};},
    onDidDispose(fn){listeners.push(fn);},
    dispose(){listeners.forEach(fn=>fn());},
    webview:{
      cspSource:'vscode-resource:',asWebviewUri:source=>source,
      onDidReceiveMessage(fn){panel.receive=fn;},
      postMessage:async message=>messages.push(message)
    }
  };
  return panel;
}

function fixture() {
  const calls=[],panels=[],registered=new Map(),folder=uri('/app'),file=uri('/app/sequence.puml');
  const workspace={isTrusted:true,fs:{stat:async()=>({type:2})},openTextDocument:async uri=>({uri}),
    getConfiguration:()=>({get:()=> 'Local'})};
  const window={
    createWebviewPanel(type,title,column,options){
      assert.equal(type,'zephyrWorkbench.umlModeling');
      assert.ok(options.retainContextWhenHidden);
      const panel=test_panel();panels.push(panel);return panel;
    },
    showTextDocument:async document=>window.activeTextEditor={document}
  };
  const vscode={window,workspace,env:{language:'en'},ViewColumn:{Active:1},FileType:{Directory:2},
    Uri:{joinPath:(base,...parts)=>uri([base.path,...parts].join('/'))},
    extensions:{getExtension:()=>undefined},commands:{executeCommand:async(...args)=>calls.push(args)}};
  const context={extensionUri:uri('/extension'),subscriptions:[]};
  register_uml_modeling(vscode,(name,fn)=>registered.set(name,fn),{folder:()=>({uri:folder})},context);
  return {vscode,workspace,window,calls,folder,file,panels,show:registered.get('umlModeling')};
}

test('both UML entry routes reveal the same form with unfiltered clickable templates',async()=>{
  const h=fixture();
  h.show();h.show(h.folder);
  assert.equal(h.panels.length,1);
  const [panel]=h.panels;
  assert.equal(panel.reveals,1);
  await panel.receive({action:'ready'});
  const [context]=panel.messages;
  assert.equal(context.type,'context');
  assert.equal(context.templates.length,14);
  assert.equal(context.templates.find(item=>item.id==='sequence').alias,'时序图');
  assert.equal(context.folder,'/app');
  assert.match(panel.webview.html,/umlModelingForm\.js/);
  h.show(uri('/another-project'));
  assert.equal(h.panels.length,2);
  panel.dispose();h.show();assert.equal(h.panels.length,3);
});

test('UML source actions use the form workspace and refuse unavailable or invalid analysis',async()=>{
  const h=fixture();h.show(h.folder);
  const panel=h.panels[0];
  await panel.receive({action:'analyzeSource',kind:'activity'});
  await panel.receive({action:'analyzeSource',kind:'communication'});
  assert.deepEqual(h.calls,['activity','communication'].map(sourceUml=>['zephyrWorkbench.openProgrammingStudio',h.folder,{sourceUml}]));
  await panel.receive({action:'analyzeSource',kind:'invented'});
  assert.equal(panel.messages.at(-1).ok,false);
  h.workspace.isTrusted=false;
  await panel.receive({action:'analyzeSource',kind:'activity'});
  assert.match(panel.messages.at(-1).message,/Trust/);
  assert.equal(h.calls.length,2);
});

test('a UML conflict can open only the original URI once, even across a panel visibility change',async()=>{
  const h=fixture();h.show();
  const [panel]=h.panels;
  h.vscode.FileType.File=1;
  h.workspace.fs.stat=async file=>({type:file.path===h.file.path?1:2});
  let finish;
  const started=new Promise(resolve=>{
    h.workspace.fs.readDirectory=()=>new Promise(done=>{finish=done;resolve();});
  });
  const pending=panel.receive({action:'create',folder:'',name:'sequence',template:'sequence'});
  await started;
  await panel.change_visibility(false);await panel.change_visibility(true);
  assert.equal(panel.messages.length,0,'do not deliver a partial result before the suggestion is ready');
  finish([['sequence.puml',1]]);
  await pending;
  assert.deepEqual(panel.messages.at(-1).conflict,{suggestion:'sequence-2.puml',canOpen:true});
  assert.equal(h.window.activeTextEditor,undefined);
  await panel.receive({action:'openConflict',name:'wrong.puml',folder:'/other'});
  assert.equal(h.window.activeTextEditor.document.uri.path,h.file.path);
  assert.ok(panel.messages.at(-1).ok);
  h.window.activeTextEditor=undefined;
  await panel.receive({action:'openConflict'});
  assert.equal(h.window.activeTextEditor,undefined);
  assert.equal(panel.messages.at(-1).ok,false);
});

test('canceling the native open dialog leaves the form available for another action',async()=>{
  const h=fixture();h.show();
  let dialogs=0;
  h.window.showOpenDialog=async options=>{dialogs++;assert.equal(options.canSelectFiles,true);return undefined;};
  const [panel]=h.panels;
  await panel.receive({action:'open',folder:''});
  assert.equal(dialogs,1);
  assert.deepEqual(panel.messages,[{type:'result',ok:true,message:''}]);
  await panel.receive({action:'ready'});assert.equal(panel.messages.at(-1).type,'context');
});

test('an outstanding folder dialog cannot open twice or deliver its result to a reopened form',async()=>{
  const h=fixture();h.show();
  const [first]=h.panels;
  let finish;
  const started=new Promise(ready=>{
    h.window.showOpenDialog=options=>{
      assert.ok(options.canSelectFolders && !options.canSelectFiles);
      assert.equal(finish,undefined);
      return new Promise(resolve=>{finish=resolve;ready();});
    };
  });
  const pending=first.receive({action:'browseFolder',folder:''});
  await started;
  await first.receive({action:'browseFolder',folder:''});
  first.dispose();h.show();
  finish([uri('/diagrams')]);await pending;
  assert.deepEqual(first.messages,[]);
  assert.deepEqual(h.panels[1].messages,[]);
});

test('returning from the file editor delivers the pending result once and permits another action',async()=>{
  const h=fixture();h.show();
  const [panel]=h.panels;
  h.window.showOpenDialog=async()=>[h.file];
  h.window.showTextDocument=async()=>panel.change_visibility(false);
  await panel.receive({action:'open',folder:''});
  assert.deepEqual(panel.messages,[]);
  await panel.change_visibility(true);
  assert.match(panel.messages[0].message,/sequence\.puml/);
  await panel.change_visibility(true);assert.equal(panel.messages.length,1);
  h.window.showOpenDialog=async()=>undefined;
  await panel.receive({action:'open',folder:''});assert.equal(panel.messages.length,2);
});

test('preview offers provider details when absent; remote preview requires explicit choice on the same document',async()=>{
  const h=fixture();
  h.window.showInformationMessage=async(_,...actions)=>actions[0];
  await preview_model(h.vscode,h.file,en);
  assert.deepEqual(h.calls.splice(0),[['extension.open','jebbs.plantuml']]);
  h.vscode.extensions.getExtension=()=>({});
  h.workspace.getConfiguration=()=>({get:()=> 'PlantUMLServer'});
  h.window.showInformationMessage=async()=>undefined;
  await preview_model(h.vscode,h.file,en);assert.deepEqual(h.calls,[]);
  h.window.showInformationMessage=async(_,...actions)=>actions[0];
  await preview_model(h.vscode,h.file,en);assert.deepEqual(h.calls.splice(0),[['plantuml.preview']]);
  h.window.showInformationMessage=async(_,...actions)=>{h.window.activeTextEditor=undefined;return actions[0];};
  await preview_model(h.vscode,h.file,en);assert.deepEqual(h.calls,[]);
});
