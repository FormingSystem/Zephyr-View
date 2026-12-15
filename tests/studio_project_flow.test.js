'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path').posix;
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {studio_project_flow,build_project_flow}=require('../extension/studio_project_flow');
const {register_studio_definitions}=require('../extension/studio_editor_definitions');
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

test('urgent-only producer reaches the matching receiver and both panorama lanes agree',()=>{
  const sample=file('urgent.c',['K_MSGQ_DEFINE(q, sizeof(char), 2, 1);',
    'void send(char data) { k_msgq_put_front(&q, &data); }',
    'void receive(char *data) { k_msgq_get(&q, data, K_FOREVER); }']);
  const other=file('unrelated.c',['static struct k_msgq q;',
    'void unrelated(char *data) { k_msgq_get(&q, data, K_FOREVER); }']);
  const model=build_project_flow([sample,other]);
  const [sender,receiver,unrelated]=model.functions;
  const queue=model.objects.find(obj=>obj.path==='urgent.c');
  assert.deepEqual(model.queues.map(q=>[q.senders,q.receivers]),[[[sender.id],[receiver.id]]]);
  assert.equal(sender.calls[0].direction,'out');
  assert.equal(sender.calls[0].object_id,queue.id);
  assert.notEqual(unrelated.calls[0].object_id,queue.id);
  require('../extension/media/threadStudio/project_panorama_model');
  const graph=ZephyrPanoramaModel(model,(_zh,en)=>en);
  assert.ok(graph.edges.some(e=>e.from===sender.id && e.to===queue.id && e.row.name==='k_msgq_put_front'));
  assert.ok(graph.edges.some(e=>e.from===queue.id && e.to===receiver.id && e.row.name==='k_msgq_get'));
  assert.deepEqual(ZephyrPanoramaModel.access_lanes({role:'api',operation:'k_msgq_put_front'}),['out']);
  assert.deepEqual(ZephyrPanoramaModel.access_lanes({role:'address',operation:'k_msgq_put_front'}),['access']);
});

test('browsing an excluded translation unit leaves configured IRQ peers and object bindings intact',()=>{
  const live=file('irq.c',['K_SEM_DEFINE(ready, 0, 1);','void isr(void) { k_sem_give(&ready); }',
    'void configure(void) { IRQ_CONNECT(18, 1, isr, 0, 0); }']);
  const excluded=file('alternate.c',['K_SEM_DEFINE(ready, 0, 1);','void isr(void) { k_sem_give(&ready); }',
    'void configure(void) { IRQ_CONNECT(18, 1, isr, 0, 0); }']);
  live.inBuild=true;excluded.inBuild=false;
  const flow=build_project_flow([live,excluded]);
  assert.equal(flow.interrupts.bindings.length,2);
  for (const irq of flow.interrupts.bindings) {
    assert.deepEqual(irq.peers,[]);
    const fn=flow.functions.find(f=>f.uri===irq.uri && f.name==='isr');
    assert.deepEqual(irq.targets,[fn.id]);
    assert.equal(fn.calls[0].object_id,flow.objects.find(obj=>obj.uri===fn.uri).id);
  }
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

async function definition_fixture(t,caller,implementation,other='') {
  const {api,docs,sources,flow}=host_fixture();
  t.after(()=>flow.dispose());
  const build=new uri('/work/build'),panels=new Map([['app',{flow}]]);
  let selected=flow.application,provider;
  flow.target.buildDir=()=>build;
  sources.catalog.root_for=()=>true;
  [docs[0].text,docs[1].text,docs[2].text]=[caller,implementation,other];
  docs[1].uri=new uri('/work/app/watch_runtime.c');
  api.workspace.fs={stat:async()=>({type:1,size:200,mtime:1}),readFile:async u=>{
    if (u.path.endsWith('/CMakeCache.txt')) return Buffer.from('APPLICATION_SOURCE_DIR:PATH=/work/app');
    if (u.path.endsWith('/compile_commands.json')) return Buffer.from(JSON.stringify(docs.map(doc=>({
      directory:build.path,file:doc.uri.path,arguments:['cc','-DCURRENT=1','-c',doc.uri.path]
    }))));
    throw Error('file not found');
  }};
  api.Location=class {constructor(uri,range){Object.assign(this,{uri,range});}};
  api.Range=class {constructor(line,column,endLine,endColumn){Object.assign(this,{line,column,endLine,endColumn});}};
  api.languages={registerDefinitionProvider(selector,registered){
    assert.deepEqual(selector.filter(s=>s.scheme==='vscode-remote').map(s=>s.language),['c','cpp']);
    provider=registered;
    return {dispose(){provider=undefined;}};
  }};
  const registration=register_studio_definitions(api,panels,()=>selected);
  t.after(()=>registration.dispose());
  for (const doc of docs) {
    doc.getText=range=>range?range.word:doc.text;
    doc.getWordRangeAtPosition=({line,character},regex)=>{
      const match=[...doc.text.split('\n')[line].matchAll(new RegExp(regex,'g'))]
        .find(m=>character>=m.index && character<m.index+m[0].length);
      if (match) return {start:{character:match.index},word:match[0]};
    };
  }
  await flow.refresh();
  assert.equal(flow.indexed_model.mode,'database');
  return {api,docs,flow,sources,panels,select:app=>{selected=app;},
    find:(line,column,doc=docs[0],token={})=>provider.provideDefinition(doc,{line:line-1,character:column-1},token)};
}

test('F12 bridges the exact indexed call to the implementation and leaves native services in charge',async t=>{
  const caller='int main(void) {\n    watch_runtime_run(); // watch_runtime_run\n}';
  const {find,docs,flow,api,panels,select}=await definition_fixture(t,caller,'void\nwatch_runtime_run(void)\n{}');
  const result=await find(2,10);
  assert.deepEqual(result.uri,docs[1].uri);
  assert.deepEqual({...result.range},{line:1,column:0,endLine:1,endColumn:17});
  assert.equal(await find(2,32),undefined);
  assert.equal(await find(1,6),undefined);
  for (const id of ['ms-vscode.cpptools','llvm-vs-code-extensions.vscode-clangd']) {
    api.extensions={getExtension:name=>name===id?{}:undefined};
    api.workspace.getConfiguration=()=>({get:()=> 'default'});
    assert.equal(await find(2,5),undefined);
  }
  api.extensions=undefined;
  api.workspace.isTrusted=false;
  assert.equal(await find(2,5),undefined);
  api.workspace.isTrusted=true;
  select(new uri('/work/other'));
  assert.equal(await find(2,5),undefined);
  select(flow.application);
  panels.set('second',{flow});
  assert.equal(await find(2,5),undefined);
  panels.delete('second');
  assert.ok(await find(2,5));
  panels.clear();
  assert.equal(await find(2,5),undefined);
});

test('F12 requires known active arms on both sides and skips unknown conditions',async t=>{
  const caller='int main(void) {\n#if CURRENT\n run();\n#else\n run();\n#endif\n}';
  const {find,docs,flow}=await definition_fixture(t,caller,'#if CURRENT\nvoid run(void) {}\n#else\nvoid run(void) {}\n#endif');
  assert.equal((await find(3,3)).range.line,1);
  assert.equal(await find(5,3),undefined);
  docs[1].text=docs[1].text.replace('CURRENT','UNKNOWN');
  await flow.refresh();
  assert.equal(await find(3,3),undefined);
});

test('F12 declines overloaded C++, ambiguous targets and calls through function pointers',async t=>{
  const {find,docs,flow}=await definition_fixture(t,'void main(void) { run(); }','void run(void) {}','void run(void) {}');
  assert.equal(await find(1,19),undefined);
  docs[0].uri=new uri('/work/app/main.cpp');
  docs[0].text='int f(int x) { return x; }\nint main() { return f(2.5); }';
  docs[1].uri=new uri('/work/app/other.cpp');
  docs[1].text='int f(double x) { return x; }';
  await flow.analyze_application();
  assert.equal(flow.indexed_model.functions.find(fn=>fn.name==='main').calls[0].targets.length,1);
  assert.equal(await find(2,21),undefined);
  docs[0].text='void main(void (*run)()) { run(); }';
  docs[1].text='void launch() { run(); }';
  await flow.refresh();
  assert.equal(await find(1,29),undefined);
  assert.deepEqual((await find(1,18,docs[1])).uri,docs[2].uri);
});

test('F12 rejects stale source and target text, cancelled requests and pending index changes',async t=>{
  const {find,docs,flow,sources}=await definition_fixture(t,'void main(void) { run(); }','void run(void) {}');
  for (const doc of docs.slice(0,2)) {
    const before=doc.text;
    doc.text+='\n';
    assert.equal(await find(1,19),undefined);
    doc.text=before;
  }
  const token={isCancellationRequested:false};
  sources.catalog.authorized=async()=>false;
  assert.equal(await find(1,19),undefined);
  sources.catalog.authorized=async()=>{token.isCancellationRequested=true;return true;};
  assert.equal(await find(1,19,docs[0],token),undefined);
  sources.catalog.authorized=async()=>true;
  assert.ok(await find(1,19));
  flow.schedule();
  assert.equal(await find(1,19),undefined);
});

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
  const stages=[];
  flow.progress=event=>stages.push(event);
  const list=api.workspace.findFiles;
  let unblock,started;
  const ready=new Promise(resolve=>{started=resolve;});
  api.workspace.findFiles=()=>{started();return new Promise(resolve=>{unblock=resolve;});};
  const old=flow.refresh();await ready;api.workspace.findFiles=list;
  await flow.refresh();unblock([]);await old;
  assert.deepEqual(messages.map(msg=>msg.scanned),[3]);
  assert.deepEqual(stages.filter(m=>m.revision===1).map(m=>m.stage),['discover']);
  assert.equal(stages.at(-1).revision,messages.at(-1).revision);
});

