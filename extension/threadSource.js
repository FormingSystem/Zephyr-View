'use strict';

const {source_types,skip_decorations} = require('./liveSourceTypes');
const {source_class_diagram} = require('./sourceClassDiagram');
const {SourcePreprocessor,header_guard} = require('./sourcePreprocessor');
const {function_pointers}=require('./source_function_pointers');
const {shared_braces}=require('./source_shared_brace');
const {work_api}=require('./source_work_items');

const identifier = /^[A-Za-z_]\w*$/;
const definitions = new Set(['K_SEM_DEFINE','K_MUTEX_DEFINE','K_MSGQ_DEFINE','K_FIFO_DEFINE','K_LIFO_DEFINE',
  'K_EVENT_DEFINE','K_TIMER_DEFINE','K_WORK_DEFINE','K_WORK_DELAYABLE_DEFINE','K_WORK_USER_DEFINE',
  'K_PIPE_DEFINE','K_MEM_SLAB_DEFINE','K_CONDVAR_DEFINE','K_QUEUE_DEFINE','K_STACK_DEFINE']);
const keywords = new Set(['if','else','for','while','do','return','switch','sizeof','_Alignof','_Static_assert',
  'typeof','__typeof__','__attribute__','case','alignof','static_assert']);
const objectCall = /^k_(?:sem|mutex|msgq|fifo|lifo|queue|timer|event|work|poll_signal|condvar|pipe|mem_slab|stack)_/;
const timeoutArg = new Map(Object.entries({k_sem_take:1,k_mutex_lock:1,k_msgq_put:2,k_msgq_get:2,
  k_fifo_get:1,k_lifo_get:1,k_queue_get:1,k_mem_slab_alloc:2,k_event_wait:3,k_event_wait_all:3}));
const kernel_structs=new Set(['k_sem','k_mutex','k_msgq','k_fifo','k_lifo','k_queue','k_timer','k_event',
  'k_work','k_work_delayable','k_work_user','k_poll_signal','k_condvar','k_pipe','k_mem_slab','k_stack']);
const declared_macro_apis=new Set([...definitions,'K_THREAD_DEFINE','ISR_DIRECT_DECLARE','IRQ_CONNECT','IRQ_DIRECT_CONNECT']);
const directObject = value => /^\s*&?\s*([a-zA-Z_]\w*)\s*$/.exec(value || '')?.[1];

// Remove comments and mask all literals without changing source offsets or line numbering.
function mask(source, incomplete) {
  const trivia = /\/\*[\s\S]*?(\*\/|$)|\/\/(?:\\\r?\n|[^\n])*|(?:u8|[LuU])?R"([^\s()\\]{0,16})\([\s\S]*?(\)\2"|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n])*("|\\?(?=[\r\n]|$))|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n])*('|\\?(?=[\r\n]|$))/g;
  return source.replace(trivia, (text, comment, delimiter, raw, string, character, offset) => {
    if ([comment, raw, string, character].some(end => end === '' || end === '\\')) incomplete?.(offset);
    return text.replace(/[^\r\n]/g, text.startsWith('/') ? ' ' : '@');
  });
}

function tokenize(source, firstBranch=false, onDirective, preserve) {
  const syntax = /#(?:\\\r?\n|[^\n])*|\s+|[A-Za-z_]\w*|\d[\w.]*|@+|->|::|./g;
  const tokens = [], preprocessor = new SourcePreprocessor(), literalErrors = [];
  // A lone CR starts a physical line too. Preserve token offsets into the original source.
  const masked = mask(source.replace(/\r(?!\n)/g,'\n'),offset=>literalErrors.push(offset));
  const guard=header_guard(masked);
  if (guard) preprocessor.macros.set(guard,{defined:0,value:0});
  let line=1, line_start=0, problem=0, issueLine;
  for (const match of masked.matchAll(syntax)) {
    const value=match[0], start=line, column=match.index-line_start;
    line+=(value.match(/\n/g) || []).length;
    if(line!==start) line_start=match.index+value.lastIndexOf('\n')+1;
    while (problem<literalErrors.length && literalErrors[problem]<match.index+value.length) {
      if (preprocessor.active!==0) issueLine??=start;
      problem++;
    }
    if (value.startsWith('#')) {
      preprocessor.directive(value.replace(/\\\r?\n/g,' '),start,preserve && start>preserve.line && start<preserve.endLine);
      if (onDirective) onDirective(value,start,column,match.index,preprocessor);
      continue;
    }
    if (/^\s/.test(value) || preprocessor.active===0 || firstBranch && !preprocessor.selected) continue;
    tokens.push({value,start:match.index,end:match.index+value.length,line:start,column,
      conditional:preprocessor.active===undefined,branch:preprocessor.branch_path,macro:preprocessor.opaque(value),
      spelling:preprocessor.macros.get(value)?.spelling});
  }
  return {tokens,macros:preprocessor.macros,headerGuard:guard,issueLine:issueLine ?? preprocessor.issueLine ?? preprocessor.stack[0]?.line};
}

