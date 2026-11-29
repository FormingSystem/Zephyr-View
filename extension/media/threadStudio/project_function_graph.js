'use strict';

/** 以焦点函数的直接关系构图。节点使用工程索引的声明 ID，箭线使用调用点 ID。 */
globalThis.ZephyrProjectFunctionGraph=(()=>{
  const {el,button}=ThreadStudioUI;
  const D=ZephyrProjectDiagram,page_size=5, sites_per_group=4;

  /** 不同调用点分别保留位置；只有索引确认是同一声明时才共用函数节点。 */
  function add_relation(groups,key,fn,site) {
    if (!groups.has(key)) groups.set(key,{fn,sites:[]});
    groups.get(key).sites.push(site);
  }

  class function_graph {
    constructor({t,choose,reveal,find_definition,remember}) {
      Object.assign(this,{t,choose,reveal,find_definition,remember});this.direction='out';this.page=0;
      this.root=el('section','function-graph');this.toolbar=el('nav','function-graph-tools');
      this.grid=el('div','function-graph-grid');this.footer=el('div','function-graph-pages');
      this.viewport=el('div','diagram-detail-viewport',this.grid);
      this.camera=D.camera(this.viewport,this.grid,t,()=>({w:this.grid.offsetWidth,h:this.grid.offsetHeight}));
      D.hover(this.viewport);this.info=el('section','pan-inspector function-inspector');
      this.info.setAttribute('aria-label',t('选中项详情','Selection details'));
      this.root.append(el('div','function-controls',this.toolbar,this.camera.controls),this.viewport,this.footer,this.info);
      this.root.setAttribute('aria-label',t('函数调用图','Function call graph'));
      this.out=button(t('被调函数','Callees'),()=>this.change_direction('out'));
      this.inc=button(t('调用方','Callers'),()=>this.change_direction('in'));
      this.toolbar.setAttribute('aria-label',t('调用方向','Call direction'));
      this.toolbar.append(this.inc,this.out);
      this.resize=new ResizeObserver(()=>this.draw_wires());this.resize.observe(this.grid);
    }

    /** 每次刷新按当前索引重建反向邻接表，同名多候选不会被当成已确认的调用方。 */
    set_model(functions) {
      this.by_id=new Map(functions.map(fn=>[fn.id,fn]));this.incoming=new Map();this.outgoing=new Map();
      for (const caller of functions) {
        const groups=new Map();this.outgoing.set(caller.id,groups);
        for (const site of caller.calls) {
          const target=site.targets?.length===1?this.by_id.get(site.targets[0]):undefined;
          const key=target?'fn:'+target.id:site.direction==='call' && !site.targets?.length?'external:'+site.name:'site:'+site.id;
          add_relation(groups,key,target,site);
          if (!target) continue;
          if (!this.incoming.has(target.id)) this.incoming.set(target.id,new Map());
          add_relation(this.incoming.get(target.id),caller.id,caller,site);
        }
      }
    }

    change_direction(direction) {
      if (this.direction===direction) return;
      this.remember();this.direction=direction;this.page=0;this.clear_selection();this.draw();this.remember();
    }
    set_owner(fn) {
      if (this.fn!==fn) {this.page=0;this.clear_selection();}
      this.fn=fn;this.draw();
    }
    groups() {
      const index=this.direction==='out'?this.outgoing:this.incoming;
      return [...(index?.get(this.fn?.id)?.values() || [])];
    }
    label(fn) {return fn.path+' · L'+fn.line;}
    identity(row) {return JSON.stringify([row.uri,row.name,row.line,row.column]);}
    clear_selection() {this.selection=undefined;this.info.replaceChildren();}
    pin(kind,row) {
      this.remember();this.selection=[kind,this.identity(row)];this.show_selection();this.highlight();this.remember();
    }
    restore_selection(selection) {
      this.selection=selection;
      if (selection) {
        const match=this.groups().findIndex(g=>[g.fn,...g.sites].some(r=>r && this.identity(r)===selection[1]));
        if (match!==-1 && this.page!==Math.floor(match/page_size)) {
          this.page=Math.floor(match/page_size);this.draw();
        }
      }
      this.show_selection();this.highlight();
    }
    node_actions(fn) {
      const t=this.t;
      return [[t('打开定义','Open definition'),()=>this.reveal(fn)],
        [t('查看被调函数','Show callees'),()=>this.choose(fn.id,'out')],
        [t('查看调用方','Show callers'),()=>this.choose(fn.id,'in')],
        [t('查看函数流程','Show control flow'),()=>this.choose(fn.id,'flow')]];
    }
    endpoints(group) {
      const peer=group.fn?.name || group.sites[0].name;
      return (this.direction==='in'?[peer,this.fn.name]:[this.fn.name,peer]).join(' → ');
    }
    group_actions(group) {
      const actions=group.sites.map(site=>[this.t('打开调用点','Open call site')+' · '+this.label(site)+':'+(site.column+1),()=>this.reveal(site)]);
      if (group.fn) actions.push(...this.node_actions(group.fn));
      else if (!group.sites[0].targets?.length && group.sites[0].direction==='call')
        actions.push([this.t('查找定义','Find definition'),()=>this.find_definition(group.sites[0])]);
      return actions;
    }
    show_selection() {
      this.info.replaceChildren();if (!this.selection) return;
      const [kind,key]=this.selection;
      if (kind==='definition') {
        const fn=[...this.by_id.values()].find(row=>this.identity(row)===key);
        if (fn) this.info.append(el('div','pan-selection',el('strong','',fn.name),el('small','',this.label(fn)),
          ...this.node_actions(fn).map(([label,action])=>button(label,action))));
      } else {
        const group=this.groups().find(g=>this.identity(g.sites[0])===key);
        if (!group) return;
        this.info.append(el('div','pan-selection',el('strong','',this.endpoints(group))));
        for (const site of group.sites) this.info.append(el('div','pan-link',el('code','',site.name+'('+site.args+')'),
          button(this.label(site)+':'+(site.column+1),()=>this.reveal(site))));
      }
    }
    definition(fn,owner=false) {
      const node=button(el('strong','',fn.name),()=>this.pin('definition',fn),'diagram-node function-node');
      const role=owner?this.t('当前函数','Current function'):this.direction==='out'?this.t('被调函数','Callee'):this.t('调用方','Caller');
      node.append(el('small','',role));node.dataset.tip=role+' · '+fn.name+'\n'+this.label(fn);
      node.setAttribute('aria-label',node.dataset.tip);node.dataset.definition=String(fn.id);
      node.ondblclick=()=>this.reveal(fn);D.actions(node,()=>this.node_actions(fn));
      if (owner) {node.classList.add('function-owner');node.setAttribute('aria-current','true');}
      return node;
    }

    terminal(group) {
      const site=group.sites[0];
      const directions={in:this.t('接收自','Receive from'),out:this.t('发送至','Send to'),access:this.t('访问','Access')};
      let kind=this.t('当前索引中未找到实现','No implementation in this index');
      if (site.object) kind=directions[site.direction]+' '+site.object;
      if (site.direction==='unexpanded') kind=this.t('未展开的宏','Unexpanded macro');
      if (site.direction==='indirect') kind=this.t('间接调用 · 目标待核对','Indirect call · check target');
      const candidates=site.targets?.length>1;
      if (candidates) kind=this.t('存在多个候选定义','Multiple candidate definitions');
      const card=el('div','diagram-node function-node function-terminal',el('strong','',site.name),el('small','',kind));
      card.dataset.tip=kind+'\n'+site.name+'('+site.args+')\n'+this.label(site);card.tabIndex=0;
      card.setAttribute('aria-label',card.dataset.tip);
      card.onclick=e=>{if (!e.target.closest('button,summary')) this.pin('terminal',site);};
      card.onkeydown=e=>{if (e.target===card && ['Enter',' '].includes(e.key)) {e.preventDefault();this.pin('terminal',site);}};
      card.ondblclick=e=>{if (!e.target.closest('button,summary')) this.reveal(site);};
      D.actions(card,()=>this.group_actions(group));
      if (candidates) {
        const options=el('details','function-candidates',el('summary','',this.t('候选定义','Candidates')+' ('+site.targets.length+')'));
        card.append(options);options.addEventListener('toggle',()=>{
          if (options.open && options.childElementCount===1) this.add_candidates(options,site.targets,0);
          this.draw_wires();
        });
      } else if (site.direction==='call' && !site.targets?.length) {
        const find=button(this.t('查找定义','Find definition'),()=>this.find_definition(site),'function-lookup');
        find.title=this.t('通过语言服务查找定义','Find the definition with the language service');card.append(find);
      }
      return card;
    }

    add_candidates(options,ids,start) {
      const end=Math.min(start+12,ids.length);
      for (const id of ids.slice(start,end)) {const fn=this.by_id.get(id);if (fn) options.append(this.definition(fn));}
      if (end===ids.length) return;
      const more=button(this.t('更多候选','More candidates'),()=>{
        more.remove();this.add_candidates(options,ids,end);this.draw_wires();
      });options.append(more);
    }

    site_button(site) {
      const label='L'+site.line;
      const link=button(label,()=>this.reveal(site),'function-site');
      link.title=site.name+'('+site.args+') · '+site.path+' '+label+
        (site.conditional?' · '+this.t('条件编译','Conditional'):'');
      link.setAttribute('aria-label',this.t('打开调用点','Open call site')+' · '+link.title);
      link.dataset.site=String(site.id);
      return link;
    }

    relation(group,index) {
      const list=el('div','function-site-group');
      const current=group.sites.findIndex(site=>site.id===this.active_site);
      const shown=Math.max(sites_per_group,current+1);
      list.append(...group.sites.slice(0,shown).map(site=>this.site_button(site)));
      if (shown<group.sites.length) {
        const more=button('+'+(group.sites.length-shown),()=>{
          more.replaceWith(...group.sites.slice(shown).map(site=>this.site_button(site)));this.draw_wires();
        });
        more.title=this.t('显示其余调用点','Show remaining call sites');list.append(more);
      }
      const peer=group.fn?this.definition(group.fn):this.terminal(group);
      if (group.fn?.id===this.fn.id) peer.append(el('small','',this.t('递归','Recursive')));
      if (group.sites.every(site=>site.conditional)) peer.append(el('small','',this.t('条件编译','Conditional')));
      list.style.gridRow=peer.style.gridRow=String(index+1);list.style.gridColumn='2';
      peer.style.gridColumn=this.direction==='out'?'3':'1';
      this.grid.append(list,peer);this.links.push({peer,list,group});
    }

    paginate(groups) {
      this.footer.replaceChildren();const count=Math.ceil(groups.length/page_size);
      if (count<2) return;
      const move=step=>{this.page+=step;this.draw();};
      const prev=button(this.t('上一页','Previous'),()=>move(-1)),next=button(this.t('下一页','Next'),()=>move(1));
      prev.disabled=this.page===0;next.disabled=this.page+1===count;
      this.footer.append(prev,el('span','',(this.page+1)+' / '+count),next);
    }

    draw() {
      this.out.setAttribute('aria-pressed',String(this.direction==='out'));
      this.inc.setAttribute('aria-pressed',String(this.direction==='in'));
      this.grid.replaceChildren();this.links=[];this.layer=undefined;this.footer.replaceChildren();
      if (!this.fn) {this.grid.append(el('p','function-empty',this.t('未识别到函数。','No indexed functions.')));return;}
      const groups=this.groups();this.page=Math.min(this.page,Math.max(0,Math.ceil(groups.length/page_size)-1));
      const slice=groups.slice(this.page*page_size,(this.page+1)*page_size);
      this.owner=this.definition(this.fn,true);
      this.owner.style.gridColumn=this.direction==='out'?'1':'3';this.owner.style.gridRow='1 / span '+Math.max(1,slice.length);
      this.grid.append(this.owner);
      if (!slice.length) {
        const note=el('p','function-empty',this.direction==='out'?this.t('未识别到调用点。','No indexed calls.'):
          this.t('未识别到调用方。','No indexed callers.'));
        note.style.gridColumn=this.direction==='out'?'3':'1';note.style.gridRow='1';this.grid.append(note);
      }
      slice.forEach((group,index)=>this.relation(group,index));
      this.paginate(groups);this.prepare_wires();this.highlight();
    }

    prepare_wires() {
      this.layer=D.layer('function-wires');this.grid.prepend(this.layer.root);this.draw_wires();
    }

    /** 路径端点由实际卡片边界决定，窄栏、字体缩放及折叠候选都使用同一几何。 */
    draw_wires() {
      if (!this.layer) return;
      this.layer.root.querySelectorAll('g').forEach(g=>g.remove());
      const box=this.grid.getBoundingClientRect();if (!box.width || !box.height) return;
      const scale=this.camera.scale;
      for (const {peer,list,group} of this.links) {
        const outgoing=this.direction==='out',from=(outgoing?this.owner:peer).getBoundingClientRect();
        const to=(outgoing?peer:this.owner).getBoundingClientRect();
        const x=(from.right-box.left)/scale,y=(from.top+from.height/2-box.top)/scale,end=(to.left-box.left)/scale,b=(to.top+to.height/2-box.top)/scale;
        const labels=list.getBoundingClientRect(),cx=(labels.left+labels.width/2-box.left)/scale,cy=(labels.top+labels.height/2-box.top)/scale;
        const mid_from=(x+cx)/2,mid_to=(cx+end)/2;
        const d='M '+x+' '+y+' C '+mid_from+' '+y+', '+mid_from+' '+cy+', '+cx+' '+cy+
          ' C '+mid_to+' '+cy+', '+mid_to+' '+b+', '+end+' '+b;
        const site=group.sites[0],details=group.sites.slice(0,sites_per_group).map(s=>this.label(s)).join('\n');
        const line=D.wire(this.layer,{d,classes:'function-edge',kind:group.fn?'call':'ref',key:site.id,
          label:this.endpoints(group)+'\n'+details,pick:()=>this.pin('edge',site)});
        line.classList.toggle('terminal-edge',!group.fn || group.sites.every(site=>site.conditional));
        D.actions(line,()=>this.group_actions(group));
        line.ondblclick=()=>this.reveal(group.sites.find(s=>s.id===this.active_site) || site);
      }
      this.highlight();
    }

    /** 源码选区不触发往返导航；同一行多个调用按 UTF-16 列就近匹配。 */
    site_at(uri,line,column,groups=this.groups()) {
      const sites=groups.flatMap(group=>group.sites).filter(site=>site.uri===uri && site.line===line);
      if (sites.length<2) return sites[0];
      if (!Number.isInteger(column)) return;
      return sites.filter(site=>site.column<=column).sort((a,b)=>b.column-a.column)[0];
    }
    follow(site) {
      if (this.active_site===site?.id) return;
      this.active_site=site?.id;
      if (site && !this.grid.querySelector('[data-site="'+site.id+'"]')) {
        const index=this.groups().findIndex(group=>group.sites.some(item=>item.id===site.id));
        if (index>=0) {this.page=Math.floor(index/page_size);this.draw();return;}
      }
      this.highlight();
    }
    highlight() {
      for (const link of this.grid.querySelectorAll('[data-site]')) {
        link.setAttribute('aria-current',Number(link.dataset.site)===this.active_site?'location':'false');
      }
      const [kind,key]=this.selection || [];
      for (const card of this.grid.querySelectorAll('[data-definition]')) {
        const row=this.by_id.get(Number(card.dataset.definition));
        card.setAttribute('aria-pressed',String(kind==='definition' && this.identity(row)===key));
      }
      for (const {peer,group} of this.links || []) {
        const site=group.sites[0],same=this.identity(site)===key;
        const edge=this.layer?.root.querySelector('[data-edge="'+site.id+'"]');
        edge?.classList.toggle('current-edge',group.sites.some(s=>s.id===this.active_site));
        edge?.setAttribute('aria-pressed',String(kind==='edge' && same));
        peer.classList.toggle('endpoint',kind==='edge' && same);
        if (!group.fn) peer.setAttribute('aria-pressed',String(kind==='terminal' && same));
      }
      this.owner?.classList.toggle('endpoint',kind==='edge');
    }
  }
  return {mount:options=>new function_graph(options)};
})();
