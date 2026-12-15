'use strict';

const target_compiler = new compiler_selection(
  (scope,id) => host.postMessage({action:'compiler',id,scope,version:live?.version}),
  (scope,action) => host.postMessage({action,scope,version:live?.version})
);

function build_target_routes(kind) {
  return {search:'target:search:'+kind, browse:'target:browse:'+kind, path:'target:path:'+kind};
}

function build_typical_action(state) {
  return build_prerequisites(state, 'configure').length || build_prerequisites(state, 'build').some(build_needs_configure)
    ? 'configure' : 'build';
}

function build_status(state, action) {
  const configure = action === 'configure';
  const count = build_prerequisites(state, action).length;
  if (!count) return configure ? configure_ready_label(state) : tr('可构建', 'Ready to build');
  return (configure ? tr('配置缺项', 'Configure prerequisites') : tr('构建缺项', 'Build prerequisites'))+' ('+count+')';
}

function build_workflow(state) {
  const next = build_typical_action(state);
  const button = (label, action) => b(label, 'build-run:'+action, next === action ? 'primary' : '', '', state.busy);
  const clear = b(tr('清除配置', 'Clear configuration'), 'build-clear', '', '', state.busy || !state.clearScope);
  const actions = button(tr('配置', 'Configure'), 'configure')+clear+button(tr('构建', 'Build'), 'build')+
    b(tr('配置 Kconfig', 'Configure Kconfig'), 'build-open:kconfig', 'plain', '', !state.folder)+
    b(tr('固件烧写','Firmware flashing'),'build-open:flash','plain')+
    build_launch_controls(state);
  const status = state.busy ? tr('任务运行中', 'Task running') :
    [build_status(state, 'configure'), build_status(state, 'build')].join(' · ');
  return build_action_bar(actions, status);
}

function build_problem_details(state, action) {
  const keys = build_prerequisites(state, action);
  if (!keys.length) return '';
  const title = action === 'configure' ? tr('配置前需要处理', 'Before configuring') : tr('构建前需要处理', 'Before building');
  return '<section aria-labelledby="build-readiness"><h3 id="build-readiness" tabindex="-1">'+title+
    ' ('+keys.length+')</h3><ul>'+keys.map(key => build_issue_row(key, state)).join('')+'</ul></section>';
}

function build_last_failure(state) {
  const failure = state.lastFailure;
  if (!failure) return '';
  const label = failure.action === 'configure' ? tr('配置失败', 'Configuration failed') : tr('构建失败', 'Build failed');
  const hint=failure.lldCrash && failure.action==='configure' ?
    '<p class="build-lld-hint">'+tr('Clang 配置探针中的 ld.lld 异常退出。可换新构建目录，尝试单线程链接。',
      'ld.lld crashed in the Clang configure check. Try single-threaded linking in a new build directory.')+
    ' <code>CMAKE_EXE_LINKER_FLAGS_INIT=-Wl,--threads=1</code> '+
    tr('已有链接参数时，将 -Wl,--threads=1 追加到原值。','If linker flags are already set, append -Wl,--threads=1 to their value.')+
    b(tr('查看附加参数','Review arguments'),'build-fix:arguments','plain','',state.busy || !state.trusted)+'</p>' : '';
  return '<p class="build-failure">'+esc(failure.method)+' · '+label+' ('+esc(failure.code)+') '+
    b(tr('查看任务输出','View task output'),'build-fix:terminal','plain')+'</p>'+hint;
}

function build_arguments(state) {
  const args = studioArgumentDrafts.get(state.app) ?? state.argsText ?? '';
  return build_argument_form(args, state.busy || !state.trusted || !state.folder, studioArgumentDrafts.has(state.app));
}

function build_files(state) {
  const generated = file => /[\\/]zephyr[\\/](?:\.config|zephyr\.dts|zephyr\.elf)$/.test(file);
  const tree = state.devicetree || {};
  const files = (state.files || []).map((path, index) => ({path, index}));
  function display(title, id, entries) {
    const content = entries.map(({path, index}) => '<div class="build-file"><code title="'+esc(ZephyrPathDisplay.path(path))+'">'+
      esc(build_path_label(path, state.app))+'</code>'+b(tr('查看', 'Open'), 'build-file:'+index, 'plain')+'</div>').join('');
    return build_disclosure(id, title, content || '<p class="subtle">'+tr('当前目标未发现文件。', 'No files found for this target.')+'</p>', String(entries.length));
  }
  const inputs = files.filter(({path}) => !generated(path) && tree.boardFile !== path && !tree.overlays?.includes(path));
  return display(tr('应用配置文件', 'Application inputs'), 'inputs', inputs)+
    display(tr('构建产物', 'Build outputs'), 'outputs', files.filter(({path}) => generated(path)));
}

