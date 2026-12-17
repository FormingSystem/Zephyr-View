'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {ManualIndex}=require('../extension/manualIndex');
const {markup}=require('../extension/manualSearch');

function exercise(zh,home,chapter) {
  const check=(ok,label)=>{if (!ok) throw Error(label);};
  const get=selector=>document.querySelector(selector);
  const send=data=>dispatchEvent(new MessageEvent('message',{data:{session:8,...data}}));
  const update=(saved,error)=>send({type:'bookmarks',saved,error});
  const reply=(page,query=messages.at(-1))=>send({...query,...page,type:'results',sequence:messages.length,loading:false});
  const guide={key:'guide',file:'GETTING_STARTED.md',title:chapter.items[0].title,parents:[],kind:'guide'};
  const api={key:'api',file:'kernel.h',title:'k_mutex_lock',parents:[],kind:'api'};
  const doc={key:'doc',file:'mutex.md',title:'Mutexes',parents:[],kind:'doc'};
  try {
    const query={type:'query',kind:'catalog',query:'',page:0};
    send(query);
    send({type:'index',saved:[doc,api]});
    reply(home,query);
    const filter=get('.saved-filter input');
    const source=get('.saved-filter select');
    const choose=kind=>{
      source.value=kind;
      source.dispatchEvent(new Event('change'));
    };
    filter.value='nothing';
    filter.dispatchEvent(new Event('input'));
    check(get('.saved-clear').offsetWidth && !get('.saved-open'),'clear an empty filter');
    get('.saved-clear').click();
    check(document.activeElement===filter && get('.saved-list').childElementCount===2,'restore list and focus');
    choose('api');
    const status=get('.status').textContent;
    const remove=get('.saved-row button:last-child');
    remove.focus();
    remove.click();
    update([doc,api],'write');
    check(get('.saved-sections [role=alert]')?.offsetWidth && document.activeElement===remove,'shelf write error');
    check(get('.status').textContent===status && source.value==='api','preserve status and filter on failure');
    remove.click();
    update([doc]);
    check(!get('.saved-error') && !source.value && get('.saved-open').dataset.key==='doc','last matching row removed');
    check(document.activeElement===get('.saved-open'),'visible fallback after removal');

    choose('doc');
    get('.guide-card').click();
    reply(chapter);
    const pin=get('.preview-tools .save-section');
    pin.focus();
    pin.click();
    update([doc],'full');
    const error=get('.preview-tools [role=alert]');
    check(get('.status').hidden && error?.offsetWidth && error.textContent.includes(zh?'收藏已满':'Saved list full'),
      'localized full message in reader');
    check(document.activeElement===pin && pin.getAttribute('aria-pressed')==='false','no false save');
    check(document.documentElement.scrollWidth<=innerWidth,'error fits window');
    pin.click();
    update([guide,doc]);
    check(!get('.saved-error') && pin.getAttribute('aria-pressed')==='true','successful retry clears error');
    get('.outline button').click();
    reply(home);
    check(!source.value && get('.saved-open').dataset.key==='guide','unhide new favorite');
    choose('guide');
    get('.saved-open').click();
    send({...messages.at(-1),type:'bookmarkTarget',chapter:{file:guide.file,kind:'guide',index:0}});
    reply(chapter);
    get('.save-section').click();
    update([doc]);
    get('.outline button').click();
    reply(home);
    check(document.activeElement===get('.saved-open') && get('.saved-open').dataset.key==='doc',
      'return to a visible item after unpinning the original in preview');
    choose('doc');
    update([{...doc,key:'other',title:'Threads'},doc]);
    check(source.value==='doc' && get('.saved-list').childElementCount===2,'preserve useful filter');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('saved filters recover after writes and bookmark errors stay visible in the active view',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const cache=path.resolve(__dirname,'../.cache');
    const base=os.tmpdir().startsWith(cache+path.sep) ? os.tmpdir() : cache;
    await fs.mkdir(base,{recursive:true});
    const dir=await fs.mkdtemp(path.join(base,'saved-feedback-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    for (const [zh,width] of [[true,360],[false,1024]]) {
      const index=new ManualIndex();
      const file='GETTING_STARTED.md';
      index.add('guide',file,zh?'# 快速入门\n\n正文':'# Get started\n\nReading');
      const args=[zh,index.search({kind:'catalog'}),index.search({kind:'guide',within:file})];
      const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
        {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},zh);
      const script='<script nonce="'+html.match(/script nonce="([^"]+)"/)[1]+'">';
      const host=script+'const messages=[];const acquireVsCodeApi=()=>({postMessage:m=>messages.push(m)});</script>';
      const run=script+'('+exercise.toString()+')(...'+JSON.stringify(args).replaceAll('<','\\u003c')+');</script>';
      const page=path.join(dir,'index.html');
      await fs.writeFile(page,html.replace('<script nonce=',host+'<script nonce=').replace('</body>',run+'</body>'));
      const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
        '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',700','--dump-dom',pathToFileURL(page).href],
      {windowsHide:true,timeout:15000,env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}});
      assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',String(width));
    }
  });
