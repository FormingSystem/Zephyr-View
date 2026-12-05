'use strict';

/** Color only labels at the viewport, keeping graph nodes and their navigation handlers intact. */
globalThis.ZephyrDiagramSyntax=(()=>{
  const labels=new WeakMap(),pending=new Map(),cache=new Map();
  let host,observer,inflight,serial=0,timer;

  function mark(node,file,kind) {
    if (!host) return node;
    const parts=node.children.length ? [...node.children] : [node];
    const source=parts.map(part=>part.textContent).join(' ');
    if (!source.trim() || source.length>4000) return node;
    const identifier=/^[A-Za-z_]\w*$/.test(source);
    const name=String(file || '').split(/[?#]/)[0];
    const grammarFile=name.endsWith('.c')?'node.c':'node.cpp';
    const role=identifier?kind:undefined,key=[grammarFile,role,source].join('\n');
    labels.set(node,{parts,snippet:{file:grammarFile,text:source,kind:role},key});
    node.dataset.diagramCode='';
    if (node.isConnected) observer.observe(node);
    return node;
  }

  function paint(node,entry) {
    const {parts}=labels.get(node);
    let start=0;
    for (const part of parts) {
      const text=part.textContent,end=start+text.length,tokens=[];
      for (let i=0;i<entry.spans.length;i+=4) {
        const left=Math.max(entry.spans[i],start),right=Math.min(entry.spans[i+1],end);
        if (right>left) tokens.push(left-start,right-start,entry.spans[i+2],entry.spans[i+3]);
      }
      part.replaceChildren(ZephyrStudioSyntax.lineContent(text,tokens,entry.palette,true,part instanceof SVGElement));
      start=end+1;
    }
  }

  function queue(node) {
    const {key}=labels.get(node),entry=cache.get(key);
    if (entry) return paint(node,entry);
    if (!pending.has(key)) pending.set(key,new Set());
    pending.get(key).add(node);
    if (!timer && !inflight) timer=setTimeout(flush,0);
  }

  function flush() {
    timer=undefined;
    const batch=[];
    for (const [key,nodes] of pending) {
      pending.delete(key);
      const visible=[...nodes].filter(node=>node.isConnected);
      if (visible.length) batch.push({key,nodes:visible,snippet:labels.get(visible[0]).snippet});
      if (batch.length===64) break;
    }
    if (!batch.length) return;
    inflight={request:++serial,batch};
    host.postMessage({type:'syntaxRequest',channel:'diagram',theme:document.body.dataset.vscodeThemeId,
      request:serial,snippets:batch.map(entry=>entry.snippet)});
  }

  function receive(data) {
    if (!inflight || data.request!==inflight.request) return;
    inflight.batch.forEach(({key,nodes,snippet},index)=>{
      const lines=data.snippets?.[index] || [],spans=[];
      let offset=0;
      snippet.text.split('\n').forEach((line,n)=>{
        const tokens=lines[n] || [];
        for (let i=0;i<tokens.length;i+=4) spans.push(offset+tokens[i],offset+tokens[i+1],tokens[i+2],tokens[i+3]);
        offset+=line.length+1;
      });
      const entry={spans,palette:data.palette || []};
      cache.set(key,entry);
      if (cache.size>768) cache.delete(cache.keys().next().value);
      for (const node of [...nodes,...(pending.get(key) || [])]) if (node.isConnected) paint(node,entry);
      pending.delete(key);
    });
    inflight=undefined;flush();
  }

  function refresh() {
    clearTimeout(timer);timer=undefined;inflight=undefined;cache.clear();pending.clear();
    observer.disconnect();
    for (const node of document.querySelectorAll('[data-diagram-code]')) {
      const label=labels.get(node);
      if (!label) continue;
      for (const part of label.parts) part.textContent=part.textContent;
      observer.observe(node);
    }
  }

  function bind(api) {
    host=api;
    observer=new IntersectionObserver(entries=>{
      for (const {target,isIntersecting} of entries) if (isIntersecting) {
        observer.unobserve(target);queue(target);
      }
    },{rootMargin:'200px'});
    // Graphs are rebuilt while panning or switching tabs. Keep detached viewports out of the observer.
    function visit(node,action) {
      if (node.nodeType!==1) return;
      if (labels.has(node)) action(node);
      if (node.childElementCount) node.querySelectorAll('[data-diagram-code]').forEach(action);
    }
    new MutationObserver(changes=>{
      for (const change of changes) {
        change.removedNodes.forEach(node=>visit(node,target=>observer.unobserve(target)));
        change.addedNodes.forEach(node=>visit(node,target=>{if (target.isConnected) observer.observe(target);}));
      }
    }).observe(document.body,{childList:true,subtree:true});
    new MutationObserver(refresh).observe(document.body,{attributes:true,attributeFilter:['data-vscode-theme-id']});
    window.addEventListener('message',({data})=>{
      if (data?.type==='syntaxRefresh') refresh();
      else if (data?.type==='syntaxColors' && data.channel==='diagram') receive(data);
    });
  }
  return {bind,mark};
})();
