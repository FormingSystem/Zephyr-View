'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {ManualIndex} = require('../extension/manualIndex');
const {createManual, markup} = require('../extension/manualSearch');

const catalog = {kind:'catalog', page:0, query:''};

test('topic groups count documents once and use file-relative chapters after incremental edits', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'zv-catalog-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index = new ManualIndex();
  const file = 'doc/zh/kernel/locks.md';
  index.add('guide','GETTING_STARTED.md','# 开始\n\n## 选择目标');
  index.add('doc',file,'# 并发\n\n## 工作队列\n\n## 互斥锁\n\n## 其他互斥锁');
  index.add('doc','doc/kernel/index.rst','Kernel\n======');
  index.add('doc','doc/build/dts.md','# 设备树');
  index.add('doc','doc/架构专栏.md','# 架构');
  index.add('api','include/zephyr/kernel.h','/** Take a lock. */ int k_mutex_lock(void);');
  const home = index.search(catalog);
  assert.deepEqual(home.catalog.groups,[
    {id:'guide',count:1},{id:'doc.kernel',count:2},{id:'doc.build',count:1},
    {id:'doc.other',count:1},{id:'api.kernel',count:1}
  ]);
  assert.equal(home.catalog.entries[0].count,2);
  assert.deepEqual(home.items,[]);
  const kernel = {...catalog,topic:'doc.kernel'};
  const byName = {...kernel,query:'互斥锁'};
  assert.equal(index.search(kernel).catalog.entries[0].title,'Kernel');
  const matches=index.search(byName);
  assert.deepEqual(matches.catalog.entries,[{file,kind:'doc',title:'并发',count:4,index:2,hit:'互斥锁'}]);
  assert.equal(index.search({...byName,topic:'api.kernel'}).catalog.entries[0].title,'kernel.h');
  assert.equal(index.search({...byName,topic:'doc.build'}).counts.catalog,0);
  assert.equal(index.search({...byName,topic:'constructor'}).counts.catalog,0);
  assert.equal(index.search({query:'互斥锁'}).counts.all,3);
  assert.deepEqual(index.catalogOutline(file,'并发 互斥锁').rows.map(row=>row.index),[2,3]);
  assert.deepEqual(index.catalogOutline(file,'互斥锁').rows.map(row=>row.index),[2,3]);
  await fs.mkdir(path.dirname(path.join(root,file)),{recursive:true});
  await fs.writeFile(path.join(root,file),'# 内核\n\n## 互斥锁');
  assert.equal(await index.updateFile(root,file),true);
  assert.deepEqual(index.catalogOutline(file,'互斥锁').rows,
    [{index:1,title:'互斥锁',line:3,level:1,path:'内核'}]);
  assert.deepEqual(index.search(byName).catalog.entries,[{file,kind:'doc',title:'内核',count:2,index:1,hit:'互斥锁'}]);
});

test('catalog outlines page large headers without computing previews or sending source text',()=>{
  const index=new ManualIndex();
  const header='include/zephyr/test.h';
  index.add('api',header,Array.from({length:401},(_,i)=>'/** Private notes. */ int sample_'+i+'(void);').join('\n'));
  index.preview=()=>assert.fail('outline should not render content');
  const page=index.catalogOutline(header,'sample',396);
  assert.equal(page.start,392);
  assert.equal(page.total,401);
  assert.equal(page.rows.length,8);
  assert.equal(page.rows[4].index,396);
  assert.doesNotMatch(JSON.stringify(page),/Private|void/);
  assert.equal(index.catalogOutline(header,'#401').rows[0].title,'sample_400');
  assert.equal(index.catalogOutline(header,'Private').total,0);
  assert.equal(index.catalogOutline(header,'',400).rows.length,1);
  assert.equal(index.catalogOutline(header,'',-1),undefined);
  assert.equal(index.catalogOutline('missing'),undefined);
});

