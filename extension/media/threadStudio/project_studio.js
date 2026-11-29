'use strict';

/** The project graph stays in this panel. VS Code owns the actual source editor and its selection. */
(() => {
  const host=acquireVsCodeApi(), {el,button,toolIcon}=ThreadStudioUI;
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
      if (message.ok) this.close();
      else if (!message.cancelled) this.error.textContent=message.message || t('无法打开此路径。','Could not open this path.');
    }
  }

  const title=el('h1'), debug=new ZephyrStudioToolbar.DebugControls(t,send);
  const studio_action=op=>send('projectStudio',{op});
  const more=ZephyrStudioToolbar.menu(t('更多','More'),[
    button(t('分析工程并发','Analyze project concurrency'),()=>studio_action('analysis')),
    button(t('UML 建模…','UML modeling…'),()=>studio_action('umlModeling')),
    button(t('新建程序设计…','New program design…'),()=>studio_action('newDesign')),
    button(t('在独立窗口打开','Open in separate window'),()=>studio_action('separate'))],'tools');
  const header=el('header','project-bar',title,debug.root,more);header.id='commands';
  const notice=el('p','project-feedback');notice.setAttribute('role','status');
  const overview=ZephyrProjectFlow.mount({t,send:(op,fields)=>send('projectFlow',{op,...fields})});
  const graph_tab=button(t('工程执行流','Project flow'),()=>select('project'));
  const file_tab=button(t('当前文件','Current file'),()=>select('file'));
  const tabs=el('nav','project-views',graph_tab,file_tab);tabs.setAttribute('aria-label',t('执行流范围','Flow scope'));
  const file_title=el('strong'),file_status=el('small','project-status');
  const open_file=icon('link-external',t('在原生编辑器中打开当前文件','Open current file in native editor'),()=>reveal(cursor?.uri===file?.uri?cursor.line:1));
  const back=button(t('返回调用点','Back to call site'),()=>source('backDefinition'));
  back.hidden=true;open_file.disabled=true;
  const nav=el('nav'),data=el('div'),definitions=el('div','project-definitions');
  const current_file=el('header','project-file-heading',file_title,open_file,back,file_status);
  const outline=el('section','project-outline');
  const file_pane=el('section','project-file-pane',definitions,outline,nav,data);
  const picker=new file_picker();
  const relations=ZephyrSourceRelations.mount({nav,container:data,t,onLine:reveal,
    onDefinition:(line,name,column)=>source('definition',{...root_fields(),line,name,column}),
    onHierarchy:(op,fields)=>source(op,op==='hierarchyReveal'?{...root_fields(),...fields,navigationId:++serial}:{...root_fields(),...fields}),
    onExportClassDiagram:()=>source('exportClassDiagram',root_fields())});
  let file,cursor,serial=0,started=false,scope;
  const root=document.getElementById('project-studio');
  root.replaceChildren(header,picker.root,current_file,tabs,notice,overview.root,file_pane);
  select(host.getState()?.scope==='file'?'file':'project');set_file({});

  function select(next) {
    scope=next;
    graph_tab.setAttribute('aria-pressed',String(next==='project'));file_tab.setAttribute('aria-pressed',String(next==='file'));
    overview.root.hidden=next!=='project';file_pane.hidden=next!=='file';
    host.setState({...host.getState(),scope});
  }
  function root_fields() {return file && {uri:file.uri,version:file.current,graphRevision:file.graphRevision};}
  function reveal(line,uri,column) {
    if (!file || !Number.isInteger(line) || line<1) return;
    if (uri && uri!==file.uri) source('revealHeader',{...root_fields(),file:uri,line,navigationId:++serial});
    else source('edit',{...root_fields(),line,column:column ?? (cursor?.uri===file.uri && cursor.line===line?cursor.column:undefined)});
  }
  function show_outline(doc) {
    outline.replaceChildren();outline.hidden=!doc?.outline?.length;
    if (outline.hidden) return;
    const list=el('ul');
    for (const symbol of doc.outline) {
      const row=button(el('span','',symbol.name),()=>reveal(symbol.line,doc.uri,symbol.column));
      row.append(el('small','',symbol.detail),el('small','outline-line','L'+symbol.line));
      row.style.paddingInlineStart=(.4+Math.min(6,symbol.depth)*.9)+'em';row.dataset.line=String(symbol.line);
      list.append(el('li','',row));
    }
    outline.append(el('h2','',t('文件声明','File symbols')),list);follow_outline();
  }
  function follow_outline() {
    if (outline.hidden || file?.uri!==cursor?.uri) return;
    for (const row of outline.querySelectorAll('button')) row.setAttribute('aria-current',Number(row.dataset.line)===cursor.line?'location':'false');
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
    file=next;
    if (typeof message.trusted==='boolean') debug.trust(message.trusted);
    open_file.disabled=!file;back.hidden=!message.canReturn;
    file_title.textContent=file?.displayPath || file?.name || '';
    file_title.title=file_title.textContent;file_status.textContent=file_message(file);
    show_outline(file);relations.update(file || {current:0});
    if (cursor && file) relations.follow_line(cursor.line,cursor.uri,file.uri);
  }
  function show_definitions(message) {
    const list=new ZephyrResultList(t,t('筛选定义','Filter definitions'),entry=>{
      definitions.replaceChildren();source('chooseDefinition',{id:message.id,index:entry.uri});
    });
    list.set(message.files);
    definitions.replaceChildren(el('strong','',message.name),message.files.length?list.root:
      el('small','',t('语言服务尚未返回定义，请核对索引和编译配置。','No definition returned. Check the index and build configuration.')),
      button(t('关闭','Close'),()=>definitions.replaceChildren()));
    select('file');
  }
  function receive({data:message}) {
    switch(message?.type) {
    case 'openProjectStudio':
      title.textContent=message.application || t('工程执行流','Project flow');title.title=title.textContent;
      debug.trust(Boolean(message.trusted));
      if (!started) {started=true;source('enter');overview.refresh();}
      break;
    case 'debugState': debug.update(message);break;
    case 'projectFlow': overview.update(message);break;
    case 'projectChoices': picker.page(message);break;
    case 'projectPathResult': picker.result(message);break;
    case 'projectSource': set_file(message);break;
    case 'projectHierarchy': relations.receive_hierarchy(message);break;
    case 'projectDefinitions': show_definitions(message);break;
    case 'projectLocation':
      cursor=message;overview.focus_file(message.uri,message.line);follow_outline();
      if (file && scope==='file') relations.follow_line(message.line,message.uri,file.uri);
      break;
    default: if (message?.notice) notice.textContent=message.notice;
    }
  }
  window.addEventListener('message',receive);
  host.postMessage({action:'ready'});
})();
