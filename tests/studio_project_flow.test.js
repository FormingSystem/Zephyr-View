'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path').posix;
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {studio_project_flow,build_project_flow}=require('../extension/studio_project_flow');
const {exercise_webview,browser_required}=require('./helpers/studioWebview');

class uri {
  constructor(name) {this.path=name;this.scheme='vscode-remote';this.authority='workspace';}
  toString() {return this.scheme+'://'+this.authority+this.path;}
  with({path:name}) {return new uri(name);}
}
function file(name,source) {
  const text=source.join('\n');
  return {uri:new uri('/work/app/'+name),path:name,text,graph:inspect_buffer(name,text).graph};
}
function project() {
  return [
    file('main.c',['int main(void) {','  start_driver(42);','  local_only();','}']),
    file('queue.cpp',['K_MSGQ_DEFINE(q, sizeof(int), 8, 4);',
      'void sample(void) { k_msgq_put(&q, &n, K_FOREVER); }',
      'void process(void) { k_msgq_get(&q, &n, K_FOREVER); }',
      'static void local_only(void) {}',
      'int start_driver(int n) { return n; }',
      'K_THREAD_DEFINE(sampler, 1024, sample, 0, 0, 0, 5, 0, 0);']),
    file('other.c',['K_MSGQ_DEFINE(q, sizeof(int), 4, 4);','void unrelated(void) { k_msgq_get(&q, &v, K_NO_WAIT); }'])
  ];
}

test('project flow connects cross-file source candidates and queue endpoints by declaration',()=>{
  const flow=build_project_flow(project()),by_id=new Map(flow.functions.map(fn=>[fn.id,fn]));
  const main=flow.functions.find(fn=>fn.name==='main');
  assert.deepEqual(flow.entries.map(row=>[row.name,by_id.get(row.targets[0]).name]),[['main','main'],['sampler','sample']]);
  assert.deepEqual(main.calls.map(call=>call.targets.map(id=>by_id.get(id).name)),[['start_driver'],[]]);
  assert.deepEqual(flow.queues.map(q=>[q.path,q.name,q.senders.map(id=>by_id.get(id).name),q.receivers.map(id=>by_id.get(id).name)]),
    [['queue.cpp','q',['sample'],['process']]]);
});

function host_fixture() {
  const files=project(),docs=files.map(f=>({uri:f.uri,text:f.text,version:1,isDirty:true,getText(){return this.text;},
    get lineCount(){return this.text.split('\n').length;},lineAt(){return {range:{end:{}}};},offsetAt(){return this.text.length;}}));
  const messages=[],opened=[],noop=()=>({dispose(){}}),roots=[new uri('/work/app')];
  const api={RelativePattern:class{},FileType:{File:1},workspace:{isTrusted:true,textDocuments:docs,
    openTextDocument:async u=>docs.find(d=>d.uri.toString()===u.toString()),findFiles:async()=>docs.map(d=>d.uri),
    asRelativePath:u=>path.basename(u.path),onDidChangeTextDocument:noop,
    createFileSystemWatcher:()=>({onDidChange:noop,onDidCreate:noop,onDidDelete:noop,dispose(){}})}};
  const sources={catalog:{scope:()=>({roots}),authorized:async()=>true},
    reveal_document:(doc,line,edit,column)=>opened.push([doc.uri.path,line,column])};
  const flow=new studio_project_flow(api,{application:roots[0],folder:{uri:roots[0]},sources,target:{},send:m=>messages.push(m)});
  return {docs,api,sources,flow,messages,opened};
}

test('real document text wins over the last index and navigation survives a pending rescan',async t=>{
  const {flow,docs,messages,opened}=host_fixture();t.after(()=>flow.dispose());
  await flow.refresh();const first=messages.at(-1),worker=first.functions.find(fn=>fn.name==='sample');
  assert.equal(first.mode,'application');assert.equal(first.scanned,3);
  flow.schedule();
  docs[1].text='\n'+docs[1].text;
  await flow.reveal({revision:first.revision,id:worker.id});
  assert.deepEqual(opened.at(-1),['/work/app/queue.cpp',3,5]);
  await flow.refresh();
  await flow.reveal({revision:first.revision,id:worker.id});
  assert.equal(opened.length,2,'a queued control from the immediately previous revision still resolves by identity');
  docs[1].text=docs[1].text.replace('void sample(', 'void changed(');
  await flow.reveal({revision:first.revision,id:worker.id});
  assert.equal(messages.at(-1).status,'stale');assert.equal(opened.length,2);
  await flow.refresh();assert.ok(messages.at(-1).functions.some(fn=>fn.name==='changed'));
});

test('a slow older read cannot replace the newer project index',async t=>{
  const {api,flow,messages}=host_fixture();t.after(()=>flow.dispose());
  const list=api.workspace.findFiles;
  let unblock,started;
  const ready=new Promise(resolve=>{started=resolve;});
  api.workspace.findFiles=()=>{started();return new Promise(resolve=>{unblock=resolve;});};
  const old=flow.refresh();await ready;api.workspace.findFiles=list;
  await flow.refresh();unblock([]);await old;
  assert.deepEqual(messages.map(msg=>msg.scanned),[3]);
});

function exercise(view) {
  const sent=[],t=(_,en)=>en,flow=ZephyrProjectFlow.mount({t,send:(op,m)=>sent.push([op,m])});
  document.body.append(flow.root);flow.update(view);
  const q=s=>flow.root.querySelector(s);
  if (q('.flow-entries').textContent.includes('main → main')) throw Error('duplicate entry');
  if (!q('.flow-channels').textContent.includes('sample→q→process')) throw Error('queue endpoints');
  const button=q('.flow-channel button');button.focus();button.click();
  if (sent.at(-1)[0]!=='reveal' || !q('.flow-owner').textContent.includes('sample')) throw Error('queue navigation');
  flow.focus_file(view.functions[0].uri,2);
  if (!q('.flow-owner').textContent.includes('main') || !q('.flow-entries').textContent.includes('sampler')) throw Error('global scope');
  q('.flow-edge button:last-child').click();
  if (!q('.flow-owner').textContent.includes('start_driver')) throw Error('cross-file navigation');
}
test('project flow exposes reachable source and queue endpoints in wide and narrow browsers',browser_required,async t=>{
  const {locations,...data}=build_project_flow(project());
  await exercise_webview(t,{scripts:['ui','project_flow'],styles:['project_flow'],exercise,
    input:{...data,status:'ready',revision:42,mode:'application',scanned:3,file_limit:80}});
});
