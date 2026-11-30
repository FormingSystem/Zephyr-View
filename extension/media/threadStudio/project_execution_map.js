'use strict';

/** Combine a function's CFG and the current application relationships in one camera space. */
globalThis.ZephyrProjectExecutionMap=(()=>{
  // Project symbol handles, synthetic call-site keys and numeric CFG handles are independent domains.
  const keyForRelation=id=>'relation:'+JSON.stringify(id);

  function project_node(node,file) {
    const copy={...node,key:keyForRelation(node.key),relationKey:node.key,file};
    if (node.target!==undefined) copy.target=keyForRelation(node.target);
    if (node.owner!==undefined) copy.owner=keyForRelation(node.owner);
    return copy;
  }

  function joined_nodes(project,control) {
    const groups=new Map(),nodes=new Map();
    for (const source of [project,control]) {
      for (const [uri,file] of source.groups) {
        if (!groups.has(uri)) groups.set(uri,{...file,nodes:[]});
      }
      for (const node of source.nodes.values()) {
        const file=groups.get(node.file.uri);
        const copy=source===project?project_node(node,file):{...node,file};
        nodes.set(copy.key,copy);
        file.nodes.push(copy);
      }
    }
    return {groups,nodes};
  }

  function project_link(edge) {
    return {...edge,from:keyForRelation(edge.from),to:keyForRelation(edge.to)};
  }

  // Leave both original sets of SVG curves intact. Only project groups receive an SVG translation.
  // Their culling rectangles and cards use canvas coordinates; caption points stay local to the group.
  function joined_layout(project,control,links) {
    const hasControl=control.positions.size>0,hasProject=project.positions.size>0;
    const offset=hasControl && hasProject?control.w+80:0;
    const translate={x:offset,y:0},positions=new Map(control.positions),pairs=new Map(control.pairs);
    const adjacent=new Map(control.adjacent);
    for (const [id,box] of project.positions) {
      positions.set(keyForRelation(id),{...box,x:box.x+offset});
    }
    for (const [id,peers] of project.adjacent) {
      adjacent.set(keyForRelation(id),peers.map(([peer,dir])=>[keyForRelation(peer),dir]));
    }
    for (const pair of project.pairs.values()) {
      const from=keyForRelation(pair.from),to=keyForRelation(pair.to);
      const key=JSON.stringify([from,to,pair.kind]);
      pairs.set(key,{...pair,key,from,to,links:pair.links.map(link=>links.get(link)),translate,
        box:{...pair.box,x:pair.box.x+offset}});
    }
    return {positions,pairs,adjacent,w:Math.max(control.w,hasProject?offset+project.w:0),
      h:Math.max(control.h,project.h),controlBounds:{x:0,y:0,w:control.w,h:control.h},
      relationBounds:{x:offset,y:0,w:project.w,h:project.h}};
  }

  function connect_function(data,layout,functionId,entryId) {
    const from=keyForRelation(functionId),to=entryId,owner=layout.positions.get(from),entry=layout.positions.get(to);
    if (!owner || !entry || data.nodes.get(from).kind!=='fn') return;
    // Use the gap to the left of the project function and a lane above both graphs.
    const x=owner.x,y=owner.y+owner.h/2,laneX=x-20,tipX=entry.x+entry.w/2,tipY=entry.y;
    const top=Math.min(owner.y,tipY)-6;
    const edge={from,to,kind:'function-body',row:data.nodes.get(from).row,detail:''};
    const key=JSON.stringify([from,to,edge.kind]);
    const left=Math.min(laneX,tipX)-8,bottom=Math.max(y,tipY)+8;
    layout.pairs.set(key,{key,from,to,kind:edge.kind,links:[edge],
      d:'M '+x+' '+y+' H '+laneX+' V '+top+' H '+tipX+' V '+tipY,
      box:{x:left,y:0,w:Math.max(x,tipX)+8-left,h:bottom},
      captionPoint:{x:(laneX+tipX)/2,y:top}});
    // Never append a bridge to the shared CFG layout's own adjacency list.
    layout.adjacent.set(from,[...layout.adjacent.get(from),[to,1]]);
    layout.adjacent.set(to,[...layout.adjacent.get(to),[from,-1]]);
    data.edges.push(edge);
  }

  function compose(project,projectLayout,control,controlLayout,functionId,entryId) {
    const data=joined_nodes(project,control);
    const links=new Map(project.edges.map(edge=>[edge,project_link(edge)]));
    data.edges=[...control.edges,...links.values()];
    data.handoffs=key=>{
      const id=data.nodes.get(key)?.relationKey;
      if (id===undefined || !project.handoffs) return [];
      return project.handoffs(id).filter(route=>route.every(peer=>project.nodes.has(peer)))
        .map(route=>route.map(keyForRelation));
    };
    const layout=joined_layout(projectLayout,controlLayout,links);
    connect_function(data,layout,functionId,entryId);
    return {data,layout};
  }
  return {compose,keyForRelation};
})();
