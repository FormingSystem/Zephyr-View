'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {ManualIndex} = require('../extension/manualIndex');
const {createManual,selectedTerm,markup} = require('../extension/manualSearch');

test('Zephyr file roles retain captions, offsets, chapter navigation and literal code',()=>{
  const index=new ManualIndex();
  const source=['Device samples','==============','','See :zephyr_file:\x60kernel/timer.c#L2-L4\x60 and :zephyr_file:\x60API\n <include/zephyr/kernel.h>\x60.',
    'Read :zephyr_file:\x60guide <doc/start.rst>\x60 and :zephyr_file:\x60tests/kernel/\x60.',
    'Ignore :zephyr_file:\x60../private.c\x60 and :zephyr_file:\x60other:src/user.c\x60.',
    '','.. code-block:: rst','','   :zephyr_file:\x60kernel/ignore.c\x60'].join('\n');
  index.add('doc','doc/driver/samples.rst',source);
  index.add('doc','doc/start.rst','Start\n=====\n\nHello');
  const read=()=>index.search({kind:'doc',query:'samples'}).items[0];
  const item=read(),{tokens,links}=item.markdown;
  assert.deepEqual(links,['zephyr-file:kernel/timer.c#L2-L4','zephyr-file:include/zephyr/kernel.h',
    'zephyr-file:doc/start.rst','zephyr-file:tests/kernel/']);
  const anchors=tokens.filter(t=>t.tag==='a' && t.nesting===1);
  assert.deepEqual(anchors.map(t=>t.index),[0,1,2,3]);
  assert.equal(anchors[2].chapter.title,'Start');
  assert.equal(anchors[3].folder,true);
  const caption=tokens[tokens.indexOf(anchors[1])+1];
  assert.equal(caption.text,'API');
  assert.equal(item.preview.slice(caption.offset,caption.offset+3),'API');
  assert.equal(item.examples[0].code,':zephyr_file:\x60kernel/ignore.c\x60');
  assert.equal(read().markdown,item.markdown);
});

test('RST sublists preserve linked prose at the original offsets without activating literal bullets',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/contribute/rules.rst',['Rules','=====','','- Parent','','    - :zephyr_file:\x60Kernel timer tests <tests/kernel/timer>\x60',
    '      cover :zephyr_file:\x60kernel/timer.c\x60.','    - Another example','','      * **Drivers**','',
    '  Continue here.','','- Last example::','','    - :zephyr_file:\x60kernel/raw.c\x60','',
    'Separate paragraph.'].join('\n'));
  const item=index.search({kind:'doc',query:'cover'}).items[0];
  const {tokens,links}=item.markdown;
  assert.deepEqual(links,['zephyr-file:tests/kernel/timer','zephyr-file:kernel/timer.c']);
  assert.deepEqual(tokens.filter(t=>t.tag==='li' || t.tag==='ul').map(t=>(t.nesting<0?'/':'')+t.tag),
    ['ul','li','ul','li','/li','li','ul','li','/li','/ul','/li','/ul','/li','li','/li','/ul']);
  for (const t of tokens.filter(t=>t.text && t.offset!==undefined))
    assert.equal(item.preview.slice(t.offset,t.offset+t.text.length),t.text);
  assert.match(item.snippet,/Kernel timer tests\s+cover kernel\/timer.c/);
});

test('guide search keeps code fences, native line numbers and stable API ranking', () => {
  const index = new ManualIndex();
  index.add('guide','guide.md','# Welcome\n## Reading\n~~~c\n# not a heading\nk_mutex_lock();\n~~~\n## Another chapter\n');
  index.add('doc','doc/locks.rst','Locking\n=======\n\nTry :c:func:\u0060k_mutex_lock\u0060 here.\n');
  index.add('api','include/zephyr/kernel.h',[
    '/** @brief Take a mutex. */','__syscall int k_mutex_lock(struct k_mutex *m,','                           k_timeout_t timeout);',
    '/** @brief Define a mutex. */','#define K_MUTEX_DEFINE(name) {}',
    '/** @brief no declaration. */','k_mutex_lock(&m, 0);'].join('\r\n'));
  const result = index.search({query:'K_MUTEX_LOCK()'});
  assert.deepEqual(result.counts,{all:3,api:1,guide:1,doc:1,example:1});
  assert.equal(result.items[0].title,'k_mutex_lock');
  assert.equal(result.items[0].line,2);
  const doc = result.items.find(row=>row.kind==='doc');
  assert.equal(doc.title,'Locking');
  assert.equal(doc.line,4);
  assert.deepEqual(doc.references,['k_mutex_lock']);
  assert.deepEqual(result.items[0].references,[]);
  assert.equal(doc.snippet,'Locking Try k_mutex_lock here.');
  const guide = result.items.find(row=>row.kind==='guide');
  assert.equal(guide.title,'Reading');
  assert.equal(guide.line,5);
  assert.equal(index.search({kind:'api',query:'互斥锁'}).items[1].line,5);
  assert.equal(index.search({query:'K_MUTEX_DEFINE'}).items[0].title,'K_MUTEX_DEFINE');
});

test('callback declarations use their typedef and API lookups prioritize explanatory documentation',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/sample.rst','Example\n=======\nint rc = k_mutex_lock(lock, timeout);');
  index.add('doc','doc/mutexes.rst','Locking\n=======\nUse :c:func:\x60k_mutex_lock\x60.');
  index.add('api','include/zephyr/kernel.h',[
    '/** Lock */','int k_mutex_lock(void);',
    '/** Iterate over threads */','typedef void (*k_thread_user_cb_t)(struct k_thread *thread, void *user_data);',
    '/** Callback */','typedef int ( *visit_device_t )(int);',
    '/** Unsupported field */','int (*get)(void);'].join('\n'));
  assert.deepEqual([...index.symbols],['k_mutex_lock','k_thread_user_cb_t','visit_device_t']);
  const list=index.search({query:'k_mutex_lock'}).items;
  assert.deepEqual(list.map(row=>row.title),['k_mutex_lock','Locking','Example']);
  assert.deepEqual(list[2].references,['k_mutex_lock']);
});

test('API peers use the nearest documented group and keep file-local order after an edit',async t=>{
  const index=new ManualIndex();
  const header=[
    '/** @defgroup locks Mutex APIs', ' * @ingroup kernel', ' * @{', ' */',
    '/** Init. */ int setup(void);',
    '/** @defgroup other Nested group @{ */','/** Child. */ int k_mutex_child(void);','/** @} */',
    '/** Lock. */ int k_mutex_lock(void);','/** Release. */ int finish(void);','/** @} */',
    '/** Unrelated. */ int k_mutex_extra(void);',
    '/** \\addtogroup locks */','/** @{ */','/** Wrapper. */ int more(void);','/** @} */',
    '/** @defgroup open Incomplete @{ */','/** Orphan. */ int orphan(void);','/** Second. */ int second(void);'
  ].join('\n');
  index.add('api','codes.h','/** @defgroup codes Types @{ */\n#define KEY_T 1\n/** Value. */\n#define VALUE_T 2\n/** @} */');
  assert.deepEqual(index.search({kind:'api',within:'codes.h',group:'codes'}).items.map(row=>row.title),['KEY_T','VALUE_T']);
  index.add('api','kernel.h',header);
  index.add('api','other.h','/** @defgroup locks Another @{ */\n/** Other. */ int outside(void);\n/** @} */');
  const query={kind:'api',within:'kernel.h',group:'locks'};
  const names=result=>result.items.map(item=>item.title);
  assert.deepEqual(names(index.search(query)),['setup','k_mutex_lock','finish','more']);
  assert.deepEqual(index.search({query:'k_mutex_lock'}).items[0].group,
    {id:'locks',title:'Mutex APIs',index:1,total:4});
  assert.deepEqual(names(index.search({...query,query:'release'})),['finish']);
  assert.deepEqual(names(index.search({...query,group:'missing'})),[]);
  assert.equal(index.search({...query,group:undefined}).items.length,8);
  assert.equal(index.search({query:'orphan'}).items[0].group,undefined);
  assert.equal(index.search({query:'k_mutex_extra'}).items[0].group,undefined);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-group-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'kernel.h'),header.replace('defgroup locks','defgroup changed'));
  assert.equal(await index.updateFile(root,'kernel.h'),true);
  assert.deepEqual(names(index.search(query)),['more']);
  assert.deepEqual(names(index.search({...query,group:'changed'})),['setup','k_mutex_lock','finish']);
  assert.equal(index.search({query:'k_mutex_lock'}).items[0].group.id,'changed');
});

test('exact configuration references in Zephyr take priority over guide examples and longer names',()=>{
  const index=new ManualIndex();
  index.add('guide','guide.md','# Look up CONFIG_SERIAL\nCONFIG_SERIAL');
  index.add('doc','doc/related.rst','Console\n=======\nCONFIG_SERIAL_OTHER');
  index.add('doc','doc/serial.rst','Serial\n======\nCONFIG_SERIAL_OTHER\nCONFIG_SERIAL=y');
  index.add('doc','doc/options.rst','Options\n=======\n:kconfig:option:\x60CONFIG_SERIAL\x60');
  const list=index.search({query:'config_serial'}).items;
  assert.deepEqual(list.slice(0,2).map(item=>item.title),['Options','Serial']);
  assert.equal(list[1].line,4);
  assert.deepEqual(list[1].references,['CONFIG_SERIAL_OTHER','CONFIG_SERIAL']);
  assert.deepEqual(list[1].settings,['CONFIG_SERIAL_OTHER','CONFIG_SERIAL']);
});

test('build comparison uses unique complete symbols in the excerpt even after the link limit',()=>{
  const index=new ManualIndex();
  const names=Array.from({length:21},(_,i)=>'CONFIG_ITEM_'+i);
  const start='# Compare\n'+names.join(' ')+' CONFIG_ITEM_1 ';
  index.add('guide','guide.md',start+' '.repeat(3391-start.length)+'CONFIG_CUT_OFF');
  const first=index.search({query:'compare'}).items[0];
  assert.ok(first.clipped);
  assert.equal(first.references.length,16);
  assert.deepEqual(first.settings,names);
});

test('chapter occurrences span clipped excerpts and use exact UTF-16 source columns',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/io.rst',[
    'UART','====','CONFIG_SERIAL_X','🙂 CONFIG_SERIAL and CONFIG_SERIAL',
    'x'.repeat(5000),'  :kconfig:option:\x60CONFIG_SERIAL\x60 CONFIG_SHELL'
  ].join('\r\n'));
  index.add('api','kernel.h','/** CONFIG_SERIAL CONFIG_SERIAL */\nint open_uart(void);');
  const page=index.search({query:'CONFIG_SERIAL'});
  const first=page.items.find(item=>item.kind==='doc');
  assert.equal(page.items.find(item=>item.kind==='api').point,undefined);
  assert.deepEqual([first.point.total,first.line,first.point.column],[3,4,3]);
  const matches=index.matchPage(first,1);
  assert.deepEqual(matches.rows.map(r=>[r.line,r.column,r.match]),[
    [4,3,'CONFIG_SERIAL'],[4,21,'CONFIG_SERIAL'],[6,19,'CONFIG_SERIAL']
  ]);
  const table=index.active;
  const one=index.matchPage(first,0,'L4:22 serial');
  assert.deepEqual(one.rows.map(r=>r.at),[1]);
  assert.equal(index.matchPage(first,0,'l4:2').total,0,'column must be exact');
  assert.deepEqual(index.matchPage(first,0,'l4 AND').rows.map(r=>r.at),[0,1]);
  assert.equal(index.matchPage(first,0,'L4:0').total,0);
  assert.equal(index.matchPage(first,0,'x'.repeat(121)),undefined);
  assert.equal(index.occurrence(first,1).point.column,21);
  assert.equal(index.active,table,'use the picker line table when jumping');
  const last=index.occurrence(first,2);
  assert.equal(last.line,6);
  assert.equal(last.point.firstLine,4);
  assert.equal(last.point.column,19);
  assert.equal(last.preview.slice(last.point.offset,last.point.offset+13),'CONFIG_SERIAL');
  assert.deepEqual(last.settings,['CONFIG_SERIAL','CONFIG_SHELL']);
  assert.ok(last.clipped);
  assert.deepEqual(index.occurrence(first,0),first);
  assert.equal(page.items[0].point.at,0);
  for (const at of [3,-1,1.5,'2']) assert.equal(index.occurrence(first,at),undefined);
  index.add('guide','commands.md','# Code\nUse [a.b] then [a.b] and [axb]');
  const brackets=index.search({query:'[a.b]'}).items[0];
  assert.equal(brackets.point.total,2);
  assert.equal(index.occurrence(brackets,1).point.column,15);
});

test('long Markdown sections expand on request, including from the outline and at a later match',()=>{
  const index=new ManualIndex();
  const body='# Details\n\nMarker at the start.\n\n'+
    'An ordinary paragraph.\n\n'.repeat(250)+'| Field | Value |\n|---|---|\n| **Marker** | 2 |\n\n~~~c\nready();\n~~~';
  index.add('guide','read.md',body);
  const first=index.search({query:'marker'}).items[0];
  assert.ok(first.clipped && first.expandable && !first.inSection);
  const second=index.occurrence(first,1);
  const whole=index.occurrence(first,1,true);
  assert.equal(whole.preview,body);
  assert.ok(whole.inSection && !whole.clipped);
  assert.equal(whole.line,second.line);
  assert.equal(whole.point.column,second.point.column);
  assert.equal(whole.point.offset,body.lastIndexOf('Marker'));
  assert.ok(whole.markdown.tokens.some(t=>t.tag==='table'));
  assert.equal(whole.examples[0].code,'ready();');
  assert.deepEqual(index.occurrence(whole,1,false),second);
  assert.equal(index.search({query:'marker'}).items[0],first,'the ranked page stays compact');
  const outline=index.search({within:'read.md'}).items[0];
  assert.ok(!outline.point);
  assert.equal(index.occurrence(outline,0,true).preview,body);
  index.add('doc','big.md',body+'\n\n'+'large paragraph\n\n'.repeat(5000));
  const huge=index.search({within:'big.md',query:'Marker'}).items[0];
  assert.ok(!huge.expandable && index.occurrence(huge,0,true).clipped);
});

test('expanding RST reuses its full window across matches without replacing a leading excerpt',()=>{
  const index=new ManualIndex();
  const file='doc/kernel/scheduling.rst';
  const text='Scheduling\n==========\n\nMarker one.\n\n'+'A paragraph with **timing**.\n\n'.repeat(180)+
    'Marker two.\n\n.. code-block:: c\n\n   k_yield();\n\n.. image:: states.svg\n';
  index.add('doc',file,text);
  const first=index.search({within:file,kind:'doc',query:'Marker'}).items[0];
  assert.ok(first.expandable && first.clipped && !first.examples);
  assert.deepEqual(first.markdown.images,[]);
  const full=index.occurrence(first,0,true);
  assert.ok(full.inSection && !full.clipped);
  assert.notEqual(full.markdown,first.markdown);
  assert.deepEqual(full.markdown.images,['states.svg']);
  assert.equal(full.examples[0].code,'k_yield();');
  const last=index.occurrence(first,1,true);
  assert.equal(last.markdown,full.markdown);
  assert.equal(last.point.offset,text.lastIndexOf('Marker'));
  const section=index.occurrence(first,0,true,'two');
  assert.equal(section.point.at,1);
  assert.equal(section.markdown,full.markdown);
  const collapsed=index.occurrence(last,1);
  assert.ok(collapsed.clipped && !collapsed.inSection);
  assert.deepEqual([collapsed.line,collapsed.point.column],[last.line,last.point.column]);
  assert.equal(index.occurrence(first,0).markdown,first.markdown);
  const outline=index.search({within:file,kind:'doc'}).items[0];
  assert.ok(!outline.point && outline.expandable);
  assert.equal(index.occurrence(outline,0,true).markdown,full.markdown);
  index.add('doc','doc/large.rst',text+'x'.repeat(65536));
  const large=index.search({within:'doc/large.rst',kind:'doc',query:'Marker'}).items[0];
  assert.ok(!large.expandable && index.occurrence(large,0,true).clipped);
});

test('example context preserves a full late code block with or without a search term',()=>{
  const index=new ManualIndex();
  const lead='A paragraph about Zephyr.\n\n'.repeat(160);
  const code='    setup();\n'.repeat(200)+'    last_step();';
  index.add('doc','doc/long.rst','Context\n=======\n'+lead+'The chosen call.\n\n.. code-block:: c\n\n'+code+'\n\nDone.\n\n'+lead);
  for (const query of ['last_step','']) {
    const original=index.search({kind:'example',query}).items[0];
    const expanded=index.occurrence(original,0,true);
    assert.ok(expanded.clipped);
    assert.ok(expanded.preview.includes('The chosen call.'));
    assert.ok(expanded.preview.includes('Done.'));
    assert.equal(expanded.examples[expanded.currentExample].code,original.examples[0].code);
    assert.equal(expanded.line,original.line);
    assert.deepEqual(index.occurrence(expanded,0),original);
  }
});

test('only complete manual examples offer copying and preserve code indentation and match offsets',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/locks.rst',[
    'Mutex','=====','Use k_mutex_lock.','','.. code-block:: c','','    if (a) {','        k_mutex_lock(a);','    }',
    '', 'Another example.', '', '.. code-block:: c', '    :linenos:', '', '    numbered();'
  ].join('\r\n'));
  const first=index.search({query:'k_mutex_lock'}).items[0];
  assert.equal(first.examples.length,2);
  assert.equal(first.examples[1].code,'numbered();');
  assert.equal(first.examples[0].code,'if (a) {\n    k_mutex_lock(a);\n}');
  const selected=index.occurrence(first,1).examples[0];
  assert.equal(selected.code.slice(selected.active,selected.active+12),'k_mutex_lock');
  assert.deepEqual(index.search({query:'code-block'}).items[0].examples.map(b=>b.code),['numbered();']);
  index.add('guide','sample.md','# Demo\n~~~text\n# not a title\n~~~\n~~~c extra\nskipped\n~~~\n~~~c\nmissing end');
  const md=index.search({query:'demo'}).items[0];
  assert.equal(md.examples.length,1);
  assert.equal(md.examples[0].code,'# not a title');
  index.add('doc','doc/clip.rst','Testing\n=======\n.. code-block:: c\n\n    '+'call();\n    '.repeat(450));
  assert.equal(index.search({query:'testing'}).items[0].examples,undefined,'clipped code is not a complete example');
});

test('RST tab stops preserve raw columns, leading code tabs and mixed indentation when copying',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/usb.rst',[
    'USB','===','','.. code-block:: c','\t:caption: Wait','','\twhile (!dtr) {',
    '\t\tk_sleep(K_MSEC(100));','        }','','.. note::','','\t.. code-block:: c','',
    '\t\twhile (busy) {','                \tk_sleep(1);','\t\t}','','.. A comment',
    '\t.. code-block:: c','','\t\tk_sleep(2);','','.. code:: c','','    if (ok) {','\tk_sleep(3);','    }'
  ].join('\r\n'));
  const req={kind:'example',query:'k_sleep'};
  const items=index.search(req).items;
  assert.deepEqual(items.map(i=>[i.line,i.point.column]),[[8,2],[16,17],[27,1]]);
  assert.equal(items[0].examples[0].caption,'Wait');
  assert.deepEqual(items.map(i=>i.examples[0].code),[
    'while (!dtr) {\n\tk_sleep(K_MSEC(100));\n}',
    'while (busy) {\n\tk_sleep(1);\n}',
    'if (ok) {\n    k_sleep(3);\n}'
  ]);
  for(const item of items){
    const context=index.occurrence(item,0,true);
    const card=context.examples[context.currentExample];
    assert.equal(card.code,item.examples[0].code);
    assert.equal(card.code.slice(card.active,card.active+7),'k_sleep');
  }
  assert.deepEqual(index.resultPage(req,0).rows.map(row=>row.line),[8,16,27]);
});

test('nested RST examples keep captions, original coordinates and complete source only',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/steps.rst',[
    'Steps','=====','#. Prepare:', '', '   .. code-block:: c++','      :caption: Try lock()','      :linenos:',
    '      :emphasize-lines: 2,3','','      if (ready) {','          lock();','      }','',
    '   Continue in prose.','','   .. sourcecode:: bash','','      west spdx','','.. note::','',
    '   .. code:: bash','','      west spdx -d app','',
    '.. code-block:: c','   :dedent: 4','','    lock();','','.. code-block:: c','','    lock();','  incomplete();',
    '', '.. A comment','','   .. code-block:: c','','      lock();'
  ].join('\r\n'));
  const request={kind:'example',query:'lock'};
  const {items}=index.search(request);
  assert.equal(items.length,1);
  const [item]=items;
  assert.deepEqual([item.line,item.point.column,item.point.total],[11,10,1]);
  const [card]=item.examples;
  assert.equal(card.caption,'Try lock()');
  assert.equal(card.language,'c++');
  assert.equal(card.code,'if (ready) {\n    lock();\n}');
  assert.equal(card.active,card.code.indexOf('lock'));
  const context=index.occurrence(item,0,true);
  assert.equal(context.currentExample,0);
  assert.equal(context.examples[0].code,card.code);
  assert.ok(context.preview.slice(context.examples[0].end).startsWith('   Continue in prose.'));
  assert.deepEqual(index.search({kind:'example',query:'west spdx'}).items.map(i=>[i.line,i.examples[0].code]),
    [[18,'west spdx'],[24,'west spdx -d app']]);
  assert.equal(index.search({kind:'example',query:'Try'}).items.length,0);
});

test('example declarations use exact names, reuse one index, and move with edited headers',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-declarations-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  index.add('doc','example.md','# Example\n\nother()\n\n~~~c\nLOCK(); lock_ext(); lock(); lock();\n~~~');
  index.add('api','first.h','/** Old */ int lock(int a);');
  index.add('api','second.h','/** Other */ int other(void);\n/** Use */\nvoid lock(\n\n  int b);');
  const sample=()=>index.search({kind:'example',query:'lock'}).items[0].examples[0];
  assert.deepEqual(sample().apis,[{name:'lock',total:2}]);
  assert.equal(index.declarations,undefined);
  assert.equal(index.declaration('lock',0).file,'first.h');
  const built=index.declarations;
  const second={index:1,line:3,file:'second.h',total:2,signature:'void lock(\n\n  int b);'};
  assert.deepEqual(index.declaration('lock',1),second);
  assert.equal(index.declarations,built);
  assert.equal(index.declaration('lock',2),undefined);
  assert.equal(index.declaration('LOCK',0),undefined);
  await fs.writeFile(path.join(root,'first.h'),'');
  assert.ok(await index.updateFile(root,'first.h'));
  assert.deepEqual(sample().apis,[{name:'lock',total:1}]);
  assert.deepEqual(index.declaration('lock',0),{...second,total:1});
  assert.notEqual(index.declarations,built);
  await fs.writeFile(path.join(root,'second.h'),'/** Other */ int other(void);\n/** New */ long lock(int c);');
  assert.ok(await index.updateFile(root,'second.h'));
  assert.equal(index.declaration('lock',0).signature,'long lock(int c);');
});

test('example searches return complete blocks with original line and column, not prose or longer API names',()=>{
  const index=new ManualIndex();
  index.add('api','kernel.h','/** Lock */\nint k_mutex_lock(void);');
  index.add('doc','doc/locks.rst',[
    'Locks','=====','k_mutex_lock in prose.', '','.. code-block:: c','','    k_mutex_lock_ext(a);',
    '', 'More text.','','.. code-block:: c','','    if (a) {','        k_mutex_lock(a);','','        k_mutex_lock(b);','    }',
    '', 'Another call.', '', '.. code-block:: c', '', '    k_mutex_lock(c);', '', 'Next', '====', 'k_mutex_lock().'
  ].join('\r\n'));
  index.add('guide','guide.md','# Usage\n   ~~~c++\ntry_k_mutex_lock(); k_mutex_lock();\n   ~~~\n~~~c\nk_mutex_lock();');
  index.add('doc','doc/large.rst','.. code-block:: c\n\n    k_mutex_lock();'+'x'.repeat(4000));
  const query={kind:'example',query:'k_mutex_lock()'};
  const result=index.search(query);
  assert.equal(result.counts.example,3);
  assert.equal(new Set(result.items.map(row=>row.id)).size,3);
  const [first,second,guide]=result.items;
  assert.deepEqual(result.items.map(item=>[item.line,item.point.column]),[[14,8],[23,4],[3,20]]);
  assert.equal(first.point.total,2);
  assert.equal(first.outline.index,0);
  const moved=index.occurrence(first,1);
  assert.equal(moved.line,16);
  assert.equal(moved.point.column,8);
  assert.equal(moved.point.firstLine,14);
  const block=moved.examples[0];
  assert.deepEqual(block.apis,[{name:'k_mutex_lock',total:1}]);
  assert.equal(block.code,'if (a) {\n    k_mutex_lock(a);\n\n    k_mutex_lock(b);\n}');
  assert.equal(block.active,block.code.lastIndexOf('k_mutex_lock'));
  const context=index.occurrence(first,1,true);
  assert.equal(context.id,first.id);
  assert.equal(context.point.total,2,'only step through matches in the selected example');
  assert.equal(context.currentExample,1,'a previous block containing a longer identifier remains visible');
  assert.equal(context.examples[1].active,block.active);
  assert.equal(context.line,moved.line);
  assert.equal(context.point.column,moved.point.column);
  assert.equal(context.preview.slice(context.point.offset,context.point.offset+12),'k_mutex_lock');
  assert.ok(context.preview.includes('More text.'));
  assert.deepEqual(index.occurrence(context,1,false),moved);
  assert.equal(index.occurrence(second,0,true).currentExample,2);
  assert.equal(second.examples[0].code,'k_mutex_lock(c);');
  assert.equal(guide.examples[0].language,'c++');
  const expandedGuide=index.occurrence(guide,0,true);
  assert.ok(expandedGuide.markdown);
  assert.equal(expandedGuide.currentExample,0);
  assert.equal(expandedGuide.examples[0].active,20);
  assert.equal(expandedGuide.point.column,20);
  assert.equal(index.search({kind:'example',query:'lock(b) if'}).counts.example,1);
  assert.equal(index.search({kind:'example',query:'if lock(c)'}).counts.example,0,'terms must share a block');
  assert.equal(index.search(query),result);
});

test('exact searches share code block counts with other tabs, page filters and revisits',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-examples-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  index.add('api','driver.h','/** Open */ int bus_open(void);\n/** Close */ int bus_close(void);');
  index.add('doc','a.md','# Open\n~~~c\nbus_open(); bus_open(); CONFIG_BUS;\n~~~');
  index.add('doc','b.md','# Another\n~~~c\nbus_open(); bus_close_later(); CONFIG_BUS_LOG;\n~~~');
  let visits=0;
  const read=index.examplesFor.bind(index);
  index.examplesFor=row=>{visits++;return read(row);};
  const api={kind:'api',query:'bus_open()'};
  assert.equal(index.search({...api,query:'bus_'}).counts.example,undefined);
  assert.equal(visits,0);
  const first=index.search(api);
  assert.equal(first.counts.example,2);
  assert.equal(first.items[0].exampleCount,2);
  assert.equal(index.search({...api,within:'driver.h'}).counts.example,undefined);
  assert.equal(index.search({query:'CONFIG_BUS',kind:'api'}).counts.example,1);
  assert.equal(index.search({...api,query:'bus_close'}).items[0].exampleCount,0);
  const previous=visits;
  const examples={query:'BUS_OPEN',kind:'example'};
  const subset=index.search({...examples,subset:'b.md'});
  assert.equal(subset.counts.example,1);
  assert.equal(subset.originalCount,2);
  assert.equal(index.search(examples).counts.example,2);
  assert.equal(visits,previous,'reuse the ranked blocks after other searches');
  await fs.writeFile(path.join(root,'a.md'),'# Changed\n~~~c\nother();\n~~~');
  assert.ok(await index.updateFile(root,'a.md'));
  assert.equal(index.search(api).items[0].exampleCount,1);
  assert.equal(index.search(examples).items[0].file,'b.md');
});

test('example picker counts distinct co-occurring blocks, reuses their ranks and follows saves',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-pairs-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  index.add('api','bus.h','/** Acquire */ void take_bus(int t);\n/** Release */ void release_bus(void);');
  index.add('doc','bus.md','# Calls\nrelease_bus();\n'+Array.from({length:44},(_,i)=>
    '~~~c\ntake_bus('+i+'); '+(i%2 ? 'release_bus(); release_bus();' : 'release_bus_later();')+
    (i===2 ? ' CONFIG_WAIT' : '')+'\n~~~\n').join(''));
  const request={kind:'example',query:'take_bus'};
  index.search(request);
  assert.equal(index.exampleFilter,undefined);
  const first=index.resultPage(request,0);
  assert.deepEqual(first.companions,[{name:'release_bus',count:22},{name:'CONFIG_WAIT',count:1}]);
  const original=index.exampleFilter;
  const anchored=index.resultPage(request,0,'',43);
  assert.equal(anchored.anchor,43);
  assert.deepEqual(anchored.companions.map(item=>item.retained),[21,undefined]);
  assert.equal(index.resultPage(request,0,'@release_bus',43).retained,21);
  assert.equal(index.resultPage(request,0,'@release_bus',42).retained,undefined);
  assert.equal(index.resultPage(request,0,'@release_bus',1).retained,0);
  assert.equal(index.resultPage(request,0,'@release_bus',0).retained,undefined);
  assert.equal(index.resultPage(request,0,'@release_bus',44),undefined);
  assert.deepEqual(first.companions,anchored.companions.map(({retained,...item})=>item),'do not mutate suggestions');
  assert.equal(index.resultPage(request,0,'@RELEASE_BUS').total,0);
  assert.equal(index.resultPage(request,0,'@release_bus_later').total,0,'undocumented symbol');
  assert.equal(index.resultPage(request,0,'@CONFIG_WAIT').rows[0].at,2);
  const filtered={...request,subset:'@release_bus'};
  const last=index.search({...filtered,page:1});
  assert.deepEqual(last.originalRanks,[41,43]);
  assert.equal(last.originalCount,44);
  assert.equal(index.resultPage(filtered,0).companions,undefined);
  assert.equal(index.resultPage(request,13,filtered.subset).rows[1].at,27);
  assert.equal(index.exampleFilter,original);
  await fs.writeFile(path.join(root,'bus.md'),'# New\n~~~c\ntake_bus(0); release_bus();\n~~~');
  assert.ok(await index.updateFile(root,'bus.md'));
  assert.deepEqual(index.search(filtered).originalRanks,[0]);
  await fs.writeFile(path.join(root,'bus.h'),'/** Acquire */ void take_bus(int t);');
  assert.ok(await index.updateFile(root,'bus.h'));
  assert.equal(index.search(filtered).counts.example,0);
});

test('going back to an example query reuses its name index within a bounded reading history',()=>{
  const index=new ManualIndex();
  index.add('doc','board.md','# Board\n'+Array.from({length:80},(_,i)=>
    '~~~c\ninit(); CONFIG_CORE CONFIG_PORT_'+(i%2)+' '+(i%2?'wake':'sleep')+' '+(i%3?'pin':'adc')+'\n~~~\n').join(''));
  const request=query=>({query,kind:'example'});
  const open=query=>index.resultPage(request(query),0,'@CONFIG_CORE');
  assert.equal(open('init').total,80);
  const original=index.exampleFilter;
  assert.equal(original.cost,240);
  for (const query of ['wake','pin','sleep']) open(query);
  const rowFor=index.rowFor.bind(index);
  let reads=0;
  index.rowFor=id=>{reads++;return rowFor(id);};
  assert.equal(open('init').total,80);
  assert.equal(reads,12,'only fetch visible picker rows');
  assert.equal(index.exampleFilter,original);
  open('adc');
  assert.equal(index.exampleFilters.size,4);
  assert.ok(index.exampleFilters.has(original.ids),'recent visit promoted');
  assert.equal([...index.exampleFilters.values()].some(set=>set.byBlock.length===40 &&
    set.byName.has('CONFIG_PORT_1')),false,'oldest ranking dropped');
  index.add('doc','other.md','# New\n~~~c\ninit(); CONFIG_CORE\n~~~');
  assert.equal(index.exampleFilters.size,0);
  assert.equal(open('init').total,81);
  assert.notEqual(index.exampleFilter,original);
});

test('a single dense example ranking releases inactive name indexes',()=>{
  const index=new ManualIndex();
  const names=Array.from({length:220},(_,i)=>'CONFIG_KEY_'+i).join(' ');
  index.add('doc','dense.md','# Demo\n'+('~~~c\nstart(); '+names+'\n~~~\n').repeat(300)+'~~~c\nstop();\n~~~\n'.repeat(2));
  const open=query=>index.resultPage({query,kind:'example'},0);
  open('stop');
  open('start');
  assert.ok(index.exampleFilter.cost>65536);
  assert.equal(index.exampleFilters.size,1);
  open('stop');
  assert.equal(index.exampleFilters.size,1);
  assert.equal(index.exampleFilter.cost,2);
});

