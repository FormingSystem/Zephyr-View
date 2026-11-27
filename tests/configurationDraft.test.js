'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {acknowledge_draft, draft_diff} = require('../extension/media/configuration_draft');

test('review includes only changed lines with the line numbers from each side', () => {
  const before = ['header', 'CONFIG_FOO=y', 'keep', 'drop', 'end', ''].join('\r\n');
  const after = ['header', 'CONFIG_FOO=n', 'CONFIG_BAR=y', 'keep', 'end', ''].join('\r\n');
  const changes = draft_diff(before,after);
  assert.deepEqual(changes.rows(0,32),[
    {added:false,line:2,text:'CONFIG_FOO=y'}, {added:true,line:2,text:'CONFIG_FOO=n'},
    {added:true,line:3,text:'CONFIG_BAR=y'}, {added:false,line:4,text:'drop'}
  ]);
  assert.equal(changes.count,4);
  assert.equal(draft_diff(before,before).count,0);
  assert.deepEqual(draft_diff('','hello').rows(0,1),[{added:true,line:1,text:'hello'}]);
});

test('large diffs can be paged without rendering the original file', () => {
  const lines = Array.from({length:120},(_,i)=>'CONFIG_SYMBOL_'+i+'=y');
  const changes = draft_diff('old',lines.join('\n'));
  assert.equal(changes.count,121);
  assert.deepEqual(changes.rows(32,32).map(row=>row.line),lines.slice(31,63).map((_,i)=>i+32));
  assert.deepEqual(changes.rows(120,32),[{added:true,line:120,text:lines[119]}]);
  assert.deepEqual(changes.rows(121,32),[]);
});

test('acknowledgement clears only the saved revision and rebases typing during the write', () => {
  const file='prj.conf', saved={file,base:'one',text:'saved'};
  const drafts = new Map([[file,{base:'one',original:'first',text:'new typing'}],['other',{text:'keep'}]]);
  acknowledge_draft(drafts,saved,'two');
  assert.deepEqual(drafts.get(file),{base:'two',original:'saved',text:'new typing'});
  acknowledge_draft(drafts,saved,'old reply');
  assert.equal(drafts.get(file).base,'two');
  acknowledge_draft(drafts,{file,base:'two',text:'new typing'},'three');
  assert.deepEqual([...drafts.keys()],['other']);
});
