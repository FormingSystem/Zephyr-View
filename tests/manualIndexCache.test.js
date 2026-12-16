'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ManualIndex}=require('../extension/manualIndex');

test('section paths are lazy, shared by siblings and independent of global ranking',()=>{
  const index=new ManualIndex();
  index.add('guide','driver.md',['# Drivers','## Serial','### Usage','~~~c','tx_write(); rx_read();','~~~',
    '### Status','tx_write','## Radio','### Usage','~~~c','tx_write(); rx_read();','~~~'].join('\n'));
  index.add('doc','driver.rst',['Kernel','######','Semaphores','**********','Usage','=====','tx_write',
    'Mutexes','*******','Usage','=====','tx_write'].join('\n'));
  index.add('api','driver.h','/** Write frame. */ int tx_write(void);\n/** Read. */ int rx_read(void);');
  const req={query:'tx_write'};
  const initial=index.search(req);
  const [api,serial,status]=initial.items;
  assert.equal(api.title,'tx_write');
  assert.equal(serial.parents,status.parents);
  assert.equal(index.sectionPaths.has(serial.parents),false);
  assert.equal(index.search({query:'serial',kind:'guide'}).counts.guide,1,'parents do not expand main search');
  const page=index.resultPage(req,0);
  assert.equal('sectionPath' in page.rows[0],false);
  assert.deepEqual(page.rows.slice(1).map(row=>row.sectionPath),
    ['Drivers › Serial','Drivers › Serial','Drivers › Radio','Kernel › Semaphores','Kernel › Mutexes']);
  const path=index.sectionPaths.get(serial.parents);
  assert.equal(path.key,'drivers › serial');
  assert.equal(index.sectionPath(status.parents),path);
  const filter='KERNEL usage mutexes .rst';
  const located=index.resultPage(req,0,filter,5);
  assert.equal(located.retained,0);
  assert.equal(located.rows[0].at,5);
  assert.equal(index.resultPage(req,0,'#5 '+filter).total,0);
  assert.equal(index.resultPage(req,0,'#6 '+filter).rows[0].line,10);
  assert.deepEqual(index.search({...req,subset:filter}).originalRanks,[5]);
  assert.deepEqual(index.search({...req,within:'driver.md',subset:'Radio Usage'}).originalRanks,[2]);
  assert.equal(index.search(req),initial);
  const examples={...req,kind:'example'};
  index.resultPage(examples,0); // Build the existing exact-name index once.
  const rowFor=index.rowFor.bind(index);
  index.rowFor=id=>{
    assert.equal(typeof id,'number','use section metadata without rebuilding example bodies');
    return rowFor(id);
  };
  const narrowed=index.resultPage(examples,0,'@rx_read RADIO');
  assert.deepEqual(narrowed.rows.map(row=>[row.at,row.sectionPath,row.line]),[[1,'Drivers › Radio',12]]);
  assert.equal(index.resultPage(examples,0,'@RX_READ Radio').total,0);
});

test('revisiting a table hit reuses its absolute preview but not its filter, expanded state or stale text',()=>{
  const index=new ManualIndex();
  index.add('guide','table.md',['# Status','probe in prose','','| Driver | Value |','| --- | --- |',
    ...Array.from({length:200},(_,i)=>'| RX '+i+' | probe |')].join('\n'));
  const [item]=index.search({query:'probe'}).items;
  const preview=index.preview.bind(index);
  let calls=0;
  index.preview=(...args)=>{ calls++; return preview(...args); };
  const scoped=index.occurrence(item,0,false,'@table');
  assert.equal(scoped.narrow.at,0);
  const hit=index.occurrence(item,1);
  assert.equal(hit.point.at,1);
  assert.equal(hit.line,6);
  assert.equal(hit.narrow,undefined);
  assert.equal(calls,1);
  const whole=index.occurrence(item,1,true);
  assert.ok(whole.inSection && !hit.inSection);
  assert.equal(index.occurrence(whole,1),hit);
  assert.equal(calls,2);
  for (let i=2;i<=10;i++) index.occurrence(item,i);
  assert.equal(index.contexts.size,8);
  assert.notEqual(index.occurrence(item,1),hit);
  index.add('api','rx.h','/** Read. */ int probe(void);');
  assert.equal(index.contexts.size,0);
  assert.ok(index.occurrence(item,1).references.includes('probe'));
});

