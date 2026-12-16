'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {index_object_file}=require('../extension/source_object_index');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function uri(path) {
  return {scheme:'file',authority:'',path,toString:()=>new URL('file://'+path).href,with:changes=>uri(changes.path)};
}
function file(name,text) {
  return {uri:uri('/app/'+name),path:name,graph:inspect_buffer(name,text).graph};
}
function view(files) {
  const {locations,...model}=build_project_flow(files);
  return {...model,status:'ready',revision:7,mode:'application',scanned:files.length};
}
const probe=file('src/main.c',readFileSync(path.join(__dirname,'fixtures/concurrency-probe/src/main.c'),'utf8'));
const extra=file('src/extra.c',[
  'K_MSGQ_DEFINE(samples, sizeof(int), 4, 4);',
  'K_SEM_DEFINE(unused,0,1);',
  'void irq(void) { k_msgq_get(&samples,&n,K_FOREVER); }',
  'IRQ_CONNECT(2,1,irq,0,0);',
  'void unknown(void) { k_sem_give(&p->wake); k_sem_take(&p->wake,K_NO_WAIT); }',
  'void peer(void) {}',
  'IRQ_CONNECT(2,2,peer,0,0);'
].join('\n'));

test('project concurrency retains actual object declarations and original diagnostic locations',()=>{
  const model=view([probe,extra]);
  const issue=model.functions.find(fn=>fn.name==='irq').calls[0];
  assert.deepEqual(issue.concurrency.diagnostics.map(row=>row.rule),['isr-timeout']);
  assert.match(issue.concurrency.diagnostics[0].messages[0],/中断/);
  assert.match(issue.concurrency.diagnostics[0].messages[1],/interrupt/i);
  assert.equal(issue.line,3);
  assert.deepEqual(model.objects.filter(obj=>obj.name==='samples').map(obj=>obj.path),['src/main.c','src/extra.c']);
  assert.equal(issue.concurrency.declaration.line,1);
  assert.ok(model.functions.find(fn=>fn.name==='unknown').calls.every(site=>!site.concurrency?.declaration));
});

function exercise({model,hello}) {
  const sent=[],check=(ok,detail)=>{if(!ok)throw Error(detail);};
  const history=ZephyrProjectDiagram.history(window);
  const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,fields)=>sent.push({op,...fields}),history,onReport:()=>sent.push({op:'report'})});
  const root=panel.root,q=selector=>root.querySelector(selector);
  document.body.append(root);if(innerWidth<700)root.style.width='260px';panel.update(model);
  const picker=q('.concurrency-select select');
  function choose(prefix) {
    const option=[...picker.options].find(row=>row.text.startsWith(prefix));
    check(option,'missing '+prefix);picker.value=option.value;picker.dispatchEvent(new Event('change'));
  }
  check(root.querySelectorAll('.concurrency-entry').length===4,'real probe has main and three registrations');
  choose('samples · src/main.c');
  const lanes=()=>[...root.querySelectorAll('.concurrency-side')];
  check(lanes()[0].textContent.includes('producer_a, producer_b'),'producer registrations');
  check(lanes()[1].textContent.includes('check_queue') && lanes()[1].textContent.includes('Entry · main'),'cross-function owner');
  check(!q('.concurrency-lanes').textContent.includes('irq'),'same name in a second file is a different queue');
  const source=()=>q('.concurrency-inspector button').click();
  q('.concurrency-object').click();
  check(sent.length===0 && q('.concurrency-inspector').textContent.includes('samples'),'pin object details in place');
  source();
  check(sent.at(-1).id===model.objects.find(obj=>obj.name==='samples' && obj.path==='src/main.c').id,'object declaration');
  lanes()[1].querySelector('button').click();
  check(q('.concurrency-inspector').textContent.includes('k_msgq_get'),'receiver details');
  source();
  const receiver=model.functions.find(fn=>fn.name==='check_queue').calls.find(call=>call.name==='k_msgq_get');
  check(sent.at(-1).revision===7 && sent.at(-1).id===receiver.id,'navigate to the actual receive call');
  const edge=q('.diagram-edge'),hit=edge.querySelector('.diagram-hit');
  check(+getComputedStyle(hit).strokeWidth.slice(0,-2)>=16 && !!edge.querySelector('[marker-end]'),'directional edge with broad hit area');
  hit.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,clientX:50,clientY:80}));
  check(!q('[role=tooltip]').hidden && q('[role=tooltip]').textContent.includes('k_msgq_put'),'relationship hover');
  const path=edge.querySelector('.diagram-ink'),mid=path.getPointAtLength(path.getTotalLength()/2).matrixTransform(path.getScreenCTM());
  const target=document.elementFromPoint(mid.x,mid.y);
  check(target===hit,'edge midpoint is available for mouse selection');
  target.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,clientX:mid.x,clientY:mid.y}));
  check(edge.getAttribute('aria-pressed')==='true' && parseFloat(getComputedStyle(path).strokeWidth)>2 && !edge.querySelector('.diagram-pulse'),'selected transfer is emphasized without playback');
  check(q('.concurrency-inspector').textContent.includes('produce → samples'),'selected transfer endpoints');
  hit.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:mid.x,clientY:mid.y}));
  const dest=[...document.querySelectorAll('[role=menuitem]')].find(item=>item.textContent==='Go to destination node');
  check(dest,'right-click destination navigation');dest.click();
  check(q('.concurrency-object').getAttribute('aria-pressed')==='true','destination pinned');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',altKey:true,cancelable:true}));
  check(q('.diagram-edge[aria-pressed=true]'),'Alt+Left restores the transfer');
  window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',altKey:true,cancelable:true}));
  check(q('.concurrency-object').getAttribute('aria-pressed')==='true','Alt+Right restores the object');
  Object.assign(panel.camera,{x:-540,y:220,scale:.5});panel.camera.apply();
  panel.camera.controls.querySelector('.diagram-locate').click();
  const rect=q('.concurrency-object').getBoundingClientRect(),port=panel.viewport.getBoundingClientRect();
  check(panel.camera.scale===1 && Math.abs(rect.left+rect.width/2-port.left-port.width/2)<3 &&
    Math.abs(rect.top+rect.height/2-port.top-port.height/2)<3,'the pinned object returns to the center at reading size');
  const wheel=options=>q('.diagram-canvas').dispatchEvent(new WheelEvent('wheel',{deltaY:25,cancelable:true,...options}));
  const x=panel.camera.x,y=panel.camera.y,scale=panel.camera.scale;
  wheel({});wheel({shiftKey:true});check(panel.camera.x<x && panel.camera.y<y,'wheel and Shift+wheel pan both axes');
  wheel({ctrlKey:true});check(panel.camera.scale<scale,'Ctrl+wheel zoom');
  choose('shared_lock ·');
  check(lanes()[0].textContent.includes('k_mutex_unlock') && lanes()[1].textContent.includes('k_mutex_lock'),'release and acquire');
  choose('unused ·');
  check(q('.concurrency-diagram').textContent.includes('No matching access'),'declaration-only evidence');
  check([...picker.options].filter(row=>row.text.startsWith('p->wake')).length===2,'unresolved member sites were merged');
  const irq=model.functions.find(fn=>fn.name==='irq').calls[0];
  panel.focus_file(irq.uri,irq.line,irq.column);
  check(q('.concurrency-current') && q('.concurrency-diagram').textContent.includes('irq'),'follow the source caret');
  q('.concurrency-diagnostic button').click();
  check(sent.at(-1).id===irq.id && q('.concurrency-diagnostics').textContent.includes('interrupt'),'existing diagnostic');
  choose('IRQ 2 · irq');
  check(q('.diagram-edge[data-kind=irq]') && q('.diagram-edge[data-kind=overlap]'),'interrupt registration and conflict are drawn as distinct edges');
  const conflict=q('.diagram-edge[data-kind=overlap]');
  check(!conflict.querySelector('[marker-end],[marker-start]') && conflict.dataset.tip.includes(' — '),'shared IRQ number is an undirected relationship');
  check(q('.diagram-edge[data-kind=irq] [marker-end]'),'registered handler remains directional');
  const relation=q('.concurrency-lanes .concurrency-site');
  check(relation.textContent.includes('samples'),'actual ISR queue access');
  relation.click();
  [...q('.concurrency-inspector').querySelectorAll('button')].find(n=>n.textContent==='Trace this object').click();
  check(q('.concurrency-object').textContent.includes('samples') && q('.concurrency-lanes').textContent.includes('irq'),'continue from ISR to matching queue and users');
  check(q('.concurrency-site[aria-pressed=true]')?.textContent.includes('irq'),'retain the exact access when following an interrupt');
  check(root.scrollWidth<=root.clientWidth+1,'concurrency diagram overflows: '+[...root.children].map(n=>n.className+' '+n.clientWidth+'/'+n.scrollWidth));
  q('.concurrency-report').click();check(sent.at(-1).op==='report','open full report');
  panel.update(hello);
  check(!q('.concurrency-select') && root.textContent.includes('No additional thread registration'),'hello world empty state');
  check(!q('.concurrency-diagnostic') && !q('.concurrency-lanes'),'old findings still shown');
  panel.update({status:'restricted'});
  check(root.textContent.includes('Trust the workspace') && !q('.concurrency-entry'),'restricted index retains a source link');
}

test('real concurrency-probe and a main-only app render source links, object lanes and honest empty states',browser_required,async t=>{
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],exercise,input:{
    model:view([probe,extra]),hello:view([file('src/main.c','int main(void) { printk("Hello World!"); return 0; }')])}});
});

test('IRQ bindings page exact vectors, handler sources and same-line registrations without redrawing the graph',browser_required,async t=>{
  const model=view([file('src/timers.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void timer(void){ k_sem_give(&done); }',
    'void spare(void){}',
    ...Array.from({length:80},(_,i)=>'IRQ_CONNECT('+i+',1,timer,0,0);'),
    'IRQ_CONNECT(0x07,2,spare,0,0); IRQ_CONNECT(7,3,timer,0,0);',
    'IRQ_CONNECT(SERIAL_IRQ,1,unknown,0,0);'
  ].join('\n'))]);
  model.interrupts.shared=true;
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_panorama','project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,x)=>sent.push(x)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const input=q('.concurrency-irq-search'),pick='.concurrency-irq-pick',list=panel.irqList;
      const type=text=>{input.value=text;input.dispatchEvent(new Event('input'));};
      const key=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
      const diagram=q('.concurrency-site'),irq=model.interrupts.bindings.at(-2);
      check(all(pick).length===6 && !list.numbers && !list.lines,'mount only the first page before searching');
      q('.concurrency-irq-tools .concurrency-origin-pages button:last-child').click();
      check(all(pick)[0].textContent.includes('6'),'second page');
      const seek=q('.concurrency-irq-tools input[type=range]'),rendered=q(pick);
      seek.value='10';seek.dispatchEvent(new Event('input'));
      check(seek.max==='14' && seek.getAttribute('aria-valuetext').includes('IRQ 54') && q(pick)===rendered,
        'preview the two IRQ numbers on the requested page without remounting its rows');
      seek.dispatchEvent(new Event('change'));
      check(list.start===54 && q(pick).textContent.includes('54') && !list.numbers && !list.lines && !sent.length,
        'jump directly to a binding page without searching or navigating to source');
      type('IRQ 7');
      check(seek.parentElement.hidden,'hide the slider after narrowing the IRQ page count');
      const numbers=list.numbers;
      check(numbers && all(pick).length===3 && !list.lines,'decimal IRQ search includes hex, excludes IRQ 70');
      type('70');
      check(list.numbers===numbers && all(pick).length===1 && all(pick)[0].textContent.includes('70'),'reuse exact IRQ lookup');
      type('L84');
      check(list.lines && all(pick).length===2 && panel.source_nodes.get(q('.irq-binding .concurrency-location')).name==='spare','same line, separate targets');
      type('IRQ 7 TIMER timers.c L84:32');
      check(all(pick).length===1 && diagram===q('.concurrency-site'),'filter through to the second column without redrawing');
      key('ArrowDown');check(document.activeElement===q(pick),'focus first result');
      input.focus();key('Enter');
      check(panel.data.interrupts.get(panel.selected)===irq && document.activeElement.matches('.concurrency-irq') &&
        all('.diagram-edge[data-kind=overlap]').length===2 && sent.length===0,'focus exact registration with two peers');
      Object.assign(panel.camera,{x:-200,y:-80,scale:1.5});panel.camera.apply();q(pick).click();
      check(panel.camera.x===0 && panel.camera.y===0 && panel.camera.scale===1,'keep the IRQ, handler and object lanes aligned on return');
      const restore=panel.bookmark(true);
      key('Escape');q('.concurrency-irq-repeated').click();
      check(all(pick).length===3 && /共享中断|sharing enabled/.test(q('.irq-overlap').textContent),'only shared registrations');
      all('.concurrency-irq-source')[1].click();
      const peer=model.interrupts.bindings.at(-3);
      check(sent.at(-1).id===peer.id && sent.at(-1).preserveFocus,'open the registration itself');
      panel.focus_file(peer.uri,peer.line,peer.column);
      check(panel.data.interrupts.get(panel.selected)===irq,'source echo preserves inspected registration');
      type('SERIAL_IRQ');
      check(!q(pick) && !q('.concurrency-irq-locate').hidden,'reveal affordance when hidden by combined filters');
      const prior=list.matches;
      q('.concurrency-irq-locate').click();
      check(input.value==='' && list.start===78 && document.activeElement===q(pick+'[aria-pressed=true]') &&
        q('.irq-binding code').textContent==='unknown','reveal exact last-page row and retain unresolved handlers');
      q('.concurrency-irq-locate.concurrency-return-results').click();
      check(!q(pick) && list.matches===prior && document.activeElement===input && input.value==='SERIAL_IRQ' && list.repeatOnly &&
        panel.data.interrupts.get(panel.selected)===irq && sent.length===1,'restore empty repeated-IRQ results without losing the exact selection');
      check(restore() && input.value==='IRQ 7 TIMER timers.c L84:32' && all(pick).length===1,'restore original search with graph history');
      all('.concurrency-inspector button').find(b=>/返回中断绑定|Back to IRQ list/.test(b.textContent)).click();
      check(document.activeElement===q(pick) && input.value,'return preserves matching filters');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'IRQ list fits a narrow editor');
      const stale=q('.concurrency-irq-source');
      q('.irq-binding .concurrency-location').click();
      check(sent.at(-1).id===irq.targets[0],'handler definition is a separate action');
      panel.update({...model,revision:8});stale.click();
      check(sent.length===2,'discard stale registration buttons');
    }});
});

test('threads trace one registration across objects and return to its filtered group and exact access',browser_required,async t=>{
  const model=view([file('src/threads.c',[
    'K_SEM_DEFINE(ready,0,1);',
    'K_SEM_DEFINE(done,0,1);',
    'void publish(void) { k_sem_give(&ready); k_sem_give(&ready); }',
    'void notify(void) { k_sem_give(&done); }',
    'void dispatch(void) { notify(); publish(); }',
    'void idle(void) {}',
    'void timer(void) { k_sem_take(&ready,K_NO_WAIT); }',
    'K_THREAD_DEFINE(idle_task,1024,idle,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(waiter,1024,timer,0,0,0,5,0,0);',
    ...Array.from({length:80},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,dispatch,0,0,0,5,0,0);'),
    'K_THREAD_DEFINE(writer_a,1024,dispatch,0,0,0,5,0,0); K_THREAD_DEFINE(writer_b,1024,dispatch,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const trace='.concurrency-trace-thread',input=q('.concurrency-thread-search'),back=q('.concurrency-back-site');
      const key=key=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
      const type=text=>{input.value=text;input.dispatchEvent(new Event('input'));};
      const pinned=()=>panel.cards.get(panel.pinned)?.row;
      const writer=model.entries.at(-1),fn=name=>model.functions.find(fn=>fn.name===name);
      const second=fn('publish').calls[1],notify=fn('notify').calls[0];
      const handlers=panel.data.access.handlers();
      check(handlers.has(fn('dispatch').id) && !handlers.has(fn('idle').id),'follow direct calls, exclude unreachable handlers');
      check(all(trace).length===23 && !panel.finder.rows,'offer active handlers without building the overview');
      type('idle_task');key('Enter');
      check(!q(trace) && q('.concurrency-entry') && !sent.length,'source-only entries do not silently jump');
      type('L9');check(all(trace).length===1 && q('.concurrency-entry').textContent.includes('waiter'),'line 9 excludes line 90');
      type('writer DISPATCH threads.C L90');
      check(all(trace).length===2 && panel.data.access.handlers()===handlers,'reuse the shared handler index across searches');
      all('.concurrency-site').find(n=>n.textContent.includes('publish')).click();q('.concurrency-next').click();
      const messages=sent.length;
      check(pinned()===second,'begin on the second access at this site');
      type('writer DISPATCH threads.C L90:54');q('.concurrency-filter').click();
      q('.concurrency-handler-toggle').click();
      check(all(trace).length===1 && q('.concurrency-entry').textContent.includes('writer_b'),'exact column on one registration');
      key('ArrowDown');check(document.activeElement===q(trace),'focus first trace');
      input.focus();key('Enter');
      check(!back.hidden && panel.finder.origin.selected.entry===writer && q(trace+'[aria-current]') &&
        q('.concurrency-results .concurrency-route-entry').textContent.includes('writer_b'),'trace the selected thread, not the first sibling');
      check(q('.origin-access .concurrency-path').textContent.includes('writer_b · L90:54') &&
        q('.concurrency-site-origin[aria-pressed=true]').textContent.includes('writer_b'),'surface the selected registration on the card and in the paged inspector');
      check(pinned()===second && document.activeElement===q('.concurrency-match[aria-pressed=true]') &&
        panel.finder.items.length===3 && sent.length===messages,'retain occurrence with no editor jump');
      check(!panel.finder.origin.origins && !q('.concurrency-origin'),'keep the full origins list lazy');
      all('.concurrency-match').find(n=>n.textContent.includes('notify')).click();
      check(pinned()===notify && panel.finder.origin.selected.entry===writer &&
        q('.concurrency-site-origin[aria-pressed=true]').textContent.includes('writer_b'),'same entry follows another object');
      type('absent');back.click();
      check(pinned()===second && document.activeElement===q(trace) && q('.concurrency-handler-toggle[aria-expanded=true]') &&
        input.value.endsWith('L90:54') && panel.relatedOnly && !q(trace+'[aria-current]') && sent.length===messages+1,
        'restore thread search, grouping, focus and original pin');
      key('Escape');
      check(!input.value && !panel.relatedOnly,'reset text and related scope together');
      type('writer');
      const first=q(trace);
      first.click();
      check(panel.finder.origin.selected.entry===model.entries.at(-2),'first registration has its own identity');
      const sites=panel.finder.items;
      all('.concurrency-match').find(n=>n.textContent.includes('notify')).click();
      check(q(trace)===first && panel.finder.items===sites,'retain thread controls and site results across object changes');
      type('waiter');q(trace).click();
      check(pinned()===fn('timer').calls[0] && panel.finder.items.length===1,'trace into another object if the current site is unreachable');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'thread controls fit a narrow editor');
      const stale=q(trace);panel.update({...model,revision:8});stale.click();back.click();
      check(!panel.finder.rows && panel.data.access.handlers()!==handlers,'rebuild the index and ignore stale actions after refresh');
    }});
});

test('thread groups filter by registration and follow exact calls without rebuilding the diagram',browser_required,async t=>{
  const model=view([file('src/tasks.c',[
    'K_SEM_DEFINE(done,0,1);',
    'K_MUTEX_DEFINE(lock);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    'void produce(void) { post(); post(); }',
    'void wait(void) { k_mutex_lock(&lock,K_FOREVER); }',
    ...Array.from({length:30},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,produce,0,0,0,5,0,0);'),
    'K_THREAD_DEFINE(waiter,1024,wait,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,x)=>sent.push({op,...x})});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const search=text=>{
        const input=q('.concurrency-search');
        input.value=text;input.dispatchEvent(new Event('input'));
      };
      const diagram=q('.concurrency-site');
      check(all('.concurrency-entry').length===24 && all('.concurrency-handler-toggle').length===1,'group the first page by resolved function');
      q('.concurrency-more').click();
      check(all('.concurrency-entry').length===31 && all('.concurrency-handler-toggle').length===2,'load remaining registrations');
      search('nonexistent');
      check(!q('.concurrency-entry') && q('.concurrency-count').textContent==='0 / 31','empty result');
      search('WORKER_29');
      check(q('.concurrency-entry').textContent.includes('worker_29'),'search across unloaded pages');
      q('.concurrency-entry').click();
      check(sent.at(-1).id===model.entries.find(entry=>entry.name==='worker_29').id,'go to the selected registration');
      search('tasks.c');
      q('.concurrency-filter').click();
      check(q('.concurrency-count').textContent==='30 / 31','exclude an unrelated thread');
      q('.concurrency-handler-toggle').click();
      const actions=all('.concurrency-access'),calls=model.functions.find(fn=>fn.name==='post').calls;
      check(actions.length===2 && actions[0].textContent!==actions[1].textContent,'two occurrences, no duplicate paths');
      const [first,second]=calls;
      actions[1].click();
      check(sent.at(-1).id===second.id && actions[1].getAttribute('aria-pressed')==='true','jump to the second occurrence');
      check(q('.concurrency-site')===diagram && diagram.getAttribute('aria-pressed')==='true' &&
        all('.concurrency-site').length===1 && all('.diagram-edge').length===1 && q('.concurrency-repeat').textContent==='×2',
        'one card and one wire survive filtering and navigation across both sites');
      check(q('.concurrency-occurrence[aria-current]').textContent==='L3:'+(second.column+1),'the registration opens its exact access');
      panel.focus_file(first.uri,first.line,first.column);
      check(all('.concurrency-site.concurrency-current').length===1 && q('.concurrency-current')===diagram,'highlight only the exact source column');
      check(actions[0].getAttribute('aria-pressed')==='true','follow the editor selection');
      q('.concurrency-origins').click();
      check(all('.concurrency-origin').length===6 && !panel.finder.rows,'origins are paged without opening the search index');
      const next=q('.concurrency-origin-next'),previous=q('.concurrency-origin-prev');
      next.click();
      check(all('.concurrency-origin').length===6 && all('.concurrency-origin')[5].textContent.includes('worker_11'),
        'registrations sharing a handler keep distinct positions in a bounded page');
      previous.click();
      check(previous.disabled && q('.concurrency-origin-count').textContent==='1–6 / 30','return to the first six entries');
      const input=q('.concurrency-origin-search'),filter=text=>{
        input.value=text;input.dispatchEvent(new Event('input'));
      };
      filter('L3');
      check(!q('.concurrency-origin'),'line 3 does not include lines 30 to 35');
      filter('L35');
      const last=q('.concurrency-origin');
      check(last.textContent.includes('worker_29'),'growing the line number checks the whole set');
      filter('TASKS.C post produce worker_29');
      check(q('.concurrency-origin')===last && next.hidden && !panel.finder.rows,'reuse the visible row without opening the access index');
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      check(last.getAttribute('aria-pressed')==='true' && all('.concurrency-route-choice').length===2,'select the matching handler by keyboard');
      const route=q('.concurrency-route-choice'),locate=q('.concurrency-origin-locate'),messages=sent.length;
      filter('missing');
      check(!q('.concurrency-origin') && !locate.hidden && route===q('.concurrency-route-choice'),'typing keeps the active route');
      locate.click();
      check(next.disabled && input.value==='' && q('.concurrency-origin[aria-pressed=true]').textContent.includes('worker_29'),
        'reveal a selected entry outside the current filter on its original page');
      locate.click();
      check(input.value==='missing' && !q('.concurrency-origin') && document.activeElement===input &&
        q('.concurrency-route-choice')===route,'return to the masked origin search without recomputing the route');
      locate.click();previous.click();locate.click();
      check(next.disabled && sent.length===messages && q('.concurrency-site')===diagram,'paging and locating leave the source and diagram alone');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'the expanded list fits the narrowest panel');
      panel.update({...model,revision:8});
      const before=sent.length;
      actions[1].click();
      check(sent.length===before && !q('.concurrency-access'),'discard stale site actions on refresh');
    }});
});

test('grouped calls walk by source order and share the exact occurrence with wires, history and manual lookup',browser_required,async t=>{
  const model=view([file('src/flush.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void flush(void) {',
    ...Array(14).fill('  k_sem_give(&done); k_sem_give(&done);'),
    '  k_sem_take(&done, K_NO_WAIT);',
    '}',
    'K_THREAD_DEFINE(worker,1024,flush,0,0,0,5,0,0);'
  ].join('\n'))]);
  model.functions[0].calls.reverse();
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,history,send:(op,x)=>sent.push({op,...x})});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const calls=model.functions[0].calls.slice().reverse();
      const position=i=>'L'+calls[i].line+':'+(calls[i].column+1);
      const current=()=>q('.concurrency-occurrence[aria-current]')?.textContent;
      const manual=()=>all('.concurrency-inspector button').find(b=>b.textContent==='Look up API');
      const card=q('.concurrency-site');
      check(all('.concurrency-site').length===2 && all('.diagram-edge').length===2 &&
        card.textContent.includes('×28') && all('.concurrency-site')[1].textContent.includes('k_sem_take'),'one give group and a separate take');
      const filter=q('.concurrency-search');
      filter.value='worker';filter.dispatchEvent(new Event('input'));q('.concurrency-filter').click();
      card.click();
      check(q('.concurrency-prev').disabled && current()===position(0) && all('.concurrency-occurrence').length===12,'sorted and bounded initial page');
      q('.concurrency-next').click();
      check(current()===position(1) && sent.at(-1).op==='reveal' && sent.at(-1).id===calls[1].id,'walk to the second column');
      manual().click();
      check(sent.at(-1).op==='manual' && sent.at(-1).id===calls[1].id && sent.at(-1).revision===7,'look up the actual call, not the first in the card');
      history.go(-1);
      check(current()===position(0) && card===q('.concurrency-site'),'back reuses the card');
      history.go(1);
      check(current()===position(1) && filter.value==='worker' && q('.concurrency-filter').getAttribute('aria-pressed')==='true','history preserves search and scope');
      q('.concurrency-page').click();
      check(current()===position(12) && sent.at(-1).id===calls[12].id,'jump a page');
      q('.concurrency-prev').click();
      check(current()===position(11),'single step across the page boundary');
      panel.focus_file(calls[27].uri,calls[27].line,calls[27].column);
      check(current()===position(27) && q('.concurrency-next').disabled && all('.concurrency-occurrence').length===4,'cursor reveals the final page');
      const edge=all('.diagram-edge').find(edge=>edge.dataset.tip.includes('k_sem_give'));
      edge.querySelector('.diagram-hit').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
      check(current()===position(27) && edge.getAttribute('aria-pressed')==='true','wire retains the selected occurrence');
      q('.concurrency-prev').click();manual().click();
      panel.focus_file(calls[26].uri,calls[26].line,calls[26].column);
      check(sent.at(-1).id===calls[26].id && edge.getAttribute('aria-pressed')==='true','a wire can step and request an exact API');
      card.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
      check(sent.at(-1).op==='reveal' && sent.at(-1).id===calls[26].id,'the card always opens the wire selection');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'group navigation fits the pane');
      const stale=manual(),step=q('.concurrency-next'),before=sent.length;
      panel.update({...model,revision:8});stale.click();step.click();
      check(sent.length===before,'an old action cannot reveal or look up a call under a new revision');
    }});
});