/** Capture source spellings alongside the lexer's existing viable-branch decisions. */
function tokenize_controls(source,firstBranch=false,preserve) {
  const directives=[];
  const lexical=tokenize(source,firstBranch,(raw,line,column,start,pp)=>{
    const key=/^#\s*(if|ifdef|ifndef|elif|else|endif)\b/.exec(raw)?.[1];
    if (key) directives.push({key,raw:source.slice(start,start+raw.length).trim(),line,column,start,end:start+raw.length,
      active:pp.active!==0,final:pp.stack.at(-1)?.remaining===0});
  },preserve);
  return {...lexical,tokens:shared_braces(lexical.tokens,directives),directives};
}

function delimiters(tokens) {
  const open = {'(':')', '[':']', '{':'}'}, stack = [], pairs = new Map();
  for (const [index, token] of tokens.entries()) {
    if (Object.hasOwn(open,token.value)) stack.push(index);
    else if ([')',']','}'].includes(token.value)) {
      const left = stack.pop();
      if (Object.hasOwn(open,tokens[left]?.value) && open[tokens[left].value] === token.value) {
        pairs.set(left,index);
        pairs.set(index,left);
      }
    }
  }
  return pairs;
}

// Preserve a written member/array access as a use-site label. It is not a resolved global.
function member_access(expression) {
  const text=mask(expression || '').replace(/\s+/g,'').replace(/^&/,'');
  return /^[A-Za-z_]\w*(?:(?:\.|->)[A-Za-z_]\w*|\[(?:[A-Za-z_]\w*|\d+)\])+$/.test(text) ? text : undefined;
}

function argumentsAt(tokens, pairs, left, right, source, unlimited) {
  const args = [];
  let first = left + 1;
  function append(end) {
    if (end === first) {args.push(''); return;}
    const start = tokens[first].start, finish = tokens[end-1].end;
    const shortened=!unlimited && finish-start>256;
    const value=source.slice(start,shortened?start+256:finish).trim();
    args.push(shortened?value+'…':value);
  }
  for (let i = first; i < right; i++) {
    if (tokens[i].value === ',') {
      append(i);
      if (!unlimited && args.length === 16) return [...args,'…'];
      first = i + 1;
    } else if (pairs.get(i) > i) i = pairs.get(i);
  }
  if (first < right || args.length) append(right);
  return args;
}

function storage_class(tokens,index,spelling) {
  for (let i = index - 1; i >= 0 && ![';','{','}'].includes(tokens[i].value); i--) {
    if (tokens[i].value === spelling) return true;
  }
  return false;
}

function callbackContext(name,args) {
  if (['IRQ_CONNECT','IRQ_DIRECT_CONNECT','irq_connect_dynamic'].includes(name)) return ['interrupt',args[2]];
  if (['K_TIMER_DEFINE','k_timer_init'].includes(name)) return ['interrupt',args[1]];
  if (['K_WORK_DEFINE','K_WORK_DELAYABLE_DEFINE','K_WORK_USER_DEFINE','k_work_init','k_work_init_delayable','k_work_user_init'].includes(name)) {
    return ['work',args[1]];
  }
}

function timeoutSymbol(expression) {
  const clean = mask(expression || '').replace(/\s+/g,'');
  return /^\(*K_NO_WAIT\)*$/.test(clean) ? 'K_NO_WAIT' : /^\(*K_FOREVER\)*$/.test(clean) ? 'K_FOREVER' : clean;
}

function diagnostic(call,rule,english,zh,en) {
  return {...call,rule,message:english ? en : zh,messages:[zh,en]};
}

