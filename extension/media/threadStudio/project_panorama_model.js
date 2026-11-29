'use strict';

/** One immutable project topology per index revision. File focus is a view operation. */
globalThis.ZephyrPanoramaModel=({files=[],functions=[],entries=[],objects=[],interrupts={}},t)=>{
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
  // Lay adjacent translation units out together, starting with the application entry.
  const adjacent=new Map();
  for (const link of edges) {
    const from=nodes.get(link.from).file,to=nodes.get(link.to).file;
    if (from===to) continue;
    if (!adjacent.has(from)) adjacent.set(from,new Set());
    adjacent.get(from).add(to);
  }
  const ordered=[],seen=new Set();
  const main=functions.find(fn=>fn.name==='main');
  for (const root of [groups.get(main?.uri),...groups.values()]) {
    if (!root || seen.has(root)) continue;
    const next=[root];seen.add(root);
    for (let i=0;i<next.length;i++) {
      const file=next[i];ordered.push(file);
      for (const peer of adjacent.get(file) || []) if (!seen.has(peer)) {seen.add(peer);next.push(peer);}
    }
  }
  return {groups,nodes,edges,handoffs,ordered};
};
