'use strict';

// Only top-level, rectangular list-tables. Coordinates always reference the
// original section so searches, code links and editor jumps use the same text.
const directive=/^\.\.[ \t]+list-table::[ \t]*/i;
const indexed=new WeakMap();
const noTables=[];

function readTable(body,lines,start,end) {
  const heading=lines[start], title=heading[0].match(directive)[0];
  const from=heading.index,to=lines[end-1].index+lines[end-1][0].length;
  if (to-from>65536) return;
  let i=start+1,head=0,weights;
  while (i<end && lines[i][0].trim()) {
    const option=/^[ \t]+:(header-rows|widths|width|align|name|class|stub-columns):[ \t]*(.*?)\s*$/i.exec(lines[i][0]);
    if (!option) return;
    if (option[1].toLowerCase()==='widths' && option[2].length<=384)
      weights=option[2].split(/[, \t]+/).map(Number);
    if (option[1].toLowerCase()==='header-rows') {
      if (!/^[01]$/.test(option[2])) return;
      head=Number(option[2]);
    }
    i++;
  }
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
  const width=rows[0]?.cells.length;
  if (!width || width>64 || rows.length<=head || rows.some(r=>r.cells.length!==width)) return;
  const headers=rows[0].cells.map(c=>head ? body.slice(c.start,c.end).trim().replace(/\s+/g,' ').slice(0,64) : '');
  let widths;
  if (weights?.length===width && weights.every(n=>Number.isInteger(n) && n>0 && n<=9999)) {
    const sum=weights.reduce((a,b)=>a+b);
    // Ignore degenerate ratios that squeeze a column down to a few pixels.
    if (weights.every(n=>n*width*3>=sum)) widths=weights.map(n=>100*n/sum);
  }
  return {from,to,caption:from+title.length,captionEnd:from+heading[0].length,headers,head,rows,widths};
}

function tablesFor(row) {
  if (row.markdown) return row.markdown.tables || noTables;
  if (row.kind!=='doc' || row.block || !row.file.endsWith('.rst')) return noTables;
  if (indexed.has(row)) return indexed.get(row);
  const {body}=row,tables=[];
  if (/^\.\.[ \t]+list-table::/im.test(body)) {
    const lines=[...body.matchAll(/^.*$/gm)];
    for (let i=0;i<lines.length;i++) {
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

module.exports={tablesFor,tablePage};
