'use strict';

globalThis.ZephyrProjectObjectTrace=(()=>{
  const {el,button,select}=ThreadStudioUI;
  const roles={definition:['定义','Definition'],declaration:['声明','Declaration'],read:['读取','Read'],write:['写入','Write'],
    readwrite:['读写','Read/write'],address:['取址','Address taken'],reference:['引用','Reference'],api:['接口调用','API call']};
  const role=(t,key)=>t(...(roles[key] || [key,key]));
  const where=row=>row.path+' · L'+row.line+':'+(row.column+1);
  const point=row=>JSON.stringify([row.uri,row.line,row.column]);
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
        edges.push({from:consumes?item.key:peer,to:consumes?peer:item.key,kind,row:loc,detail,caption:role(t,kind)});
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
        if (e.key==='Escape') {this.search.search.focus();this.results.hidden=true;}
        if (e.key==='ArrowDown' && e.target===this.search.search) {this.results.hidden=false;this.search.items.querySelector('button')?.focus();e.preventDefault();}
        if (e.key==='Enter' && e.target===this.search.search && this.search.filtered.length===1) this.choose(this.search.filtered[0].key);
      };
      this.search.root.onfocusout=e=>{if (e.relatedTarget && !this.search.root.contains(e.relatedTarget)) this.results.hidden=true;};
      this.heading=el('div','trace-heading');this.edits=el('section','trace-rename');
      this.sites=el('section','trace-sites');
      this.graph=ZephyrProjectPanorama.mount({t,projection:true,activate,details:showFunction,
        history:{visit:(key,restore)=>this.remember_selection(key,restore)},reveal:row=>row.trackedKey!==undefined?
          this.open(row.use):this.reveal(row)});
      this.body=el('div','trace-body',this.heading,this.edits,this.graph.root,this.sites);
      this.root.append(this.search.root,this.status,this.body);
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
        this.body.hidden=true;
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
        this.item=selected;if (!this.root.hidden) this.draw();return;
      }
      this.item=undefined;this.body.hidden=true;
      this.status.textContent=this.byKey.size?t('选择对象查看定义与访问路径。','Choose an object to inspect its definition and access paths.'):
        t('当前工程索引中没有可跟踪的对象。','No trackable objects in the current project index.');
      this.results.hidden=this.root.hidden || !this.byKey.size;
    }

    show() {
      if (this.item) this.draw();
      else if (this.byKey.size) this.results.hidden=false;
    }
    choose(key,record=true) {
      const item=this.byKey.get(key);
      if (!item) return false;
      if (this.item?.key!==key) {
        this.rename=undefined;this.applied=undefined;this.filter='';this.page=0;this.currentUse=undefined;
      }
      this.item=item;this.results.hidden=true;this.search.search.value='';this.search.load(0);
      this.draw();
      if (record) this.graph.bookmark();
      return true;
    }
    at_location({uri,line,column}) {
      if (this.model?.status!=='ready') {this.pendingLocation={uri,line,column};return;}
      const hits=[];
      for (const o of this.byKey.values()) {
        const index=o.uses.findIndex(row=>row.uri===uri && row.line===line && row.column<=column && column<row.column+o.name.length);
        if (index!==-1) hits.push({key:o.key,index});
      }
      if (hits.length===1) {
        const {key,index}=hits[0];
        this.choose(key,false);this.currentUse=point(this.item.uses[index]);this.filter='';this.page=Math.floor(index/pageSize);this.draw_sites();
        const relation=[...this.graph.layout.pairs.values()].find(p=>p.links.some(link=>link.row.use===index));
        if (relation) {
          this.graph.camera.center(relation.box);this.graph.selectEdge(relation);
        } else this.graph.select(this.item.key,true);
        return;
      }
      this.item=this.rename=undefined;this.request++;this.body.hidden=true;this.results.hidden=true;
      this.status.textContent=this.t('此位置没有唯一匹配的已索引对象。','No indexed object uniquely matches this location.');
    }
    open(use) {
      this.send('objectLocation',{revision:this.model.revision,key:this.item.key,use});
    }
    draw() {
      const {t,item}=this;if (!item || this.model?.status!=='ready') return;
      this.body.hidden=false;this.status.textContent='';
      const action=(label,fn)=>button(label,()=>{this.graph.bookmark();fn(item);});
      this.heading.replaceChildren(el('h2','',item.name),el('small','',item.kind==='global'?t('全局变量','Global variable'):item.kind),
        button(where(item),()=>this.open(), 'trace-location'),action(t('工程全景','Project panorama'),this.showPanorama),
        action(t('并发分析','Concurrency'),this.showConcurrency),
        button(t('重命名…','Rename…'),()=>{if (!this.rename) this.rename={name:item.name,revision:this.model.revision,phase:'edit'};this.draw_rename();this.edits.querySelector('input')?.select();}));
      if (item.uncertain) this.heading.append(el('small','trace-uncertain',t('待确认引用 ','Unresolved references ')+item.uncertain));
      this.paths ||= new access_paths(this.model);
      if (this.drawnItem!==item || this.drawnModel!==this.model) {
        this.graph.show_projection(this.paths.graph(item,t),item.key,'object:'+item.key,t('对象访问路径','Object access paths'));
        this.drawnItem=item;this.drawnModel=this.model;
      } else if (this.graph.needsCenter) this.graph.center(this.graph.selected ?? item.key);
      this.draw_sites();this.draw_rename();
    }

    draw_sites() {
      const {t,item}=this;
      const heading=el('h3','',t('定义与使用','Definition and uses'));
      const kinds=[...new Set(item.uses.map(u=>u.role))];
      const filter=select(t('访问类型','Access type'),[['',t('全部位置','All locations')],...kinds.map(k=>[k,role(t,k)])],this.filter || '',
        value=>{this.filter=value;this.page=0;this.draw_sites();});
      const uses=item.uses.map((row,index)=>({row,index})).filter(({row})=>!this.filter || row.role===this.filter);
      const size=pageSize,pages=Math.ceil(uses.length/size);
      this.page=Math.min(this.page || 0,Math.max(0,pages-1));
      const list=el('ul','trace-access-list');
      for (const {row,index} of uses.slice(this.page*size,(this.page+1)*size)) {
        const fn=this.paths.functions.get(row.owner);
        const owner=fn && button(fn.name,()=>{this.graph.bookmark();this.showFunction(fn,'flow');},'trace-owner');
        if (owner) owner.title=t('打开函数流程','Open function flow');
        const use=el('li','',el('strong','trace-role',role(t,row.role)),el('code','',row.operation || ''),owner,
          button(where(row),()=>this.open(index),'trace-location'));
        if (point(row)===this.currentUse) use.setAttribute('aria-current','location');
        list.append(use);
      }
      this.sites.replaceChildren(el('header','',heading,filter,el('small','',uses.length)),list);
      if (pages>1) {
        const turn=dir=>{this.page+=dir;this.draw_sites();};
        const back=button(t('上一页','Previous'),()=>turn(-1)),next=button(t('下一页','Next'),()=>turn(1));
        back.disabled=this.page===0;next.disabled=this.page===pages-1;
        this.sites.append(el('nav','trace-pages',back,el('small','',(this.page+1)+' / '+pages),next));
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
      this.status.textContent=this.t('已重命名为 ','Renamed to ')+target.name;return true;
    }
  }
  return {mount:options=>new object_trace(options)};
})();
