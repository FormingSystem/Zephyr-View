'use strict';

const test=require('node:test');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const {inspect_buffer}=require('../extension/liveSourceGraph');

function exercise(graph) {
  const q=value=>document.querySelector(value), last=()=>messages.at(-1);
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const receive=data=>window.dispatchEvent(new MessageEvent('message',{data}));
  const enter=input=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  const tab=name=>[...document.querySelectorAll('.project-views button')].find(button=>button.textContent===name);
  check(last().action==='ready','subscribe before asking for a project');
  receive({type:'openProjectStudio',application:'logger',trusted:true});
  receive({type:'openProjectStudio',application:'logger',trusted:true});
  check(messages.filter(m=>m.op==='enter').length===1 && messages.filter(m=>m.op==='refresh').length===1,'one initial scan and source');
  const analyze=q('.project-analyze'),analysis=q('.analysis-status');
  check(analyze.checkVisibility() && !analyze.disabled && analyze.textContent==='Analyze application','visible application analysis button');
  const meter=q('.project-analysis-meter');
  const hint=q('.project-language-hint');
  check(!hint.checkVisibility() && !analysis.parentElement.checkVisibility(),'no blank feedback row on startup');
  receive({type:'projectLanguageService',available:false});
  check(hint.checkVisibility() && hint.textContent.includes('F12'),'missing language service explains editor navigation');
  receive({type:'openProjectStudio',application:'logger',trusted:false});
  check(!hint.checkVisibility(),'avoid suggesting extensions in a restricted workspace');
  receive({type:'openProjectStudio',application:'logger',trusted:true});
  check(hint.checkVisibility(),'trust restores the current service state');
  for (const [name,op] of [['Microsoft C/C++','findCppTools'],['clangd','findClangd']]) {
    const link=hint.querySelector('[aria-label="Search Extensions for '+name+'"]');
    link.click();
    check(last().action==='projectStudio' && last().op===op,'search for '+name);
  }
  const stage=(stage,counts={},revision=1)=>receive({type:'projectAnalysisProgress',revision,stage,...counts});
  stage('discover');
  check(analyze.disabled && meter.checkVisibility() && meter.position===-1 && analysis.textContent.includes('build settings'),'startup progress while discovering sources');
  stage('sources',{completed:3,total:12,scanned:3,reused:2});
  check(hint.checkVisibility() && !meter.getAttribute('aria-label').includes('F12'),'progress and language service have separate content');
  check(document.documentElement.scrollWidth<=innerWidth,'editor guidance wraps on narrow screens');
  check(meter.position===.25 && analysis.textContent.includes('3 / 12') && analysis.textContent.includes('Reused 2'),'report actual source count and cache hits');
  stage('headers',{scanned:19});
  check(meter.position===-1 && analysis.textContent.includes('19'),'headers have no invented total');
  stage('link',{scanned:24},2);stage('discover',{},1);
  check(analysis.textContent.includes('Linking'),'stale progress cannot replace the current stage');
  receive({type:'projectFlow',status:'error'});
  check(hint.checkVisibility(),'project refresh preserves the editor hint');
  check(!analyze.disabled && !meter.checkVisibility(),'automatic error clears the meter and allows retry');
  tab('Concurrency').click();analyze.click();analyze.click();
  stage('sources',{completed:0,total:5,scanned:0},3);
  check(meter.checkVisibility() && meter.position===0,'manual analysis reports progress too');
  check(last().op==='analyzeApplication' && messages.filter(m=>m.op==='analyzeApplication').length===1 &&
    analyze.disabled && tab('Project panorama').getAttribute('aria-pressed')==='true','full analysis opens the application design and starts once');
  receive({type:'projectAnalysisState',status:'error'});
  check(!analyze.disabled && analysis.textContent.includes('retry'),'failed analysis can be retried inline');
  analyze.click();receive({type:'projectAnalysisState',status:'ready',scanned:24,parsed:24,applicationFiles:3});
  receive({type:'projectLanguageService',available:true});
  check(!hint.checkVisibility() && analysis.checkVisibility(),'enabling a service keeps the analysis result');
  check(!analyze.disabled && analysis.textContent.includes('Application files 3') && analysis.textContent.includes('Parsed 24'),'report the shared analysis result');
  check(!q('.project-file-pane').checkVisibility() && !q('textarea') && !q('[data-command="export"]'),'open the project flow');
  const uri='file:///project/src/main.c',file={uri,current:4,version:4,graph,name:'main.c',displayPath:'src/main.c'};
  receive({type:'projectSource',source:file,trusted:true});
  const input=q('.project-file-tools input');
  const fileBar=q('.project-file-bar'),tools=q('.project-file-tools'),heading=q('.project-file-heading');
  check(fileBar.scrollWidth<=fileBar.clientWidth && (innerWidth>=720 ?
    tools.getBoundingClientRect().right<=heading.getBoundingClientRect().left :
    tools.getBoundingClientRect().bottom<=heading.getBoundingClientRect().top),'responsive file and source controls');
  input.focus();const before=last();input.value='smn';input.dispatchEvent(new Event('input'));
  const query=last();check(query.query==='smn' && query.op==='list','filter over the project');
  const page=(request,label)=>receive({type:'projectChoices',request,offset:0,total:1,files:[{label,uri}]});
  page(before.request,'old');check(!q('.project-file-results li'),'late file search');page(query.request,'src/main.c');
  const move=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  move('ArrowDown');
  check(document.activeElement===q('.project-file-results li button'),'file query moves to the first result');
  move('ArrowUp');
  check(document.activeElement===input && last()===query,'return to file query without a new search');
  q('.project-file-results li button').click();const pick=last();check(pick.op==='pick' && pick.uri===uri,'pick authorized result');
  receive({type:'projectPathResult',request:pick.request,ok:true});
  check(!q('.project-file-pane').checkVisibility() && !q('.project-file-results').checkVisibility(),'keep the project graph when opening a file');
  tab('Current file').click();
  q('[data-mode=paths]').click();q('.call-site[data-source-line="2"]').click();
  check(last().op==='edit' && last().uri===uri && last().version===4 && last().line===2,'route call evidence to native editor');
  q('.file-function-flow').click();
  check(tab('Call graph').getAttribute('aria-pressed')==='true' && last().testMode==='flow','open a current-file function directly as a flowchart');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,cancelable:true}));
  check(tab('Current file').getAttribute('aria-pressed')==='true','back from flowchart to current-file call paths');
  const count=messages.length;
  receive({type:'projectLocation',uri,line:2,column:3});
  check(messages.length===count && q('.call-site[data-source-line="2"]').getAttribute('aria-pressed')==='true','native selection synchronizes without opening again');
  q('.project-file-heading .project-icon').click();check(last().line===2 && last().column===3,'open active location shortcut');
  q('.project-views button').click();
  input.focus();input.value='missing/file.c';input.dispatchEvent(new Event('input'));enter(input);const missing=last();
  receive({type:'projectPathResult',request:missing.request-1,ok:true});
  check(!q('.project-file-pane').checkVisibility(),'ignore an older open');
  receive({type:'projectPathResult',request:missing.request,ok:false,message:'Missing file'});
  check(input.value==='missing/file.c' && q('.project-picker .project-feedback').textContent==='Missing file','inline path error with original query');
  q('[aria-label="Browse project files…"]').click();receive({type:'projectPathResult',request:last().request,ok:false,cancelled:true});
  receive({type:'projectSource',source:{...file,current:5,version:5},trusted:true});
  check(!q('.project-file-pane').checkVisibility() && !q('.project-picker .project-feedback').textContent,'cancel stays on project');
  input.value='app/prj.conf';input.dispatchEvent(new Event('input'));enter(input);
  check(last().op==='openPath' && last().path==='app/prj.conf','literal project path');
  const request=last().request;
  receive({type:'projectSource',source:{uri:'file:///project/app/prj.conf',displayPath:'app/prj.conf',issue:'unsupported',current:1}});
  receive({type:'projectPathResult',request,ok:true});
  check(q('.project-file-heading strong').textContent==='app/prj.conf' && q('.project-status').textContent.includes('No file symbols'),'native-only file without symbols');
  const config='file:///project/app/config.json';
  receive({type:'projectSource',source:{uri:config,issue:'unsupported',current:2,outline:[{name:'queue',detail:'number',line:9,column:4,depth:1}]}});
  tab('Current file').click();
  check(!q('.zv-source-tabs').checkVisibility() && q('.project-outline button').textContent.includes('queue'),'language-service outline for the file');
  q('.project-outline button').click();check(last().uri===config && last().line===9 && last().column===4,'native symbol location');
  receive({type:'projectLocation',uri:config,line:9,column:4});check(q('.project-outline button').getAttribute('aria-current')==='location','native location updates selected symbol');
  const outline=Array.from({length:256},(_,i)=>({name:'field_'+i,detail:'',line:i+1,column:2,depth:0}));
  receive({type:'projectSource',source:{uri:config,issue:'unsupported',current:3,outline}});
  check(q('.project-outline ul').children.length===50,'show one page of a large outline');
  q('.outline-pages button:last-child').click();check(q('.project-outline li span').textContent==='field_50','next outline page');
  receive({type:'projectLocation',uri:config,line:256,column:2});const late=q('.project-outline [aria-current=location]');
  check(late.textContent.includes('field_255') && q('.outline-pages').textContent.includes('6 / 6'),'follow native location beyond the old provider limit');
  late.click();check(last().line===256 && last().column===2,'navigate to a late symbol');
  tab('Concurrency').click();q('.concurrency-report').click();
  check(last().op==='analysis' && tab('Concurrency').getAttribute('aria-pressed')==='true','inline concurrency tab and full report');
  for (const op of ['umlModeling','newDesign','separate']) {
    const control=q('.project-bar [data-project-command="'+op+'"]');
    check(control.checkVisibility() && !control.closest('details') && !control.disabled,'visible project action '+op);
    control.click();check(last().op===op,'project action '+op);
  }
  q('.studio-debug-start').click();check(last().action==='debug' && last().op==='start','native project debug action');
  const object={uri,path:'src/main.c',line:1,column:4,name:'gate',kind:'k_sem',key:'src/main.c:gate'};
  const use={uri,path:'src/main.c',line:2,column:9,role:'api',operation:'k_sem_take'};
  receive({type:'trackAtLocation',uri,line:2,column:11});
  const catalog=Array.from({length:130},(_,i)=>({...object,key:'other'+i,name:'other'+i,uses:[]}));
  const packed=ZephyrObjectTransfer.pack_model({type:'projectFlow',status:'ready',revision:8,functions:[],entries:[],objects:[],files:[],scanned:1,
    trackedObjects:[...catalog,{...object,uses:[{...object,role:'definition'},use]}]});
  check(!packed.trackedObjects && packed.objectTable.rows.length===131,'large ready messages use the compact representation');
  receive(packed);
  check(tab('Object trace').getAttribute('aria-pressed')==='true' && q('.trace-heading h2').textContent==='gate','track a native cursor while waiting for initial indexing');
  const occurrence=q('.trace-access-list button[aria-current=location]');
  check(occurrence?.textContent.includes('k_sem_take') && occurrence.textContent.includes('L2:10'),'tracked source call is selected in its group');
  occurrence.click();check(last().op==='objectLocation' && last().key===object.key && last().use===1 && last().revision===8 && last().trace,'exact native object evidence and trace highlighting');
  check(document.documentElement.scrollWidth<=innerWidth,'fits current width');
}

