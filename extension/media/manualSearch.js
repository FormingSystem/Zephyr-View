'use strict';

(()=>{
  const host = acquireVsCodeApi();
  const t = (cn,en) => document.documentElement.lang.startsWith('zh') ? cn : en;
  function el(tag,cls,text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function button(label,run) {
    const node = el('button','',label);
    node.type = 'button';
    node.addEventListener('click',run);
    return node;
  }
  const main = document.querySelector('main');
  const header = el('header','');
  const bar = el('div','bar');
  const input = el('input','');
  input.type = 'search';
  input.maxLength = 120;
  input.placeholder = t('搜索 API、主题或配置项','Search APIs, topics or settings');
  input.setAttribute('aria-label',input.placeholder);
  const reload = button(t('重建索引','Reindex'),()=>host.postMessage({type:'reload'}));
  const status = el('small','status');
  status.setAttribute('role','status');
  const progress = el('progress','');
  progress.setAttribute('aria-label',t('正在建立索引','Indexing'));
  const results = el('section','results');
  const pages = el('footer','');
  const tabs = el('nav','');
  const location = el('div','context');
  const examples = el('div','examples');
  const kinds = {all:t('全部','All'),doc:t('Zephyr 文档','Zephyr docs'),api:'API',guide:t('插件手册','User guide')};
  let kind = 'all', page = 0, timer, current, session, openFirst = false;
  const filters = new Map();
  for (const [key,label] of Object.entries(kinds)) {
    const tab = button(label,()=>{kind=key;search();});
    filters.set(key,tab);
    tabs.append(tab);
  }
  for (const term of ['k_mutex_lock',t('消息队列','message queue'),'UML',t('调试','debug')]) {
    examples.append(button(term,()=>{input.value=term;kind='all';search();input.focus();}));
  }
  bar.append(input,reload);
  header.append(bar,tabs,examples,status,progress);
  main.append(header,location,results,pages);

  function selectTab() {
    for (const [key,tab] of filters) tab.setAttribute('aria-pressed',String(kind===key));
    examples.hidden = !!input.value;
  }
  function search(next=0) {
    clearTimeout(timer);
    openFirst = false;
    page = next;
    current = undefined;
    selectTab();
    results.replaceChildren();
    pages.replaceChildren();
    window.scrollTo(0,0);
    host.postMessage({type:'search',query:input.value,kind,page});
  }
  function open(item) {
    if (current?.items.includes(item)) host.postMessage({type:'open', id:item.id,session,sequence:current.sequence});
  }
  input.addEventListener('blur',()=>{openFirst=false;});
  input.addEventListener('input',event=>{
    openFirst = false;
    current = undefined;
    clearTimeout(timer);
    if (!event.isComposing) timer = setTimeout(search,110);
  });
  input.addEventListener('keydown',event=>{
    if (event.isComposing) return;
    if (event.key==='Enter') {
      if (current?.items.length) open(current.items[0]);
      else if (!current || current.loading) {
        search();
        openFirst = true;
      }
    }
    if (event.key==='ArrowDown') {event.preventDefault();results.querySelector('summary')?.focus();}
  });
  results.addEventListener('keydown',event=>{
    if (!event.target.matches('summary') || !['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const item = event.target.parentElement;
    const next = event.key==='ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
    (next?.querySelector('summary') || input).focus();
  });
  function highlight(node,text,match) {
    const term = match || input.value.trim().replace(/\(\s*\)$/,'');
    const index = term && text.toLowerCase().indexOf(term.toLowerCase());
    if (term && index>=0) node.append(text.slice(0,index),el('mark','',text.slice(index,index+term.length)),text.slice(index+term.length));
    else node.textContent = text;
  }

  function result(item) {
    const row = el('details','hit');
    row.dataset.id = item.id;
    const head = el('summary','');
    const name = el('strong','');
    highlight(name,item.title,item.match);
    const snippet = el('div','excerpt');
    highlight(snippet,item.snippet,item.match);
    const address = item.file+' · L'+item.line;
    head.append(el('small','kind '+item.kind,kinds[item.kind]),name,snippet,el('small','where',address));
    const jump = button(t('打开原文','Open file')+' ↗',()=>open(item));
    jump.setAttribute('aria-label',jump.textContent+' · '+address);
    const preview = el('pre','');
    highlight(preview,item.preview,item.match);
    row.append(head,jump,preview);
    return row;
  }

  function display(data) {
    if (data.session!==session || data.query!==input.value || data.kind!==kind || data.page!==page) return;
    current = data;
    if (openFirst && !data.loading) {
      openFirst = false;
      if (data.items.length) open(data.items[0]);
    }
    progress.hidden = !data.loading;
    const total = data.counts[kind];
    for (const [key,tab] of filters) tab.textContent = kinds[key]+' '+data.counts[key];
    status.textContent = (data.loading?t('建立索引中','Indexing'):t('已索引','Indexed'))+' · '+
      t(data.files+' 个文件',data.files+' files')+(data.partial?t(' · 部分文件未收录',' · Some files omitted'):'');
    const expanded = new Set([...results.querySelectorAll('[open]')].map(row=>row.dataset.id));
    const focus = document.activeElement.closest('.hit')?.dataset.id;
    const tag = document.activeElement.tagName;
    const rows = data.items.map(item=>{
      const row=result(item);
      row.open=expanded.has(row.dataset.id);
      return row;
    });
    results.replaceChildren(...rows);
    if (focus) rows.find(row=>row.dataset.id===focus)?.querySelector(tag)?.focus({preventScroll:true});
    if (!total && !data.loading) results.append(el('p','empty',t('未找到结果，试试更短的词或切换分类。','No matches. Try a shorter term or another category.')));
    pages.replaceChildren();
    if (total>20) {
      const prev = button(t('上一页','Previous'),()=>search(page-1));
      const next = button(t('下一页','Next'),()=>search(page+1));
      prev.disabled = !data.start;
      next.disabled = data.start+rows.length>=total;
      pages.append(prev,el('span','',(data.start+1)+'–'+(data.start+rows.length)+' / '+total),next);
    }
  }
  window.addEventListener('message',({data})=>{
    if (data.type==='query') {
      clearTimeout(timer);
      openFirst=false;
      if (input.value!==data.query || kind!==data.kind || page!==data.page) {
        current=undefined;
        results.replaceChildren();
        pages.replaceChildren();
        window.scrollTo(0,0);
      }
      input.value=data.query;
      input.focus();
      input.select();
      kind=data.kind;page=data.page;
      selectTab();
    } else if (data.type==='index') {
      if (session!==undefined) openFirst=false;
      session=data.session;
      page=0;
      current=undefined;
      progress.hidden=false;
      results.replaceChildren();pages.replaceChildren();
      location.textContent=data.root || t('未关联本地 Zephyr 源码树，当前只查插件手册。','No local Zephyr checkout. Searching the bundled guide only.');
      status.textContent=t('正在读取手册…','Reading manuals…');
    } else if (data.type==='updating' && data.session===session) {
      current=undefined;
      openFirst=false;
      progress.hidden=false;
      status.textContent=t('正在更新文档…','Updating document…');
    } else if (data.type==='results') display(data);
    else if (data.type==='error') {
      openFirst=false;
      current=undefined;
      results.replaceChildren();
      pages.replaceChildren();
      progress.hidden=true;
      status.textContent=data.message;
    }
  });
  host.postMessage({type:'ready'});
})();
