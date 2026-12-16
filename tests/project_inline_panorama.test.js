'use strict';

const {test}=require('node:test');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function application(sources={
    'main.c':['int main(int x) {','  if (x) {','    x = helper(1);','  } else {','    x = helper(2);','  }','  return x;','}'],
    'helper.c':['int helper(int n) {','  return leaf(n);','}'],
    'errors.c':['int error_handler(int n) {','  return helper(n);','}'],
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
  const button=text=>byText(page,text),fit=()=>framePanorama(page);
  const rows=(fn,step)=>within(canvas,'.flow-step[data-owner="'+fn.id+'"]'+(step===undefined?'':'[data-step="'+step+'"]'));
  const at=(fn,line)=>graphs[fn.id].nodes.find(n=>n.line===line && n.kind!=='start' && n.kind!=='end').id;
  const title=row=>row?.querySelector('strong')?.textContent;
  const path=page.querySelector('.pan-call-path');
  const current=()=>path.querySelector('.call-level[aria-current=step]');
  const showDown=()=>{
    const down=path.querySelector('.call-down');
    if (down.getAttribute('aria-expanded')!=='true') down.click();
  };
  function route(...functions) {
    const levels=within(path,'.call-level[data-fn]');
    return levels.length===functions.length && levels.every((level,i)=>level.dataset.fn===String(functions[i].id)) &&
      current()===levels.at(-1);
  }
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
  const switches=q('.pan-view-switches');
  const scopeBar=switches.querySelector('.pan-scope'),levelBar=switches.querySelector('.pan-levels');
  const scopeBox=scopeBar.getBoundingClientRect(),levelBox=levelBar.getBoundingClientRect();
  if (switches.clientWidth>800) check(scopeBox.right<=levelBox.left && levelBox.top<scopeBox.bottom,
    'scope and view choices share the header on wide screens');
  switches.style.width='310px';
  check(scopeBar.getBoundingClientRect().bottom<=levelBar.getBoundingClientRect().top &&
    switches.scrollWidth<=switches.clientWidth,'narrow split keeps both groups accessible on separate rows');
  switches.style.removeProperty('width');
  check(parseInt(page.querySelector('.diagram-camera-tools output').textContent)>=76,'starts at a readable scale');
  fit();
  const yes=rows(main,at(main,3))[0],no=rows(main,at(main,5))[0],condition=rows(main,at(main,2))[0],after=rows(main,at(main,7))[0];
  const center=row=>parseFloat(row.style.left)+parseFloat(row.style.width)/2,top=row=>parseFloat(row.style.top);
  const armEdge=arm=>canvas.querySelector('.diagram-edge[data-arm="'+arm+'"]');
  const edgeLabel=arm=>armEdge(arm)?.querySelector('text')?.textContent;
  check(edgeLabel('yes')==='Yes' && edgeLabel('no')==='No','the outgoing decision arrows explicitly name both outcomes');
  const edge=(from,to)=>within(canvas,'.pan-edge[data-kind=flow]').find(g=>{
    const [f,t]=JSON.parse(g.dataset.edge);return f===from && t===to;
  });
  const stroke=g=>getComputedStyle(g.querySelector('.diagram-ink')).stroke;
  const merged=canvas.querySelector('.pan-merge-stem');
  const mainWire=edge(graphs[main.id].entry,at(main,2));
  check(new Set([stroke(armEdge('yes')),stroke(armEdge('no')),stroke(mainWire)]).size===3,'branch hues differ from each other and the main path');
  for (const [arm,line] of [['yes',3],['no',5]]) {
    const continuation=edge(at(main,line),at(main,7));
    check(stroke(armEdge(arm))===stroke(continuation),'same hue until the '+arm+' branch joins');
    check(!continuation.querySelector('[marker-end]'),'the branch has no duplicate arrow at the join');
  }
  check(merged && merged.hasAttribute('marker-end') && getComputedStyle(merged).stroke===stroke(mainWire),'single arrow painted in the enclosing route color');
  check(canvas.querySelector('marker path').getAttribute('fill')==='context-stroke','arrowheads follow the wire color');
  const previous=stroke(armEdge('yes'));
  armEdge('yes').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  check(armEdge('yes').getAttribute('aria-pressed')==='true' && previous===stroke(armEdge('yes')) &&
    Number.parseFloat(getComputedStyle(armEdge('yes').querySelector('.diagram-ink')).strokeWidth)>2,'selection emphasizes the selected path in its own hue');
  const style=document.documentElement.style;
  style.setProperty('--vscode-editor-foreground','#ddffdd');
  style.setProperty('--vscode-charts-orange','#885533');
  check(previous!==stroke(armEdge('yes')) && stroke(armEdge('yes'))===stroke(edge(at(main,3),at(main,7))),'switching editor palette recolors the entire path');
  style.removeProperty('--vscode-editor-foreground');style.removeProperty('--vscode-charts-orange');
  check(condition.dataset.symbol==='decision' && center(yes)<center(condition) && center(condition)<center(no) &&
    top(yes)===top(no) && top(condition)<top(yes) && top(no)<top(after) && center(after)===center(condition),
    'the decision forks into parallel branches and the continuation returns to its centerline');
  check(current()?.dataset.fn===String(main.id) && !canvas.querySelector('.pan-node.fn,[data-kind="function-body"]'),
    'the path identifies the current function outside the control flow');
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
  check(!path.checkVisibility() && entry(leaf).length===1,'hiding the call path keeps the nested body');
  button('Show call relationships').click();fit();
  check(path.checkVisibility() && current()?.dataset.fn===String(main.id) && entry(leaf).length===1,
    'restoring the current path leaves the inline expansion intact');
  const block=within(canvas,'.pan-disclosure').find(b=>b.getAttribute('aria-expanded')==='true' && b.dataset.key.startsWith('block:[[],'));
  click(block,'root branch fold');fit();
  const folded=within(canvas,'.inline-fold');
  check(folded.length===2 && top(folded[0])===top(folded[1]) && center(folded[0])<center(folded[1]) &&
    edgeLabel('yes')==='Yes' && edgeLabel('no')==='No' &&
    !callTool(first) && !callTool(second) && rows(main,at(main,7)).length===1,'fold the two arms while keeping the next source statement');
  click(folded[1],'reopen folded else');fit();
  check(callTool(second).getAttribute('aria-expanded')==='true' && entry(leaf).length===1,'reopening the block restores its chosen nested expansion');
  showDown();
  const siteButton=site=>path.querySelector('.call-site[data-site="'+site.id+'"]');
  const helperSites=calls.map(siteButton);
  check(helperSites.every(site=>site?.checkVisibility()) && helperSites[0].closest('.call-group')===helperSites[1].closest('.call-group'),
    'both root occurrences belong to the same helper group');
  helperSites[1].click();
  check(rows(main,at(main,5))[0]?.getAttribute('aria-pressed')==='true','clicking the second location selects the second caller statement');
  siteButton(calls[1]).closest('.call-group').querySelector('.call-name').click();reply(helper);fit();
  check(page.querySelector('.pan-caption').textContent==='helper' && entry(main).length===0 && entry(helper).length===1 &&
    route(main,helper) && !canvas.querySelector('.diagram-edge[data-kind="function-body"]'),
    'the next level replaces the flow while keeping its exact origin');
  check(path.querySelector('.call-down').getAttribute('aria-expanded')==='false','entering a function closes the call list');
  showDown();siteButton(sub).click();
  check(canvas.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('leaf'),'selecting a call links its own source statement');
  within(page,'.pan-selection button').find(b=>b.textContent.startsWith('Enter callee · leaf')).click();reply(leaf);fit();
  check(page.querySelector('.pan-caption').textContent==='leaf' && entry(leaf).length===1 &&
    route(main,helper,leaf),'inspector navigation extends the same caller path');
  check(within(path,'.call-link').map(link=>link.title).join('|')==='main.c · L5:9|helper.c · L2:10',
    'each hop retains its caller file, line and exact column');
  button('Reading size').click();
  check(page.querySelector('.diagram-camera-tools output').textContent==='100%' && entry(leaf).length===1,
    'reading size restores full-scale text and shows the selected function entry');
  check(document.documentElement.scrollWidth<=innerWidth,'project shell contains the canvas on this screen width');
  path.querySelector('.call-parent').click();
  check(route(main,helper) && canvas.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('leaf'),
    'one level back selects the statement that entered leaf');
  showDown();
  path.querySelector('.call-up').click();
  check(path.querySelector('.call-down').getAttribute('aria-expanded')==='false' &&
    path.querySelector('.call-up').getAttribute('aria-expanded')==='true','caller and callee lists are mutually exclusive');
  check(siteButton(recur)?.checkVisibility() && calls.every(site=>siteButton(site)?.checkVisibility()) &&
    siteButton(recur).closest('.call-group')!==siteButton(calls[0]).closest('.call-group'),
    'the caller list distinguishes the recursive source from the two main occurrences');
  path.querySelector('.call-level[data-fn="'+main.id+'"]').click();
  check(route(main) && rows(main,at(main,5))[0]?.getAttribute('aria-pressed')==='true',
    'the caller breadcrumb returns to the selected second invocation, not the first');
  check(path.querySelector('.call-up').getAttribute('aria-expanded')==='false','changing levels closes the caller list');
  showDown();
  siteButton(calls[1]).click();
  siteButton(calls[1]).closest('.call-group').querySelector('.call-name').click();
  path.querySelector('.call-up').click();
  const handler=model.functions.find(fn=>fn.name==='error_handler'),origin=handler.calls[0];
  siteButton(origin).click();
  check(route(handler,helper) && path.querySelector('.call-link').title==='errors.c · L2:10' &&
    siteButton(origin).getAttribute('aria-pressed')==='true' && entry(helper).length===1,
    'choosing another caller updates the origin without leaving the current function');
  siteButton(origin).closest('.call-group').querySelector('.call-ascend').click();
  check(messages.at(-1).op==='reveal' && messages.at(-1).id===origin.id,'ascending reveals the selected origin in the editor');
  reply(handler);fit();
  check(route(handler) && rows(handler,at(handler,2))[0]?.getAttribute('aria-pressed')==='true',
    'ascending to the other caller selects its invocation after the flow loads');
}

function runStudio(t,input,exercise) {
  return exercise_webview(t,{scripts:['ui','classDiagram','call_paths','projectCallTree','sourceRelations','resultList','studioToolbar',
    'project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','flowRoutePalette','project_inline_flow','project_panorama_modules',
    'project_panorama','project_function_graph','project_flow','project_concurrency','project_object_trace','source_uml_model','source_uml_view','project_studio'],
    styles:['toolIcons','sourceRelations','classDiagram','project_flow','project_concurrency','project_panorama','project_object_trace','project_studio','project_diagram','flowRouteColors'],
    body:'<main id="project-studio"></main><script>const messages=[];function acquireVsCodeApi(){return {postMessage:m=>messages.push(m),getState:()=>({}),setState(){}};}</script>',
    input,exercise,frameGraphs:true});
}

test('application studio opens nested per-site function bodies, folds branches, and retains project and native navigation',browser_required,t=>
  runStudio(t,application(),exercise));

test('re-indexing rebinds the exact source path and drops it if that call moved',browser_required,t=>{
  const files={'main.c':['int main(void) {','  run(1); run(2);','  return 0;','}'],'run.c':['void run(int x) { sink(x); }']};
  const extra={'first.c':['void other(void) { missing(); }']};
  const moved={'main.c':['int main(void) {','  run(1);  run(2);','  return 0;','}']};
  return runStudio(t,[application(files),application({...extra,...files}),application({...extra,...files,...moved})],inputs=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=({graphs})=>{
      const request=messages.findLast(m=>m.op==='controlFlow');
      receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    };
    const load=i=>{
      if (i) receive({type:'projectFlow',status:'loading'});
      receive({...inputs[i].model,revision:10+i});answer(inputs[i]);
    };
    receive({type:'openProjectStudio',application:'Refresh',trusted:true});
    load(0);
    const path=document.querySelector('.pan-path .pan-call-path');
    const click=selector=>path.querySelector(selector).click();
    const next=()=>{click('.call-down');path.querySelectorAll('.call-site')[1].click();click('.call-name');};
    next();answer(inputs[0]);
    const site=i=>inputs[i].model.functions.find(f=>f.name==='main').calls[1].id;
    check(site(0)!==site(1),'fixture must invalidate numeric references');
    load(1);
    check(path.querySelector('[aria-current]').textContent==='run' && path.querySelectorAll('.call-level').length===2,
      'matching source identities keep the selected path after a loading state');
    click('.call-parent');
    check(messages.at(-1).id===site(1) && messages.at(-1).revision===11,'return uses the current handle at column 11');
    answer(inputs[1]);next();load(2);
    check(path.querySelector('[aria-current]').textContent==='run' && path.querySelectorAll('.call-level').length===1,
      'an edited call site is not reattached by ordinal or name');
  });
});

test('call path groups repeated calls and follows the exact occurrence, even on a shared source line',browser_required,t=>
  runStudio(t,application({'main.c':['int main(int x) {',' printf("a"); printf("b");',' if (x) printf("yes");',' else printf("no");',' return x;','}']}),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Calls',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow'),main=model.functions.find(fn=>fn.id===request.id);
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const page=document.querySelector('.pan-path'),flow=page.querySelector('.pan-viewport'),path=page.querySelector('.pan-call-path');
    const down=()=>path.querySelector('.call-down');
    const sites=()=>[...path.querySelectorAll('.call-site[data-site]')].filter(n=>n.checkVisibility());
    const transform=()=>{
      const {a,e,f}=new DOMMatrix(getComputedStyle(flow.querySelector('.pan-scene')).transform);
      return [a,e-flow.clientWidth/2,f].join();
    };
    check(path.parentElement===flow.parentElement && path.getBoundingClientRect().bottom<=flow.getBoundingClientRect().top,
      'the path sits above the single flow canvas at both editor widths');
    check(down().getAttribute('aria-expanded')==='false' && !sites().length,'the path starts compact');
    const before=transform();
    down().click();
    check(transform()===before,'opening the call list preserves the control flow camera');
    check(path.querySelectorAll('.call-group').length===1 && sites().length===4,'one printf group keeps four independent call sites');
    const positions=['L2:2','L2:15','L3:9','L4:7'];
    check(sites().every((item,i)=>item.dataset.site===String(main.calls[i].id) && item.querySelector('.call-position')?.textContent===positions[i]),
      'source links are in code order with exact lines and columns');
    check(sites().map(site=>site.querySelector('.call-expression').textContent).join('|')===
      'printf("a")|printf("b")|printf("yes")|printf("no")','arguments distinguish the two calls on one line');
    check(sites()[2].querySelector('.call-condition').textContent==='if (x) · Yes' &&
      sites()[3].querySelector('.call-condition').textContent==='if (x) · No','conditions label the corresponding arm');
    const field=path.querySelector('.call-filter');
    const filter=value=>{field.value=value;field.dispatchEvent(new Event('input'));};
    const unchanged=messages.length;
    filter('printf "b" L2:15');
    check(sites().length===1 && sites()[0].dataset.site===String(main.calls[1].id),'filter by argument and column');
    filter('L2:1');check(!sites().length,'columns are exact');
    filter('"a" L2:15');check(!sites().length,'same-line arguments cannot match a different call');
    filter('if (x) no');check(sites().length===1 && sites()[0].dataset.site===String(main.calls[3].id),'branch filter');
    filter('');
    check(messages.length===unchanged && before===transform(),'filtering never moves the chart or source');
    framePanorama(page);
    for (const [index,arm] of [[2,'yes'],[3,'no']]) {
      const label=sites()[index].querySelector('.call-condition');
      const edge=flow.querySelector('.diagram-edge[data-arm='+arm+']');
      check(edge && label.dataset.flowRoute===edge.dataset.flowRoute &&
        getComputedStyle(label).borderInlineStartColor===getComputedStyle(edge.querySelector('.diagram-ink')).stroke,
        'call site shares the actual '+arm+' route color');
    }
    if (innerWidth>=960) {
      flow.parentElement.querySelector('.diagram-locate').click();
      sites()[2].click();
      const arms=[...flow.querySelectorAll('.flow-step')].filter(el=>/printf\("(yes|no)"/.test(el.textContent));
      const [left,right]=arms.map(el=>el.getBoundingClientRect()).sort((a,b)=>a.x-b.x);
      const bounds=flow.getBoundingClientRect();
      check(left && right && Math.abs((left.left-bounds.left)-(bounds.right-right.right))<2,
        'a selected conditional call keeps both direct arms balanced when space permits');
    }
    sites()[1].click();
    const selected=flow.querySelector('.flow-step[aria-pressed=true]');
    check(selected?.textContent.includes('"b"') && flow.querySelectorAll('.flow-step[aria-pressed=true]').length===1,
      'second call on the line selects the second statement');
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===main.calls[1].id,'opens the exact call in the editor');
    check(getComputedStyle(selected,'::before').backgroundColor!==getComputedStyle(flow.querySelector('[data-symbol=io]'),'::before').backgroundColor,
      'highlight reaches the IO symbol fill');
    const selectedSite=()=>sites().filter(site=>site.getAttribute('aria-pressed')==='true');
    check(selectedSite().length===1 && selectedSite()[0]===sites()[1],'navigation leaves the list open on the selected location');
    framePanorama(page);
    [...flow.querySelectorAll('.flow-step')].find(node=>node.textContent.includes('"no"')).click();
    check(selectedSite().length===1 && selectedSite()[0]===sites()[3],'else statement selects only the fourth call');
    receive({type:'projectLocation',uri:main.uri,line:main.calls[0].line,column:main.calls[0].column});
    check(selectedSite().length===1 && selectedSite()[0]===sites()[0] &&
      flow.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('"a"'),'editor feedback selects the first occurrence by column');
    down().click();
    check(!sites().length && document.documentElement.scrollWidth<=innerWidth,'the list collapses without widening the editor');
  }));

test('locating a hidden call opens only its enclosing blocks and leaves other branches folded',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(int x) {',' if (x) {','   if (x == 1) ping(1);',' }',
      ' if (x < 0) ping(2);',' return 0;','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Separate branches',trusted:true});
    receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    const graph=graphs[request.id];
    receive({...request,type:'projectControlFlow',graph});
    const page=document.querySelector('.pan-path');
    const fold=line=>{
      framePanorama(page);
      const id=graph.nodes.find(n=>n.line===line && n.kind==='decision').id;
      const key='block:'+JSON.stringify([[],id]);
      [...page.querySelectorAll('.pan-disclosure')].find(el=>el.dataset.key===key).click();
    };
    fold(3);fold(2);fold(5);
    framePanorama(page);
    check(page.querySelectorAll('.inline-fold').length===2,'both root conditions folded');
    page.querySelector('.call-down').click();
    const next=()=>page.querySelector('.call-site-next').click();
    next();
    framePanorama(page);
    const selected=()=>page.querySelector('.flow-step[aria-pressed=true]')?.textContent;
    check(selected()?.includes('ping(1)') && page.querySelectorAll('.inline-fold').length===1,
      'nested call is visible and the other block stays folded');
    next();
    framePanorama(page);
    check(selected()?.includes('ping(2)') && !page.querySelector('.inline-fold'),'reveal the second branch only on demand');
  }));

test('the flow canvas fills only its editor pane and restores the reading position',browser_required,t=>
  runStudio(t,application(),async ({model,graphs})=>{
    const check=(value,why)=>{if (!value) throw Error(why);};
    const receive=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Pane sizing',trusted:true});
    receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const page=document.querySelector('.pan-path .project-panorama');
    const toggle=page.querySelector('.diagram-pane-toggle'),port=page.querySelector('.pan-viewport'),scene=page.querySelector('.pan-scene');
    const bounds=()=>port.getBoundingClientRect(),pressed=()=>page.querySelector('.flow-step[aria-pressed=true]');
    const before=bounds(),settle=()=>new Promise(resolve=>setTimeout(resolve,50));
    const search=document.querySelector('.flow-tools input'),header=document.querySelector('.project-bar');
    const chosen=port.querySelector('.flow-step.decision');
    chosen.click();
    port.dispatchEvent(new WheelEvent('wheel',{deltaY:70,cancelable:true}));
    const transform=scene.style.transform;
    toggle.click();await settle();
    check(page.getBoundingClientRect().top===0 && bounds().height>before.height+100,'more vertical canvas fits inside the webview');
    check(pressed()?.dataset.step===chosen.dataset.step && scene.style.transform===transform,'selected node, pan and zoom survive expansion');
    check(!!header.closest('[inert]') && !!search.closest('[inert]') && !toggle.closest('[inert]'),'keyboard stays in the expanded canvas');
    check(toggle.textContent==='Restore canvas' && toggle.getAttribute('aria-pressed')==='true','restore is visible in the same toolbar');
    port.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await settle();
    check(toggle.textContent==='Fill editor pane' && document.activeElement===toggle && !search.closest('[inert]'),'Escape returns focus and releases page controls');
    check(bounds().height===before.height && scene.style.transform===transform,'ordinary size and reading position restored');
    toggle.click();toggle.click();
    check(!page.classList.contains('diagram-pane-expanded'),'one click on Restore also leaves the canvas');
    toggle.click();page.parentElement.hidden=true;await settle();
    check(!page.classList.contains('diagram-pane-expanded') && !header.closest('[inert]'),'navigation away releases the page even with the canvas open');
  }));

