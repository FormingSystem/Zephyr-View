'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {pathToFileURL} = require('node:url');
const {promisify} = require('node:util');

function exercisePython(mount,check,click,action,field,host) {
  const file='C:\\Tools & SDK\\python.exe';
  const choices=[{file,version:'3.12.6'},{file:'/bin/python3',version:'3.11.0'}];
  const python={...host,pythonMinimum:'3.11',pythonChoices:choices,tools:{},overrides:['python'],
    invalidTools:['python'],invalidToolPaths:{python:'C:\\old\\python.exe'},pythonVersion:'3.9.8'};
  const picker=()=>document.querySelector('#python-select');
  const choose=()=>{
    picker().value=file;
    picker().dispatchEvent(new Event('change',{bubbles:true}));
  };
  mount(python);
  const row=field('python');
  check(row.querySelector('.warn').textContent==='Incompatible version · 3.9.8' &&
    row.textContent.includes('Requires Python 3.11 or later.') && row.textContent.includes('C:/old/python.exe') &&
    action('inherit:python') && action('installComponent:python'),'incompatible Python was hidden');
  check(picker().options.length===3 && picker().options[1].textContent==='Python 3.12.6 · C:/Tools & SDK/python.exe',
    'compatible Python choices must include versions and locations');
  row.closest('.panel').style.maxWidth='320px';
  check(picker().getBoundingClientRect().right<=row.getBoundingClientRect().right,'Python picker exceeds narrow row');
  choose();
  check(window.selectionRequests.at(-1).action==='usePython' && window.selectionRequests.at(-1).id===file,
    'Python selection lost the original Windows path');
  for(const restriction of [{busy:true},{trusted:false},{folder:undefined}]){
    mount({...python,...restriction});
    const before=window.selectionRequests.length;
    choose();
    check(picker().disabled && window.selectionRequests.length===before,'restricted Python selection');
  }
  mount({...host,pythonChoices:choices,tools:{python:file},pythonVersion:'3.12.6'});
  check(!field('python').querySelector('.warn') && picker().options.length===2 && picker().options[1].value==='/bin/python3',
    'selected Python should not be offered twice');
  document.documentElement.lang='zh-CN';
  mount({...host,pythonMinimum:'3.11',tools:{}});
  check(!picker() && field('python').textContent.includes('未找到') && field('python').textContent.includes('需要 Python 3.11') &&
    action('installComponent:python').textContent==='安装…','missing interpreter or localized remedy');
  click(action('edit:python'));
  check(window.selectionRequests.at(-1).action==='environment' && window.selectionRequests.at(-1).id==='python',
    'browse Python must open a local file picker');
  document.documentElement.lang='en';
}

