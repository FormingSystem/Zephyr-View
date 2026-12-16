'use strict';

const {test}=require('node:test');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function sources(extra={}) {
  const uri=path=>({scheme:'file',path,toString:()=>'file://'+path,with:({path})=>uri(path)});
  const files=Object.entries({
    'main.c':['int main(int x) {','  if (x) {','    inc();','  } else {','    x--;','  }',
      '  while (x) {','    x--;','  }','  return x;','}'],
    'inc.c':['void inc(void) {','  record();','}'],
    'routes.c':['int routes(int x) {','  switch (x) {',
      ...Array.from({length:37},(_,i)=>'  case '+i+': return '+(100+i)+';'),'  default: return -1;','  }','}'],
    'switch.c':['int pick(int x) {','  switch (x) {','  case 1: return 7;','  default: return 0;','  }','}'],
    'macro.c':['int config(int x) {','#if FEATURE','  x = 9;','#else','  x++;','#endif','  return x;','}'],
    'returns.c':['int many(int x) {','  if (x==1) return 1;','  if (x==2) return 2;','  if (x==3) return 3;',
      '  if (x==4) return 4;','  return 0;','}'],
    'forever.c':['int forever(int x) {','  if (x) {','    while (1) {}','    return 123;','  }','  return 45;','}'],
    ...extra
  }).map(([path,lines])=>{
    const text=lines.join('\n');
    return {uri:uri('/app/'+path),path,text,graph:inspect_buffer(path,text).graph,applicationRoot:true,inBuild:true};
  });
  const {locations,...model}=build_project_flow(files),graphs={};
  for (const fn of model.functions) {
    const {file,row}=locations.get(fn.id);
    graphs[fn.id]=function_flow(file.text,row,{macros:new Map([['FEATURE','0']])});
  }
  return {model:{...model,status:'ready',revision:9,files:model.files},graphs};
}

test('flow and UML checks locate specific exits and expose compiler errors without a graph',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation',
    'flowRoutePalette','project_inline_flow','project_panorama','project_function_graph','project_flow_checks','project_flow','source_uml_model','source_uml_view'],
    styles:['project_panorama','project_studio','project_flow','project_diagram'],input:sources({
      'probe.cpp':['int probe(bool ok) {','  if (ok) return 7;','}']
    }),exercise:({model,graphs})=>{
      const check=(x,why)=>{if (!x) throw Error(why);},t=(_zh,en)=>en,events=[];
      const view=ZephyrProjectFlow.mount({t,send:(op,args)=>events.push({op,...args})});
      document.body.append(view.root);view.set_mode('flow');view.update(model);
      const fn=model.functions.find(f=>f.name==='probe');view.choose(fn.id);
      const req=events.findLast(e=>e.op==='controlFlow' && e.id===fn.id);
      const graph=graphs[fn.id];graph.syntax={status:'checked',language:'c++',standard:'c++17',compiler:'g++'};
      view.receive_control({...req,graph});
      const uml=ZephyrSourceUmlView.mount({t,overview:view,history:{visit(){}},activate(){},onKind(){},locate(){}});
      document.body.append(uml.root);uml.sync();
      for (const canvas of [view.control,uml.canvas()]) {
        const {toggle,panel}=canvas.checks;toggle.click();
        check(!panel.hidden && panel.textContent.includes('c++17'),'visible dialect');
        const rows=[...panel.querySelectorAll('.pan-check-row')];
        check(rows.some(r=>r.textContent.includes('Return expression') && r.textContent.includes('L2')),'early return');
        rows.find(r=>r.textContent.includes('without returning a value')).click();
        const event=events.at(-1);
        check(event.op==='flowLocation' && event.id===fn.id && graph.nodes[event.step].line===3,'verified closing brace');
      }
      const syntax={status:'errors',language:'c++',diagnostics:[{file:'probe.cpp',line:2,level:'error',local:true,message:'expected expression'}]};
      view.receive_control({...req,graph:{issue:'compiler',syntax}});uml.sync();
      for (const canvas of [view.control,uml.canvas()]) {
        const panel=canvas.checks.panel;
        check(!canvas.data && !panel.hidden && panel.textContent.includes('expected expression'),'compiler failure displayed');
        panel.querySelector('.pan-check-diagnostic').click();
        check(events.at(-1).id===fn.id && events.at(-1).step==='syntax:0','compiler source link');
      }
    }}));

