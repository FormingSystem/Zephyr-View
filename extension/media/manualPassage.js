'use strict';

// Previews are replaced when following a match, link or chapter. Keep the
// scroll handler with its own preview, even when its Markdown body is reused.
customElements.define('manual-passage',class extends HTMLElement {
  connectedCallback() {
    const tools=this.parentElement;
    const body=tools.parentElement.querySelector('.manual-markdown');
    const reader=this.closest('.reader');
    const area=reader || window;
    const header=document.querySelector('header');
    const title=tools.querySelector('.preview-title');
    if (title) title.title=title.textContent;
    const inset=()=>getComputedStyle(header).position==='sticky' ? header.offsetHeight : 0;
    const chinese=document.documentElement.lang.startsWith('zh');
    const label=chinese ? '本节阅读进度' : 'Section progress';
    const jump=chinese ? '回到本节开头' : 'Back to section start';
    const ring=document.createElement('span');
    ring.setAttribute('role','progressbar');
    ring.setAttribute('aria-label',label);
    const back=document.createElement('button');
    back.type='button';
    back.setAttribute('aria-label',jump);
    back.textContent='↑';
    back.onclick=()=>{
      if (reader) reader.scrollTop=0;
      else window.scrollBy(0,tools.parentElement.getBoundingClientRect().top-inset());
      tools.tabIndex=-1;
      tools.focus({preventScroll:true});
    };
    this.replaceChildren(ring,back);
    this.hidden=true;

    let percent,top,distance;
    const update=()=>{
      if (this.hidden) return;
      const offset=top-body.getBoundingClientRect().top;
      const next=offset>=distance-1 ? 100 : Math.max(0,Math.floor(100*offset/distance));
      if (next===percent) return;
      percent=next;
      ring.style.setProperty('--read',percent+'%');
      ring.setAttribute('aria-valuenow',String(percent));
      back.title=label+' '+percent+'% · '+jump;
    };
    const measure=()=>{
      const viewport=reader?.getBoundingClientRect();
      const start=viewport?.top ?? inset();
      const end=viewport?.bottom ?? innerHeight;
      // Exclude result rows and metadata. Keep this threshold independent
      // of toolbar wrapping so a short chapter cannot toggle itself on.
      const short=body.offsetHeight<=(end-start)*1.25;
      if (this.hidden!==short) this.hidden=short;
      if (short) return;
      top=start+tools.offsetHeight;
      distance=body.offsetHeight-end+top;
      update();
    };
    this.observer=new ResizeObserver(measure);
    for (const part of [body,tools,reader || header]) this.observer.observe(part);
    this.events=new AbortController();
    const options={passive:true,signal:this.events.signal};
    area.addEventListener('scroll',update,options);
    window.addEventListener('resize',measure,options);
  }

  disconnectedCallback() {
    this.observer.disconnect();
    this.events.abort();
  }
});
