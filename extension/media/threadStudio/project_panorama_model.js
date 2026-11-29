'use strict';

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
    const target=direct?site.targets[0]:add(JSON.stringify([fn.id,site.name,unknown]),'ref',site.name,site,unknown);
    edge(fn.id,target,direct?'call':'ref',site,site.name);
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
    if (/^k_(?:sem_give|msgq_put|fifo_put|lifo_put|mutex_unlock)$/.test(use.operation)) return ['out'];
  }
  return ['access'];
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
    if (!overlay && !['fn','ref'].includes(n.kind)) continue;
    const id=category(n),[zh,en,shortZh,shortEn]=titles[id];
    if (!buckets.has(id)) buckets.set(id,{id,name:t(zh,en),short:t(shortZh,shortEn),members:[],functions:0,internal:0});
    const bucket=buckets.get(id);bucket.members.push(n);if (n.kind==='fn') bucket.functions++;
    owner.set(n.key,id);
  }
  function record(key,link) {
    if (!incident.has(key)) incident.set(key,[]);
    incident.get(key).push(link);
  }
  for (const link of data.edges) {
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
