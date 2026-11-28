'use strict';

globalThis.ZephyrSourceWorkspace=(()=>{
  const {el,button}=ThreadStudioUI;

  class source_layout {
    constructor(view,graph,reader,relations,t) {
      this.view=view;this.reader=reader;this.relations=relations;
      this.compact=matchMedia('(max-width:700px)');
      graph.id='ps-graph';reader.root.id='ps-source';
      this.controls=el('div','ps-pane-switch');
      this.controls.setAttribute('role','group');
      this.controls.setAttribute('aria-label',t('当前面板','Visible pane'));
      for (const [id,label] of [['graph',t('关系图','Diagram')],['source',t('源码','Source')]]) {
        const tab=button(label,()=>this.show(id,true));
        tab.dataset.sourcePane=id;tab.setAttribute('aria-controls','ps-'+id);
        this.controls.append(tab);
      }
      this.show('graph');
    }
    show(id,focus=false,locate=false) {
      const hidden_source=this.compact.matches && this.view.dataset.sourcePane==='graph';
      if (id==='graph' && this.compact.matches) {
        this.reader.remember_listing();
        this.reader.buffer.remember_position();
      }
      this.view.dataset.sourcePane=id;
      if (id==='source') {
        this.reader.restore_listing_scroll();
        if (hidden_source && !locate && this.reader.buffer.visible) this.reader.buffer.restore(this.reader.buffer.file.selection);
      }
      for (const tab of this.controls.children) tab.setAttribute('aria-pressed',String(tab.dataset.sourcePane===id));
      if (!focus || !this.compact.matches) return;
      if (id==='graph') return this.relations.focus_selection();
      const {reader}=this;
      if (locate) reader.locate(reader.selected,true,reader.column);
      (reader.buffer.visible ? reader.buffer.input : reader.code).focus({preventScroll:true});
    }
  }

  class source_chooser {
    constructor(t,send) {
      this.send=send;this.t=t;this.request=0;
      this.results=new ZephyrResultList(t,t('搜索工程源码','Search project files'),file=>this.pick(file));
      this.browse=button(t('浏览…','Browse…'),()=>send('browse'));
      this.results.items.classList.add('ps-file-list');
      this.root=el('section','ps-chooser',el('div','ps-heading',this.results.search,this.browse),this.results.items,this.results.footer);
      this.root.hidden=true;
    }
    toggle() {
      const session=++this.request;
      this.definitions=undefined;this.browse.hidden=false;
      this.root.hidden=!this.root.hidden;
      if (this.root.hidden) return;
      this.results.search.value='';
      this.results.remote(offset=>this.send('list',{session,request:++this.request,offset,query:this.results.search.value}));
      this.results.search.focus();
    }
    show_definitions(message) {
      ++this.request;
      this.definitions=message;this.root.hidden=false;this.browse.hidden=true;
      this.results.search.value='';this.results.set(message.files);
      if (!message.files.length) this.results.count.textContent=this.t('语言服务尚未定位到定义。请检查 C/C++ 索引及工程的编译配置。',
        'No definition returned. Check the C/C++ index and project build configuration.');
    }
    show_files(message) {
      if (this.request!==message.request || this.definitions || this.root.hidden) return;
      if (message.error) {
        this.results.more.disabled=false;
        this.results.count.textContent=this.t('文件列表读取失败。请重新打开列表或浏览文件。','Could not read the file list. Reopen the list or browse for a file.');
        return;
      }
      this.results.page(message.files,message.offset,message.total);
    }
    pick(file) {
      this.root.hidden=true;
      if (this.definitions) this.send('chooseDefinition',{id:this.definitions.id,index:file.uri});
      else this.send('pick',{uri:file.uri});
    }
  }
  return {source_layout,source_chooser};
})();