function exerciseHostTools(mount,check,click) {
  const action=id=>document.querySelector('#environment [data-act="setup:'+id+'"]');
  const field=name=>action('edit:'+name).closest('.environment-field');
  const host={
    folder:'/project',trusted:true,overrides:['git'],
    hostPrograms:['cmake','ninja','git','dtc','python','west'],
    tools:{cmake:'C:\\tools\\bin\\cmake.exe',ninja:'/opt/bin/ninja',dtc:'/usr/bin/dtc',python:'.venv/bin/python',west:'.venv/bin/west'},
    invalidToolPaths:{git:'C:\\deleted dir\\git.exe'},invalidTools:['git'],
    toolOrigins:{git:'override',cmake:'directory',ninja:'path',dtc:'platform',python:'venv'},
    sdkTools:{dtc:'C:\\Zephyr SDK\\bin\\dtc.exe',ninja:'/opt/bin/ninja'},
    hostDownloads:{git:{version:'2.0',filename:'Git & Tools.exe'},cmake:{filename:'cmake.msi'},
      python:{filename:'python.exe'},winget:{filename:'AppInstaller.msixbundle'}}
  };
  mount(host);
  check(action('group:0').querySelector('small').textContent==='3 / 4','missing override was counted');
  check(field('git').querySelector('.warn')?.textContent==='Path unavailable' &&
    field('git').querySelector('code').textContent==='C:/deleted dir/git.exe' && action('inherit:git'),
    'invalid executable must retain its path and inherit control');
  for(const [tool,source] of Object.entries({git:'Workspace override',cmake:'Tool search directory',
    ninja:'Inherited PATH',dtc:'System location'})){
    check(field(tool).querySelector('.environment-key small').textContent===source,'wrong tool source for '+tool);
  }
  check(!action('downloadComponent:dtc') && action('installComponent:dtc'),'unsupported download offered');
  check(action('sdkHostTools').closest('.ph') && action('useSdkTool:dtc').title==='C:/Zephyr SDK/bin/dtc.exe' &&
    !action('useSdkTool:cmake') && !action('useSdkTool:ninja'),'wrong SDK selection or target path');
  check(action('componentSource:git').querySelector('svg'),'source must be labelled as external');
  const download=action('downloadComponent:git');
  check(download.textContent==='Download…' && download.title.includes('2.0 · Git & Tools.exe'),'download metadata missing');
  check(document.querySelectorAll('[data-act="setup:downloadComponent:winget"]').length===1 &&
    action('downloadComponent:winget').closest('.ph'),'WinGet must be a single optional header action');
  for (const [verb,name] of [['downloadComponent','git'],['downloadComponent','winget'],
    ['installComponent','git'],['componentSource','git'],['sdkHostTools'],['useSdkTool','dtc'],
    ['quickSetup'],['installMissing']]){
    const before=window.selectionRequests.length;
    click(action(name?verb+':'+name:verb));
    const sent=window.selectionRequests.at(-1);
    check(window.selectionRequests.length===before+1 && sent.action===verb && sent.id===name,'incorrect action for '+verb);
  }
  click(action('group:1'));
  check(action('downloadComponent:python') && !action('downloadComponent:winget') && !action('sdkHostTools') &&
    field('python').textContent.includes('Project virtual environment'),'wrong Python environment actions');
  exercisePython(mount,check,click,action,field,host);
  click(action('group:0'));
  for (const restriction of [{busy:true},{trusted:false},{folder:undefined}]) {
    mount({...host,...restriction});
    const before=window.selectionRequests.length;
    for (const id of ['downloadComponent:git','downloadComponent:winget','sdkHostTools','useSdkTool:dtc','quickSetup','installMissing']){
      click(action(id));
      check(action(id).disabled && window.selectionRequests.length===before,'restricted action '+id);
    }
  }
  mount({...host,hostDownloads:{}});
  check(!action('downloadComponent:winget') && !action('downloadComponent:git'),'stale host downloads');
  mount({...host,hostManager:{name:'WinGet',file:'C:\\bin\\winget.exe'},
    toolOrigins:{cmake:'registered',ninja:'systemPath',dtc:'sdk'}});
  const detected=document.querySelector('#environment .host-shortcuts small');
  check(detected.textContent==='WinGet detected' && detected.title==='C:/bin/winget.exe' &&
    !action('downloadComponent:winget'),'installed package manager should show its location');
  check(field('cmake').textContent.includes('Registered installation') && field('ninja').textContent.includes('Updated PATH'),
    'missing system tool origins');
  check(field('dtc').querySelector('.environment-key small').textContent==='Zephyr SDK' && !action('useSdkTool:dtc'),
    'active SDK tool must not offer to switch to itself');
  for (const lang of ['zh-CN','en']){
    document.documentElement.lang=lang;
    mount(host);
    const chinese=lang==='zh-CN';
    check(action('quickSetup').textContent===(chinese?'一键搭建…':'Quick setup…') &&
      action('installMissing').textContent===(chinese?'自定义补齐…':'Choose components…'),'wrong setup language');
    check(action('downloadComponent:winget').textContent===(chinese?'下载 WinGet…':'Download WinGet…') &&
      action('downloadComponent:git').textContent===(chinese?'下载…':'Download…'),'wrong download language');
    check(action('sdkHostTools').textContent===(chinese?'从 SDK 获取…':'From SDK…') &&
      action('useSdkTool:dtc').textContent===(chinese?'使用 SDK 版本…':'Use SDK version…'),'wrong SDK language');
    const row=field('git');
    const panel=row.closest('.panel');
    const buttons=[...panel.querySelectorAll('button')];
    panel.style.maxWidth='320px';
    const bounds=panel.getBoundingClientRect();
    check(bounds.width<=320 && buttons.every(button=>{
      const rect=button.getBoundingClientRect();
      return rect.left>=bounds.left && rect.right<=bounds.right && rect.width>0 && button.scrollWidth<=button.clientWidth;
    }),'narrow host controls clipped in '+lang);
  }
}

