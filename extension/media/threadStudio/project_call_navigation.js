'use strict';

/** A reading path is an explicit choice of call sites, not the runtime stack. */
globalThis.ZephyrCallNavigation=(()=>{
  const position=site=>'L'+site.line+':'+(site.column+1);
  const {identity}=ZephyrCallPath;

  // Call arrays belong to one index revision. Keep only the lines on which
  // a particular callee needs a column to disambiguate its occurrences.
  const duplicateLines=new WeakMap();
  function linkLabel(calls,via) {
    let repeated=duplicateLines.get(calls);
    if (!repeated) {
      const seen=new Set();
      repeated=new Set();
      for (const site of calls) {
        const key=site.line+' '+site.name;
        if (seen.has(key)) repeated.add(key);
        else seen.add(key);
      }
      duplicateLines.set(calls,repeated);
    }
    return repeated.has(via.line+' '+via.name)?position(via):'L'+via.line;
  }

  // Leave enough space for a decision and two ordinary calls. A narrow editor
  // temporarily constrains a custom width without forgetting it on return.
  function callDivider(root,t,reframe) {
    const grip=ThreadStudioUI.el('div','call-divider');
    const panel=root.parentElement;
    const minimum=280;
    const maximum=()=>Math.max(minimum,Math.min(720,panel.clientWidth-520));
    grip.tabIndex=0;
    grip.title=t('拖动调整调用列表宽度，双击还原','Drag to resize the call list. Double-click to reset.');
    grip.setAttribute('role','separator');
    grip.setAttribute('aria-label',t('调用列表宽度','Call list width'));
    grip.setAttribute('aria-orientation','vertical');
    grip.setAttribute('aria-valuemin',String(minimum));
    root.after(grip);
    const measure=()=>{
      if (!grip.offsetWidth) return;
      const width=root.offsetWidth;
      grip.setAttribute('aria-valuenow',String(width));
      grip.setAttribute('aria-valuemax',String(maximum()));
      grip.setAttribute('aria-valuetext',width+' px');
    };
    function resize(width,limit=maximum()) {
      if (width===undefined) panel.style.removeProperty('--call-width');
      else panel.style.setProperty('--call-width',Math.max(minimum,Math.min(limit,Math.round(width)))+'px');
    }
    let origin,limit;
    grip.addEventListener('pointerdown',event=>{
      if (!event.isPrimary || event.button!==0) return;
      event.preventDefault();
      origin=root.offsetWidth-event.clientX;
      limit=maximum();
      grip.focus({preventScroll:true});
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove',event=>{
      if (grip.hasPointerCapture(event.pointerId)) resize(origin+event.clientX,limit);
    });
    grip.addEventListener('lostpointercapture',reframe);
    grip.addEventListener('dblclick',()=>{resize();reframe();});
    grip.addEventListener('keydown',event=>{
      const width=root.offsetWidth;
      const keys={ArrowLeft:width-16,ArrowRight:width+16,Home:minimum,End:maximum(),Enter:undefined};
      if (!Object.hasOwn(keys,event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      resize(keys[event.key]);
      reframe();
    });
    return measure;
  }

  class navigation {
    constructor(view) {
      const {el}=ThreadStudioUI;
      this.view=view;
      this.plot=view.control;
      this.frameCenter=innerWidth/2;
      this.plot.camera.onResize=()=>this.reframe();
      this.t=view.t;
      this.path=[];
      this.callerReturns=[];
      this.states=new Map();
      this.groups=new Set();
      this.pressed=new WeakMap();
      this.sources=ZephyrCallSources.mount(this);
      this.work=ZephyrWorkLinks.mount(this);
      this.pins=ZephyrPathPins.mount(this);
      this.root=el('nav','pan-call-path');
      this.root.hidden=true;
      this.root.setAttribute('aria-label',this.t('调用路径','Call path'));
      this.plot.viewport.before(this.root);
      this.measureDivider=callDivider(this.root,this.t,()=>{
        this.reframe();
        this.highlight();
      });
      this.root.addEventListener('keydown',event=>{
        if (event.key!=='Escape' || event.isComposing || !this.drawer) return;
        event.stopPropagation();
        const back=this.root.querySelector('.call-diff-back,.call-filter-back,.call-direct[aria-keyshortcuts="Escape"]');
        if (back) return back.click();
        this.toggle(this.drawer);
      });
    }

    sync() {
      const {model,selected,inline}=this.view;
      if (this.model!==model) {
        if (this.path.length) this.resume=this.snapshot();
        this.model=model;
        this.pins.sync(model);
        this.sources.reset();
        this.groups.clear();
        this.work.crossing=undefined;
        this.index=this.pending=this.pendingList=this.buttons=this.drawer=undefined;
        this.path=[];
        this.callerReturns=[];
        this.root.replaceChildren();
      }
      if (inline && model && selected!==undefined) {
        this.index??=ZephyrCallPath.index(model);
        if (this.path.at(-1)?.fn.id!==selected) {
          this.pending=undefined;
          if (!this.restore(this.resume)) this.reset(this.index.path(selected));
          this.resume=undefined;
        }
      }
      this.visibility();
    }

    visibility() {
      this.root.hidden=!this.view.inline || !this.path.length || !this.plot.relationshipsVisible;
      if (this.root.hidden && this.drawer) {
        this.drawer=undefined;
        this.sources.cancel();
        this.render();
      }
    }

    reset(path,callerReturns=[]) {
      this.path=path;
      this.callerReturns=callerReturns;
      this.pins.cancel();
      this.pending=this.pendingList=undefined;
      this.work.crossing=undefined;
      this.sources.cancel();
      this.expanded=false;
      this.drawer=this.selectedSite=this.recursivePreview=undefined;
      this.render();
    }

    snapshot(path=this.path) {
      if (this.model) return {app:this.model.applicationUri,steps:path.map(({fn,via})=>[identity(fn),identity(via)]),
        selected:identity(this.selectedSite)};
    }

    resumesTarget() {
      const {model,selected,by_id}=this.view;
      return !!this.resume && this.resume.app===model?.applicationUri &&
        this.resume.steps.at(-1)?.[0]===identity(by_id.get(selected));
    }

    restore(snapshot) {
      // Refresh can renumber every handle. Bind each link again from the target,
      // abandoning the saved route if even one call no longer resolves uniquely.
      if (!snapshot || !this.index || snapshot.app!==this.model.applicationUri) return false;
      const target=this.view.by_id.get(this.view.selected),{steps}=snapshot;
      if (!target || steps.at(-1)?.[0]!==identity(target)) return false;
      const path=[{fn:target}];
      for (let i=steps.length-1;i>0;i--) {
        const previous=this.index.up(path.at(-1).fn.id).filter(group=>identity(group.fn)===steps[i-1][0]);
        if (previous.length!==1) return false;
        const matches=previous[0].sites.filter(site=>identity(site)===steps[i][1]);
        if (matches.length!==1) return false;
        path.at(-1).via=matches[0];
        path.push({fn:previous[0].fn});
      }
      path.reverse();
      const site=snapshot.selected && target.calls?.find(item=>identity(item)===snapshot.selected);
      this.pins.walk?.ascend(path,site);
      this.reset(path);
      this.selectedSite=site;
      return true;
    }

    // Set the path before choose(): a cached graph can be drawn synchronously.
    go(path,site,{callerReturns,restoreCaller}={}) {
      const view=this.view,fn=path.at(-1).fn;
      view.bookmark();
      view.focus=undefined;
      this.pins.walk?.ascend(path,site);
      // Walkthroughs re-resolve the same steps. Carry the filter only when
      // returning along the exact prefix, never through a comparison.
      const returning=site && !this.pins.walk?.pin && this.path[path.length]?.via===site &&
        path.every(({fn,via},i)=>this.path[i].fn===fn && this.path[i].via===via);
      const reading=restoreCaller || (returning && this.path[path.length].reading);
      this.reset(returning?this.path.slice(0,path.length):path,callerReturns);
      this.pending=site;
      this.pendingList=reading;
      view.choose(fn.id);
      if ((this.pending || this.pendingList) && this.plot.data) this.ready();
      // The native editor opens asynchronously after the list regains focus.
      view.reveal(site || fn,Boolean(reading));
      view.bookmark();
    }

    // Explicitly choosing another route supersedes a temporary single-path
    // walk. A comparison keeps its own return point through side trips.
    leaveSinglePath() {
      if (this.pins.walk && !this.pins.walk.pin) this.pins.walk=undefined;
    }

    canEnter(owner,site,target) {
      return this.index?.down(owner.id).some(group=>group.fn===target && group.sites.includes(site));
    }

    enter(target,site,inlinePath=[],reading) {
      const path=this.path.slice();
      for (const id of inlinePath) {
        const via=path.at(-1).fn.calls.find(call=>call.id===id);
        const fn=this.view.by_id.get(via?.targets?.[0]);
        if (!fn || via.targets.length!==1) return;
        path.push({fn,via});
      }
      if (!this.canEnter(path.at(-1).fn,site,target)) return;
      this.leaveSinglePath();
      const repeated=path.findIndex(row=>row.fn===target);
      if (repeated!==-1) return this.go(path.slice(0,repeated+1),path[repeated+1]?.via || site);
      this.go([...path,{fn:target,via:site,reading}]);
    }

    backTo(index,find) {
      const via=this.path[index+1]?.via;
      if (via) {
        // Capture before shortening the trail. If the source cannot be matched
        // yet, ordinary upstream navigation must still work.
        if (!this.pins.walk && ZephyrCallWalk.start(this.pins,undefined,'left',index+1,{find})) return;
        this.go(this.path.slice(0,index+1),via);
      } else {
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

    ascendFromList(parent,site) {
      this.leaveSinglePath();
      const target=this.path.at(-1).fn;
      const reading=this.sources.reading(site,true);
      const steps=this.callerReturns.slice(-7);
      if (reading) steps.push({parent,site,target,reading});
      this.go(this.callerPath(parent),site,{callerReturns:steps});
    }

    // This history belongs only to consecutive direct ascents. An ordinary
    // path change, comparison or new model drops it rather than guessing.
    callerReturn(step) {
      const {parent,site,target,reading}=step;
      const label=this.t('返回调用来源','Back to callers');
      const back=this.action('↩ '+label,()=>{
        if (this.callerReturns.at(-1)!==step || this.view.selected!==parent.id ||
            !this.canEnter(parent,site,target)) return;
        const path=this.callerPath(parent);
        const cycle=path.findIndex(row=>row.fn===target);
        const prefix=cycle<0 ? path : path.slice(cycle+1);
        this.go([...prefix,{fn:target,via:site}],undefined,{
          callerReturns:this.callerReturns.slice(0,-1),restoreCaller:reading
        });
      },'call-return-callers');
      back.title=label+' · '+target.name+' · '+site.path+' · '+position(site);
      back.setAttribute('aria-label',back.title);
      return back;
    }

    ready() {
      if (this.pins.pending) return this.pins.finish();
      if (!this.view.inline || !this.path.length) return;
      const site=this.pending,reading=this.pendingList;
      this.pending=this.pendingList=undefined;
      if (this.pins.walk && !this.pins.walk.routes()) return this.pins.walk.end(true);
      if (site) this.locate(site);
      else this.follow(this.plot.data?.nodes.get(this.plot.selected));
      if (this.drawer) this.render();
      else if (reading) this.sources.resume(site || this.path.at(-1).via,reading);
    }

    // For one walk or a selected call in the list, use only the other
    // explicit arm of this same if, never a later join or a nearby call.
    oppositeArm(node) {
      const {data,layout}=this.plot,arm=node.inlineArm;
      if (!arm || data.nodes.get(arm.owner)?.control!=='if') return;
      for (const [key,direction] of layout.adjacent.get(arm.owner) || []) {
        if (direction!==1 || key===node.key) continue;
        const peer=data.nodes.get(key);
        if (peer?.inlineArm?.owner===arm.owner && peer.inlineArm.arm!==arm.arm) return peer;
      }
    }

    locate(site) {
      const plot=this.plot;
      const find=call=>{
        const data=plot.data;
        if (data?.callSites) return data.nodes.get(data.callSites.get(call)?.key);
        // The plain control-flow view has no composed inline index.
        for (const n of data?.nodes.values() || [])
          if (!n.inlineFold && !n.row.inlinePath?.length && n.row.sites?.includes(call)) return n;
      };
      const location=plot.data?.callSites?.get(site);
      if (location && plot.collapsedBlocks.size) {
        let changed=false;
        for (const {owner} of location.scopes) {
          if (plot.collapsedBlocks.delete(ZephyrProjectInlineFlow.blockKey([],owner))) changed=true;
        }
        if (changed) plot.inlineChanged();
      }
      const node=find(site);
      this.selectedSite=site;
      if (node) {
        const walk=this.pins.walk;
        let peer;
        if (walk?.split?.via===site) peer=find(walk.split.peer);
        else if (walk ? !walk.pin : this.drawer==='down') peer=this.oppositeArm(node);
        plot.select(node.key,!peer,false);
        if (peer) {
          const {positions}=plot.layout;
          plot.camera.centerPair(positions.get(node.key),positions.get(peer.key));
        }
      }
      this.highlight();
    }

    follow(node,cursor) {
      if (!this.view.inline) return;
      const sites=node && !node.row.inlinePath?.length?node.row.sites || []:[];
      const exact=cursor && sites.find(site=>site.line===cursor.line && site.column<=cursor.column &&
        cursor.column<site.column+site.name.length);
      this.selectedSite=exact || (sites.includes(this.selectedSite)?this.selectedSite:sites.length===1?sites[0]:undefined);
      if (this.drawer==='down' && this.selectedSite && !this.sources.query && !this.buttons.has(this.selectedSite) &&
        ![...this.groups].some(group=>group.has(this.selectedSite)) &&
        this.listedSite(this.selectedSite)) {
        this.render();
      }
      this.highlight();
    }

    listedSite(site) {
      return this.index.down(this.view.selected).some(group=>group.sites.includes(site)) ||
        this.work.outgoing().some(job=>job.submission.site===site);
    }

    get activeCall() {
      // A recursive caller is a real occurrence in this function. Stepping
      // through it must advance the cursor without appending a fictitious hop.
      if (this.drawer!=='up' || (this.recursivePreview && this.recursivePreview===this.selectedSite))
        return this.selectedSite;
      return this.path.at(-1)?.via;
    }

    highlight() {
      if (!this.drawer || this.drawer==='route') return;
      if (this.drawer==='saved') return this.pins.highlight();
      const active=this.activeCall;
      for (const group of this.groups) group.follow(active);
      const item=this.buttons.get(active);
      // Parked drawers keep their own button maps. Only the old and new
      // selection can change, including after replacing an occurrence page.
      const previous=this.pressed.get(this.buttons);
      if (previous!==item) {
        previous?.setAttribute('aria-pressed','false');
        item?.setAttribute('aria-pressed','true');
        this.pressed.set(this.buttons,item);
      }
      this.sources.syncMatches(item);
      const back=this.root.querySelector('.call-filter-back');
      if (back && back.dataset.site!==String(active?.id)) back.remove();
      const reveal=this.root.querySelector('.call-find-selected');
      if (reveal) {
        reveal.hidden=!active || !!item || !(this.sources.query.trim() || this.sources.file) ||
          (this.drawer==='down' && !this.listedSite(active));
        if (!reveal.hidden) reveal.textContent=this.t('定位已选调用','Show selected call')+' · '+position(active);
      }
      if (item) this.revealRow(item);
    }

    revealRow(item) {
      const list=item.closest('.call-direct-list .call-results');
      if (!list?.isConnected) return;
      // Follow the editor inside the drawer without scrolling the flow canvas.
      const area=list.getBoundingClientRect();
      const row=item.closest('.call-group');
      const header=row?.querySelector('.call-site-header');
      // A single guarded site may wrap below its function name in a split editor.
      const single=row && !header && row.getBoundingClientRect();
      const box=single && single.height<=area.height ? single : item.getBoundingClientRect();
      const top=area.top+(header?.offsetHeight || 0);
      if (box.bottom>area.bottom) list.scrollTop+=box.bottom-area.bottom;
      else if (box.top<top) list.scrollTop-=top-box.top;
    }

    action(text,fn,cls) {
      const node=ThreadStudioUI.button(text,()=>{
        if (this.root.contains(node) && !this.root.hidden && this.model===this.view.model) fn();
      },cls);
      return node;
    }

    toggle(direction) {
      this.pendingList=undefined;
      const next=this.drawer===direction?undefined:direction;
      const switching=(this.drawer==='up' && next==='down') || (this.drawer==='down' && next==='up');
      if (switching) this.sources.switchDirection(next);
      else {
        this.recursivePreview=undefined;
        this.sources.cancel();
        this.drawer=next;
        this.render();
      }
      const button=this.root.querySelector('.call-'+direction) || this.root.querySelector('.call-up');
      button.focus({preventScroll:true});
    }

    // Keep the same horizontal reading point when docking or undocking.
    // Use the editor width so resizing a split also keeps the point in view.
    // Scrollbars and pane padding do not affect the saved position.
    reframe() {
      const {viewport,camera}=this.plot;
      if (!viewport.clientWidth) return false;
      this.measureDivider();
      const reserved=this.root.classList.contains('call-browsing') && !this.root.hidden
        ? Math.max(0,viewport.offsetLeft-this.root.offsetLeft) : 0;
      const center=(innerWidth-reserved)/2;
      if (center===this.frameCenter) return false;
      camera.x+=center-this.frameCenter;
      this.frameCenter=center;
      camera.apply();
      return true;
    }

    layoutButton() {
      const toggle=this.action('',()=>{
        this.root.classList.toggle('call-above');
        label();
        this.reframe();
        this.highlight();
      },'call-layout');
      const label=()=>{
        const above=this.root.classList.contains('call-above');
        toggle.title=above ? this.t('左右排列调用列表和流程图','Show calls beside flow')
          : this.t('上下排列调用列表和流程图','Show calls above flow');
        toggle.setAttribute('aria-label',toggle.title);
      };
      label();
      return toggle;
    }

    render({trailOnly=false}={}) {
      const {el}=ThreadStudioUI;
      const current=this.path.at(-1);
      if (!current) return;
      const id=current.fn.id,up=this.index.up(id),down=this.index.down(id),jobs=this.work.outgoing();
      const bar=el('div','call-bar');
      const parent=this.action(this.t('上一层','Up one level'),()=>{
        if (current.via) this.backTo(this.path.length-2);
        else if (this.drawer!=='up') this.toggle('up');
      },'call-parent');
      parent.disabled=!current.via && !up.length;
      const picker=(label,direction,count)=>{
        const button=this.action(label+' '+count,()=>this.toggle(direction),'call-'+direction);
        button.setAttribute('aria-expanded',String(direction===this.drawer));
        button.disabled=!count && direction==='down';
        return button;
      };
      const trail=this.trail();
      const sources=picker(this.t('调用来源','Callers'),'up',up.length);
      if (this.work.incoming().length) {
        sources.append(el('small','work-tag',this.t(' · 异步',' · Async')));
        sources.title=this.t('查看直接调用者或工作项异步来源','Inspect direct callers or asynchronous work sources');
      }
      const length=this.pins.walk?.length || this.path.length;
      bar.append(parent,sources);
      const back=this.callerReturns.at(-1);
      if (back?.parent===current.fn) bar.append(this.callerReturn(back));
      if (length>1) {
        const route=picker(this.t('调用路径','Call path'),'route',length);
        route.title=this.t('查看整条路径和每一处调用','Show the entire path and each call site');
        bar.append(route);
      }
      bar.append(trail,
        picker(this.t('下一层','Next level'),'down',down.length+jobs.length),
        picker(this.t('已固定','Pinned'),'saved',this.pins.entries.size));
      const browsing=this.drawer==='up' || this.drawer==='down';
      if (browsing) bar.append(this.layoutButton());
      // Changing a caller keeps the same target, list and subscriptions.
      // Rebuilding the drawer would promote an off-page caller to the top
      // and discard both the neighbouring groups and expanded occurrences.
      if (trailOnly) {
        this.root.querySelector('.call-bar').replaceWith(bar);
        this.reframe();
        this.highlight();
        trail.scrollLeft=trail.scrollWidth;
        return;
      }
      this.root.classList.toggle('call-browsing',browsing);
      this.root.replaceChildren(bar);
      this.pins.preview=undefined;
      if (this.pins.walk && !this.drawer) this.root.append(this.pins.walk.bar());
      if (this.work.crossing) this.root.append(this.work.context());
      this.buttons=new Map();
      this.groups.clear();
      if (this.drawer==='route') {
        const list=ZephyrCallWalk.routeList(this);
        this.root.append(list);
        const active=list.querySelector('.call-route-hop[aria-current=step]');
        if (active) {
          const area=list.getBoundingClientRect(),box=active.getBoundingClientRect();
          if (box.bottom>area.bottom) list.scrollTop=box.top-area.top-Math.max(0,(area.height-box.height)/2);
        }
      } else if (this.drawer) {
        const callers=this.drawer==='up';
        this.root.append(this.drawer==='saved'?this.pins.draw():this.sources.draw(callers?up:down,callers,callers?[]:jobs));
        this.highlight();
      }
      this.reframe();
      trail.scrollLeft=trail.scrollWidth;
    }

    trail() {
      const {el}=ThreadStudioUI;
      const trail=el('div',this.expanded?'call-trail expanded':'call-trail');
      const last=this.path.length-1;
      // Folding affects only the trail. Keep the caller list, flow and
      // layout controls mounted, even with many occurrences in the drawer.
      const fold=()=>{
        this.expanded=!this.expanded;
        const next=this.trail();
        trail.replaceWith(next);
        const toggle=[...next.querySelectorAll('.call-more,.call-less,.call-ancestors')]
          .find(button=>button.getClientRects().length);
        (toggle || next.querySelector('[aria-current]')).focus({preventScroll:true});
      };
      const compact=last>3 && !this.expanded;
      for (let i=0;i<=last;i=compact && i===0?last-1:i+1) {
        const {fn,via}=this.path[i];
        if (via) {
          const line=this.action(linkLabel(this.path[i-1].fn.calls,via),()=>this.backTo(i-1),'call-link');
          line.title=via.path+' · '+position(via);
          line.setAttribute('aria-label',this.path[i-1].fn.name+' → '+fn.name+' · '+line.title);
          this.annotate(line,via);
          trail.append(line);
        }
        const level=this.action(fn.name,()=>this.backTo(i),'call-level');
        level.dataset.fn=fn.id;
        level.title=this.view.label(fn);
        const entry=this.index.entry(fn.id);
        if (entry && entry!==fn.name) level.prepend(el('small','call-entry',entry));
        if (i===last) level.setAttribute('aria-current','step');
        trail.append(level);
        if (!i && last>1 && !this.expanded && this.pins.walk && !this.drawer) {
          const ancestors=this.action('… '+(last-1),fold,'call-ancestors');
          ancestors.title=this.t('展开上游调用层级','Expand earlier calls')+' · '+(last-1);
          ancestors.setAttribute('aria-label',ancestors.title);
          ancestors.setAttribute('aria-expanded','false');
          trail.append(ancestors);
        }
        if (!i && (last>3 || this.expanded && last>1)) {
          const label=this.expanded?this.t('收起层级','Collapse levels'):'… '+(last-2)+this.t(' 层',' levels');
          const toggle=this.action(label,fold,this.expanded?'call-less':'call-more');
          toggle.setAttribute('aria-expanded',String(this.expanded));
          toggle.title=this.expanded?label+' (Esc)':this.t('展开中间调用层级','Expand intermediate calls');
          trail.append(toggle);
          if (this.expanded) trail.onkeydown=event=>{
            if (event.key!=='Escape' || event.isComposing) return;
            event.preventDefault();event.stopPropagation();toggle.click();
          };
        }
      }
      return trail;
    }

    annotate(element,site) {
      const state=this.states.get(site) || site.compileState || (site.conditional?'unknown':undefined);
      if (!state) return;
      element.dataset.compileState=state;
      if (state==='inactive') element.title+=' · '+this.t('当前构建已裁剪','Excluded from this build');
      if (state==='unknown') element.title+=' · '+this.t('编译条件待确认','Build condition unknown');
    }

    group(group,callers,sites) {
      const {el}=ThreadStudioUI;
      const {fn,name,reason}=group;
      const detailed=group.sites.length>1 || sites.some(site=>site.guards?.length);
      const row=el('div','call-group');
      const chosen=()=>sites.length===1?sites[0]:sites.find(s=>s===this.activeCall);
      const prompt=el('small','call-prompt',this.t('请选择调用位置','Choose a call site'));
      prompt.hidden=true;
      const select=callback=>{
        const site=chosen();
        if (site) return callback(site);
        prompt.hidden=false;
        row.querySelector('.call-site')?.focus();
      };
      const origin=site=>{
        if (!this.root.contains(row) || this.model!==this.view.model) return;
        prompt.hidden=true;
        this.view.bookmark();
        this.leaveSinglePath();
        this.recursivePreview=undefined;
        if (this.path.at(-2)?.fn!==fn) this.expanded=false;
        this.path=[...this.callerPath(fn),{fn:this.view.by_id.get(this.view.selected),via:site}];
        this.render({trailOnly:true});
        this.buttons.get(site)?.focus({preventScroll:true});
        this.view.bookmark();
      };
      const recursive=fn && fn.id===this.view.selected;
      const open=site=>{
        if (callers && recursive) this.recursivePreview=site;
        if (recursive) return this.openSite(site);
        if (callers) return origin(site);
        this.sources.enter(fn,site);
      };
      const label=fn?this.action(name,()=>select(open),'call-name'):el('span','call-name',name);
      const description=recursive?this.t('递归调用','Recursive call'):fn?fn.path:this.reason(reason,sites[0]);
      label.title=fn?this.view.label(fn):description;
      const header=sites.length>1 ? el('div','call-site-header') : row;
      if (header!==row) row.append(header);
      const toggle=callers && fn && !recursive && this.sources.fileButton(fn);
      const file=toggle || el('small','call-file',description);
      if (!toggle) file.title=description;
      header.append(label,file);
      const choices=el('div',detailed?'call-sites call-occurrences':'call-sites');
      const activate=site=>{
        if (callers) return open(site);
        prompt.hidden=true;
        this.openSite(site);
      };
      const ascend=site=>this.ascendFromList(fn,site);
      const enter=fn && !recursive && (callers?ascend:open);
      const direct=sites.length>1 && enter;
      const title=direct && (callers?this.t('上溯','Go to caller'):this.t('进入函数','Enter function'))+' · '+label.title;
      const makeSite=(site,index=0)=>{
        const item=this.siteButton(site,index,detailed,activate,enter);
        return direct?this.sources.siteRow(item,site,enter,title,callers):item;
      };
      this.sources.siteLists.set(choices,{sites,activate,enter});
      if (sites.length===1) choices.append(makeSite(sites[0]));
      else this.groups.add(this.sources.occurrences({sites,name,choices,header,activate,makeSite,selected:chosen()}));
      row.append(choices);
      if (callers && enter) header.append(this.action(this.t('上溯','Go to caller'),()=>select(enter),'call-ascend'));
      header.append(prompt);
      return row;
    }

    siteButton(site,index,detailed,activate,canEnter) {
      const {el}=ThreadStudioUI;
      const item=this.action(detailed?'':position(site),()=>activate(site),'call-site');
      this.buttons.set(site,item);
      item.setAttribute('aria-pressed','false');
      item.dataset.site=site.id;
      item.dataset.index=index;
      item.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown Home End');
      item.title=site.path+' · '+position(site);
      if (detailed) {
        const {expression,guards}=this.sources.describe(site);
        item.title+='\n'+[expression,...guards].join('\n');
        item.append(el('span','call-position',position(site)),el('span','call-expression',expression));
        if (guards.length) {
          const label=el('span','call-condition',guards.at(-1));
          const color=this.plot.data?.callSites?.get(site)?.color;
          if (color!==undefined) label.dataset.flowRoute=color;
          item.append(label);
        }
      }
      if (canEnter) {
        const label=this.drawer==='up'?this.t('上溯','Go to caller'):this.t('进入函数','Enter function');
        item.title+='\n'+label+' · Shift+Enter';
        item.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown Home End Shift+Enter');
      }
      this.annotate(item,site);
      return item;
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
