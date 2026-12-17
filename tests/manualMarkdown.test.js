'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {ManualIndex,collect}=require('../extension/manualIndex');

test('Markdown alerts keep their own source labels and in-quote code without altering other quotes',()=>{
  const index=new ManualIndex(),file='doc/notice.md';
  const source=['# Notices','','> [!NOTE]','> A **CRC** check.','','> [!warning]  ','> CRC again.',
    '>','> - Next step','>','> ~~~c','> verify(CRC);','> ~~~','','> [!IMPORTANT]','>','> Check.',
    '','> [!TIP]','> See `CRC`.','','> [!CAUTION]','> Stop.','','> [!TIP] with more text.',
    '','> \\[!NOTE]','','> `[!NOTE]`','','> [!OTHER]','','~~~text','> [!WARNING]','~~~'].join('\n');
  index.add('doc',file,source);
  const item=index.search({within:file,query:'CRC'}).items[0];
  const tokens=item.markdown.tokens;
  assert.deepEqual(tokens.filter(t=>t.notice).map(t=>t.notice),['note','warning','important','tip','caution']);
  assert.equal(tokens.filter(t=>t.tag==='blockquote' && t.nesting===1).length,9);
  assert.equal(tokens.find(t=>t.text==='warning').offset,source.indexOf('warning'));
  assert.equal(item.examples[0].code,'verify(CRC);');
  for (const [i,line] of [4,7,12,20].entries()) {
    const hit=index.occurrence(item,i);
    assert.equal(hit.line,line);
    assert.equal(hit.point.column,source.split('\n')[line-1].indexOf('CRC'));
  }
  assert.ok(tokens.some(t=>t.text==='[!TIP] with more text.'));
  index.add('doc',file,'# Link\n\n> [!NOTE]\n> label\n\n[!NOTE]: /next');
  const link=index.search({within:file,query:'label'}).items[0];
  assert.ok(link.markdown.tokens.some(t=>t.tag==='a'));
  assert.ok(!link.markdown.tokens.some(t=>t.notice));
});

test('relative Markdown links target indexed headings, reusing anchors until the target is edited',async t=>{
  const fs=require('node:fs/promises');
  const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'manual-anchors-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  const from='doc/read.md',file='doc/pages/two words.md';
  const targets=page=>page.markdown.tokens.filter(t=>t.tag==='a' && t.nesting>0).map(t=>t.chapter);
  const get=()=>index.search({query:'probe',within:from}).items[0];
  index.add('doc',from,['# Read','probe probe [local](#read) [header][one] [repeat](pages/two%20words.md#接收-rx-1)',
    '[missing](pages/two%20words.md#not-here) [other](https://example.org/read.md) [absent](missing.md)',
    '[escape](../guides/a.md) [bad](#%E2%84)','','[one]: pages/two%20words.md'].join('\n'));
  const first=get();
  assert.equal(targets(first).filter(Boolean).length,1);
  index.add('doc',file,'preamble\n\n# First\n## 接收 **RX**!\n## 接收 RX');
  const hit=get();
  assert.deepEqual(targets(hit),[{file:from,index:0,line:1,title:'Read'},{file,index:1,line:3,title:'First'},
    {file,index:3,line:5,title:'接收 RX'},undefined,undefined,undefined,undefined,undefined]);
  assert.equal(index.occurrence(hit,1).markdown,hit.markdown);
  assert.equal(targets(first)[1],undefined,'previous excerpts remain immutable');
  const anchors=index.sources.get(file).headings;
  assert.ok(anchors);
  await fs.mkdir(path.dirname(path.join(root,file)),{recursive:true});
  await fs.writeFile(path.join(root,file),'# New\n## 接收 RX\n');
  assert.ok(await index.updateFile(root,file));
  assert.deepEqual(targets(get())[1],{file,index:0,line:1,title:'New'});
  assert.equal(targets(get())[2],undefined,'removed heading cannot open the old section number');
  assert.notEqual(index.sources.get(file).headings,anchors);
});

