'use strict';

const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs/promises');
const {ProgramStudioWindow} = require('./programStudioWindow');
const {randomBytes} = require('node:crypto');
const {pickFile, pickDirectory} = require('./fileDialogs');

const viewType = 'zephyrWorkbench.visualProgram';
const suffix = '.zephyr-program.json';
const zh = () => vscode.env.language.toLowerCase().startsWith('zh');
const say = (chinese, english) => zh() ? chinese : english;
const localFile = uri => uri.scheme === 'file' || uri.scheme === 'vscode-remote';
const commands = vscode.commands;
const {window, workspace, Uri} = vscode;

function decode(text) {
  if (text.length > 2 * 1024 * 1024) throw Error(say('设计文件超过 2 MiB。','The design exceeds 2 MiB.'));
  const graph = JSON.parse(text);
  const stack = [[graph,0]];
  while (stack.length) {
    const [item,depth] = stack.pop();
    if (!item || typeof item !== 'object') continue;
    if (depth > 32) throw Error(say('嵌套层级过深。请打开 JSON 检查设计。','The design is nested too deeply. Open the JSON to inspect it.'));
    for (const child of Object.values(item)) stack.push([child,depth+1]);
  }
  if (graph?.version !== 1 || !Array.isArray(graph.threads) || !Array.isArray(graph.objects)) {
    throw Error(say('无法识别此程序设计格式。可打开 JSON 检查版本和节点。','Unrecognized program format. Open the JSON to inspect the version and nodes.'));
  }
  return graph;
}

async function dirty_source(target) {
  const candidates = workspace.textDocuments.filter(document => document.isDirty && localFile(document.uri));
  const matches = file => path.relative(file,target)==='';
  const direct = candidates.find(document => matches(document.uri.fsPath));
  if (direct) return direct;
  // A separate editor can hold the same file through a workspace junction or symlink.
  for (const document of candidates) {
    const physical = await fs.realpath(document.uri.fsPath).catch(() => undefined);
    if (physical && matches(physical) && document.isDirty) return document;
  }
}

function replaceDocument(document, text) {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(document.positionAt(0),document.positionAt(document.getText().length)),text);
  return workspace.applyEdit(edit);
}

function editorHtml(view, root) {
  const nonce = randomBytes(20).toString('hex');
  const asset = name => view.asWebviewUri(Uri.joinPath(root,'threadStudio',name));
  const scripts = ['model','programModel','ui','flowRoutePalette','programFlow','programAuthoring','programReview','programDiagrams','programCanvas','programTypeEditor','programInspector','sourceSyntax','diagramSyntax','programDesk','programView','programTrace','programPlayback','studioToolbar','classDiagram','call_paths','projectCallTree','sourceRelations','resultList','sourceWorkspace','sourceBuffer','designerSource','sourceTypeForm','projectSymbols','studioProjectSource','programEditor'];
  const styles = ['flowRouteColors','programView','programTypeEditor','programPlayback','programEditor','sourceRelations','classDiagram','studioProjectSource','projectSymbols'];
  return `<!doctype html><html lang="${zh()?'zh-CN':'en'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${view.cspSource} data:; style-src ${view.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'">
${styles.map(s=>'<link rel="stylesheet" href="'+asset(s+'.css')+'">').join('')}
</head><body><header id="commands"></header><div id="feedback" role="status"></div><main id="designer"></main>
${scripts.map(s=>'<script nonce="'+nonce+'" src="'+asset(s+'.js')+'"></script>').join('')}</body></html>`;
}

class VisualProgramEditor {
  constructor(context, target, runtime) {
    this.runtime = runtime;
    this.studioWindow = new ProgramStudioWindow(viewType);
    this.context = context;
    this.target = target;
    this.root = Uri.joinPath(context.extensionUri,'media');
    this.recording = Uri.joinPath(context.extensionUri,'examples','visual-program');
    this.samples = new WeakMap();
    this.sessions = new Map();
    this.application_panels=new Map();
    this.number = 0;
  }

  async open() {
    const folder = this.target.folder()?.uri;
    const key = folder?.toString() || '';
    const previous = this.sessions.get(key);
    if (previous && !previous.isClosed) return this.show(previous.uri);
    if (folder) {
      const {designFile} = require('./visualProgramFiles');
      const project = Uri.joinPath(folder,designFile);
      if ((await workspace.fs.stat(project).catch(() => null))?.type === vscode.FileType.File) return this.show(project);
    }
    return this.create(require('./media/threadStudio/programModel').starter());
  }

