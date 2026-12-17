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

function exercise(pages,within) {
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  const get=selector=>document.querySelector(selector);
  const rows=()=>[...document.querySelectorAll('.hit summary')];
  const show=(result,page,query='')=>{
    const request={kind:'guide',page,query,within};
    send({...request,type:'query'});
    send({...request,...result,type:'results',session:1,sequence:1,loading:false});
  };

  try {
    send({type:'index',session:1});
    show(pages.first,0);
    const [root,parent,leaf,other]=rows();
    check(leaf.dataset.level==='2' && !get('.chapter-row .section-path'),'avoid repeated ancestry');
    check(leaf.title==='Manual › Queues › '+leaf.querySelector('strong').textContent,'keep full hover context');
    check(parseFloat(getComputedStyle(leaf.querySelector('strong')).paddingInlineStart)>
      parseFloat(getComputedStyle(parent.querySelector('strong')).paddingInlineStart),'indent by parent chain');
    const title=leaf.querySelector('strong');
    check(title.scrollWidth<=title.clientWidth && title.offsetHeight>parent.offsetHeight,'long identifiers wrap');
    check(title.getBoundingClientRect().right<=leaf.querySelector('.where').getBoundingClientRect().left,
      'line number stays beside the title');
    leaf.click();
    check(get('.chapter-row[aria-current=location]')===leaf,'mark selected chapter');
    check(root.classList.contains('on-path') && parent.classList.contains('on-path'),'trace selected ancestry');
    check(document.querySelectorAll('.chapter-parents button').length===2,'keep parent jumps');
    leaf.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    check(document.activeElement===other && other.hasAttribute('aria-current') &&
      !leaf.hasAttribute('aria-current') && !parent.classList.contains('on-path'),'keyboard changes branch');
    if (innerWidth<820) {
      other.click();
      check(!get('.chapter-row[aria-current],.chapter-row.on-path'),'clear path on collapse');
    }

    show(pages.second,1);
    const [first,next]=rows();
    check(first.querySelector('.section-path').title==='Manual › Logs' &&
      !next.querySelector('.section-path'),'one context line when the parent is on a previous page');
    check(first.querySelector('strong').offsetLeft===next.querySelector('strong').offsetLeft,'aligned across page break');
    check(document.documentElement.scrollWidth<=innerWidth,'no horizontal scrolling');
    show(pages.search,0,'needle');
    check(rows().length===2 && rows().every(row=>row.querySelector('.section-path') && row.querySelector('.excerpt')),
      'search keeps each hit and its own parent path');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('file outlines track selected ancestors, page boundaries and wrapped headings in both layouts',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zv-outline-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    const file='guides/outline.md';
    const index=new ManualIndex();
    index.add('guide',file,[
      '# Manual','## Queues','### CONFIG_'+'LONG_QUEUE_'.repeat(10),'needle under queues','## Logs',
      ...Array.from({length:18},(_,i)=>'### Log '+i), 'needle under logs'
    ].join('\n\n'));
    const query={kind:'guide',within:file,query:''};
    const pages={first:index.search(query),second:index.search({...query,page:1}),
      search:index.search({...query,query:'needle'})};
    const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
      {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},false);
    const script='<script nonce="'+html.match(/script nonce="([^"]+)"/)[1]+'">';
    const host=script+'const acquireVsCodeApi=()=>({postMessage(){}});</script>';
    const args=JSON.stringify([pages,file]).replaceAll('<','\\u003c');
    const run=script+'('+exercise.toString()+')(...'+args+');</script>';
    const source=path.join(dir,'index.html');
    await fs.writeFile(source,html.replace('<script nonce=',host+'<script nonce=').replace('</body>',run+'</body>'));
    for (const width of [360,960]) {
      const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
        '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',800','--dump-dom',pathToFileURL(source).href],
      {windowsHide:true,timeout:15000,env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}});
      assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',String(width));
    }
  });
