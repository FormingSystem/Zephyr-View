'use strict';

/** One index per project revision. Keep original rows for source navigation. */
globalThis.ZephyrCallPath=(()=>{
  const maxDepth=64;
  const empty=Object.freeze([]);

  function unresolved(site) {
    if (site.direction==='unexpanded') return 'macro';
    if (site.direction==='indirect' || site.shadowed) return 'indirect';
    if (site.targets?.length>1) return 'ambiguous';
    if (site.linkedArchive) return 'library';
    return 'unresolved';
  }

  function index({functions=[],files=[],entries=[],interrupts={}}) {
    const byId=new Map(functions.map(fn=>[fn.id,fn]));
    const excluded=new Set(files.filter(file=>file.inBuild===false).map(file=>file.uri));
    const roots=new Map(),incoming=new Map(),outgoing=new Map();

    function target(row) {
      if (row.targets?.length!==1) return;
      const fn=byId.get(row.targets[0]);
      // Opening a non-build file for inspection cannot give the current image a new caller.
      if (fn && excluded.has(row.uri)===excluded.has(fn.uri)) return fn;
    }

    function register(row,label) {
      const fn=target(row);
      if (!fn || !label || row.conditional || fn.conditional || excluded.has(fn.uri)) return;
      if (!roots.has(fn.id)) roots.set(fn.id,new Set());
      roots.get(fn.id).add(label);
    }
    for (const row of entries) register(row,row.name);
    for (const irq of interrupts.bindings || []) {
      const number=irq.vector ?? irq.number;
      if (number!==undefined) register(irq,'IRQ '+number);
    }

    for (const caller of functions) {
      if (!caller.calls?.length) continue;
      const groups=new Map();
      for (const site of caller.calls) {
        // An object access or a registered callback is not a call into its endpoint.
        if (site.direction!=='call' && site.direction!=='indirect' && site.direction!=='unexpanded') continue;
        const fn=site.direction==='call' && !site.shadowed && site.lookup!==false?target(site):undefined;
        const reason=fn?undefined:unresolved(site);
        const key=fn?fn.id:JSON.stringify([reason,site.name,site.linkedArchive,site.targets]);
        if (!groups.has(key)) {
          const sites=[];
          groups.set(key,fn?{fn,name:fn.name,sites}:{fn,name:site.name,sites,reason});
          if (fn) {
            if (!incoming.has(fn.id)) incoming.set(fn.id,[]);
            incoming.get(fn.id).push({fn:caller,name:caller.name,sites});
          }
        }
        groups.get(key).sites.push(site);
      }
      if (groups.size) outgoing.set(caller.id,[...groups.values()]);
    }

    const up=id=>incoming.get(id) || empty;
    const down=id=>outgoing.get(id) || empty;
    const entry=id=>roots.has(id)?[...roots.get(id)].join(' · '):undefined;

    // A caller alone is insufficient when it calls the same function at two lines.
    // Leave both choices available in up() until the reader picks a specific site.
    function path(id) {
      const rows=[],seen=new Set();
      let fn=byId.get(id);
      while (fn) {
        seen.add(fn.id);
        const row={fn,via:undefined};
        rows.push(row);
        const parents=up(fn.id);
        if (roots.has(fn.id) || rows.length===maxDepth || parents.length!==1) break;
        const parent=parents[0];
        if (parent.sites.length!==1 || seen.has(parent.fn.id)) break;
        row.via=parent.sites[0];
        fn=parent.fn;
      }
      return rows.reverse();
    }

    return {up,down,entry,path};
  }

  return {index};
})();