test('the panorama and UML activity show peer returns with private source links and a single shared exit',browser_required,t=>{
  const input=application({'main.c':['int main(void) { return 0; }'],
    'tasks.cpp':['int hiditing_ui_task_destroy(struct task *task) {',' if (!task) return -EINVAL;',
    ' if (dispatching) return -EBUSY;',' task->Deinit();',' delete task;',' return 0;','}']});
  return runStudio(t,input,({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Return paths',trusted:true});receive(model);
    const fn=model.functions.find(f=>f.name==='hiditing_ui_task_destroy'),graph=graphs[fn.id];
    function chooseTask() {
      const select=document.querySelector('.flow-tools select');
      select.value=String(fn.id);select.dispatchEvent(new Event('change'));
      const req=messages.findLast(m=>m.op==='controlFlow');
      check(req.id===fn.id,'module function requested');
      receive({...req,type:'projectControlFlow',graph});
    }
    chooseTask();
    const q=s=>document.querySelector(s);
    const button=(root,label)=>[...root.querySelectorAll('button')].find(b=>b.textContent===label);
    const exits=graph.nodes.filter(n=>n.control==='return');
    const exitId=graph.nodes.find(n=>n.kind==='end').id;
    check(exits.length===3,'the C++ example has three distinct source returns');
    function pickPath(path,fraction=.5) {
      const p=path.getPointAtLength(path.getTotalLength()*fraction).matrixTransform(path.getScreenCTM());
      const target=document.elementFromPoint(p.x,p.y);
      check(target,'click within canvas');
      target.dispatchEvent(new MouseEvent('click',{bubbles:true,detail:1,clientX:p.x,clientY:p.y}));
    }
    function verify(page) {
      framePanorama(page);
      const bus=page.querySelector('.pan-return-merge');
      check(bus && page.querySelectorAll('.pan-return-merge').length===1,'one merge for this function');
      const cards=exits.map(step=>[...page.querySelectorAll('.flow-step')].find(n=>n.querySelector('strong').textContent===step.name));
      check(cards.every(card=>card && card.style.top===cards[0].style.top) &&
        new Set(cards.map(card=>card.style.left)).size===3,'all three source returns occupy separate columns in the same rank');
      check(bus.querySelectorAll('[marker-end]').length===1,'one shared arrow to the function exit');
      const info=page.querySelector('.pan-inspector');
      const port=page.querySelector('.pan-viewport');port.scrollIntoView({block:'center'});
      for (const step of exits) {
        const edge=[...page.querySelectorAll('.pan-edge[data-kind=flow]')].find(g=>{
          const [from,to]=JSON.parse(g.dataset.edge);return from===step.id && to===exitId;
        });
        check(edge && !edge.querySelector('[marker-end],text'),'the branch stub has no duplicate arrow or caption');
        pickPath(edge.querySelector('.diagram-ink'));
        check(edge.getAttribute('aria-pressed')==='true','physical click selected the specific return edge: '+step.name);
        const traced=bus.querySelector('path.pan-return-traced:not(.diagram-ink)');
        const stem=edge.querySelector('.diagram-ink');
        const start=traced.getPointAtLength(0),end=traced.getPointAtLength(traced.getTotalLength());
        const branch=stem.getPointAtLength(stem.getTotalLength()),outlet=bus.querySelector('path[marker-end]').getPointAtLength(0);
        check(start.x===branch.x && start.y===branch.y && end.x===outlet.x && end.y===outlet.y,
          'only the rail between the selected branch and the outlet is highlighted');
        button(info,'Open source').click();
        check(messages.at(-1).op==='flowLocation' && messages.at(-1).id===fn.id && messages.at(-1).step===step.id,'exact source for '+step.name);
        pickPath(edge.querySelector('.diagram-ink'),1);
        check(bus.getAttribute('aria-pressed')==='true','the junction belongs to all returns sharing this exit');
      }
      pickPath(bus.querySelector('path[marker-end]'));
      check(bus.getAttribute('aria-pressed')==='true' && info.querySelector('strong').textContent==='Exit','clicking the trunk selects the exit');
      const links=[...info.querySelectorAll('.pan-link')];
      check(links.length===3,'one inspection row per original return');
      for (const step of exits) {
        const row=links.find(r=>r.textContent.includes(step.name));
        check(row && row.textContent.includes('L'+step.line+':'),'each outcome has its own source location');
        const sent=messages.length;
        button(row,'Open source').click();
        check(messages.length>sent && messages.at(-1).op==='flowLocation' && messages.at(-1).step===step.id,
          'every shared exit keeps its own source action after the previous reveal');
      }
    }
    verify(q('.pan-path'));
    button(q('.project-views'),'UML design diagrams').click();
    verify(q('.uml-activity'));
    const entry=q('.uml-activity .flow-step.start'),title=entry.querySelector('strong');
    const range=document.createRange();range.selectNodeContents(title);
    const titleRects=range.getClientRects(),meta=entry.querySelector('.pan-text small');
    check(title.textContent===fn.name && titleRects.length===1,'the full module function name fits on one UML entry line');
    const entryBox=entry.getBoundingClientRect();
    check(titleRects[0].top>=entryBox.top && meta.getBoundingClientRect().bottom<=entryBox.bottom,
      'the entry title and its source line fit within the UML card');
    button(q('.project-views'),'Project panorama').click();
    receive({...model,revision:model.revision+1,files:model.files.map(f=>({...f,applicationRoot:f.uri!==fn.uri}))});
    chooseTask();
    check(q('.pan-path .pan-viewport .flow-step.start')?.dataset.owner===String(fn.id),
      'a module function outside the application relationships still has its own flow');
    verify(q('.pan-path'));
  });
});

test('the exit inspector lists actual source locations for large, unreachable, folded, exceptional and implicit exits',browser_required,t=>{
  const input=application({'mod.cpp':[
    'int wide(int x) {',' if(x==0) return 0;',' if(x==1) return 1;',' if(x==2) return 2;',
    ' if(x==3) return 3;',' return -1;',' return 99;','}',
    'void finish(bool x) {',' if(x) return;','}',
    'Task run(bool x) {',' if(x) co_return 1;',' co_return 0;','}',
    'int check(int x) {',' if(x) throw x;',' return 1;','}']});
  return runStudio(t,input,({model,graphs})=>{
    const assert=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Exit evidence',trusted:true});receive(model);
    const page=document.querySelector('.pan-path'),info=page.querySelector('.pan-inspector');
    const button=(node,name)=>[...node.querySelectorAll('button')].find(b=>b.textContent===name);
    function choose(name) {
      const fn=model.functions.find(f=>f.name===name),select=document.querySelector('.flow-tools select');
      select.value=String(fn.id);select.dispatchEvent(new Event('change'));
      const req=messages.findLast(m=>m.op==='controlFlow');assert(req.id===fn.id,'correct function');
      receive({...req,type:'projectControlFlow',graph:graphs[fn.id]});
      framePanorama(page);
      return fn;
    }
    function verify(fn,wanted) {
      for (const [i,[line,name,note]] of wanted.entries()) {
        page.querySelector('.pan-node.end').click();
        const rows=[...info.querySelectorAll('.pan-link')];
        assert(rows.length===wanted.length,'one row for each semantic exit in '+fn.name);
        const row=rows[i];
        assert(row.textContent.includes(name) && row.textContent.includes('L'+line+':') &&
          (!note || row.textContent.includes(note)),'ordered exit row '+fn.name+' '+line+': '+row.textContent);
        button(row,'Open source').click();
        const m=messages.at(-1);
        assert(m.op==='flowLocation' && m.id===fn.id && graphs[fn.id].nodes.find(n=>n.id===m.step)?.line===line,
          'opens the original statement in '+fn.name+' at '+line);
      }
    }
    verify(choose('wide'),[[2,'return 0;'],[3,'return 1;'],[4,'return 2;'],[5,'return 3;'],[6,'return -1;'],[7,'return 99;','Unreachable']]);
    verify(choose('finish'),[[10,'if(x)','Reaches end of function · False'],[10,'return;']]);
    page.querySelector('.pan-node.end').click();
    info.querySelector('.pan-link button').click();
    assert(page.querySelector('.diagram-edge[data-arm=no][aria-pressed=true]'),'selecting the implicit exit traces the false decision edge');
    verify(choose('run'),[[13,'co_return 1;'],[14,'co_return 0;']]);
    const fn=choose('check');
    const paths=[[17,'throw x;','Throws'],[18,'return 1;']];
    verify(fn,paths);
    page.querySelector('.pan-disclosure[aria-expanded=true]').click();framePanorama(page);
    assert(page.querySelector('.inline-fold'),'branch actually collapsed');
    verify(fn,paths);
  });
});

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
      const fit=()=>framePanorama(page);
      const all=s=>[...canvas.querySelectorAll(s)];
      fit();
      const decision=canvas.querySelector('.flow-step[data-control=preprocessor]');
      const condition=['true','false','unknown'][i];
      check(decision?.dataset.conditionState===condition && decision.textContent.includes(i===2?'Build condition unknown':condition),'diamond states the actual decision');
      const body=graphs[main.id];
      const step=line=>canvas.querySelector('.flow-step[data-owner="'+main.id+'"][data-step="'+body.nodes.find(n=>n.line===line).id+'"]');
      const path=page.querySelector('.pan-call-path'),down=path.querySelector('.call-down');
      if (down.getAttribute('aria-expanded')!=='true') down.click();
      for (const [index,line] of [3,5].entries()) {
        const state=i===2?'unknown':i===index?'active':'inactive';
        const node=step(line),arm=index===0?'yes':'no';
        const site=path.querySelector('.call-site[data-site="'+main.calls.find(c=>c.line===line).id+'"]');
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
        const shared=path.querySelector('.call-group .call-name');
        check(shared?.textContent.includes('helper') && !shared.dataset.compileState && opacity(shared)===1,'shared definition stays available');
      }
    }
  });
});

test('watch startup keeps the continuing path straight past two early returns in the application panorama',browser_required,t=>{
  const input=application({'main.c':[
    'int main(void) {',
    '#ifdef CONFIG_HIDITING_UIKIT_GRAPHIC_QUEUE',
    ' int queue_rc = hiditing_graphic_queue_bind(NULL, NULL);',
    ' if (queue_rc) {',
    '   printk("bind failed");',
    '   return queue_rc;',
    ' }',
    '#endif',
    ' if (!hiditing_ui_animation_attach(update_card_motion, NULL)) {',
    '   printk("registration failed");',
    '   return -ENOMEM;',
    ' }',
    ' hiditing_ui_tasks_enable(true);',
    ' render_watch();',
    ' return 0;',
    '}'
  ],'ui.c':['int hiditing_ui_animation_attach(void *motion, void *data) { return !!motion; }']},
  {macros:new Map([['CONFIG_HIDITING_UIKIT_GRAPHIC_QUEUE',null]])});
  return runStudio(t,input,({model,graphs})=>{
    const check=(condition,why)=>{if (!condition) throw Error(why);};
    const receive=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'watch',trusted:true});
    receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow'),fn=model.functions.find(f=>f.name==='main');
    check(request?.id===fn.id,'the panorama requested the indexed entry');
    const graph=graphs[fn.id];
    receive({...request,type:'projectControlFlow',graph});
    const page=document.querySelector('.pan-path'),canvas=page.querySelector('.standard-flowchart');
    framePanorama(page);
    check(page.querySelector('.call-level[aria-current=step]')?.dataset.fn===String(fn.id),'the current function is identified above the chart');
    const id=line=>graph.nodes.find(n=>n.line===line && !['start','end'].includes(n.kind)).id;
    const step=line=>canvas.querySelector('.flow-step[data-owner="'+fn.id+'"][data-step="'+id(line)+'"]');
    const guard=step(9),heading=guard.querySelector('strong'),shape=guard.getBoundingClientRect();
    const source='if (!hiditing_ui_animation_attach(update_card_motion, NULL))';
    check(heading.textContent===source,'all tokens of the watch guard are retained');
    const word='hiditing_ui_animation_attach',walker=document.createTreeWalker(heading,NodeFilter.SHOW_TEXT);
    let wordNode;while ((wordNode=walker.nextNode()) && !wordNode.textContent.includes(word)) {}
    check(wordNode,'call identifier remains intact');
    const range=document.createRange(),offset=wordNode.textContent.indexOf(word);
    range.setStart(wordNode,offset);range.setEnd(wordNode,offset+word.length);
    check(range.getClientRects().length===1,'Chromium draws the entire call identifier on a single line');
    const scale=shape.width/parseFloat(guard.style.width);
    const labels=[...heading.children,guard.querySelector('small')];
    check(labels.length>=3 && labels.at(-1)?.textContent.includes('No explicit else'),'long condition keeps its second row and guard hint');
    for (const label of labels) {
      range.selectNodeContents(label);
      const rect=range.getBoundingClientRect(),cx=shape.x+shape.width/2,cy=shape.y+shape.height/2;
      const y=Math.max(Math.abs(rect.top-cy),Math.abs(rect.bottom-cy));
      const clearance=shape.width/2*(1-2*y/shape.height)-Math.max(cx-rect.left,rect.right-cx);
      check(clearance>=3*scale,'text must fit within the sloping diamond outline: '+label.textContent+' clearance='+clearance/scale);
    }
    const tools=[...canvas.querySelectorAll('.pan-disclosure')],call=tools.find(b=>b.title.includes('L9:')),
      fold=tools.find(b=>b.dataset.key==='block:'+JSON.stringify([[],id(9)]));
    check(call && fold && call.textContent!==fold.textContent && call.title.includes(word) && fold.title.includes('block'),
      'call expansion and block folding remain visibly distinguishable on the same decision');
    const wires=[...canvas.querySelectorAll('.diagram-edge[data-kind=flow]')];
    const edge=(from,to,arm)=>wires.find(g=>{
      const [a,b]=JSON.parse(g.dataset.edge);
      return a===id(from) && b===id(to) && (!arm || g.dataset.arm===arm);
    });
    const center=node=>{const r=node.getBoundingClientRect();return r.x+r.width/2;};
    const detour=edge(2,9,'no').querySelector('.diagram-ink').getBBox();
    const axis=Number.parseFloat(step(4).style.left)+Number.parseFloat(step(4).style.width)/2;
    const detourDirection=Math.sign(detour.x+detour.width/2-axis);
    check(detourDirection!==0,'macro exclusion bypasses the guarded block');
    for (const [decision,report,exit,next] of [[4,5,6,9],[9,10,11,13]]) {
      const continued=edge(decision,next,'no'),taken=edge(decision,report,'yes');
      check(continued && taken,'both decisions retain the real successors');
      const spine=continued.querySelector('.diagram-ink').getBBox();
      check(spine.height>0 && spine.width<1 && Math.abs(center(step(decision))-center(step(next)))<1,
        'normal path should go straight down at L'+decision+' (horizontal span '+spine.width+'px)');
      const lateral=center(step(report))-center(step(decision));
      check(Math.abs(lateral)>1 && Math.abs(center(step(exit))-center(step(report)))<1,
        'error handling and its return form a side branch at L'+decision);
      if (decision===4) check(Math.sign(lateral)!==detourDirection,'nested error arm crosses the outer preprocessor bypass');
      const yes=taken.querySelector('text'),no=continued.querySelector('text');
      const y=yes.getBoundingClientRect(),n=no.getBoundingClientRect();
      check(yes.textContent==='Yes' && no.textContent==='No' && (y.right<n.left || n.right<y.left || y.bottom<n.top || n.bottom<y.top),
        'distinct, non-overlapping arrow labels for L'+decision);
      check(step(exit).dataset.symbol==='terminal','return at L'+exit+' ends its own branch');
      check(!wires.some(e=>JSON.parse(e.dataset.edge)[0]===id(exit)),'no drawn line from an early return past subsequent code');
    }
    // Read the orthogonal segments actually painted by the webview. A shared
    // merge can enter the same successor; two independent paths cannot share a track.
    const segments=[];
    for (const group of wires) {
      const parts=group.querySelector('.diagram-ink').getAttribute('d').trim().split(/\s+/);
      check(parts.shift()==='M','flow edge starts at a port');
      let x=Number(parts.shift()),y=Number(parts.shift());
      while (parts.length) {
        const command=parts.shift(),value=Number(parts.shift());
        check((command==='H' || command==='V') && Number.isFinite(value),'orthogonal flow edge');
        const endX=command==='H'?value:x,endY=command==='V'?value:y;
        segments.push({group,left:Math.min(x,endX),right:Math.max(x,endX),top:Math.min(y,endY),bottom:Math.max(y,endY)});
        x=endX;y=endY;
      }
    }
    for (let i=0;i<segments.length;i++) for (const b of segments.slice(i+1)) {
      const a=segments[i];
      if (a.group===b.group) continue;
      const x=Math.min(a.right,b.right)-Math.max(a.left,b.left),y=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);
      if (a.left===a.right && b.top===b.bottom || b.left===b.right && a.top===a.bottom) {
        const [v,h]=a.left===a.right?[a,b]:[b,a];
        check(!(v.left>h.left && v.left<h.right && h.top>v.top && h.top<v.bottom),'flow paths cross away from a port or merge');
      } else if (JSON.parse(a.group.dataset.edge)[1]!==JSON.parse(b.group.dataset.edge)[1]) {
        check(!((x>1 && y===0) || (y>1 && x===0)),'independent paths overlap');
      }
    }
    check(step(6).dataset.compileState==='inactive' && !step(13).dataset.compileState,'the macro boundary still matches the source');
    step(11).click();
    [...page.querySelectorAll('button')].find(b=>b.textContent==='Open source').click();
    const jump=messages.at(-1);
    check(jump.op==='flowLocation' && jump.id===fn.id && jump.step===id(11),'early return opens its own source location');
  });
});

test('trace to a bound entry keeps the target fixed and chooses a precise shortest path one decision at a time',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) { pump(); return 0; }'],
    'worker.c':['void worker(void) { draw(); }','K_THREAD_DEFINE(renderer, 1024, worker, 0, 0, 0, 5, 0, 0);'],
    'pump.c':['void pump(void) {','  if (failed) report();','  else update();','}'],
    'calls.c':['void report(void) { draw(); }','void update(void) {','  draw(); draw();','}'],
    'screen.c':['void draw(void) {','  flush();','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const request=messages.findLast(m=>m.op==='controlFlow');
      receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    receive({type:'openProjectStudio',application:'Origins',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:fn('draw').uri,line:2,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path'),scene=path.parentNode.querySelector('.pan-scene');
    const elements=selector=>[...path.querySelectorAll(selector)],click=selector=>path.querySelector(selector).click();
    const trail=()=>elements('.call-level').map(el=>el.dataset.fn).join('/');
    const rows=()=>elements('.call-branch').map(el=>el.dataset.site).join('/');
    const ids=items=>items.map(item=>item.id).join('/');
    const root=name=>click('.call-origin[data-fn="'+fn(name).id+'"]');
    const start=()=>{click('.call-up');click('.call-origins');};
    const view=scene.style.transform,events=messages.length;
    check(trail()===String(fn('draw').id),'no arbitrary caller when opening the target from the editor');
    click('.call-up');
    check(elements('.call-group').length===3 && !elements('.call-origin').length,'direct callers until explicitly requested');
    click('.call-origins');
    const roots=elements('.call-origin');
    check(roots.length===2 && roots[0].textContent.includes('renderer') && roots[0].textContent.includes('1 call') &&
      roots[1].textContent.includes('3 calls'),'distinct bound entries sorted by minimum call count');
    root('main');
    check(rows()===ids(fn('pump').calls) && elements('.call-branch')[0].textContent.includes('if (failed)'),
      'choose between guarded peers in source order, skipping the unique main edge');
    elements('.call-branch')[1].click();
    check(rows()===ids(fn('update').calls) && elements('.call-branch')[1].textContent.includes('L3:11'),
      'repeat sites remain distinct at the next choice');
    click('.call-previous');
    check(rows()===ids(fn('pump').calls),'back restores the previous choice');
    path.querySelector('.call-branch').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(trail()===String(fn('draw').id) && !path.querySelector('.call-list'),'cancel only discards the draft');
    start();root('worker');
    check(trail()===ids([fn('worker'),fn('draw')]) && !path.querySelector('.call-list'),'unique route is applied immediately');
    start();root('main');elements('.call-branch')[1].click();elements('.call-branch')[1].click();
    check(trail()===ids(['main','pump','update','draw'].map(fn)) && !path.querySelector('.call-list'),'commit chosen route');
    check(messages.length===events && scene.style.transform===view,'no extra host requests, source jumps or camera movement');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft'}));
    check(trail()===ids([fn('worker'),fn('draw')]),'back restores the other entry, skipping partial choices');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowRight'}));
    click('.call-parent');
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===fn('update').calls[1].id,
      'up one level goes to the exact occurrence chosen in the branch picker');
    answer();
    check(path.parentNode.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('draw'),'caller flow follows');
  }));

test('entry routes reuse build evidence, mark uncertain conditions and never invent an entry',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','#if FLAG','  paint();','#else','  run();','#endif','  return 0;','}'],
    'run.c':['void run(void) {','#ifdef MAYBE','  paint();','#endif','}'],
    'screen.c':['void paint(void) { tick(); }','void orphan(void) { tick(); }']
  },{macros:new Map([['FLAG','0']])}),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const fn=name=>model.functions.find(f=>f.name===name);
    receive({type:'openProjectStudio',application:'Conditional origins',trusted:true});receive(model);
    const path=document.querySelector('.pan-path .pan-call-path');
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const trace=name=>{
      const f=fn(name);
      receive({type:'projectLocation',uri:f.uri,line:f.line,column:f.column});answer();
      path.querySelector('.call-up').click();
      path.querySelector('.call-origins').click();
    };
    answer();trace('paint');
    const root=path.querySelector('.call-origin');
    check(!path.querySelector('.call-origin-map'),'a single entry needs no merge view');
    check(root?.textContent.includes('2 calls') && root.querySelector('.call-warning'),
      'exclude proven inactive direct call and label uncertain remaining path');
    root.click();
    check(path.querySelectorAll('.call-level').length===3,'take the only remaining route via run');
    trace('orphan');
    check(!path.querySelector('.call-origin') && path.querySelector('.call-empty').textContent.includes('No bound entry'),
      'an unreferenced symbol alone is not an entry');
  }));

test('caller file scope distinguishes equal basenames and retains a specific site across filters',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) { target(0); return 0; }'],
    'drivers/io.c':['void reset(void) { target(1); target(2); }','void start(void) { target(3); }'],
    'ui/io.c':['void draw(void) { target(2); }'],
    'target.c':['void target(int n) { tick(); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Origins',trusted:true});receive(model);
    const target=model.functions.find(fn=>fn.name==='target');
    receive({type:'projectLocation',uri:target.uri,line:target.line,column:target.column});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const root=document.querySelector('.pan-path .pan-call-path');
    const q=s=>root.querySelector(s),all=s=>[...root.querySelectorAll(s)];
    const choose=i=>{
      const picker=q('.call-file-scope');
      picker.selectedIndex=i;picker.dispatchEvent(new Event('change'));
    };
    q('.call-up').click();
    const picker=q('.call-file-scope');
    check(picker.options.length===4 && picker.options[1].text.includes('drivers/') &&
      picker.options[1].text.endsWith(' · 3'),'group by file and rank by total sites');
    const before=messages.length;
    const button=q('.call-site-header .call-file-toggle');
    check(button.title.includes('drivers/') && button.title.includes('Show only this file'),
      'the repeated call header retains an explicit full path');
    button.click();
    check(picker.selectedIndex===1 && all('.call-group').length===2,'filter by exact path, not basename');
    q('.call-site-header .call-file-toggle').click();
    check(picker.selectedIndex===0 && document.activeElement===button,'restore the original repeated group');
    choose(1);
    check(q('.call-file-scope')===picker && document.activeElement===picker &&
      all('.call-group').length===2 && all('.call-site').length===3,'reuse file picker, focus, and grouped sites');
    const input=q('.call-filter');
    input.value='target(2)';input.dispatchEvent(new Event('input'));
    check(all('.call-site').length===1 && q('.call-name').textContent==='reset','file and arguments must both match');
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
    check(document.activeElement===q('.call-site') && messages.length===before,'focus the filtered caller without changing the path');
    q('.call-site').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    check(document.activeElement===input && input.value==='target(2)','Esc returns to the caller search');
    q('.call-match-go').click();
    const id=q('.call-site').dataset.site;
    check(q('.call-site[aria-pressed=true]')?.dataset.site===id && picker.selectedIndex===1,'preserve filter on selection');
    choose([...picker.options].findIndex(o=>o.text.includes('ui/')));
    check(q('.call-name').textContent==='draw' && q('.call-filter').value==='target(2)' &&
      !q('.call-find-selected').hidden,'disambiguate duplicate names without losing search');
    const ui=q('.call-results'),result=q('.call-site');
    q('.call-find-selected').click();
    const back=q('.call-filter-back');
    check(!ui.isConnected && back && picker.selectedIndex===0,'peek outside the filtered file');
    back.click();
    check(q('.call-results')===ui && q('.call-site')===result && picker.selectedOptions[0].text.includes('ui/') &&
      q('.call-filter').value==='target(2)' && document.activeElement===q('.call-find-selected'),
      'return reuses the filtered rows and restores file, query and focus');
    back.click();
    check(q('.call-results')===ui && !q('.call-filter-back'),'stale return cannot traverse twice');
    q('.call-filter').value='';q('.call-filter').dispatchEvent(new Event('input'));
    check(!q('.call-find-selected').hidden,'file scope alone can hide a selected call');
    q('.call-find-selected').click();
    check(picker.selectedIndex===0 && all('.call-group').length===4 &&
      q('.call-site[aria-pressed=true]')?.dataset.site===id && messages.length===before,'restore exact site locally');
    choose(1);
    check(!q('.call-filter-back'),'new file selection ends the preview');
    const [first,second]=all('.call-group');
    const last=first.querySelectorAll('.call-site')[1],next=second.querySelector('.call-site');
    last.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    check(q('.call-site[aria-pressed=true]')===next && document.activeElement===next &&
      picker.selectedIndex===1 && messages.length===before,'next caller previews its path within the file');
    next.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
    check(q('.call-site[aria-pressed=true]')===last && document.activeElement===last && messages.length===before,
      'return to the preceding caller’s last site without opening its function');
    q('.call-origins').click();
    check(!q('.call-file-scope') && q('.call-origin'),'entry search is independent of a direct caller file');
    q('.call-direct').click();
    check(q('.call-file-scope')===picker && picker.selectedIndex===1 && all('.call-group').length===2 &&
      q('.call-site[aria-pressed=true]')===last && document.activeElement===q('.call-origins'),
      'restore the exact caller and file scope when leaving the entry search');
    q('.call-up').click();q('.call-up').click();
    check(!picker.isConnected && q('.call-file-scope').selectedIndex===0,'a fresh caller drawer discards the scope');
    picker.selectedIndex=1;picker.dispatchEvent(new Event('change'));
    check(all('.call-group').length===4,'a detached picker cannot change the current drawer');
  }));

