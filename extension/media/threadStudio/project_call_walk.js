'use strict';

/** Inspect a chosen route or a comparison without pinning the original position. */
globalThis.ZephyrCallWalk=(()=>{
  const {el}=ThreadStudioUI;
  const at=site=>'L'+site.line+':'+(site.column+1);
  const other=side=>side==='left'?'right':'left';

  class walk {
    constructor(pins,original,pin,display) {
      this.pins=pins;
      this.nav=pins.nav;
      this.t=pins.t;
      this.original=original;
      this.route=original.route;
      this.pin=pin;
      this.display=pin && display;
      this.find=display?.find;
      this.crossing=this.nav.work.crossing;
    }

    routes() {
      const {nav,pins}=this;
      if (this.pin && pins.entries.get(this.pin.key)!==this.pin) return;
      // Moving, drawing the bar and reopening the drawer all use the same
      // immutable route. Keep one pair per walk, never across build changes.
      const {index,states,sources:{evidenceVersion}}=nav;
      if (!index) return;
      const previous=this.resolved;
      if (previous?.index===index && previous.version===evidenceVersion) return previous.paths;
      this.resolved=undefined;
      const left=index.resolve(this.route,states)?.path;
      if (!left) return;
      const right=this.pin && index.resolve(this.pin.route,states)?.path;
      if (this.pin && !right) return;
      const paths=this.pin ? {left,right} : {left};
      this.resolved={index,version:evidenceVersion,paths};
      return paths;
    }

    get length() {
      return (this.side==='right'?this.pin.route:this.route).steps.length;
    }

    end(unavailable=false) {
      if (this.nav.drawer==='route') this.nav.drawer=undefined;
      this.pins.walk=undefined;
      this.nav.render();
      if (unavailable) this.pins.notice(this.t('路径已失效','Path unavailable'));
      (this.nav.root.querySelector('.call-route') || this.nav.root.querySelector('.call-saved'))?.focus({preventScroll:true});
    }

    move(side,index) {
      const routes=this.routes();
      const path=routes?.[side];
      if (!path?.[index]?.via) return this.end(true);
      this.side=side;
      this.index=index;
      this.nav.go(path.slice(0,index),path[index].via);
    }

    // A breadcrumb can move up the same route. A manual detour must not
    // silently replace the route or its return point.
    ascend(path,site) {
      const steps=this.routes()?.[this.side];
      if (steps?.[path.length]?.via!==site || !site) return;
      if (path.every(({fn,via},i)=>fn===steps[i].fn && via===steps[i].via)) this.index=path.length;
    }

    back() {
      if (!this.routes()) return this.end(true);
      const {pins,nav,display,pin}=this;
      if (this.route!==this.original.route && !nav.index.resolve(this.original.route,nav.states)) return this.end(true);
      pins.open(this.original,()=>{
        if (!this.routes()) return this.end(true);
        nav.work.crossing=this.crossing;
        if (!pin) {
          if (this.map && ZephyrEntryMap.restore(nav,this.map)) return;
          if (this.crossing) nav.render();
          if (this.map) pins.notice(this.t('请重新追溯入口以查看最新路径','Trace to entry again to see the latest paths'));
          (nav.root.querySelector('.call-route') || nav.root.querySelector('.call-up'))?.focus({preventScroll:true});
          return;
        }
        nav.drawer='saved';
        nav.sources.query=display.query;
        pins.visibleRows=display.count;
        nav.render();
        const trigger=nav.buttons.get(pin.key)?.compare;
        if (!trigger || trigger.disabled) return;
        trigger.closest('.call-list').scrollTop=display.listScroll;
        pins.preview=ZephyrPathComparison.show(pins,pin,trigger);
        pins.highlight();
        pins.preview?.reveal(this.side,this.index,display);
      });
    }

    // The terminal row can match the search but has no outgoing call.
    // Keep the complete path for ordinary stepping and skip only on request.
    matchControls(path,move) {
      if (this.find?.side!==this.side) return;
      const {levels,query}=this.find;
      const count=levels.length-Number(levels.at(-1)===path.length);
      // An ordinary step can sit between two hits. Anchor both arrows to
      // that step, without presenting an unrelated call as a search hit.
      const cursor=levels.findLastIndex(level=>level<=this.index);
      const hit=levels[cursor]===this.index;
      if (!count || (count===1 && hit)) return;
      const {t,side}=this;
      const previous=move('↑','match-prev',side,levels[hit ? cursor-1 : cursor]);
      const next=move('↓','match-next',side,cursor+1<count ? levels[cursor+1] : undefined);
      for (const [button,label] of [[previous,t('上一处匹配调用','Previous matching call')],
        [next,t('下一处匹配调用','Next matching call')]]) {
        button.title=[label,query,button.title].filter(Boolean).join(' · ');
        button.setAttribute('aria-label',button.title);
      }
      const label=t('匹配','Match')+' '+(hit ? cursor+1 : '–')+'/'+count;
      const position=count>2 ? this.nav.action(label,()=>{
        const bar=position.closest('.call-walk');
        let dialog=bar.querySelector('.call-hit-picker');
        if (!dialog) {
          const selected=hit ? cursor : Math.min(cursor+1,count-1);
          dialog=this.matchDialog(path,levels.slice(0,count),selected);
          bar.append(dialog);
        }
        dialog.showModal();
      },'call-walk-rank') : el('span','call-walk-rank',label);
      if (count>2) {
        position.setAttribute('aria-haspopup','dialog');
        position.setAttribute('aria-label',t('选择匹配调用','Choose a matching call')+' · '+label+' · '+query);
      }
      position.title=hit ? query : t('当前调用未匹配','Current call does not match')+' · '+query;
      position.setAttribute('aria-live','polite');
      return el('span','call-walk-matches',previous,position,next);
    }

    // Results may skip many levels. Show independent caller/callee pairs
    // with the original level number, never a new chain of adjacent hits.
    matchDialog(path,levels,selected) {
      const {nav,t,side}=this;
      const heading=t('匹配调用','Matching calls')+' · '+this.find.query;
      const list=el('div','call-hits');
      const close=nav.action('×',()=>dialog.close(),'call-hits-close');
      close.setAttribute('aria-label',t('关闭','Close'));
      const dialog=el('dialog','call-hit-picker',el('header','',el('strong','',heading),close),list);
      dialog.setAttribute('aria-label',heading);
      dialog.onkeydown=event=>{
        if (event.key==='Escape') {
          event.preventDefault();event.stopPropagation();dialog.close();
        }
      };
      levels.forEach((level,i)=>{
        const {fn,via}=path[level];
        const pair=path[level-1].fn.name+' → '+fn.name;
        const row=nav.action('',()=>{
          if (!dialog.open) return;
          dialog.close();
          if (level!==this.index) this.move(side,level);
        },'call-hit');
        const source=via.path+' · '+at(via);
        row.append(el('span','','#'+level),el('strong','',pair),el('small','',source));
        row.title=pair+' · '+source;
        nav.annotate(row,via);
        if (level===this.index) row.setAttribute('aria-current','step');
        if (i===selected) row.autofocus=true;
        list.append(row);
      });
      list.onkeydown=event=>{
        const row=event.target;
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const next={ArrowUp:row.previousElementSibling,ArrowDown:row.nextElementSibling,
          Home:list.firstElementChild,End:list.lastElementChild}[event.key];
        if (next?.focus) {event.preventDefault();next.focus();}
      };
      return dialog;
    }

    bar() {
      const {nav,t,side,index}=this;
      const routes=this.routes();
      const steps=routes && (this.pin?ZephyrCallPath.walk(routes.left,routes.right,side,index):
        ZephyrCallPath.adjacent(routes.left,index));
      if (!steps) {
        this.pins.walk=undefined;
        return el('small','call-warning',t('路径已失效','Path unavailable'));
      }
      const path=routes[side],{fn,via}=path[index];
      this.split=steps.alternate===undefined?undefined:{via,peer:routes[other(side)][steps.alternate].via};
      const title=(key,n)=>{
        const hop=routes[key][n];
        return routes[key][n-1].fn.name+' → '+hop.fn.name+' · '+hop.via.path+' · '+at(hop.via);
      };
      const bar=el('div','call-walk');
      bar.dataset.side=side;
      bar.setAttribute('role','group');
      bar.setAttribute('aria-label',t('沿调用路径走读','Call walkthrough'));
      const controls=el('div','call-walk-tools');
      const button=(text,action,kind)=>nav.action(text,action,'call-walk-'+kind);
      const move=(text,kind,key,n)=>{
        const action=button(text,()=>this.move(key,n),kind);
        action.disabled=n===undefined;
        if (!action.disabled) action.title=title(key,n);
        return action;
      };
      const origin=!this.pin?t('调用','Call'):side==='left'?t('原路径','Original'):t('固定路径','Pinned');
      const back=this.pin?t('返回对照','Back to comparison'):
        this.map?t('返回入口汇合图','Back to entry map'):t('返回原位','Back to position');
      const point=move(at(via)+' → '+fn.name,'point',side,index);
      point.setAttribute('aria-label',t('定位到此调用','Locate this call')+' · '+point.title);
      const restore=button('↩ '+back,()=>this.back(),'return');
      restore.title=this.original.detail;
      bar.append(restore,
        el('span','call-walk-count',origin+' '+index+'/'+(path.length-1)),point);
      const matches=this.matchControls(path,move);
      if (matches) controls.append(matches);
      controls.append(move(t('上一处','Previous call'),'prev',side,steps.previous),
        move(t('下一处','Next call'),'next',side,steps.next));
      if (steps.alternate!==undefined)
        controls.append(move(t('切换分支','Switch branch'),'switch',other(side),steps.alternate));
      const close=button('×',()=>this.end(),'close');
      close.title=t('结束走读','End walkthrough');
      close.setAttribute('aria-label',close.title);
      controls.append(close);
      bar.append(controls);
      return bar;
    }
  }

  function start(pins,pin,side,index,display) {
    const original=pins.capture();
    if (!original) return false;
    pins.walk=new walk(pins,original,pin,display);
    pins.walk.move(side,index);
    return true;
  }

  // Inspect a map link without adopting it. Its certain suffix can differ
  // from the user's chosen path, which must survive the return trip intact.
  function inspect(nav,path,map) {
    const {pins}=nav;
    const original=!pins.walk?.pin && pins.capture();
    const route=nav.snapshot(path);
    if (!original || !nav.index.resolve(route,nav.states)) return nav.go([path[0]],path[1].via);
    pins.walk=new walk(pins,original);
    pins.walk.map=map;
    pins.walk.route=route;
    pins.walk.move('left',1);
  }

  // Keep the whole route in view. Removing unmatched callers would draw
  // false links between non-adjacent levels and change the step numbers.
  function findLevel(nav,list,rows) {
    const {t}=nav;
    const field=el('input','call-filter');
    field.type='search';
    field.placeholder=t('函数、文件、条件、#层或 L12:3','Function, file, condition, #level or L12:3');
    field.setAttribute('aria-label',field.placeholder);
    field.title=t('走读匹配的调用','Walk the matched call')+' · Ctrl+Enter / ⌘↵';
    field.setAttribute('aria-keyshortcuts','Control+Enter Meta+Enter');
    const count=el('output','call-route-count');
    const prev=nav.action('↑',()=>advance(-1),'call-route-prev');
    const next=nav.action('↓',()=>advance(1),'call-route-next');
    prev.title=t('上一处匹配','Previous match')+' · Shift+Enter';
    next.title=t('下一处匹配','Next match')+' · Enter';
    for (const button of [prev,next]) button.setAttribute('aria-label',button.title);
    const tools=el('div','call-route-find',field,count,prev,next);
    let matches=[],index,selected,original;
    const show=(at,scroll=true)=>{
      selected?.classList.remove('call-route-match');
      selected=undefined;
      const n=matches.length;
      prev.disabled=next.disabled=n<2;
      if (!n) {
        count.textContent=original===undefined?'':'0 / 0';
        return;
      }
      index=(at+n)%n;
      selected=matches[index].node;
      selected.classList.add('call-route-match');
      count.textContent=(index+1)+' / '+n;
      if (!scroll) return;
      original??=list.scrollTop;
      const box=selected.getBoundingClientRect(),top=tools.getBoundingClientRect().bottom;
      const room=list.clientHeight-tools.offsetHeight;
      list.scrollTop+=box.top-top-Math.max(0,(room-box.height)/2);
    };
    // When reopening between hits, index holds the preceding match. Neither
    // direction should skip a neighbour or move the viewport on open.
    const advance=delta=>show(index+(!selected && delta<0 ? 0 : delta));
    const update=()=>{
      if (!nav.root.contains(list)) return;
      if (nav.pins.walk) nav.pins.walk.find=undefined;
      const query=field.value.trim().toLowerCase().replaceAll('\\','/');
      if (!query) {
        if (original!==undefined) list.scrollTop=original;
        original=undefined;matches=[];show(0);
        return;
      }
      original??=list.scrollTop;
      const terms=query.split(/\s+/);
      const level=terms.find(term=>/^#\d+$/.test(term));
      const candidates=level?rows.slice(Number(level.slice(1))-1,Number(level.slice(1))):rows;
      matches=candidates.filter(row=>terms.every(term=>{
        if (term===level) return true;
        if (/^l\d+(?::\d+)?$/.test(term)) return term===row.line || term===row.position;
        row.text??=[row.fn.name,row.file,row.entry,row.guards,row.args].join(' ').toLowerCase().replaceAll('\\','/');
        return row.text.includes(term);
      }));
      show(0);
    };
    field.oninput=update;
    tools.onkeydown=event=>{
      if (event.isComposing || event.altKey) return;
      if (event.ctrlKey || event.metaKey) {
        if (event.target!==field || event.key!=='Enter' || event.shiftKey || !selected?.matches('button:enabled')) return;
        selected.click();
      } else if (event.key==='Escape' && field.value) {
        field.value='';update();field.focus({preventScroll:true});
      } else if (event.target===field && matches.length && ['Enter','ArrowUp','ArrowDown'].includes(event.key)) {
        const back=event.key==='ArrowUp' || event.key==='Enter' && event.shiftKey;
        advance(back?-1:1);
      } else return;
      event.preventDefault();event.stopPropagation();
    };
    // Carry the exact matches through a walk, not the old list or its
    // buttons. A fresh project index always ends the walk.
    const walk=nav.pins.walk,saved=walk?.find;
    if (saved && saved.side===walk.side) {
      field.value=saved.query;
      matches=saved.levels.map(level=>rows[level-1]);
      index=saved.levels.findLastIndex(level=>level<=walk.index);
    }
    // The drawer itself scrolls to the active step after mounting.
    if (matches.length && matches[index]?.level!==walk.index)
      count.textContent='– / '+matches.length;
    else show(index,false);
    list.prepend(tools);
    return ()=>matches.length
      ? {query:field.value,side:walk?.side || 'left',levels:matches.map(row=>row.level)}
      : undefined;
  }

  // Each outgoing call belongs to the function above the next level. Read
  // the retained route here, even when the editor has moved up to its root.
  function routeList(nav) {
    const {pins,t}=nav,current=pins.walk;
    const path=current?current.routes()?.[current.side]:nav.path;
    const list=el('section','call-list call-route-view');
    list.setAttribute('aria-label',t('调用路径','Call path'));
    if (!path) {
      list.append(el('small','call-warning',t('路径已失效','Path unavailable')));
      return list;
    }
    const available=current || nav.index.resolve(nav.snapshot(),nav.states);
    if (!available) list.append(el('small','call-warning',t('路径已失效','Path unavailable')));
    const rows=path.length>=8?[]:undefined;
    let matchingLevels;
    const record=(node,fn,via,entry,guards)=>{
      if (!rows) return;
      const source=via || fn;
      rows.push({node,fn,entry,guards,level:rows.length+1,args:via?.args,
        file:source.path,line:'l'+source.line,position:at(source).toLowerCase()});
    };
    for (const [i,{fn}] of path.entries()) {
      const next=path[i+1],via=next?.via;
      const number=el('span','call-route-number',String(i+1));
      const label=el('strong','call-route-name',fn.name);
      label.title=nav.view.label(fn);
      const entry=i===0?nav.index.entry(fn.id):undefined;
      if (!via) {
        const end=el('div','call-route-end',number,label,
          el('small','call-route-tag',t('目标','Target')));
        if (!current) end.setAttribute('aria-current','step');
        record(end,fn);
        list.append(end);
        break;
      }
      const go=()=>{
        // A cached graph can mount the walk bar synchronously inside move().
        const find=matchingLevels?.();
        if (!current) return nav.backTo(i,find);
        current.find=find;
        current.move(current.side,i+1);
      };
      const button=nav.action('',go,'call-route-hop');
      button.disabled=!available;
      button.dataset.site=via.id;
      const guards=ZephyrProjectDiagram.guard_text(via,t);
      const where=via.path+' · '+at(via);
      button.title=[fn.name+' → '+next.fn.name,where,guards].filter(Boolean).join('\n');
      nav.annotate(button,via);
      button.setAttribute('aria-label',button.title);
      button.append(number,label);
      if (i===0) button.append(el('small','call-route-tag',entry && entry!==fn.name?entry:t('起点','Start')));
      button.append(el('span','call-route-source',via.path.split(/[\\/]/).at(-1)+' '+at(via)));
      if (guards) button.append(el('small','call-route-guard',guards));
      if (current?.index===i+1) button.setAttribute('aria-current','step');
      record(button,fn,via,entry,guards);
      list.append(button);
    }
    if (rows) matchingLevels=findLevel(nav,list,rows);
    return list;
  }

  return {start,inspect,routeList};
})();