test('indexing overlaps bounded reads, keeps discovery order and reports actual phases',async t=>{
  const {api,flow,docs,messages}=host_fixture();t.after(()=>flow.dispose());
  const stages=[],reads=[];
  let active=0,peak=0;
  flow.progress=event=>stages.push(event);
  const files=Array.from({length:16},(_,i)=>new uri('/work/app/file'+i+'.c'));
  const header=new uri('/work/app/local.h');
  docs.length=0;
  api.workspace.findFiles=async()=>files;
  api.workspace.fs={
    stat:async uri=>({type:uri.path===header.path?1:0}),
    readFile:async uri=>{
      peak=Math.max(peak,++active);
      const index=files.indexOf(uri);
      await new Promise(resolve=>setTimeout(resolve,index===0?25:1));
      active--;reads.push(uri.path);
      if (uri.path===header.path) return Buffer.from('static int local;');
      if (index===7) throw Error('Removed during analysis');
      return Buffer.from('#include "local.h"\nint f'+index+'(void) { return local; }');
    }
  };
  flow.disk={read:async()=>undefined,write:async()=>true};
  await flow.refresh();
  assert.ok(peak>1 && peak<=6);
  assert.notEqual(reads[0],files[0].path);
  const model=messages.at(-1);
  assert.deepEqual(model.files.map(f=>f.uri),[...files.filter((_,i)=>i!==7),header].map(u=>u.toString()));
  assert.equal(model.skipped,1);
  assert.deepEqual([...new Set(stages.map(m=>m.stage))],['discover','sources','headers','link']);
  assert.equal(stages[1].total,16);
  assert.equal(stages.at(-1).scanned,model.scanned);
  assert.equal(stages.at(-1).parsed,model.parsed);
  stages.length=0;
  await flow.refresh(true,true);
  assert.equal(messages.at(-1).reused,16);
  assert.equal(stages.at(-1).reused,16);
});

test('object navigation resolves exact use handles against the current project revision',async t=>{
  const {flow,docs,messages,opened}=host_fixture();t.after(()=>flow.dispose());
  docs[0].text='static int counter;\nint main(void) { return counter; }';
  await flow.refresh();
  const {trackedObjects,revision}=messages.at(-1),object=trackedObjects.find(o=>o.name==='counter');
  const use=object.uses.findIndex(row=>row.role==='read');
  const request={revision,key:object.key,use,uri:docs[2].uri.toString(),line:98};
  await flow.object_location(request);
  assert.deepEqual(opened,[['/work/app/main.c',2,24]]);
  await flow.object_location({...request,use:-1});
  flow.schedule(docs[0].uri);await flow.object_location(request);
  assert.equal(opened.length,1);
});

test('only explicit read-along requests retain focus on call and tracked object jumps',async t=>{
  const {flow,docs,messages,sources}=host_fixture();t.after(()=>flow.dispose());
  docs[0].text='static int counter;\nint main(void) { sample(); return counter; }';
  await flow.refresh();
  const {trackedObjects,revision,functions}=messages.at(-1);
  const object=trackedObjects.find(o=>o.name==='counter');
  const use=object.uses.findIndex(row=>row.role==='read');
  const {id}=functions.find(fn=>fn.name==='main').calls[0];
  const opened=[];
  sources.reveal_document=(doc,line,edit,column,selection,options)=>opened.push([line,column,options.preserveFocus]);
  for (const preserveFocus of [true,'true',undefined]) {
    await flow.reveal({revision,id,op:'reveal',preserveFocus});
    await flow.object_location({revision,key:object.key,use,op:'objectLocation',preserveFocus});
  }
  assert.deepEqual(opened,[true,false,false].flatMap(focus=>[[2,17,focus],[2,34,focus]]));
});

test('unindexed application source participates in rename checks and can be explicitly focused',async t=>{
  const {flow,api,docs}=host_fixture();t.after(()=>flow.dispose());
  const inactive=new uri('/work/app/alternate/driver.c'),assembly=new uri('/work/app/vectors.S');
  const outside=new uri('/other/project/file.c');
  api.workspace.findFiles=async()=>[docs[0].uri,inactive,assembly,outside];
  const other=await flow.unindexed_sources({files:docs.map(doc=>({uri:doc.uri}))});
  assert.deepEqual(other,[inactive,assembly]);
  await flow.include_source(inactive);assert.deepEqual([...flow.extra.values()],[inactive]);
});

test('rename checks include target macros from command strings and tokenized compiler arguments',()=>{
  const {build_defines}=require('../extension/sourceHeaderDiscovery'),directory=new uri('/work/build');
  assert.deepEqual(build_defines({arguments:['cc','-D','CONFIG_TEST=1','/DTRACE(x)=x','-Iinclude']},directory),['CONFIG_TEST','TRACE']);
  assert.deepEqual(build_defines({command:'cc -DFEATURE "-DNAME=with spaces" app.c'},directory),['FEATURE','NAME']);
});

test('control flow is derived from the selected definition and opens the exact statement in live source',async t=>{
  const {flow,docs,messages,opened}=host_fixture();t.after(()=>flow.dispose());
  docs[0].text=['int main(void) {','  int n = 0;','  while (n < 4) {','    if (n == 2) return n;','    ++n;','  }','  return 0;','}'].join('\n');
  await flow.refresh();
  const model=messages.at(-1),fn=model.functions.find(f=>f.name==='main');
  const request={id:fn.id,revision:model.revision,request:1};
  await flow.control_flow(request);
  const result=messages.at(-1);assert.equal(result.type,'projectControlFlow');
  const {nodes,edges,entry}=result.graph;
  const row=label=>nodes.find(n=>n.name===label);
  const test=row('n < 4'),decision=row('n == 2'),end=nodes.find(n=>n.kind==='end');
  assert.equal(nodes[entry].kind,'start');assert.equal(test.kind,'decision');
  const goes=(from,to,label)=>edges.some(e=>e.from===from.id && e.to===to.id && (label===undefined || e.label===label));
  assert.ok(goes(test,decision,'yes'));assert.ok(goes(test,row('return 0;'),'no'));
  assert.ok(goes(decision,row('return n;'),'yes'));assert.ok(goes(row('return n;'),end));
  assert.ok(goes(decision,row('++n;'),'no'));assert.ok(goes(row('++n;'),test));
  await flow.control_flow({...request,op:'flowLocation',step:decision.id});
  assert.deepEqual(opened,[['/work/app/main.c',4,4]]);
  docs[0].text='\n'+docs[0].text;
  await flow.control_flow({...request,op:'flowLocation',step:decision.id});
  assert.equal(opened.length,1);
  await flow.control_flow(request);assert.equal(messages.at(-1).graph.issue,'stale');
});

test('a native edit updates only its file, including a header used by another translation unit',async t=>{
  const {flow,docs,messages,api,sources}=host_fixture();t.after(()=>flow.dispose());
  const header=new uri('/work/app/driver.h');
  docs.push({...docs[0],uri:header,text:'static inline int adc(void) { return 1; }'});
  docs[0].text='#include "driver.h"\nint main(void) { return adc(); }';
  await flow.refresh();
  const adc=messages.at(-1).functions.find(fn=>fn.name==='adc');
  assert.deepEqual(messages.at(-1).functions.find(fn=>fn.name==='main').calls[0].targets,[adc.id]);
  const reads=[];
  sources.catalog.authorized=async uri=>{reads.push(uri.path);return true;};
  let listings=0;
  api.workspace.findFiles=async()=>{listings++;return docs.map(doc=>doc.uri);};
  docs.at(-1).text='static inline int renamed_adc(void) { return 2; }';
  flow.schedule(header);await flow.refresh(undefined,true);
  assert.equal(listings,0);assert.deepEqual(reads,[header.path]);
  assert.equal(messages.at(-1).parsed,1);assert.equal(messages.at(-1).reused,3);
  assert.deepEqual(messages.at(-1).functions.find(fn=>fn.name==='main').calls[0].targets,[]);
  docs.pop();flow.schedule();await flow.refresh(undefined,true);
  assert.equal(listings,1);assert.equal(messages.at(-1).scanned,3);
  assert.ok(!messages.at(-1).functions.some(fn=>fn.name==='renamed_adc'));
});

