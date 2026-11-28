'use strict';

globalThis.ZephyrProjectSymbols=(()=>{
  const {el,button,select}=ThreadStudioUI;
  const page_size=32;

  function search_box(label,update) {
    const search=el('input');
    search.type='search';search.placeholder=label;search.setAttribute('aria-label',label);
    search.addEventListener('input',update);
    return search;
  }

  function matches(text,words) {
    const value=text.toLowerCase();
    return words.every(word=>{
      let index=-1;
      for (const char of word) {
        index=value.indexOf(char,index+1);
        if (index<0) return false;
      }
      return true;
    });
  }

  /** Bound the DOM while keeping every filtered file or symbol reachable by mouse or keyboard. */
  class result_list {
    constructor(t,label,choose) {
      this.t=t;this.choose=choose;
      this.search=search_box(label,()=>this.filter());
      this.items=el('ul','zv-symbol-results');
      this.count=el('small');
      this.more=button(t('显示更多','Show more'),()=>{
        const first=this.shown;
        this.append_page();
        this.items.children[first]?.querySelector('button')?.focus();
      });
      this.root=el('div','zv-symbol-list',this.search,this.items,el('div','zv-symbol-footer',this.count,this.more));
      this.set([]);
    }

    set(entries) {this.entries=entries;this.filter();}
    filter() {
      const query=this.search.value.trim().toLowerCase();
      const words=query.split(/\s+/);
      this.filtered=query?this.entries.filter(entry=>matches(entry.label+' '+(entry.detail || ''),words)):this.entries;
      this.shown=0;this.items.replaceChildren();this.append_page();
    }
    append_page() {
      const end=Math.min(this.filtered.length,this.shown+page_size);
      while(this.shown<end) {
        const entry=this.filtered[this.shown++];
        const pick=button('',()=>this.choose(entry));
        pick.append(el('span','',entry.label));
        if (entry.detail) pick.append(el('small','',entry.detail));
        this.items.append(el('li','',pick));
      }
      this.count.textContent=this.filtered.length ? this.shown+' / '+this.filtered.length : this.t('没有匹配项','No matches');
      this.more.hidden=this.shown>=this.filtered.length;
    }
  }

  class symbols_panel {
    constructor({mount,T,onAction,onVisibility}) {
      this.onVisibility=onVisibility;
      this.t=T;this.send=onAction;this.serial=0;this.requests=new Map();
      const t=T;
      this.files=new result_list(t,t('搜索源文件或头文件','Find a source or header file'),file=>this.select_file(file));
      this.symbols=new result_list(t,t('搜索文件内符号','Search symbols in file'),symbol=>this.reveal(symbol));
      this.labels={type:t('类型','Types'),function:t('函数','Functions'),
        global:t('全局变量','Global variables'),static:t('文件静态变量','File-static variables')};
      this.kind=select(t('符号种类','Symbol kind'),[['all',t('全部符号','All symbols')],...Object.entries(this.labels)],'all',()=>this.filter_symbols());
      this.choose=button(t('选择文件','Choose file'),()=>this.show_files(!this.picking));
      this.browse=button(t('浏览…','Browse…'),()=>this.pick_source(true));
      this.reload=button(t('刷新','Refresh'),()=>this.picking?this.load_files():this.read_file());
      this.new_type=button(t('新建源码类型','New source type'),()=>this.show_form(true));
      this.back=button(t('返回源码','Back to source'),()=>this.close());
      this.path=el('span','zv-symbol-path');
      this.status=el('output','zv-symbol-feedback');
      this.status.setAttribute('role','status');
      this.results=el('div','zv-symbol-browser',this.kind,this.symbols.root);
      this.root=el('section','zv-project-symbols',el('div','zv-symbol-bar',this.path,this.choose,this.browse,this.reload,this.new_type,this.back),
        this.status,this.files.root,this.results);
      this.root.setAttribute('aria-label',t('工程符号','Project symbols'));
      mount.append(this.root);
      this.reset();
    }

    reset_form() {
      this.form?.root.remove();
      this.form=new ZephyrSourceTypeForm(this.t,draft=>this.create(draft),()=>this.show_form(false));
      this.root.append(this.form.root);
    }

    reset() {
      this.requests.clear();this.file=this.version=undefined;this.entries=[];
      this.files.search.value=this.symbols.search.value='';this.kind.value='all';
      this.files.set([]);this.symbols.set([]);
      this.reset_form();
      this.creating=this.writing=false;
      this.choose.disabled=this.reload.disabled=false;
      this.show_files(true);this.status.textContent='';
      this.close();
    }

    open(create=false) {
      this.file_only=false;this.choose.hidden=false;
      if (this.root.hidden) this.opener=document.activeElement;
      if (create) {this.creating=true;this.update_view();}
      this.root.hidden=false;
      this.onVisibility?.(true);
      if (this.picking) {this.load_files();this.files.search.focus();}
      else if (!this.writing) {
        if (!this.creating) this.read_file();
        (this.creating?this.form.name:this.symbols.search).focus();
      }
    }
    open_files() {
      this.opener=document.activeElement;
      this.file_only=true;this.choose.hidden=true;
      this.root.hidden=false;this.onVisibility?.(true);
      this.picking=true;this.files.root.hidden=this.browse.hidden=false;
      this.update_view();this.load_files();this.files.search.focus();
    }
    close() {
      this.root.hidden=true;
      this.onVisibility?.(false);
      if (this.opener?.isConnected) this.opener.focus({preventScroll:true});
      this.opener=undefined;
    }

    request(kind,op,fields={}) {
      const request=++this.serial;
      this.requests.set(kind,request);
      this.send(op,{...fields,request});
    }

    load_files() {
      this.status.textContent=this.t('正在查找工程文件…','Finding project files…');
      const prompt=this.file_only?this.t('搜索工程文件','Search project files'):this.t('搜索源文件或头文件','Find a source or header file');
      this.files.search.placeholder=prompt;this.files.search.setAttribute('aria-label',prompt);
      this.request('files',this.file_only?'listProjectFiles':'listFiles');
    }

    show_files(picking) {
      this.picking=picking || !this.file;
      this.files.root.hidden=!this.picking;
      this.browse.hidden=!this.picking;
      this.choose.setAttribute('aria-expanded',String(this.picking));
      this.update_view();
      if (this.picking && !this.root.hidden && this.file) this.load_files();
    }

    select_file(file) {
      this.pick_source(false,file);
    }

    pick_source(browse,file) {
      if (this.file_only) {
        this.status.textContent=this.t('正在打开工程文件…','Opening project file…');
        this.request('opened',browse?'browseSource':'openSource',file?{id:file.id}:{});
      } else {
        this.status.textContent=this.t('正在读取符号…','Reading symbols…');
        this.request('index',browse?'browse':'openFile',file?{id:file.id}:{});
      }
    }

    read_file() {
      if (!this.file) return;
      this.status.textContent=this.t('正在读取符号…','Reading symbols…');
      this.version=undefined;this.update_view();
      this.request('index','index',{file:this.file.id});
    }

    show_form(creating) {
      this.creating=creating;this.update_view();
      (creating?this.form.name:this.symbols.search).focus();
    }

    update_view() {
      this.path.textContent=(this.file_only?'':this.file?.path) || this.t('工程文件','Project files');
      this.path.title=this.file?.path || '';
      this.results.hidden=this.picking || this.creating;
      this.form.root.hidden=this.picking || !this.creating;
      this.new_type.hidden=this.picking || this.creating;
      this.new_type.disabled=!Number.isInteger(this.version);
      this.form.set_file(this.file,this.version,this.entries.filter(symbol=>symbol.kind==='type' && symbol.spelling).map(symbol=>symbol.spelling));
    }

    filter_symbols() {
      const entries=this.entries.filter(item=>this.kind.value==='all' || item.kind===this.kind.value);
      this.symbols.set(entries.map(item=>({...item,label:item.name,detail:[item.detail || this.labels[item.kind],'L'+item.line].join(' · ')})));
    }

    reveal(symbol) {
      if (Number.isInteger(this.version))
        this.request('revealed','reveal',{file:this.file.id,version:this.version,id:symbol.id});
    }

    create(draft) {
      if (!this.file || !Number.isInteger(this.version) || this.writing) return;
      this.writing=true;this.form.pending(true);this.choose.disabled=this.reload.disabled=true;
      this.request('created','createType',{file:this.file.id,version:this.version,form:draft});
    }

    receive(message) {
      if (message?.type!=='programSymbols' || !this.requests.has(message.kind) || this.requests.get(message.kind)!==message.request) return;
      const kind=message.kind;
      this.requests.delete(kind);
      if (kind==='created') {
        this.writing=false;this.form.pending(false);this.choose.disabled=this.reload.disabled=false;
      }
      if (message.status==='cancelled') {this.status.textContent='';return;}
      if (message.status!=='ok') return this.report_issue(message);
      this.status.textContent='';
      if (kind==='revealed' || kind==='opened') {this.close();return;}
      if (kind==='files') this.files.set(message.files.map(file=>({...file,label:file.path})));
      if (kind==='index' || kind==='created') {
        const choosing=this.picking,changed=this.file?.id!==message.file.id;
        if (changed) {this.symbols.search.value='';this.kind.value='all';}
        if (kind==='created') {this.reset_form();this.creating=false;}
        this.file=message.file;this.version=message.file.version;this.entries=message.symbols;
        this.form.feedback();
        this.show_files(false);this.filter_symbols();
        if (kind==='created') this.status.textContent=this.t('类型已添加到源码。','Type inserted into source.');
        else if (message.source==='lexical')
          this.status.textContent=this.t('本地源码索引','Local source index');
        if (choosing || kind==='created') (this.creating?this.form.name:this.symbols.search).focus();
      }
    }

    report_issue(message) {
      const t=this.t;
      const feedback=message.error || ({restricted:t('请先信任工作区。','Trust the workspace to continue.'),
        outside:this.file_only?t('请选择当前工程中的文本文件。','Choose a text file in this project.'):
          t('请选择当前工程中的 C/C++ 源文件或头文件。','Choose a C/C++ source or header in this project.'),
        binary:t('无法在源码编辑器中编辑二进制文件。','A binary file cannot be edited in the source editor.'),
        stale:t('文件已修改。刷新后可继续使用当前草稿。','The file changed. Refresh to continue with this draft.'),
        invalid:t('请检查类型和成员名、字段类型及枚举值。','Check the type and member names, field types and enum values.'),
        conflict:t('此文件已有同名声明，请修改名称。','This file contains a declaration with that name. Choose another name.'),
        unavailable:t('无法读取文件。请选择其他工程文件或刷新。','Cannot read this file. Choose another project file or refresh.')
      })[message.status] || t('操作失败，请检查文件并重试。','Operation failed. Check the file and try again.');
      if (message.kind==='created') this.form.feedback(feedback);
      else this.status.textContent=feedback;
      if (message.status==='stale' || (message.kind==='index' && !this.picking)) {this.version=undefined;this.update_view();}
    }
  }
  return {mount:options=>new symbols_panel(options)};
})();
