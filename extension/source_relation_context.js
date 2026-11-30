'use strict';

const {body_at,parse_function,is_zephyr_iterator}=require('./source_control_flow');

const position=(a,b)=>a.line-b.line || a.column-b.column;

/** Keep the whole #elif/#else path, including the rejection of all earlier arms. */
function preprocessing_ranges(directives,headerGuard,sourceEnd) {
  const stack=[],ranges=[];
  function close(frame,end) {
    if (!frame || frame.protection) return;
    for (const guard of frame.path) ranges.push({from:frame.start,to:end,guard});
  }
  for (const event of directives) {
    const {key,line,column,raw}=event;
    if (['if','ifdef','ifndef'].includes(key)) {
      stack.push({path:[],protection:headerGuard && event===directives[0]});
    } else {
      const frame=stack.at(-1);
      if (!frame) continue;
      close(frame,event.start);
      if (key==='endif') {stack.pop();continue;}
      const previous=frame.path.at(-1);
      if (previous) frame.path[frame.path.length-1]={...previous,branch:'false'};
    }
    const frame=stack.at(-1);
    frame.start=event.end;
    if (key!=='else') frame.path.push({kind:'preprocessor',line,column,label:raw,branch:'true'});
  }
  for (const frame of stack) close(frame,sourceEnd);
  return ranges;
}

/** Reuse the statement parser on each definition's token slice, not the entire translation unit. */
function runtime_ranges(source,graph,lexical,indices) {
  const ranges=[];
  for (const fn of graph.symbols) {
    if (fn.kind!=='function') continue;
    const at=indices.get(fn.line+':'+fn.column);
    if (at===undefined) continue;
    const {tokens,pairs}=lexical;
    const end=pairs.get(body_at(tokens,pairs,at));
    if (end===undefined) continue;
    const start=Math.max(0,at-2);
    const body=tokens.slice(start,end+1);
    if (!body.some(t=>['if','while','for','switch','do'].includes(t.value) || is_zephyr_iterator(t.value))) continue;
    const collected=[];
    const flow=parse_function(source,fn,body,at-start,lexical.directives,range=>collected.push(range));
    if (flow?.nodes) for (const range of collected) ranges.push(range);
  }
  return ranges;
}

/** Bind source-level evidence to the exact invocation, including repeated calls on one line. */
function annotate_relations(graph,source,lexical) {
  const sites=[...graph.calls,...graph.macroSites,...graph.signals,...graph.entries,...graph.interrupts];
  if (!sites.length) return;
  const {tokens,pairs,directives,headerGuard}=lexical;
  const indices=new Map(tokens.map((t,i)=>[t.line+':'+t.column,i]));
  const ranges=preprocessing_ranges(directives,headerGuard,source.length)
    .concat(runtime_ranges(source,graph,lexical,indices)).sort((a,b)=>a.from-b.from);
  let pending=[],next=0;
  for (const site of sites.sort(position)) {
    const index=indices.get(site.line+':'+site.column);
    if (index===undefined) continue;
    const offset=tokens[index].start;
    while (next<ranges.length && ranges[next].from<=offset) pending.push(ranges[next++]);
    pending=pending.filter(range=>range.to>offset);
    if (pending.length) site.guards=pending.map(range=>range.guard).sort(position);
    // Literal tokens are already masked by the lexer. A capitalized variable or enum alone
    // supplies no macro evidence; CONFIG_ is Zephyr's generated configuration namespace.
    const open=tokens[index+1]?.value==='('?index+1:tokens[index+2]?.value==='('?index+2:undefined;
    const end=pairs.get(open);
    if (end===undefined) continue;
    const macros=new Set();
    for (let i=open+1;i<end;i++) {
      const token=tokens[i];
      if (token.macro || /^CONFIG_[A-Z0-9_]+$/.test(token.value)) macros.add(token.value);
    }
    if (macros.size) site.macros=[...macros];
  }
}

module.exports={annotate_relations};