test('preview repeated access columns from a wire and compare the remote site without moving the pin',browser_required,async t=>{
  const model=view([file('src/gate.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void wait(void){',
    ...Array(49).fill('  if (ready) k_sem_take(&done, K_NO_WAIT); else k_sem_take(&done, K_FOREVER);'),
    '}',
    'K_THREAD_DEFINE(worker,512,wait,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,history,send:(op,x)=>sent.push({op,...x})});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const calls=model.functions[0].calls,peer=calls.at(-1);
      const pos=row=>'L'+row.line+':'+(row.column+1);
      const choose=value=>{slider.value=value;slider.dispatchEvent(new Event('change'));};
      const key=(node,name)=>node.dispatchEvent(new KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
      const edge=q('.diagram-edge');
      edge.querySelector('.diagram-hit').dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1}));
      const panelRange=()=>q('.concurrency-occurrences input[type=range]');
      const slider=panelRange(),pin=panel.pinned,card=q('.concurrency-site');
      const current=()=>q('.concurrency-occurrence[aria-current]'),first=current();
      const active=()=>q('.concurrency-preview-site');
      const compare=q('.concurrency-preview-compare');
      const pair=panel.finder.comparison,actions=q('.concurrency-preview-actions');
      check(slider.max==='98' && slider.value==='1' && actions.hidden,'one position for each source column');
      for (const value of [15,27,98]) {
        slider.value=value;slider.dispatchEvent(new Event('input'));
      }
      check(current()===first && !active() && !pair.peer && !sent.length && slider.title.includes(pos(peer)) &&
        slider.title.includes('K_FOREVER') && slider.title.includes('False'),'drag previews exact arguments and branch without painting pages');
      slider.dispatchEvent(new Event('pointercancel'));
      check(slider.value==='1' && current()===first,'pointer cancellation restores initial preview');
      choose('98');
      const last=active();
      check(!actions.hidden && last.textContent===pos(peer) && !current() &&
        all('.concurrency-occurrence').length===2 && !pair.byRow,'release renders the destination group only');
      choose('97');
      check(active().textContent===pos(calls.at(-2)) && last.isConnected,'same page reuses both columns');
      choose('65');last.click();choose('98');
      check(active()===last && !sent.length,'recent pages retain their controls but detached rows are inert');
      compare.click();
      check(pair.peer.row===peer && pair.primary.row===calls[0] && last.classList.contains('concurrency-compared') &&
        card===q('.concurrency-site') && panel.pinned===pin && !sent.length,'compare in place without an intermediate source jump');
      const side=q('.concurrency-compare-side:last-child .concurrency-site-origin');
      const tools=q('.concurrency-access-tools');
      const visible=node=>node.getClientRects().length>0;
      if (innerWidth<700) {
        check(visible(tools) && !visible(slider) && visible(side) && tools.title.includes(pos(peer)) &&
          tools.title.includes(pos(calls[0])),'a narrow comparison starts with both columns and the entry, not a second inspector');
        tools.focus();
        key(tools,'ArrowLeft');
        check(pair.peer.row===calls.at(-2) && tools.title.includes(pos(calls.at(-2))) && document.activeElement===tools &&
          !sent.length && panel.pinned===pin,'step the comparison column from the compact header');
        key(tools,'ArrowRight');
        tools.click();
        check(visible(slider) && slider.value==='98' && last===active() && side.isConnected &&
          pair.peer.row===peer && !sent.length,'reopen the existing preview without changing the peer');
        key(tools,'Escape');
        check(!visible(slider) && visible(side) && document.activeElement===tools,'escape closes just the tools');
        panel.root.style.width='740px';
        check(!visible(tools) && visible(slider) && slider.value==='98','wide resize reveals the same preview');
        panel.root.style.width='260px';
        check(!visible(slider) && tools.getAttribute('aria-expanded')==='false' &&
          [...tools.children].every(label=>label.scrollWidth<=label.clientWidth+1),'compact header returns without clipping the source columns');
        tools.click();
      } else check(!visible(tools) && visible(slider),'a wide comparison keeps all actions available');
      choose('41');choose('25');choose('98');
      check(active()!==last && active().classList.contains('concurrency-compared'),'evicted pages refresh the exact comparison mark');
      compare.click();
      check(side===q('.concurrency-compare-side:last-child .concurrency-site-origin'),'revisiting the same peer keeps its route');
      key(slider,'Escape');
      check(actions.hidden && current()===first && slider.value==='1' && document.activeElement===slider &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'Escape restores the cached pinned page, retaining the peer');
      choose('97');
      key(slider,'Enter');
      check(sent.length===1 && sent[0].id===calls.at(-2).id && current().textContent===pos(calls.at(-2)) &&
        pair.peer.row===peer && edge.getAttribute('aria-pressed')==='true','commit one exact source occurrence on the selected wire');
      history.go(-1);
      check(panel.pinned===pin && current().textContent===pos(calls[0]) && pair.peer.row===peer && panelRange().value==='1',
        'Back restores the pinned occurrence and peer without interim preview visits');
      history.go(1);
      check(panelRange().value==='97' && panel.root.scrollWidth<=panel.root.clientWidth+1,'restore the exact page on Forward');
      const stale=panelRange(),old=q('.concurrency-preview-compare');
      panel.update({...model,revision:8});old.click();key(stale,'Enter');
      check(sent.length===1 && !panel.finder.comparison.peer,'ignore a stale selection after a revision change');
    }});
});

test('a tracked read-modify-write retains both lanes and the selected operation on editor echo',browser_required,async t=>{
  const source='int count;\nint main(void) { count++; count++; return 0; }';
  const row=file('main.c',source);
  row.object_index=index_object_file(source,row.graph,row.path);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_concurrency'],
    styles:['project_concurrency','project_diagram'],input:view([row]),exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,x)=>sent.push({op,...x})});
      document.body.append(panel.root);
      panel.update(model);
      const item=model.trackedObjects.find(o=>o.name==='count');
      panel.focus_object(item);
      const [write,read]=panel.root.querySelectorAll('.concurrency-site');
      check(write.textContent.includes('Write') && read.textContent.includes('Read') &&
        panel.root.querySelectorAll('.concurrency-repeat').length===2,'do not merge opposite directions in one function');
      write.click();
      panel.root.querySelector('.concurrency-next').click();
      const message=sent.at(-1),use=item.uses[message.use];
      check(message.op==='objectLocation' && message.key===item.key && use.role==='readwrite','use the original tracked occurrence');
      panel.focus_file(use.uri,use.line,use.column);
      check(write.getAttribute('aria-pressed')==='true' && read.getAttribute('aria-pressed')==='false','the editor cannot silently switch to the read side');
      check(!panel.info.textContent.includes('Look up API'),'no manual action for a tracked variable');
      panel.info.querySelector('.concurrency-compare').click();
      const peer=()=>panel.info.querySelector('.concurrency-compare-side:last-child');
      check(peer().textContent.includes('Read') && !peer().textContent.includes('Same read-modify-write'),
        'prefer another expression to the same read-modify-write');
      panel.info.querySelector('.concurrency-comparison button[data-kind=read]').click();
      panel.info.querySelectorAll('.concurrency-comparison .concurrency-walk button')[1].click();
      check(peer().textContent.includes('Same read-modify-write'),'label both halves of the same expression explicitly');
      panel.info.querySelector('[data-group=shared]').click();
      panel.info.querySelector('.concurrency-entry-option').click();
      check(!panel.info.querySelector('.concurrency-split') && panel.info.textContent.includes('Same selected static path'),
        'two halves of a single use are not different call sites');
      peer().querySelector('.concurrency-compare-title button').click();
      panel.focus_file(use.uri,use.line,use.column);
      check(read.getAttribute('aria-pressed')==='true' && sent.at(-1).use===message.use,'same-column comparison keeps the chosen lane on echo');
      panel.info.querySelector('.concurrency-compare').click();
      panel.root.querySelector('.concurrency-overview').click();
      const readFilter=panel.root.querySelector('.concurrency-direction[data-kind=read]');
      check(readFilter && panel.root.querySelector('.concurrency-direction[data-kind=write]'),'separate read/write filters');
      readFilter.click();
      panel.root.querySelector('.concurrency-match').click();
      check(read.getAttribute('aria-pressed')==='true' && sent.at(-1).op==='objectLocation','search lands on the exact read lane');
      panel.root.querySelector('.concurrency-match-next').click();
      check(sent.at(-1).preserveFocus && sent.at(-1).use===message.use && read.getAttribute('aria-pressed')==='true',
        'walking a tracked query keeps focus and follows the chosen lane');
      panel.root.querySelector('.concurrency-direction[data-kind=write]').click();
      const first=item.uses.find(row=>row.role==='readwrite');
      panel.focus_file(first.uri,first.line,first.column);
      check(write.getAttribute('aria-pressed')==='true' && panel.root.querySelector('.concurrency-match[aria-pressed=true]'),
        'when visiting a different compound operation from source, prefer the filtered lane');
    }});
});

test('access overview searches exact objects, callers and directions without redrawing the graph',browser_required,async t=>{
  const repeated=file('src/repeated.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void finish(void) {',
    ...Array(7).fill('  k_sem_give(&done); k_sem_give(&done);'),
    '  k_sem_take(&done,K_NO_WAIT);',
    '}'
  ].join('\n'));
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:view([probe,extra,repeated]),exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if(!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,x)=>sent.push({op,...x}),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const input=q('.concurrency-find'),original=q('.concurrency-object');
      const search=value=>{input.value=value;input.dispatchEvent(new Event('input'));};
      const hit=()=>q('.concurrency-match');
      const filter=kind=>q('.concurrency-direction[data-kind="'+kind+'"]');
      check(!panel.finder.rows,'defer the lookup index');
      search('missing');
      check(!hit() && q('.concurrency-matches').textContent,'honest empty result');
      search('samples');
      check(filter('send') && filter('receive'),'queue directions');
      search('samples extra.c IRQ k_msgq_get');
      check(all('.concurrency-match').length===1 && hit().textContent.includes('samples'),'narrow across fields');
      check(!sent.length && q('.concurrency-object')===original,'typing does not send or redraw');
      hit().click();
      const irq=model.functions.find(fn=>fn.name==='irq');
      check(sent.at(-1).id===irq.calls[0].id && panel.picker.selectedOptions[0].text.includes('extra.c'),'same-named queue resolves by declaration');
      search('unused');
      hit().click();
      check(sent.at(-1).id===model.objects.find(obj=>obj.name==='unused').id && q('.concurrency-object[aria-pressed=true]'),'a declaration without sites stays searchable');
      history.go(-1);
      check(panel.picker.selectedOptions[0].text.includes('extra.c') && q('.concurrency-site[aria-pressed=true]'),'back skips intermediate picker changes');
      search('LOCK');
      check(filter('lock') && filter('unlock'),'lock directions');
      search('finish done');
      filter('give').click();
      check(all('.concurrency-match').length===6 && filter('give').textContent.includes('14'),'bound rendered sites');
      const calls=model.functions.find(fn=>fn.name==='finish').calls;
      all('.concurrency-match')[5].click();
      const current=()=>q('.concurrency-match[aria-pressed=true]');
      check(sent.at(-1).id===calls[5].id && current(),'picked exact column');
      const card=q('.concurrency-site[aria-pressed=true]');
      q('.concurrency-next').click();
      check(current()===hit() && sent.at(-1).id===calls[6].id && q('.concurrency-site[aria-pressed=true]')===card,'stepping follows a page boundary');
      history.go(-1);
      check(current()===all('.concurrency-match')[5] && input.value==='finish done','history keeps the query');
      panel.focus_file(calls[13].uri,calls[13].line,calls[13].column);
      check(current()===all('.concurrency-match')[1] && all('.concurrency-match').length===2,'follow the cursor into the final page');
      filter('all').click();search('');q('.concurrency-scope').click();
      check(filter('give') && filter('take') && !filter('send'),'limit to current object');
      search('done L3:'+(calls[1].column+1));
      check(all('.concurrency-match').length===1,'the line and column form an exact location');
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
      check(sent.at(-1).id===calls[1].id,'find one column and open with Enter');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'search at narrow width');
      const stale=hit(),before=sent.length;
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(q('.concurrency-results').hidden && card===q('.concurrency-site[aria-pressed=true]'),'closing keeps selection');
      panel.update({...model,revision:8});stale.click();check(sent.length===before,'old search results cannot navigate');
    }});
});

test('access searches distinguish same-line argument and branch evidence and reuse it in a pinned comparison',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void worker(void){',
    '  if (armed) { if (ready) k_sem_take(&done, K_NO_WAIT); else k_sem_take(&done, K_FOREVER); }',
    '  k_sem_take(&done, K_MSEC(15));',
    ...Array(6).fill('  k_sem_give(&done);'),
    '}',
    'K_THREAD_DEFINE(reader,512,worker,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,worker,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,x)=>sent.push({op,...x})});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const [immediate,wait,timed]=model.functions[0].calls;
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const type=(input,text)=>{input.value=text;input.dispatchEvent(new Event('input'));};
      const search=query=>type(q('.concurrency-find'),query);
      const rows=()=>all('.concurrency-results .concurrency-match');
      const guards=ZephyrProjectDiagram.guard_text;
      let reads=0;
      ZephyrProjectDiagram.guard_text=(...args)=>{reads++;return guards(...args);};
      search('k_sem_take L3');
      const [a,b]=rows();
      check(rows().length===2 && reads===2,'only visible calls require full evidence');
      check(a.innerText.includes('K_NO_WAIT') && a.innerText.includes('True · if (ready)') &&
        b.innerText.includes('K_FOREVER') && b.innerText.includes('False · if (ready)') && b.title.includes('if (armed)'),
        'show the nearest guard and arguments and retain outer conditions in the tooltip');
      search('k_sem_take L3-');
      search('k_sem_take L3-4');
      check(rows().length===3 && reads===2,'finishing a range widens a partial query');
      const range='L3:'+(wait.column+1)+'-L4:'+(timed.column+1);
      search(range);
      check(rows().length===2 && panel.finder.items[0].row===wait,'range uses one-based inclusive coordinates');
      search('src\\events.c armed ready false K_FOREVER '+range);
      check(rows().length===1 && panel.finder.items[0].row===wait && !sent.length,'combine file, guards, args and range');
      search('k_no_wait');
      rows()[0].click();
      const pin=panel.pinned;
      check(sent.length===1 && sent[0].id===immediate.id,'open only the selected column');
      q('.concurrency-compare').click();
      q('.concurrency-choose-peer').click();
      const input=q('.concurrency-peer-picker input[type=search]');
      const candidates=()=>all('.concurrency-peer-picker .concurrency-match');
      type(input,'K_FOREVER IRQ 7 L3:1-2');
      check(!candidates().length,'exclude the peer outside a same-line column range');
      type(input,'K_FOREVER IRQ 7 L3:1-'+(wait.column+1));
      check(candidates().length===1 && candidates()[0].innerText.includes('False · if (ready)') &&
        candidates()[0].innerText.includes('IRQ 7'),'combine the exact registration and source evidence');
      candidates()[0].click();
      const notes=all('.concurrency-compare-title .concurrency-access-note');
      check(panel.pinned===pin && panel.finder.comparison.peer.row===wait && sent.length===1 &&
        notes[0].textContent.includes('K_NO_WAIT') && notes[1].textContent.includes('K_FOREVER'),'keep both columns visible without a source jump');
      check(reads===2,'reuse evidence across scopes ('+reads+' reads)');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'fit compact panes with an active comparison filter');
      const before=panel.evidence(wait);
      wait.args='&done, '+('LONG_TIMEOUT_'.repeat(50));
      panel.update({...model,revision:8});
      search('K_FOREVER');
      check(!rows().length && panel.evidence(wait)!==before,'a new revision invalidates cached source evidence');
      search('long_timeout_');
      check(rows().length===1 && rows()[0].title.includes(wait.args) && rows()[0].clientHeight<180 &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'long arguments keep their full text in bounded results');
    }});
});

test('filtered match navigation crosses objects and pages and restores the query and entry controls',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(sensor_ready,0,1);',
    'K_SEM_DEFINE(frame_ready,0,1);',
    'void publish(void) {',
    ...Array(6).fill('  k_sem_give(&sensor_ready);'),
    '  k_sem_give(&frame_ready); k_sem_give(&frame_ready);',
    '  k_sem_take(&frame_ready,K_NO_WAIT);',
    '}',
    'K_THREAD_DEFINE(worker,1024,publish,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if(!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,x)=>sent.push({op,...x}),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const input=q('.concurrency-find'),entry=q('.concurrency-search');
      const type=(input,value)=>{input.value=value;input.dispatchEvent(new Event('input'));};
      const key=(node,key)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
      const prev=q('.concurrency-match-prev'),next=q('.concurrency-match-next');
      const count=()=>q('.concurrency-match-count').textContent;
      const current=()=>q('.concurrency-match[aria-pressed=true]');
      const direction=kind=>q('.concurrency-direction[data-kind='+kind+']');
      const calls=model.functions.find(fn=>fn.name==='publish').calls;
      type(entry,'worker');q('.concurrency-filter').click();q('.concurrency-handler-toggle').click();
      type(input,'publish ready');direction('give').click();
      const scope=q('.concurrency-scope');
      const rows=panel.finder.rows,indices=panel.finder.indices;
      direction('all').click();direction('give').click();
      check(indices===panel.finder.indices,'reuse positions while switching direction in one result set');
      all('.concurrency-match')[5].click();
      check(count()==='6 / 8' && q('.concurrency-next').disabled && !next.disabled,'group ends before the query does');
      next.click();
      check(count()==='7 / 8' && sent.at(-1).id===calls[6].id && sent.at(-1).preserveFocus &&
        current()===q('.concurrency-match') && q('.concurrency-object').textContent.includes('frame_ready'),'next match across objects');
      const selected=q('.concurrency-site[aria-pressed=true]');
      input.focus();key(input,'ArrowDown');
      check(count()==='8 / 8' && next.disabled && sent.at(-1).id===calls[7].id && document.activeElement===input &&
        selected===q('.concurrency-site[aria-pressed=true]') && indices===panel.finder.indices,'retain focus and reuse the card and index');
      const end=sent.length;key(input,'ArrowDown');check(sent.length===end,'no wrapping past the last match');
      prev.click();current().focus();key(current(),'ArrowUp');
      check(count()==='6 / 8' && current()===document.activeElement && sent.at(-1).id===calls[5].id,'back through a page boundary by keyboard');
      scope.click();type(input,'sensor_ready L4');type(entry,'none');q('.concurrency-filter').click();
      q('.concurrency-match').click();
      check(prev.disabled && next.disabled && count()==='1 / 1' && sent.at(-1).id===calls[0].id,'single result');
      history.go(-1);
      check(count()==='6 / 8' && input.value==='publish ready' && scope.getAttribute('aria-pressed')==='false' &&
        direction('give').getAttribute('aria-pressed')==='true' && entry.value==='worker' &&
        q('.concurrency-filter').getAttribute('aria-pressed')==='true' && q('.concurrency-accesses'),'restore both searches and filters');
      history.go(1);
      check(count()==='1 / 1' && input.value==='sensor_ready L4' && entry.value==='none' &&
        scope.getAttribute('aria-pressed')==='true' && rows===panel.finder.rows,'forward restores scoped query without rebuilding rows');
      history.go(-1);
      key(input,'Escape');panel.focus_file(calls[7].uri,calls[7].line,calls[7].column);
      q('.concurrency-overview').click();
      check(count()==='8 / 8' && current().textContent.includes('frame_ready'),'reopening follows the editor into another object');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'navigation fits a narrow pane');
      current().click();scope.click();current().click();
      history.go(-1);
      check(count()==='8 / 8' && scope.getAttribute('aria-pressed')==='false','same location with a new scope has its own history');
      history.go(1);
      check(count()==='2 / 2' && scope.getAttribute('aria-pressed')==='true','restore the scoped visit to the exact same call');
      scope.click();
      type(input,'ready');direction('decl').click();
      const sensor=model.objects.find(row=>row.name==='sensor_ready');
      panel.focus_file(sensor.uri,sensor.line,sensor.column);
      check(count()==='1 / 2' && current().textContent.includes('sensor_ready'),'follow a declaration from the editor');
      next.click();
      check(count()==='2 / 2' && q('.concurrency-object[aria-pressed=true]').textContent.includes('frame_ready'),'walk declarations, too');
      const before=sent.length;
      panel.update({...model,revision:8});prev.click();key(input,'ArrowUp');
      check(sent.length===before && !panel.finder.rows,'detached controls cannot reveal stale calls or initialize the new index');
    }});
});

test('object origins distinguish IRQs, shared handlers and unproven entries across navigation',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'K_SEM_DEFINE(other,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    'void produce(void) { post(); post(); k_sem_give(&other); }',
    'void receive(void) { k_sem_take(&done,K_FOREVER); }',
    'void relay(void) { post(); }',
    'void notify(void) { relay(); }',
    'void unknown(void) { k_sem_give(&done); }',
    'K_THREAD_DEFINE(worker_a,1024,produce,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(worker_b,1024,produce,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(consumer,1024,receive,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(ambiguous,1024,unknown,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,notify,0,0);'
  ].join('\n'))]);
  model.entries.find(entry=>entry.name==='ambiguous').targets.push(model.functions[0].id);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if(!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,x)=>sent.push({op,...x}),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const click=node=>{
        node.scrollIntoView({block:'center'});
        const box=node.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;
        const target=document.elementFromPoint(x,y);
        check(node.contains(target),'mouse target '+node.className);
        target.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,clientX:x,clientY:y}));
      };
      const origin=name=>all('.concurrency-origin').find(n=>n.querySelector('strong').textContent.includes(name));
      const source=name=>origin(name).parentElement.querySelector('.concurrency-origin-source');
      const hits=()=>all('.concurrency-match');
      click(q('.concurrency-origins'));
      const card=q('.concurrency-site'),irq=model.interrupts.bindings[0];
      const unknown=innerWidth<700?'入口待确认':'Unresolved entry';
      const badge=origin('worker_b').querySelector('[data-kind=give]');
      const sites=innerWidth<700?'2 处静态访问':'2 static access sites';
      check(badge.title===sites && badge.getAttribute('aria-label').includes(sites),'explain static sites even without column headers');
      check(all('.concurrency-origin').length===5 && !origin('ambiguous') && !source(unknown),'unresolved registration gets no source link');
      check(origin('worker_a').textContent.includes('post') && origin('worker_b').querySelector('[data-kind=give]').textContent.endsWith(' 2'),
        'count sites, not paths or other objects the handler can access');
      click(source('worker_b'));check(sent.at(-1).id===model.entries.find(e=>e.name==='worker_b').id,'exact thread registration');
      click(source('IRQ 7'));check(sent.at(-1).id===irq.id,'exact IRQ registration');
      panel.focus_file(irq.uri,irq.line,irq.column);
      check(card===q('.concurrency-site') && source('IRQ 7').classList.contains('concurrency-current'),
        'opening evidence keeps the object view on editor echo');
      const category=kind=>q('.concurrency-origin-type[data-kind='+kind+']'),input=q('.concurrency-origin-search');
      click(category('thread'));
      check(all('.concurrency-origin').length===3 && !origin(unknown),'only proven thread registrations');
      click(category('irq'));
      check(all('.concurrency-origin').length===1 && source('IRQ 7').classList.contains('concurrency-current'),'only the IRQ registration');
      click(category('thread'));
      input.value='worker_a';input.dispatchEvent(new Event('input'));
      click(origin('worker_a'));
      check(hits().length===2 && hits().every(n=>n.textContent.includes('post')) && all('.origin-access').length===1,
        'indirect helper accessed by thread');
      const produce=model.functions.find(fn=>fn.name==='produce'),options=()=>all('.concurrency-route-choice');
      check(options().length===2 && options()[0].textContent!==options()[1].textContent && !q('.concurrency-route-end'),
        'preview asks for a specific source column before completing the path');
      click(q('.concurrency-direction[data-kind=give]'));click(hits()[1]);
      const calls=model.functions.find(fn=>fn.name==='post').calls;
      check(sent.at(-1).id===calls[1].id && card===q('.concurrency-site'),'precise source and stable graph');
      click(options()[0]);check(sent.at(-1).id===produce.calls[0].id,'first same-line call');
      click(q('.concurrency-route-change'));click(options()[1]);
      check(sent.at(-1).id===produce.calls[1].id && sent.at(-1).preserveFocus,'change to the second call');
      click(q('.concurrency-route-handler'));check(sent.at(-1).id===produce.id,'handler definition');
      click(q('.concurrency-route-end'));check(sent.at(-1).id===calls[1].id,'path ends at the selected access');
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!input.value && all('.concurrency-origin').length===5 && category('all').getAttribute('aria-pressed')==='true',
        'Escape clears origin filters before closing the panel');
      click(category('irq'));
      click(origin('IRQ 7'));click(hits()[1]);
      const trail=()=>all('.concurrency-route-call'),relay=model.functions.find(fn=>fn.name==='relay');
      check(trail().length===2 && trail()[0].textContent.includes('relay') && trail()[1].textContent.includes('post'),'two direct steps');
      click(trail()[1]);check(sent.at(-1).id===relay.calls[0].id,'intermediate step opens the exact call in its parent');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'direct path fits a narrow pane');
      history.go(-1);
      check(input.value==='worker_a' && category('thread').getAttribute('aria-pressed')==='true' && all('.concurrency-origin').length===1,
        'restore both entry filters with the selected occurrence');
      check(origin('worker_a').getAttribute('aria-pressed')==='true' && hits()[1].getAttribute('aria-pressed')==='true',
        'the same site visited under another origin has distinct history');
      click(trail()[0]);check(sent.at(-1).id===produce.calls[1].id,'back restores a chosen call point');
      history.go(1);click(q('.concurrency-match-prev'));
      check(sent.at(-1).id===calls[0].id && origin('IRQ 7').getAttribute('aria-pressed')==='true','walk within IRQ evidence');
      const oldStep=trail()[1];
      click(q('.concurrency-route-end'));check(sent.at(-1).id===calls[0].id,'endpoint follows the new match');
      click(category('all'));click(origin('consumer'));
      check(!hits().length && q('.concurrency-direction[data-kind=give]').getAttribute('aria-pressed')==='true',
        'changing entry does not silently broaden an active direction');
      click(q('.concurrency-direction[data-kind=take]'));
      check(hits().length===1 && hits()[0].textContent.includes('receive'),'receive at the original object only');
      click(q('.concurrency-direction[data-kind=all]'));click(origin(unknown));
      check(hits().length===1 && hits()[0].textContent.includes('unknown'),'do not guess ambiguous roots');
      check(!q('.concurrency-entry-scope'),'unproven origins cannot link unrelated accesses across objects');
      check(q('.concurrency-route .concurrency-note') && !q('.concurrency-route button'),'no path asserted for unconfirmed sources');
      click(q('.concurrency-origin-clear'));
      check(!q('.origin-access') && hits().some(n=>n.textContent.includes('other')),'clearing the origin returns to the previous scope');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'the origin table fits the narrow panel');
      const stale=source('worker_a'),pick=origin('worker_a'),before=sent.length;
      panel.update({...model,revision:8});stale.click();pick.click();oldStep.click();
      check(!panel.finder.rows && sent.length===before,'discard stale origin controls');
    }});
});

