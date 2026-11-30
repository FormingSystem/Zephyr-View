'use strict';

/** Lay out execution symbols and control-flow steps. File identities remain navigation metadata. */
globalThis.ZephyrPanoramaLayout=(()=>{
  function topology(data,overlay) {
    const visible=[...data.nodes.values()].filter(n=>overlay || ['fn','ref','library','site','guard-runtime','guard-preprocessor'].includes(n.kind));
    const adjacent=new Map(visible.map(node=>[node.key,[]])),pairs=new Map();
    for (const link of data.edges) {
      if (!adjacent.has(link.from) || !adjacent.has(link.to) || !overlay && !['call','ref','definition','guard'].includes(link.kind)) continue;
      const identity=[link.from,link.to,link.kind];
      if (link.kind==='flow') identity.push(link.label || '');
      const key=JSON.stringify(identity);
      if (!pairs.has(key)) {
        pairs.set(key,{key,links:[],from:link.from,to:link.to,kind:link.kind});
        adjacent.get(link.from).push([link.to,1]);adjacent.get(link.to).push([link.from,-1]);
      }
      pairs.get(key).links.push(link);
    }
    return {visible,pairs,adjacent};
  }

  function relation_positions(visible,adjacent,main) {
    const sites=new Set(visible.filter(n=>['library','site','ref','guard-runtime','guard-preprocessor'].includes(n.kind)).map(n=>n.key));
    const macroSites=new Set(visible.filter(n=>sites.has(n.key) && n.row.macros?.length).map(n=>n.key));
    const w=sites.size?250:158,h=macroSites.size?90:sites.size?72:46,dx=w+80,dy=h+32;
    const seen=new Set(),components=[];
    const roots=[main,...visible.filter(n=>n.kind==='irq' || n.kind==='task').map(n=>n.key),...adjacent.keys()];
    for (const root of roots) {
      if (!adjacent.has(root) || seen.has(root)) continue;
      const levels=new Map([[0,[root]]]),todo=[[root,0]];seen.add(root);
      for (let i=0;i<todo.length;i++) {
        const [key,level]=todo[i];
        for (const [peer,dir] of adjacent.get(key)) {
          if (seen.has(peer)) continue;
          const next=level+dir;
          if (!levels.has(next)) levels.set(next,[]);
          levels.get(next).push(peer);seen.add(peer);todo.push([peer,next]);
        }
      }
      const bands=[...levels].sort((a,b)=>a[0]-b[0]).map(([,keys])=>keys);
      const rows=Math.ceil(Math.sqrt(todo.length*2));
      const cols=bands.reduce((n,band)=>n+Math.ceil(band.length/rows),0);
      const tallest=bands.reduce((n,band)=>Math.max(n,Math.min(rows,band.length)),0);
      components.push({root,bands,rows,w:(cols-1)*dx+w+90,h:(tallest-1)*dy+h+72});
    }
    const span=Math.max(560,Math.sqrt(components.reduce((s,c)=>s+c.w*c.h,0)*1.7));
    const positions=new Map();let left=32,top=28,shelf=0;
    for (const comp of components) {
      if (left>32 && left+comp.w>span) {left=32;top+=shelf;shelf=0;}
      let x=left;
      for (const band of comp.bands) {
        band.forEach((key,i)=>positions.set(key,{x:x+Math.floor(i/comp.rows)*dx,y:top+i%comp.rows*dy,w:sites.has(key)?w:158,h:macroSites.has(key)?90:sites.has(key)?72:46}));
        x+=Math.ceil(band.length/comp.rows)*dx;
      }
      if (comp.root===main) {
        // Keep independent libraries away from the initial view of the application entry.
        top+=comp.h+300;left=32;shelf=0;
      } else {
        left+=comp.w;shelf=Math.max(shelf,comp.h);
      }
    }
    return positions;
  }

  const rowPitch=96,indent=20,trackPitch=14;
  // All arms share a reading column. Depth and order come from the C statement
  // parser, so even unbraced bodies and several statements on one line align.
  function flow_positions(visible) {
    const order=node=>node.layoutOrder ?? (node.kind==='start'?-Infinity:node.kind==='end'?Infinity:
      node.line ?? node.row?.line ?? 0);
    const rows=[...visible].sort((a,b)=>order(a)-order(b) ||
      (a.column ?? a.row?.column ?? 0)-(b.column ?? b.row?.column ?? 0));
    let width=192;
    for (const node of rows) {
      const length=(node.name || '').length;
      const diamond=['if','switch'].includes(node.control);
      width=Math.max(width,Math.min(diamond?340:310,diamond?(16+length*8)/.64:60+length*7));
    }
    const positions=new Map();
    rows.forEach((node,index)=>positions.set(node.key,{
      x:44+(node.layoutDepth ?? 0)*indent,y:24+index*rowPitch,w:width,h:58
    }));
    return positions;
  }

  // Interval colouring lets disjoint jumps reuse a gutter while overlapping
  // transfers remain individually selectable, even in a dense switch.
  function flow_tracks(pairs,positions) {
    const sides={left:[],right:[]},tracks=new Map();
    for (const pair of pairs.values()) {
      const a=positions.get(pair.from),b=positions.get(pair.to),role=pair.links[0].role;
      if (a===b || (b.y-a.y===rowPitch && !['goto','break','continue','back'].includes(role))) continue;
      const side=b.y<a.y?'left':'right';
      sides[side].push({key:pair.key,start:Math.min(a.y,b.y),end:Math.max(a.y,b.y)});
    }
    for (const [side,routes] of Object.entries(sides)) {
      routes.sort((a,b)=>a.start-b.start || a.end-b.end);
      const ends=[];
      for (const route of routes) {
        let lane=ends.findIndex(end=>end<route.start);
        if (lane<0) lane=ends.length;
        ends[lane]=route.end;
        tracks.set(route.key,{side,lane});
      }
      if (side==='left' && ends.length>1) {
        const margin=(ends.length-1)*trackPitch;
        for (const box of positions.values()) box.x+=margin;
      }
    }
    return tracks;
  }

  function relation_wire(a,b,offset) {
    const same=a.x===b.x,forward=a.x<=b.x;
    const x=a.x+(forward?a.w:0),end=b.x+(same || !forward?b.w:0);
    const y=a.y+a.h*.58+offset,ey=b.y+b.h*.42+offset;
    const bend=(same?54:Math.min(95,Math.abs(end-x)*.48))*(forward?1:-1);
    const c1=x+bend,c2=end+(same?bend:-bend);
    return {d:'M '+x+' '+y+' C '+c1+' '+y+' '+c2+' '+ey+' '+end+' '+ey,
      box:bounds([x,c1,c2,end],[y,ey])};
  }

  function bounds(xs,ys) {
    const x=Math.min(...xs)-8,y=Math.min(...ys)-8;
    return {x,y,w:Math.max(...xs)-x+8,h:Math.max(...ys)-y+8};
  }

  function flow_wire(pair,a,b,offset,frame,track) {
    const x=a.x+a.w/2+offset,bx=b.x+b.w/2+offset;
    const y=a.y+a.h,ey=b.y,first=y+17,last=ey-12;
    if (a===b) {
      const tip=a.x+a.w,cy=a.y+a.h/2,turn=tip+26+offset*.15;
      return {d:'M '+x+' '+y+' V '+first+' H '+turn+' V '+cy+' H '+tip,
        captionPoint:{x:(x+turn)/2,y:first},box:bounds([x,turn,tip],[y,first,cy])};
    }
    if (!track) {
      const mid=(y+ey)/2;
      return {d:'M '+x+' '+y+' C '+x+' '+mid+' '+bx+' '+mid+' '+bx+' '+ey,
        captionPoint:{x:(x+bx)/2,y:mid},box:bounds([x,bx],[y,ey])};
    }
    const sign=track.side==='left'?-1:1;
    const side=frame[track.side]+sign*(30+track.lane*trackPitch);
    const d='M '+x+' '+y+' V '+first+' H '+side+' V '+last+' H '+bx+' V '+ey;
    // Switch destinations occupy distinct rows. Put each case caption beside
    // its own arm instead of stacking all of them under the switch header.
    const nearTarget=['case','default'].includes(pair.links[0].role);
    const anchor=nearTarget?bx:x;
    return {d,captionPoint:{x:anchor+sign*Math.min(Math.abs(side-anchor)/2,88),y:nearTarget?last:first},
      box:bounds([x,bx,side],[y,ey,first,last])};
  }

  return (data,overlay,main,vertical=false)=>{
    const {visible,adjacent,pairs}=topology(data,overlay || vertical);
    const positions=vertical?flow_positions(visible):relation_positions(visible,adjacent,main);
    const tracks=vertical?flow_tracks(pairs,positions):undefined;
    let w=0,h=0,left=Infinity;
    for (const box of positions.values()) {
      left=Math.min(left,box.x);w=Math.max(w,box.x+box.w);h=Math.max(h,box.y+box.h);
    }
    const frame={left,right:w},parallel=new Map();
    for (const pair of pairs.values()) {
      const key=JSON.stringify([pair.from,pair.to]);
      if (!parallel.has(key)) parallel.set(key,[]);
      parallel.get(key).push(pair);
    }
    for (const siblings of parallel.values()) siblings.forEach((pair,index)=>{
      const a=positions.get(pair.from),b=positions.get(pair.to);
      const spacing=Math.min(vertical?68:9,(vertical?a.w*.72:a.h*.65)/Math.max(1,siblings.length-1));
      const offset=(index-(siblings.length-1)/2)*spacing;
      Object.assign(pair,vertical?flow_wire(pair,a,b,offset,frame,tracks.get(pair.key)):relation_wire(a,b,offset));
      w=Math.max(w,pair.box.x+pair.box.w);h=Math.max(h,pair.box.y+pair.box.h);
    });
    return {positions,pairs,adjacent,w:w+24,h:h+24};
  };
})();
