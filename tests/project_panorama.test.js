'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {index_object_file}=require('../extension/source_object_index');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');
const {build_project_flow}=require('../extension/studio_project_flow');
const {interrupt_config,bind_interrupts}=require('../extension/studio_interrupts');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const fixture=require('./helpers/panorama_fixture');

function uri(path) {return {path,scheme:'file',toString:()=>'file://'+path,with:changes=>uri(changes.path)};}
function model(sources) {
  const files=Object.entries(sources).map(([path,text])=>{
    const graph=inspect_buffer(path,text,{unlimited:true}).graph;
    graph.includes=direct_includes(text);return {path,uri:uri('/app/'+path),graph,object_index:index_object_file(text,graph,path)};
  });
  const {locations,...flow}=build_project_flow(files);
  return {...flow,status:'ready',revision:1};
}

test('GPIO bindings use the exact registration and visible handler, including distinct file-local handlers',()=>{
  const input=model({
    'main.c':'void incoming(void);\nint main(void) { gpio_init_callback(&cb, (&incoming), BIT(pin)); }',
    'driver.c':'void incoming(void) { k_sem_give(&ready); }',
    'left.c':'static void pressed(void) {}\nvoid left(void) { gpio_init_callback(&left_cb, pressed, 1); }',
    'right.c':'static void pressed(void) {}\nvoid right(void) { gpio_init_callback(&right_cb, pressed, 2); }',
    'unrelated.c':'void setup(void) { gpio_init_callback(&cb, pressed, 3); }'
  });
  require('../extension/media/threadStudio/project_panorama_model');
  const full=ZephyrPanoramaModel(input,(_,en)=>en),edges=full.edges.filter(edge=>edge.kind==='callback');
  assert.deepEqual(edges.map(e=>[full.nodes.get(e.from).name,full.nodes.get(e.to).name,full.nodes.get(e.to).row.path]),
    [['main','incoming','driver.c'],['left','pressed','left.c'],['right','pressed','right.c']]);
  const main=input.functions.find(fn=>fn.name==='main'),site=main.calls[0];
  assert.equal(edges[0].row.id,site.id);
  assert.ok(full.edges.some(e=>e.from===main.id && e.kind==='ref' && e.row.id===site.id));
  const app=ZephyrPanoramaModel.application(full,f=>f.path==='main.c');
  assert.equal(app.edges.filter(e=>e.kind==='callback').length,1);
  assert.ok(app.edges.some(e=>e.kind==='io' && e.row.name==='k_sem_give'));
  assert.equal(input.interrupts.bindings.length,0);
});

test('GPIO callback names respect parameters, locals, object declarations, macro and indirect expressions',()=>{
  const input=model({
    'main.c':[
      '#include "pointer.h"','typedef void (*handler_t)(void);',
      'void pressed(void) {}','void parameter(handler_t pressed) { gpio_init_callback(&cb, pressed, 1); }',
      'void setup(void) {','  { handler_t pressed=pick(); gpio_init_callback(&cb, pressed, 2); }',
      '  gpio_init_callback(&cb, pressed, 3);','  gpio_init_callback(&cb, table->pressed, 4);',
      '  gpio_init_callback(&cb, condition ? pressed : other, 5);','  gpio_init_callback(&cb, pointer, 6);',
      '#define ALIAS pressed','  gpio_init_callback(&cb, ALIAS, 7);','  gpio_init_callback(&cb, NULL, 8);','}'
    ].join('\n'),
    'pointer.h':'static void (*pointer)(void);',
    'elsewhere.c':'void pointer(void) {}\nvoid ALIAS(void) {}'
  });
  require('../extension/media/threadStudio/project_panorama_model');
  const full=ZephyrPanoramaModel(input,(_,en)=>en);
  assert.deepEqual(full.edges.filter(e=>e.kind==='callback').map(e=>[e.row.line,e.row.args,full.nodes.get(e.to).name]),
    [[7,'&cb, pressed, 3','pressed']]);
});

