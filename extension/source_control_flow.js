'use strict';

const {tokenize_controls,delimiters,after_parameters,definition_body}=require('./threadSource');
const {build_branches,annotate_build,projected_text}=require('./source_build_branches');
const {declared_return,analyze_exits}=require('./source_exit_analysis');

const jumps=new Set(['return','co_return','throw','break','continue','goto']);
const unsupported=new Set(['try','catch','else','asm','__asm__','__try','__except','__finally','co_yield']);
const type_operators=new Set(['sizeof','alignof','_Alignof','__alignof','__alignof__','typeof','__typeof',
  '__typeof__','typeof_unqual','decltype','noexcept','static_assert','_Static_assert','__builtin_types_compatible_p','__builtin_constant_p']);

// These Zephyr APIs expand to run-time for loops. FOREACH-style preprocessor
// repetition (for example DT_FOREACH_CHILD) has different control semantics.
const zephyr_iterators=new Map([
  ['ARRAY_FOR_EACH',2],['ARRAY_FOR_EACH_PTR',2],
  ['RB_FOR_EACH',2],['RB_FOR_EACH_CONTAINER',3],['MIN_HEAP_FOREACH',2],
  ['STRUCT_SECTION_FOREACH',2],['STRUCT_SECTION_FOREACH_REVERSE',2],
  ['STRUCT_SECTION_FOREACH_ALTERNATE',3],['STRUCT_SECTION_FOREACH_ALTERNATE_REVERSE',3],
  ['TYPE_SECTION_FOREACH',3],['TYPE_SECTION_FOREACH_REVERSE',3]
]);
for (const list of ['SYS_DLIST','SYS_SLIST','SYS_SFLIST']) {
  for (const [operation,arity] of [['FOR_EACH_NODE',2],['ITERATE_FROM_NODE',2],
    ['FOR_EACH_NODE_SAFE',3],['FOR_EACH_CONTAINER',3],['FOR_EACH_CONTAINER_SAFE',4]]) {
    zephyr_iterators.set(list+'_'+operation,arity);
  }
}
const is_zephyr_iterator=name=>zephyr_iterators.has(name);

function body_at(tokens,pairs,at) {
  // The index stores the handler argument as the source location of a direct ISR.
  const name=tokens[at-2]?.value==='ISR_DIRECT_DECLARE'?at-2:at;
  const right=pairs.get(name+1);
  if (tokens[name+1]?.value!=='(' || right===undefined) return -1;
  return definition_body(tokens,pairs,after_parameters(tokens,pairs,name,right));
}

// Introduce decision markers only for viable, mutually exclusive preprocessor arms.
// Known branches have already been reduced by the same tokenizer that built the project index.
function branch_tokens(tokens,start,end,directives) {
  const stack=[],markers=[];
  const shared=new Set();
  for (let i=start+1;i<end;i++) {
    const header=tokens[i].sharedHeader;
    if (header) for (const event of [header.condition,header.other,header.end]) shared.add(event.start);
  }
  for (const event of directives) {
    if (event.start<=tokens[start].start || event.start>=tokens[end].start || shared.has(event.start)) continue;
    if (['if','ifdef','ifndef'].includes(event.key)) stack.push([]);
    const arms=stack.at(-1);
    if (!arms) return;
    if (event.key!=='endif') {
      if (event.active) arms.push(event);
      continue;
    }
    stack.pop();
    if (!arms.length || arms[0].final) continue;
    arms.forEach((arm,i)=>markers.push({...arm,value:i===0?'#if':arm.final?'#else':'#elif'}));
    markers.push({...event,value:'#endif'});
  }
  if (stack.length) return;
  markers.sort((a,b)=>a.start-b.start);
  let at=0;
  const result=[];
  for (const token of tokens) {
    while (at<markers.length && markers[at].start<token.start) result.push(markers[at++]);
    result.push(token);
  }
  return result;
}