test('database ownership separates the app from the kernel fallback and includes external app objects',async t=>{
  const {api,docs,sources,flow,messages}=host_fixture();t.after(()=>flow.dispose());
  const build=new uri('/work/build');
  const external={...docs[0],uri:new uri('/work/shared/driver.c'),text:'int board_driver(void) {}'};
  const weak={...docs[0],uri:new uri('/work/kernel/main_weak.c'),text:'int main(void) { return 0; }'};
  docs.push(external,weak);
  const db=docs.map(doc=>({directory:build.path,file:doc.uri.path,output:'zephyr/CMakeFiles/kernel.dir/unit.o'}));
  delete db[3].output;db[3].arguments=['cc','-o','CMakeFiles/app.dir/driver.o','-c',external.uri.path];
  api.workspace.fs={readFile:async u=>Buffer.from(u.path.endsWith('.json')?JSON.stringify(db):'APPLICATION_SOURCE_DIR:PATH=/work/app\n'),
    stat:async()=>({type:1,size:100,mtime:1})};
  api.workspace.findFiles=async()=>[];
  sources.catalog.root_for=()=>true;flow.target.buildDir=()=>build;
  await flow.refresh();
  assert.equal(messages.at(-1).mode,'database');assert.equal(messages.at(-1).dependency_count,1);
  assert.equal(messages.at(-1).applicationUri,flow.application.toString());
  assert.equal(messages.at(-1).files.find(file=>file.uri===external.uri.toString()).application,true);
  assert.equal(messages.at(-1).files.find(file=>file.uri===weak.uri.toString()).application,false);
  assert.equal(messages.at(-1).entries.filter(entry=>entry.name==='main').length,2);
  assert.ok(messages.at(-1).functions.some(fn=>fn.name==='board_driver'));
  await flow.refresh(false);
  assert.equal(messages.at(-1).entries.filter(entry=>entry.name==='main').length,1);
});

test('changed build evidence reclassifies the same function while the source index is reused',async t=>{
  const {api,docs,sources,flow,messages}=host_fixture();t.after(()=>flow.dispose());
  const build=new uri('/work/build');
  const main=docs[0];
  main.text=['int main(void) {','#if defined(CONFIG_HI3322_TRNG)','  use_trng();','#else','  use_fallback();','#endif',
    '#ifdef PRIVATE_TRACE','  trace();','#endif','  return 0;','}'].join('\n');
  let generated='#define CONFIG_HI3322_TRNG 1\n',owner='/work/app',commands=true;
  const entries=docs.map(doc=>({directory:build.path,file:doc.uri.path,
    arguments:['cc',doc===main?'-UPRIVATE_TRACE':'-DPRIVATE_TRACE=1','-imacros','zephyr/include/generated/zephyr/autoconf.h']}));
  api.workspace.fs={stat:async()=>({type:1,size:200,mtime:1}),readFile:async u=>{
    if (u.path.endsWith('/CMakeCache.txt')) return Buffer.from('APPLICATION_SOURCE_DIR:PATH='+owner);
    if (u.path.endsWith('/compile_commands.json') && commands) return Buffer.from(JSON.stringify(entries));
    if (u.path.endsWith('/autoconf.h')) return Buffer.from(generated);
    throw Error('file not found');
  }};
  let changed;
  api.workspace.createFileSystemWatcher=()=>({onDidChange:cb=>{changed=cb;},onDidCreate(){},onDidDelete(){},dispose(){}});
  flow.target.buildDir=()=>build;sources.catalog.root_for=()=>true;
  async function current() {
    const model=messages.findLast(m=>m.type==='projectFlow');
    await flow.control_flow({revision:model.revision,id:model.functions.find(f=>f.name==='main').id,request:1});
    const graph=messages.at(-1).graph;
    return {evidence:graph.buildEvidence,steps:['use_trng();','use_fallback();','trace();'].map(n=>graph.nodes.find(x=>x.name===n).compileState)};
  }
  await flow.refresh();
  assert.deepEqual(await current(),{evidence:'configuration',steps:['active','inactive','inactive']});
  generated='#define CONFIG_OTHER_BOARD 1\n';changed(new uri('/work/build/zephyr/include/generated/zephyr/autoconf.h'));
  await flow.refresh(true,true);
  assert.equal(messages.at(-1).parsed,0);
  assert.deepEqual(await current(),{evidence:'configuration',steps:['inactive','active','inactive']});
  commands=false;generated='#define CONFIG_HI3322_TRNG 1\n';
  await flow.analyze_application();
  assert.deepEqual(await current(),{evidence:'configuration',steps:['active','inactive','unknown']});
  owner='/work/another-app';await flow.refresh();
  assert.deepEqual(await current(),{evidence:undefined,steps:['unknown','unknown','unknown']});
});

test('follow a target include directory and nested quoted headers outside the application',async t=>{
  const {flow,api,docs,sources,messages}=host_fixture();t.after(()=>flow.dispose());
  const build=new uri('/work/build'),src=docs[0];
  src.text='#include <board.h>\nint main(void) { return read_adc(); }';
  const top={...src,uri:new uri('/work/board/include/board.h'),text:'#include "detail/adc.h"'};
  const leaf={...src,uri:new uri('/work/board/include/detail/adc.h'),text:'static inline int read_adc(void) { return 4; }'};
  docs.splice(1,docs.length-1,top,leaf);
  const db=[{directory:build.path,file:src.uri.path,arguments:['cc','-I','/work/board/include','-c',src.uri.path]}];
  api.workspace.fs={readFile:async u=>Buffer.from(u.path.endsWith('.json')?JSON.stringify(db):'APPLICATION_SOURCE_DIR:PATH=/work/app\n'),
    stat:async()=>({type:1,size:100,mtime:1})};
  api.workspace.findFiles=async()=>[];sources.catalog.root_for=()=>true;flow.target.buildDir=()=>build;
  await flow.refresh();
  const model=messages.at(-1),adc=model.functions.find(fn=>fn.name==='read_adc');
  assert.equal(model.scanned,3);assert.deepEqual(model.functions.find(fn=>fn.name==='main').calls[0].targets,[adc.id]);
});

test('application membership follows the compiled image, private includes and external app objects',async t=>{
  const {flow,api,sources,docs,messages}=host_fixture();t.after(()=>flow.dispose());
  const build=new uri('/work/build'),main=docs[0];
  const make=(path,text)=>({...main,uri:new uri(path),text});
  main.text='#include "active.h"\nint main(void) { return helper() + other(); }';
  const helper=make('/work/app/active.h','#include "nested.h"\nstatic inline int helper(void) { return nested(); }');
  const nested=make('/work/app/nested.h','static inline int nested(void) { return 3; }');
  const unused=make('/work/app/unused.h','int unused(void) { return 0; }');
  const alt=make('/work/app/optional.c','int other(void) { return 0; }');
  const dep=make('/work/drivers/radio.c','int external(void) { return 1; }');
  const appObject=make('/work/shared/hw.c','void setup(void) { external(); }');
  docs.splice(1,docs.length-1,helper,nested,unused,alt,dep,appObject);
  const unit=(doc,output)=>({directory:build.path,file:doc.uri.path,output});
  const db=[unit(main,'CMakeFiles/app.dir/main.o'),unit(dep,'zephyr/CMakeFiles/drivers.dir/radio.o'),unit(appObject,'CMakeFiles/app.dir/hw.o')];
  let reads=0;
  api.workspace.fs={stat:async()=>({type:1,size:100,mtime:1}),readFile:async u=>{
    if (u.path.endsWith('/compile_commands.json')) {reads++;return Buffer.from(JSON.stringify(db));}
    if (u.path.endsWith('/CMakeCache.txt')) return Buffer.from('APPLICATION_SOURCE_DIR:PATH=/work/app\n');
    throw Error('missing fixture file');
  }};
  flow.target.buildDir=()=>build;sources.catalog.root_for=()=>true;
  await flow.include_source(alt.uri);await flow.refresh();
  const first=messages.at(-1);
  const membership=model=>Object.fromEntries(model.files.map(row=>[row.uri,[row.inBuild,row.applicationRoot]]));
  assert.deepEqual(membership(first),Object.fromEntries(
    [[main,true,true],[helper,true,true],[nested,true,true],[appObject,true,true],[dep,true,false],[alt,false,false]]
      .map(([doc,member,root])=>[doc.uri.toString(),[member,root]])));
  assert.deepEqual(first.functions.find(fn=>fn.name==='main').calls.find(call=>call.name==='other').targets,[]);
  assert.equal(first.applicationFiles,4);
  assert.equal(reads,1);
  // Change database membership without changing the metadata stamp. An explicit parse rereads it.
  db.push(unit(alt,'CMakeFiles/app.dir/optional.o'));await flow.analyze_application();
  assert.equal(reads,2);
  const [started,second,done]=messages.slice(-3);
  assert.deepEqual([started.type,started.status,done.type,done.status],['projectAnalysisState','running','projectAnalysisState','ready']);
  assert.deepEqual([done.parsed,done.reused,done.applicationFiles],[6,0,5]);
  assert.deepEqual(membership(second)[alt.uri.toString()],[true,true]);
  assert.deepEqual(second.functions.find(fn=>fn.name==='main').calls.find(call=>call.name==='other').targets,[second.functions.find(fn=>fn.name==='other').id]);
  assert.ok(!second.files.some(f=>f.uri===unused.uri.toString()));
  await flow.refresh();assert.equal(messages.at(-1).parsed,0);assert.equal(messages.at(-1).reused,6);
});

