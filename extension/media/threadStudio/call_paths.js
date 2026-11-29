'use strict';

/** Index direct call sites by definition, keeping unresolved uses as terminal nodes. */
class source_call_index {
  constructor(graph) {
    this.functions=new Map();
    this.outgoing=new Map();
    this.incoming=new Map();
    for (const item of graph.symbols) this.register(item);
    const interfaces=graph.signals.map(signal=>({...signal,
      source:signal.direction==='in'?signal.destination:signal.source,
      destination:{kind:'reference',name:signal.operation,line:signal.line},kernel:true}));
    const sites=[...graph.calls,...interfaces,...(graph.macroSites || [])].sort((a,b)=>a.line-b.line || (a.column ?? 0)-(b.column ?? 0));
    this.sites=sites.map((site,index)=>{
      const from=this.register(site.source), to=this.register(site.destination);
      const entry={site,index,from,to};
      this.add(this.outgoing,from,entry);
      this.add(this.incoming,to,entry);
      return entry;
    });
    this.entries=new Set(graph.entries.map(row=>this.register(row.destination)).filter(Boolean));
  }

  register(item) {
    if (item?.kind!=='function') return;
    const id=item.id ?? JSON.stringify([item.name,item.line]);
    if (!this.functions.has(id)) this.functions.set(id,item);
    return id;
  }

  add(map,key,entry) {
    if (!key) return;
    if (!map.has(key)) map.set(key,[]);
    map.get(key).push(entry);
  }

  initial() {
    const functions=[...this.functions];
    return functions.find(([,item])=>item.name==='main')?.[0] ?? this.entries.values().next().value ??
      functions.find(([key])=>this.outgoing.has(key) && !this.incoming.has(key))?.[0] ?? functions[0]?.[0];
  }

  /** Shortest path through indexed definitions; loops do not re-enqueue their ancestors. */
  route(root,wanted,direction) {
    const previous=new Map([[root,undefined]]), queue=[root];
    for(let i=0;i<queue.length;i++){
      const at=queue[i];
      if(at===wanted) break;
      for(const edge of this[direction].get(at) || []) {
        const next=direction==='outgoing'?edge.to:edge.from;
        if(next && !previous.has(next)){previous.set(next,{at,edge});queue.push(next);}
      }
    }
    if(!previous.has(wanted)) return;
    const path=[];
    for(let p=previous.get(wanted);p;p=previous.get(p.at)) path.push(p.edge);
    return path.reverse();
  }
}

/** A branch is one path through the file. Expand only the branch explicitly requested. */
class source_call_paths {
  constructor(t,source_link,definition_link,clear_selection,on_hierarchy,on_flow) {
    this.t=t;
    this.source_link=source_link;
    this.definition_link=definition_link;
    this.clear_selection=clear_selection;
    this.on_hierarchy=on_hierarchy;
    this.on_flow=on_flow;
    this.scope='file';
    this.direction='outgoing';
    this.expanded=new Set();
    this.limits=new Map();
  }

  select_root(id,direction) {
    this.clear_selection();
    this.root=id;
    this.direction=direction;
    this.expanded.clear();
    this.limits.clear();
    this.picker.value=id;
    this.direction_picker.value=direction;
    this.draw();
  }

  reset_revision() {
    this.previous_root=this.index?.functions.get(this.root);
    this.root=undefined;
    this.expanded.clear();
    this.limits.clear();
  }

