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
  extension:{type:'string',default:path.resolve(__dirname,'../../extension')},baseline:{type:'string'},uml:{type:'boolean'},
  layout:{type:'boolean'}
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
const uml=(values.uml || values.layout) && product('media/threadStudio/source_uml_model');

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
  const used=new Set(),sourcePaths=new Map();
  for (const [file,id] of blobs) {
    if (!source_suffixes.includes(posix.extname(file).slice(1).toLowerCase())) continue;
    sourcePaths.set(file,id);
    let dir=posix.dirname(file);
    while (!samples.has(dir) && dir!=='.') dir=posix.dirname(dir);
    if (dir==='.') continue;
    samples.get(dir).push({path:file,id});used.add(id);
  }
  // Some board variants keep all their source in a sibling directory. Read their explicit
  // target_sources lists, including FILE(GLOB var ../sibling/*.c) in sensor variants.
  const external=[...samples].filter(([,files])=>!files.length).map(([name])=>name);
  const manifests=readBlobs(new Set(external.map(name=>blobs.get(name+'/CMakeLists.txt'))));
  for (const name of external) {
    const cmake=manifests.get(blobs.get(name+'/CMakeLists.txt')).replace(/#[^\n]*/g,'');
    const declared=new Set();
    for (const target of cmake.matchAll(/\btarget_sources\s*\(\s*app\s+PRIVATE\s+([^)]*)\)/gi)) {
      for (const arg of target[1].trim().split(/\s+/)) {
        const literal=posix.normalize(posix.join(name,arg));
        if (sourcePaths.has(literal)) declared.add(literal);
        for (const glob of cmake.matchAll(/\bfile\s*\(\s*GLOB\s+(\w+)\s+([^\s()]+)\/\*\.c\s*\)/gi)) {
          if (arg!=='${'+glob[1]+'}') continue;
          const dir=posix.normalize(posix.join(name,glob[2]));
          for (const file of sourcePaths.keys()) if (posix.dirname(file)===dir && file.endsWith('.c')) declared.add(file);
        }
      }
    }
    for (const file of declared) {
      const id=sourcePaths.get(file);samples.get(name).push({path:file,id});used.add(id);
    }
  }
  return {samples,sources:readBlobs(used)};
}

function readBlobs(ids) {
  if (!ids.size) return new Map();
  const input=[...ids].join('\n')+'\n',data=git(['cat-file','--batch'],input);
  let offset=0;
  const sources=new Map();
  for (const id of ids) {
    const eol=data.indexOf(10,offset);
    const [actual,type,size]=data.toString('ascii',offset,eol).split(' ');
    assert.equal(actual,id);
    assert.equal(type,'blob','Source unavailable for '+id);
    const start=eol+1,end=start+Number(size);
    assert.equal(data[end],10);
    sources.set(id,data.toString('utf8',start,end));
    offset=end+1;
  }
  return sources;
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
  stats.available.push([fn.path,fn.line,fn.column,fn.name]);
  return graph;
}

function check_tree_or_heap_iteration(macro) {
  return ({graphs,model})=>{
    const graph=graphs.get('main');
    const loops=graph.nodes.filter(n=>n.control==='for' && n.header?.startsWith(macro+'('));
    assert.equal(loops.length,2);
    assert.notEqual(loops[0].line,loops[1].line);
    const main=model.functions.find(fn=>fn.name==='main');
    for (const loop of loops) {
      const body=graph.nodes.find(n=>n.enclosingLoop===loop.id && n.name.startsWith('printk('));
      assert.ok(body && graph.edges.some(e=>e.from===body.id && e.to===loop.id && e.role==='back'));
      assert.ok(graph.edges.some(e=>e.from===loop.id && e.label==='no' && graph.nodes[e.to].line>body.line));
      assert.ok(main.calls.some(c=>c.name==='printk' && c.line===body.line &&
        c.guards?.some(g=>g.line===loop.line && g.label===loop.header && g.branch==='body')));
    }
  };
}