  async recorded_example(design, capture) {
    const read = async name => Buffer.from(await workspace.fs.readFile(Uri.joinPath(this.recording,name))).toString('utf8');
    const [graph,log] = await Promise.all([read(design),read(capture)]);
    return this.create(decode(graph), log);
  }

  async new_design() {
    const starter = {label:say('空白程序','Blank program'),description:'main'};
    const flags = {label:say('枚举与位标志','Enums and bit flags'),description:'Status.ready · Status.alarm'};
    const choice = await window.showQuickPick([starter,flags],{title:say('新建设计','New design')});
    if (choice === starter) return this.create(require('./media/threadStudio/programModel').starter());
    if (choice === flags) return this.recorded_example('flags.zephyr-program.json','flags.console.txt');
  }

  async create(graph, log) {
    const {graphText} = require('./visualProgramFiles');
    const folder = this.target.folder()?.uri;
    let uri;
    do {
      const name = 'program-' + (++this.number) + suffix;
      uri = folder ? Uri.joinPath(folder,name) : Uri.file(path.join(require('node:os').homedir(), name));
    } while (await workspace.fs.stat(uri).then(()=>true,()=>false) || workspace.textDocuments.some(d=>d.uri.path===uri.path));
    const document = await workspace.openTextDocument(uri.with({scheme:'untitled'}));
    if (!await replaceDocument(document, graphText(graph))) return;
    if (log) this.samples.set(document,log);
    this.sessions.set(folder?.toString() || '', document);
    return this.show(document.uri);
  }

  show(uri) { return this.studioWindow.show(uri); }

  async openStudio(uri,track,sourceUml,origin) {
    const editor=uri ? window.visibleTextEditors.find(item=>item.document.uri.toString()===uri.toString()) : window.activeTextEditor;
    const uriFolder=uri && workspace.getWorkspaceFolder(uri);
    if (sourceUml && (!uriFolder || !workspace.isTrusted)) throw Error(say('请先打开并信任此应用的工作区。','Open and trust the workspace for this application first.'));
    const folder=uriFolder || this.target.folder();
    const {configured_application,selected_application}=require('./studio_application_target');
    const application=await selected_application(vscode,folder,this.target,this.context);
    if (origin) {
      const {application_origin}=require('./studioSourceUml');
      const selected=application && application_origin(folder.uri,application);
      if (!selected || selected.workspace!==origin.workspace || selected.application!==origin.application)
        throw Error(say('请先选择生成此图的 Zephyr 应用。','Select the Zephyr application that generated this diagram.'));
    }
    if (application) {
      const {contains_uri}=require('./sourceDocument');
      const key=JSON.stringify([folder.uri.toString(),application.toString()]);
      const previous=this.application_panels.get(key);
      const focus=uri || contains_uri(application,editor?.document.uri) ? editor : undefined;
      if (previous) {
        await previous.show(focus);
        if (track) await previous.track(track);
        if (sourceUml) await previous.open_source_uml(sourceUml,origin);
        return;
      }
      // Load analyzers only when the first panel for this application is needed.
      const {studio_application_panel}=require('./studio_application_panel');
      const {register_studio_definitions}=require('./studio_editor_definitions');
      const panel=new studio_application_panel(vscode,{folder,application,target:this.target,root:this.root,
        runtime:this.runtime,initial_source:focus,initial_source_explicit:!!uri,new_design:()=>this.new_design(),show_frame:open_debug_frame,
        closed:()=>{
          this.application_panels.delete(key);
          if (!this.application_panels.size) {
            this.studioDefinitions?.dispose();
            this.studioDefinitions=undefined;
          }
        }});
      this.application_panels.set(key,panel);
      this.studioDefinitions ??=register_studio_definitions(vscode,this.application_panels,
        scope=>configured_application(vscode,scope,this.target,this.context) || scope.uri);
      if (track) await panel.track(track);
      if (sourceUml) await panel.open_source_uml(sourceUml,origin);
      return;
    }
    if (sourceUml) throw Error(say('请先在构建页选择 Zephyr 应用，然后重试。','Select a Zephyr application on the Build page, then retry.'));
    const build=say('选择应用','Select application'),create=say('新建设计','New design');
    const choice=await window.showInformationMessage(say('请先在构建页选择 Zephyr 应用。','Select a Zephyr application in Build.'),build,create);
    if (choice===build) return commands.executeCommand('zephyrWorkbench.show');
    if (choice===create) return this.new_design();
  }

