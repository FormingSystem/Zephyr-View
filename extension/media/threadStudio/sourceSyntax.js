'use strict';

/** Keep the native textarea as the sole input, selection, IME and undo surface. */
globalThis.ZephyrStudioSyntax=(()=>{
  const channels=new Map();
  let host,serial=0;
  function request(channel,entry,delay=0) {
    if (!host) return;
    clearTimeout(channels.get(channel)?.timer);
    const {file,text,paint}=entry;
    entry.request=++serial;
    entry.colors=undefined;
    if (text.length>256*1024) {
      channels.delete(channel);paint([],[]);return;
    }
    channels.set(channel,entry);
    entry.timer=setTimeout(()=>{
      host.postMessage({type:'syntaxRequest',channel,request:entry.request,file,text,theme:document.body.dataset.vscodeThemeId});
    },delay);
  }

  function refresh() {
    for (const [channel,entry] of channels) request(channel,entry);
  }

  function bind(api) {
    host=api;
    new MutationObserver(refresh).observe(document.body,{attributes:true,attributeFilter:['data-vscode-theme-id']});
    window.addEventListener('message',({data})=>{
      if (data?.type==='syntaxRefresh') return refresh();
      if (data?.type!=='syntaxColors') return;
      const entry=channels.get(data.channel);
      if (!entry || entry.request!==data.request) return;
      const {lines=[],palette=[]}=data;
      if (entry.listing) entry.colors={lines,palette};
      entry.paint(lines,palette);
    });
  }

  function lineContent(text,spans=[],palette,editable=false,svg=false) {
    const fragment=document.createDocumentFragment();
    let end=0;
    for (let i=0;i<spans.length;i+=4) {
      const left=spans[i],right=spans[i+1],color=spans[i+2],style=spans[i+3];
      if (left>end) fragment.append(text.slice(end,left));
      const token=svg?document.createElementNS('http://www.w3.org/2000/svg','tspan'):document.createElement('span');
      if (color>1) token.style[svg?'fill':'color']=palette[color];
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
    function paint(tokens,palette) {
      for (const row of pre.children) {
        const index=Number(row.dataset.line)-1;
        const source=row.textContent.replace(/\n$/,'');
        row.replaceChildren(lineContent(source,tokens[index],palette),'\n');
      }
    }
    const current=channels.get(channel);
    if (current?.listing && current.file===file && current.text===text) {
      current.paint=paint;
      if (current.colors) paint(current.colors.lines,current.colors.palette);
      return;
    }
    request(channel,{file,text,paint,listing:true});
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
      function applyColors(lines,palette) {
        if (input.value!==text || previous?.file!==name || !lines.length) {
          painted=undefined;root.classList.remove('zv-syntax-ready');return;
        }
        painted={file,text:source,tokens:lines,palette};paint(source,true);
      }
      request(channel,{file,text,paint:applyColors},65);
    }
    input.addEventListener('input',()=>update());
    input.addEventListener('scroll',scroll,{passive:true});
    return {root,update};
  }
  return {bind,listing,editor,lineContent};
})();
