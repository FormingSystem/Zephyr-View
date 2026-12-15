'use strict';

/** Inspect callers or choose a shortest synchronous route. The draft never
 * changes the selected function, chart, editor location or navigation history. */
globalThis.ZephyrCallSources=(()=>{
  const pageSize=24;
  const at=site=>'L'+site.line+':'+(site.column+1);
  const byLocation=(a,b)=>a.site.line-b.site.line || a.site.column-b.site.column;
  const words=(...parts)=>parts.join(' ').toLowerCase();

  class sources {
    constructor(nav) {
      this.nav=nav;
      this.t=nav.t;
      this.action=nav.action.bind(nav);
      this.cancel();
    }

    cancel() {
      this.asyncSources=false;
      this.trace=undefined;
      this.choices=[];
      this.query='';
    }

    redraw() {
      this.query='';
      this.nav.render();
      this.nav.root.querySelector('.call-list button:enabled')?.focus({preventScroll:true});
    }

    start() {
      const {index,view,states}=this.nav;
      this.trace=index.origins(view.selected,states);
      this.redraw();
    }

    continue(path) {
      const {nav,trace}=this;
      const root=path[0].fn.id;
      while (path.at(-1).fn.id!==nav.view.selected) {
        const groups=trace.options(root,path.at(-1).fn.id);
        if (groups.length!==1 || groups[0].sites.length!==1) {
          // Store only the prefix at each decision. Backtracking never issues
          // a new control-flow request or commits a partial path.
          this.choices.push({path,groups});
          this.redraw();
          return;
        }
        path.push({fn:groups[0].fn,via:groups[0].sites[0]});
      }
      nav.view.bookmark();
      nav.reset(path);
      nav.view.bookmark();
      nav.root.querySelector('.call-up').focus({preventScroll:true});
    }

    draw(groups,callers,jobs) {
      const {el}=ThreadStudioUI,{t}=this;
      const list=el('section','call-list');
      const bar=el('div','call-summary');
      const count=groups.reduce((n,group)=>n+group.sites.length,0);
      if (this.trace || this.asyncSources) {
        list.append(bar);
        bar.append(this.action(t('直接调用者','Direct callers'),()=>{
          this.cancel();
          this.redraw();
        },'call-direct'));
        if (this.asyncSources) {
          this.nav.work.sources(list,bar);
          return list;
        }
        if (this.trace.truncated) list.append(el('small','call-warning',
          t('已达搜索上限，仅列出部分静态路径。','Search limit reached. Only some static paths are shown.')));
        if (this.choices.length) this.drawChoices(list,bar);
        else this.drawRoots(list,bar);
        return list;
      }

      if (callers || count>=10 || groups.length>=6) {
        const total=t(count+' 处调用',count+(count===1?' call site':' call sites'));
        bar.append(el('span','',total));
        if (callers) {
          bar.append(this.action(t('追溯入口','Trace to entry'),()=>this.start(),'call-origins'));
          if (this.nav.work.incoming().length) bar.append(this.action(t('异步来源','Async sources'),()=>{
            this.asyncSources=true;
            this.redraw();
          },'call-async'));
        }
        list.append(bar);
      }
      if (!groups.length && !jobs.length) {
        list.append(el('small','call-empty',t('索引中没有直接调用者。','No direct callers in the index.')));
        return list;
      }
      const active=callers?this.nav.path.at(-1)?.via:this.nav.selectedSite;
      const rows=groups.map(group=>({
        key:words(group.name,group.fn?.path,group.sites[0].path),
        sites:group.sites,
        build:sites=>this.nav.group(sites===group.sites?group:{...group,sites},callers)
      }));
      const combined=jobs.map(job=>this.nav.work.destination(job)).concat(rows);
      if (active && combined.length>pageSize) {
        const selected=combined.findIndex(row=>row.sites.includes(active));
        if (selected>=pageSize) combined.unshift(...combined.splice(selected,1));
      }
      this.rows(list,combined,count+jobs.length);
      return list;
    }

    drawRoots(list,bar) {
      const {el}=ThreadStudioUI,{t,trace,nav}=this;
      const n=trace.roots.length;
      bar.append(el('span','',t(n+' 个入口函数 · 最短调用路径',
        n+(n===1?' entry function':' entry functions')+' · Shortest paths')));
      if (!n) {
        list.append(el('small','call-empty',t('未追溯到已绑定的入口。只沿直接调用查找，间接调用和异步触发需要单独核对。',
          'No bound entry found. Only direct calls are followed. Check indirect calls and asynchronous triggers separately.')));
        return;
      }
      this.rows(list,trace.roots.map(({fn,label,distance,compileState})=>({
        key:words(label,fn.name,fn.path,at(fn)),
        build:()=>{
          const item=this.action('',()=>this.continue([{fn}]),'call-origin');
          item.dataset.fn=fn.id;
          item.setAttribute('aria-pressed',String(fn.id===nav.path[0].fn.id));
          item.title=nav.view.label(fn);
          const work=nav.index.workFor(fn.id,nav.states).length;
          const caption=work?label+' · '+fn.name:label===fn.name?fn.name:label+' → '+fn.name;
          if (work) item.append(el('span','work-tag',t('工作项','Work item')));
          item.append(el('strong','',caption),el('small','call-file',fn.path));
          this.badge(item,compileState);
          item.append(el('span','call-distance',distance?t(distance+' 层',distance+(distance===1?' call':' calls')):
            t('当前函数','Current function')));
          return item;
        }
      })));
    }

    drawChoices(list,bar) {
      const {el}=ThreadStudioUI,{t,nav,trace}=this;
      const {path,groups}=this.choices.at(-1);
      const caller=path.at(-1).fn;
      const back=this.choices.length===1?t('重选入口','Change entry'):t('退回上次选择','Previous choice');
      bar.append(this.action(back,()=>{
        this.choices.pop();
        this.redraw();
      },'call-previous'));
      const summary=el('div','call-question',el('span','',t('选择调用位置','Choose call site')),
        el('strong','',caller.name),el('small','call-file',caller.path));
      summary.title=path.map(row=>row.fn.name).join(' → ');
      list.append(summary);
      const alternatives=groups.flatMap(group=>group.sites.map(site=>({group,site}))).sort(byLocation);
      this.rows(list,alternatives.map(({group,site})=>{
        const guard=site.guards?.at(-1);
        const branch=guard?.branch==='true'?t('是','Yes'):guard?.branch==='false'?t('否','No'):'';
        const condition=[guard?.label,branch].filter(Boolean).join(' · ');
        return {
          key:words(group.name,site.path,at(site),condition),
          build:()=>{
            const item=this.action('',()=>this.continue([...path,{fn:group.fn,via:site}]),'call-branch');
            item.dataset.site=site.id;
            item.setAttribute('aria-pressed',String(nav.path.some(row=>row.via===site)));
            item.title=site.path+' · '+at(site)+' → '+nav.view.label(group.fn);
            item.append(el('span','call-position',at(site)),el('strong','',group.name));
            if (condition) item.append(el('small','call-file',condition));
            this.badge(item,trace.state(site)==='unknown'?'unknown':group.compileState);
            return item;
          }
        };
      }));
    }

    badge(item,state) {
      if (state==='unknown') item.append(ThreadStudioUI.el('small','call-warning',
        this.t('编译条件待确认','Build condition unknown')));
    }

    // Render the first page only. Search also inspects the sites of groups
    // outside the visible page, including columns on shared source lines.
    rows(list,rows,count=rows.length) {
      const {el}=ThreadStudioUI,{nav,t}=this;
      const body=el('div','call-results');
      const render=()=>{
        nav.buttons.clear();
        body.replaceChildren();
        const query=this.query.trim().toLowerCase();
        let cursor=0,more;
        const append=()=>{
          more?.remove();
          let remaining=pageSize;
          while (cursor<rows.length && remaining) {
            const row=rows[cursor++];
            let sites=row.sites;
            if (query && !row.key.includes(query)) {
              sites=sites?.filter(site=>at(site).toLowerCase().includes(query));
              if (!sites?.length) continue;
            }
            body.append(row.build(sites));
            remaining--;
          }
          if (cursor<rows.length) {
            more=this.action(t('显示更多','Show more'),append,'call-more-results');
            body.append(more);
          }
          if (!body.childElementCount) body.append(el('small','call-empty',t('没有匹配项','No matches')));
          nav.highlight();
        };
        append();
      };
      if (rows.length>=6 || count>=10) {
        const search=el('input','call-filter');
        search.type='search';
        search.placeholder=t('筛选函数、路径或行列','Filter by function, path or location');
        search.setAttribute('aria-label',search.placeholder);
        search.value=this.query;
        search.addEventListener('input',()=>{
          if (!nav.root.contains(search)) return;
          this.query=search.value;
          render();
        });
        list.append(search);
      }
      list.append(body);
      render();
    }
  }

  return {mount:nav=>new sources(nav)};
})();