/** One controller owns the visible build form, validation request, and focus restoration. */
class build_page {
  constructor() {
    this.view = new build_view_state();
  }

  capture() {
    this.view.capture(this.root, this.state, targetPicker);
  }

  render(parent, state) {
    this.state = state;
    const view = this.view.target(state);
    const app = state.app?.split(/[\\/]/).filter(Boolean).pop() || tr('构建', 'Build');
    const action = view.action && build_prerequisites(state, view.action).length ? view.action :
      build_prerequisites(state, 'configure').length ? 'configure' : 'build';
    const readiness = build_problem_details(state, action);
    const workflow = build_workflow(state)+
      '<div class="build-feedback" aria-live="polite">'+readiness+build_last_failure(state)+'</div>';
    const options = build_target_options(state, target_compiler.render(state));
    parent.innerHTML = build_section_layout(app, build_target_form(state, build_target_routes, workflow),flashPanel.render(state),
      options+build_arguments(state)+build_variables(state.buildVariables)+
      build_files(state)+build_command_preview(state));
    this.root = parent.querySelector('[data-build-view]');
    bind_parallel_field(this.root,state,value => send('parallelJobs',value),view.customJobs);
    this.root.onclick = event => this.click(event);
    this.root.onchange = event => {
      if (event.target.id === 'build-launch-choice') return send('selectLaunch',event.target.value);
      if (event.target.dataset.flash) return flashPanel.change(this.root,event.target,state.busy);
      if (event.target.name === 'build-method' && event.target.checked) send('method', event.target.value);
      if (event.target.name === 'sysbuild') send('sysbuild',event.target.checked);
    };
    this.root.oninput = event => {
      if (event.target.dataset.flash==='device') return flashPanel.deviceInput(this.root,event.target,state.busy);
      if (event.target.id !== 'build-arguments') return;
      const summary = event.target.closest('details').querySelector('summary');
      if (event.target.value === (state.argsText ?? '')) {
        studioArgumentDrafts.delete(state.app);
        summary.querySelector('small')?.remove();
      } else {
        studioArgumentDrafts.set(state.app, event.target.value);
        if (!summary.querySelector('small')) summary.insertAdjacentHTML('beforeend', '<small>'+tr('未应用', 'Unapplied')+'</small>');
      }
    };
    const dts = this.root.querySelector('.target-tree-details');
    if (dts) dts.dataset.buildSection = 'devicetree';
    this.view.restore(this.root, state, targetPicker);
  }

  click(event) {
    const action = event.target.closest('[data-act]')?.dataset.act;
    if (!action) return;
    const [group, key] = action.split(':');
    if (action==='build-open:flash' || action==='flash:load') {
      const panel=this.root.querySelector('#build-flash');
      panel.focus({preventScroll:true});
      panel.scrollIntoView({block:'start'});
      const load=panel.querySelector('[data-act="flash:load"]:enabled');
      if (load) {load.disabled=true;send('flashLoad');}
      return;
    }
    if (group==='flash') return flashPanel.action(key);
    if (group === 'build-clear' && this.state.clearScope) return send('clearConfiguration', this.state.clearScope);
    if (group === 'build-run') return this.attempt(key);
    if (group === 'build-fix') return build_recovery(key, this.root);
    if (group === 'build-open') return key === 'kconfig' ? studioView.showKconfig() : start_build_debug(this.root, this.state);
    if (group === 'build-file') return send('file', Number(key));
    if (group === 'build-apply') send('arguments', this.root.querySelector('#build-arguments').value);
  }

  attempt(action) {
    const issues = build_prerequisites(this.state, action);
    if (!issues.length) return send(action);
    const target = this.view.target(this.state);
    target.action = action;
    const feedback = this.root.querySelector('.build-feedback');
    feedback.innerHTML = build_problem_details(this.state, action)+build_last_failure(this.state);
    feedback.querySelector('#build-readiness').focus();
  }
}