test('bare returns end their own branches, link exact source lines and resume the specific expanded caller',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation',
    'flowRoutePalette','project_inline_flow','project_panorama','project_function_graph','project_flow','source_uml_model','source_uml_view'],
    styles:['project_panorama','project_studio','project_flow','project_diagram'],input:sources({
      'main.c':['int main(int x) {','  stop(x);','  stop(x);','  return x;','}'],
      'stop.c':['void stop(int x) {','#if FEATURE','  return;','#endif','  if (x) return /* done */;','  return;','  return;','}',
        'void partial(int x) {','  if (x) return;','  record();','}']
    }),exercise:({model,graphs})=>{
      const check=(x,why)=>{if (!x) throw Error(why);},t=(_zh,en)=>en,events=[];
      const view=ZephyrProjectFlow.mount({t,send:(op,args)=>events.push({op,...args})});
      document.body.append(view.root);view.set_mode('flow');view.update(model);
      const page=view.control,fn=name=>model.functions.find(f=>f.name===name);
      const open=owner=>{view.choose(owner.id);const req=events.findLast(e=>e.op==='controlFlow' && e.id===owner.id);
        view.receive_control({...req,graph:graphs[owner.id]});};
      const back=page.root.querySelector('.pan-step-previous'),next=page.root.querySelector('.pan-step-next');
      const step=(canvas,line)=>[...canvas.data.nodes.values()].find(n=>n.row.line===line && n.bareReturn);
      const stop=fn('stop'),main=fn('main'),partial=fn('partial');open(stop);
      for (const canvas of [page,(()=>{
        const uml=ZephyrSourceUmlView.mount({t,overview:view,history:{visit(){}},activate(){},onKind(){},locate(){}});
        document.body.append(uml.root);uml.sync();return uml.canvas();
      })()]) {
        check(canvas.data.entry===graphs[stop.id].entry,'the projected model retains the source entry for UML navigation');
        check(![...canvas.data.nodes.values()].some(n=>n.kind==='end'),'no unconnected closing-brace exit');
        for (const line of [3,5,6,7]) {
          const n=step(canvas,line);check(n,'source return on '+line);canvas.select(n.key,true);
          const card=canvas.cards.get(n.key);
          check(card?.classList.contains('function-final') && card.textContent.includes('Function exit') && card.textContent.includes('L'+line+':'),'terminal at '+line);
          check(canvas.root.querySelector('.pan-step-next').disabled,'stop on the return itself');
          check(canvas.info.querySelectorAll('.pan-link').length>=4,'all exits stay navigable');
          const here=canvas.info.querySelector('.relation-recent');
          check(here?.textContent.includes('Current exit') && here.textContent.includes('L'+line+':'),
            'the active bare return is distinguished from other exits');
          canvas.info.querySelector('.pan-selection button').click();
          check(events.at(-1).id===stop.id && events.at(-1).step===n.row.step,'source location on '+line);
        }
        check(step(canvas,3).compileState==='inactive' && step(canvas,7).unreachable,'keep excluded and unreachable finals distinct');
      }
      open(partial);
      const exit=[...page.data.nodes.values()].find(n=>n.kind==='end');
      page.select(exit.key);
      check(exit.exitRoutes.length===2 && exit.exitRoutes.some(e=>e.label==='return'),'fallthrough and early exit retain both sources');
      open(main);
      const calls=main.calls.filter(site=>site.name==='stop');
      for (const site of calls) {
        page.camera.fit();
        const tool=[...page.scene.querySelectorAll('.pan-disclosure')].find(b=>b.dataset.key===JSON.stringify([site.id]));
        tool.click();
        const req=events.findLast(e=>e.op==='controlFlow' && e.id===stop.id);
        view.receive_control({...req,graph:graphs[stop.id]});
      }
      const inside=(line,site)=>[...page.data.nodes.values()].find(n=>n.bareReturn && n.row.line===line && n.row.inlinePath[0]===site.id);
      for (const [i,site] of calls.entries()) for (const line of [5,6]) {
        const n=inside(line,site);page.select(n.key);
        next.click();const caller=page.data.nodes.get(page.selected);
        check(caller.ownerId===main.id && caller.row.line===3+i,'resume the right caller');
        back.click();check(page.selected===n.key,'return to the exact branch and call instance');
      }
      for (const line of [3,7]) {
        page.select(inside(line,calls[0]).key);check(next.disabled,'dead callee return never resumes');
      }
    }}));

