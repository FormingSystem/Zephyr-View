'use strict';

globalThis.ZephyrProjectPanorama=(()=>{
  const {el,button}=ThreadStudioUI,D=ZephyrProjectDiagram;
  const kindNames={fn:['函数','Function'],irq:['中断','IRQ'],task:['任务','Task'],object:['并发对象','Object'],ref:['待解析','Unresolved'],
    library:['已链接库函数','Linked library function'],site:['调用点','Call site'],global:['全局变量','Global variable'],start:['入口','Entry'],end:['出口','Exit'],step:['执行','Statement'],decision:['判断','Decision'],jump:['跳转','Jump'],opaque:['待核对','Unresolved'],
    'guard-runtime':['运行时条件','Runtime condition'],'guard-preprocessor':['编译条件','Compile-time condition']};
  const operation={call:['调用','Calls'],ref:['引用','References'],io:['传递','Transfer'],irq:['中断绑定','IRQ binding'],entry:['任务入口','Task entry'],handle:['处理','Handles'],overlap:['同号注册','Repeated IRQ'],
    'inline-call':['展开调用','Expanded call'],'inline-reference':['递归引用','Recursive reference'],'folded-flow':['折叠的流程','Folded path'],
    callback:['回调绑定','Callback binding'],definition:['实现','Implementation'],guard:['判断条件','Condition'],access:['对象访问','Object access'],read:['读取','Read'],write:['写入','Write'],readwrite:['读写','Read/write'],address:['取址','Address taken'],api:['接口访问','API access']};
  const signature=n=>n && [n.file.uri,n.kind,n.name,n.row.line,n.row.column,n.instance];
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const siteNode=n=>n.kind==='ref' || n.kind==='library' || n.kind==='site';
  const sourcePosition=row=>'L'+row.line+(Number.isInteger(row.column)?':'+(row.column+1):'');
  const expression=row=>typeof row.args==='string'?row.name+'('+row.args+')':row.name;
  function buildCaption(n,t) {
    if (n.compileState==='inactive') return t('当前构建已裁剪','Excluded from this build');
    if (n.conditionState==='true') return t('当前构建：成立','Build condition: true');
    if (n.conditionState==='false') return t('当前构建：不成立','Build condition: false');
    if (n.conditionState==='unknown' || n.compileState==='unknown') return t('编译条件待确认','Build condition unknown');
    return n.compileState==='active'?t('当前构建已包含','Included in this build'):'';
  }
  function flowSymbol(node) {
    if (node.kind==='start' || node.kind==='end' || node.bareReturn || node.localExit!==undefined) return 'terminal';
    if (node.kind==='decision') return 'decision';
    if (node.kind!=='step') return 'process';
    const sites=node.row.sites || [];
    const direct=sites.find(site=>site.direction==='call' && node.name.trimStart().startsWith(site.name));
    if (direct && (direct.linkedArchive || !direct.targets?.length) &&
        /^(printf|puts|putchar|printk|scanf|getchar)$/.test(direct.name) &&
        node.name.replace(/\s+/g,'')===(expression(direct)+';').replace(/\s+/g,'')) return 'io';
    return sites.some(site=>site.direction==='call')?'subroutine':'process';
  }
  function branchNote(node,t) {
    return [node.control==='if' && !node.hasElse && t('无显式 else','No explicit else'),
      ...(node.emptyArms || []),node.noDefault && t('无 default','No default')].filter(Boolean).join(' · ');
  }
  function unresolvedNotes(node,t) {
    const reasons={missing:['未找到实现','Definition unavailable'],ambiguous:['多个候选实现','Multiple candidate definitions'],
      indirect:['间接调用','Indirect call'],macro:['未展开的宏','Unexpanded macro']};
    return (node.inlineCalls || []).filter(call=>call.state==='unresolved' && reasons[call.reason]).map(({site,reason})=>
      site.name+' · '+t(...reasons[reason]));
  }
  const flowKinds={if:['条件判断','Decision'],while:['循环条件','Loop condition'],for:['循环条件','Loop condition'],do:['循环入口','Loop entry'],
    switch:['分派','Switch'],label:['标签','Label'],goto:['跳转到标签','Go to label'],break:['跳出','Break'],
    continue:['继续循环','Continue'],return:['返回','Return'],preprocessor:['编译条件','Build condition'],constexpr:['编译期判断','Compile-time decision']};
  function flowLabel(edge,t,source,destination) {
    const words={yes:['是','Yes'],no:['否','No'],loop:['回到循环','Loop back'],default:['默认','Default']};
    const roles={back:['回到循环','Loop back'],goto:['跳转','Goto'],break:['跳出','Break'],continue:['继续','Continue'],
      fallthrough:['贯穿','Fall through'],unmatched:['未匹配','No match']};
    if (edge.role==='case') return 'case '+edge.label;
    if (edge.role==='goto') return 'goto '+destination.name;
    if (['yes','no'].includes(edge.label)) {
      const yes=edge.label==='yes';
      let arm=t(...words[edge.label]);
      if (['if','constexpr'].includes(source.control)) {
        arm=yes?t('if · 成立','if · true'):source.hasElse?t('else · 否则','else · false'):t('不成立','False');
      } else if (['while','for'].includes(source.control)) {
        if (!edge.role) return yes?t('进入循环体','Enter body'):t('退出循环','Exit loop');
      }
      return roles[edge.role]?arm+' · '+t(...roles[edge.role]):arm;
    }
    if (roles[edge.role]) return t(...roles[edge.role]);
    return words[edge.label]?t(...words[edge.label]):edge.label;
  }
  // A statement can contain several calls on a single line. Keep their locations
  // separate, and keep unevaluated expressions such as sizeof(f()) out of the path.
  function statementCalls(calls) {
    const lines=new Map();
    for (const site of calls) {
      if (!lines.has(site.line)) lines.set(site.line,[]);
      lines.get(site.line).push(site);
    }
    const contains=(range,site)=>site.line>=range.line && site.line<=range.endLine &&
      (site.line!==range.line || site.column>=range.column) && (site.line!==range.endLine || site.column<range.endColumn);
    return range=>{
      const sites=[];
      for (let line=range.line;line<=range.endLine;line++) {
        for (const site of lines.get(line) || []) {
          if (contains(range,site) && !range.excludedCallRanges?.some(part=>contains(part,site))) sites.push(site);
        }
      }
      return sites;
    };
  }
  // Pack nearby drawables once per layout. Panning and camera reset can then
  // reject whole groups without visiting the rest of a long function.
  function visibilityIndex(layout) {
    const entries=[];
    const add=(type,item,box)=>entries.push({type,item,box,order:entries.length});
    for (const pair of layout.pairs.values()) add('edge',pair,pair.box);
    for (const stem of layout.mergeStems || []) add('stem',stem,stem.box);
    for (const bus of layout.returnBuses || []) add('bus',bus,bus.box);
    for (const [key,box] of layout.positions) add('node',key,box);
    const axis=layout.h>=layout.w?'y':'x',size=axis==='y'?'h':'w';
    let level=entries.sort((a,b)=>(a.box[axis]+a.box[size]/2)-(b.box[axis]+b.box[size]/2));
    while (level.length>16) {
      const next=[];
      for (let i=0;i<level.length;i+=16) {
        const children=level.slice(i,i+16),boxes=children.map(child=>child.box);
        const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));
        const w=Math.max(...boxes.map(b=>b.x+b.w))-x,h=Math.max(...boxes.map(b=>b.y+b.h))-y;
        next.push({box:{x,y,w,h},children});
      }
      level=next;
    }
    return visible=>{
      const result=[];
      function visit(group) {
        for (const child of group) if (visible(child.box)) {
          if (child.children) visit(child.children);else result.push(child);
        }
      }
      visit(level);return result.sort((a,b)=>a.order-b.order);
    };
  }
  const stepPageSize=8;

  // Keep the search keys independent of the editor and of rendered cards.
  function pathKey(row,text,link) {
    return {text:text.toLowerCase().replaceAll('\\','/'),line:row.line,column:row.column,
      position:sourcePosition(row).toLowerCase(),arm:link?.role==='case'?String(link.label).toLowerCase():undefined};
  }

  function pathFilters(query) {
    const words=query.trim().toLowerCase().replaceAll('\\','/').split(/\s+/);
    if (!words[0]) return [];
    return words.map((word,i)=>{
      // Match the label itself. Neither a return value nor a source line
      // should turn "case 3" into a match for "case 30".
      if (words[i-1]==='case' && /^[+-]?(?:0x[\da-f]+|0b[01]+|\d+)[ul]*$/.test(word))
        return ({arm})=>arm===word;
      const range=ThreadStudioUI.locationRange(/^l\d+:$/.test(word)?word.slice(0,-1):word);
      if (range) return row=>(range.to===Infinity || Number.isInteger(row.column)) &&
        ThreadStudioUI.inLocationRange(row,range);
      return ({text,position})=>text.includes(word) || position.includes(word);
    });
  }

  // Keep only one small bookmark per reader. Rows come from the existing
  // query cache and the previous controls never survive a new layout.
  function filterBookmark(t,state,input,apply) {
    const restore=button('↶',()=>{
      if (!state.cleared || !restore.isConnected) return;
      const saved=state.cleared;
      state.cleared=undefined;
      input.value=saved.query;
      sync();
      apply(saved);
      input.focus({preventScroll:true});
    },'pan-restore-filter');
    restore.append(el('span','',t('恢复筛选','Restore filter')));
    function sync() {
      restore.hidden=!state.cleared;
      restore.title=t('恢复筛选','Restore filter')+(state.cleared?' · '+state.cleared.query:'');
      restore.setAttribute('aria-label',restore.title);
    }
    sync();
    function remember(position) {
      if (input.value.trim()) state.cleared=undefined;
      else if (state.query.trim()) state.cleared={query:state.query,...position};
      sync();
    }
    return {restore,remember};
  }

  // Scrub pages without rendering intermediate rows or following a wire.
  // Only the current page's first and last labels are needed for a preview.
  function pageSeek(t,input,label,describe,commit) {
    const status=el('span'),seek=el('input'),note=el('span','pan-page-note');
    status.setAttribute('role','status');
    seek.type='range';
    seek.min=1;
    seek.setAttribute('aria-label',label);
    const field=el('div','pan-page-field',input,note);
    const control=el('div','pan-page-count',status,seek);
    let rows,start,pending;
    function display(at,preview) {
      const end=Math.min(rows.length,at+stepPageSize);
      status.textContent=rows.length?(at+1)+'–'+end+' / '+rows.length:t('无匹配','No matches');
      note.hidden=!preview;
      if (seek.hidden) return;
      const first=describe(rows[at]),last=describe(rows[end-1]);
      const caption=first===last?first:first+' … '+last;
      seek.title=label+' · '+caption;
      seek.setAttribute('aria-valuetext',status.textContent+' · '+caption);
      if (preview) note.textContent=caption;
    }
    function update(items,at) {
      pending=undefined;
      rows=items;
      start=at;
      seek.hidden=rows.length<=stepPageSize*2;
      seek.max=Math.max(1,Math.ceil(rows.length/stepPageSize));
      seek.value=1+start/stepPageSize;
      display(start,false);
    }
    const cancel=()=>{
      if (pending!==undefined) update(rows,start);
    };
    seek.addEventListener('input',()=>{
      if (!seek.isConnected || seek.hidden) return;
      pending=(seek.valueAsNumber-1)*stepPageSize;
      display(pending,true);
    });
    seek.addEventListener('change',()=>{
      const at=pending;
      if (at===undefined || !seek.isConnected) return;
      if (at===start) return cancel();
      commit(at);
    });
    seek.addEventListener('pointercancel',cancel);
    seek.addEventListener('keydown',event=>{
      if (event.key==='Escape' && pending!==undefined) {
        event.preventDefault();
        cancel();
      } else if (event.key==='Escape') return;
      event.stopPropagation();
    });
    return {field,control,update};
  }

  // Use the displayed pairs (including folds and loops), not the raw CFG.
  // Index once per immutable layout, preserving edge order at both ends.
  const incident=new WeakMap(),relationshipLists=new WeakMap();
  function incidentPairs(layout,key) {
    let index=incident.get(layout);
    if (!index) {
      index=new Map();
      const add=(id,pair)=>{
        if (!index.has(id)) index.set(id,[]);
        index.get(id).push(pair);
      };
      for (const pair of layout.pairs.values()) {
        add(pair.from,pair);
        if (pair.to!==pair.from) add(pair.to,pair);
      }
      incident.set(layout,index);
    }
    return index.get(key) || [];
  }

  // Filtering out the return bus used to scan every arm on every revisit.
  // The layout owns both the pair identities and this inspector projection.
  function relationshipList(layout,key,exit) {
    const pairs=incidentPairs(layout,key);
    if (relationshipLists.has(pairs)) return relationshipLists.get(pairs);
    const exits=[];
    const rows=pairs.filter(p=>{
      if (p.returnBus && p.from===key) {
        exits.push(p.to);
        return false;
      }
      return !(exit && p.to===key && (p.kind==='flow' || p.kind==='folded-flow'));
    });
    const result={rows,exits};
    relationshipLists.set(pairs,result);
    return result;
  }

  // Retain a reading position and lazily computed search keys, never DOM or
  // action callbacks. A replacement layout cannot reuse stale source handles.
  const readings=new WeakMap(),exitLists=new WeakMap();
  // Cache at most two pages of detached controls for this open list. The
  // item identity distinguishes switch arms with the same line or target.
  function pageRows(list,create) {
    const parked=new Map();
    let visible=new Map();
    return items=>{
      const next=new Map();
      for (const item of items) {
        next.set(item,visible.get(item) || parked.get(item) || create(item));
        parked.delete(item);
      }
      for (const [item,row] of visible) if (!next.has(item)) {
        row.remove();
        row.classList.remove('relation-anchor');
        parked.set(item,row);
      }
      while (parked.size>2*stepPageSize) parked.delete(parked.keys().next().value);
      let index=0;
      for (const row of next.values()) {
        const current=list.children[index++];
        if (row!==current) list.insertBefore(row,current || null);
      }
      visible=next;
      return visible;
    };
  }

  // Keep frequently revisited ranges hot even while intermediate keystrokes
  // fill the four slots. Do not keep an unbounded copy of large result sets.
  function cachedPaths(cache,key,create) {
    const rows=cache.get(key) ?? create();
    if (rows.length<=4096) {
      cache.delete(key);
      cache.set(key,rows);
      if (cache.size>4) cache.delete(cache.keys().next().value);
    }
    return rows;
  }

  function retainedIndex(rows,item) {
    if (!item) return;
    const at=rows.indexOf(item);
    if (at>=0) return at;
  }

  function inspectRows(view,owner,items,render,describe,marker) {
    const {info,t,layout}=view;
    // The pair list owns its own bookmark. Message and exit lists use
    // separate owners and contain raw links, not the stepper's pairs.
    const stepper=owner===items ? view.flowSteps : undefined;
    function rowFor(item,paged=false) {
      const row=render(item,paged);
      // Only paged controls can be parked and later reattached. Plain exit
      // links keep their own source locations across inspector refreshes.
      if (paged) row.addEventListener('click',event=>{
        if (!info.contains(row)) event.stopImmediatePropagation();
      },true);
      if (item===marker?.item) {
        row.classList.add('relation-recent');
        row.prepend(el('small','',marker.label));
      }
      return row;
    }
    if (items.length<=stepPageSize) {
      const related=stepper ? new Map() : undefined;
      for (const item of items) {
        const row=rowFor(item);
        info.append(row);
        related?.set(item,row);
      }
      stepper?.linkRelations(related);
      return;
    }
    if (!readings.has(layout)) readings.set(layout,new Map());
    const recent=readings.get(layout);
    const state=recent.get(owner) || {query:'',start:0};
    recent.delete(owner);
    recent.set(owner,state);
    if (recent.size>8) recent.delete(recent.keys().next().value);

    const input=el('input'),list=el('div','pan-relation-list');
    input.type='search';
    input.value=state.query;
    input.title=t('方向键预览，F3 或 Shift+F3 循环，Enter 打开，Esc 返回筛选',
      'Arrows preview, F3 or Shift+F3 cycles, Enter opens, Esc returns to the filter');
    input.placeholder=t('筛选关系、文件或行号','Filter relationships, files or lines');
    input.setAttribute('aria-label',input.placeholder);
    const pages=pageSeek(t,input,t('跳到关系页','Go to relationship page'),
      item=>sourcePosition(describe(item)[0]),at=>turnTo(at));
    const pageButton=(label,icon,delta)=>{
      const control=button(icon,()=>turn(delta,control));
      control.title=label;
      control.setAttribute('aria-label',label);
      return control;
    };
    const left=pageButton(t('上一页关系','Previous relationships'),'‹',-1);
    const right=pageButton(t('下一页关系','Next relationships'),'›',1);
    const bookmark=filterBookmark(t,state,input,filter);
    const locate=marker && button('↩',()=>{
      if (!info.contains(bar)) return;
      let at=locateRank();
      if (at<0) {
        at=marker.rank ?? items.indexOf(marker.item);
        if (at<0) return;
        input.value='';
        filter(undefined,at);
      }
      reveal(at);
    },'pan-relation-locate');
    if (locate) {
      locate.title=marker.title;
      locate.setAttribute('aria-label',locate.title);
    }
    const bar=el('div','pan-relation-search',pages.field,bookmark.restore,locate,left,pages.control,right);
    info.append(bar,list);
    const display=pageRows(list,item=>rowFor(item,true));
    let rows=state.matches || items,pending;
    // The relationship list includes callers and links that cannot be stepped.
    // Match by edge identity, never by an ordinal or a shared destination.
    function locateRank() {
      return rows===items && marker.rank!==undefined ? marker.rank : rows.indexOf(marker.item);
    }
    const changed=state.marked!==marker?.item;
    state.marked=marker?.item;
    if (marker && changed) {
      const at=locateRank();
      if (at>=0) {
        state.start=at-at%stepPageSize;
        state.cursor=at;
      }
    }
    function show(at) {
      if (list.contains(view.relation?.row)) view.previewRelation();
      const start=state.start=at,end=Math.min(start+stepPageSize,rows.length);
      left.disabled=!start;
      right.disabled=end===rows.length;
      pages.update(rows,start);
      const page=rows.slice(start,end);
      if (locate) locate.hidden=page.includes(marker.item);
      const mounted=display(page);
      stepper?.linkRelations(mounted);
      list.querySelector('.relation-anchor')?.classList.remove('relation-anchor');
      if (state.cursor!==undefined) list.children[state.cursor-start]?.classList.add('relation-anchor');
    }
    function turn(delta,control) {
      if (!info.contains(bar) || (delta<0?left:right).disabled) return;
      turnTo(state.start+delta*stepPageSize);
      if (control.disabled) input.focus({preventScroll:true});
    }
    function turnTo(at) {
      pending=state.cursor=undefined;
      show(at);
      info.scrollTop=list.offsetTop-bar.offsetHeight;
    }
    function filter(saved,locateAt) {
      if (!info.contains(bar)) return;
      if (!saved) bookmark.remember({cursor:state.cursor,start:state.start,scroll:info.scrollTop});
      // A range being typed can temporarily exclude the inspected edge.
      // Keep its identity, never an obsolete rank or a detached control.
      pending=rows[state.cursor] ?? pending;
      state.query=input.value;
      const query=state.query.trim().toLowerCase();
      const cache=state.queries??=new Map();
      state.matches=query ? cachedPaths(cache,query,()=>{
        const matches=pathFilters(query);
        state.keys??=items.map(item=>{
          const [row,...fields]=describe(item);
          return pathKey(row,[row.path,...fields].join(' '),item.links?.[0] || item);
        });
        return items.filter((_,index)=>matches.every(test=>test(state.keys[index])));
      }) : undefined;
      rows=state.matches || items;
      if (saved) {
        pending=undefined;
        state.cursor=saved.cursor;
        show(saved.start);
        info.scrollTop=saved.scroll;
        return;
      }
      state.cursor=locateAt ?? retainedIndex(rows,pending);
      if (state.cursor!==undefined) pending=undefined;
      show(state.cursor===undefined ? 0 : state.cursor-state.cursor%stepPageSize);
      if (state.cursor!==undefined) reveal(state.cursor,false);
      else info.scrollTop=Math.min(info.scrollTop,list.offsetTop-bar.offsetHeight);
    }
    function reveal(at,focus=true) {
      if (!rows.length) return;
      if (at<state.start || at>=state.start+stepPageSize) show(at-at%stepPageSize);
      const row=list.children[at-state.start];
      if (focus) row.querySelector('button')?.focus({preventScroll:true});
      row.scrollIntoView({block:'nearest',inline:'nearest',container:'nearest'});
    }
    list.addEventListener('focusin',event=>{
      const row=event.target.closest('.pan-link');
      if (!row || !info.contains(list)) return;
      list.querySelector('.relation-anchor')?.classList.remove('relation-anchor');
      state.cursor=state.start+Array.prototype.indexOf.call(list.children,row);
      row.classList.add('relation-anchor');
    });
    function navigate(event) {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || !info.contains(bar)) return;
      const {key,shiftKey}=event,inList=list.contains(event.target);
      const at=state.cursor;
      if (key==='F3' && rows.length) {
        const delta=shiftKey?-1:1;
        reveal(((at ?? (shiftKey ? state.start : state.start-1))+delta+rows.length)%rows.length);
      } else if (shiftKey) return;
      else if (key==='PageDown' || key==='PageUp') {
        const delta=key==='PageDown'?1:-1;
        if (inList) reveal(Math.min(rows.length-1,Math.max(0,at+delta*stepPageSize)));
        else turn(delta,event.target);
      } else if (inList) {
        if (key==='Escape' || (key==='ArrowUp' && !at)) input.focus({preventScroll:true});
        else if (key==='Home' || key==='End') reveal(key==='Home'?0:rows.length-1);
        else if (key==='ArrowDown' || key==='ArrowUp') reveal(Math.min(rows.length-1,at+(key==='ArrowDown'?1:-1)));
        else return;
      } else if (event.target!==input) return;
      else if (key==='Escape' && input.value) {input.value='';filter();}
      else if (key==='ArrowDown') reveal(at ?? state.start);
      else if (key==='ArrowUp') reveal(at ?? Math.min(rows.length,state.start+stepPageSize)-1);
      else if (key==='Enter' && (at!==undefined || rows.length===1))
        list.children[(at ?? 0)-state.start]?.querySelector('button')?.click();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    input.addEventListener('input',()=>filter());
    bar.addEventListener('keydown',navigate);
    list.addEventListener('keydown',navigate);
    show(state.start);
    if (state.cursor!==undefined) reveal(state.cursor,false);
  }

  class flow_steps {
    constructor(view,tools) {
      this.view=view;
      const {t}=view;
      this.previous=button(t('上一步','Previous step'),()=>this.step(-1),'pan-step-previous');
      this.next=button(t('下一步','Next step'),()=>this.step(1),'pan-step-next');
      this.backToBranch=button('',()=>this.retraceBranch(),'pan-step-branch');
      this.forward=button('',()=>this.advance(),'pan-step-forward');
      this.controls=el('div','pan-step-controls',this.previous,this.next,this.backToBranch,this.forward);
      this.controls.setAttribute('role','group');
      this.controls.setAttribute('aria-label',t('沿执行流程阅读','Follow control flow'));
      this.choices=el('div','pan-step-choices');
      this.choices.setAttribute('role','group');
      this.choices.addEventListener('keydown',event=>this.navigate(event));
      this.choices.addEventListener('pointerleave',()=>{
        const focused=document.activeElement;
        this.preview(focused);
        const relation=view.relationTargets?.get(focused?.closest('.pan-link'));
        if (relation) view.previewRelation(relation);
      });
      this.choices.addEventListener('focusout',event=>this.preview(event.relatedTarget));
      view.camera.controls.before(this.controls);
      tools.append(this.choices);
      this.reset();
    }
    clearTrail() {
      this.trail=[];
      this.forks=[];
    }
    reset() {
      this.clearTrail();
      this.at=this.layout=this.menus=this.stops=this.related=undefined;
      this.controls.hidden=true;
      this.dismiss();
    }
    paths(layout) {
      // A remote return is drawn as a local terminal. It still reaches the function exit.
      const pairs=new Map(layout.pairs);
      for (const link of this.view.data.edges) {
        if (!['flow','folded-flow'].includes(link.kind)) continue;
        const parts=[link.from,link.to,link.kind];
        if (link.kind==='folded-flow') parts.push(link.role || '');
        const key=JSON.stringify([...parts,link.label || '']);
        if (layout.pairs.has(key)) continue;
        if (!pairs.has(key)) pairs.set(key,{key,from:link.from,to:link.to,kind:link.kind,links:[]});
        pairs.get(key).links.push(link);
      }
      return pairs.values();
    }
    add(pair) {
      this.walkable.set(pair.key,pair);
      if (!this.outgoing.has(pair.from)) this.outgoing.set(pair.from,[]);
      if (!this.incoming.has(pair.to)) this.incoming.set(pair.to,[]);
      this.outgoing.get(pair.from).push(pair);this.incoming.get(pair.to).push(pair);
    }
    index(layout) {
      this.layout=layout;
      this.menus=new WeakMap();
      this.stops=new Map();
      this.outgoing=new Map();this.incoming=new Map();this.walkable=new Map();
      const {nodes}=this.view.data,calls=[],exits=new Map();
      for (const n of nodes.values()) if ((n.kind==='end' || n.bareReturn) && n.row.inlinePath?.length) {
        if (!exits.has(n.instance)) exits.set(n.instance,[]);
        exits.get(n.instance).push(n);
      }
      for (const pair of this.paths(layout)) {
        if (pair.kind==='inline-call') {calls.push(pair);continue;}
        if (!['flow','folded-flow'].includes(pair.kind) || pair.links.every(e=>e.compileState==='inactive' || e.originalUnreachable)) continue;
        if (nodes.get(pair.from).unreachable || nodes.get(pair.to).unreachable) continue;
        this.add(pair);
      }
      for (const call of calls) this.connectCall(call,nodes.get(call.from),exits.get(nodes.get(call.to).instance));
      // Positions distinguish separate iterations of the same loop. Rebuild
      // only on layout changes, when folding may change the available arms.
      this.forks=[];
      for (const [i,key] of this.trail.entries()) {
        const pair=this.walkable.get(key);
        if (!pair) return this.clearTrail();
        if (this.outgoing.get(pair.from)?.length>1) this.forks.push(i);
      }
    }
    connectCall(call,caller,exits=[]) {
      if (caller.unreachable || caller.compileState==='inactive') return;
      this.walkable.set(call.key,call);
      const successors=this.outgoing.get(call.from) || [];
      const statement=caller.name.replace(/\s+/g,'').replace(/^\(void\)/,'');
      const direct=caller.kind==='step' && caller.inlineCalls.length===1 && successors.length===1 &&
        statement===(expression(call.links[0].row)+';').replace(/\s+/g,'');
      // Only a whole direct call has a guaranteed place in a statement's evaluation order.
      // Other calls are entered explicitly by selecting their arrow, then return to their owner.
      const resume=direct?successors[0].to:call.from;
      if (direct) {
        const [bypass]=successors;
        this.outgoing.set(call.from,[]);
        this.incoming.set(bypass.to,this.incoming.get(bypass.to).filter(p=>p!==bypass));
        this.add(call);
      }
      for (const exit of exits) {
        if (exit.unreachable || exit.compileState==='inactive' || !this.incoming.get(exit.key)?.length) continue;
        this.add({from:exit.key,to:resume,key:JSON.stringify(['resume',exit.key,resume]),links:[{detail:this.view.t('返回调用方','Return to caller')}]});
      }
    }
    arrivedBy(key) {
      const pair=this.walkable?.get(this.trail.at(-1));
      if (pair?.to===key && pair.links.length===1) return pair;
    }
    pathMarker(key) {
      const {t,data}=this.view;
      const pair=this.menus?.get(this.outgoing.get(key))?.recent?.pair;
      if (pair && !pair.returnBus && this.layout.pairs.get(pair.key)===pair) {
        const title=t('定位上次路径','Locate last path')+' · '+(pair.links[0].detail || data.nodes.get(pair.to).name);
        return {item:pair,label:t('上次路径','Last path'),title};
      }
      if (!(this.incoming?.get(key)?.length>1)) return;
      const item=this.arrivedBy(key);
      if (item && this.layout.pairs.get(item.key)===item)
        return {item,label:t('上一步','Previous step'),title:t('定位上一步','Locate previous step')+' · '+data.nodes.get(item.from).name};
    }
    selectedEdge() {
      const {edge,layout}=this.view,pair=layout?.pairs.get(edge);
      return pair && this.walkable.get(pair.key);
    }
    refresh() {
      this.related=undefined;
      const view=this.view;
      if (!view.functionBody && view.data?.type!=='activity') return this.reset();
      if (this.layout!==view.layout) this.index(view.layout);
      const edge=this.selectedEdge(),key=edge?.from ?? view.selected;
      if (this.at!==key) this.clearTrail();
      this.at=key;
      this.controls.hidden=false;
      this.dismiss();
      this.previous.disabled=!edge && !this.trail.length && !this.incoming.get(key)?.length;
      this.next.disabled=!edge && !this.outgoing.get(key)?.length;
      const target=!edge && view.data.nodes.has(key)?this.stopAt(key):null;
      this.forward.hidden=target==null || target===key || this.outgoing.get(key)?.[0].to===target;
      if (!this.forward.hidden) {
        const node=view.data.nodes.get(target);
        this.forward.textContent='⇥ L'+node.row.line;
        this.forward.title=view.t('沿唯一执行路径直达','Follow the single path to')+' '+sourcePosition(node.row)+' · '+node.name;
        this.forward.setAttribute('aria-label',this.forward.title);
      }
      const index=this.forks.at(-1);
      // One step away, Previous already does the same job.
      const show=!edge && index!==undefined && index<this.trail.length-1;
      this.backToBranch.hidden=!show;
      if (show) {
        const node=view.data.nodes.get(this.walkable.get(this.trail[index]).from);
        this.backToBranch.textContent=view.t('↶ 分支','↶ Branch')+' L'+node.row.line;
        this.backToBranch.title=view.t('返回经过的分支点','Back to the previous branch')+' · '+node.name;
      }
    }
    stopAt(key) {
      // A serial stretch shares one destination. A null entry during the
      // walk catches cycles, including a loop with no distinct decision.
      const {nodes}=this.view.data,visited=[];
      while (!this.stops.has(key)) {
        const node=nodes.get(key),paths=this.outgoing.get(key);
        if (!['start','step'].includes(node.kind) || node.inlineCalls?.some(c=>c.state==='expanded') ||
            paths?.length!==1 || paths[0].kind!=='flow' || nodes.get(paths[0].to).compileState==='inactive') {
          this.stops.set(key,key);
          break;
        }
        visited.push(key);
        this.stops.set(key,null);
        key=paths[0].to;
      }
      const target=this.stops.get(key);
      for (const from of visited) this.stops.set(from,target);
      return target;
    }
    advance() {
      if (this.controls.hidden || this.forward.hidden || this.layout!==this.view.layout) return;
      const target=this.stops.get(this.at);
      if (target==null) return;
      for (let key=this.at;key!==target;) {
        const [pair]=this.outgoing.get(key);
        this.trail.push(pair.key);
        key=pair.to;
      }
      this.visit(target);
      (this.next.disabled?this.previous:this.next).focus({preventScroll:true});
    }
    retraceBranch() {
      const index=this.forks.at(-1);
      if (this.backToBranch.hidden || index===undefined || this.layout!==this.view.layout) return;
      const pair=this.walkable.get(this.trail[index]);
      this.trail.length=index+1;
      this.move(pair,-1);
      this.next.focus({preventScroll:true});
    }
    step(direction) {
      if (this.direction===direction) return this.dismiss();
      const edge=this.selectedEdge();
      if (edge) {
        if (direction>0) return this.move(edge,1);
        return this.visit(edge.from);
      }
      const last=this.walkable.get(this.trail.at(-1));
      if (direction<0 && last?.to===this.at) return this.move(last,-1);
      const choices=(direction>0?this.outgoing:this.incoming).get(this.at) || [];
      if (choices.length===1) return this.move(choices[0],direction);
      if (choices.length>1) this.choose(choices,direction);
    }
    dismiss() {
      this.preview();
      if (this.menu) this.menu.pending=undefined;
      this.menu=this.filter=this.list=this.options=this.displayChoices=undefined;
      this.pages=this.left=this.right=this.nearby=this.matchControls=this.locateRecent=undefined;
      this.direction=undefined;
      this.syncPeer();
      this.choices.hidden=true;
      this.choices.replaceChildren();
      for (const control of [this.previous,this.next]) control.removeAttribute('aria-expanded');
    }
    navigate(event) {
      if (!this.menu || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const {rows,start}=this.menu,control=event.target;
      const option=this.options.get(control),typing=control===this.filter;
      if (event.key==='Escape') {
        event.preventDefault();event.stopPropagation();
        const opener=this.direction>0?this.next:this.previous;
        this.dismiss();
        opener.focus({preventScroll:true});
        return;
      }
      if (!rows.length) return;
      if (event.key==='F3' && this.menu.matches.length>1 && this.menu.matches.length<this.menu.all.length) {
        event.preventDefault();event.stopPropagation();
        this.seekMatch(event.shiftKey?-1:1);
        return;
      }
      if (typing && event.key==='Enter') {
        event.preventDefault();event.stopPropagation();
        (this.preferred() || this.list.firstElementChild).click();
        return;
      }
      if (!option && !['PageDown','PageUp','ArrowDown','ArrowUp'].includes(event.key)) return;
      const index=option?.index ?? start;
      let at;
      switch (event.key) {
        case 'Home': at=0;break;
        case 'End': at=rows.length-1;break;
        case 'PageUp': at=Math.max(0,index-stepPageSize);break;
        case 'PageDown': at=Math.min(rows.length-1,index+stepPageSize);break;
        case 'ArrowLeft': case 'ArrowUp': at=(index+rows.length-1)%rows.length;break;
        case 'ArrowRight': case 'ArrowDown':
          at=option?(index+1)%rows.length:this.options.get(this.preferred())?.index ?? start;
          break;
        default: return;
      }
      event.preventDefault();event.stopPropagation();
      if (at<start || at>=start+stepPageSize) this.showChoices(at);
      const target=this.list.children[at-this.menu.start];
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'nearest',inline:'nearest',container:'nearest'});
    }
    // The viewport replaces its visible SVG and cards while panning. Keep only keys.
    paintPreview(active=true) {
      if (!this.highlight) return;
      const {pair,key,choice}=this.highlight;
      choice.classList.toggle('step-preview',active);
      this.view.paths?.get(pair.key)?.classList.toggle('step-preview',active);
      this.view.cards?.get(key)?.classList.toggle('step-preview',active);
    }
    preview(choice) {
      const option=this.options?.get(choice);
      if (option && this.view.relation) this.view.previewRelation();
      if (option===this.highlight) return;
      this.paintPreview(false);
      this.highlight=option;
      this.paintPreview();
      this.syncPeer();
    }
    linkRelations(mounted) {
      this.related=mounted;
      if (this.highlight) this.syncPeer();
    }
    // Match only mounted controls for the exact edge. Different case labels
    // can point to one statement, and the two filters have independent ranks.
    syncPeer() {
      const {relation}=this.view;
      let peer=this.related?.get(this.highlight?.pair);
      if (relation?.pair && this.options) {
        for (const option of this.options.values()) {
          if (option.pair===relation.pair) {peer=option.choice;break;}
        }
      }
      if (peer===this.peer) return;
      this.peer?.classList.remove('path-peer');
      this.peer=peer;
      peer?.classList.add('path-peer');
    }
    // Each outgoing/incoming array belongs to one layout and direction.
    // Keep text and reading position, never offscreen buttons or source handles.
    pathMenu(pairs,forward) {
      if (this.menus.has(pairs)) return this.menus.get(pairs);
      const all=pairs.map((pair,index)=>{
        const target=this.view.data.nodes.get(forward?pair.to:pair.from);
        const detail=pair.links[0].detail;
        const step=forward && detail?detail+' → '+target.name:target.name;
        return {pair,index,key:target.key,detail:forward && detail,statement:target.name,
          ...pathKey(target.row,step+' '+target.row.path,pair.links[0])};
      });
      const menu={all,rows:all,matches:all,start:0,query:'',queries:new Map()};
      this.menus.set(pairs,menu);
      return menu;
    }
    choose(pairs,direction) {
      this.dismiss();
      this.direction=direction;
      this.options=new Map();
      const {t}=this.view,forward=direction>0;
      (forward?this.next:this.previous).setAttribute('aria-expanded','true');
      const prompt=forward?t('选择下一条路径','Choose the next path'):t('选择上一步来源','Choose the preceding path');
      this.choices.setAttribute('aria-label',prompt);
      this.menu=this.pathMenu(pairs,forward);
      this.list=el('div','pan-step-list');
      this.displayChoices=pageRows(this.list,row=>this.makeChoice(row));
      this.choices.append(pairs.length>stepPageSize?this.searchTools(prompt):el('span','',prompt),this.list);
      this.choices.hidden=false;
      this.showChoices(this.menu.start);
      const focus=this.filter || this.preferred() || this.list.firstElementChild;
      focus.focus({preventScroll:true});
      this.filter?.select();
      this.revealPreferred();
    }
    preferred() {
      const match=this.list.querySelector('.step-hit,.step-anchor'),last=this.list.querySelector('.step-recent');
      return this.menu.followed ? last || match : match || last;
    }
    revealPreferred() {
      const last=this.preferred();
      if (!last || this.list.scrollHeight<=this.list.clientHeight) return;
      // The field stays put even when the browser reveals its text caret.
      const bounds=this.list.getBoundingClientRect(),box=last.getBoundingClientRect();
      this.list.scrollTop+=Math.min(box.top-bounds.top,(box.top+box.bottom-bounds.top-bounds.bottom)/2);
    }
    // The context view traverses source order. Keep the filtered index
    // separately, even after paging beyond the highlighted branch.
    focusMatch(at,around) {
      const menu=this.menu;
      const rows=around ? menu.all : menu.matches;
      menu.followed=false;
      menu.matchAt=at;
      menu.near=around ? menu.matches[at] : undefined;
      const index=menu.near?.index ?? at;
      if (rows!==menu.rows || index<menu.start || index>=menu.start+stepPageSize) {
        menu.rows=rows;
        this.showChoices(index);
      } else if (around) {
        const old=this.list.querySelector('.step-hit');
        old?.classList.remove('step-hit');
        old?.querySelector('.step-rank')?.remove();
        this.markMatch(this.list.children[index-menu.start]);
      }
      this.list.children[index-menu.start].focus({preventScroll:true});
      this.revealPreferred();
    }
    markMatch(choice) {
      const {matchAt,matches}=this.menu;
      const rank=matches.length>1 ? ' '+(matchAt+1)+'/'+matches.length : '';
      choice.classList.add('step-hit');
      const meta=choice.querySelector('.step-location');
      meta.insertBefore(el('small','step-rank',this.view.t('匹配','Match')+rank),meta.querySelector('small'));
    }
    seekMatch(delta) {
      const {matches,matchAt,near,start}=this.menu;
      const at=matchAt ?? (delta>0 ? start-1 : start);
      this.focusMatch((at+delta+matches.length)%matches.length,!!near);
    }
    filterChoices(query) {
      const {queries,all}=this.menu;
      const key=query.trim().toLowerCase();
      if (!key) return all;
      return cachedPaths(queries,key,()=>{
        const tests=pathFilters(key);
        return all.filter(row=>tests.every(test=>test(row)));
      });
    }
    searchTools(prompt) {
      const {t}=this.view,menu=this.menu;
      const input=this.filter=el('input','');
      input.type='search';
      input.value=menu.query;
      input.title=t('可输入 case 3、L20-40 或 L33:12','Try case 3, L20-40 or L33:12');
      input.placeholder=t('筛选分支、语句或行号','Filter branches, statements or lines');
      input.setAttribute('aria-label',prompt+' · '+input.placeholder);
      const bookmark=filterBookmark(t,menu,input,saved=>{
        if (this.filter!==input) return;
        menu.pending=undefined;
        menu.query=saved.query;
        menu.matches=this.filterChoices(saved.query);
        menu.matchAt=saved.matchAt;
        menu.near=saved.near ? menu.matches[saved.matchAt] : undefined;
        menu.followed=saved.followed;
        menu.rows=menu.near ? menu.all : menu.matches;
        this.showChoices(saved.start);
        this.list.scrollTop=saved.scroll;
      });
      const filter=()=>{
        if (this.filter!==input) return;
        bookmark.remember({start:menu.start,matchAt:menu.matchAt,near:!!menu.near,
          followed:menu.followed,scroll:this.list.scrollTop});
        menu.pending=menu.matches[menu.matchAt] ?? menu.pending;
        menu.near=undefined;
        menu.followed=false;
        menu.query=input.value;
        menu.matches=menu.rows=this.filterChoices(menu.query);
        menu.matchAt=menu.rows===menu.all && menu.recent ? undefined : retainedIndex(menu.matches,menu.pending);
        if (menu.matchAt!==undefined || menu.rows===menu.all) menu.pending=undefined;
        this.showChoices(menu.rows===menu.all && menu.recent ? menu.recent.index : menu.matchAt ?? 0);
        this.revealPreferred();
      };
      input.addEventListener('input',filter);
      const turnTo=at=>{
        menu.pending=undefined;
        this.showChoices(at);
      };
      const turn=(sign,label)=>{
        const control=button(sign<0?'‹':'›',()=>{
          if (!this.choices.contains(control)) return;
          turnTo(menu.start+sign*stepPageSize);
          if (control.disabled) input.focus({preventScroll:true});
        });
        control.title=label;
        control.setAttribute('aria-label',label);
        return control;
      };
      this.pages=pageSeek(t,input,t('跳到分支页','Go to branch page'),
        row=>row.detail || sourcePosition(this.view.data.nodes.get(row.key).row),turnTo);
      this.left=turn(-1,t('上一页','Previous page'));
      this.right=turn(1,t('下一页','Next page'));
      const seek=(delta,label,key)=>{
        const control=button(delta<0?'↑':'↓',()=>{
          if (this.filter===input && menu.near && menu.matches.length>1) this.seekMatch(delta);
        });
        control.title=label+' ('+key+')';
        control.setAttribute('aria-label',control.title);
        control.setAttribute('aria-keyshortcuts',key);
        return control;
      };
      this.matchControls=el('div','pan-step-matches',
        seek(-1,t('上一处匹配','Previous match'),'Shift+F3'),seek(1,t('下一处匹配','Next match'),'F3'));
      this.nearby=button('',()=>{
        if (this.filter!==input || !menu.matches.length || menu.matches.length===menu.all.length) return;
        this.focusMatch(menu.matchAt ?? menu.start,!menu.near);
      },'pan-step-nearby');
      this.locateRecent=button('↩',()=>{
        if (this.filter!==input || !menu.recent) return;
        const index=menu.rows===menu.all ? menu.recent.index : menu.rows.indexOf(menu.all[menu.recent.index]);
        if (index<0) {
          // Keep a bookmark when the previous choice is outside the filter.
          input.value='';
          filter();
        } else this.showChoices(index);
        menu.followed=true;
        const choice=this.list.querySelector('.step-recent');
        choice?.focus({preventScroll:true});
        this.revealPreferred();
      },'pan-locate-recent');
      this.locateRecent.append(el('span','',t('上次路径','Last path')));
      const group=el('div','pan-step-context',bookmark.restore,this.locateRecent,this.nearby,this.matchControls);
      return el('div','pan-step-search',this.pages.field,group,this.left,this.pages.control,this.right);
    }
    showChoices(at) {
      const {rows}=this.menu,{t,data}=this.view;
      const start=this.menu.start=Math.floor(at/stepPageSize)*stepPageSize;
      const end=Math.min(start+stepPageSize,rows.length);
      this.preview();
      this.options.clear();
      if (this.filter) {
        const around=Boolean(this.menu.near);
        const {matches,all}=this.menu;
        this.nearby.hidden=!matches.length || matches.length===all.length;
        this.matchControls.hidden=!around || matches.length<2;
        if (!around && !(this.menu.matchAt>=start && this.menu.matchAt<end)) this.menu.matchAt=undefined;
        this.nearby.textContent=around?t('仅匹配','Match only'):t('相邻','Nearby');
        this.nearby.title=around?t('只看匹配的路径','Show only the matching path'):t('查看相邻路径','Show nearby paths');
        this.left.disabled=start===0;
        this.right.disabled=end===rows.length;
        this.pages.update(rows,start);
        const recent=all[this.menu.recent?.index];
        this.locateRecent.hidden=!recent || rows.slice(start,end).includes(recent);
        if (!this.locateRecent.hidden) {
          this.locateRecent.title=[t('定位上次路径','Locate last path'),recent.detail || recent.statement,
            sourcePosition(data.nodes.get(recent.key).row)].join(' · ');
          this.locateRecent.setAttribute('aria-label',this.locateRecent.title);
        }
      }
      this.displayChoices(rows.slice(start,end));
      for (let index=start;index<end;index++) {
        const row=rows[index],choice=this.list.children[index-start];
        this.options.set(choice,{pair:row.pair,key:row.key,choice,index});
        choice.classList.toggle('step-anchor',!this.menu.near && index===this.menu.matchAt);
        choice.classList.remove('step-hit');
        choice.querySelector('.step-rank')?.remove();
        if (row===this.menu.near) this.markMatch(choice);
      }
      if (this.view.relation) this.syncPeer();
      this.list.scrollTop=0;
    }
    makeChoice({pair,key,detail,statement}) {
      const {t,data}=this.view,target=data.nodes.get(key);
      const text=el('span','step-statement');
      if (detail) text.append(el('strong','',detail),' → ');
      text.append(statement);
      const choice=button(text,()=>{
        if (this.options?.has(choice)) this.move(pair,this.direction);
      });
      const meta=el('span','step-location',sourcePosition(target.row));
      choice.append(' ',meta);
      if (pair===this.menu.recent?.pair) {
        choice.classList.add('step-recent');
        meta.append(' ',el('small','',t('上次路径','Last path')));
      }
      const route=pair.routeColor ?? pair.links[0].routeColor;
      if (route!==undefined) choice.dataset.flowRoute=route;
      choice.addEventListener('focus',()=>{
        if (!this.options?.has(choice)) return;
        if (!this.menu.near && this.menu.rows!==this.menu.all) {
          this.list.querySelector('.step-anchor')?.classList.remove('step-anchor');
          this.menu.matchAt=this.options.get(choice).index;
          choice.classList.add('step-anchor');
        }
        this.preview(choice);
      });
      choice.addEventListener('pointerenter',()=>{
        if (!this.options?.has(choice)) return;
        if (this.options.has(document.activeElement)) choice.focus({preventScroll:true});
        else this.preview(choice);
      });
      choice.title=this.view.edgeName(pair)+' · '+target.row.path+' · '+sourcePosition(target.row);
      return choice;
    }
    // The inspector can also show calls, data links and inactive edges.
    // Only links available in the stepper may extend its exact branch trail.
    followLink(pair,from) {
      if (this.layout!==this.view.layout || this.at!==from || this.walkable?.get(pair.key)!==pair) return;
      const direction=pair.from===from?1:-1;
      const choices=(direction>0?this.outgoing:this.incoming).get(from);
      if (!choices?.includes(pair)) return;
      this.recordMove(pair,direction);
      this.at=direction>0?pair.to:pair.from;
    }
    recordMove(pair,direction) {
      // Remember the exact arm (two cases can share a destination). Reading
      // backwards over a loop restores the arm taken on that iteration.
      const branches=this.outgoing.get(pair.from);
      if (branches?.length>1) {
        const menu=this.pathMenu(branches,true);
        // Reopening the picker follows the arm actually taken, even when
        // the user selected a neighbour of the original search hit.
        menu.followed=true;
        if (menu.recent?.pair!==pair) {
          menu.indices??=new Map(branches.map((branch,i)=>[branch,i]));
          const index=menu.indices.get(pair);
          if (index!==undefined) {
            menu.recent={pair,index};
            if (menu.rows===menu.all) menu.start=Math.floor(index/stepPageSize)*stepPageSize;
          }
        }
      }
      if (direction>0) {
        if (branches?.length>1) this.forks.push(this.trail.length);
        this.trail.push(pair.key);
      } else if (this.trail.at(-1)===pair.key) {
        this.trail.pop();
        if (this.forks.at(-1)===this.trail.length) this.forks.pop();
      } else this.clearTrail();
    }
    move(pair,direction) {
      this.recordMove(pair,direction);
      this.visit(direction>0?pair.to:pair.from);
    }
    visit(key) {
      const view=this.view,hadChoiceFocus=this.choices.contains(document.activeElement);
      const control=this.direction<0?this.previous:this.next;
      this.at=key;
      const box=view.layout.positions.get(key),camera=view.camera;
      const x=camera.x+box.x*camera.scale,y=camera.y+box.y*camera.scale;
      if (x<0 || y<0 || x+box.w*camera.scale>view.viewport.clientWidth || y+box.h*camera.scale>view.viewport.clientHeight)
        camera.center(box,true);
      view.select(key);
      if (hadChoiceFocus) {
        const fallback=control===this.previous?this.next:this.previous;
        (control.disabled?fallback:control).focus({preventScroll:true});
      }
      view.reveal(view.data.nodes.get(key).row,true);
    }
  }
  class panorama {
    constructor({t,reveal,details,lookup,history,activate,flow=false,stepActions,projection=false,onTrack,edgeCaption,locateInProject,onPick,selectionInspector}) {
      Object.assign(this,{t,reveal,details,lookup,history,activate,flow,stepActions,projection,onTrack,edgeCaption,locateInProject,onPick,selectionInspector});
      this.watched=new Set();
      this.root=el('section','project-panorama');this.scene=el('div','pan-scene');
      this.viewport=el('div','pan-viewport',this.scene);this.viewport.setAttribute('aria-label',t('关系画布','Relationship canvas'));
      this.closeTip=D.hover(this.viewport,flow?420:0);
      this.camera=D.camera(this.viewport,this.scene,t,()=>this.layout,()=>this.paint(),()=>this.cameraTargets());
      this.overlay=el('input');this.overlay.type='checkbox';this.overlay.checked=true;
      this.overlay.onchange=()=>{
        const modules=this.modules;
        if (modules?.ready) {
          modules.refresh();
          if (modules.mode==='overview') return modules.overview(false);
          if (modules.mode==='local') return modules.index.owner.has(modules.anchor)?modules.focus(modules.anchor,false):modules.overview(false);
        }
        const anchor=this.selected;
        this.arrange();
        if (anchor!==undefined && this.selected===undefined) this.camera.reset();
      };
      this.caption=el('small','pan-caption');
      const locate=button(t('定位文件','Locate file'),()=>this.focus_file(this.uri,this.line,0,true));
      this.overlayLabel=el('label','',this.overlay,t('并发关系','Concurrency overlay'));
      this.overlayLabel.hidden=flow || projection;
      const tools=el('div','pan-tools',this.overlayLabel,this.caption,
        ...(flow || projection?[]:[locate]),this.camera.controls);
      if (flow) {
        this.flowSteps=new flow_steps(this,tools);
        this.relationshipsVisible=true;this.collapsedBlocks=new Set();
        this.relationshipToggle=button('',()=>this.toggleRelationships());
        this.relationshipToggle.hidden=true;this.caption.after(this.relationshipToggle);
        this.readingSize=button(t('阅读大小','Reading size'),()=>this.readFromEntry());
        this.readingSize.hidden=true;this.camera.controls.prepend(this.readingSize);
      }
      this.info=el('section','pan-inspector');this.info.setAttribute('aria-label',t('选中项详情','Selection details'));
      this.root.append(tools,this.viewport,this.info);
      if (flow) this.camera.controls.append(D.paneToggle(this.root,this.camera,t));
      if (!flow && !projection) {
        this.scope='application';
        this.applicationButton=button(t('应用设计全景','Application design'),()=>this.set_scope('application'));
        this.buildButton=button(t('完整构建','Full build'),()=>this.set_scope('build'));
        this.scopes=el('div','pan-scope',this.applicationButton,this.buildButton);
        this.scopes.hidden=true;
        this.scopes.setAttribute('role','group');this.scopes.setAttribute('aria-label',t('全景范围','Panorama scope'));
        tools.before(this.scopes);
        const legend=el('div','pan-legend');
        for (const [kind,zh,en] of [['call','调用','Call'],['irq','中断','IRQ'],['io','任务与传递','Task / transfer'],['callback','回调绑定','Callback binding'],['ref','待解析','Unresolved']])
          legend.append(el('span',kind,t(zh,en)));
        this.viewport.after(legend);
        if (globalThis.ZephyrPanoramaModules) {
          this.modules=new ZephyrPanoramaModules(this);this.modules.toolbar.hidden=true;
        }
      }
    }
    show_projection(data,centerKey,context,title) {
      const changed=this.context!==context;
      if (changed) Object.assign(this.camera,{x:0,y:0,scale:1,fitted:false});
      this.flowSteps?.reset();
      const previous=this.data;
      const resolve=key=>{
        const ref=signature(previous?.nodes.get(key));
        return ref && data.groups.get(ref[0])?.nodes.find(n=>same(signature(n),ref))?.key;
      };
      const pair=this.layout?.pairs.get(this.edge);
      this.selected=changed?undefined:resolve(this.selected);
      const identity=pair && [resolve(pair.from),resolve(pair.to),pair.kind];
      if (pair?.kind==='flow') identity.push(pair.links[0].label || '');
      this.edge=!changed && identity?JSON.stringify(identity):undefined;
      this.context=context;this.projectionSource=this.data=data;this.main=centerKey;
      this.caption.textContent=title;
      this.arrange();
      if (changed || (this.selected===undefined && !this.edge)) this.select(centerKey,true,false);
    }
    kind(n){return n.inlineFold?this.t('已折叠语句','Folded statements'):this.t(...(flowKinds[n.control] || kindNames[n.kind] || kindNames.step));}
    description(n){return [this.kind(n)+' · '+n.name,siteNode(n)?expression(n.row):'',D.guard_text(n.row,this.t),buildCaption(n,this.t),n.detail,...unresolvedNotes(n,this.t),n.row.path+' · '+sourcePosition(n.row)].filter(Boolean).join('\n');}
    source(n){this.reveal(n.row);}
    nodeActions(n) {
      const actions=[[this.t('查看详情','Show details'),()=>this.select(n.key)],
        [this.t('聚焦此节点','Center on this node'),()=>this.select(n.key,true)],
        [siteNode(n)?this.t('打开调用点','Open call site'):this.t('打开源码','Open source'),()=>this.source(n)]];
      if (n.kind==='site') {
        const target=this.data.nodes.get(n.target);
        if (target) actions.push([this.t('打开实现','Open implementation'),()=>this.source(target)]);
      } else if (siteNode(n) && this.lookup && n.row.direction==='call') actions.push([this.t('查找定义','Find definition'),()=>this.lookup(n.row)]);
      if (n.kind==='fn' && this.details) for (const [mode,zh,en] of [['out','查看被调函数','Show callees'],['in','查看调用方','Show callers'],['flow','查看函数流程','Show control flow']])
        actions.push([this.t(zh,en),()=>this.details(n.row,mode)]);
      if (Number.isInteger(n.row.step) && this.stepActions) actions.push(...this.stepActions(n.row));
      if (this.locateInProject) actions.push([this.t('在工程全景中定位','Locate in project panorama'),()=>this.locateInProject(n)]);
      const uml=this.umlAction?.(n);if (uml) actions.push(uml);
      if (this.modules?.mode==='local' && this.modules.index.owner.has(n.key)) actions.push([this.t('展开相邻关系','Explore adjacent relationships'),()=>this.modules.focus(n.key)]);
      if (this.onTrack && (n.row.trackKey || n.row.trackedKey)) actions.push([this.t('跟踪对象','Track object'),()=>this.onTrack(n.row.trackKey || n.row.trackedKey)]);
      return actions;
    }
    edgeName(pair) {
      const src=this.data.nodes.get(pair.from),dst=this.data.nodes.get(pair.to);
      return D.endpoints(src.name,dst.name,pair.kind);
    }
    edgeActions(pair) {
      return [[this.t('查看关系','Inspect relationship'),()=>this.selectEdge(pair)],
        [this.t('定位起点','Go to source node'),()=>this.select(pair.from,true)],
        [this.t('定位终点','Go to destination node'),()=>this.select(pair.to,true)],
        ...pair.links.flatMap(link=>{
          const where=' · '+link.row.path+' '+sourcePosition(link.row);
          const actions=[[this.t('打开位置','Open location')+where,()=>this.reveal(link.row)]];
          if (this.locateInProject) actions.push([this.t('在工程全景中定位','Locate in project panorama')+where,()=>this.locateInProject(link)]);
          return actions;
        })];
    }
    captureReading() {
      return {
        calls:this.inlineCalls?.snapshot?.(),blocks:[...this.collapsedBlocks],relationships:this.relationshipsVisible,
        ...this.captureCamera()
      };
    }
    restoreReading(reading) {
      if (this.relationshipsVisible===reading.relationships && reading.blocks.length===this.collapsedBlocks.size &&
        reading.blocks.every(key=>this.collapsedBlocks.has(key)) && this.inlineCalls?.matches?.(reading.calls)) return;
      this.relationshipsVisible=reading.relationships;
      this.collapsedBlocks=new Set(reading.blocks);
      if (!this.inlineCalls?.restore?.(reading.calls)) this.arrange();
    }
    captureCamera() {
      const {x,y,scale}=this.camera;
      return {x:x-(this.pathNav?.frameCenter || 0),y,scale};
    }
    restoreCamera({x,y,scale}) {
      Object.assign(this.camera,{x:x+(this.pathNav?.frameCenter || 0),y,scale,fitted:false});
      this.camera.apply();
    }
    bookmark() {
      if (this.modules?.mode==='overview') return this.modules.bookmark();
      const node=this.data.nodes.get(this.selected),edge=this.layout.pairs.get(this.edge);
      if (!node && !edge) return;
      const n=signature(node),a=edge && signature(this.data.nodes.get(edge.from)),b=edge && signature(this.data.nodes.get(edge.to)),k=edge?.kind;
      const context=this.context,label=edge?.links[0].detail,scope=this.scope,app=this.model?.applicationUri;
      const modules=this.modules,local=modules?.mode==='local',anchor=local && signature(modules.full.nodes.get(modules.anchor));
      const savedGraph=this.blockGraph,reading=this.functionBody && this.relations && this.captureReading();
      this.history?.visit(JSON.stringify([this.flow,context,scope,app,anchor,n,a,b,k,label]),()=>{
        if (!this.data || this.context!==context || this.model?.applicationUri!==app) return false;
        if (scope!==this.scope) this.set_scope(scope,false);
        if (reading && this.functionBody && this.relations && this.blockGraph===savedGraph) {
          this.restoreReading(reading);
        }
        const resolve=ref=>(modules?.full || this.data).groups.get(ref[0])?.nodes.find(item=>same(signature(item),ref));
        const chosen=n && resolve(n),from=a && resolve(a),to=b && resolve(b);
        if (!chosen && (!from || !to)) return false;
        this.activate?.();
        if (local) {
          const focus=resolve(anchor);if (!focus) return false;
          modules.focus(focus.key,false);
        } else if (modules && modules.mode!=='flat') {
          modules.mode='flat';this.data=modules.full;modules.setTools();this.arrange();
        }
        if (chosen) {this.select(chosen.key,!local);if (local) this.center(chosen.key);}
        else {
          if (!this.overlay.checked && !this.flow) {this.overlay.checked=true;this.arrange();}
          const pair=[...this.layout.pairs.values()].find(p=>p.from===from.key && p.to===to.key && p.kind===k && (!this.flow || p.links[0].detail===label));
          if (!pair) return false;
          this.center(from.key);this.selectEdge(pair);
        }
        if (reading) this.restoreCamera(reading);
      });
    }
    update(model) {
      const pending=this.pendingFocus;
      this.apply_model(model);
      if (model.status==='ready' && pending && this.catalog?.groups.has(pending.uri))
        this.focus_file(pending.uri,pending.line,pending.column,true,pending.remember);
    }
    set_scope(scope,remember=true,reset=false) {
      if (!this.scopes || this.scope===scope && !reset) return;
      const bookmark=this.bookmarkLevel || (()=>this.bookmark());
      if (remember && this.data) bookmark();
      this.scope=scope;
      if (reset) {this.uri=this.pendingFocus=undefined;this.line=1;}
      if (!this.model || !this.catalog) {this.scopeChanged?.(reset);return;}
      if (this.modules) {this.modules.mode='flat';this.modules.anchor=this.modules.choice=undefined;}
      this.selected=this.edge=undefined;this.data=undefined;
      this.apply_model(this.model,true);
      this.scopeChanged?.(reset);
      if (remember && this.data) bookmark();
    }
    apply_model(model,reuse=false) {
      if (model.status!=='ready') {this.clear(this.t('索引尚未就绪','Index unavailable'));return;}
      const first=!this.data,previous=this.data?.nodes.get(this.selected),old=this.layout?.pairs.get(this.edge);
      const ends=old && [signature(this.data.nodes.get(old.from)),signature(this.data.nodes.get(old.to))];
      const modules=this.modules,anchor=signature(modules?.full?.nodes.get(modules.anchor));
      if (this.model && this.model.applicationUri!==model.applicationUri) this.scope='application';
      this.model=model;
      const root=file=>!!file && (file.applicationRoot ?? file.application ?? (model.applicationUri && file.uri.startsWith(model.applicationUri+'/')));
      if (!reuse) {
        const watched=new Set(this.watched),rootFiles=new Set((model.files || []).filter(root).map(f=>f.uri));
        for (const obj of model.trackedObjects || []) if (!obj.detailOnly && (rootFiles.has(obj.uri) || obj.uses.some(use=>rootFiles.has(use.uri)))) watched.add(obj.key);
        const catalog=ZephyrPanoramaModel(model,this.t,watched);
        this.catalog=ZephyrPanoramaModel.conditional_paths(catalog,this.t);
        this.appGraph=ZephyrPanoramaModel.conditional_paths(ZephyrPanoramaModel.application(catalog,root),this.t);
      }
      const scoped=this.scopes && (model.applicationUri || (model.files || []).some(f=>f.application || typeof f.applicationRoot==='boolean'));
      const application=scoped && this.scope==='application';
      this.data=application?this.appGraph:this.catalog;
      if (this.scopes) {
        this.scopes.hidden=!scoped;
        this.applicationButton.setAttribute('aria-pressed',String(!!application));this.buildButton.setAttribute('aria-pressed',String(!application));
      }
      const functions=model.functions.filter(fn=>this.data.nodes.has(fn.id));
      this.main=(functions.find(fn=>fn.name==='main' && root(this.data.groups.get(fn.uri)?.document)) || functions.find(fn=>fn.name==='main') || functions[0])?.id;
      this.caption.textContent=this.t('函数 ','Functions ')+functions.length;
      const resolve=ref=>ref && this.data.groups.get(ref[0])?.nodes.find(n=>same(signature(n),ref))?.key;
      this.selected=resolve(signature(previous));this.edge=old && JSON.stringify([resolve(ends[0]),resolve(ends[1]),old.kind]);
      if (modules) {
        modules.prepare(model,this.data,functions.length);
        if (modules.mode==='overview') {
          const owner=modules.index.owner.get(this.data.groups.get(this.uri)?.nodes[0]?.key) || modules.index.owner.get(this.main);
          modules.overview(false,modules.choice || owner);return;
        }
        if (modules.mode==='local') {
          const key=resolve(anchor),selected=this.selected,bookmarkedEdge=this.edge;
          if (key===undefined) {modules.overview(false);return;}
          modules.focus(key,false);
          if (this.layout.pairs.has(bookmarkedEdge)) {this.edge=bookmarkedEdge;this.selected=undefined;this.mark();this.inspect();}
          else if (this.data.nodes.has(selected)) this.select(selected,false,false);
          return;
        }
        modules.setTools();
      }
      this.arrange();
      if (first || (this.selected===undefined && !this.edge)) {
        const uri=this.data.groups.has(this.uri)?this.uri:this.data.nodes.get(this.main)?.file.uri;
        this.focus_file(uri,this.line,0,true,first && !this.root.hidden);
        if (application && first && this.layout.positions.size<=8) this.camera.fit();
      }
      if (application && !this.data.nodes.size) this.info.replaceChildren(el('small','',this.t('当前应用没有已索引的执行符号。','No execution symbols were indexed for this application.')));
    }
    focus_object(item) {
      if (!this.model || !item) return;
      if (!this.watched.has(item.key)) {this.watched.add(item.key);this.update(this.model);}
      const key=item.kernelId ?? 'data:'+item.key;
      if (!this.data?.nodes.has(key) && this.scope==='application' && this.catalog?.nodes.has(key)) this.set_scope('build',false);
      if (this.modules?.ready && this.modules.mode!=='flat') this.modules.focus(key);
      else this.select(key,true);
    }
    clear_drawing() {
      this.visibleLayout=this.visibleItems=this.drawn=undefined;
      this.cards=this.paths=this.returnPaths=this.wires=undefined;
      this.closeTip();this.scene.replaceChildren();
    }
    clear(message) {
      this.checks?.set(undefined,undefined);
      this.clear_drawing();
      this.flowSteps?.reset();
      if (this.flow && this.data) {
        const pair=this.layout?.pairs.get(this.edge);
        const ref=key=>signature(this.data.nodes.get(key));
        this.flowSelection={node:ref(this.selected),from:pair && ref(pair.from),to:pair && ref(pair.to),kind:pair?.kind,label:pair?.links[0].label};
      }
      this.data=this.catalog=this.appGraph=this.layout=this.functionBody=undefined;this.selected=this.edge=undefined;
      if (this.flow) {this.overlayLabel.hidden=true;this.relationshipToggle.hidden=true;this.readingSize.hidden=true;}
      if (this.modules) {this.modules.ready=false;this.modules.toolbar.hidden=true;}
      this.previewRelation();
      this.info.replaceChildren();this.caption.textContent=message;
    }
    projectGraph(fn,graph) {
      const group={uri:fn.uri,path:fn.path,nodes:[]},nodes=new Map(),edges=[];
      const calls=statementCalls(fn.calls || []),arms=new Map();
      for (const item of graph.nodes) {
        for (const scope of item.inlineScopes || []) {
          if (!arms.has(scope.owner)) arms.set(scope.owner,new Set());
          arms.get(scope.owner).add(scope.arm);
        }
        const row={...fn,line:item.line,column:item.column,endLine:item.endLine,endColumn:item.endColumn,
          sites:calls(item),step:item.id};
        row.macros=[...new Set(row.sites.flatMap(site=>site.macros || []))];
        const detail=row.sites.filter(site=>site.linkedArchive).map(site=>site.name+' · '+site.linkedArchive);
        if (item.id===graph.entry && graph.projectedConditions?.length) {
          const labels=graph.projectedConditions.map(c=>c.label+' · L'+c.line);
          detail.push(this.t('已按当前构建解析','Resolved for this build')+' · '+labels.join(', '));
        }
        const loop=nodes.get(item.enclosingLoop);
        if (loop) detail.unshift(this.t('循环体','Loop body')+' · '+loop.name+' · '+sourcePosition(loop.row));
        if (item.unreachable) detail.unshift(this.t('从函数入口不可达','Unreachable from function entry'));
        const n={key:item.id,kind:item.kind,control:item.control,hasElse:item.hasElse,sharedElse:item.sharedElse,enclosingLoop:item.enclosingLoop,
          inlineOrder:item.inlineOrder,inlineScopes:item.inlineScopes,unreachable:item.unreachable===true,bareReturn:item.bareReturn,
          compileState:item.compileState,conditionState:item.conditionState,buildEvidence:graph.buildEvidence,
          name:item.kind==='end'?this.t('出口','Exit'):item.header || item.name,row,file:group,detail:detail.join('\n')};
        if (item.compileState && this.pathNav) {
          for (const site of row.sites) this.pathNav.sources.recordState(site,item.compileState);
        }
        group.nodes.push(n);nodes.set(n.key,n);
      }
      for (const e of graph.edges) edges.push({...e,kind:'flow',row:nodes.get(e.from).row,detail:flowLabel(e,this.t,nodes.get(e.from),nodes.get(e.to))});
      for (const edge of edges) if (edge.role==='unmatched') nodes.get(edge.from).noDefault=true;
      for (const n of nodes.values()) if (n.control==='if' && Array.isArray(n.inlineScopes)) {
        const body=arms.get(n.key);
        n.emptyArms=[!body?.has('yes') && this.t('真分支为空','Empty true arm'),
          n.hasElse && !n.sharedElse && !body?.has('no') && this.t('else 为空','Empty else')].filter(Boolean);
      }
      return {entry:graph.entry,data:{nodes,groups:new Map([[fn.uri,group]]),edges}};
    }
    control(graph,fn,applicationPath=false) {
      if (!graph?.nodes) {
        const msg=graph?.issue==='compiler'?this.t('编译器在此函数中报告错误。','The compiler reported an error in this function.'):
          graph?.issue==='stale'?this.t('源码已变更，正在等待工程索引更新。','Source changed. Waiting for the project index.'):
          graph?.issue==='conditional'?this.t('此函数包含尚未确定的条件编译分支。','This function contains unresolved preprocessor branches.'):
          this.t('当前源码尚无法生成可靠的流程图。','A reliable flowchart is unavailable for this source.');
        this.clear(msg);return;
      }
      const context=JSON.stringify([fn.uri,fn.name,fn.line]),changed=this.context!==context;
      this.context=context;this.main=graph.entry;this.uri=fn.uri;
      if (changed || this.blockGraph!==graph) {this.collapsedBlocks.clear();this.inlineAnchor=undefined;this.flowSteps?.reset();}
      this.blockGraph=graph;
      this.functionBody={id:fn.id,fn,...this.projectGraph(fn,graph)};
      this.prepareLayout();
      // A re-index can assign different numeric step IDs. Restore the source
      // identity first, so the inspector follows the same item as the viewport.
      const saved=!changed && this.flowSelection;
      this.flowSelection=undefined;
      if (saved) {
        const locate=ref=>ref && this.data.groups.get(ref[0])?.nodes.find(n=>same(signature(n),ref))?.key;
        this.selected=locate(saved.node);
        const from=locate(saved.from),to=locate(saved.to);
        const identity=[from,to,saved.kind];
        if (saved.kind==='flow') identity.push(saved.label || '');
        const key=JSON.stringify(identity);
        if (this.layout.pairs.has(key)) this.edge=key;
      }
      const reset=changed || !this.data.nodes.has(this.selected) && !this.edge;
      if (reset) {this.selected=graph.entry;this.edge=undefined;}
      this.caption.textContent=fn.name;
      if (reset) Object.assign(this.camera,{x:0,y:0,scale:1,fitted:false});
      this.arrange(true);
      if (reset) {
        const body=this.layout.controlBounds || {x:0,y:0,w:this.layout.w,h:this.layout.h};
        const entry=this.layout.positions.get(graph.entry);
        if (applicationPath && this.data.nodes.get(graph.entry)?.inlineDepth!==undefined && entry && this.viewport.clientWidth) {
          this.readFromEntry();
          return false;
        } else if (body && this.viewport.clientWidth && this.viewport.clientHeight) {
          this.camera.scale=Math.min(1,(this.viewport.clientWidth-12)/body.w,(this.viewport.clientHeight-12)/body.h);
          if (this.camera.scale>=.68) this.camera.center(body);
        } else this.camera.reset();
        if (this.camera.scale<.68) {
          const decision=applicationPath && graph.nodes.find(n=>n.kind==='decision' && !n.unreachable);
          if (decision) this.select(decision.id,false,false);
          this.camera.center(this.layout.positions.get(decision?decision.id:graph.entry));
        }
      }
      return Boolean(saved && !reset);
    }
    readFromEntry() {
      const width=this.viewport.clientWidth,body=this.layout?.controlBounds,entry=this.layout?.positions.get(this.main);
      if (!width || !body || !entry) return;
      let left=(width-body.w)/2;
      if (body.w>width) {
        left=body.w<=width?8:Math.min(12,Math.max(width-body.w-12,width/2-entry.x-entry.w/2));
      }
      Object.assign(this.camera,{scale:1,x:left,y:8,fitted:false});this.camera.apply();
    }
    cameraTargets() {
      if (this.modules?.mode==='overview') {
        const table=this.modules.table;
        return [table?.querySelector('[aria-pressed=true]') || table?.querySelector('.pan-axis')];
      }
      if (!this.layout) return [];
      const {pairs,positions}=this.layout,pair=pairs.get(this.edge);
      if (pair) return [positions.get(pair.from),positions.get(pair.to)];
      return [positions.get(this.selected) || positions.get(this.main) || positions.values().next().value];
    }
    prepareLayout() {
      if (this.functionBody) {
        const {id,fn}=this.functionBody;
        this.readingSize.hidden=!this.relations;
        this.relationshipToggle.hidden=!this.relations;
        this.updateRelationships();
        this.viewport.setAttribute('aria-label',this.t('函数流程图','Function control flow'));
        let control=this.functionBody;
        if (globalThis.ZephyrProjectInlineFlow && this.inlineCalls) {
          control=ZephyrProjectInlineFlow.compose({root:fn,graphs:new Map([[id,this.functionBody]]),
            functions:this.inlineCalls.functions,calls:this.inlineCalls,collapsedBlocks:this.collapsedBlocks,t:this.t,
            projectGraph:(child,graph)=>this.projectGraph(child,graph)});
        }
        this.data=control.data;this.layout=control.layout || ZephyrPanoramaLayout(control.data,true,this.main,true);
        this.viewport.classList.toggle('standard-flowchart',!!control.layout);
        return;
      }
      if (this.data.type==='activity' && globalThis.ZephyrProjectInlineFlow) {
        const data=this.projectionSource,root=data.nodes.get(this.main).row;
        const graph={entry:this.main,data};
        const projection=ZephyrProjectInlineFlow.compose({root,graphs:new Map([[root.id,graph]])});
        const {layout}=projection;
        if (projection.localFinals) {this.data=projection.data;this.layout=layout;return;}
        if (layout.returnBuses.length) {this.layout=layout;return;}
      }
      this.layout=ZephyrPanoramaLayout(this.data,this.overlay.checked,this.modules?.mode==='local'?this.modules.anchor:this.main,this.flow);
    }
    toggleRelationships() {
      this.relationshipsVisible=!this.relationshipsVisible;
      this.updateRelationships();
    }
    updateRelationships() {
      this.relationshipToggle.setAttribute('aria-expanded',String(this.relationshipsVisible));
      this.relationshipToggle.textContent=this.relationshipsVisible?this.t('收起调用关系','Hide call relationships'):this.t('展开调用关系','Show call relationships');
      this.pathNav?.visibility();
    }
    inlineChanged() {
      if (!this.functionBody) return;
      const anchor=this.inlineAnchor ?? this.selected;
      const before=this.layout.positions.get(anchor),cam=this.camera;
      cam.fitted=false;this.prepareLayout();
      const after=this.layout.positions.get(anchor);
      if (before && after) {cam.x+=(before.x-after.x)*cam.scale;cam.y+=(before.y-after.y)*cam.scale;}
      this.arrange(true);cam.apply();
    }
    arrange(prepared=false) {
      if (!this.data) return;
      if (!prepared) this.prepareLayout();
      if (!this.layout.pairs.has(this.edge)) this.edge=undefined;
      if (!this.layout.positions.has(this.selected)) this.selected=undefined;
      // A hidden viewport cannot repaint. Discard old card handlers before
      // selection is restored against a different revision of the graph.
      if (!this.viewport.clientWidth) this.clear_drawing();
      else {this.drawn=undefined;this.paint();}
      this.inspect();
      if (this.camera.fitted) this.camera.fit();
    }
    focus_file(uri,line,column,force=false,remember=force) {
      if (force && !this.scopes?.hidden && this.scope==='application' && this.catalog?.groups.has(uri)) {
        const fn=this.catalog.groups.get(uri).nodes.find(n=>n.kind==='fn' && n.row.line<=line && n.row.end>=line);
        if (!this.appGraph.groups.has(uri) || fn && !this.appGraph.nodes.has(fn.key)) {
          if (remember && this.data) this.bookmark();
          this.set_scope('build',false);
        }
      }
      if (this.pendingFocus && uri!==this.pendingFocus.uri) this.pendingFocus=undefined;
      const changed=this.uri!==uri;this.uri=uri;this.line=line;
      if (force && uri) this.pendingFocus=this.data?.groups.has(uri)?undefined:{uri,line,column,remember};
      if (!this.layout) return;
      const modules=this.modules,group=this.data.groups.get(uri),fn=group?.nodes.find(n=>n.kind==='fn' && n.row.line<=line && line<=n.row.end);
      if (!force && modules?.mode!=='overview') {
        const site=group?.nodes.filter(n=>siteNode(n) && n.row.line===line && n.row.column<=column && this.layout.positions.has(n.key))
          .sort((a,b)=>b.row.column-a.row.column)[0];
        if (site) {
          if (!this.edge && site.key!==this.selected) this.select(site.key,false,false);
          return;
        }
      }
      if (modules?.mode==='overview' || modules?.mode==='local') {
        const best=fn || group?.nodes.find(n=>n.key===this.main) || group?.nodes.find(n=>n.kind==='fn') || group?.nodes[0];
        if (force && best) modules.focus(best.key,remember);
        else if (modules.mode==='overview') {
          if (!force && modules.index.cells.has(modules.choice)) return;
          if (best && (changed || !modules.choice)) modules.choose(modules.index.owner.get(best.key),false);
          else if (!best && group?.document && (changed || force)) {
            modules.choose(undefined,false);this.inspect();
          }
        } else if (force && group?.document) {this.selected=this.edge=undefined;this.mark();this.inspect();}
        return;
      }
      if (!force && !changed && (this.edge || !fn || fn.key===this.selected)) return;
      const node=fn || group?.nodes.find(n=>n.key===this.main) || group?.nodes.find(n=>this.layout.positions.has(n.key));
      if (node) this.select(node.key,true,remember);
      else {this.selected=this.edge=undefined;this.mark();this.inspect();}
    }
    select(key,center=false,remember=true) {
      if (this.modules?.ready && this.modules.mode!=='flat' && (this.modules.mode==='overview' || !this.data.nodes.has(key) || center && this.modules.anchor!==key && this.modules.index.owner.has(key))) {
        this.modules.focus(key,remember);return;
      }
      if (!this.layout.positions.has(key)) {this.overlay.checked=true;this.arrange();}
      const n=this.data.nodes.get(key);if (!n) return;
      this.selected=key;this.edge=undefined;
      if (center) this.center(key);
      this.pathNav?.follow(n);
      this.mark();this.inspect();if (remember) {this.bookmark();this.onPick?.(n);}
    }
    center(key) {
      const box=this.layout.positions.get(key);this.needsCenter=!this.viewport.clientWidth;
      if (!box || this.needsCenter) return;
      const peers=this.layout.adjacent.get(key) || [];
      const anchor={...box};
      if (peers.length) {
        const next=this.layout.positions.get(peers[0][0]);
        if (next && Math.abs(next.x-box.x)+box.w<this.viewport.clientWidth*.95) anchor.x+=(next.x-box.x)/2;
      }
      this.camera.center(anchor);
    }
    selectEdge(pair,remember=true) {
      this.selected=undefined;this.edge=pair.key;
      this.pathNav?.follow();
      this.mark();this.inspect();
      if (remember) {this.bookmark();this.onPick?.(pair);}
    }
    paint(pane=this) {
      const layout=pane.layout,c=pane.camera;
      if (this.modules?.mode==='overview') {this.modules.adapt();return;}
      if (!layout || !c || !pane.viewport.clientWidth) return;
      const w=pane.viewport.clientWidth/c.scale,h=pane.viewport.clientHeight/c.scale,x=-c.x/c.scale,y=-c.y/c.scale;
      const old=pane.drawn;
      // A call drawer borrows vertical space from the expanded canvas.
      // Keep the covered scene at the same zoom until the drawer closes.
      const reading=pane.pathNav?.drawer && old?.scale===c.scale;
      if (old && old.w<=w*3 && (old.h<=h*3 || reading) &&
          x>=old.x && y>=old.y && x+w<=old.x+old.w && y+h<=old.y+old.h) return;
      const r=pane.drawn={x:x-w/2,y:y-h/2,w:w*2,h:h*2,scale:c.scale};
      const inView=b=>b.x+b.w>=r.x && b.y+b.h>=r.y && b.x<=r.x+r.w && b.y<=r.y+r.h;
      pane.closeTip();pane.scene.replaceChildren();
      pane.wires=D.layer('pan-wires');pane.wires.root.setAttribute('width',layout.w);pane.wires.root.setAttribute('height',layout.h);
      pane.scene.append(pane.wires.root);pane.cards=new Map();pane.paths=new Map();pane.returnPaths=new Map();
      if (layout!==pane.visibleLayout) {
        pane.visibleItems=visibilityIndex(layout);pane.visibleLayout=layout;
      }
      for (const {type,item,box} of pane.visibleItems(inView)) {
        if (type==='edge') this.drawEdge(item,pane);
        else if (type==='stem') this.drawMergeStem(item);
        else if (type==='bus') this.drawReturnBus(item);
        else this.drawNode(this.data.nodes.get(item),box,pane);
      }
      this.mark();
    }
    drawNode(n,box,pane=this) {
      const standard=n.inlineDepth!==undefined && this.data.type!=='activity';
      if (box.startsUnreachable) {
        const marker=el('small','pan-unreachable-label',this.t('从函数入口不可达','Unreachable from function entry'));
        Object.assign(marker.style,{left:box.x+'px',top:(box.y-25)+'px',width:box.w+'px'});this.scene.append(marker);
      }
      const tag={do:'↻',goto:'⇢',label:'⚑',break:'↗',continue:'↻',return:'↩'}[n.control] ??
        {fn:'ƒ',task:'T',irq:'IRQ',object:'⇄',global:'v',ref:'↗',library:'ƒ',site:'↗',decision:'◇',jump:'↪',start:'▷',end:'◉',step:'',opaque:'?','guard-runtime':'◇','guard-preprocessor':'#'}[n.kind];
      const title=n.bareReturn?this.t('函数出口','Function exit'):n.kind==='start' && standard && n.row.signature?n.row.signature:n.name;
      const heading=el('strong','',siteNode(n)?expression(n.row):title);
      if (box.labelLines) heading.replaceChildren(...box.labelLines.map(line=>el('span','pan-condition-line',line)));
      if (!n.inlineFold && !n.bareReturn && n.kind!=='end' && n.kind!=='module') {
        const kind={fn:'function',start:'function',library:'function',site:'function',object:'object',global:'object',task:'object',irq:'macro'}[n.kind];
        globalThis.ZephyrDiagramSyntax?.mark(heading,n.row.path,kind);
      }
      const name=el('span','pan-text',heading);
      if (n.accessSummary) name.append(el('small','',n.accessSummary));
      const branch=D.branch_label(box.branch,this.t);
      if (branch) name.prepend(el('small','pan-arm',branch));
      if (n.inlineFold) name.querySelector('strong').textContent='▸ '+this.t('展开 ','Expand ')+n.inlineFold.count+this.t(' 条语句',' statements');
      if (n.kind==='irq' && n.row.handler) name.append(el('small','',n.row.handler));
      if (siteNode(n)) name.append(el('small','',[sourcePosition(n.row),n.kind==='library'?n.row.linkedArchive:n.detail].filter(Boolean).join(' · ')));
      if (siteNode(n) && n.row.macros?.length) name.append(D.guard_badges({macros:n.row.macros},this.t));
      if (n.kind.startsWith('guard-')) name.append(el('small','',this.kind(n)+' · '+sourcePosition(n.row)));
      const card=button(name,()=>{
        if (n.inlineFold) return this.toggleBlock(n,n.inlineFold.key);
        this.select(n.key);
      },'diagram-node pan-node '+n.kind);
      if (n.bareReturn) card.classList.add('function-final');
      if (n.compileState) card.dataset.compileState=n.compileState;
      if (Number.isInteger(n.row.step)) {
        card.classList.add('flow-step');
        if (standard) {card.classList.add('standard-node');card.dataset.symbol=flowSymbol(n);}
        if (n.control) card.dataset.control=n.control;
        if (n.conditionState) card.dataset.conditionState=n.conditionState;
        if (n.enclosingLoop!==undefined) card.classList.add('loop-body');
        card.classList.toggle('unreachable',n.unreachable);
        const caption=[];
        if (n.conditionState) caption.push(buildCaption(n,this.t));
        if (n.inlineFold && n.localExit!==undefined) caption.push(this.t('函数出口','Function exit'));
        if (n.unreachable) caption.push(this.t('不可达','Unreachable'));
        if (!standard && n.control) caption.push(this.kind(n));
        else if (!standard && n.enclosingLoop!==undefined) caption.push(this.t('循环体','Loop body'));
        const note=branchNote(n,this.t);if (note) caption.push(note);
        if (n.bareReturn) caption.push('return; · '+sourcePosition(n.row));
        else if (n.row.inlinePath?.length && n.kind==='start') caption.push(n.row.path+' · '+sourcePosition(n.row));
        else if (!standard) caption.push(sourcePosition(n.row));
        if (!standard && n.row.macros?.length) caption.push(n.row.macros.map(m=>'#'+m).join(' '));
        if (caption.length) name.append(el('small','',caption.join(' · ')));
      }
      if (!standard) card.prepend(el('span','pan-tag',tag));
      card.style.left=box.x+'px';card.style.top=box.y+'px';
      const tools=this.drawInlineTools(n,box);if (tools) card.classList.add(tools>1?'multiple-tools':'one-tool');
      if (tools>1 && !box.labelLines) card.style.paddingBottom=tools*22+'px';
      card.style.width=box.w+'px';card.style.height=box.h+'px';card.dataset.tip=this.description(n);
      if (title!==n.name || n.emptyArms?.length) card.dataset.tip=[title,...n.emptyArms || [],card.dataset.tip].join('\n');
      if (n.ownerId!==undefined) {card.dataset.owner=String(n.ownerId);card.dataset.step=String(n.stepId);}
      if (n.row.inlinePath?.length) card.classList.add('inlined');
      card.setAttribute('aria-label',card.dataset.tip);card.ondblclick=()=>this.source(n);
      D.actions(card,()=>this.nodeActions(n));pane.scene.append(card);pane.cards.set(n.key,card);
    }
    toggleBlock(n,key) {
      const owner=n.inlineFold?ZephyrProjectInlineFlow.stepKey(n.row.inlinePath,n.stepId):n.key;
      this.inlineAnchor=owner;this.selected=owner;this.edge=undefined;
      if (this.collapsedBlocks.has(key)) this.collapsedBlocks.delete(key);else this.collapsedBlocks.add(key);
      this.inlineChanged();
      this.focusDisclosure(key);
    }
    focusDisclosure(key) {
      const target=[...this.scene.querySelectorAll('.pan-disclosure')].find(b=>b.dataset.key===key);
      target?.focus({preventScroll:true});
    }
    drawInlineTools(n,box) {
      if (!n.inlineBlock && !n.inlineCalls?.length) return 0;
      const items=el('div','pan-disclosures');
      if (n.compileState) items.dataset.compileState=n.compileState;
      const add=(label,key,action,expanded)=>{
        const b=button(label,action,'pan-disclosure');b.dataset.key=key;
        if (expanded!==undefined) b.setAttribute('aria-expanded',String(expanded));
        items.append(b);return b;
      };
      if (n.inlineBlock) {
        const {collapsed,key,count}=n.inlineBlock;
        add((collapsed?'▸ ':'▾ ')+(collapsed?this.t('展开语句块','Expand block'):this.t('收起语句块','Collapse block'))+' · '+count,key,()=>this.toggleBlock(n,key),!collapsed);
      }
      for (const call of n.inlineCalls || []) {
        const {state,site,key}=call;
        if (state==='unresolved') continue;
        if (state==='recursive') {
          add('↩ '+site.name+' · '+this.t('定位递归入口','Go to recursive entry'),key,()=>this.select(call.referenceKey,true));continue;
        }
        const labels={collapsed:['展开','Expand'],expanded:['收起','Collapse'],loading:['取消加载','Cancel loading'],error:['重试','Retry']};
        const expanded=state==='expanded' || state==='loading';
        const label=(expanded?'▾ ':'▸ ')+this.t(...labels[state])+' '+site.name;
        const tool=add(label,key,()=>{
          this.inlineAnchor=n.key;this.selected=n.key;this.edge=undefined;
          this.inlineCalls.toggle(call.parentPath,site);this.focusDisclosure(key);
        },expanded);
        tool.title=[label,site.path+' · '+sourcePosition(site),call.error].filter(Boolean).join('\n');
      }
      const count=items.childElementCount;
      if (!count) return 0;
      for (const b of items.children) {
        const full=b.textContent;b.setAttribute('aria-label',full.slice(2));
        if (!b.title) b.title=full.slice(2);
        if (count===1) b.textContent=full[0];
        else if (box.labelLines) b.textContent=full[0]+' '+(b.dataset.key===n.inlineBlock?.key?'{}':'ƒ');
      }
      if (count===1) {
        const top=n.kind==='decision'?box.y+2:box.y+(box.h-22)/2;
        Object.assign(items.style,{left:(box.x+box.w-29)+'px',top:top+'px',width:'22px'});
      } else if (box.labelLines) {
        const cols=Math.min(count,box.toolCols),width=cols*40-2;
        Object.assign(items.style,{left:(box.x+box.w-width-3)+'px',top:(box.y+2)+'px',width:width+'px',
          gridTemplateColumns:'repeat('+cols+', 38px)',gap:'2px'});
      } else {
        items.classList.add('multiple');
        Object.assign(items.style,{left:(box.x+12)+'px',top:(box.y+box.h-count*22-1)+'px',width:(box.w-24)+'px'});
      }
      this.scene.append(items);return count;
    }
    drawMergeStem(stem) {
      const path=document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('class','diagram-ink pan-merge-stem');
      path.setAttribute('d',stem.d);
      if (!stem.horizontal) path.setAttribute('marker-end',this.wires.marker);
      path.setAttribute('aria-hidden','true');path.dataset.flowRoute=stem.routeColor;
      if (stem.compileState) path.dataset.compileState=stem.compileState;
      if (stem.unreachable) path.classList.add('unreachable');
      this.wires.root.append(path);
    }
    drawReturnBus(bus) {
      const label=this.t('返回到函数出口','Returns to function exit')+' · '+bus.stems.length;
      const group=D.wire(this.wires,{d:bus.d,kind:'return-merge',key:JSON.stringify(['returns',bus.to]),
        label,classes:'pan-return-merge',pick:()=>this.select(bus.to)});
      if (bus.routeColor!==undefined) group.dataset.flowRoute=bus.routeColor;
      const ink=group.querySelector('.diagram-ink');
      const horizontal=ink.cloneNode(false);
      horizontal.removeAttribute('marker-end');horizontal.setAttribute('d',bus.railD);
      group.prepend(horizontal);
      group.querySelector('.diagram-hit').setAttribute('d',bus.railD+' '+bus.d);
      const traced=horizontal.cloneNode(false);traced.setAttribute('class','pan-return-traced');
      traced.setAttribute('d','');ink.after(traced);
      for (const key of bus.stems) {
        const {x,y}=this.layout.pairs.get(key).returnJoin;
        const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
        dot.setAttribute('cx',x);dot.setAttribute('cy',y);dot.setAttribute('class','pan-return-junction');
        dot.onclick=e=>{e.stopPropagation();this.select(bus.to);};
        group.append(dot);
      }
      this.returnPaths.set(bus.to,{bus,group,ink,traced});
    }
    relationCount(pair,operationName) {
      if (pair.links.length<2 || pair.kind==='flow' || pair.kind==='folded-flow') return '';
      const first=pair.links[0];
      let label=operationName;
      if (pair.kind==='io' && first.row.name && pair.links.every(link=>link.row.name===first.row.name)) label=first.row.name;
      if (pair.kind==='access' && first.detail && pair.links.every(link=>link.detail===first.detail)) label=first.detail;
      return label+' × '+pair.links.length;
    }
    drawEdge(pair,pane=this) {
      const link=pair.links[0],op=this.t(...(operation[link.kind] || ['流程','Flow']));
      const branch=D.branch_label(link.branch,this.t);
      const state=pair.links.every(e=>e.compileState===link.compileState)?link.compileState:undefined;
      const flowEdge=['flow','folded-flow'].includes(pair.kind) && this.data.nodes.get(pair.from).inlineDepth!==undefined;
      const count=this.relationCount(pair,op);
      const evidence=count?[count,this.t('点选查看各处源码','Select to see source locations')]:
        [branch,[op,pair.caseCaption || link.detail].filter(Boolean).join(' · '),D.guard_text(link.row,this.t),link.row.path+' · '+sourcePosition(link.row)];
      const text=[this.edgeName(pair),buildCaption({compileState:state},this.t),...evidence].filter(Boolean).join('\n');
      const g=D.wire(pane.wires,{d:pair.d,kind:pair.kind,key:pair.key,label:text,classes:'pan-edge',pick:()=>this.selectEdge(pair)});
      const routeColor=pair.routeColor ?? link.routeColor;
      if (routeColor!==undefined) g.dataset.flowRoute=routeColor;
      if (pair.inkD) {
        const ink=g.querySelector('.diagram-ink');
        ink.setAttribute('d',pair.inkD);ink.removeAttribute('marker-end');
      }
      if (state) g.dataset.compileState=state;
      if (link.role) g.dataset.role=link.role;
      if ((link.kind==='flow' || flowEdge) && ['yes','no'].includes(link.label)) g.dataset.arm=link.label;
      if (link.kind==='flow' && this.data.nodes.get(pair.from).unreachable) g.classList.add('unreachable');
      D.actions(g,()=>this.edgeActions(pair));pane.paths.set(pair.key,g);
      if (pair.returnBus) {
        g.querySelector('.diagram-ink').removeAttribute('marker-end');
        return;
      }
      if (flowEdge) {
        const short=pair.caseCaption ?? (link.label==='yes'?this.t('是','Yes'):link.label==='no'?this.t('否','No'):
          ['case','default','unmatched'].includes(link.role)?link.detail:'');
        if (short && pair.captionPoint) this.edgeLabel(g,short,pair.captionPoint,false,pair.captionWidth);
        return;
      }
      const message=this.edgeCaption?.(pair,op,count) ?? count;
      if (message===false) return;
      if (message || branch || pair.kind==='callback' || (link.kind==='flow' || (this.projection && link.row.trackedKey!==undefined)) && link.detail) {
        const path=g.querySelector('.diagram-ink'),p=pair.captionPoint || path.getPointAtLength(path.getTotalLength()*.46);
        this.edgeLabel(g,message || (pair.kind==='callback'?[branch,op].filter(Boolean).join(' · '):branch || link.caption || link.detail),p,!!message);
      }
    }
    edgeLabel(group,text,point,center=false,width) {
      const label=document.createElementNS('http://www.w3.org/2000/svg','text');
      if (point.anchor) label.setAttribute('text-anchor',point.anchor);
      else if (this.flow || center) label.setAttribute('text-anchor','middle');
      if (width) {
        // Avoid a synchronous SVG measurement on every pan. The wire's
        // tooltip and the branch picker retain the full expressions.
        let length=0;
        for (const char of text) {
          width-=char.charCodeAt(0)>255?14:8;
          if (width<0) {text=text.slice(0,length)+'…';break;}
          length+=char.length;
        }
      }
      label.setAttribute('x',point.x);label.setAttribute('y',point.y-5);
      label.setAttribute('class','diagram-branch-label');label.textContent=text;group.append(label);
    }
    markPane(pane,pair,node,adjacent) {
      for (const [key,card] of pane.cards || []) {
        card.setAttribute('aria-pressed',String(key===this.selected));card.classList.toggle('endpoint',!!pair && (pair.from===key || pair.to===key));
        card.classList.toggle('neighbor',adjacent.has(key));
        card.classList.toggle('file-focus',!pair && !this.flow && this.data.nodes.get(key).file.uri===this.uri);
      }
      const route=new Set();
      if (node?.kind==='irq') for (const path of this.data.handoffs(node.key)) for (let i=1;i<path.length;i++) {
        route.add(path[i-1]+'/'+path[i]);route.add(path[i]+'/'+path[i-1]);
      }
      pane.wires?.root.classList.toggle('has-selection',!!node || !!pair);
      for (const [key,g] of pane.paths || []) {
        const e=this.layout.pairs.get(key);if (!e) continue;
        g.setAttribute('aria-pressed',String(key===this.edge));
        g.classList.toggle('related',!pair && !!node && (e.from===node.key || e.to===node.key || route.has(e.from+'/'+e.to)));
      }
    }
    mark() {
      const pair=this.layout?.pairs.get(this.edge),node=this.data?.nodes.get(this.selected);
      const adjacent=new Set((this.layout?.adjacent.get(this.selected) || []).map(([key])=>key));
      this.markPane(this,pair,node,adjacent);
      this.flowSteps?.paintPreview();
      this.paintRelation();
      for (const {bus,group,ink,traced} of this.returnPaths?.values() || []) {
        let member;
        if (pair?.returnBus && pair.to===bus.to) member=pair;
        else if (node) {
          const key=bus.stems.find(key=>this.layout.pairs.get(key)?.from===node.key);
          member=this.layout.pairs.get(key);
        }
        group.setAttribute('aria-pressed',String(this.selected===bus.to));
        group.classList.toggle('related',!!member);
        ink.classList.toggle('pan-return-traced',!!member);
        traced.setAttribute('d',member?'M '+member.returnJoin.x+' '+member.returnJoin.y+' H '+bus.join.x:'');
        if (member?.routeColor!==undefined) traced.dataset.flowRoute=member.routeColor;
        else delete traced.dataset.flowRoute;
      }
      this.markPause?.();
    }
    // Preview only the mounted peer and wire. No centering, selection
    // change or editor request until the reader activates a button.
    paintRelation(active=true) {
      if (!this.relation) return;
      const {key,pair}=this.relation;
      this.cards?.get(key)?.classList.toggle('relation-preview',active);
      if (pair) this.paths?.get(pair.key)?.classList.toggle('relation-preview',active);
    }
    previewRelation(next) {
      if (next===this.relation || (next && !this.info.contains(next.row))) return;
      if (next && this.flowSteps?.highlight) this.flowSteps.preview();
      this.paintRelation(false);
      this.relation=next;
      this.paintRelation();
      this.flowSteps?.syncPeer();
    }
    traceRow(row,key,pair) {
      const target={row,key,pair};
      (this.relationTargets??=new WeakMap()).set(row,target);
      const show=()=>this.previewRelation(target);
      const clear=()=>{if (this.relation===target) this.previewRelation();};
      row.addEventListener('pointerenter',show);
      row.addEventListener('pointerleave',()=>{
        if (this.relation!==target || row.contains(document.activeElement)) return;
        const focused=document.activeElement?.closest('.pan-link');
        this.previewRelation(this.relationTargets.get(focused));
        if (!focused) this.flowSteps?.preview(document.activeElement);
      });
      row.addEventListener('focusin',show);
      row.addEventListener('focusout',e=>{if (!row.contains(e.relatedTarget)) clear();});
      return row;
    }
    inspectExits(exit) {
      // Local return terminals may have no drawn edge. Read the underlying
      // routes once and share their order across all bare returns of this body.
      const key=exit.exitRoutes || exit;
      let index=exitLists.get(key);
      if (!index) {
        const incoming=exit.exitRoutes ? [...exit.exitRoutes] :
          this.data.edges.filter(e=>e.to===exit.key && (e.kind==='flow' || e.kind==='folded-flow'));
        incoming.sort((a,b)=>a.row.line-b.row.line || a.row.column-b.row.column);
        // A bare return is its own terminal. Only mark a preceding step
        // at a common exit if the trail identifies one exact source edge.
        const bySite=new Map();
        for (const edge of incoming) if (this.data.nodes.get(edge.from)?.bareReturn) bySite.set(edge.from,edge);
        index={incoming,bySite,rank:new Map(incoming.map((edge,i)=>[edge,i]))};
        exitLists.set(key,index);
      }
      const {incoming,bySite}=index;
      const previous=exit.bareReturn ? undefined : this.flowSteps?.arrivedBy(exit.key);
      const item=exit.bareReturn ? bySite.get(exit.key) : previous?.links[0];
      const marker=incoming.length>1 && index.rank.has(item) && {
        rank:index.rank.get(item),
        item,label:exit.bareReturn?this.t('当前出口','Current exit'):this.t('上一步','Previous step'),
        title:(exit.bareReturn?this.t('定位当前出口','Locate current exit'):this.t('定位上一步','Locate previous step'))+
          ' · '+sourcePosition(item.row)
      };
      inspectRows(this,key,incoming,edge=>{
        const step=this.data.nodes.get(edge.from);
        const name=edge.originalName ?? step.name;
        const note=[];
        if (edge.label==='throw') note.push(this.t('抛出异常','Throws'));
        else if (edge.label!=='return' && edge.label!=='co_return') {
          note.push(this.t('到达函数末尾','Reaches end of function'));
          if (edge.detail) note.push(edge.detail);
        }
        if (edge.originalUnreachable ?? step.unreachable) note.push(this.t('不可达','Unreachable'));
        const build=buildCaption(edge,this.t);if (build) note.push(build);
        const locate=()=>{
          if (!this.info.contains(row)) return;
          if (previous && item===edge) this.flowSteps.followLink(previous,exit.key);
          if (step.kind==='decision' && edge.kind==='flow') {
            const key=JSON.stringify([edge.from,edge.to,edge.kind,edge.label || '']);
            const pair=this.layout.pairs.get(key);
            if (pair) {this.center(step.key);this.selectEdge(pair);return;}
          }
          this.select(step.key,true);
        };
        const row=el('div','pan-link','←',
          button(name+' · '+sourcePosition(edge.row),locate),
          note.length?el('small','',note.join(' · ')):undefined,
          button(this.t('打开源码','Open source'),()=>this.reveal(edge.row)));
        return this.traceRow(row,step.key);
      },edge=>[edge.row,edge.originalName ?? this.data.nodes.get(edge.from).name,edge.detail,buildCaption(edge,this.t)],marker);
    }
    messageRow(link) {
      return el('div','pan-link',el('span','',[D.branch_label(link.branch,this.t),link.detail,buildCaption(link,this.t)].filter(Boolean).join(' · ')),
        D.guard_badges(link.row,this.t),el('small','',link.row.path+' · '+sourcePosition(link.row)),
        button(this.t('打开源码','Open source'),()=>this.reveal(link.row)),
        this.locateInProject && button(this.t('在工程全景中定位','Locate in project panorama'),()=>this.locateInProject(link)));
    }
    inspect() {
      if (this.pathNav?.drawer==='saved') this.pathNav.highlight();
      this.checks?.refresh();
      this.flowSteps?.refresh();
      this.previewRelation();
      this.info.replaceChildren();const pair=this.layout.pairs.get(this.edge),n=this.data.nodes.get(this.selected);
      if (this.selectionInspector?.(this.info,pair || n)) return;
      if (pair) {
        this.info.append(el('div','pan-selection',el('strong','',this.edgeName(pair))));
        inspectRows(this,pair,pair.links,link=>this.messageRow(link),link=>
          [link.row,link.row.name,D.branch_label(link.branch,this.t),link.detail,buildCaption(link,this.t)]);
        return;
      }
      if (!n) {
        const group=this.data.groups.get(this.uri);
        if (group?.document) {
          this.info.append(el('div','pan-selection',el('span','',this.t('此文件没有可显示的执行节点','No execution symbols in this file')),button(this.t('打开源码','Open source'),()=>this.reveal(group.document))));
          if (group.includedBy?.length) this.info.append(el('small','',this.t('引用此头文件','Included by')));
          for (const uri of group.includedBy || []) {
            const peer=this.catalog?.groups.get(uri) || this.data.groups.get(uri);if (!peer) continue;
            this.info.append(el('div','pan-link',button(peer.path,()=>this.focus_file(uri,1,0,true)),
              button(this.t('打开源码','Open source'),()=>this.reveal(peer.document))));
          }
        }
        return;
      }
      const heading=el('div','pan-selection',el('strong','',siteNode(n)?expression(n.row):n.name),el('span','',this.kind(n)),el('small','',n.row.path+' · '+sourcePosition(n.row)),
        button(siteNode(n)?this.t('打开调用点','Open call site'):this.t('打开源码','Open source'),()=>this.source(n)));
      this.info.append(heading);if (n.detail && !n.kind.startsWith('guard-')) this.info.append(el('small','pan-detail',n.detail));
      if (n.localExit!==undefined) heading.append(button(this.t('函数出口','Function exit'),()=>this.select(n.localExit,true)));
      const build=buildCaption(n,this.t);
      if (build) {
        const evidence={compiler:this.t('编译器预处理','Compiler preprocessor'),configuration:this.t('构建配置','Build configuration')};
        this.info.append(el('small','pan-detail',[build,evidence[n.buildEvidence]].filter(Boolean).join(' · ')));
      }
      for (const note of unresolvedNotes(n,this.t)) this.info.append(el('small','pan-detail',note));
      if (this.locateInProject) heading.append(button(this.t('在工程全景中定位','Locate in project panorama'),()=>this.locateInProject(n)));
      const uml=this.umlAction?.(n);if (uml) heading.append(button(...uml));
      const badges=D.guard_badges(n.row,this.t);if (badges) this.info.append(badges);
      if (this.modules?.mode==='local' && n.key!==this.modules.anchor && this.modules.index.owner.has(n.key)) heading.append(button(this.t('展开相邻关系','Explore adjacent relationships'),()=>this.modules.focus(n.key)));
      if (this.onTrack && (n.row.trackKey || n.row.trackedKey)) heading.append(button(this.t('跟踪对象','Track object'),()=>this.onTrack(n.row.trackKey || n.row.trackedKey)));
      if (Number.isInteger(n.row.step) && this.stepActions) for (const [caption,action] of this.stepActions(n.row)) heading.append(button(caption,action));
      if (n.kind==='fn' && this.details) heading.append(button(this.t('函数流程','Function flow'),()=>this.details(n.row,'flow')));
      if (n.kind==='irq') for (const route of this.data.handoffs(n.key)) {
        const row=el('div','pan-route');
        const symbols=this.modules?.full?.nodes || this.data.nodes;
        for (const id of route) {if (row.childNodes.length) row.append(' › ');row.append(button(symbols.get(id).name,()=>this.select(id,true)));}
        this.info.append(row);
      }
      const exit=n.kind==='end' && Number.isInteger(n.row.step);
      if (exit || n.bareReturn) this.inspectExits(n);
      const {rows:related,exits}=relationshipList(this.layout,n.key,exit);
      for (const to of exits)
        heading.append(button(this.t('函数出口','Function exit'),()=>this.select(to,true)));
      const recent=exit ? undefined : this.flowSteps?.pathMarker(n.key);
      const peer=p=>this.data.nodes.get(p.from===n.key?p.to:p.from);
      const label=p=>[D.branch_label(p.links[0].branch,this.t),p.links[0].detail].filter(Boolean).join(' · ');
      inspectRows(this,related,related,(p,paged)=>{
        const target=peer(p),arrow=p.kind==='overlap'?'—':p.kind==='readwrite'?'↔':p.from===n.key?'→':'←';
        const row=el('div','pan-link',el('span','',arrow),button(target.name,()=>{
          if (!this.info.contains(row)) return;
          this.flowSteps?.followLink(p,n.key);
          this.select(target.key,true);
        }),
          button(label(p) || this.t('查看关系','Inspect relationship'),()=>this.selectEdge(p)));
        if (paged) {
          const location=el('small','',sourcePosition(target.row));
          location.title=target.row.path;
          row.append(location);
        }
        if (p.routeColor!==undefined) row.dataset.flowRoute=p.routeColor;
        return this.traceRow(row,target.key,p);
      },p=>[peer(p).row,peer(p).name,label(p)],recent);
    }
  }
  return {mount:options=>new panorama(options)};
})();