test('edit applied filters using original ranks and reuse the posting lists even across pages',()=>{
  const index=new ManualIndex();
  index.add('doc','gpio.md','# Calls\n'+Array.from({length:120},(_,i)=>
    '~~~c\ninit(); '+(i%2 ? ' CONFIG_LOG' : '')+(i%3 ? '' : ' CONFIG_DMA')+'\n~~~\n').join(''));
  const base={kind:'example',query:'init'};
  const req={...base,subset:'@CONFIG_LOG',page:2};
  const before=index.search(req);
  const original=before.originalRanks[13];
  assert.equal(original,107);
  const mapping=index.exampleFilter;
  const narrow=index.resultPage(req,0,'@CONFIG_LOG @CONFIG_DMA',105,true);
  assert.equal(narrow.total,20);
  assert.equal(narrow.retained,17);
  assert.equal(narrow.edit,true);
  assert.equal(index.resultPage(req,0,'@CONFIG_DMA',original,true).retained,undefined);
  const restore=index.resultPage(req,original,'',original,true);
  assert.equal(restore.rows.at(-1).at,107);
  assert.equal(restore.retained,original);
  assert.equal(restore.total,120);
  assert.equal(index.exampleFilter,mapping);
  assert.equal(index.search(req),before);
  assert.equal(index.resultPage(req,0,'',0).total,60);
  assert.equal(index.resultPage(base,0,'',0,true),undefined);
});

test('combine exact API names with file and title, keeping block ranks without rescanning example text',()=>{
  const index=new ManualIndex();
  index.add('api','bus.h','/** Lock */ void take_bus(void);\n/** Unlock */ void release_bus(void);');
  for (const path of ['input.md','output.md']) {
    index.add('doc',path,'# Example\n'+Array.from({length:96},(_,i)=>
      '~~~c\ntake_bus(); '+(i%2 ? 'release_bus(); release_bus();' : '')+
      (i%3 ? '' : ' CONFIG_WAIT')+'\n~~~\n').join(''));
  }
  const request={kind:'example',query:'take_bus'};
  const page=(query,anchor)=>index.resultPage(request,0,query,anchor);
  const pair='@release_bus @CONFIG_WAIT';
  const first=page('@release_bus',99);
  const wait=first.companions.find(item=>item.name==='CONFIG_WAIT');
  assert.deepEqual(wait,{name:'CONFIG_WAIT',count:32,filter:pair,retained:16});
  assert.equal(first.companions,page('@release_bus',99).companions);
  assert.equal(page('@release_bus',98).companions[0].retained,undefined);
  const {byBlock}=index.exampleFilter;
  assert.equal(byBlock[99].filter(name=>name==='release_bus').length,1);
  let reads=0;
  const get=index.rowFor.bind(index);
  index.rowFor=id=>{reads++;return get(id);};
  const complete=page('INPUT @release_bus @CON',3);
  assert.equal(complete.total,0);
  assert.deepEqual(complete.companions,[{name:'CONFIG_WAIT',count:16,
    filter:'INPUT @release_bus @CONFIG_WAIT',retained:0}]);
  assert.equal(reads,0);
  const both=page(pair,99);
  assert.equal(reads,12,'only materialize picker rows');
  assert.equal(both.total,32);
  assert.equal(both.retained,16);
  assert.equal(page('@CONFIG_WAIT @release_bus eXaMpLe input').total,16);
  assert.equal(page('@CONFIG_WAIT @release_bus #100').rows[0].at,99);
  assert.equal(page('@release_bus @CONFIG_WAIT #99').total,0);
  assert.equal(page('@RELEASE_BUS @CONFIG_WAIT').total,0);
  assert.equal(page('@CONFIG_WAIT @release_bus @release_bus').total,32);
  assert.equal(page('@release_bus @config_wait').companions.length,0);
  assert.equal(page('output @release_bus @').companions.some(row=>row.name==='release_bus'),false);
  assert.ok(index.exampleFilter.recent.size<=8);
  assert.deepEqual(index.search({...request,subset:pair,page:1}).originalRanks,Array.from({length:12},(_,i)=>123+i*6));
  assert.equal(index.exampleFilter.byBlock,byBlock);
});

test('example pages reuse unchanged chapter ranges after row shifts and replace edited code',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-block-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  index.add('doc','first.md','# Intro');
  index.add('doc','sample.md','# Title\n'+Array.from({length:22},(_,n)=>'~~~c\nfoo('+n+');\n~~~\n').join(''));
  const query={kind:'example',query:'foo',page:1};
  const before=index.search(query);
  assert.deepEqual(before.items.map(item=>item.examples[0].code),['foo(20);','foo(21);']);
  const ranges=index.blocks.get(index.rows[1]);
  await fs.writeFile(path.join(root,'first.md'),'# New\n# Intro');
  assert.ok(await index.updateFile(root,'first.md'));
  const moved=index.search(query);
  assert.notEqual(moved.items[0].id,before.items[0].id);
  assert.equal(index.blocks.get(index.rows[2]),ranges);
  assert.equal(moved.items[0].examples[0].code,'foo(20);');
  await fs.writeFile(path.join(root,'sample.md'),'# Title\n~~~c\nbar();\n~~~');
  assert.ok(await index.updateFile(root,'sample.md'));
  assert.equal(index.search(query).counts.example,0);
  assert.equal(index.search({kind:'example'}).items[0].examples[0].code,'bar();');
});

test('API previews use the complete signature and flag excerpts cut inside a description',()=>{
  const index=new ManualIndex();
  index.add('api','include/zephyr/locks.h',[
    '/** Lock @a mutex. */','int k_mutex_lock(struct k_mutex *mutex,','                 k_timeout_t timeout);',
    '/** '+ 'description '.repeat(400)+'needle */','void k_long(void);'
  ].join('\n'));
  const lock=index.search({query:'k_mutex_lock'}).items[0];
  assert.equal(lock.snippet,'Lock mutex.');
  assert.equal(lock.preview.slice(0,lock.declaration),'int k_mutex_lock(struct k_mutex *mutex,\n                 k_timeout_t timeout);');
  for (const query of ['needle','k_long']) {
    const cut=index.search({query}).items[0];
    assert.equal(cut.clipped,true);
    assert.equal(cut.declaration,undefined);
  }
});

test('return-code lookup keeps exact documented labels, reasons and raw header positions across saves',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-errors-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  index.add('api','kernel.h',[
    '/** @brief May mention -EBUSY.',' * @retval -EBUSY_OTHER Different.',' */ int mention(void);',
    '/**',' * @code',' * @retval -EBUSY Example.',' * @endcode',' */ int snippet(void);',
    '/** Lock.',' * @retval -EBUSY Lock held',' *   by @p owner.',' * @retval -EIO Device fault.',' */',
    '__syscall int k_mutex_lock(void);','  /** \\retval -EBUSY Resource busy. */ int device(void);'
  ].join('\r\n'));
  index.add('doc','kernel.rst','-EBUSY mutex');
  const scope={kind:'error',query:'ebusy'};
  assert.equal(index.search({query:'-EBUSY'}).counts.error,2);
  const result=index.search(scope);
  assert.deepEqual(result.items.map(row=>row.title),['k_mutex_lock','device']);
  assert.deepEqual(result.items.map(row=>[row.line,row.error.column]),[[10,11],[15,14]]);
  assert.deepEqual(index.resultPage(scope,0).rows.map(row=>row.line),[10,15]);
  assert.equal(result.items[0].snippet,'-EBUSY Lock held by owner.');
  assert.equal(index.search({...scope,query:'-EBUSY 互斥锁'}).counts.error,1);
  assert.equal(index.search({...scope,query:'-EIO'}).items[0].line,12);
  assert.equal(index.search({...scope,query:'-EBUS'}).counts.error,0);
  assert.equal(index.search({query:'k_mutex_lock'}).items[0].line,14);
  await fs.writeFile(path.join(root,'kernel.h'),'\n/** @retval -EIO Retry. */\nint device(void);');
  assert.equal(await index.updateFile(root,'kernel.h'),true);
  assert.equal(index.search(scope).counts.error,0);
  assert.equal(index.search({...scope,query:'EIO'}).items[0].line,2);
});

test('documented API backlinks distinguish case, retain original anchors and retire edited pages',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-refs-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  const line='\t * 示例 🎯 @ref send() and @see send.';
  index.add('api','calls.h',[
    '/** See send(), @ref send_one, \x60@ref send\x60. */ int prose(void);',
    '/** @code',' * @see send',' * @endcode */ void example(void);',
    '/** Link',line,' */ int caller(void);',
    '/** \\sa SEND */ int upper(void);',
    '/** @see group_label */ int group(void);'
  ].join('\r\n'));
  const input={kind:'backlink',query:'send'};
  assert.equal(index.search(input).counts.backlink,0,'no declaration yet');
  index.add('api','decl.h','/** @ref send */ int send(void);\n/** Upper */ int SEND(void);');
  assert.equal(index.search({query:'send'}).counts.backlink,1);
  assert.equal(index.search({query:'send'}).items.find(row=>row.title==='send').backlinks,1);
  const item=index.search(input).items[0];
  assert.equal(index.resultPage(input,0).rows[0].line,item.line);
  assert.deepEqual([item.title,item.line,item.linkRef],['caller',6,{name:'send',column:line.indexOf('send')}]);
  assert.equal(index.search({...input,query:'SEND'}).items[0].title,'upper');
  assert.equal(index.search({...input,query:'group_label'}).counts.backlink,0);
  index.add('api','more.h',Array.from({length:22},(_,i)=>'/** @see send */ int extra'+i+'(void);').join('\n'));
  assert.equal(index.search({...input,query:'send extra'}).counts.backlink,22);
  assert.equal(index.search({...input,page:1}).items.length,3);
  await fs.writeFile(path.join(root,'calls.h'),'/** @ref SEND */ void replacement(void);');
  assert.ok(await index.updateFile(root,'calls.h'));
  assert.equal(index.search({...input,page:1}).items.length,2);
  assert.equal(index.search(input).items[0].linkRef.column,9);
  await fs.writeFile(path.join(root,'decl.h'),'/** Removed */ void SEND(void);');
  assert.ok(await index.updateFile(root,'decl.h'));
  assert.equal(index.search(input).counts.backlink,0);
  assert.equal(index.search({...input,query:'SEND'}).items[0].title,'replacement');
});

test('API dependencies require exact documented options and survive header edits and paging',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-deps-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  const lines=[
    '/** @kconfig{CONFIG_BUS} */ int mention(void);',
    '/** @kconfig_dep{CONFIG_BUS_EXTRA} */ int other(void);',
    '/** @code',' * @kconfig_dep{CONFIG_BUS}',' * @endcode */ int example(void);',
    '/** @kconfig_dep{CONFIG_BUS || CONFIG_ALT} */ int expression(void);',
    '/** @brief Send.','\t * @kconfig_dep{ CONFIG_DEVICE, CONFIG_BUS }',
    ' * \\kconfig_dep{CONFIG_BUS}',' * @isr_ok',' * @retval -EBUSY Busy. */','int send(void);'
  ];
  index.add('api','defs.h',lines.join('\r\n'));
  const input={kind:'dependency',query:'CONFIG_BUS'};
  const item=index.search(input).items[0];
  assert.equal(index.search(input).counts.dependency,1);
  assert.deepEqual(item.dependencies,['CONFIG_DEVICE','CONFIG_BUS'].map(name=>({
    name,line:8,column:lines[7].indexOf(name)
  })));
  assert.deepEqual(item.settings,['CONFIG_DEVICE','CONFIG_BUS']);
  assert.equal(item.isr.line,10);
  assert.equal(item.line,12);
  assert.equal(index.search({kind:'error',query:'-EBUSY'}).items[0].dependencies.length,2);
  assert.equal(index.search({kind:'dependency',query:'config_bus send'}).counts.dependency,1);
  assert.equal(index.search({kind:'dependency',query:'config_bus other'}).counts.dependency,0);
  assert.equal(index.search({kind:'dependency'}).counts.dependency,2);
  index.add('api','more.h',Array.from({length:22},(_,i)=>'/** \\kconfig_dep{CONFIG_BUS} */ int read'+i+'(void);').join('\n'));
  assert.equal(index.search({query:'CONFIG_BUS'}).counts.dependency,23);
  assert.equal(index.search({...input,page:1}).items.length,3);
  await fs.writeFile(path.join(root,'defs.h'),lines.join('\n').replaceAll('CONFIG_BUS','CONFIG_UART'));
  assert.ok(await index.updateFile(root,'defs.h'));
  assert.equal(index.search(input).counts.dependency,22);
  assert.equal(index.search({kind:'dependency',query:'CONFIG_UART'}).items[0].title,'send');
  await fs.writeFile(path.join(root,'defs.h'),'/** Empty. */ int noop(void);');
  assert.ok(await index.updateFile(root,'defs.h'));
  assert.equal(index.search({kind:'dependency'}).counts.dependency,22);
  assert.equal(index.search(input).items[0].id,1);
});

test('ISR lookup follows only explicit documentation tags, including across page and header edits',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-isr-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  const lines=[
    '/** A mention of @isr_ok. */ int prose(void);',
    '/** @isr_ok_extra */ int different(void);',
    '/** @code',' * @isr_ok',' * @endcode */ int example(void);',
    '/** ~~~',' * @isr_ok',' * ~~~ */ int fence(void);',
    '/** Take.','\t * @note Use K_NO_WAIT from ISR.','\t * @isr_ok  ',
    ' * @retval -EBUSY Try later. */','int k_sem_take(struct k_sem *sem);',
    '/** \\isr_ok */ int k_sem_give(struct k_sem *sem);'
  ];
  index.add('api','sem.h',lines.join('\r\n'));
  const all={kind:'isr'};
  assert.deepEqual(index.search(all).items.map(row=>row.title),['k_sem_take','k_sem_give']);
  index.add('api','queue.h',Array.from({length:20},(_,i)=>'/** @isr_ok */ int enqueue'+i+'(void);').join('\n'));
  const input={kind:'isr',query:'k_sem'};
  assert.equal(index.search(all).counts.isr,22);
  assert.equal(index.search({...all,page:1}).items.length,2);
  assert.equal(index.search({query:'k_sem'}).counts.isr,2);
  const [take,give]=index.search(input).items;
  assert.deepEqual(take.isr,{line:11,column:4,marker:'@isr_ok'});
  assert.deepEqual(give.isr,{line:14,column:4,marker:'\\isr_ok'});
  assert.equal(take.line,13);
  assert.equal(index.search({...input,query:'k_sem K_NO_WAIT'}).counts.isr,1);
  assert.equal(index.search({kind:'error',query:'EBUSY'}).items[0].isr.line,11);
  await fs.writeFile(path.join(root,'sem.h'),lines.join('\n').replace('@isr_ok  ','No tag'));
  assert.ok(await index.updateFile(root,'sem.h'));
  assert.equal(index.search(all).counts.isr,21);
  assert.equal(index.search(input).items[0].title,'k_sem_give');
  await fs.writeFile(path.join(root,'sem.h'),'/** Another. */ int noop(void);');
  assert.ok(await index.updateFile(root,'sem.h'));
  assert.equal(index.search(input).counts.isr,0);
  assert.equal(index.search(all).items[0].id,1);
});

test('type uses match exact names inside documented signatures across headers, saves and pages',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-types-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  const lines=[
    '/** Object. */ struct k_mutex { int x; };',
    '/** Mentions struct k_mutex. */ void unrelated(void);',
    '/** Longer name. */ void other(struct k_mutex_info *info);',
    '/** Macro. */ #define LOCK(o) ((struct k_mutex *)o)',
    '/** Same line. */  int take(struct k_mutex *a, struct k_mutex *b);',
    '/** Wait on a signal. */','int signal_wait(struct signal *s,','\tstruct k_mutex *lock, k_timeout_t delay);',
    '/** Callback. */ typedef void (*run_t)(struct k_mutex *lock);',
    '/** Mode. */ enum state inspect(union frame *buf);'
  ];
  index.add('api','first.h',lines.join('\r\n'));
  index.add('api','second.h',Array.from({length:23},(_,i)=>'/** API */ int lock'+i+'(struct k_mutex *p);').join('\n'));
  const input={kind:'type',query:'k_mutex'};
  assert.equal(index.search({query:'k_mutex'}).counts.type,26);
  const page=index.search(input);
  assert.equal(index.resultPage(input,0).rows[1].line,page.items[1].line);
  assert.deepEqual(page.items.slice(0,3).map(item=>item.title),['take','signal_wait','run_t']);
  for (const item of page.items.slice(0,3)) {
    assert.equal(item.typeRef.column,lines[item.line-1].indexOf('k_mutex'));
  }
  assert.deepEqual(page.items[1].signatureTypes,['signal','k_mutex','k_timeout_t']);
  assert.equal(index.search({...input,query:'struct k_mutex signal_wait'}).items[0].line,8);
  for (const query of ['k_timeout_t','state','frame']) assert.equal(index.search({...input,query}).counts.type,1);
  assert.equal(index.search({...input,query:'run_t'}).counts.type,0);
  assert.equal(index.search({...input,page:1}).items.length,6);
  await fs.writeFile(path.join(root,'first.h'),'/** Changed. */ int take(struct new_lock *a);');
  assert.ok(await index.updateFile(root,'first.h'));
  assert.equal(index.search(input).counts.type,23);
  assert.equal(index.search(input).items[0].id,1);
  assert.equal(index.search({...input,query:'new_lock'}).counts.type,1);
});

test('full phrases locate the matching line and Chinese terms prefer the relevant chapter',()=>{
  const index=new ManualIndex();
  index.add('guide','guide.md','# Activity\nActivity diagrams\n\nShow Activity nodes here.');
  index.add('doc','doc/tracing.rst','Mutex\n=====\nTrace');
  index.add('doc','doc/kernel/mutexes.rst','.. _mutexes_v2:\n\nMutexes\n#######\nA mutex');
  const hit=index.search({query:'activity nodes'}).items[0];
  assert.equal(hit.line,4);
  assert.equal(hit.match,'activity nodes');
  const chapter=index.search({query:'互斥锁'}).items[0];
  assert.equal(chapter.title,'Mutexes');
  assert.equal(chapter.line,3);
  assert.equal(chapter.match,'mutex');
  assert.equal(index.search().counts.all,3);
});

test('browse one indexed file in source order, with local filtering and no global ranking',()=>{
  const index=new ManualIndex();
  const within='doc/kernel/mutexes.rst';
  index.add('guide','guide.md','# 互斥锁\n## 使用\t\n~~~c\n# ignored\n~~~\n### 互斥锁示例');
  index.add('doc',within,[
    '.. _mutexes_v2:', '', 'Mutexes','#######', 'mutex handling',
    'Define','******','Choose a mutex.', 'Details','=======','Usage',
    'Lock','****','mutex mutex', 'Unlock','******','Release'
  ].join('\r\n'));
  index.add('api','kernel.h',Array.from({length:46},(_,i)=>'/** mutex */ int test_'+i+'(void);').join('\n'));
  assert.deepEqual(index.search({query:'details'}).items[0].outline,{index:2,total:5,depth:2});
  const global=index.search({query:'互斥锁'});
  index.rank=()=>assert.fail('do not rank the checkout');
  const headings=index.search({within});
  assert.deepEqual(headings.items.map(row=>row.outline.depth),[0,1,2,1,1]);
  assert.deepEqual(headings.items.map(row=>row.line),[3,6,9,12,15]);
  assert.equal(index.search({within,query:'kernel'}).items.length,0,'path is outside the local search');
  const filtered=index.search({within,query:'互斥锁'});
  assert.deepEqual(filtered.items.map(row=>row.title),['Mutexes','Define','Lock']);
  assert.equal(index.occurrence(filtered.items[2],1).outline.index,3);
  assert.equal(index.search({within:'guide.md',query:'互斥锁'}).counts.guide,2);
  const nested=index.search({within:'guide.md'}).items[2];
  assert.equal(nested.outline.depth,2);
  assert.deepEqual(nested.parents,[{title:'互斥锁',line:1,index:0},{title:'使用',line:2,index:1}]);
  assert.deepEqual(headings.items[2].parents,[{title:'Mutexes',line:3,index:0},{title:'Define',line:6,index:1}]);
  assert.deepEqual(filtered.items[2].parents,[{title:'Mutexes',line:3,index:0}]);
  assert.equal(index.occurrence(filtered.items[2],1).parents,filtered.items[2].parents);
  const extra=new ManualIndex();
  extra.add('doc','part.md','Intro\n## First\n#### Inner\n### Peer\n## Second');
  const sections=extra.search({within:'part.md'}).items;
  assert.equal(sections[1].parents,undefined);
  assert.equal(sections[4].parents,undefined);
  assert.deepEqual(sections[2].parents,[{title:'First',line:2,index:1}]);
  assert.equal(sections[2].parents,sections[3].parents);
  assert.equal(index.search({within:'../other.h'}).counts.all,0);
  assert.equal(index.search({within:'kernel.h',query:'test_2',kind:'doc'}).items.length,0);
  const second=index.search({within:'kernel.h',page:1});
  assert.equal(second.items[0].title,'test_20');
  assert.equal(second.items.at(-1).outline.index,39);
  assert.equal(second.counts.api,46);
  assert.equal(index.search({within:'kernel.h',page:99}).items.length,6);
  index.cache.clear();
  assert.equal(index.search({query:'互斥锁'}),global,'a retained page needs no new ranking');
});

test('local pages share filtered row IDs until a save changes the header or shifts its rows',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-local-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  const within='kernel.h';
  index.add('doc','intro.md','# Start');
  const functions=Array.from({length:54},(_,i)=>'/** Mutex */ int lock_'+i+'(void);');
  const header=['/** @defgroup sync Sync @{ */',...functions,'/** @} */','/** Mutex */ int outside(void);'].join('\n');
  index.add('api',within,header);
  const query={within,kind:'api',query:'互斥锁',group:'sync'};
  let scans=0;
  const inFile=index.inFile.bind(index);
  index.inFile=(...args)=>{scans++;return inFile(...args);};
  const first=index.search(query).items[0];
  assert.equal(index.search({...query,page:1}).items[0].title,'lock_20');
  assert.equal(index.search({...query,page:2}).items.at(-1).title,'lock_53');
  assert.equal(scans,1);
  assert.equal(index.search({...query,group:undefined,page:2}).items.at(-1).title,'outside');
  assert.equal(scans,2);
  await fs.writeFile(path.join(root,'intro.md'),'# Before\n# Start');
  assert.ok(await index.updateFile(root,'intro.md'));
  assert.equal(index.search(query).items[0].id,first.id+1);
  await fs.writeFile(path.join(root,within),header.replace('Mutex','Other'));
  assert.ok(await index.updateFile(root,within));
  assert.equal(index.search(query).items[0].title,'lock_1');
  for (let i=0;i<16;i++) index.search({...query,query:'lock_'+i});
  assert.ok(index.fileHits.size<=8);
});

test('revisiting examples reuses only the matching excerpt and invalidates it on edit',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-context-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  const body='# Mutex\nFirst version\n~~~c\n'+Array.from({length:10},(_,i)=>'lock('+i+');').join('\n')+'\n~~~';
  index.add('doc','sample.md',body);
  const search=query=>index.search({kind:'example',query}).items[0];
  const example=search('lock');
  const first=index.occurrence(example,0,true);
  const second=index.occurrence(example,1,true);
  assert.equal(second.line,first.line+1);
  assert.equal(index.occurrence(example,0,true),first);
  assert.equal(index.occurrence(search('ock'),0,true).point.column,1);
  assert.equal(index.occurrence(example,0).inSection,undefined);
  for(let i=2;i<10;i++) index.occurrence(example,i,true);
  assert.ok(index.contexts.size<=8);
  assert.notEqual(index.occurrence(example,1,true),second);
  await fs.writeFile(path.join(root,'sample.md'),body.replace('First','Later'));
  assert.ok(await index.updateFile(root,'sample.md'));
  assert.equal(index.contexts.size,0);
  assert.match(index.occurrence(search('lock'),1,true).preview,/Later version/);
});

test('cached pages share one ranking and adding a new document invalidates it', () => {
  const index = new ManualIndex();
  for (let i=0;i<26;i++) index.add('doc','doc/'+i+'.rst','Thread '+i+'\n==========\nNotes');
  const cached = index.rank('thread');
  const second = index.search({kind:'doc',query:'thread',page:1});
  assert.equal(second.items.length,6);
  assert.equal(second.start,20);
  assert.equal(index.rank('thread'),cached);
  index.add('doc','doc/next.rst','Thread\n======');
  assert.notEqual(index.rank('thread'),cached);
  for (let n=0;n<60;n++) index.search({query:'Thread '+n});
  assert.ok(index.cache.size<=24);
});

test('extending a query keeps source order and honors aliases without revisiting unrelated rows',()=>{
  const index=new ManualIndex();
  index.add('doc','first.rst','Other\n=====\nUse k_mutex_lock');
  index.add('doc','later.rst','k_mutex\n=======\nUse k_mutex_lock');
  index.add('doc','last.rst','Mutexes\n=======\nMutex management');
  index.add('guide','zh.md','# 互斥锁');
  const prefix=index.search({query:'k_mutex'});
  assert.equal(prefix.items[0].file,'later.rst');
  let reads=0;
  const unrelated=index.rows[2];
  Object.defineProperty(index.rows,2,{get(){reads++;return unrelated;}});
  const page=index.search({query:'k_mutex_l'});
  assert.equal(reads,0);
  assert.deepEqual(page.items.map(item=>item.file),['first.rst','later.rst']);
  assert.equal(index.search({query:'K_MUTEX_L()'}),page);
  index.partial=true;
  assert.ok(index.search({query:'k_mutex_l'}).partial,'late indexing warnings survive a page hit');
  assert.equal(index.search({query:'互斥'}).counts.doc,0);
  assert.equal(index.search({query:'互斥锁'}).counts.doc,3,'translated term no longer extends the old literal');
  assert.equal(index.search({query:'互斥锁'}).counts.guide,1);
  assert.equal(index.search({query:'互斥锁定'}).counts.doc,0);
  assert.equal(index.search({query:'k_mutex lock'}).counts.doc,2);
  for (let i=0;i<40;i++) index.search({query:'new '+i});
  assert.ok(index.pages.size<=24);
  index.add('doc','extra.rst','Extra\n=====\nk_mutex_lock');
  assert.equal(index.pages.size,0);
  assert.equal(index.search({query:'k_mutex_l'}).counts.doc,3);
});

test('trigram filtering preserves ranked substrings, aliases, file order and saves while yielding to readers',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-trigrams-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  index.add('guide','guide.md','# 工作队列\n互斥锁\n串口\n消息队列\n');
  await index.prepare();
  assert.equal(index.filter,undefined,'a small guide does not allocate a filter');
  const section=id=>'# Section '+id+'\n'+(id%13===0?'UART workqueue mutex message queue ':'')+
    (id%29===0?'CONFIG_LOG_LEVEL ':'')+'k_task_'+id+'\n';
  index.add('doc','scheduler.md',Array.from({length:1050},(_,id)=>section(id)).join(''));
  const pending=index.prepare();
  assert.equal(index.filter,undefined);
  assert.ok(index.rank('mutex').all.length>1,'search usable while building');
  index.add('api','queue.h','/** Queue\n */ void k_queue_append(void);');
  await pending;
  assert.equal(index.filter,undefined,'adding rows invalidates the pending build');
  const terms=['串口','互斥锁','工作队列','消息队列','uart','task_1023','k_task_30','k_task_31','k_task_32',
    '_102','level','config_log','config_log_level','k_task_2 uart','que','queue.h','scheduler.md',
    'e','is','section','absent','k_queue_append','task_1','task_10','task_106','task_1061'];
  const expected=terms.map(term=>index.rank(term));
  index.cache.clear();
  await index.prepare();
  const bits=index.filter;
  assert.equal(bits.byteLength,Math.ceil(index.rows.length/32)*2048*4);
  const original=index.rows[100];
  let reads=0;
  Object.defineProperty(index.rows,100,{configurable:true,get(){reads++;return original;}});
  assert.equal(index.rank('zzzzzzzzzz').all.length,0);
  assert.equal(reads,0,'unrelated row skipped');
  Object.defineProperty(index.rows,100,{writable:true,value:original});
  assert.deepEqual(terms.map(term=>index.rank(term)),expected);
  const header=path.join(root,'queue.h');
  await fs.writeFile(header,'/** Queue */ void k_unique_new(void);');
  assert.equal(await index.updateFile(root,'queue.h'),true);
  assert.equal(index.filter,bits,'replace just the changed row');
  assert.equal(index.rank('k_queue_append').all.length,0);
  assert.equal(index.rank('k_unique_new').all.length,1);
  await fs.writeFile(path.join(root,'scheduler.md'),Array.from({length:1027},(_,id)=>section(id)).join(''));
  assert.equal(await index.updateFile(root,'scheduler.md'),true);
  assert.equal(index.filter,undefined,'shifted row IDs invalidate the bitset');
  await index.prepare();
  assert.notEqual(index.filter,bits);
  assert.equal(index.rank('k_unique_new').all[0],1028);
  assert.equal(index.rank('task_1031').all.length,0);
});

test('moving trigram columns reuses unchanged text and matches full rebuilds across word boundaries',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-shift-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const content=(name,count)=>Array.from({length:count},(_,i)=>'# '+name+'_'+i+'\ntoken_'+(i*17)+'\n').join('');
  const files=new Map([['first.md',content('abc',31)],['edit.md',content('before',1)],
    ['bulk.md',content('frozen',1088)],['end.md','']]);
  const build=async()=>{
    const index=new ManualIndex();
    for (const [file,body] of files) index.add('doc',file,body);
    await index.prepare();
    return index;
  };
  const index=await build();
  const replace=async(file,count)=>{
    files.set(file,content('changed',count));
    await fs.writeFile(path.join(root,file),files.get(file));
    assert.ok(await index.updateFile(root,file));
  };
  for (const [file,count] of [['edit.md',0],['edit.md',33],['first.md',0],['first.md',1],
    ['edit.md',1],['edit.md',64],['edit.md',31],['end.md',32],['end.md',0]]) {
    await replace(file,count);
    const untouched=index.rows[index.sources.get('bulk.md').start];
    const {search}=untouched;
    Object.defineProperty(untouched,'search',{configurable:true,get(){assert.fail('unchanged text reindexed');}});
    await index.prepare();
    Object.defineProperty(untouched,'search',{configurable:true,value:search});
    const reference=await build();
    assert.ok(index.filter && index.filter.every((value,i)=>value===reference.filter[i]),file+' '+count);
    assert.deepEqual(index.rank('frozen_104'),reference.rank('frozen_104'));
  }
  await replace('edit.md',2);
  await replace('first.md',3);
  await index.prepare();
  assert.deepEqual(index.filter,(await build()).filter,'two saves before prepare cannot reuse the old layout');
});

test('updating duplicate declarations only touches the saved header and its search bits',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-symbols-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  const decl=name=>'/** API */ void '+name+'(void);\n';
  const bulk=Array.from({length:1054},(_,i)=>decl('other_'+i)).join('');
  index.add('api','rest.h',bulk+decl('common'));
  index.add('api','changed.h',decl('common')+decl('common')+decl('last'));
  index.add('api','separate.h',decl('other_end'));
  await index.prepare();
  const bits=index.filter;
  const replace=async(source)=>{
    await fs.writeFile(path.join(root,'changed.h'),source);
    assert.ok(await index.updateFile(root,'changed.h'));
    assert.equal(index.filter,bits);
  };
  const untouched=index.rows[0];
  Object.defineProperty(index.rows,0,{configurable:true,get(){assert.fail('unrelated row visited');}});
  await replace('\n'+decl('common')+decl('renamed')+decl('last'));
  await replace(decl('renamed')+decl('renamed')+decl('last'));
  assert.ok(index.symbols.has('common'));
  assert.equal(index.duplicates.get('renamed'),2);
  await replace('\n\n'+decl('kept')+decl('kept')+decl('last'));
  assert.ok(!index.symbols.has('renamed'));
  Object.defineProperty(index.rows,0,{value:untouched,writable:true});
  assert.deepEqual(index.rank('common').api,[1054]);
  assert.deepEqual(index.rank('renamed').api,[]);
  assert.deepEqual(index.rank('kept').api,[1055,1056]);
  assert.equal(index.search({query:'last'}).items[0].line,5);
  assert.deepEqual(index.rank('other_end').api,[1058]);
});

test('dense positions retain source order across bit boundaries and skip a masked full scan',async()=>{
  const index=new ManualIndex();
  const headers=Array.from({length:1050},(_,i)=>'# Tasks '+i+'\n'+(i<64 || i===1049?'k_example\n':''));
  index.add('doc','tasks.md',headers.join(''));
  await index.prepare();
  let reads=0;
  const list=index.contents.all;
  index.contents.all=new Proxy(list,{get(target,key){
    if (typeof key==='string' && /^\d+$/.test(key)) reads++;
    return target[key];
  }});
  assert.deepEqual(index.rank('k_example').all,[...Array.from({length:64},(_,i)=>i),1049]);
  assert.equal(reads,0,'a mask supplies ordered candidate IDs without walking all row IDs');
  assert.equal(index.rank('k').all.length,1050,'short terms use the full index');
  assert.ok(reads>=1050);
});

test('find a result by absolute number, title or path without constructing other previews', () => {
  const index=new ManualIndex();
  for (const file of ['queues.rst','locks.rst']) {
    index.add('doc','doc/'+file,Array.from({length:53},(_,i)=>'Topic '+i+'\n============\n\nthread guard\n').join('\n'));
  }
  const request={kind:'doc',query:'thread',page:0};
  const first=index.search(request);
  const render=index.preview.bind(index);
  index.preview=()=>assert.fail('a locator must reuse the ranked IDs of the active page');
  assert.equal(index.resultPage(request,0,'#0').total,0);
  assert.equal(index.resultPage(request,0,'#107').total,0);
  assert.equal(index.resultPage(request,0,'#54 Queues').total,0);
  assert.deepEqual(index.resultPage(request,0,'#54 locks.rst').rows,
    [{at:53,title:'Topic 0',kind:'doc',file:'doc/locks.rst',line:1}]);
  const subset=index.resultPage(request,24,'TOPIC LOCKS');
  assert.equal(subset.total,53);
  assert.equal(subset.rows.length,12);
  assert.equal(subset.rows[0].at,77);
  const ids=index.resultFilter.recent.get('topic locks').indices;
  assert.equal(index.resultPage(request,52,'TOPIC LOCKS').rows.at(-1).at,105);
  assert.equal(index.resultFilter.recent.get('topic locks').indices,ids);
  assert.equal(index.resultPage(request,0,'guard').total,0,'exclude body-only matches in the title filter');
  for (const at of [106,-1,1.5,'1']) assert.equal(index.resultPage(request,at),undefined);
  assert.equal(index.resultPage(request,0,'a'.repeat(121)),undefined);
  assert.equal(index.search(request),first);
  index.preview=render;
  assert.equal(index.resultPage({...request,within:'doc/locks.rst'},0,'#1').rows[0].file,'doc/locks.rst');
  index.add('doc','more.rst','Thread\n======\nAnother topic');
  assert.equal(index.resultFilter,undefined);
  assert.equal(index.resultPage(request,0,'#1').rows[0].file,'more.rst');
});

