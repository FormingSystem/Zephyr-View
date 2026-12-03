'use strict';

const {test}=require('node:test');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function application(sources={
    'main.c':['int main(int x) {','  if (x) {','    x = helper(1);','  } else {','    x = helper(2);','  }','  return x;','}'],
    'helper.c':['int helper(int n) {','  return leaf(n);','}'],
    'leaf.c':['int leaf(int n) {','  if (n) return helper(n-1);','  int result = 0;',
      '  if (result < 0) {} else {}','  switch(n) { case 0: return result; }',
      '  result = transform(result) + transform(n);','  return result;','}','int transform(int x) { return x + 1; }']
  },context) {
  const uri=path=>({scheme:'file',path,toString:()=>'file://'+path,with:({path})=>uri(path)});
  const files=Object.entries(sources).map(([path,lines])=>{
    const text=lines.join('\n');return {path,text,uri:uri('/app/'+path),graph:inspect_buffer(path,text).graph,applicationRoot:true,inBuild:true};
  });
  const {locations,...model}=build_project_flow(files);
  const graphs=Object.fromEntries(model.functions.map(fn=>{
    const {file,row}=locations.get(fn.id);return [fn.id,function_flow(file.text,row,context)];
  }));
  return {graphs,model:{...model,type:'projectFlow',status:'ready',mode:'database',revision:9,scanned:files.length,applicationUri:'file:///app'}};
}