test('selecting a guarded GPIO callback binding shows the registration and opens its source',browser_required,t=>{
  const input=model({'main.c':'void pressed(void) {}\nint main(void) {\n  if (ready) gpio_init_callback(&cb, pressed, BIT(pin));\n}'});
  input.files[0].applicationRoot=true;
  return exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama'],
    styles:['project_panorama','project_diagram'],input,exercise:function(input){
      const opened=[],pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,reveal:row=>opened.push(row)});
      document.body.append(pan.root);pan.update(input);pan.camera.fit();
      const link=pan.root.querySelector('.diagram-edge[data-kind="callback"]');
      if (!link?.textContent.includes('True · Callback binding')) throw Error('missing visible guarded binding');
      link.dispatchEvent(new MouseEvent('click',{bubbles:true}));
      if (!pan.info.textContent.includes('gpio_init_callback(&cb, pressed, BIT(pin))')) throw Error('missing binding evidence');
      pan.info.querySelector('button').click();
      if (opened[0]?.line!==3 || opened[0]?.column!==13) throw Error('incorrect registration jump');
      pan.overlay.click();
      if (pan.root.querySelector('.diagram-edge[data-kind="callback"]')) throw Error('callback overlay remains visible');
    }});
});

test('re-indexing a focused path keeps the inspected decision or edge when step handles change',browser_required,t=>{
  const text='int main(int x) {\n a(); b(); c();\n if (x) yes(); else no();\n while (1);\n return 0;\n}';
  const symbol=inspect_buffer('main.c',text).graph.symbols.find(n=>n.name==='main');
  const graph=require('../extension/source_control_flow').function_flow(text,symbol);
  return exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_layout','project_panorama'],
    styles:['project_panorama','project_diagram'],input:graph,exercise:chart=>{
      const check=(pass,reason)=>{if (!pass) throw Error(reason);};
      const fn={id:33,uri:'file:///app/main.c',path:'main.c',name:'main',line:1};
      const pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,flow:true});
      document.body.append(pan.root);pan.viewport.style.height='250px';
      pan.control(chart,fn,true);
      const decision=chart.nodes.find(n=>n.control==='if');
      check(pan.selected===decision.id && pan.info.querySelector('strong').textContent==='if (x)','first focus and inspector agree');
      const rerun=offset=>({entry:chart.entry+offset,nodes:chart.nodes.map(n=>({...n,id:n.id+offset})),
        edges:chart.edges.map(e=>({...e,from:e.from+offset,to:e.to+offset}))});
      pan.clear('Reading');pan.control(rerun(100),fn,true);
      check(pan.selected===decision.id+100 && pan.cards.get(pan.selected).getAttribute('aria-pressed')==='true','restore decision by source identity');
      pan.selectEdge([...pan.layout.pairs.values()].find(e=>e.from===pan.selected && e.links[0].label==='no'));
      pan.clear('Reading');pan.control(rerun(200),fn,true);
      const restored=pan.layout.pairs.get(pan.edge);
      check(pan.selected===undefined && restored?.from===decision.id+200 && restored.links[0].label==='no','restore the actual false edge');
      check(pan.info.querySelector('strong').textContent==='if (x) → no();','inspector names both restored endpoints');
    }});
});

test('IRQ registrations and an extern queue join separate translation units without merging shadowed objects',()=>{
  const data=model({...fixture,'private.c':'static struct k_msgq samples;\nvoid private_use(void) { k_msgq_get(&samples,0,0); }',
    'unrelated.c':'void unknown(struct k_msgq *samples) { k_msgq_get(samples,0,0); }',
    'shadow.c':'#include "events.h"\nvoid local(struct k_msgq *samples) { k_msgq_get(samples,0,0); }'});
  const [adc,spare]=data.interrupts.bindings;
  assert.equal(adc.vector,18);assert.deepEqual(adc.peers,[spare.id]);assert.deepEqual(spare.peers,[adc.id]);
  assert.equal(data.functions.find(f=>f.id===adc.targets[0]).name,'adc_isr');
  const ref=name=>data.functions.find(f=>f.name===name).calls[0].object_id;
  assert.ok(ref('adc_isr'));assert.equal(ref('adc_isr'),ref('read_sample'));
  assert.notEqual(ref('adc_isr'),ref('private_use'));assert.equal(ref('unknown'),undefined);assert.equal(ref('local'),undefined);
});

