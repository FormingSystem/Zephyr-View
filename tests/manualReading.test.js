'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const {ManualIndex}=require('../extension/manualIndex');
const {markup}=require('../extension/manualSearch');

function read(page,file) {
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  try {
    const query={kind:'guide',query:'',page:0,within:file};
    send({type:'index',session:1});
    send({...query,type:'query'});
    send({...query,...page,type:'results',session:1,sequence:1,loading:false});
    if (!document.querySelector('.preview')) document.querySelector('.hit summary').click();
    const body=document.querySelector('.manual-markdown');
    const list=body.querySelector('ol');
    const reference=list.querySelector('code .api-reference');
    const code=reference.parentElement.getBoundingClientRect();
    const link=reference.getBoundingClientRect();
    check(link.left>=code.left && link.right<=code.right && link.top>=code.top && link.bottom<=code.bottom,
      'The wrapped link must stay inside its code background');
    check(body.scrollWidth<=body.clientWidth && link.right<=body.getBoundingClientRect().right,'No clipping');
    const item=list.firstElementChild;
    const marker=getComputedStyle(item,'::marker');
    const context=document.createElement('canvas').getContext('2d');
    context.font=marker.fontWeight+' '+marker.fontSize+' '+marker.fontFamily;
    const gutter=item.getBoundingClientRect().left-list.getBoundingClientRect().left;
    check(list.start===12345 && gutter>=context.measureText(list.start+'. ').width,'Continued step numbers fit');
    const prose=body.querySelector('p');
    const table=body.querySelector('table');
    const divider=document.querySelector('.outline-splitter');
    const toggle=document.querySelector('.outline-toggle');
    check(table.offsetWidth===body.clientWidth,'Tables retain the full reading column');
    if (innerWidth<820) {
      check(!divider.offsetWidth && !toggle.offsetWidth,'Single pane needs no split controls');
      check(prose.offsetWidth===table.offsetWidth,'Narrow panes use all available width');
      check(link.height>parseFloat(getComputedStyle(reference).lineHeight),'The long identifier wraps');
    } else {
      check(prose.offsetWidth<table.offsetWidth && list.offsetWidth===prose.offsetWidth,'Bound prose and step width');
      const rail=document.querySelector('.matches');
      const reader=document.querySelector('.reader');
      const initial=rail.offsetWidth;
      const key=key=>divider.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      check(divider.offsetWidth && toggle.offsetWidth && divider.tabIndex===0,'Split controls available');
      key('ArrowLeft');
      check(rail.offsetWidth<initial,'Widen the reading pane');
      key('End');
      check(rail.offsetWidth>initial && reader.offsetWidth>=rail.offsetWidth-8,'Bounded pane width');
      divider.dispatchEvent(new MouseEvent('dblclick'));
      check(rail.offsetWidth===initial,'Restore default width');
      const anchor=body.querySelectorAll('p')[16];
      reader.scrollTop=anchor.offsetTop-reader.offsetTop-70;
      const top=anchor.getBoundingClientRect().top;
      toggle.click();
      check(!rail.offsetWidth && !divider.offsetWidth && toggle.getAttribute('aria-expanded')==='false','Hide outline');
      check(body.isConnected && Math.abs(anchor.getBoundingClientRect().top-top)<30,'Keep the visible passage');
      document.querySelector('.result-walk button:nth-child(3)').click();
      check(!rail.offsetWidth && reader.textContent.includes('第二节'),'Next section in reading mode');
      toggle.click();
      check(rail.offsetWidth===initial && rail.querySelector('[open] .chapter-row').textContent.includes('第二节'),
        'Reveal the chapter that is now selected');
    }
    const allocator={...page.items[0],kind:'doc',edition:'guide',referenceOnly:true,title:'内存管理',
      references:['k_heap_alloc','k_mem_slab_alloc'],
      markdown:{tokens:[{tag:'table',nesting:1},{tag:'tbody',nesting:1},
        ...['k_heap_alloc','k_mem_slab_alloc'].flatMap(name=>[
          {tag:'tr',nesting:1},{tag:'td',nesting:1},{text:name+'()',offset:0},
          {tag:'td',nesting:-1},{tag:'tr',nesting:-1}]),
        {tag:'tbody',nesting:-1},{tag:'table',nesting:-1}]}};
    const request={kind:'doc',query:'',page:0,within:file};
    send({...request,type:'query'});
    send({...page,...request,items:[allocator],type:'results',session:1,sequence:2,loading:false});
    if (!document.querySelector('.preview')) document.querySelector('.hit summary').click();
    check(document.querySelectorAll('.allocation-track').length===2,'compare the two memory strategies');
    check(document.querySelector('.edition-note')?.textContent.includes('参考译文'),'distinguish unmatched source text');
    const row=document.querySelectorAll('.allocator-choice')[1];
    check(getComputedStyle(row.closest('table')).tableLayout==='auto','size allocator columns to fit header paths');
    row.querySelector('td').click();
    check(document.querySelector('.bar input').value==='k_mem_slab_alloc','row links to the corresponding API');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('manual reading adapts prose, continued steps and inline settings without shrinking tables',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const cache=path.resolve(__dirname,'../.cache');
    await fs.mkdir(cache,{recursive:true});
    const dir=await fs.mkdtemp(path.join(cache,'manual-reading-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    const index=new ManualIndex();
    const file='guides/steps.md';
    index.add('guide',file,['# 构建设置','','核对应用和目标。','',
      '12345. 查看 `CONFIG_'+ 'BUILD_OPTION_'.repeat(7)+'ENABLED` 的值。','12346. 重新构建。','',
      '| 设置 | 值 |','| --- | --- |','| 日志 | 开启 |','',
      ...Array.from({length:36},(_,i)=>'步骤 '+i+'。'+'检查当前配置和目标。'.repeat(6)+'\n'),
      '## 第二节','','继续核对。'].join('\n'));
    const page=index.search({kind:'guide',within:file,query:''});
    const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
      {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},true);
    const script='<script nonce="'+html.match(/script nonce="([^"]+)"/)[1]+'">';
    const host=script+'const acquireVsCodeApi=()=>({postMessage(){}});</script>';
    const exercise=script+'('+read.toString()+')('+JSON.stringify(page).replaceAll('<','\\u003c')+','+JSON.stringify(file)+');</script>';
    const source=path.join(dir,'index.html');
    await fs.writeFile(source,html.replace('<script nonce=',host+'<script nonce=').replace('</body>',exercise+'</body>'));
    for (const width of [360,1560]) {
      const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
        '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',800','--dump-dom',pathToFileURL(source).href],
      {windowsHide:true,timeout:15000,env:{...process.env,TEMP:dir,TMP:dir,TMPDIR:dir}});
      assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',String(width));
    }
  });
