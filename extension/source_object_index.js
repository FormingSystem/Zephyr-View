'use strict';

const {tokenize,delimiters,definition_body,after_parameters}=require('./threadSource');
const {skip_decorations}=require('./liveSourceTypes');
const {uri_key,resolve_uri}=require('./sourceHeaderDiscovery');

const identifier=/^[A-Za-z_]\w*$/;
const words=s=>new Set(s.split(' '));
const storage=words('extern static const volatile restrict register inline typedef constexpr constinit thread_local _Thread_local __restrict __restrict__');
const primitives=words('void bool _Bool char wchar_t char8_t char16_t char32_t short int long signed unsigned float double auto _Complex');
const tags=words('struct union class enum');
const non_names=words('return co_return break continue throw goto if else do for while switch case default new delete this sizeof alignof _Alignof typeof __typeof__ decltype true false nullptr namespace using template typename public private protected try catch static_assert _Static_assert');
const kernel_api=/^(?:k_(?:sem|mutex|msgq|fifo|lifo|queue|timer|event|work|poll_signal|condvar|pipe|mem_slab|stack)_|atomic_)/;
const position=t=>({line:t.line,column:t.column});
const pos_key=(line,column)=>line+':'+column;
const before=(a,b)=>a.line<b.line || a.line===b.line && a.column<=b.column;

