'use strict';

const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const test=require('node:test');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const {ManualIndex}=require('../extension/manualIndex');
const {markup}=require('../extension/manualSearch');

function exercise(pages,zh) {
  const get=selector=>document.querySelector(selector);
  const check=(ok,label)=>{if(!ok) throw Error(label);};
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  let sequence=0;
  const reply=(request,page,loading=false)=>send({...request,...page,type:'results',session:1,sequence:++sequence,loading});
  const start=(request,page,loading=false)=>{
    send({...request,type:'query'});
    reply(request,page,loading);
  };
  const input=get('.bar input');
  const press=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  try {
    send({type:'index',session:1,root:'Zephyr',saved:[]});
    for (const kind of ['all','api']) {
      const request={kind,query:'k_mutex_lok',page:0};
      start(request,pages.miss,true);
      check(!get('.manual-suggestions'),'no correction while indexing');
      reply(request,pages.miss);
      const suggestion=get('.manual-suggestions button');
      check(input.value===request.query && suggestion?.textContent==='k_mutex_lock','original spelling is retained');
      check(get('.manual-suggestions strong').textContent.includes(zh?'接口':'APIs'),'localized prompt');
      press('ArrowDown');
      check(document.activeElement===suggestion && input.value===request.query,'arrow focuses without following');
      suggestion.click();
      const next=messages.at(-1);
      check(next.kind===kind && next.query==='k_mutex_lock' && next.type==='search','respect search filter');
      reply(next,pages.found);
      check(get('.preview')?.textContent.includes('k_mutex_lock'),'preview the suggested API');
      get('.bar button').click();
      check(messages.at(-1).query===request.query && input.value===request.query,'back restores original typo');
      reply(messages.at(-1),pages.miss);
      suggestion.click();
      check(input.value===request.query,'ignore detached suggestions');
    }
    check(!messages.some(m=>m.type==='open'),'reading never jumps to the editor');
    check(document.documentElement.scrollWidth<=innerWidth,'no page overflow');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('spelling suggestions preserve scope and the original visit in both languages',{
  skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'
},async t=>{
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const dir=await fs.mkdtemp(path.join(cache,'manual-lookup-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const index=new ManualIndex();
  index.add('api','include/zephyr/kernel.h','/** Lock the mutex. */ int k_mutex_lock(void);');
  const pages={miss:index.search({query:'k_mutex_lok',kind:'all'}),found:index.search({query:'k_mutex_lock',kind:'all'})};
  for (const zh of [true,false]) {
    const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
      {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},zh);
    const script='<script nonce="'+html.match(/script nonce="([^"]+)"/)[1]+'">';
    const before=script+'const messages=[];const acquireVsCodeApi=()=>({postMessage:m=>messages.push(m)});</script>';
    const after=script+'('+exercise.toString()+')('+JSON.stringify(pages).replaceAll('<','\\u003c')+','+zh+');</script>';
    const file=path.join(dir,'manual.html');
    await fs.writeFile(file,html.replace('<script nonce=',before+'<script nonce=').replace('</body>',after+'</body>'));
    for(const width of [359,1400]) {
      const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
        '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',680','--dump-dom',pathToFileURL(file).href],
      {windowsHide:true,timeout:15000,env:{...process.env,TMP:dir,TEMP:dir,TMPDIR:dir}});
      assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',String(width)+' '+(zh?'zh':'en'));
    }
  }
});
