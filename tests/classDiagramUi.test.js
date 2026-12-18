'use strict';

const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');

async function check_header_navigation(check,t) {
  const fixture=document.createElement('section'), design=document.createElement('div'), toolbar=document.createElement('header');
  document.body.append(fixture);fixture.append(toolbar,design);
  const messages=[], q=selector=>fixture.querySelector(selector);
  const deliver=data=>window.dispatchEvent(new MessageEvent('message',{data}));
  const debugger_ui=ZephyrStudioToolbar.mount(toolbar,t,(action,fields)=>messages.push({action,...fields}));
  debugger_ui.trust(true);
  debugger_ui.update({active:true,paused:true,token:'stop5',thread:{id:7,name:'sensor'},threads:[{id:7,name:'sensor'}],
    frames:[{id:3,name:'capture',path:'sensor.cpp',line:14}]});
  const stack=q('.studio-stack');q('[data-debug-panel=stack]').click();
  check(!stack.hidden && stack.querySelector('[data-frame="3"]').checkVisibility(),'show stack inline');
  q('[data-frame="3"]').click();
  check(stack.hidden && messages.at(-1).op==='frame' && messages.at(-1).threadId===7,'select the actual paused thread and frame');
  debugger_ui.update({active:true,phase:'running'});check(stack.hidden,'hide stack after resume');
  ZephyrStudioProjectSource.bind({postMessage:message=>messages.push(message)},design,toolbar,t);
  function open_modeling() {
    const item=q('[data-command="umlModeling"]');
    check(!item.closest('details') && item.checkVisibility() && item.textContent===t('UML 建模…','UML modeling…'),'direct UML action');
    item.click();
    check(messages.at(-1).action==='umlModeling','dispatch modeling');
  }
  open_modeling();
  const uri='file:///project/root.h', file='file:///project/chip.h', version=3, revision=7;
  const nodes=[{id:'device',name:'Device',kind:'struct',line:1,members:[{name:'struct Chip chip',line:5}]},
    {id:'chip',name:'Chip',kind:'struct',line:4,file,members:[{name:'uint32_t value',line:8}]}];
  const edges=[{from:'device',to:'chip',line:5,label:'chip',kind:'composition'}];
  const graph={symbols:[],signals:[],entries:[],calls:[],class_diagram:{nodes,edges}};
  const text=Array.from({length:12},(_,i)=>'line '+(i+1)).join('\n');
  const root={type:'projectSource',source:{uri,name:'root.h',current:version,version,graphRevision:revision,graph,text},
    breakpoints:[],trusted:true};
  const header=(request,breakpoints=[])=>({type:'projectHeader',rootUri:uri,graphRevision:revision,navigationId:request.navigationId,
    line:request.line,source:{uri:file,name:'chip.h',current:11,text,displayPath:'include/chip.h'},breakpoints,trusted:true});
  const heading=()=>q('.ps-reader h2').textContent;
  const row=()=>Number(q('.ps-listing .current').dataset.line);
  const action=op=>messages.filter(m=>m.op===op).at(-1);
  const control=(cn,en)=>Array.from(fixture.querySelectorAll('.ps-reader button')).find(b=>b.textContent===t(cn,en));
  q('[data-studio-mode="source"]').click();deliver(root);q('[data-mode="class_diagram"]').click();
  check(Boolean(q('.ps-graph .source-filter input')),'source search mounts inside the studio');
  open_modeling();
  q('button[data-uml-edge]').click();check(row()===5,'root evidence line');
  q('button[data-uml-type="chip"]').click();const first=action('revealHeader');
  check(first.uri===uri && first.file===file && first.line===4 && first.version===3 && first.graphRevision===7,'header request context');
  q('[data-uml-member="uint32_t value"]').click();const second=action('revealHeader');
  deliver(header(first));check(heading()==='root.h','ignore out-of-order selection');
  deliver(header(second));check(heading()==='chip.h' && row()===8 && q('.ps-reader h2').title==='include/chip.h','show header member');
  check(q('.ps-graph strong').textContent==='root.h','keep UML source');
  q('[data-command="export-class-diagram"]').click();check(action('exportClassDiagram').uri===uri,'export root diagram');
  q('.ps-open-file').click();control('切换断点','Toggle breakpoint').click();
  for (const op of ['edit','breakpoint']) {
    const m=action(op);check(m.uri===file && m.line===8 && m.version===11 && m.rootUri===uri && m.graphRevision===7,op+' header context');
  }
  q('.ps-listing').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  deliver(root);deliver(header(second,[9]));
  check(row()===9 && q('.ps-listing .current').classList.contains('ps-break'),'preserve header cursor across breakpoint updates');
  q('[data-studio-mode="design"]').click();q('[data-studio-mode="source"]').click();deliver(root);
  const resumed=action('revealHeader');
  check(resumed.navigationId!==second.navigationId && resumed.line===8,'returning to project source revalidates the header declaration');
  deliver(header(resumed));check(heading()==='chip.h' && row()===9,'resume reading below the declaration');
  control('← 返回来源','← Back to source').click();check(heading()==='root.h' && row()===5,'return to original row');
  deliver(header(second));check(heading()==='root.h','ignore a response after returning');
  q('button[data-uml-type="chip"]').click();const third=action('revealHeader');deliver(header(third));
  q('button[data-uml-edge]').click();check(heading()==='root.h' && row()===5,'relation returns to root evidence');
  q('button[data-uml-type="chip"]').click();const fourth=action('revealHeader');deliver(header(fourth));
  deliver({...root,source:{...root.source,graphRevision:8}});deliver(header(fourth));
  check(heading()==='root.h' && row()===5,'invalidated header closes after graph changes');
  control('编辑源码','Edit source').click();
  const input=q('.ps-source-input'), buffer=(response,body)=>deliver({type:'projectBuffer',uri,request:response?.request,...body});
  buffer(action('bufferEnter'),{version,text,dirty:false});
  check(!input.hidden && input.value.slice(input.selectionStart,input.selectionEnd)==='line 5','edit at graph evidence');
  const type=value=>{input.value=value;input.dispatchEvent(new Event('input'));};
  type(text+' // first');
  const first_edit=action('bufferChange');
  type(text+' // second');
  input.setSelectionRange(4,6);
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,cancelable:true}));
  check(!action('bufferSave'),'save waits for buffered changes');
  buffer(undefined,{version:4,text:first_edit.text,dirty:true});
  buffer(first_edit,{version:4,text:first_edit.text,dirty:true});
  const second_edit=action('bufferChange');
  check(second_edit.version===4 && second_edit.text.endsWith('second') && input.selectionStart===4 && input.selectionEnd===6,'typed ahead while writing');
  buffer(second_edit,{version:5,text:second_edit.text,dirty:true});
  const save=action('bufferSave');
  check(save.version===5,'save targets latest accepted edit');
  buffer(save,{version:5,text:second_edit.text,dirty:false});
  type(text+' // mine');
  const third_edit=action('bufferChange');
  buffer(third_edit,{version:6,text:text+' // external',dirty:true,issue:'conflict'});
  check(input.value.endsWith('mine') && !control('采用文件内容','Use file contents').hidden,'conflict preserves local work');
  control('采用文件内容','Use file contents').click();
  check(input.value.endsWith('external') && action('bufferChange')===third_edit,'adopt native content on request');
  input.focus();input.setSelectionRange(input.value.length,input.value.length);
  check(document.execCommand('insertText',false,'!'),'native typing');
  const typed=action('bufferChange');
  buffer(typed,{version:7,text:typed.text,dirty:true});
  check(document.execCommand('undo') && input.value.endsWith('external'),'ack preserves native textarea undo');
  const undone=action('bufferChange');
  buffer(undone,{version:8,text:undone.text,dirty:true});
  input.setSelectionRange(0,0);
  const previous_pick=q('[data-uml-type="device"]').getAttribute('aria-pressed');
  input.dispatchEvent(new KeyboardEvent('keyup',{key:'Home'}));
  check(q('[data-uml-type="device"]').getAttribute('aria-pressed')===previous_pick,'cursor waits for matching source analysis');
  deliver({...root,source:{...root.source,graphRevision:8,current:8,version:8,text:undone.text}});
  check(q('[data-uml-type="device"]').getAttribute('aria-pressed')==='true' && input.selectionStart===0,'fresh graph follows the edited source cursor');
  input.setSelectionRange(input.value.length,input.value.length);
  const evidence=q('button[data-uml-type="device"]');
  evidence.focus();evidence.click();
  const focused=document.activeElement===input;
  await new Promise(resolve=>setTimeout(resolve,25));
  check(focused && input.value.slice(input.selectionStart,input.selectionEnd)==='line 1',
    'graph caret '+input.selectionStart+'/'+input.selectionEnd+' focused '+focused);
  evidence.focus();
  deliver({...root,source:{...root.source,graphRevision:8,current:8,version:8,text:undone.text}});
  check(document.activeElement===evidence,'background source refresh preserves graph focus');
  control('阅读','Read').click();
  check(q('.ps-listing').textContent.includes('// external'),'reading view follows approved buffer');
  q('button[data-uml-type="chip"]').click();const fifth=action('revealHeader');
  deliver({...header(fifth),graphRevision:8});
  control('编辑源码','Edit source').click();
  const header_edit=action('bufferEnter');
  deliver({type:'projectBuffer',uri:file,request:header_edit.request,version:11,text,dirty:false});
  type(text+' // header draft');
  const header_change=action('bufferChange');
  deliver({...root,source:{...root.source,graphRevision:9,current:8,version:8,text:undone.text,graph:{...graph,class_diagram:{nodes:[nodes[0]],edges:[]}}}});
  check(heading()==='chip.h' && input.value.endsWith('header draft'),'graph updates keep active header editor');
  input.setSelectionRange(3,7);
  control('← 返回来源','← Back to source').click();
  deliver({type:'projectBuffer',uri:file,request:header_change.request,version:12,text:header_change.text,dirty:true});
  check(heading()==='root.h' && !q('.ps-listing').textContent.includes('header draft'),'late header acknowledgement stays in its own file');
  q('[data-studio-mode="design"]').click();q('[data-studio-mode="source"]').click();
  check(!q('.ps-listing .current') && control('编辑源码','Edit source').disabled,'reopening waits for the new source');
  deliver({type:'projectViewSession',key:'design-a',token:'new-webview'});
  deliver({type:'openProjectSource',view:{root:uri,file:uri,line:3,tab:'symbols',editing:true,pane:'source'}});
  deliver(root);
  check(q('[data-mode="symbols"]').getAttribute('aria-pressed')==='true' && q('.ps-grid').dataset.sourcePane==='source',
    'restored relation tab and compact pane');
  check(!input.hidden && input.value.slice(input.selectionStart,input.selectionEnd)==='line 3',
    'restored editor cursor is on the selected source line');
  check(action('remember').token==='new-webview' && action('remember').line===3,'remember the active webview presentation');
  q('[data-studio-mode="design"]').click();fixture.remove();
}