test('compare two registration paths at the only access, retain call columns and return to the selected side',browser_required,async t=>{
  const model=view([file('src/display.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'void publish(void) { k_sem_give(&frame_ready); }',
    'void signal_frame(void) { publish(); }',
    'void writer(void) { signal_frame(); signal_frame(); }',
    'void irq_handler(void) { signal_frame(); }',
    'K_THREAD_DEFINE(display,1024,writer,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(renderer,1024,writer,0,0,0,5,0,0);',
    ...Array.from({length:12},(_,i)=>'IRQ_CONNECT('+i+',1,irq_handler,0,0);')
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const sides=()=>all('.concurrency-same-site .concurrency-compare-side');
      const selected=i=>sides()[i].querySelector('.concurrency-route-entry').textContent;
      const via=i=>sides()[i].querySelector('.concurrency-route-call');
      const writer=model.functions.find(fn=>fn.name==='writer').calls[1];
      const card=q('.concurrency-site');card.click();
      const toggle=q('.concurrency-compare-entries');
      check(toggle && !q('.concurrency-compare'),'one actual site can still have multiple entries');
      q('.concurrency-site-origin').click();all('.concurrency-route-choice')[1].click();
      const branch=q('.concurrency-route-call'),pin=panel.pinned,comparison=panel.finder.comparison;
      check(sent.at(-1).id===writer.id,'select second call');
      toggle.click();
      check(selected(0).includes('display') && selected(1).includes('IRQ 0') && via(0)===branch,
        'preserve the selected anchor and prefer an IRQ over another thread');
      check(sent.length===1 && panel.pinned===pin && !comparison.byRow && !panel.finder.rows &&
        !q('.concurrency-compared') && all('.diagram-edge').length===1,'no second access, search index or editor jump');
      check(all('.concurrency-join-source')[0].textContent.includes('signal_frame') && all('.concurrency-fork-source').length===1,
        'show the shared definition and one exact endpoint');
      const site=q('.concurrency-locate-site');
      site.click();
      const returnSite=q('.concurrency-shared-access');
      check(all('.concurrency-route-end.concurrency-located-call').length===2 && !q('.concurrency-fork-point') &&
        !q('.concurrency-shared-split') && !q('.concurrency-follow-split'),'locate both sites without inventing a split');
      q('.concurrency-other-fork').click();returnSite.click();
      check(sides()[1].contains(returnSite) && all('.concurrency-located-call').length===2 &&
        all('.concurrency-located-call').every(node=>node.textContent.includes('publish')),
        'trace the shared access to the previous call on the selected side');
      returnSite.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(all('.concurrency-route-end.concurrency-located-call').length===2 && sides()[1].contains(returnSite),
        'Escape goes back to the same access on both routes');
      q('.concurrency-return-fork').click();
      check(document.activeElement===site && !q('.concurrency-located-call') && sent.length===1 && panel.pinned===pin,
        'restore the summary without moving the editor');
      const filter=sides()[1].querySelector('input'),calls=via(1),joins=comparison.entries.joins.matches;
      filter.value='IRQ 11';filter.dispatchEvent(new Event('input'));
      sides()[1].querySelector('.concurrency-site-origin').click();
      check(selected(1).includes('IRQ 11') && via(1)===calls && comparison.entries.joins.matches===joins,
        'another IRQ with the same handler reuses both path and shared calls');
      const source=sides()[1].querySelector('.concurrency-route-entry');source.click();
      const irq=model.interrupts.bindings.at(-1);
      check(sent.at(-1).id===irq.id && sent.at(-1).preserveFocus,'open the exact registration');
      panel.focus_file(irq.uri,irq.line,irq.column);
      check(panel.pinned===pin && q('.concurrency-site')===card,'IRQ echo must not replace the pinned access');
      q('.concurrency-swap-entries').click();
      check(selected(0).includes('IRQ 11') && selected(1).includes('display') && sent.length===2,'swap without moving the editor');
      via(1).click();check(sent.at(-1).id===writer.id,'retain the original call column on swap');
      history.go(-1);
      check(selected(0).includes('display') && selected(1).includes('IRQ 11') && filter.value==='IRQ 11','restore comparison filter');
      history.go(1);
      check(selected(0).includes('IRQ 11') && selected(1).includes('display'),'forward to swapped paths');
      const follow=sides()[1].querySelector('.concurrency-follow-entry');follow.click();
      check(panel.finder.origin.selected.entry.name==='display' && q('.concurrency-match[aria-pressed=true]') &&
        sent.length===3,'follow the comparison registration into the overview without a reveal');
      q('.concurrency-back-site').click();
      check(document.activeElement===follow && selected(0).includes('IRQ 11') && selected(1).includes('display'),
        'return to the exact comparison side and restore focus');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'entry comparison fits a narrow pane');
      follow.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!q('.concurrency-same-site') && document.activeElement===toggle &&
        q('.concurrency-site-origin[aria-pressed=true]').textContent.includes('IRQ 11'),'escape leaves the current side selected');
      toggle.click();
      check(sides().length===2 && selected(0).includes('IRQ 11'),'reopen after collapsing');
      const old=q('.concurrency-swap-entries'),restore=panel.bookmark(true);
      panel.update({...model,revision:8,entries:model.entries.filter(entry=>entry.name!=='display')});
      old.click();source.click();toggle.click();
      check(!q('.concurrency-same-site') && sent.length===3,'ignore stale actions after rebuilding');
      check(restore() && !q('.concurrency-same-site'),'do not silently substitute a missing registration after refresh');
    }});
});

test('entry and access comparisons stay distinct across columns and a shared handler',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(work,0,1);',
    'void publish(void) { k_sem_give(&work); k_sem_give(&work); }',
    'void run(void) { '+'publish(); '.repeat(9)+'}',
    'K_THREAD_DEFINE(worker,512,run,0,0,0,4,0,0);',
    'IRQ_CONNECT(0,1,run,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>en,send:(op,msg)=>sent.push(msg)});
      document.body.append(panel.root);panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const side=i=>all('.concurrency-compare-side')[i];
      const choice=i=>side(i).querySelectorAll('.concurrency-route-choice');
      const call=i=>side(i).querySelector('.concurrency-route-call');
      const calls=model.functions.find(fn=>fn.name==='run').calls;
      const accesses=model.functions.find(fn=>fn.name==='publish').calls;
      q('.concurrency-site').click();
      const toggle=q('.concurrency-compare-entries'),compare=q('.concurrency-compare');
      toggle.click();
      check(choice(0).length===6 && choice(1).length===6 && !sent.length,'show both forks without assuming an execution path');
      check([0,1].every(i=>side(i).querySelector('.concurrency-route .concurrency-origin-pages').getClientRects().length),
        'keep call pagination visible on both fixed entries');
      choice(0)[1].click();choice(1)[0].click();
      check(call(0).textContent!==call(1).textContent && q('.concurrency-joins strong').textContent==='Shared handler',
        'two choices into one handler keep their own source columns');
      const before=call(0),second=call(1),data=panel.finder.comparison.entries.candidates;
      q('.concurrency-next').click();
      check(call(0)===before && call(1)===second && panel.finder.comparison.entries.candidates===data &&
        sent.at(-1).id===accesses[1].id && all('.concurrency-route-end').every(n=>n.textContent.includes('L2:'+(accesses[1].column+1))),
        'changing the occurrence reuses the entries and replaces both exact endpoints');
      q('.concurrency-swap-entries').click();call(0).click();call(1).click();
      check(sent.at(-2).id===calls[0].id && sent.at(-1).id===calls[1].id,'both source jumps follow their side after swap');
      compare.click();
      check(!q('.concurrency-same-site') && q('.concurrency-occurrence.concurrency-compared') &&
        toggle.getAttribute('aria-expanded')==='false','switch to two separate accesses');
      toggle.click();
      check(q('.concurrency-same-site') && !q('.concurrency-compared') && compare.getAttribute('aria-expanded')==='false',
        'return to a single pinned occurrence');
      q('.concurrency-object').click();
      check(!q('.concurrency-site-origins') && !q('.concurrency-same-site'),'do not leave controls on an unrelated selection');
    }});
});

test('object switches skip long runs and restore a registration-specific occurrence and call branch',browser_required,async t=>{
  const model=view([file('src/display.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'K_SEM_DEFINE(panel_ready,0,1);',
    'K_MUTEX_DEFINE(display_lock);',
    'void publish(void) {',
    ...Array(14).fill('  k_sem_give(&frame_ready);'),
    '  k_sem_give(&frame_ready); k_sem_give(&frame_ready);',
    '}',
    'void notify(void) { k_sem_give(&panel_ready); k_sem_give(&panel_ready); }',
    'void lock_display(void) { k_mutex_lock(&display_lock,K_NO_WAIT); }',
    'void dispatch(void) { publish(); publish(); notify(); notify(); lock_display(); }',
    'K_THREAD_DEFINE(writer,1024,dispatch,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(reader,1024,dispatch,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,dispatch,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const calls=name=>model.functions.find(fn=>fn.name===name).calls;
      const current=()=>panel.cards.get(panel.pinned)?.row;
      const filter=text=>{const input=q('.concurrency-find');input.value=text;input.dispatchEvent(new Event('input'));};
      const choose=i=>{picker.value=String(i);picker.dispatchEvent(new Event('change'));};
      const choices=()=>all('.concurrency-results .concurrency-route-choice');
      const route=()=>q('.concurrency-results .concurrency-route-call');
      const picker=q('.concurrency-switch select'),next=q('.concurrency-object-next'),prev=q('.concurrency-object-prev');
      const branch=call=>route()?.textContent.includes('L'+call.line+':'+(call.column+1));
      const page=()=>all('.concurrency-pages button')[1].click();
      check(q('.concurrency-switch').hidden,'no unrelated object switcher before tracking');
      q('.concurrency-trace-thread').click();
      const group=panel.finder.switcher.groups,first=picker.options[0];
      check(!q('.concurrency-switch').hidden && prev.disabled && picker.options.length===3 &&
        first.textContent.includes('frame_ready') && first.textContent.includes('16') && first.textContent.includes('src/display.c · L1'),
        'group registered accesses once and identify the declaration');
      page();page();all('.concurrency-match')[3].click();choices()[1].click();
      const initial=calls('publish').at(-1),other=calls('notify').at(-1),dispatch=calls('dispatch');
      check(current()===initial && branch(dispatch[1]),'begin on the second source column on a late page');
      const before=sent.length;
      next.click();
      check(current()===calls('notify')[0] && picker.value==='1' && sent.length===before+1 && sent.at(-1).preserveFocus,
        'jump to the first matching site of a distinct object');
      q('.concurrency-match-next').click();choices()[0].click();
      check(current()===other && branch(dispatch[2]),'remember an independent branch on object two');
      prev.click();
      check(current()===initial && branch(dispatch[1]) && picker.options[0]===first && panel.finder.switcher.groups===group &&
        q('.concurrency-match-count').textContent==='16 / 19','restore first occurrence and branch without replacing run index or options');
      picker.focus();picker.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'ArrowDown'}));
      check(current()===initial,'leave native picker arrow keys alone');
      choose(2);
      check(current()===calls('lock_display')[0] && next.disabled,'jump over an entire object');
      choose(1);
      check(current()===other && branch(dispatch[2]) && panel.finder.origin.selected.entry.name==='writer','restore second occurrence and path');
      history.go(-1);
      check(picker.value==='2' && current()===calls('lock_display')[0],'history follows object selection');
      history.go(1);
      check(picker.value==='1' && current()===other && branch(dispatch[2]),'forward preserves the exact call path');
      q('.concurrency-direction[data-kind=give]').click();
      check(picker.options.length===2 && next.disabled,'direction excludes the lock');
      filter('frame_ready');
      check(q('.concurrency-switch').hidden,'hide a single-object result');
      filter('ready');
      check(picker.options.length===2 && picker.value==='1','combine search and direction');
      q('.concurrency-origins').click();
      all('.concurrency-origin').find(n=>n.textContent.includes('reader')).click();
      prev.click();
      check(current()===calls('publish')[0] && !route() && choices().length===2,'never reuse a sibling registration choice');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'object picker fits the narrow layout');
      const count=sent.length;
      panel.update({...model,revision:8});next.click();choose(1);
      check(sent.length===count && !panel.finder.rows,'discard stale object controls');
    }});
});

test('seek distant access pages and return to the pinned route without losing an exact branch',browser_required,async t=>{
  const model=view([file('src/display.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'K_SEM_DEFINE(panel_ready,0,1);',
    'void publish(void) {',
    ...Array(78).fill('  k_sem_give(&frame_ready);'),
    '}',
    'void notify(void) { k_sem_give(&panel_ready); k_sem_give(&panel_ready); }',
    'void dispatch(void) { publish(); publish(); notify(); }',
    'K_THREAD_DEFINE(writer,1024,dispatch,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_diagram','project_concurrency'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const input=(node,value)=>{node.value=value;node.dispatchEvent(new Event('input'));};
      const key=(node,key)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const route=()=>q('.concurrency-results .concurrency-route-call');
      q('.concurrency-trace-thread').click();
      all('.concurrency-results .concurrency-route-choice')[1].click();
      const selected=route(),pin=panel.pinned,events=sent.length,indices=panel.finder.indices;
      const slider=q('.concurrency-results>.concurrency-page-seek input'),back=q('.concurrency-locate-match');
      const first=q('.concurrency-match');
      slider.focus();key(slider,'ArrowUp');key(slider,'ArrowDown');
      for (let page=2;page<=14;page++) input(slider,page);
      check(selected && selected===route() && q('.concurrency-match')===first && back.hidden && slider.max==='14' &&
        slider.title.includes('panel_ready') && slider.title.includes('L83:') && sent.length===events,
        'preview only the page boundaries without walking matches or rendering the path');
      key(slider,'Escape');
      check(slider.value==='1' && !panel.finder.body.hidden,'cancel only the drag preview');
      input(slider,14);slider.dispatchEvent(new Event('change'));
      check(route().textContent.includes('notify') && !back.hidden && back.title.includes('frame_ready') &&
        all('.concurrency-match').length===2 && document.activeElement===slider,'preview another function without committing');
      back.click();
      check(slider.value==='1' && back.hidden && route()===selected && panel.finder.indices===indices &&
        document.activeElement===q('.concurrency-match[aria-pressed=true]') && panel.pinned===pin && sent.length===events,
        'return to the exact retained path and matching row without moving the editor');
      const search=value=>input(q('.concurrency-find'),value);
      search('notify');
      check(route()?.textContent.includes('notify') && back.hidden,'preview an unrelated function when the pin is filtered out');
      search('');
      check(route()===selected && panel.pinned===pin && sent.length===events,
        'clearing a filter restores the exact second call without opening the editor');
      check(panel.finder.indices===indices,'restore the grouped access index with the pinned path');
      q('.concurrency-results .concurrency-route-change').click();
      const cancel=q('.concurrency-results .concurrency-route-cancel');
      search('absent');
      check(!route() && !q('.concurrency-match'),'allow an empty result during a branch edit');
      search('notify');search('');
      check(cancel===q('.concurrency-results .concurrency-route-cancel'),'a temporary filter preserves edits');
      const rows=panel.finder.items;
      search('publish L4');search('publish L40');
      check(q('.concurrency-match').textContent.includes('L40:'),'extending an exact location expands the candidate set again');
      search('');
      check(panel.finder.items===rows && panel.finder.indices===indices,'reuse rows and positions on the same scope');
      input(slider,14);slider.dispatchEvent(new Event('change'));
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'access preview and locator fit narrow panels');
      back.click();
      check(cancel===q('.concurrency-results .concurrency-route-cancel'),'keep a pending branch edit intact');
      cancel.click();
      input(slider,2);slider.dispatchEvent(new Event('change'));
      all('.concurrency-results .concurrency-route-choice')[0].click();
      const preview=route().title;
      q('.concurrency-match').click();
      check(route().title===preview && slider.value==='2' && back.hidden,'opening the first match commits its preview branch');
      const visited=sent.length;
      input(q('.concurrency-find'),'notify');
      check(back.hidden && slider.parentElement.hidden && all('.concurrency-match').length===2,
        'an excluded pin cannot replace a new search');
      for (let i=0;i<18;i++) search('publish L'+(i+4));
      check(panel.finder.recentResults.length<=8,'retain a bounded number of result sets');
      panel.update({...model,revision:8});back.click();
      check(!panel.finder.rows && !panel.finder.recentResults && sent.length===visited,
        'detached actions cannot jump or index another revision');
    }});
});

test('large object sets defer picker options, reuse them on visits and bound saved positions',browser_required,async t=>{
  const model=view([file('src/sensors.c',[
    ...Array.from({length:70},(_,i)=>'K_SEM_DEFINE(event_'+i+',0,1);'),
    'void collect(void) {',
    ...Array.from({length:70},(_,i)=>'  k_sem_give(&event_'+i+');'),
    '}',
    'IRQ_CONNECT(7,1,collect,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>en,send:()=>{}});
      document.body.append(panel.root);panel.update(model);
      const q=s=>panel.root.querySelector(s);
      q('.concurrency-origins').click();q('.concurrency-origin').click();q('.concurrency-entry-scope').click();
      const {switcher}=panel.finder,{pick}=switcher;
      check(pick.options.length===1 && switcher.groups.size===70,'build just the current option before focus');
      q('.concurrency-object-next').click();
      check(pick.options.length===1 && pick.selectedOptions[0].textContent.includes('event_1 '),'move across objects without expanding the picker');
      pick.focus();
      const first=pick.options[0];
      check(pick.options.length===70 && pick.value==='1','expand on native focus at the current object');
      for (let i=2;i<70;i++) {
        pick.value=String(i);pick.dispatchEvent(new Event('change'));
      }
      check(pick.options[0]===first && switcher.visits.size===64 && q('.concurrency-object strong').textContent==='event_69',
        'reuse options while evicting older object visits');
      const input=q('.concurrency-find');
      input.value='event_2';input.dispatchEvent(new Event('input'));
      check(pick.value==='-1' && pick.selectedOptions[0].disabled,'keep other objects unselected if filters exclude the current one');
      q('.concurrency-object-next').click();
      check(pick.value==='0' && q('.concurrency-object strong').textContent==='event_2','first remaining object after filtering');
    }});
});

test('one registration follows its own reachable accesses across objects, filters, pages and history',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'K_SEM_DEFINE(panel_ready,0,1);',
    'K_MUTEX_DEFINE(display_lock);',
    'void publish(void) {',
    ...Array(6).fill('  k_sem_give(&frame_ready);'),
    '  k_sem_give(&panel_ready); k_sem_give(&panel_ready);',
    '}',
    'void lock_display(void) { k_mutex_lock(&display_lock,K_NO_WAIT); }',
    'void dispatch(void) { lock_display(); publish(); publish(); }',
    'void unrelated(void) { k_sem_give(&panel_ready); }',
    'K_THREAD_DEFINE(worker,1024,dispatch,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(reader,1024,unrelated,0,0,0,5,0,0);',
    ...Array.from({length:14},(_,i)=>'IRQ_CONNECT('+i+',1,dispatch,0,0);')
  ].join('\n')),file('src/other.c','K_SEM_DEFINE(panel_ready,0,1);\nvoid other(void) { k_sem_give(&panel_ready); }')]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,x)=>sent.push(x),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const query=(name,value)=>{const input=q(name);input.value=value;input.dispatchEvent(new Event('input'));};
      const selected=()=>q('.concurrency-match[aria-pressed=true]');
      const scope=()=>q('.concurrency-entry-scope'),direction=kind=>q('.concurrency-direction[data-kind='+kind+']');
      const origin=()=>q('.concurrency-origin-clear').textContent,active=()=>scope()?.getAttribute('aria-pressed')==='true';
      const calls=model.functions.find(fn=>fn.name==='publish').calls;
      const dispatch=model.functions.find(fn=>fn.name==='dispatch');
      q('.concurrency-origins').click();query('.concurrency-origin-search','IRQ 12');q('.concurrency-origin').click();
      check(!active() && panel.finder.items.length===6 && !sent.length,'origin starts at the current object only');
      const first=panel.finder.items[0],hidden=[...panel.data.objects.values()].find(obj=>obj.decl?.path==='src/other.c');
      const sites=hidden.sites;
      Object.defineProperty(hidden,'sites',{get(){throw Error('eager indexing of an unrelated object');},configurable:true});
      scope().click();
      check(active() && document.activeElement===scope() && q('.concurrency-origin-panel').hidden &&
        !sent.length && panel.finder.items.length===9 && panel.finder.items.includes(first) && panel.finder.summary.textContent.startsWith('3 '),
        'only reachable sites, shared search records, no source jump or duplicated paths');
      query('.concurrency-find','ready publish');direction('give').click();
      check(panel.finder.items.length===8 && panel.finder.summary.textContent.startsWith('2 '),'query and direction span objects');
      const index=panel.finder.indices;
      all('.concurrency-match')[5].click();all('.concurrency-route-choice')[1].click();
      q('.concurrency-match-next').click();
      check(sent.at(-1).id===calls[6].id && sent.at(-1).preserveFocus && panel.finder.indices===index &&
        q('.concurrency-match-count').textContent==='7 / 8' && selected().textContent.includes('panel_ready') &&
        q('.concurrency-object').textContent.includes('panel_ready') && all('.origin-access').length===1 &&
        origin().includes('IRQ 12') && q('.concurrency-results .concurrency-route-call'),'same path and registration across page and object');
      q('.concurrency-results .concurrency-route-call').click();
      check(sent.at(-1).id===dispatch.calls[2].id,'the chosen call into the common helper stays selected');
      q('.concurrency-origins').click();
      check(q('.concurrency-origin-search').value==='IRQ 12' && q('.concurrency-origin[aria-pressed=true]'),'origin filters survive');
      query('.concurrency-origin-search','worker');q('.concurrency-origin').click();
      check(active() && origin().includes('worker') && panel.finder.indices===index,'reuse the handler index for another registration');
      q('.concurrency-results .concurrency-route-entry').click();
      check(sent.at(-1).id===model.entries.find(row=>row.name==='worker').id,'registration link follows the new entry');
      scope().click();selected().click();
      check(!active() && panel.finder.items.length===2 && panel.finder.summary.hidden,'limit to the newly selected object');
      history.go(-1);
      check(active() && origin().includes('IRQ 12') && q('.concurrency-match-count').textContent==='7 / 8' &&
        q('.concurrency-find').value==='ready publish','back restores the prior exact entry and scope');
      history.go(1);check(!active() && origin().includes('worker'),'forward restores the local visit');
      scope().click();query('.concurrency-find','');direction('all').click();
      all('.concurrency-results .concurrency-route-choice')[1].click();
      q('.concurrency-match-prev').click();
      check(q('.concurrency-results .concurrency-route-call') && selected().textContent.includes('frame_ready'),
        'crossing objects must not preview an unrelated first match and reset a chosen branch');
      direction('lock').click();q('.concurrency-match').click();
      check(q('.concurrency-object').textContent.includes('display_lock') && selected() && origin().includes('worker') &&
        q('.concurrency-results .concurrency-route-call').textContent.includes('lock_display'),'different function has its own path');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'entry controls fit a narrow pane');
      Object.defineProperty(hidden,'sites',{value:sites});
      const stale=scope(),count=sent.length;
      panel.update({...model,revision:8});stale.click();
      check(!panel.finder.rows && !scope() && count===sent.length,'detached buttons cannot reopen a previous model');
    }});
});

test('a pinned access compares only its own static registrations and keeps the exact path across origin changes',browser_required,async t=>{
  const model=view([file('src/candidates.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    'void publish(void) { post(); post(); }',
    'void notify(void) { post(); }',
    'void wait(void) { k_sem_take(&done, K_FOREVER); }',
    'void unknown(void) { k_sem_give(&done); }',
    ...Array.from({length:7},(_,i)=>'K_THREAD_DEFINE(thread_'+i+',1024,publish,0,0,0,5,0,0);'),
    'K_THREAD_DEFINE(consumer,1024,wait,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,notify,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const entries=()=>all('.concurrency-site-origin');
      const path=kind=>q('.concurrency-site-origins .concurrency-route-'+kind);
      const fn=name=>model.functions.find(fn=>fn.name===name);
      const card=all('.concurrency-site').find(n=>n.textContent.includes('post'));
      card.click();
      const pager=all('.concurrency-site-origins .concurrency-origin-pages button');
      check(entries().length===6 && pager[0].disabled && !path('entry') &&
        q('.concurrency-site-origins strong').textContent.endsWith('1–6 / 8'),'bounded page for the selected function only');
      check(!panel.finder.rows && !panel.finder.origin.origins && !sent.length,'no search index, origin matrix or source jump');
      const first=entries()[0];
      first.click();
      const choices=all('.concurrency-route-choice');
      check(choices.length===2 && !sent.length,'show both repeated call columns on demand');
      choices[1].click();
      check(sent.at(-1).id===fn('publish').calls[1].id,'open second caller');
      entries()[1].click();
      check(path('entry').textContent.includes('thread_1') && path('end') && sent.length===1,
        'two registrations of the same handler can compare the same branch');
      q('.concurrency-next').click();
      check(sent.at(-1).id===fn('post').calls[1].id && first===entries()[0],'step to the next access without rebuilding registrations');
      const wire=all('.diagram-edge').find(node=>node.dataset.tip.includes('post'));
      wire.querySelector('.diagram-hit').dispatchEvent(new MouseEvent('click',{bubbles:true}));
      check(first===entries()[0] && path('end') && wire.getAttribute('aria-pressed')==='true','wire and card share the preview');
      path('end').click();
      check(sent.at(-1).id===fn('post').calls[1].id && sent.at(-1).preserveFocus,'end of route opens precise selected column');
      pager[1].click();
      check(entries().length===2 && !pager[2].hidden && !entries().some(n=>n.textContent.includes('consumer')),
        'paging keeps the current entry reachable and excludes the unrelated consumer');
      pager[2].click();
      check(document.activeElement===entries()[1],'recover selected entry without changing its route');
      pager[1].click();
      entries().find(n=>n.dataset.kind==='irq').click();
      check(path('handler').textContent.includes('notify') && sent.length===3,'new root resets choices without navigating');
      const irq=model.interrupts.bindings[0];
      path('entry').click();panel.focus_file(irq.uri,irq.line,irq.column);
      check(sent.at(-1).id===irq.id && wire.getAttribute('aria-pressed')==='true','IRQ editor echo retains the selected wire');
      history.go(-1);
      path('call').click();
      check(sent.at(-1).id===fn('publish').calls[1].id && entries()[1].getAttribute('aria-pressed')==='true',
        'history restores registration, branch and access at the same line');
      history.go(1);
      check(entries().length===2 && path('entry').textContent.includes('IRQ 7'),'forward restores the other page');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1 && !panel.finder.rows,'narrow panel and lazy search');
      path('entry').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!path('end') && document.activeElement===entries()[1],'Escape folds just the preview and restores focus');
      q('.concurrency-origins').click();
      const filter=q('.concurrency-origin-search');
      filter.value='consumer';filter.dispatchEvent(new Event('input'));
      q('.concurrency-origin').click();
      entries()[0].click();
      check(filter.value==='consumer' && q('.concurrency-origin[aria-pressed=true]').textContent.includes('consumer') &&
        q('.concurrency-match').textContent.includes('wait') && path('entry').textContent.includes('thread_6'),
        'site path comparisons leave object-wide filters intact');
      entries()[1].click();
      const old=entries()[0],step=path('end'),count=sent.length;
      all('.concurrency-site').find(n=>n.textContent.includes('unknown')).click();
      check(!entries().length && !path('entry') && q('.concurrency-site-origins strong'),'no guessed paths');
      old.click();step.click();pager[0].click();
      check(!entries().length && sent.length===count,'detached steps cannot target a different site');
    }});
});

test('follow either exact site registration into the overview and return to both paths after a different object',browser_required,async t=>{
  const model=view([file('src/follow.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'K_SEM_DEFINE(panel_ready,0,1);',
    'void publish(void) { k_sem_give(&frame_ready); k_sem_give(&frame_ready); }',
    'void receive(void) { k_sem_take(&frame_ready,K_NO_WAIT); k_sem_take(&frame_ready,K_NO_WAIT); }',
    'void process(void) {',
    ...Array(6).fill('  k_sem_give(&panel_ready);'),
    '  publish(); publish(); receive(); receive();',
    '}',
    'K_THREAD_DEFINE(worker,1024,process,0,0,0,5,0,0);',
    ...Array.from({length:14},(_,i)=>'IRQ_CONNECT('+i+',1,process,0,0);')
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const query=(name,value)=>{const input=q(name);input.value=value;input.dispatchEvent(new Event('input'));};
      const left='.concurrency-compare-side:first-child ',right='.concurrency-compare-side:last-child ';
      const calls=name=>model.functions.find(fn=>fn.name===name).calls;
      const pos=row=>'L'+row.line+':'+(row.column+1);
      const follow='.concurrency-follow-entry',back=q('.concurrency-back-site');
      const hit=()=>q('.concurrency-match[aria-pressed=true]');
      const show=(side,text)=>{
        query(side+'.concurrency-entry-search',text);
        q(side+'.concurrency-site-origin').click();
        all(side+'.concurrency-route-choice')[1].click();
      };
      all('.concurrency-site').find(n=>n.textContent.includes('publish')).click();
      check(back.hidden && q(follow).hidden,'no selection, no shortcut');
      q('.concurrency-next').click();
      show('','worker');
      const pin=panel.pinned,count=sent.length;
      q(follow).click();
      check(!back.hidden && sent.length===count && panel.pinned===pin && document.activeElement===hit() &&
        hit().textContent.includes(pos(calls('publish')[1])) && q('.concurrency-match-count').textContent==='8 / 10' &&
        q('.concurrency-results .concurrency-route-call').textContent.includes(pos(calls('process')[7])),
        'focus the exact match and keep a specific call into its handler without opening source');
      check(!panel.finder.origin.origins && !q('.concurrency-origin'),'the entire origin table stays lazy');
      q('.concurrency-origins').click();
      check(q('.concurrency-origin[aria-pressed=true]').textContent.includes('worker'),'opening the table resolves its selected row');
      back.click();
      check(back.hidden && q('.concurrency-results').hidden && q('.concurrency-origin-panel').hidden &&
        document.activeElement===q(follow) && sent.length===count,'return to the prior closed overview and site focus');
      query('.concurrency-find','publish');q('.concurrency-direction[data-kind=give]').click();
      q('.concurrency-compare').click();
      all('.concurrency-comparison .concurrency-walk button')[1].click();
      show(right,'IRQ 12');
      const paths=JSON.stringify(panel.finder.comparison.snapshot()),messages=sent.length;
      q(right+follow).click();
      check(!q('.concurrency-find').value && !back.hidden && q('.concurrency-match-count').textContent==='10 / 10' &&
        hit().textContent.includes(pos(calls('receive')[1])) && q('.concurrency-results .concurrency-route-entry').textContent.includes('IRQ 12') &&
        q('.concurrency-results .concurrency-route-call').textContent.includes(pos(calls('process')[9])) &&
        sent.length===messages,'comparison follows its own IRQ and branch despite the previous query');
      q('.concurrency-origins').click();
      check(q('.concurrency-origin[aria-pressed=true]')?.textContent.includes('IRQ 12') &&
        q('.concurrency-origin-count').textContent==='13–15 / 15','opening origins lands on the selected registration page');
      q('.concurrency-origins').click();
      query('.concurrency-find','panel_ready');q('.concurrency-match').click();
      check(q('.concurrency-object').textContent.includes('panel_ready') && !panel.finder.origin.origins,'cross-object follow stays lazy');
      back.click();
      check(panel.pinned===pin && JSON.stringify(panel.finder.comparison.snapshot())===paths &&
        q('.concurrency-find').value==='publish' && q('.concurrency-direction[data-kind=give][aria-pressed=true]') &&
        document.activeElement===q(right+follow) && sent.length===messages+1,'restore both positions, queries, routes and focus without a reveal');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'follow and return fit a narrow pane');
      const stale=q(left+follow);stale.click();panel.update({...model,revision:8});
      back.click();stale.click();
      check(!panel.finder.rows && q('.concurrency-back-site').hidden && sent.length===messages+1,'a new revision cannot use stale shortcuts');
    }});
});