  async open_uml_origin(uri) {
    if (!uri?.scheme || !workspace.isTrusted) return;
    const {application_origin,origin_at}=require('./studioSourceUml');
    const origin=origin_at(await workspace.openTextDocument(uri));
    if (!origin) return;
    const {selected_application}=require('./studio_application_target');
    const folders=(workspace.workspaceFolders || []).filter(f=>path.posix.basename(f.uri.path)===origin.workspace);
    const candidates=[];
    for (const folder of folders) {
      const app=await selected_application(vscode,folder,this.target,this.context);
      if (app && application_origin(folder.uri,app).application===origin.application) candidates.push(folder);
    }
    if (candidates.length!==1) return window.showWarningMessage(say('请打开并选中生成此图的 Zephyr 应用。','Open and select the Zephyr application that generated this diagram.'));
    return this.openStudio(candidates[0].uri,undefined,origin.kind,origin);
  }

  edit_text_beside(document, graphColumn) {
    const uri = document.uri.toString();
    const existing = window.tabGroups.all.find(group => group.viewColumn !== graphColumn && group.tabs.some(tab =>
      tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri));
    if (existing) {
      return window.showTextDocument(document,{viewColumn:existing.viewColumn,preserveFocus:false,preview:false});
    }
    return commands.executeCommand('vscode.openWith',document.uri,'default',{
      viewColumn:vscode.ViewColumn.Beside, preserveFocus:false, preview:false
    });
  }

  async pick() {
    const uri = await pickFile({title:say('打开可视化程序设计','Open a visual program'),defaultUri:this.target.folder()?.uri,
      filters:{'Zephyr program':['zephyr-program.json','json']}});
    if (uri) await this.show(uri);
  }