test('a manual parse interrupted by edits finishes the latest revision and reports trust and errors',async t=>{
  const {flow,api,docs,messages}=host_fixture();t.after(()=>flow.dispose());
  const list=api.workspace.findFiles;
  let unblock,started;
  const dispatched=new Promise(resolve=>{started=resolve;});
  api.workspace.findFiles=()=>{started();return new Promise(resolve=>{unblock=resolve;});};
  const first=flow.analyze_application();await dispatched;
  await flow.analyze_application();flow.schedule(docs[0].uri);
  api.workspace.findFiles=list;await flow.refresh(undefined,true);unblock([]);await first;
  assert.deepEqual(messages.map(m=>m.status),['running','ready','ready']);
  assert.equal(messages.at(-1).parsed,3);assert.equal(messages.at(-1).applicationFiles,3);
  api.workspace.findFiles=async()=>{throw Error('Unavailable');};await flow.analyze_application();
  assert.equal(messages.at(-1).type,'projectAnalysisState');assert.equal(messages.at(-1).status,'error');
  api.workspace.isTrusted=false;await flow.analyze_application();
  assert.equal(messages.at(-1).type,'projectAnalysisState');assert.equal(messages.at(-1).status,'restricted');
});

test('index and navigation include files and locations beyond the former limits',async t=>{
  const {flow,docs,messages,opened}=host_fixture();t.after(()=>flow.dispose());
  const text=Array.from({length:28},(_,i)=>'void fn_'+i+'() { external(); }').join('\n');
  for (let i=0;i<90;i++) docs.push({...docs[0],uri:new uri('/work/app/part'+i+'.c'),text});
  await flow.refresh();
  const model=messages.at(-1);
  assert.equal(model.scanned,93);assert.equal(model.omitted,0);assert.ok(model.functions.length>2500);
  const site=model.functions.find(fn=>fn.uri===docs.at(-1).uri.toString() && fn.name==='fn_27').calls[0];
  await flow.reveal({revision:model.revision,id:site.id});
  assert.equal(opened.at(-1)[1],28);
});

test('sysbuild chooses the compilation database owned by the selected app across image domains',async t=>{
  const os_path=require('node:path'),{pathToFileURL,fileURLToPath}=require('node:url');
  class local_uri {
    constructor(name) {
      this.fsPath=os_path.resolve(name);this.url=pathToFileURL(this.fsPath);
      this.scheme='file';this.authority='';this.path=decodeURIComponent(this.url.pathname);
    }
    toString() {return this.url.href;}
    with({path}) {const next=new URL(this.url);next.pathname=path;return new local_uri(fileURLToPath(next));}
  }
  const {flow,api,docs,sources,messages}=host_fixture();t.after(()=>flow.dispose());
  const root=new local_uri(os_path.join(process.cwd(),'.cache','virtual-sysbuild'));
  const child=name=>new local_uri(os_path.join(root.fsPath,name));
  const app=child('app'),build=child('build'),image=child('build/image'),boot=child('build/boot');
  flow.application=app;flow.folder={uri:root};
  const entry=child('app/main.c');docs.splice(0,docs.length,{...docs[0],uri:entry});
  const content=new Map();
  const add=(dir,name,text)=>content.set(os_path.join(dir.fsPath,name).toLowerCase(),Buffer.from(text));
  add(build,'CMakeCache.txt','CMAKE_PROJECT_NAME:STATIC=sysbuild_toplevel');
  add(build,'domains.yaml',JSON.stringify({default:'boot',build_dir:build.fsPath,domains:[
    {name:'boot',build_dir:boot.fsPath},{name:'image',build_dir:image.fsPath}]}));
  add(boot,'CMakeCache.txt','APPLICATION_SOURCE_DIR:PATH='+child('bootapp').fsPath);
  add(image,'CMakeCache.txt','APPLICATION_SOURCE_DIR:PATH='+app.fsPath);
  add(image,'compile_commands.json',JSON.stringify([{directory:image.fsPath,file:entry.fsPath,
    arguments:['cc','-imacros','zephyr/include/generated/zephyr/autoconf.h','-c',entry.fsPath]}]));
  add(build,'zephyr/.config','CONFIG_IMAGE=2\n');
  add(boot,'zephyr/.config','CONFIG_IMAGE=3\n');
  add(image,'zephyr/.config','CONFIG_IMAGE=1\n');
  api.workspace.fs={readFile:async uri=>content.get(uri.fsPath.toLowerCase()),stat:async()=>({type:1,mtime:1,size:20})};
  api.workspace.findFiles=async()=>[];flow.target.buildDir=()=>build;
  sources.catalog.root_for=()=>true;
  await flow.refresh();
  assert.equal(messages.at(-1).mode,'database');
  assert.equal(messages.at(-1).scanned,1);assert.equal(messages.at(-1).functions[0].uri,entry.toString());
  const context=await flow.macro_context(flow.file_by_uri.get(entry.toString()),docs[0].text);
  assert.equal(context.macros.get('CONFIG_IMAGE'),'1');
});

