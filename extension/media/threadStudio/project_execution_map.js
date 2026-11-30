'use strict';

/** Project application dependencies onto the source-ordered statements of the open function. */
globalThis.ZephyrProjectExecutionMap=(()=>{
  const keyForRelation=id=>'relation:'+JSON.stringify(id);
  const siteKey=row=>JSON.stringify([row.uri,row.line,row.column,row.id,row.name]);
  const isSite=n=>['ref','library','site'].includes(n?.kind);
  const isGuard=n=>n?.kind.startsWith('guard-');

  function statement_index(control,uri) {
    const calls=new Map(),byLine=new Map();
    for (const node of control.nodes.values()) {
      if (node.row.uri!==uri || ['start','end'].includes(node.kind) || node.layoutPhase==='recheck') continue;
      for (const site of node.row.sites || []) {
        const key=siteKey(site);
        // An ambiguous range keeps its independent project relationship.
        calls.set(key,calls.has(key)?undefined:node.key);
      }
      for (let line=node.row.line;line<=node.row.endLine;line++) {
        if (!byLine.has(line)) byLine.set(line,[]);
        byLine.get(line).push(node);
      }
    }
    return link=>{
      const row=link.row;
      if (row.uri!==uri || !Number.isInteger(row.column)) return;
      if (link.kind!=='access') return calls.get(siteKey(row));
      const matches=(byLine.get(row.line) || []).filter(n=>{
        const r=n.row;
        return (r.line!==row.line || r.column<=row.column) && (r.endLine!==row.line || row.column<r.endColumn);
      });
      if (matches.length===1) return matches[0].key;
    };
  }

  function project_relations(project,visible,control,owner,entry) {
    const projectKeys=new Map([...visible.positions.keys()].map(id=>[id,keyForRelation(id)]));
    const relations=new Map(),links=[],guards=[],remainingGuards=new Set(),boundSites=new Set();
    const hasBody=project.nodes.get(owner)?.kind==='fn' && projectKeys.has(owner) && control.nodes.has(entry);
    const findStep=statement_index(control,hasBody?project.nodes.get(owner).row.uri:undefined);
    if (hasBody) projectKeys.set(owner,entry);
    for (const pair of visible.pairs.values()) for (const link of pair.links) {
      const {from,to,kind,row,detail}=link,src=project.nodes.get(from),dst=project.nodes.get(to);
      if (kind==='guard' && hasBody && dst.owner===owner) {guards.push(link);continue;}
      const outgoing=hasBody && (from===owner || isGuard(src) && src.owner===owner);
      const incoming=hasBody && to===owner && ['io','access'].includes(kind);
      const step=(outgoing || incoming)?findStep(link):undefined;
      if (step===undefined) {links.push(link);continue;}
      let peer=incoming?from:to,resolution;
      if (outgoing && isSite(dst) && siteKey(dst.row)===siteKey(row)) {
        projectKeys.set(to,step);boundSites.add(to);peer=dst.target;resolution=dst.detail;
      }
      if (!relations.has(step)) relations.set(step,[]);
      relations.get(step).push({kind,row,detail,resolution,direction:incoming?'in':'out',peer});
      if (peer!==undefined) links.push({...link,from:incoming?peer:step,to:incoming?step:peer,statementEnd:incoming?'to':'from'});
    }
    // Only remove a guard if every relationship below it could be bound to its source statement.
    const parents=new Map();
    for (const g of guards) {
      if (!parents.has(g.to)) parents.set(g.to,[]);
      parents.get(g.to).push(g.from);
    }
    for (const link of links) if (!link.statementEnd && isGuard(project.nodes.get(link.from))) remainingGuards.add(link.from);
    for (const id of remainingGuards) for (const parent of parents.get(id) || []) {
      if (isGuard(project.nodes.get(parent))) remainingGuards.add(parent);
    }
    for (const g of guards) {
      if (remainingGuards.has(g.to)) links.push(g);
      else projectKeys.delete(g.to);
    }
    const edges=[];
    for (const link of links) {
      if (link.kind==='definition' && boundSites.has(link.from)) continue;
      const from=link.statementEnd==='from'?link.from:projectKeys.get(link.from);
      const to=link.statementEnd==='to'?link.to:projectKeys.get(link.to);
      if (from===undefined || to===undefined) continue;
      const {statementEnd,...edge}=link;edges.push({...edge,from,to});
    }
    for (const rows of relations.values()) for (const item of rows) item.peer=projectKeys.get(item.peer);
    return {projectKeys,edges,relations,hasBody};
  }

  function handoff_steps(control,edges,entry) {
    const stepsByPeer=new Map(),next=new Map();
    for (const {from,to} of edges) {
      const a=control.nodes.has(from),b=control.nodes.has(to);
      if (a===b) continue;
      const step=a?from:to,peer=a?to:from;
      if (!stepsByPeer.has(peer)) stepsByPeer.set(peer,new Set());
      stepsByPeer.get(peer).add(step);
    }
    for (const edge of control.edges) {
      if (!next.has(edge.from)) next.set(edge.from,new Set());
      next.get(edge.from).add(edge.to);
    }
    const anchor=peer=>stepsByPeer.get(peer)?.size===1?[...stepsByPeer.get(peer)][0]:entry;
    function straight(from,to) {
      const path=new Set();
      while (from!==to && !path.has(from) && next.get(from)?.size===1) {
        path.add(from);from=next.get(from).values().next().value;
      }
      return from===to?[...path,to]:undefined;
    }
    return (previous,following)=>{
      const a=anchor(previous),b=anchor(following);
      // At a fork retain the indexed function-level handoff. It cannot choose an execution arm.
      return straight(a,b) || straight(b,a)?.reverse() || [entry];
    };
  }

  function joined_data(project,control,projection,owner,entry) {
    const {projectKeys,relations,edges,hasBody}=projection,nodes=new Map(),groups=new Map();
    for (const source of [project,control]) for (const [uri,file] of source.groups) {
      if (!groups.has(uri)) groups.set(uri,{...file,nodes:[]});
    }
    function add(node) {
      node.file=groups.get(node.file.uri);nodes.set(node.key,node);node.file.nodes.push(node);
    }
    for (const n of control.nodes.values()) {
      const node={...n,relations:relations.get(n.key) || []};
      if (hasBody && n.key===entry) node.relationKey=owner;
      add(node);
    }
    for (const [id,key] of projectKeys) {
      if (nodes.has(key)) continue;
      const n=project.nodes.get(id),copy={...n,key,relationKey:id};
      if (n.target!==undefined) copy.target=projectKeys.get(n.target);
      if (n.owner!==undefined) copy.owner=projectKeys.get(n.owner);
      add(copy);
    }
    let steps;
    const handoffs=key=>{
      const id=nodes.get(key)?.relationKey;
      if (id===undefined || !project.handoffs) return [];
      steps ||= handoff_steps(control,edges,entry);
      return project.handoffs(id).filter(route=>route.every(peer=>projectKeys.has(peer))).map(route=>route.flatMap((peer,i)=>
        hasBody && peer===owner?steps(projectKeys.get(route[i-1]),projectKeys.get(route[i+1])):[projectKeys.get(peer)]));
    };
    return {nodes,groups,edges:[...control.edges,...edges],handoffs,projectKeys};
  }

  function cross_wire(pair,positions,body,index,count) {
    const a=positions.get(pair.from),b=positions.get(pair.to),fromBody=body.positions.has(pair.from),dir=fromBody?1:-1;
    const offset=(index-(count-1)/2)*Math.min(10,Math.min(a.h,b.h)*.65/count);
    const x=a.x+(fromBody?a.w:0),y=a.y+a.h/2+offset,ey=b.y+b.h/2+offset;
    if (fromBody && body.positions.has(pair.to)) {
      // Recursive calls return to the entry card from the outside of the reading column.
      const end=b.x+b.w,side=body.w+16+index*8,top=Math.min(y,ey)-8,left=Math.min(x,end)-8;
      return {...pair,d:'M '+x+' '+y+' H '+side+' V '+ey+' H '+end,box:{x:left,y:top,w:side+8-left,h:Math.abs(ey-y)+16}};
    }
    const end=b.x+(fromBody?0:b.w);
    const bend=Math.min(95,Math.max(24,Math.abs(end-x)/2));
    const xs=[x,x+dir*bend,end-dir*bend,end],left=Math.min(...xs);
    return {...pair,d:'M '+x+' '+y+' C '+xs[1]+' '+y+' '+xs[2]+' '+ey+' '+end+' '+ey,
      box:{x:left-8,y:Math.min(y,ey)-8,w:Math.max(...xs)-left+16,h:Math.abs(ey-y)+16}};
  }

  function joined_layout(data,projected,body,owner) {
    const nodes=new Map([...data.nodes].filter(([key])=>!body.positions.has(key)));
    const internal=[],crossing=new Map();
    for (const link of projected) {
      if (nodes.has(link.from) && nodes.has(link.to)) {internal.push(link);continue;}
      const key=JSON.stringify([link.from,link.to]);
      if (!crossing.has(key)) crossing.set(key,[]);
      crossing.get(key).push(link);
    }
    const external=ZephyrPanoramaLayout({nodes,edges:internal},true,data.projectKeys.get(owner));
    const offset=body.positions.size && nodes.size?body.w+54:0;
    const positions=new Map(body.positions),pairs=new Map(body.pairs);
    const adjacent=new Map([...body.adjacent].map(([key,rows])=>[key,[...rows]]));
    for (const [key,b] of external.positions) positions.set(key,{...b,x:offset+b.x});
    for (const [key,rows] of external.adjacent) adjacent.set(key,[...rows]);
    for (const p of external.pairs.values()) pairs.set(p.key,{...p,translate:{x:offset,y:0},box:{...p.box,x:offset+p.box.x}});
    for (const links of crossing.values()) links.forEach((link,i)=>{
      const {from,to,kind,row}=link;
      const key=JSON.stringify([from,to,kind,row.uri,row.line,row.column]);
      if (pairs.has(key)) {pairs.get(key).links.push(link);return;}
      pairs.set(key,cross_wire({key,from,to,kind,links:[link]},positions,body,i,links.length));
      adjacent.get(from).push([to,1]);adjacent.get(to).push([from,-1]);
    });
    let width=Math.max(body.w,nodes.size?offset+external.w:0);
    for (const pair of pairs.values()) width=Math.max(width,pair.box.x+pair.box.w+8);
    return {positions,pairs,adjacent,w:width,h:Math.max(body.h,nodes.size?external.h:0),
      controlBounds:{x:0,y:0,w:body.w,h:body.h},relationBounds:{x:offset,y:0,w:nodes.size?external.w:0,h:nodes.size?external.h:0}};
  }

  function compose(project,projectLayout,control,controlLayout,functionId,entryId) {
    const projection=project_relations(project,projectLayout,control,functionId,entryId);
    const data=joined_data(project,control,projection,functionId,entryId);
    return {data,layout:joined_layout(data,projection.edges,controlLayout,functionId)};
  }
  return {compose,keyForRelation};
})();