function check_class_finder(check,t) {
  const events=[];
  const view=ZephyrClassDiagram.mount({t,onLine:(...args)=>events.push(args)});
  const q=selector=>view.root.querySelector(selector);
  const show=()=>q('.uml-find').click();
  const choose=kind=>q('.uml-find-kinds [data-kind="'+kind+'"]').click();
  const results=()=>[...view.root.querySelectorAll('.uml-find-results button[data-result]')];
  const query=value=>{
    const input=q('.uml-finder input');input.value=value;
    input.dispatchEvent(new Event('input'));
  };
  const members=Array.from({length:72},(_,i)=>({name:'int data'+i,line:i+3}));
  members.push({name:'struct Buffer *active, backup',line:99});
  const nodes=[{id:'a',name:'Screen',line:1,kind:'class',members},
    ...['bus','frame','app','owner','buffer'].map((id,n)=>({id,name:id,kind:'struct',members:[],line:120+n})),
    {id:'h',name:'Screen',file:'file:///api%20v1.h',line:99,kind:'class',members:[{name:'int data71',line:100}]}];
  const edges=nodes.slice(1,5).map((node,i)=>({from:'a',to:node.id,kind:'association',label:node.id,line:80+i}));
  for (const label of ['active','backup']) edges.push({from:'a',to:'buffer',member:72,line:100,label,kind:'association'});
  const diagram={nodes,edges};
  document.body.append(view.root);
  view.update(diagram,false,'file:///src/frame.cpp',1);
  check(!q('.uml-finder'),'lazy search index');
  show();
  const dialog=q('.uml-finder'),input=q('.uml-finder input');
  check(dialog.open && document.activeElement===input && results().length===10,'paged search opened');
  q('.uml-finder .uml-find-bar:last-child button:last-child').click();
  check(q('.uml-finder output').textContent.startsWith('11–20'),'browse without typing');
  check(dialog.scrollWidth<=dialog.clientWidth+1,'search stays within the split');
  choose('relations');check(results().length===6,'one row per relationship');
  query('active frame.CPP L100');
  check(results().length===1 && results()[0].dataset.result==='edge:4','distinct grouped declarators on the same line');
  results()[0].click();
  check(!dialog.open && q('.uml-hit.picked').dataset.umlEdge==='4','select the exact wire on page two');
  check(q('.uml-evidence').dataset.line==='99' && q('[data-more]').getAttribute('aria-expanded')==='true','expand the corresponding multiline declaration');
  check(document.activeElement.dataset.umlEdge==='4' && !events.length,'locate in the canvas without opening source');
  q('.uml-back').click();
  check(q('[data-more]').getAttribute('aria-expanded')==='false' && !q('button[data-uml-edge="4"]'),'restore the previous page and collapsed members');
  q('.uml-forward').click();show();
  check(dialog===q('.uml-finder') && input.value==='active frame.CPP L100' && results()[0].hasAttribute('aria-current'),'resume the same search');
  choose('members');query('backup L99');
  results()[0].click();
  check(document.activeElement.dataset.line==='99' && q('.uml-hit.picked').dataset.umlEdge==='5','member and wire stay linked');
  show();query('data71 l74');
  check(results().length===1,'exact member line');
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
  check(q('.uml-card .picked').dataset.umlMember==='int data71','keyboard opens an ordinary field');
  show();query('L7');
  check(results().length===1,'line 7 does not match line 70');
  query('no-match');check(!results().length,'no fallback selection');
  q('.uml-find-bar button').click();
  check(!dialog.open && q('.uml-card .picked').dataset.umlMember==='int data71','cancel keeps the current selection');
  show();choose('types');query('v1.h Screen');
  check(results().length===1 && results()[0].textContent.includes('api v1.h'),'identify duplicate type from header');
  results()[0].click();
  check(q('[data-uml-focus]').value==='h' && !events.length,'locate the header type');
  q('.uml-card .picked').click();
  check(events.length===1 && events[0][0]===99 && events[0][1]===nodes.at(-1).file,'source is still an explicit click');
  show();view.update(diagram,true,'file:///src/frame.cpp',1);
  check(!dialog.open && !dialog.isConnected && q('.uml-find').disabled,'discard stale hits');
  view.update(diagram,false,'file:///src/frame.cpp',2);show();
  check(!q('.uml-finder input').value,'new revision starts fresh');
  const large={...nodes[0],members:Array.from({length:5000},(_,i)=>({name:'int slot'+i,line:i+2}))};
  view.update({nodes:[large],edges:[]},false,'file:///src/frame.cpp',3);
  show();query('slot4999');
  results()[0].click();
  check(q('.uml-card .picked').dataset.umlMember==='int slot4999' && view.root.querySelectorAll('[data-uml-member]').length===5,
    'a deep field does not mount the entire project record');
  check(q('.uml-range').textContent==='4996–5000 / 5000','show the exact range for a large record');
  const go=direction=>q('[data-member-page="'+direction+'"]').click();
  const first=q('.uml-card');
  q('[data-more]').click();
  check(q('.uml-card')===first && q('.uml-member-find').textContent.includes('4993–5000 / 5000') &&
    q('[data-member-page=next]').disabled && q('.uml-card .picked').dataset.umlMember==='int slot4999',
    'expand at a deep selection and stop at the partial last page');
  go('prev');
  check(view.root.querySelectorAll('[data-uml-member]').length===12 && q('[data-uml-member]').dataset.umlMember==='int slot4980' &&
    document.activeElement.dataset.memberPage==='prev','keep page control focus and bound rendered declarations');
  check(q('.uml-member-pages').scrollWidth<=q('.uml-member-pages').clientWidth+1,'member pagination fits narrow diagrams');
  show();query('slot12 L14');results()[0].click();
  check(q('.uml-member-find').textContent.includes('13–24 / 5000') && q('.uml-card .picked').dataset.memberIndex==='12',
    'finder synchronizes the open page with a distant field');
  q('.uml-back').click();check(q('.uml-member-find').textContent.includes('4981–4992 / 5000'),'restore the browsed page independently');
  go('next');
  check(q('.uml-card .picked').dataset.memberIndex==='4999' && events.length===1,'the exact selected field survives browsing without opening source');
  q('[data-more]').click();check(q('.uml-range').textContent==='4996–5000 / 5000','collapse around the selected field');
  q('.uml-back').click();check(!q('.uml-range') && q('[data-uml-member]').dataset.umlMember==='int slot0','return to compact view');

  const uri='file:///src/frame.cpp',editor=document.createElement('textarea');
  document.body.append(editor);editor.focus();
  check(view.follow_line(4901,uri) && q('.uml-card .picked').dataset.umlMember==='int slot4899','source reveals an unmounted field');
  const card=q('.uml-card'),history=view.back.length;
  check(view.root.querySelectorAll('[data-uml-member]').length===5,'keep only a compact member window');
  for (let i=0;i<20;i++) check(view.follow_line(4901,uri),'repeated cursor');
  check(view.follow_line(4902,uri) && q('.uml-card')===card && view.back.length===history,'nearby cursor moves reuse the card');
  check(!view.follow_line(5004,uri) && q('.uml-card')===card && !q('.picked'),'ordinary code clears selection in place');
  check(document.activeElement===editor && events.length===1,'keep editor focus without sending a new line request');
  const center=()=>q('.uml-zoom button:last-child'),enlarge=()=>q('.uml-zoom button:nth-of-type(2)').click();
  check(center().title===t('定位当前类型','Center current type'),'retain type navigation without a selection');

  const many={nodes:[large,nodes[1]],edges:[{from:'a',to:'bus',member:4999,label:'slot4999',line:5001,kind:'association'}]};
  view.update(many,false,uri,4);
  const neighbor=q('[data-owner="bus"]'),wire=q('button[data-uml-edge]');
  q('[data-more]').click();
  check(q('[data-member-page=prev]').disabled,'first member page has no previous page');
  wire.click();
  check(q('.uml-evidence').dataset.memberIndex==='4999' && q('.uml-hit.picked') && q('.uml-member-find').textContent.includes('4993–5000 / 5000'),
    'clicking a relationship reveals its declaration even on a later member page');
  go('prev');go('prev');
  check(neighbor===q('[data-owner="bus"]') && wire===q('button[data-uml-edge]') && events.length===2,'reuse neighbors and labels during member browsing');
  const bar=q('.uml-link-locator');
  check(bar && !bar.hidden && !q('.uml-evidence'),'offer a route to the declaration on another member page');
  bar.querySelector('[data-end=source]').click();
  check(q('.uml-evidence').dataset.memberIndex==='4999' && events.length===2 && wire===q('button[data-uml-edge]'),
    'locate a hidden declaration without opening source or rebuilding its wire label');
  go('prev');go('prev');
  q('[data-uml-pivot="bus"]').click();
  check(q('.uml-evidence').dataset.memberIndex==='4999','show the selected field at the other end of a pivot');
  q('.uml-back').click();
  check(q('.uml-member-find').textContent.includes('4969–4980 / 5000'),'back restores the prior browsed range');
  editor.focus();
  check(view.follow_line(2501,uri) && q('.uml-card .picked').dataset.memberIndex==='2499' &&
    q('.uml-member-find').textContent.includes('2497–2508 / 5000') && document.activeElement===editor,
    'source follows an open member page without focusing its controls');
  go('prev');
  check(!q('.uml-card .picked'),'manual member paging can hide the editor selection');
  center().click();
  check(q('.uml-card .picked')?.dataset.memberIndex==='2499' && events.length===2,
    'center restores the selected field page without a source request');
  editor.focus();

  const linked={nodes:[{...nodes[0],members:[...members,{name:'Buffer *next',line:104}]},...nodes.slice(1)],
    edges:[...edges,{from:'a',to:'buffer',kind:'association',member:73,line:105,label:'next'}]};
  view.update(linked,false,uri,5);
  q('.uml-canvas').style.maxHeight='150px';
  const zoom=q('.uml-zoom output').textContent;
  check(!view.follow_line(4901,uri) && !q('.uml-finder'),'fresh revision drops the old file-line index');
  check(view.follow_line(105,uri) && q('.uml-hit.picked').dataset.umlEdge==='6','editor selects a relationship on the second page');
  check(q('.uml-evidence').dataset.line==='104' && document.activeElement===editor,'reveal the multiline member without focusing its button');
  check(q('.uml-evidence').getBoundingClientRect().bottom<=q('.uml-canvas').getBoundingClientRect().bottom+1,
    'source moves the canvas down to the declaring member');
  check(bar===q('.uml-link-locator') && !bar.hidden && bar.scrollWidth<=bar.clientWidth+1 &&
    bar.querySelector('[data-end=source]').textContent.includes('next') &&
    bar.querySelector('[data-end=target]').textContent==='buffer','show only the selected long link in declaration order');
  const canvas=view.canvas,selected=q('.uml-hit.picked'),total=events.length,outer=window.scrollY;
  const locate=(end,selector)=>{
    bar.querySelector('[data-end="'+end+'"]').click();
    const item=q(selector).getBoundingClientRect(),viewport=canvas.getBoundingClientRect();
    check(item.bottom<=viewport.bottom+1 && item.top>=viewport.top-1,'pan to '+end+' inside the class diagram');
  };
  locate('target','[data-owner="buffer"] .uml-heading');
  locate('wire','button[data-uml-edge="6"]');
  locate('source','.uml-evidence');
  check(q('.uml-hit.picked')===selected && view.back.length===1 && events.length===total && window.scrollY===outer &&
    q('.uml-zoom output').textContent===zoom,'locate either end without a redraw, source jump or history entry');
  const inView=selector=>{
    const box=q(selector).getBoundingClientRect(),area=canvas.getBoundingClientRect();
    return box.top>=area.top-2 && box.bottom<=area.bottom+2;
  };
  check(center().title===t('定位当前选中项','Center selection') && center().title===center().getAttribute('aria-label'),
    'the target explains which location it restores');
  enlarge();
  check(inView('.uml-evidence') && q('.uml-zoom output').textContent==='115%','zoom keeps the chosen field in sight');
  canvas.scrollTop=0;center().click();
  check(inView('.uml-evidence') && q('.uml-zoom output').textContent==='100%' && view.back.length===1 &&
    events.length===total && window.scrollY===outer,'restore the latest endpoint at 100% without a jump or a new history entry');
  const savedWire=q('.uml-hit.picked');
  canvas.scrollTop=0;center().click();
  check(savedWire===q('.uml-hit.picked') && inView('.uml-evidence'),'no wire rebuild for a pan at reading scale');
  locate('target','[data-owner="buffer"] .uml-heading');
  enlarge();canvas.scrollTop=0;center().click();
  check(inView('[data-owner="buffer"] .uml-heading'),'center the chosen endpoint across a scale change');
  const currentEnd=()=>bar.querySelector('[aria-current="location"]')?.dataset.end;
  const target='[data-owner="buffer"] .uml-heading';
  const position=canvas.scrollTop;
  q('[data-uml-pivot="buffer"]').click();
  check(currentEnd()==='wire','a fresh pivot explicitly tracks the relationship');
  locate('source','.uml-evidence');
  q('.uml-back').click();
  check(currentEnd()==='target' && Math.abs(canvas.scrollTop-position)<2,'back restores the chosen end at the saved scroll position');
  canvas.scrollTop=0;center().click();
  check(inView(target),'center on the saved target after pivoting back');
  q('.uml-forward').click();
  check(currentEnd()==='source','forward restores its independent endpoint');
  canvas.scrollTop=0;center().click();
  check(inView('.uml-evidence'),'forward still knows the declaring field');
  canvas.style.maxHeight='96px';view.locator.update(true);
  check(inView('.uml-evidence') && currentEnd()==='source','a live resize also retains the visible declaring field');
  q('.uml-back').click();
  check(inView(target) && currentEnd()==='target' && events.length===total && window.scrollY===outer,
    'a shorter canvas brings the previously visible target back into view without a source jump');
  canvas.scrollTop=0;
  q('.uml-forward').click();
  canvas.style.maxHeight='150px';
  q('.uml-back').click();
  check(canvas.scrollTop===0 && currentEnd()==='target','preserve a deliberate pan away even when the split changes size');
  check(!q('.uml-finder') && view.follow_line(104,uri) && view.back.length===1,'same declaration has one history entry');
  canvas.scrollTop=0;center().click();
  check(inView('.uml-evidence') && currentEnd()==='source' && events.length===total,
    'recent editor navigation takes precedence over a prior target');
  q('.uml-back').click();
  check(bar.hidden && !q('[data-uml-edge="6"]') && q('[data-more]').getAttribute('aria-expanded')==='false' &&
    q('.uml-zoom output').textContent===zoom,'return to the compact first page at reading scale');
  show();choose('members');query('data');q('.uml-finder .uml-find-bar:last-child button:last-child').click();
  q('.uml-find-bar button').click();
  check(!view.follow_line(99,uri) && !q('.picked') && q('.uml-find').textContent===t('查找','Find')+' · 2','same-line choices are never guessed');
  show();
  check(results().length===2 && results().every(row=>row.title.includes('frame.cpp')),'exclude a header declaration on that same line');
  results()[1].click();
  check(view.follow_line(100,uri) && q('.uml-hit.picked').dataset.umlEdge==='5','preserve the exact choice on a cursor echo');
  check(view.follow_line(100,nodes.at(-1).file) && q('[data-uml-focus]').value==='h' &&
    q('.uml-card .picked').dataset.umlMember==='int data71','exact header URI selects a different type and member');
  show();
  check(q('.uml-finder input').value==='data' && q('.uml-finder output').textContent.startsWith('11–20') &&
    q('[data-kind=members]').getAttribute('aria-pressed')==='true','line choices preserve the previous class search');
  q('.uml-find-bar button').click();
  check(!view.follow_line(99,uri),'offer choices again');
  show();query('');check(results().some(row=>row.dataset.result==='type:a'),'editing the contextual filter searches the whole diagram');
  view.update(linked,true,uri,5);
  check(!view.follow_line(105,uri) && !q('.uml-finder') && q('.uml-find').disabled,'ignore stale declarations');

  const record={...large,id:'b',name:'RegisterFile',file:'file:///regs.h',members:large.members.slice()};
  record.members[4888]={name:'struct Screen *active, *backup',line:4890};
  const local={nodes:[large,record,nodes[1]],edges:[
    ...['active','backup'].map((label,i)=>({from:'b',to:'a',label,kind:'association',line:4891,column:i*9,member:4888})),
    {from:'b',to:'bus',label:'device',kind:'association',line:4999,member:4997}
  ]};
  view.update(local,false,uri,6);view.visit('a');
  const member=s=>q('[data-owner="b"] '+s);
  const searchMembers=()=>member('.uml-member-find').click();
  const filterMembers=value=>{
    const input=q('.uml-member-dialog input');
    input.value=value;input.dispatchEvent(new Event('input'));
  };
  const choices=()=>[...view.root.querySelectorAll('.uml-member-dialog .uml-find-results button')];
  const selectedWire=q('button[data-uml-edge="1"]'),focus=q('.uml-focus'),count=events.length;
  member('[data-more]').click();searchMembers();
  check(q('.uml-member-dialog[open]') && choices().length===10 && view.index.memberLists.size===1 && !view.index.rows,
    'index only the requested card and mount one page');
  const cache=view.index.memberLists.get('b');
  const seek=q('.uml-member-dialog .uml-find-seek');
  check(!seek.hidden && seek.max==='501','count all candidate links for the mouse shortcut');
  const firstChoice=choices()[0];
  seek.value=seek.max;seek.dispatchEvent(new Event('input'));
  check(firstChoice===choices()[0] && seek.getAttribute('aria-valuetext').includes('#5000'),
    'a 5001-row member search previews the last declaration without replacing the active page');
  seek.dispatchEvent(new Event('change'));
  check(choices().length===1 && choices()[0].textContent.includes('#5000') && member('[data-member-index="0"]'),
    'jump to the last result page without changing the card');
  q('.uml-linked-only').click();
  check(choices().length>0 && seek.hidden,'narrow the list to linked fields');
  q('.uml-linked-only').click();
  check(seek.value==='501' && choices()[0].textContent.includes('#5000'),'restore the unfiltered member page');
  filterMembers('#5001');check(!choices().length,'out-of-bounds number stays empty');
  filterMembers('#0');check(!choices().length,'member numbering starts at one');
  filterMembers('slot4999 L5001');
  check(seek.hidden && choices().length===1 && choices()[0].textContent.includes('#5000'),'exclude identical names in the neighboring card');
  choices()[0].click();
  check(member('.picked').dataset.memberIndex==='4999' && q('.uml-focus')===focus && view.focus==='a' &&
    selectedWire===q('button[data-uml-edge="1"]'),'seek on the neighbor without moving the focus or replacing its wire');
  searchMembers();
  check(q('.uml-member-dialog input').value==='slot4999 L5001' && choices()[0].hasAttribute('aria-current') &&
    cache===view.index.memberLists.get('b'),'reopen a cached member search at the chosen field');
  filterMembers('#4889');check(choices().length===2,'keep separate relationship choices under a shared number');
  filterMembers('#4889 L4890:10');check(!choices().length,'never apply a column to the first line of a split declaration');
  filterMembers('#4889 regs.h:4891:12');
  check(choices().length===1 && choices()[0].dataset.result==='edge:1' && !view.index.lines,
    'match inside the backup identifier without indexing the entire diagram');
  filterMembers('#4889 backup L4891');check(choices().length===1 && choices()[0].dataset.result==='edge:1','match the exact declarator');
  choices()[0].click();
  check(member('.uml-evidence').dataset.memberIndex==='4888' && selectedWire.classList.contains('picked') && events.length===count,
    'highlight the chosen field and wire without opening an editor');
  const shared=member('.uml-evidence');
  shared.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(view.grid.querySelectorAll('button[data-uml-edge].uml-traced').length===2 && view.selected==='edge:1',
    'a shared declaration previews both visible relationships without guessing one');
  shared.dispatchEvent(new PointerEvent('pointerout',{bubbles:true}));
  member('[data-member-page=prev]').click();searchMembers();
  filterMembers('missing');q('.uml-member-current').click();
  check(q('.uml-member-current').textContent===t('返回结果','Back to results'),'the field shortcut can restore the search');
  q('.uml-member-current').click();
  check(q('.uml-member-dialog input').value==='missing' && !choices().length,'preserve an empty filter for editing');
  q('.uml-member-current').click();
  check(q('.uml-member-dialog [aria-current]').dataset.result==='edge:1','recover the selection after browsing another page');
  q('.uml-member-dialog .uml-find-bar button:last-child').click();
  check(!member('.uml-evidence'),'closing the search leaves the displayed member range alone');
  q('.uml-back').click();
  check(member('.picked').dataset.memberIndex==='4999','back restores the previous range and selected field');
  searchMembers();filterMembers('#4998');choices()[0].click();
  check(view.focus==='b' && q('.uml-hit.picked').dataset.umlEdge==='2','reveal an off-screen relationship on the declaring card');
  show();choose('members');query('backup L4891');
  check(q('.uml-finder[open] .uml-find-results button').dataset.result==='edge:1','reuse local declarations in global search');
  q('.uml-finder[open] .uml-find-bar button').click();searchMembers();
  filterMembers('slot');choices()[0].click();
  check(view.root.querySelectorAll('.uml-member-hit').length>1,'highlight visible member matches');
  const step=dir=>q('[data-match-step="'+dir+'"]').click();
  view.canvas.style.height='180px';
  for (let i=0;i<11;i++) step(1);
  const control=member('.uml-member-walk').getBoundingClientRect();
  const fieldBox=member('.picked').getBoundingClientRect(),area=view.canvas.getBoundingClientRect();
  check(control.top>=area.top-1 && control.bottom<=fieldBox.top+1 && fieldBox.bottom<=area.bottom+1,
    'keep both the current field and the controls visible in a short split');
  view.canvas.style.height='';
  searchMembers();q('.uml-member-current').click();
  const linksOnly=()=>q('.uml-linked-only');
  linksOnly().click();
  check(choices().length===3 && linksOnly().getAttribute('aria-pressed')==='true','skip ordinary fields and keep parallel links');
  filterMembers('#1');check(!choices().length,'the member number must not bypass the link filter');
  filterMembers('');
  const beforeWalk=view.back.length;
  choices()[0].click();
  const sameMatches=view.memberMatch.rows;
  check(q('.uml-hit.picked').dataset.umlEdge==='0' && member('.uml-member-walk output').textContent.includes('1 / 3'),
    'start a filtered walk at the first declaration');
  const sameWire=q('button[data-uml-edge="1"]');
  step(1);
  check(sameWire===q('button[data-uml-edge="1"]') && sameWire.classList.contains('picked') &&
    q('.uml-hit.picked').dataset.umlEdge==='1','change links on a shared field without replacing its card');
  step(1);
  check(member('.uml-evidence').dataset.memberIndex==='4997' && q('.uml-hit.picked').dataset.umlEdge==='2',
    'follow the link across field pages');
  step(1);step(-1);
  check(view.memberMatch.rows===sameMatches && view.memberMatch.at===2 && events.length===count &&
    view.back.length===beforeWalk+1,'wrap both ways with one history entry, cached results and no source jumps');
  q('.uml-back').click();searchMembers();
  check(!view.memberMatch.linked && q('.uml-member-dialog input').value==='slot',
    'back restores the previous field filter');
  q('.uml-member-dialog .uml-find-bar button:last-child').click();q('.uml-forward').click();searchMembers();
  check(linksOnly().getAttribute('aria-pressed')==='true' && q('.uml-member-dialog [aria-current]').dataset.result==='edge:2',
    'forward restores the relationship filter and last match');
  q('.uml-member-dialog .uml-find-bar button:last-child').click();
  const chosen=view.memberMatch.rows;
  view.visit('a');view.visit('bus');q('.uml-history').click();
  const saved=q('[data-history-step="-2"]');
  check(saved.textContent.includes('#4998') && saved.textContent.includes('device') && saved.textContent.includes('L4999'),
    'describe the exact relationship in diagram history');
  saved.click();
  check(view.memberMatch.rows===chosen && view.memberMatch.at===2 && member('.uml-evidence').dataset.memberIndex==='4997',
    'resume cached field matches and the chosen range after a multi-step jump');
  q('button[data-uml-edge="1"]').click();
  check(view.memberMatch.at===1 && member('.uml-evidence').dataset.memberIndex==='4888',
    'an explicit wire disambiguates parallel fields and retains its rank');
  member('[data-member-index="4888"]').click();
  check(view.memberMatch.at===1 && q('.uml-hit.picked').dataset.umlEdge==='1',
    'clicking the shared declaration preserves the chosen wire');
  step(1);
  q('.uml-member-walk button:last-child').click();
  check(!q('.uml-member-walk') && !q('.uml-member-hit') && q('.uml-hit.picked').dataset.umlEdge==='2',
    'finish the walk without losing the selected line');
  searchMembers();
  filterMembers('slot');choices()[0].click();
  member('[data-member-index="1"]').click();
  const ordinary=view.memberMatch.rows;
  const calls=events.length;
  editor.focus();
  check(view.memberMatch.at===1 && view.follow_line(4002,record.file) && document.activeElement===editor &&
    view.memberMatch.rows===ordinary && member('.picked').dataset.memberIndex==='4000' && events.length===calls,
    'click and follow ordinary matches without replacing the query or sending an editor command');
  searchMembers();
  view.update(local,true,uri,6);
  check(!q('.uml-member-dialog') && member('.uml-member-find').disabled,'close and disable stale member lookups');
  editor.remove();view.dispose();view.root.remove();
}