class ObjectReader {
  constructor(text,graph,path) {
    this.opaque=new Set();
    const {tokens,issueLine}=tokenize(text,false,raw=>{
      const definition=/^#\s*define\s+(.+)/s.exec(raw);
      if (definition) for (const name of definition[1].match(/[A-Za-z_]\w*/g)||[]) this.opaque.add(name);
    });
    this.tokens=tokens;this.pairs=delimiters(tokens);this.invalid=issueLine!==undefined;
    this.declarations=[];this.uses=[];this.types=new Set();this.bodies=new Map();this.kernels=new Set();
    this.known_values=new Set();
    this.cpp=/\.(?:cpp|cxx|cc|hpp|hh|hxx|ipp|inl)$/i.test(path || '') || path?.endsWith('.C');
    const starts=new Map(tokens.map((t,i)=>[pos_key(t.line,t.column),i]));
    for (const symbol of graph?.symbols || []) {
      if (/^K_\w+_DEFINE$/.test(symbol.kind)) this.kernels.add(pos_key(symbol.line,symbol.column));
      if (symbol.kind!=='function') continue;
      const i=starts.get(pos_key(symbol.line,symbol.column));
      const id=this.at(i-2)==='ISR_DIRECT_DECLARE'?i-2:i;
      const right=this.pairs.get(id+1);
      if (right===undefined) continue;
      const body=definition_body(tokens,this.pairs,after_parameters(tokens,this.pairs,id,right));
      if (this.at(body)==='{') this.bodies.set(body,{id,right,owner:pos_key(symbol.line,symbol.column),method:symbol.name.includes('::')});
    }
  }
  at(i) {return this.tokens[i]?.value;}
  next(i) {const right=this.pairs.get(i);return right>i?right+1:i+1;}
  boundary(i,end,stops) {
    while (i<end && !stops.includes(this.at(i))) i=this.next(i);
    return Math.min(i,end);
  }
  note_unknown(start,end) {
    for(let i=start;i<end;i++) if(identifier.test(this.at(i))) this.opaque.add(this.at(i));
  }
  result() {
    if (!this.invalid) this.file_scope(0,this.tokens.length);
    return {declarations:this.declarations,uses:this.uses,opaque:[...this.opaque]};
  }
  file_scope(start,end) {
    while (start<end) {
      const stop=this.boundary(start,end,['{',';']);
      if (this.at(stop)==='{' && this.pairs.has(stop)) {
        const close=this.pairs.get(stop),fn=this.bodies.get(stop);
        if (fn) {
          if (fn.method) this.note_unknown(stop+1,close);
          else this.function_body(fn,stop,close);
          start=close+1;continue;
        }
        if (this.at(start)==='extern' && this.at(start+1)?.startsWith('@') && stop===start+2) {
          this.file_scope(stop+1,close);start=close+1;continue;
        }
        const prefix=this.tokens.slice(start,stop);
        if (prefix.some(t=>t.value==='=') || prefix.some(t=>tags.has(t.value))) {
          const semi=this.boundary(close+1,end,[';']);
          this.declaration(start,semi);start=semi+1;continue;
        }
        this.note_unknown(start,close+1);start=close+1;continue;
      }
      if (stop<end) this.declaration(start,stop);
      start=stop+1;
    }
  }
  // Parse only ordinary object declarators. An unsupported suffix never becomes a guessed variable.
  spec(start,end,ctx) {
    let i=start,linkage='',alias=false;
    const base=[];
    while (i<end) {
      const skip=skip_decorations(this.tokens,this.pairs,i),v=this.at(i);
      if (skip!==i) {i=skip;continue;}
      if (storage.has(v)) {
        if (v==='extern' || v==='static') linkage=v;
        if (v==='typedef') alias=true;
        if (['const','volatile'].includes(v)) base.push(v);
        i++;continue;
      }
      const known_type=ctx?.types?.has(v) || this.types.has(v) && !ctx?.locals.has(v);
      if (primitives.has(v) || known_type && !base.some(x=>!storage.has(x))) {base.push(v);i++;continue;}
      if (tags.has(v)) {
        base.push(v);i++;
        if (identifier.test(this.at(i) || '')) base.push(this.at(i++));
        if (this.at(i)==='{') {
          const close=this.pairs.get(i);
          if (v==='enum' && ctx && close>i) for(let part=i+1;part<close;) {
            if (identifier.test(this.at(part))) ctx.locals.add(this.at(part));
            part=this.boundary(part,close,[','])+1;
          }
          i=this.next(i);
        }
        continue;
      }
      // Headers commonly supply typedefs. Two adjacent identifiers in declaration position
      // can only be a type and declarator in well-formed C. For "T *p", T may be a value.
      if (!base.some(x=>!storage.has(x)) && identifier.test(v) && !non_names.has(v) && !this.tokens[i].macro &&
          !this.known_values.has(v) && !ctx?.locals.has(v) &&
          (identifier.test(this.at(i+1)||'') || this.at(i+1)==='*')) {base.push(v);i++;continue;}
      break;
    }
    if (base.some(x=>!storage.has(x))) return {i,base:base.join(' '),linkage,alias};
  }
  declarator(i,end) {
    i=skip_decorations(this.tokens,this.pairs,i);
    let pointers='';
    while (this.at(i)==='*' || this.cpp && this.at(i)==='&' || storage.has(this.at(i))) pointers+=this.at(i++);
    const fp=this.at(i)==='(' && this.at(i+1)==='*' && this.pairs.get(i)===i+3;
    if (!fp && this.at(i)==='(' && this.pairs.get(i)===end-1) return this.declarator(i+1,end-1);
    const index=fp?i+2:i,token=this.tokens[index];
    if (!token || !identifier.test(token.value) || token.macro || index>=end) return;
    i=fp?i+4:i+1;
    if (this.at(i)==='(') {
      if (!fp) return {function:true,index};
      i=this.next(i);
    }
    const dimensions=[];
    while (this.at(i)==='[') {const close=this.pairs.get(i);if (close===undefined) return;dimensions.push([i+1,close]);i=close+1;}
    i=skip_decorations(this.tokens,this.pairs,i);
    if (i!==end) return;
    return {index,pointers:fp?'(*)':pointers,dimensions,array:!!dimensions.length};
  }
  kernel(start,end) {
    let i=start;
    if (this.at(i)==='static') i++;
    const token=this.tokens[i];
    if (!token || !this.kernels.has(pos_key(token.line,token.column)) || this.at(i+1)!=='(' ||
        this.pairs.get(i+1)!==end-1 || !identifier.test(this.at(i+2) || '')) return false;
    const name=this.tokens[i+2],kind=token.value.toLowerCase().replace(/_define$/,'');
    this.known_values.add(name.value);
    this.declarations.push({...position(name),name:name.value,kind,type:'struct '+kind,
      file_local:start!==i,conditional:token.conditional,external:false});
    return true;
  }
  declaration(start,end,ctx) {
    if (start>=end) return false;
    if (!ctx && this.kernel(start,end)) return true;
    const spec=this.spec(start,end,ctx);
    if (!spec) return false;
    if (spec.i===end) return true;
    let part=spec.i;
    const rows=[];
    while (part<end) {
      const comma=this.boundary(part,end,[',']),equal=this.boundary(part,comma,['=']);
      const item=this.declarator(part,equal);
      if (!item) {
        if (!ctx || !primitives.has(this.at(start)) && !storage.has(this.at(start)) &&
            !tags.has(this.at(start)) && !this.types.has(this.at(start)) && !ctx.types.has(this.at(start))) return false;
        // Unknown local declarators can introduce names, e.g. C++ structured bindings.
        // Withhold those spellings until the surrounding lexical scope ends.
        for(let i=part;i<equal;i++) if(identifier.test(this.at(i))) {
          ctx.locals.add(this.at(i));this.opaque.add(this.at(i));
        }
        return true;
      }
      rows.push({item,equal,comma});part=comma+1;
    }
    for (const {item,equal,comma} of rows) {
      const token=this.tokens[item.index],name=token.value;
      if (spec.alias) {
        if (ctx) {ctx.types.add(name);ctx.locals.add(name);}
        else this.types.add(name);
        continue;
      }
      if (item.function) {if (ctx) ctx.locals.add(name);continue;}
      for (const [a,b] of item.dimensions) this.expr(a,b,ctx || {locals:new Set()});
      if (ctx) {
        ctx.types.delete(name);
        if (spec.linkage==='extern' && !ctx.locals.has(name)) {
          const block_type=spec.base+item.pointers+(item.array?'[]':'');
          ctx.externs.set(name,block_type);
          this.uses.push({name,...position(token),role:'declaration',block_type,owner:ctx.owner});
        } else ctx.locals.add(name);
      } else {
        const family=/^struct (k_\w+)$/.exec(spec.base);
        this.known_values.add(name);
        this.declarations.push({name,...position(token),kind:family && !item.pointers && !item.array?family[1]:'global',
          type:spec.base+item.pointers+(item.array?'[]':''),file_local:spec.linkage==='static',
          external:spec.linkage==='extern' && equal===comma,conditional:token.conditional});
      }
      if (equal<comma) this.expr(equal+1,comma,ctx || {locals:new Set()});
    }
    return true;
  }
  function_body(fn,start,end) {
    const ctx={locals:new Set(),types:new Set(),externs:new Map(),owner:fn.owner};
    for(let i=fn.id+2;i<fn.right;) {
      const comma=this.boundary(i,fn.right,[',']),equal=this.boundary(i,comma,['=']);
      const spec=this.spec(i,equal),arg=spec && this.declarator(spec.i,equal);
      if(arg) ctx.locals.add(this.at(arg.index));
      else for (let p=i;p<equal;p++) if(identifier.test(this.at(p))) ctx.locals.add(this.at(p));
      i=comma+1;
    }
    this.block(start+1,end,ctx);
  }
  block(i,end,ctx) {
    while(i<end) i=this.statement(i,end,ctx);
  }
  nested(ctx) {return {...ctx,locals:new Set(ctx.locals),types:new Set(ctx.types),externs:new Map(ctx.externs)};}
  statement(i,end,ctx) {
    const name=this.at(i);
    if (name==='{') {
      const close=this.pairs.get(i);
      if (close===undefined) return end;
      this.block(i+1,close,this.nested(ctx));return close+1;
    }
    if (['if','for','while','switch','catch'].includes(name) && this.at(i+1)==='(' && this.pairs.has(i+1)) {
      const close=this.pairs.get(i+1),nested=this.nested(ctx);let part=i+2;
      while (part<close) {
        const stop=this.boundary(part,close,[';']);
        const can_declare=this.cpp || name==='for' && part===i+2;
        if(!can_declare || !this.declaration(part,stop,nested)) this.expr(part,stop,nested);
        part=stop+1;
      }
      const next=this.statement(close+1,end,this.nested(nested));
      return name==='if' && this.at(next)==='else'?this.statement(next+1,end,this.nested(nested)):next;
    }
    if (name==='do' || name==='else') return this.statement(i+1,end,this.nested(ctx));
    if (name==='case' || name==='default' || identifier.test(name) && this.at(i+1)===':') {
      const colon=this.boundary(i+1,end,[':']);if(name==='case') this.expr(i+1,colon,ctx);
      return colon+1;
    }
    const semi=this.boundary(i,end,[';']);
    if (!this.declaration(i,semi,ctx)) this.expr(i,semi,ctx);
    return semi+1;
  }
  access(i,start,end,call) {
    const prev=this.at(i-1),before=this.at(i-2);
    const indirect=prev==='*' && (i===start+1 || !identifier.test(before) || non_names.has(before));
    let j=i+1,aggregate;
    while (j<end && (this.at(j)==='.' || this.at(j)==='[')) {
      if (this.at(j)==='[' && !aggregate) aggregate='subscript';
      aggregate ||= 'member';j=this.at(j)==='.'?j+2:this.next(j);
    }
    let op=this.at(j) || '';
    for(let k=j+1;k<Math.min(end,j+3) && this.tokens[k].start===this.tokens[k-1].end;k++) op+=this.at(k);
    const prefix=(prev==='+' || prev==='-') && before===prev && this.tokens[i-2].end===this.tokens[i-1].start;
    const address=prev==='&' && (i===start+1 || ['(','[',',','=','return','{',':','?'].includes(before));
    let role='read';
    if (call?.unevaluated) role='reference';
    else if (this.at(j)!=='->' && !indirect) {
      if (prefix || /^(?:\+\+|--|[+\-*/%&^|]=|<<=|>>=)/.test(op)) role='readwrite';
      else if (op.startsWith('=') && !op.startsWith('==')) role='write';
      else if (address) role=call?.direct===i && kernel_api.test(call.name)?'api':'address';
    }
    return {role,aggregate};
  }
  gpio_callback(start,end,ctx) {
    const comma=this.boundary(start,end,[',']);
    let i=comma+1,stop=this.boundary(i,end,[',']);
    if (stop>=end || this.boundary(stop+1,end,[','])!==end) return;
    while (this.at(i)==='(' && this.pairs.get(i)===stop-1) {i++;stop--;}
    if (this.at(i)==='&') i++;
    while (this.at(i)==='(' && this.pairs.get(i)===stop-1) {i++;stop--;}
    const token=this.tokens[i];
    if (i+1!==stop || !identifier.test(token?.value || '') || token.macro || token.value==='NULL' ||
        ctx.locals.has(token.value) || ctx.externs?.has(token.value) || this.known_values.has(token.value)) return;
    return token.value;
  }
  expr(start,end,ctx,call) {
    for(let i=start;i<end;i++) {
      const token=this.tokens[i],v=token.value,prev=this.at(i-1),next=this.at(i+1);
      if (v==='{' && this.pairs.has(i)) {
        const close=this.pairs.get(i);
        if (['=',',','{'].includes(prev)) this.expr(i+1,close,ctx);
        else this.note_unknown(i+1,close);
        i=close;continue;
      }
      if (this.cpp && v==='[' && this.pairs.has(i) && ['=',',','(','{','return'].includes(prev)) {
        const close=this.pairs.get(i);
        this.note_unknown(i+1,close);i=close;
        if (this.at(i+1)==='(') {const args=this.pairs.get(i+1);if (args) {this.note_unknown(i+1,args);i=args;}}
        continue;
      }
      if (['sizeof','alignof','_Alignof','typeof','__typeof__','decltype'].includes(v) && next==='(' && this.pairs.has(i+1)) {
        const close=this.pairs.get(i+1);
        this.expr(i+2,close,ctx,{unevaluated:true});i=close;continue;
      }
      if (!identifier.test(v) || ctx.locals.has(v) || non_names.has(v) || storage.has(v) || primitives.has(v) || tags.has(v)) continue;
      if (tags.has(prev) || ['.','->','::','goto'].includes(prev) || next==='::' || this.types.has(v)) continue;
      if (next==='(' && this.pairs.has(i+1)) {
        const close=this.pairs.get(i+1);
        if (token.macro || /^[A-Z][A-Z0-9_]*$/.test(v)) this.note_unknown(i+2,close);
        else {
          // A plain callee can be a function pointer object. The linker can distinguish
          // it from a real function after the file and header declarations are known.
          const use={name:v,...position(token),role:call?.unevaluated?'reference':'read',owner:ctx.owner,
            operation:v,callee:true,block_type:ctx.externs?.get(v)};
          if (v==='gpio_init_callback' && !call?.unevaluated) use.callback=this.gpio_callback(i+2,close,ctx);
          this.uses.push(use);
          const first=i+2+(this.at(i+2)==='&'?1:0);
          this.expr(i+2,close,ctx,{name:v,direct:[',',')'].includes(this.at(first+1))?first:-1,unevaluated:call?.unevaluated});
        }
        i=close;continue;
      }
      if (token.macro || token.conditional) {this.opaque.add(v);continue;}
      this.uses.push({name:v,...position(token),...this.access(i,start,end,call),owner:ctx.owner,
        operation:call?.name,block_type:ctx.externs?.get(v)});
    }
  }
}

