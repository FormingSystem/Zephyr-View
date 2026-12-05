'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {check_translation_unit,checked_graph}=require('../extension/compilerSyntax');
const {studio_project_flow}=require('../extension/studio_project_flow');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {uri_key}=require('../extension/sourceHeaderDiscovery');
const cc=process.env.ZEPHYR_TEST_CC;

test('errors elsewhere in the translation unit do not become local flow errors',()=>{
  const good={nodes:[{id:0}]},scope={line:2,endLine:5};
  const diagnostic={line:3,local:true,level:'error',message:'expected expression'};
  const report=d=>({status:'errors',diagnostics:[d]});
  assert.equal(checked_graph(good,report(diagnostic),scope).issue,'compiler');
  assert.equal(checked_graph(good,report({...diagnostic,line:12}),scope).nodes,good.nodes);
  assert.equal(checked_graph(good,report({...diagnostic,local:false}),scope).nodes,good.nodes);
  assert.equal(checked_graph(undefined,{status:'checked'},scope).issue,'unsupported');
});

test('checks use the C and C++ build dialects, unsaved buffer and verified source locations', {
  skip:!cc && 'Set ZEPHYR_TEST_CC to a GCC toolchain'
},async t=>{
  const dir=await fs.mkdtemp(path.resolve(__dirname,'../.cache/syntax-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const cpp=cc.replace(/gcc(?=(?:\.exe)?$)/i,'g++'),file=path.join(dir,'work.cpp');
  const uriFor=name=>({scheme:'file',path:name,toString:()=>'file://'+name,with:({path})=>uriFor(path)});
  const uri=uriFor((process.platform==='win32'?'/':'')+file.replaceAll('\\','/'));
  const entry={directory:dir,file,arguments:[cpp,'-std=c++17','-fcheck-new','-fno-rtti','-fno-exceptions','-DSELECTED','-c',file,'-o','discard.o','-MMD']};
  const src=['void log_status() {}','void run(int v) {','#ifdef SELECTED',
    '  if (v) return log_status();','#endif','}'].join('\n');
  await fs.writeFile(file,src);
  const compile=await check_translation_unit(entry,src);
  assert.deepEqual([compile.status,compile.language,compile.standard],['checked','c++','c++17']);
  const cfile=path.join(dir,'work.c');
  const cEntry={directory:dir,file:cfile,arguments:[cc,'-std=c17','-c',cfile]};
  await fs.writeFile(cfile,'void run(void) { return; }\n');
  assert.equal((await check_translation_unit(cEntry,'')).status,'checked');
  const broken='void run(void) {\n  int n = ;\n}\n';
  const cError=await check_translation_unit(cEntry,broken,true);
  assert.ok(cError.diagnostics.some(d=>d.local && d.line===2 && d.level==='error'));
  assert.equal((await check_translation_unit(cEntry,'#include "absent.h"\n',true)).status,'missingHeaders');
  const text=src.replace('return log_status();','return v + ;'),row=inspect_buffer('work.cpp',text).graph.symbols.find(s=>s.name==='run');
  const loc={row,file:{uri,digest:createHash('sha256').update(text).digest('hex')}};
  const doc={isDirty:true,getText:()=>text},messages=[],locations=[];
  const host=Object.assign(Object.create(studio_project_flow.prototype),{
    revision:1,serial:1,locations:new Map([[9,loc]]),syntaxChecks:new Map(),flowGraphs:new WeakMap(),
    compilerEvidence:new Map(),catalog:{macroBuild:uri,macroEntries:new Map([[uri_key(uri),[entry]]])},
    api:{workspace:{isTrusted:true,textDocuments:[],openTextDocument:async()=>doc}},
    sources:{catalog:{authorized:async()=>true},reveal_document:(_doc,line)=>locations.push(line)},
    send:message=>messages.push(message)
  });
  const request={revision:1,id:9,request:4};
  await host.control_flow({...request,op:'controlFlow'});
  const graph=messages.at(-1).graph;
  assert.equal(graph.issue,'compiler');assert.equal(graph.nodes,undefined);
  assert.equal(graph.syntax.diagnostics[0].line,4);
  await host.control_flow({...request,op:'flowLocation',step:'syntax:0',line:999});
  await host.control_flow({...request,op:'flowLocation',step:'syntax:99'});
  host.serial++;
  await host.control_flow({...request,op:'flowLocation',step:'syntax:0'});
  assert.deepEqual(locations,[4]);
  assert.deepEqual((await fs.readdir(dir)).sort(),['work.c','work.cpp']);
});
