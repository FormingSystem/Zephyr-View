'use strict';

globalThis.ZephyrProjectFlow=(()=>{
  const {el,button,toolIcon}=ThreadStudioUI;
  const picker_page=100;
  const contains=(range,site)=>(site.line>range.line || site.line===range.line && site.column>=range.column) &&
    (site.line<range.endLine || site.line===range.endLine && site.column<range.endColumn);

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
      this.search.type='search';this.search.placeholder=t('搜索函数名','Search function names');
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
            this.bookmark();this.choose(fn.id);
            if (this.control.data) this.control.select(this.control.main,true,false);
            this.bookmark();
          } else {
            this.activate?.();this.open_function(fn.id,mode);
          }
        },
        reveal:row=>Number.isInteger(row.step)?send('flowLocation',{...this.control_request,step:row.step}):this.reveal(row)});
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

    refresh() {this.send('refresh',{});}
    key(fn) {return JSON.stringify([fn.uri,fn.name,fn.line,fn.column]);}
    label(fn) {return fn.name+' · '+fn.path+' L'+fn.line;}
    reveal(item) {
      if (!this.model) return;
      if (item.trackKey) this.send('objectLocation',{revision:this.model.revision,key:item.trackKey,use:item.useIndex});
      else this.send('reveal',{revision:this.model.revision,id:item.id});
    }

    step_actions(row) {
      const fn=this.by_id.get(this.selected);
      if (fn?.id!==row.id || !Number.isInteger(row.endColumn)) return [];
      const sites=row.sites || [];
      const actions=sites.map(site=>{
        const suffix=' · '+site.name+' · L'+site.line+':'+(site.column+1);
        const target=site.direction==='call' && site.targets?.length===1 && this.by_id.get(site.targets[0]);
        if (target) return [this.t('进入被调函数','Enter callee')+suffix,()=>{
          this.control.select(row.step);this.focus=undefined;this.choose(target.id);
          if (this.control.data) this.control.select(this.control.main,true,false);
          this.bookmark();
        }];
        if (site.direction==='call') return [this.t('查找定义','Find definition')+suffix,()=>{
          this.control.select(row.step);this.send('definition',{revision:this.model.revision,id:site.id});
        }];
        return [this.t('打开调用点','Open call site')+suffix,()=>{
          this.control.select(row.step);this.reveal(site);
        }];
      });
      if (this.onTrack) {
        const touched=new Map();
        for (const [use,item] of this.object_uses.get(fn.id) || [])
          if (contains(row,use)) touched.set(item.key,item);
        for (const item of touched.values()) actions.push([this.t('跟踪对象','Track object')+' · '+item.name,()=>{
          this.control.select(row.step);this.onTrack(item.key);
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
      this.navigation.visit(JSON.stringify([inline?'application-path':'function-path',key]),()=>{
        const target=this.by_key.get(owner);
        if (!target) return false;
        if (inline) {
          if (this.activatePath?.(target)===false) return false;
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
      this.callsTab.setAttribute('aria-pressed',String(!this.calls.hidden));
      this.flowTab.setAttribute('aria-pressed',String(!this.control.root.hidden));
    }
    /** The application and function tabs share a single control-flow request, cache and canvas. */
    present_path(host) {
      const relations=host?this.applicationGraph?.():undefined;
      const redraw=this.inline!==!!host || this.control.relations!==relations;
      this.inline=!!host;
      this.control.relations=relations;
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
      if (!graph?.nodes) this.control.info.append(button(this.t('打开函数源码','Open function source'),()=>this.reveal(fn)));
      return restored;
    }
    receive_control(message) {
      const current=this.control_request;
      if (!current || ['revision','id','request'].some(k=>current[k]!==message[k])) return;
      const fn=this.by_id.get(message.id);
      if (!fn) return;
      this.charts.set(fn.id,message.graph);
      const restored=this.draw_control(message.graph,fn);
      if (this.pendingStep?.request===current && this.control.data) {
        this.restoringStep=true;
        try {this.pendingStep.restore();} finally {this.restoringStep=false;this.pendingStep=undefined;}
      } else if (!restored || this.focus!==this.focusAtRequest) this.follow_statement();
    }
    bookmark() {
      const fn=this.by_id.get(this.selected);
      if (!fn || !this.inline && this.graph.root.hidden || this.root.hidden) return;
      if ((this.inline || this.mode==='flow') && this.control.data) {this.control.bookmark();return;}
      if (this.inline) {
        const owner=this.key(fn);
        this.navigation.visit(JSON.stringify(['application-path',owner]),()=>{
          const target=this.by_key.get(owner);
          return target?this.activatePath?.(target):false;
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
      this.selected=id;
      if (navigate) {this.focus=undefined;this.search.value='';this.onChoose?.(fn);this.reveal(fn);}
      this.graph.follow(undefined);this.draw_picker(true);this.graph.set_owner(fn);this.request_control();
      if (navigate) this.bookmark();
    }
    draw_picker(follow=false) {
      const query=this.search.value.trim().toLowerCase(),matches=this.model.functions.filter(fn=>fn.name.toLowerCase().includes(query));
      const position=follow?matches.findIndex(fn=>fn.id===this.selected):-1;
      if (position>=0) this.picker_start=Math.floor(position/picker_page)*picker_page;
      if (this.picker_start>=matches.length) this.picker_start=0;
      const option=(value,label)=>{const item=el('option','',label);item.value=String(value);return item;};
      const end=this.picker_start+picker_page;
      const page=matches.slice(this.picker_start,end).map(fn=>option(fn.id,this.label(fn)));
      if (this.picker_start) page.unshift(option('previous',this.t('上一页函数','Previous functions')));
      if (end<matches.length) page.push(option('next',this.t('下一页函数','Next functions')));
      const visible=page.some(item=>item.value===String(this.selected));
      if (!visible && matches.length) {
        const prompt=option('',this.t('选择匹配的函数…','Choose a matching function…'));prompt.disabled=true;page.unshift(prompt);
      }
      this.functions.replaceChildren(...page);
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

    focus_file(uri,line,column) {
      const moved=!this.focus || this.focus.uri!==uri || this.focus.line!==line || this.focus.column!==column;
      if (moved) this.focus={uri,line,column};
      if (!this.model) return;
      if (this.inline || this.mode==='flow' && !this.graph.root.hidden && !this.root.hidden) {
        const match=this.model.functions.find(fn=>fn.uri===uri && fn.line<=line && line<=fn.end);
        if (match && match.id!==this.selected) this.choose(match.id);
        if (moved) this.follow_statement();
        return;
      }
      const visible=this.graph.site_at(uri,line,column);
      if (visible) {this.graph.follow(visible);return;}
      const matches=this.model.functions.filter(fn=>fn.uri===uri && fn.line<=line && line<=fn.end);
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
      const candidates=[...this.control.data.nodes.values()].filter(n=>Number.isInteger(n.row.step) && n.row.uri===uri && n.row.line===line);
      const nearest=candidates.filter(n=>n.row.column<=column).sort((a,b)=>b.row.column-a.row.column)[0];
      const node=nearest || (candidates.length===1 && candidates[0]);
      if (node && this.control.selected!==node.key) this.control.select(node.key,true,false);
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
      if (message.status!=='ready') {
        const messages={restricted:this.t('请信任工作区后读取工程源码。','Trust the workspace to index project sources.'),
          error:this.t('无法读取工程源码，请点击“静态统一解析”重试。','Could not read the project sources. Choose Analyze application to retry.'),
          stale:this.t('源码已变化，请点击“静态统一解析”更新索引。','Source changed. Choose Analyze application to update the index.')};
        this.status.textContent=messages[message.status] || this.t('正在读取工程源码…','Reading project sources…');
        this.status.removeAttribute('title');
        if (old) this.restoreKey=this.key(old);
        this.model=undefined;this.selected=undefined;this.by_id.clear();this.by_key?.clear();
        this.graph.set_model([]);this.graph.set_owner(undefined);this.show_mode();
        this.search.disabled=true;this.functions.disabled=true;this.functions.replaceChildren();this.filterState.hidden=true;
        this.charts.clear();this.pendingStep=undefined;this.control_request=undefined;this.control.clear(this.status.textContent);return;
      }
      const selection=this.graph.selection;
      if (message.revision!==this.model?.revision) this.charts.clear();
      this.model=message;this.by_id=new Map(message.functions.map(fn=>[fn.id,fn]));
      this.object_uses=new Map();
      for (const item of message.trackedObjects || []) for (const use of item.uses) if (use.owner!==undefined) {
        if (!this.object_uses.has(use.owner)) this.object_uses.set(use.owner,[]);
        this.object_uses.get(use.owner).push([use,item]);
      }
      this.by_key=new Map(message.functions.map(fn=>[this.key(fn),fn]));
      const previous=this.by_key.get(old?this.key(old):this.restoreKey);
      this.restoreKey=undefined;this.search.disabled=!message.functions.length;this.show_mode();
      this.selected=(previous || message.functions.find(fn=>fn.name==='main') || message.functions[0])?.id;
      this.report_status(message);this.draw_picker(Boolean(previous));this.graph.set_model(message.functions);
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
