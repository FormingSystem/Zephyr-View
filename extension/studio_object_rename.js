'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {mask,tokenize,delimiters}=require('./threadSource');

const editing=new WeakSet();
const reserved=new Set(('alignas alignof and and_eq asm atomic_cancel atomic_commit atomic_noexcept auto bitand bitor bool break case catch char char8_t char16_t char32_t class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires restrict return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename typeof typeof_unqual union unsigned using virtual void volatile wchar_t while xor xor_eq final override import module').split(' '));
const errors={
  stale:['工程索引或源码已变更，请重新预览。','The index or source changed. Preview again.'],
  invalid:['请输入有效且不同的 C/C++ 对象名。','Enter a different, valid C/C++ object name.'],
  incomplete:['当前索引有未确认的对象使用位置，请先核对索引。','The index has unverified object occurrences. Check the index first.'],
  provider:['语言服务返回的修改与对象索引不一致，请核对定义和引用。','The language service and object index disagree. Check the definition and references.'],
  scope:['对象引用超出当前工程可编辑范围。','A reference is outside this project’s editable scope.'],
  unindexed:['其他配置或未索引的工程文件中出现了相关名称，请核对该位置。','A related name occurs in an unindexed project file. Check this location.'],
  collision:['新名称已出现在当前索引中，可能改变名称绑定。','The proposed identifier already occurs in the index and could change name binding.'],
  ambiguous:['此处的名称绑定需要 C/C++ 语言服务确认。','A C/C++ rename provider is needed to verify name binding here.'],
  busy:['已有重命名正在应用。','A rename is already being applied.'],
  failed:['编辑器未能应用整组修改，请重新预览。','The editor could not apply the complete edit. Preview again.']
};
const hash=text=>createHash('sha256').update(text).digest('hex');
const point=row=>JSON.stringify([row.uri,row.line,row.column]);
const fail=(code,detail)=>{throw Object.assign(new Error(code),{renameCode:code,detail});};
const primitive=/^(?:_Bool|bool|char|double|float|int|long|short|signed|unsigned|[u]?int(?:8|16|32|64)_t|size_t)$/;