function check_adjacent_picker(check,t) {
  const jumps=[],view=ZephyrClassDiagram.mount({t,onLine:(...args)=>jumps.push(args)});
  const q=s=>view.root.querySelector(s),source='file:///hub.h';
  document.body.append(view.root);
  const nodes=Array.from({length:26},(_,i)=>({
    id:'n'+i,name:i?'Type'+i:'Hub',kind:'struct',line:i+1,members:[],file:'file:///owner'+i+'.h'
  }));
  const edges=[],graph={nodes,edges};
  function link(from,to,label,line) {
    const owner=nodes[from];
    const member=owner.members.push({name:'struct '+nodes[to].name+' *'+label,line})-1;
    edges.push({from:owner.id,to:nodes[to].id,label,line,member,kind:'association'});
  }
  for (let i=1;i<26;i++) link(0,i,'device'+i,30+i);
  nodes[24].members=Array.from({length:5000},(_,i)=>({name:'int item'+i,line:100+i}));
  link(24,0,'active',5101);link(24,0,'backup',5101);link(0,0,'loop',62);
  for (let i=1;i<=7;i++) for(let j=8;j<=13;j++) link(i,j,'test'+j,5500+j);
  view.update(graph,false,source,1);
  const open=()=>q('.uml-adjacent-find').click(),dialog=()=>q('.uml-adjacent-dialog');
  const rows=()=>dialog().querySelectorAll('.uml-find-results button');
  const select=kind=>dialog().querySelector('[data-kind="'+kind+'"]').click();
  const filter=s=>{const field=dialog().querySelector('input');field.value=s;field.dispatchEvent(new Event('input'));};
  const close=()=>dialog().querySelector('.uml-find-bar button:last-child').click();
  check(!view.index.adjacent && q('.uml-adjacent-find').textContent==='1 / 7','relationship index stays lazy');
  open();
  check(dialog().open && rows().length===10 && dialog().scrollWidth<=dialog().clientWidth+1 &&
    dialog().querySelector('.uml-find-seek').max==='3','page only one bounded group of adjacent hits');
  const cached=view.index.adjacent.get('n0');
  select('outgoing');
  dialog().querySelector('.uml-find-bar:last-child button:last-child').click();
  const outgoing=rows()[0].dataset.result;
  select('self');select('outgoing');
  check(rows()[0].dataset.result===outgoing && dialog().querySelector('.uml-find-seek').value==='2',
    'retain each direction independently');
  select('incoming');check(rows().length===2,'separate reverse links from forward and self links');
  filter('owner24.h L5101 #6');
  check(rows().length===2 && rows()[1].textContent.includes('Type24.backup → Hub'),'search by owner, same line and exact group');
  filter('#1');check(rows().length===0,'a group filter intersects the direction');
  filter('backup');rows()[0].click();
  check(!dialog() && view.focus==='n0' && view.page===5 && q('.uml-hit.picked').dataset.umlEdge==='26' &&
    q('.uml-evidence').dataset.memberIndex==='5001' && q('.uml-evidence').closest('.uml-card').dataset.owner==='n24',
    'jump directly to the owner on a distant page without changing the focus type');
  const wire=q('button[data-uml-edge="25"]'),center=q('.uml-focus');
  open();
  check(view.index.adjacent.get('n0')===cached && dialog().querySelector('input').value==='backup' &&
    rows()[0].hasAttribute('aria-current') && dialog().querySelector('[data-kind=incoming]').getAttribute('aria-pressed')==='true',
    'reuse the local index and resume the chosen search');
  filter('active');
  const peek=dialog().querySelector('.uml-find-current');
  check(peek && !peek.hidden,'offer to revisit the selected link outside the filter');
  peek.click();
  check(dialog().querySelector('[aria-current]').dataset.result==='edge:26' && !view.index.rows &&
    dialog().scrollWidth<=dialog().clientWidth+1,'show the exact incoming declarator without a global index');
  peek.click();
  check(dialog().querySelector('input').value==='active' && rows().length===1 && rows()[0].dataset.result==='edge:25' &&
    dialog().querySelector('[data-kind=incoming]').getAttribute('aria-pressed')==='true','restore the incoming filter');
  rows()[0].click();
  check(q('.uml-focus')===center && q('button[data-uml-edge="25"]')===wire && wire.classList.contains('picked'),
    'reuse cards and the exact parallel wire when the group stays visible');
  q('.uml-back').click();open();
  check(dialog().querySelector('input').value==='backup','history restores the chosen adjacency filter');
  filter('');select('self');check(rows().length===1,'show a self link once');rows()[0].click();
  check(view.page===6 && q('.uml-hit.picked').dataset.umlEdge==='27','jump to a loop');
  open();select('outgoing');filter('device23 L53');rows()[0].click();
  check(view.focus==='n0' && q('.uml-focus .uml-evidence').dataset.memberIndex==='22' && !view.index.memberLists &&
    !view.index.rows && !view.index.lines && !jumps.length,'show an offscreen forward field without global indexing or source jumps');
  check(!q('.uml-adjacent-walk'),'a single match keeps the ordinary group controls');
  const step=by=>q('[data-link-step="'+by+'"]'),bar=()=>q('.uml-adjacent-walk'),progress=()=>bar().querySelector('output').textContent;
  const before=view.back.length;
  open();filter('');select('incoming');filter('L5101');rows()[1].click();
  const matches=view.adjacentWalk.rows,activeWire=q('button[data-uml-edge="25"]'),nav=bar();
  check(progress()===t('传入','Incoming')+' 2 / 2' && nav.scrollWidth<=nav.clientWidth+1,
    'replace group arrows with current filter controls inside a narrow footer');
  step(1).click();
  check(q('button[data-uml-edge="25"]')===activeWire && activeWire.classList.contains('picked') &&
    q('.uml-evidence').dataset.memberIndex==='5000' && q('.uml-hit.picked').dataset.umlEdge==='25' &&
    progress().endsWith('1 / 2') && document.activeElement===step(1),'wrap between two declarations on one line and keep arrow focus');
  step(-1).click();
  check(bar()===nav && view.adjacentWalk.rows===matches && view.back.length===before+1 &&
    q('.uml-evidence').dataset.memberIndex==='5001','reuse controls, rows and history on each step');
  q('.uml-back').click();
  check(!bar() && q('.uml-hit.picked').dataset.umlEdge==='22','one back action returns to the previous relationship');
  q('.uml-forward').click();
  check(progress().endsWith('2 / 2') && q('.uml-hit.picked').dataset.umlEdge==='26','forward resumes the walk');
  open();check(dialog().querySelector('input').value==='L5101' && rows()[1].hasAttribute('aria-current'),
    'reopen at the exact match and filter');
  const byType=()=>q('.uml-by-type').click(),types=()=>q('.uml-peer-back').click();
  const peer=id=>q('[data-peer="'+id+'"]');
  byType();
  check(rows().length===1 && dialog().getAttribute('aria-label').includes(t('相邻类型','Adjacent types')) &&
    peer('n24').hasAttribute('aria-current') &&
    peer('n24').textContent.includes(t('传入','Incoming')+' 2'),'fold the two filtered reverse fields into one source type');
  filter('');select('all');
  check(rows().length===10 && dialog().querySelector('.uml-find-seek').max==='3','page the grouped types independently');
  dialog().querySelector('.uml-find-bar:last-child button:last-child').click();
  dialog().querySelector('.uml-find-bar:last-child button:last-child').click();
  check(peer('n24').textContent.includes(t('传出','Outgoing')+' 1') && peer('n0').textContent.includes(t('自身','Self')+' 1'),
    'keep reciprocal and self directions distinct and count a loop only once');
  peer('n24').click();
  check(rows().length===3 && q('.uml-peer-back').textContent.includes('Type24') && q('[data-kind=self]').disabled &&
    dialog().scrollWidth<=dialog().clientWidth+1,'drill into a single peer, retaining its own direction totals');
  types();
  check(peer('n24')===document.activeElement && jumps.length===0 && view.back.length===before+1,
    'return to the same type page and focus without touching the diagram or editor');
  peer('n25').click();
  {
    const toggle=dialog().querySelector('.uml-find-current');
    toggle.click();check(dialog().querySelector('[aria-current]').dataset.result==='edge:26','peek at a field beyond the chosen peer');
    toggle.click();check(rows().length===1 && rows()[0].dataset.result==='edge:24','restore exact type scope after preview');
  }
  types();peer('n24').click();
  rows()[1].click();
  const scoped=view.adjacentWalk.rows;
  step(-1).click();step(-1).click();
  check(view.selected==='edge:26' && view.adjacentWalk.rows===scoped && progress().endsWith('3 / 3'),
    'wrap within the selected type, not the entire hub');
  q('.uml-back').click();q('.uml-forward').click();open();
  check(rows().length===3 && !q('.uml-peer-back').hidden && q('.uml-peer-back').textContent.includes('Type24') &&
    dialog().querySelector('[aria-current]').dataset.result==='edge:26' && progress().endsWith('3 / 3'),
    'back and forward restore a peer walk by identity');
  select('incoming');filter('L5101 #6');rows()[1].click();
  const swap=()=>q('.uml-peer-swap').click(),pair=view.adjacentWalk.rows,positions=view.adjacentWalk.positions;
  swap();
  check(view.focus==='n24' && view.page===0 && view.selected==='edge:26' &&
    progress()===t('传出','Outgoing')+' 2 / 2' && view.adjacentFilter.query==='L5101 #1' &&
    view.adjacentFilter.peer==='n0' && view.adjacentWalk.rows[1].detail.startsWith('#1 · ') &&
    view.adjacentWalk.positions===positions && !view.index.adjacent.has('n24') && !view.index.rows && !jumps.length,
    'swap the focused type and filtered direction, retaining the exact field without indexing the reverse hub');
  check(document.activeElement===q('.uml-peer-swap') && bar().scrollWidth<=bar().clientWidth+1 &&
    bar().querySelector('.uml-adjacent-find span').textContent.startsWith('backup'),
    'keep the active field readable and the swap control focused in a narrow split');
  step(1).click();
  check(view.selected==='edge:25' && q('.uml-evidence').dataset.memberIndex==='5000','continue with the first field on the new side');
  swap();
  check(view.focus==='n0' && view.page===5 && view.selected==='edge:25' && view.adjacentWalk.rows===pair &&
    view.adjacentFilter.query==='L5101 #6' && progress()===t('传入','Incoming')+' 1 / 2',
    'reverse again with the original match array, coordinates and a new active field');
  q('[data-uml-pivot="n24"]').click();open();
  check(rows().length===2 && dialog().querySelector('input').value==='L5101 #1' &&
    dialog().querySelector('[data-kind=outgoing]').getAttribute('aria-pressed')==='true',
    'the header pivot resumes the same scoped walk even at a single-page peer');
  rows()[1].click();
  check(view.adjacentFilter.peer==='n0' && !!q('.uml-peer-swap'),'choosing a new field at the single peer retains the swap');
  bar().querySelector('button:last-child').click();
  check(!bar() && document.activeElement===q('button.picked'),'closing on a single page leaves focus on the selected link');
  q('.uml-back').click();q('.uml-back').click();
  check(view.focus==='n0' && view.adjacentFilter.peer==='n24' && progress().endsWith('1 / 2'),
    'back restores the original perspective and field after a pivot and another selection');
  open();
  types();byType();
  filter('');select('outgoing');rows()[0].click();
  const crossing=step(-1),trail=view.back.length;
  crossing.click();
  check(view.page===6 && q('.uml-hit.picked').dataset.umlEdge==='24' && q('.uml-evidence').dataset.memberIndex==='24' &&
    progress().endsWith('25 / 25') && document.activeElement===crossing,'skip six groups and keep the same arrow');
  step(1).click();
  q('.uml-focus [data-member-index="1"]').click();
  check(progress().endsWith('2 / 25') && q('.uml-hit.picked').dataset.umlEdge==='1','follow a unique field to its active wire');
  q('button[data-uml-edge="2"]').click();
  check(progress().endsWith('3 / 25') && jumps.length===2 && jumps[1][1]===nodes[0].file,
    'picking a visible link updates the active ordinal and opens the declaring file');
  step(1).click();step(1).click();
  check(view.page===1 && q('.uml-hit.picked').dataset.umlEdge==='4' && view.back.length===trail && jumps.length===2,
    'continue from the picked relationship across pages without jumping into the editor');
  bar().querySelector('button:last-child').click();
  check(!bar() && q('.uml-adjacent-find').textContent==='2 / 7' && document.activeElement===q('.uml-adjacent-find') &&
    q('.uml-hit.picked').dataset.umlEdge==='4','finish at the selected wire and recover ordinary group navigation');
  open();filter('device');rows()[0].click();q('[data-uml-type]').click();
  check(!bar() && !q('.uml-link-hit'),'stop the walk when selecting an unrelated declaration');
  open();select('incoming');rows()[0].click();
  q('.uml-hit[data-uml-edge="26"]').dispatchEvent(new MouseEvent('click'));
  check(jumps.at(-1)[1]===nodes[24].file && view.follow_line(5101,nodes[24].file) && view.focus==='n0' &&
    progress().endsWith('2 / 2') && !q('button[data-uml-edge="22"].uml-link-hit'),
    'incoming wire uses its owner file and keeps the selected declarator on a shared line');
  for (let i=1;i<=7;i++) {view.visit('n'+i);open();close();}
  check(view.index.adjacent.size===6 && !view.index.adjacent.has('n0'),'evict older local indexes across types');
  open();view.update(graph,true,source,1);
  check(!dialog() && q('.uml-adjacent-find').disabled,'invalidate open relationship searches on stale code');
  view.update(graph,false,source,2);
  check(!view.index.adjacent,'discard adjacency rows on a new source revision');
  for (let i=26;i<539;i++) {
    nodes.push({id:'n'+i,name:'Peer'+i,kind:'struct',line:i+8000,members:[]});
    for (let j=0;j<4;j++) link(i,0,'field'+j,9000+i*4+j);
  }
  view.update(graph,false,source,3);view.visit('n0');open();
  check(rows().length===10 && !view.index.adjacent.has('n0') && !view.index.rows,
    'show oversized hubs a page at a time without retaining more than 2048 relationship rows');
  byType();
  check(rows().length===10 && dialog().querySelector('.uml-find-seek').max==='54' && !view.index.adjacent.has('n0'),
    'group oversized hubs on demand without caching the hub');
  close();
  nodes[27].name=nodes[26].name='SameName';nodes[27].file='file:///other.h';
  view.update(graph,false,source,4);open();filter('SameName');byType();
  check(rows().length===2 && peer('n27').textContent.includes('other.h'),'same-named types in different headers stay distinct');
  peer('n27').click();rows()[0].click();
  check(view.adjacentWalk.rows.length===4 && view.adjacentWalk.rows.every(row=>row.edge.from==='n27') &&
    !view.index.adjacent.has('n0') && !view.index.rows,'field walk uses the peer identity, not the display name');
  open();types();peer('n26').click();close();
  check(view.adjacentFilter.peer==='n27','cancelling another peer search keeps the committed type walk');
  view.dispose();view.root.remove();
}