test('filter duplicate headings across pages, preserve absolute ranks and retire renamed parents on save',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-ancestors-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const index=new ManualIndex();
  const file='driver.md';
  const text=['# 设备','## 串口',...Array(24).fill('### 操作\nneedle'),
    '## 蓝牙',...Array(27).fill('### 操作\nneedle')].join('\n');
  index.add('doc',file,text);
  index.add('doc','other.md','# Other\n## 操作\nneedle');
  const req={query:'needle',kind:'doc'};
  const radio={...req,subset:'蓝牙'};
  const page=index.resultPage(req,24,'蓝牙 操作',49);
  assert.equal(page.total,27);
  assert.equal(page.retained,25);
  assert.deepEqual(page.rows.map(r=>r.at),[48,49,50]);
  assert.deepEqual(index.search({...radio,page:1}).originalRanks,[44,45,46,47,48,49,50]);
  assert.equal(index.resultPage(radio,0,'蓝牙',49,true).retained,25);
  const unchanged=index.rows.at(-1).parents;
  const cached=index.sectionPath(unchanged);
  await fs.writeFile(path.join(root,file),text.replace('## 蓝牙','## 总线'));
  assert.ok(await index.updateFile(root,file));
  assert.equal(index.resultPage(req,0,'蓝牙').total,0);
  assert.equal(index.resultPage(req,0,'总线').rows[0].sectionPath,'设备 › 总线');
  assert.equal(index.sectionPath(index.rows.at(-1).parents),cached);
});

test('read a filtered ranking across pages and return to original positions without rescanning',()=>{
  const index=new ManualIndex();
  for (const name of ['alpha','beta']) {
    index.add('doc',name+'.rst',Array.from({length:48},(_,i)=>'Section '+i+'\n==============\n\nCPU idle\n').join('\n'));
  }
  const request={query:'idle',kind:'doc'};
  index.search(request);
  const ranked=index.rank('idle').doc;
  let reads=0;
  index.rank('idle').doc=new Proxy(ranked,{get(target,key){
    if (typeof key==='string' && /^\d+$/.test(key)) reads++;
    return target[key];
  }});
  index.pages.clear();
  index.resultPage(request,0,'bet');
  const before=reads;
  index.resultPage(request,0,'BETA');
  assert.equal(reads-before,48+12,'refine against the prefix plus twelve visible titles');
  const filtered={...request,subset:'beta'};
  const first=index.search(filtered);
  assert.equal(first.originalCount,96);
  assert.equal(first.counts.doc,48);
  assert.equal(first.items.length,20);
  assert.equal(first.originalRanks[0],48);
  const after=reads;
  const last=index.search({...filtered,page:2});
  assert.equal(last.items.length,8);
  assert.equal(last.originalRanks.at(-1),95);
  assert.equal(index.resultPage(filtered,0,'#48').rows[0].title,last.items.at(-1).title);
  assert.equal(reads,after);
  assert.equal(index.search({...request,page:4}).items.at(-1).id,last.items.at(-1).id);
  assert.equal(index.search({...request,subset:'missing'}).items.length,0);
  index.resultPage(request,0,'#1');
  assert.equal(index.resultPage(request,0,'#10').rows[0].at,9);
  for (let i=0;i<15;i++) index.resultPage(request,0,'beta '+i);
  assert.ok(index.resultFilter.recent.size<=8);
  index.add('doc','beta2.rst','New\n===\nCPU idle');
  assert.equal(index.search(filtered).counts.doc,49);
});

test('example picker reports the hit, not the first line of a quoted block, across both ranks',()=>{
  const index=new ManualIndex();
  index.add('api','bus.h','/** Lock */ void take_bus(void);');
  index.add('guide','locks.md','# Locks\n> ~~~c\n> take_bus();\n> ~~~\n\n'+
    '> ~~~c\n> take_bus_later();\n> // setup\n> take_bus(); CONFIG_WAIT\n> ~~~');
  const req={kind:'example',query:'take_bus'};
  const narrow={...req,subset:'@CONFIG_WAIT'};
  assert.deepEqual(index.search(req).items.map(item=>item.line),[3,9]);
  assert.equal(index.search(narrow).items[0].line,9);
  const phrase={kind:'example',query:'take_bus CONFIG_WAIT'};
  assert.equal(index.resultPage(phrase,0).rows[0].line,index.search(phrase).items[0].line);
  index.preview=()=>assert.fail('no additional preview');
  assert.equal(index.resultPage(req,0,'@CONFIG_WAIT').rows[0].line,9);
  assert.equal(index.resultPage(narrow,0).rows[0].line,9);
  assert.deepEqual(index.resultPage(narrow,0,'',1,true).rows.map(item=>item.line),[3,9]);
});

test('result numbers refer to the selected example block or typed declaration',()=>{
  const index=new ManualIndex();
  index.add('guide','guide.md','# Title\n\n\x60\x60\x60c\nk_lock();\n\x60\x60\x60\n\n\x60\x60\x60c\nk_lock();\n\x60\x60\x60');
  index.add('api','api.h','/** Acquire. */\nvoid k_lock(struct k_mutex *mutex);\n');
  const query={query:'k_lock',kind:'example'};
  assert.equal(index.resultPage(query,0,'#2').rows[0].line,index.search(query).items[1].line);
  assert.deepEqual(index.search({...query,subset:'guide.md'}).originalRanks,[0,1]);
  const type={query:'k_mutex',kind:'type'};
  assert.equal(index.search({...type,subset:'lock'}).items[0].typeRef.name,'k_mutex');
  assert.equal(index.resultPage(type,0,'api.h lock').rows[0].title,'k_lock');
});

test('recent sections reuse offsets including blank lines and same-line matches until an edit',()=>{
  const index=new ManualIndex();
  index.add('doc','guide.md','# A\nitem item\n'+'\n'.repeat(8000)+' item\n# B\nitem item');
  const [a,b]=index.search({query:'item'}).items;
  const last=index.occurrence(a,2);
  assert.equal(last.line,8003);
  assert.equal(last.point.column,1);
  const cached=index.active;
  assert.equal(index.occurrence(a,1).point.column,5);
  assert.equal(index.active,cached);
  assert.equal(index.occurrence(b,0).line,8005);
  assert.notEqual(index.active,cached);
  index.matchPage({...a},0,'L2');
  assert.equal(index.active,cached);
  const filtered=index.active.filtered;
  index.matchPage(b,0,'L2');
  assert.equal(index.occurrence(a,1,false,'L2').point.column,5);
  assert.equal(index.active.filtered,filtered);
  index.add('guide','other.md','# Welcome');
  assert.equal(index.positionTables.size,0);
  assert.equal(index.active,undefined);
});

test('counting Markdown hits seeds bounded offsets across tabs, keeping example and source ranks separate',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/guide.md','# Results\n\nİ TEST+ TEST+ TEST+\n\n```c\ntest+ test+\n```');
  const query='test+';
  const first=index.search({query}).items[0];
  assert.equal(first.point.total,5);
  const counted=[...index.firstHits.values()][0];
  assert.equal(index.positionTables.size,0);
  const doc=index.search({query,kind:'doc'}).items[0];
  assert.equal(index.firstHits.size,1);
  assert.equal(index.occurrence(doc,2).point.column,14);
  assert.equal(index.active.offsets,counted.offsets);
  const sample=index.search({query,kind:'example'}).items[0];
  assert.equal(sample.point.total,2);
  assert.equal(index.occurrence(sample,1).point.column,6);
  assert.notEqual(index.active.offsets,counted.offsets);
  index.add('doc','doc/dense.rst','Dense\n=====\n\n'+'target '.repeat(4097));
  assert.equal(index.firstHits.size,0);
  const dense=index.search({query:'target'}).items[0];
  assert.equal([...index.firstHits.values()][0].offsets,undefined);
  assert.equal(index.occurrence(dense,4096).point.column,4096*7);
  for (let id=0;id<70;id++) index.countMatches(id,'target target','target',false);
  assert.equal(index.firstHits.size,64);
});

test('manual position tables promote recent sections and account for typed filter arrays',()=>{
  const index=new ManualIndex();
  for (let i=0;i<5;i++) index.add('guide',i+'.md','# Chapter\nhit hit');
  const items=index.search({query:'hit'}).items;
  const table=(item,filter)=>{
    index.matchPage(item,0,filter);
    return index.active;
  };
  const [a,b]=items.slice(0,4).map(item=>table(item));
  assert.equal(table(items[0]),a);
  table(items[4]);
  assert.equal(index.positionTables.size,4);
  assert.notEqual(table(items[1]),b);
  assert.equal(table(items[0]),a);
  index.add('guide','huge.md','# Chapter\n'+'dense '.repeat(190000));
  const big=index.search({query:'dense'}).items[0];
  table(items[0]);
  table(big);
  assert.equal(index.positionTables.size,2);
  const dense=table(big,'dense');
  assert.ok(dense.bytes>2*1024*1024);
  assert.equal(index.positionTables.size,1);
  table(items[0]);
  assert.equal(index.positionTables.size,1);
});

test('typing a filter reuses only visited lines, keeping original Unicode columns and respecting cache limits',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-filter-lines-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file='doc/ports.md',index=new ManualIndex();
  const body=['# Ports','','Board | State','---|---',...Array.from({length:240},(_,i)=>'İ'+i+' | RX bus')].join('\n');
  index.add('doc',file,body);
  const get=()=>index.search({query:'bus',within:file}).items[0];
  const first=get(),page=filter=>index.matchPage(first,0,filter);
  assert.equal(page('L5 RX').total,1);
  assert.equal(index.active.folded,undefined,'address-only navigation stays sparse');
  assert.equal(page('r').total,240);
  const {folded,foldedBytes}=index.active;
  assert.equal(folded.filter(Boolean).length,240);
  assert.equal(folded[0],undefined);
  assert.equal(page('rx state').total,240);
  assert.equal(page('L15 rx').rows[0].column,'İ10 | RX '.length);
  assert.equal(index.active.folded,folded);
  assert.equal(index.active.foldedBytes,foldedBytes);
  assert.ok(index.active.bytes>foldedBytes && foldedBytes>=body.length);
  await fs.mkdir(path.join(root,'doc'));
  await fs.writeFile(path.join(root,file),body.replace('RX','TX'));
  assert.ok(await index.updateFile(root,file));
  const changed=get();
  assert.equal(index.matchPage(changed,0,'rx').total,239);
  assert.notEqual(index.active.folded,folded);
  index.add('guide','huge.md','# Text\n'+'item data\n'.repeat(7000));
  index.matchPage(index.search({query:'item'}).items[0],0,'data');
  assert.equal(index.active.folded,undefined);
});

test('section filters keep recent narrowings and seek absolute line ranges independently of text prefixes',()=>{
  const index=new ManualIndex();
  index.add('guide','bus.md','# Bus\n'+Array.from({length:100},(_,i)=>
    (i===4?'L2x ':'')+(i%3?'read':'write')+' bus bus').join('\n'));
  const item=index.search({query:'bus'}).items[0];
  const page=filter=>index.matchPage(item,0,filter);
  assert.equal(page('L2').total,2);
  assert.deepEqual(page('l20 WRITE').rows.map(r=>r.column),[6,10]);
  assert.equal(page('L20:7 L20').total,1);
  assert.equal(page('L20:7 L20:11').total,0);
  assert.equal(page('L20:16').total,0,'a large column cannot reach the following line');
  assert.equal(page('L101').rows.length,2);
  assert.equal(page('L102').total,0);
  assert.equal(page('L0').total,0);
  assert.equal(index.active.lines,undefined,'an address never builds the per-match line column');
  assert.equal(page('L2x').total,2);
  assert.equal(page('wr').total,68);
  const first=index.active.filtered;
  assert.equal(page('write').total,68);
  assert.equal(page('write L11').total,2);
  assert.equal(page('WR').total,68);
  assert.equal(index.active.filtered,first);
  for (let i=0;i<20;i++) page('L'+i);
  assert.equal(index.active.recent.size,8);
  assert.ok(!index.active.recent.has('wr'));
});

test('line ranges intersect chapter boundaries, words and exact source columns before paging',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/range.md',['# Intro','body','','# Pins',
    ...Array.from({length:40},(_,i)=>(i%2?'out':'rx')+' pin pin'+(!i?' L9-10x':''))].join('\r\n'));
  const item=index.search({query:'pin'}).items[0];
  const page=filter=>index.matchPage(item,0,filter);
  assert.deepEqual(page('L1-6').rows.map(r=>r.line),[4,5,5,6,6]);
  assert.deepEqual(page('L43-L52').rows.map(r=>r.line),[43,43,44,44]);
  assert.deepEqual(page('L9-15 L12-L18 RX').rows.map(r=>r.line),[13,13,15,15]);
  assert.deepEqual(page('L10:5 out L10-20').rows.map(r=>r.column),[4]);
  for (const filter of ['L8-7','L0-5','L1-L3','L8-9 L10','L5:55 L5-6','L7-8 L9:3'])
    assert.equal(page(filter).total,0,filter);
  const second=index.matchPage(item,12,'L7-40 rx',30);
  const selected=index.occurrence(item,second.retained,false,second.filter);
  assert.equal(selected.point.at,30);
  assert.equal(selected.line,19);
  assert.equal(selected.point.column,7);
  assert.equal(second.rows.find(r=>r.at===30).column,7);
  assert.equal(index.active.lines,undefined,'range queries need no full per-hit line table');
  assert.equal(page('L9-10').total,4);
  assert.equal(page('L9-10x').total,2,'a literal term can extend a range prefix');
});

test('column spans intersect by UTF-16 match start without wrapping into the next line',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/bus.md','# Intro\nbody\n# Sample\n🚌 pin pin pin\n\nrx pin pin\nout pin');
  const item=index.search({query:'pin'}).items[0];
  const page=filter=>index.matchPage(item,0,filter);
  const hits=filter=>page(filter).rows.map(r=>[r.line,r.column+1]);
  assert.deepEqual(hits('L4:5-12'),[[4,8],[4,12]]);
  assert.deepEqual(hits('L4:8-8'),[[4,8]]);
  assert.deepEqual(hits('L4:9-L6:6'),[[4,12],[6,4]]);
  assert.deepEqual(hits('L4:9-6:8 rx'),[[6,4],[6,8]]);
  assert.deepEqual(hits('L1:20-L4:9 L4:5-L8:4'),[[4,8]]);
  assert.deepEqual(hits('L4:20-L7:1 L6'),[[6,4],[6,8]]);
  assert.deepEqual(hits('L6:3-999'),[[6,4],[6,8]]);
  for (const filter of ['L4:10-8','L4:0-20','L5:1-99','L6:1-L4:22','L4:1-L6:0','L7:9007199254740992-9'])
    assert.equal(page(filter).total,0,filter);
  const step=index.occurrence(item,1,false,'L4:9-L6:6');
  assert.equal(step.line,6);
  assert.equal(step.point.column,3);
  assert.equal(step.point.at,3);
  assert.equal(index.active.lines,undefined);
});

test('example scopes classify Markdown fences and RST directives once and keep original positions',()=>{
  for (const [file,lines,first] of [
    ['chapter.md',['\x60\x60\x60c','  fifo(); fifo();','\x60\x60\x60'],5],
    ['chapter.rst',['.. code-block:: c','','  fifo(); fifo();'],6]
  ]) {
    const index=new ManualIndex();
    const text=['Overview','fifo outside @examples','',...lines,'','fifo tail'].join('\n');
    index.add('doc',file,text);
    const item=index.search({query:'fifo'}).items[0];
    const page=filter=>index.matchPage(item,0,filter);
    assert.equal(page('').exampleCount,2);
    const inside=index.active.inside;
    assert.deepEqual(page('@example').rows.map(r=>[r.at,r.line,r.column]),[[1,first,2],[2,first,10]]);
    assert.deepEqual(page('@outside').rows.map(r=>r.at),[0,3]);
    assert.equal(page('@outside @example').total,0);
    assert.equal(page('@example outside').total,0);
    assert.deepEqual(page('@examples').rows.map(r=>r.at),[0],'literal extension of a scope must search the entire chapter');
    assert.equal(page('L'+first+':11 @EXAMPLE').rows[0].at,2);
    assert.equal(index.occurrence(item,1,false,'@outside').point.at,3);
    assert.equal(index.active.inside,inside);
    const sample=index.search({query:'fifo',kind:'example'}).items[0];
    assert.equal(index.matchPage(sample,0,'@example').total,2);
    assert.equal(index.matchPage(sample,0,'@outside').total,0);
    assert.equal(index.matchPage(sample,0).exampleCount,undefined);
  }
});

test('Markdown table matches follow parsed rows, retain exact columns and share the text ranking',()=>{
  const index=new ManualIndex();
  index.add('doc','driver.md',['# Device','fifo outside @tables','','| Name | Value |','| --- | --- |',
    '| fifo | fifo RX |','| TX | fifo |','','~~~c','fifo(); /* RX | fifo */','~~~','',
    '> | Name | Value |','> | --- | --- |','> | RX | fifo |','','## Next','fifo'].join('\n'));
  const item=index.search({query:'fifo'}).items.find(x=>x.title==='Device');
  const page=filter=>index.matchPage(item,0,filter,6);
  assert.equal(page('').tableCount,4);
  const rx=page('RX');
  assert.deepEqual(rx.scopeCounts,{example:2,outside:3,table:3});
  const table=page('@table RX');
  assert.equal(table.scopeCounts,rx.scopeCounts);
  assert.equal(table.retained,2);
  assert.deepEqual(table.rows.map(r=>[r.at,r.line,r.column]),[[1,6,2],[2,6,9],[6,15,9]]);
  assert.equal(index.occurrence(item,1,false,'@table RX').point.at,2);
  assert.equal(page('L6:10 @TABLE').rows[0].at,2);
  assert.equal(page('@table @example').total,0);
  assert.equal(page('@outside @table').total,4);
  assert.equal(page('@outside').total,5);
  assert.equal(page('@example').total,2);
  assert.equal(page('@table outside').scopeCounts.table,0);
  assert.equal(page('@tables').rows[0].at,0);
  assert.equal(index.active.inside.byteLength,item.point.total);
  const other=index.search({query:'fifo'}).items.find(x=>x.title==='Next');
  assert.equal(index.matchPage(other,0,'@table').total,0);
  const only=new ManualIndex();
  only.add('guide','queue.md',['| Mode | Value |','| --- | --- |','| RX | fifo |','| TX | fifo |'].join('\n'));
  const queue=only.search({query:'fifo'}).items[0];
  assert.equal(only.matchPage(queue,0,'@table TX').total,1);
  assert.equal(only.active.inside,undefined);
});

test('Zephyr list-tables use original lines and selectable columns across prose, markup and nested items',()=>{
  const index=new ManualIndex();
  const lines=['Ports','=====','','FIFO outside','','.. list-table:: **Routes**','   :widths: 10 20',
    '   :header-rows: 1','','   * - Port','     - Action','   * - **FIFO**',
    '     - :kbd:`FIFO`','       continuation FIFO','','   * - other','     -',
    '       - FIFO','       - :ref:`read <read>`','','.. _read:','','Read','----'];
  index.add('doc','doc/io.rst',lines.join('\r\n'));
  const [item]=index.search({query:'FIFO'}).items;
  const tokens=item.markdown.tokens;
  assert.equal(tokens.filter(t=>t.nesting===1 && t.tag==='td').length,4);
  assert.equal(tokens.filter(t=>t.nesting===1 && t.tag==='li').length,2);
  assert.equal(tokens.find(t=>t.chapter).chapter.title,'Read');
  assert.ok(tokens.some(t=>t.tag==='caption'));
  assert.deepEqual(tokens.filter(t=>t.columnWidth).map(t=>Math.round(t.columnWidth)),[33,67]);
  assert.equal(index.matchPage(item,0).tableCount,4);
  assert.deepEqual(index.matchPage(item,0).columns,[[1,'Port'],[2,'Action']]);
  assert.deepEqual(index.matchPage(item,0,'@table').rows.map(r=>r.at),[1,2,3,4]);
  const page=index.matchPage(item,0,'@col:2');
  assert.deepEqual(page.rows.map(r=>r.line),[13,14,18]);
  assert.deepEqual(page.rows.map(r=>r.column),[13,14,18].map(line=>lines[line-1].indexOf('FIFO')));
  const next=index.occurrence(item,2,false,'@col:2');
  assert.equal(next.line,18);
  assert.equal(next.point.column,9);
  assert.equal(next.markdown,item.markdown);
  assert.deepEqual(index.matchPage(item,0,'@col:2 L14').rows.map(r=>r.at),[3]);
  for (const token of tokens) if (token.offset!==undefined)
    assert.equal(item.preview.slice(token.offset,token.offset+token.text.length),token.text);
});

test('RST table text filters span sibling cells without changing hit coordinates or crossing rows',()=>{
  const index=new ManualIndex();
  const lines=['Keys','====','','Ctrl outside','cursor unrelated','','.. list-table:: Keys',
    '   :header-rows: 1','','   * - Ctrl header','     - cursor','   * - :kbd:`Ctrl+a`',
    '     - Moves the cursor','       to the beginning.','   * - :kbd:`Ctrl+b`',
    '     - Moves the cursor backward. Ctrl repeat','   * - Ctrl+c','     - Clear',
    '','Ctrl after','','.. list-table::','','   * - Ctrl+d','     - Delete at cursor'];
  index.add('doc','doc/keys.rst',lines.join('\r\n'));
  const [item]=index.search({query:'Ctrl'}).items;
  const page=filter=>index.matchPage(item,0,filter,3);
  assert.deepEqual(page('cursor').rows.map(r=>r.line),[12,15,16,24]);
  const matched=page('cursor @col:1');
  assert.deepEqual(matched.columnCounts,[3,1]);
  assert.deepEqual(matched.rows.map(r=>[r.line,r.column]),[[12,13],[15,13],[24,7]]);
  assert.equal(matched.retained,1);
  assert.equal(matched.rows[0].context,'Moves the cursor to the beginning.');
  assert.equal(matched.rows[0].before,'');
  assert.equal(matched.rows[0].after,'+a');
  assert.equal(page('backward @col:2').rows[0].context,'Ctrl+b');
  assert.deepEqual(page('cursor beginning @table L12:14').rows.map(r=>r.at),[2]);
  assert.equal(page('cursor beginning @table L13').total,0);
  assert.equal(page('cursor clear').total,0);
  assert.equal(page('cursor @example').total,0);
  const next=index.occurrence(item,1,false,'cursor @col:1');
  assert.equal(next.line,15);
  assert.equal(next.point.at,3);
  assert.equal(next.point.column,13);
  assert.equal(index.matchPage(item,0,'cursor @col:1').rows[1].context,matched.rows[1].context);
});

test('list-table code keeps both scopes, exact column ranks and literal nested syntax',()=>{
  const index=new ManualIndex();
  const lines=['West','====','','flag outside','','.. code-block:: none','','   flag separate','',
    '.. list-table::','   :header-rows: 1','','   * - Option','     - Description',
    '   * - flag mode','     - flag details','','       .. code-block:: none','',
    '          - flag','          + flag','','       flag continued','','       .. code-block:: c','',
    '          flag();','','   * - other','     - Different flag','',
    '       .. _`TSC meeting`: https://example.org/test','','   * - last','     - end'];
  index.add('doc','doc/west.rst',lines.join('\r\n'));
  const [item]=index.search({query:'flag'}).items;
  assert.deepEqual(item.examples.map(c=>c.code),['flag separate','- flag\n+ flag','flag();']);
  assert.equal(item.markdown.tokens.filter(t=>t.tag==='pre').length,3);
  assert.ok(item.markdown.tokens.some(t=>t.tag==='p' && t.nesting===1));
  assert.ok(item.markdown.tokens.some(t=>t.text?.includes('https://example.org/test')));
  assert.ok(!item.markdown.tokens.some(t=>t.tag==='a' || t.tag==='ul'));
  const page=filter=>index.matchPage(item,0,filter);
  const hits=filter=>page(filter).rows.map(r=>r.line);
  assert.deepEqual(hits('@table'),[15,16,20,21,23,27,30]);
  assert.deepEqual(hits('@example'),[8,20,21,27]);
  assert.deepEqual(hits('@outside @table'),[15,16,23,30]);
  assert.deepEqual(hits('@col:2 @outside'),[16,23,30]);
  assert.deepEqual(hits('@col:2 @example'),[20,21,27]);
  assert.deepEqual(hits('@col:2 @outside @example'),[]);
  assert.deepEqual(hits('@table @example L21-27 mode'),[21,27]);
  assert.deepEqual(page('mode').scopeCounts,{example:3,outside:3,table:6});
  assert.deepEqual(page('@outside mode').columnCounts,[1,2]);
  assert.deepEqual(page('@col:1 @example').rows,[]);
  const next=index.occurrence(item,1,false,'@table @example');
  assert.equal(next.line,21);
  assert.equal(next.point.column,12);
  assert.equal(next.examples[1].active,9);
  const [directive]=index.search({query:'code-block'}).items;
  const token=index.occurrence(directive,1);
  assert.ok(token.markdown.tokens.some(t=>t.text?.includes('.. code-block:: none')));
  assert.deepEqual(token.examples.map(c=>c.code),['flag separate','flag();']);
});

test('a clipped last table cell keeps the complete code and its overlapping scope',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/west.rst',['West','====','','.. list-table::','',
    '   * - Manifest','     - Options','','       .. code-block:: none','','          foo foo',
    '','After the table.','preamble '.repeat(550)].join('\n'));
  const [item]=index.search({query:'foo'}).items;
  assert.equal(item.examples[0].code,'foo foo');
  assert.equal(index.matchPage(item,0,'@table @example').total,2);
  assert.equal(index.matchPage(item,0,'@outside @table').total,0);
  assert.equal(index.matchPage(item,0,'@example @col:2 manifest').total,2);
  assert.equal(index.active.inside,undefined);
});

test('grid tables keep source order across wrapped cells, column scopes and sibling filters',()=>{
  const index=new ManualIndex();
  const lines=['Packets','=======','','Bus outside','','.. table:: Packet fields','   :align: center','',
    '   +----------------+----------------+',
    '   | Request        | Response       |',
    '   +================+================+',
    '   | Bus send |br|  | Bus receive    |',
    '   | Bus wait       | pending        |',
    '   +----------------+----------------+',
    '   | Frame          | Bus done       |',
    '   +----------------+----------------+',
    '','+-------+-------+','| Input | Bus   |','+-------+-------+'];
  index.add('doc','doc/packets.rst',lines.join('\r\n'));
  const [item]=index.search({query:'Bus'}).items;
  const page=q=>index.matchPage(item,0,q);
  const tokens=item.markdown.tokens;
  assert.equal(tokens.filter(k=>k.tag==='table' && k.nesting===1).length,2);
  assert.equal(tokens.filter(k=>k.tag==='th' && k.nesting===1).length,2);
  assert.ok(tokens.some(k=>k.tag==='br'));
  assert.equal(page('@table').total,5);
  assert.deepEqual(page('pending').rows.map(r=>r.at),[1,2,3]);
  assert.deepEqual(page('pending @col:1').rows.map(r=>[r.at,r.line,r.column]),[[1,12,5],[3,13,5]]);
  const second=page('wait @col:2 L12').rows;
  assert.deepEqual(second.map(r=>[r.at,r.line,r.column,r.after]),[[2,12,22,' receive']]);
  assert.equal(page('@col:2 Frame').rows[0].context,'Frame');
  assert.equal(page('wait done').total,0);
  assert.equal(page('@col:2 Input').rows[0].line,19);
  const hit=index.occurrence(item,1,false,'pending @col:1');
  assert.equal(hit.markdown,item.markdown);
  assert.equal(hit.point.at,3);
  assert.equal(hit.line,13);
  for (const token of tokens) if (token.offset!==undefined)
    assert.equal(item.preview.slice(token.offset,token.offset+token.text.length),token.text);
});

test('shared board labels follow every target without inventing duplicate source hits',()=>{
  const index=new ManualIndex();
  const rule='+------------------------+--------+-----------------+';
  const part='|                        +--------+-----------------+';
  const cells=(board,cpu,arch)=>'| '+board.padEnd(22)+' | '+cpu.padEnd(6)+' | '+arch.padEnd(15)+' |';
  const lines=['Targets','=======','',rule,cells('Board','CPU',':term:`arch`'),rule.replaceAll('-','='),
    cells(':zephyr:board:`demo`','app','Arm'),part,cells('','net','Arm'),rule,cells('other','net','Arm'),rule];
  index.add('doc','doc/target.rst',lines.join('\r\n'));
  const [item]=index.search({query:'Arm'}).items;
  assert.deepEqual(item.markdown.tokens.filter(t=>t.rowSpan).map(t=>t.rowSpan),[2]);
  const grouped=index.matchPage(item,0,'demo @col:3');
  assert.deepEqual(grouped.rows.map(r=>[r.context,r.line,r.column]),[
    ['demo · app',7,lines[6].indexOf('Arm')],['demo · net',9,lines[8].indexOf('Arm')]]);
  assert.deepEqual(index.matchPage(item,0,'net').rows.map(r=>r.at),[1,2]);
  assert.equal(index.matchPage(item,0,'demo net L9').total,1);
  assert.equal(index.matchPage(item,0,'demo net L7').total,0);
  assert.equal(index.matchPage(index.search({query:'demo'}).items[0],0,'@col:1').total,1);
  for (const broken of [[...lines.slice(0,8)],lines.with(8,cells('another','net','Arm')),
    lines.with(7,part.replace('   ',' a '))]) {
    const malformed=new ManualIndex();
    malformed.add('doc','doc/broken.rst',broken.join('\n'));
    assert.equal(malformed.search({query:'Arm'}).items[0].markdown.tokens.some(t=>t.tag==='table'),false);
  }
});

test('simple RST table rules keep blank placeholders aligned and reject ambiguous wraps',()=>{
  const rule='   ===== ======== =======';
  const rows=['Roles','=====','','.. table:: Permissions','',rule,
    '   ..    Read     Write',rule.replaceAll('=','-'),
    '   owner yes      yes','   guest ..       yes','',rule];
  function page(lines) {
    const index=new ManualIndex();
    index.add('doc','doc/roles.rst',lines.join('\r\n'));
    return index.matchPage(index.search({query:'yes'}).items[0],0,'@table');
  }
  for (const separator of [rule,rule.replaceAll('=','-')]) {
    const result=page(rows.with(7,separator));
    assert.deepEqual(result.columns,[[2,'Read'],[3,'Write']]);
    assert.deepEqual(result.rows.map(r=>[r.line,r.column,r.context]),[[9,9,'owner'],[9,18,'owner'],[10,18,'guest']]);
  }
  for (const broken of [rows.slice(0,-1),rows.with(9,'         yes'),rows.with(9,'   guestXyes')])
    assert.equal(page(broken).total,0);
});

test('field diagrams preserve byte ranges and the source column of a continuing field on a divider',()=>{
  const index=new ManualIndex();
  const rule='   +---+---+---+---+';
  const lines=['Format','======','','.. table:: Record','',rule,
    '   | 0 | 1 | 2 | 3 |',rule.replaceAll('-','='),
    '   |       | data  |',
    '   | field +-------+',
    '   |       | field |',
    '   +-------+-------+'];
  index.add('doc','doc/packet.rst',lines.join('\r\n'));
  const [item]=index.search({query:'field'}).items;
  const page=index.matchPage(item,0,'@table');
  assert.deepEqual(page.columns,[[1,'0–1'],[3,'2–3']]);
  assert.deepEqual(page.rows.map(r=>[r.line,r.column,r.heading]),[[10,5,'0–1'],[11,13,'2–3']]);
  assert.equal(index.matchPage(item,0,'data @col:1').total,1);
  const tokens=item.markdown.tokens;
  assert.deepEqual(tokens.filter(t=>t.tag==='td' && t.nesting===1).map(t=>[t.column,t.colSpan,t.rowSpan || 1]),
    [[0,2,2],[2,2,1],[2,2,1]]);
  assert.equal(tokens.filter(t=>t.text==='field').length,2);
  assert.equal(index.occurrence(item,1).markdown,item.markdown);
  for (const token of tokens) if (Number.isInteger(token.offset))
    assert.equal(item.preview.slice(token.offset,token.offset+token.text.length),token.text);
  for (const broken of [lines.slice(0,-1),lines.with(9,'   | field  +------+'),
      lines.with(10,'   | a | b | field |'),lines.with(8,'   |  |    | data  |')]) {
    const invalid=new ManualIndex();
    invalid.add('doc','doc/bad.rst',broken.join('\n'));
    assert.equal(invalid.search({query:'field'}).items[0].markdown.tokens.some(t=>t.tag==='table'),false);
  }
});

