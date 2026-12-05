'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const {studio_designer_source}=require('../extension/studioDesignerSource');

/** Exercise the production designer's message listener and source tools from visible controls. */
async function exercise(attached) {
  const q=s=>document.querySelector(s),pane=()=>q('.vp-code');
  const check=(ok,why)=>{if(!ok) throw Error(why);};
  const by_text=name=>[...pane().querySelectorAll('button')].find(b=>b.textContent===name && !b.hidden);
  const post=data=>window.dispatchEvent(new MessageEvent('message',{data}));
  const last=()=>window.sent.at(-1);
  const input=(box,value)=>{box.value=value;box.dispatchEvent(new Event('input',{bubbles:true}));};
  const graph=ZephyrProgramModel.starter();
  const show=(g,version)=>post({type:'document',graph:g,version,attached,trusted:true});
  post({type:'invalid',version:0,message:'Invalid JSON near line 3'});
  const repair=q('.design-repair');
  check(!repair.hidden && repair.textContent.includes('Invalid JSON near line 3') && q('#designer').inert && q('[data-command=export]').disabled,
    'an invalid document opens with its source error and a repair action');
  repair.querySelector('button').click();
  check(last().action==='text' && last().version===0,'open the actual design JSON using the adjacent repair action');
  show(graph,1);
  check(repair.hidden && !q('#designer').inert && !q('[data-command=export]').disabled,'a valid document restores its designer and export');
  post({type:'invalid',version:2,message:'Incomplete document'});
  post({notice:'Another command finished'});
  check(!repair.hidden && repair.textContent.includes('Showing the last valid diagram') && repair.textContent.includes('Incomplete document') &&
    q('#designer').inert,'a separate notification keeps the error and repair action beside the last valid diagram');
  show(graph,3);
  const openFile=q('[data-action="openProjectFile"]'),locate=q('[data-action="locate"]');
  check((openFile.getAttribute('aria-label') || openFile.textContent)==='Open project file…','match visible file action name');
  check(locate.getAttribute('aria-label')==='Locate selected C code','name the icon-only source locator');
  const diagram=q('.vp-graph');
  q('[data-action="inspector"]').click();
  const pre=q('.vp-code pre');
  const row=pre.querySelector('[data-line="2"]');
  check(row.textContent.trim()===ZephyrProgramModel.source_files(graph).files['src/main.c'].split('\n')[1].trim(),
    'source line is readable before the language grammar responds');
  const theme=(ink,paper)=>{
    document.body.style.setProperty('--vscode-editor-foreground',ink);
    document.body.style.setProperty('--vscode-editor-background',paper);
    const preview=getComputedStyle(q('.vp-code pre'));
    check(preview.color===ink && preview.backgroundColor===paper,'preview inherits editor theme');
    if (q('.ps-source-input:not([hidden])')) {
      const style=getComputedStyle(q('.ps-source-input:not([hidden])'));
      check(style.color===ink && style.backgroundColor===paper,'source editor inherits theme');
    }
  };
  theme('rgb(24, 33, 43)','rgb(249, 249, 248)');
  row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  check(q('.vp-graph')===diagram && !q('.vp-source-edit').hidden,'edit beside the same graph');
  if (!attached) {
    const box=q('[aria-label="Edit generated source draft"]'),file='src/main.c';
    check(!box.hidden && box.value===ZephyrProgramModel.source_files(graph).generated[file],'start with generated source');
    const retained='/* project draft */\n'.repeat(80)+'int main(void) { return 7; }\n';
    input(box,retained);
    const start=retained.indexOf('main(');
    box.setSelectionRange(start,start+4,'backward');
    box.scrollTop=box.scrollHeight;
    const scroll=box.scrollTop;
    by_text('Back to preview').click();q('[data-action="editProjectSource"]').click();
    check(box.value===retained,'uncommitted draft survives preview navigation');
    check(box.selectionStart===start && box.selectionEnd===start+4 && box.selectionDirection==='backward' &&
      scroll>0 && box.scrollTop===scroll,'continuing a draft restores its selection, direction and scroll');
    by_text('Back to preview').click();row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
    check(box.selectionStart===retained.indexOf('\n')+1,'double-click overrides remembered draft location');
    const other={...graph,sourceEdits:{[file]:'/* changed in JSON */\n'}};
    show(other,2);
    by_text('Save to design').click();
    check(by_text('Keep my source') && box.value===retained,'design conflict protects local text');
    by_text('Keep my source').click();
    check(last().action==='edit' && last().graph.sourceEdits[file]===retained && last().version===2,'explicit acceptance saves to design');
    show(last().graph,3);
    theme('rgb(215, 221, 225)','rgb(34, 37, 42)');
    const changed={...graph,sourceEdits:{[file]:'/* another edit */\n'}};
    input(box,'still drafting');show(changed,4);by_text('Save to design').click();
    by_text('Use current design').click();
    check(box.value===changed.sourceEdits[file] && !window.sent.some(m=>m.action==='designerSource'),'draft flow writes only design');
    by_text('Back to preview').click();
    show(other,5);q('[data-action="editProjectSource"]').click();
    check(box.value===other.sourceEdits[file],'a clean draft follows the design when reopened');
    return;
  }
  check(last().action==='designerSource' && last().op==='generated' && last().line===2,'resolve double-click to original project source');
  const request=last().request,uri='file:///work/app/src/main.c';
  const disk='/* actual working file */\nint board_init(void);\nint main(void) { return board_init(); }';
  const received={type:'designerFile',source:{name:'src/main.c',uri,current:5,text:disk,dirty:false},line:3};
  post({...received,request:request-1});
  check(q('[aria-label="Edit project source"]').hidden,'ignore superseded file lookup');
  post({...received,request});
  const box=q('[aria-label="Edit project source"]');
  check(q('.vp-source-heading output').hidden && q('.vp-file-info output').textContent==='L3','editor shows only the current file line');
  check(q('.vp-file-info strong').title==='src/main.c' && getComputedStyle(q('.vp-file-info strong')).whiteSpace==='nowrap',
    'the full file path is available without wrapping single characters');
  check(!box.hidden && box.value===disk && last().op==='bufferEnter','actual working copy and host buffer');
  const sync=(fields={})=>post({type:'designerBuffer',uri,version:5,text:disk,request:last().request,...fields});
  sync();by_text('Open original').click();check(last().op==='original' && last().line===3 && last().uri===uri,'open exact source and caret line');
  const edit=disk+'\n/* local */',external=disk+'\n/* native */';
  input(box,edit);check(last().op==='bufferChange' && last().version===5 && last().text===edit,'apply to bound working copy');
  sync({version:6,text:external,issue:'conflict'});
  check(box.value===edit && !by_text('Apply my changes').hidden && by_text('Save').disabled,'native edit conflict retains local text');
  by_text('Apply my changes').click();
  check(last().op==='bufferChange' && last().version===6 && last().text===edit,'explicit retry against the updated version');
  sync({version:7,text:edit,dirty:true});
  by_text('Save').click();check(last().op==='bufferSave' && last().version===7,'save the bound file');
  sync({version:7,text:edit,dirty:false});
  check(!window.sent.some(m=>m.action==='edit'),'native editing never modifies the design JSON');
  theme('rgb(215, 221, 225)','rgb(34, 37, 42)');
  const open_symbols=pane().querySelector('.vp-source-edit [data-action=projectSymbols]');
  open_symbols.click();
  const symbol_reply=(kind,fields)=>post({type:'programSymbols',kind,status:'ok',request:last().request,...fields});
  const writing={id:1,path:'src/main.c',version:8,language:'c'};
  symbol_reply('files',{files:[writing],offset:0,total:1});
  q('.zv-symbol-results li button').click();
  symbol_reply('index',{file:writing,source:'lexical',symbols:[{id:1,kind:'type',name:'sample_t',line:120,column:0}]});
  q('.zv-symbol-browser li button').click();
  const far='/* context */\n'.repeat(119)+'typedef unsigned int sample_t;\n';
  post({type:'designerFile',line:120,source:{...received.source,text:far,current:8,dirty:true}});
  check(box.value===far && !by_text('Save').disabled,'existing editor adopts dirty type insertion from host');
  symbol_reply('revealed',{file:writing,line:120});
  check(q('.zv-project-symbols').hidden,'revealing the symbol returns to the source pane');
  for(let i=0;i<20 && box.scrollTop===0;i++) await new Promise(done=>setTimeout(done,35));
  check(box.scrollTop>0 && box.value.slice(0,box.selectionStart).split('\n').length===120,'the revealed symbol scrolls into view after the panel closes');
  q('[data-action=newSourceType]').click();
  check(!q('.zv-declaration').hidden && !q('.zv-project-symbols').hidden,'the component library opens the source type form for the selected file');
  by_text('Back to source').click();
  const selection=far.indexOf('sample_t'), scrollTop=box.scrollTop;
  box.setSelectionRange(selection,selection+8,'backward');
  pane().querySelector('.vp-source-edit [data-action=openProjectFile]').click();
  symbol_reply('files',{files:[{id:2,path:'drivers/helper.cpp'}],offset:0,total:1});
  q('.zv-symbol-results li button').click();
  const opened=last().request;
  post({type:'designerFile',source:{name:'drivers/helper.cpp',uri:'file:///work/drivers/helper.cpp',current:1,text:'int helper();',dirty:false}});
  post({type:'programSymbols',kind:'opened',status:'ok',request:opened});
  by_text('Back to preview').click();
  const picker=q('[aria-label="Preview file"]');
  check(!q('.vp-source-heading output').hidden && picker.getBoundingClientRect().width>95,'preview restores its location and usable file picker');
  picker.value='prj.conf';picker.dispatchEvent(new Event('change'));
  q('[data-action="editProjectSource"]').click();
  check(last().file==='prj.conf' && last().line===1,'other files do not inherit the C node line number');
  post({type:'designerFile',request:last().request,issue:'size',source:{uri:'file:///work/app/prj.conf',name:'prj.conf',current:7,text:''},line:1});
  check(box.hidden && by_text('Open original') && q('.vp-source-edit [role=status]').textContent.includes('256 KiB'),'large file has a native fallback');
  post({type:'designerFile',source:{...received.source,text:far,current:8,dirty:true}});
  check(box.selectionStart===selection && box.selectionEnd===selection+8 && box.selectionDirection==='backward' &&
    box.scrollTop===scrollTop,'opening the same project file without a target resumes its range and scroll');
  by_text('Open original').click();
  const range=last().selection, column=far.split('\n')[119].indexOf('sample_t');
  check(range.anchor.line===119 && range.anchor.character===column+8 && range.active.line===119 &&
    range.active.character===column,'native editor receives the backward selection and columns');
}