function exercise(view) {
  const sent=[],t=(_,en)=>en,flow=ZephyrProjectFlow.mount({t,send:(op,m)=>sent.push([op,m])});
  document.body.append(flow.root);flow.update(view);
  const q=s=>flow.root.querySelector(s),all=s=>[...flow.root.querySelectorAll(s)];
  const by_name=name=>view.functions.find(fn=>fn.name===name);
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const main=by_name('main'),driver=by_name('start_driver'),many=by_name('fanout');
  const site_sel=site=>'[data-site="'+site.id+'"]',edge_sel=site=>'[data-edge="'+site.id+'"]';
  const peer=site=>q('[data-call-site="'+site.id+'"]');
  function check_sites(calls) {
    const nodes=all('.function-graph-grid [data-call-site]');
    check(nodes.length===calls.length && all('.function-edge').length===calls.length &&
      all('.function-site').length===calls.length,'one visible card, arrow and source link per call');
    calls.forEach((site,index)=>{
      check(Number(nodes[index].dataset.callSite)===site.id,'order follows source line and column');
      check(nodes[index].querySelector('.function-expression').textContent===site.name+'('+site.args+')','card shows that call expression');
      check(q(edge_sel(site)) && q(site_sel(site)),'same site identifies its line and arrow');
      if (index) check(nodes[index].getBoundingClientRect().top>=nodes[index-1].getBoundingClientRect().bottom,'separate rows');
    });
    check(new Set(all('.function-edge-ink').map(path=>path.getAttribute('d'))).size===calls.length,'arrows have distinct geometry');
  }
  const message=id=>sent.at(-1)?.[0]==='reveal' && sent.at(-1)[1].id===id && sent.at(-1)[1].revision===42;
  const owner=()=>Number(q('.function-owner').dataset.definition);
  const choose=fn=>{const pick=q('.flow-tools select');pick.value=String(fn.id);pick.dispatchEvent(new Event('change'));};
  check(owner()===main.id,'open the application entry');
  check(q('.function-wires marker') && all('.function-edge-ink').every(path=>path.getAttribute('marker-end') && path.getTotalLength()>8),'real nonempty arrow paths');
  check_sites(main.calls);
  const starts=all('.function-edge-ink').map(path=>path.getPointAtLength(0).y);
  check(starts.every((v,i)=>!i || v>starts[i-1]),'call-site ports leave the owner in source order');
  const [first,second,external,last]=main.calls;
  check(first.line===second.line && q(site_sel(first)).textContent!==q(site_sel(second)).textContent,'same-line call locations distinguish columns');
  q(edge_sel(first)+' .function-edge-hit').dispatchEvent(new MouseEvent('click',{bubbles:true}));
  check(!sent.length && q('.function-inspector').textContent.includes('main → start_driver') &&
    q(edge_sel(first)).getAttribute('aria-pressed')==='true' &&
    q(edge_sel(second)).getAttribute('aria-pressed')==='false' && all('.function-inspector .pan-link').length===1 &&
    parseFloat(getComputedStyle(q(edge_sel(first)+' .diagram-ink')).strokeWidth)>2,'pin only the selected occurrence');
  q('.function-inspector .pan-link button').click();check(message(first.id),'open first call site from selected edge');
  q(site_sel(second)).click();check(message(second.id),'the second call has its own source location');
  const prior=sent.length;flow.focus_file(main.uri,second.line,second.column);
  check(sent.length===prior && q(site_sel(second)).getAttribute('aria-current')==='location' &&
    q(edge_sel(second)).classList.contains('current-edge') && !q(edge_sel(first)).classList.contains('current-edge'),
    'native column selects only its own call and directed edge');
  check(q(edge_sel(external)).classList.contains('terminal-edge') && q('.function-terminal').textContent.includes('No implementation in this index'),'external unresolved terminal');
  check(external.name==='printf' && last.name==='printf' && external.line===12 && last.line===14,'two unresolved printf calls match the source example');
  q(edge_sel(external)+' .diagram-hit').dispatchEvent(new MouseEvent('click',{bubbles:true}));
  check(getComputedStyle(q(edge_sel(external)+' .diagram-ink')).strokeDasharray!=='none','selection preserves unresolved call notation');
  peer(last).querySelector('.function-lookup').click();
  check(sent.at(-1)[0]==='definition' && sent.at(-1)[1].id===last.id && sent.at(-1)[1].revision===42,'language service receives the second unresolved occurrence');
  check(q('.flow-status').textContent.includes('Parsed 1') && q('.flow-status').textContent.includes('Reused 3') && !q('.flow-status').title.includes('80'),'incremental index status');
  const card=peer(second),beforePin=sent.length;
  card.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
  check(q('.function-calls [role=tooltip]').textContent.includes('device.c'),'hover exposes definition location');
  card.click();check(owner()===main.id && sent.length===beforePin && q('.function-inspector').textContent.includes('start_driver(7)') &&
    !q('.function-inspector').textContent.includes('start_driver(42)'),'pin just the second call without moving the editor');
  const camera=flow.graph.camera;
  Object.assign(camera,{x:743,y:-62,scale:2});camera.apply();
  camera.controls.querySelector('.diagram-locate').click();
  const pinned=card.getBoundingClientRect(),frame=flow.graph.viewport.getBoundingClientRect();
  check(camera.scale===1 && Math.abs(pinned.left+pinned.width/2-frame.left-frame.width/2)<3 &&
    Math.abs(pinned.top+pinned.height/2-frame.top-frame.height/2)<3,'camera restores the pinned call occurrence');
  card.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  check(message(second.id),'double click opens the occurrence, including its column');
  const beforeExpand=sent.length;
  card.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  const context=[...document.querySelectorAll('[role=menuitem]')];
  context.find(b=>b.textContent==='Show callees').click();
  check(owner()===driver.id && sent.length===beforeExpand,'expand the graph across files without moving the source cursor');
  q('.function-graph-tools button:first-child').click();check(q('[data-definition="'+main.id+'"]'),'caller from another file');
  check_sites([by_name('probe').calls[0],first,second]);
  peer(first).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));check(message(first.id),'reverse view opens exact call in caller');
  q(site_sel(second)).click();flow.focus_file(main.uri,second.line,second.column);
  check(owner()===driver.id && q(site_sel(second)).getAttribute('aria-current')==='location','incoming call click stays on the selected graph root');
  const alt=key=>window.dispatchEvent(new KeyboardEvent('keydown',{key,altKey:true,bubbles:true}));
  alt('ArrowLeft');check(q('.function-graph-tools button:last-child').getAttribute('aria-pressed')==='true','back restores call direction');
  q('.flow-tools button').click();check(owner()===main.id && q('.function-inspector').textContent.includes('start_driver(7)'),'history restores the second occurrence across files');
  alt('ArrowRight');check(owner()===driver.id,'forward restores graph root');
  choose(by_name('review'));q('.function-graph-tools button:last-child').click();
  const terms=all('.function-terminal');check(terms.some(n=>n.textContent.includes('Indirect call')) &&
    terms.some(n=>n.textContent.includes('Unexpanded macro')),'indirect and macro sites stay terminal');
  const candidates=q('.function-candidates');candidates.open=true;candidates.dispatchEvent(new Event('toggle'));
  check(candidates.querySelectorAll('[data-definition]').length===2,'ambiguous targets remain candidates');
  check(!all('.function-graph-grid > [data-definition]').some(node=>node.textContent.includes('overload')),'no inferred definition edge for ambiguity');
  choose(by_name('rec'));check(all('.function-graph-grid > .function-node').length===2 && q('.function-graph-grid').textContent.includes('Recursive'),'recursion stays bounded');
  choose(many);check_sites(many.calls);
  const [left,right]=many.calls;
  check(left.name===right.name && left.args===right.args && left.line===right.line && left.column<right.column,
    'identical calls on the same line have separate source coordinates');
  peer(right).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));check(message(right.id),'open second of two identical expressions');
  flow.focus_file(many.uri,many.calls.at(-1).line,many.calls.at(-1).column);
  check(q(site_sel(many.calls.at(-1))).getAttribute('aria-current')==='location','last call can be followed without paging or expanding');
  const lastBox=peer(many.calls.at(-1)).getBoundingClientRect(),viewport=flow.graph.viewport.getBoundingClientRect();
  check(lastBox.top>=viewport.top && lastBox.bottom<=viewport.bottom,'following native source pans the last occurrence into view');
  const body=flow.root.getBoundingClientRect(),cards=all('.function-graph-grid > .function-node').map(n=>n.getBoundingClientRect());
  check(cards.every(box=>box.width>0 && box.left>=body.left && box.right<=body.right+.1),'graph fits within its actual panel width');
  const library=Array.from({length:2201},(_,i)=>({...main,id:3000+i,name:'fn_'+i,line:1,end:2,calls:[]}));
  library[11]={...library[11],name:'open_bus',path:'drivers/spi/a.c',uri:'file:///drivers/spi/a.c'};
  library[12]={...library[12],name:'open_bus',path:'drivers/uart/a.c',uri:'file:///drivers/uart/a.c'};
  flow.update({...view,functions:library,entries:[]});
  const picker=q('.flow-tools select'),find=q('.flow-tools input');
  check(picker.options.length<=102 && picker.querySelector('[value=next]'),'large indexes page the visible picker');
  const cachedOption=picker.querySelector('[value="3011"]');
  let unrelatedReads=0;
  const unrelated=library[1890];
  const originalUri=unrelated.uri;
  Object.defineProperty(unrelated,'uri',{configurable:true,get(){unrelatedReads++;return originalUri;}});
  flow.focus_file(library[11].uri,1,1);
  flow.focus_file(library[12].uri,1,1);
  check(!unrelatedReads && owner()===3012 && picker.querySelector('[value="3011"]')===cachedOption,
    'cursor switches use only one file and reuse the live picker page');
  Object.defineProperty(unrelated,'uri',{value:originalUri,writable:true});
  const filterName=value=>{find.value=value;find.dispatchEvent(new Event('input'));};
  filterName('open_bus');
  check(picker.options.length===2,'same named functions are kept distinct');
  let reads=0;
  const originalName=unrelated.name;
  Object.defineProperty(unrelated,'name',{configurable:true,get(){reads++;return originalName;}});
  filterName('OPEN_BUS Drivers\\Uart a.c');
  check(picker.options.length===1 && picker.value==='3012','disambiguate by path regardless of slash style and case');
  filterName('open_bus');
  check(picker.options.length===2 && !reads,'refinement and backspace reuse the name index');
  Object.defineProperty(unrelated,'name',{value:originalName,writable:true});
  find.value='fn_2200';find.dispatchEvent(new Event('input'));
  check(picker.querySelectorAll('option:not(:disabled)').length===1 && picker.selectedOptions[0].disabled,'search the whole index and prompt for an explicit choice');
  choose(library.at(-1));check(owner()===5200,'definition past two thousand remains reachable');
  find.value='__missing__';find.dispatchEvent(new Event('input'));
  const filter=q('.flow-search-state');
  check(!filter.hidden && filter.textContent.includes('No matching functions') && filter.textContent.includes('fn_2200') &&
    picker.disabled && owner()===5200,'an empty search identifies the graph that is still displayed');
  filter.querySelector('button').click();
  check(filter.hidden && find.value==='' && document.activeElement===find && !picker.disabled && picker.value==='5200',
    'clear the search and restore the selected function on its original page');
  const count=sent.filter(([op])=>op==='controlFlow').length;
  q('.function-modes button:last-child').click();
  const [op,req]=sent.at(-1);check(op==='controlFlow' && req.id===5200 &&
    sent.filter(([op])=>op==='controlFlow').length===count+1,'flow is requested lazily for the focused symbol');
  const chart={nodes:[{id:0,name:'fn_2200',kind:'start',line:1,column:5},{id:1,name:'ready',kind:'decision',line:2,column:2},
    {id:2,name:'',kind:'end',line:3,column:0}],entry:0,edges:[{from:0,to:1,label:''},{from:1,to:2,label:'yes'},{from:1,to:1,label:'no'}]};
  flow.receive_control({...req,request:req.request-1,graph:chart});check(!q('.pan-node.decision'),'obsolete control graph ignored');
  flow.receive_control({...req,graph:chart});
  const nodes=flow.control.data.nodes,values=nodes.values;
  let scans=0;
  nodes.values=function(){scans++;return values.call(this);};
  flow.focus={uri:library.at(-1).uri,line:2,column:2};
  flow.follow_statement();
  const initialScans=scans;
  for (let i=0;i<100;i++) {flow.focus.column=i+2;flow.follow_statement();}
  check(initialScans<=2 && scans===initialScans,'moving the cursor reuses the active statement line index');
  delete nodes.values;
  const condition=q('.pan-node.decision');check(condition && q('.diagram-branch-label') && q('.function-calls').hidden,'control flow drawn in its own mode');
  condition.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  check(sent.at(-1)[0]==='flowLocation' && sent.at(-1)[1].step===1 && sent.at(-1)[1].id===5200,'control flow jumps carry the selected owner and statement');
  q('.function-modes button:first-child').click();check(!q('.function-calls').hidden,'return to the same cross-function graph');
  for (const [state,hint] of [['stale','Analyze application'],['error','Analyze application'],['restricted','Trust']]) {
    flow.update({status:state});
    check(find.disabled && picker.disabled && !q('.function-owner') && !q('.function-inspector button') &&
      q('.flow-status').textContent.includes(hint),'unavailable indexes withdraw stale source locations: '+state);
    flow.receive_control({...req,graph:chart});
    check(!q('.pan-node.decision'),'a delayed control-flow result cannot restore obsolete statements');
  }
  library[12]={...library[12],path:'other.c',uri:'file:///other.c'};
  flow.update({...view,functions:library,entries:[],revision:43});
  filterName('open_bus drivers/uart');
  check(!picker.options.length && !flow.functionsIn('file:///drivers/uart/a.c').length,
    'a refreshed revision drops old file ranges and paths');
  filter.querySelector('button').click();
  check(!find.disabled && !picker.disabled && picker.value==='5200' && owner()===5200,'a refreshed index restores the selected function and picker page');
  flow.update({...view,functions:[],entries:[],scanned:0});check(q('.function-empty').textContent.includes('No indexed functions'),'index emptied after refresh');
}

