'use strict';

(() => {
  const host = acquireVsCodeApi();
  globalThis.ZephyrStudioSyntax?.bind(host);
  globalThis.ZephyrDiagramSyntax?.bind(host);
  const zh = document.documentElement.lang.startsWith('zh');
  const t = (chinese,english) => zh ? chinese : english;
  const root = document.getElementById('designer');
  const status = document.getElementById('feedback');
  const repairMessage=ThreadStudioUI.el('span');repairMessage.setAttribute('role','status');
  const repair=ThreadStudioUI.el('div','design-repair',repairMessage,
    ThreadStudioUI.button(t('打开设计 JSON 修复','Open design JSON to fix'),()=>action('text')));
  repair.hidden=true;status.after(repair);
  let editor, playback, graph, version, submitted, pending, queuedAction;
  let trusted = false, attached = false, text_invalid = false;

  function action(name,fields={}) {
    if (name==='umlModeling') return host.postMessage({action:name});
    if (submitted || pending) queuedAction = {name,fields};
    else host.postMessage({...fields,action:name,version});
  }
  const toolbar = document.getElementById('commands');
  const debug=ZephyrStudioToolbar.mount(toolbar,t,action);
  function disabled(key, value) {toolbar.querySelector('[data-command="'+key+'"]').disabled=Boolean(value);}
  function update_actions() {
    const invalid = text_invalid || !editor || editor.diagnostics.length > 0;
    debug.trust(trusted);
    disabled('export',!trusted || invalid);
    disabled('apply',!trusted || !attached || invalid);
    const reason = invalid ? t('先修复上方的设计错误。','Correct the design errors above first.') :
      !trusted ? t('在受信任的工作区中可用。','Available in a trusted workspace.') : '';
    toolbar.querySelector('[data-command=export]').title = reason;
    toolbar.querySelector('[data-command=apply]').title = reason || (!attached ?
      t('打开已导出的 design.zephyr-program.json 后可审查更新。','Open an exported design.zephyr-program.json to review updates.') : '');
  }
  function flush() {
    if (submitted || text_invalid) return;
    if (pending) {
      submitted = pending; pending = undefined;
      host.postMessage({action:'edit', graph:submitted, version});
    } else if (queuedAction) {
      const next = queuedAction; queuedAction = undefined; action(next.name,next.fields);
    }
  }
  function change(next) {
    if (text_invalid) return;
    graph = next;
    update_actions();
    playback?.sync();
    pending = structuredClone(next);
    flush();
  }
  function mount(next) {
    editor = ZephyrProgramView.mount(root,{language:zh?'zh-CN':'en',graph:next,onChange:change,
      attached,designerSource:trusted?(op,fields)=>host.postMessage({action:'designerSource',op,designVersion:version,...fields}):undefined,
      programSymbols:trusted?(op,fields)=>host.postMessage({type:'programSymbols',op,...fields}):undefined,
      openSource:trusted && attached ? (file,step,protocol)=>action('source',{file,step,protocol}) : undefined,
      breakpoint:trusted && attached ? (file,step,protocol)=>action('breakpoint',{file,step,protocol}) : undefined});
    playback = ZephyrProgramPlayback.mount(editor.traceRoot,{language:zh?'zh-CN':'en',
      model:()=>graph,onEvent:event=>editor.showTrace(event),
      onRecords:(data,position,seekTo)=>editor.showRecords(data,position,seekTo),requestFile:()=>action('trace'),
      requestFollow:()=>action('follow'), requestStop:()=>action('stopFollow')});
  }
  function incomplete(version_number, message) {
    version=version_number; submitted=pending=queuedAction=undefined;
    text_invalid=true; root.inert=true; playback?.pause();
    update_actions();
    status.textContent='';
    repair.hidden=false;
    repairMessage.textContent=(editor?t('暂时显示上次有效的图。','Showing the last valid diagram. '):
      t('无法载入设计。','Could not load the design. '))+message;
  }

  function receive(data) {
    text_invalid=false; root.inert=false;repair.hidden=true;
    version = data.version;
    trusted=data.trusted; attached=data.attached;
    if (submitted && !data.force && JSON.stringify(submitted)===JSON.stringify(data.graph)) {
      submitted=undefined; flush(); return;
    }
    if (editor && !editor.diagnostics.length && !submitted) {
      const issue = ZephyrProgramView.bounded(data.graph) ? ZephyrProgramModel.validate(data.graph)[0] : {field:'JSON',code:'size'};
      if (issue) return incomplete(data.version,issue.field+' · '+issue.code);
    }
    const interrupted = Boolean(submitted || pending);
    submitted=pending=queuedAction=undefined;
    if (interrupted) status.textContent=t('已载入文档的新版本。请核对刚才的编辑。','The document changed. Review your last edit.');
    else status.textContent='';
    const changed = JSON.stringify(data.graph)!==JSON.stringify(graph);
    graph=data.graph;
    if (!editor) mount(graph);
    else if (changed) {editor.setGraph(graph);playback.sync();}
    update_actions();
  }
  window.addEventListener('message',({data})=>{
    if (data?.type==='programSymbols') editor?.sourcePane.symbols?.receive(data);
    if (['designerFile','designerBuffer'].includes(data?.type)) editor?.sourcePane.editor?.receive(data);
    if (data?.type==='debugState') debug.update(data);
    if (data?.type==='document') receive(data);
    if (data?.type==='invalid') incomplete(data.version,data.message);
    if (data?.type==='follow' && playback) playback.follow(data.text,data.options);
    if (data?.type==='stopped' && playback) playback.stopFollowing();
    if (data?.type==='trace' && playback) {
      playback.load(data.text);
      if (data.autoplay) playback.toggle();
    }
    if (data?.notice) status.textContent=data.notice;
  });
  window.addEventListener('pagehide',()=>{playback?.dispose(); editor?.dispose();});
  globalThis.ZephyrStudioProjectSource?.bind(host,root,toolbar,t);
  host.postMessage({action:'ready',presentation:host.getState?.()?.sourceView});
})();
