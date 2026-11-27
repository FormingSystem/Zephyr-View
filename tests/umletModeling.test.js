'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {require_canvas_editor,open_canvas}=require('../extension/umletModeling');
const en=(_zh,text)=>text;

test('the graphical editor uses the UMLet custom view for the given URI',async()=>{
  const uri={path:'/app/board.uxf'},calls=[];
  const vscode={extensions:{getExtension:id=>id==='theumletteam.umlet'},
    commands:{executeCommand:async(...args)=>calls.push(args)}};
  await require_canvas_editor(vscode,en);
  await open_canvas(vscode,uri);
  assert.deepEqual(calls,[['vscode.openWith',uri,'uxfCustoms.umletEditor']]);
});

test('only an affirmative choice opens Marketplace details for a missing UMLet provider',async()=>{
  for (const view_details of [false,true]) {
    const calls=[];
    const vscode={extensions:{getExtension:()=>undefined},window:{showInformationMessage:async(_,choice)=>view_details?choice:undefined},
      commands:{executeCommand:async(...args)=>calls.push(args)}};
    await assert.rejects(require_canvas_editor(vscode,en),/requires UMLet/);
    assert.deepEqual(calls,view_details?[['extension.open','theumletteam.umlet']]:[]);
  }
});