test('the control canvas visibly separates an explicit else, loop body and exit, goto and its label',browser_required,t=>{
  const text=['void run(int n) {','  if (n > 0) high(); else low();','  while (n) {',
    '    if (n == 2) goto done;', '    --n;', '  }','done: finish();','}'].join('\n');
  const symbol=inspect_buffer('main.c',text).graph.symbols.find(n=>n.name==='run');
  const graph=require('../extension/source_control_flow').function_flow(text,symbol);
  return exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_layout','project_panorama'],
    styles:['project_panorama','project_diagram'],input:graph,exercise:g=>{
      const check=(ok,why)=>{if (!ok) throw Error(why);};
      const source=[],pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,flow:true,reveal:r=>source.push(r)});
      document.body.append(pan.root);
      pan.scene.style.width='2400px';
      pan.control(g,{id:6,uri:'file:///app/main.c',path:'main.c',name:'run',line:1});
      const at=name=>g.nodes.find(step=>step.name===name).id;
      const select=name=>{const id=at(name);pan.select(id,true,false);return pan.cards.get(id);};
      const connection=(from,to)=>{
        const p=[...pan.layout.pairs.values()].find(p=>p.from===at(from) && p.to===at(to));
        return pan.paths.get(p.key);
      };
      const label=(from,to)=>connection(from,to).querySelector('text').textContent;
      const test=select('n > 0'),title=test.querySelector('strong');
      check(test.checkVisibility() && title.clientWidth>=title.scrollWidth && title.clientWidth>45,
        'wide world keeps the full decision text readable at both viewport widths');
      check(getComputedStyle(test).clipPath.startsWith('polygon') && title.textContent==='if (n > 0)','visible diamond contains the expression');
      check(label('n > 0','high();')==='if · true' && label('n > 0','low();')==='else · false','both mutually exclusive arms identified');
      select('n == 2');
      check(label('n == 2','--n;')==='False','the implicit fall-through never acquires a source else');
      const loop=select('n');
      check(getComputedStyle(loop).clipPath!==getComputedStyle(test).clipPath && loop.textContent.includes('Loop condition'),'loop shape and text');
      check(label('n','n == 2')==='Enter body' && label('n','done')==='Exit loop' && label('--n;','n')==='Loop back','loop routes identify body, exit and return');
      const body=select('--n;');
      check(body.classList.contains('loop-body') && body.textContent.includes('Loop body') && pan.info.textContent.includes('while (n) · L3'),
        'the loop statement and inspector identify its lexical body');
      select('goto done;');
      const jump=connection('goto done;','done');
      check(jump.dataset.role==='goto' && jump.querySelector('text').textContent==='goto done','named jump destination');
      jump.dispatchEvent(new Event('diagram-pick'));
      check(jump.getAttribute('aria-pressed')==='true' && pan.info.textContent.includes('goto done; → done'),'select jump evidence');
      const target=select('done');
      check(target.dataset.control==='label' && target.textContent.includes('Label') && !target.classList.contains('loop-body'),'label outside the loop is identified separately');
      target.dispatchEvent(new MouseEvent('dblclick'));check(source.at(-1).line===7,'jump target opens exact source label');
    }});
});

function module_fixture() {
  const data=model({'demo/main.c':'int main(void) { service(); service(); missing(); return 0; }',
    'kernel/sem.c':'void service(void) { uart_write(); }\n'+Array.from({length:50},(_,i)=>'void worker_'+i+'(void) {}').join('\n'),
    'drivers/serial/mock.c':'void uart_write(void) { service(); }'});
  data.applicationUri='file:///app/demo';
  data.files.find(f=>f.path==='demo/main.c').application=true;
  return data;
}

test('module cells partition exact directed sites and preserve repeat calls and internal operations',()=>{
  require('../extension/media/threadStudio/project_panorama_model');
  const input=module_fixture(),t=(_,en)=>en;
  const data=ZephyrPanoramaModel(input,t),index=ZephyrPanoramaModel.modules(data,input.applicationUri,t,true);
  assert.deepEqual(index.ordered.map(b=>b.id),['app','kernel','drivers','ref']);
  assert.deepEqual(index.cells.get('app>kernel').links.map(e=>e.row.column),input.functions[0].calls.slice(0,2).map(c=>c.column));
  assert.equal(index.cells.get('kernel>drivers').links.length,1);assert.equal(index.cells.get('drivers>kernel').links.length,1);
  assert.equal(index.cells.get('app>ref').links.length,1);
  assert.equal([...index.cells.values()].reduce((sum,c)=>sum+c.links.length,0),data.edges.length);
  input.files.find(file=>file.path.includes('serial')).application=true;
  const owned=ZephyrPanoramaModel.modules(ZephyrPanoramaModel(input,t),input.applicationUri,t,true);
  assert.equal(owned.buckets.get('app').functions,2);
});

