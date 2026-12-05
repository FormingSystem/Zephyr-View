'use strict';

// Keep the control-flow graph intact. A bare return can stand for its own final
// node on screen; the function's closing brace still represents real fallthrough.
globalThis.ZephyrFlowFinals=data=>{
  const byEnd=new Map(),bareEdges=new Set(),hiddenEnds=new Set();
  for (const edge of data.edges) {
    if (!['flow','folded-flow'].includes(edge.kind) || data.nodes.get(edge.to)?.kind!=='end') continue;
    if (!byEnd.has(edge.to)) byEnd.set(edge.to,[]);
    byEnd.get(edge.to).push(edge);
    const node=data.nodes.get(edge.from);
    if (node?.control==='return' && edge.label==='return' &&
        (node.bareReturn || /^return(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*;$/.test(node.name))) bareEdges.add(edge);
  }
  for (const [end,edges] of byEnd) if (edges.every(e=>bareEdges.has(e))) hiddenEnds.add(end);
  return {byEnd,bareEdges,hiddenEnds};
};

/** One immutable project topology per index revision. File focus is a view operation. */
globalThis.ZephyrPanoramaModel=({files=[],functions=[],entries=[],objects=[],trackedObjects=[],interrupts={}},t,watched)=>{
  const groups=new Map(),nodes=new Map(),edges=[];
  const group=(uri,path)=>{
    if (!groups.has(uri)) groups.set(uri,{uri,path,nodes:[]});
    return groups.get(uri);
  };
  for (const f of files) group(f.uri,f.path).document=f;
  for (const f of files) for (const uri of f.includes || []) {
    const target=groups.get(uri);
    if (target) (target.includedBy ||= []).push(f.uri);
  }
  function add(key,kind,name,row,detail) {
    if (nodes.has(key)) return key;
    const node={key,kind,name,row,detail,file:group(row.uri,row.path)};
    nodes.set(key,node);node.file.nodes.push(node);return key;
  }
  const edge=(from,to,kind,row,detail)=>edges.push({from,to,kind,row,detail});
  for (const fn of functions) add(fn.id,'fn',fn.name,fn,'L'+fn.line);
  for (const obj of objects.filter(obj=>!obj.external)) {
    add(obj.id,'object',obj.name,obj,obj.kind);
    if (obj.targets?.length===1) edge(obj.id,obj.targets[0],'handle',obj,t('处理工作项','Handle work item'));
  }
  for (const entry of entries.filter(item=>item.api!=='main')) {
    add(entry.id,'task',entry.name,entry,entry.api);
    if (entry.targets.length===1) edge(entry.id,entry.targets[0],'entry',entry,t('任务入口','Task entry'));
  }
  const irqs=interrupts.bindings || [];
  const registrations=new Map(irqs.map(irq=>[JSON.stringify([irq.uri,irq.line,irq.column]),irq]));
  const configured=new Map();
  for (const dev of interrupts.devices || []) {
    if (dev.level!==1) continue;
    if (!configured.has(dev.line)) configured.set(dev.line,[]);
    configured.get(dev.line).push(dev.label || dev.node);
  }
  for (const irq of irqs) {
    const peers=irq.peers.length?(interrupts.shared?t('同号 · 已启用共享','Repeated · sharing enabled'):t('同号 · 核对冲突','Repeated · check conflict')):'';
    const peripherals=configured.get(irq.vector) || [];
    const detail=[irq.handler || irq.expression,t('优先级 ','Priority ')+irq.priority,peers,...peripherals].filter(Boolean).join(' · ');
    add(irq.id,'irq','IRQ '+(irq.vector ?? irq.number),irq,detail);
    if (irq.targets.length===1) edge(irq.id,irq.targets[0],'irq',irq,t('绑定处理函数','Interrupt handler'));
    for (const peer of irq.peers) if (peer<irq.id) edge(peer,irq.id,'overlap',irq,peers);
  }
  for (const fn of functions) for (const site of fn.calls) {
    if (site.callbackTargets?.length===1) {
      const detail=t('GPIO 回调绑定','GPIO callback binding')+' · '+site.name+'('+site.args+')';
      edge(fn.id,site.callbackTargets[0],'callback',site,detail);
    }
    const registration=registrations.get(JSON.stringify([site.uri,site.line,site.column]));
    if (registration && site.name===registration.api) {
      edge(fn.id,registration.id,'irq',site,t('注册中断','Register IRQ'));continue;
    }
    if (site.object) {
      const key=site.object_id ?? add('use:'+site.id,'object',site.object,site,t('对象未解析','Unresolved object'));
      const incoming=site.direction==='in';
      edge(incoming?key:fn.id,incoming?fn.id:key,'io',site,site.name);continue;
    }
    const direct=site.direction==='call' && site.targets?.length===1;
    const unknown=site.targets?.length>1?t('多个候选定义','Multiple candidates'):site.direction==='indirect'?t('间接调用','Indirect call'):
      site.direction==='unexpanded'?t('宏未展开','Unexpanded macro'):t('定义未定位','Definition unavailable');
    const library=!direct && site.linkedArchive;
    const target=direct?site.targets[0]:add('call:'+site.id,library?'library':'ref',site.name,site,library || unknown);
    edge(fn.id,target,direct || library?'call':'ref',site,site.name);
  }
  // A data object explicitly opened from the tracker appears within the existing call graph.
  for (const item of trackedObjects) {
    if (!watched?.has(item.key)) continue;
    const key=item.kernelId ?? 'data:'+item.key;
    if (!nodes.has(key)) add(key,item.kind==='global'?'global':'object',item.name,{...item,trackKey:item.key},
      item.kind==='global'?t('全局变量','Global variable'):item.kind);
    item.uses.forEach((use,useIndex)=>{
      if (!nodes.has(use.owner) || use.role==='declaration' || use.role==='definition') return;
      if (item.kernelId && use.role==='api' && nodes.get(use.owner).row.calls.some(site=>
        site.object_id===item.kernelId && site.line===use.line && site.name===use.operation)) return;
      const row={...use,trackKey:item.key,useIndex};
      for (const lane of ZephyrPanoramaModel.access_lanes(use))
        edge(lane==='in'?key:use.owner,lane==='in'?use.owner:key,'access',row,ZephyrPanoramaModel.access_label(use,t));
    });
  }
  // Keep call direction for execution from an ISR. Trace backwards from a read to its task entry.
  const outgoing=new Map(),incoming=new Map();
  function remember(map,key,edge) {
    if (!map.has(key)) map.set(key,[]);
    map.get(key).push(edge);
  }
  for (const link of edges) {
    if (link.row.conditional || nodes.get(link.from)?.row.conditional || nodes.get(link.to)?.row.conditional) continue;
    remember(outgoing,link.from,link);remember(incoming,link.to,link);
  }
  function walk(start,index,field,visit) {
    const reached=new Map([[start,null]]),pending=[start];
    function path(key) {
      const chain=[];
      while (key!==null) {chain.push(key);key=reached.get(key);}
      return chain.reverse();
    }
    for (let i=0;i<pending.length;i++) {
      const key=pending[i];
      for (const link of index.get(key) || []) {
        visit(link,()=>path(key));
        const next=link[field];
        if (link.kind!=='call' || reached.has(next)) continue;
        reached.set(next,key);pending.push(next);
      }
    }
  }
  function handoffs(id) {
    const routes=[];
    for (const binding of outgoing.get(id) || []) {
      if (binding.kind!=='irq') continue;
      walk(binding.to,outgoing,'to',(write,head)=>{
        if (write.kind!=='io' || write.row.object_id===undefined) return;
        for (const read of outgoing.get(write.to) || []) {
          if (read.kind==='handle' && /^k_work_(?:submit|schedule|reschedule)$/.test(write.row.name)) {
            routes.push([id,...head(),write.to,read.to]);continue;
          }
          if (write.row.direction!=='out' || read.kind!=='io' || read.row.direction!=='in') continue;
          walk(read.to,incoming,'from',(entry,tail)=>{
            if (entry.kind==='entry') routes.push([id,...head(),write.to,...tail(),entry.from]);
          });
        }
      });
    }
    return [...new Map(routes.map(route=>[JSON.stringify(route),route])).values()];
  }
  return {groups,nodes,edges,handoffs};
};

/** Project the selected application's translation units and statically connected execution paths. */
ZephyrPanoramaModel.application=(full,isRoot)=>{
  const nodes=new Map(),adjacent=new Map(),pending=[];
  const callsByOwner=new Map(),ownersByTarget=new Map(),entries=[],ioOwners=new Set();
  function include(key) {
    const node=full.nodes.get(key);
    if (!node || node.file.document?.inBuild===false || nodes.has(key)) return;
    nodes.set(key,node);pending.push(node);
  }
  function connect(index,from,to) {
    if (!index.has(from)) index.set(from,[]);
    index.get(from).push(to);
  }
  for (const node of full.nodes.values()) {
    if (isRoot(node.file.document) && !['ref','library'].includes(node.kind)) include(node.key);
  }
  for (const edge of full.edges) {
    if (full.nodes.get(edge.from)?.file.document?.inBuild===false || full.nodes.get(edge.to)?.file.document?.inBuild===false) continue;
    connect(adjacent,edge.from,edge.to);
    // An object can be consumed by the application and produced by a peer. Registered
    // entries can also be identified from their handler. Ordinary calls flow forward.
    if (['io','access','handle','irq','entry','overlap','callback'].includes(edge.kind)) connect(adjacent,edge.to,edge.from);
    if (edge.kind==='call') {connect(callsByOwner,edge.from,edge.to);connect(ownersByTarget,edge.to,edge.from);}
    if (edge.kind==='entry' || edge.kind==='irq' && full.nodes.get(edge.from)?.kind==='irq') entries.push(edge.to);
    if (edge.kind==='io' || edge.kind==='access') {
      const owner=full.nodes.get(edge.from)?.kind==='fn'?edge.from:edge.to;
      ioOwners.add(owner);
    }
  }
  // For a receive/send inside a helper, include the call chain back to its registered
  // thread or ISR. A shared helper's other callers need not belong to this application.
  const fromEntries=new Set(entries),callersVisited=new Set();
  for (const key of fromEntries) for (const next of callsByOwner.get(key) || []) fromEntries.add(next);
  function includeOwners(key) {
    const work=[key];
    for (let i=0;i<work.length;i++) {
      const next=work[i];if (callersVisited.has(next)) continue;
      callersVisited.add(next);
      for (const owner of ownersByTarget.get(next) || []) if (fromEntries.has(owner)) {include(owner);work.push(owner);}
    }
  }
  for (let i=0;i<pending.length;i++) {
    const node=pending[i];
    for (const peer of adjacent.get(node.key) || []) include(peer);
    if (ioOwners.has(node.key) && fromEntries.has(node.key)) includeOwners(node.key);
  }
  const groups=new Map();
  for (const [uri,group] of full.groups) {
    const members=group.nodes.filter(n=>nodes.has(n.key));
    if (members.length || isRoot(group.document)) groups.set(uri,{...group,nodes:members});
  }
  const included=full.edges.filter(e=>nodes.has(e.from) && nodes.has(e.to));
  const calls=new Map();
  for (const e of included) if (e.kind==='call' && nodes.get(e.to).kind==='fn') {
    const pair=e.from+'>'+e.to;calls.set(pair,(calls.get(pair) || 0)+1);
  }
  const edges=[];
  for (const e of included) {
    if (e.kind!=='call' || !(calls.get(e.from+'>'+e.to)>1)) {edges.push(e);continue;}
    const row=e.row,key='site:'+row.id,file=groups.get(row.uri);
    const n={key,kind:'site',name:row.name,row,detail:'',file,target:e.to};
    nodes.set(key,n);file.nodes.push(n);
    edges.push({...e,to:key},{from:key,to:e.to,kind:'definition',row,detail:nodes.get(e.to).name});
  }
  return {groups,nodes,edges,handoffs:id=>full.handoffs(id).filter(route=>route.every(key=>nodes.has(key)))};
};

ZephyrPanoramaModel.access_label=(use,t)=>{
  const labels={read:['读取','Read'],write:['写入','Write'],readwrite:['读写','Read/write'],address:['取址','Address taken'],
    definition:['定义','Definition'],declaration:['声明','Declaration'],api:['接口访问','API access']};
  const label=t(...(labels[use.role] || ['引用','Reference']));
  return use.operation?(use.role==='api'?use.operation:label+' · '+use.operation):label;
};

ZephyrPanoramaModel.access_lanes=use=>{
  if (use.role==='readwrite') return ['in','out'];
  if (use.role==='read') return ['in'];
  if (use.role==='write') return ['out'];
  if (use.role==='api') {
    if (/^k_(?:sem_take|msgq_get|fifo_get|lifo_get|mutex_lock)$/.test(use.operation)) return ['in'];
    if (/^k_(?:sem_give|msgq_put(?:_front)?|fifo_put|lifo_put|mutex_unlock)$/.test(use.operation)) return ['out'];
  }
  return ['access'];
};

// Expand lexical guards only after choosing a scope. The module matrix and handoff
// analysis still use the original call sites and their actual endpoints.
ZephyrPanoramaModel.conditional_paths=(data,t)=>{
  const nodes=new Map(data.nodes),groups=new Map(data.groups),edges=[],prefixes=new Set();
  function add(key,kind,name,row,owner,detail,target) {
    if (nodes.has(key)) return;
    let file=groups.get(row.uri);
    if (file===data.groups.get(row.uri)) {file={...file,nodes:[...file.nodes]};groups.set(row.uri,file);}
    const node={key,kind,name,row,owner,detail,file,target};
    nodes.set(key,node);file.nodes.push(node);
  }
  for (const link of data.edges) {
    const site=link.row,guards=site.guards || [];
    if (!['call','ref','callback'].includes(link.kind) || !(guards.length || site.macros?.length)) {
      edges.push(link);continue;
    }
    let from=link.from,branch;
    for (const guard of guards) {
      const key='guard:'+link.from+':'+guard.id,compileTime=guard.kind!=='runtime';
      const kind=compileTime?'guard-preprocessor':'guard-runtime';
      const row={...guard,uri:site.uri,path:site.path};
      const label=compileTime?t('编译条件','Compile-time condition'):t('运行时条件','Runtime condition');
      add(key,kind,guard.label,row,link.from,label);
      const prefix=JSON.stringify([from,key,branch]);
      if (!prefixes.has(prefix)) {
        edges.push({from,to:key,kind:'guard',branch,row,detail:guard.label});prefixes.add(prefix);
      }
      from=key;branch=guard.branch;
    }
    let to=link.to;
    if (link.kind!=='callback' && nodes.get(to).kind==='fn') {
      const key='site:'+site.id;
      add(key,'site',site.name,site,link.from,'',to);
      edges.push({from:key,to,kind:'definition',row:site,detail:nodes.get(to).name});
      to=key;
    }
    edges.push({...link,from,to,branch});
  }
  return {...data,semantic:data,groups,nodes,edges};
};

/** Group the indexed evidence, including unresolved call sites, without inferring new links. */
ZephyrPanoramaModel.modules=(data,applicationUri,t,overlay)=>{
  const titles={
    app:['当前应用','Application','应用','App'],kernel:['内核服务','Kernel services','内核','Kernel'],
    drivers:['设备驱动','Device drivers','驱动','Drivers'],platform:['架构与平台','Architecture & platform','平台','Platform'],
    subsys:['系统子系统','Subsystems','子系统','Subsystems'],lib:['公共库','Libraries','公共库','Libraries'],
    other:['工程组件','Project components','组件','Components'],ref:['待解析目标','Unresolved targets','待解析','Unresolved']
  };
  const buckets=new Map(),owner=new Map(),cells=new Map(),incident=new Map();
  const appRoot=applicationUri?.replace(/\/+$/,'');
  function category(n) {
    if (n.kind==='ref') return 'ref';
    if (n.kind==='library') return 'lib';
    const document=n.file.document,p=n.file.path.replaceAll('\\','/').toLowerCase().replace(/^\.\//,'');
    if (document?.application ?? (appRoot && n.file.uri.startsWith(appRoot+'/'))) return 'app';
    const role=p.replace(/^include\/zephyr\//,'');
    if (/^kernel(?:\/|[_.])/.test(role)) return 'kernel';
    if (/^drivers\//.test(role)) return 'drivers';
    if (/^(arch|soc|boards|platform|devicetree|dt-bindings)(?:\/|\.)/.test(role)) return 'platform';
    if (/^(subsys|bluetooth|net|usb|logging|tracing|fs|settings|shell|mgmt)\//.test(role)) return 'subsys';
    if (/^(lib|sys|toolchain|posix)\//.test(role)) return 'lib';
    return 'other';
  }
  for (const n of data.nodes.values()) {
    if (n.kind==='site' || !overlay && !['fn','ref','library'].includes(n.kind)) continue;
    const id=category(n),[zh,en,shortZh,shortEn]=titles[id];
    if (!buckets.has(id)) buckets.set(id,{id,name:t(zh,en),short:t(shortZh,shortEn),members:[],functions:0,librarySites:0,internal:0});
    const bucket=buckets.get(id);bucket.members.push(n);if (n.kind==='fn') bucket.functions++;
    if (n.kind==='library') bucket.librarySites++;
    owner.set(n.key,id);
  }
  function record(key,link) {
    if (!incident.has(key)) incident.set(key,[]);
    incident.get(key).push(link);
  }
  for (const evidence of data.edges) {
    if (evidence.kind==='definition') continue;
    const site=data.nodes.get(evidence.to);
    const link=site?.kind==='site'?{...evidence,to:site.target}:evidence;
    const from=owner.get(link.from),to=owner.get(link.to);
    if (!from || !to || !overlay && !['call','ref'].includes(link.kind)) continue;
    const id=from+'>'+to;
    if (!cells.has(id)) cells.set(id,{id,from,to,links:[]});
    cells.get(id).links.push(link);if (from===to) buckets.get(from).internal++;
    record(link.from,link);if (link.from!==link.to) record(link.to,link);
  }
  const ordered=[...Object.keys(titles)].map(key=>buckets.get(key)).filter(Boolean);
  return {buckets,owner,cells,ordered,incident};
};
