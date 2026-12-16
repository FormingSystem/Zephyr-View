'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {test} = require('node:test');
const {guideImage,openManualLink,documentPicture,pictureReader} = require('../extension/manualMarkdownLinks');

const extension=path.resolve(__dirname,'../extension');
const guide={kind:'guide',file:'guides/visual-program.md'};
const doc={kind:'doc',file:'doc/kernel/overview.md'};
const current=()=>true;
const file=fsPath=>({fsPath,with:fields=>({fsPath,...fields})});

function harness() {
  const calls=[];
  const api={
    Uri:{file,joinPath:(base,...parts)=>file(path.join(base.fsPath,...parts)),parse:url=>new URL(url)},
    ViewColumn:{Beside:2},
    Range:class {constructor(line,column,end,last) {Object.assign(this,{line,column,end,last});}},
    commands:{executeCommand:async(name,uri)=>calls.push({name,uri})},
    workspace:{
      isTrusted:true,
      openTextDocument:async uri=>{
        const lines=(await fs.readFile(uri.fsPath,'utf8')).split(/\r?\n/);
        return {lineCount:lines.length,lineAt:i=>({text:lines[i]})};
      }
    },
    window:{showTextDocument:async(uri,options)=>calls.push({name:'source',uri,options})},
    env:{openExternal:async uri=>{calls.push({name:'web',uri});return true;}}
  };
  const webview={asWebviewUri:uri=>({toString:()=>'resource:'+uri.fsPath})};
  return {api,calls,webview};
}

async function checkout(t) {
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const dir=await fs.mkdtemp(path.join(cache,'manual-links-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const root=path.join(dir,'checkout');
  for (const [name,text] of [
    ['doc/kernel/overview.md','# Hello'],['doc/a guide.md','# Hi'],['doc/notes.rst','Title\n=====\n.. _api:\n'],
    ['include/zephyr/kernel.h','int a;\nint b;'],['doc/other.txt','Text'],['../outside.md','Outside']
  ]) {
    const target=path.join(root,name);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,text);
  }
  return root;
}

test('shipped Chinese and English guides resolve their images, documents, examples and external links',async()=>{
  const {api,calls,webview}=harness();
  api.workspace.isTrusted=false;
  const guides=(await fs.readdir(path.join(extension,'guides'))).filter(name=>name.endsWith('.md'));
  let count=0;
  for (const name of ['GETTING_STARTED.md','GETTING_STARTED.en.md',...guides.map(name=>'guides/'+name)]) {
    const item={kind:'guide',file:name};
    const text=await fs.readFile(path.join(extension,name),'utf8');
    for (const [,inline,url] of text.matchAll(/(!?)\[[^\]]*\]\(([^)]+)\)/g)) {
      if (inline) {
        const uri=guideImage(api,webview,file(extension),item,url);
        assert.ok(uri?.startsWith('resource:'),name+' '+url);
        assert.ok((await fs.stat(uri.slice('resource:'.length))).isFile());
        count++;
      } else {
        assert.equal(await openManualLink(api,file(extension),undefined,item,url,current),true,name+' '+url);
      }
    }
  }
  assert.ok(count>0);
  assert.deepEqual(new Set(calls.map(row=>row.name)),
    new Set(['markdown.showPreview','web','vscode.open','revealFileInOS','source']));
});

test('only guide media is mapped to a webview resource, never arbitrary files, URIs or documents',()=>{
  const {api,webview}=harness();
  const src='media/uml-modeling-sequence.png';
  const image=(item,value)=>guideImage(api,webview,file(extension),item,value);
  assert.equal(image(guide,src),'resource:'+path.join(extension,'guides',src));
  assert.equal(image(doc,'../../guides/'+src),undefined);
  assert.equal(image({kind:'guide',file:'guides/../../escape.md'},src),undefined);
  for (const link of ['../media/other.png','media/../other.png','media/%2e%2e/other.png','media/file.js',
    'https://example.org/sample.png','//example.org/sample.png','/guides/media/a.png','media/evil.svg','media/%ZZ.png'])
    assert.equal(image(guide,link),undefined,link);
});

