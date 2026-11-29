'use strict';

/** 展开语言服务的当前文件符号，保留原顺序、层级和 UTF-16 位置，重复引用只访问一次。 */
async function document_outline(api,doc) {
  let items;
  try {items=await api.commands.executeCommand('vscode.executeDocumentSymbolProvider',doc.uri);}
  catch {return [];}
  if (!Array.isArray(items)) return [];
  const rows=[],seen=new WeakSet(),stack=[{items,index:0,depth:0}],uri=doc.uri.toString();
  while (stack.length) {
    const frame=stack.at(-1);
    if (frame.index===frame.items.length) {stack.pop();continue;}
    const symbol=frame.items[frame.index++];
    if (!symbol || typeof symbol!=='object' || seen.has(symbol)) continue;
    seen.add(symbol);
    if (symbol.location && symbol.location.uri?.toString()!==uri) continue;
    const start=(symbol.selectionRange || symbol.location?.range || symbol.range)?.start;
    if (typeof symbol.name!=='string' || !Number.isInteger(start?.line) || start.line<0 ||
        start.line>=doc.lineCount || !Number.isInteger(start.character) || start.character<0) continue;
    rows.push({name:symbol.name,detail:symbol.detail || '',line:start.line+1,column:start.character,depth:frame.depth});
    if (Array.isArray(symbol.children) && symbol.children.length) stack.push({items:symbol.children,index:0,depth:frame.depth+1});
  }
  return rows;
}

module.exports={document_outline};