test('qualified RST labels in Markdown resolve within the named file and follow saves',async t=>{
  const fs=require('node:fs/promises');
  const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'manual-rst-links-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex(),from='doc/start.md',file='doc/api.rst';
  index.add('doc',from,['# Start','probe [title](api.rst#shared) [alias](api.rst#DEV%3Aapi)',
    '[duplicate](api.rst#again) [wrong file](api.rst#remote) [line](api.rst#L1)'].join('\n'));
  index.add('doc','doc/other.rst','.. _shared:\n.. _remote:\nElsewhere\n=========');
  index.add('doc',file,['.. _shared:','.. _L1:','Local','=====','','.. _again:','.. _dev:api:','','Detail','------',
    '','.. _Again:','Other','-----'].join('\n'));
  const read=()=>index.search({query:'probe',within:from}).items[0].markdown.tokens
    .filter(t=>t.tag==='a' && t.nesting===1).map(t=>t.chapter);
  const original=read();
  assert.deepEqual(original,[{file,index:0,line:3,title:'Local'},{file,index:1,line:9,title:'Detail'},
    undefined,undefined,undefined]);
  assert.equal(index.rstChapter(file,'ref','shared'),undefined,'unqualified RST reference remains ambiguous');
  assert.equal(index.sources.get('doc/other.rst').headings,undefined);
  await fs.mkdir(path.join(root,'doc'));
  await fs.writeFile(path.join(root,file),'.. _again:\nUpdated\n=======\n');
  assert.ok(await index.updateFile(root,file));
  assert.deepEqual(read(),[undefined,undefined,{file,index:0,line:2,title:'Updated'},undefined,undefined]);
  assert.equal(original[1].title,'Detail');
});

test('Markdown outlines follow real headings and retain file-level link references',()=>{
  const index=new ManualIndex();
  const file='doc/read.md';
  index.add('doc',file,[
    'Read **this**','=============', '', '4. See [the manual][other]', '5. Check \x60a < b\x60', '',
    '~~~~c', '# ignored', '~~~', '~~~~', '', '  ## Next ##', '', '[other]: ../README.md#start'
  ].join('\r\n'));
  const [first,last]=index.search({within:file}).items;
  assert.equal(first.title,'Read this');
  assert.equal(first.outline.total,2);
  assert.deepEqual([last.title,last.line,last.outline.depth],['Next',12,1]);
  assert.deepEqual(first.markdown.links,['../README.md#start']);
  assert.equal(first.markdown.tokens.find(t=>t.tag==='ol').start,4);
  assert.ok(first.markdown.tokens.some(t=>t.tag==='code' && t.text==='a < b'));
  assert.ok(first.snippet.includes('See the manual Check a < b'));
  assert.doesNotMatch(first.snippet,/\*\*|~~~~|\[other\]/);
});

test('late Markdown hits preserve complete blocks, source columns and language-specific examples',()=>{
  const index=new ManualIndex();
  const before='Long paragraph before the code.\n\n'.repeat(145);
  index.add('guide','example.md','# Demo\n\n'+before+'~~~c\n  call();\n  call();\n~~~\n\n'+before);
  const first=index.search({kind:'guide',query:'call'}).items[0];
  const second=index.occurrence(first,1);
  assert.equal(second.clipped,true);
  assert.equal(second.line,295);
  assert.equal(second.point.column,2);
  assert.equal(second.preview.slice(second.point.offset,second.point.offset+4),'call');
  assert.equal(second.examples[0].code,'  call();\n  call();');
  assert.equal(second.examples[0].active,12);
  assert.equal(second.markdown.tokens.find(t=>t.tag==='pre').start,second.examples[0].start);
  assert.equal(first.markdown,second.markdown,'reuse the same bounded window');
  const example=index.search({kind:'example',query:'call'}).items[0];
  assert.equal(example.markdown,undefined);
  assert.equal(example.examples[0].code,first.examples[0].code);
  index.add('guide','cut.md','# Other\n~~~c\n'+'incomplete();\n'.repeat(500)+'~~~');
  const cut=index.search({query:'incomplete'}).items[0];
  assert.equal(cut.examples,undefined);
  assert.equal(cut.clipped,true);
});