test('a shared grid label crossing the page break is context, not a second searchable token',()=>{
  const index=new ManualIndex();
  const rule='+---------+---------+';
  const lines=['Ports','=====','',rule,'| Board   | Link    |',rule.replaceAll('-','=')];
  for (let i=0;i<31;i++) lines.push('| device  | Bus     |',rule);
  lines.push('| gateway | Bus     |','|         +---------+','|         | Bus     |',rule,'','x'.repeat(4500));
  index.add('doc','doc/bus.rst',lines.join('\n'));
  const first=index.search({query:'Bus'}).items[0];
  const last=index.occurrence(first,first.point.total-1);
  assert.deepEqual(last.tableRows,{first:33,last:33,total:33});
  assert.equal(last.markdown.tokens.find(t=>t.text==='gateway').offset,undefined);
  assert.equal(first.markdown.tokens.some(t=>t.rowSpan),false);
  assert.equal(index.matchPage(first,0,'gateway').total,2);
  assert.equal(last.preview.slice(last.point.offset,last.point.offset+3),'Bus');
});

test('wide RST grid dividers keep physical source columns and source-padded grids',()=>{
  const index=new ManualIndex();
  const rule='   +--------+--------+';
  const lines=['Devices','=======','','.. table:: Bus types','',rule,
    '   | 设备   | Mode   |',rule.replaceAll('-','='),
    '   | 接口Ａ | Bus    |','   | 中国   | Bus２  |',rule,
    '   | 设备     | Bus    |',rule];
  index.add('doc','doc/wide.rst',lines.join('\r\n'));
  const [item]=index.search({query:'Bus'}).items;
  const page=index.matchPage(item,0,'@col:2');
  assert.deepEqual(page.rows.map(r=>[r.line,r.column,r.context]),[
    [9,lines[8].indexOf('Bus'),'接口Ａ 中国'],[10,lines[9].indexOf('Bus'),'接口Ａ 中国'],
    [12,lines[11].indexOf('Bus'),'设备']]);
  const hit=index.occurrence(item,1,false,'@col:2 接口Ａ');
  assert.equal(hit.line,10);
  assert.equal(hit.preview.slice(hit.point.offset,hit.point.offset+4),'Bus２');
  for (const t of item.markdown.tokens) if (t.offset!==undefined)
    assert.equal(item.preview.slice(t.offset,t.offset+t.text.length),t.text);

  const invalid=['| 设备  | Bus     |','| \u2606     | Bus    |','| e\u0301    | Bus    |'];
  index.add('doc','doc/broken.rst',['Broken','======',
    ...invalid.flatMap(row=>['',rule.trim(),row,rule.trim()])].join('\n'));
  const [broken]=index.search({query:'Bus',within:'doc/broken.rst'}).items;
  assert.equal(index.matchPage(broken,0,'@table').total,0);
});

test('grid previews preserve wrapped links and page headings, leaving merged and literal grids intact',()=>{
  const index=new ManualIndex();
  const rule='+------------------+------------------+';
  const lines=['Guide','=====','',rule,'| Source           | Target           |',rule.replaceAll('-','='),
    '| :ref:`click here | Bus              |','| <guide-label>`   |                  |',rule];
  for (let i=0;i<90;i++) lines.push('| Sample           | Bus              |',rule);
  lines.push('','.. _guide-label:','','Details','-------','','Bus details');
  index.add('doc','doc/grid.rst',lines.join('\n'));
  const item=index.search({query:'Bus'}).items.find(i=>i.title==='Guide');
  assert.equal(item.markdown.tokens.find(t=>t.chapter).chapter.title,'Details');
  assert.ok(item.markdown.tokens.some(t=>t.text==='click here'));
  const last=index.occurrence(item,90);
  assert.deepEqual(last.tableRows,{first:65,last:91,total:91});
  assert.ok(last.markdown.tokens.some(t=>t.text==='Target' && t.offset===undefined));
  assert.equal(last.point.column,21);
  assert.equal(last.preview.slice(last.point.offset,last.point.offset+3),'Bus');
  const invalid=['Literal','=======','','.. code-block:: rst','','   '+rule,
    '   | Bus              | Sample           |','   '+rule,'',rule,'| Bus                                 |',rule,
    '| Bus              | Sample           |',rule,'',rule,'| Bus              | Sample           |'];
  index.add('doc','doc/literal.rst',invalid.join('\n'));
  const [literal]=index.search({query:'Bus',within:'doc/literal.rst'}).items;
  assert.equal(literal.markdown.tokens.some(t=>t.tag==='table'),false);
  assert.equal(index.matchPage(literal,0,'@table').total,0);
});

test('repeated RST grid headings retain markup and resolve only intact chapter labels without source hits',()=>{
  const index=new ManualIndex();
  const rule='+--------------------+--------------------+';
  const row=(a,b)=>'| '+a.padEnd(18)+' | '+b.padEnd(18)+' |';
  const lines=['Guide','=====','',rule,row('**Device** |br|',':ref:`start here'),
    row(':ref:`missing`','<guide-label>`'),rule.replaceAll('-','=')];
  for (let i=0;i<100;i++) lines.push(row('ADC','run'),rule);
  lines.push('','.. _guide-label:','','Details','-------','','More information');
  index.add('doc','doc/repeat.rst',lines.join('\n'));
  const [item]=index.search({query:'run'}).items;
  const far=index.occurrence(item,90);
  const header=entry=>{
    const tokens=entry.markdown.tokens;
    return tokens.slice(0,tokens.findIndex(t=>t.tag==='tbody'));
  };
  const repeated=header(far);
  assert.deepEqual(repeated,header(item).map(({offset,...token})=>token));
  assert.ok(repeated.some(t=>t.tag==='strong'));
  assert.ok(repeated.some(t=>t.tag==='br'));
  assert.ok(repeated.some(t=>t.tag==='code' && t.text==='missing'));
  assert.deepEqual(repeated.filter(t=>t.chapter).map(t=>t.chapter.title),['Details']);
  assert.ok(repeated.some(t=>t.text==='start here'));
  assert.equal(far.preview.includes('Device'),false);
  assert.equal(far.preview.slice(far.point.offset,far.point.offset+3),'run');
  assert.equal(index.occurrence(item,91).markdown,far.markdown);
});

test('a short RST table near the end keeps the worker window shared with surrounding prose',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/clock.rst',['Timer','=====','','preamble '.repeat(450),'','Watch idle.',
    '','.. list-table::','','   * - idle','     - something pending','','After idle.'].join('\n'));
  const [item]=index.search({query:'idle'}).items;
  assert.equal(item.clipped,true);
  assert.equal(index.occurrence(item,1).markdown,item.markdown);
  assert.equal(index.occurrence(item,2).markdown,item.markdown);
  assert.equal(index.matchPage(item,0,'@col:1').rows[0].line,10);
});

test('long RST tables reuse a bounded page and repeat the heading without duplicating source hits',()=>{
  const index=new ManualIndex();
  const lines=['Device','======','','.. list-table::','   :header-rows: 1','',
    '   * - **Name**','     - Action'];
  for (let i=0;i<95;i++) lines.push('   * - port '+i,'     - read FIFO and wait for the worker thread');
  index.add('doc','doc/driver.rst',lines.join('\n'));
  const [item]=index.search({query:'FIFO'}).items;
  const at=i=>index.occurrence(item,i);
  const second=at(38);
  assert.deepEqual(item.tableRows,{first:1,last:32,total:95});
  assert.deepEqual(second.tableRows,{first:33,last:64,total:95});
  assert.deepEqual(at(94).tableRows,{first:65,last:95,total:95});
  assert.equal(at(63).markdown,second.markdown);
  assert.equal(at(64).line,10+2*64);
  assert.equal(second.markdown.tokens.find(t=>t.text==='Action').offset,undefined);
  assert.ok(second.markdown.tokens.some(t=>t.text==='Name' && !('offset' in t)));
  assert.ok(second.markdown.tokens.some(t=>t.tag==='strong'));
  assert.equal(second.preview.slice(second.point.offset,second.point.offset+4),'FIFO');
  assert.equal(index.matchPage(item,0,'@col:2').total,95);
  assert.equal(index.matchPage(item,0,'@col:1').total,0);
  const full=index.occurrence(item,38,true);
  assert.equal(full.inSection,true);
  assert.equal(full.tableRows,undefined);
  assert.equal(full.markdown.tokens.filter(t=>t.nesting===1 && t.tag==='td').length,190);
});

test('a tab-indented headerless RST table keeps its first row, malformed and example directives stay literal',()=>{
  const index=new ManualIndex();
  const text=['Device','======','','.. list-table::','','\t* - FIFO','\t  - other','','.. list-table::',
    '','   * - FIFO','     - broken','   * - incomplete','','.. list-table::','   :header-rows: 2','',
    '   * - FIFO','     - X','','.. code-block:: rst','','   .. list-table::','','      * - FIFO','        - X',''];
  index.add('doc','doc/driver.rst',text.join('\n'));
  const [item]=index.search({query:'FIFO'}).items;
  assert.equal(index.matchPage(item,0,'@col:1').total,1);
  assert.equal(index.matchPage(item,0,'@table').total,1);
  assert.equal(index.matchPage(item,0,'@example').total,1);
  assert.equal(item.markdown.tokens.filter(t=>t.tag==='table' && t.nesting===1).length,1);
  assert.ok(!item.markdown.tokens.some(t=>t.tag==='thead'));
});

test('table column selection skips prose and code, follows quoted and escaped pipes, and retains exact offsets',()=>{
  const index=new ManualIndex();
  index.add('guide','io.md',['# Ports','FLAG','','> | RX | TX |','> | --- | --- |',
    '> | RX \\| FLAG | FLAG FLAG |','> | two | FLAG |','','RX | TX','--- | ---',
    'FLAG | FLAG','','~~~','x | FLAG','~~~'].join('\n'));
  const [item]=index.search({query:'FLAG'}).items;
  const page=filter=>index.matchPage(item,0,filter,3);
  assert.equal(index.occurrence(item,2).point.at,2);
  assert.equal(index.active.columns,undefined,'stepping skips the column index');
  assert.deepEqual(page('').columns,[[1,'RX'],[2,'TX']]);
  assert.deepEqual(page('').columnCounts,[2,4]);
  assert.equal(index.active.partition,undefined,'wait for a column selection before caching ranks');
  const columns=index.active.columns;
  assert.equal(columns.byteLength,2*item.point.total);
  assert.deepEqual(page('@col:1').rows.map(r=>r.at),[1,5]);
  const partition=index.active.partition;
  assert.deepEqual(page('@col:2').rows.map(r=>r.at),[2,3,4,6]);
  assert.equal(index.active.partition,partition);
  assert.equal(index.active.filtered.ids,partition.lists.get(2).ids);
  assert.deepEqual(page('@outside @col:2').columnCounts,[2,4]);
  assert.equal(index.active.partition,partition);
  const filtered=page('@COL:2 @table L6-7');
  assert.equal(filtered.retained,1);
  assert.deepEqual(filtered.rows.map(r=>r.column),[17,22,10]);
  assert.equal(index.occurrence(item,1,false,'@col:2 L6-7').point.at,3);
  assert.deepEqual(filtered.columnCounts,[1,3]);
  assert.equal(page('@col:2 two').total,1);
  assert.deepEqual(page('@col:2 two').columnCounts,[0,1]);
  assert.deepEqual(page('@example two').columnCounts,[0,1],'switching column drops example scope');
  assert.deepEqual(page('@table never').columnCounts,[0,0]);
  assert.equal(page('@col:2 @example').total,0);
  assert.equal(page('@col:1 @col:2').total,0);
  assert.equal(page('@col:0').total,0);
  assert.equal(page('@col:9').total,0);
  assert.equal(index.active.columns,columns);
  assert.equal(page('two').total,1);
  index.add('doc','matrix.md',['# Matrix','| RX | Mode |','| --- | --- |','| FLAG | FLAG |',
    '','| RX | TX |','| --- | --- |','| FLAG | FLAG |'].join('\n'));
  const matrix=index.search({kind:'doc',query:'FLAG'}).items[0];
  assert.deepEqual(index.matchPage(matrix,0,'@col:2').columns,[[1,'RX'],[2,'']]);
});

test('Markdown match lists show the cell and its row label and reuse only recent visible rows',()=>{
  const index=new ManualIndex();
  const lines=['# Channels','Bus outside','','> | Device | Mode |','> | --- | --- |',
    '> | **Port** \\| `RX` | **Bus**<br>receive |',
    '> | [I2C](i2c.md) | `Bus` |',
    '> | [Label](Bus.md) | Idle |',
    '> | Input | Bus Bus |','', 'Name | State','--- | ---',
    ...Array.from({length:60},(_,i)=>'Device '+i+' | Bus')];
  index.add('doc','doc/channels.md',lines.join('\r\n'));
  const [item]=index.search({query:'Bus'}).items;
  const page=(at=0,filter='')=>index.matchPage(item,at,filter).rows;
  const result=page();
  assert.equal(result[0].context,undefined);
  assert.deepEqual(result[1],{at:1,line:6,column:lines[5].indexOf('Bus'),context:'Port | RX',
    field:2,heading:'Mode',before:'',match:'Bus',after:' receive'});
  assert.equal(result[2].context,'I2C');
  assert.equal(result[2].after,'');
  assert.equal(result[3].before,'[Label](');
  assert.equal(result[3].after,'.md)');
  assert.equal(result[4].after,' Bus');
  assert.equal(result[5].before,'Bus ');
  const cache=index.active.pipeRows,first=cache.get(5);
  assert.equal(page(0,'@col:2 RX')[0].context,'Port | RX');
  assert.equal(cache.get(5),first);
  for (let i=12;i<66;i+=12) page(i);
  assert.equal(cache.size,48);
  assert.ok(!cache.has(5));
  assert.deepEqual(page(),result);
  assert.notEqual(cache.get(5),first);
});

test('repeated Markdown labels survive row eviction with a bounded cache local to that lookup',()=>{
  const index=new ManualIndex();
  const chapter=name=>['# Data','Device | Mode','--- | ---',
    ...Array.from({length:192},(_,i)=>'**'+name+i+'** | **bus**<br>RX')].join('\n');
  index.add('doc','rows.md',chapter('Port'));
  index.add('doc','other.md',chapter('Channel'));
  const item=index.search({query:'bus',within:'rows.md'}).items[0];
  for (let at=0;at<192;at+=12) {
    const first=index.matchPage(item,at).rows[0];
    assert.equal(first.context,'Port'+at);
    assert.equal(first.after,' RX');
  }
  const labels=index.active.pipeLabels;
  assert.equal(labels.size,128);
  assert.ok(!labels.has('**Port0**'));
  assert.equal(index.matchPage(item,0).rows[0].context,'Port0');
  const other=index.search({query:'bus',within:'other.md'}).items[0];
  assert.equal(index.matchPage(other,0).rows[0].context,'Channel0');
  assert.notEqual(index.active.pipeLabels,labels);
});

test('matching cells carry their own readable field across different Markdown and RST tables',()=>{
  const index=new ManualIndex();
  const source=['# Pins','','**Device** | [Send](tx.md) | `Receive`','---|---|---','A | bus | bus','',
    '> Port | **Host**<br>USB | [Client][c]','> ---|---|---','> B | bus | bus','','[c]: config.md'];
  index.add('doc','doc/ports.md',source.join('\n'));
  const item=index.search({query:'bus'}).items[0];
  const page=index.matchPage(item,0);
  assert.deepEqual(page.columns,[[2,''],[3,'']]);
  assert.deepEqual(page.rows.map(r=>[r.field,r.heading,r.context]),[
    [2,'Send','A'],[3,'Receive','A'],[2,'Host USB','B'],[3,'Client','B']]);
  assert.deepEqual(index.matchPage(item,0,'@col:3').rows.map(r=>r.heading),['Receive','Client']);
  for(const r of page.rows) assert.equal(source[r.line-1].slice(r.column,r.column+3),'bus');
  const rst=new ManualIndex();
  rst.add('doc','doc/ports.rst',['Data','====','','+-----+-----+','| TX  | RX  |','+=====+=====+',
    '| bus | bus |','+-----+-----+'].join('\n'));
  const result=rst.matchPage(rst.search({query:'bus'}).items[0],0);
  assert.deepEqual(result.rows.map(r=>[r.field,r.heading]),[[1,'TX'],[2,'RX']]);
});

test('a header filter follows its own cells when tables swap columns or repeat a value on one line',()=>{
  const index=new ManualIndex();
  const lines=['# Devices','','Port | **Send** | [Receive](rx.md)','---|---|---',
    'USB | bus | bus','SPI | bus | bus','','> Port | Receive | Send','> ---|---|---','> USB | bus | bus',
    '','bus outside'];
  index.add('doc','doc/fields.md',lines.join('\n'));
  const [item]=index.search({query:'bus'}).items;
  const hits=filter=>index.matchPage(item,0,filter).rows.map(r=>r.at);
  assert.deepEqual(hits('USB r'),[1,4]);
  assert.deepEqual(hits('USB receive'),[1,4]);
  assert.deepEqual(hits('USB receive @col:2'),[4]);
  assert.deepEqual(hits('send L5:1-L10:18'),[0,2,5]);
  assert.deepEqual(hits('send receive'),[]);
  assert.deepEqual(hits('rx.md'),[]);
  assert.deepEqual(hits('outside'),[6]);
  assert.equal(index.occurrence(item,1,false,'USB receive').point.column,lines[9].indexOf('bus'));
  const rst=new ManualIndex();
  rst.add('doc','doc/fields.rst',['Data','====','','+-----+-----+','| TX  | RX  |','+=====+=====+',
    '| bus | bus |','+-----+-----+'].join('\n'));
  const section=rst.search({query:'bus'}).items[0];
  assert.deepEqual(rst.matchPage(section,0,'rx L7').rows.map(r=>r.at),[1]);
});

test('table ranks stay bounded across sparse columns and large sections',()=>{
  const index=new ManualIndex();
  const table=['# Bus','| Name | Mode | Status |','| --- | --- | --- |'];
  const add=rows=>index.add('doc','bus.md',[...table,...rows].join('\n'));
  const find=()=>index.search({query:'PORT'}).items[0];
  add(['| PORT | 0 | PORT PORT |','| PORT | 1 | idle |']);
  const item=find(),page=filter=>index.matchPage(item,0,filter);
  assert.deepEqual(page('1').columnCounts,[1,0]);
  assert.deepEqual(page('@col:3 1').rows,[]);
  assert.deepEqual(page('@col:3 0').rows.map(row=>row.at),[1,2]);
  assert.deepEqual(page('@col:3').columnCounts,[2,2]);
  const pos=index.active;
  const ranks=new Set([...pos.recent.values()].map(r=>r.ids));
  for (const {ids} of pos.partition.lists.values()) ranks.add(ids);
  assert.equal(pos.bytes,[pos.offsets,pos.starts,pos.lines,pos.columns,pos.inside,...ranks]
    .reduce((n,a)=>n+(a?.byteLength ?? 0),0),'shared ranks are charged just once');
  const fresh=new ManualIndex();
  fresh.add('doc','dense.md',[...table,'| '+'PORT '.repeat(65536)+'| 1 | PORT |'].join('\n'));
  const dense=fresh.search({query:'PORT'}).items[0];
  const only=fresh.matchPage(dense,0,'@col:3');
  assert.deepEqual(only.columnCounts,[65536,1]);
  assert.deepEqual(only.rows.map(row=>row.at),[65536]);
  assert.equal(fresh.active.partition,undefined,'oversized sections use the exact-column fallback');
});

test('scoped matches keep ranks across pages, edits and filters that find only prose',()=>{
  const index=new ManualIndex();
  const code=Array.from({length:40},(_,i)=>'  fifo('+(i%2?'RX':'TX')+');');
  index.add('guide','queue.md',['# API','fifo RX','\x60\x60\x60c',...code,'\x60\x60\x60','fifo end'].join('\n'));
  const item=index.search({query:'fifo'}).items[0];
  const base=index.matchPage(item,0,'RX');
  assert.equal(base.total,21);
  assert.deepEqual(base.scopeCounts,{example:20,outside:1});
  const cached=index.active.filtered;
  const selected=index.matchPage(item,12,'@example RX',32);
  assert.equal(selected.retained,15);
  assert.equal(selected.rows[3].at,32);
  assert.equal(index.occurrence(item,15,false,'@example RX').point.at,32);
  assert.equal(index.matchPage(item,0,'@outside RX').total,1);
  assert.equal(index.matchPage(item,0,'@outside end').rows[0].at,41);
  assert.equal(index.matchPage(item,0,'@example end').total,0);
  assert.equal(index.matchPage(item,0,'@example end').exampleCount,40);
  assert.deepEqual(index.matchPage(item,0,'@example end').scopeCounts,{example:0,outside:1});
  assert.equal(selected.scopeCounts,cached.counts);
  assert.equal(selected.scopeCounts,index.matchPage(item,0,'@outside RX').scopeCounts);
  assert.deepEqual(index.matchPage(item,0,'@example L2-4 RX').scopeCounts,{example:0,outside:1});
  assert.deepEqual(index.matchPage(item,0,'@outside L4-7').scopeCounts,{example:4,outside:0});
  assert.ok(index.active.recent.size<=8);
});

test('sparse and dense line tables agree with editor positions for cold and narrowed searches',()=>{
  for (const gap of [0,1,32]) {
    const index=new ManualIndex(),lines=['# Bus'],positions=[],names=[];
    for (let i=0;i<151;i++) {
      if (i%4) lines.push(...Array(gap).fill(''));
      const name=i%2?'read':'reset';
      const repeat=i%3+1;
      for (let j=0;j<repeat;j++) {positions.push(lines.length);names.push(name);}
      lines.push('fifo '.repeat(repeat)+name);
    }
    index.add('guide','bus.md',lines.join('\n'));
    const item=index.search({query:'fifo'}).items[0];
    for (const filter of ['r','re','rea','read','reset','absent']) {
      const page=index.matchPage(item,0,filter);
      assert.deepEqual([...index.active.lines],positions);
      const expected=names.flatMap((name,i)=>name.includes(filter)?[i]:[]);
      assert.equal(page.total,expected.length);
      const {ids}=index.active.filtered;
      assert.deepEqual([...ids],expected);
      assert.equal(ids.buffer.byteLength,expected.length*4);
    }
  }
});

test('section filter history stays bounded for dense matches',()=>{
  const index=new ManualIndex();
  index.add('guide','dense.md','# Section\n'+'read '+'hit '.repeat(33000)+'\nwrite '+'hit '.repeat(33000));
  const item=index.search({query:'hit'}).items[0];
  for (const filter of ['read','write','hit']) {
    assert.ok(index.matchPage(item,0,filter).total>=33000);
    assert.equal(index.active.recent.size,1);
  }
});

test('stepping a filtered section keeps real source positions and cached Markdown context independent',()=>{
  const index=new ManualIndex();
  index.add('guide','walk.md',['# FIFO','> ~~~c','> other(); bus();',
    ...Array.from({length:21},()=>'> active(); bus(); bus();'),'> ~~~'].join('\n'));
  const item=index.search({query:'bus',kind:'example'}).items[0];
  const found=index.matchPage(item,12,'active',14);
  const positions=index.active.filtered;
  assert.equal(found.retained,13);
  const row=found.rows[1];
  const scoped=index.occurrence(item,13,true,'active');
  assert.deepEqual(scoped.narrow,{filter:'active',at:13,total:42});
  assert.equal(scoped.point.at,14);
  assert.deepEqual([scoped.line,scoped.point.column],[row.line,row.column]);
  assert.ok(scoped.inSection);
  assert.equal(index.active.filtered,positions);
  const original=index.occurrence(item,14,true);
  assert.equal(original.narrow,undefined);
  assert.equal(original.point.at,14);
  assert.equal(original.preview,scoped.preview);
  assert.equal(index.occurrence(item,41,false,'active').point.at,42);
  assert.equal(index.occurrence(item,42,true,'active'),undefined);
  assert.equal(index.occurrence(item,0,true,{}),undefined);
  assert.equal(index.occurrence(item,0,true,'x'.repeat(121)),undefined);
});

test('match pages bound context per row and map code examples to original file coordinates',()=>{
  const index=new ManualIndex();
  index.add('guide','examples.md',['# Board','~~~c',...Array.from({length:27},(_,i)=>' '.repeat(i)+'k_LED();'),
    'x'.repeat(900)+' k_led(); '+'y'.repeat(800),'~~~'].join('\n'));
  const item=index.search({query:'k_led',kind:'example'}).items[0];
  assert.equal(item.point.total,28);
  assert.equal(index.matchPage(item,0).rows.length,12);
  assert.equal(index.matchPage(item,23).start,12);
  const last=index.matchPage(item,27);
  assert.equal(last.start,24);
  assert.equal(last.rows.length,4);
  const filtered=index.matchPage(item,0,'y'.repeat(60));
  assert.equal(filtered.total,1,'search the entire line even outside the excerpt');
  assert.equal(filtered.rows[0].at,27);
  assert.equal(index.matchPage(item,0,'y'.repeat(60),27).retained,0);
  assert.equal(index.matchPage(item,0,'y'.repeat(60),3).retained,undefined);
  assert.equal(index.matchPage(item,0,'',28),undefined);
  const firstPage=index.matchPage(item,0,'k_led();');
  const subset=index.active.filtered;
  const lines=index.active.lines;
  assert.ok(lines instanceof Uint32Array);
  assert.equal(firstPage.total,28);
  assert.equal(index.matchPage(item,24,'k_led();').rows[0].at,24);
  assert.equal(index.active.filtered,subset,'reuse the active filter on every page');
  assert.equal(index.matchPage(item,1,'y'.repeat(60)),undefined);
  assert.equal(index.active.lines,lines,'changing the filter reuses the line column');
  assert.ok(last.rows[3].before.length<=37 && last.rows[3].after.length<=57);
  assert.deepEqual(last.rows.map(r=>r.match),['k_LED','k_LED','k_LED','k_led']);
  last.rows.forEach(({line,column},i)=>{
    const context=index.occurrence(item,i+24,true);
    assert.deepEqual([line,column],[context.line,context.point.column]);
  });
  for (const at of [-1,28,1.5,'0']) assert.equal(index.matchPage(item,at),undefined);
});

test('a saved chapter reuses untouched rows, including when sections move and IDs shift',async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'zv-manual-save-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const index=new ManualIndex();
  index.add('guide','guide.md','# Notes about k_mutex_lock and k_mutex_unlock');
  const mentions=()=>index.search({kind:'guide'}).items[0].references;
  index.add('doc','first.rst','Lock\n====\nold_term');
  index.add('api','kernel.h','/** Initial comment */\nint k_mutex_lock(void);');
  const before=index.rows.at(-1);
  assert.deepEqual(mentions(),['k_mutex_lock']);
  assert.equal(index.search({query:'old_term'}).counts.doc,1);
  assert.equal(index.search({within:'first.rst'}).items.length,1);
  await fs.writeFile(path.join(root,'first.rst'),'New\n===\nnew_term\n\nExtra\n=====\nanother');
  assert.equal(await index.updateFile(root,'first.rst'),true);
  assert.equal(index.search({query:'old_term'}).counts.doc,0);
  assert.equal(index.search({within:'first.rst'}).items.length,2);
  assert.equal(index.search({within:'kernel.h'}).items[0].id,3);
  assert.equal(index.search({query:'new_term'}).counts.doc,1);
  assert.equal(index.rows.at(-1),before);
  assert.equal(index.search({query:'k_mutex_lock'}).items[0].id,3);
  assert.deepEqual(index.search().counts,{all:4,doc:2,api:1,guide:1});
  await fs.writeFile(path.join(root,'kernel.h'),'/** Updated */\nint k_mutex_unlock(void);');
  assert.equal(await index.updateFile(root,'kernel.h'),true);
  assert.equal(index.search({query:'k_mutex_lock'}).counts.api,0);
  assert.equal(index.search({query:'k_mutex_unlock'}).items[0].id,3);
  assert.deepEqual(mentions(),['k_mutex_unlock']);
  await fs.writeFile(path.join(root,'first.rst'),'');
  assert.equal(await index.updateFile(root,'first.rst'),true);
  assert.equal(index.search({query:'k_mutex_unlock'}).items[0].id,1);
  assert.equal(index.files,3);
  assert.equal(await index.updateFile(root,'new.rst'),false);
  assert.equal(await index.updateFile(root,'guide.md'),false);
});

test('context search only uses the active C/C++ selection or clicked identifier',()=>{
  const editor = {document:{uri:'file:///main.cpp',languageId:'cpp',getText:()=> '  k_sem_take ',
    getWordRangeAtPosition:()=>({})},selection:{isEmpty:true}};
  assert.equal(selectedTerm(editor),'');
  assert.equal(selectedTerm(editor,'file:///other.cpp'),'');
  editor.document.getText=()=> 'k_sem_take';
  assert.equal(selectedTerm(editor,'file:///main.cpp'),'k_sem_take');
  editor.selection={isEmpty:false,isSingleLine:true};
  assert.equal(selectedTerm(editor),'k_sem_take');
  editor.document.getText=()=> 'k_mutex_lock(&fs_lock, K_FOREVER);';
  assert.equal(selectedTerm(editor),'k_mutex_lock');
  editor.document.languageId='plaintext';
  assert.equal(selectedTerm(editor),'');
});

test('configuration editors look up only symbols, including unset lines and Kconfig dependencies',()=>{
  const menu=require('../extension/package.json').contributes.menus['editor/context']
    .find(item=>item.command==='zephyrWorkbench.searchManual');
  assert.match(menu.when,/Kconfig/);
  assert.match(menu.when,/zephyrWorkbench\.available && resourceExtname == \.conf/);
  const lookup=(fileName,text,character=0,selected=false,resource='file',languageId='plaintext')=>{
    const position={line:0,character};
    return selectedTerm({document:{uri:'file',fileName,languageId,lineAt:()=>({text})},
      selection:{isEmpty:!selected,active:position,start:position,isSingleLine:true}},resource);
  };
  assert.equal(lookup('prj.conf','CONFIG_WIFI_PASSWORD="private"',23),'CONFIG_WIFI_PASSWORD');
  assert.equal(lookup('.config','  # CONFIG_LOG is not set',8),'CONFIG_LOG');
  assert.equal(lookup('board_defconfig','CONFIG_UART=y',3,true,null),'CONFIG_UART');
  assert.equal(lookup('Kconfig.board','menuconfig SERIAL'),'CONFIG_SERIAL');
  assert.equal(lookup('Kconfig','   depends on SERIAL && !LOG',26),'CONFIG_LOG');
  assert.equal(lookup('Kconfig','   default "NOT_A_SYMBOL"',16),'');
  assert.equal(lookup('Kconfig','   select SERIAL # IGNORE',20),'');
  assert.equal(lookup('Kconfig','   config SERIAL',7,false,null),'');
  assert.equal(lookup('Kconfig','   config SERIAL',7,true,'other'),'');
  assert.equal(lookup('notes.md','CONFIG_LOG=y'),'');
  for (const language of ['c','cpp','plaintext','kconfig']) {
    assert.equal(lookup('build/zephyr/.config','CONFIG_LABEL="the value"',19,true,'file',language),'CONFIG_LABEL');
    assert.equal(lookup('build\\zephyr\\.config','# CONFIG_LOG is not set',22,false,'file',language),'CONFIG_LOG');
    assert.equal(lookup('app/prj.conf','# no option here',6,true,'file',language),'');
    assert.equal(lookup('board_defconfig','CONFIG_LOG=n',11,true,null,language),'CONFIG_LOG');
    assert.equal(lookup('app/Kconfig.board','depends on SERIAL',14,false,'file',language),'CONFIG_SERIAL');
  }
  assert.equal(lookup('prj.conf','# CONFIG_SERIAL=y'),'');
  assert.equal(lookup('project','config Test_Item',1,false,'file','kconfig'),'CONFIG_Test_Item');
});

