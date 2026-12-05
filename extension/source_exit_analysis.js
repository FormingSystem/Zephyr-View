'use strict';

// A typedef can denote void. Only classify declarations with a known type or
// an explicit pointer/reference declarator. Skip attribute arguments entirely.
function declared_return(tokens,pairs,at,name,body) {
  if (tokens[at-2]?.value==='ISR_DIRECT_DECLARE') return 'unknown';
  let end=at;
  while (tokens[end-1]?.value==='::' && end>=2) end-=2;
  const qualified=name.split('::');
  if (tokens[end-1]?.value==='~' || qualified.length>1 && qualified.at(-1)===qualified.at(-2)) return 'unknown';
  let first=end;
  while (first>0 && ![';','{','}'].includes(tokens[first-1].value)) {
    const back=pairs.get(first-1);
    if (back!==undefined && back<first-1) first=back;
    else first--;
  }
  const after=pairs.get(at+1);
  for (let i=after+1;i<body;i++) {
    if (pairs.get(i)>i) {i=pairs.get(i);continue;}
    if (tokens[i].value==='->') {first=i+1;end=body;break;}
  }
  let result='unknown';
  for (let i=first;i<end;i++) {
    const {value,branch}=tokens[i];
    if (branch!==tokens[at].branch) return 'unknown';
    if (pairs.get(i)>i) {i=pairs.get(i);continue;}
    if (value==='<' || value==='decltype' || value==='typeof' || value==='__typeof__') return 'unknown';
    if (value==='*' || value==='&' || value==='&&') return 'value';
    if (value==='void') result='void';
    if (/^(?:bool|_Bool|char|wchar_t|char(?:8|16|32)_t|short|int|long|signed|unsigned|float|double|struct|class|union|enum|u?int(?:8|16|32|64|max|ptr)_t|size_t|ssize_t)$/.test(value)) result='value';
  }
  return result;
}

// Fold literal control conditions for reachability. Other runtime predicates
// retain all CFG outcomes, regardless of guesses about argument values.
function constant_condition(node) {
  if (!['if','while','for','constexpr'].includes(node.control)) return;
  let s=node.name.trim();
  while (s.startsWith('(') && s.endsWith(')')) s=s.slice(1,-1).trim();
  if (s==='true' || s==='false') return s==='true';
  const m=/^(!)?\s*(0x[0-9a-f]+|0b[01]+|0[0-7]*|[1-9]\d*)(?:u(?:ll?)?|ll?u?)?$/i.exec(s);
  if (m) return !!m[1]!==/[1-9a-f]/i.test(m[2].replace(/^0[xb]/i,''));
}

function edge_state(edge,nodes,constants) {
  const from=nodes[edge.from],to=nodes[edge.to],truth=constants[from.id];
  if ([from.compileState,to.compileState,edge.compileState].includes('inactive')) return 'inactive';
  if (truth!==undefined && edge.label===(truth?'no':'yes')) return 'unreachable';
  if ([from.compileState,to.compileState,edge.compileState].includes('unknown') ||
      from.control==='preprocessor' && !['true','false'].includes(from.conditionState)) return 'conditional';
  return 'reachable';
}

function reachable(start,adjacency,includeConditional,initial) {
  const pending=[],seen=new Set();
  if (initial==='reachable' || initial==='conditional' && includeConditional) {pending.push(start);seen.add(start);}
  while (pending.length) {
    for (const {to,state} of adjacency[pending.pop()]) {
      if (seen.has(to) || state==='conditional' && !includeConditional) continue;
      seen.add(to);pending.push(to);
    }
  }
  return seen;
}

