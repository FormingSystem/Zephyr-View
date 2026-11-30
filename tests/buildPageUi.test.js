'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {pathToFileURL} = require('node:url');
const {promisify} = require('node:util');

function exercisePickerRefresh(refresh,check,get) {
  let request;
  targetPicker = createTargetPicker({load:(_kind,id)=>{request=id;}});
  const results = () => targetPicker.results({picker:request,items:['kit/cpu','kit/companion']});
  targetPicker.show('board',get('[data-act="target:search:board"]'));
  results();
  const search = get('.picker-bar input');
  search.value = 'kit';
  search.dispatchEvent(new Event('input',{bubbles:true}));
  search.setSelectionRange(1,2);
  refresh();
  results();
  check(document.activeElement === get('.picker-bar input') && document.activeElement.selectionStart===1 &&
    document.activeElement.selectionEnd===2, 'refresh lost the board search selection');
  get('.picker-results button:last-child').focus();
  refresh();
  results();
  check(document.activeElement.title==='kit/companion', 'refresh lost the focused board result');
  get('[data-build-section="arguments"]').open=true;
  get('#build-arguments').focus();
  refresh();
  results();
  check(document.activeElement===get('#build-arguments') && get('.picker-bar input').value==='kit',
    'an open picker took focus away from the CMake editor');
  get('header button').focus();
  refresh();
  results();
  check(document.activeElement===get('header button'), 'refresh stole focus from navigation');
}

function exerciseBuild() {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const get = selector => document.querySelector(selector);
  const section = key => get('[data-build-section="'+key+'"]');
  const target = {folder:'/src', app:'/src/app', build:'/src/out', board:'kit/cpu', trusted:true, method:'CMake',
    parallelism:{hostCount:8, automatic:8, jobs:8}, readiness:{configure:['files-kconfig'], build:['parallelJobs']},
    launch:{choices:[{id:'1',label:'Firmware '.repeat(24)}, {id:'2',label:'Bootloader'}]},
    compilerChoices:{scope:'project',options:[],configured:'/sdk/bin/arm-zephyr-eabi-gcc'},
    configurationFiles:{kconfig:{files:['/src/app/prj.conf'], candidates:[], missing:[],source:'automatic'}}};
  try {
    const destinations=[...document.querySelectorAll('header nav button')];
    check(destinations.map(b=>b.dataset.page).join(',')==='workspace,configuration,modules,build,threads','workbench destinations');
    for (const button of destinations) {
      const r=button.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      check(r.left>=0 && r.right<=innerWidth && button.contains(hit),'unreachable '+button.textContent);
      button.click();
      const expected=button.dataset.page==='threads'?{action:'visualProgram'}:{action:'page',id:button.dataset.page};
      check(JSON.stringify(commands.at(-1))===JSON.stringify(expected),'routing '+button.textContent);
    }
    commands.length=0;
    target.environmentCacheStatus='current';
    const page = new build_page();
    const refresh = () => {page.capture(); targetPicker?.close(); page.render(get('main'), target);};
    refresh();
    const build = get('[data-act="build-run:build"]');
    check(build.getBoundingClientRect().bottom < innerHeight, 'primary action is below the fold');
    check(!section('compiler').open && section('compiler').querySelector('summary').textContent.includes('arm-zephyr-eabi-gcc'), 'compiler summary');
    check(!section('config-files').open && section('config-files').querySelector('summary').textContent.includes('prj.conf'), 'detected configuration summary');
    check(document.documentElement.scrollWidth <= innerWidth, 'launch choice causes horizontal overflow');
    const openFlash=get('[data-act="build-open:flash"]');
    check(openFlash.checkVisibility() && openFlash.getBoundingClientRect().bottom<innerHeight && !openFlash.closest('details'),'flash workflow is directly visible');
    check(commands.length===0,'opening the build page accessed hardware or loaded a flash plan');
    openFlash.click();openFlash.click();
    check(commands.length===1 && commands[0].action==='flashLoad' && document.activeElement===get('#build-flash'),'opening the flash panel only loads runner metadata once');
    target.flashLoaded=true;
    target.flash={id:'current-target',root:'/src/out',order:['app'],west:'west',caps:{pyocd:{device:true}},
      images:[{name:'app',dir:'/src/out',board:'kit',runners:['pyocd'],defaultRunner:'pyocd',deviceIds:{},files:[{file:'app.elf'}]}]};
    refresh();
    const scan=get('[data-act="flash:scan"]'),run=get('[data-act="flash:run"]');
    check(scan.checkVisibility() && run.checkVisibility() && !run.closest('details') && !run.disabled && commands.length===1,'ready actions are visible and wait for input');
    scan.click();
    check(commands.length===2 && commands[1].action==='flashAction' && commands[1].id.op==='scan','explicit probe scan');
    run.click();
    check(commands.length===3 && commands[2].id.op==='run' && commands[2].id.id==='current-target','explicit write dispatch targets the selected build');
    window.scrollTo(0,0);
    get('[data-act="build-run:build"]').click();
    get('[data-act="build-fix:parallelJobs"]').click();
    const jobs = get('#build-parallel-jobs');
    check(section('options').open && document.activeElement === jobs, 'parallelism remedy stays hidden');
    jobs.value = 'custom';
    jobs.dispatchEvent(new Event('change',{bubbles:true}));
    get('#build-custom-jobs').value = '3';
    refresh();
    check(section('options').open && document.activeElement === get('#build-custom-jobs') &&
      get('#build-custom-jobs').value === '3', 'refresh lost custom jobs, focus or disclosure');
    get('[data-act="build-run:configure"]').click();
    get('[data-act="build-fix:files-kconfig"]').click();
    check(section('config-files').open && document.activeElement.dataset.inputAction === 'list', 'file remedy stayed hidden');
    check(!section('compiler').open, 'an unrelated section opened');
    refresh();
    check(section('config-files').open && document.activeElement.dataset.inputKind === 'kconfig', 'refresh lost input focus');
    exercisePickerRefresh(refresh,check,get);
    parent.postMessage({width:innerWidth,ok:true},'*');
  } catch (error) {parent.postMessage({width:innerWidth,error:error.message},'*');}
}

