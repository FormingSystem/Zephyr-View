'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const {ManualIndex}=require('../extension/manualIndex');
const {markup}=require('../extension/manualSearch');

function exercise(query,pages,zh) {
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const get=selector=>document.querySelector(selector);
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  const wide=matchMedia('(min-width:59em) and (min-height:450px)').matches;
  const input=get('.bar input');
  const walk=get('.result-walk');
  const [previous,position,next]=walk.children;
  let sequence=0;
  const reply=page=>send({...pages[page],type:'results',kind:'all',query,page,
    sequence:++sequence,session:1,loading:false});
  const verify=rank=>{
    const context=get('.hit[open] > .api-summary');
    const code=get('.matched-return');
    const viewport=wide ? get('.reader').getBoundingClientRect() : {bottom:innerHeight};
    const top=(wide ? get('.preview-tools') : context).getBoundingClientRect();
    check(code?.textContent==='-EBUSY' && position.textContent.endsWith(rank+' / 23'),'active code '+rank);
    check(code.getBoundingClientRect().top>=top.bottom-1 &&
      code.nextElementSibling.getBoundingClientRect().bottom<=viewport.bottom+1,'visible code and reason '+rank);
    if (!wide) {
      check(top.top>=get('header').getBoundingClientRect().bottom-1 && top.height<52,'compact pinned row '+rank);
      check(context.querySelector('.result-back').offsetWidth>0 &&
        context.querySelector('.result-rank').textContent===rank+' / 23','return and rank '+rank);
      check(context.querySelector('strong').textContent===get('.preview-title').textContent,'current declaration');
      check(document.documentElement.scrollWidth<=innerWidth,'no horizontal overflow');
    }
  };
  try {
    document.body.style.setProperty('--vscode-font-size',zh?'16px':'13px');
    send({type:'index',session:1});
    send({type:'query',kind:'all',page:0,query});
    reply(0);
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    verify(1);
    if (!wide) {
      const summary=get('.hit[open] summary');
      const count=messages.length;
      summary.querySelector('.result-back').click();
      check(!get('.preview') && document.activeElement===summary && input.value===query &&
        messages.length===count,'return to this result without a new search');
      check(summary.getBoundingClientRect().top>=get('header').getBoundingClientRect().bottom-1,
        'restored result stays below the search bar');
      get('.manual-more').click();
    }
    document.querySelectorAll('.hit summary')[18].click();
    verify(19);
    next.click();
    verify(20);
    next.click();
    check(messages.at(-1).page===1,'requested second page');
    reply(1);
    verify(21);
    previous.click();
    check(messages.at(-1).page===0,'requested previous page');
    reply(0);
    verify(20);
    if (wide) {
      const reader=get('.reader');
      reader.scrollTop=90;
      get('.find-error').click();
      get('.bar button').click();
      reply(0);
      check(reader.scrollTop===90 && position.textContent.endsWith('20 / 23'),
        'history keeps the manual scroll position ahead of automatic return navigation');
    }
    check(!messages.some(m=>m.type==='open'),'stay in the reader');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('a return lookup keeps the API and reason visible while walking across pages',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const cache=path.resolve(__dirname,'../.cache');
    const base=os.tmpdir().startsWith(cache+path.sep) ? os.tmpdir() : cache;
    await fs.mkdir(base,{recursive:true});
    const dir=await fs.mkdtemp(path.join(base,'manual-context-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    const index=new ManualIndex();
    index.add('api','include/zephyr/probe.h',Array.from({length:23},(_,i)=>[
      '/** '+ 'Long description before the return values. '.repeat(40),
      ' * @retval 0 Done.',
      ' * @retval -EBUSY Another thread holds the lock.',
      ' * @retval -EAGAIN Timed out.',
      ' */ int probe_very_long_api_identifier_'+i+'(void);'
    ].join('\n')).join('\n'));
    for (const zh of [true,false]) {
      const query=zh ? '-EBUSY probe' : 'probe -EBUSY';
      const args=[query,[0,1].map(page=>index.search({query,page,kind:'all'})),zh];
      const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
        {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},zh);
      const script='<script nonce="'+html.match(/script nonce="([^"]+)"/)[1]+'">';
      const host=script+'const messages=[];const acquireVsCodeApi=()=>({postMessage:m=>messages.push(m)});</script>';
      const run=script+'('+exercise.toString()+')(...'+JSON.stringify(args).replaceAll('<','\\u003c')+');</script>';
      const source=path.join(dir,'index.html');
      await fs.writeFile(source,html.replace('<script nonce=',host+'<script nonce=').replace('</body>',run+'</body>'));
      for (const width of [359,1200]) {
        const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
          '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',780','--dump-dom',pathToFileURL(source).href],
        {windowsHide:true,timeout:15000,env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}});
        assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',(zh?'zh':'en')+' '+width);
      }
    }
  });
