'use strict';

const assert=require('node:assert/strict');
const Module=require('node:module');
const {test}=require('node:test');
const {has_cpp_service}=require('../extension/studio_language_service');

function event() {
  const listeners=new Set();
  const subscribe=listener=>{
    listeners.add(listener);
    return {dispose:()=>listeners.delete(listener)};
  };
  subscribe.fire=value=>[...listeners].forEach(listener=>listener(value));
  subscribe.size=()=>listeners.size;
  return subscribe;
}

function services() {
  const enabled=new Set(),engines=new Map();
  const extensions={onDidChange:event(),getExtension:id=>enabled.has(id)?{isActive:false}:undefined};
  const workspace={isTrusted:true,onDidChangeConfiguration:event(),getConfiguration:(section,uri)=>{
    assert.equal(section,'C_Cpp');
    return {get:(key,fallback)=>{
      assert.equal(key,'intelliSenseEngine');
      return engines.get(uri) ?? fallback;
    }};
  }};
  return {api:{extensions,workspace},enabled,engines};
}

test('the editor service check uses the folder engine and allows lazy extension activation',()=>{
  const {api,enabled,engines}=services();
  assert.equal(has_cpp_service(api,'a'),false);
  enabled.add('ms-vscode.cpptools');
  engines.set('a','disabled');
  assert.equal(has_cpp_service(api,'a'),false);
  assert.equal(has_cpp_service(api,'b'),true);
  engines.set('b','Default');
  assert.equal(has_cpp_service(api,'b'),true);
  enabled.add('llvm-vs-code-extensions.vscode-clangd');
  assert.equal(has_cpp_service(api,'a'),true);
  enabled.delete('ms-vscode.cpptools');
  assert.equal(has_cpp_service(api,'b'),true);
});

test('Studio follows service changes without enabling extensions or altering settings',async ()=>{
  const {api,enabled,engines}=services(),sent=[],commands=[];
  const webview={onDidReceiveMessage:event(),asWebviewUri:uri=>uri,postMessage:async message=>sent.push(message)};
  const panel={webview,visible:true,onDidChangeViewState:event(),onDidDispose:event()};
  api.env={language:'zh-cn'};
  api.ViewColumn={Active:1};
  api.Uri={joinPath:(...parts)=>parts.join('/')};
  api.commands={executeCommand:(...args)=>commands.push(args)};
  api.window={createWebviewPanel:()=>panel,onDidChangeActiveTextEditor:event(),onDidChangeTextEditorSelection:event()};
  const loader=Module._load;
  let Studio;
  try {
    Module._load=function(name,...args){return name==='vscode'?api:loader.call(this,name,...args);};
    Studio=require('../extension/studio_application_panel').studio_application_panel;
  } finally {Module._load=loader;}
  const uri={scheme:'file',path:'/ws',toString:()=>'file:///ws'};
  const studio=new Studio(api,{folder:{uri,name:'ws'},application:uri,target:{},root:'media',closed(){}});
  const states=()=>sent.filter(m=>m.type==='projectLanguageService').map(m=>m.available);
  const changed=api.extensions.onDidChange,configured=api.workspace.onDidChangeConfiguration;
  changed.fire();
  assert.deepEqual(sent,[]);
  await studio.handle({action:'ready'});
  assert.deepEqual(states(),[false]);
  for (const op of ['findCppTools','findClangd','findOther']) {
    await studio.handle({action:'projectStudio',op,id:'unknown'});
  }
  assert.deepEqual(commands,[
    ['workbench.extensions.search','@id:ms-vscode.cpptools'],
    ['workbench.extensions.search','@id:llvm-vs-code-extensions.vscode-clangd']
  ]);
  enabled.add('ms-vscode.cpptools');
  changed.fire();changed.fire();
  engines.set(uri,'disabled');
  configured.fire({affectsConfiguration:()=>false});
  assert.deepEqual(states(),[false,true]);
  configured.fire({affectsConfiguration:(key,scope)=>key==='C_Cpp.intelliSenseEngine' && scope===uri});
  assert.deepEqual(states(),[false,true,false]);
  panel.visible=false;
  enabled.add('llvm-vs-code-extensions.vscode-clangd');
  changed.fire();
  assert.deepEqual(states(),[false,true,false]);
  panel.visible=true;
  panel.onDidChangeViewState.fire();
  assert.deepEqual(states(),[false,true,false,true]);
  await studio.handle({action:'ready'});
  assert.deepEqual(states(),[false,true,false,true,true]);
  panel.onDidDispose.fire();
  assert.equal(changed.size(),0);
  assert.equal(configured.size(),0);
});