test('flow reader follows the chosen path, inline call instances, source locations and UML activity',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation',
    'flowRoutePalette','project_inline_flow','project_panorama','project_function_graph','project_flow','source_uml_model','source_uml_view'],
    styles:['project_panorama','project_flow','project_diagram'],input:sources({
      'path.c':['int route(int x) {','  if (x) {',...Array.from({length:24},(_,i)=>'    x += '+(i+1)+';'),'  }','  return x;','}'],
      'check.c':['void check(int x) {','  x++;','  x++;','  if (x) return;','}']
    }),exercise:({model,graphs})=>{
      const check=(value,why)=>{if (!value) throw Error(why);};
      const t=(zh,en)=>en,events=[],send=(op,payload)=>events.push({op,...payload});
      const view=ZephyrProjectFlow.mount({t,send});
      document.body.append(view.root);
      const canvas=view.control;
      view.set_mode('flow');view.update(model);
      const fn=name=>model.functions.find(f=>f.name===name);
      const reply=owner=>{
        const request=events.findLast(e=>e.id===owner.id && e.op==='controlFlow');
        check(request,'CFG request for '+owner.name);
        view.receive_control({...request,graph:graphs[owner.id]});
      };
      const main=fn('main'),inc=fn('inc');
      reply(main);
      const root=canvas.root;
      const previous=root.querySelector('.pan-step-previous'),next=root.querySelector('.pan-step-next');
      const options=()=>[...root.querySelectorAll('.pan-step-choices button')];
      const choice=text=>{
        const b=options().find(b=>b.textContent.includes(text));check(b,'missing '+text+' in '+options().map(b=>b.textContent));b.click();
      };
      const at=(owner,line,kind)=>{
        const actual=canvas.data.nodes.get(canvas.selected),last=events.at(-1);
        check(actual?.row.id===owner.id && actual.row.line===line && (!kind || actual.kind===kind),'expected '+owner.name+':'+line+' got '+actual?.name);
        check(last.op==='flowLocation' && last.id===owner.id && last.step===actual.row.step && last.preserveFocus,'linked editor keeps reader focus');
      };
      const select=(owner,line,kind)=>{
        const n=[...canvas.data.nodes.values()].find(n=>n.row.id===owner.id && n.row.line===line && (!kind || n.kind===kind));
        check(n,'select '+line);canvas.select(n.key);
      };
      const advance=root.querySelector('.pan-step-forward');
      canvas.select(canvas.main);check(previous.disabled && advance.hidden,'entry has just one step to the guard');
      canvas.camera.scale=.45;canvas.camera.x=-3000;canvas.camera.apply();
      next.click();at(main,2);check(canvas.camera.scale===.45,'stepping preserves low zoom');
      const camera=[canvas.camera.x,canvas.camera.y].join();
      const press=(key,shiftKey=false)=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
      const anchor=canvas.selected,count=events.length;
      next.click();
      const [yes,no]=options(),preview=()=>root.querySelector('.pan-edge.step-preview');
      check(document.activeElement===yes && preview().dataset.arm==='yes','preview first branch on focus');
      const linkedRow=()=>canvas.info.querySelector('.pan-link.path-peer');
      const pairFor=row=>canvas.relationTargets.get(row)?.pair;
      check(linkedRow() && pairFor(linkedRow())===canvas.flowSteps.highlight.pair,'mirror the focused branch in the inspector');
      const opposite=[...canvas.info.querySelectorAll('.pan-link')].find(row=>pairFor(row)===canvas.flowSteps.options.get(no).pair);
      opposite.dispatchEvent(new Event('pointerenter'));
      check(!preview() && !linkedRow() && no.classList.contains('path-peer') && document.activeElement===yes,
        'hovering the other list overrides the preview without stealing keyboard focus');
      opposite.dispatchEvent(new Event('pointerleave'));
      check(preview().dataset.arm==='yes' && linkedRow() && !no.classList.contains('path-peer'),'resume the original keyboard preview');
      press('ArrowDown');
      check(no===document.activeElement && preview().dataset.arm==='no','arrow moves wire preview');
      canvas.drawn=undefined;canvas.paint();
      check(preview().dataset.arm==='no' && canvas.cards.get(canvas.flowSteps.outgoing.get(anchor).find(p=>p.links[0].label==='no').to).classList.contains('step-preview'),'preview survives viewport repaint');
      yes.dispatchEvent(new PointerEvent('pointerenter'));
      check(preview().dataset.arm==='yes' && root.querySelectorAll('.pan-edge.step-preview').length===1,'pointer previews a single path');
      press('Escape');yes.click();
      check(!options().length && document.activeElement===next && !root.querySelector('.step-preview,.path-peer'),'escape cancels and restores focus');
      check(events.length===count && canvas.selected===anchor && canvas.camera.scale===.45 && [canvas.camera.x,canvas.camera.y].join()===camera,'preview keeps selection, camera and editor');
      next.click();next.click();check(!options().length,'same step toggles choices');
      next.click();choice('else');at(main,5);
      check([canvas.camera.x,canvas.camera.y].join()===camera,'nearby step leaves viewport stable');
      const peer=[...canvas.info.querySelectorAll('.pan-link button')].find(b=>b.textContent.startsWith('while'));
      const requestCount=events.length;
      peer.click();
      check(canvas.data.nodes.get(canvas.selected).row.line===7 && events.length===requestCount,
        'inspector follows a merge without opening the editor');
      check(canvas.info.querySelector('.relation-recent')?.textContent.includes('Previous step'),
        'merge marks the edge actually taken');
      previous.click();at(main,5);
      peer.click();
      check(canvas.data.nodes.get(canvas.selected).row.line===5,'detached inspector cannot change the trail');
      next.click();at(main,7);previous.click();at(main,5);previous.click();at(main,2);
      next.click();
      const priorArm=root.querySelector('.pan-step-list .step-recent');
      check(priorArm?.textContent.includes('else') && priorArm.textContent.includes('Last path') &&
        document.activeElement===priorArm && preview().dataset.arm==='no','retrace highlights the exact last arm');
      press('ArrowUp');press('Escape');next.click();
      check(document.activeElement.textContent.includes('else'),'a preview is not a choice');
      choice('if · true');at(main,3);
      const tool=[...canvas.scene.querySelectorAll('.pan-disclosure')].find(b=>b.title.includes('Expand inc'));
      check(tool,'expand child');tool.click();reply(inc);
      check(advance.hidden,'advance never bypasses an expanded call');
      next.click();at(inc,1,'start');
      check(advance.title.includes('L3'),'advance stops at the inline exit before resuming');
      advance.click();at(inc,3,'end');previous.click();at(inc,2);next.click();at(inc,3,'end');
      next.click();at(main,7);previous.click();at(inc,3,'end');next.click();at(main,7);
      next.click();choice('Enter body');at(main,8);next.click();at(main,7);
      previous.click();at(main,8);next.click();at(main,7);
      next.click();choice('Exit loop');at(main,10);next.click();at(main,11,'end');check(next.disabled,'end disables next');
      const rewind=root.querySelector('.pan-step-branch');
      const beforeReturn=events.length,beforeScale=canvas.camera.scale;
      check(!rewind.hidden && rewind.textContent.includes('L7'),'jump to the choice actually made');
      rewind.click();at(main,7);
      check(events.length===beforeReturn+1 && document.activeElement===next,'one editor update and focus on Next');
      next.click();check(document.activeElement.textContent.includes('Exit loop'),'last iteration exited');
      press('Escape');
      rewind.click();at(main,7);
      next.click();check(document.activeElement.textContent.includes('Enter body'),'earlier iteration entered the body');
      press('Escape');
      check(rewind.textContent.includes('L2'),'reach the caller branch across an inline invocation');
      rewind.click();at(main,2);
      check(rewind.hidden && canvas.camera.scale===beforeScale,'no branch inferred before the first choice, preserving zoom');
      previous.click();at(main,1);
      select(main,7);check(rewind.hidden,'manual selection resets the branch trail');previous.click();
      check(options().length>=3,'manual merge lists sources including child exit and loop back');choice('L5:');at(main,5);
      check(document.activeElement===previous,'previous choice keeps backward reading direction');
      canvas.camera.fit();
      const decision=graphs[main.id].nodes.find(n=>n.line===2 && n.kind==='decision');
      const edge=[...canvas.layout.pairs.values()].find(p=>p.from===decision.id && p.links[0].label==='no');
      canvas.selectEdge(edge);previous.click();at(main,2);
      canvas.selectEdge(edge);next.click();at(main,5);
      select(main,2);
      canvas.toggleBlock(canvas.data.nodes.get(decision.id),canvas.data.nodes.get(decision.id).inlineBlock.key);
      next.click();choice('else');check(canvas.data.nodes.get(canvas.selected).inlineFold,'enters folded branch');
      const folded=canvas.data.nodes.get(canvas.selected);
      view.focus_file(folded.row.uri,folded.row.line,folded.row.column);
      check(canvas.selected===folded.key,'native cursor keeps selected fold');next.click();at(main,7);
      const sw=fn('pick');
      view.choose(sw.id);reply(sw);canvas.select(canvas.main);
      check(previous.disabled,'new function has no previous trail');next.click();at(sw,2);next.click();
      check(options().some(b=>b.textContent.includes('default') || b.textContent.includes('Default')),'switch default shown');choice('case 1');
      check(canvas.data.nodes.get(canvas.selected).row.line===3,'case target');
      const routes=fn('routes');
      view.choose(routes.id);reply(routes);canvas.select(canvas.main);next.click();
      const from=canvas.selected,issued=events.length;
      const relations=()=>canvas.info.querySelectorAll('.pan-relation-list .pan-link');
      const lookup=()=>canvas.info.querySelector('.pan-relation-search input');
      const narrow=text=>{lookup().focus();lookup().value=text;lookup().dispatchEvent(new Event('input'));};
      check(relations().length===8,'only the first inspector page is mounted');
      const slide=(control,value,commit=true)=>{
        control.value=value;control.dispatchEvent(new Event('input'));
        if (commit) control.dispatchEvent(new Event('change'));
      };
      const relationPages=canvas.info.querySelector('.pan-relation-search input[type=range]');
      const beforePage=relations()[0];
      slide(relationPages,relationPages.max,false);
      check(relationPages.getAttribute('aria-valuetext').includes('33–') && relations()[0]===beforePage,'preview never mounts intermediate rows');
      relationPages.dispatchEvent(new Event('change'));
      check(relations()[0]!==beforePage && relations().length<8 && events.length===issued,'go to last inspector page without source activity');
      slide(relationPages,1);
      check(relations().length===8 && relations()[0]===beforePage,'restore the exact inspector controls on return');
      slide(relationPages,2);
      for (const action of beforePage.querySelectorAll('button')) action.click();
      check(events.length===issued && canvas.selected===from && !canvas.edge,'inactive inspector rows cannot follow a link');
      slide(relationPages,1);
      check(relations()[0]===beforePage,'reuse a recently viewed inspector page');
      for (const page of [2,3,4,1]) slide(relationPages,page);
      check(relations()[0]!==beforePage,'release the oldest inspector controls after two pages away');
      narrow('routes.c L3');
      check(relations().length===1 && relations()[0].textContent.includes('case 0'),'line 3 does not match 30');
      narrow('L33:1');
      check(!relations().length,'wrong column does not match');
      narrow('L3-32');
      const firstRows=[...relations()];
      const decisionCamera=[canvas.camera.x,canvas.camera.y].join();
      press('ArrowDown');
      const inspectorPreview=()=>root.querySelectorAll('.pan-edge.relation-preview');
      check(document.activeElement===firstRows[0].querySelector('button') && inspectorPreview().length===1,
        'inspect the first filtered wire on focus');
      const firstWire=inspectorPreview()[0];
      firstRows[2].dispatchEvent(new Event('pointerenter'));
      check(inspectorPreview().length===1 && !firstWire.classList.contains('relation-preview'),'hover supersedes focus');
      firstRows[2].dispatchEvent(new Event('pointerleave'));
      check(inspectorPreview()[0]===firstWire,'leaving the row restores the focused wire');
      press('F3');
      check(relations()[0]===firstRows[0] && inspectorPreview().length===1 && !firstWire.classList.contains('relation-preview'),
        'same-page preview reuses rows and releases previous wire');
      press('PageDown');
      check(document.activeElement===relations()[1].querySelector('button') && relations()[1].textContent.includes('case 9'),
        'page navigation keeps position within the page');
      press('End');press('F3');
      check(document.activeElement===relations()[0].querySelector('button') && relations()[0].textContent.includes('case 0'),
        'F3 wraps across pages without opening a result');
      press('F3',true);
      check(document.activeElement.closest('.pan-link').textContent.includes('case 29'),'reverse search wraps');
      press('Escape');
      check(document.activeElement===lookup() && !inspectorPreview().length,'Esc returns focus and drops the preview');
      const inspected=relations()[5];
      narrow('L4-38');
      check(relations()[4]===inspected && inspected.classList.contains('relation-anchor'),
        'keep the inspected edge as its index changes across a filter edit');
      narrow('L3-32');
      check(relations()[5]===inspected && !inspectorPreview().length,'no preview while editing');
      narrow('L3-');narrow('L3-3');
      check(!canvas.info.querySelector('.relation-anchor'),'do not substitute another edge at an old rank');
      narrow('L3-32');
      check(canvas.info.querySelector('.relation-anchor')?.textContent.includes('case 29'),
        'finish typing a range without losing the inspected edge');
      press('Escape');
      check(!lookup().value && canvas.info.querySelector('.relation-anchor')?.textContent.includes('case 29'),
        'clearing filter keeps the match among unfiltered peers');
      const restoreRelations=()=>canvas.info.querySelector('.pan-restore-filter');
      check(!restoreRelations().hidden,'cleared search offers one bookmark');
      const oldRestore=restoreRelations();
      restoreRelations().click();
      check(restoreRelations().hidden && lookup().value==='L3-32' && lookup()===document.activeElement &&
        canvas.info.querySelector('.relation-anchor')===relations()[5] && relations().length===6,
        'restore the original filtered row without navigating');
      press('Escape');press('ArrowDown');
      check(document.activeElement.closest('.pan-link').textContent.includes('case 29'),'return to inspected row');
      press('Home');press('ArrowUp');
      check(document.activeElement===lookup(),'up from first returns to the search field');
      relations()[1].dispatchEvent(new Event('pointerenter'));
      check(inspectorPreview().length===1,'hover highlights a wire');
      const staleRelation=relations()[1];
      narrow('case');press('PageDown');
      staleRelation.dispatchEvent(new Event('pointerenter'));
      check(!canvas.relation && events.length===issued && canvas.selected===from &&
        [canvas.camera.x,canvas.camera.y].join()===decisionCamera,'preview never moves source or camera, old rows are inert');
      const second=relations()[0].textContent,staleSearch=lookup();
      check(second.includes('case 8') && events.length===issued,'paging leaves the source alone');
      canvas.select(canvas.main,false,false);
      staleSearch.value='stale';staleSearch.dispatchEvent(new Event('input'));
      canvas.select(from,false,false);
      check(lookup().value==='case' && relations()[0].textContent===second && restoreRelations().hidden,
        'new filter replaces the bookmark and keeps its own page');
      narrow('');
      oldRestore.click();
      check(!lookup().value && !restoreRelations().hidden,'detached restore button cannot consume a new bookmark');
      restoreRelations().click();
      check(lookup().value==='case' && relations()[0].textContent===second,'restore even without a focused row');
      lookup().focus();press('Escape');
      check(!lookup().value && relations().length===8,'clear the detail filter');

      const labels=[...canvas.scene.querySelectorAll('.pan-edge[data-role=case] .diagram-branch-label')];
      check(labels.length>1 && new Set(labels.map(label=>label.getAttribute('x'))).size===labels.length,'switch labels occupy separate lanes');
      next.click();
      const branches=()=>[...root.querySelectorAll('.pan-step-list button')];
      const field=()=>root.querySelector('.pan-step-search input');
      const terms=word=>{field().value=word;field().dispatchEvent(new Event('input'));};
      const menu=canvas.flowSteps.menu,obsolete=branches()[0];
      check(branches().length===8 && field()===document.activeElement,'bounded branch picker');
      const branchPages=root.querySelector('.pan-step-search input[type=range]');
      check(branchPages.max==='5','page count follows the switch arms');
      branchPages.focus();slide(branchPages,4,false);
      check(menu.start===0 && branches()[0]===obsolete && branchPages.title.includes('case 24'),'preview endpoints without switching');
      press('Escape');branchPages.dispatchEvent(new Event('change'));
      check(branchPages.value==='1' && field().isConnected && branches()[0]===obsolete,'cancel drag and keep picker open');
      slide(branchPages,5);
      check(menu.start===32 && branches()[0].textContent.includes('case 32') && events.length===issued,'seek without committing an arm');
      slide(branchPages,1);
      check(branches()[0]===obsolete,'restore branch controls without creating a second copy');
      for (const page of [2,3,4,1]) slide(branchPages,page);
      check(branches()[0]!==obsolete && !obsolete.isConnected,'evict distant branch controls');
      slide(branchPages,3,false);terms('case 3');branchPages.dispatchEvent(new Event('change'));
      check(branchPages.hidden && menu.start===0 && branches().length===1,'a filter invalidates the pending seek');
      field().focus();
      check(!root.querySelector('.step-recent'),'new function forgets the old decision');
      terms('case 3');
      check(branches().length===1 && branches()[0].textContent.includes('return 103'),'case number excludes other labels and positions');
      terms('routes.c L3-5');
      check(branches().length===3,'inclusive line range');
      terms('L3:11-L5:10');
      check(branches().length===2 && branches()[0].textContent.includes('case 0'),'range with columns');
      terms('L3:13-14');check(!branches().length,'compare the statement start');
      terms('L5-3');check(!branches().length,'reversed range cannot choose a path');
      terms('routes.c L3');
      check(branches().length===1 && branches()[0].textContent.includes('case 0'),'L3 excludes L30 through L39');
      terms('L33:1');
      check(!branches().length,'a column prefix cannot select a different statement');
      terms('');
      press('ArrowDown');press('End');
      check(document.activeElement.textContent.toLowerCase().includes('default'),'End reaches the final switch arm');
      press('Home');press('PageDown');
      check(branches().length===8 && document.activeElement===branches()[0] && menu.start===8,'page by keyboard');
      obsolete.click();check(canvas.selected===from && events.length===issued,'stale picks cannot navigate');
      terms('missing');check(!branches().length,'no matching branch');
      terms('routes.c L33: case 30');
      check(branches().length===1 && branches()[0].textContent.includes('130'),'filter by file, case and line');
      const nearby=root.querySelector('.pan-step-nearby');
      check(!nearby.hidden && nearby.textContent==='Nearby','offer context for an exact match');
      const picker=root.querySelector('.pan-step-choices');
      picker.style.maxWidth='280px';
      nearby.click();
      check(field().clientWidth>150 && picker.scrollWidth<=picker.clientWidth,
        'long translated action leaves room for full case numbers in a narrow pane');
      picker.style.maxWidth='';
      const hit=branches()[6];
      check(menu.start===24 && hit.classList.contains('step-hit') && document.activeElement===hit &&
        hit.querySelector('strong').textContent==='case 30' && hit.querySelector('.step-location').textContent.includes('L33:12'),
        'context focuses the exact match and separates the label and position');
      press('ArrowRight');
      check(document.activeElement===branches()[7] && events.length===issued,'preview an adjacent arm without navigation');
      press('PageDown');
      nearby.click();
      check(branches().length===1 && document.activeElement===branches()[0] && field().value.includes('case 30'),
        'match only returns from another page without retyping');
      nearby.click();terms('L3-5');
      check(!nearby.hidden && branches().length===3 && !root.querySelector('.step-hit'),'editing clears nearby mode');
      const seek=root.querySelector('.pan-step-matches');
      check(seek.hidden,'compact filter before entering nearby mode');
      terms('L7-32');
      const matches=menu.rows;
      field().focus();press('F3',true);
      check(document.activeElement.textContent.includes('case 29') && menu.start===24,'previous wraps to last match');
      const reviewed=document.activeElement;
      field().focus();terms('L3-38');
      check(menu.start===24 && branches()[5]===reviewed && reviewed.classList.contains('step-anchor'),
        'keep the same branch and its button when broadening the query');
      press('ArrowDown');check(document.activeElement===reviewed && menu.matchAt===29,'focus uses the new rank');
      field().focus();terms('L7-32');
      check(branches()[1]===reviewed && menu.matchAt===25,'narrow without losing the anchor');
      terms('L7-');terms('L7-3');
      check(!picker.querySelector('.step-anchor'),'incomplete query never highlights an unrelated branch');
      terms('L7-32');
      check(menu.start===24 && menu.matchAt===25,'restore the branch on the last keystroke');
      terms('');
      check(menu.start===24 && picker.querySelector('.step-anchor')?.textContent.includes('case 29'),
        'clearing the filter without a previously taken path reveals the inspected branch');
      terms('L7-32');
      nearby.click();
      check(!seek.hidden && menu.start===24 && branches()[5].classList.contains('step-hit') &&
        branches()[5].textContent.includes('26/26'),'context centered on a later filtered page');
      const restoreChoices=()=>picker.querySelector('.pan-restore-filter');
      field().focus();terms('');
      check(!restoreChoices().hidden && menu.rows===menu.all,'clearing a branch query offers restore');
      restoreChoices().click();
      check(restoreChoices().hidden && menu.matches===matches && field().value==='L7-32' &&
        menu.start===24 && branches()[5].classList.contains('step-hit') && !seek.hidden && events.length===issued,
        'restore nearby mode and exact match from the cached filter without stepping');
      const staleSeek=seek.firstChild;
      seek.lastChild.click();
      check(menu.start===0 && document.activeElement===branches()[4] && branches()[4].textContent.includes('1/26'),
        'mouse wraps through filtered matches in source order');
      const retained=branches();
      press('F3');
      check(branches().every((node,i)=>node===retained[i]) && root.querySelectorAll('.step-rank').length===1 &&
        branches()[5].textContent.includes('2/26'),'same-page next moves the marker without replacing choices');
      press('F3',true);press('F3',true);press('PageUp');nearby.click();
      check(menu.rows===matches && menu.start===24 && document.activeElement===branches()[1] &&
        document.activeElement.textContent.includes('case 29'),'restore filtered page even after paging away');
      press('F3');check(document.activeElement===branches()[0] && menu.start===0,'next wraps to the first filtered choice');
      terms('L10');terms('l7-32');
      check(menu.rows===matches && menu.queries.size<=4,'bounded reuse without rescanning after edits');
      terms('routes.c');
      check(nearby.hidden && seek.hidden && events.length===issued,'no redundant context for the full list');
      terms('routes.c L33: case 30');
      field().focus();press('Escape');next.click();
      nearby.click();staleSeek.click();
      check(events.length===issued && branches().length===1 && field()===document.activeElement,'stale toggle cannot affect a reopened picker');
      check(canvas.flowSteps.menu===menu && field().value.includes('case 30') && events.length===issued,'resume this decision without rebuilding its text');
      press('Enter');at(routes,33);
      next.click();at(routes,42,'end');
      const fromExit=()=>canvas.info.querySelector('.relation-recent');
      check(fromExit()?.textContent.includes('Previous step') && fromExit().textContent.includes('L33:'),
        'exit list opens the page containing the exact previous return');
      narrow('L5-9');
      check(!fromExit(),'independent exit search hides the previous return');
      canvas.info.querySelector('.pan-relation-locate').click();
      check(fromExit().contains(document.activeElement),'preview exact source');
      restoreRelations().click();
      check(lookup().value==='L5-9','restore the unrelated exit search');
      canvas.info.querySelector('.pan-relation-locate').click();
      const beforeExitJump=events.length;
      fromExit().querySelector('button').click();
      check(canvas.data.nodes.get(canvas.selected).row.line===33 && events.length===beforeExitJump,
        'return to the previous statement locally and preserve its branch history');
      previous.click();check(canvas.selected===from,'back to the same decision');
      const lastRelation=()=>canvas.info.querySelector('.relation-recent');
      const locateRelation=()=>canvas.info.querySelector('.pan-relation-locate');
      check(lastRelation()?.textContent.includes('case 30') && locateRelation().hidden,
        'the inspector opens the actual branch page despite an extra incoming edge');
      const priorView=[canvas.camera.x,canvas.camera.y,events.length].join();
      narrow('L3-5');press('ArrowDown');press('ArrowDown');
      check(!lastRelation() && !locateRelation().hidden,'last path outside the inspector filter');
      const staleLocate=locateRelation();
      staleLocate.click();
      check(!lookup().value && lastRelation()?.contains(document.activeElement) &&
        locateRelation().hidden && !restoreRelations().hidden,'locate the actual row and bookmark the old query');
      restoreRelations().click();
      check(lookup().value==='L3-5' && relations()[1].classList.contains('relation-anchor'),
        'restore the independent relationship cursor');
      narrow('case');locateRelation().click();
      check(lookup().value==='case' && lastRelation()?.contains(document.activeElement) &&
        [canvas.camera.x,canvas.camera.y,events.length].join()===priorView,'locate inside the filter without opening code');
      next.click();
      check(field().value.includes('case 30') && branches()[0].classList.contains('step-recent'),'remember filtered path');
      terms('');
      check(menu.start===24 && branches()[6].classList.contains('step-recent'),'clear the filter at the original case');
      press('ArrowDown');
      check(document.activeElement===branches()[6],'enter the list at the previous choice on a later page');
      press('Escape');next.click();press('Enter');at(routes,33);
      previous.click();narrow('case 4');staleLocate.click();
      check(lookup().value==='case 4','detached last path button leaves current inspection alone');
      next.click();terms('case 30');
      root.querySelector('.pan-step-nearby').click();
      branches()[7].click();at(routes,34);
      previous.click();next.click();
      check(branches()[6].classList.contains('step-hit') && branches()[7].classList.contains('step-recent'),
        'the search match remains distinct from the path actually taken');
      press('Enter');at(routes,34);previous.click();
      narrow('routes.c L3-5');check(relations().length===3,'inspector shares the location parser');
      narrow('case 3');check(relations().length===1 && relations()[0].textContent.includes('103'),'same exact case in inspector');
      narrow('routes.c L33 case 30');press('Enter');
      check(canvas.data.nodes.get(canvas.selected).row.line===33,'one result opens the matching step');
      previous.click();at(routes,2);next.click();
      const locate=root.querySelector('.pan-locate-recent'),beforeLocate=events.length;
      check(root.querySelector('.step-recent strong')?.textContent==='case 30' && locate.hidden,
        'the inspector changes the actual last path');
      terms('case 1');
      check(!locate.hidden && locate.title.includes('case 30'),'offer last path outside current filter');
      locate.click();
      check(field().value==='' && document.activeElement===branches()[6] &&
        document.activeElement.classList.contains('step-recent') && locate.hidden && events.length===beforeLocate,
        'locate and preview without taking a step');
      restoreChoices().click();
      check(field().value==='case 1' && branches().length===1 && !locate.hidden,'restore the original search');
      terms('L3-39');
      locate.click();
      check(field().value==='L3-39' && menu.start===24 && document.activeElement===branches()[6],
        'jump within a filter without clearing it');
      press('Escape');
      locate.click();
      check(canvas.selected===from && !options().length,'detached locate button is inert');
      select(routes,42,'end');
      check(relations().length===8,'bounded return list');
      check(!fromExit() && rewind.hidden,'manual exit selection never guesses a previous return');
      lookup().focus();press('ArrowDown');press('End');
      check(canvas.relation?.key && canvas.data.nodes.get(canvas.relation.key).row.line===40,
        'preview actual return site from the exit list');
      narrow('return L33');
      check(relations().length===1 && relations()[0].textContent.includes('130'),'even local terminals retain their exit site');
      relations()[0].querySelector('button').click();
      check(canvas.data.nodes.get(canvas.selected).row.line===33,'exit link returns to original code');

      const route=fn('route');view.choose(route.id);reply(route);canvas.select(canvas.main);
      next.click();at(route,2);
      check(advance.hidden,'do not guess a branch');
      next.click();choice('if · true');at(route,3);
      const sent=events.length,zoom=canvas.camera.scale;
      check(!advance.hidden && advance.title.includes('return x') && advance.textContent.includes('L28'),'name serial destination');
      advance.click();at(route,28,'jump');
      check(advance.hidden && document.activeElement===next && events.length===sent+1 && canvas.camera.scale===zoom,
        'single reveal, no zoom or skipped return');
      previous.click();at(route,26);
      check(advance.hidden,'no duplicate one-step action');
      previous.click();at(route,25);advance.click();at(route,28);
      rewind.click();at(route,2);
      next.click();check(document.activeElement.textContent.includes('if · true'),'same exact choice after jumping');press('Escape');
      const guardFn=fn('check');view.choose(guardFn.id);reply(guardFn);canvas.select(canvas.main);
      check(advance.title.includes('L4'),'new function resets serial targets');
      advance.click();at(guardFn,4,'decision');
      check(advance.hidden,'end at decision');
      const macro=fn('config');view.choose(macro.id);reply(macro);
      select(macro,2);next.click();at(macro,5);
      const many=fn('many');view.choose(many.id);reply(many);
      const local=[...canvas.data.nodes.values()].find(n=>n.localExit!==undefined);
      check(local,'long return drawn as a local terminal');canvas.select(local.key);
      next.click();at(many,7,'end');previous.click();at(many,local.row.line,'jump');
      const forever=fn('forever');view.choose(forever.id);reply(forever);
      select(forever,2);const guard=canvas.data.nodes.get(canvas.selected);
      canvas.toggleBlock(guard,guard.inlineBlock.key);next.click();choice('if · true');
      check(canvas.data.nodes.get(canvas.selected).inlineFold && next.disabled,'folded endless loop cannot walk its unreachable return');

      const activity=ZephyrSourceUmlView.mount({t,overview:view,history:{visit(){}},activate(){},onKind(){},locate(){}});
      document.body.append(activity.root);
      view.choose(main.id);activity.sync();
      const uml=activity.canvas();
      uml.select(uml.main);uml.root.querySelector('.pan-step-next').click();
      check(uml.data.nodes.get(uml.selected).row.line===2 && events.at(-1).preserveFocus,'UML steps to source');
      const umlNext=uml.root.querySelector('.pan-step-next'),umlBack=uml.root.querySelector('.pan-step-branch');
      umlNext.click();uml.root.querySelector('.pan-step-list button').click();
      check(umlBack.hidden,'no duplicate back action for one step');
      umlNext.click();umlBack.click();
      check(uml.data.nodes.get(uml.selected).row.line===2,'same branch trail in UML activity');
      activity.set_kind('communication');check(!activity.canvas().root.querySelector('.pan-step-next'),'no steps on communication diagrams');
    }}));

