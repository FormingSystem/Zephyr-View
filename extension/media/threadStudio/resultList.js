'use strict';

globalThis.ZephyrResultList=(()=>{
  const {el,button}=ThreadStudioUI;
  function search_box(label,update) {
    const search=el('input');
    search.type='search';search.placeholder=label;search.setAttribute('aria-label',label);
    search.addEventListener('input',update);
    return search;
  }

  function matches(text,words) {
    const value=text.toLowerCase();
    return words.every(word=>{
      let index=-1;
      for (const char of word) {
        index=value.indexOf(char,index+1);
        if (index<0) return false;
      }
      return true;
    });
  }

  /** Reuse the same keyboard and paging behavior for host-backed files and local declarations. */
  class result_list {
    constructor(t,label,choose) {
      this.t=t;this.choose=choose;
      this.search=search_box(label,()=>this.load(0));
      this.items=el('ul','zv-symbol-results');
      this.count=el('small');this.count.setAttribute('aria-live','polite');
      this.more=button(t('显示更多','Show more'),()=>this.load(this.shown));
      this.footer=el('div','zv-symbol-footer',this.count,this.more);
      this.root=el('div','zv-symbol-list',this.search,this.items,this.footer);
      this.set([]);
    }

    set(entries) {
      this.request_page=undefined;this.entries=entries;this.load(0);
    }
    remote(request_page) {
      this.request_page=request_page;this.entries=[];this.load(0);
    }
    load(offset) {
      if (this.request_page) {
        if (!offset) {this.items.replaceChildren();this.shown=0;this.count.textContent='';this.more.hidden=true;}
        this.more.disabled=true;this.request_page(offset);return;
      }
      if (!offset) {
        const words=this.search.value.trim().toLowerCase().split(/\s+/);
        this.filtered=this.entries.filter(entry=>matches(entry.label+' '+(entry.detail || ''),words));
      }
      this.page(this.filtered.slice(offset,offset+32),offset,this.filtered.length);
    }
    page(entries,offset,total) {
      if (!offset) {this.items.replaceChildren();this.shown=0;}
      if (this.shown!==offset) return;
      for (const entry of entries) {
        const pick=button('',()=>this.choose(entry));
        pick.append(el('span','',entry.label));
        if (entry.detail) pick.append(el('small','',entry.detail));
        this.items.append(el('li','',pick));
      }
      this.shown+=entries.length;
      this.count.textContent=total ? this.shown+' / '+total : this.t('没有匹配项','No matches');
      this.more.disabled=false;this.more.hidden=this.shown>=total;
      if (offset) this.items.children[offset]?.querySelector('button')?.focus();
    }
  }
  return result_list;
})();
