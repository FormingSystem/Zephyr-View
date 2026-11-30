'use strict';

// node tests/native/application_corpus.cjs --zephyr <checkout> --output <report.json>
// --ref selects an upstream revision. --extension can point to a previous installed release.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {parseArgs}=require('node:util');

const {values}=parseArgs({options:{
  zephyr:{type:'string'},output:{type:'string'},ref:{type:'string',default:'HEAD'},
  extension:{type:'string',default:path.resolve(__dirname,'../../extension')}
}});
assert.ok(values.zephyr && values.output,'Pass --zephyr <checkout> and --output <report.json>');
const product=name=>require(path.resolve(values.extension,name));
const {inspect_buffer}=product('liveSourceGraph');
const {direct_includes}=product('sourceHeaderDiscovery');
const {index_object_file}=product('source_object_index');
const {function_flow}=product('source_control_flow');
const {build_project_flow}=product('studio_project_flow');
const {source_suffixes}=product('sourceDocument');
product('media/threadStudio/project_panorama_model');
product('media/threadStudio/project_panorama_layout');

const strata=['basic','kernel','drivers','sensor','synchronization','philosophers','data_structures',
  'cpp','bluetooth','subsys/smf','subsys/zbus','subsys/rtio','subsys/pm','subsys/task_wdt'];
const translate=(_zh,en)=>en;
const increment=(counts,key)=>counts[key]=(counts[key] || 0)+1;
const posix=path.posix;

function git(args,input) {
  return execFileSync('git',['-C',values.zephyr,...args],{input,maxBuffer:128*1024*1024,windowsHide:true});
}

// Analyze committed source, even when a developer is editing a sample in the checkout.
function corpus(revision) {
  const tree=git(['ls-tree','-rz',revision,'--',...strata.map(s=>'samples/'+s)]).toString().split('\0');
  const blobs=new Map();
  for (const record of tree) {
    const match=/^100\d+ blob ([0-9a-f]+)\t(.+)$/.exec(record);
    if (match) blobs.set(match[2],match[1]);
  }
  const samples=new Map();
  for (const file of blobs.keys()) {
    const dir=posix.dirname(file);
    if (/\/(?:sample|tests|testcase)\.yaml$/.test(file) && blobs.has(dir+'/CMakeLists.txt')) samples.set(dir,[]);
  }
  const used=new Set();
  for (const [file,id] of blobs) {
    if (!source_suffixes.includes(posix.extname(file).slice(1).toLowerCase())) continue;
    let dir=posix.dirname(file);
    while (!samples.has(dir) && dir!=='.') dir=posix.dirname(dir);
    if (dir==='.') continue;
    samples.get(dir).push({path:file,id});used.add(id);
  }
  const input=[...used].join('\n')+'\n',data=git(['cat-file','--batch'],input);
  let offset=0;
  const sources=new Map();
  for (const id of used) {
    const eol=data.indexOf(10,offset);
    const [actual,type,size]=data.toString('ascii',offset,eol).split(' ');
    assert.equal(actual,id);
    assert.equal(type,'blob','Source unavailable for '+id);
    const start=eol+1,end=start+Number(size);
    assert.equal(data[end],10);
    sources.set(id,data.toString('utf8',start,end));
    offset=end+1;
  }
  return {samples,sources};
}

class SourceUri {
  constructor(file) {this.scheme='file';this.authority='';this.path=file;}
  toString() {return 'file://'+this.path;}
  with({path:file}) {return new SourceUri(file);}
}