test('large panorama opens a directed matrix and drills through real symbols at both widths',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama'],
    styles:['project_panorama','project_diagram'],input:module_fixture(),exercise:function(input) {
      const check=(truth,message)=>{if (!truth) throw Error(message);};
      const opened=[],t=(_,en)=>en,history=ZephyrProjectDiagram.history(window);
      const pan=ZephyrProjectPanorama.mount({t,history,reveal:row=>opened.push(row)});
      document.body.append(pan.root);
      const small={...input,functions:input.functions.slice(0,1)};
      pan.update(small);check(pan.modules.mode==='flat','small model initially expanded');
      pan.update(input);const q=s=>pan.root.querySelector(s),all=s=>[...pan.root.querySelectorAll(s)];
      check(pan.scope==='application' && pan.modules.mode==='flat' && pan.data.nodes.size===6,'default design includes three connected functions, the missing call and two sites for service');
      check(all('.pan-node.site').length===2 && all('.pan-edge[data-kind=definition]').length===2,'both resolved calls lead to their implementation');
      pan.buildButton.click();
      check(all('.pan-node.module').length===4 && !q('.pan-node.fn'),'full build groups all indexed functions');
      const main=input.functions.find(f=>f.name==='main'),service=input.functions.find(f=>f.name==='service'),uart=input.functions.find(f=>f.name==='uart_write');
      pan.focus_file(main.uri,main.line);check(!!q('.pan-matrix'),'passive source cursor stays in matrix');
      q('[data-choice="app>kernel"]').click();check(all('.pan-inspector .pan-link').length===2,'one evidence row per site');
      all('.pan-inspector .pan-link')[1].lastChild.click();check(opened.at(-1).column===main.calls[1].column,'right occurrence opens');
      check(new Set(all('.pan-inspector .pan-link').map(row=>row.lastChild.textContent)).size===2,'same-line source positions are distinguishable');
      pan.focus_file(service.uri,service.line,service.column);check(pan.modules.choice==='app>kernel','opening evidence preserves selected matrix cell');
      all('.pan-inspector .pan-link')[0].children[2].click();check(pan.modules.anchor===service.id && pan.data.nodes.has(main.id) && pan.data.nodes.has(uart.id),'incoming and outgoing peers survive drill');
      check([...q('.pan-member-picker').children].some(o=>o.label.startsWith('Synchronization and IPC')),'kernel symbols are subcategorized');
      pan.focus_file(main.uri,main.line,true);check(pan.modules.anchor===service.id,'passive selection leaves intentional drill in place');
      const next=all('.pan-inspector .pan-link button').find(b=>b.textContent==='uart_write');next.click();
      check(pan.modules.anchor===uart.id && pan.data.nodes.has(service.id),'follow cross-module destination');
      pan.update({...input,revision:2});check(pan.modules.mode==='local' && pan.modules.anchor===uart.id,'incremental refresh preserves chosen symbol');
      q('.pan-up').click();check(!!q('.pan-matrix'),'return to overview');
      history.go(-1);check(pan.modules.mode==='local' && pan.modules.anchor===uart.id,'back restores symbol view');
      history.go(1);check(!!q('.pan-matrix'),'forward restores matrix');
      pan.focus_file(main.uri,main.line,0,true);check(pan.modules.anchor===main.id && pan.data.nodes.has(service.id),'explicit file focus crosses modules');
      const extra={...main,id:99001,name:'extra',uri:'file:///app/demo/late.c',path:'demo/late.c',calls:[]};
      pan.modules.overview(false);pan.focus_file(extra.uri,1,0,true);
      pan.update({...input,revision:3,files:[...input.files,{...extra,application:true}],functions:[...input.functions,extra]});
      check(pan.modules.anchor===extra.id && !pan.pendingFocus,'a requested file joins the next index revision');
      pan.update({...small,applicationUri:'file:///app/other'});check(pan.modules.mode==='flat','new small application resets presentation');
    }}));

