'use strict';

/** Source-ordered view of a function and the individual call sites opened inside it. */
globalThis.ZephyrProjectInlineFlow=(()=>{
  const stepKey=(path,id)=>path.length?'inline:'+JSON.stringify([path,id]):id;
  const blockKey=(path,id)=>'block:'+JSON.stringify([path,id]);
  const foldKey=(path,id,arm)=>'fold:'+JSON.stringify([path,id,arm]);
  const sourceOrder=(a,b)=>{
    if (a===b) return 0;
    if (a.kind==='start' || b.kind==='end') return -1;
    if (a.kind==='end' || b.kind==='start') return 1;
    if (Number.isInteger(a.inlineOrder) && Number.isInteger(b.inlineOrder)) return a.inlineOrder-b.inlineOrder;
    return a.row.line-b.row.line || a.row.column-b.row.column || a.key-b.key;
  };

  function compose({root,graphs,functions,expanded=new Set(),collapsedBlocks=new Set(),calls,projectGraph}) {
    const nodes=new Map(),groups=new Map(),edges=[],requests=new Set(),projected=new Map();
    const data={nodes,groups,edges,handoffs:()=>[]};

    function add(node) {
      const {uri}=node.file;
      if (!groups.has(uri)) groups.set(uri,{...node.file,nodes:[]});
      node.file=groups.get(uri);node.file.nodes.push(node);nodes.set(node.key,node);
    }

    function childGraph(fn,record) {
      if (graphs?.has(fn.id)) return graphs.get(fn.id);
      if (!record?.graph || !projectGraph) return;
      if (!projected.has(fn.id)) projected.set(fn.id,projectGraph(fn,record.graph));
      return projected.get(fn.id);
    }

    function callRows(node,ancestors,follow) {
      const parentPath=node.row.inlinePath;
      const sites=[...(node.row.sites || [])].sort((a,b)=>a.line-b.line || a.column-b.column);
      for (const site of sites) {
        const path=[...parentPath,site.id],key=JSON.stringify(path);
        const targetId=site.direction==='call' && site.targets?.length===1?site.targets[0]:undefined;
        const fn=targetId===root.id?root:functions?.get(targetId);
        const call={key,path,parentPath,site,targetId,state:'unresolved'};
        node.inlineCalls.push(call);
        if (!fn) {
          call.reason=site.linkedArchive?'library':site.targets?.length>1?'ambiguous':site.direction==='indirect'?'indirect':
            site.direction==='unexpanded'?'macro':'missing';
          continue;
        }
        const ancestor=ancestors.get(fn.id);
        if (ancestor!==undefined) {
          call.state='recursive';call.referenceKey=ancestor;
          edges.push({from:node.key,to:ancestor,kind:'inline-reference',row:site,detail:site.name});
          continue;
        }
        const record=calls?.get(path);
        if (record?.status==='error') {call.state='error';call.error=record.error || record.message || '';continue;}
        if (!record && !expanded.has(key)) {call.state='collapsed';continue;}
        const graph=record?.status==='loading'?undefined:childGraph(fn,record);
        if (!graph?.data?.nodes?.has(graph.entry)) {
          call.state=record?.status==='ready'?'error':'loading';
          if (call.state==='loading') requests.add(fn.id);
          continue;
        }
        call.state='expanded';call.entryKey=stepKey(path,graph.entry);
        edges.push({from:node.key,to:call.entryKey,kind:'inline-call',row:site,detail:site.name});
        follow.push({fn,body:graph,path:call.path,depth:node.inlineDepth+1,ancestors});
      }
    }

    function visit({fn,body,path,depth,ancestors}) {
      const ordered=[...body.data.nodes.values()].sort(sourceOrder),counts=new Map(),folds=new Set(),visible=new Map(),seenArms=new Set();
      const active=new Map(ancestors).set(fn.id,stepKey(path,body.entry));
      for (const source of ordered) {
        const trail=source.inlineScopes || [];
        for (const {owner,arm} of trail) {
          if (!counts.has(owner)) counts.set(owner,new Map());
          const arms=counts.get(owner);arms.set(arm,(arms.get(arm) || 0)+1);
        }
      }
      for (const source of ordered) {
        const trail=source.inlineScopes || [],row={...source.row,id:fn.id,step:source.key,inlinePath:path};
        const hidden=trail.findIndex(s=>collapsedBlocks.has(blockKey(path,s.owner)));
        if (hidden>=0) {
          const {owner,arm}=trail[hidden],key=foldKey(path,owner,arm);
          visible.set(source.key,key);
          if (!folds.has(key)) {
            const count=counts.get(owner).get(arm),ownerNode=body.data.nodes.get(owner);
            folds.add(key);
            add({key,kind:'inline-fold',name:arm,file:source.file,row:{...ownerNode.row,id:fn.id,step:owner,inlinePath:path},
              stepId:owner,ownerId:fn.id,instance:JSON.stringify(path),inlineDepth:depth+hidden+1,
              inlineCalls:[],inlineFold:{key:blockKey(path,owner),arm,count},detail:'',unreachable:source.unreachable===true});
          } else if (!source.unreachable) nodes.get(key).unreachable=false;
          continue;
        }
        const key=stepKey(path,source.key),node={...source,key,row,stepId:source.key,ownerId:fn.id,instance:JSON.stringify(path),
          inlineDepth:depth+trail.length,inlineCalls:[]};
        const arm=trail.at(-1);
        if (arm) {
          const tag=JSON.stringify([arm.owner,arm.arm]);
          if (!seenArms.has(tag)) node.inlineArm={...arm,owner:stepKey(path,arm.owner)};
          seenArms.add(tag);
        }
        if (source.enclosingLoop!==undefined) node.enclosingLoop=stepKey(path,source.enclosingLoop);
        const arms=counts.get(source.key);
        if (arms) {
          const key=blockKey(path,source.key);
          node.inlineBlock={key,collapsed:collapsedBlocks.has(key),count:[...arms.values()].reduce((a,b)=>a+b,0)};
        }
        visible.set(source.key,key);add(node);
        const follow=[];callRows(node,active,follow);
        // Children share their caller as a containment anchor. No executable
        // edge joins sibling calls: C need not evaluate them in source order.
        for (const child of follow) visit(child);
      }
      for (const original of body.data.edges) {
        const from=visible.get(original.from),to=visible.get(original.to);
        if (from===undefined || to===undefined) continue;
        const folded=folds.has(from) || folds.has(to);
        if (folded && from===to) continue;
        const row={...original.row,id:fn.id,step:original.from,inlinePath:path};
        edges.push({...original,from,to,row,...(folded?{kind:'folded-flow',originalFrom:stepKey(path,original.from),
          originalTo:stepKey(path,original.to)}:{})});
      }
    }
    const body=graphs?.get(root.id);
    if (body?.data?.nodes?.has(body.entry)) visit({fn:root,body,path:[],depth:0,ancestors:new Map()});
    return {data,layout:layout(data),entry:body?.entry,requests:[...requests]};
  }

  function connections(data) {
    const pairs=new Map(),adjacent=new Map([...data.nodes.keys()].map(k=>[k,[]]));
    for (const link of data.edges) {
      const {from,to,kind}=link,id=[from,to,kind];
      if (kind==='flow') id.push(link.label || '');
      else if (kind==='folded-flow') id.push(link.role || '',link.label || '');
      else id.push(link.row.id);
      const key=JSON.stringify(id);
      if (!pairs.has(key)) {
        pairs.set(key,{key,from,to,kind,links:[]});
        adjacent.get(from).push([to,1]);adjacent.get(to).push([from,-1]);
      }
      pairs.get(key).links.push(link);
    }
    return {pairs,adjacent};
  }

  function shape(pair,positions,track,left,right) {
    const a=positions.get(pair.from),b=positions.get(pair.to);
    const x=a.x+a.w/2,y=a.y+a.h,bx=b.x+b.w/2,by=b.y;
    const caption=pair.links[0].detail || '';
    const bottomJoin=y+10,topJoin=by-9;
    let d,px,py,xs=[x,bx],ys=[y,by];
    if (!track) {
      const mid=(y+by)/2;
      d='M '+x+' '+y+' C '+x+' '+mid+' '+bx+' '+mid+' '+bx+' '+by;
      px=(x+bx)/2;py=mid;
    } else {
      const sign=track.side==='left'?-1:1,side=(sign<0?left:right)+sign*(18+track.lane*12);
      const sx=sign<0?a.x:a.x+a.w,ex=sign<0?b.x:b.x+b.w;
      const sy=a.y+a.h*.66,ey=b.y+b.h*.32;
      d='M '+sx+' '+sy+' H '+side+' V '+ey+' H '+ex;
      px=(sx+side)/2;py=sy;xs=[sx,side,ex];ys=[sy,ey];
      if (pair.from===pair.to) {
        d='M '+x+' '+y+' V '+bottomJoin+' H '+side+' V '+ey+' H '+ex;xs.push(x);ys.push(bottomJoin);
        px=(x+side)/2;py=bottomJoin;
      } else if (by>y && pair.kind==='flow') {
        d='M '+x+' '+y+' V '+bottomJoin+' H '+side+' V '+topJoin+' H '+bx+' V '+by;
        px=(side+bx)/2;py=topJoin;xs.push(x,bx);ys.push(y,bottomJoin,topJoin,by);
      }
    }
    const labelHalf=caption.length?Math.min(100,caption.length*4):0;
    px=Math.max(px,labelHalf+8);
    const minX=Math.min(...xs,px-labelHalf)-6,maxX=Math.max(...xs,px+labelHalf)+6;
    const minY=Math.min(...ys,py-16)-5,maxY=Math.max(...ys,py)+5;
    Object.assign(pair,{d,captionPoint:{x:px,y:py},box:{x:minX,y:minY,w:maxX-minX,h:maxY-minY}});
  }

  function layout(data) {
    const {pairs,adjacent}=connections(data),positions=new Map(),rows=new Map(),tracks=new Map();
    const lanes={left:[],right:[]};
    let y=16,width=0;
    for (const n of data.nodes.values()) {
      const controls=n.inlineCalls.length+(n.inlineBlock?1:0);
      const w=Math.max(230,Math.min(310,76+n.name.length*6)),h=n.inlineFold?38:52+22*controls;
      const box={x:n.inlineDepth*18,y,w,h};rows.set(n.key,rows.size);positions.set(n.key,box);
      y+=h+27;width=Math.max(width,box.x+w);
    }
    const occupied=new Set(),intervals=[];
    for (const p of pairs.values()) {
      const a=rows.get(p.from),b=rows.get(p.to);
      if (p.kind==='flow' && b===a+1 && !occupied.has(a)) {occupied.add(a);continue;}
      const side=p.kind.startsWith('inline-') || b<=a?'left':'right';
      intervals.push({key:p.key,side,first:Math.min(a,b),last:Math.max(a,b)});
    }
    intervals.sort((a,b)=>a.first-b.first || a.last-b.last);
    for (const {key,side,first,last} of intervals) {
      let lane=lanes[side].findIndex(end=>end<first);
      if (lane<0) lane=lanes[side].length;
      lanes[side][lane]=last;tracks.set(key,{side,lane});
    }
    const left=32+lanes.left.length*12,right=left+width;
    for (const box of positions.values()) box.x+=left;
    let w=right+12,h=y;
    for (const pair of pairs.values()) {
      shape(pair,positions,tracks.get(pair.key),left,right);
      w=Math.max(w,pair.box.x+pair.box.w+8);h=Math.max(h,pair.box.y+pair.box.h+8);
    }
    return {positions,pairs,adjacent,w,h,controlBounds:{x:0,y:0,w,h}};
  }
  return {compose,stepKey,blockKey};
})();