function source_graph(text,definition,preserve,branches) {
  const {tokens,issueLine,directives}=tokenize_controls(text,false,preserve);
  const at=tokens.findIndex(t=>t.line===definition.line && t.column===definition.column);
  if (at<0 || issueLine && issueLine<=definition.endLine) return;
  const pairs=delimiters(tokens);
  const graph=parse_function(text,definition,tokens,at,directives,undefined,pairs);
  if (!graph?.nodes) return graph;
  if (branches) annotate_build(graph,branches);
  const type=declared_return(tokens,pairs,at,definition.name,body_at(tokens,pairs,at));
  graph.exitAnalysis=analyze_exits(graph,type,definition.name,!branches && tokens[at].conditional);
  return graph;
}

/** Preserve both sides for visual comparison. Some directives split a single
 * C statement across arms; parse its known configuration at original offsets. */
function function_flow(text,definition,context) {
  if (!context) return source_graph(text,definition);
  const branches=build_branches(text,context);
  const graph=source_graph(text,definition,definition,branches);
  if (graph?.nodes) return graph;
  const known=branches.groups.filter(g=>g.line>definition.line && g.end<definition.endLine &&
    g.arms.every(arm=>arm.active!==undefined));
  function project(groups) {
    const result=source_graph(projected_text(text,groups),definition,definition,branches);
    if (!result?.nodes) return;
    result.projectedConditions=groups.map(({line,label})=>({line,label}));
    return result;
  }
  if (known.length) {
    const lines=text.split(/\r\n|\n|\r/),at=graph?.diagnostic?.line;
    const structural=known.filter(g=>at && g.line<at && at<g.end ||
      g.arms.some(arm=>/\belse\s*$/.test(lines[arm.end-1])));
    if (structural.length && structural.length<known.length) {
      const result=project(structural);if (result) return result;
    }
    const result=project(known);if (result) return result;
  }
  // A locally fixed branch can contain intentionally invalid C. The original
  // index parser can still produce a graph of its viable source alternatives.
  const viable=source_graph(text,definition,undefined,branches);
  return viable?.nodes?viable:graph || viable;
}

// A spelling such as CONFIG_READY can change between builds. Only fold literal integers.
function loop_truth(tokens,pairs,first,last) {
  while (first<last && tokens[first].value==='(' && pairs.get(first)===last) {first++;last--;}
  if (first!==last) return;
  const match=/^(0[xX][\da-fA-F]+|0[bB][01]+|0[0-7]*|[1-9]\d*)(?:u(?:ll?)?|ll?u?)?$/i.exec(tokens[first].value);
  if (match) return /[1-9a-f]/i.test(match[1].replace(/^0[xb]/i,''));
}

// Resolve jump edges first: a label after an unconditional loop can still be entered by goto.
function mark_unreachable(nodes,edges,entry) {
  const successors=nodes.map(()=>[]);
  for (const {from,to} of edges) successors[from].push(to);
  const reached=new Set([entry]),pending=[entry];
  while (pending.length) {
    for (const target of successors[pending.pop()]) {
      if (reached.has(target)) continue;
      reached.add(target);pending.push(target);
    }
  }
  for (const node of nodes) if (!reached.has(node.id)) node.unreachable=true;
}