test('switching registrations and occurrence columns reuses a long route until its handler changes',browser_required,async t=>{
  const depth=48;
  const model=view([file('src/chain.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    ...Array.from({length:depth},(_,i)=>'void stage_'+i+'(void) { '+(i?'stage_'+(i-1):'post')+'(); }'),
    'K_THREAD_DEFINE(first,1024,stage_47,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(second,1024,stage_47,0,0,0,6,0,0);',
    'IRQ_CONNECT(9,1,stage_4,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:{model,depth},exercise:({model,depth})=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const entries=()=>all('.concurrency-site-origin'),calls=()=>all('.concurrency-route-call');
      q('.concurrency-site').click();
      const threads=entries().filter(node=>node.dataset.kind==='thread');
      const route=panel.data.route;
      let visits=0;
      panel.data.route=(...args)=>{visits++;return route(...args);};
      threads[0].click();
      const first=q('.concurrency-route-entry'),end=q('.concurrency-route-end'),original=calls();
      check(original.length===depth && visits===1,'one initial walk');
      for (let i=1;i<=25;i++) threads[i%2].click();
      check(visits===1 && original.every(node=>node.isConnected) && !sent.length,'25 switches do not walk or rebuild 48 calls');
      first.click();check(!sent.length,'replaced registration is inert');
      q('.concurrency-route-entry').click();
      check(sent.at(-1).id===model.entries.find(row=>row.name==='second').id,'new entry links to its own registration');
      q('.concurrency-next').click();
      const count=sent.length;
      end.click();
      check(count===sent.length && visits===1 && original[0]===calls()[0],'only the endpoint changes');
      q('.concurrency-route-end').click();
      check(sent.at(-1).id===model.functions.find(fn=>fn.name==='post').calls[1].id,'new endpoint opens the second column');
      entries().find(node=>node.dataset.kind==='irq').click();
      check(visits===2 && calls().length===5 && !original[0].isConnected,'a different handler rebuilds its own path');
    }});
});

test('switching handlers restores each side’s own exact choices without scanning the fork again',browser_required,async t=>{
  const model=view([file('src/signal.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    'void process(void) { '+ 'dispatch(); '.repeat(48)+'}',
    'void interrupt(void) { dispatch(); dispatch(); }',
    'K_THREAD_DEFINE(worker,1024,process,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,interrupt,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);panel.update(model);
      const q=s=>panel.root.querySelector(s);
      q('.concurrency-site').click();q('.concurrency-compare').click();
      const {finder}=panel,{left,right}=finder.comparison,pin=panel.pinned;
      const pick=(side,kind)=>side.querySelector('.concurrency-site-origin[data-kind='+kind+']').click();
      const via=side=>side.querySelector('.concurrency-route-call');
      const at=site=>'L'+site.line+':'+(site.column+1);
      const calls=model.functions.find(fn=>fn.name==='process').calls;
      const worker=(side,index)=>{
        pick(side,'thread');
        const search=side.querySelector('.concurrency-route input');
        search.value=at(calls[index]);search.dispatchEvent(new Event('input'));
        side.querySelector('.concurrency-route-choice').click();
      };
      worker(left,0);worker(right,47);
      const branch=via(left),stale=via(right);
      pick(right,'irq');
      check(!via(right),'unvisited handlers still require a choice');
      right.querySelectorAll('.concurrency-route-choice')[1].click();
      const irq=via(right).textContent,before=sent.length;
      const viaKey=finder.via_key.bind(finder);
      let reads=0;
      finder.via_key=site=>{reads++;return viaKey(site);};
      for (let i=0;i<5;i++) {
        pick(right,'thread');
        check(via(right).textContent.includes(at(calls[47])) && via(left)===branch &&
          via(left).textContent.includes(at(calls[0])),'both columns survive independently');
        pick(right,'irq');
        check(via(right).textContent===irq,'restore the second IRQ call');
      }
      stale.click();
      check(reads<=10 && sent.length===before && panel.pinned===pin,'large fork uses the cached lookup, no reveal or pin change');
      pick(right,'thread');
      via(right).click();check(sent.at(-1).id===calls[47].id,'the restored link still opens the exact call');
      q('.concurrency-compare').click();q('.concurrency-compare').click();
      pick(right,'thread');
      check(!via(right) && right.querySelector('.concurrency-route-choice'),'ending the comparison releases the peer choices');
    }});
});

test('returning to a comparison card reuses its filtered entries and selected call column',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void consume(void) { k_sem_take(&done,K_FOREVER); }',
    'void route(void) { consume(); consume(); }',
    ...Array.from({length:9},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,route,0,0,0,5,0,0);'),
    'IRQ_CONNECT(7,1,route,0,0);',
    ...Array.from({length:19},(_,i)=>'void wait_'+i+'(void) { k_sem_take(&done,K_NO_WAIT); }\n'+
      'K_THREAD_DEFINE(reader_'+i+',1024,wait_'+i+',0,0,0,5,0,0);')
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s);
      const right=part=>q('.concurrency-compare-side:last-child .concurrency-'+part);
      const type=(input,value)=>{input.value=value;input.dispatchEvent(new Event('input'));};
      q('.concurrency-site').click();
      q('.concurrency-compare').click();
      const pair=panel.finder.comparison,pin=panel.pinned;
      const filter=right('entry-search');
      type(filter,'worker_');
      pair.other.next.click();
      right('site-origin').click();
      pair.right.querySelectorAll('.concurrency-route-choice')[1].click();
      const column=right('route-call').textContent,matches=pair.other.filter.matches;
      const chosen=right('site-origin[aria-pressed=true]').textContent;
      check(chosen.includes('worker_6') && column.includes('L4:31'),'select a second-page entry and second call on one line');
      const count=sent.length;
      pair.next.click();
      right('site-origin').click();
      pair.prev.click();
      check(pair.other.filter.matches===matches && filter.value==='worker_' && pair.other.start===6 &&
        right('site-origin[aria-pressed=true]').textContent===chosen && right('route-call').textContent===column &&
        panel.pinned===pin && sent.length===count,'reuse filtered results, exact registration and branch without an editor jump');
      pair.next.click();
      check(right('site-origin[aria-pressed=true]').textContent.includes('reader_0'),'the other card retains its own selection');
      pair.choose.click();
      type(pair.picker.input,'IRQ 7');
      pair.picker.list.querySelector('button').click();
      check(right('site-origin[aria-pressed=true]').textContent.includes('IRQ 7') && !filter.value &&
        right('route-choice'),'a more specific search supersedes prior selections');
      pair.clear.click();
      for(let i=0;i<19;i++) {
        pair.next.click();
        if (!right('site-origin[aria-pressed=true]')) right('site-origin').click();
      }
      check(pair.recentPeers.size===16 && panel.root.scrollWidth<=panel.root.clientWidth+1,'bound the comparison cache');
      pair.toggle.click();pair.toggle.click();
      check(!pair.recentPeers && !right('site-origin[aria-pressed=true]'),'ending the comparison forgets local entries');
    }});
});

test('compare exact accesses across lanes and swap their independent static paths without moving the original pin',browser_required,async t=>{
  const model=view([file('src/check.c',[
    'K_SEM_DEFINE(done,0,1);',
    'K_SEM_DEFINE(other,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    'void publish(void) { post(); post(); }',
    'void notify(void) { post(); }',
    'void wait(void) { k_sem_take(&done,K_FOREVER); k_sem_take(&done,K_NO_WAIT); k_sem_take(&other,K_NO_WAIT); }',
    'void unknown(void) { k_sem_give(&done); }',
    'K_THREAD_DEFINE(worker,1024,publish,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(consumer,1024,wait,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,notify,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const sides=()=>all('.concurrency-compare-side');
      const side=(index,part)=>sides()[index].querySelector('.concurrency-'+part);
      const left=part=>side(0,part),right=part=>side(1,part);
      const toggle=q.bind(null,'.concurrency-compare');
      const filter=kind=>q('.concurrency-comparison button[data-kind='+kind+']');
      const next=()=>all('.concurrency-comparison .concurrency-walk button')[1];
      const calls=name=>model.functions.find(row=>row.name===name).calls;
      const pos=row=>'L'+row.line+':'+(row.column+1);
      const give=calls('post')[1],[take,also,other]=calls('wait');
      const node=all('.concurrency-site').find(el=>el.textContent.includes('post'));
      const peer=all('.concurrency-site').find(el=>el.textContent.includes('wait'));
      node.click();q('.concurrency-next').click();
      q('.concurrency-site-origin[data-kind=thread]').click();
      all('.concurrency-route-choice')[1].click();
      const registration=q('.concurrency-site-origin'),step=q('.concurrency-route-call');
      const pin=panel.pinned,entry=sent.length;
      check(!panel.finder.comparison.byRow && !q('.concurrency-comparison'),'no comparison cost before opening');
      toggle().click();
      check(left('site-origin')===registration && left('route-call')===step && left('route-end').textContent.includes(pos(give)),
        'the original selected column and branch survive opening');
      check(right('compare-title').textContent.includes(pos(take)) && filter('all').textContent.endsWith(' 4') &&
        filter('take').textContent.endsWith(' 2'),'prefer opposite lane, excluding the original occurrence and other objects');
      const lookup=panel.finder.comparison.byRow;
      const [a,b]=sides().map(el=>el.getBoundingClientRect());
      check(innerWidth<700?b.top>=a.bottom:b.left>=a.right,'stack only in narrow panes');
      filter('take').click();
      right('site-origin').click();
      const peerRoot=right('site-origin');
      next().click();
      check(right('site-origin')===peerRoot && right('route-end').textContent.includes(pos(also)) &&
        peer.querySelector('.concurrency-position').textContent===pos(also),'second column updates card and route together');
      panel.draw_wires();
      check(q('.diagram-edge.concurrency-compared').dataset.tip.includes(pos(also)) &&
        node.getAttribute('aria-pressed')==='true' && left('route-call')===step && next().disabled &&
        panel.pinned===pin && sent.length===entry,'stepping only previews the exact other wire');
      check(lookup===panel.finder.comparison.byRow && !panel.finder.rows && !panel.finder.origin.origins,
        'reuse object-local ranks without building the search or origin tables');
      toggle().click();
      check(peer.querySelector('.concurrency-position').textContent===pos(take) && !q('.concurrency-compared') &&
        q('.concurrency-route-call')===step,'closing reverts temporary card labels without losing selected route');
      history.go(-1);
      right('route-end').click();
      check(sent.at(-1).id===also.id && sent.at(-1).preserveFocus && left('route-end').textContent.includes(pos(also)) &&
        right('route-call').textContent.includes(pos(calls('publish')[1])) && peer.getAttribute('aria-pressed')==='true',
        'jump swaps exact columns and their selected paths');
      panel.focus_file(also.uri,also.line,also.column);
      history.go(-1);
      check(filter('take').getAttribute('aria-pressed')==='true' && right('route-end').textContent.includes(pos(also)) &&
        left('route-end').textContent.includes(pos(give)),'history restores both selected sites and the direction');
      filter('give').click();
      check(q('.concurrency-occurrence.concurrency-compared').textContent===pos(calls('post')[0]) &&
        !q('.diagram-edge.concurrency-compared'),'a comparison in the same group marks the occurrence instead');
      const exchange=()=>q('.concurrency-swap-accesses').click(),sentBefore=sent.length;
      exchange();
      check(left('compare-title').textContent.includes(pos(calls('post')[0])) &&
        right('route-call').textContent.includes(pos(calls('publish')[1])) &&
        q('.concurrency-occurrence.concurrency-compared').textContent===pos(give),
        'exchange two occurrences on one card and keep the original branch on its new side');
      exchange();
      check(panel.pinned===pin && sent.length===sentBefore && left('route-end').textContent.includes(pos(give)) &&
        left('route-call').textContent.includes(pos(calls('publish')[1])),'swap back without opening a source file');
      next().click();
      check(!right('site-origin') && right('compare-title').textContent.includes('unknown'),'never invent an entry');
      check(!q('[data-group=current]') && q('.concurrency-entry-comparison').textContent.includes(
        innerWidth<700?'无法判断':'unknown'),'an unresolved side cannot prove exclusive reachability');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'two independent paths fit in the pane');
      next().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!q('.concurrency-comparison') && document.activeElement===toggle(),'Escape returns focus to compare');
      const unknown=all('.concurrency-site').find(el=>el.textContent.includes('unknown'));
      unknown.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
      const compare=innerWidth<700?'与当前访问对照':'Compare with current access';
      [...document.querySelectorAll('[role=menuitem]')].find(el=>el.textContent===compare).click();
      check(panel.pinned===pin && right('compare-title').textContent.includes('unknown'),'choose another peer directly from a card');
      const old=right('compare-title').querySelector('button'),count=sent.length;
      panel.focus_file(other.uri,other.line,other.column);
      old.click();
      check(!toggle() && !q('.concurrency-comparison') && sent.length===count,'different object closes comparison and single site offers no peer');
    }});
});

test('choose a comparison by access column and exact IRQ without replacing the current path',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void produce(void) { post(); }',
    'void observe(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void collect(void) {',
    ...Array.from({length:96},()=> '  k_sem_take(&done,K_NO_WAIT); k_sem_take(&done,K_NO_WAIT);'),
    '}',
    'void interrupt(void) { collect(); }',
    'void dispatch(void) { collect(); }',
    'K_THREAD_DEFINE(writer,1024,produce,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(reader,1024,dispatch,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,interrupt,0,0);',
    'IRQ_CONNECT(70,1,interrupt,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const right=part=>q('.concurrency-compare-side:last-child .concurrency-'+part);
      const button=()=>q('.concurrency-choose-peer');
      const input=()=>q('.concurrency-peer-picker input');
      const items=()=>all('.concurrency-peer-picker .concurrency-match');
      const type=query=>{input().value=query;input().dispatchEvent(new Event('input'));};
      const key=key=>input().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const coords=row=>'L'+row.line+':'+(row.column+1);
      const last=model.functions.find(fn=>fn.name==='collect').calls.at(-1);
      all('.concurrency-site').find(node=>node.textContent.includes('post')).click();
      q('.concurrency-site-origin').click();q('.concurrency-compare').click();
      const pair=panel.finder.comparison,pin=panel.pinned,current=q('.concurrency-route-call'),count=sent.length;
      const initial=pair.peer;
      check(!pair.picker && !initial.text,'no comparison search or text index before use');
      button().click();
      check(document.activeElement===input() && items().length===6 && !initial.text,'unfiltered page needs no search text');
      q('.concurrency-peer-picker .concurrency-entry-filter button:last-child').click();
      check(items().length===6 && !items().some(n=>n.getAttribute('aria-pressed')==='true'),'next six peer candidates only');
      const picker=pair.picker,seek=picker.seek.input;
      const skip=items()[0];
      check(seek.max==='33' && !picker.seek.root.hidden && picker.at(0)===initial,'unfiltered ranks skip the pinned site');
      seek.value=seek.max;seek.dispatchEvent(new Event('input'));
      check(skip===items()[0] && seek.title.includes(coords(last)) && !initial.text,'preview only the last source position without indexing');
      seek.dispatchEvent(new Event('change'));
      check(items().length===1 && items()[0].textContent.includes(coords(last)) && pair.peer===initial,
        'seek to a partial page without changing the comparison');
      type('post');
      check(!items().length && picker.seek.root.hidden && pair.peer===initial,'pin excluded from candidates');
      type('collect IRQ 7 reader');
      check(!items().length,'different registrations may never satisfy one query together');
      let visits=0;
      const entries=pair.other.filter,read=entries.text.bind(entries);
      entries.text=entry=>{visits++;return read(entry);};
      type('events.c reader');
      check(items().length===6 && visits<=3,'scan the three owners once for 192 accesses');
      const saved=picker.matches,origins=picker.filtered;
      seek.value=seek.max;seek.dispatchEvent(new Event('change'));
      check(items()[5].textContent.includes(coords(last)) && picker.start===186,'filtered page excludes the unrelated handler');
      type('events.c reader L10');
      check(items().length===2 && picker.seek.root.hidden,'exact line does not include 100 or 101');
      const reads=visits;
      type('events.c reader');
      check(visits===reads && picker.matches===saved && picker.filtered===origins && picker.start===186 &&
        seek.value==='32' && pair.peer===initial && !pair.scope,'return to the draft page without rescanning or committing');
      type('events.c reader L10');
      type('events.c reader L101');
      check(items().length===2 && items()[1].textContent.includes(coords(last)),'extending an exact line can reveal new matches');
      const query='SRC\\events.c k_sem_take IRQ 7 '+coords(last);
      for (let i=1;i<=query.length;i++) type(query.slice(0,i));
      check(items().length===1 && items()[0].textContent.includes('IRQ 7') && !items()[0].textContent.includes('+1'),
        'exact IRQ and access column match together');
      check(picker.recent.size<=8 && panel.root.scrollWidth<=panel.root.clientWidth+1,'bounded drafts and no panel overflow');
      key('ArrowDown');
      check(document.activeElement===items()[0],'keyboard reaches the first match');
      const stale=items()[0];stale.click();
      check(!input() && document.activeElement===button() && pair.peer.row.id===last.id &&
        right('site-origin[aria-pressed=true]').textContent.includes('IRQ 7') && right('route-end').textContent.includes(coords(last)),
        'choosing the exact second column selects the unique matching registration on the peer');
      check(panel.pinned===pin && q('.concurrency-route-call')===current && sent.length===count && !panel.finder.rows,
        'no editor jump, pin change, primary path redraw or global search');
      button().click();
      type('reader L101');key('Enter');
      check(right('site-origin[aria-pressed=true]').textContent.includes('reader'),'can switch to another matching entry');
      button().click();type('interrupt L101');key('Enter');
      check(!right('site-origin[aria-pressed=true]'),'two candidate IRQs cannot silently keep a nonmatching thread');
      button().click();type(query);key('Enter');
      button().click();
      key('Escape');
      check(!input().value && items().at(-1).getAttribute('aria-pressed')==='true','clear filter and locate the selected peer');
      const active=()=>items().find(n=>n.getAttribute('aria-pressed')==='true');
      const lastRow=active();
      check(lastRow.textContent.includes('IRQ 7'),'show the chosen registration, not the first thread on this call');
      const irqs=all('.concurrency-compare-side:last-child .concurrency-site-origin[data-kind=irq]');
      irqs[1].click();
      check(active()===lastRow && lastRow.textContent.includes('IRQ 70'),'changing the side updates the same row');
      const locate=q('.concurrency-locate-peer');
      type('IRQ 7 L101');
      check(!active() && !locate.hidden,'a different registration of the same call is not the active choice');
      const found=picker.matches,filtered=picker.filtered,peer=pair.peer,scope=pair.scope,prior=visits;
      locate.click();
      check(active().textContent.includes('IRQ 70') && document.activeElement===active() &&
        locate.classList.contains('concurrency-return-results'),'locate the exact chosen registration, leaving the draft intact');
      locate.click();
      check(picker.matches===found && picker.filtered===filtered && input().value==='IRQ 7 L101' &&
        !active() && document.activeElement===input() && visits===prior,'restore a draft without searching again');
      type('reader');seek.value='7';seek.dispatchEvent(new Event('change'));
      const head=items()[0].title,pageReads=visits;
      locate.click();locate.click();
      check(head===items()[0].title && picker.start===36 && visits===pageReads && pair.scope===scope &&
        panel.pinned===pin && pair.peer===peer && sent.length===count,'return to the same page without altering the committed walk');
      type('absent');locate.click();key('Escape');
      check(!items().length && input().value==='absent' && !locate.hidden,'Escape recovers a zero-match draft');
      key('Escape');irqs[0].click();
      key('Escape');
      check(!input() && right('route-end'),'Escape closes only the picker');
      q('.concurrency-comparison button[data-kind=take]').click();
      button().click();type('observe');
      check(items().length===1,'unresolved accesses still available');
      key('Enter');
      check(pair.peer.access.fn.name==='observe' && !right('site-origin'),'Enter previews an unresolved peer honestly');
      stale.click();
      check(pair.peer.access.fn.name==='observe','detached choices cannot navigate');
      history.go(-1);
      check(pair.peer.row.id===last.id && pair.kind==='take' && right('site-origin[aria-pressed=true]') &&
        panel.pinned===pin,'back restores the selected access, direction and exact entry');
    }});
});

test('walk filtered comparison sites across pages and keep the exact IRQ, column and anchor',browser_required,async t=>{
  const reads=Array(3).fill('  k_sem_take(&done,K_NO_WAIT); k_sem_take(&done,K_NO_WAIT);');
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void produce(void) { post(); }',
    'void capture_first(void) {',...reads,'}',
    'void other(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void capture_last(void) {',...reads,'}',
    'void interrupt(void) { capture_first(); capture_last(); }',
    'void dispatch(void) { capture_first(); other(); capture_last(); }',
    'K_THREAD_DEFINE(writer,1024,produce,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,interrupt,0,0);',
    'IRQ_CONNECT(70,1,dispatch,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const choose=()=>q('.concurrency-choose-peer').click(),clear=()=>q('.concurrency-clear-peer');
      const items=()=>all('.concurrency-peer-picker .concurrency-match');
      const type=value=>{
        const field=q('.concurrency-peer-picker input');
        field.value=value;field.dispatchEvent(new Event('input'));
      };
      const fn=name=>model.functions.find(f=>f.name===name);
      const first=fn('capture_first'),last=fn('capture_last');
      all('.concurrency-site').find(node=>node.textContent.includes('post')).click();
      q('.concurrency-site-origin').click();q('.concurrency-compare').click();
      const pair=panel.finder.comparison,pin=panel.pinned,route=q('.concurrency-route-call'),count=sent.length;
      const selected=()=>pair.other.list.querySelector('[aria-pressed=true] code')?.textContent;
      choose();type('IRQ 7');
      check(items().length===6 && clear().hidden,'do not commit a draft search');
      items()[5].click();
      check(!clear().hidden && clear().textContent.includes('IRQ 7') && pair.counter.textContent==='6 / 12' &&
        pair.peer.row===first.calls[5] && selected()==='IRQ 7','activate just the twelve IRQ 7 accesses');
      let scans=0;
      const filter=pair.other.filter,text=filter.text.bind(filter);
      filter.text=entry=>{scans++;return text(entry);};
      pair.next.click();
      check(pair.counter.textContent==='7 / 12' && pair.peer.row===last.calls[0] && selected()==='IRQ 7',
        'skip IRQ 70 between pages and follow the matching registration into another handler');
      choose();
      check(items()[0].getAttribute('aria-pressed')==='true' && !scans,'reopen at the active match without searching again');
      type('IRQ 70');choose();
      scans=0;
      pair.next.click();
      check(pair.peer.row===last.calls[1] && selected()==='IRQ 7','a cancelled search does not change the active scope');
      choose();
      check(items()[1].getAttribute('aria-pressed')==='true' && q('.concurrency-peer-picker input').value==='IRQ 7',
        'reopen the committed query and exact second column');
      choose();
      for (let i=0;i<5;i++) pair.next.click();
      check(!scans && pair.peer.row===last.calls[5] && pair.counter.textContent==='12 / 12','stop at the last match without rescanning');
      pair.prev.click();
      check(pair.peer.row===last.calls[4] && sent.length===count && panel.pinned===pin &&
        route===q('.concurrency-route-call'),'reverse without editor jumps or redrawing the current path');
      const swap=q('.concurrency-swap-accesses'),matches=pair.scope.matches;
      swap.click();
      check(clear().hidden && pair.primary.row===last.calls[4] && pair.current.origin.entry.vector===7 &&
        pair.peer.access.fn.name==='post' && document.activeElement===swap,
        'do not apply the peer query to the opposite direction');
      swap.click();
      check(pair.scope.matches===matches && !scans && pair.counter.textContent==='11 / 12' &&
        panel.pinned===pin && selected()==='IRQ 7' && sent.length===count,
        'restore the exact pair, hit rank and entry without repeating the search or moving the editor');
      choose();
      check(items()[4].getAttribute('aria-pressed')==='true' && !scans,'reopen the same page from the exchanged result set');
      choose();
      clear().click();
      check(clear().hidden && pair.peer.row===last.calls[4] && pair.counter.textContent==='12 / 13' &&
        selected()==='IRQ 7','return to the unfiltered rank without moving the peer');
      history.go(-1);
      check(!clear().hidden && pair.counter.textContent==='11 / 12' && selected()==='IRQ 7','back restores the scoped walk');
      q('.concurrency-comparison button[data-kind=take]').click();
      check(clear().hidden && pair.counter.textContent==='12 / 13','a direction change releases the peer filter');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'comparison and controls fit in narrow panels');
    }});
});

