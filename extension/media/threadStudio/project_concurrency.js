'use strict';

globalThis.ZephyrProjectConcurrency=(()=>{
  const {el,button,select,icon,codeLabel}=ThreadStudioUI;
  const D=ZephyrProjectDiagram;
  const declaration_key=(uri,line,name)=>JSON.stringify([uri,line,name]);
  const location_key=(row,kind)=>JSON.stringify([kind,row.uri,row.line,row.column,row.name || row.handler]);
  const irq_name=irq=>'IRQ '+(irq.vector ?? irq.number);
  const location_label=row=>row.path+' · L'+row.line;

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
    const functions=new Map(model.functions.map(fn=>[fn.id,fn]));
    const interrupts=new Map((model.interrupts?.bindings || []).map(row=>[location_key(row,'irq'),row]));
    const owners=entry_paths([...model.entries,...interrupts.values()],functions);
    function record_line(row,key) {
      const line=JSON.stringify([row.uri,row.line]);
      if (!lines.has(line)) lines.set(line,[]);
      lines.get(line).push({key,column:row.column});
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
      objects.get(key).sites.push({call,fn,direction});
      record_line(call,key);
    }
    for (const [key,irq] of interrupts) record_line(irq,key);
    return {objects,diagnostics,owners,lines,interrupts,functions};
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
      const node=button(label,()=>this.reveal(row),style);
      node.title=row.path+' · L'+row.line;
      this.source_nodes.set(node,row);
      return node;
    }

    reveal(row) {
      if (row.trackKey) this.send('objectLocation',{revision:this.model.revision,key:row.trackKey,use:row.useIndex});
      else this.send('reveal',{revision:this.model.revision,id:row.id});
    }

    tracked_item(item) {
      const kernel=item.kernelId!==undefined && [...this.data.objects.values()].find(o=>o.decl?.id===item.kernelId);
      const key=kernel?kernel.key:'data:'+item.key;
      const object=this.data.objects.get(key) || {key,name:item.name,kind:item.kind==='global'?this.t('全局变量','Global variable'):item.kind,
        decl:{...item,trackKey:item.key},general:true,sites:[]};
      if (object.tracked) return key;
      item.uses.forEach((use,useIndex)=>{
        if (use.role==='declaration' || use.role==='definition') return;
        const fn=this.data.functions.get(use.owner);if (!fn) return;
        if (kernel && use.role==='api' && fn.calls.some(call=>call.object_id===item.kernelId && call.name===use.operation && call.line===use.line)) return;
        for (const direction of ZephyrPanoramaModel.access_lanes(use)) {
          const name=use.role==='readwrite'?(direction==='in'?this.t('读取','Read'):this.t('写入','Write')):ZephyrPanoramaModel.access_label(use,this.t);
          object.sites.push({fn,direction,call:{...use,name,useIndex,trackKey:item.key}});
        }
      });
      object.tracked=true;this.data.objects.set(key,object);
      return key;
    }

    focus_object(item) {
      if (!this.data || !item) return;
      const key=this.tracked_item(item);if (!key) return;
      this.watched.add(item.key);
      if (!this.picker || ![...this.picker.options].some(option=>option.value===key)) {
        this.selected=key;this.objects.replaceChildren();this.draw_objects();
      }
      this.choose(key);
    }

    update(model) {
      this.source_nodes.clear();this.model=model;
      this.entries.replaceChildren();this.objects.replaceChildren();this.diagnostics.replaceChildren();this.interrupts.replaceChildren();
      if (model.status!=='ready') {
        this.data=undefined;this.cards=undefined;this.diagram.replaceChildren();this.info.replaceChildren();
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
      this.draw_status();this.draw_interrupts();this.draw_entries();this.draw_objects();this.draw_diagnostics();this.highlight();
    }

    draw_interrupts() {
      const {t}=this,{bindings=[],devices=[],shared}=this.model.interrupts || {};
      if (!bindings.length && !devices.length) return;
      const by_id=new Map(this.model.functions.map(fn=>[fn.id,fn]));
      this.interrupts.append(el('h3','',t('中断绑定','Interrupt bindings')));
      for (const irq of bindings) {
        const endpoint=irq.targets.length===1?by_id.get(irq.targets[0]):undefined;
        const row=el('div','irq-binding',button(irq_name(irq),()=>this.choose(location_key(irq,'irq')),'concurrency-location'),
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

    has_item(key) {return !!(this.data?.objects.has(key) || this.data?.interrupts.has(key));}

    choose(key,remember=true) {
      if (!this.has_item(key)) return;
      if (remember && this.selected) this.bookmark();
      this.picker.value=this.selected=key;this.pinned=undefined;
      this.camera.x=this.camera.y=0;this.camera.scale=1;this.camera.fitted=false;this.camera.apply();
      this.draw_diagram();this.highlight();if (remember) this.bookmark();
    }

    bookmark() {
      const item=this.selected,pin=this.pinned;
      const {x,y,scale,fitted}=this.camera;
      this.history?.visit(JSON.stringify(['concurrency',item,pin]),()=>{
        if (!this.has_item(item)) return false;
        this.activate?.();this.choose(item,false);if (pin) this.inspect(pin,false);
        Object.assign(this.camera,{x,y,scale,fitted});
        if (fitted) this.camera.fit();else this.camera.apply();
        return true;
      });
    }

    draw_objects() {
      const {t}=this,options=[];
      for (const obj of this.data.objects.values()) {
        const row=obj.decl || obj.sites[0].call;
        options.push([obj.key,obj.name+' · '+location_label(row)]);
      }
      for (const [key,irq] of this.data.interrupts) options.push([key,irq_name(irq)+' · '+(irq.handler || irq.expression)+' · '+location_label(irq)]);
      if (!options.length) return;
      const label=this.data.interrupts.size?t('对象或中断','Object or interrupt'):t('并发对象','Concurrency object');
      this.picker=select(label,options,this.selected,key=>this.choose(key));
      const toolbar=el('div','concurrency-select',el('label','',el('strong','',label),this.picker),this.camera.controls);
      this.objects.append(toolbar,this.viewport,this.info);
      this.draw_diagram();
    }

    card(row,label,detail,style,actions=[],kind) {
      const key=location_key(row,style);
      const node=button(codeLabel('strong','',label,row.path,kind),()=>this.inspect(key),'diagram-node '+style);
      node.setAttribute('aria-pressed','false');
      if (detail) node.append(el('small','',detail));
      if (row.conditional) node.append(el('small','',this.t('条件编译','Conditional')));
      const item={key,node,row,label,detail,actions,model:this.model};
      node.dataset.tip=[label,detail,location_label(row)].filter(Boolean).join('\n');
      node.setAttribute('aria-label',node.dataset.tip);node.ondblclick=()=>this.reveal(row);
      D.actions(node,()=>[[this.t('查看详情','Show details'),()=>this.inspect(key)],...this.actions(item)]);
      this.cards.set(key,item);this.source_nodes.set(node,row);return item;
    }

    actions(item) {
      const actions=[[this.t('打开源码','Open source'),()=>this.reveal(item.row)],...item.actions];
      return actions.map(([label,act])=>[label,()=>{if (this.model===item.model) act();}]);
    }

    connect(from,to,row,kind,detail) {
      const key=JSON.stringify([from.key,to.key,location_key(row,kind)]);
      const label=D.endpoints(from.label,to.label,kind);
      const actions=[[this.t('定位起点','Go to source node'),()=>this.focus_card(from)],
        [this.t('定位终点','Go to destination node'),()=>this.focus_card(to)]];
      this.links.set(key,{key,from,to,row,kind,label,detail,actions,model:this.model});
    }

    focus_card(card) {
      const b=this.bounds(card.node);
      this.camera.center({x:b.left,y:b.top,w:b.width,h:b.height});this.inspect(card.key);
    }

    operation(site) {
      const {t}=this,{call,fn}=site;
      const roots=this.data.owners(fn.id).filter(root=>root.name!==fn.name);
      const actions=[[t('打开函数定义','Open function definition'),()=>this.reveal(fn)]];
      const names=roots.map(row=>row.name || irq_name(row));
      roots.forEach((row,i)=>actions.push([t('打开入口','Open entry')+' · '+names[i],()=>this.reveal(row)]));
      const item=this.card(call,fn.name,call.name,'concurrency-site',actions,'function');
      if (names.length) item.node.append(el('small','concurrency-path',t('入口','Entry')+' · '+names.join(', ')));
      if (names.length) item.node.dataset.tip+='\n'+t('入口','Entry')+' · '+names.join(', ');
      return item;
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
      for (const site of obj.sites) {
        const endpoint=this.operation(site),inbound=site.direction==='in';
        (inbound?receivers:senders).push(endpoint);
        this.connect(inbound?center:endpoint,inbound?endpoint:center,site.call,'io',site.call.name);
      }
      if (obj.sites.length) this.diagram.append(el('div','concurrency-lanes',this.lane(left,senders),center.node,this.lane(right,receivers)));
      else this.diagram.append(center.node,el('p','concurrency-note',t('已找到对象声明，当前索引中没有匹配的访问点。','Declaration found. No matching access site was indexed.')));
    }

    draw_irq(irq) {
      const {t}=this,fn=irq.targets.length===1 && this.data.functions.get(irq.targets[0]);
      const irq_card=this.card(irq,irq_name(irq),irq.api+' · '+t('优先级 ','Priority ')+irq.priority,'concurrency-irq',[],'macro');
      const handler=this.card(fn || irq,fn?.name || irq.expression,fn?t('中断处理函数','Interrupt handler'):t('处理函数待解析','Unresolved handler'),'concurrency-handler',[],'function');
      this.connect(irq_card,handler,irq,fn?'irq':'ref',irq.api);
      const related=[];
      for (const obj of this.data.objects.values()) for (const site of obj.sites) {
        if (site.call.conditional || !this.data.owners(site.fn.id).includes(irq)) continue;
        const action=[t('跟踪此对象','Trace this object'),()=>this.choose(obj.key)];
        const endpoint=this.card(site.call,obj.name,site.fn.name+' · '+site.call.name,'concurrency-site',[action],'object');
        related.push(endpoint);
        const read=site.direction==='in';
        this.connect(read?endpoint:handler,read?handler:endpoint,site.call,'io',site.call.name);
      }
      const registrations=[irq_card];
      for (const peer of this.data.interrupts.values()) {
        if (!irq.peers.includes(peer.id)) continue;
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
      const obj=this.data.objects.get(this.selected),irq=this.data.interrupts.get(this.selected);
      if (obj) this.draw_object(obj);else if (irq) this.draw_irq(irq);
      this.draw_wires();if (!this.inspect(this.pinned,false)) this.pinned=undefined;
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
        link.node=D.wire(this.wires,{d:this.edge_path(link,boxes,ports),key,kind,label:[label,detail,location_label(row)].join('\n'),
          selected:key===this.pinned,pick:()=>this.inspect(key)});
        link.node.classList.toggle('related',link.from.key===this.pinned || link.to.key===this.pinned);
        D.actions(link.node,()=>[[this.t('查看关系','Inspect relationship'),()=>this.inspect(key)],...this.actions(link)]);
      }
    }

    inspect(key,remember=true) {
      const item=this.cards.get(key) || this.links.get(key);
      if (!item) return false;
      if (remember && !this.pinned) this.bookmark();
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
      this.info.replaceChildren(el('strong','',item.label),el('span','',item.detail),el('small','',location_label(item.row)),
        ...this.actions(item).map(([caption,action])=>button(caption,action)));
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
      const matches=this.data.lines.get(JSON.stringify([uri,line])) || [];
      const match=matches.filter(row=>row.column<=column).sort((a,b)=>b.column-a.column)[0] || matches[0];
      if (match && match.key!==this.selected) this.choose(match.key,false);
      this.highlight();
    }

    highlight() {
      for (const [node,row] of this.source_nodes) node.classList.toggle('concurrency-current',row.uri===this.cursor?.uri && row.line===this.cursor?.line);
    }
  }
  return {mount:options=>new project_concurrency(options)};
})();