// Iterative strongly connected components: one loop result per cyclic region,
// including cycles made by goto. A closed component has no outgoing CFG edge.
function cycles(nodes,next,possible,stateOf) {
  const order=[],seen=new Set(),reverse=nodes.map(()=>[]);
  for (const id of possible) {
    for (const {to} of next[id]) reverse[to].push(id);
    if (seen.has(id)) continue;
    const stack=[{id,i:0}];seen.add(id);
    while (stack.length) {
      const frame=stack.at(-1),edge=next[frame.id][frame.i++];
      if (!edge) {order.push(frame.id);stack.pop();continue;}
      if (!seen.has(edge.to)) {seen.add(edge.to);stack.push({id:edge.to,i:0});}
    }
  }
  const rows=[];
  while (order.length) {
    const start=order.pop();
    if (!seen.delete(start)) continue;
    const group=new Set([start]),stack=[start];
    while (stack.length) {
      for (const id of reverse[stack.pop()]) if (seen.delete(id)) {group.add(id);stack.push(id);}
    }
    if (group.size===1 && !next[start].some(edge=>edge.to===start)) continue;
    let step=start,closed=true,conditional=false;
    for (const id of group) {
      if (id<step) step=id;
      for (const edge of next[id]) {
        if (!group.has(edge.to)) closed=false;
        else if (edge.state==='conditional') conditional=true;
      }
    }
    rows.push({kind:'cycle',step,closed,state:conditional?'conditional':stateOf(step)});
  }
  return rows;
}

// Defer arbitrary C/C++ expression types to the compiler. A call expression
// can itself have void type and is legal in a C++ return from a void function.
function literal_value(statement) {
  return /^return\s*(?:\(\s*)*(?:[+-]?\s*(?:\d[\w.]*|\.\d+[fFlL]?)|true|false|nullptr|'(?:\\.|[^'\\])+'|"(?:\\.|[^"\\])*")(?:\s*\))*\s*;$/.test(statement);
}

function analyze_exits(graph,returnType,name,conditionalDefinition=false) {
  const {nodes,edges,entry}=graph;
  const constants=nodes.map(constant_condition),adjacency=nodes.map(()=>[]);
  const initial=nodes[entry].compileState==='inactive'?'inactive':
    nodes[entry].compileState==='unknown' || conditionalDefinition?'conditional':'reachable';
  for (const edge of edges) {
    const state=edge_state(edge,nodes,constants);
    if (state==='reachable' || state==='conditional') adjacency[edge.from].push({to:edge.to,state});
  }
  const possible=reachable(entry,adjacency,true,initial),certain=reachable(entry,adjacency,false,initial);
  function stateOf(id) {
    if (initial==='inactive' || nodes[id].compileState==='inactive') return 'inactive';
    if (!possible.has(id)) return 'unreachable';
    return certain.has(id)?'reachable':'conditional';
  }
  const rows=[{kind:'entry',step:entry,state:initial}];
  const coroutine=nodes.some(n=>n.control==='co_return');
  const exitSources=new Set();
  for (const edge of edges) {
    if (nodes[edge.to].kind!=='end') continue;
    const from=nodes[edge.from],explicit=['return','co_return','throw'].includes(from.control);
    const transfer=edge_state(edge,nodes,constants),sourceState=stateOf(from.id);
    const state=[transfer,sourceState].includes('inactive')?'inactive':[transfer,sourceState].includes('unreachable')?'unreachable':
      [transfer,sourceState].includes('conditional')?'conditional':'reachable';
    let row;
    if (explicit) {
      exitSources.add(from.id);
      const bare=from.bareReturn || /^(?:co_)?return(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*;$/.test(from.name);
      const kind=from.control==='throw'?'throw':bare?'returnVoid':'returnValue';
      row={kind,step:from.id,state};
      if (state==='reachable' && from.control==='return') {
        if (bare && returnType==='value') row.issue='missingReturnValue';
        else if (returnType==='void' && literal_value(from.name)) row.issue='valueInVoid';
      }
    } else {
      row={kind:'fallthrough',step:edge.to,from:from.id,label:edge.label,state};
      if (state==='reachable' && returnType==='value' && name!=='main' && !coroutine) row.issue='missingReturn';
    }
    rows.push(row);
  }
  for (const n of nodes) {
    if (n.kind==='end' || n.id===entry || exitSources.has(n.id) || stateOf(n.id)!=='unreachable') continue;
    rows.push({kind:'unreachable',step:n.id,state:'unreachable'});
  }
  for (const row of cycles(nodes,adjacency,possible,stateOf)) rows.push(row);
  rows.sort((a,b)=>nodes[a.step].line-nodes[b.step].line || nodes[a.step].column-nodes[b.step].column);
  return {returnType,rows};
}

module.exports={declared_return,analyze_exits};
