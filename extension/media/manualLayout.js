'use strict';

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