test('manual error pages share filtered positions until the header index changes',()=>{
  const index=new ManualIndex();
  const header=Array.from({length:64},(_,i)=>
    '/** @retval -EBUSY Retry. */ int '+(i%3?'send':'close')+'_'+i+'(void);').join('\n');
  index.add('api','device.h',header);
  const request={kind:'error',query:'EBUSY',subset:'send'};
  const ranking=page=>index.pageRankings.get(index.search({...request,page}).items);
  const first=ranking(0);
  assert.equal(first.ranked.length,64);
  assert.equal(first.ids.length,42);
  const next=ranking(1);
  assert.equal(first.ranked,next.ranked);
  assert.equal(first.original,next.original);
  assert.equal(first.ids,next.ids);
  assert.equal(index.search({...request,page:2}).items.length,2);
  index.add('api','more.h','/** @retval -EBUSY Busy. */ int send_again(void);');
  const updated=ranking(0);
  assert.notEqual(updated.ranked,first.ranked);
  assert.equal(updated.ids.length,43);
  assert.equal(index.search({query:'-EIO',kind:'error'}).counts.error,0);
});

test('hot manual rankings survive churn within the 24-query budget',()=>{
  const index=new ManualIndex();
  index.add('api','device.h','/** Busy. */ int send(void);');
  const hot=index.rank('send');
  const cold=index.rank('busy');
  for (let i=0;i<22;i++) index.rank('item'+i);
  assert.equal(index.rank('send'),hot);
  index.rank('another');
  assert.equal(index.cache.size,24);
  assert.equal(index.rank('send'),hot);
  assert.notEqual(index.rank('busy'),cold);
});

test('in-file phrase matches precede scattered words without renumbering the outline or APIs',()=>{
  const index=new ManualIndex();
  for (const kind of ['guide','doc']) {
    const within=kind+'.md';
    index.add(kind,within,[
      '# First','Locate a shared path to the entry.',
      '# Next','Click **Locate shared entry**.',
      '# Last','Locate shared entry again.',
      '# More','An entry was shared. Locate the thread.'
    ].join('\n'));
    const request={within,query:'locate shared entry'};
    const result=index.search(request);
    assert.deepEqual(result.items.map(row=>row.outline.index),[1,2,0,3]);
    assert.deepEqual(result.items.map(row=>row.line),[4,6,2,8]);
    assert.deepEqual(index.resultPage(request,0).rows.map(row=>row.line),[3,5,1,7]);
    assert.deepEqual(index.search({within}).items.map(row=>row.outline.index),[0,1,2,3]);
  }
  const within='calls.h';
  index.add('api',within,'/** Locate a shared path. */ int one(void);\n/** Locate shared. */ int two(void);');
  assert.deepEqual(index.search({within,query:'locate shared'}).items.map(row=>row.title),['one','two']);
});

test('filtered results reuse recent positions across searches without retaining oversized lists',()=>{
  const index=new ManualIndex();
  index.add('doc','topics.rst','Topic\n=====\nalpha beta gamma delta epsilon');
  const visit=query=>{
    const page=index.resultPage({query,kind:'doc'},0,'topic');
    assert.equal(page.total,1);
    return index.resultFilter;
  };
  const first=visit('alpha');
  const second=visit('beta');
  visit('gamma');
  visit('delta');
  assert.equal(index.resultFilters.size,3);
  assert.equal(visit('alpha'),first);
  visit('epsilon');
  assert.equal(index.resultFilters.has(second.ids),false,'drop the oldest idle set');
  const heavy=Array(22000).fill(0);
  index.resultIndices(heavy,'topic');
  assert.equal(visit('alpha'),first);
  assert.equal(index.resultFilters.has(heavy),false,'an oversized set does not evict smaller ones');
  const mid=Array(12000).fill(0);
  index.resultIndices(mid,'topic');
  index.resultIndices([...mid],'topic');
  visit('gamma');
  assert.equal(index.resultFilters.has(mid),false,'bound aggregate position storage');
  index.add('doc','new.rst','Fresh\n=====\nalpha');
  assert.equal(index.resultFilters.size,0);
  assert.equal(index.resultFilter,undefined);
  assert.notEqual(visit('alpha'),first);
});

