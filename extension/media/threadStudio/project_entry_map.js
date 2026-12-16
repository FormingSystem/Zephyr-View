'use strict';

/** Lay callers above the callee. A shared suffix has one source link per
 * actual call, independent of how many entries reach it. */
globalThis.ZephyrEntryMap=(()=>{
  const {el}=ThreadStudioUI;
  const at=site=>'L'+site.line+':'+(site.column+1);

  // A click on a shared call can establish the suffix, never the caller above it.
  function suffix(link) {
    const path=[{fn:link.node.fn}];
    for (;link.next;link=link.next) path.push({fn:link.next.node.fn,via:link.node.site});
    return path;
  }

  function entryButton(sources,entry,link) {
    const {nav,t,action}=sources;
    const {fn,compileState}=entry;
    const {work,caption}=sources.entryLabel(entry);
    const item=action('',()=>link?sources.apply(suffix(link)):sources.continue([{fn}],item,sources.trace.truncated),
      link?'call-map-entry':'call-map-choice');
    item.dataset.fn=fn.id;
    if (work) item.append(el('span','work-tag',t('工作项','Work item')));
    item.append(el('strong','',caption));
    if (!link) item.append(el('small','call-file',fn.path+' · '+at(fn)),
      el('span','call-distance',t('最短 '+entry.distance+' 层',entry.distance+(entry.distance===1?' call':' calls'))+' ›'));
    sources.badge(item,compileState);
    item.title=nav.view.label(fn)+' · '+(link?t('采用此路径','Use this path'):t('确认调用路径','Confirm call path'));
    if (link) {
      const chosen=nav.path.length===entry.distance+1 && nav.path[0].fn===fn &&
        suffix(link).every(({via},i)=>nav.path[i].via===via);
      item.setAttribute('aria-pressed',String(chosen));
    }
    return item;
  }

  // Keep a collapsed group reachable by F3 without counting invisible rows.
  function firstHit(children,hits) {
    for (const child of children) {
      if (hits.has(child.fn)) return child.fn;
      const hit=firstHit(child.children,hits);
      if (hit) return hit;
    }
  }

  // Park an upstream fork on its own page. The shared call and everything
  // downstream remain mounted. Never put a DOM element in the page cache.
  function junction(sources,link,label,block) {
    const {node,page}=link;
    const {t,action}=sources;
    const folded=page.folded??=new Set();
    let fork;
    const toggle=action(label,()=>{
      const list=toggle.closest('.call-map-view');
      const top=toggle.getBoundingClientRect().top;
      if (folded.has(node)) folded.delete(node);
      else folded.add(node);
      draw();
      // Callers are above this row. Keep the junction under the pointer.
      list.scrollTop+=toggle.getBoundingClientRect().top-top;
      toggle.focus({preventScroll:true});
    },'call-map-count');
    function draw() {
      const closed=folded.has(node);
      if (closed) {
        fork?.remove();
        const hit=page.hits && firstHit(node.children,page.hits);
        if (hit) toggle.dataset.fn=hit.id;
      } else {
        delete toggle.dataset.fn;
        if (!fork) {
          fork=el('div','call-map-fork');
          for (const child of node.children) fork.append(branch(sources,child,page,link));
        }
        block.prepend(fork);
      }
      toggle.setAttribute('aria-expanded',String(!closed));
      toggle.title=(closed?t('展开上游调用','Show callers'):t('收起上游调用','Collapse callers'))+' · '+node.fn.name;
      toggle.setAttribute('aria-label',toggle.title+' · '+label);
    }
    draw();
    return toggle;
  }

  function row(sources,link,block) {
    const {nav,t,action,trace}=sources;
    const {fn,site,entry,count}=link.node;
    const label=entry?entryButton(sources,entry,link):el('strong','call-map-name',fn.name);
    const title=el('div','call-map-label',label);
    const item=el('div','call-map-row',el('span','call-map-mark'),title);
    item.dataset.fn=fn.id;
    if (link.page.hits?.has(fn)) item.classList.add('call-map-hit');
    if (!entry) label.title=nav.view.label(fn);
    if (count>1 && (entry || link.node.children.length>1)) {
      const caption=t(count+' 个入口',count+' entries');
      title.append(link.node.children.length>1 ? junction(sources,link,caption,block) : el('small','call-map-count',caption));
    }
    if (!site) {
      item.classList.add('call-map-target');
      item.append(el('small','',t('目标','Target')));
      return item;
    }
    const jump=action(site.path.split(/[\\/]/).at(-1)+' '+at(site),()=>{
      const list=jump.closest('.call-map-view');
      ZephyrCallWalk.inspect(nav,suffix(link),{page:link.page,site,
        offset:jump.getBoundingClientRect().top-list.getBoundingClientRect().top});
    },'call-map-site');
    jump.dataset.site=site.id;
    jump.title=[t('从这里走读','Walk from here')+' · '+fn.name+' → '+link.next.node.fn.name,
      site.path+' · '+at(site),ZephyrProjectDiagram.guard_text(site,t)].filter(Boolean).join('\n');
    nav.annotate(jump,site);
    jump.setAttribute('aria-label',jump.title);
    if (!entry && (trace.state(fn)==='unknown' || trace.state(site)==='unknown')) sources.badge(title,'unknown');
    item.append(jump);
    return item;
  }

  function addChain(block,chain,sources,page) {
    const reveal=()=>chain.map(hop=>row(sources,hop));
    if (chain.length<4) return block.append(...reveal());
    const {t,action}=sources;
    const head=chain[0].node.site;
    const hit=chain.find(hop=>page.hits?.has(hop.node.fn));
    if (hit && !page.closed.has(head)) page.open.add(head);
    const fold=action('',()=>{
      if (page.open.delete(head)) {
        page.closed.add(head);
        for (const item of rows) item.remove();
        rows=undefined;
        update();
        fold.focus({preventScroll:true});
      } else {
        page.closed.delete(head);
        page.open.add(head);
        update();
        rows[0].querySelector('button').focus({preventScroll:true});
      }
    },'call-map-fold');
    if (hit) fold.dataset.fn=hit.node.fn.id;
    let rows;
    function update() {
      const expanded=page.open.has(head);
      const n=chain.length;
      fold.textContent=expanded ? t('收起 '+n+' 层','Collapse '+n+' calls') : t('展开 '+n+' 层','Show '+n+' calls');
      if (hit && !expanded) fold.textContent+=' · '+hit.node.fn.name;
      fold.setAttribute('aria-expanded',String(expanded));
      fold.title=chain[0].node.fn.name+' → '+chain.at(-1).node.fn.name;
      if (expanded) {
        rows=reveal();
        fold.after(...rows);
      }
    }
    block.append(fold);
    update();
  }

  // Fold only uninterrupted chains. Entries and junctions stay visible even
  // when a page contains many long paths through different helper functions.
  function branch(sources,node,page,next) {
    const link={node,next,page};
    const block=el('div','call-map-node');
    if (node.children.length===1) {
      const chain=[];
      let child=node.children[0],tail=link;
      while (!child.entry && child.children.length===1) {
        tail={node:child,next:tail,page};
        chain.push(tail);
        child=child.children[0];
      }
      block.append(branch(sources,child,page,tail));
      if (chain.length) addChain(block,chain.reverse(),sources,page);
    }
    block.append(row(sources,link,block));
    return block;
  }

  // Count visible rows per page. A shared suffix can appear on several
  // pages, and unfolding a chain can reveal more hits on the same page.
  function matchControls(sources,list,body,turn) {
    const {action,t}=sources;
    const summary=list.querySelector('.call-summary');
    const bar=el('div','call-map-search');
    const tools=el('span','call-map-find');
    const position=el('small','call-map-position');
    const counter=action('',()=>move(0,true),'call-map-index');
    counter.title=t('定位本页匹配','Locate match on this page');
    const arrow=(label,title,delta)=>{
      const button=action(label,()=>move(delta,false),'call-map-step');
      button.title=title;
      button.setAttribute('aria-label',title);
      return button;
    };
    tools.append(position,arrow('↑',t('上一处匹配 · Shift+F3','Previous match · Shift+F3'),-1),counter,
      arrow('↓',t('下一处匹配 · F3','Next match · F3'),1));
    let page,targets=[],current=-1,pageCount=1;
    function select(index) {
      targets[current]?.removeAttribute('aria-current');
      current=index;
      const selected=targets[index];
      if (selected) {
        selected.setAttribute('aria-current','location');
        page.current=selected.dataset.fn;
      }
      counter.textContent=(index<0?'–':index+1)+' / '+targets.length;
      counter.setAttribute('aria-label',counter.title+' · '+counter.textContent);
    }
    function collect(result,total=pageCount) {
      page=result;
      pageCount=total;
      position.hidden=!result || total<=1;
      if (!position.hidden) {
        const range=(result.index+1)+'/'+total;
        position.textContent=t('页 '+range,'Page '+range);
      }
      targets=page?.hits ? [...body.querySelectorAll(
        '.call-map-hit,.call-map-choice,.call-map-fold[data-fn][aria-expanded=false],.call-map-count[data-fn]')] : [];
      tools.hidden=!targets.length;
      select(targets.findIndex(row=>row.dataset.fn===page.current));
    }
    function move(delta,focus) {
      if (!targets.length) return;
      let at=current<0 ? (delta<0?targets.length-1:0) : current+delta;
      if (at<0 || at>=targets.length) {
        // Rendering a new page replaces only the tree, keeping the input
        // and mouse controls mounted. Ignore its previous local cursor.
        if (pageCount>1) turn((page.index+delta+pageCount)%pageCount);
        if (!targets.length) return;
        at=delta<0 ? targets.length-1 : 0;
      }
      select(at);
      const row=targets[at];
      const button=row.querySelector('.call-map-site') || row.querySelector('button') || row;
      const top=summary.getBoundingClientRect().bottom;
      const rect=button.getBoundingClientRect();
      list.scrollTop+=rect.top-top-(list.getBoundingClientRect().bottom-top-rect.height)/2;
      if (focus) button.focus({preventScroll:true});
    }
    body.addEventListener('click',event=>{
      if (event.target.closest('.call-map-fold,button.call-map-count')) collect(page);
    });
    body.addEventListener('focusin',event=>{
      const index=targets.includes(event.target) ? targets.indexOf(event.target) :
        targets.findIndex(row=>row.contains(event.target));
      if (index>=0 && index!==current) select(index);
    });
    list.addEventListener('keydown',event=>{
      if (!targets.length || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const search=event.target.matches('.call-filter');
      if (event.key!=='F3' && !(search && ['Enter','ArrowUp','ArrowDown'].includes(event.key))) return;
      event.preventDefault();
      event.stopPropagation();
      const back=event.key==='ArrowUp' || event.shiftKey;
      move(event.key==='Enter'?0:back?-1:1,event.key==='Enter' || !search);
    });
    return {collect,mount(){
      bar.append(list.querySelector('.call-filter'),tools);
      summary.append(bar);
    }};
  }

  function pageControls(sources,entries,size,go) {
    const {t,action,nav,mapPage:page}=sources;
    const total=entries.length,pages=Math.ceil(total/size);
    const turn=(text,delta,disabled)=>{
      const button=action(text,()=>go(page+delta,'button:enabled'),'call-map-turn');
      button.disabled=disabled;
      return button;
    };
    const range=index=>(index*size+1)+'–'+Math.min((index+1)*size,total)+' / '+total;
    const count=el('span','',range(page));
    const bar=el('span','call-map-pages',turn(t('上一页','Previous'),-1,!page),count,
      turn(t('下一页','Next'),1,page===pages-1));
    if (pages<3) return bar;

    // Preview two labels only. Do not build trees or evict a cached page
    // while the pointer passes over intervening pages.
    const seek=el('input','call-map-seek');
    seek.type='range';
    seek.min=1;
    seek.max=pages;
    seek.value=page+1;
    seek.setAttribute('aria-label',t('跳到入口页','Jump to entry page'));
    const label=el('small','call-map-preview');
    const preview=()=>{
      const next=seek.valueAsNumber-1;
      const first=next*size,last=Math.min(first+size,total)-1;
      const name=i=>sources.entryLabel(entries[i]).caption;
      count.textContent=range(next);
      label.textContent=first===last?name(first):name(first)+' … '+name(last);
      label.hidden=next===page;
      label.title=label.textContent;
      seek.title=range(next)+' · '+label.textContent;
      seek.setAttribute('aria-valuetext',seek.title);
    };
    preview();
    const cancel=()=>{
      seek.value=page+1;
      preview();
    };
    seek.addEventListener('input',preview);
    seek.addEventListener('pointercancel',cancel);
    seek.addEventListener('keydown',event=>{
      if (event.key!=='Escape' || event.isComposing || seek.valueAsNumber===page+1) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    });
    seek.addEventListener('change',()=>{
      if (!nav.root.contains(seek) || nav.model!==nav.view.model) return;
      const next=seek.valueAsNumber-1;
      if (next!==page) go(next,'.call-map-seek');
    });
    bar.append(seek,label);
    return bar;
  }

  function draw(sources,list,size) {
    const {t,action,trace}=sources;
    list.classList.add('call-map-view');
    const body=el('div','call-results call-map-body');
    const rows=trace.roots;
    const controls=matchControls(sources,list,body,index=>{
      sources.mapPage=index;
      render();
    });
    // Keep four recent trees in this drawer only. Remount the buttons so a
    // detached control can never address a different filter or build.
    const pages=new Map();
    let query,matches,hits;
    const render=filtered=>{
      body.replaceChildren();
      if (filtered) {sources.mapPage=0;list.scrollTop=0;}
      const text=sources.query.trim().toLowerCase();
      if (query!==text) {
        query=text;
        const routes=query ? trace.filterEntries(query) : undefined;
        hits=routes?.hits;
        matches=routes ? rows.filter(entry=>routes.via.has(entry)) : rows;
      }
      if (!matches.length) {
        sources.activeMap=undefined;
        controls.collect();
        body.append(el('small','call-empty',t('没有匹配项','No matches')));
        return;
      }
      const page=sources.mapPage,start=page*size;
      const slot=page+'/'+sources.query;
      const result=sources.resumeMap || pages.get(slot) || {trace,hits,query:sources.query,index:page,open:new Set(),closed:new Set(),
        ...trace.entryMap(matches.slice(start,start+size))};
      sources.activeMap=result;
      pages.delete(slot);
      pages.set(slot,result);
      if (pages.size>4) pages.delete(pages.keys().next().value);
      const {tree,choices}=result;
      const legend=el('div','call-map-legend',el('small','',t('最短路径 ↓','Shortest paths ↓')));
      if (!tree?.count) legend.append(el('strong','',sources.nav.view.by_id.get(sources.nav.view.selected).name));
      if (matches.length>size) {
        legend.append(pageControls(sources,matches,size,(next,focus)=>{
          sources.mapPage=next;
          render();
          list.scrollTop=0;
          body.querySelector('.call-map-pages '+focus).focus({preventScroll:true});
        }));
      }
      body.append(legend);
      if (tree?.count) body.append(branch(sources,tree,result));
      if (choices.length) {
        const unresolved=el('div','call-map-choices',el('small','',
          t('待确认 · 选择调用位置','Needs confirmation · Choose call site')));
        for (const entry of choices) unresolved.append(entryButton(sources,entry));
        body.append(unresolved);
      }
      controls.collect(result,Math.ceil(matches.length/size));
    };
    sources.results(list,body,true,render);
    controls.mount();
  }

  // Restore only the page the walk came from. A changed build can invalidate
  // even an unchanged call site by adding a shorter path through another file.
  function restore(nav,{page,site,offset}) {
    const {sources}=nav;
    if (sources.traces.get(nav.view.selected)!==page.trace) return false;
    nav.drawer='up';
    sources.trace=page.trace;
    sources.mapPage=page.index;
    sources.query=page.query;
    sources.resumeMap=page;
    try {nav.render();} finally {sources.resumeMap=undefined;}
    const list=nav.root.querySelector('.call-map-view');
    const item=[...list.querySelectorAll('.call-map-site')].find(node=>node.dataset.site===String(site.id));
    if (!item) return false;
    const box=item.getBoundingClientRect(),area=list.getBoundingClientRect();
    const top=Math.max(list.querySelector('.call-summary').offsetHeight,Math.min(offset,list.clientHeight-box.height));
    list.scrollTop+=box.top-area.top-top;
    item.focus({preventScroll:true});
    return true;
  }

  return {draw,restore};
})();
