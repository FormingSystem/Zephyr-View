'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {ManualIndex}=require('../extension/manualIndex');
const {cellLabel}=require('../extension/manualMarkdown');

test('Chinese punctuation ends a label without swallowing the next word or moving search hits',()=>{
  const index=new ManualIndex(),file='doc/power.md';
  const lines=[
    '# **电源管理（PM）**指示','',
    '**原文注意：**这个接口返回 K_PM。**注意：**Arm 也支持。','',
    '先**读 *配置* 及 `K_PM`（PM）**再**[查看**同步（PM）**章节](next.md)**确认。','',
    '点**`K_PM`**检查，点**… N 层**查看。','',
    '| **注意：**时钟 | 名称 |','| --- | --- |','| **电源（PM）**唤醒 | K_PM |'
  ];
  index.add('doc','doc/next.md','# 下一节');
  index.add('doc',file,lines.join('\r\n'));
  const item=index.search({within:file,query:'K_PM'}).items[0];
  const tokens=item.markdown.tokens;
  assert.equal(item.title,'电源管理（PM）指示');
  assert.equal(cellLabel('**注意：**时钟',{}),'注意：时钟');
  const labels=tokens.flatMap((token,i)=>token.tag==='strong' && token.nesting===1
    ? [tokens[i+1].text ?? tokens[i+1].tag] : []);
  assert.deepEqual(labels,
    ['电源管理（PM）','原文注意：','注意：','读 ','a','同步（PM）','K_PM','… N 层','注意：','电源（PM）']);
  assert.ok(tokens.some(t=>t.text==='这个接口返回 K_PM。'));
  assert.ok(tokens.some(t=>t.text==='Arm 也支持。'));
  assert.ok(tokens.some(t=>t.tag==='em'));
  assert.equal(tokens.find(t=>t.chapter).chapter.file,'doc/next.md');
  assert.equal(tokens.filter(t=>t.tag==='code' && t.text==='K_PM').length,2);
  for (const {offset,text} of tokens) {
    if (!text) continue;
    assert.equal(item.preview.slice(offset,offset+text.length),text);
  }
  const offsets=tokens.filter(t=>t.text?.includes('K_PM')).map(t=>t.offset+t.text.indexOf('K_PM'));
  for (const [i,line] of [3,5,7,11].entries()) {
    const hit=index.occurrence(item,i);
    assert.equal(hit.line,line);
    assert.equal(hit.point.column,lines[line-1].indexOf('K_PM'));
    assert.equal(hit.point.offset,offsets[i]);
  }
});

test('literal double stars, C pointers and ordinary Markdown keep their original meaning',()=>{
  const index=new ManualIndex(),file='doc/literals.md';
  const code='char **argv; /* **注意：**这只是注释 */';
  index.add('doc',file,[
    '# 示例','','\\*\\*注意：\\*\\*原样','', '`**注意：**原样`','',
    '~~~c',code,'~~~','','**未配对的文字。','','English **valid** text, **label:**suffix and **wait…**here.'
  ].join('\n'));
  const item=index.search({within:file,query:''}).items[0];
  const tokens=item.markdown.tokens;
  assert.equal(tokens.filter(t=>t.tag==='strong' && t.nesting===1).length,1);
  assert.ok(tokens.some(t=>t.text==='valid'));
  assert.ok(tokens.some(t=>t.tag==='code' && t.text==='**注意：**原样'));
  assert.equal(item.examples[0].code,code);
  const prose=tokens.filter(t=>!t.tag).map(t=>t.text).join('');
  assert.ok(prose.includes('**注意：**原样'));
  assert.ok(prose.includes('**未配对的文字。'));
  assert.ok(prose.includes('**label:**suffix and **wait…**here.'));
});