test('function nodes, directed call edges and native source locations in compact and wide browsers',browser_required,async t=>{
  const files=[
    file('main.c',['int main(void) {','  start_driver(42); start_driver(7);',...Array(9).fill(''),
      '  printf("hello");','', '  printf("value = %d", 7);','}']),
    file('drivers/device.c',['int start_driver(int n) { return n; }','void overload(void) {}']),
    file('src/review.c',['void review(int (*fn)(int)) {','  fn(9);','  HOOK(3);','  overload();','}',
      'void rec(void) { rec(); }','void fanout(void) {','  missing_0(0); missing_0(0);',
      ...Array.from({length:10},(_,i)=>'  missing_'+(i%6)+'('+i+');'),'}']),
    file('plugins/other.c',['void overload(void) {}']),
    file('app/probe.c',['void probe(void) { start_driver(10); }'])
  ];
  const {locations,...data}=build_project_flow(files);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','project_panorama','project_function_graph','project_flow'],
    styles:['project_flow','project_panorama','project_diagram'],exercise,
    input:{...data,status:'ready',revision:42,mode:'application',scanned:files.length,parsed:1,reused:3}});
});

test('call relationships show runtime branches, compile guards and macro arguments in either direction',browser_required,async t=>{
  const files=[
    file('main.c',['#define SAMPLE_COUNT 3','void run(int ready) {','  emit(SAMPLE_COUNT);','#ifdef CONFIG_TRACE',
      '  if (ready) emit(1); else emit(2);','#endif','}']),
    file('emit.c',['void emit(int sample) {}'])
  ];
  const {functions}=build_project_flow(files);
  await exercise_webview(t,{scripts:['ui','project_diagram','project_function_graph'],
    styles:['project_flow','project_panorama','project_diagram'],input:functions,exercise:functions=>{
      const opened=[],graph=ZephyrProjectFunctionGraph.mount({t:(_,en)=>en,reveal:row=>opened.push(row.id),remember:()=>{}});
      document.body.append(graph.root);
      graph.set_model(functions);
      const run=functions.find(fn=>fn.name==='run'),emit=functions.find(fn=>fn.name==='emit');
      const [always,yes,no]=run.calls;
      const check=(ok,detail)=>{if (!ok) throw Error(detail);};
      const card=site=>graph.grid.querySelector('[data-call-site="'+site.id+'"]');
      function check_branches() {
        check(graph.links.length===3,'preserve three distinct occurrences');
        check(!/ready|CONFIG_TRACE/.test(card(always).textContent),'unguarded call was marked conditional');
        check(card(always).querySelector('.diagram-guard.macro')?.textContent.includes('SAMPLE_COUNT'),'distinguish the macro argument from a branch');
        for (const [site,branch] of [[yes,'true'],[no,'false']]) {
          const node=card(site),label=node.textContent;
          check(label.includes('ready') && label.includes('CONFIG_TRACE') && label.toLowerCase().includes(branch),'visible branch and macro: '+label);
          const edge=graph.grid.querySelector('[data-edge="'+site.id+'"]');
          const tip=edge.getAttribute('aria-label');
          check(tip.includes('CONFIG_TRACE') && tip.includes('ready') && tip.toLowerCase().includes(branch),'accessible edge details: '+tip);
          edge.querySelector('.diagram-hit').dispatchEvent(new MouseEvent('click',{bubbles:true}));
          const detail=graph.info.querySelector('.function-guard-details');
          check(detail?.textContent.includes('CONFIG_TRACE') && detail.textContent.toLowerCase().includes(branch),'selection matches the occurrence');
          const jump=detail.querySelector('button');
          jump.click();check(site.guards.some(g=>g.id===opened.at(-1)),'navigate to controlling source');
          graph.info.querySelector('.pan-link button').click();check(opened.at(-1)===site.id,'navigate to the original call');
        }
      }
      graph.set_owner(run);check_branches();
      graph.set_owner(emit);graph.change_direction('in');check_branches();
    }});
});

test('a statement drills down across files and one Alt+Left restores that exact statement',browser_required,async t=>{
  const {function_flow}=require('../extension/source_control_flow');
  const files=[
    file('main.c',['int main(int (*fp)(int)) {','  int value = work(1) +',
      '    work(2) + sizeof(work(8)); work(4);','  fp(value);','  overload();','  k_msleep(2) + k_msleep(8);','  return missing();','}']),
    file('a.c',['int work(int n) { return n; }','void overload(void) {}']),
    file('b.c',['void overload(void) {}'])
  ];
  const {locations,...model}=build_project_flow(files);
  const graphs=Object.fromEntries(model.functions.map(fn=>{
    const {file,row}=locations.get(fn.id);return [fn.id,function_flow(file.text,row)];
  }));
  await exercise_webview(t,{scripts:['ui','project_diagram','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','project_panorama','project_function_graph','project_flow'],
    styles:['project_flow','project_panorama','project_diagram'],input:{model:{...model,status:'ready',revision:1},graphs},
    exercise:({model,graphs})=>{
      const sent=[],flow=ZephyrProjectFlow.mount({t:(_,en)=>en,send:(op,request)=>sent.push([op,request])});
      const check=(ok,msg)=>{if (!ok) throw Error(msg);};
      const clickFlow=()=>flow.flowTab.click();
      const receive=()=>{const [op,req]=sent.at(-1);check(op==='controlFlow','flow requested');flow.receive_control({...req,graph:graphs[req.id]});};
      const find=label=>[...flow.control.scene.querySelectorAll('.pan-node')].find(n=>n.innerText.includes(label));
      const actions=()=>[...flow.control.info.querySelectorAll('.pan-selection button')];
      const alt=key=>window.dispatchEvent(new KeyboardEvent('keydown',{key,altKey:true,bubbles:true}));
      document.body.append(flow.root);flow.update(model);clickFlow();receive();
      const main=model.functions.find(f=>f.name==='main'),work=model.functions.find(f=>f.name==='work');
      find('int value = work').click();
      const entry=actions().filter(b=>b.textContent.startsWith('Enter callee'));
      check(entry.length===2 && entry[0].textContent.endsWith('L2:15') && entry[1].textContent.endsWith('L3:5'),
        'two distinct calls in a multiline expression, excluding sizeof and the next statement');
      check(!actions().some(b=>b.textContent.startsWith('Look up API')),'resolved local calls retain compact actions');
      const step=flow.control.selected;
      entry[1].click();receive();
      check(flow.selected===work.id && flow.control.selected===graphs[work.id].entry,'enter the resolved callee at its entry');
      alt('ArrowLeft');check(flow.selected===main.id && flow.control.selected===step,'one back restores the calling statement');
      alt('ArrowRight');check(flow.selected===work.id && flow.control.selected===graphs[work.id].entry,'one forward restores the callee');
      alt('ArrowLeft');
      find('k_msleep(2)').click();
      const lookups=actions().filter(b=>b.textContent.startsWith('Look up API'));
      check(lookups.length===1 && lookups[0].textContent.includes('k_msleep'),'one manual action per external API');
      const sleep=flow.control.selected;
      lookups[0].click();
      check(sent.at(-1)[0]==='manual' && sent.at(-1)[1].id===main.calls.find(s=>s.name==='k_msleep').id &&
        sent.at(-1)[1].revision===model.revision && sleep===flow.control.selected,'lookup keeps the step and sends a trusted handle');
      for (const [symbol,call,op] of [['fp(value)','fp','reveal'],['overload();','overload','definition'],['return missing','missing','definition']]) {
        const node=find(symbol);node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
        const menu=[...document.querySelectorAll('[role=menuitem]')],item=menu.find(b=>b.textContent.includes(' · '+call+' · L'));
        check(item && !item.textContent.startsWith('Enter callee'),'unknown and ambiguous calls offer navigation without a guessed edge');
        item.click();check(sent.at(-1)[0]===op && sent.at(-1)[1].id===main.calls.find(s=>s.name===call).id,'exact source location for '+call);
      }
    }});
});

