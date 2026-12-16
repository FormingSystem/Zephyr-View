'use strict';

// Top-level RST tables, including a shared leading label. Coordinates reference the
// original section so searches, code links and editor jumps use the same text.
const directive=/^\.\.[ \t]+(?:(?:list|csv)-)?table::[ \t]*/i;
const border=/^\+(?:-+\+){2,}$/;
const indexed=new WeakMap();
const noTables=[];

// Keep grids padded by source length. For grids padded by display width,
// translate each divider back to a UTF-16 offset on this physical line.
// Limit that fallback to printable ASCII and unambiguous wide characters.
const wide=/[\u3000-\u3029\u3030-\u303e\u3041-\u3096\u309b-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\uff01-\uff60\uffe0-\uffe6]/;
function gridDividers(line,edges) {
  const width=edges.at(-1)+1;
  if (line.length===width) return edges.every(x=>line[x]==='|') ? edges : undefined;
  if (line.length>width) return;
  const dividers=[];
  let column=0;
  for (let i=0;i<line.length;i++) {
    if (column===edges[dividers.length]) {
      if (line[i]!=='|') return;
      dividers.push(i);
    }
    if (wide.test(line[i])) column+=2;
    else if (line[i]>=' ' && line[i]<='~') column++;
    else return;
  }
  if (column===width && dividers.length===edges.length) return dividers;
}

// A grid's physical lines interleave cells. Keep both reading orders so
// rendering a column and scanning original match offsets stay linear.
function gridRows(lines,first,end) {
  const indent=/^[ ]*/.exec(lines[first][0])[0];
  const rule=lines[first][0].trimEnd().slice(indent.length);
  if (!border.test(rule)) return;
  const edges=[...rule.matchAll(/\+/g)].map(m=>m.index);
  if (edges.length>65) return;
  const header=rule.replaceAll('-','=');
  const rows=[];
  // Board qualifiers and Bluetooth roles share their left label across
  // several rows. Only carry an intact, short label with an empty continuation.
  // The segments remain in physical order and own each source hit just once.
  const groupRule='|'+' '.repeat(edges[1]-1)+rule.slice(edges[1]);
  let row,head=0,shared;
  for (let i=first+1;i<end;i++) {
    const {0:raw,index}=lines[i],line=raw.trimEnd().slice(indent.length);
    if (!raw.startsWith(indent) || line.includes('\t')) return;
    if (line===rule || line===header || line===groupRule) {
      if (!row) return;
      if (line===groupRule && (edges[1]>256 || row.cells[0].parts.length!==1)) return;
      shared=line===groupRule ? row.cells[0] : undefined;
      if (shared) shared.group=true;
      if (line===header) {
        if (rows.length) return;
        head=1;
      }
      rows.push(row);
      row=undefined;
      continue;
    }
    const dividers=gridDividers(line,edges);
    if (!dividers) return;
    if (!row) {
      row={start:index,cells:edges.slice(1).map(()=>({parts:[]})),segments:[]};
      if (shared) row.cells[0]=shared;
    }
    if ((i-first)*(edges.length-1)>8192) return;
    for (const [col,cell] of row.cells.entries()) {
      const left=dividers[col]+1;
      const rawPart=line.slice(left,dividers[col+1]);
      const value=rawPart.trim();
      if (!value) continue;
      if (!col && shared) return;
      const start=index+indent.length+left+rawPart.indexOf(value);
      const part={start,end:start+value.length,col,line:i};
      cell.parts.push(part);
      row.segments.push(part);
    }
  }
  if (row || shared) return;
  return {head,rows};
}

