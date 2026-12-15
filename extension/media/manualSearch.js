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
  const setting = el('div','manual-setting');
  setting.hidden=true;
  setting.setAttribute('role','status');
  const examples = el('div','examples');
  const kinds = {all:t('全部','All'),doc:t('Zephyr 文档','Zephyr docs'),api:'API',guide:t('插件手册','User guide')};
  let kind = 'all', page = 0, timer, current, session, openFirst = false;
  const filters = new Map();
  for (const [key,label] of Object.entries(kinds)) {
    const tab = button(label,()=>{
      if (key===kind && !page) return;
      remember();
      kind=key;
      search();
    });
    filters.set(key,tab);
    tabs.append(tab);
  }
  for (const term of ['k_mutex_lock','CONFIG_SERIAL',t('消息队列','message queue'),'UML',t('调试','debug')]) {
    examples.append(button(term,()=>{remember();input.value=term;kind='all';search();input.focus();}));
  }
  const wide=window.matchMedia('(min-width: 820px) and (min-height: 450px)');
  const workspace=el('div','workspace');
  const matches=el('div','matches');
  const reader=el('aside','reader');
  reader.setAttribute('aria-label',t('原文预览','Preview'));
  const back=button('←',()=>navigate(history,future));
  const forward=button('→',()=>navigate(future,history));
  back.hidden=forward.hidden=true;
  bar.append(back,forward,input,reload);
  header.append(bar,tabs,examples,status,progress);
  matches.append(results,pages);
  workspace.append(matches,reader);
  main.append(header,location,setting,workspace);

  function openSetting(data) {
    if (current===data && data.setting?.line) host.postMessage({type:'openSetting',session,sequence:data.sequence});
  }

  function displaySetting(data) {
    const row=data?.setting;
    setting.hidden=!row;
    setting.replaceChildren();
    if (!row) return;
    const states={
      unavailable:t('无匹配的构建配置','No matching build configuration'),
      absent:t('此构建未记录','Not listed in this build'),
      ambiguous:t('配置不唯一或格式异常','Multiple or invalid entries'),
      hidden:t('值已隐藏','Value hidden')
    };
    const value=row.state==='found' ? ' = '+row.value : '';
    const state=states[row.state] || (row.value==='y' ? t('已启用','Enabled') : row.value==='n' ? t('已关闭','Disabled') : '');
    const target=[row.app,row.board].filter(Boolean).join(' · ');
    setting.append(el('strong','',t('当前构建','Current build')),el('code','',row.name+value));
    if (state) setting.append(el('span','',state));
    if (target) setting.append(el('small','',target));
    if (row.line) {
      const jump=button('.config · L'+row.line+' ↗',()=>openSetting(data));
      jump.title=t('打开生成的配置','Open generated configuration')+' · '+row.name;
      setting.append(jump);
    }
  }

  function clearPage() {
    displaySetting();
    selected=restore=undefined;
    automatic=true;
    results.replaceChildren();
    reader.replaceChildren();
    pages.replaceChildren();
    matches.scrollTop=0;
    window.scrollTo(0,0);
  }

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
    clearPage();
    host.postMessage({type:'search',query:input.value,kind,page});
  }
  function open(item) {
    if (current?.items.includes(item)) host.postMessage({type:'open', id:item.id,session,sequence:current.sequence});
  }
  input.addEventListener('blur',()=>{openFirst=false;editing=false;});
  input.addEventListener('input',event=>{
    // A typing session, including IME composition, is one navigation.
    if (!editing) remember();
    editing=true;
    openFirst = false;
    current = undefined;
    displaySetting();
    clearTimeout(timer);
    if (!event.isComposing) timer = setTimeout(search,110);
  });
  input.addEventListener('keydown',event=>{
    if (event.isComposing) return;
    if (event.key==='Enter') {
      editing=false;
      if (current?.loading) openFirst=true;
      else if (current?.items.length) open(current.items[0]);
      else if (current) openSetting(current);
      else {
        search();
        openFirst = true;
      }
    }
    if (event.key==='ArrowDown' && current) {
      event.preventDefault();
      const first=results.querySelector('summary');
      if (first) {first.focus();selectResult(first.parentElement,true);}
    }
  });
  results.addEventListener('keydown',event=>{
    if (!event.target.matches('summary') || !current) return;
    if (event.key==='Enter' && event.target.parentElement.open) {
      event.preventDefault();
      open(current.items[Number(event.target.parentElement.dataset.index)]);
      return;
    }
    if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const item = event.target.parentElement;
    const next = event.key==='ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
    if (next) selectResult(next,true);
    (next?.querySelector('summary') || input).focus();
  });
  // Keep the source position stable when a header edit shifts result IDs.
  const identity = item => JSON.stringify([item.kind,item.file,item.title,item.line]);
  const history = [], future = [];
  let selected, restore, automatic=true, editing=false;
  function navigationButtons() {
    const hidden=!history.length && !future.length;
    for (const [control,stack,label] of [
      [back,history,t('后退','Back')+' (Alt+←)'],[forward,future,t('前进','Forward')+' (Alt+→)']
    ]) {
      control.hidden=hidden;
      control.disabled=!stack.length;
      const dest=stack.at(-1);
      control.title=dest ? label+' · '+(dest.query || t('目录','Contents'))+' · '+kinds[dest.kind] : label;
      control.setAttribute('aria-label',control.title);
    }
  }
  function bookmark() {
    if (restore?.query!==undefined) return restore;
    return {query:current?.query ?? input.value,kind,page,selected,
      scroll:matches.scrollTop,offset:wide.matches?reader.scrollTop:window.scrollY,wide:wide.matches};
  }
  function remember() {
    editing=false;
    if (current && !current.loading) {
      history.push(bookmark());
      if (history.length>24) history.shift();
    }
    future.length=0;
    navigationButtons();
  }
  function follow(term) {
    if (!current) return;
    remember();
    input.value=term;
    kind=/^CONFIG_\w+$/.test(term)?'all':'api';
    search();
    restore={symbol:term};
    input.focus({preventScroll:true});
  }
  function navigate(from,to) {
    if (!from.length) return;
    editing=false;
    to.push(bookmark());
    const previous=from.pop();
    navigationButtons();
    input.value=previous.query;
    kind=previous.kind;
    search(previous.page);
    restore=previous;
  }
  window.addEventListener('keydown',event=>{
    if (event.isComposing || !event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
    const control=event.key==='ArrowLeft' ? back : event.key==='ArrowRight' ? forward : undefined;
    if (!control || control.disabled || control.hidden) return;
    event.preventDefault();
    control.click();
  });

  function highlight(node,text,match) {
    const term = (match || input.value.trim().replace(/\(\s*\)$/,'')).toLowerCase();
    if (!term) {node.append(text);return;}
    const lower = text.toLowerCase();
    let begin = 0;
    for (let count=0;count<64;count++) {
      const index = lower.indexOf(term,begin);
      if (index<0) break;
      node.append(text.slice(begin,index),el('mark','',text.slice(index,index+term.length)));
      begin=index+term.length;
    }
    node.append(text.slice(begin));
  }

  function previewText(item) {
    if (item.kind==='api') return item.preview;
    return item.preview
      .replace(/^([=~^*#"+_-])\1{2,}\s*$/gm,'')
      .replace(/:[\w:]+:\x60([^\x60]+)\x60/g,'$1')
      .replace(/^\s*#{1,6}\s+(.+)$/gm,'$1');
  }

  function referenceText(node,source,item,refs) {
    let start=0;
    for (const match of source.matchAll(/\b[A-Za-z_]\w{1,119}\b/g)) {
      const name=match[0];
      if (!refs.delete(name) || name===input.value.trim()) continue;
      highlight(node,source.slice(start,match.index),item.match);
      const link=button(name,()=>follow(name));
      link.className='api-reference';
      const label=/^CONFIG_\w+$/.test(name) ? t('查构建配置','Look up build setting') : t('查阅接口','Look up API');
      link.title=label+' · '+name;
      node.append(link);
      start=match.index+name.length;
    }
    highlight(node,source.slice(start),item.match);
  }

  // Preserve unsupported blocks, including tagged lines inside code samples.
  function apiSections(comment) {
    const sections=[{tag:'description',lines:[]}];
    for (const line of comment.split('\n')) {
      const tag=line.match(/^\s*[@\\](\w+)\b(.*)$/);
      if (!tag) {
        if (/^\s*(?:[-*+] |[0-9]+\. )/.test(line)) return;
        sections.at(-1).lines.push(line);
        continue;
      }
      const [,name,tail]=tag;
      if (name==='param' || name==='retval') {
        const pair=tail.trim().match(/^(?:\[(in|out|in\s*,\s*out)\]\s*)?(\S+)(.*)$/i);
        if (!pair) return;
        sections.push({tag:name,direction:pair[1],label:pair[2],lines:[pair[3]]});
      } else if (['return','returns','note','warning','see','since','deprecated'].includes(name)) {
        sections.push({tag:name==='returns'?'return':name,lines:[tail]});
      } else return;
    }
    return sections;
  }

  function apiPreview(item) {
    if (!item.declaration || item.clipped) return;
    const sections=apiSections(item.preview.slice(item.declaration+2));
    if (!sections) return;
    const body=el('div','api-body');
    const refs=new Set(item.references);
    const signature=el('pre','declaration');
    referenceText(signature,item.preview.slice(0,item.declaration),item,refs);
    body.append(signature);
    const labels={
      param:t('参数','Parameters'),retval:t('返回值','Return values'),return:t('返回值','Returns'),
      note:t('注意','Note'),warning:t('警告','Warning'),see:t('另请参阅','See also'),
      since:t('起始版本','Since'),deprecated:t('已弃用','Deprecated')
    };
    let last,list;
    for (const {tag,label,direction,lines} of sections) {
      if (tag!==last && labels[tag]) body.append(el('h3','section-'+tag,labels[tag]));
      let block=body;
      if (label) {
        if (tag!==last) {
          list=el('dl','api-fields');
          body.append(list);
        }
        const term=el('dt','');
        highlight(term,label,item.match);
        if (direction) term.append(el('small','direction',direction));
        block=el('dd','');
        list.append(term,block);
      }
      last=tag;
      for (const text of lines.join('\n').trim().split(/\n\s*\n/)) {
        if (!text) continue;
        const paragraph=el('p','');
        referenceText(paragraph,text.replace(/[@\\](a|p|c)\s+(?=\w)/g,'').replace(/\s+/g,' '),item,refs);
        block.append(paragraph);
      }
    }
    return body;
  }

  function previewOf(item) {
    const box=el('div','preview');
    const tools=el('div','preview-tools');
    const jump=button(t('打开原文','Open file')+' ↗',()=>open(item));
    jump.setAttribute('aria-label',jump.textContent+' · '+item.file+' · L'+item.line);
    tools.append(el('strong','preview-title',item.title),jump);
    box.append(tools,el('small','address',item.file+' · L'+item.line));
    if (item.clipped) box.append(el('small','address',t('仅显示匹配片段，打开原文查看完整内容。','Excerpt only. Open the file for the full text.')));
    const formatted=item.kind==='api' && apiPreview(item);
    if (formatted) box.append(formatted);
    else {
      const preview=el('pre','');
      referenceText(preview,previewText(item),item,new Set(item.references));
      box.append(preview);
    }
    return box;
  }

  function selectResult(row,scroll=false) {
    if (scroll) {automatic=false;editing=false;}
    const last=results.querySelector('[open]');
    if (last) {
      last.open=false;
      last.querySelector('.preview')?.remove();
    }
    reader.replaceChildren();
    selected=undefined;
    if (!row || !current) return;
    selected=row.dataset.key;
    row.open=true;
    const box=previewOf(current.items[Number(row.dataset.index)]);
    if (wide.matches) {
      reader.append(box);
      reader.scrollTop=0;
    } else row.append(box);
    if (scroll) {
      // Keep the setting and the first paragraph together on a narrow split.
      if (!wide.matches && !setting.hidden && row===results.firstElementChild) window.scrollTo(0,0);
      else row.querySelector('summary').scrollIntoView({block:wide.matches?'nearest':'start'});
    }
  }
  wide.addEventListener('change',()=>{
    const active=results.querySelector('[open]') || (wide.matches && results.firstElementChild);
    if (active?.matches('.hit')) selectResult(active,true);
  });

  function result(item,index) {
    const row = el('details','hit');
    row.dataset.key=identity(item);
    row.dataset.index=index;
    const head = el('summary','');
    const name = el('strong','');
    highlight(name,item.title,item.match);
    const snippet = el('div','excerpt');
    highlight(snippet,item.snippet,item.match);
    head.append(el('small','kind '+item.kind,kinds[item.kind]),name,snippet,el('small','where',item.file+' · L'+item.line));
    head.addEventListener('click',event=>{
      event.preventDefault();
      if (wide.matches && row.open) {automatic=false;return;}
      selectResult(row.open ? undefined : row,true);
    });
    row.append(head);
    return row;
  }

  function showPage(data) {
    const active=document.activeElement;
    const focus=active.closest('.hit')?.dataset.key;
    const reading=active.closest('.preview');
    const offset=reader.scrollTop;
    const rows=data.items.map(result);
    const previous=restore;
    const key=previous?.selected || (automatic && !reading ? undefined : selected);
    let row=key && rows.find(candidate=>candidate.dataset.key===key);
    if (previous?.symbol && data.items[0]?.title===previous.symbol) {
      row=rows[0];restore=undefined;
    }
    if (!row && wide.matches) row=rows[0];
    results.replaceChildren(...rows);
    selectResult(row);
    if (key && key===selected) {
      if (previous?.wide===wide.matches) {
        matches.scrollTop=previous.scroll;
        if (!wide.matches) window.scrollTo(0,previous.offset);
        else reader.scrollTop=previous.offset;
      } else if (previous) row.querySelector('summary').scrollIntoView({block:'nearest'});
      else reader.scrollTop=offset;
      restore=undefined;
      if (reading) {
        const buttons=[...document.querySelectorAll('.preview button')];
        buttons.find(button=>button.textContent===active.textContent)?.focus({preventScroll:true});
      }
    }
    if (previous && !previous.selected && previous.wide===wide.matches) {
      if (wide.matches) matches.scrollTop=previous.scroll;
      else window.scrollTo(0,previous.offset);
    }
    if (!data.loading) {restore=undefined;automatic=false;}
    if (focus && !reading) rows.find(row=>row.dataset.key===focus)?.querySelector('summary')?.focus({preventScroll:true});
  }

  function display(data) {
    if (data.session!==session || data.query!==input.value || data.kind!==kind || data.page!==page) return;
    current = data;
    displaySetting(data);
    if (openFirst && !data.loading) {
      openFirst = false;
      if (data.items.length) open(data.items[0]);
      else openSetting(data);
    }
    progress.hidden = !data.loading;
    const total = data.counts[kind];
    for (const [key,tab] of filters) tab.textContent = kinds[key]+' '+data.counts[key];
    status.textContent = (data.loading?t('建立索引中','Indexing'):t('已索引','Indexed'))+' · '+
      t(data.files+' 个文件',data.files+' files')+(data.partial?t(' · 部分文件未收录',' · Some files omitted'):'');
    showPage(data);
    if (!total && !data.loading) results.append(el('p','empty',data.setting
      ? t('该分类没有匹配的手册条目。','No manual entries in this category.')
      : t('未找到结果，试试更短的词或切换分类。','No matches. Try a shorter term or another category.')));
    pages.replaceChildren();
    if (total>20) {
      const currentPage = data.start/20;
      const prev = button(t('上一页','Previous'),()=>{remember();search(currentPage-1);});
      const next = button(t('下一页','Next'),()=>{remember();search(currentPage+1);});
      prev.disabled = !data.start;
      next.disabled = data.start+data.items.length>=total;
      pages.append(prev,el('span','',(data.start+1)+'–'+(data.start+data.items.length)+' / '+total),next);
    }
  }
  window.addEventListener('message',({data})=>{
    if (data.type==='query') {
      clearTimeout(timer);
      openFirst=false;
      if (input.value!==data.query || kind!==data.kind || page!==data.page) {
        remember();
        current=undefined;
        clearPage();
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
      history.length=future.length=0;
      editing=false;
      navigationButtons();
      clearPage();
      const version=data.version ? 'Zephyr '+data.version+' · ' : '';
      location.textContent=data.root ? version+data.root : t('未关联本地 Zephyr 源码树，当前只查插件手册。','No local Zephyr checkout. Searching the bundled guide only.');
      location.title=location.textContent;
      status.textContent=t('正在读取手册…','Reading manuals…');
    } else if (data.type==='updating' && data.session===session) {
      displaySetting();
      current=undefined;
      openFirst=false;
      progress.hidden=false;
      status.textContent=t('正在更新文档…','Updating document…');
    } else if (data.type==='results') display(data);
    else if (data.type==='error') {
      openFirst=false;
      current=undefined;
      clearPage();
      progress.hidden=true;
      status.textContent=data.message;
    }
  });
  host.postMessage({type:'ready'});
})();
