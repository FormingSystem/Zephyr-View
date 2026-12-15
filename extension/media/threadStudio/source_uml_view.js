'use strict';

/** Both diagrams use the Studio camera, source inspector, selection and navigation history. */
globalThis.ZephyrSourceUmlView=(()=>{
  const {el,button}=ThreadStudioUI;
  const pageSize=20;
  const {location,source_order}=ZephyrSourceUml;
  const sameSite=(a,b)=>a && a.uri===b.uri && a.line===b.line && a.column===b.column && a.id===b.id;

  function captureFrame({camera:{x,y,scale},viewport:{clientWidth:w,clientHeight:h}}) {
    return {dx:x-w/2,dy:y-h/2,scale,w,h};
  }

  // Keep a manual pan when revisiting a message. If the split shrank enough
  // to cut off a previously readable endpoint, center only that axis.
  function restoreFrame(canvas,{dx,dy,scale,w,h,anchor}) {
    const {clientWidth:width,clientHeight:height}=canvas.viewport;
    const box=canvas.layout.positions.get(anchor);
    const axis=(offset,previous,size,pos,span)=>{
      if (box && size<previous) {
        const center=scale*(box[pos]+box[span]/2);
        const extent=2*Math.abs(center+offset)+scale*box[span];
        if (extent<=previous && extent>size) offset=-center;
      }
      return size/2+offset;
    };
    canvas.restoreCamera({x:axis(dx,w,width,'x','w'),y:axis(dy,h,height,'y','h'),scale});
  }

  // Inspect distant ends without changing the selection, source or reading
  // scale. Layout boxes are available even when neither card is mounted.
  class relation_title {
    constructor(nav) {
      this.nav=nav;
      this.root=el('strong','uml-relation-title');
      this.pan=new MutationObserver(()=>this.update());
      this.resize=new ResizeObserver(([entry])=>{
        this.width=entry.contentRect.width;
        this.height=entry.contentRect.height;
        this.update();
      });
    }
    bind(pair) {
      if (pair===this.pair) return;
      const {canvas,t}=this.nav;
      this.pair=pair;
      this.root.replaceChildren();
      if (!pair) {
        this.pan.disconnect();
        this.resize.disconnect();
        this.ends=undefined;
        return;
      }
      const from=canvas.data.nodes.get(pair.from),to=canvas.data.nodes.get(pair.to);
      const same=from.name===to.name && from!==to;
      this.ends=[];
      const end=node=>{
        const control=button(el('span','',node.name),()=>this.center(node.key),'uml-relation-end');
        const at=location(node.row);
        if (same) control.append(el('small','',at));
        control.title=[t('在画布中定位，保持缩放','Center on canvas at current zoom'),node.name,node.row.path,at].join(' · ');
        control.setAttribute('aria-label',control.title);
        this.ends.push({key:node.key,control});
        this.root.append(control);
      };
      end(from);
      if (from===to) this.root.append('↻');
      else {
        this.root.append(ZephyrProjectDiagram.endpoints('','',pair.kind));
        end(to);
      }
      this.width=canvas.viewport.clientWidth;
      this.height=canvas.viewport.clientHeight;
      this.resize.observe(canvas.viewport);
      this.pan.observe(canvas.scene,{attributes:true,attributeFilter:['style']});
      this.update();
    }
    center(key) {
      const {canvas,focusMode}=this.nav;
      canvas.camera.center(canvas.layout.positions.get(key),true);
      focusMode?.path.capture();
      this.update();
    }
    update() {
      if (!this.pair || !this.width || !this.height) return;
      const {layout,camera:{x,y,scale}}=this.nav.canvas;
      // At high zoom a card can be wider than the viewport. A centered
      // oversized card is already at the desired position on that axis.
      const axis=(start,size,limit)=>{
        const center=start+size/2,margin=Math.min(size,limit)/2;
        return center<margin-1?0:center>limit-margin+1?2:1;
      };
      for (const {key,control} of this.ends) {
        const box=layout?.positions.get(key);
        if (!box) continue;
        const dx=axis(x+scale*box.x,scale*box.w,this.width);
        const dy=axis(y+scale*box.y,scale*box.h,this.height);
        const direction='↖↑↗←◎→↙↓↘'[3*dy+dx];
        if (control.dataset.direction!==direction) control.dataset.direction=direction;
      }
    }
  }

  // Search the selected wire without replacing an open directory or changing
  // the diagram's filter. The ordinal belongs to the visible range, not the
  // full wire. Previewing a page never moves the editor or records history.
  class message_picker {
    constructor(reader) {
      this.reader=reader;
      const {nav:{canvas,t},state,count,subset,filtered}=reader;
      const guard=row=>ZephyrProjectDiagram.guard_text(row,t);
      state.lookup??=state.ordered.map((link,cursor)=>({cursor,link,row:link.row,
        search:ZephyrSourceUml.messageText(link,guard)}));
      this.rows=filtered?subset.map((i,cursor)=>({...state.lookup[i],cursor})):state.lookup;
      this.query=el('input');this.query.type='search';
      this.query.placeholder=t('参数、条件、文件、L12:3 或 #21','Argument, condition, file, L12:3 or #21');
      this.query.setAttribute('aria-label',this.query.placeholder);
      this.query.oninput=event=>{if (!event.isComposing) this.search();};
      this.query.oncompositionend=()=>this.search();
      this.results=el('div','uml-index-results');
      this.status=el('small');this.status.setAttribute('role','status');
      const action=(symbol,title,click)=>{
        const item=button(symbol,click);
        item.title=title;item.setAttribute('aria-label',title);return item;
      };
      this.prev=action('‹',t('上一页','Previous page'),()=>this.page(this.start-pageSize));
      this.next=action('›',t('下一页','Next page'),()=>this.page(this.start+pageSize));
      const close=action('×',t('关闭','Close'),()=>this.dialog.close());
      const caption=canvas.edgeName(canvas.layout.pairs.get(canvas.edge));
      this.dialog=el('dialog','uml-message-picker',
        el('div','uml-directory-bar',el('strong','',caption),this.prev,this.status,this.next,close),
        this.query,this.results);
      this.dialog.setAttribute('aria-label',count.title+' · '+caption);
      this.dialog.onclose=()=>this.dialog.remove();
      this.dialog.onkeydown=event=>this.keydown(event);
      canvas.info.append(this.dialog);
      this.dialog.showModal();
      this.query.focus({preventScroll:true});
      this.search();
    }
    keydown(event) {
      // Escape belongs to this dialog, even with an expanded editor pane.
      event.stopPropagation();
      const {target,key}=event;
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!this.matches.length || (target!==this.query && !this.results.contains(target))) return;
      if (target===this.query && key==='Enter') return this.results.firstElementChild.click();
      if (!['ArrowDown','ArrowUp'].includes(key)) return;
      event.preventDefault();
      const down=key==='ArrowDown';
      const at=target===this.query?(down?this.start:this.end-1):
        this.start+[...this.results.children].indexOf(target)+(down?1:-1);
      if (at<0 || at>=this.matches.length) return this.query.focus();
      if (at<this.start || at>=this.end) this.page(at-at%pageSize);
      this.results.children[at-this.start].focus();
    }
    search() {
      const term=this.query.value.trim();
      if (this.term===term) return;
      this.term=term;
      const ordinal=/^#(\d+)$/.exec(term);
      this.matches=ordinal?[this.rows[Number(ordinal[1])-1]].filter(Boolean):ZephyrSourceUml.findRows(this.rows,term);
      const current=this.matches.indexOf(this.rows[this.reader.cursor]);
      this.page(current<0?0:current-current%pageSize);
    }
    page(start) {
      const {reader,results,matches}=this,{canvas,t}=reader.nav;
      this.start=start;
      const end=this.end=Math.min(start+pageSize,matches.length);
      this.prev.disabled=!start;this.next.disabled=end===matches.length;
      this.prev.hidden=this.next.hidden=matches.length<=pageSize;
      this.status.textContent=this.prev.hidden?String(matches.length):(start+1)+'–'+end+' / '+matches.length;
      results.replaceChildren();
      for (let i=start;i<end;i++) {
        const {cursor,row,link}=matches[i];
        const item=button(el('span','',link.detail),()=>{
          if (!this.dialog.open || !canvas.info.contains(this.dialog) || !results.contains(item)) return;
          this.dialog.close();
          reader.move(cursor);
        },'uml-message-hit');
        const where=row.path+' · '+location(row);
        item.prepend(el('small','','#'+(cursor+1)));
        const guard=ZephyrProjectDiagram.guard_text(row,t);
        if (guard) item.append(el('small','',guard));
        item.append(el('small','',where));
        item.title=[link.detail,guard,where].filter(Boolean).join('\n');
        if (reader.cursor===cursor) item.setAttribute('aria-current','step');
        results.append(item);
      }
      if (!matches.length) results.append(el('small','uml-index-empty',t('没有匹配项','No matches')));
      results.scrollTop=0;
      results.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
    }
  }

  // The local layouts share the full diagram's immutable message lists.
  // Sort only a selected list, without changing the order used by the export.
  class message_reader {
    constructor(nav,openActivity) {
      this.nav=nav;
      this.openActivity=openActivity;
      this.cache=new WeakMap();
      const {t}=nav;
      this.activity=button('',()=>{
        if (this.owner && nav.canvas.info.contains(this.activity)) openActivity(this.owner,this.site);
      },'uml-show-activity');
      this.list=el('div','uml-message-list');
      this.prev=button(t('上一处','Previous'),()=>this.move(this.cursor-1),'uml-message-prev');
      this.next=button(t('下一处','Next'),()=>this.move(this.cursor+1),'uml-message-next');
      this.count=button('',()=>{
        if (nav.canvas.info.contains(this.count) && !nav.canvas.info.querySelector('dialog[open]')) new message_picker(this);
      },'uml-message-count');
      this.count.setAttribute('aria-haspopup','dialog');
      this.toggle=button('',()=>this.switchRange(),'uml-message-range');
      const controls=el('div','uml-message-controls',this.toggle,this.prev,this.count,this.next);
      controls.setAttribute('role','group');
      controls.setAttribute('aria-label',t('按源码顺序查看消息','Messages in source order'));
      this.prev.setAttribute('aria-keyshortcuts','ArrowUp');this.next.setAttribute('aria-keyshortcuts','ArrowDown');
      this.prev.title=this.prev.textContent+' ↑';this.next.title=this.next.textContent+' ↓';
      this.bar=el('div','pan-selection uml-message-bar',controls);
      this.bar.addEventListener('keydown',event=>this.keydown(event));
      this.list.addEventListener('keydown',event=>this.keydown(event));
    }
    restore(edge,index) {
      const links=this.nav.canvas.layout?.pairs.get(edge)?.links;
      const state=links && this.cache.get(links);
      if (state?.ordered[index]) state.index=index;
    }
    sequence(pair) {
      let state=this.cache.get(pair.links);
      if (!state) {
        const ordered=pair.links.slice().sort(source_order);
        state={ordered,index:0};
        this.cache.set(pair.links,state);
      }
      return state;
    }
    seek(pair,link) {
      if (pair.links.length<2) return;
      const state=this.sequence(pair);
      state.positions??=new Map(state.ordered.map((item,i)=>[item,i]));
      state.index=state.positions.get(link);
    }
    bindActivity(link) {
      const {canvas,t}=this.nav;
      this.owner=ZephyrSourceUml.message_owner(canvas.data,link);
      this.activity.hidden=!this.owner;
      if (!this.owner) return false;
      this.site=link.row;
      this.activity.textContent=t('定位活动图','Show in activity')+' · '+location(this.site);
      this.activity.title=[this.owner.name,this.site.path,location(this.site)].join(' · ');
      return true;
    }
    messageRow(link) {
      const {canvas,t}=this.nav;
      const row=canvas.messageRow(link);
      const guards=link.row.guards;
      if (!guards?.length) return row;
      const owner=ZephyrSourceUml.message_owner(canvas.data,link);
      if (!owner) return row;
      const badges=row.querySelectorAll('.diagram-guard');
      guards.forEach((guard,i)=>{
        // Directives and argument macros aren't executable decisions. A do
        // loop tests its condition after the body, not at the do token.
        if (!badges[i] || !['runtime','constexpr'].includes(guard.kind) || guard.label?.startsWith('do …') ||
          !Number.isInteger(guard.line) || !Number.isInteger(guard.column)) return;
        const jump=button(badges[i].textContent,()=>{
          if (canvas.info.contains(jump)) this.openActivity(owner,link.row,guard,jump);
        },badges[i].className+' uml-guard-jump');
        jump.title=[t('定位活动图中的判断','Show decision in activity'),jump.textContent,location(guard)].join(' · ');
        jump.setAttribute('aria-label',jump.title);
        badges[i].replaceWith(jump);
      });
      return row;
    }
    inspect() {
      const {canvas}=this.nav;
      const pair=canvas.layout?.pairs.get(canvas.edge);
      if (!pair || pair.links.length<2) {
        if (this.state) this.list.replaceChildren();
        this.state=this.index=this.start=this.matches=this.subset=undefined;
        const single=pair?.links[0];
        if (single && this.bindActivity(single)) {
          canvas.info.append(el('div','pan-selection',this.nav.title.root,this.activity),
            this.messageRow(single));
          return true;
        }
        return;
      }
      const state=this.sequence(pair);
      if (this.state!==state || this.matches!==pair.sites) {
        this.start=undefined;
        this.matches=pair.sites;
        this.subset=undefined;
        if (pair.sites && pair.sites.length<state.ordered.length) {
          const hits=new Set(pair.sites);
          this.subset=[];
          state.ordered.forEach((site,index)=>{if (hits.has(site)) this.subset.push(index);});
        }
      }
      this.state=state;
      this.bar.prepend(this.nav.title.root,this.activity);
      canvas.info.append(this.bar,this.list);
      this.range();
      return true;
    }
    switchRange() {
      const {focusMode:{path},canvas}=this.nav;
      if (!this.subset || !path.current) return;
      path.current={...path.current,allMessages:!path.current.allMessages};
      this.range();canvas.bookmark();
    }
    range() {
      const {state,subset,nav:{t,focusMode:{path}}}=this;
      const filtered=subset && !path.current.allMessages;
      if (this.filtered!==filtered) this.start=undefined;
      this.filtered=filtered;
      this.length=filtered?subset.length:state.ordered.length;
      this.count.disabled=this.length===1;
      this.count.title=this.count.disabled?'':t('查找此连线的消息','Find messages on this connection');
      this.prev.hidden=this.next.hidden=this.length===1;
      this.toggle.hidden=!subset;
      if (subset) this.toggle.textContent=filtered?t('全部 ','All ')+state.ordered.length:
        t('仅匹配 ','Matches ')+subset.length;
      this.show(filtered?Math.max(0,subset.indexOf(state.index)):state.index);
    }
    // Keep absolute source indices in history, even when paging a subset.
    absolute(cursor) {
      return this.filtered?this.subset[cursor]:cursor;
    }
    page(start) {
      const {list,state:{ordered},nav:{canvas,t}}=this;
      this.start=start;
      list.replaceChildren();
      if (start) list.append(button(t('上一页','Previous page'),()=>this.move(start-1),'uml-message-page'));
      const end=Math.min(start+pageSize,this.length);
      for (let i=start;i<end;i++) {
        const index=this.absolute(i);
        const row=this.messageRow(ordered[index]);
        row.dataset.message=index;
        // Open source and locate in panorama must remember the exact same row.
        row.addEventListener('click',event=>{
          if (!canvas.info.contains(row)) return event.stopPropagation();
          if (event.target.closest('button') && index!==this.index) {
            this.show(i);canvas.bookmark();
          }
        },true);
        list.append(row);
      }
      if (end<this.length) list.append(button(t('下一页','Next page'),()=>this.move(end),'uml-message-page'));
    }
    show(cursor) {
      const {state,list,nav:{focusMode:{path}}}=this;
      this.cursor=cursor;
      const index=this.absolute(cursor);
      state.index=this.index=index;
      this.bindActivity(state.ordered[index]);
      this.nav.directory.mark(state.ordered[index]);
      if (path.current && path.current.message!==index) path.current={...path.current,message:index};
      this.count.textContent=(cursor+1)+' / '+this.length;
      this.prev.disabled=cursor===0;this.next.disabled=cursor===this.length-1;
      const first=cursor-cursor%pageSize;
      if (first!==this.start) this.page(first);
      list.querySelector('[aria-current]')?.removeAttribute('aria-current');
      const row=list.querySelector('[data-message="'+index+'"]');
      row.setAttribute('aria-current','step');
      this.revealCurrent(row);
    }
    // Wrapped paths in a narrower split can push the current site out of
    // view. Only scroll the list, never the whole studio or diagram.
    revealCurrent(row) {
      if (!this.state) return;
      const {list}=this;
      row??=list.querySelector('[aria-current]');
      if (!row) return;
      const y=row.getBoundingClientRect().top-list.getBoundingClientRect().top;
      if (y<0 || y+row.offsetHeight>list.clientHeight) list.scrollTop+=y;
    }
    move(cursor) {
      const {canvas}=this.nav;
      if (!canvas.info.contains(this.list) || cursor<0 || cursor>=this.length || cursor===this.cursor) return;
      const focused=document.activeElement;
      this.show(cursor);
      if (focused.disabled || !focused.isConnected) (this.next.disabled?this.prev:this.next).focus({preventScroll:true});
      canvas.bookmark();
      canvas.reveal(this.state.ordered[this.index].row,true);
    }
    keydown(event) {
      if (!this.state || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key==='Escape' && this.nav.focusMode.path.current?.query) {
        event.preventDefault();event.stopPropagation();
        this.nav.focusMode.search('');this.nav.query.focus({preventScroll:true});
        return;
      }
      const at={ArrowUp:this.cursor-1,ArrowDown:this.cursor+1,Home:0,End:this.length-1}[event.key];
      if (at===undefined) return;
      event.preventDefault();event.stopPropagation();this.move(at);
    }
  }

  // Keep the selected edge prominent and give only its confirmed, contiguous
  // predecessors/successors a second accent. Reversing a search at a hub
  // starts a new path; siblings are not calls to one another.
  class message_trace {
    constructor(canvas) {
      this.canvas=canvas;
      this.marked=new Set();
      // A virtualized pan replaces the scene's children, not the layout.
      this.observer=new MutationObserver(()=>this.paint());
    }
    clear() {
      if (!this.pairs) return;
      this.observer.disconnect();
      for (const node of this.marked) node.classList.remove('uml-traced');
      this.marked.clear();
      this.pairs=undefined;
    }
    trace(pairs) {
      this.clear();
      if (!pairs.length) return;
      this.pairs=pairs;
      this.observer.observe(this.canvas.scene,{childList:true});
      this.paint();
    }
    show(steps,item) {
      if (!steps.length || !item) return this.clear();
      const {up}=steps.at(-1),pairs=[];
      for (let i=steps.length-1;i>=0 && steps[i].up===up;i--) pairs.push(steps[i].pair);
      this.trace(pairs);
      if (this.pairs.length===1) return;
      const names=this.pairs.map(pair=>up?pair.to:pair.from);
      if (up) names.unshift(item.pair.from,item.pair.to);
      else names.reverse().push(item.pair.from,item.pair.to);
      return names.map(key=>this.canvas.data.nodes.get(key).name);
    }
    paint() {
      const {cards,paths}=this.canvas;
      this.marked.clear();
      for (const pair of this.pairs) {
        for (const node of [paths?.get(pair.key),cards?.get(pair.from),cards?.get(pair.to)]) {
          if (!node) continue;
          node.classList.add('uml-traced');
          this.marked.add(node);
        }
      }
    }
  }

  // Search across the full communication graph without first choosing a
  // participant. Only the active result page has buttons, even in pane mode.
  class message_directory {
    constructor(nav) {
      this.nav=nav;
      const {t}=nav;
      this.trigger=button(t('消息','Messages'),()=>nav.toggle('messages'),'uml-find-messages');
      this.trigger.title=t('在全图中查找消息','Find messages in the full diagram');
      nav.nodes.after(this.trigger);
      this.query=el('input');this.query.type='search';
      this.query.placeholder=this.prompt=t('查消息，如 L12:3','Find message, e.g. L12:3');
      this.query.title=t('参与者、参数、条件、文件或 L12:3','Participant, argument, condition, file or L12:3');
      this.query.setAttribute('aria-label',this.query.title);
      this.query.oninput=event=>{if (!event.isComposing) this.search();};
      this.query.addEventListener('compositionend',this.query.oninput);
      this.status=el('small');this.status.setAttribute('role','status');
      const action=(label,name,click)=>{
        const item=button(label,click);
        item.title=name;item.setAttribute('aria-label',name);return item;
      };
      this.prev=action('‹',t('上一页','Previous page'),()=>this.page(this.start-pageSize));
      this.next=action('›',t('下一页','Next page'),()=>this.page(this.start+pageSize));
      this.group=button('',()=>this.toggleGrouping(),'uml-hop-group');
      this.group.hidden=true;
      const close=action('×',t('关闭消息列表','Close messages'),()=>nav.close());
      this.steps=[];this.future=[];
      this.trace=new message_trace(nav.canvas);
      this.back=button('↶ '+t('返回','Back'),()=>this.returnToMessage(),'uml-hop-back');
      this.forward=button(t('前进','Forward')+' ↷',()=>this.forwardToMessage(),'uml-hop-forward');
      this.path=el('span','uml-hop-path');this.path.setAttribute('role','status');
      this.up=button('',()=>this.follow(true),'uml-hop-up');
      this.down=button('',()=>this.follow(false),'uml-hop-down');
      this.hops=el('nav','uml-hops',this.back,this.forward,this.path,this.up,this.down);
      this.hops.setAttribute('aria-label',t('按消息方向逐级查看','Follow directed messages'));
      this.hops.hidden=true;
      this.results=el('div','uml-index-results');
      this.panel=el('section','uml-index uml-directory',
        el('div','uml-directory-bar',this.query,this.group,this.prev,this.status,this.next,close),this.hops,this.results);
      this.panel.setAttribute('aria-label',this.trigger.title);
      this.panel.addEventListener('keydown',event=>this.keydown(event));
      nav.panel.after(this.panel);
    }
    sync(layout) {
      const {canvas,focusMode,mode,t}=this.nav;
      if (layout!==this.layout) {
        this.layout=layout;
        this.index=this.rows=this.positions=this.selected=this.term=undefined;
        this.buckets=this.drill=undefined;this.grouped=false;this.group.hidden=true;
        this.steps.length=this.future.length=0;this.hops.hidden=true;this.query.placeholder=this.prompt;
        this.trace.clear();
        this.preview=this.previewStep=undefined;
        this.query.value='';this.results.replaceChildren();
      }
      this.trigger.hidden=!!focusMode.full;
      this.trigger.disabled=!layout?.pairs.size;
      this.panel.hidden=this.trigger.hidden || this.trigger.disabled || mode!=='messages';
      this.trigger.setAttribute('aria-expanded',String(!this.panel.hidden));
      if (this.panel.hidden) {
        this.trace.clear();this.preview=this.previewStep=undefined;
        return;
      }
      this.index??=ZephyrSourceUml.message_index(canvas.data,layout,row=>ZephyrProjectDiagram.guard_text(row,t));
      this.search();
      const pair=layout.pairs.get(canvas.edge);
      if (!pair || pair.links.length===1) this.mark(pair?.links[0]);
      else {
        const state=this.nav.messages.sequence(pair);
        this.mark(state.ordered[state.index]);
      }
      this.directions();
    }
    search() {
      const term=this.query.value.trim().toLowerCase();
      if (!this.index || term===this.term) return;
      this.term=term;
      const step=this.steps.at(-1);
      const rows=this.index.find(term,this.drill?.scope || step?.scope);
      const byPeer=!!this.grouped && !this.drill;
      if (this.rows && !!this.buckets===byPeer && rows.length===this.rows.length &&
        rows.every((item,i)=>this.rows[i]===item)) return;
      this.rows=rows;
      this.buckets=byPeer?this.index.peers(rows,step.up):undefined;
      if (rows===this.index.rows) this.positions=this.index.positions;
      else {
        this.positions=new Map();
        rows.forEach((item,i)=>this.positions.set(item.link,i));
      }
      this.page(this.visibleIndex() ?? 0);
    }
    visibleIndex() {
      const at=this.positions.get(this.selected);
      if (!this.buckets || at===undefined) return at;
      const {pair}=this.rows[at];
      return this.buckets.byKey.get(this.steps.at(-1).up?pair.from:pair.to).slot;
    }
    toggleGrouping() {
      if (!this.steps.at(-1)?.peers) return;
      const previous=this.drill;
      if (previous) this.drill=undefined;
      else this.grouped=!this.grouped;
      this.resetSearch(previous?.value ?? this.query.value);
      if (previous) {
        if (this.start!==previous.start) this.page(previous.start);
        this.results.scrollTop=previous.scrollTop;
      }
    }
    openGroup({key,sites}) {
      if (sites.length===1) return this.choose(sites[0],key);
      // Search and count within the chosen participant only. Neither opening
      // a group nor returning to it is a call hop or an editor navigation.
      const scope=this.steps.at(-1).peers.byKey.get(key).sites;
      this.drill={key,scope,value:this.query.value,start:this.start,scrollTop:this.results.scrollTop};
      this.resetSearch(this.query.value);
    }
    // Preview candidates first. Never infer a runtime stack or silently pick
    // one of several callers, even when they share a wire or a source line.
    directions() {
      const {nav:{t,canvas},index,selected}=this;
      const step=this.steps.at(-1),item=this.rows[this.positions.get(selected)];
      const next=this.future.at(-1)?.view;
      this.forward.hidden=!next;
      if (next) this.forward.title=t('重访消息','Revisit message')+' · '+(next.link?next.link.detail+' · '+location(next.link.row):next.value);
      this.back.hidden=!step;
      this.hops.hidden=!item && !step && !next;
      if (this.preview===item && this.previewStep===step) return;
      this.preview=item;this.previewStep=step;
      const route=this.trace.show(this.steps,item);
      if (this.hops.hidden) return;
      if (!item && !step) {
        this.path.textContent=this.path.title='';
        this.up.hidden=this.down.hidden=true;
        return;
      }
      if (step) this.back.title=t('返回消息','Return to message')+' · '+step.link.detail+' · '+location(step.link.row);
      const {from,to,kind}=(item || step).pair;
      const name=key=>canvas.data.nodes.get(key).name;
      const node=key=>el('span','uml-hop-node',name(key));
      this.path.replaceChildren(node(from),ZephyrProjectDiagram.endpoints('','',kind),node(to));
      if (step) {
        // The pending end (…) becomes the selected edge. Keep the previous
        // endpoint on the opposite side so arrows always read left to right.
        const peer=!item?'…':name(step.up?step.pair.to:step.pair.from);
        const context=el('span','uml-hop-peer',peer);
        if (item?step.up:!step.up) this.path.append(' → ',context);
        else this.path.prepend(context,' → ');
      }
      if (route) {
        const extra=step.up?route.slice(3):route.slice(0,-3);
        const context=el('span','uml-hop-extra',extra.join(' → '));
        if (step.up) this.path.append(' → ',context);else this.path.prepend(context,' → ');
      }
      this.path.append(el('small','',' · '+location((item || step).link.row)));
      this.path.title=route?.join(' → ') || this.path.textContent;
      this.up.hidden=this.down.hidden=!item || kind==='overlap' || kind==='readwrite';
      if (this.up.hidden) return;
      const before=index.incoming.get(from)?.length || 0,after=index.outgoing.get(to)?.length || 0;
      this.up.textContent='← '+t('上游 ','Upstream ')+before;
      this.down.textContent=t('下游 ','Downstream ')+after+' →';
      this.up.title=t('发给 ','Messages to ')+name(from);
      this.down.title=t('来自 ','Messages from ')+name(to);
      this.up.disabled=!before;this.down.disabled=!after;
    }
    follow(up) {
      const item=this.preview;
      if (this.panel.hidden || !item || this.up.hidden) return;
      const {canvas,t}=this.nav,{pair}=item;
      const key=up?pair.from:pair.to;
      const scope=(up?this.index.incoming:this.index.outgoing).get(key);
      if (!scope) return;
      const label=(up?t('上游','Upstream'):t('下游','Downstream'))+' · '+canvas.data.nodes.get(key).name;
      this.future.length=0;
      const groups=this.index.peers(scope,up);
      const peers=groups.groups.length>1 && groups.largest>1?groups:undefined;
      this.steps.push({up,scope,label,peers,...this.position()});
      this.grouped=!!peers && peers.largest>pageSize;
      this.drill=undefined;
      this.resetSearch('');
    }
    position() {
      const {nav:{anchor,canvas},start,results:{scrollTop},query:{value}}=this;
      return {pair:this.layout.pairs.get(canvas.edge),link:this.selected,selected:canvas.selected,
        anchor,start,scrollTop,value,grouped:this.grouped,drill:this.drill,...captureFrame(canvas)};
    }
    resetSearch(value) {
      this.query.value=value;
      const {t,canvas}=this.nav,step=this.steps.at(-1);
      this.group.hidden=!step?.peers;
      const peer=this.drill && canvas.data.nodes.get(this.drill.key);
      this.query.placeholder=peer?.name ?? step?.label ?? this.prompt;
      if (step?.peers) {
        this.group.textContent=peer?'‹ '+peer.name:this.grouped?t('按源码','Source order'):t('按参与者','Group peers');
        this.group.title=peer?t('返回参与者列表','Back to participants')+' · '+peer.name:
          this.grouped?t('逐处显示所有消息','List all message sites'):t('按参与者汇总重复消息','Group repeated messages by participant');
        this.group.setAttribute('aria-label',this.group.title);
      }
      this.term=undefined;this.search();
      this.query.focus({preventScroll:true});
    }
    returnToMessage() {
      if (this.panel.hidden || !this.steps.length) return;
      const step=this.steps.pop();
      this.future.push({step,view:this.position()});
      this.restore(step);
    }
    forwardToMessage() {
      if (this.panel.hidden || !this.future.length) return;
      const {step,view}=this.future.pop();
      this.steps.push({...step,...this.position()});
      this.restore(view);
    }
    restore(step) {
      const {canvas,messages}=this.nav;
      const changed=step.link!==this.selected;
      this.grouped=step.grouped;this.drill=step.drill;
      this.resetSearch(step.value);
      this.nav.anchor=step.anchor;
      this.restoring=true;
      try {
        if (step.pair) {
          messages.seek(step.pair,step.link);
          canvas.selectEdge(step.pair);
        } else canvas.select(step.selected,false);
      } finally {this.restoring=false;}
      restoreFrame(canvas,step);
      if (this.start!==step.start) this.page(step.start);
      this.results.scrollTop=step.scrollTop;
      if (changed && step.link) canvas.reveal(step.link.row,true);
    }
    page(at) {
      const {results,nav:{t}}=this;
      const rows=this.buckets?.groups || this.rows;
      this.start=at-at%pageSize;
      const end=Math.min(this.start+pageSize,rows.length);
      this.prev.disabled=!this.start;this.next.disabled=end===rows.length;
      this.prev.hidden=this.next.hidden=rows.length<=pageSize;
      this.status.textContent=this.prev.hidden?String(rows.length):(this.start+1)+'–'+end+' / '+rows.length;
      results.replaceChildren();
      for (let i=this.start;i<end;i++) results.append(this.buckets?this.peerRow(rows[i]):this.item(rows[i]));
      if (!rows.length) results.append(el('small','uml-index-empty',t('没有匹配项','No matches')));
      results.scrollTop=0;this.highlight();
    }
    peerRow(group) {
      const {canvas,t}=this.nav,{key,sites}=group;
      const peer=canvas.data.nodes.get(key);
      const single=sites.length===1;
      const {row}=sites[0];
      const direction=this.steps.at(-1).up?'←':'→';
      const result=button(el('strong','',direction+' '+peer.name),event=>{
        if (this.results.contains(event.currentTarget)) this.openGroup(group);
      },'uml-hop-peer-row');
      const count=t(sites.length+' 处',sites.length+(single?' site':' sites'));
      const where=row.path.split(/[\\/]/).at(-1)+' · '+location(row)+(single?'':' …');
      result.append(el('small','',where),el('span','',count+(single?' ↗':' ›')));
      result.title=[peer.name,peer.row.path,location(peer.row),count].join(' · ')+'\n'+
        [sites[0].link.detail,row.path,location(row)].join(' · ');
      return result;
    }
    item(item) {
      const {pair,link,row}=item,{canvas,t}=this.nav;
      const where=row.path+' · '+location(row);
      const choose=(event,key)=>{
        if (this.results.contains(event.currentTarget)) this.choose(item,key);
      };
      const endpoint=key=>{
        const node=canvas.data.nodes.get(key);
        const pin=button(node.name,event=>choose(event,key),'uml-endpoint');
        pin.title=t('定位参与者','Center participant')+' · '+node.name+' · '+node.row.path;
        return pin;
      };
      const site=button(el('span','',link.detail),event=>choose(event,pair.from),'uml-site');
      site.append(el('small','',el('span','',row.path.split(/[\\/]/).at(-1)),' · '+location(row)));
      site.title=[canvas.edgeName(pair),link.detail,ZephyrProjectDiagram.guard_text(row,t),where].filter(Boolean).join('\n');
      const arrow=ZephyrProjectDiagram.endpoints('','',pair.kind).trim();
      const result=el('div','uml-directory-row',endpoint(pair.from),el('span','',arrow),endpoint(pair.to),site);
      result.setAttribute('role','group');
      return result;
    }
    mark(link) {
      if (this.panel.hidden || this.selected===link) return;
      if (!this.restoring) this.future.length=0;
      this.selected=link;
      const at=this.visibleIndex();
      if (at!==undefined && (at<this.start || at>=this.start+pageSize)) this.page(at);
      else this.highlight();
    }
    highlight() {
      const {results}=this;
      this.directions();
      results.querySelector('[aria-current]')?.removeAttribute('aria-current');
      const row=results.children[this.visibleIndex()-this.start];
      if (!row) return;
      row.setAttribute('aria-current','step');
      const y=row.getBoundingClientRect().top-results.getBoundingClientRect().top;
      if (y<0 || y+row.offsetHeight>results.clientHeight) results.scrollTop+=y;
    }
    choose({pair,link,row},anchor) {
      if (this.panel.hidden || !this.positions.has(link)) return;
      const {canvas,messages}=this.nav,{positions}=canvas.layout;
      messages.seek(pair,link);
      this.nav.anchor=anchor;
      canvas.selectEdge(pair);
      canvas.camera.centerPair(positions.get(anchor),positions.get(anchor===pair.from?pair.to:pair.from));
      canvas.reveal(row,true);
    }
    keydown(event) {
      if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.key==='Escape') {
        event.preventDefault();event.stopPropagation();
        if (this.drill && (!this.query.value || this.query.value===this.drill.value)) return this.toggleGrouping();
        if (!this.query.value) return this.steps.length?this.returnToMessage():this.nav.close();
        this.query.value='';this.search();this.query.focus({preventScroll:true});return;
      }
      const groupRow=this.buckets && event.target.matches('.uml-hop-peer-row');
      if (event.target!==this.query && !groupRow) return;
      const rows=this.buckets?.groups || this.rows;
      const at=groupRow?this.start+[...this.results.children].indexOf(event.target):this.visibleIndex();
      const here=at>=this.start && at<this.start+pageSize;
      const index={Enter:here?at:this.start,ArrowDown:here?at+1:this.start,
        ArrowUp:here?at-1:Math.min(this.start+pageSize,rows.length)-1}[event.key];
      if (index===undefined) return;
      event.preventDefault();event.stopPropagation();
      const item=rows[index];
      if (!item) return;
      if (!this.buckets) return this.choose(item,item.pair.from);
      if (event.key==='Enter') return this.openGroup(item);
      if (index<this.start || index>=this.start+pageSize) this.page(index);
      const row=this.results.children[index-this.start];
      row.focus({preventScroll:true});row.scrollIntoView({block:'nearest'});
    }
  }

  // This is reading history, not a call chain. Searching for another participant
  // can cross disconnected parts of the application.
  class participant_path {
    constructor(focus) {
      this.focus=focus;
      const {canvas,t}=focus;
      this.back=button('← '+t('上一层','Back one level'),()=>this.returnTo(this.current.previous),'uml-path-back');
      this.expand=button('',event=>{
        this.showList(this.list.hidden);
        if (!event.detail) this.list.firstElementChild?.focus({preventScroll:true});
      },'uml-path-expand');
      this.recent=el('div','uml-path-recent');
      this.list=el('div','uml-path-list');
      this.root=el('nav','uml-path',el('div','uml-path-bar',this.back,this.expand,this.recent),this.list);
      this.root.setAttribute('aria-label',t('参与者浏览路径','Participant history'));
      this.root.hidden=this.list.hidden=true;
      this.root.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || this.list.hidden) return;
        event.preventDefault();event.stopPropagation();
        this.showList(false);this.expand.focus({preventScroll:true});
      });
      // The shared inspector may center the destination before notifying the
      // selection listener. Capture the departing frame before that happens.
      canvas.root.addEventListener('click',event=>{
        if (!this.list.hidden && !this.root.contains(event.target)) this.showList(false);
        this.capture();
      },true);
      canvas.viewport.addEventListener('wheel',()=>this.capture(),{passive:true});
      canvas.viewport.addEventListener('pointerup',()=>this.capture());
      canvas.viewport.addEventListener('keydown',()=>this.capture());
    }
    capture() {
      if (!this.current) return;
      const {camera:{x,y,scale},layout,viewport}=this.focus.canvas;
      // Store the center relative to the viewport. A split may be resized while
      // reading another participant. No layout or DOM references enter history.
      this.current.view={dx:x-viewport.clientWidth/2,dy:y-viewport.clientHeight/2,scale,stacked:layout.stacked};
      const {mode,results,items}=this.focus.nav;
      if (mode==='links') {
        this.current.scroll=results.scrollTop;
        this.current.loaded=items?.size;
      }
    }
    visit(anchor,edge,scope,restore) {
      const previous=this.current;
      if (!restore && previous?.anchor===anchor) return;
      this.current=restore || {anchor,edge,scope,previous,depth:(previous?.depth || 0)+1,
        jump:!!previous && previous.anchor!==anchor &&
          !this.focus.links.all.some(link=>link.peer.key===previous.anchor)};
      this.render();
    }
    returnTo(step) {
      const {focus}=this;
      focus.open(step.anchor,step.edge,step);
      focus.canvas.bookmark();
      (step.previous?this.back:focus.toggle).focus({preventScroll:true});
    }
    item(step,current=false) {
      const node=this.focus.full.data.nodes.get(step.anchor);
      const at=node.row.path+' · '+location(node.row);
      const link=current?el('strong','',node.name):button(el('span','',node.name),()=>this.returnTo(step),'uml-path-item');
      if (current) link.setAttribute('aria-current','step');
      link.title=node.name+' · '+at;
      return link;
    }
    render() {
      const {current}=this;
      this.root.hidden=!current?.previous;
      this.recent.replaceChildren();
      this.showList(false);
      if (this.root.hidden) return;
      const levels=[];
      for (let p=current;p && levels.length<3;p=p.previous) levels.unshift(p);
      for (const step of levels) {
        const part=el('span','uml-path-level');
        if (step.previous) {
          const arrow=el('span','',step.jump?'⋯':'›');
          if (step.jump) arrow.title=this.focus.t('跨参与者跳转','Jump to another participant');
          part.append(arrow);
        }
        part.append(this.item(step,step===current));
        this.recent.append(part);
      }
    }
    showList(open) {
      const {current,list,expand}=this;
      list.replaceChildren();list.hidden=!open;
      expand.setAttribute('aria-expanded',String(open));
      if (!current) return;
      expand.textContent=this.focus.t('路径 ','Path ')+current.depth+(open?' ▴':' ▾');
      if (!open) return;
      const append=start=>{
        let step=start;
        for (let i=0;step && i<pageSize;i++,step=step.previous) {
          const link=this.item(step);
          const node=this.focus.full.data.nodes.get(step.anchor);
          link.prepend(el('small','',String(step.depth)));
          link.append(el('small','',node.row.path+' · '+location(node.row)));
          list.append(link);
        }
        if (step) {
          const more=button(this.focus.t('更早的层级','Earlier levels')+' · '+step.depth,()=>{
            more.remove();append(step);
          },'uml-path-more');
          list.append(more);
        }
      };
      append(current.previous);list.scrollTop=0;
    }
  }

  class neighbor_pager {
    constructor(focus) {
      this.focus=focus;
      const {t}=focus;
      const arrow=(symbol,title,delta)=>{
        const item=button(symbol,()=>this.change(this.page+delta,true));
        item.title=title;item.setAttribute('aria-label',title);
        return item;
      };
      this.prev=arrow('‹',t('上一组参与者','Previous peers'),-1);
      this.next=arrow('›',t('下一组参与者','Next peers'),1);
      this.range=el('output');
      this.toggle=button('',()=>this.change(this.page,!this.paged,true),'uml-peer-toggle');
      this.root=el('div','uml-peer-pages',this.prev,this.range,this.next,this.toggle);
      this.root.setAttribute('role','group');
      this.root.setAttribute('aria-label',t('相邻参与者','Neighboring participants'));
    }
    change(page,paged,keep=false) {
      const {focus}=this;
      focus.path.capture();
      const {current}=focus.path;
      const edge=keep?current.edge:undefined;
      const restore={...current,page,paged,edge,view:undefined};
      if (!keep) {restore.message=undefined;restore.allMessages=false;}
      focus.open(current.anchor,edge,restore,undefined,focus.rows);
      focus.canvas.bookmark();
    }
    visible(rows,edge) {
      const {focus:{path:{current},t}}=this;
      const {size,count,pages,byPair,self}=ZephyrSourceUml.peer_pages(rows,current.anchor);
      this.root.hidden=pages.length<=1;
      // Once the neighborhood spans more than two list pages, open a
      // bounded drawing by default. The searchable list always spans all peers.
      this.paged=pages.length>1 && (current.paged ?? count>2*pageSize);
      this.page=byPair.get(edge) ?? Math.min(current.page || 0,Math.max(0,pages.length-1));
      if (this.root.hidden) return rows;
      this.prev.hidden=this.next.hidden=this.range.hidden=!this.paged;
      this.prev.disabled=this.page===0;
      this.next.disabled=this.page===pages.length-1;
      const first=this.page*size;
      this.range.textContent=(first+1)+'–'+Math.min(first+size,count)+' / '+count;
      this.toggle.textContent=this.paged?t('显示全部','Show all'):t('分组浏览','Browse groups');
      this.toggle.title=this.paged?t('显示所有相邻参与者','Show every neighbor'):
        t('每组显示 '+size+' 个相邻参与者','Show '+size+' neighbors per group');
      if (!this.paged) return rows;
      current.page=this.page;
      return self.length?pages[this.page].concat(self):pages[this.page];
    }
  }

  class communication_focus {
    constructor(nav) {
      this.nav=nav;
      const {canvas,t}=nav;
      this.canvas=canvas;this.t=t;
      this.searchText=new WeakMap();
      this.toggle=button('',()=>{
        canvas.bookmark();
        if (this.full) this.leave();
        else this.open(nav.anchor,canvas.edge);
        canvas.bookmark();
      },'uml-focus-toggle');
      this.toggle.hidden=true;
      nav.links.after(this.toggle);
      this.path=new participant_path(this);
      this.choices=[
        ['in',t('上游','Upstream'),t('谁向当前参与者发送消息','Who sends messages to the current participant')],
        ['all',t('全部','All'),t('全部相邻参与者，自调用和无向关系仅在这里显示','All neighbors. Self-links and undirected links appear only here.')],
        ['out',t('下游','Downstream'),t('当前参与者向谁发送消息','Who receives messages from the current participant')]
      ].map(([key,label,title])=>{
        const control=button('',()=>this.switchScope(key));
        control.dataset.scope=key;
        control.title=title;
        return {key,label,control};
      });
      const picker=el('div','uml-directions',...this.choices.map(item=>item.control));
      picker.setAttribute('role','group');
      picker.setAttribute('aria-label',t('按消息方向筛选，相邻参与者去重计数','Message direction and distinct neighbor counts'));
      this.pager=new neighbor_pager(this);
      this.bar=el('div','uml-focus-bar',this.path.root,picker,this.pager.root);
      this.bar.hidden=true;
      canvas.viewport.before(this.bar);
      canvas.camera.onResize=()=>this.resize();
    }

    resize() {
      const {canvas}=this,{layout,camera,viewport}=canvas;
      const {clientWidth:w,clientHeight:h}=viewport;
      if (!layout || !w || !h) return false;
      this.nav.messages.revealCurrent();
      if (this.full) {
        if (layout.stacked!==(w<layout.minWidth)) this.open(this.anchor,canvas.edge,undefined,undefined,this.rows);
        else if (camera.x===this.frameX && camera.y===this.frameY) {
          this.center();camera.apply();
        } else return false;
        return true;
      }
      // Preserve the actual reading point, including a manual pan. If a
      // previously visible endpoint no longer fits, favor the chosen end.
      const previous=this.size;
      this.size={w,h,layout};
      if (previous?.layout!==layout || previous.w===w && previous.h===h) return false;
      const {x,y,scale}=camera;
      restoreFrame(canvas,{w:previous.w,h:previous.h,dx:x-previous.w/2,dy:y-previous.h/2,scale,anchor:this.nav.anchor});
      return true;
    }

    switchScope(scope) {
      const {current}=this.path;
      if (scope===current.scope) return;
      this.path.capture();
      const {anchor,scope:from,previous,depth,jump,frames,...state}=current;
      const {edge,message}=state;
      const saved=frames?.[scope];
      // Returning to a filter restores its own reading position. Prefer a newly
      // selected message if it also exists in the destination direction.
      const keep=edge!==undefined && this.links[scope].some(link=>link.pair.key===edge &&
        (!saved?.query || this.matching([link],saved.query).length));
      const next=keep?edge:saved?.edge;
      const restore={anchor,previous,depth,jump,...saved,scope,edge:next,view:next===saved?.edge?saved?.view:undefined,
        message:keep?message:saved?.message,frames:{...frames,[from]:state}};
      this.open(anchor,next,restore);
      this.canvas.bookmark();
    }

    showCall(anchor,{pair,link}) {
      // Save the current local frame without repainting the full application.
      // The target might be outside a previous direction, filter or peer page.
      this.path.capture();
      const current=this.path.current;
      const previous=current?.anchor===anchor?current.previous:current;
      this.nav.messages.seek(pair,link);
      this.open(anchor,pair.key,{anchor,edge:pair.key,scope:'all',previous,
        depth:(previous?.depth || 0)+1,jump:!!previous &&
          !this.nav.outline().relations.get(anchor).some(item=>item.peer.key===previous.anchor),
        message:pair.links.length>1?this.nav.messages.sequence(pair).index:undefined});
      this.canvas.bookmark();
    }

    search(query) {
      const {current}=this.path;
      if ((current.query || '')===query) return;
      const rows=this.matching(this.links[this.scope],query);
      // Typing more of the same name often leaves the exact same results.
      // Keep the existing wires, inspector and camera in this case.
      if (query && current.query && !current.allMessages && this.sameResults(rows)) {
        this.path.current={...current,query};
        this.nav.listQuery=query;
        return;
      }
      this.path.capture();
      const {anchor,edge,message,view,scroll,loaded,page,paged}=current;
      // A temporary search must not replace a direction's original viewport.
      // Keep only scalar coordinates and keys in the history.
      const baseline=current.baseline || {edge,message,view,scroll,loaded,page,paged};
      const restore={...current,query,allMessages:false,page:0,view:undefined,scroll:0,loaded:0,baseline:query?baseline:undefined};
      if (!query) Object.assign(restore,baseline);
      this.open(anchor,restore.edge,restore,undefined,rows);
    }
    sameResults(rows) {
      return rows.length===this.rows.length && rows.every((row,i)=>{
        const old=this.rows[i];
        return row===old || row.pair===old.pair && row.sites && old.sites && row.sites.length===old.sites.length &&
          row.sites.every((site,n)=>site===old.sites[n]);
      });
    }
    matches(item,term) {
      if (/^l\d+(?::\d+)?$/.test(term)) {
        const at=location(item.row).toLowerCase();
        return at===term || at.startsWith(term+':');
      }
      if (!this.searchText.has(item)) {
        this.searchText.set(item,[item.name,item.detail,item.row.path,location(item.row)].join(' ').toLowerCase());
      }
      return this.searchText.get(item).includes(term);
    }
    matching(links,query) {
      if (!query) return links;
      const terms=query.toLowerCase().split(/\s+/);
      const rows=[];
      for (const link of links) {
        const rest=terms.filter(term=>!this.matches(link.peer,term));
        if (!rest.length) rows.push(link);
        else {
          // Terms left over from the participant must match one source site.
          // Collect only the hits. The complete pair still drives the canvas
          // and we only sort the selected relationship in the message reader.
          const sites=link.pair.links.filter(item=>rest.every(term=>this.matches(item,term)));
          if (sites.length) rows.push({...link,sites});
        }
      }
      return rows;
    }

    sync() {
      const {canvas,t,full}=this;
      this.toggle.hidden=!canvas.data;
      this.toggle.textContent=full?t('返回全图','Back to full diagram'):t('仅看上下游','Focus connections');
      this.toggle.title=full?t('恢复全图的原位置与缩放','Restore the full diagram and zoom'):
        t('只显示当前参与者的直接上下游','Show only direct neighbors of the current participant');
      if (!full) {
        if (canvas.layout && this.size?.layout!==canvas.layout && canvas.viewport.clientWidth) {
          this.size={w:canvas.viewport.clientWidth,h:canvas.viewport.clientHeight,layout:canvas.layout};
        }
        return;
      }
      if (canvas.selected!==undefined && canvas.selected!==this.anchor) {
        // Selecting a visible card, including via the inspector, advances the focus.
        this.open(canvas.selected);
        return true;
      }
      if (this.path.current.edge!==canvas.edge) {
        this.path.current={...this.path.current,edge:canvas.edge,message:undefined,allMessages:false};
        this.path.capture();
      }
      const count=canvas.data.nodes.size+' / '+full.data.nodes.size;
      canvas.caption.textContent=canvas.data.nodes.get(this.anchor).name+' · '+count;
      canvas.caption.title=canvas.caption.textContent+' · '+t('可见参与者（含当前） / 全图参与者','Visible participants (including current) / full diagram');
    }

    open(anchor,edge,restore,home,rows) {
      const {canvas}=this;
      if (!this.full) {
        const {selected,edge:chosen}=canvas;
        const scroll=this.nav.mode==='messages'?this.nav.directory.results.scrollTop:undefined;
        this.full={data:canvas.data,layout:canvas.layout};
        this.home={anchor:this.nav.anchor,selected,edge:chosen,message:this.nav.messages.index,scroll,...captureFrame(canvas)};
        canvas.camera.scale=1;
      }
      if (home) this.home=home;
      const index=this.nav.outline();
      this.links=ZephyrSourceUml.directions(index,anchor);
      const preferred=restore?.scope || this.path.current?.scope || 'all';
      // Follow the same direction until the route ends. At a leaf keep the
      // connection we arrived on visible rather than leaving an isolated card.
      this.scope=this.links[preferred].length?preferred:'all';
      this.path.visit(anchor,edge,this.scope,restore);
      this.bar.hidden=false;
      for (const {key,label,control} of this.choices) {
        control.textContent=label+' '+this.links.counts[key];
        control.disabled=key!=='all' && !this.links[key].length;
        control.setAttribute('aria-pressed',String(key===this.scope));
      }
      this.anchor=anchor;
      const {data,layout}=this.full;
      this.rows=rows || this.matching(this.links[this.scope],this.path.current.query);
      // Preview a unique result without opening source or adding a history
      // entry on every keystroke. A partial line number can temporarily miss.
      if (this.path.current.query && this.rows.length===1) edge=this.rows[0].pair.key;
      const visible=this.pager.visible(this.rows,edge);
      const local=ZephyrSourceUml.neighborhood(data,layout,index,anchor,canvas.viewport.clientWidth,this.scope,visible);
      if (!local.layout.pairs.has(edge)) edge=undefined;
      Object.assign(canvas,local,{selected:edge===undefined?anchor:undefined,edge,main:anchor});
      if (restore?.edge===edge) this.nav.messages.restore(edge,restore?.message);
      if (restore?.view) canvas.camera.scale=restore.view.scale;
      this.center();
      if (restore?.view?.stacked===local.layout.stacked) {
        const {dx,dy}=restore.view;
        canvas.camera.x=canvas.viewport.clientWidth/2+dx;
        canvas.camera.y=canvas.viewport.clientHeight/2+dy;
      }
      canvas.arrange(true);canvas.camera.apply();
      this.path.capture();
    }
    center(peer) {
      const {camera,viewport,layout}=this.canvas;
      const box=layout.positions.get(this.anchor);
      const pair=layout.pairs.get(this.canvas.edge);
      if (!peer && pair) peer=layout.positions.get(pair.from===this.anchor?pair.to:pair.from);
      // Keep each axis stable if it already fits. Otherwise reveal the chosen message.
      const axis=(size,pos,span)=>{
        let point=box[pos]+box[span]/2;
        if (layout.area[span]*camera.scale<=size-16) point=layout[span]/2;
        else if (peer) {
          const left=Math.min(box[pos],peer[pos]),right=Math.max(box[pos]+box[span],peer[pos]+peer[span]);
          point=(right-left)*camera.scale<=size-12?(left+right)/2:peer[pos]+peer[span]/2;
        }
        return size/2-point*camera.scale;
      };
      this.frameX=camera.x=axis(viewport.clientWidth,'x','w');
      this.frameY=camera.y=axis(viewport.clientHeight,'y','h');
      camera.fitted=false;
    }
    leave() {
      const {canvas,full,home}=this;
      if (!full) return;
      this.clear();
      this.nav.anchor=home.anchor;
      if (home.scroll!==undefined) this.nav.mode='messages';
      Object.assign(canvas,full,{selected:home.selected,edge:home.edge,main:full.data.entry});
      this.nav.messages.restore(home.edge,home.message);
      canvas.caption.textContent=full.data.title;
      canvas.arrange(true);
      restoreFrame(canvas,home);
      if (home.scroll!==undefined) this.nav.directory.results.scrollTop=home.scroll;
    }
    clear() {
      this.full=this.home=this.anchor=undefined;
      this.size=undefined;
      this.bar.hidden=true;
      this.scope=this.links=this.rows=undefined;
      this.path.current=undefined;this.path.render();
      this.canvas.caption.removeAttribute('title');
    }
  }

  // Keep the last node search apart from the connections panel. Only the
  // current page has DOM nodes, even when a jump lands at the end of a file.
  class node_pages {
    constructor(nav) {
      this.nav=nav;
      const {t}=nav;
      this.prev=button('‹',()=>this.show(this.state.start-pageSize,0),'uml-node-prev');
      this.next=button('›',()=>this.show(this.state.start+pageSize,0),'uml-node-next');
      this.prev.title=t('上一页','Previous page');
      this.next.title=t('下一页','Next page');
      for (const b of [this.prev,this.next]) b.setAttribute('aria-label',b.title);
      this.range=el('small');
      this.locate=button('',()=>this.reveal(),'uml-node-locate');
      this.bar=el('div','uml-node-pages',this.locate,this.prev,this.range,this.next);
      this.bar.hidden=true;
      nav.results.before(this.bar);
    }
    clear() {
      this.all=this.state=this.back=undefined;
      this.bar.hidden=true;
    }
    pause() {
      if (this.state && this.nav.mode==='nodes') this.state.scroll=this.nav.results.scrollTop;
      this.bar.hidden=true;
    }
    scope(query='',filter='') {
      const rows=this.nav.index.find(query.trim(),filter),offsets=new Map();
      rows.forEach(({node},i)=>offsets.set(node.key,i));
      return {query,filter,rows,offsets,start:0,scroll:0};
    }
    reset() {
      this.all??=this.scope();
      this.state??={...this.all};
      this.restore(this.state);
    }
    restore(state) {
      this.state=state;
      this.nav.query.value=state.query;
      this.nav.filter.value=state.filter;
      if (state.key!==this.selected() && state.offsets.has(this.selected())) this.focusPage();
      else this.show(state.start,state.scroll);
    }
    search() {
      const {query,filter}=this.nav;
      this.back=undefined;
      this.state=(query.value || filter.value)?this.scope(query.value,filter.value):{...this.all};
      this.focusPage();
    }
    reveal() {
      if (this.back) {
        const saved=this.back;
        this.back=undefined;
        this.restore(saved);
        return;
      }
      const {state}=this,key=this.selected();
      if (!state.offsets.has(key)) {
        state.scroll=this.nav.results.scrollTop;
        this.back=state;
        this.restore({...this.all});
      } else this.focusPage();
    }
    selected() {
      const {canvas,focusMode}=this.nav;
      return canvas.selected ?? focusMode?.anchor;
    }
    focusPage() {
      const index=this.state.offsets.get(this.selected()) ?? 0;
      this.show(index-index%pageSize);
    }
    show(start,scroll) {
      const {nav,state}=this;
      const {rows}=state,end=Math.min(rows.length,start+pageSize);
      state.start=start;
      nav.status.textContent=String(rows.length);
      nav.items=new Map();
      nav.results.replaceChildren(...rows.slice(start,end).map(row=>nav.row(row)));
      if (!rows.length) nav.results.append(el('small','uml-index-empty',nav.t('没有匹配项','No matches')));
      this.prev.disabled=!start;
      this.next.disabled=end===rows.length;
      this.range.textContent=(start+1)+'–'+end;
      this.prev.hidden=this.next.hidden=this.range.hidden=rows.length<=pageSize;
      nav.results.scrollTop=scroll ?? 0;
      this.mark(scroll===undefined);
    }
    mark(force=false) {
      const {nav,state}=this,key=this.selected();
      const moved=force || state.key!==key;
      if (!force && moved && state.offsets.has(key) && !nav.items.has(key)) return this.focusPage();
      state.key=key;
      const index=state.offsets.get(key);
      for (const [id,item] of nav.items) item.setAttribute('aria-pressed',String(id===key));
      const current=this.all.rows[this.all.offsets.get(key)];
      this.locate.hidden=!this.back && (!current || state.rows.length<=pageSize && index!==undefined);
      this.bar.hidden=this.prev.hidden && this.locate.hidden;
      if (this.back) this.locate.title=this.locate.textContent='↶ '+nav.t('返回筛选','Back to filter');
      else if (current) {
        this.locate.textContent='◎ '+nav.t('当前','Current')+' · '+current.at;
        this.locate.title=[nav.t('在目录中定位当前节点','Locate selected node in list'),current.node.name,current.file,current.at].join(' · ');
      }
      const row=nav.items.get(key);
      if (moved && row) {
        const bounds=nav.results.getBoundingClientRect(),box=row.getBoundingClientRect();
        if (box.top<bounds.top || box.bottom>bounds.bottom)
          nav.results.scrollTop+=box.top-bounds.top-(bounds.height-box.height)/2;
      }
    }
  }

  // The full diagram's peer list can be read in either direction. Record
  // explicit peer jumps only, not each click, pan or control-flow step.
  class connection_trail {
    constructor(nav) {
      this.nav=nav;
      this.name=el('strong');
      this.counts=el('small');
      this.back=button('←',()=>this.move(false),'uml-connection-back');
      this.next=button('→',()=>this.move(true),'uml-connection-forward');
      this.header=el('div','uml-index-origin',this.back,this.next,this.name,this.counts);
      nav.results.before(this.header);
      this.clear();
    }
    clear() {
      this.past=[];
      this.future=[];
      this.saved=undefined;
      this.header.hidden=true;
    }
    position() {
      const {anchor,query,filter,results,items}=this.nav;
      return {anchor,query:query.value,filter:filter.value,loaded:items.size,scroll:results.scrollTop};
    }
    pause() {
      if (!this.header.hidden) this.saved=this.position();
      this.header.hidden=true;
    }
    take(anchor) {
      const saved=this.saved;
      this.saved=undefined;
      if (saved?.anchor===anchor) return saved;
    }
    capture() {
      const {canvas,messages}=this.nav;
      const {selected,edge,flowSteps}=canvas;
      // A detour from a join must not lose the branch used to reach it.
      const steps=flowSteps && {at:flowSteps.at,trail:flowSteps.trail.slice()};
      return {...this.position(),selected,edge,message:messages?.index,steps,...captureFrame(canvas)};
    }
    jump(peer) {
      const {nav}=this;
      if (!nav.local() && peer.key!==nav.anchor) {
        this.past.push(this.capture());
        if (this.past.length>64) this.past.shift();
        this.future.length=0;
      }
      nav.focus(peer);
    }
    move(forward) {
      const {nav}=this,{canvas,messages}=nav;
      const target=(forward?this.future:this.past).pop();
      if (!target) return;
      (forward?this.past:this.future).push(this.capture());
      // Preserve the origin on incoming edges as well as outgoing ones.
      nav.anchor=target.anchor;
      nav.items=undefined;
      this.saved=target;
      if (target.steps) Object.assign(canvas.flowSteps,target.steps);
      const pair=canvas.layout.pairs.get(target.edge);
      if (pair) {
        messages?.restore(target.edge,target.message);
        canvas.selectEdge(pair,false);
      } else canvas.select(target.selected,false,false);
      restoreFrame(canvas,target);
      const control=forward?this.next:this.back;
      (control.disabled?(forward?this.back:this.next):control).focus({preventScroll:true});
    }
    render(origin,counts) {
      const {nav:{canvas,t}}=this;
      const label=node=>[node.name,node.row.path,location(node.row)].join(' · ');
      this.header.hidden=false;
      this.name.textContent=origin.name;
      this.name.title=label(origin);
      this.counts.textContent=counts;
      const update=(control,action,stack)=>{
        const node=canvas.data.nodes.get(stack.at(-1)?.anchor);
        control.hidden=!this.past.length && !this.future.length;
        control.disabled=!node;
        control.title=node?action+' · '+label(node):action;
        control.setAttribute('aria-label',control.title);
      };
      update(this.back,t('返回上个关系节点','Back to previous connection'),this.past);
      update(this.next,t('前进到下个关系节点','Forward to next connection'),this.future);
    }
  }

  // The list is paged independently from the diagram. A wire selected on
  // the canvas must remain identifiable even outside the current results.
  class connection_feedback {
    constructor(nav) {
      this.nav=nav;
      this.byPair=new WeakMap();
      this.rows=new WeakMap();
      this.observer=new MutationObserver(()=>this.paint());
      // One set of listeners even if a high fan-in list is expanded many times.
      nav.panel.addEventListener('pointerenter',event=>this.show(event.target),true);
      nav.panel.addEventListener('pointerleave',event=>{
        if (this.active===event.target) this.clearPreview();
      },true);
      nav.panel.addEventListener('focusin',event=>{
        if (event.target.matches(':focus-visible')) this.show(event.target.closest('.uml-index-relation'));
      });
      nav.panel.addEventListener('focusout',event=>{
        if (this.active?.contains(event.target) && !this.active.contains(event.relatedTarget)) this.clearPreview();
      });
    }
    show(row) {
      const pair=this.rows.get(row);
      if (!pair || row===this.active || !this.nav.canvas.layout.pairs.has(pair.key)) return;
      this.clearPreview();
      this.active=row;
      this.observer.observe(this.nav.canvas.scene,{childList:true});
      this.paint();
    }
    paint() {
      const {cards,paths,scene}=this.nav.canvas,{from,to,key}=this.rows.get(this.active);
      // Panning may replace only the visible slice of the graph.
      this.marked=[cards?.get(from),cards?.get(to),paths?.get(key)].filter(Boolean);
      for (const node of this.marked) node.classList.add('uml-peek');
      scene.classList.toggle('uml-peeking',!!paths?.has(key));
    }
    clearPreview() {
      if (!this.active) return;
      this.observer.disconnect();
      for (const node of this.marked) node.classList.remove('uml-peek');
      this.nav.canvas.scene.classList.remove('uml-peeking');
      this.marked=this.active=undefined;
    }
    outside(edge) {
      const {nav}=this;
      const rows=nav.local()?nav.focusMode.rows:nav.index.relations.get(nav.anchor);
      // Build a reverse lookup only for a hub with an off-page selection.
      if (!this.byPair.has(rows)) this.byPair.set(rows,new Map(rows.map(link=>[link.pair.key,link])));
      return this.byPair.get(rows).get(edge);
    }
    clearPin() {
      this.pin?.remove();
      this.pin=this.link=undefined;
    }
    hide() {
      this.clearPin();
      this.selected=undefined;
    }
    mark(reveal) {
      const {nav}=this,{canvas,items,results,t}=nav;
      const item=items.get(canvas.edge);
      if (item && this.selected===item) return;
      this.selected?.setAttribute('aria-pressed','false');
      this.selected=item;
      item?.setAttribute('aria-pressed','true');
      const link=!item && canvas.edge!==undefined?this.outside(canvas.edge):undefined;
      if (this.link!==link) {
        this.clearPin();
        if (link) {
          this.link=link;
          this.pin=nav.connection(link,true);
          const label=el('small','',t('已选','Selected'));
          label.title=t('当前连线尚未列出或不符合筛选条件','Selected wire outside the loaded rows or current filter');
          this.pin.classList.add('uml-index-pin');
          this.pin.prepend(label);
          results.before(this.pin);
        }
      }
      if (!item || !reveal) return;
      // Scroll only the list, never the editor or a restored reading position.
      const row=item.parentElement.getBoundingClientRect(),port=results.getBoundingClientRect();
      if (row.top<port.top) results.scrollTop+=row.top-port.top;
      else if (row.bottom>port.bottom) results.scrollTop+=row.bottom-port.bottom;
    }
  }

  class diagram_index {
    constructor(canvas,t,openActivity) {
      this.canvas=canvas;this.t=t;
      this.title=new relation_title(this);
      this.nodes=button(canvas.flow?t('活动节点','Activity nodes'):t('参与者','Participants'),()=>this.toggle('nodes'));
      this.links=button(t('相邻关系','Connections'),()=>this.toggle('links'));
      canvas.caption.after(this.nodes,this.links);
      if (!canvas.flow) {
        this.messages=new message_reader(this,openActivity);
        this.focusMode=new communication_focus(this);
      }
      this.query=el('input');this.query.type='search';
      this.filter=el('select');
      this.filter.setAttribute('aria-label',t('筛选图中项目','Filter diagram items'));
      this.filter.onchange=()=>this.list();
      this.query.oninput=event=>{
        if (event.isComposing) return;
        if (this.local()) this.focusMode.search(this.query.value.trim());
        else this.list();
      };
      this.query.addEventListener('compositionend',this.query.oninput);
      this.status=el('small');this.status.setAttribute('role','status');
      const close=button('×',()=>this.close(),'uml-index-close');
      close.title=t('关闭列表','Close list');close.setAttribute('aria-label',close.title);
      this.results=el('div','uml-index-results');
      this.panel=el('section','uml-index',el('div','uml-index-bar',this.query,this.filter,this.status,close),this.results);
      this.panel.setAttribute('aria-label',t('图中定位','Diagram navigation'));
      this.panel.addEventListener('keydown',event=>{
        if (event.isComposing) return;
        if (event.key==='Enter' && event.target===this.query && this.local()) {
          event.preventDefault();this.results.querySelector('.uml-index-link')?.click();
        }
        if (event.key==='Escape') {
          event.stopPropagation();
          if (this.mode==='nodes' && this.nodePages.back) {
            event.preventDefault();this.nodePages.reveal();
          } else if (this.mode==='nodes' && (this.query.value || this.filter.value)) {
            event.preventDefault();this.query.value=this.filter.value='';this.nodePages.search();
          } else if (this.local() && this.query.value) {
            event.preventDefault();this.query.value='';this.focusMode.search('');
          } else this.close();
        }
      });
      canvas.viewport.before(this.panel);
      this.nodePages=new node_pages(this);
      this.trail=new connection_trail(this);
      this.feedback=new connection_feedback(this);
      if (!canvas.flow) this.directory=new message_directory(this);
      this.sync();
    }

    local() {
      return this.mode==='links' && this.focusMode?.scope;
    }
    toggle(mode) {
      if (this.mode===mode) return this.close();
      this.nodePages.pause();
      this.trail.pause();
      if (this.local()) this.focusMode.search('');
      this.mode=mode;
      this.items=undefined;
      this.sync();
      if (mode==='messages') this.directory.query.focus({preventScroll:true});
    }
    close() {
      const trigger=this.mode==='links'?this.links:this.mode==='messages'?this.directory.trigger:this.nodes;
      this.nodePages.pause();
      this.trail.pause();
      if (this.local()) this.focusMode.search('');
      this.mode=undefined;
      this.results.replaceChildren();
      this.items=undefined;
      this.sync();
      trigger.focus({preventScroll:true});
    }
    inspect() {
      if (this.sync() || this.messages?.inspect()) return true;
      const {canvas,title}=this;
      if (!title.pair) return;
      canvas.info.append(el('div','pan-selection',title.root));
      for (const link of title.pair.links) canvas.info.append(canvas.messageRow(link));
      return true;
    }
    sync() {
      this.feedback.clearPreview();
      if (this.focusMode?.sync()) return true;
      const {canvas}=this,layout=this.focusMode?.full?.layout || canvas.layout;
      this.title.bind(canvas.layout?.pairs.get(canvas.edge));
      this.directory?.sync(layout);
      if (layout!==this.layout) {
        this.layout=layout;
        this.nodePages.clear();
        this.trail.clear();
        this.index=this.anchor=this.items=undefined;
        this.results.replaceChildren();
      }
      const pair=layout?.pairs.get(canvas.edge);
      if (!canvas.flow) canvas.root.classList.toggle('uml-selected-edge',!!pair);
      const anchor=this.focusMode?.anchor ?? (pair && (pair.from===this.anchor || pair.to===this.anchor)?this.anchor:canvas.selected ?? pair?.from);
      const moved=anchor!==this.anchor;
      this.anchor=anchor;
      const scope=this.focusMode?.scope;
      const changed=scope!==this.scope;
      this.scope=scope;
      const query=this.focusMode?.path.current?.query || '';
      if (query && this.mode!=='links') {
        this.nodePages.pause();
        this.mode='links';this.items=undefined;
      }
      this.nodes.disabled=!layout?.positions.size;
      this.links.disabled=anchor===undefined;
      this.panel.hidden=!this.mode || this.mode==='messages' || this.nodes.disabled || this.mode==='links' && this.links.disabled;
      if (this.panel.hidden || this.mode!=='links' || scope) this.trail.pause();
      if (this.panel.hidden || this.mode!=='links') this.feedback.hide();
      this.nodes.setAttribute('aria-expanded',String(this.mode==='nodes'));
      this.links.setAttribute('aria-expanded',String(this.mode==='links'));
      if (this.panel.hidden) return;
      if (!this.index || !this.items || (moved && this.mode==='links')) this.reset();
      else if (this.mode==='links' && (changed || this.listQuery!==query)) {
        if (this.query.value.trim()!==query) this.query.value=query;
        this.list();
      }
      else this.mark();
    }

    outline() {
      const {canvas,layout}=this;
      const data=this.focusMode?.full?.data || canvas.data;
      return this.index??=ZephyrSourceUml.outline(data,layout,node=>canvas.kind(node));
    }
    reset() {
      const {t}=this;
      this.outline();
      const neighbors=this.mode==='links';
      const option=(key,label)=>{const o=el('option','',label);o.value=key;return o;};
      const filters=neighbors?
        [option('',t('全部方向','All directions')),option('in',t('传入','Incoming')),option('out',t('发出','Outgoing'))]:
        [option('',t('全部类型','All types')),...[...this.index.types].map(([type,n])=>option(type,type+' · '+n))];
      this.filter.replaceChildren(...filters);
      if (!neighbors) {
        this.prompt(false);
        return this.nodePages.reset();
      }
      this.query.value=this.local()?this.focusMode.path.current.query || '':'';
      this.list();
    }
    prompt(local) {
      this.query.placeholder=local?this.t('筛选参与者、消息或行号','Filter peer, message or line'):
        this.t('搜索名称、路径或行号','Find name, path or line');
      this.query.setAttribute('aria-label',this.query.placeholder);
      this.filter.hidden=!!local;
    }
    list() {
      if (this.mode==='nodes') return this.nodePages.search();
      this.feedback.clearPreview();
      const local=this.local();
      const step=local?this.focusMode.path.current:this.trail.take(this.anchor);
      if (!local && step) {
        this.query.value=step.query;
        this.filter.value=step.filter;
      }
      this.listQuery=local && step?.query || '';
      this.prompt(local);
      const filter=local?'':this.filter.value,q=this.query.value.trim().toLowerCase();
      const directions=!this.canvas.flow && this.anchor!==undefined &&
        ZephyrSourceUml.directions(this.index,this.anchor);
      const links=directions?directions[local || filter || 'all']:this.index.relations.get(this.anchor) || [];
      let rows=links;
      if (local) rows=this.focusMode.rows;
      else if (q || filter && !directions) rows=rows.filter(item=>{
        if (filter && item.direction!==filter && item.direction!=='both') return false;
        return [item.peer.name,item.peer.row.path,location(item.peer.row)].join(' ').toLowerCase().includes(q);
      });
      this.status.textContent=local && q?rows.length+' / '+links.length:String(rows.length);
      this.results.replaceChildren();
      this.results.scrollTop=0;
      this.items=new Map();
      if (!local && this.anchor!==undefined) {
        const target=this.canvas.data.nodes.get(this.anchor);
        const incoming=directions?directions.counts.in:links.filter(link=>link.direction!=='out').length;
        const outgoing=directions?directions.counts.out:links.filter(link=>link.direction!=='in').length;
        const counts=this.t('传入 '+incoming+' · 发出 '+outgoing,'Incoming '+incoming+' · Outgoing '+outgoing);
        this.trail.render(target,counts);
      }
      if (!rows.length) this.results.append(el('small','uml-index-empty',q || filter?
        this.t('没有匹配项','No matches'):this.t('没有相邻关系','No connections')));
      const append=start=>{
        const end=Math.min(rows.length,Math.max(start+pageSize,step?.loaded || 0));
        for (let i=start;i<end;i++) this.results.append(this.connection(rows[i]));
        if (end<rows.length) {
          const more=button(this.t('显示更多','Show more')+' · '+(rows.length-end),()=>{more.remove();append(end);},'uml-index-more');
          this.results.append(more);
        }
        this.feedback.mark(!start && !step);
      };
      append(0);
      if (step?.scroll) this.results.scrollTop=step.scroll;
    }
    mark() {
      if (this.mode==='nodes') return this.nodePages.mark();
      this.feedback.mark(true);
    }
    focus(node) {
      const {canvas}=this;
      if (canvas.flow) return canvas.select(node.key,true);
      if (this.focusMode.full) {
        this.focusMode.open(node.key);canvas.bookmark();return;
      }
      const {positions}=canvas.layout,box=positions.get(node.key);
      // Keep nearby callers and callees visible when they fit at reading size.
      let x=box.x,y=box.y,right=x+box.w,bottom=y+box.h;
      for (const {peer} of this.index.relations.get(node.key)) {
        const b=positions.get(peer.key);
        x=Math.min(x,b.x);y=Math.min(y,b.y);
        right=Math.max(right,b.x+b.w);bottom=Math.max(bottom,b.y+b.h);
      }
      canvas.camera.centerPair(box,{x,y,w:right-x,h:bottom-y});
      canvas.select(node.key);
    }
    row({node,type,file,at}) {
      const label=button(el('span','uml-item-type',type),()=>this.focus(node),'uml-index-node');
      label.append(el('strong','',node.name),el('small','',file.split(/[\\/]/).at(-1)+' · '+at));
      label.title=[node.name,file,at].join(' · ');
      this.items.set(node.key,label);
      return label;
    }
    connection({pair,peer,direction,sites},pinned=false) {
      const {canvas,t}=this;
      const arrow=direction==='out'?'→':direction==='in'?'←':pair.kind==='overlap'?'—':'↔';
      const jump=button(arrow+' '+peer.name,()=>this.trail.jump(peer),'uml-index-peer');
      jump.title=[peer.name,peer.row.path,location(peer.row)].join(' · ');
      const site=sites?.reduce((a,b)=>source_order(a,b)<=0?a:b);
      const partial=sites && sites.length<pair.links.length;
      const message=partial?t('匹配 ','Matched ')+sites.length+' / '+pair.links.length:
        pair.links.length>1?t('消息','Messages')+' × '+pair.links.length:
        pair.links[0].detail || t('查看关系','Inspect link');
      const inspect=button(sites?.length===1?location(site.row)+' · '+message:message,()=>{
        if (this.focusMode?.full) {
          const focus=this.focusMode;
          if (!canvas.layout.pairs.has(pair.key)) {
            const restore={...focus.path.current,edge:pair.key,message:undefined,allMessages:false,view:undefined};
            focus.open(this.anchor,pair.key,restore,undefined,focus.rows);
          }
          focus.center(canvas.layout.positions.get(peer.key));canvas.camera.apply();
        } else canvas.camera.centerPair(canvas.layout.positions.get(this.anchor),canvas.layout.positions.get(peer.key));
        if (site) this.messages.seek(pair,site);
        canvas.selectEdge(canvas.layout.pairs.get(pair.key));
        canvas.info.scrollIntoView({block:'nearest'});
      },'uml-index-link');
      const nodes=this.focusMode?.full?.data.nodes || canvas.data.nodes;
      const endpoints=ZephyrProjectDiagram.endpoints(nodes.get(pair.from).name,nodes.get(pair.to).name,pair.kind);
      inspect.title=endpoints+' · '+(site?[site.detail,site.row.path,location(site.row)].join(' · '):message);
      inspect.setAttribute('aria-pressed',String(pinned));
      if (!pinned) this.items.set(pair.key,inspect);
      const row=el('div','uml-index-relation uml-'+direction,jump,inspect);
      this.feedback.rows.set(row,pair);
      return row;
    }
  }

  class source_uml_view {
    constructor({t,overview,history,activate,save,onKind,locate}) {
      Object.assign(this,{t,overview,history,activate,save,onKind,locate});
      this.kind='activity';this.canvases=new Map();
      const toggle=kind=>{this.set_kind(kind);onKind();};
      this.activity=button(t('函数活动图','Function activity'),()=>toggle('activity'));
      this.communication=button(t('应用通信图','Application communication'),()=>toggle('communication'));
      this.messageBack=button('',()=>this.return_message(),'uml-return-message');
      this.messageBack.hidden=true;
      this.guardJump=button('',()=>this.toggle_guard(),'uml-guard-switch');
      this.guardJump.hidden=true;
      this.activityBack=button('',()=>this.return_activity(),'uml-return-activity');
      this.activityBack.hidden=true;
      this.back=button(t('返回全景选择','Return to panorama selection'),()=>{
        if (this.origin?.restore()===false) {
          this.feedback.textContent=t('原全景位置已失效。','The original panorama location is unavailable.');
          this.forget_origin();
        }
      });
      this.back.hidden=true;
      this.export=button(t('保存为 PlantUML…','Save as PlantUML…'),()=>this.export_design());
      this.export.disabled=true;
      const tools=el('nav','function-modes source-uml-tools',this.activity,this.communication,this.back,this.export);
      tools.setAttribute('aria-label',t('UML 设计图','UML design diagrams'));
      this.feedback=el('p','project-feedback');this.feedback.setAttribute('role','status');
      this.root=el('section','source-uml',tools,this.feedback);
      this.set_kind(this.kind);
    }
    set_kind(kind) {
      if (kind!=='activity' && kind!=='communication') return;
      this.kind=kind;
      this.activity.setAttribute('aria-pressed',String(kind==='activity'));
      this.communication.setAttribute('aria-pressed',String(kind==='communication'));
      for (const [key,canvas] of this.canvases) canvas.root.hidden=key!==kind;
    }
    open_from_panorama(target,restore) {
      this.clear_message();
      this.clear_activity();
      this.origin={model:this.overview.model,restore};this.back.hidden=false;
      this.feedback.textContent='';this.feedback.classList.remove('uml-error');
      this.pendingFocus=target;
      if (target.kind==='activity') this.overview.choose(target.id);
      this.activate(target.kind);
    }
    forget_origin() {
      this.origin=this.pendingFocus=undefined;this.back.hidden=true;
      this.clear_message();
      this.clear_activity();
    }
    clear_activity() {
      if (this.activityOrigin?.issue===this.feedback.textContent) this.feedback.textContent='';
      this.activityOrigin=undefined;this.activityBack.hidden=true;
    }
    call_actions(canvas,row) {
      const {owner,graph}=canvas,step=canvas.data.nodes.get(row.step);
      const sites=ZephyrSourceUml.activity_calls(owner,step);
      return sites.map(site=>{
        const label=[this.t('定位通信消息','Show in communication'),sites.length>1?site.name+'()':'',location(site)].filter(Boolean).join(' · ');
        return [label,()=>{
          if (this.kind!=='activity' || canvas.index!==this.overview.model || canvas.owner!==owner || canvas.graph!==graph) return;
          if (sameSite(this.messageOrigin?.site,site)) return this.return_message();
          if (canvas.selected!==row.step) canvas.select(row.step,true);
          this.open_message(canvas,site,label);
        }];
      });
    }
    open_message(activity,site,label) {
      activity.bookmark();
      const {t}=this,id=activity.owner.id;
      const origin=this.activityOrigin={id,model:activity.index,graph:activity.graph,site,label,
        frame:{...captureFrame(activity),anchor:activity.selected},expanded:activity.root.classList.contains('diagram-pane-expanded')};
      this.activityBack.textContent='↶ '+t('返回活动节点','Return to activity')+' · '+location(site);
      this.activityBack.title=[activity.owner.name,site.path,location(site)].join(' · ');
      this.activityBack.hidden=false;
      this.activate('communication');
      const canvas=this.canvas(),nav=canvas.navigator;
      const found=canvas.data && ZephyrSourceUml.call_message(canvas.projectionSource,nav.outline(),id,site);
      if (found) {
        nav.focusMode.showCall(id,found);
      } else {
        origin.issue=location(site)+' · '+t('此调用不在应用通信图中。','This call is outside the application diagram.');
        this.feedback.textContent=origin.issue;
      }
      this.activityBack.scrollIntoView({block:'nearest'});this.activityBack.focus({preventScroll:true});
    }
    return_activity() {
      const origin=this.activityOrigin;
      if (!origin || origin.model!==this.overview.model || origin.graph!==this.overview.charts.get(origin.id)) return;
      this.activityBack.closest('.diagram-pane-expanded')?.querySelector('.diagram-pane-toggle').click();
      this.activate('activity');
      const canvas=this.canvas();
      if (origin.expanded) canvas.root.querySelector('.diagram-pane-toggle').click();
      restoreFrame(canvas,origin.frame);
      const trigger=[...canvas.info.querySelectorAll('button')].find(item=>item.textContent===origin.label);
      trigger?.scrollIntoView({block:'nearest'});trigger?.focus({preventScroll:true});
    }
    clear_message() {
      if (this.pendingFocus===this.messageOrigin) this.pendingFocus=undefined;
      if (this.messageOrigin?.issue===this.feedback.textContent) this.feedback.textContent='';
      this.messageOrigin=undefined;this.messageBack.hidden=this.guardJump.hidden=true;
      this.guardTrace?.clear();
    }
    open_activity(fn,site,guard,trigger) {
      const {overview,t}=this,canvas=this.canvases.get('communication');
      if (this.kind!=='communication' || canvas.index!==overview.model || !overview.by_id.has(fn.id)) return;
      if (!guard && sameSite(this.activityOrigin?.site,site)) return this.return_activity();
      canvas.bookmark();
      this.pendingFocus=this.messageOrigin={kind:'activity',id:fn.id,site,guard,trigger,model:overview.model,
        expanded:canvas.root.classList.contains('diagram-pane-expanded')};
      this.messageBack.textContent='↶ '+t('返回通信消息','Return to message')+' · '+location(site);
      this.messageBack.title=[fn.name,site.path,location(site)].join(' · ');
      this.messageBack.hidden=false;
      if (overview.selected!==fn.id) overview.choose(fn.id);
      this.activate('activity');
      this.messageBack.scrollIntoView({block:'nearest'});
    }
    return_message() {
      const origin=this.messageOrigin;
      if (!origin || origin.model!==this.overview.model) return;
      // Both drawings stay mounted. Reuse the exact filtered list, selection
      // and camera instead of searching again by the displayed function name.
      const canvas=this.canvases.get('communication');
      this.messageBack.closest('.diagram-pane-expanded')?.querySelector('.diagram-pane-toggle').click();
      this.activate('communication');
      if (origin.expanded) canvas.root.querySelector('.diagram-pane-toggle').click();
      const button=canvas.info.contains(origin.trigger)?origin.trigger:canvas.navigator.messages.activity;
      button.scrollIntoView({block:'nearest'});button.focus({preventScroll:true});
    }
    guard_target(canvas) {
      const origin=this.messageOrigin;
      if (!origin?.match || origin.graph!==canvas.graph || origin.model!==this.overview.model) return;
      const {decision,step}=origin.match;
      return canvas.selected===decision.id?step:decision;
    }
    show_guard(canvas) {
      const target=this.guard_target(canvas);
      this.guardJump.hidden=!target;
      if (!target) return this.guardTrace.clear();
      const {match,guard,site}=this.messageOrigin;
      const atSite=target===match.step;
      // Highlight only a known branch edge. A compound switch arm may
      // be entered by fallthrough, so do not invent a unique route to it.
      if (atSite) {
        if (match.layout!==canvas.layout) {
          const label=match.arm==='body'?'yes':match.arm;
          match.layout=canvas.layout;
          match.routes=[];
          for (const pair of canvas.layout.pairs.values()) {
            if (pair.from!==match.decision.id) continue;
            const edge=pair.links[0];
            const arm=edge.role==='case'?'case '+edge.label:edge.label;
            if (arm===label && edge.role!=='unmatched') match.routes.push(pair);
          }
        }
        this.guardTrace.trace(match.routes);
      } else this.guardTrace.clear();
      const branch=ZephyrProjectDiagram.branch_label(guard.branch,this.t);
      const label=atSite?this.t('定位消息语句','Go to message statement'):this.t('定位判断','Go to decision');
      this.guardJump.textContent=branch+' · '+label+' · '+location(atSite?site:target);
      this.guardJump.title=guard.label+' · '+branch+' → '+match.step.name;
    }
    toggle_guard() {
      if (this.kind!=='activity') return;
      const canvas=this.canvas(),target=this.guard_target(canvas);
      const box=target && canvas.layout?.positions.get(target.id);
      if (!box) return;
      canvas.camera.center(box,true);
      canvas.select(target.id);
    }
    focus_target(canvas) {
      const target=this.pendingFocus;
      if (!target || !canvas.data || this.kind!==target.kind) return;
      this.pendingFocus=undefined;
      if (target.kind==='activity' && canvas.owner?.id!==target.id) return;
      let key=target.key ?? canvas.data.entry;
      if (target.site) {
        let step;
        if (target.guard) {
          target.graph=canvas.graph;
          target.match=ZephyrSourceUml.activity_guard(canvas.graph,target.site,target.guard);
          step=target.match?.decision;
        } else step=ZephyrSourceUml.activity_step(canvas.graph,target.site);
        if (!step && target===this.messageOrigin) {
          canvas.selected=canvas.edge=undefined;
          canvas.mark();canvas.inspect();
          target.issue=target.guard?location(target.guard)+' · '+this.t('没有对应的活动判断。','No matching activity decision.'):
            location(target.site)+' · '+this.t('没有对应的活动节点。','No matching activity node.');
          this.feedback.textContent=target.issue;
          return;
        }
        key=step?.id ?? key;
      }
      if (canvas.navigator.focusMode?.full?.data.nodes.has(key)) canvas.navigator.focus(canvas.projectionSource.nodes.get(key));
      else if (canvas.data.nodes.has(key)) canvas.select(key,true);
    }
    canvas() {
      const kind=this.kind;
      if (this.canvases.has(kind)) return this.canvases.get(kind);
      const history={visit:(key,restore)=>this.bookmark(kind,key,restore)};
      const canvas=ZephyrProjectPanorama.mount({t:this.t,flow:kind==='activity',projection:true,history,
        activate:()=>this.activate(kind),reveal:(row,preserveFocus)=>this.reveal(row,preserveFocus),locateInProject:item=>this.locate(kind,item),
        edgeCaption:kind==='communication'?(pair,action,count)=>{
          if (pair.sites && pair.sites.length<pair.links.length) {
            const tally=pair.sites.length+'/'+pair.links.length;
            return tally.length>5?tally:this.t('匹配 ','Hits ')+tally;
          }
          if (count) return count;
          if (pair.kind==='call') return false;
          return pair.kind==='io'?pair.links[0].row.name:action;
        }:undefined,
        details:kind==='communication'?(fn,mode)=>{
          if (mode==='flow') {this.overview.choose(fn.id);this.activate('activity');}
          else {this.overview.activate?.();this.overview.open_function(fn.id,mode);}
        }:undefined});
      if (canvas.locateSymbol) canvas.locateSymbol.hidden=true;
      const navigator=new diagram_index(canvas,this.t,(...args)=>this.open_activity(...args));
      if (canvas.flow) {
        this.guardTrace=new message_trace(canvas);
        canvas.caption.after(this.messageBack,this.guardJump);
        canvas.stepActions=row=>this.call_actions(canvas,row);
      } else canvas.caption.after(this.activityBack);
      canvas.selectionInspector=()=>{
        if (canvas.flow) this.show_guard(canvas);
        return navigator.inspect();
      };
      canvas.navigator=navigator;
      if (!canvas.flow) canvas.camera.controls.append(ZephyrProjectDiagram.paneToggle(canvas.root,canvas.camera,this.t));
      if (kind==='activity') canvas.checks=globalThis.ZephyrFlowChecks?.attach(canvas,(id,step)=>this.overview.check_location(id,step));
      canvas.viewport.setAttribute('aria-label',kind==='activity'?this.t('函数 UML 活动图','Function UML activity diagram'):
        this.t('应用 UML 通信图','Application UML communication diagram'));
      canvas.root.classList.add('uml-'+kind);
      this.root.append(canvas.root);this.canvases.set(kind,canvas);return canvas;
    }
    bookmark(kind,key,restore) {
      const {overview}=this,application=overview.model?.applicationUri;
      const fn=kind==='activity' && overview.by_id.get(overview.selected);
      const owner=fn && overview.key(fn);
      const {focusMode:focus,messages,canvas}=this.canvases.get(kind).navigator;
      const anchor=focus?.anchor,home=focus?.home,step=focus?.path.current,revision=overview.model?.revision;
      const index=messages?.index,edge=canvas.edge;
      const bookmark=anchor===undefined && index===undefined?key:JSON.stringify([key,anchor,step?.scope,index,step?.query,step?.allMessages,step?.page,step?.paged]);
      this.history.visit(bookmark,()=>{
        if (!overview.model || overview.model.applicationUri!==application) return false;
        if ((home || index!==undefined) && overview.model.revision!==revision) return false;
        if (owner) {
          const target=overview.by_key.get(owner);if (!target) return false;
          overview.choose(target.id);
        }
        this.activate(kind);
        if (!home) {
          focus?.leave();
          messages?.restore(edge,index);
          return restore();
        }
        focus.open(anchor,step.edge,step,home);
      });
    }
    reveal(row,preserveFocus=false) {
      const model=this.overview.model;
      if (!model) return;
      if (Number.isInteger(row.step)) this.overview.send('flowLocation',{revision:model.revision,id:row.id,step:row.step,...(preserveFocus && {preserveFocus:true})});
      else this.overview.reveal(row,preserveFocus);
    }
    sync() {
      if (this.origin && this.origin.model!==this.overview.model) this.forget_origin();
      const source=this.activityOrigin;
      if (source && (this.kind!=='communication' || source.model!==this.overview.model ||
        source.id!==this.overview.selected || source.graph!==this.overview.charts.get(source.id))) this.clear_activity();
      if (this.messageOrigin && (this.kind!=='activity' || this.messageOrigin.model!==this.overview.model ||
        this.messageOrigin.id!==this.overview.selected)) this.clear_message();
      if (this.root.hidden) return;
      const {overview,kind,t}=this,model=overview.model,canvas=this.canvas();
      const fn=kind==='activity'?overview.by_id.get(overview.selected):undefined;
      if (fn) overview.request_control();
      const graph=fn && overview.charts.get(fn.id);
      if (canvas.index===model && canvas.owner===fn && canvas.graph===graph && canvas.initialized) {
        this.focus_target(canvas);
        if (canvas.needsCenter && canvas.selected!==undefined) canvas.center(canvas.selected);
        this.export.disabled=this.saving || !canvas.data?.nodes.size;return;
      }
      Object.assign(canvas,{index:model,owner:fn,graph,initialized:true});
      canvas.navigator.focusMode?.clear();
      const diagram=model && (kind==='activity'?(fn && graph && ZephyrSourceUml.activity(fn,graph,t)):ZephyrSourceUml.communication(model,t));
      if (diagram?.nodes.size) {
        const context=JSON.stringify([kind,model.applicationUri,fn?.uri,fn?.name,fn?.line]);
        canvas.show_projection(diagram,diagram.entry ?? diagram.nodes.keys().next().value,context,diagram.title);
        this.focus_target(canvas);
      } else {
        let reason=t('正在读取工程索引…','Reading project index…');
        if (model) {
          if (kind==='communication') reason=t('当前应用没有可显示的通信关系。','No communication relationships in this application.');
          else if (!fn) reason=t('未识别到函数。','No indexed functions.');
          else if (!graph) reason=t('正在读取函数流程…','Reading control flow…');
          else if (graph.issue==='compiler') reason=t('编译器在此函数中报告错误。','The compiler reported an error in this function.');
          else if (graph.diagnostic) {
            const {line,label,directive}=graph.diagnostic;
            reason=t('编译条件下的跳转标签尚无法解析','Cannot resolve the conditionally compiled label')+
              ' · L'+line+' · '+label+' · '+directive;
          } else if (graph.issue==='conditional') reason=t('此函数含尚未确定的编译分支。','This function contains unresolved preprocessor branches.');
          else reason=t('此函数尚无法生成可靠的活动图。','A reliable activity diagram is unavailable for this function.');
        }
        canvas.clear(reason);
        canvas.navigator.sync();
        if (fn && graph?.diagnostic) canvas.info.append(button(t('定位到条件标签','Go to conditional label'),
          ()=>overview.send('flowLocation',{revision:model.revision,id:fn.id,step:'diagnostic'})));
        else if (fn && graph) canvas.info.append(button(t('打开函数源码','Open function source'),()=>overview.reveal(fn)));
      }
      canvas.checks?.set(fn,graph);
      this.export.disabled=this.saving || !canvas.data?.nodes.size;
    }
    export_design() {
      if (this.export.disabled) return;
      const {model,selected}=this.overview;
      this.saving=true;this.export.disabled=true;this.feedback.textContent='';
      this.save({kind:this.kind,revision:model.revision,...(this.kind==='activity'?{id:selected}:{})});
    }
    result(message) {
      this.saving=false;this.feedback.textContent=message.message || '';
      this.feedback.classList.toggle('uml-error',!message.ok);this.sync();
    }
  }
  return {mount:options=>new source_uml_view(options)};
})();
