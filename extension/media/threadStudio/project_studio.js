'use strict';

/** The project graph stays in this panel. VS Code owns the actual source editor and its selection. */
(() => {
  const host=acquireVsCodeApi(), {el,button,toolIcon}=ThreadStudioUI;
  globalThis.ZephyrDiagramSyntax?.bind(host);
  const zh=document.documentElement.lang.startsWith('zh');
  const t=(chinese,english)=>zh?chinese:english;
  const send=(action,fields={})=>host.postMessage({action,...fields});
  const source=(op,fields={})=>send('projectSource',{op,...fields});
  const label=(node,name)=>{node.title=name;node.setAttribute('aria-label',name);return node;};
  const icon=(name,caption,act)=>label(button(toolIcon(name),act,'project-icon'),caption);

  class file_picker {
    constructor() {
      this.ticket=0;this.session=0;
      this.files=new ZephyrResultList(t,t('搜索工程文件或输入路径','Search project files or enter a path'),entry=>{
        this.open('pick',{uri:entry.uri});
      });
      const input=this.files.search;
      this.go=icon('go-to-file',t('按路径打开','Open path'),()=>this.open_path());
      this.go.disabled=true;
      const browse=icon('file-code',t('浏览工程文件…','Browse project files…'),()=>this.open('browse'));
      this.error=el('p','project-feedback');this.error.setAttribute('role','status');
      this.results=el('div','project-file-results',this.files.items,this.files.footer);
      this.results.id='project-file-results';this.results.hidden=true;
      input.setAttribute('aria-controls',this.results.id);input.setAttribute('aria-expanded','false');
      this.root=el('section','project-picker',el('div','project-file-tools',input,this.go,browse),this.results,this.error);
      for (const type of ['click','focus']) input.addEventListener(type,()=>this.show());
      input.addEventListener('input',()=>{this.path_request=undefined;this.error.textContent='';this.go.disabled=!input.value.trim();this.show();});
      input.addEventListener('keydown',event=>{
        if (event.isComposing || event.defaultPrevented || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
        if (event.key==='Enter' && input.value.trim()) {event.preventDefault();this.open_path();}
        if (event.key==='ArrowDown') {event.preventDefault();this.show();this.files.items.querySelector('button')?.focus();}
      });
      this.root.addEventListener('keydown',event=>{
        if (event.key==='Escape') {input.focus();this.close();event.preventDefault();}
      });
      this.root.addEventListener('focusout',event=>{
        if (event.relatedTarget && !this.root.contains(event.relatedTarget)) this.close();
      });
    }
    show() {
      if (!this.results.hidden) return;
      this.results.hidden=false;this.files.search.setAttribute('aria-expanded','true');
      const session=++this.session;
      this.files.remote(offset=>source('list',{session,request:++this.ticket,offset,query:this.files.search.value}));
    }
    close() {
      this.results.hidden=true;this.files.search.setAttribute('aria-expanded','false');++this.ticket;
    }
    page(message) {
      if (this.results.hidden || this.ticket!==message.request) return;
      if (message.error) {this.error.textContent=t('读取工程文件失败。请重新搜索。','Could not read project files. Search again.');return;}
      this.files.page(message.files,message.offset,message.total);
    }
    open_path() {
      const path=this.files.search.value.trim();
      if (path) this.open('openPath',{path});
    }
    open(op,fields) {
      this.error.textContent='';this.path_request=++this.ticket;
      source(op,{...fields,request:this.path_request});
    }
    result(message) {
      if (message.request!==this.path_request) return;
      this.path_request=undefined;
      if (message.ok) {
        this.close();this.files.search.value='';this.go.disabled=true;
        if (scope==='project' && file) {
          const line=cursor?.uri===file.uri?cursor.line:1;
          if (overview.inline) {
            const symbols=overview.model.functions.filter(fn=>fn.uri===file.uri);
            const fn=symbols.find(fn=>fn.line<=line && line<=fn.end) || symbols[0];
            if (fn) {open_path(fn);return;}
            open_relations();
          }
          panorama.focus_file(file.uri,line,0,true);
        }
      }
      else if (!message.cancelled) this.error.textContent=message.message || t('无法打开此路径。','Could not open this path.');
    }
  }

  const title=el('h1'), debug=new ZephyrStudioToolbar.DebugControls(t,send);
  const studio_action=op=>send('projectStudio',{op});
  const navigation=ZephyrProjectDiagram.history(window,direction=>studio_action(direction<0?'back':'forward'));
  function project_action(op,label,symbol) {
    const control=button(label,()=>studio_action(op));control.prepend(toolIcon(symbol));
    control.dataset.projectCommand=op;return control;
  }
  const designTools=ZephyrStudioToolbar.command_group(t('设计工具','Design tools'),
    project_action('newDesign',t('新建程序设计…','New program design…'),'add'),
    project_action('umlModeling',t('UML 建模…','UML modeling…'),'type-hierarchy'));
  const separate=project_action('separate',t('在独立窗口打开','Open in separate window'),'link-external');
  const analyze=button(t('静态统一解析','Analyze application'),()=>{
    select('project');panorama.set_scope('application',false,true);
    analysis_state({status:'running'});
    send_flow('analyzeApplication');
  },'project-analyze');
  analyze.disabled=true;
  const header=el('header','project-bar',el('div','project-title-row',title,separate),analyze,designTools,debug.root,debug.panels);
  header.id='commands';
  const analysis_status=el('span','analysis-status');analysis_status.setAttribute('role','status');
  const extension_link=(name,op)=>label(button(name,()=>studio_action(op)),
    t('在扩展中搜索 '+name,'Search Extensions for '+name));
  const service_hint=el('span','project-language-hint',
    t('要在编辑器中完整解析宏并按语义跳转到定义（F12），请启用 ',
      'For full macro analysis and semantic navigation (F12) in the editor, enable '),
    extension_link('Microsoft C/C++','findCppTools'),t(' 的 IntelliSense 或 ',' IntelliSense or '),
    extension_link('clangd','findClangd'),t('。','.'));
  service_hint.hidden=true;service_hint.setAttribute('role','status');
  let serviceAvailable;
  const feedback=el('p','project-feedback',analysis_status,service_hint);
  const meter=el('progress','project-analysis-meter');
  meter.hidden=true;
  let analyzing=false,indexing=false,progressRevision=0;
  function progress({stage,revision,scanned,completed,total,reused}) {
    if (revision<progressRevision) return;
    progressRevision=revision;
    indexing=true;analyze.disabled=true;
    overview.status.hidden=true;
    meter.hidden=false;
    const labels={
      discover:t('正在读取构建配置和源文件列表…','Reading build settings and source list…'),
      sources:t('正在索引源文件','Indexing sources')+' · '+completed+' / '+total,
      headers:t('正在解析头文件','Resolving headers'),
      link:t('正在关联函数调用和对象访问…','Linking calls and object uses…')
    };
    const parts=[labels[stage]];
    if (Number.isInteger(scanned)) parts.push(t('已索引文件 ','Files indexed ')+scanned);
    if (reused) parts.push(t('复用 ','Reused ')+reused);
    analysis_status.textContent=parts.join(' · ');
    meter.setAttribute('aria-label',analysis_status.textContent);
    if (stage==='sources' && total>0) {meter.max=total;meter.value=completed;}
    else meter.removeAttribute('value');
  }
  function end_progress() {
    meter.hidden=true;indexing=false;
    analyze.disabled=analyzing || !debug.trusted;
  }
  function trust(value) {
    debug.trust(value);analyze.disabled=!value || analyzing || indexing;
    service_hint.hidden=!value || serviceAvailable!==false;
    analyze.title=value?t('重新解析当前应用目标并更新所有分析视图','Reanalyze the active application target and update all analysis views'):
      t('请先信任工作区','Trust this workspace to analyze its sources');
  }
  function analysis_state(message) {
    const {status,applicationFiles,parsed,scanned,stale,skipped}=message;
    analyzing=status==='running';
    if (!analyzing) end_progress();
    if (status==='restricted') trust(false);
    overview.status.hidden=true;
    analyze.disabled=analyzing || !debug.trusted;
    analyze.textContent=analyzing?t('正在解析…','Analyzing…'):t('静态统一解析','Analyze application');
    if (analyzing) analysis_status.textContent=t('正在读取当前应用的源文件、依赖和调用关系…','Reading application sources, dependencies and calls…');
    else if (status==='ready') {
      const parts=[t('静态解析完成','Static analysis complete')];
      if (message.mode==='application') parts.push(t('按应用目录推断','Inferred from the application directory'));
      if (Number.isInteger(applicationFiles)) parts.push(t('应用源文件 ','Application files ')+applicationFiles);
      if (Number.isInteger(scanned)) parts.push(t('已索引文件 ','Indexed files ')+scanned);
      if (Number.isInteger(parsed)) parts.push(t('本次解析 ','Parsed ')+parsed);
      if (skipped) parts.push(t('跳过 ','Skipped ')+skipped);
      if (stale) parts.push(t('输入未完成 ','Incomplete sources ')+stale);
      analysis_status.textContent=parts.join(' · ');
    } else analysis_status.textContent=status==='restricted'?t('请信任工作区后重试。','Trust the workspace and retry.'):
      t('静态解析失败，可点击“静态统一解析”重试。','Static analysis failed. Choose Analyze application to retry.');
  }
  const notice=el('p','project-feedback');notice.setAttribute('role','status');
  let stepRequest=0;
  const send_flow=(op,fields)=>{
    const reader=op==='flowLocation' && fields?.preserveFocus;
    return send('projectFlow',{op,...fields,...(reader && {stepRequest:++stepRequest})});
  };
  function track(key) {
    if (scope==='function' || overview.inline) overview.bookmark();
    else if (scope==='project' && panorama.data) panorama.bookmark();
    if (scope==='concurrency' && concurrency.selected) concurrency.bookmark();
    select('object');trace.choose(key);
  }
  const overview=ZephyrProjectFlow.mount({t,send:send_flow,history:navigation,activate:()=>select('function'),onTrack:track,
    onChoose:fn=>{if (!overview.inline) panorama.focus_file(fn.uri,fn.line,fn.column,true,scope==='project');}});
  function show_function(fn,mode) {
    navigation.withoutVisit(()=>{
      select('function');overview.choose(fn.id,false);
      overview.set_mode(mode==='flow'?'flow':'calls');
      if (mode==='in' || mode==='out') overview.graph.change_direction(mode);
    });
    overview.bookmark();
  }
  const panorama=ZephyrProjectPanorama.mount({t,history:navigation,activate:()=>open_relations(false),onTrack:track,
    reveal:row=>overview.reveal(row),lookup:row=>send_flow('definition',{id:row.id,revision:overview.model.revision}),details:(fn,mode)=>{
    panorama.select(fn.id);
    if (mode==='flow' && pathsAvailable) open_path(fn);
    else show_function(fn,mode);
  }});
  const relationButton=button(t('关系总览','Relationships'),()=>open_relations());
  const pathButton=button(t('执行流程与工程关系','Control flow and relationships'),()=>{
    const selected=panorama.data?.nodes.get(panorama.selected);
    open_path(selected?.kind==='fn'?selected.row:overview.by_id.get(overview.selected));
  });
  const levels=el('nav','function-modes pan-levels',pathButton,relationButton);
  levels.setAttribute('aria-label',t('应用视图','Application view'));levels.hidden=true;
  const switches=el('div','pan-view-switches',panorama.scopes,levels);
  const pathHost=el('div','pan-path'),design=el('section','project-design',switches,panorama.root,pathHost);
  overview.root.append(design);
  let pathsAvailable=false,showPath=false,preferredLevel,application;
  panorama.scopeChanged=reset=>{
    if (reset) {preferredLevel=undefined;showPath=false;}
    update_levels();
  };
  panorama.bookmarkLevel=()=>{if (overview.inline) overview.bookmark();else panorama.bookmark();};
  overview.applicationGraph=()=>panorama.appGraph;
  overview.activatePath=fn=>{
    if (panorama.model?.status!=='ready') return false;
    panorama.set_scope('application',false);
    if (!pathsAvailable) return false;
    open_path(fn,false);return true;
  };
  // Keep only the newest snapshot. Hidden panels need neither a per-revision
  // object search index nor a concurrency graph until they become visible.
  let latestProject,pendingConcurrencyLocation;
  function load_panel(panel) {
    if (!latestProject || panel.model===latestProject) return false;
    panel.update(latestProject);
    return true;
  }
  function panel_history(getPanel) {
    // Bookmarks validate the selected object before activating their tab.
    return {visit:(key,restore)=>navigation.visit(key,()=>{load_panel(getPanel());return restore();})};
  }
  function show_concurrency() {
    load_panel(concurrency);
    if (!pendingConcurrencyLocation || concurrency.model?.status!=='ready') return;
    const {uri,line,column}=pendingConcurrencyLocation;
    pendingConcurrencyLocation=undefined;
    concurrency.focus_file(uri,line,column);
  }
  const concurrency=ZephyrProjectConcurrency.mount({t,send:send_flow,history:panel_history(()=>concurrency),activate:()=>select('concurrency'),onTrack:track,onReport:()=>studio_action('analysis')});
  const trace=ZephyrProjectObjectTrace.mount({t,send:send_flow,history:panel_history(()=>trace),activate:()=>select('object'),
    reveal:row=>overview.reveal(row),showFunction:show_function,
    showPanorama:item=>{open_relations(false);panorama.focus_object(item);},
    showConcurrency:item=>{select('concurrency');concurrency.focus_object(item);}});
  const panorama_tab=button(t('工程全景','Project panorama'),()=>select('project'));
  const graph_tab=button(t('函数调用图','Call graph'),()=>select('function'));
  const object_tab=button(t('对象跟踪','Object trace'),()=>select('object'));
  const concurrency_tab=button(t('并发分析','Concurrency'),()=>select('concurrency'));
  const uml_tab=button(t('UML 设计图','UML design diagrams'),()=>{
    const canvas=overview.inline?overview.control:panorama;
    const node=scope==='project' && canvas.data?.nodes.get(canvas.selected);
    const action=node && canvas.umlAction(node);
    if (action) action[1]();else select('uml');
  });
  const uml=ZephyrSourceUmlView.mount({t,overview,history:navigation,locate:locate_uml,
    activate:kind=>{uml.set_kind(kind);select('uml');},onKind:()=>select('uml'),
    save:fields=>send('projectStudio',{op:'exportSourceUml',...fields})});
  overview.root.append(uml.root);
  for (const canvas of [overview.control,panorama]) canvas.umlAction=node=>panorama_uml_action(canvas,node);
  overview.needsControl=()=>scope==='uml' && uml.kind==='activity';
  overview.functions?.addEventListener('change',()=>{if (scope==='uml') uml.sync();});
  const file_tab=button(t('当前文件','Current file'),()=>select('file'));
  const tabs=el('nav','project-views',panorama_tab,graph_tab,object_tab,concurrency_tab,uml_tab,file_tab);tabs.setAttribute('aria-label',t('源码分析','Source analysis'));
  const file_title=el('strong'),file_status=el('small','project-status');
  const open_file=icon('link-external',t('在原生编辑器中打开当前文件','Open current file in native editor'),()=>reveal(cursor?.uri===file?.uri?cursor.line:1));
  const back=button(t('返回调用点','Back to call site'),()=>source('backDefinition'));
  back.hidden=true;open_file.disabled=true;
  const nav=el('nav'),data=el('div'),definitions=el('div','project-definitions');
  const current_file=el('header','project-file-heading',file_title,open_file,back,file_status);
  const outline=el('section','project-outline');
  const outline_page_size=50,outline_lines=new Map();
  let outline_uri,outline_page=0,outline_selected;
  const file_pane=el('section','project-file-pane',outline,nav,data);
  const picker=new file_picker();
  const relations=ZephyrSourceRelations.mount({nav,container:data,t,onLine:reveal,
    onFlow:(symbol,doc)=>{
      const fn=overview.model?.functions.find(f=>f.uri===doc.uri && f.name===symbol.name && f.line===symbol.line && f.column===symbol.column);
      if (!fn) {notice.textContent=t('工程索引尚未定位此函数，请等待刷新。','Waiting for the project index to locate this function.');overview.refresh();return;}
      navigation.visit(JSON.stringify(['file',doc.uri,fn.line,fn.column]),()=>{
        if (file?.uri!==doc.uri) return false;
        select('file');
      });
      show_function(fn,'flow');
    },
    onDefinition:(line,name,column)=>source('definition',{...root_fields(),line,name,column}),
    onHierarchy:(op,fields)=>source(op,op==='hierarchyReveal'?{...root_fields(),...fields,navigationId:++serial}:{...root_fields(),...fields}),
    onExportClassDiagram:()=>source('exportClassDiagram',root_fields())});
  let file,cursor,serial=0,started=false,scope;
  const root=document.getElementById('project-studio');
  const fileBar=el('div','project-file-bar',picker.root,current_file);
  root.replaceChildren(header,meter,feedback,fileBar,tabs,notice,definitions,overview.root,trace.root,concurrency.root,file_pane);
  select(host.getState()?.scope || 'project');set_file({});

  function render_level() {
    const inline=scope==='project' && showPath && pathsAvailable;
    pathHost.hidden=!inline;panorama.root.hidden=inline || scope!=='project';
    levels.hidden=!pathsAvailable;
    relationButton.setAttribute('aria-pressed',String(!inline));
    pathButton.setAttribute('aria-pressed',String(inline));
    overview.present_path(inline?pathHost:undefined);
    if (!panorama.root.hidden && panorama.layout && !panorama.drawn) panorama.paint();
  }
  function update_levels() {
    const model=panorama.model;
    const changed=model?.applicationUri!==application;
    if (changed) {preferredLevel=undefined;application=model?.applicationUri;}
    pathsAvailable=Boolean(panorama.appGraph && panorama.scope==='application' && !panorama.scopes.hidden && panorama.main!==undefined);
    const opening=changed || !showPath;
    showPath=pathsAvailable && preferredLevel!=='relations';
    if (showPath && opening && !preferredLevel && !overview.control.pathNav?.resumesTarget()) {
      const atCursor=cursor && model.functions.find(fn=>fn.uri===cursor.uri && fn.line<=cursor.line && cursor.line<=fn.end && panorama.appGraph.nodes.has(fn.id));
      overview.choose(atCursor?.id ?? panorama.main);
    } else if (showPath && !panorama.catalog.nodes.has(overview.selected)) overview.choose(panorama.main);
    render_level();
  }
  function open_path(fn,remember=true) {
    if (!pathsAvailable || !fn) return;
    if (remember && scope==='project') panorama.bookmarkLevel();
    preferredLevel='path';showPath=true;
    if (overview.selected!==fn.id) overview.choose(fn.id);
    select('project');
    if (remember) overview.bookmark();
  }
  function open_relations(remember=true) {
    if (remember && overview.inline) overview.bookmark();
    preferredLevel='relations';showPath=false;select('project');
    if (remember && panorama.data) panorama.bookmark();
  }
  function panorama_uml_action(canvas,node) {
    if (scope!=='project' || !overview.model || canvas.modules?.mode==='overview') return;
    const {row}=node;
    let target;
    if (node.kind==='fn' || Number.isInteger(row.step)) {
      if (overview.by_id.has(row.id)) target={kind:'activity',id:row.id,key:row.step};
    } else if (['site','ref','library'].includes(node.kind)) {
      const owner=overview.model.functions.find(fn=>fn.uri===row.uri && fn.line<=row.line && row.line<=fn.end &&
        fn.calls.some(site=>site.id===row.id));
      if (owner) target={kind:'activity',id:owner.id,site:row};
    } else {
      const key=node.key;
      if (panorama.appGraph?.nodes.has(key) && ['irq','object','global','task'].includes(node.kind))
        target={kind:'communication',key};
    }
    if (!target) return;
    const label=target.kind==='activity'?t('打开 UML 活动图','Open UML activity diagram'):t('打开 UML 通信图','Open UML communication diagram');
    return [label,()=>{
      canvas.select(node.key,false);
      const goBack=navigation.returnPoint();
      const {x,y,scale,fitted}=canvas.camera;
      uml.open_from_panorama(target,()=>{
        if (!goBack?.()) return false;
        Object.assign(canvas.camera,{x,y,scale,fitted});canvas.camera.apply();return true;
      });
    }];
  }
  function locate_uml(kind,item) {
    if (!overview.model) return;
    uml.canvas().bookmark();
    panorama.set_scope('application',false);
    if (kind==='activity') {
      const fn=overview.by_id.get(item.row.id);
      if (!fn) return;
      open_path(fn,false);
      if (!overview.inline) show_function(fn,'flow');
      const control=overview.control;
      if (!control.data) return;
      control.select(item.row.step,true);
      if (item.from!==undefined) {
        const pair=control.layout.pairs.get(JSON.stringify([item.from,item.to,'flow',item.label || '']));
        if (pair) control.selectEdge(pair);
      }
      return;
    }
    open_relations(false);
    if (item.key!==undefined) {panorama.select(item.key,true);return;}
    panorama.select(item.from,true,false);
    // Conditional paths may insert guards or per-call nodes between the original endpoints.
    // Match the exact evidence site and relation kind after this local graph is expanded.
    for (const pair of panorama.layout.pairs.values()) {
      if (pair.kind!==item.kind) continue;
      const matches=pair.links.some(link=>item.row.id!==undefined?link.row.id===item.row.id:
        link.row.trackKey===item.row.trackKey && link.row.useIndex===item.row.useIndex && link.to===item.to);
      if (matches) {panorama.center(pair.to);panorama.selectEdge(pair);return;}
    }
  }
  function select(next) {
    if (scope==='object' && next!=='object') trace.clear_focus();
    scope=['concurrency','file','function','object','uml'].includes(next)?next:'project';
    overview.root.hidden=!['project','function','uml'].includes(scope);
    overview.root.classList.toggle('uml-whole-app',scope==='uml' && uml.kind==='communication');
    for (const [id,tab,pane] of [['project',panorama_tab,design],['function',graph_tab,overview.graph.root],['object',object_tab,trace.root],['concurrency',concurrency_tab,concurrency.root],['file',file_tab,file_pane],['uml',uml_tab,uml.root]]) {
      tab.setAttribute('aria-pressed',String(scope===id));pane.hidden=scope!==id;
    }
    render_level();
    if (scope==='project' && !overview.inline && panorama.needsCenter && panorama.selected!==undefined) panorama.center(panorama.selected);
    if (scope==='object' && !load_panel(trace)) trace.show();
    if (scope==='concurrency') show_concurrency();
    if (scope==='uml') uml.sync();
    host.setState({...host.getState(),scope});
  }
  function root_fields() {return file && {uri:file.uri,version:file.current,graphRevision:file.graphRevision};}
  function reveal(line,uri,column) {
    if (!file || !Number.isInteger(line) || line<1) return;
    if (uri && uri!==file.uri) source('revealHeader',{...root_fields(),file:uri,line,navigationId:++serial});
    else source('edit',{...root_fields(),line,column:column ?? (cursor?.uri===file.uri && cursor.line===line?cursor.column:undefined)});
  }
  function show_outline(doc) {
    if (outline_uri!==doc?.uri) outline_page=0;
    outline_uri=doc?.uri;outline_selected=undefined;outline_lines.clear();
    outline.replaceChildren();outline.hidden=!doc?.outline?.length;
    if (outline.hidden) return;
    doc.outline.forEach((symbol,index)=>{
      if (!outline_lines.has(symbol.line)) outline_lines.set(symbol.line,[]);
      outline_lines.get(symbol.line).push(index);
    });
    outline_page=Math.min(outline_page,Math.floor((doc.outline.length-1)/outline_page_size));
    draw_outline();follow_outline();
  }
  function draw_outline() {
    const doc=file,start=outline_page*outline_page_size;
    const list=el('ul');
    for (const [i,symbol] of doc.outline.slice(start,start+outline_page_size).entries()) {
      const row=button(el('span','',symbol.name),()=>reveal(symbol.line,doc.uri,symbol.column));
      row.append(el('small','',symbol.detail),el('small','outline-line','L'+symbol.line));
      row.style.paddingInlineStart=(.4+Math.min(6,symbol.depth)*.9)+'em';row.dataset.index=String(start+i);
      row.setAttribute('aria-current',start+i===outline_selected?'location':'false');
      list.append(el('li','',row));
    }
    outline.replaceChildren(el('h2','',t('文件声明','File symbols')),list);
    const pages=Math.ceil(doc.outline.length/outline_page_size);
    if (pages<2) return;
    const turn=step=>{outline_page+=step;draw_outline();outline.querySelector('li button')?.focus();};
    const prev=button(t('上一页','Previous'),()=>turn(-1)),next=button(t('下一页','Next'),()=>turn(1));
    prev.disabled=outline_page===0;next.disabled=outline_page===pages-1;
    outline.append(el('nav','outline-pages',prev,el('span','',(outline_page+1)+' / '+pages),next));
  }
  function follow_outline() {
    if (outline.hidden || file?.uri!==cursor?.uri) return;
    const matches=outline_lines.get(cursor.line) || [];
    outline_selected=matches.filter(i=>file.outline[i].column<=cursor.column)
      .reduce((best,i)=>best===undefined || file.outline[i].column>file.outline[best].column?i:best,undefined) ?? matches[0];
    const page=outline_selected===undefined?outline_page:Math.floor(outline_selected/outline_page_size);
    if (page!==outline_page) {outline_page=page;draw_outline();return;}
    for (const row of outline.querySelectorAll('[data-index]')) row.setAttribute('aria-current',Number(row.dataset.index)===outline_selected?'location':'false');
  }
  function file_message(doc) {
    if (!doc) return t('选择工程文件查看其执行流。','Choose a project file to inspect its flow.');
    if (doc.issue==='unsupported') return doc.outline?.length?'':t('可在右侧直接编辑。语言服务尚未提供文件声明。','Edit in the right-hand editor. No file symbols are available.');
    if (doc.issue==='size') return t('超过 256 KiB，已在编辑器中打开。','File exceeds 256 KiB and is open in the editor.');
    if (doc.issue) return t('输入未完成','Incomplete input')+(doc.line?' · L'+doc.line:'');
    return doc.dirty?t('未保存','Unsaved'):'';
  }
  function set_file(message) {
    const next=message.source;
    if (file?.uri!==next?.uri || file?.current!==next?.current) definitions.replaceChildren();
    if (next && file?.uri!==next.uri && !overview.inline) panorama.focus_file(next.uri,1);
    file=next;
    if (typeof message.trusted==='boolean') trust(message.trusted);
    open_file.disabled=!file;back.hidden=!message.canReturn;
    file_title.textContent=file?.displayPath || file?.name || '';
    file_title.title=file_title.textContent;file_status.textContent=file_message(file);
    show_outline(file);relations.update(file || {current:0});
    if (cursor && file && scope==='file') relations.follow_line(cursor.line,cursor.uri,file.uri,cursor.column);
  }
  function show_definitions(message) {
    const list=new ZephyrResultList(t,t('筛选定义','Filter definitions'),entry=>{
      definitions.replaceChildren();source('chooseDefinition',{id:message.id,index:entry.uri});
    });
    list.set(message.files);
    definitions.replaceChildren(el('strong','',message.name),message.files.length?list.root:
      el('small','',t('语言服务尚未返回定义，请核对索引和编译配置。','No definition returned. Check the index and build configuration.')),
      button(t('关闭','Close'),()=>definitions.replaceChildren()));
  }
  function receive({data:message}) {
    if (message?.objectTable) message=ZephyrObjectTransfer.unpack_model(message);
    switch(message?.type) {
    case 'openProjectStudio':
      title.textContent=message.application || t('工程执行流','Project flow');title.title=title.textContent;
      trust(Boolean(message.trusted));
      if (!started) {started=true;source('enter');overview.refresh();}
      break;
    case 'debugState': debug.update(message);break;
    case 'projectDebugPause': overview.set_pause(message.location);break;
    case 'openSourceUml':
      if (message.id!==undefined) {
        if (message.revision!==overview.model?.revision || !overview.by_id.has(message.id)) {
          notice.textContent=t('工程索引已更新，请重新打开此函数的 UML 图。','The project index changed. Reopen the UML diagram for this function.');break;
        }
        overview.choose(message.id);
      }
      uml.forget_origin();uml.set_kind(message.kind);select('uml');break;
    case 'sourceUmlExportResult': uml.result(message);break;
    case 'projectLanguageService':
      serviceAvailable=message.available;
      service_hint.hidden=!debug.trusted || serviceAvailable!==false;
      break;
    case 'projectAnalysisProgress': progress(message);break;
    case 'projectAnalysisState': analysis_state(message);break;
    case 'projectFlow':
      if (message.status!=='loading') end_progress();
      notice.textContent='';
      if (!analyzing) {
        analysis_status.textContent='';
        overview.status.hidden=false;
      }
      latestProject=message;
      overview.update(message);panorama.update(message);update_levels();
      if (scope==='object' || message.status!=='ready') load_panel(trace);
      if (scope==='concurrency') show_concurrency();
      else if (message.status!=='ready') load_panel(concurrency);
      uml.sync();
      break;
    case 'trackAtLocation': select('object');trace.at_location(message);break;
    case 'projectObjectRuntime': trace.runtime_result(message);break;
    case 'projectObjectExcerpts': trace.show_excerpts(message);break;
    case 'projectObjectRename': trace.result(message);break;
    case 'projectObjectWrappers': trace.wrapperForm?.result(message);break;
    case 'projectControlFlow': if (overview.receive_control(message)) uml.sync();break;
    case 'projectChoices': picker.page(message);break;
    case 'projectPathResult': picker.result(message);break;
    case 'projectSource': set_file(message);break;
    case 'projectHierarchy': relations.receive_hierarchy(message);break;
    case 'projectDefinitions': show_definitions(message);break;
    case 'projectLocation':
      if (message.stepRequest!==undefined && message.stepRequest!==stepRequest) break;
      cursor=message;
      // The reader already selected its exact node (including fold or call instance).
      // Only an independent editor movement should choose a node from line/column.
      if (message.stepRequest===undefined) {
        stepRequest++;overview.focus_file(message.uri,message.line,message.column);
      }
      if (scope==='uml' && uml.kind==='activity') uml.sync();
      if (!overview.inline) panorama.focus_file(message.uri,message.line,message.column);
      pendingConcurrencyLocation=message;
      if (scope==='concurrency') show_concurrency();
      follow_outline();
      if (file && scope==='file') relations.follow_line(message.line,message.uri,file.uri,message.column);
      break;
    default: if (message?.notice) notice.textContent=message.notice;
    }
  }
  window.addEventListener('message',receive);
  host.postMessage({action:'ready'});
})();