  resolveCustomTextEditor(document, panel) {
    const {ProgramDebugControls, launchBesideStudio} = require('./programDebugControls');
    const {studio_project_sources} = require('./studioProjectSourceHost');
    const {studio_designer_source} = require('./studioDesignerSource');
    const {studio_program_symbols} = require('./studioProgramSymbols');
    const {studio_syntax} = require('./studioSyntax');
    const {studio_source_sessions} = require('./studioSourceSessions');
    const {FirmwareLog} = require('./firmwareLog');
    const {designFile, graphText} = require('./visualProgramFiles');
    this.sourceSessions ??= new studio_source_sessions();
    const web = panel.webview;
    web.options = {enableScripts:true, localResourceRoots:[this.root]};
    let disposed = false;
    const send = data => disposed ? Promise.resolve(false) : web.postMessage(data);
    const notice = message => send({notice:message});
    const syntax = new studio_syntax(vscode,send);
    const follower = new FirmwareLog((text,options)=>send({type:'follow',text,options}),
      error=>{void send({type:'stopped'});void notice(errorMessage(error));});
    const update = force => {
      try { return send({type:'document',version:document.version,graph:decode(document.getText()),force,
        trusted:workspace.isTrusted,attached:localFile(document.uri) && path.basename(document.uri.fsPath) === designFile}); }
      catch (err) { return send({type:'invalid',message:err.message,version:document.version}); }
    };
    const folder = workspace.getWorkspaceFolder(document.uri.scheme==='untitled' ? Uri.file(document.uri.fsPath) : document.uri);
    const project_sources = new studio_project_sources(panel,document,this.target,this.sourceSessions);
    const designer_source=new studio_designer_source(vscode,panel,document,send,()=>decode(document.getText()));
    const symbols=new studio_program_symbols(vscode,{catalog:project_sources.catalog,panel,
      show:(doc,line)=>designer_source.show(doc,line)});
    const debug = this.runtime && new ProgramDebugControls({runtime:this.runtime,target:this.target,folder,
      launch:(scope,id)=>launchBesideStudio(vscode,panel,()=>this.target.launch_profile_id(scope,id)),
      profiles:scope=>this.target.launch_profile(scope),
      showFrame:(frame,scope,current,session)=>open_debug_frame(frame,scope,project_sources,current,session),
      report:notice,isVisible:() => panel.visible,send:data => { if (panel.visible) void send(data); }});
    const visibility = panel.onDidChangeViewState(() => { if (panel.visible) debug?.refresh(); });
    let queue = Promise.resolve();
    const handle = async m => {
      if (disposed || !m) return;
      if (m.type==='programSymbols') return symbols.handle(m);
      if (typeof m.action!=='string') return;
      if (m.action === 'ready') {
        await update(true);
        await project_sources.ready(m.presentation);
        debug?.refresh();
        const text = this.samples.get(document);
        if (text) {this.samples.delete(document); await send({type:'trace',text,autoplay:true});}
        return;
      }
      if (m.action === 'stopFollow') {follower.stop();return send({type:'stopped'});}
      if (m.action === 'edit') {
        if (m.version !== document.version) return update(true);
        // Reject queued canvas edits while the text editor holds an incomplete document.
        try { decode(document.getText()); } catch { return update(true); }
        const text = graphText(m.graph);
        decode(text);
        if (text === document.getText() || !await replaceDocument(document,text)) return update(true);
        return;
      }
      if (m.action === 'text' && panel.visible) return this.edit_text_beside(document,panel.viewColumn);
      if (m.action==='umlModeling' && panel.visible) return commands.executeCommand('zephyrWorkbench.umlModeling',folder?.uri);
      if (m.action==='projectSource') return project_sources.handle(m);
      if (m.action==='designerSource') return designer_source.handle(m);
      if (m.action==='analysis' && panel.visible) return commands.executeCommand('zephyrWorkbench.threads');
      if (m.action==='debug' && panel.visible && workspace.isTrusted) {
        if (!folder) return notice(say('请在应用的工作区中打开设计以开始调试。','Open the design in its application workspace to start debugging.'));
        return debug?.handle(m);
      }
      if (m.action==='window' && panel.visible) return this.studioWindow.open(document.uri.toString(),() => this.show(document.uri));
      if (!panel.active) return;
      if (m.action === 'liveSource') return commands.executeCommand('zephyrWorkbench.liveSource');
      if (m.action === 'save') return commands.executeCommand('workbench.action.files.save');
      if (m.action === 'copy') return commands.executeCommand('workbench.action.files.saveAs');
      if (m.action === 'open') return this.pick();
      if (m.action === 'new') return this.new_design();
      if (m.action === 'demo') return this.recorded_example('graph.json','console.txt');
      if (!workspace.isTrusted) return;
      if (m.action === 'trace' || m.action === 'follow') return this.readTrace(send,follower,m.action==='follow',()=>!disposed);
      if (m.version !== document.version) return update(true);
      if (['source','editProjectSource','breakpoint'].includes(m.action)) return this.open_source(document,m,project_sources);
      if (m.action === 'export') return this.export(document,notice);
      if (m.action === 'apply') return this.apply(document,notice);
    };
    let reviewing = false;
    const listener = web.onDidReceiveMessage(message => {
      if (message?.type==='syntaxRequest') return syntax.highlight(message);
      const dispatch = async () => {
        if (message?.action !== 'apply') return handle(message);
        if (reviewing) return;
        reviewing = true;
        try { await handle(message); }
        finally { reviewing = false; }
      };
      const result = queue.then(dispatch).catch(async error => {
        if (message?.action === 'edit') await update(true);
        await notice(errorMessage(error));
      });
      // Keep document edits ordered while file pickers and diff reviews are open.
      if (message?.action === 'edit' || message?.action === 'ready') queue = result;
    });
    const changes = workspace.onDidChangeTextDocument(e=>{ if (e.document===document && e.contentChanges.length) void update(false); });
    panel.onDidDispose(()=>{disposed=true;syntax.dispose();symbols.dispose();designer_source.dispose();follower.stop();debug?.dispose();visibility.dispose();changes.dispose();listener.dispose();});
    this.sessions.set(this.target.folder()?.uri.toString() || '',document);
    web.html = editorHtml(web,this.root);
  }

  async open_source(design, request, project_sources) {
    const {designFile, step_source_line} = require('./visualProgramFiles');
    if (!localFile(design.uri) || path.basename(design.uri.fsPath)!==designFile) return;
    const names = ['src/main.c','src/user_hooks.c','prj.conf','CMakeLists.txt'];
    if (!names.includes(request.file)) return;
    const uri = Uri.joinPath(design.uri,'..',request.file);
    const document = await workspace.openTextDocument(uri);
    if (request.version!==design.version) return;
    const step = request.step || request.owner;
    const line = request.file==='src/main.c' ?
      step_source_line(decode(design.getText()),document.getText(),step,request.protocol ?? 2) : undefined;
    const range = line ? document.lineAt(line-1).range : undefined;
    if (request.action==='breakpoint') {
      if (!range || document.isDirty) {
        throw Error(say('请先保存并核对生成的源码，再在此步骤切换断点。','Save and verify the generated source before toggling a breakpoint on this step.'));
      }
      return toggle_breakpoint(uri,range);
    }
    if (request.action==='editProjectSource') {
      await project_sources.reveal_document(document,line,true);
    } else {
      await window.showTextDocument(document,{viewColumn:vscode.ViewColumn.Beside,preview:false,selection:range});
    }
    if (request.file==='src/main.c' && step && !line) {
      void window.showInformationMessage(say('工程源码与图中预览不同，已打开实际文件。请审查源码更新后再按步骤定位。',
        'Project source differs from the preview. Review the source changes to enable step navigation.'));
    }
  }

