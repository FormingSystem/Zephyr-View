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
  const results = () => targetPicker.results({picker:commands.at(-1).id.request,items:['kit/cpu','kit/companion']});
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
  targetPicker.close();
}

function exerciseCompilers(refresh,check,get,target) {
  const search='[data-act="target:search:compiler"]';
  const dropdown='[data-compiler-options]';
  const field='.picker-bar input';
  const results='.picker-results button';
  const apply='[data-apply-compiler]';
  const before=commands.length;
  check(!get(search),'small catalog needs no search control');
  target.compilerChoices.options=Array.from({length:512},(_,index)=>({
    id:'sdk:'+index,label:'LLVM · Clang',variant:'zephyr/llvm',path:'D:\\SDKs\\release-'+index+'\\bin\\clang.exe'
  }));
  refresh();
  check(get(dropdown).length===1,'no bulk option construction in a folded panel');
  get('[data-build-section="compiler"] summary').click();
  get(search).click();
  check(document.querySelectorAll(results).length===12 && document.activeElement===get(field),'show only first compiler choices');
  check(document.documentElement.scrollWidth<=innerWidth,'compiler search overflow');
  const filter=value=>{
    get(field).value=value;
    get(field).dispatchEvent(new Event('input',{bubbles:true}));
  };
  filter('absent');
  check(!get(results) && get(apply).disabled,'no automatic change with no matches');
  filter('LLVM release-472\\bin');
  check(document.querySelectorAll(results).length===1 && get(results).title.endsWith('472/bin/clang.exe'),'match path and family');
  get(results).focus();
  refresh();
  check(document.activeElement===get(results) && get(field).value.includes('472'),'keep the focused result through refresh');
  get(results).click();
  check(!get(field) && get(dropdown).value==='sdk:472' && !get(apply).disabled,'stage choice only');
  check(get(dropdown).length===2 && get('[data-compiler-path]').textContent.includes('release-472'),'stage with exact path');
  get(search).click();
  check(get(results).getAttribute('aria-current')==='true' && get(results).title.includes('472'),'current draft first');
  get(field).dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  check(!get(field) && get(dropdown).value==='sdk:472' && document.activeElement===get(search),'cancel preserves draft');
  get(dropdown).focus();
  check(get(dropdown).length===513 && get(dropdown).value==='sdk:472','native list expands with selected option');
  check(commands.length===before,'no implicit compiler writes or discovery on search');
  get(apply).click();
  check(commands.length===before+1 && commands.at(-1).action==='compiler' && commands.at(-1).id==='sdk:472' &&
    commands.at(-1).scope==='project','apply exact target and compiler');
  target.compilerChoices.options=[];
  refresh();
  check(!get(search) && get(dropdown).value==='auto','discard a vanished candidate');
}