function check_parallel_fields(check,t) {
  const jumps=[],columns=[],view=ZephyrClassDiagram.mount({t,onLine:(line,file,column)=>{jumps.push(line);columns.push(column);}});
  const q=s=>view.root.querySelector(s),uri='file:///ports.h';
  document.body.append(view.root);
  const members=Array.from({length:1200},(_,i)=>({name:'struct Port *rx_'+(i+1),line:i+100}));
  const nodes=[{id:'hub',name:'Controller',kind:'struct',line:1,members},
    {id:'port',name:'Port',kind:'struct',line:2,members:[]}];
  const edges=members.map(({line},i)=>({from:'hub',to:'port',member:i,line,label:'rx_'+(i+1),kind:'association'}));
  edges[17].column=14;
  view.update({nodes,edges},false,uri,1);
  const plan=view.index.plans.get('hub');
  check(plan.pages.length===240 && !view.index.rows && !view.index.adjacent && !plan.fieldPages && view.connections.length===5 &&
    view.grid.querySelectorAll('.uml-hit').length===5 && view.grid.clientHeight<1200,'bound a 1200-field pair before building search rows');
  const seek=()=>q('.uml-relationship-seek input');
  const preview=value=>{
    seek().value=String(value);
    seek().dispatchEvent(new Event('input'));
    return seek().getAttribute('aria-valuetext');
  };
  const commit=()=>seek().dispatchEvent(new Event('change'));
  const field=q('[data-uml-member]');
  check(seek().max==='240' && preview(240).includes('rx_1196 … rx_1200') && q('[data-uml-member]')===field &&
    !q('.uml-relationship-seek span').hidden && view.page===0 && !view.index.rows && !view.index.adjacent,
    'dragging previews the page plan without drawing or indexing');
  preview(1);
  check(q('.uml-relationship-seek span').hidden,'returning to the original group dismisses preview without a change event');
  preview(240);
  commit();
  check(view.page===239 && q('[data-uml-member]').dataset.memberIndex==='1195' && seek()===document.activeElement &&
    !view.back.length && !jumps.length && seek().getBoundingClientRect().width>100,'commit once and keep the group slider focused');
  preview(1);commit();
  q('.uml-footer button:last-child').click();
  check(q('.uml-adjacent-find').textContent.includes('6–10 / 1200') && q('[data-uml-member]').dataset.memberIndex==='5' &&
    q('button[data-uml-edge]').dataset.umlEdge==='5' && view.index.plans.get('hub')===plan,'advance the compact declarations with the wires');
  const canvas=view.canvas.getBoundingClientRect();
  if (canvas.width>=575) {
    const wire=q('path[data-uml-edge="5"]'),point=wire.getPointAtLength(0).matrixTransform(wire.getScreenCTM());
    const field=q('[data-member-index="5"]').getBoundingClientRect();
    check(Math.abs(point.y-field.top-field.height/2)<1,'anchor the parallel wire to its field');
  }
  q('[data-uml-pivot="port"]').click();
  check(view.page===1 && !view.selected && q('button[data-uml-edge]').dataset.umlEdge==='5',
    'preserve the browsed batch without an arbitrary selection on pivot');
  q('.uml-back').click();
  q('.uml-adjacent-find').click();
  const search=q('.uml-adjacent-dialog input');
  search.value='#240';search.dispatchEvent(new Event('input'));
  q('[data-result="edge:1199"]').click();
  check(q('.uml-evidence').dataset.memberIndex==='1199' && view.page===239 && !view.index.rows,'pick the exact last declaration locally');
  const depth=view.back.length;
  check(seek().max==='5' && seek().value==='5' && preview(2).includes('rx_1197') && view.selected==='edge:1199',
    'preview is limited to matching links');
  commit();
  check(view.selected==='edge:1196' && seek()===document.activeElement && q('.uml-evidence').dataset.memberIndex==='1196' &&
    view.back.length===depth,'seek in the filtered list without adding history');
  preview(5);commit();
  q('[data-link-step="1"]').click();
  check(q('.uml-hit.picked').dataset.umlEdge==='1195' && seek().value==='1','walk just the final batch and synchronize the slider');
  q('[data-uml-pivot="port"]').click();
  check(view.page===239 && q('.uml-hit.picked').dataset.umlEdge==='1195' && q('.uml-peer-swap') &&
    q('.uml-adjacent-walk output').textContent.endsWith('1 / 5'),'pivot to the reverse page and keep the walk on a single pair');
  q('.uml-back').click();
  check(view.page===239 && q('.uml-adjacent-walk output').textContent.endsWith('1 / 5'),'restore the filtered group in history');
  check(view.follow_line(105,uri) && view.page===1 && q('.uml-hit.picked').dataset.umlEdge==='5' &&
    q('.uml-evidence').dataset.memberIndex==='5' && !jumps.length,'the source index and local picker agree on the same page');
  const previewResults=()=>{
    const dialog=q('.uml-finder[open]'),slider=dialog.querySelector('.uml-find-seek');
    const hint=dialog.querySelector('.uml-find-preview'),row=()=>dialog.querySelector('[data-result]');
    const first=row(),selected=view.selected,depth=view.back.length;
    check(!slider.hidden && slider.max==='120' && slider.clientWidth>80,'offer a usable slider for large result lists');
    slider.focus();
    const drag=value=>{slider.value=String(value);slider.dispatchEvent(new Event('input'));};
    const start=slider.value,width=slider.clientWidth;
    drag(72);slider.dispatchEvent(new Event('pointercancel'));
    check(slider.value===start && hint.hidden && row()===first,'cancel a drag without changing the selection');
    for (let i=2;i<=120;i++) drag(i);
    check(!hint.hidden && hint.textContent.includes('rx_1191') && hint.textContent.includes('L1299') &&
      slider.getAttribute('aria-valuetext').includes('1191–1200') && dialog.scrollWidth<=dialog.clientWidth+1 &&
      first===row() && width===slider.clientWidth,'preview boundary fields and locations without mounting intermediate pages');
    drag(start);
    check(hint.hidden && row()===first,'return to the original rank without a change event');
    drag(120);slider.dispatchEvent(new Event('change'));
    check(row().dataset.result==='edge:1190' && hint.hidden && slider===document.activeElement &&
      dialog.querySelectorAll('[data-result]').length===10 && view.selected===selected &&
      view.back.length===depth && !jumps.length,'commit only the desired result page, leaving the diagram alone');
  };
  q('.uml-find').click();q('[data-kind=relations]').click();
  previewResults();
  const tab=id=>q('.uml-finder[open] [data-kind="'+id+'"]').click();
  const list=q('.uml-finder[open] .uml-find-results');
  list.style.maxHeight='125px';list.scrollTop=83;
  const top=list.scrollTop,node=list.firstElementChild;
  tab('relations');
  check(node===list.firstElementChild && top>0,'the active tab does not repaint or reset the list');
  const peek=q('.uml-finder[open] .uml-find-current'),originalGrid=q('.uml-focus');
  check(peek && !peek.hidden,'offer a way to compare a remote page with the selected relationship');
  peek.click();
  check(list.querySelector('[aria-current]').dataset.result==='edge:5' && peek.textContent===t('返回结果','Back to results') &&
    view.selected==='edge:5' && q('.uml-focus')===originalGrid && !jumps.length,'preview just the active item without touching the diagram');
  peek.click();
  check(list.firstElementChild.dataset.result==='edge:1190' && list.scrollTop===top &&
    q('[data-kind=relations]').getAttribute('aria-pressed')==='true','restore the exact page, scroll and tab');
  peek.click();q('.uml-finder[open] .uml-find-bar button').click();q('.uml-find').click();
  check(list.firstElementChild.dataset.result==='edge:1190' && list.scrollTop===top,'closing during comparison keeps the original result list');
  tab('members');q('.uml-finder[open] .uml-find-bar:last-child button:last-child').click();
  list.scrollTop=46;
  const memberTop=list.scrollTop,memberFirst=list.firstElementChild.dataset.result;
  tab('types');tab('relations');
  check(list.firstElementChild.dataset.result==='edge:1190' && list.scrollTop===top,
    'restore the last relationship page and its scroll offset after comparing types');
  tab('members');
  check(list.firstElementChild.dataset.result===memberFirst && memberTop>0 && list.scrollTop===memberTop,
    'independent member position survives a round trip');
  const query=q('.uml-finder[open] input'),lookup=view.index.ranks;
  query.value='rx_22';query.dispatchEvent(new Event('input'));tab('relations');
  check(list.firstElementChild.dataset.result==='edge:21' && !list.scrollTop,'discard every previous page on query changes');
  peek.click();peek.click();
  check(lookup && view.index.ranks===lookup && list.firstElementChild.dataset.result==='edge:21' && query.value==='rx_22',
    'preview reuses the selection index and restores the filtered page');
  query.value='';query.dispatchEvent(new Event('input'));tab('members');
  check(q('.uml-finder[open] .uml-find-seek').value==='1','clearing search starts a fresh comparison');
  tab('relations');
  query.value='rx_';query.dispatchEvent(new Event('input'));
  const slider=q('.uml-finder[open] .uml-find-seek');
  slider.value=slider.max;slider.dispatchEvent(new Event('change'));
  list.scrollTop=140;
  const visible=list.querySelector('[data-result="edge:1194"]');
  visible.scrollIntoView({block:'nearest'});
  const offset=list.scrollTop;
  visible.click();
  q('.uml-find').click();
  check(list.scrollTop===offset && offset>0,'reopen at the chosen row with surrounding context');
  tab('members');query.value='L106';query.dispatchEvent(new Event('input'));
  list.querySelector('[data-result="edge:6"]').click();
  const last=list.firstElementChild;
  q('.uml-back').click();
  check(view.selected==='edge:1194' && last===list.firstElementChild,'history does not repaint a closed finder');
  q('.uml-find').click();
  check(query.value==='rx_' && slider.value==='120' && list.scrollTop===offset &&
    q('[data-kind=relations]').getAttribute('aria-pressed')==='true' && list.querySelector('[aria-current]').dataset.result==='edge:1194',
    'back restores the query, category, page, selected relationship and its exact offset');
  q('.uml-finder[open] .uml-find-bar button').click();q('.uml-forward').click();q('.uml-find').click();
  check(query.value==='L106' && q('[data-kind=members]').getAttribute('aria-pressed')==='true' &&
    list.querySelector('[aria-current]').dataset.result==='edge:6','forward restores a separate member search');
  q('.uml-finder[open] .uml-find-bar button').click();q('.uml-history').click();
  q('[data-history-step="-2"]').click();
  check(view.selected==='edge:5','jump back across both committed searches');
  q('.uml-find').click();query.value='';query.dispatchEvent(new Event('input'));
  list.style.maxHeight='';tab('types');
  check(q('.uml-finder[open] .uml-find-seek').hidden,'short categories stay compact');
  const path=q('[data-result="type:port"]').nextElementSibling;
  check(path.textContent.endsWith(' · 1'),'a paged pair is still a single semantic hop');
  path.click();q('.uml-path-open').click();
  check(!q('.uml-by-step'),'avoid a redundant step switch for a single type pair');
  previewResults();
  const filter=q('.uml-path-dialog input');
  filter.value='L1299';filter.dispatchEvent(new Event('input'));
  q('.uml-path-current').click();
  check(q('.uml-path-dialog [aria-current]') && view.path.query==='L1299','preview the current link without clearing the path query');
  q('.uml-path-current').click();
  check(filter.value==='L1299','restore the path filter');
  q('.uml-path-dialog [data-result="edge:1199"]').click();
  const pathBar=q('.uml-path'),origin=view.back.length;
  const pathEditor=document.createElement('input');document.body.append(pathEditor);pathEditor.focus();
  check(view.follow_line(110,uri) && view.page===2 && q('.uml-path')===pathBar && view.pathBar.picker.value==='10' &&
    document.activeElement===pathEditor && view.back.length===origin && !jumps.length,
    'follow the editor across parallel pages without discarding the path or stealing focus');
  pathEditor.remove();
  q('[data-more]').click();
  check(q('[data-member-index="1"]').classList.contains('uml-link-hit'),'identify a path field from another batch');
  q('[data-member-index="1"]').click();
  check(view.page===0 && q('.uml-path')===pathBar && view.pathBar.picker.value==='1' && jumps[0]===101 &&
    q('.uml-evidence')===document.activeElement && view.back.length===origin,
    'pick a field on the same path and keep the exact declaration focused');
  q('.uml-path-open').click();
  check(q('.uml-path-dialog[open] [aria-current]').dataset.result==='edge:1','reopen the path at the new position');
  q('.uml-path-dialog .uml-find-bar button:last-child').click();
  q('.uml-path > button:last-child').click();
  check(!q('.uml-link-hit') && view.page===1 && q('.uml-hit.picked').dataset.umlEdge==='5','return to the original group in one hop');
  q('.uml-forward').click();
  check(q('.uml-path-open').value==='1' && view.follow_line(1299,uri),'resume the selected path without replaying it');
  q('[data-more]').click();
  q('button[data-uml-edge].picked').click();
  check(view.page===239 && jumps.length===2 && jumps.at(-1)===1299,'the route picker reaches every declaration, opening source only on click');
  // The source index is keyed by declaring type. Browsing incoming links
  // must still stay on the target, even as the editor changes groups.
  view.visit('port',true);
  q('.uml-adjacent-find').click();
  q('.uml-adjacent-dialog [aria-current]').click();
  const back=view.back.length,links=view.adjacentWalk.rows;
  const rank=()=>q('.uml-adjacent-walk output')?.textContent;
  const source=document.createElement('input');document.body.append(source);source.focus();
  check(view.follow_line(122,uri) && view.focus==='port' && view.page===4 && rank()?.endsWith('23 / 1200') &&
    document.activeElement===source && jumps.length===2 && view.back.length===back,
    'follow an incoming field across groups without changing owner, history or editor focus');
  source.remove();
  q('[data-more]').click();
  check(view.root.querySelectorAll('button[data-uml-edge].uml-link-hit').length===5 &&
    view.root.querySelectorAll('button[data-member-index].uml-link-hit').length===12,
    'distinguish matching relationships and their fields, including other groups');
  q('[data-member-index="14"]').click();
  check(rank().endsWith('15 / 1200') && view.adjacentWalk.rows===links && view.page===2 &&
    q('.uml-evidence')===document.activeElement && jumps.at(-1)===114,
    'jump back to a matching field and its wire without losing keyboard focus');
  q('.uml-adjacent-walk button:last-child').click();
  check(!q('.uml-link-hit') && q('.uml-hit.picked').dataset.umlEdge==='14','end the walk and remove match decoration');
  const beforeMember=jumps.length;
  view.visit('hub');

  // A card spans twelve fields, but a group shows only five links.
  // Manual picks, source changes and the navigation buttons share one walk.
  view.update({nodes,edges},false,uri,2);
  q('[data-more]').click();q('.uml-member-find').click();
  const fieldSearch=q('.uml-member-dialog input');
  fieldSearch.value='rx_';fieldSearch.dispatchEvent(new Event('input'));
  q('.uml-member-dialog [data-result="edge:0"]').click();
  const filtered=view.memberMatch.rows,history=view.back.length;
  const progress=()=>q('.uml-member-walk output')?.textContent;
  q('[data-member-index="10"]').click();
  check(progress()?.endsWith('11 / 1200') && q('.uml-hit.picked').dataset.umlEdge==='10' && view.page===2 &&
    q('.uml-evidence').dataset.memberIndex==='10' && jumps.at(-1)===110,'a highlighted field moves to its off-page link');
  const end=()=>q('.uml-link-locator [aria-current="location"]')?.dataset.end;
  check(end()==='source','a member match points to its declaration');
  const same=q('.uml-focus');
  q('button[data-uml-edge="11"]').click();
  check(end()==='wire','a manual relationship pick takes precedence over a member match');
  check(progress().endsWith('12 / 1200') && q('.uml-focus')===same && view.memberMatch.rows===filtered &&
    jumps.at(-1)===111,'clicking a matching wire reuses the mounted card');
  const editor=document.createElement('input');document.body.append(editor);editor.focus();
  check(view.follow_line(1299,uri) && document.activeElement===editor && view.page===239 &&
    progress().endsWith('1200 / 1200') && view.back.length===history && jumps.length===beforeMember+2,
    'following a source match across pages keeps the filter without taking editor focus, jumping back or adding history');
  editor.remove();
  q('.uml-member-walk output').click();
  check(q('.uml-member-dialog[open] input').value==='rx_' && q('.uml-member-dialog [aria-current]').dataset.result==='edge:1199',
    'reopen the exact match from the sticky count');
  q('.uml-member-dialog .uml-find-bar button:last-child').click();
  q('[data-match-step="1"]').click();
  check(progress().endsWith('1 / 1200') && view.page===0 && jumps.length===beforeMember+2,'continue stepping from the source match');
  q('.uml-back').click();q('.uml-forward').click();
  check(view.memberMatch.rows===filtered && progress().endsWith('1 / 1200'),'forward recovers the whole walk');
  q('[data-uml-type]').click();
  check(!q('.uml-member-walk') && !view.memberMatch,'stop matching on an unrelated type');

  // Links 11–15 straddle the page break between members 12 and 13.
  view.update({nodes,edges},false,uri,1);
  view.openCards.set('hub',12);
  view.page=2;view.selected='edge:13';view.render();
  const align=(start,end)=>{
    let last=-Infinity;
    for (let i=10;i<15;i++) {
      const visible=i>=start && i<end;
      const field=q('['+(visible?'data-member-index':'data-field-port')+'="'+i+'"]');
      check(field && (visible || field.textContent.includes('rx_'+(i+1))),'provide an unambiguous anchor for each declaration');
      const wire=q('path[data-uml-edge="'+i+'"]');
      const point=wire.getPointAtLength(0).matrixTransform(wire.getScreenCTM());
      const box=field.getBoundingClientRect();
      check(Math.abs(point.y-box.top-box.height/2)<1 && point.y>last,'keep visible and off-page links on distinct ordered rows');
      last=point.y;
    }
  };
  align(12,24);
  q('[data-uml-pivot="port"]').click();
  align(12,24);
  const beforeJump=jumps.length;
  q('[data-field-port="11"]').click();
  check(view.selected==='edge:11' && q('.uml-evidence').dataset.memberIndex==='11' &&
    jumps.length===beforeJump,'go to the previous member page without moving the editor');
  align(0,12);
  q('[data-field-port="13"]').click();
  check(view.selected==='edge:13' && q('.uml-evidence').dataset.memberIndex==='13','return to the exact later field');
  align(12,24);
  q('.uml-back').click();
  check(view.selected==='edge:11','history retains the prior off-page jump');
  align(0,12);

  view.update({nodes:[{...nodes[0],members:members.slice(0,27)},nodes[1]],edges:edges.slice(0,27)},false,uri,3);
  check(view.follow_line(126,uri) && q('.uml-evidence').dataset.memberIndex==='26' &&
    view.root.querySelectorAll('[data-uml-member]').length===5,'a source hop into a medium pair keeps the compact window');
  q('[data-more]').click();
  check(view.root.querySelectorAll('[data-uml-member]').length===27,'an explicit expansion still shows all declarations');

  const extra={id:'local',name:'LocalPort',kind:'struct',line:3,members:[]};
  const prefix={from:'local',to:'port',kind:'association',line:4,label:'near'};
  view.update({nodes:[{...nodes[0],members:members.slice(0,26)},nodes[1],extra],edges:[prefix,...edges.slice(0,26)]},false,uri,4);
  check(view.focus==='port' && view.follow_line(125,uri) && view.page===6 && view.focus==='port',
    'a single declaration on a line follows the incoming group even after a file revision');
  view.visit('hub');
  check(view.follow_line(125,uri) && view.page===5,'select a one-item remainder in the last batch');
  q('[data-uml-pivot="port"]').click();
  check(view.page===6 && q('.uml-hit.picked').dataset.umlEdge==='26','account for preceding groups on the reverse side');
  const reverse=view.index.plans.get('port');
  q('.uml-focus [data-uml-type]').click();
  q('[data-uml-pivot="hub"]').click();
  check(view.page===5 && !view.selected,'one remaining item is not a unique relationship');
  q('[data-uml-pivot="port"]').click();
  check(view.page===6 && view.index.plans.get('port')===reverse,'reuse the reverse page index when returning');

  // The first group on Port belongs to LocalPort. An incoming field from
  // Controller must therefore use its receiver's page, not the owner's page.
  view.update({nodes:[...nodes,extra],edges:[prefix,...edges]},false,uri,5);
  view.visit('hub');
  q('button[data-uml-edge="1"]').click();q('[data-uml-pivot="port"]').click();
  q('[data-more="hub"]').click();q('.uml-member-find').click();
  const incoming=q('.uml-member-dialog input'),beforeSearch=jumps.length;
  incoming.value='rx_120';incoming.dispatchEvent(new Event('input'));
  q('.uml-member-dialog [data-result="edge:1200"]').click();
  const groupIndex=view.index.plans.get('port'),searchDepth=view.back.length,results=view.memberMatch.rows;
  check(view.focus==='port' && view.page===240 && q('.uml-evidence').dataset.memberIndex==='1199' &&
    progress().endsWith('2 / 2') && !view.index.rows && !view.index.lines && !view.index.adjacent,
    'find an incoming field on the last group without switching types or building a global index');
  q('[data-match-step="1"]').click();
  check(view.focus==='port' && view.page===24 && q('.uml-hit.picked').dataset.umlEdge==='120' &&
    progress().endsWith('1 / 2') && view.index.plans.get('port')===groupIndex && view.memberMatch.rows===results,
    'step through a neighbour’s matches in the receiving type’s existing page plan');
  q('[data-match-step="-1"]').click();
  check(view.page===240 && view.focus==='port' && view.back.length===searchDepth && jumps.length===beforeSearch,
    'return through matches without opening source or recording each step');
  q('.uml-back').click();
  check(view.focus==='port' && view.page===1 && view.selected==='edge:1' && !view.memberMatch,
    'Back restores the original incoming group');
  q('.uml-forward').click();
  check(view.focus==='port' && view.page===240 && view.memberMatch.rows===results &&
    view.follow_line(219,uri) && view.page===24 && view.focus==='port' && progress().endsWith('1 / 2'),
    'Forward restores the incoming search and the editor follows another matching field on that side');
  q('.uml-back').click();
  const cursor=document.createElement('input');document.body.append(cursor);cursor.focus();
  const cursorDepth=view.back.length;
  check(view.follow_line(113,uri,13) && view.focus==='port' && view.page===3 &&
    view.selected==='edge:14' && q('.uml-evidence').dataset.memberIndex==='13' && !view.memberMatch,
    'without a filter, follow a unique incoming field to the receiver page with its own group offset');
  const receiver=q('.uml-focus'),sender=q('[data-owner="hub"]'),anchor=q('button[data-uml-edge="12"]');
  check(q('[data-field-port="11"]') && view.follow_line(111,uri) &&
    q('.uml-evidence').dataset.memberIndex==='11' && view.selected==='edge:12' && view.focus==='port' &&
    q('.uml-focus')===receiver && q('[data-owner="hub"]')===sender && q('button[data-uml-edge="12"]')===anchor,
    'reveal the declaration across member pages without replacing either card or the wire control');
  check(view.follow_line(111,uri) && view.back.length===cursorDepth+2 && document.activeElement===cursor &&
    jumps.length===beforeSearch,'cursor echoes add no history, never open source and keep focus in the editor');
  cursor.remove();
  q('.uml-back').click();
  check(view.focus==='port' && view.selected==='edge:14' && q('.uml-evidence').dataset.memberIndex==='13',
    'Back restores the previous member page on the same incoming group');
  q('.uml-forward').click();
  check(view.focus==='port' && view.selected==='edge:12' && q('.uml-evidence').dataset.memberIndex==='11',
    'Forward restores the member at the other side of the page break');

  // An expanded declaration list has twelve rows, a dense group five wires.
  // Preview the destination while keeping the current cards undisturbed.
  const activeCard=q('[data-owner="hub"]'),groupDepth=view.back.length;
  const ports=()=>Array.from(view.grid.querySelectorAll('[data-field-port]'),field=>field.dataset.fieldPort).join(',');
  preview(241);
  check(q('[data-owner="hub"]')===activeCard && view.openCards.get('hub')===0 && view.selected==='edge:12',
    'previewing a distant group leaves the expanded member page and selection alone');
  commit();
  check(view.openCards.get('hub')===1188 && !ports() && !view.selected && view.focus==='port' &&
    q('[data-member-index="1199"]') && seek()===document.activeElement,
    'commit the last incoming group with all five declarations and keep slider focus');
  preview(3);commit();
  check(view.openCards.get('hub')===0 && !ports(),'return to a group inside the first member page');
  q('.uml-footer button:last-child').click();
  const range=()=>q('.uml-member-find').textContent;
  const pageMembers=direction=>q('[data-member-page="'+direction+'"]').click();
  check(view.openCards.get('hub')===6 && !ports() && range()==='7–18 / 1200',
    'show the whole group across a standard page break without adding extra field rows');
  pageMembers('prev');
  check(range()==='1–6 / 1200' && q('[data-member-page=prev]').disabled,'clip the preceding page without overlap');
  pageMembers('next');pageMembers('next');
  check(range()==='19–24 / 1200','resume the remaining rows immediately after the shifted group');
  pageMembers('next');
  check(range()==='25–36 / 1200','leave unrelated member pages on their standard boundaries');
  pageMembers('prev');pageMembers('prev');
  check(range()==='7–18 / 1200' && !ports(),'return to the same full group after manual paging');
  q('.uml-footer button:last-child').click();
  check(range()==='13–24 / 1200','a group within one ordinary page no longer needs the shifted window');
  q('.uml-footer button:first-of-type').click();
  check(view.openCards.get('hub')===6 && !ports() && view.back.length===groupDepth && jumps.length===beforeSearch,
    'both group buttons use the same member alignment without adding source jumps or history');
  const sameField=q('[data-member-index="11"]');
  check(view.follow_line(111,uri) && q('.uml-evidence')===sameField && range()==='7–18 / 1200',
    'following source reuses the aligned window');
  q('.uml-member-find').click();
  const box=q('.uml-member-dialog input');
  box.value='#15';box.dispatchEvent(new Event('input'));q('.uml-member-dialog [data-result]').click();
  check(range()==='7–18 / 1200' && q('.uml-evidence').dataset.memberIndex==='14','local search stays in this window');
  q('.uml-member-find').click();
  check(q('.uml-member-dialog input').value==='#15','reopen the exact query on an aligned page');
  q('.uml-member-dialog .uml-find-bar button:last-child').click();
  q('[data-uml-pivot="hub"]').click();preview(1);commit();q('.uml-back').click();
  check(view.focus==='port' && range()==='7–18 / 1200' && !ports(),'history restores the aligned page and its boundaries');
  pageMembers('prev');check(range()==='1–6 / 1200','restored windows retain the preceding short page');
  pageMembers('next');

  // The receiver has an extra leading group, so the same field has a
  // different destination number at the other end of the relationship.
  const remote=name=>q('[data-field-jump="'+name+'"]');
  const cached=view.index.plans.get('hub').fieldPages;
  check(cached && remote(18).textContent==='rx_18' && !remote(15) &&
    remote(18).title===t('定位连线并打开源码','Locate connection and open source')+' · #5 · rx_18',
    'offer direct links only for fields missing from the current group');
  const prior=view.back.length;
  remote(18).click();
  check(view.focus==='port' && view.page===4 && view.selected==='edge:18' && range()==='13–24 / 1200' &&
    !ports() && jumps.at(-1)===117 && columns.at(-1)===14 && view.back.length===prior+1,
    'open the exact column and show the full destination group in one incoming jump');
  q('.uml-back').click();
  check(range()==='7–18 / 1200' && view.selected==='edge:15' && view.memberMatch.query==='#15' &&
    view.index.plans.get('hub').fieldPages===cached,'restore the aligned page, selected field and query without rebuilding the pair');
  q('.uml-forward').click();q('[data-uml-pivot="hub"]').click();
  check(remote(14).dataset.fieldPage==='2','outgoing names use the local page plan');
  remote(14).click();
  check(view.focus==='hub' && view.page===2 && view.selected==='edge:14' && !ports() && range()==='7–18 / 1200' &&
    jumps.length===beforeSearch+2,'a return jump keeps all five destination fields in view');

  q('.uml-member-find').click();
  const fieldQuery=q('.uml-member-dialog input');
  fieldQuery.value='rx_1';fieldQuery.dispatchEvent(new Event('input'));q('.uml-member-dialog [data-result="edge:14"]').click();
  const matches=view.memberMatch.rows,filterDepth=view.back.length;
  remote(18).click();
  check(view.memberMatch.rows===matches && view.selected==='edge:18' && view.back.length===filterDepth && jumps.at(-1)===117,
    'a direct jump within a member filter continues the same walk');

  const peer={...nodes[1],members:members.slice(0,120).map((_,i)=>({name:'struct Controller *tx_'+i,line:i+1400}))};
  const mixed=edges.slice(0,5).concat(edges[5],edges[22],[8,26,27].map(member=>({
    from:'port',to:'hub',member,line:member+1400,label:'tx_'+member,kind:'association'
  })));
  view.update({nodes:[nodes[0],peer],edges:mixed},false,'file:///mixed.h',6);
  q('[data-more="hub"]').click();q('[data-more="port"]').click();
  q('[data-owner="hub"] [data-member-page=next]').click();
  q('.uml-footer button:last-child').click();
  check(view.openCards.get('hub')===12 && view.openCards.get('port')===24 &&
    !view.index.rows && !view.index.lines && !view.index.memberLists,
    'count both directions independently, retain the current page on ties and avoid building search indexes');
  q('[data-owner="hub"] [data-member-page=prev]').click();
  check(remote(0) && !remote(5) && !q('[data-member-index="9"] [data-field-jump]'),
    'show shortcuts only on actual relationships, leaving uninvolved rows as source links');
  remote(0).click();
  check(view.selected==='edge:0' && !view.index.rows && !view.index.memberLists && !view.index.adjacent &&
    !view.index.lines,'jump without formatting a search list or indexing the whole diagram');

  // Port group 1 and Controller group 1 have the same number but different
  // peers. Clock is the second type on Controller's first (sparse) page.
  const owner={...nodes[0],members:[
    {name:'struct Timer *timer[sizeof(timer)]',line:10},
    {name:'struct Clock *tick',line:11},
    ...members
  ]};
  const cross={nodes:[owner,nodes[1],{...extra,id:'timer',name:'Timer'},{...extra,id:'clock',name:'Clock'}],
    edges:[
      {from:'hub',to:'timer',kind:'association',member:0,line:10,label:'timer'},
      {from:'hub',to:'clock',kind:'association',member:1,line:11,column:14,label:'tick'},
      ...edges.map(edge=>({...edge,member:edge.member+2}))
    ]};
  view.update(cross,false,'file:///owner.h',7);
  q('[data-more="hub"]').click();
  const mapped=view.index.plans.get('hub').fieldPages;
  check(mapped.get(1)===0 && mapped.get(7)===2 && !remote(1) && remote(2).dataset.fieldPage==='1',
    'index all outgoing groups from the expanded owner, including a dense pair beyond the current page');
  remote(2).click();
  check(view.focus==='hub' && view.page===1 && view.selected==='edge:2' && !remote(0) && remote(1),
    'return from a different target without guessing a repeated identifier');
  q('[data-uml-pivot="port"]').click();
  const countBefore=jumps.length,backBefore=view.back.length;
  check(view.focus==='port' && view.page===0 && remote(1).dataset.fieldPage==='0' &&
    remote(1).title===t('定位连线并打开源码','Locate connection and open source')+' · #1 · tick · Controller → Clock',
    'identify both endpoints before leaving the current receiving type');
  remote(1).click();
  check(view.focus==='hub' && view.page===0 && view.selected==='edge:1' && q('[data-owner="clock"].uml-traced') &&
    q('.uml-evidence').dataset.memberIndex==='1' && view.back.length===backBefore+1 &&
    jumps.at(-1)===11 && columns.at(-1)===14,'locate the exact field on the other type even when the page number stays the same');
  q('.uml-back').click();
  check(view.focus==='port' && view.page===0 && view.selected==='edge:2' && range()==='1–12 / 1202' &&
    view.index.plans.get('hub').fieldPages===mapped && !view.index.plans.get('port').fieldPages,
    'Back keeps the receiver and the original link without a second field index');
  q('.uml-forward').click();
  check(view.focus==='hub' && view.selected==='edge:1' && jumps.length===countBefore+1 &&
    !view.index.rows && !view.index.lines && !view.index.memberLists && !view.index.adjacent,
    'Forward does not jump back to the editor or build full search indexes');

  // A long expanded card puts the lane well below the initial viewport,
  // both in a stacked split and between two side-by-side cards.
  view.update({nodes:[{...nodes[0],members:members.slice(0,60)},nodes[1]],edges:edges.slice(0,60)},
    false,'file:///scroll.h',8);
  const priorStyle=view.canvas.style.cssText;
  Object.assign(view.canvas.style,{width:'791px',minHeight:'680px',maxHeight:'680px'});
  q('[data-more="hub"]').click();
  view.canvas.scrollTop=0;
  const visibleGroup=()=>{
    const top=view.canvas.getBoundingClientRect().top;
    return view.connections.length===5 && view.connections.every(({label})=>{
      const rect=label.getBoundingClientRect();
      return rect.top>=top-1 && rect.bottom<=top+view.canvas.clientHeight+1;
    });
  };
  check(visibleGroup(),'start with all five unselected relationships in view');
  q('.uml-zoom button:nth-of-type(2)').click();
  q('.uml-zoom button:nth-of-type(2)').click();
  check(!view.selected && visibleGroup() && view.canvas.scrollTop===0,
    'keep the header and all five unselected labels fully visible after toolbar zoom');
  q('.uml-zoom button:last-child').click();
  view.canvas.style.cssText=priorStyle;
  view.canvas.style.maxHeight='270px';
  view.drawWires();
  const cards=[...view.grid.querySelectorAll('[data-owner]')];
  const rowsBefore=[...view.grid.querySelectorAll('[data-member-index]')];
  const laneCenter=()=>{
    const middle=view.connections[2].label.getBoundingClientRect();
    return middle.top+middle.height/2-view.canvas.getBoundingClientRect().top;
  };
  view.canvas.scrollTop+=laneCenter()-view.canvas.clientHeight/2;
  const laneScroll=view.canvas.scrollTop,laneCalls=jumps.length;
  const stacked=view.canvas.clientWidth<400;
  const aligned=()=>view.connections.every(({edge,label,stroke})=>{
    const field=q('[data-owner="hub"] [data-member-index="'+edge.member+'"]').getBoundingClientRect();
    const box=label.getBoundingClientRect(),mid=field.top+field.height/2;
    const point=stroke.getPointAtLength(0).matrixTransform(stroke.getScreenCTM());
    return Math.abs(point.y-mid)<1 && Math.abs(box.top+box.height/2-mid)<130;
  });
  check(stacked || aligned(),'place the initial group next to the first five declarations');
  if (!stacked && view.canvas.clientWidth<575) {
    const target=q('[data-owner="port"]').getBoundingClientRect();
    const region=view.canvas.getBoundingClientRect();
    let lastTrack=Infinity,lastPort=Infinity;
    check(view.connections.at(-1).label.getBoundingClientRect().bottom<target.top,
      'place the short peer below the labels in the second column');
    for (const {stroke} of view.connections) {
      const at=position=>stroke.getPointAtLength(position).matrixTransform(stroke.getScreenCTM());
      const points=stroke.getAttribute('d').slice(1).split('L').map(pair=>pair.split(' ').map(Number));
      const track=points[3][0],end=at(stroke.getTotalLength());
      check(Math.abs(end.x-target.right)<1 && end.y<lastPort && lastTrack-track>=6 &&
        track-points[5][0]>=13 && region.left+track<region.right,
        'nest the right-hand returns with independent pointer tracks and room for arrowheads');
      lastPort=end.y;lastTrack=track;
    }
  }
  q('.uml-footer button:last-of-type').click();
  // Stacked labels stay put. Side-by-side labels follow the new fields.
  const readingGroup=stacked?laneScroll>0 && Math.abs(view.canvas.scrollTop-laneScroll)<3:
    aligned() && laneCenter()>0 && laneCenter()<view.canvas.clientHeight;
  check(readingGroup && cards.every(card=>card.isConnected) &&
    rowsBefore.filter(row=>row.isConnected).length===50 && remote(0) && !remote(5) &&
    q('button[data-uml-edge]').dataset.umlEdge==='5','retain both cards, unaffected declarations and the visible lane on Next');
  view.canvas.scrollTop=0;
  preview(12);commit();
  check(view.page===11 && laneCenter()>0 && laneCenter()<view.canvas.clientHeight && !remote(55) && remote(5) &&
    seek()===document.activeElement && !view.back.length && jumps.length===laneCalls,
    'bring hidden labels into view on seek without changing focus, history or editor');
  check(stacked || aligned(),'follow the last five declarations without routing from the middle of the card');
  q('.uml-footer button:first-of-type').click();
  check(view.page===10 && remote(55) && !remote(50) && laneCenter()>0 && laneCenter()<view.canvas.clientHeight,
    'refresh shortcuts and labels on Previous');
  view.canvas.scrollTop+=laneCenter()-view.canvas.clientHeight/2;
  const reading=laneCenter();
  q('.uml-zoom button:nth-of-type(2)').click();
  check(Math.abs(laneCenter()-reading)<3 && !view.selected && view.page===10,
    'zoom around the visible group without picking a relationship');
  q('.uml-zoom button:first-of-type').click();
  const split=small=>{
    view.canvas.dispatchEvent(new Event('scroll'));
    view.canvas.style.width=small?'340px':'1120px';
    view.drawWires();
    view.locator.update(true);
  };
  const inView=()=>laneCenter()>0 && laneCenter()<view.canvas.clientHeight;
  split(!stacked);
  check(inView() && view.page===10 && cards.every(card=>card.isConnected),
    'keep an unselected visible batch in view when the card arrangement changes');
  split(stacked);
  remote(5).click();
  check(view.page===1 && view.selected==='edge:5' && jumps.at(-1)===105 && cards.every(card=>card.isConnected),
    'a retained shortcut lands on its exact relationship and editor line without replacing either card');
  split(!stacked);
  q('.uml-back').click();
  check(view.page===10 && !view.selected && inView() && cards.every(card=>card.isConnected) && remote(5),
    'Back after a resize recovers the visible group and its field shortcuts');
  q('.uml-forward').click();
  check(view.selected==='edge:5' && !remote(5) && cards.every(card=>card.isConnected) && jumps.length===laneCalls+1,
    'Forward reuses both cards and does not reopen source');
  q('.uml-back').click();
  view.canvas.scrollTop=0;
  split(stacked);
  check(view.canvas.scrollTop===0 && !inView(),'leave the user at the top after manually panning away from the group');
  q('[data-uml-pivot="port"]').click();
  check(view.focus==='port' && aligned(),'incoming labels follow the declaring peer even in a stacked split');
  const lane=q('.uml-lane');
  const offsetBefore=lane.getBoundingClientRect().top;
  view.drawWires();view.drawWires();
  check(Math.abs(lane.getBoundingClientRect().top-offsetBefore)<1 && aligned(),
    'repeated wire draws do not accumulate lane offsets');
  // At 100% this split has room for both cards beside the labels.
  // Zooming must measure the space left in diagram units, not screen pixels.
  view.canvas.style.width='791px';
  view.drawWires();
  const compact=()=>getComputedStyle(view.grid).getPropertyValue('--uml-stacked').trim()==='1';
  const marker=view.connections[2].label;
  marker.click();
  q('.uml-zoom button:last-child').click();
  const chosen=view.selected,zoomHistory=view.back.length,calls=jumps.length;
  check(!compact() && inView(),'start on a visible relationship between two cards');
  for (let step=1;step<=5;step++) {
    q('.uml-zoom button:nth-of-type(2)').click();
    check(compact()===(step>2) && view.canvas.scrollWidth<=view.canvas.clientWidth+1 && inView() && aligned(),
      'reflow zoomed cards with their field wires and no horizontal clipping');
  }
  view.canvas.style.width='447px';
  view.drawWires();
  check(view.canvas.scrollWidth<=view.canvas.clientWidth+1 && aligned(),
    'fit a narrow editor split at maximum zoom without losing declaration ports');
  view.canvas.style.width='791px';
  q('.uml-zoom button:last-child').click();
  check(!compact() && view.scale===1 && inView() && aligned() && marker.isConnected &&
    chosen===view.selected && view.back.length===zoomHistory && jumps.length===calls,
    'restore the side-by-side selection without rebuilding cards, navigation or editor jumps');
  q('[data-more="hub"]').click();
  check(!lane.style.top && !q('[data-owner="port"]').style.top,
    'collapsing the owner resets both card and label offsets');

  view.update({nodes:[{...nodes[0],members:members.slice(0,60)},nodes[1]],edges:edges.slice(0,60)},
    false,'file:///zoom.h',9);
  view.canvas.style.maxHeight='689px';
  q('[data-more="hub"]').click();
  view.connections[2].label.click();
  q('.uml-zoom button:last-child').click();
  const group=view.connections.slice();
  for (let step=0;step<3;step++) q('.uml-zoom button:nth-of-type(2)').click();
  const viewport=view.canvas.getBoundingClientRect();
  const inside=node=>{
    const rect=node.getBoundingClientRect();
    return rect.top>=viewport.top && rect.bottom<=viewport.bottom;
  };
  check(aligned() && group.every(({label,edge})=>inside(label) && inside(q('[data-member-index="'+edge.member+'"]'))) &&
    inside(group[0].target) && group[0].target.getBoundingClientRect().top>group.at(-1).label.getBoundingClientRect().bottom &&
    view.canvas.scrollWidth<=view.canvas.clientWidth+1 && view.selected==='edge:2',
    'keep the selected field, all five labels and the peer together at 145 percent');
  q('.uml-zoom button:last-child').click();
  check(group.every(({label})=>label.isConnected) && aligned() && view.selected==='edge:2',
    'reset to three columns without rebuilding labels or changing the selection');

  // Click a distant declaration near the bottom edge of a split. The next
  // lane should fit with its peer even when only the clicked row was visible.
  view.canvas.style.width='557px';
  Object.assign(view.canvas.style,{maxHeight:'625px',position:'fixed',top:'10px'});
  view.drawWires();
  const frame=view.canvas.getBoundingClientRect();
  const firstJump=jumps.length;
  const fullyVisible=node=>{
    const rect=node.getBoundingClientRect();
    return rect.top>=frame.top && rect.bottom<=frame.bottom;
  };
  view.canvas.scrollTop+=remote(53).getBoundingClientRect().bottom-frame.bottom+10;
  const departure=view.canvas.scrollTop;
  remote(53).click();
  const arrived=view.canvas.scrollTop;
  check(arrived>departure && view.selected==='edge:53' && view.page===10 && fullyVisible(view.connections[0].target) &&
    view.connections.every(({edge,label})=>fullyVisible(label) && fullyVisible(q('[data-member-index="'+edge.member+'"]'))),
    'keep five links, their declarations and the receiving type together on a distant field jump');
  q('.uml-back').click();
  check(view.page===0 && view.canvas.scrollTop===departure && fullyVisible(remote(53)),
    'return to the actual click position even when the previous group is outside the viewport');
  q('.uml-forward').click();
  check(view.page===10 && view.canvas.scrollTop===arrived && jumps.length===firstJump+1 && jumps.at(-1)===153,
    'restore the complete group without an extra editor jump');
  view.canvas.scrollTop=view.canvas.scrollHeight;
  const atEnd=view.canvas.scrollTop;
  remote(48).click();
  check(view.page===9 && view.canvas.scrollTop===atEnd && visibleGroup() && fullyVisible(view.connections[0].target),
    'keep the clicked field still when the whole destination fits without panning');

  // The file header can leave part of the canvas below the webview fold.
  // Only pan inside the canvas, even when the final field needs extra room.
  const outer=window.scrollY;
  view.canvas.style.top='calc(100vh - 485px)';
  view.drawWires();
  view.canvas.scrollTop+=remote(53).getBoundingClientRect().bottom-innerHeight+18;
  const clipped=view.canvas.scrollTop;
  remote(53).click();
  const here=view.canvas.scrollTop;
  const frameFits=()=>view.connections[0].target.getBoundingClientRect().bottom<=innerHeight &&
    view.connections[0].label.getBoundingClientRect().top>=view.canvas.getBoundingClientRect().top;
  check(frameFits() && window.scrollY===outer,'fit the peer inside the webview, not just the canvas');
  q('.uml-back').click();
  check(view.canvas.scrollTop===clipped,'return to the click before the clipped group');
  q('.uml-forward').click();
  check(view.canvas.scrollTop===here && frameFits(),'restore the group above the webview fold');
  view.canvas.scrollTop+=remote(59).getBoundingClientRect().bottom-innerHeight+10;
  remote(59).click();
  check(view.page===11 && frameFits() && window.scrollY===outer,'keep the very last group above the fold');
  Object.assign(view.canvas.style,{position:'',top:''});

  // Long field names must wrap inside their lane without blocking the wires.
  const grouped=edges.slice(0,5).map((edge,i)=>({...edge,label:'received_network_frame_queue_'+i}));
  const declarations=grouped.map(({line,label})=>({name:'struct NetworkFrameQueue *'+label,line}));
  Object.assign(view.canvas.style,{width:'575px',boxSizing:'content-box',maxHeight:'none'});
  view.update({nodes:[{...nodes[0],members:declarations},{...nodes[1],name:'NetworkFrameQueue'}],
    edges:grouped},false,'file:///compact.h',10);
  check(!compact() && view.canvas.scrollWidth<=view.canvas.clientWidth+1 &&
    view.connections.length===5 && view.connections.every(({focusCard,label,target})=>{
      const rect=label.getBoundingClientRect();
      return label.scrollWidth<=label.clientWidth+1 && rect.left-focusCard.getBoundingClientRect().right>=25 &&
        target.getBoundingClientRect().left-rect.right>=25;
    }),'fit side-by-side cards and leave both wire targets clear at the minimum split width');
  view.dispose();view.root.remove();
}