function diagnose(call,context,english) {
  const wait = timeoutSymbol(call.args[timeoutArg.get(call.name)]);
  const warn = (rule,zh,en) => diagnostic(call,rule,english,zh,en);
  if (context === 'interrupt' && ['k_mutex_lock','k_mutex_unlock'].includes(call.name))
    return warn('isr-mutex','中断回调中出现互斥锁操作。核对执行上下文，必要时移交工作队列。','A mutex operation appears in an interrupt callback. Check the context and consider deferring the work.');
  if (context === 'interrupt' && wait && wait !== 'K_NO_WAIT')
    return warn('isr-timeout','中断回调中的超时参数需要等价于 K_NO_WAIT。请核对表达式。','An interrupt callback passes a timeout. Verify that the expression is equivalent to K_NO_WAIT.');
  if (context === 'work' && wait === 'K_FOREVER')
    return warn('workqueue-wait','工作处理函数可能无限等待，同一工作队列的后续工作会被延迟。','A work handler may wait indefinitely, delaying subsequent work on the same queue.');
}

function readRegistration(result,at,name,args,owner) {
  const fixed = name === 'K_THREAD_DEFINE';
  if ((fixed || (name === 'k_thread_create' && owner)) && args.length >= (fixed ? 9 : 10)) {
    result.threads.push({...at,name:args[0],entry:args[fixed?2:3],stack:args[fixed?1:2],
      priority:args[fixed?6:7],api:name});
  }
  if (definitions.has(name) && directObject(args[0])) result.objects.push({...at,name:directObject(args[0]),api:name,args});
  if ((name==='IRQ_CONNECT' || name==='IRQ_DIRECT_CONNECT' || (name==='irq_connect_dynamic' && owner)) &&
      args.length >= (name==='IRQ_DIRECT_CONNECT'?4:5)) {
    result.interrupts.push({...at,kind:'irq',api:name,number:args[0],priority:args[1],
      handler:directObject(args[2]),expression:args[2],flags:args.at(-1)});
  }
}

// Recognize a direct lock → wait → unlock sequence only. Intervening branches, calls or aliases
// invalidate this rule; no whole-program locking or deadlock conclusion follows from the pattern.
function heldMutex(call, index, right, tokens, pairs, pointers) {
  if (call.conditional || call.name === 'k_mutex_lock' || !timeoutArg.has(call.name)) return;
  if (timeoutSymbol(call.args[timeoutArg.get(call.name)]) !== 'K_FOREVER') return;
  if (tokens[index-1]?.value !== ';' || tokens[index-2]?.value !== ')') return;
  const left = pairs.get(index-2);
  if (left === undefined || tokens[left-1]?.value !== 'k_mutex_lock') return;
  if (![';', '{', '}'].includes(tokens[left-2]?.value)) return;
  // Require exactly (&identifier, K_FOREVER) and the matching unlock immediately after the wait.
  const lock = tokens[left+2]?.value;
  if (!identifier.test(lock || '') || index-2 !== left+5) return;
  if (tokens[left+1].value !== '&' || tokens[left+3].value !== ',' || tokens[left+4].value !== 'K_FOREVER') return;
  const release = tokens.slice(right+1,right+8).map(t=>t.value).join(' ');
  if (release !== '; k_mutex_unlock ( & ' + lock + ' ) ;') return;
  const pieces = tokens.slice(left-1,right+8);
  if (pieces.some(t=>t.conditional || t.macro)) return;
  if (pointers.lookup(tokens[left-1]) || pointers.lookup(tokens[right+2])) return;
  return lock;
}

// An all-caps name with a return type and an actual body is a function in this file.
function defined_uppercase_functions(tokens,pairs) {
  const names=new Set();
  for (let i=1;i<tokens.length;i++) {
    const token=tokens[i];
    if (token.macro || !/^[A-Z][A-Z0-9_]+$/.test(token.value) || tokens[i+1]?.value!=='(') continue;
    if (!identifier.test(tokens[i-1].value) && tokens[i-1].value!=='*') continue;
    const right=pairs.get(i+1);
    if (right!==undefined && tokens[skip_decorations(tokens,pairs,right+1)]?.value==='{') names.add(token.value);
  }
  return names;
}

