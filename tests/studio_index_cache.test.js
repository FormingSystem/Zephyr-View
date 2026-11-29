'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const {test}=require('node:test');
const {inspect_buffer,max_bytes}=require('../extension/liveSourceGraph');
const {studio_index_cache}=require('../extension/studio_index_cache');

function uri(file) {
  return {scheme:'file',authority:'',fsPath:file,toString:()=>pathToFileURL(file).href};
}
const digest=value=>createHash('sha256').update(value).digest('hex');
const sample=name=>inspect_buffer('file.c','int '+name+'(void) { return 0; }').graph;

async function fixture(t) {
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const run=await fs.mkdtemp(path.join(cache,'project-index-test-'));
  t.after(()=>fs.rm(run,{recursive:true,force:true}));
  const folder=uri(path.join(run,'workspace')),source=uri(path.join(folder.fsPath,'app.c'));
  await fs.mkdir(folder.fsPath);
  const store=new studio_index_cache(folder,()=>true);
  return {run,folder,source,store};
}

test('cache reuse is scoped to the source URI, saved revision and workspace',async t=>{
  const {folder,source,store}=await fixture(t),value=sample('hello'),revision=digest('a');
  assert.equal(await store.read(source,revision),undefined);
  assert.equal(await store.write(source,revision,value),true);
  const another=new studio_index_cache(folder,()=>true);
  assert.deepEqual(await another.read(source,revision),JSON.parse(JSON.stringify(value)));
  assert.equal(await store.read(source,digest('different source')),undefined);
  assert.equal(await store.read(uri(path.join(folder.fsPath,'different.c')),revision),undefined);
  const second=await fixture(t);
  assert.equal(await second.store.read(source,revision),undefined);
});

test('racing windows publish complete entries; damaged entries are rebuilt in place',async t=>{
  const {folder,source,store}=await fixture(t);
  const other=new studio_index_cache(folder,()=>true);
  const graphs=[sample('first'),sample('second')],hashes=[digest('first'),digest('second')];
  const writes=await Promise.all(Array.from({length:8},(_,i)=>(i%2?store:other).write(source,hashes[i%2],graphs[i%2])));
  assert.ok(writes.some(Boolean));
  const observed=await Promise.all(hashes.map(hash=>store.read(source,hash)));
  assert.equal(observed.filter(Boolean).length,1);
  const winner=observed.findIndex(Boolean);
  assert.deepEqual(observed[winner],JSON.parse(JSON.stringify(graphs[winner])));
  const service=path.join(folder.fsPath,'.cache','zephyr-view');
  const [version]=await fs.readdir(service),dir=path.join(service,version);
  const names=await fs.readdir(dir);
  assert.equal(names.length,1,'temporary files survived the writers');
  const file=path.join(dir,names[0]),damaged=await fs.readFile(file);
  damaged[damaged.length-3]^=1;
  await fs.writeFile(file,damaged);
  assert.equal(await other.read(source,hashes[winner]),undefined);
  assert.ok(await other.write(source,hashes[0],graphs[0]));
  assert.ok((await store.read(source,hashes[0])).symbols.some(symbol=>symbol.name==='first'));
});

test('untrusted, remote and obstructed cache paths leave project analysis available',async t=>{
  const {folder,source,store}=await fixture(t),graph=sample('main'),revision=digest('test');
  let trusted=false;
  const trust=new studio_index_cache(folder,()=>trusted);
  const remote={...folder,scheme:'vscode-remote'},other=new studio_index_cache(remote,()=>true);
  assert.equal(await trust.write(source,revision,graph),false);
  assert.equal(await other.write(source,revision,graph),false);
  assert.equal(await store.write(remote,revision,graph),false);
  assert.equal(await store.write(source,'../wrong',graph),false);
  assert.deepEqual(await fs.readdir(folder.fsPath),[]);
  const blocked=path.join(folder.fsPath,'.cache');
  await fs.writeFile(blocked,'owned by user');
  trusted=true;
  assert.equal(await trust.read(source,revision),undefined);
  assert.equal(await trust.write(source,revision,graph),false);
  assert.equal(await fs.readFile(blocked,'utf8'),'owned by user');
});

test('a cache directory redirected outside the project is not read or modified',async t=>{
  const {run,folder,source,store}=await fixture(t),revision=digest('a'),graph=sample('main');
  assert.ok(await store.write(source,revision,graph));
  const owned=path.join(folder.fsPath,'.cache'),outside=path.join(run,'outside');
  await fs.rename(owned,outside);
  await fs.symlink(outside,owned,process.platform==='win32'?'junction':'dir');
  assert.equal(await store.read(source,revision),undefined);
  assert.equal(await store.write(source,digest('b'),sample('changed')),false);
  await fs.unlink(owned);await fs.rename(outside,owned);
  assert.deepEqual(await store.read(source,revision),JSON.parse(JSON.stringify(graph)));
});

test('project mode reads large input and every relation and symbol while other callers keep their bounds',()=>{
  const functions=Array.from({length:1008},(_,i)=>'int f'+i+'(void) { helper(); return 0; }').join('\n');
  const dense=inspect_buffer('a.c',functions).graph;
  assert.equal(dense.symbols.length,1000);assert.equal(dense.calls.length,1000);assert.equal(dense.omitted,16);
  const big='/*'+'z'.repeat(max_bytes)+'*/\n'+functions;
  assert.equal(inspect_buffer('a.c',big).issue,'size');
  const all=inspect_buffer('a.c',big,{unlimited:true}).graph;
  assert.equal(all.symbols.length,1008);assert.equal(all.calls.length,1008);assert.equal(all.omitted,0);
  assert.equal(all.symbols.at(-1).name,'f1007');
});
