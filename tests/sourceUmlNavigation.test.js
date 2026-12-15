'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const {outline,directions,peer_pages,neighborhood,message_index,message_owner,activity_step,activity_guard,activity_calls,call_message}=require('../extension/media/threadStudio/source_uml_model');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function fixture(extraCalls=[],peerCount=32) {
  const uri=path=>({scheme:'file',path,toString:()=>'file://'+path,with:({path})=>uri(path)});
  const app=[
    'int main(void) {','  boot_display();','  if (ready()) {','    update_panel(1);','  }',
    '  update_panel(2);',...extraCalls,'  return 0;','}',
    'void boot_display(void) { update_panel(0); }','int ready(void) { return 1; }'
  ];
  const driver=[
    'void update_panel(int frame) {','  push_pixels(frame);','}',
    'void push_pixels(int frame) { flush(frame); }',
    ...Array.from({length:peerCount},(_,i)=>'void on_event_'+i+'(void) { update_panel('+i+'); }')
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

test('UML local layout handles a zero key, reciprocal messages, shared access and recursion without mutating the graph',()=>{
  const file={uri:'app/main.c',nodes:[]},nodes=new Map(),positions=new Map();
  for (const key of [0,1,2,3]) {
    const node={key,file,row:{line:key+1},name:'fn'+key};
    nodes.set(key,node);file.nodes.push(node);positions.set(key,{x:0,y:0,w:158,h:46});
  }
  const edges=[[0,0,'call'],[0,1,'call'],[1,0,'call'],[2,0,'readwrite'],[1,2,'call'],[2,3,'call']]
    .map(([from,to,kind],key)=>({from,to,kind,key}));
  const pairs=new Map(edges.map(e=>[e.key,{...e,links:[e]}]));
  const data={nodes,edges},full={positions,pairs},index=outline(data,full,()=> 'Function');
  const local=neighborhood(data,full,index,0,800);
  assert.deepEqual([...local.data.nodes.keys()].sort(),[0,1,2]);
  assert.equal(local.data.groups.get(file.uri).nodes.length,3);
  assert.equal(local.layout.pairs.size,4);
  assert.equal(local.layout.pairs.get(0).links[0],edges[0]);
  assert.notEqual(local.layout.pairs.get(1).d,local.layout.pairs.get(2).d);
  assert.ok(local.layout.positions.get(1).x<local.layout.positions.get(0).x);
  assert.equal(positions.get(1).x,0);
  assert.equal(pairs.get(0).d,undefined);
  const stacked=neighborhood(data,full,index,0,320);
  assert.ok(stacked.layout.stacked);
  assert.ok(stacked.layout.positions.get(1).y<stacked.layout.positions.get(0).y);
  assert.ok(stacked.layout.positions.get(2).y>stacked.layout.positions.get(0).y);
  for (const {box} of stacked.layout.pairs.values())
    assert.ok(box.x>=0 && box.x+box.w<=stacked.layout.w && box.y>=0 && box.y+box.h<=stacked.layout.h);
});

test('UML direction counts unique peers and keeps only the actual messages for each direction',()=>{
  const file={uri:'app/main.c'},nodes=new Map(),positions=new Map();
  for (const key of [0,1,2,3,4]) {
    nodes.set(key,{key,file,row:{line:key+1},name:'fn'+key});
    positions.set(key,{x:0,y:0,w:158,h:46});
  }
  const edges=[[0,0,'call'],[0,1,'call'],[1,0,'call'],[2,0,'readwrite'],[3,0,'overlap'],[4,0,'io'],[4,0,'callback']]
    .map(([from,to,kind],key)=>({from,to,kind,key}));
  const repeated={...edges[2],source:42};
  const pairs=new Map(edges.map(e=>[e.key,{...e,links:e.key===2?[e,repeated]:[e]}]));
  const data={nodes,edges:[...edges,repeated]},full={positions,pairs},index=outline(data,full,()=> 'Function');
  const links=directions(index,0);
  assert.equal(directions(index,0),links);
  assert.deepEqual(links.counts,{in:3,all:4,out:2});
  const pages=peer_pages(links.all,0);
  assert.equal(pages,peer_pages(links.all,0));
  assert.equal(pages.count,4);
  assert.equal(pages.self[0].pair,pairs.get(0));
  assert.equal(pages.byPair.get(1),pages.byPair.get(2));
  for (const width of [800,320]) {
    const senders=neighborhood(data,full,index,0,width,'in'),receivers=neighborhood(data,full,index,0,width,'out');
    assert.deepEqual([...senders.data.nodes.keys()].sort(),[0,1,2,4]);
    assert.deepEqual([...receivers.data.nodes.keys()].sort(),[0,1,2]);
    assert.deepEqual(senders.data.edges,[edges[2],repeated,edges[5],edges[6],edges[3]]);
    assert.deepEqual(receivers.data.edges,[edges[3],edges[1]]);
    const axis=width===800?'x':'y';
    if (width===800) {
      const ends=[...senders.layout.pairs.values()].map(p=>Number(p.d.split(' ').at(-1)));
      assert.ok(ends.every((y,i)=>!i || y>ends[i-1]),'separate arrowheads follow caller order');
    }
    for (const key of [1,2]) {
      assert.ok(senders.layout.positions.get(key)[axis]<senders.layout.positions.get(0)[axis]);
      assert.ok(receivers.layout.positions.get(key)[axis]>receivers.layout.positions.get(0)[axis]);
    }
    assert.equal(receivers.layout.pairs.get(3).from,2);
    assert.equal(receivers.layout.pairs.get(3).to,0);
    const filtered=neighborhood(data,full,index,0,width,'in',links.in.filter(link=>link.peer.key===1));
    assert.deepEqual([...filtered.data.nodes.keys()],[0,1]);
    assert.deepEqual(filtered.data.edges,[edges[2],repeated]);
    assert.equal(filtered.layout.pairs.get(2).links,pairs.get(2).links);
    assert.equal(links.in.length,4);
  }
});

function exercise_uml(t,exercise,input=fixture()) {
  return exercise_webview(t,{
    scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','flowRoutePalette',
      'project_inline_flow','project_panorama','source_uml_model','source_uml_view'],
    styles:['project_panorama','project_studio','project_flow','project_diagram'],
    body:'<main id="project-studio"></main>',input,exercise
  });
}

test('UML peer batches keep reciprocal and multi-site wires together, with recursion outside the count',()=>{
  const link=(peer,key,sites=1)=>({peer:{key:peer},pair:{key,links:Array(sites)}});
  const rows=[link(0,0),...Array.from({length:42},(_,i)=>link(i+1,i+1)),link(1,43,300),link(7,44)];
  const {pages,byPair,count,self}=peer_pages(rows,0);
  assert.equal(count,42);
  assert.equal(pages.length,7);
  assert.equal(byPair.get(43),0);
  assert.equal(byPair.get(44),1);
  assert.equal(pages[0].at(-1).pair.links.length,300);
  assert.deepEqual(self,[rows[0]]);
  assert.deepEqual(new Set(pages.flat().concat(self)),new Set(rows));
});

test('UML full message index joins endpoints and evidence per site, with exact line and column tokens',()=>{
  const nodes=new Map([[0,{name:'send'}],[1,{name:'deliver'}],[2,{name:'ack'}]]);
  const link=(line,column,detail)=>({row:{line,column,path:'src/net.c'},detail});
  const first=link(12,2,'deliver(one)'),second=link(12,12,'deliver(two)'),later=link(120,2,'deliver(one)');
  const call={from:0,to:1,links:[later,second,first]},reverse={from:2,to:0,links:[link(12,2,'send(one)')]};
  const layout={pairs:new Map([['a',call],['b',reverse]])};
  const index=message_index({nodes},layout,row=>row===first.row?'if (ready)':'');
  assert.deepEqual(index.find('SEND NET.C deliver L12').map(item=>item.link),[first,second]);
  assert.deepEqual(index.find('ready L12:3').map(item=>item.link),[first]);
  assert.deepEqual(index.find('L12:13').map(item=>item.link),[second]);
  assert.deepEqual(index.find('one two'),[]);
  assert.deepEqual(index.find('L12:3').map(item=>item.pair),[call,reverse]);
  assert.deepEqual(index.find('L1'),[]);
  assert.deepEqual(index.incoming.get(0).map(item=>item.pair),[reverse]);
  assert.deepEqual(index.outgoing.get(0).map(item=>item.link),[first,second,later]);
  assert.deepEqual(index.find('L12:3',index.incoming.get(1)).map(item=>item.link),[first]);
  assert.equal(index.outgoing.get(0)[1],index.rows[index.positions.get(second)]);
  assert.deepEqual(call.links,[later,second,first]);
});

test('UML full message directions exclude undirected links, self references and unrelated names',()=>{
  const nodes=new Map([0,1,2].map(key=>[key,{name:'ping'}]));
  const pairs=new Map(['call','overlap','readwrite','call'].map((kind,i)=>[i,{
    from:i===3?0:1,to:i===0?2:0,kind,links:[{row:{line:1,column:1,path:'ping.c'}}]
  }]));
  const index=message_index({nodes},{pairs},()=>'');
  assert.deepEqual([...index.incoming.keys()],[2]);
  assert.deepEqual([...index.outgoing.keys()],[1]);
  assert.equal(index.find('ping').length,4);
});

test('UML one-hop groups distinguish same-name senders and share the source-ordered index',()=>{
  const nodes=new Map([[0,{name:'run'}],[1,{name:'run'}],[2,{name:'dispatch'}]]);
  const row=line=>({detail:'dispatch()',row:{path:'app.c',line,column:2}});
  const pairs=new Map([[1,{from:0,to:2,links:[row(4),row(2)]}],[2,{from:1,to:2,links:[row(3)]}]]);
  const index=message_index({nodes},{pairs},()=>'');
  const senders=index.incoming.get(2),peers=index.peers(senders,true);
  assert.equal(index.peers(senders,true),peers);
  assert.equal(peers.largest,2);
  assert.deepEqual(peers.groups.map(group=>group.key),[0,1]);
  assert.deepEqual(peers.byKey.get(0).sites.map(item=>item.row.line),[2,4]);
  assert.deepEqual(index.peers(index.outgoing.get(0),false).groups.map(group=>group.key),[2]);
});

