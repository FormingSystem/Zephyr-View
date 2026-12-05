'use strict';

const {test}=require('node:test');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

test('The locate control restores the selected statement at reading size without repainting the entire function',browser_required,t=>
  exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_model','project_panorama_layout','project_panorama'],
    styles:['toolIcons','project_diagram','project_panorama'],body:'<main id="host"></main>',exercise:()=>{
      const check=(yes,message)=>{if (!yes) throw Error(message);};
      const panel=ZephyrProjectPanorama.mount({t:(_zh,en)=>en,flow:true,reveal(){}});
      document.querySelector('#host').append(panel.root);
      const nodes=Array.from({length:1200},(_,id)=>({id,kind:id===0?'start':id===1199?'end':'step',
        name:id===0?'large':'statement '+id,line:id+1,column:0,endLine:id+1,endColumn:12}));
      const graph={nodes,edges:nodes.slice(1).map(n=>({from:n.id-1,to:n.id})),entry:0};
      const owner={id:7,uri:'file:///main.c',path:'main.c',name:'large',line:1,column:0};
      const {camera,viewport}=panel,reset=camera.controls.querySelector('.diagram-locate');
      check(reset.title==='Center current selection (100%)' && reset.getAttribute('aria-label')===reset.title, 'accessible locate action');
      check(reset.textContent==='' && reset.querySelector('[data-icon=target]'), 'icon-only locate button');
      const toggle=camera.controls.querySelector('.diagram-pane-toggle');
      const original=panel.drawNode.bind(panel);let drawn=0;
      panel.drawNode=(...args)=>{drawn++;original(...args);};
      Object.assign(camera,{scale:.008,x:135,y:80,fitted:true});
      panel.control(graph,owner,true);
      check(panel.layout.positions.size===1200 && drawn<70,'opening a long function only mounts the reading viewport: '+drawn);
      check(camera.scale===1 && !camera.fitted,'long functions open at reading size');
      const center=key=>{
        const b=panel.layout.positions.get(key);
        return [b.x+b.w/2,b.y+b.h/2];
      };
      const focused=point=>Math.abs(camera.x+point[0]-viewport.clientWidth/2)<2 && Math.abs(camera.y+point[1]-viewport.clientHeight/2)<2;
      const fail=()=>{throw Error('reset traversed the whole layout');};
      const choose=panel.layout.pairs.get(JSON.stringify([851,852,'flow','']));
      check(choose,'the real flow edge has both endpoints');
      panel.select(851);
      panel.layout.pairs.values=fail;panel.layout.positions[Symbol.iterator]=fail;
      // Both sizes and both directions of zoom must return the statement, even after a manual pan.
      for (const expanded of [false,true]) {
        if (expanded) toggle.click();
        for (const scale of [.28,2.8]) {
          Object.assign(camera,{x:420,y:-6400,scale,fitted:false});camera.apply();
          drawn=0;reset.click();
          check(camera.scale===1 && !camera.fitted && focused(center(851)),'the selected statement is centered at 100%');
          check(panel.cards.get(851)?.getAttribute('aria-pressed')==='true' && panel.cards.size<70 && drawn<70,
            'selected card is visible with a bounded number of mounted nodes: '+drawn);
        }
        if (expanded) toggle.click();
      }
      panel.selectEdge(choose,false);reset.click();
      const a=center(851),b=center(852);
      check(focused([(a[0]+b[0])/2,(a[1]+b[1])/2]),'center both selected edge endpoints when they fit');
      panel.selected=panel.edge=undefined;reset.click();
      check(focused(center(0)) && panel.cards.has(0),'no selection returns to the function entry at reading size');
      const originalScale=camera.scale;
      viewport.style.width='65%';camera.apply();
      check(camera.scale===originalScale && !camera.fitted,'resizing a restored camera leaves reading size intact');
    }}));
