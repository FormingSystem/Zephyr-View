'use strict';

globalThis.ZephyrProjectFlow=(()=>{
  const {el,button,toolIcon}=ThreadStudioUI;
  const picker_page=100;

  /** 工程函数与当前原生源码共享焦点。只使用宿主签发的定义和调用点句柄导航。 */
  class project_flow_view {
    constructor({t,send,onChoose}) {
      this.t=t;this.send=send;this.history=[];this.by_id=new Map();this.picker_start=0;
      this.root=el('section','project-flow');this.status=el('p','flow-status');
      this.search=el('input');this.functions=el('select');
      this.back=button(toolIcon('chevron-left'),()=>this.go_back());
      this.back.title=t('返回上个函数','Previous function');this.back.setAttribute('aria-label',this.back.title);
      this.back.disabled=true;
      this.onChoose=onChoose;
      this.search.type='search';this.search.placeholder=t('搜索函数名','Search function names');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.functions.setAttribute('aria-label',t('工程函数','Project functions'));
      this.status.setAttribute('role','status');this.status.textContent=t('正在读取工程源码…','Reading project sources…');
      this.graph=ZephyrProjectFunctionGraph.mount({t,choose:id=>this.choose(id,true),reveal:item=>this.reveal(item),
        find_definition:site=>send('definition',{revision:this.model.revision,id:site.id})});
      this.root.append(el('div','flow-tools',this.search,this.functions,this.back,button(t('刷新','Refresh'),()=>this.refresh())),
        this.status,this.graph.root);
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
    reveal(item) {this.send('reveal',{revision:this.model.revision,id:item.id});}

    choose(id,navigate=false) {
      const fn=this.by_id.get(id);
      if (!fn) return;
      if (navigate && this.selected && id!==this.selected) this.history.push(this.selected);
      this.selected=id;
      if (navigate) {this.focus=undefined;this.search.value='';this.onChoose?.(fn);this.reveal(fn);}
      this.graph.follow(undefined);this.draw_picker(true);this.graph.set_owner(fn);
    }
    go_back() {
      const previous=this.by_id.get(this.history.pop());
      if (previous) {this.choose(previous.id);this.reveal(previous);}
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
      this.functions.replaceChildren(...page);
      this.functions.value=String(this.selected);
      this.functions.disabled=!matches.length;this.back.disabled=!this.history.length;
    }

    focus_file(uri,line,column) {
      this.focus={uri,line,column};
      if (!this.model) return;
      const visible=this.graph.site_at(uri,line,column);
      if (visible) {this.graph.follow(visible);return;}
      const matches=this.model.functions.filter(fn=>fn.uri===uri && fn.line<=line && line<=fn.end);
      if (matches.length===1) {
        if (matches[0].id!==this.selected) this.choose(matches[0].id);
        // 在调用方视图中选择函数自己的调用行时，切到能显示该证据的方向。
        const site=this.graph.site_at(uri,line,column,[...(this.graph.outgoing.get(this.selected)?.values() || [])]);
        if (site) {this.graph.change_direction('out');this.graph.follow(site);return;}
      }
      this.graph.follow(undefined);
    }
    report_status(model) {
      const t=this.t;
      const range=model.mode==='database'?t('编译数据库中的工程源文件','Project sources from the compilation database'):
        t('应用目录内的 C/C++ 源文件','C/C++ sources under the application');
      this.status.title=range;
      const count=model.scanned;
      const scope=model.mode!=='database'?t('应用目录','Application directory'):
        model.include_dependencies?t('应用与构建依赖','Application and build dependencies'):t('编译数据库中的应用','Application in compilation database');
      this.status.textContent=scope+' · '+t('已分析 '+count+' 个文件','Analyzed '+count+(count===1?' file':' files'))+
        (Number.isInteger(model.parsed)?' · '+t('本次解析 ','Parsed ')+model.parsed:'')+
        (Number.isInteger(model.reused)?' · '+t('复用 ','Reused ')+model.reused:'')+
        (model.skipped?' · '+t('跳过 ','Skipped ')+model.skipped:'')+
        (model.stale?' · '+t('输入未完成 ','Incomplete sources ')+model.stale:'')+
        (model.omitted?' · '+t('省略节点 ','Omitted nodes ')+model.omitted:'');
    }

    update(message) {
      if (message.status!=='ready') {
        const messages={restricted:this.t('请信任工作区后读取工程源码。','Trust the workspace to index project sources.'),
          error:this.t('无法读取工程源码，请刷新。','Could not read the project sources. Refresh to retry.'),
          stale:this.t('源码已变化，此位置需要重新索引。','Source changed. Refresh the index before navigating.')};
        this.status.textContent=messages[message.status] || '';return;
      }
      const old=this.by_id.get(this.selected),history=this.history.map(id=>this.by_id.get(id)).filter(Boolean);
      this.model=message;this.by_id=new Map(message.functions.map(fn=>[fn.id,fn]));
      const by_key=new Map(message.functions.map(fn=>[this.key(fn),fn]));
      this.history=history.map(fn=>by_key.get(this.key(fn))?.id).filter(id=>id!==undefined);
      this.selected=(old && by_key.get(this.key(old)) || message.functions.find(fn=>fn.name==='main') || message.functions[0])?.id;
      this.report_status(message);this.draw_picker();this.graph.set_model(message.functions);
      this.graph.active_site=undefined;this.graph.set_owner(this.by_id.get(this.selected));
      if (this.focus) this.focus_file(this.focus.uri,this.focus.line,this.focus.column);
    }
  }
  return {mount:options=>new project_flow_view(options)};
})();