function exercise({model,graphs}) {
  const check=(value,why)=>{if (!value) throw Error(why);};
  const receive=data=>window.dispatchEvent(new MessageEvent('message',{data}));
  const requests=()=>messages.filter(m=>m.action==='projectFlow' && m.op==='controlFlow');
  function reply(owner) {
    const req=requests().at(-1);
    check(req?.id===owner.id && req.revision===model.revision,'expected native CFG request for '+owner.name);
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
  }
  const q=s=>document.querySelector(s),within=(root,s)=>[...root.querySelectorAll(s)];
  const byText=(root,text)=>within(root,'button').find(b=>b.textContent===text);
  const main=model.functions.find(f=>f.name==='main'),helper=model.functions.find(f=>f.name==='helper'),leaf=model.functions.find(f=>f.name==='leaf');
  receive({type:'openProjectStudio',application:'Inline flow',trusted:true});
  check(messages.some(m=>m.op==='refresh'),'public studio opened and requested the project index');
  receive(model);reply(main);
  const page=q('.pan-path'),canvas=page.querySelector('.pan-viewport');
  const button=text=>byText(page,text),fit=()=>button('Fit graph').click();
  const rows=(fn,step)=>within(canvas,'.flow-step[data-owner="'+fn.id+'"]'+(step===undefined?'':'[data-step="'+step+'"]'));
  const at=(fn,line)=>graphs[fn.id].nodes.find(n=>n.line===line && n.kind!=='start' && n.kind!=='end').id;
  const title=row=>row?.querySelector('strong')?.textContent;
  const relationship=name=>within(canvas,'.pan-node.fn').find(n=>title(n)===name);
  const callTool=path=>within(canvas,'.pan-disclosure').find(b=>b.dataset.key===JSON.stringify(path));
  const calls=main.calls.filter(c=>c.name==='helper'),sub=helper.calls.find(c=>c.name==='leaf'),recur=leaf.calls.find(c=>c.name==='helper');
  const first=[calls[0].id],second=[calls[1].id],deep=[...second,sub.id];
  const control=(key)=>within(canvas,'.pan-disclosure').find(b=>b.dataset.key===key);
  function click(element,why) {
    check(element?.checkVisibility(),why+' is visible');
    canvas.scrollIntoView({block:'center'});
    const box=element.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;
    const hit=document.elementFromPoint(x,y);
    check(hit && element.contains(hit),why+' accepts a pointer at its center ('+x+','+y+')');
    hit.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:x,clientY:y}));
  }
  check(byText(q('.pan-levels'),'Control flow and relationships').getAttribute('aria-pressed')==='true' &&
    byText(q('.project-views'),'Project panorama').getAttribute('aria-pressed')==='true','active application panorama, not the standalone flow tab');
  check(parseInt(page.querySelector('.diagram-camera-tools output').textContent)>=76,'starts at a readable scale');
  fit();
  const yes=rows(main,at(main,3))[0],no=rows(main,at(main,5))[0],condition=rows(main,at(main,2))[0],after=rows(main,at(main,7))[0];
  const center=row=>parseFloat(row.style.left)+parseFloat(row.style.width)/2,top=row=>parseFloat(row.style.top);
  const armEdge=arm=>canvas.querySelector('.diagram-edge[data-arm="'+arm+'"]');
  const edgeLabel=arm=>armEdge(arm)?.querySelector('text')?.textContent;
  check(edgeLabel('yes')==='Yes' && edgeLabel('no')==='No','the outgoing decision arrows explicitly name both outcomes');
  check(condition.dataset.symbol==='decision' && center(yes)<center(condition) && center(condition)<center(no) &&
    top(yes)===top(no) && top(condition)<top(yes) && top(no)<top(after) && center(after)===center(condition),
    'the decision forks into parallel branches and the continuation returns to its centerline');
  const hasSections=()=>within(canvas,'.pan-section-heading').map(h=>h.textContent).join('|')==='Function flow|Function call relationships';
  check(hasSections() && !canvas.querySelector('[data-kind="function-body"]'),'control flow and the call tree have independent headings and connections');
  check(callTool(first).title.includes('L3:9') && callTool(second).title.includes('L5:9'),'two source positions offered independently');
  const disclose=callTool(first);
  check(disclose.scrollWidth<=disclose.clientWidth && parseFloat(getComputedStyle(disclose).paddingLeft)===0,
    'the expand triangle fits its actual button with the workbench styles loaded');
  const count=()=>requests().length;
  const entry=fn=>rows(fn,graphs[fn.id].entry);
  click(callTool(first),'first helper');reply(helper);fit();
  check(entry(helper).length===1 && callTool(first).getAttribute('aria-expanded')==='true' && callTool(second).getAttribute('aria-expanded')==='false','expand just the first instance');
  const before=count();click(callTool(second),'second helper');fit();
  check(count()===before && entry(helper).length===2 && [first,second].every(path=>
    callTool([...path,sub.id])?.getAttribute('aria-label')==='Expand leaf'),'two independent instances share the parsed helper');
  click(callTool(deep),'leaf from the second instance');reply(leaf);fit();
  check(entry(leaf).length===1 && callTool([...first,sub.id]).getAttribute('aria-expanded')==='false','grandchild expanded only beneath the chosen caller');
  check(title(entry(leaf)[0])==='leaf(int n)' && entry(leaf)[0].textContent.includes('leaf.c'),'child boundary shows its own parameters and file');
  const multi=rows(leaf,at(leaf,6))[0],multiCalls=leaf.calls.filter(site=>site.name==='transform');
  const multiTools=multiCalls.map(site=>callTool([...deep,site.id]));
  check(multiTools.length===2 && multiTools.every(tool=>tool?.getAttribute('aria-label')==='Expand transform') &&
    multi.querySelector('.pan-text').getBoundingClientRect().bottom<=multiTools[0].getBoundingClientRect().top &&
    multiTools[0].getBoundingClientRect().bottom<=multiTools[1].getBoundingClientRect().top+0.01,
    'two independently expandable calls in one statement have room below the code');
  const implicit=rows(leaf,at(leaf,2))[0],empty=rows(leaf,at(leaf,4))[0],dispatch=rows(leaf,at(leaf,5))[0];
  check(implicit.textContent.includes('No explicit else') && !condition.textContent.includes('No explicit else') &&
    empty.textContent.includes('Empty true arm') && empty.textContent.includes('Empty else') && dispatch.textContent.includes('No default'),
    'source-level hints distinguish absent, empty, and populated arms without inferring runtime coverage');
  const semanticKey=callTool([...deep,recur.id]).dataset.key;
  const secondHelperX=center(rows(main,at(main,5))[0]);
  const old=count();click(control(semanticKey),'recursive reference');
  check(count()===old && entry(helper).some(n=>n.getAttribute('aria-pressed')==='true' && center(n)===secondHelperX),
    'recursion selects the exact existing ancestor without another native request');
  fit();const realRow=rows(leaf,at(leaf,3))[0];
  click(realRow,'leaf return');button('Open source').click();
  const jump=messages.at(-1);
  check(jump.op==='flowLocation' && jump.id===leaf.id && jump.step===at(leaf,3),'native source uses the grandchild function and its local CFG step');
  receive({type:'projectLocation',uri:leaf.uri,line:3,column:2});fit();
  check(page.querySelector('.pan-caption').textContent==='main' && entry(helper).length===2 && entry(leaf).length===1,
    'editor feedback keeps both parent instances in the application path');
  click(callTool(first),'collapse only the first helper');fit();
  check(entry(helper).length===1 && entry(leaf).length===1 && callTool(first).getAttribute('aria-expanded')==='false' &&
    callTool(second).getAttribute('aria-expanded')==='true','collapsing an instance keeps its sibling and grandchild');
  button('Hide call relationships').click();fit();
  check(!canvas.querySelector('.pan-node.fn,.diagram-edge[data-kind="function-body"]') && entry(leaf).length===1,'hide the relationship canvas while keeping the nested body');
  button('Show call relationships').click();fit();
  check(relationship('main') && relationship('helper') && relationship('leaf') && entry(leaf).length===1,'restore related project symbols without closing the inline path');
  const block=within(canvas,'.pan-disclosure').find(b=>b.getAttribute('aria-expanded')==='true' && b.dataset.key.startsWith('block:[[],'));
  click(block,'root branch fold');fit();
  const folded=within(canvas,'.inline-fold');
  check(folded.length===2 && top(folded[0])===top(folded[1]) && center(folded[0])<center(folded[1]) &&
    edgeLabel('yes')==='Yes' && edgeLabel('no')==='No' &&
    !callTool(first) && !callTool(second) && rows(main,at(main,7)).length===1,'fold the two arms while keeping the next source statement');
  click(folded[1],'reopen folded else');fit();
  check(callTool(second).getAttribute('aria-expanded')==='true' && entry(leaf).length===1,'reopening the block restores its chosen nested expansion');
  click(relationship('helper'),'project-side helper');reply(helper);fit();
  check(page.querySelector('.pan-caption').textContent==='helper' && entry(main).length===0 && entry(helper).length===1 &&
    relationship('main') && relationship('leaf') && hasSections() && !canvas.querySelector('.diagram-edge[data-kind="function-body"]'),
    'single click on the project function opens its body with the caller and callee in the same panorama');
  const leafSite=within(canvas,'.pan-node.site').find(n=>title(n)==='leaf');
  click(leafSite,'right-side leaf call site');reply(leaf);fit();
  check(page.querySelector('.pan-caption').textContent==='leaf' && entry(leaf).length===1 && relationship('helper'),
    'clicking a resolved call occurrence opens its cross-file implementation while the caller remains visible');
  button('Reading size').click();
  check(page.querySelector('.diagram-camera-tools output').textContent==='100%' && entry(leaf).length===1,
    'reading size restores full-scale text and shows the selected function entry');
  check(document.documentElement.scrollWidth<=innerWidth,'project shell contains the canvas on this screen width');
}