  async export(document, notice) {
    const {exportProgram, designFile} = require('./visualProgramFiles');
    const graph = decode(document.getText());
    const parent = await pickDirectory({title:say('选择新应用的父目录','Choose the parent folder for the new application'),defaultUri:this.target.folder()?.uri});
    if (!parent) return;
    const root = await exportProgram(parent.fsPath,graph);
    await notice(say('已生成应用 · ','Application created · ')+root);
    const open = say('在新窗口打开工程','Open project in new window');
    const edit = say('编辑导出的设计','Edit the exported design');
    const choice = await window.showInformationMessage(say('可视化工程已导出。','Visual application exported.'),edit,open);
    if (choice === edit) await this.show(Uri.file(path.join(root,designFile)));
    if (choice === open) await commands.executeCommand('vscode.openFolder',Uri.file(root),true);
  }

  async apply(document, notice) {
    if (!localFile(document.uri)) return;
    const {preview_program, inspectProgram, updateProgram} = require('./visualProgramFiles');
    const graph = decode(document.getText()), version = document.version;
    const proposal = await preview_program(document.uri.fsPath,graph);
    const find_edits = () => dirty_source(proposal.target);
    const dirty = await find_edits();
    if (!dirty && !proposal.changed) {
      await notice(say('生成的源码已与设计一致。','Generated source already matches this design.'));
      return;
    }
    const {program_source_preview} = require('./program_source_preview');
    this.previews ??= new program_source_preview(this.context);
    const review = await this.previews.show(dirty?.getText() ?? proposal.original,proposal.next,
      say('src/main.c · 当前源码 ↔ 设计生成','src/main.c · Current source ↔ Generated design'));
    const return_to_design = async () => {
      await review.close();
      if (!document.isClosed) await this.show(document.uri);
    };
    const stale = async () => {
      await return_to_design();
      void window.showWarningMessage(say('设计或源码已经改变，请重新审查差异。','The design or source has changed. Review a fresh diff.'));
    };
    const back = say('返回设计','Back to design');
    if (dirty || proposal.edited) {
      const message = say('当前源码包含手工修改。可对照差异，或返回设计导出新副本。',
        'The current source has local edits. Review the diff, or return to the design to export a copy.');
      if (await window.showWarningMessage(message,back)===back) await return_to_design();
      return;
    }
    const apply = say('应用已审查的修改','Apply reviewed changes');
    const prompt = say('应用差异将保存设计并更新 src/main.c。','Applying this diff saves the design and updates src/main.c.');
    const choice = await window.showInformationMessage(prompt,apply,back);
    if (choice===back) return return_to_design();
    if (choice!==apply) return;
    const outdated = async () => Boolean(await find_edits()) || document.isClosed || document.version!==version;
    if (await outdated()) return stale();
    try {
      const current = await inspectProgram(document.uri.fsPath,graph);
      if (current.original!==proposal.original) throw Object.assign(Error(),{code:'SOURCE_EDITED'});
      if (await outdated()) return stale();
      if (!await document.save()) return;
      if (await outdated()) return stale();
      await updateProgram(document.uri.fsPath,graph,proposal);
    } catch (error) {
      if (error.code === 'SOURCE_EDITED') return stale();
      throw error;
    }
    await return_to_design();
    await notice(say('已更新 src/main.c，可重新构建。','Updated src/main.c. Rebuild to run the changes.'));
  }

