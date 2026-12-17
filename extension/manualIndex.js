'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {parentPort, workerData} = require('node:worker_threads');

const {resolveBookmark}=require('./manualBookmarks');
const {manualDirectory}=require('./manualMarkdownLinks');
const {lookupQuery,nearbySymbols}=require('./manualQuery');
const {rstLabel,tablesFor,tablePage,pipeStart,pipeRow}=require('./manualTables');

const allocators=['k_heap_alloc','k_mem_slab_alloc','k_malloc'];
const allocationWords=['分配内存','内存堆','固定块内存池','memory_management/index',...allocators];
const aliases = new Map(Object.entries({
  互斥锁:['mutex','互斥量'], 互斥量:['mutex','互斥锁'], mutex:['互斥量','互斥锁'],
  超时:['timeout','timed out'], 信号量:['semaphore','k_sem'], 消息队列:['message queue','k_msgq'],
  工作队列:['workqueue','work queue','k_work'], 定时器:['timer'], 中断:['interrupt','irq','isr'],
  线程:['thread'], 优先级:['priority','priorities'], 线程优先级:['thread priority','thread priorities','k_thread_priority'],
  调度:['scheduling','scheduler'], 设备树:['devicetree','device tree'], 串口:['uart'],
  蓝牙:['bluetooth','bt_'], 调试:['debug'], 构建:['build'], 内存:['memory'],
  内存分配:['memory allocation','allocate memory','memory heap','memory slab',...allocationWords],
  memory:['内存',...allocators], allocation:['内存分配','allocate memory','memory heap','memory slab',...allocationWords]
}));

// Split only fully recognized expressions. Partial input, names and unknown
// words keep their literal semantics (e.g. 互斥锁定 is not 互斥锁 + a suffix).
const subjects=[...aliases.keys()].filter(word=>/^\p{Script=Han}/u.test(word));
const expressionWords=new RegExp([...subjects,'如何','怎么','分配内存','动态内存分配','返回值','返回码']
  .sort((a,b)=>b.length-a.length).join('|'),'g');
function splitExpression(text) {
  const words=text.match(expressionWords);
  if (!words || words.join('')!==text) return text;
  if (words.length>1 && ['如何','怎么'].includes(words[0])) words.shift();
  return words.map(word=>word==='分配内存' || word==='动态内存分配' ? '内存分配' : word).join(' ');
}

function searchIntent(query,symbols) {
  const input=query.replace(/\b([a-z_]\w*)\(\s*\)(?=\s|$|\p{Script=Han})/gu,'$1')
    .replace(/\p{Script=Han}+/gu,text=>' '+splitExpression(text)+' ').trim()
    .replace(/^(?:如何|怎么)\s+(?=分配内存|内存分配)/,'')
    .replace(/^(?:how to )?allocate memory\??$/,'memory allocation')
    .replace(/^(内存分配)\s*[?？]$/,'$1');
  let terms=input.split(/\s+/).filter(Boolean).slice(0,12);
  let focusReturns=false;
  const field=/^(?:返回值|返回码|returns?|retval)$/;
  if (terms.some(word=>field.test(word)) &&
      terms.some(word=>!field.test(word) && (symbols.has(word) || /^[a-z_]\w*_\w+$/.test(word)))) {
    focusReturns=true;
    terms=terms.filter((word,i)=>!field.test(word) && !(terms[i-1]==='return' && /^(?:values?|codes?)$/.test(word)));
  }
  // An explicit negative errno has precedence over ordinary words starting
  // with E. Only a documented return code on the candidate confirms the match.
  const errno=terms.find(word=>/^-e[a-z][a-z0-9_]+$/.test(word)) ??
    terms.find(word=>/^e[a-z][a-z0-9_]+$/.test(word));
  const code=errno && '-'+errno.replace(/^-/,'').toUpperCase();
  const options=terms.filter(word=>/^config_\w+$/.test(word));
  return {terms,focusReturns,code,options};
}

// Shared entry points for equivalent subject names. Promote only the first
// heading of a matching kernel chapter and public declarations actually
// present in this SDK. Ordinary references keep their previous order.
const topics=[
  {names:['mutex','互斥锁','互斥量'],chapters:['mutexes'],apis:['k_mutex_lock','k_mutex_unlock']},
  {names:['semaphore','信号量'],chapters:['semaphores'],apis:['k_sem_take','k_sem_give']},
  {names:['message queue','消息队列'],chapters:['message_queues'],apis:['k_msgq_put','k_msgq_get']},
  {names:['workqueue','work queue','工作队列'],chapters:['workqueue'],apis:['k_work_submit']},
  {names:['timer','定时器'],chapters:['timers'],apis:['k_timer_start','k_timer_stop']},
  {names:['memory allocation','内存分配'],chapters:['memory_management/index','memory_management/heap','memory_management/slabs'],apis:allocators}
];
const lookupSubjects=new Set([...aliases.keys(),...topics.flatMap(topic=>topic.names)]);
function topicPriority(row,topic,sources,id) {
  if (row.kind==='api' && topic.apis.includes(row.name)) return 3;
  if (row.kind!=='doc' || !row.file.startsWith('doc/kernel/')) return;
  const source=sources.get(row.file);
  if (id!==source.start+source.firstHeading) return;
  const stem=row.file.replace(/(?:\.(?:en|zh(?:-cn)?))?\.(?:md|rst)$/i,'');
  const chapter=topic.chapters.findIndex(path=>stem.endsWith('/'+path));
  if (chapter>=0) return chapter===0 ? 1 : 2;
}

function hasDependencies(row,options) {
  return row.dependencies && options.every(option=>row.dependencies.some(dep=>dep.name.toLowerCase()===option));
}

function returnSnippet({code,reason}) {
  return reason ? code+' '+reason.replace(/[@\\](a|p|c)\s+(?=\w)/g,'') : code;
}

// Match each term independently. An example may contain just the C symbol
// even when its surrounding chapter also contains the original Chinese text.
function matchingWord(term,text,name='',start=0) {
  if (text.includes(term,start) || name.includes(term)) return term;
  return aliases.get(term)?.find(word=>text.includes(word,start) || name.includes(word));
}

function matchingWords(terms,text,name,start) {
  let words=terms;
  for (let i=0;i<terms.length;i++) {
    const word=matchingWord(terms[i],text,name,start);
    if (!word) return;
    if (word===terms[i]) continue;
    if (words===terms) words=terms.slice();
    words[i]=word;
  }
  return words;
}

