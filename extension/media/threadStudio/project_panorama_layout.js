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

  // Reverse postorder keeps every forward path pointing down. Back edges return beside the levels.
  function flow_positions(adjacent,main,nodes) {
    const visited=new Set(),components=[];
    const sourceOrder=[...adjacent.keys()].sort((a,b)=>{
      const first=nodes.get(a),next=nodes.get(b);
      return (first.line ?? first.row?.line ?? 0)-(next.line ?? next.row?.line ?? 0) ||
        (first.column ?? first.row?.column ?? 0)-(next.column ?? next.row?.column ?? 0);
    });
    for (const root of [main,...sourceOrder]) {
      if (!adjacent.has(root) || visited.has(root)) continue;
      const finished=[];
      visited.add(root);
      const pending=[{key:root,index:0}];
      while (pending.length) {
        const frame=pending.at(-1),neighbors=adjacent.get(frame.key);
        if (frame.index===neighbors.length) {finished.push(frame.key);pending.pop();continue;}
        const [peer,dir]=neighbors[frame.index++];
        if (dir<0 || visited.has(peer)) continue;
        visited.add(peer);pending.push({key:peer,index:0});
      }
      components.push(finished.reverse());
    }
    // Place disconnected source after the reachable path. A dead return can still
    // point at a shared exit, but must never move that exit up to the entry row.
    const rank=new Map(),processed=new Set();let bottom=-1;
    for (const component of components) {
      const firstRow=bottom+1;
      for (const key of component) {
        processed.add(key);
        const level=rank.get(key) ?? firstRow;
        rank.set(key,level);bottom=Math.max(bottom,level);
        for (const [peer,dir] of adjacent.get(key)) {
          if (dir>0 && !processed.has(peer)) rank.set(peer,Math.max(rank.get(peer) ?? firstRow,level+1));
        }
      }
    }
    const bands=[];let widest=0,width=192;
    for (const key of adjacent.keys()) {
      const band=bands[rank.get(key) || 0] ||= [];band.push(key);widest=Math.max(widest,band.length);
      const node=nodes.get(key),text=node.name || '';
      const diamond=['if','switch'].includes(node.control);
      width=Math.max(width,Math.min(diamond?340:310,diamond?(16+text.length*8)/.64:60+text.length*7));
    }
    const positions=new Map();
    bands.forEach((band,row)=>band.forEach((key,i)=>{
      positions.set(key,{x:80+((widest-band.length)/2+i)*(width+48),y:24+row*94,w:width,h:58});
    }));
    return positions;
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

  // Collect each function's calls in a vertical tree, in source order.
  function outline_positions(visible,pairs,main) {
    const nodes=new Map(visible.map(n=>[n.key,n])),parent=new Map(),children=new Map();
    for (const pair of pairs.values()) {
      const node=nodes.get(pair.to);
      if (!['call','ref'].includes(pair.kind) || !['site','library','ref'].includes(node.kind)) continue;
      parent.set(node.key,pair.from);
      if (!children.has(pair.from)) children.set(pair.from,[]);
      children.get(pair.from).push(node);
    }
    const roots=visible.filter(n=>!parent.has(n.key)),owners=new Map(),blocks=new Map();
    for (const root of roots) {
      const rows=[],members=children.get(root.key) || [];
      members.sort((a,b)=>a.row.line-b.row.line || a.row.column-b.row.column);
      let y=0,width=0;
      for (const node of [root,...members]) {
        owners.set(node.key,root.key);
        const x=node===root?0:20,w=212,h=node===root?38:42;
        rows.push({key:node.key,x,y,w,h});y+=h+10;width=Math.max(width,x+w);
      }
      blocks.set(root.key,{rows,w:width,h:y});
    }
    const neighbors=new Map(roots.map(n=>[n.key,[]]));
    for (const {from,to} of pairs.values()) {
      const a=owners.get(from),b=owners.get(to);
      if (a!==b) {neighbors.get(a).push([b,1]);neighbors.get(b).push([a,-1]);}
    }
    const anchors=relation_positions(roots,neighbors,main);
    // Expand original ranks to the measured width/height of each block.
    function offsets(axis,dim,gap,start) {
      const sizes=new Map(),result=new Map();
      for (const [key,box] of anchors) sizes.set(box[axis],Math.max(sizes.get(box[axis]) || 0,blocks.get(key)[dim]));
      let value=start;
      for (const [rank,size] of [...sizes].sort(([a],[b])=>a-b)) {result.set(rank,value);value+=size+gap;}
      return result;
    }
    const xs=offsets('x','w',50,24),ys=offsets('y','h',35,36),positions=new Map();
    for (const [key,anchor] of anchors) for (const row of blocks.get(key).rows) {
      positions.set(row.key,{x:xs.get(anchor.x)+row.x,y:ys.get(anchor.y)+row.y,w:row.w,h:row.h,owner:key});
    }
    return positions;
  }

  function outline_wire(a,b) {
    const x=a.x+9,y=a.y+a.h,tip=b.x,cy=b.y+b.h/2;
    return {d:'M '+x+' '+y+' V '+cy+' H '+tip,box:bounds([x,tip],[y,cy]),outline:true};
  }

  function outline_relation_wire(a,b,offset) {
    // Route between the facing sides of adjacent ranks. Recursion and same-rank
    // cross-references return in the right margin, outside the call-site rows.
    const forward=a.x+a.w<b.x,back=b.x+b.w<a.x;
    const x=back?a.x:a.x+a.w,tip=forward?b.x:b.x+b.w;
    const y=a.y+a.h/2+offset,cy=b.y+b.h/2-offset;
    const turn=forward || back?(x+tip)/2+offset:Math.max(x,tip)+18+offset;
    if (a===b) {
      const top=a.y+9;
      return {d:'M '+x+' '+y+' H '+turn+' V '+top+' H '+tip,box:bounds([x,turn,tip],[y,top])};
    }
    return {d:'M '+x+' '+y+' H '+turn+' V '+cy+' H '+tip,box:bounds([x,turn,tip],[y,cy])};
  }

  function bounds(xs,ys) {
    const x=Math.min(...xs)-8,y=Math.min(...ys)-8;
    return {x,y,w:Math.max(...xs)-x+8,h:Math.max(...ys)-y+8};
  }

  function flow_wire(a,b,offset,frame,lane) {
    const down=b.y>a.y;
    if (down && b.y-a.y<=94) {
      const x=a.x+a.w/2+offset,end=b.x+b.w/2+offset,y=a.y+a.h,ey=b.y,mid=(y+ey)/2;
      return {d:'M '+x+' '+y+' C '+x+' '+mid+' '+end+' '+mid+' '+end+' '+ey,
        captionPoint:{x:(x+end)/2,y:mid},box:bounds([x,end],[y,ey])};
    }
    // Route loopbacks and edges spanning several ranks through the side gutter.
    const left=a.x+b.x+a.w<frame.left+frame.right;
    const side=left?frame.left-32-lane:frame.right+32+lane;
    const x=a.x+a.w/2+offset,bx=b.x+b.w/2+offset;
    const y=a.y+a.h,ey=b.y,first=y+20,last=ey-14;
    // A self loop uses the side of its own decision, so the returning arrow
    // cannot cover the incoming edge at the top of the diamond.
    if (a===b) {
      const tip=a.x+a.w,cy=a.y+a.h/2,turn=tip+28+lane;
      return {d:'M '+x+' '+y+' V '+first+' H '+turn+' V '+cy+' H '+tip,
        captionPoint:{x:(x+turn)/2,y:first},box:bounds([x,turn,tip],[y,first,cy])};
    }
    const d='M '+x+' '+y+' V '+first+' H '+side+' V '+last+' H '+bx+' V '+ey;
    // A long transfer can span several screen widths. Keep its caption next to its source.
    const labelX=x+Math.sign(side-x)*Math.min(Math.abs(side-x)/2,90);
    return {d,captionPoint:{x:labelX,y:first},box:bounds([x,bx,side],[y,ey,first,last])};
  }

  return (data,overlay,main,vertical=false,outline=false)=>{
    const {visible,adjacent,pairs}=topology(data,overlay || vertical);
    if ((vertical || data.type==='activity') && globalThis.ZephyrProjectInlineFlow) {
      const routes=ZephyrProjectInlineFlow.sourceRoutes(data);
      for (const pair of pairs.values()) if (pair.kind==='flow') pair.routeColor=routes.edgeColor(pair.links[0]);
    }
    const positions=vertical?flow_positions(adjacent,main,data.nodes):
      outline?outline_positions(visible,pairs,main):relation_positions(visible,adjacent,main);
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
    let track=0;
    for (const siblings of parallel.values()) siblings.forEach((pair,index)=>{
      const a=positions.get(pair.from),b=positions.get(pair.to);
      const spacing=Math.min(vertical?68:9,(vertical?a.w*.72:a.h*.65)/Math.max(1,siblings.length-1));
      const offset=(index-(siblings.length-1)/2)*spacing;
      const lane=vertical && (a.y>=b.y || b.y-a.y>94)?(track++%6)*5:0;
      const withinOutline=outline && a.owner===b.owner && a.x<b.x && b.y>=a.y+a.h;
      const route=vertical?flow_wire(a,b,offset,frame,lane):outline?
        (withinOutline?outline_wire(a,b):outline_relation_wire(a,b,offset)):relation_wire(a,b,offset);
      Object.assign(pair,route);
      w=Math.max(w,pair.box.x+pair.box.w);h=Math.max(h,pair.box.y+pair.box.h);
    });
    return {positions,pairs,adjacent,w:w+24,h:h+24};
  };
})();