test('preview both compared cards without changing the pin, editor or filtered route',browser_required,async t=>{
  const model=view([file('src/signal.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    ...Array.from({length:80},(_,i)=>'void read_'+i+'(void) { k_sem_take(&done,K_FOREVER); }'),
    'IRQ_CONNECT(7,1,read_79,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:op=>sent.push(op)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),pair=panel.finder.comparison;
      q('.concurrency-site').click();pair.toggle.click();
      pair.choose.click();
      const field=q('.concurrency-peer-picker input');
      field.value='IRQ 7';field.dispatchEvent(new Event('input'));q('.concurrency-peer-picker .concurrency-match').click();
      const locate=()=>pair.right.querySelector('.concurrency-locate-access');
      const trigger=locate(),pin=panel.pinned,scope=pair.scope,marker=pair.marker,route=pair.other.root.firstElementChild;
      const {camera,viewport}=panel;
      Object.assign(camera,{x:-125,y:101,scale:1.35});camera.apply();
      const centered=card=>{
        const box=card.node.getBoundingClientRect(),port=viewport.getBoundingClientRect();
        return Math.abs(box.top+box.height/2-port.top-port.height/2)<2 && camera.scale===1;
      };
      const unrelated=q('.concurrency-side:last-child .concurrency-site');
      unrelated.getBoundingClientRect=()=>{throw Error('unrelated card measured');};
      const cardBox=panel.card_box.bind(panel);
      let measured=0;
      panel.card_box=card=>{measured++;return cardBox(card);};
      trigger.click();
      const bar=q('.concurrency-graph-sites'),first=bar.firstElementChild;
      const shared=bar.querySelector('.concurrency-locate-object'),other=bar.querySelector('button:last-of-type[aria-pressed]');
      const arrows=()=>[...q('.concurrency-graph-sites').querySelectorAll('.concurrency-graph-arrow')].map(n=>n.dataset.flow).join();
      const center=pair.primary.access.link.to;
      check(centered(marker.card) && document.activeElement===other && other.textContent.includes('L82:') &&
        other.textContent.includes('read_79') && first.textContent.includes('post') && shared.textContent.includes('done') &&
        arrows()==='forward,forward','show the giving function, common object and exact taking function at reading size');
      shared.click();
      check(centered(center) && document.activeElement===shared && shared.getAttribute('aria-pressed')==='true' &&
        other.getAttribute('aria-pressed')==='false' && !sent.length && pair.scope===scope && panel.pinned===pin,
        'locate the distant shared object without inspecting it or measuring unrelated cards');
      first.click();
      check(centered(pair.primary.access.card) && first.getAttribute('aria-pressed')==='true' &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'switch to current without measuring the lane');
      check(measured===3,'alternating between both endpoints and object measures each once');
      delete unrelated.getBoundingClientRect;
      panel.draw_wires();shared.click();
      check(measured===4 && centered(center),'a new wire layout invalidates the shared object bounds');
      viewport.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Escape'}));
      check(!bar.isConnected && document.activeElement===trigger && camera.scale===1.35 && camera.x===-125 && camera.y===101 &&
        !sent.length && scope===pair.scope && pin===panel.pinned && marker===pair.marker &&
        route===pair.other.root.firstElementChild,'return to the original inspector and camera without rebuilding');
      trigger.click();q('.concurrency-return-pair').click();
      check(document.activeElement===trigger && camera.scale===1.35,'return by mouse');
      q('.concurrency-clear-peer').click();pair.tags.querySelector('[data-kind=give]').click();
      trigger.click();first.click();
      check(!q('.concurrency-graph-sites') && camera.scale===1.35,'detached controls are inert');
      locate().click();
      check(q('.concurrency-graph-sites small') && pair.primary.access===pair.peer.access &&
        pair.peer.index!==pair.primary.index && arrows()==='forward,reverse' &&
        q('.concurrency-graph-sites button:first-child').textContent.includes('L2:'+(pair.primary.row.column+1)) &&
        q('.concurrency-graph-sites button:last-of-type[aria-pressed]').textContent.includes('L2:'+(pair.peer.row.column+1)),
        'two gives point into the object even when the card is shared');
      pair.toggle.click();
      check(!q('.concurrency-graph-sites') && !sent.length,'ending comparison releases the preview');
      panel.inspect(marker.link.key);
      pair.toggle.click();locate().click();
      check(arrows()==='reverse,reverse' && panel.pinned===marker.link.key,
        'keep the inspector order when pinned to the receiving wire');
      pair.tags.querySelector('[data-kind=take]').click();locate().click();
      check(arrows()==='reverse,forward' && !sent.length,'two takes both point out from the common object');
    }});
});

test('shared registrations align both access paths and expose the first different call site, not a schedule',browser_required,async t=>{
  const model=view([file('src/signals.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void route(void) { post(); wait(); }',
    'void process(void) { route(); route(); }',
    ...Array.from({length:7},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,process,0,0,0,5,0,0);'),
    'IRQ_CONNECT(7,1,process,0,0);',
    'IRQ_CONNECT(8,1,post,0,0);',
    'K_THREAD_DEFINE(reader,1024,wait,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,history,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const all=s=>[...panel.root.querySelectorAll(s)],q=s=>panel.root.querySelector(s);
      const group=kind=>q('.concurrency-entry-comparison [data-group='+kind+']');
      const options=()=>all('.concurrency-entry-option');
      const selected=()=>all('.concurrency-site-origin[aria-pressed=true]').map(el=>el.textContent).join(' ');
      const picks=()=>all('.concurrency-route-choice');
      const split=()=>all('.concurrency-split');
      const note=()=>q('.concurrency-entry-comparison output').textContent;
      all('.concurrency-site').find(el=>el.textContent.includes('post')).click();
      const pin=panel.pinned;
      q('.concurrency-compare').click();
      const messages=sent.length;
      check(group('shared').textContent.endsWith(' 8') && group('current').textContent.endsWith(' 1') &&
        group('peer').textContent.endsWith(' 1') && note().includes('Execution order is unknown'),
        'threads and IRQs sharing a handler remain distinct registrations');
      group('shared').click();
      check(options().length===6 && !picks().length,'page the entries without building paths in advance');
      const stale=options()[0];
      all('.concurrency-entry-options .concurrency-origin-pages button')[1].click();
      const irq=options().find(node=>node.dataset.origin==='irq');
      check(options().length===2 && irq.textContent.includes('IRQ 7'),'the shared IRQ appears only once');
      irq.click();stale.click();
      check(!options().length && selected().split('IRQ 7').length===3 && panel.pinned===pin &&
        picks().length===4 && sent.length===messages,'one selection shows both exact pages and never jumps to source');
      picks()[0].click();
      check(!split().length && note().includes('Choose call sites'),'do not guess an unresolved branch');
      picks()[1].click();
      check(split().length===2 && split().every(el=>el.textContent.includes('routeL5:')) &&
        split()[0].textContent!==split()[1].textContent && note().includes('process') &&
        !q('.concurrency-common-step'),'same callee but distinct columns');
      const first=()=>q('.concurrency-first-split'),move=()=>q('.concurrency-other-fork');
      const old=first(),peer=q('.concurrency-first-peer'),beforePeer=sent.length;
      const column=i=>split()[i].textContent.match(/L\d+:\d+/)[0];
      check(old.textContent.includes(column(0)) && peer.textContent.includes(column(1)) &&
        peer.title.includes('process → route') && peer.title===peer.getAttribute('aria-label'),'label each side with its exact call');
      peer.click();
      check(q('.concurrency-compare-side:last-child').contains(move()) && move().textContent.includes(column(0)),
        'start directly in the comparison path, with a preview of the current column');
      q('.concurrency-return-fork').click();
      check(document.activeElement===peer && sent.length===beforePeer && panel.pinned===pin,
        'return to the same side without an editor reveal or pin change');
      old.click();
      check(document.activeElement===move() && move().textContent.includes(column(1)),
        'the first split previews the opposite call column, independent of later shared callees');
      const previous=q('.concurrency-route-prev'),next=q('.concurrency-route-next');
      next.click();
      check(previous.getClientRects().length && !move() && note().includes('route') &&
        q('.concurrency-common-toggle').getAttribute('aria-expanded')==='true',
        'stepping onto the same column keeps the branch controls available');
      q('.concurrency-common-toggle').click();
      previous.click();
      check(note().includes('route'),'a hidden stepper cannot advance a collapsed path');
      q('.concurrency-common-toggle').click();
      previous.click();q('.concurrency-first-split').click();
      check(note().includes('process') && move(),'a different call column replaces the common prefix');
      q('.concurrency-route-change').click();picks()[1].click();
      q('.concurrency-common-toggle').click();
      old.click();peer.click();
      check(!move() && !old.isConnected && !peer.isConnected,'a changed call invalidates the previous pair and both shortcuts');
      check(split().length===2 && note().includes('route') && split().every(el=>el.textContent.includes('L4:')),
        'changing a branch moves the first divergence');
      check(all('.concurrency-common-step').length===3 && all('.concurrency-route-change').every(node=>!node.getClientRects().length),
        'merge the exact selected call only once');
      const points=split(),sides=all('.concurrency-compare-side'),beforeLocate=sent.length;
      const compact=q('.concurrency-common .concurrency-locate-summary');
      check(all('.concurrency-locate-summary').length===1 && compact.title.includes('route'),
        'only the shared call can be traced, not the registration or definition');
      compact.click();
      const traced=all('.concurrency-route-call.concurrency-located-call');
      check(traced.length===2 && traced.every(n=>n.getClientRects().length && n.textContent===traced[0].textContent) &&
        traced[0].textContent.includes('routeL5:') && !q('.concurrency-shared-next'),'one click finds the two identical call columns');
      move().click();q('.concurrency-shared-split').click();
      check(sides[1].contains(move()) && points.every(n=>n.classList.contains('concurrency-located-call')),
        'reach the split on the same side from a one-step prefix');
      q('.concurrency-return-fork').click();
      check(document.activeElement===compact && traced.every(n=>!n.getClientRects().length) && sent.length===beforeLocate,
        'return to the compact call with both paths merged');
      first().click();
      check(sides[0].contains(move()) && !q('.concurrency-locate-fork'),'no later shared callee is required');
      const follow=q('.concurrency-follow-split');
      check(follow.textContent==='Locate access sites','the two routes end without a later shared callee');
      follow.click();
      check(all('.concurrency-route-end.concurrency-located-call').length===2 && !q('.concurrency-shared-split').getClientRects().length,
        'reach both exact access endpoints without opening the folded prefix');
      follow.click();
      check(!q('.concurrency-located-call') && sides[0].contains(move()),'go back to the first split on this side');
      move().click();
      check(sides[1].contains(move()) && move().textContent.includes(column(0)) &&
        points.every((node,i)=>node===split()[i] && node.getClientRects().length),'reuse both anchors after the merged prefix');
      move().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(document.activeElement===first() && !move() && sent.length===beforeLocate && panel.pinned===pin &&
        q('.concurrency-common-toggle').getAttribute('aria-expanded')==='false','return without a source jump or expanding the prefix');
      q('.concurrency-common-toggle').click();
      compact.click();
      check(!move(),'a hidden compact locator cannot restart the walk');
      check(all('.concurrency-route-change').every(node=>node.getClientRects().length),'both branches remain independently editable');
      q('.concurrency-common-toggle').click();
      group('shared').click();
      check(options().length===2 && options()[1].textContent.includes('Both'),'return to the page of the shared IRQ');
      q('.concurrency-entry-options .concurrency-origin-pages button').click();
      options()[0].click();
      check(!picks().length && selected().includes('worker_0') && split().length===2,
        'a new registration of the same handler retains both choices');
      group('current').click();options()[0].click();
      check(!split().length && selected().includes('IRQ 8') && selected().includes('worker_0'),
        'a unique entry updates one side and clears obsolete divergence markers');
      history.go(-1);
      check(split().length===2 && !selected().includes('IRQ 8'),'one visit restores both paths and their divergence');
      group('peer').click();options()[0].click();
      check(selected().includes('reader') && selected().includes('worker_0'),'the other unique entry preserves the pin');
      group('shared').click();
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'the entry picker fits at narrow and desktop widths');
      options()[0].dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!options().length && document.activeElement===group('shared') && panel.pinned===pin,'Escape closes only the picker');
    }});
});

test('sync either selected shared entry and collapse only confirmed common calls',browser_required,async t=>{
  const model=view([file('src/signals.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    'void stage0(void) { dispatch(); }',
    'void stage1(void) { stage0(); }',
    'void stage2(void) { stage1(); }',
    'void process(void) { stage2(); }',
    'K_THREAD_DEFINE(first,1024,process,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(second,1024,process,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,post,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,history,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const all=s=>[...panel.root.querySelectorAll(s)],q=s=>panel.root.querySelector(s);
      const sync=()=>all('.concurrency-sync'),calls=()=>all('.concurrency-route-call').filter(node=>node.getClientRects().length);
      const selected=name=>all('.concurrency-site-origin[aria-pressed=true]').filter(node=>node.textContent.includes(name)).length;
      all('.concurrency-site').find(el=>el.textContent.includes('post')).click();
      q('.concurrency-site-origin[data-kind=irq]').click();
      const pin=panel.pinned,messages=sent.length;
      q('.concurrency-compare').click();
      check(!sync().length,'an exclusive registration cannot be copied');
      q('.concurrency-compare-side:first-child .concurrency-site-origin[data-kind=thread]').click();
      check(sync().length===1,'one shortcut from the selected side');
      sync()[0].click();
      check(selected('first')===2 && !sync().length && panel.pinned===pin && sent.length===messages,'align without source navigation');
      const links=all('.concurrency-common-step');
      check(links.length===4 && q('.concurrency-common').textContent.includes('+2') && calls().length===2 &&
        calls().every(node=>node.classList.contains('concurrency-split')),'summarize a long prefix and keep both forks visible');
      links.at(-1).click();
      check(sent.at(-1).id===model.functions.find(fn=>fn.name==='stage0').calls[0].id && sent.at(-1).preserveFocus,
        'open the exact final common call');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'shared path fits a narrow inspector');
      q('.concurrency-common-toggle').click();
      check(calls().length===10 && links.every(node=>!node.getClientRects().length),'expand both complete paths');
      q('.concurrency-common-toggle').click();
      all('.concurrency-compare-side:last-child .concurrency-site-origin')[1].click();
      check(sync().length===2 && !q('.concurrency-common-step') && !q('.concurrency-split'),'different registrations stay separate');
      const stale=sync()[0];
      sync()[1].click();stale.click();links[0].click();
      check(selected('second')===2 && calls().length===2 && sent.length===messages+1,'reverse alignment and ignore stale links');
      history.go(-1);
      check(selected('first')===1 && selected('second')===1 && sync().length===2,'one visit restores independent registrations');
    }});
});

test('trace distinct calls into shared definitions from a thread and IRQ or after a fork',browser_required,async t=>{
  const model=view([file('src/route.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    'void update(int id) { dispatch(); }',
    'void route(int ready) { if (ready) update(11); else update(22); }',
    'void process(void) { route(0); }',
    'void interrupt(void) { route(1); }',
    'K_THREAD_DEFINE(writer,1024,process,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,interrupt,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const fn=name=>model.functions.find(row=>row.name===name);
      const links=()=>all('.concurrency-join-source'),marked=()=>all('.concurrency-join');
      const key=(node,key)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const right=s=>q('.concurrency-compare-side:last-child .concurrency-'+s);
      all('.concurrency-site').find(node=>node.textContent.includes('post')).click();
      const pin=panel.pinned;
      q('.concurrency-site-origin[data-kind=thread]').click();
      q('.concurrency-route-choice').click();
      q('.concurrency-compare').click();
      right('site-origin[data-kind=irq]').click();
      const joins=q('.concurrency-joins');
      check(joins.hidden && !links().length,'never guess a pending call choice');
      all('.concurrency-route-choice').at(-1).click();
      const messages=sent.length;
      check(!joins.hidden && joins.querySelector('output').textContent==='1 / 2' && marked().length===2 &&
        marked().every(node=>node.textContent.includes('route')),'only distinct incoming sites count, not calls shared below update');
      const jump=(index,row)=>{
        links()[index].click();
        check(sent.at(-1).id===row.id && sent.at(-1).preserveFocus,'exact source link '+row.id);
        panel.focus_file(row.uri,row.line,row.column);
        check(links()[index].classList.contains('concurrency-current') && panel.pinned===pin,'editor echo preserves comparison');
      };
      jump(0,fn('route'));jump(1,fn('process').calls[0]);jump(2,fn('interrupt').calls[0]);
      const forks=()=>all('.concurrency-fork-source');
      check(!q('.concurrency-shared-call') && forks().length===2 &&
        forks()[0].textContent!==forks()[1].textContent,'different columns of update diverge immediately');
      const locate=q('.concurrency-locate-fork'),sides=all('.concurrency-compare-side');
      const points=all('.concurrency-fork-point'),[first,second]=fn('route').calls;
      const pos=site=>'L'+site.line+':'+(site.column+1);
      const evidence=panel.callEvidence;
      const held=evidence.get(second);
      const distinct=(node,row,call,guard)=>node.querySelector('code').textContent.includes(call) &&
        node.querySelector('.concurrency-route-guard').textContent.includes(guard) &&
        node.title.includes('ready') && node.title.includes(pos(row)) && node.getAttribute('aria-label')===node.title;
      check(distinct(forks()[0],first,'update(11)',innerWidth<700?'真':'True') &&
        distinct(forks()[1],second,'update(22)',innerWidth<700?'假':'False') &&
        links()[1].textContent.includes('process → route(0)') && links()[2].textContent.includes('interrupt → route(1)'),
        'show both incoming arguments and nearest split guards before opening either path');
      locate.click();
      const other=q('.concurrency-other-fork');
      check(!q('.concurrency-follow-split'),'no jump to the very same two incoming calls');
      const preview=()=>other.querySelector('.concurrency-peer-preview');
      const peer=preview();
      check(peer.textContent.includes('route → update(22)') && peer.querySelector('small').textContent.includes('ready') &&
        other.title.includes('src/route.c') && other.title.includes('update(22)') && other.getAttribute('aria-label')===other.title,
        'distinguish arguments and the opposite guard without scrolling to the other path');
      check(document.activeElement===other && sides[0].contains(other) && other.textContent.includes(pos(second)),
        'preview begins at the current call and identifies the other column');
      other.click();
      check(document.activeElement===other && sides[1].contains(other) && other.textContent.includes(pos(first)),
        'reuse the control beside the corresponding call');
      check(preview().textContent.includes('route → update(11)') && preview()!==peer,'update the preview on the opposite side');
      other.click();
      check(preview()===peer && panel.root.scrollWidth<=panel.root.clientWidth+1,'reuse the same peer evidence on a narrow return');
      key(other,'Escape');
      check(!other.isConnected && document.activeElement===locate && sent.length===messages+3 &&
        all('.concurrency-fork-point').every((node,i)=>node===points[i]) && panel.pinned===pin,
        'Escape returns to the same split without changing the selected source or rebuilding paths');
      locate.click();
      forks()[1].focus();key(forks()[1],'ArrowRight');
      locate.click();
      check(!q('.concurrency-other-fork'),'changing the shared segment drops the inline controls and stale shortcut');
      check(document.activeElement===forks()[1] && q('.concurrency-shared-call').textContent.includes('dispatch') &&
        forks()[0].textContent.includes('post') && forks()[1].textContent.includes('wait'),
        'after rejoining at update, keep the same outgoing side and show the next fork at dispatch');
      check(held && evidence.get(second)===held &&
        distinct(links()[2],second,'route → update(22)',innerWidth<700?'假':'False') &&
        !forks()[1].classList.contains('concurrency-call-evidence'),
        'reuse the outgoing split as a rejoin and leave different names compact');
      const incoming=()=>all('.concurrency-locate-incoming');
      const peerLink=incoming()[1];
      check(peerLink.title.includes('update(22)') && peerLink.title.includes(pos(second)) &&
        peerLink.getAttribute('aria-label')===peerLink.title,'preview which entry to the join will be located');
      peerLink.click();
      check(sides[1].contains(document.activeElement) && all('.concurrency-located-call').every((n,i)=>n===marked()[i]) &&
        q('.concurrency-other-fork').textContent.includes('update(11)'),'jump straight to the incoming peer and compare the other column');
      const following=q('.concurrency-shared-next'),incomingBack=q('.concurrency-shared-prev');
      check(following.title.includes('dispatch') && incomingBack.disabled,'preview the call immediately after this join');
      following.click();
      check(following.disabled && sides[1].contains(document.activeElement) &&
        all('.concurrency-located-call').every(node=>node.textContent.includes('dispatch')) &&
        incomingBack.title.includes(pos(first)) && incomingBack.title.includes(pos(second)),
        'advance on the comparison side and preview the two exact incoming columns');
      incomingBack.click();
      check(sides[1].contains(document.activeElement) && q('.concurrency-other-fork').textContent.includes('update(11)'),
        'go back to the distinct incoming pair on the same side');
      q('.concurrency-shared-split').click();
      check(sides[1].contains(document.activeElement) && q('.concurrency-located-call').textContent.includes('post'),
        'trace through the join to the next split');
      key(document.activeElement,'Escape');
      check(q('.concurrency-located-call').textContent.includes('update(11)'),'step back to the incoming calls');
      q('.concurrency-return-fork').click();
      check(document.activeElement===peerLink && panel.pinned===pin && sent.length===messages+3,
        'return to the exact locator without an editor message');
      key(peerLink,'ArrowLeft');peerLink.click();
      check(document.activeElement===incoming()[1] && !q('.concurrency-other-fork'),
        'keep the same column across joins and ignore detached links');
      key(document.activeElement,'ArrowRight');
      const direct=q('.concurrency-joins .concurrency-locate-summary');
      direct.click();
      check(all('.concurrency-located-call').length===2 && all('.concurrency-located-call').every(n=>n.textContent.includes('dispatch')) &&
        direct.title.startsWith(innerWidth<700?'在路径中定位':'Locate in paths') && !q('.concurrency-shared-next'),
        'trace one shared call after a rejoin in either language');
      key(forks()[1],'ArrowLeft');
      direct.click();
      check(!q('.concurrency-other-fork') && !q('.concurrency-located-call'),'a previous segment cannot restart a walk');
      const stale=links()[2];
      stale.focus();key(stale,'ArrowRight');stale.click();
      check(links()[2]===document.activeElement && links()[0].textContent.includes('update') && sent.length===messages+3,
        'keep the same source column without jumping or reopening a detached link');
      jump(0,fn('update'));jump(1,fn('route').calls[0]);jump(2,fn('route').calls[1]);
      key(links()[2],'Home');check(links()[0].textContent.includes('route'),'first shared definition');
      key(links()[2],'End');check(links()[0].textContent.includes('update'),'last shared definition');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'controls wrap in a split view');
      q('.concurrency-sync').click();
      check(joins.hidden && !marked().length,'a handler change clears the old marks');
      all('.concurrency-route-choice').at(-1).click();
      check(links()[0].textContent.includes('update') && joins.querySelector('.concurrency-walk').hidden &&
        marked().every(node=>node.classList.contains('concurrency-split')),'the same definition can also be the first fork');
      check(distinct(q('.concurrency-first-peer'),second,'update(22)',innerWidth<700?'假':'False') &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'the first split shows the same arguments and branch on a narrow pane');
      q('.concurrency-common-toggle').click();
      right('route-change').click();right('route-choice').click();
      check(joins.hidden && !marked().length && all('.concurrency-split').length===2,'identical incoming calls belong only in the prefix');
    }});
});

test('shared handlers and calls identify the next distinct access without replacing either selected entry',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void signal(void) { k_sem_give(&done); k_sem_take(&done,K_NO_WAIT); k_sem_take(&done,K_NO_WAIT); }',
    ...Array.from({length:9},(_,i)=>'void stage_'+i+'(void) { '+(i?'stage_'+(i-1):'signal')+'(); }'),
    'void dispatch(void) { stage_8(); }',
    'void entry(void) { dispatch(); }',
    'K_THREAD_DEFINE(writer,1024,dispatch,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,dispatch,0,0);',
    'IRQ_CONNECT(8,1,entry,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const fn=name=>model.functions.find(row=>row.name===name);
      const calls=()=>all('.concurrency-shared-call'),fork=()=>all('.concurrency-fork-source');
      const right=()=>all('.concurrency-compare-side:last-child .concurrency-site-origin[data-kind=irq]');
      const expand=()=>q('.concurrency-shared-calls [aria-expanded]');
      q('.concurrency-site').click();
      const pin=panel.pinned;
      q('.concurrency-site-origin[data-kind=thread]').click();
      q('.concurrency-compare').click();
      right()[0].click();
      const current=()=>all('.concurrency-site-origin[aria-pressed=true]').map(node=>node.textContent).join(' ');
      const selection=current();
      const jump=(button,row)=>{
        check(button.getAttribute('aria-label').includes(row.path),'accessible file and position');
        button.click();
        check(sent.at(-1).id===row.id && sent.at(-1).preserveFocus,'exact source jump '+row.id);
        panel.focus_file(row.uri,row.line,row.column);
        check(panel.pinned===pin && selection===current() && button.classList.contains('concurrency-current'),
          'source echo retains both registrations and the pin');
      };
      check(selection.includes('writer') && selection.includes('IRQ 7') &&
        q('.concurrency-joins').textContent.includes(innerWidth<700?'共用处理函数':'Shared handler') &&
        !q('.concurrency-common-step') && !q('.concurrency-split'),'registrations stay distinct');
      jump(all('.concurrency-join-source')[2],model.interrupts.bindings[0]);
      check(calls().length===2 && expand().textContent.includes('+8'),'bound the shared segment by default');
      jump(calls()[0],fn('dispatch').calls[0]);
      jump(calls()[1],fn('stage_0').calls[0]);
      expand().click();
      check(calls().length===6 && document.activeElement===calls()[0],'page only the shared calls');
      q('.concurrency-shared-calls .concurrency-origin-pages button:last-child').click();
      check(calls().length===4 && document.activeElement===calls()[0],'last page and focus');
      jump(calls()[0],fn('stage_3').calls[0]);
      const search=()=>q('.concurrency-shared-calls input');
      const find=value=>{search().value=value;search().dispatchEvent(new Event('input'));};
      const key=key=>search().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const count=sent.length,target=fn('stage_7').calls[0];
      search().focus();
      find('L1');
      check(!calls().length && q('.concurrency-shared-calls .concurrency-origin-pages').hidden,'line matches are exact');
      find('L10');
      check(calls().length===1 && calls()[0].textContent.includes('stage_6'),'L10 expands beyond L1');
      find('SRC\\events.c Stage_6 L10:'+(target.column+2));
      check(!calls().length,'reject an adjacent source column');
      find('SRC\\events.c Stage_6 L10:'+(target.column+1));
      check(calls().length===1 && calls()[0].textContent.includes('stage_6') && document.activeElement===search(),
        'match a callee and exact column across pages without losing focus');
      key('Enter');
      check(document.activeElement===calls()[0] && sent.length===count,'Enter inspects without jumping to the editor');
      jump(calls()[0],target);
      const stale=search();
      expand().click();expand().click();
      check(search().value===stale.value && calls().length===1,'restore the same filtered segment after collapse');
      stale.value='gone';stale.dispatchEvent(new Event('input'));
      check(calls().length===1,'detached search cannot alter the new view');
      search().focus();key('Escape');
      check(!search().value && calls().length===4 && calls()[0].textContent.includes('stage_2') &&
        document.activeElement===search() && sent.length===count+1,'clearing search returns to the exact original page');
      const old=fork()[1],page=calls()[0];
      jump(fork()[0],fn('signal').calls[0]);jump(old,fn('signal').calls[1]);
      q('.concurrency-comparison .concurrency-footer .concurrency-walk button:last-child').click();
      check(calls()[0]===page && all('.concurrency-fork-point').length===2,'update endpoints without reindexing the chain');
      jump(fork()[1],fn('signal').calls[2]);
      const before=sent.length;old.click();
      check(sent.length===before && panel.root.scrollWidth<=panel.root.clientWidth+1,'ignore detached source links and fit the pane');
      page.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      check(calls().length===2 && document.activeElement===expand(),'collapse only the shared segment');
      right()[1].click();
      const links=all('.concurrency-join-source');
      check(links[1].textContent.includes('writer') && links[2].textContent.includes('entry') &&
        calls().length===2 && all('.concurrency-join').length===1 && !q('.concurrency-locate-incoming'),
        'a registration on one side cannot be paired with a call on the other');
      links[2].click();
      check(sent.at(-1).id===fn('entry').calls[0].id,'follow the distinct incoming call');
      expand().click();find('stage_6');
      const locate=q('.concurrency-locate-call'),folded=()=>all('.concurrency-fold-toggle').every(n=>n.getAttribute('aria-expanded')==='false');
      const was=sent.length;
      check(folded() && locate.title.includes('stage_6'),'the summary can locate an exact folded call');
      locate.click();
      const other=q('.concurrency-other-fork'),marked=all('.concurrency-located-call');
      check(!other.querySelector('.concurrency-peer-preview'),'omit duplicate evidence for the same call');
      check(!folded() && marked.length===2 && marked.every(n=>n.textContent.includes('stage_6') && n.getClientRects().length) &&
        document.activeElement===other,'locate the same call at distinct depths on both sides');
      other.click();
      check(q('.concurrency-compare-side:last-child').contains(other),'jump to peer at its exact call');
      const split=q('.concurrency-shared-split');
      const points=all('.concurrency-fork-point');
      check(split.title.includes('signal') && split.title.includes('k_sem_take'),'preview the actual split beyond one exact match');
      split.click();
      check(q('.concurrency-compare-side:last-child').contains(split) && document.activeElement===split &&
        points.length===2 && points.every(node=>node.classList.contains('concurrency-located-call')),
        'show both endpoints even when a filter excludes them and stay on the peer side');
      other.click();
      other.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      check(marked.every(node=>node.classList.contains('concurrency-located-call')) &&
        q('.concurrency-compare-side:first-child').contains(split),'first Escape returns to the last call on the current side');
      other.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      check(document.activeElement===locate && folded() && search().value==='stage_6' && !q('.concurrency-located-call') &&
        panel.pinned===pin && sent.length===was,'return to the precise query without changing either source or pin');
      const toggle=q('.concurrency-fold-toggle');
      toggle.click();locate.click();q('.concurrency-return-fork').click();
      check(!folded() && document.activeElement===locate,'keep an intentionally open route expanded');
      locate.click();all('.concurrency-fold-toggle')[1].click();
      check(folded() && !q('.concurrency-other-fork'),'manual collapse dismisses the hidden shortcut');
      locate.click();find('signal');locate.click();
      check(folded() && !q('.concurrency-other-fork') && !q('.concurrency-located-call') && !q('.concurrency-shared-prev') &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'filter changes restore the fold and disable expired links');
      find('stage_');
      const end=all('.concurrency-locate-call').at(-1);
      end.click();q('.concurrency-other-fork').click();
      const prev=q('.concurrency-shared-prev'),next=q('.concurrency-shared-next');
      check(next.title.includes('stage_2'),'preview the call on the next filtered page');
      next.click();
      check(end.isConnected && all('.concurrency-located-call').every(n=>n.textContent.includes('stage_2')) &&
        q('.concurrency-compare-side:last-child').contains(next),'walk filtered calls on the peer without drawing an unseen page');
      prev.click();
      check(q('.concurrency-located-call').textContent.includes('stage_3'),'return across the boundary');
      next.click();
      const quick=q('.concurrency-shared-split');
      quick.click();
      next.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));
      check(next.parentElement.hidden && panel.root.scrollWidth<=panel.root.clientWidth+1,
        'hide the call stepper while inspecting the split in a narrow pane');
      quick.click();
      check(!next.parentElement.hidden && q('.concurrency-located-call').textContent.includes('stage_2') &&
        end.isConnected,'return to the exact off-page match without rebuilding the list');
      const walk=key=>next.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      walk('Home');
      check(prev.disabled && q('.concurrency-located-call').textContent.includes('stage_8'),'first shared call');
      walk('End');
      check(next.disabled && q('.concurrency-located-call').textContent.includes('stage_0'),'stop before the unfiltered signal call');
      walk('ArrowLeft');walk('Escape');
      check(folded() && search().value==='stage_' && document.activeElement===all('.concurrency-locate-call')[1] &&
        document.activeElement.title.includes('stage_1') && calls().length===3 && sent.length===was && panel.pinned===pin,
        'return to the exact last visited result on its filtered page without opening source');
      right()[1].click();
      check(!fork().length && !calls().length && !q('.concurrency-fork-point'),'clear the segment when one entry is deselected');
    }});
});

