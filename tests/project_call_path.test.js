'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
require('../extension/media/threadStudio/project_call_path');
require('../extension/media/threadStudio/ui');
require('../extension/media/threadStudio/project_call_sources');
require('../extension/media/threadStudio/project_call_walk');

function file(path,source,inBuild=true) {
  const uri=name=>({scheme:'file',path:name,toString:()=>'file://'+name,with:({path})=>uri(path)});
  const text=source.join('\n');
  return {uri:uri('/app/'+path),path,text,inBuild,graph:inspect_buffer(path,text).graph};
}
const names=rows=>rows.map(row=>row.fn.name);

function readingModel(reordered=false) {
  const source=file('main.c',[
    'int main(void) { step(); step(); return 0; }',
    'static void step(void) { value(); value(); }',
    'static void value(void) { notify(); notify(); }'
  ]);
  const other=file('other.c',['','static void step(void) { value(); value(); }']);
  const files=reordered?[other,source]:[source,other];
  return {...build_project_flow(files),applicationUri:'file:///app'};
}

function saveReadingPath(model) {
  const {identity}=ZephyrCallPath;
  const [main,step,value]=model.functions;
  return {app:model.applicationUri,steps:[
    [identity(main),undefined],[identity(step),identity(main.calls[1])],[identity(value),identity(step.calls[0])]
  ],selected:identity(value.calls[1])};
}

test('walk resolves each side once until call evidence, index or the chosen pin changes',()=>{
  const model=readingModel(),route=saveReadingPath(model);
  const index=ZephyrCallPath.index(model),site=model.functions[0].calls[1];
  const pin={key:'peer',route:saveReadingPath(model)};
  let reads=0;
  const counted={resolve:(...args)=>{reads++;return index.resolve(...args);}};
  const nav={index:counted,states:new Map(),work:{},action(){},go(){}};
  nav.sources=ZephyrCallSources.mount(nav);
  const pins={nav,capture:()=>({route}),entries:new Map([[pin.key,pin]])};
  ZephyrCallWalk.start(pins,pin,'left',1,{});
  const walk=pins.walk;
  const first=walk.routes();
  assert.equal(first.left[1].via,site);
  for (let i=0;i<16;i++) walk.move(i%2?'right':'left',i%2+1);
  nav.sources.recordState(site,'active');
  assert.equal(walk.routes(),first);
  assert.equal(reads,2);
  nav.sources.recordState(site,'inactive');
  assert.equal(walk.routes(),undefined);
  nav.sources.recordState(site,'active');
  assert.notEqual(walk.routes(),first);
  assert.equal(reads,5);
  nav.index={...counted};
  assert.ok(walk.routes().right);
  assert.equal(reads,7);
  pins.entries.delete(pin.key);
  assert.equal(walk.routes(),undefined);
});

test('saved paths rebind original functions and exact site columns after all handles change',()=>{
  const original=readingModel(),snapshot=saveReadingPath(original);
  assert.equal(snapshot.steps[0][0],'["file:///app/main.c",1,4,"main","main(void)"]');
  assert.equal(snapshot.steps[1][1],'["file:///app/main.c",1,25,"step",null]');
  assert.equal(ZephyrCallPath.identity(undefined),undefined);
  const refreshed=readingModel(true),[,main,step,value]=refreshed.functions;
  const index=ZephyrCallPath.index(refreshed);
  assert.notEqual(original.functions[0].id,main.id);
  const saved=JSON.parse(JSON.stringify(snapshot));
  const result=index.resolve(saved);
  assert.equal(result.path[0].fn,main);
  assert.equal(result.path[0].via,undefined);
  assert.equal(result.path[1].fn,step);
  assert.equal(result.path[1].via,main.calls[1]);
  assert.equal(result.path[2].fn,value);
  assert.equal(result.path[2].via,step.calls[0]);
  assert.equal(result.selectedSite,value.calls[1]);
  const noSelection=index.resolve({...snapshot,selected:undefined});
  assert.deepEqual(noSelection,{path:result.path,selectedSite:undefined});
  assert.notEqual(noSelection.path,result.path);
  assert.deepEqual(index.resolve({app:saved.app,steps:[saved.steps[0]]}),
    {path:[{fn:main,via:undefined}],selectedSite:undefined});
});

test('saved paths reject stale locations, duplicate identities, invalid edges and foreign applications',()=>{
  const model=readingModel(),snapshot=saveReadingPath(model);
  const index=ZephyrCallPath.index(model);
  for (const data of [undefined,{}, {...snapshot,app:'file:///other'}, {...snapshot,steps:[]},
    {...snapshot,steps:[null]}, {...snapshot,steps:snapshot.steps.slice(1)},
    {...snapshot,selected:snapshot.steps[1][1]}]) assert.equal(index.resolve(data),undefined);
  assert.equal(ZephyrCallPath.index({...model,applicationUri:undefined}).resolve({...snapshot,app:undefined}),undefined);
  for (const change of [
    ({step})=>step.signature='step(int)',
    ({value})=>value.line++,
    ({main})=>main.uri='file:///app/renamed.c',
    ({via})=>via.column++,
    ({via})=>via.direction='indirect',
    ({via})=>via.lookup=false,
    ({via})=>via.shadowed=true,
    ({via,other})=>via.targets=[other.id],
    ({via,other})=>via.targets.push(other.id),
    ({main,via,other})=>main.calls.push({...via,id:99,targets:[other.id]}),
    ({step,functions})=>functions.push({...step,id:99}),
    ({selected})=>selected.name='renamed',
    ({value})=>value.calls.pop(),
    ({value,selected})=>value.calls.push({...selected,id:99}),
    ({files})=>files[0].inBuild=false
  ]) {
    const next=readingModel(),{functions,files}=next,[main,step,value,other]=functions;
    change({functions,files,main,step,value,other,via:main.calls[1],selected:value.calls[1]});
    assert.equal(ZephyrCallPath.index(next).resolve(snapshot),undefined,String(change));
  }
});

test('source lookup is lazy and shared but compile-state validation repeats for every saved path',()=>{
  const model=readingModel(),snapshot=saveReadingPath(model);
  const [main,step,value,other]=model.functions;
  let unrelated=0,selectedReads=0;
  Object.defineProperty(other,'signature',{get(){unrelated++;return 'step(void)';}});
  Object.defineProperty(value.calls[1],'signature',{get(){selectedReads++;}});
  const index=ZephyrCallPath.index(model);
  assert.equal(unrelated,0);
  assert.equal(selectedReads,0);
  assert.ok(index.resolve(snapshot));
  const states=new Map();
  for (const row of [main,step,value,main.calls[1],step.calls[0],value.calls[1]]) {
    states.set(row,'inactive');
    assert.equal(index.resolve(snapshot,states),undefined);
    states.set(row,'unknown');
    assert.equal(index.resolve(snapshot,states).selectedSite,value.calls[1]);
  }
  assert.equal(unrelated,1);
  assert.equal(selectedReads,1);
});