test('shared picker keyboard paging preserves focus, reuses labels and invalidates replaced data',browser_required,t=>
  exercise_webview(t,{scripts:['ui','resultList'],exercise:()=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const picker=new ZephyrResultList((cn,en)=>en,'Symbols',()=>{});
    document.body.append(picker.root);
    const key=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const filter=query=>{picker.search.value=query;picker.search.dispatchEvent(new Event('input'));};
    let reads=0;
    const rows=Array.from({length:65},(_,i)=>({label:'row'+i,get detail(){reads++;return 'source.c';}}));
    picker.set(rows);
    picker.search.focus();key('ArrowDown');key('End');key('ArrowDown');
    check(picker.shown===64 && document.activeElement.textContent.startsWith('row32'),'step into next batch');
    key('End');key('ArrowDown');key('ArrowDown');
    check(picker.shown===65 && document.activeElement.textContent.startsWith('row64'),'remain on last row');
    key('Home');key('ArrowUp');
    check(document.activeElement===picker.search,'return to input');
    filter('row6');reads=0;filter('row64');
    check(reads<=2 && picker.filtered[0]===rows[64],'query extension reuses candidate text');
    filter('row');
    check(picker.filtered.length===65,'backspace recovers earlier matches');
    rows[0].label='new';
    picker.set(rows);
    check(picker.filtered.length===64,'replaced labels are indexed again');
    filter('');
    check(picker.filtered.length===65,'clearing a filter restores every row');
  }}));