const chrome = process.env.ZEPHYR_TEST_CHROME;
test('build actions stay visible and remedies reveal the affected control across target refreshes',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to run the renderer'}, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-build-page-'));
    t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
    const asset = name => pathToFileURL(path.resolve(__dirname,'../extension/media',name)).href;
    const styles = ['design/workbench.css','design/appearance.css','design/build-panel.css','workbench.css'];
    const scripts = ['design/fuzzy','design/pathDisplay','design/build-context','design/configuration-inputs','design/build-panel',
      'design/toolchain-controls','flashPlan','flashPanel','buildControls','buildLaunch','build_page','workbench'];
    const head = styles.map(file => '<link rel="stylesheet" href="'+asset(file)+'">').join('');
    const body = scripts.map(file => '<script src="'+asset(file+'.js')+'"></script>').join('');
    const template=await fs.readFile(path.resolve(__dirname,'../extension/media/design/index.html'),'utf8');
    const header=template.match(/<header>[\s\S]*?<\/header>/)[0].replace(/<button id="sidebar-toggle"[\s\S]*?<\/button>/,'');
    await fs.writeFile(path.join(dir,'view.html'),'<!doctype html><html lang="en"><meta charset="utf-8">'+head+
      header+'<main id="main" class="native-grid"></main>'+
      '<script>const commands=[],host={postMessage:m=>commands.push(m)},send=(action,id)=>commands.push({action,id});</script>'+body+
      '<script>const studioArgumentDrafts=new Map();let targetPicker;'+exercisePickerRefresh.toString()+';('+exerciseBuild.toString()+')();</script></html>');
    const runner = path.join(dir,'index.html');
    const widths = [360,612,1440];
    await fs.writeFile(runner,'<!doctype html><pre id="reports"></pre><script>const results=[];'+
      'onmessage=e=>{results.push(e.data);reports.textContent=JSON.stringify(results)}</script>'+
      widths.map(width=>'<iframe width="'+width+'" height="594" src="view.html"></iframe>').join(''));
    const {stdout} = await promisify(execFile)(chrome,['--headless','--disable-gpu','--disable-extensions','--no-first-run',
      '--user-data-dir='+path.join(dir,'profile'),'--window-size=1920,1080','--virtual-time-budget=3000','--dump-dom',
      pathToFileURL(runner).href],{timeout:30000,windowsHide:true,maxBuffer:1024*1024});
    const reports = JSON.parse(stdout.match(/<pre id="reports">([^<]*)<\/pre>/)?.[1] || '[]');
    for (const width of widths) assert.deepEqual(reports.find(report => report.width===width),{width,ok:true});
  });