test('UML full message hops group noisy callers, drill into exact sites and return to the same participant page',
  browser_required,t=>exercise_uml(t,({model})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const reveals=[],overview={model,by_id:new Map(),reveal:row=>reveals.push(row)};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.communication.click();
    const canvas=view.canvas(),{navigator:nav,root,layout}=canvas,{directory:dir}=nav;
    root.style.width='320px';
    const search=value=>{dir.query.value=value;dir.query.dispatchEvent(new Event('input'));};
    const click=()=>dir.results.querySelector('.uml-site').click();
    const key=(key,target=dir.query)=>target.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    const peers=()=>[...dir.results.querySelectorAll('.uml-hop-peer-row')];
    dir.trigger.click();
    search('push_pixels L2');click();
    const start=dir.selected;
    dir.up.click();
    check(dir.grouped && !dir.group.hidden && peers().length===20 && dir.status.textContent.endsWith('/ 34'),'one row per distinct sender');
    check(root.scrollWidth<=root.clientWidth+1 && dir.panel.scrollWidth<=dir.panel.clientWidth+1,'narrow split');
    key('ArrowDown');
    check(document.activeElement===peers()[0] && reveals.length===1,'keyboard preview without navigation');
    dir.next.click();
    const main=peers().find(item=>item.textContent.includes('← main'));
    check(main && main.textContent.includes('48 sites'),'all repeated lines counted exactly once');
    dir.results.scrollTop=300;
    const scroll=dir.results.scrollTop;
    main.click();
    check(dir.drill && dir.rows.length===48 && dir.results.childElementCount===20 && reveals.length===1,'group previews real sites');
    main.click();
    check(dir.steps.length===1 && reveals.length===1,'detached groups cannot jump');
    dir.next.click();click();
    const pick=dir.selected;
    check(nav.messages.index===20 && pick.row===reveals.at(-1) && dir.start===20,'exact occurrence selected');
    dir.down.click();click();
    dir.back.click();
    check(dir.drill && dir.start===20 && dir.selected===pick && nav.messages.index===20,'step back preserves group and page');
    const before=reveals.length;
    dir.group.click();
    check(dir.grouped && !dir.drill && dir.start===20 && dir.results.scrollTop===scroll,'return to peer page');
    check(dir.results.querySelector('[aria-current]').textContent.includes('← main') && reveals.length===before,'selected participant highlighted');
    dir.group.click();
    check(!dir.grouped && dir.rows.length===81 && dir.results.querySelector('[aria-current]').textContent.includes('L'+pick.row.line+':'),'source order keeps the exact occurrence');
    dir.group.click();
    search('main.c L7');
    check(peers().length===1 && peers()[0].textContent.includes('2 sites'),'filtered count by peer');
    key('Enter');
    check(dir.drill && dir.rows.length===2,'keyboard opens only matching sites');
    dir.results.lastElementChild.querySelector('.uml-site').click();
    check(reveals.at(-1).args==='4','exact column in repeated line');
    key('Escape');
    check(dir.query.value==='main.c L7' && peers().length===1,'return to filtered peers');
    search('on_event_12');
    peers()[0].click();
    check(reveals.at(-1).path.endsWith('display.c'),'single-site peer opens directly');
    dir.back.click();
    check(dir.group.hidden && dir.selected===start && dir.query.value==='push_pixels L2' && canvas.layout===layout,'return to global search without layout');
  },fixture(['  update_panel(3); update_panel(4);',...Array.from({length:44},(_,i)=>'  update_panel('+(5+i)+');')])));

test('UML full communication stays on the reading point when a split shrinks or grows',
  browser_required,t=>exercise_uml(t,({model})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const view=ZephyrSourceUmlView.mount({overview:{model,by_id:new Map(),reveal(){}},t:(_zh,en)=>en,
      history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.communication.click();
    const canvas=view.canvas(),{root,camera,layout,viewport,navigator:nav}=canvas,dir=nav.directory;
    const split=width=>{
      root.style.width=width+'px';
      camera.onResize();
    };
    split(1040);
    dir.trigger.click();
    dir.query.value='main.c L6';dir.query.dispatchEvent(new Event('input'));
    dir.results.querySelector('.uml-endpoint').click();
    const selected=dir.selected,anchor=layout.positions.get(nav.anchor);
    split(320);
    const left=camera.x+anchor.x*camera.scale;
    check(left>=0 && left+anchor.w*camera.scale<=viewport.clientWidth,'chosen sender stays in view');
    camera.zoom(.87);
    viewport.dispatchEvent(new WheelEvent('wheel',{deltaX:53,deltaY:-25}));
    const x=camera.x-viewport.clientWidth/2,y=camera.y-viewport.clientHeight/2;
    split(840);
    check(camera.x-viewport.clientWidth/2===x && camera.y-viewport.clientHeight/2===y && camera.scale===.87,'manual reading point retained');
    check(canvas.layout===layout && dir.selected===selected,'does not relayout or select a different site');
  }));

test('UML messages use the executing function for reads, not the object or a registered handler',()=>{
  const fn={id:0,uri:'main.c',line:9,end:20},row={uri:fn.uri,line:11,column:4};
  const data={nodes:new Map([[0,{kind:'fn',row:fn}],[1,{kind:'object'}],[2,{kind:'irq'}]])};
  const owner=(from,to,kind,site=row)=>message_owner(data,{from,to,kind,row:site});
  assert.equal(owner(0,1,'io'),fn);
  assert.equal(owner(1,0,'io'),fn);
  assert.equal(owner(1,0,'access'),fn);
  assert.equal(owner(0,2,'irq'),fn);
  assert.equal(owner(2,0,'irq'),undefined);
  assert.equal(owner(1,0,'handle'),undefined);
  assert.equal(owner(0,1,'call',{...row,uri:'other.c'}),undefined);
  assert.equal(owner(0,1,'call',{...row,line:21}),undefined);
  const {main,graph}=fixture(['  update_panel(3);update_panel(4);']);
  assert.equal(activity_step(graph,main.calls.at(-1)).name,'update_panel(4);');
  assert.equal(activity_step(graph,main.calls[1]).kind,'decision');
  assert.equal(activity_step(graph,{line:6,column:0}),undefined);
});

test('activity call lookup includes nested calls and exact columns, including object reads and registration bindings',()=>{
  const {main,graph}=fixture(['  update_panel(ready());update_panel(4);']);
  const statement=graph.nodes.find(n=>n.line===7);
  const sites=activity_calls(main,statement);
  assert.deepEqual(sites.map(site=>site.name),['update_panel','ready']);
  assert.deepEqual(activity_calls(main,activity_step(graph,main.calls.at(-1))),[main.calls.at(-1)]);
  assert.deepEqual(activity_calls(main,graph.nodes.find(node=>node.kind==='start')),[]);
  const data={nodes:new Map([[main.id,{kind:'fn',row:main}],[20,{kind:'object'}]])};
  const callback={kind:'callback',from:main.id,to:20,row:sites[0]};
  const read={kind:'io',from:20,to:main.id,row:sites[0]};
  const pair={links:[callback,read]},index={relations:new Map([[main.id,[{pair}]]])};
  const hit=call_message(data,index,main.id,sites[0]);
  assert.equal(hit.link,read);
  assert.equal(call_message(data,index,main.id,{...sites[0]}),hit);
  assert.equal(call_message(data,index,20,sites[0]),undefined);
  assert.equal(call_message(data,index,main.id,{...sites[0],column:0}),undefined);
  assert.equal(call_message(data,index,main.id,{...sites[0],uri:'another.c'}),undefined);
});

test('UML wire endpoints locate unmounted participants at reading scale without losing the selected call',
  browser_required,t=>exercise_uml(t,async({model,main})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const events=[],overview={model,by_id:new Map(),reveal:row=>events.push(row),send:op=>events.push(op)};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit:key=>events.push(key)},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.communication.click();
    const canvas=view.canvas(),{camera,viewport,root,navigator:nav,layout}=canvas;
    root.style.width='320px';
    const links=[...layout.pairs.values()].filter(p=>p.from===main.id);
    const group=links.find(p=>p.links.length===2);
    canvas.select(group.to,true);nav.links.click();
    nav.query.value='main';nav.query.dispatchEvent(new Event('input'));
    nav.items.get(group.key).click();
    root.querySelector('.uml-message-next').click();
    camera.zoom(1.45);
    const count=events.length;
    const controls=()=>[...canvas.info.querySelectorAll('.uml-relation-end')];
    const [from,to]=controls();
    check(from.textContent==='main' && to.textContent==='update_panel' && to.title.includes('display.c'),
      'real sender and receiver in an incoming list');
    viewport.dispatchEvent(new WheelEvent('wheel',{deltaX:30000,deltaY:30000}));
    await Promise.resolve();
    check(!canvas.cards.size && [from,to].every(node=>node.dataset.direction==='↖'),'direction follows a virtualized pan');
    const centered=key=>{
      const b=layout.positions.get(key);
      return Math.abs(camera.x+(b.x+b.w/2)*camera.scale-viewport.clientWidth/2)<1 &&
        Math.abs(camera.y+(b.y+b.h/2)*camera.scale-viewport.clientHeight/2)<1;
    };
    from.click();
    check(centered(group.from) && from.dataset.direction==='◎' && to.dataset.direction!=='◎','locate sender');
    to.click();
    check(centered(group.to) && to.dataset.direction==='◎' && from.dataset.direction!=='◎','locate receiver');
    check(canvas.layout===layout && camera.scale===1.45 && nav.anchor===group.to && nav.query.value==='main','keep frame and filter');
    check(canvas.edge===group.key && nav.messages.index===1 && events.length===count,'no history, source or message change');
    check(canvas.info.scrollWidth<=canvas.info.clientWidth+1,'compact message title fits');
    canvas.selectEdge(links.find(p=>p.links.length===1));
    check(controls().length===2 && !root.querySelector('.uml-message-bar'),'single wire has the same controls');
    canvas.select(group.to,true);
    canvas.selectEdge(group);
    check(controls().length===2 && nav.messages.index===1,'return to grouped reader');
    nav.focusMode.toggle.click();
    const path=nav.focusMode.path.current;
    camera.zoom(1.2);
    controls()[0].click();
    check(nav.focusMode.path.current===path && nav.focusMode.anchor===group.to && camera.scale===1.2 &&
      canvas.edge===group.key && nav.messages.index===1,'centering the other end does not descend the local path');
    overview.model=undefined;view.sync();
    check(!nav.title.pair && !controls().length,'drop the old endpoint bindings');
  }));

