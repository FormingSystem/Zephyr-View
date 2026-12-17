'use strict';

// Only accept one standalone call. An outer close followed by another
// expression must not turn the rest of a pasted snippet into search terms.
function standaloneCall(text,symbols) {
  const call=/^([A-Za-z_]\w*)\s*\(/.exec(text);
  if (!call || !symbols.has(call[1])) return;
  const closing=[')'];
  let quote;
  for (let i=call[0].length;i<text.length;i++) {
    const c=text[i];
    if (quote) {
      if (c==='\\') i++;
      else if (c===quote) quote=undefined;
    } else if (c==='"' || c==="'") quote=c;
    else if (c===';' || (c==='/' && /[*/]/.test(text[i+1]))) return;
    else if (c==='(') closing.push(')');
    else if (c==='[') closing.push(']');
    else if (c==='{') closing.push('}');
    else if (c===')' || c===']' || c==='}') {
      if (closing.pop()!==c) return;
      if (!closing.length) return /^\s*;?$/.test(text.slice(i+1)) ? call[1] : undefined;
    }
  }
}

// Keep the raw query in history and in the webview. Rewrite only complete
// questions about an indexed symbol or a known subject, never arbitrary prose.
function lookupQuery(input,symbols,subjects) {
  const text=input.trim();
  const call=standaloneCall(text,symbols);
  if (call) return call;
  const returns=/^([a-z_]\w*)(?:\(\s*\))?\s*的?\s*返回(?:值|码)(?:是什么)?[?？]?$/i.exec(text)
    || /^what does ([a-z_]\w*)(?:\(\s*\))? return\??$/i.exec(text);
  if (returns && symbols.has(returns[1])) return returns[1]+' returns';
  const usage=/^(?:如何|怎么)\s*(?:使用|用)\s*([\w\p{Script=Han}]+)[?？]?$/u.exec(text)
    || /^([\w\p{Script=Han}]+)\s*怎么(?:使用|用)[?？]?$/u.exec(text)
    || /^how (?:to|do i) use (?:(?:a|an|the) )?([\w ]+)\??$/i.exec(text);
  if (usage && (symbols.has(usage[1]) || subjects.has(usage[1].toLowerCase()))) return usage[1];
  return input;
}

// After the first difference only a single insertion, deletion, substitution
// or adjacent transposition is allowed. Both names are ASCII identifiers.
function oneEdit(a,b) {
  let i=0;
  while (i<a.length && a[i]===b[i]) i++;
  if (a.length!==b.length) return a.length>b.length ? a.slice(i+1)===b.slice(i) : b.slice(i+1)===a.slice(i);
  if (i===a.length) return false;
  return a.slice(i+1)===b.slice(i+1) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
}

function nearbySymbols(term,symbols) {
  if (!/^[a-z_]\w{3,119}$/.test(term)) return [];
  const names=[];
  // Iterate the live declaration set, not the full-text index. Header edits
  // already invalidate cached search pages and update this set.
  for (const name of symbols) {
    if (name.length<=120 && Math.abs(term.length-name.length)<=1 && oneEdit(term,name.toLowerCase())) names.push(name);
  }
  return names.sort().slice(0,3);
}

module.exports={lookupQuery,nearbySymbols};
