'use strict';

const {mask}=require('./threadSource');
const {build_condition}=require('./source_build_expression');

const state=b=>b===false?'inactive':b===true?'active':'unknown';
const and=(a,b)=>a===false || b===false?false:a===true && b===true?true:undefined;
const not=a=>a===undefined?undefined:!a;

/** Track lexical inclusion independently of run-time reachability. Keep source
 * coordinates unchanged so the same index serves both full and projected CFGs. */
function build_branches(text,context) {
  const decisions=new Map(),byLine=[],stack=[],groups=[];
  const macros=new Map(context.macros);
  const lookup=name=>macros.has(name)?macros.get(name):context.completeConfig && /^CONFIG_\w+$/.test(name)?null:undefined;
  const lines=mask(text.replace(/\r(?!\n)/g,'\n')).split(/\r?\n/);
  const active=()=>stack.length?stack.at(-1).arm.active:true;
  for (let i=0;i<lines.length;i++) {
    const line=i+1,raw=lines[i];
    if (stack.length) byLine[line]=state(active());
    if (!/^\s*#/.test(raw)) continue;
    let directive=raw;
    while (directive.endsWith('\\') && i+1<lines.length) directive=directive.slice(0,-1)+lines[++i];
    const match=/^\s*#\s*(\w+)\b\s*(.*)$/.exec(directive);
    if (!match) continue;
    const [,key,body]=match;
    if (key==='define' || key==='undef') {
      const def=/^([A-Za-z_]\w*)(.*)$/.exec(body),included=active();
      if (def && included!==false) {
        const value=key==='undef'?null:def[2].startsWith('(')?true:def[2].trim();
        macros.set(def[1],included===true || value===lookup(def[1])?value:undefined);
      }
      continue;
    }
    if (['if','ifdef','ifndef'].includes(key)) {
      const frame={line,label:directive.trim(),arms:[],remaining:active()};
      groups.push(frame);stack.push(frame);
    } else if (!stack.length || !['elif','else','endif'].includes(key)) continue;
    const frame=stack.at(-1);
    if (frame.arm) frame.arm.end=line-1;
    if (key==='endif') {frame.end=i+1;frame.endStart=line;stack.pop();continue;}
    const before=frame.remaining;
    const condition=key==='else'?'1':key==='ifdef'?'defined('+body+')':key==='ifndef'?'!defined('+body+')':body;
    let result=before===false?undefined:build_condition(condition,lookup);
    const observed=context.compilerArms?.get(line);
    if (observed!==undefined && before!==false && (observed || before===true)) result=observed;
    const selected=observed===undefined?and(before,result):and(before,observed);
    frame.remaining=key==='else'?false:and(before,not(result));
    frame.arm={line,body:i+2,active:selected};
    frame.arms.push(frame.arm);
    decisions.set(line,{result,before,yes:selected,no:frame.remaining});
    // An #elif decision itself is reached only when all previous arms failed.
    if (stack.length>1 || key==='elif' || key==='else') byLine[line]=state(before);
    else byLine[line]=undefined;
  }
  return {byLine,decisions,groups};
}

function shared_state(a,b) {
  if (a==='inactive' || b==='inactive') return 'inactive';
  if (a==='unknown' || b==='unknown') return 'unknown';
  return a || b;
}

function annotate_build(graph,branches) {
  for (const node of graph.nodes) {
    const included=branches.byLine[node.line];
    if (included) node.compileState=included;
    const decision=node.control==='preprocessor' && branches.decisions.get(node.line);
    if (decision) node.conditionState=decision.result===undefined?'unknown':String(decision.result);
  }
  for (const edge of graph.edges) {
    const from=graph.nodes[edge.from],to=graph.nodes[edge.to];
    const decision=from.control==='preprocessor' && branches.decisions.get(from.line);
    let included=shared_state(from.compileState,to.compileState);
    if (decision && ['yes','no'].includes(edge.label)) included=shared_state(included,state(decision[edge.label]));
    if (included) edge.compileState=included;
  }
  return graph;
}

// Remove only proved alternatives and the directives that selected them. A
// blank physical line occupies exactly as many source code units as before.
function projected_text(text,groups) {
  const hidden=new Set();
  function hide(begin,end) {for (let line=begin;line<=end;line++) hidden.add(line);}
  for (const group of groups) {
    for (const arm of group.arms) hide(arm.line,arm.active?arm.body-1:arm.end);
    hide(group.endStart,group.end);
  }
  let line=0;
  return text.replace(/[^\r\n]*(?:\r\n|[\n\r]|$)/g,row=>hidden.has(++line)?row.replace(/[^\r\n]/g,' '):row);
}

module.exports={build_branches,annotate_build,projected_text};
