'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {posix}=require('node:path');
const {studio_syntax}=require('../extension/studioSyntax');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

function themeHost() {
  const files={
    'base.json':{tokenColors:[{scope:'comment',settings:{foreground:'#335577',fontStyle:'italic'}},
      {scope:'variable.other',settings:{foreground:'#135790'}}]},
    'dark.json':{include:'./base.json',tokenColors:[{scope:'keyword',settings:{foreground:'#997755'}}]},
    'light.json':{include:'./base.json',tokenColors:[{scope:'keyword',settings:{foreground:'#332211'}}]},
    'grammar.json':{scopeName:'source.cpp',patterns:[{name:'keyword.control.cpp',match:'\\b(return)\\b'},
      {name:'comment.block.cpp',begin:'/\\*',end:'\\*/'}]}
  };
  let changes;
  const api={Uri:{joinPath:(root,file)=>({path:posix.join(root.path,file)})},
    workspace:{getConfiguration:()=>({get:()=>({'[Light]':{textMateRules:[{scope:'comment',settings:{foreground:'#225522'}}]}})}),
      fs:{readFile:async uri=>Buffer.from(JSON.stringify(files[posix.basename(uri.path)]))},
      onDidChangeConfiguration:fn=>{changes=fn;return {dispose(){}};}},
    extensions:{onDidChange:()=>({dispose(){}}),all:[{extensionUri:{path:'/fixture'},packageJSON:{contributes:{
      themes:[{id:'Dark',path:'dark.json'},{id:'Light',path:'light.json'}],
      languages:[{id:'cpp',extensions:['.cpp']}],grammars:[{language:'cpp',scopeName:'source.cpp',path:'grammar.json'}]
    }}}]}};
  return {api,change:()=>changes({affectsConfiguration:k=>k==='editor.tokenColorCustomizations'})};
}

test('the active grammar, inherited theme and user token overrides color C++ across lines',async()=>{
  const {api,change}=themeHost(),messages=[];
  const service=new studio_syntax(api,m=>messages.push(m));
  const source={file:'lib/driver.cpp',text:'/* sensor\n\treading */\nreturn;',channel:'preview'};
  const check=async(theme,request,comment,keyword)=>{
    await service.highlight({...source,theme,request});
    const {palette,lines}=messages.at(-1);
    assert.deepEqual(lines.map(r=>palette[r[2]]),[comment,comment,keyword]);
    assert.equal(lines[0][3],1);
    assert.deepEqual(lines[2].slice(0,2),[0,6]);
  };
  try {
    await check('Dark',1,'#335577','#997755');
    change();assert.equal(messages.at(-1).type,'syntaxRefresh');
    await check('Light',2,'#225522','#332211');
    await service.highlight({...source,theme:'Light',file:'notes.unknown',request:3});
    assert.equal(messages.at(-1).lines,undefined);
    const pending=service.highlight({...source,theme:'Light',request:4});
    await service.highlight({...source,theme:'Light',text:'x'.repeat(256*1024+1),request:5});
    await pending;assert.equal(messages.at(-1).request,5);assert.equal(messages.at(-1).lines,undefined);
  } finally {service.dispose();}
});

test('diagram labels use separate grammar states and the same editor theme as source',async()=>{
  const {api}=themeHost(),messages=[];
  const service=new studio_syntax(api,m=>messages.push(m));
  const snippets=['/* still open','return;'].map(text=>({file:'unit.cpp',text}));
  snippets.push({file:'unit.cpp',text:'tracked_lock',kind:'object'});
  try {
    for (const [request,theme,expected] of [[1,'Dark','#997755'],[2,'Light','#332211']]) {
      await service.highlight({channel:'diagram',request,theme,snippets});
      const result=messages.at(-1),token=result.snippets[1][0];
      assert.equal(result.palette[token[2]],expected);
      assert.deepEqual(token.slice(0,2),[0,6]);
      assert.equal(result.palette[result.snippets[2][0][2]],'#135790');
    }
  } finally {service.dispose();}
});