/** Collect declaration and use locations from one source snapshot. All columns are UTF-16. */
function index_object_file(text,graph,path) {return new ObjectReader(text,graph,path).result();}

/** Resolve declarations through the include graph and linkage, keeping file statics independent. */
function link_project_objects(files,functions) {
  const by_name=new Map(),items=[],rows=new Map(),include_map=new Map(),closures=new Map();
  const owners=new Map(functions.map(fn=>[JSON.stringify([fn.uri,pos_key(fn.line,fn.column)]),fn.id]));
  for (const file of files) {
    const key=uri_key(file.uri),uri=file.uri.toString();
    const local=file.object_index || file.graph.object_index;
    if (!local) continue;
    rows.set(key,{file,local,uri});
    include_map.set(key,file.links || new Set((file.graph.includes || []).filter(inc=>inc.quoted && !inc.conditional)
      .map(inc=>resolve_uri(resolve_uri(file.uri,'..'),inc.name)).filter(Boolean).map(uri_key)));
    for (const decl of local.declarations) {
      const place={uri,path:file.path,line:decl.line,column:decl.column};
      const row={...decl,...place,source:key};
      if (!by_name.has(decl.name)) by_name.set(decl.name,[]);
      by_name.get(decl.name).push(row);
      if (!decl.external) {
        row.item={...place,key:JSON.stringify([uri,decl.name,decl.line,decl.column]),name:decl.name,
          kind:decl.kind,file_local:decl.file_local,conditional:decl.conditional,
          uses:[{...place,role:'definition'}],uncertain:Number(!!decl.conditional)};
        items.push(row.item);
      }
    }
  }
  function closure(key) {
    if (!closures.has(key)) {
      const found=new Set(),queue=[key];
      for (let i=0;i<queue.length;i++) for (const next of include_map.get(queue[i]) || []) {
        if (!found.has(next) && next!==key) {found.add(next);queue.push(next);}
      }
      closures.set(key,found);
    }
    return closures.get(key);
  }
  function definitions(named,visible) {
    if (!visible.length) return [];
    const local=visible.filter(d=>d.file_local && !d.external);
    if (local.length) return local;
    return named.filter(d=>!d.file_local && !d.external && visible.every(v=>d.type===v.type));
  }
  for (const [key,{file,local,uri}] of rows) {
    const headers=closure(key);
    const includes=(file.graph.includes || []).filter(inc=>!inc.conditional);
    const last_include=includes.reduce((max,inc)=>Math.max(max,inc.line||0),0);
    function visible(named,at) {
      let visible_headers=headers;
      // The completed include closure is not yet in scope above an include directive.
      if (at.line<last_include) {
        visible_headers=new Set();
        for (const inc of includes.filter(row=>row.line<at.line)) {
          const suffix='/'+inc.name.replaceAll('\\','/');
          const direct=[...(include_map.get(key)||[])].filter(id=>rows.get(id)?.file.uri.path.endsWith(suffix));
          if (direct.length!==1) continue;
          visible_headers.add(direct[0]);for (const id of closure(direct[0])) visible_headers.add(id);
        }
      }
      return named.filter(d=>d.source===key && before(d,at) || visible_headers.has(d.source));
    }
    const connect=(row,role)=>{
      const named=by_name.get(row.name);
      if (!named) return;
      const seen=visible(named,row);
      if (row.block_type) seen.push({external:true,type:row.block_type});
      const candidates=definitions(named,seen);
      if (!seen.length) return;
      const def=candidates[0];
      // A static defined in a header has a separate instance per translation unit.
      if (candidates.length!==1 || seen.some(d=>d.conditional || d.type!==def.type) || def.conditional ||
          def.file_local && def.source!==key || seen.some(d=>!d.external && d!==def)) {
        for (const candidate of candidates) candidate.item.uncertain++;
        return;
      }
      const owner=row.owner && owners.get(JSON.stringify([uri,row.owner]));
      if (row.callee && !def.type.endsWith('(*)')) return;
      if (row.aggregate==='subscript' && !def.type.endsWith('[]') && role!=='reference') role='read';
      def.item.uses.push({uri,path:file.path,line:row.line,column:row.column,role,owner,operation:row.operation});
    };
    for (const row of local.declarations) if (row.external) connect(row,'declaration');
    for (const row of local.uses) connect(row,row.role);
    for (const name of local.opaque) {
      const named=by_name.get(name);
      if (named) for (const d of definitions(named,named.filter(d=>d.source===key || headers.has(d.source)))) d.item.uncertain++;
    }
  }
  return items;
}

module.exports={index_object_file,link_project_objects};
