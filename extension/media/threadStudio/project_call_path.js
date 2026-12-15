'use strict';

/** One index per project revision. Keep original rows for source navigation. */
globalThis.ZephyrCallPath=(()=>{
  const maxDepth=64,maxFunctions=4096,maxSites=32768;
  const empty=Object.freeze([]);
  const identity=site=>site && JSON.stringify([site.uri,site.line,site.column,site.name,site.signature]);

  // Numeric handles are revision-local. Never let a duplicate source identity
  // replace the first match, even when one definition happens to be inactive.
  function uniqueSources(rows) {
    const sources=new Map();
    for (const row of rows) {
      const key=identity(row);
      sources.set(key,sources.has(key)?undefined:row);
    }
    return sources;
  }

  // Match definitions by object identity in the same index. Pair occurrences
  // in order so even a recursive visit can consume each step at most once.
  function sharedSteps(left,right) {
    const positions=new Map();
    for (let i=right.length-1;i>=0;i--) {
      const {fn}=right[i];
      if (!positions.has(fn)) positions.set(fn,[]);
      positions.get(fn).push(i);
    }

    // A and B may occur in opposite order on two valid paths. The longest
    // increasing sequence of right-hand positions keeps shared nodes in order
    // without visiting the call graph or building a quadratic alignment table.
    const tails=[];
    for (const [i,{fn}] of left.entries()) {
      const j=positions.get(fn)?.pop();
      if (j===undefined) continue;
      let low=0,high=tails.length;
      while (low<high) {
        const mid=Math.floor((low+high)/2);
        if (tails[mid].j<j) low=mid+1;
        else high=mid;
      }
      tails[low]={i,j,previous:tails[low-1]};
    }
    const steps=[];
    for (let step=tails.at(-1);step;step=step.previous) {
      steps.push({shared:true,left:step.i,right:step.j});
    }
    return steps.reverse();
  }

  // A step carries its incoming call site. Half-open difference ranges include
  // that call into the shared target when the two routes reach it differently.
  function align(left,right) {
    const result=[];
    let startLeft=0,startRight=0;
    for (const step of sharedSteps(left,right)) {
      const {left:i,right:j}=step;
      if (i!==startLeft || j!==startRight || left[i].via!==right[j].via) {
        result.push({shared:false,left:[startLeft,i+1],right:[startRight,j+1]});
      }
      result.push(step);
      startLeft=i+1;
      startRight=j+1;
    }
    if (startLeft<left.length || startRight<right.length) {
      result.push({shared:false,left:[startLeft,left.length],right:[startRight,right.length]});
    }
    return result;
  }

  function completePath(path) {
    if (!Array.isArray(path) || !path.length) return false;
    for (const [i,step] of path.entries()) {
      if (!step?.fn || (i===0?step.via!=null:!step.via)) return false;
    }
    return true;
  }

  function adjacent(path,index) {
    if (!Number.isInteger(index) || index<1 || !completePath(path) || index>=path.length) return;
    return {previous:index>1?index-1:undefined,next:index+1<path.length?index+1:undefined};
  }

  // Calls live on destination steps, but a choice belongs to the caller.
  // A shared destination alone cannot justify switching to a different caller.
  function walk(left,right,side,index) {
    if (side!=='left' && side!=='right') return;
    const paths={left,right},other=side==='left'?'right':'left';
    const path=paths[side],steps=adjacent(path,index);
    if (!steps || !completePath(paths[other])) return;
    const caller=align(left,right).find(row=>row.shared && row[side]===index-1);
    let alternate;
    if (caller) {
      const peer=caller[other]+1,via=paths[other][peer]?.via;
      if (via && via!==path[index].via) alternate=peer;
    }
    return {...steps,alternate};
  }

  function unresolved(site) {
    if (site.direction==='unexpanded') return 'macro';
    if (site.direction==='indirect' || site.shadowed) return 'indirect';
    if (site.targets?.length>1) return 'ambiguous';
    if (site.linkedArchive) return 'library';
    return 'unresolved';
  }

  function sourceOrder(a,b) {
    return a.sites[0].line-b.sites[0].line || a.sites[0].column-b.sites[0].column;
  }

  function routeGroup(child,rows,status,state) {
    const sites=[];
    let active=false;
    for (const site of rows) {
      const value=state(site);
      if (value!=='inactive') sites.push(site);
      if (value==='active') active=true;
    }
    if (!sites.length) return;
    const confirmed=active && status==='active' && child.compileState==='active';
    return {fn:child.fn,name:child.fn.name,sites,compileState:confirmed?'active':'unknown'};
  }

  // Walk once from the destination. Only links one level closer to it belong
  // to a shortest route. All alternatives at the same level settle together.
  function shortestRoutes(target,up,state,blocked,budget={sites:maxSites}) {
    const nodes=new Map();
    const targetState=state(target);
    if (targetState==='inactive') return {nodes,truncated:false};
    nodes.set(target.id,{fn:target,distance:0,compileState:targetState,groups:[]});
    let truncated=false,completeDepth=0;
    // Map iteration visits newly appended nodes in breadth-first order.
    search: for (const child of nodes.values()) {
      // A cutoff may leave equal-length alternatives undiscovered one level up.
      completeDepth=child.distance;
      const distance=child.distance+1;
      for (const caller of up(child.fn.id)) {
        const {fn}=caller;
        budget.sites-=caller.sites.length;
        if (budget.sites<0) {truncated=true;break search;}
        if (blocked?.has(fn.id)) continue;
        const known=nodes.get(fn.id);
        if (known && known.distance!==distance) continue;
        const status=state(fn);
        if (status==='inactive') continue;
        const group=routeGroup(child,caller.sites,status,state);
        if (!group) continue;
        if (distance>maxDepth || (!known && nodes.size>=maxFunctions)) {truncated=true;break search;}
        const parent=known || {fn,distance,compileState:'unknown',groups:[]};
        if (!known) nodes.set(fn.id,parent);
        if (group.compileState==='active') parent.compileState='active';
        parent.groups.push(group);
        // Only comparison previews need the unambiguous part of the suffix.
        if (blocked) parent.next=!known && group.sites.length===1?{fn:child.fn,next:child.next}:undefined;
      }
    }
    return {nodes,truncated,completeDepth};
  }

  // Keep only the local chain alive if a view saves this choice for later.
  function preview({fn,next},truncated) {
    return ()=>{
      const result=[fn];
      if (!truncated) for (let row=next;row;row=row.next) result.push(row.fn);
      return result;
    };
  }

  // Compare only the next choice. Removing the selected prefix in one reverse
  // search rules out suffixes which lead back through the caller or its parents.
  function compareRoutes(prefix,{target,nodes,truncated,up,down,state,contains}) {
    const result={path:[],groups:[],truncated};
    const root=prefix?.[0]?.fn;
    if (!Array.isArray(prefix) || !root || !contains(root.id,root.id) || prefix[0].via) return result;
    if (prefix.length>maxDepth+1) return {...result,truncated:true};
    const visited=new Set(),budget={sites:maxSites};
    let caller;
    for (const row of prefix) {
      const {fn,via}=row || {};
      if (!fn || nodes.get(fn.id)?.fn!==fn || state(fn)==='inactive' ||
        visited.has(fn.id) || caller===target) return result;
      if (caller && (!via || state(via)==='inactive' ||
        !up(fn.id).some(group=>group.fn===caller && group.sites.includes(via)))) return result;
      visited.add(fn.id);
      caller=fn;
    }

    const path=prefix.slice();
    let inspected=0;
    while (caller!==target) {
      let candidates=[];
      const status=state(caller);
      for (const group of down(caller.id)) {
        inspected+=group.sites.length;
        if (inspected>maxSites) return {...result,path,truncated:true};
        if (!group.fn || visited.has(group.fn.id) || !nodes.has(group.fn.id)) continue;
        const edge=routeGroup(nodes.get(group.fn.id),group.sites,status,state);
        if (edge) candidates.push(edge);
      }
      if (!candidates.length) return result.truncated?{...result,path}:result;
      if (path.length>maxDepth) return {...result,path,truncated:true};

      // A single possible successor needs no new search. For a choice the
      // shortest route may change, so recalculate all suffixes together.
      if (result.truncated || candidates.length>1 || candidates[0].sites.length>1) {
        const search=shortestRoutes(target,up,state,visited,budget);
        nodes=search.nodes;
        const groups=[];
        if (search.truncated) result.truncated=true;
        for (const edge of candidates) {
          const child=nodes.get(edge.fn.id);
          if (!child) continue;
          if (path.length+child.distance>maxDepth) {result.truncated=true;continue;}
          const group=routeGroup(child,edge.sites,status,state);
          groups.push({...group,distance:child.distance+1,preview:preview(child,search.truncated)});
        }
        if (!groups.length && !result.truncated) return result;
        if (result.truncated || groups.length!==1 || groups[0].sites.length!==1) {
          groups.sort((a,b)=>a.distance-b.distance || sourceOrder(a,b));
          return {path,groups,truncated:result.truncated};
        }
        candidates=groups;
      }
      const next=candidates[0];
      caller=next.fn;
      path.push({fn:caller,via:next.sites[0]});
      visited.add(caller.id);
    }
    return {...result,path};
  }

  // The reverse search starts at the target. Attach callers on the way back
  // from it so an ambiguous step never leaves a partial branch in the tree.
  function entryTree({nodes,completeDepth},entries,page) {
    const target=nodes.values().next().value;
    const branch=(fn,site)=>({fn,site,entry:undefined,children:[],count:0});
    const tree=target && branch(target.fn),choices=[];
    function attach(node) {
      let row=tree;
      if (node!==target) {
        const {fn,groups}=node;
        if (groups.length!==1 || groups[0].sites.length!==1) return;
        const {fn:callee,sites:[site]}=groups[0];
        const parent=attach(nodes.get(callee.id));
        if (!parent) return;
        row=parent.children.find(child=>child.fn===fn && child.site===site);
        if (!row) {
          row=branch(fn,site);
          parent.children.push(row);
        }
      }
      row.count++;
      return row;
    }
    for (const entry of new Set(Array.isArray(page)?page:empty)) {
      if (!entry || entries.get(entry.fn?.id)!==entry) continue;
      const node=nodes.get(entry.fn.id);
      if (node.fn!==entry.fn) continue;
      const row=node.distance<=completeDepth?attach(node):undefined;
      if (row) row.entry=entry;
      else choices.push(entry);
    }
    return {tree,choices};
  }

  // Build the search keys lazily in breadth-first discovery order
  // (the target first). Index only fully determined shortest paths, sharing
  // each suffix. A pending choice is still searchable by its entry alone.
  function entrySearch({nodes,completeDepth},entries) {
    const steps=new Map();
    const normalize=value=>value.toLowerCase().replaceAll('\\','/');
    const location=site=>'L'+site.line+':'+(site.column+1);
    for (const {fn,distance,groups} of nodes.values()) {
      if (!distance || distance>completeDepth || groups.length!==1 || groups[0].sites.length!==1) continue;
      const {fn:callee,sites:[site]}=groups[0];
      const next=steps.get(callee);
      if (distance>1 && !next) continue;
      steps.set(fn,{fn,next,key:normalize([fn.name,site.path,location(site)].join(' '))});
    }
    const keys=new Map();
    for (const entry of entries.values()) {
      const {fn,label}=entry;
      keys.set(entry,normalize([label,fn.name,fn.path,location(fn)].join(' ')));
    }
    // Editing a search or switching between the list and map often
    // revisits the same terms. Never share results across build traces.
    const recent=new Map();
    return query=>{
      const text=normalize(query.trim()).replace(/\s+/g,' ');
      const cached=recent.get(text);
      if (cached) {
        recent.delete(text);
        recent.set(text,cached);
        return cached;
      }
      const terms=text.split(/\s+/);
      const matches=key=>terms.every(term=>/^l\d+:\d+$/.test(term)?key.endsWith(' '+term):key.includes(term));
      const hits=new Set(),via=new Map();
      for (const step of steps.values()) {
        step.hit=matches(step.key)?step.fn:step.next?.hit;
        if (step.hit===step.fn) hits.add(step.fn);
      }
      for (const [entry,key] of keys) {
        const hit=steps.get(entry.fn)?.hit;
        if (matches(key)) {
          via.set(entry,entry.fn);
          hits.add(entry.fn);
        } else if (hit) via.set(entry,hit);
      }
      const result={text,hits,via};
      recent.set(text,result);
      if (recent.size>4) recent.delete(recent.keys().next().value);
      return result;
    };
  }

  // An origin can share a suffix with other origins. Expand only the selected
  // origin's shortest routes, once, without enumerating paths through diamonds.
  function routePicker(search,roots) {
    const {nodes}=search;
    const entries=new Map(roots.map(root=>[root.fn.id,root]));
    let selected,members;
    function contains(rootId,callerId) {
      if (!entries.has(rootId) || !nodes.has(callerId)) return false;
      if (rootId===callerId) return true;
      if (nodes.get(callerId).distance>=nodes.get(rootId).distance) return false;
      if (selected!==rootId) {
        selected=rootId;
        members=new Set([rootId]);
        for (const id of members) for (const group of nodes.get(id).groups) members.add(group.fn.id);
      }
      return members.has(callerId);
    }
    const options=(rootId,callerId)=>contains(rootId,callerId)?nodes.get(callerId).groups:empty;
    let filter;
    const filterEntries=query=>(filter??=entrySearch(search,entries))(query);
    return {contains,options,filterEntries,entryMap:page=>entryTree(search,entries,page)};
  }

  function index({applicationUri,functions=[],files=[],entries=[],interrupts={},workItems=[],objects=[]}) {
    const byId=new Map(functions.map(fn=>[fn.id,fn]));
    const excluded=new Set(files.filter(file=>file.inBuild===false).map(file=>file.uri));
    const roots=new Map(),bindings=new Map(),incoming=new Map(),outgoing=new Map();
    const handlers=new Map(),submitters=new Map(),workSites=new Map();
    for (const {registrationId,submissions} of workItems) {
      workSites.set(registrationId,undefined);
      for (const id of submissions) workSites.set(id,undefined);
    }

    function status(row,states) {
      if (!row || row.inBuild===false || excluded.has(row.uri)) return 'inactive';
      return states?.get(row) || row.compileState || (row.conditional?'unknown':'active');
    }

    function target(row) {
      if (row.targets?.length!==1) return;
      const fn=byId.get(row.targets[0]);
      // Opening a non-build file for inspection cannot give the current image a new caller.
      if (fn && excluded.has(row.uri)===excluded.has(fn.uri)) return fn;
    }

    const callTarget=site=>site.direction==='call' && !site.shadowed && site.lookup!==false?target(site):undefined;

    function register(row,label,fn=target(row),work) {
      if (!fn || !label || excluded.has(fn.uri)) return;
      if (!bindings.has(fn.id)) bindings.set(fn.id,[]);
      bindings.get(fn.id).push({row,label,work});
      if ((work?workState(work):status(row))!=='active' || status(fn)!=='active') return;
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
        if (workSites.has(site.id)) workSites.set(site.id,{site,owner:caller});
        // An object access or a registered callback is not a call into its endpoint.
        if (site.direction!=='call' && site.direction!=='indirect' && site.direction!=='unexpanded') continue;
        const fn=callTarget(site);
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

    // Registrations are entries. Submissions are cross-references only, never
    // edges in the synchronous graph, even if an ISR is the only submitter.
    function workState(work,states,submission) {
      const {fn,object,registration}=work;
      const rows=[fn,object,registration.site];
      if (registration.owner) rows.push(registration.owner);
      if (submission) rows.push(submission.owner,submission.site);
      const values=rows.map(row=>status(row,states));
      return values.includes('inactive')?'inactive':values.includes('unknown')?'unknown':'active';
    }
    if (workItems.length) {
      const declarations=new Map(objects.map(object=>[object.id,object]));
      for (const {objectId,handlerId,registrationId,submissions} of workItems) {
        const object=declarations.get(objectId),fn=byId.get(handlerId);
        const registration=registrationId===objectId?{site:object}:workSites.get(registrationId);
        if (!object || !fn || !registration) continue;
        const work={fn,object,registration,submissions:[]};
        if (!handlers.has(handlerId)) handlers.set(handlerId,[]);
        handlers.get(handlerId).push(work);
        register(registration.site,object.name,fn,work);
        for (const id of submissions) {
          const submission=workSites.get(id);
          if (!submission) continue;
          const ownerId=submission.owner.id;
          work.submissions.push(submission);
          if (!submitters.has(ownerId)) submitters.set(ownerId,[]);
          submitters.get(ownerId).push({work,submission});
        }
      }
    }

    for (const items of submitters.values()) items.sort((a,b)=>
      a.submission.site.line-b.submission.site.line || a.submission.site.column-b.submission.site.column);
    const workFor=(id,states)=>handlers.get(id)?.filter(work=>workState(work,states)!=='inactive') || empty;
    const submittedFrom=(id,states)=>submitters.get(id)?.filter(({work,submission})=>
      workState(work,states,submission)!=='inactive') || empty;

    const up=id=>incoming.get(id) || empty;
    const down=id=>outgoing.get(id) || empty;
    const entry=id=>roots.has(id)?[...roots.get(id)].join(' · '):undefined;

    // Index source locations only when a saved path is opened. Calls only
    // need to be looked up inside the function that originally owned them.
    let definitions;
    const calls=new WeakMap();
    function siteAt(owner,key) {
      if (!calls.has(owner)) calls.set(owner,uniqueSources(owner.calls || empty));
      return calls.get(owner).get(key);
    }

    function resolve(snapshot,states) {
      if (!applicationUri || snapshot?.app!==applicationUri ||
          !Array.isArray(snapshot.steps) || !snapshot.steps.length) return;
      definitions??=uniqueSources(functions);
      const path=[];
      let owner;
      for (const step of snapshot.steps) {
        if (!Array.isArray(step) || step.length!==2) return;
        const fn=definitions.get(step[0]);
        if (!fn || status(fn,states)==='inactive') return;
        let via;
        if (owner) {
          via=siteAt(owner,step[1]);
          if (!via || callTarget(via)!==fn || status(via,states)==='inactive') return;
        } else if (step[1]!=null) return;
        path.push({fn,via});
        owner=fn;
      }
      // Selection marks a location in the final function, not another edge.
      let selectedSite;
      if (snapshot.selected!=null) {
        selectedSite=siteAt(owner,snapshot.selected);
        if (!selectedSite || status(selectedSite,states)==='inactive') return;
      }
      return {path,selectedSite};
    }

    function origins(id,states) {
      const state=row=>status(row,states);
      const search=shortestRoutes(byId.get(id),up,state);
      const {nodes,truncated}=search;
      const found=[];
      for (const {fn,distance,compileState,groups} of nodes.values()) {
        // Reverse discovery order need not match source order in the caller.
        if (groups.length>1) groups.sort(sourceOrder);
        if (!bindings.has(fn.id)) continue;
        const labels=new Set();
        let confirmed=false;
        for (const {row,label,work} of bindings.get(fn.id)) {
          const binding=work?workState(work,states):state(row);
          if (binding==='inactive') continue;
          labels.add(label);
          if (binding==='active') confirmed=true;
        }
        if (labels.size) found.push({fn,label:[...labels].join(' · '),distance,compileState:confirmed?compileState:'unknown'});
      }
      const picker=routePicker(search,found);
      const compare=prefix=>compareRoutes(prefix,{target:byId.get(id),nodes,truncated,up,down,state,contains:picker.contains});
      return {roots:found,truncated,state,compare,...picker};
    }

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

    return {up,down,entry,path,resolve,origins,workFor,submittedFrom,workState};
  }

  return {index,identity,align,adjacent,walk};
})();
