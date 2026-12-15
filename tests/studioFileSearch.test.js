'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {studio_file_search}=require('../extension/studioFileSearch');
const {matchingTargets,fuzzy}=require('../extension/media/design/fuzzy');

test('prepublish keeps the same file ranking and prefix candidate collection as the workbench',()=>{
  const {readFileSync}=require('node:fs');
  const source=path=>readFileSync(require.resolve(path),'utf8').replaceAll('\r\n','\n');
  // packageDesign copies design/fuzzy.js over the implementation used in development.
  assert.equal(source('../design/fuzzy'),source('../extension/media/design/fuzzy'));
});

function picker(paths) {
  let loads=0;
  const scope={roots:['project'],nested:[]};
  const files=new studio_file_search({
    scope:()=>scope,
    list:async()=>{loads++;return new Map(paths.map(file=>[file,file]));}
  },uri=>uri);
  const page=(query,offset=0,session=1)=>files.page('project',{session,offset,query});
  return {files,scope,loads:()=>loads,page};
}

test('narrowing, paging and backspacing a file query keep the exact ranks and stable catalog order',async()=>{
  const {files,scope,page,loads}=picker(['abc/main.c','main/y.c','z/main','a/ma_in.c','board/测试𠀀.h',
    ...Array.from({length:80},(_,i)=>'samples/app'+i+'/src/main.c')]);
  await Promise.all([page(''),page('m'),page('main')]);
  const index=await files.snapshot.index;
  for (const term of ['main','main.c','main.c y','ma','main','src\\ma','src/main','src/main.c','src/main.c app7',
    'src/main.c app','a m','main','m','a','测试𠀀','试𠀀','','x','xx','abc','abc main','a b c']) {
    const expected=term?matchingTargets(index,term):index;
    for (const start of [0,32,64]) {
      const result=await page(term,start);
      assert.equal(result.total,expected.length);
      assert.deepEqual(result.files,expected.slice(start,start+32),term);
    }
    assert.ok(files.snapshot.searches.size<=8 && files.snapshot.retained<=2*index.length);
  }
  assert.equal(loads(),1);
  scope.nested.push('project/nested');
  await page('ma');
  await page('ma',0,2);
  assert.equal(loads(),3,'cache never crosses workspace or picker session changes');
  assert.ok(fuzzy('代码\\示例𠀀.h','码/𠀀'));
});

test('a longer term reads only the previous matches and an exact revisit does not rescan',async()=>{
  const {files,page}=picker(['sensor/app.cpp','sub/main.c','x/test.c']);
  await page('sensor');
  const index=await files.snapshot.index;
  const reads=[];
  for (const entry of index) {
    const path=entry.searchable;
    Object.defineProperty(entry,'searchable',{get(){reads.push(path);return path;}});
  }
  assert.equal((await page('sensor/a')).total,1);
  assert.deepEqual(reads,['sensor/app.cpp']);
  reads.length=0;
  await page('SENSOR\\A');
  await page('sensor');
  assert.deepEqual(reads,[]);
  await page('sub');
  assert.equal(reads.length,3,'changing the prefix can recover other files');
});
