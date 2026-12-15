'use strict';

globalThis.ZephyrProjectObjectTrace=(()=>{
  const {el,button,select}=ThreadStudioUI;
  const roles={definition:['定义','Definition'],declaration:['声明','Declaration'],read:['读取','Read'],write:['写入','Write'],
    readwrite:['读写','Read/write'],address:['取址','Address taken'],reference:['引用','Reference'],api:['接口调用','API call']};
  const role=(t,key)=>t(...(roles[key] || [key,key]));
  const where=row=>row.path+' · L'+row.line+':'+(row.column+1);
  const point=row=>JSON.stringify([row.uri,row.line,row.column,row.role]);
  const group_key=row=>row.owner ?? JSON.stringify([row.uri,is_access(row)?'file':'declaration']);
  const source_order=(a,b)=>a.path.localeCompare(b.path) || a.line-b.line || a.column-b.column;
  const pageSize=30;
  const is_access=use=>use.role!=='definition' && use.role!=='declaration';
  function unique_declaration(objects,previous) {
    let found;
    for (const item of objects.values()) {
      if (item.uri!==previous.uri || item.name!==previous.name || item.kind!==previous.kind || item.file_local!==previous.file_local) continue;
      if (found) return;
      found=item;
    }
    return found;
  }

  // One shortest direct call path from each known entry to each accessing function.
  // Cycles, unresolved callees and conditional registrations do not establish reachability.
  class access_paths {
    constructor(model) {
      this.functions=new Map(model.functions.map(f=>[f.id,f]));
      this.callers=new Map();
      for (const fn of model.functions) if (!fn.conditional) for (const site of fn.calls) {
        if (site.direction!=='call' || site.targets?.length!==1 || site.conditional) continue;
        const callee=site.targets[0];
        if (!this.callers.has(callee)) this.callers.set(callee,[]);
        this.callers.get(callee).push({from:fn.id,to:callee,kind:'call',row:site,detail:site.name});
      }
      this.entries=[...model.entries.map(row=>({row,kind:'task'})),...(model.interrupts?.bindings || []).map(row=>({row,kind:'irq'}))]
        .filter(({row})=>!row.conditional && row.targets?.length===1 && !this.functions.get(row.targets[0])?.conditional);
    }

    graph(item,t) {
      const nodes=new Map(),groups=new Map(),edges=[],owners=new Set(),drawnCalls=new Set();
      function add(key,kind,name,row,detail) {
        if (nodes.has(key)) return;
        if (!groups.has(row.uri)) groups.set(row.uri,{uri:row.uri,path:row.path,nodes:[]});
        const file=groups.get(row.uri),node={key,kind,name,row,detail,file};
        nodes.set(key,node);file.nodes.push(node);
      }
      const addFn=id=>{const f=this.functions.get(id);if (f) add(id,'fn',f.name,f,'');};
      const center={...item,trackedKey:item.key};
      add(item.key,item.kind==='global'?'global':'object',item.name,center,item.kind==='global'?'':item.kind);
      item.uses.forEach((use,index)=>{
        if (!is_access(use)) return;
        const loc={...use,trackedKey:item.key,use:index};
        const owner=this.functions.get(use.owner),peer=owner?.id ?? ('use:'+index);
        if (owner) {owners.add(owner.id);addFn(owner.id);}
        else add(peer,'step',use.operation || t('文件作用域访问','File-scope access'),loc,role(t,use.role));
        const detail=ZephyrPanoramaModel.access_label(use,t);
        const lane=ZephyrPanoramaModel.access_lanes(use)[0],consumes=lane==='in' && use.role!=='readwrite';
        const kind=lane==='access' || use.role==='readwrite'?use.role:(consumes?'read':'write');
        edges.push({from:consumes?item.key:peer,to:consumes?peer:item.key,kind,row:loc,detail,caption:use.role==='api'?detail:role(t,kind)});
      });
      for (const owner of owners) {
        if (this.functions.get(owner).conditional) continue;
        const next=new Map([[owner,null]]),queue=[owner];
        for (let i=0;i<queue.length;i++) for (const link of this.callers.get(queue[i]) || []) {
          if (next.has(link.from)) continue;
          next.set(link.from,link);queue.push(link.from);
        }
        const drawn=new Set();
        for (const {row,kind} of this.entries) {
          let id=row.targets[0];if (!next.has(id)) continue;
          addFn(id);
          if (row.api!=='main' && !nodes.has(row.id)) {
            const irq=kind==='irq';
            add(row.id,kind,irq?'IRQ '+(row.vector ?? row.number):row.name,row,irq?row.handler:row.api);
            edges.push({from:row.id,to:id,kind:irq?'irq':'entry',row,detail:irq?row.handler:row.api});
          }
          while (next.get(id) && !drawn.has(id)) {
            drawn.add(id);const link=next.get(id);addFn(link.to);
            if (!drawnCalls.has(link.row.id)) {edges.push(link);drawnCalls.add(link.row.id);}
            id=link.to;
          }
        }
      }
      return {nodes,groups,edges,handoffs:()=>[]};
    }
  }

  class object_trace {
    constructor({t,send,history,activate,reveal,showFunction,showPanorama,showConcurrency}) {
      Object.assign(this,{t,send,history,activate,reveal,showFunction,showPanorama,showConcurrency});
      this.request=0;this.byKey=new Map();
      this.expandedGroups=new Set();this.sitePages=new Map();
      this.root=el('section','project-object-trace');this.status=el('p','trace-status');
      this.status.setAttribute('role','status');
      this.search=new ZephyrResultList(t,t('搜索对象名或定义路径','Search object names or definition paths'),r=>this.choose(r.key));
      this.search.root.classList.add('trace-picker');
      this.results=el('div','trace-results',this.search.items,this.search.footer);
      this.search.root.replaceChildren(this.search.search,this.results);
      this.search.search.addEventListener('input',()=>this.results.hidden=false);
      this.search.search.addEventListener('focus',()=>this.results.hidden=false);
      this.search.search.addEventListener('click',()=>this.results.hidden=false);
      this.search.root.onkeydown=e=>{
        if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
        if (e.key==='Escape') {this.search.search.focus();this.results.hidden=true;}
        if (e.key==='ArrowDown' && e.target===this.search.search) {this.results.hidden=false;this.search.items.querySelector('button')?.focus();e.preventDefault();}
        if (e.key==='Enter' && e.target===this.search.search && this.search.filtered.length===1) this.choose(this.search.filtered[0].key);
      };
      this.search.root.onfocusout=e=>{if (e.relatedTarget && !this.search.root.contains(e.relatedTarget)) this.results.hidden=true;};
      this.matches=el('div','trace-candidates');this.matches.hidden=true;
      this.heading=el('div','trace-heading');this.edits=el('section','trace-rename');
      this.runtime=el('div','trace-runtime');this.runtime.hidden=true;this.runtime.setAttribute('role','status');
      this.wrappers=el('section','trace-wrappers');
      this.wrapperForm=globalThis.ZephyrTraceWrappers?.mount({root:this.wrappers,t,send,reveal,openUse:i=>this.open(i),
        onSite:site=>{
          this.currentUse=undefined;this.sites.querySelector('[aria-current=location]')?.removeAttribute('aria-current');
          const pair=[...this.graph.layout.pairs.values()].find(p=>p.links.some(link=>link.row.wrapperSite===site));
          if (pair) this.graph.selectEdge(pair,false);
        },
        changed:()=>{this.drawnItem=undefined;if (this.item && !this.root.hidden) this.draw();}});
      this.sites=el('section','trace-sites');
      this.graph=ZephyrProjectPanorama.mount({t,projection:true,activate,details:showFunction,
        history:{visit:(key,restore)=>this.remember_selection(key,restore)},reveal:row=>this.reveal_graph(row),
        edgeCaption:pair=>pair.links[0].row.trackedKey!==undefined && this.groups.has(pair.links[0].row.owner)?false:undefined,
        onPick:node=>this.pick_graph(node),selectionInspector:(info,node)=>this.inspect_access(info,node)});
      this.body=el('div','trace-body',this.heading,this.runtime,this.edits,this.graph.root,this.sites,this.wrappers);
      this.root.append(this.search.root,this.status,this.matches,this.body);
      this.results.hidden=true;this.body.hidden=true;
      this.status.textContent=t('正在读取工程对象…','Reading project objects…');
    }

    remember_selection(key,restore) {
      const selected=this.item?.key;
      if (!selected) return;
      this.history.visit(key,()=>{
        if (!this.byKey.has(selected)) return false;
        this.activate();if (this.item?.key!==selected) this.choose(selected,false);
        return restore();
      });
    }

    update(model) {
      const previous=this.readyObjects;
      this.model=model;this.paths=undefined;
      this.byKey=new Map((model.trackedObjects || []).map(o=>[o.key,o]));
      const {t}=this;
      this.search.set([...this.byKey.values()].map(o=>({key:o.key,label:o.name,detail:o.path+' · L'+o.line})));
      if (model.status!=='ready') {
        this.clear_focus();this.body.hidden=true;
        this.status.textContent=model.status==='restricted'?t('信任工作区后可跟踪对象。','Trust the workspace to trace objects.'):
          t('对象索引尚未就绪。','Object index unavailable.');
        return;
      }
      this.readyObjects=this.byKey;
      const old=this.item;
      let selected=old && this.byKey.get(old.key);
      if (!selected && old && previous && unique_declaration(previous,old)?.key===old.key)
        selected=unique_declaration(this.byKey,old);
      const moved=selected && selected.key!==old.key;
      if (this.rename && (moved || this.rename.revision!==model.revision && this.rename.phase!=='applying')) {
        this.rename.token=undefined;this.rename.phase='edit';this.rename.revision=model.revision;
        this.rename.message=t('源码已更新，请重新预览。','Source updated. Preview the rename again.');this.request++;
      }
      if (this.pendingLocation) {const at=this.pendingLocation;this.pendingLocation=undefined;this.at_location(at);return;}
      if (this.applied && this.follow_rename()) return;
      if (selected) {
        if (moved) this.currentUse=undefined;
        this.item=selected;if (!this.root.hidden) {this.draw();this.refresh_focus();}return;
      }
      this.clear_focus();this.item=undefined;this.body.hidden=true;
      this.status.textContent=this.byKey.size?t('选择对象查看定义与访问路径。','Choose an object to inspect its definition and access paths.'):
        t('当前工程索引中没有可跟踪的对象。','No trackable objects in the current project index.');
      this.results.hidden=this.root.hidden || !this.byKey.size;
    }

    show() {
      if (this.item) {this.draw();this.refresh_focus();}
      else if (this.byKey.size) this.results.hidden=false;
    }
    choose(key,record=true) {
      const item=this.byKey.get(key);
      if (!item) return false;
      this.matches.hidden=true;
      if (this.item?.key!==key) {
        this.rename=undefined;this.applied=undefined;this.filter='';this.page=0;this.currentUse=undefined;
        this.expandedGroups.clear();this.sitePages.clear();this.runtime.hidden=true;
      }
      this.item=item;this.results.hidden=true;this.search.search.value='';this.search.load(0);
      this.draw();
      if (record) {this.graph.bookmark();this.open();}
      return true;
    }
    at_location({uri,line,column}) {
      if (this.model?.status!=='ready') {this.pendingLocation={uri,line,column};return;}
      const hits=[];
      for (const o of this.byKey.values()) {
        for (const [index,row] of o.uses.entries()) {
          if (row.uri!==uri || row.line!==line || column<row.column || column>=(row.endColumn ?? row.column+(row.spelling || o.name).length)) continue;
          // A derived member's navigation anchor is the root declaration.
          if (o.rootKey && row.role==='definition') continue;
          const token=row.spelling || o.name;
          const direct=token===(o.memberPath?.at(-1) || o.name) && (!row.viaPointer || o.memberPath?.length);
          hits.push({key:o.key,index,direct});break;
        }
      }
      const choices=hits.some(hit=>hit.direct)?hits.filter(hit=>hit.direct):hits;
      if (choices.length===1) {
        const {key,index}=choices[0];
        this.choose(key,false);this.open(index,'objectFocus');
        return;
      }
      this.clear_focus();this.item=this.rename=undefined;this.request++;this.body.hidden=true;this.results.hidden=true;
      this.matches.hidden=!choices.length;
      if (!choices.length) {
        this.status.textContent=this.t('此位置没有唯一匹配的已索引对象。','No indexed object uniquely matches this location.');return;
      }
      this.status.textContent=this.t('此处匹配多个对象，选择要跟踪的定义。','Several objects match here. Choose the definition to trace.');
      const revision=this.model.revision;
      const picker=new ZephyrResultList(this.t,this.t('筛选匹配的对象','Filter matching objects'),choice=>{
        if (this.model.revision!==revision) {this.at_location({uri,line,column});return;}
        this.choose(choice.key,false);this.open(choice.index,'objectFocus');
      });
      picker.set(choices.map(hit=>({...hit,label:this.byKey.get(hit.key).name,detail:where(this.byKey.get(hit.key))})));
      this.matches.replaceChildren(picker.root);
    }
    clear_focus() {
      if (this.focused) this.send('objectTraceClear',{});
      this.focused=false;this.runtime.hidden=true;
    }
    refresh_focus() {
      if (this.model?.status!=='ready' || !this.item) return;
      const site=this.wrapperForm?.selected;
      const index=this.item.uses.findIndex(u=>point(u)===this.currentUse);
      this.focused=true;
      const location=site!==undefined?{site}:{use:index<0?undefined:index};
      this.send('objectFocus',{revision:this.model.revision,key:this.item.key,...location,trace:true});
    }
    runtime_result(msg) {
      if (this.root.hidden || !this.focused || this.item?.key!==msg.key || this.model?.revision!==msg.revision) return;
      this.runtime.hidden=msg.state==='idle';if (this.runtime.hidden) return;
      const {t}=this;
      this.runtime.replaceChildren(el('strong','',t('暂停帧','Paused frame')));
      if (msg.state!=='resolved') {
        const reasons={scope:['对象不在当前栈帧的作用域内','Object is out of scope in this frame'],
          source:['当前源码与调试位置不匹配','Current source does not match the debug location'],
          symbols:['调试符号未提供可用的对象地址','No object address available from debug symbols'],
          image:['调试镜像与当前工程不匹配','Debug image does not match the current project']};
        this.runtime.append(el('span','',t(...(reasons[msg.reason] || ['此帧中无法解析对象地址','Address unavailable in this frame']))));return;
      }
      if (msg.expression) this.runtime.append(el('code','',msg.expression));
      if (msg.address) this.runtime.append(el('span','',t('对象地址 ','Object address '),el('code','',msg.address)));
      if (msg.targetAddress) {
        const target=/^(0x0+|0)$/i.test(msg.targetAddress)?t('空指针','Null pointer'):msg.targetAddress;
        this.runtime.append(el('span','',t('指向 ','Points to '),el('code','',[target,msg.symbol].filter(Boolean).join(' · '))));
      }
    }
    reveal_graph(row) {
      if (row.wrapperSite!==undefined) {
        this.wrapperForm.jump(row.wrapperSite);
      }
      else if (row.trackedKey!==undefined) this.open(row.use);
      else this.reveal(row);
    }
    pick_graph(node) {
      if (node.links) {
        const links=node.links.slice().sort((a,b)=>source_order(a.row,b.row));
        this.reveal_graph(links[0].row);
      } else if (node.key===this.item.key) this.open();
      else if (node.kind==='fn' && this.groups.has(node.key)) {
        const rows=this.groups.get(node.key).rows;
        this.open((rows.find(({row})=>is_access(row)) || rows[0]).index,'objectLocation',false);
      }
      else this.reveal_graph(node.row);
    }
    inspect_access(info,node) {
      if (!node || !this.item) return false;
      if (node.links?.[0].row.trackedKey===this.item.key && node.links[0].row.wrapperSite===undefined) {
        const row=node.links.reduce((first,link)=>source_order(link.row,first)<0?link.row:first,node.links[0].row);
        info.append(el('div','pan-selection',el('strong','',this.graph.edgeName(node)),role(this.t,row.role)+' × '+node.links.length,
          button(this.t('打开源码','Open source'),()=>this.open(row.use))));return true;
      }
      if (node.key===this.item.key) return true;
      if (node.kind!=='fn' || !this.groups?.has(node.key)) return false;
      info.append(el('div','pan-selection',el('strong','',node.name),button(this.t('函数定义','Function definition'),()=>this.reveal(node.row)),
        button(this.t('函数流程','Function flow'),()=>this.showFunction(node.row,'flow'))));return true;
    }
    open(use,op='objectLocation',syncGraph=true) {
      this.wrapperForm?.mark(undefined);
      const index=use ?? this.item.uses.findIndex(u=>u.role==='definition');
      const row=this.item.uses[index];
      if (row) {
        this.currentUse=point(row);const key=group_key(row);
        if (this.filter && row.role!==this.filter) this.filter='';
        this.expandedGroups.add(key);
        this.draw_sites(index);
        if (syncGraph) {
          const pair=[...this.graph.layout.pairs.values()].find(p=>p.links.some(link=>link.row.trackedKey===this.item.key && link.row.use===index));
          if (pair) this.graph.selectEdge(pair,false);
          else this.graph.select(this.item.key,false,false);
        }
      }
      this.focused=true;
      this.send(op,{revision:this.model.revision,key:this.item.key,use,trace:true});
    }
    draw() {
      const {t,item}=this;if (!item || this.model?.status!=='ready') return;
      this.body.hidden=false;this.status.textContent='';
      const action=(label,fn)=>button(label,()=>{this.graph.bookmark();fn(item);});
      const types={member:t('结构体成员','Struct member'),pointer:t('指针','Pointer'),local:t('局部变量','Local variable'),global:t('全局变量','Global variable')};
      this.heading.replaceChildren(el('h2','',item.name),el('small','',[types[item.kind] || item.kind,item.type].filter(Boolean).join(' · ')),
        button(where(item),()=>this.open(), 'trace-location'),action(t('工程全景','Project panorama'),this.showPanorama),
        action(t('并发分析','Concurrency'),this.showConcurrency),
        ...(item.renameable===false?[]:[button(t('重命名…','Rename…'),()=>{if (!this.rename) this.rename={name:item.name,revision:this.model.revision,phase:'edit'};this.draw_rename();this.edits.querySelector('input')?.select();})]));
      if (item.uncertain) this.heading.append(el('small','trace-uncertain',t('待确认引用 ','Unresolved references ')+item.uncertain));
      this.paths ||= new access_paths(this.model);
      this.wrapperForm?.update(this.model,item);
      if (this.drawnItem!==item || this.drawnModel!==this.model) {
        if (this.excerptItem!==item || this.excerptRevision!==this.model.revision) {
          this.excerpts=new Map();this.excerptItem=item;this.excerptRevision=this.model.revision;
        }
        this.index_groups();const graph=this.paths.graph(item,t);this.wrapperForm?.project(graph);
        for (const {fn,rows} of this.groups.values()) {
          const node=fn && graph.nodes.get(fn.id);if (!node) continue;
          const counts=new Map();
          for (const {row} of rows) if (is_access(row)) {
            const label=role(t,row.role);counts.set(label,(counts.get(label) || 0)+1);
          }
          node.accessSummary=[...counts].map(([label,n])=>label+' '+n).join(' · ');
        }
        this.graph.show_projection(graph,item.key,'object:'+item.key,t('对象访问路径','Object access paths'));
        this.drawnItem=item;this.drawnModel=this.model;
      } else if (this.graph.needsCenter) this.graph.center(this.graph.selected ?? item.key);
      this.draw_sites();this.draw_rename();
    }

    index_groups() {
      const groups=new Map();
      this.item.uses.forEach((row,index)=>{
        const key=group_key(row);
        if (!groups.has(key)) groups.set(key,{key,fn:this.paths.functions.get(row.owner),rows:[]});
        groups.get(key).rows.push({index,row});
      });
      const ordered=[...groups.values()];
      for (const g of ordered) g.rows.sort((a,b)=>source_order(a.row,b.row));
      ordered.sort((a,b)=>Number(is_access(a.rows[0].row))-Number(is_access(b.rows[0].row)) ||
        source_order(a.fn || a.rows[0].row,b.fn || b.rows[0].row));
      this.groups=new Map(ordered.map(g=>[g.key,g]));
    }
    role_badge(key,count) {
      const badge=el('span','trace-role',role(this.t,key)+(count?' '+count:''));
      badge.dataset.role=key;return badge;
    }
    pager(page,pages,turn) {
      const {t}=this,back=button(t('上一页','Previous'),()=>turn(-1)),next=button(t('下一页','Next'),()=>turn(1));
      back.disabled=page===0;next.disabled=page>=pages-1;
      return el('nav','trace-pages',back,el('small','',(page+1)+' / '+pages),next);
    }
    group_view(group,rows,requested) {
      const {t}=this,{key,fn}=group;
      const open=this.expandedGroups.has(key),name=fn?.name || (is_access(rows[0].row)?t('文件作用域','File scope'):t('声明与定义','Declarations'));
      const counts=new Map();for (const {row} of rows) counts.set(row.role,(counts.get(row.role) || 0)+1);
      const toggle=button(el('span','trace-group-title',el('span','trace-disclosure',open?'▾':'▸'),el('strong','',name),
        ...[...counts].map(([key,total])=>this.role_badge(key,total))),()=>{
        if (open) {this.expandedGroups.delete(key);this.draw_sites();}
        else this.open(rows[0].index);
        [...this.sites.querySelectorAll('.trace-group-toggle')].find(b=>b.dataset.group===String(key))?.focus({preventScroll:true});
      },'trace-group-toggle');
      toggle.setAttribute('aria-expanded',String(open));toggle.dataset.group=String(key);
      const section=el('section','trace-group',el('header','',toggle,el('small','trace-group-path',group.rows[0].row.path)));
      if (!open) return section;
      const pages=Math.ceil(rows.length/pageSize),at=rows.findIndex(x=>x.index===requested);
      const page=at===-1?Math.min(this.sitePages.get(key) || 0,pages-1):Math.floor(at/pageSize);
      this.sitePages.set(key,page);
      const list=el('ul','trace-access-list');
      for (const {row,index} of rows.slice(page*pageSize,(page+1)*pageSize)) {
        const location='L'+row.line+':'+(row.column+1);
        const site=button(el('span','trace-site-content',this.role_badge(row.role),
          el('code','',this.excerpts.get(index) || row.preview || row.expression || row.operation || row.spelling || this.item.name),
          row.viaPointer?el('small','',t('经指针 ','Via pointer ')+row.viaPointer):undefined,
          row.targetUnknown?el('small','',t('指向待调试确认','Pointer target unconfirmed')):undefined,
          el('span','trace-position',location)),()=>{
            this.open(index);
            this.sites.querySelector('[data-use="'+index+'"]')?.focus({preventScroll:true});
          },'trace-location');
        site.dataset.use=String(index);site.title=where(row);site.dataset.role=row.role;
        if (point(row)===this.currentUse) site.setAttribute('aria-current','location');
        list.append(el('li','',site));
      }
      if (fn) section.firstChild.append(button(t('函数定义','Function definition'),()=>this.reveal(fn)),
        button(t('函数流程','Function flow'),()=>{this.graph.bookmark();this.showFunction(fn,'flow');},'trace-owner'));
      section.append(list);
      if (pages>1) section.append(this.pager(page,pages,dir=>{this.sitePages.set(key,page+dir);this.draw_sites();}));
      return section;
    }
    draw_sites(requested) {
      const {t,item}=this;
      const heading=el('h3','',t('定义与使用','Definition and uses'));
      const kinds=[...new Set(item.uses.map(u=>u.role))];
      const filter=select(t('访问类型','Access type'),[['',t('全部位置','All locations')],...kinds.map(k=>[k,role(t,k)])],this.filter || '',
        value=>{
          this.filter=value;this.page=0;this.sitePages.clear();
          const hits=value && [...this.groups.values()].filter(g=>g.rows.some(({row})=>row.role===value));
          if (hits.length===1) this.expandedGroups.add(hits[0].key);
          this.draw_sites();this.sites.querySelector('select')?.focus();
        });
      const visible=[];let count=0;
      for (const group of this.groups.values()) {
        const rows=this.filter?group.rows.filter(({row})=>row.role===this.filter):group.rows;
        if (rows.length) {visible.push({group,rows});count+=rows.length;}
      }
      const pages=Math.ceil(visible.length/pageSize);
      const target=requested===undefined?-1:visible.findIndex(({group})=>group.key===group_key(item.uses[requested]));
      this.page=target<0?Math.min(this.page || 0,Math.max(0,pages-1)):Math.floor(target/pageSize);
      this.sites.replaceChildren(el('header','',heading,filter,el('small','',count+t(' 处',' locations'))),
        ...visible.slice(this.page*pageSize,(this.page+1)*pageSize).map(({group,rows})=>this.group_view(group,rows,requested)));
      if (pages>1) this.sites.append(this.pager(this.page,pages,dir=>{this.page+=dir;this.draw_sites();}));
      const needed=[];
      for (const site of this.sites.querySelectorAll('[data-use]')) {
        const i=Number(site.dataset.use);
        if (!this.excerpts.has(i)) {needed.push(i);this.excerpts.set(i,null);}
      }
      for (let i=0;i<needed.length;i+=pageSize) this.send('objectExcerpts',{key:item.key,revision:this.model.revision,uses:needed.slice(i,i+pageSize)});
    }

    show_excerpts(msg) {
      if (msg.key!==this.item?.key || msg.revision!==this.model?.revision || !this.excerpts) return;
      for (const {use,text} of msg.snippets || []) {
        if (typeof text!=='string' || !text || !this.excerpts.has(use)) continue;
        this.excerpts.set(use,text);
        const code=this.sites.querySelector('[data-use="'+use+'"] code');
        if (code) code.textContent=text;
      }
    }

    draw_rename() {
      this.edits.replaceChildren();const draft=this.rename,{t}=this;this.edits.hidden=!draft;
      if (!draft) return;
      const name=el('input');name.value=draft.name;name.setAttribute('aria-label',t('新对象名','New object name'));
      const invalid=()=>!name.value || name.value===this.item.name;
      const preview=button(t('预览重命名','Preview rename'),()=>this.submit('preview'));
      const apply=button(t('应用重命名','Apply rename'),()=>this.submit('apply'));
      const cancel=button(t('取消','Cancel'),()=>{this.request++;this.rename=undefined;this.draw_rename();});
      name.disabled=cancel.disabled=draft.phase==='applying';
      preview.disabled=invalid() || ['previewing','applying'].includes(draft.phase);
      apply.hidden=!draft.token;apply.disabled=draft.phase==='applying';
      const summary=el('small','trace-rename-message',draft.message || '');summary.setAttribute('role','status');
      const positions=el('ol','trace-preview');
      if (draft.token) {
        const handles=new Map(this.item.uses.map((use,index)=>[where(use),index]));
        for (const loc of draft.edits) {
          const label=where(loc),index=handles.get(label);
          positions.append(el('li','',index===undefined?label:button(label,()=>this.open(index),'trace-location')));
        }
      }
      positions.hidden=!draft.token;
      name.oninput=()=>{
        this.request++;draft.name=name.value;draft.phase='edit';draft.token=undefined;draft.message='';
        apply.hidden=positions.hidden=true;summary.textContent='';preview.disabled=invalid();
      };
      name.onkeydown=e=>{if(e.key==='Enter' && !preview.disabled) preview.click();};
      this.edits.append(el('div','trace-rename-tools',name,preview,apply,cancel),summary,positions);
    }
    submit(phase) {
      const draft=this.rename,key=this.item?.key;
      if (!draft || !key || (phase==='apply' && !draft.token)) return;
      const request=++this.request;
      if (phase==='preview') draft.token=undefined;
      draft.phase=phase==='apply'?'applying':'previewing';draft.revision=this.model.revision;
      draft.before={uri:this.item.uri,line:this.item.line,column:this.item.column,name:draft.name,key};
      draft.message=phase==='apply'?this.t('正在应用…','Applying…'):this.t('正在核对引用…','Checking references…');
      this.draw_rename();
      this.send(phase==='apply'?'renameApply':'renamePreview',{revision:draft.revision,key,request,
        ...(phase==='apply'?{token:draft.token}:{name:draft.name})});
    }
    result(msg) {
      const draft=this.rename;
      if (!draft || msg.key!==draft.before?.key || msg.request!==this.request || msg.revision!==draft.revision) return;
      draft.phase='edit';draft.message=msg.message;draft.token=undefined;
      if (msg.phase==='applied') {
        this.applied=draft.before;this.rename=undefined;this.draw_rename();
        if (!this.follow_rename()) this.status.textContent=this.t('已重命名，正在同步索引。','Renamed. Updating the index.');
        return;
      }
      if (msg.phase==='preview') {
        draft.token=msg.token;draft.edits=msg.edits || [];
        draft.message=this.item.name+' → '+draft.name+' · '+this.t('将更改的位置数 ','Locations to change ')+draft.edits.length;
      }
      this.draw_rename();
    }
    follow_rename() {
      const old=this.applied;
      const target=[...this.byKey.values()].find(o=>o.uri===old.uri && o.line===old.line && o.column===old.column && o.name===old.name);
      if (!target) return false;
      this.applied=undefined;this.choose(target.key,false);
      if (!this.root.hidden) this.refresh_focus();
      this.status.textContent=this.t('已重命名为 ','Renamed to ')+target.name;return true;
    }
  }
  return {mount:options=>new object_trace(options)};
})();