test('example search and copying follow Markdown list indentation, not a second fence parser',()=>{
  const index=new ManualIndex();
  index.add('api','kernel.h','/** Acquire */ int lock(void);');
  const lines=['# Intro','','## Operations','','1.  Take the lock','','    ~~~c title="driver.c"',
    '    if (ready) {','        lock();','','        lock();','    }','    ~~~',
    '', '2.  Release it','','    ~~~{.c #release}','    unlock();','    ~~~','','## End'];
  index.add('doc','steps.md',lines.join('\r\n'));
  const result=index.search({kind:'example',query:'lock'});
  assert.equal(result.counts.example,1);
  const first=result.items[0];
  assert.equal(first.examples[0].code,'if (ready) {\n    lock();\n\n    lock();\n}');
  assert.equal(first.point.total,2);
  const context=index.occurrence(first,1,true);
  const sample=context.examples[context.currentExample];
  assert.equal(sample.active,sample.code.lastIndexOf('lock'));
  assert.equal(context.line,11);
  assert.equal(context.point.column,8);
  assert.equal(context.examples[1].language,'c');
  assert.equal(context.examples[1].code,'unlock();');
  assert.deepEqual(context.examples.map(example=>example.start),
    context.markdown.tokens.filter(token=>token.tag==='pre').map(token=>token.start));
  assert.deepEqual(index.occurrence(first,1).examples[0].code,sample.code);
});

test('quoted list examples preserve code prompts and source positions without matching quote markers',()=>{
  const index=new ManualIndex();
  const lines=['# Intro','','## Try','','> > - ~~~sh','> >   > west build','>>     x > out',
    '> >','> >   >> prompt','> >   ~~~~','','1. > ```c','   >     lock();','   >','   >     lock();',
    '   > ```','','## End'];
  index.add('doc','nested.md',lines.join('\r\n'));
  const hits=index.search({kind:'example',query:'>'});
  assert.equal(hits.counts.example,1);
  assert.equal(index.search({kind:'example',query:'> lock'}).counts.example,0);
  const first=hits.items[0],code='> west build\n  x > out\n\n>> prompt';
  assert.equal(first.examples[0].code,code);
  assert.equal(first.examples[0].active,0);
  assert.equal(first.point.total,4);
  const points=index.matchPage(first,0).rows;
  assert.deepEqual(points.map(p=>[p.line,p.column]),[[6,6],[7,9],[9,6],[9,7]]);
  assert.equal(index.matchPage(first,0,'prompt').total,2);
  const chapter=index.search({kind:'doc',query:'>'}).items[0];
  assert.equal(chapter.point.total,4);
  assert.equal(chapter.preview,lines.slice(2,16).join('\n')+'\n');
  assert.equal(chapter.markdown.tokens.filter(t=>t.tag==='blockquote' && t.nesting===1).length,3);
  assert.deepEqual(chapter.markdown.tokens.filter(t=>t.tag==='pre').map(t=>t.start),
    chapter.examples.map(example=>example.start));
  for (const {at,line,column} of points) {
    const sample=index.occurrence(first,at);
    const context=index.occurrence(first,at,true);
    const hit=index.occurrence(chapter,at);
    for (const item of [sample,context,hit]) {
      assert.equal(item.line,line);
      assert.equal(item.point.column,column);
      assert.equal(item.preview[item.point.offset],'>');
      assert.equal(item.examples[0].code,code);
      assert.equal(item.examples[0].active,[...code.matchAll(/>/g)][at].index);
    }
  }
  const lock=index.search({kind:'example',query:'lock'}).items[0];
  const context=index.occurrence(lock,1,true);
  assert.equal(context.currentExample,1);
  assert.equal(context.examples[1].code,'    lock();\n\n    lock();');
  assert.equal(context.line,15);
  assert.equal(context.point.column,9);
});

test('a quoted fence keeps its source in plain excerpts and needs a verified end and prefix',()=>{
  const index=new ManualIndex();
  const long='> context\n'.repeat(450);
  index.add('guide','long.md',long+'> ~~~c\n> run();\n> run();\n> ~~~\n'+long);
  const example=index.search({kind:'example',query:'run'}).items[0];
  const context=index.occurrence(example,1,true);
  assert.equal(context.markdown,undefined);
  assert.ok(context.preview.includes('> ~~~c\n> run();\n> run();\n> ~~~'));
  assert.equal(context.point.column,2);
  assert.equal(context.line,453);
  assert.equal(context.examples[context.currentExample].active,7);
  index.add('doc','incomplete.md','> ~~~c\n> no_end();\n>');
  index.add('doc','short.md','> ~~~~c\n> short();\n> ~~~');
  index.add('doc','expanded.md','   >  ~~~c\n   >\texpanded();\n   >  ~~~');
  assert.equal(index.search({kind:'example'}).counts.example,1);
});