const shared=(left,right)=>({shared:true,left,right});
const difference=(left,right)=>({shared:false,left,right});

function callChain(...functions) {
  return functions.map((fn,i)=>{
    if (!i) return {fn};
    const via=functions[i-1].calls.find(site=>site.targets?.[0]===fn.id);
    assert.ok(via,'missing fixture call to '+fn.name);
    return {fn,via};
  });
}

function storageFunctions() {
  const {functions}=build_project_flow([file('storage.c',[
    'int main(void) { save(); commit(); return 0; }',
    'void commit(void) { save(); }',
    'void save(void) { write_file(); }',
    'void write_file(void) { audit(); flush(); }',
    'void audit(void) { flush(); }',
    'void flush(void) { finish(); }',
    'void finish(void) {}'
  ])]);
  return functions;
}

test('alignment keeps the incoming call into each join and shares an unchanged middle and tail',()=>{
  const [main,commit,save,write,audit,flush,finish]=storageFunctions();
  const direct=callChain(main,save),indirect=callChain(main,commit,save);
  assert.deepEqual(ZephyrCallPath.align(direct,indirect),[
    shared(0,0),difference([1,2],[1,3]),shared(1,2)
  ]);
  const left=callChain(main,save,write,audit,flush,finish);
  const right=callChain(main,commit,save,write,flush,finish);
  assert.deepEqual(ZephyrCallPath.align(left,right),[
    shared(0,0),difference([1,2],[1,3]),shared(1,2),shared(2,3),
    difference([3,5],[4,5]),shared(4,4),shared(5,5)
  ]);
});

test('alignment distinguishes calls on one line after rebinding pins, even with identical function sequences',()=>{
  const snapshot=saveReadingPath(readingModel()),model=readingModel(true);
  const [,main,step,value]=model.functions,index=ZephyrCallPath.index(model);
  const left=index.resolve(snapshot).path,right=callChain(main,step,value);
  assert.equal(left[1].via.line,right[1].via.line);
  assert.notEqual(left[1].via.column,right[1].via.column);
  assert.deepEqual(ZephyrCallPath.align(left,right),[
    shared(0,0),difference([1,2],[1,2]),shared(1,1),shared(2,2)
  ]);
  assert.deepEqual(ZephyrCallPath.align(left,index.resolve(snapshot).path),[shared(0,0),shared(1,1),shared(2,2)]);
});

test('alignment handles different starts, one-sided tails and unrelated definitions with the same name',()=>{
  const [main,step,value,other]=readingModel().functions;
  const path=callChain(main,step,value),suffix=callChain(step,value);
  assert.deepEqual(ZephyrCallPath.align(path,suffix),[difference([0,2],[0,1]),shared(1,0),shared(2,1)]);
  assert.deepEqual(ZephyrCallPath.align(path,callChain(main)),[shared(0,0),difference([1,3],[1,1])]);
  assert.deepEqual(ZephyrCallPath.align(callChain(main),path),[shared(0,0),difference([1,1],[1,3])]);
  assert.equal(step.name,other.name);
  assert.deepEqual(ZephyrCallPath.align(path,callChain(other)),[difference([0,3],[0,1])]);
});

test('crossing call orders align forwards without dropping a longer common chain or walking recursive edges',()=>{
  const {functions}=build_project_flow([file('cycle.c',[
    'int main(void) { a(); b(); return 0; }',
    'void a(void) { b(); sink(); }',
    'void b(void) { c(); }',
    'void c(void) { a(); sink(); }',
    'void sink(void) { sink(); }'
  ])]);
  const [main,a,b,c,sink]=functions;
  const left=callChain(main,a,b,c,sink),right=callChain(main,b,c,a,sink);
  const recursive=callChain(sink,sink);
  for (const fn of functions) Object.defineProperty(fn,'calls',{get(){throw Error('unexpected graph search');}});
  assert.deepEqual(ZephyrCallPath.align(left,right),[
    shared(0,0),difference([1,3],[1,2]),shared(2,1),shared(3,2),
    difference([4,5],[3,5]),shared(4,4)
  ]);
  assert.deepEqual(ZephyrCallPath.align(recursive,recursive),[shared(0,0),shared(1,1)]);
});

test('walk follows adjacent calls and switches only where aligned callers split',()=>{
  const {walk}=ZephyrCallPath;
  const functions=storageFunctions();
  const [main,commit,save,write,audit,flush,finish]=functions;
  const left=callChain(main,save,write,audit,flush,finish);
  const right=callChain(main,commit,save,write,flush,finish);
  for (const fn of functions) Object.defineProperty(fn,'calls',{get(){throw Error('unexpected graph search');}});
  assert.deepEqual(walk(left,right,'left',1),{previous:undefined,next:2,alternate:1});
  assert.deepEqual(walk(left,right,'right',2),{previous:1,next:3,alternate:undefined});
  assert.deepEqual(walk(left,right,'left',2),{previous:1,next:3,alternate:undefined});
  assert.deepEqual(walk(left,right,'left',3),{previous:2,next:4,alternate:4});
  assert.deepEqual(walk(left,right,'right',4),{previous:3,next:5,alternate:3});
  assert.deepEqual(walk(left,right,'left',5),{previous:4,next:undefined,alternate:undefined});
});

test('walk distinguishes two columns on the same line, a later start and an early stop',()=>{
  const {walk}=ZephyrCallPath;
  const model=readingModel(),[main,step,value]=model.functions;
  const full=ZephyrCallPath.index(model).resolve(saveReadingPath(model)).path;
  const first=callChain(main,step,value),suffix=callChain(step,value);
  assert.equal(full[1].via.line,first[1].via.line);
  assert.notEqual(full[1].via.column,first[1].via.column);
  assert.equal(walk(full,first,'left',1).alternate,1);
  assert.equal(walk(full,suffix,'left',1).alternate,undefined);
  assert.equal(walk(full,callChain(main,step),'left',2).alternate,undefined);
  const second=[{fn:step},{fn:value,via:step.calls[1]}];
  assert.deepEqual(walk(full,second,'right',1),{previous:undefined,next:undefined,alternate:2});
  assert.equal(walk(full,second,'left',2).alternate,1);
});

test('walk never substitutes a similarly named caller in another file at the same depth',()=>{
  const source=['static void step(void) { sink(); }'];
  const {functions:[a,b,sink]}=build_project_flow([
    file('left.c',source),file('right.c',source),file('sink.c',['void sink(void) {}'])
  ]);
  const left=callChain(a,sink),right=callChain(b,sink);
  assert.equal(ZephyrCallPath.walk(left,right,'left',1).alternate,undefined);
});