test('UML activity endpoint controls disambiguate identical statements, keep the branch and collapse self-loops',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map([[main.id,graph]]),
      request_control(){},key:fn=>fn.name,reveal(){}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.sync();
    const canvas=view.canvas(),{layout,info}=canvas;
    canvas.root.style.width='300px';
    const step=line=>graph.nodes.find(n=>n.line===line).id;
    const ends=()=>[...info.querySelectorAll('.uml-relation-end')];
    const select=(from,to)=>canvas.selectEdge([...layout.pairs.values()].find(p=>p.from===step(from) && p.to===step(to)));
    select(6,7);
    check(ends()[0].textContent.includes('L6:3') && ends()[1].textContent.includes('L7:3'),'same names carry the source location');
    check(info.scrollWidth<=info.clientWidth+1,'same-name buttons fit a narrow pane');
    select(3,6);
    ends()[1].click();ends()[0].click();
    canvas.flowSteps.next.click();
    check(canvas.selected===step(6),'next step follows the chosen false branch');
    select(8,8);
    check(ends().length===1 && info.textContent.includes('↻'),'one self-loop endpoint');
    ends()[0].click();
    check(ends()[0].dataset.direction==='◎','center self-loop');
  },fixture(['  update_panel(2);','  while(1);'])));

test('UML selected wire stays available beyond the peer page or filter without altering either',
  browser_required,t=>exercise_uml(t,({model})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const overview={model,by_id:new Map(),reveal(){throw Error('do not open source');}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    root.style.width='320px';
    const get=selector=>root.querySelector(selector);
    const pin=()=>get('.uml-index-pin');
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    canvas.select(update.key,true);nav.links.click();
    const links=nav.index.relations.get(update.key),layout=canvas.layout;
    const late=links[28],early=links[16];
    check(nav.items.size===20 && !nav.items.has(late.pair.key),'outside the loaded peers');
    nav.results.scrollTop=37;
    canvas.selectEdge(late.pair);
    check(pin().textContent.includes(late.peer.name) && nav.results.scrollTop===37,'show the exact off-page wire');
    check(nav.items.size===20 && !nav.items.has(late.pair.key),'do not inflate the page or count the pin');
    check(nav.panel.scrollWidth<=nav.panel.clientWidth+1,'pin fits narrow drawer');
    canvas.selectEdge(early.pair);
    const row=nav.items.get(early.pair.key).getBoundingClientRect();
    check(!pin() && row.bottom<=nav.results.getBoundingClientRect().bottom+1,'reveal existing peer locally');
    canvas.selectEdge(late.pair);
    get('.uml-index-more').click();
    check(!pin() && nav.items.get(late.pair.key).getAttribute('aria-pressed')==='true','no duplicate after loading');
    nav.query.value='no match';nav.query.dispatchEvent(new Event('input'));
    check(nav.status.textContent==='0' && !nav.items.size && pin(),'current wire remains outside filtered results');
    pin().querySelector('.uml-index-peer').click();
    check(!pin() && canvas.selected===late.peer.key,'jump from the pinned peer');
    nav.trail.back.click();
    check(pin() && canvas.edge===late.pair.key && nav.query.value==='no match','return to the selected hidden wire');
    nav.nodes.click();
    check(!pin() && canvas.layout===layout,'no stale pin in the participant list or relayout');
  }));

test('UML preview distinguishes one branch without moving the camera, selection or history',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map([[main.id,graph]]),
      request_control(){},key:fn=>fn.name,reveal(){throw Error('no source jumps on hover');}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.sync();
    const canvas=view.canvas(),nav=canvas.navigator;
    const decision=graph.nodes.find(n=>n.line===3).id;
    canvas.select(decision,true);nav.links.click();
    const links=nav.index.relations.get(decision).filter(link=>link.direction==='out');
    const frame=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale,canvas.edge,canvas.selected].join('|');
    const before=frame();
    for (const {pair} of links) {
      const row=nav.items.get(pair.key).parentElement;
      row.dispatchEvent(new PointerEvent('pointerenter'));
      const active=canvas.paths.get(pair.key);
      check(active.classList.contains('uml-peek') && canvas.scene.querySelectorAll('.diagram-edge.uml-peek').length===1,
        'preview just one outgoing relationship');
      check(canvas.cards.get(pair.from).classList.contains('uml-peek') && canvas.cards.get(pair.to).classList.contains('uml-peek'),
        'highlight both endpoints');
      check(parseFloat(getComputedStyle(active.querySelector('.diagram-ink')).strokeWidth)>3,'emphasize preview');
      row.dispatchEvent(new PointerEvent('pointerleave'));
      check(!canvas.scene.querySelector('.uml-peek'),'remove hover marks');
    }
    check(links.length===2 && frame()===before && !nav.trail.past.length,'no selection, camera or history change');
    nav.items.get(links[0].pair.key).focus();
    check(canvas.scene.querySelector('.uml-peek'),'focus also previews a relation');
    nav.close();
    check(!canvas.scene.querySelector('.uml-peek'),'closing removes stale focus');
  }));

test('UML peer history restores an incoming call, camera, and late results without relayout',
  browser_required,t=>exercise_uml(t,({model})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const overview={model,by_id:new Map(),reveal(){throw Error('peer jumps should not open source');}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    root.style.width='320px';
    const get=selector=>root.querySelector(selector);
    const peer=name=>[...nav.results.querySelectorAll('.uml-index-peer')].find(b=>b.textContent.endsWith(' '+name));
    const filter=q=>{
      nav.filter.value='in';nav.filter.dispatchEvent(new Event('change'));
      nav.query.value=q;nav.query.dispatchEvent(new Event('input'));
    };
    const state=()=>[nav.anchor,nav.filter.value,nav.query.value,nav.items.size,nav.results.scrollTop,
      canvas.edge,nav.messages.index,canvas.camera.x,canvas.camera.y,canvas.camera.scale].join('|');
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    canvas.select(update.key,true);nav.links.click();
    const index=nav.index,layout=canvas.layout;
    filter('main');
    peer('main').parentElement.querySelector('.uml-index-link').click();
    get('.uml-message-next').click();
    canvas.camera.zoom(.85);
    const initial=state();
    check(nav.anchor===update.key && nav.messages.index===1 && canvas.edge!==undefined,'incoming second call');
    peer('main').click();
    const middle=state();
    peer('boot_display').click();
    const back=get('.uml-connection-back'),next=get('.uml-connection-forward');
    check(!back.disabled && next.disabled && back.title.includes('main'),'preview destination');
    back.click();
    check(state()===middle && !next.disabled,'previous peer');
    back.click();
    check(back.disabled && state()===initial,'restore origin, exact grouped message, filter and pan');
    next.click();
    check(state()===middle && !next.disabled,'forward');
    peer('update_panel').click();
    check(next.disabled,'new detour discards the old forward trail');
    filter('on_event');
    get('.uml-index-more').click();
    nav.results.scrollTop=290;
    const page=state();
    check(nav.items.size===32 && nav.results.scrollTop>0,'expanded and scrolled');
    peer('on_event_30').click();back.click();
    check(state()===page,'expanded results restored');
    nav.close();nav.links.click();
    check(state()===page && nav.index===index && canvas.layout===layout,'reopen without relayout');
    get('.uml-focus-toggle').click();
    check(nav.trail.header.hidden,'local connections use their own reading path');
    get('.uml-focus-toggle').click();
    check(!nav.trail.header.hidden && state()===page,'restore the full diagram list after local reading');
    check(nav.panel.scrollWidth<=nav.panel.clientWidth+1,'narrow connections header');
    overview.model={...model,revision:2};view.sync();
    check(nav.index!==index && !nav.trail.past.length && !nav.trail.future.length,'discard stale trail');
  }));

test('UML peer detours leave activity stepping on the chosen branch at a join',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map([[main.id,graph]]),
      request_control(){},key:fn=>fn.name,reveal(){}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.sync();
    const canvas=view.canvas(),nav=canvas.navigator,steps=canvas.flowSteps;
    const step=line=>graph.nodes.find(n=>n.line===line).id;
    canvas.select(step(3),true);nav.links.click();
    steps.next.click();
    [...steps.choices.querySelectorAll('button')].find(b=>b.textContent.includes('L4:')).click();
    steps.next.click();
    check(canvas.selected===step(6) && !nav.trail.past.length,'step to join without recording a detour');
    nav.results.querySelector('.uml-out .uml-index-peer').click();
    check(canvas.selected!==step(6),'browse the outgoing relationship');
    nav.trail.back.click();
    check(canvas.selected===step(6),'return to the join');
    steps.previous.click();
    check(canvas.selected===step(4) && steps.choices.hidden,'return on the original branch without asking again');
  }));

