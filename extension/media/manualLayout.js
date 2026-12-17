'use strict';

// Enrich the bundled decision table only. Keep its existing chapter and
// symbol links as the authority for what is available in this checkout.
function compareAllocators(body,{el,button,t}) {
  const table=body.querySelector('table');
  if (!table) return;
  const actions=new Map();
  for (const row of table.querySelectorAll('tbody tr')) {
    const api=row.querySelector('.api-reference');
    const target=api || row.querySelector('.md-link');
    if (!target) continue;
    if (api) actions.set(api.textContent,api);
    row.classList.add('allocator-choice');
    row.addEventListener('click',event=>{
      if (event.target.closest('a,button,mark,[role=button]') || !window.getSelection().isCollapsed) return;
      target.click();
    });
  }
  if (!actions.has('k_heap_alloc') || !actions.has('k_mem_slab_alloc')) return;
  const figure=el('figure','allocator-chart');
  function scheme(symbol,title,values,caption) {
    const link=actions.get(symbol);
    const card=button('',()=>link.click());
    card.title=link.title;
    const track=el('span','allocation-track');
    track.setAttribute('aria-hidden','true');
    for (const size of values) track.append(el('span','',String(size)));
    track.append(el('span','available'));
    card.append(el('strong','',title),track,el('small','',caption));
    figure.append(card);
  }
  scheme('k_heap_alloc',t('堆 · 按需分配','Heap · variable size'),[48,80],
    t('两次申请 48 和 80 字节，剩余 64 字节。','Requests of 48 and 80 bytes leave 64 bytes free.'));
  scheme('k_mem_slab_alloc',t('内存池 · 固定块','Slab · fixed size'),[64,64],
    t('每块 64 字节，已用两块，剩一块。','Two 64-byte blocks in use, one available.'));
  figure.append(el('figcaption','',t('两种方案各有 192 字节。斜纹表示空闲空间，未计入对齐和管理开销。',
    'Each example has 192 bytes. Hatching marks free space. Alignment and metadata are omitted.')));
  table.before(figure);
}

// Capture a text position while scrolling, before a new window width changes
// the line breaks. A DOM Range itself collapses when its article moves panes.
function trackManualPassage(workspace,reader,header,wide) {
  let anchor,frame;
  function capture() {
    const box=workspace.querySelector('.preview');
    if (!box || reader.contains(box)!==wide.matches) return;
    const viewTop=wide.matches ? reader.getBoundingClientRect().top : header.getBoundingClientRect().bottom;
    const tools=box.querySelector('.preview-tools');
    const bounds=box.getBoundingClientRect();
    anchor=undefined;
    if (bounds.top>=viewTop-1 || bounds.bottom<viewTop) return;
    const y=Math.max(viewTop,tools.getBoundingClientRect().bottom)+18;
    const x=bounds.left+Math.min(72,bounds.width/3);
    const range=document.caretRangeFromPoint?.(x,y);
    if (!range || !box.contains(range.startContainer) || tools.contains(range.startContainer)) return;
    const top=range.getBoundingClientRect().top;
    if (Math.abs(top-y)>80) return;
    anchor={node:range.startContainer,offset:range.startOffset,inset:top-viewTop};
  }
  function restore() {
    if (!anchor || !workspace.contains(anchor.node) || reader.contains(anchor.node)!==wide.matches) return;
    const {node,offset,inset}=anchor;
    if (offset>(node.length ?? node.childNodes.length)) return;
    const range=document.createRange();
    range.setStart(node,offset);
    range.collapse(true);
    const viewTop=wide.matches ? reader.getBoundingClientRect().top : header.getBoundingClientRect().bottom;
    const delta=range.getBoundingClientRect().top-viewTop-inset;
    if (Math.abs(delta)>1) (wide.matches ? reader : window).scrollBy(0,delta);
  }
  function schedule() {
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(capture);
  }
  reader.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',restore);
  return {restore};
}