function parseGuide(file, text, emit, markdown = file.endsWith('.md')) {
  const fallback=path.basename(file,path.extname(file));
  if (markdown) return require('./manualMarkdown').indexMarkdown(text,fallback,emit,previewLimit);

  const lines = text.split(/\r?\n/);
  const levels = new Map();
  let labels;
  let title = fallback, start = 0, depth = 0;
  function flush(end) {
    if (end <= start) return;
    const body = lines.slice(start, end).join('\n');
    if (!body.trim() || (!start && !body.replace(/^\s*\.\. _.*:\s*$/gm, '').trim())) return;
    emit({title, body, line:start + 1, depth, heading:levels.size>0,labels});
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\S/.test(line) || !/^([=~^*#"+_-])\1{2,}\s*$/.test(lines[i+1] || '')) continue;
    flush(i);
    // RST assigns levels in order of first use of each underline style.
    const style=lines[i+1][0];
    if (!levels.has(style)) levels.set(style,levels.size);
    // A Sphinx label immediately before a heading belongs to the new
    // section, even though the indexed source lines precede it.
    labels=undefined;
    for (let j=i-1;j>=0;j--) {
      if (!lines[j].trim()) continue;
      const label=/^\.\.[ \t]+_([\w.+:/-]{1,256}):[ \t]*$/.exec(lines[j]);
      if (!label) break;
      (labels ??= []).push(label[1].toLowerCase());
    }
    depth=levels.get(style);
    title = line.trim();
    start = i;
  }
  flush(lines.length);
}

// Only balanced Doxygen blocks in this header establish a group. Offsets
// stay relative to the file when a save shifts all the following global IDs.
function headerGroups() {
  const groups=new Map(), stack=[];
  let pending;
  function directive(comment) {
    const start=comment.match(/[@\\](?:defgroup|addtogroup|weakgroup)\s+([\w.-]+)([^\r\n@\\]*)/);
    if (start) pending={id:start[1],title:start[2].trim().slice(0,100),indices:[]};
    const markers=comment.match(/[@\\][{}]/g);
    for (const marker of markers || []) {
      if (marker[1]==='{') stack.push(pending);
      else {
        const block=stack.pop();
        if (block?.indices.length) {
          const group=groups.get(block.id);
          if (!group) groups.set(block.id,block);
          else for (const index of block.indices) group.indices.push(index);
        }
      }
      pending=undefined;
    }
    if (!start) pending=undefined;
  }
  return {groups,directive,record(index) {
    if (index!==undefined) stack.at(-1)?.indices.push(index);
  }};
}

// Keep Doxygen tag locations in the original header coordinates. The
// normalized preview strips indentation, leading stars and blank lines.
function documentedTags(raw,line,column,owner,retainLabels) {
  const errors=new Map();
  let block,active,isr,dependencies,links,params,values;
  for (const source of raw.split(/\r?\n/)) {
    const text=source.replace(/^\s*\*?\s*/,'');
    if (block) {
      if (block.test(text)) block=undefined;
    } else if (/^[@\\](code|verbatim)\b/.test(text) || /^(~~~|```)/.test(text)) {
      active=undefined;
      block=text.startsWith('```') ? /^```/ : text.startsWith('~~~') ? /^~~~/ :
        text.includes('verbatim') ? /^[@\\]endverbatim\b/ : /^[@\\]endcode\b/;
    } else {
      // Keep a single source anchor per owner and target. Inline code and
      // escaped commands are examples, not Doxygen cross-references.
      const commands=source.matchAll(/\x60+[^\x60]*\x60+|(?<![\w@\\])[@\\](?:see|sa|ref)\s+([A-Za-z_]\w*)\b(?!::)/g);
      for (const token of commands) {
        const name=token[1];
        if (!name || name===owner || name.length>120 || links?.has(name)) continue;
        links??=new Map();
        const start=token.index+token[0].length-name.length;
        links.set(name,{name,line,column:column+start,snippet:excerpt(text,start-(source.length-text.length)).replace(/^[@\\](?:retval|returns?)\s+\S+\s+/,'')});
      }
    }
    if (!block && /^[@\\]/.test(text)) {
      // Only standalone tags are evidence. An example or a mention in
      // prose says nothing about the documented call context.
      if (!isr && /^[@\\]isr_ok\s*$/.test(text)) {
        const marker=text.trimEnd();
        isr={marker,line,column:column+source.indexOf(marker)};
      }
      // A plain @kconfig reference is not a documented dependency. Keep
      // each identifier's original position in a multi-option annotation.
      if (/^[@\\]kconfig_dep\{\s*CONFIG_\w+(?:\s*,\s*CONFIG_\w+)*\s*\}\s*$/.test(text)) {
        dependencies??=new Map();
        for (const token of source.matchAll(/\bCONFIG_\w+\b/g)) {
          const name=token[0];
          if (name.length<=120 && !dependencies.has(name)) dependencies.set(name,{name,line,column:column+token.index});
        }
      }
      // Parameter names and explicit return labels are useful even if this
      // contract has no translation. Ignore prose and fenced examples.
      if (retainLabels) {
        const param=text.match(/^[@\\]param(?:\s*(\[(?:in|out|in\s*,\s*out)\]))?\s+([A-Za-z_]\w*)\b/i);
        if (param) (params??=new Map()).set(param[2],param[1]);
      }
      const label=text.match(/^[@\\](?:retval|returns?)\s+(-E[A-Z][A-Z0-9_]+|-?\d+|NULL|true|false)(?=\s|$)/)?.[1];
      if (retainLabels && label) (values??=new Set()).add(label);
      const code=label?.startsWith('-E') ? label : undefined;
      active=undefined;
      if (code && !errors.has(code)) {
        const start=source.indexOf(code);
        active={code,line,column:column+start,reason:source.slice(start+code.length).trim().slice(0,220)};
        errors.set(code,active);
      }
    } else if (active && text && active.reason.length<220) {
      active.reason=(active.reason+' '+text.trim()).trim().slice(0,220);
    } else if (!text) active=undefined;
    line++;
    column=0;
  }
  return {links,params,values,errors:errors.size ? errors : undefined,isr,
    dependencies:dependencies?.size ? [...dependencies.values()] : undefined};
}

// Lexical references in a documented prototype, never inferred aliases.
// Keep offsets in the original signature, including line breaks and tabs.
function signatureTypes(signature,owner,column) {
  if (signature.startsWith('#') || !signature.includes('(')) return;
  const types=[];
  for (const token of signature.matchAll(/\b(?:struct|enum|union)\s+([A-Za-z_]\w*)\b|\b([A-Za-z_]\w*_t)\b/g)) {
    const name=token[1] || token[2];
    if (name===owner || name.length>120 || types.some(type=>type.name===name)) continue;
    const offset=token.index+token[0].length-name.length;
    const prefix=signature.slice(0,offset);
    const lines=prefix.split('\n');
    types.push({name,key:name.toLowerCase(),tag:token[1] && token[0].split(/\s/)[0],offset,delta:lines.length-1,
      column:lines.at(-1).length+(lines.length===1 ? column : 0)});
  }
  return types.length ? types : undefined;
}

// Documentation anchors only. Type resolution and definition lookup remain
// with the C/C++ providers. Never treat a function call as an API declaration.
function parseHeader(text, emit, editions) {
  let offset = 0, line = 1, lineStart = 0;
  const scope=headerGroups();
  for (const match of text.matchAll(/\/\*\*([\s\S]*?)\*\//g)) {
    // The group opener may also document the first declaration.
    scope.directive(match[1]);
    const after = match.index + match[0].length;
    const tail = text.slice(after, after + 800);
    const declaration = tail.match(/^\s*(#\s*define\s+[A-Za-z_]\w*[^\n]*|[^#;{}\/]*?[;{])/);
    if (!declaration) continue;
    const signature = declaration[1].trim();
    // In a callback typedef the name is inside (*name). Treating the
    // return type as a function would turn every "int" in a guide into a link.
    const callback = signature.match(/^typedef\s+[\w\s*]+?\(\s*\*\s*(\w+)\s*\)\s*\(/)?.[1];
    const name = callback || signature.match(/^#\s*define\s+(\w+)/)?.[1] ||
      signature.match(/^(?:struct|enum|union)\s+(\w+)\s*\{/)?.[1] ||
      signature.match(/^(?!typedef\b)[a-zA-Z_][\w\s*]*?[\s*]([A-Za-z_]\w*)\s*\((?!\s*\*)/)?.[1];
    if (!name || name === '__attribute__') continue;
    const position = after + tail.search(/\S/);
    let tags;
    if (/[@\\](?:param|retval|returns?|isr_ok|kconfig_dep|see|sa|ref)\b/.test(match[1])) {
      while (offset < match.index) if (text[offset++] === '\n') {line++;lineStart=offset;}
      tags=documentedTags(match[1],line,match.index+3-lineStart,name,!!editions);
    }
    while (offset < position) if (text[offset++] === '\n') {line++;lineStart=offset;}
    // Remove indentation per line. A leading \s* also consumes the LF
    // following a CR and merges adjacent Doxygen fields on Windows.
    const comment = match[1].replace(/\r\n?/g, '\n').replace(/^[ \t]*\* ?/gm, '').replace(/@brief\s+/, '').trim();
    const types=signatureTypes(signature,name,position-lineStart);
    const prototype=signature.replace(/\s*\{$/, '');
    const localized = editions?.api(name, comment, tags, prototype);
    scope.record(emit({title:name,line,...tags,types,signatureLength:prototype.length,
      body:prototype+'\n\n'+(localized?.text ?? comment),edition:localized?.edition,version:localized?.version}));
  }
  return scope.groups;
}

const normalize = value => value.trim().toLowerCase().replace(/\(\s*\)$/, '').replace(/\s+/g, ' ');

function settingPattern(term) {
  return /^config_\w+$/.test(term) ? new RegExp('\\b'+term+'\\b') : undefined;
}

function matchPattern(term,exact) {
  const pattern=exact ? '\\b'+term+'\\b' : term.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
  return new RegExp(pattern,'gi');
}

const previewLimit=3400;
// An explicit request may load one long Markdown or RST section, never a whole
// result page of them. Larger sections remain available in the source editor.
const sectionLimit=64*1024;

// RST compares indentation at tab stops, while editor positions count
// source characters. Keep the two measures separate for copy and reveal.
function rstIndent(line,limit=Infinity) {
  let width=0,length=0;
  while (width<limit) {
    if (line[length]===' ') width++;
    else if (line[length]==='\t') width+=8-width%8;
    else break;
    length++;
  }
  return {width,length};
}

// The common space-only case needs just one prefix length. Store overrides
// only for lines with a different raw prefix or a tab split by dedenting.
function rstMargins(lines,first,last,indent) {
  let prefixes,padding;
  for (let i=first;i<last;i++) {
    const text=lines[i][0];
    const {width,length}=rstIndent(text,indent);
    if (width<indent && length<text.length) return;
    if (length!==indent) (prefixes ??= [])[i-first]=length;
    if (width>indent) (padding ??= [])[i-first]=width-indent;
  }
  return {indent,prefixes,padding};
}

// Keep source positions in the section, including indentation under list
// items, tabs and admonitions. Only presentation options with no effect on
// the copied source are safe to omit from a code card.
function rstExamples(text) {
  const examples=[];
  if (!/\.\.[ \t]+(?:code-block|code|sourcecode)::/i.test(text)) return examples;
  const lines=[...text.matchAll(/^.*$/gm)];
  for (let i=0;i<lines.length;i++) {
    const line=lines[i][0];
    const directive=/^([ \t]*)\.\.[ \t]+(?:code-block|code|sourcecode)::[ \t]+([\w.+-]+)[ \t]*$/i.exec(line);
    const comment=!directive && /^([ \t]*)\.\.(?:$|[ \t]+(?![ \t]|[\w-]+::|_|\[|\|))/.exec(line);
    if (!directive && !comment) continue;
    const base=rstIndent(line).width;
    // Consume the whole region, even for an unsupported option or a literal
    // example of RST syntax. Never promote its contents to another example.
    let next=i+1;
    while (next<lines.length && (!lines[next][0].trim() || rstIndent(lines[next][0]).width>base)) next++;
    const start=lines[i].index, end=lines[next]?.index ?? text.length;
    let first=i+1;
    i=next-1;
    if (!directive) continue;
    let caption;
    while (first<next) {
      const option=/^[ \t]+:(caption|linenos|lineno-start|emphasize-lines|name|class):[ \t]*(.*)$/i.exec(lines[first][0]);
      if (!option) break;
      if (option[1].toLowerCase()==='caption') caption=option[2].trim();
      first++;
    }
    if (first>=next || lines[first][0].trim()) continue;
    while (first<next && !lines[first][0].trim()) first++;
    if (first===next) continue;
    let last=next;
    while (last>first && !lines[last-1][0].trim()) last--;
    const from=lines[first].index,to=lines[last-1].index+lines[last-1][0].length;
    if (to-from>previewLimit || end-start>previewLimit*2) continue;
    const margins=rstMargins(lines,first,last,rstIndent(lines[first][0]).width);
    if (margins) examples.push({start,end,from,to,first,...margins,language:directive[2],caption});
  }
  return examples;
}

function exampleOffset(code,terms,pattern) {
  if (pattern) return code.search(pattern);
  if (!terms.length) return 0;
  const lower=code.toLowerCase();
  const words=matchingWords(terms,lower);
  if (!words) return -1;
  if (words.length===1) return lower.indexOf(words[0]);
  // Use the phrase if present, otherwise the first query word, as in preview().
  const phrase=lower.indexOf(words.join(' '));
  return phrase<0 ? lower.indexOf(words[0]) : phrase;
}

function lineAt(body,offset,firstLine) {
  if (offset<=0) return firstLine;
  for (let pos=body.indexOf('\n');pos>=0 && pos<offset;pos=body.indexOf('\n',pos+1)) firstLine++;
  return firstLine;
}

// Match and jump on original columns. Copy only the code after removing the
// RST directive or Markdown list indentation, including short blank lines.
function blockPreview(body,{language,indent,prefixes,padding,caption},offset) {
  let active=offset,start=0;
  const code=body.split('\n').map((text,i)=>{
    const prefix=Math.min(text.length,prefixes?.[i] ?? indent);
    const spaces=padding?.[i] ?? 0;
    if (offset>=start) active+=spaces-prefix;
    start+=text.length+1;
    return ' '.repeat(spaces)+text.slice(prefix);
  }).join('\n');
  return {start:0,end:body.length,language,active,code,...(caption && {caption})};
}

function codeExamples(blocks,text,begin,offset,rst) {
  const examples=[];
  for (const block of blocks) {
    if (block.start<begin) continue;
    // RST boundaries include the trailing blank lines. A table page
    // can end at the last code character, before those separators.
    if ((rst ? block.to : block.end)>begin+text.length) break;
    const start=block.start-begin,end=Math.min(block.end-begin,text.length);
    const from=block.from-begin,to=block.to-begin;
    const inside=offset>=start && offset<end;
    // Preserve a match on the directive or the closing fence itself.
    if (inside && (offset<from || offset>=to)) continue;
    const example=blockPreview(text.slice(from,to),block,inside ? offset-from : undefined);
    examples.push({...example,start,end,from});
  }
  return examples;
}

// A clipped excerpt may start inside a literal example. Check indented
// file references and images once against the original section.
function rstMarkupLines(body) {
  const offsets=new Set();
  let literal;
  for (const {0:line,index} of body.matchAll(/^.*$/gm)) {
    if (!line.trim()) continue;
    const {width,length}=rstIndent(line);
    if (literal!==undefined && width>literal) continue;
    literal=undefined;
    const text=line.slice(length);
    if (/^\.\.[ \t]+(?:image|figure|doxygengroup)::[ \t]+\S/i.test(text)) offsets.add(index);
    else if (/^\.\.\s+(?:tabs?|csv-table|rst:role)::/.test(text)) continue;
    else if (/^\.\.(?:$|[ \t])/.test(text) && !/^\.\.\s+\[[#\w.-]+\]\s+/.test(text)) literal=width;
    else {
      if (text.includes(':zephyr_file:')) offsets.add(index);
      if (/::[ \t]*$/.test(text)) literal=width;
    }
  }
  return offsets;
}

// Build only reader-owned elements. Offsets refer to the untouched RST
// excerpt, including role prefixes, indentation and heading underlines.
const contentsLimit=128;
function rstWindow(body,preview,begin,examples,tables,page,resolve,isMarkup) {
  const tokens=[], images=[], links=[];
  const open=tag=>tokens.push({tag,nesting:1});
  const close=tag=>tokens.push({tag,nesting:-1});
  const text=(offset,end)=>{
    if (end>offset) tokens.push({text:preview.slice(offset,end),offset});
  };
  function inline(offset,end,source=preview.slice(offset,end),context=false) {
    const emit=(from,to,tag)=>{
      if (to<=from) return;
      const token={text:source.slice(from-offset,to-offset)};
      if (tag) token.tag=tag;
      if (!context) token.offset=from;
      tokens.push(token);
    };
    const markup=/:([\w:.-]+):\x60([^\x60\n]+(?:\n[ \t]*<[^<>\x60\n]+>)?)\x60|\x60\x60([^\x60\n]+)\x60\x60|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^*\s\n][^*\n]*)\*(?!\w)/g;
    let at=offset;
    for (const match of source.matchAll(markup)) {
      const [full,role,value,literal,strong,emphasis]=match;
      const start=offset+match.index;
      if (source[match.index-1]==='\\') continue;
      emit(at,start);
      const content=value ?? literal ?? strong ?? emphasis;
      const from=start+(role ? role.length+3 : emphasis ? 1 : 2);
      const link=role==='ref' || role==='doc' ? resolve(role,content) : undefined;
      const file=role==='zephyr_file' ? require('./manualMarkdownLinks').zephyrFile(content) : undefined;
      if (file) {
        tokens.push({tag:'a',nesting:1,index:links.push(file.href)-1,target:file.target,folder:file.folder});
        emit(from,from+file.caption.length);
        close('a');
      } else if (link) {
        const {chapter,caption}=link;
        tokens.push({tag:'a',nesting:1,chapter});
        if (caption) emit(from,from+caption.length);
        else tokens.push({text:chapter.title});
        close('a');
      } else if (strong || emphasis || role==='dfn') {
        const tag=strong ? 'strong' : 'em';
        open(tag);
        emit(from,from+content.length);
        close(tag);
      } else emit(from,from+content.length,'code');
      at=start+full.length;
    }
    emit(at,end);
  }

  // A wrapped reference can span several grid lines. Parse its joined
  // label once, then map each visible fragment back to its source column.
  function gridContent(parts,repeat,escaped=false) {
    if (!repeat && parts.length===1) {
      const {start,end}=parts[0];
      if (!preview.slice(start-begin,end-begin).endsWith('|br|')) return inline(start-begin,end-begin);
    }
    let source='';
    const spans=[];
    function flush() {
      if (!source) return;
      // A repeated heading is outside this preview. Parse the intact label
      // with the same chapter resolver, but never mark it as a source hit.
      if (repeat) {
        inline(0,source.length,source,true);
        source='';
        return;
      }
      const start=tokens.length;
      inline(0,source.length,source);
      let i=0;
      for (const token of tokens.splice(start)) {
        if (token.offset===undefined) {tokens.push(token);continue;}
        const stop=token.offset+token.text.length;
        let at=token.offset;
        while (at<stop) {
          while (spans[i].end<=at) i++;
          const span=spans[i];
          if (at<span.start) {
            tokens.push({text:' '});
            at++;
          } else {
            const end=Math.min(span.end,stop);
            tokens.push({...token,offset:span.offset+at-span.start,text:source.slice(at,end)});
            at=end;
          }
        }
      }
      spans.length=0;
      source='';
    }
    let last;
    for (const part of parts) {
      const offset=part.start-begin;
      const raw=body.slice(part.start,part.end);
      const value=raw.replace(/(?:^|\s+)\|br\|$/,'');
      if (!escaped && last!==undefined && (part.line>last+1 || /^[-*+]\s/.test(value))) {
        flush();
        tokens.push({tag:'br'});
      }
      if (value) {
        if (source && !escaped) source+=' ';
        if (!repeat) spans.push({start:source.length,end:source.length+value.length,offset});
        source+=value;
      }
      if (value!==raw) {
        flush();
        tokens.push({tag:'br'});
      }
      last=part.line;
    }
    flush();
  }

  const lines=[...preview.matchAll(/^.*$/gm)];
  const blocks=new Map(examples.map(sample=>[sample.start,sample.end]));
  const visible=new Map();
  if (page) visible.set(0,page);
  else for (const table of tables) {
    if (table.from>=begin && table.to<=begin+preview.length)
      visible.set(table.from-begin,{table,first:table.head,last:table.rows.length,end:table.to});
  }
  function renderTable({table,first,last}) {
    const {rows,head,headers,caption,captionEnd,widths}=table;
    function paragraphs(start,end) {
      const content=preview.slice(start,end);
      if (!content.trim()) return;
      let at=start;
      for (const gap of content.matchAll(/\n[ \t]*\n(?:[ \t]*\n)*/g)) {
        if (start+gap.index>at) {
          open('p');
          inline(at,start+gap.index);
          close('p');
        }
        at=start+gap.index+gap[0].length;
      }
      if (at===start) inline(start,end);
      else if (at<end) {
        open('p');
        inline(at,end);
        close('p');
      }
    }
    function renderRow(at,tag,repeat=false) {
      const row=rows[at];
      open('tr');
      for (const [index,cell] of row.cells.entries()) {
        // Clip the span at the page boundary. Repeat its label on the next
        // page as context, without assigning it another source position.
        if (!cell || (table.fields && cell.at!==at)) continue;
        const group=cell.group;
        const carried=group && rows[at-1]?.cells[0]===cell;
        if (carried && at!==first) continue;
        open(tag);
        if (table.fields) {
          const token=tokens.at(-1);
          token.column=index;
          if (cell.span>1) token.colSpan=cell.span;
          if (cell.height>1) token.rowSpan=cell.height;
        }
        if (group) {
          let end=at+1;
          while (end<last && rows[end].cells[0]===cell) end++;
          if (end>at+1) tokens.at(-1).rowSpan=end-at;
        }
        if (widths && (tag==='th' || (!head && row===rows[first]))) tokens.at(-1).columnWidth=widths[index];
        if (cell.parts) gridContent(cell.parts,repeat || carried,cell.escaped);
        else if (repeat && !cell.blocks && !cell.items) {
          const source=body.slice(cell.start,cell.end);
          inline(0,source.length,source,true);
        } else if (repeat) tokens.push({text:headers[index]});
        else if (cell.blocks) {
          let at=cell.start-begin;
          for (const block of cell.blocks) {
            const start=block.start-begin;
            paragraphs(at,start);
            at=block.end-begin;
            if (blocks.has(start)) tokens.push({tag:'pre',start});
            else {
              // Unsupported options and hits in the directive stay literal.
              open('pre');
              text(start,at);
              close('pre');
            }
          }
          paragraphs(at,cell.end-begin);
        } else if (cell.items) {
          inline(cell.start-begin,cell.items[0].at-begin);
          open('ul');
          for (const [i,item] of cell.items.entries()) {
            open('li');
            inline(item.start-begin,(cell.items[i+1]?.at ?? cell.end)-begin);
            close('li');
          }
          close('ul');
        } else paragraphs(cell.start-begin,cell.end-begin);
        close(tag);
      }
      close('tr');
    }
    open('table');
    if (table.fields) tokens.at(-1).fieldColumns=headers.length;
    if (table.simple && head) tokens.at(-1).simple=true;
    if (caption<captionEnd && caption>=begin) {
      open('caption');
      inline(caption-begin,captionEnd-begin);
      close('caption');
    }
    if (head) {
      open('thead');
      renderRow(0,'th',first>head);
      close('thead');
    }
    open('tbody');
    for (let at=first;at<last;at++) renderRow(at,'td');
    close('tbody');
    close('table');
  }
  let i=0;
  if (!begin && /^[^\n]+\n([=~^*#"+_-])\1{2,}[ \t]*(?:\n|$)/.test(preview)) {
    open('h2');
    inline(0,lines[0][0].length);
    close('h2');
    i=2;
  }
  const bullet=/^[-+*][ \t]+/;
  // Only descend from a known list item. A clipped excerpt, directive or
  // literal block can contain identical indented bullets as raw examples.
  function sublist(first,minIndent,depth=0) {
    if (depth>=8 || first>=lines.length) return false;
    const indent=rstIndent(lines[first][0]).width;
    if (indent<minIndent) return false;
    let opened=false;
    while (first<lines.length) {
      const {0:line,index}=lines[first],{width,length}=rstIndent(line);
      const prefix=bullet.exec(line.slice(length))?.[0];
      if (!prefix || width!==indent || blocks.has(index)) break;
      if (!opened) open('ul');
      opened=true;
      const content=length+prefix.length;
      const continuation=rstIndent(line.slice(0,length)+' '+prefix.slice(1)).width;
      i=first+1;
      while (i<lines.length && lines[i][0].trim() && !blocks.has(lines[i].index) &&
          rstIndent(lines[i][0]).width===continuation && !bullet.test(lines[i][0].trimStart())) i++;
      const last=lines[i-1];
      open('li');
      inline(index+content,last.index+last[0].length);
      first=nextParagraph(i);
      if (!/::\s*$/.test(last[0]) && sublist(first,continuation,depth+1)) first=nextParagraph(i);
      close('li');
    }
    if (opened) close('ul');
    return opened;
  }
  function nextParagraph(at) {
    while (at<lines.length && !lines[at][0].trim()) at++;
    return at;
  }
  // The body may start on the directive line. Never dedent the source
  // string itself. Links, marks and copyable code use its original offsets.
  function renderNotice([prefix,label]) {
    const kind=label.toLowerCase(),line=lines[i],start=line.index;
    const bodyStart=start+prefix.length;
    const titled=kind==='admonition';
    tokens.push({tag:'blockquote',nesting:1,notice:kind});
    open('strong');
    if (titled) inline(bodyStart,start+line[0].length);
    else {
      const at=start+line[0].indexOf(label);
      text(at,at+label.length);
    }
    close('strong');
    i++;
    let sameLine=!titled && line[0].slice(prefix.length).trim();
    let list=false,literal=false;
    const indented=at=>at<lines.length && /^[ \t]/.test(lines[at][0]) && lines[at][0].trim();
    while (true) {
      let from=bodyStart,raw=false,item;
      if (!sameLine) {
        while (i<lines.length && !lines[i][0].trim()) i++;
        if (!indented(i)) break;
        const start=lines[i].index;
        if (blocks.has(start)) {
          if (list) {close('ul');list=false;}
          tokens.push({tag:'pre',start});
          while (i<lines.length && lines[i].index<blocks.get(start)) i++;
          literal=false;
          continue;
        }
        const value=lines[i++][0],content=value.trimStart();
        raw=literal || content.startsWith('.. ');
        item=!raw && bullet.exec(content);
        from=item ? start+value.length-content.length+item[0].length : start;
      }
      if (list && !item) close('ul');
      if (!list && item) open('ul');
      list=!!item;
      while (indented(i) && !blocks.has(lines[i].index) &&
        (raw || !bullet.test(lines[i][0].trimStart()))) i++;
      const last=lines[i-1],tag=raw?'pre':list?'li':'p';
      open(tag);
      (raw?text:inline)(from,last.index+last[0].length);
      close(tag);
      literal=!raw && /::\s*$/.test(last[0]);
      sameLine=false;
    }
    if (list) close('ul');
    close('blockquote');
  }
  // Keep authored paths and wildcard patterns at their real source offsets.
  // Generated titles and paths have no offset in this document.
  function renderContents() {
    const start=begin+lines[i].index;
    if (start && body[start-1]!=='\n') return false;
    let next=i+1,caption,reverse=false,glob=false;
    while (next<lines.length && lines[next][0].trim()) {
      const line=lines[next];
      const option=/^[ \t]+:(maxdepth|caption|titlesonly|glob|reversed):[ \t]*(.*?)\s*$/i.exec(line[0]);
      if (!option) return false;
      const name=option[1].toLowerCase();
      if (name==='caption' && option[2]) caption={end:line.index+line[0].trimEnd().length,length:option[2].length};
      if (name==='reversed') reverse=true;
      if (name==='glob') glob=true;
      next++;
    }
    const entries=[],included=new Set();
    let indent;
    for (;next<lines.length;next++) {
      const {0:line,index}=lines[next];
      if (!line.trim()) continue;
      if (!/^[ \t]/.test(line)) break;
      const value=line.trim(),at=index+line.length-line.trimStart().length;
      indent??=at-index;
      if (at-index!==indent || value.startsWith('.. ') || entries.length>=contentsLimit) return false;
      // A clipped last line can be a valid *different* chapter name.
      if (begin+index+line.length<body.length && body[begin+index+line.length]!=='\n') return false;
      const pattern=/[*?]/.test(value);
      const link=value==='self' || pattern ? undefined : resolve('doc',value);
      if (link) included.add(link.chapter.file);
      entries.push({value,at,link,pattern:glob && pattern});
    }
    // Do not silently truncate an oversized expansion or repeat an explicit link.
    let size=entries.length;
    for (const entry of entries) {
      if (!entry.pattern) continue;
      const links=resolve('glob',entry.value);
      if (!links) continue;
      const paths=links.filter(link=>!included.has(link.chapter.file));
      if (size+paths.length>contentsLimit) return false;
      for (const path of paths) included.add(path.chapter.file);
      entry.expanded=paths;
      size+=paths.length;
    }
    if (!included.size) return false;
    if (caption) {
      open('strong');
      text(caption.end-caption.length,caption.end);
      close('strong');
    }
    tokens.push({tag:'ul',nesting:1,contents:true});
    for (const {value,at,link,expanded} of reverse ? entries.reverse() : entries) {
      if (expanded?.length) tokens.push({tag:'li',nesting:1,pattern:true});
      else open('li');
      if (link) {
        const {chapter,caption}=link;
        tokens.push({tag:'a',nesting:1,chapter});
        if (caption) text(at,at+caption.length);
        else tokens.push({text:chapter.title});
        open('small');
        text(caption ? at+value.indexOf('<')+1 : at,at+value.length-(caption?1:0));
        close('small');
        close('a');
      } else text(at,at+value.length);
      close('li');
      if (expanded) for (const {chapter,label} of reverse ? expanded.reverse() : expanded) {
        open('li');
        tokens.push({tag:'a',nesting:1,chapter},{text:chapter.title,generated:true});
        open('small');
        tokens.push({text:label,generated:true});
        close('small');
        close('a');
        close('li');
      }
    }
    close('ul');
    i=next;
    return true;
  }
  let list=false;
  while (i<lines.length) {
    const line=lines[i][0],start=lines[i].index;
    if (!line.trim()) {i++;continue;}
    const prefix=bullet.exec(line)?.[0];
    if (list && !prefix) close('ul');
    if (!list && prefix) open('ul');
    list=!!prefix;
    const section=visible.get(start);
    if (section) {
      renderTable(section);
      while (i<lines.length && lines[i].index<section.end-begin) i++;
      continue;
    }
    if (blocks.has(start)) {
      tokens.push({tag:'pre',start});
      while (i<lines.length && lines[i].index<blocks.get(start)) i++;
      continue;
    }
    if (/^\.\.[ \t]+toctree::[ \t]*$/i.test(line) && renderContents()) continue;
    // Only resolve complete standalone directives. Options may name a
    // different project, and an excerpt can start halfway through a line.
    const group=/^\.\.[ \t]+doxygengroup::[ \t]+([\w.-]+)[ \t]*$/i.exec(line);
    if (group && isMarkup(begin+start,line.length) &&
        !/^\n(?:[ \t]*\n)*[ \t]+\S/.test(body.slice(begin+start+line.length))) {
      const id=group[1];
      const apiGroup=resolve('doxygengroup',id);
      tokens.push({tag:'p',nesting:1,groupLabel:true});
      if (apiGroup) tokens.push({tag:'a',nesting:1,apiGroup});
      tokens.push({tag:'code',text:id,offset:start+line.lastIndexOf(id)});
      if (apiGroup) close('a');
      close('p');
      i++;
      continue;
    }
    // The outline supplies navigation. Matches on hidden markup still
    // get the reader's original-source excerpt.
    if (/^\.\.[ \t]+contents::[ \t]*$/i.test(line)) {
      i++;
      while (i<lines.length && /^[ \t]+:[\w-]+:/.test(lines[i][0])) i++;
      continue;
    }
    const picture=/^[ \t]*\.\.[ \t]+(?:image|figure)::[ \t]+(.+?)\s*$/i.exec(line);
    if (picture && isMarkup(begin+start,line.length)) {
      const index=images.push(picture[1])-1;
      const token={tag:'img',index,alt:picture[1].split('/').pop()};
      i++;
      while (i<lines.length) {
        const option=/^[ \t]+:([\w-]+):[ \t]*(.*?)\s*$/.exec(lines[i][0]);
        if (!option) break;
        const [,name,value]=option;
        if (name==='alt' && value) token.alt=value;
        if (name==='align' && /^(left|center|right)$/.test(value)) token.align=value;
        if (name==='width' && /^[1-9]\d{0,3}(?:px|%)?$/.test(value)) token.width=value;
        i++;
      }
      tokens.push(token);
      continue;
    }
    const notice=/^\.\.[ \t]+(note|tip|important|warning|caution|hint|attention|danger|error|admonition)::(?=[ \t]|$)/i.exec(line);
    if (notice && (notice[1].toLowerCase()!=='admonition' || line.slice(notice[0].length).trim())) {
      renderNotice(notice);
      continue;
    }
    // Keep unsupported directives and indented literals as source.
    const literal=/^(?:\.\.\s|\s|\||\+[-=])/.test(line);
    const first=i;
    do {i++;} while (i<lines.length && lines[i][0].trim() && !blocks.has(lines[i].index) &&
      !bullet.test(lines[i][0]) && !/^\.\.\s/.test(lines[i][0]));
    // Definition lists and tab panels can indent an entire paragraph.
    // Keep unsupported directives and literal examples as raw source.
    let raw=literal;
    if (raw && /^(?:\s|\.\.\s+\[)/.test(line)) {
      for (let j=first;j<i;j++) {
        const {0:value,index}=lines[j];
        if (!value.includes(':zephyr_file:')) continue;
        raw=!isMarkup(begin+index,value.length);
        if (raw) break;
      }
    }
    // CSV cells still need their original line breaks and quoting.
    const tag=prefix ? 'li' : raw || /^\s+"/.test(line) ? 'pre' : 'p';
    open(tag);
    const end=lines[i-1].index+lines[i-1][0].length;
    if (raw) text(start,end);
    else inline(start+(prefix?.length ?? 0),end);
    // A blank line in a list item can precede another paragraph aligned
    // with its first word. Keep code, directives and nested lists separate.
    if (prefix) {
      const indent=rstIndent(' '+prefix.slice(1)).width;
      const continuation=line=>rstIndent(line).width===indent && !/^(?:\.\.|[|+*-]\s)/.test(line.trimStart());
      while (i<lines.length && !/::\s*$/.test(lines[i-1][0])) {
        const first=nextParagraph(i);
        if (sublist(first,indent)) continue;
        if (first===lines.length || !continuation(lines[first][0])) break;
        i=first+1;
        while (i<lines.length && lines[i][0].trim() && continuation(lines[i][0])) i++;
        open('p');
        inline(lines[first].index+rstIndent(lines[first][0]).length,lines[i-1].index+lines[i-1][0].length);
        close('p');
      }
    }
    close(tag);
  }
  if (list) close('ul');
  // Derive result text from the same spans as the reading pane. Keep
  // punctuation next to inline spans and separate adjacent block elements.
  let summary='';
  for (const token of tokens) {
    if (token.generated) continue;
    if (token.text) summary+=token.text;
    else if (token.tag!=='strong' && token.tag!=='em' && token.tag!=='a') summary+='\n';
  }
  const result={begin,preview,summary,markdown:{tokens,images,links}};
  if (page && (page.first>page.table.head || page.last<page.table.rows.length)) {
    const {head,rows}=page.table;
    result.tableRows={first:page.first-head+1,last:page.last-head,total:rows.length-head};
  }
  return result;
}

function excerpt(body, found) {
  const start = found > 90 ? found - 65 : 0;
  let text = body.slice(start,start+280);
  if (start) text = '… '+text.replace(/^\S*\s+/,'');
  return text.replace(/^([=~^*#"+_-])\1{2,}\s*$/gm,'')
    .replace(/:[\w:]+:\x60([^\x60]+)\x60/g,'$1')
    .replace(/\s+/g,' ').trim().slice(0,200);
}

// Select the matching Doxygen field before stripping markup. Offsets refer
// to the original declaration and comment, including inline commands.
function apiExcerpt(body,declaration,found) {
  const comment=body.slice(declaration+2);
  const offset=found-declaration-2;
  const fields=/^[ \t]*[@\\](?:param(?:\[[^\]\n]*\])?|retval|returns?|isr_ok|kconfig_dep|see|sa|note|warning|since|deprecated|brief|details|pre|post|ingroup|code|endcode)(?=\s|$)[ \t]*/gm;
  let start=0;
  let end=comment.length;
  let example=false;
  for (const field of comment.matchAll(fields)) {
    if (field.index>offset && comment.slice(start,field.index).trim()) {
      end=field.index;
      break;
    }
    start=field.index+field[0].length;
    example=/[@\\]code\b/.test(field[0]);
  }
  const field=comment.slice(start,end);
  if (example) return excerpt(field.replace(/[ \t]+[@\\]endcode[ \t]*$/m,''),offset-start);
  return excerpt(field,offset-start)
    .replace(/(^|\s)[@\\](?:a|p|c|ref|b|e)\s+(?=\S)/g,'$1');
}

const fileLimit = 1024*1024;
const byteLimit = 48*1024*1024;
const rowLimit = 50000;

// A small trigram index for substring searches. Each bit represents a row.
// Collisions only add candidates. The original matcher still verifies every
// candidate and ranks them in file order, including partial identifiers.
// 2048 slots take at most 12.3 MiB for the 50,000-row limit.
const slots=2048;
const minFilterRows=1024;
function slot(a,b,c) {
  return ((a*137+b)*137+c) & (slots-1);
}

function indexRow(bits,row,id) {
  const block=id>>>5, bit=1<<(id&31), stride=bits.length/slots;
  for (const text of [row.name,row.search]) {
    // Short Chinese subjects (线程, 蓝牙) share the same bit table. Use a
    // leading zero for their pairs, still verifying collisions against text.
    let a=0, b=text.charCodeAt(0);
    for (let i=1;i<text.length;i++) {
      const c=text.charCodeAt(i);
      if (i>1) bits[slot(a,b,c)*stride+block]|=bit;
      if (b>=0x3400 && c>=0x3400) bits[slot(0,b,c)*stride+block]|=bit;
      a=b;
      b=c;
    }
  }
}

// A changed chapter count moves the tail of every trigram column by the
// same number of bits. Copy the prefix, leave the edited range clear and
// read the tail in 32-bit windows, even when the two boundaries share a word.
function relocateColumn(bits,{previous,start,oldEnd,newEnd},column) {
  const width=bits.length/slots, oldWidth=previous.length/slots;
  const out=column*width, base=column*oldWidth;
  const whole=start>>>5;
  bits.set(previous.subarray(base,base+whole),out);
  if (start&31) bits[out+whole]=previous[base+whole] & ((1<<(start&31))-1);
  const first=newEnd>>>5;
  const from=oldEnd-(newEnd&31);
  const shift=from&31;
  let source=from>>5;
  for (let dest=first;dest<width;dest++,source++) {
    let value=source<0 ? 0 : previous[base+source]>>>shift;
    if (shift && source+1<oldWidth) value|=previous[base+source+1]<<(32-shift);
    if (dest===first) value&=-1<<(newEnd&31);
    bits[out+dest]|=value;
  }
}

function wordMask(bits,term) {
  const size=bits.length/slots;
  if (term.length===2 && term.charCodeAt(0)>=0x3400 && term.charCodeAt(1)>=0x3400) {
    const start=slot(0,term.charCodeAt(0),term.charCodeAt(1))*size;
    return bits.slice(start,start+size);
  }
  let mask;
  for (let i=2;i<term.length;i++) {
    const start=slot(term.charCodeAt(i-2),term.charCodeAt(i-1),term.charCodeAt(i))*size;
    if (!mask) mask=bits.slice(start,start+size);
    else for (let j=0;j<size;j++) mask[j]&=bits[start+j];
  }
  return mask;
}

function candidateMask(bits,terms) {
  let mask;
  // An alias broadens one term. Other terms still narrow the result.
  nextTerm: for (const term of terms) {
    const choices=wordMask(bits,term);
    if (!choices) continue;
    for (const word of aliases.get(term) || []) {
      const alternative=wordMask(bits,word);
      if (!alternative) continue nextTerm;
      for (let i=0;i<choices.length;i++) choices[i]|=alternative[i];
    }
    if (!mask) mask=choices;
    else for (let i=0;i<mask.length;i++) mask[i]&=choices[i];
  }
  return mask;
}

// Enumerate the surviving bits in file order, including bit 31. Visiting
// every row defeats most of the filter's benefit on sparse symbol lookups.
function matchingRows(mask) {
  const ids=[];
  for (let block=0;block<mask.length;block++) {
    let bits=mask[block];
    while (bits) {
      ids.push(block*32+31-Math.clz32(bits & -bits));
      bits &= bits-1;
    }
  }
  return ids;
}

// Offsets are UTF-16 indices, like editor columns.
function lineStarts(body) {
  const starts=[0];
  for (let i=body.indexOf('\n');i!==-1;i=body.indexOf('\n',i+1)) starts.push(i+1);
  return Uint32Array.from(starts);
}

function rankAtOrBefore(starts,offset) {
  let low=0,high=starts.length;
  while (low+1<high) {
    const mid=(low+high)>>>1;
    if (starts[mid]>offset) high=mid;
    else low=mid;
  }
  return low;
}

function sourcePoint(starts,offset) {
  const line=rankAtOrBefore(starts,offset);
  return {line,column:offset-starts[line]};
}

// The picker may be several pages away from the selected result. Return
// just its new rank, never an entire index or a second batch of previews.
function retainedRank(indices,anchor) {
  if (anchor===undefined || !indices?.length) return;
  const rank=rankAtOrBefore(indices,anchor);
  if (indices[rank]===anchor) return rank;
}

// A line search is a range in the sorted occurrence offsets. It need not
// build a line number for every match in a long section.
function occurrencesBefore(offsets,position) {
  let low=0,high=offsets.length;
  while (low<high) {
    const middle=(low+high)>>>1;
    if (offsets[middle]<position) low=middle+1;
    else high=middle;
  }
  return low;
}

// L7, L7-12, L7:5, L7:5-18 and L7:5-L12:18 all use one-based
// editor coordinates. The end column includes a hit starting there.
const sectionAddress=/^l(\d+)(?::(\d+)(?:-(?:l?(\d+):)?(\d+))?|-l?(\d+))?$/;

// RST examples can be embedded in table cells. Keep both scope bits on
// the same source rank. Uniform searches need no per-hit scope buffer.
const exampleHit=1,tableHit=2;
function markScopes(blocks,tables,offsets) {
  let inside,uniform=0,overlap=0;
  function mark(ranges,kind) {
    let count=0;
    for (const {from,to} of ranges) {
      const first=occurrencesBefore(offsets,from),end=occurrencesBefore(offsets,to);
      if (first===end) continue;
      count+=end-first;
      if (end-first===offsets.length && !inside) {
        uniform|=kind;
        if (uniform===(exampleHit|tableHit)) overlap=count;
        continue;
      }
      inside??=new Uint8Array(offsets.length).fill(uniform);
      if (kind===exampleHit) inside.fill(kind,first,end);
      else for (let id=first;id<end;id++) {
        if (inside[id]&exampleHit) overlap++;
        inside[id]|=tableHit;
      }
    }
    return count;
  }
  const exampleCount=mark(blocks,exampleHit),tableCount=mark(tables || [],tableHit);
  const homogeneous=n=>!n || n===offsets.length;
  if (homogeneous(exampleCount) && homogeneous(tableCount)) inside=undefined;
  return {exampleCount,tableCount,inside,overlap};
}

// Index only hits in actual data rows. A cell ordinal is
// different from the source column, especially after a literal \| or a
// block quote. Walk each matching row once, even on dense repeated hits.
function tableColumns(row,{offsets,starts}) {
  const columns=new Uint16Array(offsets.length),names=new Map(),totals=new Map();
  const {body}=row;
  const dataRows=[];
  function assign(i,column,headers) {
    columns[i]=column;
    totals.set(column,(totals.get(column) || 0)+1);
    const title=headers[column-1];
    if (!names.has(column)) names.set(column,title);
    else if (names.get(column)!==title) names.set(column,'');
  }
  for (const {bodyFrom,to,headers,quotes,rows,head} of tablesFor(row)) {
    if (rows) {
      let i=occurrencesBefore(offsets,rows[head].start);
      for (let r=head;r<rows.length && offsets[i]<to;r++) {
        const first=i;
        for (const [index,cell] of (rows[r].segments ?? rows[r].cells).entries()) {
          while (offsets[i]<cell.start) i++;
          while (offsets[i]<cell.end) assign(i++,(cell.col ?? index)+1,rows[r].headers);
        }
        if (i>first) dataRows.push(rows[r]);
      }
      continue;
    }
    let start,stop=0,column;
    for (let i=occurrencesBefore(offsets,bodyFrom);i<offsets.length && offsets[i]<to;i++) {
      const hit=offsets[i];
      if (hit>=stop) {
        const line=rankAtOrBefore(starts,hit);
        start=pipeStart(body,starts[line],quotes);
        stop=starts[line+1] ?? body.length;
        column=1;
      }
      if (hit<start) continue;
      while (start<hit) {
        if (body[start]==='|' && body[start-1]!=='\\') column++;
        start++;
      }
      if (column>headers.length || column>65535 || (body[hit]==='|' && body[hit-1]!=='\\')) continue;
      assign(i,column,headers);
    }
  }
  // Keep the message small for wide tables. Exact @col:N filters still work.
  const options=[...names].sort(([a],[b])=>a-b).slice(0,64);
  const columnCounts=new Map(options.map(([n])=>[n,totals.get(n)]));
  if (!dataRows.length) return {columns,options,columnCounts};
  const rowStarts=Uint32Array.from(dataRows,r=>r.start);
  return {columns,options,columnCounts,rowStarts,dataRows};
}

// Markdown rows occupy one source line. In RST, one logical row can
// span many lines. Reuse the parser's cells and keep source ranks intact.
function dataRow(positions,id) {
  if (!positions.rowStarts || !positions.columns[id]) return;
  const offset=positions.offsets[id];
  return positions.dataRows[rankAtOrBefore(positions.rowStarts,offset)];
}

function cellText(body,cell) {
  return cell.parts ? cell.parts.map(p=>body.slice(p.start,p.end)).join(cell.escaped?'':' ') : body.slice(cell.start,cell.end);
}

// The display string can differ from the stored source (links, entities,
// inline code, line breaks). Only substitute unambiguous visible text.
function matchSnippet(body,starts,line,offset,end,record,col) {
  const logical=record?.cells[col-1];
  const cell=logical?.parts ? logical.parts.find(p=>p.end>offset) : logical;
  let first=Math.max(starts[line],cell?.start ?? 0);
  let last=Math.min(cell?.end ?? Infinity,(starts[line+1] ?? body.length+1)-1);
  const match=body.slice(offset,end);
  if (cell && cell.end-cell.start<=160 && offset>=cell.start && end<=cell.end) {
    const raw=body.slice(cell.start,cell.end);
    if (record.markdown) {
      const shown=pipeLabel(record,cell,raw);
      const at=shown.indexOf(match);
      if (at>=0 && at===shown.lastIndexOf(match) && raw.indexOf(match)===raw.lastIndexOf(match)) {
        return snippetAround(shown,0,at,at+match.length,shown.length);
      }
    } else {
      const label=/^:[\w:.-]+:`([^`\n]+)`$/.exec(raw)?.[1];
      if (label && offset>=cell.end-1-label.length && end<cell.end) {
        first=cell.end-1-label.length;
        last=cell.end-1;
      }
    }
  }
  return snippetAround(body,first,offset,end,last);
}

function snippetAround(body,first,offset,end,last) {
  const prefix=body.slice(Math.max(first,offset-28),offset);
  return {
    before:(offset-first>28 && !/^\s/.test(prefix)?'…':'')+prefix.trimStart(),
    match:body.slice(offset,end),
    after:body.slice(end,Math.min(last,end+56)).trimEnd()+(last>end+56?'…':'')
  };
}

function pipeLabel(record,cell,raw) {
  if (cell.plain!==undefined) return cell.plain;
  const {labels,markdown}=record;
  let plain=labels.get(raw);
  if (plain===undefined) {
    plain=require('./manualMarkdown').cellLabel(raw.replaceAll('\\|','|'),{references:markdown.references});
    if (labels.size>=128) labels.delete(labels.keys().next().value);
    labels.set(raw,plain);
  }
  return cell.plain=plain;
}

function companionCell(body,record,column) {
  const cell=record.cells.find((c,i)=>c && i!==column-1 && (c.parts ? c.parts.length : c.start<c.end));
  if (!cell) return;
  const label=cellLabel(body,record,cell);
  // A shared board name alone cannot distinguish application and network cores.
  const second=record.cells[1];
  if (cell.group && column>2 && second.parts.length)
    return label+' · '+cellLabel(body,record,second);
  return label;
}

function cellLabel(body,record,cell) {
  if (cell.label!==undefined) return cell.label;
  const raw=cellText(body,cell);
  const snippet=raw.slice(0,160);
  const label=record.markdown
    ? pipeLabel(record,cell,snippet)
    : rstLabel(snippet);
  const value=label.trim().replace(/\s+/g,' ');
  cell.label=value.length>76 || raw.length>160 ? value.slice(0,75)+'…' : value;
  return cell.label;
}

const columnTerm=/^@col:(\d+)$/;

// Count each destination against the same words and source range. Reuse
// the base indices so switching scope does not scan the same lines again.
function textPositions(row,positions,filter) {
  const ids=filterPositions(row,positions,filter);
  const entry={filter,ids};
  if (positions.inside || positions.options?.length>1) {
    const counts=positions.options?.length>1 ? new Map(positions.options.map(([n])=>[n,0])) : undefined;
    let example=0,table=0,overlap=0;
    for (const id of ids) {
      const kind=positions.inside?.[id];
      if (kind&exampleHit) example++;
      if (kind&tableHit) table++;
      if (kind===(exampleHit|tableHit)) overlap++;
      if (counts) {
        const column=positions.columns[id];
        if (counts.has(column)) counts.set(column,counts.get(column)+1);
      }
    }
    if (counts) entry.columnCounts=counts;
    if (positions.inside) entry.overlap=overlap;
    if (positions.inside) entry.counts={example,outside:ids.length-example,...(positions.tableCount && {table})};
  }
  return entry;
}

// Partition a scope only with its own counts. A table containing code
// can have fewer candidates when restricted to hits outside examples.
// Partition only on first selection, keeping at most one 256 KiB partition.
function columnIds(positions,base,target) {
  const {columns}=positions;
  const counts=base?.columnCounts ?? positions.columnCounts;
  if (!columns || !target || base?.ids.length===0 || counts.get(target)===0) return new Uint32Array();
  const candidates=base?.ids;
  const length=candidates?.length ?? columns.length;
  if (counts.size>1 && counts.has(target) && length<=65536) {
    if (positions.partition?.counts!==counts) {
      const lists=new Map();
      for (const [column,size] of counts) {
        lists.set(column,{ids:new Uint32Array(size),used:0});
      }
      for (let i=0;i<length;i++) {
        const id=candidates ? candidates[i] : i;
        const bucket=lists.get(columns[id]);
        if (bucket) bucket.ids[bucket.used++]=id;
      }
      positions.partition={counts,lists};
    }
    return positions.partition.lists.get(target).ids;
  }
  // Large sections and explicit columns beyond the picker stay searchable.
  const ids=[];
  for (let i=0;i<length;i++) {
    const id=candidates ? candidates[i] : i;
    if (columns[id]===target) ids.push(id);
  }
  return Uint32Array.from(ids);
}

function scopedPositions(row,positions,filter) {
  const terms=filter.split(' ');
  const tabular=!!row.markdown || tablesFor(row).length>0;
  const column=tabular && terms.find(term=>columnTerm.test(term));
  if (column) {
    const key=terms.filter(term=>!columnTerm.test(term)).join(' ');
    const base=key ? reuseReading(positions.recent,key,()=>scopedPositions(row,positions,key)) : undefined;
    const target=Number(column.slice(5));
    const valid=terms.every(term=>!columnTerm.test(term) || term===column);
    const source=base?.scopedColumns ? {ids:base.ids,columnCounts:base.scopedColumns} : base;
    const ids=valid ? columnIds(positions,source,target) : new Uint32Array();
    return {filter,ids,counts:base?.counts,columnCounts:base?.columnCounts};
  }
  const example=terms.includes('@example'),outside=terms.includes('@outside');
  const table=tabular && terms.includes('@table');
  if (!example && !outside && !table) return textPositions(row,positions,filter);
  const {inside,exampleCount,tableCount,offsets,recent}=positions;
  const key=terms.filter(term=>term!=='@example' && term!=='@outside' && !(table && term==='@table')).join(' ');
  const base=key ? reuseReading(recent,key,()=>textPositions(row,positions,key)) : undefined;
  const candidates=base?.ids;
  const length=candidates?.length ?? offsets.length;
  // Without flags every hit belongs to the same scope, including after a text filter.
  const scopedCount=total=>inside ? total : total && length;
  const code=scopedCount(exampleCount);
  const counts=base?.counts ?? {example:code,outside:length-code,...(tableCount && {table:scopedCount(tableCount)})};
  const overlap=base?.overlap ?? (inside ? positions.overlap : positions.overlap && length);
  const columnCounts=base?.columnCounts;
  if (example && outside) return {filter,ids:new Uint32Array(),counts,columnCounts};
  let count=example ? counts.example : counts.outside;
  if (table) count=example ? overlap : (counts.table ?? 0)-(outside ? overlap : 0);
  const ids=new Uint32Array(count);
  if (ids.length) {
    for (let i=0,j=0;i<length;i++) {
      const index=candidates ? candidates[i] : i;
      const hit=inside?.[index];
      if (inside && ((table && !(hit&tableHit)) || (example && !(hit&exampleHit)) ||
          (outside && (hit&exampleHit)))) continue;
      ids[j++]=index;
    }
  }
  if (positions.options?.length>1 && (example || (outside && overlap))) {
    // Selecting a column in the UI clears @example. Explicit typed
    // intersections still need their own, smaller source-rank lists.
    const scopedColumns=new Map(positions.options.map(([n])=>[n,0]));
    for (const id of ids) {
      const col=positions.columns[id];
      if (scopedColumns.has(col)) scopedColumns.set(col,scopedColumns.get(col)+1);
    }
    return {filter,ids,counts,scopedColumns,columnCounts:outside ? scopedColumns : columnCounts};
  }
  return {filter,ids,counts,columnCounts};
}

// Both tables are sorted. Merge them once for dense hits, but skip
// directly to sparse hits in a chapter with long stretches of unrelated text.
function matchLines(offsets,starts) {
  if (offsets.length*8<starts.length) return offsets.map(offset=>rankAtOrBefore(starts,offset));
  const lines=new Uint32Array(offsets.length);
  let line=0;
  for (let i=0;i<offsets.length;i++) {
    while (line+1<starts.length && starts[line+1]<=offsets[i]) line++;
    lines[i]=line;
  }
  return lines;
}

function filterLine(body,positions,line,scoped) {
  const {starts}=positions;
  // Refining the text filter visits the same Markdown rows and prose
  // over and over. Keep only touched lines in ordinary-sized chapters.
  // RST tables already cache one string per logical row. Never resplit a
  // lowercased body by original offsets (some Unicode letters grow).
  if (!positions.folded && !scoped && !positions.rowStarts && positions.offsets.length>=12 &&
      starts.length<=4096 && body.length<=sectionLimit) {
    positions.folded=new Array(starts.length);
    positions.foldedBytes=8*starts.length;
  }
  const cached=positions.folded?.[line];
  if (cached!==undefined) return cached;
  const text=body.slice(starts[line],starts[line+1]).toLowerCase();
  if (positions.folded) {
    positions.folded[line]=text;
    positions.foldedBytes+=24+2*text.length;
  }
  return text;
}

const headingText=new WeakMap();
function filterPositions(row,positions,filter) {
  const {offsets,starts}=positions;
  const words=[];
  const size=row.body.length;
  let start=0,end=size,scoped=false;
  function boundary(line,column) {
    const index=line-row.line;
    if (index<0) return 0;
    if (index>=starts.length) return size;
    // An oversized column stays at the line break. It cannot select
    // anything on the following line, even on a blank line.
    const limit=starts[index+1] ?? size;
    return column===undefined ? limit : Math.min(starts[index]+column,limit);
  }
  for (const term of filter.split(' ')) {
    const address=sectionAddress.exec(term);
    if (!address) {
      words.push(term);
      continue;
    }
    if (address.slice(1).some(value=>value!==undefined &&
        (!Number.isSafeInteger(+value) || +value<1))) return new Uint32Array();
    const [,line,column,lastLine,lastColumn,through]=address;
    const stop=lastColumn ?? column;
    scoped=true;
    start=Math.max(start,boundary(+line,column ? +column-1 : 0));
    end=Math.min(end,boundary(+(through ?? lastLine ?? line),stop ? +stop : undefined));
    if (start>=end) return new Uint32Array();
  }
  // One comparison per logical row, even across multiple matching cells.
  // Address limits still apply to the source position of each hit.
  // Match a row once, then try any remaining words against just the
  // hit's own heading. Adjacent hits can be in different columns and
  // later tables can reverse the column order. Walk the parsed Markdown
  // blocks in source order without splitting the rows or parsing inline.
  const tables=row.markdown?.tables;
  let previous,accepted,normalized,labels,block=0,source,record;
  const accepts=(line,id)=>{
    if (line!==source) {
      source=line;
      record=dataRow(positions,id);
    }
    const key=record ?? line;
    if (previous!==key) {
      previous=key;
      normalized=record
        ? (record.search ??=record.cells.map(c=>cellText(row.body,c)).join(' ').toLowerCase())
        : filterLine(row.body,positions,line,scoped);
      accepted=words.every(word=>normalized.includes(word));
      if (!accepted && positions.columns) {
        labels=record?.headers;
        if (tables) {
          while (block<tables.length && tables[block].to<=offsets[id]) block++;
          labels=tables[block]?.headers;
        }
      }
    }
    if (accepted) return true;
    const col=positions.columns?.[id];
    if (!col || !labels?.[col-1]) return false;
    let folded=headingText.get(labels);
    if (!folded) {
      folded=labels.map(name=>name.toLowerCase());
      headingText.set(labels,folded);
    }
    return words.every(word=>folded[col-1].includes(word) || normalized.includes(word));
  };
  if (scoped) {
    const from=occurrencesBefore(offsets,start);
    const to=occurrencesBefore(offsets,end);
    if (!words.length) {
      const matches=new Uint32Array(to-from);
      for (let i=from;i<to;i++) matches[i-from]=i;
      return matches;
    }
    const matches=[];
    for (let i=from;i<to;) {
      const line=rankAtOrBefore(starts,offsets[i]);
      const stop=starts[line+1] ?? end;
      do {
        if (accepts(line,i)) matches.push(i);
        i++;
      } while (i<to && offsets[i]<stop);
    }
    return Uint32Array.from(matches);
  }
  // Only an all-text prefix can be narrowed. L1 can become L10 or L1x.
  let candidates;
  for (const [prefix,entry] of positions.recent) {
    if (filter.startsWith(prefix) && !prefix.split(' ').some(term=>sectionAddress.test(term) || columnTerm.test(term) || term==='@example' || term==='@outside' || term==='@table') &&
        (!candidates || entry.ids.length<candidates.length)) candidates=entry.ids;
  }
  positions.lines ??= matchLines(offsets,starts);
  const count=candidates?.length ?? offsets.length;
  const ids=new Uint32Array(count);
  let used=0;
  for (let i=0;i<count;i++) {
    const index=candidates ? candidates[i] : i;
    if (accepts(positions.lines[index],index)) ids[used++]=index;
  }
  // Do not charge a small cached filter for the entire candidate buffer.
  return used===count ? ids : ids.slice(0,used);
}

// Share the last eight filters between preview, paging and stepping. Limit
// the total to 256 KiB of offsets, except for a larger active result alone.
function matchingPositions(row,positions,filter) {
  const key=filter.trim().toLowerCase().replace(/\s+/g,' ');
  const recent=positions.recent??=new Map();
  const current=reuseReading(recent,key,()=>scopedPositions(row,positions,key));
  let count=0;
  for (const entry of recent.values()) count+=entry.ids.length;
  while (count>65536 && recent.size>1) {
    const first=recent.keys().next().value;
    count-=recent.get(first).ids.length;
    recent.delete(first);
  }
  positions.filtered=current;
}

// Keep recent reading data separate from the rendered result pages. Paging a
// filtered header only needs ordered row IDs, not another pass over its text.
function reuseReading(cache,key,create,capacity=8) {
  if (cache.has(key)) {
    const value=cache.get(key);
    cache.delete(key);
    cache.set(key,value);
    return value;
  }
  const value=create();
  if (cache.size>=capacity) cache.delete(cache.keys().next().value);
  cache.set(key,value);
  return value;
}

class ManualIndex {
  constructor() {
    this.rows = [];
    this.cache = new Map();
    this.pages = new Map();
    this.pageRankings = new WeakMap();
    this.sectionPaths=new WeakMap();
    this.fileHits = new Map();
    this.firstHits=new Map();
    this.positionTables=new Map();
    this.contexts = new Map();
    this.rstWindows = new Map();
    this.rstMarkup = new WeakMap();
    this.windowLinks = new WeakMap();
    this.blocks = new WeakMap();
    this.signatureHits=new WeakMap();
    this.annotationHits=new WeakMap();
    this.exampleRankings=new WeakMap();
    this.exampleFilters=new Map();
    this.resultFilters=new Map();
    this.contents = {all:[], api:[], doc:[], guide:[]};
    this.sources = new Map();
    this.symbols = new Set();
    this.backlinks = new Map();
    this.duplicates = new Map();
    this.bytes = 0;
    this.files = 0;
    this.partial = false;
  }

  // Build after the first page, in short slices. Until the final slice the
  // ordinary search remains available. A save cancels any obsolete build.
  async prepare() {
    if (this.rows.length<minFilterRows || this.filter || this.preparing) return;
    const move=this.pendingMove;
    this.pendingMove=undefined;
    const token=this.preparing=Symbol();
    await new Promise(resolve=>setImmediate(resolve));
    if (token!==this.preparing) return;
    const bits=new Uint32Array(Math.ceil(this.rows.length/32)*slots);
    let deadline=Date.now()+4;
    const columns=move ? slots : 0;
    const start=move?.start ?? 0, end=move?.newEnd ?? this.rows.length;
    for (let i=0;i<columns+end-start;i++) {
      if (i<columns) relocateColumn(bits,move,i);
      else {
        const id=start+i-columns;
        indexRow(bits,this.rows[id],id);
      }
      if (Date.now()>=deadline) {
        await new Promise(resolve=>setImmediate(resolve));
        if (token!==this.preparing) return;
        deadline=Date.now()+4;
      }
    }
    this.filter=bits;
    this.preparing=undefined;
  }

  // Only multiply declared symbols need a count. Updating a header must
  // preserve the other declarations without walking every indexed API.
  // Only the edited file changes its counts. Targets may be indexed after
  // their referrers, so check for a real declaration at query time.
  addSymbol(name,links) {
    if (links) for (const key of links.keys()) this.backlinks.set(key,(this.backlinks.get(key) || 0)+1);
    if (this.symbols.has(name)) this.duplicates.set(name,(this.duplicates.get(name) || 1)+1);
    else this.symbols.add(name);
  }

  removeSymbol({title:name,links}) {
    if (links) for (const key of links.keys()) {
      const remaining=this.backlinks.get(key)-1;
      if (remaining) this.backlinks.set(key,remaining);
      else this.backlinks.delete(key);
    }
    const count=this.duplicates.get(name);
    if (!count) this.symbols.delete(name);
    else if (count===2) this.duplicates.delete(name);
    else this.duplicates.set(name,count-1);
  }

  clearResults() {
    this.catalog=undefined;
    this.cache.clear();
    this.pages.clear();
    this.fileHits.clear();
    this.firstHits.clear();
    this.positionTables.clear();
    this.contexts.clear();
    this.rstWindows.clear();
    this.rstGroups=undefined;
    this.rstTargets=undefined;
    this.rstDirectories=undefined;
    this.windowLinks = new WeakMap();
    this.annotationHits.delete(this.contents);
    this.exampleRankings.delete(this.contents);
    this.exampleFilters.clear();
    this.resultFilters.clear();
    this.active=this.resultFilter=this.exampleFilter=undefined;
    this.declarations=undefined;
  }

  // Build the reverse lookup only when a reader opens an example's API panel.
  // Any indexed edit can shift row IDs, including an edit to an earlier guide.
  declaration(name,choice) {
    if (!this.symbols.has(name) || !Number.isSafeInteger(choice) || choice<0) return;
    if (!this.declarations) {
      this.declarations=new Map();
      for (const id of this.contents.api) {
        const {title}=this.rows[id];
        const previous=this.declarations.get(title);
        if (previous===undefined) this.declarations.set(title,id);
        else if (Array.isArray(previous)) previous.push(id);
        else this.declarations.set(title,[previous,id]);
      }
    }
    const entry=this.declarations.get(name);
    const total=Array.isArray(entry) ? entry.length : 1;
    if (choice>=total) return;
    const id=total>1 ? entry[choice] : entry;
    const {file,line,body,signatureLength}=this.rows[id];
    return {file,line,index:id-this.sources.get(file).start,total,signature:body.slice(0,signatureLength)};
  }

  add(kind, file, text) {
    this.filter=this.preparing=this.pendingMove=undefined;
    const start = this.rows.length;
    const bytes = kind === 'guide' ? 0 : Buffer.byteLength(text);
    this.files++;
    this.bytes += bytes;
    this.clearResults();
    // Siblings share one file-relative path. Inserting sections in an
    // earlier file cannot invalidate it. Preambles are not headings.
    const headings=[];
    let anchors,firstHeading;
    const emit = ({title, line, body, depth, heading, labels, markdown, errors, types, isr, dependencies, links, signatureLength, edition, version}) => {
      if (this.rows.length >= rowLimit) { this.partial = true; return; }
      if (kind === 'api') this.addSymbol(title,links);
      const name = normalize(title);
      const chapter = kind === 'doc' && path.basename(file,path.extname(file)).replace(/[_-]/g,' ') === name;
      this.contents.all.push(this.rows.length);
      this.contents[kind].push(this.rows.length);
      this.rows.push({kind, file, title, line, body, depth, name, chapter, markdown, errors, types, isr, dependencies, links, signatureLength, search:(file+'\n'+body).toLowerCase()});
      if (edition) {
        const row = this.rows.at(-1);
        Object.assign(row, {edition, version});
        // Exclude the repeated translation notice. Keep the identifiers in
        // documented annotations available to both the text and bit indexes.
        if (edition==='missing') {
          row.search=[file,body.slice(0,signatureLength),...(errors?.keys() ?? []),
            ...(dependencies?.map(dep=>dep.name) ?? []),...(links?.keys() ?? []),isr?.marker]
            .join('\n').toLowerCase();
        }
      }
      const index=this.rows.length-start-1;
      if (heading) {
        firstHeading ??= index;
        if (labels) (anchors ??= []).push({labels,index});
        while (headings.length && headings.at(-1).depth>=depth) headings.pop();
        const parents=headings.at(-1)?.path ?? [];
        if (parents.length) this.rows.at(-1).parents=parents;
        headings.push({depth,path:[...parents,{title:title.slice(0,180),line,index}]});
      }
      return index;
    };
    let groups, localized;
    if (kind === 'api') {
      groups=parseHeader(text,emit,this.editions);
      for (const group of groups.values()) {
        if (this.editions) group.title=this.editions.groupTitle(group.title,group.id);
        const {id,title,indices}=group;
        if (indices.length<2) continue;
        indices.forEach((offset,index)=>{
          this.rows[start+offset].group={id,title:title || id,index,total:indices.length};
        });
      }
    } else {
      if (kind==='guide') text=require('./manualEditions').readingText(text);
      if (kind==='doc') localized=this.editions?.document(file,text);
      parseGuide(file,localized?.text ?? text,emit,localized ? true : undefined);
    }
    this.sources.set(file,{kind,pathKey:file.toLowerCase(),start,count:this.rows.length-start,bytes,groups,anchors,firstHeading,
      edition:localized?.edition,version:localized?.version,referenceOnly:localized?.referenceOnly});
  }

  // Preserve the original file order and reuse the other parsed rows. A
  // change in the number of sections shifts page IDs, so rebuild their lists
  // in memory and retire every cached ranking before publishing the page.
  async updateFile(root,file) {
    if (!this.partial && this.locales?.hidden.has(file)) return true;
    const source = this.sources.get(file);
    if (!source || source.kind === 'guide' || this.partial) return false;
    const pathName = path.join(root,file);
    const resolved = await fs.realpath(pathName);
    if (path.relative(await fs.realpath(root),resolved) !== file.split('/').join(path.sep)) return false;
    const info = await fs.stat(resolved);
    if (!info.isFile() || info.size > fileLimit || this.bytes - source.bytes + info.size > byteLimit) return false;
    const update = new ManualIndex();
    update.editions = this.editions;
    update.add(source.kind,file,await fs.readFile(resolved,'utf8'));
    if (update.partial || this.rows.length-source.count+update.rows.length > rowLimit) return false;
    this.clearResults();
    this.preparing=this.pendingMove=undefined;
    if (source.kind === 'api') {
      for (let i=0;i<source.count;i++) this.removeSymbol(this.rows[source.start+i]);
      for (const row of update.rows) this.addSymbol(row.title,row.links);
    }
    this.bytes += update.bytes - source.bytes;
    source.bytes = update.bytes;
    const {groups,anchors,firstHeading,edition,version,referenceOnly}=update.sources.get(file);
    Object.assign(source,{groups,anchors,firstHeading,edition,version,referenceOnly,headings:undefined});
    if (source.count === update.rows.length) {
      update.rows.forEach((row,i)=>{
        const id=source.start+i;
        const previous=this.rows[id];
        this.rows[id]=row;
        // Source locations can change even if the indexed text is unchanged.
        if (!this.filter || (previous.search===row.search && previous.name===row.name)) return;
        const block=id>>>5, clear=~(1<<(id&31)), stride=this.filter.length/slots;
        for (let pos=block;pos<this.filter.length;pos+=stride) this.filter[pos]&=clear;
        indexRow(this.filter,row,id);
      });
      return true;
    }
    // Only a complete previous filter is reusable. A second edit while the
    // replacement is pending falls back to the usual cooperative rebuild.
    if (this.filter && this.rows.length-source.count+update.rows.length>=minFilterRows) {
      this.pendingMove={previous:this.filter,start:source.start,oldEnd:source.start+source.count,
        newEnd:source.start+update.rows.length};
    }
    this.filter=undefined;
    const tail = this.rows.slice(source.start + source.count);
    this.rows = this.rows.slice(0,source.start).concat(update.rows,tail);
    source.count = update.rows.length;
    let start = 0;
    for (const entry of this.sources.values()) {
      entry.start = start;
      start += entry.count;
    }
    for (const list of Object.values(this.contents)) list.length = 0;
    for (let i=0;i<this.rows.length;i++) {
      this.contents.all.push(i);
      this.contents[this.rows[i].kind].push(i);
    }
    return true;
  }

  rank(query,intent=searchIntent(query,this.symbols)) {
    if (!query) return this.contents;
    const cached = this.cache.get(query);
    if (cached) {
      this.cache.delete(query);
      this.cache.set(query,cached);
      return cached.hits;
    }
    const {terms,code,options}=intent;
    const hits = {all:[], api:[], doc:[], guide:[]};
    const buckets = Array.from({length:20}, () => []);
    const tagged=/^(struct|union|enum)$/.test(terms[0]);
    const typeName=tagged ? terms[1] : terms[0];
    const typed=[];
    const original = terms.join(' '), english = terms.map(term=>aliases.get(term)?.[0] || term).join(' ');
    const topic=topics.find(entry=>entry.names.includes(original) || entry.names.includes(terms[0]));
    // Prefer an explanatory cross-reference in a Zephyr chapter to a
    // mention in a code sample. Sphinx roles are part of the RST source.
    const roles = ['func','macro','type','struct','enum'].map(role=>':c:'+role+':\x60'+english+'\x60');
    const setting=settingPattern(english);
    if (setting) roles.push(':kconfig:option:\x60'+english+'\x60');
    // Reuse the narrowest safe prefix, in file order, never in the old
    // ranking order. Completing a Chinese alias can change the entire word.
    let candidates = this.contents.all;
    for (const [prefix,entry] of this.cache) {
      if (entry.ids.length < candidates.length && query.startsWith(prefix) &&
          entry.terms.every((word,i)=>word===terms[i] || (!aliases.has(terms[i]) && terms[i]?.startsWith(word)))) {
        candidates = entry.ids;
      }
    }
    const mask=this.filter && candidates===this.contents.all ? candidateMask(this.filter,terms) : undefined;
    const ids = [];
    for (const id of mask ? matchingRows(mask) : candidates) {
      const row = this.rows[id];
      const words = matchingWords(terms,row.search,row.name);
      if (!words) continue;
      const phrase = words===terms ? original : words.join(' ');
      // Prefer the relevant chapter over short headings in unrelated guides.
      const chapter = row.chapter && (row.name === phrase || row.name === phrase+'s' || row.name === phrase+'es');
      const score = chapter || (row.kind === 'api' && row.name === phrase) ? 0 :
        row.kind === 'doc' && roles.some(role=>row.search.includes(role)) ? 1 :
        row.name === phrase ? 2 : setting && row.kind==='doc' && setting.test(row.search) ? 3 :
        row.name.startsWith(phrase) ? 3 : row.name.includes(phrase) ? 4 :
        words.every(word => row.name.includes(word)) ? 5 : row.search.includes(phrase) ? 6 : 7;
      const type=row.types?.find(ref=>ref.key===typeName && (!tagged || ref.tag===terms[0]));
      if (type) typed.push({id,type});
      ids.push(id);
      const exact=row.kind==='api' && terms.includes(row.name);
      const annotated=code && row.errors?.has(code) || options.length && hasDependencies(row,options);
      const priority=exact ? 0 : annotated ? 1 : topic && topicPriority(row,topic,this.sources,id);
      // Preserve the existing relevance order within literal and alias hits.
      buckets[priority ?? (words===terms ? score+4 : score+12)].push(id);
    }
    for (const bucket of buckets) for (const id of bucket) {
      hits.all.push(id);
      hits[this.rows[id].kind].push(id);
    }
    // All pages and tabs for this query share the same source-ordered hits.
    if (typed.length) this.signatureHits.set(hits,typed);
    if (this.cache.size >= 24) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(query, {hits,terms,ids:Uint32Array.from(ids)});
    return hits;
  }

  // A file key only selects an existing range in the parsed index. Keep the
  // outline and declarations in source order. Ignore path-only hits.
  inFile(file,terms,group) {
    const source=this.sources.get(file);
    const hits={all:[], api:[], doc:[], guide:[]};
    if (!source) return hits;
    const {start,count,kind}=source;
    const ids=group===undefined ? this.contents.all.slice(start,start+count)
      : (source.groups?.get(group)?.indices || []).map(offset=>start+offset);
    // A multiword label can also occur as scattered words in an earlier
    // chapter. Keep those matches, after chapters containing the phrase.
    if (!terms.length) {
      hits.all=hits[kind]=ids;
      return hits;
    }
    const matches=[],related=[];
    for (const id of ids) {
      const {name,search}=this.rows[id];
      const body=search.indexOf('\n')+1;
      const words=matchingWords(terms,search,name,body);
      if (!words) continue;
      const phrase=kind!=='api' && words.length>1 ? words.join(' ') : undefined;
      if (phrase && !name.includes(phrase) && !search.includes(phrase,body)) related.push(id);
      else matches.push(id);
    }
    hits.all=hits[kind]=related.length ? matches.concat(related) : matches;
    return hits;
  }

  // Keep only block boundaries per immutable section. Resolve them against
  // the current row ID so edits above a chapter cannot shift a code jump.
  examplesFor(row) {
    let blocks=this.blocks.get(row);
    if (!blocks) {
      blocks=row.markdown?.examples ?? rstExamples(row.body);
      this.blocks.set(row,blocks);
    }
    return blocks;
  }

  exampleHits(hits,terms,exact) {
    const cached=this.exampleRankings.get(hits);
    if (cached) return cached;
    const ids=[],lines=[];
    const pattern=exact && matchPattern(terms[0],true);
    for (const id of hits.all) {
      const row=this.rows[id];
      if (row.kind==='api') continue;
      const blocks=this.examplesFor(row);
      for (let i=0;i<blocks.length;i++) {
        const {from,to}=blocks[i];
        const code=row.body.slice(from,to);
        const offset=exampleOffset(code,terms,pattern);
        if (offset<0) continue;
        ids.push(id+':'+i);
        lines.push(lineAt(code,offset,row.line+blocks[i].first));
      }
    }
    // Four bytes per block keep the picker aligned with the first matching
    // line without constructing previews when a filter changes.
    const samples={ids,lines:Uint32Array.from(lines)};
    this.exampleRankings.set(hits,samples);
    return samples;
  }

  rowFor(id) {
    if (typeof id!=='string') return this.rows[id];
    const [section,index]=id.split(':').map(Number);
    const row=this.rows[section], block=this.blocks.get(row)?.[index];
    if (!block) return;
    return {...row,section,block,line:row.line+block.first,body:row.body.slice(block.from,block.to)};
  }

  search({query = '', kind = 'all', page = 0, within, group, subset, topic, subtopic} = {}) {
    const raw=query.slice(0,120);
    if (kind==='catalog') return require('./manualCatalog').catalogPage(this,topic,normalize(raw),page,subtopic);
    const unscoped=within===undefined && !group && !subset && !topic && !subtopic && query.length<=120;
    const lookup=unscoped ? lookupQuery(raw,this.symbols,lookupSubjects) : raw;
    const term=normalize(lookup);
    const intent=searchIntent(term,this.symbols);
    const {terms,focusReturns,options}=intent;
    const examples=kind==='example' && within===undefined;
    const errors=kind==='error' && within===undefined;
    const byType=kind==='type' && within===undefined;
    const interrupts=kind==='isr' && within===undefined;
    const dependency=kind==='dependency' && within===undefined;
    const references=kind==='backlink' && within===undefined;
    const target=within===undefined && lookup.trim().match(/^([a-zA-Z_]\w*)(?:\(\s*\))?(?=\s|$)/)?.[1];
    const symbol=target && this.symbols.has(target) && this.backlinks.has(target) ? target : undefined;
    const scope = (examples || references || interrupts || dependency || byType || errors || Object.hasOwn(this.contents,kind)) ? kind : 'all';
    const pageNumber = Math.max(0,Math.trunc(page) || 0);
    // A cached page can outlive its ranking. Check before computing either
    // the file subset or a fresh global ranking.
    const key = JSON.stringify([term,scope,pageNumber,within,group,symbol,subset,unscoped]);
    const cached = this.pages.get(key);
    if (cached) {
      this.pages.delete(key);
      this.pages.set(key,cached);
      return cached.partial===this.partial ? cached : {...cached,partial:this.partial};
    }
    const hits = within === undefined ? this.rank(term,intent)
      : reuseReading(this.fileHits,JSON.stringify([within,group,term]),()=>
          this.inFile(within,terms,group));
    const setting=settingPattern(term);
    const code=within===undefined ? intent.code : undefined;
    const typed=this.signatureHits.get(hits) || [];
    // The tab count, paging and filtering share this ranking. In-file subsets
    // are transient and do not expose global filters.
    let tags=this.annotationHits.get(hits);
    if (within===undefined && !tags) {
      tags={isr:[],dependency:[],returned:[],exactApi:false,backlinks:new Map()};
      for (const id of hits.api) {
        const row=this.rows[id];
        if (row.name===term) tags.exactApi=true;
        if (code && row.errors?.has(code)) tags.returned.push(id);
        if (row.isr) tags.isr.push(id);
        if (hasDependencies(row,options)) tags.dependency.push(id);
      }
      this.annotationHits.set(hits,tags);
    }
    // Only a complete identifier earns a count in other tabs. Broad text
    // searches still wait until the user explicitly asks for code blocks.
    const exactExample=within===undefined && /^\w+$/.test(term) &&
      (!!setting || tags.exactApi);
    const samples=(examples || exactExample) ? this.exampleHits(hits,terms,exactExample) : undefined;
    // A stable list identity also keeps the filtered row indices reusable.
    const returned=tags?.returned || [];
    // The main ranking ignores case, but two distinct C symbols can share
    // that ranking. Cache their exact references independently across pages.
    if (symbol && !tags.backlinks.has(symbol))
      tags.backlinks.set(symbol,hits.api.filter(id=>this.rows[id].links?.has(symbol)));
    const linked=tags?.backlinks.get(symbol) || [];
    const ranked = references ? linked : interrupts || dependency ? tags[scope] : byType ? typed : errors ? returned :
      examples ? samples.ids : hits[scope];
    // Keep the original positions in the worker. Only the current page needs
    // them to reveal the same item when the reader clears the filter.
    const restricted = subset && this.resultIndices(ranked,subset);
    if (restricted && !restricted.hits) restricted.hits=Array.from(restricted.indices,i=>ranked[i]);
    const ids = restricted?.hits ?? ranked;
    const start = Math.max(0, Math.min(Math.ceil(ids.length / 20) - 1, pageNumber)) * 20;
    const counts = Object.fromEntries(Object.entries(hits).map(([key,list]) => [key,list.length]));
    if (samples) counts.example=samples.ids.length;
    if (byType || typed.length) counts.type=typed.length;
    if (interrupts || tags?.isr.length) counts.isr=tags.isr.length;
    if (dependency || (options.length && tags?.dependency.length)) counts.dependency=tags.dependency.length;
    if (references || linked.length) counts.backlink=linked.length;
    if (errors || returned.length) counts.error=returned.length;
    if (restricted) counts[scope]=ids.length;
    const items = ids.slice(start, start+20).map(hit => {
      if (byType) {
        const {id,type}=hit;
        const {body,line}=this.rows[id];
        const preview=this.preview(id,type.name,type.offset);
        preview.line=line+type.delta;
        preview.typeRef={name:type.name,column:type.column};
        preview.snippet=excerpt(body.slice(0,body.indexOf('\n\n')),type.offset);
        return preview;
      }
      const id=hit;
      const {kind,body,search,file,block}=this.rowFor(id);
      if (references) {
        const {name,line,column,snippet}=this.rows[id].links.get(symbol);
        const preview=this.preview(id,name,Math.max(0,body.indexOf(name)));
        return {...preview,line,linkRef:{name,column},snippet};
      }
      if (errors) {
        const error=this.rows[id].errors.get(code);
        const preview=this.preview(id,code,0);
        preview.error=error;
        preview.line=error.line;
        preview.snippet=returnSnippet(error);
        return preview;
      }
      // Example rows carry their parent search string. A Unicode fold can
      // also change length. Only slice when the indexed boundary is exact.
      const lower=!block && search.length===file.length+1+body.length ? search.slice(file.length+1) : body.toLowerCase();
      // File names can satisfy one of the query terms. Locate only the actual
      // spelling in this passage so highlights and editor selections agree.
      const words=terms.map(term=>matchingWord(term,lower) ?? term);
      let match = words.join(' ');
      let found = setting ? lower.search(setting) : lower.indexOf(match);
      const exact = exactExample || (!!setting && found>=0);
      if (found < 0) {
        match = words.find(word=>lower.includes(word)) || '';
        found = match ? lower.indexOf(match) : -1;
      }
      // API descriptions are normalized Doxygen text. Only the declaration
      // has a reliable source location.
      if (kind==='api' || !match || found<0) return this.preview(id,match,found);
      const counted=this.countMatches(id,body,match,exact);
      if (!counted) return this.preview(id,match,found);
      return this.preview(id,match,counted.first,{at:0,total:counted.total,exact});
    });
    for (const item of items) {
      if (term && within===undefined && !examples && (item.kind==='doc' || item.kind==='guide'))
        this.addReadingLinks(item);
      if (item.kind!=='api') continue;
      if (focusReturns) item.focusReturns=true;
      if (intent.code && item.errorCodes?.includes(intent.code)) {
        item.matchedReturnCode=intent.code;
        if (!errors) item.snippet=returnSnippet(this.rows[item.id].errors.get(intent.code));
      }
    }
    if (exactExample && !examples) {
      for (const item of items)
        if (item.kind==='api' && item.title.toLowerCase()===term) item.exampleCount=samples.ids.length;
    }
    const groupTitle=group && this.sources.get(within)?.groups?.get(group)?.title;
    const result = {counts, items, start, files:this.files, partial:this.partial,...(groupTitle && {groupTitle})};
    if (unscoped && !ids.length && (kind==='all' || kind==='api')) {
      const suggestions=nearbySymbols(term,this.symbols);
      if (suggestions.length) result.suggestions=suggestions;
    }
    if (restricted) {
      result.originalCount=ranked.length;
      result.originalRanks=Array.from(restricted.indices.subarray(start,start+items.length));
    }
    if (this.pages.size >= 24) this.pages.delete(this.pages.keys().next().value);
    this.pageRankings.set(items,{ids,ranked,lines:examples && samples.lines,original:restricted?.indices,code,symbol});
    this.pages.set(key,result);
    return result;
  }

  // Reuse the file ordering and prefix cache without building reader previews.
  catalogOutline(file,filter='',at=0) {
    const source=this.sources.get(file);
    if (!source || !Number.isSafeInteger(at) || at<0 || typeof filter!=='string' || filter.length>120) return;
    let indices;
    if (filter.trim()) {
      const hits=reuseReading(this.fileHits,JSON.stringify([file,undefined,'']),()=>this.inFile(file,[]));
      indices=this.resultIndices(hits.all,filter).indices;
    }
    const total=indices?.length ?? source.count;
    const size=8;
    const start=Math.floor(Math.min(at,Math.max(0,total-1))/size)*size;
    const rows=[];
    for (let i=start;i<Math.min(start+size,total);i++) {
      const index=indices ? indices[i] : i;
      const row=this.rows[source.start+index];
      const path=this.sectionPath(row.parents)?.label;
      rows.push({index,title:row.title.slice(0,180),line:row.line,
        level:row.parents?.length || 0,...(path && {path:path.slice(-240)})});
    }
    return {file,start,total,rows};
  }

  // The result picker only needs metadata. Example IDs point to a block in
  // the parent section, while type hits carry their declaration's row ID.
  resultRowId(hit) {
    return typeof hit==='string' ? parseInt(hit,10) : hit.id ?? hit;
  }

  // Siblings share the same immutable ancestor array. Updating a file gives
  // its new headings fresh keys, while unrelated edits can reuse this text.
  sectionPath(parents) {
    if (!parents?.length) return;
    let path=this.sectionPaths.get(parents);
    if (!path) {
      const label=parents.map(parent=>parent.title).join(' › ');
      path={label,key:normalize(label)};
      this.sectionPaths.set(parents,path);
    }
    return path;
  }

  // Page objects already own the lifetime of these rankings. Only materialize
  // titles for the visible picker rows; never render all intermediate pages.
  resultPage(request,at,filter='',anchor,edit=false) {
    if (!Number.isSafeInteger(at) || at<0 || typeof filter!=='string' || filter.length>120) return;
    // Editing a filter previews the original list. Keep its positions in
    // the worker so a new condition can widen the set without a second search.
    if (edit && !request.subset) return;
    const ranking=this.pageRankings.get(this.search(request).items);
    const ids=edit ? ranking.ranked : ranking.ids;
    if (!ids || at>=ids.length) return;
    if (anchor!==undefined && (!Number.isSafeInteger(anchor) || anchor<0 || anchor>=ids.length)) return;
    const indices=filter ? this.resultIndices(ids,filter).indices : undefined;
    const total=indices?.length ?? ids.length;
    if (at && at>=total) return;
    const start=at-at%12,rows=[];
    for (let i=start;i<Math.min(start+12,total);i++) {
      const index=indices ? indices[i] : i;
      const hit=ids[index];
      const row=this.rowFor(this.resultRowId(hit));
      const sectionPath=this.sectionPath(row.parents)?.label;
      const source=!edit && ranking.original ? ranking.original[index] : index;
      let line=row.line;
      if (ranking.lines) line=ranking.lines[source];
      else if (request.kind==='type' && hit.type) line+=hit.type.delta;
      else if (request.kind==='error') line=row.errors?.get(ranking.code)?.line ?? line;
      else if (request.kind==='backlink') line=row.links?.get(ranking.symbol)?.line ?? line;
      rows.push({at:index,title:row.title.slice(0,180),file:row.file,line,kind:row.kind,
        ...(sectionPath && {sectionPath})});
    }
    const result={start,rows,total,filter};
    if (edit) result.edit=true;
    if (anchor!==undefined) {
      result.anchor=anchor;
      result.retained=indices ? retainedRank(indices,anchor) : anchor;
    }
    if (request.kind==='example' && (edit || !request.subset) && ids.length>1 &&
        typeof ids[0]==='string' && !/(^|\s)#\d+(\s|$)/.test(filter))
      result.companions=this.suggestExamples(ids,filter,indices,anchor);
    return result;
  }

  suggestExamples(ids,filter,indices,anchor) {
    const {byName,byBlock,suggestions,recent}=this.exampleCompanions(ids);
    if (!filter) return anchor===undefined ? suggestions : suggestions.map(item=>({
      ...item,retained:retainedRank(byName.get(item.name).indices,anchor)
    }));
    return reuseReading(recent,JSON.stringify([filter,anchor]),()=>{
      // Complete only the trailing @prefix. Earlier names remain exact.
      const last=/(?:^|\s)@(\w*)$/.exec(filter);
      const complete=last && !byName.has(last[1]);
      const base=complete ? filter.slice(0,last.index).trim() : filter;
      const selected=complete ? (base ? this.resultIndices(ids,base).indices : undefined) : indices;
      const size=selected?.length ?? ids.length;
      const counts=new Map();
      for (let i=0;i<size;i++) {
        const index=selected ? selected[i] : i;
        for (const name of byBlock[index]) {
          if (complete && !name.startsWith(last[1])) continue;
          if (!counts.has(name)) counts.set(name,{name,count:0});
          const entry=counts.get(name);
          if (index===anchor) entry.retained=entry.count;
          entry.count++;
        }
      }
      const prefix=base ? base+' @' : '@';
      const used=new Set(base.split(/\s+/));
      return [...counts.values()].filter(({name,count})=>prefix.length+name.length<=120 &&
          (count<size || (complete && !used.has('@'+name))))
        .sort((a,b)=>b.count-a.count).slice(0,5)
        .map(entry=>({...entry,filter:prefix+entry.name}));
    });
  }

  // Build this only when the reader asks to narrow a set of examples.
  // Back/forward visits share the ranking's identity. Retain at most four
  // rankings and 64K blocks plus name occurrences across those rankings.
  // A larger active index stands alone until the next query.
  exampleCompanions(ids) {
    if (this.exampleFilter?.ids===ids) return this.exampleFilter;
    const recent=this.exampleFilters;
    let entry=recent.get(ids);
    if (entry) recent.delete(ids);
    else {
      entry=this.indexExampleNames(ids);
      let cost=entry.cost;
      for (const previous of recent.values()) cost+=previous.cost;
      while (recent.size && (recent.size>=4 || cost>65536)) {
        const oldest=recent.keys().next().value;
        cost-=recent.get(oldest).cost;
        recent.delete(oldest);
      }
    }
    recent.set(ids,entry);
    this.exampleFilter=entry;
    return entry;
  }

  indexExampleNames(ids) {
    const byName=new Map(),byBlock=[];
    for (const [i,id] of ids.entries()) {
      const names=[];
      byBlock.push(names);
      const {body}=this.rowFor(id);
      // Leave one character for the @ in the 120-character result filter.
      for (const [name] of body.matchAll(/\b[A-Za-z_]\w{1,118}\b/g)) {
        if (!this.symbols.has(name) && !/^CONFIG_\w+$/.test(name)) continue;
        let entry=byName.get(name);
        if (!entry) byName.set(name,entry={name,indices:[]});
        if (entry.indices.at(-1)===i) continue;
        entry.indices.push(i);
        names.push(entry.name);
      }
    }
    const suggestions=[];
    let cost=ids.length;
    for (const [name,{indices}] of byName) {
      cost+=indices.length;
      if (indices.length===ids.length) continue;
      suggestions.push({name,count:indices.length});
    }
    suggestions.sort((a,b)=>b.count-a.count);
    return {ids,byName,byBlock,cost,suggestions:suggestions.slice(0,5),recent:new Map()};
  }

  // Keep up to three inactive searches beside the current one. Charge both
  // the filtered positions and possible materialized IDs to the same budget.
  // Only the active search can exceed it. IDs are stable until clearResults.
  switchResultFilter(ids) {
    const parked=this.resultFilters;
    const next=parked.get(ids);
    if (next) parked.delete(ids);
    const previous=this.resultFilter;
    if (previous) {
      let cost=previous.ids.length;
      for (const row of previous.recent.values()) cost+=2*row.indices.length;
      if (cost<=65536) {
        previous.cost=cost;
        for (const entry of parked.values()) cost+=entry.cost;
        while (parked.size>=3 || cost>65536) {
          const oldest=parked.keys().next().value;
          cost-=parked.get(oldest).cost;
          parked.delete(oldest);
        }
        parked.set(previous.ids,previous);
      }
    }
    this.resultFilter=next ?? {ids,recent:new Map()};
  }

  resultIndices(ids,filter) {
    // A short history of typed prefixes makes backspacing and paging cheap.
    // Numeric jumps are absolute, so '#10' cannot narrow the result of '#1'.
    if (this.resultFilter?.ids!==ids) this.switchResultFilter(ids);
    const {recent}=this.resultFilter;
    // Keep @symbols case sensitive. A prefix of a symbol does not yield
    // a superset of its exact matches, so never refine from such a prefix.
    const examples=filter.includes('@') && typeof ids[0]==='string';
    const key=examples ? filter.trim().replace(/\s+/g,' ') : normalize(filter);
    return reuseReading(recent,key,()=>{
      const words=[],groups=[];
      let order;
      for (const term of key.split(' ')) {
        if (examples && term.startsWith('@')) {
          const entry=this.exampleCompanions(ids).byName.get(term.slice(1));
          if (!entry) return {indices:new Uint32Array()};
          if (Array.isArray(entry.indices)) entry.indices=Uint32Array.from(entry.indices);
          groups.push(entry.indices);
        } else if (!order && /^#\d+$/.test(term)) order=term;
        else words.push(term.toLowerCase());
      }
      // Walk the smallest posting list and binary-search the others.
      let candidates;
      if (!order) {
        groups.sort((a,b)=>a.length-b.length);
        candidates=groups.shift();
        if (candidates && !groups.length && !words.length) return {indices:candidates};
        if (!candidates) for (const [prefix,entry] of recent) {
          if (!prefix.includes('#') && !prefix.includes('@') && key.startsWith(prefix) &&
              (!candidates || entry.indices.length<candidates.length)) candidates=entry.indices;
        }
      }
      const indices=[];
      const start=order ? Number(order.slice(1))-1 : 0;
      const end=order ? Math.min(ids.length,start+1) : candidates?.length ?? ids.length;
      for (let i=start;i>=0 && i<end;i++) {
        const index=candidates ? candidates[i] : i;
        if (groups.some(group=>retainedRank(group,index)===undefined)) continue;
        if (!words.length) {indices.push(index);continue;}
        const hit=ids[index];
        const row=this.rows[this.resultRowId(hit)];
        const path=this.sources.get(row.file).pathKey;
        if (words.every(word=>row.name.includes(word) || path.includes(word) ||
            this.sectionPath(row.parents)?.key.includes(word))) indices.push(index);
      }
      return {indices:Uint32Array.from(indices)};
    });
  }

  // Keep the offsets we already pass while counting. This small cache is
  // separate so a search cannot evict the four active, filtered chapters.
  // At most 64 x 4096 uint32 offsets (1 MiB), never sent to the webview.
  countMatches(id,body,match,exact) {
    return reuseReading(this.firstHits,JSON.stringify([id,match,exact]),()=>{
      const re=matchPattern(match,exact);
      const first=re.exec(body)?.index;
      if (first===undefined) return;
      let total=1;
      const offsets=[first];
      while (re.test(body)) {
        if (++total<=4096) offsets.push(re.lastIndex-match.length);
      }
      return {first,total,offsets:total===offsets.length?Uint32Array.from(offsets):undefined};
    },64);
  }

  // Stepping, paging and returning to a chapter share worker-local offsets.
  // Keep no preview objects here. A selection larger than 2 MiB stands alone.
  positions(item,row,filter) {
    const key=JSON.stringify([item.id,item.match,item.point.exact,item.point.total]);
    const tables=this.positionTables;
    let current=tables.get(key);
    // Ordinary stepping has no need for the column picker. Only requests
    // with a filter (including the empty match-page filter) need this map.
    const needsColumns=filter!==undefined && tablesFor(row).length;
    if (current===this.active && current && (!filter || current.filtered?.filter===filter) &&
        !(needsColumns && current.tableCount && !current.columns)) return current;
    if (current) tables.delete(key);
    else {
      let offsets=this.firstHits.get(JSON.stringify([item.id,item.match,item.point.exact]))?.offsets;
      if (!offsets) {
        offsets=new Uint32Array(item.point.total);
        const re=matchPattern(item.match,item.point.exact);
        let i=0, match;
        while ((match=re.exec(row.body))) offsets[i++]=match.index;
        if (i!==offsets.length) return;
      }
      if (offsets.length!==item.point.total) return;
      const scopes=row.block ? {exampleCount:offsets.length} : markScopes(this.examplesFor(row),tablesFor(row),offsets);
      current={offsets,starts:lineStarts(row.body),...scopes};
    }
    if (needsColumns && current.tableCount && !current.columns) Object.assign(current,tableColumns(row,current));
    if (filter) matchingPositions(row,current,filter);
    current.bytes=current.offsets.byteLength+current.starts.byteLength+(current.foldedBytes || 0)+
      (current.lines?.byteLength || 0)+(current.inside?.byteLength || 0)+(current.columns?.byteLength || 0)+
      (current.rowStarts?.byteLength || 0)+8*(current.dataRows?.length || 0);
    if (current.recent) {
      const buffers=new Set();
      if (current.partition) for (const {ids} of current.partition.lists.values()) buffers.add(ids);
      for (const {ids} of current.recent.values()) buffers.add(ids);
      for (const ids of buffers) current.bytes+=ids.byteLength;
    }
    let bytes=current.bytes;
    for (const table of tables.values()) bytes+=table.bytes;
    while (tables.size && (tables.size>=4 || bytes>2*1024*1024)) {
      const oldest=tables.keys().next().value;
      bytes-=tables.get(oldest).bytes;
      tables.delete(oldest);
    }
    tables.set(key,current);
    this.active=current;
    return current;
  }

  // Rendered Markdown can omit punctuation, URLs and other hits.
  // Send source ranks for the visible window once, never infer them from
  // the order of marks in the DOM. Example hits are block-relative.
  markdownMatches(item) {
    if (!(item.point?.total>1) || typeof item.id!=='number' ||
        !item.markdown?.tokens.some(token=>Number.isInteger(token.offset) || token.tag==='pre')) return;
    const row=this.rowFor(item.id);
    if (!row || (!row.markdown && !row.file.endsWith('.rst'))) return;
    // Reuse the chapter's exact word boundaries, including a word cut
    // by the preview edge. Opening a result list must not evict chapters
    // already in use, even when it contains twenty first-hit previews.
    const limit=2048;
    const initial=item.point.at===0;
    let offsets=initial && this.firstHits.get(JSON.stringify([item.id,item.match,item.point.exact]))?.offsets;
    if (!offsets && initial && !row.markdown?.original) {
      const pattern=matchPattern(item.match,item.point.exact);
      pattern.lastIndex=item.point.offset;
      const matches=[];
      let hit;
      while (matches.length<limit && (hit=pattern.exec(item.preview))) matches.push(hit.index);
      return {first:0,matches};
    }
    if (!offsets) offsets=this.positions(item,row)?.offsets;
    if (!offsets) return;
    const begin=offsets[item.point.at]-item.point.offset;
    const first=initial ? 0 : occurrencesBefore(offsets,begin);
    const lastStart=begin+item.preview.length-item.match.length;
    const end=Math.min(first+limit,occurrencesBefore(offsets,lastStart+1));
    const matches=[];
    for (let i=first;i<end;i++) matches.push(offsets[i]-begin);
    return {first,matches};
  }

  // Ranks are absolute within the section. Transfer only the slice of
  // filtered ranks that can be clicked in this preview window.
  markScope(item,ranks,filter) {
    if (!ranks || !filter) return;
    const row=this.rowFor(item.id);
    const ids=row && this.positions(item,row,filter)?.filtered.ids;
    if (!ids) return;
    const first=occurrencesBefore(ids,ranks.first);
    const end=occurrencesBefore(ids,ranks.first+ranks.matches.length);
    return {first,ids:Array.from(ids.subarray(first,end))};
  }

  matchPage(item,at,filter='',anchor) {
    if (!item?.point || !Number.isSafeInteger(at) || at<0 || at>=item.point.total) return;
    if (typeof filter!=='string' || filter.length>120) return;
    if (anchor!==undefined && (!Number.isSafeInteger(anchor) || anchor<0 || anchor>=item.point.total)) return;
    const row=this.rowFor(item.id);
    const positions=row && this.positions(item,row,filter);
    if (!positions) return;
    const {starts,offsets}=positions;
    const ids=filter ? positions.filtered.ids : undefined;
    const total=ids?.length ?? offsets.length;
    if (at && at>=total) return;
    const size=12,start=at-at%size,rows=[];
    for (let i=start;i<Math.min(start+size,total);i++) {
      const index=ids ? ids[i] : i;
      const offset=offsets[index],end=offset+item.match.length;
      const {line,column}=sourcePoint(starts,offset);
      const col=positions.columns?.[index];
      const record=col && row.markdown ? pipeRow(row,positions,line) : dataRow(positions,index);
      rows.push({at:index,line:row.line+line,column,
        ...(record && {context:companionCell(row.body,record,col)}),
        // Identical values can occur side by side. A single section may
        // also have different headers at the same ordinal in two tables.
        ...(col && positions.options.length>1 && {field:col,heading:record?.headers[col-1]}),
        ...matchSnippet(row.body,starts,line,offset,end,record,col)});
    }
    const result={start,rows,total,filter};
    if (positions.options?.length>1) {
      result.columns=positions.options;
      const counts=(filter ? positions.filtered.columnCounts : undefined) ?? positions.columnCounts;
      result.columnCounts=[...counts.values()];
    }
    if (positions.inside) {
      if (positions.exampleCount) result.exampleCount=positions.exampleCount;
      if (positions.tableCount) result.tableCount=positions.tableCount;
      if (filter) result.scopeCounts=positions.filtered.counts;
    }
    if (anchor!==undefined) {
      result.anchor=anchor;
      result.retained=ids ? retainedRank(ids,anchor) : anchor;
    }
    return result;
  }

  occurrence(item,at,inSection=false,filter='') {
    if (!item || !Number.isInteger(at) || at<0 || at>=(item.point?.total ?? 1) ||
        typeof filter!=='string' || filter.length>120) return;
    // Keep the full mapping in the worker. A filtered step needs a single
    // request even across pages. Source commands still use the absolute at.
    if (filter) {
      if (!item.point) return;
      const row=this.rowFor(item.id);
      const positions=row && this.positions(item,row,filter);
      if (!positions) return;
      const ids=positions.filtered.ids;
      if (at>=ids.length) return;
      const hit=this.occurrence(item,ids[at],inSection);
      if (hit) return {...hit,narrow:{filter,at,total:ids.length}};
      return;
    }
    const row=this.rowFor(item.id);
    if (!row || (!item.point && !row.block && !item.expandable)) return;
    if (item.point && !this.positions(item,row)) return;
    const point=item.point && {...item.point,at};
    const offset=point ? this.active.offsets[at] : 0;
    const position=point && sourcePoint(this.active.starts,offset);
    // Cache the absolute hit, never its rank in a filtered list. Source
    // links and live build comparisons are resolved outside the index.
    const {block,section}=row;
    const showParent=block && inSection;
    const whole=Boolean(inSection && item.expandable);
    const key=JSON.stringify([item.id,item.match,point?.exact,at,point?.firstLine,showParent ? 'example' : whole]);
    return reuseReading(this.contexts,key,()=>{
      if (!showParent) return this.preview(item.id,item.match,offset,point,position,{whole});

      // Translate the example offset into the parent section directly.
      const location={line:block.first+(position?.line || 0),column:position?.column ?? 0};
      const context=this.preview(section,item.match,block.from+offset,point,location,{focus:block});
      return {...context,id:item.id,inSection:true};
    });
  }

  // Build once on the first directory wildcard. Only direct children of
  // indexed folders can match. No filesystem walks or generated files.
  rstGlob(file,pattern) {
    if (!/^\/?(?:[\w.-]+\/)*\*$/.test(pattern)) return;
    const prefix=pattern.slice(0,-1);
    const base=prefix.startsWith('/') ? 'doc' : path.posix.dirname(file);
    const directory=path.posix.join(base,prefix || '.').replace(/\/$/,'');
    if (directory!=='doc' && !directory.startsWith('doc/')) return;
    if (!this.rstDirectories) {
      const directories=new Map();
      for (const [name,source] of this.sources) {
        if (source.kind!=='doc' || !source.count || !/\.(?:md|rst)$/.test(name)) continue;
        const parent=path.posix.dirname(name);
        if (!directories.has(parent)) directories.set(parent,new Map());
        const files=directories.get(parent);
        const stem=path.posix.parse(name).name;
        files.set(stem,files.has(stem) ? null : name);
      }
      this.rstDirectories=directories;
    }
    const files=this.rstDirectories.get(directory);
    if (!files || files.size>contentsLimit+1) return;
    const links=[];
    for (const stem of [...files.keys()].sort()) {
      const name=files.get(stem);
      if (!name || name===file) continue;
      links.push({chapter:this.chapter(name),label:prefix+stem});
    }
    return links;
  }

  // File-relative section numbers survive shifts in unrelated chapters.
  chapter(file,index=this.sources.get(file).firstHeading ?? 0) {
    const row=this.rows[this.sources.get(file).start+index];
    return {file,index,title:row.title.slice(0,180),line:row.line};
  }

  // Search previews carry only nearby destinations. The full outline is
  // fetched on demand. Do not repeat a directory, inline link or breadcrumb.
  addReadingLinks(item) {
    if (!item.outline || item.edition==='missing' || item.referenceOnly || (item.clipped && !item.expandable)) return;
    const {file,outline:{index,total}}=item;
    const visible=new Set(item.parents?.map(parent=>parent.index));
    for (const token of item.markdown?.tokens ?? []) {
      if (token.contents || token.generated) return;
      if (token.chapter?.file===file) visible.add(token.chapter.index);
    }
    const start=Math.max(this.sources.get(file).firstHeading ?? 0,index-1);
    const links=[];
    for (let at=start;at<total && at<start+9 && links.length<8;at++) {
      if (at!==index && !visible.has(at)) links.push(this.chapter(file,at));
    }
    if (links.length) item.reading=links;
  }

  // Parent headings without prose still need a destination when opened
  // from a bookmark, search result or an in-manual link. Use only direct
  // children and leave the complete tree to the outline.
  sectionLinks(row,id,source,markdown) {
    const {tokens}=markdown;
    const tag=tokens[0]?.tag;
    if (!/^h[1-6]$/.test(tag) || tokens.at(-1)?.tag!==tag || tokens.at(-1).nesting!==-1) return markdown;
    const parent=id-source.start;
    const links=[];
    for (let index=parent+1;index<source.count && links.length<12;index++) {
      const child=this.rows[source.start+index];
      if (child.depth<=row.depth) break;
      if (child.parents?.at(-1)?.index!==parent) continue;
      links.push(this.chapter(row.file,index));
    }
    if (!links.length) return markdown;
    const expanded=[...tokens,{tag:'ul',nesting:1}];
    for (const chapter of links) {
      expanded.push({tag:'li',nesting:1},{tag:'a',nesting:1,chapter},
        {text:chapter.title,generated:true},{tag:'a',nesting:-1},{tag:'li',nesting:-1});
    }
    expanded.push({tag:'ul',nesting:-1});
    return {...markdown,tokens:expanded};
  }

  rstChapter(file,role,content) {
    if (role==='glob') return this.rstGlob(file,content);
    if (role==='doxygengroup') {
      // Resolve only groups belonging to one header. A header save also
      // invalidates this reverse index and all cached RST windows.
      if (!this.rstGroups) {
        const groups=new Map();
        for (const [file,source] of this.sources) {
          if (!source.groups) continue;
          for (const [id,group] of source.groups)
            groups.set(id,groups.has(id) ? null : {id,file,total:group.indices.length});
        }
        this.rstGroups=groups;
      }
      return this.rstGroups.get(content);
    }
    const named=/^([^<>]+?)\s*<([^<>]+)>$/.exec(content);
    const target=(named?.[2] ?? content).trim();
    let index;
    if (role==='ref') {
      if (!this.rstTargets) {
        const targets=new Map();
        for (const [path,source] of this.sources) {
          if (source.kind!=='doc' || !source.anchors) continue;
          for (const anchor of source.anchors) {
            for (const label of anchor.labels) {
              // Duplicate labels must never resolve by scan order.
              targets.set(label,targets.has(label) ? null : {file:path,index:anchor.index});
            }
          }
        }
        this.rstTargets=targets;
      }
      const entry=this.rstTargets.get(target.toLowerCase());
      if (!entry) return;
      file=entry.file;
      index=entry.index;
    } else {
      if (!target || /[:\\?#%<>]/.test(target) || target.startsWith('//')) return;
      const base=target.startsWith('/') ? 'doc' : path.posix.dirname(file);
      const name=path.posix.join(base,target);
      if (!name.startsWith('doc/')) return;
      const files=/\.(?:rst|md)$/.test(name) ? [name] : [name+'.rst',name+'.md'];
      const destinations=new Set(files.map(f=>this.locales?.links.get(f) || f));
      const matches=[...destinations].filter(f=>this.sources.get(f)?.kind==='doc' && this.sources.get(f).count);
      if (matches.length!==1) return;
      file=matches[0];
    }
    return {chapter:this.chapter(file,index),caption:named?.[1]};
  }

  // Build headings only for files targeted by a fragment. The map holds
  // file-relative row numbers, so edits before this file do not shift them.
  markdownHeadings(source) {
    if (source.headings) return source.headings;
    const headings=new Map(), suffixes=new Map();
    for (let i=0;i<source.count;i++) {
      const row=this.rows[source.start+i];
      if (!row.markdown?.ranges[0]?.heading) continue;
      const slug=row.title.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu,'').replace(/\s/g,'-');
      let key=slug, n=suffixes.get(slug) ?? 0;
      while (headings.has(key)) key=slug+'-'+(++n);
      suffixes.set(slug,n);
      headings.set(key,i);
    }
    source.headings=headings;
    return headings;
  }

  // A qualified link names one file, unlike :ref: which is project-wide.
  // Only explicit labels attached to a section can open it in the reader.
  rstHeadings(source) {
    if (source.headings) return source.headings;
    const labels=new Map();
    for (const {labels:names,index} of source.anchors) {
      for (const name of names) labels.set(name,labels.has(name) ? null : index);
    }
    source.headings=labels;
    return labels;
  }

  chapterLinks(row,markdown) {
    if (!markdown?.links.length) return markdown;
    const {localResource}=require('./manualMarkdownLinks');
    const targets=new Map();
    for (const href of markdown.links) {
      if (targets.has(href)) continue;
      const target=localResource(row,href);
      if (target?.kind!=='document') continue;
      const file=this.locales?.links.get(target.file) || target.file;
      const source=this.sources.get(file);
      if (source?.kind!==row.kind || !source.count) continue;
      const {fragment}=target;
      let index=source.firstHeading ?? 0;
      if (fragment) {
        const name=fragment.toLowerCase();
        if (file.endsWith('.md') || source.edition) index=this.markdownHeadings(source).get(name);
        else if (file.endsWith('.rst') && source.anchors && !/^l[1-9]\d*$/.test(name))
          index=this.rstHeadings(source).get(name);
        else continue;
        if (!Number.isInteger(index)) continue;
      }
      targets.set(href,this.chapter(file,index));
    }
    if (!targets.size) return markdown;
    // Parsed windows may survive a save to the link target. Decorate only
    // the current index snapshot, never the parser's shared token objects.
    const tokens=markdown.tokens.map(token=>{
      if (token.tag!=='a' || token.nesting!==1) return token;
      const chapter=targets.get(markdown.links[token.index]);
      return chapter ? {...token,chapter} : token;
    });
    return {...markdown,tokens};
  }

  previewLinks(row,formatted,preview,begin) {
    const cached=formatted && this.windowLinks.get(formatted);
    if (cached) return cached;
    const {body,title}=row;
    const references = new Set(), settings = new Set();
    for (const token of preview.matchAll(/\b[A-Za-z_]\w{1,119}\b/g)) {
      const name=token[0], at=begin+token.index;
      // An excerpt may start or end in the middle of a longer identifier.
      if ((at && /\w/.test(body[at-1])) || /\w/.test(body[at+name.length] || '')) continue;
      const config=/^CONFIG_\w+$/.test(name);
      if (config) settings.add(name);
      if (references.size<16 && name!==title && (config || this.symbols.has(name))) references.add(name);
    }
    const result={references:[...references],settings:[...settings],apis:formatted ? new Map() : undefined};
    if (formatted) {
      result.markdown=this.chapterLinks(row,formatted.markdown);
      this.windowLinks.set(formatted,result);
    }
    return result;
  }

  // The example is not restricted to the first sixteen links in the prose.
  exampleLinks(code) {
    const names=new Set();
    for (const [name] of code.matchAll(/\b[A-Za-z_]\w{1,119}\b/g))
      if (this.symbols.has(name)) names.add(name);
    return [...names].map(name=>({name,total:this.duplicates.get(name) || 1}));
  }

  preview(id,match,found,point,position,{focus,whole=false}={}) {
    const row=this.rowFor(id);
    const {kind,file,title,line,body,depth,block,section,group,errors,types,isr,dependencies}=row;
    const location=position ? line+position.line : kind==='api' ? line : lineAt(body,found,line);
    if (point) point.column=position?.column ?? found-body.lastIndexOf('\n',found-1)-1;
    // Leave enough room on either side of the entire selected example.
    const rst=!block && !focus && !row.markdown && kind==='doc' && file.endsWith('.rst');
    const expandable=!block && !focus && (rst || (row.markdown && !row.markdown.oversized)) &&
      body.length>previewLimit && body.length<=sectionLimit;
    const expanded=whole && expandable;
    const limit=expanded ? body.length : focus ? Math.max(previewLimit,focus.end-focus.start+1200) : previewLimit;
    let formatted = !block && row.markdown && require('./manualMarkdown').markdownWindow(row,found,limit);
    const anchor=focus ? focus.start : found;
    const tables=rst ? tablesFor(row) : [];
    // A late match (e.g. an errno) still needs the declaration and all
    // preceding fields to render a complete API card.
    const fits=(rst || focus || kind==='api') && body.length<=limit;
    let page,begin=formatted?.begin ?? (block || expanded || fits ? 0 : Math.max(0,anchor-600));
    if (tables.length && body.length>limit) {
      page=tablePage(tables,found);
      // Keep the prose surrounding a small table in view. Anchor at the
      // chapter end once for all hits near it, including hits outside cells.
      if (page && page.end-page.begin<=limit && page.first===page.table.head && page.last===page.table.rows.length) {
        begin=Math.max(0,page.begin-600,page.end-limit);
        page=undefined;
      }
      begin=page?.begin ?? Math.min(begin,body.length-limit);
    }
    // Even an unformatted Markdown excerpt needs its original quote
    // markers. A standalone example already has section-relative offsets.
    const sourceBody=block ? body : row.markdown?.original ?? body;
    const preview=formatted?.preview ?? sourceBody.slice(begin,page?.end ?? begin+limit);
    const complete = !begin && body.length === preview.length;
    const examples=kind==='api' ? [] : block ? [blockPreview(body,block,point ? found : undefined)]
      : codeExamples(this.examplesFor(row),preview,begin,point ? found-begin : -1,rst);
    if (rst) {
      // A hit on an example directive exposes its source instead of a
      // card. Reuse only the same fragment with the same visible cards.
      // A full section and its leading excerpt both start at offset zero.
      const key=[id,begin,preview.length,...examples.map(sample=>sample.start)].join(':');
      formatted=reuseReading(this.rstWindows,key,()=>rstWindow(body,preview,begin,examples,tables,page,
        (role,content)=>this.rstChapter(file,role,content),
        (start,length)=>{
          if (start+length<body.length && body[start+length]!=='\n') return false;
          if (!this.rstMarkup.has(row)) this.rstMarkup.set(row,rstMarkupLines(body));
          return this.rstMarkup.get(row).has(start);
        }));
    }
    const {references,settings,apis,markdown}=this.previewLinks(row,formatted,preview,begin);
    for (const sample of examples) {
      let links=apis?.get(sample.start);
      if (!links) {
        links=this.exampleLinks(sample.code);
        apis?.set(sample.start,links);
      }
      if (links.length) sample.apis=links;
    }
    const declaration = kind === 'api' && complete ? row.signatureLength : -1;
    // A cut-off parameter or return-code list must not look authoritative.
    const summary = declaration > 0 ? apiExcerpt(body,declaration,found) : '';
    const source=this.sources.get(file);
    const prose=formatted?.summary;
    const hit=prose ? prose.toLowerCase().indexOf(match) : -1;
    // A directive or code sample can match only in the original RST.
    const snippet=prose && (!rst || hit>=0) ? excerpt(prose,hit) : summary || excerpt(body,found);
    return {id, kind, file, title:title.slice(0,180), line:location, match,
      ...((row.edition || source.edition) && {edition:row.edition || source.edition,version:row.version || source.version}),
      ...(source.referenceOnly && {referenceOnly:true}),
      ...(group && {group}),
      ...(kind==='api' && this.backlinks.has(title) && {backlinks:this.backlinks.get(title)}),
      ...(types && {signatureTypes:types.map(type=>type.name)}),
      ...(isr && {isr}),
      ...(dependencies && {dependencies}),
      ...(errors && {errorCodes:[...errors.keys()]}),
      ...(row.parents && {parents:row.parents}),
      ...(source.count>1 && {outline:{index:(section ?? id)-source.start,total:source.count,depth}}),
      ...(point && {point:{firstLine:location,...point,offset:found-begin}}),
      snippet,preview,references,
      ...(expandable && {expandable:true}),
      ...(expanded && {inSection:true}),
      ...(settings.length && {settings}),
      ...(formatted?.tableRows && {tableRows:formatted.tableRows}),
      ...(markdown && {markdown:kind==='doc' && complete && !block ? this.sectionLinks(row,id,source,markdown) : markdown}),
      ...(examples.length && {examples}),
      ...(focus && {currentExample:examples.findIndex(sample=>sample.start===focus.start-begin)}),
      ...(declaration>0 && {declaration}),...(!complete && {clipped:true})};
  }
}

async function collect(index, {root, extension, chinese}, progress) {
  const {ManualLocales,languageDirectory}=require('./manualLocales');
  const locales=index.locales=new ManualLocales(chinese);
  const suffix = chinese ? '.md' : '.en.md';
  const guides = (await fs.readdir(path.join(extension, 'guides'))).filter(file =>
    chinese ? file.endsWith('.md') && !file.endsWith('.en.md') : file.endsWith(suffix));
  for (const file of ['GETTING_STARTED'+suffix, ...guides.map(name=>'guides/'+name)]) {
    index.add('guide',file,await fs.readFile(path.join(extension,file),'utf8'));
  }
  if (!root) return;
  progress();
  index.editions = await require('./manualEditions').loadEditions(chinese);
  const dirs = ['include/zephyr','doc'];
  const realRoot = await fs.realpath(root);
  const pending = [];
  let bytes = 0, last = Date.now();
  const read = async file => {
    const full = path.join(root,file);
    try {
      const info = await fs.stat(full);
      if (info.size > fileLimit || bytes + info.size > byteLimit) {index.partial = true;return;}
      bytes += info.size;
      return await fs.readFile(full,'utf8');
    } catch { index.partial = true; }
  };
  async function flush() {
    const files = pending.splice(0);
    const texts = await Promise.all(files.map(read));
    for (const [i,file] of files.entries()) {
      if (texts[i] !== undefined) index.add(file.endsWith('.h')?'api':'doc',file,texts[i]);
    }
    if (Date.now()-last >= 350) {last = Date.now();progress();}
  }
  async function append(files) {
    for (const file of files) {
      pending.push(file);
      if (pending.length === 12) await flush();
      if (index.files >= 5000 || bytes >= byteLimit || index.rows.length >= rowLimit) {
        index.partial = true;
        return false;
      }
    }
    return true;
  }
  // Only parallel language trees need to wait for sibling directories.
  // Stream ordinary chapters and headers as before, without reading translations twice.
  const translations=[];
  const candidateLimit=5000*4; // One original and up to three explicit editions.
  for (const dir of dirs) {
    let entries;
    try {
      const full = path.join(root,dir);
      const relative = path.relative(realRoot,await fs.realpath(full));
      if (relative.startsWith('..') || path.isAbsolute(relative)) {index.partial = true;continue;}
      entries = await fs.readdir(full,{withFileTypes:true});
      entries.sort((a,b)=>a.name.localeCompare(b.name,'en'));
    } catch { index.partial = true;continue; }
    const docs=dir==='doc' || dir.startsWith('doc/');
    const files=docs && languageDirectory.test(dir+'/') ? translations : [];
    for (const entry of entries) {
      const file = dir+'/'+entry.name;
      if (entry.isDirectory() && manualDirectory(file)) {
        if (dirs.length < 4096) dirs.push(file);
        else index.partial = true;
      }
      // Website error pages and the PDF-only contents are not handbook chapters.
      if (file==='doc/404.rst' || file==='doc/index-tex.rst' || file==='doc/develop/west/west-not-found.rst') continue;
      if (!entry.isFile() || !(docs ? /\.(rst|md)$/.test(file) : file.endsWith('.h'))) continue;
      if (files.length<candidateLimit) files.push(file);
      else index.partial=true;
    }
    if (files!==translations && !await append(docs ? locales.select(files) : files)) return;
  }
  if (!await append(locales.select(translations))) return;
  await flush();
}

// One worker per open manual. The host never copies the complete documentation
// into a webview. Only the requested page crosses the worker boundary.
if (parentPort && workerData?.task === 'zephyr-view:manual') {
  const index = new ManualIndex();
  let request = workerData.request;
  let scanning = true, updating = false;
  const dirty = new Set();
  // A Markdown window owns immutable source, tokens and resource URLs.
  // Keep only its identity across messages. Both the host and the reader
  // must still have the window (rapid F3 can overtake an earlier reply).
  const windows=new WeakMap(), delivered=new Map();
  let serial=0;
  function readingItem(item,shown,keepScope) {
    if (!item.markdown) {
      delivered.delete(item.id);
      return item;
    }
    // Matching a fence can expose raw text in place of a card. Give the
    // changed set of visible examples a fresh ID, even on rapid F3 presses.
    const cards=item.examples?.map(sample=>sample.start).join(',');
    const cached=windows.get(item.markdown);
    if (!cached || cached.cards!==cards) windows.set(item.markdown,{cards,windowId:++serial});
    const {windowId}=windows.get(item.markdown);
    const prior=delivered.get(item.id);
    const reuse=shown===windowId && prior?.windowId===windowId;
    const ranks=reuse ? prior.ranks : !scanning && index.markdownMatches(item);
    delivered.set(item.id,{windowId,ranks});
    if (ranks && item.narrow && !(reuse && keepScope)) {
      item={...item,markScope:index.markScope(item,ranks,item.narrow.filter)};
    }
    if (!reuse) {
      if (ranks) return {...item,windowId,markdown:{...item.markdown,ranks}};
      return {...item,windowId};
    }
    const {markdown,preview,examples,...location}=item;
    if (examples) location.exampleOffsets=examples.map(sample=>sample.active ?? null);
    return {...location,windowId};
  }
  let visibleBooks;
  const reply = () => {
    if (updating || dirty.size) return;
    const results=index.search(request);
    visibleBooks=results.catalog?.entries;
    delivered.clear();
    const items=results.items.map(item=>readingItem(item));
    parentPort.postMessage({...results,items,loading:scanning,sequence:request.sequence});
  };
  async function flushChanges() {
    if (scanning || updating) return;
    updating = true;
    // Saves during the first scan or another update are coalesced. Never
    // attach a newer request sequence to results from the old file.
    while (dirty.size) {
      const [file] = dirty;
      dirty.delete(file);
      const updated = await index.updateFile(workerData.root,file).catch(()=>false);
      if (!updated) return parentPort.postMessage({rebuild:true});
    }
    updating = false;
    reply();
    index.prepare().catch(()=>{index.preparing=undefined;});
  }
  const failed = error => parentPort.postMessage({error:error.message});
  parentPort.on('message', ({changed,...next}) => {
    if (next.type==='catalogOutline') {
      if (updating || dirty.size || next.sequence!==request.sequence) return;
      const book=visibleBooks?.[next.slot];
      if (!book) return;
      const page=index.catalogOutline(book.file,next.filter,next.at);
      if (page) parentPort.postMessage({type:next.type,sequence:next.sequence,ticket:next.ticket,...page});
      return;
    }
    if (next.type==='resolveBookmark') {
      if (next.sequence!==request.sequence) return;
      const loading=scanning || updating || dirty.size>0;
      const chapter=updating || dirty.size ? undefined : resolveBookmark(index,next.entry);
      parentPort.postMessage({type:'bookmarkTarget',key:next.entry.key,sequence:next.sequence,chapter,loading});
      return;
    }
    if (next.type==='exampleApi') {
      if (scanning || updating || dirty.size || next.sequence!==request.sequence) return;
      const declaration=index.declaration(next.name,next.choice);
      if (declaration) parentPort.postMessage({...next,declaration});
      return;
    }
    if (next.type==='occurrence' || next.type==='matchPage' || next.type==='resultPage') {
      if (scanning || updating || dirty.size || next.sequence!==request.sequence) return;
      if (next.type==='resultPage') {
        const page=index.resultPage(request,next.at,next.filter,next.anchor,next.edit);
        if (page) parentPort.postMessage({type:'resultPage',sequence:request.sequence,...page});
        return;
      }
      const original=index.search(request).items.find(item=>item.id===next.id);
      if (next.type==='matchPage') {
        const page=index.matchPage(original,next.at,next.filter,next.anchor);
        const prior=delivered.get(next.id);
        if (page && prior?.ranks && next.windowId===prior.windowId) {
          page.markScope=index.markScope(original,prior.ranks,next.filter);
        }
        if (page) parentPort.postMessage({type:'matchPage',sequence:request.sequence,id:next.id,...page});
        return;
      }
      const item=index.occurrence(original,next.at,next.inSection===true,next.filter);
      if (item) parentPort.postMessage({type:'occurrence',sequence:request.sequence,item:readingItem(item,next.windowId,next.keepScope)});
      return;
    }
    request = next;
    if (changed) {
      dirty.add(changed);
      flushChanges().catch(failed);
    } else reply();
  });
  collect(index,workerData,reply).then(()=>{scanning=false;return flushChanges();}).catch(failed);
}

module.exports = {ManualIndex, collect};
