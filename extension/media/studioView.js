'use strict';
const studioView=(()=>{
  let state,node='kconfig',scope='',selected={},requestedNode,reviewFile;
  const draftsByTarget=new Map((stored().studioDraftsV1||[]).map(([key,entries])=>[key,new Map(entries)]));
  let drafts,saveTimer,restoreView=stored().studioMapView,restoredSelection=stored().studioSelection;
  const preview = new draft_preview();
  const pending = new Map(), feedback = new Map();
  let serial = 0, visible = false;
  const file_key = file => JSON.stringify([scope,file]);
  const baseName=value=>(value||'—').split(/[\\/]/).pop();
  const files=()=>state.inputs.filter(f=>f.kind===node);
  function preferred(kind){
    const items=state.inputs.filter(f=>f.kind===kind);
    return items.find(f=>f.file===selected[kind])||items.find(f=>f.applied)||items.find(f=>!f.creating)||items[0];
  }
  const active=()=>preferred(node);
  const workspace=new ConfigurationWorkspace({
    selectEditor:selectNode,
    toggleWindow:()=>send('studioWindowFullscreen'),
    present:()=>send('studioPresentation',persistDrafts()),
    moveWindow:direction=>send(direction,persistDrafts()),
    contextChanged:() => {schedulePersist(); update_review();}
  });
  const tree=createStudioMap({state:()=>state,preferred,draft:file=>drafts.get(file),stage:stageText,inspect:selectNode,chooseFile,review:reviewDraft,changed:checkpointEdit});
  function stored_drafts(){
    return [...draftsByTarget].filter(([,files])=>files.size).map(([key,files])=>[key,[...files]]);
  }
  function persistDrafts(){
    clearTimeout(saveTimer);
    const entries=stored_drafts();
    const snapshot={studioDraftsV1:entries,studioMapView:tree.snapshot(),studioSelection:{scope,node,selected,reviewFile,pane:workspace.pane},
      studioArguments:state?.app ? {app:state.app,text:studioArgumentDrafts.get(state.app)} : undefined};
    persist(snapshot);
    if(workspace.detached&&page==='configuration'&&snapshot.studioMapView.scope===scope){
      send('studioCheckpoint',{...snapshot,studioDraftsV1:entries.filter(([target])=>target===scope)});
    }
    return snapshot;
  }
  function receiveTransfer(transfer,scopeKey,app){
    if(transfer?.studioMapView?.scope!==scopeKey)return;
    if(transfer.studioArguments?.app===app&&app){
      if(typeof transfer.studioArguments.text==='string')studioArgumentDrafts.set(app,transfer.studioArguments.text);
      else studioArgumentDrafts.delete(app);
    }
    draftsByTarget.delete(scopeKey);
    for(const [key,files] of transfer.studioDraftsV1||[])draftsByTarget.set(key,new Map(files));
    drafts=draftsByTarget.get(scopeKey)||new Map();
    restoreView=transfer.studioMapView;tree.restoreView(restoreView);
    restoredSelection=transfer.studioSelection;scope='';
  }
  function schedulePersist(){
    clearTimeout(saveTimer);
    const target=scope;
    saveTimer=setTimeout(()=>{if(target===scope&&page==='configuration')persistDrafts();},200);
  }
  function checkpointEdit(){
    if(workspace.detached)persistDrafts();else schedulePersist();
  }
  function chooseFile(file){
    node=file.kind;
    selected[node]=reviewFile=file.file;
    workspace.kind=node;
    workspace.update();
    $('#studio-inspector').innerHTML=inspector();
    $('#studio-changes').innerHTML=changes();
  }
  function reviewDraft(file){
    if(!file || !drafts.has(file.file))return;
    reviewFile=file.file;
    tree.closeEditor();
    workspace.openPane('drafts');
    update_review();
    $('#studio-review').focus();
  }
  function inspector(){
    const disabled=!state.folder||!state.trusted||state.busy;
    if(node==='device'){
      const sources=devicetreeSources(state.board,state.devicetree);
      return wrap(sources+'<section class="overlay-editor"><h3>'+
        tr('应用设备树覆盖','Application overlays')+'</h3>'+fragmentEditor(disabled)+'</section>');
    }
    return wrap(kconfigContext()+fragmentEditor(disabled)+kconfigTools(disabled));
  }
  function kconfigContext(){
    const source=state.symbols?.source;
    const hints={
      menu:tr('符号和可选值来自当前目标的 Zephyr Kconfig 菜单。保存片段并重新配置后，可在这里核对构建值。',
        'Symbols and choices come from this target’s Zephyr Kconfig menu. After saving the fragment, configure again to verify the effective values here.'),
      restricted:tr('信任工作区后可读取 Zephyr Kconfig 菜单。','Trust the workspace to load the Zephyr Kconfig menu.'),
      unavailable:tr('无法载入当前构建的 Zephyr Kconfig 菜单。此处仅列出片段已有的赋值。','The Zephyr menu could not be loaded for this build. Only existing fragment assignments are listed.')
    };
    return '<p class="subtle">'+(hints[source]||tr('先配置工程，即可按名称或提示搜索开发板与应用可用的符号。','Configure the project to search the symbols available for this application and board by name or prompt.'))+'</p>';
  }
  function kconfigTools(disabled){
    const usable=Boolean(state.kconfigFile);
    const destination=usable ? tr('写入构建配置文件','Writes the build configuration file')+
      ' <code title="'+esc(state.kconfigFile)+'">'+esc(ZephyrPathDisplay.relative(state.kconfigFile,state.build))+'</code>' :
      tr('在构建页完成当前目标的配置后可用。','Configure the current target on the Build page to enable these tools.');
    return '<section class="kconfig-tools"><h3>'+tr('当前构建 · Zephyr 配置工具','Current build · Zephyr configuration tools')+'</h3>'+
      '<small>'+destination+'</small><div class="actions">'+
      (!usable?b(tr('打开构建页','Open Build'),'page:build','plain'):'')+
      b(tr('图形菜单 · guiconfig','Graphical menu · guiconfig'),'studio:guiconfig','plain','',disabled||!usable)+
      b(tr('终端菜单 · menuconfig','Terminal menu · menuconfig'),'studio:menuconfig','plain','',disabled||!usable)+'</div></section>';
  }
  function fields(){
    const f=active();
    const file=f||{kind:'kconfig',file:'',text:''};
    const draft=drafts.get(file.file);
    return fragmentFields.render(file,draft?.text??file.text,state.symbols,Boolean(f))+
      (draft?b(tr('核对并保存草稿…','Review and save draft…'),'studio:review','plain'):'');
  }
  function fragmentEditor(disabled){
    const fileActions='<div class="actions">'+b(tr('打开文件…','Open file…'),'studio:openFile','','folder',disabled)+
      b(tr('新建文件…','New file…'),'studio:newFile','','file',disabled)+'</div>';
    const f=active();
    if(!f)return fileActions+'<p>'+(node==='device'?tr('仅在需要修改硬件配置时创建或打开应用的 .overlay 文件。','Open or create an application .overlay only when you need to change hardware settings.'):
      tr('打开或新建应用 .conf 文件，即可将选择保存到工程。','Open or create an application .conf file to save your choices to the project.'))+'</p>'+
      (node==='kconfig'?'<div id="fragment-form">'+fields()+'</div>':'');
    const draft=drafts.get(f.file),text=draft?.text??f.text;
    const choices=files().map(v=>'<option value="'+esc(v.file)+'" '+(v.file===f.file?'selected':'')+'>'+esc(studioFileLabel(v,state.app))+'</option>').join('');
    const hint=f.creating?tr('新文件将在保存到工程时创建。','The new file will be created when you save to the project.'):
      node==='device'?(f.applied===true?tr('上次配置已使用此覆盖文件。','The last configuration applied this overlay.'):
        f.applied===false?tr('上次配置未使用此覆盖文件。','The last configuration did not apply this overlay.'):
        tr('此文件可编辑；是否生效以配置记录为准。','Editable overlay. The build record determines whether it was applied.')):
      f.creating===false?tr('打开文件用于编辑。构建采用的片段由 Zephyr 配置决定。','Opened for editing. Zephyr configuration determines which fragments the build uses.'):'';
    return fileActions+'<label>'+tr('配置文件','Configuration file')+'<select id="studio-file">'+choices+'</select></label>'+(hint?'<small>'+hint+'</small>':'')+
      '<div id="fragment-form">'+fields()+'</div><details id="source-draft"'+(f.creating?' open':'')+'><summary>'+tr('文件草稿','File draft')+'</summary><textarea id="studio-text" spellcheck="false" aria-label="'+esc(baseName(f.file))+'">'+esc(text)+'</textarea></details>';
  }
  function controls(){
    return configurationTreeHeader(baseName(state.app),state.board,state.method,
      workspace.controls());
  }
  function review_files() {
    const result = [...state.inputs];
    const known = new Set(result.map(item => item.file));
    for (const [file, draft] of drafts) {
      if (!known.has(file)) result.push({file,missing:true,bom:draft.bom});
    }
    return result;
  }

  function reviewed(inputs = review_files()) {
    return inputs.find(f=>f.file===reviewFile)||active()||inputs[0];
  }

  function update_review() {
    const panel = $('#studio-changes');
    if (page === 'configuration' && panel && state && drafts) panel.innerHTML = changes();
  }

  function changes(){
    const inputs=review_files(), f=reviewed(inputs), d=f&&drafts.get(f.file);
    const missing=Boolean(f?.missing || (f?.creating && d?.base != null));
    const stale=Boolean(d && (missing || d.base!==f.base));
    const file_status=f && feedback.get(file_key(f.file));
    const waiting=file_status?.waiting;
    const status=missing ? tr('源文件已移除，可另存草稿','Source removed. You can save a copy.') :
      stale ? tr('工程文件已变化，可另存草稿或放弃修改','Source changed. Save a copy or discard this draft.') :
      d ? tr('有未保存的草稿','Unsaved draft') : tr('已同步','No pending edits');
    const paths=inputs.map(item=>'<option value="'+esc(item.file)+'"'+(item===f?' selected':'')+'>'+
      esc(ZephyrPathDisplay.relative(item.file,state.app))+(drafts.has(item.file)?' •':'')+'</option>').join('');
    const include=f&&!f.creating&&f.applied===false?((state.includedInputs||[]).includes(f.file)?
      '<small>'+tr('已加入 · 待重新配置','Included · configure to apply')+'</small>':
      b(tr('加入当前构建','Include in this target'),'studio:include','plain','',!state.trusted||state.busy)):'';
    const controls='<div class="map-draft-actions"><select id="studio-review" aria-label="'+tr('核对目标片段','Review fragment')+'">'+paths+'</select>'+
      b(tr('另存副本…','Save a copy…'),'studio:saveAs','','',waiting||!f||!state.trusted||state.busy||(!d&&f.creating))+
      b(f?.creating&&!missing?tr('保存到工程','Save to project'):tr('覆盖工程原配置','Overwrite project file'),'studio:save','primary','',waiting||!d||stale||!state.trusted||state.busy)+
      (d?b(tr('放弃修改','Discard'),'studio:discard','plain','',waiting):'')+include+'</div>';
    const diff = d && workspace.pane === 'drafts' ?
      preview.render(f.file, stale && !missing ? f.text : d.original, d.text, stale && !missing) : '';
    const next = file_status?.saved && !d ? b(tr('打开构建页','Open Build'),'page:build','plain') : '';
    const notice = file_status?.text ? '<div class="draft-notice"><span role="status">'+esc(file_status.text)+'</span> '+next+'</div>' : '';
    return panel(tr('配置草稿','Configuration drafts'),wrap(controls+notice+diff),'<small role="status">'+status+'</small>');
  }
  function render(route){
    const previous=restoreView||tree.snapshot();
    restoreView=undefined;
    const hint='<small class="map-help">'+tr('单击展开，双击或 Enter 编辑。拖动空白处平移，Ctrl + 滚轮缩放。',
      'Click to expand, double-click or press Enter to edit. Drag the canvas to pan. Ctrl + wheel to zoom.')+'</small>';
    $('#main').innerHTML=controls()+workspace.layout(
      panel(tr('工程配置图','Configuration map'),tree.markup(state),hint),
      '<div id="studio-changes">'+changes()+'</div>',
      '<div id="studio-inspector">'+inspector()+'</div>',node);
    workspace.attach(drafts.size);
    tree.attach($('#main'));
    if(!route)tree.restoreEditor(previous);
  }
  function inspector_context(){
    const inspector=$('#studio-inspector');
    if(!inspector)return;
    const focused=document.activeElement;
    const control=inspector.contains(focused) && focused.id ? focused : undefined;
    const details=['#source-draft','#fragment-form details']
      .map(selector=>[selector,inspector.querySelector(selector)?.open]);
    return {file:active()?.file, details, top:$('#canvas-inspector').scrollTop,
      id:control?.id, start:control?.selectionStart, end:control?.selectionEnd, direction:control?.selectionDirection,
      scroll:control?.scrollTop, symbol:$('#field-name')?.value, value:control?.dataset.editing ? control.value : undefined};
  }

  function restore_inspector(context){
    if(!context || context.file!==active()?.file)return;
    for(const [selector,open] of context.details){
      const details=$('#studio-inspector '+selector);
      if(details && open!==undefined)details.open=open;
    }
    $('#canvas-inspector').scrollTop=context.top;
    const control=context.id && document.getElementById(context.id);
    if(!control || workspace.pane!=='inspector' || control.disabled)return;
    if(context.id==='field-value'){
      if(context.symbol!==$('#field-name')?.value)return;
      if(context.value!==undefined){control.value=context.value;control.dataset.editing='true';}
    }
    control.focus({preventScroll:true});
    if(context.start!=null)control.setSelectionRange(context.start,context.end,context.direction);
    control.scrollTop=context.scroll;
  }
  function open(data){
    const next=JSON.stringify([data.folder,data.app,data.board,data.build]);
    const transfer=data.studioRestore?.studioMapView?.scope===next ? data.studioRestore : undefined;
    const route=['kconfig','device'].includes(data.inspector)?data.inspector:requestedNode;
    const context=visible && scope===next && !route && !transfer ? inspector_context() : undefined;
    visible=true;
    if(transfer)receiveTransfer(transfer,next,data.app);
    const restoredPane=restoredSelection?.scope===next ? restoredSelection.pane : '';
    workspace.setWindow(Boolean(data.studioDetached),next!==scope?restoredPane:undefined,Boolean(data.studioPresentation));
    if(next!==scope){
      scope=next;selected={};reviewFile=undefined;node='kconfig';
      drafts=draftsByTarget.get(scope)||new Map();draftsByTarget.set(scope,drafts);
      if(restoredSelection?.scope===scope){
        selected=restoredSelection.selected||{};node=restoredSelection.node==='device'?'device':'kconfig';reviewFile=restoredSelection.reviewFile;restoredSelection=undefined;
      }
    }
    if(route){
      node=route;requestedNode=undefined;
      const hardware=route==='device'&&data.devicetree?.catalog?.nodes?.length;
      workspace.openPane(hardware?'':'inspector');
    }
    state=data;render(route);restore_inspector(context);
    if(route)requestAnimationFrame(()=>tree.route(route));
  }
  function action(kind){
    if(kind==='review')return reviewDraft(active());
    if(kind==='openFile'||kind==='newFile')return send(kind==='newFile'?'studioNew':'studioOpen',node);
    const routes={menuconfig:'menuconfig',guiconfig:'guiconfig'};
    if(routes[kind])return send(routes[kind]);
    if(kind==='next'||kind==='previous'){
      preview.move(kind==='next'?1:-1);update_review();
      const button=$('#studio-changes button[data-act="studio:'+kind+'"]:enabled') || $('#studio-changes .draft-diff button:enabled');
      button?.focus({preventScroll:true});return;
    }
    const f=reviewed(),draft=f&&drafts.get(f.file);
    if(kind==='include'&&f)return send('studioInclude',f.file);
    if(f&&(kind==='saveAs'||(kind==='save'&&draft))){
      const key=file_key(f.file);
      if(feedback.get(key)?.waiting)return;
      const request={file:f.file,base:draft?draft.base:f.base,text:draft?draft.text:f.text,bom:draft?.bom??f.bom,request:++serial};
      pending.set(request.request,{scope,key,request});
      feedback.set(key,{waiting:true,writing:kind==='save',text:tr('正在保存…','Saving…')});
      update_review();
      return send(kind==='saveAs'?'studioSaveAs':'studioSave',request);
    }
    if(kind==='discard'&&f){
      drafts.delete(f.file);feedback.delete(file_key(f.file));
      checkpointEdit();
      if(f.creating&&!f.automatic)return send('studioDiscardNew',f.file);
    }
    render();
  }
  document.addEventListener('click',e=>{
    const source=e.target.closest('[data-devicetree-path]');if(source)return send('devicetreeFile',source.dataset.devicetreePath);
    if(page!=='configuration')return;
    const button=e.target.closest('[data-act^="studio:"]');if(button)return action(button.dataset.act.slice(7));
  });
  function selectNode(id){
    if(id!=='kconfig'&&id!=='device')return;
    node=id;reviewFile=active()?.file;workspace.openPane('inspector');render(true);
    $('#canvas-toggle-'+id)?.focus({preventScroll:true});
  }
  function updateFields(){
    $('#fragment-form').innerHTML=fields();
  }
  document.addEventListener('click',e=>{
    const item=e.target.closest('[data-act^="field:"]');if(!item)return;
    if(item.dataset.act==='field:clear'){
      fragmentFields.search('');updateFields();$('#field-search').focus();return;
    }
    const f=active(),source=$('#studio-text');
    try{
      source.value=fragmentFields.apply(f,source.value,$('#field-name').value,$('#field-value').value,item.dataset.act==='field:remove',state.symbols);
      source.dispatchEvent(new Event('input',{bubbles:true}));
    }catch(error){notify(error.message);}
  });
  document.addEventListener('input',e=>{
    if(e.target.id==='field-value')e.target.dataset.editing='true';
    if(e.target.id==='field-search'){
      const value=e.target.value;fragmentFields.search(value);updateFields();$('#field-search').focus();return;
    }
    if(e.target.id!=='studio-text')return;
    stageText(active(),e.target.value,false);
  });
  function stageText(f,text,fromGraph=true){
    const key=file_key(f.file), response=feedback.get(key);
    if(!response?.waiting)feedback.delete(key);
    const d=drafts.get(f.file)||{base:f.base,original:f.text,bom:f.bom};
    d.text=text.replace(/\r?\n/g,d.original.includes('\r\n')?'\r\n':'\n');
    if(d.text===d.original&&!f.creating&&!response?.writing)drafts.delete(f.file);else drafts.set(f.file,d);
    workspace.showCount(drafts.size);
    reviewFile=f.file;
    checkpointEdit();
    if(active()?.file===f.file&&$('#studio-text')){
      if(fromGraph)$('#studio-text').value=d.text;
      updateFields();
    }
    $('#studio-changes').innerHTML=changes();
  }
  document.addEventListener('change',e=>{if(e.target.id==='field-name'){fragmentFields.choose(e.target.value);updateFields();}if(e.target.id==='studio-file'){selected[node]=reviewFile=e.target.value;render();checkpointEdit();}if(e.target.id==='studio-review'){reviewFile=e.target.value;$('#studio-changes').innerHTML=changes();checkpointEdit();}});
  window.addEventListener('message',({data})=>{
    if(data?.studioPicked&&(!data.studioScope||data.studioScope===scope)){
      const f=data.studioPicked;
      selected[f.kind]=reviewFile=f.file;node=f.kind;
      if(f.creating&&!drafts.has(f.file))drafts.set(f.file,{base:null,original:'',text:''});
      checkpointEdit();
    }
    if(data?.draft_reply) saved_reply(data);
  });

  function saved_reply(result) {
    const writing = pending.get(result.draft_reply);
    if (!writing) return;
    pending.delete(result.draft_reply);
    const {scope:target,key,request} = writing;
    const saved = draftsByTarget.get(target);
    feedback.delete(key);
    if (result.base) {
      acknowledge_draft(saved,request,result.base);
      if (scope === target) {
        const file = state?.inputs.find(item => item.file === request.file);
        if (file && file.base === request.base) Object.assign(file,{base:result.base,text:request.text,creating:false});
      }
      feedback.set(key,{saved:true,text:tr('已保存到工程','Saved to project')+' · '+baseName(request.file)});
      if (visible && scope === target) persistDrafts();
      else persist({studioDraftsV1:stored_drafts()});
    } else if (result.error) feedback.set(key,{text:result.error});
    else if (result.copy) feedback.set(key,{text:tr('副本已保存','Copy saved')+' · '+result.copy});
    if (scope === target) {workspace.showCount(drafts.size);update_review();}
  }
  function flushDetached(){
    if(workspace.detached&&page==='configuration'&&state)persistDrafts();
  }
  function mapInteraction(event){
    if(workspace.detached&&event.target.closest?.('.config-map'))schedulePersist();
  }
  document.addEventListener('scroll',mapInteraction,{capture:true,passive:true});
  document.addEventListener('click',mapInteraction);
  document.addEventListener('keyup',mapInteraction);
  document.addEventListener('wheel',mapInteraction,{capture:true,passive:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&state&&page==='configuration')persistDrafts();});
  window.addEventListener('pagehide',flushDetached);
  window.addEventListener('blur',flushDetached);
  function showNode(id){requestedNode=id;send('page','configuration');}
  return {open,showKconfig(){showNode('kconfig');},showDevicetree(){showNode('device');},
    leave(){if(visible)persistDrafts();visible=false;workspace.leave();}};
})();
