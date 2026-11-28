'use strict';

/** Keep the native textarea as the sole input, selection, IME and undo surface. */
globalThis.ZephyrStudioSyntax=(()=>{
  const channels=new Map();
  let host,serial=0;
  function request(channel,file,text,paint,delay=0) {
    if (!host) return;
    clearTimeout(channels.get(channel)?.timer);
    const entry={file,text,paint,request:++serial};
    channels.set(channel,entry);
    if (text.length>256*1024) {
      channels.delete(channel);paint([],[]);return;
    }
    entry.timer=setTimeout(()=>{
      host.postMessage({type:'syntaxRequest',channel,request:entry.request,file,text,theme:document.body.dataset.vscodeThemeId});
    },delay);
  }

  function refresh() {
    for (const [channel,entry] of channels) request(channel,entry.file,entry.text,entry.paint);
  }

  function bind(api) {
    host=api;
    new MutationObserver(refresh).observe(document.body,{attributes:true,attributeFilter:['data-vscode-theme-id']});
    window.addEventListener('message',({data})=>{
      if (data?.type==='syntaxRefresh') return refresh();
      if (data?.type!=='syntaxColors') return;
      const entry=channels.get(data.channel);
      if (entry && entry.request===data.request) entry.paint(data.lines || [],data.palette || []);
    });
  }

  function lineContent(text,spans=[],palette,editable=false) {
    const fragment=document.createDocumentFragment();
    let end=0;
    for (let i=0;i<spans.length;i+=4) {
      const left=spans[i],right=spans[i+1],color=spans[i+2],style=spans[i+3];
      if (left>end) fragment.append(text.slice(end,left));
      const token=document.createElement('span');
      if (color>1) token.style.color=palette[color];
      // The textarea owns caret geometry. Apply width-changing font styles only to listings.
      if (!editable && (style&1)) token.style.fontStyle='italic';
      if (!editable && (style&2)) token.style.fontWeight='bold';
      if (style&12) token.style.textDecorationLine=(style&4 ? 'underline ' : '')+(style&8 ? 'line-through' : '');
      token.textContent=text.slice(left,right);
      fragment.append(token);end=right;
    }
    if (end<text.length) fragment.append(text.slice(end));
    return fragment;
  }

  function listing(channel,file,text,pre) {
    const lines=text.split('\n');
    request(channel,file,text,(tokens,palette)=>{
      for (const row of pre.children) {
        const index=Number(row.dataset.line)-1;
        row.replaceChildren(lineContent(lines[index] || '',tokens[index],palette),'\n');
      }
    });
  }

  function editor(input,channel) {
    const root=document.createElement('div'),mirror=document.createElement('div');
    root.className='zv-syntax-input';mirror.className='zv-syntax-mirror';mirror.setAttribute('aria-hidden','true');
    root.append(mirror,input);
    let file,previous,painted,visible=[];
    function scroll() {mirror.scrollTop=input.scrollTop;mirror.scrollLeft=input.scrollLeft;}
    function paint(lines,recolor=false) {
      lines.forEach((line,index)=>{
        if (!recolor && visible[index]===line) return;
        const spans=painted.text[index]===line ? painted.tokens[index] : undefined;
        const row=mirror.children[index] || document.createElement('span');
        row.replaceChildren(lineContent(line,spans,painted.palette,true),'\n');
        if (!row.parentNode) mirror.append(row);
      });
      while (mirror.children.length>lines.length) mirror.lastChild.remove();
      visible=lines;
      root.classList.add('zv-syntax-ready');scroll();
    }
    function update(name=file) {
      file=name;
      const text=input.value;
      if (!file || input.hidden || (previous?.file===file && previous.text===text)) return;
      previous={file,text};
      const source=text.split('\n');
      // Keep unchanged lines colored while the grammar processes the edit.
      if (painted?.file===file) paint(source);
      else root.classList.remove('zv-syntax-ready');
      request(channel,file,text,(lines,palette)=>{
        if (input.value!==text || previous?.file!==name || !lines.length) {
          painted=undefined;root.classList.remove('zv-syntax-ready');return;
        }
        painted={file,text:source,tokens:lines,palette};paint(source,true);
      },65);
    }
    input.addEventListener('input',()=>update());
    input.addEventListener('scroll',scroll,{passive:true});
    return {root,update};
  }
  return {bind,listing,editor};
})();
