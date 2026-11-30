'use strict';

// A number of Zephyr samples select the header of a loop or array declaration
// with #if/#else. Both spellings open the SAME brace-delimited body after #endif.
const opening=new Set(['if','ifdef','ifndef']);
function first_after(tokens,offset) {
  let lo=0,hi=tokens.length;
  while (lo<hi) {
    const mid=lo+Math.floor((hi-lo)/2);
    if (tokens[mid].start<offset) lo=mid+1;else hi=mid;
  }
  return lo;
}

function header_kind(tokens,first,stop) {
  if (stop-first<4 || tokens[stop-1].value!=='{') return;
  const head=tokens[first].value;
  if (['for','while'].includes(head) && tokens[first+1].value==='(') {
    let depth=1;
    for (let at=first+2;at<stop-1;at++) {
      const value=tokens[at].value;
      if (value==='(') depth++;
      if (value===')' && --depth===0) return at===stop-2?'loop':undefined;
      if (value==='{' || value==='}') return;
    }
    return;
  }
  const prefix=tokens.slice(first,stop-1).map(t=>t.value).join(' ');
  // Support an array declaration with a simple type and an optional Zephyr
  // alignment decoration. A lambda, control block or compound expression has
  // different execution semantics and must keep its normal unsupported result.
  const array=/^(?:[A-Za-z_]\w* )+([A-Za-z_]\w*) \[ \](?: __aligned \( [A-Za-z_0-9]+ \))? =$/.exec(prefix);
  return array && 'array:'+array[1];
}

function shared_braces(tokens,directives) {
  const remove=new Set();
  for (let i=0;i+2<directives.length;i++) {
    const condition=directives[i],other=directives[i+1],end=directives[i+2];
    if (!opening.has(condition.key) || other.key!=='else' || end.key!=='endif' ||
        !condition.active || condition.final || !other.active) continue;
    const first=first_after(tokens,condition.end),second=first_after(tokens,other.end),body=first_after(tokens,end.end);
    const kind=header_kind(tokens,first,second);
    if (!kind || kind!==header_kind(tokens,second,body)) continue;
    const firstBrace=second-1,secondBrace=body-1;
    tokens[first].sharedHeader={kind,condition,other,end,second:tokens[second].start,body:tokens[secondBrace].start};
    remove.add(firstBrace);
  }
  return remove.size?tokens.filter((_,i)=>!remove.has(i)):tokens;
}

module.exports={shared_braces};