test('UML node pages follow the selected source and restore an independent filtered page and scroll',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(ok,msg)=>{if (!ok) throw Error(msg);};
    const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map([[main.id,graph]]),
      request_control(){},key:fn=>fn.name,reveal(){throw Error('browsing the index must not open source');}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},
      activate(kind){view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.sync();
    const canvas=view.canvas(),nav=canvas.navigator;
    canvas.root.style.width='320px';
    const enter=text=>{nav.query.value=text;nav.query.dispatchEvent(new Event('input'));};
    const click=cls=>nav.panel.querySelector('.uml-node-'+cls).click();
    const step=line=>graph.nodes.find(n=>n.line===line).id;
    canvas.select(step(117),true);
    nav.nodes.click();
    const index=nav.index,layout=canvas.layout;
    const selected=()=>nav.results.querySelector('[aria-pressed=true]');
    const inView=()=>{
      const box=selected().getBoundingClientRect(),port=nav.results.getBoundingClientRect();
      return box.top>=port.top-1 && box.bottom<=port.bottom+1;
    };
    check(nav.items.size<=20 && selected().textContent.includes('L117:3') && inView(),'open directly on late selection');
    click('prev');
    check(!selected() && nav.items.size===20,'paging does not change the canvas');
    click('locate');
    check(selected() && inView(),'locate the off-page row');
    canvas.select(step(9),true);
    check(selected().textContent.includes('L9:3') && inView(),'canvas tracks another page');
    enter('MAIN.C L11:3 update_panel');
    check(nav.items.size===1 && nav.items.has(step(11)),'match exact line and column in arbitrary term order');
    enter('update_panel L11:30');
    check(!nav.items.size,'do not match a nearby column');
    enter('update_panel');
    nav.filter.value=index.rows.find(r=>r.node.key===step(11)).type;
    nav.filter.dispatchEvent(new Event('change'));
    click('next');
    nav.results.scrollTop=99;
    const where=()=>[...nav.items.keys(),nav.query.value,nav.filter.value,nav.results.scrollTop].join('|');
    const page=where();
    check(nav.results.scrollTop>0 && nav.filter.value,'nonempty type and scroll');
    nav.links.click();nav.nodes.click();
    check(where()===page && nav.index===index,'neighbor visit retains the node list');
    nav.close();nav.nodes.click();
    check(where()===page,'reopening restores the same list');
    nav.close();
    canvas.select(step(3),true);
    nav.nodes.click();
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join('|');
    const before=camera();
    check(!selected() && where()===page,'do not change filter when the selection is excluded');
    click('locate');
    check(!nav.query.value && !nav.filter.value && selected() && inView(),'temporary unfiltered list at selection');
    click('locate');
    check(where()===page && before===camera() && canvas.layout===layout,'restore filter without a camera jump or relayout');
    check(nav.panel.scrollWidth<=nav.panel.clientWidth+1,'narrow paging controls');
    nav.query.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(selected() && inView() && !nav.filter.value && !nav.query.value,'escape clears filter before closing');
    enter('L55');
    overview.model={...model,revision:2};view.sync();
    check(!nav.query.value && nav.index!==index,'new revision drops stale search');
  },fixture(Array.from({length:125},(_,i)=>'  update_panel('+i+');'))));

test('UML activity jumps to one call on a busy wire and back to the original statement and camera',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map([[main.id,graph]]),
      request_control(){},key:fn=>fn.name,choose(id){this.selected=id;},reveal(){}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},
      activate(kind){view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);view.sync();
    const activity=view.canvas(),actions=()=>[...activity.info.querySelectorAll('button')].filter(item=>item.textContent.includes('Show in communication'));
    activity.root.style.width='320px';
    check(!actions().length && !view.canvases.has('communication'),'no call on entry or hidden whole-application build');
    const step=graph.nodes.find(n=>n.line===7);
    activity.navigator.nodes.click();
    const input=activity.navigator.query;
    input.value='update_panel';input.dispatchEvent(new Event('input'));
    activity.select(step.id,true);
    const [outer,inner]=actions();
    check(outer.textContent.includes('update_panel() · L7:3') && inner.textContent.includes('ready() · L7:16'),'nested call choice');
    activity.camera.zoom(.83);
    const here=()=>[activity.selected,activity.camera.x,activity.camera.y,activity.camera.scale,input.value].join('|');
    const before=here();
    inner.click();
    const comm=view.canvas(),nav=comm.navigator,layout=nav.focusMode.full.layout;
    check(nav.focusMode.anchor===main.id && nav.messages.site.column===15 && nav.messages.site.line===7,'exact inner call');
    check(!view.activityBack.hidden,'return available');
    nav.messages.activity.click();
    check(view.canvas()===activity && here()===before && document.activeElement===inner,'same step, filter, focus and camera');
    activity.select(graph.nodes.find(n=>n.line===7 && n.id!==step.id).id,true);
    const at=here(),action=actions()[0];
    check(actions().length===1,'second touching statement only');
    action.click();
    check(nav.messages.index===3 && nav.messages.site.args==='4' && nav.focusMode.full.layout===layout,'reuse full diagram and choose the fourth site');
    view.activityBack.click();
    check(here()===at && document.activeElement===action,'return restores the exact second statement');
    activity.select(graph.nodes.find(n=>n.name==='helper_54();').id,true);
    actions()[0].click();
    check(nav.focusMode.pager.page>0 && nav.messages.site.name==='helper_54','target wire is on a later page');
    overview.model={...model,revision:2};view.sync();
    check(view.activityBack.hidden,'revision change drops stale return');
  },fixture(['  update_panel(ready());update_panel(4);',...Array.from({length:55},(_,i)=>'  helper_'+i+'();')])));

test('UML message guards resolve lexical decisions, including for initializers and switch cases',()=>{
  const {main,graph}=fixture(['  if (x) { for(int i=0;i<5;i++){switch(i){ case 1: case 2: update_panel(i);break; default: update_panel(38);}}}']);
  const call=main.calls.at(-2);
  const targets=call.guards.map(guard=>activity_guard(graph,call,guard));
  assert.deepEqual(targets.map(({decision})=>decision.control),['if','for','switch']);
  assert.ok(targets.every(hit=>hit.step===targets[0].step));
  assert.notEqual(targets[1].decision.column,call.guards[1].column);
  const changed={...call,guards:call.guards.map(item=>({...item}))};
  changed.guards[0].branch='false';
  assert.equal(activity_guard(graph,changed,changed.guards[0]),undefined);
  const otherGraph={...graph,nodes:graph.nodes.map(n=>n.control==='switch'?{...n,column:n.column+1}:n)};
  assert.equal(activity_guard(otherGraph,call,call.guards[2]),undefined);
  assert.equal(activity_guard(graph,call,main.calls.at(-1).guards[2]),undefined);
});

test('UML checks a nested condition from the exact communication site, toggles statement and returns',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const overview={model,selected:main.id,by_id:new Map([[main.id,main]]),charts:new Map(),
      request_control(){},key:fn=>fn.name,choose(id){this.selected=id;},reveal(){}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},
      activate(kind){view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,dir=nav.directory;
    canvas.root.style.width='320px';
    const grouped=[...canvas.layout.pairs.values()].find(p=>p.from===main.id && p.links.length===4);
    canvas.selectEdge(grouped);
    dir.trigger.click();
    dir.query.value='update_panel';
    dir.query.dispatchEvent(new Event('input'));
    canvas.camera.zoom(.91);
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale,dir.query.value,canvas.edge].join('|');
    const frame=camera();
    const opposite=canvas.info.querySelector('[data-message="3"]');
    const [outer,inner]=opposite.querySelectorAll('.uml-guard-jump');
    check(inner.title.includes('False') && inner.title.includes('L7:17'),'branch and column visible');
    check(!opposite.querySelector('.uml-guard-jump.macro') && opposite.querySelector('.diagram-guard.macro'),'macros stay labels');
    inner.click();
    const activity=view.canvas();
    check(view.kind==='activity' && !activity.data && view.guardJump.hidden,'wait for requested graph');
    overview.charts.set(main.id,graph);view.sync();
    const step=()=>activity.data.nodes.get(activity.selected);
    check(step().kind==='decision' && step().column===16 && step().line===7,'inner decision, not earlier same-name test');
    const arms=()=>activity.root.querySelectorAll('.diagram-edge.uml-traced');
    check(arms().length===1 && arms()[0].dataset.arm==='no','show only the actual outgoing branch');
    check(view.guardJump.textContent.includes('False') && view.guardJump.textContent.endsWith('L7:52'),'selected call destination');
    activity.camera.zoom(1.21);
    const scale=activity.camera.scale;
    view.guardJump.click();
    check(step().column===51 && step().line===7 && step().kind==='step','show message statement');
    check(!arms().length,'no stale arm at the statement');
    check(view.guardJump.textContent.endsWith('L7:17'),'switch back to decision');
    view.guardJump.click();
    check(step().column===16 && scale===activity.camera.scale,'retain reading scale');
    view.messageBack.click();
    check(camera()===frame && nav.messages.index===3 && document.activeElement===inner,'correct row and original guard focus');
    check(canvas.info.scrollWidth<=canvas.info.clientWidth+1,'guard labels wrap');
    outer.click();
    check(step().line===7 && step().column===2 && view.guardJump.textContent.includes('True'),'outer decision');
    check(arms().length===1 && arms()[0].dataset.arm==='yes','outer branch, not inner branch');
    view.messageBack.click();
    overview.charts.set(main.id,{...graph,nodes:graph.nodes.map(n=>n.column===16?{...n,column:17}:n)});
    inner.click();
    check(!step() && view.guardJump.hidden && view.feedback.textContent.includes('No matching activity decision'),'no stale guess');
    view.messageBack.click();
    nav.messages.activity.click();
    check(step().column===51 && view.guardJump.hidden,'normal open still targets the statement');
    view.messageBack.click();
    canvas.select(main.id);
    inner.click();
    check(view.kind==='communication','detached control ignored');
  },fixture(['  if (online) { if (ready()) update_panel(3); else update_panel(CONFIG_PANEL); }'])));