test('switching direct call directions keeps independent files, filters, pages and positions until closed',browser_required,t=>{
  const workers=Array.from({length:36},(_,i)=>'void worker_'+i+'(void) { target(); }');
  return runStudio(t,application({
    'main.c':['int main(void) { worker_0(); return 0; }'],
    'worker.c':workers,
    'other.c':['void worker_latent(void) { target(); }'],
    'leaf.c':['void target(void) {',...Array(56).fill('  emit();'),'}','void emit(void) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    const target=model.functions.find(fn=>fn.name==='target');
    receive({type:'projectLocation',uri:target.uri,line:target.line,column:target.column});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    const filter=value=>{
      const input=q('.call-filter');
      input.value=value;input.dispatchEvent(new Event('input'));
    };
    q('.call-up').click();
    all('.call-file-toggle').find(node=>node.textContent==='worker.c').click();
    filter('worker_');q('.call-more-results').click();
    const up=q('.call-results'),caller=all('.call-site').at(-1);
    caller.click();
    const upTop=up.scrollTop;
    q('.call-down').click();
    filter('emit');q('.call-more-sites').click();
    const down=q('.call-results'),site=all('.call-site')[32];
    site.click();
    const downTop=down.scrollTop,before=messages.length;
    for (let i=0;i<2;i++) {
      q('.call-up').click();
      check(up===q('.call-results') && upTop>0 && up.scrollTop===upTop && q('.call-filter').value==='worker_' &&
        q('.call-file-scope').value && all('.call-group').length===36 && caller.getAttribute('aria-pressed')==='true',
        'recover the caller page and file scope without rebuilding');
      q('.call-down').click();
      check(down===q('.call-results') && downTop>0 && down.scrollTop===downTop && q('.call-filter').value==='emit' &&
        site.isConnected && site.getAttribute('aria-pressed')==='true','recover the exact expanded occurrence');
    }
    check(messages.length===before,'switching lists sends no reveals or graph requests');
    q('.call-down').click();q('.call-up').click();
    check(!q('.call-filter').value && !q('.call-file-scope').value && !up.isConnected,'closing discards both filters');
  });
});

test('ascending through direct callers returns one list at a time with the same file, filter and exact site',browser_required,t=>{
  const workers=Array.from({length:35},(_,i)=>'void worker_'+String(i).padStart(2,'0')+'(void) { target(); }');
  return runStudio(t,application({
    'main.c':['int main(void) { boot(); return 0; }','void boot(void) { worker_35(); }'],
    'worker.c':[...workers,'void worker_35(void) {',...Array(37).fill('  target();'),'}'],
    'leaf.c':['void target(void) { tick(); }'],
    'other.c':['void worker_latent(void) { target(); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const reply=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    const target=model.functions.find(fn=>fn.name==='target');
    receive({type:'projectLocation',uri:target.uri,line:target.line,column:target.column});
    reply();
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    const active=()=>q('.call-site[aria-pressed=true]');
    const offset=item=>item.getBoundingClientRect().top-q('.call-results').getBoundingClientRect().top;
    q('.call-up').click();
    const scope=q('.call-file-scope');
    scope.selectedIndex=1;scope.dispatchEvent(new Event('change'));
    const input=q('.call-filter');
    input.value='worker_';input.dispatchEvent(new Event('input'));
    q('.call-more-results').click();q('.call-more-sites').click();
    const item=all('.call-site').at(-8),site=item.dataset.site;
    item.click();
    const header=item.closest('.call-group').querySelector('.call-site-header');
    q('.call-results').scrollTop+=offset(item)-header.offsetHeight-12;
    const top=offset(item);
    item.closest('.call-group').querySelector('.call-ascend').click();reply();
    const stale=q('.call-return-callers');
    check(stale?.title.includes('target') && !q('.call-list'),'caller can return to target');
    q('.call-up').click();q('.call-ascend').click();reply();
    check(q('.call-return-callers').title.includes('worker_35'),'second ascent points at the immediate child');
    const before=messages.length;
    stale.click();
    check(messages.length===before,'old return buttons lose authority');
    q('.call-return-callers').click();
    check(q('.call-return-callers').title.includes('target') && document.activeElement===active() &&
      q('.call-name').textContent==='boot','restore the intermediate source list');
    q('.call-return-callers').click();
    check(!q('.call-return-callers') && active()?.dataset.site===site && document.activeElement===active() &&
      q('.call-file-scope').selectedIndex===1 && q('.call-filter').value==='worker_' &&
      all('.call-group').length===36 && all('.call-site').length===72 && Math.abs(offset(active())-top)<2,
      'restore the file, filter, page, occurrence span, offset and focus');
    check(messages.slice(before).length===2 && messages.slice(before).every(m=>m.op==='reveal'),
      'cached returns reveal each source once without another flow request');
  });
});

test('direct call paging probes a real next match and reuses only a complete narrowed page',browser_required,t=>{
  const workers=Array.from({length:144},(_,i)=>'void worker_'+i+'(void) { target(); }');
  return runStudio(t,application({
    'main.c':['int main(void) { worker_0(); return 0; }'],
    'worker.c':workers,
    'leaf.c':['void target(void) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    const target=model.functions.find(fn=>fn.name==='target');
    receive({type:'projectLocation',uri:target.uri,line:target.line,column:target.column});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),sites=()=>[...path.querySelectorAll('.call-site')];
    q('.call-up').click();
    const filter=value=>{
      const input=q('.call-filter');
      input.value=value;input.dispatchEvent(new Event('input'));
    };
    let outside=0;
    for (const fn of model.functions.filter(fn=>fn.name.startsWith('worker_'))) {
      const site=fn.calls[0],line=site.line;
      if (line>24) Object.defineProperty(site,'line',{get(){outside++;return line;}});
    }
    filter('L1-24');
    check(outside>=120 && sites().length===24 && !q('.call-more-results'),'no empty next page');
    sites().at(-1).click();
    check(q('.call-match-next').disabled,'stop on the last matching group');
    outside=0;
    filter('L1-24 worker_1');
    check(sites().length===11 && !outside,'literal narrowing only checks the 24 earlier candidates');
    filter('L2');filter('L25');
    check(sites().length===1 && q('.call-name').textContent==='worker_24','a different coordinate starts a new search');
    filter('L1-25');
    check(sites().length===24 && q('.call-more-results'),'the 25th match is deferred');
    q('.call-more-results').click();
    check(sites().length===25 && !q('.call-more-results'),'consume the deferred row once');
    filter('L1-25 worker_24');
    check(sites().length===1 && q('.call-name').textContent==='worker_24','a narrow query can include a later page');
  });
});

test('large caller and entry lists can be filtered beyond the initial page',browser_required,t=>{
  const names=Array.from({length:40},(_,i)=>'worker_'+i);
  const sources={'main.c':['int main(void) { target(); return 0; }'],'leaf.c':['void target(void) { tick(); }']};
  for (const name of names) sources[name+'.c']=['void '+name+'(void) { target(); }',
    'K_THREAD_DEFINE(thread_'+name+', 512, '+name+', 0, 0, 0, 3, 0, 0);'];
  return runStudio(t,application(sources),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    const target=model.functions.find(fn=>fn.name==='target');
    receive({type:'projectLocation',uri:target.uri,line:target.line,column:target.column});
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const path=document.querySelector('.pan-path .pan-call-path');
    const filter=value=>{
      const field=path.querySelector('.call-filter');
      field.value=value;field.dispatchEvent(new Event('input'));
    };
    path.querySelector('.call-up').click();
    check(path.querySelectorAll('.call-group').length<41,'limit the first DOM batch');
    filter('worker_');
    const up=path.querySelector('.call-match-previous'),down=path.querySelector('.call-match-next');
    const sites=()=>[...path.querySelectorAll('.call-site')],pressed=()=>path.querySelector('.call-site[aria-pressed=true]');
    const count=messages.length,edge=sites().at(-1);
    edge.click();
    check(!down.hidden && !down.disabled && sites().length===24,'wait for an explicit step at the page boundary');
    down.click();
    check(sites().length===40 && pressed()===sites()[24] && document.activeElement===down,'advance into the next caller page');
    up.click();
    check(pressed()===edge && document.activeElement===up && messages.length===count,'return to the same caller without changing source');
    filter('worker_39.c');
    check(up.hidden && down.hidden && !path.querySelector('.call-match-go').hidden &&
      path.querySelectorAll('.call-group').length===1 && path.querySelector('.call-name').textContent==='worker_39',
      'find a caller from a later page');
    filter('no-such-file');check(path.querySelector('.call-empty'),'empty results are explicit');
    filter('');path.querySelector('.call-more-results').click();
    check(path.querySelectorAll('.call-group').length===41,'all callers still available');
    const list=path.querySelector('.call-results'),first=list.firstElementChild,last=list.lastElementChild;
    list.scrollTop=list.scrollHeight;
    const top=list.scrollTop;
    filter('worker_39.c');
    const match=list.firstElementChild;
    filter(' WORKER_39.C ');
    check(match===list.firstElementChild,'equivalent queries retain their controls');
    filter('');
    check(top>0 && list.scrollTop===top && list.firstElementChild===first && list.lastElementChild===last,
      'drawing and clearing a temporary search restores the paged list and reading offset');
    const restore=path.querySelector('.call-filter-undo');
    check(!restore.hidden && restore.getAttribute('aria-label').includes('WORKER_39.C'),'offer the original filter');
    restore.click();
    const search=path.querySelector('.call-filter');
    check(match===list.firstElementChild && restore.hidden && search.value===' WORKER_39.C ' &&
      document.activeElement===search,'recover the same filtered page and exact spelling');
    search.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(list.firstElementChild===first && list.scrollTop===top && !restore.hidden,'Escape makes the same round trip');
    const origins=path.querySelector('.call-origins');
    origins.click();filter('thread_worker_39');
    path.querySelector('.call-direct').click();
    check(list.scrollTop===top && list.lastElementChild===last && document.activeElement===origins &&
      !path.querySelector('.call-filter').value,'restore the expanded caller page without copying an entry filter');
    filter('worker_39.c');
    const filtered=list.firstElementChild;
    filter('worker_39.c   L1');filter('worker_39.c   L100');
    const undo=path.querySelector('.call-filter-undo');
    check(!undo.hidden && undo.title.includes('L100') && path.querySelector('.call-match-go').disabled,
      'empty results still offer the last term');
    undo.click();
    check(undo.hidden && filtered.isConnected && document.activeElement===path.querySelector('.call-filter') &&
      path.querySelector('.call-filter').value==='worker_39.c ','restore the caller and keep a single space for typing');
    origins.click();
    path.querySelector('.call-direct').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(filtered.isConnected && path.querySelector('.call-filter').value.trim()==='worker_39.c' &&
      document.activeElement===origins,'escape from a root entry list restores the caller search');
    filter('');
    check(list.lastElementChild===last && list.scrollTop===top,'clearing search still restores the unfiltered page');
    const trigger=last.querySelector('.call-file-toggle'),picker=path.querySelector('.call-file-scope');
    const before=messages.length;
    trigger.click();
    const reset=path.querySelector('.call-file-toggle');
    check(picker.selectedOptions[0].text.includes(trigger.textContent) && path.querySelectorAll('.call-group').length===1 &&
      reset.title.includes('Show all files') && !list.isConnected,'one click isolates this caller file');
    reset.click();
    check(picker.selectedIndex===0 && document.activeElement===trigger && list.scrollTop===top &&
      path.querySelector('.call-results')===list && list.lastElementChild===last && messages.length===before,
      'return to the same file and expanded page without entering a caller');
    reset.click();
    check(picker.selectedIndex===0 && list.isConnected,'a detached file control cannot change scope');
    trigger.click();filter('worker_39.c');
    picker.selectedIndex=0;picker.dispatchEvent(new Event('change'));
    check(!list.isConnected && path.querySelectorAll('.call-group').length===1 &&
      path.querySelector('.call-name').textContent==='worker_39','a new query invalidates the saved page');
    path.querySelector('.call-up').click();path.querySelector('.call-up').click();
    filter('worker_39.c');
    const outside=path.querySelector('.call-site');
    outside.click();filter('');
    check(path.querySelector('.call-site[aria-pressed=true]')?.dataset.site===outside.dataset.site &&
      path.querySelectorAll('.call-group').length===24,'a new caller outside the saved page stays selected');
    path.querySelector('.call-origins').click();filter('thread_worker_39');
    check(path.querySelectorAll('.call-origin').length===1,'filter by thread name');
    path.querySelector('.call-origin').click();
    check(path.querySelector('.call-entry').textContent==='thread_worker_39','apply a filtered entry');
  });
});

test('selecting a later direct caller keeps both expanded lists and updates only the path',browser_required,t=>{
  const workers=Array.from({length:31},(_,i)=>'void worker_'+String(i).padStart(2,'0')+'(void) { sink(); }');
  return runStudio(t,application({
    'sink.c':['void sink(void) { publish(); }'],
    'workers.c':[...workers,'void worker_31(void) {',...Array(32).fill('  sink(); sink();'),'}'],
    'main.c':['void start(void) { worker_31(); }','void run(void) { start(); }','int main(void) { run(); return 0; }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const fn=name=>model.functions.find(row=>row.name===name),target=fn('sink'),worker=fn('worker_31');
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    receive({type:'projectLocation',uri:target.uri,line:1,column:6});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path'),before=messages.length;
    const one=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    one('.call-up').click();
    const input=one('.call-filter');
    input.value='worker_';input.dispatchEvent(new Event('input'));
    one('.call-more-results').click();
    const body=one('.call-results'),group=all('.call-group').at(-1);
    check(all('.call-group').length===32 && group.querySelector('.call-name').textContent===worker.name,'later caller');
    group.querySelector('.call-more-sites').click();
    const sites=[...group.querySelectorAll('.call-site')],item=sites[29];
    body.scrollTop+=item.getBoundingClientRect().top-body.getBoundingClientRect().top-body.clientHeight/2;
    const first=worker.calls[0],line=first.line;
    let reads=0;
    Object.defineProperty(first,'line',{get(){reads++;return line;}});
    const top=body.scrollTop;
    item.click();
    check(reads && sites.length===48 && item.isConnected && one('.call-filter')===input && all('.call-group').at(-1)===group,
      'retain both result batches and the original query in place');
    check(Math.abs(top-body.scrollTop)<2 && document.activeElement===item && one('.call-site[aria-pressed=true]')===item,
      'select without promoting the group or jumping to the top');
    const link=()=>all('.call-link').at(-1)?.textContent;
    check(link()==='L47:11','show the second column in the updated path');
    reads=0;
    const callers=one('.call-up');
    one('.call-more').click();
    check(all('.call-level').length===5 && one('.call-results')===body && callers===one('.call-up') &&
      document.activeElement===one('.call-less'),'expanding only replaces the trail');
    const levels=all('.call-level'),links=all('.call-link');
    if (path.clientWidth<=560) {
      check(levels.every(node=>node.clientWidth>=node.scrollWidth) &&
        links.every((node,i)=>Math.abs(node.getBoundingClientRect().top-levels[i+1].getBoundingClientRect().top)<5) &&
        one('.call-trail').clientWidth>=one('.call-trail').scrollWidth,
        'a narrow trail pairs every call with its readable function without horizontal scrolling');
    }
    one('.call-less').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Escape'}));
    check(all('.call-level').length===3 && document.activeElement===one('.call-more') && one('.call-results')===body &&
      one('.call-filter')===input && !reads && messages.length===before,'Esc collapses the trail, not the filtered drawer');
    one('.call-more').click();
    sites[28].click();
    check(!reads && all('.call-level').length===5 && link()==='L47:3' && one('.call-site[aria-pressed=true]')===sites[28],
      'another column in the same caller retains the trail and reuses the line index');
    group.querySelector('.call-site-next').click();
    check(link()==='L47:11' && group.querySelector('.call-site-count').textContent==='30 / 64' &&
      messages.length===before && !reads,'walk neighbouring calls locally without rescanning');
    one('.call-parent').click();
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===worker.calls[29].id,
      'up one level follows the latest exact call');
  });
});

test('choice filters match arguments and enclosing guards at one exact line and column',browser_required,t=>
  runStudio(t,application({
    'src/main.c':['int main(void) {','  if (ready) {','    if (enabled) emit(READY_ON); emit(READY_OFF);','  }',
      ...Array.from({length:96},(_,i)=>'  emit('+i+');'),'  return 0;','}'],
    'src/emit.c':['void emit(int value) { publish(value); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const target=model.functions.find(fn=>fn.name==='emit'),main=model.functions.find(fn=>fn.name==='main');
    receive({type:'openProjectStudio',application:'Emitter',trusted:true});receive(model);
    receive({type:'projectLocation',uri:target.uri,line:1,column:6});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path'),before=messages.length;
    const one=s=>path.querySelector(s),rows=()=>[...path.querySelectorAll('.call-branch')];
    const filter=value=>{
      const input=one('.call-filter');
      input.value=value;input.dispatchEvent(new Event('input'));
    };
    one('.call-up').click();one('.call-origins').click();one('.call-compare').click();
    filter('L3');
    check(rows().length===2 && rows()[0].textContent.includes('emit(READY_ON)') &&
      rows()[1].textContent.includes('emit(READY_OFF)'),'line 3 excludes lines 30 through 39 and shows both arguments');
    const later=main.calls.at(-1),line=later.line;
    let reads=0;
    Object.defineProperty(later,'line',{get(){reads++;return line;}});
    filter('ready_off enabled L3');
    check(!rows().length,'an argument and condition on separate calls do not match');
    const query='SRC\\main.c emit(READY_ON) ready L3:'+(main.calls[0].column+1);
    filter(query);
    check(rows().length===1 && rows()[0].title.includes('if (ready)') && rows()[0].title.includes('if (enabled)'),
      'search by path, argument, outer condition and precise column');
    filter('L3:1');check(!rows().length,'column 1 does not include column 18');
    filter('L30');check(rows().length===1 && !reads,'reuse the line index on a new exact coordinate');
    one('.call-previous').click();one('.call-origin').click();
    filter('emit(READY_OFF) L3');
    check(rows().length===1 && messages.length===before,'shortest-path selection shares the filter without editor jumps');
    rows()[0].click();
    check(one('.call-link').textContent==='L3:'+(main.calls[1].column+1),'apply the requested invocation');
  }));

test('backtracking a draft restores paged entries, exact columns and focus without re-indexing the fork',browser_required,t=>{
  const jobs=Array.from({length:32},(_,i)=>'worker_'+String(i).padStart(2,'0'));
  const files={'sink.c':['void sink(void) { publish(); }'],'stage.c':['void stage(void) { sink(); sink(); }']};
  for (const name of jobs) files[name+'.c']=['void '+name+'(void) {',
    ...Array(name==='worker_31'?130:1).fill('  stage(); stage();'),'}',
    'K_THREAD_DEFINE(job_'+name+', 512, '+name+', 0, 0, 0, 3, 0, 0);'];
  return runStudio(t,application(files),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const fn=name=>model.functions.find(row=>row.name===name),target=fn('sink'),worker=fn('worker_31');
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    receive({type:'projectLocation',uri:target.uri,line:1,column:6});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path'),before=messages.length;
    const one=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    const filter=value=>{
      const input=one('.call-filter');
      input.value=value;input.dispatchEvent(new Event('input'));
    };
    const choose=item=>{
      const list=one('.call-list');
      list.scrollTop+=item.getBoundingClientRect().top-list.getBoundingClientRect().top-list.clientHeight/2;
      const offset=item.getBoundingClientRect().top-list.getBoundingClientRect().top;
      item.click();
      return offset;
    };
    const restored=(item,offset)=>item && document.activeElement===item &&
      Math.abs(item.getBoundingClientRect().top-one('.call-list').getBoundingClientRect().top-offset)<2;
    one('.call-up').click();one('.call-origins').click();
    filter('job_worker');one('.call-more-results').click();
    const compare='.call-compare[data-fn="'+worker.id+'"]';
    let reads=0;
    for (const site of worker.calls) {
      const guards=site.guards;
      Object.defineProperty(site,'guards',{get(){ reads++;return guards; }});
    }
    const entryOffset=choose(one(compare));
    check(reads>=260 && all('.call-branch').length===24,'index the fork once and page the DOM');
    filter('stage');one('.call-more-results').click();
    const stale=all('.call-branch')[29],site=worker.calls[29];
    const branchOffset=choose(stale);
    check(all('.call-branch').length===2,'descend into the next fork');
    reads=0;
    one('.call-previous').click();stale.click();
    const item=all('.call-branch')[29];
    check(reads===0 && all('.call-branch').length===48 && one('.call-filter').value==='stage',
      'reuse the sorted index on return without reading the 260 guard records again');
    check(restored(item,branchOffset) && item.dataset.site===String(site.id) &&
      item.textContent.includes('L'+site.line+':'+(site.column+1)),'restore the second invocation on its line');
    filter('L16:');one('.call-branch').click();one('.call-previous').click();
    check(all('.call-branch').length===2 && !one('.call-more-results'),'no empty extra page for a narrow filter');
    filter('');check(all('.call-branch').length===24,'a new search starts on the first page');
    one('.call-previous').click();
    check(one('.call-filter').value==='job_worker' && restored(one(compare),entryOffset),
      'return to the comparison button on the second page');
    const origin='.call-origin[data-fn="'+worker.id+'"]';
    const offset=choose(one(origin));
    one('.call-previous').click();
    check(restored(one(origin),offset) && messages.length===before,'distinguish the two actions and keep the editor still');
    one('.call-direct').click();one('.call-origins').click();
    check(all('.call-origin').length===24 && !one('.call-filter').value,'a new trace has no stale reading point');
  });
});

test('find the applied entry and exact branch while preserving a filtered draft page',browser_required,t=>{
  const files={'sink.c':['void sink(void) { publish(); }'],'stage.c':['void stage(void) { sink(); sink(); }']};
  for (let i=0;i<32;i++) {
    const name='worker_'+String(i).padStart(2,'0');
    files[name+'.c']=['void '+name+'(void) {',...Array(i===31?48:1).fill('  stage(); stage();'),'}',
      'K_THREAD_DEFINE(job_'+name+', 512, '+name+', 0, 0, 0, 3, 0, 0);'];
  }
  return runStudio(t,application(files),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const target=model.functions.find(row=>row.name==='sink'),worker=model.functions.find(row=>row.name==='worker_31');
    receive({type:'openProjectStudio',application:'Workers',trusted:true});receive(model);
    receive({type:'projectLocation',uri:target.uri,line:1,column:6});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path'),before=messages.length;
    const one=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    const filter=value=>{
      const input=one('.call-filter');
      input.value=value;input.dispatchEvent(new Event('input'));
    };
    const show=()=>one('.call-show-picked').click();
    const trace=()=>{one('.call-up').click();one('.call-origins').click();};
    trace();
    filter('worker_31');one('.call-origin').click();filter('L49');all('.call-branch')[1].click();one('.call-branch').click();
    trace();
    filter('worker_0');
    const origins=one('.call-results');
    show();
    check(document.activeElement===one('.call-origin') && one('.call-origin').dataset.fn===String(worker.id) &&
      all('.call-origin').length===1,'recover the selected entry beyond the first page even when excluded');
    show();
    check(one('.call-results')===origins && one('.call-filter').value==='worker_0','restore the same entry controls');
    show();one('.call-compare').click();
    filter('stage');one('.call-more-results').click();
    const body=one('.call-results'),list=one('.call-list'),site=worker.calls.at(-1);
    list.scrollTop=list.scrollHeight;
    const scroll=list.scrollTop;
    show();
    const picked=one('.call-branch');
    check(all('.call-branch').length===1 && picked.dataset.site===String(site.id) &&
      document.activeElement===picked && picked.textContent.includes('L49:12'),'focus the exact last occurrence without mounting its predecessors');
    show();
    check(body===one('.call-results') && all('.call-branch').length===48 && list.scrollTop===scroll &&
      one('.call-filter').value==='stage','restore the expanded page, scroll and query without rebuilding');
    picked.click();filter('L3');show();one('.call-branch').click();one('.call-previous').click();
    check(document.activeElement===one('.call-branch') && one('.call-branch').dataset.site===String(site.id),
      'previous choice recovers the isolated call');
    show();
    check(one('.call-filter').value==='L3' && all('.call-branch').length===2 && messages.length===before,
      'recover a separate draft filter without jumping to the editor');
  });
});

test('switch between function groups and source order without moving the editor or losing the active call',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(int rc) {','  emit(1); log_state(2); emit(3);','  if (rc) log_state(4);','  else emit(5);',
      ...Array.from({length:30},(_,i)=>'  emit('+i+'); log_state('+i+');'),'  external_call();','  return rc;','}'],
    'output.c':['void emit(int i) {}','void log_state(int i) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Source order',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const {calls}=model.functions.find(fn=>fn.id===request.id);
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    const active=()=>q('.call-site[aria-pressed=true]');
    const selected=i=>active()?.dataset.site===String(calls[i].id);
    const filter=value=>{const input=q('.call-filter');input.value=value;input.dispatchEvent(new Event('input'));};
    q('.call-down').click();
    check(q('.call-order-function[aria-pressed=true]') && all('.call-group').length===3,'one group for each target');
    q('.call-site[data-site="'+calls[0].id+'"]').click();
    const port=path.parentElement.querySelector('.pan-viewport');
    const scene=port.querySelector('.pan-scene');
    const layout=q('.call-layout');
    const grip=path.parentElement.querySelector('.call-divider');
    const split=key=>grip.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const beside=()=>path.getBoundingClientRect().right<=port.getBoundingClientRect().left;
    const camera=()=>{
      const {a,e,f}=new DOMMatrix(getComputedStyle(scene).transform);
      return [a,(e-port.clientWidth/2).toFixed(3),f].join();
    };
    check(beside()===(innerWidth>=960) && layout.checkVisibility()===beside(),'adaptive call list placement');
    check(grip.checkVisibility()===beside(),'splitter only shown beside the chart');
    const before=messages.length;
    if (beside()) {
      port.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-110,cancelable:true}));
      port.dispatchEvent(new WheelEvent('wheel',{deltaX:41,deltaY:29,cancelable:true}));
      const point=camera(),normal=path.offsetWidth;
      split('ArrowRight');
      check(path.offsetWidth===normal+16 && camera()===point,'give the list more space without changing zoom or center');
      split('Home');
      check(path.offsetWidth===280 && path.scrollWidth<=path.clientWidth && camera()===point,'narrow list does not overflow');
      split('End');
      const expanded=path.offsetWidth;
      check(expanded>normal && port.clientWidth>500 && grip.getAttribute('aria-valuenow')===String(expanded),
        'wide list leaves room for the chart');
      layout.click();
      check(!beside() && camera()===point && selected(0),'stack without losing pan, zoom or selection');
      layout.click();
      check(beside() && camera()===point && path.offsetWidth===expanded,'restore width and reading point');
      split('Enter');
      check(path.offsetWidth===normal && camera()===point,'reset list width only');
      const expand=path.parentElement.querySelector('.diagram-pane-toggle');
      expand.click();
      check(beside() && path.clientHeight>innerHeight/2 && path.scrollWidth===path.clientWidth,'pane uses available height');
      expand.click();
    }
    q('.call-order-source').click();
    check(messages.length===before && selected(0) && all('.call-site').length===24,'switch in place with bounded rows');
    const order=()=>all('.call-site').map(button=>button.dataset.site).join();
    check(order()===calls.slice(0,24).map(c=>c.id).join(),'same-line calls interleaved by source column');
    const slider=q('.call-site-seek'),original=active();
    const preview=index=>{
      slider.value=index;
      slider.dispatchEvent(new Event('input'));
    };
    preview(4);
    check(q('.call-site-preview').textContent.includes('L3:') && q('.call-site-preview').textContent.includes('log_state(4)') &&
      messages.length===before && active()===original,'preview exact site before any editor or drawing work');
    slider.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    preview(51);
    slider.dispatchEvent(new Event('change'));
    check(messages.length===before && selected(0) && slider.value==='1' && q('.call-site-preview').hidden,'cancel until release');
    const seek=index=>{
      slider.dispatchEvent(new PointerEvent('pointerdown'));
      preview(index);
      slider.dispatchEvent(new Event('change'));
    };
    seek(51);
    check(selected(50) && document.activeElement===slider && messages.at(-1).id===calls[50].id &&
      all('.call-site').length<=24,'seek commits only the requested batch');
    seek(1);
    check(active()===original && all('.call-site').length===24,'return to mounted source-order buttons');
    q('.call-site-next').click();
    check(selected(1) && messages.at(-1).id===calls[1].id,'step between functions on the same line');
    const key=k=>active().dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
    key('End');
    check(selected(65) && q('.call-enter-site:last-child:disabled') && all('.call-site').length<=24,'unresolved external has no entry');
    const list=q('.call-direct-list');
    const box=active().getBoundingClientRect();
    const filterBox=q('.call-filter').getBoundingClientRect();
    check(filterBox.top>=q('.call-summary').getBoundingClientRect().bottom-1 && box.top>=filterBox.bottom-1,
      'scrolling to later calls keeps the filter visible above results');
    check(box.bottom<=list.getBoundingClientRect().bottom+1 && box.top>=q('.call-summary').getBoundingClientRect().bottom-1,
      'cross-page selection stays inside the visible list');
    receive({type:'projectLocation',uri:calls[3].uri,line:calls[3].line,column:calls[3].column});
    check(selected(3) && active().querySelector('.call-condition').textContent.includes('Yes'),'follow editor back into an earlier branch');
    filter('rc');
    check(all('.call-site-controls').length===1 && !q('.call-site-seek') && all('.call-site').length===2,
      'filter spans call targets and keeps one counter');
    seek(45);
    check(selected(3),'detached slider cannot override the filtered selection');
    q('.call-site-next').click();
    check(selected(4) && active().querySelector('.call-condition').textContent.includes('No'),'navigate filtered arms');
    q('.call-order-function').click();
    check(q('.call-filter').value==='rc' && selected(4),'the same site remains selected in grouped view');
    q('.call-order-source').click();
    filter('not_in_source');
    check(!q('.call-site-controls') && !!q('.call-empty'),'clear old controls when no matches remain');
    const reveal=q('.call-find-selected');
    check(!reveal.hidden && reveal.textContent.includes('L'+calls[4].line+':'),'selected site outside the results is recoverable');
    receive({type:'projectLocation',uri:calls[64].uri,line:calls[64].line,column:calls[64].column});
    check(q('.call-filter').value==='not_in_source' && reveal.textContent.includes('L'+calls[64].line+':'),
      'follow the current editor site without overwriting the search');
    const untouched=messages.length,pose=camera();
    reveal.click();
    check(selected(64) && document.activeElement===active() && q('.call-filter').value==='' &&
      q('.call-find-selected').hidden && messages.length===untouched && camera()===pose,
      'return to the selected batch without a source jump');
    key('Escape');
    check(q('.call-filter').value==='not_in_source' && q('.call-empty') && document.activeElement===reveal &&
      messages.length===untouched && camera()===pose,'Escape restores the empty search without touching the camera');
    reveal.click();
    filter('L2:12-L3:20');
    check(order()===calls.slice(1,4).map(c=>c.id).join() && messages.length===untouched,
      'a multi-line range excludes earlier columns without a jump');
    filter('L2');
    check(!q('.call-filter-back') && all('.call-site').length===3,'new line-only filter ends the preview and works across callees');
    all('.call-enter-site')[1].click();
    check(messages.findLast(m=>m.op==='controlFlow').id===model.functions.find(fn=>fn.name==='log_state').id,
      'enter the confirmed target without reusing the previous selection');
    const child=messages.findLast(m=>m.op==='controlFlow');
    receive({...child,type:'projectControlFlow',graph:graphs[child.id]});
    const sent=messages.length;
    q('.call-parent').click();
    check(q('.call-filter')?.value==='L2' && all('.call-site').length===3 && selected(1) &&
      document.activeElement===active(),'return to the exact same-line call and filtered source order');
    check(messages.slice(sent).length===1 && messages.at(-1).id===calls[1].id && messages.at(-1).preserveFocus,
      'restoring the list reveals the exact source once without taking focus from the list');
    q('.call-down').click();
    check(q('.call-walk-return'),'closing the restored list reveals the return to the child');
    q('.call-down').click();
    check(!q('.call-filter').value,'reopening manually starts with a clean filter');
    q('.call-order-function').click();
    filter('emit');
    const emit=all('.call-site')[3];
    emit.click();
    emit.closest('.call-group').querySelector('.call-name').click();
    const next=messages.findLast(m=>m.op==='controlFlow');
    receive({...next,type:'projectControlFlow',graph:graphs[next.id]});
    q('.call-parent').click();
    check(messages.at(-1).preserveFocus && q('.call-filter')?.value==='emit' && q('.call-order-function[aria-pressed=true]') &&
      active()?.dataset.site===emit.dataset.site && document.activeElement===active(),
      'restore the function group and keep focus on the chosen call');
    filter('');
    q('.call-order-source').click();
    const late=calls[56];
    receive({type:'projectLocation',uri:late.uri,line:late.line,column:late.column});
    check(selected(56),'reach the third batch without a filter');
    const beforeTop=active().getBoundingClientRect().top-q('.call-results').getBoundingClientRect().top;
    active().closest('.call-ordered-row').querySelector('.call-enter-site').click();
    const back=messages.length;
    q('.call-parent').click();
    check(selected(56) && !q('.call-filter').value && q('.call-order-source[aria-pressed=true]') &&
      document.activeElement===active() && all('.call-site').length<=24,'return to an unfiltered batch in source order');
    const afterTop=active().getBoundingClientRect().top-q('.call-results').getBoundingClientRect().top;
    const available=q('.call-results').clientHeight-active().getBoundingClientRect().height;
    check(Math.abs(Math.min(beforeTop,available)-afterTop)<2 && messages.length===back+1 && messages.at(-1).preserveFocus,
      'restore the same visible row and reveal its source just once');
    q('.call-order-function').click();
    const selectedGroup=active().closest('.call-group');
    selectedGroup.querySelector('.call-name').click();
    q('.call-parent').click();
    check(selected(56) && document.activeElement===active() && q('.call-order-function[aria-pressed=true]'),
      'retain the exact occurrence when returning within a large function group');
  }));

test('Shift+Enter follows one precise resolved call from the filter or a site without an intermediate reveal',
  browser_required,t=>runStudio(t,application({
    'main.c':['int main(void) {','  emit(1); emit(2);','  external_call();','  return 0;','}'],
    'out.c':['void emit(int n) { if (n) emit(n-1); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const request=messages.findLast(m=>m.op==='controlFlow');
      receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    };
    receive({type:'openProjectStudio',application:'Direct',trusted:true});receive(model);answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=selector=>path.querySelector(selector);
    const {calls}=model.functions.find(fn=>fn.name==='main');
    const emit=model.functions.find(fn=>fn.name==='emit');
    const search=text=>{
      const input=q('.call-filter');input.focus();input.value=text;input.dispatchEvent(new Event('input'));return input;
    };
    const jump=(item,extra)=>item.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,shiftKey:true,...extra}));
    q('.call-down').click();
    const before=messages.length;
    jump(search('external_call'));
    q('.call-order-source').click();jump(q('.call-site'));
    const input=search('emit(2)');
    jump(input,{ctrlKey:true});jump(input,{isComposing:true});
    check(messages.length===before,'unresolved calls and modified input never request a flow or location');
    jump(input);
    check(messages.at(-1).id===emit.id && messages.slice(before).filter(m=>m.op==='reveal').length===1,
      'use the resolved definition without opening the call itself first');
    answer();
    q('.call-down').click();
    const count=messages.length;
    jump(q('.call-site'));
    check(messages.length===count,'a recursive call does not create another path step');
    q('.call-parent').click();
    check(q('.call-filter').value==='emit(2)' && document.activeElement.dataset.site===String(calls[1].id),
      'return to the same column of the filtered source list');
    q('.call-order-function').click();search('emit');
    jump(q('.call-site'));
    q('.call-up').click();
    jump(q('.call-site[data-site="'+calls[1].id+'"]'));
    check(messages.at(-1).id===calls[1].id,'go up to the exact focused invocation, independent of the selected call');
  }));

