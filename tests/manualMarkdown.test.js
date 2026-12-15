'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {ManualIndex,collect}=require('../extension/manualIndex');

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

test('both bundled guide editions keep tables, image paths, links and complete code examples searchable',async()=>{
  for (const chinese of [true,false]) {
    const extension=path.resolve(__dirname,'../extension');
    const index=new ManualIndex();
    await collect(index,{extension,chinese},()=>{});
    const query=chinese?'线程练习':'Thread tutorial';
    const task=index.search({kind:'guide',query}).items.find(row=>row.file.startsWith('GETTING_STARTED'));
    assert.ok(task.markdown.tokens.some(t=>t.tag==='table'));
    assert.ok(task.markdown.links.some(href=>href.includes('threads.')));
    const sample=index.search({kind:'guide',query:'sequence_errors'}).items.find(row=>row.file.includes('threads.'));
    assert.ok(sample.examples.some(block=>block.code.includes('sequence_errors')));
    const animation=index.search({kind:'guide',query:'program-authoring'}).items[0];
    assert.ok(animation.markdown.images.some(url=>url.includes('program-authoring')));
  }
});