test('UML communication opens the exact activity statement and returns without changing the message filter or camera',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const overview={model,selected:-1,by_id:new Map([[main.id,main]]),charts:new Map(),
      request_control(){},key:fn=>fn.name,choose(id){this.selected=id;},reveal(){}};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},
      activate(kind){view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),{navigator:nav,camera,layout}=canvas,{directory:dir}=nav;
    const pick=text=>{
      dir.query.value=text;dir.query.dispatchEvent(new Event('input'));
      dir.results.querySelector('.uml-site').click();
    };
    dir.trigger.click();
    pick('main.c update_panel L7:19');
    canvas.root.style.width='320px';nav.focusMode.resize();
    const list=nav.messages.list;
    const position=list.querySelector('[aria-current]').getBoundingClientRect();
    check(position.bottom<=list.getBoundingClientRect().bottom+1,'selected row remains visible after wrapping');
    camera.zoom(.87);
    const here=()=>[camera.x,camera.y,camera.scale,dir.query.value,nav.messages.index,canvas.edge].join('|');
    const initial=here(),open=()=>canvas.info.querySelector('.uml-show-activity').click();
    check(nav.messages.index===3 && canvas.info.scrollWidth<=canvas.info.clientWidth+1,'exact fourth message on narrow pane');
    open();
    const activity=view.canvas();
    check(overview.selected===main.id && !activity.data && !view.messageBack.hidden,'owner requested, chart loading');
    overview.charts.set(main.id,graph);view.sync();
    const step=()=>activity.data.nodes.get(activity.selected);
    check(step().name==='update_panel(4);','touching ranges use exclusive end columns');
    activity.select(graph.entry,true);
    view.messageBack.click();
    check(canvas===view.canvas() && canvas.layout===layout && here()===initial,'preserve message and drawing');
    check(document.activeElement===nav.messages.activity,'restore keyboard focus');
    pick('main.c ready L3');
    open();
    check(step().kind==='decision','single call inside a condition');
    view.messageBack.click();
    overview.charts.set(main.id,{...graph,nodes:graph.nodes.map(n=>n.kind==='decision'?{...n,endColumn:4}:n)});
    open();
    check(!step() && view.feedback.textContent.includes('No matching activity node'),'never highlight an unrelated statement');
    view.messageBack.click();
    check(!view.feedback.textContent,'matching notice is scoped to the linked activity');
    overview.charts.set(main.id,{...graph,nodes:[],edges:[]});
    open();view.messageBack.click();
    check(view.kind==='communication' && view.messageBack.hidden,'return even without a usable chart');
    overview.charts.delete(main.id);
    open();
    overview.model={...model,revision:2};view.sync();
    check(view.messageBack.hidden && !view.pendingFocus,'drop stale target while waiting');
  },fixture(['  update_panel(3);update_panel(4);'])));

test('UML full message hops preview one direction, preserve duplicate sites and return to the exact reading position',
  browser_required,t=>exercise_uml(t,({model})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const reveals=[],overview={model,by_id:new Map(),reveal:(row,preserve)=>reveals.push({row,preserve})};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),{navigator:nav,root,layout,camera}=canvas,{directory:dir}=nav;
    root.style.width='320px';
    const search=text=>{dir.query.value=text;dir.query.dispatchEvent(new Event('input'));};
    const escape=()=>dir.query.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    const chosen=()=>dir.results.querySelector('[aria-current=step]');
    const click=()=>dir.results.querySelector('.uml-site').click();
    dir.trigger.click();
    check(dir.positions===dir.index.positions,'full message positions already indexed');
    search('push_pixels L2');click();
    const original=dir.selected;
    check(dir.up.textContent.includes('35') && dir.down.textContent.includes('1'),'counts sites at the correct end');
    dir.up.click();
    check(dir.rows.length===35 && dir.results.childElementCount===20 && !chosen(),'only direct incoming sites, paged');
    check(reveals.length===1 && dir.selected===original && document.activeElement===dir.query,'no jump on preview');
    search('main.c L6');click();
    check(dir.path.textContent.includes('main → update_panel → push_pixels') && dir.up.disabled,'chain order');
    check(root.scrollWidth<=root.clientWidth+1 && dir.panel.scrollWidth<=dir.panel.clientWidth+1,'narrow path and controls');
    const repeated=dir.selected;
    check(repeated.row.args==='2' && nav.messages.index===1,'second call selected');
    const {x,y,scale}=camera,width=canvas.viewport.clientWidth;
    dir.down.click();click();
    check(dir.selected===original && dir.rows.length===1,'only outgoing evidence from the receiver');
    dir.down.click();click();
    check(dir.down.disabled && dir.path.textContent.includes('update_panel → push_pixels → flush'),'leaf reached');
    dir.back.click();
    check(dir.selected===original && chosen() && dir.rows.length===1,'back to scoped selection');
    root.style.width='640px';
    dir.back.click();
    check(dir.selected===repeated && nav.messages.index===1 && dir.query.value==='main.c L6','restore exact message and filter');
    check(camera.x===x+(canvas.viewport.clientWidth-width)/2 && camera.y===y && camera.scale===scale &&
      reveals.at(-1).preserve,'restore viewport-relative camera and editor');
    escape();
    check(dir.rows.length===35 && !dir.query.value,'clear query within this hop');
    dir.next.click();
    const row=dir.results.lastElementChild;
    row.querySelector('.uml-site').click();
    const site=dir.selected,scroll=dir.results.scrollTop;
    nav.focusMode.toggle.click();
    nav.links.click();
    nav.query.value='unrelated';
    nav.query.dispatchEvent(new Event('input'));
    nav.focusMode.toggle.click();
    check(!dir.panel.hidden && nav.panel.hidden && dir.selected===site && dir.start===20 &&
      dir.results.scrollTop===scroll,'return to the original directory even after searching local connections');
    dir.down.click();
    escape();
    check(dir.selected===site && dir.start===20 && dir.results.scrollTop===scroll,'restore page and list position');
    escape();
    check(dir.selected===original && dir.query.value==='push_pixels L2' && dir.back.hidden,'return to global result');
    check(layout===canvas.layout && reveals.at(-1).row===original.row,'no relayout and source follows');
    dir.up.click();
    overview.model=undefined;view.sync();
    check(!dir.steps.length && !dir.future.length && dir.hops.hidden && !dir.index,'discard old messages when the graph changes');
  }));

test('UML full message trail follows only contiguous edges, survives a virtual redraw and revisits exact occurrences',
  browser_required,t=>exercise_uml(t,async ({model})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    model.functions=model.functions.filter(fn=>!fn.name.startsWith('on_event_'));
    const sources=[],overview={model,by_id:new Map(),reveal:row=>sources.push(row)};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),{navigator:nav,root,camera}=canvas,{directory:dir}=nav;
    const search=value=>{dir.query.value=value;dir.query.dispatchEvent(new Event('input'));};
    const select=()=>dir.results.querySelector('.uml-site').click();
    const traced=key=>canvas.paths.get(key)?.classList.contains('uml-traced');
    const route=()=>root.querySelectorAll('.diagram-edge.uml-traced').length;
    root.style.width='960px';
    dir.trigger.click();
    search('update_panel L6');select();
    const first=canvas.edge;
    dir.down.click();select();
    const second=canvas.edge;
    dir.down.click();select();
    camera.zoom(.6);
    await Promise.resolve();
    check(dir.path.title==='main → update_panel → push_pixels → flush','long route includes the original source');
    check(traced(first) && traced(second) && !traced(canvas.edge),'previous segments only');
    check(getComputedStyle(canvas.paths.get(first).querySelector('.diagram-ink')).opacity==='0.78','accent beats default dimming');
    const previous=canvas.paths.get(first);
    canvas.drawn=undefined;canvas.paint();await Promise.resolve();
    check(previous!==canvas.paths.get(first) && traced(first) && traced(second),'virtualization keeps the trace');
    const leaf=dir.selected;
    dir.back.click();dir.back.click();
    check(dir.selected.row.line===6 && !dir.forward.hidden && dir.back.hidden && !route(),'back to exact start');
    dir.forward.click();await Promise.resolve();
    check(canvas.edge===second && traced(first) && !dir.forward.hidden,'forward replays the first step');
    nav.focusMode.toggle.click();nav.links.click();
    check(!route() && dir.panel.hidden,'local graph has its own emphasis');
    root.style.width='336px';
    nav.focusMode.toggle.click();
    await Promise.resolve();
    check(traced(first) && !dir.forward.hidden && !dir.panel.hidden,'return to full restores trace and forward history');
    const box=canvas.layout.positions.get(nav.anchor);
    check(camera.x+box.x*camera.scale>=0 && camera.x+(box.x+box.w)*camera.scale<=canvas.viewport.clientWidth,
      'keep the selected endpoint readable after a split shrinks');
    check(dir.panel.scrollWidth<=dir.panel.clientWidth+1,'back and forward fit together in a narrow split');
    root.style.width='960px';
    dir.forward.click();await Promise.resolve();
    check(dir.selected===leaf && sources.at(-1)===leaf.row && camera.scale===.6 && route()===2,'restore exact leaf and zoom');
    dir.back.click();
    dir.up.click();search('boot_display');select();
    await Promise.resolve();
    check(dir.forward.hidden && !traced(first) && traced(second) && route()===1,'direction switch excludes sibling and drops future');
    dir.back.click();
    check(!dir.forward.hidden,'can revisit a different parent');
    dir.forward.click();
    check(dir.query.value==='boot_display' && dir.selected.row.args==='0','revisit filtered occurrence');
    dir.up.click();select();
    check(dir.path.title==='main → boot_display → update_panel → push_pixels','upstream still reads sender to receiver');
    dir.back.click();
    dir.back.click();dir.back.click();
    search('update_panel L4');select();
    check(dir.forward.hidden && dir.selected.row.line===4,'new occurrence starts a new branch');
    dir.down.click();select();dir.trigger.click();
    check(!route() && !dir.trace.pairs,'closing the directory removes annotations');
  }));