  mount(graph,source) {
    const {el,select}=ThreadStudioUI, t=this.t;
    this.source=source;
    this.index=new source_call_index(graph);
    if(this.previous_root) {
      const old=this.previous_root;
      const matches=[...this.index.functions].filter(([,item])=>item.name===old.name && item.signature===old.signature);
      if(matches.length===1) this.root=matches[0][0];
      this.previous_root=undefined;
    }
    if (!this.index.functions.has(this.root)) this.root=this.index.initial();
    if (!this.root) {this.project?.close();return el('p','empty',t('当前文件没有可识别的函数定义。','No function definitions found in this file.'));}
    const names=new Set(), overloaded=new Set();
    for(const fn of this.index.functions.values()) {
      if(names.has(fn.name)) overloaded.add(fn.name);
      names.add(fn.name);
    }
    const options=[...this.index.functions].sort(([,a],[,b])=>a.name.localeCompare(b.name)||a.line-b.line)
      .map(([id,fn])=>[id,(overloaded.has(fn.name) && fn.signature || fn.name)+' · L'+fn.line+
        (this.index.entries.has(id)?t(' · 入口',' · entry'):'')]);
    this.picker=select(t('起点函数','Root function'),options,this.root,id=>this.select_root(id,this.direction));
    this.direction_picker=select(t('调用方向','Call direction'),[
      ['outgoing',t('被调函数 →','Callees →')],['incoming',t('← 调用者','← Callers')]
    ],this.direction,id=>this.select_root(this.root,id));
    const tools=el('div','call-tools',el('label','',t('起点','Root'),this.picker),this.direction_picker);
    if (this.on_flow) tools.append(ThreadStudioUI.button(t('函数流程','Control flow'),
      ()=>this.on_flow(this.index.functions.get(this.root),this.source),'file-function-flow'));
    if (this.on_hierarchy) tools.prepend(this.scope_controls());
    this.canvas=el('div','call-tree');
    this.coverage=el('small','call-coverage',t('当前文件的静态直接调用。间接调用和未解析的 C++ 成员调用可能缺失。',
        'Static direct calls in this file. Indirect calls and unresolved C++ member calls may be missing.'));
    this.draw();
    return el('section','source-call-paths',tools,this.canvas,this.coverage);
  }

  scope_controls() {
    const {el,button}=ThreadStudioUI,t=this.t;
    this.scope_group=el('div','call-scope');
    this.scope_group.setAttribute('role','group');
    this.scope_group.setAttribute('aria-label',t('调用范围','Call scope'));
    for (const [id,label] of [['file',t('当前文件','Current file')],['project',t('工程','Project')]]) {
      const control=button(label,()=>{
        if (this.scope===id) return;
        this.scope=id;this.clear_selection();
        if (id==='file') this.project?.close();
        this.draw();
      });
      control.dataset.callScope=id;this.scope_group.append(control);
    }
    return this.scope_group;
  }

  draw() {
    const {el}=ThreadStudioUI, t=this.t, root=this.index.functions.get(this.root);
    for (const control of this.scope_group?.children || [])
      control.setAttribute('aria-pressed',String(control.dataset.callScope===this.scope));
    this.coverage.hidden=this.scope==='project';
    if (this.scope==='project') {
      this.project??=new ZephyrProjectCallTree(t,this.on_hierarchy);
      this.canvas.replaceChildren(this.project.show(this.source,this.root,this.direction));
      return;
    }
    const head=this.function_link(root,'root');
    const sites=this.index[this.direction].get(this.root);
    const empty=this.direction==='incoming'?t('未识别到调用者。','No indexed callers.'):t('未识别到被调函数。','No indexed callees.');
    this.canvas.replaceChildren(head,sites?.length ? this.branch(this.root,'r',new Set([this.root])) : el('p','empty',empty));
  }

  function_link(item,key) {
    return this.source_link(item.name+' · L'+item.line,item.line,'call-function','path:'+key+':definition');
  }

  /** Keep wide fan-out bounded, while retaining earlier controls and keyboard focus. */
  branch(id,path,ancestors) {
    const {el,button}=ThreadStudioUI, sites=this.index[this.direction].get(id);
    const group=el('ul','call-branches');
    let drawn=0;
    const more=button(this.t('显示更多调用点','Show more call sites'),()=>append(drawn+24,true),'more');
    const more_row=el('li','',more);
    const append=(requested,focus)=>{
      const end=Math.min(requested,sites.length);
      const batch=sites.slice(drawn,end).map(entry=>this.row(entry,path,ancestors));
      more_row.remove();
      group.append(...batch);
      drawn=end;
      if (end<sites.length) group.append(more_row);
      if (focus) batch[0]?.querySelector('button:enabled')?.focus();
      this.limits.set(path,end);
    };
    append(this.limits.get(path) ?? 24,false);
    return group;
  }

