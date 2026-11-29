'use strict';

globalThis.ZephyrProjectFlow=(()=>{
  const {el,button,toolIcon}=ThreadStudioUI;
  const page_size=24;

  /** 工程范围保持不变；源码光标只选择当前函数。节点导航沿宿主签发的位置句柄执行。 */
  class project_flow_view {
    constructor({t,send}) {
      this.t=t;this.send=send;
      this.root=el('section','project-flow');this.status=el('p','flow-status');
      this.entries=el('div','flow-entries');this.channels=el('div','flow-channels');this.nodes=el('div','flow-nodes');
      this.search=el('input');this.functions=el('select');
      this.back=button(toolIcon('chevron-left'),()=>this.go_back());
      this.back.title=t('返回上个函数','Previous function');this.back.setAttribute('aria-label',this.back.title);
      this.by_id=new Map();this.history=[];this.more=page_size;
      this.search.type='search';this.search.placeholder=t('搜索函数或文件','Find a function or file');
      this.search.setAttribute('aria-label',this.search.placeholder);
      this.functions.setAttribute('aria-label',t('工程函数','Project functions'));
      this.status.setAttribute('role','status');this.status.textContent=t('正在读取工程源码…','Reading project sources…');
      this.root.append(el('div','flow-tools',this.search,this.functions,this.back,button(t('刷新','Refresh'),()=>this.refresh())),
        this.status,this.channels,this.entries,this.nodes);
      this.search.addEventListener('input',()=>{if (this.model) this.draw_picker();});
      this.functions.addEventListener('change',()=>this.choose(Number(this.functions.value),true));
    }

    refresh() {this.send('refresh',{});}
    key(fn) {return JSON.stringify([fn.uri,fn.name,fn.line]);}
    label(fn) {return fn.name+' · '+fn.path+' L'+fn.line;}
    reveal(item) {this.send('reveal',{revision:this.model.revision,id:item.id});}

    choose(id,navigate=false) {
      const fn=this.by_id.get(id);
      if (!fn) return;
      if (navigate && this.selected && id!==this.selected) this.history.push(this.selected);
      this.selected=id;this.more=page_size;
      if (navigate) {this.focus=undefined;this.search.value='';this.reveal(fn);}
      this.draw_picker();this.draw_calls();
    }
    go_back() {
      const previous=this.by_id.get(this.history.pop());
      if (previous) {this.choose(previous.id);this.reveal(previous);}
    }
    draw_picker() {
      const query=this.search.value.trim().toLowerCase(),matches=this.model.functions.filter(fn=>this.label(fn).toLowerCase().includes(query));
      const options=matches.map(fn=>{
        const option=el('option','',this.label(fn));option.value=String(fn.id);return option;
      });
      this.functions.replaceChildren(...options);this.functions.value=String(this.selected);
      this.functions.disabled=!matches.length;this.back.disabled=!this.history.length;
    }
    function_button(id,label) {
      const fn=this.by_id.get(id),node=button(label || fn.name,()=>this.choose(id,true));
      node.dataset.flowTarget=String(id);node.title=this.label(fn);return node;
    }
    entry_buttons(entry) {
      const row=el('div','flow-entry');
      if (entry.api==='main' && entry.targets.length===1) {
        row.append(this.function_button(entry.targets[0],this.label(entry)));return row;
      }
      row.append(button(this.label(entry),()=>this.reveal(entry)),el('span','flow-arrow','→'));
      if (!entry.targets.length) row.append(el('code','',entry.target));
      for (const id of entry.targets) {
        const fn=this.by_id.get(id);row.append(this.function_button(id,entry.targets.length>1?this.label(fn):fn.name));
      }
      return row;
    }
    draw_entries() {
      const title=this.t('应用与线程入口','Application and thread entries');
      this.entries.replaceChildren(el('h3','',title));
      if (!this.model.entries.length) this.entries.append(el('small','',this.t('在已索引文件中未找到入口。','No entry found in the indexed sources.')));
      const list=this.model.entries.slice(0,page_size).map(entry=>this.entry_buttons(entry));
      this.entries.append(...list);
      if (this.model.entries.length>page_size) {
        const all=button(this.t('显示其余入口','Show remaining entries'),()=>{
          all.replaceWith(...this.model.entries.slice(page_size).map(entry=>this.entry_buttons(entry)));
        });this.entries.append(all);
      }
    }
    draw_channels() {
      this.channels.replaceChildren();
      this.channels.hidden=!this.model.queues?.length;
      if (this.channels.hidden) return;
      this.channels.append(el('h3','',this.t('消息队列数据流（源码）','Message queue flow (source)')));
      const endpoints=ids=>ids.map(id=>this.function_button(id));
      for (const queue of this.model.queues) {
        const object=el('code','flow-queue',queue.name);object.title=queue.path+' · L'+queue.line;
        this.channels.append(el('div','flow-channel',el('div','flow-peers',...endpoints(queue.senders)),
          el('span','flow-arrow','→'),object,el('span','flow-arrow','→'),el('div','flow-peers',...endpoints(queue.receivers))));
      }
    }
    call_row(call) {
      const site=button(call.name+'('+call.args+')',()=>this.reveal(call));
      site.className='flow-site';site.title=call.path+' · L'+call.line;
      const row=el('div','flow-edge',el('small','flow-line','L'+call.line),site);
      if (call.conditional) row.append(el('small','',this.t('条件编译','Conditional')));
      if (call.object) row.append(el('small','',({in:this.t('接收自','Receive from'),out:this.t('发送至','Send to'),access:this.t('访问','Access')})[call.direction]+' '+call.object));
      else if (call.targets?.length) {
        row.append(el('span','flow-arrow','→'),el('small','',this.t('源码候选','Source candidate')));
        for (const id of call.targets) {
          const fn=this.by_id.get(id);row.append(button(this.label(fn),()=>this.choose(id,true)));
        }
      } else {
        const detail=call.direction==='indirect'?this.t('间接调用 · 目标待核对','Indirect call · check target'):
          call.direction==='unexpanded'?this.t('未展开 · 目标待核对','Unexpanded · check target'):this.t('目标未解析','Unresolved target');
        row.append(el('small','',detail));
      }
      row.dataset.line=String(call.line);return row;
    }
    draw_calls() {
      const fn=this.by_id.get(this.selected);this.nodes.replaceChildren();
      for (const node of this.root.querySelectorAll('[data-flow-target]')) {
        node.setAttribute('aria-current',Number(node.dataset.flowTarget)===this.selected?'location':'false');
      }
      if (!fn) return;
      const head=button(this.label(fn),()=>this.reveal(fn));head.className='flow-owner';
      this.nodes.append(el('h3','',this.t('函数调用','Function calls')),head);
      if (!fn.calls.length) this.nodes.append(el('p','flow-status',this.t('未识别到调用。','No indexed calls.')));
      this.nodes.append(...fn.calls.slice(0,this.more).map(call=>this.call_row(call)));
      if (fn.calls.length>this.more) this.nodes.append(button(this.t('更多调用点','More call sites'),()=>{this.more+=page_size;this.draw_calls();}));
      for (const node of this.nodes.querySelectorAll('[data-line]')) {
        if (this.focus?.uri===fn.uri && Number(node.dataset.line)===this.focus.line) node.classList.add('flow-current');
      }
    }
    focus_file(uri,line) {
      this.focus={uri,line};
      const matches=this.model?.functions.filter(fn=>fn.uri===uri && fn.line<=line && line<=fn.end) || [];
      if (matches.length===1 && matches[0].id!==this.selected) this.choose(matches[0].id);
      else if (this.model) this.draw_calls();
    }
    update(message) {
      if (message.status!=='ready') {
        const messages={restricted:this.t('请信任工作区后读取工程源码。','Trust the workspace to index project sources.'),
          error:this.t('无法读取工程源码，请刷新。','Could not read the project sources. Refresh to retry.'),
          stale:this.t('源码已变化，此位置需要重新索引。','Source changed. Refresh the index before navigating.')};
        this.status.textContent=messages[message.status] || '';return;
      }
      const old=this.by_id.get(this.selected);
      this.model=message;this.by_id=new Map(this.model.functions.map(fn=>[fn.id,fn]));
      this.history=[];
      const matched=old && this.model.functions.find(fn=>this.key(fn)===this.key(old));
      const focused=this.model.functions.find(fn=>fn.uri===this.focus?.uri && fn.line<=this.focus.line && this.focus.line<=fn.end);
      this.selected=(focused || matched || this.model.functions.find(fn=>fn.name==='main') || this.model.functions[0])?.id;
      const range=this.model.mode==='database'?this.t('编译数据库中的工程源文件','Project sources from the compilation database'):
        this.t('应用目录内的 C/C++ 源文件','C/C++ sources under the application');
      const count=this.model.scanned;
      this.status.title=range+' · '+this.t('最多 ','Limit ')+this.model.file_limit;
      this.status.textContent=this.t('已分析 '+count+' 个文件','Analyzed '+count+(count===1?' file':' files'))+
        (this.model.truncated?' · '+this.t('已达文件上限','File limit reached'):'')+
        (this.model.skipped?' · '+this.t('跳过 ','Skipped ')+this.model.skipped:'')+
        (this.model.stale?' · '+this.t('输入未完成 ','Incomplete sources ')+this.model.stale:'')+
        (this.model.omitted?' · '+this.t('省略节点 ','Omitted nodes ')+this.model.omitted:'');
      this.draw_channels();this.draw_entries();this.draw_picker();this.draw_calls();
    }
  }
  return {mount:options=>new project_flow_view(options)};
})();
