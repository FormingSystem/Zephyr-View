'use strict';

globalThis.ZephyrFlowChecks=(()=>{
  const {el,button}=ThreadStudioUI;
  const outcomes={
    entry:['函数入口','Function entry'],returnVoid:['无返回值出口','Return without a value'],
    returnValue:['返回表达式','Return expression'],throw:['显式抛出异常','Explicit throw'],
    fallthrough:['到达函数末尾','Reaches end of function'],unreachable:['不可达语句','Unreachable statement'],
    closed:['当前图中的循环没有出口','Loop has no exit in this graph'],cycle:['循环有回边和出口','Loop with a back edge and exit']
  };
  const issues={missingReturn:['此路径可能到达函数末尾而未返回值','This path can reach the end without returning a value'],
    missingReturnValue:['此处缺少返回值','Missing return value here'],valueInVoid:['void 函数返回了一个值','Value returned from a void function']};
  const states={conditional:['依赖未确定的编译条件','Build condition unresolved'],inactive:['当前构建已裁剪','Excluded by this build'],
    unreachable:['入口不可达','Unreachable from entry'],reachable:['入口可达','Reachable from entry']};
  const evidence={checked:['当前编译单元检查通过','Translation unit passed compiler checks'],errors:['编译器报告错误','Compiler reported errors'],
    noCommand:['缺少此文件的构建命令','No build command for this file'],ambiguous:['此文件有多个编译上下文','Multiple compilation contexts for this file'],
    options:['当前编译命令尚不支持重放','Cannot replay this build command'],missingHeaders:['缺少编译所需的头文件','A required header is missing'],
    dirtyHeader:['头文件有未保存的编辑','A header has unsaved changes'],unsaved:['请保存源文件后检查','Save the source to check it'],
    unavailable:['编译器检查未完成','Compiler check unavailable']};

  class flow_checks {
    constructor(canvas,locate) {
      this.canvas=canvas;this.t=canvas.t;this.locate=locate;
      this.toggle=button('',()=>{this.open=!this.open;this.render();});
      this.panel=el('section','pan-checks');this.panel.setAttribute('aria-label',this.t('出入口检查','Entry and exit checks'));
      canvas.caption.after(this.toggle);canvas.viewport.before(this.panel);
      this.set(undefined,undefined);
    }
    set(fn,graph) {
      this.rootFn=fn;this.rootGraph=graph;this.refresh(true);
    }
    refresh(force=false) {
      const c=this.canvas;
      const key=c.selected ?? c.layout?.pairs.get(c.edge)?.from,path=c.data?.nodes.get(key)?.row.inlinePath;
      const instance=this.rootGraph && path?.length && c.inlineCalls?.get(path);
      const fn=instance?.fn || this.rootFn,graph=instance?.graph || this.rootGraph;
      const instanceKey=JSON.stringify(instance?path:[]);
      if (!force && this.fn===fn && this.graph===graph && this.instanceKey===instanceKey) return;
      this.fn=fn;this.graph=graph;this.instanceKey=instanceKey;this.path=instance?path:[];
      this.limit=40;
      if (graph?.issue==='compiler' || graph?.limitation) this.open=true;
      this.render();
    }
    go(row) {
      const {canvas:c,graph,path}=this,node=graph.nodes[row.step];
      let changed=false;
      for (const scope of node.inlineScopes || []) {
        if (c.collapsedBlocks?.delete('block:'+JSON.stringify([path,scope.owner]))) changed=true;
      }
      if (changed) c.inlineChanged();
      const key=path.length?'inline:'+JSON.stringify([path,row.step]):row.step;
      if (c.data?.nodes.has(key)) c.select(key,true);
      this.locate(this.fn.id,row.step);
    }
    render() {
      const {t,graph:g}=this,analysis=g?.exitAnalysis,syntax=g?.syntax;
      const rows=analysis?.rows || [],count=rows.filter(r=>r.issue).length+(syntax?.diagnostics || []).filter(d=>d.level==='error').length;
      this.toggle.textContent=t('出入口检查','Entry and exit checks')+(count?' ('+count+')':'');
      this.toggle.hidden=!this.fn || !g;this.toggle.setAttribute('aria-expanded',String(!!this.open && !this.toggle.hidden));
      this.panel.hidden=this.toggle.hidden || !this.open;this.panel.replaceChildren();
      if (this.panel.hidden) return;
      const language=syntax?.language==='c++'?'C++':syntax?.language==='c'?'C':'';
      const returnType={void:'void',value:t('有返回值','Returns a value'),unknown:t('返回类型待确认','Return type unresolved')}[analysis?.returnType];
      this.panel.append(el('strong','',[this.fn.name,returnType].filter(Boolean).join(' · ')),el('span','pan-check-evidence',[
        syntax?t(...evidence[syntax.status]):t('尚无编译器检查结果','No compiler result'),
        language,syntax?.standard,syntax?.compiler].filter(Boolean).join(' · ')));
      if (syntax?.reason) this.panel.append(el('div','',syntax.reason));
      for (const [i,d] of (syntax?.diagnostics || []).entries()) {
        const label=(d.level==='error'?t('错误','Error'):t('警告','Warning'))+' · '+d.file+' L'+d.line+' · '+d.message;
        const item=d.local?button(label,()=>this.locate(this.fn.id,'syntax:'+i)):el('div','',label);
        item.classList.add('pan-check-diagnostic');this.panel.append(item);
      }
      if (syntax?.omitted) this.panel.append(el('small','',t('其余诊断','Additional diagnostics')+' · '+syntax.omitted));
      if (!analysis) {
        if (g.issue==='unsupported' || g.issue==='conditional') this.panel.append(el('p','',
          t('此函数的控制流尚无法完整建模。','A complete control-flow model is unavailable for this function.')));
        if (g.limitation) this.panel.append(button(t('定位到语句','Go to statement')+' · L'+g.limitation.line+' · '+g.limitation.label,
          ()=>this.locate(this.fn.id,'limitation')));
        return;
      }
      for (const row of rows.slice(0,this.limit)) {
        const node=g.nodes[row.step],from=g.nodes[row.from];
        const branch={yes:t('是','Yes'),no:t('否','No')}[row.label] || row.label;
        const label=t(...(issues[row.issue] || outcomes[row.closed?'closed':row.kind]));
        const statement=from?.name || (['returnValue','returnVoid','throw','cycle','unreachable'].includes(row.kind)?node.header || node.name:'');
        const item=button([label,'L'+node.line,statement,branch,t(...states[row.state])].filter(Boolean).join(' · '),()=>this.go(row));
        item.classList.add('pan-check-row');if (row.issue) item.classList.add('pan-check-diagnostic');
        this.panel.append(item);
      }
      if (rows.length>this.limit) this.panel.append(button(t('显示更多','Show more')+' ('+(rows.length-this.limit)+')',()=>{
        this.limit+=40;this.render();
      }));
    }
  }
  return {attach:(canvas,locate)=>new flow_checks(canvas,locate)};
})();