test('search ignores apparent fences inside indented literals, missing closes and unsupported metadata',()=>{
  const index=new ManualIndex();
  index.add('doc','steps.md',['# Cases','','    ~~~c','    quoted();','    ~~~','',
    '~~~c extra','other();','~~~','','~~~c {linenums="1"}','real();','~~~',
    '','~~~~c','partial();','~~~'].join('\n'));
  const hits=index.search({kind:'example'});
  assert.deepEqual(hits.items.map(item=>item.examples[0].code),['real();']);
  assert.equal(index.search({query:'partial'}).items[0].examples.length,1);
});

test('long Markdown lists keep complete steps, nested content and displayed numbering in a late excerpt',()=>{
  for (const ordered of [true,false]) {
    const index=new ManualIndex();
    const steps=Array.from({length:75},(_,i)=>{
      const marker=ordered ? (i===0 ? '4.' : '1.') : '-';
      return marker+' Step_'+i+' '+('details '.repeat(24))+'\n\n   - Inner **item_'+i+'**\n   - [end_'+i+'](guide.md)';
    });
    const body='# Procedure\n\n'+steps.join('\n\n');
    index.add('doc','doc/steps.md',body);
    const hit=index.search({kind:'doc',query:'item_52'}).items[0];
    assert.ok(hit.markdown && hit.clipped && hit.preview.length<=8192);
    const first=Number(hit.preview.match(/Step_(\d+)/)[1]);
    assert.ok(first>0 && first<=52);
    const list=hit.markdown.tokens[0];
    assert.equal(list.tag,ordered?'ol':'ul');
    assert.equal(list.start,ordered ? 4+first : undefined);
    assert.ok(hit.preview.includes(steps[52]));
    assert.equal(hit.markdown.tokens.find(token=>token.text==='item_52').offset,hit.point.offset);
    assert.equal(hit.line,body.slice(0,body.indexOf('item_52')).split('\n').length);
    const full=index.occurrence(hit,0,true);
    assert.equal(full.markdown.links.length,steps.length);
    assert.equal(full.line,hit.line);
    assert.equal(full.point.column,hit.point.column);
  }
});

test('an oversized Markdown step keeps numbering, links, fences and real columns in later paragraphs',()=>{
  const index=new ManualIndex();
  const doc=['# Long step','','7. First','','1. Start '+'.'.repeat(6100),'',
    '   Second '+'.'.repeat(4400),'','   ~~~c','   sample();','   ~~~','',
    '   Test [**TARGET**](next.md)','','1. Finish'].join('\n');
  index.add('doc','doc/long.md',doc);
  const item=index.search({query:'TARGET'}).items[0];
  assert.equal(item.markdown.tokens[0].tag,'ol');
  assert.equal(item.markdown.tokens[0].start,8,'restore the displayed number, not the repeated source marker');
  assert.deepEqual(item.markdown.links,['next.md']);
  assert.ok(item.preview.startsWith('   Second') && item.preview.length<=8192);
  assert.equal(item.markdown.tokens.find(t=>t.text==='TARGET').offset,item.point.offset);
  assert.equal(item.point.column,doc.split('\n')[item.line-1].indexOf('TARGET'));
  assert.equal(item.examples[0].code,'sample();');
  const full=index.occurrence(item,0,true);
  assert.equal(full.point.column,item.point.column);
  assert.equal(full.line,item.line);
  assert.ok(full.preview.includes('1. Start'));
});

test('Markdown entities and escapes keep visible matches on their exact source columns',()=>{
  const index=new ManualIndex();
  const doc=[
    '# 线程 &amp; 中断','',
    'A &amp; CONFIG_STEP \\*closed\\* CONFIG_STEP',
    '[\\] &#x1F600; CONFIG_STEP](api/CONFIG_STEP.md) CONFIG_STEP',
    '\x60&amp; CONFIG_STEP\x60 &lt;b&gt; CONFIG_STEP'
  ].join('\n');
  index.add('doc','doc/escaped.md',doc);
  const first=index.search({kind:'doc',query:'CONFIG_STEP'}).items[0];
  const {tokens,links}=first.markdown;
  assert.equal(first.title,'线程 & 中断');
  assert.deepEqual(links,['api/CONFIG_STEP.md']);
  assert.equal(tokens.map(t=>t.text).join(''),
    '线程 & 中断A & CONFIG_STEP *closed* CONFIG_STEP ] 😀 CONFIG_STEP CONFIG_STEP &amp; CONFIG_STEP <b> CONFIG_STEP');
  const positions=[...doc.matchAll(/CONFIG_STEP/g)].map(hit=>hit.index);
  const mapped=[];
  for (const token of tokens) {
    if (token.offset===undefined) continue;
    assert.equal(doc.slice(token.offset,token.offset+token.text.length),token.text);
    for (const hit of token.text.matchAll(/CONFIG_STEP/g)) mapped.push(token.offset+hit.index);
  }
  assert.deepEqual(mapped,positions.filter((_,i)=>i!==3),'exclude the URL, keep both sides of the link');
  for (const [i,offset] of positions.entries()) assert.equal(index.occurrence(first,i).point.offset,offset);
});

