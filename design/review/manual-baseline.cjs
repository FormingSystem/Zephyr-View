'use strict';

// node design/review/manual-baseline.cjs <zephyr-source-root>
// Read only. Run with the same extension dependencies as the manual worker.
const fs=require('node:fs/promises');
const path=require('node:path');
const {ManualIndex,collect}=require('../../extension/manualIndex');
const extension=path.resolve(__dirname,'../../extension');

function queries(index) {
  const count=(kind,query,within)=>index.search({kind,query,within}).counts[kind];
  const terms=['k_mutex_lock','k_mutex_lock()','k_mutex_lock() 返回值','k_mutex_lok',
    '互斥锁超时','互斥锁 超时','串口中断','串口 中断','消息队列','如何分配内存',
    '内存分配','动态内存分配','内存堆','memory allocation','how to allocate memory'];
  // Report the first matching row in the full All ranking, not just page one.
  function ranks(query,article,symbol) {
    const rows=index.rank(query.toLowerCase()).all.map(id=>index.rows[id]);
    const position=predicate=>rows.findIndex(predicate)+1 || null;
    return {all:rows.length,first:rows[0]?.title ?? null,
      article:position(r=>r.file===article),api:position(r=>r.kind==='api' && r.title===symbol)};
  }
  const mutex=q=>ranks(q,'doc/kernel/services/synchronization/mutexes.rst','k_mutex_lock');
  const heap=q=>ranks(q,'doc/kernel/memory_management/heap.rst','k_heap_alloc');
  return {
    all:Object.fromEntries(terms.map(q=>[q,count('all',q)])),
    rank1Based:{互斥锁:mutex('互斥锁'),互斥量:mutex('互斥量'),mutex:mutex('mutex'),
      内存分配:heap('内存分配'),'memory allocation':heap('memory allocation')},
    error:Object.fromEntries(['-EBUSY','-EINVAL','-EBUSY k_mutex_lock','k_mutex_lock -EBUSY']
      .map(q=>[q,count('error',q)])),
    dependency:{CONFIG_NVMEM:count('dependency','CONFIG_NVMEM')},
    mutexLockInMemoryIndex:count('doc','k_mutex_lock','doc/kernel/memory_management/index.rst')
  };
}

function declarations(index) {
  const api=index.rows.filter(row=>row.kind==='api');
  const errors=api.flatMap(row=>row.errors ? [...row.errors.values()] : []);
  const timed=api.filter(row=>row.isr && /\bk_timeout_t\b/.test(row.body.slice(0,row.signatureLength)));
  return {
    total:api.length,translated:api.filter(r=>r.edition==='api').length,
    missing:api.filter(r=>r.edition==='missing').length,
    taggedBusy:api.filter(r=>r.errors?.has('-EBUSY')).length,
    taggedNvmem:api.filter(r=>r.dependencies?.some(d=>d.name==='CONFIG_NVMEM')).length,
    errors:errors.length,withReason:errors.filter(e=>e.reason.trim()).length,
    isr:api.filter(r=>r.isr).length,isrWithTimeout:timed.length,
    mentionsNoWait:timed.filter(r=>/\bK_NO_WAIT\b/.test(r.body)).length
  };
}

// Follow the same first destination as a click on a header count.
function headerTopics(index) {
  const groups=index.search({kind:'catalog'}).catalog.groups;
  const starts=[];
  for (const {id:topic} of groups.filter(g=>g.id.startsWith('api.'))) {
    const {facets}=index.search({kind:'catalog',topic}).catalog;
    for (const {id:subtopic} of facets) {
      const [entry]=index.search({kind:'catalog',topic,subtopic}).catalog.entries;
      if (!entry) continue;
      const row=index.rows[index.sources.get(entry.file).start+entry.index];
      starts.push({topic,subtopic,file:entry.file,first:row.title,missing:row.edition==='missing'});
    }
  }
  return {total:starts.length,missing:starts.filter(x=>x.missing).length,
    sync:starts.find(x=>x.topic==='api.kernel' && x.subtopic==='sync')};
}

// Reproduce the Webview's line-based field recognition using the same header twice.
async function lineEndings(root) {
  const file='include/zephyr/kernel.h';
  const text=await fs.readFile(path.join(root,file),'utf8');
  function fieldCount(eol) {
    const index=new ManualIndex();
    index.add('api',file,text.replace(/\r?\n/g,eol));
    const lock=index.rows.find(row=>row.title==='k_mutex_lock');
    return lock?.body.split('\n').filter(line=>/^\s*[@\\](?:param|retval)\b(.*)$/.test(line)).length ?? null;
  }
  return {crlf:fieldCount('\r\n'),lf:fieldCount('\n')};
}

function documents(index) {
  const docs=[...index.sources.values()].filter(s=>s.kind==='doc' && s.count);
  let sections=0, headingOnly=0, headingOnlyFirst=0, images=0, clipped=0;
  let filesWithHeadingOnly=0, filesWithImages=0;
  const onlyHeadings={};
  for (const source of docs) {
    const previousHeadings=headingOnly, previousImages=images;
    for (let offset=0;offset<source.count;offset++) {
      const id=source.start+offset;
      const row=index.rows[id];
      sections++;
      // Same opening-section rule as readingStart in manualCatalog.js.
      const empty=row.markdown ? row.markdown.ranges.every(range=>range.heading)
        : !row.body.replace(/^[^\n]+\n([=~^*#"+_-])\1{2,}\s*/, '').trim();
      if (empty) {
        headingOnly++;
        if (offset===(source.firstHeading ?? 0)) headingOnlyFirst++;
      }
      // Count rendered image references, not text such as ".. image::" in code samples.
      const item=index.preview(id,'',0,undefined,undefined,{whole:true});
      images+=item.markdown?.images?.length ?? 0;
      if (item.clipped) clipped++;
    }
    if (headingOnly>previousHeadings) filesWithHeadingOnly++;
    if (images>previousImages) filesWithImages++;
    if (headingOnly-previousHeadings===source.count) onlyHeadings[index.rows[source.start].file]=source.count;
  }
  return {files:docs.length,sections,headingOnly,headingOnlyFirst,filesWithHeadingOnly,onlyHeadings,
    images,filesWithImages,clipped};
}

async function baseline(root,chinese) {
  const index=new ManualIndex();
  await collect(index,{root,extension,chinese},()=>{});
  return {files:index.files,rows:index.rows.length,partial:index.partial,
    declarations:declarations(index),documents:documents(index),queries:queries(index),
    headerTopics:headerTopics(index)};
}

async function main() {
  if (process.argv.length!==3) throw Error('Usage: node design/review/manual-baseline.cjs <zephyr-source-root>');
  const root=path.resolve(process.argv[2]);
  for (const dir of ['doc','include/zephyr']) {
    if (!(await fs.stat(path.join(root,dir))).isDirectory()) throw Error('Missing directory: '+dir);
  }
  const report={extension:require('../../extension/package.json').version,mutexFields:await lineEndings(root),
    zh:await baseline(root,true),en:await baseline(root,false)};
  console.log(JSON.stringify(report,null,2));
}

main().catch(error=>{console.error(error.message);process.exitCode=1;});
