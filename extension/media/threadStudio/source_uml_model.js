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
      rows.push({node,type,file,at,search});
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
    return {rows,types,relations};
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

  return {activity,communication,plantuml,outline,location};
})();
if (typeof module!=='undefined' && module.exports) module.exports=globalThis.ZephyrSourceUml;