test('a delayed step cursor acknowledgement preserves the newer path, and a manual editor selection takes effect',browser_required,t=>
  exercise_webview(t,{scripts:['ui','classDiagram','call_paths','projectCallTree','sourceRelations','resultList','studioToolbar',
    'project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','flowRoutePalette','project_inline_flow','project_panorama_modules',
    'project_panorama','project_function_graph','project_flow','project_concurrency','project_object_trace','source_uml_model','source_uml_view','project_studio'],
    styles:['project_panorama','project_flow','project_studio','project_diagram'],input:sources(),
    body:'<main id="project-studio"></main><script>const messages=[];function acquireVsCodeApi(){return {postMessage:m=>messages.push(m),getState:()=>({}),setState(){}};}</script>',
    exercise:({model,graphs})=>{
      const receive=data=>window.dispatchEvent(new MessageEvent('message',{data}));
      receive({type:'openProjectStudio',application:'Step reader',trusted:true});
      receive({...model,type:'projectFlow',mode:'database',applicationUri:'file:///app'});
      const req=messages.findLast(m=>m.op==='controlFlow'),cfg=graphs[req.id];
      receive({...req,type:'projectControlFlow',graph:cfg});
      const root=document.querySelector('.pan-path');
      root.querySelector('.diagram-camera-tools .diagram-locate').click();
      root.querySelector('.pan-node.start').click();
      const next=root.querySelector('.pan-step-next'),at=()=>root.querySelector('.flow-step[aria-pressed="true"]').dataset.step;
      next.click();const early=messages.at(-1);
      next.click();root.querySelector('.pan-step-choices button').click();const recent=messages.at(-1);
      if (!(recent.stepRequest>early.stepRequest)) throw Error('missing step correlation ID');
      const follow=(req,id)=>{
        const node=cfg.nodes.find(n=>n.id===req.step);
        receive({type:'projectLocation',uri:'file:///app/main.c',line:node.line,column:node.column,stepRequest:id});
      };
      follow(recent,recent.stepRequest);follow(early,early.stepRequest);
      if (at()!==String(recent.step)) throw Error('old source feedback replaced selection');
      follow(early);follow(recent,recent.stepRequest);
      if (at()!==String(early.step)) throw Error('manual editor selection superseded');
    }}));