test('application-owned units reach IRQ, task, queue and transitive dependencies without unrelated callers',()=>{
  require('../extension/media/threadStudio/project_panorama_model');
  const input=model({...fixture,'extra.c':'void unused(void) { process(1); }'});
  for (const f of input.files) f.applicationRoot=f.path==='main.c';
  const full=ZephyrPanoramaModel(input,(_,en)=>en),app=ZephyrPanoramaModel.application(full,f=>f?.applicationRoot);
  const names=[...app.nodes.values()].map(n=>n.name);
  for (const name of ['main','adc_isr','samples','consumer','worker','process']) assert.ok(names.includes(name),name);
  assert.ok(!names.includes('unused'));
});

test('panorama shows separate guarded call sites and keeps the module totals tied to source calls',browser_required,async t=>{
  const input=model({'main.c':[
    'int main(void) {',
    '  printf("%s", CONFIG_BOARD_TARGET);',
    '  printf("always");',
    '#ifdef CONFIG_TRACE',
    '  if (value) printf("yes"); else printf("no");',
    '#else',
    '  fallback();',
    '#endif',
    '}'
  ].join('\n'),'backend.c':'void fallback(void) {}'});
  input.applicationUri='file:///app';
  for (const f of input.files) f.applicationRoot=f.path==='main.c';
  const fn=input.functions.find(f=>f.name==='main');
  for (const call of fn.calls.filter(s=>s.name==='printf')) call.linkedArchive='libc.a(printf.o)';
  await exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama'],
    styles:['project_panorama','project_diagram'],input,exercise:function(model){
      const check=(truth,msg)=>{if (!truth) throw Error(msg);},opened=[],t=(_,en)=>en;
      const pan=ZephyrProjectPanorama.mount({t,reveal:row=>opened.push(row)});document.body.append(pan.root);
      pan.update(model);pan.camera.fit();
      const nodes=[...pan.data.nodes.values()],runtime=nodes.find(n=>n.kind==='guard-runtime'),pp=nodes.find(n=>n.kind==='guard-preprocessor');
      check(runtime && pp && nodes.filter(n=>n.kind.startsWith('guard-')).length===2,'one shared decision per source condition');
      const edges=pan.data.edges,to=(from,branch)=>edges.filter(e=>e.from===from.key && e.branch===branch).map(e=>pan.data.nodes.get(e.to));
      check(to(pp,'true').includes(runtime) && to(pp,'false').some(n=>n.name==='fallback'),'nested compilation paths');
      check(to(runtime,'true')[0].row.args==='"yes"' && to(runtime,'false')[0].row.args==='"no"','same-line calls stay on distinct arms');
      const labels=[...pan.root.querySelectorAll('.diagram-branch-label')].map(n=>n.textContent);
      check(labels.includes('False') && labels.includes('True'),'visible branch labels');
      const macro=pan.root.querySelector('.pan-node .diagram-guard.macro');
      check(macro?.textContent.includes('CONFIG_BOARD_TARGET'),'argument macro on call card');
      pan.cards.get(runtime.key).dispatchEvent(new MouseEvent('dblclick'));
      check(opened.pop().id===runtime.row.id,'decision jumps to its source handle');
      const main=nodes.find(n=>n.name==='main');
      check(edges.filter(e=>e.from===main.key && pan.data.nodes.get(e.to).kind==='library').length===2,'two unconditional calls stay direct');
      const total=[...pan.modules.index.cells.values()].reduce((n,cell)=>n+cell.links.length,0);
      check(total===5,'five actual calls counted once');
      pan.modules.focus(main.key,false);pan.camera.fit();
      check(pan.cards.has(runtime.key),'module drill preserves the two nested decisions');
      pan.overlay.click();
      check(pan.layout.positions.has(runtime.key),'condition remains visible with the concurrency overlay off');
    }});
});

