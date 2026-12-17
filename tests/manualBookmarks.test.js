'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {ManualIndex}=require('../extension/manualIndex');
const {ManualBookmarks,bookmarkKey,resolveBookmark}=require('../extension/manualBookmarks');
const {createManual}=require('../extension/manualSearch');

const file='doc/kernel/locks.md';
function build(text) {
  const index=new ManualIndex();
  index.add('doc',file,text);
  return index;
}

function storage() {
  const records=new Map();
  return {get:key=>records.get(key),update:(key,list)=>records.set(key,structuredClone(list))};
}

test('saved sections follow the heading path through edits without keeping source, positions or matches',async()=>{
  const index=build('# Notes\n\n## Locks\n\n### Usage\n\nprivate keyword\n\n## Timers\n\n### Usage');
  const first=index.search({query:'keyword'}).items[0];
  const saved=new ManualBookmarks(storage(),true);
  saved.select('zephyr');
  await saved.change(bookmarkKey(first),first);
  const [entry]=saved.list;
  assert.doesNotMatch(JSON.stringify(entry),/private|keyword|preview|line|index/);
  assert.equal(resolveBookmark(index,entry).index,2);
  const changed=build('# Notes\n\n## Timers\n\n### Usage\n\n## Locks\n\n### Usage\n\nupdated');
  assert.deepEqual(resolveBookmark(changed,entry),{kind:'doc',file,index:4,line:9,title:'Usage'});
  assert.equal(resolveBookmark(build('# Notes\n\n## Timers\n\n### Usage'),entry),undefined);
  assert.equal(resolveBookmark(build('# Notes\n\n## Locks\n\n### Usage\n\n### Usage'),entry),undefined);
  assert.equal(resolveBookmark(new ManualIndex(),entry),undefined);
});

test('API favorites keep page offsets and survive reopening only in their own checkout and language',async()=>{
  const index=new ManualIndex();
  const header='include/zephyr/kernel.h';
  index.add('api',header,Array.from({length:30},(_,i)=>'/** Check */ int status_'+i+'(void);').join('\n'));
  const item=index.search({query:'status_27',kind:'api'}).items[0];
  const state=storage();
  const saved=new ManualBookmarks(state,false);
  saved.select('checkout');
  const key=bookmarkKey(item);
  await Promise.all([saved.change(key,item),saved.change(key,item)]);
  const reader=new ManualBookmarks(state,false);
  reader.select('checkout');
  assert.equal(reader.list.length,1);
  assert.equal(resolveBookmark(index,reader.get(key)).index,27);
  reader.select('different');
  assert.deepEqual(reader.list,[]);
  const translated=new ManualBookmarks(state,true);
  translated.select('checkout');
  assert.deepEqual(translated.list,[]);
  reader.select('checkout');
  await reader.change(key);
  saved.select('checkout');
  assert.deepEqual(saved.list,[]);
});

test('failed writes keep the saved list intact and queued writes cannot leak into another checkout',async()=>{
  const saved=new ManualBookmarks({get:()=>[],update:async()=>{throw Error('unavailable');}},true);
  const item=build('# Start').search({kind:'doc'}).items[0];
  saved.select('checkout');
  const key=bookmarkKey(item);
  assert.equal(await saved.change(key,item),'write');
  assert.deepEqual(saved.list,[]);
  const writing=saved.change(key,item);
  saved.select('different');
  await writing;
  assert.deepEqual(saved.list,[]);
});

test('the panel accepts only current result IDs and resolves persisted guide bookmarks through its worker',
  {timeout:10000},async t=>{
    const event=()=>({dispose(){}});
    let send,close,notify;
    const panel={
      webview:{asWebviewUri:String,cspSource:'file:',onDidReceiveMessage:fn=>{send=fn;return event();},
        postMessage:data=>notify(data)},
      onDidDispose:fn=>{close=fn;},dispose:()=>close(),reveal(){}
    };
    const api={
      env:{language:'zh-cn'},workspace:{isTrusted:false,onDidChangeWorkspaceFolders:event,onDidSaveTextDocument:event},
      ViewColumn:{Active:1,Beside:2},Uri:{joinPath:(base,...args)=>path.join(base.fsPath || base,...args)},
      window:{createWebviewPanel:()=>panel}
    };
    const context={extensionUri:{fsPath:path.resolve(__dirname,'../extension')},workspaceState:storage()};
    const manual=createManual(api,context,{folder:()=>undefined,onDidChangeTreeData:event});
    t.after(()=>manual.dispose());
    const read=(type,message)=>new Promise((resolve,reject)=>{
      notify=data=>{
        if (data.type==='error') reject(Error(data.message));
        if (data.type===type && !data.loading) resolve(data);
      };
      send(message);
    });
    manual.open();
    await read('results',{type:'ready'});
    const result=await read('results',{type:'search',kind:'guide',query:'',within:'guides/manual-lookup.md'});
    const {session,sequence}=result;
    const item=result.items[1];
    const pin={type:'saveBookmark',session,sequence,id:item.id};
    const unexpected=[];
    notify=data=>unexpected.push(data);
    await send({...pin,session:session-1});
    await send({...pin,sequence:sequence-1});
    await send({...pin,id:-1});
    assert.deepEqual(unexpected,[]);
    const saved=await read('bookmarks',{...pin,file:'wrong.md'});
    assert.equal(saved.saved.length,1);
    const [entry]=saved.saved;
    assert.equal(entry.file,item.file);
    const reload=await read('index',{type:'reload'});
    assert.deepEqual(reload.saved,[entry]);
    const page=await read('results',{type:'search',kind:'catalog',query:''});
    const open={session:page.session,sequence:page.sequence,key:entry.key};
    const target=await read('bookmarkTarget',{...open,type:'openBookmark'});
    assert.equal(target.chapter.title,item.title);
    assert.equal(target.chapter.index,1);
    assert.deepEqual((await read('bookmarks',{...open,type:'removeBookmark'})).saved,[]);
  });