function exerciseReadiness(check,get,base) {
  const show = changes => new build_page().render(get('main'), {...base,flash:undefined,flashLoaded:false,...changes});
  const hit = (selector,action,id) => {
    const control=get(selector), count=commands.length;
    check(control?.checkVisibility() && !control.disabled, 'unavailable remedy '+selector);
    control.click();
    check(commands.length===count+1 && commands.at(-1).action===action && commands.at(-1).id===id, 'wrong route '+selector);
  };
  const readiness={configure:['west','ninja','workspace','manifest'],build:['west','ninja','workspace','manifest','configureFirst']};
  show({clearScope:'alpha',readiness});
  check(get('[data-act="build-run:configure"]').nextElementSibling===get('[data-act="build-clear"]'), 'reset belongs beside Configure');
  hit('[data-act="build-clear"]','clearConfiguration','alpha');
  show({method:'west',manifest:'/src/west.yml',readiness});
  check(get('[data-act="build-clear"]').disabled, 'reset requires a verified generated configuration');
  const labels=()=>[...document.querySelectorAll('.target-label')].map(el=>el.textContent);
  check(labels().includes('Application') && labels().includes('Build directory · -d'),'west uses positional app and -d');
  check(!get('#build-readiness').closest('details') && get('#build-readiness').textContent.startsWith('Before configuring'),'initial configure issues hidden');
  hit('[data-act="build-fix:workspace"]','westOpen');
  hit('[data-act="build-fix:manifest"]','westRepair');
  hit('[data-act="build-fix:manifestFile"]','manifest');
  hit('[data-act="build-fix:ninja"]','environment','ninja');
  show({system:true,readiness,buildVariables:{rows:[{name:'CMAKE_MAKE_PROGRAM',planned:{source:'-D',value:'/bad/ninja'}}]}});
  check(labels().includes('Application · -DAPP_DIR') && labels().includes('Build directory · -B'),'sysbuild application flag');
  get('[data-act="build-fix:arguments"]').click();
  check(document.activeElement.id==='build-arguments','explicit make program remedy must reveal definitions');
  show({readiness,buildVariables:{rows:[{name:'CMAKE_MAKE_PROGRAM',configured:{value:'/bad/ninja'}}]}});
  check(get('[data-act="build-fix:directory"]').checkVisibility() && !get('[data-act="build-fix:ninja"]'),'stale CMake cache cannot be repaired by setting PATH');
  show({readiness:{configure:[],build:['parallelJobs']}});
  check(labels().includes('Application · -S') && get('[data-act="build-run:build"]').classList.contains('primary'),'build-only issue should not prompt reconfiguration');
  show({environmentCacheStatus:'absent',readiness:{configure:[],build:['configureFirst']}});
  check(get('.build-workflow [role="status"]').textContent.includes('Ready to configure'),'known board missing ready state');
  hit('#build-flash [data-act="build-run:configure"]','configure');
  show({board:'',projectBoard:true,readiness:{configure:[],build:['configureFirst']}});
  const status = get('.build-workflow [role="status"]').textContent;
  check(status.includes('Project BOARD unconfirmed') && !status.includes('Ready to configure'),'unknown project board presented as confirmed');
  check(get('[data-act="target:search:board"]').checkVisibility(),'unknown project board has no picker');
  hit('[data-act="build-run:configure"]','configure');
  show({lastFailure:{action:'configure',method:'CMake',code:1,lldCrash:true},argsText:'APP=demo'});
  const flags=get('#build-arguments').value;
  check(get('.build-lld-hint code').textContent==='CMAKE_EXE_LINKER_FLAGS_INIT=-Wl,--threads=1','show optional LLVM workaround');
  get('.build-lld-hint button').click();
  check(document.activeElement.id==='build-arguments' && document.activeElement.value===flags,'review without rewriting arguments');
  show({flashLoaded:true,readiness:{configure:[],build:[]},lastFailure:{action:'build',method:'CMake',code:1}});
  check(!get('.build-lld-hint'),'no linker hint for unrelated failures');
  hit('#build-flash [data-act="build-fix:terminal"]','showTerminal');
  hit('#build-flash [data-act="build-run:build"]','build');
  const compilerKey='CMAKE_CXX_COMPILER';
  const args=compilerKey+'=/old\nOTHER=1\n  -D'+compilerKey+':FILEPATH=/other/clang++\nEND=1';
  show({readiness:{configure:['compilerDirectory'],build:['compilerDirectory']},argsText:args,
    compilerChoices:{scope:'app',options:[],changedCompilers:[compilerKey]}});
  const review=get('.build-feedback [data-act="build-fix:definition-'+compilerKey+'"]');
  check(review.checkVisibility() && review.textContent.includes(compilerKey),'show which compiler changed');
  review.click();
  check(document.activeElement.id==='build-arguments' && document.activeElement.value===args,'inspect unchanged compiler definitions');
  const field=document.activeElement;
  check(field.value.slice(field.selectionStart,field.selectionEnd)==='/other/clang++','select only last value');
  field.value=compilerKey+'=/unapplied path';
  review.click();
  check(field.value.slice(field.selectionStart,field.selectionEnd)==='/unapplied path','review the current draft');
  check(document.documentElement.scrollWidth<=innerWidth,'language remedy fits the viewport');
  show({trusted:false});hit('#build-flash [data-act="build-fix:trust"]','manageTrust');
  show({folder:undefined});hit('#build-flash [data-act="build-fix:folder"]','folder');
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
    const progress = get('main .workbench-loading progress'), retry = get('main button');
    check(progress?.checkVisibility() && retry.hidden && commands.at(-1)?.action==='ready','initial workbench progress');
    const deliver=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    deliver({targetProgress:'tools',destination:'build',version:1});
    check(get('main .workbench-loading').textContent==='Build · Looking for build tools…','report active phase');
    window.dispatchEvent(new MessageEvent('message',{data:{targetLoadFailed:true}}));
    check(!progress.checkVisibility() && retry.checkVisibility(),'failed discovery offers a retry');
    retry.click();
    check(progress.checkVisibility() && retry.hidden && commands.at(-1)?.action==='refresh','retry restores progress');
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
    exerciseCompilers(refresh,check,get,target);
    exerciseReadiness(check,get,target);
    const name='ARMCLANG_TOOLCHAIN_PATH';
    const row={name,planned:{value:'/src/vendor',source:'env'},configured:{value:'/src/old',source:name},matches:false};
    target.compilerChoices={scope:'project',options:[],variant:'armclang',directoryKey:name};
    target.buildVariables={status:'current',rows:[row]};
    refresh();
    section('compiler').open=true;
    const pathButton=get('[data-act="setup:path:'+name+'"]');
    check(pathButton.checkVisibility() && document.documentElement.scrollWidth<=innerWidth,'vendor controls fit');
    pathButton.click();
    check(commands.at(-1).action==='environment' && commands.at(-1).id.typed && commands.at(-1).id.name===name,'edit vendor path');
    row.planned.source='-D';
    refresh();
    section('compiler').querySelector('[data-act="build-fix:definition-'+name+'"]').click();
    check(document.activeElement.id==='build-arguments','vendor definition jumps to arguments');
    deliver({...target,version:2,page:'build'});
    const currentBody=get('main').firstElementChild;
    deliver({targetProgress:'tools',destination:'workspace',version:2});
    check(!get('.workbench-refresh'),'late progress should not replace a completed page');
    deliver({targetProgress:'manifest',destination:'configuration',version:3});
    check(get('.workbench-refresh progress')?.checkVisibility() && get('.workbench-refresh').textContent.includes('Project configuration'),'display progress on switch');
    check(get('main').firstElementChild===currentBody && document.documentElement.scrollWidth<=innerWidth,'preserve the current view without overflow');
    deliver({targetLoadFailed:true,destination:'configuration',version:3});
    check(retry.checkVisibility() && retry.textContent.includes('Project configuration'),'failed refresh offers a named retry');
    retry.click();
    check(commands.at(-1).action==='refresh' && progress.checkVisibility(),'retry a page switch');
    deliver({...target,version:4,page:'build'});
    check(!get('.workbench-refresh'),'remove status once updated');
    // Simulate a taller diagnostics panel on the return trip. Restoring the
    // old pixel offset alone would hide the environment section.
    const workspace=setupViews.workspace;
    setupViews.workspace=s=>'<div style="height:'+s.extra+'px"></div><div id="environment" style="height:1100px"></div>';
    globalThis.probeControls={enter(){}};
    const visit=(page,extra)=>deliver({...target,page,version:5,...extra});
    section('arguments').open=true;
    window.scrollTo(0,document.body.scrollHeight);
    const saved=window.scrollY;
    check(saved>0,'long build view scrolls');
    visit('workspace',{extra:440});
    check(window.scrollY===0,'first workspace visit starts at top');
    window.scrollTo(0,465);
    const offset=get('#environment').getBoundingClientRect().top;
    visit('build');
    check(section('arguments').open && Math.abs(window.scrollY-saved)<=1,'restore build section after workspace');
    visit('workspace',{extra:645});
    check(Math.abs(get('#environment').getBoundingClientRect().top-offset)<=1,'restore the visible workspace section');
    visit('build',{app:'/src/other'});
    check(window.scrollY===0 && !section('arguments').open,'fresh app has a separate reading position');
    visit('build');
    check(Math.abs(window.scrollY-saved)<=1,'restore original build independently of new target');
    visit('workspace',{folder:'/other',extra:500});
    check(window.scrollY===0,'do not share position with a different folder');
    setupViews.workspace=workspace;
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
      'design/toolchain-controls','targetPicker','flashPlan','flashPanel','setupViews','buildControls','buildLaunch','build_page','workbench'];
    const head = styles.map(file => '<link rel="stylesheet" href="'+asset(file)+'">').join('');
    const body = scripts.map(file => '<script src="'+asset(file+'.js')+'"></script>').join('');
    const template=await fs.readFile(path.resolve(__dirname,'../extension/media/design/index.html'),'utf8');
    const header=template.match(/<header>[\s\S]*?<\/header>/)[0].replace(/<button id="sidebar-toggle"[\s\S]*?<\/button>/,'');
    await fs.writeFile(path.join(dir,'view.html'),'<!doctype html><html lang="en"><meta charset="utf-8">'+head+
      header+'<main id="main" class="native-grid"></main>'+
      '<script>const live={version:1},discovery_diagnostics=()=>"",commands=[],host={postMessage:m=>commands.push(m)},send=(action,id)=>commands.push({action,id});</script>'+body+
      '<script>const studioArgumentDrafts=new Map(),displayModuleState=()=>{},model={env:{}},stored=()=>({}),studioView={leave(){}},$=s=>document.querySelector(s);'+exerciseCompilers.toString()+exercisePickerRefresh.toString()+exerciseReadiness.toString()+';('+exerciseBuild.toString()+')();</script></html>');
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
