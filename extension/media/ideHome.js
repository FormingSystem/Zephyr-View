'use strict';

function home_sources(files) {
  const chips = files.map(({id,label}) => '<button type="button" class="home-source" data-home="openSourceFile" data-id="'+esc(id)+'">'+
    ico('file')+esc(label)+'</button>');
  return '<section class="home-files"><div class="home-section-title"><h2>'+tr('应用源码','Application source')+'</h2>'+
    '<button type="button" data-home="openSource">'+tr('浏览…','Browse…')+'</button></div>'+
    (chips.length ? '<div class="home-file-list">'+chips.join('')+'</div>' :
      '<p>'+tr('在应用目录中浏览源文件。','Browse the application folder to open a source file.')+'</p>')+'</section>';
}

// The home page owns project entry points. Each destination owns its full editing surface.
function project_home(parent, project, files, activate) {
  const t = tr;
  const root = document.createElement('section');
  root.id = 'ide-home';
  const project_name = project.folders.find(item => item.id === project.folder)?.label;
  const routes = [
    ['goBuild','build',t('构建目标','Build target'),t('应用、开发板、编译器与烧写','Application, board, compiler and flashing')],
    ['goConfiguration','graph',t('工程配置图','Configuration map'),t('Kconfig、设备树与配置草稿','Kconfig, devicetree and configuration drafts')],
    ['studio','play',t('编程工作室','Programming Studio'),t('C/C++ 程序结构、信号流与 UML','C/C++ structure, signal flow and UML')]
  ];
  const row = ([action,icon,label,detail]) => '<button type="button" class="home-route" data-home="'+action+'">'+
    ico(icon)+'<span><strong>'+label+'</strong><small>'+detail+'</small></span><span class="route-arrow" aria-hidden="true">›</span></button>';
  const primary = (action,label,icon) => '<button type="button" class="primary" data-home="'+action+'">'+ico(icon)+label+'</button>';
  const intro = project_name || t('工程工作台','Project workbench');
  const target = [project.app,project.board,project.method].filter(Boolean).map(esc).join(' · ');
  root.innerHTML = '<div class="home-heading"><h1>'+esc(intro)+'</h1>'+
    (project.folder ? '<p>'+target+'</p></div>'+
      home_sources(files)+'<div class="home-routes">'+routes.map(row).join('')+'</div>'+
      '<div class="home-setup"><button type="button" data-home="goWorkspace">'+ico('tools')+t('工作区环境','Workspace setup')+
      '</button><button type="button" data-home="goModules">'+ico('modules')+t('模块管理','Modules')+'</button></div>' :
      '<p>'+t('打开应用或工作区目录，开始配置 Zephyr 工程。','Open an application or workspace folder to configure your Zephyr project.')+
      '</p></div>'+primary('openFolder',t('打开工程文件夹…','Open project folder…'),'folder')+
      '<div class="home-routes">'+row(['guide','file',t('入门指南','Getting started'),t('从示例开始配置第一个工程','Set up a first project with the examples')])+'</div>');
  const focused = parent.contains(document.activeElement) && document.activeElement.dataset;
  root.onclick = event => {
    const target = event.target.closest('button')?.dataset;
    if (target?.home) activate(target.home, project.folder, target.id);
  };
  parent.replaceChildren(root);
  if (focused) Array.from(root.querySelectorAll('[data-home]')).find(button =>
    button.dataset.home === focused.home && button.dataset.id === focused.id)?.focus({preventScroll:true});
}
