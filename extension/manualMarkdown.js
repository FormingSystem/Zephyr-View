'use strict';

// Loaded only by the handbook worker. HTML from a checkout is always text.
const MarkdownIt = require('markdown-it');
const md = new MarkdownIt({html:false, linkify:false, maxNesting:32});
const groupLimit=8192;
const containers = new Set([
  'p','h1','h2','h3','h4','h5','h6','blockquote','ol','ul','li',
  'table','thead','tbody','tr','th','td','em','strong','s','a'
]);

function lineOffsets(source) {
  const starts=[0];
  for (let i=source.indexOf('\n');i>=0;i=source.indexOf('\n',i+1)) starts.push(i+1);
  return starts;
}

// The block pass knows about fences, Setext headings and reference definitions
// outside the current section. Do not retain a whole parser tree in the index.
function indexMarkdown(text, fallback, emit) {
  const source = text.replace(/\r\n?/g,'\n');
  const starts = lineOffsets(source);
  const tokens = [], env = {};
  md.block.parse(source,md,env,tokens);
  let title=fallback, depth=0, line=0, ranges=[];

  function flush(end) {
    const body=source.slice(starts[line],end).replace(/\n$/,'');
    if (body.trim()) emit({title,depth,line:line+1,body,markdown:{ranges,references:env.references}});
    ranges=[];
  }

  let longList;
  for (const [i,token] of tokens.entries()) {
    // Markdown numbers consecutive ordered items from the first marker.
    // A later item can be written as "1." even when it displays as step 20.
    if (longList && token.level===1 && token.type==='list_item_open') {
      const [first,last]=token.map;
      const number=longList.ordered ? longList.next++ : undefined;
      ranges.push({start:starts[first]-starts[line],end:(starts[last] ?? source.length)-starts[line],
        grouped:true,number});
    }
    if (!token.level) longList=undefined;
    if (token.level || !token.map) continue;
    const [first,last]=token.map;
    if (token.type==='heading_open') {
      flush(starts[first]);
      const heading=tokens[i+1].content;
      title=md.parseInline(heading,env)[0].children.map(child=>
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
    } else ranges.push({start,end,grouped:list || token.tag==='table'});
  }
  flush(source.length);
}

// Select complete blocks around the hit, even far down a chapter. A single
// oversized literal must not turn into a partial, copyable code example.
function windowFor(row, found, limit) {
  const {body,markdown:{ranges}}=row;
  if (body.length<=limit) return [0,body.length];
  const i=ranges.findIndex(block=>block.end>found);
  if (i<0 || ranges[i].start>Math.max(found,0)) return;
  let {start:begin,end,number}=ranges[i];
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
  if (!begin && end===ranges[0].end && ranges.length>1) return;
  return [begin,Math.min(end,body.length),number];
}

function renderTokens(source,references) {
  const tokens=[], links=[], images=[];
  const starts=lineOffsets(source);
  let cursor=0, end=source.length;

  // Inline tokens have no source map. Match their literal spelling in order
  // within the enclosing block, never consuming a later row or a link URL.
  function literal(text,tag) {
    const offset=text ? source.indexOf(text,cursor) : -1;
    const matched=offset>=0 && offset+text.length<=end;
    if (matched) cursor=offset+text.length;
    tokens.push({text,...(tag && {tag}),...(matched && {offset})});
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
    } else if (type==='text' && content) literal(content);
    else if (type==='code_inline') literal(content,'code');
    else if (type==='softbreak') tokens.push({text:' '});
    else if (type==='hardbreak' || type==='hr') tokens.push({tag});
    else if (type==='code_block' || type==='fence') {
      const start=starts[map[0]];
      tokens.push({tag:'pre',start,text:content});
      cursor=end;
    } else if (type==='image') {
      const index=images.push(token.attrGet('src'))-1;
      tokens.push({tag:'img',index,alt:md.renderer.renderInlineAsText(token.children,md.options,{})});
      skipDestination();
    } else if (nesting && containers.has(tag)) {
      const node={tag,nesting};
      if (type==='link_open') node.index=links.push(token.attrGet('href'))-1;
      if (type==='link_close') skipDestination();
      if (type==='ordered_list_open' && token.attrGet('start')) node.start=Number(token.attrGet('start'));
      if (nesting>0 && (tag==='th' || tag==='td')) {
        const align=/^text-align:(left|center|right)$/.exec(token.attrGet('style'));
        if (align) node.align=align[1];
      }
      tokens.push(node);
    }
  }

  function skipDestination() {
    const bracket=source.indexOf(']',cursor);
    if (bracket<0 || bracket>=end || source[bracket+1]!=='(') return;
    const close=source.indexOf(')',bracket+2);
    if (close>=0 && close<end) cursor=close+1;
  }

  const parsed=md.parse(source,{references});
  // A wide, sparse pipe table can expand into thousands of empty cells.
  if (parsed.length>4096) return;
  for (const token of parsed) visit(token);
  return {tokens,links,images};
}

function summaryText(tokens) {
  let text='', heading=false;
  for (const token of tokens) {
    if (/^h[1-6]$/.test(token.tag)) heading=token.nesting>0;
    if (heading) continue;
    if (token.text) text+=token.text;
    else if (token.alt) text+=token.alt;
    else if (token.nesting<0 && (token.tag==='td' || token.tag==='th')) text+=' · ';
    else if (token.nesting<0 && /^(p|li|tr)$/.test(token.tag)) text+=' ';
  }
  return text.trim().replace(/\s+/g,' ');
}

// Reuse nearby occurrences without retaining every rendered page of a checkout.
const recent=new Map();
function markdownWindow(row,found,limit) {
  const bounds=windowFor(row,found,limit);
  if (!bounds) return;
  const [begin,end,number]=bounds;
  const cached=recent.get(row);
  if (cached?.begin===begin && cached.preview.length===end-begin) return cached;
  const preview=row.body.slice(begin,end);
  const markdown=renderTokens(preview,row.markdown.references);
  if (!markdown?.tokens.length) return;
  if (number!==undefined && markdown.tokens[0].tag==='ol') markdown.tokens[0].start=number;
  const result={begin,preview,markdown,summary:summaryText(markdown.tokens)};
  if (recent.size>=20) recent.delete(recent.keys().next().value);
  recent.set(row,result);
  return result;
}

module.exports={indexMarkdown,markdownWindow};