test('application and full build have independent navigation, linked calls and exact locations',browser_required,t=>{
  const input=model({'main.c':'int main(void) { printf("one"); printf("two"); return 0; }',
    'disabled.c':'void inactive(void) { fake(); }','kernel/main_weak.c':'int main(void) { return 0; }'});
  input.applicationUri='file:///app';
  for (const f of input.files) {f.application=true;f.applicationRoot=f.path==='main.c';f.inBuild=f.path!=='disabled.c';}
  for (const s of input.functions[0].calls) s.linkedArchive='libc.a(printf.o)';
  return exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama'],
    styles:['project_panorama','project_diagram'],input,exercise:function(input){
      const check=(truth,msg)=>{if (!truth) throw Error(msg);};
      const history=ZephyrProjectDiagram.history(window),opens=[],pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,history,reveal:r=>opens.push(r)});
      document.body.append(pan.root);pan.set_scope('application',false);pan.update(input);
      const library=[...pan.root.querySelectorAll('.pan-node.library')];
      check(pan.data.nodes.size===3 && pan.layout.pairs.size===2 && library.length===2,'only main and two linked occurrences');
      check(library[0].textContent.includes('"one"') && library[1].textContent.includes('"two"'),'individual operands');
      check(pan.modules.countLabel(pan.modules.index.buckets.get('lib')).includes('2 linked library calls'),'library counts identify call sites');
      library[1].click();check(pan.info.textContent.includes('libc.a(printf.o)') && pan.info.textContent.includes('Linked library function'),'linker evidence');
      pan.info.querySelector('button').click();check(opens.at(-1).column===input.functions[0].calls[1].column,'exact source location');
      pan.focus_file(opens.at(-1).uri,opens.at(-1).line,opens.at(-1).column);check(library[1].getAttribute('aria-pressed')==='true','native selection stays on the second library call');
      pan.overlay.click();check(pan.root.querySelectorAll('.pan-node.library').length===2,'library independent of overlay');
      pan.update({...input,revision:2});check(pan.info.textContent.includes('"two"'),'selection retained on incremental index');
      pan.buildButton.click();check(pan.data.nodes.size>3 && pan.scope==='build','full index available');
      history.go(-1);check(pan.scope==='application' && pan.info.textContent.includes('"two"'),'scope and exact occurrence restored');
      pan.focus_file(input.functions.find(fn=>fn.name==='inactive').uri,1,0,true);
      check(pan.scope==='build' && pan.info.textContent.includes('inactive'),'explicit search can focus another source');
      pan.set_scope('application',false,true);
      check(pan.modules.mode==='flat' && pan.selected===input.functions[0].id && pan.data.nodes.size===3,'parsing the application returns to the design entry');
    }});
});

test('an IRQ selected beside its handler exposes every handoff beyond the local neighborhood',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama_modules','project_panorama'],
    styles:['project_panorama','project_diagram'],input:model(fixture),exercise:function(input) {
      const pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,reveal:()=>{}});document.body.append(pan.root);pan.update(input);
      const handler=input.functions.find(fn=>fn.name==='adc_isr'),task=input.entries.find(e=>e.name==='consumer');
      pan.modules.overview(false);pan.focus_file(handler.uri,handler.line,0,true);
      if (pan.data.nodes.has(task.id)) throw Error('test requires a receiving task outside the immediate neighborhood');
      pan.select(input.interrupts.bindings.find(irq=>irq.handler==='adc_isr').id);
      const consumer=[...pan.root.querySelectorAll('.pan-route button')].find(b=>b.textContent==='consumer');
      if (!consumer) throw Error('missing downstream task');consumer.click();
      if (pan.modules.anchor!==task.id || !pan.root.querySelector('.pan-selection strong')?.textContent.includes('consumer')) throw Error('cannot follow remote handoff step');
      pan.overlay.click();if (!pan.root.querySelector('.pan-matrix') || pan.root.querySelector('[data-choice="other>other"]')?.textContent==='') throw Error('overlay can be disabled in object focus');
    }}));