test('Markdown image labels retain punctuation and dense escapes use a plain excerpt',()=>{
  const {indexMarkdown,markdownWindow}=require('../extension/manualMarkdown');
  const rows=[];
  indexMarkdown('![**A** &amp; \\[B\\] \x60CONFIG_PIN\x60](pins.png)','guide',row=>rows.push(row));
  const photo=markdownWindow(rows[0],0,4096).markdown.tokens.find(t=>t.tag==='img');
  assert.equal(photo.alt,'A & [B] CONFIG_PIN');
  const dense='\\*'.repeat(4200);
  indexMarkdown(dense,'guide',row=>rows.push(row));
  assert.equal(markdownWindow(rows[1],0,dense.length),undefined);
});

test('Markdown reference labels, nested destinations and titles never steal a visible match',()=>{
  const index=new ManualIndex();
  const doc=[
    '# Calls','',
    '[manual][CONFIG_STEP]\x60CONFIG_STEP\x60',
    '![icon [v2]][CONFIG_STEP]**CONFIG_STEP**',
    '[driver](api(v2)/CONFIG_STEP.md)\x60CONFIG_STEP\x60',
    '[note](read.md "state (1) CONFIG_STEP") **CONFIG_STEP**',
    '<https://example.org> [CONFIG_STEP](index.md)','',
    '[CONFIG_STEP]: guide.md'
  ].join('\n');
  index.add('doc','doc/steps.md',doc);
  const first=index.search({kind:'doc',query:'CONFIG_STEP'}).items[0];
  const offsets=first.markdown.tokens.filter(t=>t.text==='CONFIG_STEP').map(t=>t.offset);
  const positions=[...doc.matchAll(/CONFIG_STEP/g)].map(hit=>hit.index);
  assert.deepEqual(offsets,[1,3,5,7,8].map(i=>positions[i]));
  for (const i of [0,2,4,6]) assert.ok(!offsets.includes(index.occurrence(first,i).point.offset));
  assert.deepEqual(first.markdown.images,['guide.md']);
  assert.deepEqual(first.markdown.links,['guide.md','api(v2)/CONFIG_STEP.md','read.md','https://example.org','index.md']);
});

test('Markdown tables keep distinct matches and literal HTML never becomes a webview tag',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/table.md',[
    '# Flags', '', '| Task | Status |','| :--- | ---: |',
    '| 🙂 **CONFIG_TEST** | \x60CONFIG_TEST\x60 [CONFIG_TEST](doc.md) |','',
    '<script>hello</script> ![photo](https://example.org/image.png)'
  ].join('\n'));
  const first=index.search({query:'CONFIG_TEST'}).items[0];
  const {tokens,images,links}=first.markdown;
  const positions=tokens.filter(t=>t.text==='CONFIG_TEST').map(t=>t.offset);
  assert.equal(positions.length,3);
  for (const [at,offset] of positions.entries()) {
    const hit=index.occurrence(first,at);
    assert.equal(hit.point.offset,offset);
    assert.equal(hit.point.column,offset-hit.preview.lastIndexOf('\n',offset)-1);
  }
  assert.deepEqual(tokens.filter(t=>t.tag==='td' && t.nesting>0).map(t=>t.align),['left','right']);
  assert.ok(tokens.some(t=>t.text?.includes('<script>hello</script>')));
  assert.ok(!tokens.some(t=>t.tag==='script'));
  assert.deepEqual(images,['https://example.org/image.png']);
  assert.deepEqual(links,['doc.md']);
});

