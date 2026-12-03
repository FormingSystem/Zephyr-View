'use strict';

const ident=s=>/^[A-Za-z_]\w*$/.test(s || '');
const point=t=>({line:t.line,column:t.column});

// Slots are shared across nested blocks. Declaring a new local creates a new slot,
// even when it has the same spelling as an outer object.
function declare_local(reader,ctx,spec,item) {
  const token=reader.tokens[item.index],name=token.value,type=spec.base+item.pointers+(item.array?'[]':'');
  ctx.names.set(name,1+(ctx.names.get(name)||0));ctx.bindings.delete(name);
  if (!(item.pointers.includes('*') || /\b(?:struct|union|class)\b/.test(spec.base) || reader.recordTypes.has(spec.base) ||
      ctx.addressed.has(name) || ctx.memberBases.has(name))) return;
  const id=token.line+':'+token.column,decl={name,...point(token),id,owner:ctx.owner,type,
    kind:item.pointers.includes('*')?'pointer':'local',conditional:!!token.conditional,
    scope:{startLine:token.line,startColumn:token.column,endLine:ctx.scopeEnd.line,endColumn:ctx.scopeEnd.column}};
  const slot={id,decl};reader.localObjects.push(decl);ctx.bindings.set(name,slot);return slot;
}

function fields(reader,i) {
  const names=[],indices=[];
  while (reader.at(i)==='.' && ident(reader.at(i+1))) {
    indices.push(i+1);names.push(reader.at(i+1));i+=2;
  }
  return {names,indices,end:i};
}

// Only propagate the address of a visible object/member, or a proven copy of
// that address. Pointer arithmetic, casts and call results have no static target.
function address_target(reader,start,end,ctx) {
  if (!ctx.aliasesAllowed || start>=end || reader.tokens.slice(start,end).some(t=>t.macro || t.conditional)) return;
  while (reader.at(start)==='(' && reader.pairs.get(start)===end-1) {start++;end--;}
  if (reader.at(start)!=='&') return end===start+1?ctx.bindings.get(reader.at(start))?.target:undefined;
  const name=reader.at(start+1),slot=ctx.bindings.get(name);
  if (!ident(name) || !slot && ctx.locals.has(name)) return;
  const member=fields(reader,start+2);
  if (member.end===end) return {name,localId:slot?.id,members:member.names};
}

// Stop following a pointer when its address escapes or a possible reassignment
// is encountered. Scan an entire expression before attributing any dereference:
// C need not evaluate the arguments of a call in source order.
function invalidate(reader,start,end,ctx) {
  if (!ctx.bindings.size) return;
  for (let i=start;i<end;i++) {
    // A macro argument can be an lvalue. A C++ function can likewise mutate
    // a pointer argument by reference without an ampersand at the call site.
    if (ident(reader.at(i)) && reader.at(i+1)==='(' && reader.pairs.has(i+1) &&
        (reader.tokens[i].macro || /^[A-Z][A-Z0-9_]*$/.test(reader.at(i)) || reader.cpp && !['if','switch','while','for','sizeof'].includes(reader.at(i)))) {
      for (let j=i+2;j<reader.pairs.get(i+1);j++) {
        const passed=ctx.bindings.get(reader.at(j));if (passed) passed.target=undefined;
      }
    }
    const slot=ctx.bindings.get(reader.at(i));
    if (slot?.decl.kind!=='pointer') continue;
    const prev=reader.at(i-1),next=reader.at(i+1);
    if (prev==='&' && !['->','[','.'].includes(next)) {slot.escaped=true;slot.target=undefined;continue;}
    if (prev==='*' && !(['+','-'].includes(next) && reader.at(i+2)===next)) continue;
    if (next==='=' && reader.at(i+2)!=='=' ||
        ['+','-','*','/','%','^','|','&','<','>'].includes(next) && ['=',next].includes(reader.at(i+2)) ||
        ['+','-'].includes(prev) && prev===reader.at(i-2)) slot.target=undefined;
  }
}