const checks=new Map([
  ['samples/data_structures/rbtree',check_tree_or_heap_iteration('RB_FOR_EACH')],
  ['samples/data_structures/min-heap',check_tree_or_heap_iteration('MIN_HEAP_FOREACH')],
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

function check_reading_layout(activity) {
  const layout=ZephyrPanoramaLayout(activity,true,activity.entry,true);
  const ordered=[...activity.nodes.values()].sort((a,b)=>a.layoutOrder-b.layoutOrder);
  const first=layout.positions.get(activity.entry);
  let bottom=-1;
  for (const [i,node] of ordered.entries()) {
    const box=layout.positions.get(node.key);
    assert.equal(node.layoutOrder,i);
    assert.ok(box.y>bottom && box.x>=0 && box.x+box.w<=layout.w && box.y+box.h<=layout.h);
    assert.equal(box.x-first.x,node.layoutDepth*20);
    bottom=box.y+box.h;
  }
  for (const edge of layout.pairs.values()) {
    const {x,y,w,h}=edge.box;
    assert.ok(!/NaN|Infinity/.test(edge.d) && x>=0 && y>=0 && x+w<=layout.w && y+h<=layout.h);
  }
}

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
  if (uml) {
    const communication=uml.communication(model,translate);
    // Repeated call sites in the panorama may add a second edge to the definition.
    // Each original interaction must still produce its own UML message.
    assert.equal(communication.edges.length,app.edges.filter(e=>e.kind!=='definition').length);
    for (const edge of communication.edges) assert.ok(communication.nodes.has(edge.from) && communication.nodes.has(edge.to));
    if (communication.nodes.size) {
      assert.match(uml.plantuml(communication),/^@startuml\n[\s\S]*\n@enduml\n$/);
      stats.umlCommunication=1;
    }
  }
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
    if (uml && graph) {
      const activity=uml.activity(fn,graph,translate);
      if (values.layout) {check_reading_layout(activity);stats.readingLayouts=(stats.readingLayouts || 0)+1;}
      assert.equal(activity.nodes.size,graph.nodes.length);
      assert.deepEqual(activity.edges.map(e=>[e.from,e.to,e.label,e.role]),graph.edges.map(e=>[e.from,e.to,e.label,e.role]));
      assert.match(uml.plantuml(activity),/^@startuml\n[\s\S]*\n@enduml\n$/);
      stats.umlActivities=(stats.umlActivities || 0)+1;
    }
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
  const stats={name,sources:rows.map(r=>r.path),files:rows.length,indexed:0,functions:0,flows:0,controls:{},available:[],unavailable:[],fileIssues:[]};
  const start=performance.now();
  try {analyze(name,rows,sources,stats);}
  catch (e) {report.failures.push({name,reason:e.stack});}
  stats.analysisMs=Math.round(performance.now()-start);
  report.applications.push(stats);
}
for (const name of checks.keys()) if (!samples.has(name)) report.failures.push({name,reason:'Required source check missing'});
if (values.baseline) {
  const previous=JSON.parse(fs.readFileSync(values.baseline,'utf8'));
  assert.equal(previous.revision,revision,'Baseline must use the same Zephyr revision');
  assert.deepEqual(previous.applications.map(a=>[a.name,a.sources]),report.applications.map(a=>[a.name,a.sources]),'Corpus inputs changed');
  for (const [i,app] of report.applications.entries()) {
    const known=new Set(app.available.map(row=>JSON.stringify(row)));
    for (const key of previous.applications[i].available) {
      if (!known.has(JSON.stringify(key))) report.failures.push({name:app.name,reason:'Lost previously available function '+key.join(' ')});
    }
    if (app.indexed<previous.applications[i].indexed) report.failures.push({name:app.name,reason:'Fewer source files indexed'});
  }
}
const sum=key=>report.applications.reduce((n,s)=>n+(s[key] || 0),0);
report.summary={applications:samples.size,withFunctions:report.applications.filter(a=>a.functions>0).length,
  files:sum('files'),distinctFiles:new Set(report.applications.flatMap(a=>a.sources)).size,indexed:sum('indexed'),functions:sum('functions'),flows:sum('flows'),sourceChecks:report.applications.filter(s=>s.sourceCheck).length,
  panoramaNodes:sum('panoramaNodes'),panoramaEdges:sum('panoramaEdges'),unresolved:sum('unresolved'),failures:report.failures.length};
if (uml) Object.assign(report.summary,{umlActivities:sum('umlActivities'),umlCommunication:sum('umlCommunication')});
if (values.layout) report.summary.readingLayouts=sum('readingLayouts');
fs.mkdirSync(path.dirname(values.output),{recursive:true});
fs.writeFileSync(values.output,JSON.stringify(report,null,2)+'\n');
console.log(report.version,revision,report.summary);
for (const f of report.failures) console.error(f.name,f.reason.split('\n').slice(0,3).join('\n'));
if (report.failures.length) process.exitCode=1;