test('generated IRQs compare controller-local devicetree claims and preserve conditional or unresolvable cases',async()=>{
  const header=['#define DT_N_NODELABEL_adc DT_N_S_adc',...['adc','timer','other'].flatMap((name,i)=>[
    '#define DT_N_S_'+name+'_IRQ_LEVEL 1','#define DT_N_S_'+name+'_STATUS_okay 1',
    '#define DT_N_S_'+name+'_IRQ_IDX_0_CONTROLLER DT_N_S_ctrl'+Number(i===2),
    '#define DT_N_S_'+name+'_IRQ_IDX_0_VAL_irq 18'])].join('\n');
  const macros=new Set();
  const cfg=await interrupt_config({workspace:{fs:{readFile:async u=>Buffer.from(u.path.endsWith('.config')?'CONFIG_SHARED_INTERRUPTS=y':
    u.path.endsWith('autoconf.h')?'#define CONFIG_BOOT_DELAY 10':header)}}},uri('/build'),macros);
  for (const name of ['CONFIG_SHARED_INTERRUPTS','CONFIG_BOOT_DELAY','DT_N_NODELABEL_adc']) assert.ok(macros.has(name));
  assert.deepEqual(cfg.devices.map(d=>d.peers.length),[1,1,0]);assert.equal(cfg.shared,true);
  const data=model({'irq.c':'#if FEATURE\nIRQ_CONNECT(18, 2, a, 0, 0);\n#else\nIRQ_CONNECT(18, 2, b, 0, 0);\n#endif\nIRQ_CONNECT(DT_IRQN(DT_NODELABEL(adc)), 2, c, 0, 0);\nIRQ_CONNECT(runtime_line(), 2, d, 0, 0);'});
  const {bindings:[a,b,c,d]}=bind_interrupts(data.interrupts.bindings,cfg);
  assert.deepEqual(a.peers,[c.id]);assert.deepEqual(b.peers,[c.id]);assert.equal(c.vector,18);
  assert.equal(d.vector,undefined);assert.deepEqual(d.peers,[]);
});