test('the manual worker follows the active checkout and refuses stale result IDs', {timeout:12000}, async t=>{
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'zv-manual-'));
  const source = path.join(root,'source');
  async function write(file,value) {
    const full=path.join(source,file);
    await fs.mkdir(path.dirname(full),{recursive:true});
    await fs.writeFile(full,value);
  }
  await write('VERSION','VERSION_MAJOR = 4\r\nVERSION_MINOR = 5\r\nPATCHLEVEL = 0\r\nEXTRAVERSION = rc1\r\nVERSION_TWEAK = 3');
  await write('share/zephyr-package/cmake/ZephyrConfig.cmake','');
  await write('doc/kernel/locks.rst','Mutex\n=====\n\nA lock for k_mutex_lock.\nUse k_mutex_lock again.\nCONFIG_SERIAL CONFIG_LOG CONFIG_LABEL CONFIG_PASSWORD CONFIG_SPEED\n\n.. code-block:: c\n\n    lock(a);\n');
  await write('doc/releases/old.rst','k_mutex_lock');
  await write('doc/kernel/other.md','# Calls\n\n~~~c\nother(); /* on_demand */\n~~~\n');
  await write('doc/kernel/timing.rst','Timing\n======\n\nFirst tick.\n\n.. code-block:: c\n\n   tick();\n\n'+'Clock timing.\n\n'.repeat(290)+'Last tick.\n');
  await write('doc/kernel/blocks.md','# Blocks\n\ncpp\n\n~~~cpp\nother();\n~~~\n\ncpp');
  await write('doc/kernel/other.png','local bytes');
  await write('doc/kernel/links.md','# Resources\n\nzvdoclink [first](https://example.org/one) ![remote](https://example.org/image.png)\n\n'+
    'An ordinary paragraph.\n\n'.repeat(180)+'zvdoclink [second](https://example.org/two) ![local](other.png)\n');
  await write('include/zephyr/kernel.h','/** @defgroup mutex_apis Mutex APIs @{ */\nint k_mutex_lock(struct k_mutex *lock);\n/** @retval -EPERM Wrong owner. */ int unlock(void);\n/** @} */\n/** @isr_ok\n * @kconfig_dep{CONFIG_FAST,CONFIG_OTHER}\n * @see k_mutex_lock()\n */ int other(void);');
  const opened=[], queue=[], listeners={}, copied=[];
  const resources=[],warnings=[];
  const event=key=>cb=>{listeners[key]=cb;return {dispose(){delete listeners[key];}};};
  const panel={
    webview:{asWebviewUri:String,cspSource:'file:',onDidReceiveMessage:event('receive'),postMessage:data=>queue.push(data)},
    onDidDispose:event('disposed'),dispose(){listeners.disposed();},reveal(column){this.viewColumn=column;}
  };
  const api={
    workspace:{isTrusted:true,onDidChangeWorkspaceFolders:event('workspace'),onDidSaveTextDocument:event('save')},
    Uri:{file:String,parse:String,joinPath:(base,...parts)=>path.join(base.fsPath || base,...parts)},ViewColumn:{Beside:2,Active:1},
    env:{language:'en',clipboard:{writeText:value=>copied.push(value)},openExternal:url=>{resources.push(url);return true;}},
    commands:{executeCommand:(name,uri)=>resources.push({name,uri})},
    window:{createWebviewPanel:(type,title,column,options)=>{panel.viewColumn=column;panel.options=options;return panel;},
      showTextDocument:(file,options)=>opened.push({file,options}),showWarningMessage:message=>warnings.push(message)},
    Range:class {constructor(start,end){this.start=start;this.end=end;}},
    Position:class {constructor(line,character){this.line=line;this.character=character;}}
  };
  const target={folder:()=>({uri:{scheme:'file',fsPath:root}}),onDidChangeTreeData:event('change'),
    buildDir:async()=>root,targetSnapshot:async()=>({target:{zephyrBase:source}})};
  const manual=createManual(api,{extensionUri:{fsPath:path.resolve(__dirname,'../extension')}},target);
  t.after(async()=>{
    manual.dispose();
    await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80});
  });
  async function results() {
    for (let i=0;i<200;i++) {
      const error=queue.find(row=>row.type==='error');
      if (error) throw Error(error.message);
      const data=queue.find(row=>row.type==='results' && !row.loading);
      if (data) {queue.length=0;return data;}
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    throw Error('Worker did not return results');
  }
  manual.open({apiName:'k_mutex_lock'});
  assert.equal(panel.viewColumn,api.ViewColumn.Beside,'keep the calling diagram visible');
  manual.dispose();
  const lookup={apiName:'k_mutex_lock',diagramColumn:1,sourceColumn:3};
  manual.open(lookup);
  assert.equal(panel.viewColumn,3,'reuse the existing source group');
  panel.viewColumn=1;
  manual.open(lookup);
  assert.equal(panel.viewColumn,3,'move a hidden manual off the diagram');
  manual.open({...lookup,sourceColumn:4});
  assert.equal(panel.viewColumn,3,'keep a separate manual where the user placed it');
  assert.equal(queue.length,0,'no indexing before the view is ready');
  await listeners.receive({type:'ready'});
  assert.equal(queue.find(row=>row.type==='query').query,'k_mutex_lock');
  assert.equal(queue.find(row=>row.type==='index').version,'4.5.0-rc1+3');
  const initial=await results();
  assert.equal(initial.counts.doc,1,'archived release notes not mixed into current docs');
  assert.equal(initial.items[0].kind,'api');
  const open={type:'open',session:initial.session,id:initial.items[0].id,sequence:initial.sequence,file:'other.h'};
  await listeners.receive(open);
  assert.equal(opened[0].file,path.join(source,'include/zephyr/kernel.h'));
  assert.equal(opened[0].options.selection.start.line,1);
  assert.equal(opened[0].options.viewColumn,3,'open the result without adding another group');
  await listeners.receive({type:'search',kind:'example',query:'on_demand',page:0});
  const calls=await results();
  const lookupApi={type:'exampleApi',session:calls.session,sequence:calls.sequence,id:calls.items[0].id,
    index:0,name:'other',choice:0,at:0};
  for (const change of [{sequence:initial.sequence},{at:1},{name:'unlock'},{index:1},{choice:1}])
    await listeners.receive({...lookupApi,...change});
  await listeners.receive({...lookupApi,file:'wrong.h'});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(queue.map(m=>[m.type,m.name,m.declaration?.file,m.declaration?.index]),
    [['exampleApi','other','include/zephyr/kernel.h',2]]);
  await listeners.receive({type:'search',query:'',kind:'api',page:0,within:initial.items[0].file,group:'mutex_apis'});
  const group=await results();
  assert.equal(group.groupTitle,'Mutex APIs');
  await listeners.receive({type:'search',kind:'type',query:'k_mutex',page:0});
  const typed=await results();
  assert.equal(typed.counts.type,1);
  await listeners.receive({type:'open',id:typed.items[0].id,session:typed.session,sequence:typed.sequence,column:0});
  const used=opened.pop().options.selection;
  assert.deepEqual([used.start.line,used.start.character,used.end.character],[1,24,31]);
  await listeners.receive({type:'search',kind:'error',query:'-EPERM',page:0});
  const denied=await results();
  assert.equal(denied.items[0].title,'unlock');
  await listeners.receive({type:'open',id:denied.items[0].id,session:denied.session,sequence:denied.sequence,line:999});
  const returnJump=opened.pop().options.selection;
  assert.deepEqual([returnJump.start.line,returnJump.start.character,returnJump.end.character],[2,12,18]);
  assert.deepEqual(group.items.map(row=>row.title),['k_mutex_lock','unlock']);
  await listeners.receive({type:'search',kind:'isr',query:'',page:0});
  const annotated=await results();
  assert.equal(annotated.items[0].title,'other');
  await listeners.receive({type:'open',id:annotated.items[0].id,session:annotated.session,
    sequence:annotated.sequence,annotation:'isr',line:999,column:222});
  const marker=opened.pop().options.selection;
  await listeners.receive({type:'search',kind:'backlink',query:'k_mutex_lock',page:0});
  const linked=await results();
  assert.equal(linked.items[0].title,'other');
  await listeners.receive({type:'open',id:linked.items[0].id,session:linked.session,
    sequence:linked.sequence,line:999,column:999});
  const link=opened.pop().options.selection;
  assert.deepEqual([link.start.line,link.start.character,link.end.character],[6,8,20]);
  assert.deepEqual([marker.start.line,marker.start.character,marker.end.character],[4,4,11]);
  await listeners.receive({type:'search',kind:'dependency',query:'CONFIG_OTHER',page:0});
  const dependency=await results();
  assert.equal(dependency.items[0].title,'other');
  const jumpDependency={type:'open',id:dependency.items[0].id,session:dependency.session,
    sequence:dependency.sequence,annotation:'dependency',line:999,column:222};
  const beforeDep=opened.length;
  await listeners.receive({...jumpDependency,name:'CONFIG_MISSING'});
  assert.equal(opened.length,beforeDep);
  await listeners.receive({...jumpDependency,name:'CONFIG_OTHER'});
  const dep=opened.pop().options.selection;
  assert.deepEqual([dep.start.line,dep.start.character,dep.end.character],[5,28,40]);
  await listeners.receive({type:'search',query:'k_mutex_lock',kind:'all',page:0});
  await results();
  await write('include/zephyr/kernel.h','/** @brief New declaration */\nint k_mutex_unlock(void);');
  listeners.save({uri:{scheme:'file',fsPath:opened[0].file}});
  const saved=await results();
  assert.equal(saved.counts.api,0);
  assert.equal(saved.session,initial.session,'a header save keeps the existing worker and checkout');
  assert.ok(saved.sequence>initial.sequence);
  assert.equal(saved.files,initial.files);
  await listeners.receive(open);
  assert.equal(opened.length,1);
  const passage=saved.items.find(row=>row.kind==='doc');
  const move={type:'occurrence',session:saved.session,sequence:saved.sequence,id:passage.id,at:1};
  assert.equal(passage.point.total,2);
  await listeners.receive({...move,at:-1});
  await listeners.receive({...move,sequence:initial.sequence});
  await listeners.receive(move);
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const nextHit=queue.shift();
  assert.equal(nextHit.type,'occurrence');
  assert.equal(nextHit.item.line,5);
  assert.equal(nextHit.item.point.column,4);
  await listeners.receive({...move,type:'open',at:0});
  assert.equal(opened.length,1,'old excerpt cannot open the new location');
  await listeners.receive({...move,type:'open',line:12,column:88,file:'foreign.rst'});
  const picked=opened.pop();
  assert.equal(picked.file,path.join(source,'doc/kernel/locks.rst'));
  assert.equal(picked.options.selection.start.line,4);
  assert.equal(picked.options.selection.start.character,4);
  assert.equal(picked.options.selection.end.character,16);
  const copy={...move,type:'copyExample',index:0,text:'not a trusted example'};
  await listeners.receive({...copy,at:0});
  await listeners.receive({...copy,index:1});
  await listeners.receive({...copy,sequence:initial.sequence});
  await listeners.receive(copy);
  assert.deepEqual(copied,['lock(a);'],'only copy a complete example from the selected excerpt');
  assert.equal(queue.at(-1).ok,true);
  const clipboardWrite=api.env.clipboard.writeText;
  api.env.clipboard.writeText=async()=>{throw Error('unavailable');};
  await listeners.receive(copy);
  assert.equal(queue.at(-1).ok,false);
  api.env.clipboard.writeText=clipboardWrite;
  queue.length=0;
  const alias=path.join(root,'开发 SDK');
  await fs.symlink(source,alias,process.platform==='win32'?'junction':'dir');
  const filename=path.join('doc','kernel','locks.rst');
  await fs.appendFile(path.join(alias,filename),'\n\nChange via alias.\n');
  await listeners.save({uri:{scheme:'file',fsPath:path.join(alias,filename)}});
  assert.equal(queue.at(-1)?.type,'updating','the checkout can be edited through another directory name');
  const aliased=await results();
  assert.equal(aliased.session,saved.session);
  assert.ok(aliased.items.some(row=>row.preview.includes('Change via alias.')));
  const other = path.join(root,'other');
  await fs.cp(source,other,{recursive:true});
  await listeners.save({uri:{scheme:'file',fsPath:path.join(other,filename)}});
  assert.equal(queue.length,0,'ignore another checkout with an identical relative file');
  await listeners.save({uri:{scheme:'file',fsPath:path.join(alias,'doc/releases/old.rst')}});
  assert.equal(queue.length,0,'an alias does not change the excluded directories');
  let finish;
  target.targetSnapshot=()=>new Promise(resolve=>{finish=resolve;});
  const again=manual.open({apiName:'k_mutex_lock'});
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.ok(!queue.some(row=>row.type==='results'),'a repeated API lookup waits for checkout resolution');
  finish({target:{zephyrBase:source}});
  await again;
  const confirmed=await results();
  assert.equal(confirmed.session,saved.session,'the resolved checkout can still reuse its worker');
  await listeners.receive({type:'search',query:'k_mutex_lock',kind:'doc',within:'doc/kernel/locks.rst',page:0});
  const scoped=await results();
  assert.equal(scoped.within,'doc/kernel/locks.rst');
  assert.equal(scoped.items.length,1);
  assert.equal(scoped.items[0].point.total,2);
  const switching=listeners.change();
  const lateOpen=listeners.receive({type:'open',session:confirmed.session,sequence:confirmed.sequence,
    id:confirmed.items.find(item=>item.kind==='doc').id});
  await Promise.resolve();
  finish({target:{zephyrBase:other}});
  await Promise.all([switching,lateOpen]);
  const switched=await results();
  assert.notEqual(switched.session,saved.session);
  assert.equal(switched.within,undefined);
  assert.equal(opened.length,1,'do not jump to the old checkout while resolving the new target');
  await listeners.receive({type:'open',session:switched.session,sequence:switched.sequence,id:switched.items.find(item=>item.kind==='doc').id});
  assert.equal(opened.at(-1).file,path.join(other,'doc/kernel/locks.rst'));
  target.targetSnapshot=async()=>({target:{zephyrBase:other}});
  const versionFile=path.join(other,'VERSION');
  await fs.writeFile(versionFile,'VERSION_MAJOR=3\nVERSION_MINOR=7\nPATCHLEVEL=1\nVERSION_TWEAK=0');
  await listeners.save({uri:{scheme:'file',fsPath:versionFile}});
  assert.equal(queue.find(row=>row.type==='index').version,'3.7.1');
  assert.notEqual((await results()).session,switched.session);
  let image='a';
  const file=()=>path.join(source,image,'zephyr','.config');
  target.targetSnapshot=async()=>({setup:{cacheStatus:'current'},target:{generated:true,zephyrBase:other,
    buildDir:{scheme:'file',fsPath:path.join(source,image)},app:{fsPath:path.join(root,image)}}});
  await write('a/zephyr/.config','CONFIG_SERIAL=y\n');
  await write('b/zephyr/.config','\r\n# CONFIG_SERIAL is not set\r\nCONFIG_PASSWORD="keep private"\r\nCONFIG_LABEL="local label"\r\nCONFIG_SPEED=115200\r\n');
  await manual.open({...lookup,apiName:'CONFIG_SERIAL'});
  const first=await results();
  assert.equal(first.setting.value,'y');
  assert.equal(first.setting.line,1);
  const linkedFile=name=>path.join(alias,name,'zephyr','.config');
  await listeners.save({uri:{scheme:'file',fsPath:linkedFile('b')}});
  assert.equal(queue.length,0,'another image under the same junction is unrelated');
  await fs.writeFile(linkedFile('a'),'# CONFIG_SERIAL is not set\n');
  await listeners.save({uri:{scheme:'file',fsPath:linkedFile('a')}});
  assert.equal(queue.at(-1)?.type,'updating','a save via the active build alias must refresh without a watcher');
  const relinked=await results();
  assert.equal(relinked.session,first.session);
  assert.equal(relinked.setting.value,'n');
  await fs.writeFile(linkedFile('a'),'CONFIG_SERIAL=y\n');
  await listeners.save({uri:{scheme:'file',fsPath:linkedFile('a')}});
  const restoredImage=await results();
  assert.equal(restoredImage.setting.value,'y');
  const jump=data=>listeners.receive({type:'openSetting',session:data.session,sequence:data.sequence,file:'elsewhere',line:91});
  const previous=opened.length;
  image='b';
  await listeners.change();
  const second=await results();
  assert.equal(first.session,second.session,'switching images reuses the same documentation worker');
  assert.equal(second.setting.value,'n');
  assert.equal(second.setting.app,'b');
  assert.ok(!JSON.stringify(second).includes('keep private'));
  await jump(restoredImage);
  assert.equal(opened.length,previous,'old build cannot be opened');
  await jump(second);
  assert.equal(opened.at(-1).file,file());
  const {selection,viewColumn}=opened.at(-1).options;
  assert.equal(viewColumn,3);
  assert.equal(selection.start.line,1);
  assert.equal(selection.start.character,2);
  assert.equal(selection.end.character,15);
  await write('b/zephyr/.config','CONFIG_LOG=n\nCONFIG_UART=y\nCONFIG_SERIAL=y\n');
  await jump(second);
  assert.equal(opened.length,previous+1,'do not reveal a stale line during rebuild');
  assert.equal((await results()).setting.line,3);
  await write('b/zephyr/.config','CONFIG_LOG=y\n');
  listeners.save({uri:{scheme:'file',fsPath:file()}});
  assert.equal((await results()).setting.state,'absent');
  await listeners.receive({type:'search',query:'k_mutex_lock',kind:'doc',page:0});
  const docs=await results();
  const compare=async data=>{
    const id=data.items[0].id;
    queue.length=0;
    await listeners.receive({type:'compareSettings',id,session:data.session,sequence:data.sequence,names:['CONFIG_OTHER']});
    return queue.find(row=>row.type==='sectionSettings');
  };
  const missing=await compare(docs);
  assert.equal(missing.rows[1].value,'y');
  assert.equal(missing.rows[0].state,'absent');
  await write('b/zephyr/.config','CONFIG_LOG=n\nCONFIG_PASSWORD="keep private"\nCONFIG_LABEL="local label"\nCONFIG_SPEED=115200\n');
  listeners.save({uri:{scheme:'file',fsPath:file()}});
  const refreshed=await results();
  const checked=await compare(refreshed);
  assert.deepEqual(checked.rows.map(row=>row.state),['absent','found','set','hidden','found']);
  assert.equal(checked.rows[4].value,'115200');
  assert.doesNotMatch(JSON.stringify(checked),/keep private|local label|CONFIG_OTHER/);
  const count=opened.length;
  await listeners.receive({...checked,type:'openSetting',index:18});
  await listeners.receive({...missing,type:'openSetting',index:1});
  await listeners.receive({...checked,type:'openSetting',index:0,file:'another/.config'});
  assert.equal(opened.length,count);
  await listeners.receive({...checked,type:'openSetting',index:4,line:300});
  assert.equal(opened.at(-1).options.selection.start.line,3);
  await write('b/zephyr/.config','CONFIG_LOG=n\nCONFIG_SPEED=115200\n');
  await listeners.receive({...checked,type:'openSetting',index:4});
  assert.equal(opened.length,count+1);
  const updated=await results();
  assert.equal((await compare(updated)).rows[4].line,2);
  image='a';
  await listeners.change();
  const switchedApp=await results();
  assert.equal(switchedApp.session,updated.session);
  assert.equal((await compare(switchedApp)).rows[0].value,'y');
  assert.equal(await compare(updated),undefined);
  await listeners.receive({type:'search',query:'lock(a)',kind:'example',page:0});
  const sample=await results();
  assert.equal(sample.items.length,1);
  const code={session:sample.session,sequence:sample.sequence,id:sample.items[0].id,at:0};
  await listeners.receive({...code,type:'copyExample',index:0,text:'arbitrary'});
  assert.equal(copied.at(-1),'lock(a);');
  await listeners.receive({...code,type:'open',file:'other.md'});
  assert.ok(opened.at(-1).file.endsWith('locks.rst'));
  assert.equal(opened.at(-1).options.selection.start.character,4);
  queue.length=0;
  await listeners.receive({...code,type:'occurrence',inSection:true});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const expanded=queue.shift().item;
  assert.equal(expanded.inSection,true);
  assert.ok(expanded.preview.includes('A lock for'));
  assert.equal(expanded.line,sample.items[0].line);
  const copiedBefore=copied.length;
  await listeners.receive({...code,type:'copyExample',index:0});
  assert.equal(copied.length,copiedBefore,'old copy button cannot identify a different code block');
  await listeners.receive({...code,type:'copyExample',index:expanded.currentExample,inSection:true});
  assert.equal(copied.length,copiedBefore+1);
  await listeners.receive({type:'search',kind:'doc',within:'doc/kernel/timing.rst',query:'tick',page:0});
  const timing=await results(), firstTick=timing.items[0];
  assert.ok(firstTick.clipped && firstTick.expandable);
  const expandTick=async (at,inSection,windowId)=>{
    await listeners.receive({type:'occurrence',session:timing.session,sequence:timing.sequence,id:firstTick.id,at,inSection,windowId});
    for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
    return queue.shift().item;
  };
  const entire=await expandTick(0,true,firstTick.windowId);
  assert.ok(entire.inSection && entire.preview.endsWith('Last tick.\n'));
  assert.notEqual(entire.windowId,firstTick.windowId);
  assert.equal(entire.examples[0].code,'tick();');
  const inside=await expandTick(1,true,entire.windowId);
  assert.deepEqual(inside.exampleOffsets,[0]);
  assert.equal(inside.examples,undefined,'do not resend code or API lists');
  const finalTick=await expandTick(2,true,entire.windowId);
  assert.deepEqual(finalTick.exampleOffsets,[null]);
  const clip={type:'copyExample',session:timing.session,sequence:timing.sequence,id:firstTick.id,index:0,inSection:true};
  const beforeClip=copied.length;
  await listeners.receive({...clip,at:1});
  assert.equal(copied.length,beforeClip,'reject a stale hit after reusing its code');
  await listeners.receive({...clip,at:2});
  assert.equal(copied.at(-1),'tick();');
  queue.length=0;
  assert.equal(finalTick.windowId,entire.windowId);
  assert.ok(!finalTick.preview && !finalTick.markdown,'stepping sends only the new location');
  const reduced=await expandTick(2,false,entire.windowId);
  assert.ok(reduced.clipped && !reduced.inSection && reduced.preview.includes('Last tick.'));
  assert.equal(reduced.line,finalTick.line);
  await listeners.receive({type:'search',kind:'doc',within:'doc/kernel/blocks.md',query:'cpp',page:0});
  const blocks=await results(),article=blocks.items[0];
  const moveInArticle=async (at,windowId)=>{
    await listeners.receive({type:'occurrence',session:blocks.session,sequence:blocks.sequence,id:article.id,at,windowId});
    for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
    return queue.shift().item;
  };
  const literal=await moveInArticle(1,article.windowId);
  assert.notEqual(literal.windowId,article.windowId);
  assert.ok(literal.markdown && !literal.examples,'matching the fence shows the literal block');
  const visible=await moveInArticle(2,literal.windowId);
  assert.notEqual(visible.windowId,literal.windowId);
  assert.equal(visible.examples[0].code,'other();');
  assert.equal((await moveInArticle(0,article.windowId)).examples[0].code,'other();','resend to a lagging reader');
  const linkSearch={type:'search',query:'zvdoclink',kind:'doc',page:0};
  await listeners.receive({...linkSearch,subset:' nonexistentfile '});
  const none=await results();
  assert.equal(none.subset,'nonexistentfile');
  assert.ok(none.originalCount>0 && none.counts.doc===0);
  const edit={type:'resultPage',edit:true,session:none.session,sequence:none.sequence,at:0,filter:''};
  await listeners.receive({...edit,sequence:edit.sequence-1});
  await listeners.receive(edit);
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const restored=queue.shift();
  assert.equal(restored.edit,true);
  assert.equal(restored.sequence,edit.sequence);
  assert.equal(restored.total,none.originalCount,'edit a filter even after a save removed all its hits');
  await listeners.receive({...linkSearch,subset:'x'.repeat(121)});
  const links=await results(), entry=links.items[0];
  const resourceLink={type:'manualLink',session:links.session,sequence:links.sequence,id:entry.id,index:0,at:0,
    href:'https://example.org/forged'};
  assert.deepEqual(entry.markdown.images,[null]);
  assert.equal(entry.markdown.pictures,undefined,'no remote pictures');
  assert.equal(entry.markdown.links,undefined);
  await listeners.receive(resourceLink);
  await listeners.receive({...resourceLink,type:'manualImage'});
  assert.deepEqual(resources,['https://example.org/one']);
  assert.match(warnings.pop(),/cannot open/i);
  const picker={type:'resultPage',session:links.session,sequence:links.sequence,at:0,filter:'#1',anchor:0};
  for (const override of [{sequence:links.sequence-1},{session:links.session-1},{at:-1},{filter:42},{filter:'x'.repeat(121)},{}])
    await listeners.receive({...picker,...override});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const resultList=queue.shift();
  assert.equal(resultList.type,'resultPage');
  assert.equal(resultList.retained,0);
  assert.equal(resultList.anchor,0);
  assert.equal(resultList.rows.length,1);
  assert.equal(resultList.rows[0].title,entry.title);
  assert.equal(resultList.rows[0].preview,undefined);
  const requestMatches={...resourceLink,type:'matchPage'};
  await listeners.receive({...requestMatches,sequence:links.sequence-1});
  await listeners.receive({...requestMatches,session:links.session-1});
  await listeners.receive({...requestMatches,at:99});
  await listeners.receive({...requestMatches,at:1});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(queue.length,1);
  const found=queue.shift();
  assert.equal(found.type,'matchPage');
  assert.equal(found.id,entry.id);
  assert.equal(found.session,links.session);
  assert.equal(found.rows[1].match.toLowerCase(),'zvdoclink');
  assert.equal(found.item,undefined,'picker never ships rendered sections or links');
  const address='L'+found.rows[1].line+':'+(found.rows[1].column+1);
  await listeners.receive({...requestMatches,filter:1});
  await listeners.receive({...requestMatches,filter:'x'.repeat(121)});
  await listeners.receive({...requestMatches,filter:address});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(queue.length,1);
  const matchResult=queue.shift();
  assert.equal(matchResult.filter,address);
  assert.deepEqual(matchResult.rows,[found.rows[1]]);
  const walk={...resourceLink,type:'occurrence',filter:address,at:0};
  await listeners.receive({...walk,filter:[]});
  await listeners.receive({...walk,filter:'x'.repeat(121)});
  await listeners.receive({...walk,at:1});
  await listeners.receive(walk);
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(queue.length,1);
  const filteredLink=queue.shift().item;
  assert.equal(filteredLink.point.at,1,'webview filter positions do not replace absolute source positions');
  assert.deepEqual(filteredLink.narrow,{filter:address,at:0,total:1});
  await listeners.receive({...resourceLink,type:'occurrence',at:1});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const secondLink=queue.shift().item;
  assert.equal(secondLink.point.at,1);
  assert.deepEqual(secondLink.markdown.images,[null]);
  assert.equal(secondLink.markdown.links,undefined);
  assert.ok(entry.windowId && entry.windowId!==secondLink.windowId);
  await listeners.receive({...walk,windowId:secondLink.windowId});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const compact=queue.shift().item;
  assert.equal(compact.markdown,undefined);
  assert.equal(compact.preview,undefined);
  assert.deepEqual({...compact,preview:secondLink.preview,markdown:secondLink.markdown},filteredLink);
  await listeners.receive(resourceLink);
  await listeners.receive({...resourceLink,at:1,sequence:links.sequence-1});
  await listeners.receive({...resourceLink,at:1,session:links.session-1});
  assert.equal(warnings.length,0,'stale resource requests have no side effects');
  await listeners.receive({...resourceLink,at:1});
  assert.deepEqual(resources,['https://example.org/one','https://example.org/two']);
  await listeners.receive({...resourceLink,type:'occurrence',at:1,inSection:true,windowId:secondLink.windowId});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  const fullSection=queue.shift().item;
  assert.ok(fullSection.inSection && !fullSection.clipped);
  assert.equal(fullSection.line,secondLink.line);
  assert.deepEqual(fullSection.markdown.images,[null,null]);
  assert.deepEqual(fullSection.markdown.pictures,[1]);
  const photo={...resourceLink,type:'manualPicture',at:1,inSection:true,index:1,ticket:3,src:'../private.svg'};
  await listeners.receive({...photo,inSection:false});
  await listeners.receive({...photo,index:2});
  await listeners.receive({...photo,session:links.session-1});
  assert.equal(queue.length,0);
  await listeners.receive(photo);
  const picture=queue.shift();
  assert.equal(picture.ticket,3);
  assert.equal(picture.src,'data:image/png;base64,'+Buffer.from('local bytes').toString('base64'));
  await listeners.receive({...photo,index:0});
  assert.equal(queue.shift().src,undefined);
  await listeners.receive({...resourceLink,at:1});
  assert.equal(resources.length,2,'a stale excerpt link cannot open another resource');
  // The earlier excerpt still exists in the worker cache but is no
  // longer current in the host. A late request must get the full text.
  await listeners.receive({...resourceLink,type:'occurrence',at:1,inSection:false,windowId:secondLink.windowId});
  for (let i=0;i<100 && !queue.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(queue.shift().item,secondLink);
  api.workspace.isTrusted=false;
  await listeners.receive({...photo,inSection:false,index:0});
  assert.equal(queue.length,0);
  await listeners.receive({...resourceLink,at:1});
  assert.match(warnings.pop(),/trusted workspace/);
  assert.equal(resources.length,2);
  await listeners.change();
  const local=await results();
  assert.equal(local.counts.doc,0);
  await listeners.receive({type:'search',kind:'guide',query:'UML',page:0});
  const guide=await results();
  assert.ok(guide.counts.guide>0);
  assert.equal(guide.counts.api,0);
  assert.match(panel.webview.html,/img-src file: data:;/);
  const extension=path.resolve(__dirname,'../extension');
  assert.deepEqual(panel.options.localResourceRoots,[path.join(extension,'media'),path.join(extension,'guides/media')]);
  await listeners.receive({type:'search',kind:'guide',query:'',within:'GETTING_STARTED.en.md',page:0});
  const welcome=await results(),firstGuide=welcome.items[0];
  const imageUri=firstGuide.markdown.images[0];
  assert.equal(path.dirname(imageUri),path.join(extension,'guides/media'));
  const guideAction={session:welcome.session,sequence:welcome.sequence,id:firstGuide.id,index:0,at:0};
  await listeners.receive({...guideAction,type:'manualImage',src:'../wrong.png'});
  assert.deepEqual(resources.at(-1),{name:'vscode.open',uri:imageUri});
  await listeners.receive({...guideAction,type:'manualLink'});
  assert.deepEqual(resources.at(-1),{name:'markdown.showPreview',uri:path.join(extension,'GETTING_STARTED.md')});
  await listeners.receive({...guideAction,type:'manualImage',index:99});
  assert.match(warnings.pop(),/cannot open/i);
  assert.equal(resources.length,4);
  manual.dispose();
  assert.equal(listeners.change,undefined);
});

test('RST previews retain original offsets, raw directives and the exact code example',()=>{
  const index=new ManualIndex();
  const lines=['Device','======','','.. contents::','   :local:','','.. warning::','','   A **bus** is busy.',
    '','.. image:: unknown.png','   :alt: bus','   :align: center','   :width: 70%','','.. include:: other.rst','','.. code-block:: c','','   start(bus);','',
    'Literal::','','    **bus**','','\\*bus*'];
  index.add('doc','device.rst',lines.join('\r\n'));
  const entry=index.search({query:'bus',kind:'doc'}).items[0];
  const {tokens,images,links}=entry.markdown;
  assert.deepEqual([images,links],[['unknown.png'],[]]);
  assert.deepEqual(tokens.find(t=>t.tag==='img'),{tag:'img',index:0,alt:'bus',align:'center',width:'70%'});
  const visible=tokens.map(t=>t.text).join('');
  assert.match(visible,/warning\s+A bus is busy\./);
  assert.match(visible,/include:: other\.rst/);
  assert.ok(!visible.includes('image::'));
  const location=index.search({query:'unknown.png',kind:'doc'}).items[0];
  assert.equal(location.line,11);
  assert.equal(location.preview.slice(location.point.offset,location.point.offset+11),'unknown.png');
  assert.ok(visible.includes('**bus**') && visible.includes('\\*bus*'));
  assert.ok(!visible.includes('contents::'));
  assert.ok(tokens.some(t=>t.tag==='blockquote'));
  for (const {text,offset} of tokens) if (text) assert.equal(entry.preview.slice(offset,offset+text.length),text);
  assert.equal(entry.examples[0].code,'start(bus);');
  assert.equal(tokens.find(t=>t.tag==='pre' && !t.nesting).start,entry.examples[0].start);
  const directive=index.search({query:'code-block',kind:'doc'}).items[0];
  assert.ok(!directive.examples);
  assert.ok(directive.markdown.tokens.some(t=>t.text?.includes('code-block:: c')));
  const hidden=index.search({query:'contents',kind:'doc'}).items[0];
  assert.equal(hidden.line,4);
  assert.ok(hidden.snippet.includes('contents::'));
  assert.ok(entry.snippet.includes('warning A bus is busy.'));
  assert.equal(hidden.preview.slice(hidden.point.offset,hidden.point.offset+8),'contents');
});

test('RST notices keep same-line text, paragraphs, lists and code together at their source positions',()=>{
  const index=new ManualIndex(),file='doc/zms.rst';
  const source=['Storage','=======','','.. note:: Read the **CRC** first.',
    '   Then read the ``CRC`` again.','','   - Full read','   - Partial read','','   .. code-block:: c','',
    '      inspect(CRC);','','   Use this value::','','      **literal**','','Outside the block.',
    '','.. warning:: Do not overwrite CRC.','','.. admonition:: Custom title','','   More details.',
    '','.. hint::','','   A final hint.','', 'End.'].join('\n');
  index.add('doc',file,source);
  const first=index.search({kind:'doc',query:'CRC'}).items[0];
  const {tokens}=first.markdown;
  assert.deepEqual(tokens.filter(t=>t.notice).map(t=>t.notice),['note','warning','admonition','hint']);
  const end=tokens.findIndex(t=>t.tag==='blockquote' && t.nesting<0);
  const note=tokens.slice(0,end);
  assert.equal(note.filter(t=>t.tag==='li' && t.nesting>0).length,2);
  assert.equal(note.find(t=>t.tag==='pre' && !t.nesting).start,first.examples[0].start);
  assert.ok(note.some(t=>t.text?.includes('**literal**')));
  assert.ok(tokens[end+2].text.includes('Outside'));
  assert.ok(tokens.some(t=>t.text?.trim()==='Custom title'));
  for (const {text,offset} of tokens) if (text) assert.equal(source.slice(offset,offset+text.length),text);
  for (const [i,line] of [4,5,12,20].entries()) {
    const hit=index.occurrence(first,i);
    assert.equal(hit.line,line);
    assert.equal(hit.point.column,source.split('\n')[line-1].indexOf('CRC'));
  }
});