// A packet or register diagram must fit one preview. Its separators split
// whole rows or a suffix of a row. Keep the top border's logical columns,
// even when a later physical line omits some of the interior dividers.
function fieldGrid(lines,first,end) {
  const indent=/^ */.exec(lines[first][0])[0];
  const top=lines[first][0].trimEnd().slice(indent.length);
  if (!border.test(top)) return;
  const edges=[...top.matchAll(/\+/g)].map(m=>m.index),width=edges.length-1;
  if (width>32) return;
  const rows=[];
  const headerRule=top.replaceAll('-','=');
  function appendPart(row,col,line,i,from,to) {
    const raw=line.slice(from,to),value=raw.trim();
    if (!value) return;
    const start=lines[i].index+indent.length+from+raw.indexOf(value);
    const part={start,end:start+value.length,col,line:i};
    row.cells[col].parts.push(part);
    row.segments.push(part);
  }
  let head=0,row,carry=0,spanned=false;
  for (let i=first+1;i<end;i++) {
    const {0:raw,index}=lines[i],line=raw.trimEnd().slice(indent.length);
    if (!raw.startsWith(indent) || line.length!==top.length || !/^[ -~]+$/.test(line)) return;
    const rule=/\+(?:-+\+)+$/.exec(line);
    const header=line===headerRule;
    if (rule || header) {
      if (!row || (header && rows.length)) return;
      carry=header?0:edges.indexOf(rule.index);
      if (carry<0 || (carry && !row.cells[carry])) return;
      if (rule) {
        for (let x=rule.index;x<line.length;x++) if (line[x]==='+' && top[x]!=='+') return;
        // A continuing cell can contain text even on the same physical
        // line as the divider of its right neighbour.
        for (let col=0;col<carry;col+=row.cells[col].span) {
          const right=edges[col+row.cells[col].span];
          if (line[edges[col]]!=='|' || line.slice(edges[col]+1,right).includes('|')) return;
          appendPart(row,col,line,i,edges[col]+1,right);
        }
      }
      rows.push(row);
      if (header) head=1;
      row=undefined;
      continue;
    }
    if (!line.startsWith('|') || !line.endsWith('|')) return;
    for (let x=1;x<line.length-1;x++) if (line[x]==='|' && top[x]!=='+') return;
    const dividers=edges.map((x,c)=>line[x]==='|'?c:-1).filter(c=>c>=0);
    const start=index+indent.length;
    if (!row) {
      if (!dividers.includes(carry)) return;
      row={start,segments:[],cells:Array(width)};
      for (let k=1;k<dividers.length;k++) {
        const col=dividers[k-1],span=dividers[k]-col;
        if (col<carry) {
          const previous=rows.at(-1).cells[col];
          if (previous?.span!==span) return;
          row.cells[col]=previous;
          previous.height++;
        } else row.cells[col]={parts:[],at:rows.length,span,height:1};
        if (span>1) spanned=true;
      }
    }
    for (let k=1;k<dividers.length;k++) {
      const col=dividers[k-1],next=dividers[k],cell=row.cells[col];
      if (cell?.span!==next-col) return;
      appendPart(row,col,line,i,edges[col]+1,edges[next]);
    }
  }
  if (row || carry || !spanned || rows.length-head>Math.min(32,Math.floor(256/width))) return;
  return {head,rows,fields:true};
}

// Simple RST tables use runs of '=' to set the column boundaries. Only
// accept one physical line per record. A blank first field could instead
// be a wrapped continuation, so require the explicit '..' placeholder.
function simpleRows(lines,first,end) {
  const top=lines[first][0].trimEnd();
  if (!/^ +={2,}(?: +={2,})+$/.test(top) || lines[end-1][0].trimEnd()!==top) return;
  const spans=[...top.matchAll(/=+/g)].map(m=>[m.index,m.index+m[0].length]);
  if (spans.length>64 || spans.length*(end-first)>8192) return;
  const divider=top.replaceAll('=','-'),rows=[];
  let head=0;
  for (let i=first+1;i<end-1;i++) {
    const {0:raw,index}=lines[i],line=raw.trimEnd();
    if (!line) continue;
    if (line===top || line===divider) {
      if (!rows.length || i===end-2) return;
      if (line===top) {
        if (rows.length!==1 || head) return;
        head=1;
      } else if (rows.length===1 && rows[0].segments.length && !rows[0].cells[0].parts.length) {
        // A stub and labelled columns followed by a full rule form the
        // permissions matrix heading in Zephyr's project guide.
        head=1;
      }
      continue;
    }
    if (line.length>top.length || /[^\x20-\x7e]/.test(line)) return;
    const row={start:index,cells:[],segments:[]};
    let last=0;
    for (const [col,[left,right]] of spans.entries()) {
      if (line.slice(last,left).trim()) return;
      const field=line.slice(left,right),value=field.trim();
      if (!col && !value) return;
      const parts=[];
      if (value && value!=='..') {
        const start=index+left+field.indexOf(value);
        const part={start,end:start+value.length,col,line:i};
        parts.push(part);
        row.segments.push(part);
      }
      row.cells.push({parts});
      last=right;
    }
    rows.push(row);
  }
  return {head,rows,simple:true};
}

