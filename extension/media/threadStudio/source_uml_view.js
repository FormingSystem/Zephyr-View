'use strict';

/** Both diagrams use the Studio camera, source inspector, selection and navigation history. */
globalThis.ZephyrSourceUmlView=(()=>{
  const {el,button}=ThreadStudioUI;
  class source_uml_view {
    constructor({t,overview,history,activate,save,onKind,locate}) {
      Object.assign(this,{t,overview,history,activate,save,onKind,locate});
      this.kind='activity';this.canvases=new Map();
      const toggle=kind=>{this.set_kind(kind);onKind();};
      this.activity=button(t('函数活动图','Function activity'),()=>toggle('activity'));
      this.communication=button(t('应用通信图','Application communication'),()=>toggle('communication'));
      this.export=button(t('保存为 PlantUML…','Save as PlantUML…'),()=>this.export_design());
      this.export.disabled=true;
      const tools=el('nav','function-modes source-uml-tools',this.activity,this.communication,this.export);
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
    canvas() {
      const kind=this.kind;
      if (this.canvases.has(kind)) return this.canvases.get(kind);
      const canvas=ZephyrProjectPanorama.mount({t:this.t,flow:kind==='activity',projection:true,history:this.history,
        activate:()=>this.activate(kind),reveal:row=>this.reveal(row),locateInProject:item=>this.locate(kind,item),
        edgeCaption:kind==='communication'?(pair,action)=>{
          const name=pair.kind==='io'?pair.links[0].row.name:action;
          return pair.links.length===1?name:action+' × '+pair.links.length;
        }:undefined,
        details:kind==='communication'?(fn,mode)=>{
          if (mode==='flow') {this.overview.choose(fn.id);this.activate('activity');}
          else {this.overview.activate?.();this.overview.open_function(fn.id,mode);}
        }:undefined});
      if (canvas.locateSymbol) canvas.locateSymbol.hidden=true;
      canvas.viewport.setAttribute('aria-label',kind==='activity'?this.t('函数 UML 活动图','Function UML activity diagram'):
        this.t('应用 UML 通信图','Application UML communication diagram'));
      canvas.root.classList.add('uml-'+kind);
      this.root.append(canvas.root);this.canvases.set(kind,canvas);return canvas;
    }
    reveal(row) {
      const model=this.overview.model;
      if (!model) return;
      if (Number.isInteger(row.step)) this.overview.send('flowLocation',{revision:model.revision,id:row.id,step:row.step});
      else this.overview.reveal(row);
    }
    sync() {
      if (this.root.hidden) return;
      const {overview,kind,t}=this,model=overview.model,canvas=this.canvas();
      const fn=kind==='activity'?overview.by_id.get(overview.selected):undefined;
      if (fn) overview.request_control();
      const graph=fn && overview.charts.get(fn.id);
      if (canvas.index===model && canvas.owner===fn && canvas.graph===graph && canvas.initialized) {
        if (canvas.needsCenter && canvas.selected!==undefined) canvas.center(canvas.selected);
        this.export.disabled=this.saving || !canvas.data?.nodes.size;return;
      }
      Object.assign(canvas,{index:model,owner:fn,graph,initialized:true});
      const diagram=model && (kind==='activity'?(fn && graph && ZephyrSourceUml.activity(fn,graph,t)):ZephyrSourceUml.communication(model,t));
      if (diagram?.nodes.size) {
        const context=JSON.stringify([kind,model.applicationUri,fn?.uri,fn?.name,fn?.line]);
        canvas.show_projection(diagram,diagram.entry ?? diagram.nodes.keys().next().value,context,diagram.title);
      } else {
        let reason=t('正在读取工程索引…','Reading project index…');
        if (model) {
          if (kind==='communication') reason=t('当前应用没有可显示的通信关系。','No communication relationships in this application.');
          else if (!fn) reason=t('未识别到函数。','No indexed functions.');
          else if (!graph) reason=t('正在读取函数流程…','Reading control flow…');
          else if (graph.issue==='conditional') reason=t('此函数含尚未确定的编译分支。','This function contains unresolved preprocessor branches.');
          else reason=t('此函数尚无法生成可靠的活动图。','A reliable activity diagram is unavailable for this function.');
        }
        canvas.clear(reason);
        if (fn && graph) canvas.info.append(button(t('打开函数源码','Open function source'),()=>overview.reveal(fn)));
      }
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
