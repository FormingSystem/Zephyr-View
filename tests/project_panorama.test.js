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
  const check=(ok,why)=>{if (!ok) throw Error(why);},opened=[];
  const pan=ZephyrProjectPanorama.mount({t:(_,en)=>en,reveal:r=>opened.push(r),details:r=>opened.push(r)});
  document.body.append(pan.root);pan.update(data);
  const q=s=>pan.root.querySelector(s),all=s=>[...pan.root.querySelectorAll(s)];
  const select=name=>all('.pan-node').find(b=>b.querySelector('strong').textContent===name).click();
  const topology=()=>all('.pan-edge').length+'/'+all('.pan-file').length;
  pan.focus_file('file:///app/events.h',1,0,true);
  check(q('.pan-inspector').textContent.includes('Included by') && q('.pan-inspector').textContent.includes('worker.c'),'header exposes its source dependents');
  all('.pan-inspector .pan-link button').find(b=>b.textContent==='irq.c').click();
  check(opened.at(-1).path==='irq.c' && opened.at(-1).id,'follow the include back to the native document');
  const initial=topology();pan.focus_file('file:///app/worker.c',3);
  check(topology()===initial && q('.pan-file.focused').title==='worker.c','file is focused inside the full topology');
  select('process');check(opened.at(-1).path==='processing.c','follow the downstream file');
  q('.pan-inspector .pan-link button').click();check(opened.at(-1).path==='worker.c','follow incoming edge back from the leaf');
  select('IRQ 18');check(q('.pan-route').textContent.includes('adc_isr›samples›read_sample›worker›consumer'),'trace ISR transfer to the receiving task');
  q('.pan-route button:last-child').click();check(opened.at(-1).name==='consumer','open thread registration');
  const overlay=pan.overlay;overlay.click();check(!q('.pan-node.irq') && q('.pan-edge.call'),'independent plain call overview');
  overlay.click();check(topology()===initial,'restore all concurrency edges');
  const port=pan.viewport,box=port.getBoundingClientRect(),cx=65,cy=52;
  const wheel=new WheelEvent('wheel',{ctrlKey:true,deltaY:-180,clientX:box.left+cx,clientY:box.top+cy,cancelable:true});
  const px=wheel.clientX-box.left-port.clientLeft,py=wheel.clientY-box.top-port.clientTop;
  const wx=(px-pan.x)/pan.scale,wy=(py-pan.y)/pan.scale,old=pan.scale;
  port.dispatchEvent(wheel);
  check(wheel.defaultPrevented && pan.scale>old && Math.abs(wx-(px-pan.x)/pan.scale)<.01 && Math.abs(wy-(py-pan.y)/pan.scale)<.01,'zoom anchored at cursor');
  pan.fit();check(pan.bounds.w*pan.scale<=port.clientWidth && pan.bounds.h*pan.scale<=port.clientHeight,'fit includes out-of-viewport content');
}
test('panoramic call, IRQ, object and task routes stay navigable at desktop and split-editor widths',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_panorama_model','project_panorama'],styles:['project_panorama'],exercise,input:model(fixture)}));
