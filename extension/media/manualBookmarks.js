'use strict';

function createManualBookmarks({el,button,t,send,notify}) {
  const labels={guide:t('指南','Guide'),doc:t('文档','Docs'),api:'API'};
  const controls=new WeakMap();
  const toggle=button('',()=>{
    expanded=!expanded;
    display();
    if (expanded) {
      panel.scrollIntoView({block:'nearest'});
      filter.focus({preventScroll:true});
    }
  });
  toggle.className='saved-toggle';
  toggle.setAttribute('aria-controls','saved-sections');
  const panel=el('section','saved-sections');
  panel.id='saved-sections';
  panel.hidden=true;
  panel.setAttribute('aria-label',t('收藏的章节','Saved sections'));
  const field=el('div','saved-filter');
  const filter=el('input','');
  filter.type='search';
  filter.placeholder=t('按标题或路径筛选收藏','Filter saved sections by title or path');
  filter.setAttribute('aria-label',filter.placeholder);
  const source=el('select','');
  source.setAttribute('aria-label',t('收藏来源','Saved source'));
  for (const [value,label] of Object.entries({'':t('全部来源','All sources'),...labels})) {
    const option=el('option','',label);
    option.value=value;
    source.append(option);
  }
  const list=el('div','saved-list');
  const feedback=el('small','saved-feedback');
  feedback.setAttribute('role','status');
  field.append(filter,source);
  panel.append(field,list,feedback);
  filter.addEventListener('input',render);
  source.addEventListener('change',render);
  panel.addEventListener('keydown',event=>{
    if (event.key!=='Escape' || event.isComposing) return;
    event.stopPropagation();
    if (event.target===filter && filter.value) return;
    event.preventDefault();
    expanded=false;
    display();
    toggle.focus();
  });
  let entries=[],expanded=true,bar;

  function match(item) {
    const parents=item.parents || [];
    return entries.find(entry=>entry.file===item.file && entry.title===item.title &&
      entry.kind===item.kind && entry.parents.length===parents.length &&
      entry.parents.every((parent,i)=>parent.title===parents[i].title));
  }

  function mark(control) {
    const saved=Boolean(match(controls.get(control)));
    control.textContent=saved ? '★' : '☆';
    control.setAttribute('aria-pressed',String(saved));
    control.title=saved ? t('取消收藏','Remove from saved') : t('收藏本节','Save section');
    control.setAttribute('aria-label',control.title);
  }

  function addButton(tools,item) {
    const pin=button('',()=>{
      const entry=match(item);
      send(entry ? {type:'removeBookmark',key:entry.key} : {type:'saveBookmark',id:item.id});
    });
    pin.className='save-section';
    controls.set(pin,item);
    mark(pin);
    tools.append(pin);
  }

  function render() {
    list.replaceChildren();
    const term=filter.value.trim().toLowerCase();
    for (const entry of entries) {
      const {kind,file,title,key}=entry;
      if (source.value && source.value!==kind) continue;
      const path=[...entry.parents.map(parent=>parent.title),file].join(' › ');
      if (term && !(title+' '+path).toLowerCase().includes(term)) continue;
      const row=el('div','saved-row');
      const visit=button('',()=>send({type:'openBookmark',key}));
      visit.className='saved-open';
      visit.dataset.key=key;
      visit.title=title+'\n'+path;
      visit.append(el('small','saved-kind',labels[kind]),el('strong','',title),el('small','saved-path',path));
      const remove=button('×',()=>send({type:'removeBookmark',key}));
      remove.title=t('取消收藏','Remove from saved');
      remove.setAttribute('aria-label',remove.title+' · '+title);
      row.append(visit,remove);
      list.append(row);
    }
    feedback.textContent=list.childElementCount ? '' : t('没有匹配的收藏。','No saved sections match.');
  }

  function display() {
    toggle.hidden=!entries.length;
    toggle.setAttribute('aria-expanded',String(expanded && !!entries.length));
    panel.hidden=!bar || !expanded || !entries.length;
  }

  function attach(container,key) {
    bar=container;
    if (bar && entries.length && toggle.parentElement!==bar) bar.querySelector('.catalog-all').before(toggle);
    display();
    if (key && !panel.hidden) list.querySelector('[data-key="'+CSS.escape(key)+'"]')?.focus({preventScroll:true});
  }

  function update(data) {
    if (data.type==='index' || !data.saved?.length) filter.value=source.value='';
    if (data.type==='index') {
      expanded=true;
      bar=undefined;
    }
    if (data.error) {
      notify(data.error==='full' ? t('收藏已满，请先移除一项。','Saved list full. Remove an item first.')
        : t('无法更新收藏，请重试。','Could not update saved sections. Try again.'));
      return;
    }
    const focus=document.activeElement?.closest('.saved-row');
    const index=Array.from(list.children).indexOf(focus);
    entries=data.saved || [];
    toggle.textContent=t('★ 收藏','★ Saved')+' '+entries.length;
    for (const pin of document.querySelectorAll('.save-section')) mark(pin);
    render();
    attach(bar);
    if (index>=0) {
      const next=list.children[index] || list.lastElementChild;
      const target=panel.hidden ? bar?.querySelector('[aria-pressed=true]') : next?.firstElementChild || filter;
      target?.focus({preventScroll:true});
    }
  }

  function missing(loading) {
    feedback.textContent=loading ? t('正在建立索引，请稍后重试。','Indexing. Try again shortly.')
      : t('无法唯一定位此章节。请核对标题和路径。','Cannot uniquely locate this section. Check its title and path.');
  }

  return {panel,addButton,attach,update,missing};
}
