'use strict';

// node tools/build_manual_fields_zh.cjs <zephyr_docs> <zephyr-source-root> [output.gz]
// Read the same Apache-2.0 translations as build_manual_api_zh.py. Only the
// resulting data is shipped. No workspace paths are included in the archive.
const fs=require('node:fs');
const path=require('node:path');
const {gzipSync}=require('node:zlib');
const {ManualIndex}=require('../extension/manualIndex');
const {contractKey}=require('../extension/manualApiFields');

function clean(text) {
  const plain=text.replace(/\x60([^\x60]+)\x60/g,'$1')
    .replace(/（[A-Za-z][A-Za-z ,.'/-]*）/g,s=>/[a-z]{2}/.test(s) ? '' : s)
    .trim();
  if (plain.length>280 || !/\p{Script=Han}/u.test(plain) ||
      /原文|译注|https?:|[\x60<>\\|]|\]\(|[A-Za-z][a-z]{2,} [a-z]{2,}/.test(plain)) return;
  return plain;
}

function canonical(signature) {
  // Doxygen suppresses implementation qualifiers. Keep the full parameter
  // names, pointer levels, sizes and types for matching.
  return signature.replace(/\b(?:__syscall(?:_always_inline)?|static|inline|extern)\b/g,'')
    .replace(/\b__attribute_nonnull\([^)]*\)/g,'').replace(/[;\s]/g,'');
}

function translatedContract(section) {
  const name=section.match(/^\x60([A-Za-z_]\w*)\(\)\x60\n/)?.[1];
  const prototype=section.match(/^\x60{3}c\n([^\x60]+)\n\x60{3}/m)?.[1];
  if (!name || !prototype || !prototype.includes(name)) return;
  const record={prototype:canonical(prototype),params:new Map(),values:new Map()};
  let table;
  for (const line of section.split('\n')) {
    if (line.startsWith('>') || line.startsWith('<a id=')) break;
    if (line.startsWith('**')) {
      table=undefined;
      if (line==='**参数（Parameters）**') table=record.params;
      if (line==='**返回值（Return Values）**') table=record.values;
      const result=line.match(/^\*\*返回值?（Returns）\*\*：(.+)$/);
      if (result) record.result=clean(result[1]);
    }
    if (!table) continue;
    const row=line.match(/^\| \x60(?:\[(?:in|out|in,\s*out)\]\s*)?(-?\w+)\x60 \| (.+) \|$/i);
    if (!row) continue;
    const value=clean(row[2]);
    if (!value) continue;
    if (table.has(row[1])) return;
    table.set(row[1],value);
  }
  return {name,record};
}

function readTranslations(root) {
  const inventory=JSON.parse(fs.readFileSync(path.join(root,'inventory.json'),'utf8').replace(/^\uFEFF/,''));
  const entries=new Map();
  for (const entry of inventory.records) {
    if (entry.status!=='translated' || !/^doxygen\/html\/(?:group__\w+|\w+_8h)\.html$/.test(entry.path)) continue;
    const file=fs.realpathSync(path.resolve(root,entry.translation));
    const relative=path.relative(root,file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || path.extname(file)!=='.md')
      throw Error('Invalid API translation path: '+entry.translation);
    const text=fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');
    const header=text.split('\n# ',1)[0];
    if (!header.includes('<!-- SPDX-License-Identifier: Apache-2.0 -->') ||
        !header.split('\n').includes('source_url: '+entry.source_url)) continue;
    for (const section of text.split(/^#+ +/m)) {
      const parsed=translatedContract(section);
      if (!parsed) continue;
      // Treat duplicate names as ambiguous even if their signatures match.
      entries.set(parsed.name,entries.has(parsed.name) ? null : parsed.record);
    }
  }
  return entries;
}

// These additions were checked against exactly these Zephyr 4.5.0 header
// comments. Regenerating with a different header cannot propagate them.
const reviewed=new Map([
  ['tky5dJBg2HTt8VsTM7PZgGy3cfS5FDMnrgJulOULnOw',{
    brief:'获取互斥锁。同一线程再次加锁会立即成功，持锁计数加一。',
    notes:['@warning 中断中禁止加锁。锁被持有或仍有线程等待时，不得释放或复用其存储空间。'],
    values:[['0','已获得互斥锁。'],['-EBUSY','另一线程持有锁，调用者选择不等待。'],['-EAGAIN','等待互斥锁超时。']]
  }],
  ['xvrvF_B15su_ZSo1G2lEgMq8c8DmdiAPNPf6HxW-IqE',{
    values:[['0','已取得信号量。'],['-EBUSY','信号量不可用，调用者选择不等待。'],
      ['-EAGAIN','等待超时，或等待期间信号量被重置。']]
  }],
  ['vEogh_n3L05K9wYfAVyPxssi7rkSwaTrki_2dveqNng',{
    brief:'从指定的堆分配内存。分配的地址按指针大小的整数倍对齐。',
    result:'成功时返回内存地址，等待时间内未能完成分配则返回 NULL。'
  }],
  ['fUSEh3PdoOqPOZchMW6uvzYYKzVDtrz0G6hwZN1BfZk',{
    values:[['0','分配成功，*mem 指向内存块的起始地址。'],['-ENOMEM','无可用内存块，调用者选择不等待。'],
      ['-EAGAIN','等待内存块超时。']]
  }],
  ['W2gB7eiyygLBqMw9RLzQ3bLgo-kq5ljjhmW3z0FnerM',{
    brief:'查询指定线程的栈中尚未使用的字节数。',
    notes:['@note 用户线程须拥有目标线程对象的访问权限。启用 CONFIG_NO_UNUSED_STACK_INSPECTION 时，在特权模式下检查当前线程的栈会失败。'],
    params:[['thread','要检查的线程。'],['[out] unused_ptr','用于接收未使用栈空间的字节数。']],
    values:[['0','查询成功。'],['-EBADF','用户模式下线程对象无效。'],['-EPERM','用户模式下没有线程对象的访问权限。'],
      ['-ENOTSUP','硬件策略禁止检查。'],
      ['-EINVAL','用户模式下线程尚未初始化或已经退出，或启用 CONFIG_THREAD_STACK_MEM_MAPPED 时栈未映射。'],
      ['-EFAULT','用户模式下 unused_ptr 的地址无效。']]
  }]
]);

function fieldsFor(row,translation) {
  const signature=row.body.slice(0,row.signatureLength);
  const comment=row.body.slice(row.signatureLength+2);
  const key=contractKey(signature,comment);
  const matched=translation && canonical(signature)===translation.prototype;
  const extra=reviewed.get(key);
  if (!matched && !extra) return;
  const notes=[];
  if (row.isr && /^[@\\]note @a timeout must be set to K_NO_WAIT if called from ISR\.$/m.test(comment))
    notes.push('@note 从中断调用时，timeout 必须为 K_NO_WAIT。');
  if (/^[@\\]note When CONFIG_MULTITHREADING=n any @a timeout is treated as K_NO_WAIT\.$/m.test(comment))
    notes.push('@note CONFIG_MULTITHREADING=n 时，所有等待参数均按 K_NO_WAIT 处理。');
  const fields={key};
  if (notes.length) fields.notes=notes;
  if (matched) {
    const params=[],values=[];
    for (const tag of comment.matchAll(/^[@\\](param|retval)\s*(\[(?:in|out|in,\s*out)\])?\s+(-?\w+)\b/gm)) {
      const [,kind,direction,label]=tag;
      if (kind==='param' && translation.params.has(label))
        params.push([(direction ? direction+' ' : '')+label,translation.params.get(label)]);
      if (kind==='retval' && translation.values.has(label) && (!label.startsWith('-E') || row.errors?.has(label)))
        values.push([label,translation.values.get(label)]);
    }
    if (params.length) fields.params=params;
    if (values.length) fields.values=values;
    if (translation.result && /^[@\\]returns?\s/m.test(comment)) fields.result=translation.result;
  }
  Object.assign(fields,extra);
  return Object.keys(fields).length>1 ? fields : undefined;
}

function build(source,root) {
  const translations=readTranslations(fs.realpathSync(source));
  const base=path.join(root,'include','zephyr');
  const index=new ManualIndex();
  for (const name of fs.readdirSync(base,{recursive:true}).sort()) {
    if (!name.endsWith('.h')) continue;
    const text=fs.readFileSync(path.join(base,name),'utf8');
    if (!/SPDX-License-Identifier: Apache-2\.0\b/.test(text.slice(0,1800))) continue;
    index.add('api',name,text);
  }
  if (index.partial) throw Error('Incomplete header index');
  const entries=new Map();
  for (const row of index.rows) {
    const fields=fieldsFor(row,translations.get(row.title));
    if (!fields) continue;
    if (!entries.has(row.title)) entries.set(row.title,fields);
    else if (entries.get(row.title)?.key!==fields.key) entries.set(row.title,null);
  }
  return Object.fromEntries([...entries].filter(([,fields])=>fields)
    .sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0));
}

if (require.main===module) {
  const [source,root,output=path.resolve(__dirname,'../extension/manual/api-fields-zh-cn.json.gz')]=process.argv.slice(2);
  if (!source || !root) throw Error('Supply the translation directory and Zephyr source root.');
  const entries=build(source,root);
  if (!Object.keys(entries).length) throw Error('No matching API fields');
  fs.writeFileSync(output,gzipSync(JSON.stringify(entries),{level:9}));
  console.log('Chinese API field sets:',Object.keys(entries).length);
}

module.exports={build,fieldsFor,translatedContract};