test('repeated calls enter or ascend at the exact row without a preliminary editor jump',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  emit(1); emit(2);','  external_call(); external_call();','  return 0;','}'],
    'out.c':['void emit(int n) { if (n) emit(n-1); else emit(0); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const request=messages.findLast(m=>m.op==='controlFlow');
      receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    };
    receive({type:'openProjectStudio',application:'Direct',trusted:true});receive(model);answer();
    const path=document.querySelector('.pan-path .pan-call-path'),q=s=>path.querySelector(s);
    const {calls}=model.functions.find(fn=>fn.name==='main');
    const target=model.functions.find(fn=>fn.name==='emit');
    const action=site=>q('.call-site[data-site="'+site.id+'"] + .call-enter-site');
    const filter=value=>{
      const field=q('.call-filter');
      field.value=value;field.dispatchEvent(new Event('input'));
    };
    q('.call-down').click();
    check(!action(calls[2]),'repeated unresolved calls have no entry shortcut');
    const stale=action(calls[0]);
    filter('emit');
    const before=messages.length;
    stale.click();
    const jump=action(calls[1]);
    check(jump.textContent==='→' && jump.title.includes('L2:'+(calls[1].column+1)) &&
      path.scrollWidth<=path.clientWidth+1,'a grouped call identifies the exact column and fits the pane');
    jump.click();
    const reveals=messages.slice(before).filter(m=>m.op==='reveal');
    check(reveals.length===1 && reveals[0].id===target.id,'enter directly, ignoring the stale shortcut');
    answer();
    q('.call-up').click();
    check(!action(target.calls[0]) && action(calls[0]).textContent==='↖','do not invent an ascent for recursive calls');
    action(calls[0]).click();
    check(messages.at(-1).id===calls[0].id,'ascend to the first column despite reaching the second');
    q('.call-return-callers').click();
    check(document.activeElement.dataset.site===String(calls[0].id),'return to the chosen row and preserve keyboard focus');
  }));

test('returning to expanded call sites retains the local pages, filter and exact source position',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {',...Array.from({length:130},(_,i)=>'  emit('+i+');'),'  finish();','  return 0;','}'],
    'x.c':['void emit(int n) {}','void finish(void) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Many',trusted:true});receive(model);answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),sites=()=>[...path.querySelectorAll('.call-site')];
    const depth=()=>sites().map(item=>Number(item.dataset.index));
    const selected=()=>q('.call-site[aria-pressed=true]');
    const offset=item=>item.getBoundingClientRect().top-q('.call-results').getBoundingClientRect().top;
    const back=(index,ordered=false)=>{
      const item=sites().find(node=>Number(node.dataset.index)===index),site=item.dataset.site;
      item.click();
      q('.call-results').scrollTop+=offset(item)-42;
      const top=offset(item);
      const enter=ordered ? item.parentNode.querySelector('.call-enter-site') : q('.call-name');
      const before=messages.length;
      enter.click();
      if (messages.slice(before).some(m=>m.op==='controlFlow')) answer();
      q('.call-parent').click();
      check(selected()?.dataset.site===site && document.activeElement===selected() &&
        Math.abs(offset(selected())-top)<2 && q('.call-filter').value==='emit','keep the anchor, focus and offset');
    };
    q('.call-down').click();
    const filter=q('.call-filter');
    filter.value='emit';filter.dispatchEvent(new Event('input'));
    q('.call-more-sites').click();
    const first=depth().join();
    back(32);
    check(depth().join()===first && sites().length===48,'two explicit batches survive a grouped descent');
    q('.call-order-source').click();
    for (let i=0;i<6 && q('.call-more-sites');i++) q('.call-more-sites').click();
    back(82,true);
    check(q('.call-ordered') && sites().length===72 && depth()[0]===48 && depth().at(-1)===119,
      'a long source list restores at most three nearest explicit pages');
    const previous=selected();
    q('.call-more-sites').click();
    check(previous===selected() && sites().length===96 && depth()[0]===24,'earlier page extends the recovered window');
    q('.call-more-sites:last-child').click();
    back(126,true);
    check(depth()[0]===72 && depth().at(-1)===129,'a partial final batch includes two preceding pages');
  }));

test('call ordering restores expanded groups and source positions while following the latest selection',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {',...Array(55).fill('  emit(2);'),'  finish();','  return 0;','}'],
    'x.c':['void emit(int n) {}','void finish(void) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Order',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    q('.call-down').click();
    q('.call-more-sites').click();
    all('.call-site')[25].click();
    const first=q('.call-results'),expanded=all('.call-site'),before=messages.length;
    first.scrollTop=95;
    const top=first.scrollTop;
    q('.call-order-source').click();
    const seq=q('.call-results'),slider=q('.call-site-seek'),seqTop=seq.scrollTop;
    q('.call-order-function').click();
    check(q('.call-results')===first && top===first.scrollTop && expanded.every(n=>n.isConnected)
      && messages.length===before,'restore all expanded groups in place without opening a location');
    q('.call-order-source').click();
    check(slider && q('.call-site-seek')===slider && q('.call-results')===seq && seqTop===seq.scrollTop,
      'reuse source order and its independent position');
    const search=q('.call-filter');
    const filter=text=>{search.value=text;search.dispatchEvent(new Event('input'));};
    filter('emit');q('.call-more-sites').click();seq.scrollTop=142;
    const savedSites=all('.call-site'),savedSeek=q('.call-site-seek'),offset=seq.scrollTop;
    filter('emit L');filter('emit L99');
    check(!q('.call-site-controls') && q('.call-empty'),'no stale seeker on empty result');
    q('.call-filter-undo').click();
    check(q('.call-site-seek')===savedSeek && all('.call-site-controls').length===1 && savedSites.length>24 &&
      savedSites.every(site=>site.isConnected) && seq.scrollTop===offset && document.activeElement===search &&
      !q('.call-match-go').disabled && messages.length===before,'undo restores the expanded source page and seeker');
    filter('');
    check(q('.call-site-seek')===slider && all('.call-site-controls').length===1 && seqTop===seq.scrollTop,
      'clearing restores the independent unfiltered page');
    q('.call-filter-undo').click();
    check(search.value==='emit ' && q('.call-site-seek')===savedSeek && all('.call-site-controls').length===1 &&
      savedSites.every(site=>site.isConnected) && seq.scrollTop===offset && messages.length===before,
      'restore the expanded source-order results without a second slider or a new reveal');
    filter('');
    q('.call-site-next').click();
    const active=q('.call-site[aria-pressed=true]').dataset.site;
    q('.call-order-function').click();
    check(q('.call-site[aria-pressed=true]').dataset.site===active && q('.call-results')===first
      && first.scrollTop>top && messages.length===before+1,'track the new selection without a second reveal');
    const input=q('.call-filter');
    input.value='finish';input.dispatchEvent(new Event('input'));
    q('.call-order-source').click();
    check(q('.call-results')!==seq && q('.call-filter').value==='finish' && all('.call-site').length===1,
      'a changed filter always takes precedence over a parked list');
  }));

test('filtered caller arrows can leave a recursive occurrence without adding it to the trail',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) { read_parent(); return 0; }','void read_parent(void) { read_again(); }',
      'void read_again(void) { read_again(); read_again(); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Read',trusted:true});receive(model);
    const target=model.functions.find(fn=>fn.name==='read_again');
    receive({type:'projectLocation',uri:target.uri,line:target.line,column:target.column});
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const path=document.querySelector('.pan-path .pan-call-path'),q=s=>path.querySelector(s);
    q('.call-up').click();
    const field=q('.call-filter');
    field.value='read_';field.dispatchEvent(new Event('input'));
    const sites=[...path.querySelectorAll('.call-site')],active=()=>q('.call-site[aria-pressed=true]');
    const recursion=sites.filter(site=>site.closest('.call-group').querySelector('.call-name').textContent==='read_again');
    const parent=sites.find(site=>!recursion.includes(site)),prior=q('.call-trail').textContent;
    const first=parent===sites[0],arrow=q(first?'.call-match-previous':'.call-match-next');
    recursion[first?1:0].click();
    arrow.click();
    check(active()===recursion[first?0:1] && q('.call-trail').textContent===prior,'advance locally across self calls');
    const count=messages.length;
    arrow.click();
    check(active()===parent && messages.length===count && arrow.disabled,'preview the external caller and stop');
  }));

