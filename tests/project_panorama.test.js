'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {direct_includes}=require('../extension/sourceHeaderDiscovery');
const {build_project_flow}=require('../extension/studio_project_flow');
const {interrupt_config,bind_interrupts}=require('../extension/studio_interrupts');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');
const fixture=require('./helpers/panorama_fixture');

function uri(path) {return {path,scheme:'file',toString:()=>'file://'+path,with:changes=>uri(changes.path)};}
function model(sources) {
  const files=Object.entries(sources).map(([path,text])=>{
    const graph=inspect_buffer(path,text,{unlimited:true}).graph;
    graph.includes=direct_includes(text);return {path,uri:uri('/app/'+path),graph};
  });
  const {locations,...flow}=build_project_flow(files);
  return {...flow,status:'ready',revision:1};
}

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

test('generated IRQs compare controller-local devicetree claims and preserve conditional or unresolvable cases',async()=>{
  const header=['#define DT_N_NODELABEL_adc DT_N_S_adc',...['adc','timer','other'].flatMap((name,i)=>[
    '#define DT_N_S_'+name+'_IRQ_LEVEL 1','#define DT_N_S_'+name+'_STATUS_okay 1',
    '#define DT_N_S_'+name+'_IRQ_IDX_0_CONTROLLER DT_N_S_ctrl'+Number(i===2),
    '#define DT_N_S_'+name+'_IRQ_IDX_0_VAL_irq 18'])].join('\n');
  const cfg=await interrupt_config({workspace:{fs:{readFile:async u=>Buffer.from(u.path.endsWith('.config')?'CONFIG_SHARED_INTERRUPTS=y':header)}}},uri('/build'));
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
  const edge=q('.pan-edge[data-kind=io]');edge.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  const pulse=edge.querySelector('.diagram-pulse');
  check(edge.getAttribute('aria-pressed')==='true' && !pulse.hidden && getComputedStyle(pulse).display!=='none' && q('.pan-inspector').textContent.includes('→'),'edge direction, evidence and selection feedback');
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
