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

const tracingHeader=[
  '/** @defgroup tracing_io I/O tracing @{ */',
  '/** Start tracing.',
  ' * @code extern struct gate <name>; // @param fake @endcode',
  ' * @param name Trace name.',
  ' */ int trace_begin(const char *name);',
  '/** End tracing. */ int trace_end(void);',
  '/** @} */'
].join('\n');
const tracingArticle='Tracing\n=======\n\n.. doxygengroup:: tracing_io';

test('RST API groups require a unique balanced header and retain literal source and hit positions',async t=>{
  const index=new ManualIndex();
  index.add('doc','trace.rst',tracingArticle);
  index.add('api','trace.h',tracingHeader);
  const read=()=>index.search({query:'tracing_io',kind:'doc',within:'trace.rst'}).items[0];
  const link=item=>item.markdown.tokens.find(token=>token.apiGroup)?.apiGroup;
  const first=read();
  assert.deepEqual(link(first),{id:'tracing_io',file:'trace.h',total:2});
  assert.equal(index.search({query:'gate',kind:'api'}).items[0].snippet,'extern struct gate <name>; // @param fake');
  assert.doesNotMatch(first.snippet,/doxygengroup/);
  const code=first.markdown.tokens.find(token=>token.tag==='code');
  assert.equal(code.offset,first.point.offset);
  assert.equal(first.preview.slice(code.offset,code.offset+code.text.length),code.text);
  for (const body of [tracingArticle+'\n   :project: another',tracingArticle+'\n\n   :members:',
    'Example::\n\n   .. doxygengroup:: tracing_io']) {
    const other=new ManualIndex();
    other.add('api','trace.h',tracingHeader);
    other.add('doc','literal.rst',body);
    const item=other.search({kind:'doc',query:'tracing_io'}).items[0];
    assert.equal(link(item),undefined);
    assert.match(item.preview,/doxygengroup/);
  }
  index.add('api','second.h',tracingHeader);
  assert.equal(link(read()),undefined);
  assert.ok(read().markdown.tokens.some(token=>token.text==='tracing_io'));
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const dir=await fs.mkdtemp(path.join(cache,'manual-groups-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  for (const file of ['second.h','trace.h']) {
    await fs.writeFile(path.join(dir,file),tracingHeader.replace('tracing_io','changed'));
    assert.ok(await index.updateFile(dir,file));
    assert.equal(link(read())?.file,file==='second.h'?'trace.h':undefined);
  }
});

test('nearby reading destinations are bounded, file-relative and never repeat a directory',()=>{
  const index=new ManualIndex();
  const file='doc/kernel/wait.md';
  const body=Array.from({length:12},(_,i)=>'## Topic '+i+'\n\nExample '+i+'.').join('\n\n');
  index.add('guide','guide.md','# Guide\n\nRead this.\n\n## Finish\n\nDone.');
  index.add('doc',file,'# Conditions\n\nRead this.\n\n'+body);
  index.add('doc','doc/kernel/another.md','# Directory\n\n## Another\n\nText.');
  const links=query=>index.search({query}).items[0].reading;
  const list=links('Conditions');
  assert.deepEqual(list.map(ch=>ch.index),[1,2,3,4,5,6,7,8]);
  assert.ok(list.every(ch=>ch.file===file && !ch.preview));
  assert.equal(links('Guide')[0].title,'Finish');
  assert.equal(links('Directory'),undefined);
  assert.equal(index.search({query:'Conditions',within:file,kind:'doc'}).items[0].reading,undefined);
  assert.deepEqual(links('Example 11').map(ch=>ch.title),['Topic 10']);
});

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
      check(get('.manual-suggestions strong').textContent.includes(zh?'这个接口':'this API'),'localized prompt');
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
    const visit={kind:'all',query:'Locks',page:0};
    start(visit,pages.intro);
    if (!get('.preview')) get('.hit summary').click();
    const more=get('.related-sections');
    check(more?.ariaLabel===(zh?'本篇还有':'More in this article'),'local chapter heading');
    const path=get('.source .address');
    check(path.title===path.textContent && path.title.includes(pages.file),'full source location');
    check(path.offsetHeight<24 && path.querySelector('.file-leaf').offsetWidth>20,'compact file and location');
    const filename=get('.source .file-leaf');
    check(filename.offsetWidth>=filename.scrollWidth,'do not truncate the filename along with the directory');
    if (innerWidth>900) {
      const leaf=get('.hit[open] .where .file-leaf');
      check(leaf.offsetWidth>=leaf.scrollWidth && leaf.offsetWidth>0,'filename in the results column stays intact');
    }
    const chapter=more.querySelector('button');
    check(chapter.textContent.includes('Examples') && chapter.offsetWidth>120,'chapter is a full row');
    chapter.click();
    const next=messages.at(-1);
    check(next.within===pages.file && next.query==='' && next.kind==='doc','read within the same file');
    reply(next,pages.article);
    check(get('.preview')?.textContent.includes('Go here.') && !get('.related-sections'),'destination and outline');
    get('.bar button').click();
    check(messages.at(-1).query===visit.query,'restore original search');
    reply(messages.at(-1),pages.intro);
    check(document.activeElement===get('.related-sections button'),'back focuses the original link');
    start({query:'tracing_io',kind:'doc',page:0},pages.tracing);
    if (!get('.preview')) get('.hit summary').click();
    const group=get('.manual-markdown .md-link');
    check(group?.textContent==='tracing_io' && group.parentElement.textContent.includes(zh?'接口组':'API group'),
      'localized API group link');
    group.click();
    const request=messages.at(-1);
    check(request.kind==='api' && request.group==='tracing_io' && request.within==='trace.h','exact header group');
    reply(request,pages.members);
    check(get('.preview')?.textContent.includes('trace_begin') && get('.results').textContent.includes('trace_end'),
      'read group in declaration order');
    check(get('.api-body .api-example')?.textContent==='extern struct gate <name>; // @param fake' &&
      get('.api-fields dt')?.textContent==='name','separate an example from real fields');
    get('.bar button').click();
    reply(messages.at(-1),pages.tracing);
    check(document.activeElement===get('.manual-markdown .md-link'),'back to group link');
    check(!messages.some(m=>m.type==='open'),'reading never jumps to the editor');
    check(document.documentElement.scrollWidth<=innerWidth,'no page overflow');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('suggestions and same-article links preserve scope and the original visit in both languages',{
  skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'
},async t=>{
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const dir=await fs.mkdtemp(path.join(cache,'manual-lookup-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  const index=new ManualIndex();
  index.add('api','include/zephyr/kernel.h','/** Lock the mutex. */ int k_mutex_lock(void);');
  index.add('api','trace.h',tracingHeader);
  index.add('doc','trace.rst',tracingArticle);
  const file='doc/kernel/services/synchronization/compatibility/locks.md';
  index.add('doc',file,'# Locks\n\nShared access.\n\n## Examples\n\nGo here.\n\n## Other\n\nEnd.');
  const pages={miss:index.search({query:'k_mutex_lok',kind:'all'}),found:index.search({query:'k_mutex_lock',kind:'all'})};
  pages.intro=index.search({query:'Locks'});
  pages.file=file;
  pages.tracing=index.search({query:'tracing_io',kind:'doc'});
  pages.members=index.search({kind:'api',within:'trace.h',group:'tracing_io'});
  pages.article=index.search({within:file,kind:'doc'});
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
