'use strict';

/** The matrix keeps both directions legible even when every subsystem depends on its peers. */
globalThis.ZephyrPanoramaModules=class {
  constructor(panel) {
    const {el,button}=ThreadStudioUI;
    this.panel=panel;this.t=panel.t;
    this.mode='flat';
    this.up=button(this.t('模块概览','Module overview'),()=>this.overview(true),'pan-up');
    this.all=button(this.t('符号全图','All symbols'),()=>{
      this.mode='flat';panel.data=this.full;this.setTools();panel.arrange();
      panel.focus_file(panel.uri || this.full.nodes.get(panel.main)?.file.uri,panel.line,0,true);
    },'pan-up');
    this.picker=el('select','pan-member-picker');
    this.picker.setAttribute('aria-label',this.t('模块中的符号','Symbols in module'));
    this.picker.onchange=()=>this.focus(this.choices[this.picker.selectedIndex].key);
    this.path=el('strong','pan-breadcrumb');
    this.toolbar=el('div','pan-module-tools',this.up,this.path,this.picker,this.all);
    panel.viewport.before(this.toolbar);
  }
  prepare(model,full,functionCount) {
    if (this.app!==model.applicationUri) {this.mode='flat';this.choice=this.anchor=undefined;}
    this.full=full;this.app=model.applicationUri;this.functionCount=functionCount;
    if (this.mode==='flat' && functionCount>50) this.mode='overview';
    this.ready=true;this.refresh();
  }
  refresh() {
    this.index=ZephyrPanoramaModel.modules(this.full.semantic || this.full,this.app,this.t,this.panel.overlay.checked);
  }
  setTools() {
    const {mode,index,panel}=this;
    this.toolbar.hidden=!this.ready;this.picker.hidden=mode!=='local';
    this.up.hidden=mode==='overview';this.path.hidden=mode==='flat';
    this.all.hidden=mode==='flat' || this.functionCount>50;
    this.path.textContent=mode==='local'?index.buckets.get(index.owner.get(this.anchor))?.name:this.t('模块依赖矩阵','Module dependency matrix');
    panel.root.classList.toggle('pan-matrix-mode',mode==='overview');
    const legend=panel.root.querySelector('.pan-legend');if (legend) legend.hidden=mode==='overview';
  }
  overview(remember,choice=this.choice) {
    const {panel,index}=this;
    this.mode='overview';panel.selected=panel.edge=undefined;panel.data=this.full;
    this.choice=index.buckets.has(choice) || index.cells.has(choice)?choice:undefined;
    this.setTools();this.draw();this.inspect();
    this.fitOnOpen();
    if (remember) this.bookmark();
  }
  fitOnOpen() {
    const {panel}=this,cam=panel.camera,port=panel.viewport;
    cam.fitted=true;cam.fit();
    if (port.clientWidth && cam.scale<.84) {
      cam.scale=.84;cam.x=6;cam.y=6;cam.fitted=false;cam.apply();
    }
  }
  adapt() {
    const width=this.panel.viewport.clientWidth;if (!width || this.mode!=='overview') return;
    if (this.compact!==(width<840)) {this.draw();this.fitOnOpen();}
  }
  bookmark() {
    const {panel,choice,app}=this,scope=panel.scope;
    panel.history?.visit(JSON.stringify(['panorama-modules',app,scope,choice]),()=>{
      if (!this.ready || app!==this.app) return false;
      if (scope!==panel.scope) panel.set_scope(scope,false);
      if (choice && !this.index.buckets.has(choice) && !this.index.cells.has(choice)) return false;
      panel.activate?.();this.overview(false,choice);return true;
    });
  }
  choose(id,remember=true) {
    this.choice=id;
    for (const b of this.table.querySelectorAll('[data-choice]')) b.setAttribute('aria-pressed',String(b.dataset.choice===id));
    this.inspect();if (remember) this.bookmark();
  }
  draw() {
    const {el,button}=ThreadStudioUI,{panel,index,t}=this;
    panel.closeTip();panel.scene.replaceChildren();panel.cards=new Map();panel.paths=new Map();
    const table=this.table=el('table','pan-matrix');
    table.setAttribute('aria-label',t('模块依赖矩阵，行是发起方，列是目标','Module dependencies, source in rows and target in columns'));
    const corner=el('th','pan-axis',el('span','',t('发起方 ↓','Source ↓')),el('span','',t('目标 →','Target →')));
    const header=el('tr','',corner),head=el('thead','',header),body=el('tbody');table.append(head,body);
    this.compact=panel.viewport.clientWidth>0 && panel.viewport.clientWidth<840;
    const groups=index.ordered,total=groups.length,cellWidth=this.compact?56:80,rowHeight=this.compact?44:48,axisWidth=this.compact?114:160;
    const attach=(b,id,tip)=>{
      b.dataset.choice=id;b.dataset.tip=tip;b.setAttribute('aria-label',tip);b.setAttribute('aria-pressed',String(this.choice===id));
    };
    for (const group of groups) {
      const th=el('th','',group.short);th.scope='col';th.title=group.name;header.append(th);
    }
    for (const group of groups) {
      const meta=this.countLabel(group),short=group.id==='ref'?t(group.members.length+' 个引用',group.members.length+' references'):
        group.librarySites && !group.functions?t(group.librarySites+' 处库调用',group.librarySites+' library calls'):t(group.functions+' 个函数',group.functions+' functions');
      const label=button(el('span','',el('strong','',group.name),el('small','',short)),()=>this.choose(group.id),'pan-node module');
      attach(label,group.id,group.name+' · '+meta);
      label.ondblclick=()=>this.openGroup(group);
      ZephyrProjectDiagram.actions(label,()=>[[t('查看模块','Explore module'),()=>this.openGroup(group)],[t('查看详情','Show details'),()=>this.choose(group.id)]]);
      const th=el('th','',label);th.scope='row';const row=el('tr','',th);body.append(row);
      for (const dest of groups) {
        const cell=index.cells.get(group.id+'>'+dest.id),diagonal=group===dest;
        const td=el('td',diagonal?'pan-internal':'');row.append(td);
        if (!cell) {td.append(el('span','pan-zero','—'));continue;}
        const count=cell.links.length,tip=group.name+' → '+dest.name+' · '+this.evidenceCount(count);
        const b=button(String(count),()=>this.choose(cell.id),'pan-count');attach(b,cell.id,tip);
        b.dataset.level=count<=3?'1':count<=24?'2':'3';td.append(b);
        ZephyrProjectDiagram.actions(b,()=>[[t('查看关系证据','Show relationship evidence'),()=>this.choose(cell.id)],
          [t('查看发起模块','Explore source module'),()=>this.openGroup(group)],[t('查看目标模块','Explore target module'),()=>this.openGroup(dest)]]);
      }
    }
    const w=axisWidth+total*cellWidth,h=(total+1)*rowHeight;
    corner.style.width=(axisWidth-6)+'px';
    table.style.width=w+'px';table.style.setProperty('--pan-matrix-row',rowHeight+'px');
    panel.scene.append(table);panel.layout={w:(table.offsetWidth || w)+32,h:(table.offsetHeight || h)+32,positions:new Map(),pairs:new Map(),adjacent:new Map()};
    panel.needsCenter=false;
  }
  evidenceCount(n) {return this.t(n+' 条关系证据',n+' relationship site'+(n===1?'':'s'));}
  countLabel(group) {
    if (group.id==='ref') return this.t(group.members.length+' 个引用目标',group.members.length+' references');
    const others=group.members.length-group.functions-group.librarySites;
    return [group.functions && this.t(group.functions+' 个函数',group.functions+' functions'),
      group.librarySites && this.t(group.librarySites+' 处已链接库调用',group.librarySites+' linked library calls'),
      others && this.t(others+' 个其他符号',others+' other symbols')].filter(Boolean).join(' · ');
  }
  inspect() {
    const {el,button}=ThreadStudioUI,{panel,index,choice,t}=this,info=panel.info;
    info.replaceChildren();
    const group=index.buckets.get(choice),cell=index.cells.get(choice);
    if (group) {
      info.append(el('div','pan-selection',el('strong','',group.name),el('span','',this.countLabel(group)),
        el('small','',t('组内关系 ','Internal sites ')+group.internal),button(t('查看模块','Explore module'),()=>this.openGroup(group))));
    } else if (cell) {
      const from=index.buckets.get(cell.from),to=index.buckets.get(cell.to);
      info.append(el('div','pan-selection',el('strong','',from.name+' → '+to.name),el('small','',this.evidenceCount(cell.links.length))));
      let offset=0;
      const more=button(t('显示更多位置','More locations'),append);
      const full=this.full,focus=node=>this.focus(node.key);
      const limit=20;
      function append() {
        more.remove();
        for (const link of cell.links.slice(offset,offset+limit)) {
          const src=full.nodes.get(link.from),dst=full.nodes.get(link.to),site=link.row;
          const detail=typeof site.args==='string'?(site.name===dst.name?'':site.name)+'('+site.args+')':link.detail;
          const where=site.path+' · L'+site.line+(Number.isInteger(site.column)?':'+(site.column+1):'');
          info.append(el('div','pan-link',button(src.name,()=>focus(src)),el('span','','→'),button(dst.name,()=>focus(dst)),
            el('code','pan-site-expression',detail),ZephyrProjectDiagram.guard_badges(site,t),button(where,()=>panel.reveal(site))));
        }
        offset+=limit;if (offset<cell.links.length) info.append(more);
      }
      append();
    } else {
      info.append(el('small','pan-matrix-hint',t('选择模块查看符号，选择数字查看关系的源码位置。','Select a module for symbols or a count for its source locations.')));
    }
  }
  openGroup(group) {
    const n=group.members.find(n=>n.key===this.panel.main) || group.members.find(n=>n.kind==='fn') || group.members[0];
    this.focus(n.key);
  }
  section(n) {
    const t=this.t,p=n.file.path.replaceAll('\\','/').toLowerCase();
    if (n.kind!=='fn') return this.panel.kind(n);
    if (this.index.owner.get(n.key)==='kernel') {
      const stem=p.split('/').at(-1).split('.')[0];
      if (/^(?:sched|thread|idle|priority|timeslicing|smp|swap)/.test(stem)) return t('线程与调度','Threads and scheduling');
      if (/^(?:sem|mutex|condvar|futex|wait|poll|event|queue|msg_q|stack|pipe|mailbox|work|fifo|lifo)/.test(stem)) return t('同步与通信','Synchronization and IPC');
      if (/^(?:mem|heap|slab|mempool)/.test(stem)) return t('内存管理','Memory management');
      if (/^(?:clock|time|tick)/.test(stem)) return t('时钟与定时器','Clocks and timers');
      return t('内核基础','Kernel core');
    }
    const unit=/^(?:include\/zephyr\/)?(?:drivers|lib|arch|subsys|soc|boards)\/([^/.]+)\//.exec(p);
    return unit?.[1] || this.panel.kind(n);
  }
  memberPicker(bucket,key) {
    const {el}=ThreadStudioUI;
    if (this.shownBucket!==bucket) {
      this.shownBucket=bucket;this.choices=[];const sections=new Map();
      for (const n of bucket.members) {
        const name=this.section(n);if (!sections.has(name)) sections.set(name,[]);
        sections.get(name).push(n);
      }
      const opts=[];
      for (const [name,members] of [...sections].sort(([a],[b])=>a.localeCompare(b))) {
        const group=el('optgroup');group.label=name+' · '+members.length;opts.push(group);
        const names=new Set(),duplicates=new Set();
        for (const n of members) {if (names.has(n.name)) duplicates.add(n.name);names.add(n.name);}
        for (const n of members.sort((a,b)=>a.name.localeCompare(b.name))) {
          const where=n.row.path+' L'+n.row.line;
          const option=el('option','',n.name+(duplicates.has(n.name)?' · '+where:''));option.title=where;
          group.append(option);this.choices.push(n);
        }
      }
      this.picker.replaceChildren(...opts);
    }
    this.picker.selectedIndex=this.choices.findIndex(n=>n.key===key);
  }
  /** Show all incoming and outgoing sites of one symbol; following a peer crosses module boundaries. */
  focus(key,remember=true) {
    const {panel,full}=this;if (!full.nodes.has(key)) return;
    const owner=full.nodes.get(key).owner;
    if (!this.index.owner.has(key) && owner!==undefined) {
      this.focus(owner,false);
      if (panel.data.nodes.has(key)) panel.select(key,true,remember);
      return;
    }
    if (!this.index.owner.has(key)) {panel.overlay.checked=true;this.refresh();}
    const bucket=this.index.buckets.get(this.index.owner.get(key));if (!bucket) return;
    this.mode='local';this.anchor=key;this.choice=bucket.id;
    const nodes=new Map([[key,full.nodes.get(key)]]),edges=new Set(this.index.incident.get(key));
    const routes=full.nodes.get(key).kind==='irq'?full.handoffs(key):[];
    for (const route of routes) for (let i=1;i<route.length;i++) {
      const a=route[i-1],b=route[i];
      for (const e of this.index.incident.get(a) || []) if (e.to===b || e.from===b) edges.add(e);
    }
    for (const link of edges) {nodes.set(link.from,full.nodes.get(link.from));nodes.set(link.to,full.nodes.get(link.to));}
    panel.data=ZephyrPanoramaModel.conditional_paths({...(full.semantic || full),nodes,edges:[...edges]},this.t);
    panel.selected=key;panel.edge=undefined;
    this.memberPicker(bucket,key);this.setTools();panel.arrange();panel.center(key);
    if (remember) panel.bookmark();
  }
};
