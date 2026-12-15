'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {watchConfigure}=require('../extension/configureLog');

test('LLVM crash advice requires a failed last CMake probe in the new log segment',async t=>{
  const build=await fs.mkdtemp(path.join(os.tmpdir(),'zephyr-linker-'));
  t.after(()=>fs.rm(build,{recursive:true,force:true}));
  const dir=path.join(build,'CMakeFiles'),file=path.join(dir,'CMakeConfigureLog.yaml');
  const probe=(message,code)=>'  -\r\n    kind: "try_compile-v1"\r\n    buildResult:\r\n      stdout: |\r\n        '+
    message+'\r\n      exitCode: '+code+'\r\n';
  const crash='clang++: error: ld.lld command failed due to signal (use -v to see invocation)';
  const check=await watchConfigure(build);
  assert.equal(await check(),false);
  await fs.mkdir(dir);
  await fs.writeFile(file,'x'.repeat(100000)+'\n'+probe(crash,1));
  assert.ok(await check());
  const fresh=await watchConfigure(build);
  assert.equal(await fresh(),false,'previous crash cannot explain a new failure');
  await fs.appendFile(file,probe('clang: error: no such file',1));
  assert.equal(await check(),false);
  await fs.appendFile(file,probe(crash.replace('++',''),1));
  assert.ok(await fresh());
  await fs.appendFile(file,probe(crash,0));
  assert.equal(await fresh(),false);
  await fs.writeFile(file,probe(crash,1));
  assert.ok(await fresh(),'recognize a newly truncated log');
});