function exerciseModules() {
  const check = (condition, message) => { if (!condition) throw Error(message); };
  const list = kind => document.querySelector('[data-module-list="' + kind + '"]');
  const boxes = kind => [...list(kind).querySelectorAll('[data-select]')];
  const panel = kind => list(kind).closest('section');
  const rows = () => list('available').querySelector('.module-page-rows');
  const click = control => { control.focus({preventScroll:true}); control.click(); };
  const toggle = control => {
    click(control);
    const {value, request} = window.selectionRequests.shift();
    const entry = target.moduleRows.find(row => row[0] === value.name);
    entry[4] = value.checked;
    window.dispatchEvent(new MessageEvent('message', {data:{reply:request}}));
    displayModuleState(target);
    return value.name;
  };
  const query = text => {
    const field = document.getElementById('filter');
    field.focus();
    field.value = text;
    field.dispatchEvent(new Event('input', {bubbles:true}));
  };
  const compact = innerHeight < 620;
  // Long branch names exercise the nested scroller without forcing a test-only height.
  const revision = compact ? 'release/' + 'supported-target-'.repeat(13) : 'v1';
  const target = {page:'modules', method:'west', folder:'/project', root:'/project', moduleScope:'west',
    moduleRows:Array.from({length:48}, (_, index) =>
      ['module-' + String(index).padStart(2, '0'), '工作区清单', revision, '已同步', false])};
  try {
    displayModuleState(target);
    check(panel('available').getBoundingClientRect().bottom <= panel('selected').getBoundingClientRect().top,
      'available modules must appear above selected modules');
    click(list('available').querySelector('[data-page-step="1"]'));
    const clickedPage = moduleLists.available.page;
    check(clickedPage === 2, 'next page did not advance');
    const top = panel('available').getBoundingClientRect().top;
    for (let i = 0; i < 2; i++) {
      const before = boxes('available').map(box => box.dataset.select);
      check(before.length >= 2, 'insufficient page size for consecutive clicks');
      if (compact) rows().scrollTop = 24;
      const offset = rows().scrollTop;
      if (compact) check(offset > 0, 'long revisions did not exercise the nested scroller');
      const selected = toggle(boxes('available')[0]);
      check(boxes('selected').some(box => box.dataset.select === selected && box.checked), 'selection missing');
      check(boxes('available')[0].dataset.select === before[1], 'next candidate was skipped');
      check(document.activeElement === boxes('available')[0], 'focus jumped to another list');
      check(panel('available').getBoundingClientRect().top === top, 'candidate panel moved');
      check(rows().scrollTop === offset, 'candidate list lost its scroll position');
      check(moduleLists.available.page === clickedPage, 'selection reset pagination');
    }
    if (compact) click(document.querySelector('[data-module-selected-toggle]'));
    query('module-47');
    check(boxes('available').length === 1 && boxes('available')[0].dataset.select === 'module-47',
      'search did not filter the available list');
    toggle(boxes('selected')[0]);
    check(document.getElementById('filter').value === 'module-47', 'unselecting cleared the search');
    check(boxes('selected').length === 1 && document.activeElement === boxes('selected')[0], 'unselect lost the next row');
    document.documentElement.lang='en';
    displayModuleState({...target, trusted:false});
    query('module-46');
    check(boxes('available')[0].disabled && document.querySelector('[data-act="sync:chosen"]').disabled &&
      !document.getElementById('filter').disabled,'restricted module search must stay usable with editing disabled');
    click(document.querySelector('[data-act="setup:manageTrust"]'));
    check(window.selectionRequests.at(-1).action==='manageTrust','restricted module trust route');
    displayModuleState({...target,root:undefined,moduleScope:'unlinked'});
    click(document.querySelector('[data-act="setup:westOpen"]'));
    check(window.selectionRequests.at(-1).action==='westOpen','missing west must offer verified workspace selection');
    displayModuleState({...target,method:'CMake',moduleScope:'cmake',moduleRows:[]});
    check(document.querySelector('#candidates').textContent.includes('Select a local module directory'),'empty module library guidance');
    query('missing');
    check(document.querySelector('#candidates').textContent.includes('another search term'),'empty search guidance');
    click(document.getElementById('build-context'));
    check(document.querySelector('#dialog-title').textContent==='Build method' &&
      document.querySelector('[data-act="contextchoose:CMake"]').textContent.includes('Direct build'),'build method picker language and meaning');
    document.getElementById('dialog').close();
    const record={status:'recorded',file:'/build/app/zephyr_modules.txt',modules:[{name:'actual_driver',path:'/linked/actual_driver'}]};
    const built={...target,trusted:false,board:'board_a',defaultImage:'app',moduleBuild:record,files:[record.file],
      moduleRows:[['west-alias','工作区清单','v1','版本不同',false,{kind:'workspace'},{configured:true,configuredName:'actual_driver'}]]};
    displayModuleState(built);
    check(list('available').textContent.includes('In current build · actual_driver') && list('available').textContent.includes('Differs from requirement'),'manifest checkout lost build identity or revision status');
    click(document.querySelector('[data-module-view="built"]'));
    check(list('built').textContent.includes('/linked/actual_driver') && !list('built').querySelector('input[type=checkbox]'),'generated membership must use actual path and be read-only');
    check(document.querySelector('.module-build-source').textContent.includes('board_a · app · /build/app/zephyr_modules.txt'),'record target evidence missing');
    click(document.querySelector('[data-act="moduleRecord"]'));
    check(window.selectionRequests.at(-1).action==='file' && window.selectionRequests.at(-1).id===0,'record action targets generated file');
    const search=document.getElementById('module-build-search');
    search.focus();search.value='nothing-matches';search.dispatchEvent(new Event('input',{bubbles:true}));
    displayModuleState(built);
    check(list('built').textContent.includes('No matching configured modules') && document.activeElement.id==='module-build-search','refresh lost the configured-module search');
    displayModuleState({...built,board:'board_b',moduleBuild:{status:'unconfigured',modules:[]},files:[]});
    check(!document.querySelector('[data-act="moduleRecord"]') && !list('built') && document.getElementById('main').textContent.includes('Configure the current target first'),'old image evidence remained after target switch');
    click(document.querySelector('[data-act="page:build"]'));
    check(window.selectionRequests.at(-1).action==='page' && window.selectionRequests.at(-1).id==='build','missing output must open Build');
    const workspace={hostPrograms:['cmake','ninja','git','python','west'],environmentRows:[],overrides:[],variants:[],tools:{},projects:[]};
    const mount=changes=>{document.getElementById('main').innerHTML=setupViews.workspace({...workspace,...changes});};
    mount({});click(document.querySelector('[data-act="setup:folder"]'));
    check(window.selectionRequests.at(-1).action==='folder','empty workspace folder action');
    mount({folder:'/src',trusted:false});click(document.querySelector('[data-act="setup:manageTrust"]'));
    check(window.selectionRequests.at(-1).action==='manageTrust','restricted workspace trust action');
    mount({folder:'/src',trusted:true});
    check(document.querySelector('[data-act="setup:westInit"]').disabled,'west initialization must report missing tools');
    click(document.querySelector('#west-workspace [data-act="setup:edit:git"]'));
    check(window.selectionRequests.at(-1).action==='environment' && window.selectionRequests.at(-1).id==='git','initialization Git remedy');
    mount({folder:'/src',trusted:true,tools:{git:'git',west:'west'}});
    check(!document.querySelector('[data-act="setup:westInit"]').disabled,'west init did not recover after installing tools');
    exerciseHostTools(mount,check,click);
    let enumerations=0;
    const variants={*[Symbol.iterator](){enumerations++;yield 'armclang';yield 'host/llvm';}};
    mount({folder:'/src',trusted:true,variants});
    check(enumerations===0,'host tools should not enumerate compiler variants');
    click(document.querySelector('[data-act="setup:group:2"]'));
    check(enumerations===1 && document.querySelector('#variant-select').options.length===3,'build the variant selector once');
    const vendor={folder:'/src',trusted:true,variants,overrides:['IAR_TOOLCHAIN_PATH'],environmentRows:[
      {name:'ZEPHYR_TOOLCHAIN_VARIANT',value:'armclang'},
      {name:'ARMCLANG_TOOLCHAIN_PATH',toolchainDirectory:'active'},
      {name:'IAR_TOOLCHAIN_PATH',toolchainDirectory:'saved',source:'override',value:'D:\\old SDK'},
      {name:'TOOLCHAIN_ROOT'}]};
    mount(vendor);
    const action=id=>document.querySelector('[data-act="setup:'+id+'"]');
    check(document.getElementById('variant-select').value==='armclang','variant selection lost');
    const selector=document.getElementById('variant-select');
    const variantField=selector.closest('.environment-field');
    check(!variantField.querySelector('code') && variantField.querySelector('.environment-hint'),'avoid repeating the selected variant');
    check(action('path:ARMCLANG_TOOLCHAIN_PATH').parentElement===action('edit:ARMCLANG_TOOLCHAIN_PATH').parentElement,'keep directory actions together');
    mount({...vendor,environmentRows:[{name:'ZEPHYR_TOOLCHAIN_VARIANT',cached:'iar'}]});
    const auto=document.getElementById('variant-select');
    check(auto.value==='' && auto.closest('.environment-field').querySelector('code').textContent==='iar','automatic selection still shows the distinct build cache');
    mount(vendor);
    click(action('path:ARMCLANG_TOOLCHAIN_PATH'));
    const request=window.selectionRequests.at(-1);
    check(request.action==='environment' && request.id.typed && request.id.name==='ARMCLANG_TOOLCHAIN_PATH','typed compiler directory');
    click(action('edit:TOOLCHAIN_ROOT'));
    check(window.selectionRequests.at(-1).id==='TOOLCHAIN_ROOT','integration root picker');
    const restore=action('inherit:IAR_TOOLCHAIN_PATH');
    click(restore.closest('details').querySelector('summary'));
    check(restore.closest('details').textContent.includes('D:/old SDK'),'previous vendor path display');
    click(restore);
    check(window.selectionRequests.at(-1).action==='inherit','inactive directory must remain resettable');
    mount({...vendor,trusted:false});
    check(action('path:ARMCLANG_TOOLCHAIN_PATH').disabled && action('edit:TOOLCHAIN_ROOT').disabled,'trust required');
    parent.postMessage({height:innerHeight, result:'passed'}, '*');
  } catch (error) { parent.postMessage({height:innerHeight, result:error.message}, '*'); }
}

