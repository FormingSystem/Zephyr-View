'use strict';

/** Shared identities and navigation, independent viewports for flow and calls. */
globalThis.ZephyrProjectExecutionMap=(()=>{
  // Project symbol handles, synthetic call-site keys and numeric CFG handles are independent domains.
  const keyForRelation=id=>'relation:'+JSON.stringify(id);

  // The outline reads indexed calls before lexical guards are drawn.
  // Each occurrence points to one definition, including a lone call or self-call.
  function relationships(project) {
    const source=project.semantic || project,groups=new Map(source.groups),nodes=new Map(source.nodes),edges=[];
    for (const link of source.edges) {
      const target=source.nodes.get(link.to);
      if (link.kind!=='call' || target?.kind!=='fn') {edges.push(link);continue;}
      const row=link.row,key='site:'+row.id;
      let file=groups.get(row.uri);
      if (file===source.groups.get(row.uri)) {file={...file,nodes:[...file.nodes]};groups.set(row.uri,file);}
      const site={key,kind:'site',name:row.name,row,file,owner:link.from,target:target.key,detail:''};
      nodes.set(key,site);file.nodes.push(site);
      edges.push({...link,to:key},{from:key,to:target.key,kind:'definition',row,detail:target.name});
    }
    return {...source,nodes,groups,edges};
  }

  function project_node(node,file,sites) {
    const copy={...node,key:keyForRelation(node.key),relationKey:node.key,file};
    if (['site','ref','library'].includes(node.kind) && sites.has(node.row.id)) Object.assign(copy,sites.get(node.row.id));
    if (node.target!==undefined) copy.target=keyForRelation(node.target);
    if (node.owner!==undefined) copy.owner=keyForRelation(node.owner);
    return copy;
  }

  function joined_nodes(project,control,sites) {
    const groups=new Map(),nodes=new Map();
    for (const source of [project,control]) {
      for (const [uri,file] of source.groups) {
        if (!groups.has(uri)) groups.set(uri,{...file,nodes:[]});
      }
      for (const node of source.nodes.values()) {
        const file=groups.get(node.file.uri);
        const copy=source===project?project_node(node,file,sites):{...node,file};
        nodes.set(copy.key,copy);
        file.nodes.push(copy);
      }
    }
    return {groups,nodes};
  }

  function project_link(edge) {
    return {...edge,from:keyForRelation(edge.from),to:keyForRelation(edge.to)};
  }

  // Navigation sees both graphs. Each painter only sees its own local geometry.
  function joined_layout(project,control,links) {
    const adjacent=new Map(control.adjacent),localPositions=new Map(),localPairs=new Map();
    for (const [id,box] of project.positions) {
      localPositions.set(keyForRelation(id),box);
    }
    for (const [id,peers] of project.adjacent) {
      adjacent.set(keyForRelation(id),peers.map(([peer,dir])=>[keyForRelation(peer),dir]));
    }
    for (const pair of project.pairs.values()) {
      const from=keyForRelation(pair.from),to=keyForRelation(pair.to);
      const key=JSON.stringify([from,to,pair.kind]);
      localPairs.set(key,{...pair,key,from,to,links:pair.links.map(link=>links.get(link))});
    }
    return {...control,adjacent,positions:new Map([...control.positions,...localPositions]),
      pairs:new Map([...control.pairs,...localPairs]),flowLayout:control,
      callLayout:{positions:localPositions,pairs:localPairs,w:project.w,h:project.h}};
  }

  function compose(project,projectLayout,control,controlLayout,{body}={}) {
    // Match the indexed call occurrence. A shared callee can have other active callers.
    const sites=new Map();
    for (const node of body?.nodes.values() || []) {
      if (node.compileState) for (const site of node.row.sites) sites.set(site.id,{compileState:node.compileState,buildEvidence:node.buildEvidence});
    }
    const data=joined_nodes(project,control,sites);
    const links=new Map(project.edges.map(edge=>[edge,{...project_link(edge),...sites.get(edge.row.id)}]));
    data.edges=[...control.edges,...links.values()];
    data.handoffs=key=>{
      const id=data.nodes.get(key)?.relationKey;
      if (id===undefined || !project.handoffs) return [];
      return project.handoffs(id).filter(route=>route.every(peer=>project.nodes.has(peer)))
        .map(route=>route.map(keyForRelation));
    };
    return {data,layout:joined_layout(projectLayout,controlLayout,links)};
  }
  // Use the indexed occurrence, never the name: printf may appear in both arms.
  function counterparts(data) {
    const sites=new Map(),linked=new Map();
    function add(key,peer) {
      if (!linked.has(key)) linked.set(key,new Set());
      linked.get(key).add(peer);
    }
    for (const n of data.nodes.values()) {
      if (n.relationKey!==undefined && ['site','ref','library'].includes(n.kind)) sites.set(n.row.id,n.key);
    }
    for (const n of data.nodes.values()) {
      if (n.relationKey!==undefined) continue;
      const peers=n.kind==='start'?[keyForRelation(n.row.id)]:(n.row.sites || []).map(site=>sites.get(site.id));
      for (const peer of peers) if (data.nodes.has(peer)) {add(n.key,peer);add(peer,n.key);}
    }
    return linked;
  }

  const stackBelow=620;
  function divider(root,t) {
    const handle=ThreadStudioUI.el('div','pan-divider');
    handle.tabIndex=0;handle.setAttribute('role','separator');
    handle.setAttribute('aria-label',t('调整调用关系与流程图的大小','Resize calls and flow'));
    const sizes={vertical:30,horizontal:36};
    let drag;
    function resize(value) {
      const stacked=root.clientWidth<stackBelow,axis=stacked?'horizontal':'vertical';
      const size=sizes[axis]=Math.min(65,Math.max(18,Math.round(value ?? sizes[axis])));
      handle.setAttribute('aria-orientation',axis);
      handle.setAttribute('aria-valuenow',size);
      root.classList.toggle('stacked',stacked);
      root.style.setProperty('--call-size',size+'%');
    }
    handle.setAttribute('aria-valuemin','18');handle.setAttribute('aria-valuemax','65');
    handle.addEventListener('pointerdown',event=>{
      if (event.button!==0) return;
      drag=event.pointerId;handle.setPointerCapture(drag);event.preventDefault();
    });
    handle.addEventListener('pointermove',event=>{
      if (drag!==event.pointerId) return;
      const box=root.getBoundingClientRect();
      resize(100*(root.classList.contains('stacked')?(event.clientY-box.top)/box.height:(event.clientX-box.left)/box.width));
    });
    handle.addEventListener('lostpointercapture',()=>{drag=undefined;});
    handle.addEventListener('dblclick',()=>resize(root.classList.contains('stacked')?36:30));
    handle.addEventListener('keydown',event=>{
      const change={ArrowLeft:-4,ArrowRight:4,ArrowUp:-4,ArrowDown:4}[event.key];
      if (!change) return;
      event.preventDefault();resize(Number(handle.getAttribute('aria-valuenow'))+change);
    });
    new ResizeObserver(()=>resize()).observe(root);
    resize();
    return handle;
  }

  class panes {
    constructor(view,D) {
      const {el}=ThreadStudioUI,{t,viewport}=view;
      this.root=el('div','pan-viewport pan-split');
      viewport.replaceWith(this.root);
      viewport.classList.replace('pan-viewport','pan-flow-port');
      this.scene=el('div','pan-scene');
      this.viewport=el('div','pan-call-port',this.scene);
      this.closeTip=D.hover(this.viewport,420);
      this.camera=D.camera(this.viewport,this.scene,t,()=>this.layout,()=>view.paint(this),()=>{
        const linked=this.linked.get(view.selected)?.values().next().value;
        return [this.position(view.selected) || this.position(linked) || this.position(this.anchor)];
      });
      const pane=(port,title,tools)=>{
        port.setAttribute('aria-label',title);
        const label=el('span','pan-section-title',title);
        label.title=title;
        const heading=el('h3','pan-section-heading',label);
        if (tools) heading.append(el('span','pan-section-short',t('调用','Calls')));
        if (tools) heading.append(tools);
        return el('section','pan-section',heading,port);
      };
      this.flow=pane(viewport,t('函数执行流程','Function flow'));
      this.calls=pane(this.viewport,t('函数调用关系','Function call relationships'),this.camera.controls);
      this.handle=divider(this.root,t);
      this.root.append(this.flow,this.handle,this.calls);
      let expanded=view.root.classList.contains('diagram-pane-expanded');
      const observer=new ResizeObserver(()=>{
        const full=view.root.classList.contains('diagram-pane-expanded');
        if (this.root.classList.contains('stacked')!==(this.root.clientWidth<stackBelow)) return;
        if (expanded!==full) {expanded=full;return;}
        if (!this.layout || !this.viewport.clientWidth) return;
        const selected=this.position(view.selected);
        const anchor=this.position(this.anchor);
        const step=view.layout.flowLayout.positions.get(view.selected);
        if (step) this.reveal(view,[step]);
        if (selected) this.reveal(this,[selected]);
        else if (anchor && view.selected===view.main) this.reveal(this,[{...anchor,w:anchor.w+20}]);
        this.follow(view,view.selected);
      });
      observer.observe(this.viewport);
      observer.observe(view.viewport);
    }
    position(key) {return this.layout?.positions.get(key);}
    update(view) {
      this.layout=view.layout?.callLayout;
      this.calls.hidden=this.handle.hidden=!this.layout;
      this.linked=this.layout?counterparts(view.data):new Map();
      this.drawn=undefined;
      this.closeTip();this.scene.replaceChildren();
      this.cards=new Map();this.paths=new Map();
      if (!this.layout) return;
      this.anchor=keyForRelation(view.functionBody.id);
      if (this.context!==view.context || this.source!==view.relatedLayout.layout) {
        this.context=view.context;this.source=view.relatedLayout.layout;
        const box=this.position(this.anchor);
        if (box) {
          const width=this.viewport.clientWidth || 260;
          const scale=Math.min(1,Math.max(.74,(width-20)/(box.w+20)));
          Object.assign(this.camera,{x:Math.max(8,(width-(box.w+20)*scale)/2)-box.x*scale,y:10-box.y*scale,scale,fitted:false});
        }
      }
      this.camera.apply();
    }
    follow(view,key) {
      const other=this.linked.get(key);
      if (!other?.size) return;
      const port=this.position(key)?view:this;
      const layout=port===view?view.layout.flowLayout:this.layout;
      const boxes=[...other].map(id=>layout.positions.get(id)).filter(Boolean);
      this.reveal(port,boxes);
    }
    reveal(port,boxes) {
      const {camera,viewport}=port;
      if (!boxes.length || !viewport.clientWidth) return;
      const visible=box=>{
        const x=camera.x+box.x*camera.scale,y=camera.y+box.y*camera.scale;
        return x>=0 && y>=0 && x+box.w*camera.scale<=viewport.clientWidth && y+box.h*camera.scale<=viewport.clientHeight;
      };
      if (boxes.some(visible)) return;
      // Keep the other arm in view when only vertical scrolling is necessary.
      const delta=(start,length,extent)=>{
        if (length+24>extent) return (extent-length)/2-start;
        if (start<12) return 12-start;
        return Math.min(0,extent-12-start-length);
      };
      const {x,y,w,h}=boxes[0],scale=camera.scale;
      camera.x+=delta(camera.x+x*scale,w*scale,viewport.clientWidth);
      camera.y+=delta(camera.y+y*scale,h*scale,viewport.clientHeight);
      camera.fitted=false;camera.apply();
    }
  }
  return {compose,keyForRelation,relationships,panes};
})();
