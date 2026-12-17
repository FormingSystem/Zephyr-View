'use strict';

// Static walkthrough for design review. All state lives in this tab.
const $ = selector => document.querySelector(selector);
const options = new URLSearchParams(location.search);
const zh = options.get('lang')!=='en';
const t = (cn,en) => zh ? cn : en;
const pages = manualSamples(t);
const names = Object.keys(pages);
const icons = {
  back:'M20 12H4m7-7-7 7 7 7', forward:'M4 12h16m-7-7 7 7-7 7',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  close:'M6 6l12 12M6 18 18 6', list:'M4 5h16M4 12h16M4 19h16',
  toc:'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  page:'M5 3h10l4 4v14H5zM14 3v6h5M9 13h6m-6 4h4',
  api:'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  save:'M6 3h12v18l-6-4-6 4z', saved:'M6 3h12v18l-6-4-6 4zM9 10l2 2 4-5',
  source:'M9 4H4v16h16v-5M13 3h8v8m0-8L10 14',
  copy:'M9 8h11v13H9zM5 16H3V3h11v2',
  theme:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 2v20M16 6v12M19 8v8',
  locale:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20'
};
const icon = key => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+icons[key]+'"/></svg>';
const escapeText = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const reader = $('#reader'), article = $('article'), modal = $('dialog');
const scope = $('#scope'), query = $('#query'), results = $('#results');
const saved = new Set(), past = [], future = [];
let page = Object.hasOwn(pages,options.get('page')) ? options.get('page') : 'memory';
let bookmarkMode=false, active=0, hits=[];
const title = t('Zephyr 手册','Zephyr manual');
const label = id => pages[id].signature ? 'API' : t('指南','Guide');
const link = (id, text=pages[id].title) => '<a href="#'+id+'" data-to="'+id+'" class="'+
  (pages[id].signature?'symbol':'')+'">'+text+'</a>';