test('the application panorama opens and navigates the indexed function path in place',browser_required,async t=>{
  const {function_flow}=require('../extension/source_control_flow');
  const app=file('main.c',['int main(int value) {','  if (value) {','    emit(1);','  } else {','    emit(2);','  }','  while (1);','}',
    'K_SEM_DEFINE(ready, 0, 1);']);
  const lib=file('library.c',['void emit(int n) { return; }']);
  app.applicationRoot=true;lib.applicationRoot=false;
  const {locations,...flow}=build_project_flow([app,lib]);
  const graphs=Object.fromEntries(flow.functions.map(fn=>{
    const {file,row}=locations.get(fn.id);return [fn.id,function_flow(file.text,row)];
  }));
  const model={...flow,type:'projectFlow',status:'ready',mode:'database',revision:1,scanned:2,applicationUri:'vscode-remote://workspace/work/app'};
  await exercise_webview(t,{frameGraphs:true,scripts:['ui','studioToolbar','resultList','classDiagram','call_paths','projectCallTree','sourceRelations',
    'project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','flowRoutePalette','project_inline_flow','project_panorama_modules','project_panorama','project_function_graph',
    'project_flow','project_concurrency','project_object_trace','source_uml_model','source_uml_view','project_studio'],
    styles:['project_studio','project_flow','project_panorama','project_diagram'],
    body:'<main id="project-studio"></main><script>const messages=[];function acquireVsCodeApi(){return {postMessage:m=>messages.push(m),getState:()=>({}),setState(){}};}</script>',
    input:{model,graphs},exercise:({model,graphs})=>{
      const check=(ok,label)=>{if (!ok) throw Error(label);};
      const receive=data=>window.dispatchEvent(new MessageEvent('message',{data}));
      const latest=()=>messages.filter(m=>m.op==='controlFlow').at(-1);
      const deliver=req=>receive({...req,type:'projectControlFlow',graph:graphs[req.id]});
      const alt=key=>window.dispatchEvent(new KeyboardEvent('keydown',{key,altKey:true,bubbles:true}));
      const q=s=>document.querySelector(s);
      const button=(root,text)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text);
      const level=text=>button(q('.pan-levels'),text);
      const canvas=()=>q('.pan-path .pan-viewport'),nodes=()=>[...canvas().querySelectorAll('.pan-node')];
      const selected=()=>canvas().querySelector('[aria-pressed="true"].pan-node')?.textContent;
      const main=model.functions.find(f=>f.name==='main'),emit=model.functions.find(f=>f.name==='emit');
      receive(model);const first=latest();
      check(first?.id===main.id && level('Control flow and relationships').getAttribute('aria-pressed')==='true','single application function opens its flow, including when it calls library sources');
      deliver(first);check(canvas().checkVisibility() && nodes().some(n=>n.textContent.includes('if (value)')) &&
        nodes().some(n=>n.textContent.includes('while (1)')),'the project tab displays the actual control graph');
      const native=line=>receive({type:'projectLocation',uri:main.uri,line,column:4});
      native(7);
      const falseEdge=()=>canvas().querySelector('.diagram-edge[data-kind=flow][data-arm=no]');
      falseEdge().dispatchEvent(new Event('diagram-pick'));
      receive({...model,revision:11});native(7);deliver(latest());
      check(falseEdge().getAttribute('aria-pressed')==='true' && q('.pan-path .pan-selection').textContent.includes('emit(2)'),
        're-index and a replayed editor cursor preserve the selected false edge');
      receive({...model,revision:12});native(3);deliver(latest());
      check(selected()?.includes('emit(1)') && falseEdge().getAttribute('aria-pressed')==='false',
        'a new native cursor movement during parsing still takes precedence');
      const site=nodes().find(n=>n.textContent.includes('emit(2)'));check(site,'second occurrence displayed');site.click();
      const callStep=selected(),actions=q('.pan-path .pan-selection');
      button(actions,'Open source').click();const jump=messages.at(-1);
      check(jump.op==='flowLocation' && jump.id===main.id && graphs[main.id].nodes[jump.step].line===5,'opens second call on its own line');
      [...actions.querySelectorAll('button')].find(b=>b.textContent.startsWith('Enter callee')).click();
      const second=latest();check(second.id===emit.id,'drill into the library function in place');deliver(second);
      check(q('.project-views button').getAttribute('aria-pressed')==='true' && canvas().checkVisibility(),'drill stays on project tab');
      alt('ArrowLeft');check(selected()===callStep,'back restores exact caller statement inside project');
      alt('ArrowRight');check(q('.pan-path .pan-caption').textContent==='emit','forward restores callee in project');
      const scopes=q('.project-design .pan-scope');
      button(scopes,'Full build').click();check(level('Control flow and relationships').parentElement.hidden,'full build keeps its project-wide panorama');
      alt('ArrowLeft');check(canvas()?.checkVisibility() && q('.pan-path .pan-caption').textContent==='emit','back from the full build restores the open application path');
      const calls=messages.filter(m=>m.op==='controlFlow').length;
      level('Relationships').click();
      const relation=q('.project-design > .project-panorama'),relationNode=relation.querySelector('.pan-node.fn');
      check(relationNode?.checkVisibility(),'relations available from single-function design');relationNode.click();
      const previous=relationNode.getAttribute('aria-label');level('Control flow and relationships').click();
      check(canvas().checkVisibility() && messages.filter(m=>m.op==='controlFlow').length===calls,'switching back uses shared CFG cache');
      level('Relationships').click();check(relation.querySelector('.pan-node[aria-pressed="true"]')?.getAttribute('aria-label')===previous,'same relation selection');
      const multi={...model,revision:2,applicationUri:model.applicationUri+'/other',files:model.files.map(f=>({...f,applicationRoot:true}))};
      receive(multi);const fresh=latest();
      check(level('Control flow and relationships').getAttribute('aria-pressed')==='true' && canvas().checkVisibility() &&
        fresh.id===main.id && fresh.revision===2,'multi-file application requests its entry flow on the panorama without an extra click');
      deliver(first);check(!canvas().querySelector('.pan-node'),'late prior-revision response cannot replace current path');
      deliver(fresh);
      const path=q('.pan-path .pan-call-path');
      check(nodes().some(n=>n.dataset.control==='if') && nodes().some(n=>n.dataset.control==='while') &&
        path.querySelector('.call-level[aria-current=step]')?.dataset.fn===String(main.id) &&
        !canvas().querySelector('.pan-node.fn,.diagram-edge[data-kind=call],.diagram-edge[data-kind="function-body"]'),
        'the application path identifies main without mixing relationship edges into its execution flow');
      path.querySelector('.call-down').click();
      const group=path.querySelector('.call-group');
      check(group.querySelector('.call-name').textContent.includes('emit') && group.querySelectorAll('.call-site').length===2,
        'both calls to emit are available from the path');
      level('Relationships').click();
      framePanorama(relation);
      const symbol=name=>[...relation.querySelectorAll('.pan-node.fn')].find(node=>node.textContent.includes(name));
      symbol('main').click();
      button(relation.querySelector('.pan-selection'),'Open source').click();
      check(messages.at(-1).op==='reveal' && messages.at(-1).id===main.id,'project symbol opens its definition using the project handle');
      const umlPage=q('.source-uml'),activeUml=()=>umlPage.querySelector('.uml-activity .pan-node[aria-pressed=true]');
      const returnToOrigin=()=>button(umlPage,'Return to panorama selection');
      const graphPosition=()=>relation.querySelector('.pan-scene').style.transform;
      const callee=symbol('emit');
      // Open a different function's UML from the relationship view, preserving the selected symbol and camera.
      callee.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2}));
      button(q('[role=menu]'),'Show details').click();
      const calleePosition=graphPosition(),calleeLabel=callee.getAttribute('aria-label');
      const calleeSelected=()=>relation.checkVisibility() &&
        relation.querySelector('.pan-node.fn[aria-pressed=true]')?.getAttribute('aria-label')===calleeLabel;
      button(relation.querySelector('.pan-selection'),'Open UML activity diagram').click();
      check(umlPage.checkVisibility() && latest().id===emit.id,'selected callee opens its own activity');
      deliver(latest());
      check(umlPage.querySelector('.uml-activity .pan-caption').textContent.includes('emit') && activeUml(),'selected callee activity has its entry selected');
      alt('ArrowLeft');
      check(calleeSelected(),'Alt+Left returns from UML to the selected callee in the relationship view');
      alt('ArrowRight');
      check(umlPage.checkVisibility() && umlPage.querySelector('.uml-activity .pan-caption').textContent.includes('emit'),
        'Alt+Right opens the same callee activity again');
      returnToOrigin().click();
      check(calleeSelected() && graphPosition()===calleePosition,'return restores the selected callee and camera');
      symbol('main').click();
      level('Control flow and relationships').click();
      framePanorama(q('.pan-path'));
      const occurrence=nodes().find(n=>n.classList.contains('step') && n.textContent.includes('emit(2)'));
      occurrence.click();
      button(q('.project-views'),'UML design diagrams').click();
      check(activeUml()?.textContent.includes('emit(2)'),'the visible UML tab follows the exact second call in main');
      button(activeUml().closest('.project-panorama').querySelector('.pan-selection'),'Open source').click();
      check(messages.at(-1).op==='flowLocation' && messages.at(-1).id===main.id &&
        graphs[main.id].nodes[messages.at(-1).step].line===5,'the focused UML step resolves to its actual caller and source line');
      umlPage.querySelector('.uml-activity .pan-node.decision').click();
      returnToOrigin().click();
      check(canvas().checkVisibility() && selected()?.includes('emit(2)'),'return survives inspecting a different UML node');
      level('Relationships').click();
      framePanorama(relation);
      const secondSite=[...relation.querySelectorAll('.pan-node.site')].find(n=>n.textContent.includes('emit(2)'));
      secondSite.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2}));
      button(q('[role=menu]'),'Open UML activity diagram').click();
      check(activeUml()?.textContent.includes('emit(2)'),'the call-site context menu opens the owning statement, even without first selecting the site');
      returnToOrigin().click();
      check(relation.checkVisibility() && relation.querySelector('.pan-node.site[aria-pressed=true]')?.textContent.includes('emit(2)'),
        'the relation view restores the second call site');
      relation.querySelector('.pan-node.object').click();
      button(relation.querySelector('.pan-selection'),'Open UML communication diagram').click();
      check(umlPage.querySelector('.uml-communication .pan-node.object[aria-pressed=true]')?.textContent.includes('ready'),
        'semaphore navigation focuses the corresponding application UML participant');
      returnToOrigin().click();
      check(relation.querySelector('.pan-node.object[aria-pressed=true]')?.textContent.includes('ready'),'return restores the semaphore selection');
      level('Control flow and relationships').click();
      receive({...multi,revision:3});const pending=latest();
      receive({...pending,type:'projectControlFlow',graph:{issue:'conditional'}});
      check(q('.pan-path .pan-caption').textContent.includes('preprocessor'),'unresolved compile conditions are explained');
      button(q('.pan-path'),'Open function source').click();
      check(messages.at(-1).op==='reveal' && messages.at(-1).id===pending.id,'source remains available for a function without a reliable CFG');
      level('Relationships').click();check(relation.checkVisibility(),'relation evidence remains available after a failed CFG');
      const umlTab=button(q('.project-views'),'UML design diagrams'),uml=q('.source-uml');
      [...relation.querySelectorAll('.pan-node.fn')].find(n=>n.textContent.includes('main')).click();
      umlTab.click();
      const save=button(uml,'Save as PlantUML…');
      check(save.disabled && uml.textContent.includes('unresolved preprocessor'),'unavailable CFG has a visible explanation and cannot export');
      receive({...model,revision:4});deliver(latest());
      const activity=uml.querySelector('.uml-activity');
      const branch=activity.querySelector('.diagram-edge[data-arm=no]');
      check(activity.checkVisibility() && branch && !save.disabled,'UML activity renders actual branching');
      branch.dispatchEvent(new Event('diagram-pick'));
      button(activity.querySelector('.pan-inspector'),'Open source').click();
      const umlJump=messages.at(-1);
      check(umlJump.op==='flowLocation' && umlJump.id===main.id && umlJump.revision===4 &&
        graphs[main.id].nodes[umlJump.step].control==='if','UML decision evidence goes to this source condition');
      button(activity.querySelector('.pan-inspector'),'Locate in project panorama').click();
      check(canvas().checkVisibility() && falseEdge().getAttribute('aria-pressed')==='true',
        'UML false-branch navigation selects the corresponding control edge on the project canvas');
      umlTab.click();
      save.click();save.click();
      check(save.disabled && messages.filter(m=>m.op==='exportSourceUml').length===1 &&
        messages.at(-1).kind==='activity' && messages.at(-1).id===main.id,'export selected function once');
      receive({type:'sourceUmlExportResult',ok:false,kind:'activity',message:'Save failed'});
      check(!save.disabled && uml.querySelector('[role=status]').textContent==='Save failed','save failure stays in place and allows retry');
      button(uml,'Application communication').click();
      const communication=uml.querySelector('.uml-communication');
      check(!activity.checkVisibility() && communication.checkVisibility() && !q('.flow-tools').checkVisibility(),
        'application communication uses the whole application scope');
      const call=communication.querySelector('.diagram-edge[data-kind=call]');
      check(call?.querySelector('text')?.textContent==='Calls × 2','communication labels the resolved main-to-emit messages');
      check(call.dataset.tip.includes('Calls × 2') && !call.dataset.tip.includes('emit(1)') && !/ · L\d/.test(call.dataset.tip),
        'a shared link summarizes both call sites without assigning the first line to the group');
      call.dispatchEvent(new Event('diagram-pick'));
      const evidence=[...communication.querySelectorAll('.pan-inspector .pan-link')];
      check(evidence.length===2 && evidence[1].textContent.includes('emit(2)') && evidence[1].textContent.includes('L5:'),
        'both calls retain independently navigable arguments, lines and columns');
      communication.querySelector('.uml-message-next').click();
      check(messages.at(-1).op==='reveal' && messages.at(-1).id===main.calls[1].id && messages.at(-1).preserveFocus,
        'read the second message in the source editor while keeping focus in UML');
      button(evidence[1],'Open source').click();
      check(messages.at(-1).op==='reveal' && messages.at(-1).id===main.calls[1].id && !('preserveFocus' in messages.at(-1)),
        'explicit open still activates the editor at the actual call site');
      button(evidence[1],'Locate in project panorama').click();
      check(relation.checkVisibility() && relation.querySelector('.pan-edge[aria-pressed=true]') &&
        relation.querySelector('.pan-inspector .pan-link').textContent.includes('L5:'),'second message locates its own edge in the project panorama');
      umlTab.click();
      save.click();check(messages.at(-1).kind==='communication' && !('id' in messages.at(-1)),'communication export has application scope');
      receive({type:'sourceUmlExportResult',ok:true,kind:'communication',message:''});
      receive({type:'openSourceUml',kind:'activity',id:emit.id,revision:3});
      check(communication.checkVisibility(),'stale diagram handles cannot silently select another function');
      receive({type:'openSourceUml',kind:'activity',id:emit.id,revision:4});deliver(latest());
      check(activity.checkVisibility() && q('.flow-tools select').value===String(emit.id) && !returnToOrigin().checkVisibility(),
        'saved UML can return to the matching function without inheriting an unrelated panorama return point');
      receive({type:'projectFlow',status:'loading'});
      check(save.disabled && !activity.querySelector('.pan-node'),'old diagram and export clear on index invalidation');
    }});
});