test('a long call path retains its chosen origin through history and rejects obsolete source handles',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_call_path',
    'project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','flowRoutePalette','project_inline_flow','project_panorama','project_function_graph','project_flow'],
    styles:['project_panorama','project_studio','project_flow','project_diagram'],body:'<main id="project-studio"></main>',
    input:sources({
      'main.c':['int main(void) {','  watch_runtime_run(1);','  watch_runtime_run(2);','  return 0;','}'],
      'walk.c':['void watch_runtime_run(int x) { update_frame_model(); }','void update_frame_model(void) { watch_view_invalidate(); }','void watch_view_invalidate(void) { delta(); }',
        'void delta(void) { omega(); }','void omega(void) { omega(); }']
    }),exercise:({model,graphs})=>{
      const check=(ok,message)=>{if (!ok) throw Error(message);};
      const events=[],view=ZephyrProjectFlow.mount({t:(_zh,en)=>en,send:(op,args)=>events.push({op,...args})});
      const host=document.querySelector('main');
      view.applicationGraph=()=>model;
      view.activatePath=fn=>{if (fn.id!==view.selected) view.choose(fn.id);};
      host.append(view.root);view.present_path(host);view.update(model);
      const q=selector=>host.querySelector('.pan-call-path '+selector);
      const reply=()=>{
        const request=events.findLast(e=>e.op==='controlFlow');
        check(view.receive_control({...request,graph:graphs[request.id]}),'accept current response');
      };
      reply();
      const origin=model.functions.find(fn=>fn.name==='main').calls[1];
      q('.call-down').click();q('button.call-name').click();
      check(!q('.call-prompt').hidden && view.selected===model.functions.find(fn=>fn.name==='main').id,
        'a repeated destination requires a call site');
      q('[data-site="'+origin.id+'"]').click();
      for (const name of ['watch_runtime_run','update_frame_model','watch_view_invalidate','delta','omega']) {
        if (!q('.call-name')) q('.call-down').click();
        const enter=q('button.call-name');
        check(enter.textContent===name,'downstream '+name);
        enter.click();reply();
        check(q('[aria-current=step]').textContent===name,'active level '+name);
        if (name==='watch_view_invalidate') {
          const trail=q('.call-trail');
          for (const width of [420,680,920]) {
            host.style.width=width+'px';
            const bounds=trail.getBoundingClientRect();
            check(q('.call-level').getBoundingClientRect().left>=bounds.left &&
              q('[aria-current]').getBoundingClientRect().right<=bounds.right &&
              trail.scrollWidth<=trail.clientWidth,'entry and current function are both visible at '+width);
          }
          host.style.removeProperty('width');
        }
      }
      check(q('.call-more') && q('.call-link').textContent.startsWith('L'),'collapse only intermediate levels');
      q('.call-more').click();
      const levels=[...host.querySelectorAll('.call-level')];
      check(levels.map(el=>el.textContent).join('/')==='main/watch_runtime_run/update_frame_model/watch_view_invalidate/delta/omega','reveal the complete prefix');
      check(document.documentElement.scrollWidth<=innerWidth,'a long path stays inside the editor');
      q('.call-down').click();q('.call-name').click();
      check(q('.call-file').textContent.includes('Recursive') && host.querySelectorAll('.call-level').length===6,
        'self reference selects its occurrence without creating a second level');
      q('.call-down').click();
      q('.call-level').click();
      check(events.at(-1).id===origin.id && view.control.data.nodes.get(view.control.selected).row.line===3,
        'skip levels and return to the exact chosen call');
      view.navigation.go(-1);
      check(q('[aria-current=step]').textContent==='omega','restore the selected path via history');
      q('.call-level').click();
      check(events.at(-1).id===origin.id,'history preserves the exact invocation');
      q('.call-down').click();
      const stale=q('[data-site="'+origin.id+'"]');
      view.update({status:'stale'});
      check(host.querySelector('.pan-call-path').hidden,'no stale trail while refreshing');
      view.update({...structuredClone(model),revision:10});reply();
      const before=events.length;
      stale.click();
      check(events.length===before && q('.call-down').getAttribute('aria-expanded')==='false','discard obsolete call handles');
    }}));
