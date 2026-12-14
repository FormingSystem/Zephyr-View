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
  const loading=document.createElement('label');
  loading.className='workbench-loading';
  loading.setAttribute('role','status');
  loading.append(tr('正在读取目标和构建环境…','Reading build target and environment…'),document.createElement('progress'));
  const retry=document.createElement('button');
  retry.textContent=tr('重新加载','Retry');
  retry.onclick=()=>{retry.hidden=true;loading.hidden=false;host.postMessage({action:'refresh'});};
  retry.hidden=true;
  document.getElementById('main').append(loading,retry);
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
    if (data?.targetLoadFailed && !state) {loading.hidden=true;retry.hidden=false;return;}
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
    loading.remove();retry.remove();
    if (threads && threadScope !== data.threadScope) {
      threads.dispose();
      threads = threadScope = undefined;
    }
    const previous = state;
    if (previous?.page === 'build') build_screen.capture();
    if (studioArgumentDrafts.get(data.app) === data.argsText) studioArgumentDrafts.delete(data.app);
    targetPicker.close();
    state = data;
    displayModuleState(data);
    if (previous?.page !== data.page) requestAnimationFrame(() => window.scrollTo(0, 0));
    model.method = data.method;
    model.env.offline = stored().offline !== false;
    navigation(data);
    if (data.page === 'configuration') return studioView.open(data);
    studioView.leave();
    if (data.page === 'threads') return openThreads(data);
    if (data.page === 'build') {
      build_screen.render($('#main'), data);
      if (data.pickBoard) {
        const trigger=document.querySelector('[data-act="target:search:board"]');
        if (trigger && !trigger.disabled) targetPicker.show('board',trigger);
      }
      if (data.readinessRequest && build_prerequisites(data,data.readinessRequest).length) build_screen.attempt(data.readinessRequest);
      return;
    }
    if (data.page === 'workspace') {
      $('#main').innerHTML = setupViews.workspace(data);
      probeControls.enter(data);
    }
  });
  host.postMessage({action:'ready'});
})();