/** Keep C++ scopes in definition names, so a free function cannot impersonate a method. */
function scoped_name(tokens,index) {
  let start=index;
  if(tokens[start-1]?.value==='~') start--;
  while(tokens[start-1]?.value==='::' && identifier.test(tokens[start-2]?.value || '')) start-=2;
  return tokens.slice(start,index+1).map(token=>token.value).join('');
}

/** Skip ordinary method qualifiers and balanced constructor member initializers. */
function definition_body(tokens,pairs,index) {
  index=skip_decorations(tokens,pairs,index);
  while (['const','volatile','&','override','final','noexcept'].includes(tokens[index]?.value)) {
    const qualifier=tokens[index++].value;
    if(qualifier==='noexcept' && tokens[index]?.value==='(' && pairs.has(index)) index=pairs.get(index)+1;
  }
  if(tokens[index]?.value!==':') return index;
  do {
    index++;
    while(identifier.test(tokens[index]?.value || '') || tokens[index]?.value==='::') index++;
    if(!['{','('].includes(tokens[index]?.value) || !pairs.has(index)) return -1;
    index=pairs.get(index)+1;
  } while(tokens[index]?.value===',');
  return index;
}

/** Keep the written invocation in the editable buffer without evaluating its arguments. */
function record_unexpanded(result,coverage,owner,tokens,pairs,index,right,source,unlimited) {
  if (!coverage) return;
  coverage.opaqueMacros++;
  if (!owner) return;
  const {value:name,line,column,conditional}=tokens[index];
  result.macroSites.push({ownerId:owner.id,name,line,column,conditional:conditional || owner.conditional,
    args:argumentsAt(tokens,pairs,index+1,right,source,unlimited)});
}

// A preceding call expression owns its argument list in factory(*pointer)(args).
function explicit_dereference(tokens,pairs,i) {
  if (tokens[i-1]?.value!=='*' || tokens[i-2]?.value!=='(' || pairs.get(i-2)!==i+1 ||
      tokens[i+2]?.value!=='(') return false;
  const previous=tokens[i-3]?.value;
  if (previous===')') return ['if','while','for','switch'].includes(tokens[pairs.get(i-3)-1]?.value);
  return previous!==']' && (!identifier.test(previous || '') || ['return','co_return','else','do'].includes(previous));
}

function after_parameters(tokens,pairs,i,right) {
  // int (*factory(void))(int) defines factory, followed by its result type's parameters.
  if (tokens[i-1]?.value==='*' && tokens[i-2]?.value==='(' && pairs.get(i-2)===right+1 &&
      tokens[right+2]?.value==='(' && pairs.has(right+2)) return pairs.get(right+2)+1;
  return right+1;
}

/** A per-translation-unit lexical index. Unknown preprocessor alternatives are source candidates. */
// The sole statement of a forwarding function directly invokes its delegate.
// Keep the token location, so a nested call or another same-named call cannot match.
function forwarded_call(tokens,pairs,body,end) {
  let i=body+1;
  if (tokens[i]?.value==='return') i++;
  if (tokens[i]?.value==='(' && tokens[i+1]?.value==='void' && tokens[i+2]?.value===')') i+=3;
  const token=tokens[i];
  if (!token || token.conditional || token.macro || !identifier.test(token.value) || keywords.has(token.value)) return;
  if (tokens[i+1]?.value==='(' && pairs.get(i+1)===end-2 && tokens[end-1].value===';')
    return {line:token.line,column:token.column};
}

