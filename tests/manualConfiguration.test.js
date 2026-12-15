'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const fs=require('node:fs/promises');
const path=require('node:path');
const {ManualConfiguration,configurationSource,settingName}=require('../extension/manualConfiguration');

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'zv-settings-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:80}));
  const buildDir={scheme:'file',fsPath:path.join(root,'build','main')};
  const file=path.join(buildDir.fsPath,'zephyr','.config');
  await fs.mkdir(path.dirname(file),{recursive:true});
  const target={zephyrBase:root,generated:true,buildDir,app:{fsPath:path.join(root,'hello')},
    board:'test/a',system:{root:path.dirname(buildDir.fsPath),cache:new Map([['ZEPHYR_BASE',root]])}};
  return {root,target,setup:{cacheStatus:'current'},file};
}

test('manual configuration source rejects unmatched, failed and incomplete builds',async t=>{
  const snapshot=await fixture(t);
  const source=()=>configurationSource(snapshot,snapshot.root);
  assert.equal((await source()).file,snapshot.file,'use the resolved main image');
  assert.equal(await configurationSource(snapshot,path.dirname(snapshot.root)),undefined);
  for (const diff of [{cacheStatus:'conflict'},{readiness:{build:['configureFailed']}}]) {
    assert.equal(await configurationSource({...snapshot,setup:{...snapshot.setup,...diff}},snapshot.root),undefined);
  }
  for (const diff of [{generated:false},{conflictingRunnerMetadata:true},{zephyrBase:''},
    {buildDir:{scheme:'untitled'}},{system:{cache:new Map([['ZEPHYR_BASE',path.dirname(snapshot.root)]])}}]) {
    assert.equal(await configurationSource({...snapshot,target:{...snapshot.target,...diff}},snapshot.root),undefined);
  }
  for (const text of ['CONFIG_', 'CONFIG_A || CONFIG_B','CONFIG_A=1','preCONFIG_X','../CONFIG_A']) {
    assert.equal(settingName(text),undefined);
  }
  assert.equal(settingName(' CONFIG_SERIAL '),'CONFIG_SERIAL');
});

test('one lazy settings index supports repeated mixed queries, masking and watcher invalidation',async t=>{
  const snapshot=await fixture(t);
  const lines=['CONFIG_SERIAL=y','  # CONFIG_LOG is not set','CONFIG_TEST="a # b"','CONFIG_API_KEY="hidden"',
    'CONFIG_SPEED=0x20','CONFIG_COUNT=1','CONFIG_COUNT=2','CONFIG_BAD=1 extra','CONFIG_foo=2'];
  for (let i=0;i<8000;i++) lines.push('CONFIG_SAMPLE_'+i+'='+i);
  await fs.writeFile(snapshot.file,lines.join('\r\n'));
  let changes=0,disposed=0,notify;
  const workspace={isTrusted:false,createFileSystemWatcher(pattern){
    assert.equal(pattern.base,snapshot.target.buildDir);
    assert.equal(pattern.glob,'zephyr/.config');
    return {onDidChange(fn){notify=fn;},onDidCreate(){},onDidDelete(){},dispose(){disposed++;}};
  }};
  const index=new ManualConfiguration({workspace,RelativePattern:class {
    constructor(base,glob) {this.base=base;this.glob=glob;}
  }},()=>changes++);
  const current=await configurationSource(snapshot,snapshot.root);
  index.select(current);
  assert.equal((await index.lookup('CONFIG_SERIAL')).state,'unavailable');
  assert.equal(index.cache,undefined);
  assert.equal(notify,undefined);
  workspace.isTrusted=true;
  assert.equal((await index.lookup('config_serial')).value,'y');
  const first=index.cache;
  assert.equal(index.select({...current}),false);
  assert.deepEqual(await index.lookup('CONFIG_LOG'),{name:'CONFIG_LOG',line:2,column:4,state:'found',value:'n',
    app:'hello',board:'test/a'});
  const hidden=await index.lookup('CONFIG_API_KEY');
  assert.equal(hidden.value,undefined);
  assert.equal(hidden.state,'hidden');
  assert.equal((await index.lookup('CONFIG_TEST')).value,'"a # b"');
  assert.equal((await index.lookup('CONFIG_foo')).value,'2');
  assert.equal((await index.lookup('CONFIG_SPEED')).value,'0x20');
  assert.equal((await index.lookup('CONFIG_COUNT')).state,'ambiguous');
  assert.equal((await index.lookup('CONFIG_BAD')).state,'ambiguous');
  assert.equal((await index.lookup('CONFIG_UNKNOWN')).state,'absent');
  assert.equal((await index.lookup('CONFIG_SAMPLE_7999')).line,lines.length);
  const group=await index.lookupMany(['CONFIG_SAMPLE_7999','CONFIG_LOG','CONFIG_TEST','CONFIG_MISSING','CONFIG_COUNT']);
  assert.equal(group.app,'hello');
  assert.deepEqual(group.rows.map(row=>row.state),['found','found','found','absent','ambiguous']);
  assert.deepEqual(group.rows.map(row=>row.value),['7999','n','"a # b"',undefined,undefined]);
  assert.equal(index.cache,first);
  workspace.isTrusted=false;
  assert.equal(await index.lookupMany(['CONFIG_SERIAL']),undefined);
  workspace.isTrusted=true;
  await fs.writeFile(snapshot.file,'# CONFIG_SERIAL is not set\n');
  assert.equal((await index.lookup('CONFIG_SERIAL')).value,'n','detect replacement even before a watcher fires');
  assert.notEqual(index.cache,first);
  notify();
  assert.equal(changes,1);
  assert.equal(index.cache,undefined);
  await fs.unlink(snapshot.file);
  assert.equal((await index.lookup('CONFIG_SERIAL')).state,'unavailable');
  index.select(undefined);
  assert.equal(disposed,1);
  notify();
  assert.equal(changes,1);
});

test('a generated settings directory redirected outside the image is ignored',async t=>{
  const snapshot=await fixture(t);
  const outside=path.join(snapshot.root,'other');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'.config'),'CONFIG_SERIAL=y\n');
  const dir=path.dirname(snapshot.file);
  await fs.rmdir(dir);
  await fs.symlink(outside,dir,process.platform==='win32'?'junction':'dir');
  const index=new ManualConfiguration({workspace:{isTrusted:true}},()=>{});
  index.select(await configurationSource(snapshot,snapshot.root));
  assert.equal((await index.lookup('CONFIG_SERIAL')).state,'unavailable');
});
