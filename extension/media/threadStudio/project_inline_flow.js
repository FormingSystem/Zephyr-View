'use strict';

if (typeof module!=='undefined' && module.exports) require('./flowRoutePalette');

/** Source-ordered view of a function and the individual call sites opened inside it. */
globalThis.ZephyrProjectInlineFlow=(()=>{
  const stepKey=(path,id)=>path.length?'inline:'+JSON.stringify([path,id]):id;
  const blockKey=(path,id)=>'block:'+JSON.stringify([path,id]);
  const foldKey=(path,id,arm)=>'fold:'+JSON.stringify([path,id,arm]);
  const leavesFunction=edge=>['return','co_return','throw'].includes(edge.label);
  function inside(caller,local) {
    if (caller==='inactive' || local==='inactive') return 'inactive';
    if (caller==='unknown' || local==='unknown') return 'unknown';
    return local || caller;
  }
  const sourceOrder=(a,b)=>{
    if (a===b) return 0;
    if (a.kind==='start' || b.kind==='end') return -1;
    if (a.kind==='end' || b.kind==='start') return 1;
    if (Number.isInteger(a.inlineOrder) && Number.isInteger(b.inlineOrder)) return a.inlineOrder-b.inlineOrder;
    return a.row.line-b.row.line || a.row.column-b.row.column || a.key-b.key;
  };

  // Allocate on the original CFG so folding an arm or opening a callee cannot
  // renumber neighboring paths. Scopes name the source decision and its arm.
  function source_routes(data,base=0) {
    const palette=ZephyrFlowRoutePalette(base),arms=new Map(),colors=new Map(),entries=new Map();
    function register(owner,arm) {
      if (!arms.has(owner)) arms.set(owner,new Map());
      arms.get(owner).set(arm,undefined);
    }
    for (const node of data.nodes.values()) {
      for (const scope of node.inlineScopes || []) register(scope.owner,scope.arm);
    }
    for (const edge of data.edges) {
      if (edge.kind!=='flow') continue;
      const source=data.nodes.get(edge.from),target=data.nodes.get(edge.to);
      let scope=target?.inlineScopes?.find(s=>s.owner===edge.from);
      // Empty and adjacent alternatives still have distinct dispatch edges.
      // A missing else or unmatched case continues along the enclosing path.
      if (!scope && source?.kind==='decision') {
        if (edge.role==='back' && target?.control==='do') scope={owner:edge.to,arm:'body'};
        else if (['for','while'].includes(source.control) && (edge.label==='yes' || edge.role==='back'))
          scope={owner:edge.from,arm:'body'};
        else if (edge.role==='case' || edge.role==='default')
          scope={owner:edge.from,arm:edge.role==='case'?'case '+edge.label:'default'};
        else if (edge.label==='yes' || (edge.label==='no' && source.hasElse))
          scope={owner:edge.from,arm:edge.label};
      }
      if (scope) {register(scope.owner,scope.arm);entries.set(edge,scope);}
    }
    function reserve(owner,parent,neighbors) {
      const siblings=arms.get(owner);
      if (!siblings || siblings.values().next().value!==undefined) return;
      for (const arm of siblings.keys()) {
        const color=palette(parent,neighbors);
        siblings.set(arm,color);neighbors.add(color);
      }
    }
    for (const node of data.nodes.values()) {
      let current=base;
      for (const scope of node.inlineScopes || []) {
        reserve(scope.owner,current,new Set([base]));
        current=arms.get(scope.owner).get(scope.arm);
      }
      colors.set(node.key,current);
      reserve(node.key,current,new Set([base,...(node.inlineScopes || []).map(s=>arms.get(s.owner).get(s.arm))]));
    }
    const armColor=scope=>arms.get(scope.owner).get(scope.arm);
    return {nodes:colors,armColor,edgeColor(edge) {
      const scope=entries.get(edge);
      return scope ? armColor(scope) : colors.get(edge.from);
    }};
  }

  function compose({root,graphs,functions,expanded=new Set(),collapsedBlocks=new Set(),calls,projectGraph}) {
    const nodes=new Map(),groups=new Map(),edges=[],requests=new Set(),projected=new Map();
    const data={nodes,groups,edges,callSites:new Map(),handoffs:()=>[]};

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
          edges.push({from:node.key,to:ancestor,kind:'inline-reference',row:site,detail:site.name,compileState:node.compileState});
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
        edges.push({from:node.key,to:call.entryKey,kind:'inline-call',row:site,detail:site.name,compileState:node.compileState,routeColor:node.routeColor});
        follow.push({fn,body:graph,path:call.path,depth:node.inlineDepth+1,ancestors,callerState:node.compileState,baseRoute:node.routeColor});
      }
    }

    function visit({fn,body,path,depth,ancestors,callerState,baseRoute}) {
      const ordered=[...body.data.nodes.values()].sort(sourceOrder),counts=new Map(),folds=new Set(),visible=new Map(),seenArms=new Set();
      const routes=source_routes(body.data,baseRoute);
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
        const compileState=inside(callerState,source.compileState);
        // The call drawer describes the root only. Keep its colors when a
        // branch is folded, even if the same callee also occurs inline.
        if (!path.length && row.sites?.length) {
          const location={key:source.key,scopes:trail,color:routes.nodes.get(source.key)};
          for (const site of row.sites) data.callSites.set(site,location);
        }
        const hidden=trail.findIndex(s=>collapsedBlocks.has(blockKey(path,s.owner)));
        if (hidden>=0) {
          const {owner,arm}=trail[hidden],key=foldKey(path,owner,arm);
          visible.set(source.key,key);
          if (!folds.has(key)) {
            const count=counts.get(owner).get(arm),ownerNode=body.data.nodes.get(owner);
            folds.add(key);
            add({key,kind:'inline-fold',name:arm,file:source.file,row:{...ownerNode.row,id:fn.id,step:owner,inlinePath:path},
              stepId:owner,ownerId:fn.id,instance:JSON.stringify(path),inlineDepth:depth+hidden+1,
              inlineScopes:trail.slice(0,hidden+1),inlineCalls:[],inlineFold:{key:blockKey(path,owner),arm,count},routeColor:routes.armColor(trail[hidden]),detail:'',unreachable:source.unreachable===true,compileState});
          } else {
            const fold=nodes.get(key);
            if (!source.unreachable) fold.unreachable=false;
            if (compileState!==fold.compileState) {
              const states=[compileState,fold.compileState];
              fold.compileState=states.includes('active') || states.includes(undefined)?'active':'unknown';
            }
          }
          continue;
        }
        const key=stepKey(path,source.key),node={...source,key,row,stepId:source.key,ownerId:fn.id,instance:JSON.stringify(path),
          inlineDepth:depth+trail.length,inlineCalls:[],compileState,routeColor:routes.nodes.get(source.key)};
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
        const source=body.data.nodes.get(original.from);
        const routeColor=folds.has(from)?nodes.get(from).routeColor:routes.edgeColor(original);
        edges.push({...original,from,to,row,routeColor,compileState:inside(callerState,original.compileState),...(folded?{kind:'folded-flow',originalFrom:stepKey(path,original.from),
          originalTo:stepKey(path,original.to),originalName:source.name,originalUnreachable:source.unreachable===true}:{})});
      }
    }
    const body=graphs?.get(root.id);
    data.type=body?.data?.type;
    data.entry=body?.entry;
    if (body?.data?.nodes?.has(body.entry)) visit({fn:root,body,path:[],depth:0,ancestors:new Map()});
    const {byEnd,bareEdges,hiddenEnds}=ZephyrFlowFinals(data);
    for (const edge of bareEdges) {
      const node=nodes.get(edge.from);
      node.bareReturn=true;
      node.exitRoutes=byEnd.get(edge.to);
      nodes.get(edge.to).exitRoutes=node.exitRoutes;
    }
    for (const key of hiddenEnds) nodes.delete(key);
    if (hiddenEnds.size) for (const group of groups.values()) group.nodes=group.nodes.filter(n=>nodes.has(n.key));
    if (bareEdges.size) data.edges=edges.filter(e=>!bareEdges.has(e));
    return {data,layout:layout(data),entry:body?.entry,requests:[...requests],localFinals:bareEdges.size>0};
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
        pairs.set(key,{key,from,to,kind,links:[],routeColor:link.routeColor});
        adjacent.get(from).push([to,1]);adjacent.get(to).push([from,-1]);
      }
      pairs.get(key).links.push(link);
    }
    return {pairs,adjacent};
  }

  // Break at C expression boundaries. Keep source spelling, including string
  // literals and identifiers, so either the diagram or its tooltip is searchable.
  function condition_lines(text) {
    const tokens=text.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|&&|\|\||\s+|[\w$]+|./gu) || [];
    const lines=[];
    let line='',part='';
    function append() {
      if (line.trim() && part.trim() && (line+part).trimEnd().length>34) {
        lines.push(line);line='';
      }
      line+=part;part='';
    }
    for (const token of tokens) {
      part+=token;
      if (/^(?:\s+|\(|,|;|&&|\|\|)$/.test(token)) append();
    }
    append();
    lines.push(line);
    return lines;
  }

  function dimensions(node,diagramType) {
    const actions=node.inlineCalls.filter(c=>c.state!=='unresolved').length+Number(!!node.inlineBlock);
    const terminal=node.kind==='start' || node.kind==='end',decision=node.kind==='decision';
    const text=terminal?node.row.signature || node.name:node.name;
    if (diagramType==='activity' && terminal) {
      // The UML card includes a start/final glyph and a line of source metadata.
      const content=node.name.length*9,chrome=52,w=Math.max(172,Math.min(440,content+chrome));
      const lines=Math.min(2,Math.max(1,Math.ceil(content/(w-chrome))));
      return {w,h:28+lines*19};
    }
    if (decision && !node.inlineFold) {
      const labelLines=condition_lines(text);
      const longest=labelLines.reduce((max,line)=>Math.max(max,line.trimEnd().length),0);
      const w=Math.min(780,Math.max(228,Math.ceil((longest*9+16)*1.52)));
      const toolCols=Math.max(1,Math.floor(w/4/40));
      const toolHeight=actions>1?Math.ceil(actions/toolCols)*24*3:0;
      return {w,h:Math.max(86,(labelLines.length*18+8)*3,toolHeight),labelLines,toolCols};
    }
    const width=terminal?Math.min(292,Math.max(172,56+text.length*7)):Math.min(328,Math.max(204,54+text.length*7));
    const height=node.inlineFold?40:terminal?42:54;
    return {w:width,h:height+(actions>1?actions*22:0)};
  }

  // Build lexical columns independently from the CFG. Gotos and fallthrough keep
  // their real destinations even if they jump into a sibling's lexical scope.
  function lexical_tree(data,groups) {
    const items=new Map(),callers=new Map(),root=[];
    for (const node of data.nodes.values()) {
      const item={node,...dimensions(node,data.type),arms:new Map(),calls:[]};
      items.set(node.key,item);
      for (const call of node.inlineCalls) if (call.state==='expanded') callers.set(call.key,item);
    }
    for (const item of items.values()) {
      const node=item.node,scope=node.inlineScopes?.at(-1);
      const owner=scope && items.get(stepKey(node.row.inlinePath,scope.owner));
      if (owner) {
        if (!owner.arms.has(scope.arm)) owner.arms.set(scope.arm,[]);
        owner.arms.get(scope.arm).push(item);
      } else (callers.get(node.instance)?.calls || root).push(item);
    }
    for (const [end,edges] of groups) {
      const outcomes=edges.map(pair=>items.get(pair.from));
      items.get(end).outcomes=outcomes;
      for (const item of outcomes) item.outcome=true;
    }
    // A guard arm can contain nested decisions or stand for a folded block.
    // Move it aside only when every CFG edge leaving that arm terminates the function.
    for (const {node} of items.values()) if (node.bareReturn) for (const scope of node.inlineScopes || []) {
      const owner=items.get(stepKey(node.row.inlinePath,scope.owner));
      if (!owner) continue;
      owner.exits ||= new Map();
      owner.exits.set(scope.arm,true);
    }
    for (const edge of data.edges) {
      if (edge.kind!=='flow' && edge.kind!=='folded-flow') continue;
      const from=data.nodes.get(edge.from),to=data.nodes.get(edge.to);
      for (const [depth,scope] of (from.inlineScopes || []).entries()) {
        const dest=to.inlineScopes?.[depth];
        if (dest?.owner===scope.owner && dest.arm===scope.arm) continue;
        const owner=items.get(stepKey(from.row.inlinePath,scope.owner));
        if (!owner) continue;
        const terminal=to.kind==='end' && leavesFunction(edge);
        owner.exits ||= new Map();
        owner.exits.set(scope.arm,terminal && owner.exits.get(scope.arm)!==false);
      }
    }
    return root;
  }

  // Measure the footer inside its own lexical function instance. A caller's
  // wider branches must also reserve the space occupied by an open callee.
  function outcome_columns(sequence,end) {
    const wanted=new Set(end.outcomes),columns=[];
    function visit(items,x) {
      for (const item of items) {
        if (item.node.instance!==end.node.instance) continue;
        if (wanted.has(item)) columns.push({item,x});
        for (const arm of item.columns) visit(arm.sequence,x+arm.x);
      }
    }
    visit(sequence,0);
    // Successive simple guards can leave by opposite sides of the spine.
    // A preceding error-handling statement already establishes a branch lane.
    const guards=columns.slice(0,-1);
    if (columns.at(-1).x===0 && guards.every(c=>c.item.directGuard!==undefined && c.x*guards[0].x>0)) {
      const lane=Math.sign(guards[0].x)*Math.max(...guards.map(c=>Math.abs(c.x)));
      guards.forEach((c,i)=>{c.x=i%2?-lane:lane;});
    }
    // A guard can skip a wider, nested block. Reserve its vertical route while
    // positioning the return, before the caller measures this function's width.
    const rows=[],positions=new Map();
    if (columns.some(c=>c.item.directGuard!==undefined)) rank_nodes(sequence.slice(0,sequence.indexOf(end)),0,0,rows,positions);
    columns.sort((a,b)=>a.x-b.x || (a.x>0?-1:1)*sourceOrder(a.item.node,b.item.node));
    const anchor=columns.reduce((best,c,i)=>Math.abs(c.x)<Math.abs(columns[best].x)?i:best,0);
    for (const dir of [-1,1]) {
      for (let i=anchor+dir;i>=0 && i<columns.length;i+=dir) {
        const c=columns[i],prev=columns[i-dir],gap=(prev.item.w+c.item.w)/2+36;
        c.x=dir*Math.max(dir*c.x,dir*prev.x+gap);
        const guard=positions.get(c.item.directGuard);
        if (guard) c.x=guard_return_column(rows,guard,c.x,dir);
      }
    }
    return columns;
  }

  function guard_return_column(rows,guard,x,dir) {
    // Work in distances increasing outwards. Move only as far as required to
    // clear the cards below the originating guard, keeping the footer compact.
    const blocked=[];
    for (let rank=guard.rank+1;rank<rows.length;rank++) {
      for (const box of rows[rank].boxes) {
        const left=dir*box.x,right=dir*(box.x+box.w);
        blocked.push([Math.min(left,right)-16,Math.max(left,right)+16]);
      }
    }
    let lane=dir*x;
    for (const [near,far] of blocked.sort((a,b)=>a[0]-b[0])) {
      if (near>=lane) break;
      lane=Math.max(lane,far);
    }
    return dir*lane;
  }

  // A sequence has a common centre line. Only the arms of the same decision
  // occupy parallel columns; later statements resume on the parent centre.
  function measure(sequence) {
    let left=0,right=0;
    for (const item of sequence) {
      const call=measure(item.calls),columns=[];
      let span=0;
      for (const [label,arm] of item.arms) {
        const extent=measure(arm);
        columns.push({label,sequence:arm,extent,x:span+extent.left});
        span+=extent.left+extent.right+72;
      }
      if (columns.length) span-=72;
      if (columns.length===2) {
        // A long predicate can be wider than either arm. Leave room at both
        // lateral vertices for the outgoing line and its Yes/No label.
        const extra=Math.max(0,item.w+60-(columns[1].x-columns[0].x));
        columns[1].x+=extra;span+=extra;
      }
      // Balance the arm entry ports about the diamond even when a nested arm
      // has an asymmetric subtree. Early exits are positioned separately below.
      const center=columns.length?(columns[0].x+columns.at(-1).x)/2:0;
      for (const column of columns) column.x-=center;
      const binary=['if','constexpr','preprocessor'].includes(item.node.control);
      if (binary) {
        const exits=columns.filter(c=>item.exits?.get(c.label));
        if (exits.length===1) {
          const exit=exits[0],other=columns.find(c=>c!==exit),toLeft=exit.label==='yes';
          const occupied=other?(toLeft?other.extent.left:other.extent.right):0;
          const inner=toLeft?exit.extent.right:exit.extent.left;
          exit.x=(toLeft?-1:1)*Math.max(item.w/2+36,occupied+inner+36);
          if (other) other.x=0;
          item.straightArm=toLeft?'no':'yes';
        } else if (columns.length===1) {
          // A single nonterminal body stays on the spine. Reserve a local lane
          // around the less crowded side, including any nested bypass lanes.
          const {extent,label}=columns[0],toLeft=extent.left<extent.right;
          item.bypassArm=label==='yes'?'no':'yes';
          item.bypassOffset=(toLeft?-1:1)*(Math.max(item.w/2,toLeft?extent.left:extent.right)+32);
        }
      }
      item.columns=columns;
      for (const column of columns) {
        if (binary && column.sequence.length===1 && column.sequence[0].outcome)
          column.sequence[0].directGuard=item.node.key;
      }
      left=Math.max(left,item.w/2,call.left,-(item.bypassOffset || 0));
      right=Math.max(right,item.w/2,call.right,item.bypassOffset || 0);
      for (const c of columns) {
        left=Math.max(left,c.extent.left-c.x);right=Math.max(right,c.extent.right+c.x);
      }
      if (item.outcomes) {
        item.ports=outcome_columns(sequence,item);
        for (const p of item.ports) {
          left=Math.max(left,p.item.w/2-p.x);right=Math.max(right,p.x+p.item.w/2);
        }
      }
    }
    return {left,right};
  }

  function rank_nodes(sequence,x,rank,rows,positions) {
    for (const item of sequence) {
      if (item.outcome) continue;
      if (item.ports) {
        const row=rows[rank] ||= {height:0,boxes:[]};
        for (const port of item.ports) {
          const {w,h,node}=port.item,box={x:x+port.x-w/2,rank,w,h,outcome:true};
          row.height=Math.max(row.height,h);row.boxes.push(box);positions.set(node.key,box);
        }
        rank++;
      }
      const {node,w,h,straightArm,bypassArm,bypassOffset,labelLines,toolCols}=item;
      const box={x:x-w/2,rank,w,h,straightArm,bypassArm,bypassOffset,labelLines,toolCols};
      const row=rows[rank] ||= {height:0,boxes:[]};
      row.height=Math.max(row.height,h);row.boxes.push(box);positions.set(node.key,box);
      // Read open callees immediately below the call site. Separate instances in
      // a compound expression have no executable edge between them.
      rank=rank_nodes(item.calls,x,rank+1,rows,positions);
      let next=rank;
      for (const column of item.columns) {
        next=Math.max(next,rank_nodes(column.sequence,x+column.x,rank,rows,positions));
      }
      rank=next;
    }
    return rank;
  }

  function position_nodes(data,groups) {
    const root=lexical_tree(data,groups),extent=measure(root),positions=new Map(),rows=[];
    rank_nodes(root,extent.left,0,rows,positions);
    let y=50;
    for (const node of data.nodes.values()) {
      const box=positions.get(node.key);
      if (node.unreachable) rows[box.rank].dead=(rows[box.rank].dead || 0)+1;
    }
    for (const [i,row] of rows.entries()) {
      const dead=row.dead===row.boxes.length,previous=rows[i-1];
      row.startsUnreachable=dead && previous && previous.dead!==previous.boxes.length;
      if (row.startsUnreachable) y+=40;
      for (const box of row.boxes) box.y=y;
      if (row.startsUnreachable) row.boxes[0].startsUnreachable=true;
      row.bottom=y+row.height;y=row.bottom+32;
    }
    return {positions,rows,width:extent.left+extent.right};
  }

  function orthogonal_path(points) {
    let [x,y]=points[0],d='M '+x+' '+y;
    for (const [px,py] of points) {
      if (px!==x) d+=' H '+px;
      if (py!==y) d+=' V '+py;
      x=px;y=py;
    }
    return d;
  }

  function path_geometry({points,caption,join},dx) {
    // Simplify only coincident points. Collinear bends are harmless and preserve
    // the explicit branch/merge ports for labels and pointer hit-testing.
    for (const point of points) point[0]+=dx;
    caption.x+=dx;
    if (join) join.x+=dx;
    let left=caption.x-22,right=caption.x+22,top=caption.y-17,bottom=caption.y+5;
    for (const [px,py] of points) {
      left=Math.min(left,px);right=Math.max(right,px);top=Math.min(top,py);bottom=Math.max(bottom,py);
    }
    const result={d:orthogonal_path(points),captionPoint:caption,box:{x:left-4,y:top-4,w:right-left+8,h:bottom-top+8}};
    if (join) result.mergePoint=join;
    return result;
  }

  // Nested arms can arrive on the same side at the same height. From the
  // second bend inward, the rail is shared, not owned by the last edge drawn.
  function merge_rails(tails,node,nodes,stems) {
    const rails=new Map();
    for (const tail of tails) {
      const {points,start,x}=tail;
      if (!start) continue;
      const [bend,y]=points[start-1];
      if (y!==points[start][1] || bend===x) continue;
      const key=y+':'+Math.sign(bend-x);
      if (!rails.has(key)) rails.set(key,[]);
      rails.get(key).push({tail,bend,y,distance:Math.abs(bend-x)});
    }
    for (const legs of rails.values()) {
      if (legs.length<2) continue;
      legs.sort((a,b)=>b.distance-a.distance);
      let inactive=true,unreachable=true;
      for (const [i,{tail,bend,y}] of legs.entries()) {
        const {points,pair,start,x}=tail;
        const stop=i===0?legs[1].bend:bend;
        pair.inkD=orthogonal_path([...points.slice(0,start),[stop,y]]);
        inactive &&=pair.links.every(link=>link.compileState==='inactive');
        unreachable &&=!!nodes.get(pair.from).unreachable;
        const next=legs[i+1]?.bend ?? x;
        if (!i || bend===next) continue;
        stems.push({horizontal:true,d:'M '+bend+' '+y+' H '+next,routeColor:node.routeColor,
          compileState:inactive?'inactive':node.compileState,unreachable:unreachable || node.unreachable,
          box:{x:Math.min(bend,next)-5,y:y-4,w:Math.abs(next-bend)+10,h:8}});
      }
    }
  }

  // Keep complete CFG paths for hit testing; only shorten the visible ink.
  function merge_stems(pairs,routed,data) {
    const ports=new Map(),stems=[];
    for (const pair of pairs.values()) {
      if (!['flow','folded-flow'].includes(pair.kind) || pair.returnBus) continue;
      const points=routed.get(pair.key).points,[x,y]=points.at(-1);
      let start=points.length-1;
      while (start && points[start-1][0]===x && points[start-1][1]<=points[start][1]) start--;
      if (points[start][1]===y) continue;
      if (!ports.has(pair.to)) ports.set(pair.to,[]);
      ports.get(pair.to).push({pair,points,start,x,y});
    }
    for (const [to,tails] of ports) {
      if (tails.length<2) continue;
      const {x,y}=tails[0],node=data.nodes.get(to);
      const join=tails.map(t=>t.points[t.start][1]).sort((a,b)=>a-b)[1];
      for (const {pair,points,start} of tails) {
        pair.inkD=orthogonal_path([...points.slice(0,start+1),[x,Math.max(join,points[start][1])]]);
      }
      stems.push({d:'M '+x+' '+join+' V '+y,routeColor:node.routeColor,compileState:node.compileState,
        unreachable:node.unreachable,box:{x:x-5,y:join-4,w:10,h:y-join+8}});
      merge_rails(tails,node,data.nodes,stems);
    }
    return stems;
  }

  function route(pair,data,grid,side_lane) {
    const {positions,rows}=grid,a=positions.get(pair.from),b=positions.get(pair.to);
    const start=data.nodes.get(pair.from),link=pair.links[0],out=rows[a.rank].bottom+14,above=b.y-14;
    const x=a.x+a.w/2,y=a.y+a.h,tx=b.x+b.w/2,sideY=a.y+a.h/2;
    const split=start.kind==='decision' && (['yes','no','default'].includes(link.label) || link.role==='case');
    const path=(points,caption,join)=>({points,caption,join});
    const clear=(px)=> {
      for (let rank=a.rank+1;rank<b.rank;rank++) {
        if (rows[rank].boxes.some(n=>px>n.x-8 && px<n.x+n.w+8)) return false;
      }
      return true;
    };
    if (a===b) {
      const turn=a.x+a.w+26;
      return path([[x,y],[x,out],[turn,out],[turn,sideY],[a.x+a.w,sideY]],{x:turn+14,y:sideY-7});
    }
    const sign=tx<x?-1:1;
    if (b.rank>a.rank && split && tx!==x && clear(tx)) {
      const port=x+sign*a.w/2;
      // Leave a side vertex only if the horizontal segment is inside this
      // decision's own lane (an outer goto/case can target another column).
      if (sign*(tx-port)>12 && !rows[a.rank].boxes.some(n=>n!==a && n.x<Math.max(port,tx) && n.x+n.w>Math.min(port,tx))) {
        return path([[port,sideY],[tx,sideY],[tx,b.y]],{x:port+sign*16,y:sideY-2});
      }
    }
    const direction=a.bypassOffset?Math.sign(a.bypassOffset):link.label==='no'?1:-1;
    const bypass=split && b.rank>a.rank && tx===x && link.label!==a.straightArm &&
      (a.bypassArm?link.label===a.bypassArm:link.label==='no' || link.label==='default' || link.role==='unmatched');
    if (bypass) {
      const port=x+direction*a.w/2;
      const side=a.bypassOffset?x+a.bypassOffset:port+direction*36;
      if (clear(side)) return path([[port,sideY],[side,sideY],[side,above],[tx,above],[tx,b.y]],
        {x:port+direction*17,y:sideY-2});
    }
    if (b.rank>a.rank && clear(x) && !bypass && link.role!=='goto' && pair.kind!=='inline-reference') {
      const merge=tx!==x && !split && pair.kind!=='inline-call'?{x:tx,y:above}:undefined;
      return path([[x,y],[x,above],[tx,above],[tx,b.y]],{x:x+(split?18:0),y:y+17},merge);
    }
    if (b.outcome && b.rank>a.rank && clear(tx))
      return path([[x,y],[x,out],[tx,out],[tx,b.y]],{x,y:out});
    const side=side_lane(a,b,link,pair.kind);
    // Travel across the empty bands above and below ranks, then outside the
    // columns for the vertical part. This also handles backward/same-rank goto.
    const local=x+Math.sign(side-x)*Math.min(54,Math.abs(side-x)/2);
    const caption=link.role==='back' || link.role==='continue'?{x:side,y:(out+above)/2}:{x:local,y:out};
    return path([[x,y],[x,out],[side,out],[side,above],[tx,above],[tx,b.y]],caption);
  }

  // A return terminates its branch in place. Keep a nearby connection to the
  // common function exit; the inspector can follow every original CFG edge.
  function local_returns(data,pairs,positions,groups) {
    const endings=new Map(),multipleDestinations=new Set(),successor=new Map();
    for (const pair of pairs.values()) {
      if (pair.kind!=='flow' && pair.kind!=='folded-flow') continue;
      if (successor.has(pair.from) && successor.get(pair.from)!==pair.to) multipleDestinations.add(pair.from);
      successor.set(pair.from,pair.to);
      if (data.nodes.get(pair.to).kind!=='end') continue;
      if (!endings.has(pair.to)) endings.set(pair.to,[]);
      endings.get(pair.to).push(pair);
    }
    for (const [exit,incoming] of endings) {
      if (groups.has(exit)) continue;
      const distance=p=>positions.get(exit).rank-positions.get(p.from).rank;
      const viable=p=>!data.nodes.get(p.from).unreachable && p.links.some(e=>e.compileState!=='inactive');
      const live=incoming.filter(viable);
      const anchor=(live.length?live:incoming).reduce((a,b)=>distance(a)<=distance(b)?a:b);
      for (const pair of incoming) {
        if (pair===anchor || distance(pair)<=1 || multipleDestinations.has(pair.from)) continue;
        if (!pair.links.every(leavesFunction)) continue;
        data.nodes.get(pair.from).localExit=exit;
        pairs.delete(pair.key);
      }
    }
  }

  // A compact row compares explicit alternatives. Mixed fallthrough, folded
  // steps and dead paths retain their original source layout. Large sets use
  // local return connectors so the flowchart stays readable at normal zoom.
  function return_groups(data,pairs,excluded) {
    const incoming=new Map(),groups=new Map();
    for (const pair of pairs.values()) {
      if (data.nodes.get(pair.to).kind!=='end' || !['flow','folded-flow'].includes(pair.kind)) continue;
      if (!incoming.has(pair.to)) incoming.set(pair.to,[]);
      incoming.get(pair.to).push(pair);
    }
    for (const [end,edges] of incoming) {
      if (edges.length<2 || edges.length>4 || excluded.has(end)) continue;
      const eligible=edges.every(pair=>{
        const node=data.nodes.get(pair.from);
        return pair.kind==='flow' && !node.unreachable && node.compileState!=='inactive' &&
          pair.links.every(e=>['return','co_return'].includes(e.label) && e.compileState!=='inactive') &&
          !node.inlineCalls.some(c=>c.state==='expanded');
      });
      if (eligible) {
        groups.set(end,edges);
        for (const pair of edges) pair.returnBus=true;
      }
    }
    return groups;
  }

  function collector(edges,to,{positions,rows}) {
    const target=positions.get(to),tx=target.x+target.w/2;
    const y=(rows[target.rank-1].bottom+target.y)/2;
    const stems=edges.map(pair=>{
      const box=positions.get(pair.from);
      return {pair,x:box.x+box.w/2,bottom:box.y+box.h};
    });
    const xs=stems.map(s=>s.x);
    return {tx,y,tip:target.y,stems,left:Math.min(tx,...xs),right:Math.max(tx,...xs)};
  }

  function return_buses(groups,grid,nodes) {
    const buses=[];
    for (const [to,edges] of groups) {
      const {tx,y,tip,stems,left,right}=collector(edges,to,grid);
      for (const {pair,x,bottom} of stems) {
        Object.assign(pair,{d:'M '+x+' '+bottom+' V '+y,returnJoin:{x,y},
          box:{x:x-5,y:bottom-4,w:10,h:y-bottom+8}});
      }
      buses.push({to,routeColor:nodes.get(to).routeColor,stems:stems.map(s=>s.pair.key),join:{x:tx,y},railD:'M '+left+' '+y+' H '+right,
        d:'M '+tx+' '+y+' V '+tip,box:{x:left-5,y:y-4,w:right-left+10,h:tip-y+8}});
    }
    return buses;
  }

  // Moving a return across a loop or a nested decision can introduce a wire
  // crossing even when the route clears every card. Check actual orthogonal
  // segments; endpoints meeting on a merge are intentional.
  function crossing_outcomes(data,groups,pairs,routes,grid) {
    const horizontal=[],vertical=[],reject=new Set();
    const exits=new Map([...groups.keys()].map(key=>[data.nodes.get(key).instance,key]));
    function segments(points,owner) {
      for (let i=1;i<points.length;i++) {
        const [x,y]=points[i-1],[tx,ty]=points[i];
        if (tx!==x) horizontal.push({y,lo:Math.min(x,tx),hi:Math.max(x,tx),owner});
        if (ty!==y) vertical.push({x,lo:Math.min(y,ty),hi:Math.max(y,ty),owner});
      }
    }
    for (const [key,{points}] of routes) segments(points,data.nodes.get(pairs.get(key).from).instance);
    for (const [end,edges] of groups) {
      const {tx,y,tip,stems,left,right}=collector(edges,end,grid),owner=data.nodes.get(end).instance;
      for (const {x,bottom} of stems) segments([[x,bottom],[x,y]],owner);
      segments([[left,y],[right,y]],owner);segments([[tx,y],[tx,tip]],owner);
    }
    horizontal.sort((a,b)=>a.y-b.y);
    for (const v of vertical) {
      let lo=0,hi=horizontal.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1;
        if (horizontal[mid].y<=v.lo) lo=mid+1;else hi=mid;
      }
      for (let i=lo;i<horizontal.length && horizontal[i].y<v.hi;i++) {
        const h=horizontal[i];
        if (h.lo<v.x && v.x<h.hi) {
          if (exits.has(h.owner)) reject.add(exits.get(h.owner));
          if (exits.has(v.owner)) reject.add(exits.get(v.owner));
        }
      }
      if (reject.size===groups.size) break;
    }
    return reject;
  }

  // Many switch arms leave the same port. Place each caption on its
  // destination leg. Stacked cases keep distinct CFG edges and source sites.
  function switch_captions(pairs,positions,routed) {
    const arrivals=new Map();
    for (const pair of pairs.values()) {
      const link=pair.links[0];
      if (!['case','default','unmatched'].includes(link.role) || !routed.has(pair.key)) continue;
      if (!arrivals.has(pair.to)) arrivals.set(pair.to,[]);
      arrivals.get(pair.to).push(pair);
    }
    for (const [key,arms] of arrivals) {
      // Nested switches may share a continuation but have different selectors.
      if (arms.some(pair=>pair.from!==arms[0].from)) continue;
      const box=positions.get(key),labels=[];
      for (const pair of arms) {
        const link=pair.links[0];
        labels.push(labels.length && link.role==='case' && arms[0].links[0].role==='case'?link.label:link.detail);
        pair.caseCaption='';
        routed.get(pair.key).caption={x:box.x+box.w/2+9,y:box.y-5,anchor:'start'};
      }
      const owner=arms.find(p=>p.links[0].compileState!=='inactive') || arms[0];
      owner.caseCaption=labels.join(', ');
      owner.captionWidth=box.w/2-10;
    }
  }

  function layout(data,excluded=new Set()) {
    const {pairs,adjacent}=connections(data),groups=return_groups(data,pairs,excluded);
    const grid=position_nodes(data,groups),{positions,rows}=grid;
    local_returns(data,pairs,positions,groups);
    const lanes={left:[],right:[]};
    function side_lane(a,b,link,kind) {
      const left=kind.startsWith('inline-') || b.rank<=a.rank || link.role==='continue';
      const tracks=lanes[left?'left':'right'],lo=Math.min(a.rank,b.rank),hi=Math.max(a.rank,b.rank);
      let lane=tracks.findIndex(occupied=>occupied.every(([begin,end])=>end<lo || hi<begin));
      if (lane<0) {lane=tracks.length;tracks.push([]);}
      tracks[lane].push([lo,hi]);
      return left?-24-lane*14:grid.width+24+lane*14;
    }
    // Compute outer lane reservations before writing SVG coordinates, so that
    // all paths, nodes, culling bounds and pointer coordinates share one origin.
    const routed=new Map(),incoming=new Map();
    for (const pair of pairs.values()) {
      if (pair.returnBus) continue;
      routed.set(pair.key,route(pair,data,grid,side_lane));
      if (pair.kind==='flow' || pair.kind==='folded-flow') incoming.set(pair.to,1+(incoming.get(pair.to) || 0));
    }
    if (groups.size) {
      const crossed=crossing_outcomes(data,groups,pairs,routed,grid);
      if (crossed.size) {
        for (const end of crossed) excluded.add(end);
        for (const node of data.nodes.values()) delete node.localExit;
        return layout(data,excluded);
      }
    }
    switch_captions(pairs,positions,routed);
    const dx=36+14*lanes.left.length;
    for (const box of positions.values()) box.x+=dx;
    let w=grid.width+dx+38,h=(rows.at(-1)?.bottom || 0)+28;
    for (const pair of pairs.values()) {
      if (pair.returnBus) continue;
      const path=routed.get(pair.key);
      if (incoming.get(pair.to)<2) path.join=undefined;
      Object.assign(pair,path_geometry(path,dx));
      w=Math.max(w,pair.box.x+pair.box.w+12);h=Math.max(h,pair.box.y+pair.box.h+12);
    }
    return {positions,pairs,adjacent,mergeStems:merge_stems(pairs,routed,data),returnBuses:return_buses(groups,grid,data.nodes),w,h,controlBounds:{x:0,y:0,w,h}};
  }
  return {compose,stepKey,blockKey,sourceRoutes:source_routes};
})();