test('a single reading path steps through its chosen calls without a comparison or graph search',()=>{
  const [main,commit,save,write]=storageFunctions();
  const path=callChain(main,commit,save,write);
  const {adjacent}=ZephyrCallPath;
  for (const {fn} of path) Object.defineProperty(fn,'calls',{get(){throw Error('unexpected graph search');}});
  assert.deepEqual(adjacent(path,1),{previous:undefined,next:2});
  assert.deepEqual(adjacent(path,2),{previous:1,next:3});
  assert.deepEqual(adjacent(path,3),{previous:2,next:undefined});
  for (const bad of [0,4,1.5,'1',undefined]) assert.equal(adjacent(path,bad),undefined);
  assert.equal(adjacent([{fn:main},{fn:commit}],1),undefined);
  assert.equal(adjacent(path.slice(0,1),1),undefined);
});

test('walk rejects missing call sites, invalid sides and out-of-range call indices',()=>{
  const {walk}=ZephyrCallPath;
  const [main,step]=readingModel().functions;
  const path=callChain(main,step);
  for (const bad of [undefined,{},[],[{fn:main},{fn:step}],[null,path[1]],Array(2)]) {
    assert.equal(walk(bad,path,'left',1),undefined);
    assert.equal(walk(path,bad,'left',1),undefined);
  }
  for (const index of [0,-1,2,'1',1.2,NaN]) assert.equal(walk(path,path,'right',index),undefined);
  assert.equal(walk(path,path,'other',1),undefined);
});

test('source-order groups preserve repeated sites, their guards and the exact selected route',()=>{
  const model=build_project_flow([
    file('main.c',['int main(void) { run(); return 0; }']),
    file('runtime.c',[
      'void run(void) { update(); }',
      'static void update(void) {',
      '  policy();',
      '  if (changed) invalidate();',
      '  if (tick()) invalidate();',
      '}',
      'static void policy(void) { invalidate(); }'
    ]),
    file('view.c',['void invalidate(void) { finish(0); }','void finish(int complete) {}'])
  ]);
  const [main,run,update,policy,invalidate,finish]=model.functions;
  const idx=ZephyrCallPath.index(model);
  assert.equal(idx.entry(main.id),'main');
  assert.equal(idx.entry(update.id),undefined);
  assert.deepEqual(names(idx.path(policy.id)),['main','run','update','policy']);
  assert.deepEqual(idx.path(policy.id).map(row=>row.via),[undefined,main.calls[0],run.calls[0],update.calls[0]]);
  assert.deepEqual(idx.down(update.id).map(group=>group.name),['policy','invalidate','tick']);
  const group=idx.down(update.id)[1];
  assert.equal(group.fn,invalidate);
  assert.equal(group.sites[0],update.calls[1]);
  assert.equal(group.sites[1],update.calls[3]);
  assert.deepEqual(group.sites.map(row=>row.line),[4,5]);
  assert.notEqual(group.sites[0].guards[0].id,group.sites[1].guards[0].id);
  const callers=idx.up(invalidate.id);
  assert.deepEqual(names(callers),['update','policy']);
  assert.deepEqual(callers[0].sites,group.sites);
  assert.equal(callers[1].sites[0],policy.calls[0]);
  assert.deepEqual(names(idx.path(finish.id)),['invalidate','finish']);
  const chosen=[...idx.path(update.id),{fn:invalidate,via:callers[0].sites[1]}];
  assert.equal(chosen.at(-1).via.line,5);
  assert.deepEqual(names(idx.path(invalidate.id)),['invalidate']);
  assert.equal(idx.path(finish.id)[1].via,invalidate.calls[0]);
  assert.equal(idx.down(update.id),idx.down(update.id));
  assert.equal(idx.up(invalidate.id),idx.up(invalidate.id));
});

test('one caller at two columns still requires a site choice and an uncalled function is not an entry',()=>{
  const model=build_project_flow([file('two.cpp',[
    'int helper() { return sample(1) + sample(2); }',
    'int sample(int n) { return n; }'
  ])]);
  const [helper,sample]=model.functions,idx=ZephyrCallPath.index(model);
  const [caller]=idx.up(sample.id);
  assert.equal(caller.fn,helper);
  assert.deepEqual(caller.sites.map(site=>site.column),[22,34]);
  assert.equal(idx.entry(helper.id),undefined);
  assert.deepEqual(names(idx.path(sample.id)),['sample']);
  assert.deepEqual(idx.down(sample.id),[]);
  assert.deepEqual(idx.path(-1),[]);
});

test('indirect calls, macros, ambiguous C++ overloads and archives are inspectable leaves',()=>{
  const model=build_project_flow([file('source.cpp',[
    'void use(void (*fp)()) { fp(); OPAQUE(); run(1); external(); lib(); k_sem_give(&ready); }',
    'int run(int n) { return n; }',
    'double run(double n) { return n; }',
    'void fp() {}'
  ])]);
  const [use,...candidates]=model.functions;
  use.calls.find(site=>site.name==='lib').linkedArchive='libc.a(lib.o)';
  const idx=ZephyrCallPath.index(model);
  assert.deepEqual(idx.down(use.id).map(group=>[group.name,group.reason]),[
    ['fp','indirect'],['OPAQUE','macro'],['run','ambiguous'],['external','unresolved'],['lib','library']
  ]);
  for (const group of idx.down(use.id)) assert.equal(group.fn,undefined);
  for (const candidate of candidates) assert.deepEqual(idx.up(candidate.id),[]);
});

test('thread and IRQ registration label only the bound entry, not a synchronous call from the registrar',()=>{
  const model=build_project_flow([file('irq.c',[
    'void init(void) { IRQ_CONNECT(0, 1, handler, 0, 0); }',
    'void handler(void) { drain(); }',
    'void worker(void) { drain(); }',
    'void drain(void) {}',
    'K_THREAD_DEFINE(sampler, 1024, worker, 0, 0, 0, 5, 0, 0);'
  ])]);
  const [init,handler,worker,drain]=model.functions;
  const idx=ZephyrCallPath.index(model);
  assert.equal(idx.entry(init.id),undefined);
  assert.equal(idx.entry(handler.id),'IRQ 0');
  assert.equal(idx.entry(worker.id),'sampler');
  assert.equal(idx.entry(drain.id),undefined);
  assert.deepEqual(idx.up(handler.id),[]);
  assert.deepEqual(idx.up(worker.id),[]);
  assert.deepEqual(names(idx.up(drain.id)),['handler','worker']);
  assert.deepEqual(names(idx.path(drain.id)),['drain']);
});