test('group jumps return to each exact filtered call without paging through repeated positions',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  read_sensor(1); read_sensor(2);',...Array(55).fill('  read_sensor(0);'),
      '  read_clock(1); read_clock(2);','  reset_bus();','  return 0;','}'],
    'device.c':['void read_sensor(int n) {}','void read_clock(int n) {}','void reset_bus(void) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Groups',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    const active=()=>q('.call-site[aria-pressed=true]');
    const filter=value=>{
      const field=q('.call-filter');field.value=value;field.dispatchEvent(new Event('input'));
    };
    q('.call-down').click();
    const prev=q('.call-group-previous'),next=q('.call-group-next');
    const unfiltered=all('.call-site')[1];
    unfiltered.click();
    check(!next.hidden && next.title.includes('read_clock') && next.title.includes('L58:3') &&
      q('.call-match-next').hidden && !q('.call-filter').value,'a selected group previews the next call without filtering');
    const initial=messages.length;
    next.click();
    check(prev.title.includes('read_sensor') && prev.title.includes('L2:19') &&
      prev.getAttribute('aria-label')===prev.title && document.activeElement===next,
      'the reverse arrow previews the exact previously selected column');
    prev.click();
    check(active()===unfiltered && document.activeElement===next && messages.length===initial+2,
      'unfiltered group jumps resume in place and send one reveal each');
    filter('rea');
    const first=all('.call-site')[1],last=all('.call-site').at(-1);
    first.click();
    const before=messages.length;
    check(prev.disabled && !next.hidden && !next.disabled,'no previous group on the second column of the first group');
    next.click();
    check(active()===all('.call-site').at(-2) && next.disabled && !prev.disabled && document.activeElement===prev &&
      messages.length===before+1,'jump over 55 sites to the first occurrence of the other function');
    for (const word of ['read','read_','read','rea','read_']) filter(word);
    check(first.isConnected && last.isConnected && messages.length===before+1,
      'refining a common function fragment preserves every cursor without repainting or opening source');
    last.click();prev.click();
    check(active()===first && document.activeElement===next && all('.call-site').length===26,
      'resume the second source column without mounting intervening occurrence pages');
    next.click();
    check(active()===last && messages.length===before+4 && path.scrollWidth<=path.clientWidth+1,
      'remember each group independently and preserve a narrow filter bar');
    filter('read_ sensor');
    check(prev.hidden && next.hidden,'a single group only needs local stepping');
    filter('read_');prev.click();
    check(active()===first,'a restored filter retains its own cursor');
    filter('read_c');
    check(!first.isConnected && all('.call-site').length===2 && q('.call-site').textContent.includes('read_clock'),
      'a refinement that removes a group must rebuild results');
    filter('re');
    check(all('.call-group').length===3,'broadening past the proven prefix must reveal previously excluded groups');
    prev.click();
    check(active()?.dataset.site===first.dataset.site,'rebuild a hidden group at the exact previously visited column');
    filter('read_ L3-58');
    all('.call-site').at(-1).click();prev.click();
    check(active()?.textContent.includes('L3:3'),'a hidden position falls back to the first matching call');
    filter('read_');
    all('.call-site')[1].click();
    all('.call-site').at(-1).click();
    const other=active().dataset.site;
    active().closest('.call-group').querySelector('.call-name').click();
    const entered=messages.findLast(m=>m.op==='controlFlow');
    receive({...entered,type:'projectControlFlow',graph:graphs[entered.id]});
    q('.call-parent').click();
    const restored=q('.call-group-previous');
    check(!prev.isConnected && active().dataset.site===other && document.activeElement===active() &&
      restored.title.includes('L2:19') && q('.call-filter').value==='read_',
      'back from the child restores the neighbouring group cursor without keeping the old controls');
    const count=messages.length;
    restored.click();
    check(active()?.dataset.site===first.dataset.site && messages.length===count+1,
      'a single reverse jump revisits the same second column without an intermediate reveal');
    q('.call-group-next').click();
    check(active().dataset.site===other,'both call groups resume independently after returning from the child');
    q('.call-order-source').click();
    check(q('.call-group-next').hidden,'source order is a single sequence');
    const latest=all('.call-site').at(-3);
    latest.click();
    all('.call-site').at(-1).click();
    q('.call-order-function').click();
    check(restored.isConnected && restored.title.includes('L57:3'),
      'a parked group previews the last site read in source order rather than its old cursor');
    const reveals=messages.length;
    restored.click();
    check(active().dataset.site===latest.dataset.site && messages.length===reveals+1,
      'one jump reaches the source-order choice on an unmounted page');
    q('.call-group-next').click();
    check(active().dataset.site===other,'the other group keeps its independent column after reordering');
  }));

test('filtered call arrows cross repeated groups, keep the pointer steady and touch only changed selections',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {',...Array(55).fill('  read_sensor();'),'  read_clock();','  return 0;','}'],
    'device.c':['void read_sensor(void) {}','void read_clock(void) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Read',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const path=document.querySelector('.pan-path .pan-call-path'),q=s=>path.querySelector(s);
    q('.call-down').click();
    const field=q('.call-filter'),previous=q('.call-match-previous'),next=q('.call-match-next');
    const type=value=>{field.value=value;field.dispatchEvent(new Event('input'));};
    const active=()=>q('.call-site[aria-pressed=true]');
    type('read_');
    const first=q('.call-site');
    first.click();
    const before=messages.length;
    let scans=0;
    for (const site of path.querySelectorAll('.call-site')) {
      const get=site.getAttribute.bind(site);
      site.getAttribute=name=>{if (name==='aria-pressed') scans++;return get(name);};
    }
    previous.click();next.click();
    check(active().dataset.index==='1' && document.activeElement===next && !scans &&
      messages.length===before+1,'stop at the top, reveal once and avoid scanning every button');
    q('.call-group:last-child .call-site').click();
    check(next.disabled && !previous.disabled,'stop at the last group');
    previous.click();
    check(active().dataset.index==='54' && !previous.disabled && !next.disabled && field.value==='read_',
      'back into an unmounted occurrence page');
    previous.click();check(active().dataset.index==='53','continue through the earlier page');
    type('read_ sensor');
    check(next.hidden && previous.hidden && !q('.call-match-go').hidden,'one group uses its own controls');
    type('read_');next.click();
    check(active().dataset.index==='54' && !previous.disabled && path.querySelectorAll('.call-site[aria-pressed=true]').length===1,
      'restore the broader drawer and its sole selection');
    next.click();
    check(next.disabled && active()===q('.call-group:last-child .call-site') &&
      messages.slice(before).every(m=>m.op==='reveal'),'no function entry while stepping across results');
  }));

test('direct groups step across single sites, unmounted occurrences and filtered result pages',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  first();',...Array(55).fill('  repeated();'),
      ...Array.from({length:27},(_,i)=>'  read_'+i+'();'),'  return 0;','}'],
    'drivers/sensors/platform/long_directory_name/peripheral_callbacks.c':['void first(void) {}','void repeated(void) {}',
      ...Array.from({length:27},(_,i)=>'void read_'+i+'(void) {}')]
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Groups',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const {calls}=model.functions.find(fn=>fn.id===request.id);
    const path=document.querySelector('.pan-path .pan-call-path');
    const q=s=>path.querySelector(s),all=s=>[...path.querySelectorAll(s)];
    q('.call-down').click();
    const step=(key,extra={})=>document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
    const at=i=>q('.call-site[aria-pressed=true]')?.dataset.site===String(calls[i].id) &&
      document.activeElement===q('.call-site[aria-pressed=true]') && messages.at(-1).id===calls[i].id;
    const first=q('.call-site'),before=messages.length;
    first.focus();
    step('ArrowUp');step('ArrowDown',{isComposing:true});step('ArrowDown',{ctrlKey:true});
    check(messages.length===before && document.activeElement===first,'stop at the top and respect modified keys');
    step('ArrowDown');
    check(at(1),'a single site can advance to a group');
    all('.call-group')[2].querySelector('.call-site').focus();
    step('ArrowUp');
    check(at(55) && all('.call-group')[1].querySelectorAll('.call-site').length<=24,
      'previous group lands on its last occurrence without expanding intermediate pages');
    step('Home');check(at(1),'Home stays within the current function');
    step('End');step('ArrowDown');check(at(56),'End followed by Down reaches the next function');
    const jump=q('.call-group-next'),head=q('.call-site');
    all('.call-group').at(-1).querySelector('.call-site').click();
    check(jump.title.includes('read_22') && jump.title.includes('L80:3') && all('.call-group').length===24,
      'preview the first pending call without rendering any of its page');
    jump.click();
    check(all('.call-group').length===25 && q('.call-site')===head && jump===document.activeElement &&
      q('.call-site[aria-pressed=true]').title.includes('L80:3') && jump.title.includes('read_23') &&
      messages.slice(before).every(m=>m.op==='reveal'),
      'load just the selected group and update the preview without replacing the filter bar');
    all('.call-group').at(-1).querySelector('.call-name').click();
    const jumped=messages.findLast(m=>m.op==='controlFlow');
    receive({...jumped,type:'projectControlFlow',graph:graphs[jumped.id]});
    q('.call-parent').click();
    check(all('.call-group').length===25 && q('.call-group-next').title.includes('read_23'),
      'restore the partial page after entering the function');
    q('.call-more-results').click();
    check(all('.call-group').length===29,'explicit Show more still loads the full batch');
    const search=q('.call-filter');
    search.value='read_';search.dispatchEvent(new Event('input'));
    check(all('.call-group').length===24 && q('.call-more-results'),'defer groups beyond the first page');
    const firstMatch=q('.call-site'),filteredStart=messages.length;
    all('.call-site').at(-1).focus();
    step('ArrowDown');
    check(at(80) && q('.call-site')===firstMatch && all('.call-group').length===27 &&
      !q('.call-more-results') && search.value==='read_','continue within the filtered results without rebuilding');
    step('ArrowDown');step('ArrowDown');
    const end=messages.length;
    step('ArrowDown');
    check(at(82) && messages.length===end && messages.slice(filteredStart).every(m=>m.op==='reveal'),
      'stop at the final single site without entering a function');
    step('ArrowUp');check(at(81),'step between two single sites');
    const current=()=>q('.call-site[aria-pressed=true]');
    const order=()=>all('.call-site').map(button=>button.dataset.site).join();
    const offset=()=>current().getBoundingClientRect().top-q('.call-results').getBoundingClientRect().top;
    const roundTrip=()=>{
      const site=current().dataset.site,top=offset(),prior=order();
      current().closest('.call-group').querySelector('.call-name').click();
      const request=messages.findLast(m=>m.op==='controlFlow');
      receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
      q('.call-parent').click();
      check(current()?.dataset.site===site && document.activeElement===current() && order()===prior &&
        Math.abs(offset()-top)<2,'restore the exact neighbours, location and scroll after returning');
    };
    roundTrip();
    step('ArrowUp');check(at(80) && q('.call-filter').value==='read_','resume in the filtered second page');
    step('Escape');check(document.activeElement===q('.call-filter'),'return to the same filtered list');
    step('Escape');
    q('.call-more-results').click();
    all('.call-group').at(-1).querySelector('.call-site').click();
    roundTrip();
    step('ArrowUp');check(at(81),'resume in an unfiltered later group');
    q('.call-down').click();q('.call-down').click();
    check(q('.call-site')===current(),'opening from the editor still promotes the later active group');
    q('.call-more-results').click();
    all('.call-group').at(-1).querySelector('.call-site').click();
    roundTrip();
    check(q('.call-site').dataset.site===String(calls[81].id),'retain the initial promotion, not the last chosen function');
    q('.call-filter').value='read_1';
    q('.call-filter').dispatchEvent(new Event('input'));
    all('.call-site').at(-1).click();
    roundTrip();
    check(!q('.call-more-results'),'a short filtered batch has no spurious page on return');
  }));

test('a heavily repeated call pages its locations and follows the editor outside the first batch',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {',...Array.from({length:65},(_,i)=>'  emit('+i+');'),'  return 0;','}'],
    'output.c':['void emit(int i) {}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    receive({type:'openProjectStudio',application:'Many sites',trusted:true});receive(model);
    const request=messages.findLast(m=>m.op==='controlFlow');
    receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    const main=model.functions.find(fn=>fn.id===request.id),last=main.calls.at(-1);
    const path=document.querySelector('.pan-path .pan-call-path');
    const sites=()=>[...path.querySelectorAll('.call-site')];
    path.querySelector('.call-down').click();
    check(sites().length<65 && path.querySelector('.call-more-sites'),'limit a single large group');
    const prev=()=>path.querySelector('.call-site-previous'), next=()=>path.querySelector('.call-site-next');
    const count=()=>path.querySelector('.call-site-count')?.textContent;
    const active=()=>path.querySelector('.call-site[aria-pressed=true]');
    const seek=path.querySelector('.call-site-seek');
    check(prev()?.disabled && !next().disabled && count()==='– / 65' && seek.value==='0','no implicit selection');
    seek.value=46;
    seek.dispatchEvent(new Event('input'));
    seek.dispatchEvent(new PointerEvent('pointercancel'));
    check(!active() && seek.value==='0','pointer cancellation retains an unselected group');
    next().click();
    check(active()?.dataset.site===String(main.calls[0].id) && count()==='1 / 65','start at first site');
    const move=key=>active().dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    move('End');
    check(count()==='65 / 65' && seek.value==='65' && next().disabled && sites().length<=24 && document.activeElement===active(),
      'keyboard endpoint skips unmounted pages');
    prev().click();
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===main.calls[63].id && count()==='64 / 65',
      'step to preceding occurrence');
    move('Home');
    check(prev().disabled && count()==='1 / 65' && sites().length<=24,'bounded navigation back to start');
    sites()[23].click();
    next().click();
    check(count()==='25 / 65' && active()?.dataset.site===String(main.calls[24].id) && sites().length<=24 && document.activeElement===next(),
      'next crosses batch without growing the drawer');
    receive({type:'projectLocation',uri:last.uri,line:last.line,column:last.column});
    check(path.querySelector('.call-site[aria-pressed=true]')?.dataset.site===String(last.id),'selected site remains visible');
    for (let i=0;i<3;i++) path.querySelector('.call-more-sites')?.click();
    check(sites().map(item=>item.dataset.site).join()===main.calls.map(call=>call.id).join(),'paging produces no duplicates');
    const expanded=sites();
    const filter=path.querySelector('.call-filter');
    filter.value='emit(6';filter.dispatchEvent(new Event('input'));
    check(count()==='6 / 6','navigation count is scoped to the filter');
    prev().click();
    check(count()==='5 / 6' && messages.at(-1).id===main.calls[63].id && filter.value==='emit(6','same filter when stepping');
    move('Home');
    check(count()==='1 / 6' && messages.at(-1).id===main.calls[6].id,'jump over nonmatching calls');
    move('ArrowDown');
    check(count()==='2 / 6' && messages.at(-1).id===main.calls[60].id,'only filtered calls are visited');
    filter.focus();
    filter.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    check(!filter.value && count()==='61 / 65' && active()?.dataset.site===String(main.calls[60].id),'clear and stay on selection');
    check(sites().length===expanded.length && sites().every((item,i)=>item===expanded[i]) &&
      document.activeElement===filter,'the original expanded occurrences survive the filtered selection');
    filter.value='L66:3';filter.dispatchEvent(new Event('input'));
    check(sites().length===1 && sites()[0].dataset.site===String(last.id),'filter selects exact location');
    filter.value='emit(62)';filter.dispatchEvent(new Event('input'));
    check(sites().length===1 && sites()[0].dataset.site===String(main.calls[62].id),'argument on a later page');
    filter.value='L6';filter.dispatchEvent(new Event('input'));
    check(sites().length===1 && sites()[0].dataset.site===String(main.calls[4].id),'exact line excludes L60 through L66');
    const submit=(extra={})=>filter.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...extra}));
    filter.focus();
    const beforeSearch=messages.length;
    submit({isComposing:true});submit({ctrlKey:true});
    filter.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,isComposing:true}));
    check(messages.length===beforeSearch && document.activeElement===filter,'IME and modified keys are not navigation');
    submit();
    check(messages.length===beforeSearch+1 && messages.at(-1).id===main.calls[4].id &&
      document.activeElement===active() && filter.value==='L6','select one match without entering the callee');
    move('Escape');
    check(document.activeElement===filter && filter.value==='L6','return to the original filter');
    filter.value='absent';filter.dispatchEvent(new Event('input'));submit();
    check(path.querySelector('.call-match-go').disabled && messages.length===beforeSearch+1,'empty match never opens a stale call');
    filter.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    check(!filter.value && path.querySelector('.call-match-go').hidden,'empty filter has no extra controls');
  }));

