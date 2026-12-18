'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {downloadFile} = require('../extension/downloadFile');

const resource = {url:'https://example.org/a',sha256:createHash('sha256').update('data').digest('hex')};

test('stream, report progress, verify and preserve existing files',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tools-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const out=path.join(dir,'tool.exe'), reports=[];
  const request=async url=>url===resource.url ? Response.redirect('https://cdn.example.org/b') :
    new Response('data',{headers:{'Content-Length':4}});
  await downloadFile(resource,out,{request,onProgress:(...progress)=>reports.push(progress)});
  assert.deepEqual(reports,[[4,4]]);
  await fs.writeFile(out,'user');
  await assert.rejects(downloadFile(resource,out,{request}),{code:'EEXIST'});
  assert.equal(await fs.readFile(out,'utf8'),'user');
  assert.deepEqual(await fs.readdir(dir),['tool.exe']);
});

test('fail closed and remove partials on corruption, downgrades, cancellation and oversized downloads',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tools-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const out=path.join(dir,'tool.exe');
  for (const request of [async()=>new Response('bad'),async()=>Response.redirect('http://example.org/'),
    async()=>new Response('data',{headers:{'Content-Length':2**31}}),async()=>new Response('bad',{status:404})])
    await assert.rejects(downloadFile(resource,out,{request}));
  const stop=new AbortController();
  await assert.rejects(downloadFile(resource,out,{request:async()=>new Response('data'),signal:stop.signal,
    onProgress:()=>stop.abort()}),{name:'AbortError'});
  assert.deepEqual(await fs.readdir(dir),[]);
});