test('an excluded file or callback binding cannot inject a caller into the current build',()=>{
  const model=build_project_flow([
    file('app.c',['int main(void) { subscribe(); return 0; }','void notify(void) {}']),
    file('alternate.c',['int main(void) { notify(); return 0; }'],false)
  ]);
  const [main,notify,alternate]=model.functions;
  main.calls[0].callbackTargets=[notify.id];
  const idx=ZephyrCallPath.index(model);
  assert.equal(idx.entry(main.id),'main');
  assert.equal(idx.entry(alternate.id),undefined);
  assert.equal(idx.down(alternate.id)[0].reason,'unresolved');
  assert.deepEqual(idx.up(notify.id),[]);
});

test('only unique unconditional bindings stop an otherwise unambiguous source path',()=>{
  const [caller,handler,child]=[
    {id:1,name:'caller',calls:[{direction:'call',name:'handler',targets:[2]}]},
    {id:2,name:'handler',calls:[{direction:'call',name:'child',targets:[3]}]},
    {id:3,name:'child',calls:[]}
  ];
  const functions=[caller,handler,child];
  const entries=[{name:'uncertain',targets:[2,3]},{name:'optional',conditional:true,targets:[2]}];
  const inferred=ZephyrCallPath.index({functions,entries});
  assert.equal(inferred.entry(handler.id),undefined);
  assert.deepEqual(names(inferred.path(child.id)),['caller','handler','child']);
  const bound=ZephyrCallPath.index({functions,entries:[...entries,{name:'worker',targets:[2]}]});
  assert.equal(bound.entry(handler.id),'worker');
  assert.deepEqual(names(bound.path(child.id)),['handler','child']);
  assert.deepEqual(names(bound.up(handler.id)),['caller']);
});

test('cycles and very deep chains stay bounded with no invented first-site evidence',()=>{
  const model=build_project_flow([file('cycle.c',[
    'void left(void) { right(); }','void right(void) { left(); }','void self(void) { self(); }'
  ])]);
  const [left,right,self]=model.functions,idx=ZephyrCallPath.index(model);
  const path=idx.path(left.id);
  assert.deepEqual(names(path),['right','left']);
  assert.equal(path[0].via,undefined);
  assert.equal(path[1].via,right.calls[0]);
  assert.deepEqual(idx.path(self.id),[{fn:self,via:undefined}]);
  assert.equal(idx.down(self.id)[0].fn,self);
  const functions=Array.from({length:20000},(_,id)=>({id,name:'f'+id,
    calls:id?[{name:'f'+(id-1),direction:'call',targets:[id-1]}]:[]}));
  const deep=ZephyrCallPath.index({functions}).path(0);
  assert.equal(deep.length,64);
  assert.equal(deep[0].via,undefined);
  assert.equal(deep.at(-1).fn,functions[0]);
});

test('origins keep each bound entry once and offer only its shortest branches in source order',()=>{
  const model=build_project_flow([file('routes.c',[
    'int main(void) { right(); left(); right(); detour(); return 0; }',
    'void left(void) { sink(); }',
    'void right(void) { sink(); }',
    'void detour(void) { left(); }',
    'void worker(void) { helper(); }',
    'void helper(void) { sink(); }',
    'void receive(void) { sink(); }',
    'void sink(void) {}',
    'void setup(void) { IRQ_CONNECT(0, 1, receive, 0, 0); }',
    'K_THREAD_DEFINE(ui, 1024, worker, 0, 0, 0, 5, 0, 0);',
    'K_THREAD_DEFINE(io, 1024, worker, 0, 0, 0, 5, 0, 0);'
  ])]);
  const [main,left,right,detour,worker,helper,irq,sink,setup]=model.functions;
  const idx=ZephyrCallPath.index(model),result=idx.origins(sink.id);
  assert.equal(result.truncated,false);
  assert.deepEqual(result.roots.map(root=>[root.fn.name,root.label,root.distance,root.compileState]),[
    ['receive','IRQ 0',1,'active'],['main','main',2,'active'],['worker','ui · io',2,'active']
  ]);
  const branches=result.options(main.id,main.id);
  assert.deepEqual(names(branches),['right','left']);
  assert.deepEqual(branches[0].sites,[main.calls[0],main.calls[2]]);
  assert.equal(branches[0].sites[1],main.calls[2]);
  assert.deepEqual(names(result.options(main.id,right.id)),['sink']);
  assert.deepEqual(result.options(main.id,helper.id),[]);
  assert.equal(result.contains(main.id,detour.id),false);
  assert.equal(result.contains(main.id,sink.id),true);
  assert.equal(result.contains(worker.id,helper.id),true);
  assert.equal(result.contains(worker.id,left.id),false);
  assert.equal(result.contains(main.id,left.id),true);
  assert.deepEqual(result.options(irq.id,sink.id),[]);
  assert.deepEqual(result.options(left.id,left.id),[]);
  assert.deepEqual(result.options(irq.id,setup.id),[]);
  assert.deepEqual(idx.origins(setup.id).roots,[]);
  assert.deepEqual(idx.origins(-1).roots,[]);
  const self=idx.origins(main.id);
  assert.equal(self.roots[0].distance,0);
  assert.equal(self.contains(main.id,main.id),true);
  assert.deepEqual(self.options(main.id,main.id),[]);
});

test('call filters share recent results and only narrow true prefixes on the same list',()=>{
  const source=ZephyrCallSources.mount({action(){}});
  const sites=Array.from({length:120},(_,i)=>({line:i+1,column:i,name:'write',args:i%10?'item':'status'}));
  const targets=new Map(sites.map((site,i)=>[site,{key:i%2?'odd.c':'even.c'}]));
  const find=(query,row={sites,targets})=>source.matchingSites(row,query.split(' '));
  let reads=0;
  const describe=source.describe.bind(source);
  source.describe=site=>{reads++;return describe(site);};
  const initial=find('stat');
  assert.equal(initial.length,12);
  reads=0;
  assert.deepEqual(find('status'),initial);
  assert.equal(reads,12);
  assert.equal(find('stat'),initial);
  assert.equal(reads,12);
  assert.equal(find('status even.c').length,12);
  assert.equal(find('status odd.c').length,0);
  assert.deepEqual(find('l4'),[sites[3]]);
  assert.deepEqual(find('l42'),[sites[41]]);
  assert.deepEqual(find('l42:4'),[]);
  assert.deepEqual(find('l42:42'),[sites[41]]);
  assert.deepEqual(find('l042:42'),[sites[41]]);
  assert.notEqual(find('stat'),initial);
  assert.equal(find('up.c',{sites,key:'up.c'}).length,120);
  assert.equal(find('up.c',{sites,key:'down.c'}).length,0);
  assert.equal(find('status',{sites:sites.map(s=>({...s,args:'new'})),key:'down.c'}).length,0);
});