function extract(file, source, english, sourceId, tokens, pairs, coverage, unlimited=false) {
  const result = {threads:[], functions:[], objects:[], interrupts:[], calls:[], diagnostics:[]};
  if (coverage) result.macroSites=[];
  const bindings = new Map();
  const linkageEnds = new Set(), uppercase_functions=defined_uppercase_functions(tokens,pairs), local_types=new Set();
  let owner,pointers,possible_locals,ownerEnd = -1, depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], name = token.value;
    if (i >= ownerEnd) {owner=undefined;pointers=undefined;}
    if (['class','struct'].includes(name) && identifier.test(tokens[i+1]?.value || '')) local_types.add(tokens[i+1].value);
    if (!depth && name==='struct' && kernel_structs.has(tokens[i+1]?.value) &&
        identifier.test(tokens[i+2]?.value || '') && [';','='].includes(tokens[i+3]?.value) &&
        !storage_class(tokens,i,'typedef') && !tokens[i+2].macro) {
      const tag=tokens[i+1].value, object=tokens[i+2];
      result.objects.push({file,line:object.line,column:object.column,id:sourceId+'#'+(i+2),name:object.value,api:'struct '+tag,args:[],conditional:object.conditional,
        external:storage_class(tokens,i,'extern'),fileLocal:storage_class(tokens,i,'static')});
    }
    if (name === '{') {
      if (tokens[i-2]?.value==='extern' && tokens[i-1].value.startsWith('@')) linkageEnds.add(pairs.get(i));
      else {depth++;pointers?.scopes.push(new Map());}
      continue;
    }
    if (name === '}') { if (!linkageEnds.has(i)) {depth--;pointers?.scopes.pop();} continue; }
    if (!identifier.test(name)) continue;
    if (owner && (identifier.test(tokens[i-1]?.value || '') || tokens[i-1]?.value==='*') &&
        [';',',','=','[',')'].includes(tokens[i+1]?.value) &&
        !['return','case','goto'].includes(tokens[i-1]?.value)) possible_locals.add(name);
    const declaration_end=pointers?.local(tokens,pairs,i,local_types);
    if (declaration_end!==undefined) {i=declaration_end;continue;}
    if (!['(',')'].includes(tokens[i+1]?.value)) continue;
    const previous=tokens[i-1]?.value;
    const member_use=previous==='.' || previous==='->';
    const pointer=!member_use && previous!=='::' && pointers?.lookup(token);
    const dereferenced=pointer && explicit_dereference(tokens,pairs,i);
    const left=dereferenced?i+2:i+1;
    if (tokens[left]?.value!=='(') continue;
    const right = pairs.get(left);
    if (right === undefined) continue;
    // A Zephyr array declaration can carry an alignment attribute immediately
    // after its bound. The attribute expression is not a run-time invocation.
    if (name==='__aligned' && previous===']') {i=right;continue;}
    if (keywords.has(name)) {
      if (['sizeof','typeof','__typeof__','__attribute__','alignof','_Alignof','_Static_assert','static_assert'].includes(name)) i=right;
      continue;
    }
    if (token.macro || (!pointer && !declared_macro_apis.has(name) && !uppercase_functions.has(name) && /^[A-Z][A-Z0-9_]+$/.test(name))) {
      record_unexpanded(result,coverage,owner,tokens,pairs,i,right,source,unlimited);
      i=right;continue;
    }
    const args = argumentsAt(tokens,pairs,left,right,source,unlimited);
    const at = {file,line:token.line,id:sourceId+'#'+i,conditional:token.conditional || !!owner?.conditional};
    if (pointer) {
      result.calls.push({...at,conditional:at.conditional || pointer.conditional,owner:owner.name,ownerId:owner.id,
        name:dereferenced?'(*'+name+')':name,column:token.column,args,indirect:true});
      continue;
    }
    const spelling=previous==='::' || previous==='~' ? scoped_name(tokens,i) : name;
    const body=!depth && !member_use ? definition_body(tokens,pairs,after_parameters(tokens,pairs,i,right)) : -1;
    if (tokens[body]?.value === '{' && pairs.has(body)) {
      const direct = spelling === 'ISR_DIRECT_DECLARE' && directObject(args[0]);
      const identifier_token=direct ? tokens[i+2] : token;
      ownerEnd = pairs.get(body);
      const signature=spelling+'('+args.join(', ')+')';
      owner = {...at,name:direct || spelling,line:identifier_token.line,column:identifier_token.column,
        forwardAt:forwarded_call(tokens,pairs,body,ownerEnd),
        fileLocal:storage_class(tokens,i,'static'),endLine:tokens[ownerEnd].line,
        signature:unlimited?signature:signature.replace(/\s+/g,' ').slice(0,200)};
      result.functions.push(owner);
      possible_locals=new Set(tokens.slice(i+2,right).filter(t=>identifier.test(t.value)).map(t=>t.value));
      pointers=new function_pointers(tokens,pairs,i+1);
      if (direct && !at.conditional) bindings.set(owner.name,'interrupt');
      if (spelling === 'main') result.threads.push({...at,name,entry:name,api:name});
      i = body-1; continue;
    }
    if (member_use || spelling!==name) {
      if (owner) {
        const receiver=tokens[i-2]?.value, label=member_use?(identifier.test(receiver || '')?receiver:'…')+previous+name:spelling;
        result.calls.push({...at,owner:owner.name,ownerId:owner.id,name:label,args,column:token.column,lookupName:name,memberUse:member_use});
      }
      continue;
    }
    if(owner && local_types.has(previous)) continue;
    if (owner && definitions.has(name) && name.startsWith('K_WORK_')) {
      possible_locals.add(directObject(args[0]));
      i=right;continue;
    }
    const irqAlias=tokens[left+2]?.value===',' ? tokens[left+1]?.spelling : undefined;
    readRegistration(result,{...at,column:token.column,branch:token.branch,irqAlias,fileLocal:definitions.has(name) && storage_class(tokens,i,'static')},name,args,owner);
    const binding = callbackContext(name,args);
    if (binding && !at.conditional && (owner || name === name.toUpperCase())) {
      const [context,callback] = binding, symbol = directObject(callback);
      if (symbol) bindings.set(symbol,context);
    }
    if (owner) {
      const api=work_api.get(name),argument=args[api?.queue?1:0];
      const call = {...at,owner:owner.name,ownerId:owner.id,name,args,column:token.column,
        object:objectCall.test(name) ? directObject(argument) : undefined};
      if (call.object && possible_locals.has(call.object)) call.shadowed=true;
      if (!call.object && objectCall.test(name)) call.member=member_access(argument);
      if (api && call.object && !call.shadowed && argument.startsWith('&') &&
          args.length===api.args && !possible_locals.has(name)) {
        const handler=api.init?directObject(args[1]):undefined;
        const opaque=tokens.slice(left+1,right).some(t=>(t.value===handler || t.value===call.object) &&
          (t.macro || pointers.lookup(t)));
        if (!opaque) call.work={handler:possible_locals.has(handler)?undefined:handler};
      }
      result.calls.push(call);
      const lock = heldMutex(call,i,right,tokens,pairs,pointers);
      if (lock)
        result.diagnostics.push(diagnostic(call,'held-mutex-wait',english,
          '持有 '+lock+' 的直线路径上出现 K_FOREVER 等待。请核对负责唤醒的线程是否也需要此锁。',
          'A K_FOREVER wait appears between locking and unlocking '+lock+'. Check whether another task needs this mutex to satisfy the wait.'));
    }
  }
  for (const call of result.calls) {
    const context = bindings.get(call.owner);
    if (!context || call.indirect) continue;
    const warning = diagnose(call,context,english);
    if (warning) result.diagnostics.push(warning);
  }
  return result;
}