function assignment(reader,start,end,ctx) {
  const slot=ctx.bindings.get(reader.at(start));
  if (slot?.decl.kind!=='pointer' || slot.escaped || reader.at(start+1)!=='=' || reader.tokens[start].conditional) return;
  slot.target=address_target(reader,start+2,end,ctx);
}

function leave_block(ctx) {
  const live=new Set([...ctx.bindings.values()].map(slot=>slot.id));
  for (const slot of ctx.bindings.values()) {
    if (slot.target?.localId && !live.has(slot.target.localId)) slot.target=undefined;
  }
}

function checkpoint(ctx) {
  return [...ctx.bindings.values()].filter(slot=>slot.decl.kind==='pointer').map(slot=>[slot,slot.target,slot.escaped]);
}
function restore(snapshot) {
  for (const [slot,target,escaped] of snapshot) Object.assign(slot,{target,escaped});
}
function merge(snapshot) {
  for (const [slot,target,escaped] of snapshot) {
    slot.escaped ||= escaped;
    if (slot.escaped || slot.target!==target && JSON.stringify(slot.target)!==JSON.stringify(target)) slot.target=undefined;
  }
}

function paths(reader,i,start,end,ctx,call) {
  const token=reader.tokens[i],name=token.value,slot=ctx.bindings?.get(name),prev=reader.at(i-1);
  const paren=prev==='*' && reader.at(i-2)==='(' && reader.pairs.get(i-2)===i+1;
  const deref=prev==='*' && (i===start+1 || !ident(reader.at(i-2)) || reader.at(i-2)==='return');
  const arrow=reader.at(i+1)==='->',first=arrow?i+2:i;
  const indexed=reader.at(i+1)==='[' && slot?.decl.kind==='pointer';
  const atZero=indexed && reader.at(i+2)==='0' && reader.at(i+3)===']';
  const tail=fields(reader,paren?i+2:atZero?i+4:first+1);
  if (arrow && !ident(reader.at(first))) return [];
  const indices=arrow?[first,...tail.indices]:tail.indices;
  const indirect=arrow || deref || paren || indexed;
  const source=arrow?name+'->'+indices.map(j=>reader.at(j)).join('.'):
    (paren && indices.length?'(*'+name+')':atZero?name+'[0]':deref?'*'+name:name)+indices.map(j=>'.'+reader.at(j)).join('');
  const directAPI=call?.kernel && call.first===i && tail.end===call.firstEnd;
  let {role,aggregate}=reader.access(i,start,end,call);
  const scalarRole=reader.value_role(i,tail.end,prev,call);
  const writeThrough=call?.unevaluated?'reference':scalarRole;
  const row=(j,r,expr)=>({...point(reader.tokens[j]),spelling:reader.at(j),endColumn:reader.tokens[j].column+reader.at(j).length,
    role:r,owner:ctx.owner,operation:call?.name,expression:expr});
  const target=slot?.target,results=[];
  // In a pointer occurrence p->x or *p, p itself is read, independently of
  // whether the object at its address is written.
  if (indirect) role=call?.unevaluated?'reference':'read';
  if (directAPI && prev==='&' && !indirect) role='api';
  const base={...row(i,role,name),name,localId:slot?.id,aggregate,block_type:ctx.externs?.get(name)};
  if (indirect || directAPI && prev!=='&') Object.assign(base,{pointeeAccess:source,targetUnknown:!target || indexed && !atZero});
  results.push(base);
  const refer=(root,members,j,r,viaPointer)=>{
    results.push({...row(j,r,source),name:root.name,localId:root.localId,members,viaPointer});
  };
  if (!indirect && indices.length) {
    refer(base,indices.map(j=>reader.at(j)),indices.at(-1),role);
  } else if (target && (!indexed || atZero) && (indirect || directAPI && prev!=='&')) {
    const members=[...target.members,...indices.map(j=>reader.at(j))],r=directAPI?'api':writeThrough;
    if (members.length) refer(target,[],i,r,name);
    refer(target,members,indices.at(-1) ?? i,r,name);
  }
  return results;
}

module.exports={declare_local,address_target,invalidate,assignment,leave_block,checkpoint,restore,merge,paths};
