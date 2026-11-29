'use strict';

globalThis.ZephyrProjectConcurrency=(()=>{
  const {el,button,select,icon}=ThreadStudioUI;
  const declaration_key=(uri,line,name)=>JSON.stringify([uri,line,name]);

  /** Follow only uniquely resolved direct calls. A reachable site is a source candidate for an entry. */
  function entry_paths(entries,functions) {
    const memo=new Map(),roots=new Map(),callers=new Map();
    for (const entry of entries) {
      if (entry.conditional || entry.targets.length!==1) continue;
      const id=entry.targets[0];
      if (!roots.has(id)) roots.set(id,[]);
      roots.get(id).push(entry);
    }
    for (const fn of functions.values()) {
      if (fn.conditional) continue;
      for (const call of fn.calls) {
        if (call.direction!=='call' || call.conditional || call.targets?.length!==1) continue;
        const id=call.targets[0];
        if (!callers.has(id)) callers.set(id,new Set());
        callers.get(id).add(fn.id);
      }
    }
    return function find(id) {
      if (memo.has(id)) return memo.get(id);
      const pending=[id],visited=new Set(),starts=[];
      while (pending.length) {
        const next=pending.pop(),fn=functions.get(next);
        if (visited.has(next) || !fn || fn.conditional) continue;
        visited.add(next);
        for (const entry of roots.get(next) || []) starts.push(entry);
        for (const caller of callers.get(next) || []) if (!visited.has(caller)) pending.push(caller);
      }
      memo.set(id,starts);
      return starts;
    };
  }

  function collect(model) {
    const objects=new Map(),diagnostics=[],lines=new Map(),object_keys=new Map();
    const owners=entry_paths(model.entries,new Map(model.functions.map(fn=>[fn.id,fn])));
    function record_line(row,key) {
      const line=JSON.stringify([row.uri,row.line]);
      if (!lines.has(line)) lines.set(line,[]);
      lines.get(line).push({key,column:row.column});
    }
    for (const decl of model.objects || []) {
      const key=declaration_key(decl.uri,decl.line,decl.name);
      objects.set(key,{key,name:decl.name,kind:decl.kind,decl,sites:[]});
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
      objects.get(key).sites.push({call,fn,direction});
      record_line(call,key);
    }
    return {objects,diagnostics,owners,lines};
  }

  class project_concurrency {
    constructor({t,send,onReport}) {
      this.t=t;this.send=send;
      this.root=el('section','project-concurrency');
      this.status=el('p','concurrency-status',t('正在读取应用源码…','Reading application sources…'));
      this.status.setAttribute('role','status');
      this.entries=el('div','concurrency-entries');this.objects=el('section','concurrency-objects');
      this.diagram=el('div','concurrency-diagram');this.diagnostics=el('section','concurrency-diagnostics');
      this.report=onReport && button(t('打开完整并发报告','Open full concurrency report'),onReport,'concurrency-report');
      this.interrupts=el('section','concurrency-irqs');
      this.root.append(this.status,this.interrupts,this.entries,this.objects,this.diagnostics);
      if (this.report) this.root.append(this.report);
      this.source_nodes=new Map();
    }

    source(row,label,style) {
      const node=button(label,()=>this.send('reveal',{revision:this.model.revision,id:row.id}),style);
      node.title=row.path+' · L'+row.line;
      this.source_nodes.set(node,row);
      return node;
    }

    update(model) {
      this.source_nodes.clear();this.model=model;
      this.entries.replaceChildren();this.objects.replaceChildren();this.diagnostics.replaceChildren();this.interrupts.replaceChildren();
      if (model.status!=='ready') {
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
      this.selected=this.data.objects.has(previous)?previous:this.data.objects.keys().next().value;
      this.draw_status();this.draw_interrupts();this.draw_entries();this.draw_objects();this.draw_diagnostics();this.highlight();
    }

    draw_interrupts() {
      const {t}=this,{bindings=[],devices=[],shared}=this.model.interrupts || {};
      if (!bindings.length && !devices.length) return;
      const by_id=new Map(this.model.functions.map(fn=>[fn.id,fn]));
      this.interrupts.append(el('h3','',t('中断绑定','Interrupt bindings')));
      for (const irq of bindings) {
        const endpoint=irq.targets.length===1?by_id.get(irq.targets[0]):undefined;
        const row=el('div','irq-binding',this.source(irq,'IRQ '+(irq.vector ?? irq.number),'concurrency-location'),
          el('span','','→'),endpoint?this.source(endpoint,endpoint.name,'concurrency-location'):el('code','',irq.expression),
          el('small','',irq.api+' · '+t('优先级 ','Priority ')+irq.priority));
        if (irq.conditional) row.append(el('small','',t('条件编译','Conditional')));
        if (irq.peers.length) row.append(el('small','irq-overlap',shared?t('同号注册 · 已启用共享中断','Repeated IRQ · sharing enabled'):t('同号注册 · 核对冲突','Repeated IRQ · check for a conflict')));
        this.interrupts.append(row);
      }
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
      this.entries.append(el('h3','',t('线程与入口','Threads and entries')));
      const rows=el('div','concurrency-entry-list');
      for (const entry of model.entries) {
        const title=entry.name===entry.target?entry.name:entry.name+' → '+entry.target;
        const node=this.source(entry,el('span','',icon('thread'),title),'concurrency-entry');
        node.title=entry.api+' · '+node.title;
        if (entry.conditional) node.append(el('small','',t('条件编译','Conditional')));
        rows.append(node);
      }
      if (rows.childElementCount) this.entries.append(rows);
      if (model.entries.every(item=>item.api==='main') && !this.data.objects.size) {
        this.entries.append(el('p','concurrency-note',t('已扫描的源码中未识别到额外线程注册或并发对象。',
          'No additional thread registration or concurrency object was identified in the indexed sources.')));
      }
    }

    draw_objects() {
      const {t}=this,objects=[...this.data.objects.values()];
      if (!objects.length) return;
      const label=t('并发对象','Concurrency object');
      const options=objects.map(obj=>{
        const source=obj.decl || obj.sites[0].call;
        return [obj.key,obj.name+' · '+source.path+' L'+source.line];
      });
      this.picker=select(label,options,this.selected,key=>{this.selected=key;this.draw_diagram();this.highlight();});
      this.objects.append(el('label','concurrency-select',el('strong','',label),this.picker),this.diagram,
        el('p','concurrency-note',t('跨文件对象通过可见声明和唯一定义连接。入口沿直接调用追踪，实际调度顺序可在调试时核对。',
          'Cross-file objects link through visible declarations and unique definitions. Entry paths follow direct calls. Verify scheduling in the debugger.')));
      this.draw_diagram();
    }

    operation(site) {
      const {t}=this,{call,fn}=site,entries=this.data.owners(fn.id);
      const operation=this.source(call,el('code','',call.name),'concurrency-operation');
      operation.append(el('small','','L'+call.line));
      const path=entries.filter(entry=>entry.name!==fn.name).map(entry=>entry.name);
      const card=el('div','concurrency-site',el('strong','concurrency-owner',fn.name),operation);
      if (path.length) card.append(el('small','concurrency-path',t('入口','Entry')+' · '+path.join(', ')));
      if (call.conditional) card.append(el('small','concurrency-note',t('条件编译','Conditional')));
      return card;
    }

    draw_diagram() {
      const {t}=this,obj=this.data.objects.get(this.selected);
      for (const node of this.source_nodes.keys()) if (this.diagram.contains(node)) this.source_nodes.delete(node);
      this.diagram.replaceChildren();
      if (!obj) return;
      const mutex=obj.sites.some(site=>/^k_mutex_/.test(site.call.name)),sem=obj.sites.some(site=>/^k_sem_/.test(site.call.name));
      const name=obj.decl?this.source(obj.decl,obj.name,'concurrency-object-name'):el('strong','concurrency-object-name',obj.name);
      const center=el('div','concurrency-object',name,el('small','',obj.kind || t('声明未定位','Unresolved declaration')));
      if (obj.decl?.conditional || obj.conditional) center.append(el('small','',t('条件编译','Conditional')));
      const side=(direction,title)=>{
        const sites=obj.sites.filter(site=>site.direction===direction);
        return el('section','concurrency-side',el('h4','',title),...(sites.length?sites.map(site=>this.operation(site)):[el('span','concurrency-none','—')]));
      };
      if (obj.sites.some(site=>site.direction!=='access')) {
        const left=mutex?t('释放锁','Release'):sem?t('给出信号量','Give'):t('发出','Send');
        const right=mutex?t('获取锁','Acquire'):sem?t('获取信号量','Take'):t('读取或等待','Read or wait');
        this.diagram.append(el('div','concurrency-lanes',side('out',left),center,side('in',right)));
      } else this.diagram.append(center);
      const other=obj.sites.filter(site=>site.direction==='access');
      if (other.length) this.diagram.append(el('section','concurrency-access',el('h4','',t('其他访问','Other accesses')),...other.map(site=>this.operation(site))));
      if (!obj.sites.length) this.diagram.append(el('p','concurrency-note',t('已找到对象声明，当前索引中没有匹配的访问点。','Declaration found. No matching access site was indexed.')));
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
      const matches=this.data.lines.get(JSON.stringify([uri,line])) || [];
      const match=matches.filter(row=>row.column<=column).sort((a,b)=>b.column-a.column)[0] || matches[0];
      if (match && match.key!==this.selected) {this.selected=this.picker.value=match.key;this.draw_diagram();}
      this.highlight();
    }

    highlight() {
      for (const [node,row] of this.source_nodes) node.classList.toggle('concurrency-current',row.uri===this.cursor?.uri && row.line===this.cursor?.line);
    }
  }
  return {mount:options=>new project_concurrency(options)};
})();