test('source ranges use a lazy line index and retain branch order and inclusive editor coordinates',()=>{
  const source=ZephyrCallSources.mount({action(){}});
  let reads=0;
  const sites=Array.from({length:2000},(_,i)=>({
    get line(){reads++;return 1+(i>>1);},column:i%2 ? 13 : 2,name:'emit',args:i%2?'right':'left'
  }));
  const row={sites,key:'emit'};
  const find=query=>source.matchingSites(row,query.split(' '));
  assert.equal(find('emit').length,2000);
  assert.equal(reads,0);
  assert.deepEqual(find('l2-3'),sites.slice(2,6));
  reads=0;
  assert.deepEqual(find('l22:14-l23:3'),sites.slice(43,45));
  assert.ok(reads<=4,'an indexed lookup inspects only the two requested lines');
  assert.deepEqual(find('right l22-23'),[sites[43],sites[45]]);
  assert.deepEqual(find('l22:3-13'),[sites[42]]);
  assert.deepEqual(find('l22:3-14'),[sites[42],sites[43]]);
  assert.deepEqual(find('l22-24 l23-l25'),sites.slice(44,48));
  assert.deepEqual(find('l0-7'),[]);
  assert.deepEqual(find('l8-3'),[]);
  assert.deepEqual(find('l8:14-3'),[]);
  assert.deepEqual(find('l22-230 l230'),sites.slice(458,460));
  const unordered=sites.slice(0,60).reverse();
  assert.deepEqual(source.matchingSites({sites:unordered},['l22-23']),sites.slice(42,46).reverse());
  const choice={rows:unordered.map(site=>({site,key:site.args}))};
  const branch=query=>source.matchingBranches(choice,query.split(' ')).map(row=>row.site);
  assert.deepEqual(branch('l23:3-14'),[sites[45],sites[44]]);
  assert.deepEqual(branch('l22:14-l23:3'),[sites[44],sites[43]]);
  assert.deepEqual(branch('l22-23 l22 right'),[sites[43]]);
});

test('reopening entry traces reuses four searches but never stale build evidence or draft choices',()=>{
  const site={direction:'call',name:'sink',line:8,column:3,targets:[0],conditional:true};
  const functions=Array.from({length:5},(_,id)=>({id,name:id?'task'+id:'sink',calls:id===1?[site]:[]}));
  const entries=[{name:'worker',targets:[1]}];
  // Trace from a caller list without a rendered results page. The trace
  // cache is independent of any controls parked for Back to callers.
  const list={querySelector:()=>null};
  const root={querySelector:selector=>selector==='.call-list' ? list : null};
  const nav={root,render(){},action(){},view:{},states:new Map(),index:ZephyrCallPath.index({functions,entries})};
  const sources=ZephyrCallSources.mount(nav);
  const open=id=>{
    sources.cancel();
    nav.view.selected=id;
    sources.query='caller filter';
    sources.openSources(false);
    assert.equal(sources.callers.query,'caller filter');
    assert.equal(sources.query,'');
    return sources.trace;
  };
  const initial=open(0),second=open(1);
  assert.equal(initial.roots[0].compileState,'unknown');
  open(2);
  open(3);
  sources.query='task';
  sources.mapPage=1;
  sources.choices.push({});
  assert.equal(open(0),initial);
  assert.deepEqual([sources.query,sources.mapPage,sources.choices],['',undefined,[]]);
  open(4);
  assert.equal(open(0),initial);
  assert.notEqual(open(1),second);
  sources.recordState(site,'active');
  const confirmed=open(0);
  assert.equal(confirmed.roots[0].compileState,'active');
  sources.recordState(site,'active');
  assert.equal(open(0),confirmed);
  sources.recordState(site,'inactive');
  assert.equal(sources.trace,undefined);
  assert.deepEqual(open(0).roots,[]);
  sources.reset();
  nav.index=ZephyrCallPath.index({functions,entries});
  assert.equal(open(0).roots[0].compileState,'unknown');
  assert.notEqual(sources.trace,initial);
});

test('entry maps share exact suffixes and count only requested origins, including the target',()=>{
  const call=id=>({direction:'call',name:'run',line:9,column:4,targets:[id]});
  const functions=[[],[0],[1],[1],[0],[4]].map((targets,id)=>({id,name:'run',calls:targets.map(call)}));
  const entries=functions.map(fn=>({name:'worker'+fn.id,targets:[fn.id]}));
  const index=ZephyrCallPath.index({functions,entries});
  let reads=0;
  const trace=index.origins(0,{get(){reads++;}});
  const before=reads;
  const root=id=>trace.roots.find(row=>row.fn===functions[id]);
  const page=Object.freeze([root(3),root(2),root(1),root(0),root(5)]);
  const {tree,choices}=trace.entryMap(page);
  assert.deepEqual(choices,[]);
  assert.equal(tree.fn,functions[0]);
  assert.equal(tree.site,undefined);
  assert.equal(tree.entry,root(0));
  assert.equal(tree.count,5);
  assert.deepEqual(tree.children.map(row=>[row.fn.id,row.count]),[[1,3],[4,1]]);
  const [shared,other]=tree.children;
  assert.equal(shared.site,functions[1].calls[0]);
  assert.equal(shared.entry,root(1));
  assert.equal(other.entry,undefined);
  assert.equal(other.children[0].entry,root(5));
  assert.deepEqual(shared.children.map(row=>row.fn.id),[3,2]);
  for (const row of shared.children) {
    assert.equal(row.entry,root(row.fn.id));
    assert.equal(row.site,row.fn.calls[0]);
    assert.equal(row.count,1);
  }
  const next=trace.entryMap([root(2)]).tree;
  assert.equal(next.count,1);
  assert.equal(next.children[0].entry,undefined);
  assert.equal(tree.count,5);
  const via=trace.filterEntries('worker1');
  assert.deepEqual([...via.via.keys()],[root(1)],'binding labels name an entry only');
  assert.equal(trace.filterEntries(' WORKER1 '),via);
  const second=trace.filterEntries('worker2');
  trace.filterEntries('worker3');
  trace.filterEntries('worker4');
  assert.equal(trace.filterEntries('worker1'),via,'backspacing reuses the recent search');
  trace.filterEntries('worker5');
  assert.notEqual(trace.filterEntries('worker2'),second,'discard the least recently used query');
  assert.equal(trace.filterEntries('worker1'),via);
  assert.equal(reads,before,'paging and searching reuse the settled shortest paths');
});