test('canvas coloring preserves wrapped text, SVG, selected node and click handlers across themes',browser_required,t=>
  exercise_webview(t,{scripts:['ui','sourceSyntax','diagramSyntax'],body:'<main></main>',exercise:async function(){
    const check=(value,msg)=>{if (!value) throw Error(msg);};
    const wait=()=>new Promise(resolve=>setTimeout(resolve,50));
    const requests=[],{el,codeLabel}=ThreadStudioUI,main=document.querySelector('main');
    // Drive the viewport explicitly so headless virtual time need not wait for compositor frames.
    window.IntersectionObserver=class {
      constructor(callback){this.callback=callback;}
      observe(target){this.callback([{target,isIntersecting:target.isConnected}]);}
      unobserve(){} disconnect(){}
    };
    ZephyrDiagramSyntax.bind({postMessage:message=>requests.push(message)});
    const fn=codeLabel('strong','','paint','a.c','function');
    const wrapped=el('strong','',el('span','','if (ok'),el('span','','&& ready)'));
    ZephyrDiagramSyntax.mark(wrapped,'a.cpp');
    const button=el('button','selected',fn,wrapped);
    let clicks=0;button.onclick=()=>clicks++;main.append(button);button.focus();
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const word=document.createElementNS(svg.namespaceURI,'text');word.textContent='return;';
    ZephyrDiagramSyntax.mark(word,'a.c');svg.append(word);main.append(svg);
    const reply=(message,color)=>{
      const snippets=message.snippets.map(({text})=>[[0,text.length,2,0]]);
      window.dispatchEvent(new MessageEvent('message',{data:{...message,type:'syntaxColors',snippets,palette:[null,null,color]}}));
    };
    await wait();
    const first=requests[0];check(first.snippets.length===3,'batch visible snippets');
    check(first.snippets.some(s=>s.file==='node.c' && s.text==='paint' && s.kind==='function'),'call scope and C grammar');
    reply(first,'#996633');
    check(wrapped.childElementCount===2 && wrapped.children[0].textContent==='if (ok' && wrapped.children[1].textContent==='&& ready)','wrapped lines retained');
    check(fn.textContent==='paint' && fn.firstChild.style.color==='rgb(153, 102, 51)','bare symbol keeps its display spelling');
    check(word.querySelector('tspan')?.style.fill==='rgb(153, 102, 51)','SVG token fill');
    document.body.dataset.vscodeThemeId='Light';await wait();
    const next=requests.at(-1);check(next.theme==='Light','follows editor theme');
    reply(next,'#336699');reply(first,'#222222');fn.firstChild.click();
    check(fn.firstChild.style.color==='rgb(51, 102, 153)' && clicks===1 && document.activeElement===button,'focus, click and fresh theme colors');
  }}));