test('Markdown table breaks preserve literal code, escapes and repeated clickable source positions',()=>{
  const index=new ManualIndex();
  const src=['# Flags','','Read<br>Mode | Write \x60<br>\x60','--- | ---',
    'FIFO<br>FIFO \\| FIFO<BR />br | FIFO<br/>**FIFO**',
    '\x60<br>\x60 | \\<br> &lt;br&gt; <br id=x>','','raw <br> in prose'].join('\n');
  index.add('doc','doc/ports.md',src);
  const item=index.search({query:'FIFO'}).items[0];
  const tokens=item.markdown.tokens;
  assert.equal(tokens.filter(t=>t.tag==='br').length,4);
  assert.ok(tokens.some(t=>t.tag==='code' && t.text==='<br>'));
  assert.ok(tokens.some(t=>t.text?.includes('<br id=x>')));
  assert.ok(tokens.some(t=>t.text?.includes('raw <br> in prose')));
  assert.deepEqual(index.matchPage(item,0).columns,[[1,'Read Mode'],[2,'Write <br>']]);
  assert.equal(index.matchPage(item,0,'@col:1').total,3);
  const positions=[];
  for (const token of tokens) {
    if (token.offset===undefined) continue;
    assert.equal(src.slice(token.offset,token.offset+token.text.length),token.text);
    for (const m of token.text.matchAll(/FIFO/g)) positions.push(token.offset+m.index);
  }
  assert.deepEqual(positions,[...src.matchAll(/FIFO/g)].map(m=>m.index));
  assert.ok(tokens.some(t=>t.text==='br' && t.offset===src.indexOf('br | FIFO')));
});

test('escaped pipes in table cells keep repeated words on the correct side of each boundary',()=>{
  const index=new ManualIndex();
  const source=['# Flags','', 'Read | Write','--- | ---',
    'RX \\| CONFIG_TEST | CONFIG_TEST',
    '\x60TX \\|\\| CONFIG_TEST\x60 | CONFIG_TEST',
    '\\| CONFIG_TEST | [CONFIG_TEST](flags.md)','',
    'Plain | CONFIG_TEST'].join('\n');
  index.add('doc','flags.md',source);
  const first=index.search({query:'CONFIG_TEST'}).items[0];
  const tokens=first.markdown.tokens;
  const observed=[];
  for (const {text,offset} of tokens) {
    if (offset===undefined) continue;
    assert.equal(source.slice(offset,offset+text.length),text);
    for (const hit of text.matchAll(/CONFIG_TEST/g)) observed.push(offset+hit.index);
  }
  assert.deepEqual(observed,[...source.matchAll(/CONFIG_TEST/g)].map(m=>m.index));
  assert.equal(tokens.filter(t=>t.tag==='code' && t.nesting===1).length,1);
  assert.equal(tokens.filter(t=>t.tag==='code' && t.nesting===-1).length,1);
  assert.deepEqual(first.markdown.links,['flags.md']);
  assert.equal(index.matchPage(first,0,'@table').total,6);
  for (const [i,offset] of observed.entries()) assert.equal(index.occurrence(first,i).point.offset,offset);
});

test('distant Markdown excerpts share a bounded cache without leaking across source edits',()=>{
  const {indexMarkdown,markdownWindow}=require('../extension/manualMarkdown');
  const rows=[];
  for (const word of ['old','new']) {
    const body=Array.from({length:25},(_,i)=>word+' **'+i+'** '+'.'.repeat(700)).join('\n\n');
    indexMarkdown(body,'same.md',row=>rows.push(row),2048);
  }
  const [row,edited]=rows;
  const read=(i,source=row)=>markdownWindow(source,source.markdown.ranges[i].start,1024);
  const first=read(0),second=read(1);
  assert.match(first.summary,/old 0/,'keep a first paragraph when the next does not fit');
  for (let i=2;i<20;i++) read(i);
  assert.equal(read(0),first,'revisiting a window promotes it');
  assert.match(read(20).summary,/old 20/);
  assert.notEqual(read(1),second,'twenty windows maximum');
  assert.match(read(0,edited).summary,/new 0/);
  assert.equal(read(0),first);
  const full=markdownWindow(row,0,row.body.length);
  assert.equal(full.preview,row.body);
  assert.equal(read(0),first,'expansion does not evict the same excerpt');
  assert.equal(markdownWindow(row,row.body.length,1024),undefined);
});