function rstLabel(text) {
  return text.replace(/:[\w:.-]+:`([^`]+)`/g,'$1').replace(/``([^`]+)``/g,'$1')
    .replaceAll('|br|',' ').trim().replace(/\s+/g,' ');
}

function readTable(body,lines,start,end,bare=false) {
  const heading=lines[start], title=bare ? '' : heading[0].match(directive)[0];
  const from=heading.index,to=lines[end-1].index+lines[end-1][0].length;
  if (to-from>65536) return;
  const csv=/csv-table/i.test(title);
  let i=bare ? start : start+1,head=0,weights,header;
  while (!bare && i<end && lines[i][0].trim()) {
    const option=/^[ \t]+:(header-rows|header|widths|width|align|name|class|stub-columns):[ \t]*(.*?)\s*$/i.exec(lines[i][0]);
    if (!option) return;
    if (option[1].toLowerCase()==='header') {
      if (!csv || header || !option[2]) return;
      const at=lines[i].index+lines[i][0].trimEnd().length-option[2].length;
      header=csvRows(body,at,at+option[2].length)?.[0];
      if (!header) return;
    }
    if (option[1].toLowerCase()==='widths' && option[2].length<=384)
      weights=option[2].split(/[, \t]+/).map(Number);
    if (option[1].toLowerCase()==='header-rows') {
      if (!/^[01]$/.test(option[2])) return;
      head=Number(option[2]);
    }
    i++;
  }
  while (i<end && !lines[i][0].trim()) i++;
  if (i===end) return;
  const grid=!csv && !/list-table/i.test(title);
  let parsed;
  if (csv) {
    const rows=csvRows(body,lines[i].index,to);
    if (!rows || (header && head)) return;
    if (header) rows.unshift(header);
    parsed={head:header?1:head,rows};
  } else parsed=grid ? gridRows(lines,i,end) : {head,rows:listRows(body,lines,i,end)};
  if (grid && !parsed && !bare && to-from<=8192) parsed=fieldGrid(lines,i,end);
  if (grid && !parsed && !bare) parsed=simpleRows(lines,i,end);
  if (!parsed?.rows) return;
  const {rows}=parsed;
  head=parsed.head;
  const width=rows[0]?.cells.length;
  if (!width || width>64 || rows.length<=head || rows.some(r=>r.cells.length!==width)) return;
  const headers=Array.from(rows[0].cells,c=>{
    if (!head || !c || c.span>1) return '';
    const text=c.parts ? c.parts.map(p=>body.slice(p.start,p.end)).join(c.escaped?'':' ') : body.slice(c.start,c.end);
    return rstLabel(text).slice(0,64);
  });
  for (const row of rows) {
    row.headers=headers;
    if (!parsed.fields) continue;
    for (const [col,cell] of row.cells.entries()) {
      if (!cell || cell.span<2 || !headers[col] || !headers[col+cell.span-1]) continue;
      if (row.headers===headers) row.headers=headers.slice();
      row.headers[col]=headers[col]+'–'+headers[col+cell.span-1];
    }
  }
  let widths;
  if (weights?.length===width && weights.every(n=>Number.isInteger(n) && n>0 && n<=9999)) {
    const sum=weights.reduce((a,b)=>a+b);
    // Ignore degenerate ratios that squeeze a column down to a few pixels.
    if (weights.every(n=>n*width*3>=sum)) widths=weights.map(n=>100*n/sum);
  }
  return {from,to,caption:from+title.length,captionEnd:bare ? from : from+heading[0].length,headers,head,rows,widths,fields:parsed.fields,simple:parsed.simple};
}