// Keep the reading position attached to the visible text as lines reflow.
function resizeManualReader(reader, change) {
  const viewport=reader.getBoundingClientRect();
  const tools=reader.querySelector('.preview-tools');
  const bounds=tools?.getBoundingClientRect();
  const y=(bounds?.bottom ?? viewport.top)+24;
  const x=(bounds?.left ?? viewport.left)+Math.min(80,viewport.width/2);
  const range=reader.scrollTop && document.caretRangeFromPoint?.(x,y);
  const anchor=range && reader.contains(range.startContainer) && !tools?.contains(range.startContainer)
    ? range : undefined;
  const top=anchor?.getBoundingClientRect().top;
  change();
  if (anchor) reader.scrollTop+=anchor.getBoundingClientRect().top-top;
}

function createManualLayout({workspace,reader,matches,outline,button,el,t}) {
  const splitter=el('div','outline-splitter');
  const initial=34, minimum=26, maximum=50;
  let width=initial,drag;
  matches.id='manual-outline';
  reader.tabIndex=-1;
  splitter.tabIndex=0;
  splitter.title=t('拖动调整目录宽度，双击还原','Drag to resize the outline. Double-click to reset.');
  splitter.setAttribute('role','separator');
  splitter.setAttribute('aria-label',t('目录宽度','Outline width'));
  splitter.setAttribute('aria-orientation','vertical');
  splitter.setAttribute('aria-controls',matches.id);
  splitter.setAttribute('aria-valuemin',String(minimum));
  splitter.setAttribute('aria-valuemax',String(maximum));
  splitter.setAttribute('aria-valuenow',String(width));
  workspace.insertBefore(splitter,reader);

  const toggle=button('',()=>expand(toggle.getAttribute('aria-expanded')!=='true'));
  toggle.className='outline-toggle';
  toggle.setAttribute('aria-controls',matches.id);
  outline.append(toggle);
  function expand(visible) {
    resizeManualReader(reader,()=>{
      workspace.classList.toggle('outline-hidden',!visible);
      toggle.textContent=visible ? t('收起目录','Hide outline') : t('显示目录','Show outline');
      toggle.setAttribute('aria-expanded',String(visible));
    });
    if (visible) matches.querySelector('.hit[open] summary')?.scrollIntoView({block:'nearest'});
  }
  expand(true);

  function resize(value) {
    const next=clamp(Math.round(value));
    if (next===width) return;
    resizeManualReader(reader,()=>{
      width=next;
      workspace.style.setProperty('--outline-width',width+'%');
      splitter.setAttribute('aria-valuenow',String(width));
    });
  }
  splitter.addEventListener('dblclick',()=>resize(initial));
  splitter.addEventListener('keydown',event=>{
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const step=event.shiftKey ? 5 : 1;
    const targets={ArrowLeft:width-step,ArrowRight:width+step,Home:minimum,End:maximum,Enter:initial};
    if (!Object.hasOwn(targets,event.key)) return;
    event.preventDefault();
    resize(targets[event.key]);
  });

  // Move only a guide while dragging. Rewrap tables, text and images once on release.
  splitter.addEventListener('pointerdown',event=>{
    if (event.button!==0 || !event.isPrimary || drag) return;
    splitter.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,x:event.clientX,unit:workspace.clientWidth/100};
  });
  const clamp=value=>Math.max(minimum,Math.min(maximum,value));
  const targetWidth=x=>clamp(width+(x-drag.x)/drag.unit);
  splitter.addEventListener('pointermove',event=>{
    if (event.pointerId!==drag?.id) return;
    splitter.style.transform='translateX('+((targetWidth(event.clientX)-width)*drag.unit)+'px)';
  });
  splitter.addEventListener('pointerup',event=>{
    if (event.pointerId===drag?.id) resize(targetWidth(event.clientX));
  });
  splitter.addEventListener('lostpointercapture',()=>{
    drag=undefined;
    splitter.style.removeProperty('transform');
  });

  return {
    showOutline() {
      if (toggle.offsetWidth && toggle.getAttribute('aria-expanded')==='false') expand(true);
    }
  };
}
