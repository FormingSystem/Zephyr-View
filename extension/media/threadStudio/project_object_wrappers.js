'use strict';

globalThis.ZephyrTraceWrappers=(()=>{
  const {el,button,select}=ThreadStudioUI;
  const operations={acquire:['获取锁','Acquire lock'],release:['释放锁','Release lock'],read:['读取','Read'],
    write:['写入','Write'],readwrite:['读写','Read/write'],access:['访问','Access']};
  const pageSize=12;
  class wrappers {
    constructor(options) {
      Object.assign(this,options);this.request=0;this.opened=new Set();this.limits=new Map();
    }
    update(model,item) {
      if (this.model===model && this.item===item) return;
      if (this.model!==model) {
        this.functions=new Map(model.functions.map(f=>[f.id,f]));
        this.build=new Map((model.files || []).map(f=>[f.uri,f.inBuild!==false]));
      }
      this.model=model;this.item=item;this.opened.clear();this.limits.clear();this.data=this.callSites=undefined;
      this.draft=undefined;this.selected=undefined;
      this.render();this.submit();
    }
    submit(fields={}) {
      this.send('objectWrappers',{key:this.item.key,revision:this.model.revision,request:++this.request,...fields});
    }
    result(msg) {
      if (this.item?.key!==msg.key || this.model?.revision!==msg.revision || msg.request!==this.request) return;
      if (this.draft?.saving) {
        if (msg.error) {this.draft.error=msg.error;this.draft.saving=false;}
        else this.draft=undefined;
      }
      this.data=msg;this.incoming=new Map();this.callSites=new Map();
      const functionsWithCalls=new Map();
      for (const link of msg.links) {
        if (!functionsWithCalls.has(link.from)) functionsWithCalls.set(link.from,new Map(this.functions.get(link.from).calls.map(s=>[s.id,s])));
        const site=functionsWithCalls.get(link.from).get(link.site);
        if (!site) continue;
        const resolved={...link,row:{...site,wrapperSite:site.id}};
        this.callSites.set(link.site,resolved);
        if (!this.incoming.has(link.to)) this.incoming.set(link.to,[]);
        this.incoming.get(link.to).push(resolved);
      }
      for (const list of this.incoming.values()) list.sort((a,b)=>a.row.path.localeCompare(b.row.path) || a.row.line-b.row.line || a.row.column-b.row.column);
      this.render();this.changed();
    }
    operation(op) {return operations[op]?this.t(...operations[op]):op;}
    location(row) {return row.path+' · L'+row.line+':'+(row.column+1);}
    mark(site) {
      this.selected=site;
      if (site!==undefined && this.callSites?.has(site) && !this.root.querySelector('[data-wrapper-site="'+site+'"]')) {
        this.reveal_branch(this.callSites.get(site));
        this.render();this.changed();this.onSite?.(site);
      }
      for (const b of this.root.querySelectorAll('[data-wrapper-site]')) {
        if (Number(b.dataset.wrapperSite)===site) b.setAttribute('aria-current','location');
        else b.removeAttribute('aria-current');
      }
    }
    reveal_branch(link) {
      const roots=this.data.roots.map(root=>root.id),visited=new Map(roots.map(id=>[id,null])),queue=[...roots];
      for (let i=0;!visited.has(link.to) && i<queue.length;i++) {
        for (const next of this.incoming.get(queue[i]) || []) if (next.forwarding && !visited.has(next.from)) {
          visited.set(next.from,next);queue.push(next.from);
        }
      }
      while (link) {
        const siblings=this.incoming.get(link.to),count=siblings.indexOf(link)+1;
        if (count>(this.limits.get(link.to) || pageSize)) this.limits.set(link.to,Math.ceil(count/pageSize)*pageSize);
        link=visited.get(link.to);
        if (link) this.opened.add(link.site);
      }
    }
    jump(site) {this.mark(site);this.onSite?.(site);this.send('objectLocation',{key:this.item.key,revision:this.model.revision,site,trace:true});}
    // Show the same layers on the map and in the list. Surface all children via paging,
    // and stop expanding at business callers that do more than delegate the call.
    branches(id,seen,visit) {
      if (seen.has(id)) return;
      const list=this.incoming.get(id) || [],limit=this.limits.get(id) || pageSize;
      const path=new Set(seen).add(id);
      for (const link of list.slice(0,limit)) {
        const next=visit(link,path.has(link.from));
        if (link.forwarding && this.opened.has(link.site)) this.branches(link.from,path,next || visit);
      }
    }
    project(graph) {
      if (!this.data) return;
      const {nodes,groups,edges}=graph,seenSites=new Map(edges.filter(e=>e.kind==='call').map(e=>[e.row.id,e]));
      // The entry-path projection can already contain these functions and edges.
      // Preserve its topology while giving it the same precise call-site navigation.
      const firstByCaller=new Map();
      for (const link of this.callSites.values()) {
        const {row}=link,first=firstByCaller.get(link.from);
        if (!first || row.line<first.line || row.line===first.line && row.column<first.column) firstByCaller.set(link.from,row);
        const existing=seenSites.get(link.site);
        if (existing) existing.row=row;
      }
      for (const [id,row] of firstByCaller) {
        const node=nodes.get(id);
        if (node) node.row={...node.row,wrapperSite:row.id};
      }
      const add=(fn,site)=>{
        if (!fn || nodes.has(fn.id)) return;
        if (!groups.has(fn.uri)) groups.set(fn.uri,{uri:fn.uri,path:fn.path,nodes:[]});
        const file=groups.get(fn.uri),node={key:fn.id,kind:'fn',name:fn.name,row:site?{...fn,wrapperSite:site}:fn,file,detail:''};
        nodes.set(fn.id,node);file.nodes.push(node);
      };
      for (const root of this.data.roots) {
        const fn=this.functions.get(root.id);
        if (!fn) continue;
        add(fn);
        if (root.source==='manual') edges.push({from:fn.id,to:this.item.key,kind:'ref',row:fn,
          detail:this.t('手动封装','Manual wrapper')+' · '+this.operation(root.operation)});
        this.branches(fn.id,new Set(),link=>{
          add(this.functions.get(link.from),link.site);
          let edge=seenSites.get(link.site);
          if (edge) {edge.row=link.row;return;}
          edge={from:link.from,to:link.to,kind:'call',row:link.row,detail:this.t('经封装调用','Via wrapper')+' · '+this.functions.get(link.to).name};
          edges.push(edge);seenSites.set(link.site,edge);
        });
      }
    }
    list(id,path=new Set()) {
      const list=this.incoming.get(id) || [],limit=this.limits.get(id) || pageSize,ul=el('ul','trace-wrapper-calls');
      if (path.has(id)) return ul;
      const seen=new Set(path).add(id);
      for (const link of list.slice(0,limit)) {
        const fn=this.functions.get(link.from),target=button(fn.name+' · '+this.location(link.row),()=>this.jump(link.site));
        target.dataset.wrapperSite=String(link.site);
        if (link.site===this.selected) target.setAttribute('aria-current','location');
        const row=el('li','',target);
        if (link.forwarding && (this.incoming.get(fn.id) || []).length && !seen.has(fn.id)) {
          const open=this.opened.has(link.site),toggle=button(open?this.t('收起上层调用','Hide callers'):this.t('展开上层调用','Show callers'),()=>{
            if (open) this.opened.delete(link.site);else this.opened.add(link.site);
            this.render();this.changed();this.root.querySelector('[data-wrapper-toggle="'+link.site+'"]')?.focus({preventScroll:true});
          });
          toggle.dataset.wrapperToggle=String(link.site);toggle.setAttribute('aria-expanded',String(open));row.append(toggle);
          if (open) row.append(this.list(fn.id,seen));
        } else if (seen.has(fn.id)) row.append(el('small','',this.t('递归引用','Recursive reference')));
        ul.append(row);
      }
      if (limit<list.length) ul.append(el('li','',button(this.t('显示更多调用','Show more callers')+' · '+(list.length-limit),()=>{
        this.limits.set(id,limit+pageSize);this.render();this.changed();
      })));
      return ul;
    }
    render() {
      const {t}=this,header=el('header','trace-heading',el('h3','',t('封装调用链','Wrapper call chains')),
        button(t('添加封装关系','Add wrapper relationship'),()=>{this.draft ||= {action:'access'};this.render();this.root.querySelector('input')?.focus();}));
      this.root.replaceChildren(header);
      if (this.draft) this.form();
      for (const root of this.data?.roots || []) {
        const fn=this.functions.get(root.id),label=this.operation(root.operation),manual=root.source==='manual';
        const heading=el('div','trace-wrapper-heading',el('small','',manual?t('手动','Manual'):t('源码','Source')),
          fn?button(fn.name,()=>manual?this.reveal(fn):this.openUse(root.use)):el('strong','',root.name+' · '+root.path+' · '+t('当前索引未匹配','Missing from current index')),
          el('code','',label));
        if (manual) heading.append(button(t('移除关系','Remove relationship'),()=>this.submit({change:'remove',ref:root.ref,operation:root.operation})));
        const section=el('section','trace-wrapper-group',heading);section.dataset.origin=root.source;
        if (fn) section.append(this.list(fn.id));
        this.root.append(section);
      }
    }
    form() {
      const {t,draft}=this,chosen=el('strong','',draft.fn?.name || ''),error=el('small','trace-rename-message');
      const save=button(t('保存关系','Save relationship'),()=>{
        if (!draft.fn || draft.saving) return;
        draft.saving=true;save.disabled=true;
        this.submit({change:'add',fn:draft.fn.id,operation:draft.action});
      });
      const picker=new ZephyrResultList(t,t('搜索封装函数或路径','Search wrapper functions or paths'),row=>{
        draft.fn=this.functions.get(row.key);chosen.textContent=draft.fn.name+' · '+this.location(draft.fn);
        save.disabled=false;error.textContent='';
      });
      const options=[...this.functions.values()].filter(f=>this.build.get(f.uri)===this.build.get(this.item.uri)).map(f=>({key:f.id,label:f.name,detail:this.location(f)}));
      picker.set(options);save.disabled=!draft.fn || draft.saving;
      const operation=select(t('对象操作','Object operation'),Object.entries(operations).map(([op,labels])=>[op,t(...labels)]),draft.action,value=>draft.action=value);
      error.setAttribute('role','status');
      if (draft.error) error.textContent=draft.error==='duplicate'?t('此关系已存在。','This relationship already exists.'):
        draft.error==='identity'?t('请在当前构建中选择唯一定义的函数与对象。','Choose a uniquely defined function and object in this build.'):
        t('保存失败。可重试。','Save failed. You can retry.');
      const cancel=button(t('取消','Cancel'),()=>{this.draft=undefined;this.render();});
      this.root.append(el('div','trace-wrapper-form',picker.root,chosen,operation,save,cancel,error));
    }
  }
  return {mount:options=>new wrappers(options)};
})();
