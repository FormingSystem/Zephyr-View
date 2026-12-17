'use strict';

// Loaded only by the handbook worker. HTML from a checkout is always text.
const MarkdownIt = require('markdown-it');
// Keep entity and escape tokens separate. Joining them with ordinary text
// discards the source spelling needed for accurate search highlights.
const md = new MarkdownIt({html:false, linkify:false, maxNesting:32}).disable('text_join');

// Chinese labels often end in punctuation with no space before the next
// word, e.g. **电源管理（PM）**指 or **注意：**Arm. Relax only those double
// asterisk boundaries on this parser. Markdown-it still handles escaping,
// nesting and pairing, and all offsets refer to the unmodified source.
md.inline.State=class extends md.inline.State {
  scanDelims(start,canSplitWord) {
    const run=super.scanDelims(start,canSplitWord);
    if (run.length!==2 || this.src[start]!=='*') return run;
    const before=this.src[start-1],after=this.src[start+2];
    if ('）】》」』。！？：'.includes(before) || ('…”’`)'.includes(before) && /\p{Script=Han}/u.test(after))) {
      run.can_close=true;
    }
    if ('（【《「『…“‘`(['.includes(after) && /\p{Script=Han}/u.test(before)) run.can_open=true;
    return run;
  }
};

// Recognize only attribute-free breaks in normal table text. The parser
// keeps code, escaped punctuation and decoded entities in separate tokens.
const cellBreak=/<br[ \t]*\/?>/gi;
const groupLimit=8192;
const tokenLimit=4096;
const containers = new Set([
  'p','h1','h2','h3','h4','h5','h6','blockquote','ol','ul','li',
  'table','thead','tbody','tr','th','td','em','strong','s','a'
]);

function lineOffsets(source) {
  const starts=[0];
  for (let i=source.indexOf('\n');i>=0;i=source.indexOf('\n',i+1)) starts.push(i+1);
  return starts;
}

// Retain source offsets only. Cut large tables at actual Markdown row
// boundaries, keeping both the response size and the cell count bounded.
function tableSlices(tokens,index,starts,base,end) {
  const header=starts[tokens[index].map[0]]-base;
  const slices=[];
  let columns=0,rows=0,first,part,i=index+1;
  for (;tokens[i].type!=='table_close';i++) {
    const token=tokens[i];
    if (token.type==='th_open') columns++;
    if (token.type!=='tr_open' || token.map[0]<tokens[index].map[0]+2) continue;
    const start=starts[token.map[0]]-base;
    const stop=Math.min(end,(starts[token.map[1]] ?? base+end)-base);
    first ??=start;
    if (!part || stop-part.start+first-header>groupLimit || rows-part.before>=32 ||
        (rows-part.before+1)*columns>256) {
      part={start,before:rows};
      slices.push(part);
    }
    part.end=stop;
    part.last=++rows;
  }
  return {slices,first,rows,oversized:i-index+1>tokenLimit};
}

// An individual step can span several screens. Start continuations only
// at direct paragraphs with the same indentation as the list marker.
// Replacing those spaces for display keeps all source offsets unchanged.
function stepSlices(tokens,index,source,starts,base,end) {
  const start=starts[tokens[index].map[0]];
  const marker=/^ {0,3}(?:[-+*]|\d{1,9}[.)]) {1,4}(?=\S)/.exec(source.slice(start,start+20))?.[0];
  if (!marker) return;
  const indent=' '.repeat(marker.length);
  const parts=[{start:start-base,end}];
  for (let i=index+1;tokens[i].level>1;i++) {
    const token=tokens[i];
    if (token.level!==2 || token.type!=='paragraph_open') continue;
    const at=starts[token.map[0]];
    if (at<=start || !source.startsWith(indent,at) || /\s/.test(source[at+indent.length])) continue;
    parts.at(-1).end=at-base;
    parts.push({start:at-base,end,marker});
  }
  return parts;
}

