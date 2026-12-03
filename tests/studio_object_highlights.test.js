'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {studio_project_flow}=require('../extension/studio_project_flow');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {index_object_file,link_project_objects}=require('../extension/source_object_index');

test('an indexed selection paints the paired editor, separates two uses on one line and clears stale source',async t=>{
  const uri={scheme:'file',path:'/app/main.c',toString:()=> 'file:///app/main.c'};
  const lines=['static int value;','int work(void){ value = value + 1; return value; }',
    'int other(int value){ return value; }'];
  const text=lines.join('\n'),doc={uri,lineCount:lines.length,version:1,lineAt:i=>({text:lines[i]}),getText:()=>lines.join('\n')};
  const file={uri,path:'main.c',digest:createHash('sha256').update(text).digest('hex'),graph:inspect_buffer('main.c',text).graph};
  file.object_index=index_object_file(text,file.graph,'main.c');
  const obj=link_project_objects([file],[]).find(o=>o.name==='value' && !o.detailOnly);
  const use=obj.uses.findIndex(u=>u.role==='read'),pos=lines[1].indexOf('value +');
  assert.ok(use>=0);
  const decorations=[],opens=[],editor={document:doc,setDecorations:(style,items)=>{style.current=items;}};
  const events={};const listen=key=>fn=>{events[key]=fn;return {dispose(){delete events[key];}};};
  const window={visibleTextEditors:[editor],onDidChangeVisibleTextEditors:listen('visible'),
    createTextEditorDecorationType(options){const s={options,dispose(){this.closed=true;}};decorations.push(s);return s;}};
  const api={Range:class {constructor(...coords){this.coords=coords;}},ThemeColor:class {},OverviewRulerLane:{Right:4},window,
    workspace:{isTrusted:true,onDidChangeTextDocument:listen('edit'),openTextDocument:async()=>doc}};
  const file_by_uri=new Map([[uri.toString(),file]]);
  const flow=Object.assign(Object.create(studio_project_flow.prototype),{api,by_object:new Map([[obj.key,obj]]),
    serial:1,revision:1,file_by_uri,sources:{catalog:{authorized:async()=>true},native:{owns:e=>e===editor},
      reveal_document:async(d,_line,_edit,_col,selection)=>{opens.push(selection);return true;}}});
  t.after(()=>flow.highlights?.dispose());
  const message={trace:true,revision:1,key:obj.key};
  await flow.object_location({...message,use});
  assert.deepEqual(opens[0].coords,[1,pos,1,pos+5]);
  const {styles}=flow.highlights,coords=style=>styles[style].current.map(r=>r.coords);
  assert.deepEqual(coords('line'),[opens[0].coords]);
  assert.deepEqual(coords('current'),[opens[0].coords]);
  assert.equal(coords('read').length,2);assert.equal(coords('write').length,1);
  assert.ok(coords('read').every(range=>range[0]===1),'the parameter in other() is independent');
  await flow.object_location({...message,op:'objectFocus'});
  assert.equal(opens.length,1);assert.deepEqual(coords('current'),[[0,11,0,16]]);
  await flow.object_location({...message,site:826});assert.equal(opens.length,1);
  const blocked='file:///app/excluded.c';
  flow.by_object.set('excluded',{name:'excluded',key:'excluded',uri:blocked,uses:[]});
  await flow.object_location({...message,key:'excluded'});
  assert.ok(decorations.every(s=>!s.current.length),'a missing definition must not leave the previous object highlighted');
  await flow.object_location({...message,op:'objectFocus'});
  lines.unshift('// source has moved');doc.version++;events.edit({document:doc,contentChanges:[{}]});
  assert.ok(decorations.every(s=>!s.current.length));
  flow.clear_object_trace();assert.ok(decorations.every(s=>!s.current.length));
});
