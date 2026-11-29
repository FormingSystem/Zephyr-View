'use strict';

/** 以焦点函数的直接关系构图。节点使用工程索引的声明 ID，箭线使用调用点 ID。 */
globalThis.ZephyrProjectFunctionGraph=(()=>{
  const {el,button}=ThreadStudioUI;
  const svg_ns='http://www.w3.org/2000/svg', page_size=5, sites_per_group=4;
  function svg(name,attrs) {
    const node=document.createElementNS(svg_ns,name);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
    return node;
  }

  /** 不同调用点分别保留位置；只有索引确认是同一声明时才共用函数节点。 */
  function add_relation(groups,key,fn,site) {
    if (!groups.has(key)) groups.set(key,{fn,sites:[]});
    groups.get(key).sites.push(site);
  }

  class function_graph {
    constructor({t,choose,reveal,find_definition}) {
      Object.assign(this,{t,choose,reveal,find_definition});this.direction='out';this.page=0;
      this.root=el('section','function-graph');this.toolbar=el('nav','function-graph-tools');
      this.grid=el('div','function-graph-grid');this.footer=el('div','function-graph-pages');
      this.root.append(this.toolbar,this.grid,this.footer);
      this.root.setAttribute('aria-label',t('函数调用图','Function call graph'));
      this.out=button(t('被调函数','Callees'),()=>this.change_direction('out'));
      this.inc=button(t('调用方','Callers'),()=>this.change_direction('in'));
      this.toolbar.setAttribute('aria-label',t('调用方向','Call direction'));
      this.toolbar.append(this.inc,this.out);
      this.resize=new ResizeObserver(()=>this.draw_wires());this.resize.observe(this.grid);
      this.marker='function-arrow-'+Math.random().toString(36).slice(2);
    }

    /** 每次刷新按当前索引重建反向邻接表，同名多候选不会被当成已确认的调用方。 */
    set_model(functions) {
      this.by_id=new Map(functions.map(fn=>[fn.id,fn]));this.incoming=new Map();this.outgoing=new Map();
      for (const caller of functions) {
        const groups=new Map();this.outgoing.set(caller.id,groups);
        for (const site of caller.calls) {
          const target=site.targets?.length===1?this.by_id.get(site.targets[0]):undefined;
          add_relation(groups,target?'fn:'+target.id:'site:'+site.id,target,site);
          if (!target) continue;
          if (!this.incoming.has(target.id)) this.incoming.set(target.id,new Map());
          add_relation(this.incoming.get(target.id),caller.id,caller,site);
        }
      }
    }

    change_direction(direction) {
      if (this.direction===direction) return;
      this.direction=direction;this.page=0;this.draw();
    }
    set_owner(fn) {
      if (this.fn?.id!==fn?.id) this.page=0;
      this.fn=fn;this.draw();
    }
    groups() {
      const index=this.direction==='out'?this.outgoing:this.incoming;
      return [...(index?.get(this.fn?.id)?.values() || [])];
    }
    label(fn) {return fn.path+' · L'+fn.line;}
    definition(fn,owner=false) {
      const node=button(el('strong','',fn.name),()=>owner?this.reveal(fn):this.choose(fn.id),'function-node');
      node.append(el('small','',this.label(fn)));
      node.title=this.t('打开定义','Open definition')+' · '+fn.name+' · '+this.label(fn);node.dataset.definition=String(fn.id);
      if (owner) {node.classList.add('function-owner');node.setAttribute('aria-current','true');}
      return node;
    }

    terminal(site) {
      const directions={in:this.t('接收自','Receive from'),out:this.t('发送至','Send to'),access:this.t('访问','Access')};
      let kind=this.t('当前索引中未找到实现','No implementation in this index');
      if (site.object) kind=directions[site.direction]+' '+site.object;
      if (site.direction==='unexpanded') kind=this.t('未展开的宏','Unexpanded macro');
      if (site.direction==='indirect') kind=this.t('间接调用 · 目标待核对','Indirect call · check target');
      const candidates=site.targets?.length>1;
      if (candidates) kind=this.t('存在多个候选定义','Multiple candidate definitions');
      const card=el('div','function-node function-terminal',el('strong','',site.name+'('+site.args+')'),el('small','',kind));
      card.title=site.name+'('+site.args+')';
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
      const peer=group.fn?this.definition(group.fn):this.terminal(group.sites[0]);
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
      const marker=svg('marker',{id:this.marker,viewBox:'0 0 10 10',refX:9,refY:5,markerUnits:'userSpaceOnUse',markerWidth:11,markerHeight:11,orient:'auto'});
      marker.append(svg('path',{d:'M 1 1 L 9 5 L 1 9',class:'function-arrowhead'}));
      const defs=svg('defs',{});defs.append(marker);
      this.layer=svg('svg',{class:'function-wires','aria-hidden':'true'});this.layer.append(defs);
      this.grid.prepend(this.layer);this.draw_wires();
    }

    /** 路径端点由实际卡片边界决定，窄栏、字体缩放及折叠候选都使用同一几何。 */
    draw_wires() {
      if (!this.layer) return;
      this.layer.querySelectorAll('g').forEach(g=>g.remove());
      const box=this.grid.getBoundingClientRect();if (!box.width || !box.height) return;
      for (const {peer,list,group} of this.links) {
        const outgoing=this.direction==='out',from=(outgoing?this.owner:peer).getBoundingClientRect();
        const to=(outgoing?peer:this.owner).getBoundingClientRect();
        const x=from.right-box.left,y=from.top+from.height/2-box.top,end=to.left-box.left,b=to.top+to.height/2-box.top;
        const labels=list.getBoundingClientRect(),cx=labels.left+labels.width/2-box.left,cy=labels.top+labels.height/2-box.top;
        const mid_from=(x+cx)/2,mid_to=(cx+end)/2;
        const d='M '+x+' '+y+' C '+mid_from+' '+y+', '+mid_from+' '+cy+', '+cx+' '+cy+
          ' C '+mid_to+' '+cy+', '+mid_to+' '+b+', '+end+' '+b;
        const line=svg('g',{class:'function-edge','data-edge':group.sites[0].id});
        line.classList.toggle('terminal-edge',!group.fn || group.sites.every(site=>site.conditional));
        line.classList.toggle('current-edge',group.sites.some(site=>site.id===this.active_site));
        const ink=svg('path',{d,class:'function-edge-ink','marker-end':'url(#'+this.marker+')'});
        const hit=svg('path',{d,class:'function-edge-hit'});
        const title=svg('title',{});title.textContent=group.sites.slice(0,sites_per_group).map(s=>s.name+'(…) · L'+s.line).join('\n')+
          (group.sites.length>sites_per_group?' (+'+(group.sites.length-sites_per_group)+')':'');
        line.append(title,ink,hit);hit.addEventListener('click',()=>{
          this.reveal(group.sites.find(site=>site.id===this.active_site) || group.sites[0]);
        });this.layer.append(line);
      }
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
      for (const {group} of this.links) this.layer?.querySelector('[data-edge="'+group.sites[0].id+'"]')
        ?.classList.toggle('current-edge',group.sites.some(site=>site.id===this.active_site));
    }
  }
  return {mount:options=>new function_graph(options)};
})();
