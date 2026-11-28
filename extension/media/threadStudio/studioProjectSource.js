'use strict';

globalThis.ZephyrStudioProjectSource = (() => {
  const {el,button} = ThreadStudioUI;
  const page_size = 80;

  class source_reader {
    constructor(t,send) {
      this.t=t; this.send=send; this.selected=1; this.points=new Set();
      this.reading_positions=new Map();
      this.heading=el('h2','',t('工程源码','Project source'));
      this.back=button(t('← 返回来源','← Back to source'),()=>this.onBack?.());
      this.back.hidden=true;
      this.position=el('output','ps-location');
      this.code=el('pre','ps-listing');
      this.code.tabIndex=0;
      this.code.setAttribute('aria-label',t('工程源码','Project source'));
      this.code.addEventListener('click',event=>{
        const row=event.target.closest('[data-line]');
        if (row) this.user_line(Number(row.dataset.line));
      });
      this.code.addEventListener('keydown',event=>{
        if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
        event.preventDefault();this.user_line(this.selected+(event.key==='ArrowDown'?1:-1));
      });
      this.previous=button(ThreadStudioUI.toolIcon('chevron-left'),()=>this.user_line(this.selected-page_size));
      this.next=button(ThreadStudioUI.toolIcon('chevron-right'),()=>this.user_line(this.selected+page_size));
      for (const [control,label] of [[this.previous,t('上一段源码','Previous lines')],[this.next,t('下一段源码','Next lines')]]) {
        control.title=label;control.setAttribute('aria-label',label);
      }
      this.edit=button(t('编辑源码','Edit source'),()=>this.buffer.toggle(this.source,this.context,this.selected,this.column));
      this.buffer=new ZephyrSourceBuffer(t,send,(line,count,user)=>{
        this.selected=line;this.position.textContent='L'+line+' / '+count;
        if (user) this.track_cursor(line);
      },()=>this.edit_state());
      const open_label=t('在 VS Code 中打开原文件','Open original file in VS Code');
      this.open=button(ThreadStudioUI.toolIcon('link-external'),()=>this.act('edit'),'ps-open-file');
      this.open.title=open_label;this.open.setAttribute('aria-label',open_label);
      this.breakpoint=button(t('切换断点','Toggle breakpoint'),()=>this.act('breakpoint'));
      this.root=el('section','ps-reader',
        el('header','ps-heading',this.heading,this.position,this.back,this.edit,this.open,this.breakpoint),
        this.code,this.buffer.element,this.buffer.footer,el('footer','ps-pager',this.previous,this.next));
    }

    edit_state(refresh_listing=true) {
      const editing=this.buffer.visible;
      this.code.hidden=this.previous.parentElement.hidden=editing;
      this.edit.setAttribute('aria-pressed',String(editing));
      this.edit.textContent=editing ? this.t('阅读','Read') : this.t('编辑源码','Edit source');
      if (editing) this.buffer.report_line();
      else if (refresh_listing) this.locate(this.selected,false);
    }

    user_line(line) {
      this.column=undefined;
      this.locate(line);
      if (this.source && this.selected) this.track_cursor(this.selected);
    }

    track_cursor(line) {
      this.column=undefined;
      this.cursor={line,uri:this.source.uri};
      this.follow_cursor(this.graph);
    }

    follow_cursor(graph) {
      this.graph=graph;
      const cursor=this.cursor,file=this.buffer.file;
      if (!graph || !cursor || cursor.uri!==this.source?.uri) return;
      if (this.buffer.visible && (file.value!==file.base || file.issue)) return;
      const version=cursor.uri===graph.uri ? graph.current : graph.headerVersions?.[cursor.uri];
      if (version!==undefined && version!==(file?.version ?? this.source.current)) return;
      this.onLine?.(cursor.line,cursor.uri);
    }

    receive_buffer(message) {
      this.buffer.receive(message);
      const file=this.buffer.file;
      if (!file || file.uri!==message.uri || !this.source || this.source.current>file.version) return;
      const text=file.base;
      if (text!==this.source.text) {
        this.lines=text.split('\n');
        this.start=undefined;
      }
      this.source={...this.source,current:file.version,text,dirty:file.dirty};
      if (!this.buffer.visible) this.locate(this.selected,false);
    }

    act(op) {
      if (!this.source) return;
      const version=this.buffer.visible?this.buffer.file.version:this.source.current;
      const selection=op==='edit' && this.buffer.visible ? this.buffer.document_selection() : undefined;
      this.send(op,{...this.context,uri:this.source.uri,version,line:this.selected,column:this.column,liveBuffer:this.buffer.visible,selection});
    }

    remember_listing() {
      if (!this.source || this.buffer.visible || !this.lines?.length) return;
      const prior=this.reading_positions.get(this.source.uri);
      const visible=this.code.clientWidth>0;
      this.reading_positions.set(this.source.uri,{line:this.selected,column:this.column,start:this.start,
        top:visible?this.code.scrollTop:prior?.top,left:visible?this.code.scrollLeft:prior?.left});
    }

    restore_listing_scroll() {
      if (!this.pending_scroll || !this.code.clientWidth) return;
      this.code.scrollTop=this.pending_scroll.top ?? 0;
      this.code.scrollLeft=this.pending_scroll.left ?? 0;
      this.pending_scroll=undefined;
    }

    update(source,points,trusted,context) {
      const changed = source?.uri!==this.source?.uri;
      if (changed) this.remember_listing();
      const position=changed ? this.reading_positions.get(source?.uri) : undefined;
      if (changed) {this.cursor=undefined;this.column=position?.column;}
      const buffer=this.buffer.files.get(source?.uri);
      if (buffer && buffer.issue!=='unavailable' && buffer.version>source.current) {
        source={...source,current:buffer.version,text:buffer.base,dirty:buffer.dirty};
      }
      const changed_text=changed || source?.text!==this.source?.text || source?.issue!==this.source?.issue || !this.lines;
      this.source=source;
      this.context=context;
      this.heading.textContent=source?.name || this.t('工程源码','Project source');
      this.heading.title=source?.displayPath || '';
      this.back.hidden=!context;
      if (changed_text) {
        this.lines=source && source.issue!=='size' ? source.text.split(/\r\n|\r|\n/) : [];
        this.start=undefined;
      }
      this.points=new Set(points);
      this.trusted=trusted;
      this.buffer.show(source,trusted,context);
      this.locate(changed ? position?.line ?? 1 : this.selected,false,undefined,position?.start);
      for (const row of this.code.children) row.classList.toggle('ps-break',this.points.has(Number(row.dataset.line)));
      this.edit_state(false);
      if (changed && !this.buffer.visible) {
        this.pending_scroll=position ?? {};
        this.restore_listing_scroll();
      }
    }

    locate(line,scroll=true,column,page_start) {
      if (scroll) this.cursor=this.pending_scroll=undefined;
      const count=this.lines?.length || 0;
      if (scroll) this.column=column;
      this.selected=Math.min(count || this.source?.lineCount || 0,Math.max(1,line));
      const margin=4;
      const near_edge=this.selected-1-margin<this.start || this.selected+margin>this.start+page_size;
      const start=this.start===undefined || near_edge ?
        Math.max(0,Math.min(count-page_size,page_start ?? this.selected-1-Math.floor(page_size/2))) : this.start;
      if (start!==this.start) {
        this.start=start;
        this.code.replaceChildren(...(this.lines || []).slice(start,start+page_size).map((text,index)=>{
          const number=start+index+1, row=ZephyrProgramDesk.renderLine(number,text);
          row.classList.toggle('ps-break',this.points.has(number));
          return row;
        }));
        if (this.source && count) globalThis.ZephyrStudioSyntax?.listing('project',this.source.name,this.source.text.replace(/\r\n?/g,'\n'),this.code);
      }
      this.code.querySelector('.current')?.classList.remove('current');
      const row=this.code.querySelector('[data-line="'+this.selected+'"]');
      row?.classList.add('current');
      if (scroll && this.buffer.visible) this.buffer.locate(this.selected,column);
      else if (scroll && row) {
        const offset=row.getBoundingClientRect().top-this.code.getBoundingClientRect().top;
        if (offset<0 || offset+row.offsetHeight>this.code.clientHeight) this.code.scrollTop+=offset-this.code.clientHeight/2;
      }
      this.position.textContent=count?'L'+this.selected+' / '+count:
        this.source?.issue==='size'?this.t('超过 256 KiB，请打开原文件','Over 256 KiB · Open original file'):'';
      this.previous.disabled=start===0;
      this.next.disabled=start+page_size>=count;
      this.open.disabled=!this.selected;
      this.edit.disabled=!count || !this.trusted || !/^(file|vscode-remote):/.test(this.source?.uri || '');
      this.breakpoint.disabled=!count || !this.trusted || !/^(file|vscode-remote):/.test(this.source?.uri || '');
      this.breakpoint.setAttribute('aria-pressed',String(this.points.has(this.selected)));
    }
  }

  // The diagram keeps its root while the reader follows a header or a project call.
  class source_navigation {
    constructor(reader,send) {
      this.reader=reader;
      this.send=send;
      this.serial=0;
      reader.onBack=()=>this.show_root(this.returnLine);
    }
    reset() {
      this.request=undefined;
      this.root=undefined;
      this.returnLine=1;
    }
    update(message) {
      const file=message.source, last=this.root?.source;
      const sameFile=file && last?.uri===file.uri;
      const sameRevision=sameFile && last.graphRevision===file.graphRevision && last.current===file.current && !file.issue;
      const restore=this.request && sameFile ? this.returnLine : undefined;
      this.root=message;
      if (sameFile && this.request?.kind==='hierarchy') return;
      if (!sameRevision && sameFile && this.request?.shown && this.reader.buffer.visible &&
          this.reader.source?.uri===this.request.file) return;
      if (!sameRevision) this.request=undefined;
      if (!this.request || this.reader.source?.uri===file?.uri) {
        this.reader.update(file,message.breakpoints,message.trusted);
        if (!sameRevision && restore) this.reader.locate(restore,false);
      }
    }
    root_fields() {
      const file=this.root?.source;
      return file && {uri:file.uri,version:file.current,graphRevision:file.graphRevision};
    }
    show_root(line) {
      if (!this.root) return;
      if (this.request) {
        this.send('leaveHeader',this.root_fields());
        this.request=undefined;
        this.reader.update(this.root.source,this.root.breakpoints,this.root.trusted);
      }
      this.reader.locate(line);
      return Boolean(this.reader.lines.length);
    }
    select(line,file) {
      const root=this.root_fields();
      if (!root || !file || file===root.uri) return this.show_root(line);
      if (!this.request) this.returnLine=this.reader.selected;
      const request={...root,file,line,navigationId:++this.serial};
      this.request=request;
      this.send('revealHeader',request);
    }
    hierarchy(op,fields) {
      const root=this.root_fields();
      if (!root) return;
      if (op!=='hierarchyReveal') return this.send(op,{...root,...fields});
      if (!this.request) this.returnLine=this.reader.selected;
      const navigationId=++this.serial;
      this.request={...root,kind:'hierarchy',navigationId,previous:this.request?.shown?this.request:this.request?.previous};
      this.send(op,{...root,...fields,navigationId});
    }
    show_hierarchy(message) {
      const request=this.request;
      if (request?.kind!=='hierarchy' || request.uri!==message.rootUri || request.navigationId!==message.navigationId) return;
      if (message.closed) return this.show_root(this.returnLine);
      const first=!request.shown;
      request.shown=true;
      request.previous=undefined;
      this.reader.update(message.source,message.breakpoints,message.trusted,{rootUri:request.uri,hierarchyNavigation:request.navigationId});
      if (first) this.reader.locate(message.line,true,message.column);
      return first;
    }
    show_header(message,follow_anchor=true) {
      const request=this.request, file=message.source;
      if (!request || message.rootUri!==request.uri || request.graphRevision!==message.graphRevision ||
          request.navigationId!==message.navigationId || file?.uri!==request.file || message.line!==request.line) return;
      const refresh=request.shown;
      request.shown=true;
      this.reader.update(file,message.breakpoints,message.trusted,{rootUri:request.uri,graphRevision:request.graphRevision});
      if (!refresh && follow_anchor) this.reader.locate(message.line);
      return !refresh;
    }

    header_position() {
      const target=this.request;
      if (!target?.shown || target.file!==this.reader.source?.uri || !target.file) return;
      return {root:target.uri,file:target.file,anchor:target.line};
    }
    export() {
      const fields=this.root_fields();
      if (fields) this.send('exportClassDiagram',fields);
    }
  }

  function source_status(file,t) {
    if (!file) return '';
    if (file.issue==='size') return t('超过 256 KiB','Exceeds 256 KiB');
    if (file.issue) return t('输入未完成','Incomplete input')+' · L'+file.line;
    return file.dirty ? t('未保存','Unsaved') : '';
  }

  function bind(host,design,toolbar,t) {
    const send=(op,fields={})=>host.postMessage({action:'projectSource',op,...fields});
    const nav=el('nav',''), data=el('div','ps-relations'), label=el('strong',''), status=el('span','ps-status');
    const chooser=new ZephyrSourceWorkspace.source_chooser(t,send);
    const pick=button(t('选择文件…','Choose file…'),()=>chooser.toggle());
    const back=button(t('返回调用点','Back to call site'),()=>send('backDefinition'));back.hidden=true;
    const reader=new source_reader(t,send);
    const navigation=new source_navigation(reader,send);
    const side=el('section','ps-graph',el('header','ps-heading',label,status,back,pick),chooser.root,nav,data);
    const relations=ZephyrSourceRelations.mount({nav,container:data,t,onLine:(line,file)=>{
      if (navigation.select(line,file)) layout.show('source',true,true);
    },
      onHierarchy:(op,fields)=>navigation.hierarchy(op,fields),
      onDefinition:(line,name,column)=>send('definition',{...navigation.root_fields(),line,name,column}),
      onExportClassDiagram:()=>navigation.export()});
    const view=el('div','ps-grid');
    const layout=new ZephyrSourceWorkspace.source_layout(view,side,reader,relations,t);
    reader.onBack=()=>{navigation.show_root(navigation.returnLine);layout.show('graph',true);};
    reader.onLine=(line,uri)=>relations.follow_line(line,uri,navigation.root?.source?.uri);
    view.append(layout.controls,side,ZephyrProgramDesk.divider(view,t),reader.root);
    view.id='project-source';view.hidden=true;
    design.after(view);
    let open=false,session,restore,last_snapshot;
    function remember() {
      const root=navigation.root?.source?.uri, file=reader.source?.uri;
      if (!open || !session || restore || !root || !file) return;
      const snapshot={key:session.key,root,file,line:reader.selected,editing:reader.buffer.visible,
        pane:view.dataset.sourcePane,tab:nav.querySelector('[aria-pressed="true"]')?.dataset.mode};
      const key=JSON.stringify(snapshot);
      if (last_snapshot===key) return;
      last_snapshot=key;
      host.setState?.({...host.getState?.(),sourceView:snapshot});
      send('remember',{...snapshot,token:session.token});
    }
    for (const event of ['click','input','keyup','pointerup']) view.addEventListener(event,remember);
    function restore_reader() {
      const state=restore;
      if (!state || state.file!==reader.source?.uri) return;
      if (!state.in_place) {
        layout.show(state.pane==='source'?'source':'graph');
        reader.locate(state.line);
        if (state.editing && !reader.buffer.visible && !reader.edit.disabled) reader.edit.click();
      }
      restore=undefined;
      remember();
    }
    function restore_root(file) {
      if (!restore) return;
      if (restore.root!==file?.uri) {restore=undefined;return;}
      const tab=[...nav.querySelectorAll('[data-mode]')].find(item=>item.dataset.mode===restore.tab);
      if (tab?.getAttribute('aria-pressed')==='false') tab.click();
      if (restore.file===file.uri) return restore_reader();
      const header=file.graph?.class_diagram?.nodes.find(node=>node.file===restore.file &&
        (node.line===restore.anchor || node.members?.some(member=>member.line===restore.anchor)));
      if (header && !file.issue && file.version===file.current) {
        if (!navigation.request) navigation.select(restore.anchor,header.file);
      } else restore=undefined;
    }
    const modes=el('div','ps-modes');
    modes.setAttribute('role','group');modes.setAttribute('aria-label',t('工作模式','Studio mode'));
    const graph=button(t('设计图','Design'),()=>switch_view(false)),source=button(t('工程源码','Project source'),()=>switch_view(true));
    graph.dataset.studioMode='design';source.dataset.studioMode='source';
    modes.append(graph,source);toolbar.prepend(modes);
    function switch_view(visible,notify=true) {
      if (visible===open) return;
      open=visible;
      if (!open) {
        const header=navigation.header_position();
        restore=header && {...header,in_place:true};
        last_snapshot=undefined;
        host.setState?.({...host.getState?.(),sourceView:undefined});
        chooser.root.hidden=true;
        navigation.reset();
        reader.update(undefined,[],false);
        relations.update({current:0});
        label.textContent='';label.title='';status.textContent='';
      }
      design.hidden=open;view.hidden=!open;
      reflect();if (notify) send(open?'enter':'leave');
    }
    function reflect() {
      graph.setAttribute('aria-pressed',String(!open));source.setAttribute('aria-pressed',String(open));
      const file_menu=toolbar.querySelector('[data-command="new"]')?.closest('details');
      if (file_menu) file_menu.hidden=open;
    }
    function receive({data:message}) {
      if (message?.type==='projectViewSession') {session=message;return;}
      if (message?.type==='openProjectSource') {restore=message.view;switch_view(true,false);}
      if (message?.type==='projectBuffer') return reader.receive_buffer(message);
      if (!open) return;
      if (message?.type==='projectHierarchy') {
        if (message.navigationId!==undefined && message.navigationId!==navigation.request?.navigationId) return;
        if (message.kind==='reveal' && message.status!=='ok' && message.navigationId!==undefined) navigation.request=navigation.request?.previous;
        relations.receive_hierarchy(message);
        return;
      }
      if (message?.type==='projectHierarchySource') {
        if (navigation.show_hierarchy(message)) layout.show('source',true,true);
        return;
      }
      if (message?.type==='projectChoices') return chooser.show_files(message);
      if (message?.type==='projectDefinitions') {layout.show('graph');chooser.show_definitions(message);return;}
      if (message?.type==='projectLocation' && message.uri===navigation.root?.source?.uri) {
        navigation.select(message.line,message.uri);layout.show('source',true,true);
        if (message.edit && !reader.buffer.visible && !reader.edit.disabled) reader.edit.click();
        remember();
        return;
      }
      if (message?.type==='projectHeader') {
        const resume=restore?.in_place && restore.file===message.source?.uri;
        if (navigation.show_header(message,!resume) && !resume) layout.show('source',true,true);
        restore_reader();remember();
        return;
      }
      if (message?.type!=='projectSource') return;
      const file=message.source;
      back.hidden=!message.canReturn;
      label.textContent=file?.name || t('选择 C 源文件或头文件','Choose a C source or header file');
      label.title=file?.displayPath || '';
      status.textContent=source_status(file,t);
      navigation.update(message);
      relations.update(file || {current:0});
      reader.follow_cursor(file);
      restore_root(file);remember();
    }
    reflect();
    window.addEventListener('message',receive);
  }

  return {bind};
})();
