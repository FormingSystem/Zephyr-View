'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const {outline}=require('../extension/media/threadStudio/source_uml_model');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function fixture() {
  const uri=path=>({scheme:'file',path,toString:()=>'file://'+path,with:({path})=>uri(path)});
  const app=[
    'int main(void) {','  boot_display();','  if (ready()) {','    update_panel(1);','  }',
    '  update_panel(2);','  return 0;','}',
    'void boot_display(void) { update_panel(0); }','int ready(void) { return 1; }'
  ];
  const driver=[
    'void update_panel(int frame) {','  push_pixels(frame);','}',
    'void push_pixels(int frame) { flush(frame); }',
    ...Array.from({length:32},(_,i)=>'void on_event_'+i+'(void) { update_panel('+i+'); }')
  ];
  const files=[['src/main.c',app],['drivers/display.c',driver]].map(([path,lines])=>{
    const text=lines.join('\n');
    return {uri:uri('/app/'+path),path,text,graph:inspect_buffer(path,text).graph,applicationRoot:true,inBuild:true};
  });
  const {locations,...model}=build_project_flow(files);
  const main=model.functions.find(fn=>fn.name==='main'),{file,row}=locations.get(main.id);
  return {model:{...model,status:'ready',revision:1,applicationUri:'file:///app'},main,graph:function_flow(file.text,row)};
}

test('UML index uses actual layout keys, keeps grouped messages and reports a self-loop once',()=>{
  const node=(key,line)=>({key,name:'ping',row:{path:key+'.c',line,column:0}});
  const data={nodes:new Map([[0,node(0,4)],[1,node(1,2)],[2,node(2,3)]])};
  const pair={from:0,to:1,links:[{},{}]};
  const layout={positions:new Map([[0,{}],[1,{}]]),pairs:new Map([[0,pair],[1,{from:0,to:0}]])};
  const result=outline(data,layout,()=>'Function');
  assert.deepEqual(result.rows.map(item=>item.file),['0.c','1.c']);
  assert.equal(result.types.get('Function'),2);
  assert.equal(result.relations.get(1)[0].pair,pair);
  assert.deepEqual(result.relations.get(0).map(item=>item.direction),['both','out']);
  assert.equal(result.relations.get(1)[0].direction,'in');
});

test('UML drawers navigate offscreen participants, message evidence and activity steps without changing the export',
  browser_required,t=>exercise_webview(t,{
    scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','flowRoutePalette',
      'project_inline_flow','project_panorama','source_uml_model','source_uml_view'],
    styles:['project_panorama','project_studio','project_flow','project_diagram'],
    body:'<main id="project-studio"></main>',input:fixture(),
    exercise:({model,main,graph})=>{
      const check=(value,reason)=>{if (!value) throw Error(reason);};
      const messages=[];
      const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map([[main.id,graph]]),
        request_control(){},key:fn=>fn.name,reveal:row=>messages.push(row),send:(op,data)=>messages.push({op,...data})};
      const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},
        activate(){},locate(){},onKind:()=>view.sync(),save:args=>messages.push(args)});
      document.querySelector('main').append(view.root);
      view.communication.click();
      const canvas=view.canvas(),root=canvas.root;
      const get=selector=>root.querySelector(selector),all=selector=>[...root.querySelectorAll(selector)];
      const enter=text=>{const q=get('.uml-index input');q.value=text;q.dispatchEvent(new Event('input'));};
      const matching=name=>all('.uml-index-node').find(item=>item.querySelector('strong').textContent===name);
      const nav=canvas.navigator;
      check(!nav.index,'defer index until requested');
      nav.nodes.click();
      const index=nav.index;
      check(all('.uml-index-node').length===20,'bounded initial page');
      get('.uml-index-more').click();
      check(matching('on_event_30'),'more participants');
      enter('no such participant');
      check(get('.uml-index-empty'),'no matches');
      enter('DISPLAY.C L1:');
      matching('update_panel').click();
      check(canvas.data.nodes.get(canvas.selected).name==='update_panel','correct participant');
      check(matching('update_panel').getAttribute('aria-pressed')==='true','list highlights canvas selection');
      nav.links.click();
      const direction=get('.uml-index select');
      direction.value='in';direction.dispatchEvent(new Event('change'));
      check(!root.querySelector('.uml-index-results').textContent.includes('push_pixels'),'incoming only');
      const fromMain=all('.uml-index-relation').find(row=>row.querySelector('.uml-index-peer').textContent.includes('main'));
      check(fromMain.querySelector('.uml-index-link').textContent.includes('× 2'),'grouped calls');
      fromMain.querySelector('.uml-index-link').click();
      const evidence=all('.pan-inspector .pan-link');
      check(evidence.length===2,'one inspector item per source site');
      evidence[1].querySelector('button').click();
      check(messages.at(-1).id===main.calls.find(c=>c.line===6).id,'exact second source site');
      fromMain.querySelector('.uml-index-peer').click();
      check(canvas.selected===main.id && nav.index===index,'navigate neighbor without rebuilding');
      check(get('.uml-index-origin strong').innerText==='main','selection drives neighbors');
      root.style.width='320px';
      check(nav.panel.scrollWidth<=nav.panel.clientWidth+1 && nav.results.scrollWidth<=nav.results.clientWidth+1,'narrow drawer');
      get('.diagram-pane-toggle').click();
      check(root.classList.contains('diagram-pane-expanded'),'communication can fill the pane');
      get('.diagram-pane-toggle').click();
      nav.panel.querySelector('.uml-index-close').click();
      check(nav.panel.hidden,'close locally');
      view.export.click();
      check(messages.at(-1).kind==='communication' && !('id' in messages.at(-1)),'full application export');
      view.result({ok:true});
      view.activity.click();
      const activity=view.canvas(),steps=activity.navigator;
      steps.nodes.click();
      const decision=[...steps.results.querySelectorAll('.uml-index-node')].find(b=>b.textContent.includes('if ('));
      decision.click();
      check(activity.data.nodes.get(activity.selected).row.line===3,'activity selection follows source line');
      overview.model=undefined;view.sync();
      check(steps.panel.hidden && !steps.results.childElementCount,'stale graph clears the list');
    }
  }));
