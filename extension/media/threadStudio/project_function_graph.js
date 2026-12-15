'use strict';

/** Each peer and arrow represents one indexed occurrence in the focused function's call graph. */
globalThis.ZephyrProjectFunctionGraph=(()=>{
  const {el,button,codeLabel}=ThreadStudioUI,D=ZephyrProjectDiagram;
  const expression=site=>site.name+'('+(site.args || '')+')';
  const position=site=>'L'+site.line+':'+(site.column+1);
  const source_order=(a,b)=>a.site.path.localeCompare(b.site.path) || a.site.uri.localeCompare(b.site.uri) ||
    a.site.line-b.site.line || a.site.column-b.site.column || a.site.id-b.site.id;
  const identity=row=>JSON.stringify([row.uri,row.name,row.line,row.column]);

  class function_graph {
    constructor({t,choose,reveal,find_definition,remember}) {
      Object.assign(this,{t,choose,reveal,find_definition,remember});this.direction='out';
      this.root=el('section','function-graph');this.toolbar=el('nav','function-graph-tools');
      this.grid=el('div','function-graph-grid');
      this.viewport=el('div','diagram-detail-viewport',this.grid);
      this.camera=D.camera(this.viewport,this.grid,t,()=>({w:this.grid.offsetWidth,h:this.grid.offsetHeight}),undefined,()=>{
        const selected=this.grid.querySelector('[data-definition][aria-pressed=true]') || this.grid.querySelector('.source-current');
        const peer=this.selected_link()?.peer;
        return this.selection?.[0]==='edge'?[peer,this.owner]:[peer || selected || this.owner];
      });
      D.hover(this.viewport);this.info=el('section','pan-inspector function-inspector');
      this.info.setAttribute('aria-label',t('选中项详情','Selection details'));
      this.root.append(el('div','function-controls',this.toolbar,this.camera.controls),this.viewport,this.info);
      this.root.setAttribute('aria-label',t('函数调用图','Function call graph'));
      this.out=button(t('被调函数','Callees'),()=>this.change_direction('out'));
      this.inc=button(t('调用方','Callers'),()=>this.change_direction('in'));
      this.toolbar.setAttribute('aria-label',t('调用方向','Call direction'));
      this.toolbar.append(this.inc,this.out);
      this.resize=new ResizeObserver(()=>this.draw_wires());this.resize.observe(this.grid);
    }

    set_model(functions,byId) {
      this.by_id=byId || new Map(functions.map(fn=>[fn.id,fn]));this.incoming=new Map();this.outgoing=new Map();
      for (const caller of functions) {
        const outgoing=[];this.outgoing.set(caller.id,outgoing);
        for (const site of caller.calls) {
          const fn=site.targets?.length===1?this.by_id.get(site.targets[0]):undefined;
          outgoing.push({fn,site});
          if (!fn) continue;
          if (!this.incoming.has(fn.id)) this.incoming.set(fn.id,[]);
          this.incoming.get(fn.id).push({fn:caller,site});
        }
        outgoing.sort(source_order);
      }
      for (const incoming of this.incoming.values()) incoming.sort(source_order);
    }

    change_direction(direction) {
      if (this.direction===direction) return;
      this.remember();this.direction=direction;this.clear_selection();this.reset_camera();this.draw();this.remember();
    }
    set_owner(fn) {
      if (this.fn!==fn) {
        if (!this.fn || !fn || identity(this.fn)!==identity(fn)) this.reset_camera();
        this.clear_selection();
      }
      this.fn=fn;this.draw();
    }
    reset_camera() {
      Object.assign(this.camera,{x:0,y:0,scale:1,fitted:false});this.camera.apply();
    }
    relations() {
      const index=this.direction==='out'?this.outgoing:this.incoming;
      return index?.get(this.fn?.id) || [];
    }
    label(fn) {return fn.path+' · L'+fn.line;}
    clear_selection() {this.selection=undefined;this.info.replaceChildren();}
    pin(kind,row) {
      this.remember();this.selection=[kind,identity(row)];this.show_selection();this.highlight();this.remember();
    }
    restore_selection(selection) {
      this.selection=selection;
      this.show_selection();this.highlight();
      if (selection) this.ensure_visible(this.selected_link()?.peer);
    }
    selected_link() {
      const key=this.selection?.[1];
      return key && this.links.find(link=>link.identity===key);
    }
    node_actions(fn) {
      const t=this.t;
      return [[t('打开定义','Open definition'),()=>this.reveal(fn)],
        [t('查看被调函数','Show callees'),()=>this.choose(fn.id,'out')],
        [t('查看调用方','Show callers'),()=>this.choose(fn.id,'in')],
        [t('查看函数流程','Show control flow'),()=>this.choose(fn.id,'flow')]];
    }
    endpoints({fn,site}) {
      const peer=fn?.name || site.name;
      return (this.direction==='in'?[peer,this.fn.name]:[this.fn.name,peer]).join(' → ');
    }
    site_tip(rel) {
      const {site}=rel;
      return [this.endpoints(rel),expression(site),D.guard_text(site,this.t),site.path+' · '+position(site)].filter(Boolean).join('\n');
    }
    actions({fn,site}) {
      const actions=[[this.t('打开调用点','Open call site')+' · '+position(site),()=>this.reveal(site)]];
      if (fn) actions.push(...this.node_actions(fn));
      else if (!site.targets?.length && site.direction==='call')
        actions.push([this.t('查找定义','Find definition'),()=>this.find_definition(site)]);
      return actions;
    }
    show_selection() {
      this.info.replaceChildren();if (!this.selection) return;
      const [kind,key]=this.selection;
      if (kind==='definition') {
        const fn=[...this.by_id.values()].find(row=>identity(row)===key);
        if (fn) this.info.append(el('div','pan-selection',el('strong','',fn.name),el('small','',this.label(fn)),
          ...this.node_actions(fn).map(([label,action])=>button(label,action))));
        return;
      }
      const link=this.selected_link();if (!link) return;
      const {site}=link.rel;
      this.info.append(el('div','pan-selection',el('strong','',this.endpoints(link.rel)),
        ...this.actions(link.rel).slice(1).map(([label,action])=>button(label,action))),
        el('div','pan-link',el('code','',expression(site)),button(site.path+' · '+position(site),()=>this.reveal(site))));
      if (site.guards?.length || site.macros?.length) {
        const details=el('div','function-guard-details');
        for (const guard of site.guards || []) {
          const label=D.guard_text({guards:[guard]},this.t);
          if (guard.id===undefined) {details.append(el('span','',label));continue;}
          const jump=button(label+' · '+position(guard),()=>this.reveal({...site,...guard}));
          jump.title=this.t('打开条件','Open condition')+' · '+site.path+' · '+position(guard);
          details.append(jump);
        }
        if (site.macros?.length) details.append(el('span','',D.guard_text({macros:site.macros},this.t)));
        this.info.append(details);
      }
    }
    definition(fn,owner=false) {
      const node=button(codeLabel('strong','',fn.name,fn.path,'function'),()=>this.pin('definition',fn),'diagram-node function-node');
      const role=owner?this.t('当前函数','Current function'):this.t('候选定义','Candidate definition');
      node.append(el('small','',role));node.dataset.tip=role+' · '+fn.name+'\n'+this.label(fn);
      node.setAttribute('aria-label',node.dataset.tip);node.dataset.definition=String(fn.id);
      node.ondblclick=()=>this.reveal(fn);D.actions(node,()=>this.node_actions(fn));
      if (owner) {node.classList.add('function-owner');node.setAttribute('aria-current','true');}
      return node;
    }
    target_status(site) {
      const t=this.t;
      if (site.linkedArchive) return t('上次链接的库函数','Library function in the last link')+' · '+site.linkedArchive;
      if (site.targets?.length>1) return t('存在多个候选定义','Multiple candidate definitions');
      if (site.direction==='unexpanded') return t('未展开的宏','Unexpanded macro');
      if (site.direction==='indirect') return t('间接调用 · 目标待核对','Indirect call · check target');
      if (site.object) {
        const dir={in:t('接收自','Receive from'),out:t('发送至','Send to'),access:t('访问','Access')};
        return (dir[site.direction] || t('访问','Access'))+' '+site.object;
      }
      return t('当前索引中未找到实现','No implementation in this index');
    }
    peer(rel) {
      const {fn,site}=rel,call=expression(site),incoming=this.direction==='in';
      const card=el('div','diagram-node function-node');
      if (incoming) card.append(codeLabel('strong','',fn.name,fn.path,'function'));
      const badges=D.guard_badges(site,this.t);
      if (badges) card.append(badges);
      card.append(codeLabel(incoming?'code':'strong','function-expression',call,site.path,'function'));
      const detail=fn?this.label(fn):this.target_status(site);
      if (!fn) {
        card.classList.add(site.linkedArchive?'function-library':'function-terminal');card.append(el('small','',detail));
        if (site.targets?.length>1) {
          const options=el('details','function-candidates',el('summary','',this.t('候选定义','Candidates')+' ('+site.targets.length+')'));
          card.append(options);options.addEventListener('toggle',()=>{
            if (options.open && options.childElementCount===1) this.add_candidates(options,site.targets,0);
            this.draw_wires();
          });
        } else if (site.direction==='call') {
          card.append(button(this.t('查找定义','Find definition'),()=>this.find_definition(site),'function-lookup'));
        }
      } else card.dataset.definition=String(fn.id);
      if (fn?.id===this.fn.id) card.append(el('small','',this.t('递归','Recursive')));
      if (site.conditional && !site.guards?.some(guard=>guard.kind==='preprocessor')) card.append(el('small','',this.t('条件编译','Conditional')));
      card.dataset.callSite=String(site.id);
      card.dataset.tip=this.site_tip(rel)+'\n'+detail;
      card.setAttribute('aria-label',card.dataset.tip);card.setAttribute('role','group');card.tabIndex=0;
      const onCard=e=>!e.target.closest('button,summary');
      card.onclick=e=>{if (onCard(e)) this.pin('site',site);};
      card.onkeydown=e=>{if (e.target===card && ['Enter',' '].includes(e.key)) {e.preventDefault();this.pin('site',site);}};
      card.ondblclick=e=>{if (onCard(e)) this.reveal(site);};
      D.actions(card,()=>this.actions(rel));return card;
    }

    add_candidates(options,ids,start) {
      const end=Math.min(start+12,ids.length);
      for (const id of ids.slice(start,end)) {const fn=this.by_id.get(id);if (fn) options.append(this.definition(fn));}
      if (end===ids.length) return;
      const more=button(this.t('更多候选','More candidates'),()=>{
        more.remove();this.add_candidates(options,ids,end);this.draw_wires();
      });options.append(more);
    }

    draw() {
      this.out.setAttribute('aria-pressed',String(this.direction==='out'));
      this.inc.setAttribute('aria-pressed',String(this.direction==='in'));
      this.grid.replaceChildren();this.grid.dataset.direction=this.direction;this.links=[];this.layer=undefined;
      if (!this.fn) {this.grid.append(el('p','function-empty',this.t('未识别到函数。','No indexed functions.')));return;}
      const rows=this.relations(),sameLine=new Set(),seen=new Set();
      for (const {site} of rows) {
        const key=JSON.stringify([site.uri,site.line]);if (seen.has(key)) sameLine.add(key);seen.add(key);
      }
      const outgoing=this.direction==='out';
      this.owner=this.definition(this.fn,true);
      this.owner.style.gridColumn=outgoing?'1':'3';this.owner.style.gridRow='1 / span '+Math.max(1,Math.min(3,rows.length));
      this.grid.append(this.owner);
      if (!rows.length) {
        const note=el('p','function-empty',outgoing?this.t('未识别到调用点。','No indexed calls.'):this.t('未识别到调用方。','No indexed callers.'));
        note.style.gridColumn=outgoing?'3':'1';note.style.gridRow='1';this.grid.append(note);
      }
      for (const [i,rel] of rows.entries()) {
        const {site}=rel,label=sameLine.has(JSON.stringify([site.uri,site.line]))?position(site):'L'+site.line;
        const point=button(label,()=>this.reveal(site),'function-site'),peer=this.peer(rel);
        point.dataset.site=String(site.id);point.title=this.site_tip(rel);
        point.setAttribute('aria-label',this.t('打开调用点','Open call site')+' · '+point.title);
        point.style.gridColumn='2';peer.style.gridColumn=outgoing?'3':'1';point.style.gridRow=peer.style.gridRow=String(i+1);
        this.grid.append(point,peer);this.links.push({rel,peer,point,identity:identity(site)});
      }
      this.layer=D.layer('function-wires');this.grid.prepend(this.layer.root);this.draw_wires();this.highlight();
    }

    draw_wires() {
      if (!this.layer) return;
      const box=this.grid.getBoundingClientRect();if (!box.width || !box.height) return;
      const scale=this.camera.scale,outgoing=this.direction==='out',owner=this.owner.getBoundingClientRect();
      for (const [index,link] of this.links.entries()) {
        const {peer,point,rel}=link,other=peer.getBoundingClientRect();
        const ownerY=(owner.top-box.top)/scale+D.portHeight(owner.height/scale,index,this.links.length);
        const peerY=(other.top+other.height/2-box.top)/scale;
        const from=outgoing?owner:other,to=outgoing?other:owner;
        const x=(from.right-box.left)/scale,end=(to.left-box.left)/scale;
        const y=outgoing?ownerY:peerY,b=outgoing?peerY:ownerY;
        const label=point.getBoundingClientRect(),cx=(label.left+label.width/2-box.left)/scale,cy=(label.top+label.height/2-box.top)/scale;
        const m=(x+cx)/2,n=(cx+end)/2;
        const d='M '+x+' '+y+' C '+m+' '+y+', '+m+' '+cy+', '+cx+' '+cy+' C '+n+' '+cy+', '+n+' '+b+', '+end+' '+b;
        if (link.edge) {
          for (const path of link.edge.children) path.setAttribute('d',d);
          continue;
        }
        const {fn,site}=rel;
        const line=D.wire(this.layer,{d,classes:'function-edge',kind:fn || site.linkedArchive?'call':'ref',key:site.id,
          label:this.site_tip(rel),pick:()=>this.pin('edge',site)});
        line.classList.toggle('terminal-edge',(!fn && !site.linkedArchive) || !!site.conditional);D.actions(line,()=>this.actions(rel));
        line.ondblclick=()=>this.reveal(site);link.edge=line;
      }
      this.highlight();
    }

    site_at(uri,line,column,relations=this.relations()) {
      const sites=relations.filter(({site})=>site.uri===uri && site.line===line).map(r=>r.site);
      if (sites.length<2) return sites[0];
      if (Number.isInteger(column)) return sites.filter(site=>site.column<=column).sort((a,b)=>b.column-a.column)[0];
    }
    ensure_visible(peer) {
      if (!peer || !this.viewport.clientWidth) return;
      const card=peer.getBoundingClientRect(),view=this.viewport.getBoundingClientRect();
      const dx=(card.right>view.right || card.left<view.left)?(view.left+view.right-card.left-card.right)/2:0;
      const dy=(card.bottom>view.bottom || card.top<view.top)?(view.top+view.bottom-card.top-card.bottom)/2:0;
      if (dx || dy) {this.camera.x+=dx;this.camera.y+=dy;this.camera.fitted=false;this.camera.apply();}
    }
    follow(site) {
      if (this.active_site===site?.id) return;
      this.active_site=site?.id;this.highlight();
      if (site) this.ensure_visible(this.links.find(link=>link.rel.site.id===site.id)?.peer);
    }
    highlight() {
      const [kind,key]=this.selection || [];
      for (const card of this.grid.querySelectorAll('[data-definition]:not([data-call-site])')) {
        const row=this.by_id.get(Number(card.dataset.definition));
        card.setAttribute('aria-pressed',String(kind==='definition' && identity(row)===key));
      }
      for (const {peer,point,rel,edge,identity:location} of this.links || []) {
        const current=rel.site.id===this.active_site,pinned=location===key && (kind==='edge' || kind==='site');
        point.setAttribute('aria-current',current?'location':'false');
        peer.setAttribute('aria-pressed',String(pinned));peer.classList.toggle('source-current',current);
        edge?.classList.toggle('current-edge',current);edge?.setAttribute('aria-pressed',String(pinned));
      }
      this.owner?.classList.toggle('endpoint',kind==='edge' || kind==='site');
    }
  }
  return {mount:options=>new function_graph(options)};
})();
