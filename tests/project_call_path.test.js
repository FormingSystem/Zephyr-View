'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
require('../extension/media/threadStudio/project_call_path');

function file(path,source,inBuild=true) {
  const uri=name=>({scheme:'file',path:name,toString:()=>'file://'+name,with:({path})=>uri(path)});
  const text=source.join('\n');
  return {uri:uri('/app/'+path),path,text,inBuild,graph:inspect_buffer(path,text).graph};
}
const names=rows=>rows.map(row=>row.fn.name);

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
