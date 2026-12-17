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
  const globalPrompt = t('搜索主题、API、返回码或配置项','Find topics, APIs, return codes or settings');
  const searchScope=el('select','search-scope');
  searchScope.setAttribute('aria-label',t('搜索范围','Search scope'));
  const widen=button(t('在全部手册中查找','Search the entire manual'),widenSearch);
  widen.className='widen-search';
  const reload = button(t('重建索引','Reindex'),()=>host.postMessage({type:'reload'}));
  const status = el('small','status');
  status.setAttribute('role','status');
  const progress = el('progress','');
  progress.setAttribute('aria-label',t('正在建立索引','Indexing'));
  const results = el('section','results');
  const pages = el('footer','');
  const tabs = el('nav','');
  const outline = el('div','outline');
  const fileName = el('strong','');
  const fileCount = el('span','');
  const exitOutline = button(t('返回结果','Back to results'),()=>navigate(history,future));
  outline.append(fileName,fileCount,exitOutline);
  const pageSize=20;
  let within, group, fileIndex, subset, topic, subtopic;
  let topicReader, pendingTopic;
  const location = el('div','context');
  const setting = el('div','manual-setting');
  setting.hidden=true;
  setting.setAttribute('role','status');
  const examples = el('div','examples');
  const kinds = {all:t('全部','All'),doc:t('Zephyr 文档','Zephyr docs'),api:'API',guide:t('插件手册','User guide'),example:t('代码示例','Examples'),error:t('错误码','Error codes'),type:t('类型引用','Type uses'),isr:t('中断标注','ISR tag'),dependency:t('依赖接口','Dependent APIs'),backlink:t('文档引用','API references'),catalog:t('分类浏览','Browse by topic')};
  let kind = 'all', page = 0, timer, current, session, openFirst = false;
  const filters = new Map();
  for (const [key,label] of Object.entries(kinds)) {
    const tab = button(label,()=>{
      if (key===kind && !page && !topic) return;
      remember();
      const restriction=key===kind ? subset : undefined;
      kind=key;
      if (key==='catalog') {
        topic=subtopic=undefined;
        input.value='';
      }
      search(0,restriction);
    });
    if (key==='example') tab.title=t('只查文档和手册中的完整代码块','Search complete code blocks in docs and guides');
    if (key==='backlink') tab.title=t('列出用 @ref、@see 或 @sa 引用此标识符的接口','APIs referencing this identifier via @ref, @see or @sa');
    if (key==='dependency') tab.title=t('仅列出 @kconfig_dep 中明确标注的配置依赖','Only dependencies explicitly listed in @kconfig_dep');
    if (key==='isr') tab.title=t('只看明确标有 @isr_ok 的接口，使用条件见接口文档','APIs tagged @isr_ok. Check each API for conditions.');
    if (key==='type') tab.title=t('在接口签名中查找结构体、枚举、联合体和 _t 名称','Search prototypes for struct, enum, union and _t names');
    if (key==='error') tab.title=t('只看文档明确列出该返回值的接口','Only APIs documenting this exact return code');
    if (key==='catalog') tab.className='catalog-toggle';
    filters.set(key,tab);
    tabs.append(tab);
  }
  for (const term of ['k_mutex_lock','CONFIG_SERIAL',t('消息队列','message queue'),'UML',t('调试','debug')]) {
    examples.append(button(term,()=>{remember();input.value=term;kind='all';search();input.focus();}));
  }
  const wide=window.matchMedia('(min-width: 59em) and (min-height: 450px)');
  const bookLayout=window.matchMedia('(min-width: 75em) and (min-height: 450px)');
  const workspace=el('div','workspace');
  const matches=el('div','matches');
  const reader=el('aside','reader');
  reader.setAttribute('aria-label',t('原文预览','Preview'));
  const back=button('←',()=>navigate(history,future));
  const forward=button('→',()=>navigate(future,history));
  back.hidden=forward.hidden=true;
  const historyName=t('阅读记录','Reading history');
  const historyToggle=button('',()=>openPicker(historyToggle,historyName,historyPrompt,listVisits));
  historyToggle.className='history-toggle';
  historyToggle.hidden=true;
  historyToggle.title=historyName;
  historyToggle.setAttribute('aria-label',historyName);
  historyToggle.setAttribute('aria-haspopup','dialog');
  historyToggle.setAttribute('aria-expanded','false');
  const clock=document.createElementNS('http://www.w3.org/2000/svg','svg');
  clock.setAttribute('viewBox','0 0 20 20');
  clock.setAttribute('aria-hidden','true');
  const hand=document.createElementNS(clock.namespaceURI,'path');
  hand.setAttribute('d','M2 3v5h5 M2.5 8a7.6 7.6 0 1 1 1 6 M10 6v4l3 2');
  clock.append(hand);
  historyToggle.append(clock);
  const barContainer=el('div','bar-container');
  const historyPanel=el('section','history-panel');
  historyPanel.hidden=true;
  historyPanel.setAttribute('role','dialog');
  historyPanel.setAttribute('aria-label',historyName);
  const historyFilter=el('input','history-filter');
  historyFilter.type='search';
  const historyPrompt=t('查关键词、章节、文件或 #序号','Filter by query, section, file or #rank');
  let pickerToggle;
  const historyList=el('div','history-list');
  historyPanel.append(historyFilter,historyList);
  const statusLine=el('div','status-line');
  const walk=el('div','result-walk');
  const prior=button('‹',()=>stepResult(-1));
  const position=button('',()=>stepResult(0));
  const following=button('›',()=>stepResult(1));
  walk.hidden=true;
  walk.setAttribute('role','group');
  walk.setAttribute('aria-label',t('浏览结果','Browse results'));
  position.setAttribute('aria-live','polite');
  const findResult=t('在结果中查找','Find in results');
  const resultToggle=listButton('result-list-toggle',findResult,()=>openList());
  walk.append(prior,position,following,resultToggle);
  walk.addEventListener('keydown',event=>{
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key==='ArrowLeft') prior.click();
    else if (event.key==='ArrowRight') following.click();
    else if (event.key==='Home') stepResult(-1,0);
    else if (event.key==='End' && current) stepResult(1,current.counts[kind]-1);
    else return;
    event.preventDefault();
  });
  const more=button('…',()=>toggleTools(!header.classList.contains('tools-open')));
  more.className='manual-more';
  more.title=t('搜索筛选与阅读工具','Search filters and reading tools');
  more.setAttribute('aria-label',more.title);
  more.setAttribute('aria-expanded','false');
  function toggleTools(open) {
    header.classList.toggle('tools-open',open);
    more.setAttribute('aria-expanded',String(open));
  }
  bar.append(back,forward,historyToggle,searchScope,input,reload,more);
  barContainer.append(bar,historyPanel);
  const clearSubset=button('',()=>{
    if (!current || current.loading || !subset) return;
    const item=selectedItem();
    const original=current.originalRanks[item ? current.items.indexOf(item) : 0] ?? 0;
    changeSubset(undefined,original);
  });
  clearSubset.className='clear-subset';
  clearSubset.hidden=true;
  const editLabel=t('修改筛选','Edit filter');
  const editSubset=button(editLabel,()=>openList(undefined,true));
  editSubset.className='edit-subset';
  editSubset.setAttribute('aria-haspopup','dialog');
  const subsetBar=el('div','subset-bar');
  subsetBar.append(clearSubset,editSubset);
  const directory=el('div','directory-walk');
  const previousChapter=button(t('上一篇','Previous'),()=>stepChapter(-1));
  const nextChapter=button(t('下一篇','Next'),()=>stepChapter(1));
  const directoryName=t('跳到同目录中的文章','Jump to a chapter in this directory');
  const directoryPosition=button('',pickChapter);
  directoryPosition.className='directory-position';
  directoryPosition.title=directoryName;
  directoryPosition.setAttribute('aria-haspopup','dialog');
  directoryPosition.setAttribute('aria-expanded','false');
  directoryPosition.setAttribute('aria-live','polite');
  directory.hidden=true;
  directory.setAttribute('role','group');
  directory.setAttribute('aria-label',t('浏览同一目录','Browse this directory'));
  const swapChapter=button('',()=>{
    const origin=currentDirectory();
    if (origin?.last!==undefined) stepChapter(origin.last-origin.at,swapChapter);
  });
  swapChapter.className='directory-swap';
  directory.append(previousChapter,directoryPosition,nextChapter,swapChapter);
  directory.addEventListener('keydown',event=>{
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key==='ArrowLeft') previousChapter.click();
    else if (event.key==='ArrowRight') nextChapter.click();
    else return;
    event.preventDefault();
  });
  statusLine.append(status,outline,directory,subsetBar,walk);
  const saved=createManualBookmarks({
    el,button,t,
    send(message) {
      if (current) host.postMessage({...message,session,sequence:current.sequence});
    }
  });
  const contents=createManualContents({
    el,button,t,sectionPath,
    send(message) {
      if (current?.catalog) host.postMessage({...message,session,sequence:current.sequence});
    },
    open:(entry,row)=>openBook(entry,row,true)
  });
  const topics=createManualTopics({
    contents,
    el,button,t,choose:chooseTopic,openBook,clearFilter:clearTopicFilter,
    searchAll() {
      filters.get('all').click();
      input.focus();
    }
  });
  header.append(barContainer,tabs,topics.bar,examples,statusLine,progress);
  matches.append(saved.panel,results,pages);
  workspace.append(matches,reader);
  const layout=createManualLayout({workspace,reader,matches,outline,button,el,t});
  const reflow=trackManualPassage(workspace,reader,header,wide);
  matches.dataset.chapters=t('本篇目录','In this article');
  selectTab();
  main.append(header,location,setting,workspace);
  function measureHeader() {
    main.style.setProperty('--header-height',header.offsetHeight+'px');
  }
  new ResizeObserver(measureHeader).observe(header);

  function revealTitle(row) {
    // A new filter or wrapped tab counts can resize the sticky header in
    // the same render, before the resize observer gets its first callback.
    if (!wide.matches) measureHeader();
    row.querySelector('summary').scrollIntoView({block:wide.matches?'nearest':'start'});
  }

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
    pendingTopic=undefined;
    workspace.querySelector('.catalog-directory')?.remove();
    toggleTools(false);
    outline.querySelector('.topic-books')?.remove();
    fileName.hidden=false;
    contents.collapse();
    saved.attach();
    closePicker();
    clearPictures();
    clearSubset.hidden=directory.hidden=true;
    closeMatchList();
    clearPickerPages();
    walk.hidden=true;
    displaySetting();
    comparison=selected=restore=pendingPoint=apiPanel=undefined;
    automatic=true;
    results.replaceChildren();
    reader.replaceChildren();
    pages.replaceChildren();
    matches.scrollTop=0;
    window.scrollTo(0,0);
  }

  function shortFile(file) {
    if (!file) return '';
    const parts=file.split('/');
    const name=parts.at(-1);
    return /^(?:index|readme)(?:\.\w+)?\.(?:rst|md)$/i.test(name) ? parts.slice(-2).join('/') : name;
  }

  function showSearchScope() {
    const choices=[['all',t('全部','All')]];
    if (topicReader || topic) choices.push(['topic',t('本主题','Topic')]);
    if (within) choices.push(['file',group ? t('本组','Group') : t('本篇','Article')]);
    searchScope.hidden=choices.length===1;
    searchScope.replaceChildren(...choices.map(([value,label])=>new Option(label,value)));
    searchScope.value=within && input.value ? 'file' : topic ? 'topic' : 'all';
    describeSearch();
  }
  function describeSearch() {
    const scope=searchScope.value;
    input.placeholder=scope==='file' ? (group ? t('在同组接口中查找','Find in this API group') : t('在本篇中查找','Find in article'))
      : scope==='topic' ? t('在此主题中查找','Search this topic')
      : within || topic ? globalPrompt : input.dataset.prompt;
    input.title=scope==='topic' ? topics.name(topic || topicReader.id,subtopic || topicReader?.filter)
      : scope==='file' ? group || shortFile(within) : '';
    input.setAttribute('aria-label',[input.placeholder,input.title].filter(Boolean).join(' · '));
  }
  function changeSearchScope(scope) {
    if (scope==='all') {
      within=group=topic=subtopic=topicReader=undefined;
      kind='all';
    } else if (scope==='topic' && topicReader) {
      topic=topicReader.id;
      subtopic=topicReader.filter;
      within=group=topicReader=undefined;
      kind='catalog';
    }
  }
  function widenSearch() {
    if (!editing) remember();
    changeSearchScope('all');
    search();
    input.focus({preventScroll:true});
  }
  searchScope.addEventListener('change',()=>{
    describeSearch();
    if (input.value) {
      if (!editing) remember();
      changeSearchScope(searchScope.value);
      search();
    }
    input.focus({preventScroll:true});
  });
  function selectTab() {
    for (const [key,tab] of filters) tab.setAttribute('aria-pressed',String(kind===key));
    for (const key of ['error','type','isr','dependency','backlink']) filters.get(key).hidden=kind!==key;
    matches.classList.toggle('file-list',!!within);
    workspace.classList.toggle('reading-file',!!within && !input.value && !subset);
    matches.classList.toggle('catalog',kind==='catalog');
    const browsing=kind==='catalog';
    main.classList.toggle('browsing',browsing);
    if (browsing && location.parentElement!==statusLine) status.after(location);
    if (!browsing && location.parentElement===statusLine) header.after(location);
    topics.bar.hidden=!browsing;
    tabs.hidden=!!within || browsing;
    examples.hidden=!!within || browsing || !!input.value;
    outline.hidden=!within;
    status.hidden=!!within;
    fileName.textContent=group || shortFile(within);
    fileName.title=group ? within+' · '+group : within || '';
    if (!current) fileCount.textContent='';
    input.dataset.prompt=kind==='backlink' ? t('区分大小写的 API 名，可加关键词','Exact API name and optional keywords')
      : kind==='dependency' ? t('配置名或接口关键词，如 CONFIG_RTC_ALARM','Option or API, e.g. CONFIG_RTC_ALARM')
      : kind==='isr' ? t('筛选带 @isr_ok 标注的接口，如 k_sem','Filter APIs tagged @isr_ok, e.g. k_sem')
      : kind==='type' ? t('类型名，可加关键词，如 k_mutex wait','Type and optional keywords, e.g. k_mutex wait')
      : kind==='error' ? t('输入错误码，可加关键词，如 -EAGAIN mutex','Error code and optional terms, e.g. -EAGAIN mutex')
      : kind==='example' ? t('在示例中查找','Find in examples') : globalPrompt;
    showSearchScope();
  }
  function search(next=0,restriction) {
    subset=restriction;
    clearTimeout(timer);
    openFirst = false;
    if (kind!=='catalog') topic=subtopic=undefined;
    if (topicReader) {
      // In-article links can lead to another book on the same topic page.
      // Leave the prior visit intact so Back restores its exact selection.
      const offset=topicReader.entries.findIndex(entry=>entry.file===within);
      topicReader=offset<0 ? undefined : {...topicReader,at:topicReader.start+offset};
    }
    page = next;
    current = undefined;
    selectTab();
    clearPage();
    host.postMessage({type:'search',query:input.value,kind,page,within,group,subset,topic,subtopic});
  }
  function open(item) {
    if (current?.items.includes(item)) host.postMessage({type:'open', id:item.id,session,sequence:current.sequence,at:item.point?.at});
  }
  function readFirst() {
    const row=(within && !input.value && results.querySelector('.hit[open]')) || results.querySelector('.hit');
    if (row) readResult(row);
    else focusAlternative();
  }
  function focusAlternative() {
    const suggestion=results.querySelector('.manual-suggestions button');
    (suggestion || (results.contains(widen) ? widen : setting.querySelector('button')))?.focus();
  }
  function showSuggestions(data) {
    const title=data.suggestions.length===1
      ? t('你要查的是这个接口吗？','Did you mean this API?')
      : t('你要查的是这些接口吗？','Did you mean one of these APIs?');
    const panel=el('div','manual-suggestions');
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label',title);
    panel.append(el('strong','',title));
    for (const symbol of data.suggestions) {
      const choice=button(symbol,()=>{
        if (current!==data || input.value!==data.query) return;
        remember();
        input.value=symbol;
        showIndex(0,true);
      });
      panel.append(choice);
    }
    results.append(panel);
  }
  function readResult(row) {
    if (!row.open) selectResult(row,true);
    const box=document.querySelector('.preview');
    if (!box) return;
    box.tabIndex=-1;
    box.focus({preventScroll:true});
    if (!wide.matches) revealTitle(row);
    revealReturn(box);
  }
  function revealReturn(box) {
    // A narrow definition list stacks the code above its explanation.
    // Keep both in view, even when the preceding warning cannot fit.
    const code=box.querySelector('.matched-return');
    const match=code || box.querySelector('.api-body [data-return-target]');
    if (!match) return;
    const viewport=wide.matches ? reader.getBoundingClientRect() : undefined;
    const bar=wide.matches ? box.querySelector('.preview-tools') : box.parentElement.querySelector('summary');
    const top=viewport?.top ?? (parseFloat(getComputedStyle(bar).top) || 0);
    const inset=top+bar.offsetHeight+8;
    const limit=(viewport?.bottom ?? innerHeight)-8;
    const start=match.getBoundingClientRect().top;
    const end=(code?.nextElementSibling || match).getBoundingClientRect().bottom;
    if (start>=inset && end<=limit) return;
    const note=box.querySelector('.isr-condition')?.getBoundingClientRect().top;
    const room=limit-inset;
    const target=note<start && end-note<=room ? note : start-Math.max(0,room-(end-start))/2;
    (wide.matches ? reader : window).scrollBy(0,target-inset);
  }
  input.addEventListener('blur',()=>{openFirst=false;editing=false;});
  input.addEventListener('input',event=>{
    pendingTopic=undefined;
    // A typing session, including IME composition, is one navigation.
    if (!editing) {
      if (within && searchScope.value!=='file') remember();
      else rememberSearch();
    }
    if (input.value && !searchScope.hidden) changeSearchScope(searchScope.value);
    if (kind==='catalog' && !topic && input.value) kind='all';
    walk.hidden=true;
    editing=true;
    clearSubset.hidden=true;
    openFirst = false;
    current = undefined;
    displaySetting();
    clearTimeout(timer);
    if (!event.isComposing) timer=setTimeout(()=>{
      if (within && !input.value) showIndex(fileIndex ?? 0);
      else search();
    },65);
  });
  input.addEventListener('keydown',event=>{
    if (event.isComposing) return;
    if (event.key==='Enter') {
      editing=false;
      if (current?.catalog) return results.querySelector('.catalog-book')?.click();
      if (current?.loading) openFirst=true;
      else if (current) readFirst();
      else {
        search();
        openFirst = true;
      }
    }
    if (event.key==='ArrowDown' && current) {
      event.preventDefault();
      if (current.catalog) return results.querySelector('.catalog-book')?.focus();
      layout.showOutline();
      const first=(within && results.querySelector('[open] summary')) || results.querySelector('summary');
      if (first) {first.focus();selectResult(first.parentElement,true);}
      else focusAlternative();
    }
  });
  results.addEventListener('keydown',event=>{
    if (!event.target.matches('summary') || !current) return;
    if (event.key==='Enter') {
      if (!wide.matches && event.target.matches('.hit[open] > .api-summary')) return;
      event.preventDefault();
      readResult(event.target.parentElement);
      return;
    }
    if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const item = event.target.parentElement;
    const next = event.key==='ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
    if (next) {
      selectResult(next,true);
      next.querySelector('summary').focus({preventScroll:true});
      return;
    }
    const down=event.key==='ArrowDown';
    const index=current.start+(down ? current.items.length : -1);
    if (!current.loading && index>=0 && index<current.counts[kind]) {
      rememberSearch();
      showIndex(index,true,subset);
    } else if (!down) input.focus();
  });
  // Keep the source position stable when a header edit shifts result IDs.
  const identity = item => JSON.stringify([item.kind,item.file,item.title,item.point?.firstLine ?? item.line]);
  const history = [], future = [];
  let choices=[];
  let selected, restore, automatic=true, editing=false;
  function navigationButtons() {
    closePicker();
    historyToggle.hidden=history.length+future.length<2;
    const hidden=!history.length && !future.length;
    for (const [control,stack,label] of [
      [back,history,t('后退','Back')+' (Alt+←)'],[forward,future,t('前进','Forward')+' (Alt+→)']
    ]) {
      control.hidden=hidden;
      control.disabled=!stack.length;
      const dest=stack.at(-1);
      const topic=dest?.kind==='catalog' ? dest.title : dest?.within && [dest.title,shortFile(dest.file),dest.line].filter(Boolean).join(' · ');
      control.title=dest ? label+' · '+(topic || dest.query || t('目录','Contents'))+' · '+kinds[dest.kind] : label;
      control.setAttribute('aria-label',control.title);
    }
    exitOutline.textContent=history.at(-1)?.kind==='catalog' ? t('返回分类','Back to topics') : history.at(-1)?.within ? t('返回上一页','Previous view') : t('返回结果','Back to results');
    exitOutline.title=back.title;
  }
  function selectedItem() {
    return current?.items.find(item=>identity(item)===selected);
  }
  function bookmark() {
    if (restore?.query!==undefined) return restore;
    const item=selectedItem();
    const point=item?.linkRef || item?.typeRef || item?.point;
    const line=item ? 'L'+item.line+(point ? ':'+(point.column+1) : '') : undefined;
    const rank=item ? (current.start || 0)+current.items.indexOf(item)+1 : undefined;
    const parents=item?.parents?.map(parent=>parent.title).join(' › ');
    return {origin:current?.origin,query:current?.query ?? input.value,kind,page,within,group,subset,topic,subtopic,topicReader,fileIndex,selected,section:comparisonView(),
      title:current?.catalog ? topics.name(topic,subtopic) : item?.title,file:item?.file ?? within,line,rank,parents,at:item?.point?.at,narrow:item?.narrow,inSection:item?.inSection,api:apiPanel?.position(),
      contents:contents.snapshot(),rail:results.querySelector('.catalog-rail')?.scrollTop,scroll:matches.scrollTop,offset:wide.matches?reader.scrollTop:window.scrollY,wide:wide.matches};
  }
  // Both pickers are local. Only the final choice needs a worker request.
  function closePicker() {
    if (!pickerToggle) return;
    historyPanel.hidden=true;
    pickerToggle.setAttribute('aria-expanded','false');
    pickerToggle=undefined;
    historyList.replaceChildren();
    choices=[];
    historyFilter.value='';
  }
  function openPicker(toggle,name,prompt,rows) {
    if (pickerToggle===toggle) return closePicker();
    closePicker();
    pickerToggle=toggle;
    toggle.setAttribute('aria-expanded','true');
    const chapters=toggle===directoryPosition;
    if (chapters && more.offsetWidth) toggleTools(true);
    (chapters ? statusLine : barContainer).append(historyPanel);
    historyPanel.classList.toggle('chapter-picker',chapters);
    historyPanel.setAttribute('aria-label',name);
    historyFilter.placeholder=prompt;
    historyFilter.setAttribute('aria-label',prompt);
    historyPanel.hidden=false;
    choices=rows();
    filterChoices();
    historyFilter.focus({preventScroll:true});
  }
  function listVisits() {
    const visits=[];
    // A visit is immutable while the picker is open. Prepare labels and
    // buttons once. Filtering reuses these without querying the worker.
    for (const [from,to,arrow,direction] of [
      [history,future,'←',t('后退','Back')],[future,history,'→',t('前进','Forward')]
    ]) {
      for (let distance=1;distance<=from.length;distance++) {
        const visit=from.at(-distance);
        const name=visit.query || t('目录','Contents');
        const title=visit.title && visit.title!==name ? name+' · '+visit.title : name;
        const rank=visit.rank && '#'+visit.rank;
        const fields=[rank,visit.line,kinds[visit.kind],visit.subset,visit.narrow?.filter];
        const detail=[...fields,visit.file?.split(/[\\/]/).pop()].filter(Boolean).join(' · ');
        const label=[direction+' '+title,visit.parents,...fields,visit.file].filter(Boolean).join(' · ');
        const choice=button('',()=>{
          if (!historyList.contains(choice) || from.at(-distance)!==visit) return;
          navigate(from,to,distance);
          historyToggle.focus({preventScroll:true});
        });
        choice.title=label;
        choice.setAttribute('aria-label',label);
        choice.append(el('span','',arrow),el('strong','',title));
        if (visit.parents) choice.append(sectionPath(visit.parents));
        choice.append(el('small','',detail));
        visits.push({choice,rank,search:label.toLowerCase()});
      }
    }
    return visits;
  }
  function filterChoices() {
    if (historyPanel.hidden) return;
    const words=historyFilter.value.trim().toLowerCase().split(/\s+/);
    const visible=choices.filter(({search,rank})=>words.every(word=>
      /^#\d+$/.test(word) ? rank===word : search.includes(word)));
    historyList.replaceChildren(...visible.map(row=>row.choice));
    if (!historyList.childElementCount) historyList.append(el('small','empty',pickerToggle===directoryPosition
      ? t('没有匹配的文章','No matching chapters') : t('没有匹配的记录','No matching visits')));
    historyList.scrollTop=0;
  }
  historyFilter.addEventListener('input',filterChoices);
  historyPanel.addEventListener('keydown',event=>{
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const row=event.target.closest('button');
    if (event.key==='Escape') {
      const toggle=pickerToggle;
      closePicker();
      toggle?.focus({preventScroll:true});
    } else if (event.key==='Enter' && !row) historyList.querySelector('button')?.click();
    else if (row && event.key==='Home') historyList.firstElementChild.focus();
    else if (row && event.key==='End') historyList.lastElementChild.focus();
    else if (event.key==='ArrowDown') (row ? row.nextElementSibling : historyList.querySelector('button'))?.focus();
    else if (event.key==='ArrowUp') (row?.previousElementSibling || historyFilter).focus();
    else return;
    event.preventDefault();
  });
  for (const type of ['focusin','pointerdown']) document.addEventListener(type,event=>{
    if (pickerToggle && !historyPanel.contains(event.target) && !pickerToggle.contains(event.target)) closePicker();
  });
  function remember(origin,visit) {
    editing=false;
    if (visit || (current && (!current.loading || current.catalog))) {
      history.push({...(visit || bookmark()),origin});
      if (history.length>24) history.shift();
    }
    future.length=0;
    navigationButtons();
  }
  function rememberSearch() {
    // Filtering and paging through the same file are a single visit. One
    // Back always restores the original global query, selection and scroll.
    if (!within) return remember();
    future.length=0;
    navigationButtons();
  }
  function showIndex(index,focus=false,restriction) {
    search(Math.floor(index/pageSize),restriction);
    restore={index,focus};
  }
  // Result navigation stays within the current query. In particular, paging
  // through examples must not fill Back with intermediate result pages.
  function updateWalk(row) {
    const total=current?.counts[kind];
    walk.hidden=!current || current.loading || !(total>1) || !current.items.length;
    if (walk.hidden) return;
    const index=row ? current.start+Number(row.dataset.index) : undefined;
    const name=kind==='example' ? t('示例','Example') : within && !input.value
      ? (kind==='api' ? t('接口','API') : t('章节','Section')) : t('结果','Result');
    position.textContent=name+' '+(row ? index+1 : '–')+' / '+total;
    position.title=row ? t('定位当前项','Locate current item') : t('预览本页首项','Preview first item on this page');
    prior.disabled=row ? index===0 : !current.start;
    following.disabled=index===total-1;
    for (const [control,offset,label] of [[prior,-1,t('上一项','Previous item')],[following,1,t('下一项','Next item')]]) {
      const adjacent=current.items[row ? index-current.start+offset : offset===1 ? 0 : -1];
      control.title=label+(adjacent ? ' · '+adjacent.title+' · L'+adjacent.line : '');
      control.setAttribute('aria-label',control.title);
    }
  }
  function stepResult(delta,target) {
    if (!current || current.loading || walk.hidden) return;
    const item=selectedItem();
    const index=target ?? current.start+(item ? current.items.indexOf(item)+delta : Math.min(0,delta));
    if (index<0 || index>=current.counts[kind]) return;
    const inSection=kind==='example' && Boolean(pendingPoint?.inSection ?? item?.inSection);
    const control=target!==undefined && !delta ? resultToggle : delta<0 ? prior : delta>0 ? following : position;
    const row=results.children[index-current.start];
    if (!row) {
      showIndex(index,false,subset);
      restore.walk={control,inSection};
      return;
    }
    if (!row.open) selectResult(row,true);
    else revealTitle(row);
    finishWalk(control,inSection);
  }
  function finishWalk(control,inSection) {
    const item=selectedItem();
    if (!item) return;
    if (more.offsetWidth) {
      toggleTools(true);
      measureHeader();
    }
    (control.disabled ? position : control).focus({preventScroll:true});
    if (kind==='example' && Boolean(item.inSection)!==inSection)
      changeContext(item,inSection);
    else if (item.matchedReturnCode || item.focusReturns) revealReturn(document.querySelector('.preview'));
    else if (document.querySelector('.preview .current-hit,.is-current-example')) revealPoint();
    else if (wide.matches) reader.scrollTop=0;
  }
  function browse(item,peers,parent,origin) {
    if (!current?.items.includes(item) || current.loading) return;
    remember(origin);
    within=parent?.file ?? item.file;
    group=peers?.id;
    kind=peers ? 'api' : item.kind;
    input.value='';
    showIndex((parent || peers || item.outline).index,Boolean(parent));
    if (!parent) input.focus({preventScroll:true});
  }
  function lookup(item,filter,label) {
    if (current?.loading || !current?.items.includes(item)) return;
    remember();
    within=group=undefined;
    input.value=label;
    kind=filter;
    showIndex(0);
    input.focus({preventScroll:true});
  }
  function follow(term) {
    if (!current) return;
    remember();
    within=group=undefined;
    input.value=term;
    kind=/^CONFIG_\w+$/.test(term)?'all':'api';
    search();
    restore={symbol:term};
    input.focus({preventScroll:true});
  }
  function navigate(from,to,distance=1) {
    if (distance<1 || distance>from.length) return;
    editing=false;
    to.push(bookmark());
    // Move past intermediate visits without fetching or rendering them.
    for (let step=1;step<distance;step++) to.push(from.pop());
    const previous=from.pop();
    navigationButtons();
    input.value=previous.query;
    kind=previous.kind;
    within=previous.within;
    group=previous.group;
    fileIndex=previous.fileIndex;
    topic=previous.topic;
    subtopic=previous.subtopic;
    topicReader=previous.topicReader;
    search(previous.page,previous.subset);
    restore=previous;
  }
  window.addEventListener('keydown',event=>{
    if (lightbox.open || matchDialog.open || event.isComposing || event.defaultPrevented || event.ctrlKey || event.metaKey) return;
    if (event.key==='Escape' && event.target!==input && more.offsetWidth && header.classList.contains('tools-open')) {
      event.preventDefault();
      toggleTools(false);
      more.focus({preventScroll:true});
      return;
    }
    if (event.key==='/' && !event.altKey && !document.activeElement?.closest('input,textarea,select,[contenteditable]')) {
      event.preventDefault();
      input.focus({preventScroll:true});
      input.select();
      return;
    }
    if (event.key==='F3' && !event.altKey) {
      const focus=event.target instanceof Element ? event.target : document.activeElement;
      if (!historyPanel.hidden || focus?.isContentEditable || focus?.closest('input,textarea,select,[role="textbox"]')) return;
      if (stepPoint(selectedItem(),event.shiftKey?-1:1,true)) event.preventDefault();
      return;
    }
    if (event.shiftKey) return;
    if (event.key==='Escape' && topic && !event.altKey) {
      event.preventDefault();
      remember();
      if (input.value) input.value='';
      else if (subtopic) subtopic=undefined;
      else topic=undefined;
      search();
      input.focus({preventScroll:true});
      return;
    }
    if (event.key==='Escape' && within && !event.altKey) {
      event.preventDefault();
      if (input.value) {
        input.value='';
        rememberSearch();
        showIndex(fileIndex ?? 0);
      } else exitOutline.click();
      input.focus({preventScroll:true});
      return;
    }
    if (!event.altKey) return;
    const control=event.key==='ArrowLeft' ? back : event.key==='ArrowRight' ? forward : undefined;
    if (!control || control.disabled || control.hidden) return;
    event.preventDefault();
    control.click();
  });

  function highlight(node,text,match) {
    const symbol=match || input.value.trim().replace(/\(\s*\)$/,'');
    const term=kind==='backlink' ? symbol : symbol.toLowerCase();
    if (!term) {node.append(text);return;}
    const lower=kind==='backlink' ? text : text.toLowerCase();
    let begin = 0;
    for (let count=0;count<64;count++) {
      let index = lower.indexOf(term,begin);
      if (kind==='type' || kind==='backlink') {
        while (index>=0 && (/\w/.test(lower[index-1] || '') || /\w/.test(lower[index+term.length] || '')))
          index=lower.indexOf(term,index+term.length);
      }
      if (index<0) break;
      node.append(text.slice(begin,index),el('mark','',text.slice(index,index+term.length)));
      begin=index+term.length;
    }
    node.append(text.slice(begin));
  }

  function previewText(text) {
    return text
      .replace(/^([=~^*#"+_-])\1{2,}\s*$/gm,'')
      .replace(/:[\w:]+:\x60([^\x60]+)\x60/g,'$1')
      .replace(/^\s*#{1,6}\s+(.+)$/gm,'$1');
  }

  function renderPassage(preview,item,raw,offset,refs,literal,inline) {
    const format=text=>{
      if (literal) return text;
      const source=previewText(text);
      if (!item.examples || !item.file.endsWith('.rst')) return source;
      return source.replace(/([a-zA-Z0-9,])\n(?=[a-zA-Z])/g,'$1 ');
    };
    const append=text=>referenceText(preview,text,item,refs,inline);
    if (!(offset>=0 && offset<raw.length)) return append(format(raw));
    // Mark the position before stripping RST roles and Markdown headings.
    // If the search itself matched markup, retain the original spelling.
    const token=raw.slice(offset,offset+item.match.length);
    const tagged=format(raw.slice(0,offset).replaceAll('\0','\ufffd')+'\0'+raw.slice(offset));
    let at=tagged.indexOf('\0'), source=tagged.replace('\0','');
    if (at<0 || source.slice(at,at+token.length)!==token) {
      source=raw;
      at=offset;
    }
    const link=[...source.matchAll(/\b[A-Za-z_]\w{1,119}\b/g)].find(hit=>
      hit.index<=at && hit.index+hit[0].length>=at+token.length &&
      (inline?.has(hit[0]) || (refs.has(hit[0]) && hit[0]!==input.value.trim())));
    const left=link?.index ?? at, right=left+(link?.[0] || token).length;
    append(source.slice(0,left));
    const mark=el('mark','current-hit');
    if (link) {
      const control=inline?.get(link[0])?.() ?? referenceButton(link[0]);
      control.replaceChildren(source.slice(left,at),mark,source.slice(at+token.length,right));
      preview.append(control);
      if (!inline?.has(link[0])) refs.delete(link[0]);
    } else preview.append(mark);
    mark.textContent=token;
    append(source.slice(right));
  }

  function referenceButton(name) {
    const link=button(name,()=>follow(name));
    link.className='api-reference';
    const label=/^CONFIG_\w+$/.test(name) ? t('查构建配置','Look up build setting') : t('查阅接口','Look up API');
    link.title=label+' · '+name;
    return link;
  }

  function referenceText(node,source,item,refs,inline) {
    let start=0;
    for (const match of source.matchAll(/\b[A-Za-z_]\w{1,119}\b/g)) {
      const name=match[0];
      const local=inline?.get(name);
      if (!local && (!refs.delete(name) || name===input.value.trim())) continue;
      highlight(node,source.slice(start,match.index),item.match);
      node.append(local ? local() : referenceButton(name));
      start=match.index+name.length;
    }
    highlight(node,source.slice(start),item.match);
  }

  // Preserve unsupported blocks, including tagged lines inside code samples.
  function apiSections(comment,item) {
    const sections=[{tag:'description',lines:[]}];
    for (const line of comment.split('\n')) {
      const tag=line.match(/^\s*[@\\](\w+)\b(.*)$/);
      if (!tag) {
        if (/^\s*(?:[-*+] |[0-9]+\. )/.test(line)) return;
        sections.at(-1).lines.push(line);
        continue;
      }
      const [,raw,tail]=tag;
      // A complete example on its own line is common in macro descriptions.
      // Never scan its contents for real fields. Multiline blocks and
      // searches for the delimiters keep the original source fallback.
      if (raw==='code' && sections.at(-1).tag==='description') {
        const code=tail.match(/^\s+(.+?)\s+[@\\]endcode\s*$/);
        if (!code || /[@\\](?:end)?code\b/.test(code[1]) ||
            (item.match && /^(?:[@\\])?(?:end)?code$/i.test(item.match))) return;
        sections.push({tag:'code',lines:[code[1]]},{tag:'description',lines:[]});
        continue;
      }
      const name=/^returns?$/.test(raw) && /^\s+(-E[A-Z][A-Z0-9_]+|-?\d+|NULL|true|false)(?=\s|$)/.test(tail)
        ? 'retval' : raw;
      if (name==='kconfig_dep' && /^\{\s*CONFIG_\w+(?:\s*,\s*CONFIG_\w+)*\s*\}\s*$/.test(tail) &&
          tail.match(/CONFIG_\w+/g).every(key=>item.dependencies?.some(dep=>dep.name===key))) continue;
      if (item.isr && name==='isr_ok' && !tail.trim()) continue;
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
    const sections=apiSections(item.preview.slice(item.declaration+2),item);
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
      if (tag==='code') {
        const sample=el('pre','api-example');
        highlight(sample,lines[0],item.match);
        body.append(sample);
        continue;
      }
      if (tag!==last && labels[tag]) {
        const heading=el('h3','section-'+tag,labels[tag]);
        if (item.focusReturns && (tag==='return' || tag==='retval')) heading.dataset.returnTarget='';
        body.append(heading);
      }
      let block=body;
      if (label) {
        if (tag!==last) {
          list=el('dl','api-fields');
          body.append(list);
        }
        const term=el('dt','');
        if (tag==='retval' && label===(item.matchedReturnCode || item.error?.code))
          term.classList.add('matched-return');
        if (tag==='retval' && item.errorCodes?.includes(label) && item.error?.code!==label && !current.loading) {
          const find=button(label,()=>lookup(item,'error',label));
          find.className='api-reference find-error';
          find.title=t('查看哪些接口会返回','Find APIs returning')+' '+label;
          term.append(find);
        } else highlight(term,label,item.match);
        if (direction) term.append(el('small','direction',direction));
        block=el('dd','');
        list.append(term,block);
        if (!lines.join('').trim()) block.append(el('small','missing-field',
          t('此项暂无中文说明，请核对头文件。','No description provided. Check the header.')));
      }
      last=tag;
      for (const text of lines.join('\n').trim().split(/\n\s*\n/)) {
        if (!text) continue;
        const paragraph=el('p','');
        if ((tag==='note' || tag==='warning') && /\b(?:ISRs?|interrupts?)\b|中断/i.test(text))
          paragraph.classList.add('isr-condition');
        referenceText(paragraph,text.replace(/[@\\](a|p|c)\s+(?=\w)/g,'').replace(/\s+/g,' '),item,refs);
        block.append(paragraph);
      }
    }
    return body;
  }

  // Keep only the visible preview's settings. History stores position, never
  // values, so Back and rebuild always resolve against the selected target.
  let comparison;
  function comparisonView() {
    if (!comparison) return;
    return {key:identity(comparison.item),top:comparison.body.scrollTop};
  }

  function sectionControl(item,previous) {
    const box=el('section','section-settings');
    const body=el('div','setting-list');
    body.hidden=true;
    body.setAttribute('role','region');
    body.setAttribute('aria-label',t('本节的构建配置','Build settings for this section'));
    const label=(item.clipped?t('片段配置','Excerpt settings'):t('本节配置','Section settings'))+' · '+item.settings.length;
    const toggle=button(label,()=>setOpen(body.hidden));
    toggle.setAttribute('aria-expanded','false');
    toggle.disabled=current.loading;
    toggle.title=t('对照当前构建中这些选项的值','Compare these settings in the current build');
    box.append(toggle,body);
    box.addEventListener('keydown',event=>{
      if (event.key!=='Escape' || body.hidden || event.isComposing) return;
      event.preventDefault();
      setOpen(false);
      toggle.focus({preventScroll:true});
    });
    function setOpen(open) {
      if (!current?.items.includes(item)) return;
      body.hidden=!open;
      toggle.setAttribute('aria-expanded',String(open));
      comparison=open ? {item,body,restore:previous} : undefined;
      previous=undefined;
      body.textContent=open ? t('正在读取配置…','Reading settings…') : '';
      if (!current.loading) host.postMessage({type:'compareSettings',session,sequence:current.sequence,id:open?item.id:null,at:item.point?.at,inSection:item.inSection});
    }
    if (previous?.key===identity(item)) setOpen(true);
    return box;
  }

  function displayComparison(data) {
    if (!comparison || !current || data.session!==session || data.sequence!==current.sequence ||
        data.id!==comparison.item.id || !current.items.includes(comparison.item)) return;
    const view=comparison;
    const {body,restore:position}=view;
    view.restore=undefined;
    if (!data.rows) {
      body.textContent=t('无匹配的构建配置。请核对应用和开发板。','No matching build configuration. Check the application and board.');
      return;
    }
    const names={absent:t('未记录','Not listed'),ambiguous:t('需核对','Check entry'),
      hidden:t('值已隐藏','Value hidden'),set:t('已设置','Set')};
    const target=[data.app,data.board].filter(Boolean).join(' · ');
    const list=el('div','settings-table');
    for (const [index,row] of data.rows.entries()) {
      const entry=el('div','setting-entry');
      const isQuery=input.value.trim()===row.name && kind==='all';
      const name=isQuery ? el('strong','',row.name) : button(row.name,()=>{
        if (comparison===view) follow(row.name);
      });
      if (!isQuery) name.title=t('查阅配置项','Look up setting')+' · '+row.name;
      const state=el('span','setting-value',names[row.state] || row.value);
      if (row.value==='y' || row.value==='n') {
        state.dataset.enabled=String(row.value==='y');
        state.textContent=row.value==='y' ? t('已启用 · y','Enabled · y') : t('已关闭 · n','Disabled · n');
      }
      entry.append(name,state);
      if (row.line) {
        const line=button('L'+row.line+' ↗',()=>{
          if (comparison===view && current?.sequence===data.sequence)
            host.postMessage({type:'openSetting',session,sequence:data.sequence,id:data.id,index});
        });
        line.title=t('打开生成的配置','Open generated configuration')+' · '+row.name+' · L'+row.line;
        line.setAttribute('aria-label',line.title);
        entry.append(line);
      }
      list.append(entry);
    }
    if (!setting.hidden) body.replaceChildren(list);
    else body.replaceChildren(el('small','',[t('当前构建','Current build'),target,'.config'].filter(Boolean).join(' · ')),list);
    if (position) {
      body.scrollTop=position.top;
      if (position.wide===wide.matches) {
        if (wide.matches) reader.scrollTop=position.offset;
        else window.scrollTo(0,position.offset);
      }
    }
  }

  let pendingPoint;
  function changeContext(item,inSection) {
    requestPoint(item,item.narrow?.at ?? item.point?.at ?? 0,undefined,inSection,item.narrow?.filter);
  }
  function requestPoint(item,at,position,inSection=item.inSection,filter) {
    if (!current || current.loading || !current.items.includes(item) ||
        at<0 || at>=(item.point?.total ?? (kind==='example' || item.expandable ? 1 : 0))) return;
    const {id}=item;
    if (pendingList?.action==='column') closeMatchList();
    pendingPoint={id,at,position,inSection,filter};
    const keepScope=!!item.markScope && item.narrow?.filter===filter;
    host.postMessage({type:'occurrence',session,sequence:current.sequence,id,at,inSection,filter,windowId:item.windowId,keepScope});
  }

  function revealPoint() {
    revealMark(document.querySelector('.preview .current-hit') || document.querySelector('.is-current-example'));
  }

  function revealMark(mark) {
    if (!mark) return;
    // In a narrow split the expanded result can start below a long
    // summary. Use the toolbar's pinned position after scrolling.
    const tools=document.querySelector('.preview-tools');
    const viewport=wide.matches ? reader.getBoundingClientRect() : undefined;
    const inset=parseFloat(getComputedStyle(tools).top) || 0;
    const top=(viewport?.top ?? 0)+inset+tools.offsetHeight;
    const bottom=viewport?.bottom ?? innerHeight;
    const bounds=mark.getBoundingClientRect();
    if (bounds.top<top || bounds.bottom>bottom) {
      const area=wide.matches ? reader : window;
      area.scrollBy(0,bounds.top-(top+bottom)/2);
    }
  }

  const matchDialog=el('dialog','match-dialog');
  const matchHeading=el('strong','');
  const matchHeader=el('div','match-header');
  const matchRows=el('div','match-rows');
  const companions=el('div','example-companions');
  const terms=el('div','filter-terms');
  function previewFilter(filter) {
    if (!listScope) return;
    listScope.peek=undefined;
    matchFilter.value=filter;
    matchFilter.focus({preventScroll:true});
    requestMatches(0,true);
  }
  function showTerms(filter) {
    terms.replaceChildren();
    const words=filter.split(/\s+/);
    if (words.length<2) return;
    for (const [index,word] of words.entries()) {
      const remove=button('',()=>previewFilter(words.filter((_,i)=>i!==index).join(' ')));
      remove.title=t('移除筛选条件','Remove filter term')+' · '+word;
      remove.setAttribute('aria-label',remove.title);
      remove.append(el('code','',word),el('span','','×'));
      terms.append(remove);
    }
  }
  function changeSubset(filter,rank) {
    const previous=rank!==undefined && selectedItem() && bookmark();
    closeMatchList();
    rememberSearch();
    showIndex(rank ?? 0,true,filter);
    // The results list has changed, so reveal the new title instead of
    // replaying old scroll offsets. Keep the reading state on a surviving hit.
    if (previous) {
      const {selected,at,narrow,inSection,api,section}=previous;
      Object.assign(restore,{selected,at,narrow,inSection,api,section});
    }
  }
  const applySubset=button('',()=>{
    if (!listScope || pendingList || applySubset.hidden) return;
    if (listScope.item) {
      const {item}=listScope;
      closeMatchList();
      requestPoint(item,lastMatches.filter ? lastMatches.retained ?? 0 : item.point.at,
        undefined,item.inSection,lastMatches.filter || undefined);
    } else changeSubset(lastMatches.filter || undefined,lastMatches.retained);
  });
  applySubset.hidden=true;
  applySubset.className='apply-subset';
  const matchPages=el('div','match-pages');
  const matchSearch=el('div','match-search');
  const matchFilter=el('input','match-filter');
  const matchCount=el('small','');
  matchCount.setAttribute('role','status');
  matchFilter.type='search';
  matchFilter.maxLength=120;

  const currentLine=button('',()=>{
    if (!listScope?.item) return;
    previewFilter(currentLine.value);
  });
  currentLine.className='match-current-line';
  function syncLineFilter() {
    syncScopes();
    syncColumns(matchFilter.value);
    const item=listScope?.item;
    currentLine.hidden=!item;
    if (!item) return;
    const line='L'+item.line;
    const words=matchFilter.value.trim().split(/\s+/).filter(Boolean);
    const kept=words.filter(word=>word.toUpperCase()!==line);
    const pressed=kept.length!==words.length;
    currentLine.value=(pressed ? kept : [line,...words]).join(' ');
    currentLine.disabled=currentLine.value.length>matchFilter.maxLength;
    currentLine.textContent=line;
    currentLine.title=t('仅看当前命中行','Filter to current hit line')+' · '+line;
    currentLine.setAttribute('aria-label',currentLine.title);
    currentLine.setAttribute('aria-pressed',String(pressed));
  }
  matchSearch.append(matchFilter,currentLine,matchCount);
  const scopes=el('div','match-scopes');
  scopes.hidden=true;
  function scopeButton(key,label) {
    const control=button('',()=>previewFilter(control.value));
    control.dataset.scope=key;
    control.title=label;
    scopes.append(control);
  }
  scopeButton('@example',t('示例内','In examples'));
  scopeButton('@outside',t('示例外','Outside examples'));
  scopeButton('@table',t('表格内','In tables'));
  const columnSelect=el('select','match-column');
  const columnBar=el('div','match-columns');
  columnBar.setAttribute('role','group');
  const columnLabel=t('筛选表格列','Filter table column');
  for (const control of [columnSelect,columnBar]) {
    control.hidden=true;
    control.setAttribute('aria-label',columnLabel);
  }
  function columnTerms(filter) {
    const words=filter.trim().split(/\s+/).filter(Boolean);
    const active=words.find(word=>/^@col:\d+$/i.test(word));
    const kept=words.filter(word=>!/^@col:\d+$/i.test(word));
    const suffix=kept.filter(word=>word.toLowerCase()!=='@example').join(' ');
    return {active:active?.toLowerCase() || '',all:kept.join(' '),suffix:suffix ? ' '+suffix : ''};
  }
  function chooseColumn(control) {
    const {all,suffix}=columnTerms(matchFilter.value);
    const filter=control.value ? control.value+suffix : all;
    if (filter.length>matchFilter.maxLength || filter===matchFilter.value.trim()) return;
    previewFilter(filter);
    control.focus({preventScroll:true});
  }
  columnSelect.addEventListener('change',()=>chooseColumn(columnSelect));
  columnBar.addEventListener('keydown',event=>{
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const choices=[...columnBar.querySelectorAll('button:enabled')];
    const index=choices.indexOf(event.target);
    if (index<0) return;
    const target={Home:0,End:choices.length-1,ArrowLeft:index-1,ArrowRight:index+1}[event.key];
    if (!Number.isInteger(target)) return;
    event.preventDefault();
    choices[target]?.click();
  });
  // Keep common tables one click away. A long list belongs in one picker.
  function showColumns(columns,filter,counts) {
    const compact=columns && columns.length<=4;
    columnBar.hidden=!compact;
    columnSelect.hidden=!columns || compact;
    if (!columns) return;
    const picker=compact ? columnBar : columnSelect;
    const key=JSON.stringify(columns);
    if (picker.dataset.key!==key) {
      picker.dataset.key=key;
      picker.replaceChildren();
      for (const [number,name] of [[0,''],...columns]) {
        const label=number ? t('第 '+number+' 列','Column '+number) : t('全部列','All columns');
        const title=name ? label+' · '+name : label;
        const value=number ? '@col:'+number : '';
        if (compact) {
          const choice=button('',()=>chooseColumn(choice));
          choice.append(el('span','',name ? number+' · '+name : label));
          if (number) choice.append(el('small','match-column-count'));
          choice.dataset.column=number;
          choice.title=title;
          choice.setAttribute('aria-label',title);
          choice.value=value;
          picker.append(choice);
        } else {
          const option=new Option(title,value);
          option.title=title;
          picker.add(option);
        }
      }
    }
    syncColumns(filter,counts);
  }
  function syncColumns(filter,counts) {
    if (columnBar.hidden && columnSelect.hidden) return;
    const {active,suffix}=columnTerms(filter);
    const picker=columnBar.hidden ? columnSelect : columnBar;
    if (picker===columnSelect) picker.value=active;
    for (const [index,choice] of [...picker.children].entries()) {
      const count=counts?.[index-1];
      const selected=choice.value===active;
      const full=count===undefined ? choice.title : choice.title+' · '+count;
      choice.disabled=!!choice.value && (choice.value.length+suffix.length>matchFilter.maxLength ||
        (!selected && count===0));
      if (picker===columnBar) {
        choice.setAttribute('aria-pressed',String(selected));
        choice.setAttribute('aria-label',full);
        if (index) choice.lastChild.textContent=count ?? '';
      } else if (choice.text!==full) choice.text=full;
    }
  }
  function syncScopes(counts) {
    if (scopes.hidden) return;
    const words=matchFilter.value.trim().split(/\s+/).filter(Boolean);
    const kept=words.filter(word=>!/^@(example|outside|table|col:\d+)$/i.test(word));
    for (const control of scopes.children) {
      const key=control.dataset.scope;
      const pressed=words.some(word=>word.toLowerCase()===key);
      control.setAttribute('aria-pressed',String(pressed));
      control.value=(pressed ? kept : [key,...kept]).join(' ');
      const count=counts?.[key.slice(1)];
      control.textContent=control.title+' · '+(count ?? '…');
      // Keep the active scope clickable even when its result is empty.
      control.disabled=control.value.length>matchFilter.maxLength || (!pressed && count===0);
    }
  }
  const dismiss=button('×',closeMatchList);
  dismiss.title=t('关闭 (Esc)','Close (Esc)');
  dismiss.setAttribute('aria-label',dismiss.title);
  matchHeading.id='match-heading';
  matchHeader.append(matchHeading,dismiss);
  matchDialog.setAttribute('aria-labelledby',matchHeading.id);
  matchSearch.append(columnBar,columnSelect);
  matchDialog.append(matchHeader,matchSearch,scopes,terms,companions,matchRows,matchPages,applySubset);
  main.append(matchDialog);
  let listScope,pendingList,lastMatches,matchTimer;
  function openList(item,edit=false,preset) {
    if (!current || current.loading || pendingPoint || (edit && (!subset || !current.originalCount))) return;
    const selected=selectedItem();
    const index=selected ? current.start+current.items.indexOf(selected) : undefined;
    listScope=item ? {type:'matchPage',item,total:item.point.total,index:item.point.at}
      : {type:'resultPage',total:current.counts[kind],index};
    if (edit) {
      // The picker needs the rank before filtering, but starts on the
      // selected page of the existing subset.
      listScope={type:'resultPage',edit:true,total:current.originalCount,
        index:selected ? current.originalRanks[current.items.indexOf(selected)] : undefined};
      matchFilter.value=subset;
    }
    matchHeading.textContent=item?.title ?? ((edit ? editLabel : findResult)+' · '+kinds[kind]);
    matchHeading.title=item?.file ?? (group || within || input.value);
    matchFilter.placeholder=item ? t('行内文字、L98:41 或 L20-40','Line text, L98:41 or L20-40')
      : kind==='example' ? t('标题、上级章节、文件、#序号或 @接口名','Title, parent section, file, #number or @API')
      : ['all','doc','guide'].includes(kind) ? t('标题、上级章节、文件或 #序号','Title, parent section, file or #number')
      : t('标题、文件名或 #序号','Title, file or #number');
    matchFilter.setAttribute('aria-label',matchFilter.placeholder);
    matchFilter.title=item ? t('按命中起点筛选，可组合行内文字、L7:5-18 或 L7:5-L9:12',
      'Filter by match start. Combine line text with L7:5-18 or L7:5-L9:12.') : matchFilter.placeholder;
    // A new term can reduce the list below the current rank. Send just
    // the first filtered request, anchored to the original selection.
    if (item?.narrow) matchFilter.value=item.narrow.filter;
    if (preset) matchFilter.value=preset;
    const start=item?.narrow?.at ?? (edit ? index : listScope.index) ?? current.start;
    requestMatches(preset ? 0 : start,!item);
    if (!item) matchFilter.focus();
  }
  function filterStart() {
    return matchFilter.value.trim() ? 0 : listScope.index ?? current.start;
  }
  // Keep the last page in place while typing or waiting for the worker.
  // Stale rows must never open a different result, even from a queued click.
  function waitForRows() {
    matchRows.inert=true;
    matchRows.setAttribute('aria-busy','true');
    if (!matchRows.querySelector('button'))
      matchRows.replaceChildren(el('small','',t('正在读取匹配行…','Reading matches…')));
  }
  function filterMatches(event) {
    if (!matchDialog.open) return;
    listScope.peek=undefined;
    syncLineFilter();
    clearTimeout(matchTimer);
    matchTimer=undefined;
    pendingList=undefined;
    terms.replaceChildren();
    companions.replaceChildren();
    waitForRows();
    applySubset.hidden=true;
    matchPages.replaceChildren();
    matchCount.textContent='…';
    if (event.isComposing) return;
    matchTimer=setTimeout(()=>requestMatches(filterStart(),true),90);
  }
  matchFilter.addEventListener('input',filterMatches);
  matchFilter.addEventListener('compositionend',filterMatches);
  matchFilter.addEventListener('keydown',event=>{
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key==='Escape') cancelPreview();
    else if (event.key==='Enter' || event.key==='ArrowDown') {
      const first=!matchRows.inert && matchRows.querySelector('button');
      if (first) event.key==='Enter' ? first.click() : first.focus();
      else if (pendingList) pendingList.action=event.key;
      else if (matchTimer) requestMatches(filterStart(),true,event.key);
    } else return;
    event.preventDefault();
  });
  matchDialog.addEventListener('cancel',event=>{
    event.preventDefault();
    cancelPreview();
  });
  matchDialog.addEventListener('click',event=>{
    if (event.target!==matchDialog) return;
    const area=matchDialog.getBoundingClientRect();
    if (event.clientX<area.left || event.clientX>area.right || event.clientY<area.top || event.clientY>area.bottom)
      closeMatchList();
  });
  matchRows.addEventListener('keydown',event=>{
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const row=event.target.closest('button');
    if (!row || matchRows.inert) return;
    const {start,rows,total}=lastMatches;
    const rank=start+Array.prototype.indexOf.call(matchRows.children,row);
    if (event.key==='PageDown') requestMatches(Math.min(total-1,rank+rowsPerPage));
    else if (event.key==='PageUp') requestMatches(Math.max(0,rank-rowsPerPage));
    else if (event.key==='ArrowDown') {
      if (row.nextElementSibling) row.nextElementSibling.focus();
      else if (start+rows.length<total) requestMatches(start+rows.length);
    } else if (event.key==='ArrowUp') {
      if (row.previousElementSibling) row.previousElementSibling.focus();
      else if (start) requestMatches(start-1);
      else matchFilter.focus();
    } else if (event.key==='Home') matchRows.firstElementChild.focus();
    else if (event.key==='End') matchRows.lastElementChild.focus();
    else return;
    event.preventDefault();
  });
  function closeMatchList() {
    clearTimeout(matchTimer);
    matchTimer=undefined;
    pendingList=listScope=undefined;
    if (!matchDialog.open) return;
    matchDialog.close();
    matchFilter.value='';
    scopes.hidden=columnSelect.hidden=columnBar.hidden=true;
    matchCount.textContent='';
    terms.replaceChildren();
    companions.replaceChildren();
    matchRows.replaceChildren();
    applySubset.hidden=true;
    matchPages.replaceChildren();
  }
  // The two pickers share a bounded cache for the current search. Keep
  // page data across close/reopen, never controls or the draft itself.
  const rowsPerPage=12;
  const recentPages=new Map();
  function clearPickerPages() {
    recentPages.clear();
    lastMatches=undefined;
  }
  function pageKey(at,filter) {
    const {type,item,edit,index}=listScope;
    // A filtered page also carries the rank of the original reading item.
    // Plain section excerpts, in contrast, are independent of the cursor.
    return JSON.stringify([type,item?.id,!!item?.inSection,!!edit,item && !filter ? null : index,
      Math.floor(at/rowsPerPage),filter,listScope.columnFilter && item?.windowId]);
  }
  function requestMatches(at,typing=false,action) {
    clearTimeout(matchTimer);
    matchTimer=undefined;
    if (!listScope || !current || current.loading || pendingPoint) return;
    const {item,type}=listScope;
    const filter=listScope.columnFilter ?? matchFilter.value.trim();
    pendingList={at,filter,typing,action};
    if (action!=='column') {
      syncLineFilter();
      showTerms(filter);
      companions.replaceChildren();
      applySubset.hidden=true;
      matchPages.replaceChildren();
      if (!matchDialog.open) matchDialog.showModal();
    }
    const cached=recentPages.get(pageKey(at,filter));
    if (cached && displayMatches(cached)) return;
    if (action!=='column') waitForRows();
    const anchor=item && !filter ? undefined : listScope.index;
    const windowId=action==='column' ? item.windowId : undefined;
    host.postMessage({type,session,sequence:current.sequence,id:item?.id,at,filter,edit:listScope.edit,anchor,windowId});
  }
  function sectionPath(label) {
    const path=el('small','section-path');
    path.title=label;
    // Reserve space for the closest parent when the entire path cannot fit.
    const split=label.lastIndexOf(' › ');
    if (split>0) path.append(el('span','',label.slice(0,split)));
    path.append(el('span','',split>0 ? label.slice(split) : label));
    return path;
  }
  function matchChoice(run) {
    const choice=button('',()=>{
      if (matchRows.inert || choice.parentNode!==matchRows) return;
      run(lastMatches.start+Array.prototype.indexOf.call(matchRows.children,choice));
    });
    return choice;
  }
  function resultChoice(row) {
    const choice=matchChoice(rank=>{
      if (listScope.edit && !/(^|\s)#\d+(\s|$)/.test(lastMatches.filter)) {
        const next=lastMatches.filter || undefined;
        if (next!==subset) return changeSubset(next,rank);
        closeMatchList();
        return stepResult(0,rank);
      }
      if (listScope.edit) return changeSubset(undefined,row.at);
      closeMatchList();
      stepResult(0,row.at);
    });
    const detail=el('span','result-location');
    detail.append(el('strong','',row.title));
    if (row.sectionPath) detail.append(sectionPath(row.sectionPath));
    detail.append(el('small','',row.file+' · L'+row.line));
    choice.append(el('span','','#'+(row.at+1)),detail);
    return choice;
  }
  function showCompanions(suggestions) {
    companions.replaceChildren();
    companions.scrollTop=0;
    if (!suggestions?.length || (subset && !listScope.edit) || listScope.item || kind!=='example') return;
    companions.append(el('small','',t('同一示例中还包含','Also in these examples')));
    for (const {name,count,retained,filter='@'+name} of suggestions) {
      const pair=el('div','companion-choice');
      const pick=button('',()=>changeSubset(filter,retained));
      pick.title=t('只看同时包含该名称的示例','Show only examples containing this name')+' · '+name;
      pick.append(el('code','',name),el('span','',String(count)));
      const add=button('+',()=>previewFilter(filter));
      add.title=t('加入筛选，继续组合条件','Add to filter and keep refining')+' · '+name;
      add.setAttribute('aria-label',add.title);
      pair.append(pick,add);
      companions.append(pair);
    }
  }
  function occurrenceChoice(item,row) {
    const choice=matchChoice(rank=>{
      const filter=item.narrow && lastMatches.filter ? lastMatches.filter : undefined;
      closeMatchList();
      if (row.at===item.point.at && filter===item.narrow?.filter) revealPoint();
      else requestPoint(item,filter ? rank : row.at,undefined,item.inSection,filter);
    });
    const snippet=el('code','');
    if (row.field) {
      const ordinal=t('第 '+row.field+' 列','Column '+row.field);
      const label=el('small','match-cell-field',row.heading || ordinal);
      label.title=row.heading ? ordinal+' · '+row.heading : ordinal;
      snippet.append(label,' ');
    }
    snippet.append(row.before,el('mark','',row.match),row.after);
    if (row.context) snippet.append(el('small','match-cell-context',row.context));
    choice.append(el('span','','L'+row.line+':'+(row.column+1)),snippet);
    return choice;
  }
  // Temporarily reveal a hit outside the draft filter. Keep only the
  // coordinates here. The regular eight-page cache holds the actual rows.
  function cancelPreview() {
    const saved=listScope?.peek;
    if (!saved) return closeMatchList();
    listScope.peek=undefined;
    matchFilter.value=saved.filter;
    matchFilter.focus({preventScroll:true});
    requestMatches(saved.start,true,{top:saved.top});
  }
  function offerPreview({filter,retained,start}) {
    const {index,peek}=listScope;
    if (!peek && (!filter || retained!==undefined || index===undefined)) return;
    const label=peek ? t('返回结果','Back to results') : t('定位当前项','Show current item')+' · #'+(index+1);
    const control=button(label,()=>{
      if (!matchPages.contains(control)) return;
      if (peek) return cancelPreview();
      listScope.peek={filter,start,top:matchRows.scrollTop};
      matchFilter.value='';
      requestMatches(index);
    });
    control.className='match-peek';
    control.title=peek ? label+' · Esc · '+peek.filter : t('暂时移除筛选，查看当前阅读项','Temporarily show the current item outside this filter');
    matchPages.append(control);
  }
  // Dragging only updates the local range. Commit one request on release.
  function pageSlider(cls,range,start,total,size,commit) {
    const seek=el('input',cls);
    seek.type='range';
    seek.min='1';
    seek.max=String(Math.ceil(total/size));
    seek.value=String(1+start/size);
    seek.setAttribute('aria-label',t('跳到结果页','Go to result page'));
    const offset=()=> (seek.valueAsNumber-1)*size;
    function preview() {
      const from=offset();
      range.textContent=(from+1)+'–'+Math.min(from+size,total);
      seek.setAttribute('aria-valuetext',range.textContent+' / '+total);
    }
    preview();
    seek.addEventListener('input',preview);
    seek.addEventListener('keydown',event=>{
      if (event.key!=='Escape' || event.isComposing || offset()===start) return;
      event.preventDefault();
      seek.value=String(1+start/size);
      preview();
    });
    seek.addEventListener('change',()=>{
      if (offset()!==start) commit(offset());
    });
    return seek;
  }
  function pageControls({start,total,retained},end) {
    if (!start && end===total) return;
    function arrow(icon,label,at) {
      const control=button(icon,()=>requestMatches(at));
      control.title=label;
      control.setAttribute('aria-label',label);
      control.disabled=at<0 || at>=total;
      return control;
    }
    const prev=arrow('‹',t('上一页','Previous page'),start-1);
    const next=arrow('›',t('下一页','Next page'),end);
    const range=el('small','');
    range.style.minWidth=(2*String(total).length+2)+'ch';
    const seek=pageSlider('match-seek',range,start,total,rowsPerPage,offset=>{
      if (matchPages.contains(seek)) requestMatches(offset,false,'seek');
    });
    matchPages.append(prev,seek,next,range);
    if (retained!==undefined) {
      const back=button('↩ '+(listScope.index+1),()=>{
        if (retained>=start && retained<end) matchRows.children[retained-start].focus();
        else requestMatches(retained);
      });
      back.className='match-return';
      back.title=t('回到当前阅读项','Return to current item');
      back.setAttribute('aria-label',back.title+' · '+(listScope.index+1));
      matchPages.append(back);
    }
  }
  // Cache only mounted controls, never a whole chapter. Filtered rank can
  // change independently of the source text and is read at click time.
  function displayRows(rows) {
    const {item,index,visible}=listScope;
    const next=new Map();
    for (const row of rows) {
      const prior=visible?.get(row.at);
      const key=JSON.stringify(row);
      if (prior?.key===key) next.set(row.at,prior);
      else {
        const choice=item ? occurrenceChoice(item,row) : resultChoice(row);
        if (row.at===index) choice.setAttribute('aria-current','true');
        next.set(row.at,{key,choice});
      }
    }
    if (!visible) matchRows.replaceChildren();
    else for (const [at,entry] of visible) if (next.get(at)!==entry) entry.choice.remove();
    let i=0;
    for (const {choice} of next.values()) {
      const before=matchRows.children[i++];
      if (choice!==before) matchRows.insertBefore(choice,before || null);
    }
    listScope.visible=next;
  }
  function displayMatches(data) {
    if (!pendingList || data.session!==session || data.sequence!==current?.sequence) return;
    if (!matchDialog.open && pendingList.action!=='column') return;
    const {at,filter,typing,action}=pendingList;
    const {item,type,index}=listScope;
    if (type!==data.type || (item && (item!==selectedItem() || data.id!==item.id))) return;
    if ((!item || filter) && data.anchor!==index) return;
    if (!item && Boolean(data.edit)!==Boolean(listScope.edit)) return;
    const {start,rows,total,retained}=data,end=start+rows.length;
    if (filter!==data.filter || at<start || (total && at>=end)) return;
    lastMatches=data;
    const key=pageKey(start,filter);
    recentPages.delete(key);
    recentPages.set(key,data);
    if (recentPages.size>8) recentPages.delete(recentPages.keys().next().value);
    pendingList=undefined;
    if (action==='column') {
      const {control,applyRank}=listScope;
      listScope=undefined;
      if (control.isConnected && retained!==undefined) applyRank({filter,at:retained,total},data.markScope);
      else if (control.isConnected) openList(item,false,filter);
      return true;
    }
    if (item && (data.columns || data.tableCount || rows.some(row=>row.context))) {
      matchFilter.placeholder=t('行内文字、列名或 L20-40','Row text, column name or L20-40');
      matchFilter.setAttribute('aria-label',matchFilter.placeholder);
      matchFilter.title=t('可组合当前列名和同一行的文字筛选。行号和列号仍按命中起点计算。',
        'Combine the column name with text from the same row. Line and column ranges apply to the match start.');
    }
    showColumns(data.columns,filter,data.columnCounts);
    scopes.hidden=!item || !(data.exampleCount || data.tableCount);
    if (!scopes.hidden) {
      for (const control of scopes.children)
        control.hidden=control.dataset.scope==='@table' ? !data.tableCount : !data.exampleCount;
      syncScopes(data.scopeCounts ?? {example:data.exampleCount,outside:listScope.total-data.exampleCount,table:data.tableCount});
    }
    showCompanions(data.companions);
    matchRows.inert=false;
    matchRows.removeAttribute('aria-busy');
    matchCount.textContent=filter ? total+' / '+listScope.total : String(total);
    if (!total) {
      offerPreview(data);
      const empty=item ? t('没有匹配的行','No matching lines') : t('没有匹配的结果','No matching results');
      listScope.visible=undefined;
      matchRows.replaceChildren(el('small','empty',companions.childElementCount
        ? t('请选择上方名称或输入完整名称。','Choose a name above or type its full spelling.') : empty));
      return true;
    }
    const changed=listScope.edit ? filter!==subset : !subset && filter && total<listScope.total;
    if (item && (item.narrow ? filter!==item.narrow.filter : filter && total<listScope.total)) {
      applySubset.textContent=filter ? t('只看这 '+total+' 处','Show only '+total+(total===1?' match':' matches'))
        : t('清除本节筛选','Clear section filter');
      applySubset.hidden=false;
    } else if (!item && changed && !/(^|\s)#\d+(\s|$)/.test(filter)) {
      applySubset.textContent=filter ? t('只看这 '+total+' 项','Show only '+total+(total===1?' result':' results'))
        : t('清除结果筛选','Clear result filter');
      applySubset.hidden=false;
    }
    displayRows(rows);
    pageControls({...data,retained:filter ? data.retained : index},end);
    offerPreview(data);
    if (action?.top!==undefined) matchRows.scrollTop=action.top;
    else if (action==='seek') {
      matchRows.scrollTop=0;
      matchPages.querySelector('.match-seek')?.focus();
    } else if (action==='Enter') matchRows.firstElementChild.click();
    else if (action==='ArrowDown') matchRows.firstElementChild.focus();
    else if (!typing) matchRows.children[at-start].focus();
    else if (!item && index!==undefined) matchRows.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
    else matchRows.scrollTop=0;
    return true;
  }

  function matchListToggle(item) {
    return listButton('match-list-toggle',t('本节匹配','Matches in this section')+' · '+item.point.total,()=>openList(item));
  }
  function listButton(cls,title,run) {
    const toggle=button('',run);
    const icon=document.createElementNS(clock.namespaceURI,'svg');
    icon.setAttribute('viewBox','0 0 20 20');
    icon.setAttribute('aria-hidden','true');
    const lines=document.createElementNS(icon.namespaceURI,'path');
    lines.setAttribute('d','M1 5h3m3 0h12M1 10h3m3 0h12M1 15h3m3 0h12');
    icon.append(lines);
    toggle.append(icon);
    toggle.className=cls;
    toggle.title=title;
    toggle.setAttribute('aria-label',toggle.title);
    toggle.setAttribute('aria-haspopup','dialog');
    return toggle;
  }
  function stepPoint(item,delta,wrap=false) {
    if (!item?.point || current?.loading) return false;
    const {at,total,filter}=item.narrow ?? item.point;
    // A pending rank only makes sense in the same filter and section view.
    // Repeated keystrokes advance from the requested rank, not the old DOM.
    if (!total || (pendingPoint && (pendingPoint.id!==item.id || pendingPoint.filter!==filter ||
        Boolean(pendingPoint.inSection)!==Boolean(item.inSection)))) return false;
    const next=(pendingPoint?.at ?? at)+delta;
    if (!wrap && (next<0 || next>=total)) return false;
    if (total===1) revealPoint();
    else requestPoint(item,(next+total)%total,undefined,item.inSection,filter);
    return true;
  }
  function matchTools(item) {
    const group=el('div','match-walk');
    const {at,total,filter}=item.narrow ?? item.point;
    function go(rank) {
      if (rank>=0 && rank<total) requestPoint(item,rank,undefined,item.inSection,filter);
    }
    const step=delta=>stepPoint(item,delta);
    const previous=button('↑',()=>step(-1)), next=button('↓',()=>step(1));
    const counter=button((at+1)+' / '+total,revealPoint);
    previous.disabled=!at;
    next.disabled=at===total-1;
    previous.title=t('上一处匹配','Previous match')+' (Shift+F3)';
    next.title=t('下一处匹配','Next match')+' (F3)';
    previous.setAttribute('aria-keyshortcuts','Shift+F3');
    next.setAttribute('aria-keyshortcuts','F3');
    counter.title=t('定位本节当前匹配','Locate current match in this section')+' · L'+item.line+':'+(item.point.column+1);
    counter.setAttribute('aria-live','polite');
    for (const control of [previous,counter,next]) {
      control.setAttribute('aria-label',control.title);
      group.append(control);
    }
    group.addEventListener('keydown',event=>{
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      switch (event.key) {
        case 'ArrowUp': step(-1); break;
        case 'ArrowDown': step(1); break;
        case 'Home': go(0); break;
        case 'End': go(total-1); break;
        default: return;
      }
      event.preventDefault();
    });
    return group;
  }

  function displayPoint(data) {
    if (!current || data.session!==session || data.sequence!==current.sequence) return;
    const {item}=data;
    const index=current.items.findIndex(row=>row.id===item.id);
    if (index<0 || identity(current.items[index])!==identity(item)) return;
    if (pendingPoint?.id===item.id && (pendingPoint.filter!==item.narrow?.filter ||
        pendingPoint.at!==(item.narrow?.at ?? item.point?.at ?? 0) ||
        Boolean(pendingPoint.inSection)!==Boolean(item.inSection))) return;
    const prior=current.items[index];
    if (item.windowId && !item.markdown) {
      if (prior.windowId!==item.windowId) return;
      if (!item.markScope && item.narrow && item.narrow.filter===prior.narrow?.filter)
        item.markScope=prior.markScope;
      if (item.exampleOffsets) {
        if (item.exampleOffsets.length!==prior.examples?.length) return;
        item.examples=prior.examples.map((card,i)=>{
          const active=item.exampleOffsets[i] ?? undefined;
          return card.active===active ? card : {...card,active};
        });
      }
      item.markdown=prior.markdown;
      item.preview=prior.preview;
    }
    // Chapter destinations belong to the result even when the active
    // occurrence replaces its passage or expands it to the full section.
    if (prior.reading) item.reading=prior.reading;
    current.items[index]=item;
    if (selected!==identity(item)) return;
    const position=pendingPoint?.position;
    pendingPoint=undefined;
    closeMatchList();
    const listFocused=document.activeElement.matches('.match-list-toggle,.clear-section');
    const toggleFocused=document.activeElement.matches('.example-context');
    const active=document.activeElement.closest('.match-walk');
    const focus=active && [...active.children].indexOf(document.activeElement);
    const row=results.children[index];
    const previous=position?.section
      ? {...position.section,wide:position.wide,offset:position.offset} : comparisonView();
    comparison=undefined;
    const api=position?.api || (kind==='example' && apiPanel?.item.id===item.id
      ? {...apiPanel.position(),index:item.currentExample ?? 0} : undefined);
    apiPanel?.close();
    clearPictures();
    const box=previewOf(item,previous,prior);
    reservePictures(box,position);
    document.querySelector('.preview').replaceWith(box);
    restoreApi(item,box,api);
    row.querySelector('.where').replaceWith(resultLocation(item));
    if (toggleFocused) box.querySelector('.example-context')?.focus({preventScroll:true});
    if (listFocused) {
      const control=item.narrow ? '.match-walk button:nth-child(2)' : '.match-list-toggle';
      box.querySelector(control)?.focus({preventScroll:true});
    }
    if (active) {
      const buttons=box.querySelector('.match-walk').children;
      (buttons[focus].disabled ? buttons[1] : buttons[focus]).focus({preventScroll:true});
    }
    if (position?.wide===wide.matches) {
      if (wide.matches) reader.scrollTop=position.offset;
      else window.scrollTo(0,position.offset);
    } else revealPoint();
    restoreChapter(box,position?.origin);
  }

  // Signatures are independent of the example, page and search. They are
  // valid only for the current index, including the order of overloads.
  const signatures=new Map();
  let apiPanel;
  function restoreApi(item,box,position) {
    if (!position) return;
    const control=box.querySelector('.example-apis[data-index="'+position.index+'"]');
    if (control) openApis(item,position.index,control,control.closest('.manual-example'),position);
  }

  // Keep the source links local to the rendered example. Walking them must not
  // change the document search cursor or request a new excerpt from the index.
  const exampleLinks=new WeakMap();
  function linksByName(card) {
    if (exampleLinks.has(card)) return exampleLinks.get(card);
    const groups=new Map();
    for (const link of card.querySelectorAll('.example-name')) {
      const name=link.textContent;
      if (!groups.has(name)) groups.set(name,[]);
      groups.get(name).push(link);
    }
    exampleLinks.set(card,groups);
    return groups;
  }

  function walkExample(card,links,start,onMove,onBack) {
    const bar=el('div','example-walk');
    const name=el('code','',links[0].textContent);
    name.title=name.textContent;
    const up=button('↑',()=>move(at-1));
    const count=button('',()=>move(at));
    const down=button('↓',()=>move(at+1));
    const back=button(t('返回声明','Back to declaration'),onBack);
    up.title=t('上一处引用','Previous occurrence');
    down.title=t('下一处引用','Next occurrence');
    for (const arrow of [up,down]) {
      arrow.setAttribute('aria-label',arrow.title);
      arrow.hidden=links.length<2;
    }
    count.title=t('定位当前引用','Locate current occurrence');
    count.setAttribute('aria-live','polite');
    back.title=back.textContent+' (Esc)';
    bar.append(name,up,count,down,back);
    let at=start;
    function clear() {
      links[at].classList.remove('is-located');
      links[at].removeAttribute('aria-current');
    }
    function move(index) {
      clear();
      at=(index+links.length)%links.length;
      onMove(at);
      count.textContent=(at+1)+' / '+links.length;
      links[at].classList.add('is-located');
      links[at].setAttribute('aria-current','true');
      revealMark(links[at]);
    }
    bar.addEventListener('keydown',event=>{
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      switch (event.key) {
        case 'ArrowUp': move(at-1); break;
        case 'ArrowDown': move(at+1); break;
        case 'Home': move(0); break;
        case 'End': move(links.length-1); break;
        case 'Escape': onBack(); break;
        default: return;
      }
      event.preventDefault();
    });
    card.closest('.preview').querySelector('.preview-tools').append(bar);
    move(start);
    count.focus({preventScroll:true});
    return ()=>{clear();bar.remove();};
  }

  function openApis(item,index,toggle,card,position) {
    const names=item.examples[index].apis;
    const panel=el('div','example-signature');
    const picker=el('select','');
    picker.setAttribute('aria-label',t('示例中的接口','APIs in this example'));
    for (const {name} of names) picker.append(el('option','',name));
    const saved=names.find(api=>api.name===position?.name && position.choice<api.total);
    const initial=saved || names.find(api=>api.name===item.match) ||
      names.find(api=>api.name.toLowerCase()===item.match?.toLowerCase()) || names[0];
    const source=button('',()=>{
      if (!declaration || !current?.items.includes(item)) return;
      remember();
      within=declaration.file;
      group=undefined;
      input.value='';
      kind='api';
      showIndex(declaration.index);
      input.focus({preventScroll:true});
    });
    source.title=t('查阅这一条声明的文档','Read the documentation for this declaration');
    const signature=el('div','example-prototype');
    signature.setAttribute('aria-live','polite');
    const other=button('',()=>select(picker.value,(choice+1)%names[picker.selectedIndex].total));
    other.title=t('下一处同名声明','Next declaration of the same name');
    let choice,declaration;
    const groups=linksByName(card);
    let links=[],use=0,endWalk;
    const locate=button('',()=>{
      panel.hidden=true;
      endWalk=walkExample(card,links,use,at=>use=at,()=>{
        stopWalking();
        locate.focus({preventScroll:true});
        panel.scrollIntoView({block:'nearest'});
        revealMark(locate);
      });
    });
    locate.className='example-locate';
    let relatedFilter;
    const related=button('',()=>{
      if (apiPanel?.item!==item || !current?.items.includes(item) || pendingPoint) return;
      if (relatedFilter) openList(undefined,Boolean(subset),relatedFilter);
      else lookup(item,'example',picker.value);
    });
    related.className='example-related';
    function updateRelated(name) {
      const examples=kind==='example';
      const same=examples && current.query.trim().toLowerCase()===name.toLowerCase();
      related.hidden=same && !subset;
      const term='@'+name;
      const next=subset ? subset+' '+term : term;
      const refine=examples && !same && current.counts.example>1 &&
        next.length<=matchFilter.maxLength && !subset?.split(/\s+/).includes(term);
      relatedFilter=refine ? next : undefined;
      related.textContent=refine ? t('按此接口筛选','Filter by API') : t('查全部示例','Find all examples');
      related.title=related.textContent+' · '+name;
      related.setAttribute('aria-label',related.title);
    }
    function stopWalking() {
      endWalk?.();
      endWalk=undefined;
      panel.hidden=false;
    }
    function mark(name) {
      const next=groups.get(name) || [];
      if (next===links) return;
      for (const link of links) link.classList.remove('is-inspected');
      links=next;
      for (const link of links) link.classList.add('is-inspected');
      use=Math.max(0,links.findIndex(link=>link.querySelector('.current-hit')));
      locate.hidden=!links.length;
      locate.textContent=t('在示例中定位','Find in example')+' · '+links.length;
    }
    function render(row) {
      declaration=row;
      signature.textContent=row?.signature ?? t('正在读取声明…','Reading declaration…');
      source.hidden=!row;
      if (row) source.textContent=row.file+' · L'+row.line+' →';
      const total=names[picker.selectedIndex].total;
      other.hidden=total<2;
      if (!other.hidden) other.textContent=(choice+1)+' / '+total+' ›';
    }
    function select(name,next) {
      if (!current?.items.includes(item)) return;
      picker.value=name;
      choice=next;
      mark(name);
      updateRelated(name);
      const row=signatures.get(name+':'+choice);
      render(row);
      if (!row) host.postMessage({type:'exampleApi',session,sequence:current.sequence,id:item.id,index,
        at:item.point?.at ?? 0,inSection:item.inSection,name,choice});
    }
    function close() {
      stopWalking();
      mark();
      toggle.setAttribute('aria-expanded','false');
      panel.remove();
      apiPanel=undefined;
    }
    picker.addEventListener('change',()=>select(picker.value,0));
    const escape=event=>{
      if (event.key!=='Escape') return;
      event.preventDefault();
      close();
      toggle.focus();
    };
    panel.addEventListener('keydown',escape);
    panel.append(picker,other,signature,locate,related,source);
    card.querySelector('.example-tools').after(panel);
    toggle.setAttribute('aria-expanded','true');
    apiPanel={item,toggle,close,inspect(name,link) {
      stopWalking();
      if (picker.value!==name) select(name,0);
      use=Math.max(0,links.indexOf(link));
      panel.scrollIntoView({block:'nearest'});
    },position:()=>({index,name:picker.value,choice,use}),receive(data) {
      if (data.session!==session || data.sequence!==current?.sequence || data.id!==item.id ||
          data.index!==index || data.at!==(item.point?.at ?? 0) || data.inSection!==item.inSection ||
          data.name!==picker.value || data.choice!==choice) return;
      if (signatures.size>=24) signatures.delete(signatures.keys().next().value);
      signatures.set(data.name+':'+choice,data.declaration);
      render(data.declaration);
    }};
    select(initial.name,saved ? position.choice : 0);
    if (saved && Number.isInteger(position.use) && links[position.use]) use=position.use;
  }

  function exampleCard(item,example,index,refs) {
    const group=el('div','manual-example');
    if (index===item.currentExample) {
      group.classList.add('is-current-example');
      group.setAttribute('aria-current','true');
    }
    // A visible card can survive a move between two prose or table hits.
    // Never copy from a detached card or inspect the cursor it was born at.
    const cursor=()=>{
      if (!group.isConnected) return;
      const selected=selectedItem();
      if (selected?.id===item.id && selected.markdown===item.markdown) return selected;
    };
    const head=el('div','example-tools');
    const copy=button(t('复制示例','Copy example'),()=>{
      const hit=cursor();
      if (!hit) return;
      host.postMessage({type:'copyExample',id:hit.id,index,at:hit.point?.at ?? 0,inSection:hit.inSection,
        session,sequence:current.sequence});
    });
    copy.dataset.index=index;
    copy.disabled=current.loading;
    copy.setAttribute('aria-live','polite');
    head.append(el('small','',example.language || t('示例','Example')),copy);
    const inline=new Map();
    if (!current.loading && example.apis?.length) {
      const toggle=button('API · '+example.apis.length,()=>{
        const hit=cursor();
        if (!hit) return;
        const opened=apiPanel?.toggle===toggle;
        apiPanel?.close();
        if (!opened) openApis(hit,index,toggle,group);
      });
      toggle.title=t('查看示例中的接口声明','Show API declarations in this example');
      toggle.className='example-apis';
      toggle.addEventListener('keydown',event=>{
        if (event.key==='Escape' && apiPanel?.toggle===toggle) {
          event.preventDefault();
          apiPanel.close();
        }
      });
      toggle.dataset.index=index;
      toggle.setAttribute('aria-expanded','false');
      head.append(toggle);
      for (const {name} of example.apis) {
        let first=true;
        inline.set(name,()=>{
          const link=button('',()=>{
            const hit=cursor();
            if (!hit) return;
            if (apiPanel?.toggle!==toggle) {
              apiPanel?.close();
              openApis(hit,index,toggle,group,{name,choice:0});
            }
            apiPanel.inspect(name,link);
          });
          link.className='example-name';
          link.title=t('就地查看声明','Inspect declaration here')+' · '+name;
          // Repetitions remain clickable without creating a long tab chain.
          if (!first) link.tabIndex=-1;
          first=false;
          highlight(link,name,item.match);
          return link;
        });
      }
      group.addEventListener('keydown',event=>{
        if (event.key==='Escape' && event.target.matches('.example-name') && apiPanel?.toggle===toggle) {
          event.preventDefault();
          apiPanel.close();
        }
      });
    }
    const code=el('pre','');
    renderPassage(code,item,example.code,example.active,refs,true,inline);
    if (example.caption) group.append(el('div','example-caption',example.caption));
    group.append(head,code);
    return group;
  }

  // A link belongs to its excerpt. Resolve the cursor at click time so
  // stepping through the same prose never reuses an old match position.
  function manualAction({id,markdown},type,{index,chapter,target,folder,apiGroup}) {
    const local=chapter && Number.isInteger(index);
    const control=button('',event=>{
      const item=selectedItem();
      if (!control.isConnected || !item || item.id!==id || item.markdown!==markdown) return;
      if (apiGroup) return browse(item,apiGroup,{file:apiGroup.file,index:0},chapterOrigin(control));
      if (chapter && !(local && (event.ctrlKey || event.metaKey))) return browse(item,undefined,chapter,chapterOrigin(control));
      host.postMessage({type,index,id,inSection:item.inSection,
        session,sequence:current.sequence,at:item.point?.at ?? 0});
    });
    if (target) control.title=(folder?t('在资源管理器中定位','Reveal in Explorer'):t('在编辑器中打开','Open in Editor'))+' · '+target;
    if (chapter) linkChapters.set(control,chapter);
    if (apiGroup) control.title=t('查看已收录的同组接口','Browse indexed group members')+' · '+apiGroup.total+' · '+apiGroup.file;
    if (chapter) control.title=chapter.title+' · '+chapter.file+' · L'+chapter.line;
    if (local) control.title+='\n'+t('在手册内阅读，Ctrl / ⌘ 点击在编辑器打开',
      'Read here, Ctrl / ⌘ click to open in the editor');
    control.disabled=current.loading;
    return control;
  }

  const {lightbox,clearPictures,observePictures,displayPicture}=picturePreview();
  function picturePreview() {
    let pictureTicket=0, pictureObserver, gallery=[], active;
    const pictures=new Map(), loading=new Set();
    const lightbox=el('dialog','manual-picture');
    const large=el('img','');
    large.draggable=false;
    const caption=el('strong','');
    const bar=el('div','picture-toolbar');
    const stage=el('div','picture-stage');
    const status=el('span','');
    const position=el('span','picture-count');
    const previous=button('‹',()=>step(-1));
    const next=button('›',()=>step(1));
    const zoom=button('',()=>sizePicture(!large.classList.contains('original')));
    const dismiss=button(t('关闭','Close'),()=>lightbox.close());
    zoom.className='picture-zoom';
    dismiss.className='picture-close';
    for (const [control,name,label,key] of [
      [previous,'previous',t('上一张','Previous image'),'ArrowLeft'],
      [next,'next',t('下一张','Next image'),'ArrowRight']
    ]) {
      control.className='picture-'+name;
      control.title=label;
      control.setAttribute('aria-label',label);
      control.setAttribute('aria-keyshortcuts',key);
    }
    caption.setAttribute('aria-live','polite');
    status.setAttribute('role','status');
    bar.append(caption,zoom,dismiss);
    stage.append(status);
    lightbox.append(bar,stage);
    lightbox.setAttribute('aria-label',t('查看插图','View illustration'));
    lightbox.addEventListener('keydown',event=>{
      if (gallery.length<2 || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key!=='ArrowLeft' && event.key!=='ArrowRight') return;
      event.preventDefault();
      event.stopPropagation();
      step(event.key==='ArrowLeft' ? -1 : 1);
    });
    // Keep the toolbar stationary while panning a natural-size diagram.
    // Touch and trackpad scrolling stay native.
    let drag, moved=false;
    stage.addEventListener('pointerdown',event=>{
      moved=false;
      if (event.pointerType!=='mouse' || event.button!==0 || event.target!==large ||
          !large.classList.contains('original') ||
          (stage.scrollWidth<=stage.clientWidth && stage.scrollHeight<=stage.clientHeight)) return;
      drag={id:event.pointerId,x:event.clientX,y:event.clientY,left:stage.scrollLeft,top:stage.scrollTop};
      large.setPointerCapture(event.pointerId);
    });
    large.addEventListener('pointermove',event=>{
      if (!drag || event.pointerId!==drag.id) return;
      const x=drag.x-event.clientX, y=drag.y-event.clientY;
      if (!moved && Math.abs(x)+Math.abs(y)<4) return;
      moved=true;
      stage.scrollTo(drag.left+x,drag.top+y);
    });
    large.addEventListener('lostpointercapture',()=>{drag=undefined;});
    lightbox.addEventListener('click',event=>{
      if (moved && (event.target===large || event.target===stage)) return;
      if (event.target===lightbox || event.target===large || event.target===stage) lightbox.close();
    });
    lightbox.addEventListener('close',()=>{
      if (lightbox.open) return;
      active=undefined;
      large.remove();
      large.removeAttribute('src');
    });
    main.append(lightbox);

    function sizePicture(original) {
      moved=false;
      drag=undefined;
      large.classList.toggle('original',original);
      zoom.textContent=original ? t('适应窗口','Fit window') : t('原始大小','Actual size');
      stage.scrollTo(0,0);
    }

    function step(delta) {
      const index=gallery.indexOf(active);
      if (index>=0) show(gallery[(index+delta+gallery.length)%gallery.length]);
    }

    function show(target) {
      active=target;
      const image=target.querySelector('img');
      caption.textContent=caption.title=image?.alt ?? target.textContent;
      position.textContent=(gallery.indexOf(target)+1)+' / '+gallery.length;
      zoom.disabled=!image;
      sizePicture(false);
      status.hidden=!!image;
      if (image) {
        large.alt=image.alt;
        large.src=image.src;
        stage.append(large);
      } else {
        large.remove();
        const waiting=target.hasAttribute('data-picture');
        status.textContent=waiting ? t('正在加载…','Loading…') : target.textContent;
        if (waiting) requestPicture(target,selectedItem());
      }
      if (lightbox.open) return;
      lightbox.classList.toggle('gallery',gallery.length>1);
      if (gallery.length>1) zoom.before(previous,position,next);
      else for (const node of [previous,position,next]) node.remove();
      lightbox.showModal();
      dismiss.focus();
    }

    function clearPictures() {
      pictureObserver?.disconnect();
      pictureObserver=active=undefined;
      gallery=[];
      pictures.clear();
      loading.clear();
      if (lightbox.open) lightbox.close();
    }

    function requestPicture(target,item) {
      if (!item || !target.isConnected || selectedItem()!==item || loading.has(target) ||
          !target.hasAttribute('data-picture')) return;
      pictureObserver?.unobserve(target);
      loading.add(target);
      const ticket=++pictureTicket, index=Number(target.dataset.picture);
      pictures.set(ticket,{target,index,item});
      host.postMessage({type:'manualPicture',session,sequence:current.sequence,id:item.id,
        at:item.point?.at ?? 0,inSection:item.inSection,index,ticket});
    }

    // Preserve document order even if the host replies out of order. A linked
    // image keeps its link action and does not enter the local gallery.
    function observePictures(box,item) {
      if (current.loading) return;
      gallery=[...box.querySelectorAll('[data-illustration]')];
      const pending=box.querySelectorAll('[data-picture]');
      if (!pending.length) return;
      const observer=pictureObserver=new IntersectionObserver(entries=>{
        if (observer!==pictureObserver) return;
        for (const {target,isIntersecting} of entries) if (isIntersecting) requestPicture(target,item);
      });
      for (const node of pending) observer.observe(node);
    }

    function displayPicture(data) {
      const pending=pictures.get(data.ticket);
      if (!pending || data.session!==session || data.sequence!==current?.sequence ||
          pending.item!==selectedItem() || pending.index!==data.index || pending.item.id!==data.id) return;
      pictures.delete(data.ticket);
      const {target}=pending;
      loading.delete(target);
      delete target.dataset.picture;
      if (!target.isConnected) return;
      const alt=target.textContent;
      const refresh=()=>{if (target===active && lightbox.open) show(target);};
      const release=()=>{
        if (!target.style.height) return;
        target.style.removeProperty('height');
        if (!target.style.length) target.removeAttribute('style');
      };
      const unavailable=()=>{
        release();
        target.className='md-alt';
        target.textContent=alt+' · '+t('图片不可用','Image unavailable');
        refresh();
      };
      if (!data.src) return unavailable();
      const image=el('img','');
      image.alt=alt;
      image.decoding='async';
      image.addEventListener('error',unavailable,{once:true});
      if (target.style.height) image.addEventListener('load',release,{once:true});
      image.src=data.src;
      target.className='md-picture';
      if (target.closest('.md-link')) return target.replaceChildren(image);
      const view=button('',()=>show(target));
      view.className='md-image';
      view.title=t('查看大图','Enlarge image')+' · '+alt;
      view.setAttribute('aria-haspopup','dialog');
      view.append(image);
      target.replaceChildren(view);
      refresh();
    }

    return {lightbox,clearPictures,observePictures,displayPicture};
  }

  function manualImage(item,token,inLink) {
    const src=item.markdown.images[token.index];
    const alt=token.alt || t('插图','Illustration');
    if (!src) {
      const label=el('span','md-alt',alt);
      if (item.markdown.pictures?.includes(token.index)) {
        label.dataset.picture=token.index;
        if (!inLink) label.dataset.illustration='';
        if (token.align) label.dataset.align=token.align;
        if (token.width) label.style.width=/\d$/.test(token.width) ? token.width+'px' : token.width;
      }
      return label;
    }
    const image=el('img','');
    image.alt=alt;
    image.loading='lazy';
    image.decoding='async';
    image.src=src;
    if (inLink) return image;
    const view=manualAction(item,'manualImage',token);
    view.className='md-image';
    view.title=t('打开大图','Open full-size image')+' · '+alt;
    view.append(image);
    return view;
  }

  function tableColumn(cell) {
    if (cell.dataset.column!==undefined) return Number(cell.dataset.column);
    return cell.cellIndex+(cell.parentElement.hasAttribute('data-group-label') ? 1 : 0);
  }

  function selectCell(cell) {
    cell.classList.add('md-active-cell');
    const header=cell.closest('table').tHead?.rows[0];
    if (!header) return;
    const left=tableColumn(cell),right=left+cell.colSpan;
    if (cell.dataset.column===undefined) header.cells[left]?.classList.add('md-active-column');
    else for (const th of header.cells) {
      const start=tableColumn(th);
      if (start<right && start+th.colSpan>left) th.classList.add('md-active-column');
    }
  }

  function labelColumns(table) {
    const headers=[...table.querySelectorAll('thead th')];
    const labels=headers.map(cell=>cell.textContent);
    const active=table.querySelector('tbody td .current-hit')?.closest('td');
    if (table.classList.contains('md-field-grid')) {
      if (labels.length>=2 && labels.length<=16 && labels.every((label,i)=>label===String(i)))
        table.classList.add('md-byte-grid');
      for (const cell of table.querySelectorAll('td')) {
        const col=tableColumn(cell);
        const start=labels[col],end=labels[col+cell.colSpan-1];
        cell.dataset.label=start && end && start!==end ? start+'–'+end : start || '';
      }
      if (active) selectCell(active);
      return;
    }
    let remaining=0,label;
    for (const row of table.querySelectorAll('tbody tr')) {
      if (remaining) {
        row.dataset.groupLabel=label;
        remaining--;
      } else if (row.cells[0]?.rowSpan>1) {
        remaining=row.cells[0].rowSpan-1;
        label=row.cells[0].textContent;
      }
      for (const cell of row.cells) cell.dataset.label=labels[tableColumn(cell)] || '';
    }
    if (active) selectCell(active);
  }

  // Indented code and fences without a verified copy range still have
  // visible source lines. Count from the right edge of the matching line:
  // Markdown may have removed quote markers, list prefixes or indentation.
  function codeMatch(item,{from,end,text}) {
    const at=item.point?.offset;
    if (!(at>=from && at<end)) return;
    const source=item.preview;
    let raw=from,rendered=0;
    while (raw<=at) {
      const stop=source.indexOf('\n',raw);
      const next=text.indexOf('\n',rendered);
      const limit=next<0 ? text.length : next;
      if (stop<0 || stop>=at) {
        const column=limit-((stop<0 ? source.length : stop)-at);
        if (column>=rendered && column+item.match.length<=limit &&
            text.startsWith(source.slice(at,at+item.match.length),column)) return column;
        return;
      }
      if (next<0) return;
      raw=stop+1;
      rendered=next+1;
    }
  }

  // Only the visible DOM owns the offset index. Never retain the chapters
  // that were closed or replaced by another search.
  const previewHits=new WeakMap();

  function indexMarks(marks,node,previous,offset) {
    let child=previous ? previous.nextSibling : node.firstChild;
    for (;child && marks.size<2048;child=child.nextSibling) {
      if (child.nodeName==='MARK') marks.set(offset,child);
      offset+=child.textContent.length;
    }
  }

  // Each source line may lose a different quote or indentation prefix.
  // Align the ends of the lines and verify the source before registering
  // a code hit. Inline API buttons keep their own click behavior.
  function indexExample(marks,card,{code,from},source) {
    if (!Number.isInteger(from) || marks.size>=2048) return;
    const local=new Map();
    indexMarks(local,card.querySelector('pre'),null,0);
    if (!local.size) return;
    let raw=from,stop=-1,limit;
    for (const [at,mark] of local) {
      if (marks.size>=2048 || at>=code.length) break;
      while (stop<at) {
        if (stop>=0) raw=limit+1;
        stop=code.indexOf('\n',stop+1);
        if (stop<0) stop=code.length;
        limit=source.indexOf('\n',raw);
        if (limit<0) limit=source.length;
      }
      const offset=limit-(stop-at);
      if (offset>=raw && source.startsWith(mark.textContent,offset)) marks.set(offset,mark);
    }
  }

  // A heading moves into the toolbar after rendering. Keep its marks in
  // the same group as the body. Tables can be reused independently.
  const rankedGroups=new WeakMap();
  const filteredRanks=new WeakMap();
  function registerMarks(owner,marks,ranks,scope) {
    const targets=[];
    for (const [offset,mark] of marks) {
      const rank=ranks.get(offset);
      if (rank===undefined || mark.closest('button')) continue;
      mark.dataset.rank=rank;
      targets.push(mark);
    }
    if (!targets.length) return;
    rankedGroups.set(owner,{targets});
    showMarkScope(owner,scope);
  }

  function showMarkScope(owner,scope) {
    const group=rankedGroups.get(owner);
    if (!group || group.scope===scope) return;
    if (scope && !filteredRanks.has(scope))
      filteredRanks.set(scope,new Map(scope.ids.map((id,i)=>[id,scope.first+i])));
    const ranks=filteredRanks.get(scope);
    for (const mark of group.targets) {
      const rank=ranks?.get(Number(mark.dataset.rank));
      if (rank===undefined) delete mark.dataset.filteredRank;
      else mark.dataset.filteredRank=rank;
    }
    group.scope=scope;
  }

  function chooseMark(event) {
    const mark=event.target.closest('mark[data-rank]:not(.current-hit)');
    if (!mark || event.defaultPrevented || !window.getSelection().isCollapsed) return;
    const item=selectedItem();
    if (!event.currentTarget.isConnected || !item?.markdown?.ranks) return;
    const rank=item.narrow ? mark.dataset.filteredRank : mark.dataset.rank;
    if (rank!==undefined) requestPoint(item,Number(rank),undefined,item.inSection,item.narrow?.filter);
  }

  function moveHighlight(prior,item) {
    if (!prior || !item.point || prior.windowId!==item.windowId || prior.preview!==item.preview || prior.match!==item.match ||
        prior.inSection!==item.inSection || prior.tableRows?.first!==item.tableRows?.first) return;
    const body=document.querySelector('.preview .manual-markdown');
    const owner=previewHits.has(body) ? body : body?.querySelector('td.md-active-cell')?.closest('table');
    const state=previewHits.get(owner);
    if (!state || state.item!==prior) return;
    const from=state.marks.get(prior.point.offset), to=state.marks.get(item.point.offset);
    if (!from?.classList.contains('current-hit') || !to ||
        to.textContent!==item.preview.slice(item.point.offset,item.point.offset+item.match.length)) return;
    if (owner===body && (prior.markdown!==item.markdown || Number(to.dataset.rank)!==item.point.at)) return;
    const before=from.closest('td'),after=to.closest('td');
    if (before!==after) {
      if (before) {
        before.classList.remove('md-active-cell');
        for (const th of before.closest('table').querySelectorAll('.md-active-column'))
          th.classList.remove('md-active-column');
      }
      if (after) selectCell(after);
    }
    from.classList.remove('current-hit');
    to.classList.add('current-hit');
    showMarkScope(owner,item.markScope);
    state.item=item;
    return state;
  }

  // History keeps the exact link, including repeated mentions of one chapter.
  // Validate the target on return because the indexed file may have changed.
  function contentsFilter(link) {
    const bar=link.closest('.md-directory,.md-contents')?.previousElementSibling;
    return bar?.matches('.contents-filter') ? bar : undefined;
  }

  // The parent bookmark owns the small, filtered directory in reading order.
  // Never retain an excerpt or DOM nodes in the history.
  const linkChapters=new WeakMap();
  const chapterDirectories=new WeakMap(),chapterIndices=new WeakMap();
  function chapterOrigin(control) {
    if (!chapterIndices.has(control)) {
      // A rendered heading can sit in the toolbar, outside the Markdown body.
      const links=control.closest('.preview').querySelectorAll('.md-link');
      links.forEach((link,i)=>chapterIndices.set(link,i));
    }
    const index=chapterIndices.get(control);
    const bar=contentsFilter(control);
    const origin={index,title:control.title,query:bar?.querySelector('input').value,
      scope:bar?.querySelector('select')?.value};
    const rows=chapterDirectories.get(control.closest('.md-directory,.md-contents'));
    if (!rows) return origin;
    const entries=[];
    for (const {row,link,group,chapter} of rows) {
      if (row.hidden || !chapter) continue;
      const caption=link.querySelector('small') ? link.firstChild.textContent : link.textContent.trim();
      entries.push({index:chapterIndices.get(link),title:link.title,caption,group,chapter});
    }
    const at=entries.findIndex(entry=>entry.index===index);
    if (entries.length>1 && at>=0) Object.assign(origin,{entries,at});
    return origin;
  }

  function currentDirectory() {
    const origin=history.at(-1)?.origin;
    if (within && origin?.entries?.[origin.at]?.chapter.file===within) return origin;
  }

  function showDirectory() {
    const origin=currentDirectory();
    directory.hidden=!origin || current.loading || !!input.value || !!subset;
    if (directory.hidden) {
      if (pickerToggle===directoryPosition) closePicker();
      return;
    }
    const {entries,at}=origin;
    const last=entries[origin.last];
    swapChapter.disabled=!last;
    swapChapter.textContent=last ? '⇄ #'+(origin.last+1) : '⇄';
    swapChapter.title=t('切回上次阅读的文章','Switch to the last chapter read')+(last ? ' · '+last.title : '');
    swapChapter.setAttribute('aria-label',swapChapter.title);
    directoryPosition.textContent=t('同目录','Contents')+' '+(at+1)+' / '+entries.length;
    directoryPosition.setAttribute('aria-label',directoryName+' · '+directoryPosition.textContent);
    for (const [control,entry] of [[previousChapter,entries[at-1]],[nextChapter,entries[at+1]]]) {
      control.disabled=!entry;
      control.title=control.textContent+(entry ? ' · '+entry.title : '');
      control.setAttribute('aria-label',control.title);
    }
  }

  // Retain only the last directory (at most 128 rows), outside history.
  let chapterRows;
  function chapterChoice(entry,at) {
    const {file,line,title}=entry.chapter;
    const rank='#'+(at+1);
    const label=entry.caption || title;
    const detail=file+' · L'+line;
    const choice=button('',()=>{
      const origin=currentDirectory();
      if (!historyList.contains(choice) || origin?.entries[at]!==entry) return;
      closePicker();
      if (at===origin.at) directoryPosition.focus({preventScroll:true});
      else stepChapter(at-origin.at,directoryPosition);
    });
    choice.title=[rank,label,detail].join(' · ');
    choice.append(el('span','',rank),el('strong','',label));
    if (entry.group) {
      choice.title=entry.group+' › '+choice.title;
      choice.append(el('small','section-path',entry.group));
    }
    choice.append(el('small','',detail));
    return {choice,rank,search:(choice.title+' '+title).toLowerCase()};
  }
  function pickChapter() {
    const origin=currentDirectory();
    if (!origin || directory.hidden || !current || current.loading) return;
    const {entries,at}=origin;
    if (chapterRows?.entries!==entries) chapterRows={entries,rows:entries.map(chapterChoice)};
    const {rows}=chapterRows;
    for (const [i,{choice}] of rows.entries()) {
      if (i===at) choice.setAttribute('aria-current','page');
      else choice.removeAttribute('aria-current');
    }
    const prompt=entries.some(entry=>entry.group) ? t('查分组、标题、路径或 #序号','Filter by group, title, path or #rank')
      : t('查标题、路径或 #序号','Filter by title, path or #rank');
    openPicker(directoryPosition,directoryName,prompt,()=>rows);
    if (pickerToggle===directoryPosition) {
      const active=rows[at].choice;
      historyList.scrollTop=active.offsetTop-(historyList.clientHeight-active.offsetHeight)/2;
    }
  }

  // Keep only small reading positions. The host still supplies the live
  // chapter and its source actions, even on a return trip. Two links to
  // separate headings in one file have independent positions.
  const chapterPositions=new Map();
  function saveChapter(entry) {
    const item=selectedItem();
    if (!item || !Number.isInteger(fileIndex)) return;
    const heights=Array.from(document.querySelectorAll('.preview [data-illustration]'),
      node=>node.classList.contains('md-picture') ? node.getBoundingClientRect().height : 0);
    chapterPositions.delete(entry);
    chapterPositions.set(entry,{index:fileIndex,selected,wide:wide.matches,inSection:item.inSection,
      width:window.innerWidth,heights,
      scroll:matches.scrollTop,offset:wide.matches ? reader.scrollTop : window.scrollY});
    if (chapterPositions.size>8) chapterPositions.delete(chapterPositions.keys().next().value);
  }

  // Without a placeholder, restoring a deep scroll skips over the thumbnail
  // and the intersection observer can never request the image again.
  function reservePictures(box,position) {
    if (position?.width!==window.innerWidth || !position.heights?.length) return;
    box.querySelectorAll('[data-illustration]').forEach((node,i)=>{
      if (!position.heights[i] || !node.hasAttribute('data-picture')) return;
      node.className='md-picture';
      node.style.height=position.heights[i]+'px';
    });
  }

  function stepChapter(delta,control) {
    const origin=currentDirectory();
    if (!origin || directory.hidden || !current || current.loading) return;
    const at=origin.at+delta;
    const next=origin.entries[at];
    if (!next) return;
    // Siblings share one Back step. Return to the last link read.
    saveChapter(origin.entries[origin.at]);
    const position=chapterPositions.get(next);
    history.at(-1).origin={...origin,last:origin.at,at,index:next.index,title:next.title,moved:true};
    rememberSearch();
    within=next.chapter.file;
    showIndex(position?.index ?? next.chapter.index);
    if (position) Object.assign(restore,position);
    restore.chapterControl=control || (delta>0 ? nextChapter : previousChapter);
  }

  function restoreChapter(box,origin) {
    if (!origin || !box) return;
    const link=box.querySelectorAll('.md-link')[origin.index];
    if (!link || link.title!==origin.title) return;
    const bar=contentsFilter(link);
    if (bar && (origin.query || origin.scope)) {
      const field=bar.querySelector('input'),scope=bar.querySelector('select');
      if (scope && origin.scope) {
        scope.value=origin.scope;
        if (scope.selectedIndex<0) scope.selectedIndex=0;
      }
      field.value=origin.query || '';
      field.dispatchEvent(new Event('input'));
    }
    link.focus({preventScroll:true});
    if (origin.moved) link.scrollIntoView({block:'nearest'});
  }

  // Only a heading followed by one sublist, or a standalone local link,
  // can be part of a directory. Never hide surrounding prose while filtering.
  function collectChapters(list,rows,groups,group='') {
    for (const row of list.children) {
      const nested=row.lastElementChild;
      if (nested?.matches('ul,ol')) {
        if (row.lastChild!==nested || row.querySelectorAll(':scope > ul,:scope > ol').length!==1) return false;
        const parts=[];
        for (const part of row.childNodes) {
          if (part===nested) break;
          if (part.nodeType===1 && (part.matches('button') || part.querySelector('button'))) return false;
          parts.push(part.textContent);
        }
        const name=parts.join('').trim();
        const path=group ? group+' › '+name : name;
        const start=rows.length;
        if (!name || !collectChapters(nested,rows,groups,path)) return false;
        groups.push({row,children:[...nested.children],path,start,end:rows.length});
      } else {
        const links=row.querySelectorAll('.md-link');
        const link=links[0],chapter=linkChapters.get(link);
        if (links.length!==1 || !chapter || row.querySelector('ul,ol') ||
          row.textContent.trim()!==link.textContent.trim()) return false;
        rows.push({link,row,chapter,group});
      }
    }
    return true;
  }

  // Capture each subtree as a contiguous interval of chapter links. A
  // nested group includes its children even if headings share a name.
  function directoryScope(groups,total) {
    const branches=groups.filter(group=>group.end-group.start<total);
    if (!branches.length) return;
    branches.sort((a,b)=>a.start-b.start || b.end-a.end);
    const label=t('全部分组','All groups');
    const select=el('select','contents-scope');
    select.setAttribute('aria-label',t('按目录分组筛选','Filter by directory group'));
    select.add(new Option(label,''));
    for (const {path,start,end} of branches) {
      select.add(new Option(path+' · '+(end-start),JSON.stringify([path,start,end])));
    }
    return {select,selected:()=>branches[select.selectedIndex-1]};
  }

  function prepareDirectory(list) {
    const rows=[],groups=[];
    const links=list.querySelectorAll('.md-link');
    if (list.classList.contains('md-contents')) {
      for (const link of links) rows.push({link,row:link.closest('li'),chapter:linkChapters.get(link)});
    } else {
      if (links.length<2 || links.length>128 || list.querySelector('img,pre,hr,.md-contents,[data-picture]') ||
        !collectChapters(list,rows,groups)) return;
      list.classList.add('md-directory');
      for (const {row} of groups) row.classList.add('md-directory-group');
    }
    if (rows.length<=128) chapterDirectories.set(list,rows);
    if (rows.length<=12) return;
    for (const entry of rows) {
      const {link,chapter,group}=entry;
      entry.text=[group,link.textContent,chapter?.title,chapter?.file].join(' ').toLowerCase();
    }
    const field=el('input','');
    field.type='search';
    field.placeholder=groups.length ? t('筛选分组、标题或路径','Filter groups, titles or paths')
      : t('筛选目录标题或路径','Filter titles or paths');
    field.setAttribute('aria-label',field.placeholder);
    const count=el('small','');
    count.setAttribute('role','status');
    const bar=el('div','contents-filter');
    const scope=directoryScope(groups,rows.length);
    if (scope) {
      bar.append(scope.select);
      scope.select.onchange=apply;
    }
    bar.append(field,count);
    list.before(bar);
    let visible;
    function apply() {
      const words=field.value.trim().toLowerCase().split(/\s+/);
      const branch=scope?.selected();
      if (scope) scope.select.title=branch?.path || scope.select.options[0].text;
      visible=[];
      for (const [i,entry] of rows.entries()) {
        const hidden=(branch && (i<branch.start || i>=branch.end)) || words.some(word=>!entry.text.includes(word));
        if (!hidden) visible.push(entry);
        if (entry.row.hidden!==hidden) entry.row.hidden=hidden;
      }
      // Child groups are registered first, so empty ancestors disappear too.
      for (const {row,children} of groups) {
        const hidden=children.every(child=>child.hidden);
        if (row.hidden!==hidden) row.hidden=hidden;
      }
      count.textContent=visible.length+' / '+rows.length;
    }
    field.addEventListener('input',apply);
    field.addEventListener('keydown',event=>{
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key==='Escape' && field.value) {
        field.value='';
        apply();
      } else if (event.key==='Escape' && scope?.selected()) {
        scope.select.selectedIndex=0;
        apply();
      } else if (event.key==='Enter') visible[0]?.link.click();
      else if (event.key==='ArrowDown') visible[0]?.link.focus();
      else return;
      event.preventDefault();
    });
    apply();
  }

  const noticeLabels={
    note:t('注意','Note'), tip:t('提示','Tip'), important:t('重要','Important'),
    warning:t('警告','Warning'), caution:t('小心','Caution'), hint:t('提示','Hint'),
    attention:t('请注意','Attention'), danger:t('危险','Danger'), error:t('错误','Error')
  };

  function renderMarkdown(box,item,prior) {
    const reuse=moveHighlight(prior,item);
    const {ranks}=item.markdown;
    if (ranks) box.addEventListener('click',chooseMark);
    if (reuse?.body) {
      if (reuse.heading) box.querySelector('.preview-title').replaceWith(reuse.heading);
      box.append(reuse.body);
      return;
    }
    const body=el('div','manual-markdown');
    if (item.file.endsWith('.rst')) body.classList.add('rst');
    const refs=new Set(item.references), noRefs=new Set();
    const examples=new Map(item.examples?.map((sample,i)=>[sample.start,i]));
    // Prose, tables and copyable code share one bounded source-offset index.
    const together=Boolean(ranks);
    const passage=new Map();
    let sourceRanks;
    function register(owner,marks) {
      if (!ranks || !marks.size) return;
      sourceRanks ??= new Map(ranks.matches.map((offset,i)=>[offset,ranks.first+i]));
      registerMarks(owner,marks,sourceRanks,item.markScope);
    }
    let parent=body, inLink=false, table;
    const {tokens}=item.markdown;
    for (let i=0;i<tokens.length;i++) {
      if (i===reuse?.start) {
        parent.append(reuse.table);
        i=reuse.end;
        continue;
      }
      const token=tokens[i];
      const {tag,nesting}=token;
      if (nesting<0) {
        if (tag==='a') inLink=false;
        if (tag==='table') {
          labelColumns(parent);
          if (!together) {
            register(parent,table.marks);
            if (table.marks.has(item.point?.offset) && !parent.querySelector('button,img')) {
              previewHits.set(parent,{...table,table:parent,end:i,item});
            }
          }
          table=undefined;
        }
        parent=parent.parentElement;
      } else if (nesting>0) {
        if (tag==='table') table={start:i,marks:together ? passage : new Map()};
        const node=tag==='a' ? manualAction(item,'manualLink',token) : el(tag,'');
        if (token.groupLabel) node.append(t('接口组','API group')+' · ');
        if (tag==='a') {
          node.className='md-link';
          inLink=true;
        }
        if (token.start!==undefined) node.start=token.start;
        if (token.align) node.dataset.align=token.align;
        if (token.rowSpan) node.rowSpan=token.rowSpan;
        if (token.notice) node.dataset.notice=token.notice;
        if (token.contents) node.classList.add('md-contents');
        if (token.pattern) node.classList.add('contents-pattern');
        if (token.simple) node.classList.add('md-simple-grid');
        if (token.fieldColumns) {
          node.className='md-field-grid';
          if (token.fieldColumns>12) node.classList.add('md-field-wide');
        }
        if (token.colSpan) node.colSpan=token.colSpan;
        if (token.column!==undefined) node.dataset.column=token.column;
        if (token.columnWidth) node.style.setProperty('--manual-column',token.columnWidth+'%');
        parent.append(node);
        parent=node;
      } else if (tag==='img') parent.append(manualImage(item,token,inLink));
      else if (tag==='br' || tag==='hr') {
        parent.append(el(tag,''));
        // Collapsed tables use header text as each cell's accessible label.
        if (tag==='br' && parent.closest('th')) parent.append(' ');
      }
      else if (tag==='pre') {
        const at=examples.get(token.start);
        if (at===undefined) {
          const block=el('pre','');
          renderPassage(block,item,token.text,codeMatch(item,token),noRefs,true);
          parent.append(block);
        } else {
          const sample=item.examples[at];
          const card=exampleCard(item,sample,at,refs);
          if (together) indexExample(passage,card,sample,item.preview);
          parent.append(card);
        }
      } else {
        const node=tag==='code' ? el('code','') : parent;
        // A custom heading is source text. Keep a standard directive verbatim
        // only when a search needs to mark the exact spelling in the source.
        const notice=parent.matches('strong:first-child') && parent.parentElement?.dataset.notice;
        if (noticeLabels[notice] && !(item.match && token.text.toLowerCase().includes(item.match.toLowerCase()))) {
          parent.textContent=noticeLabels[notice];
          continue;
        }
        const offset=item.point?.offset-token.offset;
        const active=offset+item.match.length<=token.text.length ? offset : undefined;
        const previous=node.lastChild;
        renderPassage(node,item,token.text,active,inLink ? noRefs : refs,true);
        if (Number.isInteger(token.offset)) {
          if (table && parent.closest('td')) indexMarks(table.marks,node,previous,token.offset);
          else if (!table && ranks && !inLink) indexMarks(passage,node,previous,token.offset);
        }
        if (node!==parent) parent.append(node);
      }
    }
    for (const list of body.querySelectorAll('ul,ol')) {
      if (!list.parentElement.closest('.md-directory,.md-contents')) prepareDirectory(list);
    }
    register(body,passage);
    // The search runs on source, including image paths, link destinations,
    // markup and escaped text which have no visible rendered equivalent.
    const heading=body.firstElementChild;
    if (item.point && !body.querySelector('.current-hit')) {
      const at=item.point.offset;
      const start=Math.max(0,at-65,item.preview.lastIndexOf('\n',at-1)+1);
      const raw=item.preview.slice(start,at+item.match.length+65).split('\n')[0];
      const context=el('div','md-source-hit');
      renderPassage(context,item,raw,at-start,noRefs,true);
      body.prepend(context);
    }
    const title=heading?.matches('h1,h2,h3,h4,h5,h6') ? heading : undefined;
    if (together && passage.has(item.point?.offset) && !body.querySelector('.md-source-hit')) {
      previewHits.set(body,{item,body,heading:title,marks:passage});
    }
    if (title) {
      heading.className='preview-title';
      box.querySelector('.preview-title').replaceWith(heading);
    }
    if (item.edition==='guide' && !item.clipped) compareAllocators(body,{el,button,t});
    box.append(body);
  }

  function renderExamples(box,item) {
    const refs=new Set(item.references);
    let start=0;
    // The result heading is already visible above the excerpt.
    if ((kind!=='example' || item.inSection) && item.examples && item.file.endsWith('.rst') && item.preview.startsWith(item.title+'\n')) {
      const heading=item.preview.match(/^[^\n]+\n([=~^*#"+_-])\1{2,}[ \t]*\n\s*/);
      if (heading && !(item.point?.offset<heading[0].length)) start=heading[0].length;
    }
    const paragraph=end=>{
      const raw=item.preview.slice(start,end);
      if (!raw.trim()) return;
      const block=el('pre',item.examples ? 'manual-prose' : '');
      renderPassage(block,item,raw,item.point?.offset-start,refs,item.kind==='api');
      box.append(block);
    };
    for (const [index,example] of (item.examples || []).entries()) {
      paragraph(example.start);
      box.append(exampleCard(item,example,index,refs));
      start=example.end;
    }
    paragraph(item.preview.length);
  }

  function copied(data) {
    if (!current || data.session!==session || data.sequence!==current.sequence) return;
    const item=current.items.find(row=>row.id===data.id);
    if (!item || identity(item)!==selected || data.at!==(item.point?.at ?? 0) || data.inSection!==item.inSection) return;
    const copy=[...document.querySelectorAll('.example-tools button:not(.example-apis)')].find(node=>Number(node.dataset.index)===data.index);
    if (!copy) return;
    copy.textContent=data.ok ? t('已复制','Copied') : t('复制失败，重试','Copy failed, retry');
    clearTimeout(copy.resetTimer);
    copy.resetTimer=setTimeout(()=>{copy.textContent=t('复制示例','Copy example');},2000);
  }

  function dependencyLinks(item) {
    const box=el('div','api-dependencies');
    box.append(el('small','',t('标注依赖','Declared dependencies')));
    for (const {name,line} of item.dependencies) {
      const pair=el('span','');
      const active=kind==='dependency' && input.value.trim().toLowerCase()===name.toLowerCase();
      const option=active ? el('strong','',name) : button(name,()=>lookup(item,'dependency',name));
      option.className='api-dependency';
      if (!active) option.title=t('查当前构建值和依赖此配置的接口','Check the build value and APIs depending on')+' · '+name;
      const jump=button('L'+line+' ↗',()=>{
        if (current?.items.includes(item)) host.postMessage({type:'open',id:item.id,session,
          sequence:current.sequence,annotation:'dependency',name});
      });
      jump.className='dependency-line';
      jump.title=t('打开头文件中的依赖标注','Open dependency in header')+' · '+name+' · L'+line;
      jump.setAttribute('aria-label',jump.title);
      pair.append(option,jump);
      box.append(pair);
    }
    return box;
  }

  // Reuse the picker's rank for this exact source hit. Switching the F3
  // scope keeps the table, its links, the open comparison and scroll intact.
  function sectionFilter(tools,item,cell) {
    const filter=item.narrow?.filter || '';
    const {active,all,suffix}=columnTerms(filter);
    const hasColumn=cell && (cell.parentElement.cells.length>1 || tableColumn(cell)>0) && !current.loading;
    function switchScope(control,target) {
      if (item!==selectedItem() || pendingPoint || matchDialog.open || !control.isConnected) return;
      if (!target) return applyRank();
      listScope={type:'matchPage',item,index:item.point.at,control,columnFilter:target,applyRank};
      requestMatches(0,false,'column');
    }
    function applyRank(narrow,scope) {
      item.narrow=narrow;
      item.markScope=scope;
      for (const group of tools.closest('.preview').querySelectorAll('.manual-markdown,.manual-markdown table'))
        showMarkScope(group,scope);
      tools.querySelector('.match-walk').replaceWith(matchTools(item));
      tools.querySelector('.match-column-toggle').remove();
      tools.querySelector('.clear-section')?.remove();
      sectionFilter(tools,item,cell);
      tools.querySelector('.match-column-toggle').focus({preventScroll:true});
    }
    if (hasColumn) {
      const n=tableColumn(cell)+1;
      const title=cell.dataset.label || '';
      const target=active ? all : '@col:'+n+suffix;
      const label=active?t('第 '+n+' 列 ×','Column '+n+' ×'):
        cell.colSpan>1?t('起始列 '+n,'Start column '+n):t('仅第 '+n+' 列','Only column '+n);
      const toggle=button(label,()=>switchScope(toggle,target));
      toggle.className='match-column-toggle';
      toggle.title=(active?t('恢复全部列','Restore all columns'):toggle.textContent)+(title?' · '+title:'');
      toggle.setAttribute('aria-label',toggle.title);
      toggle.setAttribute('aria-pressed',String(!!active));
      toggle.disabled=target.length>matchFilter.maxLength;
      tools.append(toggle);
    }
    const rest=hasColumn ? all : filter;
    if (rest) {
      const clear=button('',()=>hasColumn ? switchScope(clear,active) : requestPoint(item,item.point.at));
      clear.className='clear-section';
      clear.title=(active && hasColumn ? t('移除筛选条件','Remove filter term') : t('清除本节筛选','Clear section filter'))+' · '+rest;
      clear.setAttribute('aria-label',clear.title);
      clear.append(el('span','',rest),el('span','','×'));
      tools.append(clear);
    }
  }

  function lineLabel(item, list=false) {
    if (list && within && item.kind==='doc' && item.edition) return '';
    if (item.kind!=='doc' || !item.edition) return 'L'+item.line;
    if (item.edition==='missing') return t('缺少译文','Unavailable');
    return item.edition==='guide' ? t('选型导读','Practical guide') : t('中文译文','Translation');
  }

  function fileLabel(cls,file,location) {
    const label=el('small',cls+' file-label');
    const split=file.lastIndexOf('/')+1;
    const path=el('span','file-path');
    if (split) path.append(el('span','file-directory',file.slice(0,split)));
    path.append(el('span','file-leaf',file.slice(split)));
    label.append(path,el('span','file-location',' · '+location));
    label.title=label.textContent;
    return label;
  }
  function resultLocation(item) {
    const label=lineLabel(item,true);
    return within ? el('small','where',label) : fileLabel('where',item.file,label);
  }

  function readingLinks(item) {
    const label=t('本篇还有','More in this article');
    const links=el('div','related-sections');
    links.setAttribute('role','navigation');
    links.setAttribute('aria-label',label);
    links.append(el('strong','',label));
    for (const chapter of item.reading) {
      const link=manualAction(item,'manualLink',{chapter});
      link.className='md-link';
      link.append(el('small','',String(chapter.index+1).padStart(2,'0')),el('span','',chapter.title));
      links.append(link);
    }
    return links;
  }

  function previewOf(item,previous,prior) {
    const box=el('div','preview');
    const tools=el('div','preview-tools');
    const jump=button(t('打开原文','Open file')+' ↗',()=>open(item));
    jump.setAttribute('aria-label',jump.textContent+' · '+item.file+(item.kind==='doc' && item.edition ? '' : ' · L'+item.line));
    const title=el('strong','preview-title',item.title);
    const scrollingTitle=item.markdown && item.point?.total>1;
    if (!scrollingTitle) tools.append(title);
    tools.append(jump);
    saved.addButton(tools,item);
    const example=kind==='example';
    if (!current.loading && (example || (item.expandable && (item.clipped || item.inSection)))) {
      const label=example
        ? (item.inSection ? t('只看示例','Example only') : t('查看正文','Show context'))
        : (item.inSection ? t('收起本节','Collapse section') : t('展开本节','Expand section'));
      const toggle=button(label,()=>changeContext(item,!item.inSection));
      toggle.className='example-context';
      toggle.setAttribute('aria-expanded',String(Boolean(item.inSection)));
      toggle.title=example ? t('在所属章节与当前示例之间切换，保留匹配位置','Toggle section context at the same example match')
        : t('在本节全文和预览片段之间切换，保留匹配位置','Toggle between the full section and excerpt at the current match');
      tools.append(toggle);
    }
    if (item.point?.total>1 && !current.loading) tools.append(matchTools(item),matchListToggle(item));
    const point=item.linkRef || item.typeRef || item.point;
    const version=item.version ? ' · Zephyr '+item.version : '';
    const edition=item.edition==='api' ? ' · '+t('中文摘要','Translated summary')
      : item.kind==='api' && item.edition==='missing' ? ' · '+t('缺少摘要','Summary unavailable') : '';
    const address=lineLabel(item)+(!item.edition && point ? ':'+(point.column+1) : '')+edition+version;
    const source=el('div','source');
    source.append(fileLabel('address',item.file,address));
    if (item.group && !group && !current.loading) {
      const peers=button(t('同组接口','API group')+' · '+item.group.total,()=>browse(item,item.group));
      peers.className='browse-group';
      peers.title=item.group.title+' · '+item.file;
      peers.setAttribute('aria-label',peers.textContent+' · '+item.group.title);
      source.append(peers);
    }
    if (item.outline && !within && !current.loading) {
      const label=item.kind==='api' ? t('同一头文件','Header APIs') : t('本篇目录','Contents');
      const browseFile=button(label+' · '+item.outline.total,()=>browse(item));
      browseFile.className='browse-file';
      browseFile.title=t('按源码顺序浏览和搜索','Browse and search in source order')+' · '+item.file;
      source.append(browseFile);
    }
    if (item.kind==='api' && !current.loading && item.title.length<=input.maxLength) {
      const count=item.exampleCount;
      const label=count===0 ? t('未收录示例','No indexed examples') :
        t('查示例','Find examples')+(count===undefined ? '' : ' · '+count);
      const find=button(label,()=>lookup(item,'example',item.title));
      find.className='find-examples';
      find.disabled=count===0;
      find.title=(count===0 ? t('当前索引没有匹配的完整代码块','No matching complete code block in this index') :
        t('查看完整代码示例','Browse complete examples'))+' · '+item.title;
      source.append(find);
      if (item.backlinks) {
        const related=button(t('引用此 API','Referenced by')+' · '+item.backlinks,()=>lookup(item,'backlink',item.title));
        related.className='find-backlinks';
        related.title=filters.get('backlink').title+' · '+item.title;
        source.append(related);
      }
    }
    if (item.parents?.length && !current.loading) {
      const path=el('div','chapter-parents');
      path.setAttribute('role','navigation');
      path.setAttribute('aria-label',t('上级章节','Parent sections'));
      for (const parent of item.parents) {
        const jump=button(parent.title,()=>browse(item,undefined,parent));
        jump.title=parent.title+' · L'+parent.line;
        jump.setAttribute('aria-label',jump.title);
        path.append(jump);
      }
      box.append(path);
    }
    box.append(tools,source);
    if (item.referenceOnly) {
      const warning=el('p','edition-note',t(
        '参考译文。当前工程原文与翻译依据未能匹配，版本差异请通过“打开原文”核对。',
        'Reference translation. The local source could not be matched to this edition. Use “Open file” to check differences.'));
      warning.setAttribute('role','note');
      box.append(warning);
    }
    if (scrollingTitle) box.append(title);
    if (item.isr && !current.loading) {
      const tag=button(item.isr.marker+' · L'+item.isr.line+' ↗',()=>{
        if (current?.items.includes(item)) host.postMessage({type:'open',id:item.id,session,sequence:current.sequence,annotation:'isr'});
      });
      tag.className='isr-tag';
      tag.title=t('查看中断标注及调用条件原文','Open the ISR annotation and its conditions');
      tag.setAttribute('aria-label',tag.title+' · '+tag.textContent);
      source.append(tag);
    }
    if (item.dependencies?.length && !current.loading) box.append(dependencyLinks(item));
    const types=item.signatureTypes?.filter(name=>name!==item.typeRef?.name);
    if (types?.length && !current.loading) {
      const links=el('div','signature-types');
      links.append(el('small','',t('按类型查接口','APIs by type')));
      for (const name of types) {
        const find=button(name,()=>lookup(item,'type',name));
        find.className='api-reference';
        find.title=t('查找签名中使用该类型的接口','Find APIs using this type in their signature')+' · '+name;
        links.append(find);
      }
      box.append(links);
    }
    if (item.linkRef) {
      const note=el('div','return-reason');
      highlight(note,item.snippet,item.linkRef.name);
      box.append(note);
    }
    if (item.error) {
      const note=el('div','return-reason');
      note.append(el('strong','',item.error.code),' ',item.snippet.slice(item.error.code.length).trim());
      box.append(note);
    }
    if (item.tableRows) {
      const {first,last,total}=item.tableRows;
      box.append(el('small','address',t('表格第 '+first+'–'+last+' 行，共 '+total+' 行',
        'Table rows '+first+'–'+last+' of '+total)));
    } else if (item.clipped && !item.expandable) box.append(el('small','address',t('仅显示匹配片段，打开原文查看完整内容。','Excerpt only. Open the file for the full text.')));
    if (item.settings?.length) box.append(sectionControl(item,previous));
    const formatted=item.kind==='api' && apiPreview(item);
    if (formatted) box.append(formatted);
    else if (item.markdown) {
      renderMarkdown(box,item,prior);
      if (item.markdown.pictures?.length) observePictures(box,item);
    }
    else renderExamples(box,item);
    if (item.point?.total>1) sectionFilter(tools,item,box.querySelector('td.md-active-cell'));
    if (item.markdown && !item.clipped && (item.kind==='guide' || item.kind==='doc'))
      tools.append(document.createElement('manual-passage'));
    if (item.reading && !item.clipped && !current.loading && !within) box.append(readingLinks(item));
    return box;
  }

  function markChapter(row,item) {
    const head=row.firstElementChild;
    if (!head.classList.contains('chapter-row')) return;
    head.setAttribute('aria-current','location');
    for (const parent of item.parents || []) {
      const parentRow=results.children[parent.index-current.start];
      parentRow?.firstElementChild.classList.add('on-path');
    }
  }

  function selectResult(row,scroll=false) {
    clearPictures();
    const activeApi=apiPanel?.item===selectedItem() ? apiPanel?.position() : undefined;
    apiPanel=undefined;
    closeMatchList();
    pendingPoint=undefined;
    updateWalk(row);
    if (scroll) {automatic=false;editing=false;}
    // Restore a comparison only after the worker supplies the right excerpt.
    const previous=restore?.section && !restore.at && !restore.inSection
      ? {...restore.section,wide:restore.wide,offset:restore.offset} : comparisonView();
    if (comparison && current && row?.dataset.key!==previous?.key)
      host.postMessage({type:'compareSettings',session,sequence:current.sequence,id:null});
    comparison=undefined;
    const last=results.querySelector('[open]');
    if (last) {
      last.open=false;
      if (last.firstElementChild.hasAttribute('aria-current')) {
        last.firstElementChild.removeAttribute('aria-current');
        for (const parent of results.querySelectorAll('.chapter-row.on-path')) parent.classList.remove('on-path');
      }
      last.querySelector('.preview')?.remove();
    }
    reader.replaceChildren();
    selected=undefined;
    if (!row || !current) return;
    selected=row.dataset.key;
    row.open=true;
    const item=current.items[Number(row.dataset.index)];
    markChapter(row,item);
    if (within) fileIndex=group ? item.group?.index : item.outline?.index;
    const box=previewOf(item,previous);
    if (wide.matches) {
      reader.append(box);
      reader.scrollTop=0;
    } else row.append(box);
    if (restore?.selected===selected && !restore.at && !restore.inSection) {
      reservePictures(box,restore);
      restoreApi(item,box,restore.api);
    }
    else if (last===row) restoreApi(item,box,activeApi);
    if (scroll) {
      // Keep the setting and the first paragraph together on a narrow split.
      if (!wide.matches && !setting.hidden && row===results.firstElementChild) window.scrollTo(0,0);
      else revealTitle(row);
    }
    if (!restore?.selected && !current.loading && (item.matchedReturnCode || item.focusReturns)) revealReturn(box);
  }
  function placeDirectory(panel) {
    if (bookLayout.matches && workspace.classList.contains('reading-file')) workspace.prepend(panel);
    else matches.insertBefore(panel,results);
  }
  bookLayout.addEventListener('change',()=>{
    if (!topicReader) return;
    const panel=workspace.querySelector('.catalog-directory');
    if (panel) placeDirectory(panel);
  });
  wide.addEventListener('change',()=>{
    if (kind==='catalog') return;
    toggleTools(false);
    const active=results.querySelector('.hit[open]');
    const box=workspace.querySelector('.preview');
    if (!box || !active) {
      if (wide.matches && results.firstElementChild?.matches('.hit')) selectResult(results.firstElementChild);
      return;
    }
    // Keep live forms, open examples and the actual paragraph being read.
    const focus=box.contains(document.activeElement) ? document.activeElement : undefined;
    (wide.matches ? reader : active).append(box);
    if (wide.matches) reader.scrollTop=0;
    else revealTitle(active);
    reflow.restore();
    focus?.focus({preventScroll:true});
  });

  function chapterRow(head,item,index,tag) {
    const parents=item.parents || [];
    head.className='chapter-row';
    head.dataset.level=Math.min(5,parents.length);
    const path=parents.map(parent=>parent.title);
    // A page can start inside a subsection. Keep its context once, without
    // repeating the same breadcrumb under each sibling in source order.
    if (!index && parents.length) head.append(sectionPath(path.join(' › ')));
    head.title=[...path,item.title].join(' › ');
    head.setAttribute('aria-label',tag+' · '+head.title+' · '+lineLabel(item));
  }

  function result(item,index) {
    const row = el('details','hit');
    row.dataset.key=identity(item);
    row.dataset.index=index;
    const head = el('summary','');
    const name = el('strong','');
    highlight(name,item.title,item.match);
    const tag=within ? String(current.start+index+1) : kinds[item.kind];
    head.append(el('small','kind '+item.kind,tag),name);
    if (item.kind==='api') {
      // In a single column the existing disclosure doubles as a way back
      // to this result. Its rank belongs to the active filter, across pages.
      head.className='api-summary';
      name.title=item.title;
      const rank=(current.start+index+1)+' / '+current.counts[kind];
      const back=el('span','result-back',t('‹ 返回结果','‹ Results'));
      back.title=t('返回结果','Back to results');
      head.append(back,el('small','result-rank',rank));
    }
    if (within && !input.value && !subset && (item.kind==='guide' || item.kind==='doc')) {
      chapterRow(head,item,index,tag);
    } else if (item.parents?.length) head.append(sectionPath(item.parents.map(parent=>parent.title).join(' › ')));
    if (!within || input.value) {
      // RST excerpts can start with the same heading shown above. Keep
      // both lines of the result for the passage that follows it.
      let passage=item.snippet;
      if (item.kind==='doc' && item.file.endsWith('.rst') && item.preview?.startsWith(item.title+'\n') &&
          (passage===item.title || passage.startsWith(item.title+' '))) {
        passage=passage.slice(item.title.length).trimStart();
      }
      if (passage) {
        const snippet = el('div','excerpt');
        highlight(snippet,passage,item.match);
        head.append(snippet);
      }
    }
    head.append(resultLocation(item));
    head.addEventListener('click',event=>{
      event.preventDefault();
      if (wide.matches && row.open) {automatic=false;return;}
      if (row.open && item.kind==='api') {
        selectResult(undefined,true);
        revealTitle(row);
        head.focus({preventScroll:true});
        return;
      }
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
    const target=previous?.index!==undefined && rows[previous.index-data.start];
    if (target) row=target;
    if (!row && wide.matches) row=rows[0];
    results.replaceChildren(...rows);
    if (topicReader) showTopicReader();
    selectResult(row,!!target);
    if (target && previous.focus) {
      const focus=matches.offsetWidth ? target.querySelector('summary') : reader;
      focus.focus({preventScroll:true});
    }
    if (target && previous.chapterControl && !directory.hidden) {
      if (more.offsetWidth) toggleTools(true);
      const control=previous.chapterControl;
      const fallback=control===nextChapter ? previousChapter : nextChapter;
      (control.disabled ? fallback : control).focus({preventScroll:true});
    }
    if (target && previous.walk && !data.loading) finishWalk(previous.walk.control,previous.walk.inSection);
    if (key && key===selected) {
      if ((previous?.at || previous?.inSection || previous?.narrow) && !data.loading)
        requestPoint(data.items[Number(row.dataset.index)],previous.narrow?.at ?? previous.at ?? 0,
          previous,previous.inSection,previous.narrow?.filter);
      if (previous?.wide===wide.matches) {
        matches.scrollTop=previous.scroll;
        if (!wide.matches) window.scrollTo(0,previous.offset);
        else reader.scrollTop=previous.offset;
      } else if (previous) row.querySelector('summary').scrollIntoView({block:'nearest'});
      else reader.scrollTop=offset;
      if (!data.loading && !previous?.at && !previous?.inSection && !previous?.narrow)
        restoreChapter(document.querySelector('.preview'),previous?.origin);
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
    if (topicReader && !data.loading) {
      if (previous?.jump) topics.focusRow(workspace,previous);
      if (previous?.bookControl) {
        if (more.offsetWidth) toggleTools(true);
        const picker=outline.querySelector('.topic-books');
        const control=picker.querySelector(previous.bookControl);
        (control.disabled ? picker.querySelector('select') : control).focus({preventScroll:true});
      }
    }
    if (!data.loading) {restore=undefined;automatic=false;}
    if (focus && !reading) rows.find(row=>row.dataset.key===focus)?.querySelector('summary')?.focus({preventScroll:true});
  }

  function resultPages(data,total) {
    pages.replaceChildren();
    if (!(total>pageSize)) return;
    const {start}=data;
    function go(offset) {
      if (current!==data || offset<0 || offset>=total || offset===start) return;
      rememberSearch();
      showIndex(offset,true,subset);
    }
    const prev=button(t('上一页','Previous'),()=>go(start-pageSize));
    const next=button(t('下一页','Next'),()=>go(start+pageSize));
    prev.disabled=!start;
    const length=data.catalog?.entries.length ?? data.items.length;
    next.disabled=start+length>=total;
    const range=el('span','',(start+1)+'–'+(start+length));
    const label=el('span','page-range');
    label.append(range,' / '+total);
    pages.append(prev);
    if (total>2*pageSize && !data.loading) {
      label.style.minWidth=(3*String(total).length+3)+'ch';
      const seek=pageSlider('result-seek',range,start,total,pageSize,go);
      pages.append(seek);
    }
    pages.append(label,next);
  }
  // Directory clicks keep the last document visible while the worker resolves
  // a page of titles. Only reading a document is a visit, never this lookup.
  function requestTopic(scope,at,control) {
    clearTimeout(timer);
    const page=Math.floor(at/pageSize);
    const visit=control ? undefined : {...bookmark(),jump:scope.jump,readLabel:scope.readLabel};
    pendingTopic={scope,at,control,page,visit};
    progress.hidden=false;
    host.postMessage({type:'search',kind:'catalog',query:'',topic:scope.id,subtopic:scope.filter,page});
  }

  function receiveTopic(data) {
    const {scope,at,control,page,visit}=pendingTopic;
    if (!data.catalog || data.loading || data.query || data.page!==page ||
        data.topic!==scope.id || data.subtopic!==scope.filter) return;
    pendingTopic=undefined;
    const total=data.counts.catalog;
    if (!total) {
      // The last file may have disappeared during an incremental update.
      remember();
      within=group=undefined;
      input.value='';
      kind='catalog';
      topic=scope.id;
      subtopic=scope.filter;
      search();
      return;
    }
    if (!control) remember(undefined,visit);
    const entries=data.catalog.entries.map(({file,kind,index,title})=>({file,kind,index,title}));
    readTopicBook({...scope,total,start:data.start,entries},Math.min(at,total-1),control);
  }

  function readTopicBook(scope,at,control) {
    if (control) rememberSearch();
    topicReader={...scope,at};
    const entry=scope.entries[at-scope.start];
    within=entry.file;
    kind=entry.kind;
    group=undefined;
    input.value='';
    showIndex(entry.index,true);
    restore.bookControl=control;
  }

  function showTopicReader() {
    if (outline.querySelector('.topic-books')) return;
    const scope=topicReader;
    const panel=topics.directory(scope.groups,scope.directory,scope.jump,true);
    placeDirectory(panel);
    const active=panel.querySelector('[aria-current]');
    if (active) panel.scrollTop=active.getBoundingClientRect().top-panel.getBoundingClientRect().top-panel.clientHeight/2;
    fileName.hidden=true;
    outline.prepend(topics.bookSelector(scope,pageSize,(at,control)=>{
      if (!current || current.loading || scope!==topicReader || at<0 || at>=scope.total) return;
      if (scope.entries[at-scope.start]) readTopicBook(scope,at,control);
      else requestTopic(scope,at,control);
    }));
  }

  function chooseTopic(id, filter, focus) {
    if (focus==='directory' || focus==='label') {
      const home=current?.catalog || topicReader;
      if (!current || !home || (current.loading && !current.catalog)) return;
      const jump=filter ? id+'.'+filter : id;
      requestTopic({groups:home.groups,directory:home.directory,id,filter,jump,readLabel:focus==='label'},0);
      return;
    }
    if (!current?.catalog || (topic===id && subtopic===filter)) return;
    remember();
    topic=id;
    subtopic=filter;
    const rail=focus==='source' ? 0 : results.querySelector('.catalog-rail')?.scrollTop;
    search();
    restore={topicFocus:focus,rail};
  }

  function clearTopicFilter() {
    remember();
    input.value='';
    subtopic=undefined;
    search();
    input.focus({preventScroll:true});
  }

  function openBook(entry,symbol,fromContents=false) {
    if (!entry || !current?.catalog?.entries.includes(entry)) return;
    remember();
    history.at(-1).book=entry.file;
    if (symbol && !fromContents) history.at(-1).apiIndex=symbol.index;
    within=entry.file;
    kind=entry.kind;
    input.value='';
    showIndex(symbol?.index ?? entry.index,true);
  }

  function showCatalog(data) {
    const total=data.counts.catalog;
    const expanded=restore?.contents || contents.snapshot();
    topics.render(data,results,restore);
    contents.restore(results,data.catalog.entries,expanded);
    saved.attach(topics.bar,restore?.savedKey);
    if (restore?.wide===wide.matches) {
      if (wide.matches) matches.scrollTop=restore.scroll;
      else window.scrollTo(0,restore.offset);
    }
    if (!data.loading) restore=undefined;
    resultPages(data,total);
  }

  function display(data) {
    if (data.session!==session) return;
    if (pendingTopic) return receiveTopic(data);
    if (data.query!==input.value || data.kind!==kind || data.page!==page || data.within!==within || data.group!==group || data.subset!==subset || data.topic!==topic || data.subtopic!==subtopic) return;
    if (current?.sequence!==data.sequence) clearPickerPages();
    current = data;
    if (restore?.origin) data.origin=restore.origin;
    showDirectory();
    displaySetting(data);
    const readWhenReady=openFirst && !data.loading;
    if (readWhenReady) {
      openFirst=false;
      if (data.catalog?.entries.length) return openBook(data.catalog.entries[0]);
    }
    progress.hidden = !data.loading;
    const total = data.counts[kind];
    clearSubset.hidden=!subset || data.loading;
    editSubset.hidden=!data.originalCount;
    if (subset && !data.loading) {
      const label=t('清除结果筛选','Clear result filter')+' · '+subset;
      clearSubset.title=label;
      clearSubset.setAttribute('aria-label',label);
      clearSubset.replaceChildren(el('span','',subset),el('span','',total+' / '+data.originalCount+' ×'));
    }
    for (const key of ['error','type','isr','dependency','backlink']) filters.get(key).hidden=kind!==key && !data.counts[key];
    if (group) fileName.textContent=data.groupTitle || group;
    fileCount.hidden=!!topicReader && !input.value;
    if (within) fileCount.textContent=input.value
      ? t(total+' 项匹配',total===1 ? '1 match' : total+' matches')
      : t(total+' 项',total===1 ? '1 entry' : total+' entries');
    for (const [key,tab] of filters) {
      tab.textContent=kinds[key]+(key==='catalog' || data.counts[key]===undefined ? '' : ' '+data.counts[key]);
    }
    status.textContent = (data.loading?t('建立索引中','Indexing'):t('已索引','Indexed'))+' · '+
      t(data.files+' 个文件',data.files===1 ? '1 file' : data.files+' files')+(data.partial?t(' · 部分文件未收录',' · Some files omitted'):'');
    if (data.catalog) return showCatalog(data);
    showPage(data);
    if (!total && !data.loading && data.suggestions?.length) showSuggestions(data);
    else if (!total && !data.loading) results.append(el('p','empty',subset
      ? t('没有符合筛选的结果，请清除结果筛选。','No results match this filter. Clear the result filter.')
      : group
      ? t('组内没有匹配的接口。可清空搜索框或返回原来的结果。','No matching APIs in this group. Clear the search or go back.')
      : within
      ? t('本文件内没有匹配项。清空搜索框查看目录，或返回原来的结果。','No matches in this file. Clear the search to browse it, or go back to the results.')
      : kind==='backlink'
      ? t('没有找到明确引用。请检查 API 的大小写，或切换到「全部」查找正文。','No explicit references. Check the case of the API name or choose All to search the text.')
      : kind==='dependency'
      ? t('未找到匹配的 @kconfig_dep 标注。切换到「全部」查找正文。','No matching @kconfig_dep annotations. Choose All to search the text.')
      : kind==='isr'
      ? t('没有匹配的 @isr_ok 标注。切换到 API 查看其他接口的说明。','No matching @isr_ok tags. Choose API to read the other declarations.')
      : kind==='type'
      ? t('签名中没有匹配的类型。试试 k_mutex，或切换到「全部」查找正文。','No matching types in signatures. Try k_mutex or choose All to search the text.')
      : kind==='error'
      ? t('没有接口明确列出此返回值。试试 -EAGAIN 或切换到「全部」查找正文。','No matching documented return values. Try -EAGAIN or choose All to search the text.')
      : kind==='example'
      ? t('没有匹配的完整示例。可切换到「全部」查找说明和原文。','No complete examples match. Choose All to include descriptions and source text.')
      : data.setting
      ? t('该分类没有匹配的手册条目。','No manual entries in this category.')
      : t('未找到结果，试试更短的词或切换分类。','No matches. Try a shorter term or another category.')));
    if (!total && !data.loading && input.value && (within || kind!=='all' || subset)) results.append(widen);
    resultPages(data,total);
    if (readWhenReady) readFirst();
  }
  window.addEventListener('message',({data})=>{
    if (data.type==='query') {
      pendingTopic=undefined;
      clearTimeout(timer);
      openFirst=false;
      if (input.value!==data.query || kind!==data.kind || page!==data.page || within!==data.within || group!==data.group || subset!==data.subset || topic!==data.topic || subtopic!==data.subtopic) {
        remember();
        current=topicReader=undefined;
        clearPage();
      }
      input.value=data.query;
      input.focus();
      input.select();
      kind=data.kind;page=data.page;within=data.within;group=data.group;subset=data.subset;topic=data.topic;subtopic=data.subtopic;
      selectTab();
    } else if (data.type==='index') {
      status.setAttribute('role','status');
      signatures.clear();
      chapterRows=undefined;
      chapterPositions.clear();
      if (session!==undefined) openFirst=false;
      session=data.session;
      saved.update(data);
      page=0;
      within=group=fileIndex=subset=topic=subtopic=topicReader=undefined;
      topics.reset();
      selectTab();
      current=undefined;
      progress.hidden=false;
      history.length=future.length=0;
      editing=false;
      navigationButtons();
      clearPage();
      const version=data.version ? 'Zephyr '+data.version+' · ' : '';
      location.textContent=data.root ? version+data.root : t('未关联本地 Zephyr 源码树，当前只查插件手册。','No local Zephyr checkout. Searching the bundled guide only.');
      location.title=location.textContent;
      location.classList.toggle('has-root',!!data.root);
      status.textContent=t('正在读取手册…','Reading manuals…');
    } else if (data.type==='catalogOutline' && data.session===session) {
      if (current?.catalog && data.sequence===current.sequence) contents.display(data);
    } else if (data.type==='bookmarks' && data.session===session) {
      saved.update(data);
    } else if (data.type==='bookmarkTarget' && data.session===session) {
      if (!current?.catalog || data.sequence!==current.sequence || input.value!==current.query) return;
      if (!data.chapter) return saved.missing(data.loading);
      remember();
      history.at(-1).savedKey=data.key;
      within=data.chapter.file;
      kind=data.chapter.kind;
      input.value='';
      showIndex(data.chapter.index,true);
    } else if (data.type==='updating' && data.session===session) {
      signatures.clear();
      chapterRows=undefined;
      chapterPositions.clear();
      closePicker();
      closeMatchList();
      clearPickerPages();
      walk.hidden=true;
      clearSubset.hidden=true;
      if (current) restore=bookmark();
      // Rankings refer to the old text. Only absolute matches survive edits.
      directory.hidden=true;
      for (const visit of [...history,...future,restore]) if (visit) {
        visit.narrow=undefined;
        if (visit.origin) visit.origin.entries=undefined;
      }
      if (comparison) {
        comparison.body.textContent=t('正在读取配置…','Reading settings…');
      }
      displaySetting();
      current=undefined;
      openFirst=false;
      progress.hidden=false;
      status.textContent=t('正在更新文档…','Updating document…');
    } else if (data.type==='matchPage' || data.type==='resultPage') displayMatches(data);
    else if (data.type==='occurrence') displayPoint(data);
    else if (data.type==='exampleApi') apiPanel?.receive(data);
    else if (data.type==='manualPicture') displayPicture(data);
    else if (data.type==='exampleCopied') copied(data);
    else if (data.type==='sectionSettings') displayComparison(data);
    else if (data.type==='results') display(data);
    else if (data.type==='error') {
      closeMatchList();
      openFirst=false;
      current=undefined;
      clearPage();
      progress.hidden=true;
      status.hidden=false;
      status.setAttribute('role','alert');
      status.textContent=data.message;
    }
  });
  host.postMessage({type:'ready'});
})();