test('a shared Markdown window reuses symbol lookups without caching the active example',()=>{
  const index=new ManualIndex();
  index.add('guide','bus.md',['# Bus','CONFIG_BUS transfer','~~~c','transfer(); transfer();',
    '~~~','','~~~c','transfer(); reset_bus();','~~~'].join('\n'));
  index.add('api','tx.h','/** Send. */ void transfer(void);');
  let lookups=0;
  const has=index.symbols.has.bind(index.symbols);
  index.symbols.has=name=>{lookups++;return has(name)};
  const req={kind:'guide',query:'transfer'};
  const first=index.search(req).items[0];
  const initial=lookups;
  assert.ok(initial>0);
  const last=index.occurrence(first,3);
  assert.equal(last.markdown,first.markdown);
  assert.equal(last.examples[0].active,undefined);
  assert.equal(last.examples[1].active,0);
  assert.equal(index.occurrence(first,2).examples[0].active,12);
  assert.equal(lookups,initial);
  assert.deepEqual(last.settings,['CONFIG_BUS']);
  assert.deepEqual(last.examples[1].apis,[{name:'transfer',total:1}]);
  index.add('api','more.h','/** More. */ void transfer(int n);\n/** Reset. */ void reset_bus(void);');
  const updated=index.search(req).items[0];
  assert.ok(lookups>initial);
  assert.deepEqual(updated.examples[1].apis,[{name:'transfer',total:2},{name:'reset_bus',total:1}]);
  assert.ok(updated.references.includes('reset_bus'));
});

test('RST reading keeps eight windows, isolating example syntax and invalidating API links',()=>{
  const index=new ManualIndex();
  const long=Array.from({length:90},(_,i)=>'* Sensor '+i+' **device_ready**').join('\n');
  index.add('doc','bus.rst','Device\n======\n\ndevice_ready\n\n'+long+'\n\n.. code-block:: c\n\n   device_ready();');
  const query={kind:'doc',query:'device_ready'};
  const entry=index.search(query).items[0];
  const last=index.occurrence(entry,91);
  assert.equal(last.markdown,entry.markdown);
  assert.equal(last.clipped,undefined);
  assert.equal(last.examples[0].active,0);
  assert.equal(entry.examples[0].active,undefined);
  assert.equal(index.markdownMatches(last).matches.length,92);
  assert.equal(index.markScope(last,index.markdownMatches(last),'Sensor').ids.length,90);
  const directive=index.search({kind:'doc',query:'code-block'}).items[0];
  assert.notEqual(directive.markdown,last.markdown);
  assert.equal(directive.examples,undefined);
  assert.equal(index.occurrence(entry,12).markdown,entry.markdown);
  index.add('api','tx.h','/** Ready. */ int device_ready(void);');
  assert.equal(index.rstWindows.size,0);
  const changed=index.search(query).items[0];
  assert.notEqual(changed.markdown,entry.markdown);
  assert.deepEqual(changed.references,['device_ready']);
  assert.deepEqual(changed.examples[0].apis,[{name:'device_ready',total:1}]);
  index.add('doc','more.rst',long+'\n'+long);
  const wide=index.search({...query,within:'more.rst'}).items[0];
  for (let i=40;i<58;i++) {
    const current=index.occurrence(wide,i);
    assert.equal(current.preview.slice(current.point.offset,current.point.offset+12),'device_ready');
  }
  assert.equal(index.rstWindows.size,8);
});
