'use strict';

const demo_build_view = new build_view_state();
const demo_argument_drafts = new Map();
let last_demo_target;

function demo_build_target() {
  const hostCount = navigator.hardwareConcurrency || 1;
  const custom = model.parallelJobs?.[model.activeWs || appKey()];
  return {folder:model.activeWs || appKey(), app:appKey(), board:model.board,projectBoard:model.projectBoard,
    system:model.system,configured:model.configured,
    build:dir(), method:model.method, trusted:true, parallelism:{hostCount, custom,
      automatic:hostCount, jobs:custom ?? hostCount, source:'host'}};
}

function demo_invocation(target, inputs) {
  const west = target.method === 'west';
  const configure = west ? ['build', '--cmake-only', '-d', target.build, target.app] :
    ['-S', target.system ? '<ZEPHYR_BASE>/share/sysbuild' : target.app, '-B', target.build];
  if (!target.projectBoard) configure.push(...(west ? ['-b',target.board] : ['-DBOARD='+target.board]));
  if (west && target.system) configure.push('--sysbuild');
  if (!west && inputs.generator) configure.push('-G', inputs.generator);
  if (west && (inputs.definitions.length || target.system)) configure.push('--');
  if (target.system) configure.push('-DAPP_DIR:PATH='+target.app);
  configure.push(...inputs.definitions.map(definition => definition.argument));
  const count = String(target.parallelism.jobs);
  const build = west ? ['build', '-d', target.build, '-o=-j'+count] : ['--build', target.build, '--parallel', count];
  return {...target, plan:{executable:west ? 'west' : 'cmake', configure, build}};
}

function demo_build_problems(requirements, action) {
  const issues = requirements[action];
  if (!issues.length) return '';
  const rows = issues.map(issue => {
    const can_fix = issue.action !== 'configure' || !requirements.configure.length;
    return '<li>'+esc(issue.message)+(can_fix ? b(issue.label, issue.action, 'plain') : '')+'</li>';
  });
  const title = action === 'configure' ? '配置前需要处理' : '构建前需要处理';
  return '<div class="build-feedback"><section aria-labelledby="build-readiness"><h3 id="build-readiness" tabindex="-1">'+
    title+' ('+issues.length+')</h3><ul>'+rows.join('')+'</ul></section></div>';
}

function demo_build_actions(requirements) {
  const counts = requirements.configure.length ? '配置缺项 ('+requirements.configure.length+')' : configure_ready_label(model);
  const status = counts+' · '+(requirements.build.length ? '构建缺项 ('+requirements.build.length+')' : '可构建');
  const buttons = b('配置','configure',requirements.build.length ? 'primary' : '')+
    b('构建','build',requirements.build.length ? '' : 'primary')+b('配置 Kconfig','node:kconfig','plain')+
    b('固件烧写','showFlash','plain')+b('启动调试…','side:start','plain');
  return build_action_bar(buttons, status);
}

function demo_file_sections() {
  const inputs = file('prj.conf', '软件配置 · CONF_FILE', 'node:kconfig', '编辑');
  const outputs = model.configured ? file('.config', 'Kconfig 合并结果', 'result:.config')+
    (model.built ? file('zephyr.elf', '可执行映像', 'result:zephyr.elf') : '') : '<p>完成配置后可查看 .config。</p>';
  return build_disclosure('inputs', '应用配置文件', inputs, '1')+
    build_disclosure('outputs', '构建产物', outputs, String(model.configured ? 1+Number(model.built) : 0));
}

function buildPage() {
  const state = demo_build_target();
  const plan = exampleBuildInputs();
  const requirements = buildRequirements(plan);
  const routes = kind => ({search:kind==='build'?'projdir':kind, browse:'pathbrowse:'+kind, path:'pathtype:'+kind});
  const tools=demo_environment_state();
  const board_roots=plan.inputs.get('BOARD_ROOT');
  if(board_roots)tools.buildVariables={rows:[{name:'BOARD_ROOT',planned:{source:'-D',value:board_roots.value}}]};
  const options = build_target_options({...tools,...state,configurationFiles:demo_input_groups()}, demo_compiler.render(tools));
  const action=demo_build_view.target(state).action;
  const workflow = demo_build_actions(requirements)+demo_build_problems(requirements,
    action && requirements[action].length ? action : requirements.configure.length ? 'configure' : 'build');
  const args = demo_argument_drafts.get(exampleAppId()) ?? exampleArguments();
  const inspections = options+
    build_argument_form(args, false, demo_argument_drafts.has(exampleAppId()))+
    exampleBuildVariables(plan)+demo_file_sections()+build_command_preview(demo_invocation(state, plan));
  const operations = flashPanel.render({...state,flash:demoFlashModel(),flashLoaded:true})+projectActions();
  return build_section_layout(model.app, build_target_form(state, routes, workflow), operations, inspections);
}

function capture_demo_build() {
  demo_build_view.capture(document.querySelector('[data-build-view]'),last_demo_target,designPicker);
}

function restore_demo_build() {
  const root = document.querySelector('[data-build-view]');
  if (!root) return;
  last_demo_target = demo_build_target();
  bind_parallel_field(root,last_demo_target,value => {
    model.parallelJobs ??= {};
    if (value) model.parallelJobs[last_demo_target.folder] = Number(value);
    else delete model.parallelJobs[last_demo_target.folder];
    commitDemo();
  },demo_build_view.target(last_demo_target).customJobs);
  const dts = root.querySelector('.target-tree-details');
  if (dts) dts.dataset.buildSection = 'devicetree';
  demo_build_view.restore(root,last_demo_target,designPicker);
}

function apply_demo_arguments() {
  const field = $('#build-arguments');
  field.setCustomValidity('');
  try {userExampleDefinitions(field.value);}
  catch (error) {field.setCustomValidity(error.message);field.reportValidity();return;}
  (model.argumentsByApplication ??= {})[exampleAppId()] = field.value;
  demo_argument_drafts.delete(exampleAppId());
  invalidate();
  commitDemo();
}

document.addEventListener('input', event => {
  if (event.target.dataset.flash==='device') flashPanel.deviceInput($('#main'),event.target,false);
  if (event.target.id === 'build-arguments') demo_argument_drafts.set(exampleAppId(), event.target.value);
});
document.addEventListener('change', event => {
  if (event.target.dataset.flash) flashPanel.change($('#main'),event.target,false);
  if (event.target.name === 'build-method' && event.target.checked) handle('method:'+event.target.value);
  if (event.target.name === 'sysbuild') {model.system=event.target.checked;invalidate();commitDemo();}
});