test('entry maps leave equal branches and repeated calls unresolved even below a unique prefix',()=>{
  const model=build_project_flow([file('choices.c',[
    'int main(void) { choose(); return 0; }',
    'void choose(void) { a(); b(); }',
    'void a(void) { sink(); }',
    'void b(void) { sink(); }',
    'void worker(void) { repeat(); }',
    'void repeat(void) { sink(); sink(); }',
    'void direct(void) { a(); sink(); }',
    'void sink(void) {}',
    'K_THREAD_DEFINE(io, 1024, worker, 0, 0, 0, 5, 0, 0);',
    'K_THREAD_DEFINE(ui, 1024, direct, 0, 0, 0, 5, 0, 0);'
  ])]);
  const [main,,,,worker,repeat,direct,sink]=model.functions;
  const index=ZephyrCallPath.index(model),trace=index.origins(sink.id);
  const page=[worker,main,direct].map(fn=>trace.roots.find(row=>row.fn===fn));
  const {tree,choices}=trace.entryMap(page);
  assert.equal(tree.count,1);
  assert.deepEqual(names(tree.children),['direct']);
  assert.equal(tree.children[0].site,direct.calls[1]);
  assert.equal(choices.length,2);
  assert.equal(choices[0],page[0]);
  assert.equal(choices[1],page[1]);
  const active=index.origins(sink.id,new Map([[repeat.calls[0],'inactive']]));
  const resolved=active.entryMap(active.roots);
  assert.deepEqual(names(resolved.choices),['main']);
  assert.equal(resolved.tree.children.find(row=>row.fn===repeat).site,repeat.calls[1]);
  assert.equal(trace.filterEntries('repeat').via.size,0,'a repeated site must be disambiguated first');
  assert.equal(trace.filterEntries('choose').via.size,0,'do not infer the route through a fork');
  assert.equal(trace.filterEntries('worker').via.size,1,'pending entries remain discoverable');
  const place=site=>'L'+site.line+':'+(site.column+1);
  const path=active.filterEntries('choices.c REPEAT '+place(repeat.calls[1]));
  assert.deepEqual([...path.hits],[repeat]);
  assert.deepEqual([...path.via.values()],[repeat]);
  assert.equal(active.filterEntries('repeat '+place(repeat.calls[0])).via.size,0);
  assert.equal(active.filterEntries('repeat '+place(worker.calls[0])).via.size,0,'terms cannot span sites');
});

test('entry maps reject copied, stale and foreign roots and count each original record once',()=>{
  const model=readingModel(),index=ZephyrCallPath.index(model);
  const [main,step]=model.functions,trace=index.origins(step.id);
  const [root]=trace.roots;
  const invalid=[null,undefined,{},main,root.fn,{...root},index.origins(step.id).roots[0],index.origins(main.id).roots[0]];
  const {tree,choices}=trace.entryMap([...invalid,root,root]);
  assert.equal(tree.count,0);
  assert.deepEqual(tree.children,[]);
  assert.deepEqual(choices,[root]);
  const self=index.origins(main.id),entry=self.roots[0];
  assert.equal(self.entryMap([entry,entry]).tree.count,1);
  assert.equal(self.entryMap(invalid).tree.count,0);
  assert.deepEqual(index.origins(-1).entryMap([entry]),{tree:undefined,choices:[]});
});

test('entry maps defer incomplete search layers without losing settled routes',()=>{
  const call=id=>({direction:'call',name:'f'+id,targets:[id]});
  const functions=[[],[0],[0],[1,2]].map((targets,id)=>({id,name:'f'+id,calls:targets.map(call)}));
  functions.push({id:4,name:'overflow',calls:Array(32768).fill(call(1))});
  const entries=[{name:'settled',targets:[1]},{name:'partial',targets:[3]}];
  const trace=ZephyrCallPath.index({functions,entries}).origins(0);
  assert.equal(trace.truncated,true);
  assert.equal(trace.options(3,3).length,1,'the second equal route was beyond the cutoff');
  const {tree,choices}=trace.entryMap(trace.roots);
  assert.deepEqual(names(choices),['f3']);
  assert.equal(tree.count,1);
  assert.deepEqual(names(tree.children),['f1']);
  assert.equal(tree.children[0].entry,trace.roots[0]);
});

test('comparison auto-follows a unique prefix, keeping longer alternatives and distinct source sites',()=>{
  const model=build_project_flow([file('compare.c',[
    'int main(void) { run(); return 0; }',
    'void run(void) { detour(); right(); sink(); left(); sink(); }',
    'void left(void) { sink(); }',
    'void right(void) { sink(); }',
    'void detour(void) { branch(); }',
    'void branch(void) { left(); right(); }',
    'void sink(void) {}'
  ])]);
  const [main,run,left,right,detour,branch,sink]=model.functions;
  const trace=ZephyrCallPath.index(model).origins(sink.id);
  const prefix=Object.freeze([{fn:main}]);
  const {path,groups,truncated}=trace.compare(prefix);
  assert.equal(truncated,false);
  assert.deepEqual(path,[{fn:main},{fn:run,via:main.calls[0]}]);
  assert.equal(prefix.length,1);
  assert.deepEqual(groups.map(row=>[row.name,row.distance]),[
    ['sink',1],['right',2],['left',2],['detour',4]
  ]);
  assert.deepEqual(groups[0].sites,[run.calls[2],run.calls[4]]);
  assert.notEqual(groups[0].sites[0].column,groups[0].sites[1].column);
  assert.deepEqual(groups[0].preview(),[sink]);
  assert.deepEqual(groups[1].preview(),[right,sink]);
  assert.deepEqual(groups[3].preview(),[detour,branch]);
  const longer=trace.compare([...path,{fn:detour,via:run.calls[0]}]);
  assert.deepEqual(names(longer.path),['main','run','detour','branch']);
  assert.deepEqual(names(longer.groups),['left','right']);
  const complete=trace.compare([...longer.path,{fn:left,via:branch.calls[0]}]);
  assert.deepEqual(complete.path.at(-1),{fn:sink,via:left.calls[0]});
  assert.deepEqual(complete.groups,[]);
  assert.deepEqual(names(trace.options(main.id,run.id)),['sink']);
  assert.equal(trace.contains(main.id,detour.id),false);
});