test('work submission and handler jumps cross an async boundary and return to the exact reading point',browser_required,t=>
  runStudio(t,application({
    'main.c':[
      'static void save_work_fn(struct k_work *item) { commit_config(); }',
      'static K_WORK_DEFINE(save_work,save_work_fn);',
      'void key_isr(void) { k_work_submit(&save_work); k_work_submit(&save_work); clear_irq(); }',
      'int main(void) { IRQ_CONNECT(18,1,key_isr,0,0); k_work_submit(&save_work); return 0; }'
    ],
    'storage.c':['void commit_config(void) { save_config(); }','void save_config(void) {','  persist();','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const request=messages.findLast(m=>m.op==='controlFlow');
      receive({...request,type:'projectControlFlow',graph:graphs[request.id]});
    };
    const fn=name=>model.functions.find(row=>row.name===name);
    const target=fn('save_config'),isr=fn('key_isr'),handler=fn('save_work_fn');
    receive({type:'openProjectStudio',application:'Work',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:target.uri,line:3,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const all=selector=>[...path.querySelectorAll(selector)];
    const click=selector=>{
      const item=path.querySelector(selector);
      check(item && !item.disabled,'missing control '+selector);item.click();
    };
    const levels=()=>all('.call-level').map(el=>el.dataset.fn).join('/');
    const expected=[handler.id,fn('commit_config').id,target.id].join('/');
    const scene=page.querySelector('.pan-scene');
    page.querySelector('.pan-viewport').dispatchEvent(new WheelEvent('wheel',{deltaY:70,cancelable:true}));
    const camera=scene.style.transform;
    click('.call-up');click('.call-origins');
    check(all('.call-origin').length===1 && all('.call-origin')[0].textContent.includes('save_work_fn'),
      'only the work handler starts the synchronous path');
    click('.call-origin');
    check(levels()===expected,'handler path selected');
    click('.call-up');
    const callers=path.querySelector('.call-results'),asyncButton=path.querySelector('.call-async');
    asyncButton.click();click('.call-direct');
    check(callers.isConnected && document.activeElement===asyncButton && levels()===expected,
      'a round trip to async sources restores the direct caller list and trigger');
    asyncButton.click();
    const sites=all('.work-submit'),second=isr.calls[1];
    check(sites.length===3 && sites[0].textContent.includes('IRQ 18') && sites[2].textContent.includes('main'),
      'from the target function, both submitters are visible');
    check(sites[1].textContent.includes('L3:'+(second.column+1)),'same-line submissions distinguished by columns');
    click('.work-registration');
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===model.workItems[0].registrationId,'opens registration');
    sites[1].click();
    check(levels()===String(isr.id) && messages.at(-1).id===second.id,'submission opens without a fake caller');
    answer();
    click('.work-return');
    check(levels()===expected && scene.style.transform===camera,'return to same call chain, pan and zoom');
    check(page.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('persist') &&
      messages.at(-1).op==='flowLocation' && messages.at(-1).id===target.id,'original statement restored');
    click('.call-up');click('.call-async');click('.work-submit');click('.call-down');
    const buttons=all('.work-handler');
    check(buttons.length===2 && buttons[0].getAttribute('aria-pressed')==='true','active site highlighted');
    const [direct]=all('.call-site'),before=messages.length;
    check(all('.call-site').length===1 && direct.dataset.site===String(isr.calls[2].id),'only the IRQ clear is synchronous');
    direct.focus();
    direct.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
    check(document.activeElement===direct && messages.length===before && levels()===String(isr.id),
      'the preceding async handlers are not targets of a synchronous step');
    buttons[1].click();
    check(levels()===String(handler.id) && messages.at(-1).id===handler.id,'independent handler flow');
    answer();
    click('.work-return');
    check(levels()===String(isr.id) && messages.at(-1).id===second.id,'back to the second submission');
    click('.call-down');
    check(all('.work-handler')[1].getAttribute('aria-pressed')==='true','specific submission retained');
    click('.call-down');
    const action=[...page.querySelectorAll('.pan-selection button')].find(b=>b.textContent.startsWith('Open handler'));
    check(action?.textContent.includes('save_work_fn'),'submission inspector links directly to the handler');
    action.click();
    check(levels()===String(handler.id),'inspector uses the same async navigation');
    const stale=path.querySelector('.work-return');
    receive({...model,revision:model.revision+1,workItems:[]});
    const count=messages.length;
    stale.click();
    check(!path.querySelector('.work-return') && messages.length===count,'refresh invalidates async return handles');
  }));

test('deferred work distinguishes dynamic registration, queue submission and unsubmitted objects',browser_required,t=>
  runStudio(t,application({'work.c':[
    'static void write_back(struct k_work *work) {}',
    'static K_WORK_DEFINE(unused,write_back);',
    'static struct k_work_delayable pending;',
    'void configure(void) { k_work_init_delayable(&pending,write_back); }',
    'int main(void) {',
    ...Array.from({length:28},(_,i)=>'  k_work_schedule_for_queue(&queue,&pending,'+i+');'),
    '  return 0;',
    '}'
  ]}),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const [handler,configure,main]=model.functions;
    receive({type:'openProjectStudio',application:'Delayed work',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:handler.uri,line:1,column:12});answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const click=selector=>path.querySelector(selector).click();
    click('.call-up');click('.call-async');
    const regs=path.querySelectorAll('.work-registration');
    check(regs.length===2 && regs[0].textContent.includes('No confirmed submission') &&
      regs[1].textContent.includes('configure'),'same handler retains each distinct registration');
    regs[1].click();
    check(messages.at(-1).id===configure.calls[0].id,'dynamic registration opens init');
    answer();click('.work-return');
    click('.call-up');click('.call-async');
    check(path.querySelectorAll('.work-submit').length<28,'first page only');
    const filter=path.querySelector('.call-filter');
    filter.value='L33:3';filter.dispatchEvent(new Event('input'));
    const last=path.querySelector('.work-submit');
    check(last?.textContent.includes('pending') && last.textContent.includes('k_work_schedule_for_queue'),
      'filter reaches the actual work object on the last page');
    last.click();answer();
    check(messages.at(-1).id===main.calls.at(-1).id,'jump to last scheduling site');
    click('.call-down');
    check(path.querySelector('.work-handler[aria-pressed=true]')?.textContent.includes('L33:3'),
      'the active submission is visible even outside the first page');
    check(path.scrollWidth<=path.clientWidth+1,'work list fits in narrow workbench');
  }));

test('self-rescheduling work returns to the schedule site without a recursive stack frame',browser_required,t=>
  runStudio(t,application({'retry.c':[
    'static K_WORK_DELAYABLE_DEFINE(retry_job,retry);',
    'static void retry(struct k_work *item) {',
    '  k_work_reschedule(&retry_job,100);',
    '}',
    'int main(void) { return 0; }'
  ]}),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const [handler]=model.functions;
    receive({type:'openProjectStudio',application:'Retry',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:handler.uri,line:3,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const click=selector=>path.querySelector(selector).click();
    const selected=()=>path.parentNode.querySelector('.flow-step[aria-pressed=true]')?.textContent;
    click('.call-down');click('.work-handler');
    check(path.querySelectorAll('.call-level').length===1 && selected()?.includes('retry('),'handler entry selected');
    click('.work-return');
    check(selected()?.includes('k_work_reschedule') && messages.at(-1).id===handler.calls[0].id,
      'back returns to the original site in the same function');
  }));

test('compare direct and longer paths without moving the flow, then ascend to the exact chosen invocation',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  if (dirty) sync_now();','  else save_config();','  return 0;','}'],
    'sync.c':['void sync_now(void) { commit_config(); }'],
    'store.c':['void commit_config(void) {','  save_config(); save_config();','}',
      'void save_config(void) {','  flush();','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    const main=fn('main'),target=fn('save_config'),sync=fn('sync_now'),commit=fn('commit_config');
    const [first,second]=commit.calls;
    receive({type:'openProjectStudio',application:'Compare',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:target.uri,line:5,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path'),scene=path.parentNode.querySelector('.pan-scene');
    const all=selector=>[...path.querySelectorAll(selector)];
    const click=selector=>{
      const item=path.querySelector(selector);
      check(item && !item.disabled,'missing control '+selector);item.click();
    };
    const levels=()=>all('.call-level').map(el=>el.dataset.fn).join('/');
    const short=[main.id,target.id].join('/'),long=[main.id,sync.id,commit.id,target.id].join('/');
    const start=()=>{click('.call-up');click('.call-origins');};
    const branches=()=>all('.call-branch').map(el=>el.dataset.site).join('/');
    const branch=site=>click('.call-branch[data-site="'+site.id+'"]');
    const events=messages.length,camera=scene.style.transform;
    start();click('.call-origin');
    check(levels()===short,'clicking the entry still applies the direct path');
    start();click('.call-compare');
    const visible=all('.call-branch');
    check(branches()===[main.calls[1].id,main.calls[0].id].join('/'),'direct first, one row per call site, not one per suffix');
    check(visible[0].textContent.includes('Direct') && visible[0].getAttribute('aria-pressed')==='true','current path visible');
    check(visible[1].textContent.includes('if (dirty)') && visible[1].textContent.includes('Min. 3 calls') &&
      visible[1].textContent.includes('commit_config') && visible[1].textContent.includes(target.name),
      'guard and shortest suffix preview are visible');
    check(path.scrollWidth<=path.clientWidth+1,'path comparison fits within the pane');
    branch(main.calls[0]);
    check(branches()===[first.id,second.id].join('/') && path.querySelector('.call-comparison').textContent.includes(sync.name),
      'forced intermediate step appears in the draft, both positions remain selectable');
    click('.call-prefix summary');
    const steps=all('.call-prefix-steps li');
    check(steps.length===2 && steps[0].textContent.includes('main.c') &&
      steps[1].textContent.includes('sync.c') && steps[1].textContent.includes('L1:'+(sync.calls[0].column+1)),
      'expand the draft to inspect the source positions of the forced steps');
    check(messages.length===events && levels()===short,'expanding the draft never applies it');
    click('.call-previous');
    check(branches()===[main.calls[1].id,main.calls[0].id].join('/'),'backtracks to the decision');
    branch(main.calls[0]);
    path.querySelector('.call-branch').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(!path.querySelector('.call-list') && levels()===short,'cancel leaves the direct route alone');
    start();click('.call-compare');branch(main.calls[0]);branch(second);
    check(levels()===long && !path.querySelector('.call-list'),'apply the selected longer path');
    check(all('.call-link').at(-1).textContent==='L2:'+(second.column+1),'same-line calls keep column in breadcrumb');
    check(messages.length===events && scene.style.transform===camera,'comparing never fetches a new chart or moves the editor');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft'}));
    check(levels()===short,'one history step undoes the whole comparison');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowRight'}));
    check(levels()===long,'forward restores the long route');
    click('.call-parent');
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===second.id,'parent opens selected column');
    answer();click('.call-down');
    check(path.querySelector('.call-site[aria-pressed=true]')?.dataset.site===String(second.id),'correct selected site in flow');
  }));

test('comparison pages and filters call sites, keeps a single route as a preview, and drops stale choices',browser_required,t=>{
  const lines=['int main(void) {','  sink();',...Array.from({length:29},(_,i)=>'  via_'+i+'();'),'  return 0;','}'];
  const helpers=Array.from({length:29},(_,i)=>'void via_'+i+'(void) { sink();'+(i===28?' sink();':'')+' }');
  return runStudio(t,application({'main.c':lines,'helpers.c':helpers,
    'jobs.c':['void worker(void) { via_0(); }','K_THREAD_DEFINE(writer, 512, worker, 0, 0, 0, 3, 0, 0);'],
    'sink.c':['void sink(void) { publish(); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const fn=name=>model.functions.find(f=>f.name===name),target=fn('sink');
    receive({type:'openProjectStudio',application:'Many',trusted:true});receive(model);
    receive({type:'projectLocation',uri:target.uri,line:1,column:6});
    const req=messages.findLast(m=>m.op==='controlFlow');
    receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=selector=>[...path.querySelectorAll(selector)],click=selector=>path.querySelector(selector).click();
    const compare=name=>click('.call-compare[data-fn="'+fn(name).id+'"]');
    const begin=()=>{click('.call-up');click('.call-origins');};
    const events=messages.length;
    begin();compare('worker');
    check(path.querySelector('.call-comparison').textContent.includes('worker → via_0 → sink') &&
      all('.call-level').length===1,'preview a unique route before applying');
    click('.call-apply');
    check(all('.call-level').length===3,'adopt the whole unique route');
    begin();compare('main');
    check(all('.call-branch').length===24 && path.querySelector('.call-more-results'),'bounded comparison list');
    const filter=path.querySelector('.call-filter');
    filter.value='via_28';filter.dispatchEvent(new Event('input'));
    check(all('.call-branch').length===1 && all('.call-branch')[0].textContent.includes('via_28'),'search beyond first page');
    click('.call-branch');
    check(all('.call-branch').length===2,'only the selected suffix is expanded');
    click('.call-previous');
    check(path.querySelector('.call-filter').value==='via_28' && all('.call-branch').length===1,'filter survives backtracking');
    click('.call-branch');click('.call-previous');click('.call-previous');
    check(all('.call-compare').length===2,'back to both origins');
    compare('main');
    const stale=path.querySelector('.call-branch');
    check(messages.length===events,'no extra graph requests');
    receive({...model,revision:model.revision+1});
    const count=messages.length;
    stale.click();
    check(messages.length===count && !path.querySelector('.call-comparison'),'refresh invalidates pending choices');
  });
});

test('pinned paths distinguish same-line callers, restore across targets, and refuse stale source positions',browser_required,t=>{
  const files={'main.c':['int main(void) {','  run(1); run(2);','  return 0;','}'],'run.c':['void run(int x) { sink(x); }']};
  const extra={'first.c':['void other(void) { missing(); }']};
  const moved={'main.c':['int main(void) {','  run(1);  run(2);','  return 0;','}']};
  return runStudio(t,[application(files),application({...extra,...files}),application({...extra,...files,...moved})],inputs=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    let input;
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:input.graphs[req.id]});
    };
    const load=(i,revision,app='file:///app')=>{
      if (input) receive({type:'projectFlow',status:'loading'});
      input=inputs[i];receive({...input.model,revision,applicationUri:app});answer();
    };
    receive({type:'openProjectStudio',application:'Pins',trusted:true});load(0,10);
    const path=document.querySelector('.pan-path .pan-call-path');
    const click=selector=>{
      const item=path.querySelector(selector);
      check(item && !item.disabled,'missing control '+selector);item.click();
    };
    const main=()=>input.model.functions.find(f=>f.name==='main');
    const rows=()=>[...path.querySelectorAll('.call-restore')];
    const row=position=>rows().find(r=>r.querySelector('strong').textContent.includes(position));
    const down=i=>{
      click('.call-down');click('.call-site[data-site="'+main().calls[i].id+'"]');click('.call-name');
    };
    down(0);answer();
    const events=messages.length;
    click('.call-saved');click('.call-pin');
    check(path.querySelector('.call-pin').textContent==='Update current position','new pin is current');
    click('.call-pin');
    const detached=rows()[0];
    check(rows().length===1 && row('L2:3') && messages.length===events,'pinning twice updates in place without navigation');
    click('.call-saved');click('.call-up');
    click('.call-site[data-site="'+main().calls[1].id+'"]');
    click('.call-saved');click('.call-pin');
    check(rows().length===2 && row('L2:11') && row('L2:3'),'caller columns stay distinct');
    check(path.scrollWidth<=path.clientWidth+1,'saved routes fit the pane');
    row('L2:3').click();
    check(!rows().length && path.querySelector('.call-link').textContent==='L2:3','direct restore closes the list');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft'}));
    check(path.querySelector('.call-link').textContent==='L2:11','one back step restores the other route');
    click('.call-parent');
    const original=main().calls[1].id;
    check(messages.at(-1).id===original,'ascend to exact second call');
    click('.call-saved');click('.call-pin');
    check(rows().length===3,'can also pin the caller at its current invocation');
    row('L2:3').click();
    click('.call-saved');rows().find(b=>b.querySelector('strong').textContent==='main').click();
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===original,'restore selected invocation across functions');
    load(1,11);
    check(main().calls[1].id!==original,'fixture renumbered the call handles');
    click('.call-saved');detached.click();
    check(rows().length===3 && !row('L2:11').disabled,'old controls are inert and source-matched routes remain available');
    row('L2:11').click();
    check(messages.at(-1).op==='controlFlow','request graph for the current revision');answer();
    click('.call-parent');
    check(messages.at(-1).revision===11 && messages.at(-1).id===main().calls[1].id,'restore uses the new call handle');
    load(2,12);click('.call-saved');
    check(row('L2:11').disabled && row('L2:11').textContent.includes('Path unavailable') && !row('L2:3').disabled,
      'only the moved invocation becomes unavailable');
    const before=messages.length;row('L2:11').click();
    row('L2:11').closest('.call-pin-row').querySelector('.call-unpin').click();
    check(messages.length===before && rows().length===2 && !row('L2:11'),'unpin removes just the stale route');
    load(2,13,'file:///other');click('.call-saved');
    check(!rows().length && path.querySelector('.call-saved').textContent==='Pinned 0','another application has no saved positions');
  });
});

test('pinned flow restores the exact inline instance, camera, folded blocks and selected branch',browser_required,t=>
  runStudio(t,application(),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Pins',trusted:true});receive(model);answer();
    const main=model.functions.find(fn=>fn.name==='main'),helper=model.functions.find(fn=>fn.name==='helper');
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const q=s=>page.querySelector(s),all=s=>[...page.querySelectorAll(s)];
    const click=selector=>q(selector).click();
    const fit=()=>framePanorama(page);
    const pin=()=>{click('.call-saved');click('.call-pin');click('.call-saved');};
    const show=i=>{click('.call-saved');all('.call-restore')[i].click();};
    const expand=i=>all('.pan-disclosure').find(b=>b.dataset.key===JSON.stringify([main.calls[i].id])).click();
    const fold=()=>all('.pan-disclosure').find(b=>b.dataset.key.startsWith('block:[[],')).click();
    const helpers=()=>all('.flow-step[data-owner="'+helper.id+'"][data-step="'+graphs[helper.id].entry+'"]');
    fit();expand(0);answer();fit();expand(1);fit();
    const count=()=>messages.filter(m=>m.op==='controlFlow').length,requests=count();
    check(helpers().length===2,'two expanded instances');
    helpers()[0].click();pin();helpers()[1].click();
    const scene=q('.pan-scene');
    q('.pan-viewport').dispatchEvent(new WheelEvent('wheel',{deltaY:70,cancelable:true}));
    const camera=scene.style.transform;
    pin();fit();expand(0);fit();expand(1);fit();
    const yes=q('.diagram-edge[data-arm="yes"]');
    yes.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    check(yes.getAttribute('aria-pressed')==='true','selected branch');pin();
    fold();fit();check(all('.inline-fold').length===2,'branches folded');pin();
    click('.call-saved');
    const rows=all('.call-restore');
    check(rows.length===4 && rows[2].textContent!==rows[3].textContent,'identical helper statements keep their parent positions');
    rows[2].click();
    check(scene.style.transform===camera,'saved zoom and pan return precisely');
    fit();
    check(helpers().length===2 && helpers()[1].getAttribute('aria-pressed')==='true','only the selected second instance becomes active');
    check(messages.at(-1).op==='flowLocation' && messages.at(-1).id===helper.id,'editor follows the inline function');
    show(1);fit();
    check(q('.diagram-edge[data-arm="yes"][aria-pressed=true]') && !helpers().length,'wire selection restored without expansions');
    click('.pan-step-next');
    check(q('.flow-step[aria-pressed=true]').textContent.includes('helper(1)'),'next step takes the restored branch');
    show(0);fit();
    check(all('.inline-fold').length===2 && count()===requests,'restore fold state without extra graph requests');
  }));

test('pinning a call within a compound expression survives route changes, refolding and missing charts',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) { return score(); }'],
    'calc.c':['int score(void) {','  if (ok) {','    return sample(1) + sample(2);','  }','  return 0;','}',
      'int sample(int n) { return n; }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=graph=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graph || graphs[req.id]});
    };
    const score=model.functions.find(fn=>fn.name==='score'),second=score.calls[1];
    receive({type:'openProjectStudio',application:'Call sites',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:score.uri,line:3,column:second.column});answer();
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const click=s=>path.querySelector(s).click();
    const restore=()=>{click('.call-saved');click('.call-restore');};
    click('.call-down');click('.call-site[data-site="'+second.id+'"]');
    click('.call-up');click('.call-origins');click('.call-origin');
    click('.call-saved');click('.call-pin');
    check(path.querySelector('.call-restore').textContent.includes('L3:'+(second.column+1)),'exact call within one expression');
    click('.call-saved');
    const card=page.querySelector('.flow-step[aria-pressed=true]');
    restore();
    check(messages.at(-1).id===second.id && messages.at(-1).op==='reveal','precise source range restored');
    check(card && card.isConnected,'unchanged layout preserves existing flow nodes');
    const reload=(revision,graph)=>{
      receive({type:'projectFlow',status:'loading'});receive({...model,revision});answer(graph);
    };
    reload(11);framePanorama(page);
    [...page.querySelectorAll('.pan-disclosure')].find(el=>el.dataset.key.startsWith('block:[[],')).click();
    framePanorama(page);
    check(page.querySelector('.inline-fold'),'fixture has hidden the pinned expression');
    restore();
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===second.id &&
      page.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('sample(2)'),'reopen containing block after refresh');
    reload(12,{issue:'compiler'});restore();
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===score.id,'a failed graph still opens the verified definition');
    reload(13);restore();
    check(messages.at(-1).id===second.id,'restoration is available after a successful new index');
  }));

test('pinned list stays searchable after removal and a later editor selection wins over a pending restore',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  calc();','  return 0;','}'],
    'calc.c':['void calc(void) {','  x = 1;','  x = 2;','  x = 3;','  x = 4;','  x = 5;','  x = 6;','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    const position=(name,line)=>receive({type:'projectLocation',uri:fn(name).uri,line,column:2});
    receive({type:'openProjectStudio',application:'List',trusted:true});receive(model);answer();
    position('calc',2);answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const click=s=>path.querySelector(s).click();
    const filter=value=>{
      const search=path.querySelector('.call-filter');
      check(search,'a filter can be cleared even when only five items remain');
      search.value=value;search.dispatchEvent(new Event('input'));
    };
    const rows=()=>path.querySelectorAll('.call-restore');
    click('.call-saved');
    for (let line=2;line<=7;line++) {position('calc',line);click('.call-pin');}
    check(rows().length===6,'pins follow live editor selection while list is open');
    filter('L4:3');check(rows().length===1 && rows()[0].textContent.includes('x = 3'),'filter by pinned statement column');
    click('.call-unpin');filter('');check(rows().length===5,'all remaining positions reappear');
    click('.call-saved');position('main',2);
    receive({type:'projectFlow',status:'loading'});receive({...model,revision:21});answer();
    click('.call-saved');click('.call-restore');
    check(messages.at(-1).op==='controlFlow' && messages.at(-1).id===fn('calc').id,'fresh graph requested');
    position('calc',2);answer();
    check(path.parentNode.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('x = 1'),
      'a cursor move while waiting supersedes the requested pin');
    receive({...model,applicationUri:'file:///another',revision:21});
    check(messages.at(-1).op==='controlFlow' && messages.at(-1).id===fn('calc').id,'reused revision requests a new chart across applications');
    answer();click('.call-saved');check(!rows().length,'pins do not cross applications even with identical revision numbers');
  }));

test('compare a pin with an unsaved route, preview guards, and navigate a precise branch without losing its prefix',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  if (dirty) commit_config();','  else save_config();','  return 0;','}'],
    'store.c':['void commit_config(void) {','  save_config(); save_config();','}',
      'void save_config(void) {','  flush();','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    const main=fn('main'),commit=fn('commit_config'),target=fn('save_config'),second=commit.calls[1];
    receive({type:'openProjectStudio',application:'Compare pins',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:target.uri,line:5,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path'),scene=path.parentNode.querySelector('.pan-scene');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>{
      const b=one(s);check(b && !b.disabled,'enabled button '+s);b.click();
    };
    const trace=()=>{click('.call-up');click('.call-origins');};
    const levels=()=>all('.call-level').map(b=>b.dataset.fn).join('/');
    trace();click('.call-origin');click('.call-saved');click('.call-pin');
    check(one('.call-diff').disabled,'current pin does not compare to itself');
    trace();click('.call-compare');click('.call-branch[data-site="'+main.calls[0].id+'"]');
    click('.call-branch[data-site="'+second.id+'"]');
    const long=[main.id,commit.id,target.id].join('/'),short=[main.id,target.id].join('/');
    check(levels()===long,'entered longer path');
    const camera=scene.style.transform,count=messages.length;
    click('.call-saved');click('.call-diff');
    check(all('.call-diff-node').map(n=>n.querySelector('strong').textContent).join('/')==='main/save_config',
      'common endpoints shown once');
    const [left,right]=all('.call-diff-lane');
    check(left.textContent.includes('Current') && left.textContent.includes('commit_config') &&
      left.textContent.includes('if (dirty)') && left.textContent.includes('True') &&
      right.textContent.includes('Pinned') && right.textContent.includes('False'),'both sides show the exact guarding branch');
    check(all('.call-diff-hop').map(b=>b.dataset.site).join('/')===[main.calls[0].id,second.id,main.calls[1].id].join('/'),
      'unequal routes do not invent or duplicate hops');
    check(left.textContent.includes('L2:'+(second.column+1)) && path.scrollWidth<=path.clientWidth+1,'call columns fit');
    const detached=one('.call-diff-hop');
    one('.call-diff-back').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(one('.call-restore') && document.activeElement===one('.call-diff'),'escape returns focus to the same compare action');
    detached.click();
    check(levels()===long && messages.length===count && scene.style.transform===camera,'preview and dismissal never navigate');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft'}));
    check(levels()===short,'preview did not add a history entry');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowRight'}));
    check(levels()===long,'route restored for navigation');
    click('.call-saved');click('.call-diff');click('.call-diff-open');
    check(levels()===short && !one('.call-list'),'restore directly from preview');
    dispatchEvent(new KeyboardEvent('keydown',{altKey:true,key:'ArrowLeft'}));
    click('.call-saved');click('.call-pin');
    click('.call-restore:not([aria-pressed=true])');check(levels()===short,'short route current');
    click('.call-saved');click('.call-diff:enabled');
    click('.call-diff-hop[data-site="'+second.id+'"]');
    check(levels()===[main.id,commit.id].join('/') && messages.at(-1).op==='reveal' && messages.at(-1).id===second.id,
      'pinned side navigates to the exact second invocation in its own caller');
    answer();click('.call-down');
    check(one('.call-site[aria-pressed=true]')?.dataset.site===String(second.id),'selected call synced with caller flow');
    click('.call-parent');
    check(messages.at(-1).id===main.calls[0].id,'the preceding link is the one from the clicked side');
  }));

test('pin comparison preserves filters and live statement changes without exposing outdated controls',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  int x = 1;','  x = 2;','  x = 3;','  x = 4;','  x = 5;','  x = 6;','  return x;','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Positions',trusted:true});receive(model);answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>one(s).click();
    const move=line=>receive({type:'projectLocation',uri:model.functions[0].uri,line,column:2});
    click('.call-saved');
    for (let i=2;i<=7;i++) {move(i);click('.call-pin');}
    const filter=one('.call-filter');
    filter.value='L4:3';filter.dispatchEvent(new Event('input'));
    click('.call-diff');
    check(one('.call-diff-summary').textContent==='Same path' && !one('.call-diff-hop'),'same route has no extra call');
    const points=()=>all('.call-diff-point').map(b=>b.textContent);
    check(points()[0].includes('x = 6') && points()[1].includes('x = 3'),'different statement positions appear side by side');
    move(6);
    check(points()[0].includes('x = 5') && points()[1].includes('x = 3'),'a live editor move only changes the current side');
    click('.call-diff-back');
    check(one('.call-filter').value==='L4:3' && all('.call-restore').length===1,'return retains the filtered list');
    click('.call-diff');
    const stale=one('.call-diff-open'),staleBack=one('.call-diff-back');
    receive({type:'projectFlow',status:'loading'});receive({...model,revision:42});answer();
    const events=messages.length;
    stale.click();staleBack.click();
    check(messages.length===events && !one('.call-list'),'detached comparison cannot navigate or replace the refreshed panel');
  }));