function check_group_ports(check,t) {
  const jumps=[],columns=[];
  const view=ZephyrClassDiagram.mount({t,onLine:(line,file,column)=>{jumps.push(line);columns.push(column);}});
  const q=s=>view.root.querySelector(s);
  document.body.append(view.root);
  const nodes=['Driver','Timer','Queue','Worker'].map((id,i)=>({
    id,name:id,line:i*20+1,kind:'struct',
    members:Array.from({length:i%3===0?10:1},(_,j)=>({name:'int slot'+j,line:i*20+j+2}))
  }));
  const edges=[];
  function link(from,to,member,label) {
    const node=nodes.find(node=>node.id===from);
    node.members[member].name='struct '+to+' *'+label;
    edges.push({from,to,member,label,kind:'association',line:node.members[member].line});
  }
  link('Driver','Timer',1,'tick');
  link('Driver','Timer',3,'lock_timeout');
  link('Driver','Queue',7,'tx');
  link('Worker','Driver',1,'dev');
  link('Worker','Driver',8,'monitor');
  view.canvas.style.maxHeight='280px';
  view.update({nodes,edges},false,'file:///driver.h',1);
  const wire=i=>q('.uml-hit[data-uml-edge="'+i+'"]');
  const port=i=>wire(i).getPointAtLength(0).matrixTransform(wire(i).getScreenCTM());
  function align() {
    for (const [i,edge] of edges.entries()) {
      const card=q('[data-owner="'+edge.from+'"]');
      const field=card.querySelector('[data-member-index="'+edge.member+'"],[data-port-edge="'+i+'"]');
      const box=field.getBoundingClientRect();
      check(Math.abs(port(i).y-box.top-box.height/2)<1,'an exact declaration in each group for '+edge.label);
    }
  }
  align();
  if (view.canvas.clientWidth<575) {
    const tracks=edges.map((_,i)=>wire(i).getAttribute('d').slice(1).split('L').map(pair=>pair.split(' ').map(Number)));
    for (const [i,points] of tracks.entries()) {
      // Compare paths in focus-to-neighbour order, including incoming arrows.
      if (edges[i].from!==view.focus) points.reverse();
      check(points[1][0]-points[0][0]>=13 && points.at(-1)[0]-points.at(-2)[0]>=13,
        'a straight normal segment fits the complete marker at either end');
      if (i) check(tracks[i-1][1][0]-points[1][0]>5.5 && tracks[i-1][2][1]-points[2][1]>5.5 &&
        tracks[i-1][3][0]-points[3][0]>5.5,'each folded track can be pointed to without hitting another wire');
    }
  }
  const off=q('[data-port-edge="4"]');
  off.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(off.classList.contains('uml-traced') && wire(4).previousElementSibling.classList.contains('uml-traced') &&
    !view.selected && !view.back.length,'an off-page button previews only its own wire');
  off.click();
  check(view.selected==='edge:4' && q('.uml-evidence').dataset.memberIndex==='8' && !jumps.length,
    'jump to the hidden field in a different owner without opening the editor');
  align();
  q('.uml-back').click();
  check(q('[data-port-edge="4"]') && !view.selected && !jumps.length,'restore the off-page shortcut');
  q('.uml-zoom button:nth-of-type(2)').click();
  align();

  // Two declarators share the same source line. Each off-page action
  // must retain its own identity when the full row replaces both actions.
  const next=edges.concat({...edges[2],label:'retry'});
  const driver={...nodes[0],members:nodes[0].members.map((field,i)=>i===7?
    {...field,name:'struct Queue *tx, *retry'}:field)};
  view.update({nodes:[driver,...nodes.slice(1)],edges:next},false,'file:///driver.h',2);
  check(view.grid.querySelectorAll('[data-field-port="7"]').length===2,'both off-page declarators have separate actions');
  q('[data-port-edge="5"]').click();
  check(view.selected==='edge:5' && q('.uml-evidence').dataset.memberIndex==='7' && !jumps.length,
    'the second declarator lands on its own wire');
  const field=q('.uml-evidence').getBoundingClientRect();
  check(port(2).y>=field.top && port(5).y<=field.bottom && port(2).y<port(5).y,
    'distinct ordered connectors stay inside the same declaration row');
  const choose=i=>q('[data-field-edge="'+i+'"]');
  const inline=i=>q('[data-inline-edge="'+i+'"]');
  const markedName=()=>q('[data-inline-edge].uml-traced')?.textContent;
  const retained=wire(2);
  check(markedName()==='retry' && inline(2).closest('button').textContent===driver.members[7].name,
    'highlight the selected declarator in the original, unmodified declaration');
  check(view.grid.querySelectorAll('.uml-field-choices button').length===2 &&
    choose(5).textContent==='retry' && choose(5).getAttribute('aria-pressed')==='true',
    'offer only the two visible declarators on the shared row');
  choose(2).dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(markedName()==='tx' && q('.uml-wire.uml-traced').nextElementSibling===retained &&
    view.grid.querySelectorAll('.uml-wire.uml-traced').length===1 && view.selected==='edge:5',
    'preview just the named relationship without changing selection');
  inline(5).dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(markedName()==='retry' && q('.uml-wire.uml-traced').nextElementSibling===wire(5) && !jumps.length,
    'preview one relationship directly from a declarator');
  inline(5).closest('button').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(markedName()==='retry' && view.grid.querySelectorAll('.uml-wire.uml-traced').length===2,
    'the row still previews all wires while the selected name remains visible');
  choose(2).click();
  check(view.selected==='edge:2' && document.activeElement===q('button[data-uml-edge="2"]') &&
    choose(2).getAttribute('aria-pressed')==='true' && retained===wire(2) && !jumps.length,
    'focus the exact wire in place without moving the source editor');
  q('.uml-back').click();
  check(view.selected==='edge:5' && choose(5).getAttribute('aria-pressed')==='true','return to the original declarator');
  q('[data-uml-pivot="Queue"]').click();
  choose(2).click();
  check(view.focus==='Queue' && view.selected==='edge:2' && !jumps.length,
    'choose the reverse link while reading from the referenced type');
  view.update({nodes:[driver,...nodes.slice(1)],edges:next},true,'file:///driver.h',2);
  check(choose(2).disabled,'disable shared field choices on stale diagrams');

  // Two separate declarations on one line. The first crosses two batch
  // boundaries; the second must not be offered as part of the first.
  const labels=Array.from({length:11},(_,i)=>'tx'+i);
  const owner={...driver,members:[{name:'struct Queue *'+labels.join(', *'),line:22},{name:'struct Queue *other',line:22}]};
  const batch=labels.concat('other').map((label,i)=>({...edges[2],member:i<11?0:1,label,line:22}));
  view.update({nodes:[owner,nodes[2]],edges:batch},false,'file:///batch.h',3);
  const step=n=>q('[data-field-step="'+n+'"]');
  check(view.page===0 && !step(-1) && step(1).textContent.includes('tx5'),'offer the first field of the next batch');
  choose(4).click();
  const findFields=()=>q('.uml-declaration-find').click();
  check(!view.index.declaration,'no declaration search rows while reading one batch');
  findFields();
  const input=q('.uml-adjacent-dialog input[type="search"]'),cached=view.index.declaration;
  check(cached.entries.length===11 && q('.uml-adjacent-dialog [aria-current]').dataset.result==='edge:4',
    'list only fields of this declaration and mark the current wire');
  input.value='tx10';input.dispatchEvent(new Event('input'));
  check(q('.uml-adjacent-dialog output').textContent==='1–1 / 1','find the field without matching its sibling names');
  q('.uml-adjacent-dialog [data-result="edge:10"]').click();
  check(view.page===2 && view.selected==='edge:10' && document.activeElement===q('button[data-uml-edge="10"]') &&
    markedName()==='tx10' && !inline(1) && !jumps.length,'highlight the distant tx10 without mistaking it for tx1');
  findFields();
  check(view.index.declaration===cached && q('.uml-adjacent-dialog [aria-current]').dataset.result==='edge:10',
    'reopen the current result page without rebuilding the declaration index');
  q('.uml-adjacent-dialog .uml-find-bar button').click();
  q('.uml-back').click();
  check(view.page===0 && view.selected==='edge:4','undo the entire jump in a single step');
  const prior=view.back.length;
  findFields();
  const search=q('.uml-adjacent-dialog input[type="search"]');
  search.value='tx1';search.dispatchEvent(new Event('input'));
  q('.uml-adjacent-dialog [data-result="edge:10"]').click();
  const walk=q('.uml-adjacent-walk'),advance=walk.querySelector('[data-link-step="1"]'),matched=view.adjacentWalk.rows;
  const progress=()=>walk.querySelector('output').textContent;
  check(progress()===t('同声明字段','Fields')+' 2 / 2' && matched.length===2,'retain just the matching fields across groups');
  advance.click();
  check(view.selected==='edge:1' && view.page===0 && markedName()==='tx1' && document.activeElement===advance && progress().endsWith('1 / 2'),
    'step past the end to the first match without opening the source');
  walk.querySelector('[data-link-step="-1"]').click();
  check(view.selected==='edge:10' && view.page===2 && view.adjacentWalk.rows===matched && view.back.length===prior+1,
    'reuse the filtered walk and avoid per-step history entries');
  q('.uml-adjacent-find').click();
  check(q('.uml-adjacent-dialog input').value==='tx1' && q('.uml-adjacent-dialog [aria-current]').dataset.result==='edge:10',
    'the count reopens this declaration at the active filtered result');
  q('.uml-adjacent-dialog .uml-find-bar button').click();
  q('.uml-back').click();
  check(view.page===0 && view.selected==='edge:4' && !view.adjacentWalk,'leave the whole field walk in one Back');
  q('.uml-forward').click();
  check(view.page===2 && view.selected==='edge:10' && q('.uml-adjacent-walk output').textContent.endsWith('2 / 2') &&
    view.index.declaration===cached && !view.index.adjacent,'restore the exact walk without indexing unrelated neighbours');
  q('.uml-adjacent-walk button:last-child').click();
  q('.uml-adjacent-find').click();
  check(q('.uml-adjacent-dialog input').value==='' && q('.uml-adjacent-dialog output').textContent.endsWith('/ 12'),
    'ending the field walk restores every adjacent link including a sibling on the same line');
  q('.uml-adjacent-dialog .uml-find-bar button').click();
  q('.uml-back').click();
  step(1).dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,screenX:80,screenY:200}));
  check(view.page===1 && view.selected==='edge:5' && document.activeElement===q('button[data-uml-edge="5"]') &&
    step(-1).textContent.includes('tx4') && step(1).textContent.includes('tx10'),'track both neighbours of the middle batch');
  const hover=(node,type,x,relatedTarget)=>node.dispatchEvent(new PointerEvent(type,{bubbles:true,screenX:x,screenY:200.4,relatedTarget}));
  const traces=()=>[...view.grid.querySelectorAll('.uml-wire.uml-traced')].map(n=>n.nextElementSibling.dataset.umlEdge).join(',');
  const declaration=q('.uml-evidence');
  hover(choose(9),'pointerout',80.4,declaration);
  hover(declaration,'pointerover',80.4);
  hover(declaration,'pointermove',80.4);
  check(traces()==='5','a stationary pointer above the replacement declaration keeps its single wire');
  hover(declaration,'pointermove',83);
  check(traces()==='5,6,7,8,9','moving within the same declaration resumes its full preview');
  step(-1).dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,screenX:80,screenY:200}));
  choose(4).dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Tab'}));
  hover(choose(2),'pointerover',80);
  check(traces()==='2','keyboard navigation releases the previous pointer position');
  q('.uml-back').click();
  check(view.page===1 && traces()==='5','history restores only the remembered wire');
  step(1).click();
  check(view.page===2 && view.selected==='edge:10' && !step(1) && step(-1).textContent.includes('tx9') &&
    choose(10) && !choose(11),'keep the last singleton visible and exclude the unrelated declaration on that line');
  q('.uml-back').click();
  check(view.page===1 && view.selected==='edge:5','undo a declaration page hop');
  q('[data-uml-pivot="Queue"]').click();
  step(-1).click();
  check(view.page===0 && view.focus==='Queue' && view.selected==='edge:4' && !jumps.length,
    'follow the previous batch from the receiving type without switching focus or opening the editor');
  findFields();
  q('.uml-adjacent-dialog .uml-find-bar:last-child button:last-child').click();
  q('.uml-adjacent-dialog [data-result="edge:10"]').click();
  check(view.page===2 && view.focus==='Queue' && view.selected==='edge:10' && !jumps.length,
    'pick a distant field by mouse from the receiving type');
  q('[data-link-step="1"]').click();
  check(view.page===0 && view.focus==='Queue' && view.selected==='edge:0' && !jumps.length &&
    q('.uml-adjacent-walk output').textContent.endsWith('1 / 11'),'wrap only inside the selected incoming declaration');
  view.update({nodes:[owner,nodes[2]],edges:batch.slice(0,5).concat(batch[11])},false,'file:///batch.h',4);
  check(!step(1) && !step(-1) && !q('.uml-declaration-find'),'a break between declarations never creates a cross-page shortcut');

  // The Timer occupies group #1 on Driver only. Both sides must follow
  // the same filtered field names even when absolute group numbers differ.
  const sender={...owner,members:owner.members.concat({name:'struct Timer *clock;',line:21})};
  const shifted={nodes:[sender,nodes[1],nodes[2]],edges:[{...edges[0],member:2},...batch]};
  view.update(shifted,false,'file:///offset.h',5);
  q('.uml-footer button:last-child').click();
  const mouseClick=button=>button.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,screenX:80,screenY:200}));
  const selectField=(query,index)=>{
    findFields();
    const box=q('.uml-adjacent-dialog input');
    box.value=query;box.dispatchEvent(new Event('input'));
    mouseClick(q('.uml-adjacent-dialog [data-result="edge:'+index+'"]'));
  };
  const pivot=id=>mouseClick(q('[data-uml-pivot="'+id+'"]'));
  selectField('1',11);
  hover(q('button[data-uml-edge="12"]'),'pointerover',80.3);
  check(traces()==='11','a wire exposed by dismissing the picker cannot steal the chosen field');
  const original=view.adjacentWalk.rows;
  pivot('Queue');
  hover(q('button[data-uml-edge="12"]'),'pointermove',80.3);
  check(traces()==='11','the reverse layout keeps the selection under a stationary pointer');
  const incoming=view.adjacentWalk.rows;
  check(view.page===2 && view.selected==='edge:11' && markedName()==='tx10' && incoming.length===2 && view.adjacentFilter.at===1,
    'pivot from tx10 to its incoming wire without matching all fields in group #1');
  q('[data-link-step="1"]').click();
  check(view.page===0 && view.selected==='edge:2' && view.adjacentFilter.at===0,'continue from tx10 to tx1 at the new end');
  q('.uml-back').click();
  check(view.focus==='Driver' && view.page===3 && view.selected==='edge:11' && view.adjacentWalk.rows===original,
    'restore the outgoing filtered cursor and reuse its row index');
  q('.uml-forward').click();
  check(view.focus==='Queue' && view.page===0 && view.selected==='edge:2' && view.adjacentWalk.rows===incoming,
    'keep independently advanced incoming state and its cached matches');
  pivot('Driver');
  selectField('tx #3',9);
  pivot('Queue');
  q('.uml-adjacent-find').click();
  check(q('.uml-adjacent-dialog input').value==='tx #2' && view.page===1 && view.selected==='edge:9' &&
    q('.uml-adjacent-dialog output').textContent.endsWith('/ 5'),'translate an explicit group token for the target end');
  q('.uml-adjacent-dialog .uml-find-bar button').click();
  q('.uml-back').click();
  check(view.page===2 && view.adjacentFilter.query==='tx #3' && view.adjacentFilter.at===3 &&
    !view.index.adjacent && !jumps.length,'preserve the source query without indexing other neighbours or opening source');
  selectField('tx10',11);
  pivot('Queue');
  findFields();
  check(q('.uml-adjacent-dialog input').value==='tx10' && !view.adjacentWalk,
    'even a single matching field keeps its query after switching ends');
  const split={...owner,members:[{name:'struct Queue *tx, *retry[sizeof(tx)]',line:40}]};
  const separate=['tx','retry'].map((label,i)=>({...batch[i],label,line:41+i}));
  view.update({nodes:[split,nodes[2]],edges:separate},false,'file:///split.h',6);
  check(!inline(0) && inline(1).textContent==='retry','do not guess which occurrence of a repeated identifier is the field');
  const token=document.createElement('span');
  token.textContent='retry';inline(1).replaceChildren(token);token.click();
  check(view.selected==='edge:1' && jumps.length===1 && jumps[0]===42 && markedName()==='retry',
    'click the themed declarator to select the exact wire and open its own source line');
  inline(1).closest('button').click();
  check(jumps[1]===40,'the remaining declaration still opens its first line');

  // Clicking an off-group name follows the exact wire, including through a
  // syntax-highlight span. The originating side has one extra group.
  const far=i=>q('[data-field-jump="'+i+'"]');
  const remote={...shifted,edges:shifted.edges.map((edge,i)=>({...edge,line:i<11?edge.line:25}))};
  view.update(remote,false,'file:///remote.h',7);
  q('.uml-footer button:last-child').click();
  choose(5).click();
  check(far(11).textContent==='tx10' && far(11).dataset.fieldPage==='3' && !far(12) &&
    far(11).title===t('定位连线并打开源码','Locate connection and open source')+' · #4 · tx10',
    'offer only off-group wires from the same declaration with the local group number');
  hover(far(11),'pointerover',100);
  check(traces()==='5' && view.page===1 && jumps.length===2,'hovering a distant field keeps the current wire');
  const name=document.createElement('span');
  name.textContent='tx10';far(11).replaceChildren(name);mouseClick(name);
  hover(choose(11),'pointermove',80.3);
  check(view.page===3 && view.selected==='edge:11' && traces()==='11' && markedName()==='tx10' &&
    jumps[2]===25 && !view.index.declaration && !view.index.adjacent,'jump two groups without formatting search results');
  q('.uml-back').click();
  check(view.page===1 && markedName()==='tx4' && jumps.length===3,'one Back restores the previous wire without a source jump');
  q('.uml-forward').click();
  pivot('Queue');
  check(view.page===2 && far(2).dataset.fieldPage==='0','use the local group numbers at the receiving end');
  mouseClick(far(2));
  check(view.focus==='Queue' && view.page===0 && markedName()==='tx1' && jumps[3]===22,
    'click a remote incoming field without switching the focus type');
  selectField('1',11);
  const selection=view.adjacentWalk.rows;
  mouseClick(far(2));
  check(view.adjacentWalk.rows===selection && view.adjacentFilter.at===0 && markedName()==='tx1',
    'a cross-group hit inside the filtered walk retains its query and row index');
  mouseClick(far(8));
  check(!view.adjacentWalk && markedName()==='tx7','an unrelated choice leaves the filter');
  q('.uml-back').click();
  check(view.adjacentWalk.rows===selection && markedName()==='tx1','Back restores the filtered position');
  view.update(remote,true,'file:///remote.h',7);
  const last=jumps.length;
  mouseClick(far(11));
  check(jumps.length===last && view.page===0,'ignore events from a stale field');
  const partial={...owner,members:[{name:'struct Queue *tx0, *tx1, *tx2, *tx3, *tx4, *tx5, *tx6…',line:22}]};
  const long=Array.from({length:501},(_,i)=>({...batch[0],label:'tx'+i}));
  view.update({nodes:[partial,nodes[2]],edges:long},false,'file:///partial.h',8);
  const visible=view.index.plans.get(view.focus).declarations.values().next().value.visible;
  check(visible.length===6 && far(5) && !far(6) && !view.index.declaration,
    'keep a compact index for shortened previews and do not link the last partial name');
  mouseClick(far(5));
  check(markedName()==='tx5' && view.index.plans.get(view.focus).declarations.values().next().value.visible===visible,
    'reuse the visible field index when crossing groups');

  const uri='file:///C%3A/demo/src/columns.h';
  const line='  '+sender.members[0].name+'; '+sender.members[1].name+';';
  const located={...shifted,edges:shifted.edges.map(edge=>({...edge,column:line.indexOf(edge.label)}))};
  view.update(located,false,uri,9);
  const first=line.indexOf('tx1'),end=line.indexOf('tx10'),count=jumps.length;
  check(!view.follow_line(22,uri,first+3) && view.ambiguous,'do not guess the next field on a comma');
  check(view.follow_line(22,uri,first+1) && view.page===1 && markedName()==='tx1' && !view.ambiguous,
    'an exact column resolves the shared line');
  pivot('Queue');
  check(view.follow_line(22,uri,end+3) && view.focus==='Queue' && view.page===2 && markedName()==='tx10',
    'follow the cursor to a distant incoming wire without changing the reading side');
  const current=q('.uml-focus'),depth=view.back.length;
  check(view.follow_line(22,uri,end) && q('.uml-focus')===current && view.back.length===depth && jumps.length===count,
    'a cursor echo inside the same name reuses the cards and never reopens source');
  q('.uml-back').click();
  check(view.page===0 && view.focus==='Queue' && markedName()==='tx1','Back restores the incoming wire');
  inline(2).click();
  check(columns.at(-1)===first,'an inline name opens its own column');
  mouseClick(far(11));
  check(columns.at(-1)===end && jumps.at(-1)===22,'a distant name opens the corresponding column');
  q('path[data-uml-edge="11"]').dispatchEvent(new MouseEvent('click',{bubbles:true}));
  check(columns.at(-1)===end && jumps.length===count+3,'the stroke navigates to the same column');
  selectField('1',11);
  const matchedFields=view.adjacentWalk.rows;
  check(view.follow_line(22,uri,first) && view.adjacentWalk.rows===matchedFields &&
    view.adjacentFilter.at===0 && markedName()==='tx1','source column moves within the retained field filter');
  const lines=view.index.lines;
  const lookup=value=>{
    const dialog=q('.uml-finder[open]'),box=dialog.querySelector('input[type=search]');
    box.value=value;box.dispatchEvent(new Event('input'));
    return dialog.querySelectorAll('[data-result]');
  };
  q('.uml-find').click();
  check(!lookup('L22:0').length && !lookup('22:'+(first+4)).length && !lookup('other.h:22:'+(end+1)).length,
    'reject column zero, punctuation and a mismatched source file');
  check(lookup('src/columns.h:22:'+(end+1)).length===1 && !lookup('rc/columns.h:22:'+(end+1)).length &&
    lookup('C:\\demo\\src\\columns.h:22:'+(end+1)).length===1,'match full path components in pasted compiler locations');
  const hit=lookup('COLUMNS.H:22:'+(end+4));
  check(hit.length===1 && hit[0].dataset.result==='edge:11' && hit[0].title.endsWith('L22:'+(end+1)) &&
    view.index.lines===lines,'reuse the editor index and show the start column of the matched name');
  q('.uml-finder[open] .uml-find-bar button').click();
  selectField('#3 L22:'+(end+1),11);
  check(view.focus==='Queue' && view.page===2 && markedName()==='tx10' && !view.adjacentWalk,
    'a location can narrow one declaration without leaving the incoming side');
  q('.uml-history').click();
  lookup('columns.h:22:'+(first+1));
  check(q('[data-history-step]') && !q('[data-history-step="0"]'),'filter history by exact source position');
  q('.uml-history-dialog .uml-find-bar button').click();
  const broken={nodes:[owner,nodes[2]],edges:batch.slice(0,2).map(edge=>({...edge,line:23,column:0}))};
  view.update(broken,false,'file:///alias.h',10);
  check(!view.follow_line(23,'file:///alias.h',0) && view.ambiguous,
    'overlapping candidates at one source position stay ambiguous');
  q('.uml-find').click();
  check(lookup('23:1').length===2,'show all coincident fields instead of guessing');
  broken.edges[1].column=5;
  view.update(broken,false,'file:///alias.h',11);
  check(!view.follow_line(22,'file:///alias.h',5) && view.follow_line(23,'file:///alias.h',0) && markedName()==='tx0',
    'column zero is valid only on the declarator line, never the first line of a split declaration');
  view.dispose();view.root.remove();
}