test('local anchors use the current document, Markdown fragments, RST labels and exact line numbers',async t=>{
  const root=await checkout(t),{api,calls}=harness();
  const open=href=>openManualLink(api,file(extension),root,doc,href,current);
  assert.ok(await open('#hello'));
  assert.ok(await open('../a%20guide.md#%E8%AF%B4%E6%98%8E'));
  assert.ok(await open('../notes.rst#api'));
  assert.ok(await open('../../include/zephyr/kernel.h#L2'));
  assert.deepEqual(calls.map(row=>row.name),['markdown.showPreview','markdown.showPreview','source','source']);
  assert.equal(calls[0].uri.fsPath,path.join(root,doc.file));
  assert.equal(calls[0].uri.fragment,'hello');
  assert.equal(calls[1].uri.fragment,'说明');
  assert.equal(calls[2].options.selection.line,2);
  assert.equal(calls[3].options.selection.line,1);
  assert.equal(await open('../notes.rst#missing'),false);
  assert.equal(await open('../../include/zephyr/kernel.h#L99'),false);
  await fs.writeFile(path.join(root,'doc/notes.rst'),'.. _dev:api:\n.. _api:\n.. _API:');
  assert.equal(await open('../notes.rst#api'),false,'duplicate targets cannot pick an arbitrary line');
  assert.equal(calls.length,4);
  assert.ok(await open('../notes.rst#dev%3Aapi'));
  assert.equal(calls[4].options.selection.line,0);
});

test('reject invalid targets, external paths and changed workspace or selection without triggering a jump',async t=>{
  const root=await checkout(t),{api,calls}=harness();
  const open=(href,active=current)=>openManualLink(api,file(extension),root,doc,href,active);
  for (const link of ['command:vscode.openFolder','file:///tmp/test.md','data:text/plain,hi','//example.org',
    'http://user:secret@example.org','https:///example.org','/doc/notes.rst','C:/doc/notes.rst','..\\notes.rst',
    '../../%2e%2e/outside.md','../missing.md','../notes.rst%00','../notes.rst?file','%ZZ','../../package.json'])
    assert.equal(await open(link),false,link);
  assert.equal(await open('#hello',()=>false),false);
  let currentPage=true;
  const read=api.workspace.openTextDocument;
  api.workspace.openTextDocument=async uri=>{currentPage=false;return read(uri);};
  assert.equal(await open('../notes.rst#api',()=>currentPage),false);
  api.workspace.isTrusted=false;
  assert.equal(await open('#hello'),false);
  assert.equal(await open('https://example.org'),false);
  assert.deepEqual(calls,[]);
  api.workspace.isTrusted=true;
  api.commands.executeCommand=async()=>{throw Error('preview unavailable');};
  assert.equal(await open('#hello'),false);
  api.env.openExternal=async()=>false;
  assert.equal(await open('http://example.org'),false);
});

test('Markdown source ranges select through the end of the last line across C and C++ examples',async t=>{
  const root=await checkout(t),{api,calls}=harness();
  const open=href=>openManualLink(api,file(extension),root,doc,href,current);
  await fs.mkdir(path.join(root,'samples'));
  for (const suffix of ['c','cc','cpp','cxx','hh','hpp','hxx','S']) {
    const filename='samples/demo.'+suffix;
    await fs.writeFile(path.join(root,filename),'// Demo\r\nint run() {\r\n  return 0;\r\n}\r\n');
    assert.ok(await open('../../'+filename+'#L2-L3'));
    assert.deepEqual({...calls.at(-1).options.selection},{line:1,column:0,end:2,last:11});
  }
  for (const anchor of ['L0-L2','L2-L1','L2-L9','L1-L','L2-3'])
    assert.equal(await open('../../samples/demo.cc#'+anchor),false);
  assert.equal(calls.length,8);
});

test('Zephyr roles distinguish Makefiles, test READMEs and vendor-prefixed bindings from directories',async t=>{
  const root=await checkout(t),{api,calls}=harness();
  const item={kind:'doc',file:'doc/notes.rst'};
  for (const name of ['doc/Makefile','tests/net/README.rst','dts/bindings/vendor,modem.yaml']) {
    const target=path.join(root,name);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,'text');
    assert.ok(await openManualLink(api,file(extension),root,item,'zephyr-file:'+name,current));
    assert.equal(calls.at(-1).uri.fsPath,target);
    assert.equal(calls.at(-1).name,'source');
  }
});

