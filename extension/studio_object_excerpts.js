'use strict';

const {createHash}=require('node:crypto');

// The initial project index carries positions. Read just the files needed for
// expanded access groups, using the same saved or dirty snapshot as the index.
async function object_excerpts(flow,{revision,key,uses}) {
  const current=()=>!flow.disposed && flow.api.workspace.isTrusted && revision===flow.revision && revision===flow.serial;
  if (!current() || !Array.isArray(uses) || uses.length>100) return;
  const item=flow.by_object?.get(key);
  if (!item) return;
  const groups=new Map(),snippets=[];
  for (const use of new Set(uses)) {
    const row=Number.isSafeInteger(use) && item.uses[use];
    if (!row) continue;
    if (!groups.has(row.uri)) groups.set(row.uri,[]);
    groups.get(row.uri).push({use,row});
  }
  const ws=flow.api.workspace;
  for (const [uri,rows] of groups) {
    const file=flow.file_by_uri.get(uri);
    if (!current() || !file || file.stale || !await flow.sources.catalog.authorized(file.uri)) continue;
    const open=ws.textDocuments.find(doc=>!doc.isClosed && doc.uri.toString()===uri);
    let text;
    try {text=open?open.getText():Buffer.from(await ws.fs.readFile(file.uri)).toString('utf8');}
    catch {continue;}
    if (createHash('sha256').update(text).digest('hex')!==file.digest) continue;
    const lines=text.split(/\r\n|\r|\n/);
    for (const {use,row} of rows) {
      const line=lines[row.line-1],word=row.spelling || item.name;
      if (line?.slice(row.column,row.column+word.length)!==word) continue;
      const left=Math.max(0,Math.min(row.column-56,line.length-144)),right=Math.min(line.length,Math.max(left+144,row.column+word.length));
      snippets.push({use,text:(left?'…':'')+line.slice(left,right).trim()+(right<line.length?'…':'')});
    }
  }
  if (current()) return flow.send({type:'projectObjectExcerpts',key,revision,snippets});
}

module.exports={object_excerpts};
