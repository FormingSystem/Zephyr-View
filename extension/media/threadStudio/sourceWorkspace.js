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
      this.view.dataset.sourcePane=id;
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
      this.send=send;this.t=t;this.files=[];this.request=0;
      this.search=el('input','');this.search.type='search';
      this.search.placeholder=t('搜索工程源码','Search project files');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.list=el('div','ps-file-list');this.list.setAttribute('aria-live','polite');
      this.search.addEventListener('input',()=>this.update(this.files));
      this.browse=button(t('浏览…','Browse…'),()=>send('browse'));
      this.root=el('section','ps-chooser',el('div','ps-heading',this.search,this.browse),this.list);
      this.root.hidden=true;
    }
    toggle() {
      ++this.request;
      this.definitions=undefined;this.browse.hidden=false;
      this.root.hidden=!this.root.hidden;
      if (this.root.hidden) return;
      this.search.value='';this.list.replaceChildren();this.send('list',{request:this.request});this.search.focus();
    }
    show_definitions(message) {
      ++this.request;
      this.definitions=message;this.root.hidden=false;this.browse.hidden=true;
      this.search.value='';
      this.update(message.files);
    }
    show_files(message) {
      if (this.request===message.request && !this.definitions && !this.root.hidden) this.update(message.files);
    }
    update(files) {
      this.files=files;
      const query=this.search.value.trim().toLowerCase();
      const matches=files.filter(file=>file.label.toLowerCase().includes(query));
      const page=matches.slice(0,80);
      this.list.replaceChildren(...page.map(({label,uri})=>button(label,()=>{
        this.root.hidden=true;
        if (this.definitions) this.send('chooseDefinition',{id:this.definitions.id,index:uri});
        else this.send('pick',{uri});
      })));
      if (matches.length>page.length) this.list.append(ThreadStudioUI.el('small','',
        this.t('显示前 80 项，可继续输入以缩小范围。','Showing the first 80. Type to narrow the list.')));
      if (!matches.length) this.list.textContent=this.definitions && !files.length ?
        this.t('语言服务尚未定位到定义。请检查 C/C++ 索引及工程的编译配置。','No definition returned. Check the C/C++ index and project build configuration.') :
        this.t('未找到匹配文件','No matching files');
    }
  }
  return {source_layout,source_chooser};
})();