test('pin comparison handles separate roots and keeps a long common chain collapsible',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) { return a(); }','int a(void) { return b(); }','int b(void) { return c(); }',
      'int c(void) { return d(); }','int d(void) {','  if (ok) return sink(0);','  return sink(1);','}'],
    'sink.c':['int sink(int x) { return x; }'],'other.c':['int unrelated(void) { return 7; }']
  }),async ({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Common chain',trusted:true});receive(model);answer();
    const fn=name=>model.functions.find(f=>f.name===name);
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>one(s).click();
    for (const name of ['main','a','b','c','d']) {
      click('.call-down');click('.call-site[data-site="'+fn(name).calls[0].id+'"]');click('.call-name');answer();
    }
    click('.call-saved');click('.call-pin');
    click('.call-up');click('.call-site[data-site="'+fn('d').calls[1].id+'"]');
    click('.call-saved');click('.call-diff');
    check(one('.call-diff-more') && !one('.call-diff-more').open && all('.call-diff-lanes').length===1,
      'common middle kept out of the way of the differing calls');
    const events=messages.length;
    click('.call-diff-more summary');await new Promise(resolve=>setTimeout(resolve,10));
    check(all('.call-diff-more .call-diff-hop').length===3 && messages.length===events,'expand exact shared call sites in place');
    click('.call-diff-more .call-diff-hop');
    check(messages.at(-1).id===fn('main').calls[0].id,'shared hop opens its caller');
    click('.call-walk-next');click('.call-walk-return');
    check(one('.call-diff-more').open && one('.call-diff-more .call-diff-hop[aria-current=step]')?.dataset.site===
      String(fn('a').calls[0].id),'return expands and focuses the shared step reached while walking');
    click('.call-diff-back');click('.call-saved');
    receive({type:'projectLocation',uri:fn('unrelated').uri,line:1,column:9});answer();
    click('.call-saved');click('.call-diff');
    const lanes=all('.call-diff-lane');
    check(lanes.length===2 && !one('.call-diff-node') && lanes[0].textContent.includes('unrelated') &&
      lanes[1].textContent.includes('sink'),'different roots and destinations receive no false shared function');
  }));

test('pin comparison separates repeated splits, same-line columns, and the exact branch on a common route',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  stage(0); stage(1);','  return 0;','}'],
    'stage.c':['void stage(int x) {','  if (x) finish(0);','  else finish(1);','}'],
    'finish.c':['void finish(int x) {','  if (x) report(1);','  else report(0);','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    receive({type:'openProjectStudio',application:'Two splits',trusted:true});receive(model);answer();
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s),click=s=>one(s).click();
    const arm=name=>page.querySelector('.diagram-edge[data-arm="'+name+'"]').dispatchEvent(new MouseEvent('click',{bubbles:true}));
    const down=name=>{
      click('.call-down');click('.call-site[data-site="'+fn(name).calls[0].id+'"]');click('.call-name');answer();
    };
    down('main');down('stage');framePanorama(page);arm('yes');
    click('.call-saved');click('.call-pin');arm('no');click('.call-diff');
    check(all('.call-diff-point').length===2 && all('.call-diff-point')[0].textContent.includes('report(0)') &&
      all('.call-diff-point')[1].textContent.includes('report(1)'),'distinct branch endpoints on this same path');
    click('.call-diff-open');framePanorama(page);
    check(page.querySelector('.diagram-edge[data-arm=yes][aria-pressed=true]'),'saved branch restored from comparison');
    click('.call-up');click('.call-origins');click('.call-compare');
    for (const name of ['main','stage']) click('.call-branch[data-site="'+fn(name).calls[1].id+'"]');
    click('.call-saved');click('.call-diff');
    const main=fn('main'),stage=fn('stage');
    check(all('.call-diff-node').map(n=>n.querySelector('strong').textContent).join('/')==='main/stage/finish',
      'consecutive split and join share a single middle function');
    check(all('.call-diff-lanes').length===2 && all('.call-diff-hop').map(b=>b.dataset.site).join('/')===
      [main.calls[1].id,main.calls[0].id,stage.calls[1].id,stage.calls[0].id].join('/'),'both branches paired by call site');
    check(all('.call-diff-site').slice(0,2).map(b=>b.textContent).join('/')==='main.c L2:13/main.c L2:3','display both columns');
    path.style.width='315px';
    check(one('.call-diff-view').scrollWidth<=one('.call-diff-view').clientWidth+1 &&
      all('.call-diff-lane')[0].getBoundingClientRect().bottom<=all('.call-diff-lane')[1].getBoundingClientRect().top,
      'narrow comparison stacks both routes without horizontal overflow');
    const stale=one('.call-diff-hop');
    receive({type:'projectFlow',status:'loading'});stage.calls[0].compileState='inactive';
    receive({...model,revision:23});answer();click('.call-saved');
    const events=messages.length;
    stale.click();click('.call-diff');
    check(one('.call-diff').disabled && one('.call-restore').disabled && !one('.call-diff-view') &&
      messages.length===events,'rebuilt inactive calls cannot be compared or opened from an old panel');
  }));

test('walk calls along a comparison, switch at the same caller, and return to an unsaved selection',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  if (dirty) commit_config();','  else save_config();','  return 0;','}'],
    'store.c':['void commit_config(void) {','  save_config(); save_config();','}',
      'void save_config(void) {','  int x = 1;','  ++x;','  flush();','}'],
    'other.c':['void unrelated(void) { other(); }']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    const main=fn('main'),commit=fn('commit_config'),target=fn('save_config'),second=commit.calls[1];
    const move=(owner,line)=>receive({type:'projectLocation',uri:owner.uri,line,column:3});
    receive({type:'openProjectStudio',application:'Walk',trusted:true});receive(model);answer();
    move(target,5);answer();
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>{
      const b=one(s);check(b && !b.disabled,'enabled button '+s);b.click();
    };
    const selected=()=>page.querySelector('.flow-step[aria-pressed=true]')?.textContent;
    const reveal=site=>messages.at(-1).op==='reveal' && messages.at(-1).id===site.id;
    const origins=()=>{click('.call-up');click('.call-origins');};
    origins();click('.call-origin');click('.call-saved');click('.call-pin');
    origins();click('.call-compare');click('.call-branch[data-site="'+main.calls[0].id+'"]');
    click('.call-branch[data-site="'+second.id+'"]');
    move(target,6);
    const scene=page.querySelector('.pan-scene'),port=page.querySelector('.pan-viewport');
    port.dispatchEvent(new WheelEvent('wheel',{deltaY:48,deltaX:21,cancelable:true}));
    port.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-80,cancelable:true}));
    const camera=scene.style.transform;
    click('.call-saved');click('.call-diff');
    const hop=site=>click('.call-diff-hop[data-site="'+site.id+'"]');
    hop(second);
    const late=messages.findLast(m=>m.op==='controlFlow');
    check(late.id===commit.id,'start loading the intermediate caller');
    click('.call-walk-return');
    receive({...late,type:'projectControlFlow',graph:graphs[late.id]});
    check(one('.call-diff-view') && selected()?.includes('++x') && scene.style.transform===camera,
      'a late reply cannot replace the original selection or the reopened comparison');
    hop(second);answer();
    const stale=one('.call-walk-return');
    check(one('.call-walk-count').textContent==='Original 2/2' && one('.call-walk-next').disabled &&
      !one('.call-walk-switch'),'the second call is the last and has no alternate caller here');
    port.style.width='680px';
    click('.call-walk-prev');
    check(reveal(main.calls[0]) && one('.call-walk-prev').disabled,'go up to the exact first call');
    const split=scene.style.transform;
    const visible=card=>{
      const area=port.getBoundingClientRect(),rect=card.getBoundingClientRect();
      return rect.left>=area.left && rect.right<=area.right && rect.top>=area.top && rect.bottom<=area.bottom;
    };
    const calls=[...scene.querySelectorAll('.flow-step')].filter(n=>n.textContent.includes('_config('));
    check(calls.length===2 && calls.every(visible),'both calls fit in the 680px pane');
    click('.call-walk-switch');
    check(scene.style.transform===split && calls.every(visible),'switching highlights the alternate without shifting the diagram');
    check(reveal(main.calls[1]) && one('.call-walk-count').textContent==='Pinned 1/1' &&
      one('.call-walk-next').disabled && one('.call-walk-prev').disabled,'short route has only one call');
    click('.call-route');
    check(all('.call-route-hop').length===1 && one('.call-route-hop[aria-current=step]').dataset.site===String(main.calls[1].id),
      'a comparison shows the complete active side, not the caller prefix or the longer side');
    click('.call-route-hop');
    check(one('.call-walk-return').textContent.includes('Back to comparison') && one('.call-walk-switch'),
      'jumping from the list retains the comparison and branch choice');
    port.style.width='355px';
    port.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-150,cancelable:true}));
    const zoom=new DOMMatrix(getComputedStyle(scene).transform).a;
    click('.call-walk-switch');
    check(visible(scene.querySelector('.flow-step[aria-pressed=true]')) && new DOMMatrix(getComputedStyle(scene).transform).a===zoom,
      'when both calls cannot fit, keep the selected call visible at the chosen zoom');
    port.style.width='';
    click('.call-walk-next');
    check(reveal(second) && one('.call-link').title.includes('main.c'),'switch back retains the exact original second invocation');
    click('.call-walk-point');check(reveal(second),'recenter and reveal the current call');
    const count=messages.length;stale.click();check(messages.length===count,'detached walkthrough controls are inert');
    move(fn('unrelated'),1);answer();
    check(one('.call-walk-return') && one('.call-level[aria-current]').textContent==='unrelated','detour in the editor keeps a return point');
    click('.call-walk-return');
    check(!one('.call-walk') && one('.call-diff-view') && one('.call-saved').textContent==='Pinned 1','return never pins the live side');
    check(selected()?.includes('++x') && scene.style.transform===camera && messages.at(-1).op==='flowLocation' &&
      messages.at(-1).id===target.id && graphs[target.id].nodes[messages.at(-1).step].line===6,
      'source statement, selection and camera restored together');
    const marked=one('.call-diff-hop[aria-current=step]');
    check(marked?.dataset.site===String(second.id) && document.activeElement===marked,'last inspected call is highlighted and focused');
    hop(main.calls[0]);click('.call-walk-switch');click('.call-walk-return');
    check(one('.call-diff-hop[aria-current=step]')?.dataset.site===String(main.calls[1].id),'switching sides also updates the return marker');
    hop(second);click('.call-parent');
    check(reveal(main.calls[0]) && one('.call-walk-count').textContent==='Original 1/2','ordinary breadcrumbs stay in sync');
    const before=messages.length;
    click('.call-walk-close');
    check(!one('.call-walk') && !one('.call-diff-view') && messages.length===before &&
      one('.call-level[aria-current]').textContent==='main','end the walkthrough without jumping or creating another pin');
  }));

test('walkthrough restores a filtered second page and expires on unpin or reindex',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) { calc(); return 0; }'],
    'calc.c':['void calc(void) {',...Array.from({length:31},(_,i)=>'  count = '+i+';'),'}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=model.functions.find(f=>f.name==='calc');
    const move=line=>receive({type:'projectLocation',uri:fn.uri,line,column:2});
    receive({type:'openProjectStudio',application:'Paging',trusted:true});receive(model);answer();
    move(2);answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>{
      const b=one(s);check(b && !b.disabled,'enabled button '+s);b.click();
    };
    click('.call-saved');
    for (let i=2;i<=31;i++) {move(i);click('.call-pin');}
    move(32);
    const filter=one('.call-filter');
    filter.value='main';
    filter.dispatchEvent(new Event('input'));
    click('.call-more-results');
    const list=one('.call-list');
    list.scrollTop=list.scrollHeight;
    const scroll=list.scrollTop;
    check(scroll>0 && all('.call-diff').length===30,'second page of pins');
    all('.call-diff').at(-1).click();click('.call-diff-hop');click('.call-walk-return');
    click('.call-diff-back');
    check(one('.call-filter').value==='main' && all('.call-diff').length===30 && one('.call-list').scrollTop===scroll &&
      document.activeElement===all('.call-diff').at(-1),'filter, list scroll, page and focus restored together');
    all('.call-diff').at(-1).click();click('.call-diff-hop');
    click('.call-saved');click('.call-pin');click('.call-saved');
    click('.call-walk-return');
    check(one('.call-diff-view') && one('.call-saved').textContent==='Pinned 31','a new pin does not displace the original comparison');
    click('.call-diff-back');
    click('.call-diff');click('.call-diff-hop');click('.call-saved');click('.call-unpin');click('.call-saved');
    check(!one('.call-walk'),'unpinning the comparison ends the walkthrough');
    move(32);click('.call-saved');click('.call-diff');click('.call-diff-hop');
    const stale=one('.call-walk-return');
    receive({type:'projectFlow',status:'loading'});
    receive({...model,revision:21});answer();
    const events=messages.length;
    stale.click();
    check(!one('.call-walk') && !one('.call-diff-view') && messages.length===events,'refresh drops stale navigation');
  }));

test('walk a single chosen path from any caller and recover the unpinned statement, editor and camera',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  if (dirty) commit_config();','  else save_config();','  return 0;','}'],
    'store.c':['void commit_config(void) {','  save_config(); save_config();','}',
      'void save_config(void) {','  int writes = 1;','  ++writes;','  flush();','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    const main=fn('main'),first=main.calls[0],second=fn('commit_config').calls[1],target=fn('save_config');
    receive({type:'openProjectStudio',application:'One path',trusted:true});receive(model);answer();
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>{
      const b=one(s);check(b && !b.disabled,'enabled button '+s);b.click();
    };
    const at=site=>messages.at(-1).op==='reveal' && messages.at(-1).id===site.id;
    const route=()=>all('.call-route-name').map(n=>n.textContent).join('/');
    check(!one('.call-route'),'no empty route picker at a standalone root');
    for (const site of [first,second]) {
      click('.call-down');click('.call-site[data-site="'+site.id+'"]');click('.call-name');answer();
    }
    receive({type:'projectLocation',uri:target.uri,line:6,column:3});
    const scene=page.querySelector('.pan-scene'),port=page.querySelector('.pan-viewport');
    port.dispatchEvent(new WheelEvent('wheel',{deltaX:38,deltaY:27,cancelable:true}));
    port.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-90,cancelable:true}));
    const camera=scene.style.transform,count=messages.length;
    check(one('.call-route').textContent==='Call path 3' && one('.call-saved').textContent==='Pinned 0','three functions, no pins');
    click('.call-route');
    check(route()==='main/commit_config/save_config' && all('.call-route-hop').length===2 &&
      one('.call-route-end[aria-current=step]') && one('.call-route-guard').textContent.includes('dirty'),'one vertical sequence with guards');
    check(all('.call-route-source').map(b=>b.textContent).join('/')==='main.c L2:14/store.c L2:18','line and exact column of the chosen calls');
    for (const width of [315,420,680,920]) {
      path.style.width=width+'px';
      check(path.scrollWidth<=path.clientWidth+1 && one('.call-route-view').scrollWidth<=one('.call-route-view').clientWidth+1,
        'call path fits '+width);
    }
    path.style.width='';
    const stale=one('.call-route-hop');
    stale.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(document.activeElement===one('.call-route') && !one('.call-route-view') && messages.length===count &&
      scene.style.transform===camera,'preview and Escape are local to the panel');
    click('.call-route');
    all('.call-route-hop')[1].click();
    check(at(second) && one('.call-walk-return').textContent.includes('Back to position') && !one('.call-walk-switch'),
      'opening the chosen column starts a single walk');
    port.style.width='680px';
    click('.call-walk-prev');
    check(at(first) && one('.call-walk-prev').disabled && all('.call-level').length===1,'reach the root');
    const siblings=[...scene.querySelectorAll('.flow-step')].filter(n=>n.textContent.includes('_config('));
    const viewport=port.getBoundingClientRect();
    const boxes=siblings.map(n=>n.getBoundingClientRect()).sort((a,b)=>a.left-b.left);
    check(boxes.length===2 && boxes[0].left>=viewport.left && boxes[1].right<=viewport.right &&
      Math.abs((boxes[0].left-viewport.left)-(viewport.right-boxes[1].right))<3,
      'a single walk keeps both arms of the immediate if in a balanced frame');
    port.style.width='';
    click('.call-route');
    check(route()==='main/commit_config/save_config' && one('.call-route-hop[aria-current=step]').dataset.site===String(first.id),
      'root keeps the entire route and marks its invocation');
    stale.click();check(one('.call-route-view') && at(first),'detached controls cannot start a new walk');
    all('.call-route-hop')[1].click();check(at(second),'directly jump forward along the original route');
    click('.call-saved');click('.call-pin');click('.call-unpin');click('.call-saved');
    const restored=()=>{
      click('.call-walk-return');
      check(!one('.call-walk') && !one('.call-diff-view') && one('.call-saved').textContent==='Pinned 0' &&
        one('.call-route').textContent==='Call path 3' && document.activeElement===one('.call-route'),'return to the ordinary unpinned path');
      check(scene.style.transform===camera && page.querySelector('.flow-step[aria-pressed=true]')?.textContent.includes('++writes') &&
        messages.at(-1).op==='flowLocation' && messages.at(-1).id===target.id && graphs[target.id].nodes[messages.at(-1).step].line===6,
        'restore exact statement, camera and native source');
    };
    restored();
    click('.call-parent');check(at(second),'up one level also starts a walk');
    click('.call-link');check(at(first),'breadcrumb line label walks to the selected earlier invocation');
    click('.call-walk-next');check(at(second),'step forward along retained suffix');restored();
    click('.call-level');check(at(first),'start directly at the first caller');
    click('.call-walk-close');
    check(!one('.call-walk') && !one('.call-route') && at(first),'close leaves the current function in place');
    click('.call-down');click('.call-site[data-site="'+first.id+'"]');click('.call-name');click('.call-parent');
    check(one('.call-walk'),'a second upstream inspection starts independently');
    click('.call-down');
    one('.call-site[data-site="'+main.calls[1].id+'"]').closest('.call-group').querySelector('.call-name').click();
    check(!one('.call-walk'),'choosing another downstream route replaces the temporary walk');
    click('.call-route');
    check(route()==='main/save_config' && one('.call-route-hop').dataset.site===String(main.calls[1].id),'no stale call in the route list');
  }));

test('a collapsed path opens at its start, keeps the inspected caller in view and drops invalidated controls',browser_required,t=>{
  const chain=Array.from({length:30},(_,i)=>'stage_'+i);
  const lines=['int main(void) { stage_0(); return 0; }',
    ...chain.map((name,i)=>'void '+name+'(void) { '+(chain[i+1] || 'finish')+'(); }'),
    'void finish(void) { flush(); }'];
  return runStudio(t,application({'main.c':lines}),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Thirty calls',trusted:true});receive(model);answer();
    const fn=name=>model.functions.find(f=>f.name===name);
    const finish=fn('finish'),middle=fn('stage_22').calls[0];
    receive({type:'projectLocation',uri:finish.uri,line:finish.line,column:7});answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s),click=s=>one(s).click();
    check(one('.call-more') && one('.call-route').textContent==='Call path 32','long trail has a single compact path picker');
    const before=messages.length;
    click('.call-route');
    const panel=()=>one('.call-route-view');
    const inside=el=>{
      const rect=el.getBoundingClientRect(),box=panel().getBoundingClientRect();
      return rect.top>=box.top && rect.bottom<=box.bottom;
    };
    check(all('.call-route-hop').length===31 && inside(one('.call-route-hop')) && messages.length===before,
      'the first caller is visible immediately without fetching intermediate graphs');
    const step=()=>one('.call-route-hop[data-site="'+middle.id+'"]');
    const field=one('.call-route-find input'),count=()=>one('.call-route-count').textContent;
    const filter=value=>{field.value=value;field.dispatchEvent(new Event('input'));};
    const key=(key,shiftKey=false)=>field.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true}));
    const match=()=>one('.call-route-match');
    const kept=step(),entry=one('.call-route-hop');
    filter('#24 stage_22 MAIN.c L24:'+(middle.column+1));
    check(match()===kept && inside(kept) && count()==='1 / 1' &&
      kept.getBoundingClientRect().top>=field.getBoundingClientRect().bottom,'match one exact layer and column below the search bar');
    filter('stage_22 L2');
    check(!match() && count()==='0 / 0','L2 does not match L24');
    filter('stage_2');
    key('ArrowDown');check(count()==='2 / 11','find next caller');
    key('Enter',true);key('ArrowUp');
    check(count()==='11 / 11' && match().textContent.includes('stage_29'),'previous wraps to the last match');
    one('.call-route-next').click();key('Enter');
    check(count()==='2 / 11','mouse and keyboard share the same cursor');
    filter('#32');
    check(match()===one('.call-route-end') && inside(match()),'locate the target without jumping into the editor');
    key('Escape');
    check(!match() && field.value==='' && panel().scrollTop===0 && entry===one('.call-route-hop') &&
      kept===step() && all('.call-route-hop').length===31 && messages.length===before,'restore unfiltered context without remounting');
    const walkKey=field=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
    filter('#32');walkKey(field);
    check(messages.length===before && match()===one('.call-route-end'),'the target has no outgoing call to inspect');
    filter('stage_2');key('ArrowDown');key('ArrowDown');key('ArrowDown');
    check(match()===kept,'multiple matches include this exact middle call');
    walkKey(field);answer();
    check(one('.call-level[aria-current]').textContent==='stage_22' && one('.call-walk-count').textContent==='Call 24/31',
      'jump to the exact collapsed middle level');
    const rank=()=>one('.call-walk-rank');
    check(rank().textContent==='Match 4/11' && rank().title==='stage_2','walk offers the same matching calls');
    const earlier=one('.call-walk-match-prev');
    const requests=()=>messages.filter(message=>message.op==='controlFlow');
    const reads=requests().length;
    const walk=one('.call-walk');
    const visible=selector=>all(selector).filter(el=>el.getClientRects().length);
    path.style.width='345px';
    const pair=visible('.call-level');
    check(pair.map(el=>el.textContent).join('/')==='stage_21/stage_22' &&
      pair[0].offsetTop===pair[1].offsetTop && visible('.call-link').length===1 &&
      one('.call-ancestors').textContent==='… 22','narrow walk keeps one exact source and its destination on one line');
    click('.call-ancestors');
    check(visible('.call-level').length===24 && document.activeElement===one('.call-less'),'inspect all upstream levels');
    one('.call-less').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(document.activeElement===one('.call-ancestors') && visible('.call-level').length===2 &&
      walk===one('.call-walk') && requests().length===reads,'collapse restores focus without disturbing the walk');
    path.style.width='';
    click('.call-walk-match-prev');answer();
    click('.call-walk-match-prev');answer();
    check(rank().textContent==='Match 2/11' && one('.call-walk-match-prev').title.includes('stage_2 → stage_3'),
      'the next jump previews the destination with its original caller');
    click('.call-walk-match-prev');answer();
    check(one('.call-walk-match-prev').disabled && !one('.call-walk-prev').disabled &&
      one('.call-level[aria-current]').textContent==='stage_2' && requests().length===reads+3,
      'skip straight to the first matching call without opening intervening functions');
    earlier.click();
    check(rank().textContent==='Match 1/11','detached controls cannot repeat navigation');
    click('.call-walk-next');answer();
    check(rank().textContent==='Match –/11' && one('.call-walk-match-prev').title.includes('stage_2 → stage_3') &&
      one('.call-walk-match-next').title.includes('stage_20 → stage_21'),'single steps keep the two exact matching neighbours');
    click('.call-route');
    check(one('.call-route-find input').value==='stage_2' && !match() && count()==='– / 11',
      'reopening between matches keeps the filter without marking a false hit');
    one('.call-route-prev').click();
    check(count()==='1 / 11','previous includes the closest match');
    click('.call-route');click('.call-route');
    one('.call-route-next').click();
    check(count()==='2 / 11','next includes the closest match');
    one('.call-route-hop').click();answer();
    check(rank().textContent==='Match –/11' && one('.call-walk-match-prev').disabled &&
      one('.call-walk-match-next').title.includes('stage_2 → stage_3'),'selecting an earlier nonhit keeps forward navigation');
    const resumedReads=requests().length;
    for(let i=0;i<4;i++){click('.call-walk-match-next');answer();}
    check(rank().textContent==='Match 4/11' && requests().length===resumedReads,'reuse cached graphs in reverse');
    click('.call-route');
    check(inside(step()) && step().getAttribute('aria-current')==='step' && panel().scrollTop>0,
      'reopening a long route reveals the walked call');
    const resumed=one('.call-route-find input');
    check(match()===step() && resumed.value==='stage_2' && count()==='4 / 11',
      'reopening the walked match restores its query and occurrence number');
    one('.call-route-next').click();
    match().click();answer();click('.call-route');
    check(match()===one('.call-route-hop[aria-current]') && count()==='5 / 11',
      'mouse activation follows the updated match in the same walk');
    one('.call-route-prev').click();match().click();answer();click('.call-route');
    check(match()===step() && count()==='4 / 11','return to the original matching call');
    one('.call-route-find input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    click('.call-route');click('.call-route');
    check(!match() && !one('.call-route-find input').value && inside(step()),'clearing the search stays cleared');
    const filterAll=one('.call-route-find input');
    filterAll.value='main.c';filterAll.dispatchEvent(new Event('input'));
    match().click();answer();
    check(rank().textContent==='Match 1/31','the target with no outgoing call is excluded from walk matches');
    const initialReads=requests().length;
    const picker=()=>one('.call-hit-picker');
    const hits=()=>all('.call-hit');
    check(!picker(),'no list of matches until the rank is opened');
    rank().focus();rank().click();
    const lastHit=hits().at(-1);
    check(picker().open && hits().length===31 && document.activeElement===hits()[0] &&
      lastHit.textContent.includes('#31stage_29 → finish') && lastHit.title.includes('main.c · L31:'),
      'each matching call carries its original level, both endpoints and an exact position');
    hits()[0].dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));
    check(document.activeElement===lastHit,'keyboard navigation reaches the last call');
    lastHit.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    lastHit.click();
    check(!picker().open && requests().length===initialReads && document.activeElement===rank(),
      'dismissal returns focus and ignores hidden choices without opening a graph');
    rank().click();
    check(hits().at(-1)===lastHit,'reuse the current walk choices');
    lastHit.click();answer();
    check(rank().textContent==='Match 31/31' && one('.call-walk-next').disabled &&
      requests().length===initialReads+1,'direct jump reads just the selected function');
    rank().click();hits()[0].click();answer();
    check(rank().textContent==='Match 1/31','return directly to the first matching call');
    click('.call-route');
    const stale=step();
    receive({type:'projectFlow',status:'loading'});
    middle.compileState='inactive';
    receive({...model,revision:31});answer();
    const now=messages.length;
    stale.click();
    check(messages.length===now && !one('.call-walk') && !one('.call-route-view'),'a stale control cannot revisit the old call');
  });
});