function check_type_path(check,t) {
  const jumps=[],view=ZephyrClassDiagram.mount({t,onLine:(...args)=>jumps.push(args)});
  const q=s=>view.root.querySelector(s),source='file:///nodes.h';
  document.body.append(view.root);
  const nodes=['root','port','rx','tx','gate','pipe','end','unused','detour'].map((id,i)=>({
    id,name:id,kind:'struct',line:i+1,members:[]
  }));
  const edges=[];
  function link(from,to,label) {
    const line=edges.length+10,member=nodes[from].members.length;
    nodes[from].members.push({name:'struct '+nodes[to].name+' *'+label,line});
    edges.push({from:nodes[from].id,to:nodes[to].id,member,line,label,kind:'association'});
  }
  for (let i=1;i<=4;i++) link(0,i,nodes[i].name);
  link(0,0,'self');link(0,5,'first');link(0,5,'second');
  link(6,5,'output');link(2,3,'cycle');link(3,1,'another');
  // A second path has three hops. The two-hop route uses a reverse edge.
  link(3,8,'detour');link(8,6,'destination');
  const graph={nodes,edges};
  view.update(graph,false,source,1);
  q('button[data-uml-member]').click();
  q('.uml-zoom button:nth-of-type(2)').click();
  const zoom=q('.uml-zoom output').textContent;
  check(!view.index.paths,'paths are not computed for an ordinary diagram');
  q('.uml-find').click();q('[data-kind=types]').click();
  const path=id=>q('[data-result="type:'+id+'"]').nextElementSibling;
  check(path('unused').disabled && path('root').disabled,'distinguish disconnected types and the current type');
  check(path('end').textContent===t('路径','Path')+' · 2','count pairs, not parallel fields');
  const tree=view.index.paths,search=q('.uml-finder input');
  search.value='end';search.dispatchEvent(new Event('input'));
  check(view.index.paths===tree,'reuse the origin traversal across searches');
  path('end').click();
  const picker=q('.uml-path select'),bar=q('.uml-path');
  check(picker.options.length===3 && picker.value==='5' && picker.options[0].textContent.includes('root → pipe'),
    'offer each field on the first segment');
  check(bar.scrollWidth<=bar.clientWidth+1 && q('.uml-hit.picked').dataset.umlEdge==='5','fit the split and locate a later relation page');
  picker.value='6';picker.dispatchEvent(new Event('change'));
  check(q('.uml-evidence').dataset.umlMember.includes('second'),'choose an exact parallel declaration');
  bar.querySelector('label + button').click();
  check(picker===q('.uml-path select') && picker.value==='7' && picker.title.includes('pipe ← end'),
    'reuse the path picker and keep the actual reverse direction');
  check(q('[data-uml-focus]').value==='end' && q('.uml-evidence').dataset.umlMember.includes('output'),'jump to the declaring type');
  bar.querySelector('button').click();
  check(picker.value==='6' && q('.uml-hit.picked').dataset.umlEdge==='6','previous link remembers the chosen field');
  const depth=view.back.length;
  check(view.follow_line(17,source) && picker.value==='7' && view.focus==='end' && view.back.length===depth,
    'source can cross to a reverse segment');
  bar.querySelector('button').click();
  check(picker.value==='6' && view.focus==='root' && jumps.length===1,'retain the earlier parallel choice');
  bar.lastElementChild.click();
  check(!q('.uml-path') && !q('[data-uml-edge="6"]') && q('[data-uml-member].picked') &&
    q('.uml-zoom output').textContent===zoom && jumps.length===1,'return to the original selection, page and zoom without opening source');
  q('.uml-forward').click();
  check(q('.uml-path select').value==='6','resume an exact path without replaying every link');
  check(q('.uml-history').hidden,'a single step needs no history menu');
  view.visit('rx');view.visit('tx');q('.uml-history').click();
  check(q('.uml-history-dialog[open]') && q('[data-history-step="0"]').hasAttribute('aria-current') &&
    q('[data-history-step="-2"]').textContent.includes('root.second → pipe'),'show the chosen path and the current location');
  q('[data-history-step="-2"]').click();
  check(q('.uml-path select').value==='6' && q('.uml-hit.picked').dataset.umlEdge==='6',
    'return directly to the chosen parallel link in a type path');
  q('.uml-find').click();
  check(search.value==='end' && q('[data-kind=types]').getAttribute('aria-pressed')==='true','keep the type query');
  view.update(graph,false,source,2);
  check(!q('.uml-path') && !view.index.paths && q('.uml-forward').disabled,'invalidate old paths with the diagram');

  nodes.length=edges.length=0;
  for (let i=0;i<=26;i++) nodes.push({id:'n'+i,name:'Layer'+i,kind:'struct',line:i+1,members:[]});
  for (let i=0;i<26;i++) {
    link(i,i+1,'next');
    if (i===20) link(i+1,i,'backup');
  }
  edges[21].column=5;
  view.update(graph,false,source,3);view.visit('n0');
  const controls=q('.uml-type-nav');
  const query=(input,value)=>{input.value=value;input.dispatchEvent(new Event('input'));};
  q('.uml-find').click();q('[data-kind=types]').click();
  query(q('.uml-finder input'),'Layer26');path('n26').click();
  const open=()=>q('.uml-path-open').click();
  check(!q('.uml-path-dialog') && !q('.uml-path option'),'long paths omit the native menu and defer the page');
  open();
  const list=q('.uml-path-dialog'),input=list.querySelector('input');
  const rows=()=>list.querySelectorAll('.uml-find-results button');
  check(rows().length===10 && rows()[0].hasAttribute('aria-current'),'one page starting with the current link');
  list.lastElementChild.lastElementChild.click();
  check(rows().length===10 && rows()[0].textContent.includes('11 / 26'),'browse links without changing selection');
  query(input,'#21 Layer20 nodes.h');check(rows().length===2,'same step in both directions');
  query(input,'#2 backup');check(!rows().length,'segment number is exact');
  query(input,'#21 nodes.h:31:8');
  check(rows().length===1 && rows()[0].textContent.includes('L31:6'),'show the exact field location in the reverse segment');
  query(input,'#21 backup L31');
  check(rows().length===1 && rows()[0].textContent.includes('Layer20 ← Layer21'),'match exact reverse relation and source');
  rows()[0].click();
  check(!list.open && q('.uml-hit.picked').dataset.umlEdge==='21' && document.activeElement===q('.uml-path-open'),
    'focus the chosen field and restore keyboard navigation');
  q('.uml-path > button:last-child').click();q('.uml-forward').click();open();
  check(q('.uml-path-dialog input').value==='#21 backup L31','preserve the path query across history');
  q('.uml-path-current').click();
  check(q('.uml-path-dialog [aria-current]').dataset.result==='edge:21' && q('.uml-path-dialog output').textContent==='21–27 / 27',
    'restore the exact current page including parallel links');
  q('.uml-path-dialog .uml-find-bar button:last-child').click();q('.uml-find').click();
  check(controls===q('.uml-type-nav') && q('.uml-finder input').value==='Layer26' && jumps.length===1,
    'keep the type menu mounted and the two queries separate without opening source');
  q('.uml-find-bar button').click();open();
  const byStep=()=>q('.uml-by-step').click(),step=n=>q('[data-path-step="'+n+'"]');
  const activeQuery=()=>q('.uml-path-dialog input');
  const trail=view.back.length;
  byStep();
  check(step(21).hasAttribute('aria-current') && step(21).textContent.includes('Layer20 ← Layer21') &&
    step(21).querySelector('.uml-step-count').textContent==='← 1' && q('.uml-path-dialog output').textContent==='1–1 / 1',
    'summarize only the reverse field matching the search without changing its direction');
  query(activeQuery(),'');const slider=q('.uml-path-dialog .uml-find-seek');
  slider.value='3';slider.dispatchEvent(new Event('input'));
  check(slider.getAttribute('aria-valuetext').includes('#21 · Layer20 ↔ Layer21') &&
    q('.uml-path-dialog output').textContent==='21–26 / 26' && step(1) && view.selected==='edge:21',
    'preview a path page by step and direction without changing the selected link or mounted rows');
  slider.dispatchEvent(new Event('change'));
  check(step(21).dataset.result==='edge:21' && step(21).textContent.includes('backup') &&
    step(21).querySelector('.uml-step-count').textContent==='→ 1  ← 1' &&
    step(21).querySelector('.uml-step-count').title.includes('Layer21 → Layer20') &&
    q('.uml-path-dialog').scrollWidth<=q('.uml-path-dialog').clientWidth+1,
    'a reciprocal segment is one row with both directions and its chosen declaration');
  query(activeQuery(),'#4');q('.uml-path-current').click();
  check(step(21).hasAttribute('aria-current'),'compare the current step outside a filtered overview');
  q('.uml-path-current').click();
  check(step(4) && !step(21) && activeQuery().value==='#4','return to the filtered overview');
  byStep();
  check(activeQuery().value==='#4' && !step(4) && q('.uml-path-dialog [data-result="edge:3"]'),
    'expand an isolated step without clearing an off-cursor filter');
  byStep();step(4).click();
  check(view.selected==='edge:3' && view.back.length===trail && jumps.length===1,'jump by step without reopening source or adding history');
  open();query(activeQuery(),'');q('.uml-path-dialog .uml-find-bar:last-child button:last-child').click();
  q('.uml-path-dialog .uml-find-bar:last-child button:last-child').click();step(21).click();
  check(view.selected==='edge:21','return to the chosen reverse link after browsing another step');
  q('.uml-path > button:last-child').click();q('.uml-forward').click();open();
  check(step(21).hasAttribute('aria-current') && step(21).dataset.result==='edge:21',
    'resume the same overview and the same reverse declaration through history');
  const field=view.index.byEdge[20],text=field.text;
  let scans=0;
  Object.defineProperty(field,'text',{get(){scans++;return text;}});
  query(activeQuery(),'#21 next');
  byStep();byStep();
  check(scans===1,'switching the same query between links and steps reuses the filtered path');
  check(!step(21).hasAttribute('aria-current') && step(21).dataset.result==='edge:20' &&
    step(21).textContent.includes('Layer20 → Layer21'),'select the first matching field when the remembered field is filtered out');
  step(21).click();open();query(activeQuery(),'');q('.uml-path-current').click();
  check(step(21).dataset.result==='edge:20','reuse the overview after the selected field changes');
  view.update(graph,true,source,3);
  check(!q('dialog') && !q('.uml-path'),'dismiss stale path results on diagram invalidation');
  view.update(graph,false,source,4);
  const go=id=>{const pick=q('[data-uml-focus]');pick.value=id;pick.dispatchEvent(new Event('change'));};
  go('n0');go('n1');
  q('[data-uml-member]').click();const sourceCalls=jumps.length;
  for(let i=2;i<=26;i++) go('n'+i);
  const render=view.render.bind(view);
  let paints=0;
  view.render=()=>{paints++;render();};
  q('.uml-history').click();
  const history=q('.uml-history-dialog'),filter=history.querySelector('input');
  check(!view.index.rows && !view.index.lines && history.scrollWidth<=history.clientWidth+1,
    'history fits narrow screens without indexing all declarations');
  query(filter,'L2');
  check(!q('[data-history-step]'),'line lookup excludes prefix collisions at lines 20–29');
  query(filter,'not-present');
  check(!q('[data-history-step]'),'unmatched history filters show no locations');
  query(filter,'Layer1 nodes.h L11 #1');
  check(history.querySelectorAll('[data-history-step]').length===1,'combine owner, file, member number and declaration line');
  q('[data-history-step="-25"]').click();
  check(view.focus==='n1' && q('[data-uml-member].picked') && paints===1 && !view.index.rows && jumps.length===sourceCalls,
    'skip 25 snapshots with one render, restore the exact field and avoid opening source');
  q('.uml-forward').click();check(view.focus==='n2','forward steps through the skipped positions');
  q('.uml-history').click();q('[data-history-step="24"]').click();
  check(view.focus==='n26' && paints===3 && q('.uml-forward').disabled,'jump forward in one render');
  q('.uml-history').click();q('.uml-history-dialog .uml-find-bar button').click();
  check(!q('.uml-history-dialog') && paints===3,'cancel without redrawing');
  for(let i=25;i>=0;i--) go('n'+i);
  q('.uml-history').click();
  check(view.root.querySelectorAll('[data-history-step]').length===33,'retain only the current location and 32 saved snapshots');
  view.update(graph,false,source,5);
  check(!q('.uml-history-dialog') && q('.uml-history').hidden,'invalidate open history on a new revision');
  edges.push({...edges[0],label:'second'});
  view.update(graph,false,source,6);
  q('.uml-find').click();q('[data-kind=types]').click();path('n1').click();
  const pair=q('.uml-path select');
  pair.value=String(edges.length-1);pair.dispatchEvent(new Event('change'));
  const before=paints;
  q('.uml-evidence').click();
  check(q('.uml-path select')===pair && pair.value===String(edges.length-1) && paints===before &&
    view.follow_line(edges[0].line,source) && pair.value===String(edges.length-1),
    'a shared declaration keeps the explicitly chosen wire without rebuilding the cards');
  view.dispose();view.root.remove();
}

