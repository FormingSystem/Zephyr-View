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

function read(request,page,search,second) {
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  const get=selector=>document.querySelector(selector);
  const show=(result,query='')=>{
    send({...request,query,type:'query'});
    send({...request,query,...result,type:'results',session:1,sequence:1,loading:false});
    if (!get('.preview')) get('.hit summary').click();
    dispatchEvent(new Event('resize'));
  };
  const ring=()=>get('manual-passage [role=progressbar]');
  const percent=()=>Number(ring().getAttribute('aria-valuenow'));
  try {
    send({type:'index',session:1});
    show(page);
    const wide=innerWidth>=820;
    const area=wide ? get('.reader') : window;
    const back=get('manual-passage button');
    const chinese=document.documentElement.lang.startsWith('zh');
    check(back.offsetWidth && back.getAttribute('aria-label')===(chinese ? '回到本节开头' : 'Back to section start') &&
      ring().getAttribute('aria-label')===(chinese ? '本节阅读进度' : 'Section progress') &&
      percent()===0,'localized passage control');
    const body=get('.manual-markdown');
    const scroll=block=>{
      body.scrollIntoView({block});
      area.dispatchEvent(new Event('scroll'));
    };
    scroll('center');
    check(percent()>30 && percent()<70,'measure this section, excluding results');
    const edge=wide ? area.getBoundingClientRect().top : get('header').getBoundingClientRect().bottom;
    const tools=get('.preview-tools');
    check(Math.abs(tools.getBoundingClientRect().top-edge)<2 && tools.scrollWidth<=tools.clientWidth,
      'keep the controls directly below the header');
    const heading=tools.querySelector('.preview-title');
    check(tools.offsetHeight<90 && heading.title===heading.textContent,
      'keep a long heading compact and provide the full title');
    scroll('end');
    check(percent()===100,'end of text');
    back.click();
    area.dispatchEvent(new Event('scroll'));
    check(percent()===0 && document.activeElement===tools && body.getBoundingClientRect().top>=edge,
      'return focus and text to the same section');
    const old=get('manual-passage');
    const prior=ring();
    document.querySelectorAll('.hit summary')[1].click();
    dispatchEvent(new Event('resize'));
    check(get('manual-passage').hidden && !old.isConnected,'short sections have no reading controls');
    show(search,'match');
    send({type:'occurrence',session:1,sequence:1,item:second});
    dispatchEvent(new Event('resize'));
    const hit=get('.preview .current-hit').getBoundingClientRect();
    check(hit.top>=get('.preview-tools').getBoundingClientRect().bottom-1 && hit.bottom<=innerHeight+1 &&
      percent()>50,'search locates the second hit without resetting progress');
    area.dispatchEvent(new Event('scroll'));
    check(prior.getAttribute('aria-valuenow')==='0','retired progress stops updating');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('section progress follows long Markdown and RST previews in split and inline readers',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const cache=path.resolve(__dirname,'../.cache');
    const base=os.tmpdir().startsWith(cache+path.sep) ? os.tmpdir() : cache;
    await fs.mkdir(base,{recursive:true});
    const dir=await fs.mkdtemp(path.join(base,'manual-passage-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    for (const [kind,file,title,note] of [
      ['guide','guides/build.md','# CONFIG_'+'BUILD_OPTION_'.repeat(14),'# Note'],
      ['doc','doc/build.rst','Build\n=====','Note\n====']
    ]) {
      const index=new ManualIndex();
      index.add(kind,file,[title,...Array.from({length:50},(_,i)=>
        i===0 || i===43 ? 'match build steps.' : 'Build paragraph '+i+'.'),note,'Short.'].join('\n\n'));
      const request={kind,within:file,query:'',page:0};
      const search=index.search({...request,query:'match'});
      const args=[request,index.search(request),search,index.occurrence(search.items[0],1)];
      const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
        {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},kind==='guide');
      const script='<script nonce="'+html.match(/script nonce="([^"]+)"/)[1]+'">';
      const host=script+'const acquireVsCodeApi=()=>({postMessage(){}});</script>';
      const exercise=script+'('+read.toString()+')(...'+JSON.stringify(args).replaceAll('<','\\u003c')+');</script>';
      const source=path.join(dir,'index.html');
      await fs.writeFile(source,html.replace('<script nonce=',host+'<script nonce=').replace('</body>',exercise+'</body>'));
      for (const width of [360,1024]) {
        const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
          '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',800','--dump-dom',pathToFileURL(source).href],
        {windowsHide:true,timeout:15000,env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}});
        assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',file+' · '+width);
      }
    }
  });