test('complete signatures and long calls with the same prefix navigate to distinct relocated lines',async t=>{
  const {flow,docs,messages,opened}=host_fixture();t.after(()=>flow.dispose());
  const long='"'+'a'.repeat(320)+'"';
  const args=['0',long,...Array.from({length:16},(_,i)=>'value_'+i)];
  const first=[...args,'1234'].join(', '),second=[...args,'9876'].join(', ');
  const parameters=Array.from({length:18},(_,i)=>'int long_parameter_'+i).join(', ');
  const one='work('+parameters+', int last)',two='work('+parameters+', long last)';
  docs[0].text=['int main(void) {','  sink('+first+');','  sink('+second+');','  AUDIT('+second+');','}'].join('\n');
  docs[1].text='int '+one+' { return 1; }\nint '+two+' { return 2; }';
  await flow.refresh();const model=messages.at(-1);
  const calls=model.functions.find(fn=>fn.name==='main').calls;
  assert.deepEqual(calls.map(site=>site.args),[first,second,second]);assert.equal(calls[2].direction,'unexpanded');
  const signatures=inspect_buffer('queue.cpp',docs[1].text,{unlimited:true}).graph.symbols.map(fn=>fn.signature);
  assert.deepEqual(signatures,[one,two]);
  docs[0].text='\n'+docs[0].text;docs[1].text='\n'+docs[1].text;
  for (const call of calls) await flow.reveal({revision:model.revision,id:call.id});
  assert.deepEqual(opened.map(row=>row[1]),[3,4,5]);
  for (const fn of model.functions.filter(fn=>fn.name==='work')) await flow.reveal({revision:model.revision,id:fn.id});
  assert.deepEqual(opened.slice(3).map(row=>row[1]),[2,3]);
});