test('long pipe tables repeat the header while preserving original row offsets and links',()=>{
  const index=new ManualIndex();
  const rows=Array.from({length:99},(_,i)=>
    '| **FLAG_'+i+'** | [doc](ref.md#'+i+') | '+('value '.repeat(12))+' |');
  const source=['# Options','','| Name | Link | CONFIG_HEADER |','| :--- | --- | ---: |',...rows].join('\n');
  index.add('doc','doc/options.md',source.replaceAll('\n','\r\n'));
  const first=index.search({query:'FLAG_'}).items[0];
  assert.deepEqual(first.tableRows,{first:1,last:32,total:99});
  const late=index.occurrence(first,76);
  assert.deepEqual(late.tableRows,{first:65,last:96,total:99});
  assert.equal(late.line,81);
  assert.equal(late.point.column,4);
  assert.equal(late.preview.slice(late.point.offset,late.point.offset+7),'FLAG_76');
  assert.ok(late.preview.length<8192 && !late.preview.includes('FLAG_63'));
  assert.equal(late.settings,undefined,'do not add options from a synthetic header');
  assert.ok(late.markdown.tokens.some(t=>t.text==='CONFIG_HEADER' && t.offset===undefined));
  assert.equal(late.markdown.tokens.find(t=>t.text==='FLAG_76').offset,late.point.offset);
  assert.equal(late.markdown.links[12],'ref.md#76');
  assert.equal(late.markdown,index.occurrence(first,77).markdown);
  const last=index.occurrence(first,98);
  assert.deepEqual(last.tableRows,{first:97,last:99,total:99});
  assert.equal(last.markdown.links.at(-1),'ref.md#98');
  assert.equal(late.markdown,index.occurrence(first,76).markdown,'reuse a previous group of rows');
  assert.equal(index.search({within:'doc/options.md'}).items[0].markdown.links.length,32);
  const full=index.occurrence(first,76,true);
  assert.equal(full.markdown.links.length,99);
  assert.equal(full.line,late.line);
  assert.equal(full.tableRows,undefined);
});

test('large Markdown tables never present a cut-off row as a formatted result',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/wide.md','# Table\n\n| A | B |\n| --- | --- |\n| '+ 'a'.repeat(9000)+' | huge |\n| next | ok |');
  const huge=index.search({query:'huge'}).items[0];
  assert.ok(huge.clipped && !huge.markdown && !huge.tableRows);
  const next=index.search({query:'next'}).items[0];
  assert.deepEqual(next.tableRows,{first:2,last:2,total:2});
  assert.equal(next.markdown.tokens.find(t=>t.text==='next').offset,next.point.offset);
});

test('short dense Markdown tables also respect the rendered token limit',()=>{
  const index=new ManualIndex();
  const source='| A | B | C | D |\n|---|---|---|---|\n'+'|a|b|c|d|\n'.repeat(300)+'|last|b|c|d|';
  index.add('guide','dense.md',source);
  const hit=index.search({query:'last'}).items[0];
  assert.ok(source.length<3400 && hit.clipped && !hit.expandable);
  assert.equal(hit.tableRows.last,301);
  assert.equal(hit.markdown.tokens.find(t=>t.text==='last').offset,hit.point.offset);
});

test('both bundled guide editions keep tables, image paths, links and complete code examples searchable',async()=>{
  for (const chinese of [true,false]) {
    const extension=path.resolve(__dirname,'../extension');
    const index=new ManualIndex();
    await collect(index,{extension,chinese},()=>{});
    const guide=chinese ? 'GETTING_STARTED.md' : 'GETTING_STARTED.en.md';
    const chapters=index.search({kind:'guide',within:guide});
    const directory=chapters.items.find(row=>row.title===(chinese?'查 Zephyr 手册':'Search the Zephyr manual'));
    const links=directory.markdown.tokens.filter(token=>token.chapter?.file===guide);
    assert.ok(links.length>=11);
    for (const {chapter} of links) {
      const target=chapters.items[chapter.index];
      assert.equal(target.title,chapter.title);
      assert.equal(target.parents.at(-1).title,directory.title);
      assert.ok(!target.clipped && target.markdown);
    }
    const query=chinese?'线程练习':'Thread tutorial';
    const task=index.search({kind:'guide',query}).items.find(row=>row.file.startsWith('GETTING_STARTED'));
    assert.ok(task.markdown.tokens.some(t=>t.tag==='table'));
    assert.ok(task.markdown.links.some(href=>href.includes('threads.')));
    const thread=task.markdown.tokens.find(t=>t.chapter?.file.includes('threads.'));
    assert.equal(thread.chapter.file,chinese?'guides/threads.md':'guides/threads.en.md');
    assert.equal(thread.chapter.line,1);
    const sample=index.search({kind:'guide',query:'sequence_errors'}).items.find(row=>row.file.includes('threads.'));
    assert.ok(sample.examples.some(block=>block.code.includes('sequence_errors')));
    const animation=index.search({kind:'guide',query:'program-authoring'}).items[0];
    assert.ok(animation.markdown.images.some(url=>url.includes('program-authoring')));
  }
});

