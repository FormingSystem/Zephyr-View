'use strict';
(() => {
  const build_screen = new build_page();
  const sections = {workspace:['工作区','Workspace'], configuration:['工程配置','Project configuration'],
    modules:['模块','Modules'], build:['构建','Build'], threads:['编程工作室','Programming Studio']};
  let state, threads, threadScope;
  function openThreads(data) {
    if (!threads) {
      const root = $('#main');
      root.replaceChildren();
      threadScope = data.threadScope;
      const drafts = stored().threadDrafts || {};
      threads = ZephyrThreadStudio.mount(root, {
        language:data.language, preview:false, draft:drafts[threadScope],
        openDesigner:()=>host.postMessage({action:'visualProgram'}),
        post:input => host.postMessage({action:'threadStudio',scope:threadScope,input}),
        onDraft:draft => persist({threadDrafts:{...stored().threadDrafts,[threadScope]:draft}})
      });
    }
    threads.update(data.threadState);
  }

  const navigation_bar = document.querySelector('header nav');
  // Keep coordinates, never detached form elements. A section may move when
  // a diagnostics panel appears or the user resizes the split editor.
  const positions=new Map();
  function viewKey(view) {
    if (view?.page==='build') return build_target_key(view);
    if (view?.page==='workspace') return 'workspace:'+view.folder;
  }
  function rememberPosition(view) {
    const key=viewKey(view);
    if (!key) return;
    positions.delete(key);
    const top=window.scrollY;
    if (!top) return;
    const line=navigation_bar.parentElement.getBoundingClientRect().bottom+1;
    const position={top};
    const sections=view.page==='build' ? '#build-flash,[data-build-section]' : '#environment,#west-workspace';
    for (const section of document.querySelectorAll(sections)) {
      const rect=section.getBoundingClientRect();
      if (rect.bottom<=line || rect.top>=innerHeight) continue;
      position.selector=section.id ? '#'+CSS.escape(section.id) :
        '[data-build-section="'+CSS.escape(section.dataset.buildSection)+'"]';
      position.offset=rect.top-line;
      break;
    }
    if (positions.size>=24) positions.delete(positions.keys().next().value);
    positions.set(key,position);
  }
  function restorePosition(view) {
    const position=positions.get(viewKey(view));
    const anchor=position?.selector && document.querySelector(position.selector);
    const top=anchor ? window.scrollY+anchor.getBoundingClientRect().top-
      navigation_bar.parentElement.getBoundingClientRect().bottom-1-position.offset : position?.top;
    window.scrollTo(0,top ?? 0);
  }
  const stages={
    target:['读取工程和目标','Reading project and target'],
    manifest:['解析模块清单','Resolving module manifest'],
    tools:['查找构建工具','Looking for build tools'],
    plan:['核对构建配置','Checking build settings'],
    board:['定位开发板设备树','Locating board devicetree'],
    files:['核对配置文件','Checking configuration files'],
    contents:['准备页面数据','Preparing view'],
    compiler:['查找目标编译器','Finding target compilers']
  };
  const feedback=document.createElement('div');
  const label=document.createElement('span');
  label.textContent=tr('正在读取目标和构建环境…','Reading build target and environment…');
  const loading=document.createElement('label');
  loading.className='workbench-loading';
  loading.setAttribute('role','status');
  loading.append(label,document.createElement('progress'));
  const retry=document.createElement('button');
  retry.textContent=tr('重新加载','Retry');
  retry.onclick=()=>{
    retry.hidden=true;
    label.textContent=tr(...stages.target)+'…';
    loading.hidden=false;
    host.postMessage({action:'refresh'});
  };
  retry.hidden=true;
  feedback.append(loading,retry);
  document.getElementById('main').replaceChildren(feedback);
  function showProgress(data) {
    if (data.version<=state?.version) return;
    const page=Object.hasOwn(sections,data.destination) ? tr(...sections[data.destination])+' · ' : '';
    if (state && !feedback.isConnected) {
      feedback.className='workbench-refresh';
      navigation_bar.parentElement.append(feedback);
    }
    loading.hidden=Boolean(data.targetLoadFailed);
    retry.hidden=!data.targetLoadFailed;
    if (data.targetLoadFailed) retry.textContent=page+tr('加载失败，重新加载','Load failed, retry');
    else label.textContent=page+tr(...stages[data.targetProgress])+'…';
  }
  for (const [key, labels] of Object.entries(sections)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.page = key;
    button.innerHTML = ico(({workspace:'folder', configuration:'tools', threads:'graph'})[key] || key);
    button.append(tr(...labels));
    button.onclick = () => key === 'threads' ? host.postMessage({action:'visualProgram'}) : send('page', key);
    navigation_bar.append(button);
  }

  function navigation(snapshot) {
    for (const button of navigation_bar.children) {
      if (button.dataset.page === snapshot.page) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    const context=document.getElementById('build-context');
    context.textContent = tr('构建 · ', 'Build · ')+snapshot.method;
    context.title=tr('选择构建方式','Select build method');
    context.disabled=!snapshot.folder || !snapshot.trusted || snapshot.busy;
  }

  window.addEventListener('message', ({data}) => {
    if (data?.targetLoadFailed || Object.hasOwn(stages,data?.targetProgress)) return showProgress(data);
    if (data?.selectedLaunch && state?.page === 'build' && data.version === state.version) {
      const choice = document.getElementById('build-launch-choice');
      if (choice && state.launch?.choices.some(item => item.id === data.selectedLaunch)) {
        state.launch.selected = choice.value = data.selectedLaunch;
      }
      return;
    }
    if (data?.threadPatch && threads && data.threadScope === threadScope) {
      threads.update(data.threadPatch);
      return;
    }
    if (!data || !Object.hasOwn(sections, data.page)) return;
    feedback.remove();
    if (threads && threadScope !== data.threadScope) {
      threads.dispose();
      threads = threadScope = undefined;
    }
    const previous = state;
    rememberPosition(previous);
    if (previous?.page === 'build') build_screen.capture();
    if (studioArgumentDrafts.get(data.app) === data.argsText) studioArgumentDrafts.delete(data.app);
    targetPicker.close();
    state = data;
    displayModuleState(data);
    if (previous?.page !== data.page && !viewKey(data)) window.scrollTo(0,0);
    model.method = data.method;
    model.env.offline = stored().offline !== false;
    navigation(data);
    if (data.page === 'configuration') return studioView.open(data);
    studioView.leave();
    if (data.page === 'threads') return openThreads(data);
    if (data.page === 'build') {
      build_screen.render($('#main'), data);
      restorePosition(data);
      if (data.pickBoard) {
        const trigger=document.querySelector('[data-act="target:search:board"]');
        if (trigger && !trigger.disabled) targetPicker.show('board',trigger);
      }
      if (data.readinessRequest && build_prerequisites(data,data.readinessRequest).length) build_screen.attempt(data.readinessRequest);
      return;
    }
    if (data.page === 'workspace') {
      $('#main').innerHTML = setupViews.workspace(data);
      if (!data.openProbes) restorePosition(data);
      probeControls.enter(data);
    }
  });
  host.postMessage({action:'ready'});
})();