test('Zephyr thread diagrams following a list render while literal directives stay in code',()=>{
  const index=new ManualIndex();
  index.add('doc','doc/threads.rst',['States','======','','* Waiting','* Suspended','',
    '  .. image:: thread_states.svg','     :align: center','','.. figure:: /images/ready.png','   :width: 320px',
    '   :alt: Thread ready','','   A thread becomes ready.','','Example::','','   .. image:: sample.svg'].join('\n'));
  const item=index.search({kind:'doc',query:'States'}).items[0];
  assert.deepEqual(item.markdown.images,['thread_states.svg','/images/ready.png']);
  assert.deepEqual(item.markdown.tokens.filter(t=>t.tag==='img'),[
    {tag:'img',index:0,alt:'thread_states.svg',align:'center'},
    {tag:'img',index:1,alt:'Thread ready',width:'320px'}
  ]);
  assert.ok(item.markdown.tokens.some(t=>t.text?.includes('.. image:: sample.svg')));
});

test('indented scheduling illustrations and list prose preserve source locations and reject nested samples',()=>{
  const index=new ManualIndex(), file='doc/kernel/scheduling.rst';
  const text=['Scheduling','==========','','Some explanation.','','  .. image:: cooperative.svg','     :align: center',
    '','* Choose a queue','','  The :kconfig:option:\x60CONFIG_WAITQ_SIMPLE\x60 option','  selects a linked list.',
    '','  A second **paragraph**.','','* Example::','','  .. image:: sample.svg','','.. comment','','  .. image:: ignored.svg',
    '','.. code-block:: rst','','   .. image:: syntax.svg','','.. image:: timeslicing.svg'].join('\n');
  index.add('doc',file,text);
  const view=index.search({within:file,kind:'doc',query:'CONFIG_WAITQ_SIMPLE'}).items[0];
  assert.deepEqual(view.markdown.images,['cooperative.svg','timeslicing.svg']);
  assert.equal(view.point.offset,text.indexOf('CONFIG_WAITQ_SIMPLE'));
  const tokens=view.markdown.tokens;
  assert.ok(tokens.some(t=>t.tag==='code' && t.offset===view.point.offset));
  assert.ok(tokens.some(t=>t.text==='paragraph'));
  assert.equal(view.examples[0].code,'.. image:: syntax.svg');
  assert.equal(index.rstPictures.get(index.rows[0]).size,2);
  const large='Example::\n\n'+'   text\n'.repeat(600)+'   .. image:: hidden.svg\n';
  index.add('doc','doc/literal.rst',large);
  const clipped=index.search({within:'doc/literal.rst',kind:'doc',query:'hidden.svg'}).items[0];
  assert.ok(clipped.clipped);
  assert.deepEqual(clipped.markdown.images,[]);
});

test('RST references follow indexed headings across edits without guessing duplicate or external destinations',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'rst-chapters-'));
  const index=new ManualIndex();
  const target='doc/kernel/threads.rst';
  const pathToTarget=path.join(root,target);
  await fs.mkdir(path.dirname(pathToTarget),{recursive:true});
  t.after(async()=>{
    await fs.rm(pathToTarget,{force:true});
    await fs.rmdir(path.dirname(pathToTarget));
    await fs.rmdir(path.join(root,'doc'));
    await fs.rmdir(root);
  });
  index.add('doc','doc/kernel/queue.rst',['Queue','=====','','Read :ref:\x60states <Thread_States>\x60 and :ref:\x60alias\x60.',
    'See :doc:\x60threads\x60 and :doc:\x60start here </start>\x60.',
    'Skip :ref:\x60missing\x60, :doc:\x60https://other\x60, :doc:\x60../../other\x60 and :doc:\x60ambiguous\x60.',
    '','.. code-block:: rst','','    :ref:\x60alias\x60'].join('\n'));
  index.add('doc','doc/kernel/ambiguous.rst','A\n===');
  index.add('doc','doc/kernel/ambiguous.md','# Another');
  index.add('doc','doc/start.md','# Introduction');
  const heading='.. _thread_states:\n.. _alias:\n\nThread States\n=============\n';
  index.add('doc',target,'Threads\n=======\n\n'+heading);
  const read=()=>index.search({kind:'doc',query:'Queue'}).items[0];
  const links=entry=>entry.markdown.tokens.filter(t=>t.chapter).map(t=>t.chapter);
  const first=read();
  const [states,alias,threads,start]=links(first);
  assert.equal(links(first).length,4);
  assert.deepEqual(states,{file:target,title:'Thread States',index:1,line:7});
  assert.deepEqual(alias,states);
  assert.equal(threads.index,0);
  assert.equal(start.file,'doc/start.md');
  assert.match(first.snippet,/Read states and Thread States\. See Threads and start here\./);
  assert.deepEqual(first.markdown.links,[]);
  assert.deepEqual(first.markdown.images,[]);
  assert.equal(first.examples[0].code,':ref:\x60alias\x60');
  const toc=index.rstTargets;
  assert.equal(index.search({kind:'doc',query:'states'}).items.find(it=>it.title==='Queue').markdown,first.markdown);
  assert.equal(index.rstTargets,toc);
  await fs.writeFile(pathToTarget,'.. _other:\n\nNew\n===\n\n.. _thread_states:\n\nUpdated\n=======\n');
  assert.equal(await index.updateFile(root,target),true);
  assert.notEqual(index.rstTargets,toc);
  assert.deepEqual(links(read()).map(t=>t.title),['Updated','New','Introduction']);
  await fs.writeFile(pathToTarget,heading);
  assert.equal(await index.updateFile(root,target),true);
  assert.equal(links(read())[0].index,0);
  index.add('doc','doc/other.rst','.. _THREAD_STATES:\n\nCollision\n=========');
  assert.deepEqual(links(read()).map(t=>t.title),['Thread States','Thread States','Introduction']);
});

