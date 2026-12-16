'use strict';

globalThis.ZephyrSourceRelations = (() => {
  const {el,button,codeLabel} = ThreadStudioUI;

  /** Render the current document's lexical index and locate selected lines in the owning editor. */
  function mount({nav,container,t,onLine,onExportClassDiagram,onDefinition,onHierarchy,onFlow}) {
    nav.classList.add('zv-source-tabs');
    container.classList.add('zv-source-relations');
    const tabs = {signals:t('信号流','Signals'),paths:t('调用路径','Call paths'),calls:t('调用点','Call sites'),entries:t('线程入口','Entries'),symbols:t('声明','Declarations'),class_diagram:t('UML 类图','UML classes')};
    const kinds = {function:t('函数','Function'),thread:t('线程','Thread'),object:t('内核对象','Kernel object'),reference:t('使用位置','Use site')};
    const directions = {in:t('接收','Receive'),out:t('发送','Send'),access:t('访问','Access'),call:t('调用','Call'),
      indirect:t('间接调用 · 目标待核对','Indirect call · check target'),entry:t('入口','Entry')};
    const expanded = new Set();
    let state,mode,uml,paths,selected,limit=40;
    const query=el('input','');
    query.type='search';
    query.placeholder=t('筛选名称、操作或行号…','Filter by name, operation or line…');
    query.setAttribute('aria-label',query.placeholder);
    const count=el('output','');
    const filter=el('div','source-filter',query,count);
    filter.hidden=true;
    nav.after(filter);
    query.oninput=()=>{limit=40;draw_list();};
    query.onkeydown=event=>{
      if(event.key==='Escape' && query.value){query.value='';query.dispatchEvent(new Event('input'));event.preventDefault();}
      if(event.key==='ArrowDown'){
        const first=container.querySelector('button.via:enabled,button[data-source-pick]:enabled');
        if(first){first.focus();event.preventDefault();}
      }
    };

    function highlight(control) {
        container.querySelector('[data-source-pick][aria-pressed="true"]')?.setAttribute('aria-pressed','false');
        selected=control?.dataset.sourcePick;
        control?.setAttribute('aria-pressed','true');
    }
    function source_link(label,line,css,key,activate=onLine) {
      const control=button(label,()=>{
        highlight(control);
        activate(line);
      },css);
      control.dataset.sourcePick=key;
      control.dataset.sourceLine=line;
      control.setAttribute('aria-pressed',String(selected===key));
      control.disabled=!!state.issue || state.current!==state.version;
      control.title=t('转到源码第 ','Go to source line ')+line;
      return control;
    }
    function definition_link(row,key) {
      if (!onDefinition || row.direction!=='call' || row.destination.kind!=='reference') return;
      const label=t('转到定义','Go to definition');
      const jump=source_link(label,row.line,'call-definition',key,()=>onDefinition(row.line,row.lookupName || row.operation,row.column));
      jump.title=label+' · '+row.operation;
      return jump;
    }
    function symbol(item,key) {
      const node=source_link('',item.line,'node',key);
      const kind=kinds[item.kind] || item.kind;
      node.append(codeLabel('strong','',item.name,state.uri,item.kind),el('small','',kind+' · L'+item.line));
      if (item.signature) node.title+='\n'+item.signature;
      return node;
    }
    function declaration(item,key) {
      const conditional=item.conditional ? t(' · 条件编译',' · conditional') : '';
      if (!item.count) {
        const control=item.kind ? symbol(item,key) : source_link(item.name,item.line,'member',key);
        if (conditional) control.append(el('small','',conditional));
        return control;
      }
      const summary=el('summary','',item.name+' · '+item.count+conditional);
      const group=el('details','type',summary);
      group.open=expanded.has(key);
      group.addEventListener('toggle',()=>{
        if (!group.isConnected || query.value.trim()) return;
        if (group.open) expanded.add(key); else expanded.delete(key);
      });
      group.append(symbol(item,key),...item.members.map((member,i)=>declaration(member,key+'/'+i)));
      if (item.count>item.members.length) group.append(el('small','',t('更多成员见源码','Open the declaration for remaining members.')));
      return group;
    }
    function relation(row,key) {
      const via=source_link('',row.line,'via',key+'/site');
      const caption=directions[row.direction]+(row.conditional ? t(' · 条件编译',' · conditional') : '');
      via.append(el('small','',caption),codeLabel('code','',row.operation,state.uri,'function'));
      if (row.arguments) via.title+='\n'+row.operation+'('+row.arguments+')';
      const definition=definition_link(row,key+'/definition'), target=symbol(row.destination,key+'/target');
      const edge=el('div','relation',symbol(row.source,key+'/source'),via,definition?el('div','call-target',target,definition):target);
      edge.dataset.direction=row.direction;
      return edge;
    }

    // Group identical spellings within the same caller. Each use retains its own lookup position.
    function call_groups(matches) {
      const groups=new Map();
      for (const pair of matches) {
        const [row]=pair;
        const key=JSON.stringify([row.source.id || [row.source.name,row.source.line],row.operation,
          row.destination.id,row.lookupName,row.direction]);
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(pair);
      }
      return [...groups.values()].map(sites=>{
        const [row,key]=sites[0],target=row.destination;
        const caller=symbol(row.source,key+'/source');
        const callee=target.kind==='function'?symbol(target,key+'/target'):codeLabel('strong','file-call-name',target.name,state.uri,'function');
        const arrow=el('span','file-call-arrow');
        arrow.setAttribute('aria-label',directions[row.direction]);arrow.setAttribute('role','img');
        const heading=el('div','file-call-heading',caller,arrow,callee);
        const group=el('section','file-call-group',heading);
        group.dataset.direction=row.direction;
        if (row.direction==='indirect') heading.append(el('small','',directions.indirect));
        for (const [site,id] of sites) {
          const jump=source_link('',site.line,'file-call-site',id+'/site',()=>onLine(site.line,state.uri,site.column));
          jump.dataset.column=site.column;
          const expression=site.operation+'('+site.arguments+')';
          jump.append(el('span','file-call-line','L'+site.line),codeLabel('code','',expression,state.uri));
          jump.title=expression+' · L'+site.line;
          if (site.conditional) jump.append(el('small','',t('条件编译','Conditional')));
          group.append(el('div','file-call-use',jump,definition_link(site,id+'/definition')));
        }
        return group;
      });
    }
    const search_text=new WeakMap();
    function searchable(item) {
      if (!search_text.has(item)) {
        const text=[item.name,item.kind,item.signature,item.operation,item.arguments,item.source?.name,item.destination?.name,
          directions[item.direction],'L'+item.line,...(item.members || []).map(searchable)].filter(Boolean).join(' ');
        search_text.set(item,text.toLowerCase());
      }
      return search_text.get(item);
    }

    function draw_list(focus_from) {
      const graph=state.graph, terms=query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches=[];
      graph[mode].forEach((item,i)=>{
        if(terms.every(term=>searchable(item).includes(term))) matches.push([item,String(i)]);
      });
      const render=mode==='symbols' ? declaration : relation;
      const visible=matches.slice(0,limit);
      const items=mode==='calls'?call_groups(visible):visible.map(([item,key])=>render(item,key));
      const first_new=mode==='calls' && matches[focus_from]?matches[focus_from][1]+'/site':items[focus_from];
      if (!items.length) items.push(el('p','empty',terms.length ? t('没有匹配项。','No matches.') :
        t('当前文件未识别到此类关系。','No matching relationships in this file.')));
      if(limit<matches.length) items.push(button(t('显示更多','Show more'),()=>{
        const previous=limit;limit+=40;draw_list(previous);
      },'more'));
      count.textContent=terms.length?matches.length+' / '+graph[mode].length:'';
      container.replaceChildren(...items);
      for(const group of container.querySelectorAll('details')){
        if(terms.length && [...group.querySelectorAll('.member')].some(member=>terms.every(s=>member.textContent.toLowerCase().includes(s)))) group.open=true;
      }
      const focus=typeof first_new==='string'?container.querySelector('[data-source-pick="'+first_new+'"]'):
        first_new?.matches('button')?first_new:first_new?.querySelector('summary,button:enabled');
      focus?.focus();
      report_coverage(graph);
    }

    function report_coverage(graph,parent=container) {
      if (graph.omitted) parent.append(el('small','',t('已省略 ','Omitted ')+graph.omitted+t(' 项。',' items.')));
      if (graph.coverage?.opaqueMacros) parent.append(el('small','',t('未展开的宏调用：','Unexpanded macro calls: ')+graph.coverage.opaqueMacros));
      if (graph.coverage?.branchProjection) parent.append(el('small','',t('互斥分支共用定界符，仅展示一组候选分支。','Conditional alternatives share delimiters. Showing one candidate branch selection.')));
    }

    function switch_tab(id) {
      if(mode===id) return;
      selected=undefined;mode=id;limit=40;query.value='';draw();
      nav.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    }

    function draw_tabs(graph) {
      const controls=Object.entries(tabs).map(([id,title])=>{
        const total=id==='class_diagram' ? graph.class_diagram?.nodes.length || 0 : graph[id]?.length;
        const control=button(total===undefined?title:title+' · '+total,()=>switch_tab(id));
        control.dataset.mode=id;control.setAttribute('aria-pressed',String(id===mode));return control;
      });
      nav.replaceChildren(...controls);
    }

    function draw(keep_focus=false) {
      const graph=state.graph;
      if (mode!=='class_diagram' || !graph) {uml?.dispose();uml=undefined;}
      nav.hidden=!graph;
      filter.hidden=!graph || mode==='paths' || mode==='class_diagram' || !graph[mode].length;
      if (!graph) {container.replaceChildren();nav.replaceChildren();return;}
      const active=nav.contains(document.activeElement) && document.activeElement.dataset.mode;
      const previous=keep_focus && container.contains(document.activeElement) && document.activeElement.dataset.sourcePick;
      draw_tabs(graph);
      if (mode==='class_diagram') {
        if (!uml) {
          uml=ZephyrClassDiagram.mount({t,onLine,onExportClassDiagram});
          container.replaceChildren(uml.root);
        }
        uml.update(graph.class_diagram || {nodes:[],edges:[]},Boolean(state.issue) || state.current!==state.version,state.uri,state.graphRevision ?? state.version);
      } else if(mode==='paths') {
        paths??=new source_call_paths(t,source_link,definition_link,()=>{selected=undefined;},onHierarchy,onFlow);
        container.replaceChildren(paths.mount(graph,state));
        if (paths.root) report_coverage(graph,paths.coverage);
      } else {
        draw_list();
      }
      if(active) nav.querySelector('[data-mode="'+active+'"]')?.focus({preventScroll:true});
      if(previous) container.querySelector('[data-source-pick="'+CSS.escape(previous)+'"]:enabled')?.focus({preventScroll:true});
    }

    function update(next) {
      const new_file=!mode || state?.uri!==next.uri || !state.graph;
      if(new_file || state.version!==next.version){
        selected=undefined;expanded.clear();
        if(new_file) {paths?.project?.close();paths=undefined;} else paths?.reset_revision();
      }
      if(new_file){
        mode=Object.keys(tabs).find(id=>id==='paths' ? next.graph?.calls.length || next.graph?.macroSites?.length : id==='class_diagram' ?
          next.graph?.class_diagram?.nodes.length : next.graph?.[id]?.length) || 'signals';
        query.value='';limit=40;
      }
      const unchanged=state && !new_file && state.version===next.version && state.current===next.current &&
        state.graphRevision===next.graphRevision && state.issue===next.issue && Boolean(state.graph)===Boolean(next.graph);
      const keep_focus=!new_file && state.version===next.version;
      state=next;
      if(!unchanged) draw(keep_focus);
    }

    /** Return to the same visible evidence or, after a file or tab change, its active tab. */
    function focus_selection() {
      const trigger=container.querySelector('button[aria-pressed="true"][data-source-pick]:enabled,button[aria-pressed="true"][data-pick]:enabled');
      const available=trigger?.checkVisibility ? trigger.checkVisibility() : trigger?.getClientRects().length;
      const target=available?trigger:nav.querySelector('[aria-pressed="true"]');
      target?.focus();
      return !!target;
    }

    /** 同一版本内跟随源码行。没有可核对的唯一证据时清空旧选择。 */
    function follow_line(line,file,root_uri,column) {
      if(!Number.isSafeInteger(line) || line<1 || !state?.graph || root_uri!==state.uri || state.current!==state.version || state.issue) return false;
      if(mode==='class_diagram') return uml?.follow_line(line,file,column) ?? false;
      if(mode==='paths' && paths?.scope==='project') return paths.project?.follow_line(line,file) ?? false;
      if(file!==state.uri) return false;
      const same=container.querySelector('[data-source-line="'+line+'"][aria-pressed="true"]');
      if(same && !(mode==='calls' && Number.isInteger(column))){same.scrollIntoView({block:'nearest',inline:'nearest'});return true;}
      let control;
      if(mode==='paths') {
        const key=paths.reveal_line(line);
        if(key) control=container.querySelector('[data-source-pick="'+CSS.escape(key)+'"]');
      } else {
        const matches=container.querySelectorAll('[data-source-line="'+line+'"]');
        const sites=[...matches].filter(item=>item.matches('.via,.file-call-site'));
        if(sites.length>1 && mode==='calls' && Number.isInteger(column)) {
          control=sites.findLast(item=>Number(item.dataset.column)<=column);
        } else if(sites.length===1) control=sites[0];
        else if(matches.length===1) control=matches[0];
      }
      highlight(control);
      if (!control) return false;
      for(let details=control.closest('details');details;details=details.parentElement.closest('details')) details.open=true;
      control.scrollIntoView({block:'nearest',inline:'nearest'});
      return true;
    }
    function receive_hierarchy(message) {
      if (message?.type==='projectHierarchy') paths?.project?.receive(message);
    }
    return {update,focus_selection,follow_line,receive_hierarchy};
  }
  return {mount};
})();
