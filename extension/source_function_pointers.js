'use strict';

const {compatible_branches}=require('./sourcePreprocessor');
const word=/^[a-zA-Z_]\w*$/;
const qualifiers=new Set(['const','volatile','restrict','__restrict','__restrict__']);
const type_words=new Set(['void','char','short','int','long','float','double','signed','unsigned',
  'bool','_Bool','struct','union','enum','class','wchar_t','size_t']);
const storage=new Set(['auto','register','static','extern','typedef','constexpr','thread_local','_Thread_local']);

/** Recognize only the named (*pointer)(parameters) declarator, using the existing token pairs. */
function pointer_at(tokens,pairs,left) {
  if (tokens[left]?.value!=='(' || tokens[left+1]?.value!=='*') return;
  let index=left+2;
  while (qualifiers.has(tokens[index]?.value)) index++;
  const token=tokens[index], right=pairs.get(left);
  if (!word.test(token?.value || '') || token.macro || right!==index+1 || tokens[right+1]?.value!=='(') return;
  const end=pairs.get(right+1);
  if (end!==undefined) return {token,end};
}

/** 当前函数的指针形参和块内声明。退出词法块后丢弃该层绑定。 */
class function_pointers {
  constructor(tokens,pairs,parameters) {
    this.scopes=[new Map()];
    // Nested prototypes declare their own parameters. Default argument expressions are uses.
    let initializer=false;
    for (let i=parameters+1;i<pairs.get(parameters);i++) {
      const value=tokens[i].value;
      if (value===',') initializer=false;
      if (value==='=') initializer=true;
      const pointer=!initializer && pointer_at(tokens,pairs,i);
      if (pointer) {this.bind(pointer.token);i=pointer.end;}
      else if (pairs.get(i)>i) i=pairs.get(i);
    }
  }

  bind(token) {
    const scope=this.scopes.at(-1);
    const candidates=scope.get(token.value) || [];
    candidates.push(token);scope.set(token.value,candidates);
  }

  lookup(token) {
    for (let i=this.scopes.length-1;i>=0;i--) {
      const match=this.scopes[i].get(token.value)?.find(item=>compatible_branches(item.branch,token.branch));
      if (match) return match;
    }
  }

  /** A declaration at a statement boundary, with a recognizable return type. Never consume its initializer. */
  local(tokens,pairs,start,local_types) {
    if (!['{',';','}'].includes(tokens[start-1]?.value)) return;
    let i=start,typed=false,alias=false;
    while (i<tokens.length) {
      const value=tokens[i++].value;
      const type=type_words.has(value) || local_types.has(value) || /^u?int(?:8|16|32|64|ptr)_t$/.test(value);
      if (!type && !qualifiers.has(value) && !storage.has(value) && value!=='*') {i--;break;}
      typed ||= type;
      if (['struct','class','union','enum'].includes(value) && word.test(tokens[i]?.value || '')) i++;
      alias ||= value==='typedef';
    }
    const pointer=typed && pointer_at(tokens,pairs,i);
    if (!pointer) return;
    if (!alias) this.bind(pointer.token);
    return pointer.end;
  }
}

module.exports={function_pointers};