function exercise(markdown) {
  const check=(ok,msg)=>{if (!ok) throw Error(msg);};
  const send=data=>dispatchEvent(new MessageEvent('message',{data}));
  try {
    check(messages[0]?.type==='ready','ready');
    send({type:'query',query:'k_mutex_lock',kind:'all',page:0});
    send({type:'index',root:'/zephyr',version:'4.5.0-rc1',session:4});
    check(document.querySelector('.context').textContent==='Zephyr 4.5.0-rc1 · /zephyr','show the checkout version');
    const item={id:1,title:'k_mutex_lock',kind:'api',file:'include/zephyr/kernel.h',line:30,
      snippet:'<img src="x"> k_mutex_lock',preview:'int k_mutex_lock(void);'};
    const data={type:'results',sequence:1,query:'k_mutex_lock',kind:'all',session:4,page:0,items:[item],
      counts:{all:1,api:1,guide:0,doc:0},files:7,loading:false,start:0};
    send({...data,loading:true,items:[{...item,id:20,title:'temporary'}]});
    const field=document.querySelector('input');
    field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
    check(!messages.some(message=>message.type==='open'),'never open a provisional top result on Enter');
    send(data);
    check(messages.at(-1).type==='open' && messages.at(-1).id===1,'wait for indexed API before jumping');
    if (innerWidth>=820) check(document.querySelector('.preview-title').textContent==='k_mutex_lock','refresh provisional preview');
    document.querySelector('summary').click();
    check(document.querySelector('details').open && !document.querySelector('img'),'safe inline preview');
    send({...data,session:3,items:[]});
    document.querySelector('.preview button').click();
    check(messages.at(-1).type==='open' && messages.at(-1).id===1,'open by result ID');
    document.querySelectorAll('nav button')[2].click();
    check(messages.at(-1).type==='search' && messages.at(-1).kind==='api','change scope');
    send(data);
    check(!document.querySelector('details'),'ignore response for old scope');
    send({...data,kind:'api'});
    document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
    check(messages.at(-1).type==='open','Enter opens top result');
    const input=document.querySelector('input');
    input.value='second';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
    check(messages.at(-1).type==='search' && messages.at(-1).query==='second','flush pending input');
    send({...data,query:'second',sequence:2,kind:'api',loading:true});
    check(messages.at(-1).type==='search','wait for a stable first match');
    send({...data,query:'second',sequence:2,kind:'api',items:[{...item,id:2}]});
    check(messages.at(-1).type==='open' && messages.at(-1).id===2,'queued Enter opens correct hit');
    send({...data,query:'second',sequence:2,kind:'api'});
    check(messages.filter(m=>m.type==='open').length===4,'do not open twice');
    const wide=innerWidth>=820;
    const doc={id:8,kind:'doc',title:'Using a mutex',file:'doc/mutexes.rst',line:77,match:'mutex',
      preview:'A mutex. Another mutex.\nUse k_mutex_lock and <bad_tag>.\n'+'x\n'.repeat(120),
      references:['k_mutex_lock'],snippet:'See k_mutex_lock'};
    const list={...data,items:[item,doc],counts:{all:2,doc:1,api:1,guide:0},sequence:4,query:'mutex'};
    send({type:'query',query:'mutex',kind:'all',page:0});
    send(list);
    check(!!document.querySelector('aside .preview')===wide,'auto preview only on wide screens');
    const key=(node,key,extra)=>node.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
    key(input,'ArrowDown');
    key(document.activeElement,'ArrowDown');
    const current=()=>document.querySelector('details[open] strong')?.textContent;
    check(current()==='Using a mutex','arrow keys preview the next hit');
    check(document.querySelectorAll('.preview').length===1 && document.querySelectorAll('.preview pre mark').length===2,
      'one preview with highlighted matches');
    check(!document.querySelector('bad_tag'),'reference text stays inert');
    check(!!document.querySelector('details .preview')!==wide,'narrow window uses the selected row');
    const reader=document.querySelector('aside');
    if (wide) {
      check(reader.getBoundingClientRect().left>=document.querySelector('.matches').getBoundingClientRect().right-1,
        'preview sits beside results');
      reader.scrollTop=88;
    }
    document.querySelector('.api-reference').click();
    check(input.value==='k_mutex_lock' && messages.at(-1).kind==='api','follow a documented reference');
    send({...data,kind:'api',sequence:5});
    check(current()==='k_mutex_lock','show the referenced API directly');
    key(window,'ArrowLeft',{altKey:true});
    check(input.value==='mutex' && messages.at(-1).kind==='all','back restores the query and category');
    send({...list,sequence:6});
    check(current()==='Using a mutex' && (!wide || reader.scrollTop===88),'back restores selection and reading position');
    document.querySelector('.api-reference').click();
    send({...data,kind:'api',sequence:7});
    document.querySelector('.bar button').click();
    send({...list,sequence:8});
    check(current()==='Using a mutex','mouse back returns to the article');
    key(window,'ArrowRight',{altKey:true});
    check(input.value==='k_mutex_lock' && messages.at(-1).kind==='api','forward restores the link');
    send({...data,kind:'api',sequence:9});
    check(current()==='k_mutex_lock','forward restores the exact API');
    const [back,forward]=document.querySelectorAll('.bar button');
    back.click();
    send({...list,sequence:10});
    check(!forward.disabled && current()==='Using a mutex','back after forward');
    send({type:'query',query:'from_studio',kind:'all',page:0});
    send({...data,query:'from_studio',sequence:11});
    check(forward.disabled,'a fresh external lookup clears the forward stack');
    back.click();
    send({...list,sequence:12});
    check(current()==='Using a mutex','a lookup from the active editor preserves the previous selection');
    forward.click();
    send({...data,query:'from_studio',sequence:13});
    check(input.value==='from_studio','mouse forward returns to the external lookup');
    input.value='k';
    input.dispatchEvent(new Event('input'));
    send({...data,query:'k',sequence:14});
    input.value='k_';
    input.dispatchEvent(new Event('input'));
    key(window,'ArrowLeft',{altKey:true});
    check(input.value==='from_studio','continuous typing does not add an entry for each keystroke');
    send({...data,query:'from_studio',sequence:15});
    check(document.documentElement.scrollWidth<=innerWidth,'no horizontal overflow');
    const signature='int k_mutex_lock(struct k_mutex *mutex);';
    const formatted={...item,declaration:signature.length,references:['K_FOREVER'],
      preview:[signature,'','Lock @a mutex.','@param[in,out] mutex Address of the','    mutex object.',
        '@retval 0 Success.','@retval -EBUSY Try K_FOREVER.','@warning <bad_tag>'].join('\n')};
    const showApi=(entry,sequence)=>{
      send({type:'query',query:'k_mutex_lock',kind:'all',page:0});
      send({...data,sequence,items:[entry]});
      if (!document.querySelector('.preview')) document.querySelector('summary').click();
    };
    showApi(formatted,9);
    check(document.querySelector('.declaration')?.textContent===signature,'readable declaration');
    const fields=document.querySelectorAll('dl.api-fields');
    check(fields.length===2 && fields[0].querySelector('dd').textContent==='Address of the mutex object.' &&
      fields[0].querySelector('.direction').textContent==='in,out','parameter direction and continuation');
    check(fields[1].querySelectorAll('dt').length===2 && fields[1].querySelector('button').textContent==='K_FOREVER',
      'return codes keep links');
    check(document.querySelector('.section-warning') && !document.querySelector('bad_tag'),'warning is text only');
    check(document.documentElement.scrollWidth<=innerWidth,'API tables fit the split');
    showApi({...formatted,backlinks:2},10);
    document.querySelector('.find-backlinks').click();
    check(messages.at(-1).kind==='backlink' && input.value==='k_mutex_lock','find APIs referencing this declaration');
    send({...data,kind:'backlink',counts:{...data.counts,backlink:1},items:[{...formatted,
      title:'unlock',snippet:'@see k_mutex_lock',match:'k_mutex_lock',linkRef:{name:'k_mutex_lock',column:8}}]});
    check(document.querySelector('.return-reason mark')?.textContent==='k_mutex_lock','highlight the referenced identifier');
    document.querySelector('.bar button').click();
    check(messages.at(-1).kind==='all','return from the backlink list');
    const configured={...formatted,dependencies:[{name:'CONFIG_CUSTOM_LONG_OPTION_FOR_THIN_PANELS',line:83,column:5}],
      preview:formatted.preview+'\n@kconfig_dep{CONFIG_CUSTOM_LONG_OPTION_FOR_THIN_PANELS}'};
    showApi(configured,10);
    check(document.querySelector('.declaration') && document.documentElement.scrollWidth<=innerWidth,
      'dependency annotations keep the structured preview and fit the reader');
    document.querySelector('.dependency-line').click();
    const option=configured.dependencies[0].name;
    check(messages.at(-1).annotation==='dependency' && messages.at(-1).name===option,'jump to dependency declaration');
    document.querySelector('.api-dependency').click();
    check(messages.at(-1).kind==='dependency' && input.value===option,'lookup APIs with the same dependency');
    send({...data,query:option,kind:'dependency',counts:{...data.counts,dependency:1},items:[configured]});
    check(document.querySelector('strong.api-dependency')?.textContent===option,'current dependency is distinct');
    document.querySelector('.bar button').click();
    check(messages.at(-1).query==='k_mutex_lock','return to the API after dependency lookup');
    showApi(formatted,11);
    const tagged={...formatted,isr:{line:27,column:3,marker:'@isr_ok'},
      preview:formatted.preview+'\n@isr_ok\n@note Use K_NO_WAIT in an ISR.'};
    send({...data,counts:{...data.counts,isr:1},items:[tagged]});
    const isr=Array.from(document.querySelectorAll('nav button')).find(tab=>tab.textContent==='中断标注 1');
    check(isr && !isr.hidden,'ISR filter for tagged results');
    isr.click();
    check(messages.at(-1).kind==='isr' && messages.at(-1).query===data.query,'scope ISR results to search');
    send({...data,kind:'isr',counts:{...data.counts,isr:1},items:[tagged]});
    if (!document.querySelector('.preview')) document.querySelector('summary').click();
    check(document.querySelector('.isr-condition')?.textContent.includes('K_NO_WAIT') &&
      document.querySelectorAll('dl.api-fields').length===2,'ISR condition shown with structured fields');
    document.querySelector('.isr-tag').click();
    check(messages.at(-1).annotation==='isr' && messages.at(-1).type==='open','open the ISR tag explicitly');
    check(document.documentElement.scrollWidth<=innerWidth,'ISR header fits the split');
    showApi({...formatted,signatureTypes:['k_mutex','k_timeout_t']},10);
    document.querySelector('.signature-types button').click();
    check(messages.at(-1).kind==='type' && messages.at(-1).query==='k_mutex','follow type from prototype');
    send({...data,query:'k_mutex',kind:'type',counts:{...data.counts,type:1},
      items:[{...formatted,match:'k_mutex',signatureTypes:['k_mutex','k_timeout_t'],typeRef:{name:'k_mutex',column:3},line:21}]});
    check(!document.querySelector('summary strong mark'),'type search does not mark a prefix inside a function name');
    check(document.querySelector('.signature-types button')?.textContent==='k_timeout_t' &&
      document.querySelector('.source .address').textContent.endsWith('L21:4'),'show precise type location and other types');
    document.querySelector('.bar button').click();
    check(messages.at(-1).query==='k_mutex_lock','return to original prototype');
    showApi({...formatted,errorCodes:['-EBUSY']},10);
    document.querySelector('.find-error').click();
    check(messages.at(-1).kind==='error' && messages.at(-1).query==='-EBUSY','follow an exact return code');
    send({...data,query:'-EBUSY',kind:'error',counts:{...data.counts,error:1},
      items:[{...formatted,snippet:'-EBUSY Try K_FOREVER.',error:{code:'-EBUSY'},line:22}]});
    check(document.querySelector('.return-reason').textContent==='-EBUSY Try K_FOREVER.','return reason precedes signature');
    document.querySelector('.bar button').click();
    check(messages.at(-1).query==='k_mutex_lock','return to API after inspecting error');
    showApi({...formatted,preview:formatted.preview+'\n@code\n@param fake\n@endcode'},10);
    check(!document.querySelector('dl') && document.querySelector('.preview pre').textContent.includes('@param fake'),
      'do not turn an example into parameter documentation');
    showApi({...formatted,clipped:true},11);
    check(!document.querySelector('dl') && document.querySelector('.preview').textContent.includes('仅显示匹配片段'),
      'truncation stays explicit');
    const sheet={...item,preview:'CONFIG_SERIAL CONFIG_LOG',settings:['CONFIG_SERIAL','CONFIG_LOG','CONFIG_UNKNOWN']};
    showApi(sheet,16);
    const toggle=()=>document.querySelector('.section-settings > button');
    check(toggle() && messages.at(-1).type!=='compareSettings','comparison stays lazy');
    toggle().click();
    check(messages.at(-1).type==='compareSettings' && messages.at(-1).id===item.id,'compare by page ID');
    const values={type:'sectionSettings',session:4,sequence:16,id:item.id,app:'hello',board:'test',rows:[
      {name:'CONFIG_SERIAL',state:'found',value:'y',line:5},
      {name:'CONFIG_LOG',state:'found',value:'n',line:6},
      {name:'CONFIG_UNKNOWN',state:'absent'}]};
    send({...values,sequence:15});
    check(!document.querySelector('.setting-entry'),'old response ignored');
    send(values);
    const entries=document.querySelectorAll('.setting-entry');
    check(entries.length===3 && entries[0].textContent.includes('已启用') && entries[1].textContent.includes('已关闭')
      && entries[2].textContent.includes('未记录'),'setting states');
    check(entries[2].querySelectorAll('button').length===1,'no location for absent keys');
    entries[1].lastChild.click();
    check(messages.at(-1).type==='openSetting' && messages.at(-1).index===1,'open trusted location');
    entries[0].firstChild.click();
    check(input.value==='CONFIG_SERIAL' && messages.at(-1).kind==='all','name looks up setting');
    send({...data,query:'CONFIG_SERIAL',sequence:17});
    back.click();
    send({...data,sequence:18,items:[sheet]});
    check(toggle().getAttribute('aria-expanded')==='true' && messages.at(-1).type==='compareSettings',
      'history restores comparison without caching values');
    send({...values,sequence:18,rows:[{name:'CONFIG_'+'LONG_'.repeat(20),state:'found',value:'0xFF',line:50000}]});
    check(document.documentElement.scrollWidth<=innerWidth,'long setting fits');
    key(document.querySelector('.setting-entry button'),'Escape');
    check(document.activeElement===toggle(),'Escape returns to the disclosure');
    send({...values,sequence:18});
    check(document.querySelector('.setting-list').hidden && !document.querySelector('.setting-entry'),'closing drops stale values');
    const symbol='CONFIG_SERIAL';
    showApi({...item,preview:'See CONFIG_SERIAL.',references:[symbol]},20);
    document.querySelector('.api-reference').click();
    check(messages.at(-1).kind==='all' && field.value===symbol,'configuration links search all categories');
    const hit={...data,query:symbol,sequence:21,items:[],counts:{all:0,api:0,doc:0,guide:0},
      setting:{name:symbol,state:'found',value:'n',line:7,app:'hello_world',board:'mps2/an386'}};
    send({...hit,loading:true});
    const setting=document.querySelector('.manual-setting');
    check(!setting.hidden && setting.textContent.includes('已关闭'),'show explicit n even while indexing');
    send(hit);
    send({...hit,items:[doc],counts:list.counts});
    if (!wide) {
      document.querySelector('summary').click();
      check(setting.getBoundingClientRect().top>=document.querySelector('header').getBoundingClientRect().bottom,
        'first narrow preview keeps the build value visible');
    }
    const button=setting.querySelector('button');
    button.click();
    check(messages.at(-1).type==='openSetting' && messages.at(-1).sequence===21,'open generated line');
    const previous=messages.length;
    send({...hit,setting:{name:symbol,state:'absent'}});
    button.click();
    check(messages.length===previous && !setting.querySelector('button') && setting.textContent.includes('未记录'),
      'missing symbol is distinct from disabled, stale action ignored');
    send({...hit,setting:{name:symbol,state:'found',value:'<bad_tag>'+'X'.repeat(172),line:1}});
    check(!document.querySelector('bad_tag') && document.documentElement.scrollWidth<=innerWidth,'long literal is inert and wraps');
    send({...hit,setting:{name:symbol,state:'hidden',line:8}});
    check(setting.textContent.includes('值已隐藏') && !setting.textContent.includes('bad_tag'),'no previous value');
    send({type:'updating',session:4});
    check(setting.hidden && !setting.childElementCount,'drop settings on target refresh');
    const sample={...doc,match:'k_mutex_lock',preview:'Read\n::\n    <b>k_mutex_lock();',examples:[
      {code:'<b>k_mutex_lock();',language:'c',active:3,start:5,end:30}],point:{offset:16,total:1,at:0,column:3}};
    send({type:'query',query:data.query,kind:'all',page:0});
    send({...data,sequence:24,items:[sample]});
    if (!wide) document.querySelector('summary').click();
    const copy=document.querySelector('.example-tools button');
    check(copy && document.querySelector('.manual-example .current-hit')?.textContent==='k_mutex_lock' &&
      !document.querySelector('.manual-example b'),'inert code with exact occurrence');
    copy.click();
    check(messages.at(-1).type==='copyExample' && messages.at(-1).index===0 && !messages.at(-1).text,'copy by index only');
    const copied={...messages.at(-1),type:'exampleCopied'};
    send({...copied,ok:false});
    check(copy.textContent.includes('重试'),'feedback in place');
    copy.click();
    send({...copied,ok:true});
    check(copy.textContent==='已复制','copy after retry');
    const raw=':c:func:\x60k_mutex_lock\x60 then k_mutex_lock';
    const repeated={...doc,match:'k_mutex_lock',preview:raw,point:{firstLine:7,offset:9,at:0,total:2,column:9},line:7};
    const chapter={...data,sequence:25,items:[repeated]};
    send({type:'query',query:chapter.query,kind:chapter.kind,page:0});
    send(chapter);
    if (!wide) document.querySelector('summary').click();
    const nav=()=>document.querySelector('.match-walk');
    const marked=()=>document.querySelector('.current-hit');
    check(nav().firstChild.disabled && marked().textContent==='k_mutex_lock','active match in RST role');
    check(marked().parentElement.textContent==='k_mutex_lock then k_mutex_lock','clean RST');
    const picker=document.querySelector('.match-dialog');
    const pickMatches=()=>document.querySelector('.match-list-toggle').click();
    pickMatches();
    check(picker.open && messages.at(-1).type==='matchPage','request match list on demand');
    check(key(picker,'F3') && messages.at(-1).type==='matchPage','leave F3 to the match dialog');
    const matchPage={...messages.at(-1),start:0,total:2,exampleCount:1,rows:[
      {at:0,line:7,column:9,before:'<img>',match:'k_mutex_lock',after:' then'},
      {at:1,line:7,column:28,before:'then ',match:'k_mutex_lock',after:''}
    ]};
    send({...matchPage,sequence:24});
    check(!picker.querySelector('mark'),'ignore outdated matches');
    send(matchPage);
    check(!picker.querySelector('img') && picker.querySelectorAll('mark').length===2,'render matches as text');
    check(document.activeElement.textContent.includes('L7:10'),'first match focused');
    key(document.activeElement,'ArrowDown');
    check(document.activeElement.textContent.includes('L7:29'),'distinguish columns');
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
    const countBeforePicker=messages.length;
    pickMatches();
    check(messages.length===countBeforePicker,'reopening the same list avoids a worker request');
    const lineSearch=picker.querySelector('.match-filter');
    lineSearch.focus();
    const scopes=picker.querySelector('.match-scopes');
    const [codeOnly,outsideOnly]=scopes.children;
    check(!scopes.hidden && codeOnly.textContent.includes('1'),'offer scopes only for mixed sections');
    lineSearch.value='L7 then';
    lineSearch.dispatchEvent(new Event('input'));
    codeOnly.click();
    check(messages.at(-1).filter==='@example L7 then' && codeOnly.getAttribute('aria-pressed')==='true','scope on current filter');
    send({...matchPage,...messages.at(-1),filter:'@example L7 then',total:0,scopeCounts:{example:0,outside:1},rows:[]});
    check(!codeOnly.disabled && codeOnly.textContent.endsWith('0') && outsideOnly.textContent.endsWith('1'),
      'an empty selected scope can be cleared or changed');
    const previewCount=messages.length;
    const peekButton=()=>picker.querySelector('.match-peek');
    const stale=peekButton();
    check(stale.textContent.includes('#1'),'empty filters still expose the current match');
    stale.click();
    check(!lineSearch.value && document.activeElement.matches('[aria-current]') && peekButton().title.includes('Esc'),
      'temporarily reveal the hidden match from the cached section');
    stale.click();
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
    check(picker.open && lineSearch.value==='@example L7 then' && messages.length===previewCount &&
      document.activeElement===lineSearch && !picker.querySelector('mark'),'cancel restores the empty draft without a worker request');
    outsideOnly.click();
    check(messages.at(-1).filter==='@outside L7 then' && codeOnly.getAttribute('aria-pressed')==='false','switch scopes');
    send({...matchPage,...messages.at(-1),filter:'@outside L7 then',total:1,scopeCounts:{example:0,outside:1},rows:[matchPage.rows[1]]});
    check(codeOnly.disabled && !outsideOnly.disabled,'avoid offering a switch to an empty scope');
    outsideOnly.click();
    check(messages.at(-1).filter==='L7 then' && document.activeElement===lineSearch,'clear scope and retain all words');
    const lineButton=picker.querySelector('.match-current-line');
    check(lineButton.textContent==='L7' && lineSearch.title.includes('L7:5-18'),'active source line and range syntax');
    lineSearch.value='then';
    lineSearch.dispatchEvent(new Event('input'));
    lineButton.click();
    check(messages.at(-1).filter==='L7 then' && lineButton.getAttribute('aria-pressed')==='true','scope to reading line');
    lineButton.click();
    check(messages.at(-1).filter==='then' && lineButton.getAttribute('aria-pressed')==='false','retain other terms');
    lineSearch.value='L7-8 then';
    lineSearch.dispatchEvent(new Event('input'));
    key(lineSearch,'ArrowDown');
    check(messages.at(-1).filter==='L7-8 then','request range with text');
    picker.querySelector('.filter-terms button').click();
    check(messages.at(-1).filter==='then' && document.activeElement===lineSearch,'remove only the range and keep editing');
    lineSearch.value='L7:29';
    lineSearch.dispatchEvent(new Event('input'));
    key(lineSearch,'Enter');
    check(messages.at(-1).filter==='L7:29','early Enter requests latest filter');
    send(matchPage);
    check(picker.open && !picker.querySelector('mark'),'old filter cannot take focus or jump');
    send({...matchPage,anchor:1,rows:[matchPage.rows[1]],total:1,filter:'L7:29'});
    check(picker.open,'ignore a stale origin in the section');
    send({...matchPage,anchor:0,rows:[matchPage.rows[1]],total:1,filter:'L7:29'});
    check(!picker.open && messages.at(-1).type==='occurrence' && messages.at(-1).at===1,'direct jump to chosen match');
    send({type:'occurrence',sequence:25,session:4,item:{...repeated,point:{...repeated.point,at:1,column:28,offset:28}}});
    pickMatches();
    check(!lineSearch.value,'filter is local to one visit');
    send(matchPage);
    check(picker.querySelector('[aria-current=true]').textContent.includes('L7:29'),'current mark follows jump');
    picker.querySelector('.match-rows button').click();
    send({type:'occurrence',sequence:25,session:4,item:repeated});
    nav().lastChild.focus();
    nav().lastChild.click();
    check(messages.at(-1).type==='occurrence' && messages.at(-1).at===1,'request next excerpt');
    const moved={type:'occurrence',sequence:25,session:4,
      item:{...repeated,point:{...repeated.point,at:1,column:28,offset:28}}};
    send({...moved,sequence:24});
    check(nav().children[1].textContent==='1 / 2','ignore stale position');
    send(moved);
    check(nav().lastChild.disabled && nav().children[1].textContent==='2 / 2' &&
      marked().previousSibling.textContent.includes('then'),'next occurrence highlighted');
    check(document.activeElement===nav().children[1],'boundary focus on locate');
    pickMatches();
    lineSearch.value='L7:29';
    lineSearch.dispatchEvent(new Event('input'));
    key(lineSearch,'ArrowDown');
    const oneMatch={...matchPage,anchor:1,retained:0,rows:[matchPage.rows[1]],total:1,filter:'L7:29'};
    send(oneMatch);
    picker.querySelector('.apply-subset').click();
    check(!picker.open && messages.at(-1).filter==='L7:29' && messages.at(-1).at===0,'stay in section filter');
    check(key(nav().children[1],'F3') && messages.at(-1).filter==='L7:29','do not jump across a pending filter');
    send({...moved,item:repeated});
    check(nav().children[1].textContent==='2 / 2','unfiltered reply cannot overwrite a pending filtered move');
    send({...moved,item:{...moved.item,narrow:{filter:'L7:29',at:0,total:1}}});
    check(nav().children[1].textContent==='1 / 1' && nav().firstChild.disabled && nav().lastChild.disabled,
      'filtered arrows are bounded by the matching lines');
    const oneBefore=messages.length;
    check(!key(nav().children[1],'F3') && messages.length===oneBefore,'single match is revealed without reloading');
    document.querySelector('.preview-tools > button').click();
    check(messages.at(-1).type==='open' && messages.at(-1).at===1,'open the original column in a filtered walk');
    pickMatches();
    check(lineSearch.value==='L7:29' && picker.querySelector('[aria-current]'),'reopen the active filter');
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
    document.querySelector('.clear-section').click();
    check(messages.at(-1).at===1 && !messages.at(-1).filter,'clearing keeps the absolute source position');
    send(moved);
    check(!document.querySelector('.clear-section') && nav().children[1].textContent==='2 / 2','restore section count');
    document.querySelector('.preview-tools > button').click();
    check(messages.at(-1).type==='open' && messages.at(-1).at===1,'reveal selected source column');
    key(nav().children[1],'Home');
    check(messages.at(-1).type==='occurrence' && messages.at(-1).at===0,'keyboard moves to first');
    send({...moved,item:repeated});
    check(nav().firstChild.disabled && document.documentElement.scrollWidth<=innerWidth,'back to first match');
    key(nav().children[1],'End');
    send(moved);
    document.querySelectorAll('nav button')[2].click();
    send({...data,sequence:26,kind:'api'});
    key(window,'ArrowLeft',{altKey:true});
    send({...chapter,sequence:27,items:[repeated]});
    check(messages.at(-1).type==='occurrence' && messages.at(-1).at===1,'restore the same occurrence on back');
    send({...moved,sequence:27});
    check(nav().children[1].textContent==='2 / 2','returned to the chosen hit');
    const entry={...doc,outline:{index:20,total:21,depth:2},parents:[
      {title:'Kernel',line:1,index:0},{title:'Synchronization and related topics '.repeat(4),line:30,index:15}
    ]};
    const initial={...list,items:[entry],sequence:28};
    send({type:'query',query:'mutex',kind:'all',page:0});
    send(initial);
    if (!wide) document.querySelector('summary').click();
    const parents=[...document.querySelectorAll('.chapter-parents button')];
    const pathLabel=entry.parents.map(parent=>parent.title).join(' › ');
    const summaryPath=document.querySelector('.hit summary .section-path');
    check(summaryPath?.title===pathLabel && summaryPath.textContent===pathLabel &&
      summaryPath.lastChild.getBoundingClientRect().width>0,'keep the nearest parent and full summary path');
    check(parents.length===2 && parents[1].title.endsWith('L30') && document.documentElement.scrollWidth<=innerWidth,
      'nested sections have a compact source path');
    parents[1].click();
    check(messages.at(-1).page===0 && messages.at(-1).within===entry.file && !input.value,'open parent in the unfiltered outline');
    send({...list,kind:'doc',query:'',within:entry.file,page:0,start:0,sequence:29,
      counts:{all:21,doc:21},items:Array.from({length:20},(_,i)=>({...doc,title:'Parent '+i,id:900+i,line:i+1}))});
    check(current()==='Parent 15' && document.activeElement.matches('summary'),'focus the exact parent');
    key(window,'ArrowLeft',{altKey:true});
    send(initial);
    check(current()===entry.title && input.value==='mutex','back restores the original result');
    document.querySelector('.browse-file').click();
    const within=entry.file;
    check(messages.at(-1).within===within && messages.at(-1).page===1 && !input.value,'open contents at chapter');
    const local={...data,within,kind:'doc',page:1,query:'',start:20,sequence:29,counts:{all:21,doc:21,api:0,guide:0},
      items:[{...entry,title:'Last section',match:'',line:76}]};
    send({...local,within:'other.rst'});
    check(!document.querySelector('details'),'discard late file');
    send(local);
    const outline=document.querySelector('.outline');
    check(current()==='Last section' && !outline.hidden && outline.textContent.includes('mutexes.rst') &&
      document.querySelector('summary').dataset.level==='2' && !document.querySelector('.browse-file'),'outline selected');
    check(document.querySelector('nav').hidden && document.documentElement.scrollWidth<=innerWidth,'compact outline');
    key(input,'ArrowDown');
    key(document.activeElement,'ArrowUp');
    check(messages.at(-1).page===0 && messages.at(-1).within===within,'keyboard crosses page');
    const initialPage={...local,page:0,start:0,sequence:30,
      items:Array.from({length:20},(_,i)=>({...entry,title:'Topic '+i,line:i+1,id:100+i}))};
    send(initialPage);
    check(current()==='Topic 19' && document.activeElement.matches('summary'),'previous page ends at preceding item');
    key(document.activeElement,'ArrowDown');
    send({...local,sequence:31});
    check(current()==='Last section' && document.activeElement.matches('summary'),'next page starts at following item');
    const walk=document.querySelector('.result-walk');
    const [prevItem,locateItem,nextItem]=walk.children;
    check(nextItem.disabled && locateItem.textContent==='章节 21 / 21','outline position spans pages');
    const resultToggle=walk.querySelector('.result-list-toggle');
    resultToggle.click();
    const listRequest=messages.at(-1);
    check(listRequest.type==='resultPage' && listRequest.at===20 && document.activeElement===lineSearch,'start at the current result');
    send({...listRequest,total:21,start:12,rows:Array.from({length:9},(_,i)=>({
      title:'<img>',file:'guide.md',line:1,at:12+i,sectionPath:pathLabel+' › <img>'}))});
    check(!picker.querySelector('img') && picker.querySelector('[aria-current=true]'),'result titles are plain text');
    const pickerPath=picker.querySelector('.result-location .section-path');
    check(pickerPath.title===pathLabel+' › <img>' && lineSearch.placeholder.includes('上级章节') &&
      picker.scrollWidth<=picker.clientWidth,'compact plain-text paths in result picker');
    const scrub=picker.querySelector('.match-seek');
    const requestsBeforeDrag=messages.length;
    scrub.value='1';
    scrub.dispatchEvent(new Event('input'));
    check(messages.length===requestsBeforeDrag && scrub.getAttribute('aria-valuetext')==='1–12 / 21','preview only while dragging');
    scrub.dispatchEvent(new Event('change'));
    check(messages.at(-1).at===0 && messages.at(-1).anchor===20,'load just the destination page');
    const pickerFirst={...messages.at(-1),total:21,start:0,rows:initialPage.items.slice(0,12).map((row,at)=>({...row,at}))};
    send(pickerFirst);
    check(document.activeElement.matches('.match-seek') && picker.querySelector('.match-return'),'continue seeking with the keyboard');
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
    resultToggle.click();
    check(!lineSearch.value && picker.querySelector('[aria-current]') && messages.length===requestsBeforeDrag+1,
      'reopening the result list reuses the reading page even after visiting another page');
    const again=picker.querySelector('.match-seek');
    again.value='1';
    again.dispatchEvent(new Event('change'));
    check(picker.querySelector('.match-rows').children.length===12 && messages.length===requestsBeforeDrag+1,
      'revisiting the other page stays local');
    picker.querySelector('.match-return').click();
    check(document.activeElement.matches('[aria-current]') && messages.length===requestsBeforeDrag+1,'return to cached reading position');
    key(document.activeElement,'PageUp');
    check(document.activeElement===picker.querySelector('.match-rows').children[8],'keep row offset');
    key(document.activeElement,'End');
    key(document.activeElement,'ArrowDown');
    check(document.activeElement===picker.querySelector('.match-rows').firstElementChild && picker.querySelector('[aria-current]'),'move across page');
    key(document.activeElement,'ArrowUp');
    key(document.activeElement,'PageDown');
    check(document.activeElement.matches('[aria-current]') && messages.length===requestsBeforeDrag+1,'clamp partial last page and avoid duplicate requests');
    for (let n=0;n<8;n++) {
      lineSearch.value='topic '+n;
      lineSearch.dispatchEvent(new Event('input'));
      key(lineSearch,'ArrowDown');
      send({...messages.at(-1),start:0,total:1,rows:[pickerFirst.rows[n]]});
      if (n===0) {
        const before=messages.length;
        check(peekButton().textContent.includes('#21'),'hidden reading rank is independent of the filter');
        peekButton().click();
        check(!lineSearch.value && document.activeElement.matches('[aria-current]'),'reveal the result on the original page');
        peekButton().click();
        check(lineSearch.value==='topic 0' && messages.length===before &&
          picker.querySelector('.result-location strong').textContent==='Topic 0','return to the same draft from the cache');
      }
    }
    lineSearch.value='';
    lineSearch.dispatchEvent(new Event('input'));
    key(lineSearch,'ArrowDown');
    check(messages.length===requestsBeforeDrag+10 && messages.at(-1).at===20,'evict older picker pages after eight recent pages');
    send({...listRequest,total:21,start:12,rows:Array.from({length:9},(_,i)=>({...entry,at:12+i}))});
    lineSearch.value='#1';
    lineSearch.dispatchEvent(new Event('input'));
    key(lineSearch,'Enter');
    const jump=messages.at(-1);
    check(jump.filter==='#1' && jump.at===0,'Enter requests a direct jump');
    send({...jump,sequence:4,total:1,start:0,rows:[entry]});
    check(picker.open,'stale reply must not navigate');
    send({...jump,total:1,start:0,rows:[{...entry,at:0}]});
    check(!picker.open && messages.at(-1).within===within && messages.at(-1).page===0,'keep the outline scope');
    send(initialPage);
    check(current()==='Topic 0' && document.activeElement===resultToggle,'restore focus at selected result');
    nextItem.click();
    resultToggle.click();
    lineSearch.value='section';
    lineSearch.dispatchEvent(new Event('input'));
    key(lineSearch,'ArrowDown');
    check(messages.at(-1).anchor===1,'carry selection when searching the picker');
    send({...messages.at(-1),anchor:0,total:2,start:0,rows:[{...entry,at:0},{...entry,at:20}]});
    check(picker.querySelector('.apply-subset').hidden,'ignore a reply anchored to another selection');
    send({...messages.at(-1),total:2,start:0,rows:[{...entry,at:0},{...entry,at:20}]});
    const applySubset=picker.querySelector('.apply-subset');
    check(!applySubset.hidden && applySubset.textContent.includes('2'),'offer to browse matches together');
    applySubset.click();
    check(messages.at(-1).subset==='section' && messages.at(-1).within===within,'keep outline while narrowing');
    send(initialPage);
    check(!document.querySelector('details'),'ignore an old page before narrowing');
    send({...initialPage,subset:'section',originalCount:21,originalRanks:[0,20],counts:{doc:2},
      items:[initialPage.items[0],local.items[0]]});
    if (!wide && innerHeight>450) {
      const header=document.querySelector('header');
      const visible=document.querySelector('details[open] summary');
      check(visible.getBoundingClientRect().top>=header.getBoundingClientRect().bottom-1,'sticky header covers the selected title');
    }
    nextItem.click();
    check(current()==='Last section' && nextItem.disabled,'skip intervening items');
    document.querySelector('.clear-subset').click();
    check(!messages.at(-1).subset && messages.at(-1).page===1,'restore original page');
    send(local);
    check(current()==='Last section' && document.activeElement.matches('summary'),'keep focused item after clearing');
    key(locateItem,'Home');
    send(initialPage);
    key(locateItem,'End');
    send({...local,sequence:31});
    prevItem.click();
    check(walk.hidden && messages.at(-1).page===0 && messages.at(-1).within===within,'cross page in the same outline');
    send(initialPage);
    check(current()==='Topic 19' && document.activeElement===prevItem,'resume browsing across pages');
    check(!document.querySelector('.result-seek'),'two pages need only previous and next');
    const large={...initialPage,counts:{doc:79}};
    send(large);
    const slider=document.querySelector('.result-seek'),beforeSeek=messages.length;
    slider.value='4';slider.dispatchEvent(new Event('input'));
    check(slider.getAttribute('aria-valuetext')==='61–79 / 79' && messages.length===beforeSeek,'preview last partial page locally');
    key(slider,'Escape');
    check(slider.value==='1' && messages.length===beforeSeek,'cancel drag without leaving the file');
    slider.value='3';slider.dispatchEvent(new Event('change'));
    slider.value='4';slider.dispatchEvent(new Event('change'));
    check(messages.length===beforeSeek+1 && messages.at(-1).page===2 && messages.at(-1).within===within,'jump directly and ignore detached seek events');
    send({...large,page:2,start:40,items:large.items.map((item,i)=>({...item,id:200+i,title:'Topic '+(40+i)}))});
    check(current()==='Topic 40' && document.activeElement.matches('summary'),'resume on first result of page');
    prevItem.click();send({...local,counts:large.counts});
    prevItem.click();send(initialPage);
    const requests=messages.length;
    key(prevItem,'Home');
    check(prevItem.disabled && document.activeElement===locateItem && current()==='Topic 0','Home goes to the first section');
    key(locateItem,'ArrowRight');
    check(current()==='Topic 1' && messages.length===requests,'use local rows without another worker request');
    key(nextItem,'End');
    check(messages.at(-1).page===1,'End requests last page');
    send({...local,sequence:32});
    check(current()==='Last section' && document.activeElement===locateItem,'last boundary focus');
    input.value='lock';
    input.dispatchEvent(new Event('input'));
    key(input,'Escape');
    check(!input.value && messages.at(-1).within===within && messages.at(-1).page===1,'Escape restores the unfiltered page');
    send(local);
    check(current()==='Last section','restore a selection after clearing a pending filter');
    outline.querySelector('button').click();
    check(input.value==='mutex' && !messages.at(-1).within,'one click returns from the scoped search');
    send({...initial,sequence:32});
    check(current()===entry.title && outline.hidden,'restore selection');
    forward.click();
    send(local);
    check(!outline.hidden && current()==='Last section','restore file on forward');
    key(input,'Escape');
    check(outline.hidden && input.value==='mutex','Escape leaves the outline');
    const grouped={...formatted,group:{id:'mutex_apis',title:'Mutex APIs',index:1,total:2},outline:{index:21,total:40}};
    showApi(grouped,33);
    document.querySelector('.browse-group').click();
    const scope={group:'mutex_apis',within:grouped.file,kind:'api',query:'',page:0};
    check(messages.at(-1).group===scope.group && !messages.at(-1).page,'browse by group position');
    const peers={...data,...scope,groupTitle:'Mutex APIs',sequence:34,start:0,counts:{all:2,api:2},
      items:[{...grouped,id:55,title:'k_mutex_init',group:{...grouped.group,index:0}},grouped]};
    send({...peers,group:undefined});
    check(!document.querySelector('details'),'discard late header response');
    send(peers);
    check(current()===grouped.title && outline.textContent.includes('Mutex APIs'),'peer selection');
    check(!document.querySelector('.browse-group') && document.documentElement.scrollWidth<=innerWidth,'group fits');
    document.querySelector('summary').click();
    check(current()==='k_mutex_init','inspect another API in the group');
    outline.querySelector('button').click();
    check(!messages.at(-1).group && input.value==='k_mutex_lock','leave group');
    send({...data,items:[grouped],sequence:35});
    check(current()===grouped.title,'restore original API');
    forward.click();
    send(peers);
    check(current()==='k_mutex_init','restore peer selection');
    key(input,'Escape');
    send({...data,items:[{...grouped,exampleCount:0}],sequence:36});
    check(document.querySelector('.find-examples').disabled,'avoid opening an empty example search');
    send({...data,items:[{...grouped,exampleCount:1}],sequence:36});
    check(document.querySelector('.find-examples').textContent==='查示例 · 1','show matching blocks on API');
    document.querySelector('.find-examples').click();
    check(messages.at(-1).kind==='example' && !messages.at(-1).within,'example lookup by symbol');
    const examplePage={...chapter,kind:'example',sequence:34,counts:{...chapter.counts,example:1},
      items:[{...doc,id:'8:0',match:'k_mutex_lock',preview:'k_mutex_lock(a);',
        examples:[{start:0,end:16,active:0,language:'c',caption:'<img> '+ 'X'.repeat(100),code:'k_mutex_lock(a); mutex_init(a); k_mutex_lock(a); k_mutex_lock2(a);',
          apis:[{name:'mutex_init',total:1},{name:'k_mutex_lock',total:2}]}]}]};
    send(examplePage);
    check(walk.hidden,'omit navigation for a single result');
    check(document.querySelector('.example-caption').textContent.startsWith('<img>'),'caption is plain text');
    check(document.querySelector('.manual-example .current-hit')?.textContent==='k_mutex_lock','automatically show first complete example');
    check(document.querySelector('nav button[aria-pressed=true]').textContent==='代码示例 1','block count');
    check(document.documentElement.scrollWidth<=innerWidth,'example tab fits');
    document.querySelector('.example-tools button').click();
    check(messages.at(-1).id==='8:0','copy selected example by key');
    const inspect=document.querySelector('.example-apis');
    inspect.click();
    const declaration={file:'include/kernel.h',line:20,signature:'int k_mutex_lock(int a);',index:1,total:2};
    const firstDecl={...messages.at(-1),declaration};
    check(firstDecl.type==='exampleApi' && firstDecl.name==='k_mutex_lock','select query before first mention');
    send(firstDecl);
    const prototype=document.querySelector('.example-prototype');
    check(prototype.textContent===declaration.signature,'show the API next to its example');
    check(document.querySelector('.example-related').hidden,'do not repeat the active example search');
    document.querySelector('.example-signature button').click();
    check(messages.at(-1).choice===1,'cycle duplicate declaration');
    send(firstDecl);
    check(!prototype.textContent.includes('k_mutex_lock'),'ignore stale response');
    send({...messages.at(-1),declaration:{...declaration,file:'second.h',signature:'<test> long k_mutex_lock();'}});
    check(!prototype.children.length && prototype.textContent.startsWith('<test>'),'plain signature');
    const countBefore=messages.length;
    document.querySelector('.example-signature button').click();
    check(messages.length===countBefore && prototype.textContent===declaration.signature,'reuse first declaration');
    key(document.querySelector('.example-signature select'),'Escape');
    check(document.activeElement===inspect && !document.querySelector('.example-signature'),'close the signature in place');
    const names=[...document.querySelectorAll('.manual-example .example-name')];
    check(names.length===3 && names[0].querySelector('.current-hit') && names[2].tabIndex===-1,
      'query, exact names and repeats are actionable with one tab stop per name');
    names[2].click();
    check(messages.length===countBefore && document.querySelectorAll('.example-name.is-inspected').length===2,
      'reopen on a repeated name without another request');
    const locate=document.querySelector('.example-locate');
    const located=()=>document.querySelector('.example-name.is-located[aria-current=true]');
    locate.click();
    const [beforeUse,numberUse,nextUse,returnToApi]=document.querySelectorAll('.example-walk button');
    check(located()===names[2] && numberUse.textContent==='2 / 2','start from the exact name clicked');
    nextUse.click();
    check(located()===names[0] && !names[2].matches('.is-located'),'wrap at end of local matches');
    beforeUse.click();
    check(located()===names[2] && numberUse.textContent==='2 / 2','previous occurrence wraps too');
    key(numberUse,'Home');
    check(located()===names[0],'jump to first occurrence');
    returnToApi.click();
    check(!located() && !document.querySelector('.example-walk') && document.activeElement===locate &&
      !locate.closest('.example-signature').hidden,'return directly to declaration');
    locate.click();
    check(located()===names[0],'remember the last viewed occurrence');
    key(document.activeElement,'End');
    check(located()===names[2],'jump to last occurrence');
    key(document.activeElement,'Escape');
    check(document.activeElement===locate && !located() && messages.length===countBefore &&
      names[0].querySelector('.current-hit'),'keep the original query and avoid host traffic');
    locate.click();
    names[1].click();
    check(!located() && !document.querySelector('.example-walk') && !locate.closest('.example-signature').hidden,
      'inspecting a different name stops walking');
    locate.click();
    check(located()===names[1] && document.querySelector('.example-walk button').hidden,'single occurrence');
    key(document.activeElement,'Escape');
    check(messages.at(-1).name==='mutex_init' && messages.at(-1).type==='exampleApi' &&
      names[1].matches('.is-inspected') && !names[2].matches('.is-inspected'),'inspect a different name in the card');
    send({...messages.at(-1),declaration:{...declaration,signature:'void mutex_init(int a);'}});
    check(document.querySelector('.example-prototype').textContent==='void mutex_init(int a);','show second name');
    check(document.querySelector('.example-related').textContent==='查全部示例','single result can branch to all examples');
    names[0].click();
    check(document.querySelector('.example-prototype').textContent===declaration.signature &&
      document.querySelector('.manual-example pre').textContent===examplePage.items[0].examples[0].code,
      'switch back without changing source text');
    key(names[0],'Escape');
    check(!document.querySelector('.example-signature,.example-name.is-inspected'),'close and clear active name');
    const context=document.querySelector('.example-context');
    context.focus();
    context.click();
    check(messages.at(-1).inSection && messages.at(-1).at===0,'request the current example in its section');
    const shownExample=examplePage.items[0];
    const expandedSample={...shownExample,inSection:true,currentExample:0,
      preview:'Instructions.\\nk_mutex_lock(a);',examples:[{...shownExample.examples[0],start:14,end:30}]};
    send({type:'occurrence',item:expandedSample,session:4,sequence:34});
    check(document.querySelector('.is-current-example .current-hit'),'active example highlighted separately');
    check(document.querySelector('.manual-prose').textContent.includes('Instructions.'),'read preceding paragraph');
    check(document.activeElement.matches('.example-context'),'context toggle keeps focus');
    check(document.documentElement.scrollWidth<=innerWidth,'context toolbar fits');
    document.querySelector('.example-tools button').click();
    check(messages.at(-1).inSection,'expanded copy has the correct scope');
    const another={...shownExample,id:'8:1',line:88};
    send({...examplePage,items:[expandedSample,another],counts:{...examplePage.counts,example:2}});
    nextItem.click();
    check(messages.at(-1).inSection && messages.at(-1).id==='8:1','carry context to the next example');
    send({type:'occurrence',item:{...expandedSample,id:'8:1',line:88},session:4,sequence:34});
    check(locateItem.textContent==='示例 2 / 2' && document.activeElement===locateItem,'second example with same title');
    check(document.querySelector('.example-context').getAttribute('aria-expanded')==='true','keep expanded mode');
    prevItem.click();
    check(locateItem.textContent==='示例 1 / 2' && document.querySelector('.is-current-example'),'revisit cached example');
    document.querySelector('.example-context').click();
    check(messages.at(-1).inSection===false,'request code only');
    send({type:'occurrence',item:shownExample,session:4,sequence:34});
    check(!document.querySelector('.manual-prose'),'collapse section in place');
    const third={...another,id:'8:2',line:91};
    send({...examplePage,items:[shownExample,another,third],counts:{...examplePage.counts,example:3}});
    nextItem.click();
    const inspectAnother=()=>document.querySelector('.manual-example .example-name:nth-of-type(2)').click();
    inspectAnother();
    const related=document.querySelector('.example-related');
    const pendingCount=messages.length;
    check(related.title==='按此接口筛选 · mutex_init','offer exact API filter in the list');
    related.focus();
    related.click();
    check(messages.length===pendingCount+1 && messages.at(-1).filter==='@mutex_init' && messages.at(-1).anchor===1 &&
      lineSearch.value==='@mutex_init' && messages.at(-1).at===0,'skip the unfiltered round trip and start at first page');
    key(lineSearch,'Escape');
    check(!picker.open && document.activeElement===related && locateItem.textContent==='示例 2 / 3','cancel returns to inspected API');
    key(related,'Escape');
    resultToggle.click();
    check(messages.at(-1).anchor===1,'retain selected example in the picker');
    send({...messages.at(-1),start:0,total:3,rows:[{...shownExample,at:0},{...another,at:1},{...third,at:2}],
      companions:[{name:'mutex_init',count:2,retained:1},{name:'CONFIG_'+'X'.repeat(110),count:1}]});
    const companions=picker.querySelector('.example-companions');
    check(companions.scrollWidth<=companions.clientWidth+1 && picker.scrollWidth<=picker.clientWidth+1,'long API name fits');
    companions.querySelector('.companion-choice button:last-child').click();
    check(picker.open && document.activeElement===lineSearch && lineSearch.value==='@mutex_init' &&
      messages.at(-1).filter==='@mutex_init','append an API and keep filtering in place');
    const combined='@mutex_init @CONFIG_TEST';
    send({...messages.at(-1),start:0,total:2,rows:[{...shownExample,at:0},{...another,at:1}],
      companions:[{name:'CONFIG_TEST',count:1,filter:combined,retained:0}]});
    companions.querySelector('.companion-choice button:last-child').click();
    check(messages.at(-1).filter===combined && lineSearch.value===combined,'compose a second token without losing the first');
    send({...messages.at(-1),filter:'@mutex_init',start:0,total:2,rows:[]});
    check(!companions.children.length && picker.open,'ignore stale combinations');
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
    resultToggle.click();
    send({...messages.at(-1),start:0,total:3,rows:[{...shownExample,at:0},{...another,at:1},{...third,at:2}],
      companions:[{name:'mutex_init',count:2,retained:1}]});
    companions.querySelector('button').click();
    check(!picker.open && messages.at(-1).subset==='@mutex_init' && messages.at(-1).kind==='example','filter by API');
    send({...examplePage,subset:'@mutex_init',items:[shownExample,another],counts:{example:2},originalCount:3,
      originalRanks:[0,1],sequence:36});
    check(locateItem.textContent==='示例 2 / 2','keep the example after narrowing');
    check(document.querySelector('.clear-subset').textContent.includes('@mutex_init'),'show selected name');
    inspectAnother();
    check(document.querySelector('.example-related').textContent==='查全部示例','avoid duplicate applied API term');
    key(document.querySelector('.example-related'),'Escape');
    const editFilter=document.querySelector('.edit-subset');
    editFilter.click();
    const editRequest=messages.at(-1);
    check(editRequest.edit && editRequest.anchor===1 && editRequest.at===1 && lineSearch.value==='@mutex_init',
      'edit starts at original rank with current terms');
    const editResults={...editRequest,start:0,total:2,rows:[{...shownExample,at:0},{...another,at:1}],
      retained:1,companions:[{name:'CONFIG_TEST',count:1,filter:combined,retained:0}]};
    send({...editResults,edit:undefined});
    check(!companions.childElementCount,'a regular filtered page is not an edit preview');
    send(editResults);
    check(picker.querySelector('.apply-subset').hidden,'unchanged edits should not create new history');
    companions.querySelector('.companion-choice button:last-child').click();
    send({...messages.at(-1),start:0,total:1,rows:[{...another,at:1}],retained:0});
    picker.querySelector('.filter-terms button').click();
    check(messages.at(-1).filter==='@CONFIG_TEST' && messages.at(-1).edit,'remove only the first term');
    key(lineSearch,'Escape');
    send({...messages.at(-1),start:0,total:1,rows:[{...another,at:1}],retained:0});
    check(!picker.open && locateItem.textContent==='示例 2 / 2','cancel keeps position even after late preview');
    editFilter.click();
    send(editResults);
    companions.querySelector('.companion-choice button:last-child').click();
    send({...messages.at(-1),start:0,total:1,rows:[{...another,at:1}],retained:0});
    picker.querySelector('.apply-subset').click();
    check(messages.at(-1).subset===combined && !picker.open,'apply the edited intersection');
    send({...examplePage,subset:combined,items:[another],counts:{example:1},originalCount:3,originalRanks:[1],sequence:37});
    editFilter.click();
    check(messages.at(-1).at===0 && messages.at(-1).anchor===1,'one result keeps the unfiltered anchor');
    key(lineSearch,'Escape');
    back.click();
    send({...examplePage,subset:'@mutex_init',items:[shownExample,another],counts:{example:2},originalCount:3,
      originalRanks:[0,1],sequence:38});
    check(locateItem.textContent==='示例 2 / 2','back restores earlier filter and the exact selected row');
    back.click();
    send({...examplePage,items:[shownExample,another],counts:{...examplePage.counts,example:2}});
    check(!walk.hidden && document.querySelector('.clear-subset').hidden,'restore unfiltered examples');
    check(locateItem.textContent==='示例 2 / 2','back restores the original example');
    prevItem.click();
    const beforeReopen=messages.length;
    document.querySelector('.example-name').click();
    check(messages.length===beforeReopen && document.querySelector('.example-prototype').textContent===declaration.signature,
      'reuse signature across excerpt changes');
    send({type:'updating',session:4});
    send({...examplePage,sequence:35});
    check(messages.at(-1).type==='exampleApi' && messages.at(-1).sequence===35 &&
      document.querySelector('.example-prototype').textContent!==declaration.signature,
      'refresh the open declaration when the index changes');
    back.click();
    send({...data,items:[formatted],sequence:35});
    check(document.querySelector('.declaration')?.textContent===signature,'back to original API');
    send({type:'index',session:5,root:'/other'});
    check(!document.querySelector('.preview') && document.querySelector('.bar button').hidden,'switch clears stale preview');
    send({type:'query',kind:'guide',query:'CONFIG_LED',page:0});
    send({...data,kind:'guide',query:'CONFIG_LED',session:5,sequence:37,items:[markdown.first],
      counts:{all:1,guide:1,api:0,doc:0}});
    if (!wide) document.querySelector('summary').click();
    const body=document.querySelector('.manual-markdown');
    check(body?.querySelector('blockquote strong')?.textContent==='Warning','blockquote emphasis');
    check(body.querySelector('ol')?.start===3 && body.querySelector('ul em'),'ordered and nested lists');
    check(body.querySelector('td')?.dataset.label==='Task','label columns on small screens');
    check(body.querySelector('td.md-active-cell code .current-hit')?.textContent==='CONFIG_LED' &&
      body.querySelector('th.md-active-column')?.textContent==='Value','pair the current cell with its column header');
    const columnToggle=()=>document.querySelector('.match-column-toggle');
    check(columnToggle().title.includes('Value'),'identify the current data column');
    columnToggle().click();
    const columnRequest=messages.at(-1);
    check(columnRequest.type==='matchPage' && columnRequest.filter==='@col:2' && columnRequest.anchor===0 &&
      !picker.open,'anchor the reading column without opening the picker');
    send({...columnRequest,start:0,total:1,rows:[matchPage.rows[0]],retained:0,anchor:2});
    check(columnToggle().getAttribute('aria-pressed')==='false','discard ranks for another match');
    send({...columnRequest,start:0,total:1,rows:[matchPage.rows[0]],retained:0});
    check(body.isConnected && columnToggle()===document.activeElement && columnToggle().getAttribute('aria-pressed')==='true' &&
      nav().children[1].textContent==='1 / 1','switch the walk in place with a single request');
    const withoutRequests=messages.length;
    columnToggle().click();columnToggle().click();columnToggle().click();
    check(messages.length===withoutRequests && nav().children[1].textContent==='1 / 5' &&
      body.isConnected && !picker.open,'restore all columns and reuse the rank at this exact source position');
    pickMatches();
    const columns=[[1,'Task'],[2,'Value']];
    send({...messages.at(-1),start:0,total:5,tableCount:2,columns,columnCounts:[1,1],
      rows:[{...matchPage.rows[0],field:2,heading:'Value'},...matchPage.rows.slice(1)]});
    check(picker.querySelector('.match-cell-field')?.textContent==='Value','table result names the actual column');
    const tableOnly=scopes.querySelector('[data-scope="@table"]');
    check(!scopes.hidden && !tableOnly.hidden && codeOnly.hidden && tableOnly.textContent.endsWith('2'),'only table filter applies');
    tableOnly.click();
    check(messages.at(-1).filter==='@table','filter to real table rows');
    send({...messages.at(-1),start:0,total:2,tableCount:2,columns,columnCounts:[1,1],scopeCounts:{table:2},rows:matchPage.rows});
    const column=picker.querySelector('.match-column');
    const bar=picker.querySelector('.match-columns');
    const valueColumn=bar.querySelector('[data-column="2"]');
    check(column.hidden && !bar.hidden && valueColumn.title.endsWith('Value'),'small tables show named columns directly');
    check(valueColumn.querySelector('.match-column-count')?.textContent==='1','show the total before choosing');
    valueColumn.click();
    check(messages.at(-1).filter==='@col:2 @table','refine by column without losing table scope');
    send({...messages.at(-1),start:0,total:1,tableCount:2,columns,columnCounts:[1,1],scopeCounts:{table:2},rows:[matchPage.rows[0]]});
    check(document.activeElement===valueColumn && valueColumn.getAttribute('aria-pressed')==='true','keep selected column focused');
    const beforeRestore=messages.length;
    valueColumn.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));
    check(messages.length===beforeRestore && bar.firstChild.getAttribute('aria-pressed')==='true' &&
      picker.querySelector('.match-filter').value==='@table','restore table scope from cache');
    bar.firstChild.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));
    check(messages.length===beforeRestore && document.activeElement===valueColumn,'end restores last column locally');
    bar.firstChild.click();
    bar.children[1].click();
    const wideTable=[...columns,[3,'Field'],[4,'Value'],[5,'Notes']];
    send({...messages.at(-1),start:0,total:1,tableCount:2,columns:wideTable,columnCounts:[1,1,0,0,0],scopeCounts:{table:2},rows:[matchPage.rows[0]]});
    check(!column.hidden && bar.hidden && column.options.length===6 && column.value==='@col:1','wide tables use a single picker');
    check(column.options[2].text.endsWith(' · 1') && column.options[3].disabled,'show counts and skip empty columns');
    column.value='';
    column.dispatchEvent(new Event('change'));
    check(picker.querySelector('.match-filter').value==='@table' && !bar.hidden,'restore prior filter and controls');
    check(tableOnly.getAttribute('aria-pressed')==='true' && !picker.querySelector('.apply-subset').hidden,'apply table hits as selection');
    picker.dispatchEvent(new Event('cancel',{cancelable:true}));
    check(!body.querySelector('img,script,iframe') && body.querySelector('.md-alt')?.textContent==='preview',
      'literal HTML and blocked remote images');
    check(body.querySelector('li .manual-example pre')?.textContent==='if (a < b) print(&a);','copy nested code without list indentation');
    check(document.documentElement.scrollWidth<=innerWidth && body.scrollWidth<=body.clientWidth,'Markdown table fits');
    body.querySelector('.md-link').click();
    check(messages.at(-1).type==='manualLink' && messages.at(-1).index===0 && !messages.at(-1).href,'link by id');
    body.querySelector('.example-tools button').click();
    check(messages.at(-1).type==='copyExample' && messages.at(-1).index===0,'copy complete fence');
    send({type:'occurrence',item:markdown.second,session:5,sequence:37});
    check(document.querySelector('.md-source-hit .current-hit')?.textContent==='CONFIG_LED','hidden path lookup');
    check(document.querySelectorAll('.preview .current-hit').length===1 && !document.querySelector('.md-active-column'),
      'hidden URL hit clears the previous table selection');
    const excerpt={...markdown.second,clipped:true,expandable:true};
    send({type:'occurrence',item:excerpt,session:5,sequence:37});
    const expansion=()=>document.querySelector('.example-context');
    check(expansion()?.textContent==='展开本节','offer Markdown expansion independently of examples');
    expansion().click();
    check(messages.at(-1).inSection && messages.at(-1).at===1,'expand at second match');
    send({type:'occurrence',item:{...excerpt,inSection:true,clipped:false},session:5,sequence:37});
    check(expansion().textContent==='收起本节' && document.querySelector('.md-source-hit .current-hit'),'expanded at source position');
    document.querySelector('.md-link').click();
    check(messages.at(-1).type==='manualLink' && messages.at(-1).inSection,'full section link scope');
    expansion().click();
    check(messages.at(-1).inSection===false && messages.at(-1).at===1,'collapse at same match');
    send({type:'occurrence',item:markdown.second,session:5,sequence:37});
    send({type:'occurrence',item:markdown.indented,session:5,sequence:37});
    const activeCode=()=>document.querySelector('.manual-markdown pre .current-hit');
    check(activeCode()?.textContent==='CONFIG_LED' && activeCode().parentElement.textContent.includes('again(') &&
      activeCode().previousSibling.textContent.endsWith('again('),'mark the second indented code line in place');
    send({type:'occurrence',item:markdown.quoted,session:5,sequence:37});
    check(activeCode()?.closest('blockquote') && activeCode().textContent==='CONFIG_LED' &&
      !document.querySelector('.md-source-hit') && document.querySelectorAll('.manual-markdown .manual-example').length===1,
      'mark quoted non-copyable fences without inventing a second copy action');
    send({type:'index',session:6,root:'/history'});
    const visits=document.querySelector('.history-toggle');
    const visitPanel=document.querySelector('.history-panel');
    const filter=document.querySelector('.history-filter');
    function visit(query,sequence) {
      send({type:'query',query,kind:'all',page:0});
      const parents=[{title:'Devices and communication in the kernel'},{title:query==='old'?'Receiver':'Sender'}];
      send({...data,session:6,query,sequence,start:query==='old'?20:0,items:[{...item,parents,title:query+' <code>',line:sequence}]});
      if (!document.querySelector('.hit[open]')) document.querySelector('summary').click();
    }
    visit('old',40);
    visit('middle',41);
    check(visits.hidden,'one back step needs no history picker');
    visit('latest',42);
    visits.click();
    check(document.activeElement===filter && !visitPanel.hidden,'focus history filter');
    key(filter,'ArrowDown');
    check(document.activeElement.textContent.includes('middle'),'nearest first');
    key(document.activeElement,'Escape');
    check(visitPanel.hidden && document.activeElement===visits,'escape restores focus');
    visits.click();
    const oldVisit=visitPanel.querySelectorAll('button')[1];
    check(oldVisit.querySelector('.section-path').title.endsWith(' › Receiver') && oldVisit.textContent.includes('#21'),'distinguish history by parent and absolute rank');
    filter.value='receiver #2';
    filter.dispatchEvent(new Event('input'));
    check(!visitPanel.querySelector('button'),'rank is exact');
    filter.value='receiver #21';
    filter.dispatchEvent(new Event('input'));
    check(visitPanel.querySelector('button')===oldVisit && visitPanel.scrollWidth<=visitPanel.clientWidth,'reuse history control on parent and rank search');
    filter.value='absent';
    filter.dispatchEvent(new Event('input'));
    check(visitPanel.querySelector('.empty') && !visitPanel.querySelector('button'),'empty history filter');
    oldVisit.click();check(!visitPanel.hidden,'hidden history rows cannot navigate');
    filter.value='KERNEL.h OLD L40';
    filter.dispatchEvent(new Event('input'));
    check(visitPanel.querySelectorAll('button').length===1 && !visitPanel.querySelector('code'),'match file, title and line as text');
    const beforeJump=messages.length;
    key(filter,'Enter');
    check(visitPanel.hidden && messages.length===beforeJump+1 && messages.at(-1).query==='old','jump directly with one search');
    visit('old',40);
    visits.click();
    const nextVisits=visitPanel.querySelectorAll('button');
    check(nextVisits.length===2 && nextVisits[0].textContent.includes('middle'),'forward retains skipped steps');
    nextVisits[1].click();
    check(messages.at(-1).query==='latest' && visitPanel.hidden,'jump forward by mouse');
    visit('latest',42);
    visits.click();
    field.focus();
    check(visitPanel.hidden,'outside focus closes history');
    visits.click();
    send({type:'index',session:7,root:'/new'});
    check(visitPanel.hidden && !visitPanel.querySelector('button') && visits.hidden,'index switch discards history');
    check(key(document.body,'F3'),'leave F3 alone without a selected chapter');
    // Walk a filtered Markdown code block. Filtered ranks 0,1,2 correspond
    // to absolute source hits 1,3,4, with two excluded lines in between.
    const lang=document.documentElement.lang;
    if (wide) document.documentElement.lang='en';
    const [first,second,last]=markdown.walk;
    const walkPage={...data,session:7,sequence:45,query:'bus',kind:'example',items:[first],
      counts:{all:1,example:1,doc:0,api:0,guide:1}};
    send({type:'query',query:'bus',kind:'example',page:0});
    send(walkPage);
    if (!wide) document.querySelector('summary').click();
    check(nav().firstChild.title===(wide?'Previous match':'上一处匹配')+' (Shift+F3)' &&
      nav().lastChild.title===(wide?'Next match':'下一处匹配')+' (F3)' &&
      nav().firstChild.getAttribute('aria-keyshortcuts')==='Shift+F3' &&
      nav().lastChild.getAttribute('aria-keyshortcuts')==='F3','localized shortcut hints');
    const base=messages.length;
    for (const modifier of ['altKey','ctrlKey','metaKey','isComposing'])
      check(key(document.body,'F3',{[modifier]:true}),'ignore '+modifier);
    check(key(field,'F3') && messages.length===base,'leave search input and modifiers alone');
    const f3=(shiftKey,at)=>{
      check(!key(document.body,'F3',{shiftKey}),'handle section shortcut');
      const request=messages.at(-1);
      check(request.type==='occurrence' && request.at===at && request.filter==='active' && request.inSection,
        'keep section, filter and rank '+at);
    };
    const respond=item=>send({type:'occurrence',item,session:7,sequence:45});
    f3(true,2);respond(last);
    check(nav().children[1].textContent==='3 / 3','reverse wraps to the last filtered match');
    f3(false,0);f3(false,1);
    respond(first);
    check(nav().children[1].textContent==='3 / 3','ignore superseded shortcut reply');
    respond(second);
    check(nav().children[1].textContent==='2 / 3','rapid F3 uses the pending rank');
    document.querySelector('.preview-tools > button').click();
    check(messages.at(-1).type==='open' && messages.at(-1).at===3,'open the absolute source hit after F3');
    // F3 can reuse non-interactive rows across columns, but must leave
    // source offsets, link targets and headings attached to the new item.
    send({type:'index',session:8,root:'/table'});
    send({type:'query',query:'bus',kind:'guide',page:0});
    send({...walkPage,session:8,sequence:46,kind:'guide',items:[{...markdown.cells[0],windowId:27}]});
    if (!wide) document.querySelector('summary').click();
    const originalTable=document.querySelector('.manual-markdown table');
    const visitCell=(at,click=false)=>{
      if (click) originalTable.querySelector('mark[data-rank="'+at+'"]').click();
      else check(!key(document.body,'F3'),'next cell '+at);
      check(messages.at(-1).type==='occurrence' && messages.at(-1).at===at,'request cell '+at);
      check(messages.at(-1).windowId===27,'request the visible window');
      const {preview,markdown:tokens,...patch}=markdown.cells[at];
      send({type:'occurrence',item:{...patch,windowId:14},session:8,sequence:46});
      check(document.querySelector('.match-walk').textContent.includes(at+' / 5'),'ignore mismatched window');
      send({type:'occurrence',item:{...patch,windowId:27},session:8,sequence:46});
    };
    visitCell(1);
    check(originalTable.isConnected && originalTable.querySelector('.md-active-column').textContent==='Right' &&
      originalTable.querySelector('.md-active-cell strong .current-hit'),'reuse table across formatted cells');
    visitCell(2,true);
    columnToggle().click();
    const requestLeft=messages.at(-1);
    check(requestLeft.filter==='@col:1' && requestLeft.windowId===27,'request column ranks for this table');
    send({...requestLeft,start:0,total:3,rows:[{},{},{}],retained:1,markScope:{first:0,ids:[0,2,3]}});
    const afterFilter=messages.length;
    originalTable.querySelector('mark[data-rank="1"]').click();
    check(messages.length===afterFilter,'ignore hits outside the selected column');
    originalTable.querySelector('mark[data-rank="3"]').click();
    check(messages.at(-1).at===2 && messages.at(-1).keepScope && messages.at(-1).filter==='@col:1',
      'navigate by filtered rank and reuse its offsets');
    const {preview:cellText,markdown:cellMarkup,...leftCell}=markdown.cells[3];
    send({type:'occurrence',session:8,sequence:46,item:{...leftCell,windowId:27,narrow:{at:2,total:3,filter:'@col:1'}}});
    check(originalTable.querySelectorAll('mark[data-filtered-rank]').length===3 &&
      nav().children[1].textContent==='3 / 3','keep other matches in scope visible');
    columnToggle().click();
    check(!originalTable.querySelector('mark[data-filtered-rank]') && nav().children[1].textContent==='4 / 5',
      'restore absolute ranks without moving the highlight');
    check(originalTable.isConnected && originalTable.querySelector('.md-active-column').textContent==='Left' &&
      originalTable.querySelectorAll('.md-active-cell').length===1 &&
      originalTable.querySelector('.md-active-cell mark:last-of-type.current-hit'),'move within a cell');
    document.querySelector('.md-link').click();
    check(messages.at(-1).type==='manualLink' && messages.at(-1).at===3,'refresh surrounding controls');
    visitCell(4);
    check(!originalTable.isConnected && document.querySelector('.current-hit').closest('.md-link'),
      'render a new table for linked hits');
    document.querySelector('.current-hit').click();
    check(messages.at(-1).at===4 && messages.at(-1).type==='manualLink','open the new linked hit');
    // Hidden URL hits affect source ranks, but can never own a clickable mark.
    send({type:'index',session:9,root:'/prose'});
    send({type:'query',query:'bus',kind:'guide',page:0});
    send({...walkPage,session:9,sequence:47,kind:'guide',items:[markdown.list[0]]});
    if (!wide) document.querySelector('summary').click();
    check(document.querySelector('.preview-title mark').dataset.rank==='0' &&
      document.querySelector('li code mark.current-hit').dataset.rank==='4','use source offsets for prose');
    const previousLink=document.querySelector('.md-link');
    const priorMessages=messages.length;
    document.querySelector('li strong mark').click();
    check(messages.length===priorMessages,'skip matches outside the active filter');
    document.querySelector('blockquote mark').click();
    check(messages.at(-1).type==='occurrence' && messages.at(-1).at===1 &&
      messages.at(-1).filter==='use' && messages.at(-1).keepScope,'follow the filtered quote');
    const {markdown:tree,preview:rawText,...quote}=markdown.list[1];
    send({type:'occurrence',session:9,sequence:47,item:{...quote,windowId:28}});
    check(document.querySelector('blockquote mark.current-hit')?.dataset.filteredRank==='1','select quote');
    document.querySelector('.preview-tools > button').click();
    check(messages.at(-1).type==='open' && messages.at(-1).at===5,'open the absolute quote position');
    check(previousLink.isConnected,'reuse links across filtered Markdown hits');
    previousLink.querySelector('mark').click();
    check(messages.at(-1).type==='manualLink' && messages.at(-1).at===5,'links retain their own action');
    // A long heading must scroll with the text, leaving the match controls visible.
    send({type:'index',session:10,root:'/plain'});
    send({type:'query',query:'bus',kind:'guide',page:0});
    send({...walkPage,session:10,sequence:48,kind:'guide',items:[markdown.plain[0]]});
    if (!wide) document.querySelector('summary').click();
    const beforeRetiredLink=messages.length;
    previousLink.click();
    check(messages.length===beforeRetiredLink,'retired links cannot act on the next chapter');
    const originalText=document.querySelector('.manual-markdown');
    const titleMark=document.querySelector('.preview-title .current-hit');
    check(!titleMark.closest('.preview-tools'),'do not pin a whole heading above the reading area');
    if (!wide) check(document.querySelector('.hit[open] summary').offsetHeight<70,
      'compact the duplicate summary only while reading inline');
    for (const [at,scope] of [[2,'blockquote'],[1,'li'],[0,'.preview-title']]) {
      document.querySelector(scope+' mark[data-rank]').click();
      check(messages.at(-1).type==='occurrence' && messages.at(-1).at===at,'step to '+scope);
      const {markdown:md,preview:content,...update}=markdown.plain[at];
      send({type:'occurrence',session:10,sequence:48,item:{...update,windowId:29}});
      check(originalText.isConnected && titleMark.isConnected,'reuse plain Markdown and its title');
      const rect=document.querySelector('.preview .current-hit').getBoundingClientRect();
      check(rect.top>=document.querySelector('.preview-tools').getBoundingClientRect().bottom-1 &&
        rect.bottom<=innerHeight+1,'show '+scope+' below the toolbar');
      check(document.querySelectorAll('.preview .current-hit').length===1 &&
        document.querySelector(scope+' .current-hit'),'highlight exactly one mark in '+scope);
      document.querySelector('.preview-tools > button').click();
      check(messages.at(-1).type==='open' && messages.at(-1).at===at,'fresh source action after reuse');
    }
    send({type:'index',session:11,root:'/rst'});
    send({type:'query',query:'bus',kind:'doc',page:0});
    send({...walkPage,session:11,sequence:49,kind:'doc',items:[markdown.rst[0]]});
    if (!wide) document.querySelector('summary').click();
    check(document.querySelector('.hit summary .excerpt')?.textContent==='A bus is ready. bus or bus and probe_device See detail.',
      'leave result space for the passage below the RST heading');
    for (const [at,selector,column] of [[3,'li code',15],[1,'p em',8],[2,'li strong',4],[0,'.preview-title',0]]) {
      document.querySelector('.preview '+selector+' mark[data-rank]').click();
      check(messages.at(-1).type==='occurrence' && messages.at(-1).at===at,'jump to RST '+selector);
      const {markdown:md,preview:content,...update}=markdown.rst[at];
      send({type:'occurrence',session:11,sequence:49,item:{...update,windowId:30}});
      check(update.point.column===column && document.querySelector('.preview '+selector+' .current-hit'),
        'RST source column for '+selector+' is '+update.point.column);
      check(document.querySelector('.manual-markdown li button')?.textContent==='probe_device' &&
        document.querySelector('.manual-markdown .example-tools button'),'keep RST example and API actions');
    }
    const chapterLink=document.querySelector('.preview .md-link');
    check(chapterLink.textContent==='detail' && chapterLink.title.includes('Destination'),'show the author caption and target');
    chapterLink.click();
    const browse=messages.at(-1);
    check(browse.type==='search' && browse.within==='doc/topics/index.rst' && browse.query==='' && browse.page===1,
      'open an off-page RST chapter inside the handbook');
    send({...data,...browse,...markdown.target,type:'results',session:11,sequence:50});
    check(document.querySelector('.preview-title')?.textContent==='Destination','select the referenced chapter');
    key(window,'ArrowLeft',{altKey:true});
    check(messages.at(-1).query==='bus' && !messages.at(-1).within,'back restores global RST result');
    send({...walkPage,session:11,sequence:51,kind:'doc',items:[markdown.rst[0]]});
    check(document.querySelector('.preview-title .current-hit')?.textContent==='Bus','back restores RST heading');
    send({type:'index',session:12,root:'/rst-linked'});
    send({type:'query',query:'bus',kind:'doc',page:0});
    send({...walkPage,session:12,sequence:52,kind:'doc',items:[markdown.linked[0]]});
    if (!wide) document.querySelector('summary').click();
    const retainedLink=document.querySelector('.preview .md-link');
    const retainedConfig=document.querySelector('.preview .api-reference');
    document.querySelector('.preview p mark[data-rank]').click();
    const {markdown:bodyTree,preview:bodyRaw,...secondHit}=markdown.linked[1];
    send({type:'occurrence',session:12,sequence:52,item:{...secondHit,windowId:31}});
    check(retainedLink.isConnected && retainedConfig?.isConnected && retainedConfig.textContent==='CONFIG_SCHED_SIMPLE',
      'retain chapter and configuration links across RST hits');
    retainedLink.click();
    check(messages.at(-1).within==='doc/topics/index.rst','retained link opens the chapter');
    send({...data,...messages.at(-1),...markdown.target,type:'results',session:12,sequence:53});
    check(outline.querySelector('strong').textContent==='topics/index.rst','distinguish generic doc names');
    document.querySelector('.preview .md-link').click();
    const nested=messages.at(-1);
    check(nested.within==='doc/bus.rst' && nested.page===0,'open a relative document');
    send({...data,...nested,...markdown.nested,type:'results',session:12,sequence:54,files:1});
    check(outline.querySelector('span').textContent===(wide?'1 entry':'1 项'),'single chapter count');
    check(document.querySelector('.status').textContent.endsWith(wide?'1 file':'1 个文件'),'single indexed file');
    const previousView=outline.querySelector('button');
    check(previousView.title.includes('Destination · topics/index.rst') &&
      previousView.textContent===(wide?'Previous view':'返回上一页'),'identify the actual previous chapter');
    previousView.click();
    check(messages.at(-1).within==='doc/topics/index.rst' && messages.at(-1).page===1,'return to a nested chapter');
    send({...data,...messages.at(-1),...markdown.target,type:'results',session:12,sequence:55});
    check(document.querySelector('.preview-title')?.textContent==='Destination','keep the chapter on page two');
    outline.querySelector('button').click();
    send({...walkPage,session:12,sequence:56,kind:'doc',items:[markdown.linked[0]]});
    check(messages.at(-1).type==='occurrence' && messages.at(-1).at===1,'back follows updated position');
    send({type:'index',session:13,root:'/rst'});
    send({type:'query',query:'bus',kind:'doc',page:0});
    const observed=[];
    window.IntersectionObserver=class {
      constructor(callback) { this.callback=callback; }
      observe(target) { observed.push(()=>this.callback([{target,isIntersecting:true}])); }
      unobserve() {}
      disconnect() {}
    };
    const source=markdown.rst[0];
    const illustrated={...source,markdown:{...source.markdown,pictures:[0],images:[null],
      tokens:[...source.markdown.tokens,{tag:'img',index:0,alt:'States',align:'center',width:'75%'}]}};
    send({...walkPage,session:13,sequence:57,kind:'doc',items:[illustrated]});
    if (!wide) document.querySelector('summary').click();
    check(observed.length && !messages.some(m=>m.type==='manualPicture'),'wait for visible picture');
    observed.at(-1)();
    const pictureRequest=messages.at(-1);
    check(pictureRequest.type==='manualPicture' && pictureRequest.index===0 && !pictureRequest.src,'picture by index');
    const response={...pictureRequest,src:'data:image/svg+xml;base64,PHN2Zy8+'};
    send({...response,session:12});
    check(!document.querySelector('.preview img'),'stale picture ignored');
    send(response);
    const diagram=document.querySelector('.md-picture');
    check(diagram?.style.width==='75%' && diagram.querySelector('img')?.alt==='States','image and author width');
    diagram.querySelector('button').focus();
    diagram.querySelector('button').click();
    const viewer=document.querySelector('.manual-picture');
    check(viewer.open && viewer.querySelector('strong').textContent==='States','open local picture');
    viewer.querySelector('button').click();
    check(viewer.querySelector('img.original'),'inspect original size');
    viewer.querySelector('button:last-child').click();
    check(!viewer.open && document.activeElement===diagram.querySelector('button'),'return focus to illustration');
    // Request an off-screen picture, go back before it arrives, then revisit
    // it from the viewer. A late reply must never replace the first picture.
    send({type:'index',session:14,root:'/more'});
    send({type:'query',query:'bus',kind:'doc',page:0});
    const collection={...illustrated,markdown:{...illustrated.markdown,pictures:[0,1],images:[null,null],
      tokens:[...illustrated.markdown.tokens,{tag:'img',index:1,alt:'Timeline'}]}};
    send({...walkPage,session:14,sequence:1,kind:'doc',items:[collection]});
    if (!wide) document.querySelector('summary').click();
    observed.at(-2)();
    send({...messages.at(-1),src:response.src});
    const firstDiagram=document.querySelector('.md-picture button');
    firstDiagram.focus();
    firstDiagram.click();
    const firstRequestCount=messages.length;
    const imageCaption=()=>viewer.querySelector('strong').textContent;
    viewer.querySelector('.picture-next').click();
    const slow=messages.at(-1);
    check(slow.index===1 && viewer.querySelector('.picture-zoom').disabled,'load the requested figure');
    viewer.querySelector('.picture-previous').click();
    observed.at(-1)();
    send({...slow,src:response.src});
    check(imageCaption()==='States' && viewer.querySelector('.picture-count').textContent==='1 / 2',
      'the delayed image did not change the current figure');
    viewer.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
    check(imageCaption()==='Timeline' && messages.length===firstRequestCount+1,'use cached second image');
    check(viewer.scrollWidth<=viewer.clientWidth,'the controls fit the viewer');
    viewer.querySelector('.picture-close').click();
    check(document.activeElement===firstDiagram,'return to the opening image');
    send({type:'query',query:'bus',kind:'doc',page:0,within:'doc/bus.rst'});
    send({...walkPage,session:14,sequence:2,kind:'doc',within:'doc/bus.rst',items:[markdown.linked[0]],counts:{doc:1}});
    check(outline.querySelector('span').textContent===(wide?'1 match':'1 项匹配'),'single file match');
    send({type:'index',session:15,root:'/links'});
    send({type:'query',query:'jump',kind:'guide',page:0});
    send({...walkPage,session:15,sequence:1,query:'jump',kind:'guide',items:[markdown.internal]});
    if (!wide) document.querySelector('summary').click();
    const guideLink=document.querySelector('.preview .md-link');
    check(guideLink.title.includes('Section 22'),'identify Markdown destination');
    for (const modifier of ['ctrlKey','metaKey']) {
      guideLink.dispatchEvent(new MouseEvent('click',{[modifier]:true,bubbles:true}));
      const action=messages.at(-1);
      check(action.type==='manualLink' && action.index===0 && !action.href,'modified click keeps editor preview');
    }
    guideLink.click();
    const destination=messages.at(-1);
    check(destination.within==='guides/b.md' && destination.kind==='guide' && destination.page===1,
      'normal click opens linked Markdown section within the manual');
    send({type:'index',session:16,root:'/mixed'});
    send({type:'query',query:'bus',kind:'doc',page:0});
    send({...walkPage,session:16,sequence:1,kind:'doc',items:[markdown.mixed[0]]});
    if (!wide) document.querySelector('summary').click();
    const passage=document.querySelector('.manual-markdown');
    const grids=[...passage.querySelectorAll('table')];
    const cards=[...passage.querySelectorAll('.manual-example')];
    check(grids.length===2 && cards.length===2,'mixed prose, tables and examples');
    for (const [at,tableIndex,column] of [[1,0,'Board'],[2,-1],[3,1,'Mode'],[1,0,'Board'],[0,-1]]) {
      passage.querySelector('mark[data-rank="'+at+'"]').click();
      check(messages.at(-1).type==='occurrence' && messages.at(-1).at===at,'follow source ranks across tables');
      const {preview,markdown:tokens,examples,...location}=markdown.mixed[at];
      send({type:'occurrence',session:16,sequence:1,item:{...location,windowId:51,exampleOffsets:[null,null]}});
      check(passage.isConnected && [...grids,...cards].every(node=>node.isConnected),'retain tables and code cards');
      check(!passage.querySelector('.example-signature,.is-inspected'),'close the previous declaration');
      cards[1].querySelector('.example-tools button').click();
      check(messages.at(-1).type==='copyExample' && messages.at(-1).at===at && messages.at(-1).index===1,'copy at new cursor');
      cards[0].querySelector(at===1?'.example-apis':'.example-name').click();
      check(messages.at(-1).type==='exampleApi' && messages.at(-1).at===at && messages.at(-1).index===0,'inspect at new cursor');
      const marked=passage.querySelectorAll('td.md-active-cell');
      check(marked.length===Number(tableIndex>=0) && passage.querySelectorAll('th.md-active-column').length===marked.length,
        'no highlights left in the previous table');
      if (tableIndex>=0) check(grids[tableIndex].querySelector('th.md-active-column')?.textContent===column &&
        marked[0].querySelector('.current-hit'),'update row and column in the destination table');
      passage.querySelector('.md-link').click();
      check(messages.at(-1).type==='manualLink' && messages.at(-1).at===at,'retained link follows new cursor');
    }
    cards[1].querySelector('pre mark[data-rank="4"]').click();
    check(messages.at(-1).at===4 && messages.at(-1).type==='occurrence','code mark uses original source rank');
    const {preview:mixedRaw,markdown:mixedTree,examples:mixedBlocks,...mixedPoint}=markdown.mixed[4];
    send({type:'occurrence',session:16,sequence:1,item:{...mixedPoint,windowId:51,exampleOffsets:mixedBlocks.map(card=>card.active ?? null)}});
    check(cards[1].isConnected && cards[1].querySelector('pre .current-hit')?.textContent==='bus',
      'moving into an example keeps the cards and uses the original code offset');
    cards[1].querySelector('.example-tools button').click();
    check(messages.at(-1).type==='copyExample' && messages.at(-1).at===4 && messages.at(-1).index===1,
      'copy uses the current example hit');
    send({type:'index',session:17,root:'/next'});
    check(!cards[1].isConnected,'opening a different manual detaches the previous cards');
    const beforeDetached=messages.length;
    cards[1].querySelector('.example-tools button').click();
    cards[0].querySelector('.example-apis').click();
    check(messages.length===beforeDetached,'detached cards cannot act on a later match');
    send({type:'query',query:'bus',kind:'doc',page:0});
    send({...walkPage,session:17,sequence:1,kind:'doc',items:[markdown.shared]});
    if (!wide) document.querySelector('summary').click();
    const activeCell=document.querySelector('.manual-markdown td.md-active-cell');
    check(activeCell.dataset.label==='Type' && activeCell.parentElement.dataset.groupLabel==='k1' &&
      document.querySelector('th.md-active-column').textContent==='Type','match after a shared label keeps its header');
    document.querySelector('.match-column-toggle').click();
    check(messages.at(-1).filter==='@col:2','column filter after a shared board label');
    send({type:'index',session:18,root:'/packet'});
    send({type:'query',query:'bus',kind:'doc',page:0});
    send({...walkPage,session:18,sequence:1,kind:'doc',items:[markdown.bytes]});
    if (!wide) document.querySelector('summary').click();
    const packet=document.querySelector('.manual-markdown'),grid=packet.querySelector('.md-byte-grid');
    const word=grid.querySelector('.md-active-cell');
    packet.style.width='18em';
    check(word.dataset.label==='8–11' && getComputedStyle(grid.tHead).display==='none' &&
      getComputedStyle(word,'::before').display==='block','narrow byte layout shows the field range');
    const marker=document.createElement('mark');
    grid.tHead.rows[0].cells[9].append(marker);
    check(getComputedStyle(grid.tHead).display!=='none','keep a matched header visible');
    marker.remove();
    packet.style.width='34em';
    check(getComputedStyle(grid.tHead).display!=='none' && grid.querySelectorAll('th.md-active-column').length===4,
      'wide byte layout restores every header in range');
    document.documentElement.lang=lang;
    document.documentElement.dataset.result='pass';
  } catch(error) {document.documentElement.dataset.result=error.message;}
}