test('filter a large direct fork by exact column and align either side without switching the pin',browser_required,async t=>{
  const model=view([file('src/fork.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    'void route(void) {',
    ...Array.from({length:96},()=> '  dispatch(); dispatch();'),
    '  signal_only();',
    '}',
    'void signal_only(void) { post(); }',
    'void process(void) { route(); }',
    'void interrupt(void) { route(); }',
    'K_THREAD_DEFINE(writer,1024,process,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,interrupt,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const side=(index,selector)=>all('.concurrency-compare-side')[index].querySelector(selector);
      const input=i=>side(i,'.concurrency-route .concurrency-entry-search');
      const options=i=>[...all('.concurrency-compare-side')[i].querySelectorAll('.concurrency-route-choice')];
      const align=i=>side(i,'.concurrency-route-align');
      const key=(target,key)=>target.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const search=(target,query)=>{target.value=query;target.dispatchEvent(new Event('input'));};
      // A same-named helper with no path to wait is not interchangeable.
      model.functions.find(fn=>fn.name==='signal_only').name='dispatch';
      const route=model.functions.find(fn=>fn.name==='route'),call=route.calls.at(-2);
      const coord='L'+call.line+':'+(call.column+1);
      all('.concurrency-site').find(node=>node.textContent.includes('post')).click();
      const pin=panel.pinned;
      q('.concurrency-site-origin[data-kind=thread]').click();
      q('.concurrency-compare').click();
      side(1,'.concurrency-site-origin[data-kind=irq]').click();
      const left=input(0),right=input(1),count=sent.length;
      check(!align(0) && !align(1) && options(0).length===6 && options(1).length===6,'no automatic choice');
      side(0,'.concurrency-route .concurrency-origin-pages button:last-child').click();
      check(options(0).length===6 && options(0)[0].textContent.includes('L9:3'),'bound visible call sites');
      const stale=options(0)[0];
      search(left,'L10');check(options(0).length===2,'exact line');
      search(left,'L101');check(options(0).length===2,'a longer coordinate can include different calls');
      search(left,'L101:7');stale.click();key(left,'Enter');
      check(!options(0).length && count===sent.length && !align(1),'never navigate a stale or missing result');
      key(left,'Escape');
      check(options(0).length===6 && left===input(0) && !left.value,'clear only this filter');
      let reads=0;
      for (const site of route.calls.slice(8,-4)) {
        const path=site.path;
        Object.defineProperty(site,'path',{get(){reads++;return path;}});
      }
      search(left,'DISPATCH fork.c');
      check(reads>120,'build the text index on demand');
      reads=0;
      search(right,'fork.c dispatch');
      search(left,'dispatch fork.c '+coord);
      check(!reads && options(0).length===1 && count===sent.length,'share searchable text between both sides');
      left.focus();key(left,'ArrowDown');check(document.activeElement===options(0)[0],'keyboard focus');
      key(left,'Enter');
      const use=align(1);
      check(use?.textContent.includes(coord) && sent.at(-1).id===call.id && sent.at(-1).preserveFocus &&
        right===input(1) && right.value==='fork.c dispatch','reuse an off-page column from a different entry');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'narrow picker wraps');
      use.click();
      check(!input(1) && !align(1) && sent.length===count+2 && sent.at(-1).id===call.id &&
        panel.pinned===pin && all('.concurrency-route-call').filter(node=>node.textContent.includes(coord)).length===2,
        'align the exact call and keep both entries');
      side(0,'.concurrency-route-change').click();
      const reverse=align(0);
      check(reverse?.textContent.includes(coord),'reuse in the reverse direction');
      side(1,'.concurrency-route-change').click();
      reverse.click();use.click();
      check(!align(0) && sent.length===count+2,'a reset route cannot supply a stale shortcut');
      search(input(0),'L102');options(0)[0].click();
      check(!align(1) && input(1),'same name outside this path is not a candidate');
      side(0,'.concurrency-route-change').click();
      options(1)[0].click();
      check(!!align(0),'the new comparison supplies its own call');
      search(input(0),'L101:3');
      const prior=sent.length;
      q('.concurrency-swap-accesses').click();
      check(input(1)?.value==='L101:3' && options(1).length===1 && side(1,'.concurrency-route-cancel') &&
        !input(0) && sent.length===prior,'the unfinished change follows its own access across lanes');
      q('.concurrency-swap-accesses').click();
      check(input(0)?.value==='L101:3' && align(0) && sent.length===prior,'return without losing the draft or peer');
      q('.concurrency-compare').click();
      check(!q('.concurrency-route-align') && panel.pinned===pin,'closing removes the shortcut on the pinned side');
    }});
});

test('distinguish and search same-line concurrent calls by arguments and decision',browser_required,async t=>{
  const model=view([file('src/dispatch.cpp',[
    'K_SEM_DEFINE(ready,0,1);',
    'void publish(int channel) { k_sem_give(&ready); }',
    'void dispatch(void) {',
    ...Array.from({length:48},(_,i)=>'  if (online_'+i+') publish(TX_'+i+'); else publish(RX_'+i+');'),
    '}',
    'K_THREAD_DEFINE(display,1024,dispatch,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,dispatch,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window),cn=innerWidth<700;
      const calls=model.functions.find(fn=>fn.name==='dispatch').calls;
      calls[0].args+=', '+('long_argument'.repeat(48));
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>cn?zh:en,send:(op,row)=>sent.push(row),history});
      document.body.append(panel.root);panel.update(model);
      if (cn) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s);
      q('.concurrency-site').click();q('.concurrency-compare-entries').click();
      const side=i=>panel.root.querySelectorAll('.concurrency-compare-side')[i];
      const step=(name,i=0)=>side(i).querySelector('.concurrency-route-'+name);
      const search=(i,value)=>{
        const input=side(i).querySelector('.concurrency-route input');
        input.value=value;input.dispatchEvent(new Event('input'));
        return [...side(i).querySelectorAll('.concurrency-route-choice')];
      };
      const before=sent.length;
      check(step('choice').title.includes(calls[0].args) && step('choice').clientHeight<110 &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'long arguments remain inspectable without stretching the list');
      check(!search(0,'RX_47 online_47 L50').length,'exact line still applies');
      const result=search(0,'rx_47 online_47 L51');
      check(result.length===1 && result[0].textContent.includes('publish(RX_47)') &&
        result[0].textContent.includes((cn?'假':'False')+' · if (online_47)'),'arguments and branch are visible');
      const peer=search(1,'TX_47 '+(cn?'真':'True'));
      check(peer.length===1 && sent.length===before,'both filters remain independent without navigating');
      result[0].click();
      check(sent.at(-1).id===calls.at(-1).id && step('call').title.includes('RX_47') &&
        step('prev').title.includes('TX_47'),'preview previous argument before switching');
      step('prev').click();
      check(sent.at(-1).id===calls.at(-2).id && step('call').textContent.includes('publish(TX_47)') &&
        step('call').textContent.includes(cn?'真':'True') && step('choice',1)===peer[0] &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'change call column and keep the peer in view');
    }});
});

test('transfer pending filters and exact pages with entries while keeping cancelled edits out of history',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(available,0,1);',
    'void send_event(int channel) { k_sem_give(&available); }',
    'void dispatch(void) {',
    ...Array.from({length:48},(_,i)=>'  if (ready_'+i+') send_event(TX_'+i+'); else send_event(RX_'+i+');'),
    '}',
    'K_THREAD_DEFINE(display,1024,dispatch,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,dispatch,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row),history});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s);
      const route=i=>panel.root.querySelectorAll('.concurrency-compare-side .concurrency-route')[i];
      const field=i=>route(i).querySelector('input');
      const step=(i,kind)=>route(i).querySelector('.concurrency-route-'+kind);
      const find=(i,text)=>{field(i).value=text;field(i).dispatchEvent(new Event('input'));};
      const swap=()=>q('.concurrency-swap-entries').click();
      const forward=i=>route(i).querySelector('.concurrency-origin-pages button:last-child').click();
      const selected=i=>route(i).querySelector('[aria-current=true]');
      const calls=model.functions.find(fn=>fn.name==='dispatch').calls;
      q('.concurrency-site').click();q('.concurrency-compare-entries').click();
      const count=sent.length,pin=panel.pinned;
      find(0,'TX_');forward(0);forward(0);
      find(1,'RX_');forward(1);
      const stale=step(0,'choice'),pending=panel.finder.comparison.current.path.pending;
      const hits=pending.matches;
      swap();
      stale.click();
      check(field(0).value==='RX_' && step(0,'choice').textContent.includes('RX_6') &&
        field(1).value==='TX_' && step(1,'choice').textContent.includes('TX_12') && sent.length===count,
        'entry swaps carry pages and filters with no editor traffic, discarded buttons are inert');
      check(panel.finder.comparison.entries.other.path.pending.matches===hits,'reuse filtered sites on the new side');
      step(1,'choice').click();
      check(sent.length===count+1 && sent.at(-1).id===calls[24].id && step(0,'align'),'choose the original source column');
      step(1,'change').click();
      check(field(1).value==='TX_' && selected(1).textContent.includes('TX_12'),'reopen the confirmed filtered page');
      const old=step(1,'locate');
      find(1,'missing');
      swap();old.click();
      check(field(0).value==='missing' && !step(0,'choice') && step(0,'cancel') && field(1).value==='RX_',
        'a no-match draft survives without affecting the other side');
      const peer=step(1,'choice');
      step(0,'locate').click();
      check(!field(0).value && selected(0)===document.activeElement && selected(0).textContent.includes('TX_12') &&
        peer===step(1,'choice') && sent.length===count+1,'locate the original without adopting it');
      step(0,'locate').click();
      check(field(0).value==='missing' && !step(0,'choice') && document.activeElement===field(0),'return to an empty draft');
      find(0,'RX_');
      const seek=route(0).querySelector('input[type=range]'),first=step(0,'choice');
      seek.value='8';seek.dispatchEvent(new Event('input'));
      check(seek.max==='8' && seek.title.includes('RX_47') && step(0,'choice')===first,
        'preview the last call and its arguments before redrawing');
      seek.dispatchEvent(new Event('change'));
      const edit=panel.finder.comparison.current.path.pending,subset=edit.matches;
      check(edit.start===42 && step(0,'choice').textContent.includes('RX_42'),'jump to the final filtered page');
      step(0,'locate').click();
      check(!field(0).value && selected(0).textContent.includes('TX_12'),'preview the exact prior column outside the draft');
      selected(0).dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(field(0).value==='RX_' && edit.matches===subset && edit.start===42 && seek.value==='8' &&
        peer===step(1,'choice') && panel.pinned===pin && sent.length===count+1,'Escape restores the draft page and its exact matches');
      step(0,'cancel').click();step(0,'change').click();
      check(field(0).value==='TX_' && selected(0).textContent.includes('TX_12'),'cancel cannot overwrite a confirmed filter');
      forward(0);
      check(!selected(0),'move off the selected page');
      step(0,'locate').click();
      check(field(0).value==='TX_' && selected(0)===document.activeElement,'keep a compatible filter when returning');
      step(0,'locate').click();
      check(!selected(0) && step(0,'choice').textContent.includes('TX_18'),'return to a different page in the same filter');
      step(0,'cancel').click();step(0,'next').click();step(0,'change').click();
      check(!field(0).value && selected(0).textContent.includes('RX_12') && sent.at(-1).id===calls[25].id &&
        panel.pinned===pin && panel.root.scrollWidth<=panel.root.clientWidth+1,'stepping outside the subset drops the old filter');
      const picker=panel.finder.comparison.current.path.pending;
      for (let i=0;i<8;i++) find(0,'ready_'+i);
      check(panel.finder.viaFilters.get(picker.sites).size===4,'only four recent filters per settled fork');
      history.go(-1);
      check(!step(0,'cancel') && step(0,'call').textContent.includes('TX_12'),'history opens the confirmed choice only');
      step(0,'change').click();
      check(field(0).value==='TX_' && selected(0).textContent.includes('TX_12'),'old selections keep their filters');
    }});
});

test('step through adjacent call columns in place, preserving the peer and unresolved choices',browser_required,async t=>{
  const model=view([file('src/notify.c',[
    'K_SEM_DEFINE(ready,0,1);',
    'void publish(void) { k_sem_give(&ready); }',
    'void flush(void) { '+'publish(); '.repeat(12)+'}',
    'void retry(void) { flush(); flush(); }',
    'void direct(void) { flush(); }',
    'void dispatch(void) { '+'direct(); '.repeat(48)+'retry(); }',
    'K_THREAD_DEFINE(display,1024,dispatch,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,dispatch,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row),history});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s);
      const side=i=>panel.root.querySelectorAll('.concurrency-compare-side')[i];
      const control=(kind,i=0)=>side(i).querySelector('.concurrency-route-'+kind);
      const key=(node,key)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const calls=model.functions.find(fn=>fn.name==='dispatch').calls;
      const column=i=>'L6:'+(calls[i].column+1);
      q('.concurrency-site').click();q('.concurrency-compare-entries').click();
      const pin=panel.pinned;
      control('choice',1).click();control('choice',1).click();
      control('choice').click();
      const input=side(0).querySelector('.concurrency-route input');
      input.value='L3';input.dispatchEvent(new Event('input'));
      const peer=control('call',1),next=control('next'),change=control('change');
      check(control('prev').disabled && change.textContent==='1/49' &&
        next.getAttribute('aria-label').includes(column(1)),'precise neighbor, no wraparound');
      const count=sent.length;
      for (let i=1;i<=7;i++) next.click();
      check(input.isConnected && input.value==='L3' && next===control('next') && control('call').textContent.includes(column(7)) &&
        sent.length===count+7 && sent.at(-1).id===calls[7].id && sent.at(-1).preserveFocus,
        'cross a page of calls without replacing the downstream picker or guessing its result');
      control('choice').click();
      const last=control('end'),step=control('change'),before=sent.length;
      const route=panel.data.route;
      panel.data.route=()=>{throw Error('unexpected path rebuild');};
      next.click();
      key(step,'Home');
      check(control('prev').disabled && control('change').textContent==='1/49' && q('.concurrency-joins').textContent.includes('dispatch'),
        'return to first call and refresh common-path markers');
      key(step,'ArrowRight');
      check(sent.length===before+2 && sent.at(-1).id===calls[1].id && control('end')===last && control('call',1)===peer &&
        panel.pinned===pin && q('.concurrency-fork').textContent.includes(column(1)),'stale arrow inert, new split follows source column');
      panel.data.route=route;
      step.focus();key(step,'End');
      check(control('choice') && !control('end') && sent.at(-1).id===calls.at(-1).id && control('next').disabled,
        'changing definition stops at a new unresolved choice');
      control('choice').click();
      check(control('end') && side(0).querySelectorAll('.concurrency-route-change').length===3 &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'restore the reachable suffix, no horizontal overflow');
      history.go(-1);history.go(-1);
      check(control('change').textContent==='2/49' && control('end') && panel.pinned===pin,'history restores exact source decisions');
    }});
});

test('retain downstream calls by exact definition when revising an earlier fork or cancelling',browser_required,async t=>{
  const model=view([file('src/notify.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'void publish(void) { k_sem_give(&frame_ready); }',
    'void flush(void) { publish(); publish(); }',
    'void commit_frame(void) { flush(); flush(); }',
    'void direct(void) { commit_frame(); }',
    'void retry(void) { commit_frame(); commit_frame(); }',
    'void dispatch(void) { direct(); retry(); '+'direct(); '.repeat(7)+'}',
    'void writer(void) { dispatch(); }',
    'void on_frame(void) { dispatch(); }',
    'K_THREAD_DEFINE(display,1024,writer,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,on_frame,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window);
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,msg)=>sent.push(msg),history});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s);
      const side=i=>panel.root.querySelectorAll('.concurrency-compare-side')[i];
      const route=(i,kind)=>[...side(i).querySelectorAll('.concurrency-route-'+kind)];
      const choose=(i,j)=>route(i,'choice')[j].click();
      const change=()=>route(0,'change')[0];
      const cancel=()=>route(0,'cancel')[0];
      const calls=()=>route(0,'call');
      const fn=name=>model.functions.find(fn=>fn.name===name);
      const pos=site=>'L'+site.line+':'+(site.column+1);
      const last=fn('dispatch').calls.at(-1),commit=fn('commit_frame').calls[1],flush=fn('flush').calls[1];
      const esc=node=>node.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      q('.concurrency-site').click();q('.concurrency-compare-entries').click();
      side(0).querySelector('.concurrency-origin-pages:not([hidden]) button:last-child').click();
      choose(0,2);choose(0,1);choose(0,1);
      choose(1,1);choose(1,1);choose(1,0);choose(1,0);
      const peer=route(1,'call')[0],pin=panel.pinned,before=sent.length;
      const primary=panel.finder.comparison.current.path,initial=primary.picks;
      change().click();
      const input=side(0).querySelector('.concurrency-route input'),stale=cancel();
      check(document.activeElement===input && route(0,'choice').length===3 &&
        route(0,'choice')[2].getAttribute('aria-current')==='true' && route(0,'choice')[2].textContent.includes(pos(last)),
        'reopen the page and column of the original choice');
      input.value='retry';input.dispatchEvent(new Event('input'));
      check(route(0,'choice').length===1,'filter by name while changing');
      esc(input);
      check(!input.value && stale===cancel() && route(0,'choice').length===3,'clear the query before cancelling');
      esc(input);
      check(!cancel() && primary.picks===initial && change()===document.activeElement &&
        calls()[1].textContent.includes(pos(last)) && sent.length===before,'cancel without revealing source or overwriting decisions');
      change().click();stale.click();
      check(!!cancel(),'stale cancel cannot interrupt a later edit');
      cancel().click();
      check(!cancel() && sent.length===before,'mouse cancel restores the exact route');
      change().click();route(0,'align')[0].click();
      check(route(0,'choice').length===2 && !route(0,'end').length && !cancel() && sent.at(-1).id===fn('dispatch').calls[1].id,
        'the newly introduced fork needs its own explicit decision');
      choose(0,0);
      const kept=side(0).querySelector('.concurrency-route strong small');
      check(kept?.textContent.endsWith('2') && route(0,'end').length===1 && calls()[3].textContent.includes(pos(commit)) &&
        calls()[4].textContent.includes(pos(flush)) && primary.picks.length===4 && initial.length===3,
        'rejoin by exact previous column despite the additional earlier fork');
      check(sent.length===before+2 && panel.pinned===pin && route(1,'call')[0]===peer,
        'only explicit decisions jump to source and the other side is not rebuilt');
      calls()[4].click();check(sent.at(-1).id===flush.id,'precise retained source');
      change().click();choose(0,0);
      check(primary.picks.length===3 && route(0,'end').length===1 && calls()[2].textContent.includes(pos(fn('direct').calls[0])) &&
        calls()[3].textContent.includes(pos(commit)) && calls()[4].textContent.includes(pos(flush)),
        'skip an obsolete decision rather than reassigning it by order');
      history.go(-1);
      check(route(0,'change').length===4 && calls()[2].textContent.includes(pos(fn('retry').calls[0])) &&
        calls()[4].textContent.includes(pos(flush)) && panel.root.scrollWidth<=panel.root.clientWidth+1,
        'history restores the complete revised path and the narrow pane stays in bounds');
    }});
});