test('comparison recomputes suffix distances without the prefix and never follows a cyclic dead end',()=>{
  const model=build_project_flow([file('revisit.c',[
    'int main(void) { run(); sink(); return 0; }',
    'void run(void) { main(); run(); dead(); via(); sink(); }',
    'void dead(void) { run(); }',
    'void via(void) { main(); a(); }',
    'void a(void) { b(); }',
    'void b(void) { sink(); }',
    'void sink(void) {}'
  ])]);
  const [main,run,dead,via,a,b,sink]=model.functions;
  const trace=ZephyrCallPath.index(model).origins(sink.id);
  const prefix=[{fn:main},{fn:run,via:main.calls[0]}];
  const result=trace.compare(prefix);
  assert.deepEqual(result.groups.map(row=>[row.name,row.distance]),[['sink',1],['via',4]]);
  assert.deepEqual(result.groups[1].preview(),[via,a,b,sink]);
  assert.deepEqual(names(trace.compare([...prefix,{fn:via,via:run.calls[3]}]).path),
    ['main','run','via','a','b','sink']);
  for (const invalid of [[],[{fn:run}], [...prefix,{fn:main,via:run.calls[0]}],
    [...prefix,{fn:dead,via:run.calls[2]}], [...prefix,{fn:via,via:run.calls[2]}],
    [...prefix,{fn:via,via:{...run.calls[3]}}]]) {
    assert.deepEqual(trace.compare(invalid),{path:[],groups:[],truncated:false});
  }
});

test('comparison keeps conditional evidence, stops at repeated calls and excludes unavailable code',()=>{
  const model=build_project_flow([
    file('conditional.c',[
      'int main(void) { a(); b(); removed(); subscribe(); omitted(); return 0; }',
      'void a(void) { sink(); sink(); sink(); }',
      'void b(void) { sink(); }',
      'void removed(void) { sink(); }',
      'void sink(void) {}'
    ]),
    file('omitted.c',['void omitted(void) { sink(); }'],false)
  ]);
  const [main,a,b,removed,sink]=model.functions;
  main.calls[3].callbackTargets=[sink.id];
  const states=new Map([[removed,'inactive'],[a.calls[0],'inactive'],[a.calls[1],'unknown'],
    [a.calls[2],'unknown'],[main.calls[1],'active']]);
  const idx=ZephyrCallPath.index(model),trace=idx.origins(sink.id,states);
  const result=trace.compare([{fn:main}]);
  assert.deepEqual(result.groups.map(row=>[row.name,row.compileState]),[['a','unknown'],['b','active']]);
  assert.deepEqual(result.groups[0].preview(),[a]);
  assert.deepEqual(result.groups[1].preview(),[b,sink]);
  const prefix=[{fn:main},{fn:a,via:main.calls[0]}];
  const next=trace.compare(prefix);
  assert.deepEqual(next.path,prefix);
  assert.deepEqual(next.groups[0].sites,[a.calls[1],a.calls[2]]);
  assert.deepEqual(trace.compare([...prefix,{fn:sink,via:a.calls[0]}]).path,[]);
  assert.equal(trace.compare([...prefix,{fn:sink,via:a.calls[2]}]).path.at(-1).via,a.calls[2]);
  states.set(a.calls[1],'inactive');
  states.set(main.calls[1],'inactive');
  const unique=idx.origins(sink.id,states).compare([{fn:main}]);
  assert.deepEqual(unique.path,[...prefix,{fn:sink,via:a.calls[2]}]);
  assert.deepEqual(unique.groups,[]);
});

test('fresh compile evidence filters sites before measuring distance and preserves undecided routes',()=>{
  const model=build_project_flow([file('build.c',[
    'int main(void) { sink(); sink(); fallback(); return 0; }',
    'void fallback(void) { sink(); }',
    'void sink(void) {}'
  ])]);
  const [main,fallback,sink]=model.functions;
  const [first,second]=main.calls;
  second.conditional=true;
  const idx=ZephyrCallPath.index(model);
  const states=new Map([[first,'inactive']]);
  const uncertain=idx.origins(sink.id,states);
  assert.deepEqual(uncertain.options(main.id,main.id)[0].sites,[second]);
  assert.equal(uncertain.state(second),'unknown');
  assert.equal(uncertain.roots[0].compileState,'unknown');
  assert.equal(uncertain.roots[0].distance,1);
  states.set(second,'active');
  assert.equal(idx.origins(sink.id,states).roots[0].compileState,'active');
  states.set(second,'inactive');
  states.set(fallback.calls[0],'unknown');
  const longer=idx.origins(sink.id,states);
  assert.equal(longer.roots[0].distance,2);
  assert.equal(longer.roots[0].compileState,'unknown');
  assert.deepEqual(names(longer.options(main.id,main.id)),['fallback']);
  assert.equal(longer.options(main.id,main.id)[0].compileState,'unknown');
  assert.deepEqual(idx.down(main.id)[0].sites,[first,second]);
  for (const row of [fallback,sink,model.entries[0],fallback.calls[0]]) {
    const inactive=new Map(states).set(row,'inactive');
    assert.deepEqual(idx.origins(sink.id,inactive).roots,[]);
  }
});

test('an active shortest alternative confirms a route but does not hide conditional bindings or branches',()=>{
  const model=build_project_flow([file('conditions.c',[
    'int main(void) { a(); b(); return 0; }',
    'void a(void) { sink(); }',
    'void b(void) { sink(); }',
    'void sink(void) {}'
  ])]);
  const [main,a,b,sink]=model.functions;
  a.calls[0].compileState='unknown';
  model.entries.push({name:'optional',targets:[b.id],conditional:true});
  const idx=ZephyrCallPath.index(model),result=idx.origins(sink.id);
  assert.deepEqual(result.roots.map(root=>[root.label,root.compileState]),[['optional','unknown'],['main','active']]);
  assert.deepEqual(result.options(main.id,main.id).map(group=>group.compileState),['unknown','active']);
  assert.equal(idx.entry(b.id),undefined);
  const states=new Map([[model.entries[1],'inactive']]);
  assert.deepEqual(names(idx.origins(sink.id,states).roots),['main']);
});

test('registration, ambiguity and out-of-build callers never create a path to an unbound destination',()=>{
  const model=build_project_flow([
    file('app.cpp',['int main() { subscribe(); run(1); return 0; }','int run(int n) { return n; }',
      'double run(double n) { return n; }','void notify() {}']),
    file('excluded.c',['int main(void) { notify(); return 0; }'],false)
  ]);
  const [main,first,second,notify,excluded]=model.functions;
  main.calls[0].callbackTargets=[notify.id];
  model.entries.push({name:'ambiguous',targets:[first.id,second.id]});
  const idx=ZephyrCallPath.index(model);
  for (const fn of [first,second,notify,excluded]) assert.deepEqual(idx.origins(fn.id).roots,[]);
});