// Reuse the parser's list and fence boundaries. Only offer copying if the
// logical code maps back to complete source lines without tab expansion.
function fencedExample(token,source,starts,line,limit,quotes,markers) {
  const [opening,last]=token.map;
  const first=opening+1, closing=last-1, base=starts[line];
  if (closing<=first || starts[closing]-starts[first]-1>limit) return;
  const info=token.info.trim();
  const language=/^([\w.+-]*)(?:\s+(?:[\w-]+=.+|\{.*\}))?$/.exec(info)?.[1]
    ?? /^\{\s*\.([\w+-]+)(?:\s+[^}]*)?\}$/.exec(info)?.[1];
  if (language===undefined) return;
  // An unclosed fence consumes its last source line as content.
  const lines=token.content.replace(/\n$/,'').split('\n');
  if (lines.length!==closing-first) return;
  // Accept exactly the enclosing blockquotes, including when a list item
  // starts before a quote. Never infer quote depth from the code itself.
  const marked=[];
  function prefix(at,text) {
    let count=0;
    for (let i=text.indexOf('>');i>=0;i=text.indexOf('>',i+1)) {
      marked.push(at-base+i);
      count++;
    }
    return count===quotes;
  }
  if (quotes) {
    const header=source.slice(starts[opening],starts[first]-1);
    const at=header.indexOf(token.markup);
    if (at<0 || !prefix(starts[opening],header.slice(0,at))) return;
  }
  const prefixes=[];
  for (const [i,text] of lines.entries()) {
    const at=starts[first+i],raw=source.slice(at,starts[first+i+1]-1);
    const n=raw.length-text.length;
    const leading=raw.slice(0,n);
    if (!raw.endsWith(text) || !/^[ \t>]*$/.test(leading) || !prefix(at,leading)) return;
    prefixes.push(n);
  }
  // A trailing empty quoted line can make an unclosed token look complete.
  const tail=source.slice(starts[closing],starts[last]===undefined ? source.length : starts[last]-1);
  const close=/^([ \t>]*)(`+|~+)[ \t]*$/.exec(tail);
  if (!close || !close[2].startsWith(token.markup) || !prefix(starts[closing],close[1])) return;
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (!lines.length) return;
  markers.push(...marked);
  const indent=prefixes[0];
  return {start:starts[opening]-base,end:(starts[last] ?? source.length)-base,
    from:starts[first]-base,to:starts[first+lines.length]-1-base,first:first-line,language,indent,
    ...(prefixes.some(n=>n!==indent) && {prefixes})};
}

function cellLabel(content,env) {
  if (!/[<\[`*_~&\\]/.test(content)) return content;
  const parts=md.parseInline(content,env)[0].children;
  return parts.map(part=>part.type==='text' ? part.content.replace(cellBreak,' ') : part.content)
    .join('');
}

function columnLabel(content,env) {
  // Render formatting and references once per heading. The picker uses
  // the same visible words as the table, with no destination URLs.
  return cellLabel(content,env).trim().replace(/\s+/g,' ').slice(0,64);
}