test('seek shared definitions across repeated splits without drawing intermediate summaries',browser_required,async t=>{
  const model=view([file('src/joins.c',[
    'K_SEM_DEFINE(ready,0,1);',
    'void publish(void) { k_sem_give(&ready); }',
    ...Array.from({length:8},(_,i)=>{
      const next=i?'step_'+(i-1):'publish';
      return 'void step_'+i+'(void) { '+next+'(); '+next+'(); }';
    }),
    ...Array.from({length:7},(_,i)=>'void bridge_'+i+'(void) { '+(i?'bridge_'+(i-1):'step_7')+'(); }'),
    'K_THREAD_DEFINE(writer,1024,bridge_6,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,bridge_6,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg)});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s);
      q('.concurrency-site').click();
      const pin=panel.pinned;
      q('.concurrency-compare-entries').click();
      const sides=[...panel.root.querySelectorAll('.concurrency-compare-side')];
      for (let i=0;i<8;i++) sides.forEach((side,j)=>side.querySelectorAll('.concurrency-route-choice')[j].click());
      const count=sent.length,joins=panel.finder.comparison.entries.joins;
      const slider=q('.concurrency-join-seek input'),definition=()=>q('.concurrency-join-source');
      const seek=i=>{slider.value=i;slider.dispatchEvent(new Event('input'));};
      const commit=()=>slider.dispatchEvent(new Event('change'));
      check(slider.max==='9' && slider.title.includes('bridge_6') && slider.title.includes('step_7') &&
        slider.getAttribute('aria-label')===(innerWidth<700?'跳到共同调用的函数':'Jump to shared callee'),'identify the selected shared segment');
      q('.concurrency-shared-calls [aria-expanded]').click();
      const original=definition(),field=q('.concurrency-shared-calls input');
      field.value='bridge_4';field.dispatchEvent(new Event('input'));
      const held=q('.concurrency-locate-call');
      let paints=0;
      const draw=joins.calls.bind(joins);
      joins.calls=(...args)=>{paints++;return draw(...args);};
      slider.focus();seek(4);seek(9);
      check(!paints && definition()===original && slider.title.includes('publish') && slider.title.includes('src/joins.c') &&
        slider.title.includes('L2:') && slider.getAttribute('aria-valuetext')===slider.title,'drag previews only the destination');
      slider.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      commit();
      check(slider.value==='1' && held.isConnected && joins.at===0 && !paints,'cancel keeps the open comparison');
      seek(9);commit();
      check(paints===1 && joins.at===8 && definition().textContent.includes('publish') && q('.concurrency-locate-site') &&
        document.activeElement===slider && joins.next.disabled,'commit only the chosen access summary');
      joins.prev.click();
      check(slider.value==='8' && definition().textContent.includes('step_0'),'adjacent arrows stay synchronized');
      seek(1);commit();
      check(paints===2 && held.isConnected && field.value==='bridge_4' && joins.prev.disabled &&
        panel.pinned===pin && sent.length===count && panel.root.scrollWidth<=panel.root.clientWidth+1,
        'return using the exact filtered page without a source jump');
      q('.concurrency-locate-fork').click();
      q('.concurrency-other-fork').click();
      const onward=q('.concurrency-segment-next'),back=q('.concurrency-segment-prev');
      const paths=joins.left,peer=joins.right;
      check(back.disabled && onward.title.includes('step_6') && onward.title.includes('step_5') &&
        onward.title===onward.getAttribute('aria-label'),'preview the next pair of columns from the comparison side');
      q('.concurrency-shared-split').click();onward.click();
      check(joins.at===0 && !onward.getClientRects().length,'the segment controls are inert inside a shared call walk');
      q('.concurrency-shared-split').click();
      for (let i=1;i<=8;i++) {
        onward.click();
        check(joins.at===i && slider.value===String(i+1) && sides[1].contains(onward) && sides[1].contains(document.activeElement) &&
          joins.left===paths && joins.right===peer && panel.root.scrollWidth<=panel.root.clientWidth+1,
          'step to the next segment on the same side without rebuilding either path');
      }
      check(onward.disabled && q('.concurrency-locate-site') &&
        sides.every(side=>side.querySelector('.concurrency-route-end.concurrency-located-call')),
        'the last common segment ends at the same access on both sides');
      for (let i=8;i>0;i--) back.click();
      check(joins.at===0 && sides[1].contains(back) && held.isConnected && field.value==='bridge_4' &&
        panel.pinned===pin && sent.length===count,'walk back to the open filtered segment without moving the pin or source');
      q('.concurrency-return-fork').click();onward.click();
      check(joins.at===0 && !onward.parentElement.parentElement && document.activeElement===q('.concurrency-locate-fork'),
        'return to the live summary and release the old route surrounding the cached arrows');
      for (const move of [...sides[1].querySelectorAll('.concurrency-route-prev')].slice(1)) move.click();
      check(!slider.isConnected && joins.count.textContent==='1 / 2','two segments need only their original counter');
      seek(2);commit();
      check(joins.at===0,'a detached slider cannot change the new path');
    }});
});

test('fold long shared calls in both paths and keep each split and selected column independent',browser_required,async t=>{
  const model=view([file('src/frame.c',[
    'K_SEM_DEFINE(frame_ready,0,1);',
    'void publish(void) { k_sem_give(&frame_ready); k_sem_give(&frame_ready); }',
    'void dispatch(void) { publish(); }',
    ...Array.from({length:8},(_,i)=>'void store_'+i+'(void) { '+(i?'store_'+(i-1):'dispatch')+'(); '+(i===4?'store_3();':'')+' }'),
    'void draw(void) { store_7(); }',
    'void flush(void) { store_7(); }',
    'void select_mode(void) { draw(); flush(); }',
    ...Array.from({length:9},(_,i)=>'void prepare_'+i+'(void) { '+(i?'prepare_'+(i-1):'select_mode')+'(); }'),
    'void writer(void) { prepare_8(); }',
    'void on_frame(void) { prepare_8(); }',
    'K_THREAD_DEFINE(display,1024,writer,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,on_frame,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:(op,msg)=>sent.push(msg)});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const side=i=>all('.concurrency-compare-side')[i];
      const controls=(i,cls)=>[...side(i).querySelectorAll('.concurrency-'+cls)];
      const toggles=i=>controls(i,'fold-toggle'),calls=i=>controls(i,'route-call');
      const visible=node=>!!node.getClientRects().length;
      const choose=(i,j)=>controls(i,'route-choice')[j].click();
      const last=model.functions.find(fn=>fn.name==='store_4').calls[1];
      q('.concurrency-site').click();
      const pin=panel.pinned;
      q('.concurrency-compare-entries').click();
      choose(0,0);choose(1,1);
      check(!toggles(0).length && !toggles(1).length,'never fold unresolved paths');
      choose(0,1);
      const peer=controls(1,'route-choice')[1];peer.focus();peer.click();
      const left=toggles(0),right=toggles(1),count=sent.length;
      check(left.length===2 && right.length===2 && right[1].textContent.includes('+7') && document.activeElement===right[1],
        'align both independent segments and focus the toggle hiding the chosen call column');
      const middle=controls(1,'fold-body')[1].querySelectorAll('.concurrency-route-call')[2];
      check(!visible(middle) && all('.concurrency-fork-point').every(visible) &&
        calls(0).filter(visible).length===calls(0).length-14 && controls(0,'route-end').every(visible),
        'keep incoming links, first and last shared calls, forks and access endpoints');
      const joins=q('.concurrency-joins');
      q('.concurrency-locate-fork').click();
      const move=q('.concurrency-other-fork');
      move.click();
      check(side(1).contains(move) && q('.concurrency-fork-point').textContent.includes('draw') &&
        left[0].getAttribute('aria-expanded')==='false' && sent.length===count,
        'find a split after a folded segment on the other entry path');
      const follow=q('.concurrency-follow-split');
      check(follow.textContent.includes('store_7') && follow.title.includes('draw') && follow.title.includes('flush'),
        'preview the next common definition and its two incoming calls');
      follow.click();
      const incoming=all('.concurrency-located-call');
      check(move.textContent.includes('draw → store_7'),'a rejoin keeps the opposite caller visible');
      check(side(1).contains(follow) && incoming.length===2 && incoming.every(node=>node.textContent.includes('store_7') && visible(node)) &&
        incoming[0].textContent!==incoming[1].textContent && joins.querySelector('output').textContent==='1 / 2',
        'rejoin on exact caller columns without selecting a different summary');
      const visit=q('.concurrency-rejoin-access');
      check(visit.title.includes('publish') && visit.title.includes('k_sem_give'),'preview the actual access after a rejoin');
      visit.click();
      const endpoints=all('.concurrency-route-end.concurrency-located-call');
      check(side(1).contains(visit) && endpoints.length===2 && endpoints.every(visible) &&
        !visible(middle) && sent.length===count && panel.pinned===pin,
        'jump directly from the join to both actual endpoints, retaining side, folds and editor selection');
      move.click();visit.click();
      check(side(0).contains(visit) && all('.concurrency-located-call').every(node=>incoming.includes(node)),
        'return to the rejoin on the other side without changing the selected segment');
      visit.click();visit.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      check(document.activeElement===visit && incoming.every(node=>node.classList.contains('concurrency-located-call')),
        'Escape steps back from endpoints to the same rejoin');
      follow.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      check(side(0).contains(follow) && !q('.concurrency-located-call') && sent.length===count && !visible(middle),
        'return to the split on the active side, preserving folds');
      visit.click();
      check(!visible(visit) && !q('.concurrency-located-call'),'a hidden endpoint shortcut is inert');
      q('.concurrency-return-fork').click();follow.click();
      check(!move.isConnected && document.activeElement===q('.concurrency-locate-fork'),'return to summary by mouse');
      const peerIncoming=joins.querySelectorAll('.concurrency-locate-incoming')[1];
      peerIncoming.click();
      const advance=q('.concurrency-shared-next');
      advance.click();advance.click();
      check(side(1).contains(advance) && right[0].getAttribute('aria-expanded')==='true' && !visible(middle),
        'walk through a collapsed common segment from the incoming caller without opening other folds');
      q('.concurrency-return-fork').click();advance.click();
      check(document.activeElement===peerIncoming && !visible(middle) && right[0].getAttribute('aria-expanded')==='false' &&
        !q('.concurrency-located-call') && sent.length===count,'restore the original fold and ignore the old arrow');
      right[1].click();
      check(left[1].getAttribute('aria-expanded')==='true' && visible(middle) && left[1].getAttribute('aria-current')==='step' &&
        right[0].getAttribute('aria-current')==='false' && left[1].getAttribute('aria-label').includes('store_7 → publish') &&
        right[0].getAttribute('aria-expanded')==='false' && joins.querySelector('output').textContent==='2 / 2' &&
        joins.querySelector('.concurrency-join-source').textContent.includes('store_7') && sent.length===count,
        'expanding one segment aligns the other pane and shared summary without opening source');
      const expandSummary=()=>q('.concurrency-shared-calls [aria-expanded]').click();
      expandSummary();
      const field=q('.concurrency-shared-calls input');
      field.focus();field.value='store_3';field.dispatchEvent(new Event('input'));
      for (const key of ['ArrowLeft','Home','End']) field.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      check(joins.querySelector('output').textContent==='2 / 2' && all('.concurrency-shared-call').length===1 &&
        document.activeElement===field && sent.length===count,'editing a filter cannot navigate to another shared segment');
      const filteredCall=q('.concurrency-locate-call');
      filteredCall.click();
      check(!q('.concurrency-shared-split'),'same access site has no split to visit');
      const endpoint=q('.concurrency-shared-access');
      endpoint.click();
      check(all('.concurrency-route-end.concurrency-located-call').length===2 && !q('.concurrency-fork-point'),
        'the exact access remains reachable even when filtered out');
      endpoint.click();
      check(all('.concurrency-located-call').every(node=>node.textContent.includes('store_3')) && visible(middle),
        'resume the filtered call and retain a manually open fold');
      q('.concurrency-return-fork').click();
      check(field.value==='store_3' && document.activeElement===filteredCall,'return to the exact filtered result');
      const [prevJoin,nextJoin]=joins.querySelectorAll('.concurrency-walk button');
      prevJoin.click();expandSummary();
      check(q('.concurrency-shared-calls input').value==='' && all('.concurrency-shared-call').length===6,'other segments filter independently');
      const firstField=q('.concurrency-shared-calls input');
      q('.concurrency-shared-calls .concurrency-origin-pages button:last-child').click();
      const page=q('.concurrency-shared-call');
      check(all('.concurrency-shared-call').length<6,'visit the partial page of the first segment');
      nextJoin.click();
      page.click();
      check(q('.concurrency-shared-calls input')===field && field.value==='store_3' && all('.concurrency-shared-call').length===1 &&
        visible(middle) && sent.length===count,'restore the open filtered segment and ignore detached sources');
      prevJoin.click();
      check(q('.concurrency-shared-calls input')===firstField && q('.concurrency-shared-call')===page,
        'return to the other segment without re-rendering its page');
      expandSummary();
      nextJoin.click();prevJoin.click();
      check(!q('.concurrency-shared-calls input') && !field.isConnected,'honour a manual collapse independently');
      nextJoin.click();
      middle.click();
      check(sent.at(-1).id===last.id && sent.at(-1).preserveFocus,'open the exact repeated call column after expansion');
      prevJoin.click();q('.concurrency-locate-fork').click();q('.concurrency-follow-split').click();
      const oldEndpoints=q('.concurrency-rejoin-access');
      oldEndpoints.click();
      q('.concurrency-next').click();oldEndpoints.click();
      check(!oldEndpoints.isConnected && !q('.concurrency-located-call'),'invalidate the old access columns and shortcuts');
      check(toggles(0)[1]===left[1] && middle.isConnected && visible(middle) && panel.pinned===pin,
        'moving only the endpoint preserves the existing segment controls and their state');
      middle.focus();middle.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!visible(middle) && document.activeElement===right[1] && left[1].getAttribute('aria-expanded')==='false',
        'escape collapses both sides without closing the comparison');
      left[0].click();
      check(joins.querySelector('output').textContent==='1 / 2' && !visible(middle) &&
        panel.root.scrollWidth<=panel.root.clientWidth+1,'return to the earlier split in a narrow pane');
      right[1].click();
      controls(0,'route-change')[1].click();
      check(!q('.concurrency-fold-toggle') && !q('.concurrency-fold-body') && visible(middle),
        'changing a hidden branch after expansion restores every original control on the unaffected side');
      choose(0,0);
      check(toggles(0).length===1 && visible(middle),'a different repeated call column breaks the second common segment');
      const next=controls(0,'route-next')[1];
      next.click();
      check(toggles(0).length===2 && toggles(0)[1].getAttribute('aria-expanded')==='true' &&
        visible(next) && visible(middle),'a matching call must not hide the stepper inside the shared segment');
      controls(0,'route-prev')[1].click();
      check(toggles(0).length===1 && visible(middle),'step away without rebuilding the shared peer');
      q('.concurrency-compare-entries').click();
      const remaining=all('.concurrency-route-call');
      left[0].click();right[1].click();
      check(!q('.concurrency-fold-toggle') && !q('.concurrency-fold-body') && remaining.every(visible) && remaining.length===21,
        'after closing, stale buttons cannot hide or change the full original path');
    }});
});

test('reuse the current pair of shared call sites across a long path and ignore homonymous definitions',browser_required,async t=>{
  const model=view([file('src/long.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    ...Array.from({length:48},(_,i)=>'void stage_'+i+'(void) { '+(i?'stage_'+(i-1):'dispatch')+'(); }'),
    'void left(void) { stage_47(); }',
    'void right(void) { stage_47(); }',
    'void worker(void) { left(); }',
    'void other(void) { right(); }',
    'K_THREAD_DEFINE(first,1024,worker,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(second,1024,worker,0,0,0,5,0,0);',
    'IRQ_CONNECT(7,1,other,0,0);'
  ].join('\n'))]);
  // Preserve resolved target identities but give the two local helpers the same display name.
  model.functions.find(fn=>fn.name==='right').name='left';
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:()=>{}});
      document.body.append(panel.root);panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      all('.concurrency-site').find(node=>node.textContent.includes('post')).click();
      q('.concurrency-site-origin[data-kind=thread]').click();
      q('.concurrency-compare').click();
      q('.concurrency-compare-side:last-child .concurrency-site-origin[data-kind=irq]').click();
      const definition=q('.concurrency-join-source');
      check(definition.textContent.includes('stage_47') && q('.concurrency-joins output').textContent==='1 / 1',
        'look up shared functions by definition, not by name');
      const pair=panel.finder.comparison;
      const short=all('.concurrency-joins .concurrency-locate-summary');
      const joined=pair.origins.joins.matches[0],fold=q('.concurrency-fold-toggle');
      check(short.length===2 && !joined.browse,'keep both end calls available without building a list');
      short[0].click();
      const seekDirect=q('.concurrency-route-seek input');
      check(seekDirect.value==='1' && seekDirect.max==='48' && fold.getAttribute('aria-expanded')==='false',
        'jump into the first call without exposing the folded middle');
      q('.concurrency-other-fork').click();
      seekDirect.value='24';seekDirect.dispatchEvent(new Event('change'));
      check(all('.concurrency-located-call').every(n=>n.textContent.includes('stage_23') && n.getClientRects().length) &&
        fold.getAttribute('aria-expanded')==='true' && pair.other.root.contains(seekDirect),'seek the hidden middle on the opposite side');
      q('.concurrency-return-fork').click();
      check(document.activeElement===short[0] && fold.getAttribute('aria-expanded')==='false' && !joined.browse,
        'return to the unchanged compact summary without initializing search or paged rows');
      const summary=()=>q('.concurrency-shared-calls [aria-expanded]');
      check(summary().textContent.includes('stage_23') && summary().title.includes('L29:23'),
        'the existing expansion control identifies the hidden call without mounting a list');
      short[1].click();
      check(q('.concurrency-route-seek input').value==='48' && q('.concurrency-located-call').textContent.includes('dispatch'),
        'the last shortcut starts at the physical tail');
      q('.concurrency-return-fork').click();
      check(!summary().textContent.includes('stage_23'),'returning at an exposed end removes the hidden marker');
      short[1].click();
      const fromTail=q('.concurrency-route-seek input');
      fromTail.value='24';fromTail.dispatchEvent(new Event('change'));
      q('.concurrency-return-fork').click();summary().click();
      const resumed=q('.concurrency-shared-result[aria-current=location]');
      check(joined.browse.start===18 && !joined.browse.index && resumed.contains(document.activeElement) &&
        resumed.textContent.includes('stage_23') && all('.concurrency-shared-call').length===6,
        'opening from a compact walk loads only the page containing the hidden call');
      const unfiltered=q('.concurrency-shared-calls input[type=range]');
      unfiltered.value='1';unfiltered.dispatchEvent(new Event('change'));
      summary().click();
      let reads=0;
      for (const side of [pair.current,pair.other]) for (const step of side.path.steps) {
        const caller=step.caller;
        Object.defineProperty(step,'caller',{get(){reads++;return caller;}});
      }
      const move=all('.concurrency-comparison .concurrency-footer .concurrency-walk button');
      const threads=all('.concurrency-compare-side:first-child .concurrency-site-origin[data-kind=thread]');
      for (let i=1;i<=25;i++) {threads[i%2].click();move[i%2].click();}
      check(!reads && definition===q('.concurrency-join-source') && pair.at===1,
        'same-handler registration and access changes do not scan either path or rebuild the links');
      q('.concurrency-shared-calls [aria-expanded]').click();
      const browse=pair.origins.joins.matches[0].browse;
      const input=q('.concurrency-shared-calls input');
      const find=word=>{input.value=word;input.dispatchEvent(new Event('input'));};
      check(!browse.index && all('.concurrency-shared-call').length===6,'opening the summary materializes a page only');
      const original=q('.concurrency-locate-call');
      for (const word of ['s','st','sta','stag','stage']) find(word);
      check(q('.concurrency-locate-call')===original && !reads,'narrow only the unseen tail without replacing identical visible rows');
      original.click();
      check(q('.concurrency-route-seek input').max==='47','reused links follow the latest filtered order');
      q('.concurrency-return-fork').click();
      reads=0;
      const index=browse.index;
      check(index.length===48 && browse.hits.length===47 && all('.concurrency-shared-call').length===6,
        'index the segment only on first query and still render just one page');
      const seek=q('.concurrency-shared-calls input[type=range]'),first=q('.concurrency-shared-call'),hits=browse.hits;
      seek.value='8';seek.dispatchEvent(new Event('input'));
      check(seek.max==='8' && seek.title.includes('stage_0') && q('.concurrency-shared-call')===first,
        'only preview the two ends of a deep page while dragging');
      seek.dispatchEvent(new Event('change'));
      check(browse.start===42 && all('.concurrency-shared-call').length===5 &&
        q('.concurrency-shared-call').textContent.includes('stage_4'),'jump into a partial filtered page');
      find('stage_2');find('stage_20');find('dispatch');
      check(seek.parentElement.hidden && browse.start===0,'a short result needs no page seek');
      find(' STAGE ');
      check(browse.hits===hits && browse.start===42 && seek.value==='8' && !seek.parentElement.hidden,
        'revisit the normalized filter and its precise page without rescanning');
      find('stage_3');find('stage_4');find('stage_5');find('stage_6');
      check(browse.recent.size===4 && !browse.recent.has('stage'),'evict the least recent shared subsets');
      find('dispatch');
      check(browse.index===index && all('.concurrency-shared-call').length===1 &&
        q('.concurrency-shared-call').textContent.includes('dispatch') && !reads,
        'changing filters reuses the same index without walking either route');
      const backFromSplit=()=>q('.concurrency-shared-split');
      const located=name=>all('.concurrency-located-call').length===2 &&
        all('.concurrency-located-call').every(n=>n.getClientRects().length && n.textContent.includes(name));
      const split=q('.concurrency-locate-fork');
      split.click();q('.concurrency-other-fork').click();
      check(backFromSplit().title.includes('dispatch') && fold.getAttribute('aria-expanded')==='false',
        'offer the adjacent call without expanding a long segment');
      backFromSplit().click();
      check(located('dispatch') && pair.other.root.contains(backFromSplit()),'start at the last shared call on the chosen side');
      const slider=q('.concurrency-route-seek input');
      check(slider.max==='48' && slider.value==='48','a split uses the entire path independent of the active query');
      slider.value='24';slider.dispatchEvent(new Event('input'));
      check(located('dispatch') && slider.title.includes('stage_23') && slider.title.includes('24 / 48'),
        'preview a single call without moving the two highlighted sites');
      slider.dispatchEvent(new Event('change'));
      check(located('stage_23') && document.activeElement===slider && pair.other.root.contains(slider),
        'release on the same side and keep the control focused');
      slider.value='12';slider.dispatchEvent(new Event('input'));
      slider.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      check(located('stage_23') && slider.value==='24','Escape cancels just the preview');
      slider.value='48';slider.dispatchEvent(new Event('change'));
      q('.concurrency-shared-prev').click();
      check(located('stage_0') && input.value==='dispatch' && fold.getAttribute('aria-expanded')==='true',
        'a physical predecessor remains reachable outside the current filter');
      backFromSplit().click();
      check(!q('.concurrency-located-call') && fold.getAttribute('aria-expanded')==='false',
        'return to the split and restore a temporary fold');
      backFromSplit().click();
      check(located('stage_0'),'resume the same call');
      q('.concurrency-return-fork').click();
      check(document.activeElement===split && fold.getAttribute('aria-expanded')==='false' && browse.index===index,
        'keep the original summary anchor, fold and search index');
      find('stage');q('.concurrency-locate-call').click();
      const filtered=q('.concurrency-route-seek input');
      check(filtered.max==='47','a summary uses the filtered subset');
      filtered.value='44';filtered.dispatchEvent(new Event('input'));filtered.dispatchEvent(new Event('change'));
      check(located('stage_3') && browse.start===0,'do not redraw the summary while walking');
      q('.concurrency-return-fork').click();
      check(browse.start===42 && document.activeElement===all('.concurrency-locate-call')[1] &&
        browse.index===index && input.value==='stage','return to the selected filtered result and page');
      const marked=()=>q('.concurrency-shared-result[aria-current=location]');
      find('stage_3');find('stage_34');find('');
      check(browse.start===42 && seek.value==='8' && marked()?.contains(all('.concurrency-locate-call')[1]) &&
        marked().textContent.includes('stage_3'),'clear back to the physical call last read in both paths');
      seek.value='1';seek.dispatchEvent(new Event('change'));
      find('stage_23');find('');
      check(!marked() && browse.start===0,'browsing search results alone does not replace a manually chosen page');
      slider.value='2';slider.dispatchEvent(new Event('change'));
      check(!q('.concurrency-located-call') && fold.getAttribute('aria-expanded')==='false','detached controls cannot navigate');
      q('.concurrency-sync').click();
      check(!!q('.concurrency-common-step') && !q('.concurrency-join-source'),'aligned entries share a long prefix');
      const prefix=()=>q('.concurrency-browse-prefix'),common=s=>q('.concurrency-common '+s);
      const firstSplit=q('.concurrency-first-split');
      firstSplit.click();backFromSplit().click();
      check(located('dispatch') && !pair.root.classList.contains('concurrency-folded'),'step back into a merged prefix');
      const escape=()=>backFromSplit().dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      escape();
      check(pair.root.classList.contains('concurrency-folded') && backFromSplit(),'Escape resumes the original split first');
      escape();
      check(document.activeElement===firstSplit && !backFromSplit(),'Escape returns to the split summary');
      common('.concurrency-common-toggle').click();firstSplit.click();backFromSplit().click();q('.concurrency-return-fork').click();
      check(!pair.root.classList.contains('concurrency-folded'),'leave manually expanded paths open');
      common('.concurrency-common-toggle').click();
      check(prefix() && !pair.origins.joins.prefixView.browse,'defer indexing the merged prefix');
      common('.concurrency-locate-summary').click();
      const prefixSeek=q('.concurrency-route-seek input');
      prefixSeek.value='26';prefixSeek.dispatchEvent(new Event('change'));
      q('.concurrency-return-fork').click();
      check(prefix().title.includes('stage_23') && !pair.origins.joins.prefixView.browse,
        'compact prefixes retain the matching offset despite their different depth');
      prefix().click();
      const field=common('input[type=search]');
      check(field===document.activeElement && all('.concurrency-common .concurrency-shared-call').length===6 &&
        marked()?.textContent.includes('stage_23') && common('input[type=range]').value==='5',
        'open a single page without expanding the full paths');
      field.value='stage_23';field.dispatchEvent(new Event('input'));
      const location=common('.concurrency-locate-call'),subset=pair.origins.joins.prefixView.browse.hits;
      const edge=common('.concurrency-locate-summary');
      edge.click();
      check(located('left') && q('.concurrency-route-seek input').value==='1','the compact prefix still addresses the complete path');
      q('.concurrency-return-fork').click();
      check(document.activeElement===edge && location.isConnected && field.value==='stage_23' &&
        pair.origins.joins.prefixView.browse.hits===subset,'preserve the open filtered prefix and its DOM');
      location.click();
      check(all('.concurrency-located-call').length===2 &&
        all('.concurrency-located-call').every(n=>n.getClientRects().length && n.textContent.includes('stage_23')) &&
        !pair.root.classList.contains('concurrency-folded'),'temporarily reveal the two matching columns');
      q('.concurrency-other-fork').click();q('.concurrency-shared-split').click();
      check(all('.concurrency-split.concurrency-located-call').length===2,'jump to the first split after the prefix');
      q('.concurrency-return-fork').click();
      check(location===document.activeElement && pair.root.classList.contains('concurrency-folded'),
        'resume the prefix result and merge both paths again');
      field.value='';field.dispatchEvent(new Event('input'));
      check(marked()?.textContent.includes('stage_23') && common('input[type=range]').value==='5',
        'clear the prefix search and show the surrounding calls without unfolding both paths');
      field.value='stage_23';field.dispatchEvent(new Event('input'));
      prefix().click();location.click();prefix().click();
      check(!q('.concurrency-located-call') && common('input').value==='stage_23' &&
        pair.origins.joins.prefixView.browse.hits===subset,'reuse prefix filters without reviving expired links');
      const key=()=>common('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      key();key();
      check(prefix()===document.activeElement && !common('input'),'Escape clears then closes the prefix search');
      let middleReads=0;
      // The summary links still need the first call and the one entering dispatch.
      for (const side of [pair.current,pair.other]) for (const step of side.path.steps.slice(1,-3)) {
        const row=step.row;
        Object.defineProperty(step,'row',{get(){middleReads++;return row;}});
      }
      for (let i=0;i<25;i++) move[i%2].click();
      check(!middleReads && pair.at===0 && all('.concurrency-split').length===2,'skip cached prefix and compare the new endpoint');
    }});
});

test('group thread and IRQ registrations by exact handler without losing a pinned route',browser_required,async t=>{
  const files=[file('src/main.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    'void poll(void) { dispatch(); }',
    ...Array.from({length:48},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,poll,0,0,0,5,0,0);')
  ].join('\n')),
  ...['a','b'].map((name,i)=>file('src/'+name+'.c',[
    'void dispatch(void);',
    'static void wake(void) { dispatch(); }',
    'K_THREAD_DEFINE(source_'+name+',1024,wake,0,0,0,5,0,0);',
    'IRQ_CONNECT('+(i+7)+',1,wake,0,0);'
  ].join('\n')))];
  const model=view(files);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,msg)=>sent.push(msg)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const right='.concurrency-compare-side:last-child ',shared='.concurrency-entry-comparison ';
      const group=(name,scope='')=>all(scope+'.concurrency-handler-choice').find(n=>n.textContent.includes(name));
      const entries=(scope='')=>all(scope+'.concurrency-site-origin');
      const selected=scope=>q(scope+'.concurrency-route-entry').textContent;
      const card=all('.concurrency-site').find(n=>n.textContent.includes('post'));
      card.click();
      const {current}=panel.finder.comparison,groups=current.filter.groups;
      check(groups.length===3 && group('poll').textContent.includes('48') && group('src/b.c').textContent.includes('2'),
        'homonymous local handlers remain distinct with counts for each exact definition');
      group('poll').click();
      check(current.filter.matches===groups[0].entries && !panel.finder.entryText && !panel.finder.rows,
        'a handler selection reuses the registration bucket without a text or global search index');
      entries()[0].click();
      const call=q('.concurrency-route-call'),pin=panel.pinned;
      group('src/a.c').click();
      check(entries().length===2 && entries()[1].textContent.includes('IRQ 7') && q('.concurrency-route-call')===call,
        'masking the selected registration keeps the pinned call path');
      group('src/a.c').click();
      check(entries().length===6 && entries()[0].getAttribute('aria-pressed')==='true','toggle back to all registrations');
      q('.concurrency-compare-entries').click();
      const rhs=panel.finder.comparison.entries.other,filtered=group('src/b.c',right);
      filtered.click();q(right+'[data-entry-kind=irq]').click();
      check(entries(right).length===1 && entries(right)[0].textContent.includes('IRQ 8') && selected(right).includes('IRQ 7'),
        'handler and IRQ filters intersect, without switching the comparison path');
      entries(right)[0].click();
      check(selected(right).includes('IRQ 8') && q('.concurrency-route-call')===call && panel.pinned===pin && !sent.length,
        'choosing a registration changes only the right path');
      const input=q(right+'.concurrency-entry-search');
      input.value='src/b.c IRQ 8';input.dispatchEvent(new Event('input'));
      check(entries(right).length===1 && selected(right).includes('IRQ 8'),'combine text, type and exact handler');
      const before=rhs.filter.groups;
      q('.concurrency-next').click();
      check(filtered===group('src/b.c',right) && rhs.filter.groups===before && filtered.getAttribute('aria-pressed')==='true',
        'stepping between columns reuses the filter and group index');
      q(right+'.concurrency-follow-entry').click();q('.concurrency-back-site').click();
      check(group('src/b.c',right).getAttribute('aria-pressed')==='true' && selected(right).includes('IRQ 8') &&
        entries(right).length===1 && input.value==='src/b.c IRQ 8','restore the exact handler filter and side');
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(entries(right).length===6 && !q(right+'.concurrency-handler-choice[aria-pressed=true]') && !input.value,
        'escape clears all filters before leaving comparison');
      q('.concurrency-compare').click();
      q('[data-group=shared]').click();
      group('src/a.c',shared).click();
      const options=all(shared+'.concurrency-entry-option');
      check(options.length===2 && panel.root.scrollWidth<=panel.root.clientWidth+1,'shared handler filter fits the narrow pane');
      options[1].click();
      const left='.concurrency-compare-side:first-child ';
      check(selected(right).includes('IRQ 7') && selected(left).includes('IRQ 7'),'align both sides to the exact registration');
      panel.choose(panel.selected,false);
      all('.concurrency-site').find(n=>n.textContent.includes('post')).click();
      check(current.filter.groups===groups,'the path search and object redraw share one registration index');
    }});
});

test('access origins revisit exact handler pages and bound repeated filter work per object',browser_required,async t=>{
  const model=view([file('src/events.c',[
    'K_SEM_DEFINE(done,0,1);',
    'K_MUTEX_DEFINE(lock);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_mutex_lock(&lock,K_NO_WAIT); }',
    ...Array.from({length:128},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,post,0,0,0,5,0,0);')
  ].join('\n')),...['a','b'].map((name,i)=>file('src/'+name+'.c',[
    'void post(void);',
    'static void wake(void) { post(); }',
    ...Array.from({length:64},(_,j)=>'K_THREAD_DEFINE(reader_'+name+'_'+j+',1024,wake,0,0,0,5,0,0);'),
    'IRQ_CONNECT('+(i?70:7)+',1,wake,0,0);'
  ].join('\n')))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_diagram','project_concurrency'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:op=>sent.push(op)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      q('.concurrency-origins').click();
      const source=panel.finder.origin;
      const groups=all('.concurrency-origin-panel .concurrency-handler-choice');
      const group=name=>groups.find(node=>node.textContent.includes(name));
      const search=text=>{source.search.value=text;source.search.dispatchEvent(new Event('input'));};
      const first=()=>q('.concurrency-origin');
      const card=q('.concurrency-site');
      check(groups.length===3 && group('src/a.c').textContent.includes('65'),'show exact handler definitions and counts');
      group('src/b.c').click();
      check(source.matches===source.group.entries && !panel.finder.rows,'no text or access index for a handler bucket');
      search('reader_b_1');
      const matched=source.matches;
      q('.concurrency-origin-next').click();
      const page=first().title;
      group('src/a.c').click();
      check(!first(),'a homonymous definition cannot claim registrations');
      group('src/b.c').click();
      check(first().title===page && source.matches===matched,'switching back recovers the exact page and results');
      search('reader_b_17');search('reader_b_1');
      check(source.matches===matched && !source.offset,'backspacing reuses the subset from the first page');
      search('IRQ 7');check(!first(),'exact IRQ number');
      search('IRQ 70');check(first().textContent.includes('IRQ 70'),'growing the vector checks the entire handler');
      first().click();
      const path=q('.concurrency-results .concurrency-route-call');
      group('src/a.c').click();source.locator.node.click();source.locator.node.click();
      check(!first() && path && path===q('.concurrency-results .concurrency-route-call') &&
        group('src/a.c').getAttribute('aria-pressed')==='true' && source.search.value==='IRQ 70',
        'return from the selected origin restores a masked handler filter without changing the route');
      const restore=panel.bookmark(true);
      for (let i=0;i<20;i++) search('reader_a_'+i);
      check(source.recent.size<=8 && ![...source.recent.values()].some(row=>row.matches===matched),
        'evict older text filters rather than retaining all prefixes');
      check(!sent.length && q('.concurrency-site')===card && panel.root.scrollWidth<=panel.root.clientWidth+1,
        'filtering preserves the graph and fits narrow panels');
      panel.choose([...panel.data.objects.values()].find(obj=>obj.name==='lock').key,false);
      check(!source.recent.size,'switching objects drops the old result cache');
      check(restore() && source.search.value==='IRQ 70' && !first() &&
        q('.concurrency-origin-panel [aria-pressed=true].concurrency-handler-choice').title.includes('src/a.c'),
        'history restores the exact handler rather than a similarly named registration');
      source.search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      check(!source.handler && !source.search.value && source.matches.length===258,'clear both handler and text');
    }});
});