test('the project flow and current file share a native editor and a scoped file picker',browser_required,t=>
  exercise_webview(t,{scripts:['ui','studioToolbar','resultList','classDiagram','call_paths','projectCallTree','sourceRelations','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama','project_concurrency','project_object_trace','source_uml_model','source_uml_view','project_object_transfer','project_studio'],
    styles:['project_studio','sourceRelations','project_panorama','project_diagram','project_object_trace'],body:`<main id="project-studio"></main><script>
    const messages=[];let state={};
    function acquireVsCodeApi(){return {postMessage:m=>messages.push(m),getState:()=>state,setState:s=>state=s};}
    globalThis.ZephyrProjectFlow={mount:({send,history})=>({root:document.createElement('section'),status:document.createElement('p'),graph:{root:document.createElement('section')},control:{},
      model:{functions:[{uri:'file:///project/src/main.c',line:1,column:4,id:1,name:'main'}]},choose(){},set_mode(mode){messages.push({testMode:mode});},
      functionsIn(uri){return this.model.functions.filter(fn=>fn.uri===uri);},
      bookmark(){history.visit('function',()=>{});},present_path(){},update(){},focus_file(){},refresh(){send('refresh');}})};
    </script>`,exercise,input:inspect_buffer('main.c','int main(void) {\n  return poll();\n}').graph}));
