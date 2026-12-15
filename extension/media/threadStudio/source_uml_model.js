'use strict';

if (typeof module!=='undefined' && module.exports) require('./project_panorama_model');

/** A projection of a single application index revision, shared by the canvas and file exporter. */
globalThis.ZephyrSourceUml=(()=>{
  const english=(_zh,en)=>en;
  function flow_label(edge,source,destination,t) {
    const role={back:t('回到循环','Loop back'),goto:'goto '+destination.name,continue:'continue',break:'break',
      fallthrough:t('贯穿','Fall through'),unmatched:t('未匹配','No match')}[edge.role];
    if (edge.role==='case') return 'case '+edge.label;
    const branch={yes:t('成立','True'),no:source.hasElse?t('否则','Else'):t('不成立','False'),
      default:'default',loop:t('回到循环','Loop back')}[edge.label];
    if (branch && role && branch!==role) return branch+' · '+role;
    return branch || role || edge.label || '';
  }

  function activity(fn,cfg,t=english) {
    if (!fn || !cfg?.nodes?.length || !Array.isArray(cfg.edges)) return;
    const file={uri:fn.uri,path:fn.path,nodes:[]},nodes=new Map();
    for (const item of cfg.nodes) {
      const name=item.kind==='end'?t('出口','Exit'):item.header || item.name;
      const row={id:fn.id,step:item.id,name:fn.name,uri:fn.uri,path:fn.path,line:item.line,column:item.column};
      const detail=item.unreachable?t('从函数入口不可达','Unreachable from function entry'):'';
      const node={...item,key:item.id,name,file,row,detail};
      file.nodes.push(node);nodes.set(node.key,node);
    }
    const edges=cfg.edges.map(edge=>{
      const source=nodes.get(edge.from),dest=nodes.get(edge.to);
      return {...edge,kind:'flow',row:source.row,detail:flow_label(edge,source,dest,t)};
    });
    return {type:'activity',title:t('活动图','Activity diagram')+' · '+fn.name,entry:cfg.entry,nodes,edges,
      groups:new Map([[fn.uri,file]]),handoffs:()=>[]};
  }

  // Project only the current application's roots and reachable dependencies, just as the panorama does.
  function communication(model,t=english) {
    const root=file=>!!file && (file.applicationRoot ?? file.application ?? (model.applicationUri && file.uri.startsWith(model.applicationUri+'/')));
    const rootUris=new Set(model.files.filter(root).map(f=>f.uri));
    const watched=new Set((model.trackedObjects || []).filter(o=>!o.detailOnly && (rootUris.has(o.uri) ||
      o.uses.some(use=>rootUris.has(use.uri)))).map(o=>o.key));
    const full=ZephyrPanoramaModel(model,t,watched),app=ZephyrPanoramaModel.application(full,root);
    // Panorama uses a synthetic node for each repeated call to a definition. UML has one
    // participant for that definition and one independently navigable message for each source site.
    const nodes=new Map(),groups=new Map();
    for (const [uri,file] of app.groups) groups.set(uri,{...file,nodes:[]});
    for (const node of app.nodes.values()) {
      if (node.kind==='site') continue;
      const file=groups.get(node.file.uri),participant={...node,file};
      file.nodes.push(participant);nodes.set(node.key,participant);
    }
    const edges=app.edges.filter(e=>e.kind!=='definition').map(e=>{
      const to=app.nodes.get(e.to);
      const call=['ref','call','io'].includes(e.kind) && typeof e.row.args==='string';
      return {...e,to:to.kind==='site'?to.target:e.to,detail:call?e.row.name+'('+e.row.args+')':e.detail};
    });
    const entry=model.functions.find(fn=>fn.name==='main' && rootUris.has(fn.uri) && nodes.has(fn.id))?.id ?? nodes.keys().next().value;
    return {type:'communication',title:t('应用通信图','Application communication diagram'),entry,nodes,groups,edges,handoffs:app.handoffs};
  }

  // PlantUML parses directives, Creole markup, URLs, colour names, escapes and %functions.
  // Encode syntax-significant characters as literal Unicode glyphs, including in filenames and guards.
  function literal(value) {
    const chars=Array.from(String(value ?? '').replace(/\s+/gu,' ').trim());
    return chars.map((ch,i)=>{
      const markup='*/_-'.includes(ch) && (chars[i-1]===ch || chars[i+1]===ch);
      if (!markup && /^[\p{L}\p{N}_ .,;:(){}=*+?/'·-]$/u.test(ch)) return ch;
      return '<U+'+ch.codePointAt(0).toString(16).toUpperCase().padStart(4,'0')+'>';
    }).join('');
  }
  const location=row=>'L'+row.line+(Number.isInteger(row.column)?':'+(row.column+1):'');
  const source_comment=row=>"' "+literal(row.path)+' · '+location(row);
  const source_order=({row:a},{row:b})=>
    (a.path || '').localeCompare(b.path || '') || a.line-b.line || (a.column??0)-(b.column??0);

  // Incoming reads point *at* the executing function. An IRQ/entry binding
  // also points at a function, but its declaration isn't in the handler.
  function message_owner(data,{from,to,kind,row}) {
    const source=data.nodes.get(from);
    const owner=source?.kind==='fn'?source:
      kind==='access' || kind==='io'?data.nodes.get(to):undefined;
    if (owner?.kind!=='fn' || owner.row.uri!==row.uri || !Number.isInteger(row.column)) return;
    if (owner.row.line<=row.line && row.line<=owner.row.end) return owner.row;
  }

  // Control-flow ranges end just after the last token. Two statements can
  // share a line and the second can start exactly at the end of the first.
  function activity_step(graph,{line,column}) {
    return graph.nodes.find(node=>node.kind!=='start' && node.kind!=='end' &&
      (node.line<line || node.line===line && node.column<=column) &&
      (line<node.endLine || line===node.endLine && column<node.endColumn));
  }

  // Look up lexical owners, not graph predecessors: an early exit, a loop
  // back edge or case fallthrough need not come from the enclosing decision.
  const guardIndexes=new WeakMap();
  function activity_guard(graph,site,guard) {
    if (!guardIndexes.has(graph)) guardIndexes.set(graph,{
      nodes:new Map(graph.nodes.map(n=>[n.id,n])),sites:new WeakMap()
    });
    const {nodes,sites}=guardIndexes.get(graph);
    if (!sites.has(site)) sites.set(site,activity_step(graph,site));
    const step=sites.get(site);
    if (!step || !site.guards?.includes(guard)) return;
    const scopes=(step.inlineScopes || []).filter(scope=>nodes.get(scope.owner)?.control!=='preprocessor');
    const guards=site.guards.filter(item=>item.kind!=='preprocessor');
    const scope=scopes[guards.indexOf(guard)];
    if (!scope || scopes.length!==guards.length) return;
    const decision=nodes.get(scope.owner);
    if (decision?.kind!=='decision') return;
    const arm=guard.branch==='true'?'yes':guard.branch==='false'?'no':guard.branch;
    if (arm!==scope.arm && !(decision.control==='switch' && arm?.endsWith(' / '+scope.arm))) return;
    // A for-loop test can start after its initializer, on another line.
    // Only its own body scope and the same complete header justify that offset.
    if (decision.line!==guard.line || decision.column!==guard.column) {
      if (decision.control!=='for' || decision.header!==guard.label) return;
    }
    return {step,decision,arm};
  }

  // The entry and exit span the function, not its call sites. Keep the
  // reverse lookup local to this function until the user opens communication.
  const callsByOwner=new WeakMap();
  function activity_calls(fn,step) {
    if (!fn?.calls?.length || !step || step.kind==='start' || step.kind==='end') return [];
    if (!callsByOwner.has(fn)) {
      const sites=fn.calls.filter(site=>site.uri===fn.uri && Number.isInteger(site.column));
      callsByOwner.set(fn,sites.sort((a,b)=>a.line-b.line || a.column-b.column));
    }
    const sites=callsByOwner.get(fn);
    function lowerBound(line,column) {
      let lo=0,hi=sites.length;
      while (lo<hi) {
        const mid=(lo+hi)>>>1,site=sites[mid];
        if (site.line<line || site.line===line && site.column<column) lo=mid+1;
        else hi=mid;
      }
      return lo;
    }
    return sites.slice(lowerBound(step.line,step.column),lowerBound(step.endLine,step.endColumn));
  }

  // A callback registration can emit both a call and a binding. Prefer
  // the call itself. For reads the executing function is the destination.
  function call_message(data,index,owner,site) {
    const owners=index.callSites??=new Map();
    if (!owners.has(owner)) {
      const byId=new Map();
      for (const {pair} of index.relations.get(owner) || []) for (const link of pair.links) {
        if (message_owner(data,link)?.id!==owner || !['call','ref','io','irq','callback'].includes(link.kind)) continue;
        const {id}=link.row;
        if (!byId.has(id) || link.kind!=='callback') byId.set(id,{pair,link});
      }
      owners.set(owner,byId);
    }
    const result=owners.get(owner).get(site.id),row=result?.link.row;
    if (row && row.uri===site.uri && row.line===site.line && row.column===site.column) return result;
  }

  function findRows(rows,query) {
    if (!query) return rows;
    const tests=query.toLowerCase().split(/\s+/).map(term=>{
      const at=/^l(\d+)(?::(\d+))?$/.exec(term);
      if (!at) return item=>item.search.includes(term);
      return ({row})=>row.line===Number(at[1]) && (!at[2] || row.column+1===Number(at[2]));
    });
    return rows.filter(item=>tests.every(test=>test(item)));
  }

  function messageText({row,detail},guards,ends=[]) {
    return [...ends,detail,row.path,location(row),guards(row)].join(' ').toLowerCase();
  }

  // The same call can contribute several relationships. Index the actual
  // message object, not just its source position or the wire it belongs to.
  function message_index(data,layout,guards) {
    const rows=[];
    for (const pair of layout.pairs.values()) {
      const ends=[data.nodes.get(pair.from).name,data.nodes.get(pair.to).name];
      for (const link of pair.links) {
        const {row}=link;
        const search=messageText(link,guards,ends);
        rows.push({pair,link,row,search});
      }
    }
    rows.sort(source_order);
    // Reuse the ordered rows for one-hop searches. A shared IRQ or a
    // bidirectional access does not establish a caller/callee direction.
    const incoming=new Map(),outgoing=new Map(),positions=new Map();
    function append(index,key,item) {
      if (!index.has(key)) index.set(key,[]);
      index.get(key).push(item);
    }
    for (const [i,item] of rows.entries()) {
      positions.set(item.link,i);
      const {from,to,kind}=item.pair;
      if (from===to || kind==='overlap' || kind==='readwrite') continue;
      append(incoming,to,item);
      append(outgoing,from,item);
    }
    const find=(query,scope=rows)=>findRows(scope,query);
    // One directional scope has one fixed endpoint. Group the opposite
    // endpoint by identity, including same-name functions in different files.
    // Build only on traversal and let temporary query results be collected.
    const senders=new WeakMap(),receivers=new WeakMap();
    function peers(scope,up) {
      const grouped=up?senders:receivers;
      if (grouped.has(scope)) return grouped.get(scope);
      const byKey=new Map(),groups=[];
      let largest=0;
      for (const item of scope) {
        const key=up?item.pair.from:item.pair.to;
        if (!byKey.has(key)) {
          const group={key,slot:groups.length,sites:[]};
          byKey.set(key,group);groups.push(group);
        }
        const {sites}=byKey.get(key);
        sites.push(item);
        largest=Math.max(largest,sites.length);
      }
      const result={byKey,groups,largest};
      grouped.set(scope,result);
      return result;
    }
    return {rows,positions,find,incoming,outgoing,peers};
  }

  // Index the layout, not the mounted cards. Offscreen cards are virtualized
  // and the activity renderer can replace the synthetic exit with local ends.
  function outline(data,layout,describe) {
    const rows=[],types=new Map(),relations=new Map();
    for (const key of layout.positions.keys()) {
      const node=data.nodes.get(key);
      if (!node) continue;
      const type=describe(node),file=node.row.path || '',at=location(node.row);
      const search=[node.name,file,at,type].join(' ').toLowerCase();
      types.set(type,(types.get(type) || 0)+1);
      rows.push({node,row:node.row,type,file,at,search});
      relations.set(key,[]);
    }
    if (data.type==='activity') rows.sort((a,b)=>a.node.row.line-b.node.row.line || a.node.row.column-b.node.row.column);
    for (const pair of layout.pairs.values()) {
      const from=relations.get(pair.from),to=relations.get(pair.to);
      if (!from || !to) continue;
      const shared=pair.from===pair.to || pair.kind==='overlap' || pair.kind==='readwrite';
      from.push({pair,peer:data.nodes.get(pair.to),direction:shared?'both':'out'});
      if (to!==from) to.push({pair,peer:data.nodes.get(pair.from),direction:shared?'both':'in'});
    }
    const order={in:0,both:1,out:2};
    for (const links of relations.values()) links.sort((a,b)=>order[a.direction]-order[b.direction]);
    const find=(query,type)=>findRows(type?rows.filter(row=>row.type===type):rows,query);
    return {rows,types,relations,find};
  }

  // Count distinct peers, not source sites or message kinds. Cache only links
  // for visited participants. A self-loop or overlap has no upstream peer.
  function directions(index,anchor) {
    const cache=index.directions??=new Map();
    if (cache.has(anchor)) return cache.get(anchor);
    const all=index.relations.get(anchor),incoming=[],outgoing=[];
    const peers=new Set(),senders=new Set(),receivers=new Set();
    for (const link of all) {
      const {pair,peer,direction}=link;
      if (peer.key===anchor) continue;
      peers.add(peer.key);
      if (pair.kind==='overlap') continue;
      if (direction!=='out') {incoming.push(link);senders.add(peer.key);}
      if (direction!=='in') {outgoing.push(link);receivers.add(peer.key);}
    }
    const result={all,in:incoming,out:outgoing,counts:{all:peers.size,in:senders.size,out:receivers.size}};
    cache.set(anchor,result);
    return result;
  }

  // Page by peer, never by wire. Two directions, several message kinds and
  // repeated sites must stay together. Recursion belongs to the center card.
  const peerPages=new WeakMap();
  function peer_pages(links,anchor) {
    if (peerPages.has(links)) return peerPages.get(links);
    const size=6,peers=new Map(),pages=[],byPair=new Map(),self=[];
    for (const link of links) {
      const key=link.peer.key;
      if (key===anchor) {self.push(link);continue;}
      if (!peers.has(key)) peers.set(key,Math.floor(peers.size/size));
      const page=peers.get(key);
      (pages[page]??=[]).push(link);
      byPair.set(link.pair.key,page);
    }
    const result={size,count:peers.size,pages,byPair,self};
    peerPages.set(links,result);
    return result;
  }

  // A focused diagram contains only messages incident to the chosen participant.
  // Keep the full layout immutable so returning to it needs no second layout pass.
  function neighborhood(data,full,index,anchor,width,scope='all',links=directions(index,anchor)[scope]) {
    const peers=new Map(),pairs=new Map(),adjacent=new Map([[anchor,[]]]);
    for (const {pair,peer,direction,sites} of links) {
      if (!peers.has(peer.key)) {
        peers.set(peer.key,{...full.positions.get(peer.key),key:peer.key,incoming:scope==='in' || direction==='in',links:[]});
        if (peer.key!==anchor) adjacent.set(peer.key,[]);
      }
      const lane=peers.get(peer.key);
      // A reciprocal pair shares one card and uses separate ports.
      const local={...pair,sites};
      lane.links.push(local);pairs.set(local.key,local);
      adjacent.get(pair.from).push([pair.to,1]);adjacent.get(pair.to).push([pair.from,-1]);
    }
    const nodes=new Map(),groups=new Map();
    for (const key of adjacent.keys()) {
      const node=data.nodes.get(key),uri=node.file.uri;
      if (!groups.has(uri)) groups.set(uri,{...node.file,nodes:[]});
      const file=groups.get(uri),copy={...node,file};
      file.nodes.push(copy);nodes.set(key,copy);
    }
    const local={...data,nodes,groups,entry:anchor,edges:[...pairs.values()].flatMap(p=>p.links),handoffs:()=>[]};
    const center={...full.positions.get(anchor)},positions=new Map([[anchor,center]]);
    const sides=[[],[]];
    for (const peer of peers.values()) if (peer.key!==anchor) {
      sides[peer.incoming?0:1].push(peer);
      positions.set(peer.key,peer);
    }
    const frame=place_neighbors(center,sides,width,peers.has(anchor));
    for (const pair of peers.get(anchor)?.links || []) Object.assign(pair,recursive_wire(center));
    for (const side of sides) {
      // Ordered ports separate arrowheads on wide diagrams. The narrow stack
      // keeps its shared vertical bus, with distinct ports for reciprocal links.
      const count=side.reduce((n,p)=>n+p.links.length,0);
      const pitch=Math.min(10,(center.h-12)/Math.max(1,count-1));
      let port=-(count-1)/2;
      for (const peer of side) peer.links.forEach((pair,i)=>{
        const offset=(i-(peer.links.length-1)/2)*10;
        const hubOffset=frame.stacked?offset:port++*pitch;
        Object.assign(pair,neighbor_wire(center,peer,pair.from===anchor,offset,hubOffset,frame));
      });
    }
    return {data:local,layout:{positions,pairs,adjacent,...frame}};
  }

  function place_neighbors(center,sides,width,recursive) {
    const gap=88,margin=38;
    const spans=sides.map(side=>side.reduce((w,p)=>Math.max(w,p.w+gap),0));
    const minWidth=spans[0]+center.w+spans[1]+16;
    const stacked=width<minWidth;
    const widest=Math.max(center.w,...spans.map(span=>span-gap));
    if (stacked) center.w=widest;
    // Small screens stack cards. Reserve an extra row only for captions.
    const spacing=peer=>stacked && peer.links.every(p=>p.kind==='call' && p.links.length===1)?12:30;
    const heights=sides.map(side=>side.reduce((h,p)=>h+p.h+spacing(p),0));
    if (stacked && recursive) heights[0]+=36;
    const h=stacked?heights[0]+center.h+heights[1]:Math.max(center.h,heights[0]-30,heights[1]-30);
    const w=stacked?widest:minWidth-16;
    center.x=margin+(stacked?0:spans[0]);
    center.y=margin+(stacked?heights[0]:(h-center.h)/2);
    sides.forEach((side,i)=>{
      let y=stacked?(i?center.y+center.h:margin):margin+(h-heights[i]+30)/2;
      for (const peer of side) {
        if (stacked && i) y+=spacing(peer);
        if (stacked) peer.w=widest;
        peer.x=stacked?margin:i?center.x+center.w+gap:center.x-gap-peer.w;
        peer.y=y;y+=peer.h;
        if (!stacked || !i) y+=spacing(peer);
      }
    });
    return {w:w+2*margin,h:h+2*margin,area:{w:stacked?w+48:w,h},stacked,minWidth};
  }

  function recursive_wire({x,y,w}) {
    const mid=x+w/2,top=y-24;
    return {d:'M '+(mid-18)+' '+y+' V '+top+' H '+(mid+18)+' V '+y,
      box:{x,y:top-10,w,h:36},captionPoint:{x:mid,y:top}};
  }

  function neighbor_wire(center,peer,outgoing,offset,hubOffset,frame) {
    const {stacked,w:width}=frame,side=peer.incoming?-1:1;
    const port=(box,dy)=>({x:box.x+(side>0?box.w:0),y:box.y+box.h/2+dy});
    const hub=port(center,hubOffset),end=port(peer,offset);
    if (!stacked) end.x-=side*peer.w;
    const a=outgoing?hub:end,b=outgoing?end:hub;
    const bend=stacked?(side<0?14:width-14):(a.x+b.x)/2;
    const path=stacked?' H '+bend+' V '+b.y+' H '+b.x:' C '+bend+' '+a.y+' '+bend+' '+b.y+' '+b.x+' '+b.y;
    const d='M '+a.x+' '+a.y+path;
    const x=Math.min(a.x,b.x,bend)-6,y=Math.min(a.y,b.y)-8;
    const captionPoint=stacked?{x:peer.x+peer.w/2,y:peer.incoming?peer.y+peer.h+24:peer.y-4}:
      {x:end.x-side*38,y:end.y};
    return {d,captionPoint,box:{x,y,w:Math.max(a.x,b.x,bend)-x+6,h:Math.max(a.y,b.y)-y+8}};
  }

  // Entry, final and choice pseudo-states share the UML activity glyphs. Named states
  // let arbitrary CFG edges (including goto) be emitted even for disconnected regions.
  function activity_text(model,aliases) {
    const lines=['hide empty description',source_comment(model.nodes.get(model.entry).row)];
    const {bareEdges,hiddenEnds}=ZephyrFlowFinals(model),local=new Set([...bareEdges].map(e=>e.from));
    for (const node of model.nodes.values()) {
      if (hiddenEnds.has(node.key)) continue;
      const id=aliases.get(node.key),tag=local.has(node.key)?'end':{start:'start',end:'end',decision:'choice'}[node.kind];
      const caption=literal(node.name)+'\\n'+literal(location(node.row));
      if (tag) {
        lines.push('state '+id+' <<'+tag+'>>');
        if (tag==='choice' || node.unreachable || local.has(node.key)) {
          lines.push('note right of '+id+' : '+caption+(node.unreachable?'\\n'+literal(node.detail):''));
        }
      } else {
        const suffix=node.unreachable?'\\n'+literal(node.detail):'';
        lines.push('state "'+caption+suffix+'" as '+id);
      }
    }
    for (const edge of model.edges) {
      if (bareEdges.has(edge)) continue;
      lines.push(aliases.get(edge.from)+' --> '+aliases.get(edge.to)+(edge.detail?' : '+literal(edge.detail):''));
    }
    return lines;
  }

  function communication_text(model,aliases) {
    const lines=['left to right direction'];
    const types={fn:'function',task:'task',irq:'IRQ',object:'object',global:'global',library:'linked library',ref:'unresolved'};
    for (const node of model.nodes.values()) {
      const kind=node.kind==='object' && typeof node.key==='string' && node.key.startsWith('use:')?'unresolved object':types[node.kind];
      const caption=[node.name,location(node.row)].map(literal).join('\\n');
      lines.push(source_comment(node.row),'object "'+caption+'" as '+aliases.get(node.key)+' <<'+kind+'>>');
    }
    for (const edge of model.edges) {
      const {row}=edge,context=(row.guards || []).map(g=>g.label+' · '+g.branch);
      if (row.conditional && !context.length) context.push('conditional');
      const text=[edge.detail,...context,location(row)].map(literal).join('\\n');
      const arrow=edge.kind==='overlap'?' .. ':['ref','callback'].includes(edge.kind)?' ..> ':' --> ';
      lines.push(source_comment(row),aliases.get(edge.from)+arrow+aliases.get(edge.to)+' : '+text);
    }
    return lines;
  }

  function plantuml(model) {
    if (!model?.nodes?.size) return;
    const aliases=new Map();
    for (const key of model.nodes.keys()) aliases.set(key,'N'+(aliases.size+1));
    const body=model.type==='activity'?activity_text(model,aliases):communication_text(model,aliases);
    return ['@startuml','title '+literal(model.title),...body,'@enduml',''].join('\n');
  }

  return {activity,communication,plantuml,outline,directions,peer_pages,neighborhood,location,source_order,message_index,
    findRows,messageText,message_owner,activity_step,activity_guard,activity_calls,call_message};
})();
if (typeof module!=='undefined' && module.exports) module.exports=globalThis.ZephyrSourceUml;