async function exercise() {
  const check=(yes,why)=>{if (!yes) throw Error(why);};
  const tick=()=>new Promise(resolve=>setTimeout(resolve,100));
  const requests=[];
  ZephyrStudioSyntax.bind({postMessage:m=>requests.push(m)});
  const style=(request,ink)=>{
    window.dispatchEvent(new MessageEvent('message',{data:{...request,type:'syntaxColors',lines:[[0,3,2,5]],
      palette:[null,null,ink]}}));
  };
  const row=document.querySelector('[data-line]'),input=document.querySelector('textarea');
  const file='src/main.c',text='int a;';
  ZephyrStudioSyntax.listing('preview',file,text,row.parentElement);
  const editor=ZephyrStudioSyntax.editor(input,'draft');
  document.querySelector('main').append(editor.root);input.value=text;editor.update(file);
  await tick();
  const current=channel=>requests.filter(m=>m.channel===channel).at(-1);
  style(current('preview'),'#123456');style(current('draft'),'#123456');
  check(getComputedStyle(row.firstChild).color==='rgb(18, 52, 86)','preview token color');
  check(getComputedStyle(row.firstChild).display==='inline','tokens stay on their source line');
  check(getComputedStyle(row.firstChild).fontStyle==='italic','read-only tokens respect font style');
  check(getComputedStyle(editor.root.querySelector('.zv-syntax-mirror span[style]')).color==='rgb(18, 52, 86)','editable token color');
  input.focus();input.setSelectionRange(4,5);const first=current('draft');
  document.body.dataset.vscodeThemeId='New theme';await tick();
  check(current('draft').theme==='New theme','active theme switch');
  style(current('draft'),'#abc123');style(first,'#000000');
  check(getComputedStyle(editor.root.querySelector('span[style]')).color==='rgb(171, 193, 35)','ignore stale syntax');
  check(document.activeElement===input && input.selectionStart===4 && input.selectionEnd===5,'theme preserved selection');
  input.value='int b;';input.dispatchEvent(new Event('input'));await tick();style(current('draft'),'#abc123');
  check(editor.root.querySelector('.zv-syntax-mirror').textContent.trim()===input.value,'editable mirror follows buffer');
  const smaller=current('draft');
  input.value='a'.repeat(256*1024+1);input.dispatchEvent(new Event('input'));style(smaller,'#000000');
  check(!editor.root.classList.contains('zv-syntax-ready'),'a late small-file reply cannot color an oversized buffer');
}
test('preview and editable source keep theme token colors while typing and switching themes',browser_required,t=>
  exercise_webview(t,{scripts:['sourceSyntax'],styles:['programView','studioProjectSource'],exercise,
    body:'<main></main><section class="vp-code"><pre><span class="vp-source-line" data-line="1">int a;</span></pre></section><textarea class="ps-source-input"></textarea>'}));

test('paging a source listing reuses its colors and always paints the current rows',browser_required,t=>
  exercise_webview(t,{scripts:['sourceSyntax'],body:'<pre></pre>',exercise:async function(){
    const requests=[],file='drivers/example.c',pre=document.querySelector('pre');
    const check=(ok,why)=>{if (!ok) throw Error(why);};
    const tick=()=>new Promise(resolve=>setTimeout(resolve,30));
    ZephyrStudioSyntax.bind({postMessage:m=>requests.push(m)});
    function page(text,number) {
      const row=document.createElement('span');
      row.dataset.line=number;row.textContent=text.split('\n')[number-1]+'\n';
      pre.replaceChildren(row);ZephyrStudioSyntax.listing('project',file,text,pre);
      return row;
    }
    function reply(request,ink) {
      const lines=request.text.split('\n').map(()=>[0,3,2,0]);
      window.dispatchEvent(new MessageEvent('message',{data:{...request,type:'syntaxColors',lines,palette:[null,null,ink]}}));
    }
    const source='int a;\nint b;',first=page(source,1);await tick();
    const second=page(source,2);await tick();
    check(requests.length===1,'page changed while highlighting: repeated full source request');
    reply(requests[0],'#123456');
    check(!first.querySelector('span') && second.querySelector('span')?.textContent==='int','only the visible row is painted');
    const again=page(source,1);await tick();
    check(requests.length===1 && again.textContent==='int a;\n' && again.querySelector('span'),'revisiting a page reuses tokens');
    document.body.dataset.vscodeThemeId='Light';await tick();
    check(requests.length===2 && requests[1].theme==='Light','theme invalidates colors');
    const edited=page('int newer;',1);await tick();
    check(requests.length===3,'editing the document invalidates colors');
    reply(requests[1],'#123456');check(!edited.querySelector('span'),'ignored old theme response for previous document');
    reply(requests[2],'#abcdef');
    check(edited.textContent==='int newer;\n' && edited.querySelector('span')?.style.color==='rgb(171, 205, 239)','edited colors');
  }}));
