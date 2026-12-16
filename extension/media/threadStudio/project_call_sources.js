'use strict';

/** Inspect callers or compare synchronous routes. The draft never
 * changes the selected function, chart, editor location or navigation history. */
globalThis.ZephyrCallSources=(()=>{
  const pageSize=24;
  const occurrencePages=3;
  const traceLimit=4;
  const at=site=>'L'+site.line+':'+(site.column+1);
  const byLocation=(a,b)=>a.site.line-b.site.line || a.site.column-b.site.column;
  const words=(...parts)=>parts.join(' ').toLowerCase();

  const {locationRange,inLocationRange:within}=ThreadStudioUI;

  // Extending a literal can only remove results. Coordinates such as L4 and
  // L42 are independent, even though one is a text prefix of the other.
  function narrows(previous,tokens) {
    return previous.every((word,i)=>word===tokens[i] || (!/^l[\dl:-]*$/.test(word) && tokens[i]?.startsWith(word)));
  }

  // Source-order batches use four bytes per site, allocated on the first
  // location query. Unordered groups retain their original presentation order.
  function lineSlice(row,recent,{first,last}) {
    if (recent.lines===undefined) {
      const lines=Uint32Array.from(row.sites,site=>site.line);
      recent.lines=lines.some((line,i)=>i && line<lines[i-1]) ? null : lines;
    }
    const {lines}=recent;
    if (!lines) return row.sites;
    const boundary=line=>{
      let lo=0,hi=lines.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (lines[mid]<line) lo=mid+1;
        else hi=mid;
      }
      return lo;
    };
    return row.sites.slice(boundary(first),boundary(last+1));
  }

  class sources {
    constructor(nav) {
      this.nav=nav;
      this.t=nav.t;
      this.action=nav.action.bind(nav);
      this.descriptions=new WeakMap();
      this.positions=new WeakMap();
      this.siteLists=new WeakMap();
      this.groupReads=new WeakMap();
      this.pendingGroups=new WeakMap();
      this.matchControls=new WeakMap();
      this.promotions=new WeakMap();
      this.evidenceVersion=0;
      this.sequences=new WeakMap();
      this.filters=new WeakMap();
      this.sourceOrder=false;
      this.traces=new Map();
      this.cancel();
    }

    reset() {
      this.nav.states.clear();
      this.traces.clear();
      this.cancel();
    }

    recordState(site,state) {
      const {states}=this.nav;
      const prior=states.get(site) || site.compileState || (site.conditional?'unknown':'active');
      states.set(site,state);
      if (prior===state) return;
      this.evidenceVersion++;
      // A late build result can change a shortest route, even through another caller.
      this.traces.clear();
      if (this.trace) this.cancel();
    }

    cancel() {
      this.otherDirection=undefined;
      this.otherOrder=undefined;
      this.callers=undefined;
      this.asyncSources=false;
      this.trace=undefined;
      this.entryRows=undefined;
      this.mapPage=undefined;
      this.activeMap=undefined;
      this.entryReading=undefined;
      this.choices=[];
      this.scope=undefined;
      this.file='';
      this.query='';
    }

    redraw(query='') {
      this.query=query;
      this.nav.render();
      this.nav.root.querySelector('.call-list button:enabled')?.focus({preventScroll:true});
    }

    openSources(asyncSources) {
      const {nav,file,scope,query}=this;
      const list=nav.root.querySelector('.call-list');
      const body=list.querySelector('.call-results');
      // A trace has its own filter. Keep a bounded caller page only until
      // the user leaves the trace or applies a different route.
      const page=body && this.park(body,nav.activeCall);
      this.callers={file,query,page:page && {...page,list,body,scope}};
      this.scope=undefined;
      this.file='';
      if (asyncSources) {
        this.asyncSources=true;
        return this.redraw();
      }
      const {index,view,states}=this.nav;
      // Cache reverse searches only. A fresh visit has its own choices, query and page.
      const id=view.selected;
      this.trace=this.traces.get(id) || index.origins(id,states);
      this.traces.delete(id);
      this.traces.set(id,this.trace);
      if (this.traces.size>traceLimit) this.traces.delete(this.traces.keys().next().value);
      this.redraw();
    }

    backToCallers() {
      const {nav,asyncSources,callers}=this;
      // A path walkthrough can also open an entry map directly.
      const {page,file='',query=''}=callers || {};
      const active=nav.activeCall;
      this.cancel();
      this.file=file;
      this.query=query;
      if (this.canRestore(page,active)) {
        this.scope=page.scope;
        nav.root.querySelector('.call-list').replaceWith(page.list);
        this.restoreDrawer(page,page.body,active);
        nav.reframe();
      } else nav.render();
      nav.root.querySelector(asyncSources?'.call-async':'.call-origins')?.focus({preventScroll:true});
    }

    // Keep the reading point with this decision. Save identities, never live
    // controls, so a stale click cannot commit a path after backtracking.
    choose(choice,item) {
      const list=item.closest('.call-list');
      const body=list.querySelector('.call-results');
      const shown=body.dataset.batch ?? this.shown(body);
      choice.reading={
        query:this.query,
        returnTop:body.dataset.returnTop,
        // A partially filled page must still scan past the final match.
        limit:Math.ceil(shown/pageSize)*pageSize,
        offset:item.getBoundingClientRect().top-list.getBoundingClientRect().top,
        expanded:!!list.querySelector('.call-prefix[open]'),
        kind:item.classList[0],site:item.dataset.site,fn:item.dataset.fn
      };
      this.choices.push(choice);
      this.redraw();
    }

    previous() {
      const {reading}=this.choices.pop();
      this.restoreCount=reading.limit;
      this.redraw(reading.query);
      this.restoreCount=undefined;
      const list=this.nav.root.querySelector('.call-list');
      const prefix=list.querySelector('.call-prefix');
      if (prefix) prefix.open=reading.expanded;
      if (reading.returnTop!==undefined) {
        list.scrollTop=Number(reading.returnTop);
        list.querySelector('.call-show-picked')?.click();
      }
      const item=[...list.getElementsByClassName(reading.kind)].find(button=>
        button.dataset.site===reading.site && button.dataset.fn===reading.fn);
      if (!item) return;
      // Clamp to the visible area when the split was resized inside a branch.
      const box=item.getBoundingClientRect(),area=list.getBoundingClientRect();
      const top=Math.max(list.querySelector('.call-summary').offsetHeight,
        Math.min(reading.offset,list.clientHeight-box.height));
      list.scrollTop+=box.top-area.top-top;
      item.focus({preventScroll:true});
    }

    compare(prefix,item) {
      const choice=this.trace.compare(prefix);
      const complete=choice.path.at(-1)?.fn.id===this.nav.view.selected;
      // Opening the comparison is always a preview, even for a single path.
      if (complete && this.choices.length && !choice.truncated) return this.apply(choice.path);
      this.choose({...choice,compare:true,complete},item);
    }

    continue(path,item,confirm=false) {
      const {nav,trace}=this;
      const root=path[0].fn.id;
      while (path.at(-1).fn.id!==nav.view.selected) {
        const groups=trace.options(root,path.at(-1).fn.id);
        if (confirm || groups.length!==1 || groups[0].sites.length!==1) {
          this.choose({path,groups},item);
          return;
        }
        path.push({fn:groups[0].fn,via:groups[0].sites[0]});
      }
      this.apply(path);
    }

    apply(path) {
      const {nav}=this;
      const site=nav.selectedSite;
      nav.view.bookmark();
      nav.leaveSinglePath();
      nav.reset(path);
      // A statement alone cannot identify which call in a compound expression was chosen.
      const sites=nav.plot.data?.nodes.get(nav.plot.selected)?.row.sites;
      if (sites?.length>1 && sites.includes(site)) nav.selectedSite=site;
      nav.view.bookmark();
      nav.root.querySelector('.call-up').focus({preventScroll:true});
    }

    // Up and down share the same immutable call sites. Keep display/search
    // text with the site, so closing the list or paging never reparses it.
    describe(site) {
      const cached=this.descriptions.get(site);
      if (cached) return cached;
      const expression=typeof site.args==='string' ? site.name+'('+site.args+')' : site.name;
      const guards=(site.guards || []).map(guard=>{
        const branch=guard.branch==='true' ? this.t('是','Yes') : guard.branch==='false' ? this.t('否','No')
          : ZephyrProjectDiagram.branch_label(guard.branch,this.t);
        return [guard.label,branch].filter(Boolean).join(' · ');
      });
      const info={expression,guards,key:words(expression,...guards,at(site))};
      this.descriptions.set(site,info);
      return info;
    }

    // Preview a coordinate without moving the editor or mounting its page.
    // A cancelled drag must ignore further pointer input up to release.
    seekSite(controls,sites,name,activate) {
      const {nav,t}=this,{el}=ThreadStudioUI;
      const seek=el('input','call-site-seek');
      const preview=el('span','call-site-preview');
      seek.type='range';
      seek.max=sites.length;
      seek.setAttribute('aria-label',t('定位调用位置','Seek call site')+' · '+name);
      controls.prepend(seek,preview);
      let current=-1,cancelled=false;
      const show=index=>{
        const site=sites[index];
        const position=site ? (index+1)+' / '+sites.length+' · '+at(site) : t('未选择调用','No call selected');
        preview.hidden=index===current || !site;
        const text=site ? position+' · '+this.describe(site).expression : position;
        preview.textContent=text;
        seek.setAttribute('aria-valuetext',text);
        seek.title=text;
      };
      const reset=()=>{
        seek.min=current<0?0:1;
        seek.value=current+1;
        show(current);
      };
      const cancel=()=>{cancelled=true;reset();};
      seek.addEventListener('pointerdown',()=>{cancelled=false;});
      seek.addEventListener('pointercancel',cancel);
      seek.addEventListener('keydown',event=>{
        if (event.key!=='Escape') {
          if (!seek.matches(':active')) cancelled=false;
          return;
        }
        if (preview.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      });
      seek.addEventListener('input',()=>cancelled?reset():show(seek.valueAsNumber-1));
      seek.addEventListener('change',()=>{
        if (!nav.root.contains(seek) || nav.root.hidden || nav.view.model!==nav.model) return;
        const index=seek.valueAsNumber-1;
        if (cancelled || index<0 || index===current) return reset();
        activate(sites[index]);
        if (nav.root.contains(seek)) seek.focus({preventScroll:true});
      });
      return index=>{current=index;reset();};
    }

    // A result group has its own source-ordered cursor. Editor jumps and
    // stepping replace one batch. Only explicit expansion mounts extra rows.
    occurrences({sites,name,choices,header,activate,makeSite,selected}) {
      const {nav,t}=this;
      let indices=this.positions.get(sites);
      if (!indices) {
        indices=new Map();
        sites.forEach((site,i)=>indices.set(site,i));
        this.positions.set(sites,indices);
      }
      let cursor=-1,first=0,end=0;
      const count=ThreadStudioUI.el('span','call-site-count');
      count.setAttribute('aria-live','polite');
      const jump=index=>{
        const site=sites[index];
        if (!site) return;
        const direction=index>cursor?'next':'previous';
        activate(site);
        // Following an off-page site can replace the current occurrence batch.
        const item=nav.buttons.get(site);
        if (!item) return;
        const key=index===0?'next':index===sites.length-1?'previous':direction;
        const control=item.closest('.call-group')?.querySelector('.call-site-'+key) ||
          item.closest('.call-ordered')?.querySelector('.call-site-'+key);
        (control || item).focus({preventScroll:true});
      };
      const arrow=(label,key,delta)=>{
        const button=this.action(delta<0?'↑':'↓',()=>jump(cursor+delta),'call-site-'+key);
        button.title=label+' · '+name;
        button.setAttribute('aria-label',button.title);
        return button;
      };
      const prev=arrow(t('上一处调用','Previous call'),'previous',-1);
      const next=arrow(t('下一处调用','Next call'),'next',1);
      const controls=ThreadStudioUI.el('span','call-site-controls');
      controls.append(prev,count,next);
      const sync=sites.length>pageSize ? this.seekSite(controls,sites,name,activate) : undefined;
      if (sync) {
        // Keep the selected page and its nearest explicitly expanded neighbours.
        // A trail stores just these ordinals, never the old controls or closures.
        this.siteLists.get(choices).range=index=>{
          if (end-first<=pageSize) return;
          const page=Math.floor(index/pageSize);
          const latest=Math.ceil(end/pageSize)-occurrencePages;
          const start=Math.max(first,Math.min(page-1,latest)*pageSize);
          return {index,start,end:Math.min(end,start+occurrencePages*pageSize)};
        };
      }
      // Scope rows to the current group and filter. Only mounted buttons
      // participate in highlight, focus and source selection.
      const recent=sync && new Map();
      const row=index=>{
        const site=sites[index];
        if (!recent) return makeSite(site,index);
        const hit=recent.get(index);
        const state=nav.states.get(site),color=nav.plot.data?.callSites?.get(site)?.color;
        if (hit && hit.state===state && hit.color===color) {
          recent.delete(index);
          recent.set(index,hit);
          nav.buttons.set(site,hit.button);
          return hit.node;
        }
        const node=makeSite(site,index);
        recent.set(index,{node,button:nav.buttons.get(site),state,color});
        if (recent.size>pageSize*occurrencePages) recent.delete(recent.keys().next().value);
        return node;
      };
      header.append(controls);
      const earlier=this.action('',()=>extend(true),'call-more-sites');
      const later=this.action('',()=>extend(false),'call-more-sites');
      function extend(back,until=end+pageSize) {
        earlier.remove();
        later.remove();
        if (back) {
          const start=Math.max(0,first-pageSize);
          while (first>start) {
            first--;
            choices.prepend(row(first));
          }
        } else {
          const limit=Math.min(sites.length,until);
          while (end<limit) {
            choices.append(row(end));
            end++;
          }
        }
        if (first) {
          earlier.textContent=t('更早位置','Earlier sites')+' · '+first;
          choices.prepend(earlier);
        }
        if (end<sites.length) {
          later.textContent=t('更多位置','More sites')+' · '+(sites.length-end);
          choices.append(later);
        }
      }
      function follow(site) {
        const index=indices.get(site) ?? -1;
        if (end && index===cursor) return;
        cursor=index;
        if (!end || (index>=0 && (index<first || index>=end))) {
          for (let i=first;i<end;i++) nav.buttons.delete(sites[i]);
          choices.replaceChildren();
          first=end=Math.floor(Math.max(0,index)/pageSize)*pageSize;
          extend(false);
        }
        sync?.(index);
        prev.disabled=index<=0;
        next.disabled=index===sites.length-1;
        count.textContent=(index<0?'–':index+1)+' / '+sites.length;
      }
      const range=this.returning?.range;
      if (range && selected && sites[range.index]===selected) {
        first=end=range.start;
        extend(false,range.end);
      }
      follow(selected);
      return {follow,has:site=>indices.has(site)};
    }

    adjacentRow(item,forward) {
      let row=item.closest('.call-group');
      if (!row) return; // Source order is already one sequence.
      const sibling=forward?'nextElementSibling':'previousElementSibling';
      // Do not mount a page merely to enable an arrow. Async rows have no call sites.
      do row=row[sibling]; while (row && !row.matches('.call-group,.call-more-results'));
      return row;
    }

    // Resolve the focused occurrence directly. Selecting then clicking the
    // function would first send an unnecessary reveal for the call site.
    enterSite(item) {
      const {nav}=this;
      if (!nav.root.contains(item) || nav.root.hidden || nav.model!==nav.view.model) return;
      const group=this.siteLists.get(item.closest('.call-sites'));
      if (group?.enter) group.enter(group.sites[Number(item.dataset.index)]);
    }

    // Use the filtered group, not just its mounted page. A previous group
    // can end on a page which has never been painted.
    moveSite(event) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      const {nav}=this;
      const item=event.target.closest('.call-site');
      if (!item || !nav.root.contains(item) || nav.root.hidden || nav.model!==nav.view.model) return;
      if (event.shiftKey) {
        if (event.key!=='Enter') return;
        event.preventDefault();
        event.stopPropagation();
        return this.enterSite(item);
      }
      if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      this.stepSite(item,event.key)?.focus({preventScroll:true});
    }

    // An unmounted occurrence still has a precise source position. Hover
    // and activation must resolve the same target without paging in rows.
    groupTarget(group) {
      const site=group.recent?.get(group.key);
      const index=site?this.positions.get(group.sites)?.get(site):group.last;
      return group.sites[index ?? 0];
    }

    stepSite(item,key,across=false) {
      let group=this.siteLists.get(item.closest('.call-sites'));
      if (!group) return;
      const index=Number(item.dataset.index);
      const to={ArrowUp:index-1,ArrowDown:index+1,Home:0,End:group.sites.length-1}[key];
      let site=across?undefined:group.sites[to];
      if (!site) {
        const forward=key==='ArrowDown';
        let row=this.adjacentRow(item,forward);
        if (row?.matches('.call-more-results')) {
          const pending=across && this.pendingGroups.get(row);
          if (pending) pending.show();
          else row.click();
          row=this.adjacentRow(item,forward);
        }
        group=row && this.siteLists.get(row.querySelector('.call-sites'));
        if (!group) return;
        site=across?this.groupTarget(group):group.sites.at(forward?0:-1);
      }
      group.activate(site);
      return this.nav.buttons.get(site);
    }

    syncMatches(item) {
      const search=this.nav.root.querySelector('.call-direct-search');
      this.matchControls.get(search)?.(item);
    }

    matchingSites(row,tokens) {
      // Both directions can share a site's array but have different caller
      // and callee labels. Reuse only the same ordered context.
      let sites=row.sites,recent=this.filters.get(sites);
      const query=tokens.join(' ');
      if (sites.length>pageSize) {
        if (!recent || recent.key!==row.key) {
          recent={key:row.key,hits:new Map()};
          this.filters.set(sites,recent);
        }
        const hit=recent.hits.get(query);
        if (hit) return hit.sites;
        for (const prior of recent.hits.values()) {
          if (prior.sites.length<sites.length && narrows(prior.tokens,tokens)) sites=prior.sites;
        }
      }
      // Each position, argument and condition must belong to one call.
      const tests=[];
      for (const token of tokens) {
        const range=locationRange(token);
        if (range) {
          if (recent && sites===row.sites) sites=lineSlice(row,recent,range);
          tests.unshift(site=>within(site,range));
        } else if (!row.key?.includes(token)) {
          tests.push(site=>row.targets?.get(site).key.includes(token) || this.describe(site).key.includes(token));
        }
      }
      const result=tests.length ? sites.filter(site=>tests.every(test=>test(site))) : sites;
      if (recent) {
        if (recent.hits.size===6) recent.hits.delete(recent.hits.keys().next().value);
        recent.hits.set(query,{tokens,sites:result});
      }
      return result;
    }

    // One page of recently visited groups per reading point. Original site
    // identities survive a filter, whereas displayed ordinals do not.
    rememberGroup(group,site) {
      const key=group.key || group.targets?.get(site)?.groupKey;
      if (!key) return;
      const {recent}=group;
      recent.delete(key);
      recent.set(key,site);
      if (recent.size>pageSize) recent.delete(recent.keys().next().value);
    }

    // Save only the position and filters for this exact call, not the list DOM.
    reading(site,callers=false) {
      const item=this.nav.buttons.get(site);
      const list=item?.closest('.call-direct-list .call-results');
      // Restore full batches: a short filtered last batch can still have
      // nonmatching rows behind it, which must not create a false “more”.
      const count=list && this.shown(list);
      const limit=list && (list.querySelector('.call-more-results')?count:Math.ceil(count/pageSize)*pageSize);
      const drawer=list?.closest('.call-direct-list'),recent=this.groupReads.get(drawer);
      const neighbours=recent?.size && (recent.size>1 || recent.values().next().value!==site);
      // Source order and paging are reading context even with an empty search.
      // Keep a short, unfiltered function list on the simple back-to-chart path.
      return list && (callers || neighbours || limit>pageSize || this.query.trim() || list.closest('.call-ordered') ||
        item.closest('.call-group')?.querySelector('.call-site-seek') || list.scrollTop>0) ? {
        callers,file:this.file,query:this.query,sourceOrder:this.sourceOrder,
        range:this.siteLists.get(item.closest('.call-sites'))?.range?.(Number(item.dataset.index)),
        limit,promoted:this.promotions.get(drawer),recent:neighbours?new Map(recent):undefined,
        offset:item.getBoundingClientRect().top-list.getBoundingClientRect().top
      } : undefined;
    }

    enter(fn,site) {
      this.nav.enter(fn,site,[],this.reading(site));
    }

    resume(site,reading) {
      const {nav}=this;
      if (nav.drawer || nav.root.hidden) return;
      if (reading.callers) {
        if (nav.path.at(-1)?.via!==site) return;
        this.file=reading.file;
      } else if (nav.selectedSite!==site || !nav.listedSite(site)) return;
      this.query=reading.query;
      if (!reading.callers) this.sourceOrder=reading.sourceOrder;
      nav.drawer=reading.callers?'up':'down';
      this.returning=reading;
      try {
        nav.render();
      } finally {
        this.returning=undefined;
      }
      const item=nav.buttons.get(site);
      if (!item) return;
      const list=item.closest('.call-results');
      list.scrollTop+=item.getBoundingClientRect().top-list.getBoundingClientRect().top-reading.offset;
      nav.highlight();
      item.focus({preventScroll:true});
    }

    // Give the row the same exact target as Shift+Enter, independently
    // of the site currently selected in this group or in the editor.
    siteRow(item,site,enter,title,callers=false) {
      const button=this.action(enter?(callers?'↖':'→'):'?',()=>enter?.(site),'call-enter-site');
      button.disabled=!enter;
      button.title=title+' · '+at(site);
      button.setAttribute('aria-label',button.title);
      return ThreadStudioUI.el('div','call-ordered-row',item,button);
    }

    // Only sort synchronous source locations. The separate work links are
    // cross-references, and must not turn a submission into a handler call.
    sequence(groups,rows,header) {
      const {nav,t}=this,{el}=ThreadStudioUI;
      let bySite=this.sequences.get(groups);
      if (!bySite) {
        const targets=new Map();
        for (const [i,{fn,reason,sites}] of groups.entries()) {
          const target={fn,reason,key:rows[i].key,groupKey:sites.length>1?sites[0]:undefined};
          for (const site of sites) targets.set(site,target);
        }
        const sites=[...targets.keys()].sort((a,b)=>a.line-b.line || a.column-b.column);
        bySite={targets,sites};
        this.sequences.set(groups,bySite);
      }
      const activate=site=>nav.openSite(site);
      const follow=site=>{
        const {fn}=bySite.targets.get(site);
        if (fn && fn.id!==nav.view.selected) this.enter(fn,site);
      };
      const makeSite=(site,index)=>{
        const {fn,reason}=bySite.targets.get(site);
        const item=nav.siteButton(site,index,true,activate,fn && fn.id!==nav.view.selected);
        const title=fn ? t('进入函数','Enter function')+' · '+nav.view.label(fn) : nav.reason(reason,site);
        if (!fn) item.title+='\n'+title;
        return this.siteRow(item,site,fn && (row=>this.enter(fn,row)),title);
      };
      return {
        ...bySite,direct:true,
        build:sites=>{
          const choices=el('div','call-sites call-occurrences');
          this.siteLists.set(choices,{sites,activate,enter:follow,targets:bySite.targets,
            recent:this.groupReads.get(header.closest('.call-direct-list'))});
          nav.groups.add(this.occurrences({sites,name:t('按源码','Source order'),choices,header,
            activate,makeSite,selected:nav.selectedSite}));
          return choices;
        }
      };
    }

    // Keep mounted occurrence pages, but never retain an unbounded drawer.
    // Parked cursors must not be touched by selection updates in the new view.
    park(body,active) {
      const {nav}=this;
      if (nav.buttons.size>pageSize*pageSize || body.childElementCount>4*pageSize+1) return;
      const saved={active,top:body.scrollTop,buttons:nav.buttons,groups:nav.groups,
        data:nav.plot.data,version:this.evidenceVersion};
      nav.buttons=new Map();
      nav.groups=new Set();
      return saved;
    }

    canRestore(saved,active) {
      return saved && saved.data===this.nav.plot.data && saved.version===this.evidenceVersion &&
        (active===saved.active || saved.buttons.has(active) || [...saved.groups].some(group=>group.has(active)));
    }

    restoreDrawer(saved,body,active,replaceBar=false) {
      const {nav}=this;
      nav.buttons=saved.buttons;
      nav.groups=saved.groups;
      body.scrollTop=saved.top;
      if (replaceBar) nav.render({trailOnly:true});
      else nav.highlight();
      if (active===saved.active) body.scrollTop=saved.top;
    }

    // Keep one opposite direction for the current function. Closing the
    // drawer or leaving the function drops it along with the active page.
    switchDirection(next) {
      const {nav,file,query,scope,otherDirection:prior}=this;
      const list=nav.root.querySelector('.call-list');
      const body=list.querySelector('.call-results');
      const direct=list.classList.contains('call-direct-list') && !list.querySelector('.call-filter-back');
      const page=direct && this.park(body,nav.activeCall);
      const target=nav.view.selected;
      const saved=direct && {target,file,query,page:page && {...page,list,body,scope}};
      this.cancel();
      this.otherDirection=saved;
      nav.recursivePreview=undefined;
      nav.drawer=next;
      if (!prior || prior.target!==target) return nav.render();
      this.file=prior.file;
      this.query=prior.query;
      const active=nav.activeCall;
      if (!this.canRestore(prior.page,active)) return nav.render();
      this.scope=prior.page.scope;
      list.replaceWith(prior.page.list);
      this.restoreDrawer(prior.page,prior.page.body,active,true);
    }

    switchOrder(source) {
      const {nav,query,otherOrder}=this;
      const list=nav.root.querySelector('.call-direct-list');
      const body=list.querySelector('.call-results'),active=nav.selectedSite;
      // A temporary out-of-filter preview owns its own return button.
      const saved=!list.querySelector('.call-filter-back') && this.park(body,active);
      // A source-order site also belongs to a function group. Share only
      // the bounded cursor map, including when the old page is too big to park.
      const recent=this.groupReads.get(list);
      this.otherOrder=saved ? {...saved,list,body,query,source:this.sourceOrder} : undefined;
      this.sourceOrder=source;
      if (otherOrder?.source!==source || otherOrder.query!==query || !this.canRestore(otherOrder,active)) {
        this.orderReads=recent;
        try {nav.render();} finally {this.orderReads=undefined;}
        return;
      }
      list.replaceWith(otherOrder.list);
      this.restoreDrawer(otherOrder,otherOrder.body,active);
      nav.reframe();
    }

    orderPicker() {
      const {t}=this;
      const picker=ThreadStudioUI.el('div','call-order');
      const option=(label,source)=>{
        const cls='call-order-'+(source?'source':'function');
        const button=this.action(label,()=>{
          if (source===this.sourceOrder) return;
          this.switchOrder(source);
          this.nav.root.querySelector('.'+cls)?.focus({preventScroll:true});
        },cls);
        button.setAttribute('aria-pressed',String(this.sourceOrder===source));
        if (source) button.title=t('按源码行列排列，不表示运行时顺序','By line and column, independent of runtime order');
        picker.append(button);
      };
      option(t('按函数','By function'),false);
      option(t('按源码','Source order'),true);
      return picker;
    }

    fileButton(fn) {
      const {t,scope}=this;
      const key=fn.uri || fn.path;
      if (!scope?.files.has(key)) return;
      const label=this.file ? t('显示全部文件','Show all files') : t('只看此文件','Show only this file');
      const file=this.action((this.file?'↶ ':'')+fn.path,()=>this.changeFile(this.file?'':key,file),
        'call-file call-file-toggle');
      file.title=label+' · '+fn.path;
      file.setAttribute('aria-label',file.title);
      return file;
    }

    changeFile(key,control) {
      const {nav,scope,query}=this;
      const {picker,parked}=scope;
      const list=nav.root.querySelector('.call-direct-list');
      const active=nav.activeCall;
      // Keep the all-files page while comparing any number of individual files.
      if (!this.file && key) {
        const body=list.querySelector('.call-results');
        const saved=!list.querySelector('.call-filter-back') && this.park(body,active);
        scope.parked=saved && {...saved,list,body,query,control};
      }
      this.file=key;
      if (!key) scope.parked=undefined;
      if (!key && parked && parked.query===query && this.canRestore(parked,active)) {
        parked.list.querySelector('.call-scope').prepend(picker);
        picker.value='';
        picker.title=picker.getAttribute('aria-label');
        list.replaceWith(parked.list);
        this.restoreDrawer(parked,parked.body,active);
        nav.reframe();
        if (control && parked.control && parked.active===active) {
          parked.control.focus({preventScroll:true});
          return;
        }
      } else nav.render();
      picker.focus({preventScroll:true});
    }

    // The reverse index owns the groups. Reuse the buckets and the option
    // nodes when choosing another call site rebuilds the drawer.
    fileScope(groups) {
      if (this.scope?.groups===groups) return this.scope;
      const files=new Map(),{t,nav}=this;
      for (const group of groups) {
        const {uri,path}=group.fn,key=uri || path;
        if (!files.has(key)) files.set(key,{key,path,rows:[],count:0});
        const file=files.get(key);
        file.rows.push(group);
        file.count+=group.sites.length;
      }
      if (files.size<2) return null;
      const picker=ThreadStudioUI.el('select','call-file-scope');
      picker.setAttribute('aria-label',t('按调用方文件筛选','Filter by caller file'));
      picker.add(new Option(t('全部文件','All files')+' · '+files.size,''));
      const ordered=[...files.values()].sort((a,b)=>b.count-a.count || a.path.localeCompare(b.path));
      const labels=new Map();
      for (const file of ordered) {
        const name=file.path.split(/[\\/]/).at(-1);
        labels.set(name,(labels.get(name) || 0)+1);
      }
      for (const file of ordered) {
        const name=file.path.split(/[\\/]/).at(-1);
        const label=labels.get(name)>1 ? file.path : name;
        const option=new Option(label+' · '+file.count,file.key);
        option.title=file.path;
        picker.append(option);
      }
      picker.addEventListener('change',()=>{
        if (!nav.root.contains(picker) || nav.model!==nav.view.model) return;
        this.changeFile(picker.value);
      });
      this.scope={groups,files,picker};
      return this.scope;
    }

    draw(groups,callers,jobs) {
      const {el}=ThreadStudioUI,{t}=this;
      const list=el('section','call-list');
      const bar=el('div','call-summary');
      if (this.trace || this.asyncSources) {
        list.append(bar);
        const back=this.action(t('返回调用来源','Back to callers'),()=>this.backToCallers(),'call-direct');
        if (!this.choices.length) {
          back.title=back.textContent+' · Esc';
          back.setAttribute('aria-keyshortcuts','Escape');
        }
        bar.append(back);
        if (this.asyncSources) {
          this.nav.work.sources(list,bar);
          return list;
        }
        if (this.trace.truncated || this.choices.at(-1)?.truncated) list.append(el('small','call-warning',
          t('已达搜索上限，仅列出部分静态路径。','Search limit reached. Only some static paths are shown.')));
        if (this.choices.length) this.drawChoices(list,bar);
        else this.drawRoots(list,bar);
        return list;
      }

      let count=groups.reduce((n,group)=>n+group.sites.length,0);
      const scope=callers && (groups.length>=4 || count>=10) && this.fileScope(groups);
      if (scope) {
        const file=scope.files.get(this.file);
        scope.picker.value=this.file;
        scope.picker.title=file?.path || scope.picker.getAttribute('aria-label');
        if (file) {
          groups=file.rows;
          count=file.count;
        }
      }
      const sortable=!callers && groups.length>1;
      const ordered=sortable && this.sourceOrder;
      if (sortable) bar.append(this.orderPicker());
      if (!ordered && (callers || sortable || count>=10)) {
        const total=t(count+' 处调用',count+(count===1?' call site':' call sites'));
        bar.append(el('span','',total));
        if (callers) {
          bar.append(this.action(t('追溯入口','Trace to entry'),()=>this.openSources(false),'call-origins'));
          if (this.nav.work.incoming().length)
            bar.append(this.action(t('异步来源','Async sources'),()=>this.openSources(true),'call-async'));
        }
      }
      if (bar.childElementCount) list.append(bar);
      if (!groups.length && !jobs.length) {
        list.append(el('small','call-empty',t('索引中没有直接调用者。','No direct callers in the index.')));
        return list;
      }
      if (scope) list.append(el('div','call-scope',scope.picker));
      this.groupReads.set(list,this.orderReads || new Map(this.returning?.recent));
      const rows=groups.map(group=>({
        name:group.name,
        key:words(group.name,group.fn?.path,group.sites[0].path),
        sites:group.sites,
        direct:true,
        build:sites=>this.nav.group(group,callers,sites)
      }));
      const asynchronous=jobs.map(job=>this.nav.work.destination(job));
      list.classList.add('call-direct-list');
      if (ordered) {
        list.classList.add('call-ordered');
        this.rows(list,[this.sequence(groups,rows,bar),...asynchronous],count+jobs.length);
        return list;
      }
      const combined=asynchronous.concat(rows);
      // Keep the ordering seen before descending. Re-promoting the returning
      // site would put a later result first and break stepping to its neighbour.
      const active=this.returning ? this.returning.promoted : this.nav.activeCall;
      this.promote(list,combined,active);
      this.rows(list,combined,count+jobs.length,this.returning?.limit);
      return list;
    }

    promote(list,rows,active) {
      if (!active || rows.length<=pageSize) return;
      const selected=rows.findIndex(row=>row.sites.includes(active));
      if (selected>=pageSize) {
        this.promotions.set(list,active);
        rows.unshift(...rows.splice(selected,1));
      }
    }

    entryLabel({fn,label}) {
      const work=this.nav.index.workFor(fn.id,this.nav.states).length>0;
      const caption=work?label+' · '+fn.name:label===fn.name?fn.name:label+' → '+fn.name;
      return {work,caption};
    }

    // Park just the other view's reading point. The two views share a filter,
    // but list batches, map folds and scroll offsets have different meanings.
    switchEntries(list,mapped) {
      const {trace,query,entryReading:prior}=this;
      const saved=prior?.trace===trace && prior.query===query ? prior : undefined;
      const body=list.querySelector('.call-results');
      this.entryReading={trace,query,top:Number(body.dataset.returnTop ?? list.scrollTop),
        page:mapped?this.activeMap:undefined,
        limit:mapped?undefined:Number(body.dataset.batch ?? this.shown(body))};
      this.mapPage=mapped?undefined:saved?.page?.index ?? 0;
      this.resumeMap=saved?.page;
      this.restoreCount=saved?.limit;
      try {this.redraw(query);} finally {
        this.resumeMap=undefined;
        this.restoreCount=undefined;
      }
      const next=this.nav.root.querySelector('.call-entries');
      next.scrollTop=saved?.top ?? 0;
      next.querySelector('.call-origin-map').focus({preventScroll:true});
    }

    drawRoots(list,bar) {
      const {el}=ThreadStudioUI,{t,trace,nav}=this;
      const n=trace.roots.length;
      bar.append(el('span','',t(n+' 个入口函数',n+(n===1?' entry function':' entry functions'))));
      if (!n) {
        list.append(el('small','call-empty',t('未追溯到已绑定的入口。只沿直接调用查找，间接调用和异步触发需要单独核对。',
          'No bound entry found. Only direct calls are followed. Check indirect calls and asynchronous triggers separately.')));
        return;
      }
      const mapped=this.mapPage!==undefined;
      if (n>1) {
        const toggle=this.action(mapped?t('入口列表','Entry list'):t('入口汇合图','Entry map'),()=>{
          this.switchEntries(list,mapped);
        },'call-origin-map');
        toggle.title=mapped?t('返回入口列表','Return to entry list'):
          t('查看多条最短路径在哪里汇合','Show where shortest paths converge');
        bar.append(toggle);
      }
      list.classList.add('call-entries');
      if (mapped) return ZephyrEntryMap.draw(this,list,pageSize);
      this.entryRows??=trace.roots.map(entry=>({
        entry,
        picked:entry.fn.id===nav.path[0].fn.id,
        build:(_,via)=>{
          const {fn,distance,compileState}=entry;
          const item=this.action('',()=>this.continue([{fn}],item),'call-origin');
          item.dataset.fn=fn.id;
          item.setAttribute('aria-pressed',String(fn.id===nav.path[0].fn.id));
          item.title=nav.view.label(fn)+' · '+t('沿最短路径追溯','Follow a shortest path');
          const {work,caption}=this.entryLabel(entry);
          if (work) item.append(el('span','work-tag',t('工作项','Work item')));
          item.append(el('strong','',caption),el('small','call-file',fn.path));
          this.badge(item,compileState);
          if (via && via!==fn) item.append(el('small','call-via',t('途经 ','via ')+via.name));
          item.append(el('span','call-distance',distance?t('最短 '+distance+' 层','Shortest · '+distance+(distance===1?' call':' calls')):
            t('当前函数','Current function')));
          if (!distance) return item;
          const compare=this.action(t('比较路径','Compare paths'),()=>this.compare([{fn}],compare),'call-compare');
          compare.dataset.fn=fn.id;
          compare.title=t('从此入口逐段比较可达路径','Compare routes from this entry one branch at a time');
          compare.setAttribute('aria-label',compare.textContent+' · '+caption);
          return el('div','call-origin-row',item,compare);
        }
      }));
      this.rows(list,this.entryRows);
    }

    drawChoices(list,bar) {
      const {el}=ThreadStudioUI,{t}=this;
      const choice=this.choices.at(-1);
      const {path,groups,compare}=choice;
      const back=this.choices.length===1?t('重选入口','Change entry'):t('退回上次选择','Previous choice');
      bar.append(this.action(back,()=>this.previous(),'call-previous'));
      if (compare) {
        this.drawComparison(list,choice);
        if (!groups.length) return;
      } else {
        const caller=path.at(-1).fn;
        const summary=el('div','call-question',el('span','',t('选择调用位置','Choose call site')),
          el('strong','',caller.name),el('small','call-file',caller.path));
        summary.title=path.map(row=>row.fn.name).join(' → ');
        list.append(summary);
      }
      // Sort and index each draft layer once, even when revisiting a prefix.
      choice.rows??=this.branchRows(choice);
      list.classList.add('call-choice-list');
      this.rows(list,choice.rows);
    }

    branchRows({groups,compare,path}) {
      const {el}=ThreadStudioUI,{t,nav,trace}=this;
      const alternatives=groups.flatMap(group=>group.sites.map(site=>({group,site})));
      alternatives.sort(compare?(a,b)=>a.group.distance-b.group.distance || byLocation(a,b):byLocation);
      const applied=new Set(nav.path.map(row=>row.via));
      return alternatives.map(({group,site})=>{
        const {expression,guards,key}=this.describe(site);
        const condition=guards.at(-1);
        return {
          site,picked:applied.has(site),key:words(group.name,group.fn.path,site.path,key).replaceAll('\\','/'),
          build:()=>{
            const item=this.action('',()=>{
              const next=[...path,{fn:group.fn,via:site}];
              if (compare) this.compare(next,item);
              else this.continue(next,item);
            },'call-branch');
            item.dataset.site=site.id;
            item.setAttribute('aria-pressed',String(applied.has(site)));
            item.title=[site.path+' · '+at(site)+' → '+nav.view.label(group.fn),expression,...guards].join('\n');
            const label=site.args && group.sites.length>1?expression:group.name;
            item.append(el('span','call-position',at(site)),el('strong','',label));
            if (compare) this.preview(item,group);
            if (condition) item.append(el('small','call-file',condition));
            this.badge(item,trace.state(site)==='unknown'?'unknown':group.compileState);
            if (compare) item.append(el('span','call-distance',group.distance===1?t('直达','Direct'):
              t('最少 '+group.distance+' 层','Min. '+group.distance+' calls')));
            return item;
          }
        };
      });
    }

    matchingBranches(choice,tokens) {
      // One fork belongs to one caller. Build its line buckets only when a
      // coordinate is requested, then narrow the same bucket by column.
      const terms=[];
      let rows=choice.rows;
      for (const token of tokens) {
        const range=locationRange(token);
        if (!range) {
          terms.push(token.replaceAll('\\','/'));
          continue;
        }
        if (range.first!==range.last || rows!==choice.rows) {
          rows=rows.filter(row=>within(row.site,range));
          continue;
        }
        if (!choice.lines) {
          choice.lines=new Map();
          for (const row of choice.rows) {
            const {line}=row.site;
            if (!choice.lines.has(line)) choice.lines.set(line,[]);
            choice.lines.get(line).push(row);
          }
        }
        rows=choice.lines.get(range.first) || [];
        if (range.to!==Infinity) rows=rows.filter(row=>within(row.site,range));
      }
      return terms.length?rows.filter(row=>terms.every(term=>row.key.includes(term))):rows;
    }

    drawComparison(list,{path,groups,complete,truncated}) {
      const {el}=ThreadStudioUI,{t,nav,trace}=this;
      const count=groups.reduce((n,group)=>n+group.sites.length,0);
      const summary=el('div','call-question call-comparison');
      const label=el('strong','',this.compact(path.map(row=>row.fn)));
      if (path.length>1) {
        const toggle=el('summary','',label);
        toggle.title=t('查看已选路径的每个调用位置','Inspect each call site in this path');
        const steps=el('ol','call-prefix-steps');
        for (const [i,{fn,via}] of path.entries()) {
          if (!via) continue;
          const caller=path[i-1].fn;
          steps.append(el('li','',el('strong','',caller.name+' → '+fn.name),
            el('small','call-file',via.path+' · '+at(via))));
        }
        summary.append(el('details','call-prefix',toggle,steps));
      } else if (path.length) summary.append(label);
      if (path.some(({fn,via})=>trace.state(fn)==='unknown' || via && trace.state(via)==='unknown')) {
        this.badge(summary,'unknown');
      }
      if (complete) {
        summary.append(el('small','call-file',t('共 '+(path.length-1)+' 层','Calls · '+(path.length-1))));
        summary.append(this.action(t('采用路径','Use path'),()=>this.apply(path),'call-apply'));
      } else if (count) {
        const target=nav.view.by_id.get(nav.view.selected);
        summary.append(el('small','call-file',t(count+' 处调用可到达 ',count+(count===1?' call site to ':' call sites to '))+target.name));
      } else if (!truncated) {
        summary.append(el('small','call-empty',t('没有可继续的路径','No remaining path')));
      }
      list.append(summary);
    }

    compact(route) {
      const names=route.map(fn=>fn.name);
      if (names.length>4) names.splice(1,names.length-3,'…');
      return names.join(' → ');
    }

    preview(item,group) {
      if (group.distance===1) return;
      const route=group.preview();
      const target=this.nav.view.by_id.get(this.nav.view.selected);
      const tail=route.slice(1);
      if (route.at(-1)!==target) {
        if (route.length+1<group.distance) tail.push({name:'…'});
        tail.push(target);
      }
      item.append(ThreadStudioUI.el('span','call-preview','→ '+this.compact(tail)));
    }

    badge(item,state) {
      if (state==='unknown') item.append(ThreadStudioUI.el('small','call-warning',
        this.t('编译条件待确认','Build condition unknown')));
    }

    // Render the first page only. Search also inspects the sites of groups
    // outside the visible page, including columns on shared source lines.
    rows(list,rows,count=rows.length,firstPage=this.restoreCount || pageSize) {
      const {el}=ThreadStudioUI,{nav,t}=this;
      const body=el('div','call-results');
      const direct=list.classList.contains('call-direct-list'),ordered=list.classList.contains('call-ordered');
      if (direct) body.addEventListener('keydown',event=>this.moveSite(event));
      const choice=list.classList.contains('call-choice-list') && this.choices.at(-1);
      let parked,undoPage,previous,previousText,candidates;
      const render=()=>{
        const terms=this.query.trim().split(/\s+/);
        const query=(direct?terms.join(' '):this.query.trim()).toLowerCase();
        if (direct) {
          const cleared=previous && !query;
          const undo=list.querySelector('.call-filter-undo');
          if (undo) {
            if (cleared) undo.dataset.restore=previousText;
            else if (query) delete undo.dataset.restore;
            undo.hidden=terms.length<2 && !undo.dataset.restore;
            if (!undo.hidden) {
              undo.title=undo.dataset.restore ? t('恢复筛选','Restore filter')+' · '+undo.dataset.restore :
                t('移除最后一个筛选词','Remove last filter term')+' · '+terms.at(-1);
              undo.setAttribute('aria-label',undo.title);
            }
          }
          previousText=this.query;
          if (previous===query) return;
          // Backspacing within the shortest proven fragment cannot introduce
          // a missing group. If every row is present, check the headers alone.
          if (query && candidates?.prefix && candidates.query===previous && terms.length===1 &&
              (candidates.rows.length===rows.length || narrows([candidates.prefix],[query])) && !locationRange(query) &&
              candidates.version===this.evidenceVersion && candidates.data===nav.plot.data &&
              candidates.rows.every(row=>row.key.includes(query))) {
            previous=candidates.query=query;
            candidates.tokens=[query];
            return;
          }
          const active=nav.activeCall;
          // The one undo slot holds either the broader query or, after
          // clearing, the last filtered page. Never chain query snapshots.
          const controls=ordered && list.querySelector('.call-site-controls');
          if (previous==='' || cleared || (previous && query.startsWith(previous+' '))) {
            const page=this.park(body,active);
            const saved=page && {...page,query:previous,children:[...body.children],controls};
            if (previous) undoPage=saved;
            else parked=saved;
          }
          if (controls) controls.remove();
          previous=query;
          const saved=cleared ? parked : undoPage?.query===query ? undoPage : undefined;
          if (cleared) parked=candidates=undefined;
          else if (undoPage && !query.startsWith(undoPage.query+' ')) undoPage=undefined;
          if (this.canRestore(saved,active)) {
            body.replaceChildren(...saved.children);
            if (saved.controls) list.querySelector('.call-summary').append(saved.controls);
            this.restoreDrawer(saved,body,active);
            return;
          }
          // A new selection beyond the parked page must stay reachable.
          if (cleared && !ordered) this.promote(list,rows,active);
        }
        nav.buttons.clear();
        nav.groups.clear();
        body.replaceChildren();
        const tokens=query.split(/\s+/);
        // The most recent filtered batch belongs to this fork. Going back
        // reuses the result without retaining controls from the old list.
        if (query && choice && choice.filter?.query!==query) {
          choice.filter={query,rows:this.matchingBranches(choice,tokens)};
        }
        const routes=query && rows===this.entryRows ? this.trace.filterEntries(query) : undefined;
        let visible=query && choice?choice.filter.rows:rows;
        if (routes) visible=rows.filter(row=>routes.via.has(row.entry));
        // Retain at most one complete result page of group references. Never
        // narrow from a partial page or bypass per-site argument checks.
        // Async work labels use contiguous text, so only append to a query.
        const collect=query && direct && !ordered;
        if (collect && candidates && query.startsWith(candidates.query) && narrows(candidates.tokens,tokens))
          visible=candidates.rows;
        let cursor=0,more,pending;
        const next=()=>{
          while (cursor<visible.length) {
            const row=visible[cursor++];
            let sites=row.sites;
            if (query && row.direct) sites=this.matchingSites(row,tokens);
            else if (query && !choice && !routes && !row.key.includes(query)) {
              sites=sites?.filter(site=>at(site).toLowerCase().includes(query));
              if (!sites) continue;
            }
            if (sites && !sites.length) continue;
            return {row,sites};
          }
        };
        const append=(limit=firstPage)=>{
          const matches=collect && !more && firstPage<=pageSize ? [] : undefined;
          more?.remove();
          let remaining=limit;
          firstPage=pageSize;
          // Probe one actual match ahead. A tail of excluded groups should
          // not leave a dead Show more button or enable the next arrow.
          pending??=next();
          while (pending && remaining--) {
            const {row,sites}=pending;
            matches?.push(row);
            const node=row.build(sites,routes?.via.get(row.entry));
            if (direct && !ordered && row.direct && row.sites.length>1) {
              const group=this.siteLists.get(node.querySelector('.call-sites'));
              group.key=row.sites[0];
              group.recent=this.groupReads.get(list);
            }
            body.append(node);
            pending=next();
          }
          if (pending) {
            more=this.action(t('显示更多','Show more'),()=>append(),'call-more-results');
            // The next confirmed group is already known. Group jumps need
            // only that row, while Show more and single-step keep full pages.
            if (direct && !ordered && pending.row.direct) {
              const {row,sites}=pending;
              const recent=this.groupReads.get(list),positions=this.positions.get(sites);
              this.pendingGroups.set(more,{name:row.name,show:()=>append(1),
                get site() {
                  const last=recent.get(row.sites[0]);
                  return sites.length===1 || !last?sites[0]:sites[positions?.get(last)];
                }});
            }
            body.append(more);
          } else if (matches) {
            const full=matches.length && tokens.length===1 && !locationRange(query) &&
              matches.every(row=>row.direct && row.key.includes(query));
            candidates={query,tokens,rows:matches,prefix:full?query:undefined,version:this.evidenceVersion,data:nav.plot.data};
          }
          if (!body.childElementCount) body.append(el('small','call-empty',t('没有匹配项','No matches')));
          nav.highlight();
        };
        append();
      };
      const detailed=rows.some(row=>row.direct && row.sites.length>1) || list.querySelector('.call-order');
      this.results(list,body,detailed || rows.length>=6 || count>=10 || (rows===this.entryRows && rows.length>1),render);
      if (choice || rows===this.entryRows) this.showPicked(list,body,rows);
    }

    shown(body) {
      return body.childElementCount-(body.querySelector('.call-more-results')?1:0);
    }

    // Look up the applied path independently of a draft search. Park its
    // actual page and controls so a round trip needs no filtering or paging.
    showPicked(list,body,rows) {
      const search=list.querySelector('.call-filter');
      if (!search) return;
      const selected=rows.find(row=>row.picked);
      if (!selected) return;
      const {t}=this;
      const label=selected.site?t('定位已选调用','Show selected call'):t('定位已选入口','Show selected entry');
      const preview=ThreadStudioUI.el('div','call-results');
      const show=this.action(label,()=>{
        if (list.contains(preview)) {
          preview.replaceWith(search,body);
          show.textContent=label;
          list.scrollTop=Number(preview.dataset.returnTop);
          show.focus({preventScroll:true});
          return;
        }
        preview.dataset.batch=this.shown(body);
        preview.dataset.returnTop=list.scrollTop;
        preview.replaceChildren(selected.build());
        search.remove();
        body.replaceWith(preview);
        show.textContent=t('返回列表','Back to list');
        const item=preview.querySelector('button');
        list.scrollTop+=item.getBoundingClientRect().top-list.getBoundingClientRect().top-list.querySelector('.call-summary').offsetHeight;
        item.focus({preventScroll:true});
      },'call-show-picked');
      list.querySelector('.call-summary').append(show);
    }

    // Keep one drawer for the lifetime of the return button. Reusing its
    // controls preserves expanded occurrence batches and exact scroll offsets.
    revealDirect(site,list,body,reveal) {
      const {nav,t,query,file}=this;
      const {buttons,groups}=nav;
      const top=body.scrollTop;
      const picker=list.querySelector('.call-file-scope');
      const title=picker?.title;
      this.query=this.file='';
      nav.groups=new Set();
      nav.render();
      const current=nav.root.querySelector('.call-direct-list');
      const back=this.action(t('返回结果','Back to results'),()=>{
        this.file=file;
        this.query=query;
        if (picker) {
          list.querySelector('.call-scope').prepend(picker);
          picker.value=file;
          picker.title=title;
        }
        nav.buttons=buttons;
        nav.groups=groups;
        current.replaceWith(list);
        nav.highlight();
        nav.reframe();
        body.scrollTop=top;
        reveal.focus({preventScroll:true});
      },'call-filter-back');
      back.dataset.site=site.id;
      back.title=[back.textContent+' · Esc',title,query].filter(Boolean).join(' · ');
      current.querySelector('.call-results').before(back);
      nav.highlight();
      nav.buttons.get(site)?.focus({preventScroll:true});
    }

    // Reuse the rendered call button so a caller preview and a callee
    // selection retain their different actions. Shift+Enter is an explicit jump.
    directSearch(search,body) {
      const {el}=ThreadStudioUI,{nav,t}=this;
      const bar=el('div','call-direct-search',search);
      const locate=(activate,enter=false)=>{
        if (!nav.root.contains(search) || nav.model!==nav.view.model || !search.value.trim()) return;
        const item=body.querySelector('.call-site[aria-pressed=true]') || body.querySelector('.call-site');
        if (!item) return;
        if (enter) return this.enterSite(item);
        item.focus({preventScroll:true});
        if (activate) item.click();
        else nav.revealRow(item);
      };
      const go=this.action('↵',()=>locate(true),'call-match-go');
      go.title=t('选中匹配的调用','Select matching call')+' · Enter';
      go.setAttribute('aria-label',go.title);
      search.title+=t('。↓ 聚焦匹配的调用，Enter 选中。聚焦后用 ↑↓ 逐处查看，Esc 返回筛选框。',
        '. ↓ focuses the matching call. Enter selects it. Use ↑↓ to step through call sites. Esc returns to the filter.');
      search.title+=' Shift+Enter · '+(nav.drawer==='up'?t('上溯','Go to caller'):t('进入函数','Enter function'));
      search.setAttribute('aria-keyshortcuts','ArrowDown Enter Shift+Enter Escape');
      search.setAttribute('aria-label',search.title);
      const undo=this.action('↶',()=>{
        if (undo.hidden) return;
        search.value=undo.dataset.restore ?? search.value.trimEnd().replace(/\s+\S+$/,' ');
        search.dispatchEvent(new Event('input'));
        search.focus({preventScroll:true});
        search.setSelectionRange(search.value.length,search.value.length);
      },'call-filter-undo');
      // A single group already has a local cursor. With several groups,
      // leave a pair of controls under the pointer while the list scrolls.
      let current;
      const move=(forward,across=false)=>{
        const up=across?priorGroup:previous,down=across?nextGroup:next;
        const control=forward ? down : up;
        if (control.hidden) return;
        if (current) this.stepSite(current,forward?'ArrowDown':'ArrowUp',across);
        else if (forward) locate(true);
        const opposite=forward ? up : down;
        (control.hidden ? go : control.disabled ? opposite : control).focus({preventScroll:true});
      };
      const previous=this.action('↑',()=>move(false),'call-match-previous');
      const next=this.action('↓',()=>move(true),'call-match-next');
      previous.title=t('上一处匹配调用','Previous matching call');
      next.title=t('下一处匹配调用','Next matching call');
      const priorGroup=this.action('⇈',()=>move(false,true),'call-group-previous');
      const nextGroup=this.action('⇊',()=>move(true,true),'call-group-next');
      const priorLabel=t('上一组调用','Previous call group'),nextLabel=t('下一组调用','Next call group');
      const preview=(button,label,row)=>{
        button.disabled=!row;
        const group=row && this.siteLists.get(row.querySelector('.call-sites'));
        const pending=this.pendingGroups.get(row);
        const site=group?this.groupTarget(group):pending?.site;
        const name=group?row.querySelector('.call-name').textContent:pending?.name;
        const title=site?[label,name,site.path,at(site)].join(' · '):name?label+' · '+name:label;
        if (button.title===title) return;
        button.title=title;
        button.setAttribute('aria-label',title);
      };
      for (const control of [previous,next]) control.setAttribute('aria-label',control.title);
      bar.append(undo,go,previous,next,priorGroup,nextGroup);
      this.matchControls.set(bar,item=>{
        const query=search.value.trim();
        // Once a call is selected, let the reader skip a repeated group
        // without inventing a filter shared by otherwise unrelated names.
        const first=(query || (item && nav.groups.size)) && body.querySelector('.call-site');
        const multiple=first && this.adjacentRow(first,true);
        go.hidden=!query || Boolean(multiple);
        go.disabled=!first;
        previous.hidden=next.hidden=!query || !multiple;
        // Only repeated groups have occurrence cursors. No list scan is
        // needed to decide whether a group jump differs from one step.
        priorGroup.hidden=nextGroup.hidden=!multiple || !nav.groups.size;
        const group=item?.matches('.call-site') && this.siteLists.get(item.closest('.call-sites'));
        if (group) this.rememberGroup(group,group.sites[Number(item.dataset.index)]);
        current=multiple && item?.matches('.call-site') ? item : undefined;
        if (!multiple) return;
        previous.disabled=!current || (current===first && !Number(current.dataset.index));
        const after=current && this.adjacentRow(current,true);
        if (group) group.last=Number(current.dataset.index);
        next.disabled=Boolean(group && group.last===group.sites.length-1 && !after);
        if (!priorGroup.hidden) {
          preview(priorGroup,priorLabel,current && this.adjacentRow(current,false));
          preview(nextGroup,nextLabel,after);
        }
      });
      search.addEventListener('keydown',event=>{
        if (!search.value.trim() || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.shiftKey && event.key!=='Enter') return;
        if (event.key!=='ArrowDown' && event.key!=='Enter') return;
        event.preventDefault();
        event.stopPropagation();
        locate(event.key==='Enter',event.shiftKey);
      });
      body.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing || !search.value.trim() || !event.target.closest('.call-site')) return;
        event.preventDefault();
        event.stopPropagation();
        search.focus({preventScroll:true});
      });
      return bar;
    }

    results(list,body,searchable,render) {
      const {nav,t}=this;
      const scope=list.querySelector('.call-scope');
      if (this.query || searchable || scope) {
        const search=ThreadStudioUI.el('input','call-filter');
        search.type='search';
        const locations=list.matches('.call-direct-list,.call-choice-list');
        search.placeholder=locations
          ? t('函数、参数、条件、文件或 L12:3','Call, argument, condition, file or L12:3')
          : t('筛选函数、路径或行列','Filter by function, path or location');
        if (list.classList.contains('call-entries')) {
          search.placeholder=t('入口或沿途调用 · 函数、文件、L12:3','Entry or call · function, file, L12:3');
          search.title=t('多词匹配同一入口或同一调用点。待确认路径只查入口。',
            'Match all words in one entry or call. Pending routes match entries only.');
        }
        if (locations) search.title=search.placeholder+t('，支持范围 L20-40、L8:3-14',' · L20-40, L8:3-14');
        search.setAttribute('aria-label',search.title || search.placeholder);
        if (scope) {
          search.placeholder=t('函数、参数或行列','Function, argument or line');
        }
        search.value=this.query;
        search.addEventListener('keydown',event=>{
          if (event.key!=='Escape' || event.isComposing || !search.value) return;
          event.stopPropagation();
          event.preventDefault();
          search.value=this.query='';
          render(true);
        });
        search.addEventListener('input',()=>{
          if (!nav.root.contains(search)) return;
          list.querySelector('.call-filter-back')?.remove();
          this.query=search.value;
          render(true);
        });
        const direct=list.classList.contains('call-direct-list');
        (scope || list).append(direct ? this.directSearch(search,body) : search);
        if (direct) {
          const reveal=this.action('',()=>{
            const site=nav.activeCall;
            if (!site || reveal.hidden) return;
            this.revealDirect(site,list,body,reveal);
          },'call-find-selected');
          reveal.title=t('暂时显示已选调用，按 Esc 返回筛选结果','Show the selected call. Esc returns to filtered results');
          reveal.hidden=true;
          list.append(reveal);
        }
      }
      list.append(body);
      render();
    }
  }

  return {mount:nav=>new sources(nav)};
})();