// Literal #if 0 is dead for every build. Preserve offsets and keep configuration-dependent
// alternatives visible to the coverage check, even when today's build disables them.
function spelled_source(text) {
  const clean=mask(text.replace(/\r(?!\n)/g,'\n'));
  if (!/^\s*#\s*(?:if|elif)\s+\(?\s*0\b/m.test(clean) || /\\\r?\n|%:|\?\?[=/]/.test(clean)) return clean;
  const parents=[];
  let dead=false;
  return clean.replace(/[^\r\n]+/g,line=>{
    const conditional=/^\s*#\s*(if|ifdef|ifndef|elif|elifdef|elifndef|else|endif)\b(.*)$/.exec(line);
    if (!conditional) return dead?' '.repeat(line.length):line;
    const [,directive,expression]=conditional;
    const zero=/^(?:0|\(\s*0\s*\))$/.test(expression.trim());
    if (['if','ifdef','ifndef'].includes(directive)) {
      parents.push(dead);dead=dead || directive==='if' && zero;
    } else if (directive==='endif') dead=Boolean(parents.pop());
    else dead=Boolean(parents.at(-1)) || directive==='elif' && zero;
    return line;
  });
}

// Only recognize unambiguous block declarations and parameters. Complex declarators require
// semantic confirmation. A for-init or prototype parameter must never hide a surrounding use.
function simple_shadows(tokens,pairs,name) {
  const stack=[],shadows=[];
  for (const [i,t] of tokens.entries()) {
    if (['{','(','['].includes(t.value)) {stack.push(i);continue;}
    if (['}',')',']'].includes(t.value)) {stack.pop();continue;}
    if (t.value!==name) continue;
    let j=i-1;
    while (tokens[j]?.value==='*' || ['const','volatile'].includes(tokens[j]?.value)) j--;
    if (['struct','union','enum'].includes(tokens[j-1]?.value) && /^[A-Za-z_]\w*$/.test(tokens[j]?.value || '')) j-=2;
    else if (!primitive.test(tokens[j]?.value || '')) continue;
    while (primitive.test(tokens[j]?.value || '') || ['const','volatile','register','static'].includes(tokens[j]?.value)) j--;
    const enclosing=stack.at(-1),close=pairs.get(enclosing);
    if (close===undefined || t.conditional) continue;
    if (tokens[enclosing].value==='{' && ['{',';','}'].includes(tokens[j]?.value) &&
        [';','=', '[',','].includes(tokens[i+1]?.value)) {
      const record=['struct','union'].includes(tokens[enclosing-1]?.value) || ['struct','union'].includes(tokens[enclosing-2]?.value);
      shadows.push([i,record?i+1:close]);
    }
    if (tokens[enclosing].value==='(' && ['(',','].includes(tokens[j]?.value) &&
        [')',',','['].includes(tokens[i+1]?.value) && !stack.some(k=>tokens[k].value==='{')) {
      const body=tokens[close+1]?.value==='{';
      if (body || tokens[close+1]?.value===';') shadows.push([i,body?pairs.get(close+1):close]);
    }
    if (tokens[enclosing-1]?.value==='for' && j===enclosing) {
      let last=close+1;
      if (tokens[last]?.value==='{') last=pairs.get(last);
      else {
        while (last<tokens.length && ![';','{','}'].includes(tokens[last].value)) {
          last=pairs.get(last)>last?pairs.get(last)+1:last+1;
        }
        if (tokens[last]?.value!==';' || ['if','for','while','switch','do'].includes(tokens[close+1]?.value)) continue;
      }
      if (last!==undefined) shadows.push([i,last+1]);
    }
  }
  return shadows;
}

function separate_namespace(tokens,i) {
  const before=tokens[i-1]?.value,after=tokens[i+1]?.value;
  return ['.','->','struct','union','enum','goto'].includes(before) ||
    after===':' && [';','{','}'].includes(before);
}

// An internal-linkage object in another C translation unit cannot collide at link time.
// A renamed header declaration could still import the new name into that translation unit.
function independent_statics(ctx,sources,name) {
  const places=new Set(),affected=new Set(sources.map(row=>row.uri));
  if (sources.some(row=>!row.path.endsWith('.c'))) return places;
  const included_c=ctx.files.some(file=>file.graph.includes?.some(inc=>/\.c$/i.test(inc.name)) ||
    [...(file.links || [])].some(uri=>/\.c$/i.test(uri)));
  if (included_c) return places;
  for (const alt of ctx.items) {
    if (alt.name===name && alt.file_local && !alt.uncertain && alt.path.endsWith('.c') && !affected.has(alt.uri)) {
      for (const row of [alt,...alt.uses]) places.add(point(row));
    }
  }
  return places;
}

function check_destination({text,file},name,targets,statics) {
  const clean=spelled_source(text),mentions=[...clean.matchAll(new RegExp('\\b'+name+'\\b','g'))];
  if (!mentions.length) return;
  const collision=offset=>fail('collision',file.path+' L'+text.slice(0,offset).split(/\r\n|\r|\n/).length);
  if (!/\.(?:c|h)$/.test(file.path) || file.graph.coverage?.branchProjection) collision(mentions[0].index);
  const {tokens,issueLine}=tokenize(text);
  if (issueLine) collision(mentions[0].index);
  const uri=file.uri.toString(),by_offset=new Map(tokens.map((t,i)=>[t.start,i]));
  const shadows=simple_shadows(tokens,delimiters(tokens),name);
  for (const [start,end] of shadows) {
    const region=tokens.slice(start,end);
    if (region.some(t=>targets.has(point({uri,...t}))) ||
        /^\s*(?:#|%:|\?\?=)\s*include(?:_next)?\b/m.test(clean.slice(tokens[start].start,tokens[end]?.start))) collision(tokens[start].start);
  }
  for (const match of mentions) {
    const i=by_offset.get(match.index),t=tokens[i];
    if (!t || t.value!==name || t.macro || t.conditional) collision(match.index);
    if (!separate_namespace(tokens,i) && !statics.has(point({uri,...t})) &&
        !shadows.some(([a,b])=>i>=a && i<b)) collision(match.index);
  }
}

function coverage(snapshot,item,expected,others) {
  const {text,file}=snapshot,old=item.name;
  const clean=spelled_source(text),oldPattern=new RegExp('\\b'+old+'\\b','g');
  const occurrences=[...clean.matchAll(oldPattern)];
  if (!occurrences.length) return;
  if (!/\.(?:c|h)$/.test(file.uri.path) || file.graph?.coverage?.branchProjection ||
      /\w\\\r?\n\w/.test(clean)) fail('ambiguous',file.path);
  const {tokens,issueLine}=tokenize(text);
  if (issueLine) fail('ambiguous',file.path);
  const indexed=new Map(tokens.map((token,index)=>[token.start,index]));
  const pairs=delimiters(tokens),shadows=simple_shadows(tokens,pairs,old);
  for (const match of occurrences) {
    const i=indexed.get(match.index);
    if (i===undefined) fail('ambiguous',file.path); // Directive or inactive alternative.
    const token=tokens[i],key=point({uri:file.uri.toString(),...token});
    const member=separate_namespace(tokens,i);
    const shadow=shadows.some(([from,to])=>i>=from && i<to);
    if (expected.has(key)) {
      if (member || shadow || token.conditional || token.macro) fail('ambiguous',file.path+' L'+token.line);
    } else if (!member && !shadow && !others.has(key)) fail('ambiguous',file.path+' L'+token.line);
  }
}

/** One ticket represents one reviewed set of text edits. The client never supplies edit ranges. */
class studio_object_rename {
  constructor(api,{context,authorized,readable,unindexed}) {
    Object.assign(this,{api,context,authorized,readable,unindexed});this.generation=0;
  }
  cancel() {this.pending=undefined;++this.generation;}
  error(cause) {
    const code=cause.renameCode || 'failed',english=!this.api.env?.language?.startsWith('zh');
    const message=errors[code][Number(english)]+(cause.detail?' '+cause.detail:'');
    return {ok:false,code,message};
  }
  snapshot(revision,key) {
    const ctx=this.context();
    if (!this.api.workspace.isTrusted || !ctx || ctx.revision!==revision) fail('stale');
    const item=ctx.items.find(candidate=>candidate.key===key);
    if (!item) fail('stale');
    if (!ctx.complete || item.uncertain || item.renameable===false) fail('incomplete');
    // An access through a proven alias is relevant to tracking, but the alias
    // token names a different declaration and must not be included in a rename.
    return {ctx,item:{...item,uses:item.uses.filter(use=>!use.viaPointer && (!use.spelling || use.spelling===item.name))}};
  }
  async files(ctx,affected,inspect) {
    const workspace=this.api.workspace,docs=new Map();
    const open=new Map(workspace.textDocuments.filter(d=>!d.isClosed).map(d=>[d.uri.toString(),d]));
    for (const file of ctx.files) {
      const uri=file.uri,key=uri.toString(),target=affected.has(key);
      if (target && !await this.authorized(uri)) fail('scope',file.path);
      if (this.readable && !await this.readable(uri)) fail('scope',file.path);
      const doc=open.get(key) || (target && await workspace.openTextDocument(uri));
      const text=doc?doc.getText():Buffer.from(await workspace.fs.readFile(uri)).toString('utf8');
      if (!file.digest || file.stale || hash(text)!==file.digest) fail('stale',file.path);
      if (target) docs.set(key,{doc,version:doc.version});
      inspect?.({text,file});
    }
    if (docs.size!==affected.size) fail('scope');
    return docs;
  }
  async check_unindexed(ctx,item,name) {
    if (item.file_local && /\.c$/.test(item.path)) return;
    const outside=await this.unindexed?.(ctx,item) || ctx.externalFiles || [];
    const open=new Map(this.api.workspace.textDocuments.filter(doc=>!doc.isClosed).map(doc=>[doc.uri.toString(),doc]));
    const match=new RegExp('\\b(?:'+item.name+'|'+name+')\\b');
    for (const uri of outside) {
      if (this.readable && !await this.readable(uri)) fail('scope',uri.path);
      const text=open.get(uri.toString())?.getText() ?? Buffer.from(await this.api.workspace.fs.readFile(uri)).toString('utf8');
      const occurrence=match.exec(spelled_source(text));
      if (occurrence) fail('unindexed',uri.path+' L'+text.slice(0,occurrence.index).split(/\r\n|\n|\r/).length);
    }
  }
  expected(item,name,docs) {
    const expected=new Map(),spelling=new Map();
    for (const row of [item,...item.uses]) {
      const {doc}=docs.get(row.uri);
      if (!Number.isInteger(row.column) || row.column<0 || !Number.isInteger(row.line) || row.line<1 || row.line>doc.lineCount) fail('stale');
      if (!spelling.has(row.uri)) spelling.set(row.uri,spelled_source(doc.getText()).split(/\r\n|\r|\n/));
      const line=spelling.get(row.uri)[row.line-1],start=row.column,end=start+item.name.length;
      if (line.slice(start,end)!==item.name || /[\p{ID_Continue}$\\]$/u.test(line.slice(0,start)) ||
          /^[\p{ID_Continue}$\\]/u.test(line.slice(end))) fail('stale',row.path);
      const range=new this.api.Range(row.line-1,start,row.line-1,end);
      expected.set(point(row),{range,uri:doc.uri,newText:name,path:row.path,line:row.line,column:start});
    }
    return expected;
  }
  check_provider(edit,expected) {
    const seen=new Set();
    for (const [uri,edits] of edit?.entries() || []) for (const change of edits) {
      const {start,end}=change.range;
      const key=point({uri:uri.toString(),line:start.line+1,column:start.character}),target=expected.get(key);
      if (seen.has(key) || !target || end.line!==start.line || end.character!==target.range.end.character ||
          change.newText!==target.newText) fail('provider',uri.path+' L'+(start.line+1));
      seen.add(key);
    }
    if (seen.size && seen.size!==expected.size) fail('provider');
    return seen.size>0;
  }
  async preview({revision,key,name}) {
    this.cancel();const generation=this.generation;
    try {
      if (editing.has(this.api.workspace)) fail('busy');
      const {ctx,item}=this.snapshot(revision,key);
      if (typeof name!=='string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) || name.includes('__') ||
          reserved.has(name) || name===item.name || !/^[a-zA-Z_]\w*$/.test(item.name)) fail('invalid');
      if (ctx.defines?.has(name)) fail('collision',name);
      if (ctx.defines?.has(item.name)) fail('ambiguous',item.name);
      if (!item.file_local && ctx.items.some(other=>other.key!==key && !other.file_local && other.name===item.name)) fail('incomplete');
      await this.check_unindexed(ctx,item,name);
      const sources=[item,...item.uses],affected=new Set(sources.map(row=>row.uri));
      const targets=new Set(sources.map(point)),statics=independent_statics(ctx,sources,name);
      const newPattern=new RegExp('\\b'+name+'\\b'),oldPattern=new RegExp('\\b'+item.name+'\\b'),relevant=[],destinations=[];
      let generated;
      const docs=await this.files(ctx,affected,snapshot=>{
        const {text,file}=snapshot;
        if (!generated && (text.includes('##') || text.includes('%:%:')) && /##|%:%:/.test(spelled_source(text))) generated=file.path;
        if (statics.size && /^\s*(?:#|%:|\?\?=)\s*include(?:_next)?\s+[A-Za-z_(\\]/m.test(spelled_source(text))) statics.clear();
        if (newPattern.test(text)) destinations.push(snapshot);
        if (oldPattern.test(text)) relevant.push(snapshot);
      });
      for (const snapshot of destinations) check_destination(snapshot,name,targets,statics);
      const expected=this.expected(item,name,docs);
      const {uri,range}=expected.get(point(item));
      const proposed=await this.api.commands.executeCommand('vscode.executeDocumentRenameProvider',uri,range.start,name);
      const semantic=this.check_provider(proposed,expected);
      // Language services typically index only the active preprocessing configuration. If a
      // spelling appears in an inactive region or directive, the reviewed edit may be partial.
      for (const {file,text} of relevant) {
        const clean=spelled_source(text);
        if (/#/.test(clean)) {
          const {tokens}=tokenize(text),active=new Set(tokens.filter(t=>t.value===item.name).map(t=>t.start));
          const mentions=clean.matchAll(new RegExp('\\b'+item.name+'\\b','g'));
          if ([...mentions].some(match=>!active.has(match.index))) fail('ambiguous',file.path);
        }
      }
      if (!semantic) {
        if (generated) fail('ambiguous',generated);
        const independent=new Set();
        for (const alt of ctx.items) {
          if (alt.key===key || alt.name!==item.name || !(alt.file_local || item.file_local) || alt.uri===item.uri) continue;
          for (const row of [alt,...alt.uses]) independent.add(point(row));
        }
        for (const snapshot of relevant) coverage(snapshot,item,expected,independent);
      }
      this.snapshot(revision,key);
      if (generation!==this.generation || [...docs.values()].some(({doc,version})=>doc.isClosed || doc.version!==version)) fail('stale');
      const ticket=randomUUID(),mode=semantic?'provider':'index',edits=[],counts=new Map();
      for (const {path,line,column} of expected.values()) {
        edits.push({path,line,column});counts.set(path,(counts.get(path) || 0)+1);
      }
      this.pending={revision,key,name,affected,expected,ticket,docs};
      return {ok:true,ticket,mode,oldName:item.name,name,count:edits.length,edits,files:[...counts].map(([path,count])=>({path,count}))};
    } catch (error) {return this.error(error);}
  }
  async apply({revision,key,ticket}) {
    const workspace=this.api.workspace,plan=this.pending;
    if (editing.has(workspace)) return this.error({renameCode:'busy'});
    if (!plan || plan.ticket!==ticket || plan.revision!==revision || plan.key!==key) return this.error({renameCode:'stale'});
    this.cancel();const generation=this.generation;editing.add(workspace);
    try {
      const {ctx,item}=this.snapshot(revision,key);
      await this.check_unindexed(ctx,item,plan.name);
      const fresh=await this.files(ctx,plan.affected);
      this.snapshot(revision,key);
      if (this.generation!==generation) fail('stale');
      for (const [uri,{doc,version}] of plan.docs) {
        if (doc!==fresh.get(uri)?.doc || doc.isClosed || doc.version!==version) fail('stale');
      }
      const edit=new this.api.WorkspaceEdit();
      for (const {uri,range,newText} of plan.expected.values()) edit.replace(uri,range,newText);
      if (!await workspace.applyEdit(edit)) fail('failed');
      return {ok:true,name:plan.name,count:plan.expected.size};
    } catch (error) {return this.error(error);}
    finally {editing.delete(workspace);}
  }
}

module.exports={studio_object_rename};
