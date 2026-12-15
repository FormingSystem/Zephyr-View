'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path').posix;
const {create_diagram,open_existing,browse_folder,folder_text,DiagramConflict}=require('../extension/umlModelFiles');
const {application_origin,export_source_uml,origin_at,origin_function}=require('../extension/studioSourceUml');
const {inspect_buffer}=require('../extension/liveSourceGraph');
const {build_project_flow}=require('../extension/studio_project_flow');
const {function_flow}=require('../extension/source_control_flow');
const en=(_zh,text)=>text;

class Uri {
  constructor(scheme,authority,path) {Object.assign(this,{scheme,authority,path});}
  static parse(value) {
    const url=new URL(value);
    return new Uri(url.protocol.slice(0,-1),url.host,decodeURIComponent(url.pathname));
  }
  static file(value) {
    if (value.startsWith('//')) return Uri.parse('file:'+value);
    return new Uri('file','',/^[a-z]:/i.test(value) ? '/'+value : value);
  }
  static joinPath(base,...parts) {return base.with({path:path.join(base.path,...parts)});}
  with(parts) {return Object.assign(new Uri(this.scheme,this.authority,this.path),parts);}
  toString() {return this.scheme+'://'+this.authority+encodeURI(this.path).replaceAll('#','%23');}
}

function fixture() {
  const base=Uri.file('/project'),files=new Map(),directories=new Set(),calls=[];
  const mkdir=uri=>directories.add(uri.toString());
  mkdir(base);
  const vscode={
    Uri,FileType:{File:1,Directory:2},WorkspaceEdit:class {createFile(uri,options){Object.assign(this,{uri,options});}},
    workspace:{
      isTrusted:true,fs:{async stat(uri) {
        const key=uri.toString();
        if (directories.has(key)) return {type:2};
        if (files.has(key)) return {type:1};
        throw Error('FileNotFound');
      }},
      async applyEdit({uri,options}) {
        assert.equal(options.overwrite,false);
        if (files.has(uri.toString())) return false;
        files.set(uri.toString(),Buffer.from(options.contents).toString('utf8'));
        return true;
      },
      openTextDocument:async uri=>({uri}),getConfiguration:()=>({get:()=>'Local'})
    },
    window:{
      showTextDocument:async doc=>vscode.window.activeTextEditor={document:doc},
      showOpenDialog:async options=>{calls.push(['dialog',options]);return undefined;},
      showInformationMessage:async()=>undefined
    },
    extensions:{getExtension:()=>({})},commands:{executeCommand:async (...args)=>calls.push(args)}
  };
  const create=(overrides={},folder=base)=>create_diagram(vscode,folder,{template:'sequence',folder:'',name:'thread map',...overrides},en);
  return {base,files,calls,mkdir,vscode,create};
}

function source_fixture() {
  const h=fixture(),{vscode,base}=h,app=Uri.joinPath(base,'apps','pump');
  const uri=Uri.joinPath(app,'worker.c'),text='void worker(int run) { if (run) { pump(); } }';
  const graph=inspect_buffer(uri.path,text,{unlimited:true}).graph;
  const index=build_project_flow([{uri,path:'apps/pump/worker.c',graph,applicationRoot:true}],undefined,()=>true);
  const flow={folder:{uri:base},application:app,indexed_model:{...index,revision:2},locations:index.locations,serial:2,
    read_control_flow:async loc=>({graph:function_flow(text,loc.row)})};
  const dest=Uri.joinPath(app,'design.puml');
  vscode.env={language:'en'};vscode.workspace.textDocuments=[];
  vscode.window.showSaveDialog=async()=>dest;
  const request={kind:'activity',revision:2,id:index.functions[0].id};
  const save=(overrides={})=>export_source_uml(vscode,app,flow,{...request,...overrides});
  return {...h,app,dest,flow,save};
}

test('exported application identity survives different Windows path casing and relocation',()=>{
  for (const [folder,same,nested] of [
    ['F:/Projects/queue','f:/projects/queue','f:/projects/queue/samples/msg_queue'],
    ['G:/New/queue','g:/new/queue','G:/NEW/queue/samples/msg_queue'],
    ['//server/share/queue','//SERVER/SHARE/queue','//server/SHARE/queue/samples/msg_queue']
  ]) {
    assert.deepEqual(application_origin(Uri.file(folder),Uri.file(same)),{workspace:'queue',application:'.'});
    assert.deepEqual(application_origin(Uri.file(folder),Uri.file(nested)),{workspace:'queue',application:'samples/msg_queue'});
  }
});