test('a cyclic diamond graph is traversed by levels and repeated route choices reuse the search',()=>{
  const call=id=>({direction:'call',name:'f'+id,targets:[id]});
  const functions=Array.from({length:82},(_,id)=>({id,name:'f'+id,calls:[]}));
  functions[0].calls=[call(1),call(2)];
  for (const fn of functions.slice(1,81)) {
    const next=fn.id+(fn.id%2?2:1);
    fn.calls=next===81?[call(81)]:[call(next),call(next+1)];
  }
  functions[81].calls=[call(0)];
  const idx=ZephyrCallPath.index({functions,entries:[{name:'worker',targets:[0]}]});
  let checks=0;
  const result=idx.origins(81,{get(){checks++;}});
  assert.equal(result.truncated,false);
  assert.equal(result.roots[0].distance,41);
  const initial=checks;
  for (let i=0;i<10;i++) {
    for (let id=0;id<79;id++) assert.equal(result.options(0,id).length,2);
    assert.deepEqual(result.options(0,81),[]);
  }
  assert.equal(checks,initial);
  const comparison=result.compare([{fn:functions[0]}]);
  assert.equal(comparison.truncated,false);
  assert.deepEqual(comparison.groups.map(group=>group.distance),[41,41]);
  const beforePreview=checks;
  assert.ok(checks<initial*3,'a split should only require one extra reverse traversal');
  for (const group of comparison.groups) assert.deepEqual(group.preview(),[group.fn]);
  assert.equal(checks,beforePreview);
});

test('comparison bounds combined path depth, never auto-selects partial results and scans chains once',()=>{
  const call=id=>({name:'f'+id,direction:'call',targets:[id]});
  const functions=Array.from({length:65},(_,id)=>({id,name:'f'+id,calls:id?[call(id-1)]:[]}));
  const entries=[{name:'worker',targets:[64]}];
  const start=[{fn:functions[64]}];
  let checks=0;
  const trace=ZephyrCallPath.index({functions,entries}).origins(0,{get(){checks++;}});
  checks=0;
  const straight=trace.compare(start);
  assert.equal(straight.truncated,false);
  assert.equal(straight.path.length,65);
  assert.equal(straight.path.at(-1).fn,functions[0]);
  assert.ok(checks<4*64,'linear suffixes must not trigger one traversal per call');

  const detour={id:65,name:'longer',calls:[call(63)]};
  functions[64].calls.push(call(65));
  const deep=ZephyrCallPath.index({functions:[...functions,detour],entries}).origins(0);
  assert.equal(deep.truncated,false);
  const limited=deep.compare(start);
  assert.equal(limited.truncated,true);
  assert.deepEqual(limited.path,start);
  assert.deepEqual(limited.groups.map(row=>row.distance),[64]);
  assert.equal(limited.groups[0].preview().length,64);

  const [sink,caller]=functions;
  const overflow={id:66,name:'huge',calls:Array(32768).fill(call(0))};
  const partial=ZephyrCallPath.index({functions:[sink,caller,overflow],entries:[{name:'worker',targets:[1]}]}).origins(0);
  const first=partial.compare([{fn:caller}]);
  assert.equal(first.truncated,true);
  assert.deepEqual(first.path,[{fn:caller}]);
  assert.deepEqual(first.groups.map(row=>row.distance),[1]);
});

test('origin search reports depth, vertex and call-site cutoffs without manufacturing a partial group',()=>{
  const call=id=>({direction:'call',name:'f'+id,targets:[id]});
  const chain=Array.from({length:66},(_,id)=>({id,name:'f'+id,calls:id?[call(id-1)]:[]}));
  const entries=[{name:'worker',targets:[64]},{name:'other',targets:[65]}];
  const search=functions=>ZephyrCallPath.index({functions,entries}).origins(0);
  assert.equal(search(chain.slice(0,65)).truncated,false);
  const deep=search(chain);
  assert.equal(deep.truncated,true);
  assert.deepEqual(deep.roots.map(root=>root.distance),[64]);
  const wide=Array.from({length:4097},(_,id)=>({id,name:'f'+id,calls:id?[call(0)]:[]}));
  assert.equal(search(wide).truncated,true);
  const huge=search([chain[0],{id:64,name:'worker',calls:Array(32769).fill(call(0))}]);
  assert.equal(huge.truncated,true);
  assert.deepEqual(huge.roots,[]);
});

test('work registrations are handler entries while independent submitters retain their own paths',()=>{
  const model=build_project_flow([file('work.c',[
    'static void save_work_fn(struct k_work *item) { write_back(); }',
    'static K_WORK_DEFINE(save_work,save_work_fn);',
    'static struct k_work_delayable later;',
    'void arm(void) { k_work_init_delayable(&later,save_work_fn); }',
    'void key_isr(void) { k_work_submit(&save_work); k_work_schedule(&later,100); }',
    'int main(void) { IRQ_CONNECT(0,1,key_isr,0,0); k_work_submit(&save_work); return 0; }',
    'void write_back(void) {}'
  ])]);
  const [handler,arm,isr,main,write]=model.functions;
  const index=ZephyrCallPath.index(model);
  assert.deepEqual(names(index.path(write.id)),['save_work_fn','write_back']);
  assert.deepEqual(names(index.origins(write.id).roots),['save_work_fn']);
  const trace=index.origins(write.id);
  assert.deepEqual(trace.compare([{fn:main}]).path,[]);
  assert.deepEqual(trace.compare([{fn:isr}]).path,[]);
  assert.deepEqual(names(trace.compare([{fn:handler}]).path),['save_work_fn','write_back']);
  assert.deepEqual(index.up(handler.id),[]);
  assert.deepEqual(index.down(isr.id),[]);
  assert.equal(index.entry(isr.id),'IRQ 0');
  const [save,later]=index.workFor(handler.id);
  assert.deepEqual(save.submissions.map(row=>row.owner),[isr,main]);
  assert.equal(save.registration.site,model.objects[0]);
  assert.equal(later.registration.owner,arm);
  assert.equal(later.registration.site,arm.calls[0]);
  assert.deepEqual(index.submittedFrom(isr.id).map(row=>row.work),[save,later]);
  assert.equal(index.submittedFrom(main.id)[0].submission.site,main.calls.at(-1));
  const states=new Map([[arm.calls[0],'inactive'],[isr.calls[0],'inactive']]);
  assert.deepEqual(index.workFor(handler.id,states),[save]);
  assert.deepEqual(index.submittedFrom(isr.id,states),[]);
  assert.equal(index.origins(write.id,states).roots[0].label,'save_work');
  states.set(save.object,'unknown');
  assert.equal(index.origins(write.id,states).roots[0].compileState,'unknown');
  states.set(handler,'inactive');
  assert.deepEqual(index.origins(write.id,states).roots,[]);
  assert.deepEqual(index.submittedFrom(main.id,states),[]);
  const legacy=ZephyrCallPath.index({...model,workItems:undefined});
  assert.deepEqual(legacy.origins(write.id).roots,[]);
  assert.deepEqual(legacy.submittedFrom(main.id),[]);
});
