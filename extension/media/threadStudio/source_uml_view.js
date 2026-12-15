'use strict';

/** Both diagrams use the Studio camera, source inspector, selection and navigation history. */
globalThis.ZephyrSourceUmlView=(()=>{
  const {el,button}=ThreadStudioUI;
  const pageSize=20;
  const {location}=ZephyrSourceUml;

  class diagram_index {
    constructor(canvas,t) {
      this.canvas=canvas;this.t=t;
      this.nodes=button(canvas.flow?t('活动节点','Activity nodes'):t('参与者','Participants'),()=>this.toggle('nodes'));
      this.links=button(t('相邻关系','Connections'),()=>this.toggle('links'));
      canvas.caption.after(this.nodes,this.links);
      this.query=el('input');this.query.type='search';
      this.query.placeholder=t('搜索名称、路径或行号','Find name, path or line');
      this.query.setAttribute('aria-label',this.query.placeholder);
      this.filter=el('select');
      this.filter.setAttribute('aria-label',t('筛选图中项目','Filter diagram items'));
      this.query.oninput=this.filter.onchange=()=>this.list();
      this.status=el('small');this.status.setAttribute('role','status');
      const close=button('×',()=>this.close(),'uml-index-close');
      close.title=t('关闭列表','Close list');close.setAttribute('aria-label',close.title);
      this.results=el('div','uml-index-results');
      this.panel=el('section','uml-index',el('div','uml-index-bar',this.query,this.filter,this.status,close),this.results);
      this.panel.setAttribute('aria-label',t('图中定位','Diagram navigation'));
      this.panel.addEventListener('keydown',event=>{
        if (event.key==='Escape') {event.stopPropagation();this.close();}
      });
      canvas.viewport.before(this.panel);
      this.sync();
    }

    toggle(mode) {
      if (this.mode===mode) return this.close();
      this.mode=mode;
      this.reset();
      this.sync();
    }
    close() {
      const trigger=this.mode==='links'?this.links:this.nodes;
      this.mode=undefined;
      this.results.replaceChildren();
      this.items=undefined;
      this.sync();
      trigger.focus({preventScroll:true});
    }
    sync() {
      const {canvas}=this,layout=canvas.layout;
      if (layout!==this.layout) {
        this.layout=layout;
        this.index=this.anchor=this.items=undefined;
        this.results.replaceChildren();
      }
      const pair=layout?.pairs.get(canvas.edge);
      const anchor=pair && (pair.from===this.anchor || pair.to===this.anchor)?this.anchor:canvas.selected ?? pair?.from;
      const moved=anchor!==this.anchor;
      this.anchor=anchor;
      this.nodes.disabled=!layout?.positions.size;
      this.links.disabled=anchor===undefined;
      this.panel.hidden=!this.mode || this.nodes.disabled || this.mode==='links' && this.links.disabled;
      this.nodes.setAttribute('aria-expanded',String(this.mode==='nodes'));
      this.links.setAttribute('aria-expanded',String(this.mode==='links'));
      if (this.panel.hidden) return;
      if (!this.index || !this.items || (moved && this.mode==='links')) this.reset();
      else this.mark();
    }

    reset() {
      const {t,canvas,layout}=this;
      this.index??=ZephyrSourceUml.outline(canvas.data,layout,node=>canvas.kind(node));
      const neighbors=this.mode==='links';
      const option=(key,label)=>{const o=el('option','',label);o.value=key;return o;};
      const filters=neighbors?
        [option('',t('全部方向','All directions')),option('in',t('传入','Incoming')),option('out',t('发出','Outgoing'))]:
        [option('',t('全部类型','All types')),...[...this.index.types].map(([type,n])=>option(type,type+' · '+n))];
      this.filter.replaceChildren(...filters);
      this.query.value='';
      this.list();
    }
    list() {
      const filter=this.filter.value,q=this.query.value.trim().toLowerCase();
      const neighbors=this.mode==='links';
      const links=this.index.relations.get(this.anchor) || [];
      let rows=neighbors?links:this.index.rows;
      if (q || filter) rows=rows.filter(item=>{
        if (!neighbors) return (!filter || filter===item.type) && item.search.includes(q);
        if (filter && item.direction!==filter && item.direction!=='both') return false;
        return [item.peer.name,item.peer.row.path,location(item.peer.row)].join(' ').toLowerCase().includes(q);
      });
      this.status.textContent=String(rows.length);
      this.results.replaceChildren();
      this.results.scrollTop=0;
      this.items=new Map();
      if (neighbors && this.anchor!==undefined) {
        const target=this.canvas.data.nodes.get(this.anchor);
        const incoming=links.filter(link=>link.direction!=='out').length;
        const outgoing=links.filter(link=>link.direction!=='in').length;
        const counts=this.t('传入 '+incoming+' · 发出 '+outgoing,'Incoming '+incoming+' · Outgoing '+outgoing);
        this.results.append(el('div','uml-index-origin',el('strong','',target.name),el('small','',counts)));
      }
      if (!rows.length) this.results.append(el('small','uml-index-empty',q || filter?
        this.t('没有匹配项','No matches'):this.t('没有相邻关系','No connections')));
      const append=start=>{
        const end=Math.min(rows.length,start+pageSize);
        for (let i=start;i<end;i++) this.results.append(neighbors?this.connection(rows[i]):this.row(rows[i]));
        if (end<rows.length) {
          const more=button(this.t('显示更多','Show more')+' · '+(rows.length-end),()=>{more.remove();append(end);},'uml-index-more');
          this.results.append(more);
        }
        this.mark();
      };
      append(0);
    }
    mark() {
      const key=this.mode==='links'?this.canvas.edge:this.canvas.selected;
      for (const [id,item] of this.items) item.setAttribute('aria-pressed',String(id===key));
    }
    focus(node) {
      const {canvas}=this;
      if (canvas.flow) return canvas.select(node.key,true);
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
    connection({pair,peer,direction}) {
      const {canvas,t}=this;
      const arrow=direction==='out'?'→':direction==='in'?'←':pair.kind==='overlap'?'—':'↔';
      const jump=button(arrow+' '+peer.name,()=>this.focus(peer),'uml-index-peer');
      jump.title=[peer.name,peer.row.path,location(peer.row)].join(' · ');
      const message=pair.links.length>1?t('消息','Messages')+' × '+pair.links.length:
        pair.links[0].detail || t('查看关系','Inspect link');
      const inspect=button(message,()=>{
        const {positions}=canvas.layout;
        canvas.camera.centerPair(positions.get(this.anchor),positions.get(peer.key));
        canvas.selectEdge(pair);
        canvas.info.scrollIntoView({block:'nearest'});
      },'uml-index-link');
      inspect.title=canvas.edgeName(pair)+' · '+message;
      this.items.set(pair.key,inspect);
      return el('div','uml-index-relation uml-'+direction,jump,inspect);
    }
  }

  class source_uml_view {
    constructor({t,overview,history,activate,save,onKind,locate}) {
      Object.assign(this,{t,overview,history,activate,save,onKind,locate});
      this.kind='activity';this.canvases=new Map();
      const toggle=kind=>{this.set_kind(kind);onKind();};
      this.activity=button(t('函数活动图','Function activity'),()=>toggle('activity'));
      this.communication=button(t('应用通信图','Application communication'),()=>toggle('communication'));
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
      this.origin={model:this.overview.model,restore};this.back.hidden=false;
      this.feedback.textContent='';this.feedback.classList.remove('uml-error');
      this.pendingFocus=target;
      if (target.kind==='activity') this.overview.choose(target.id);
      this.activate(target.kind);
    }
    forget_origin() {
      this.origin=this.pendingFocus=undefined;this.back.hidden=true;
    }
    focus_target(canvas) {
      const target=this.pendingFocus;
      if (!target || !canvas.data || this.kind!==target.kind) return;
      this.pendingFocus=undefined;
      if (target.kind==='activity' && canvas.owner?.id!==target.id) return;
      let key=target.key ?? canvas.data.entry;
      if (target.site) {
        const {line,column}=target.site;
        const step=canvas.graph.nodes.find(n=>n.kind!=='start' && n.kind!=='end' &&
          (n.line<line || n.line===line && n.column<=column) &&
          (line<n.endLine || line===n.endLine && column<=n.endColumn));
        key=step?.id ?? key;
      }
      if (canvas.data.nodes.has(key)) canvas.select(key,true);
    }
    canvas() {
      const kind=this.kind;
      if (this.canvases.has(kind)) return this.canvases.get(kind);
      const history={visit:(key,restore)=>this.bookmark(kind,key,restore)};
      const canvas=ZephyrProjectPanorama.mount({t:this.t,flow:kind==='activity',projection:true,history,
        activate:()=>this.activate(kind),reveal:(row,preserveFocus)=>this.reveal(row,preserveFocus),locateInProject:item=>this.locate(kind,item),
        edgeCaption:kind==='communication'?(pair,action,count)=>{
          if (count) return count;
          if (pair.kind==='call') return false;
          return pair.kind==='io'?pair.links[0].row.name:action;
        }:undefined,
        details:kind==='communication'?(fn,mode)=>{
          if (mode==='flow') {this.overview.choose(fn.id);this.activate('activity');}
          else {this.overview.activate?.();this.overview.open_function(fn.id,mode);}
        }:undefined});
      if (canvas.locateSymbol) canvas.locateSymbol.hidden=true;
      const navigator=new diagram_index(canvas,this.t);
      canvas.selectionInspector=()=>{navigator.sync();};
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
      this.history.visit(key,()=>{
        if (!overview.model || overview.model.applicationUri!==application) return false;
        if (owner) {
          const target=overview.by_key.get(owner);if (!target) return false;
          overview.choose(target.id);
        }
        this.activate(kind);
        return restore();
      });
    }
    reveal(row,preserveFocus=false) {
      const model=this.overview.model;
      if (!model) return;
      if (Number.isInteger(row.step)) this.overview.send('flowLocation',{revision:model.revision,id:row.id,step:row.step,...(preserveFocus && {preserveFocus:true})});
      else this.overview.reveal(row);
    }
    sync() {
      if (this.origin && this.origin.model!==this.overview.model) this.forget_origin();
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
