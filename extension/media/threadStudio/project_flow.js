'use strict';

globalThis.ZephyrProjectFlow=(()=>{
  const {el,button,toolIcon}=ThreadStudioUI;
  const picker_page=100;
  const contains=(range,site)=>(site.line>range.line || site.line===range.line && site.column>=range.column) &&
    (site.line<range.endLine || site.line===range.endLine && site.column<range.endColumn);

  // A projection can be replaced when an inline call expands or a block
  // folds. Keep its locations only as long as that node map is alive.
  const statementIndex=new WeakMap();
  function statementsAt(nodes,uri,line) {
    let files=statementIndex.get(nodes);
    if (!files) {
      files=new Map();
      for (const node of nodes.values()) {
        const row=node.row;
        if (!Number.isInteger(row.step)) continue;
        let lines=files.get(row.uri);
        if (!lines) files.set(row.uri,lines=new Map());
        let candidates=lines.get(row.line);
        if (!candidates) lines.set(row.line,candidates=[]);
        candidates.push(node);
      }
      statementIndex.set(nodes,files);
    }
    return files.get(uri)?.get(line) || [];
  }

  function paused_step(nodes,location) {
    const file=uri=>location.caseInsensitive?uri?.toLowerCase():uri;
    let match;
    for (const node of nodes.values()) {
      const {row}=node;
      if (!Number.isInteger(row.step) || node.inlineFold || node.compileState==='inactive' ||
          ['start','end'].includes(node.kind) || ['preprocessor','constexpr'].includes(node.control)) continue;
      if (file(row.uri)!==file(location.uri) || row.line>location.line || (row.endLine ?? row.line)<location.line) continue;
      if (match!==undefined) return; // DAP reports a line; multiple instructions or inline instances can share it.
      match=node.key;
    }
    return match;
  }

  /** Expanded instances belong to one root and revision. A callee's parse can serve several call sites. */
  class inline_calls {
    constructor(view) {this.view=view;this.bookmarks=new WeakMap();this.reset();}
    get functions() {return this.view.by_id;}
    reset() {this.instances=new Map();this.pending=new Map();this.cache=new Map();}
    get(path) {return this.instances.get(JSON.stringify(path));}
    entries() {return [...this.instances.values()];}

    snapshot() {
      const {selected,model,inline}=this.view;
      if (!model || !this.functions.has(selected)) return;
      const bookmark={};
      this.bookmarks.set(bookmark,{selected,revision:model.revision,inline:!!inline,
        entries:this.entries().filter(entry=>entry.status==='ready').map(({path,fn,graph})=>({path:[...path],id:fn.id,graph}))});
      return bookmark;
    }
    matches(bookmark) {
      const saved=this.bookmarks.get(bookmark);
      return saved && saved.selected===this.view.selected && saved.revision===this.view.model?.revision &&
        saved.inline===!!this.view.inline && saved.entries.length===this.instances.size &&
        saved.entries.every(({path,graph})=>this.get(path)?.graph===graph);
    }
    restore(bookmark) {
      const saved=this.bookmarks.get(bookmark),{selected,model,inline}=this.view;
      if (!saved || saved.selected!==selected || saved.revision!==model?.revision || saved.inline!==!!inline) return false;
      const restored=new Map();
      for (const {path,id,graph} of saved.entries) {
        const parentPath=path.slice(0,-1),fn=this.functions.get(id);
        const parent=parentPath.length?restored.get(JSON.stringify(parentPath))?.fn:this.functions.get(selected);
        const site=parent?.calls.find(call=>call.id===path.at(-1));
        if (!fn || site?.targets?.length!==1 || site.targets[0]!==id) return false;
        restored.set(JSON.stringify(path),{path:[...path],parentPath,fn,site,targetId:id,status:'ready',graph});
      }
      this.reset();this.instances=restored;
      for (const entry of restored.values()) this.cache.set(entry.fn.id,entry.graph);
      this.view.control.inlineChanged?.();return true;
    }

    toggle(parentPath,site) {
      const view=this.view,root=this.functions.get(view.selected);
      if (!root || !view.model || !Array.isArray(parentPath) || !site) return false;
      const parent=parentPath.length?this.get(parentPath):undefined;
      const owner=parentPath.length?(parent?.status==='ready' && parent.fn):root;
      if (!owner?.calls?.includes(site) || site.direction!=='call' || site.targets?.length!==1) return false;
      const path=[...parentPath,site.id],key=JSON.stringify(path);
      if (this.instances.has(key) && this.instances.get(key).status!=='error') {
        for (const [childKey,child] of this.instances)
          if (path.every((id,i)=>child.path[i]===id)) this.instances.delete(childKey);
        const active=new Set(this.entries().map(child=>child.fn.id));
        for (const id of this.pending.keys()) if (!active.has(id)) this.pending.delete(id);
      } else {
        const fn=this.functions.get(site.targets[0]);
        if (!fn || fn.id===root.id || parentPath.some((_,i)=>this.get(parentPath.slice(0,i+1))?.fn.id===fn.id)) return false;
        const graph=this.cache.get(fn.id);
        this.instances.set(key,{path,parentPath:[...parentPath],site,fn,targetId:fn.id,status:graph?'ready':'loading',graph});
        if (!graph && !this.pending.has(fn.id)) {
          for (const entry of this.instances.values()) if (entry.fn.id===fn.id) entry.status='loading';
          const req={id:fn.id,revision:view.model.revision,request:++view.request};
          this.pending.set(fn.id,req);view.send('controlFlow',req);
        }
      }
      view.control.inlineChanged?.();return true;
    }

    receive(message) {
      const req=this.pending.get(message.id);
      if (!req || req.request!==message.request || req.revision!==message.revision ||
          req.revision!==this.view.model?.revision) return false;
      this.pending.delete(req.id);
      const graph=message.graph,ready=Array.isArray(graph?.nodes);
      if (ready) this.cache.set(req.id,graph);
      const reasons={stale:['源码已变化，等待索引更新。','Source changed. Waiting for the index.'],
        unavailable:['当前无法读取此函数的源码。','The source for this function is unavailable.'],
        conditional:['此函数含有尚未解析的条件编译分支。','This function contains an unresolved build condition.']};
      const error=ready?undefined:this.view.t(...(reasons[graph?.issue] ||
        ['此函数的执行流程尚无法解析。','Control flow is unavailable for this function.']));
      for (const entry of this.instances.values()) if (entry.fn.id===req.id) {
        entry.graph=graph;entry.status=ready?'ready':'error';entry.error=error;
      }
      this.view.control.inlineChanged?.();return true;
    }
  }

  /** 工程函数与当前原生源码共享焦点。只使用宿主签发的定义和调用点句柄导航。 */
  class project_flow_view {
    constructor({t,send,onChoose,history,activate,onTrack}) {
      this.t=t;this.send=send;this.navigation=history || ZephyrProjectDiagram.history(window);this.activate=activate;
      this.by_id=new Map();this.charts=new Map();this.picker_start=0;this.mode='calls';this.request=0;
      this.root=el('section','project-flow');this.status=el('p','flow-status');
      this.search=el('input');this.functions=el('select');
      this.back=button(toolIcon('chevron-left'),()=>this.navigation.go(-1));
      this.back.title=t('后退 (Alt+←)','Back (Alt+←)');this.back.setAttribute('aria-label',this.back.title);
      this.onChoose=onChoose;this.onTrack=onTrack;
      this.search.type='search';this.search.placeholder=t('搜索函数名，可加文件路径','Function name and optional path');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.search.disabled=true;this.functions.disabled=true;
      this.filterMessage=el('span');this.filterMessage.setAttribute('role','status');
      this.filterState=el('div','flow-search-state',this.filterMessage,button(t('清除搜索','Clear search'),()=>{
        this.search.value='';this.draw_picker(true);this.search.focus();
      }));
      this.filterState.hidden=true;
      this.functions.setAttribute('aria-label',t('工程函数','Project functions'));
      this.status.setAttribute('role','status');this.status.textContent=t('正在读取工程源码…','Reading project sources…');
      this.graph=ZephyrProjectFunctionGraph.mount({t,choose:(id,direction)=>this.open_function(id,direction),reveal:item=>this.reveal(item),
        remember:()=>this.bookmark(),
        find_definition:site=>send('definition',{revision:this.model.revision,id:site.id})});
      this.control=ZephyrProjectPanorama.mount({t,flow:true,onTrack,
        history:{visit:(key,restore)=>this.bookmark_step(key,restore)},
        stepActions:row=>this.step_actions(row),
        lookup:site=>send('definition',{revision:this.model.revision,id:site.id}),
        details:(fn,mode)=>{
          if (mode==='flow' && this.inline) {
            this.bookmark();this.focus=undefined;
            this.choose(fn.id);
            this.bookmark();
          } else {
            this.activate?.();this.open_function(fn.id,mode);
          }
        },
        reveal:(row,preserveFocus)=>Number.isInteger(row.step)?this.reveal_step(row,preserveFocus):this.reveal(row)});
      this.control.inlineCalls=new inline_calls(this);
      this.control.pathNav=globalThis.ZephyrCallNavigation?.mount(this);
      this.control.checks=globalThis.ZephyrFlowChecks?.attach(this.control,(id,step)=>this.check_location(id,step));
      this.control.markPause=()=>this.mark_pause();
      this.calls=el('div','function-calls',...this.graph.root.children);
      this.callsTab=button(t('调用关系','Call relationships'),()=>this.set_mode('calls'));
      this.flowTab=button(t('函数流程','Control flow'),()=>this.set_mode('flow'));
      this.modes=el('nav','function-modes',this.callsTab,this.flowTab);
      this.graph.root.replaceChildren(this.modes,this.calls,this.control.root);
      this.show_mode();
      this.root.append(el('div','flow-tools',this.search,this.functions,this.back),
        this.filterState,this.status,this.graph.root);
      this.search.addEventListener('input',()=>{this.picker_start=0;if (this.model) this.draw_picker();});
      this.functions.addEventListener('change',()=>{
        const value=this.functions.value;
        if (value==='next' || value==='previous') {
          this.picker_start+=value==='next'?picker_page:-picker_page;this.draw_picker();return;
        }
        this.choose(Number(value),true);
      });
    }

    set_pause(location) {
      this.pause=location;this.pauseData=undefined;this.mark_pause();
    }
    mark_pause() {
      const plot=this.control;
      if (this.pause && plot.data && this.pauseData!==plot.data) {
        this.pauseKey=paused_step(plot.data.nodes,this.pause);this.pauseData=plot.data;
      }
      const card=this.pause && plot.data && plot.cards?.get(this.pauseKey);
      if (this.pauseCard===card && this.pauseLine===this.pause?.line) return;
      this.pauseCard?.classList.remove('debug-paused-step');
      this.pauseCard?.removeAttribute('aria-description');this.pauseLabel?.remove();
      this.pauseCard=card;this.pauseLine=this.pause?.line;
      if (!card) return;
      const caption=this.t('调试暂停行','Debugger paused')+' · L'+this.pause.line;
      this.pauseLabel=el('small','pan-pause-label',caption);
      Object.assign(this.pauseLabel.style,{left:card.style.left,top:card.style.top,width:card.style.width});
      card.classList.add('debug-paused-step');card.setAttribute('aria-description',caption);plot.scene.append(this.pauseLabel);
    }
    refresh() {this.send('refresh',{});}
    key(fn) {return JSON.stringify([fn.uri,fn.name,fn.line,fn.column]);}
    label(fn) {return fn.name+' · '+fn.path+' L'+fn.line;}
    reveal(item,preserveFocus=false) {
      if (!this.model) return;
      const fields={revision:this.model.revision,...(preserveFocus && {preserveFocus:true})};
      if (item.trackKey) this.send('objectLocation',{...fields,key:item.trackKey,use:item.useIndex});
      else this.send('reveal',{...fields,id:item.id});
    }

    step_node(row) {
      const nodes=this.control.data?.nodes;
      if (!nodes) return;
      if (nodes.get(row.step)?.row===row) return nodes.get(row.step);
      for (const node of nodes.values()) if (node.row===row) return node;
      const path=JSON.stringify(row.inlinePath || []);
      for (const node of nodes.values()) if (node.row.id===row.id && node.row.step===row.step &&
        JSON.stringify(node.row.inlinePath || [])===path) return node;
    }
    reveal_step(row,preserveFocus=false) {
      const node=this.step_node(row);
      if (!this.model || !this.by_id.has(row.id)) return;
      // A folded edge retains the row of its hidden source step. A detached row from
      // an older render cannot navigate using a numeric handle reused by a new index.
      if (node?.row!==row && !this.control.data?.edges?.some(edge=>edge.row===row)) return;
      if (node && this.control.selected!==node.key) this.control.select(node.key,false,false);
      this.send('flowLocation',{revision:this.model.revision,id:row.id,step:row.step,...(preserveFocus && {preserveFocus:true})});
    }
    check_location(id,step) {
      if (this.model && this.by_id.has(id)) this.send('flowLocation',{revision:this.model.revision,id,step,preserveFocus:true});
    }
    step_actions(row) {
      const fn=this.by_id.get(row.id);
      if (!fn || !Number.isInteger(row.endColumn)) return [];
      const select_step=()=>{
        const n=this.step_node(row);
        if (!n || n.row!==row) return false;
        this.control.select(n.key);return true;
      };
      const sites=row.sites || [];
      const path=this.inline && this.control.pathNav;
      const actions=sites.map(site=>{
        const suffix=' · '+site.name+' · L'+site.line+':'+(site.column+1);
        const target=site.direction==='call' && site.targets?.length===1 && this.by_id.get(site.targets[0]);
        if (target && (!path || path.canEnter(fn,site,target))) return [this.t('进入被调函数','Enter callee')+suffix,()=>{
          if (!select_step()) return;
          if (path) return path.enter(target,site,row.inlinePath);
          this.focus=undefined;this.choose(target.id);
          if (this.control.data) this.control.select(this.control.main,true,false);
          this.bookmark();
        }];
        if (site.direction==='call') return [this.t('查找定义','Find definition')+suffix,()=>{
          if (select_step()) this.send('definition',{revision:this.model.revision,id:site.id});
        }];
        return [this.t('打开调用点','Open call site')+suffix,()=>{
          if (select_step()) this.reveal(site);
        }];
      });
      // A repeated call needs distinct source links, but just one manual lookup.
      const documented=new Set();
      for (const site of sites) {
        if (site.shadowed || documented.has(site.name) || !/^[A-Za-z_]\w{0,119}$/.test(site.name)) continue;
        const external=site.direction==='call' && !site.targets?.length;
        if (!external && !['in','out','access','unexpanded'].includes(site.direction)) continue;
        documented.add(site.name);
        const revision=this.model.revision;
        actions.push([this.t('查手册','Look up API')+' · '+site.name,()=>{
          if (revision===this.model?.revision && select_step()) this.send('manual',{revision,id:site.id});
        }]);
      }
      if (path && !path.root.hidden && !row.inlinePath?.length && sites.length) {
        for (const {work,submission:{site}} of path.work.outgoing()) {
          if (!sites.includes(site)) continue;
          const location=sites.length>1?' · L'+site.line+':'+(site.column+1):'';
          actions.push([this.t('进入处理函数','Open handler')+' · '+work.fn.name+' · '+work.object.name+location,()=>{
            if (!select_step()) return;
            path.locate(site);
            path.work.visit(work);
          }]);
        }
      }
      if (this.onTrack) {
        const touched=new Map();
        for (const [use,item] of this.object_uses.get(fn.id) || [])
          if (contains(row,use)) touched.set(item.key,item);
        for (const item of touched.values()) actions.push([this.t('跟踪对象','Track object')+' · '+item.name,()=>{
          if (select_step()) this.onTrack(item.key);
        }]);
      }
      return actions;
    }
    open_function(id,direction) {
      this.bookmark();this.choose(id);
      this.set_mode(direction==='flow'?'flow':'calls');
      if (direction==='in' || direction==='out') this.graph.change_direction(direction);
      this.bookmark();
    }
    bookmark_step(key,restore) {
      const fn=this.by_id.get(this.selected);
      if (!fn || this.restoringStep) return;
      const owner=this.key(fn),inline=this.inline;
      const route=inline && this.control.pathNav?.snapshot();
      this.navigation.visit(JSON.stringify([inline?'application-path':'function-path',key,route]),()=>{
        const target=this.by_key.get(owner);
        if (!target) return false;
        if (inline) {
          if (this.activatePath?.(target)===false) return false;
          this.control.pathNav?.restore(route);
        } else {
          this.activate?.();this.choose(target.id);this.set_mode('flow');
        }
        if (this.control.data) return restore();
        this.pendingStep={request:this.control_request,restore};
      });
    }
    show_mode() {
      this.modes.hidden=!this.model;this.calls.hidden=!this.model || this.mode!=='calls';
      this.control.root.hidden=!this.model || !this.inline && this.mode!=='flow';
      if (!this.control.root.hidden && this.control.layout && !this.control.drawn) this.control.paint();
      this.callsTab.setAttribute('aria-pressed',String(!this.calls.hidden));
      this.flowTab.setAttribute('aria-pressed',String(!this.control.root.hidden));
    }
    /** The application and function tabs share a single control-flow request, cache and canvas. */
    present_path(host) {
      const relations=host?this.applicationGraph?.():undefined;
      const redraw=this.inline!==!!host || this.control.relations!==relations;
      if (!!this.inline!==!!host) this.control.inlineCalls.reset();
      this.inline=!!host;
      this.control.relations=relations;
      this.control.pathNav?.sync();
      const parent=host || this.graph.root;
      if (this.control.root.parentNode!==parent) parent.append(this.control.root);
      this.show_mode();
      if (redraw && this.model && this.charts.has(this.selected)) this.draw_control(this.charts.get(this.selected),this.by_id.get(this.selected));
      if (host || this.mode==='flow') this.request_control();
    }
    set_mode(mode) {
      if (!['calls','flow'].includes(mode) || this.mode===mode) return;
      this.bookmark();this.mode=mode;this.pendingStep=undefined;this.show_mode();
      if (mode==='flow') this.request_control();else this.graph.draw_wires();
      this.bookmark();
    }
    request_control() {
      this.control.pathNav?.sync();
      if (!this.inline && this.mode!=='flow' && !this.needsControl?.()) return;
      if (!this.by_id.has(this.selected)) {
        this.control_request=undefined;this.control.clear(this.t('未识别到函数。','No indexed functions.'));return;
      }
      const {revision}=this.model,id=this.selected;
      if (this.control_request?.revision===revision && this.control_request.id===id) return;
      this.pendingStep=undefined;this.control_request={revision,id,request:++this.request};
      this.focusAtRequest=this.focus;
      if (this.charts.has(id)) {
        this.draw_control(this.charts.get(id),this.by_id.get(id));return;
      }
      this.control.clear(this.t('正在解析函数流程…','Reading control flow…'));
      this.send('controlFlow',this.control_request);
    }
    draw_control(graph,fn) {
      const restored=this.control.control(graph,fn,this.inline);
      this.control.checks?.set(fn,graph);
      this.control.pathNav?.ready();
      if (!graph?.nodes) this.control.info.append(button(this.t('打开函数源码','Open function source'),()=>this.reveal(fn)));
      return restored;
    }
    receive_control(message) {
      if (this.control.inlineCalls.receive(message)) return false;
      const current=this.control_request;
      if (!current || ['revision','id','request'].some(k=>current[k]!==message[k])) return false;
      const fn=this.by_id.get(message.id);
      if (!fn || this.selected!==fn.id || this.model?.revision!==message.revision) return false;
      this.charts.set(fn.id,message.graph);
      const restored=this.draw_control(message.graph,fn);
      if (this.pendingStep?.request===current && this.control.data) {
        this.restoringStep=true;
        try {this.pendingStep.restore();} finally {this.restoringStep=false;this.pendingStep=undefined;}
      } else if (!restored || this.focus!==this.focusAtRequest) this.follow_statement();
      return true;
    }
    bookmark() {
      const fn=this.by_id.get(this.selected);
      if (!fn || !this.inline && this.graph.root.hidden || this.root.hidden) return;
      if ((this.inline || this.mode==='flow') && this.control.data) {this.control.bookmark();return;}
      if (this.inline) {
        const owner=this.key(fn),route=this.control.pathNav?.snapshot();
        this.navigation.visit(JSON.stringify(['application-path',owner,route]),()=>{
          const target=this.by_key.get(owner);
          if (!target || this.activatePath?.(target)===false) return false;
          this.control.pathNav?.restore(route);
        });
        return;
      }
      const key=this.key(fn),mode=this.mode,direction=this.graph.direction,selection=this.graph.selection;
      this.navigation.visit(JSON.stringify(['function',key,mode,direction,selection]),()=>{
        const target=this.by_key.get(key);
        if (!target) return false;
        this.activate?.();this.choose(target.id);this.set_mode(mode);
        this.graph.change_direction(direction);this.graph.restore_selection(selection);
        if (mode==='flow' && this.control.data) this.control.select(this.control.main,true,false);
      });
    }
    choose(id,navigate=false) {
      const fn=this.by_id.get(id);
      if (!fn) return;
      if (navigate) this.bookmark();
      if (id!==this.selected) this.control.inlineCalls.reset();
      this.selected=id;
      if (navigate) {this.focus=undefined;this.search.value='';this.onChoose?.(fn);this.reveal(fn);}
      this.graph.follow(undefined);this.draw_picker(true);this.graph.set_owner(fn);this.request_control();
      if (navigate) this.bookmark();
    }
    // Build once per snapshot. A cursor event should never visit functions
    // in other translation units. Keep the original order for overlapping ranges.
    indexFunctions(functions) {
      this.by_id=new Map();
      this.by_key=new Map();
      this.byFile=new Map();
      this.ordinals=new Map();
      this.queries=new Map();
      this.labels=new WeakMap();
      this.pickerPage=undefined;
      for (const [i,fn] of functions.entries()) {
        this.by_id.set(fn.id,fn);
        this.by_key.set(this.key(fn),fn);
        this.ordinals.set(fn.id,i);
        let group=this.byFile.get(fn.uri);
        if (!group) this.byFile.set(fn.uri,group=[]);
        group.push(fn);
      }
    }

    functionsIn(uri) {
      return this.byFile?.get(uri) || [];
    }

    matchingFunctions(query) {
      if (!query) return this.model.functions;
      const cached=this.queries.get(query);
      if (cached) return cached;
      let candidates=this.model.functions;
      for (const [prefix,rows] of this.queries)
        if (query.startsWith(prefix) && rows.length<candidates.length) candidates=rows;
      const [name,...paths]=query.split(/\s+/);
      const matches=candidates.filter(fn=>{
        let label=this.labels.get(fn);
        if (!label) this.labels.set(fn,label={name:fn.name.toLowerCase()});
        if (!label.name.includes(name)) return false;
        if (!paths.length) return true;
        label.path??=(fn.path || '').toLowerCase().replaceAll('\\','/');
        return paths.every(part=>label.path.includes(part));
      });
      if (this.queries.size===6) this.queries.delete(this.queries.keys().next().value);
      this.queries.set(query,matches);
      return matches;
    }

    draw_picker(follow=false) {
      const query=this.search.value.trim().toLowerCase().replaceAll('\\','/');
      const matches=this.matchingFunctions(query);
      const position=query ? matches.findIndex(fn=>fn.id===this.selected) : this.ordinals.get(this.selected) ?? -1;
      if (follow && position>=0) this.picker_start=Math.floor(position/picker_page)*picker_page;
      if (this.picker_start>=matches.length) this.picker_start=0;
      const visible=position>=this.picker_start && position<this.picker_start+picker_page;
      const previous=this.pickerPage;
      if (previous?.matches!==matches || previous.start!==this.picker_start || previous.visible!==visible) {
        this.draw_options(matches,visible);
        this.pickerPage={matches,start:this.picker_start,visible};
      }
      this.functions.value=visible?String(this.selected):'';
      this.functions.disabled=!matches.length;
      this.filterState.hidden=!query;
      if (query) {
        const summary=matches.length?this.t('匹配函数 '+matches.length+' 个',matches.length+' matching '+(matches.length===1?'function':'functions')):
          this.t('没有匹配的函数','No matching functions');
        const fn=this.by_id.get(this.selected);
        this.filterMessage.textContent=summary+(fn?' · '+this.t('当前函数 ','Current function ')+fn.name:'');
      }
    }

    draw_options(matches,visible) {
      const option=(value,label)=>{const item=el('option','',label);item.value=String(value);return item;};
      const end=this.picker_start+picker_page;
      const page=matches.slice(this.picker_start,end).map(fn=>option(fn.id,this.label(fn)));
      if (this.picker_start) page.unshift(option('previous',this.t('上一页函数','Previous functions')));
      if (end<matches.length) page.push(option('next',this.t('下一页函数','Next functions')));
      if (!visible && matches.length) {
        const prompt=option('',this.t('选择匹配的函数…','Choose a matching function…'));prompt.disabled=true;page.unshift(prompt);
      }
      this.functions.replaceChildren(...page);
    }

    focus_file(uri,line,column) {
      const moved=!this.focus || this.focus.uri!==uri || this.focus.line!==line || this.focus.column!==column;
      if (moved) this.focus={uri,line,column};
      if (!this.model) return;
      if (this.inline || this.mode==='flow' && !this.graph.root.hidden && !this.root.hidden) {
        const match=this.functionsIn(uri).find(fn=>fn.line<=line && line<=fn.end);
        const expanded=match && this.control.inlineCalls.entries().some(entry=>entry.fn.id===match.id && entry.status==='ready');
        if (match && match.id!==this.selected && !expanded) this.choose(match.id);
        if (moved) this.follow_statement();
        return;
      }
      const visible=this.graph.site_at(uri,line,column);
      if (visible) {this.graph.follow(visible);return;}
      const matches=this.functionsIn(uri).filter(fn=>fn.line<=line && line<=fn.end);
      if (matches.length===1) {
        if (matches[0].id!==this.selected) this.choose(matches[0].id);
        // 在调用方视图中选择函数自己的调用行时，切到能显示该证据的方向。
        const site=this.graph.site_at(uri,line,column,this.graph.outgoing.get(this.selected) || []);
        if (site) {this.graph.change_direction('out');this.graph.follow(site);return;}
      }
      this.graph.follow(undefined);
    }
    follow_statement() {
      if (!this.control.data || !this.focus || (!this.inline && this.mode!=='flow')) return;
      const {uri,line,column}=this.focus;
      const candidates=statementsAt(this.control.data.nodes,uri,line);
      const selected=this.control.data.nodes.get(this.control.selected);
      const path=JSON.stringify(selected?.row.inlinePath);
      const nearest=candidates.filter(n=>n.row.column<=column).sort((a,b)=>b.row.column-a.row.column ||
        Number(JSON.stringify(b.row.inlinePath)===path)-Number(JSON.stringify(a.row.inlinePath)===path))[0];
      const node=nearest && candidates.includes(selected) && selected.row.column===nearest.row.column?selected:
        nearest || (candidates.length===1 && candidates[0]);
      if (node && this.control.selected!==node.key) this.control.select(node.key,true,false);
      if (node) this.control.pathNav?.follow(node,this.focus);
    }
    report_status(model) {
      const t=this.t;
      const range=model.mode==='database'?t('编译数据库中的工程源文件','Project sources from the compilation database'):
        t('应用目录内的 C/C++ 源文件','C/C++ sources under the application');
      this.status.title=range;
      const count=model.scanned;
      const scope=model.mode!=='database'?t('无匹配编译数据库，按应用目录推断','Application directory estimate (no matching compilation database)'):
        Number.isInteger(model.applicationFiles)?t('应用源文件 ','Application files ')+model.applicationFiles:
        t('编译数据库中的应用','Application in compilation database');
      this.status.textContent=scope+' · '+t('已分析 '+count+' 个文件','Analyzed '+count+(count===1?' file':' files'))+
        (Number.isInteger(model.parsed)?' · '+t('本次解析 ','Parsed ')+model.parsed:'')+
        (Number.isInteger(model.reused)?' · '+t('复用 ','Reused ')+model.reused:'')+
        (model.skipped?' · '+t('跳过 ','Skipped ')+model.skipped:'')+
        (model.stale?' · '+t('输入未完成 ','Incomplete sources ')+model.stale:'')+
        (model.omitted?' · '+t('省略节点 ','Omitted nodes ')+model.omitted:'');
    }

    update(message) {
      const old=this.by_id.get(this.selected);
      const changed=message.revision!==this.model?.revision || message.applicationUri!==this.model?.applicationUri;
      if (message.status!=='ready' || changed) {
        this.control.inlineCalls.reset();
      }
      if (message.status!=='ready') {
        const messages={restricted:this.t('请信任工作区后读取工程源码。','Trust the workspace to index project sources.'),
          error:this.t('无法读取工程源码，请点击“静态统一解析”重试。','Could not read the project sources. Choose Analyze application to retry.'),
          stale:this.t('源码已变化，请点击“静态统一解析”更新索引。','Source changed. Choose Analyze application to update the index.')};
        this.status.textContent=messages[message.status] || this.t('正在读取工程源码…','Reading project sources…');
        this.status.removeAttribute('title');
        if (old) this.restoreKey=this.key(old);
        this.model=undefined;this.selected=undefined;this.indexFunctions([]);this.object_uses=undefined;
        this.control.pathNav?.sync();
        this.graph.set_model([]);this.graph.set_owner(undefined);this.show_mode();
        this.search.disabled=true;this.functions.disabled=true;this.functions.replaceChildren();this.filterState.hidden=true;
        this.charts.clear();this.pendingStep=undefined;this.control_request=undefined;this.control.clear(this.status.textContent);return;
      }
      const selection=this.graph.selection;
      if (changed) {
        this.charts.clear();
        this.control_request=undefined;
      }
      this.model=message;this.indexFunctions(message.functions);
      this.object_uses=new Map();
      for (const item of message.trackedObjects || []) for (const use of item.uses) if (use.owner!==undefined) {
        if (!this.object_uses.has(use.owner)) this.object_uses.set(use.owner,[]);
        this.object_uses.get(use.owner).push([use,item]);
      }
      const previous=this.by_key.get(old?this.key(old):this.restoreKey);
      this.restoreKey=undefined;this.search.disabled=!message.functions.length;this.show_mode();
      this.selected=(previous || message.functions.find(fn=>fn.name==='main') || message.functions[0])?.id;
      this.report_status(message);this.draw_picker(Boolean(previous));this.graph.set_model(message.functions,this.by_id);
      this.graph.active_site=undefined;this.graph.set_owner(this.by_id.get(this.selected));
      if (previous && selection) this.graph.restore_selection(selection);
      // Replaying a previously observed cursor on refresh would replace the
      // user's newer diagram selection before the new chart can restore it.
      if (this.focus && !(previous && (this.inline || this.mode==='flow')))
        this.focus_file(this.focus.uri,this.focus.line,this.focus.column);
      this.request_control();
    }
  }
  return {mount:options=>new project_flow_view(options)};
})();
