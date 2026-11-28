'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {make_insertion}=require('../extension/studioProgramTypes');
const {lexical_index}=require('../extension/studioProgramIndex');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function exercise() {
  const q=s=>document.querySelector(s),label=name=>q('[aria-label="'+name+'"]');
  const by_text=(root,text)=>[...root.querySelectorAll('button')].find(button=>button.textContent===text);
  const put=(control,value)=>{control.value=value;control.dispatchEvent(new Event(control.tagName==='SELECT'?'change':'input',{bubbles:true}));};
  const check=(yes,why)=>{if(!yes) throw Error(why);};
  const calls=[],last=()=>calls.at(-1);
  const view=ZephyrProjectSymbols.mount({mount:q('main'),T:(_,en)=>en,onAction:(op,fields)=>calls.push({op,...fields})});
  const reply=(kind,data={},request=last().request)=>view.receive({type:'programSymbols',kind,request,status:'ok',...data});
  const file={id:0,path:'firmware/include/main.hpp',version:3,language:'cpp'};
  const symbols=['type','function','global','static'].map((kind,i)=>({id:i+1,kind,name:'record_'+kind,
    spelling:kind==='type'?'record_type':undefined,line:10+i,detail:''}));
  const index=(version=file.version)=>reply('index',{file:{...file,version},symbols,source:'lexical'});
  const source=label('Project symbols'), files=q('.zv-symbol-list'), browser=q('.zv-symbol-browser');
  const form=()=>q('.zv-declaration');
  const add=()=>by_text(source,'New source type').click();
  const save=()=>by_text(source,'Insert into file').click();
  const refresh=()=>by_text(source,'Refresh').click();
  check(source.hidden,'opt-in source tools');
  view.open();check(last().op==='listFiles','ask for user workspace C and C++ files');
  const files_query=last();
  const all_files=[file,...Array.from({length:68},(_,i)=>({id:i+1,path:'src/gpio'+i+'.c'}))];
  const page=(files,total,offset=0)=>reply('files',{files,total,offset});
  page(all_files.slice(0,32),all_files.length);
  check(files.querySelectorAll('li').length===32,'bounded source listing');
  by_text(files,'Show more').click();
  check(last().session===files_query.session && last().offset===32,'continue the same catalog');
  page(all_files.slice(32,64),all_files.length,32);check(files.querySelectorAll('li').length===64,'file pagination');
  put(files.querySelector('input'),'fmh');
  check(last().offset===0 && last().query==='fmh','search the entire catalog');
  page([file],1);check(files.querySelectorAll('li').length===1,'fuzzy file search');
  files.querySelector('li button').click();check(last().id===0 && last().op==='openFile','selected actual indexed file');
  index();check(browser.querySelectorAll('li').length===4 && !browser.hidden,'show file symbols');
  put(label('Symbol kind'),'static');put(label('Search symbols in file'),'rcst');
  const variable=browser.querySelector('li button');
  check(browser.querySelectorAll('li').length===1 && variable.textContent.includes('L13'),'file-static variable with source line');
  variable.click();check(last().op==='reveal' && last().id===4 && last().file===0 && last().version===3,'reveal exact versioned symbol');
  const issue=()=>form().querySelector('[role=status]').textContent;
  add();save();check(issue().includes('type name') && label('Type name').getAttribute('aria-invalid')==='true','inline validation');
  put(label('Value (optional)'),'-1');put(label('Type name'),'  ');
  check(issue().includes('type name'),'the required name is still missing');
  put(label('Type name'),'Status');check(!issue() && !label('Type name').hasAttribute('aria-invalid'),'corrected name clears its feedback');
  save();check(issue().includes('member name'),'submission still checks the remaining fields');
  put(label('Member name'),'READY');check(!issue(),'corrected enum member clears its feedback');
  put(label('Declaration kind'),'struct');put(label('Member name'),'counter');put(label('Field type'),'unsigned int');
  by_text(form(),'Add member').click();
  check(form().querySelectorAll('.zv-declaration-row').length===2,'add a struct field');
  form().querySelectorAll('[aria-label="Remove member"]')[1].click();
  save();check(last().form.fields[0].name==='counter' && last().form.fields[0].type==='unsigned int','struct declaration reaches host');
  reply('created',{status:'stale'});check(by_text(form(),'Insert into file').disabled && label('Type name').value==='Status','stale edit preserves draft');
  refresh();index(7);
  put(label('Declaration kind'),'enum');put(label('Type name'),'Mode');
  check(label('Member name').value==='READY','switching kind retains members');
  save();check(last().version===7 && last().form.members[0].value==='-1','explicit refresh uses new disk revision');
  reply('created',{status:'conflict'});check(form().querySelector('[role=status]').textContent.includes('Choose another name'),'conflict stays in form');
  put(label('Declaration kind'),'alias');put(label('Type name'),'Counter');put(label('Underlying type'),'record_type');
  check([...q('datalist').options].some(o=>o.value==='record_type'),'source types suggested for a declaration');
  view.close();view.open();check(!source.hidden && label('Underlying type').value==='record_type','hide/show retains draft');
  save();check(last().form.kind==='alias' && last().form.target==='record_type','alias shape');
  const before=calls.length;save();check(before===calls.length,'prevent duplicate insertion');
  reply('created',{file:{...file,version:8},symbols,source:'provider'});
  check(!browser.hidden && form().hidden,'success leaves form');
  by_text(source,'Choose file').click();by_text(source,'Browse…').click();
  check(last().op==='browse','native system file picker');
  reply('index',{status:'cancelled'});check(!files.hidden,'cancel browse stays on file list');
  by_text(source,'Browse…').click();
  reply('index',{status:'outside'});
  check(source.querySelector('output[role=status]').textContent.includes('in this project'),'picker explains project boundary');
  view.close();view.open_files();check(last().op==='listProjectFiles','direct picker searches project sources and configuration');
  put(files.querySelector('input'),'dcbh');
  page([{id:77,path:'drivers/common/board.hpp'}],1);files.querySelector('li button').click();
  check(last().op==='openSource' && last().id===77,'direct project picker opens the selected source');
  reply('opened');check(source.hidden,'successful direct selection returns to the editable file');
  view.open_files();by_text(source,'Browse…').click();check(last().op==='browseSource','direct native file picker');
  reply('opened',{status:'cancelled'});check(!source.hidden && !files.hidden,'cancelling native browse retains results');
  view.reset();reply('files',{files:[file]},files_query.request);view.open();
  check(files.querySelectorAll('li').length===0 && last().op==='listFiles','cleared project ignores old messages');
  check(document.documentElement.scrollWidth<=innerWidth,'layout fits viewport');
  return calls.filter(call=>call.op==='createType').map(call=>call.form);
}

