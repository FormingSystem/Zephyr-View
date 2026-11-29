'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {archive_references,attach_linked_archives}=require('../extension/studio_linked_libraries');

test('match unresolved source calls to the requesting object and the final live library definition',()=>{
  const archive='/SDK path/libc.a(printf.c.o)';
  const map=[
    'Archive member included to satisfy reference by file (symbol)','',
    archive,'                              app/libapp.a(main.c.obj) (printf)',
    'libc.a(dead.o)                app/libapp.a(main.c.obj) (removed)',
    'Discarded input sections',' .text.removed 0x0 0x24 libc.a(dead.o)','                0x0 removed',
    'Linker script and memory map',' .text.printf','                0x1b40 0x24 '+archive,'                0x1b40 printf',
  ].join('\r\n');
  const symbols=archive_references(map);
  const make=(extra={})=>({lookup:true,name:'printf',direction:'call',targets:[],...extra});
  const calls=[make(),make(),make({targets:[5]}),make({name:'removed'}),make({direction:'indirect'}),make({shadowed:true})];
  const fn={path:'app/src/main.c',uri:'file:///app/src/main.c',calls};
  const other={path:'test/main.c',uri:'file:///test/main.c',calls:[make()],inBuild:false};
  attach_linked_archives([fn,other],symbols,[fn,other]);
  assert.deepEqual(calls.map(c=>c.linkedArchive),['libc.a(printf.c.o)','libc.a(printf.c.o)',undefined,undefined,undefined,undefined]);
  assert.equal(other.calls[0].linkedArchive,undefined);
  const ambiguous={...fn,calls:[make()]};
  attach_linked_archives([ambiguous],symbols,[fn,{...other,inBuild:true}]);
  assert.equal(ambiguous.calls[0].linkedArchive,undefined);
  assert.equal(archive_references(map+'\n .text.printf 0x2200 0x20 other.a(p.o)\n                0x2200 printf').size,0);
  assert.equal(archive_references(map.replace('0x1b40 0x24','0x1b40 0x0')).size,0);
  assert.equal(archive_references(map.replace(archive,'/other SDK/libc.a(printf.c.o)')).size,0);
});