const chrome=process.env.ZEPHYR_TEST_CHROME;
test('handbook uses a native panel with a compact search, safe previews and keyboard navigation',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to a Chromium executable'},async t=>{
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zv-handbook-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    const page=path.join(dir,'index.html');
    const html=markup({Uri:{joinPath:path.join}},path.resolve(__dirname,'../extension/media'),
      {cspSource:'file:',asWebviewUri:file=>pathToFileURL(file).href},true);
    const nonce=html.match(/script nonce="([^"]+)"/)[1];
    const before='<script nonce="'+nonce+'">const messages=[];const acquireVsCodeApi=()=>({postMessage:m=>messages.push(m)});</script>';
    const index=new ManualIndex();
    index.add('guide','guide.md',[
      '# Demo','','> **Warning**','','3. Start','   - *Step*','','| Task | Value |','| --- | --- |',
      '| [Open](help.md) | \x60CONFIG_LED\x60 |','','![preview](https://example.org/CONFIG_LED.png)',
      '<img src="invalid">','','1.  Try the code','','    ~~~c title="test.c"','    if (a < b) print(&a);','    ~~~',
      '','Plain sample','','    CONFIG_LED();','    again(CONFIG_LED);','','> ~~~text raw','>   CONFIG_LED();','> ~~~'
    ].join('\n'));
    const first=index.search({kind:'guide',query:'CONFIG_LED'}).items[0];
    const second=index.occurrence(first,1);
    const display=item=>({...item,markdown:{tokens:item.markdown.tokens,images:[null]}});
    const examples=new ManualIndex();
    examples.add('guide','walk.md',['# FIFO','> ~~~c','> other(); bus();','> active(); bus();',
      '> other(); bus();','> active(); bus();','> active(); bus();','> ~~~'].join('\n'));
    const example=examples.search({query:'bus',kind:'example'}).items[0];
    const walk=[0,1,2].map(at=>examples.occurrence(example,at,true,'active'));
    const grid=new ManualIndex();
    grid.add('guide','cells.md',['# Grid','[Help](help.md)','','Left | Right','--- | ---',
      'bus | **bus**','bus bus | x','','Step | Link','--- | ---','1 | [bus](api.md)'].join('\n'));
    const cell=grid.search({query:'bus',kind:'guide'}).items[0];
    const cells=[0,1,2,3,4].map(at=>grid.occurrence(cell,at));
    cells[0]={...cells[0],markdown:{...cells[0].markdown,ranks:grid.markdownMatches(cell)}};
    const prose=new ManualIndex();
    prose.add('guide','path.md',['# bus','[bus](bus.md)','','- raw **bus**','- use `bus`','','> use bus.'].join('\n'));
    const hit=prose.search({query:'bus',kind:'guide'}).items[0];
    const ranks=prose.markdownMatches(hit);
    const scope=prose.markScope(hit,ranks,'use');
    const list=[0,1].map(i=>prose.occurrence(hit,i,false,'use'));
    list[0]={...list[0],windowId:28,markScope:scope,markdown:{...hit.markdown,ranks}};
    const notes=new ManualIndex();
    notes.add('guide','plain.md','# bus'+' 控制器与外部时钟源配置'.repeat(30)+'\n- **bus**\n\n> `bus`');
    const note=notes.search({query:'bus',kind:'guide'}).items[0];
    const plain=[0,1,2].map(i=>notes.occurrence(note,i));
    plain[0]={...plain[0],windowId:29,markdown:{...note.markdown,ranks:notes.markdownMatches(note)}};
    const docs=new ManualIndex();
    docs.add('doc','device.rst',['Bus','===','','A :dfn:\x60bus\x60 is ready.','','* **bus** or \x60\x60bus\x60\x60',
      '  and :c:func:\x60probe_device\x60','','.. code-block:: c','','   enable(bus);','','See :ref:\x60detail <next_target>\x60.'].join('\r\n'));
    docs.add('doc','doc/topics/index.rst',Array.from({length:22},(_,i)=>'Chapter '+i+'\n=========\n\n').join('')+
      '.. _next_target:\n\nDestination\n===========\n\nMore. See :doc:\x60another topic <../bus>\x60.');
    docs.add('api','device.h','/** Probe. */ void probe_device(void);');
    const device=docs.search({query:'bus',kind:'doc'}).items[0];
    const rst=[0,1,2,3,4].map(i=>docs.occurrence(device,i));
    rst[0]={...rst[0],windowId:30,markdown:{...device.markdown,ranks:docs.markdownMatches(device)}};
    docs.add('doc','doc/bus.rst','Bus\n===\n\nChoose :ref:\x60detail <next_target>\x60 from this bus. See CONFIG_SCHED_SIMPLE.');
    const target=docs.search({kind:'doc',within:'doc/topics/index.rst',page:1});
    const nested=docs.search({kind:'doc',within:'doc/bus.rst'});
    const bus=docs.search({query:'bus',kind:'doc',within:'doc/bus.rst'}).items[0];
    const linked=[{...bus,windowId:31,markdown:{...bus.markdown,ranks:docs.markdownMatches(bus)}},docs.occurrence(bus,1)];
    const guides=new ManualIndex();
    guides.add('guide','guides/a.md','# Start\n\n[jump](b.md#section-22)');
    guides.add('guide','guides/b.md',Array.from({length:23},(_,i)=>'# Section '+i).join('\n'));
    const internal=display(guides.search({query:'jump'}).items[0]);
    const mixedIndex=new ManualIndex();
    mixedIndex.add('api','include/zephyr/controller.h','/** Read a value. */ int port_read(void);');
    mixedIndex.add('doc','doc/test.md',['# I/O','bus [help](https://example.org)','','Board | Value','--- | ---',
      'bus | tx','','~~~c','port_read();','~~~','','another bus','','Device | Mode','--- | ---','rx | **bus**',
      '','> ~~~c','> port_read();','>   port_read(bus);','> ~~~'].join('\n'));
    const start=mixedIndex.search({query:'bus',kind:'doc'}).items[0];
    const mixed=[0,1,2,3,4].map(i=>mixedIndex.occurrence(start,i));
    mixed[0]={...start,windowId:51,markdown:{...start.markdown,ranks:mixedIndex.markdownMatches(start)}};
    const boards=new ManualIndex();
    boards.add('doc','doc/ports.rst',['Ports','=====','','+-------+-------+','| Board | Type  |',
      '+=======+=======+','| k1    | bus   |','|       +-------+','|       | bus   |','+-------+-------+'].join('\n'));
    const shared=display(boards.occurrence(boards.search({query:'bus'}).items[0],1));
    const packet=new ManualIndex();
    const rule='   +'+'---+'.repeat(16);
    packet.add('doc','doc/packet.rst',['Format','======','','.. table:: Record','',rule,
      '   |'+Array.from({length:16},(_,i)=>String(i).padEnd(3)+'|').join(''),rule.replaceAll('-','='),
      '   |'+'value'.padEnd(31)+'|'+'bus'.padEnd(15)+'|'+'flag'.padEnd(15)+'|',rule].join('\n'));
    const bytes=display(packet.search({query:'bus'}).items[0]);
    const markdown=JSON.stringify({bytes,shared,first:display(first),second:display(second),walk,cells,list,plain,rst,target,linked,nested,internal,mixed,
      indented:display(index.occurrence(first,3)),quoted:display(index.occurrence(first,4))}).replaceAll('<','\\u003c');
    const after='<script nonce="'+nonce+'">('+exercise.toString()+')('+markdown+');</script>';
    await fs.writeFile(page,html.replace('<script nonce=',before+'<script nonce=').replace('</body>',after+'</body>'));
    for (const width of [360,860]) {
      const {stdout}=await promisify(execFile)(chrome,['--headless','--disable-gpu','--no-first-run',
        '--user-data-dir='+path.join(dir,'profile'),'--window-size='+width+',700','--dump-dom',pathToFileURL(page).href],
      {windowsHide:true,timeout:15000});
      assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1],'pass');
    }
  });