// The block pass knows about fences, Setext headings and reference definitions
// outside the current section. Do not retain a whole parser tree in the index.
function indexMarkdown(text, fallback, emit, exampleLimit) {
  const source = text.replace(/\r\n?/g,'\n');
  const starts = lineOffsets(source);
  const tokens = [], env = {};
  md.block.parse(source,md,env,tokens);
  let title=fallback, heading=false, depth=0, line=0, ranges=[], examples=[], tables=[], quotes=0;
  const markers=[];

  function flush(end) {
    const original=source.slice(starts[line],end).replace(/\n$/,'');
    // Search the chapter and its examples on the same column grid. Only
    // quoted fences need a separate copy of the original for rendering.
    let body=original;
    if (markers.length) {
      const parts=[];
      let from=0;
      for (const i of markers) {
        parts.push(original.slice(from,i),' ');
        from=i+1;
      }
      parts.push(original.slice(from));
      body=parts.join('');
    }
    if (examples.length) examples.at(-1).end=Math.min(examples.at(-1).end,body.length);
    const oversized=ranges.some(range=>range.table?.oversized);
    if (body.trim()) emit({title,heading,depth,line:line+1,body,markdown:{ranges,references:env.references,oversized,examples,
      ...(tables.length && {tables}),...(markers.length && {original})}});
    ranges=[];
    examples=[];
    tables=[];
    markers.length=0;
  }

  let longList;
  for (const [i,token] of tokens.entries()) {
    // Markdown numbers consecutive ordered items from the first marker.
    // A later item can be written as "1." even when it displays as step 20.
    if (longList && token.level===1 && token.type==='list_item_open') {
      const [first,last]=token.map;
      const number=longList.ordered ? longList.next++ : undefined;
      const start=starts[first]-starts[line],end=(starts[last] ?? source.length)-starts[line];
      const range={start,end,grouped:true,number};
      if (end-start>groupLimit) range.parts=stepSlices(tokens,i,source,starts,starts[line],end);
      ranges.push(range);
    }
    if (!token.level) longList=undefined;
    if (token.tag==='blockquote') quotes+=token.nesting;
    if (token.type==='fence') {
      const block=fencedExample(token,source,starts,line,exampleLimit,quotes,markers);
      if (block) examples.push(block);
    }
    // Remember actual pipe-table blocks, including tables inside lists and
    // block quotes. Pipes in a fenced example never produce a table token.
    if (token.type==='table_open') {
      const [first,last]=token.map;
      const headers=[];
      for (let j=i+1;j<tokens.length && tokens[j].type!=='thead_close';j++) {
        if (tokens[j].type==='inline') headers.push(columnLabel(tokens[j].content,env));
      }
      tables.push({from:starts[first]-starts[line],to:(starts[last] ?? source.length)-starts[line],
        bodyFrom:(starts[first+2] ?? source.length)-starts[line],headers,quotes});
    }
    if (token.level || !token.map) continue;
    const [first,last]=token.map;
    if (token.type==='heading_open') {
      flush(starts[first]);
      heading=true;
      title=md.parseInline(tokens[i+1].content,env)[0].children.map(child=>
        child.type==='softbreak' ? ' ' : child.content).join('') || fallback;
      depth=Number(token.tag[1])-1;
      line=first;
    }
    const list=token.tag==='ol' || token.tag==='ul';
    const start=starts[first]-starts[line],end=(starts[last] ?? source.length)-starts[line];
    if (list && end-start>groupLimit) {
      // Split only at top-level items. Keep nested steps, code and paragraphs
      // with their parent even if they contain blank lines.
      longList={ordered:token.tag==='ol',next:Number(token.attrGet('start') ?? 1)};
    } else {
      const range={start,end,grouped:list || token.tag==='table'};
      if (token.type==='heading_open') range.heading=true;
      if (token.tag==='table' && (end-start>groupLimit || tokens.length>tokenLimit)) {
        const table=tableSlices(tokens,i,starts,starts[line],end);
        if (table.oversized || end-start>groupLimit) range.table=table;
      }
      ranges.push(range);
    }
  }
  flush(source.length);
}

// Both the outer blocks and a table's slices are emitted in source order.
function firstEndingAfter(ranges,offset) {
  let lo=0,hi=ranges.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (ranges[mid].end<=offset) lo=mid+1;
    else hi=mid;
  }
  return lo;
}

// Select complete blocks around the hit, even far down a chapter. A single
// oversized literal must not turn into a partial, copyable code example.
function windowFor(row, found, limit) {
  const {body,markdown:{ranges}}=row;
  if (body.length<=limit && !row.markdown.oversized) return {begin:0,end:body.length};
  const i=firstEndingAfter(ranges,found);
  if (i===ranges.length || ranges[i].start>Math.max(found,0)) return;
  let {start:begin,end,number}=ranges[i];
  const {parts}=ranges[i];
  if (parts) {
    const at=firstEndingAfter(parts,found);
    let first=at;
    end=parts[at].end;
    if (end-parts[at].start>groupLimit) return;
    while (first>0 && end-parts[first-1].start<=groupLimit) first--;
    begin=parts[first].start;
    for (let j=at+1;j<parts.length && parts[j].end-begin<=groupLimit;j++) end=parts[j].end;
    return {begin,end,number,marker:parts[first].marker};
  }
  // An outline selection may land on the heading immediately above a table.
  const table=ranges[i].table || (!i && ranges[1]?.table);
  if (table) {
    const part=table.slices[firstEndingAfter(table.slices,found)];
    if (!part || part.end-part.start+table.first-begin>groupLimit) return;
    const header=part.before ? body.slice(begin,table.first) : '';
    return {begin:part.before ? part.start : begin,end:part.end,header,
      tableRows:{first:part.before+1,last:part.last,total:table.rows}};
  }
  // A bounded expansion keeps long numbered procedures and tables together.
  if (ranges[i].grouped || (!i && ranges[1]?.grouped)) limit=groupLimit;
  if (end-begin>limit) return;
  for (let j=i-1;j>=0 && found-ranges[j].start<=600 && end-ranges[j].start<=limit;j--) {
    begin=ranges[j].start;
    number=ranges[j].number;
  }
  for (let j=i+1;j<ranges.length && ranges[j].end-begin<=limit;j++)
    end=ranges[j].end;
  // Keep the ordinary excerpt if the only fitting block is a heading.
  if (!begin && ranges[0].heading && end===ranges[0].end && ranges.length>1) return;
  return {begin,end:Math.min(end,body.length),number};
}