test('UML full diagram finds an exact call anywhere, synchronizes its endpoints and follows the reader across pages',
  browser_required,t=>{
    const input=fixture(['  update_panel(3); update_panel(4);']);
    const fn=input.model.functions.find(fn=>fn.id===input.main.id),source=fn.calls.find(site=>site.line===7);
    for (let i=0;i<2000;i++) fn.calls.push({...source,id:'extra-'+i,line:100+i,args:'frame'});
    return exercise_uml(t,({model,main})=>{
      const check=(value,reason)=>{if (!value) throw Error(reason);};
      const reveals=[],overview={model,by_id:new Map(),reveal:(row,preserve)=>reveals.push({row,preserve})};
      const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
      document.querySelector('main').append(view.root);
      view.communication.click();
      const canvas=view.canvas(),{navigator:nav,layout,root}=canvas;
      const {directory:dir}=nav;
      root.style.width='320px';
      const search=text=>{dir.query.value=text;dir.query.dispatchEvent(new Event('input'));};
      const key=key=>dir.query.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
      const chosen=()=>dir.results.querySelector('[aria-current=step]');
      const get=selector=>root.querySelector(selector);
      check(!dir.index,'no search costs until the first request');
      dir.trigger.click();
      const index=dir.index;
      check(!nav.index && dir.results.childElementCount===20 && index.rows.length>2000,'bounded independent message page');
      check(document.activeElement===dir.query,'ready for typing');
      search('src/main.c L7');
      const first=dir.results.firstElementChild,second=first.nextElementSibling;
      search('src/main.c L7 update_panel');
      check(dir.results.childElementCount===2 && first===dir.results.firstElementChild && !reveals.length,'reuse rows with identical matches');
      second.querySelector('.uml-site').click();
      check(chosen()===second && nav.anchor===main.id && canvas.edge!==undefined,'selected second call');
      check(reveals.at(-1).row.line===7 && reveals.at(-1).row.args==='4' && reveals.at(-1).preserve,'exact second location');
      check(get('.uml-message-count').textContent==='4 / 2004','absolute position in evidence');
      const frame=canvas.camera.y;
      second.querySelectorAll('.uml-endpoint')[1].click();
      check(canvas.camera.y!==frame && canvas.data.nodes.get(nav.anchor).name==='update_panel','destination in a narrow split');
      check(root.scrollWidth<=root.clientWidth+1 && dir.results.scrollWidth<=dir.results.clientWidth+1,'narrow controls');
      nav.focusMode.toggle.click();
      check(dir.panel.hidden && nav.anchor!==main.id,'focus chosen endpoint');
      nav.focusMode.toggle.click();
      check(!dir.panel.hidden && dir.query.value.endsWith('update_panel') && chosen()===second,'return preserves results');
      get('.uml-message-prev').click();
      check(chosen()===first,'inspector moves the full index selection');
      key('ArrowDown');check(chosen()===second,'next result');
      search('main.c frame');
      check(!chosen() && dir.results.childElementCount===20 && dir.status.textContent.includes('2000'),'no stale selection');
      const count=reveals.length;
      second.querySelector('.uml-site').click();
      check(reveals.length===count,'no jump from detached buttons');
      dir.next.click();
      check(dir.start===20 && reveals.length===count,'paging does not select');
      key('Enter');check(reveals.at(-1).row.line===120 && chosen()===dir.results.firstElementChild,'open first visible result');
      key('ArrowUp');check(dir.start===0 && reveals.at(-1).row.line===119,'walk backwards across a page');
      get('.uml-message-next').click();
      check(dir.start===20 && chosen()===dir.results.firstElementChild,'reader walks across an index page');
      search('missing');
      check(get('.uml-directory .uml-index-empty') && !chosen(),'empty search still keeps the diagram');
      key('Escape');
      check(chosen()?.textContent.includes('L120:') && !dir.query.value,'escape reveals selection in full list');
      key('Escape');
      check(dir.panel.hidden && document.activeElement===dir.trigger,'close and restore button focus');
      dir.trigger.click();
      check(dir.index===index && canvas.layout===layout,'reuse immutable graph and message index');
      overview.model=undefined;view.sync();
      check(!dir.index && dir.panel.hidden && !dir.results.childElementCount,'release stale graph');
    },input);
  });

test('UML message navigation preserves the exact occurrence through filters, full view and participant history',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),reveals=[],locations=[];
    const overview={model,by_id:new Map(),reveal:(row,preserve)=>reveals.push({row,preserve})};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},locate:(kind,item)=>locations.push(item),onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    const get=selector=>root.querySelector(selector);
    const current=()=>get('.uml-message-list [aria-current=step]');
    const index=()=>get('.uml-message-count').textContent;
    const toggle=()=>get('.uml-focus-toggle').click();
    const scope=key=>get('.uml-directions [data-scope="'+key+'"]').click();
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    const call=[...canvas.layout.pairs.values()].find(p=>p.from===main.id && p.to===update.key);
    canvas.select(update.key);
    canvas.selectEdge(call);
    const next=get('.uml-message-next'),prev=get('.uml-message-prev');
    check(index()==='1 / 2' && prev.disabled && !next.disabled && !reveals.length,'no unsolicited jump');
    next.click();
    check(index()==='2 / 2' && next.disabled && current().textContent.includes('L6:'),'second source site selected');
    check(reveals.at(-1).row.line===6 && reveals.at(-1).preserve,'stepping retains webview focus');
    history.go(-1);check(index()==='1 / 2','back to first message in full diagram');
    history.go(1);check(index()==='2 / 2','forward to second message in full diagram');
    toggle();scope('in');
    check(index()==='2 / 2','same occurrence in local diagram');
    prev.click();
    check(index()==='1 / 2' && reveals.at(-1).row.line===4,'previous site');
    scope('out');check(!current(),'filtered message not shown');
    scope('in');check(index()==='1 / 2','recover same site when filter is cleared');
    nav.focus(canvas.data.nodes.get(main.id));
    canvas.selectEdge(canvas.layout.pairs.get(call.key));
    next.click();
    check(index()==='2 / 2','opposite endpoint reads second occurrence');
    get('.uml-path-back').click();
    check(index()==='1 / 2','parent remembers its own occurrence');
    toggle();
    check(index()==='2 / 2','home site restored separately');
    const first=get('.uml-message-list .pan-link');
    const openSource=[...first.querySelectorAll('button')].find(button=>button.textContent==='Open source');
    openSource.click();
    check(index()==='1 / 2' && !reveals.at(-1).preserve,'explicit open moves the cursor and activates source');
    first.nextElementSibling.querySelector('button:last-child').click();
    check(index()==='2 / 2' && locations.at(-1).row.line===6,'panorama receives the exact chosen occurrence');
    const single=[...canvas.layout.pairs.values()].find(p=>p.links.length===1);
    canvas.selectEdge(single);
    check(!get('.uml-message-bar') && !!get('.pan-link'),'single messages retain the simple inspector');
    const opened=reveals.length;
    openSource.click();
    check(reveals.length===opened,'detached message rows cannot jump');
  }));

test('UML wire picker seeks exact columns or ordinals without losing filters, camera or history',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),sources=[];
    const view=ZephyrSourceUmlView.mount({overview:{model,reveal:row=>sources.push(row)},t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,{root}=canvas;
    const get=selector=>root.querySelector(selector);
    const open=()=>{get('.uml-message-count').click();return get('.uml-message-picker[open]');};
    const here=()=>get('.uml-message-count').textContent;
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join(',');
    const search=(field,value)=>{field.value=value;field.dispatchEvent(new Event('input'));};
    const hits=()=>root.querySelectorAll('.uml-message-picker[open] .uml-message-hit');
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    const pair=[...canvas.layout.pairs.values()].find(p=>p.from===main.id && p.links.length>20);
    canvas.select(update.key);
    nav.links.click();
    search(nav.query,'main');
    canvas.selectEdge(pair);
    canvas.camera.zoom(1.23);
    const frame=camera(),layout=canvas.layout;
    let picker=open();
    check(hits().length===20 && hits()[0].hasAttribute('aria-current'),'bound initial page to source order');
    const lookup=nav.messages.state.lookup;
    const press=key=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    press('ArrowUp');press('ArrowDown');
    check(document.activeElement===hits()[0],'keyboard preview crosses page boundary');
    check(hits()[0].textContent.includes('#21') && !sources.length,'preview has no side effects');
    const stale=hits()[0];
    search(picker.querySelector('input'),'#0');
    check(!hits().length && picker.querySelector('.uml-index-empty'),'out-of-range ordinal');
    stale.click();
    check(picker.open && !sources.length,'ignore stale results');
    picker.querySelector('[aria-label="Close"]').click();
    check(here()==='1 / 48' && camera()===frame && !sources.length,'cancel leaves exact position');
    picker=open();
    search(picker.querySelector('input'),'main.c update_panel(4) L7:3');
    check(!hits().length,'same-line mismatched arguments');
    search(picker.querySelector('input'),'MAIN.C update_panel(4) L7:20');
    check(hits().length===1 && hits()[0].textContent.includes('L7:20'),'choose exact column');
    hits()[0].click();
    check(!picker.open && here()==='4 / 48' && sources.at(-1).column===19,'open correct occurrence');
    check(nav.messages.state.lookup===lookup && nav.query.value==='main' && camera()===frame &&
      canvas.layout===layout && canvas.edge===pair.key,'reuse search and preserve diagram');
    history.go(-1);check(here()==='1 / 48','history records selection only');
    history.go(1);check(here()==='4 / 48','return to chosen column');
    get('.uml-focus-toggle').click();
    get('[data-scope=in]').click();
    if (nav.panel.hidden) nav.links.click();
    search(nav.query,'main update_panel(1)');
    get('.uml-index-link').click();
    check(here()==='1 / 23','matched sites only');
    picker=open();
    search(picker.querySelector('input'),'#22');
    check(hits().length===1 && hits()[0].innerText.includes('L48:3'),'ordinal within matches only');
    hits()[0].click();
    check(here()==='22 / 23' && sources.at(-1).line===48,'jump to correct matching row');
    picker=open();
    check(hits().length===3 && hits()[1].hasAttribute('aria-current'),'reopen current page');
    search(picker.querySelector('input'),'update_panel(2)');
    check(!hits().length,'search does not escape filter');
    picker.close();
    get('.uml-message-range').click();
    check(here()==='45 / 48','preserve absolute index on range change');
  },fixture(['  update_panel(3); update_panel(4);',...Array.from({length:44},(_,i)=>'  update_panel('+(i%2?2:1)+');')])));