function inspectFlow(fn,definition,text,stats) {
  const graph=function_flow(text,definition);
  if (!graph || graph.issue) {
    stats.unavailable.push({file:fn.path,line:fn.line,fn:fn.name,reason:graph?.issue || 'definition'});
    return;
  }
  const nodes=new Map(graph.nodes.map(n=>[n.id,n]));
  assert.equal(nodes.size,graph.nodes.length);
  assert.equal(nodes.get(graph.entry)?.kind,'start');
  const outgoing=new Map();
  for (const edge of graph.edges) {
    assert.ok(nodes.has(edge.from) && nodes.has(edge.to),'Dangling control edge '+fn.name);
    if (!outgoing.has(edge.from)) outgoing.set(edge.from,[]);
    outgoing.get(edge.from).push(edge);
  }
  for (const n of graph.nodes) {
    assert.ok(n.line>=fn.line && n.line<=fn.end,'Source position outside '+fn.name);
    if (n.control) increment(stats.controls,n.control);
    const edges=outgoing.get(n.id) || [];
    if (['return','co_return','throw'].includes(n.control)) {
      assert.deepEqual(edges.map(e=>nodes.get(e.to).kind),['end']);
    }
    if (n.control==='goto') {
      const lines=text.split(/\r?\n/).slice(n.line-1,n.endLine);
      const spelling=lines.join('\n').slice(n.column).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,' ');
      const label=/^goto\s+([a-z_]\w*)/i.exec(spelling)?.[1];
      assert.equal(edges.length,1);
      const target=nodes.get(edges[0].to);
      assert.equal(target.control,'label');
      assert.equal(target.name,label);
    }
  }
  stats.flows++;
  return graph;
}