// Image labels have their own inline tree. Keep decoded punctuation and
// code labels as plain text, including when an image contains another one.
function imageLabel(children) {
  return children.map(token=>{
    switch (token.type) {
      case 'text': case 'text_special': case 'code_inline': return token.content;
      case 'image': return imageLabel(token.children);
      case 'hardbreak': case 'softbreak': return '\n';
      default: return '';
    }
  }).join('');
}

function renderTokens(source,references) {
  const tokens=[], links=[], images=[];
  const starts=lineOffsets(source);
  let cursor=0, end=source.length, inCell=false;

  // Inline tokens have no source map. Match their literal spelling in order
  // within the enclosing block, never consuming a later row or a link URL.
  function literal(text,tag,raw=text) {
    // The table parser removes one backslash before every literal pipe
    // before inline parsing, including in code spans. Consume that spelling
    // so a repeated word in the next cell cannot claim this cell's offset.
    const pipes=inCell && raw===text && text.includes('|');
    if (pipes) raw=text.replaceAll('|','\\|');
    const start=raw ? source.indexOf(raw,cursor) : -1;
    const matched=start>=0 && start+raw.length<=end;
    if (matched) cursor=start+raw.length;
    if (pipes && matched) {
      // Each contiguous run maps to its own source span. Keep a single
      // enclosing code element, even when there are consecutive pipes.
      if (tag) tokens.push({tag,nesting:1});
      let offset=start;
      for (const part of text.split(/(?=\|)/)) {
        if (part.startsWith('|')) offset++;
        tokens.push({text:part,offset});
        offset+=part.length;
      }
      if (tag) tokens.push({tag,nesting:-1});
      return;
    }
    // Escaped punctuation maps to the character after the backslash.
    // Decoded entities consume their source without claiming a literal hit.
    const visible=matched && raw.endsWith(text);
    tokens.push({text,...(tag && {tag}),...(visible && {offset:cursor-text.length})});
  }

  function cellText(content) {
    let at=0;
    for (const match of content.matchAll(cellBreak)) {
      if (match.index>at) literal(content.slice(at,match.index));
      const start=source.indexOf(match[0],cursor);
      if (start>=0 && start+match[0].length<=end) cursor=start+match[0].length;
      tokens.push({tag:'br'});
      at=match.index+match[0].length;
      if (tokens.length>tokenLimit) return;
    }
    if (at<content.length) literal(content.slice(at));
  }

  function visit(token) {
    const {type,tag,map,content,nesting}=token;
    if (token.hidden) return;
    if (map) {
      cursor=Math.max(cursor,starts[map[0]]);
      end=starts[map[1]] ?? source.length;
    }
    if (type==='inline') {
      for (const child of token.children) visit(child);
    } else if (type==='text' && inCell && content.includes('<')) cellText(content);
    else if (type==='text' && content) literal(content);
    else if (type==='text_special') literal(content,undefined,token.markup);
    else if (type==='code_inline') literal(content,'code');
    else if (type==='softbreak') tokens.push({text:' '});
    else if (type==='hardbreak' || type==='hr') tokens.push({tag});
    else if (type==='code_block' || type==='fence') {
      const start=starts[map[0]];
      const from=type==='fence' ? starts[map[0]+1] ?? end : start;
      tokens.push({tag:'pre',start,from,end,text:content});
      cursor=end;
    } else if (type==='image') {
      const index=images.push(token.attrGet('src'))-1;
      tokens.push({tag:'img',index,alt:imageLabel(token.children)});
      // The alt text can itself contain links or closing brackets.
      const label=source.indexOf('!['+content+']',cursor);
      if (label>=0 && label+content.length+2<end) cursor=label+content.length+2;
      skipDestination();
    } else if (nesting && containers.has(tag)) {
      const node={tag,nesting};
      if (type==='link_open') node.index=links.push(token.attrGet('href'))-1;
      if (type==='link_close' && token.markup!=='autolink') skipDestination();
      if (type==='ordered_list_open' && token.attrGet('start')) node.start=Number(token.attrGet('start'));
      const cell=tag==='th' || tag==='td';
      if (cell) inCell=nesting>0;
      if (cell && nesting>0) {
        const align=/^text-align:(left|center|right)$/.exec(token.attrGet('style'));
        if (align) node.align=align[1];
      }
      tokens.push(node);
    }
  }

  function skipDestination() {
    const bracket=source.indexOf(']',cursor);
    if (bracket<0 || bracket>=end) return;
    cursor=bracket+1;
    // Hidden reference labels and titles can repeat the next visible
    // identifier. Use the same parenthesis and escape rules as the parser.
    if (source[cursor]==='[') {
      const state=new md.inline.State(source,md,{references},[]);
      state.posMax=end;
      const close=md.helpers.parseLinkLabel(state,cursor);
      if (close>=0) cursor=close+1;
      return;
    }
    if (source[cursor]!=='(') return;
    function spaces(at) {
      while (at<end && /[ \t\n]/.test(source[at])) at++;
      return at;
    }
    let at=spaces(cursor+1);
    const destination=md.helpers.parseLinkDestination(source,at,end);
    if (destination.ok) {
      at=spaces(destination.pos);
      if (at>destination.pos) {
        const title=md.helpers.parseLinkTitle(source,at,end);
        if (title.ok) at=spaces(title.pos);
      }
    }
    if (at<end && source[at]===')') cursor=at+1;
  }

  const parsed=md.parse(source,{references});
  // A wide, sparse pipe table can expand into thousands of empty cells.
  if (parsed.length>tokenLimit) return;
  for (let i=0;i<parsed.length;i++) {
    const token=parsed[i];
    // Escapes can produce thousands of children inside one paragraph.
    if (tokens.length+(token.children?.length ?? 1)>tokenLimit) return;
    visit(token);
    if (token.type==='blockquote_open' && token.level===0 && parsed[i+1]?.type==='paragraph_open') {
      // A marker occupies the opening line by itself. Check both the raw
      // spelling and the parsed text so escapes and reference links win.
      const inline=parsed[i+2],first=inline?.children?.[0];
      const line=source.slice(cursor,starts[token.map[0]+1]).trimEnd();
      const label=/^ {0,3}>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(line)?.[1];
      if (label && first?.type==='text' && first.content==='[!'+label+']') {
        tokens.at(-1).notice=label.toLowerCase();
        tokens.push({tag:'strong',nesting:1});
        literal(label);
        tokens.push({tag:'strong',nesting:-1},{text:' '});
        if (inline.children.length===1) i+=3; // Drop the otherwise empty paragraph.
        else inline.children=inline.children.slice(2); // Marker and line break.
      }
    }
    if (tokens.length>tokenLimit) return;
  }
  return {tokens,links,images};
}