  row(entry,parent,ancestors) {
    const {el,button}=ThreadStudioUI, {site,from,to,index}=entry, t=this.t;
    const next=this.direction==='incoming'?from:to;
    const item=this.direction==='incoming'?site.source:site.destination;
    const path=parent+'/'+index, recursive=ancestors.has(next);
    const opaque=site.direction==='unexpanded';
    const caption=opaque?t('源码 L','Source L'):t('调用点 L','Call L');
    const via=this.source_link(caption+site.line,site.line,'call-site','path:'+path+':site');
    const spelling=site.operation+'('+(site.arguments || '')+')';
    via.title=spelling+' · L'+site.line;
    if (opaque || site.direction==='indirect') {
      const note=opaque?t('未展开 · 目标待核对','Unexpanded · check target'):t('间接调用 · 目标待核对','Indirect call · check target');
      const line=el('div','call-step',el('code','',spelling),via,el('small','',note));
      if (site.conditional) line.append(el('small','',t('条件编译','Conditional')));
      return el('li','',line);
    }
    const label=next?this.function_link(item,path):el('code','',item.name);
    const line=el('div','call-step',label,via);
    if (site.conditional) line.append(el('small','',t('条件编译','Conditional')));
    if (!next) line.append(el('small','',site.kernel?t('Zephyr 接口','Zephyr API'):
      item.ambiguous?t('定义不唯一','Ambiguous definition'):t('定义未解析','Unresolved definition')));
    if (!next && !site.kernel) {
      const definition=this.definition_link(site,'path:'+path+':provider');
      if(definition) line.append(definition);
    }
    if (recursive) line.append(el('small','',t('递归','Recursive')));
    const row=el('li','',line);
    if (!recursive && this.index[this.direction].has(next)) {
      const toggle=button('',()=>{if (this.expanded.has(path)) this.expanded.delete(path); else this.expanded.add(path);refresh();},'call-expand');
      const refresh=()=>{
        const open=this.expanded.has(path);
        toggle.textContent=open?'▾':'▸';
        toggle.setAttribute('aria-label',(open?t('收起 ','Collapse '):t('展开 ','Expand '))+item.name);
        toggle.setAttribute('aria-expanded',String(open));
        row.querySelector(':scope > ul')?.remove();
        if (open) row.append(this.branch(next,path,new Set([...ancestors,next])));
      };
      line.prepend(toggle);
      refresh();
    }
    return row;
  }

  /** Reveal an unambiguous source line without calling the reader or moving keyboard focus. */
  reveal_line(line) {
    if(!this.root) return;
    const functions=[...this.index.functions];
    let definitions=functions.filter(([,fn])=>fn.line===line);
    const sites=this.index.sites.filter(({site})=>site.line===line);
    if(!sites.length && !definitions.length) definitions=functions.filter(([,fn])=>fn.line<line && line<=fn.endLine);
    if(definitions.length+sites.length!==1) return;
    const entry=sites[0], function_id=definitions[0]?.[0];
    let direction=this.direction;
    if(entry && !entry.to) direction='outgoing';
    const owner=function_id || (direction==='outgoing'?entry.from:entry.to);
    if(!owner) return;
    let route=this.index.route(this.root,owner,direction);
    if(!route || route.length>24 || direction!==this.direction) {
      this.select_root(owner,direction);
      route=[];
    }
    const key=this.reveal_route(entry?[...route,entry]:route);
    return 'path:'+key+(entry?':site':':definition');
  }

  reveal_route(route) {
    let owner=this.root, path='r';
    route.forEach((edge,index)=>{
      const position=this.index[this.direction].get(owner).indexOf(edge);
      this.limits.set(path,Math.max(this.limits.get(path)||24,position+1));
      path+='/'+edge.index;
      if(index<route.length-1) this.expanded.add(path);
      owner=this.direction==='outgoing'?edge.to:edge.from;
    });
    this.draw();
    return route.length ? path : 'root';
  }
}