  async readTrace(send,follower,follow,active) {
    const file = await pickFile({title:follow ? say('跟踪正在写入的固件日志','Follow a live firmware log') : say('打开固件运行日志','Open a firmware trace log'),defaultUri:this.target.folder()?.uri,
      filters:{'Trace log':['log','txt','trace'],'All files':['*']}});
    if (!file || !active()) return;
    if (follow && localFile(file)) return follower.start(file.fsPath);
    follower.stop();
    await send({type:'stopped'});
    const stat = await workspace.fs.stat(file);
    if (stat.size > 4 * 1024 * 1024) throw Error(say('请选择 4 MiB 以内的采集片段。','Choose a trace segment up to 4 MiB.'));
    const bytes = Buffer.from(await workspace.fs.readFile(file));
    const {encoding} = require('./firmwareLog');
    return send({type:'trace',name:path.basename(file.fsPath),text:bytes.toString(encoding(bytes))});
  }
}

async function open_debug_frame(frame,folder,project_sources,current,session) {
  if (!Number.isSafeInteger(frame.line) || frame.line<1) return;
  const uri = frame.sourceReference>0 ?
    vscode.debug.asDebugSourceUri({name:frame.sourceName,path:frame.path,sourceReference:frame.sourceReference},session) :
    folder.uri.scheme==='file' ? Uri.file(path.resolve(folder.uri.fsPath,frame.path)) :
      folder.uri.with({path:path.posix.resolve(folder.uri.path,frame.path)});
  const ticket=project_sources.request;
  const doc = await workspace.openTextDocument(uri);
  if (!current() || ticket!==project_sources.request || project_sources.disposed) return;
  if (await project_sources.reveal_document(doc,frame.line)) return;
  const range = doc.lineAt(Math.min(frame.line,doc.lineCount)-1).range;
  return window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.Beside,selection:range,preview:true});
}

function toggle_breakpoint(uri,range) {
  const existing = vscode.debug.breakpoints.filter(bp => bp instanceof vscode.SourceBreakpoint &&
    bp.location.uri.toString()===uri.toString() && bp.location.range.start.line===range.start.line);
  if (existing.length) return vscode.debug.removeBreakpoints(existing);
  return vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(uri,range.start))]);
}

function errorMessage(error) {
  if (error.code === 'SOURCE_EDITED') return say('设计或生成源码已被修改。请先保存手工编辑，再导出新副本比较。','The design or source changed. Save your edits and export a fresh copy to compare.');
  if (error.code === 'NOT_GENERATED_PROJECT' || error.code === 'ENOENT') return say('找不到本设计生成的源码。请先导出新应用。','Generated source was not found for this design. Export a new application first.');
  if (error.code === 'EEXIST') return say('目标已存在或正被更新。请另选目录或稍后重试。','The destination exists or an update is in progress. Choose another directory or retry.');
  return error.message;
}

function registerVisualProgram(context, target, runtime) {
  const editor = new VisualProgramEditor(context,target,runtime);
  context.subscriptions.push({dispose:()=>editor.studioDefinitions?.dispose()},
    workspace.onDidCloseTextDocument(document=>editor.studioWindow.forget(document.uri)),
    window.registerCustomEditorProvider(viewType,editor,{webviewOptions:{retainContextWhenHidden:true}}),
    commands.registerCommand('zephyrWorkbench.visualProgram',()=>editor.open()),
    commands.registerCommand('zephyrWorkbench.openProgrammingStudio',(uri,view)=>editor.openStudio(uri,undefined,
      ['activity','communication'].includes(view?.sourceUml)?view.sourceUml:undefined)),
    commands.registerCommand('zephyrWorkbench.openSourceUmlOrigin',uri=>editor.open_uml_origin(uri)),
    vscode.languages.registerCodeLensProvider({pattern:'**/*.{puml,plantuml,PUML,PLANTUML}'},{
      provideCodeLenses(doc) {
        if (!workspace.isTrusted) return [];
        const origin=require('./studioSourceUml').origin_at(doc);
        if (!origin) return [];
        const title=origin.kind==='activity'?say('返回函数活动图','Return to function activity'):say('返回应用通信图','Return to application communication');
        return [new vscode.CodeLens(doc.lineAt(0).range,{title,command:'zephyrWorkbench.openSourceUmlOrigin',arguments:[doc.uri]})];
      }
    }),
    commands.registerCommand('zephyrWorkbench.trackObject',()=>{
      const current=window.activeTextEditor;
      if (!current || !['c','cpp'].includes(current.document.languageId)) return;
      const at=current.document.getWordRangeAtPosition(current.selection.active)?.start || current.selection.active;
      return editor.openStudio(current.document.uri,{uri:current.document.uri.toString(),line:at.line+1,column:at.character});
    }),
    commands.registerCommand('zephyrWorkbench.openVisualFile',()=>editor.pick()));
}

module.exports = {registerVisualProgram, viewType};