test('UML repeated calls page in source order including columns, without rebuilding the diagram',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const reveals=[];
    const overview={model,by_id:new Map(),reveal:row=>reveals.push(row)};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history:{visit(){}},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),root=canvas.root,layout=canvas.layout;
    const get=selector=>root.querySelector(selector);
    const pair=[...layout.pairs.values()].find(p=>p.from===main.id && p.links.length>20);
    pair.links.reverse();
    const original=pair.links[0];
    canvas.selectEdge(pair);
    const next=get('.uml-message-next'),prev=get('.uml-message-prev');
    const press=key=>next.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    const at=()=>get('.uml-message-count').textContent;
    check(root.querySelectorAll('.uml-message-list .pan-link').length===20 && at()==='1 / 44','bounded initial page');
    next.click();next.click();next.click();
    check(reveals[1].line===7 && reveals[2].line===7 && reveals[1].column<reveals[2].column,'same-line calls by column');
    get('.uml-message-page').click();
    check(at()==='21 / 44','next page');
    prev.click();
    check(at()==='20 / 44','back across a page boundary');
    root.style.width='320px';
    press('End');
    check(at()==='44 / 44' && next.disabled && reveals.at(-1).line===47,'last occurrence');
    press('ArrowUp');check(at()==='43 / 44','previous from keyboard');
    press('ArrowDown');check(at()==='44 / 44','next from keyboard');
    press('Home');check(at()==='1 / 44' && prev.disabled,'first from keyboard');
    check(pair.links[0]===original && layout===canvas.layout,'preserve projection identity and evidence order');
    check(root.scrollWidth<=root.clientWidth+1,'narrow viewport');
  },fixture(['  update_panel(3); update_panel(4);',...Array.from({length:40},(_,i)=>'  update_panel('+(5+i)+');')])));

test('UML direction controls coordinate the canvas, connections, selected messages and reading history',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),messages=[];
    const overview={model,by_id:new Map(),reveal:row=>messages.push(row)};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},locate(){},onKind:()=>view.sync(),save(){}});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    const get=selector=>root.querySelector(selector),all=selector=>[...root.querySelectorAll(selector)];
    const picker=key=>get('.uml-directions [data-scope="'+key+'"]');
    const active=()=>get('.uml-directions [aria-pressed=true]').dataset.scope;
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join(',');
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    root.style.width='320px';
    canvas.select(update.key);
    const full=canvas.layout,before=camera();
    get('.uml-focus-toggle').click();
    check(picker('in').textContent==='Upstream 34' && picker('out').textContent==='Downstream 1','unique peers');
    check(picker('all').textContent==='All 35' && active()==='all','default all');
    check(root.scrollWidth<=root.clientWidth+1,'narrow direction strip');
    nav.links.click();
    check(nav.filter.hidden,'only one direction control');
    picker('in').click();
    check(nav.status.textContent==='34' && canvas.data.nodes.size===35,'drawer follows upstream');
    const calls=all('.uml-index-relation').find(row=>row.querySelector('.uml-index-peer').textContent.includes('main'));
    calls.querySelector('.uml-index-link').click();
    canvas.camera.zoom(1.3);
    canvas.viewport.dispatchEvent(new WheelEvent('wheel',{deltaY:21,deltaX:-8}));
    const position=camera(),selected=canvas.edge;
    picker('out').click();
    check(!canvas.edge && canvas.selected===update.key && canvas.data.nodes.size===2,'hidden message leaves anchor selected');
    check(nav.status.textContent==='1' && !!get('.uml-index-relation.uml-out'),'only downstream messages');
    check(get('.uml-path').hidden,'filter is not a participant hop');
    history.go(-1);
    check(active()==='in' && canvas.edge===selected && position===camera(),'history returns to selected input');
    history.go(1);
    check(active()==='out' && canvas.selected===update.key,'forward restores output');
    picker('in').click();
    check(canvas.edge===selected && position===camera(),'restore selected input and viewport');
    all('.pan-inspector .pan-link')[1].querySelector('button').click();
    check(messages.at(-1).id===main.calls.find(c=>c.line===6).id,'second call site still opens');
    nav.focus(canvas.data.nodes.get(main.id));
    check(active()==='all' && picker('in').disabled && canvas.data.nodes.size===4,'leaf shows the actual connection');
    get('.uml-path-back').click();
    check(active()==='in' && canvas.edge===selected && position===camera(),'parent restores filter and message');
    picker('all').click();
    check(canvas.edge===selected && nav.status.textContent==='35','retain a message present in both views');
    get('.uml-focus-toggle').click();
    check(canvas.layout===full && before===camera() && !nav.filter.hidden,'full diagram and drawer restored');
    check(get('.uml-focus-bar').hidden,'direction controls only in local mode');
  }));

test('UML full hub pages limit wires but keep off-page site jumps, directions and history',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),sources=[];
    const view=ZephyrSourceUmlView.mount({overview:{model,reveal:row=>sources.push(row)},t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,{focusMode:focus}=nav;
    const {prev,next,range,toggle}=focus.pager,full=canvas.layout;
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    canvas.root.style.width='320px';
    canvas.select(update.key);focus.toggle.click();
    check(prev.disabled && !next.disabled && range.textContent==='1–6 / 303','initial neighborhood');
    check(canvas.data.nodes.size===7 && canvas.layout.pairs.size===6,'limit drawing, not the searchable list');
    check(canvas.root.scrollWidth<=canvas.root.clientWidth+1,'no horizontal overflow');
    next.click();
    check(range.textContent==='7–12 / 303' && canvas.selected===update.key,'next peers with same anchor');
    nav.links.click();
    check(nav.status.textContent==='303','off-page links searchable');
    const mainRow=[...nav.results.querySelectorAll('.uml-index-relation')].find(row=>row.textContent.includes('main'));
    if (canvas.data.nodes.has(main.id)) prev.click();
    check(!canvas.data.nodes.has(main.id),'main is off-page');
    mainRow.querySelector('.uml-index-link').click();
    check(canvas.data.nodes.has(main.id) && nav.messages.length===2,'jump reveals the full relation');
    nav.messages.next.click();
    const page=range.textContent,edge=canvas.edge;
    check(sources.at(-1).line===6,'real second location');
    toggle.click();
    check(canvas.data.nodes.size===304 && range.hidden && canvas.edge===edge,'show all retains wire');
    toggle.click();
    check(range.textContent===page && canvas.data.nodes.size===7 && nav.messages.index===1,'return to selected site');
    next.click();history.go(-1);
    check(canvas.edge===edge && nav.messages.index===1 && range.textContent===page,'history restores page and site');
    next.click();
    const original=range.textContent;
    nav.query.value='main L6:3';nav.query.dispatchEvent(new Event('input'));
    check(canvas.data.nodes.size===2 && focus.pager.root.hidden && nav.messages.index===1,'search across pages');
    nav.query.value='';nav.query.dispatchEvent(new Event('input'));
    check(range.textContent===original && canvas.selected===update.key,'clear restores the original group');
    focus.choices[2].control.click();
    check(focus.pager.root.hidden && canvas.data.nodes.size===2,'single downstream peer');
    focus.choices[1].control.click();
    check(!focus.pager.root.hidden && range.textContent===original && sources.length===1,'switch back without opening source');
    focus.toggle.click();
    check(canvas.layout===full,'full layout reused');
  },fixture([],300)));

test('UML local search narrows the graph, jumps to a specific call and restores a paged list and camera',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),sources=[];
    const view=ZephyrSourceUmlView.mount({overview:{model,reveal:row=>sources.push(row)},t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    const get=selector=>root.querySelector(selector);
    const search=text=>{
      nav.query.value=text;
      nav.query.dispatchEvent(new Event('input'));
    };
    const key=key=>nav.query.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join(',');
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    root.style.width='320px';
    canvas.select(update.key);
    get('.uml-focus-toggle').click();
    get('[data-scope=in]').click();
    nav.links.click();
    search('ON_EVENT');
    check(canvas.data.nodes.size===33 && nav.status.textContent==='32 / 34','matched subset of upstream');
    get('.uml-index-more').click();
    nav.results.scrollTop=nav.results.scrollHeight;
    const top=nav.results.scrollTop;
    nav.results.lastElementChild.querySelector('.uml-index-peer').click();
    check(!nav.query.value,'new participant starts unfiltered');
    get('.uml-path-back').click();
    check(nav.query.value==='ON_EVENT' && nav.items.size===32 && top>0 && nav.results.scrollTop===top,'return at the same page');
    search('main L6:3');
    check(canvas.data.nodes.size===2 && canvas.data.nodes.has(main.id) && canvas.data.edges.length===2,'keep both calls');
    check(get('.uml-index-link').innerText.includes('L6:3'),'preview precise site');
    get('.uml-index-link').click();
    const relation=canvas.edge;
    check(get('.uml-message-count').textContent==='1 / 1' && !sources.length,'choose without moving the editor');
    get('.uml-message-list [aria-current] button').click();
    check(sources.at(-1).line===6,'open matched source');
    canvas.camera.zoom(1.2);
    const position=camera();
    get('.uml-index-peer').click();
    get('.uml-path-back').click();
    check(nav.query.value==='main L6:3' && canvas.edge===relation && camera()===position,'restore search and camera');
    check(get('.uml-message-count').textContent==='1 / 1' && get('.uml-message-list [aria-current]').innerText.includes('L6:3'),'restore occurrence');
    get('[data-scope=out]').click();
    check(!nav.query.value && nav.status.textContent==='1','separate query for each direction');
    get('[data-scope=in]').click();
    check(nav.query.value==='main L6:3' && canvas.edge===relation && camera()===position,'restore upstream frame');
    search('src/main.c update_panel(1) L6');
    check(get('.uml-index-empty') && canvas.data.nodes.size===1 && !canvas.edge,'no matching across separate calls');
    search('MAIN update_panel(1)');
    key('Enter');
    check(canvas.edge===relation && get('.uml-message-count').textContent==='1 / 1','match by actual call');
    key('Escape');
    check(!nav.query.value && !nav.panel.hidden && canvas.data.nodes.size===35,'clear without closing');
    get('[data-scope=out]').click();
    search('push_pixels');
    check(nav.status.textContent==='1 / 1' && !!get('.uml-index-relation.uml-out'),'search follows downstream');
    check(root.scrollWidth<=root.clientWidth+1,'narrow results fit');
    nav.close();
    check(nav.panel.hidden && !nav.query.value,'no hidden filters');
  }));