const chrome = process.env.ZEPHYR_TEST_CHROME;
test('module selection keeps the available list above the selection and preserves the browsing position',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to run the renderer'}, async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'zephyr-module-layout-'));
    t.after(() => fs.rm(temp, {recursive:true, force:true, maxRetries:5, retryDelay:100}));
    const media = path.resolve(__dirname, '../extension/media');
    const asset = name => pathToFileURL(path.join(media, name)).href;
    const template = await fs.readFile(path.join(media, 'design/index.html'), 'utf8');
    const scripts = ['design/fuzzy', 'design/pathDisplay', 'design/appearance', 'design/build-context',
      'design/module-identification', 'design/module-pagination', 'design/module-lists', 'design/module-sources',
      'design/toolchain-controls', 'discoveryDiagnostics', 'nativeModules','setupViews'];
    const host = 'window.selectionRequests=[];window.acquireVsCodeApi=()=>({getState:()=>({}),postMessage:m=>window.selectionRequests.push(m)});';
    const view = template.replace(/href="([^"]+)\.css"/g, (_, name) => 'href="' + asset('design/' + name + '.css') + '"')
      .replace(/<script src=[\s\S]*<\/body>/, '<link rel="stylesheet" href="' + asset('workbench.css') + '"><script>' + host + '</script>' +
        scripts.map(name => '<script src="' + asset(name + '.js') + '"></script>').join('') +
        '<script>'+exercisePython.toString()+exerciseHostTools.toString()+';(' + exerciseModules.toString() + ')()</script></body>');
    await fs.writeFile(path.join(temp, 'view.html'), view);
    const runner = path.join(temp, 'index.html');
    const heights = [560, 800];
    await fs.writeFile(runner, '<!doctype html><pre id="result"></pre><script>const reports={};onmessage=e=>{' +
      'reports[e.data.height]=e.data.result;result.textContent=JSON.stringify(reports)}</script>' +
      heights.map(h => '<iframe width="1280" height="' + h + '" src="view.html"></iframe>').join(''));
    const {stdout} = await promisify(execFile)(chrome, ['--headless', '--disable-gpu', '--no-first-run', '--disable-extensions',
      '--window-size=1920,1080', '--user-data-dir=' + path.join(temp, 'profile'), '--virtual-time-budget=3000', '--dump-dom',
      pathToFileURL(runner).href], {windowsHide:true,timeout:30000});
    assert.deepEqual(JSON.parse(stdout.match(/<pre id="result">(.*?)<\/pre>/)[1]), {560:'passed', 800:'passed'});
  });
