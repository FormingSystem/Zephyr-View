'use strict';

/** Show the evidence across a work queue boundary without extending a call path. */
globalThis.ZephyrWorkLinks=(()=>{
  const at=site=>'L'+site.line+':'+(site.column+1);

  class links {
    constructor(nav) {
      this.nav=nav;
      this.t=nav.t;
    }

    incoming() {
      const {index,path,states}=this.nav;
      return index.workFor(path[0].fn.id,states);
    }

    outgoing() {
      const {index,path,states}=this.nav;
      return index.submittedFrom(path.at(-1)?.fn.id,states);
    }

    // Keep references to this revision only. A jump starts an independent
    // synchronous path, with one explicit shortcut to the former reading point.
    visit(work,source) {
      const {nav,t}=this,{view,plot}=nav;
      const path=nav.path;
      const target=path.at(-1).fn;
      const site=nav.selectedSite;
      const {x,y,scale}=plot.camera;
      view.bookmark();
      const back=view.navigation.returnPoint?.();
      const restore=()=>{
        this.crossing=undefined;
        if (!back?.()) return nav.go(path,site);
        const step=plot.data?.nodes.get(plot.selected)?.row;
        if (site) view.reveal(site);
        else if (step) view.reveal_step(step,true);
        else view.reveal(target);
        Object.assign(plot.camera,{x,y,scale,fitted:false});
        plot.camera.apply();
        nav.render();
      };
      if (source) nav.go(nav.index.path(source.owner.id),source.site);
      else {
        nav.go([{fn:work.fn}]);
        // A delayable job may schedule itself. Its chart is already on screen.
        if (target===work.fn && plot.data) plot.select(plot.main,true,false);
      }
      const label=source?t('返回处理路径','Return to handler path'):t('返回提交点','Return to submission');
      this.crossing={work,restore,label,target};
      nav.render();
    }

    context() {
      const {el}=ThreadStudioUI;
      const {work,restore,label,target}=this.crossing;
      const back=this.nav.action('↩ '+label+' · '+target.name,restore,'work-return');
      back.title=this.nav.view.label(target);
      return el('div','work-context',el('span','work-tag',this.t('异步','Async')),
        el('strong','',work.object.name),back);
    }

    sources(list,bar) {
      const {nav,t}=this,{el}=ThreadStudioUI;
      const rows=[];
      for (const work of this.incoming()) {
        const {object,fn,registration,submissions}=work;
        const visible=submissions.filter(item=>nav.index.workState(work,nav.states,item)!=='inactive');
        const row=(source,register)=>{
          const {site,owner}=source;
          const entry=owner && nav.index.entry(owner.id);
          const name=owner?site.name:object.kind;
          const key=[fn.name,object.name,owner?.name,entry,name,site.path,at(site)].join(' ').toLowerCase();
          return {key,build:()=>{
            const open=()=>owner?this.visit(work,source):nav.view.reveal(site);
            const item=nav.action('',open,register?'work-registration':'work-submit');
            item.dataset.site=site.id;
            item.title=site.path+' · '+at(site);
            const schedule=site.name.includes('schedule');
            const role=register?t('注册','Register'):schedule?t('排程','Schedule'):t('提交','Submit');
            item.append(el('span','work-tag',role));
            if (entry && entry!==owner.name) item.append(el('small','call-entry',entry));
            item.append(el('strong','',register?object.name:owner.name),el('span','call-position',at(site)),
              el('small','call-file',[register?owner?.name:object.name,name,site.path].filter(Boolean).join(' · ')));
            if (register && !visible.length) item.append(el('small','call-warning',
              t('未找到可确认的提交点','No confirmed submission site')));
            nav.sources.badge(item,nav.index.workState(work,nav.states,register?undefined:source));
            return item;
          }};
        };
        rows.push(row(registration,true));
        for (const item of visible) rows.push(row(item,false));
      }
      bar.append(el('span','',t('异步来源','Async sources')+' · '+nav.path[0].fn.name));
      nav.sources.rows(list,rows);
    }

    destination({work,submission}) {
      const {nav,t}=this,{site}=submission;
      const title=t('进入处理函数','Open handler')+' · '+work.fn.name;
      return {
        key:[work.object.name,site.name,work.fn.name,site.path,work.fn.path,at(site)].join(' ').toLowerCase(),
        sites:[site],
        build:()=>{
          const {el}=ThreadStudioUI;
          const item=nav.action('',()=>{
            nav.locate(site);
            this.visit(work);
          },'work-handler');
          item.dataset.site=site.id;
          item.title=site.path+' · '+at(site)+' · '+nav.view.label(work.fn);
          item.append(el('span','work-tag',t('异步','Async')),el('strong','',work.object.name),
            el('span','call-position',at(site)),el('small','call-file',site.name),el('span','',title));
          nav.sources.badge(item,nav.index.workState(work,nav.states,submission));
          // A source-ordered list already owns this submission's cursor.
          if (!nav.buttons.has(site)) nav.buttons.set(site,item);
          return item;
        }
      };
    }
  }
  return {mount:nav=>new links(nav)};
})();