function parse_function(text,definition,tokens,at,directives,on_range,pairs=delimiters(tokens)) {
  const start=body_at(tokens,pairs,at);
  let end=pairs.get(start);
  if (tokens[start]?.value!=='{' || tokens[end]?.line!==definition.endLine) return;
  const base=tokens[start].branch;
  if (tokens.slice(start+1,end+1).some(token=>token.branch!==base)) {
    const close=tokens[end];
    tokens=branch_tokens(tokens,start,end,directives);
    if (!tokens) return {issue:'conditional'};
    pairs=delimiters(tokens);end=pairs.get(start);
    if (tokens[end]!==close) return {issue:'conditional'};
  }
  const directive_prefix=[0];
  for (const token of tokens) directive_prefix.push(directive_prefix.at(-1)+(token.key?1:0));
  function same_arm(first,last) {
    if (directive_prefix[first]!==directive_prefix[last+1]) throw Error('conditional');
  }

  const nodes=[],edges=[],labels=new Map(),gotos=[],scopes=[];
  let enclosingLoop,inlineOrder=0;
  const value=i=>tokens[i]?.value;
  const spelling=(first,last)=>text.slice(tokens[first].start,tokens[last].end).trim();
  const tail=id=>[[id,'']];
  function link(from,to,label='',role) {
    const edge={from,to,label};
    if (role) edge.role=role;
    edges.push(edge);
  }
  function connect(pending,to,label='',role) {
    for (const [from,choice,transfer] of pending) link(from,to,choice || label,transfer || role);
  }
  function span(first,last) {
    const {line,column}=tokens[first],stop=tokens[last];
    // Executable intervals end on ordinary lexical tokens, which never span a physical line.
    return {line,column,endLine:stop.line,endColumn:stop.column+stop.end-stop.start};
  }
  function operand_end(index,last) {
    let i=index;
    while (i<last && ['!','~','*','&','+','-'].includes(value(i))) i++;
    i=Math.min(last,pairs.get(i)>i?pairs.get(i):i);
    while (i<last) {
      if (['[','('].includes(value(i+1)) && pairs.get(i+1)<=last) i=pairs.get(i+1);
      else if (['.','->','::'].includes(value(i+1)) && i+2<=last) i+=2;
      else break;
    }
    return i;
  }
  function excluded_calls(first,last) {
    if (value(first)==='if' && value(first+1)==='constexpr') return [span(first,last)];
    const ranges=[];
    for (let i=first;i<last;i++) {
      if (!type_operators.has(value(i))) continue;
      const stop=operand_end(i+1,last);
      ranges.push(span(i,stop));i=stop;
    }
    return ranges;
  }
  // Lexical ownership survives an early exit, a dead statement or a jump into a label.
  // Keep it independent of the graph's predecessor and reachability calculations.
  function within(scope,read) {
    scopes.push(scope);
    try {return read();} finally {scopes.pop();}
  }
  function add(kind,name,i,pending=[],last,control,deferOrder=false) {
    const {line,column}=tokens[i],id=nodes.length;
    const node={id,kind,name,line,column,inlineScopes:scopes.map(({owner,arm})=>({owner,arm}))};
    if (kind!=='end' && !deferOrder) node.inlineOrder=inlineOrder++;
    if (enclosingLoop!==undefined) node.enclosingLoop=enclosingLoop;
    if (control) node.control=control;
    if (last!==undefined) {
      Object.assign(node,span(i,last));
      const excluded=excluded_calls(i,last);
      if (excluded.length) node.excludedCallRanges=excluded;
    }
    nodes.push(node);connect(pending,id);return id;
  }
  const entry=add('start',definition.name,at),exit=add('end','',end);
  let next=start+1;
  function control_range(i,label,branch,first,after) {
    if (!on_range || first>=after) return;
    const {line,column}=tokens[i];
    const kind=value(i)==='if' && value(i+1)==='constexpr'?'constexpr':'runtime';
    on_range({from:tokens[first].start,to:tokens[after-1].end,guard:{kind,line,column,label,branch}});
  }
  function separator(first,last,chars) {
    for (let i=first;i<last;i++) {
      if (chars.includes(value(i))) return i;
      if (pairs.get(i)>i) i=pairs.get(i);
    }
    return last;
  }
  function parentheses() {
    const first=next,last=pairs.get(first);
    if (value(first)!=='(' || last===undefined || last>=end) throw Error('Expected parentheses');
    same_arm(first,last);
    next=last+1;return [first,last];
  }
  function block(close,pending,ctx) {
    while (next<close) pending=statement(pending,ctx);
    if (next!==close) throw Error('Unbalanced block');
    next++;return pending;
  }
  // Keep lexical body membership separate from back edges; a goto can leave a loop.
  function loop_body(owner,pending,ctx) {
    const outer=enclosingLoop;
    enclosingLoop=owner;
    try {return within({owner,arm:'body'},()=>statement(pending,ctx));}
    finally {enclosingLoop=outer;}
  }
  function tested_body(i,test,ctx,label,truth) {
    const first=next,breaks=[];
    connect(loop_body(test,truth===false?[]:[[test,'yes']],{...ctx,breaks,again:test}),test,'loop','back');
    control_range(i,label,'body',first,next);
    return truth===true?breaks:[[test,'no'],...breaks];
  }
  function iterator(i,pending,ctx) {
    const [open,close]=parentheses(),arity=zephyr_iterators.get(value(i));
    let first=open+1;
    for (let arg=0;arg<arity;arg++) {
      const comma=separator(first,close,[',']);
      if (comma===first || (comma===close)!==(arg===arity-1)) throw Error('Invalid iterator arguments');
      first=comma+1;
    }
    const header=spelling(i,close),test=add('decision',header,i,pending,close,'for');
    nodes[test].header=header;
    return tested_body(i,test,ctx,header);
  }
  // The optional C++20 init-statement and the range expression execute once.
  // Each subsequent test advances the traversal, including after continue.
  function range_header(i,a,b,semicolon,pending) {
    const first=semicolon===b?a+1:semicolon+1;
    const colon=separator(first,b,[':','?','=']);
    if (value(colon)!==':' || colon<=first+1 || colon+1===b ||
        !(/^[A-Za-z_]\w*$/.test(value(colon-1)) || value(colon-1)===']')) throw Error('Unsupported for syntax');
    if (semicolon<b && semicolon>a+1) pending=tail(add('step',spelling(a+1,semicolon-1),a+1,pending,semicolon-1));
    const range=add('step',spelling(colon+1,b-1),colon+1,pending,b-1);
    const test=add('decision',spelling(first,b-1),first,tail(range),colon-1,'for');
    nodes[test].header='for ('+spelling(first,b-1)+')';
    return {test,update:test,label:spelling(i,b)};
  }
  function for_header(i,pending) {
    const [a,b]=parentheses(),s=separator(a+1,b,[';']),s2=separator(s+1,b,[';']);
    if (s2===b) return range_header(i,a,b,s,pending);
    if (s>a+1) pending=tail(add('step',spelling(a+1,s-1),a+1,pending,s-1));
    const has_test=s2>s+1,test=add('decision',has_test?spelling(s+1,s2-1):'true',has_test?s+1:i,pending,has_test?s2-1:undefined,'for');
    nodes[test].header=spelling(i,value(next)===';'?next:b);
    const truth=has_test?loop_truth(tokens,pairs,s+1,s2-1):true;
    const update=s2+1<b?within({owner:test,arm:'body'},
      ()=>add('step',spelling(s2+1,b-1),s2+1,[],b-1,undefined,true)):test;
    return {test,update,truth,label:spelling(i,b)};
  }
  function for_loop(i,pending,ctx) {
    const {test,update,truth,label}=for_header(i,pending);
    const breaks=[],first=next;
    connect(loop_body(test,truth===false?[]:[[test,'yes']],{...ctx,breaks,again:update}),update,
      update===test?'loop':'',update===test?'back':undefined);
    if (update!==test) {
      nodes[update].inlineOrder=inlineOrder++;
      link(update,test,'loop','back');
    }
    if (on_range) control_range(i,label,'body',first,next);
    return truth===true?breaks:[[test,'no'],...breaks];
  }
  function build_choice(i,header,pending) {
    const id=add('decision',header.condition.raw,i,pending,undefined,'preprocessor');
    Object.assign(nodes[id],{line:header.condition.line,column:header.condition.column,header:header.condition.raw});
    return id;
  }
  function loop_header(i,pending) {
    if (value(i)==='for') return for_header(i,pending);
    const [a,b]=parentheses(),label=spelling(i,b);
    const test=add('decision',spelling(a+1,b-1),i,pending,b,'while');
    nodes[test].header=label;
    return {test,update:test,truth:loop_truth(tokens,pairs,a+1,b-1),label};
  }
  function shared_statement(i,pending,ctx) {
    const header=tokens[i].sharedHeader,choice=build_choice(i,header,pending);
    if (header.kind!=='loop') {
      const ends=[];
      for (const [offset,arm] of [[header.second,'yes'],[header.body,'no']]) {
        const first=next-1;
        while (next<end && tokens[next].start<offset) next++;
        if (tokens[next]?.start!==offset) throw Error('conditional');
        const prefix=within({owner:choice,arm},()=>add('step',spelling(first,next-1),first,[[choice,arm]],next-1));
        ends.push([prefix,'']);
        if (arm==='yes') next++;
      }
      const open=next,close=pairs.get(open);
      if (value(open)!=='{' || value(close+1)!==';') throw Error('conditional');
      same_arm(open,close+1);next=close+2;
      // Only the elements after #endif are shared. Anchor a single action to
      // their actual range; the second arm's brace does not belong to both.
      return close===open+1?ends:tail(add('step',spelling(open+1,close-1),open+1,ends,close-1));
    }
    const a=within({owner:choice,arm:'yes'},()=>loop_header(i,[[choice,'yes']]));
    if (tokens[next]?.start!==header.second) throw Error('conditional');
    const b=within({owner:choice,arm:'no'},()=>loop_header(next++,[[choice,'no']]));
    if (tokens[next]?.start!==header.body || value(next)!=='{') throw Error('conditional');
    const first=next,breaks=[],continues=[];
    const arms=[a,b],enter=arms.filter(h=>h.truth!==false).map(h=>[h.test,'yes']);
    const fall=loop_body(choice,enter,{...ctx,breaks,again:continues});
    if (fall.length || continues.length) {
      // Both outcomes use the same build-time predicate on every visit. There is
      // one physical body; a for's increment also runs after a continue.
      const again=within({owner:choice,arm:'body'},()=>build_choice(i,header,[]));
      connect(fall,again,'loop','back');connect(continues,again,'loop','continue');
      link(again,a.update,'yes');link(again,b.update,'no');
    }
    for (const h of arms) if (h.update!==h.test) {
      nodes[h.update].inlineOrder=inlineOrder++;
      link(h.update,h.test,'loop','back');
    }
    control_range(i,header.condition.raw+' → '+a.label+' / #else → '+b.label,'body',first,next);
    return [...breaks,...arms.filter(h=>h.truth!==true).map(h=>[h.test,'no'])];
  }
  function do_loop(i,pending,ctx) {
    const first=add('jump','do',i,pending,undefined,'do'),breaks=[],continues=[],body=next;
    const ends=loop_body(first,tail(first),{...ctx,breaks,again:continues}),condition=next++;
    if (value(condition)!=='while') throw Error('Expected while');
    const [a,b]=parentheses(),test=add('decision',spelling(a+1,b-1),condition,[...ends,...continues],b,'while');
    nodes[test].header=spelling(condition,b);
    const truth=loop_truth(tokens,pairs,a+1,b-1);
    if (on_range) control_range(i,'do … '+spelling(condition,b),'body',body,condition);
    if (value(next++)!==';') throw Error('Expected semicolon');
    if (truth!==false) link(test,first,'yes','back');
    return truth===true?breaks:[[test,'no'],...breaks];
  }
  function conditional(i,pending,ctx) {
    const name=value(i);
    if (name==='if' && value(next)==='constexpr') next++;
    const control=name==='if' && value(i+1)==='constexpr'?'constexpr':name;
    const [a,b]=parentheses(),test=add('decision',spelling(a+1,b-1),i,pending,b,control),first=next;
    nodes[test].header=spelling(i,name==='while' && value(next)===';'?next:b);
    const label=on_range && spelling(i,b);
    if (name==='if') {
      const yes=within({owner:test,arm:'yes'},()=>statement([[test,'yes']],ctx)),no=[[test,'no']];
      control_range(i,label,'true',first,next);
      if (value(next)!=='else') return yes.concat(no);
      nodes[test].hasElse=true;
      // #ifdef FEATURE / if (x) special(); else / #endif / common();
      // The statement after #endif also runs when the entire C if is removed.
      if (ctx.sharedElse?.at===i && value(next+1)==='#endif') {
        nodes[test].sharedElse=true;ctx.sharedElse.completed=yes;next++;
        return no;
      }
      const fallback=++next,ends=within({owner:test,arm:'no'},()=>statement(no,ctx));
      control_range(i,label,'false',fallback,next);
      return yes.concat(ends);
    }
    if (name==='while') {
      return tested_body(i,test,ctx,label,loop_truth(tokens,pairs,a+1,b-1));
    }
    const breaks=[];
    const branch={test,has_default:false,arms:[],scope:{owner:test,arm:'body'}};
    const fall=within(branch.scope,()=>statement([],{...ctx,breaks,branch}));
    branch.arms.forEach((arm,index)=>control_range(i,label,arm.label,arm.first,branch.arms[index+1]?.at ?? next));
    return branch.has_default?[...fall,...breaks]:[...fall,...breaks,[test,'default','unmatched']];
  }
  function labelled(i,pending,ctx) {
    const name=value(i);
    if (ctx.alternative) {
      const {line,column}=tokens[i];
      throw Object.assign(Error('conditional'),{diagnostic:{line,column,label:name,directive:ctx.alternative}});
    }
    if (name==='case' || name==='default') {
      if (!ctx.branch) throw Error('Orphan switch label');
      let colon=next,ternary=0;
      while (colon<end) {
        colon=separator(colon,end,['?',':']);
        if (colon===end) throw Error('Expected case separator');
        if (value(colon)===':' && !ternary) break;
        ternary+=value(colon)==='?'?1:-1;colon++;
      }
      if (colon===end) throw Error('Expected case separator');
      same_arm(i,colon);
      const label=name==='default'?'default':spelling(next,colon-1);
      const arm=name==='default'?name:'case '+label;
      ctx.branch.scope.arm=ctx.branch.afterLabel===i?ctx.branch.scope.arm+' / '+arm:arm;
      ctx.branch.afterLabel=colon+1;
      if (name==='default') ctx.branch.has_default=true;
      const fallthrough=pending.length && ctx.branch.arms.at(-1);
      // Stacked labels are several dispatch edges to one statement. Only execution from
      // a preceding case body is fallthrough, including a guarded path out of that body.
      pending=pending.map(([from,choice,role])=>[from,choice,role || 'fallthrough']);
      pending.push([ctx.branch.test,label,name]);next=colon+1;
      if (on_range) {
        ctx.branch.arms.push({at:i,first:next,label:fallthrough?fallthrough.label+' / '+arm:arm});
      }
    } else {
      if (labels.has(name)) throw Error('Duplicate label');
      next++;const id=add('jump',name,i,pending,i+1,'label');labels.set(name,id);pending=tail(id);
    }
    return value(next)==='}'?pending:statement(pending,ctx);
  }
  // A configuration-dependent initializer is one action. Retain its source, including
  // directives, when every alternative supplies data in the same assignment.
  function configured_value(first,stop) {
    const assign=separator(first,stop,['=']);
    if (assign===stop || directive_prefix[first]!==directive_prefix[assign]) return false;
    let depth=0;
    for (let at=assign+1;at<stop;at++) {
      const token=tokens[at],part=token.value;
      if (token.key) {
        if (part==='#if') depth++;
        else if (!depth) return false;
        else if (part==='#endif') depth--;
      } else if (part==='(') {
        // Allow simple, side-effect-free size expressions used by Zephyr descriptors.
        if (!['sizeof','ARRAY_SIZE'].includes(value(at-1)) || tokens[at-1].macro ||
            !/^[a-z_]\w*$/i.test(value(at+1)) || value(at+2)!==')') return false;
        at+=2;
      } else if (part==='{') {
        if (at!==assign+1 || pairs.get(at)!==stop-1) return false;
      } else if (part==='=') {
        if (value(at-2)!=='.') return false;
      } else if (!/^(?:[a-z_]\w*|[0-9]\w*|[.&|,}])$/i.test(part) || jumps.has(part)) return false;
    }
    return depth===0;
  }
  function simple(i,pending,ctx) {
    const name=value(i),stop=separator(next,end,[';','}']);
    if (value(stop)!==';') throw Error('Incomplete statement');
    if (directive_prefix[i]!==directive_prefix[stop+1] && !configured_value(i,stop)) throw Error('conditional');
    if (value(next)==='(' && value(pairs.get(next)+1)==='{') throw Error('Unexpanded control macro');
    next=stop+1;
    const opaque=tokens[i].macro || /^[A-Z_][A-Z0-9_]*$/.test(name) && value(i+1)==='(';
    const jump=jumps.has(name);
    const id=add(jump?'jump':opaque?'opaque':'step',spelling(i,stop),i,pending,stop,jump?name:undefined);
    if (name==='return' && stop===i+1) nodes[id].bareReturn=true;
    switch (name) {
      case 'return':case 'co_return':case 'throw':link(id,exit,name);break;
      case 'break':ctx.breaks.push([id,'','break']);break;
      case 'continue':
        if (ctx.again===undefined) throw Error('Orphan continue');
        if (Array.isArray(ctx.again)) ctx.again.push([id,'','continue']);else link(id,ctx.again,'loop','continue');
        break;
      case 'goto':
        if (stop!==i+2 || !/^[A-Za-z_]\w*$/.test(value(i+1))) throw Error('Unsupported goto');
        gotos.push([id,value(i+1)]);break;
      default:return tail(id);
    }
    return [];
  }
  function alternatives(i,pending,ctx) {
    const ends=[],condition=tokens[i].raw;
    const depth=scopes.length;
    while (true) {
      const token=tokens[i],fallback=token.value==='#else';
      let arm=pending;
      if (!fallback) {
        const test=add('decision',token.raw,i,pending,undefined,'preprocessor');
        nodes[test].header=token.raw;
        arm=[[test,'yes']];pending=[[test,'no']];
        scopes.push({owner:test,arm:'yes'});
      }
      const branch={...ctx,alternative:fallback?condition+' / #else':token.raw};
      const sharedElse=token.value==='#if' && value(next)==='if'?{at:next}:undefined;
      branch.sharedElse=sharedElse;
      while (next<end && !['#elif','#else','#endif'].includes(value(next))) arm=statement(arm,branch);
      ends.push(...arm);
      if (value(next)==='#endif') {
        next++;scopes.length=depth;
        if (sharedElse?.completed) return [...sharedElse.completed,...statement([...ends,...pending],ctx)];
        return fallback?ends:ends.concat(pending);
      }
      if (next>=end || fallback) throw Error('conditional');
      scopes[scopes.length-1]={owner:pending[0][0],arm:'no'};
      i=next++;
    }
  }
  function statement(pending,ctx) {
    const i=next++,name=value(i);
    if (tokens[i].sharedHeader) return shared_statement(i,pending,ctx);
    if (name==='#if') return alternatives(i,pending,ctx);
    if (tokens[i]?.key) throw Error('conditional');
    if (name==='{') return block(pairs.get(i),pending,ctx);
    if (name===';') return pending;
    if (name==='if' || name==='while' || name==='switch') return conditional(i,pending,ctx);
    if (name==='for') return for_loop(i,pending,ctx);
    if (is_zephyr_iterator(name) && value(next)==='(') {
      const body=value(pairs.get(next)+1);
      if (body==='{' || body && /^[a-z_]\w*$/i.test(body)) {
        if (tokens[i].macro) throw Error('Locally redefined iterator');
        return iterator(i,pending,ctx);
      }
    }
    if (name==='do') return do_loop(i,pending,ctx);
    if (name==='case' || name==='default' || value(next)===':' && /^[a-z_]\w*$/i.test(name)) return labelled(i,pending,ctx);
    if (unsupported.has(name)) {
      const error=Error('Unsupported statement');
      if (name!=='else') error.limitation={label:name,line:tokens[i].line,column:tokens[i].column};
      throw error;
    }
    return simple(i,pending,ctx);
  }
  try {
    connect(block(end,tail(entry),{}),exit);
    for (const [id,target] of gotos) {
      if (!labels.has(target)) return {issue:'unsupported'};
      link(id,labels.get(target),'','goto');
    }
  } catch (error) {
    if (error.diagnostic) return {issue:'conditional',diagnostic:error.diagnostic};
    if (error.limitation) return {issue:'unsupported',limitation:error.limitation};
    return {issue:error.message==='conditional'?'conditional':'unsupported'};
  }
  nodes[exit].inlineOrder=inlineOrder++;
  mark_unreachable(nodes,edges,entry);
  return {nodes,edges,entry};
}

module.exports={function_flow,parse_function,body_at,is_zephyr_iterator};