test('Markdown text ranks include repeated terms and hidden URLs without indexing the chapter',()=>{
  const index=new ManualIndex();
  index.add('guide','path.md','# Next\n[via](bus.md)\n\n> use bus\n\n- use **bus**\n- skip bus');
  const item=index.search({query:'bus',kind:'guide'}).items[0];
  const ranks=index.markdownMatches(item);
  assert.deepEqual(ranks,{first:0,matches:[...item.preview.matchAll(/bus/g)].map(m=>m.index)});
  assert.equal(index.positionTables.size,0);
  assert.deepEqual(index.markScope(item,ranks,'use'),{first:0,ids:[1,2]});
  assert.equal(index.occurrence(item,1,false,'use').line,6);
});

test('first preview ranks respect whole settings and clipped words without filling the reading cache',()=>{
  const index=new ManualIndex();
  index.add('doc','bus.md','# Source\n\nCONFIG_BUS CONFIG_BUS_FAST CONFIG_BUS');
  const [item]=index.search({query:'CONFIG_BUS'}).items;
  assert.equal(item.point.exact,true);
  assert.equal(item.point.total,2);
  const clipped=end=>index.markdownMatches({...item,preview:item.preview.slice(0,end)});
  const first=item.point.offset,last=item.preview.lastIndexOf('CONFIG_BUS');
  assert.deepEqual(clipped(item.preview.indexOf('_FAST')),{first:0,matches:[first]});
  assert.deepEqual(clipped(last+9),{first:0,matches:[first]});
  assert.deepEqual(index.markdownMatches(item),{first:0,matches:[first,last]});
  assert.equal(index.positionTables.size,0);
  index.firstHits.clear();
  assert.deepEqual(index.markdownMatches(item),{first:0,matches:[first,last]});
  assert.equal(index.positionTables.size,0);
});

test('table click ranks follow source matches across hidden links, escaped cells and clipped windows',()=>{
  const index=new ManualIndex();
  const lines=['# Status','[label](bus.md)','', 'Left | Right','--- | ---',
    ...Array.from({length:480},(_,i)=>'R'+i+' bus\\|bus | **bus**')];
  index.add('doc','bus.md',lines.join('\n'));
  const item=index.search({query:'bus',kind:'doc'}).items[0];
  assert.equal(item.point.total,1441);
  const small=new ManualIndex();
  small.add('doc','board.md','# Bus status\nLeft | Right\n--- | ---\nflag | flag');
  const hit=small.search({query:'flag'}).items[0];
  assert.deepEqual(small.markdownMatches(hit),{first:0,matches:[hit.point.offset,hit.point.offset+7]});
  assert.equal(small.positionTables.size,0,'a preview does not index the whole chapter');
  for (const at of [1,2,3,743,1440]) {
    const hit=index.occurrence(item,at);
    const {first,matches}=index.markdownMatches(hit);
    assert.equal(matches[at-first],hit.point.offset);
    const scope=index.markScope(hit,{first,matches},'@col:2');
    assert.ok(scope.ids.length && scope.ids.every(id=>id>=first && id<first+matches.length));
    assert.ok(scope.ids.every((id,i)=>id===3*(scope.first+i+1)),
      'the hidden URL and earlier rows count only in the absolute source rank');
    assert.ok(matches.every(offset=>hit.preview.slice(offset,offset+3)==='bus'));
    if (at>10) assert.ok(first>0);
  }
  assert.equal(index.markdownMatches({...item,id:'0:0'}),undefined);
});
