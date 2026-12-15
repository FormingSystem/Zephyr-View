'use strict';

/** Session-local reading positions. Only source identities survive a new index. */
globalThis.ZephyrPathPins=(()=>{
  const at=row=>'L'+row.line+':'+(row.column+1);
  const location=row=>row.path+' · '+at(row);
  const available=node=>node && node.compileState!=='inactive';

  function reference(plot,node) {
    const path=node.row.inlinePath || [];
    // Two expansions of the same helper can show exactly the same statement.
    const calls=path.map((_,i)=>plot.inlineCalls.get(path.slice(0,i+1))?.site);
    return JSON.stringify([calls.map(ZephyrCallPath.identity),node.row.uri,node.row.line,node.row.column,node.kind,node.name]);
  }

  const branch=pair=>JSON.stringify([pair.kind,pair.links[0].detail,pair.links[0].role]);

  function unique(items,matches) {
    let found;
    for (const item of items) if (matches(item)) {
      if (found) return;
      found=item;
    }
    return found;
  }

  function locate(plot,{position,reading}) {
    // Validate local keys in constant time. After re-indexing only match source
    // positions in the new target, never a former inline instance or step ID.
    const find=(nodes,ref,key)=>{
      const match=n=>available(n) && reference(plot,n)===ref;
      if (reading) return match(nodes.get(key))?nodes.get(key):undefined;
      return unique(nodes.values(),n=>!n.row.inlinePath?.length && match(n));
    };
    if (!reading && plot.collapsedBlocks.size) {
      let changed=false;
      for (const ref of [position.from,position.to].filter(Boolean)) {
        const node=find(plot.functionBody.data.nodes,ref);
        for (const {owner} of node?.inlineScopes || []) {
          if (plot.collapsedBlocks.delete(ZephyrProjectInlineFlow.blockKey([],owner))) changed=true;
        }
      }
      if (changed) plot.inlineChanged();
    }
    const pair=plot.layout.pairs.get(reading?.edge);
    const from=find(plot.data.nodes,position.from,pair?.from ?? reading?.selected);
    if (!position.to || !from) return {node:from};
    const to=find(plot.data.nodes,position.to,pair?.to);
    const match=p=>p && p.from===from.key && p.to===to?.key && p.links[0].compileState!=='inactive' &&
      branch(p)===position.branch;
    return {edge:reading?(match(pair)?pair:undefined):unique(plot.layout.pairs.values(),match)};
  }

  class pins {
    constructor(nav) {
      this.nav=nav;
      this.t=nav.t;
      this.entries=new Map();
    }

    cancel() {
      this.pending=undefined;
      this.preview=undefined;
    }

    sync(model) {
      this.cancel();
      this.walk=undefined;
      if (model && this.app!==model.applicationUri) {
        this.app=model.applicationUri;
        this.entries.clear();
      }
      for (const pin of this.entries.values()) pin.reading=undefined;
    }

    current() {
      const {nav}=this,{plot}=nav;
      if (!plot.data || this.pending || plot.functionBody?.id!==nav.view.selected) return;
      const edge=plot.layout.pairs.get(plot.edge),node=plot.data.nodes.get(plot.selected);
      const source=edge?plot.data.nodes.get(edge.from):node;
      if (!available(source) || edge && (!available(plot.data.nodes.get(edge.to)) || edge.links[0].compileState==='inactive')) return;
      const route=nav.snapshot();
      const sites=!edge && !source.row.inlinePath?.length?source.row.sites || []:[];
      const site=sites.length===1?sites[0]:sites.find(call=>call===nav.selectedSite);
      route.selected=ZephyrCallPath.identity(site);
      const position={from:reference(plot,source)};
      if (edge) {
        position.to=reference(plot,plot.data.nodes.get(edge.to));
        position.branch=branch(edge);
      }
      const key=JSON.stringify([route,position]);
      const label=edge?[plot.edgeName(edge),edge.links[0].detail].filter(Boolean).join(' · '):node.name;
      return {key,route,position,source,site,label};
    }

    describe({source,site,label}) {
      const inline=(source.row.inlinePath || []).map((_,i)=>{
        const call=this.nav.plot.inlineCalls.get(source.row.inlinePath.slice(0,i+1));
        return call.site.name+' '+at(call.site);
      });
      return [...inline,location(site || source.row),label].join(' · ');
    }

    capture() {
      const current=this.current();
      const {nav}=this;
      if (!current || !nav.index.resolve(current.route,nav.states)) return;
      const {key,route,position}=current;
      const reading={...nav.plot.captureReading(),selected:nav.plot.selected,edge:nav.plot.edge};
      return {key,route,position,expanded:nav.expanded,reading,detail:this.describe(current)};
    }

    pin() {
      const saved=this.capture();
      if (!saved) return;
      const {nav}=this,{key}=saved;
      const entry=nav.index.entry(nav.path[0].fn.id);
      const prefix=entry && entry!==nav.path[0].fn.name?entry+' · ':'';
      const trail=prefix+nav.path.map(({fn,via})=>(via?at(via)+' → ':'')+fn.name).join(' ');
      const files=nav.path.map(({fn},i)=>fn.name+' · '+location(nav.path[i+1]?.via || fn)).join(' → ');
      if (key===this.walk?.pin?.key) this.walk=undefined;
      this.entries.delete(key);
      this.entries.set(key,{...saved,trail,files});
      // New or updated pins move to the front. Keep the comparison within
      // the restored page even if its row used to be the last visible one.
      if (this.walk?.display) this.walk.display.count++;
      nav.sources.redraw();
    }

    open(pin,restored) {
      const {nav}=this,{view}=nav;
      const resolved=nav.index.resolve(pin.route,nav.states);
      if (!resolved) return nav.render();
      this.walk=undefined;
      view.bookmark();
      view.focus=undefined;
      nav.reset(resolved.path);
      nav.expanded=pin.expanded;
      this.pending={pin,restored};
      view.choose(resolved.path.at(-1).fn.id);
      // A different cached target invokes ready() synchronously. Staying in the
      // same function skips the request and does not invoke ready() at all.
      if (this.pending && view.charts.has(view.selected)) this.finish();
      if (!restored) nav.root.querySelector('.call-saved')?.focus({preventScroll:true});
    }

    finish() {
      const {pin,restored}=this.pending;
      this.cancel();
      const {nav,t}=this,{view,plot}=nav;
      if (!view.inline || view.focus || nav.path.at(-1)?.fn.id!==view.selected) return;
      // Drawing a new chart can provide fresher build evidence for a call.
      const resolved=nav.index.resolve(pin.route,nav.states);
      if (!resolved) {
        nav.reset(nav.index.path(view.selected));
        return this.notice(t('路径已失效','Path unavailable'));
      }
      nav.render();
      if (!plot.data) return view.reveal(resolved.path.at(-1).fn);
      if (pin.reading) plot.restoreReading(pin.reading);
      const {node,edge}=locate(plot,pin);
      if (node) {
        plot.select(node.key,!pin.reading,false);
        nav.selectedSite=resolved.selectedSite;
        if (nav.selectedSite) view.reveal(nav.selectedSite);
        else view.reveal_step(node.row,true);
      } else if (edge) {
        if (!pin.reading) plot.center(edge.from);
        plot.selectEdge(edge,false);
        const row=edge.links[0].row;
        if (Number.isInteger(row.step)) view.check_location(row.id,row.step);
        else view.reveal(row);
      } else {
        plot.select(plot.main,true,false);
        view.reveal(resolved.path.at(-1).fn);
        this.notice(t('原位置已变化，已定位到函数入口','Position changed. Showing the function entry.'));
      }
      if (pin.reading && (node || edge)) plot.restoreCamera(pin.reading);
      view.bookmark();
      if (node || edge) restored?.();
    }

    notice(text) {
      const status=ThreadStudioUI.el('small','call-warning',text);
      status.setAttribute('role','status');
      this.nav.root.append(status);
    }

    highlight() {
      const {nav,t}=this;
      if (this.preview) return this.preview.update(this.current());
      const save=nav.root.querySelector('.call-pin');
      if (!save) return;
      const current=this.current();
      save.textContent=this.entries.has(current?.key)?t('更新当前位置','Update current position'):t('固定当前位置','Pin current position');
      save.disabled=!current || !nav.index.resolve(current.route,nav.states);
      for (const [key,{open,compare}] of nav.buttons) {
        const active=key===current?.key;
        open.setAttribute('aria-pressed',String(active));
        compare.disabled=active || save.disabled || open.disabled;
      }
    }

    draw() {
      const {el}=ThreadStudioUI,{nav,t}=this;
      const list=el('section','call-list');
      list.append(el('div','call-summary',el('span','',t('当前会话','This session')),
        nav.action(t('固定当前位置','Pin current position'),()=>this.pin(),'call-pin')));
      if (!this.entries.size) list.append(el('small','call-empty',t('固定后可在不同调用路径间切换。','Pin a position to switch between call paths.')));
      else {
        const rows=[...this.entries].reverse().map(([key,pin])=>({
          key:[pin.trail,pin.files,pin.detail].join(' ').toLowerCase(),build:()=>this.row(key,pin)
        }));
        nav.sources.rows(list,rows,rows.length,this.visibleRows);
        this.visibleRows=undefined;
      }
      return list;
    }

    row(key,pin) {
      const {el}=ThreadStudioUI,{nav,t}=this;
      const open=nav.action('',()=>this.open(pin),'call-restore');
      open.title=pin.files+'\n'+pin.detail;
      open.append(el('strong','',pin.trail),el('small','call-pin-detail',pin.detail));
      open.disabled=!nav.index.resolve(pin.route,nav.states);
      if (open.disabled) open.append(el('small','call-warning',t('路径已失效','Path unavailable')));
      else if (!pin.reading) open.append(el('small','call-pin-detail',t('索引已更新，按源码重新定位','New index. Locate by source.')));
      const compare=nav.action(t('对照','Compare'),()=>{
        this.walk=undefined;
        this.preview=ZephyrPathComparison.show(this,pin,compare);
        this.highlight();
      },'call-diff');
      compare.title=t('与当前阅读位置对照','Compare with the current position');
      compare.setAttribute('aria-label',compare.textContent+' · '+pin.trail+' · '+pin.detail);
      nav.buttons.set(key,{open,compare});
      const remove=nav.action(t('取消固定','Unpin'),()=>{
        if (key===this.walk?.pin?.key) this.walk=undefined;
        this.entries.delete(key);
        nav.sources.redraw(this.entries.size?nav.sources.query:'');
      },'call-unpin');
      remove.setAttribute('aria-label',remove.textContent+' · '+pin.trail+' · '+pin.detail);
      return el('div','call-pin-row',open,compare,remove);
    }
  }

  return {mount:nav=>new pins(nav)};
})();