const para = text => '<p>'+text+'</p>';
const note = (title,text) => '<div class="note"><b>'+title+'</b>'+text+'</div>';
const heading = (n,text) => '<h2 id="part'+n+'">'+text+'</h2>';
function control(selector,name,text,action) {
  const b=$(selector);
  b.innerHTML=icon(name);
  b.title=text;
  b.setAttribute('aria-label',text);
  b.onclick=action;
}
function table(columns,rows,cls='') {
  return '<table class="'+cls+'"><thead><tr>'+columns.map(c=>'<th scope="col">'+c+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(([a,b])=>'<tr><td><code>'+a+'</code></td><td>'+b+'</td></tr>').join('')+'</tbody></table>';
}
function code(source,caption) {
  const colored=escapeText(source).replace(/\b(?:if|int|struct|void|size_t|k_timeout_t|__syscall|K_[A-Z_]+|NULL|k_\w+(?=\())\b/g,
    token=>'<span class="'+(token.startsWith('k_') && token!=='k_timeout_t' ? 'call' :
      /^(?:if|K_|NULL)/.test(token) ? 'kw' : 'type')+'">'+token+'</span>');
  return '<div class="code"><div class="code-head"><span>'+caption+'</span><button data-copy>'+icon('copy')+
    t('复制','Copy')+'</button></div><pre><code>'+colored+'</code></pre></div>';
}

function memoryBody(p) {
  const diagram = (id,name,bars,caption) => '<a href="#'+id+'" data-to="'+id+'"><strong>'+name+icon('forward')+
    '</strong><div class="memory" aria-hidden="true">'+bars.map(([width,text])=>
      '<span class="'+(text?'used':'free')+'" style="flex:'+width+'">'+text+'</span>').join('')+
    '</div><small>'+caption+'</small></a>';
  const rows = [
    [t('每帧长度都不同','Frames vary in length'),t('按需分配','Allocate by size'),'k_heap_alloc'],
    [t('每帧等长且频繁复用','Reuse equal-size frames'),t('取一个固定块','Get a fixed block'),'k_mem_slab_alloc']
  ];
  return heading(0,p.sections[0])+'<figure><div class="compare">'+
    diagram('k_heap_alloc',t('堆 · 按需分配','Heap · variable size'),[[48,'48'],[80,'80'],[64,'']],
      t('两次请求分别占用 48 和 80 字节','Requests for 48 and 80 bytes'))+
    diagram('k_mem_slab_alloc',t('内存池 · 固定块','Slab · fixed size'),[[64,'64'],[64,'64'],[64,'']],
      t('两个块在用，还能再取一个','Two blocks in use, one available'))+
    '</div><figcaption>'+t('两种方案各有 192 字节。斜纹表示空闲空间，未计入对齐和管理开销。',
      'Each diagram shows 192 bytes. Hatching marks free space. Alignment and metadata are omitted.')+'</figcaption></figure>'+
    heading(1,p.sections[1])+'<table class="choices"><thead><tr><th>'+t('使用场景','Scenario')+'</th><th>'+t('分配策略','Strategy')+'</th><th>API</th></tr></thead><tbody>'+
    rows.map(([a,b,id])=>'<tr data-to="'+id+'"><td>'+a+'</td><td>'+b+'</td><td>'+link(id)+'</td></tr>').join('')+'</tbody></table>'+
    heading(2,p.sections[2])+para(t('假设采样线程在填充 1 帧，队列里还有 2 帧，处理线程正在消费 1 帧。此时至少需要 4 个块。每块 128 字节，数据区共需 512 字节。',
      'One frame is being filled, two are queued and one is being processed. That requires at least four blocks. At 128 bytes each, the data area needs 512 bytes.'))+
    note(t('别漏算在途帧','Count in-flight frames'),t('指针入队后，缓冲区仍被占用。只有处理线程归还块之后，采样线程才能复用它。',
      'Queuing a pointer does not release the buffer. Only reuse it once the processing thread returns the block.'))+
    heading(3,p.sections[3])+para(t('下面展示单个线程内的申请和释放。跨线程移交时，需要明确谁负责归还。','This example allocates and releases in one thread. For a hand-off, decide who must release the block.'))+
    code([
      '#include <zephyr/kernel.h>', '', 'K_MEM_SLAB_DEFINE(frames, 128, 4, 8);',
      'void consume_frame(void *frame);', '', 'void process_frame(void)', '{',
      ...pages.k_mem_slab_alloc.example.split('\n').map(line=>'    '+line), '}'
    ].join('\n'),t('C · 片段','C · excerpt'));
}

function mutexBody(p) {
  return heading(0,p.sections[0])+para(t('如果另一线程正在修改数据，下表说明调用 '+link('k_mutex_lock')+' 时如何处理等待。',
    'When another thread owns the mutex, the wait argument of '+link('k_mutex_lock')+' controls what happens next.'))+
    table([t('等待参数','Timeout'),t('另一线程持有锁时','While another thread owns the lock')],[
      ['K_NO_WAIT',t('立即返回 -EBUSY。','Return -EBUSY immediately.')],
      ['K_MSEC(10)',t('最多等待 10 毫秒，超时返回 -EAGAIN。','Wait up to 10 ms. On timeout, return -EAGAIN.')],
      ['K_FOREVER',t('等待直到取得锁。','Wait until the lock is acquired.')]])+
    heading(1,p.sections[1])+para(t('只有获得锁的线程才能解锁。同一线程多次取得锁时，每次都要配对释放。','Only the owner can unlock the mutex. Each recursive acquisition needs a matching unlock.'))+
    code(pages.k_mutex_lock.example,t('C · 线程内调用','C · thread context'))+
    heading(2,p.sections[2])+note(t('中断限制','ISR restriction'),p.rule||pages.k_mutex_lock.rule);
}

function apiBody(p) {
  const signature=code(p.signature,t('C · 本地声明','C · local declaration'));
  if (p.codes) return signature+heading(0,t('头文件列出的返回值','Returns in the header'))+
    para(p.codes.map(v=>'<code>'+v+'</code>').join(' · '))+
    note(t('说明不完整','Partial coverage'),t('源注释用 @return 记录各个分支。示例仅列出可核对的返回码，未翻译其适用条件。',
      'The source uses @return for individual outcomes. This specimen lists the codes only. Check the conditions in the header.'));
  return signature+note(t('调用条件','Calling context'),p.rule)+
    heading(0,t('返回值','Return values'))+table([t('返回值','Value'),t('含义','Meaning')],p.returns,'returns')+
    heading(1,t('参数','Parameters'))+table([t('参数','Argument'),t('说明','Description')],p.params)+
    heading(2,t('用法示例','Example'))+code(p.example,t('C · 线程内调用片段','C · excerpt for a thread'));
}
function articleHtml() {
  const p=pages[page];
  const source=p.line ? 'kernel.h · L'+p.line : t('查看来源','Source');
  return '<div class="path"><span>'+t('内核与线程','Kernel and threads')+'　/　'+p.group+'</span>'+
    '<button id="bookmark" aria-pressed="'+saved.has(page)+'">'+icon(saved.has(page)?'saved':'save')+
    (saved.has(page)?t('已收藏','Saved'):t('收藏','Save'))+'</button></div>'+
    '<h1 class="'+(p.line?'api-title':'')+'">'+p.title+'</h1>'+
    '<div class="meta"><span>'+(p.codes?t('仅声明与返回码','Declaration and codes only'):p.line?t('接口参考','API reference'):t('选型导读','Practical guide'))+
    '</span><button id="source">'+source+icon('source')+'</button></div><p class="lead">'+p.lead+'</p>'+
    (page==='memory' ? memoryBody(p) : page==='mutex' ? mutexBody(p) : apiBody(p))+
    '<h2 id="see">'+t('继续阅读','Read next')+'</h2>'+p.see.map(id=>link(id)).join('　·　');
}
function libraryHtml() {
  const ids=bookmarkMode ? [...saved] : names;
  const tabs=['all','saved'].map((tab,i)=>'<button data-tab="'+tab+'" aria-pressed="'+(Boolean(i)===bookmarkMode)+'">'+
    (i?t('收藏','Saved')+' · '+saved.size:t('按主题查阅','Topics'))+'</button>').join('');
  let list='';
  for (const group of new Set(ids.map(id=>pages[id].group))) {
    const children=ids.filter(name=>pages[name].group===group);
    list+='<button class="group" data-to="'+children[0]+'">'+group+icon('forward')+'</button>';
    for (const id of children) {
      const p=pages[id];
      list+='<button data-to="'+id+'" '+(page===id?'aria-current="page" ':'')+'class="'+(p.signature?'api':'')+'">'+
        icon(p.signature?'api':'page')+'<span>'+p.title+'</span></button>';
    }
  }
  return '<div class="switcher">'+tabs+'</div>'+ (list||para(t('点击文章标题旁的收藏按钮即可添加。','Use Save beside an article title to add it here.')));
}
function tocHtml() {
  return '<strong>'+t('本页目录','On this page')+'</strong>'+
    [...article.querySelectorAll('h2')].map(h=>'<button data-part="'+h.id+'">'+h.textContent+'</button>').join('')+
    '<div class="related"><strong>'+t('关联阅读','Related')+'</strong>'+
    pages[page].see.map(id=>'<button data-to="'+id+'">'+pages[id].title+'</button>').join('')+'</div>';
}
function updateTOC() {
  const headings=[...article.querySelectorAll('h2')];
  const last=reader.scrollTop>0 && reader.scrollTop+reader.clientHeight>=reader.scrollHeight-2;
  const section=last ? headings.at(-1) : headings.filter(h=>h.getBoundingClientRect().top<=reader.getBoundingClientRect().top+56).at(-1) || headings[0];
  document.querySelectorAll('[data-part]').forEach(b=>{
    if(b.dataset.part===section.id)b.setAttribute('aria-current','location');
    else b.removeAttribute('aria-current');
  });
}
function drawNavigation() {
  $('#library').innerHTML=libraryHtml();
  $('#contents').innerHTML=tocHtml();
  $('#back').disabled=!past.length;
  $('#forward').disabled=!future.length;
  updateTOC();
}
function showPanel(title,html) {
  closeSearch();
  $('#panel').innerHTML='<h2 id="dialogTitle">'+title+'</h2>'+html;
  modal.setAttribute('aria-labelledby','dialogTitle');
  modal.showModal();
  updateTOC();
}
function source() {
  const p=pages[page];
  const address=p.source+(p.line?' · L'+p.line:'');
  showPanel(t('内容来源','Content source'),
    para(t('本地 SDK 样本','Local SDK sample')+' · Zephyr 4.5.0')+
    '<p class="original">'+address+'</p>'+
    (p.line ? para(t('声明和返回值取自这份头文件，阅读说明由评审稿整理。','Declaration and return values come from this header. The explanatory text is written for this review.'))+
      code(p.signature,t('声明','Declaration')) :
      para(t('本篇是针对该主题编写的导读。示例适用于这里列出的接口，具体行为以工程头文件为准。',
        'This topic guide uses the listed APIs. Check your project headers for the actual contract.')))+
    para(t('这是离线评审样稿。正式版在这里提供打开本地原文的操作。','Offline review sample. The proposed product would offer to open the local file here.')));
}
function anchor() {
  if (!reader.scrollTop) return;
  const top=reader.getBoundingClientRect().top;
  const blocks=[...article.children];
  const at=blocks.findIndex(el=>el.getBoundingClientRect().bottom>top);
  if (at>=0) return {at,offset:blocks[at].getBoundingClientRect().top-top};
}
function restorePosition(mark) {
  const block=mark && article.children[mark.at];
  if (block) reader.scrollTop+=block.getBoundingClientRect().top-reader.getBoundingClientRect().top-mark.offset;
}
function snapshot() {
  const matchedCode=article.querySelector('.returns .matched code')?.textContent;
  return {page,mark:anchor(),scope:scope.value,q:query.value,selected:active,matchedCode};
}
let lastPosition;
function draw(state) {
  closeSearch();
  modal.close();
  page=state.page;
  article.innerHTML=articleHtml();
  $('#source').onclick=source;
  $('#bookmark').onclick=()=>{
    if(saved.has(page)) saved.delete(page);
    else saved.add(page);
    const b=$('#bookmark');
    b.setAttribute('aria-pressed',saved.has(page));
    b.innerHTML=icon(saved.has(page)?'saved':'save')+(saved.has(page)?t('已收藏','Saved'):t('收藏','Save'));
    drawNavigation();
  };
  drawNavigation();
  reader.scrollTop=0;
  restorePosition(state.mark);
  if(state.matchedCode) {
    const row=[...article.querySelectorAll('.returns tbody tr')].find(
      r=>r.querySelector('code').textContent===state.matchedCode);
    if(row) {
      row.classList.add('matched');
      if(!state.mark) {
        const bounds=reader.getBoundingClientRect();
        const context=(row.nextElementSibling||row).getBoundingClientRect();
        if(context.bottom>bounds.bottom) {
          const noteTop=article.querySelector('.note').getBoundingClientRect().top;
          const inset=16;
          if(context.bottom-noteTop+2*inset<=bounds.height)reader.scrollTop+=noteTop-bounds.top-inset;
          else row.scrollIntoView({block:'center'});
        }
      }
    }
  }
  lastPosition=anchor();
  scope.value=state.scope||'all';
  query.value=state.q||'';
  $('#clear').hidden=!query.value;
  document.title=pages[page].title+' · '+title;
  updateTOC();
  if (!state.initial) reader.focus({preventScroll:true});
  if(state.q) {
    query.focus();
    populate(state.selected);
  }
}
function visit(id,fromSearch=false) {
  const matchedCode=fromSearch ? matchingReturn(pages[id],query.value)?.[0] : undefined;
  past.push(snapshot());
  future.length=0;
  draw({page:id,matchedCode});
}
function travel(from,to) {
  if(!from.length)return;
  to.push(snapshot());
  draw(from.pop());
}

// Review-only examples illustrate ordering, scope recovery and source choice.
function terms(text) {
  return text.toLowerCase().replace(/\(\)/g,'').replaceAll('互斥量','互斥锁')
    .replace(/互斥锁|内存分配|信号量|分配内存|怎么|如何|返回值|超时/g,w=>' '+w+' ')
    .replace('分配内存','内存分配').split(/\s+/).filter(w=>w && !['怎么','如何','how','to','a','the'].includes(w));
}
function matchingReturn(entry,input) {
  const tokens=terms(input);
  return entry.returns?.find(([code])=>tokens.includes(code.toLowerCase()));
}
function searchIds(input,range) {
  const tokens=terms(input);
  const candidates=names.filter(id=>range==='all'||(range==='page'?id===page:pages[id].group===pages[page].group));
  return candidates.map(id=>{
    const p=pages[id];
    const words=terms([p.title,p.group,p.terms,p.lead,p.rule,p.signature,p.returns?.flat().join(' '),
      p.sections?.join(' '),p.codes?.join(' '),p.line?'返回值 returns':''].join(' ')).join(' ');
    const score=tokens.reduce((n,w)=>n+(w===id?20:p.title.toLowerCase()===w?14:
      p.returns?.some(row=>row[0].toLowerCase()===w)?12:p.title.toLowerCase().includes(w)?6:1),0);
    return {id,score:tokens.every(w=>words.includes(w)) ? score : -1};
  }).filter(v=>v.score>=0).sort((a,b)=>b.score-a.score).map(v=>v.id);
}
function closeSearch() {
  results.hidden=true;
  query.setAttribute('aria-expanded','false');
  query.removeAttribute('aria-activedescendant');
}
function activate(i) {
  if(!hits.length)return;
  active=(i+hits.length)%hits.length;
  const selected=$('#choices').children[active];
  [...$('#choices').children].forEach(b=>b.setAttribute('aria-selected',b===selected));
  query.setAttribute('aria-activedescendant',selected.id);
  selected.scrollIntoView({block:'nearest'});
}
function populate(position=0) {
  const raw=query.value.trim();
  $('#clear').hidden=!query.value;
  hits=raw?searchIds(raw,scope.value):[];
  if(!raw) {closeSearch();return;}
  results.hidden=false;
  query.setAttribute('aria-expanded','true');
  query.removeAttribute('aria-activedescendant');
  const allCount=hits.length || scope.value==='all' ? 0 : searchIds(raw,'all').length;
  $('#widen').hidden=!allCount;
  $('#widen').textContent=t('在全部手册中查找','Search the entire manual')+' ('+allCount+')';
  $('#report').textContent=hits.length ? t('找到 '+hits.length+' 篇 · 回车阅读',hits.length+' matched · Enter to read') :
    allCount ? t('当前范围没有结果。','No results in this scope.') :
    t('样稿中未找到结果。试试“互斥锁”、“内存分配”或 -EBUSY。','No match in the sample. Try “mutex”, “memory allocation” or -EBUSY.');
  $('#choices').innerHTML=hits.map((id,i)=>{
    const p=pages[id];
    const row=matchingReturn(p,raw);
    return '<button role="option" tabindex="-1" data-to="'+id+'" id="hit'+i+'">'+
      icon(p.line?'api':'page')+'<strong>'+p.title+'</strong><span>'+label(id)+'</span><small>'+
      (row?row.join(' · '):p.lead)+'</small></button>';
  }).join('');
  activate(position);
}

document.documentElement.lang=t('zh-CN','en');
$('.brand strong').textContent=title;
$('#sample').textContent=t('设计评审 · 7 篇样稿','Design review · 7 samples');
$('#library').setAttribute('aria-label',t('主题','Topics'));
$('#contents').setAttribute('aria-label',t('本页目录','On this page'));
$('#reader').setAttribute('aria-label',t('正文','Article'));
scope.setAttribute('aria-label',t('搜索范围','Search scope'));
for(const [key,text] of [['all',t('全部','All')],['topic',t('本主题','Topic')],['page',t('本篇','Article')]])
  scope.add(new Option(text,key));
scope.onchange=()=>{query.focus();populate();};
scope.insertAdjacentHTML('afterend',icon('search'));
query.setAttribute('aria-label',t('搜索手册、API 或返回码','Find guides, APIs or return codes'));
const compact=matchMedia('(max-width:540px)');
function updateSearchHint() {
  query.placeholder=compact.matches?t('查手册或接口','Search manual'):query.getAttribute('aria-label');
}
compact.addEventListener('change',updateSearchHint);
updateSearchHint();
query.oninput=()=>populate();
query.onfocus=()=>{if(query.value)populate();};
query.onclick=()=>{if(results.hidden && query.value)populate();};
query.onkeydown=e=>{
  if(e.isComposing)return;
  if(e.key==='Enter' && query.value.trim()) {
    if(results.hidden)populate();
    if(hits.length)visit(hits[active],true);
    else if(!$('#widen').hidden)$('#widen').click();
  }
  if(e.key==='ArrowDown'||e.key==='ArrowUp') {
    e.preventDefault();
    if(results.hidden)populate();
    else activate(active+(e.key==='ArrowDown'?1:-1));
  }
};
$('#widen').onclick=()=>{scope.value='all';query.focus();populate();};
control('#clear','close',t('清空搜索','Clear search'),()=>{query.value='';query.focus();populate();});
control('#back','back',t('后退','Back'),()=>travel(past,future));
control('#forward','forward',t('前进','Forward'),()=>travel(future,past));
control('#close','close',t('关闭','Close'),()=>modal.close());
control('#libraryToggle','list',t('打开主题目录','Browse topics'),()=>showPanel(t('主题目录','Topics'),'<nav>'+libraryHtml()+'</nav>'));
control('#contentsToggle','toc',t('本页目录','On this page'),()=>showPanel(t('本页目录','On this page'),'<aside>'+tocHtml()+'</aside>'));
function theme(dark) {
  document.documentElement.classList.toggle('dark',dark);
  control('#theme','theme',t('切换预览配色','Switch preview theme'),()=>theme(!dark));
  $('#theme').append(dark?t('深色','Dark'):t('浅色','Light'));
}
theme(options.has('theme')?options.get('theme')==='dark':matchMedia('(prefers-color-scheme: dark)').matches);
control('#locale','locale',t('预览英文版','Preview Chinese edition'),()=>{
  options.set('lang',zh?'en':'zh'); options.set('page',page);
  options.set('theme',document.documentElement.classList.contains('dark')?'dark':'light');
  location.search=options.toString();
});
$('#locale').append(t('简体中文','English'));
document.addEventListener('keydown',event=>{
  const nav=event.target.closest('nav');
  if (nav && (event.key==='ArrowDown' || event.key==='ArrowUp')) {
    event.preventDefault();
    const buttons=[...nav.querySelectorAll('button')];
    const current=buttons.indexOf(event.target);
    buttons[(current+buttons.length+(event.key==='ArrowDown'?1:-1))%buttons.length].focus();
    return;
  }
  if(modal.open||event.isComposing)return;
  if(event.key==='Escape') { closeSearch();reader.focus();return; }
  if(event.key==='/' && document.activeElement!==query) {
    event.preventDefault();query.focus();query.select();
  }
  if(event.altKey && ['ArrowLeft','ArrowRight'].includes(event.key)){
    event.preventDefault();
    $(event.key==='ArrowLeft'?'#back':'#forward').click();
  }
});
document.addEventListener('click',async event=>{
  const e=event.target;
  if(!e.closest('#search')) closeSearch();
  const to=e.closest('[data-to]'),part=e.closest('[data-part]'),tab=e.closest('[data-tab]'),copy=e.closest('[data-copy]');
  if(to) {
    event.preventDefault();
    const fromSearch=to.getAttribute('role')==='option';
    if(fromSearch)active=hits.indexOf(to.dataset.to);
    visit(to.dataset.to,fromSearch);
  } else if(part) {
    modal.close();
    const anchor=$('#'+part.dataset.part);
    reader.scrollTop+=anchor.getBoundingClientRect().top-reader.getBoundingClientRect().top-16;
    reader.focus({preventScroll:true});
  } else if(tab) {
    bookmarkMode=tab.dataset.tab==='saved';
    drawNavigation();
    const nav=modal.open?$('#panel nav'):$('#library');
    if(modal.open)nav.innerHTML=libraryHtml();
    nav.querySelector('[aria-pressed="true"]').focus();
  } else if(copy) {
    try {
      await navigator.clipboard.writeText(copy.closest('.code').querySelector('code').textContent);
      copy.textContent=t('已复制','Copied');
    } catch {
      const range=document.createRange();
      range.selectNodeContents(copy.closest('.code').querySelector('code'));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      copy.textContent=t('已选中，请复制','Selected for copying');
    }
    setTimeout(()=>{copy.innerHTML=icon('copy')+t('复制','Copy');},1800);
  } else if(e===modal)modal.close();
});
reader.onscroll=()=>{lastPosition=anchor();updateTOC();};
window.onresize=()=>{restorePosition(lastPosition);updateTOC();};
draw({page,initial:true});