function readSource(file, source, english = false, sourceId = file) {
  const {tokens} = tokenize(source);
  return extract(file,source,english,sourceId,tokens,delimiters(tokens));
}

function unpaired_token(tokens,pairs) {
  return tokens.find((token,index)=>['(',')','[',']','{','}'].includes(token.value) && !pairs.has(index));
}

/** Inspect one editable buffer and distinguish unfinished syntax from a valid empty index. */
function read_source_buffer(file, source, english = false, options={}) {
  let {tokens,macros,issueLine,directives,headerGuard}=tokenize_controls(source);
  if (issueLine!==undefined) return {issue:'incomplete',line:issueLine};
  let pairs=delimiters(tokens), unpaired=unpaired_token(tokens,pairs);
  const coverage={opaqueMacros:0};
  if (unpaired && tokens.some(token=>token.conditional)) {
    // Mutually exclusive declarations can share their closing brace after #endif. Index one
    // feasible spelling only when flattening the alternatives makes the delimiters inconsistent.
    tokens=tokenize(source,true).tokens;
    pairs=delimiters(tokens);unpaired=unpaired_token(tokens,pairs);
    coverage.branchProjection=true;
  }
  if (unpaired) return {issue:'incomplete',line:unpaired.line};
  return {tokens,pairs,directives,headerGuard,records:extract(file,source,english,file,tokens,pairs,coverage,options.unlimited),types:source_types(source,tokens,pairs,options),
    class_diagram:source_class_diagram(source,tokens,pairs,macros,file.endsWith('.c'),options),coverage};
}

module.exports = {readSource,read_source_buffer,mask,tokenize,tokenize_controls,delimiters,after_parameters,definition_body};