test('UML message search previews a unique pair, steps only through matches and returns to the original reading position',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),sources=[];
    const view=ZephyrSourceUmlView.mount({overview:{model,reveal:row=>sources.push(row)},t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    const get=selector=>root.querySelector(selector);
    const search=value=>{nav.query.value=value;nav.query.dispatchEvent(new Event('input'));};
    const click=selector=>get(selector).click();
    const at=()=>get('.uml-message-count').textContent;
    const here=()=>get('.uml-message-list [aria-current]').textContent;
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join(',');
    const update=[...canvas.data.nodes.values()].find(n=>n.name==='update_panel');
    root.style.width='320px';
    canvas.select(update.key);
    click('.uml-focus-toggle');
    click('[data-scope=in]');
    nav.links.click();
    const pair=[...canvas.layout.pairs.values()].find(p=>p.from===main.id);
    canvas.selectEdge(pair);
    click('.uml-message-next');
    canvas.camera.zoom(1.23);
    const position=camera();
    check(at()==='2 / 46' && sources.length===1,'baseline');
    search('main L1');
    search('main L1:4');
    check(!canvas.edge,'partial location can temporarily miss');
    search('main L10:3');
    check(canvas.edge===pair.key && at()==='1 / 1' && here().includes('L10:3'),'preview without a second click');
    check(get('.uml-index-link').innerText.includes('Matched 1 / 46'),'one hit in a grouped relationship');
    check(canvas.edgeCaption(canvas.layout.pairs.get(pair.key))==='Hits 1/46','wire reports the matched fraction');
    const oldLayout=canvas.layout,row=get('.uml-message-list [aria-current]');
    search('main.c L10:3');
    check(oldLayout===canvas.layout && row===get('.uml-message-list [aria-current]'),'same result retains diagram and inspector');
    search('main update_panel(1)');
    check(at().endsWith('/ 23') && sources.length===1,'preview does not move editor');
    click('.uml-index-link');
    check(at()==='1 / 23' && here().includes('L4:5'),'start from first match');
    click('.uml-message-next');
    check(at()==='2 / 23' && sources.at(-1).line===7,'skip unrelated L6');
    get('.uml-message-next').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));
    check(at()==='23 / 23' && sources.at(-1).line===49,'page through filtered source order');
    click('.uml-message-range');
    check(at()==='45 / 46' && here().includes('L49:3'),'same absolute call in all messages');
    click('.uml-index-peer');
    click('.uml-path-back');
    check(at()==='45 / 46','retain range and absolute position after a hop');
    click('.uml-message-range');
    check(at()==='23 / 23','retain occurrence on narrowing');
    get('.uml-message-prev').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(at()==='2 / 46' && here().includes('L6:3') && camera()===position,'escape restores exact original view');
    check(nav.query.value==='' && root.scrollWidth<=root.clientWidth+1,'narrow search strip');
  },fixture(Array.from({length:44},(_,i)=>'  update_panel('+(i%2?2:1)+');'))));

test('UML drawers navigate offscreen participants, message evidence and activity steps without changing the export',
  browser_required,t=>exercise_uml(t,({model,main,graph})=>{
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
      get('.uml-node-next').click();
      check(matching('on_event_30') && all('.uml-index-node').length<=20,'bounded next participants page');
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
  }));

test('UML focus follows one hop at a time, keeps global search and exact sources, and restores the full camera',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const messages=[],history=ZephyrProjectDiagram.history(window);
    const overview={model,by_id:new Map(),reveal:row=>messages.push(row)};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},locate(){},onKind:()=>view.sync(),save:args=>messages.push(args)});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    const get=selector=>root.querySelector(selector),all=selector=>[...root.querySelectorAll(selector)];
    const toggle=()=>get('.uml-focus-toggle').click();
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join(',');
    const full=canvas.layout,original=canvas.data;
    const key=name=>[...original.nodes.values()].find(n=>n.name===name).key;
    const update=key('update_panel'),push=key('push_pixels');
    const calls=[...full.pairs.values()].find(p=>p.from===main.id && p.to===update);
    root.style.width='320px';
    canvas.camera.zoom(1.4);canvas.selectEdge(calls);
    const before=camera();
    toggle();
    check(canvas.layout.stacked && canvas.layout!==full,'narrow diagram stacks the lanes');
    check(canvas.layout.pairs.has(calls.key) && canvas.edge===calls.key,'selected message retained');
    check(canvas.data.nodes.size===4 && !canvas.data.nodes.has(push),'only direct participants');
    check(canvas.data.edges.every(e=>e.from===main.id || e.to===main.id),'hide unrelated messages between neighbors');
    check(canvas.layout.positions.get(update).y>canvas.layout.positions.get(main.id).y,'downstream below');
    check(root.scrollWidth<=root.clientWidth+1,'no horizontal page overflow');
    const evidence=all('.pan-inspector .pan-link');
    check(evidence.length===2,'both messages retained');
    evidence[1].querySelector('button').click();
    check(messages.at(-1).id===main.calls.find(c=>c.line===6).id,'exact second call in local view');
    nav.nodes.click();
    const search=get('.uml-index input');
    search.value='push_pixels';search.dispatchEvent(new Event('input'));
    get('.uml-index-node').click();
    check(nav.anchor===push && canvas.data.nodes.size===3 && !canvas.data.nodes.has(main.id),'global search jumps outside one hop');
    check(search.value==='push_pixels','search preserved');
    nav.nodes.click();
    root.style.width='930px';
    canvas.cards.get(update).click();
    check(nav.anchor===update && canvas.data.nodes.size>30 && !canvas.layout.stacked,'follow the next participant');
    const {positions}=canvas.layout;
    check(positions.get(main.id).x<positions.get(update).x && positions.get(update).x<positions.get(push).x,'inbound left and outbound right');
    const hub=canvas.cards.get(update).getBoundingClientRect(),port=canvas.viewport.getBoundingClientRect();
    check(hub.top>=port.top && hub.bottom<=port.bottom,'center the hub even with many callers');
    history.go(-1);
    check(nav.anchor===push && canvas.data.nodes.size===3,'back restores the preceding neighborhood');
    view.export.click();
    check(messages.at(-1).kind==='communication' && !('id' in messages.at(-1)),'PlantUML export stays global');
    view.result({ok:true});
    root.style.width='320px';
    toggle();
    check(canvas.data===original && canvas.layout===full && canvas.edge===calls.key && camera()===before,'exact original frame');
    toggle();overview.model=undefined;view.sync();
    check(!canvas.data && get('.uml-focus-toggle').hidden && !nav.index,'no stale local graph');
  }));

test('UML reading path restores exact message and viewport, distinguishes jumps and pages long cyclic walks',
  browser_required,t=>exercise_uml(t,({model,main})=>{
    const check=(value,reason)=>{if (!value) throw Error(reason);};
    const history=ZephyrProjectDiagram.history(window),overview={model,by_id:new Map()};
    const view=ZephyrSourceUmlView.mount({overview,t:(_zh,en)=>en,history,
      activate:kind=>{view.set_kind(kind);view.sync();},onKind:()=>view.sync()});
    document.querySelector('main').append(view.root);
    view.communication.click();
    const canvas=view.canvas(),nav=canvas.navigator,root=canvas.root;
    const get=selector=>root.querySelector(selector),all=selector=>[...root.querySelectorAll(selector)];
    const path=get('.uml-path'),back=get('.uml-path-back'),expand=get('.uml-path-expand');
    const node=name=>[...canvas.projectionSource.nodes.values()].find(n=>n.name===name);
    const update=node('update_panel'),push=node('push_pixels');
    const camera=()=>[canvas.camera.x,canvas.camera.y,canvas.camera.scale].join(',');
    root.style.width='320px';
    get('.uml-focus-toggle').click();
    check(path.hidden,'single level needs no extra controls');
    const calls=[...canvas.layout.pairs.values()].find(p=>p.from===main.id && p.to===update.key);
    canvas.selectEdge(calls);
    canvas.camera.zoom(1.25);
    canvas.viewport.dispatchEvent(new WheelEvent('wheel',{deltaY:31,deltaX:-13}));
    const original=camera();
    canvas.cards.get(update.key).click();
    check(!path.hidden && get('.uml-path [aria-current=step]').textContent===update.name,'the current step is marked');
    back.click();
    check(path.hidden && canvas.edge===calls.key && camera()===original,'return to selected message and custom reading position');
    check(all('.pan-inspector .pan-link').length===2,'both call sites survive');
    nav.focus(push);
    check(path.textContent.includes('⋯'),'no invented direct relation on search jump');
    nav.focus(update);
    history.go(-1);
    check(nav.anchor===push.key && expand.textContent.includes('2'),'history restores its path');
    history.go(1);
    check(nav.anchor===update.key && expand.textContent.includes('3'),'forward restores deeper path');
    for (let i=0;i<22;i++) nav.focus(i%2?update:push);
    check(all('.uml-path-level').length===3 && expand.textContent.includes('25'),'bounded trail retains cycles');
    check(path.scrollWidth<=path.clientWidth+1,'narrow trail fits');
    expand.click();
    check(all('.uml-path-list .uml-path-item').length===20,'first page only');
    check(get('.uml-path-list').scrollWidth<=path.clientWidth+1,'narrow history fits');
    get('.uml-path-more').click();
    check(all('.uml-path-list .uml-path-item').length===24,'earlier entries load on demand');
    path.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    check(get('.uml-path-list').hidden && document.activeElement===expand,'escape returns focus');
    expand.click();get('.uml-path-more').click();
    all('.uml-path-list .uml-path-item').at(-1).click();
    check(path.hidden && canvas.edge===calls.key && camera()===original,'jump to first level restores the exact original frame');
    nav.focus(push);
    check(expand.textContent.includes('2'),'branch starts from chosen step');
    get('.uml-focus-toggle').click();
    check(path.hidden && !nav.focusMode.path.current,'clear the trail on return to full diagram');
  }));