test('the guide homepage pairs subtopic counts without sending child files or ranking again',()=>{
  const index=new ManualIndex();
  index.add('guide','GETTING_STARTED.md','# Start');
  index.add('doc','doc/hardware/peripherals/gpio.rst','Pins\n====\n\nBasics\n------');
  index.add('doc','doc/drivers/gpio.md','# Other pins');
  index.add('api','include/zephyr/drivers/gpio.h','/** Set. */ int gpio_set(void);\n/** Read. */ int gpio_get(void);');
  index.add('api','include/zephyr/drivers/uart.h','/** Write. */ int uart_write(void);');
  const {directory}=index.search(catalog).catalog;
  assert.deepEqual(directory.drivers,{gpio:{doc:2,api:1},serial:{api:1}});
  assert.equal(index.search(catalog).catalog.directory,directory);
  assert.equal(index.search({...catalog,topic:'doc.drivers'}).catalog.directory,undefined);
  assert.equal(index.search({...catalog,topic:'guide',query:'Start'}).catalog.directory,undefined);
  index.add('doc','doc/drivers/uart.md','# Console');
  assert.deepEqual(index.search(catalog).catalog.directory.drivers.serial,{doc:1,api:1});
});

test('nested Zephyr services and hardware manuals appear under their own topics',()=>{
  const index=new ManualIndex();
  for (const [file,topic] of [
    ['services/connectivity/bluetooth/index','wireless'],
    ['services/connectivity/networking/index','network'],
    ['services/storage/file_system/index','storage'],
    ['hardware/peripherals/uart','drivers'],
    ['kernel/drivers/index','drivers'],
    ['zh-CN/build/dts','build'],
    ['develop/debug/index','debug'],
    ['services/shell/index','services']
  ]) {
    index.add('doc','doc/'+file+'.rst','Overview\n========');
    const {entries}=index.search({...catalog,topic:'doc.'+topic}).catalog;
    assert.ok(entries.some(book=>book.file==='doc/'+file+'.rst'),file);
  }
});

test('topic browsing sends at most 20 titles, keeps the headings in the worker and reuses the catalog',()=>{
  const index = new ManualIndex();
  for (let i=0;i<47;i++) index.add('doc','doc/connectivity/bluetooth/b'+i+'.md','# Radio '+i+'\n\n## Section\n\nPrivate payload');
  const first = index.search(catalog);
  const last = index.search({...catalog,page:20});
  assert.equal(first.catalog.groups[0].id,'doc.wireless');
  assert.equal(first.catalog.groups,last.catalog.groups);
  assert.equal(first.catalog.entries.length,20);
  assert.equal(last.catalog.entries.length,7);
  assert.equal(last.start,40);
  assert.doesNotMatch(JSON.stringify(first),/Private payload/);
  index.add('doc','doc/drivers/spi.md','# SPI');
  assert.equal(index.search(catalog).catalog.groups.length,2);
});

test('the host opens the localized catalog without a checkout and keeps scoped search separate from symbol lookup',async t=>{
  const event=()=>({dispose(){}});
  let send,close,notify;
  const panel={
    webview:{asWebviewUri:String,cspSource:'file:',onDidReceiveMessage:fn=>{send=fn;return event();},
      postMessage:data=>{if ((data.type==='results' && !data.loading) || ['catalogOutline','error'].includes(data.type)) notify(data);}},
    onDidDispose:fn=>{close=fn;},dispose:()=>close(),reveal(){}
  };
  const api={
    env:{language:'zh-cn'},workspace:{isTrusted:false,onDidChangeWorkspaceFolders:event,onDidSaveTextDocument:event},
    ViewColumn:{Active:1,Beside:2},Uri:{joinPath:(base,...args)=>path.join(base.fsPath || base,...args)},
    window:{createWebviewPanel:()=>panel}
  };
  const manual=createManual(api,{extensionUri:{fsPath:path.resolve(__dirname,'../extension')}},
    {folder:()=>undefined,onDidChangeTreeData:event});
  t.after(()=>manual.dispose());
  const read=async (action,expected='results')=>{
    const result=new Promise(resolve=>{notify=resolve;});
    await action();
    const data=await result;
    assert.equal(data.type,expected,data.message);
    return data;
  };
  manual.open();
  const home=await read(()=>send({type:'ready'}));
  assert.equal(home.kind,'catalog');
  assert.equal(home.catalog.active,'guide');
  assert.match(home.catalog.entries[0].title,/入门/);
  assert.ok(home.catalog.entries.every(row=>!row.file.endsWith('.en.md')));
  const outline=await read(()=>send({type:'catalogOutline',slot:0,ticket:7,filter:'#2',at:0,
    file:'arbitrary.md',sequence:home.sequence,session:home.session}),'catalogOutline');
  assert.equal(outline.file,home.catalog.entries[0].file);
  assert.equal(outline.ticket,7);
  assert.deepEqual(outline.rows.map(row=>row.index),[1]);
  const filtered=await read(()=>send({...catalog,type:'search',topic:'guide',query:'线程'}));
  assert.equal(filtered.topic,'guide');
  assert.ok(filtered.catalog.entries.some(row=>row.file==='guides/threads.md'));
  const symbol=await read(()=>manual.open({apiName:'k_mutex_lock'}));
  assert.equal(symbol.kind,'all');
  assert.equal(symbol.topic,undefined);
  assert.equal(symbol.query,'k_mutex_lock');
});

