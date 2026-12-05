'use strict';

/** Project call hierarchy. Source locations and symbol identities belong to the host session. */
globalThis.ZephyrProjectCallTree=(()=>{
  const {el,button,select}=ThreadStudioUI;
  let serial=0;

  function location_text(site) {
    return site.path+' · L'+site.line+':'+(site.column+1);
  }

  /** Limit each collection independently and keep keyboard focus in newly revealed results. */
  function paged_items(parent,items,limit,render,label) {
    let end=0;
    const more=button(label,()=>append(true),'more');
    const more_row=el(parent.tagName==='UL'?'li':'div','project-more',more);
    function append(focus) {
      more_row.remove();
      const next=items.slice(end,end+limit).map(render);
      end+=next.length;parent.append(...next);
      if (end<items.length) parent.append(more_row);
      if (focus) (next[0]?.matches('button')?next[0]:next[0]?.querySelector('button'))?.focus();
    }
    append(false);
  }

  class project_call_tree {
    constructor(t,send) {
      this.t=t;this.send=send;
      this.root=el('div','project-call-tree');
      this.content=el('div','call-tree');
      this.notice=el('small','project-call-status');
      this.notice.setAttribute('role','status');
      this.refresh=button(t('刷新调用树','Refresh hierarchy'),()=>this.prepare(),'project-refresh');
      this.root.append(el('div','project-lookup',this.refresh,this.notice),this.content);
      this.branches=new Map();
    }

    show(source,symbol,direction) {
      const valid=!source.issue && source.current===source.version;
      const context={uri:source.uri,version:source.current,symbol};
      const changed=!this.context || Object.keys(context).some(key=>this.context[key]!==context[key]) || this.valid!==valid;
      this.valid=valid;this.refresh.disabled=!valid;
      const previous_direction=this.direction;
      this.direction=direction;
      if (changed) {
        this.context=context;
        if (valid) this.prepare(); else this.invalidate();
      } else if (this.selected_root && previous_direction!==direction) this.draw_root();
      return this.root;
    }

    reset() {
      this.request=this.session=this.selected_root=this.items=undefined;
      this.branches.clear();this.notice.textContent='';this.content.replaceChildren();
      this.highlight(undefined);
    }

    close() {
      if (this.request!==undefined) this.send('hierarchyClose',{});
      this.context=undefined;this.reset();
    }

    prepare() {
      if (!this.valid) return;
      this.reset();this.request=++serial;
      this.notice.textContent=this.t('正在查询工程调用层次…','Looking up the project call hierarchy…');
      this.send('hierarchyPrepare',{...this.context,request:this.request});
    }

    receive(message) {
      if (this.request===undefined) return;
      if (message.kind==='roots' && message.request===this.request) return this.roots(message);
      if (message.kind==='invalidated' && (message.session===this.session && this.session!==undefined ||
          message.request===this.request)) return this.invalidate();
      if (this.session===undefined || message.session!==this.session) return;
      if (message.kind==='children') return this.children(message);
      if (message.kind==='reveal' && message.status==='error') {
        this.notice.textContent=this.t('无法打开此源码位置。','This source location could not be opened.');
      }
    }

    invalidate() {
      this.reset();
      this.feedback('stale');
    }

    feedback(status) {
      const t=this.t;
      const messages={restricted:t('请先信任工作区以查询工程调用。','Trust the workspace to look up project calls.'),
        stale:t('源码已更改，请刷新调用树。','The source changed. Refresh the call tree.'),
        unavailable:t('语言服务没有返回此函数的调用层次。请检查 C/C++ 索引和编译配置。',
          'No hierarchy returned for this function. Check the C/C++ index and build configuration.'),
        error:t('语言服务未能完成查询。','The language service could not complete the query.')};
      this.notice.textContent=messages[status] || messages.error;
      this.content.replaceChildren();
    }

    roots(message) {
      this.session=message.session;this.items=message.items || [];this.notice.textContent='';
      if (message.status!=='ok' || !this.items.length) return this.feedback(message.status==='ok'?'unavailable':message.status);
      if (this.items.length===1) return this.pick_root(this.items[0]);
      this.draw_root();
    }

    pick_root(item) {
      this.selected_root=item;this.draw_root();
    }

    draw_root() {
      const t=this.t;
      this.content.replaceChildren();this.notice.textContent='';
      if (this.items.length>1) {
        const options=this.items.map(item=>[item.id,item.name+' · '+location_text(item)]);
        const caption=t('匹配的定义','Matching definition');
        const picker=select(caption,[['',t('选择定义…','Choose a definition…')],...options],
          this.selected_root?.id ?? '',id=>{
            this.pick_root(this.items.find(item=>String(item.id)===id));
            this.content.querySelector('select')?.focus();
          });
        this.content.append(el('label','project-roots',caption,picker));
      }
      if (!this.selected_root) return;
      const item=this.selected_root;
      this.content.append(this.location(item,true));
      const children=el('div','project-descendants');this.content.append(children);
      this.load(item.id,children,new Set([item.id]));
    }

    load(id,element,ancestors) {
      const direction=this.direction,key=direction+':'+id;
      let branch=this.branches.get(key);
      if (!branch) {
        branch={request:++serial,waiting:[]};this.branches.set(key,branch);
        this.send('hierarchyExpand',{session:this.session,id,direction,request:branch.request});
      }
      const render=()=>this.draw_branch(element,branch,ancestors,id);
      if (branch.reply) return render();
      branch.waiting.push(render);
      element.textContent=this.t('正在读取调用…','Loading calls…');
    }

    children(message) {
      const branch=this.branches.get(message.direction+':'+message.id);
      if (!branch || message.request!==branch.request) return;
      if (message.status==='stale') return this.invalidate();
      branch.reply=message;
      branch.waiting.splice(0).forEach(render=>render());
    }

    draw_branch(element,branch,ancestors,id) {
      if (!this.content.contains(element)) return;
      const {t}=this, {status,edges,direction}=branch.reply;
      element.replaceChildren();
      if (status!=='ok') {
        element.append(el('small','',t('查询失败。','Could not read calls.')),button(t('重试','Retry'),()=>{
          this.branches.delete(direction+':'+id);this.load(id,element,ancestors);
        }));
      } else if (!edges?.length) {
        element.append(el('small','',direction==='incoming'?t('未返回调用者。','No callers returned.'):t('未返回被调函数。','No callees returned.')));
      } else {
        const list=el('ul','call-branches');element.append(list);
        paged_items(list,edges,24,edge=>this.row(edge,ancestors),t('显示更多函数','Show more functions'));
      }
    }

    row(edge,ancestors) {
      const {item,sites=[]}=edge,t=this.t;
      const line=el('div','call-step'), row=el('li','',line);
      if (!ancestors.has(item.id)) {
        const panel=el('div','project-descendants');
        const toggle=button('▸',()=>{
          const open=panel.hidden;panel.hidden=!open;
          toggle.setAttribute('aria-expanded',String(open));toggle.textContent=open?'▾':'▸';
          if (open && !panel.hasChildNodes()) this.load(item.id,panel,new Set([...ancestors,item.id]));
        },'call-expand');
        toggle.setAttribute('aria-label',t('展开或收起 ','Toggle calls for ')+item.name);
        toggle.setAttribute('aria-expanded','false');panel.hidden=true;
        line.append(toggle);row.append(panel);
      }
      line.append(this.location(item,true));
      if (ancestors.has(item.id)) line.append(el('small','',t('递归','Recursive')));
      if (sites.length===1) line.append(this.location(sites[0],false));
      if (sites.length>1) line.append(this.call_sites(sites));
      return row;
    }

    call_sites(sites) {
      const t=this.t,count=sites.length;
      const list=el('div','project-sites');
      const details=el('details','',el('summary','',t('调用点','Call sites')+' · '+count),list);
      details.addEventListener('toggle',()=>{
        if (details.open && !list.hasChildNodes()) paged_items(list,sites,8,site=>this.location(site,false),
          t('更多调用点','More call sites'));
      });
      return details;
    }

    location(item,definition) {
      const label=location_text(item), caption=definition?item.name:this.t('调用点','Call');
      const control=button('',()=>{
        this.highlight(control);
        this.send('hierarchyReveal',{session:this.session,id:item.id});
      },definition?'call-function':'call-site');
      const name=definition?ThreadStudioUI.codeLabel('strong','',caption,item.path || item.uri,'function'):el('span','',caption);
      control.append(name,el('small','',label));
      control.title=[item.detail,label].filter(Boolean).join('\n');
      control.dataset.sourcePick='project:'+item.id;
      control.dataset.sourceLine=String(item.line);control.dataset.uri=item.uri;
      control.setAttribute('aria-pressed','false');
      return control;
    }

    highlight(control) {
      this.selected?.setAttribute('aria-pressed','false');this.selected=control;
      control?.setAttribute('aria-pressed','true');
    }

    follow_line(line,uri) {
      const matching=[...this.content.querySelectorAll('button[data-source-line="'+line+'"]')]
        .filter(item=>item.dataset.uri===uri && !item.closest('[hidden],details:not([open])'));
      const ids=new Set(matching.map(item=>item.dataset.sourcePick));
      const control=matching.includes(this.selected)?this.selected:ids.size===1?matching[0]:undefined;
      this.highlight(control);
      control?.scrollIntoView({block:'nearest',inline:'nearest'});
      return Boolean(control);
    }
  }
  return project_call_tree;
})();