test('editable UML snapshot records a relative source identity and ignores caller-supplied diagram text',async()=>{
  for (const kind of ['activity','communication']) {
    const h=source_fixture();
    const uri=await h.save({kind,text:'Injected contents'});
    const text=h.files.get(uri.toString());
    assert.match(text,/^@startuml/);
    assert.match(text,/worker/);
    assert.doesNotMatch(text,/Injected contents/);
    const doc={uri,lineCount:2,lineAt:i=>({text:text.split('\n')[i]})};
    const origin=origin_at(doc);
    assert.deepEqual([origin.kind,origin.workspace,origin.application],[kind,'project','apps/pump']);
    if (kind==='activity') {
      assert.deepEqual([origin.file,origin.name],['worker.c','worker']);
      const fn=h.flow.indexed_model.functions[0],other={...fn,id:99999};
      assert.equal(origin_function(h.flow,origin),fn.id);
      h.flow.indexed_model.functions.push(other);
      h.flow.locations.set(other.id,h.flow.locations.get(fn.id));
      assert.equal(origin_function(h.flow,origin),undefined,'ambiguous origin must not navigate');
    }
    assert.equal(h.vscode.window.activeTextEditor.document.uri,uri);
    h.files.set(uri.toString(),'hand-edited model');
    await assert.rejects(h.save({kind}),/already exists/);
    assert.equal(h.files.get(uri.toString()),'hand-edited model');
  }
});

test('UML snapshot export rejects stale revisions, cancellation and dirty destinations without creating a file',async()=>{
  const h=source_fixture();
  h.vscode.window.showSaveDialog=async()=>{h.flow.serial++;return h.dest;};
  await assert.rejects(h.save(),/source index changed/i);
  h.flow.serial=2;h.vscode.window.showSaveDialog=async()=>undefined;
  assert.equal(await h.save(),undefined);
  h.vscode.window.showSaveDialog=async()=>h.dest;
  h.vscode.workspace.textDocuments.push({isDirty:true,uri:h.dest.with({scheme:'untitled'})});
  await assert.rejects(h.save(),/unsaved/);
  h.vscode.workspace.textDocuments=[];
  h.flow.read_control_flow=async()=>({graph:{issue:'stale'}});
  await assert.rejects(h.save(),/No diagram/);
  assert.equal(h.files.size,0);
});

test('creating from the form writes a fresh template and opens the same file in local preview',async()=>{
  const h=fixture(),uri=await h.create({preview:true});
  assert.equal(uri.path,'/project/thread map.puml');
  assert.match(h.files.get(uri.toString()),/^@startuml/);
  assert.equal(h.vscode.window.activeTextEditor.document.uri,uri);
  assert.deepEqual(h.calls,[['plantuml.preview']]);
  h.files.set(uri.toString(),'my edits');
  await assert.rejects(h.create(),/already exists/);
  assert.equal(h.files.get(uri.toString()),'my edits');
});

test('UML duplicate suggestions scan the remote parent once and keep creation exclusive',async()=>{
  const h=fixture(),folder=new Uri('vscode-remote','ssh-remote+board','/project/design maps');
  h.mkdir(folder);
  const form={name:'pump.Main.PlantUML'};
  const original=await h.create(form,folder),source=h.files.get(original.toString());
  let reads=0;
  h.vscode.workspace.fs.readDirectory=async parent=>{
    assert.equal(parent.toString(),folder.toString());
    reads++;
    return [[form.name,1],['pump.Main-2.PLANTUML',1],['pump.Main-3.PlantUML',2],['pump.Main-5.PlantUML',1]];
  };
  const error=await h.create(form,folder).catch(e=>e);
  assert.ok(error instanceof DiagramConflict && error.canOpen);
  assert.equal(error.uri.toString(),original.toString());
  assert.equal(await error.suggest(h.vscode),'pump.Main-4.PlantUML');
  assert.equal(reads,1);
  assert.equal(h.files.size,1);
  const candidate=await h.create({name:'pump.Main-4.PlantUML'},folder);
  assert.equal(reads,1,'ordinary creation never scans the directory');
  assert.equal(h.files.get(original.toString()),source);
  const retry=await h.create({name:path.basename(candidate.path)},folder).catch(e=>e);
  assert.equal(await retry.suggest(h.vscode),'pump.Main-6.PlantUML','continue numbering, including the colliding file');
  h.vscode.workspace.fs.readDirectory=async()=>{throw Error('directory listing denied');};
  assert.equal(await retry.suggest(h.vscode),undefined);
  assert.ok(retry.canOpen,'opening still available without a directory listing');
});

test('a conflicting UMLet directory permits a renamed canvas but cannot be opened as a file',async()=>{
  const h=fixture();
  h.mkdir(Uri.joinPath(h.base,'canvas.uxf'));
  h.vscode.workspace.fs.readDirectory=async()=>[['canvas.uxf',2]];
  const error=await h.create({template:'umlet',name:'canvas'}).catch(e=>e);
  assert.ok(error instanceof DiagramConflict);
  assert.equal(error.canOpen,false);
  assert.equal(await error.suggest(h.vscode),'canvas-2.uxf');
  assert.equal(h.files.size,0);
});