// Inline CSV only. Keep source offsets instead of round-tripping through
// decoded strings. A quoted field may span several physical source lines.
function csvRows(body,at,end) {
  const rows=[];
  let count=0;
  function padding() {
    while (at<end && (body[at]===' ' || body[at]==='\t')) at++;
  }
  while (at<end) {
    const start=at,cells=[];
    padding();
    if (body[at]==='\n') {at++;continue;}
    if (at===end) break;
    for (;;) {
      if (++count>2048 || cells.length>=64) return;
      padding();
      if (body[at]==='"') {
        const cell={start:++at};
        let part=at;
        while (at<end) {
          if (body[at]!=='"') {at++;continue;}
          if (at+1>=end || body[at+1]!=='"') break;
          // Both source quotes represent a single visible quote. Split only
          // here so text following it retains its exact UTF-16 column.
          (cell.parts??=[]).push({start:part,end:at+1});
          at+=2;
          part=at;
        }
        if (at>=end) return;
        if (cell.parts) {
          cell.escaped=true;
          if (part<at) cell.parts.push({start:part,end:at});
        }
        cell.end=at++;
        cells.push(cell);
        padding();
      } else {
        const from=at;
        while (at<end && body[at]!==',' && body[at]!=='\n') at++;
        let to=at;
        while (to>from && /[ \t]/.test(body[to-1])) to--;
        cells.push({start:from,end:to});
      }
      if (at===end || body[at]==='\n') break;
      if (body[at++]!==',') return;
    }
    rows.push({start,cells});
    at++;
  }
  return rows;
}