function exercise(data) {
  const check=(ok,why)=>{if (!ok) throw Error(why);},opened=[],fallback=[];
  const history=ZephyrProjectDiagram.history(window,step=>fallback.push(step));
  const pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,history,reveal:r=>opened.push(r),details:r=>opened.push(r)});
  document.body.append(pan.root);pan.update(data);
  const q=s=>pan.root.querySelector(s),all=s=>[...pan.root.querySelectorAll(s)];
  const card=name=>all('.pan-node').find(b=>b.querySelector('strong').textContent===name);
  const topology=()=>pan.layout.positions.size+'/'+pan.layout.pairs.size;
  check(!q('.pan-file') && !all('.pan-node strong').some(b=>/\.[ch]$/.test(b.textContent)),'execution symbols are the vertices');
  const initial=topology();
  pan.focus_file('file:///app/events.h',1,0,true);
  check(q('.pan-inspector').textContent.includes('Included by') && q('.pan-inspector').textContent.includes('worker.c'),'includers are available in details');
  const irqFile=all('.pan-inspector .pan-link').find(row=>row.firstChild.textContent==='irq.c');
  irqFile.lastChild.click();check(opened.pop().path==='irq.c','explicit source button on a header dependency');
  pan.focus_file('file:///app/worker.c',3,0,true);
  check(topology()===initial && card('read_sample').matches('.file-focus[aria-pressed=true]'),'focusing a file retains cross-file topology');
  const processLink=all('.pan-inspector .pan-link button').find(b=>b.textContent==='process');
  processLink.click();check(q('.pan-selection strong').textContent==='process' && !opened.length,'follow downstream without opening the editor');
  const key=key=>window.dispatchEvent(new KeyboardEvent('keydown',{key,altKey:true,cancelable:true,bubbles:true}));
  key('ArrowLeft');check(q('.pan-selection strong').textContent==='read_sample','back across files');
  key('ArrowRight');check(q('.pan-selection strong').textContent==='process','forward across files');
  const process=card('process');
  process.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,clientX:80,clientY:90}));
  check(!q('[role=tooltip]').hidden && q('[role=tooltip]').textContent.includes('processing.c'),'hover exposes exact file');
  process.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  const menu=document.querySelector('[role=menu]');
  check(menu.textContent.includes('Show control flow'),'context actions expose function analysis');
  [...menu.children].find(b=>b.textContent==='Open source').click();check(opened.pop().path==='processing.c','native source from menu');
  pan.camera.fit();const irq=all('.pan-node.irq').find(b=>b.dataset.tip.includes('adc_isr'));
  irq.click();check(q('.pan-route').textContent.replaceAll(' ','').includes('adc_isr›samples›read_sample›worker›consumer'),'IRQ to receiving task');
  q('.pan-route button:last-child').click();check(q('.pan-selection strong').textContent==='consumer','thread registration details');
  pan.overlay.click();check(!q('.pan-node.irq') && q('.pan-edge[data-kind=call]'),'independent plain call overview');
  pan.overlay.click();check(topology()===initial,'restore concurrency relations');
  pan.camera.fit();
  const edge=q('.pan-edge[data-kind=io]');edge.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  check(edge.getAttribute('aria-pressed')==='true' && parseFloat(getComputedStyle(edge.querySelector('.diagram-ink')).strokeWidth)>2 && !edge.querySelector('.diagram-pulse') && q('.pan-inspector').textContent.includes('→'),'edge direction, evidence and selection feedback');
  const cam=pan.camera,port=pan.viewport,box=port.getBoundingClientRect();
  const wheel=options=>{const event=new WheelEvent('wheel',{...options,clientX:box.left+65,clientY:box.top+52,cancelable:true});port.dispatchEvent(event);return event;};
  let x=cam.x,y=cam.y;wheel({deltaY:45});check(cam.y===y-45 && cam.x===x,'wheel pans vertically');
  y=cam.y;wheel({shiftKey:true,deltaY:22});check(cam.x===x-22 && cam.y===y,'shift-wheel pans horizontally');
  const px=Math.floor(box.left+65)-box.left-port.clientLeft,py=Math.floor(box.top+52)-box.top-port.clientTop;
  const wx=(px-cam.x)/cam.scale,wy=(py-cam.y)/cam.scale,old=cam.scale;
  check(wheel({ctrlKey:true,deltaY:-180}).defaultPrevented && cam.scale>old && Math.abs(wx-(px-cam.x)/cam.scale)<.01 && Math.abs(wy-(py-cam.y)/cam.scale)<.01,'cursor anchored zoom');
  cam.fit();check(pan.layout.w*cam.scale<=port.clientWidth && pan.layout.h*cam.scale<=port.clientHeight,'fit all');
}
test('panoramic call, IRQ, object and task routes stay navigable at desktop and split-editor widths',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama'],styles:['project_panorama','project_diagram'],exercise,input:model(fixture)}));

test('panorama and concurrency follow the selected global and kernel object through the same indexed sites',browser_required,async t=>{
  const input=model({'state.c':'int count;\nK_SEM_DEFINE(ready, 0, 1);',
    'worker.c':'extern int count;\nextern struct k_sem ready;\nvoid put(void) { count++; k_sem_give(&ready); }\nvoid wait(void) { k_sem_take(&ready, K_FOREVER); observe(&ready); }',
    'private.c':'static int count;\nint other(void) { return count; }'});
  await exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama','project_concurrency'],
    styles:['project_panorama','project_diagram','project_concurrency'],input,exercise:function(model) {
      const check=(truth,message)=>{if (!truth) throw Error(message);},t=(_,en)=>en;
      const count=model.trackedObjects.find(o=>o.name==='count' && !o.file_local),sem=model.trackedObjects.find(o=>o.name==='ready');
      const history=ZephyrProjectDiagram.history(window),events=[];
      const panorama=ZephyrProjectPanorama.mount({t,history,reveal:row=>events.push(row)});
      const concurrency=ZephyrProjectConcurrency.mount({t,history,send:(op,row)=>events.push({op,...row})});
      document.body.append(panorama.root,concurrency.root);panorama.update(model);concurrency.update(model);
      panorama.focus_object(count);check(panorama.data.nodes.get(panorama.selected).row.trackKey===count.key,'selected global identity');
      const edges=panorama.data.edges.filter(e=>e.row.trackKey===count.key);
      check(edges.length===2 && edges.every(e=>e.row.path==='worker.c'),'increment has read and write, private count excluded');
      check(ZephyrPanoramaModel.access_lanes({role:'address',operation:'k_msgq_get'})[0]==='access','buffer address is not the kernel object');
      concurrency.focus_object(count);
      const obj=concurrency.data.objects.get(concurrency.selected);
      check(obj.sites.length===2 && obj.sites.every(s=>s.fn.name==='put'),'count in both access lanes');
      concurrency.reveal(obj.sites[0].call);
      check(events.at(-1).key===count.key && events.at(-1).op==='objectLocation','source handle matches same definition');
      concurrency.focus_object(sem);concurrency.focus_object(sem);
      const sites=concurrency.data.objects.get(concurrency.selected).sites;
      check(sites.length===3 && sites.some(s=>s.call.trackKey===sem.key),'two kernel calls and one extra address, no duplicates');
      panorama.focus_object(sem);check(panorama.selected===sem.kernelId,'reuse existing semaphore node');
    }});
});
