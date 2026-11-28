'use strict';

globalThis.ZephyrProgramDesk = (() => {
  const {el,button,select} = ThreadStudioUI;
  const mainFile = 'src/main.c';

  /** Keep both panes useful when a floating window is resized or its divider is dragged. */
  function divider(body,t) {
    const grip = el('div','vp-divider');
    grip.tabIndex = 0;
    grip.setAttribute('role','separator');
    grip.setAttribute('aria-orientation','vertical');
    grip.setAttribute('aria-label',t('调整源码栏宽度','Resize source panel'));
    grip.setAttribute('aria-valuemin','25'); grip.setAttribute('aria-valuemax','54');
    let width = 35;
    function resize(value) {
      width = Math.min(54,Math.max(25,value));
      body.style.setProperty('--source-width',width+'%');
      grip.setAttribute('aria-valuenow',String(Math.round(width)));
      grip.setAttribute('aria-valuetext',Math.round(width)+'%');
    }
    resize(width);
    grip.addEventListener('pointerdown',event=>{
      if (event.button!==0) return;
      event.preventDefault();grip.focus();grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove',event=>{
      if (!grip.hasPointerCapture(event.pointerId)) return;
      const box=body.getBoundingClientRect();
      if (box.width) resize((box.right-event.clientX)*100/box.width);
    });
    grip.addEventListener('dblclick',()=>resize(35));
    grip.addEventListener('keydown',event=>{
      const widths={ArrowLeft:width+2,ArrowRight:width-2,Home:25,End:54,Enter:35};
      if (!Object.hasOwn(widths,event.key)) return;
      event.preventDefault();resize(widths[event.key]);
    });
    return grip;
  }

  /** Line nodes stay in place when themed spans and trace markers change. */
  function renderLine(number,text) {
    const row=el('span','vp-source-line');
    row.dataset.line=number;
    row.textContent=text+'\n';
    return row;
  }

  function linkSourceRows(pre,source,editor) {
    const rows=[];
    for (const [id,line] of Object.entries(source.index)) {
      const row=pre.children[line-1];
      if (!row) continue;
      row.dataset.sourceNode=id;
      row.setAttribute('role','link');
      row.title=editor.t('在图中定位','Show in diagram');
      row.tabIndex=-1;
      rows.push(row);
    }
    if (!rows.length) return;
    rows.sort((left,right)=>Number(left.dataset.line)-Number(right.dataset.line));
    pre.onclick=event=>{
      const id=event.target.closest('[data-source-node]')?.dataset.sourceNode;
      if (id && event.detail<2 && window.getSelection()?.isCollapsed) editor.revealNode(id,source.protocol);
    };
    pre.onkeydown=event=>{
      const current=event.target.closest('[data-source-node]');
      if (current && event.key==='Enter') {
        event.preventDefault();editor.revealNode(current.dataset.sourceNode,source.protocol);
      } else if (event.key==='ArrowDown' || event.key==='ArrowUp') {
        event.preventDefault();
        const index=rows.indexOf(current);
        const next=index<0?(event.key==='ArrowDown'?0:rows.length-1):index+(event.key==='ArrowDown'?1:-1);
        rows[Math.max(0,Math.min(rows.length-1,next))].focus();
      }
    };
  }

  class SourcePane {
    constructor(context) {
      this.context=context;
      this.file=mainFile;
      this.body=el('div','vp-code-body');
      this.location=el('output','vp-line-location');
      this.heading=el('h2','',context.t('生成源码','Generated source'));
      this.root=el('section','vp-code',el('header','vp-source-heading',this.heading,this.location),this.body);
      if (context.options.designerSource) {
        this.editor=new ZephyrDesignerSource(this,context.options.designerSource,context.options.attached);
      }
      if (context.options.programSymbols) {
        this.symbols=ZephyrProjectSymbols.mount({mount:this.root,T:context.t,onAction:context.options.programSymbols,
          onVisibility:visible=>{
            if (visible) this.editor?.remember_position();
            this.update_title(visible);
          }});
        this.editor?.tools.append(this.project_file_button(),this.symbols_button());
      }
    }
    reset(message) {
      this.preview=undefined;
      this.location.textContent='';
      this.body.replaceChildren(...(message?[el('p','vp-muted',message)]:[]));
    }
    show(source,id) {
      const {t,options}=this.context;
      if (!source) return this.reset(t('修正设计中的参数以生成源码。','Correct the design parameters to generate source.'));
      const line=this.file===mainFile ? source.index[id] : undefined;
      if (this.preview?.source!==source || this.preview.file!==this.file) {
        const picker=select(t('预览文件','Preview file'),Object.keys(source.files).map(k=>[k,k]),this.file,v=>{
          this.file=v;this.context.showCode();
        });
        const locate=this.context.command('',()=>{
          this.context.sourceFollowsTrace=false;this.file=mainFile;this.context.showCode();
          const row=this.preview.current;
          if (row) this.preview.pre.scrollTop=Math.max(0,row.offsetTop-this.preview.pre.clientHeight/2);
        },'locate',t('定位所选节点的 C 代码','Locate selected C code'),'go-to-file');
        const fileTools=el('div','vp-code-tools vp-file-picker',picker);
        if (this.symbols) fileTools.append(this.project_file_button());
        const tools=el('div','vp-code-tools',locate);
        if (this.editor) tools.append(this.context.command(t('编辑源码','Edit source'),()=>this.edit_line(),
          'editProjectSource',t('在此栏编辑当前文件','Edit the current file in this pane')));
        if (this.symbols) tools.append(this.symbols_button());
        if (options.openSource) tools.append(this.context.command(t('打开源码','Open source'),()=>{
          options.openSource(this.file,this.currentId,this.preview.source.protocol);
        },'openSource',t('在源码编辑器中定位','Reveal in source editor')));
        if (options.breakpoint) {
          this.breakpoint=this.context.command(t('切换断点','Toggle breakpoint'),()=>{
            if (this.preview.current) options.breakpoint(this.file,this.currentId,this.preview.source.protocol);
          },'breakpoint',t('在对应工程源码行切换断点','Toggle a breakpoint on the corresponding project line'));
          tools.append(this.breakpoint);
        }
        const pre=el('pre','');pre.tabIndex=0;
        pre.setAttribute('aria-label',this.file);
        if (this.editor) pre.ondblclick=event=>this.edit_line(Number(event.target.closest('[data-line]')?.dataset.line));
        const body=source.files[this.file];
        const lines=this.file===mainFile?source.cLines:body.split('\n');
        const fragment=document.createDocumentFragment();
        lines.forEach((value,index)=>fragment.append(renderLine(index+1,value)));
        pre.append(fragment);
        if (this.file===mainFile) linkSourceRows(pre,source,this.context);
        globalThis.ZephyrStudioSyntax?.listing('preview',this.file,body,pre);
        this.body.replaceChildren(fileTools,tools,pre);
        this.preview={source,file:this.file,pre};
      }
      const {pre,current}=this.preview;
      const next=line?pre.children[line-1]:undefined;
      this.currentId=id;
      if (this.breakpoint) this.breakpoint.disabled=!next;
      this.location.textContent=next ? t('第 '+line+' 行','Line '+line) : '';
      if (next===current) return;
      current?.classList.remove('current');
      this.preview.current=next;
      if (!next) return;
      next.classList.add('current');
      const top=next.offsetTop,bottom=top+next.offsetHeight;
      if (top<pre.scrollTop || bottom>pre.scrollTop+pre.clientHeight) pre.scrollTop=Math.max(0,top-pre.clientHeight/2);
    }

    edit_line(line) {
      const source=this.preview.source;
      const selected=this.file===mainFile?source.index[this.currentId]:undefined;
      this.editor.edit(this.file,this.currentId,source,line,selected||1);
    }

    project_file_button() {
      const {t}=this.context;
      return this.context.command(t('打开工程文件…','Open project file…'),()=>this.symbols.open_files(),
        'openProjectFile',t('查找并编辑工程中的源码或配置文件','Find and edit a project source or configuration file'));
    }

    symbols_button() {
      const {t}=this.context;
      return this.context.command(t('工程符号','Project symbols'),()=>this.symbols.open(),
        'projectSymbols',t('按文件查看符号或创建类型','List symbols by file or create a type'));
    }

    update_title(symbols=this.symbols && !this.symbols.root.hidden) {
      const {t}=this.context,editing=this.editor && !this.editor.root.hidden;
      this.location.hidden=!!(symbols || editing);
      this.heading.textContent=symbols?(this.symbols?.file_only?t('打开工程文件','Open project file'):t('工程符号','Project symbols')):!editing?t('生成源码','Generated source'):
        this.editor.draft.hidden?t('工程源码','Project source'):t('源码草稿','Source draft');
    }
  }

  function inspectorDock(editor,panels) {
    const {t}=editor;
    const choices=[['properties',t('属性','Properties')],['checks',t('检查','Checks')],['playback',t('回放','Playback')]];
    const toolbar=el('div','vp-dock-tools');
    toolbar.setAttribute('role','group');toolbar.setAttribute('aria-label',t('检查器视图','Inspector views'));
    const pages=Object.entries(panels).map(([key,pane])=>[key,el('div','vp-dock-page',pane)]);
    const content=el('div','vp-dock-content',...pages.map(([,page])=>page));
    function activate(id) {
      for (const [key,page] of pages) page.hidden=id!==key;
      for (const item of toolbar.children) item.setAttribute('aria-pressed',String(item.dataset.dock===id));
    }
    for (const [key,label] of choices) {
      const item=button(label,()=>activate(key));item.dataset.dock=key;
      toolbar.append(item);
    }
    activate('properties');
    return {root:el('section','vp-dock',toolbar,content),activate};
  }
  return {divider,renderLine,SourcePane,inspectorDock};
})();