test('entry map joins precise shared calls only and walks the suffix without inventing a caller',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','  IRQ_CONNECT(18, 2, key_isr, NULL, 0);','  shared_save();','  return 0;','}',
      'void key_isr(void) {','  save_config(); save_config();','}'],
    'work.c':['void save_work_fn(struct k_work *work) {','  if (dirty) shared_save();','}',
      'K_WORK_DEFINE(save_work, save_work_fn);'],
    'storage.c':['void shared_save(void) {','  commit_config();','}','void commit_config(void) {','  save_config();','}',
      'void save_config(void) {','  int writes = 0;','  ++writes;','}']
  }),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    const target=fn('save_config'),work=fn('save_work_fn'),shared=fn('shared_save'),irq=fn('key_isr');
    receive({type:'openProjectStudio',application:'Entry map',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:target.uri,line:9,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path'),page=path.parentNode;
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s);
    const click=s=>{
      const b=one(s);check(b && !b.disabled,'enabled button '+s);b.click();
    };
    const trail=()=>all('.call-level').map(n=>model.functions.find(f=>String(f.id)===n.dataset.fn).name).join('/');
    const open=()=>{click('.call-up');click('.call-origins');click('.call-origin-map');};
    const port=page.querySelector('.pan-viewport'),scene=page.querySelector('.pan-scene');
    page.querySelector('.diagram-pane-toggle').click();
    port.dispatchEvent(new WheelEvent('wheel',{deltaX:47,deltaY:32,cancelable:true}));
    const selected=scene.querySelector('.flow-step[aria-pressed=true]'),height=port.clientHeight;
    const view=scene.style.transform,before=messages.length;
    click('.call-up');click('.call-origins');
    const docked=scene.style.transform;
    check(!one('.call-map-view') && all('.call-origin').length===3,'map is opt-in for multiple bound entries');
    click('.call-origin-map');
    // A short split with a tall drawer would previously evict the entire
    // scene. Drive the camera's resize paint synchronously at the same scale.
    port.style.maxHeight=Math.floor(height*.55)+'px';
    port.dispatchEvent(new WheelEvent('wheel',{cancelable:true}));
    const reused=port.clientHeight<height*2/3 && selected.isConnected;
    port.dispatchEvent(new WheelEvent('wheel',{deltaY:height*3,cancelable:true}));
    const evicted=!selected.isConnected;
    port.dispatchEvent(new WheelEvent('wheel',{deltaY:-height*3,cancelable:true}));
    port.style.maxHeight='';
    page.querySelector('.diagram-pane-toggle').click();
    check(reused,'a covered canvas keeps its selected node while shrinking');
    check(evicted && scene.querySelector('.flow-step[aria-pressed=true]'),'panning beyond the buffer still refreshes the scene');
    const entries=all('.call-map-entry'),rows=all('.call-map-row');
    check(entries.length===2 && one('.call-map-entry .work-tag') && one('.call-map-choice').textContent.includes('IRQ 18'),
      'work item is its own entry, a choice on another branch stays unmerged');
    check(rows.length===5 && rows.slice(-3).map(row=>row.dataset.fn).join('/')===[shared,fn('commit_config'),target].map(f=>f.id).join('/') &&
      one('.call-map-count').textContent==='2 entries' && all('.call-map-site').length===4,'two entries converge on the same two calls');
    const worker=one('.call-map-entry[data-fn="'+work.id+'"]');
    worker.focus();
    const background=el=>getComputedStyle(el).backgroundColor;
    check(background(worker.closest('.call-map-row'))===background(rows.at(-2)) &&
      background(entries.find(e=>e!==worker).closest('.call-map-row'))!==background(rows.at(-2)),
      'keyboard focus highlights the connected chain, excluding sibling callers');
    check(one('.call-map-site[data-site="'+work.calls[0].id+'"]').title.includes('dirty'),'guard carried on exact source link');
    check(one('.call-map-view').scrollWidth<=one('.call-map-view').clientWidth+1,'fits the split');
    const stale=one('.call-map-site');
    click('.call-map-choice');
    check(all('.call-branch').length===2 && all('.call-branch')[1].textContent.includes('L7:18'),'same-line IRQ positions stay distinct');
    click('.call-previous');stale.click();
    check(one('.call-map-view') && messages.length===before && docked===scene.style.transform,'back preserves preview and ignores stale clicks');
    click('.call-origin-map');
    check(all('.call-origin').length===3 && one('.call-compare'),'list and comparisons still available');
    click('.call-origin-map');click('.call-map-entry[data-fn="'+work.id+'"]');
    check(trail()==='save_work_fn/shared_save/commit_config/save_config' && messages.length===before &&
      view===scene.style.transform,'adopt a route without moving the camera or source');
    open();
    check(one('.call-map-entry[aria-pressed=true]').dataset.fn===String(work.id),'chosen route is marked when reopening');
    const mapCamera=scene.style.transform;
    click('.call-map-site[data-site="'+shared.calls[0].id+'"]');
    check(messages.at(-1).op==='reveal' && messages.at(-1).id===shared.calls[0].id,'jump to source of the shared call');
    answer();
    check(trail()==='shared_save' && one('.call-walk-count').textContent==='Call 1/2','walk retains just the certain suffix');
    click('.call-walk-return');
    check(trail()==='save_work_fn/shared_save/commit_config/save_config' && scene.style.transform===mapCamera &&
      page.querySelector('.flow-step[aria-pressed=true]').textContent.includes('++writes'),'return to the chosen path, statement and map camera');
    check(one('.call-map-view') && document.activeElement.dataset.site===String(shared.calls[0].id),
      'restore the entry map at the exact source link');
    click('.call-up');
    check(scene.style.transform===view,'closing the map restores the undocked camera');
    open();click('.call-map-choice');all('.call-branch')[1].click();click('.call-parent');
    check(messages.at(-1).id===irq.calls[1].id,'manual choice adopts exact second IRQ call');
  }));

function entryMapFiles(count) {
  const readers=Array.from({length:count},(_,i)=>'reader_'+i);
  return {
    'main.c':['int main(void) { checkpoint(); return 0; }'],
    'worker.c':readers.flatMap((name,i)=>['void '+name+'(void) { '+(i===25?'phase0':'checkpoint')+'(); }',
      'K_THREAD_DEFINE(thread_'+i+', 1024, '+name+', 0, 0, 0, 5, 0, 0);']),
    'helpers.c':[...Array.from({length:7},(_,i)=>'void phase'+i+'(void) { '+(i===6?'checkpoint':'phase'+(i+1))+'(); }')],
    'storage.c':['void checkpoint(void) {','  flush();','}']
  };
}

test('entry map seeks by page without rebuilding intermediate trees',browser_required,t=>{
  const files=entryMapFiles(78);
  return runStudio(t,application(files),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    receive({type:'openProjectStudio',application:'Paging entries',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:fn('checkpoint').uri,line:2,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s),click=s=>one(s).click();
    const search=query=>{
      const input=one('.call-filter');
      input.value=query;
      input.dispatchEvent(new Event('input'));
    };
    const start=messages.length;
    click('.call-up');click('.call-origins');click('.call-origin-map');
    const seek=one('.call-map-seek'),first=one('.call-map-entry');
    check(seek.min==='1' && seek.max==='4' && seek.value==='1','slider covers four pages');
    seek.value=3;
    seek.dispatchEvent(new Event('input'));
    seek.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(seek.value==='1' && first===one('.call-map-entry') && one('.call-map-preview').hidden,'Escape cancels the preview');
    for (const page of [2,3,4]) {
      seek.value=page;
      seek.dispatchEvent(new Event('input'));
      check(first===one('.call-map-entry') && !one('.call-map-preview').hidden,'preview keeps the current page mounted');
    }
    check(seek.getAttribute('aria-valuetext').startsWith('73–79 / 79 · thread_72 → reader_72'),'range and entry labels');
    seek.dispatchEvent(new Event('change'));
    check(all('.call-map-entry').length===7 && one('.call-map-seek')===document.activeElement &&
      one('.call-map-preview').hidden,'commit mounts just the requested page and keeps focus');
    seek.value=2;
    seek.dispatchEvent(new Event('change'));
    check(one('.call-map-seek').value==='4','a stale slider cannot move the page');
    search('reader_1');
    check(!one('.call-map-seek') && all('.call-map-entry').length===11 && messages.length===start,
      'narrowing resets the page and removes the slider locally');
  });
});

test('entry map pages bound entries before drawing and unfolds long private runs on demand',browser_required,t=>{
  const files=entryMapFiles(26);
  return runStudio(t,application(files),({model,graphs})=>{
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    const fn=name=>model.functions.find(f=>f.name===name);
    receive({type:'openProjectStudio',application:'Paging entries',trusted:true});receive(model);answer();
    receive({type:'projectLocation',uri:fn('checkpoint').uri,line:2,column:3});answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    const all=s=>[...path.querySelectorAll(s)],one=s=>path.querySelector(s),click=s=>one(s).click();
    const search=query=>{
      const input=one('.call-filter');
      input.value=query;
      input.dispatchEvent(new Event('input'));
    };
    const start=messages.length;
    click('.call-up');click('.call-origins');click('.call-origin-map');
    check(all('.call-map-entry').length===24 && !one('.call-map-fold') && one('.call-map-count').textContent==='24 entries' &&
      one('.call-map-pages').textContent.includes('1–24 / 27'),'one page only, visible join count and page range');
    click('.call-map-turn:enabled');
    check(all('.call-map-entry').length===3 && one('.call-map-count').textContent==='3 entries' &&
      one('.call-map-fold').textContent==='Show 6 calls','long private chain starts collapsed with last caller still visible');
    const visit=()=>{
      const trigger=one('.call-map-site[data-site="'+fn('phase4').calls[0].id+'"]');
      trigger.scrollIntoView({block:'center'});
      trigger.click();answer();
      check(one('.call-walk-return').textContent.includes('Back to entry map'),'return destination is explicit');
      click('.call-walk-return');answer();
      const focused=document.activeElement;
      check(!trigger.isConnected && focused!==trigger && focused.dataset.site===trigger.dataset.site &&
        focused.matches('.call-map-site') && one('.call-map-fold[aria-expanded=true]'),'fresh controls preserve the expanded link and focus');
      const box=focused.getBoundingClientRect(),area=one('.call-map-view').getBoundingClientRect();
      check(box.top>=area.top && box.bottom<=area.bottom+1,'the original link is visible');
    };
    click('.call-map-fold');
    const upstream=one('.call-map-entry');
    const junction=one('.call-map-count');
    junction.click();
    check(!upstream.isConnected && one('.call-map-target') && !one('.call-map-site') &&
      junction.getAttribute('aria-expanded')==='false' && document.activeElement===junction,'fold only upstream callers');
    upstream.click();
    check(messages.length===start && junction.isConnected,'a parked caller cannot move the chart');
    junction.click();
    check(upstream.isConnected && one('.call-map-fold[aria-expanded=true]'),'restore the same mounted calls');
    junction.click();
    click('.call-map-turn:enabled');click('.call-map-turn:enabled');
    check(one('.call-map-count[aria-expanded=false]') && !one('.call-map-entry'),'keep junction state on this page');
    click('.call-map-count');
    const staleHop=one('.call-map-site[data-site="'+fn('phase4').calls[0].id+'"]');
    check(one('.call-map-fold[aria-expanded=true]').textContent==='Collapse 6 calls','one button toggles the chain');
    click('.call-map-turn:enabled');click('.call-map-turn:enabled');
    check(!staleHop.isConnected && one('.call-map-fold[aria-expanded=true]'),'paging keeps open chains but not detached controls');
    staleHop.click();
    check(!one('.call-walk') && messages.length===start,'stale hop cannot select a route');
    const fold=one('.call-map-fold');
    fold.click();
    check(fold.getAttribute('aria-expanded')==='false' && document.activeElement===fold &&
      !one('.call-map-site[data-site="'+fn('phase4').calls[0].id+'"]'),'collapse in place and retain keyboard focus');
    search('thread_25');search('');click('.call-map-turn:enabled');
    check(one('.call-map-fold[aria-expanded=false]'),'revisit the collapsed page after filtering');
    click('.call-map-fold');
    const moveToEnd=()=>{
      const list=one('.call-entries');
      list.scrollTop=list.scrollHeight;
      return list.scrollTop;
    };
    const mapTop=moveToEnd();
    click('.call-origin-map');click('.call-more-results');
    const listTop=moveToEnd();
    click('.call-origin-map');
    check(one('.call-map-pages').textContent.includes('25–27') && one('.call-map-fold[aria-expanded=true]') &&
      one('.call-map-view').scrollTop===mapTop,'return to the same page, scroll offset and open chain');
    click('.call-origin-map');
    check(all('.call-origin').length===27 && one('.call-entries').scrollTop===listTop,'keep list batch and independent scroll');
    search('thread_25');
    click('.call-origin-map');
    check(!one('.call-map-pages') && all('.call-map-entry').length===1,'a changed list query starts a new map');
    search('');click('.call-map-turn:enabled');click('.call-map-fold');visit();
    check(one('.call-map-pages').textContent.includes('25–27 / 27'),'reopen the second page of the unfiltered map');
    const returned=messages.length;
    search('no such reader');
    check(one('.call-empty') && !one('.call-map-turn'),'no stale fork or pages');
    search('thread_25');
    check(all('.call-map-entry').length===1 && !one('.call-map-count') && all('.call-map-row').length===2,
      'filter reaches entries outside page one');
    click('.call-origin-map');
    check(all('.call-origin').length===1 && one('.call-filter').value==='thread_25','list retains the map filter');
    click('.call-origin-map');click('.call-map-fold');
    check(all('.call-map-row').length===9 && all('.call-map-site').every((site,i)=>
      site.dataset.site===String(fn(i?'phase'+(i-1):'reader_25').calls[0].id)) &&
      document.activeElement===all('.call-map-site')[1],'all hidden calls revealed in order, focus on the first new call');
    check(messages.length===returned && returned>start,'pagination, search and expand are local');
    visit();
    check(one('.call-filter').value==='thread_25' && all('.call-map-row').length===9,'restore query and only the filtered branch');
    const beforeFind=messages.length;
    search('phase');
    const step=()=>all('.call-map-step')[1].click();
    const active=()=>one('.call-map-hit[aria-current=location]');
    const key=(node,key,shiftKey=false)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
    search('reader_');
    const input=one('.call-filter');
    key(input,'ArrowUp');
    check(one('.call-map-index').textContent==='24 / 24' && one('.call-map-position').textContent.includes('1/2'),
      'start at the last hit on this page');
    step();
    check(active()===one('.call-map-hit') && one('.call-map-index').textContent==='1 / 2' &&
      one('.call-map-position').textContent.includes('2/2') && input.isConnected,'forward across pages');
    key(input,'F3',true);
    check(one('.call-map-index').textContent==='24 / 24','back to last hit on previous page');
    key(input,'Enter');
    key(document.activeElement,'F3');
    check(document.activeElement===active().querySelector('.call-map-site') && one('.call-map-index').textContent==='1 / 2',
      'focus follows keyboard navigation across page boundaries');
    step();step();
    check(one('.call-map-index').textContent==='1 / 24','wrap from last page to first');
    click('.call-map-step');
    check(one('.call-map-index').textContent==='2 / 2','wrap from first page to last without using an old cursor');
    click('.call-map-count');
    check(one('.call-map-index').textContent.endsWith('/ 1') && !one('.call-map-entry'),'one reachable group for hidden hits');
    click('.call-map-index');
    check(document.activeElement===one('.call-map-count'),'jump to the collapsed matching group');
    click('.call-map-count');
    check(one('.call-map-index').textContent==='1 / 2','unfolding restores the represented match');
    search('phase');
    check(one('.call-map-position').hidden && messages.length===beforeFind,'single page hides page number, editor untouched');
    step();
    check(active().dataset.fn===String(fn('phase0').id) && one('.call-map-index').textContent==='1 / 7','first hit in this page');
    const beforeStep=one('.call-map-site');
    key(one('.call-filter'),'F3',true);
    check(active().dataset.fn===String(fn('phase6').id) && one('.call-map-index').textContent==='7 / 7','wrap to last match');
    key(one('.call-filter'),'Enter');
    check(document.activeElement===active().querySelector('.call-map-site'),'enter focuses the current source link without opening it');
    key(document.activeElement,'F3');
    check(active().dataset.fn===String(fn('phase0').id) && beforeStep.isConnected,'navigate without rebuilding the tree');
    click('.call-map-fold');
    check(one('.call-map-index').textContent==='1 / 1','collapsed match represented once');
    click('.call-map-index');
    check(document.activeElement===one('.call-map-fold'),'focus the collapsed group to reopen it');
    search('unknown');
    check(one('.call-map-find').hidden && !active() && messages.length===beforeFind,'discard old matches without moving editor');
    search('phase4 helpers.c');
    check(one('.call-map-fold[aria-expanded=true]') && one('.call-map-hit .call-map-name').textContent==='phase4' &&
      all('.call-map-entry').length===1,'find an invisible call and expose only its matching route');
    click('.call-map-fold');
    check(one('.call-map-fold[aria-expanded=false]').textContent.includes('phase4'),'folded match is still identified');
    click('.call-origin-map');
    check(all('.call-origin').length===1 && one('.call-via').textContent==='via phase4','list shows the same route and reason');
    click('.call-origin-map');
    check(one('.call-map-fold[aria-expanded=false]'),'keep a manually collapsed matching chain');
    click('.call-map-fold');
    visit();
    check(one('.call-filter').value==='phase4 helpers.c' && one('.call-map-hit .call-map-site')===document.activeElement,
      'return to the exact filtered hit');
    const stale=one('.call-map-site');
    receive({type:'projectFlow',status:'loading'});receive({...model,revision:55});answer();
    const count=messages.length;
    stale.click();
    check(!one('.call-map-view') && !one('.call-walk') && messages.length===count,'a detached map cannot jump after refresh');
  });
});

test('entry map respects build conditions when a shorter call is compiled out',browser_required,t=>
  runStudio(t,application({
    'main.c':['int main(void) {','#if FAST','  paint();','#else','  render();','#endif','  return 0;','}'],
    'display.c':['void tick(void) { render(); }','K_THREAD_DEFINE(display, 1024, tick, 0, 0, 0, 5, 0, 0);',
      'void render(void) {','#ifdef OPTIONAL','  paint();','#endif','}'],
    'output.c':['void paint(void) { flush(); }']
  },{macros:new Map([['FAST','0']])}),({model,graphs})=>{
    const receive=data=>dispatchEvent(new MessageEvent('message',{data}));
    const answer=()=>{
      const req=messages.findLast(m=>m.op==='controlFlow');
      receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
    };
    receive({type:'openProjectStudio',application:'Build evidence',trusted:true});receive(model);answer();
    const fn=name=>model.functions.find(f=>f.name===name),paint=fn('paint');
    receive({type:'projectLocation',uri:paint.uri,line:paint.line,column:paint.column});answer();
    const path=document.querySelector('.pan-path .pan-call-path');
    for (const key of ['up','origins','origin-map']) path.querySelector('.call-'+key).click();
    const main=path.querySelector('.call-map-row[data-fn="'+fn('main').id+'"]');
    if (!main.querySelector('.call-map-site').textContent.includes('L5:3') ||
      path.querySelector('.call-map-site[data-site="'+fn('main').calls[0].id+'"]')) throw Error('inactive shortcut');
    if (path.querySelectorAll('.call-map-entry .call-warning').length!==2 ||
      !path.querySelector('.call-map-row[data-fn="'+fn('render').id+'"] .call-warning')) throw Error('uncertain shared segment');
  }));