async function exercise() {
  const q=s=>document.querySelector(s);
  const check=(condition,detail)=>{if (!condition) throw Error(detail);};
  const result={width:innerWidth,theme:document.documentElement.dataset.theme};
  try {
    const zh=result.theme==='light',t=(chinese,english)=>zh?chinese:english;
    const members=Array.from({length:7},(_,i)=>({name:'uint32_t value'+i,line:10+i}));
    const nodes=['card','function','channel','token','bus','driver'].map((id,i)=>({id,name:id,kind:'struct',line:1+i,members:i?[]:members}));
    nodes[1].members.push({name:'struct card *owner',line:30});
    nodes[5].name='NetworkFrameQueue';
    const edges=nodes.slice(1).map((node,i)=>({from:'card',to:node.id,line:20+i,kind:'composition',label:'field'+i}));
    edges.push({from:'function',to:'card',kind:'association',line:30,label:'owner',conditional:true},
      {from:'card',to:'card',kind:'association',line:33,label:'next'});
    const model={signals:[],calls:[],entries:[],symbols:[],class_diagram:{nodes,edges}};
    const state={graph:model,version:1,current:1,uri:'sample.h'};
    let line,column,exports=0;
    const view=ZephyrSourceRelations.mount({container:q('main'),nav:q('nav'),t,onLine:(n,file,col)=>{line=n;column=col;},onExportClassDiagram:()=>exports++});
    view.update(state);q('[data-mode="class_diagram"]').click();
    const canvas=q('.uml-canvas'),picker=q('[data-uml-focus]');
    check(canvas.scrollWidth<=canvas.clientWidth+1,'class diagram fits the split at reading size');
    const bounds=selector=>q(selector).getBoundingClientRect();
    const focus=bounds('.uml-focus'),first=bounds('[data-owner="function"]');
    check(canvas.clientWidth<575?first.top>focus.bottom:first.left>focus.right,'switch layout according to the canvas width');
    check(q('.uml-back').disabled && q('.uml-forward').disabled,'starts with an empty type trail');
    q('button[data-uml-type="card"]').click();check(line===1,'selected type');
    q('[data-uml-member="uint32_t value1"]').click();check(line===11,'selected member');
    q('button[data-uml-edge="0"]').click();check(line===20,'selected composition label');
    const reverse=q('path[data-uml-edge="5"]');reverse.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    check(line===30 && reverse.classList.contains('picked'),'select reverse edge');
    const selectedWire=getComputedStyle(reverse.previousElementSibling);
    check(parseFloat(selectedWire.strokeWidth)===3 && selectedWire.strokeDasharray!=='none',
      'the selected association preserves its conditional dashes and direction');
    check(q('[data-uml-member="struct card *owner"]').classList.contains('uml-evidence'),'edge highlights the declaring member');
    check(q('path[data-uml-edge="0"]').getAttribute('d')!==reverse.getAttribute('d'),'separate reciprocal paths');
    check(q('[marker-start]') && q('[marker-end]'),'edge direction markers');
    const label=q('button[data-uml-edge="5"]'),peer=q('button[data-uml-edge="1"]');
    const traced=()=>[...canvas.querySelectorAll('button[data-uml-edge].uml-traced')].map(n=>n.dataset.umlEdge).join(',');
    const preview=(target,type)=>target.dispatchEvent(new PointerEvent(type,{bubbles:true}));
    check(q('.uml-link-locator').hidden,'a short relationship consumes no extra row');
    check(label.dataset.direction==='incoming' && traced()==='5' && q('.uml-evidence.uml-traced') &&
      q('[data-owner="card"].uml-traced') && q('[data-owner="function"].uml-traced'),'mark both actual endpoints and owner field');
    const geo=bounds('.uml-layout');
    preview(peer,'pointerover');
    check(traced()==='1' && q('[data-owner="channel"].uml-traced') && !q('[data-owner="function"].uml-traced') &&
      reverse.classList.contains('picked') && line===30 && q('.uml-back').disabled &&
      bounds('.uml-layout').height===geo.height,'preview the other end without selecting, navigating or displacing the diagram');
    preview(peer,'pointerout');
    check(traced()==='5' && !q('.uml-layout.uml-previewing'),'restore selected link when the pointer leaves');
    preview(q('path[data-uml-edge="0"]'),'pointerover');
    check(traced()==='0' && q('.uml-wire.uml-traced[marker-start]'),'the stroke previews the correct composition');
    preview(q('path[data-uml-edge="0"]'),'pointerout');
    peer.focus();
    check(traced()==='1' && line===30,'keyboard focus previews without a source jump');
    peer.blur();check(traced()==='5','blur restores the selected relationship');
    const pivot=id=>q('[data-uml-pivot="'+id+'"]').click();
    const back=()=>q('.uml-back').click(),forward=()=>q('.uml-forward').click();
    pivot('function');
    check(picker.value==='function' && q('.uml-hit.picked').dataset.umlEdge==='5','keep exact edge across reciprocal relationships');
    check(q('button[data-uml-edge="5"]').dataset.direction==='outgoing' && traced()==='5','reverse the direction cue at the other end');
    check(q('.uml-back').title.includes('card') && line===30,'show the origin without navigating source');
    back();
    check(picker.value==='card' && q('.uml-forward').title.includes('function'),'back to the original type');
    q('[data-more]').click();check(q('[data-uml-member="uint32_t value6"]'),'expanded members');
    q('[data-uml-member="uint32_t value6"]').focus();
    view.update(state);check(document.activeElement.dataset.umlMember==='uint32_t value6','retain keyboard focus on refresh');
    const before=q('.uml-zoom output').textContent;
    q('.uml-canvas').dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-10,cancelable:true}));
    check(before!==q('.uml-zoom output').textContent,'zoom');
    check(q('.uml-wire.uml-traced')?.nextElementSibling.dataset.umlEdge==='5','rebind the traced stroke after zoom');
    preview(q('button[data-uml-edge="0"]'),'pointerover');
    check(canvas.querySelectorAll('.uml-wire.uml-traced').length===1 &&
      q('.uml-wire.uml-traced').nextElementSibling.dataset.umlEdge==='0','replace the exact stroke after a redraw');
    preview(q('button[data-uml-edge="0"]'),'pointerout');
    q('.uml-footer button:last-of-type').click();check(q('path[data-line="33"]'),'self relation on next page');
    check(!q('[data-uml-pivot="card"]'),'no pivot to the same type');
    const loop=q('button[data-uml-edge="6"]');
    preview(loop,'pointerover');
    check(loop.dataset.direction==='self' && canvas.querySelectorAll('.uml-card.uml-traced').length===1,
      'a self relation only has one participating type');
    preview(loop,'pointerout');
    q('button[data-uml-edge="4"]').click();
    canvas.style.maxHeight='160px';canvas.scrollTop=90;
    const scroll=canvas.scrollTop,zoom=q('.uml-zoom output').textContent;
    pivot('driver');
    check(scroll>0 && picker.value==='driver' && q('.uml-forward').disabled,'new branch forgets forward history');
    const wireRect=q('button[data-uml-edge="4"]').getBoundingClientRect(),viewport=canvas.getBoundingClientRect();
    check(wireRect.top>=viewport.top-2 && wireRect.bottom<=viewport.bottom+2 && line===24,
      'pivot keeps the exact selected link in sight without reopening source');
    q('[data-more="card"]').click();
    q('.uml-zoom button:last-child').click();
    pivot('card');
    const heading=q('[data-owner="driver"] .uml-heading'),name=heading.querySelector('[data-uml-type] > span');
    const title=name.getBoundingClientRect(),action=heading.querySelector('[data-uml-pivot]').getBoundingClientRect();
    check(title.top>=action.bottom || title.right<=action.left,'pivot action stays clear of the type identifier');
    check(title.height<=parseFloat(getComputedStyle(name).lineHeight)+1 && heading.scrollWidth<=heading.clientWidth+1,
      'use the complete narrow heading for a type name');
    back();
    back();
    check(picker.value==='card' && q('[data-uml-focus]')===picker && document.activeElement===picker,'reuse type picker and restore focus');
    check(q('[data-uml-member="uint32_t value6"]') && q('.uml-zoom output').textContent===zoom,'restore expanded members and zoom');
    check(Math.abs(canvas.scrollTop-scroll)<2 && q('.uml-hit.picked').dataset.umlEdge==='4','restore pan, page and selection');
    forward();
    check(picker.value==='driver' && !q('[data-uml-member="uint32_t value6"]') && q('.uml-zoom output').textContent===before,
      'forward retains its own collapsed state and reading size');
    pivot('card');
    check(picker.value==='card' && q('path[data-line="33"]') && line===24,'jump to the page with the incoming relation without changing source');
    canvas.style.maxHeight='';
    q('[data-command="export-class-diagram"]').click();check(exports===1,'export current');
    view.update({...state,current:2,issue:'incomplete'});
    check(q('button[data-uml-type]').disabled && q('button[data-uml-edge]').disabled && q('[data-command="export-class-diagram"]').disabled,'stale actions');
    view.update({...state,current:3,version:3});check(!q('.uml-hit.picked'),'new source revision clears the previous edge selection');
    check(q('.uml-back').disabled && q('.uml-forward').disabled,'new revision invalidates navigation');
    const selection=q('[data-uml-focus]');selection.value='bus';selection.dispatchEvent(new Event('change'));
    check(q('.uml-focus [data-uml-type]').dataset.umlType==='bus','focus type');
    back();check(selection.value==='card','selector and pivot share the same trail');
    const duplicate={...nodes[1],id:'other',file:'file:///api.h',line:79};
    view.update({...state,uri:'other.h',graph:{...model,class_diagram:{nodes:[...nodes,duplicate],edges}}});
    check(q('[data-uml-focus] option[value="other"]').textContent.includes('api.h L79') && q('.uml-forward').disabled,
      'switching documents disambiguates matching type names and drops previous visits');
    check(document.documentElement.scrollWidth<=innerWidth,'page overflow');
    view.update({...state,uri:'other.h',version:2,current:2,graph:{...model,class_diagram:{nodes:[],edges:[]}}});
    check(q('.uml-layout.empty') && !q('[data-uml-member]'),'empty source');
    q('[data-mode="signals"]').click();check(!q('.uml-workspace'),'switch away');
    const declaration='struct Frame *left, *right';
    const ports={nodes:[{...nodes[0],members:[{name:declaration,line:42}]},nodes[1]],edges:['right','left'].map(label=>({
      from:'card',to:'function',kind:'association',line:42,member:0,label,column:declaration.indexOf(label)
    }))};
    view.update({...state,uri:'ports.h',graph:{...model,class_diagram:ports}});
    q('button[data-uml-edge="0"]').click();
    check(line===42 && column===declaration.indexOf('right'),'send the source column through the current file tab');
    check(view.follow_line(42,'ports.h','ports.h',declaration.indexOf('left')+1) &&
      q('button[data-uml-edge="1"]').classList.contains('picked') && column===declaration.indexOf('right'),
      'the current file tab forwards the cursor column even when edges are not in source order');
    q('[data-mode="signals"]').click();
    check_class_finder(check,t);
    check_adjacent_picker(check,t);
    check_parallel_fields(check,t);
    check_group_ports(check,t);
    check_type_path(check,t);
    await check_header_navigation(check,t);
    result.ok=true;
  } catch(error) {result.error=error.message;}
  parent.postMessage(result,'*');
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('UML canvas links declarations and directional edges to source at narrow and full widths',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-uml-ui-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
    const uri=name=>pathToFileURL(path.resolve(__dirname,'../extension/media/threadStudio',name)).href;
    const scripts=['ui','classDiagram','call_paths','projectCallTree','sourceRelations','programDesk','studioToolbar','resultList','sourceWorkspace','sourceBuffer','studioProjectSource'].map(n=>'<script src="'+uri(n+'.js')+'"></script>').join('');
    const styles=['liveSource','sourceRelations','classDiagram'].map(n=>'<link rel="stylesheet" href="'+uri(n+'.css')+'">').join('');
    const widths=[360,447,720,1640],themes=['dark','light'];
    for (const theme of themes) {
      const page='<!doctype html><html data-theme="'+theme+'"><meta charset="utf-8">'+styles+
        '<style>html{--vscode-font-size:14px;--vscode-font-family:sans-serif;--vscode-editor-background:'+(theme==='dark'?'#222':'#fff')+'}</style>'+
        '<body><nav></nav><main></main>'+scripts+'<script>'+check_header_navigation.toString()+';'+check_class_finder.toString()+';'+check_adjacent_picker.toString()+';'+check_parallel_fields.toString()+';'+check_group_ports.toString()+';'+check_type_path.toString()+';('+exercise.toString()+')()</script></body></html>';
      await fs.writeFile(path.join(dir,theme+'.html'),page);
    }
    // Each frame exercises a full studio. Run one theme at a time so slow
    // hosts do not need to render eight canvases inside one Chrome timeout.
    for (const theme of themes) {
      const frames=widths.map(width=>'<iframe width="'+width+'" height="680" src="'+theme+'.html"></iframe>');
      const file=path.join(dir,'test-'+theme+'.html');
      await fs.writeFile(file,'<!doctype html><pre id="out"></pre><script>const results=[];onmessage=e=>{results.push(e.data);out.textContent=JSON.stringify(results)}</script>'+frames.join(''));
      const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--disable-extensions','--no-first-run',
        '--window-size=1920,1080','--user-data-dir='+path.join(dir,'profile-'+theme),'--virtual-time-budget=5000','--dump-dom',pathToFileURL(file).href],
        {windowsHide:true,maxBuffer:1024*1024,timeout:30000});
      const results=JSON.parse(stdout.match(/<pre id="out">([^<]*)<\/pre>/)?.[1]||'[]');
      for (const width of widths) assert.deepEqual(results.find(r=>r.width===width && r.theme===theme),{width,theme,ok:true});
    }
  });
