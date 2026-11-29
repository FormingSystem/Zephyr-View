'use strict';

/** Keep the provider's nesting and native UTF-16 positions for a single project document. */
async function document_outline(api,doc,limit=200) {
  let items;
  try {items=await api.commands.executeCommand('vscode.executeDocumentSymbolProvider',doc.uri);}
  catch {return [];}
  if (!Array.isArray(items)) return [];
  const rows=[];
  function visit(symbols,depth) {
    for (const symbol of symbols) {
      if (rows.length===limit) return;
      if (!symbol || (symbol.location && symbol.location.uri?.toString()!==doc.uri.toString())) continue;
      const start=(symbol.selectionRange || symbol.location?.range || symbol.range)?.start;
      if (typeof symbol.name!=='string' || !Number.isInteger(start?.line) || start.line<0 ||
          start.line>=doc.lineCount || !Number.isInteger(start.character) || start.character<0) continue;
      rows.push({name:symbol.name,detail:symbol.detail || '',line:start.line+1,column:start.character,depth});
      if (depth<24 && Array.isArray(symbol.children)) visit(symbol.children,depth+1);
    }
  }
  visit(items,0);
  return rows;
}

module.exports={document_outline};