function exercise(pages, zh) {
  const check=(condition,label)=>{if (!condition) throw Error(label);};
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  const get=selector=>document.querySelector(selector);
  const reply=(key,query=messages.at(-1))=>{
    send({...query,...pages[key],type:'results',session:3,sequence:messages.length,loading:false});
  };
  const directoryPage=(request,page)=>send({...request,...page});
  const key=value=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));
  function browseSections() {
    get('.book-toggle').click();
    directoryPage(messages.at(-1),pages.sections);
    check(!get('.book-sections .section-path'),'visible headings already show the hierarchy');
    const local=get('.contents-tools input');
    local.value=zh?'选项':'Options';
    local.dispatchEvent(new Event('input'));
    directoryPage(messages.at(-1),pages.options);
    const paths=()=>Array.from(document.querySelectorAll('.book-sections .section-path'),item=>item.textContent);
    check(paths().length===1 && paths()[0].endsWith(' › I2C'),'one parent label per group of filtered siblings');
    check(get('.book-sections .section-path').offsetWidth && document.documentElement.scrollWidth<=innerWidth,'visible path fits the panel');
    get('[data-chapter="9"]').focus();
    key('ArrowDown');
    check(messages.at(-1).at===8,'down from the last row requests the next page');
    directoryPage(messages.at(-1),pages.moreOptions);
    check(document.activeElement===get('[data-chapter="10"]'),'focus the first match on the new page');
    check(paths().length===2 && paths()[0].endsWith(' › I2C') && paths()[1].endsWith(' › SPI'),'context on each page and group change');
    key('ArrowUp');
    check(messages.at(-1).at===7,'up at a page boundary requests the previous match');
    directoryPage(messages.at(-1),pages.options);
    check(document.activeElement===get('[data-chapter="9"]'),'focus the last match on the previous page');
    key('Escape');
    directoryPage(messages.at(-1),pages.sections);
    key('ArrowDown');
    key('PageDown');
    directoryPage(messages.at(-1),pages.moreSections);
    check(document.activeElement===get('[data-chapter="8"]') && paths()[0].endsWith(' › I2C'),'restore context when a page starts inside a section');
    key('PageUp');
    directoryPage(messages.at(-1),pages.sections);
    check(document.activeElement===get('[data-chapter="7"]'),'PageUp focuses the last visible row');
    key('PageDown');
    local.focus();
    directoryPage(messages.at(-1),pages.moreSections);
    check(document.activeElement===local,'a delayed reply respects a later change of focus');
    key('Escape');
  }
  try {
    const home={type:'query',kind:'catalog',query:'',page:0};
    send(home);
    send({type:'index',session:3});
    reply('home',home);
    check(get('.catalog-toggle').textContent===(zh?'分类浏览':'Browse by topic'),'browse tab');
    check(get('.guide-card').textContent.includes(zh?'快速入门':'Get started'),'task guide');
    check(!get('main').textContent.includes(zh?'Browse by topic':'分类浏览'),'no other locale');
    const overview=get('.catalog-directory > button');
    check(!!overview.offsetWidth===(innerWidth<900),'compact directory toggle');
    if (innerWidth<900) {
      check(!get('.catalog-directory table').offsetWidth,'directory starts collapsed');
      overview.click();
      check(overview.getAttribute('aria-expanded')==='true','expanded directory');
    }
    const docs=get('[data-jump="doc.kernel"]');
    const api=get('[data-jump="api.kernel"]');
    check(docs.offsetWidth && docs.textContent==='2' && api.textContent==='1','paired file totals');
    check(docs.closest('tr')===api.closest('tr'),'one row per topic');
    const directoryTable=get('.catalog-directory table');
    check([...directoryTable.querySelectorAll('button')].filter(b=>b.tabIndex===0).length===1,'a single tab stop in topic directory');
    docs.focus();
    docs.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
    check(document.activeElement===api && api.tabIndex===0 && docs.tabIndex===-1,'move between document and header actions');
    check(document.documentElement.scrollWidth<=innerWidth,'directory fits');
    api.click();
    check(messages.at(-1).topic==='api.kernel','open headers from directory');
    reply('api');
    check(messages.at(-1).within==='include/zephyr/kernel.h' && !get('.catalog-book'),'skip the header list');
    reply('apiBook');
    check(get('.hit[open]') && get('[data-jump="api.kernel"][aria-current=page]'),'open first API with its topic selected');
    if (innerWidth>=1200) {
      const left=get('.catalog-directory').getBoundingClientRect();
      const center=get('.reader').getBoundingClientRect();
      const right=get('.matches').getBoundingClientRect();
      check(left.right<=center.left && center.right<=right.left && center.width>=540,'topics, reading area and chapters are separate panes');
    }
    get('.bar button').click();
    reply('home');
    check(document.activeElement===get('[data-jump="api.kernel"]'),'restore directory position');
    const category=get('[data-subject="drivers"]');
    const before=messages.length;
    check(category.getAttribute('aria-expanded')==='false' && !get('[data-jump="api.drivers.gpio"]'),'defer subtopic rows');
    category.click();
    const gpio=get('[data-jump="api.drivers.gpio"]');
    check(gpio.offsetWidth && gpio.textContent==='1' && gpio.title.includes(zh?'GPIO 与引脚':'GPIO and pins'),
      'direct jump to filtered API list');
    check(gpio.closest('tr')===get('[data-jump="doc.drivers.gpio"]').closest('tr'),'paired subtopic counts');
    check(get('[data-jump="api.drivers.dma"]') && !get('[data-jump="doc.drivers.dma"]'),'no link to an absent source');
    check(messages.length===before && document.documentElement.scrollWidth<=innerWidth,'local expansion without overflow');
    const pins=get('[data-read="doc.drivers.gpio"]');
    check(pins.offsetWidth && pins.textContent===(zh?'GPIO 与引脚':'GPIO and pins'),'topic name is an independent button');
    pins.click();
    check(messages.at(-1).topic==='doc.drivers' && messages.at(-1).subtopic==='gpio','prefer docs from topic name');
    const late=messages.at(-1);
    gpio.click();
    check(messages.at(-1).topic==='api.drivers' && messages.at(-1).subtopic==='gpio','jump with source and filter');
    reply('gpioDocs',late);
    check(!messages.at(-1).within,'ignore an obsolete directory click');
    reply('gpioApis');
    check(messages.at(-1).within==='include/zephyr/drivers/gpio.h','header count goes straight to the header');
    reply('gpioBook');
    check(get('.topic-books select').selectedOptions[0].text.startsWith(zh?'头文件 ':'Header '),
      'distinguish the header position from the selected API');
    check(get('.hit[open] summary').textContent.includes('gpio_configure'),'show API details directly');
    check(!!get('.catalog-directory table').offsetWidth===(innerWidth>=900),'collapse the reader topic tree on small screens');
    get('.bar button').click();
    reply('home');
    check(document.activeElement===get('[data-jump="api.drivers.gpio"]') && document.activeElement.offsetWidth,
      'Back restores the expanded topic and exact count');
    get('[data-read="doc.drivers.gpio"]').click();
    reply('gpioDocs');
    check(messages.at(-1).within==='doc/drivers/gpio.md','name routes directly to the first article');
    reply('pinsBook');
    if (innerWidth<900) get('.catalog-directory > button').click();
    const dma=get('[data-read="api.drivers.dma"]');
    dma.closest('tr').click();
    check(messages.at(-1).topic==='api.drivers' && messages.at(-1).subtopic==='dma','row area opens a header-only subtopic');
    reply('dmaApis');
    check(messages.at(-1).within==='include/zephyr/drivers/dma.h','header-only subtopic has no document detour');
    reply('dmaBook');
    get('.bar button').click();
    reply('pinsBook');
    check(get('[data-jump="doc.drivers.gpio"][aria-current=page]'),'back restores the previous reading topic');
    check(document.activeElement===get('[data-read="api.drivers.dma"]') && document.activeElement.offsetWidth,
      'back reveals and focuses the clicked label in the previous reader');
    get('.bar button').click();
    reply('home');
    check(document.activeElement===get('[data-read="doc.drivers.gpio"]'),'back restores focus on a topic name');
    get('[data-subject="drivers"]').click();
    check(!get('[data-jump="api.drivers.gpio"]')?.offsetWidth,'collapse subtopics');
    get('[data-read="doc.wireless"]').click();
    reply('wireless');
    check(messages.at(-1).within==='doc/connectivity/bluetooth/b0.md','top-level name opens first article');
    reply('radio');
    get('.preview .md-link').click();
    check(messages.at(-1).within==='doc/connectivity/bluetooth/b19.md','a chapter link opens in the reader');
    reply('radio19');
    check(get('.topic-books select')?.value==='19' && get('[data-jump="doc.wireless"][aria-current]'),
      'a sibling link keeps the directory and article selection');
    get('.bar button').click();
    reply('radio');
    const books=get('.topic-books select');
    check(books.selectedOptions[0].text.startsWith(zh?'文章 ':'Article ') && get('.outline > span').hidden,
      'distinguish article and section navigation without repeating the count');
    check(books.value==='0','back restores the prior article, not the destination');
    if (get('.manual-more').offsetWidth) {
      check(get('header').offsetHeight<=60,'reader header stays compact on small screens');
      get('.manual-more').click();
    }
    check(books.options.length===21 && books.offsetWidth && document.documentElement.scrollWidth<=innerWidth,'bounded file picker');
    books.value='20';
    books.dispatchEvent(new Event('change'));
    check(messages.at(-1).page===1 && messages.at(-1).topic==='doc.wireless','load the next page of articles');
    reply('wirelessNext');
    check(messages.at(-1).within==='doc/connectivity/bluetooth/b20.md','second page opens its first article');
    reply('radio20');
    get('.topic-books button').click();
    reply('wireless');
    check(messages.at(-1).within==='doc/connectivity/bluetooth/b19.md','previous crosses the page boundary');
    reply('radio19');
    get('.outline button:not(.topic-books button)').click();
    reply('home');
    check(document.activeElement===get('[data-read="doc.wireless"]'),'one back step for sibling articles');
    get('[data-source=api]').click();
    reply('api');
    get('.catalog-rail select').value='api.drivers';
    get('.catalog-rail select').dispatchEvent(new Event('change'));
    reply('drivers');
    const fold=get('.facet-toggle');
    check(!!fold.offsetWidth===(innerWidth>=820),'large topic has a compact layout');
    const names=Array.from(document.querySelectorAll('.catalog-facets option')).slice(1)
      .map(option=>option.textContent.split(' · ')[1].replace(/ \(\d+\)$/,''));
    const order=new Intl.Collator(zh?'zh-CN':'en',{sensitivity:'base',numeric:true});
    check(names.every((value,i)=>!i || order.compare(names[i-1],value)<=0),'localized subtopic ordering');
    if (fold.offsetWidth) {
      fold.click();
      check(get('.catalog-facets select').offsetWidth && fold.getAttribute('aria-expanded')==='false','compact selector');
      fold.click();
      check(get('.catalog-facets button').offsetWidth,'restore all options');
    } else check(get('.catalog-facets select').offsetWidth,'small panes keep the selector');
    get('[data-source=doc]').click();
    check(messages.at(-1).topic==='doc.drivers' && !messages.at(-1).subtopic,'prefer peer over remembered docs');
    reply('driverDocs');
    get('.catalog-facets select').value='gpio';
    get('.catalog-facets select').dispatchEvent(new Event('change'));
    reply('gpioDocs');
    get('[data-source=api]').click();
    check(messages.at(-1).topic==='api.drivers' && messages.at(-1).subtopic==='gpio','keep the matching subtopic');
    reply('gpioApis');
    get('[data-source=guide]').click();
    reply('home');
    get('[data-jump="doc.kernel"]').click();
    check(messages.at(-1).topic==='doc.kernel','open docs from directory');
    reply('kernel');
    check(messages.at(-1).within===pages.kernel.catalog.entries[0].file,'number opens the first document');
    reply('document');
    get('.bar button').click();
    reply('home');
    get('[data-source=doc]').click();
    reply('gpioDocs');
    get('.catalog-rail select').value='doc.kernel';
    get('.catalog-rail select').dispatchEvent(new Event('change'));
    reply('kernel');
    browseSections();
    const choice=get('[data-topic="doc.kernel"]');
    check(choice.textContent.includes(zh?'内核与线程':'Kernel and threads'),'localized topic');
    const narrow=innerWidth<820;
    check(!!choice.offsetWidth!==narrow,'responsive topic switcher');
    check(!get('[data-topic="api.kernel"]'),'hide other sources');
    const selector=get('.catalog-facets select');
    check(!!selector.offsetWidth===narrow,'responsive subtopics');
    if (narrow) {
      selector.value='sync';
      selector.dispatchEvent(new Event('change'));
    } else get('[data-topic=sync]').click();
    check(messages.at(-1).subtopic==='sync','selected subtopic');
    reply('sync');
    const active=get('[data-topic=sync]');
    check(active.textContent.includes(zh?'同步':'Synchronization'),'localized subtopic');
    check(get('.catalog-book').textContent.includes(zh?'线程演示':'Thread demo'),'title');
    check(get('.catalog-summary').textContent===(zh?'使用锁保护共享数据。':'Protect shared data with a lock.'),'document preview');
    check(document.documentElement.scrollWidth<=innerWidth,'topic layout');
    check(get('.catalog-book').getBoundingClientRect().top<innerHeight/2,'show books above fold');
    get('.catalog-book').click();
    check(messages.at(-1).within==='doc/kernel/locks.rst' && !messages.at(-1).subtopic,'open indexed file');
    reply('document');
    check(get('.hit[open]') && get('.outline button').textContent===(zh?'返回分类':'Back to topics'),'outline');
    check(get('[data-notice] strong').textContent===(zh?'警告':'Warning'),'translated notice');
    get('.outline button').click();
    check(messages.at(-1).topic==='doc.kernel','return to previous topic');
    check(messages.at(-1).subtopic==='sync','return to previous subtopic');
    reply('sync');
    check(document.activeElement===get('.catalog-book'),'return focus to opened book');
    get('[data-source=api]').click();
    check(messages.at(-1).topic==='api.kernel' && !messages.at(-1).subtopic,'switch sources');
    reply('api');
    const toggle=get('.book-toggle');
    check(toggle.offsetWidth && toggle.getAttribute('aria-expanded')==='false','file outline starts closed');
    toggle.click();
    const full=messages.at(-1);
    check(full.type==='catalogOutline' && full.slot===0 && !full.file,'only request the visible file slot');
    directoryPage(full,pages.initial);
    const local=get('.contents-tools input');
    check(document.activeElement===local && get('.book-sections').childElementCount===8,'bounded inline outline');
    get('.contents-tools button:last-child').click();
    check(messages.at(-1).at===8,'next page in this header');
    directoryPage(messages.at(-1),pages.second);
    check(get('[data-chapter="8"]'),'next page follows source order');
    local.value='k_mutex';
    local.dispatchEvent(new Event('input'));
    const matched=messages.at(-1);
    directoryPage(matched,pages.named);
    directoryPage(full,pages.initial);
    check(!get('[data-chapter="0"]') && !!get('[data-chapter="21"]'),'ignore a late reply');
    check(document.documentElement.scrollWidth<=innerWidth && !get('.bar input').value,'local filtering does not change the topic query');
    get('[data-chapter="21"]').click();
    check(messages.at(-1).page===1 && messages.at(-1).kind==='api','jump to declaration from filtered section');
    reply('declaration');
    get('.outline button').click();
    reply('api');
    check(messages.at(-1).filter==='k_mutex','restore filter');
    directoryPage(messages.at(-1),pages.named);
    check(document.activeElement===get('[data-chapter="21"]'),'restore focus in expanded header');
    key('Escape');
    check(messages.at(-1).filter==='' && get('.contents-tools'),'escape clears local query before leaving the topic');
    directoryPage(messages.at(-1),pages.initial);
    key('Escape');
    check(!get('.contents-tools') && document.activeElement===get('.book-toggle'),'escape collapses and refocuses');
    const shortcut=get('.catalog-symbols button[data-symbol="21"]');
    check(shortcut.textContent==='k_mutex_init','setup API shortcut');
    shortcut.click();
    check(messages.at(-1).within==='include/zephyr/kernel.h' && messages.at(-1).page===1,'jump to API page');
    reply('declaration');
    check(get('.hit[open] summary').textContent.includes('k_mutex_init'),'correct API selected on page two');
    const star=get('.preview .save-section');
    check(star.title===(zh?'收藏本节':'Save section'),'localized bookmark');
    star.click();
    const declaration=pages.declaration.items[1];
    check(messages.at(-1).type==='saveBookmark' && messages.at(-1).id===declaration.id,'save displayed item');
    const entry={kind:declaration.kind,key:'saved',file:declaration.file,title:declaration.title,parents:[]};
    send({type:'bookmarks',session:3,saved:[entry]});
    check(star.getAttribute('aria-pressed')==='true','save without replacing preview');
    get('.outline button').click();
    reply('api');
    check(document.activeElement.dataset.symbol==='21','restore exact API shortcut');
    const filter=get('.saved-filter input');
    filter.value='gpio';
    filter.dispatchEvent(new Event('input'));
    check(!get('.saved-open') && get('.catalog-book'),'saved filter stays local');
    filter.value='kernel.h';
    filter.dispatchEvent(new Event('input'));
    check(get('.saved-open strong').textContent===declaration.title,'filter by file name');
    get('.saved-open').click();
    const visit=messages.at(-1);
    check(visit.type==='openBookmark' && visit.key===entry.key,'open by host key');
    const target={...visit,type:'bookmarkTarget',chapter:{file:declaration.file,kind:'api',index:21}};
    send({...target,session:2});
    check(messages.at(-1)===visit,'ignore old checkout');
    send(target);
    check(messages.at(-1).page===1 && messages.at(-1).within===declaration.file,'open saved API on second page');
    reply('declaration');
    check(get('.preview .save-section').getAttribute('aria-pressed')==='true','saved API selected');
    get('.outline button').click();
    reply('api');
    check(document.activeElement===get('.saved-open') && filter.value==='kernel.h','restore shelf focus and filter');
    get('.saved-row button:last-child').click();
    check(messages.at(-1).type==='removeBookmark','remove from shelf');
    send({type:'bookmarks',session:3,saved:[]});
    check(get('.saved-sections').hidden && !get('.saved-toggle').offsetWidth,'no empty shelf');
    get('[data-source=doc]').click();
    check(messages.at(-1).topic==='doc.kernel' && messages.at(-1).subtopic==='sync','remember source selection');
    reply('sync');
    const box=get('.bar input');
    box.value='k_mutex_lock';
    box.dispatchEvent(new Event('input'));
    box.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
    check(messages.at(-1).query==='k_mutex_lock' && messages.at(-1).topic==='doc.kernel','filter topic');
    check(messages.at(-1).subtopic==='sync','retain subtopic on search');
    reply('filtered');
    check(messages.at(-1).within==='doc/kernel/locks.rst','enter opens match');
    reply('document');
    get('.outline button').click();
    check(messages.at(-1).subtopic==='sync' && box.value==='k_mutex_lock','restore query and subtopic');
    reply('filtered');
    check(get('[data-source=api] small').textContent==='1','matching file count');
    const query={type:'query',kind:'catalog',topic:'doc.kernel',query:'gpio_configure',page:0};
    send(query);
    reply('missing',query);
    check(get('[data-source=doc] small').textContent==='0','source with no match');
    check(get('[data-source=api] small').textContent==='1','source containing a match');
    check(!get('.catalog-book'),'no false matches');
    get('[data-alternative="api.drivers"]').click();
    check(messages.at(-1).topic==='api.drivers' && box.value==='gpio_configure','try another topic without retyping');
    reply('pins');
    check(get('.catalog-symbols button').textContent==='gpio_configure','matching symbol');
    check(document.documentElement.scrollWidth<=innerWidth,'API layout');
    get('.catalog-all').click();
    check(messages.at(-1).kind==='all' && !messages.at(-1).subtopic && box.value==='gpio_configure','search all with current query');
    get('.catalog-toggle').click();
    check(!messages.at(-1).topic && !box.value,'reset catalog');
    reply('home');
    box.value='k_mutex_lock';
    box.dispatchEvent(new Event('input'));
    box.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
    check(messages.at(-1).kind==='all' && !messages.at(-1).topic,'global lookup');
    document.body.dataset.result='pass';
  } catch (error) {document.body.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('wide and narrow manual views browse, filter, read and return in the selected UI language',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-topics-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    for (const zh of [false,true]) {
      const index=new ManualIndex();
      const file='doc/kernel/locks.rst';
      index.add('guide','GETTING_STARTED.md',zh?'# 入门':'# Guide');
      index.add('doc',file,(zh?'线程演示':'Thread demo')+'\n===========\n\n'+
        (zh?'使用锁保护共享数据。':'Protect shared data with a lock.')+'\n\n.. warning:: k_mutex_lock\n');
      const tree='doc/kernel/threads.md';
      const option=zh?'选项':'Options';
      index.add('doc',tree,[zh?'# 调度':'# Scheduling','## I2C',
        ...Array.from({length:9},(_,i)=>'### '+option+' '+i),'## SPI','### '+option+' 0'].join('\n\n'));
      const header='include/zephyr/kernel.h';
      index.add('api',header,[
        ...Array.from({length:20},(_,i)=>'/** Check */ int status_'+i+'(void);'),
        '/** Try */ int k_mutex_lock(void);','/** Start */ int k_mutex_init(void);'
      ].join('\n'));
      index.add('api','include/zephyr/drivers/gpio.h','/** Configure */ int gpio_configure(void);');
      for (const driver of ['i2c','uart','sensor','clock','display','dma','adc','input','disk','modem']) {
        index.add('api','include/zephyr/drivers/'+driver+'.h','/** Init */ int '+driver+'_init(void);');
      }
      index.add('doc','doc/drivers/gpio.md','# Pins');
      index.add('doc','doc/drivers/uart.md','# Console');
      for (let i=0;i<23;i++) index.add('doc','doc/connectivity/bluetooth/b'+i+'.md','# Radio '+i+(i ? '' : '\n\n[Read more](b19.md)'));
      const kernel={...catalog,topic:'doc.kernel'};
      const sync={...kernel,subtopic:'sync'};
      const pages={home:index.search(catalog),kernel:index.search(kernel),api:index.search({...catalog,topic:'api.kernel'}),
        drivers:index.search({...catalog,topic:'api.drivers'}),driverDocs:index.search({...catalog,topic:'doc.drivers'}),
        gpioDocs:index.search({...catalog,topic:'doc.drivers',subtopic:'gpio'}),
        gpioApis:index.search({...catalog,topic:'api.drivers',subtopic:'gpio'}),
        dmaApis:index.search({...catalog,topic:'api.drivers',subtopic:'dma'}),
        dmaBook:index.search({kind:'api',within:'include/zephyr/drivers/dma.h'}),
        gpioBook:index.search({kind:'api',within:'include/zephyr/drivers/gpio.h'}),
        pinsBook:index.search({kind:'doc',within:'doc/drivers/gpio.md'}),
        apiBook:index.search({kind:'api',within:header}),
        wireless:index.search({...catalog,topic:'doc.wireless'}),
        wirelessNext:index.search({...catalog,topic:'doc.wireless',page:1}),
        radio:index.search({kind:'doc',within:'doc/connectivity/bluetooth/b0.md'}),
        radio19:index.search({kind:'doc',within:'doc/connectivity/bluetooth/b19.md'}),
        radio20:index.search({kind:'doc',within:'doc/connectivity/bluetooth/b20.md'}),
        sections:index.catalogOutline(tree),moreSections:index.catalogOutline(tree,'',8),
        options:index.catalogOutline(tree,option),moreOptions:index.catalogOutline(tree,option,8),
        initial:index.catalogOutline(header),second:index.catalogOutline(header,'',8),named:index.catalogOutline(header,'k_mutex'),
        declaration:index.search({kind:'api',within:header,page:1}),
        missing:index.search({...kernel,query:'gpio_configure'}),
        pins:index.search({...catalog,topic:'api.drivers',query:'gpio_configure'}),
        sync:index.search(sync),filtered:index.search({...sync,query:'k_mutex_lock'}),document:index.search({kind:'doc',within:file})};
      const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
        {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},zh);
      const nonce=html.match(/script nonce="([^"]+)"/)[1];
      const script='<script nonce="'+nonce+'">';
      const before=script+'const messages=[];const acquireVsCodeApi=()=>({postMessage:m=>messages.push(m)});</script>';
      const after=script+'('+exercise.toString()+')('+JSON.stringify(pages).replaceAll('<','\\u003c')+','+zh+');</script>';
      const page=path.join(root,'index.html');
      await fs.writeFile(page,html.replace('<script nonce=',before+'<script nonce=').replace('</body>',after+'</body>'));
      for (const width of [360,850,960,1400]) {
        const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
          '--user-data-dir='+path.join(root,'profile'),'--window-size='+width+',700','--dump-dom',pathToFileURL(page).href],
        {windowsHide:true,timeout:15000});
        assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass',String(width)+' '+(zh?'zh':'en'));
      }
    }
  });