function summaryText(tokens) {
  let text='', heading=false;
  for (const token of tokens) {
    if (/^h[1-6]$/.test(token.tag)) heading=token.nesting>0;
    if (heading) continue;
    if (token.text) text+=token.text;
    else if (token.alt) text+=token.alt;
    else if (token.tag==='br') text+=' ';
    else if (token.nesting<0 && (token.tag==='td' || token.tag==='th')) text+=' · ';
    else if (token.nesting<0 && /^(p|li|tr)$/.test(token.tag)) text+=' ';
  }
  return text.trim().replace(/\s+/g,' ');
}

// Distinguish excerpt bounds within a chapter, including full-section views.
// A refreshed source gets a new row even when its path and size are identical.
const chapters=new WeakMap();
let nextChapter=0;
const recent=new Map();
function markdownWindow(row,found,limit) {
  const bounds=windowFor(row,found,limit);
  if (!bounds) return;
  const {begin,end,number,header='',tableRows}=bounds;
  if (!chapters.has(row)) chapters.set(row,++nextChapter);
  const key=chapters.get(row)+'/'+begin+'/'+end;
  const cached=recent.get(key);
  if (cached) {
    recent.delete(key);
    recent.set(key,cached);
    return cached;
  }
  const preview=(row.markdown.original ?? row.body).slice(begin,end);
  const source=bounds.marker ? bounds.marker+preview.slice(bounds.marker.length) : header+preview;
  const markdown=renderTokens(source,row.markdown.references);
  if (!markdown?.tokens.length) return;
  // The repeated header is for display only. The raw preview, jump offsets
  // and setting comparison still refer to the original contiguous rows.
  if (header) for (const token of markdown.tokens) {
    if (token.offset===undefined) continue;
    if (token.offset<header.length) delete token.offset;
    else token.offset-=header.length;
  }
  if (number!==undefined && markdown.tokens[0].tag==='ol') markdown.tokens[0].start=number;
  const result={begin,preview,markdown,tableRows,summary:summaryText(markdown.tokens)};
  if (recent.size>=20) recent.delete(recent.keys().next().value);
  recent.set(key,result);
  return result;
}

module.exports={indexMarkdown,markdownWindow,cellLabel};
