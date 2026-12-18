'use strict';

globalThis.ZephyrStudioToolbar = (() => {
  const {el,button,select,toolIcon}=ThreadStudioUI;

  function command_group(label,...controls) {
    const group=el('div','studio-command-group',...controls);
    group.setAttribute('role','group');group.setAttribute('aria-label',label);
    return group;
  }

  function hasFrameSource(frame) {
    return frame?.line>0 && Boolean(frame.path || frame.sourceReference>0);
  }

  class RuntimeStack {
    constructor(t,send,close,inspect) {
      this.t=t;this.send=send;this.close=close;this.inspect=inspect;
      this.threadSlot=el('div','studio-stack-thread');
      this.search=el('input');this.search.type='search';
      this.search.placeholder=t('函数、文件、#层级或 L行号','Function, file, #2 or L15');
      this.search.setAttribute('aria-label',t('筛选已加载栈帧','Filter loaded frames'));
      this.search.title=this.search.placeholder+' · main.c #2 L15 · '+
        t('↑ ↓ 选择匹配帧，Enter 打开源码，Shift+Enter 检查栈帧',
          '↑ ↓ Select a match, Enter opens source, Shift+Enter inspects the frame');
      this.search.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown Enter Shift+Enter');
      this.context=button('',()=>this.toggleContext(),'studio-stack-context');
      this.matches=el('span','',this.context);this.matches.setAttribute('role','status');
      this.navigation=el('div','studio-stack-nav');
      for (const [key,label] of [['ArrowUp',t('上一个匹配帧','Previous matching frame')],
        ['ArrowDown',t('下一个匹配帧','Next matching frame')]]) {
        const move=button(key==='ArrowUp'?'↑':'↓',()=>this.move(key));
        move.title=label;move.setAttribute('aria-label',label);
        this.navigation.append(move);
      }
      this.clear=button(t('清除','Clear'),()=>this.clearFilter());
      this.clear.title=t('清除筛选','Clear filter')+' · Esc';
      this.restore=button(t('↶ 恢复筛选','↶ Restore filter'),()=>this.restoreFilter(),'studio-stack-restore');
      this.restore.hidden=true;
      this.recent=new Map();
      this.broaden=button('↶',()=>{
        if (this.panel.hidden || this.broaden.hidden) return;
        this.search.value=this.search.value.trimEnd().replace(/\S+$/,'');
        this.filter(true);
        this.search.focus({preventScroll:true});
        this.search.setSelectionRange(this.search.value.length,this.search.value.length);
      },'studio-stack-broaden');
      this.search.addEventListener('input',()=>this.filter(true));
      this.search.addEventListener('keydown',event=>{
        if (event.key==='Escape' && !event.isComposing && this.search.value) {
          event.stopPropagation();event.preventDefault();this.clearFilter();
        }
      });
      this.seek=el('input');this.seek.type='range';this.seek.min=0;
      this.seek.setAttribute('aria-label',t('按层级定位栈帧','Seek stack frame by depth'));
      this.seek.setAttribute('aria-keyshortcuts','Enter Shift+Enter');
      this.preview=el('span');
      this.scrubber=el('div','studio-stack-seek',this.seek,this.preview);
      this.scrubber.hidden=true;
      this.seek.addEventListener('input',()=>this.seekFrame());
      // A click at the original thumb position need not emit an input event.
      this.seek.addEventListener('click',()=>this.seekFrame());
      this.tools=el('div','studio-stack-tools',this.threadSlot,
        el('div','studio-inspector-input',this.search,this.matches,this.navigation,this.broaden,this.clear,this.restore),
        this.scrubber);
      this.list=el('ol','studio-stack-frames');
      this.more=button('',()=>{
        if (!this.panel.hidden && !this.more.hidden) send('moreFrames',this.filtered.depth,this.threadId);
      });
      this.notice=el('small');this.notice.setAttribute('role','status');
      this.panel=el('section','studio-stack studio-stack-content',this.tools,this.list,this.notice,this.more);
      this.panel.addEventListener('keydown',event=>{
        if (this.panel.hidden || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const items=this.filtered?.items;
        if (event.key==='Enter' && ((event.target===this.search && items?.length) ||
            (event.target===this.seek && !this.scrubber.hidden))) {
          event.preventDefault();
          const match=event.target===this.seek ? this.seekRow : this.selected || items[0];
          if (event.shiftKey) match.inspect.click();
          else match.source.click();
          return;
        }
        if (event.shiftKey) return;
        const row=this.rows[event.target.closest('li')?.value];
        if (!row && (!items?.length || event.target!==this.search && !this.navigation.contains(event.target))) return;
        if (event.key!=='ArrowUp' && event.key!=='ArrowDown' &&
            !(row && (event.key==='Home' || event.key==='End'))) return;
        event.preventDefault();
        this.move(event.key,row,event.target===row?.inspect);
      });
      this.rows=[];
    }
    seekFrame() {
      if (this.panel.hidden || this.scrubber.hidden) return;
      const row=(this.filtered.items || this.rows)[this.seek.valueAsNumber];
      if (row===this.selected && row) revealRow(this.panel,this.tools,row.node);
      else if (row) this.select(row,true);
    }
    syncSeek() {
      // The same loaded arrays and match ranks drive the arrows and slider.
      // Dragging never issues a source, inspection or paging request.
      const {items}=this.filtered,results=items || this.rows;
      const short=results.length<=32;
      if (this.scrubber.hidden!==short) this.scrubber.hidden=short;
      if (short) {
        this.seekRow=undefined;
        return;
      }
      const row=this.selected || (!items && this.current) || results[0];
      const last=String(results.length-1);
      if (this.seek.max!==last) this.seek.max=last;
      const index=items ? row.rank : row.node.value;
      if (index!==this.seek.valueAsNumber) this.seek.valueAsNumber=index;
      if (this.seekRow===row) return;
      this.seekRow=row;
      const text=row.depth+' · '+row.source.firstElementChild.textContent+' · '+row.source.lastElementChild.textContent;
      this.preview.textContent=this.preview.title=text;
      this.seek.setAttribute('aria-valuetext',text);
      this.seek.title=text+'\n'+this.t('Enter 打开源码，Shift+Enter 检查栈帧','Enter opens source, Shift+Enter inspects the frame');
    }
    select(row,reveal=false) {
      // Viewing a neighbour's source must not replace the search anchor.
      if (row && this.filtered?.items && row.rank===undefined) return;
      this.selected?.node.classList.remove('studio-stack-match');
      this.selected=row;
      if (this.filtered) this.syncSeek();
      if (!row) {
        this.matches.removeAttribute('aria-label');
        return;
      }
      this.matches.setAttribute('aria-label',this.t('已选栈帧 ','Selected frame ')+row.depth+' · '+row.source.title);
      row.node.classList.add('studio-stack-match');
      if (reveal) revealRow(this.panel,this.tools,row.node);
    }
    move(key,from,inspect=false) {
      const items=this.filtered?.items || (from && this.rows);
      if (!items?.length) return;
      const delta=key==='ArrowUp'?-1:1;
      const index=items===this.rows ? from.node.value : from?.rank ?? this.selected?.rank ?? (delta<0 ? 0 : -1);
      const row=key==='Home'?items[0]:key==='End'?items.at(-1):items[(index+delta+items.length)%items.length];
      if (from) {
        const control=inspect?row.inspect:row.source;
        (control.disabled ? this.search : control).focus({preventScroll:true});
      }
      this.select(row,true);
    }
    clearFilter() {
      this.search.value='';this.filter(true);this.search.focus();
    }
    restoreFilter() {
      const saved=this.cleared;
      if (!saved || this.panel.hidden || this.restore.hidden) return;
      this.search.value=saved.value;
      this.expanded=saved.expanded;
      this.filter(false);
      this.select(this.rows[saved.selected]);
      this.panel.scrollTop=saved.scroll;
      this.search.focus({preventScroll:true});
      this.search.setSelectionRange(saved.value.length,saved.value.length);
    }
    toggleContext() {
      if (this.panel.hidden || !this.rows.length) return;
      const {items,excluded}=this.filtered;
      if (!items) return this.select(this.current || this.rows[0],true);
      if (!items.length) return;
      // Keep both the search and its order. Only the neighbours change
      // visibility. Paging can append new matches while context is open.
      if (excluded.length) {
        this.expanded=!this.expanded;
        for (const row of excluded) row.node.hidden=!this.expanded;
        this.updateCount();
      }
      this.select(this.selected || items[0],true);
    }
    updateCount() {
      const {t,context,rows,current}=this;
      this.syncSeek();
      const {items,excluded}=this.filtered;
      const total=rows.length+(this.hasMore ? '+' : '');
      const count=items?.length ?? rows.length;
      let text=count+' / '+total;
      let title=count ? t('定位匹配帧','Reveal matching frame') : t('没有匹配帧','No matching frames');
      if (count && excluded.length) {
        text=(this.expanded ? t('仅匹配','Matches') : t('上下文','Context'))+' '+text;
        title=this.expanded ? t('返回筛选结果','Return to matches') :
          t('在已加载的调用栈中查看匹配帧','Show matching frame in the loaded stack');
        context.setAttribute('aria-expanded',String(Boolean(this.expanded)));
      } else {
        context.removeAttribute('aria-expanded');
        if (count && !items) {
          text=(current?.depth || '#0')+' / '+total;
          title=current ? t('定位检查帧','Reveal inspected frame') : t('定位栈顶','Reveal top frame');
        }
      }
      if (context.textContent!==text) context.textContent=text;
      context.toggleAttribute('data-has-more',Boolean(this.hasMore));
      context.disabled=!count;
      context.title=title;
      context.setAttribute('aria-label',title+' · '+text);
      return count;
    }
    matchingFrames(query,terms,prior) {
      // Clearing a search only reveals previously hidden rows. The unfiltered
      // stack navigates by depth, so its last match ranks can stay intact.
      if (!terms.length) {
        for (const row of prior?.excluded || []) if (row.node.hidden) row.node.hidden=false;
        return {query,excluded:[],checks:[],length:prior ? this.rows.length : 0,previous:prior?.items && prior};
      }
      const hit=this.recent.get(query);
      if (hit) {
        this.recent.delete(query);
        this.recent.set(query,hit);
        if (prior?.previous===hit) {
          if (!this.expanded) for (const row of hit.excluded) row.node.hidden=true;
          return hit;
        }
        // Ranks belong to the current filter, not to a stack frame.
        hit.items.forEach((row,i)=>{
          row.rank=i;
          if (row.node.hidden) row.node.hidden=false;
        });
        for (const row of hit.excluded) {
          row.rank=undefined;
          if (row.node.hidden===Boolean(this.expanded)) row.node.hidden=!this.expanded;
        }
        return hit;
      }
      const checks=terms.map(term=>{
        if (/^#\d+$/.test(term)) return row=>row.depth===term;
        if (/^l\d+$/.test(term)) return row=>row.line===term;
        return row=>row.text.includes(term);
      });
      const depths=terms.filter(term=>/^#(?:0|[1-9]\d*)$/.test(term));
      const target=depths.length===1 ? Number(depths[0].slice(1)) : undefined;
      const result={query,checks,items:[],excluded:[],length:0,
        depth:Number.isSafeInteger(target)?target:undefined};
      this.recent.set(query,result);
      if (this.recent.size>6) this.recent.delete(this.recent.keys().next().value);
      return result;
    }
    filter(resetScroll) {
      // The stack only grows within this stop. A status update or another
      // page should not search every existing row again.
      const terms=this.search.value.toLowerCase().replaceAll('\\','/').split(/\s+/).filter(Boolean);
      const query=terms.join(' ');
      let anchor;
      if (this.filtered?.query!==query) {
        const prior=this.filtered;
        if (resetScroll && prior?.items) {
          prior.anchor=this.selected;
          anchor=this.selected;
          if (!query) {
            this.cleared={value:prior.value,selected:this.selected?.node.value,
              expanded:this.expanded,scroll:this.panel.scrollTop};
            this.restore.title=this.t('恢复筛选','Restore filter')+' · '+prior.value;
            this.restore.setAttribute('aria-label',this.restore.title);
          }
        }
        if (resetScroll) this.expanded=false;
        this.select();
        this.filtered=this.matchingFrames(query,terms,prior);
        if (resetScroll && prior?.items && prior.query.startsWith(query+' ')) anchor??=this.filtered.anchor;
        this.broaden.hidden=terms.length<2;
        if (!this.broaden.hidden) {
          this.broaden.title=this.t('移除最后一个筛选词','Remove last filter term')+' · '+terms.at(-1);
          this.broaden.setAttribute('aria-label',this.broaden.title);
        }
      }
      const result=this.filtered;
      result.value=this.search.value;
      while (result.length<this.rows.length) {
        const row=this.rows[result.length++];
        const matched=result.checks.every(matches=>matches(row));
        row.rank=matched && result.items ? result.items.push(row)-1 : undefined;
        if (!matched) result.excluded.push(row);
        const hidden=!matched && !this.expanded;
        if (row.node.hidden!==hidden) row.node.hidden=hidden;
      }
      const count=this.updateCount();
      this.navigation.hidden=!result.items || count<2;
      this.clear.hidden=!this.search.value;
      this.restore.hidden=!this.clear.hidden || !this.cleared;
      const {depth}=result;
      const outside=depth!==undefined && this.total!==undefined && depth>=this.total;
      this.more.hidden=!this.hasMore || this.loading || outside || (depth!==undefined && depth<this.rows.length);
      if (!this.more.hidden) {
        this.more.textContent=depth===undefined ? this.t('更多栈帧','More frames') :
          this.t('继续加载 · #','Load toward #')+depth;
        this.more.title=depth===undefined ? '' : this.t('每次最多加载四页，保留当前筛选','Load up to four pages at a time and keep this filter');
      }
      this.notice.textContent=this.status || (outside ? this.t('栈帧总数','Total frames')+' · '+this.total :
        count ? '' : this.rows.length ?
        this.t('已加载的栈帧中没有匹配项','No match in loaded frames') : this.t('没有可用栈帧','No frames available'));
      this.notice.hidden=!this.notice.textContent;
      if (anchor && (!result.items || anchor.rank!==undefined)) this.select(anchor,true);
      else if (resetScroll && !this.selected) this.panel.scrollTop=0;
    }
    addFrame(frame,index) {
      const {t}=this;
      const source=button('',()=>{
        if (!source.isConnected || this.panel.hidden || node.hidden) return;
        if (this.filtered.items) this.select(this.rows[index],document.activeElement===this.search);
        else if (!this.current) this.close();
        this.send('frame',frame.id,this.threadId);
      });
      const inspect=button(t('检查','Inspect'),()=>{
        if (inspect.isConnected && !this.panel.hidden && !node.hidden) this.inspect(frame.id,inspect);
      },'studio-inspect-frame');
      const depth='#'+index;
      const file=frame.path?.split(/[\\/]/).pop() || frame.sourceName;
      source.dataset.frame=String(frame.id);
      source.append(el('b','',frame.name),el('small','',file && frame.line>0 ?
        file+':'+frame.line : t('无源码位置','No source location')));
      source.title=[frame.name,frame.path || file].filter(Boolean).join('\n');
      inspect.title=t('检查栈帧','Inspect frame')+' '+depth+' '+frame.name+' · ↑ ↓ Home End';
      inspect.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown Home End');
      inspect.setAttribute('aria-label',inspect.title);
      inspect.disabled=!this.enabled || !Number.isSafeInteger(frame.id);
      source.disabled=inspect.disabled || !hasFrameSource(frame);
      const node=el('li','',el('span','studio-frame-index',depth),source,inspect);
      node.value=index;
      const text=[frame.name,frame.path,file].join('\n').replaceAll('\\','/').toLowerCase();
      this.rows.push({node,source,inspect,depth,line:'l'+frame.line,text});
      this.list.append(node);
    }
    locate(depth) {
      this.current=this.rows[depth];
      this.updateCount();
      const {node,inspect}=this.current;
      node.setAttribute('aria-current','true');
      inspect.focus({preventScroll:true});
      revealRow(this.panel,this.tools,node);
    }
    clearLocation() {
      this.current?.node.removeAttribute('aria-current');
      this.current=undefined;
    }
    update(state,trusted) {
      const {t}=this, threadId=state.thread?.id, enabled=trusted && !state.stopping;
      // Frames are append-only within one stopped thread. Discard handles
      // across stops, but keep the current rows while inspecting a caller.
      const frames=state.frames || [];
      const sameStop=state.token===this.token && state.sessionId===this.session && this.enabled===enabled;
      let restore,focusThread=false;
      if (!sameStop || frames.length<this.rows.length || threadId!==this.threadId) {
        // Restore presentation only when the host confirms the same stack pages.
        const switching=sameStop && threadId!==this.threadId && !this.panel.hidden;
        if (switching && state.restoredStack && this.previousThread?.id===threadId) restore=this.previousThread;
        this.previousThread=switching ? {id:this.threadId,query:this.search.value,scroll:this.panel.scrollTop,
          selected:this.selected?.node.value,expanded:this.expanded} : undefined;
        focusThread=switching && this.threadSlot.contains(document.activeElement);
        this.select();
        this.token=state.token;this.session=state.sessionId;this.threadId=threadId;this.enabled=enabled;
        this.search.value=restore?.query || '';
        this.cleared=undefined;
        this.restore.hidden=true;
        this.seekRow=undefined;
        this.scrubber.hidden=true;
        this.expanded=Boolean(restore?.expanded);
        this.list.replaceChildren();this.rows=[];this.filtered=undefined;this.recent.clear();
        this.threadSlot.replaceChildren();
        this.panel.scrollTop=0;
      }
      if (this.panel.hidden) return;
      const threads=state.threads || [];
      if (state.thread && !this.threadSlot.firstChild) {
        const control=threads.length>1 ? select(t('已暂停线程','Stopped thread'),threads.map(({id,name})=>[id,name]),
          threadId,id=>this.send('thread',Number(id))) : el('strong','',state.thread.name);
        control.title=state.thread.name;
        control.disabled=!enabled;
        this.threadSlot.append(control);
        if (focusThread) control.focus({preventScroll:true});
      }
      for (let i=this.rows.length;i<frames.length;i++) this.addFrame(frames[i],i);
      this.hasMore=state.hasMore;
      this.loading=state.loadingStack;
      this.total=state.stackTotal;
      this.more.disabled=!enabled;
      this.status=state.stackError || (state.loadingStack ? t('读取调用栈…','Reading stack…') : '');
      this.filter(false);
      if (restore) {
        this.select(this.rows[restore.selected]);
        this.panel.scrollTop=restore.scroll;
      }
    }
  }

  // Scroll the inspector alone, keeping the row below its sticky filters.
  function revealRow(panel,tools,cell) {
    const top=tools.getBoundingClientRect().bottom;
    const bottom=panel.getBoundingClientRect().bottom;
    // In a split, the name may sit above the value or edit field. Keep it
    // visible when the pair fits. Otherwise prioritize the active control.
    const row=cell.closest('.studio-variable-row')?.getBoundingClientRect();
    const rect=row?.height && row.height<=bottom-top ? row : cell.getBoundingClientRect();
    panel.scrollTop+=rect.top-top-Math.max(0,(bottom-top-rect.height)/2);
  }

  // Both navigators call syncSeek whenever their visible order changes, so a
  // pointer release from an old stop, query or watch batch cannot jump.
  function attachSeek(nav,preview,commit) {
    const {seek}=nav;
    const begin=()=>{nav.seeking=true;};
    seek.addEventListener('pointerdown',begin);
    seek.addEventListener('pointercancel',()=>nav.syncSeek());
    seek.addEventListener('keydown',event=>{
      if (event.key!=='Escape') return begin();
      if (!nav.seeking) return;
      event.preventDefault();event.stopPropagation();
      nav.syncSeek();
    });
    seek.addEventListener('input',()=>{
      if (!nav.seeking) return nav.syncSeek();
      preview(seek.valueAsNumber-1);
    });
    seek.addEventListener('change',()=>{
      const rank=seek.valueAsNumber-1;
      if (!nav.seeking || rank<0 || seek.closest('[hidden]')) return nav.syncSeek();
      commit(rank);
      seek.focus({preventScroll:true});
    });
  }

  // The filtered rows are already local. Walking them never asks the adapter
  // for more data or rebuilds a possibly large table.
  class ChangeNavigator {
    constructor(t) {
      this.t=t;
      this.previous=button('↑',()=>this.move('ArrowUp'));
      this.next=button('↓',()=>this.move('ArrowDown'));
      this.position=el('output');
      this.reveal=button(this.position,()=>this.select(this.current || this.visible[0],true));
      this.seek=el('input','studio-change-seek');
      this.seek.type='range';
      this.preview=el('small','studio-change-preview');
      this.root=el('div','studio-change-nav',this.previous,this.reveal,this.next,this.seek,this.preview);
      this.root.setAttribute('role','group');
      this.setMode(false);
      this.reset();
    }
    setMode(frames) {
      if (this.frames===frames) return;
      this.frames=frames;
      const {t}=this;
      this.root.setAttribute('aria-label',frames ? t('定位帧间差异','Navigate frame differences') : t('定位可见变化','Navigate visible changes'));
      this.seek.setAttribute('aria-label',frames ? t('定位差异','Seek difference') : t('定位变化','Seek change'));
      for (const [item,label,key] of [
        [this.previous,frames ? t('上一项差异','Previous difference') : t('上一项变化','Previous change'),'ArrowUp'],
        [this.next,frames ? t('下一项差异','Next difference') : t('下一项变化','Next change'),'ArrowDown']
      ]) {
        item.title=label+' · '+item.textContent+' · Home / End';
        item.setAttribute('aria-label',label);
        item.setAttribute('aria-keyshortcuts',key);
      }
    }
    attach(panel,tools) {
      this.panel=panel;
      this.tools=tools;
      const {seek}=this;
      attachSeek(this,index=>{
        const row=this.visible[index];
        this.preview.hidden=!row || row===this.current;
        this.describeSeek(row);
      },index=>this.select(this.visible[index],true));
      panel.addEventListener('keydown',event=>{
        if (event.target===seek || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing ||
            !(this.root.contains(event.target) || this.current?.cell===event.target) ||
            !['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
        event.preventDefault();event.stopPropagation();this.move(event.key);
      });
      panel.addEventListener('click',event=>{
        const pair=event.target.closest('.studio-value-pair');
        const row=this.cells.get(pair?.parentElement);
        if (row && this.visible[row.index]===row && window.getSelection().isCollapsed) this.select(row,true);
      });
    }
    reset() {
      this.cells=new WeakMap();
      this.locals=undefined;
      this.visible=[];
      this.current=undefined;
      this.syncSeek();
    }
    describeSeek(row) {
      const text=row ? (row.index+1)+' / '+this.visible.length+' · '+row.key :
        this.seek.getAttribute('aria-label')+' · '+this.visible.length;
      this.preview.textContent=this.seek.title=text;
      this.seek.setAttribute('aria-valuetext',text);
    }
    syncSeek() {
      const {seek,current,visible}=this;
      this.seeking=false;
      this.preview.hidden=true;
      seek.hidden=visible.length<12;
      if (seek.hidden) return;
      seek.min=current?1:0;
      seek.max=visible.length;
      seek.value=current ? current.index+1 : 0;
      this.describeSeek(current);
    }
    index(row,value) {
      row.cell=row.nodes.at(-1);
      row.cell.tabIndex=-1;
      row.key=value.expression===undefined ? this.t('变量 ','Variable ')+value.name : this.t('监视 ','Watch ')+value.expression;
      this.cells.set(row.cell,row);
    }
    update(locals,watches,refocus) {
      const offset=locals?.length ?? 0;
      for (const row of watches) row.index+=offset;
      // Cached locals are stable within one view. Check just the watch
      // suffix, whose values may change independently of its order.
      const {current,visible}=this;
      if (locals===this.locals && visible.length===offset+watches.length &&
          watches.every(row=>visible[row.index].expression===row.expression)) {
        for (const row of watches) visible[row.index]=row;
        if (current && visible[current.index]!==current) this.select(visible[current.index],refocus,this.seeking);
        return;
      }
      this.locals=locals;
      this.visible=!locals ? watches : watches.length ? locals.concat(watches) : locals;
      const selected=current && this.visible[current.index]!==current ?
        watches.find(row=>row.expression===current.expression) : current;
      this.select(selected,refocus);
    }
    select(row,reveal=false,keepSeek=false) {
      for (const node of this.current?.nodes || []) node.classList.remove('studio-current-change');
      this.current?.cell.removeAttribute('aria-current');
      this.current=row;
      const total=this.visible.length;
      if (!keepSeek) this.syncSeek();
      this.position.textContent=(row ? row.index+1 : total ? '–' : '0')+' / '+total;
      this.reveal.disabled=!total;
      const current=this.frames ? this.t('定位当前差异','Reveal current difference') : this.t('定位当前变化','Reveal current change');
      const first=this.frames ? this.t('定位第一项差异','Reveal first difference') : this.t('定位第一项变化','Reveal first change');
      this.reveal.title=row ? current+' · '+row.key : first;
      this.reveal.setAttribute('aria-label',this.reveal.title+' · '+this.position.textContent);
      this.previous.disabled=!total || row?.index===0;
      this.next.disabled=!total || row?.index===total-1;
      if (!row) return;
      for (const node of row.nodes) node.classList.add('studio-current-change');
      row.cell.setAttribute('aria-current','true');
      if (!reveal) return;
      row.cell.focus({preventScroll:true});
      revealRow(this.panel,this.tools,row.cell);
    }
    move(key) {
      const last=this.visible.length-1;
      const index={ArrowUp:(this.current?.index ?? last+1)-1,ArrowDown:(this.current?.index ?? -1)+1,
        Home:0,End:last}[key];
      if (this.visible[index]) this.select(this.visible[index],true);
    }
  }

  // Keep short display samples only for expressions the reader has pinned.
  // The host supplies the verified predecessor and bounds the chain length.
  class WatchHistory {
    constructor(inspector) {
      this.inspector=inspector;
      const {t}=inspector;
      this.name=el('code');
      this.peers=el('select','studio-history-peers');
      this.peers.setAttribute('aria-label',t('切换监视','Switch watch'));
      this.peers.addEventListener('change',()=>this.switchPeer());
      this.source=button('',()=>this.revealCurrent(),'studio-history-source');
      this.all=button('',()=>this.show(false));
      this.changes=button('',()=>this.show(true));
      this.changes.title=t('对照数值变化前后的停点，点任一侧定位源码',
        'Compare stops before and after each value change. Select either side to reveal source.');
      this.together=button(t('对照监视','Compare watches'),()=>this.show(false,true));
      this.together.title=t('对照同一对停点的所有固定监视','Compare all pins across the same two stops');
      this.pivot=button(t('改用此项对照','Compare from this watch'),()=>this.compareFrom(this.review),'studio-pair-pivot');
      this.pivot.title=t('保持这两个停点，按此监视的变化跳转',
        'Keep both stops and navigate changes to this watch');
      const modes=el('div','studio-value-groups',this.all,this.changes,this.pivot,this.together);
      modes.setAttribute('role','group');
      modes.setAttribute('aria-label',t('监视历史','Watch history'));
      this.back=button('',()=>this.leave());
      this.list=el('div','studio-stop-list');
      this.older=button('‹',()=>this.movePair(1));
      this.newer=button('›',()=>this.movePair(-1));
      this.older.title=t('更早一组','Older pair')+' · ←';
      this.newer.title=t('更新一组','Newer pair')+' · →';
      for (const control of [this.older,this.newer]) control.setAttribute('aria-label',control.title);
      this.jumps=el('div','studio-pair-jumps');
      this.jumps.setAttribute('role','group');
      this.jumps.setAttribute('aria-label',t('各步的变化项数，从早到晚','Changed watches per step, oldest to newest'));
      this.previousChange=button('«',()=>this.jumpToChange(this.previousTarget),'studio-pair-change');
      this.nextChange=button('»',()=>this.jumpToChange(this.nextTarget),'studio-pair-change');
      this.previousChange.setAttribute('aria-keyshortcuts','Shift+ArrowLeft');
      this.nextChange.setAttribute('aria-keyshortcuts','Shift+ArrowRight');
      this.track=el('div','studio-pair-track',el('small','',t('变化项','Changes')),
        this.previousChange,this.jumps,this.nextChange);
      this.track.title=t('从早到晚。下划线表示当前监视有变化，虚线框表示记录不完整。',
        'Oldest to newest. Underlined counts include this watch. Dashed borders indicate incomplete records.');
      this.stops=el('div','studio-pair-stops');
      this.timeline=el('div','studio-pair-nav',this.track,this.older,this.stops,this.newer);
      this.timeline.hidden=true;
      this.title=el('div','studio-inspector-header',this.back,this.name,this.peers,this.source,modes,this.timeline);
      this.root=el('section','studio-watch-history',this.title,this.list);
      this.list.addEventListener('keydown',event=>this.navigate(event));
      this.root.hidden=true;
      this.root.addEventListener('keydown',event=>{
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.shiftKey) {
          if (this.timeline.hidden || this.track.hidden || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
          event.stopPropagation();event.preventDefault();
          (event.key==='ArrowLeft'?this.previousChange:this.nextChange).click();
          return;
        }
        if (this.jumps.contains(event.target) && ['Home','End'].includes(event.key)) {
          event.stopPropagation();event.preventDefault();
          this.movePair((event.key==='Home'?this.pin.samples.length-2:0)-this.pair);
          return;
        }
        if (!this.timeline.hidden && ['ArrowLeft','ArrowRight'].includes(event.key)) {
          event.stopPropagation();event.preventDefault();
          this.movePair(event.key==='ArrowLeft'?1:-1);
          return;
        }
        if (event.key!=='Escape') return;
        event.stopPropagation();event.preventDefault();this.leave();
      });
    }
    observe(pin,row) {
      const {model,token,inputs,inspectingCaller,unreadable}=this.inspector;
      const {samples}=pin;
      const step=model?.watchStep;
      if (inputs.disabled) return this.showCount(pin,0);
      if (!step || inspectingCaller || typeof row?.value!=='string' || row.error || unreadable?.has(row.expression)) {
        if (samples.length) this.dirty=true;
        samples.length=0;
        return this.showCount(pin,0);
      }
      // Changing scopes and refreshing a watch both republish the same stop.
      // A loop can stop on the same line twice, even with an unchanged value.
      if (samples[0]?.stop!==token) {
        this.dirty=true;
        if (samples[0]?.stop!==step.from) samples.length=0;
        // Copy the prefix so a slice cannot retain a large debugger response.
        const value=row.value.length>256 ? [...row.value.slice(0,256)].join('')+'…' : row.value;
        samples.unshift({stop:token,line:step.line,value,changed:row.previous!==undefined});
        if (samples.length>step.count) samples.length=step.count;
      }
      this.showCount(pin,samples.length);
    }
    showCount(pin,count) {
      // Temporarily hiding a focused button loses the return position even
      // if the next paint shows the same history. Only publish real changes.
      const {history}=pin;
      const hidden=count<2;
      if (history.hidden!==hidden) history.hidden=hidden;
      if (hidden || pin.historyCount===count) return;
      pin.historyCount=count;
      history.textContent=this.inspector.t('历史 ','History ')+count;
      history.setAttribute('aria-label',history.title+' · '+count);
    }
    open(pin) {
      if (pin.history.hidden || !pin.history.isConnected) return;
      this.inspector.endWatchVisit(true);
      this.pin=pin;
      this.scroll=this.inspector.panel.scrollTop;
      this.render();
      this.back.focus({preventScroll:true});
    }
    reviewPair(peer,before,after,row,switchNow) {
      const {inspector}=this;
      if (!row.isConnected || row.disabled || inspector.inputs.disabled || this.timeline.hidden) return;
      const review={peer,before,after,origin:peer,top:inspector.panel.scrollTop};
      if (switchNow && peer!==this.pin) return this.compareFrom(review);
      // Keep the visible comparison order, excluding incomplete and folded
      // rows. Build the picker only when someone opens the pair's history.
      if (!this.peers.length) {
        this.peerIndex=this.pair;
        for (const item of this.list.querySelectorAll('.studio-pair-watch:enabled')) {
          const name=item.firstChild.textContent;
          this.peers.add(new Option(name,name));
        }
      }
      this.review=review;
      this.refreshMode(false,false);
      this.list.querySelector('.studio-pair-stop').focus({preventScroll:true});
    }
    switchPeer() {
      const {review,inspector,peers,pair}=this;
      if (!review || peers.hidden || this.root.hidden || inspector.inputs.disabled) return;
      const peer=inspector.pins.get(peers.value),samples=this.aligned?.get(peer);
      const before=samples?.[pair+1],after=samples?.[pair];
      if (!before || !after || before.stop!==review.before.stop || after.stop!==review.after.stop) {
        peers.value=review.peer.expression;
        return;
      }
      if (peer===review.peer) return;
      this.review={...review,peer,before,after};
      // The pair must stay visible even if only the prior watch changed here.
      this.refreshMode(this.comparing && after.changed,false);
    }
    compareFrom(review) {
      const {pin,inspector,pair}=this;
      if (!review || !pin || this.root.hidden || inspector.inputs.disabled) return;
      const {peer,before,after}=review;
      if (peer===pin || peer.history.hidden || inspector.pins.get(peer.expression)!==peer) return;
      // A late pin can have a shorter history. Match both observed stops,
      // independent of loop line numbers or a source location opened in review.
      const index=peer.samples.indexOf(after);
      if (index<0 || peer.samples[index+1]!==before || pin.samples[pair]?.stop!==after.stop ||
          pin.samples[pair+1]?.stop!==before.stop) return;
      this.clearPairs();
      this.pin=peer;
      this.latest=peer.samples[0];
      this.pair=index;
      this.selected=review.selected;
      this.review=undefined;
      this.refreshMode(false,true);
      this.focusPeer(peer.expression);
    }
    leave() {
      if (!this.review && this.changeOrigin) return this.show(true);
      if (!this.review) return this.close(true);
      const {peer,top,origin}=this.review;
      this.review=undefined;
      this.refreshMode(false,true);
      this.inspector.panel.scrollTop=top;
      const target=this.focusPeer(peer.expression);
      if (peer!==origin) revealRow(this.inspector.panel,this.title,target);
    }
    focusPeer(expression) {
      const row=[...this.list.querySelectorAll('.studio-pair-watch')].find(item=>item.firstChild.textContent===expression);
      const peer=row || this.list.querySelector('.studio-pair-steady');
      const target=peer && !peer.disabled?peer:this.together;
      target.focus({preventScroll:true});
      return target;
    }
    navigate(event) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.isComposing) return;
      const sites=[...this.list.querySelectorAll('button:enabled')];
      const index=sites.indexOf(event.target);
      if (index<0) return;
      const width=this.stepLinks ? 3 : this.comparing ? 2 : 1;
      const column=index%width;
      const next={ArrowUp:index-width,ArrowDown:index+width,Home:column,End:sites.length-width+column};
      if (this.comparing) {
        next.ArrowLeft=index-column;
        next.ArrowRight=index-column+width-1;
      }
      const target=sites[next[event.key]];
      if (!target) return;
      event.preventDefault();
      target.focus({preventScroll:true});
      revealRow(this.inspector.panel,this.title,target);
    }
    render() {
      const {pin,inspector}=this;
      if (!pin) return;
      if (inspector.inputs.disabled) {
        this.root.hidden=true;
        this.clearPairs();
        this.list.replaceChildren();
        return;
      }
      if (pin.history.hidden) return this.close(false);
      // One peer can become unavailable without the anchor or stop changing.
      if (!this.root.hidden && !this.dirty && this.pinCount===inspector.pins.size) return;
      this.clearPairs();
      this.dirty=false;
      this.pinCount=inspector.pins.size;
      if (this.latest!==pin.samples[0]) {
        this.latest=pin.samples[0];
        this.selected=undefined;
        this.pair=0;
        const {t,sourcePath}=inspector;
        this.source.title=t('定位当前暂停行','Reveal current stop')+' · '+sourcePath+' L'+this.latest.line;
        this.source.setAttribute('aria-label',this.source.title);
        this.source.replaceChildren(t('当前 L','Now L')+this.latest.line,el('span','',sourcePath.split(/[\\/]/).pop()));
      }
      if (this.review && (this.review.peer.history.hidden || !this.review.peer.history.isConnected ||
          this.review.after.stop!==pin.samples[this.pair].stop || this.review.before.stop!==pin.samples[this.pair+1].stop)) {
        this.review=undefined;
        this.timeline.hidden=false;
      }
      this.root.hidden=false;
      this.refreshMode(this.comparing,!this.timeline.hidden);
    }
    refreshMode(comparing,together) {
      const {inspector}=this,pin=this.review?.peer || this.pin;
      const {t}=inspector;
      this.together.hidden=!!this.review || this.pinCount<2;
      this.pivot.hidden=!this.review || pin===this.pin;
      this.name.textContent=this.name.title=pin.expression;
      this.peers.hidden=!this.review || this.peers.length<2;
      this.name.hidden=!this.peers.hidden;
      if (!this.peers.hidden) {
        this.peers.value=pin.expression;
        this.peers.title=inspector.t('切换监视','Switch watch')+' · '+pin.expression+' · '+this.stepRange(this.pair);
      }
      // The host compared complete values. Identical clipped prefixes can
      // still represent a change, but an evicted predecessor cannot be shown.
      let count=0;
      for (let i=0;i<pin.samples.length-1;i++) if (pin.samples[i].changed) count++;
      this.all.textContent=t('全部 ','All ')+pin.samples.length;
      this.changes.textContent=t('仅看变化 ','Changes only ')+count;
      this.changes.disabled=!count;
      this.show(comparing && count>0,together && !this.together.hidden);
    }
    show(comparing=false,together=false) {
      if (!this.pin || this.root.hidden) return;
      const {t,panel}=this.inspector;
      const origin=this.changeOrigin;
      if (!this.review && !together) this.changeOrigin=undefined;
      this.back.textContent=this.review ? t('‹ 返回对照','‹ Back to comparison') :
        this.changeOrigin ? t('‹ 返回变化','‹ Back to changes') : t('‹ 返回检查','‹ Back to inspector');
      this.back.title=this.back.textContent+' · Esc';
      this.comparing=comparing;
      this.stepLinks=comparing && !this.review && this.pinCount>1;
      this.all.setAttribute('aria-pressed',String(!comparing && !together));
      this.changes.setAttribute('aria-pressed',String(comparing));
      this.together.setAttribute('aria-pressed',String(together));
      this.timeline.hidden=!together;
      // Reuse one alignment and its change markers while reviewing a peer.
      // Only a new anchor or publication can change the observed stop pairs.
      if (together) return this.aligned ? this.movePair(0) : this.preparePairs();
      this.stops.replaceChildren();
      if (origin && this.stepLinks) {
        this.pair=origin.index;
        this.selected=origin.selected;
        this.list.replaceChildren(...origin.rows);
        panel.scrollTop=origin.top;
        origin.link.focus({preventScroll:true});
        const rect=origin.link.getBoundingClientRect();
        if (rect.top<this.title.getBoundingClientRect().bottom || rect.bottom>panel.getBoundingClientRect().bottom)
          revealRow(panel,this.title,origin.link);
        return;
      }
      const {samples}=this.review?.peer || this.pin;
      this.list.replaceChildren();
      for (const [index,sample] of samples.entries()) {
        const changed=sample.changed && index+1<samples.length;
        if (!comparing) this.list.append(this.site(index,changed));
        else if (changed) {
          const arrow=this.stepLinks ? this.compareStep(index) : el('b','','→');
          if (!this.stepLinks) arrow.setAttribute('aria-hidden','true');
          const before=this.site(index+1,false),after=this.site(index,true);
          if (this.review?.after===sample) {
            before.classList.add('studio-pair-stop');
            after.classList.add('studio-pair-stop');
          }
          if (sample.value===samples[index+1].value) {
            after.querySelector('code').append(el('small','',this.inspector.t('（变化在省略部分）',' (change in omitted text)')));
          }
          this.list.append(el('div','studio-stop-pair',before,arrow,after));
        }
      }
      const current=this.list.querySelector('[aria-current]') || this.list.querySelector('.studio-pair-stop');
      if (current) revealRow(this.inspector.panel,this.title,current);
      else this.inspector.panel.scrollTop=0;
    }
    stepRange(index) {
      const stop=i=>(i?'−'+i:this.inspector.t('当前','Now'))+' L'+this.pin.samples[i].line;
      return stop(index+1)+' → '+stop(index);
    }
    compareStep(index) {
      const {t,panel}=this.inspector;
      const link=button(t('对照 →','Compare →'),()=>{
        if (!link.isConnected || panel.hidden || this.root.hidden || this.inspector.inputs.disabled) return;
        // Retain only the active change list (at most eleven transitions).
        // Repeated lines can refer to different stops, so use the exact pair.
        this.changeOrigin={index,link,rows:[...this.list.children],top:panel.scrollTop,selected:this.selected};
        this.pair=index;
        this.show(false,true);
        this.together.focus({preventScroll:true});
      },'studio-compare-step');
      link.title=t('对照这一步的固定监视','Compare pinned watches at this step')+' · '+this.stepRange(index);
      link.setAttribute('aria-label',link.title);
      return link;
    }
    clearPairs() {
      this.changeOrigin=undefined;
      this.peers.replaceChildren();
      this.peers.title='';
      this.aligned=undefined;
      this.changedPairs=[];
      this.previousTarget=this.nextTarget=undefined;
      for (const control of [this.previousChange,this.nextChange]) {
        control.title='';
        control.removeAttribute('aria-label');
      }
      this.jumps.replaceChildren();
      this.stops.replaceChildren();
    }
    preparePairs() {
      const {samples}=this.pin,{pins,t}=this.inspector;
      // A late pin or a missing value can shorten one history. Align once by
      // verified stop, not by source line or by a peer's own array indices.
      const positions=new Map(samples.map((sample,i)=>[sample.stop,i]));
      const counts=samples.slice(1).map(()=>({changed:0,recorded:0,preview:[]}));
      this.aligned=new Map();
      for (const peer of pins.values()) {
        const rows=new Array(samples.length);
        for (const sample of peer.samples) {
          const i=positions.get(sample.stop);
          if (i!==undefined) rows[i]=sample;
        }
        this.aligned.set(peer,rows);
        for (const [i,count] of counts.entries()) {
          if (!rows[i] || !rows[i+1]) continue;
          count.recorded++;
          if (!rows[i].changed) continue;
          count.changed++;
          if (count.preview.length<3) count.preview.push(peer.expression);
        }
      }
      this.track.hidden=counts.length<2;
      for (let i=counts.length-1;i>=0;i--) {
        const {changed,recorded,preview}=counts[i],missing=pins.size-recorded;
        const jump=button(!changed && missing?'–':String(changed),()=>{
          if (jump.isConnected && i!==this.pair) this.movePair(i-this.pair);
        });
        const range=this.stepRange(i);
        jump.title=range+' · '+t('变化项 ','Changed ')+changed+'/'+recorded+
          (missing?' · '+t('未记录 ','Not recorded ')+missing:'')+
          (changed?'\n'+preview.join('\n')+(changed>preview.length?'\n…':''):'');
        jump.setAttribute('aria-label',jump.title);
        if (changed) jump.classList.add('studio-has-changes');
        if (samples[i].changed) {
          jump.classList.add('studio-anchor-change');
          this.changedPairs.push({index:i,range});
        }
        if (missing) jump.classList.add('studio-incomplete');
        this.jumps.append(jump);
      }
      this.movePair(0);
    }
    jumpToChange(target) {
      if (target) this.movePair(target.index-this.pair);
    }
    updateChangeButtons(index) {
      const {t}=this.inspector;
      // Markers run left to right in time, but the newest sample has index 0.
      this.previousTarget=this.changedPairs.findLast(pair=>pair.index>index);
      this.nextTarget=this.changedPairs.find(pair=>pair.index<index);
      const update=(control,target,label)=>{
        control.hidden=!this.changedPairs.length;
        control.disabled=!target;
        control.title=label+' · '+this.pin.expression+(target?' · '+target.range:'');
        control.setAttribute('aria-label',control.title);
      };
      update(this.previousChange,this.previousTarget,t('上一次变化','Previous change')+' · Shift+←');
      update(this.nextChange,this.nextTarget,t('下一次变化','Next change')+' · Shift+→');
    }
    movePair(offset) {
      if (!this.pin || !this.aligned || this.root.hidden || this.timeline.hidden) return;
      const {pin,inspector}=this,{samples}=pin;
      const index=this.pair+offset;
      if (index<0 || index+1>=samples.length) return;
      if (this.peers.length && this.peerIndex!==index) this.peers.replaceChildren();
      this.pair=index;
      const focused=document.activeElement;
      const active=this.jumps.children[samples.length-2-index];
      for (const jump of this.jumps.children) {
        jump.tabIndex=jump===active?0:-1;
        jump.setAttribute('aria-pressed',String(jump===active));
      }
      if (this.jumps.contains(focused)) active.focus({preventScroll:true});
      this.older.disabled=index+2===samples.length;
      this.newer.disabled=!index;
      this.updateChangeButtons(index);
      if ((focused===this.previousChange || focused===this.nextChange) && focused.disabled)
        active.focus({preventScroll:true});
      else if (this.stops.contains(focused) || (this.timeline.contains(focused) && focused.disabled))
        this.together.focus({preventScroll:true});
      this.stops.replaceChildren(this.site(index+1,false,true),'→',this.site(index,false,true));
      const changed=[],missing=[],steady=[];
      for (const [peer,rows] of this.aligned) {
        const pair={peer,before:rows[index+1],after:rows[index]};
        if (peer===pin) changed.unshift(pair);
        else if (!pair.before || !pair.after) missing.push(pair);
        else (pair.after.changed?changed:steady).push(pair);
      }
      this.list.replaceChildren(...changed.concat(missing).map(pair=>this.pairRow(pair)));
      this.appendSteady(steady);
      inspector.panel.scrollTop=0;
      if (focused?.matches('.studio-pair-watch,.studio-pair-steady')) {
        const target=this.focusPeer(focused.querySelector('code')?.textContent);
        if (target!==this.together) revealRow(inspector.panel,this.title,target);
      }
    }
    pairRow({peer,before,after}) {
      const {t}=this.inspector;
      const value=row=>row?el('code','',row.value):el('small','',t('未记录','Not recorded'));
      const values=el('span','studio-pair-values',value(before),'→',value(after));
      const row=button(el('code','',peer.expression),event=>this.reviewPair(peer,before,after,row,event.shiftKey),'studio-pair-watch');
      row.append(values);
      row.disabled=!before || !after;
      row.title=row.disabled ? t('这两个停点的记录不完整','Both stops must be recorded') :
        t('在历史中查看这两个停点','Show this pair in watch history')+' · '+peer.expression;
      if (!row.disabled && peer!==this.pin)
        row.title+=' · '+t('Shift+单击改用此项对照','Shift+click to compare from this watch');
      if (before && after?.changed) {
        row.classList.add('studio-value-change');
        if (before.value===after.value)
          values.lastChild.append(el('small','',t('（变化在省略部分）',' (change in omitted text)')));
      }
      return row;
    }
    appendSteady(pairs) {
      if (!pairs.length) return;
      if (pairs.length<4 && this.showSteady===undefined) {
        this.list.append(...pairs.map(pair=>this.pairRow(pair)));
        return;
      }
      const {t,panel}=this.inspector;
      const toggle=button(t('本步未变 ','Unchanged this step ')+pairs.length,()=>{
        if (!toggle.isConnected || this.root.hidden || this.timeline.hidden) return;
        this.showSteady=toggle.getAttribute('aria-expanded')!=='true';
        this.peers.replaceChildren();
        display(this.showSteady);
        revealRow(panel,this.title,toggle);
      },'studio-pair-steady');
      toggle.title=t('仅包括两个停点都记录到值且未变化的其他监视',
        'Other watches with unchanged values recorded at both stops');
      // Keep only this pair's expanded rows. A folded group does not build
      // value cells while stepping, and its controls stay out of tab order.
      let rows;
      const display=expanded=>{
        toggle.setAttribute('aria-expanded',String(expanded));
        if (expanded) {
          rows??=pairs.map(pair=>this.pairRow(pair));
          this.list.append(...rows);
        } else {
          for (const row of rows || []) row.remove();
        }
      };
      this.list.append(toggle);
      display(this.showSteady===true);
    }
    revealCurrent() {
      const {inspector}=this,pin=this.review?.peer || this.pin;
      if (!pin || this.root.hidden || inspector.panel.hidden || inspector.inputs.disabled ||
          pin.samples[0]?.stop!==inspector.token) return;
      // Keep the selected historical row and pair as the reading position.
      const {frameId,viewId}=inspector.model;
      inspector.send('watchSource',{frameId,viewId,expression:pin.expression,stop:inspector.token},inspector.thread);
    }
    site(index,changed,compact=false) {
      const {inspector,review}=this,{t}=inspector;
      const pin=review?.peer || this.pin;
      const sample=pin.samples[index];
      const site=button(el('small','',index?'−'+index:t('当前','Now')),()=>{
        if (!site.isConnected || (this.review?.peer || this.pin)!==pin || inspector.inputs.disabled) return;
        this.root.querySelector('[aria-current]')?.removeAttribute('aria-current');
        if (review) review.selected=sample.stop;
        else {
          this.selected=sample.stop;
          if (!compact) this.pair=Math.min(pin.samples.length-2,this.comparing && !changed?index-1:index);
        }
        site.setAttribute('aria-current','true');
        const {frameId,viewId}=inspector.model;
        inspector.send('watchSource',{frameId,viewId,expression:pin.expression,stop:sample.stop},inspector.thread);
      });
      site.append(el('span','','L'+sample.line));
      if (!compact) site.append(el('code','',sample.value));
      site.title=t('仅定位源码，保持当前暂停位置','Reveal source without moving execution')+' · L'+sample.line;
      if (changed) site.classList.add('studio-value-change');
      if (!this.comparing && review && (review.before===sample || review.after===sample)) site.classList.add('studio-pair-stop');
      if ((review?review.selected:this.selected)===sample.stop && (compact || !this.list.querySelector('[aria-current]')))
        site.setAttribute('aria-current','true');
      return site;
    }
    close(restore) {
      if (!this.pin) return;
      const {history,item}=this.pin;
      this.pin=this.latest=this.selected=this.review=undefined;
      this.showSteady=undefined;
      this.comparing=false;
      this.timeline.hidden=true;
      this.clearPairs();
      this.root.hidden=true;
      this.name.textContent=this.name.title='';
      this.source.textContent=this.source.title='';
      this.source.removeAttribute('aria-label');
      this.list.replaceChildren();
      if (!restore) return;
      this.inspector.panel.scrollTop=this.scroll;
      // The new reference can be outside the visible part of the horizontal pin bar.
      const {pinBar}=this.inspector;
      const bounds=pinBar.getBoundingClientRect(),chip=item.getBoundingClientRect();
      if (chip.left<bounds.left) pinBar.scrollLeft+=chip.left-bounds.left;
      else if (chip.right>bounds.right) pinBar.scrollLeft+=chip.right-bounds.right;
      history.focus({preventScroll:true});
    }
  }

  // A stack is append-only within one stopped thread. Keep the chooser and
  // its options when a scope, frame or watch republishes that same stack.
  class FramePicker {
    constructor(inspector,thread) {
      this.inspector=inspector;
      this.thread=thread;
      this.options=[];
      this.byId=new Map();
      this.groups=new Map();
      const {t}=inspector;
      this.back=button('',()=>{
        const model=inspector.model;
        if (this.enabled() && !this.back.hidden && model?.back)
          inspector.send('inspectBack',{viewId:model.viewId,backViewId:model.back.viewId},thread);
      },'studio-frame-back');
      this.back.hidden=true;
      this.previous=button('‹',()=>this.inspect(this.depth(this.position-1)),'studio-frame-previous');
      this.next=button('›',()=>this.inspect(this.depth(this.position+1)),'studio-frame-next');
      this.matches=button('',()=>this.toggleGroup(this.matches,this.group),'studio-frame-matches');
      this.results=button('',()=>this.toggleGroup(this.results,this.search?.depths),'studio-frame-results');
      this.choice=select(t('检查栈帧','Inspect frame'),[],undefined,()=>{
        const index=this.depth(this.choice.selectedIndex);
        this.choice.selectedIndex=this.position;
        this.inspect(index);
      });
      this.source=button('',()=>{
        if (this.enabled() && !this.source.disabled)
          inspector.send('frame',this.frames[this.index].id,thread);
      },'studio-frame-source');
      inspector.frameSlot.replaceChildren(this.back,this.previous,this.next,this.results,this.matches,this.choice,this.source);
    }
    toggleGroup(button,group) {
      if (!this.enabled() || button.hidden || !group) return;
      this.filtered=this.filtered===group?undefined:group;
      this.showOptions();
      this.navigate();
    }
    canPreviewStack() {
      // Watch history hides the frame controls but still owns a live inspection.
      const {inspector}=this;
      return inspector.framePicker===this && !inspector.frameSlot.disabled && !inspector.panel.hidden &&
        this.thread===inspector.thread && this.index>=0;
    }
    enabled() {
      return this.canPreviewStack() && this.inspector.history.root.hidden;
    }
    inspect(index) {
      const frame=this.frames[index];
      if (this.enabled() && index!==this.index && Number.isSafeInteger(frame?.id))
        this.inspector.send('inspect',frame.id,this.thread);
    }
    // Keep the DAP handle, actual stack depth and visible ordinal distinct.
    append(frame,index) {
      const option=el('option','','#'+index+' '+frame.name);
      option.value=String(frame.id);
      option.disabled=!Number.isSafeInteger(frame.id);
      this.options.push(option);
      const entry={index};
      if (!option.disabled) this.byId.set(frame.id,entry);
      const source=frame.sourceReference>0 ? frame.sourceReference : frame.path?.replaceAll('\\','/');
      if (!option.disabled && source && frame.name && !/^(?:\?+|<?unknown>?)$/i.test(frame.name)) {
        const key=JSON.stringify([source,frame.name]);
        if (!this.groups.has(key)) this.groups.set(key,[]);
        entry.group=this.groups.get(key);
        entry.rank=entry.group.push(index)-1;
      }
      if (!this.filtered || entry.group===this.filtered) this.choice.append(option);
    }
    depth(position) {
      return this.filtered ? this.filtered[position] : position;
    }
    showOptions() {
      this.choice.replaceChildren(...(this.filtered ? this.filtered.map(i=>this.options[i]) : this.options));
    }
    returnTarget(back) {
      const at=this.byId.get(back?.frameId)?.index;
      this.back.hidden=at===undefined;
      if (this.back.hidden) {
        this.saved=undefined;
        return;
      }
      if (this.backId===back.viewId) return;
      this.backId=back.viewId;
      const {t}=this.inspector;
      this.back.textContent='↩ #'+at;
      this.back.title=t('返回 #','Back to #')+at+' '+this.frames[at].name+' · '+
        t('恢复上次查看的变量路径','Restore the previous variable path');
      this.back.setAttribute('aria-label',this.back.title);
    }
    navigate() {
      const {frames,group,rank,index,filtered,search}=this,{t}=this.inspector;
      const searchRank=search?.ranks.get(index);
      const fromSearch=Boolean(search && filtered===search.depths);
      const all=t('显示全部已加载栈帧','Show all loaded frames');
      this.results.hidden=searchRank===undefined;
      if (!this.results.hidden) {
        this.results.textContent=t('筛选帧 ','Filtered ')+(searchRank+1)+'/'+search.depths.length;
        this.results.title=(fromSearch?all:t('只看调用栈筛选结果','Show stack search results only'))+' · '+search.query;
        this.results.setAttribute('aria-pressed',String(fromSearch));
      }
      this.matches.hidden=!(group?.length>1);
      if (!this.matches.hidden) {
        this.matches.textContent=t('同名帧 ','Matches ')+(rank+1)+'/'+group.length;
        this.matches.title=filtered===group ? all :
          t('只看同一源码中的同名帧','Show loaded frames with the same name and source');
        this.matches.setAttribute('aria-pressed',String(filtered===group));
      }
      this.position=fromSearch ? searchRank : filtered ? rank : index;
      this.choice.selectedIndex=this.position;
      this.choice.title=this.options[index]?.textContent || '';
      const adjacent=(control,at,label)=>{
        const target=frames[at];
        control.hidden=frames.length<2;
        control.disabled=index<0 || !Number.isSafeInteger(target?.id);
        control.title=label+(control.disabled?'':' · #'+at+' '+target.name);
        control.setAttribute('aria-label',control.title);
      };
      adjacent(this.previous,this.depth(this.position-1),fromSearch ? t('上一个筛选帧','Previous filtered frame') :
        filtered ? t('上一个同名帧','Previous match') : t('上一帧','Previous frame'));
      adjacent(this.next,this.depth(this.position+1),fromSearch ? t('下一个筛选帧','Next filtered frame') :
        filtered ? t('下一个同名帧','Next match') : t('下一帧','Next frame'));
    }
    update(frames,id,search) {
      const {t}=this.inspector;
      if (this.options.length===frames.length && this.frames?.[this.index]?.id===id && this.search===search) return;
      this.search=search;
      this.frames=frames;
      for (let i=this.options.length;i<frames.length;i++) this.append(frames[i],i);
      const {index=-1,group,rank}=this.byId.get(id) || {};
      if (this.filtered && this.filtered!==group && !(this.filtered===search?.depths && search.ranks.has(index))) {
        this.filtered=undefined;
        this.showOptions();
      }
      this.index=index;
      this.group=group;
      this.rank=rank;
      this.navigate();
      const frame=frames[index];
      const file=frame?.path || frame?.sourceName || '';
      this.source.disabled=!Number.isSafeInteger(frame?.id) || !hasFrameSource(frame);
      this.source.title=this.source.disabled ? t('无源码位置','No source location') :
        t('定位所检查的帧','Reveal inspected frame')+' #'+index+' · '+file+' L'+frame.line;
      this.source.setAttribute('aria-label',this.source.title);
      if (this.source.disabled) this.source.textContent=this.source.title;
      else this.source.replaceChildren(el('span','',file.split(/[\\/]/).pop()),'L'+frame.line);
    }
  }

  class VariableMemory {
    constructor(inspector) {
      this.inspector=inspector;
      this.request=0;
      inspector.values.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing || !this.cell?.contains(event.target)) return;
        event.preventDefault();event.stopPropagation();this.close(true);
      });
    }
    control(index,name) {
      const {t}=this.inspector;
      const toggle=button(t('内存','Memory'),()=>this.open(toggle,index),'studio-peek-memory');
      toggle.title=t('读取 16 字节内存','Read 16 bytes of memory')+' · '+name;
      toggle.setAttribute('aria-label',toggle.title);
      toggle.setAttribute('aria-expanded','false');
      return toggle;
    }
    close(restore=false) {
      if (!this.cell) return;
      this.box.remove();
      this.toggle.setAttribute('aria-expanded','false');
      if (restore) this.toggle.focus({preventScroll:true});
      this.cell=this.box=this.toggle=this.output=this.navigation=this.origin=undefined;
      this.editor=this.seek=this.target=this.location=this.previous=this.next=undefined;
      this.trail=this.cells=this.changes=this.pageFocus=undefined;
    }
    open(toggle,index) {
      const {t,inputs}=this.inspector;
      if (!toggle.isConnected || inputs.disabled) return;
      if (this.toggle===toggle) return this.close(true);
      this.close();
      this.toggle=toggle;
      this.index=index;
      this.cell=toggle.closest('dd');
      this.output=el('div','studio-memory-output');
      this.output.setAttribute('role','status');
      this.output.setAttribute('aria-atomic','false');
      this.output.addEventListener('click',event=>this.pickByte(event));
      this.output.addEventListener('keydown',event=>this.pickByte(event));
      this.navigation=el('div','studio-memory-nav');
      const action=(label,title,move,parent=this.navigation)=>{
        const item=button(label,()=>{if (item.isConnected && !this.busy) move();});
        item.title=title;item.setAttribute('aria-label',title);
        parent.append(item);
        return item;
      };
      const restore=t(' · 恢复该页上次选中的字节',' · Restore the last selection on that page');
      this.previous=action('−16',t('前 16 字节','Previous 16 bytes')+restore,()=>this.turnPage(-1));
      this.origin=action(t('原址','Base'),t('回到变量原址','Return to variable address'),()=>{
        if (this.offset || this.target!==undefined) this.visit(0);
      });
      this.next=action('+16',t('后 16 字节','Next 16 bytes')+restore,()=>this.turnPage(1));
      action(t('刷新','Refresh'),t('清空预览缓存并对比当前页','Clear preview cache and compare this page'),()=>this.read(this.offset,true));
      this.seek=action(t('偏移','Offset'),t('按相对原址的字节偏移定位','Go to byte offset from base'),()=>this.editOffset());
      this.seek.setAttribute('aria-expanded','false');
      const group=el('div','studio-memory-history');
      group.hidden=true;
      group.setAttribute('role','group');
      group.setAttribute('aria-label',t('内存定位历史','Memory navigation history'));
      const back=action('← '+t('后退','Back'),'',()=>this.revisit(this.trail.index-1),group);
      const count=el('small');
      group.append(count);
      const forward=action(t('前进','Forward')+' →','',()=>this.revisit(this.trail.index+1),group);
      this.trail={group,back,count,forward,index:0,places:[{offset:0}]};
      this.navigation.append(group);
      this.box=el('div','studio-memory-preview',this.navigation,this.output);
      this.box.addEventListener('keydown',event=>{
        if (event.key!=='F3' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
            event.defaultPrevented || event.target.closest('form') || !this.changes?.length) return;
        event.preventDefault();event.stopPropagation();
        this.stepChange(event.shiftKey);
      });
      this.cell.append(this.box);
      toggle.setAttribute('aria-expanded','true');
      this.read();
    }
    turnPage(direction,column) {
      const offset=this.offset+direction*16;
      if (!Number.isSafeInteger(offset)) return;
      if (column===undefined) {
        // A new visit will discard the forward branch. Only reuse a position
        // on the current path, including a deliberate return to an unmarked page.
        const {places,index}=this.trail;
        const last=places.findLast((place,i)=>i<=index && place.offset===offset);
        return this.visit(offset,last?.target);
      }
      // The focused cell disappears during the read. Park focus on the page
      // control so a short or failed read still leaves a usable way to navigate.
      this.pageFocus=direction<0?this.previous:this.next;
      this.pageFocus.focus({preventScroll:true});
      this.visit(offset,offset+column);
    }
    visit(offset,target) {
      // Remember positions only. Bytes and their lifetime belong to the
      // inspector's page cache, including invalidation on explicit refresh.
      const {places,index}=this.trail;
      if (offset!==this.offset || target!==this.target) {
        places.length=index+1;
        places.push({offset,target});
        if (places.length>32) places.shift();
        this.revisit(places.length-1);
      } else if (!this.location) this.read(offset,false,target);
    }
    revisit(index) {
      const {places,group,back,count,forward}=this.trail;
      if (!places[index]) return;
      const {t}=this.inspector;
      const describe=(button,place,label)=>{
        if (place) {
          const n=place.target ?? place.offset;
          const kind=place.target===undefined ? t('页','Page') : t('字节','Byte');
          label+=' · '+kind+' '+(n>=0?'+':'')+n;
        }
        button.title=label;
        button.setAttribute('aria-label',label);
        button.setAttribute('aria-disabled',String(!place));
      };
      this.trail.index=index;
      group.hidden=places.length<2;
      count.textContent=(index+1)+' / '+places.length;
      describe(back,places[index-1],t('后退','Back'));
      describe(forward,places[index+1],t('前进','Forward'));
      const {offset,target}=places[index];
      if (offset!==this.offset || !this.location) return this.read(offset,false,target);
      this.cancelOffset();
      this.locate(target);
      if (this.navigation.contains(document.activeElement)) this.reveal(document.activeElement);
    }
    cancelOffset(restore=false) {
      if (!this.editor) return;
      this.editor.remove();
      this.editor=undefined;
      this.seek.setAttribute('aria-expanded','false');
      if (restore) this.seek.focus({preventScroll:true});
    }
    editOffset() {
      if (this.editor) return this.cancelOffset(true);
      const {t}=this.inspector;
      const value=el('input');
      value.value=String(this.target ?? this.offset);
      value.setAttribute('aria-label',this.seek.title);
      const go=el('button','',t('定位','Go'));
      const cancel=button(t('取消','Cancel'),()=>this.cancelOffset(true));
      cancel.setAttribute('aria-keyshortcuts','Escape');
      const hint=el('small','',t('相对原址的字节数','Bytes from base')+' · -12, +0x103');
      const error=el('small');error.setAttribute('role','alert');
      const form=el('form','studio-memory-offset',hint,value,go,cancel,error);
      value.oninput=()=>{error.textContent='';value.removeAttribute('aria-invalid');};
      form.onkeydown=event=>{
        if (event.key!=='Escape' || event.isComposing) return;
        event.preventDefault();event.stopPropagation();this.cancelOffset(true);
      };
      form.onsubmit=event=>{
        event.preventDefault();
        if (!form.isConnected || this.inspector.inputs.disabled || this.busy) return;
        const parts=/^([+-]?)(0x[\da-f]+|\d+)$/i.exec(value.value.trim());
        const target=parts ? Number(parts[2])*(parts[1]==='-'?-1:1) : NaN;
        // Floor, not truncation: -1 is the last byte of the -16 page.
        const page=Math.floor(target/16)*16;
        if (!Number.isSafeInteger(target) || !Number.isSafeInteger(page)) {
          error.textContent=t('请输入有效的十进制或十六进制整数','Enter a valid decimal or hexadecimal integer');
          value.setAttribute('aria-invalid','true');
          value.focus();this.reveal(value);
          return;
        }
        this.cancelOffset(true);
        this.visit(page,target);
      };
      this.editor=form;
      this.output.before(form);
      this.seek.setAttribute('aria-expanded','true');
      value.focus({preventScroll:true});value.select();this.reveal(value);
    }
    pickByte(event) {
      const cell=event.target.closest('.studio-memory-cell');
      if (!cell || !this.output?.contains(cell) || this.busy || this.inspector.inputs.disabled) return;
      let index=Number(cell.value);
      if (event.type==='keydown') {
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key==='PageUp' || event.key==='PageDown') {
          event.preventDefault();event.stopPropagation();
          return this.turnPage(event.key==='PageUp'?-1:1,index);
        }
        const dest={ArrowLeft:index-1,ArrowRight:index+1,ArrowUp:index-8,ArrowDown:index+8,
          Home:0,End:this.cells.length-1}[event.key];
        if (dest===undefined) return;
        event.preventDefault();
        if (!this.cells[dest]) return;
        index=dest;
      }
      this.selectByte(index);
    }
    stepChange(reverse) {
      // Rank only the common, changed bytes of this refresh. The selection
      // can also point to a steady byte or beyond the end of a short read.
      const index=this.target===undefined ? -1 : this.target-this.offset;
      const next=reverse
        ? this.changes.findLast(row=>Number(row.value)<index) ?? this.changes.at(-1)
        : this.changes.find(row=>Number(row.value)>index) ?? this.changes[0];
      this.selectByte(Number(next.value));
    }
    selectByte(index) {
      if (this.busy || this.inspector.inputs.disabled || !this.cells?.[index]) return;
      this.cancelOffset();
      this.visit(this.offset,this.offset+index);
      this.focusByte(this.cells[index]);
    }
    focusByte(cell,reveal=true) {
      cell.focus({preventScroll:true});
      if (!reveal) return;
      const {panel,tools}=this.inspector;
      if (cell.getBoundingClientRect().top<tools.getBoundingClientRect().bottom) revealRow(panel,tools,cell);
      else this.reveal(cell);
    }
    locate(target) {
      const {t}=this.inspector;
      this.target=target;
      this.origin.setAttribute('aria-disabled',String(!this.offset && target===undefined));
      if (!this.location) return;
      // A page has a single tab stop, even if a short read missed the target.
      const cell=target===undefined ? undefined : this.cells[target-this.offset];
      const prior=this.cells.find(item=>item.tabIndex===0);
      if (prior) {
        prior.tabIndex=-1;
        prior.removeAttribute('aria-current');
        prior.firstChild.classList.remove('studio-memory-target');
      }
      (cell ?? this.cells[0]).tabIndex=0;
      const active=this.changes.find(row=>this.offset+Number(row.value)===target);
      for (const row of this.changes) {
        row.tabIndex=row===(active ?? this.changes[0])?0:-1;
        if (row===active) row.setAttribute('aria-current','true');
        else row.removeAttribute('aria-current');
      }
      this.location.textContent='';
      if (target===undefined) return;
      const offset=(target>=0?'+':'')+target+' · ';
      if (!cell) {
        this.location.textContent=offset+t('不可读','Unavailable');
        return;
      }
      cell.setAttribute('aria-current','true');
      cell.firstChild.classList.add('studio-memory-target');
      const hex=cell.textContent;
      const value=parseInt(hex,16);
      const ascii=value>=32 && value<=126 ? ' · ASCII '+(value===32?'␠':String.fromCharCode(value)) : '';
      this.location.textContent=offset+hex+' · uint8 '+value+' · int8 '+(value>=128?value-256:value)+ascii;
    }
    read(offset,refresh=false,target=refresh?this.target:undefined) {
      const {t,send,thread,model,panel}=this.inspector;
      this.cancelOffset();
      this.target=target;
      this.location=this.cells=this.changes=undefined;
      this.offset=offset ?? 0;
      this.previous.disabled=!Number.isSafeInteger(this.offset-16);
      this.next.disabled=!Number.isSafeInteger(this.offset+16);
      this.origin.setAttribute('aria-disabled',String(!this.offset && target===undefined));
      this.busy=true;
      this.navigation.setAttribute('aria-busy','true');
      this.output.textContent=t('读取内存…','Reading memory…');
      this.top=panel.scrollTop;
      const id={frameId:model.frameId,viewId:model.viewId,index:this.index,request:++this.request};
      if (offset!==undefined) id.offset=offset;
      if (refresh) id.refresh=true;
      send('memoryVariable',id,thread);
    }
    showBytes({address,hex,cached,previousHex}) {
      const {t}=this.inspector;
      const bytes=hex.match(/../g),before=previousHex?.match(/../g);
      const relative=this.offset ? ' ('+(this.offset>0?'+':'')+this.offset+')' : '';
      const source=cached ? t(' · 缓存',' · Cached') : '';
      this.output.replaceChildren(el('small','',address+relative+' · '+bytes.length+' / 16 '+t('字节','bytes')+source));
      const changes=[];
      this.changes=changes;
      this.cells=[];
      let line;
      for (const [i,byte] of bytes.entries()) {
        if (i%8===0) {
          line=el('code','studio-memory-line');
          this.output.append(line);
        } else line.append(' ');
        const offset=this.offset+i;
        const changed=before?.[i] && before[i]!==byte;
        const label=(offset>=0?'+':'')+offset+' · '+(changed?before[i]+' → ':'')+byte;
        const cell=el('button','studio-memory-cell',el(changed?'mark':'span','studio-memory-byte',byte));
        cell.type='button';
        cell.value=i;
        cell.tabIndex=-1;
        const description=t('字节偏移 ','Byte offset ')+label;
        cell.title=description+' · ← → ↑ ↓ · Home / End · Page Up / Page Down '+t('同位置翻页','Keep byte position');
        cell.setAttribute('aria-label',description);
        cell.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight ArrowUp ArrowDown Home End PageUp PageDown');
        line.append(cell);
        this.cells.push(cell);
        if (changed) {
          const row=button(el('code','',label),()=>{
            if (row.isConnected) this.selectByte(i);
          });
          row.value=i;
          row.title=t('定位变化字节','Locate changed byte')+' · '+label;
          row.setAttribute('aria-label',row.title);
          changes.push(row);
        }
      }
      this.location=el('small','studio-memory-location');
      this.output.append(this.location);
      this.locate(this.target);
      if (!before) return;
      const n=Math.min(before.length,bytes.length);
      if (!changes.length) {
        this.output.append(el('small','',t('已对比 '+n+' 字节，无变化','No change in '+n+' compared bytes')));
        return;
      }
      const count=changes.length+' / '+n;
      const jump=button(changes.length===1?t('定位','Locate'):t('下一处','Next'),event=>{
        if (jump.isConnected) this.stepChange(event.shiftKey);
      },'studio-memory-cycle');
      jump.title=changes.length===1 ? t('定位变化字节','Locate changed byte')+' · F3'
        : t('下一个变化字节 · F3，按住 Shift 点击或 Shift+F3 反向查找',
          'Next changed byte · F3. Shift+click or Shift+F3 for previous');
      jump.setAttribute('aria-label',jump.title);
      jump.setAttribute('aria-keyshortcuts','F3 Shift+F3');
      const summary=el('summary','',t(count+' 字节变化',count+' bytes changed'));
      const list=el('div','studio-memory-delta',...changes);
      list.setAttribute('role','group');
      list.setAttribute('aria-label',summary.textContent);
      list.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight Home End');
      // One tab stop for the list. Inspect the labels before committing a
      // selection with Enter or Space, without adding intermediate visits.
      list.addEventListener('keydown',event=>{
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const i=changes.indexOf(event.target);
        if (i<0) return;
        const at={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:changes.length-1}[event.key];
        if (at===undefined) return;
        event.preventDefault();
        if (!changes[at]) return;
        changes[i].tabIndex=-1;
        changes[at].tabIndex=0;
        changes[at].focus();
      });
      const details=el('details','',summary,el('small','',t('相对原址 · 上次 → 本次','Base offset · Previous → Current')),list);
      details.ontoggle=()=>{
        if (details.open && details.isConnected) this.reveal(summary);
      };
      this.output.append(el('div','studio-memory-changes',jump,details));
    }
    // Reveal new bytes with minimal movement. In a short split keep the
    // activated control below the sticky filter even for sixteen changes.
    reveal(control) {
      const {panel,tools}=this.inspector;
      const overflow=this.box.getBoundingClientRect().bottom-panel.getBoundingClientRect().bottom;
      if (overflow<=0) return;
      const space=control.getBoundingClientRect().top-tools.getBoundingClientRect().bottom;
      if (space>0) panel.scrollTop+=Math.min(Math.ceil(overflow)+2,Math.floor(space));
    }
    update({token,sessionId,threadId,memoryPreview}) {
      const {token:stop,session,thread,model,t,panel}=this.inspector;
      const {frameId,viewId,index,request,hex,error,stale}=memoryPreview;
      if (!this.cell || token!==stop || sessionId!==session || threadId!==thread ||
          frameId!==model?.frameId || viewId!==model.viewId || index!==this.index || request!==this.request) return;
      this.busy=false;
      this.navigation.setAttribute('aria-busy','false');
      if (stale) {
        this.navigation.remove();
        this.output.textContent=t('变量已失效，请重新检查','Variable expired. Inspect again.');
      } else if (!hex) this.output.textContent=error || t('无法读取内存','Memory unavailable');
      else this.showBytes(memoryPreview);
      // An adapter may reply after the reader moved to a different row.
      const active=document.activeElement;
      const cell=active===this.pageFocus && this.cells?.[this.target-this.offset];
      this.pageFocus=undefined;
      if (cell && !panel.hidden) return this.focusByte(cell,panel.scrollTop===this.top);
      if (!panel.hidden && panel.scrollTop===this.top && (active===this.toggle || this.navigation.contains(active)))
        this.reveal(active);
    }
  }

  // Only locals are stable for a viewId. Keep ordered row numbers rather
  // than copies of values or DOM nodes, and never cache pending watches.
  class LocalFilters {
    constructor(rows,size) {
      this.rows=rows;
      this.all=Array.from({length:size},(_,i)=>i);
      this.recent=[];
    }
    match(terms,enabled) {
      const query=terms.join(' ');
      if (this.current?.query===query && this.current.enabled===enabled) return this.current;
      // Keep the unfiltered rows and offsets available even after a long
      // sequence of keystrokes has evicted the intermediate results.
      const base=!query && !enabled;
      const at=this.recent.findIndex(item=>item.query===query && item.enabled===enabled);
      let result=base ? this.unfiltered : at>=0 && this.recent.splice(at,1)[0];
      if (!result) {
        // A changes-only toggle is the exact subset already found for this
        // query. Watches are indexed separately and can still arrive later.
        let indices,changed;
        if (enabled && this.current?.query===query) {
          changed=this.current.changed;
          indices=changed.map(row=>row.sourceIndex);
        } else {
          indices=this.find(query,terms,enabled);
          changed=[];
          for (const index of indices) {
            const row=this.rows[index];
            if (row.changed) changed.push(row);
          }
        }
        result={query,enabled,indices,count:indices.length,changed,offsets:new Map()};
      }
      if (base) this.unfiltered=result;
      else {
        this.recent.unshift(result);
        if (this.recent.length>8) this.recent.pop();
      }
      this.updateVisibility(this.current?.indices || this.all,result.indices);
      result.changed.forEach((row,index)=>{row.index=index;});
      return this.current=result;
    }
    find(query,terms,enabled) {
      if (!query && !enabled) return this.all;
      let candidates=this.all;
      // Extending a term or adding one can only remove matches. A change
      // filter, however, must not restrict a subsequent all-values query.
      for (const item of this.recent) {
        if (item.indices.length<candidates.length && (enabled || !item.enabled) && query.startsWith(item.query))
          candidates=item.indices;
      }
      return candidates.filter(index=>{
        const row=this.rows[index];
        return (!enabled || row.changed) && terms.every(term=>row.text.includes(term));
      });
    }
    updateVisibility(before,after) {
      // The two results have the same source order. Touch only rows that
      // entered or left the result, even when undoing a filter.
      for (let i=0,j=0;i<before.length || j<after.length;) {
        const previous=before[i] ?? Infinity,next=after[j] ?? Infinity;
        if (previous!==next) {
          const row=this.rows[Math.min(previous,next)];
          for (const node of row.nodes) node.hidden=previous<next;
        }
        if (previous<=next) i++;
        if (next<=previous) j++;
      }
    }
  }

  // Refer to the cached local indices and the short list of watch hits.
  // Seeking a value never needs to rescan text or rebuild variable controls.
  class ValueMatches {
    constructor(inspector) {
      this.inspector=inspector;
      const {t,search}=inspector;
      this.root=el('div','studio-value-nav');
      this.root.hidden=true;
      this.reveal=button('◎',()=>this.visit(this.rank ?? 0));
      this.reveal.setAttribute('aria-keyshortcuts','Enter');
      for (const [delta,key,label] of [[-1,'ArrowUp',t('上一项匹配值','Previous matching value')],
        [1,'ArrowDown',t('下一项匹配值','Next matching value')]]) {
        const action=button(delta<0?'↑':'↓',()=>this.move(delta));
        action.title=label+' · '+action.textContent;
        action.setAttribute('aria-label',label);
        action.setAttribute('aria-keyshortcuts',key);
        if (delta===1) this.root.append(this.reveal);
        this.root.append(action);
      }
      const step=event=>{
        if (this.root.hidden || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
            event.isComposing || event.defaultPrevented) return;
        if (event.target===search && event.key==='Enter') {
          event.preventDefault();event.stopPropagation();
          return this.visit(this.rank ?? 0);
        }
        if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault();event.stopPropagation();
        this.move(event.key==='ArrowUp'?-1:1);
      };
      search.addEventListener('keydown',step);
      this.root.addEventListener('keydown',step);
      const seek=this.seek=el('input','studio-value-seek');
      seek.type='range';
      seek.setAttribute('aria-label',t('定位匹配值','Seek matching value'));
      this.preview=el('small','studio-value-preview');
      this.scrubber=el('div','studio-value-scrubber',seek,this.preview);
      this.scrubber.hidden=true;
      attachSeek(this,rank=>{
        this.preview.hidden=rank<0 || rank===this.rank;
        this.describeSeek(rank);
      },rank=>this.visit(rank));
    }
    index(rank) {
      return rank<this.locals.length ? this.locals[rank] : this.watches[rank-this.locals.length];
    }
    label(rank) {
      const index=this.index(rank);
      const {model,rows}=this.inspector;
      return (rank+1)+' / '+this.count+' · '+(rows[index].expression ?? model.variables[index].name);
    }
    describeSeek(rank) {
      const text=rank>=0 && rank<this.count ? this.label(rank) : this.seek.getAttribute('aria-label')+' · '+this.count;
      this.preview.textContent=this.seek.title=text;
      this.seek.setAttribute('aria-valuetext',text);
    }
    syncSeek() {
      this.seeking=false;
      this.preview.hidden=true;
      this.scrubber.hidden=this.root.hidden || this.count<24;
      if (this.scrubber.hidden) return;
      this.seek.min=this.rank===undefined ? 0 : 1;
      this.seek.max=this.count;
      this.seek.value=(this.rank ?? -1)+1;
      this.describeSeek(this.rank);
    }
    select(rank) {
      for (const node of this.row?.nodes || []) node.classList.remove('studio-current-value');
      this.rank=rank;
      this.row=undefined;
      this.syncSeek();
      if (this.root.hidden) return;
      const {t}=this.inspector;
      const target=rank===undefined ? t('定位第一项匹配值','Reveal first matching value') :
        t('定位当前匹配值','Reveal current matching value');
      this.reveal.title=target+' · '+this.label(rank ?? 0)+' · Enter';
      this.reveal.setAttribute('aria-label',this.reveal.title);
      if (rank===undefined) return;
      this.showPosition();
    }
    showPosition() {
      const {rows,matches,broaden}=this.inspector;
      const row=rows[this.index(this.rank)];
      if (this.row!==row) {
        this.row=row;
        for (const node of row.nodes) node.classList.add('studio-current-value');
      }
      const label=(this.rank+1)+' / '+this.count;
      if (broaden.parentNode) {
        broaden.textContent='↶ '+label;
        broaden.setAttribute('aria-label',broaden.title+' · '+label);
      }
      else matches.textContent=label;
    }
    reset() {
      this.root.hidden=true;
      this.select();
      this.result=this.locals=this.watches=this.watchOrder=undefined;
    }
    get selection() {
      return this.result?.picks?.get(this.group);
    }
    restore(saved) {
      if (!this.result) return;
      let rank;
      if (saved?.expression!==undefined) {
        // Late watch results can reorder or remove hits. The old ordinal
        // alone must never transfer a highlight to another expression.
        const index=this.watches.findIndex(i=>this.inspector.rows[i].expression===saved.expression);
        if (index>=0) rank=this.locals.length+index;
      } else if (saved && this.locals[saved.rank]===saved.index) rank=saved.rank;
      if (saved && rank===undefined) this.result.picks?.delete(this.group);
      else if (saved && saved!==this.selection) {
        this.result.picks??=new Map();
        this.result.picks.set(this.group,saved);
      }
      this.select(rank);
    }
    update(result,watches,count) {
      const {group,onlyChanges,rows}=this.inspector;
      if (!result.query || onlyChanges || count<2) return this.reset();
      // Watch values and source indices can change while the same expressions
      // remain visible in the same order. A count alone cannot prove this.
      if (result===this.result && group===this.group && count===this.count &&
          this.watchOrder.every((name,i)=>rows[watches[i]].expression===name)) {
        this.watches=watches;
        if (this.rank!==undefined) this.showPosition();
        return;
      }
      this.result=result;this.group=group;this.count=count;
      this.locals=group==='watches'?[]:result.indices;
      this.watches=watches;
      this.watchOrder=group==='variables'?[]:watches.map(index=>rows[index].expression);
      this.root.hidden=false;
      this.restore(this.selection);
    }
    move(delta) {
      this.visit(((this.rank ?? (delta<0 ? 0 : -1))+delta+this.count)%this.count);
    }
    visitChange(row) {
      if (this.root.hidden) return;
      // Both lists use source order. A local and a watch can have identical
      // names, so only follow the same visible row in the current inspection.
      let low=0,high=this.count;
      while (low<high) {
        const mid=Math.floor((low+high)/2);
        if (this.index(mid)<row.sourceIndex) low=mid+1;
        else high=mid;
      }
      if (low<this.count && this.inspector.rows[this.index(low)]===row) this.visit(low);
    }
    visit(rank) {
      const {panel,tools}=this.inspector;
      if (this.root.hidden || panel.hidden) return;
      this.inspector.endVariableVisit(false);
      this.inspector.endWatchVisit(false);
      // Scrolling away doesn't invalidate this hit. Reuse its live cell and
      // leave the highlight, slider and per-filter position untouched.
      if (rank===this.rank) {
        if (this.seeking) this.syncSeek();
        return revealRow(panel,tools,this.row.nodes.at(-1));
      }
      this.select(rank);
      // The bounded result cache owns one position per group. Store only a
      // local index or a watch expression, never an old control or DAP handle.
      this.result.picks??=new Map();
      this.result.picks.set(this.group,this.rank<this.locals.length ?
        {rank:this.rank,index:this.locals[this.rank]} : {expression:this.row.expression});
      revealRow(panel,tools,this.row.nodes.at(-1));
    }
  }

  // Preview indices while dragging. Only the committed range requests
  // variables, even when the thumb crosses thousands of array elements.
  class ArrayPages {
    constructor(inspector) {
      this.inspector=inspector;
      const {t}=inspector;
      const move=(symbol,title,delta)=>{
        const control=button(symbol,()=>this.visit(Number(this.seek.value)+delta,control));
        control.title=title;control.setAttribute('aria-label',title);
        return control;
      };
      this.previous=move('‹',t('上一组元素','Previous elements'),-1);
      this.next=move('›',t('下一组元素','Next elements'),1);
      this.seek=el('input');
      this.seek.type='range';this.seek.min='0';
      this.seek.setAttribute('aria-label',t('按数组下标翻页','Page by array index'));
      this.seek.onpointerdown=()=>{this.dragView=inspector.model?.viewId;};
      this.seek.oninput=()=>{if (this.page) this.preview();};
      this.seek.onchange=()=>{
        const view=this.dragView;
        this.dragView=undefined;
        if (view!==undefined && view!==inspector.model?.viewId) return this.update(inspector.model);
        this.visit(Number(this.seek.value),this.seek);
      };
      this.seek.onpointercancel=this.seek.onkeydown=()=>{this.dragView=undefined;};
      this.label=button('',()=>this.edit(true),'studio-array-range');
      this.label.title=t('定位数组下标','Jump to array index');
      this.index=el('input');
      this.index.inputMode='numeric';
      this.index.setAttribute('aria-label',this.label.title);
      this.index.oninput=()=>this.validate();
      this.go=button(t('定位','Go'),()=>this.submit());
      const cancel=button(t('取消','Cancel'),()=>this.edit(false));
      this.bounds=el('span');
      this.form=el('div','studio-array-index',this.bounds,this.index,this.go,cancel);
      this.form.hidden=true;
      this.form.onkeydown=event=>{
        if (event.isComposing || !['Escape','Enter'].includes(event.key)) return;
        if (event.key==='Enter' && event.target!==this.index) return;
        event.preventDefault();event.stopPropagation();
        if (event.key==='Escape') this.edit(false);
        else this.submit();
      };
      this.root=el('div','studio-array-pages',this.previous,this.label,this.seek,this.next,this.form);
      this.root.title=t('筛选当前页的元素和监视项','Filter elements on this page and watches');
    }
    edit(open,focus=true) {
      this.form.hidden=!open;
      for (const node of [this.previous,this.label,this.seek,this.next]) node.hidden=open;
      if (open) {
        this.index.value=String(this.page.start);
        this.bounds.textContent='0–'+(this.page.total-1);
        this.index.title=this.label.title+' · '+this.bounds.textContent;
        this.validate();
        this.index.focus({preventScroll:true});
        this.index.select();
      } else if (focus) this.label.focus({preventScroll:true});
    }
    validate() {
      const value=this.index.value.trim();
      const valid=/^\d+$/.test(value) && Number(value)<this.page.total;
      this.index.setAttribute('aria-invalid',String(!valid));
      this.go.disabled=!valid;
      return valid;
    }
    submit() {
      const {model,token,panel}=this.inspector;
      if (this.form.hidden || this.root.hidden || panel.hidden || this.label.disabled || !this.validate()) return;
      const index=Number(this.index.value);
      this.edit(false);
      const page=Math.floor(index/this.page.size);
      if (page*this.page.size===this.page.start) return this.reveal(index);
      this.request={token,frame:model.frameId,ref:model.path.at(-1).ref,index,start:page*this.page.size};
      this.visit(page,this.label);
    }
    clearTarget() {
      this.target?.classList.remove('studio-array-target');
      this.target=undefined;
    }
    reveal(index) {
      const host=this.inspector;
      // Verify the adapter's displayed index rather than trusting row order.
      const offset=host.model.variables.findIndex(row=>row.name===String(index));
      if (offset<0) return;
      host.endVariableVisit(false);
      host.endWatchVisit(false);
      const [term,cell]=host.rows[offset].nodes;
      if (host.values.hidden || term.hidden) host.clearFilters();
      this.clearTarget();
      this.target=term.parentElement;
      this.target.classList.add('studio-array-target');
      const action=this.target.querySelector('button:enabled');
      action?.focus({preventScroll:true});
      revealRow(host.panel,host.tools,cell);
    }
    watchPage(expression,start,returning=false) {
      const {model,token,inputs,panel}=this.inspector;
      if (this.root.hidden || inputs.disabled || panel.hidden || model.editStale || !this.page) return;
      if (!this.form.hidden) this.edit(false,false);
      this.request={token,frame:model.frameId,ref:model.path.at(-1).ref,start,
        expression,returning,origin:this.page.start};
      this.pending=this.label;
      this.inspector.visit(model,'arrayPage',start,true);
    }
    finish() {
      if (!this.request || this.inspector.inputs.disabled) return;
      const request=this.request;
      this.request=undefined;
      if (this.page?.start!==request.start || document.activeElement!==this.label) return;
      if (!request.expression) return this.reveal(request.index);
      const host=this.inspector;
      const entry=host.watched.get(request.expression);
      if (!entry?.link) return;
      if (!request.returning) {
        host.revealVariable(request.expression,entry.link,request.origin);
        return;
      }
      const pin=host.pins.get(request.expression);
      if (entry.item.hidden && pin) return host.revealWatch(request.expression,pin.reveal);
      entry.link.focus({preventScroll:true});
      revealRow(host.panel,host.tools,entry.item);
    }
    visit(page,control) {
      const {model,inputs}=this.inspector;
      if (this.root.hidden || inputs.disabled || !this.page) return;
      const start=page*this.page.size;
      if (start<0 || start>=this.page.total || start===this.page.start) return;
      this.pending=control;
      this.inspector.visit(model,'arrayPage',start);
    }
    preview() {
      const {size,total}=this.page;
      const start=Number(this.seek.value)*size;
      this.label.textContent=start+'–'+Math.min(total-1,start+size-1)+' / '+total;
      this.label.setAttribute('aria-label',this.label.title+' · '+this.label.textContent);
      this.seek.setAttribute('aria-valuetext',this.label.textContent);
    }
    update(model) {
      this.page=model?.path.at(-1)?.page;
      this.root.hidden=!this.page;
      if (this.request && (this.request.token!==this.inspector.token || this.request.frame!==model?.frameId ||
          this.request.ref!==model?.path.at(-1)?.ref || model.error || model.editStale))
        this.pending=this.request=undefined;
      if (!this.page) {
        this.pending=undefined;
        if (!this.form.hidden) this.edit(false,false);
        return;
      }
      const {start,size,total}=this.page;
      const blocked=this.inspector.inputs.disabled || model.editStale;
      if (!this.form.hidden && (blocked || this.view!==model.viewId)) this.edit(false,false);
      this.view=model.viewId;
      this.label.disabled=Boolean(blocked);
      this.previous.disabled=blocked || !start;
      this.next.disabled=blocked || start+size>=total;
      this.seek.disabled=Boolean(blocked);
      this.seek.max=String(Math.floor((total-1)/size));
      this.seek.value=String(start/size);
      this.preview();
      if (blocked || !this.pending) return;
      const focus=this.pending.disabled ? this.seek : this.pending;
      this.pending=undefined;
      if (document.activeElement===document.body || this.root.contains(document.activeElement)) {
        focus.focus({preventScroll:true});
        return true;
      }
    }
  }

  class DebugInspector {
    constructor(t,send) {
      this.t=t;this.send=send;
      this.frameSlot=el('fieldset','studio-inspected-frame');
      this.frameSlot.setAttribute('aria-label',t('检查栈帧','Inspect frame'));
      this.values=el('div','studio-inspector-values');this.watchRows=el('div');
      this.preview=new VariableMemory(this);
      this.watchButtons=new Map();
      this.watched=new Map();
      this.pins=new Map();
      this.pinBar=el('div','studio-pinned-watches');
      this.pinBar.setAttribute('role','group');
      this.pinBar.setAttribute('aria-label',t('已固定的监视','Pinned watches'));
      this.pinBar.addEventListener('wheel',event=>{
        if (event.deltaX || !event.deltaY || event.ctrlKey || event.shiftKey || event.metaKey) return;
        const left=this.pinBar.scrollLeft;
        this.pinBar.scrollLeft+=event.deltaY*(event.deltaMode ? 16 : 1);
        // Let vertical scrolling resume at either edge or when all pins fit.
        if (this.pinBar.scrollLeft!==left) event.preventDefault();
      },{passive:false});
      this.back=button('',()=>this.endWatchVisit(true),'studio-back-variable');
      this.back.setAttribute('aria-keyshortcuts','Escape');
      this.outside=el('small','',t('筛选外','Outside filter'));
      this.watchRows.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing || !this.watchVisit?.item.contains(event.target)) return;
        event.preventDefault();event.stopPropagation();this.endWatchVisit(true);
      });
      this.compareSource=button('',()=>{
        if (this.changes.hidden || this.compareSource.disabled || !this.framePicker?.enabled()) return;
        const {frameId,viewId}=this.model;
        send('comparisonSource',{frameId,viewId},this.thread);
      },'studio-change-source');
      this.changeCount=el('span');
      this.summary=el('span','',this.compareSource,this.changeCount);
      this.summary.setAttribute('role','status');
      this.filter=button(t('仅看变化','Changes only'),()=>this.toggleChanges());
      this.jump=new ChangeNavigator(t);
      this.changes=el('div','studio-step-changes',this.summary,this.filter,this.jump.root);
      this.search=el('input');this.search.type='search';
      this.search.placeholder=t('名称、类型、值，用空格组合','Name, type, value · combine with spaces');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.search.title=t('组合查找名称、类型、前值和现值，如 count int 42',
        'Combine name, type, previous and current values, e.g. count int 42');
      this.matches=el('span');this.matches.setAttribute('role','status');
      this.broaden=button('',()=>{
        if (!this.broaden.isConnected || this.panel.hidden || !this.model) return;
        this.search.value=this.search.value.trimEnd().replace(/\S+$/,'');
        this.applyFilter(this.onlyChanges);
        this.search.focus({preventScroll:true});
        const end=this.search.value.length;
        this.search.setSelectionRange(end,end);
      },'studio-broaden-filter');
      this.clear=button(t('清除筛选','Clear filters'),()=>this.clearFilters());
      this.restore=button(t('↶ 恢复筛选','↶ Restore filters'),()=>this.reapplyFilters());
      this.restore.hidden=true;
      this.search.addEventListener('input',()=>this.applyFilter(this.onlyChanges));
      this.search.addEventListener('keydown',event=>{
        if (event.key==='Escape' && !event.isComposing && !this.clear.hidden) {
          event.preventDefault();event.stopPropagation();this.clearFilters();
        }
      });
      this.valueMatches=new ValueMatches(this);
      const searchBar=el('div','studio-inspector-input',this.search,this.matches,this.clear,this.restore,this.valueMatches.root);
      this.group='all';
      this.groups=el('div','studio-value-groups');
      this.groups.setAttribute('role','group');
      this.groups.setAttribute('aria-label',t('显示范围','Show values'));
      for (const [group,name] of [['all',t('全部','All')],['variables',t('变量','Variables')],['watches',t('监视','Watches')]]) {
        const control=button(name,()=>this.showGroup(group));
        control.dataset.values=group;
        control.append(el('span'));
        this.groups.append(control);
      }
      this.locations=new Map();
      this.trail=el('nav','studio-variable-path');
      this.trail.setAttribute('aria-label',t('变量路径','Variable path'));
      this.follow=button(t('跟随路径','Follow path'),()=>{
        if (this.followRequest) send('followPath',this.followRequest,this.thread);
      },'studio-follow-path');
      this.pathBar=el('div','studio-path-bar',this.trail,this.follow);
      this.followNotice=el('small');this.followNotice.setAttribute('role','status');
      this.watchStatus=el('small','studio-watch-status');this.watchStatus.setAttribute('role','status');
      this.watchStatus.title=t('监视刷新期间仍可切换栈帧或定位源码','You can switch frames or reveal source while watches refresh.');
      this.writeStatus=el('small');this.writeStatus.hidden=true;this.writeStatus.setAttribute('role','status');
      this.filters=el('div','studio-value-tools',searchBar,this.groups,this.valueMatches.scrubber,this.watchStatus,this.changes,this.pathBar,
        this.followNotice,this.writeStatus,this.pinBar);
      this.tools=el('div','studio-inspector-header',this.filters);
      this.watch=el('input');this.watch.placeholder=t('监视表达式','Watch expression');this.watch.setAttribute('aria-label',this.watch.placeholder);
      this.watchForm=el('form','studio-inspector-input',this.watch,el('button','',t('添加监视','Add watch')));
      this.watchForm.addEventListener('submit',e=>{
        e.preventDefault();
        const expression=this.watch.value.trim();
        if (!expression || this.inputs.disabled || this.watchForm.hidden || this.panel.hidden) return;
        if (this.watched.has(expression)) return this.revealWatch(expression,this.watch);
        this.pendingWatch={expression,top:this.panel.scrollTop,focused:true};
        this.watch.value='';
        send('watchAdd',expression);
      });
      this.address=el('input');this.address.placeholder=t('地址（默认 PC）','Address (defaults to PC)');
      this.address.setAttribute('aria-label',this.address.placeholder);
      const at=op=>{
        if (this.address.value && !/^(?:0x[\da-f]+|\d+)$/i.test(this.address.value.trim())) {
          this.address.setCustomValidity(t('请输入十进制或十六进制地址','Enter a decimal or hexadecimal address'));
          this.address.reportValidity();return;
        }
        send(op,this.address.value);
      };
      this.address.oninput=()=>this.address.setCustomValidity('');
      this.memory=button(t('读取内存','Read memory'),()=>at('memory'));
      this.assembly=button(t('反汇编','Disassemble'),()=>at('assembly'));
      this.addressRow=el('div','studio-inspector-input',this.address,this.memory,this.assembly);
      this.listing=el('pre');this.message=el('small');this.message.setAttribute('role','status');
      this.inputs=el('fieldset','studio-inspector-controls',this.values,this.watchForm,this.watchRows,this.addressRow,this.listing);
      this.history=new WatchHistory(this);
      this.panel=el('section','studio-inspector studio-stack-content',this.tools,this.frameSlot,this.inputs,this.message,this.history.root);
      this.panel.addEventListener('focusin',event=>{
        if (!this.watchForm.contains(event.target)) this.pendingWatch=undefined;
        if (!this.editing?.form.contains(event.target)) this.pendingWrite=undefined;
      });
      this.panel.addEventListener('wheel',()=>{this.pendingWatch=this.pendingWrite=undefined;},{passive:true});
      this.values.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing || event.defaultPrevented || event.cancelBubble) return;
        if (this.variableVisit?.row.contains(event.target)) {
          event.preventDefault();event.stopPropagation();this.endVariableVisit(true);
          return;
        }
        if (!this.readback?.cell.contains(event.target)) return;
        event.preventDefault();event.stopPropagation();this.clearReadback(true);
      });
      this.jump.attach(this.panel,this.tools);
    }
    clearFilters() {
      if (this.panel.hidden || this.clear.hidden || !this.localFilters) return;
      const {query,group,changes}=this.currentFilters();
      this.search.value='';
      this.applyFilter(false,'all',{query,group,changes});
      this.search.focus({preventScroll:true});
    }
    reapplyFilters() {
      const saved=this.localFilters?.cleared;
      if (!saved || this.panel.hidden || this.restore.hidden) return;
      this.search.value=saved.query;
      this.applyFilter(saved.changes,saved.group);
      this.search.focus({preventScroll:true});
      this.search.setSelectionRange(saved.query.length,saved.query.length);
    }
    toggleChanges() {
      const selected=this.valueMatches.row;
      const linked=this.localFilters?.linkedChange;
      this.applyFilter(!this.onlyChanges);
      if (this.onlyChanges && selected && this.jump.visible[selected.index]===selected) {
        this.localFilters.linkedChange=true;
        this.jump.select(selected);
        revealRow(this.panel,this.tools,selected.cell);
      } else if (linked && this.jump.current) this.valueMatches.visitChange(this.jump.current);
    }
    applyFilter(changes,group=this.group,cleared) {
      this.pages?.clearTarget();
      const top=this.watchVisit?.top ?? this.variableVisit?.top ?? this.panel.scrollTop;
      this.localFilters?.current?.offsets.set(this.group,top);
      // The last query and its cached offsets must expire together on a new
      // inspection. Never keep the values or their DAP references for undo.
      if (this.localFilters) {
        this.localFilters.cleared=cleared;
        this.localFilters.linkedChange=false;
      }
      this.clearReadback();
      this.group=group;
      this.filterChanges(changes);
      this.panel.scrollTop=this.localFilters.current.offsets.get(group) ?? 0;
    }
    showGroup(group) {
      if (group!==this.group) this.applyFilter(this.onlyChanges,group);
    }
    currentFilters() {
      return {query:this.search.value,changes:this.onlyChanges,group:this.group,top:this.panel.scrollTop};
    }
    restoreFilters(saved) {
      this.search.value=saved?.query || '';
      this.onlyChanges=Boolean(saved?.changes);
      this.group=saved?.group || 'all';
    }
    labelWatch(expression,added) {
      const quick=this.watchButtons.get(expression);
      if (!quick) return;
      quick.textContent=added ? this.t('定位监视','Reveal watch') : this.t('监视','Watch');
      quick.title=quick.textContent+' '+expression;
      quick.setAttribute('aria-label',quick.title);
    }
    labelPin(control,expression) {
      const pinned=this.pins.has(expression);
      control.textContent=pinned ? this.t('已固定','Pinned') : this.t('固定','Pin');
      control.title=(pinned ? this.t('取消固定','Unpin') : this.t('固定到检查栏','Pin above values'))+' '+expression;
      control.setAttribute('aria-label',this.t('固定监视 ','Pin watch ')+expression);
      control.setAttribute('aria-pressed',String(pinned));
    }
    togglePin(row,control) {
      if (!control.isConnected || this.inputs.disabled) return;
      const {expression}=row;
      if (this.pins.has(expression)) return this.unpin(expression);
      const reveal=button('',()=>this.revealWatch(expression,reveal),'studio-pin-reveal');
      const remove=button('×',()=>this.unpin(expression),'studio-unpin');
      remove.title=this.t('取消固定 ','Unpin ')+expression;
      remove.setAttribute('aria-label',remove.title);
      const history=button('',()=>this.history.open(pin),'studio-history-button');
      history.title=this.t('查看连续单步的暂停位置和值','Show stops and values from consecutive steps')+' · '+expression;
      const item=el('div','studio-watch-chip',reveal,history,remove);
      const pin={expression,item,reveal,history,samples:[]};
      this.pins.set(expression,pin);
      this.pinBar.append(item);
      this.refreshPin(expression,row);
      this.pinBar.scrollLeft=this.pinBar.scrollWidth;
      this.labelPin(control,expression);
    }
    unpin(expression) {
      const pin=this.pins.get(expression);
      if (this.history.pin===pin) this.history.close(false);
      const {item,reveal}=pin;
      if (this.watchVisit?.quick===reveal) this.endWatchVisit(true);
      const focused=item.contains(document.activeElement);
      const sibling=item.nextElementSibling || item.previousElementSibling;
      item.remove();
      this.pins.delete(expression);
      if (focused) (sibling?.firstChild || this.search).focus({preventScroll:true});
      const control=this.watched.get(expression)?.item.querySelector('.studio-pin-watch');
      if (control) this.labelPin(control,expression);
    }
    // A pin names an existing watch in this session. Use only the current
    // adapter sample and its verified delta; never carry values across stops.
    refreshPin(expression,row) {
      const pin=this.pins.get(expression);
      this.history.observe(pin,row);
      const {item,reveal}=pin;
      const before=row?.previous;
      const value=this.rowValue(row);
      reveal.disabled=!row || this.inputs.disabled;
      item.classList.toggle('studio-value-change',before!==undefined);
      item.classList.toggle('studio-watch-error',Boolean(row?.error || row?.invalidated));
      // History and availability can change while the displayed value stays
      // the same. Keep the existing code elements and their text selection.
      if (pin.value===value && pin.before===before) return;
      pin.value=value;
      pin.before=before;
      const delta=before===undefined ? value : before+' → '+value;
      reveal.setAttribute('aria-label',this.t('定位监视 ','Reveal watch ')+expression+' = '+delta);
      reveal.replaceChildren(el('code','',expression), ' = ');
      if (before!==undefined) reveal.append(el('code','studio-value-before',before),' → ');
      reveal.append(el('code','',value));
      this.markPin(reveal,this.watchVisit?.quick===reveal);
    }
    markPin(reveal,active) {
      reveal.setAttribute('aria-pressed',String(active));
      reveal.title=active ? this.t('再次点击返回原位置','Click again to return')+' · '+reveal.textContent :
        reveal.getAttribute('aria-label');
    }
    revealVariable(expression,link,returnPage) {
      // The host only supplies a quick watch for a unique evaluateName in
      // this view. Never guess from a display name or evaluate an expression.
      const quick=this.watchButtons.get(expression);
      if (!link.isConnected || !quick?.isConnected || this.inputs.disabled || this.panel.hidden || this.model.editStale) return;
      if (this.watchVisit?.quick===quick) return this.endWatchVisit(true);
      this.endVariableVisit(false);
      const row=quick.closest('.studio-variable-row');
      const [term,cell]=row.children;
      const top=this.panel.scrollTop;
      // A temporary reveal is outside the current result count. Keep the
      // group, search, pin return path and existing rows intact.
      const hidden=cell.hidden;
      const outside=hidden || this.values.hidden ? el('small','studio-readback-outside',this.t('筛选外','Outside filter')) : undefined;
      if (outside) term.append(outside);
      this.values.classList.toggle('studio-watch-origin',this.values.hidden);
      this.values.hidden=false;
      term.hidden=cell.hidden=false;
      row.classList.add('studio-located-variable');
      this.variableVisit={expression,link,quick,row,hidden,outside,top,returnPage};
      quick.textContent=this.t('返回监视','Back to watch');
      quick.title=quick.textContent+' · '+expression+' · Esc';
      quick.setAttribute('aria-label',quick.title);
      quick.setAttribute('aria-keyshortcuts','Escape');
      const target=this.editing?.actions.contains(quick) ? this.editing.value : quick;
      target.focus({preventScroll:true});
      revealRow(this.panel,this.tools,target);
    }
    endVariableVisit(restore) {
      if (!this.variableVisit) return;
      const {expression,link,quick,row,hidden,outside,top,returnPage}=this.variableVisit;
      this.variableVisit=undefined;
      this.values.hidden=this.group==='watches';
      this.values.classList.remove('studio-watch-origin');
      if ((hidden || this.values.hidden) && row.contains(this.preview.cell)) this.preview.close();
      row.classList.remove('studio-located-variable');
      if (hidden) for (const node of row.children) node.hidden=true;
      outside?.remove();
      quick.removeAttribute('aria-keyshortcuts');
      this.labelWatch(expression,this.watched.has(expression));
      if (!restore || !link.isConnected) return;
      if (returnPage!==undefined) return this.pages.watchPage(expression,returnPage,true);
      this.panel.scrollTop=top;
      link.focus({preventScroll:true});
    }
    revealWatch(expression,quick,prior) {
      if (this.variableVisit?.quick===quick) return this.endVariableVisit(true);
      const pinned=quick.classList.contains('studio-pin-reveal');
      // Comparing several pins is one trip away from the original variable.
      const origin=pinned ? this.watchVisit?.top ?? this.variableVisit?.top : undefined;
      this.endVariableVisit(false);
      if (pinned && !prior && this.watchVisit?.quick===quick) return this.endWatchVisit(true);
      this.endWatchVisit(false);
      const item=this.watched.get(expression)?.item;
      if (!item || !quick.isConnected) return;
      this.watchVisit={expression,item,quick,top:prior?.top ?? origin ?? this.panel.scrollTop,hidden:item.hidden};
      if (item.hidden) item.prepend(this.outside);
      item.hidden=false;
      item.classList.add('studio-located-watch');
      if (pinned) {
        this.markPin(quick,true);
        item.prepend(this.back);
      } else item.append(this.back);
      this.back.textContent=quick===this.watch ? this.t('返回输入框','Back to input') :
        pinned ? this.t('返回固定栏','Back to pin') : this.t('返回变量','Back to variable');
      this.back.title=this.back.textContent+' · Esc';
      this.back.setAttribute('aria-label',this.back.textContent+' '+expression);
      if (!prior || prior.focused) {
        this.back.focus({preventScroll:true});
        revealRow(this.panel,this.tools,item);
      }
    }
    endWatchVisit(restore) {
      if (!this.watchVisit) return;
      const {item,quick,top,hidden}=this.watchVisit;
      this.watchVisit=undefined;
      if (quick.classList.contains('studio-pin-reveal')) this.markPin(quick,false);
      this.back.remove();this.outside.remove();
      item.classList.remove('studio-located-watch');
      item.hidden=hidden;
      if (!restore || !quick.isConnected) return;
      this.panel.scrollTop=top;
      quick.focus({preventScroll:true});
      if (quick===this.watch) quick.select();
    }
    locateAddedWatch() {
      const pending=this.pendingWatch;
      if (!pending || this.model.busy) return;
      this.pendingWatch=undefined;
      // The busy fieldset blurs the input. Don't take focus back if the
      // user has already moved on while the adapter evaluated the watch.
      if (this.panel.hidden || this.inputs.disabled || this.watchForm.hidden || this.watch.value ||
          (document.activeElement!==document.body && !this.watchForm.contains(document.activeElement))) return;
      const entry=this.watched.get(pending.expression);
      if (!entry) return;
      if (entry.row.error) this.watch.value=pending.expression;
      this.revealWatch(pending.expression,this.watch,pending);
    }
    visit(model,op,index,cachedOnly=false) {
      const key=this.locationKey;
      if (!this.model || this.model.busy || model.viewId!==this.model.viewId) return;
      if (key) {
        this.locations.delete(key);
        this.locations.set(key,{...this.currentFilters(),
          expanded:op==='expand' ? index : undefined});
        if (this.locations.size>32) this.locations.delete(this.locations.keys().next().value);
      }
      const id={frameId:model.frameId,viewId:model.viewId,index};
      if (cachedOnly) id.cachedOnly=true;
      this.send(op,id,this.thread);
    }
    showPath(model) {
      const {t}=this;
      this.followRequest={frameId:model.frameId,viewId:model.viewId,enabled:!model.following};
      this.follow.disabled=model.busy || !model.following && (!model.canFollow || Boolean(model.error));
      this.follow.setAttribute('aria-pressed',String(Boolean(model.following)));
      this.follow.textContent=model.following ? t('取消跟随','Stop following') : t('跟随路径','Follow path');
      this.follow.title=model.canFollow
        ? t('单步后重开此路径。切换路径会停止跟随','Reopen after stepping. Changing the path stops following.')
        : t('需要当前顶部栈帧和唯一可识别的局部变量路径，最多 4 层',
            'Requires the top frame and a unique local path up to four levels deep.');
      const notices={
        context:t('已停止跟随，单步上下文已改变','Stopped following. The step context changed.'),
        scope:t('已停止跟随，原作用域不可用','Stopped following. The original scope is unavailable.'),
        missing:t('已停止跟随，无法唯一确认原变量路径','Stopped following. The original path could not be verified.'),
        write:t('已停止跟随，调试期间发生写入','Stopped following. A debugger write invalidated this path.')
      };
      this.followNotice.textContent=notices[model.followNotice] || '';
      this.followNotice.hidden=!this.followNotice.textContent;
      this.followView=model.following ? {viewId:model.viewId,path:model.path} : undefined;
      this.trail.replaceChildren();
      this.pathBar.hidden=this.trail.hidden=model.path.length<2;
      if (!this.trail.hidden) {
        for (const [index,item] of model.path.entries()) {
          const current=index===model.path.length-1;
          const part=current ? el('strong','',item.name) : button(item.name,()=>this.visit(model,'parent',index));
          part.title=item.name;
          if (current) {part.setAttribute('aria-current','location');part.tabIndex=-1;}
          else {
            part.setAttribute('aria-label',this.t('返回 ','Back to ')+item.name);
            part.disabled=model.busy;
          }
          if (index) this.trail.append(el('span','','›'));
          this.trail.append(part);
        }
      }
      if (!model.path.length) return;
      const key=JSON.stringify(model.path);
      if (key===this.locationKey) return;
      const initial=!this.locationKey;
      this.locationKey=key;
      this.scopeKey=JSON.stringify([model.path[0]]);
      if (initial) {
        const prior=this.pendingPath;
        this.pendingPath=undefined;
        if (!prior || prior.viewId!==model.followFrom) return;
        // Rebind UI state only after the host verifies the full path. The row
        // to refocus on return can move when a debugger reorders its children.
        for (const [index,level] of prior.levels.entries()) {
          if (level) this.locations.set(JSON.stringify(model.path.slice(0,index+1)),
            {...level,expanded:model.path[index+1].index});
        }
        this.restoreFilters(prior);
        return {top:prior.top,automatic:true};
      }
      const saved=this.locations.get(key);
      this.restoreFilters(saved);
      return saved || {top:0};
    }
    resetPath(reset) {
      if (reset) this.pendingPath=undefined;
      else if (this.followView) {
        const {viewId,path}=this.followView;
        this.pendingPath={viewId,...this.currentFilters(),
          levels:path.slice(1).map((_,i)=>this.locations.get(JSON.stringify(path.slice(0,i+1))))};
      }
      this.followView=this.followRequest=undefined;
      // Until revalidated, fall back to the scope's own filter.
      if (this.locationKey!==this.scopeKey) {
        this.restoreFilters(this.locations.get(this.scopeKey));
      }
      this.locations.clear();
      this.locationKey=this.scopeKey=undefined;
    }
    rowText(row) {
      return [row.name,row.evaluateName,row.type,row.expression,row.value,row.previous,row.error].filter(Boolean).join('\n').toLowerCase();
    }
    indexRow(row,...nodes) {
      const item={nodes,changed:row.previous!==undefined,text:this.rowText(row),expression:row.expression};
      if (item.changed) {
        item.sourceIndex=this.rows.length;
        this.jump.index(item,row);
      }
      this.rows.push(item);
      return item;
    }
    matchesWatch(terms,changed,text) {
      return (!this.onlyChanges || changed) && terms.every(term=>text.includes(term));
    }
    filterRows(start,end,terms,exclude=false) {
      const changed=[],indices=[];
      for (let i=start;i<end;i++) {
        const row=this.rows[i];
        const matches=this.matchesWatch(terms,row.changed,row.text);
        row.matches=matches;
        if (matches) indices.push(i);
        const hidden=exclude || !matches;
        if (row.changed && !hidden) row.index=changed.push(row)-1;
        for (const node of row.nodes) if (node.hidden!==hidden) node.hidden=hidden;
      }
      this.watchFilter={terms,count:indices.length};
      return {count:indices.length,changed,indices};
    }
    updateCounts(variables,watches) {
      const counts={all:variables+watches,variables,watches};
      for (const control of this.groups.children) {
        const count=' '+counts[control.dataset.values];
        if (control.lastChild.textContent!==count) control.lastChild.textContent=count;
      }
    }
    updateGroups(locals,watches,terms) {
      const groups={
        all:{count:locals.count+watches.count,total:this.rows.length,changes:this.variableChanges+this.watchChanges},
        variables:{count:locals.count,total:this.model.variables.length,changes:this.variableChanges},
        watches:{count:watches.count,total:this.watched.size,changes:this.watchChanges}
      };
      this.updateCounts(locals.count,watches.count);
      for (const control of this.groups.children)
        control.setAttribute('aria-pressed',String(control.dataset.values===this.group));
      const {count,total,changes}=groups[this.group];
      const line=this.model.previousLine,frames=this.baseDepth!==undefined;
      const pending=this.group!=='variables' && !this.watchStatus.hidden;
      const available=this.group==='watches' && pending ? false : groups.all.changes;
      this.changes.hidden=frames ? this.group==='watches' : line===undefined || !(available || this.onlyChanges);
      if (!this.changes.hidden) {
        const frame=this.framePicker?.frames[this.baseDepth ?? 0];
        const source=this.compareSource;
        source.disabled=this.frameSlot.disabled || Boolean(this.model.error) || !hasFrameSource(frame);
        source.textContent=frames ? this.t('对照 #','vs #')+this.baseDepth : this.t('上一步 L','Previous step L')+line;
        source.title=frames ? this.t('定位对照帧源码','Reveal comparison frame source')+' #'+this.baseDepth :
          this.t('定位上一步源码','Reveal previous step source')+' L'+line;
        source.setAttribute('aria-label',source.title);
        this.changeCount.textContent=frames ? ' · '+changes+this.t(' 项差异',changes===1?' difference':' differences') :
          pending ? '' : ' · '+changes+this.t(' 项变化',' changed');
      }
      this.values.hidden=this.group==='watches' && !this.variableVisit;
      this.watchForm.hidden=this.group==='variables';
      this.clear.hidden=!this.onlyChanges && !this.search.value && this.group==='all';
      this.restore.hidden=!this.clear.hidden || !this.localFilters.cleared;
      const summary=!count && (this.onlyChanges || this.search.value.trim()) ?
        this.t('无匹配项','No matches') : count+' / '+total;
      if (terms.length<2) this.matches.textContent=summary;
      else {
        const control=this.broaden;
        control.textContent='↶ '+summary;
        control.title=this.t('移除最后一个筛选词','Remove last filter term')+' · '+terms.at(-1);
        control.setAttribute('aria-label',control.title+' · '+summary);
        if (!control.parentNode) this.matches.replaceChildren(control);
      }
      this.valueMatches.update(locals,watches.indices,count);
    }
    filterChanges(enabled,refocus=false,keepVariable=false) {
      if (!keepVariable) this.endVariableVisit(false);
      this.endWatchVisit(false);
      if (this.baseDepth!==undefined && this.group==='watches') enabled=false;
      this.onlyChanges=enabled;
      this.filter.setAttribute('aria-pressed',String(enabled));
      const query=this.search.value.trim();
      const terms=query ? query.split(/\s+/) : [];
      const lower=terms.map(term=>term.toLowerCase());
      const size=this.model.variables.length;
      this.localFilters??=new LocalFilters(this.rows,size);
      const locals=this.localFilters.match(lower,enabled);
      const watches=this.filterRows(size,this.rows.length,lower,this.group==='variables');
      this.updateGroups(locals,watches,terms);
      if (this.values.hidden || this.preview.cell?.hidden) this.preview.close();
      this.jump.update(this.group==='watches' ? null : locals.changed,watches.changed,refocus);
    }
    rowValue(row) {
      return row?.invalidated ? this.t('值已失效','Value invalidated') : row?.error ?? row?.value ?? '…';
    }
    display(row,link) {
      const value=this.rowValue(row);
      const prefix=row.expression===undefined ? [] : [link || row.expression,' = '];
      if (row.previous===undefined) return el('code','',...prefix,value);
      if (this.baseDepth!==undefined && !prefix.length) {
        const pair=el('code','studio-value-pair studio-frame-pair',
          el('span','',el('small','','#'+this.baseDepth),' ',row.previous),
          el('strong','',el('small','','#'+this.framePicker.index),' ',value));
        pair.setAttribute('aria-label',row.name+' · '+pair.firstChild.textContent+' · '+pair.lastChild.textContent);
        return pair;
      }
      const before=el('span','studio-value-before',row.previous);
      before.title=this.t('上一步','Previous step');
      const after=el('strong','',value);
      after.title=this.t('当前值','Current value');
      const pair=el('code','studio-value-pair',...prefix,before,' → ',after);
      const label=prefix.length ? row.expression+' = ' : row.name+' ';
      pair.setAttribute('aria-label',label+this.t('上一步 ','Previous step ')+row.previous+
        this.t('，当前值 ', ', current value ')+value);
      return pair;
    }
    showWatchProgress() {
      const model=this.model;
      this.watchStatus.hidden=!model?.busy || model.watchProgress===undefined;
      this.watchStatus.textContent=this.watchStatus.hidden ? '' :
        this.t('读取监视 ','Reading watches ')+model.watchProgress+'/'+model.watches.length;
    }
    updateWatches({token,sessionId,threadId,watchBatch}) {
      const {model}=this,{frameId,viewId,done,updates}=watchBatch;
      if (this.token!==token || this.session!==sessionId || this.thread!==threadId || !model?.busy ||
          model.frameId!==frameId || model.viewId!==viewId || !(done>model.watchProgress)) return;
      // Keep the value table, focus and pins in place while the slower
      // watches are pending. Only the completed stop updates history.
      const filter=this.watchFilter;
      let changed=false;
      for (const {index,row} of updates) {
        if (model.watches[index]?.expression!==row.expression) continue;
        model.watches[index]=row;
        const entry=this.watched.get(row.expression);
        entry.row=row;
        entry.item.querySelector('code').replaceChildren(entry.link || row.expression,' = '+this.rowValue(row));
        const item=this.rows[model.variables.length+index];
        const text=this.rowText(row);
        item.text=text;
        const matches=this.matchesWatch(filter.terms,item.changed,text);
        if (matches!==item.matches) {
          changed=true;
          filter.count+=matches ? 1 : -1;
          item.matches=matches;
        }
        if (this.pins.has(row.expression)) this.refreshPin(row.expression,row);
      }
      model.watchProgress=done;
      this.showWatchProgress();
      // Never cancel a drag through locals just because a watch resolved.
      // In a mixed list a changed membership can shift ranks even when
      // the total stays the same, so invalidate that preview as before.
      if (!changed) return;
      if (this.group==='variables') this.updateCounts(this.localFilters.current.count,filter.count);
      else this.filterChanges(this.onlyChanges);
    }
    update(state,trusted,preview=false,stackSearch) {
      const {t,send}=this, model=state.inspection, caps=state.capabilities || {};
      const thread=state.thread?.id;
      const frames=state.frames || [];
      const hasFrames=trusted && state.paused && model && frames.length && Number.isSafeInteger(thread);
      if (this.framePicker && (!hasFrames || state.token!==this.token || state.sessionId!==this.session ||
          thread!==this.thread || frames.length<this.framePicker.options.length)) {
        this.framePicker=undefined;
        this.frameSlot.replaceChildren();
      }
      if (!trusted || !state.active || state.sessionId!==this.session) {
        this.pins.clear();
        this.pinBar.replaceChildren();
      }
      const changedFrame=state.token===this.token && this.frameId!==undefined && model && model.frameId!==this.frameId;
      let returning;
      if (changedFrame && this.framePicker) {
        // Match the host's exact cached view, not a possibly reused frame ID.
        const saved=this.framePicker.saved;
        if (saved && model.restoredViewId===saved.viewId) returning=saved;
        this.framePicker.saved=model.back && model.back.viewId===this.model.viewId ?
          {viewId:model.back.viewId,...this.currentFilters(),selection:this.valueMatches.selection,
            locations:new Map(this.locations)} : undefined;
      }
      // An async inspection first sends an empty, busy model. Carry the
      // differences filter only when that exact frame becomes the baseline.
      if (!this.framePicker) this.pendingBase=undefined;
      else if (changedFrame) this.pendingBase=this.onlyChanges && this.baseDepth!==undefined ? this.frameId : undefined;
      const leavingCaller=state.token!==this.token && this.inspectingCaller;
      const reset=!trusted || !state.active || state.sessionId!==this.session || (state.paused && this.panel.hidden && !preview) || leavingCaller ||
        changedFrame || (thread!==undefined && thread!==this.thread);
      if (reset) {
        this.history.close(false);
        for (const pin of this.pins.values()) pin.samples.length=0;
      }
      this.unreadable=model?.watchStep?.unreadable.length ?
        new Set(model.watchStep.unreadable.map(index=>model.watches[index].expression)) : undefined;
      // The host changes viewId whenever the variable rows or path change.
      // Watches can arrive later or be edited without replacing that table.
      const sameView=!reset && state.token===this.token && model?.viewId!==undefined &&
        model.viewId===this.model?.viewId && this.editable===caps.supportsSetVariable &&
        this.readable===caps.supportsReadMemoryRequest;
      const reuse=sameView && model.previousLine===this.model.previousLine &&
        model.comparedFrameId===this.model.comparedFrameId &&
        model.followFrom===this.model.followFrom;
      const draft=sameView && this.editing;
      if (reset || !state.paused || state.token!==this.token || state.stopping || this.panel.hidden ||
          (!sameView && model?.writeResult?.from!==this.pendingWrite?.from)) this.pendingWrite=undefined;
      const visit=reuse && this.watchVisit;
      if (!reuse || model.busy || state.stopping) this.preview.close();
      if (visit) visit.focused=visit.item.contains(document.activeElement);
      if (!reuse) {
        this.pendingWatch=undefined;
        this.pages?.clearTarget();
        this.endVariableVisit(false);
        this.clearReadback();
        this.editing=undefined;
        this.jump.reset();
        this.valueMatches.reset();
        this.endWatchVisit(false);
        this.localFilters=undefined;
        this.watchFilter=undefined;
        this.rows=[];
        this.values.replaceChildren();this.watchRows.replaceChildren();
        this.watchButtons.clear();this.watched.clear();
      } else this.rows.length=model.variables.length;
      this.model=model;
      this.showWatchProgress();
      this.editable=caps.supportsSetVariable;
      this.readable=caps.supportsReadMemoryRequest;
      const refocus=this.jump.current?.cell===document.activeElement;
      if (reset || !model || state.token!==this.token) this.resetPath(reset);
      if (reset) this.restoreFilters();
      this.inspectingCaller=Boolean(model && state.frame && model.frameId!==state.frame.id);
      this.sourcePath=state.frame?.path || '';
      this.token=state.token;this.frameId=model?.frameId;
      this.session=state.sessionId;
      if (thread!==undefined) this.thread=thread;
      this.filters.hidden=!model || !trusted;
      // The stack and locals already belong to the confirmed stop while
      // watches refresh. Keep mutations locked in their own fieldset.
      this.frameSlot.disabled=!hasFrames || state.stopping || (model.busy && model.watchProgress===undefined);
      this.inputs.disabled=!trusted || !model || model.busy || state.stopping;
      if (!this.pages && model?.path.at(-1)?.page) {
        this.pages=new ArrayPages(this);
        this.pathBar.after(this.pages.root);
      }
      const pageFocus=this.pages?.update(model);
      this.changes.hidden=true;
      this.memory.hidden=!caps.supportsReadMemoryRequest;this.assembly.hidden=!caps.supportsDisassembleRequest;
      this.addressRow.hidden=this.memory.hidden && this.assembly.hidden;
      this.listing.textContent=(model?.listing || []).join('\n');this.listing.hidden=!this.listing.textContent;
      this.message.textContent=model?.error || (model?.busy ? t('正在读取…','Reading…') :
        model?.unreadableBytes ? t('无法读取的字节数','Unreadable bytes')+' · '+model.unreadableBytes : '');
      if (!model) {
        for (const expression of this.pins.keys()) this.refreshPin(expression);
        this.history.render();
        this.trail.replaceChildren();
        if (!this.panel.hidden && state.frame && this.waiting!==state.token) {
          this.waiting=state.token;send('inspect');
        }
        return;
      }
      let restore=this.showPath(model);
      if (returning) {
        this.locations=returning.locations;
        this.restoreFilters(returning);
        restore={top:returning.top,automatic:true};
      }
      if (hasFrames) {
        this.framePicker??=new FramePicker(this,thread);
        this.framePicker.update(frames,model.frameId,stackSearch);
        this.framePicker.returnTarget(model.back);
      }
      if (!reuse) {
        this.baseDepth=this.framePicker?.byId.get(model.comparedFrameId)?.index;
        this.jump.setMode(this.baseDepth!==undefined);
        this.filter.textContent=this.baseDepth!==undefined ? t('仅看差异','Differences only') : t('仅看变化','Changes only');
        this.variableChanges=this.renderVariables(model);
      }
      this.watchChanges=this.renderWatches(model.watches);
      if (this.baseDepth!==undefined && model.comparedFrameId===this.pendingBase) this.onlyChanges=true;
      if (!model.busy || this.baseDepth!==undefined) this.pendingBase=undefined;
      if (model.previousLine===undefined && this.baseDepth===undefined) this.onlyChanges=false;
      this.filters.hidden=!trusted || (!this.rows.length && model.busy && !model.writeResult);
      const origin=this.variableVisit;
      const keepVariable=origin && !this.inputs.disabled && !model.editStale &&
        this.watched.get(origin.expression)?.link===origin.link;
      this.filterChanges(Boolean(this.onlyChanges),refocus,keepVariable);
      if (returning?.selection) this.valueMatches.restore(returning.selection);
      if (draft && !reuse) {
        // A failed write may drop a frame comparison while keeping the
        // same variable handles. Retain the input only for this exact view.
        const cell=this.rows[draft.index]?.nodes[1];
        const edit=cell?.querySelector('.studio-edit-variable');
        if (edit) this.beginEdit(draft.index,edit,draft);
      }
      this.updateEdit(model);
      this.showReadback(model);
      if (visit) this.revealWatch(visit.expression,visit.quick,visit);
      this.history.render();
      this.locateAddedWatch();
      if (restore) {
        this.panel.scrollTop=restore.top;
        this.trail.scrollLeft=this.trail.scrollWidth;
        this.pages?.finish();
        if (restore.automatic || pageFocus) return;
        const expanded=this.rows[restore.expanded]?.nodes[0].querySelector('button');
        const focus=expanded || this.trail.querySelector('[aria-current]') || this.values.querySelector('[aria-pressed=true]');
        focus?.focus({preventScroll:true});
      }
    }
    clearReadback(restore=false) {
      this.writeStatus.hidden=true;
      if (!this.readback) return;
      const {term,cell,hidden,note,back,outside,top}=this.readback;
      this.readback=undefined;
      note.remove();back?.remove();outside?.remove();
      for (const node of [term,cell]) {
        node.classList.remove('studio-readback');
        node.hidden=hidden;
      }
      cell.removeAttribute('tabindex');
      if (restore) {
        if (hidden) this.panel.scrollTop=top;
        (hidden ? this.search : cell.querySelector('.studio-edit-variable') || this.search).focus({preventScroll:true});
      }
    }
    showReadback(model) {
      const pending=this.pendingWrite;
      if (!pending) return;
      const result=model.writeResult;
      // The acknowledgement clears stale values first. The variable table
      // can arrive before any watches, so locate the row on that first read.
      if (model.busy && result?.index===undefined) return;
      this.pendingWrite=undefined;
      if (result?.from!==pending.from || this.values.hidden ||
          (document.activeElement!==document.body && !this.editing?.form.contains(document.activeElement))) return;
      const row=model.variables[result.index];
      if (row?.name!==pending.name) {
        this.writeStatus.textContent=this.t('写入已提交，无法确认读回值','Write accepted. Readback unavailable.');
        this.writeStatus.hidden=false;
        return;
      }
      const [term,cell]=this.rows[result.index].nodes;
      const hidden=cell.hidden;
      const text=this.t('写后读回','Read back')+' · '+this.t('原值 ','Was ')+pending.before;
      const note=el('small','studio-readback-label',text);
      note.title=text;
      cell.firstElementChild.after(note);
      let back,outside;
      if (hidden) {
        back=button(this.t('返回筛选','Back to results'),()=>{
          if (this.readback?.cell===cell) this.clearReadback(true);
        },'studio-back-variable');
        back.setAttribute('aria-keyshortcuts','Escape');
        outside=el('small','studio-readback-outside',this.t('筛选外','Outside filter'));
        term.append(outside);
        cell.append(back);
      }
      this.readback={term,cell,hidden,note,back,outside,top:pending.top};
      for (const node of [term,cell]) {
        node.classList.add('studio-readback');
        node.hidden=false;
      }
      cell.tabIndex=-1;
      cell.focus({preventScroll:true});
      revealRow(this.panel,this.tools,cell);
    }
    cancelEdit(restore=true) {
      if (!this.editing) return;
      const {actions,edit,form,top,error}=this.editing;
      this.editing=undefined;
      form.remove();
      this.pendingWrite=undefined;
      actions.hidden=false;
      if (this.model.editStale) this.message.textContent=error.textContent;
      if (restore) {
        this.panel.scrollTop=top;
        edit.focus({preventScroll:true});
      }
    }
    beginEdit(index,edit,prior) {
      const {model,t}=this,row=model.variables[index];
      if (!edit.isConnected || (!prior && (this.inputs.disabled || model.editStale))) return;
      this.preview.close();
      this.cancelEdit(false);
      const actions=edit.parentElement,cell=actions.parentElement;
      const value=el('input');value.value=prior?.value.value ?? row.value;
      value.setAttribute('aria-label',row.name);
      const save=el('button','',t('设置','Set'));
      const cancel=button(t('取消','Cancel'),()=>{
        if (this.editing===draft) this.cancelEdit();
      });
      cancel.setAttribute('aria-keyshortcuts','Escape');
      const error=el('small');error.hidden=true;error.setAttribute('role','alert');
      const form=el('form','studio-inspector-input studio-edit-value',value,save,cancel,error);
      const draft={index,actions,edit,form,value,save,error,top:prior?.top ?? this.panel.scrollTop,
        pending:prior?.pending};
      this.editing=draft;
      actions.hidden=true;
      cell.append(form);
      form.onkeydown=event=>{
        if (this.editing!==draft || event.key!=='Escape' || event.isComposing) return;
        event.preventDefault();event.stopPropagation();this.cancelEdit();
      };
      value.oninput=()=>{save.disabled=draft.pending || !value.value.trim();error.hidden=true;};
      form.onsubmit=event=>{
        event.preventDefault();
        if (this.editing!==draft || !form.isConnected || this.inputs.disabled ||
            this.model.editStale || draft.pending || !value.value.trim()) return;
        if (value.value===row.value) return this.cancelEdit();
        draft.pending=true;
        this.pendingWrite={from:model.viewId,name:row.name,before:row.value,top:draft.top};
        save.disabled=true;
        error.hidden=true;
        this.send('setValue',{frameId:model.frameId,viewId:model.viewId,ref:model.path.at(-1).ref,
          index,name:row.name,value:value.value},this.thread);
      };
      if (prior) return;
      value.focus({preventScroll:true});value.select();
      revealRow(this.panel,this.tools,form);
    }
    updateEdit(model) {
      const draft=this.editing;
      if (model.editStale) {
        this.message.textContent=this.t('值已失效，请重新打开检查状态','Values changed. Reopen Inspect state.');
        for (const edit of this.values.querySelectorAll('.studio-edit-variable')) edit.disabled=true;
      }
      if (!draft?.pending || model.busy) return;
      draft.pending=false;
      draft.save.disabled=Boolean(model.editStale);
      draft.value.readOnly=Boolean(model.editStale);
      if (!model.error && !model.editStale) return;
      draft.error.textContent=this.message.textContent;
      draft.error.hidden=false;
      this.message.textContent='';
      if (!draft.form.closest('[hidden]') &&
          (document.activeElement===document.body || draft.form.contains(document.activeElement))) {
        draft.value.focus({preventScroll:true});
        revealRow(this.panel,this.tools,draft.form);
      }
    }
    renderVariables(model) {
      const {t,send,thread}=this;
      const scopes=el('div','studio-inspector-scopes');
      scopes.hidden=model.path.length>1 && model.scopes.length===1;
      for (const [index,item] of model.scopes.entries()) {
        const control=button(item.name,()=>this.visit(model,'scope',index));
        control.setAttribute('aria-pressed',String(model.path[0]?.ref===item.variablesReference));scopes.append(control);
      }
      this.values.append(scopes);
      const table=el('dl','studio-debug-values');
      const blocked=new Set(model.blockedEdits);
      let changed=0;
      for (const [index,row] of model.variables.entries()) {
        const name=row.variablesReference>0 ? button('▸ '+row.name,()=>this.visit(model,'expand',index)) : row.name;
        const style=row.previous===undefined ? '' : 'studio-value-change';
        if (style) changed++;
        const cell=el('dd',style,this.display(row));
        const actions=el('div','studio-variable-actions');
        if (this.readable && typeof row.memoryReference==='string' && row.memoryReference)
          actions.append(this.preview.control(index,row.name));
        const expression=model.watchCandidates?.[index];
        if (expression) {
          const quick=button('',()=>{
            if (!quick.isConnected) return;
            if (this.watched.has(expression)) return this.revealWatch(expression,quick);
            send('watchVariable',{frameId:model.frameId,ref:model.path.at(-1).ref,index,expression},thread);
          },'studio-watch-variable');
          this.watchButtons.set(expression,quick);
          this.labelWatch(expression,false);
          actions.append(quick);
        }
        if (this.editable && !blocked.has(index)) {
          const edit=button(t('编辑','Edit'),()=>this.beginEdit(index,edit),'studio-edit-variable');
          actions.append(edit);
        }
        if (actions.childElementCount) cell.append(actions);
        const term=el('dt',style,name);
        this.indexRow(row,term,cell);
        table.append(el('div','studio-variable-row',term,cell));
      }
      this.values.append(table);
      return changed;
    }
    watchEntry(row,page) {
      const {t,send}=this;
      const {expression}=row,entry={row,page};
      const pin=button('',()=>{
        if (pin.isConnected) this.togglePin(entry.row,pin);
      },'studio-pin-watch');
      this.labelPin(pin,expression);
      const actions=el('div','studio-variable-actions',
        button(t('移除','Remove'),()=>{
          if (!entry.item.isConnected || this.inputs.disabled) return;
          if (this.watchVisit?.item===entry.item) this.endWatchVisit(true);
          send('watchRemove',expression);
        }),pin);
      const local=this.watchButtons.has(expression);
      if (local || Number.isSafeInteger(page)) {
        const link=button(expression,event=>{
          event.stopPropagation();
          if (!link.isConnected) return;
          if (local) this.revealVariable(expression,link);
          else this.pages.watchPage(expression,page);
        },'studio-watch-link');
        link.title=(local ? t('定位已加载的变量 ','Reveal loaded variable ') :
          t('定位已缓存的数组元素 ','Reveal cached array element '))+expression;
        link.setAttribute('aria-label',link.title);
        entry.link=link;
      }
      entry.item=el('div','studio-watch-row',this.display(row,entry.link),actions);
      if (row.previous!==undefined) entry.item.classList.add('studio-value-change');
      return entry;
    }
    renderWatches(watches) {
      const watched=new Map();
      let changed=0;
      for (const [index,row] of watches.entries()) {
        const page=this.model.watchPages?.[index];
        const existing=this.watched.get(row.expression),old=existing?.row;
        const unchanged=old && existing.page===page && old.value===row.value && old.previous===row.previous &&
          old.invalidated===row.invalidated && old.error===row.error;
        const entry=unchanged ? existing : this.watchEntry(row,page);
        if (entry.link) entry.link.disabled=Boolean(this.model.editStale);
        if (this.pins.has(row.expression)) this.refreshPin(row.expression,row);
        if (!existing) this.labelWatch(row.expression,true);
        watched.set(row.expression,entry);
        if (row.previous!==undefined) changed++;
        // A completed batch already updated the search text in this row.
        // Keep the index with its live DOM entry, including across reorders.
        if (unchanged) {
          if (entry.index.changed) entry.index.sourceIndex=this.rows.length;
          this.rows.push(entry.index);
        } else entry.index=this.indexRow(row,entry.item);
      }
      for (const expression of this.pins.keys()) {
        if (watched.has(expression)) continue;
        if (this.model.busy) this.refreshPin(expression);
        else this.unpin(expression);
      }
      // Remove stale rows first so deleting a watch never moves its
      // unchanged siblings (including a focused pin or selected text).
      for (const [name,entry] of this.watched) {
        if (!watched.has(name)) this.labelWatch(name,false);
        if (watched.get(name)!==entry) entry.item.remove();
      }
      let next=this.watchRows.firstElementChild;
      for (const {item} of watched.values()) {
        if (item===next) next=next.nextElementSibling;
        else this.watchRows.insertBefore(item,next);
      }
      this.watched=watched;
      return changed;
    }
  }

  class DebugControls {
    constructor(t,send) {
      this.t=t;this.send=send;this.state={};this.trusted=false;
      this.start=button(t('启动调试','Start debugging'),()=>this.dispatch('start',this.profile),'studio-debug-start');
      this.start.dataset.command='debug';
      const labels={continue:t('继续','Continue'),pause:t('暂停','Pause'),next:t('逐过程','Step over'),
        stepIn:t('步入','Step into'),stepOut:t('跳出','Step out'),frame:t('定位暂停处','Reveal pause location'),stop:t('停止','Stop')};
      this.buttons={};
      for(const [op,label] of Object.entries(labels)){
        const item=button(label,()=>this.dispatch(op));item.dataset.debug=op;
        this.buttons[op]=item;
      }
      this.sessionSlot=el('span','studio-sessions');this.label=el('span','studio-debug-state');
      this.label.setAttribute('role','status');
      this.steps=command_group(t('单步','Stepping'),this.buttons.next,this.buttons.stepIn,this.buttons.stepOut,this.buttons.frame);
      this.stack=new RuntimeStack(t,(...args)=>this.dispatch(...args),()=>this.close_panel(),
        (id,control)=>this.inspectCaller(id,control));
      this.inspector=new DebugInspector(t,(...args)=>this.dispatch(...args));
      this.backToStack=button(t('‹ 返回调用栈','‹ Back to stack'),()=>this.set_panel('stack'),'studio-back-stack');
      this.backToStack.title=this.backToStack.textContent+' · Esc';
      this.backToStack.setAttribute('aria-keyshortcuts','Escape');
      this.inspector.tools.prepend(this.backToStack);
      this.backToInspector=button('',()=>this.resumeInspection(),'studio-back-inspector');
      this.backToInspector.setAttribute('aria-keyshortcuts','Escape');
      this.stack.tools.prepend(this.backToInspector);
      this.panelButtons={};
      this.panels=el('div','studio-debug-panels',this.stack.panel,this.inspector.panel);
      for (const [key,name] of [['stack',t('调用栈','Call stack')],['inspector',t('检查状态','Inspect state')]]) {
        const panel=this[key].panel;
        panel.id='studio-debug-'+key;panel.setAttribute('aria-label',name);
        const toggle=button(name,()=>this.togglePanel(key));
        toggle.dataset.debugPanel=key;toggle.setAttribute('aria-controls',panel.id);
        this.panelButtons[key]=toggle;
      }
      this.panels.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing) return;
        event.preventDefault();
        if (this.preview) this.resumeInspection();
        else if (this.returnFrame) this.set_panel('stack');
        else this.close_panel();
      });
      this.root=el('div','studio-debug',this.sessionSlot,this.label,this.start,this.buttons.continue,this.buttons.pause,this.buttons.stop,
        this.steps,...Object.values(this.panelButtons));
      this.update({});
    }
    // The toolbar opens the current frame in context. "Back to stack" still
    // returns to the original search result, even after several frame hops.
    togglePanel(key) {
      if (this.preview) {
        if (key==='inspector') return this.resumeInspection();
        return this.close_panel();
      }
      const picker=this.inspector.framePicker;
      if (key!=='stack' || this.openPanel!=='inspector' || !picker?.canPreviewStack())
        return this.set_panel(this.openPanel===key?undefined:key);
      this.preview={length:picker.options.length,frameId:this.inspector.frameId,depth:picker.index,
        query:this.stack.search.value,expanded:this.stack.expanded,top:this.inspector.panel.scrollTop};
      this.labelPreviewReturn();
      this.stack.search.value='';
      this.stack.expanded=false;
      this.render_panels();
      this.stack.update(this.state,this.trusted);
      this.stack.locate(picker.index);
    }
    labelPreviewReturn() {
      const label=this.inspector.history.root.hidden ? this.t('‹ 返回检查 #','‹ Back to inspection #')+this.preview.depth :
        this.t('‹ 返回监视历史','‹ Back to watch history');
      if (this.backToInspector.textContent===label) return;
      this.backToInspector.textContent=label;
      this.backToInspector.title=label+' · Esc';
    }
    endPreview() {
      if (!this.preview) return;
      this.stack.search.value=this.preview.query;
      if (this.stack.expanded!==this.preview.expanded) this.stack.filtered=undefined;
      this.stack.expanded=this.preview.expanded;
      this.stack.clearLocation();
      this.preview=undefined;
    }
    resumeInspection(id) {
      const preview=this.preview;
      if (!preview) return;
      this.endPreview();
      this.render_panels();
      const change=id!==undefined && id!==preview.frameId;
      this.inspector.panel.scrollTop=change ? 0 : preview.top;
      const {history}=this.inspector;
      const focus=change || history.root.hidden ? this.panelButtons.stack :
        history.root.querySelector('[aria-current]') || history.back;
      focus.focus({preventScroll:true});
      if (change) this.dispatch('inspect',id,this.state.thread.id);
    }
    close_panel() {
      this.panelButtons[this.preview?'stack':this.openPanel]?.focus();this.set_panel(undefined);
    }
    inspectCaller(id,control) {
      if (this.preview) return this.resumeInspection(id);
      this.returnFrame={control,scroll:this.stack.panel.scrollTop,anchor:this.stack.selected};
      // The stack preview may change the query. Store only the original
      // absolute depths and their ordinals for the lifetime of this visit.
      const {items}=this.stack.filtered;
      if (items?.length>1 && items.length<this.stack.rows.length) {
        const depths=items.map(row=>row.node.value);
        this.returnFrame.search={query:this.stack.search.value.trim(),depths,ranks:new Map(depths.map((i,rank)=>[i,rank]))};
      }
      this.set_panel('inspector',id);
      this.inspector.panel.scrollTop=0;
      this.backToStack.focus({preventScroll:true});
    }
    set_panel(key,frameId) {
      this.endPreview();
      const previous=this.openPanel;
      const target=this.returnFrame;
      if (key!=='inspector') this.returnFrame=undefined;
      this.openPanel=key;
      this.render_panels();
      if (key==='inspector') {
        this.inspector.waiting=this.state.token;
        this.dispatch('inspect',frameId,this.state.thread?.id);
      } else if (previous==='inspector') this.dispatch('inspectClose');
      if (key==='stack') {
        this.stack.update(this.state,this.trusted);
        if (target?.control.isConnected) {
          this.stack.panel.scrollTop=target.scroll;
          target.control.focus({preventScroll:true});
          if (this.stack.filtered.items) {
            const row=this.stack.rows[target.control.closest('li').value];
            this.stack.select(row.rank===undefined ? target.anchor : row);
          }
          // A split may have changed width while the inspector was open.
          const rect=target.control.getBoundingClientRect();
          if (rect.top<this.stack.tools.getBoundingClientRect().bottom || rect.bottom>this.stack.panel.getBoundingClientRect().bottom)
            revealRow(this.stack.panel,this.stack.tools,target.control);
        }
      }
    }
    render_panels() {
      this.backToStack.hidden=!this.returnFrame;
      this.backToInspector.hidden=!this.preview;
      const visible=this.preview ? 'stack' : this.openPanel;
      for (const [key,toggle] of Object.entries(this.panelButtons)) {
        const open=Boolean(this.state.paused && visible===key);
        toggle.hidden=!this.state.paused;toggle.setAttribute('aria-expanded',String(open));
        this[key].panel.hidden=!open;
      }
      this.panels.hidden=!this.openPanel || !this.state.paused;
    }
    dispatch(op,id,threadId) {
      if (op==='thread' && this.preview) this.set_panel('stack');
      if(this.trusted) this.send('debug',{op,token:this.state.token,sessionId:this.state.sessionId,launchId:this.state.launchId,id,threadId});
    }
    trust(value){if(this.trusted!==value){this.trusted=value;this.update(this.state);}}
    update(state){
      if (state.memoryPreview) {
        if (this.trusted && this.state.paused && !this.state.stopping) this.inspector.preview.update(state);
        return;
      }
      if (state.watchBatch) {
        if (this.trusted && this.state.paused && !this.state.stopping) this.inspector.updateWatches(state);
        return;
      }
      if (this.preview && (!state.paused || state.stopping || !this.trusted || state.token!==this.state.token ||
          state.sessionId!==this.state.sessionId || state.thread?.id!==this.state.thread?.id ||
          state.inspection?.frameId!==this.preview.frameId ||
          (state.frames?.length || 0)<this.preview.length)) this.endPreview();
      // Capture scroll before hiding the inspector while the target runs.
      if (!state.paused && this.inspector.followView) this.inspector.resetPath(false);
      this.state=state;
      if (!state.active || !state.paused && this.openPanel==='stack') this.openPanel=undefined;
      this.render_panels();
      this.stack.update(state,this.trusted);
      if (this.returnFrame && !this.returnFrame.control.isConnected) {
        this.returnFrame=undefined;
        this.backToStack.hidden=true;
      }
      this.inspector.update(state,this.trusted,Boolean(this.preview),this.returnFrame?.search);
      if (this.preview) this.labelPreviewReturn();
      const active=Boolean(state.active),stopped=Boolean(state.paused || state.phase==='stopped');
      const starting=state.phase==='starting';
      this.start.hidden=active || starting || Boolean(state.stopping);this.start.disabled=!this.trusted || starting || Boolean(state.stopping);
      this.start.title=this.trusted?this.t('调试当前工程目标','Debug the current project target'):this.t('请先信任工作区','Trust the workspace to debug');
      this.label.textContent=state.stopping ? this.t('正在停止…','Stopping…') : starting ? this.t('正在启动…','Starting…') :
        active ? [state.name,stopped?this.t('已暂停','Paused'):state.phase==='running'?this.t('运行中','Running'):null].filter(Boolean).join(' · ') : '';
      this.label.title=state.frame?.name || '';
      for(const [op,item] of Object.entries(this.buttons)) {
        item.hidden=!active || (op==='continue' && !stopped) || (op==='pause' && (stopped || state.phase!=='running'));
        item.disabled=!this.trusted || state.stopping || (!['stop','pause','continue'].includes(op) && !stopped);
      }
      this.steps.hidden=!active || !stopped;
      this.buttons.stop.hidden=!active && !starting;
      this.buttons.stop.textContent=starting ? this.t('取消启动','Cancel launch') : this.t('停止','Stop');
      this.buttons.stop.disabled=!this.trusted || Boolean(state.stopping);
      this.buttons.frame.disabled=!this.trusted || state.stopping || !hasFrameSource(state.frame);
      this.buttons.frame.title=hasFrameSource(state.frame) ? '#0 '+state.frame.name+' · '+
        (state.frame.path || state.frame.sourceName || '')+' L'+state.frame.line : this.t('无源码位置','No source location');
      this.sessionSlot.replaceChildren();
      if (!active) this.show_profiles(state.profiles);
      if(active && state.sessions?.length>1) this.sessionSlot.append(select(this.t('调试会话','Debug session'),
        state.sessions.map(s=>[s.id,s.name]),state.sessionId,id=>this.dispatch('session',id)));
    }
    show_profiles(profiles) {
      const choices=profiles?.choices || [];
      this.profile=choices.find(choice=>choice.id===this.profile)?.id || profiles?.selected || choices[0]?.id;
      if (choices.length>1) this.sessionSlot.append(select(this.t('调试配置','Debug configuration'),
        choices.map(choice=>[choice.id,choice.label]),this.profile,id=>{this.profile=id;this.start.title=id;}));
      if (this.profile) this.start.title=this.profile;
    }
  }

  function mount(toolbar,t,action) {
    const labels={
      new:t('新建设计','New design'),open:t('打开设计…','Open design…'),demo:t('播放固件示例','Play firmware example'),
      save:t('保存','Save'),copy:t('另存为…','Save as…'),text:t('并排编辑 JSON','Edit JSON beside'),
      export:t('导出新应用…','Export application…'),apply:t('审查源码更新…','Review source changes…'),
      liveSource:t('实时 C 源码图','Live C source diagram'),analysis:t('分析工程并发','Analyze project concurrency'),
      umlModeling:t('UML 建模…','UML modeling…'),window:t('独立窗口','Separate window')};
    const icons={umlModeling:'type-hierarchy',analysis:'graph',liveSource:'file-code',window:'link-external'};
    const make=name=>{
      const control=button(labels[name],()=>action(name));
      if (icons[name]) control.prepend(toolIcon(icons[name]));
      control.dataset.command=name;
      return control;
    };
    const debug=new DebugControls(t,action);
    const documents=command_group(t('设计文件','Design files'),...['new','open','save','copy','demo'].map(make));
    const source=command_group(t('源码','Source'),...['text','export','apply'].map(make));
    const tools=command_group(t('工程工具','Project tools'),...['umlModeling','analysis','liveSource'].map(make));
    for (const name of ['save','copy']) documents.querySelector('[data-command="'+name+'"]').dataset.designCommands='';
    source.dataset.designCommands='';
    toolbar.append(documents,source,tools,make('window'),debug.root,debug.panels);
    return debug;
  }
  return {mount,DebugControls,command_group};
})();