/** Replay the browser's exact form payloads through the host writer and compile the resulting header. */
async function verify_forms(forms) {
  const source='#ifndef STUDIO_TYPES_H\r\n#define STUDIO_TYPES_H\r\ntypedef unsigned int record_type;\r\n#endif\r\n';
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-studio-declarations-'));
  try {
    for (const [extension,language] of [['h','c'],['hpp','c++']]) {
      let text=source;
      for (const form of forms) {
        const insertion=make_insertion(text,form,language==='c++',lexical_index(text).names,'\r\n');
        assert.equal(insertion.status,'ok','host must accept the browser '+form.kind+' form');
        text=text.slice(0,insertion.offset)+insertion.text+text.slice(insertion.offset);
      }
      assert.match(text,/unsigned int counter;/);assert.match(text,/READY = -1,/);
      assert.match(text,/typedef record_type Counter;\r\n\r\n#endif/);
      const header=path.join(temp,'types.'+extension);
      await fs.writeFile(header,text);
      if (process.env.ZEPHYR_TEST_CC)
        await promisify(execFile)(process.env.ZEPHYR_TEST_CC,['-fsyntax-only','-x',language,header],{windowsHide:true});
    }
  } finally {await fs.rm(temp,{recursive:true,force:true,maxRetries:3});}
}

test('the source panel browses project symbols and preserves enum, struct and alias drafts through failed edits',
  browser_required,t=>exercise_webview(t,{exercise,verify:verify_forms,scripts:['ui','sourceTypeForm','resultList','projectSymbols'],
    styles:['programView','projectSymbols'],body:'<main style="max-width:30rem"></main>'}));

test('the project source graph reaches the final file and keeps the system picker and definition locations',browser_required,t=>
  exercise_webview(t,{scripts:['ui','resultList','sourceWorkspace'],styles:['studioProjectSource','projectSymbols'],exercise:()=>{
    const check=(value,why)=>{if(!value) throw Error(why);};
    const calls=[],last=()=>calls.at(-1);
    const picker=new ZephyrSourceWorkspace.source_chooser((_,en)=>en,(op,fields)=>calls.push({op,...fields}));
    document.body.append(picker.root);picker.toggle();
    const files=Array.from({length:99},(_,i)=>({label:'project/driver'+i+'.hpp',uri:'file:///'+i}));
    const reply=(items=files,request=last().request,offset=last().offset)=>picker.show_files({request,
      files:items.slice(offset,offset+32),offset,total:items.length});
    const {more,items,search}=picker.results;
    reply();
    while (!more.hidden) {more.click();reply();}
    check(items.children.length===99 && document.activeElement.textContent==='project/driver96.hpp','final page reached with focus');
    items.lastChild.querySelector('button').click();
    check(last().op==='pick' && last().uri===files.at(-1).uri,'last source can be opened');
    picker.toggle();
    const stale=last().request;search.value='dr99';search.dispatchEvent(new Event('input'));
    reply(files,stale,0);check(!items.children.length,'outdated page ignored');
    reply([files.at(-1)]);check(last().query==='dr99' && items.children.length===1,'query addresses the full catalog');
    picker.browse.click();check(last().op==='browse','system dialog is still available');
    picker.show_definitions({id:17,files});
    while (!more.hidden) more.click();
    items.lastChild.querySelector('button').click();
    check(last().op==='chooseDefinition' && last().id===17 && last().index===files.at(-1).uri,'all definition locations reachable');
  }}));
