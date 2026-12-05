'use strict';

/** Combine a function's CFG and the current application relationships in one camera space. */
globalThis.ZephyrProjectExecutionMap=(()=>{
  // Project symbol handles, synthetic call-site keys and numeric CFG handles are independent domains.
  const keyForRelation=id=>'relation:'+JSON.stringify(id);

  // The right-hand outline reads indexed calls before lexical guards are drawn.
  // Each occurrence points to one definition, including a lone call or self-call.
  function relationships(project) {
    const source=project.semantic || project,groups=new Map(source.groups),nodes=new Map(source.nodes),edges=[];
    for (const link of source.edges) {
      const target=source.nodes.get(link.to);
      if (link.kind!=='call' || target?.kind!=='fn') {edges.push(link);continue;}
      const row=link.row,key='site:'+row.id;
      let file=groups.get(row.uri);
      if (file===source.groups.get(row.uri)) {file={...file,nodes:[...file.nodes]};groups.set(row.uri,file);}
      const site={key,kind:'site',name:row.name,row,file,owner:link.from,target:target.key,detail:''};
      nodes.set(key,site);file.nodes.push(site);
      edges.push({...link,to:key},{from:key,to:target.key,kind:'definition',row,detail:target.name});
    }
    return {...source,nodes,groups,edges};
  }

  function project_node(node,file,sites) {
    const copy={...node,key:keyForRelation(node.key),relationKey:node.key,file};
    if (['site','ref','library'].includes(node.kind) && sites.has(node.row.id)) Object.assign(copy,sites.get(node.row.id));
    if (node.target!==undefined) copy.target=keyForRelation(node.target);
    if (node.owner!==undefined) copy.owner=keyForRelation(node.owner);
    return copy;
  }

  function joined_nodes(project,control,sites) {
    const groups=new Map(),nodes=new Map();
    for (const source of [project,control]) {
      for (const [uri,file] of source.groups) {
        if (!groups.has(uri)) groups.set(uri,{...file,nodes:[]});
      }
      for (const node of source.nodes.values()) {
        const file=groups.get(node.file.uri);
        const copy=source===project?project_node(node,file,sites):{...node,file};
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
    const offset=hasControl && hasProject?control.w+32:0;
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
    return {positions,pairs,adjacent,mergeStems:control.mergeStems,returnBuses:control.returnBuses,w:Math.max(control.w,hasProject?offset+project.w:0),
      h:Math.max(control.h,project.h),controlBounds:{x:0,y:0,w:control.w,h:control.h},
      relationBounds:{x:offset,y:0,w:project.w,h:project.h}};
  }

  function compose(project,projectLayout,control,controlLayout,{body}={}) {
    // Match the indexed call occurrence. A shared callee can have other active callers.
    const sites=new Map();
    for (const node of body?.nodes.values() || []) {
      if (node.compileState) for (const site of node.row.sites) sites.set(site.id,{compileState:node.compileState,buildEvidence:node.buildEvidence});
    }
    const data=joined_nodes(project,control,sites);
    const links=new Map(project.edges.map(edge=>[edge,{...project_link(edge),...sites.get(edge.row.id)}]));
    data.edges=[...control.edges,...links.values()];
    data.handoffs=key=>{
      const id=data.nodes.get(key)?.relationKey;
      if (id===undefined || !project.handoffs) return [];
      return project.handoffs(id).filter(route=>route.every(peer=>project.nodes.has(peer)))
        .map(route=>route.map(keyForRelation));
    };
    return {data,layout:joined_layout(projectLayout,controlLayout,links)};
  }
  return {compose,keyForRelation,relationships};
})();