const checks=new Map([
  ['samples/drivers/gpio/button_interrupt',({model,app})=>{
    const main=model.functions.find(fn=>fn.name==='main');
    const handler=model.functions.find(fn=>fn.name==='button_pressed');
    const site=main.calls.find(row=>row.name==='gpio_init_callback');
    assert.ok(app.edges.some(e=>e.kind==='callback' && e.row.id===site.id && e.from===main.id && e.to===handler.id),
      'Missing GPIO callback binding to button_pressed');
  }],
  ['samples/subsys/zbus/hello_world',({graphs})=>{
    const cfg=graphs.get('print_channel_data_iterator');
    assert.ok(cfg,'Missing observer iteration flow');
    const iter=cfg.nodes.find(n=>n.control==='for' && n.header?.includes('SYS_SLIST_FOR_EACH_CONTAINER_SAFE'));
    assert.ok(iter,'Missing iteration decision');
    const body=cfg.nodes.find(n=>n.enclosingLoop===iter.id && n.name.includes('LOG_INF'));
    assert.ok(cfg.edges.some(e=>e.from===iter.id && e.to===body.id && e.label==='yes'));
    assert.ok(cfg.edges.some(e=>e.from===body.id && e.to===iter.id && e.role==='back'));
    assert.ok(cfg.edges.some(e=>e.from===iter.id && e.label==='no' && cfg.nodes[e.to].control==='return'));
  }],
  ['samples/basic/button',({graphs})=>{
    const flow=graphs.get('button_input_cb');
    const test=flow.nodes.find(n=>n.control==='if' && /evt->sync\s*==\s*0/.test(n.name));
    const dest=label=>flow.nodes.find(n=>n.id===flow.edges.find(e=>e.from===test.id && e.label===label)?.to);
    assert.equal(dest('yes')?.control,'return');
    assert.match(dest('no')?.name,/^printk\(/);
  }],
  ['samples/kernel/msg_queue',({model,app})=>{
    const declared=model.objects.find(obj=>obj.name==='my_msgq');
    const producer=model.functions.find(fn=>fn.name==='producer_function');
    const consumer=model.functions.find(fn=>fn.name==='consumer_function');
    for (const op of ['k_msgq_put','k_msgq_put_front']) {
      const site=producer.calls.find(row=>row.name===op);
      assert.equal(site?.direction,'out',op+' must send');
      assert.equal(site.object_id,declared.id);
      assert.ok(app.edges.some(e=>e.from===producer.id && e.to===declared.id && e.row.id===site.id));
    }
    assert.ok(app.edges.some(e=>e.from===declared.id && e.to===consumer.id && e.row.name==='k_msgq_get'));
  }],
  ['samples/synchronization',({model,app})=>{
    for (const [api,name] of [['K_THREAD_DEFINE','thread_b_entry_point'],['k_thread_create','thread_a_entry_point']]) {
      const entry=model.entries.find(row=>row.api===api && row.target===name);
      const target=model.functions.find(fn=>fn.name===name);
      assert.deepEqual(entry?.targets,[target.id]);
      assert.ok(app.edges.some(e=>e.from===entry.id && e.to===target.id && e.kind==='entry'));
    }
  }]
]);

function analyze(name,rows,sources,stats) {
  const files=[];
  for (const row of rows) {
    const text=sources.get(row.id),result=inspect_buffer(row.path,text,{unlimited:true});
    if (!result.graph) {
      stats.fileIssues.push({file:row.path,reason:result.issue,line:result.line});continue;
    }
    const graph=result.graph;
    graph.includes=direct_includes(text);
    files.push({path:row.path,uri:new SourceUri('/'+row.path),text,graph,applicationRoot:true,
      object_index:index_object_file(text,graph,row.path)});
  }
  stats.indexed=files.length;
  const model=build_project_flow(files,undefined,()=>true);
  const full=ZephyrPanoramaModel(model,translate,new Set(model.trackedObjects.map(o=>o.key)));
  const app=ZephyrPanoramaModel.application(full,()=>true);
  const data=ZephyrPanoramaModel.conditional_paths(app,translate);
  for (const e of data.edges) assert.ok(data.nodes.has(e.from) && data.nodes.has(e.to),'Dangling panorama edge');
  const main=model.functions.find(f=>f.name==='main') || model.functions[0];
  const layout=ZephyrPanoramaLayout(data,true,main?.id);
  assert.equal(layout.positions.size,data.nodes.size);
  for (const box of layout.positions.values()) assert.ok([box.x,box.y,box.w,box.h].every(Number.isFinite));
  for (const pair of layout.pairs.values()) assert.ok(pair.d && !/NaN|Infinity/.test(pair.d));
  stats.panoramaNodes=data.nodes.size;stats.panoramaEdges=data.edges.length;
  stats.functions=model.functions.length;stats.objects=model.trackedObjects.length;
  stats.unresolved=[...app.nodes.values()].filter(node=>node.kind==='ref').length;
  const graphs=new Map();
  for (const fn of model.functions) {
    const {row,file}=model.locations.get(fn.id);
    const graph=inspectFlow(fn,row,file.text,stats);
    if (checks.has(name) && graph) graphs.set(fn.name,graph);
  }
  if (checks.has(name)) {
    checks.get(name)({graphs,model,app});
    stats.sourceCheck='passed';
  }
}

const revision=git(['rev-parse','--verify',values.ref+'^{commit}']).toString().trim();
const {samples,sources}=corpus(revision);
const report={revision,version:product('package.json').version,strata,applications:[],failures:[]};
for (const name of [...samples.keys()].sort()) {
  const rows=samples.get(name);
  const stats={name,files:rows.length,indexed:0,functions:0,flows:0,controls:{},unavailable:[],fileIssues:[]};
  const start=performance.now();
  try {analyze(name,rows,sources,stats);}
  catch (e) {report.failures.push({name,reason:e.stack});}
  stats.analysisMs=Math.round(performance.now()-start);
  report.applications.push(stats);
}
for (const name of checks.keys()) if (!samples.has(name)) report.failures.push({name,reason:'Required source check missing'});
const sum=key=>report.applications.reduce((n,s)=>n+(s[key] || 0),0);
report.summary={applications:samples.size,withFunctions:report.applications.filter(a=>a.functions>0).length,
  files:sum('files'),indexed:sum('indexed'),functions:sum('functions'),flows:sum('flows'),sourceChecks:report.applications.filter(s=>s.sourceCheck).length,
  panoramaNodes:sum('panoramaNodes'),panoramaEdges:sum('panoramaEdges'),unresolved:sum('unresolved'),failures:report.failures.length};
fs.mkdirSync(path.dirname(values.output),{recursive:true});
fs.writeFileSync(values.output,JSON.stringify(report,null,2)+'\n');
console.log(report.version,revision,report.summary);
for (const f of report.failures) console.error(f.name,f.reason.split('\n').slice(0,3).join('\n'));
if (report.failures.length) process.exitCode=1;