test('entry filters share exact matches and keep comparison pages independent',browser_required,async t=>{
  const model=view([file('src/multi.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); k_sem_give(&done); }',
    'void fast(void) { post(); }',
    'void slow(void) { post(); }',
    ...Array.from({length:128},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,fast,0,0,0,5,0,0);'),
    ...Array.from({length:64},(_,i)=>'K_THREAD_DEFINE(reader_'+i+',1024,slow,0,0,0,5,0,0);'),
    'IRQ_CONNECT(7,1,fast,0,0);','IRQ_CONNECT(70,1,slow,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_diagram','project_concurrency'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?en:zh,send:op=>sent.push(op)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      q('.concurrency-site').click();q('.concurrency-compare').click();
      const sides=all('.concurrency-compare-side'),pair=panel.finder.comparison;
      const group=(i,name)=>[...sides[i].querySelectorAll('.concurrency-handler-choice')].find(n=>n.textContent.includes(name)).click();
      const type=(i,v)=>{
        const input=sides[i].querySelector('.concurrency-entry-search');
        input.value=v;input.dispatchEvent(new Event('input'));
      };
      const next=i=>sides[i].querySelector('.concurrency-site-origins .concurrency-steps .concurrency-origin-pages button:nth-child(2)').click();
      const left=pair.current,right=pair.other;
      group(0,'fast');group(1,'fast');
      sides[0].querySelector('.concurrency-site-origin').click();
      const pin=panel.pinned,selected=left.origin;
      type(0,'worker_');type(1,'worker_');
      check(left.filter.matches===right.filter.matches && left.filter.matches.length===128,
        'two call sites with the same registrations reuse their exact handler search');
      next(0);next(0);next(1);
      group(0,'slow');
      check(!left.filter.matches.length && left.start===0,'no matches for the other handler');
      group(0,'fast');
      sides[1].querySelector('[data-entry-kind=irq]').click();
      sides[1].querySelector('[data-entry-kind=all]').click();
      check(left.start===12 && right.start===6 && left.origin===selected && panel.pinned===pin,
        'recent handler and type filters retain separate pages without a path change');
      type(0,'worker_17');type(0,'worker_');
      check(left.start===0 && right.start===6 && left.filter.matches===right.filter.matches,
        'changing the query starts at the first result but keeps the other side intact');
      for (let i=0;i<20;i++) type(0,'worker_'+i);
      check(panel.finder.entryMatches.length<=8 && !sent.length,'bounded history stays local');
      type(0,'IRQ 7');type(0,'IRQ 70');
      check(!left.filter.matches.length,'exact IRQ does not leak from a different handler');
      panel.update({...model,revision:8});
      check(!panel.finder.entryMatches?.length,'no matches survive replacement of the model');
    }});
});

test('large handler pickers materialize options only on demand and preserve filters across history',browser_required,async t=>{
  const model=view([file('src/busy.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    ...Array.from({length:64},(_,i)=>'void handler_'+i+'(void) { post(); }\n'+
      'K_THREAD_DEFINE(worker_'+i+',1024,handler_'+i+',0,0,0,5,0,0);'),
    'IRQ_CONNECT(44,1,handler_63,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>en,send:()=>{}});
      document.body.append(panel.root);panel.update(model);
      const q=s=>panel.root.querySelector(s),picker=()=>q('.concurrency-by-handler select');
      q('.concurrency-site').click();
      const pick=picker(),filter=panel.finder.comparison.current.filter;
      check(pick.options.length===1 && pick.title.includes('64'),'large groups start with a single option');
      pick.focus();
      check(pick.options.length===65 && pick.options[64].textContent.includes('handler_63 · 2 · src/busy.c'),
        'focus exposes every distinct handler with its definition');
      pick.value='63';pick.dispatchEvent(new Event('change'));
      check(filter.matches.length===2 && filter.matches[0].name==='worker_63','select the last handler without paging');
      const option=pick.options[64],restore=panel.bookmark(true);
      pick.value='';pick.dispatchEvent(new Event('change'));
      check(filter.matches.length===65 && pick.options[64]===option,'clear without rebuilding native options');
      panel.update({...model,revision:9});restore();
      const next=picker();
      check(next!==pick && next.value==='63' && next.options.length===2,'restore only the selected option and placeholder');
      pick.value='0';pick.dispatchEvent(new Event('change'));
      next.focus();
      check(next.options.length===65 && next.value==='63' && panel.root.scrollWidth<=panel.root.clientWidth+1,
        'ignore detached input and retain the selected handler on first focus');
    }});
});

test('large site and comparison entry lists filter by registration while keeping both static paths',browser_required,async t=>{
  const model=view([file('src/signals.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    ...Array.from({length:80},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,dispatch,0,0,0,5,0,0);'),
    'IRQ_CONNECT(7,1,dispatch,0,0);',
    'IRQ_CONNECT(70,1,dispatch,0,0);',
    'K_THREAD_DEFINE(reader,1024,wait,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const history=ZephyrProjectDiagram.history(window),check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const sent=[],panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,history,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);
      if (innerWidth<700) panel.root.style.width='260px';
      panel.update(model);
      const all=s=>[...panel.root.querySelectorAll(s)],q=s=>panel.root.querySelector(s);
      const query=(input,text)=>{input.value=text;input.dispatchEvent(new Event('input'));};
      const key=(node,key)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
      const entries=()=>all('.concurrency-site-origin'),options=()=>all('.concurrency-entry-option');
      const selected=()=>all('.concurrency-site-origin[aria-pressed=true]').map(node=>node.textContent);
      const card=all('.concurrency-site').find(el=>el.textContent.includes('post'));
      card.click();
      const pin=panel.pinned,input=q('.concurrency-site-origins .concurrency-entry-search');
      check(!panel.finder.entryText && entries().length===6,'entry text is lazy even on a large site');
      const first=entries()[0];
      q('[data-entry-kind=thread]').click();
      check(first===entries()[0] && !panel.finder.entryText,'kind selection needs no string index or unchanged controls rebuilt');
      query(input,'L1');check(!entries().length,'shorter line does not include L10');
      query(input,'L10');check(entries().length===1,'longer exact line can recover entries');
      query(input,'L10:2');check(!entries().length,'exact column');
      query(input,'worker_79 dispatch signals.c L84:1');
      check(entries().length===1 && !panel.finder.origin.origins && !panel.finder.rows,'search one site without a workspace index');
      key(input,'Enter');
      const path=q('.concurrency-route-end');
      check(path && selected()[0].includes('worker_79') && !sent.length,'Enter previews a registration in place');
      query(input,'no-such-entry');
      const locate=all('.concurrency-site-origins .concurrency-origin-pages button')[2];
      check(!entries().length && !locate.hidden && !locate.parentElement.hidden,'a hidden selection remains reachable');
      locate.click();
      check(path===q('.concurrency-route-end') && !input.value && document.activeElement.textContent.includes('worker_79'),
        'locate clears only the masking filter and restores the selected page');
      locate.click();
      check(!entries().length && input.value==='no-such-entry' && document.activeElement===input &&
        q('[data-entry-kind=thread][aria-pressed=true]'),'back retains both query and thread filter');
      query(input,'worker_1');
      q('.concurrency-site-origins .concurrency-origin-pages button:nth-child(2)').click();
      const prior=panel.finder.comparison.current.filter.matches,head=entries()[0].textContent;
      locate.click();locate.click();
      check(input.value==='worker_1' && panel.finder.comparison.current.filter.matches===prior &&
        entries()[0].textContent===head && path===q('.concurrency-route-end') && !sent.length,
        'restore the exact matched page without rescanning or changing the route');
      locate.click();
      query(input,'worker_79');
      check(locate.hidden && !locate.classList.contains('concurrency-return-results'),'a new search discards the old return location');
      q('.concurrency-compare').click();
      const right=q('.concurrency-compare-side:last-child .concurrency-entry-search');
      query(right,'reader');key(right,'Enter');
      check(selected().length===2 && input.value==='worker_79' && right.value==='reader','each side has an independent filter');
      q('[data-group=shared]').click();
      const shared=q('.concurrency-entry-comparison .concurrency-entry-search');
      const cache=panel.finder.entryText;
      q('.concurrency-entry-comparison [data-entry-kind=irq]').click();
      check(options().length===2,'narrow the shared group to interrupts');
      query(shared,'IRQ 7');check(options().length===1 && options()[0].textContent.includes('IRQ 7 '),'IRQ 7 excludes 70');
      query(shared,'IRQ 70 dispatch');
      check(options().length===1 && options()[0].textContent.includes('IRQ 70'),'numeric query grows beyond previous filter');
      key(shared,'Escape');
      check(!shared.value && options().length===6 && document.activeElement===shared,'Escape resets the group filters before closing');
      query(shared,'dispatch signals.c L86:1');key(shared,'ArrowDown');
      check(options().length===1 && document.activeElement===options()[0],'keyboard focus follows filtered options');
      options()[0].click();
      check(!input.value && !right.value && selected().length===2 && selected().every(name=>name.includes('IRQ 70')) &&
        all('.concurrency-split').length===2 && !sent.length,'a shared selection unmasks both matching pages and keeps both paths');
      check(panel.finder.entryText===cache && card===q('.concurrency-site') && panel.pinned===pin,'reuse the entry index and diagram');
      history.go(-1);
      check(input.value==='worker_79' && right.value==='reader' && selected().length===2,'a single history step restores both filters');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1,'narrow view keeps both search fields in bounds');
      q('.concurrency-origins').click();
      const origins=q('.concurrency-origin-search');
      query(origins,'reader k_sem_give');check(!q('.concurrency-origin'),'do not include another API on the object');
      query(origins,'reader k_sem_take');check(q('.concurrency-origin').title.includes('k_sem_take'),'lookup an API and its caller');
      query(origins,'k_sem_give IRQ 7');check(all('.concurrency-origin').length===1,'object and site share exact IRQ matching');
    }});
});

test('revisit comparison groups and locate either registration without aligning the two paths',browser_required,async t=>{
  const model=view([file('src/gates.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    'void poll(void) { post(); wait(); }',
    ...Array.from({length:84},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,dispatch,0,0,0,5,0,0);'),
    ...Array.from({length:16},(_,i)=>'K_THREAD_DEFINE(sender_'+i+',1024,post,0,0,0,5,0,0);'),
    ...Array.from({length:16},(_,i)=>'K_THREAD_DEFINE(reader_'+i+',1024,wait,0,0,0,5,0,0);'),
    'IRQ_CONNECT(7,1,poll,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const group=kind=>q('[data-group='+kind+']').click();
      const field=()=>q('.concurrency-entry-comparison input');
      const search=(node,text)=>{node.value=text;node.dispatchEvent(new Event('input'));};
      const filter=text=>search(field(),text);
      const first=()=>q('.concurrency-entry-option');
      const selected=()=>all('.concurrency-entry-selected');
      const locators=()=>all('.concurrency-locate-entry');
      const next=()=>q('.concurrency-entry-options .concurrency-origin-pages button:last-child').click();
      all('.concurrency-site').find(node=>node.textContent.includes('post')).click();
      q('.concurrency-compare').click();
      const sides=all('.concurrency-compare-side');
      const select=(i,name)=>{
        search(sides[i].querySelector('input'),name);
        sides[i].querySelector('.concurrency-site-origin').click();
      };
      select(0,'worker_76');select(1,'worker_0');
      const pin=panel.pinned,chain=all('.concurrency-route-end');
      const picker=panel.finder.comparison.origins;
      group('shared');
      q('.concurrency-entry-comparison [data-entry-kind=thread]').click();
      q('.concurrency-entry-comparison .concurrency-handler-choice').click();
      filter('Worker_');
      for (let i=0;i<5;i++) next();
      const matches=picker.filter.matches;
      check(first().textContent.includes('worker_30') && locators().length===2,'two distinct registrations on other pages');
      const stale=locators()[0],page=q('.concurrency-entry-options .concurrency-origin-pages button');
      group('current');filter('sender');next();
      group('peer');filter('not found');
      check(!first() && !locators().length,'no shortcuts for a different group');
      group('shared');stale.click();page.click();
      check(field().value==='Worker_' && picker.filter.matches===matches && first().textContent.includes('worker_30') &&
        q('.concurrency-entry-comparison [data-entry-kind=thread][aria-pressed=true]') &&
        q('.concurrency-entry-comparison .concurrency-handler-choice[aria-pressed=true]'),
        'recover text, exact page, type, handler and cached matches, ignoring detached shortcuts');
      group('current');
      check(field().value==='sender' && first().textContent.includes('sender_6'),'independent current page');
      group('peer');group('peer');group('peer');
      check(field().value==='not found' && !first(),'closing and reopening keeps an empty result');
      group('shared');locators()[0].click();
      check(field().value==='Worker_' && selected().length===1 && document.activeElement===selected()[0] &&
        selected()[0].textContent.includes('worker_76'),'keep a compatible filter and focus the current registration');
      locators()[0].click();
      const back=q('.concurrency-entry-comparison .concurrency-return-results');
      back.click();
      check(picker.filter.matches===matches && field().value==='Worker_' && first().textContent.includes('worker_30') &&
        document.activeElement===field() && locators().length===2 && !sent.length,
        'visiting both registrations returns to the same filtered page in one step');
      filter('IRQ 7');back.click();
      check(field().value==='IRQ 7' && !q('.concurrency-entry-comparison .concurrency-return-results'),
        'a detached return button cannot replace the new search');
      locators()[1].click();
      check(!field().value && selected()[0].textContent.includes('worker_0') && document.activeElement===selected()[0] &&
        locators().length===1 && !sent.length && panel.pinned===pin && chain.length===2 &&
        chain.every((node,i)=>node===all('.concurrency-route-end')[i]),'unmask the other side without changing either path');
      select(0,'worker_1');
      check(selected().length===2 && !locators().length,'badges follow local path changes while the group is open');
      first().click();group('shared');
      check(selected().length===1 && selected()[0].textContent.includes(innerWidth<700?'两侧':'Both'),'coalesce a shared selection');
      filter('missing');
      check(locators().length===1 && panel.root.scrollWidth<=panel.root.clientWidth+1,'one narrow locator when both sides agree');
      q('.concurrency-compare').click();q('.concurrency-compare').click();group('shared');
      check(field().value==='' && first() && !sent.length,'ending the comparison releases its group filters');
    }});
});

test('recover comparison groups and pages across peer revisits and direction swaps',browser_required,async t=>{
  const model=view([file('src/queue.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void consume(void) { k_sem_take(&done,K_FOREVER); }',
    'void poll(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); consume(); poll(); }',
    ...Array.from({length:64},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,dispatch,0,0,0,5,0,0);'),
    ...Array.from({length:20},(_,i)=>'K_THREAD_DEFINE(reader_'+i+',1024,consume,0,0,0,5,0,0);'),
    ...Array.from({length:20},(_,i)=>'K_THREAD_DEFINE(writer_'+i+',1024,post,0,0,0,5,0,0);'),
    'IRQ_CONNECT(7,1,dispatch,0,0);',
    ...Array.from({length:10},(_,i)=>'void receive_'+i+'(void) { k_sem_take(&done,K_NO_WAIT); }\n'+
      'K_THREAD_DEFINE(receiver_'+i+',1024,receive_'+i+',0,0,0,5,0,0);')
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s);
      const group=name=>q('[data-group='+name+']').click();
      const active=()=>q('[data-group][aria-expanded=true]')?.dataset.group;
      const field=()=>q('.concurrency-entry-comparison input');
      const find=value=>{field().value=value;field().dispatchEvent(new Event('input'));};
      const first=()=>q('.concurrency-entry-option');
      const page=()=>q('.concurrency-entry-options .concurrency-origin-pages button:last-child').click();
      q('.concurrency-site').click();q('.concurrency-compare').click();
      const pair=panel.finder.comparison,{origins}=pair,pin=panel.pinned;
      group('shared');find('WORKER_');page();page();page();
      const shared=origins.filter.matches,groups=origins.groups;
      const stale=first();
      check(stale.textContent.includes('worker_18'),'read a later shared page');
      group('current');find('writer_');page();
      group('peer');find('reader_');page();page();
      const peer=origins.filter.matches;
      pair.next.click();
      check(!active() && !first() && !field().value,'new pair starts without inherited filters');
      group('shared');find('IRQ 7');
      check(first().textContent.includes('IRQ 7'),'another pair has its own shared group');
      pair.prev.click();stale.click();
      check(active()==='peer' && field().value==='reader_' && first().textContent.includes('reader_12') &&
        groups===origins.groups && peer===origins.filter.matches && panel.pinned===pin,
        'reuse the same partition and matched rows after returning to the first peer');
      const exchange=()=>q('.concurrency-swap-accesses').click();
      exchange();
      check(active()==='current' && field().value==='reader_' && first().textContent.includes('reader_12') &&
        groups===origins.groups && peer===origins.filter.matches,'exclusive group follows its real registration list across swaps');
      group('peer');
      check(field().value==='writer_' && first().textContent.includes('writer_6'),'reverse the other exclusive group independently');
      group('shared');exchange();
      check(active()==='shared' && field().value==='WORKER_' && first().textContent.includes('worker_18') &&
        shared===origins.filter.matches && !sent.length && panel.pinned===pin,'shared filtering survives both directions without editor traffic');
      group('shared');pair.next.click();
      check(active()==='shared' && field().value==='IRQ 7','a new primary does not erase the unrelated pair');
      pair.prev.click();
      check(!active() && !first(),'an explicitly closed group stays closed');
      group('shared');
      check(first().textContent.includes('worker_18'),'closing keeps the saved page for the next explicit visit');
      for (let i=0;i<10;i++) pair.next.click();
      check(origins.recent.length===8 && !origins.recent.includes(groups),'evict least recently visited pairs');
      for (let i=0;i<10;i++) pair.prev.click();
      check(!active() && origins.groups!==groups,'a cold pair cannot pick up a different list');
      check(panel.root.scrollWidth<=panel.root.clientWidth+1 && !sent.length,'read locally without horizontal overflow');
      pair.toggle.click();
      check(!origins.recent.length && !origins.groups,'close releases all comparison partitions');
      const large=Array.from({length:9000},(_,id)=>({id})),small=[large[0]];
      const left=origins.groupsFor(large,small);
      check(origins.groupsFor(small,large)===left,'an exchange reuses the large split without duplicating registrations');
      const latest=origins.groupsFor(large,[large[1]]);
      check(origins.recent.length===1 && origins.recent[0]===latest,'the registration budget can evict before the pair limit');
    }});
});

test('seek registration pages locally and preview only boundary rows before committing',browser_required,async t=>{
  const model=view([file('src/owners.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void wait(void) { k_sem_take(&done,K_NO_WAIT); }',
    'void dispatch(void) { post(); wait(); }',
    ...Array.from({length:70},(_,i)=>'K_THREAD_DEFINE(worker_'+i+',1024,dispatch,0,0,0,5,0,0);'),
    ...Array.from({length:13},(_,i)=>'K_THREAD_DEFINE(trace_'+i+',1024,dispatch,0,0,0,5,0,0);')
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_panorama','project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const sent=[],check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const panel=ZephyrProjectConcurrency.mount({t:(zh,en)=>innerWidth<700?zh:en,send:(op,row)=>sent.push(row)});
      document.body.append(panel.root);panel.update(model);
      if (innerWidth<700) panel.root.style.width='260px';
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const slider=scope=>q(scope+' .concurrency-page-seek input');
      const input=(node,value)=>{node.value=value;node.dispatchEvent(new Event('input'));};
      const apply=node=>node.dispatchEvent(new Event('change'));
      const escape=node=>node.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      q('.concurrency-site').click();
      const pin=panel.pinned,site=slider('.concurrency-site-origins');
      const choices=()=>all('.concurrency-site-origin'),initial=choices()[0];
      initial.click();
      const route=q('.concurrency-route-end'),filter=q('.concurrency-site-origins .concurrency-entry-search');
      site.focus();
      check(site.max==='14' && site.value==='1' && site.getAttribute('aria-label').includes(filter.placeholder),'describe the owning list');
      for (let i=2;i<=14;i++) input(site,i);
      check(choices()[0]===initial && site.title.includes('trace_8') && site.title.includes('trace_12') &&
        site.closest('.concurrency-preview-page') && !panel.finder.entryText,'dragging reads labels without rebuilding or indexing');
      escape(site);
      check(site.value==='1' && !site.closest('.concurrency-preview-page') && route===q('.concurrency-route-end'),
        'Escape only cancels the pending preview');
      input(site,14);apply(site);
      check(choices().length===5 && choices()[0].textContent.includes('trace_8') && document.activeElement===site &&
        route===q('.concurrency-route-end') && panel.pinned===pin && !sent.length,'commit a short last page without changing the registration');
      input(filter,'trace_');
      check(site.max==='3' && site.value==='1' && !site.parentElement.hidden,'exactly three pages show the seek control');
      input(site,3);apply(site);
      check(choices().length===1 && site.title.includes('trace_12') && !site.parentElement.lastElementChild.lastElementChild.textContent,
        'a single final registration is previewed once');
      input(filter,'worker_1');
      check(site.parentElement.hidden && choices().length===6,'two pages keep the ordinary paging controls only');
      input(filter,'');
      q('.concurrency-compare').click();
      const side=slider('.concurrency-compare-side:last-child');
      input(side,5);apply(side);
      q('[data-group=shared]').click();
      const group=slider('.concurrency-entry-comparison');
      group.focus();input(group,9);apply(group);
      check(document.activeElement===group && q('.concurrency-entry-option').textContent.includes('worker_48') &&
        site.value==='1' && side.value==='5','a comparison group does not page either independent side');
      q('[data-group=shared]').click();q('[data-group=shared]').click();
      check(group.value==='9' && group.title.includes('worker_48'),'show the restored range when returning to the group');
      q('.concurrency-origins').click();
      const origins=slider('.concurrency-origin-tools');
      input(origins,11);apply(origins);
      check(q('.concurrency-origin').textContent.includes('worker_60') && site.value==='1' && side.value==='5' && group.value==='9' &&
        panel.pinned===pin && !sent.length && panel.root.scrollWidth<=panel.root.clientWidth+1,
        'the object-wide origins retain their own page without displacing the comparison');
    }});
});

test('shortest access paths preserve equal branches and stop at indirect and deferred work',browser_required,async t=>{
  const model=view([file('src/pipeline.c',[
    'K_SEM_DEFINE(done,0,1);',
    'void post(void) { k_sem_give(&done); }',
    'void left(void) { left(); post(); }',
    'void right(void) { post(); }',
    'void slower(void) { left(); }',
    'void start(void) { slower(); left(); right(); }',
    'void deferred(void) { k_sem_give(&done); }',
    'K_WORK_DEFINE(job,deferred);',
    'void submit(void) { k_work_submit(&job); }',
    'K_THREAD_DEFINE(writer,1024,start,0,0,0,5,0,0);',
    'K_THREAD_DEFINE(submitter,1024,submit,0,0,0,5,0,0);'
  ].join('\n'))]);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:model,exercise:model=>{
      const check=(ok,msg)=>{if (!ok) throw Error(msg);},sent=[];
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,x)=>sent.push(x)});
      document.body.append(panel.root);
      const fn=name=>model.functions.find(fn=>fn.name===name);
      const q=s=>panel.root.querySelector(s),all=s=>[...panel.root.querySelectorAll(s)];
      const open=()=>{
        panel.update(model);q('.concurrency-origins').click();
        check(!q('.concurrency-origin-list').textContent.includes('submitter'),'a submission is not a direct call into deferred');
        all('.concurrency-origin').find(node=>node.textContent.includes('writer')).click();
      };
      open();
      const choices=all('.concurrency-route-choice');
      check(choices.map(node=>node.querySelector('code').textContent).join(',')==='left,right','exclude longer and cyclic detours');
      choices[1].click();
      check(sent.at(-1).id===fn('start').calls[2].id,'right branch opens the call in start');
      all('.concurrency-route-call')[1].click();
      check(sent.at(-1).id===fn('right').calls[0].id,'right suffix is not confused with the left one');
      fn('start').calls[2].direction='indirect';open();
      check(!q('.concurrency-route-choice') && q('.concurrency-route-call').textContent.includes('left'),'single target indirect calls are not direct links');
    }});
});

test('multiple access paths reuse distances and choices within both cache budgets',browser_required,async t=>{
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],styles:['project_concurrency','project_diagram'],
    input:view([file('src/main.c','int main(void) { return 0; }')]),exercise:model=>{
      const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:()=>{}});
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const entry=model.entries[0],root=model.functions[0];
      let visits=0,scans=0;
      const call=fn=>({direction:'call',targets:[fn.id],get inBuild(){scans++;return true;}});
      const targets=Array.from({length:10},(_,i)=>({id:i+10000,calls:[]}));
      const branches=Array.from({length:2999},(_,i)=>({id:i+100,get inBuild(){visits++;return true;},
        calls:targets.slice(0,6).map(call)}));
      root.calls=branches.map(call);
      model.functions.push(...branches,...targets);
      panel.update(model);
      const route=i=>panel.data.route(entry,targets[i]);
      const read=i=>route(i).options(root);
      for (let i=0;i<4;i++) check(read(i).length===branches.length,'all equally short options');
      visits=scans=0;
      for (let i=0;i<160;i++) check(read(i%4).length===branches.length,'stable choices');
      check(!visits && !scans,'warm alternation does not revisit nodes or scan caller sites');
      read(4);read(0);read(5);
      visits=0;read(0);check(!visits,'recently read target stays cached');
      read(1);check(visits>0,'total node budget evicts the oldest target');
      root.calls=targets.map(call);
      panel.update({...model,functions:[root,...targets],revision:8});
      const first=read(0);
      check(first.length===1 && first[0]===root.calls[0],'a new model never reuses the previous graph');
      for (let i=1;i<9;i++) read(i);
      scans=0;read(0);check(scans>0,'target count bounds small graphs too');
    }});
});

test('a resolved extern focuses the same queue and both task sites across files',browser_required,async t=>{
  const sources={
    'queues.h':'extern struct k_msgq samples;\nextern struct k_msgq unbound;',
    'main.c':'#include "queues.h"\nK_MSGQ_DEFINE(samples,sizeof(int),1,4);',
    'send.c':'#include "queues.h"\nvoid produce(void) { k_msgq_put(&samples,&n,K_FOREVER); }',
    'receive.c':'#include "queues.h"\nvoid consume(void) { k_msgq_get(&samples,&n,K_FOREVER); }',
    'other.c':'static struct k_msgq samples;\nvoid poll(void) { k_msgq_get(&samples,&n,K_NO_WAIT); }'
  };
  const files=Object.entries(sources).map(([path,source])=>{
    const row=file(path,source);
    row.graph.includes=direct_includes(source);
    row.object_index=index_object_file(source,row.graph,path);
    return row;
  });
  await exercise_webview(t,{scripts:['ui','project_diagram','project_concurrency'],input:view(files),exercise:model=>{
    const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:()=>{}});
    document.body.append(panel.root);panel.update(model);
    const names=[...panel.picker.options].map(row=>row.text);
    if (names.length!==3 || !['samples · main.c','samples · other.c','unbound · queues.h'].every(label=>names.some(n=>n.startsWith(label)))) {
      throw Error('Expected one public queue, one private queue, and the unresolved extern: '+names);
    }
    const other=model.objects.find(o=>o.path==='other.c');
    panel.focus_file(other.uri,other.line,other.column);
    const header=model.objects.find(o=>o.external && o.name==='samples');
    panel.focus_file(header.uri,header.line,header.column);
    const lane=panel.diagram.textContent;
    if (!panel.picker.selectedOptions[0].text.includes('main.c') || !lane.includes('produce') || !lane.includes('consume') || lane.includes('poll')) {
      throw Error('Header must focus only the public queue and its operations: '+lane);
    }
  }});
});
