'use strict';
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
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
  'void unknown(void) { k_sem_give(&p->wake); k_sem_take(&p->wake,K_NO_WAIT); }'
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
  const panel=ZephyrProjectConcurrency.mount({t:(_,en)=>en,send:(op,fields)=>sent.push({op,...fields}),onReport:()=>sent.push({op:'report'})});
  const root=panel.root,q=selector=>root.querySelector(selector);
  document.body.append(root);panel.update(model);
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
  q('.concurrency-object-name').click();
  check(sent.at(-1).id===model.objects.find(obj=>obj.name==='samples' && obj.path==='src/main.c').id,'object declaration');
  lanes()[1].querySelector('button').click();
  const receiver=model.functions.find(fn=>fn.name==='check_queue').calls.find(call=>call.name==='k_msgq_get');
  check(sent.at(-1).revision===7 && sent.at(-1).id===receiver.id,'navigate to the actual receive call');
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
  if(innerWidth<700)root.style.width='260px';
  check(root.scrollWidth<=root.clientWidth+1,'concurrency diagram overflows');
  q('.concurrency-report').click();check(sent.at(-1).op==='report','open full report');
  panel.update(hello);
  check(!q('.concurrency-select') && root.textContent.includes('No additional thread registration'),'hello world empty state');
  check(!q('.concurrency-diagnostic') && !q('.concurrency-lanes'),'old findings still shown');
  panel.update({status:'restricted'});
  check(root.textContent.includes('Trust the workspace') && !q('.concurrency-entry'),'restricted index retains a source link');
}

test('real concurrency-probe and a main-only app render source links, object lanes and honest empty states',browser_required,async t=>{
  await exercise_webview(t,{scripts:['ui','project_concurrency'],styles:['project_concurrency'],exercise,input:{
    model:view([probe,extra]),hello:view([file('src/main.c','int main(void) { printk("Hello World!"); return 0; }')])}});
});