for (const [name,attached] of [['generated drafts',false],['project working copies',true]]) {
  test('the designer edits '+name+' beside its diagram and resolves conflicting changes',browser_required,t=>
    exercise_webview(t,{exercise,input:attached,scripts:['model','programModel','ui','flowRoutePalette','programFlow','programAuthoring','programReview','programDiagrams',
      'programCanvas','programTypeEditor','programInspector','sourceSyntax','programDesk','programView','programTrace','programPlayback','studioToolbar',
      'sourceBuffer','designerSource','sourceTypeForm','resultList','projectSymbols','programEditor'],
    styles:['programView','programTypeEditor','programEditor','studioProjectSource','projectSymbols'],
    body:'<header id="commands"></header><div id="feedback"></div><main id="designer"></main>'+
      '<script>window.sent=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.sent.push(m)})</script>'}));
}

test('Open original reveals only the bound working copy beside the designer at the requested line',async()=>{
  const shown=[];
  const event=()=>({dispose(){}});
  const api={ViewColumn:{Beside:-2},workspace:{isTrusted:true,onDidChangeTextDocument:event,onDidSaveTextDocument:event,onDidCloseTextDocument:event},
    window:{showTextDocument:(...args)=>shown.push(args)}};
  const host=new studio_designer_source(api,{visible:true},{},()=>{},()=>{});
  const uri={scheme:'file',toString:()=>'file:///app/src/main.c'};
  const doc={uri,lineCount:5,lineAt:index=>({range:{line:index}})};
  try {
    await host.handle({op:'original',uri:uri.toString(),line:4});
    assert.equal(shown.length,0);
    host.buffers.bind(doc);
    await host.handle({op:'original',uri:uri.toString(),line:4});
    assert.deepEqual(shown,[[doc,{viewColumn:-2,preview:false,selection:{line:3}}]]);
  } finally {host.dispose();}
});
