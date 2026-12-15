'use strict';

/** A reading path is an explicit choice of call sites, not the runtime stack. */
globalThis.ZephyrCallNavigation=(()=>{
  const position=site=>'L'+site.line+':'+(site.column+1);

  class navigation {
    constructor(view) {
      const {el}=ThreadStudioUI;
      this.view=view;
      this.plot=view.control;
      this.t=view.t;
      this.path=[];
      this.root=el('nav','pan-call-path');
      this.root.hidden=true;
      this.root.setAttribute('aria-label',this.t('调用路径','Call path'));
      this.plot.viewport.before(this.root);
      this.root.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || !this.drawer) return;
        event.stopPropagation();
        this.toggle(this.drawer);
      });
    }

    sync() {
      const {model,selected,inline}=this.view;
      if (this.model!==model) {
        this.model=model;
        this.index=this.pending=this.buttons=this.drawer=undefined;
        this.path=[];
        this.root.replaceChildren();
      }
      if (inline && model && selected!==undefined) {
        this.index??=ZephyrCallPath.index(model);
        if (this.path.at(-1)?.fn.id!==selected) {
          this.pending=undefined;
          this.reset(this.index.path(selected));
        }
      }
      this.visibility();
    }

    visibility() {
      this.root.hidden=!this.view.inline || !this.path.length || !this.plot.relationshipsVisible;
      if (this.root.hidden && this.drawer) {
        this.drawer=undefined;
        this.render();
      }
    }

    reset(path) {
      this.path=path;
      this.expanded=false;
      this.drawer=this.selectedSite=undefined;
      this.render();
    }

    snapshot() {
      if (this.model) return {revision:this.model.revision,steps:this.path.map(({fn,via})=>[fn.id,via?.id]),
        selected:this.selectedSite?.id};
    }

    restore(snapshot) {
      if (!snapshot || snapshot.revision!==this.model?.revision || snapshot.steps.at(-1)?.[0]!==this.view.selected) return;
      const path=[];
      for (const [id,site] of snapshot.steps) {
        const fn=this.view.by_id.get(id);
        const via=path.at(-1)?.fn.calls?.find(call=>call.id===site && call.targets?.[0]===id);
        if (!fn || (path.length && !via)) return;
        path.push({fn,via});
      }
      this.reset(path);
      this.selectedSite=path.at(-1)?.fn.calls?.find(site=>site.id===snapshot.selected);
    }

    // Set the path before choose(): a cached graph can be drawn synchronously.
    go(path,site) {
      const view=this.view,fn=path.at(-1).fn;
      view.bookmark();
      view.focus=undefined;
      this.reset(path);
      this.pending=site;
      view.choose(fn.id);
      if (this.pending && this.plot.data) this.ready();
      view.reveal(site || fn);
      view.bookmark();
    }

    canEnter(owner,site,target) {
      return this.index?.down(owner.id).some(group=>group.fn===target && group.sites.includes(site));
    }

    enter(target,site,inlinePath=[]) {
      const path=this.path.slice();
      for (const id of inlinePath) {
        const via=path.at(-1).fn.calls.find(call=>call.id===id);
        const fn=this.view.by_id.get(via?.targets?.[0]);
        if (!fn || via.targets.length!==1) return;
        path.push({fn,via});
      }
      if (!this.canEnter(path.at(-1).fn,site,target)) return;
      const repeated=path.findIndex(row=>row.fn===target);
      if (repeated!==-1) return this.go(path.slice(0,repeated+1),path[repeated+1]?.via || site);
      this.go([...path,{fn:target,via:site}]);
    }

    backTo(index) {
      const via=this.path[index+1]?.via;
      if (via) this.go(this.path.slice(0,index+1),via);
      else {
        this.plot.readFromEntry();
        this.view.reveal(this.path[index].fn);
      }
    }

    callerPath(fn) {
      // Keep the chosen prefix when going back through a multiply-called parent.
      const at=this.path.findIndex(step=>step.fn===fn);
      if (at>=0) return this.path.slice(0,at+1);
      const path=this.index.path(fn.id);
      const loop=path.findIndex(step=>step.fn.id===this.view.selected);
      return path.slice(loop+1);
    }

    ready() {
      if (!this.view.inline || !this.path.length) return;
      const site=this.pending;
      this.pending=undefined;
      if (site) this.locate(site);
      else this.follow(this.plot.data?.nodes.get(this.plot.selected));
      if (this.drawer) this.render();
    }

    locate(site) {
      const plot=this.plot;
      const find=()=>{
        for (const n of plot.data?.nodes.values() || [])
          if (!n.inlineFold && !n.row.inlinePath?.length && n.row.sites?.includes(site)) return n;
      };
      let node=find();
      if (!node && plot.collapsedBlocks.size) {
        plot.collapsedBlocks.clear();
        plot.inlineChanged();
        node=find();
      }
      this.selectedSite=site;
      if (node) plot.select(node.key,true,false);
      this.highlight();
    }

    follow(node,cursor) {
      if (!this.view.inline) return;
      const sites=node && !node.row.inlinePath?.length?node.row.sites || []:[];
      const exact=cursor && sites.find(site=>site.line===cursor.line && site.column<=cursor.column &&
        cursor.column<site.column+site.name.length);
      this.selectedSite=exact || (sites.includes(this.selectedSite)?this.selectedSite:sites.length===1?sites[0]:undefined);
      this.highlight();
    }

    highlight() {
      if (!this.drawer) return;
      const active=this.drawer==='up'?this.path.at(-1)?.via:this.selectedSite;
      for (const [site,button] of this.buttons) button.setAttribute('aria-pressed',String(site===active));
    }

    action(text,fn,cls) {
      const node=ThreadStudioUI.button(text,()=>{
        if (this.root.contains(node) && !this.root.hidden && this.model===this.view.model) fn();
      },cls);
      return node;
    }

    toggle(direction) {
      this.drawer=this.drawer===direction?undefined:direction;
      this.render();
      this.root.querySelector('.call-'+direction).focus({preventScroll:true});
    }

    render() {
      const {el}=ThreadStudioUI;
      const current=this.path.at(-1);
      if (!current) return;
      const id=current.fn.id,up=this.index.up(id),down=this.index.down(id);
      const bar=el('div','call-bar');
      const parent=this.action(this.t('上一层','Up one level'),()=>{
        if (current.via) this.backTo(this.path.length-2);
        else if (this.drawer!=='up') this.toggle('up');
      },'call-parent');
      parent.disabled=!current.via && !up.length;
      const picker=(label,direction,count)=>{
        const button=this.action(label+' '+count,()=>this.toggle(direction),'call-'+direction);
        button.setAttribute('aria-expanded',String(direction===this.drawer));
        button.disabled=!count;
        return button;
      };
      const trail=this.trail();
      bar.append(parent,picker(this.t('调用来源','Callers'),'up',up.length),trail,
        picker(this.t('下一层','Next level'),'down',down.length));
      this.root.replaceChildren(bar);
      this.buttons=new Map();
      if (this.drawer) {
        const callers=this.drawer==='up',states=new Map();
        if (!callers) for (const node of this.plot.functionBody?.data.nodes.values() || []) {
          for (const site of node.row.sites) if (node.compileState) states.set(site,node.compileState);
        }
        const list=el('div','call-list');
        for (const group of callers?up:down) list.append(this.group(group,callers,states));
        this.root.append(list);
        this.highlight();
      }
      trail.scrollLeft=trail.scrollWidth;
    }

    trail() {
      const {el}=ThreadStudioUI;
      const trail=el('div',this.expanded?'call-trail expanded':'call-trail');
      const last=this.path.length-1;
      for (const [i,{fn,via}] of this.path.entries()) {
        if (last>3 && !this.expanded && i>0 && i<last-1) {
          if (i===1) trail.append(this.action('… '+(last-2)+this.t(' 层',' levels'),()=>{
            this.expanded=true;
            this.render();
            this.root.querySelector('.call-trail').scrollLeft=0;
          },'call-more'));
          continue;
        }
        if (via) {
          const line=el('span','call-link','L'+via.line);
          line.title=via.path+' · '+position(via);
          trail.append(line);
        }
        const level=this.action(fn.name,()=>this.backTo(i),'call-level');
        level.dataset.fn=fn.id;
        level.title=this.view.label(fn);
        const entry=this.index.entry(fn.id);
        if (entry && entry!==fn.name) level.prepend(el('small','call-entry',entry));
        if (i===last) level.setAttribute('aria-current','step');
        trail.append(level);
      }
      return trail;
    }

    group(group,callers,states) {
      const {el}=ThreadStudioUI;
      const {fn,name,sites,reason}=group;
      const row=el('div','call-group');
      const chosen=()=>sites.length===1?sites[0]:sites.find(s=>s===(callers?this.path.at(-1).via:this.selectedSite));
      const prompt=el('small','call-prompt',this.t('请选择调用位置','Choose a call site'));
      prompt.hidden=true;
      const select=callback=>{
        const site=chosen();
        if (site) return callback(site);
        prompt.hidden=false;
        this.buttons.get(sites[0]).focus();
      };
      const origin=site=>{
        this.view.bookmark();
        this.path=[...this.callerPath(fn),{fn:this.view.by_id.get(this.view.selected),via:site}];
        this.expanded=false;
        this.render();
        this.view.bookmark();
      };
      const recursive=fn && fn.id===this.view.selected;
      const open=site=>{
        if (recursive) return this.openSite(site);
        if (callers) return origin(site);
        this.enter(fn,site);
      };
      const label=fn?this.action(name,()=>select(open),'call-name'):el('span','call-name',name);
      const description=recursive?this.t('递归调用','Recursive call'):fn?fn.path:this.reason(reason,sites[0]);
      label.title=fn?this.view.label(fn):description;
      row.append(label,el('small','call-file',description));
      const choices=el('div','call-sites');
      for (const site of sites) {
        const item=this.action(position(site),()=>{
          if (callers) return open(site);
          prompt.hidden=true;
          this.openSite(site);
        },'call-site');
        this.buttons.set(site,item);
        item.dataset.site=site.id;
        item.title=site.path+' · '+position(site);
        const state=states.get(site);
        if (state) {
          item.dataset.compileState=state;
          if (state==='inactive') item.title+=' · '+this.t('当前构建已裁剪','Excluded from this build');
          if (state==='unknown') item.title+=' · '+this.t('编译条件待确认','Build condition unknown');
        }
        choices.append(item);
      }
      row.append(choices);
      if (callers && !recursive) row.append(this.action(this.t('上溯','Go to caller'),()=>select(site=>this.go(this.callerPath(fn),site)),'call-ascend'));
      row.append(prompt);
      return row;
    }

    openSite(site) {
      this.locate(site);
      this.view.reveal(site);
      this.view.bookmark();
    }

    reason(key,site) {
      const labels={
        ambiguous:['多个候选定义','Multiple definitions'],indirect:['间接调用','Indirect call'],
        macro:['宏未展开','Unexpanded macro'],library:['静态库','Static library'],unresolved:['未解析','Unresolved']
      };
      return site.linkedArchive || this.t(...labels[key]);
    }
  }

  return {mount:view=>new navigation(view)};
})();