function listRows(body,lines,i,end) {
  const rows=[];
  let outer,inner,indent,prefix,row,cell,count=0;
  function bullet(at) {
    const marker=/^[*+-] +/.exec(body.slice(at,cell.end));
    if (marker) (cell.items??=[]).push({at,start:at+marker[0].length});
  }
  for (;i<end;i++) {
    const {0:line,index}=lines[i];
    if (!line.trim()) continue;
    const marker=/^([ \t]+)([*+-])(?: +|$)/.exec(line);
    if (!outer) {
      if (!marker) return;
      outer=marker[1]+marker[2];
      prefix=marker[1]+' '.repeat(marker[0].length-marker[1].length);
      indent=prefix.length;
    }
    if (marker && marker[1]+marker[2]===outer) {
      if (marker[0].length!==indent) return;
      row={start:index,cells:[]};
      rows.push(row);
    } else if (!marker || marker[1]!==prefix) {
      if (!cell || !line.startsWith(prefix) || line.search(/\S/)<cell.margin) return;
      // Standalone labels between two rows are not part of either cell.
      if (/^\s+\.\. _[\w.:-]+:\s*$/.test(line) && lines[i+1]?.[0].startsWith(outer)) continue;
      if (/^\s*\.\.(?:\s|$)/.test(line)) {
        // Keep external target definitions as searchable text only. A
        // table must never turn a documentation URL into a reader action.
        if (/^\s+\.\. _(?:`[^`]+`|[\w.:-]+):\s+https?:\/\/[^\s<>]+\s*$/i.test(line)) {
          cell.end=index+line.length;
          continue;
        }
        if (cell.items || line.search(/\S/)!==cell.margin ||
            !/^\s+\.\.\s+(?:code-block|code|sourcecode)::\s+[\w.+-]+\s*$/i.test(line)) return;
        // Skip the entire literal region. The regular example parser
        // decides whether its exact source range is safe to copy.
        let last=i;
        while (i+1<end) {
          const next=lines[i+1][0];
          if (next.trim() && next.search(/\S/)<=cell.margin) break;
          i++;
          if (next.trim()) last=i;
        }
        cell.end=lines[last].index+lines[last][0].length;
        (cell.blocks??=[]).push({start:index,end:cell.end});
        continue;
      }
      if (cell.blocks && marker) return;
      cell.end=index+line.length;
      if (marker) bullet(index+marker[1].length);
      continue;
    }
    const entry=/^([*+-])(?: +|$)/.exec(line.slice(indent));
    if (!entry || (inner && inner!==entry[1]) || ++count>2048) return;
    inner=entry[1];
    const margin=indent+entry[0].length;
    cell={start:index+margin,end:index+line.length,margin:Math.max(indent+2,margin)};
    bullet(cell.start);
    row.cells.push(cell);
  }
  return rows;
}

function tablesFor(row) {
  if (row.markdown) return row.markdown.tables || noTables;
  if (row.kind!=='doc' || row.block || !row.file.endsWith('.rst')) return noTables;
  if (indexed.has(row)) return indexed.get(row);
  const {body}=row,tables=[];
  if (/^(?:\.\.[ \t]+(?:(?:list|csv)-)?table::|\+-+\+)/im.test(body)) {
    const lines=[...body.matchAll(/^.*$/gm)];
    for (let i=0;i<lines.length;i++) {
      if (border.test(lines[i][0].trimEnd()) && (!i || !lines[i-1][0].trim())) {
        let end=i+1;
        while (end<lines.length && /^[+|]/.test(lines[end][0])) end++;
        const table=readTable(body,lines,i,end,true);
        if (table) tables.push(table);
        i=end-1;
        continue;
      }
      if (!directive.test(lines[i][0])) continue;
      let next=i+1;
      while (next<lines.length && (!lines[next][0].trim() || /^[ \t]/.test(lines[next][0]))) next++;
      let end=next;
      while (end>i+1 && !lines[end-1][0].trim()) end--;
      const table=readTable(body,lines,i,end);
      if (table) tables.push(table);
      i=next-1;
    }
  }
  indexed.set(row,tables.length ? tables : noTables);
  return indexed.get(row);
}

// Keep a table together when possible. For a long table use stable pages
// so several consecutive matches can share the same worker reply and DOM.
function tablePage(tables,found) {
  const table=tables.find(t=>found>=t.from && found<t.to);
  if (!table) return;
  const {rows,head,headers,from,to}=table;
  const size=Math.min(32,Math.floor(256/headers.length));
  let first=head;
  while (first<rows.length) {
    const begin=first===head ? from : rows[first].start;
    let last=first;
    while (last<rows.length && last-first<size && (rows[last+1]?.start ?? to)-begin<=8192) last++;
    const end=rows[last]?.start ?? to;
    if (last===first) return;
    if (found<end) return {begin,end,table,first,last};
    first=last;
  }
}

function pipeStart(body,start,quotes) {
  for (let n=0;n<=quotes;n++) {
    while (body[start]===' ' || body[start]==='\t') start++;
    if (n<quotes && body[start]==='>') start++;
  }
  return body[start]==='|' ? start+1 : start;
}

// The column index needs only a two-byte rank per hit. Decode the adjacent
// cells lazily for the match list, never for the entire Markdown document.
function pipeRow(row,positions,line) {
  const {body,markdown:{tables}}=row;
  const {starts}=positions;
  const start=starts[line],end=(starts[line+1] ?? body.length+1)-1;
  if (end-start>8192) return;
  const recent=positions.pipeRows??=new Map();
  if (recent.has(line)) return recent.get(line);
  let low=0,high=tables.length;
  while (low<high) {
    const mid=(low+high)>>>1;
    if (tables[mid].to<=start) low=mid+1;
    else high=mid;
  }
  const table=tables[low];
  if (!table || start<table.bodyFrom || table.headers.length>64) return;
  const cells=[];
  let left=pipeStart(body,start,table.quotes);
  for (let i=left;i<=end;i++) {
    if (i!==end && (body[i]!=='|' || body[i-1]==='\\')) continue;
    const value=body.slice(left,i).trim();
    const at=left+(value ? body.slice(left,i).indexOf(value) : 0);
    cells.push({start:at,end:at+value.length});
    if (cells.length===table.headers.length) break;
    left=i+1;
  }
  // Keep repeated formatted values across row eviction, scoped to one
  // search and its reference definitions. Never share them across edits.
  const labels=positions.pipeLabels??=new Map();
  const record={cells,headers:table.headers,markdown:row.markdown,labels};
  if (recent.size===48) recent.delete(recent.keys().next().value);
  recent.set(line,record);
  return record;
}

module.exports={rstLabel,tablesFor,tablePage,pipeStart,pipeRow};
