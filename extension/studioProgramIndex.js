'use strict';

const {tokenize,delimiters,mask}=require('./threadSource');
const {DeclarationReader,skip_decorations}=require('./liveSourceTypes');

const identifier=/^[A-Za-z_]\w*$/;
const aggregate=new Set(['class','struct','union','enum']);
const non_names=new Set(('auto char double float int long short signed unsigned void bool _Bool wchar_t '+
  'char8_t char16_t char32_t const volatile auto static extern inline register restrict constexpr constinit '+
  'thread_local struct enum class union typedef typename namespace using friend template operator ').trim().split(/\s+/));

/** Walk declaration scopes. Braces inside functions, initializers and classes never yield globals. */
class file_declarations extends DeclarationReader {
  constructor(text) {
    const {tokens}=tokenize(text);
    super(text,tokens,delimiters(tokens));
    this.rows=[];this.names=new Set();
  }

  add(token,kind,scope,tag='') {
    if (!token || !identifier.test(token.value) || non_names.has(token.value) || token.macro) return;
    this.names.add(token.value);
    const row={name:token.value,kind,line:token.line,column:token.column,detail:scope};
    if (kind==='type') row.spelling=(tag ? tag+' ' : '')+[scope,token.value].filter(Boolean).join('::');
    this.rows.push(row);
  }

  declarators(start,end,kind,scope,typed=false) {
    for (let left=start;left<end;) {
      const comma=this.boundary(left,end,[',']);
      const bound=this.boundary(left,comma,['=','{']);
      const token=this.alias(left,bound);
      if (token && (typed || token!==this.tokens[left])) this.add(token,kind,scope);
      left=comma+1;typed=true;
    }
  }

  statement(start,end,scope) {
    start=skip_decorations(this.tokens,this.pairs,start);
    if (start>=end) return;
    const words=this.tokens.slice(start,end).map(t=>t.value), first=words[0];
    if (first==='using') {
      if (words[2]==='=') this.add(this.tokens[start+1],'type',scope);
      return;
    }
    if (first==='namespace' || words.includes('template') || first==='static_assert' || first==='_Static_assert') return;
    const is_alias=first==='typedef', kind=is_alias ? 'type' : words.includes('static') ? 'static' : 'global';
    let tag=start+Number(is_alias);
    if (aggregate.has(this.value(tag))) {
      const head=this.value(tag)==='enum' && ['class','struct'].includes(this.value(tag+1)) ? tag+2 : tag+1;
      const body=this.boundary(head,end,['{']);
      if (body<end) {
        if (head<body) this.add(this.tokens[head],'type',scope,this.value(tag));
        const close=this.pairs.get(body);
        if (!close) return;
        if (this.value(tag)==='enum') {
          for (let n=body+1;n<close;n=this.boundary(n,close,[','])+1) this.names.add(this.value(n));
        }
        this.declarators(close+1,end,kind,scope,true);return;
      }
      if (end===head+1) {this.add(this.tokens[head],'type',scope,this.value(tag));return;}
    }
    const boundary=this.boundary(start,end,['(','=','{',',']);
    const fn=this.tokens[boundary-1];
    if (!is_alias && this.value(boundary)==='(' && this.value(boundary+1)!=='*') {
      if (boundary>start+1 && !fn.macro) this.add(fn,'function',scope);
      return;
    }
    this.declarators(start,end,kind,scope);
  }

  scope(start,end,scope='',depth=0) {
    if (depth>48) return;
    for (let i=start;i<end;i++) {
      const value=this.value(i);
      if (value===';') {this.statement(start,i,scope);start=i+1;continue;}
      const close=this.pairs.get(i);
      if (value==='{' && !close) return;
      if (close===undefined || close<=i) continue;
      if (value==='{') {
        const namespace=this.value(start)==='namespace' || this.value(start)==='inline' && this.value(start+1)==='namespace';
        if (namespace || this.value(start)==='extern' && this.value(start+1)?.startsWith('@')) {
          const name=namespace ? this.text(start+(this.value(start)==='inline' ? 2 : 1),i) : '';
          this.scope(i+1,close,[scope,name].filter(Boolean).join('::'),depth+1);start=close+1;
        } else if (this.value(this.boundary(start,i,['=','(']))==='(') {
          this.statement(start,i,scope);start=close+1;
        }
      }
      i=close;
    }
  }
}

function directive_lines(text) {
  const directives=new Set();
  let continued=false;
  for (const [line,content] of mask(text).split(/\r\n|[\r\n]/).entries()) {
    if (!continued && !/^\s*#/.test(content)) continue;
    directives.add(line);
    continued=/\\[ \t]*$/.test(content);
  }
  return directives;
}

function lexical_index(text) {
  const reader=new file_declarations(text);reader.scope(0,reader.tokens.length);
  const keys=new Set();
  reader.rows=reader.rows.filter(r=>{
    const key=[r.name,r.kind,r.line,r.column].join(':');
    if (keys.has(key)) return false;
    keys.add(key);return true;
  });
  return {rows:reader.rows,names:reader.names,directives:directive_lines(text)};
}

/** Normalize VS Code DocumentSymbol trees and the older flat SymbolInformation shape. */
function provider_index(api,doc,symbols,lexical) {
  const k=api.SymbolKind,rows=[],declared=new Map(),type_spellings=new Map();
  for (const entry of lexical.rows) {
    const key=entry.line+':'+entry.name;
    if (entry.kind==='static' || entry.kind==='global') declared.set(key,entry.kind);
    if (entry.spelling) {
      if (!type_spellings.has(key)) type_spellings.set(key,[]);
      type_spellings.get(key).push(entry);
    }
  }
  const types=new Set([k.Class,k.Struct,k.Enum,k.Interface]), functions=new Set([k.Function,k.Method,k.Constructor]);
  const containers=new Set([k.File,k.Module,k.Namespace,k.Package]);
  const seen=new Set();
  function read(items,scope='',top=true,depth=0) {
    if (depth>64) return;
    for (const s of items || []) {
      if (typeof s?.name!=='string' || s.location && String(s.location.uri)!==String(doc.uri)) continue;
      const point=(s.selectionRange || s.location?.range)?.start;
      const variable=s.kind===k.Variable || s.kind===k.Constant;
      // Some C/C++ providers report #define and include guards as file variables.
      if (variable && lexical.directives.has(point?.line)) continue;
      const keyAt=point?.line+1+':'+s.name;
      const local=variable && s.location && s.containerName && !declared.has(keyAt);
      const kind=types.has(s.kind) ? 'type' : functions.has(s.kind) ? 'function' :
        variable && top && !local ? declared.get(keyAt) || 'global' : undefined;
      if (kind && Number.isInteger(point?.line) && point.line>=0 && point.line<doc.lineCount && Number.isInteger(point.character) && point.character>=0) {
        const key=[kind,s.name,point.line,point.character].join(':');
        if (!seen.has(key)) {
          const row={name:s.name,kind,line:point.line+1,column:point.character,detail:s.detail || s.containerName || scope};
          const types=type_spellings.get(keyAt);
          if (kind==='type' && types) row.spelling=(types.find(t=>t.column===point.character) || (types.length===1 && types[0]))?.spelling;
          rows.push(row);
        }
        seen.add(key);
      }
      if (containers.has(s.kind) || types.has(s.kind)) read(s.children,s.name,top && containers.has(s.kind),depth+1);
    }
  }
  read(symbols);
  return rows;
}

module.exports={lexical_index,provider_index};
