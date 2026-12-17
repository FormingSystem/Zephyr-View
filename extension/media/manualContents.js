'use strict';

// One open file at a time. Keep the directory query separate from full-text search.
function createManualContents({el,button,t,send,open,sectionPath}) {
  let active,serial=0;
  const panel=el('section','book-contents');
  panel.id='book-contents';
  const bar=el('div','contents-tools');
  const input=el('input','');
  input.type='search';
  input.maxLength=120;
  const previous=button('‹',()=>move(-1));
  const next=button('›',()=>move(1));
  previous.title=t('上一页目录','Previous contents page');
  next.title=t('下一页目录','Next contents page');
  for (const control of [previous,next]) control.setAttribute('aria-label',control.title);
  const range=el('small','');
  range.setAttribute('role','status');
  const list=el('div','book-sections');
  bar.append(input,previous,range,next);
  panel.append(bar,list);

  function collapse() {
    if (!active) return;
    active.toggle.setAttribute('aria-expanded','false');
    active.toggle.removeAttribute('aria-controls');
    panel.remove();
    list.replaceChildren();
    active=undefined;
  }

  function request(at,{focus,delta=0}={}) {
    if (!active) return;
    active.ticket=++serial;
    active.at=at;
    active.filter=input.value;
    active.focus=focus;
    active.delta=delta;
    active.pending=true;
    list.setAttribute('aria-busy','true');
    send({type:'catalogOutline',slot:active.slot,ticket:active.ticket,filter:input.value,at});
  }

  function expand(toggle,entry,slot,state) {
    collapse();
    active={toggle,entry,slot};
    input.placeholder=entry.kind==='api' ? t('筛选接口名或 #序号','Filter by API or #number')
      : t('筛选章节或 #序号','Filter by heading or #number');
    input.setAttribute('aria-label',input.placeholder);
    input.value=state?.filter || '';
    range.textContent='…';
    next.hidden=previous.hidden=true;
    toggle.setAttribute('aria-expanded','true');
    toggle.setAttribute('aria-controls',panel.id);
    panel.setAttribute('aria-label',entry.title);
    toggle.closest('.catalog-entry').append(panel);
    request(state?.at ?? 0,{focus:state?.focus});
    if (!state) input.focus();
  }

  function control(entry,slot,label) {
    const toggle=button(label,()=>{
      if (active?.toggle===toggle) collapse();
      else expand(toggle,entry,slot);
    });
    toggle.className='catalog-count book-toggle';
    toggle.dataset.slot=String(slot);
    toggle.setAttribute('aria-expanded','false');
    toggle.title=t('浏览目录','Browse contents')+' · '+entry.title;
    toggle.setAttribute('aria-label',toggle.title+' · '+label);
    return toggle;
  }

  function snapshot() {
    if (!active) return;
    const {entry,at}=active;
    const focus=document.activeElement?.dataset.chapter ?? list.querySelector('[aria-current]')?.dataset.chapter;
    return {file:entry.file,at,filter:input.value,focus};
  }

  function restore(results,entries,state) {
    collapse();
    if (!state) return;
    const slot=entries.findIndex(entry=>entry.file===state.file);
    const toggle=results.querySelector('.book-toggle[data-slot="'+slot+'"]');
    if (toggle) expand(toggle,entries[slot],slot,state);
  }

  function move(delta) {
    if (!active || active.pending) return;
    const control=delta<0 ? previous : next;
    if (control.hidden || control.disabled) return;
    const at=delta<0 ? active.at-1 : active.at+list.childElementCount;
    request(at,{delta});
  }

  function display({ticket,file,start,total,rows}) {
    if (!active || active.ticket!==ticket || active.entry.file!==file) return;
    active.pending=false;
    active.at=start;
    const end=start+rows.length;
    const hadFocus=bar.contains(document.activeElement);
    const turning=active.delta && list.contains(document.activeElement);
    previous.hidden=next.hidden=total===rows.length;
    previous.disabled=!start;
    next.disabled=end===total;
    range.textContent=previous.hidden ? total+' / '+active.entry.count : (start+1)+'–'+end+' / '+total;
    list.replaceChildren();
    let lastPath;
    for (const row of rows) {
      const link=button('',()=>{
        if (active?.pending) return;
        link.focus({preventScroll:true});
        open(active.entry,row);
      });
      link.dataset.chapter=String(row.index);
      if (link.dataset.chapter===active.focus) link.setAttribute('aria-current','location');
      link.style.setProperty('--depth',Math.min(row.level,4));
      link.title=(row.path ? row.path+' › ' : '')+row.title+' · L'+row.line;
      const title=el('span','',row.title);
      if (row.path) link.setAttribute('aria-label',(row.index+1)+' · '+link.title);
      // A filter or a page break can hide the parent heading. Show it once per run.
      if (row.path && row.path!==lastPath && (!list.childElementCount || active.filter.trim())) {
        title.prepend(sectionPath(row.path));
      }
      lastPath=row.path;
      link.append(el('small','',String(row.index+1)),title,el('small','','L'+row.line));
      list.append(link);
    }
    if (!rows.length) list.append(el('small','empty',t('没有匹配项。请更换关键词或清空筛选。','No matches. Try another term or clear the filter.')));
    list.removeAttribute('aria-busy');
    if (hadFocus && !bar.contains(document.activeElement)) input.focus({preventScroll:true});
    if (turning) (list.querySelector(active.delta<0 ? 'button:last-child' : 'button') || input).focus();
    else if (active.focus==='open') list.querySelector('button')?.click();
    else if (active.focus!==undefined) (list.querySelector('[aria-current]') || input).focus();
    else if (input===document.activeElement) panel.scrollIntoView({block:'nearest'});
  }

  input.addEventListener('input',event=>{
    if (!event.isComposing && input.value!==active?.filter) request(0);
  });
  input.addEventListener('compositionend',()=>{if (input.value!==active?.filter) request(0);});
  panel.addEventListener('keydown',event=>{
    if (!active || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const anchor=event.target.closest('[data-chapter]');
    if (event.key==='Escape') {
      if (input.value) {
        input.value='';
        input.focus();
        request(0);
      } else {
        active.toggle.focus();
        collapse();
      }
    } else if (event.key==='Enter' && event.target===input) {
      if (active.pending) active.focus='open';
      else list.querySelector('button')?.click();
    } else if (event.key==='ArrowDown') {
      if (anchor && !anchor.nextElementSibling) move(1);
      else (anchor?.nextElementSibling || list.querySelector('button'))?.focus();
    } else if (event.key==='ArrowUp' && anchor) {
      if (active.at && !anchor.previousElementSibling) move(-1);
      else (anchor.previousElementSibling || input).focus();
    } else if (event.key==='PageDown') move(1);
    else if (event.key==='PageUp') move(-1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {control,collapse,snapshot,restore,display};
}
