'use strict';

globalThis.ZephyrProjectConcurrency=(()=>{
  const {el,button,select,icon,codeLabel}=ThreadStudioUI;
  const D=ZephyrProjectDiagram;
  const declaration_key=(uri,line,name)=>JSON.stringify([uri,line,name]);
  const location_key=(row,kind)=>JSON.stringify([kind,row.uri,row.line,row.column,row.name || row.handler]);
  const origin_key=entry=>location_key(entry,[entry.api,entry.target,entry.handler,entry.vector,entry.number]);
  const origin_kind=entry=>!entry?'unresolved':entry.api==='main'?'main':entry.target?'thread':'irq';
  const irq_name=irq=>'IRQ '+(irq.vector ?? irq.number);
  const location_label=row=>row.path+' · L'+row.line;
  const position=row=>'L'+row.line+':'+(row.column+1);
  const same_use=(a,b)=>a.trackKey && a.trackKey===b.trackKey && a.useIndex===b.useIndex;
  const available=row=>row && row.inBuild!==false && (row.compileState?row.compileState==='active':!row.conditional);
  const direct=call=>available(call) && call.direction==='call' && call.lookup!==false && !call.shadowed && !call.callback && call.targets?.length===1;
  const entry_page=24;
  const site_page=12;
  const result_page=6;
  const maxSitesPerTarget=4096;

  // Group only inside one object, keeping opposite lanes and conditional
  // evidence separate. The diagram reuses this ordering on history restores.
  function site_groups(obj) {
    if (obj.groups) return obj.groups;
    const byFunction=new Map(),groups=[];
    for (const {fn,call,direction} of obj.sites) {
      if (!byFunction.has(fn)) byFunction.set(fn,new Map());
      const lanes=byFunction.get(fn);
      const key=JSON.stringify([direction,call.compileState,!!call.conditional,available(call)]);
      if (!lanes.has(key)) {
        const group={fn,direction,calls:[]};
        lanes.set(key,group);groups.push(group);
      }
      lanes.get(key).calls.push(call);
    }
    for (const {calls} of groups) calls.sort((a,b)=>a.line-b.line || a.column-b.column);
    obj.groups=groups;
    return groups;
  }

  /** Follow only uniquely resolved direct calls. A reachable site is a source candidate for an entry. */
  function entry_paths(entries,functions) {
    const memo=new Map(),roots=new Map(),callers=new Map();
    for (const entry of entries) {
      if (!available(entry) || entry.targets.length!==1) continue;
      const id=entry.targets[0];
      if (!roots.has(id)) roots.set(id,[]);
      roots.get(id).push(entry);
    }
    for (const fn of functions.values()) {
      if (!available(fn)) continue;
      for (const call of fn.calls) {
        if (!direct(call)) continue;
        const id=call.targets[0];
        if (!callers.has(id)) callers.set(id,new Set());
        callers.get(id).add(fn.id);
      }
    }
    // Drawing the owner list must not fill the route cache. Only retain
    // destinations actually walked, within both a target and a node budget.
    const recent=new Map(),maxTargets=8,maxNodes=16384;
    let nodes=0;
    function search(id) {
      const distances=new Map([[id,0]]);
      // A later path search needs distances, but must not replace the
      // registration list shared by cards and handler filters.
      const starts=memo.has(id)?undefined:[];
      for (const [next,depth] of distances) {
        if (!available(functions.get(next))) continue;
        if (starts) for (const entry of roots.get(next) || []) starts.push(entry);
        for (const caller of callers.get(next) || []) if (!distances.has(caller)) distances.set(caller,depth+1);
      }
      if (starts) memo.set(id,starts);
      return distances;
    }
    function owners(id) {
      if (!memo.has(id)) search(id);
      return memo.get(id);
    }
    function routes(id) {
      const cached=recent.get(id);
      if (cached) {
        recent.delete(id);recent.set(id,cached);
        return cached;
      }
      const depth=search(id),choices=new Map();
      let sites=0;
      // Each edge decreases distance. This excludes cycles and keeps every
      // same-length branch and every repeated call site in source order.
      function options(fn) {
        if (choices.has(fn)) return choices.get(fn);
        const next=depth.get(fn.id)-1;
        const result=fn.calls.filter(site=>direct(site) && depth.get(site.targets[0])===next);
        if (sites+result.length<=maxSitesPerTarget) {
          choices.set(fn,result);sites+=result.length;
        }
        return result;
      }
      const result={size:depth.size,options};
      if (depth.size>maxNodes) return result;
      while (recent.size>=maxTargets || nodes+depth.size>maxNodes) {
        const oldest=recent.keys().next().value;
        nodes-=recent.get(oldest).size;
        recent.delete(oldest);
      }
      recent.set(id,result);nodes+=depth.size;
      return result;
    }
    function route(entry,target) {
      if (!entry) return;
      const trace=routes(target.id);
      if (!memo.get(target.id).includes(entry)) return;
      return {root:functions.get(entry.targets[0]),options:trace.options};
    }
    return {owners,route,callers};
  }

  // Index each site once. Expand only a requested handler, sharing the result
  // across registrations of that same function and stopping at indirect calls.
  function access_index(functions,callers) {
    const byFunction=new Map(),cache=new Map();
    let reachable;
    function add(obj,site) {
      obj.groups=obj.origins=undefined;
      obj.sites.push(site);
      if (!available(site.call)) return;
      if (!byFunction.has(site.fn)) {
        byFunction.set(site.fn,[]);
        reachable=undefined;
      }
      byFunction.get(site.fn).push({obj,site});
      cache.clear();
    }
    function related(entry) {
      if (!available(entry) || entry.targets.length!==1) return [];
      const id=entry.targets[0];
      if (cache.has(id)) return cache.get(id);
      const result=[],pending=new Set([id]);
      for (const next of pending) {
        const fn=functions.get(next);
        if (!available(fn)) continue;
        for (const access of byFunction.get(fn) || []) result.push(access);
        for (const call of fn.calls) if (direct(call)) pending.add(call.targets[0]);
      }
      cache.set(id,result);
      return result;
    }
    // A single reverse walk answers which handlers can reach any known
    // access. Do not build the full site list for every visible registration.
    function handlers() {
      if (reachable) return reachable;
      reachable=new Set();
      for (const fn of byFunction.keys()) if (available(fn)) reachable.add(fn.id);
      for (const id of reachable) for (const caller of callers.get(id) || []) reachable.add(caller);
      return reachable;
    }
    return {add,related,handlers};
  }

  function collect(model) {
    const objects=new Map(),diagnostics=[],lines=new Map(),object_keys=new Map();
    const functions=new Map(model.functions.map(fn=>[fn.id,fn]));
    const interrupts=new Map((model.interrupts?.bindings || []).map(row=>[location_key(row,'irq'),row]));
    const {owners,route,callers}=entry_paths([...model.entries,...interrupts.values()],functions);
    const access=access_index(functions,callers);
    function record_line(row,key) {
      const line=JSON.stringify([row.uri,row.line]);
      if (!lines.has(line)) lines.set(line,[]);
      lines.get(line).push({key,row,column:row.column});
    }
    const externs=new Map();
    for (const item of model.trackedObjects || []) {
      if (item.kernelId===undefined) continue;
      const key=declaration_key(item.uri,item.line,item.name);
      for (const use of item.uses) if (use.role==='declaration') {
        externs.set(location_key({...use,name:item.name},'extern'),key);
      }
    }
    for (const decl of model.objects || []) {
      const definition=decl.external && externs.get(location_key(decl,'extern'));
      const key=definition || declaration_key(decl.uri,decl.line,decl.name);
      if (!definition) objects.set(key,{key,name:decl.name,kind:decl.kind,decl,sites:[]});
      object_keys.set(decl.id,key);
      record_line(decl,key);
    }
    for (const fn of model.functions) for (const call of fn.calls) {
      for (const issue of call.concurrency?.diagnostics || []) diagnostics.push({issue,call});
      if (!call.object) continue;
      const decl=call.concurrency?.declaration;
      // Unknown expressions and same-named objects in separate files have independent use sites.
      const key=object_keys.get(call.object_id) || (decl?declaration_key(call.uri,decl.line,call.object):JSON.stringify([call.uri,call.line,call.column,call.object,'use']));
      if (!objects.has(key)) objects.set(key,{key,name:call.object,kind:decl?.kind,sites:[],conditional:decl?.conditional});
      const direction=call.name==='k_mutex_unlock'?'out':call.name==='k_mutex_lock'?'in':call.direction;
      access.add(objects.get(key),{call,fn,direction});
      record_line(call,key);
    }
    for (const [key,irq] of interrupts) record_line(irq,key);
    return {objects,diagnostics,owners,route,lines,interrupts,functions,access,record_line};
  }

  const accessLabels={
    lock:['加锁','Lock'],unlock:['解锁','Unlock'],send:['发送','Send'],receive:['接收','Receive'],
    give:['给出','Give'],take:['获取','Take'],read:['读取','Read'],write:['写入','Write'],
    access:['访问','Access'],decl:['声明','Declaration'],irq:['中断','Interrupt']
  };
  function access_kind({call,direction}) {
    if (call.name==='k_mutex_lock') return 'lock';
    if (call.name==='k_mutex_unlock') return 'unlock';
    if (call.name==='k_sem_give') return 'give';
    if (call.name==='k_sem_take') return 'take';
    if (call.trackKey && call.role!=='api' && direction!=='access') return direction==='in'?'read':'write';
    return direction==='in'?'receive':direction==='out'?'send':'access';
  }

  // Static reachability is many-to-many. Share the existing groups across
  // registrations, even when several threads use exactly the same handler.
  function access_origins(obj,data) {
    if (obj.origins) return obj.origins;
    const origins=new Map();
    for (const group of site_groups(obj)) {
      const {fn,calls,direction}=group;
      const entries=available(calls[0])?data.owners(fn.id):[];
      const counts=new Map(),apis=new Set();
      for (const call of calls) {
        if (!call.trackKey || call.role==='api') apis.add(call.name);
        const kind=access_kind({call,direction});
        counts.set(kind,(counts.get(kind) || 0)+1);
      }
      for (const entry of entries.length?entries:[undefined]) {
        const key=entry?origin_key(entry):'?';
        if (!origins.has(key)) origins.set(key,{key,entry,groups:[],functions:new Set(),counts:new Map(),apis:new Set()});
        const origin=origins.get(key);
        origin.groups.push(group);
        origin.functions.add(fn);
        for (const name of apis) origin.apis.add(name);
        for (const [kind,n] of counts) origin.counts.set(kind,(origin.counts.get(kind) || 0)+n);
      }
    }
    obj.origins=origins;
    return origins;
  }

  // Registration coordinates and IRQ numbers are exact. Extending L1 to L10
  // or IRQ 7 to IRQ 70 must search beyond the previous set of matches.
  function registration_terms(query) {
    const irq=query.match(/(?:^|\s)irq\s+(\d+)(?=\s|$)/);
    const terms=(irq?query.replace(irq[0],' '):query).split(/\s+/).filter(Boolean);
    const at=terms.find(word=>/^l\d+(?::\d+)?$/.test(word));
    const location=row=>!at || row && (at==='l'+row.line || at===position(row).toLowerCase());
    const interrupt=entry=>!irq || origin_kind(entry)==='irq' && [entry.number,entry.vector].some(value=>String(value)===irq[1]);
    return {exact:!!(at || irq),terms,at,irq,location,interrupt,accepts:entry=>location(entry) && interrupt(entry)};
  }

  function registration_boundary(row,t) {
    const label=row?row.name || irq_name(row):t('入口待确认','Unresolved entry');
    return {label,detail:row?label+' · '+position(row):label};
  }

  // Preview only the boundary rows while dragging. Render a page once on release.
  class page_seek {
    constructor(t,label,rows,move,describe=registration_boundary,stride=result_page) {
      this.rows=rows;this.t=t;this.describe=describe;this.stride=stride;
      const seek=this.input=el('input');
      seek.type='range';seek.min='1';
      seek.setAttribute('aria-label',label);
      this.count=el('span','concurrency-page-number');
      this.first=el('span');this.last=el('span');
      const names=el('small','concurrency-page-names',this.first,this.last);
      names.setAttribute('aria-hidden','true');
      this.root=el('div','concurrency-page-seek',seek,this.count,names);
      this.root.hidden=true;
      seek.oninput=()=>this.preview();
      seek.onchange=()=>{
        if (this.root.hidden || !this.root.getClientRects().length || seek.value===seek.defaultValue) return;
        move((seek.valueAsNumber-1)*this.stride);
      };
      seek.onpointercancel=()=>this.reset();
      seek.onkeydown=event=>{
        if (event.key!=='Escape' || event.isComposing || seek.value===seek.defaultValue) return;
        event.preventDefault();event.stopPropagation();
        this.reset();
      };
    }

    reset() {
      this.input.value=this.input.defaultValue;
      this.preview();
    }

    show(start) {
      const pages=Math.ceil(this.rows().length/this.stride);
      this.root.hidden=pages<3;
      if (this.root.hidden) return;
      this.input.max=String(pages);
      this.input.defaultValue=String(1+Math.floor(start/this.stride));
      this.reset();
    }

    preview() {
      if (this.root.hidden) return;
      const {input,t}=this,rows=this.rows();
      if (!rows?.length) return;
      const start=(input.valueAsNumber-1)*this.stride;
      const end=Math.min(start+this.stride,rows.length)-1;
      if (start>end) return;
      const first=this.describe(rows.at(start),t),last=start===end?undefined:this.describe(rows.at(end),t);
      this.first.textContent=first.label;
      this.last.textContent=last?.label || '';
      const page=input.value+' / '+input.max;
      this.count.textContent=first.unit?first.unit+' '+page:page;
      const range=first.detail+(last?' – '+last.detail:'');
      const label=this.stride===1?(first.unit || t('调用','Call'))+' '+page:t('第 '+page+' 页','Page '+page);
      input.title=label+' · '+range;
      input.setAttribute('aria-valuetext',input.title);
      this.root.classList.toggle('concurrency-preview-page',input.value!==input.defaultValue);
    }
  }

  // A locate action is a temporary detour inside one list. Reuse its
  // button while the located page is active, without adding a history visit.
  class registration_locator {
    constructor(t,label,visit,style) {
      this.label=label;
      this.node=button(label,()=>{
        if (this.node.hidden || !this.node.isConnected) return;
        if (this.back) {
          const restore=this.back;
          this.update(false);
          restore();
          return;
        }
        const back=visit();
        if (!back) return;
        this.back=back;
        this.node.textContent=t('返回结果','Back to results');
        this.node.classList.add('concurrency-return-results');
        this.node.hidden=false;
      },style);
    }

    update(hidden) {
      if (this.back) {
        this.back=undefined;
        this.node.textContent=this.label;
        this.node.classList.remove('concurrency-return-results');
      }
      this.node.hidden=hidden;
    }
  }

  class origin_filter {
    constructor(finder) {
      this.finder=finder;
      const {t}=finder.panel;
      this.toggle=button(t('访问来源','Access origins'),()=>this.show(this.body.hidden),'concurrency-origins');
      this.clear=button('',()=>this.pick(),'concurrency-origin-clear');
      this.controls=new Map();
      this.recent=new Map();
      this.handlers=el('div','concurrency-by-handler');
      this.search=el('input','concurrency-origin-search');
      this.search.type='search';
      this.search.placeholder=t('筛选来源：接口、线程、中断、函数或文件','Filter origins by API, thread, IRQ, function or file');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.search.oninput=()=>this.filter();
      this.search.onkeydown=event=>{
        if (!this.matches || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key==='Enter') {
          const origin=this.matches[this.offset];
          if (origin) this.pick(origin);
        } else if (event.key==='Escape' && (this.search.value || this.kind!=='all' || this.handler)) {
          this.search.value='';this.kind='all';this.handler=undefined;this.filter(0);
        } else if (event.key==='ArrowDown') this.list.querySelector('button')?.focus();
        else return;
        event.preventDefault();event.stopPropagation();
      };
      this.types=el('div','concurrency-origin-types');
      this.counter=el('output','concurrency-origin-count');
      this.counter.setAttribute('aria-label',t('匹配的来源','Matching origins'));
      this.previous=button(t('上一页','Previous page'),()=>this.page(this.offset-result_page),'concurrency-origin-prev');
      this.next=button(t('下一页','Next page'),()=>this.page(this.offset+result_page),'concurrency-origin-next');
      this.locator=new registration_locator(t,t('定位已选来源','Locate selected origin'),()=>{
        if (!this.selected || !this.matches) return;
        const {query,kind,handler,offset}=this.snapshot(),matches=this.matches;
        const index=matches.indexOf(this.selected);
        if (index<0) {
          this.search.value='';this.kind='all';this.handler=undefined;
          this.filter(this.rows.indexOf(this.selected));
        } else this.page(index);
        this.controls.get(this.selected)?.focus();
        return ()=>{
          this.search.value=query;this.kind=kind;this.handler=handler;
          this.filter(offset,matches);
          this.search.focus();
        };
      },'concurrency-origin-locate');
      this.seek=new page_seek(t,t('跳到来源页','Jump to origin page'),()=>this.matches,
        index=>this.page(index),item=>registration_boundary(item.entry,t));
      this.tools=el('div','concurrency-origin-tools',this.search,this.types,
        el('div','concurrency-origin-pages',this.previous,this.counter,this.next),this.locator.node,this.handlers,this.seek.root);
      this.list=el('div','concurrency-origin-list');
      this.body=el('section','concurrency-origin-panel',el('small','concurrency-note',
        t('按静态调用关系统计，同一访问可属于多个入口。','Static calls only. The same access can belong to multiple entries.')),this.tools,
        el('small','concurrency-origin-head',el('span','',t('入口 → 处理函数','Entry → Handler')),
          el('span','',t('访问函数','Accessing function')),el('span','',t('访问点数','Access sites')),el('span','',t('入口位置','Entry location'))),this.list);
      this.clear.hidden=true;this.show(false);
    }

    update(object) {
      this.toggle.hidden=!object?.sites.length;
      if (this.object===object && object?.origins===this.origins) return;
      // Carry the exact registration across objects, never just its handler.
      const entry=this.allObjects && this.selected?.entry;
      const keep=entry && this.finder.panel.currentEntries.has(entry);
      const saved=keep && this.snapshot(),open=!this.body.hidden;
      this.object=object;
      this.show(false);this.list.replaceChildren();this.controls.clear();
      this.search.value='';this.kind='all';this.offset=0;
      this.rows=this.matches=this.visible=undefined;
      this.handler=this.group=this.groups=this.markHandler=this.activeFilter=undefined;
      this.handlers.replaceChildren();this.recent.clear();
      this.select(undefined);
      this.origins=this.registration=undefined;
      this.clear.hidden=true;this.allObjects=false;
      if (keep) this.restore(origin_key(entry),open,saved,entry);
    }

    label({entry}) {
      if (!entry) return this.finder.panel.t('入口待确认','Unresolved entry');
      const name=entry.name || irq_name(entry),target=entry.target || entry.handler;
      return target && target!==name?name+' → '+target:name;
    }

    show(open) {
      if (open && (this.toggle.hidden || this.finder.panel.finder!==this.finder)) return;
      this.body.hidden=!open;
      this.toggle.setAttribute('aria-expanded',String(open));
      if (!open) return;
      this.origins??=access_origins(this.object,this.finder.panel.data);
      if (this.selected) this.select(this.origins.get(this.selected.key));
      if (!this.rows) this.index();
      // Following an entry leaves the table closed. Locate its page lazily.
      this.filter(this.offset ?? this.rows.indexOf(this.selected));
    }

    index() {
      const {t}=this.finder.panel;
      this.rows=[...this.origins.values()];
      const labels={all:t('全部','All'),thread:t('线程','Threads'),irq:t('中断','IRQs'),main:'main',
        unresolved:t('待确认','Unresolved')};
      const counts={all:this.rows.length},groups=new Map();
      for (const origin of this.rows) {
        const {entry}=origin;
        if (entry && this.rows.length>result_page) add_registration(groups,this.finder.panel.data,entry,origin);
        origin.kind=origin_kind(entry);
        counts[origin.kind]=(counts[origin.kind] || 0)+1;
        origin.text??=[this.label(origin),entry?.api,entry?.path,entry && position(entry),...origin.apis,
          ...[...origin.functions].map(fn=>fn.name+' '+fn.path)].join(' ').toLowerCase();
      }
      if (groups.size>1 && groups.size<this.rows.length-(counts.unresolved || 0)) {
        const handlers=[...groups.values()];
        this.groups=new Map(handlers.map(group=>[location_key(group.fn,'handler'),group]));
        this.markHandler=handler_controls(t,this.handlers,handlers,group=>{
          if (this.body.hidden || this.finder.panel.finder!==this.finder) return;
          this.handler=group?location_key(group.fn,'handler'):undefined;
          this.filter();
        });
      }
      if (!counts[this.kind]) this.kind='all';
      this.tools.hidden=this.rows.length<2 && !this.search.value;
      this.types.replaceChildren();
      if (Object.keys(counts).length<3) return;
      for (const [kind,label] of Object.entries(labels)) {
        if (!counts[kind]) continue;
        const tag=button(label+' '+counts[kind],()=>{
          this.kind=kind;this.filter();
        },'concurrency-origin-type');
        tag.dataset.kind=kind;
        this.types.append(tag);
      }
    }

    filter(offset,restored) {
      if (!this.rows || this.finder.panel.finder!==this.finder) return;
      const query=this.search.value.toLowerCase().trim();
      const group=this.groups?.get(this.handler);
      if (!group) this.handler=undefined;
      if (!this.matches || this.query!==query || this.category!==this.kind || group!==this.group) {
        const {exact,terms,accepts}=registration_terms(query);
        const key=JSON.stringify([group?.index,this.kind,query]);
        const cached=this.recent.get(key);
        if (!this.matches || group!==this.group) this.markHandler?.(group);
        const rows=group?.entries || this.rows;
        const narrow=this.matches && !this.exact && this.category===this.kind && group===this.group && query.startsWith(this.query);
        const base=narrow?this.matches:rows;
        this.matches=restored || cached?.matches;
        if (!this.matches) {
          this.matches=!query && this.kind==='all'?rows:base.filter(origin=>
            (this.kind==='all' || origin.kind===this.kind) && accepts(origin.entry) && terms.every(word=>origin.text.includes(word)));
        }
        // A handler or type switch can revisit its own page. Text edits
        // reuse the same matches but always begin with the first result.
        if (this.query===query) offset??=cached?.offset;
        this.activeFilter=undefined;
        if (query.length<=256 && (this.matches===rows || this.matches.length<=maxSitesPerTarget)) {
          this.recent.delete(key);
          this.activeFilter={matches:this.matches};
          this.recent.set(key,this.activeFilter);
          if (this.recent.size>8) this.recent.delete(this.recent.keys().next().value);
        }
        this.query=query;this.category=this.kind;this.exact=exact;this.group=group;
        for (const tag of this.types.children) tag.setAttribute('aria-pressed',String(tag.dataset.kind===this.kind));
      }
      this.page(offset);
    }

    page(index) {
      const {panel}=this.finder,{t}=panel;
      const total=this.matches.length;
      this.offset=index>=0 && index<total?index-index%result_page:0;
      if (this.activeFilter) this.activeFilter.offset=this.offset;
      this.seek.show(this.offset);
      const end=Math.min(this.offset+result_page,total);
      this.previous.hidden=this.next.hidden=total<=result_page;
      this.previous.disabled=!this.offset;this.next.disabled=end===total;
      this.counter.textContent=total>result_page?(this.offset+1)+'–'+end+' / '+total:total+' / '+this.rows.length;
      const visible=this.matches.slice(this.offset,end);
      this.locator.update(!this.selected || visible.includes(this.selected));
      if (visible.length===this.visible?.length && visible.every((row,i)=>this.visible[i]===row)) return;
      this.visible=visible;
      this.controls.clear();this.list.replaceChildren();
      if (!total) this.list.append(el('small','concurrency-note',t('没有匹配的来源。','No matching origins.')));
      for (const origin of visible) {
        const {entry,functions,counts}=origin;
        const names=[...functions].map(fn=>fn.name);
        const row=el('div','concurrency-origin-row');
        const pick=button(el('strong','',this.label(origin)),()=>{
          if (this.list.contains(row)) this.pick(this.selected===origin?undefined:origin);
        },'concurrency-origin');
        pick.setAttribute('aria-pressed',String(this.selected===origin));
        pick.title=[this.label(origin),names.join(', '),[...origin.apis].join(', ')].filter(Boolean).join(' · ');
        this.controls.set(origin,pick);
        const kinds=el('span','concurrency-origin-kinds');
        for (const [kind,count] of counts) {
          const badge=el('span','concurrency-action',t(...accessLabels[kind])+' '+count);
          const sites=t(count+' 处静态访问',count===1?'1 static access site':count+' static access sites');
          badge.title=sites;
          badge.setAttribute('aria-label',t(...accessLabels[kind])+' · '+sites);
          badge.dataset.kind=kind;kinds.append(badge);
        }
        const summary=names.slice(0,3).join(', ')+(names.length>3?' +'+(names.length-3):'');
        pick.append(el('code','',summary),kinds);row.append(pick);
        if (entry) {
          const source=button(entry.path+' · '+position(entry),()=>{
            if (panel.finder!==this.finder || !this.list.contains(row)) return;
            this.reveal(entry,source);
          },'concurrency-origin-source');
          source.title=t('打开入口','Open entry')+' · '+entry.api+' · '+source.textContent;
          if (entry===this.registration?.entry) {
            this.registration.source=source;
            source.classList.add('concurrency-current');
          }
          row.append(source);
        }
        this.list.append(row);
      }
    }

    reveal(entry,source) {
      this.registration?.source.classList.remove('concurrency-current');
      this.registration={entry,source};
      this.finder.panel.reveal(entry,true);
    }

    atRegistration({uri,line,column}) {
      if (!this.registration) return false;
      const {entry,source}=this.registration;
      const echo=entry.uri===uri && entry.line===line && entry.column===column;
      source.classList.toggle('concurrency-current',echo);
      if (!echo) this.registration=undefined;
      return echo;
    }

    select(origin) {
      if (origin===this.selected) return;
      const {entryTraces}=this.finder.panel;
      entryTraces.get(this.selected?.entry)?.removeAttribute('aria-current');
      entryTraces.get(origin?.entry)?.setAttribute('aria-current','true');
      this.controls.get(this.selected)?.setAttribute('aria-pressed','false');
      this.selected=origin;
      if (!origin?.entry) this.allObjects=false;
      this.locator.update(!origin || this.controls.has(origin));
      this.clear.hidden=!origin;
      this.calls=undefined;
      if (!origin) return;
      this.controls.get(origin)?.setAttribute('aria-pressed','true');
      this.clear.textContent=this.label(origin)+' ×';
      this.clear.title=this.finder.panel.t('取消来源筛选','Clear origin filter')+' · '+this.label(origin);
      this.calls=new Set();
      for (const group of origin.groups) for (const call of group.calls) this.calls.add(call);
    }

    pick(origin) {
      if (this.finder.panel.finder!==this.finder) return;
      this.select(origin);
      this.mark();
      this.finder.show(true);
    }

    mark() {
      const {panel}=this.finder,entry=this.selected?.entry;
      let changed=false;
      for (const card of panel.cards.values()) {
        if (!card.access) continue;
        const active=!!this.calls?.has(card.row);
        card.node.classList.toggle('origin-access',active);
        if (!card.path) continue;
        // The usual three-name preview may omit the registration being read.
        const summary=active && entry?(entry.name || irq_name(entry))+' · '+position(entry):card.summary;
        if (summary===card.path.textContent) continue;
        card.path.textContent=summary;
        card.node.setAttribute('aria-label',card.node.dataset.tip+(active && entry?'\n'+summary:''));
        changed=true;
      }
      // Wrapping a long registration may move a port within a fixed canvas.
      if (changed && panel.diagram.contains(panel.wires?.root)) panel.draw_wires();
    }

    snapshot() {
      return {query:this.search.value,kind:this.kind,handler:this.handler,offset:this.offset,allObjects:this.allObjects};
    }

    restore(key,open,state,entry) {
      if (key && !this.toggle.hidden && (!entry || open)) this.origins??=access_origins(this.object,this.finder.panel.data);
      this.search.value=state.query;this.kind=state.kind;this.handler=state.handler;this.offset=state.offset;
      let origin=this.origins?.get(key);
      if (entry && !origin) {
        // The graph already resolved this registration. Do not materialize
        // every other thread and IRQ until the origins table is requested.
        const groups=[];
        for (const {access} of this.finder.panel.cards.values())
          if (access?.entries.includes(entry)) groups.push({calls:access.calls});
        if (groups.length) origin={entry,key,groups};
      }
      this.select(origin);
      this.allObjects=!!(this.selected?.entry && state.allObjects);
      this.mark();
      this.show(open && !this.toggle.hidden);
    }
  }

  function call_label(name,site) {
    return site.args?name+'('+site.args+')':name;
  }

  function matches_evidence(panel,row,word) {
    if (!row.args && !row.guards?.length && !row.macros?.length) return false;
    const details=panel.evidence(row);
    details.search??=(details.expression+' '+details.title).toLowerCase().replaceAll('\\','/');
    return details.search.includes(word);
  }

  function access_note(panel,row) {
    const args=row.args && row.args!=='&'+row.object && row.args!==row.object;
    if (!args && !row.guards?.length) return;
    const {expression,branch,title}=panel.evidence(row);
    const note=el('span','concurrency-access-note');
    if (args) note.append(codeLabel('code','','('+row.args+')',row.path));
    if (branch) note.append(el('span','',branch));
    note.title=[expression,title].filter(Boolean).join('\n');
    return note;
  }

  function access_terms(terms) {
    const words=[],ranges=[];
    for (const token of terms) {
      const range=ThreadStudioUI.locationRange(token);
      if (range) ranges.push(range);
      else words.push(token);
    }
    const location=row=>ranges.every(range=>ThreadStudioUI.inLocationRange(row,range));
    return {words,location,exact:ranges.length>0};
  }

  class call_choices {
    constructor(path,fn,sites,choose,edit,draft) {
      const {t}=path.finder.panel;
      Object.assign(this,{path,fn,sites,choose,edit});
      this.list=el('div','concurrency-route-line');
      this.peer=el('div','concurrency-route-peer');
      this.header=el('div','concurrency-route-line',el('strong','',t('选择调用点','Choose call site')),this.peer);
      if (edit) {
        const name=this.named(edit.site).name;
        const label=t('原调用点','Previous call')+' · '+name+' · '+position(edit.site);
        if (sites.length>result_page) {
          this.locator=new registration_locator(t,label,()=>this.locate(),'concurrency-route-locate');
          this.ranks=new WeakMap();
        }
        const previous=this.locator?.node || el('small','concurrency-note',label);
        const source=call_label(name,edit.site)+'\n'+edit.site.path+' · '+position(edit.site);
        this.previousTitle=sites.length>result_page?t('定位原调用点','Locate previous call')+' · '+source:source;
        previous.title=this.previousTitle;
        this.header.append(previous,button(t('取消改选','Cancel change'),edit.cancel,'concurrency-route-cancel'));
      }
      path.root.append(this.header,this.list);
      if (sites.length>result_page) {
        this.search=el('input','concurrency-entry-search');
        this.search.type='search';
        this.search.placeholder=t('函数、实参、条件、文件或 L12:3','Function, argument, condition, file or L12:3');
        this.search.setAttribute('aria-label',t('筛选调用点','Filter call sites')+' · '+fn.name);
        this.search.value=draft?.value ?? path.finder.viaQueries.get(path.picks)?.get(fn) ?? '';
        this.search.oninput=()=>this.filter();
        this.search.onkeydown=event=>{
          if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key==='Escape' && this.locator?.back) return;
          if (event.key==='Escape' && this.search.value) {this.search.value='';this.filter();}
          else if (event.key==='ArrowDown') this.list.querySelector('button')?.focus();
          else if (event.key==='Enter') this.list.querySelector('button')?.click();
          else return;
          event.preventDefault();event.stopPropagation();
        };
        this.count=el('output','concurrency-match-count');
        this.prev=button(t('上一页','Previous page'),()=>this.page(this.start-result_page));
        this.next=button(t('下一页','Next page'),()=>this.page(this.start+result_page));
        this.pager=el('div','concurrency-origin-pages',this.prev,this.next);
        this.seek=new page_seek(t,t('跳到调用点页','Jump to call site page')+' · '+fn.name,()=>this.matches,
          start=>this.page(start),site=>{
            const label=position(site)+' '+call_label(this.named(site).name,site);
            return {label,detail:site.path+' · '+label};
          });
        this.header.after(el('div','concurrency-entry-filter',this.search,this.count,this.pager),this.seek.root);
      }
      this.filter(draft?.start);
    }

    // Exact rank belongs to one original call and one immutable subset.
    previous_rank() {
      if (!this.ranks) return this.matches.indexOf(this.edit.site);
      if (!this.ranks.has(this.matches)) this.ranks.set(this.matches,this.matches.indexOf(this.edit.site));
      return this.ranks.get(this.matches);
    }

    // The label in the edit header is a local jump, never a new choice.
    locate() {
      if (this.path.pending!==this || !this.path.root.isConnected) return;
      const {query,exact,matches,start}=this,value=this.search.value;
      const at=this.previous_rank();
      if (at<0) {this.search.value='';this.filter();}
      else if (at<start || at>=start+result_page) this.page(at-at%result_page);
      this.list.querySelector('[aria-current]')?.focus();
      if (this.matches===matches && this.start===start) return;
      this.locator.node.title=this.path.finder.panel.t('返回结果','Back to results');
      return ()=>{
        this.search.value=value;
        Object.assign(this,{query,exact,matches});
        this.page(start);
        this.search.focus();
      };
    }

    named(site) {
      return this.path.finder.panel.data.functions.get(site.targets[0]);
    }

    filter(start) {
      const query=this.search?.value.trim().toLowerCase() || '';
      if (this.query===query) return;
      const {exact,terms,accepts}=registration_terms(query);
      const base=this.matches && !this.exact && query.startsWith(this.query)?this.matches:this.sites;
      const {viaText,viaFilters}=this.path.finder;
      const recent=viaFilters.get(this.sites);
      this.matches=!query?this.sites:recent?.get(query) || base.filter(site=>{
        if (!accepts(site)) return false;
        if (!viaText.has(site)) {
          const child=this.named(site);
          viaText.set(site,[call_label(child.name,site),child.path,this.fn.name,site.path,position(site),
            D.guard_text(site,this.path.finder.panel.t)].join(' ').toLowerCase());
        }
        const text=viaText.get(site);
        return terms.every(term=>text.includes(term));
      });
      // Share only the last four subsets of this exact fork. Their lifetime
      // follows the bounded route cache, not the navigation history.
      if (query && this.sites.length<=maxSitesPerTarget) {
        const cache=recent || new Map();
        cache.delete(query);
        cache.set(query,this.matches);
        if (cache.size>4) cache.delete(cache.keys().next().value);
        if (!recent) viaFilters.set(this.sites,cache);
      }
      this.exact=exact;this.query=query;
      const index=this.edit && start===undefined ? Math.max(0,this.previous_rank()) : start || 0;
      this.page(index-index%result_page);
    }

    page(start) {
      const {path,matches}=this,{t}=path.finder.panel;
      const end=Math.min(start+result_page,matches.length);
      this.start=start;
      this.list.replaceChildren();
      if (this.locator) {
        this.locator.update(false);
        this.locator.node.title=this.previousTitle;
      }
      if (this.pager) {
        this.seek.show(start);
        this.pager.hidden=matches.length<=result_page;
        this.prev.disabled=!start;this.next.disabled=end===matches.length;
        this.count.textContent=(end?start+1+'–'+end:'0')+' / '+matches.length;
      }
      if (!end) this.list.append(el('small','concurrency-note',t('没有匹配的调用点。','No matching call sites.')));
      for (const site of matches.slice(start,end)) {
        const child=this.named(site);
        const option=path.step(child.name,site,this.fn.name+' → '+child.name,'choice',()=>this.choose(site));
        if (this.edit?.site===site) option.setAttribute('aria-current','true');
        this.list.append(option);
      }
    }

    // Only offer the opposite call when it is itself a valid next hop.
    // A common name or destination alone cannot identify a source column.
    align(via,label) {
      const site=via?.get(this.fn);
      if (this.opposite===site) return;
      this.opposite=site;
      this.peer.replaceChildren();
      if (!site || !this.sites.includes(site)) return;
      this.peer.append(this.path.step(label+' · '+this.named(site).name,site,label,'align',()=>this.choose(site)));
    }
  }

  class access_path {
    constructor(finder,open,remember) {
      Object.assign(this,{finder,open,remember});
      this.root=el('section','concurrency-route');
      this.picks=[];
      this.root.onkeydown=event=>{
        if (!this.pending?.edit || event.key!=='Escape' || event.isComposing) return;
        event.preventDefault();event.stopPropagation();
        if (this.pending.locator?.back) this.pending.locator.node.click();
        else this.pending.edit.cancel();
      };
    }

    show(origin,item,preview=false,picks,draft) {
      if (!picks && this.origin===origin && this.item===item && this.preview===preview) return;
      const previous=this.origin?.entry,entry=origin?.entry,before=this.item,choices=this.picks;
      if (picks) this.picks=picks;
      else if (previous!==entry || this.item?.fn!==item?.fn) this.picks=[];
      this.origin=origin;this.item=item;this.preview=preview;
      if (draft?.edit) {
        const {index,site,choices}=draft.edit;
        return this.revise(index,site,choices,draft.previous,draft);
      }
      if (draft) return this.render(draft.previous,undefined,draft);
      // Registrations sharing a handler differ only at the first step. An
      // occurrence in the same function changes just the final source link.
      if (this.onrender && this.line && entry && previous.targets[0]===entry.targets[0] &&
          (previous.api==='main')===(entry.api==='main') && before.fn===item.fn && choices===this.picks) {
        if (previous!==entry && entry.api!=='main') this.line.firstElementChild.replaceWith(this.registration(entry));
        const end=this.steps.at(-1);
        if (item!==before && end?.row===before.row) {
          const node=this.endpoint(item);
          end.node.replaceWith(node);end.node=node;end.row=item.row;
        }
        this.onrender();
        return;
      }
      this.render();
    }

    registration(entry) {
      return this.step(entry.name || irq_name(entry),entry,this.finder.panel.t('打开入口','Open entry'),'entry');
    }

    endpoint(item) {
      return this.step(item.row.name,item.row,this.finder.panel.t('访问位置','Access site'),'end',()=>this.open(item));
    }

    step(name,row,title,style,select) {
      const call=style==='choice' || style==='call' || style==='align';
      const label=call?call_label(name,row):name;
      const node=button(el('code','',label),()=>{
        if (this.finder.panel.finder!==this.finder || !this.root.contains(node) || !this.root.isConnected || this.root.closest('[hidden]')) return;
        if (select) select(node);
        else this.finder.origin.reveal(row,node);
      },'concurrency-route-'+style);
      node.append(el('small','',position(row)));
      node.title=title+' · '+row.path+' · '+position(row);
      if (call) {
        // Keep the nearest decision on the path. The full nesting stays in the tooltip and search index.
        const {t}=this.finder.panel,guard=row.guards?.at(-1);
        if (guard) node.append(el('small','concurrency-route-guard',D.branch_label(guard.branch,t)+' · '+guard.label));
        if (row.args) node.title+='\n'+label;
        const details=D.guard_text(row,t);
        if (details) node.title+='\n'+details;
      }
      node.setAttribute('aria-label',node.title);
      return node;
    }

    render(previous,edit,draft) {
      this.steps=[];
      this.via=new Map();
      this.pending=undefined;
      this.line=undefined;
      this.draw(previous,edit,draft);
      this.onrender?.();
    }

    draw(previous,edit,draft) {
      const {origin,item,finder,root}=this,{panel}=finder,{t,data}=panel;
      root.replaceChildren();
      if (!origin || !item) return;
      const trace=data.route(origin.entry,item.fn);
      if (!trace) {
        root.append(el('small','concurrency-note',t('无法确认直接调用路径。间接调用和异步提交不作为调用链证据。',
          'No confirmed direct path. Indirect calls and asynchronous submissions are excluded.')));
        return;
      }
      const {entry}=origin;
      let fn=trace.root;
      const line=el('div','concurrency-route-line');
      this.line=line;
      const append=(node,row)=>{
        if (line.childElementCount) line.append(el('span','concurrency-arrow','›'));
        line.append(node);
        if (row && this.onrender) this.steps.push({node,row,caller:fn});
      };
      const title=t('最短调用路径','Shortest call path');
      const heading=el('strong','',this.preview?t('首项预览','First match')+' · '+title:title);
      root.append(heading,line);
      if (entry.api!=='main') append(this.registration(entry));
      append(this.step(fn.name,fn,t('打开函数定义','Open function definition'),'handler'));
      let fork=0,kept=0,depth=0;
      while (fn!==item.fn) {
        const sites=trace.options(fn);
        let site=sites[0];
        let change;
        if (sites.length>1) {
          const index=fork++;
          const editing=edit?.index===index;
          const key=editing?undefined:this.picks[index];
          let at=key?finder.via_index(sites,key):-1;
          // A different branch can add or skip earlier decisions. Carry only
          // an exact still-reachable call in the same definition, never its rank.
          if (!edit && previous && index===this.picks.length && previous.has(fn)) {
            const saved=previous.get(fn);
            at=sites.indexOf(saved);
            if (at>=0) {
              this.picks.push(finder.via_key(saved));
              kept++;
            }
          }
          if (at<0) {
            const retain=editing?edit.choices:previous;
            this.pending=new call_choices(this,fn,sites,choice=>this.choose(choice,index,retain,depth),editing?edit:undefined,draft);
            this.pending.previous=previous;
            break;
          }
          site=sites[at];
          change=this.branch(fn,sites,at,index,depth,previous,edit);
        }
        const next=data.functions.get(site.targets[0]);
        if (this.onrender || change) this.via.set(fn,site);
        append(this.step(next.name,site,fn.name+' → '+next.name,'call'),site);
        if (change) line.append(change);
        fn=next;
        depth++;
      }
      if (kept) heading.append(el('small','concurrency-note',' · '+t('已保留后续选择','Later choices kept')+' '+kept));
      if (!this.pending) append(this.endpoint(item),item.row);
    }

    branch(fn,sites,at,index,depth,previous,edit) {
      const {finder,root}=this,{panel}=finder,{t}=panel;
      const live=()=>panel.finder===finder && root.contains(group) && group.getClientRects().length;
      const change=button('',()=>{
        if (live()) this.revise(index,sites[at],edit?.choices || this.via,previous);
      },'concurrency-route-change');
      const prev=button('‹',()=>move(at-1),'concurrency-route-prev');
      const next=button('›',()=>move(at+1),'concurrency-route-next');
      const group=el('span','concurrency-route-branch',prev,change,next);
      group.setAttribute('role','group');
      group.setAttribute('aria-label',t('调用点','Call sites')+' · '+fn.name);
      group.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight Home End');
      const describe=(node,label,site)=>{
        node.title=site?label+' · '+fn.name+' → '+call_label(panel.data.functions.get(site.targets[0]).name,site)+' · '+position(site):label;
        node.setAttribute('aria-label',node.title);
        node.disabled=!site;
      };
      const update=()=>{
        change.textContent=(at+1)+'/'+sites.length;
        describe(change,t('改选','Change')+' · '+change.textContent,sites[at]);
        describe(prev,t('上一调用点','Previous call site')+' ←',sites[at-1]);
        describe(next,t('下一调用点','Next call site')+' →',sites[at+1]);
      };
      const move=to=>{
        const row=sites[to];
        if (!row || !live() || to===at) return;
        if (edit || row.targets[0]!==sites[at].targets[0])
          return this.choose(row,index,edit?.choices || this.via,depth,fn);
        // An adjacent call into the same definition changes one source
        // column. Keep downstream controls, pending filters and the peer.
        const child=panel.data.functions.get(row.targets[0]);
        const node=this.step(child.name,row,fn.name+' → '+child.name,'call');
        group.previousElementSibling.replaceWith(node);
        const picks=this.picks.slice();
        picks[index]=finder.via_key(row);
        this.updatePicks(picks,fn);
        this.via.set(fn,row);
        at=to;
        update();
        if (this.onrender) {
          // A new step list invalidates only the shared call comparison.
          this.steps=this.steps.slice();
          this.steps[depth]={row,node,caller:fn};
          this.onrender();
        }
        finder.origin.reveal(row,node);
        this.followBranch(group);
        if (!this.preview) this.remember();
      };
      group.onkeydown=event=>{
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const to={ArrowLeft:at-1,ArrowRight:at+1,Home:0,End:sites.length-1}[event.key];
        if (to===undefined) return;
        event.preventDefault();event.stopPropagation();
        move(to);
      };
      update();
      return group;
    }

    // Stepping onto the other side's exact column can merge both paths.
    // Keep the controls in sight so the next click can step past it.
    followBranch(group) {
      const folded=group.closest('.concurrency-fold-body[hidden]');
      if (folded) folded.previousElementSibling.click();
      else if (!group.getClientRects().length)
        group.closest('.concurrency-folded')?.querySelector('.concurrency-common-toggle')?.click();
      if (!group.contains(document.activeElement) || document.activeElement.disabled)
        this.focusBranch(group.querySelector('.concurrency-route-change'));
    }

    focusBranch(node) {
      (node.closest('.concurrency-fold-body[hidden]')?.previousElementSibling ||
        (node.getClientRects().length?node:this.root.querySelector('.concurrency-split')))?.focus();
    }

    // Keep only confirmed filters with the corresponding path. Each new
    // decision gets its own record so cancelling or going back stays local.
    updatePicks(picks,fn,query) {
      const {viaQueries}=this.finder;
      const saved=viaQueries.get(this.picks);
      if (saved || query) {
        const next=new Map(saved);
        next.delete(fn);
        if (query) next.set(fn,query);
        if (next.size>8) next.delete(next.keys().next().value);
        if (next.size) viaQueries.set(picks,next);
      }
      this.picks=picks;
    }

    revise(index,site,choices,previous,draft) {
      const edit={index,site,choices,cancel:()=>{
        if (this.finder.panel.finder!==this.finder || this.pending?.edit!==edit) return;
        this.render(previous);
        this.focusBranch(this.root.querySelectorAll('.concurrency-route-change')[index]);
      }};
      this.render(previous,edit,draft);
      if (draft) return;
      (this.pending.search || this.pending.list.querySelector('[aria-current]'))?.focus();
    }

    choose(site,index,previous,depth,stepFrom) {
      const focused=this.root.contains(document.activeElement);
      const pending=this.pending;
      const query=!stepFrom && pending?.query && pending.matches.includes(site)?pending.search.value:undefined;
      const picks=[...this.picks.slice(0,index),this.finder.via_key(site)];
      this.updatePicks(picks,stepFrom || pending.fn,query);
      this.render(previous);
      const selected=this.root.querySelectorAll('.concurrency-route-call')[depth];
      this.finder.origin.reveal(site,selected);
      if (stepFrom && !this.pending) this.followBranch(selected.nextElementSibling);
      else if (focused) this.focusBranch(this.pending?.search || this.pending?.list.firstElementChild || selected);
      if (!this.preview) this.remember();
    }
  }

  // Object origins and individual sites share the same handler picker.
  // Counts refer to registrations; each button selects one exact definition.
  function handler_controls(t,container,groups,change) {
    let current;
    const label=t('按处理函数','By handler');
    const heading=el('small','',label);
    heading.title=t('数字为各函数的注册总数。筛选保留已选路径，切回最近的处理函数可恢复页码。',
      'Counts include all registrations per handler. Filtering keeps the selected path. Return to a recent handler to restore its page.');
    container.append(heading);
    const caption=({fn,entries},full)=>fn.name+' · '+entries.length+(full?' · '+fn.path+' · '+position(fn):'');
    if (groups.length>result_page) {
      const all=t('全部处理函数','All handlers')+' · '+groups.length;
      const pick=select(label,[['',all]],'',value=>{
        if (container.contains(pick)) change(groups[value] || null);
      });
      container.append(pick);
      // Avoid creating hundreds of options whenever the selected site changes.
      const option=group=>{
        const node=el('option','',caption(group,true));
        node.value=String(group.index);
        return node;
      };
      let expanded=false;
      pick.onpointerdown=pick.onfocus=()=>{
        if (expanded) return;
        const options=document.createDocumentFragment();
        for (const group of groups) options.append(option(group));
        pick.replaceChildren(pick.firstElementChild,options);
        pick.value=String(current?.index ?? '');
        expanded=true;
      };
      return group=>{
        current=group;
        if (!expanded) {
          pick.replaceChildren(pick.firstElementChild);
          if (group) pick.append(option(group));
        }
        pick.value=String(group?.index ?? '');
        pick.title=pick.selectedOptions[0].textContent;
      };
    }
    const buttons=groups.map(group=>{
      const duplicate=groups.some(other=>other!==group && other.fn.name===group.fn.name);
      const pick=button(caption(group,duplicate),()=>{
        if (container.contains(pick)) change(current===group?null:group);
      },'concurrency-handler-choice');
      pick.title=caption(group,true);
      pick.setAttribute('aria-label',label+' · '+pick.title);
      container.append(pick);
      return pick;
    });
    return group=>{
      current=group;
      buttons.forEach((node,i)=>node.setAttribute('aria-pressed',String(groups[i]===group)));
    };
  }

  function add_registration(groups,data,entry,row) {
    const id=entry.targets[0];
    if (!groups.has(id)) groups.set(id,{fn:data.functions.get(id),entries:[],index:groups.size});
    groups.get(id).entries.push(row);
  }

  // Each registration has exactly one confirmed target here. Group by
  // definition rather than name: static functions can share a spelling.
  function registration_groups(finder,entries) {
    finder.registrationGroups??=new WeakMap();
    const cached=finder.registrationGroups.get(entries);
    if (cached) return cached;
    const counts={all:entries.length,thread:0,irq:0,main:0},groups=new Map();
    for (const entry of entries) {
      counts[origin_kind(entry)]++;
      add_registration(groups,finder.panel.data,entry,entry);
    }
    const handlers=groups.size>1 && groups.size<entries.length?[...groups.values()]:[];
    const index={counts,handlers};
    finder.registrationGroups.set(entries,index);
    return index;
  }

  // Search only the registrations attached to a pinned site or a comparison
  // group. Their normalized text is shared across both sides for this model.
  class entry_query {
    constructor(finder,list,refresh,placeholder) {
      const {t}=finder.panel;
      this.finder=finder;
      this.input=el('input','concurrency-entry-search');
      this.input.type='search';
      this.input.placeholder=placeholder;
      this.input.title=t('按线程、IRQ、处理函数、文件或 L12:3 筛选','Filter by thread, IRQ, handler, file or L12:3');
      this.input.setAttribute('aria-label',placeholder+' · '+this.input.title);
      this.kinds=el('div','concurrency-origin-types');
      this.handlers=el('div','concurrency-by-handler');
      this.seek=new page_seek(t,t('跳到入口页','Jump to entry page')+' · '+placeholder,()=>this.matches,refresh);
      this.root=el('div','concurrency-entry-filter',this.input,this.kinds,this.handlers,this.seek.root);
      this.root.hidden=true;
      this.returnTo=start=>{
        const saved={...this.snapshot(),matches:this.matches};
        return ()=>{
          this.show(this.entries,saved);
          refresh(start);
          this.input.focus();
        };
      };
      this.update=(kind,group=this.group)=>{
        if (!finder.panel.info.contains(this.root) || this.root.hidden) return;
        const switching=kind!==this.kind || group!==this.group;
        this.filter(kind,group);
        refresh(switching?this.pages?.get(this.pageKey) || 0:0);
      };
      this.input.oninput=()=>this.update(this.kind);
      this.root.onkeydown=event=>{
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (event.key==='Escape' && (this.input.value || this.kind!=='all' || this.group)) {
          this.input.value='';this.update('all',null);this.input.focus();
        } else if (event.target===this.input && event.key==='ArrowDown') list.querySelector('button')?.focus();
        else if (event.target===this.input && event.key==='Enter') {
          const first=list.querySelector('button');
          if (first?.getAttribute('aria-pressed')!=='true') first?.click();
        } else return;
        event.preventDefault();event.stopPropagation();
      };
    }

    show(entries=[],saved) {
      this.root.hidden=entries.length<=result_page;
      if (entries!==this.entries) {
        this.entries=entries;this.matches=undefined;
        this.kinds.replaceChildren();
        this.handlers.replaceChildren();
        this.groups=this.markHandler=undefined;
        if (!this.root.hidden) {
          const {counts,handlers}=registration_groups(this.finder,entries);
          this.types(counts);
          if (handlers.length) {
            this.groups=handlers;
            this.markHandler=handler_controls(this.finder.panel.t,this.handlers,handlers,group=>this.update(this.kind,group));
          }
        }
      }
      this.input.value=this.root.hidden?'':saved?.query || '';
      const kind=[...this.kinds.children].some(node=>node.dataset.entryKind===saved?.kind)?saved.kind:'all';
      const group=saved?.handler && this.groups?.find(({fn})=>location_key(fn,'handler')===saved.handler);
      this.filter(kind,group || null,saved?.matches);
    }

    types(counts) {
      const {t}=this.finder.panel;
      if (Object.values(counts).filter(Boolean).length<3) return;
      const labels={all:t('全部','All'),thread:t('线程','Threads'),irq:t('中断','IRQs'),main:'main'};
      for (const [kind,count] of Object.entries(counts)) {
        if (!count) continue;
        const tag=button(labels[kind]+' '+count,()=>this.update(kind));
        tag.dataset.entryKind=kind;this.kinds.append(tag);
      }
    }

    text(entry) {
      const {finder}=this;
      finder.entryText??=new WeakMap();
      if (!finder.entryText.has(entry)) {
        const fn=finder.panel.data.functions.get(entry.targets[0]);
        const text=[finder.origin.label({entry}),entry.api,entry.path,position(entry),fn?.name,fn?.path];
        finder.entryText.set(entry,text.join(' ').toLowerCase());
      }
      return finder.entryText.get(entry);
    }

    // Match sets are immutable. Share only within this model and only
    // between filters with the very same registration array and ordering.
    subset(entries,kind,query,{terms,accepts}) {
      if (!query && kind==='all') return entries;
      const cacheable=entries.length>result_page && entries.length<=maxSitesPerTarget && query.length<=256;
      const recent=cacheable && (this.finder.entryMatches??=[]);
      if (recent) {
        const index=recent.findIndex(row=>row.entries===entries && row.kind===kind && row.query===query);
        if (index>=0) {
          const [hit]=recent.splice(index,1);
          recent.push(hit);
          return hit.matches;
        }
      }
      const narrow=this.matches && this.base===entries && !this.exact && this.kind===kind && query.startsWith(this.query);
      const matches=(narrow?this.matches:entries).filter(entry=>{
        if ((kind!=='all' && kind!==origin_kind(entry)) || !accepts(entry)) return false;
        if (!terms.length) return true;
        const text=this.text(entry);
        return terms.every(word=>text.includes(word));
      });
      if (recent) {
        recent.push({entries,kind,query,matches});
        if (recent.length>8) recent.shift();
      }
      return matches;
    }

    filter(kind,group,restored) {
      const query=this.input.value.trim().toLowerCase();
      if (this.matches && query===this.query && kind===this.kind && group===this.group) return;
      if (!this.matches || group!==this.group) this.markHandler?.(group);
      if (!this.matches || query!==this.query) this.pages=undefined;
      const entries=group?.entries || this.entries,test=registration_terms(query);
      this.matches=restored || this.subset(entries,kind,query,test);
      this.base=entries;
      this.query=query;this.exact=test.exact;this.kind=kind;this.group=group;
      this.pageKey=kind+':'+(group?.index ?? '');
      for (const tag of this.kinds.children) tag.setAttribute('aria-pressed',String(tag.dataset.entryKind===kind));
    }

    // Unlike the matches, page positions belong to this side of the comparison.
    page(start) {
      this.seek.show(start);
      this.pages?.delete(this.pageKey);
      if (!start) return;
      this.pages??=new Map();
      this.pages.set(this.pageKey,start);
      if (this.pages.size>8) this.pages.delete(this.pages.keys().next().value);
    }

    snapshot() {
      if (!this.root.hidden) return {query:this.input.value,kind:this.kind,
        handler:this.group && location_key(this.group.fn,'handler')};
    }
  }

  // Inverse of the object-wide filter. Keep one precise access fixed while
  // comparing its possible registrations, without building the search index.
  class site_origins {
    constructor(finder,open) {
      const {panel}=finder,{t}=panel;
      this.panel=panel;
      this.path=new access_path(finder,open || (item=>panel.reveal(item.row,true)),()=>panel.bookmark());
      this.list=el('div','concurrency-site-entries');
      this.filter=new entry_query(finder,this.list,start=>this.page(start),
        open?t('筛选对照访问入口','Filter comparison entries'):t('筛选当前访问入口','Filter current entries'));
      this.count=el('strong','');
      this.prev=button(t('上一页','Previous page'),()=>this.page(this.start-result_page));
      this.next=button(t('下一页','Next page'),()=>this.page(this.start+result_page));
      this.locator=new registration_locator(t,t('定位已选入口','Locate selected entry'),()=>{
        if (!this.origin || !this.access) return;
        const back=this.filter.returnTo(this.start);
        this.locate_entry(this.origin.entry);
        this.list.querySelector('[aria-pressed=true]')?.focus();
        return back;
      },'concurrency-entry-locate');
      this.pager=el('div','concurrency-origin-pages',this.prev,this.next,this.locator.node);
      this.follow=button(t('跟踪该入口','Follow this entry'),()=>{
        if (this.origin && panel.info.contains(this.root)) finder.follow(this);
      },'concurrency-follow-entry');
      this.follow.hidden=true;
      this.root=el('section','concurrency-site-origins',
        el('div','concurrency-steps',this.count,this.follow,this.pager),this.filter.root,this.list,this.path.root);
      this.root.onkeydown=event=>{
        if (event.key!=='Escape' || !this.origin || this.fixed || event.isComposing) return;
        event.preventDefault();event.stopPropagation();
        const current=this.list.querySelector('[aria-pressed=true]');
        this.select();
        (current || this.list.firstElementChild)?.focus();
      };
    }

    snapshot() {
      if (!this.access) return;
      return {key:this.origin && origin_key(this.origin.entry),start:this.start,via:this.path.picks,filter:this.filter.snapshot()};
    }

    // Swap live drafts, including an unfinished re-selection, only between
    // the two visible sides. History retains confirmed locations alone.
    transfer() {
      const saved=this.snapshot(),pending=this.path.pending;
      if (!saved || !pending) return saved;
      const {edit,previous,start,search}=pending;
      const draft={previous,start,value:search?.value};
      if (edit) draft.edit={index:edit.index,site:edit.site,choices:edit.choices};
      return {...saved,draft};
    }

    set_entry(entry) {
      this.origin=entry?{entry}:undefined;
      this.follow.hidden=!entry;
      if (!entry) return;
      const {t}=this.panel;
      this.follow.title=t('在访问总览中定位','Locate in access overview')+' · '+(entry.name || irq_name(entry))+' · '+position(entry);
      this.follow.setAttribute('aria-label',this.follow.textContent+' · '+this.follow.title);
    }

    show(access,saved,row=access?.card.row) {
      if (this.access!==access || saved) this.byHandler=undefined;
      if (!access) {
        this.access=this.item=undefined;
        this.locator.update(true);
        this.set_entry();
        this.visible=undefined;
        this.filter.show();
        this.path.show(undefined);
        this.list.replaceChildren();
        return;
      }
      const {entries,fn}=access;
      if (this.access!==access || saved) {
        if (this.access!==access) this.visible=undefined;
        this.access=access;
        const entry=saved?.entry || (saved?.key && entries.find(row=>origin_key(row)===saved.key));
        this.set_entry(entry);
        this.filter.show(entries,saved?.filter);
        this.page(saved?.start || 0);
      }
      if (entries.length) {
        if (this.item?.row!==row) this.item={fn,row};
        this.path.show(this.origin,this.item,false,saved?.via,saved?.draft);
      } else this.path.show(undefined);
    }

    select(entry,pick,remember=true) {
      const active=this.origin?.entry;
      const handler=entry?.targets[0],prior=active?.targets[0];
      let via;
      if (entry && handler===prior) via=this.path.picks;
      else if (entry) {
        // This side only remembers explicit fork decisions. A different
        // registration of the same handler already shares the current path.
        via=this.byHandler?.get(handler);
        this.byHandler?.delete(handler);
        if (active && this.path.picks.length) {
          this.byHandler??=new Map();
          this.byHandler.set(prior,this.path.picks);
          if (this.byHandler.size>16) this.byHandler.delete(this.byHandler.keys().next().value);
        }
      }
      this.set_entry(entry);
      this.locator.update(true);
      for (const node of this.list.children) node.setAttribute('aria-pressed',String(node===pick));
      this.path.show(this.origin,this.item,false,via);
      this.onEntryChange?.();
      if (!remember) return;
      if (entry) this.root.scrollIntoView({block:'nearest'});
      this.panel.bookmark();
    }

    // A shared choice is a single visit. Update each page in place and let
    // the pair record both paths together, keeping focus on the group.
    locate_entry(entry) {
      let index=this.filter.matches.indexOf(entry);
      if (index<0) {
        index=this.access.entries.indexOf(entry);
        if (index<0) return;
        this.filter.show(this.access.entries);
        this.start=undefined;
      }
      const start=index-index%result_page;
      if (start!==this.start) this.page(start);
      if (entry!==this.origin?.entry) this.select(entry,this.list.children[index-start],false);
    }

    page(start) {
      if (!this.access) return;
      const {panel,access}=this,{t}=panel,entries=this.filter.matches;
      const size=entries.length;
      this.start=start>=0 && start<size?start:0;
      const end=Math.min(this.start+result_page,size);
      this.filter.page(this.start);
      const range=size>result_page?(this.start+1)+'–'+end+' / '+size:size;
      const matched=size!==access.entries.length && size<=result_page?size+' / '+access.entries.length:range;
      const heading=this.alternatives?t('其他入口','Other entries'):t('此处入口','Entries at this site');
      this.count.textContent=access.entries.length?heading+' · '+matched:t('入口待确认','Unresolved entry');
      this.prev.hidden=this.next.hidden=size<=result_page;
      this.prev.disabled=this.start===0;this.next.disabled=end===size;
      const visible=entries.slice(this.start,end);
      this.locator.update(!this.origin || visible.includes(this.origin.entry));
      this.pager.hidden=this.prev.hidden && this.locator.node.hidden;
      if (size && visible.length===this.visible?.length && visible.every((entry,i)=>entry===this.visible[i])) {
        visible.forEach((entry,i)=>this.list.children[i].setAttribute('aria-pressed',String(entry===this.origin?.entry)));
        return;
      }
      this.visible=visible;
      this.list.replaceChildren();
      if (!size && access.entries.length) this.list.append(el('small','concurrency-note',t('没有匹配的入口。','No matching entries.')));
      for (const entry of visible) {
        const kind=origin_kind(entry),name=entry.name || irq_name(entry);
        const label=kind==='thread'?t('线程','Thread')+' '+name:name;
        const pick=button(el('code','',label),()=>{
          if (!this.list.contains(pick) || !panel.info.contains(this.root)) return;
          if (this.origin?.entry!==entry) this.select(entry,pick);
          else if (!this.fixed) this.select();
        },'concurrency-site-origin');
        pick.dataset.kind=kind;
        pick.append(el('small','',position(entry)));
        pick.title=t('查看最短静态调用路径','Show shortest static call path')+' · '+label+' · '+entry.path+' · '+position(entry);
        pick.setAttribute('aria-pressed',String(this.origin?.entry===entry));
        this.list.append(pick);
      }
    }
  }

  // Keep the first and last common calls next to the incoming and outgoing
  // evidence. Wrap the intervening controls once, including any branch pickers.
  class shared_path_fold {
    constructor(joins,index,left,right,match) {
      const {fn,size,split}=match;
      Object.assign(this,{joins,index,size,context:fn.name+' → '+split});
      this.sides=[this.wrap(joins.left,left),this.wrap(joins.right,right)];
      this.display(false);
    }

    wrap(steps,start) {
      const body=el('span','concurrency-fold-body');
      const range=document.createRange();
      range.setStartBefore(steps[start+1].node);
      range.setEndBefore(steps[start+this.size-1].node.previousElementSibling);
      range.surroundContents(body);
      const toggle=button('',()=>{
        const {joins,index}=this;
        if (!joins.pair.live() || joins.matches[index]?.fold!==this) return;
        if (joins.at!==index) joins.select(index);
        if (joins.context && this.sides.some(side=>side.body.contains(joins.context))) joins.clearContext(false);
        this.display(body.hidden);
        // In a stacked pane, opening the first route moves the second one.
        toggle.scrollIntoView({block:'nearest'});
      },'concurrency-fold-toggle');
      body.before(toggle);
      toggle.onkeydown=body.onkeydown=event=>{
        if (body.hidden || event.key!=='Escape' || event.isComposing) return;
        event.preventDefault();event.stopPropagation();
        toggle.click();toggle.focus();
      };
      return {body,toggle};
    }

    display(expanded) {
      const {t}=this.joins.pair.panel;
      const label=expanded?t('收起共用段','Collapse shared calls'):t('展开共用段','Expand shared calls')+' · +'+(this.size-2);
      for (const {body,toggle} of this.sides) {
        body.hidden=!expanded;
        toggle.textContent=label;
        toggle.title=label+' · '+this.context+' · '+t('两侧同步','Both paths');
        toggle.setAttribute('aria-label',toggle.title);
        toggle.setAttribute('aria-expanded',String(expanded));
      }
    }

    mark(current) {
      for (const {toggle} of this.sides) toggle.setAttribute('aria-current',current?'step':'false');
    }

    remove() {
      for (const {body,toggle} of this.sides) {
        toggle.remove();
        const range=document.createRange();
        range.selectNodeContents(body);
        body.replaceWith(range.extractContents());
      }
    }
  }

  // A shortest path visits a function at most once. Index shared segments by
  // definition and compare exact call sites, independent of entry depth.
  class shared_callees {
    constructor(pair) {
      const {t}=pair.panel;
      this.pair=pair;
      this.matches=[];
      this.prefix=0;
      this.prev=button(t('上一处','Previous'),()=>this.select(this.at-1));
      this.next=button(t('下一处','Next'),()=>this.select(this.at+1));
      this.prev.title=t('上一个共同调用的函数','Previous shared callee')+' · ←';
      this.next.title=t('下一个共同调用的函数','Next shared callee')+' · →';
      this.count=el('output','concurrency-match-count');
      this.walk=el('div','concurrency-walk',this.prev,this.count,this.next);
      this.links=el('div','concurrency-route-line');
      this.heading=el('strong','');
      this.recentChains=new Map();
      this.chain=el('div','concurrency-shared-calls');
      this.fork=el('div','concurrency-fork');
      this.root=el('section','concurrency-joins',this.heading,this.walk,this.links,this.chain,this.fork);
      this.root.title=t('按当前侧路径列出从不同入口或调用点进入的同一函数。只对照静态路径，不表示执行顺序。',
        'Shared functions reached from distinct entries or call sites, in current path order. Static paths only, not execution order.');
      this.root.hidden=true;
      this.root.onkeydown=event=>{
        if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key==='Escape' && this.chain.contains(event.target) && this.matches[this.at]?.open) {
          event.preventDefault();event.stopPropagation();
          this.calls();this.chain.querySelector('[aria-expanded]').focus();
          return;
        }
        if (event.target.tagName==='INPUT' || this.matches.length<2) return;
        const at={ArrowLeft:this.at-1,ArrowRight:this.at+1,Home:0,End:this.matches.length-1}[event.key];
        if (at===undefined) return;
        event.preventDefault();event.stopPropagation();
        if (!this.matches[at] || at===this.at) return;
        const row=this.fork.contains(event.target)?this.fork:this.links;
        const columns=()=>row===this.fork?row.children:row.querySelectorAll(
          event.target.matches('.concurrency-locate-incoming')?'.concurrency-locate-incoming':'.concurrency-join-source');
        const column=[...columns()].indexOf(event.target);
        this.select(at);
        (columns()[column] || this.links.firstElementChild).focus();
      };
    }

    show(left,right) {
      // Changing a registration for the same handler or an access in the
      // same function replaces only an endpoint. Neither affects the calls.
      const distinct=left && this.pair.current.origin.entry!==this.pair.other.origin.entry;
      if (this.left===left && this.right===right && this.distinct===distinct) return this.refresh();
      this.unmark();
      for (const match of this.matches) match.fold?.remove();
      this.left=left;this.right=right;this.distinct=distinct;
      this.prefixView=undefined;
      this.boundaryNav=undefined;
      this.recentChains.clear();
      this.links.replaceChildren();this.chain.replaceChildren();this.fork.replaceChildren();
      this.matches=[];
      // Cache the common calls too. Leave the mutable access endpoints
      // out of both the prefix and the incoming call index.
      this.prefix=0;
      if (left && right) {
        const limit=Math.min(left.length,right.length)-1;
        while (this.prefix<limit && left[this.prefix].row===right[this.prefix].row) this.prefix++;
        // A thread or IRQ can start directly at a function which the other
        // path reaches via a call. In that case the registration is the link.
        const start=distinct?0:this.prefix+1,incoming=new Map();
        for (let i=start;i<right.length;i++) incoming.set(right[i].caller,i);
        for (let i=start;i<left.length;i++) {
          const fn=left[i].caller,j=incoming.get(fn);
          if (j===undefined) continue;
          const current=left[i-1],other=right[j-1];
          if (current && other && current.row===other.row) continue;
          // Consecutive identical calls form one segment. Keep references
          // to the next steps so changing an access updates its exact column.
          let size=0;
          while (i+size<left.length-1 && j+size<right.length-1 && left[i+size].row===right[j+size].row) size++;
          const a=left[i+size],b=right[j+size];
          const match={fn,current,other,start:i,peerStart:j,size,a,b,split:a.caller.name};
          if (size>result_page) match.fold=new shared_path_fold(this,this.matches.length,i,j,match);
          this.matches.push(match);
          i+=size;
        }
      }
      this.root.hidden=!this.matches.length;
      if (!this.root.hidden) this.select(0);
    }

    clearContext(restore=true) {
      // Keep only the reusable arrows, not their old route and source links.
      this.boundaryNav?.root.remove();
      this.context?.remove();this.context=this.rejoinEnds=undefined;
      this.clearLocation(restore);
    }

    clearLocation(restore=true) {
      if (!this.located) return;
      const {a,b,fold,prefix}=this.located;
      this.located=undefined;
      for (const step of [a,b]) step.node.classList.remove('concurrency-located-call');
      if (restore) fold?.display(false);
      if (prefix) this.pair.root.classList.add('concurrency-folded');
    }

    unmark() {
      this.clearContext();
      this.matches[this.at]?.fold?.mark(false);
      for (const step of this.marked || []) step.node.classList.remove('concurrency-join');
      for (const node of this.forks || []) node.classList.remove('concurrency-fork-point');
      this.marked=this.forks=this.incoming=this.boundaryLink=undefined;
    }

    comparedSource(label,name,row,peer,incoming=false) {
      const style=incoming?'concurrency-join-source':'concurrency-fork-source';
      if (!peer || row.name!==peer.name || (row.args===peer.args && !row.guards?.length && !peer.guards?.length))
        return this.source(label,name,row,style);
      const {expression,branch,title}=this.pair.panel.evidence(row);
      const node=this.source(label,incoming?name+' → '+expression:expression,row,style);
      node.classList.add('concurrency-call-evidence');
      if (branch) node.append(el('small','concurrency-route-guard',branch));
      if (title) node.title+='\n'+title;
      node.setAttribute('aria-label',node.title);
      return node;
    }

    source(label,name,row,style,owner=this.root) {
      const {pair}=this;
      const node=button(label?el('small','',label):undefined,()=>{
        if (pair.live() && owner.isConnected && owner.contains(node)) pair.panel.finder.origin.reveal(row,node);
      },style);
      node.append(el('code','',name),el('small','',position(row)));
      node.title=[label,name,row.path,position(row)].filter(Boolean).join(' · ');
      node.setAttribute('aria-label',node.title);
      return node;
    }

    // Enter the join at the actual caller column on either path. A handler
    // registration is not a call, so a one-sided join retains source links.
    incomingLink(match,peer) {
      const {t}=this.pair.panel;
      const {current:a,other:b}=match,step=peer?b:a;
      const side=peer?t('对照调用点','Comparison call site'):t('当前调用点','Current call site');
      const source=this.comparedSource(side,step.caller.name,step.row,(peer?a:b)?.row,true);
      if (!a || !b) return source;
      const locate=button('◎',()=>{
        // Start on the distinct incoming columns, then use the indexed
        // common segment. Do not move the summary's own filter or cursor.
        this.linkPaths(a,b,locate,this.links,{
          match,peer,summary:true,incoming:true,size:match.size+1,index:0,
          at:i=>i?this.callAt(match,i-1):{a,b},reveal:()=>locate
        });
      },'concurrency-locate-incoming');
      locate.title=t('在路径中定位','Locate in paths')+' · '+source.title;
      locate.setAttribute('aria-label',locate.title);
      return el('span','concurrency-incoming-call',source,locate);
    }

    refresh() {
      const match=this.matches[this.at];
      if (!match) return;
      const {current,other,a,b,split}=match,{pair}=this,{t}=pair.panel;
      const first=current?.row || pair.current.origin.entry,second=other?.row || pair.other.origin.entry;
      if (!this.incoming || this.incoming[0]!==first || this.incoming[1]!==second) {
        this.incoming=[first,second];
        this.links.replaceChildren(
          this.source(t('定义','Definition'),match.fn.name,match.fn,'concurrency-join-source'),
          current?this.incomingLink(match,false):
            this.source(t('当前入口','Current entry'),first.name || irq_name(first),first,'concurrency-join-source'),
          other?this.incomingLink(match,true):
            this.source(t('对照入口','Comparison entry'),second.name || irq_name(second),second,'concurrency-join-source'));
      }
      // Moving to another access column can replace an endpoint without
      // changing this earlier split. Retire links to the old pair of sites.
      if (this.rejoinEnds && (this.rejoinEnds.a!==this.left.at(-1).node || this.rejoinEnds.b!==this.right.at(-1).node))
        this.clearContext();
      if (this.forks?.[0]===a.node && this.forks[1]===b.node) return;
      this.clearContext();
      for (const node of this.forks || []) node.classList.remove('concurrency-fork-point');
      this.forks=[a.node,b.node];
      const same=a.row===b.row || same_use(a.row,b.row);
      match.diverges=!same;
      if (!same) for (const node of this.forks) node.classList.add('concurrency-fork-point');
      const title=same?t('同一访问位置','Same access site'):t('分歧位置','Paths diverge');
      const sources=same?[this.source('',a.row.name,a.row,'concurrency-fork-source')]:[
        this.comparedSource(t('当前','Current'),a.row.name,a.row,b.row),
        this.comparedSource(t('对照','Comparison'),b.row.name,b.row,a.row)
      ];
      // A shared access has one source but still has two route anchors.
      const label=same?t('定位访问点','Locate access site'):t('在路径中定位','Locate in paths');
      const locate=this.boundaryLink=button(label,()=>this.fromBoundary(match,locate),same?'concurrency-locate-site':'concurrency-locate-fork');
      this.fork.replaceChildren(el('strong','',title+' · '+split),...sources,locate);
    }

    markShared(a,b,{fold,prefix}) {
      if (prefix) {
        prefix=this.located?.prefix || this.pair.root.classList.contains('concurrency-folded');
        this.pair.root.classList.remove('concurrency-folded');
      }
      const opened=fold?.sides[0].body.hidden && fold.sides[0].body.contains(a.node);
      if (opened) fold.display(true);
      if (this.located) {
        for (const step of [this.located.a,this.located.b]) step.node.classList.remove('concurrency-located-call');
      }
      this.located={a,b,prefix,fold:opened?fold:this.located?.fold};
      for (const step of [a,b]) step.node.classList.add('concurrency-located-call');
    }

    callAt(match,i) {
      return {a:this.left[match.start+i],b:this.right[match.peerStart+i]};
    }

    // Keep a compact walk cheap: only the offset survives until expansion.
    // An already open list or a saved query owns its own reading position.
    compactLabel(match,toggle) {
      const {t}=this.pair.panel;
      const label=match.prefix?t('浏览共用路径','Browse shared path'):t('查看共用调用段','Browse shared calls');
      const row=match.resume===undefined?null:this.left[match.start+match.resume].row;
      const hint=row?' · '+row.name+' · '+position(row):'';
      toggle.textContent='… +'+(match.size-2)+hint;
      toggle.title=label+hint;
      toggle.setAttribute('aria-label',toggle.title+' · '+match.size);
    }

    // A compact summary keeps the whole segment addressable, even when
    // only the ends are shown. A filtered page supplies its own call order.
    callResult(source,owner,match,index,page) {
      const locate=button('◎',()=>{
        if (owner.hidden || !owner.isConnected || !owner.contains(locate)) return;
        const route={match,index,...(page || {
          size:match.size,at:i=>this.callAt(match,i),summary:true,
          reveal:i=>{
            if (match.size>3 && !match.open && !match.browse?.query) {
              match.resume=i>0 && i<match.size-1?i:undefined;
              this.compactLabel(match,owner.querySelector('[aria-expanded=false]'));
            }
            return locate;
          }
        })};
        const {a,b}=route.at(index);
        this.linkPaths(a,b,locate,owner,route);
      },page?'concurrency-locate-call':'concurrency-locate-summary');
      locate.title=this.pair.panel.t('在路径中定位','Locate in paths')+' · '+source.title;
      locate.setAttribute('aria-label',locate.title);
      return el('span','concurrency-shared-result',source,locate);
    }

    // From the split or common access, walk the preceding calls even
    // when the summary filter excludes them. Reuse the indexed pair.
    fromBoundary(match,locate,owner=this.fork,peer=false) {
      const {a,b,size}=match;
      const route={
        match,size,index:size-1,fromBoundary:true,atBoundary:true,peer,
        at:i=>this.callAt(match,i),
        reveal:()=>locate
      };
      this.linkPaths(a,b,locate,owner,route);
    }

    // Walk the ends of adjacent shared segments on the active side. The
    // summary is in left-path order, which can run backwards on the right.
    boundaryControls() {
      const {pair}=this,{t}=pair.panel;
      const move=delta=>{
        const arrow=delta>0?next:prev;
        if (arrow.disabled || !pair.live() || !this.context?.contains(root) || !root.isConnected) return;
        const peer=pair.other.root.contains(root);
        this.select(this.at+delta);
        this.fromBoundary(this.matches[this.at],this.boundaryLink,this.fork,peer);
        (arrow.disabled?(delta>0?prev:next):arrow).focus({preventScroll:true});
      };
      const prev=button('←',()=>move(-1),'concurrency-segment-prev');
      const next=button('→',()=>move(1),'concurrency-segment-next');
      const count=el('output','concurrency-match-count');
      const root=el('span','concurrency-walk',prev,count,next);
      const hint=(node,to,label)=>{
        const there=this.matches[to],here=this.matches[this.at];
        const [before,after]=to>this.at?[here,there]:[there,here];
        node.disabled=!there || after.peerStart<=before.peerStart+before.size;
        if (!node.disabled) {
          const {a,b,split}=there;
          const point=step=>call_label(step.row.name,step.row)+' · '+position(step.row);
          label+=' · '+split+' → '+point(a);
          if (a.row!==b.row && !same_use(a.row,b.row)) label+=' / '+point(b);
        }
        node.title=label;
        node.setAttribute('aria-label',label);
      };
      return {root,update:()=>{
        hint(prev,this.at-1,t('上一段末尾','Previous segment end'));
        hint(next,this.at+1,t('下一段末尾','Next segment end'));
        count.textContent=t('共用段 ','Segment ')+(this.at+1)+' / '+this.matches.length;
        return !prev.disabled || !next.disabled;
      }};
    }

    // A join already stores the two calls entering the same definition.
    // Never line up equal depths or jump backwards on a crossing path.
    afterSplit(match) {
      if (!match.diverges || !this.left || !this.right) return;
      const next=this.matches[match.prefix?0:this.at+1];
      if (next && (next.start<=match.start+match.size || next.peerStart<=match.peerStart+match.size)) return;
      const a=next?next.current:this.left.at(-1),b=next?next.other:this.right.at(-1);
      if (a===match.a && b===match.b) return;
      return {a,b,join:next?.fn.name};
    }

    // Keep the opposite call visible when the other column is off-screen.
    // Only materialize distinct calls the reader visits, local to this walk.
    peerPreview({row,caller}) {
      const {expression,branch,title:details}=this.pair.panel.evidence(row);
      const label=caller.name+' → '+expression;
      const body=el('span','concurrency-peer-preview',el('code','',label));
      if (branch) body.append(el('small','concurrency-route-guard',branch));
      const title=[label,row.path,position(row)].join(' · ');
      return {body,title:[title,details].filter(Boolean).join('\n')};
    }

    // The indexed steps already have exact DOM anchors, including two
    // calls on the same line. Move just one shortcut between those steps.
    linkPaths(a,b,locate,owner,route) {
      const {pair}=this,{t}=pair.panel;
      const live=()=>pair.live() && owner.isConnected && owner.contains(locate);
      if (!live()) return;
      this.clearContext();
      if (!route.atBoundary || !route.match.diverges) this.markShared(a,b,route.match);
      const previews=new WeakMap();
      const move=(here,there,focus=other)=>{
        if (!live() || !here.node.isConnected) return;
        if (!route.match.prefix && this.matches.length>1) {
          if (route.atBoundary && !route.forward) {
            const nav=this.boundaryNav??=this.boundaryControls();
            if (!context.contains(nav.root) && nav.update()) context.prepend(nav.root);
          } else this.boundaryNav?.root.remove();
        }
        const label=there===b?t('查看对照','Show comparison'):t('查看当前','Show current');
        other.textContent=label+' · '+position(there.row);
        if (here.row===there.row || same_use(here.row,there.row)) {
          other.title=label+' · '+there.caller.name+' → '+there.row.name+' · '+there.row.path+' · '+position(there.row);
        } else {
          if (!previews.has(there.row)) previews.set(there.row,this.peerPreview(there));
          const preview=previews.get(there.row);
          other.append(preview.body);
          other.title=label+' · '+preview.title;
        }
        other.setAttribute('aria-label',other.title);
        const change=here.node.nextElementSibling;
        const anchor=change?.classList.contains('concurrency-route-branch')?change:here.node;
        anchor.after(context);
        (focus.disabled?other:focus).focus({preventScroll:true});
        here.node.scrollIntoView({block:'center'});
        context.scrollIntoView({block:'nearest'});
      };
      const label=route.fromBoundary || route.summary?t('返回摘要','Back to summary'):t('返回共用调用段','Back to shared calls');
      const back=button(label,()=>{
        if (!live() || !context.isConnected) return;
        this.clearContext();
        const target=route.reveal(route.index);
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'nearest'});
      },'concurrency-return-fork');
      const other=button('',()=>{
        if (!live() || !context.isConnected) return;
        if (pair.current.root.contains(context)) move(b,a);
        else move(a,b);
      },'concurrency-other-fork');
      const context=this.context=el('span','concurrency-fork-context',other,back);
      this.routeControls(route,context,(point,focus)=>{
        if (!live() || !context.isConnected) return;
        const current=pair.current.root.contains(context);
        ({a,b}=point);
        if (route.atBoundary && !route.match.diverges) {
          this.clearLocation();
          this.markShared(a,b,{});
        } else if (route.forward && route.fromBoundary) this.markShared(a,b,{});
        else if (route.fromBoundary && route.atBoundary) this.clearLocation();
        else this.markShared(a,b,route.match);
        if (current) move(a,b,focus);
        else move(b,a,focus);
      });
      context.onkeydown=event=>{
        if (event.key!=='Escape' || event.isComposing) return;
        event.stopPropagation();event.preventDefault();
        if (route.atAccess) route.access.click();
        else if (route.forward) route.follow.click();
        else if (!!route.atBoundary!==!!route.fromBoundary) route.toggle.click();
        else back.click();
      };
      if (route.peer) move(b,a);
      else move(a,b);
    }

    routeControls(route,context,show) {
      const {t}=this.pair.panel,{match}=route;
      let walk;
      // The first different step or shared access after the segment
      // stays independent of the last visited search result.
      const after=this.afterSplit(match);
      if (after) {
        const label=after.join?t('定位汇合','Locate rejoin')+' · '+after.join:t('定位访问点','Locate access sites');
        const hint=({row,caller})=>caller.name+' → '+row.name+' · '+position(row);
        const follow=route.follow=button(label,()=>{
          if (context!==this.context || !context.isConnected || !route.atBoundary) return;
          route.forward=!route.forward;
          if (route.toggle) route.toggle.hidden=route.forward;
          if (route.access) {
            route.atAccess=false;
            route.access.hidden=!route.forward;
            updateAccess();
          }
          follow.textContent=route.forward?t('回到分歧','Back to split'):label;
          const point=route.forward?after:match;
          follow.title=describe(route.forward?match:after);
          show(point,follow);
        },'concurrency-follow-split');
        const describe=point=>follow.textContent+' · '+hint(point.a)+' / '+hint(point.b);
        follow.hidden=!route.atBoundary;
        follow.title=describe(after);
        context.prepend(follow);
        // A rejoin can still be many shared segments away from the two
        // actual accesses. Both final steps are indexed by the same paths.
        const ends={a:this.left.at(-1),b:this.right.at(-1)};
        const updateAccess=()=>{
          const target=route.atAccess?after:ends;
          route.access.textContent=route.atAccess?t('回到汇合','Back to rejoin'):t('定位访问点','Locate access sites');
          route.access.title=route.access.textContent+' · '+hint(target.a)+' / '+hint(target.b);
        };
        if (after.join) {
          this.rejoinEnds={a:ends.a.node,b:ends.b.node};
          const access=route.access=button('',()=>{
            if (context!==this.context || !context.isConnected || !route.forward) return;
            route.atAccess=!route.atAccess;
            updateAccess();
            show(route.atAccess?ends:after,access);
          },'concurrency-rejoin-access');
          access.hidden=true;
          follow.after(access);
        }
      }
      const describe=row=>row.name+' · '+position(row);
      const describeCall=({a,b})=>describe(a.row)+(a.row===b.row?'':' / '+position(b.row));
      if (route.size) {
        const label=match.diverges?t('查看分歧','Show split'):t('定位访问点','Locate access site');
        const title=label+' · '+match.split+' → '+describe(match.a.row)+(match.diverges?' / '+describe(match.b.row):'');
        const origin=route.fromBoundary?t('上一个共用调用','Previous shared call'):label;
        const toggle=route.toggle=button(origin,()=>{
          if (context!==this.context || !context.isConnected || route.forward) return;
          route.atBoundary=!route.atBoundary;
          if (route.follow) route.follow.hidden=!route.atBoundary;
          const point=route.atBoundary?match:route.at(route.index);
          if (walk) walk.hidden=route.atBoundary;
          toggle.textContent=route.atBoundary?t('回到调用','Back to call'):label;
          toggle.title=route.atBoundary?toggle.textContent+' · '+describeCall(route.at(route.index)):title;
          show(point,toggle);
        },match.diverges?'concurrency-shared-split':'concurrency-shared-access');
        toggle.title=route.fromBoundary?origin+' · '+describe(route.at(route.index).a.row):title;
        context.prepend(toggle);
      }
      if (route.size>1) {
        const step=(at,focus)=>{
          if (context!==this.context || !context.isConnected || route.atBoundary || at<0 || at>=route.size || at===route.index) return;
          route.index=at;
          update();
          show(route.at(at),focus);
        };
        const prev=button('←',()=>step(route.index-1,prev),'concurrency-shared-prev');
        const next=button('→',()=>step(route.index+1,next),'concurrency-shared-next');
        // In a filtered summary route.at maps directly to the selected
        // subset. From a split it maps to the complete shared call chain.
        const seekLabel=route.incoming?t('跳到路径中的调用','Jump to call on path'):t('跳到共用调用','Jump to shared call');
        const seek=route.size>2*result_page && new page_seek(t,seekLabel,
          ()=>({length:route.size,at:route.at}),at=>step(at,seek.input),point=>({
            label:describeCall(point),detail:[point.a.row,...(point.a.row===point.b.row?[]:[point.b.row])]
              .map(row=>row.path+' · '+position(row)+' · '+call_label(row.name,row)).join('\n')
          }),1);
        const count=seek?seek.root:el('output','concurrency-match-count');
        const update=()=>{
          if (seek) seek.show(route.index);
          else count.textContent=(route.index+1)+' / '+route.size;
          const hint=(node,at,label)=>{
            node.disabled=at<0 || at>=route.size;
            if (route.incoming && at===0) label=t('回到汇合处的调用','Back to incoming calls');
            node.title=node.disabled?label:label+' · '+describeCall(route.at(at));
            node.setAttribute('aria-label',node.title);
          };
          hint(prev,route.index-1,t('上一个共用调用','Previous shared call'));
          hint(next,route.index+1,t('下一个共用调用','Next shared call'));
        };
        walk=el('span','concurrency-walk',prev,count,next);
        if (seek) walk.classList.add('concurrency-route-seek');
        walk.hidden=!!route.atBoundary;
        context.prepend(walk);
        update();
        context.addEventListener('keydown',event=>{
          if (route.atBoundary || event.target===seek?.input || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const at={ArrowLeft:route.index-1,ArrowRight:route.index+1,Home:0,End:route.size-1}[event.key];
          if (at===undefined) return;
          event.preventDefault();event.stopPropagation();
          step(at,event.target);
        });
      }
    }

    // Only a visited, paged segment needs a search index. Keep the page and
    // query on that segment, never on the access endpoint or a detached DOM.
    browse(match,chain=this.chain) {
      const {pair}=this,{t}=pair.panel;
      const state=match.browse??={value:'',start:0,unfiltered:0};
      if (match.resume!==undefined) {
        state.anchor=match.resume;
        state.start=state.unfiltered=state.anchor-state.anchor%result_page;
        match.resume=undefined;
      }
      const input=el('input','concurrency-entry-search');
      input.type='search';
      input.value=state.value;
      input.placeholder=t('被调函数、实参、文件或 L12:3','Callee, argument, file or L12:3');
      input.setAttribute('aria-label',t('筛选共用调用段','Filter shared calls')+' · '+input.placeholder);
      const count=el('output','concurrency-match-count');
      const previous=button(t('上一页','Previous page'),()=>page(state.start-result_page,true));
      const next=button(t('下一页','Next page'),()=>page(state.start+result_page,true));
      const pages=el('div','concurrency-origin-pages',previous,next);
      const results=el('div','concurrency-shared-results');
      // The unfiltered segment is already indexed by its exact steps.
      // Dragging only needs two boundary rows, never a slice of the path.
      const segment={length:match.size,at:i=>this.left[match.start+i]};
      // Use offsets in the filtered subset, regardless of depth on either
      // side. Only re-render the list if returning to a different page.
      const offset=i=>state.hits?.[i].offset ?? i;
      const at=i=>this.callAt(match,offset(i));
      const mark=()=>{
        for (let i=0;i<results.children.length;i++) {
          const row=results.children[i];
          if (offset(state.start+i)===state.anchor) row.setAttribute('aria-current','location');
          else row.removeAttribute('aria-current');
        }
      };
      const reveal=i=>{
        // Only an explicit return from the paths moves the reading position.
        // Clearing a search then shows the same call in its full context.
        state.anchor=offset(i);
        state.unfiltered=state.anchor-state.anchor%result_page;
        const start=i-i%result_page;
        if (start!==state.start) page(start);
        else mark();
        return results.children[i-start].querySelector('.concurrency-locate-call');
      };
      const order={at,reveal};
      let visible=[];
      const seek=new page_seek(t,t('跳到共用调用页','Jump to shared call page')+' · '+match.fn.name,
        ()=>state.hits || segment,start=>page(start),({row})=>({
          label:row.name+' · '+position(row),detail:row.path+' · '+position(row)+' · '+call_label(row.name,row)
        }));
      chain.append(el('div','concurrency-entry-filter',input,count,pages),seek.root,results);
      const page=(start,focus=false)=>{
        if (!match.prefix && this.chain!==chain) return;
        if (!chain.contains(input) || (focus && !chain.isConnected)) return;
        const size=state.hits?.length ?? match.size;
        const end=Math.min(start+result_page,size);
        state.start=start;
        if (!state.hits) state.unfiltered=start;
        else if (state.recent?.has(state.query)) state.recent.get(state.query).start=start;
        seek.show(start);
        pages.hidden=size<=result_page;
        previous.disabled=!start;next.disabled=end===size;
        count.textContent=(end?start+1+'–'+end:'0')+' / '+size;
        if (this.located) this.clearContext();
        // A growing query often narrows only the tail. Keep the buttons
        // when their absolute and filtered positions are both unchanged.
        const same=order.start===start && visible.length===end-start &&
          visible.every((id,i)=>id===offset(start+i));
        order.size=size;
        order.start=start;
        if (!same) {
          visible=[];
          results.replaceChildren();
          if (!size) results.append(el('small','concurrency-note',t('没有匹配的调用点。','No matching call sites.')));
          for (let i=start;i<end;i++) {
            visible.push(offset(i));
            const {row}=at(i).a,source=this.source('',row.name,row,'concurrency-shared-call',chain);
            results.append(this.callResult(source,chain,match,i,order));
          }
          if (size && state.anchor!==undefined) mark();
        }
        if (focus) results.querySelector('button')?.focus();
      };
      input.oninput=()=>{
        if (!chain.isConnected || !chain.contains(input)) return;
        state.value=input.value;
        const query=input.value.trim().toLowerCase().replaceAll('\\','/');
        if (state.query===query) return;
        const saved=state.recent?.get(query);
        if (query) {
          const {terms,accepts,exact}=registration_terms(query);
          state.index??=this.left.slice(match.start,match.start+match.size).map(({row},offset)=>({
            row,offset,text:[call_label(row.name,row),row.path,position(row)].join(' ').toLowerCase().replaceAll('\\','/')
          }));
          const base=state.hits && !state.exact && query.startsWith(state.query)?state.hits:state.index;
          state.hits=saved?.hits || base.filter(({row,text})=>accepts(row) && terms.every(term=>text.includes(term)));
          state.exact=exact;
          // Keep the last four pages and subsets local to this segment.
          if (match.size<=maxSitesPerTarget && query.length<=256) {
            const recent=state.recent??=new Map();
            recent.delete(query);
            recent.set(query,saved || {hits:state.hits,start:0});
            if (recent.size>4) recent.delete(recent.keys().next().value);
          }
        } else state.hits=undefined;
        state.query=query;
        page(query?saved?.start || 0:state.unfiltered);
      };
      input.onkeydown=event=>{
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        if (event.key==='Escape' && input.value) {input.value='';input.oninput();}
        else if (event.key==='ArrowDown' || event.key==='Enter') results.querySelector('button')?.focus();
        else return;
        event.preventDefault();event.stopPropagation();
      };
      page(state.start);
    }

    calls(expanded=false) {
      const match=this.matches[this.at],{start,size}=match,{t}=this.pair.panel;
      if (this.located) this.clearContext();
      this.chain.replaceChildren();
      match.open=expanded;
      if (!size) return;
      const call=i=>{
        const {row}=this.left[start+i];
        const source=this.source('',row.name,row,'concurrency-shared-call',this.chain);
        const result=this.callResult(source,this.chain,match,i);
        if (expanded && i===match.resume) result.setAttribute('aria-current','location');
        this.chain.append(result);
      };
      const label=t('共用调用段','Shared calls');
      this.chain.append(el('strong','',label+' · '+size));
      if (size<=3) {
        for (let i=0;i<size;i++) call(i);
        return;
      }
      const toggle=button(expanded?t('收起','Collapse'):'',()=>{
        if (!this.pair.live() || !this.chain.contains(toggle)) return;
        this.calls(!expanded);
        const target=expanded?this.chain.querySelector('[aria-expanded]'):
          this.chain.querySelector('[aria-current=location] .concurrency-shared-call') || this.chain.querySelector('.concurrency-shared-call');
        (target || this.chain.querySelector('input')).focus();
      });
      toggle.setAttribute('aria-expanded',String(expanded));
      if (!expanded) {
        this.compactLabel(match,toggle);
        call(0);
        this.chain.append(toggle);
        call(size-1);
        return;
      }
      toggle.title=t('收起共用调用段','Collapse shared calls');
      toggle.setAttribute('aria-label',toggle.title);
      if (size>result_page) this.browse(match);
      else for (let i=0;i<size;i++) call(i);
      this.chain.append(toggle);
    }

    // Index the already matched definitions, not their (possibly unequal)
    // depths. During a drag the current chain and its open filter stay put.
    showWalk(at) {
      const {length}=this.matches,{t}=this.pair.panel;
      this.walk.hidden=length===1;
      this.prev.disabled=!at;
      this.next.disabled=at===length-1;
      this.walk.classList.toggle('concurrency-join-seek',length>=3);
      if (length<3) {
        this.seek?.root.replaceWith(this.count);
        this.count.textContent=(at+1)+' / '+length;
        return;
      }
      this.seek??=new page_seek(t,t('跳到共同调用的函数','Jump to shared callee'),
        ()=>this.matches,i=>{if (this.pair.live()) this.select(i);},
        ({fn,size,split})=>{
          const label=fn.name+' · '+position(fn)+(size?' → '+split:'');
          return {label,detail:label+' · '+fn.path};
        },1);
      this.count.replaceWith(this.seek.root);
      this.seek.show(at);
    }

    select(at) {
      const match=this.matches[at];
      if (!match) return;
      const {current,other}=match,{t}=this.pair.panel;
      this.unmark();
      this.at=at;
      match.fold?.mark(true);
      this.heading.textContent=!current && !other?t('共用处理函数','Shared handler'):t('共同调用的函数','Shared callees');
      this.marked=[current,other].filter(Boolean);
      for (const step of this.marked) step.node.classList.add('concurrency-join');
      this.showWalk(at);
      // The displayed calls depend only on the path pair. Reattach a
      // recent page intact, but keep expansion and filters after eviction.
      const saved=this.recentChains.get(match);
      const chain=saved || el('div','concurrency-shared-calls');
      if (chain!==this.chain) this.chain.replaceWith(chain);
      this.chain=chain;
      if (!saved) this.calls(match.open);
      if (match.size>result_page) {
        this.recentChains.delete(match);
        this.recentChains.set(match,chain);
        if (this.recentChains.size>4) this.recentChains.delete(this.recentChains.keys().next().value);
      }
      this.refresh();
    }
  }

  // Both lists refer to the same indexed registrations. Comparing handlers
  // or visible names would merge distinct threads that run the same code.
  class origin_comparison {
    constructor(pair,finder) {
      this.pair=pair;
      this.tabs=el('div','concurrency-origin-types');
      this.list=el('div','concurrency-entry-options');
      this.recent=[];
      this.options=new Map();
      this.locations=el('div','concurrency-origin-types');
      this.filter=new entry_query(finder,this.list,start=>this.page(start),finder.panel.t('筛选本组入口','Filter this group'));
      this.note=el('output','concurrency-note');
      this.shortcuts=el('div','concurrency-origin-types');
      this.common=el('section','concurrency-common');
      this.joins=new shared_callees(pair);
      this.root=el('section','concurrency-entry-comparison',this.tabs,this.shortcuts,this.filter.root,this.list,this.locations,this.note,this.common,this.joins.root);
      this.root.onkeydown=event=>{
        if (event.key!=='Escape' || !this.active || event.isComposing) return;
        event.preventDefault();event.stopPropagation();
        this.collapse();
      };
    }

    // Columns can share the exact same registration lists. Cache those lists
    // as an unordered pair, not by their labels or the current screen side.
    groupsFor(left,right) {
      const index=this.recent.findIndex(item=>
        (item.left===left && item.right===right) || (item.left===right && item.right===left));
      let groups;
      if (index>=0) [groups]=this.recent.splice(index,1);
      else {
        const rest=new Set(right),common=[],only=[];
        for (const entry of left) (rest.delete(entry)?common:only).push(entry);
        groups={left,right,common,only,other:[...rest],shared:new Set(common),visits:new Map()};
      }
      this.recent.unshift(groups);
      // Keep at most eight pairs and 16k registrations, always allowing
      // the active pair itself. No path nodes or controls are retained.
      let total=0;
      for (const [i,item] of this.recent.entries()) {
        total+=item.left.length+item.right.length;
        if (i && (i>=8 || total>16384)) {this.recent.length=i;break;}
      }
      return groups;
    }

    show() {
      const {current,other,panel}=this.pair,{t}=panel;
      const left=current.access.entries,right=other.access.entries;
      if (this.left!==left || this.right!==right) {
        this.reset(true);
        this.left=left;this.right=right;
        if (!left.length || !right.length) {
          this.note.textContent=t('有入口待确认，无法判断是否共用入口。','Unresolved entry. Shared reachability is unknown.');
          return;
        }
        const groups=this.groups=this.groupsFor(left,right);
        const reversed=groups.left!==left;
        this.shared=groups.shared;
        this.group('shared',t('共同入口','Shared entries'),groups.common,[current,other]);
        this.group('current',t('仅当前','Current only'),reversed?groups.other:groups.only,[current]);
        this.group('peer',t('仅对照','Comparison only'),reversed?groups.only:groups.other,[other]);
      }
      this.compare();
    }

    reset(retain=false) {
      if (!retain) this.recent.length=0;
      else if (this.groups) {
        this.remember();
        this.groups.open=this.active && this.filter.entries;
      }
      this.groups=undefined;
      this.clear_marks();
      this.pair.current.path.pending?.align();
      this.joins.show();
      this.filter.show();
      this.active=this.left=this.right=this.shared=undefined;
      this.options.clear();this.locations.replaceChildren();
      this.markedEntries=this.sides=undefined;
      this.expanded=false;
      this.tabs.replaceChildren();this.list.replaceChildren();
    }

    group(kind,label,entries,sides) {
      const open=()=>{
        this.active=tab;
        tab.setAttribute('aria-expanded','true');
        this.sides=sides;
        const saved=this.groups.visits.get(entries);
        this.filter.show(entries,saved);
        this.page(saved?.start || 0);
      };
      const tab=button(label+' '+entries.length,()=>{
        if (!this.pair.live() || !this.tabs.contains(tab)) return;
        if (this.active===tab) return this.collapse();
        this.remember();
        open();
      });
      tab.dataset.group=kind;tab.disabled=!entries.length;
      if (entries.length>result_page) tab.title=this.pair.panel.t('切回这对访问时恢复本组的筛选和页码',
        'Return to this access pair to restore the group filter and page');
      tab.setAttribute('aria-expanded','false');
      this.tabs.append(tab);
      if (this.groups.open===entries) open();
    }

    // At most three groups, all tied to the same registration lists.
    // Switching tabs can reuse both the filtered rows and their exact page.
    remember() {
      if (!this.active) return;
      this.active.setAttribute('aria-expanded','false');
      if (!this.filter.root.hidden) this.groups.visits.set(this.filter.entries,{
        ...this.filter.snapshot(),matches:this.filter.matches,start:this.start
      });
    }

    collapse() {
      this.remember();
      this.filter.show();
      this.list.replaceChildren();
      this.options.clear();this.locations.replaceChildren();
      this.active.focus();this.active=undefined;
    }

    locate(entry) {
      // Visiting both sides in succession still returns to the original page.
      let back=this.locations.querySelector('.concurrency-return-results');
      if (!back) {
        const restore=this.filter.returnTo(this.start);
        back=button(this.pair.panel.t('返回结果','Back to results'),()=>{
          if (this.pair.live() && this.locations.contains(back)) restore();
        },'concurrency-return-results');
      }
      let index=this.filter.matches.indexOf(entry);
      if (index<0) {
        index=this.filter.entries.indexOf(entry);
        if (index<0) return;
        this.filter.show(this.filter.entries);
      }
      this.page(index-index%result_page);
      this.locations.append(back);
      this.options.get(entry)?.focus();
    }

    // A registration can be selected on one side or both. A locator only
    // previews its row. Choosing that row explicitly applies it to the paths.
    mark_entries() {
      if (!this.active) return;
      const {current,other,panel}=this.pair,{t}=panel;
      const a=current.origin?.entry,b=other.origin?.entry;
      if (this.markedEntries && this.markedEntries.current===a && this.markedEntries.other===b) return;
      this.markedEntries={current:a,other:b};
      this.locations.replaceChildren();
      for (const [entry,node] of this.options) {
        let side='';
        if (entry===a) side=a===b?t('两侧','Both'):t('当前','Current');
        else if (entry===b) side=t('对照','Comparison');
        node.classList.toggle('concurrency-entry-selected',!!side);
        node.lastElementChild.textContent=(side?side+' · ':'')+entry.path+' · '+position(entry);
      }
      for (const entry of new Set(this.sides.map(side=>side.origin?.entry))) {
        if (!entry || this.options.has(entry) || this.shared.has(entry)!==(this.sides.length===2)) continue;
        const label=a===b?t('定位共用入口','Locate shared entry'):
          entry===a?t('定位当前入口','Locate current entry'):t('定位对照入口','Locate comparison entry');
        const jump=button(label+' · '+position(entry),()=>{
          if (this.pair.live() && this.locations.contains(jump)) this.locate(entry);
        },'concurrency-locate-entry');
        jump.title=label+' · '+panel.finder.origin.label({entry})+' · '+entry.path+' · '+position(entry);
        this.locations.append(jump);
      }
    }

    page(start) {
      const {panel}=this.pair,{t}=panel;
      const entries=this.filter.matches;
      this.start=start;
      this.markedEntries=undefined;
      this.filter.page(start);
      this.options.clear();
      this.list.replaceChildren();
      if (!entries.length) this.list.append(el('small','concurrency-note',t('没有匹配的入口。','No matching entries.')));
      const end=Math.min(start+result_page,entries.length);
      for (const entry of entries.slice(start,end)) {
        const name=panel.finder.origin.label({entry});
        const label=origin_kind(entry)==='thread'?t('线程','Thread')+' '+name:name;
        const pick=button(el('code','',label),()=>{
          if (!this.pair.live() || !this.list.contains(pick)) return;
          for (const side of this.sides) side.locate_entry(entry);
          this.collapse();panel.bookmark();
        },'concurrency-entry-option');
        pick.dataset.origin=origin_kind(entry);
        pick.append(el('small'));
        this.list.append(pick);
        this.options.set(entry,pick);
      }
      this.mark_entries();
      if (entries.length<=result_page) return;
      const move=offset=>{
        if (!this.pair.live() || !this.list.contains(prev)) return;
        this.page(offset);
        this.list.firstElementChild.focus();
      };
      const prev=button(t('上一页','Previous page'),()=>move(start-result_page));
      const next=button(t('下一页','Next page'),()=>move(end));
      prev.disabled=!start;next.disabled=end===entries.length;
      this.list.append(el('div','concurrency-origin-pages',prev,(start+1)+'–'+end+' / '+entries.length,next));
    }

    clear_marks() {
      this.joins.clearContext();
      this.note.replaceChildren();
      this.shortcuts.replaceChildren();
      this.common.replaceChildren();
      this.pair.root.classList.remove('concurrency-folded');
      for (const node of this.marks || []) {
        node.classList.remove('concurrency-split');
        node.removeAttribute('aria-description');
      }
      this.marks=undefined;
    }

    sync(source,target,label) {
      const entry=source.origin?.entry;
      if (!this.shared.has(entry)) return;
      const {panel}=this.pair,name=entry.name || irq_name(entry);
      const pick=button(label+' · '+name,()=>{
        if (!this.pair.live() || !this.shortcuts.contains(pick)) return;
        target.locate_entry(entry);
        if (this.active) this.collapse();
        this.tabs.firstElementChild.focus({preventScroll:true});
        panel.bookmark();
      },'concurrency-sync');
      pick.title=pick.textContent+' · '+entry.path+' · '+position(entry);
      this.shortcuts.append(pick);
    }

    // The same entry can have dozens of identical calls before the first
    // split. Use the same indexed browser as a later rejoined segment.
    prefixBrowser(match) {
      const {joins,pair}=this,{t}=pair.panel;
      const root=el('div','concurrency-shared-calls');
      const toggle=button('',()=>{
        if (!pair.live() || !this.common.contains(toggle) || this.expanded) return;
        if (joins.located?.prefix) joins.clearContext();
        match.open=!match.open;
        draw();
        if (match.open) root.querySelector('input').focus();
        else toggle.focus();
      },'concurrency-browse-prefix');
      const draw=()=>{
        root.replaceChildren();
        toggle.setAttribute('aria-expanded',String(!!match.open));
        if (!match.open) return joins.compactLabel(match,toggle);
        toggle.textContent=t('收起','Collapse');
        toggle.title=t('收起共用路径','Collapse shared path');
        toggle.setAttribute('aria-label',toggle.title+' · '+match.size);
        joins.browse(match,root);
      };
      root.onkeydown=event=>{
        if (event.key!=='Escape' || event.isComposing) return;
        event.stopPropagation();event.preventDefault();
        toggle.click();
      };
      draw();
      return {root,button:toggle};
    }

    // A prefix is shared only through identical call sites, never by matching
    // function names. Keep the original branches intact for independent edits.
    prefix(entry,steps,count) {
      const {panel}=this.pair,{t}=panel,{joins}=this;
      let match;
      if (joins.left===steps) {
        match=joins.prefixView??={prefix:true,start:0,peerStart:0,size:count,fn:steps[0].caller,
          a:steps[count],b:joins.right[count],split:steps[count].caller.name,diverges:true};
      }
      const line=el('div','concurrency-route-line');
      const append=node=>{
        if (line.childElementCount) line.append(el('span','concurrency-arrow','›'));
        line.append(node);
      };
      const link=(row,name,index)=>{
        const node=button(el('code','',name),()=>{
          if (this.pair.live() && this.common.contains(node) && !line.hidden) panel.finder.origin.reveal(row,node);
        },'concurrency-common-step');
        node.append(el('small','',position(row)));
        node.title=name+' · '+row.path+' · '+position(row);
        append(match && index!==undefined?joins.callResult(node,line,match,index):node);
      };
      if (entry.api!=='main') link(entry,entry.name || irq_name(entry));
      link(steps[0].caller,steps[0].caller.name);
      const call=i=>link(steps[i].row,steps[i+1].caller.name,i);
      let browser;
      if (count>3) {
        call(0);
        const label='… +'+(count-2);
        if (match) {
          browser=this.prefixBrowser(match);
          append(browser.button);
        } else append(el('span','concurrency-note',label));
        call(count-1);
      } else for (let i=0;i<count;i++) call(i);
      const toggle=button('',()=>{
        if (!this.pair.live() || !this.common.contains(toggle)) return;
        if (this.joins.located?.prefix) this.joins.clearContext();
        this.expanded=!this.expanded;
        apply();
      },'concurrency-common-toggle');
      const apply=()=>{
        this.pair.root.classList.toggle('concurrency-folded',!this.expanded);
        line.hidden=this.expanded;
        if (browser) browser.root.hidden=this.expanded;
        toggle.setAttribute('aria-expanded',String(this.expanded));
        toggle.textContent=this.expanded?t('合并共用路径','Merge shared path'):t('展开两侧路径','Expand both paths');
      };
      apply();
      this.common.append(el('strong','',t('共用路径','Shared path')),line,toggle);
      if (browser) this.common.append(browser.root);
    }

    // Each side owns a separate return anchor, even when the same caller
    // invokes one function twice on a single line.
    firstSplit(match,peer) {
      const {t}=this.pair.panel,{row}=peer?match.b:match.a;
      const side=peer?t('对照','Comparison'):t('当前','Current');
      const {expression,branch,title}=this.pair.panel.evidence(row);
      const locate=button(el('small','',side),()=>this.joins.fromBoundary(match,locate,this.note,peer),
        peer?'concurrency-first-peer':'concurrency-first-split');
      locate.classList.add('concurrency-call-evidence');
      locate.append(el('code','',expression),el('small','',position(row)));
      if (branch) locate.append(el('small','concurrency-route-guard',branch));
      const label=t('在路径中定位首处分歧','Locate first split in path');
      locate.title=[label,side,match.split+' → '+expression,row.path,position(row)].join(' · ');
      if (title) locate.title+='\n'+title;
      locate.setAttribute('aria-label',locate.title);
      return locate;
    }

    compare() {
      if (!this.tabs.childElementCount) return;
      this.mark_entries();
      this.clear_marks();
      const {current,other,panel}=this.pair,{t}=panel;
      current.path.pending?.align(other.path.via,t('沿用对照调用点','Use comparison call'));
      other.path.pending?.align(current.path.via,t('沿用当前调用点','Use current call'));
      this.note.textContent=t('只比较已确认的静态调用路径，不表示执行顺序。','Confirmed static paths only. Execution order is unknown.');
      const left=current.path.steps,right=other.path.steps;
      const complete=left?.length && right?.length && left.at(-1).row===current.item.row && right.at(-1).row===other.item.row;
      if (complete) this.joins.show(left,right);
      else this.joins.show();
      if (!current.origin || current.origin.entry!==other.origin?.entry) {
        this.sync(current,other,t('同步当前入口','Use current entry for both'));
        this.sync(other,current,t('同步对照入口','Use comparison entry for both'));
        return;
      }
      for (let i=this.joins.prefix;i<Math.min(left.length,right.length);i++) {
        const a=left[i],b=right[i];
        if (a.row===b.row || same_use(a.row,b.row)) continue;
        this.marks=[a.node,b.node];
        for (const node of this.marks) {
          node.classList.add('concurrency-split');
          node.setAttribute('aria-description',t('所选路径的首处分歧','First difference in the selected paths'));
        }
        // The first split need not lead to any shared callee. Use the
        // original call anchors even if the common segment is folded.
        const match={a,b,start:0,peerStart:0,size:complete && i===this.joins.prefix?i:0,
          prefix:true,split:a.caller.name,diverges:true};
        this.note.replaceChildren(el('strong','',t('静态路径分歧','Selected static paths diverge at')+' · '+match.split),
          this.firstSplit(match,false),this.firstSplit(match,true));
        if (i) this.prefix(current.origin.entry,left,i);
        return;
      }
      this.note.textContent=complete?t('所选静态路径相同。','Same selected static path.'):
        t('选择调用点后可对比路径。','Choose call sites to compare paths.');
    }
  }

  // Searching for a peer must not change the pinned call, its path or the
  // editor selection. Keep the candidate list local to the current object.
  class comparison_picker {
    constructor(pair) {
      const {t}=pair.panel;
      this.pair=pair;
      this.input=el('input','concurrency-entry-search');
      this.input.type='search';
      this.input.placeholder=t('函数、实参、条件、线程或 IRQ 7','Function, argument, guard, thread or IRQ 7');
      this.input.title=t('可组合接口、实参、判断条件、入口和文件范围，如 K_FOREVER IRQ 7 L12-30',
        'Combine API, argument, condition, entry and file range, e.g. K_FOREVER IRQ 7 L12-30');
      this.input.setAttribute('aria-label',pair.choose.textContent+' · '+this.input.placeholder);
      this.input.oninput=()=>this.filter();
      this.count=el('output','concurrency-match-count');
      this.prev=button(t('上一页','Previous page'),()=>this.page(this.start-result_page));
      this.next=button(t('下一页','Next page'),()=>this.page(this.start+result_page));
      this.list=el('div','concurrency-matches');
      this.recent=new Map();
      this.seek=new page_seek(t,t('跳到对照点页','Jump to comparison site page'),()=>this,
        start=>this.page(start),({row,access})=>({
          label:position(row)+' '+access.fn.name,detail:access.fn.name+' · '+row.name+' · '+row.path+' · '+position(row)
        }));
      this.locator=new registration_locator(t,t('定位已选对照点','Locate selected comparison site'),()=>this.locate(),
        'concurrency-locate-peer');
      this.root=el('section','concurrency-peer-picker',
        el('div','concurrency-entry-filter',this.input,this.count,this.locator.node,this.prev,this.next),this.seek.root,this.list);
      this.root.onkeydown=event=>{
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (event.key==='Escape') {
          if (this.locator.back) this.locator.node.click();
          else if (this.input.value) {this.input.value='';this.filter();this.input.focus();}
          else this.close();
        } else if (event.target===this.input && event.key==='ArrowDown') this.list.querySelector('button')?.focus();
        else if (event.target===this.input && event.key==='Enter') this.list.querySelector('button')?.click();
        else return;
        event.preventDefault();event.stopPropagation();
      };
    }

    open() {
      this.pair.origins.root.before(this.root);
      this.pair.choose.setAttribute('aria-expanded','true');
      if (this.pair.scope) this.input.value=this.pair.scope.value;
      this.filter();
      this.input.focus();this.input.select();
    }

    close(focus=true) {
      this.root.remove();
      this.locator.update(true);
      this.pair.choose.setAttribute('aria-expanded','false');
      if (focus) this.pair.choose.focus();
    }

    filter() {
      const {pair}=this;
      if (!pair.live() || pair.picker!==this) return;
      this.search();
      // The picker may be previewing a different query from the one in
      // the walk. Only the committed results share the walk's cursor.
      const index=!this.matches?pair.rank(pair.peer):this.matches===pair.scope?.matches?pair.at:this.start;
      this.page(index-index%result_page);
    }

    includes_entry() {
      const {peer,other}=this.pair,entry=other.origin?.entry;
      const subset=this.filtered.get(peer);
      return !entry || !subset || subset.includes(entry);
    }

    describe({pick,origins,label},entry=origins[0]) {
      label.textContent=this.pair.panel.finder.origin.label({entry})+(origins.length>1?' +'+(origins.length-1):'');
      pick.title=[...pick.children].map(node=>node.title || node.textContent).join(' · ');
      if (entry) pick.title+=' · '+entry.path+' · '+position(entry);
    }

    // A draft may describe the same call but a different thread or IRQ.
    // Repaint just the affected label when the registration changes.
    mark() {
      if (!this.root.parentElement) return;
      const {pair,peerRow}=this;
      const active=peerRow && this.includes_entry();
      if (peerRow) {
        this.describe(peerRow,active?pair.other.origin?.entry:undefined);
        peerRow.pick.setAttribute('aria-pressed',String(active));
      }
      this.locator.update(!!active);
    }

    // An uncommitted search has no rank for the current peer. Use the full
    // group's rank, retaining the exact draft and its owner subsets by reference.
    locate() {
      const {pair,query,matches,filtered,exact,length,start,ownerCount}=this;
      if (!pair.live() || pair.picker!==this) return;
      const value=this.input.value;
      if (matches && (matches!==pair.scope?.matches || !this.includes_entry())) {
        this.input.value='';
        this.search(false);
      }
      const rank=this.matches?pair.at:pair.rank(pair.peer);
      this.page(rank-rank%result_page);
      this.peerRow.pick.focus();
      return ()=>{
        this.input.value=value;
        Object.assign(this,{query,matches,filtered,exact,length,ownerCount});
        this.page(start);
        this.input.focus();
      };
    }

    // The unfiltered list omits the pin by rank. Seek without copying the group.
    at(index) {
      return this.matches?this.matches[index]:this.pair.atRank(index);
    }

    // Remember draft pages only for this pin and direction. Count shared owner
    // lists once per search, even for hundreds of calls in the same function.
    remember() {
      if (!this.matches || this.matches===this.pair.scope?.matches ||
          this.query.length>256 || this.matches.length>maxSitesPerTarget) return;
      if (this.ownerCount>maxSitesPerTarget) return;
      const {matches,filtered,exact,length,start,ownerCount}=this;
      this.recent.set(this.query,{matches,filtered,exact,length,start,ownerCount});
      if (this.recent.size>8) this.recent.delete(this.recent.keys().next().value);
    }

    search(remember=true) {
      const {pair}=this;
      const query=this.input.value.trim().toLowerCase().replaceAll('\\','/');
      const group=pair.groups.get(pair.kind);
      if (group===this.group && query===this.query) return;
      if (group!==this.group) this.recent.clear();
      else if (remember) this.remember();
      this.start=0;
      if (pair.scope?.query===query) {
        const {matches,filtered,exact}=pair.scope;
        Object.assign(this,{group,query,matches,filtered,exact,length:matches.length});
        return;
      }
      const cached=this.recent.get(query);
      if (cached) {
        this.recent.delete(query);
        Object.assign(this,{group,query},cached);
        return;
      }
      const {irq,terms,interrupt}=registration_terms(query);
      const {words,location,exact:positioned}=access_terms(terms);
      const exact=!!irq || positioned;
      const reuse=group===this.group && !exact && !this.exact && query.startsWith(this.query);
      const sites=reuse && this.matches?this.matches:group;
      this.group=group;this.query=query;this.exact=exact;
      // A handler may contain hundreds of accesses with the same owners.
      // Check each combination of remaining terms against those entries once.
      const origins=new Map();
      this.ownerCount=0;
      this.filtered=new Map();
      this.matches=!query?undefined:sites.filter(item=>{
        const {row,access,kind}=item;
        if (item===pair.primary || !location(row)) return false;
        item.text??=[access.fn.name,row.name,row.path,position(row),...accessLabels[kind]].join(' ').toLowerCase().replaceAll('\\','/');
        const rest=words.filter(word=>!item.text.includes(word) && !matches_evidence(pair.panel,row,word));
        if (!rest.length && !irq) return true;
        const entries=access.entries;
        if (!origins.has(entries)) origins.set(entries,new Map());
        const matches=origins.get(entries),key=rest.join(' ');
        if (!matches.has(key)) {
          const rows=entries.filter(entry=>interrupt(entry) && rest.every(word=>pair.other.filter.text(entry).includes(word)));
          matches.set(key,rows);
          this.ownerCount+=rows.length;
        }
        const found=matches.get(key);
        if (!found.length) return false;
        this.filtered.set(item,found);
        return true;
      });
      this.length=this.matches?.length ?? group.length-Number(pair.skip()!==Infinity);
    }

    // Share immutable results and the matching registrations with the
    // walk. Edits in the picker replace these collections, never mutate them.
    selection() {
      const {query,exact,matches,filtered}=this;
      if (matches) return {value:this.input.value.trim(),query,exact,matches,filtered};
    }

    restore(value,peer) {
      this.input.value=value;
      this.search();
      const index=this.matches?.indexOf(peer) ?? -1;
      if (index<0) return;
      this.pair.scope=this.selection();
      return index;
    }

    page(start) {
      const {pair,length}=this,{t}=pair.panel;
      const end=Math.min(start+result_page,length);
      this.start=start;
      this.seek.show(start);
      this.count.textContent=(end?start+1+'–'+end:'0')+' / '+length;
      this.prev.hidden=this.next.hidden=length<=result_page;
      this.prev.disabled=!start;this.next.disabled=end===length;
      this.list.replaceChildren();
      this.peerRow=undefined;
      if (!length) this.list.append(el('small','concurrency-note',t('没有匹配的对照点。','No matching comparison sites.')));
      for (let i=start;i<end;i++) {
        const item=this.at(i);
        const {row,kind,access}=item;
        const origins=this.filtered.get(item) || access.entries;
        const label=el('span');
        const badge=el('span','concurrency-action',t(...accessLabels[kind]));
        badge.dataset.kind=kind;
        const pick=button(badge,()=>{
          if (!pair.live() || !pair.root.contains(pick)) return;
          this.close();
          pair.scope=this.selection();
          pair.move(i,origins);
        },'concurrency-match');
        pick.append(el('strong','',access.fn.name+' · '+row.name),label,el('small','',row.path+' · '+position(row)));
        const note=access_note(pair.panel,row);
        if (note) pick.append(note);
        if (pair.peer===item) this.peerRow={pick,origins,label};
        else {
          this.describe({pick,origins,label});
          pick.setAttribute('aria-pressed','false');
        }
        this.list.append(pick);
      }
      this.mark();
    }
  }

  // The two paths end at one exact access, even on an object with only one
  // use. Keep that occurrence pinned, without creating a second site or wire.
  class entry_comparison {
    constructor(pair,finder) {
      const {panel,current}=pair,{t}=panel;
      Object.assign(this,{pair,panel,current,finder});
      this.label=t('对照入口','Compare entries');
      this.toggle=button(this.label,()=>{
        if (!this.live()) return;
        if (this.active) this.close();
        else {
          if (pair.peer) pair.close();
          this.show();
          this.root.scrollIntoView({block:'nearest'});
        }
        panel.bookmark();
      },'concurrency-compare-entries');
      this.toggle.setAttribute('aria-expanded','false');
    }

    live() {
      return this.panel.finder===this.finder && this.panel.info.contains(this.toggle);
    }

    build() {
      const {panel,current,finder}=this,{t}=panel;
      this.other=new site_origins(finder,item=>panel.reveal(item.row,true));
      this.other.fixed=this.other.alternatives=true;
      this.other.root.prepend(this.other.path.root);
      this.other.path.onrender=()=>this.compare();
      this.joins=new shared_callees(this);
      const side=(title,source)=>el('div','concurrency-compare-side',
        el('strong','concurrency-compare-title',title),source.root);
      this.note=el('small','concurrency-note');
      this.swap=button(t('交换入口','Swap entries'),()=>{
        if (!this.live() || !this.active) return;
        const left=current.transfer(),right=this.other.transfer();
        this.active=false;
        current.show(current.access,right);
        current.locate_entry(current.origin.entry);
        this.show(left);
        panel.bookmark();
      },'concurrency-swap-entries');
      this.left=side(t('当前入口','Current entry'),current);
      this.left.classList.add('concurrency-fixed-entry');
      this.right=side(t('对照入口','Comparison entry'),this.other);
      this.root=el('section','concurrency-comparison concurrency-same-site',
        el('div','concurrency-footer',this.note,this.swap),
        el('div','concurrency-pair',this.left,this.right),
        this.joins.root);
      this.root.onkeydown=event=>{
        if (event.key!=='Escape' || event.isComposing || !this.live()) return;
        event.preventDefault();event.stopPropagation();
        this.close();this.toggle.focus();panel.bookmark();
      };
    }

    show(saved) {
      const {panel,current}=this,{access}=current,{entries}=access,{t}=panel;
      if (!this.root) this.build();
      if (!current.origin) {
        const selected=this.finder.origin.selected?.entry;
        current.locate_entry(entries.includes(selected)?selected:current.visible[0] || entries[0]);
      }
      const entry=current.origin.entry;
      // Reuse the filtered set and both path indexes on changes of source
      // column. Rebuild the candidates only when the anchor changes.
      if (this.anchor!==entry || this.access!==access) {
        this.anchor=entry;this.access=access;
        const remaining=entries.filter(row=>row!==entry);
        this.candidates={entries:remaining,fn:access.fn,card:access.card};
        this.right.classList.toggle('concurrency-fixed-entry',remaining.length===1);
      }
      this.other.show(this.candidates,saved);
      if (!this.other.origin) {
        const options=this.candidates.entries,isIRQ=origin_kind(entry)==='irq';
        const next=options.find(row=>(origin_kind(row)==='irq')!==isIRQ) ||
          options.find(row=>row.targets[0]!==entry.targets[0]) || options[0];
        this.other.locate_entry(next);
      }
      current.fixed=this.active=true;
      if (current.root.firstElementChild!==current.path.root) current.root.prepend(current.path.root);
      if (!this.left.contains(current.root)) this.left.append(current.root);
      this.toggle.textContent=t('结束入口对照','End entry comparison');
      this.toggle.setAttribute('aria-expanded','true');
      this.note.textContent=t('同一访问位置','Same access site')+' · '+current.item.row.path+' · '+position(current.item.row)+
        t(' · 静态路径不表示执行顺序。',' · Static paths do not imply execution order.');
      panel.info.append(this.root);
      this.compare();
    }

    compare() {
      if (!this.active) return;
      const a=this.current.path,b=this.other.path;
      const {t}=this.panel;
      a.pending?.align(b.via,t('沿用对照调用点','Use comparison call'));
      b.pending?.align(a.via,t('沿用当前调用点','Use current call'));
      if (!a.pending && !b.pending && a.steps.length && b.steps.length) this.joins.show(a.steps,b.steps);
      else this.joins.show();
    }

    close(restore=true) {
      if (!this.active) return;
      this.active=this.current.fixed=false;
      this.toggle.textContent=this.label;this.toggle.setAttribute('aria-expanded','false');
      this.joins.show();
      this.current.path.pending?.align();
      this.current.root.append(this.current.path.root);
      this.other.show();
      this.candidates=this.access=this.anchor=undefined;
      this.root.remove();
      if (restore) this.panel.info.append(this.current.root);
    }
  }

  // Compare occurrences, not inferred transfers. Each side keeps its own
  // registration and branch choices. Only an explicit jump changes the pin.
  class access_comparison {
    constructor(finder) {
      const {panel}=finder,{t}=panel;
      this.panel=panel;
      this.current=new site_origins(finder);
      this.entries=new entry_comparison(this,finder);
      this.toggle=button(t('对照访问','Compare accesses'),()=>{
        if (!this.live()) return;
        if (!this.peer) return this.open();
        this.close();panel.bookmark();
      },'concurrency-compare');
      this.toggle.setAttribute('aria-expanded','false');
      this.from=el('span');
      this.to=el('span');
      this.tools=button(el('span','',t('访问','Sites')),()=>{
        if (this.live() && this.peer) this.expandTools(this.tools.getAttribute('aria-expanded')!=='true');
      },'concurrency-access-tools');
      this.tools.append(this.from,this.to);
      this.tools.setAttribute('aria-expanded','false');
      this.tools.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight');
      this.tools.onkeydown=event=>{
        if (!this.peer || !this.live() || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key==='ArrowLeft') this.prev.click();
        else if (event.key==='ArrowRight') this.next.click();
        else if (event.key==='Escape' && this.tools.getAttribute('aria-expanded')==='true') this.expandTools(false);
        else return;
        event.preventDefault();event.stopPropagation();
      };
      this.tags=el('div','concurrency-directions');
      this.counter=el('output','concurrency-match-count');
      const step=(label,delta)=>{
        const control=button(el('span','',label),()=>this.move(this.at+delta));
        control.title=label;
        control.setAttribute('aria-label',label);
        return control;
      };
      this.prev=step(t('上一处对照','Previous comparison'),-1);
      this.next=step(t('下一处对照','Next comparison'),1);
      this.choose=button(t('选择对照点','Choose comparison site'),()=>{
        if (!this.live() || !this.peer || this.choose.hidden) return;
        this.picker??=new comparison_picker(this);
        if (this.picker.root.parentElement) this.picker.close();
        else this.picker.open();
      },'concurrency-choose-peer');
      this.choose.setAttribute('aria-expanded','false');
      this.clear=button('',()=>{
        if (!this.live() || !this.scope) return;
        this.reset_picker();
        this.position();
        this.choose.focus();
        panel.bookmark();
      },'concurrency-clear-peer');
      this.clear.hidden=true;
      this.swap=button(t('交换访问','Swap accesses'),()=>this.exchange(),'concurrency-swap-accesses');
      this.swap.title=t('交换两处访问及各自的路径，保持源码位置','Swap both accesses and their paths without moving the editor');
      this.left=el('div','concurrency-compare-side');
      this.right=el('div','concurrency-compare-side');
      this.origins=new origin_comparison(this,finder);
      this.current.path.onrender=()=>this.entries.active?this.entries.compare():this.origins.compare();
      this.root=el('section','concurrency-comparison',
        el('div','concurrency-footer',this.tags,el('div','concurrency-peer-tools',this.swap,this.choose,this.clear),
          el('div','concurrency-walk',this.prev,this.counter,this.next)),
        this.origins.root,
        el('div','concurrency-pair',this.left,this.right));
      this.root.onkeydown=event=>{
        if (event.key!=='Escape' || event.isComposing || !this.live()) return;
        event.preventDefault();event.stopPropagation();
        this.close();this.toggle.focus();panel.bookmark();
      };
    }

    live() {
      return this.panel.info.contains(this.toggle) && this.panel.finder?.comparison===this;
    }

    // The compact header only changes visibility. The preview, its cached
    // pages and the selected entry paths never leave the live inspector.
    expandTools(expanded) {
      this.tools.setAttribute('aria-expanded',String(expanded));
      this.describeTools();
    }

    describeTools() {
      const {t}=this.panel,a=this.primary.row,b=this.peer.row;
      this.from.textContent=position(a);
      this.to.textContent=position(b);
      const label=this.tools.getAttribute('aria-expanded')==='true'?
        t('收起访问操作','Collapse access controls'):t('展开访问操作','Expand access controls');
      this.tools.title=[label+' · '+t('← → 切换对照点','← → Change comparison site'),t('当前','Current')+' · '+a.path+' · '+position(a),
        t('对照','Comparison')+' · '+b.path+' · '+position(b)].join('\n');
      this.tools.setAttribute('aria-label',this.tools.title);
    }

    open(row) {
      if (!this.live()) return;
      this.entries.close();
      this.index();
      const {primary,groups}=this,items=groups.get('all');
      // Prefer the other lane and a separate expression over the two
      // halves of a read-modify-write. Keep all sites available.
      const opposite=item=>(item.access.direction==='in')!==(primary.access.direction==='in') && !this.combined(item);
      const candidate=row?this.byRow.get(row):items.find(item=>opposite(item) && available(item.row)) ||
        items.find(opposite) || items.find(item=>item!==primary && !this.combined(item)) || items.find(item=>item!==primary);
      if (!candidate || candidate===primary) return;
      const preview=document.activeElement?.closest('.concurrency-preview-actions');
      this.build(candidate,'all');
      if (preview && !preview.getClientRects().length) this.tools.focus({preventScroll:true});
      this.root.scrollIntoView({block:'nearest'});
      this.panel.bookmark();
    }

    combined({row}) {
      const {row:active}=this.primary;
      return same_use(active,row);
    }

    // Built lazily for the displayed object alone. Filtering excludes the
    // pinned row by rank, so stepping never copies a list of all its peers.
    index() {
      if (!this.byRow) {
        this.byRow=new Map();
        const all=[];
        this.groups=new Map([['all',all]]);
        for (const [row,{card,index}] of this.panel.siteIndex) {
          const {access}=card,kind=access_kind({call:row,direction:access.direction});
          if (!this.groups.has(kind)) this.groups.set(kind,[]);
          const group=this.groups.get(kind);
          const item={row,access,index,kind,all:all.length,rank:group.length};
          this.byRow.set(row,item);
          all.push(item);group.push(item);
        }
      }
      this.primary=this.byRow.get(this.current.access.card.row);
    }

    snapshot() {
      const current=this.current.snapshot();
      if (this.entries.active) return {current,kind:'entries',other:this.entries.other.snapshot()};
      if (!this.peer) return {current};
      const {row,access}=this.peer;
      return {current,peer:location_key(row,access.direction),kind:this.kind,other:this.other.snapshot(),query:this.scope?.value};
    }

    show(access,saved) {
      const {panel}=this;
      const keep=this.entries.active && !saved && access===this.current.access;
      if (!keep) this.entries.close(false);
      if (this.sites!==panel.siteIndex) {
        this.sites=panel.siteIndex;
        this.byRow=this.groups=undefined;
        this.current.show();
        this.close();
      }
      const swap=!saved && access && this.peer?.row===access.card.row;
      const before=swap?this.primary:this.peer;
      const other=swap?this.current.transfer():saved?.other;
      this.current.show(access,swap?this.other.transfer():saved?.current);
      if (!access) return this.close();
      const restoreEntries=saved?.kind==='entries' && this.current.origin &&
        access.entries.some(entry=>origin_key(entry)===saved.other?.key);
      if ((keep || restoreEntries) && access.entries.length>=2) {
        if (this.peer) this.close();
        this.entries.show(saved?.other);
        return;
      }
      if (!this.peer && !saved?.peer) return this.close();
      this.index();
      const peer=saved?(saved.peer && this.groups.get('all').find(item=>location_key(item.row,item.access.direction)===saved.peer)):before;
      if (!peer || peer===this.primary) return this.close();
      this.build(peer,saved?.kind || this.kind,other,saved?.query);
    }

    reset_picker() {
      this.picker?.close(false);this.picker=undefined;
      this.scope=undefined;
      this.clear.hidden=true;
    }

    exchange() {
      if (!this.live() || !this.peer) return;
      const {panel,primary,peer,kind,scope,at,reverse}=this;
      // A peer query excludes the anchor. Reuse it only for the identical
      // pair in its original direction, including same-card occurrences.
      const prior=reverse?.primary===peer && reverse.peer===primary?reverse:undefined;
      const pin=panel.pinned;
      if (!panel.inspect(prior?.pin || peer.access.card.key,false,peer.index)) return;
      if (this.primary!==peer || this.peer!==primary) return;
      this.reverse={primary,peer,kind,scope,at,pin};
      if (prior) {
        this.kind=prior.kind;
        this.scope=prior.scope;
        this.position(prior.at);
      }
      this.swap.focus({preventScroll:true});
      this.swap.scrollIntoView({block:'nearest'});
      panel.bookmark();
    }

    close() {
      this.reverse=undefined;
      this.recentPeers=undefined;
      this.reset_picker();
      if (!this.peer) {
        if (this.current.access) this.panel.info.append(this.current.root);
        return;
      }
      this.unmark();
      this.tools.remove();
      this.tools.setAttribute('aria-expanded','false');
      this.primary=this.peer=undefined;
      this.origins.reset();
      this.other.show();
      this.root.remove();
      this.left.replaceChildren();this.right.replaceChildren();
      this.toggle.textContent=this.panel.t('对照访问','Compare accesses');
      this.toggle.setAttribute('aria-expanded','false');
      if (this.current.access) this.panel.info.append(this.current.root);
    }

    build(peer,kind,saved,query) {
      const {panel,primary}=this,{t}=panel;
      this.reverse=undefined;
      this.recentPeers=undefined;
      this.reset_picker();
      this.choose.hidden=this.groups.get('all').length<=result_page+1;
      this.other??=new site_origins(panel.finder,()=>this.jump());
      this.other.path.onrender=this.current.path.onrender;
      this.other.onEntryChange=()=>this.picker?.mark();
      this.toggle.textContent=t('结束对照','End comparison');
      this.toggle.setAttribute('aria-expanded','true');
      this.tags.replaceChildren();
      for (const [key,group] of this.groups) {
        const n=group.length-Number(key==='all' || primary.kind===key);
        if (!n) continue;
        const label=key==='all'?t('全部','All'):t(...accessLabels[key]);
        const tag=button(label+' '+n,()=>{
          if (!this.tags.contains(tag) || !this.live()) return;
          this.reset_picker();
          this.kind=key;
          this.move(key==='all' || key===this.peer.kind?this.rank(this.peer):0);
        });
        tag.dataset.kind=key;this.tags.append(tag);
      }
      this.kind=kind===peer.kind?kind:'all';
      this.left.replaceChildren(this.title(primary),this.current.root);
      let index;
      if (query && !this.choose.hidden) {
        this.picker=new comparison_picker(this);
        index=this.picker.restore(query,peer);
      }
      this.display(peer,saved,index);
      panel.info.prepend(this.tools);
      panel.info.append(this.root);
    }

    skip() {
      return this.kind==='all'?this.primary.all:this.kind===this.primary.kind?this.primary.rank:Infinity;
    }

    rank(peer) {
      const rank=this.kind==='all'?peer.all:peer.rank;
      return rank-Number(rank>this.skip());
    }

    atRank(at) {
      return this.groups.get(this.kind)[at+Number(at>=this.skip())];
    }

    // All columns on a card share a registration set and path choices.
    // Carry those choices across cards only within this live comparison.
    // Unlike history snapshots, these references never cross a model change.
    resumePeer(access,entries) {
      const {other}=this;
      if (other.access===access) return;
      const saved=this.recentPeers?.get(access);
      this.recentPeers?.delete(access);
      const entry=other.origin?.entry,filter=other.filter.snapshot();
      const filtered=filter && (filter.query || filter.handler || filter.kind!=='all');
      if (entry || other.start || filtered) {
        const recent=this.recentPeers??=new Map();
        if (filter) filter.matches=other.filter.matches;
        recent.set(other.access,{entry,filter,start:other.start,via:other.path.picks});
        if (recent.size>16) recent.delete(recent.keys().next().value);
      }
      // An explicit thread or IRQ filter takes precedence over a prior choice.
      if (!entries || entries===access.entries || (saved?.entry && entries.includes(saved.entry))) return saved;
    }

    move(at,entries) {
      if (!this.live() || !this.peer) return;
      const target=this.scope?this.scope.matches[at]:this.atRank(at);
      if (!target || target===this.primary) return;
      if (target!==this.peer) this.reverse=undefined;
      if (this.scope) entries=this.scope.filtered.get(target) || target.access.entries;
      this.display(target,this.resumePeer(target.access,entries),at);
      if (entries?.length===1) this.other.locate_entry(entries[0]);
      else if (entries && this.other.origin && !entries.includes(this.other.origin.entry)) this.other.select(undefined,undefined,false);
      if (this.picker?.root.parentElement) this.picker.filter();
      this.panel.bookmark();
    }

    unmark() {
      this.graphBar?.remove();
      this.graphBar=undefined;
      if (this.marker) {
        const {panel,marker}=this,{card,link}=marker;
        card.node.classList.remove('concurrency-compared');
        link.node?.classList.remove('concurrency-compared');
        // A preview temporarily labels the other card and wire with its
        // exact column. Revert only if it was not promoted to the selection.
        if (panel.pinned!==card.key && panel.pinned!==link.key && marker.index!==this.prior &&
            panel.siteIndex.get(card.row)?.card===card) panel.select_access(marker,this.prior);
      }
      this.marker=undefined;
      this.panel.info.querySelector('.concurrency-occurrence.concurrency-compared')?.classList.remove('concurrency-compared');
    }

    position(index) {
      this.at=this.scope?index:this.rank(this.peer);
      const length=this.scope?.matches.length ?? this.groups.get(this.kind).length-Number(this.skip()!==Infinity);
      this.clear.hidden=!this.scope;
      if (this.scope) {
        this.clear.textContent=this.panel.t('清除筛选','Clear filter')+' · '+this.scope.value;
        this.clear.title=this.clear.textContent;
      }
      this.counter.textContent=(this.at+1)+' / '+length;
      this.prev.disabled=!this.at;this.next.disabled=this.at===length-1;
      for (const tag of this.tags.children) tag.setAttribute('aria-pressed',String(tag.dataset.kind===this.kind));
    }

    display(peer,saved,index) {
      this.unmark();
      this.peer=peer;
      this.describeTools();
      this.position(index);
      this.other.show(peer.access,saved,peer.row);
      this.right.replaceChildren(this.title(peer),this.other.root);
      this.origins.show();
      if (peer.access===this.primary.access) {
        this.panel.info.querySelector('.concurrency-occurrence[data-index="'+peer.index+'"]')?.classList.add('concurrency-compared');
      } else {
        this.marker=peer.access;
        this.prior=peer.access.index;
        if (peer.index!==this.prior) this.panel.select_access(peer.access,peer.index);
        this.marker.card.node.classList.add('concurrency-compared');
        this.marker.link.node?.classList.add('concurrency-compared');
      }
    }

    title(item) {
      const {panel}=this,{t}=panel,{row,access,kind}=item;
      const active=item===this.primary;
      const label=active?t('当前','Current'):t('对照','Compare');
      const badge=el('span','concurrency-action',t(...accessLabels[kind]));
      badge.dataset.kind=kind;
      const jump=button(row.path+' · '+position(row),()=>{
        if (!this.live() || !this.root.contains(jump)) return;
        if (active) panel.reveal(row,true);else this.jump();
      });
      jump.title=active?t('打开源码','Open source'):t('选为当前访问并打开源码','Select this access and open source');
      const locate=button(t('在图中定位','Locate in graph'),()=>{
        if (this.live() && this.root.contains(locate)) this.preview(item,locate);
      },'concurrency-locate-access');
      locate.setAttribute('aria-label',locate.textContent+' · '+label+' · '+position(row));
      const heading=el('div','concurrency-compare-title',el('strong','',label),badge,el('code','',access.fn.name+' · '+row.name),
        jump,locate,access_note(panel,row));
      if (!available(row)) heading.append(el('small','',t('编译条件未生效或待确认','Inactive or unresolved build condition')));
      if (!active && this.combined(item)) heading.append(el('small','',t('同一处读写','Same read-modify-write')));
      return heading;
    }

    // This is a camera preview. Inspecting a card instead would exchange
    // the two accesses, discard draft filters and reselect every wire.
    preview(item,origin) {
      const {panel,primary,peer}=this,{camera,t}=panel;
      this.graphBar?.querySelector('.concurrency-return-pair').click();
      const {x,y,scale,fitted}=camera;
      const bar=this.graphBar=el('div','concurrency-graph-sites');
      const live=()=>this.live() && panel.info.contains(bar);
      // Keep the inspector's order. Two readers (or two writers) point
      // away from (or into) the same object, not from one site to another.
      const {card,link}=primary.access,object=link.from===card?link.to:link.from;
      // Cache at most three scene-space boxes for this preview. Panning
      // and zooming keep them valid. A layout redraw replaces the wires.
      const boxes=new Map();
      let drawing=panel.wires;
      const bounds=node=>{
        if (drawing!==panel.wires) {
          drawing=panel.wires;
          boxes.clear();
        }
        if (!boxes.has(node)) boxes.set(node,panel.card_box(node));
        return boxes.get(node);
      };
      const select=(label,name,title,first,second=first)=>{
        const pick=button(el('span','',label),()=>{
          if (!live()) return;
          for (const node of [current,shared,comparison]) node.setAttribute('aria-pressed',String(node===pick));
          const a=bounds(first),b=bounds(second);
          camera.scale=1;
          camera.centerPair(a,b);
          pick.focus({preventScroll:true});
          bar.scrollIntoView({block:'end'});
        });
        pick.append(el('code','',name));
        pick.title=title;
        return pick;
      };
      const site=({access,row,kind},other,label)=>{
        const caption=[label,t(...accessLabels[kind]),position(row)].join(' · ');
        return select(caption,access.fn.name,[access.fn.name,row.name,row.path,position(row)].join(' · '),
          access.card,other.access.card);
      };
      const arrow=({access,kind},left)=>{
        const node=el('span','concurrency-graph-arrow');
        node.dataset.flow=kind==='access'?'neutral':(access.link.to===object)===left?'forward':'reverse';
        node.setAttribute('aria-hidden','true');
        return node;
      };
      const current=site(primary,peer,t('当前','Current')),comparison=site(peer,primary,t('对照','Compare'));
      const shared=select(t('共用对象','Shared object'),object.label,object.node.dataset.tip,object);
      shared.className='concurrency-locate-object';
      const back=button(t('返回对照','Back to comparison'),()=>{
        if (!live()) return;
        bar.remove();this.graphBar=undefined;
        Object.assign(camera,{x,y,scale,fitted});
        if (fitted) camera.fit();else camera.apply();
        origin.focus({preventScroll:true});origin.scrollIntoView({block:'nearest'});
      },'concurrency-return-pair');
      bar.append(current,arrow(primary,true),shared,arrow(peer,false),comparison);
      const same=primary.access===peer.access?el('small','',t('同一张卡片','Same card')):undefined;
      bar.append(el('div','concurrency-graph-back',same,back));
      panel.info.prepend(bar);
      (item===primary?current:comparison).click();
    }

    jump() {
      const {panel,peer}=this;
      if (!this.live() || !peer) return;
      panel.locate_access(panel.data.objects.get(panel.selected),peer.row,false);
      panel.reveal(peer.row,true);panel.bookmark();
    }
  }

  // Keep the original occurrence as the key. Same-named declarations and two
  // operations on one line must never be resolved from their visible labels.
  function search_rows(data) {
    const scopes=new Map(),sites=new WeakMap();
    function item(key,row,kind,label,detail,extra) {
      const text=[label,detail,extra,row.path,position(row),...accessLabels[kind]].join(' ').toLowerCase().replaceAll('\\','/');
      return {key,row,kind,label,detail,text};
    }
    function access(obj,site) {
      const {call,fn,direction}=site;
      if (!sites.has(call)) {
        const label=direction==='in'?obj.name+' → '+fn.name:fn.name+(direction==='out'?' → ':' — ')+obj.name;
        const row=item(obj.key,call,access_kind(site),label,call.name,obj.decl?.path);
        row.fn=fn;
        sites.set(call,row);
      }
      return sites.get(call);
    }
    let lastRelated,byEntry;
    // Inspecting one object's origins need not index the rest of the project.
    return function rows(key) {
      // Registrations with one handler share the same reachable sites. Hold
      // one grouped view and reuse search text with the per-object results.
      if (Array.isArray(key)) {
        if (lastRelated===key) return byEntry;
        const groups=new Map();
        for (const {obj,site} of key) {
          if (!groups.has(obj)) groups.set(obj,[]);
          groups.get(obj).push(access(obj,site));
        }
        lastRelated=key;
        byEntry=[...groups.values()].flat();
        return byEntry;
      }
      if (scopes.has(key)) return scopes.get(key);
      const result=[],obj=data.objects.get(key),irq=data.interrupts.get(key);
      if (key===undefined) {
        for (const collection of [data.objects,data.interrupts])
          for (const id of collection.keys()) for (const row of rows(id)) result.push(row);
      } else if (irq) result.push(item(key,irq,'irq',irq_name(irq)+' → '+(irq.handler || irq.expression),irq.api));
      for (const site of obj?.sites || []) result.push(access(obj,site));
      if (obj?.decl) result.push(item(key,obj.decl,'decl',obj.name,obj.kind));
      scopes.set(key,result);
      return result;
    };
  }

  // Switch between runs of visits without paging through a busy object.
  // Registration identity matters even when two threads share a handler.
  class object_switcher {
    constructor(finder) {
      this.finder=finder;
      this.visits=new Map();
      const {t}=finder.panel;
      const label=t('切换对象','Switch object');
      this.pick=select(label,[],'',value=>this.jump(Number(value)));
      this.placeholder=el('option','',t('选择对象','Choose an object'));
      this.placeholder.disabled=true;this.placeholder.value='-1';
      this.pick.onfocus=this.pick.onpointerdown=()=>this.populate();
      this.previous=button('‹',()=>this.jump(this.index-1),'concurrency-object-prev');
      this.next=button('›',()=>this.jump(this.index+1),'concurrency-object-next');
      this.previous.title=t('上一个对象','Previous object');
      this.next.title=t('下一个对象','Next object');
      for (const control of [this.previous,this.next]) control.setAttribute('aria-label',control.title);
      this.count=el('output','concurrency-object-count');
      this.count.setAttribute('aria-label',t('当前对象位置','Current object position'));
      this.root=el('div','concurrency-switch',el('label','',el('span','',label),this.pick),
        el('div','concurrency-object-steps',this.previous,this.count,this.next));
      this.root.hidden=true;
    }

    update(groups) {
      this.groups=groups;
      this.root.hidden=!groups || groups.size<2;
      this.runs=this.root.hidden?[]:[...groups.values()];
      this.populated=false;
      this.index=undefined;
      if (this.root.hidden) this.pick.replaceChildren();
    }

    option(run) {
      const {panel,items}=this.finder,{t}=panel;
      if (!run) return this.placeholder;
      const obj=panel.data.objects.get(run.key);
      const source=obj.decl || items[run.start].row;
      const count=t(run.size+' 处',run.size===1?'1 site':run.size+' sites');
      const where=Number.isInteger(source.column)?position(source):'L'+source.line;
      const kind=obj.decl?'':t('访问 ','Access ');
      const node=el('option','',obj.name+' · '+count+' · '+kind+source.path+' · '+where);
      node.value=String(run.index);
      return node;
    }

    // Keep large result sets cheap while typing or stepping. Expand the
    // native selector on first use, then reuse it across graph changes.
    populate() {
      if (this.populated || this.root.hidden) return;
      const options=document.createDocumentFragment();
      if (this.index===-1) options.append(this.placeholder);
      for (const run of this.runs) options.append(this.option(run));
      this.pick.replaceChildren(options);
      this.populated=true;
      this.pick.value=String(this.index);
    }

    sync() {
      if (this.root.hidden) return;
      const run=this.groups.get(this.finder.panel.selected);
      const index=run?.index ?? -1;
      if (index===this.index) return;
      this.index=index;
      this.previous.disabled=index<=0;
      this.next.disabled=index===this.runs.length-1;
      this.count.textContent=(run?index+1:'—')+' / '+this.runs.length;
      if (this.runs.length<=entry_page || document.activeElement===this.pick) this.populate();
      if (this.populated) {
        if (run) this.placeholder.remove();
        else if (!this.placeholder.parentNode) this.pick.prepend(this.placeholder);
        this.pick.value=String(index);
      } else this.pick.replaceChildren(this.option(run));
      this.pick.title=this.pick.selectedOptions[0]?.textContent || this.pick.getAttribute('aria-label');
    }

    record() {
      const {origin,path}=this.finder;
      if (!origin.allObjects || !path.item || path.preview || path.origin!==origin.selected) return;
      const {key,row}=path.item,id=JSON.stringify([origin.selected.key,key]);
      this.visits.delete(id);
      this.visits.set(id,{row,via:path.picks});
      if (this.visits.size>64) this.visits.delete(this.visits.keys().next().value);
    }

    jump(index) {
      const {finder}=this,run=this.runs[index];
      if (!run || finder.panel.finder!==finder || finder.body.hidden || this.root.hidden) return;
      this.record();
      const saved=this.visits.get(JSON.stringify([finder.origin.selected.key,run.key]));
      const at=saved && finder.indices.get(saved.row);
      const focus=document.activeElement;
      if (at===undefined) finder.open(finder.items[run.start]);
      else finder.open(finder.items[at],saved.via);
      if (focus.disabled) this.pick.focus({preventScroll:true});
    }
  }

  class access_finder {
    // The same direct call can occur in both shortest-path trees. Reuse its
    // source key and searchable text only within this model.
    viaKeys=new WeakMap();
    viaText=new WeakMap();
    viaQueries=new WeakMap();
    viaFilters=new WeakMap();
    viaSites=new WeakMap();

    via_key(site) {
      if (!this.viaKeys.has(site)) this.viaKeys.set(site,location_key(site,'via'));
      return this.viaKeys.get(site);
    }

    // Index only the portion of a large fork actually searched. Its index
    // expires with the underlying shortest-path cache, including on rebuild.
    via_index(sites,key) {
      if (sites.length<=result_page) return sites.findIndex(site=>this.via_key(site)===key);
      let index=this.viaSites.get(sites);
      if (!index) {
        index={byKey:new Map(),next:0};
        this.viaSites.set(sites,index);
      }
      while (!index.byKey.has(key) && index.next<sites.length) {
        const site=sites[index.next++],id=this.via_key(site);
        if (!index.byKey.has(id)) index.byKey.set(id,index.next-1);
      }
      return index.byKey.get(key) ?? -1;
    }

    constructor(panel) {
      const {t}=panel;
      this.panel=panel;
      this.input=el('input','concurrency-find');
      this.input.type='search';
      this.input.placeholder=t('搜索对象、接口、函数、实参或条件','Find object, API, function, argument or guard');
      this.input.title=t('可组合文件、实参、条件和行列范围，如 main.c K_NO_WAIT L12:3-L20:8',
        'Combine file, argument, guard and source range, e.g. main.c K_NO_WAIT L12:3-L20:8');
      this.input.setAttribute('aria-label',this.input.placeholder);
      this.toggle=button(t('访问总览','Access overview'),()=>this.show(this.body.hidden),'concurrency-overview');
      this.back=button(t('返回原访问','Back to original site'),()=>this.return_to_site(),'concurrency-back-site');
      this.back.hidden=true;
      this.origin=new origin_filter(this);
      this.path=new access_path(this,item=>this.open(item),()=>this.remember());
      this.comparison=new access_comparison(this);
      this.scope=button(t('仅当前对象','Current only'),()=>{
        this.local=!this.local;this.filter();
      },'concurrency-scope');
      this.entryScope=button(t('同入口全部对象','All objects at this entry'),()=>{
        if (panel.finder!==this || !this.origin.selected?.entry) return;
        this.origin.allObjects=!this.origin.allObjects;
        if (this.origin.allObjects) this.origin.show(false);
        this.filter();
        this.entryScope.focus();
      },'concurrency-entry-scope');
      this.summary=el('small','concurrency-note');
      this.summary.setAttribute('role','status');
      this.summary.hidden=true;
      this.switcher=new object_switcher(this);
      this.tags=el('div','concurrency-directions');
      this.list=el('div','concurrency-matches');
      this.pages=el('div','concurrency-pages');
      this.seek=new page_seek(t,t('跳到访问结果页','Jump to access results page'),()=>this.items,
        offset=>this.page(offset),({key,label,row})=>{
          const name=panel.data.objects.get(key)?.name || label;
          const at=Number.isInteger(row.column)?position(row):'L'+row.line;
          return {label:at+' '+name,detail:label+' · '+row.path+' · '+at};
        });
      this.locate=button(t('定位当前访问','Locate current access'),()=>{
        if (this.locate.hidden || panel.finder!==this || this.body.hidden) return;
        this.highlight();
        this.list.querySelector('[aria-pressed=true]')?.focus();
      },'concurrency-locate-match');
      this.locate.hidden=true;
      this.previous=button(t('上一条匹配','Previous match'),()=>this.step(-1),'concurrency-match-prev');
      this.next=button(t('下一条匹配','Next match'),()=>this.step(1),'concurrency-match-next');
      this.previous.title=this.previous.textContent+' ↑';
      this.next.title=this.next.textContent+' ↓';
      this.previous.setAttribute('aria-keyshortcuts','ArrowUp');
      this.next.setAttribute('aria-keyshortcuts','ArrowDown');
      this.count=el('output','concurrency-match-count');
      this.count.setAttribute('aria-label',t('当前匹配位置','Current match'));
      this.walk=el('div','concurrency-walk',this.previous,this.count,this.next);
      this.body=el('section','concurrency-results',this.tags,this.summary,this.switcher.root,this.seek.root,this.list,
        el('div','concurrency-footer',this.walk,this.locate,this.pages),this.path.root);
      this.root=el('div','concurrency-finder',el('div','concurrency-query',this.back,this.input,this.origin.toggle,this.toggle),
        this.origin.body,this.body);
      this.show(false);
      this.input.oninput=()=>this.show(true);
      this.root.onkeydown=event=>{
        if (event.target===this.switcher.pick || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.target.type==='range' && event.key!=='Escape') return;
        if (event.key==='Escape' && !this.origin.body.hidden) {
          event.preventDefault();event.stopPropagation();this.origin.show(false);this.origin.toggle.focus();
        } else if (event.key==='Escape' && !this.body.hidden) {
          event.preventDefault();event.stopPropagation();this.show(false);this.input.focus();
        } else if (!this.body.hidden && !this.origin.body.contains(event.target) && ['ArrowUp','ArrowDown'].includes(event.key)) {
          event.preventDefault();event.stopPropagation();
          this.step(event.key==='ArrowDown'?1:-1);
        } else if (event.key==='Enter' && event.target===this.input) {
          if (this.body.hidden) this.show(true);
          else this.list.querySelector('button')?.click();
        }
      };
    }

    snapshot() {
      return {query:this.input.value,kind:this.kind,local:this.local,offset:this.offset,open:!this.body.hidden,
        origin:this.origin.selected?.key,originsOpen:!this.origin.body.hidden,originFilter:this.origin.snapshot(),via:this.path.picks};
    }

    follow(side) {
      const {panel,comparison}=this;
      if (panel.finder!==this) return;
      const {entry}=side.origin,{row}=side.item,via=side.path.picks;
      const peer=side===comparison.other;
      const label=panel.t('返回原访问','Back to original site');
      this.open_entry(entry,{peer,alternate:side===comparison.entries.other},label,side.access.fn.name+' · '+row.path+' · '+position(row),()=>{
        // The peer may be a different column on the same card. Reuse
        // the normal swap without requesting an editor jump.
        if (peer) panel.locate_access(panel.data.objects.get(panel.selected),row,false);
        return via;
      });
    }

    trace_thread(entry) {
      const {panel}=this;
      if (panel.finder!==this) return;
      const sites=panel.data.access.related(entry);
      const pinned=(panel.cards.get(panel.pinned) || panel.links.get(panel.pinned))?.row;
      // A shared handler must not substitute its first registration. Keep
      // the exact occurrence when possible, then prefer the current object.
      const target=sites.find(({site})=>site.call===pinned) || sites.find(({obj})=>obj.key===panel.selected) || sites[0];
      if (!target) return;
      this.open_entry(entry,{thread:entry},panel.t('返回线程列表','Back to threads'),
        entry.name+' · '+entry.path+' · '+position(entry),()=>{
          this.comparison.entries.close();
          panel.locate_access(target.obj,target.site.call,false);
          this.comparison.current.locate_entry(entry);
          return this.comparison.current.path.picks;
        });
    }

    open_entry(entry,from,label,detail,locate) {
      const {panel}=this;
      this.returnSite={restore:panel.bookmark(true),...from};
      this.back.hidden=false;
      this.back.textContent=label;
      this.back.title=label+' · '+detail;
      this.back.setAttribute('aria-label',this.back.title);
      this.show(false);
      const via=locate();
      this.origin.restore(origin_key(entry),false,{query:'',kind:'all',allObjects:panel.data.objects.size>1},entry);
      this.input.value='';this.kind='all';
      this.show(true,undefined,via);
      this.remember();
      const hit=this.list.querySelector('[aria-pressed=true]');
      hit?.focus({preventScroll:true});
      this.root.scrollIntoView({block:'start'});
      hit?.scrollIntoView({block:'nearest'});
    }

    return_to_site() {
      if (this.panel.finder!==this || !this.returnSite) return;
      const {restore,peer,thread,alternate}=this.returnSite;
      this.returnSite=undefined;this.back.hidden=true;
      if (!restore()) return;
      this.panel.bookmark();
      if (thread) {
        const trace=this.panel.entryTraces.get(thread);
        trace?.focus({preventScroll:true});trace?.scrollIntoView({block:'nearest'});
        return;
      }
      const side=alternate?this.comparison.entries.other:peer?this.comparison.other:this.comparison.current;
      side.follow.focus({preventScroll:true});
      side.root.scrollIntoView({block:'nearest'});
      side.follow.scrollIntoView({block:'nearest'});
    }

    restore(state) {
      this.input.value=state.query;
      this.local=state.local;
      this.kind=state.kind;
      this.origin.restore(state.origin,state.originsOpen,state.originFilter);
      this.show(state.open,state.offset,state.via);
    }

    show(open,offset,via) {
      if (open && this.panel.finder!==this) return;
      this.body.hidden=!open;
      this.toggle.setAttribute('aria-expanded',String(open));
      if (!open) return;
      this.pendingPath=via;
      try {this.filter(offset);}
      finally {this.pendingPath=undefined;}
    }

    // Keep row groups and lazy per-direction indexes together. Only the
    // reachable-set view may share them between registrations of one handler.
    results(scope,query,same) {
      const {selected,calls,allObjects}=this.origin;
      const source=allObjects?undefined:selected;
      const recent=this.recentResults??=[];
      const index=recent.findIndex(row=>row.scope===scope && row.source===source && row.query===query);
      if (index>=0) {
        const [hit]=recent.splice(index,1);
        recent.unshift(hit);
        return hit;
      }
      const {words,location,exact:at}=access_terms(query.split(/\s+/));
      // Completing L2-10 can add rows that were absent for L2-1.
      const base=same && !this.at && !at && this.matched && query.startsWith(this.query)?this.matched:this.rows(scope);
      const matched=base.filter(({row,text,fn})=>(allObjects || !calls || calls.has(row)) && location(row) &&
        words.every(word=>text.includes(word) || fn && matches_evidence(this.panel,row,word)));
      const groups=new Map([['all',matched]]);
      for (const item of matched) {
        if (!groups.has(item.kind)) groups.set(item.kind,[]);
        groups.get(item.kind).push(item);
      }
      const result={scope,source,query,at,matched,groups,positions:new Map()};
      if (query.length<=256 && matched.length<=maxSitesPerTarget) {
        recent.unshift(result);
        let size=0;
        for (const [i,row] of recent.entries()) {
          size+=row.matched.length;
          if (i>=8 || size>maxSitesPerTarget*2) {recent.length=i;break;}
        }
      }
      return result;
    }

    filter(offset) {
      const {panel}=this,{t}=panel;
      const {selected:origin,allObjects}=this.origin;
      const scope=allObjects?panel.data.access.related(origin.entry):(this.local || origin?panel.selected:undefined);
      const query=this.input.value.toLowerCase().trim().replaceAll('\\','/');
      const same=this.scopeKey===scope && (allObjects || this.source===origin);
      this.source=origin;
      if (this.rows && this.query===query && same) return this.select(this.kind,offset);
      this.rows??=search_rows(panel.data);
      const {matched,at,groups,positions}=this.results(scope,query,same);
      this.query=query;this.scopeKey=scope;this.at=at;
      this.matched=matched;this.positions=positions;
      this.groups=new Map(groups);
      if (origin && this.kind && !this.groups.has(this.kind)) this.groups.set(this.kind,[]);
      this.scope.setAttribute('aria-pressed',String(!!this.local));
      this.tags.replaceChildren(origin?this.origin.clear:this.scope);
      if (origin?.entry && panel.data.objects.size>1) {
        this.entryScope.setAttribute('aria-pressed',String(allObjects));
        this.entryScope.title=allObjects?t('仅显示当前对象','Show only the current object'):
          t('查看该入口可达的全部对象','Show every object reachable from this entry');
        this.tags.append(this.entryScope);
      }
      for (const [kind,items] of this.groups) {
        const label=kind==='all'?t('全部','All'):t(...accessLabels[kind]);
        const tag=button(label+' '+items.length,()=>this.select(kind),'concurrency-direction');
        tag.dataset.kind=kind;
        this.tags.append(tag);
      }
      this.select(this.kind,offset);
    }

    select(kind,offset) {
      this.kind=this.groups.has(kind)?kind:'all';
      for (const tag of this.tags.querySelectorAll('[data-kind]'))
        tag.setAttribute('aria-pressed',String(tag.dataset.kind===this.kind));
      const items=this.groups.get(this.kind);
      if (items!==this.items) {
        this.items=items;
        if (!this.positions.has(this.kind)) {
          const indices=new Map(),runs=this.origin.allObjects?new Map():undefined;
          // Each object occupies one consecutive run, including after filtering.
          items.forEach(({key,row},i)=>{
            if (runs) {
              if (!runs.has(key)) runs.set(key,{key,index:runs.size,start:i,size:0});
              runs.get(key).size++;
            }
            indices.set(row,i);
          });
          this.positions.set(this.kind,{indices,runs});
        }
        const {indices,runs}=this.positions.get(this.kind);
        this.indices=indices;
        this.switcher.update(runs);
        this.summary.hidden=!this.origin.allObjects;
        if (!this.summary.hidden) {
          const count=runs.size;
          this.summary.textContent=this.panel.t(count+' 个对象 · 按对象列出静态访问点，不表示执行顺序。',
            (count===1?'1 object':count+' objects')+' · Static access sites grouped by object. Execution order is unknown.');
        }
        this.offset=undefined;
      }
      const index=this.current() ?? (offset<items.length?offset:0);
      this.page(index-index%result_page);
    }

    current_row() {
      const {panel}=this;
      const selected=panel.cards?.get(panel.pinned) || panel.links?.get(panel.pinned);
      return selected?.row || this.opening;
    }

    current() {
      return this.indices.get(this.current_row());
    }

    page(offset) {
      const {items,panel}=this,{t}=panel;
      if (offset===this.offset) return this.highlight(false);
      this.offset=offset;
      this.seek.show(offset);
      this.list.replaceChildren();this.pages.replaceChildren();
      const end=Math.min(offset+result_page,items.length);
      if (!items.length) this.list.append(el('small','concurrency-note',t('没有匹配的位置。','No matching sites.')));
      for (let i=offset;i<end;i++) {
        const item=items[i],{kind,label,detail,row}=item;
        const badge=el('span','concurrency-action',t(...accessLabels[kind]));
        badge.dataset.kind=kind;
        const hit=button(badge,()=>{
          if (this.list.contains(hit) && !this.body.hidden) this.open(item);
        },'concurrency-match');
        hit.dataset.kind=kind;
        hit.append(el('strong','',label),el('span','',detail),el('small','',row.path+' · '+position(row)));
        const note=item.fn && access_note(panel,row);
        if (note) hit.append(note);
        hit.title=[label,detail,row.path,position(row),note?.title].filter(Boolean).join(' · ');
        this.list.append(hit);
      }
      if (items.length>result_page) {
        const prev=button(t('上一页','Previous page'),()=>this.page(offset-result_page));
        const next=button(t('下一页','Next page'),()=>this.page(end));
        prev.disabled=!offset;next.disabled=end===items.length;
        this.pages.append(prev,el('small','',(offset+1)+'–'+end+' / '+items.length),next);
      }
      this.highlight(false);
    }

    highlight(follow=true) {
      if (this.body.hidden) return;
      const {panel}=this;
      if (!this.rows || this.source!==this.origin.selected || this.local && !this.source && this.scopeKey!==panel.selected) return this.filter();
      this.switcher.sync();
      const index=this.current();
      if (follow && index!==undefined && (index<this.offset || index>=this.offset+result_page))
        return this.page(index-index%result_page);
      for (const [i,hit] of this.list.querySelectorAll('button').entries())
        hit.setAttribute('aria-pressed',String(this.offset+i===index));
      // Browsing another page does not change the diagram. Start walking
      // from that page's first/last result until a row on it is selected.
      const end=Math.min(this.offset+result_page,this.items.length);
      const here=index>=this.offset && index<end;
      this.walk.hidden=!end;
      this.count.textContent=(here?index+1:'—')+' / '+this.items.length;
      this.before=here?index-1:end-1;
      this.after=here?index+1:this.offset;
      this.previous.disabled=!this.items[this.before];
      this.next.disabled=!this.items[this.after];
      this.locate.hidden=here || index===undefined;
      if (!this.locate.hidden) {
        const {label,row}=this.items[index];
        const at=Number.isInteger(row.column)?position(row):'L'+row.line;
        this.locate.title=[this.locate.textContent,label,row.path,at].join(' · ');
      }
      // Browsing another page or filtering out the pin must not consume
      // the chosen branch or a pending edit. Retain one detached route.
      const masked=index===undefined && this.path.item && !this.path.preview &&
        this.path.origin===this.origin.selected && this.path.item.row===this.current_row();
      if ((!this.locate.hidden || masked) && this.origin.selected) {
        if (!this.preview) {
          this.preview=new access_path(this,item=>this.open(item));
          this.path.root.replaceWith(this.preview.root);
        }
        this.preview.show(this.origin.selected,this.items[this.offset],true);
        return;
      }
      if (this.preview) {
        this.preview.root.replaceWith(this.path.root);
        this.preview=undefined;
      }
      this.path.show(this.origin.selected,this.items[here?index:this.offset],!here,this.pendingPath);
    }

    step(delta) {
      if (this.body.hidden || this.panel.finder!==this || !this.items.length) return;
      const target=delta>0?this.after:this.before;
      if (!this.items[target]) return;
      const focus=document.activeElement;
      this.open(this.items[target]);
      if (focus.classList.contains('concurrency-match') || focus.disabled)
        this.list.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
    }

    open({key,row,kind},via) {
      const {panel}=this;
      if (panel.finder!==this) return;
      if (!via && this.preview?.item.row===row && this.preview.picks.length) via=this.preview.picks;
      panel.bookmark();
      if (kind==='decl' || kind==='irq') {
        if (key!==panel.selected) panel.choose(key,false);
        panel.focus_card(panel.cards.get(location_key(row,kind==='decl'?'concurrency-object':'concurrency-irq')),false);
      } else {
        // The new diagram is drawn before the pin is installed. Previewing
        // its first match here would erase a branch chosen for this helper.
        this.opening=row;this.pendingPath=via;
        try {panel.locate_access(panel.data.objects.get(key),row,false);}
        finally {this.opening=this.pendingPath=undefined;}
        const thread=this.returnSite?.thread;
        if (thread && this.origin.selected?.entry===thread) {
          const {current}=this.comparison;
          if (current.origin?.entry!==thread) this.comparison.entries.close();
          current.locate_entry(thread);
          if (via) current.path.show(current.origin,current.item,false,via);
        }
      }
      this.remember();
      panel.reveal(row,true);
    }

    // A deliberate visit to the same call via another origin or path is a
    // reading position. Typing or paging alone must not add visits.
    remember() {
      this.switcher.record();
      this.reading=[this.query,this.kind,!!this.local,this.origin.selected?.key,this.origin.snapshot(),this.path.picks];
      this.panel.bookmark();
    }
  }

  // A vector and a handler can each have several registrations, including
  // two columns on the same source line. Keep the exact rows throughout.
  class interrupt_list {
    constructor(panel,bindings) {
      const {t}=panel;
      this.panel=panel;this.bindings=bindings;
      this.byId=new Map(bindings.map(row=>[row.id,row]));
      this.repeated=bindings.filter(row=>row.peers.length);
      this.text=new WeakMap();
      this.search=el('input','concurrency-search concurrency-irq-search');
      this.search.type='search';
      this.search.placeholder=t('筛选中断号、处理函数、文件或行列','Filter by IRQ, handler, file or location');
      this.search.title=t('可组合搜索，如 IRQ 7 timer L42:3','Combine terms, e.g. IRQ 7 timer L42:3');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.search.hidden=bindings.length<=result_page;
      this.search.oninput=()=>this.filter();
      this.only=button(t('仅同号注册','Repeated IRQs only')+' · '+this.repeated.length,()=>{
        this.repeatOnly=!this.repeatOnly;this.filter();
      },'concurrency-irq-repeated');
      this.only.hidden=!this.repeated.length;
      this.count=el('output','concurrency-count');
      this.count.setAttribute('aria-label',t('匹配的中断绑定','Matching IRQ bindings'));
      this.prev=button(t('上一页','Previous page'),()=>this.page(this.start-result_page));
      this.next=button(t('下一页','Next page'),()=>this.page(this.start+result_page));
      this.locator=new registration_locator(t,t('定位已选中断','Locate selected IRQ'),()=>{
        const saved=this.snapshot(),matches=this.matches;
        this.reveal();
        return ()=>{
          this.restore(saved,matches);
          this.search.focus();
        };
      },'concurrency-irq-locate');
      this.list=el('div','concurrency-irq-list');
      this.seek=new page_seek(t,t('跳到中断绑定页','Jump to IRQ binding page'),()=>this.matches,index=>this.page(index));
      const tools=el('div','concurrency-entry-tools concurrency-irq-tools',el('h3','',t('中断绑定','Interrupt bindings')),
        this.search,this.only,el('div','concurrency-origin-pages',this.prev,this.count,this.next),this.locator.node,this.seek.root);
      panel.interrupts.append(tools,this.list);
      this.search.onkeydown=event=>{
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const first=this.list.querySelector('.concurrency-irq-pick');
        if (event.key==='Escape' && (this.search.value || this.repeatOnly)) this.restore();
        else if (event.key==='ArrowDown') first?.focus();
        else if (event.key==='Enter') first?.click();
        else return;
        event.preventDefault();event.stopPropagation();
      };
    }

    endpoint(row) {
      return row.targets.length===1 && this.panel.data.functions.get(row.targets[0]);
    }

    // Index each exact lookup on demand. Include vectors resolved from
    // devicetree macros or hexadecimal literals in decimal IRQ searches.
    exact(key,value) {
      if (!this[key]) {
        const index=new Map();
        for (const row of this.bindings) {
          const id=String(key==='lines'?row.line:row.vector ?? row.number);
          if (!index.has(id)) index.set(id,[]);
          index.get(id).push(row);
        }
        this[key]=index;
      }
      return this[key].get(value) || [];
    }

    filter(start=0,restored) {
      if (this.panel.irqList!==this) return;
      const query=this.search.value.trim().toLowerCase().replace(/^(\d+)(?=\s|$)/,'irq $1');
      const {terms,at,irq,location}=registration_terms(query);
      const words=terms.filter(word=>word!==at);
      const base=irq?this.exact('numbers',irq[1]):at?this.exact('lines',at.slice(1).split(':')[0]):
        this.repeatOnly?this.repeated:this.bindings;
      this.matches=restored || (!query?base:base.filter(row=>{
        if (this.repeatOnly && !row.peers.length || !location(row)) return false;
        if (!words.length) return true;
        if (!this.text.has(row)) this.text.set(row,[irq_name(row),row.number,row.irqAlias,row.handler,row.expression,
          row.api,row.path,this.endpoint(row)?.path].join(' ').toLowerCase());
        const text=this.text.get(row);
        return words.every(word=>text.includes(word));
      }));
      this.only.setAttribute('aria-pressed',String(!!this.repeatOnly));
      this.page(start);
    }

    snapshot() {
      return {query:this.search.value,repeated:!!this.repeatOnly,start:this.start};
    }

    restore({query='',repeated=false,start=0}={},matches) {
      this.search.value=this.search.hidden?'':query;
      this.repeatOnly=!this.only.hidden && repeated;
      this.filter(start,matches);
    }

    reveal() {
      if (this.panel.irqList!==this) return;
      const selected=this.panel.data.interrupts.get(this.panel.selected);
      if (!selected) return;
      const index=this.matches.indexOf(selected);
      if (index<0) this.restore({start:this.bindings.indexOf(selected)});
      else this.page(index);
      const pick=this.list.querySelector('[aria-pressed=true]');
      pick.focus({preventScroll:true});pick.scrollIntoView({block:'nearest'});
    }

    sync() {
      const selected=this.panel.data.interrupts.get(this.panel.selected);
      const at=selected && !this.visible.includes(selected)?this.matches.indexOf(selected):-1;
      if (at>=0) this.page(at);
      else this.mark(selected);
    }

    mark(selected) {
      this.locator.update(!selected || this.visible.includes(selected));
      for (const [i,node] of this.list.querySelectorAll('.concurrency-irq-pick').entries())
        node.setAttribute('aria-pressed',String(this.visible[i]===selected));
    }

    page(index) {
      const {panel,matches}=this,{t}=panel;
      if (panel.irqList!==this) return;
      this.start=index>=0 && index<matches.length?index-index%result_page:0;
      const end=Math.min(matches.length,this.start+result_page);
      this.seek.show(this.start);
      this.prev.hidden=this.next.hidden=matches.length<=result_page;
      this.prev.disabled=!this.start;this.next.disabled=end===matches.length;
      this.count.textContent=this.next.hidden?matches.length+' / '+this.bindings.length:
        (this.start+1)+'–'+end+' / '+matches.length;
      const visible=matches.slice(this.start,end);
      if (this.visible?.length!==visible.length || visible.some((row,i)=>row!==this.visible[i])) {
        for (const source of this.list.querySelectorAll('.concurrency-location')) panel.source_nodes.delete(source);
        this.visible=visible;
        this.list.replaceChildren(...visible.map(row=>this.row(row)));
        if (!visible.length) this.list.append(el('small','concurrency-note',t('没有匹配的中断绑定。','No matching IRQ bindings.')));
      }
      this.mark(panel.data.interrupts.get(panel.selected));
    }

    row(irq) {
      const {panel}=this,{t}=panel,fn=this.endpoint(irq);
      const pick=button(irq_name(irq),()=>{
        if (panel.irqList!==this || !this.list.contains(pick)) return;
        panel.bookmark();
        // Keep the other lanes visible instead of centering the leftmost card.
        if (panel.data.interrupts.get(panel.selected)!==irq) panel.choose(location_key(irq,'irq'),false);
        else panel.reset_camera();
        const card=panel.cards.get(location_key(irq,'concurrency-irq'));
        panel.inspect(card.key,false);panel.bookmark();
        card.node.focus({preventScroll:true});panel.viewport.scrollIntoView({block:'nearest'});
      },'concurrency-irq-pick');
      const where=irq.path+' · '+position(irq);
      pick.title=t('在图中定位','Locate in graph')+' · '+irq_name(irq)+' · '+where;
      pick.setAttribute('aria-label',pick.title);
      const source=button(where,()=>{
        if (panel.irqList===this && this.list.contains(source)) panel.finder.origin.reveal(irq,source);
      },'concurrency-irq-source');
      source.title=t('打开注册位置','Open registration')+' · '+where;
      const detail=el('small','',irq.api+' · '+t('优先级 ','Priority ')+irq.priority);
      if (irq.conditional) detail.append(' · '+t('条件编译','Conditional'));
      if (irq.peers.length) detail.append(el('span','irq-overlap',panel.model.interrupts.shared?
        t('同号注册 · 已启用共享中断','Repeated IRQ · sharing enabled'):t('同号注册 · 核对冲突','Repeated IRQ · check for a conflict')));
      return el('div','irq-binding',pick,el('span','','→'),
        fn?panel.source(fn,fn.name,'concurrency-location'):el('code','',irq.expression),detail,source);
    }
  }

  // A grouped card and its wire share one pin. Browsing a remote column
  // changes only this strip until the reader opens or compares the site.
  class occurrence_strip {
    constructor(panel,item) {
      const {t}=panel,{calls,index}=item.access;
      Object.assign(this,{panel,item,calls,index});
      const label=calls.length>site_page?t('当前访问','Current access'):t('访问位置','Access sites');
      this.root=el('section','concurrency-occurrences');
      this.root.setAttribute('aria-label',label);
      this.choices=el('div','concurrency-occurrence-list');
      this.pages=new Map();
      this.root.append(el('div','concurrency-steps',el('strong','',label+' · '+(index+1)+'/'+calls.length),
        this.jump(t('上一处','Previous'),index-1,'prev'),this.jump(t('下一处','Next'),index+1,'next')));
      if (calls.length>site_page) this.add_preview();
      this.root.append(this.choices);
      this.page(index);
    }

    open(at) {
      const {panel,calls,item}=this;
      if (!panel.info.contains(this.root) || !calls[at] || !panel.inspect(item.key,true,at)) return;
      panel.reveal(calls[at]);
      panel.info.querySelector('.concurrency-occurrences [aria-current]')?.focus({preventScroll:true});
    }

    jump(text,at,kind) {
      const row=this.calls[at];
      const control=button(text,()=>{
        if (this.root.contains(control)) this.open(at);
      },'concurrency-'+kind);
      control.disabled=!row;
      if (row) control.title=this.describe(row).detail;
      if (kind==='occurrence') control.dataset.index=at;
      if (at===this.index) control.setAttribute('aria-current','location');
      return control;
    }

    describe(row) {
      const {panel}=this,{expression,branch,title}=panel.evidence(row);
      return {unit:panel.t('预览','Preview'),label:[position(row),expression,branch].filter(Boolean).join(' · '),
        detail:[row.path+' · '+position(row),expression,title].filter(Boolean).join('\n')};
    }

    add_preview() {
      const {panel,calls}=this,{t}=panel;
      const seek=this.seek=new page_seek(t,t('预览本组访问位置','Preview accesses in this group'),()=>calls,
        at=>this.page(at),row=>this.describe(row),1);
      const reset=()=>{
        if (!panel.info.contains(this.root)) return;
        this.page(this.index);
        seek.input.focus({preventScroll:true});
      };
      const compare=button(t('与当前对照','Compare with current'),()=>{
        if (this.at===this.index || !panel.info.contains(this.root)) return;
        const pair=panel.finder.comparison;
        if (pair.peer?.row===calls[this.at]) pair.root.scrollIntoView({block:'nearest'});
        else pair.open(calls[this.at]);
      },'concurrency-preview-compare');
      this.openSite=button('',()=>this.open(this.at));
      this.actions=el('div','concurrency-steps concurrency-preview-actions',this.openSite,
        compare,button(t('回到当前','Back to current'),reset));
      this.root.append(seek.root,this.actions);
      this.root.onkeydown=event=>{
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        if (event.key==='Escape' && this.at!==this.index) reset();
        else if (event.key==='Enter' && event.target===seek.input) this.open(this.at);
        else return;
        event.preventDefault();event.stopPropagation();
      };
    }

    // Keep the pinned page plus the last two visited pages. A drag across
    // thousands of sites still paints just one group of buttons on release.
    buttons(start) {
      const {panel,calls}=this,{t}=panel;
      const cached=this.pages.get(start);
      if (cached) {
        this.pages.delete(start);this.pages.set(start,cached);
        return cached;
      }
      const buttons=[],end=Math.min(calls.length,start+site_page);
      if (start) buttons.push(this.jump('‹ '+t('上页','Previous page'),start-site_page,'page'));
      for (let i=start;i<end;i++) buttons.push(this.jump(position(calls[i]),i,'occurrence'));
      if (end<calls.length) buttons.push(this.jump(t('下页','Next page')+' ›',end,'page'));
      if (this.pages.size===3) {
        const oldest=[...this.pages.keys()].find(i=>i!==this.index-this.index%site_page);
        this.pages.delete(oldest);
      }
      this.pages.set(start,buttons);
      return buttons;
    }

    page(at) {
      const start=at-at%site_page;
      if (this.start!==start) {
        this.start=start;
        this.choices.replaceChildren(...this.buttons(start));
        const peer=this.panel.finder.comparison.peer;
        this.choices.querySelector('.concurrency-compared')?.classList.remove('concurrency-compared');
        if (peer?.access===this.item.access)
          this.choices.querySelector('[data-index="'+peer.index+'"]')?.classList.add('concurrency-compared');
      }
      if (!this.seek) return;
      this.at=at;
      this.seek.show(at);
      this.actions.hidden=at===this.index;
      this.openSite.textContent=this.panel.t('打开 ','Open ')+position(this.calls[at]);
      this.choices.querySelector('.concurrency-preview-site')?.classList.remove('concurrency-preview-site');
      if (at!==this.index) this.choices.querySelector('[data-index="'+at+'"]').classList.add('concurrency-preview-site');
    }
  }

  class project_concurrency {
    constructor({t,send,onReport,history,activate,onTrack}) {
      Object.assign(this,{t,send,history,activate,onTrack});
      this.watched=new Set();
      this.root=el('section','project-concurrency');
      this.status=el('p','concurrency-status',t('正在读取应用源码…','Reading application sources…'));
      this.status.setAttribute('role','status');
      this.entries=el('div','concurrency-entries');this.objects=el('section','concurrency-objects');
      this.diagram=el('div','concurrency-diagram');
      this.viewport=el('div','diagram-detail-viewport',this.diagram);
      this.viewport.setAttribute('aria-label',t('并发关系画布','Concurrency graph'));
      this.objects.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing) return;
        const bar=this.finder?.comparison.graphBar;
        if (!bar || !(bar.contains(event.target) || this.viewport.contains(event.target))) return;
        event.preventDefault();event.stopPropagation();
        bar.querySelector('.concurrency-return-pair').click();
      });
      this.info=el('section','concurrency-inspector');this.info.setAttribute('aria-label',t('选中项详情','Selection details'));
      this.camera=D.camera(this.viewport,this.diagram,t,()=>({w:this.diagram.offsetWidth,h:this.diagram.offsetHeight}),undefined,()=>{
        const link=this.links?.get(this.pinned);
        return link?[link.from.node,link.to.node]:[this.cards?.get(this.pinned)?.node || this.diagram.querySelector('.concurrency-object,.concurrency-irq')];
      });
      this.close_tip=D.hover(this.viewport);
      new ResizeObserver(()=>this.draw_wires()).observe(this.diagram);
      this.diagnostics=el('section','concurrency-diagnostics');
      this.report=onReport && button(t('打开完整并发报告','Open full concurrency report'),onReport,'concurrency-report');
      this.interrupts=el('section','concurrency-irqs');
      this.root.append(this.status,this.objects,this.interrupts,this.entries,this.diagnostics);
      if (this.report) this.root.append(this.report);
      this.source_nodes=new Map();
    }

    source(row,label,style) {
      const model=this.model;
      const node=button(label,()=>{if (model===this.model) this.reveal(row);},style);
      node.title=row.path+' · L'+row.line;
      this.source_nodes.set(node,row);
      return node;
    }

    reveal(row,preserveFocus=false) {
      const options={revision:this.model.revision};
      if (preserveFocus) options.preserveFocus=true;
      if (row.trackKey) this.send('objectLocation',{...options,key:row.trackKey,use:row.useIndex});
      else this.send('reveal',{...options,id:row.id});
    }

    tracked_item(item) {
      const kernel=item.kernelId!==undefined && [...this.data.objects.values()].find(o=>o.decl?.id===item.kernelId);
      const key=kernel?kernel.key:'data:'+item.key;
      const object=this.data.objects.get(key) || {key,name:item.name,kind:item.kind==='global'?this.t('全局变量','Global variable'):item.kind,
        decl:{...item,trackKey:item.key},general:true,sites:[]};
      if (object.tracked) return key;
      if (object.general) this.data.record_line(object.decl,key);
      item.uses.forEach((use,useIndex)=>{
        if (use.role==='declaration' || use.role==='definition') return;
        const fn=this.data.functions.get(use.owner);if (!fn) return;
        if (kernel && use.role==='api' && fn.calls.some(call=>call.object_id===item.kernelId && call.name===use.operation && call.line===use.line)) return;
        for (const direction of ZephyrPanoramaModel.access_lanes(use)) {
          const name=use.role==='readwrite'?(direction==='in'?this.t('读取','Read'):this.t('写入','Write')):ZephyrPanoramaModel.access_label(use,this.t);
          const call={...use,name,useIndex,trackKey:item.key};
          this.data.access.add(object,{fn,direction,call});
          this.data.record_line(call,key);
        }
      });
      object.tracked=true;this.data.objects.set(key,object);
      if (this.finder) this.finder.rows=this.finder.matched=undefined;
      this.entryView=undefined;
      return key;
    }

    focus_object(item) {
      if (!this.data || !item) return;
      const key=this.tracked_item(item);if (!key) return;
      this.watched.add(item.key);
      if (!this.picker || ![...this.picker.options].some(option=>option.value===key)) {
        this.objects.replaceChildren();this.draw_objects(false);
      }
      // Object trace already bookmarked the source. The previous selection
      // in this hidden pane was never visited during the cross-view jump.
      this.choose(key,false);
      this.bookmark();
    }

    // A single column can appear in the overview, the comparison picker and
    // both paths. Keep source evidence by row identity for this revision only.
    evidence(row) {
      if (!this.callEvidence.has(row)) {
        const {t}=this,guard=row.guards?.at(-1);
        this.callEvidence.set(row,{expression:call_label(row.name,row),title:guard || row.macros?.length?D.guard_text(row,t):'',
          branch:guard && D.branch_label(guard.branch,t)+' · '+guard.label});
      }
      return this.callEvidence.get(row);
    }

    update(model) {
      this.source_nodes.clear();this.model=model;
      this.callEvidence=new WeakMap();
      this.finder=this.irqList=undefined;
      this.picker=this.entryRows=this.entryList=this.expandedEntry=this.activeCall=this.siteIndex=undefined;
      this.entrySearch=this.entryFilter=this.entryCount=undefined;
      this.currentEntries=new Set();
      this.entryTraces=new Map();
      this.entryView=undefined;
      this.accessButtons=new Map();
      this.entries.replaceChildren();this.objects.replaceChildren();this.diagnostics.replaceChildren();this.interrupts.replaceChildren();
      if (model.status!=='ready') {
        this.data=this.cards=this.links=this.wires=undefined;this.diagram.replaceChildren();this.info.replaceChildren();
        const {t}=this;
        const info={restricted:t('信任工作区后可分析应用源码。','Trust the workspace to analyze application sources.'),
          stale:t('源码已变化，请刷新索引。','The source changed. Refresh the index.'),
          error:t('无法读取应用源码。','Could not read application sources.')};
        this.status.replaceChildren(info[model.status] || t('正在读取应用源码…','Reading application sources…'));
        if (['error','stale'].includes(model.status)) this.status.append(' ',button(t('刷新','Refresh'),()=>this.send('refresh',{})));
        return;
      }
      const previous=this.selected;
      this.data=collect(model);
      for (const item of model.trackedObjects || []) if (this.watched.has(item.key)) this.tracked_item(item);
      const accessed=[...this.data.objects.values()].find(obj=>obj.sites.length);
      this.selected=this.has_item(previous)?previous:(accessed?.key || this.data.interrupts.keys().next().value || this.data.objects.keys().next().value);
      this.draw_status();this.draw_interrupts();this.draw_objects();this.draw_entries();this.draw_diagnostics();this.highlight();
    }

    draw_interrupts() {
      const {t}=this,{bindings=[],devices=[]}=this.model.interrupts || {};
      if (!bindings.length && !devices.length) return;
      if (bindings.length) {
        this.irqList=new interrupt_list(this,bindings);
        this.irqList.filter();
      } else this.interrupts.append(el('h3','',t('中断绑定','Interrupt bindings')));
      if (devices.length) {
        const tree=el('details','irq-dt',el('summary','',t('设备树中已启用的中断','Enabled devicetree interrupts')+' · '+devices.length));
        if (devices.some(dev=>dev.peers?.length)) tree.open=true;
        for (const dev of devices) tree.append(el('div',dev.peers?.length?'irq-overlap':'',(dev.label || dev.node)+' ['+dev.index+'] → '+(dev.domain || dev.controller || '?')+' · '+dev.line+
          (dev.peers?.length?' · '+t('同线设备 ','Shared line with ')+dev.peers.join(', '):'')));
        this.interrupts.append(tree);
      }
    }

    draw_status() {
      const {model,t}=this;
      const origin=model.mode==='database'?t('编译数据库中的应用源码','Application sources in the compilation database'):
        t('应用目录中的源码','Source files in the application directory');
      const scope=model.mode==='database' && model.include_dependencies?t('应用与编译依赖','Application and build dependencies'):origin;
      let text=scope+' · '+t('已扫描 '+model.scanned+' 个文件',model.scanned+(model.scanned===1?' file scanned':' files scanned'));
      if (model.skipped || model.omitted || model.truncated || model.stale) text+=' · '+t('索引结果不完整','Partial index');
      this.status.textContent=text;
    }

    draw_entries() {
      const {t,model}=this;
      const header=el('div','concurrency-entry-tools',el('h3','',t('线程与入口','Threads and entries')));
      this.entries.append(header);
      if (model.entries.length) {
        this.entryRows=model.entries.map(entry=>{
          const fn=available(entry) && entry.targets.length===1 && this.data.functions.get(entry.targets[0]);
          const text=[entry.name,entry.target,entry.path,entry.api,fn?.path].join(' ').toLowerCase();
          return {entry,text,handler:available(fn)?fn:entry};
        });
        this.entrySearch=el('input','concurrency-search concurrency-thread-search');
        this.entrySearch.type='search';
        this.entrySearch.placeholder=t('搜索线程、函数、文件或行列','Find thread, function, file or location');
        this.entrySearch.title=t('可组合搜索，如 worker main.c L42:3','Combine terms, e.g. worker main.c L42:3');
        this.entrySearch.setAttribute('aria-label',this.entrySearch.placeholder);
        this.entrySearch.oninput=()=>{this.entryLimit=entry_page;this.list_entries();};
        this.entrySearch.onkeydown=event=>{
          if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
          const first=this.entryTraces.values().next().value;
          if (event.key==='Escape' && (this.entrySearch.value || this.relatedOnly)) {
            this.entrySearch.value='';this.relatedOnly=false;this.entrySearch.oninput();
          } else if (event.key==='ArrowDown') (first || this.entryList.querySelector('.concurrency-entry'))?.focus();
          else if (event.key==='Enter' && first) first.click();
          else return;
          event.preventDefault();event.stopPropagation();
        };
        this.entryCount=el('small','concurrency-count');
        this.entryCount.setAttribute('role','status');
        this.entryFilter=button(t('仅关联入口','Related only'),()=>{
          this.relatedOnly=!this.relatedOnly;
          this.entryLimit=entry_page;this.list_entries();
        },'concurrency-filter');
        this.relatedOnly=false;this.entryLimit=entry_page;
        this.entryList=el('div','concurrency-entry-list');
        header.append(this.entryCount,this.entrySearch,this.entryFilter);
        this.entries.append(this.entryList);
        this.list_entries();
      }
      if (model.entries.every(item=>item.api==='main') && !this.data.objects.size) {
        this.entries.append(el('p','concurrency-note',t('已扫描的源码中未识别到额外线程注册或并发对象。',
          'No additional thread registration or concurrency object was identified in the indexed sources.')));
      }
    }

    list_entries() {
      const {t,entryList:list,entryFilter:filter}=this;
      const query=this.entrySearch.value.trim().toLowerCase();
      filter.hidden=!this.data.objects.has(this.selected);
      filter.setAttribute('aria-pressed',String(this.relatedOnly));
      // Cross-object walks normally change only the related marks. Retain
      // the same controls, focus and expanded details on that fast path.
      const previous=this.entryView;
      if (!this.relatedOnly && previous && !previous.related && previous.query===query &&
          previous.limit===this.entryLimit && previous.open===this.expandedEntry) {
        for (const button of list.querySelectorAll('.concurrency-entry'))
          button.classList.toggle('is-related',this.currentEntries.has(this.source_nodes.get(button)));
        return;
      }
      const {at,location}=registration_terms(query);
      const words=query.split(/\s+/).filter(word=>word && word!==at);
      const candidates=previous?.query===query?previous.candidates:
        query?this.entryRows.filter(({entry,text})=>location(entry) && words.every(word=>text.includes(word))):this.entryRows;
      this.entryView={query,candidates,related:this.relatedOnly,limit:this.entryLimit,open:this.expandedEntry};
      const matched=this.relatedOnly?candidates.filter(({entry})=>this.currentEntries.has(entry)):candidates;
      this.entryCount.textContent=matched.length+' / '+this.entryRows.length;
      const groups=new Map();
      for (const {entry,handler} of matched.slice(0,this.entryLimit)) {
        if (!groups.has(handler)) groups.set(handler,[]);
        groups.get(handler).push(entry);
      }
      for (const button of list.querySelectorAll('.concurrency-entry')) this.source_nodes.delete(button);
      this.entryTraces.clear();this.accessButtons.clear();list.replaceChildren();
      if (!matched.length) list.append(el('small','concurrency-note',t('没有匹配的入口。','No matching entries.')));
      for (const [key,rows] of groups) {
        const group=el('div','concurrency-entry-group'),registrations=el('div','concurrency-bindings');
        const traceable=key!==rows[0] && this.data.access.handlers().has(key.id);
        for (const entry of rows) {
          const item=this.source(entry,el('span','',icon('thread'),entry.name),'concurrency-entry');
          item.title=entry.api+' · '+entry.path+' · '+position(entry);
          if (entry.conditional) item.append(el('small','',t('条件编译','Conditional')));
          if (this.currentEntries.has(entry)) item.classList.add('is-related');
          if (!traceable) {registrations.append(item);continue;}
          const trace=button(t('跟踪','Trace'),()=>{
            if (this.entryTraces.get(entry)===trace) this.finder.trace_thread(entry);
          },'concurrency-trace-thread');
          trace.title=t('跟踪该入口可达的对象','Trace objects reachable from this entry')+' · '+entry.name+' · '+entry.path+' · '+position(entry);
          trace.setAttribute('aria-label',trace.title);
          if (this.finder.origin.selected?.entry===entry) trace.setAttribute('aria-current','true');
          this.entryTraces.set(entry,trace);
          registrations.append(el('div','concurrency-thread',item,trace));
        }
        const first=rows[0];
        if (key===first) group.append(el('small','concurrency-note',first.target+' · '+t('待确认','Unresolved')));
        else {
          const open=key===this.expandedEntry;
          const toggle=button(key.name,()=>{
            this.expandedEntry=open?undefined:key;this.list_entries();
            list.querySelector('[data-handler="'+key.id+'"]')?.focus({preventScroll:true});
          },'concurrency-handler-toggle');
          toggle.dataset.handler=key.id;
          toggle.title=t('查看关联对象与访问位置','Show related objects and access sites')+' · '+location_label(key);
          toggle.setAttribute('aria-expanded',String(open));
          group.append(toggle);
        }
        group.append(registrations);
        if (key===this.expandedEntry) group.append(this.entry_accesses(first,key));
        list.append(group);
      }
      if (matched.length>this.entryLimit) list.append(button(t('更多入口','More entries')+' · '+(matched.length-this.entryLimit),()=>{
        this.entryLimit+=entry_page;this.list_entries();
      },'concurrency-more'));
      this.highlight();
    }

    entry_accesses(entry,fn) {
      const {t,data}=this,groups=new Map();
      for (const {obj,site} of data.access.related(entry)) {
        if (!groups.has(obj)) groups.set(obj,[]);
        groups.get(obj).push(site);
      }
      const details=el('div','concurrency-accesses');
      details.append(button(t('打开函数定义','Open function definition')+' · '+location_label(fn),()=>{
        if (data===this.data) this.reveal(fn);
      }));
      if (!groups.size) details.append(el('small','concurrency-note',t('未找到可确认的访问位置。','No confirmed access sites.')));
      for (const [obj,sites] of groups) {
        const title=el('strong','',obj.name+' · '+sites.length);
        title.title=location_label(obj.decl || sites[0].call);
        const row=el('div','concurrency-access-row',title);
        for (const {call,fn:owner} of sites) {
          const action=button(call.name+' · '+position(call),()=>{
            if (data!==this.data) return;
            this.locate_access(obj,call);this.reveal(call);
          },'concurrency-access');
          action.title=owner.name+' · '+call.path+' · '+position(call);
          this.accessButtons.set(action,call);
          row.append(action);
        }
        details.append(row);
      }
      return details;
    }

    has_item(key) {return !!(this.data?.objects.has(key) || this.data?.interrupts.has(key));}

    reset_camera() {
      Object.assign(this.camera,{x:0,y:0,scale:1,fitted:false});this.camera.apply();
    }

    choose(key,remember=true) {
      if (!this.has_item(key)) return;
      if (remember && this.selected) this.bookmark();
      this.picker.value=this.selected=key;this.pinned=this.occurrence=undefined;
      this.reset_camera();
      this.draw_diagram();this.highlight();if (remember) this.bookmark();
    }

    bookmark(capture=false) {
      if (!this.finder || !this.history && !capture) return;
      const item=this.selected,pin=this.pinned,occurrence=this.occurrence;
      const {x,y,scale,fitted}=this.camera;
      // Keep only primitive search state, never a model, DOM row or result
      // index. Back/forward may load a newer revision of the same object.
      const finder=this.finder.snapshot(),entry=this.expandedEntry?.id;
      const reading=this.finder.reading,site=this.finder.comparison.snapshot();
      const owner=this.expandedEntry && location_key(this.expandedEntry,'entry');
      const query=this.entrySearch?.value,related=this.relatedOnly,limit=this.entryLimit;
      const interrupts=this.irqList?.snapshot();
      const selection=[site.current?.key,site.current?.via,site.peer,site.kind,site.other?.key,site.other?.via,site.query];
      const restore=()=>{
        if (!this.has_item(item)) return false;
        this.activate?.();
        const redraw=!pin || item!==this.selected;
        const fn=this.data.functions.get(entry);
        const expanded=fn && location_key(fn,'entry')===owner?fn:undefined;
        const updateEntries=this.entrySearch && (this.entrySearch.value!==query || this.relatedOnly!==related ||
          this.expandedEntry!==expanded || this.entryLimit!==limit);
        if (updateEntries) {
          this.entrySearch.value=query ?? '';this.relatedOnly=!!related;
          this.entryLimit=limit ?? entry_page;this.expandedEntry=expanded;
        }
        this.finder.show(false);
        if (redraw) this.choose(item,false);
        const valid=!pin || this.inspect(pin,false,occurrence,site);
        if (updateEntries && !redraw) this.list_entries();
        this.finder.restore(finder);
        this.irqList?.restore(interrupts);
        this.finder.reading=reading;
        if (!valid) return false;
        Object.assign(this.camera,{x,y,scale,fitted});
        if (fitted) this.camera.fit();else this.camera.apply();
        return true;
      };
      this.history?.visit(JSON.stringify(['concurrency',item,pin,occurrence,reading,selection]),restore);
      return restore;
    }

    draw_objects(draw=true) {
      const {t}=this,options=[];
      for (const obj of this.data.objects.values()) {
        const row=obj.decl || obj.sites[0].call;
        options.push([obj.key,obj.name+' · '+location_label(row)]);
      }
      for (const [key,irq] of this.data.interrupts) options.push([key,irq_name(irq)+' · '+(irq.handler || irq.expression)+' · '+location_label(irq)]);
      if (!options.length) {
        this.cards=this.links=this.wires=this.pinned=undefined;
        this.diagram.replaceChildren();this.info.replaceChildren();
        return;
      }
      const label=this.data.interrupts.size?t('对象或中断','Object or interrupt'):t('并发对象','Concurrency object');
      this.picker=select(label,options,this.selected,key=>this.choose(key));
      const toolbar=el('div','concurrency-select',el('label','',el('strong','',label),this.picker),this.camera.controls);
      this.finder??=new access_finder(this);
      this.objects.append(toolbar,this.finder.root,this.viewport,this.info);
      if (draw) this.draw_diagram();
    }

    card(row,label,detail,style,actions=[],kind) {
      const key=location_key(row,style);
      const node=button(codeLabel('strong','',label,row.path,kind),()=>this.inspect(key),'diagram-node '+style);
      node.setAttribute('aria-pressed','false');
      if (detail) node.append(el('small','concurrency-operation',detail));
      if (row.conditional) node.append(el('small','',this.t('条件编译','Conditional')));
      const item={key,node,row,label,detail,actions,model:this.model};
      node.dataset.tip=[label,detail,location_label(row)].filter(Boolean).join('\n');
      node.setAttribute('aria-label',node.dataset.tip);
      node.ondblclick=()=>{if (this.model===item.model) this.reveal(item.row);};
      D.actions(node,()=>[[this.t('查看详情','Show details'),()=>this.inspect(key)],...this.actions(item)]);
      this.cards.set(key,item);this.source_nodes.set(node,row);return item;
    }

    actions(item,menu=true) {
      const {row}=item;
      const actions=[[this.t('打开源码','Open source'),()=>this.reveal(row)]];
      if (row.object && Number.isInteger(row.id) && !row.trackKey)
        actions.push([this.t('查手册','Look up API'),()=>this.send('manual',{revision:this.model.revision,id:row.id})]);
      const comparison=this.finder.comparison;
      if (menu && item.access && comparison.current.access && comparison.current.access.card.row!==row && comparison.peer?.row!==row)
        actions.push([this.t('与当前访问对照','Compare with current access'),()=>comparison.open(row)]);
      // Create shortcuts for the context menu only on demand, never a
      // hidden button and closure per registration on every site change.
      if (menu && item.access?.entries.length>result_page) {
        actions.push([this.t('查看此处入口','Show entries at this site')+' · '+item.access.entries.length,()=>{
          this.inspect(item.key);
          comparison.current.filter.input.focus();
        }]);
      } else if (item.access && (menu || item.access.entries.length===1)) {
        for (const entry of item.access.entries) {
          actions.push([this.t('打开入口','Open entry')+' · '+(entry.name || irq_name(entry)),()=>this.reveal(entry)]);
        }
      }
      return [...actions,...item.actions].map(([label,act])=>[label,()=>{
        if (this.model===item.model && item.row===row) act();
      }]);
    }

    connect(from,to,row,kind,detail) {
      const key=JSON.stringify([from.key,to.key,location_key(row,kind)]);
      const label=D.endpoints(from.label,to.label,kind);
      const actions=[[this.t('定位起点','Go to source node'),()=>this.focus_card(from)],
        [this.t('定位终点','Go to destination node'),()=>this.focus_card(to)]];
      const link={key,from,to,row,kind,label,detail,actions,model:this.model};
      this.links.set(key,link);
      return link;
    }

    card_box(card) {
      const b=this.bounds(card.node);
      return {x:b.left,y:b.top,w:b.width,h:b.height};
    }

    focus_card(card,remember=true) {
      this.camera.center(this.card_box(card));this.inspect(card.key,remember);
    }

    locate_access(obj,call,remember=true) {
      if (remember) this.bookmark();
      if (obj.key!==this.selected) this.choose(obj.key,false);
      const site=this.siteIndex.get(call);
      if (!site) return;
      const {card,index}=site;
      this.inspect(card.key,false,index);
      const box=item=>{
        const b=this.bounds(item);
        return {x:b.left,y:b.top,w:b.width,h:b.height};
      };
      const anchor=this.diagram.querySelector('.concurrency-object');
      const port=this.viewport.getBoundingClientRect();
      const visible=node=>{
        const rect=node.getBoundingClientRect();
        return rect.left>=port.left && rect.right<=port.right && rect.top>=port.top && rect.bottom<=port.bottom;
      };
      if (!visible(card.node) || !visible(anchor)) this.camera.centerPair(box(card.node),box(anchor));
      if (remember) {
        this.viewport.scrollIntoView({block:'nearest'});
        this.bookmark();
      }
    }

    operation({fn,calls}) {
      const {t}=this,call=calls[0];
      const starts=available(call)?this.data.owners(fn.id):[];
      for (const entry of starts) this.currentEntries.add(entry);
      const roots=starts.filter(root=>root.name!==fn.name);
      const actions=[[t('打开函数定义','Open function definition'),()=>this.reveal(fn)]];
      const names=roots.map(row=>row.name || irq_name(row));
      const item=this.card(call,fn.name,call.name,'concurrency-site',actions,'function');
      if (calls.length>1) {
        item.node.prepend(el('span','concurrency-repeat','×'+calls.length));
        item.node.dataset.tip+=' · '+t(calls.length+' 处访问',calls.length+' accesses');
      }
      item.node.append(el('small','concurrency-position',position(call)));
      const summary=names.slice(0,3).join(', ')+(names.length>3?' +'+(names.length-3):'');
      if (names.length) {
        item.summary=t('入口','Entry')+' · '+summary;
        item.path=el('small','concurrency-path',item.summary);
        item.node.append(item.path);
      }
      if (names.length) item.node.dataset.tip+='\n'+t('入口','Entry')+' · '+names.join(', ');
      item.node.setAttribute('aria-label',item.node.dataset.tip);
      calls.forEach((row,index)=>this.siteIndex.set(row,{card:item,index}));
      return {card:item,entries:starts};
    }

    lane(title,items) {
      return el('section','concurrency-side',el('h4','',title),...(items.length?items.map(item=>item.node):[el('span','concurrency-none','—')]));
    }

    draw_object(obj) {
      const {t}=this,row=obj.decl || obj.sites[0].call;
      const tracked=row.trackKey || row.trackedKey;
      const actions=tracked && this.onTrack?[[t('跟踪对象','Track object'),()=>this.onTrack(tracked)]]:[];
      const center=this.card(row,obj.name,obj.kind || t('声明未定位','Unresolved declaration'),'concurrency-object',actions,'object');
      const mutex=obj.sites.some(site=>/^k_mutex_/.test(site.call.name)),sem=obj.sites.some(site=>/^k_sem_/.test(site.call.name));
      const left=obj.general?t('写入或引用','Writes or references'):mutex?t('释放锁','Release'):sem?t('给出信号量','Give'):t('发送或访问','Send or access');
      const right=obj.general?t('读取','Reads'):mutex?t('获取锁','Acquire'):sem?t('获取信号量','Take'):t('读取或等待','Read or wait');
      const senders=[],receivers=[];
      for (const group of site_groups(obj)) {
        const {card,entries}=this.operation(group),inbound=group.direction==='in';
        (inbound?receivers:senders).push(card);
        const link=this.connect(inbound?center:card,inbound?card:center,card.row,'io',card.detail);
        card.access=link.access={card,link,fn:group.fn,direction:group.direction,entries,calls:group.calls,index:0};
      }
      if (obj.sites.length) this.diagram.append(el('div','concurrency-lanes',this.lane(left,senders),center.node,this.lane(right,receivers)));
      else this.diagram.append(center.node,el('p','concurrency-note',t('已找到对象声明，当前索引中没有匹配的访问点。','Declaration found. No matching access site was indexed.')));
    }

    draw_irq(irq) {
      const {t}=this,fn=irq.targets.length===1 && this.data.functions.get(irq.targets[0]);
      const irq_card=this.card(irq,irq_name(irq),irq.api+' · '+t('优先级 ','Priority ')+irq.priority,'concurrency-irq',
        [[t('返回中断绑定','Back to IRQ list'),()=>this.irqList.reveal()]],'macro');
      const handler=this.card(fn || irq,fn?.name || irq.expression,fn?t('中断处理函数','Interrupt handler'):t('处理函数待解析','Unresolved handler'),'concurrency-handler',[],'function');
      this.connect(irq_card,handler,irq,fn?'irq':'ref',irq.api);
      const related=[];
      for (const {obj,site} of this.data.access.related(irq)) {
        const action=[t('跟踪此对象','Trace this object'),()=>this.locate_access(obj,site.call)];
        const endpoint=this.card(site.call,obj.name,site.fn.name+' · '+site.call.name,'concurrency-site',[action],'object');
        related.push(endpoint);
        const read=site.direction==='in';
        this.connect(read?endpoint:handler,read?handler:endpoint,site.call,'io',site.call.name);
      }
      const registrations=[irq_card];
      for (const id of irq.peers) {
        const peer=this.irqList.byId.get(id);
        if (!peer) continue;
        const detail=this.model.interrupts.shared?t('同号注册 · 已启用共享中断','Repeated IRQ · sharing enabled'):t('同号注册 · 核对冲突','Repeated IRQ · check for a conflict');
        const key=location_key(peer,'irq');
        const card=this.card(peer,irq_name(peer)+' · '+(peer.handler || peer.expression),detail,'concurrency-irq',
          [[t('查看此中断绑定','Show this interrupt binding'),()=>this.choose(key)]]);
        registrations.push(card);this.connect(card,irq_card,peer,'overlap',detail);
      }
      this.diagram.append(el('div','concurrency-lanes',this.lane(t('中断','Interrupt'),registrations),handler.node,
        this.lane(t('关联对象','Related objects'),related)));
    }

    draw_diagram() {
      for (const node of this.source_nodes.keys()) if (this.diagram.contains(node)) this.source_nodes.delete(node);
      this.close_tip();this.diagram.replaceChildren();this.info.replaceChildren();this.cards=new Map();this.links=new Map();
      this.currentEntries.clear();this.siteIndex=new Map();
      const obj=this.data.objects.get(this.selected),irq=this.data.interrupts.get(this.selected);
      if (obj) this.draw_object(obj);else if (irq) this.draw_irq(irq);
      this.irqList?.sync();
      this.finder.origin.update(obj);
      if (!obj) this.relatedOnly=false;
      this.draw_wires();
      if (!this.inspect(this.pinned,false,this.occurrence)) {
        this.pinned=this.occurrence=undefined;
        this.finder.comparison.show();
      }
      this.finder.highlight();
      if (this.entryList) this.list_entries();
    }

    bounds(node) {
      const box=node.getBoundingClientRect(),parent=this.diagram.getBoundingClientRect(),s=this.camera.scale;
      return {left:(box.left-parent.left)/s,top:(box.top-parent.top)/s,width:box.width/s,height:box.height/s};
    }

    edge_path(link,boxes,ports) {
      const a=boxes.get(link.from),b=boxes.get(link.to);
      const ax=a.left+a.width/2,ay=a.top+a.height/2,bx=b.left+b.width/2,by=b.top+b.height/2;
      const sign=bx>=ax?1:-1;
      if (Math.abs(bx-ax)>(a.width+b.width)/2) {
        const x=ax+sign*a.width/2,end=bx-sign*(b.width/2+1),mid=(x+end)/2;
        const y=ports.get(link.from)?.get(link) ?? ay,ey=ports.get(link.to)?.get(link) ?? by;
        return 'M '+x+' '+y+' C '+mid+' '+y+', '+mid+' '+ey+', '+end+' '+ey;
      }
      // A side channel leaves the intervening cards readable in a narrow, stacked pane.
      const right=by>=ay,x=right?a.left+a.width:a.left,end=right?b.left+b.width:b.left;
      const lane=right?Math.max(x,end)+14:Math.min(x,end)-14;
      return 'M '+x+' '+ay+' C '+lane+' '+ay+', '+lane+' '+ay+', '+lane+' '+(ay+(by-ay)*.16)+
        ' L '+lane+' '+(by-(by-ay)*.16)+' Q '+lane+' '+by+', '+end+' '+by;
    }

    port_positions(boxes) {
      const sides=new Map();
      for (const link of this.links.values()) {
        for (const [card,peer] of [[link.from,link.to],[link.to,link.from]]) {
          const box=boxes.get(card),other=boxes.get(peer);
          const left=other.left+other.width<box.left;
          if (!left && other.left<=box.left+box.width) continue;
          if (!sides.has(card)) sides.set(card,[[],[]]);
          sides.get(card)[left?0:1].push({link,y:other.top+other.height/2});
        }
      }
      const ports=new Map();
      for (const [card,groups] of sides) {
        const box=boxes.get(card),points=new Map();
        for (const group of groups) group.sort((a,b)=>a.y-b.y).forEach(({link},i)=>
          points.set(link,box.top+D.portHeight(box.height,i,group.length)));
        ports.set(card,points);
      }
      return ports;
    }

    draw_wires() {
      if (!this.cards || !this.diagram.clientWidth) return;
      this.wires?.root.remove();this.wires=D.layer('concurrency-wires');
      this.wires.root.classList.toggle('has-selection',!!this.pinned);
      this.wires.root.setAttribute('width',this.diagram.clientWidth);this.wires.root.setAttribute('height',this.diagram.clientHeight);
      this.diagram.prepend(this.wires.root);
      const boxes=new Map();
      for (const {from,to} of this.links.values()) {
        if (!boxes.has(from)) boxes.set(from,this.bounds(from.node));
        if (!boxes.has(to)) boxes.set(to,this.bounds(to.node));
      }
      const ports=this.port_positions(boxes);
      for (const link of this.links.values()) {
        const {key,kind,label,detail,row}=link;
        link.node=D.wire(this.wires,{d:this.edge_path(link,boxes,ports),key,kind,label:[label,detail,row.path+' · '+position(row)].join('\n'),
          selected:key===this.pinned,pick:()=>this.inspect(key)});
        link.node.classList.toggle('related',link.from.key===this.pinned || link.to.key===this.pinned);
        if (link.access && link.access===this.finder.comparison.marker) link.node.classList.add('concurrency-compared');
        D.actions(link.node,()=>[[this.t('查看关系','Inspect relationship'),()=>this.inspect(key)],...this.actions(link)]);
      }
    }

    // A card and its wire share a source occurrence. Keep the graph in place
    // while switching calls, including calls on the same source line.
    select_access(access,place) {
      const {calls,card,link}=access;
      const index=typeof place==='string'?calls.findIndex(row=>location_key(row,'site')===place):place;
      const row=calls[index];
      if (!row) return false;
      access.index=index;
      card.row=link.row=row;card.detail=link.detail=row.name;
      this.source_nodes.set(card.node,row);
      if (this.activeCall) card.node.classList.toggle('concurrency-current',this.activeCall===row);
      card.node.querySelector('.concurrency-operation').textContent=row.name;
      card.node.querySelector('.concurrency-position').textContent=position(row);
      const location=row.path+' · '+position(row);
      card.node.dataset.tip=[card.label,row.name+' · '+(index+1)+'/'+calls.length,location,card.summary].filter(Boolean).join('\n');
      const current=card.path?.textContent;
      card.node.setAttribute('aria-label',card.node.dataset.tip+(current && current!==card.summary?'\n'+current:''));
      if (link.node) {
        link.node.dataset.tip=[link.label,row.name,location].join('\n');
        link.node.setAttribute('aria-label',link.node.dataset.tip);
      }
      return true;
    }

    inspect(key,remember=true,place,site) {
      const item=this.cards.get(key) || this.links.get(key);
      if (!item) return false;
      if (remember && !this.pinned) this.bookmark();
      const {comparison}=this.finder;
      if (item.access && comparison.marker===item.access && place===undefined) place=comparison.peer.index;
      if (item.access && place!==undefined && !this.select_access(item.access,place)) return false;
      this.occurrence=item.access?location_key(item.row,'site'):undefined;
      this.pinned=key;
      for (const p of this.cards.values()) {
        p.node.setAttribute('aria-pressed',String(key===p.key));
        p.node.classList.toggle('endpoint',p===item.from || p===item.to);
      }
      for (const link of this.links.values()) {
        link.node?.setAttribute('aria-pressed',String(key===link.key));
        link.node?.classList.toggle('related',link.from===item || link.to===item);
      }
      this.wires?.root.classList.add('has-selection');
      const controls=this.actions(item,false).map(([caption,action])=>button(caption,action));
      this.info.replaceChildren(el('div','concurrency-selection',el('strong','',item.label),el('span','',item.detail),
        el('small','',item.row.path+' · '+position(item.row)),...controls));
      if (item.access && this.siteIndex.size>1) this.info.append(comparison.toggle);
      if (item.access?.entries.length>=2) this.info.append(comparison.entries.toggle);
      if (item.access?.calls.length>1) this.info.append(new occurrence_strip(this,item).root);
      comparison.show(item.access,site);
      this.finder.highlight();
      this.mark_accesses();
      if (remember) this.bookmark();
      return true;
    }

    draw_diagnostics() {
      const {t}=this,items=this.data.diagnostics;
      if (!items.length) return;
      this.diagnostics.append(el('h3','',t('静态诊断','Static diagnostics')));
      for (const {issue,call} of items) this.diagnostics.append(el('div','concurrency-diagnostic',
        this.source(call,call.path+' L'+call.line,'concurrency-location'),el('span','',t(...issue.messages))));
    }

    focus_file(uri,line,column=0) {
      this.cursor={uri,line,column};
      if (this.model?.status!=='ready') return;
      // An IRQ registration is also a picker target. Opening the evidence
      // link must not replace the object being read with the IRQ graph.
      if (this.finder?.origin.atRegistration(this.cursor)) {
        this.activeCall=undefined;this.highlight();return;
      }
      const matches=this.data.lines.get(JSON.stringify([uri,line])) || [];
      const current=(this.cards?.get(this.pinned) || this.links?.get(this.pinned))?.row;
      const filtered=this.finder && !this.finder.body.hidden && this.finder.indices;
      let match;
      for (const candidate of matches) {
        if (candidate.column>column) continue;
        if (!match || candidate.column>match.column) match=candidate;
        else if (candidate.column===match.column && match.row!==current &&
          (candidate.row===current || filtered && filtered.has(candidate.row) && !filtered.has(match.row))) match=candidate;
      }
      match??=matches[0];
      const switching=match && match.key!==this.selected;
      const changed=switching || current!==match?.row;
      this.activeCall=match?.row;
      if (switching) this.choose(match.key,false);
      // Editor notifications echo jumps from the diagram. Keep a selected wire
      // or write lane when its call is already the exact source occurrence.
      if (changed && match) {
        const obj=this.data.objects.get(match.key);
        if (obj && this.siteIndex?.has(match.row)) this.locate_access(obj,match.row,false);
        else if (obj?.decl===match.row || this.data.interrupts.get(match.key)===match.row)
          this.inspect(location_key(match.row,obj?'concurrency-object':'concurrency-irq'),false);
      }
      this.highlight();
    }

    mark_accesses() {
      const selected=this.cards?.get(this.pinned) || this.links?.get(this.pinned);
      for (const [button,call] of this.accessButtons) button.setAttribute('aria-pressed',String(call===selected?.row));
    }

    highlight() {
      this.mark_accesses();
      for (const [node,row] of this.source_nodes) node.classList.toggle('concurrency-current',
        this.activeCall?row===this.activeCall:row.uri===this.cursor?.uri && row.line===this.cursor?.line);
    }
  }
  return {mount:options=>new project_concurrency(options)};
})();