test('Zephyr file roles open only the active checkout with bounded lines or reveal a directory',async t=>{
  const root=await checkout(t),{api,calls}=harness();
  const item={kind:'doc',file:'doc/notes.rst'};
  const open=(target,row=item)=>openManualLink(api,file(extension),root,row,'zephyr-file:'+target,current);
  const target='include/zephyr/kernel.h';
  assert.ok(await open(target+'#L2'));
  assert.equal(calls[0].options.selection.line,1);
  assert.ok(await open(target+'#L1-L2'));
  assert.deepEqual({...calls[1].options.selection},{line:0,column:0,end:1,last:6});
  assert.equal(calls[1].options.viewColumn,2);
  assert.ok(await open('include/zephyr/'));
  assert.equal(calls[2].name,'revealInExplorer');
  assert.equal(calls[2].uri.fsPath,path.join(root,'include','zephyr'));
  for (const bad of [target+'#L2-L1',target+'#L1-L3',target+'#L0','../outside.md','/doc/notes.rst',
    'doc//notes.rst','doc/../doc/notes.rst','doc/%2e%2e','doc/.env','C:/doc/notes.rst',
    'other:'+target,'https://example.org','doc/notes.rst/','drivers/missing.c','include/zephyr#L2'])
    assert.equal(await open(bad),false,bad);
  assert.equal(await open(target,doc),false);
  assert.equal(await open(target,guide),false);
  await fs.symlink(path.join(root,'include'),path.join(root,'alias'),process.platform==='win32'?'junction':'dir');
  assert.equal(await open('alias/zephyr/kernel.h'),false);
  api.workspace.isTrusted=false;
  assert.equal(await open(target),false);
  assert.equal(calls.length,3);
});

test('a checkout alias can open its own docs but nested directory links cannot escape the checkout',async t=>{
  const root=await checkout(t),{api,calls}=harness();
  const alias=path.join(path.dirname(root),'alias');
  const type=process.platform==='win32'?'junction':'dir';
  await fs.symlink(root,alias,type);
  await fs.symlink(path.dirname(root),path.join(root,'doc','escape'),type);
  assert.ok(await openManualLink(api,file(extension),alias,doc,'#hello',current));
  assert.equal(await openManualLink(api,file(extension),alias,doc,'../escape/outside.md',current),false);
  assert.equal(calls.length,1);
});

test('checkout illustrations stay under doc and only read current regular files within budget',async t=>{
  const root=await checkout(t);
  const item={...doc,file:'doc/kernel/overview.rst',markdown:{images:['../a%20b.svg','missing.png','alias/a.png']}};
  assert.equal(documentPicture(item,'/a%20b.svg'),'doc/a b.svg');
  assert.equal(documentPicture(doc,'../a%20b.svg'),'doc/a b.svg');
  for (const name of ['/a.svg','../../outside.svg','%2e%2e/../a.svg','//host/img.jpg','https://host/img.jpg',
    'data:image/png;base64,AAAA','a.svg?x','a.md','a.svg#fragment','a.svg%00','a%ZZ.png','..\\private.png']) {
    assert.equal(documentPicture(doc,name),undefined,name);
  }
  assert.equal(documentPicture(guide,'other.png'),undefined);
  const read=pictureReader(root);
  const file=path.join(root,'doc/a b.svg');
  await fs.writeFile(file,'<svg/>');
  const open=t.mock.method(fs,'open');
  assert.equal(await read(item,0,()=>false),undefined);
  assert.equal(await read(item,1,current),undefined);
  assert.equal(open.mock.callCount(),0);
  const expected='data:image/svg+xml;base64,'+Buffer.from('<svg/>').toString('base64');
  assert.deepEqual(await Promise.all([read(item,0,current),read(item,0,current)]),[expected,expected]);
  assert.equal(await read(item,0,current),expected);
  assert.equal(open.mock.callCount(),1);
  await fs.writeFile(file,'<svg>updated</svg>');
  assert.notEqual(await read(item,0,current),expected);
  await fs.truncate(file,4*1024*1024+1);
  assert.equal(await read(item,0,current),undefined);
  await fs.writeFile(path.join(root,'a.png'),'outside doc');
  await fs.symlink(root,path.join(root,'doc/kernel/alias'),'junction');
  assert.equal(await read(item,2,current),undefined);
});
