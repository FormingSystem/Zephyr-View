'use strict';

// Work in preprocessor intmax_t/uintmax_t arithmetic. Leave implementation-
// dependent signed overflow, negative shifts and unsupported syntax unknown.
const maximum=(1n<<63n)-1n,minimum=-maximum-1n,umax=(1n<<64n)-1n;
const nameToken=/^[A-Za-z_]\w*$/;
const lex=s=>s.match(/\w+|&&|\|\||==|!=|<=|>=|<<|>>|[^\s]/g) || [];
const ranks=[['||'],['&&'],['|'],['^'],['&'],['==','!='],['<','>','<=','>='],['<<','>>'],['+','-'],['*','/','%']];
const precedence=new Map(ranks.flatMap((ops,i)=>ops.map(op=>[op,i+1])));
function number(value,unsigned=false) {
  if (unsigned) return {value:BigInt.asUintN(64,value),unsigned};
  if (value>=minimum && value<=maximum) return {value,unsigned};
}
const boolean=value=>number(value?1n:0n);
function literal(token) {
  const match=/^(0[xX][\da-fA-F]+|0[bB][01]+|0[0-7]*|[1-9]\d*)(u(?:ll?)?|ll?u?)?$/i.exec(token);
  if (!match || match[1].length>128) return;
  const digits=match[1];
  const value=BigInt(/^0[0-7]+$/.test(digits)?'0o'+digits.slice(1):digits);
  if (value>umax) return;
  return number(value,/u/i.test(match[2] || '') || value>maximum && /^0/.test(digits));
}
function combine(op,a,b) {
  if (op==='&&' && (a?.value===0n || b?.value===0n)) return boolean(false);
  if (op==='||' && (a && a.value!==0n || b && b.value!==0n)) return boolean(true);
  if (!a || !b) return;
  const unsigned=a.unsigned || b.unsigned,x=unsigned?BigInt.asUintN(64,a.value):a.value,y=unsigned?BigInt.asUintN(64,b.value):b.value;
  switch (op) {
    case '&&':case '||':return boolean(op==='&&');
    case '==':return boolean(x===y);
    case '!=':return boolean(x!==y);
    case '<':return boolean(x<y);
    case '<=':return boolean(x<=y);
    case '>':return boolean(x>y);
    case '>=':return boolean(x>=y);
    case '+':return number(x+y,unsigned);
    case '-':return number(x-y,unsigned);
    case '*':return number(x*y,unsigned);
    case '/':return y!==0n?number(x/y,unsigned):undefined;
    case '%':return y!==0n && !(x===minimum && y===-1n)?number(x%y,unsigned):undefined;
    case '&':return number(x&y,unsigned);
    case '|':return number(x|y,unsigned);
    case '^':return number(x^y,unsigned);
    case '<<':case '>>':
      if (b.value<0n || b.value>=64n || a.value<0n) return;
      return number(op==='<<'?a.value<<b.value:a.value>>b.value,a.unsigned);
  }
}

/** Evaluate an integer condition. lookup returns object replacement text, true
 * for a defined but opaque macro, null for undefined, or undefined for unknown. */
function build_condition(expression,lookup) {
  const words=[],expanding=new Set();
  let valid=true,budget=4096;
  function expand(input) {
    for (let i=0;i<input.length && valid;i++) {
      if (--budget<0 || expanding.size>64) {valid=false;return;}
      const key=input[i];
      if (key==='defined') {
        const parens=input[i+1]==='(';
        if (parens) i++;
        const name=input[++i];
        if (!nameToken.test(name || '') || parens && input[++i]!==')') {valid=false;return;}
        const value=lookup(name);
        words.push(value===undefined?'?unknown':value===null?'0':'1');
      } else if (nameToken.test(key)) {
        const replacement=lookup(key);
        if (typeof replacement==='string' && !expanding.has(key)) {
          expanding.add(key);expand(lex(replacement));expanding.delete(key);
        } else words.push(replacement===null?'0':'?unknown');
      } else words.push(key);
    }
  }
  expand(lex(expression));
  let cursor=0;
  function operand(depth) {
    if (depth>80 || cursor>=words.length) {valid=false;return;}
    const token=words[cursor++];
    if (token==='(') {
      const value=parse(1,depth+1);
      if (words[cursor++]!==')') valid=false;
      return value;
    }
    if (['!','~','-','+'].includes(token)) {
      const value=operand(depth+1);
      if (!value) return;
      if (token==='!') return boolean(value.value===0n);
      if (token==='~') return number(~value.value,value.unsigned);
      return token==='-'?number(-value.value,value.unsigned):value;
    }
    if (token==='?unknown') {
      if (words[cursor]==='(') {
        let level=0;
        do {
          if (words[cursor]==='(') level++;
          if (words[cursor]===')') level--;
          cursor++;
        } while (level && cursor<words.length);
        if (level) valid=false;
      }
      return;
    }
    const value=literal(token);
    if (!value) valid=false;
    return value;
  }
  function parse(rank,depth) {
    let left=operand(depth);
    while (valid && precedence.get(words[cursor])>=rank) {
      const op=words[cursor++];
      left=combine(op,left,parse(precedence.get(op)+1,depth+1));
    }
    return left;
  }
  const value=parse(1,0);
  return valid && cursor===words.length && value?value.value!==0n:undefined;
}

module.exports={build_condition};