test('diagram names and templates are validated before any write',async()=>{
  const h=fixture();
  for (const name of ['','..','../plan','a/b.puml','b\\c','model.svg','a.uxf','.puml']) {
    await assert.rejects(h.create({name}));
  }
  await assert.rejects(h.create({template:'unknown'}),/Choose a diagram type/);
  await assert.rejects(h.create({folder:'unavailable'}),/existing, accessible directory/);
  await assert.rejects(create_diagram(h.vscode,undefined,{name:'diagram',template:'class'},en),/Choose a folder/);
  assert.equal(h.files.size,0);
  h.vscode.workspace.applyEdit=async()=>false;
  await assert.rejects(h.create(),/Could not create/);
});

test('racing creations can only write the first selected template',async()=>{
  const h=fixture();
  const [first,second]=await Promise.allSettled([h.create({template:'sequence'}),h.create({template:'class'})]);
  assert.equal(first.status,'fulfilled');
  assert.equal(second.status,'rejected');
  assert.ok(second.reason instanceof DiagramConflict);
  assert.equal(h.files.size,1);
  assert.match(h.files.get(first.value.toString()),/participant/);
});

test('folder strings and native choices retain absolute, relative, UNC and remote locations',async()=>{
  const h=fixture(),windows=Uri.file('D:/app'),remote=new Uri('vscode-remote','ssh-remote+board','/home/zephyr');
  const cases=[
    [h.base,'board docs',Uri.file('/project/board docs')],
    [h.base,'/tmp',Uri.file('/tmp')],
    [windows,'..\\Model Docs',Uri.file('D:/Model Docs')],
    [undefined,'D:\\Model Docs',Uri.file('D:/Model Docs')],
    [undefined,'\\\\board\\share\\Model Docs',new Uri('file','board','/share/Model Docs')],
    [remote,'images',remote.with({path:'/home/zephyr/images'})],
    [remote,'/other',remote.with({path:'/other'})],
    [remote,'vscode-remote://ssh-remote+board/home/a%20b%23c',remote.with({path:'/home/a b#c'})]
  ];
  for (const [index,[base,typed,expected]] of cases.entries()) {
    h.mkdir(expected);
    h.vscode.window.showOpenDialog=async options=>{
      assert.equal(options.canSelectFiles,false);assert.equal(options.canSelectFolders,true);
      assert.equal(options.canSelectMany,false);assert.equal(options.defaultUri.toString(),expected.toString());
      return [expected];
    };
    assert.equal(await browse_folder(h.vscode,base,typed,en),expected);
    const name='new-'+index+'.plantuml';
    const uri=await create_diagram(h.vscode,base,{template:'state-machine',name,folder:folder_text(expected)},en);
    assert.equal(uri.toString(),Uri.joinPath(expected,name).toString());
  }
  assert.equal(folder_text(), '');
  assert.equal(folder_text(cases[4][2]),'//board/share/Model Docs');
  await assert.rejects(create_diagram(h.vscode,undefined,{template:'class',folder:'relative',name:'a'},en),/no workspace/);
});

test('browsing repairs an invalid draft and opening or cancelling never creates a file',async()=>{
  const h=fixture(),folder=Uri.joinPath(h.base,'plans'),file=Uri.joinPath(folder,'file.PUML');
  h.mkdir(folder);
  await browse_folder(h.vscode,h.base,'C:invalid',en);
  assert.equal(h.calls[0][1].defaultUri,h.base);
  assert.equal(await open_existing(h.vscode,h.base,en),undefined);
  h.vscode.window.showOpenDialog=async ({defaultUri,canSelectFiles,canSelectFolders,filters})=>{
    assert.equal(defaultUri.toString(),folder.toString());
    assert.ok(canSelectFiles && !canSelectFolders);
    assert.deepEqual(filters.UML,['puml','plantuml','uxf']);
    return [file];
  };
  assert.equal(await open_existing(h.vscode,h.base,en,'plans'),file);
  assert.equal(h.vscode.window.activeTextEditor.document.uri,file);
  assert.equal(h.files.size,0);
});

test('UMLet opens new and existing canvases in its graphical editor and never creates for an absent provider',async()=>{
  const h=fixture(),create=()=>h.create({template:'umlet',name:'board',preview:true});
  h.vscode.extensions.getExtension=()=>undefined;
  await assert.rejects(create(),/requires UMLet/);assert.equal(h.files.size,0);
  h.vscode.extensions.getExtension=()=>({});
  const uri=await create();
  assert.equal(uri.path,'/project/board.uxf');assert.equal(h.files.get(uri.toString()),'');
  h.vscode.window.showOpenDialog=async()=>[uri];
  assert.equal(await open_existing(h.vscode,h.base,en),uri);
  assert.deepEqual(h.calls,Array(2).fill(['vscode.openWith',uri,'uxfCustoms.umletEditor']));
});

test('an editor failure reports that the already created file is available',async()=>{
  const h=fixture();
  h.vscode.window.showTextDocument=async()=>{throw Error('editor unavailable');};
  await assert.rejects(h.create(),/File created.*editor unavailable/);
  assert.equal(h.files.size,1);
});