function runStudio(t,input,exercise) {
  return exercise_webview(t,{scripts:['ui','classDiagram','call_paths','projectCallTree','sourceRelations','resultList','studioToolbar',
    'project_diagram','project_panorama_model','project_panorama_layout','project_execution_map','project_inline_flow','project_panorama_modules',
    'project_panorama','project_function_graph','project_flow','project_concurrency','project_object_trace','source_uml_model','source_uml_view','project_studio'],
    styles:['toolIcons','sourceRelations','classDiagram','project_flow','project_concurrency','project_panorama','project_object_trace','project_studio','project_diagram'],
    body:'<main id="project-studio"></main><script>const messages=[];function acquireVsCodeApi(){return {postMessage:m=>messages.push(m),getState:()=>({}),setState(){}};}</script>',
    input,exercise});
}

test('application studio opens nested per-site function bodies, folds branches, and retains project and native navigation',browser_required,t=>
  runStudio(t,application(),exercise));

test('public panorama switches build arms in place and mutes only the excluded call occurrence and expanded body',browser_required,t=>{
  const sources={'main.c':['int main(void) {','#ifdef SWITCH',' helper(1);','#else',' helper(2);','#endif',' return 0;','}'],
    'helper.c':['void helper(int value) {',' consume(value);','}']};
  const versions=['1',null,undefined].map(value=>application(sources,{macros:new Map([['SWITCH',value]])}));
  return runStudio(t,versions,versions=>{
    const check=(condition,why)=>{if (!condition) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Macro view',trusted:true});
    const opacity=n=>Number(getComputedStyle(n).opacity);
    const request=()=>messages.filter(m=>m.op==='controlFlow').at(-1);
    for (const [i,{model,graphs}] of versions.entries()) {
      model.revision+=i;
      const main=model.functions.find(f=>f.name==='main'),helper=model.functions.find(f=>f.name==='helper');
      const reply=fn=>{
        const req=request();check(req.id===fn.id && req.revision===model.revision,'requested current revision');
        receive({...req,type:'projectControlFlow',graph:graphs[fn.id]});
      };
      receive(model);reply(main);
      const page=document.querySelector('.pan-path'),canvas=page.querySelector('.pan-viewport');
      const fit=()=>[...page.querySelectorAll('button')].find(b=>b.textContent==='Fit graph').click();
      const all=s=>[...canvas.querySelectorAll(s)];
      fit();
      const decision=canvas.querySelector('.flow-step[data-control=preprocessor]');
      const condition=['true','false','unknown'][i];
      check(decision?.dataset.conditionState===condition && decision.textContent.includes(i===2?'Build condition unknown':condition),'diamond states the actual decision');
      const body=graphs[main.id];
      const step=line=>canvas.querySelector('.flow-step[data-owner="'+main.id+'"][data-step="'+body.nodes.find(n=>n.line===line).id+'"]');
      for (const [index,line] of [3,5].entries()) {
        const state=i===2?'unknown':i===index?'active':'inactive';
        const node=step(line),arm=index===0?'yes':'no';
        const site=all('.pan-node.site').find(n=>n.textContent.includes('L'+line+':'));
        const arrow=canvas.querySelector('.diagram-edge[data-arm='+arm+']');
        const expand=all('.pan-disclosure').find(n=>n.title.includes('L'+line+':'));
        for (const item of [node,site,arrow,expand?.parentElement]) {
          check(item?.dataset.compileState===state,'occurrence '+line+' '+arm+' '+state+' '+item?.className);
          check(state==='inactive'?opacity(item)<.7:opacity(item)===1,'visible tone at line '+line);
        }
      }
      check(!step(7).dataset.compileState && opacity(step(7))===1,'common return stays readable');
      if (i===0) {
        const expand=all('.pan-disclosure').find(n=>n.title.includes('L5:'));
        expand.click();reply(helper);fit();
        check(all('.flow-step.inlined').length>=3 && all('.flow-step.inlined').every(n=>n.dataset.compileState==='inactive' && opacity(n)<.7),'expanded callee inherits only this excluded occurrence');
        check(all('.pan-node.fn').find(n=>n.textContent.includes('helper'))?.dataset.compileState===undefined,'shared definition stays available');
      }
    }
  });
});
