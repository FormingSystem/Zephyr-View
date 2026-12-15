'use strict';
const {object_wrappers}=require('./studio_object_wrappers');

const {randomBytes}=require('node:crypto');
const {pack_model}=require('./media/threadStudio/project_object_transfer');
const {studio_project_flow}=require('./studio_project_flow');
const {studio_project_sources}=require('./studioProjectSourceHost');
const {ProgramDebugControls, launchBesideStudio}=require('./programDebugControls');
const {StudioDebugPause}=require('./studio_debug_pause');
const {StudioObjectRuntime}=require('./studio_object_runtime');
const {object_excerpts}=require('./studio_object_excerpts');
const {image_file}=require('./automatic_debug');
const {readTarget}=require('./target');
const {resolveDirectory}=require('./fileDialogs');
const {supports_source}=require('./sourceDocument');
const {isApplication}=require('./applicationCatalog');
const {uri_key}=require('./sourceHeaderDiscovery');
const {export_source_uml,origin_function}=require('./studioSourceUml');
const {has_cpp_service,cpp_id,clangd_id}=require('./studio_language_service');

function manual_source_column(api,folder,diagramColumn,source) {
  const editors=(api.window?.visibleTextEditors || []).filter(editor=>
    editor.viewColumn && editor.viewColumn!==diagramColumn);
  const exact=editors.find(editor=>editor.document.uri.toString()===source?.toString());
  const local=exact || editors.find(({document})=>['c','cpp'].includes(document.languageId) &&
    api.workspace.getWorkspaceFolder(document.uri)?.uri.toString()===folder.uri.toString());
  return local?.viewColumn;
}

function configured_application(api,folder,target,context) {
  const key=folder.uri.toString(),selection=target.selection;
  const configured=api.workspace.getConfiguration('zephyrWorkbench',folder.uri).get('locations')?.application;
  const value=context.workspaceState.get('buildSetup.app:'+key) || configured ||
    (selection?.folder===key && selection.app) || target.sidebarApplication?.(folder);
  if (typeof value==='string' && value.trim()) return resolveDirectory(folder.uri,value);
}

/** 按工作区区分构建页所选应用。工作区本身也可以是标准 Zephyr 应用。 */
async function selected_application(api,folder,target,context) {
  if (!folder) return;
  const uri=configured_application(api,folder,target,context);
  if (uri) {
    const stat=await api.workspace.fs.stat(uri).catch(()=>undefined);
    return stat?.type & api.FileType.Directory ? uri : undefined;
  }
  const cmake=api.Uri.joinPath(folder.uri,'CMakeLists.txt');
  const bytes=await api.workspace.fs.readFile(cmake).catch(()=>undefined);
  if (bytes && isApplication(Buffer.from(bytes).toString('utf8'))) return folder.uri;
}

function panel_html(api,web,root) {
  const nonce=randomBytes(20).toString('hex');
  const asset=name=>web.asWebviewUri(api.Uri.joinPath(root,'threadStudio',name));
  const scripts=['ui','sourceSyntax','diagramSyntax','classDiagram','call_paths','projectCallTree','sourceRelations','resultList','project_object_transfer',
    'studioToolbar','project_diagram','project_panorama_model','project_panorama_layout','project_call_path','project_call_walk','project_path_comparison','project_path_pins','project_work_links','project_entry_map','project_call_sources','project_call_navigation','flowRoutePalette','project_inline_flow','project_panorama_modules','project_panorama','project_function_graph','project_flow_checks','project_flow','project_concurrency','project_object_wrappers','project_object_trace','source_uml_model','source_uml_view','project_studio'];
  const styles=['toolIcons','sourceRelations','classDiagram','project_flow','project_concurrency','project_panorama','project_object_trace','project_object_wrappers','project_studio','project_diagram','flowRouteColors','project_debug_pause'];
  const lang=api.env.language.startsWith('zh')?'zh-CN':'en';
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${web.cspSource} data:; font-src ${web.cspSource}; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'">
${styles.map(name=>'<link rel="stylesheet" href="'+asset(name+'.css')+'">').join('')}</head>
<body><main id="project-studio"></main>${scripts.map(name=>'<script nonce="'+nonce+'" src="'+asset(name+'.js')+'"></script>').join('')}</body></html>`;
}

/** 一个已选应用的工程源码、流程索引与调试视图共享同一普通编辑器面板。 */
class studio_application_panel {
  constructor(api,{folder,application,target,root,runtime,initial_source,initial_source_explicit,new_design,show_frame,closed}) {
    this.api=api;this.application=application;this.new_design=new_design;this.target=target;this.folder=folder;
    const title=application.toString()===folder.uri.toString()?folder.name:api.workspace.asRelativePath(application,true);
    const panel=this.panel=api.window.createWebviewPanel('zephyrWorkbench.projectStudio',title,
      api.ViewColumn.Active,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[root]});
    const send=async data=>{
      if (this.disposed) return;
      await panel.webview.postMessage(pack_model(data));
      if (data.type==='projectFlow') this.pause?.refresh(true);
      if (data.type==='projectFlow' && data.status==='ready' && this.ready && this.requested_uml && data.revision===this.flow.serial)
        await this.open_source_uml(this.requested_uml.kind,this.requested_uml.origin);
      if (data.type==='projectFlow' && data.status==='ready' && this.ready && this.track_prepared && data.revision===this.flow.serial)
        await this.send_track();
    };
    this.sources=new studio_project_sources(panel,{uri:application},target,undefined,{native:true,folder,application,initial_source,initial_source_explicit});
    this.flow=new studio_project_flow(api,{application,folder,target,sources:this.sources,send,progress:send});
    this.wrappers=new object_wrappers(this.flow,target.context?.workspaceState,send);
    this.flow.acceptWrapperSite=(item,id)=>this.wrappers.accept(item,id);
    this.debug=runtime && new ProgramDebugControls({runtime,target,folder,send,isVisible:()=>panel.visible,
      launch:async(scope,id)=>{
        const active=await selected_application(api,scope,target,target.context);
        const current=configured_application(api,scope,target,target.context) || scope.uri;
        if (target.folder()?.uri.toString()!==scope.uri.toString() || !active ||
            uri_key(active)!==uri_key(application) || uri_key(current)!==uri_key(application)) {
          await send({notice:api.env.language.startsWith('zh')?'请先在构建页重新选择此应用，然后启动调试。':
            'Select this application in Build before starting its debugger.'});
          return false;
        }
        return launchBesideStudio(api,panel,()=>target.launch_profile_id(scope,id));
      },profiles:scope=>target.launch_profile(scope),
      showFrame:(frame,scope,current,session)=>show_frame(frame,scope,this.sources,current,session),
      report:notice=>send({notice})});
    this.objectRuntime=runtime && new StudioObjectRuntime(api,send);
    this.flow.onObjectFocus=selection=>this.objectRuntime?.select(selection);
    this.pause=runtime && new StudioDebugPause(api,runtime,folder,application,send,()=>this.selected_image(),
      frame=>this.objectRuntime.stopped(frame));
    const targetChanged=this.pause && target.onDidRefreshTarget?.(()=>this.pause.refresh(true));
    const messages=panel.webview.onDidReceiveMessage(message=>this.handle(message).catch(error=>send({notice:error.message})));
    const extensions=api.extensions?.onDidChange(()=>this.update_language_service());
    const settings=api.workspace.onDidChangeConfiguration(event=>{
      if (event.affectsConfiguration('C_Cpp.intelliSenseEngine',folder.uri)) this.update_language_service();
    });
    const visible=panel.onDidChangeViewState(()=>{
      if (panel.visible) {this.update_language_service();this.debug?.refresh();this.pause?.refresh(true);}
    });
    panel.onDidDispose(()=>{
      this.disposed=true;messages.dispose();visible.dispose();targetChanged?.dispose();
      extensions?.dispose();settings.dispose();
      this.flow.dispose();this.debug?.dispose();this.pause?.dispose();this.syntax?.dispose();closed();
    });
    panel.webview.html=panel_html(api,panel.webview,root);
  }

  update_language_service(initial=false) {
    if (!this.ready || !this.panel.visible || this.disposed) return;
    const available=has_cpp_service(this.api,this.folder.uri);
    if (!initial && available===this.serviceAvailable) return;
    this.serviceAvailable=available;
    return this.panel.webview.postMessage({type:'projectLanguageService',available});
  }

  async selected_image() {
    const catalog=this.flow.catalog,build=catalog?.macroBuild;
    if (!build || this.flow.serial!==this.flow.revision) return;
    const selected=await this.target.buildDir(this.folder);
    if (!selected || uri_key(selected)!==uri_key(catalog.build)) return;
    if (this.imageCatalog!==catalog) {
      this.imageCatalog=catalog;
      this.image=readTarget(this.folder,build).then(target=>target.generated && !target.invalidRunners &&
        !target.conflictingRunnerMetadata && uri_key(target.app)===uri_key(this.application)?image_file(target):undefined);
    }
    const image=await this.image;
    if (catalog===this.flow.catalog && this.flow.serial===this.flow.revision) return image;
  }

  async handle(message) {
    if (message?.type==='syntaxRequest' && message.channel==='diagram') {
      const {studio_syntax}=require('./studioSyntax');
      this.syntax??=new studio_syntax(this.api,data=>this.panel.webview.postMessage(data));
      return this.syntax.highlight(message);
    }
    if (!this.panel.visible || !message) return;
    const {action,op}=message;
    if (action==='ready') {
      await this.panel.webview.postMessage({type:'openProjectStudio',application:this.panel.title,
        uri:this.application.toString(),trusted:this.api.workspace.isTrusted});
      this.ready=true;
      await this.update_language_service(true);
      if (this.requested_uml) await this.open_source_uml(this.requested_uml.kind,this.requested_uml.origin);
      if (this.track_location) await this.track(this.track_location);
      this.debug?.refresh();this.pause?.refresh(true);return;
    }
    if (action==='projectSource') {
      await this.sources.handle(message);
      if (['enter','pick','browse','openPath'].includes(op)) await this.flow.include_source(this.sources.document?.uri);
      return;
    }
    if (action==='projectFlow' && op==='refresh') return this.flow.refresh(message.includeDependencies);
    if (action==='projectFlow' && op==='analyzeApplication') return this.flow.analyze_application();
    if (action==='projectFlow' && op==='manual') {
      const {revision,id}=message;
      if (this.disposed || !this.api.workspace.isTrusted || revision!==this.flow.revision ||
          revision!==this.flow.serial || !Number.isSafeInteger(id)) return;
      const location=this.flow.locations?.get(id);
      const site=location?.row;
      if (!site || site.shadowed || !['in','out','access','call','unexpanded'].includes(site.direction) ||
          typeof site.operation!=='string' || !/^[A-Za-z_]\w{0,119}$/.test(site.operation)) return;
      if (this.target.folder()?.uri.toString()!==this.folder.uri.toString()) {
        return this.panel.webview.postMessage({notice:this.api.env.language.startsWith('zh')?
          '请先选中本工作区，再查询对应的 Zephyr 手册。':'Select this workspace before looking up its Zephyr API.'});
      }
      const diagramColumn=this.panel.viewColumn;
      const sourceColumn=manual_source_column(this.api,this.folder,diagramColumn,location.file?.uri);
      return this.api.commands.executeCommand('zephyrWorkbench.searchManual',{apiName:site.operation,diagramColumn,sourceColumn});
    }
    if (action==='projectFlow' && op==='objectWrappers') return this.wrappers.handle(message);
    if (action==='projectFlow' && (op==='objectLocation' || op==='objectFocus')) return this.flow.object_location(message);
    if (action==='projectFlow' && op==='objectTraceClear') return this.flow.clear_object_trace();
    if (action==='projectFlow' && op==='objectExcerpts') return object_excerpts(this.flow,message);
    if (action==='projectFlow' && ['renamePreview','renameApply'].includes(op)) return this.flow.rename_object(message);
    if (action==='projectFlow' && ['controlFlow','flowLocation'].includes(op)) return this.flow.control_flow(message);
    if (action==='projectFlow' && (op==='reveal' || op==='definition')) return this.flow.reveal(message);
    if (action==='debug' && this.api.workspace.isTrusted) return this.debug?.handle(message);
    if (action!=='projectStudio') return;
    if (op==='findCppTools' || op==='findClangd') {
      return this.api.commands.executeCommand('workbench.extensions.search','@id:'+(op==='findCppTools'?cpp_id:clangd_id));
    }
    if (op==='exportSourceUml') {
      if (this.exporting_uml) return;
      this.exporting_uml=true;
      let result;
      try {
        const file=await export_source_uml(this.api,this.application,this.flow,message);
        result={ok:true,message:file?this.api.workspace.asRelativePath(file,false):''};
      } catch (error) {result={ok:false,message:error.message};}
      finally {this.exporting_uml=false;}
      if (!this.disposed) await this.panel.webview.postMessage({type:'sourceUmlExportResult',kind:message.kind,...result});
      return;
    }
    if (op==='back' || op==='forward') return this.api.commands.executeCommand(op==='back'?'workbench.action.navigateBack':'workbench.action.navigateForward');
    if (op==='newDesign') return this.new_design();
    if (op==='analysis' || op==='umlModeling') {
      if (this.target.folder()?.uri.toString()!==this.folder.uri.toString()) {
        await this.panel.webview.postMessage({notice:this.api.env.language.startsWith('zh')?'请先选中本工作区。':'Select this workspace first.'});return;
      }
      return this.api.commands.executeCommand(op==='analysis'?'zephyrWorkbench.threads':'zephyrWorkbench.umlModeling',this.folder.uri);
    }
    if (op==='debug' && this.api.workspace.isTrusted) return this.debug?.handle({op:'start'});
    if (op==='separate') {
      this.panel.reveal(this.panel.viewColumn,false);
      await this.api.commands.executeCommand('workbench.action.moveEditorToNewWindow');
      if (this.sources.document) await this.sources.reveal_document(this.sources.document);
    }
  }

  async open_source_uml(kind,origin) {
    if (!this.ready) {this.requested_uml={kind,origin};return;}
    const message={type:'openSourceUml',kind};
    if (origin?.kind==='activity') {
      if (!this.flow.indexed_model || this.flow.serial!==this.flow.revision) {
        this.requested_uml={kind,origin};return;
      }
      message.id=origin_function(this.flow,origin);message.revision=this.flow.revision;
      if (message.id===undefined) {
        this.requested_uml=undefined;
        await this.panel.webview.postMessage({notice:this.api.env.language.startsWith('zh')?'当前源码中无法唯一定位原函数。':'The original function could not be uniquely identified in the current source.'});
        return;
      }
    }
    this.requested_uml=undefined;
    await this.panel.webview.postMessage(message);
  }

  async track(location) {
    this.track_location=location;this.track_prepared=false;
    if (!this.ready) return;
    const uri=this.api.Uri.parse(location.uri);
    await this.flow.include_source(uri);
    if (this.track_location!==location || this.disposed) return;
    this.track_prepared=true;
    if (this.flow.revision!==undefined && this.flow.revision===this.flow.serial) await this.send_track();
  }

  async send_track() {
    const location=this.track_location;
    if (!location) return;
    this.track_location=undefined;this.track_prepared=false;
    await this.panel.webview.postMessage({type:'trackAtLocation',...location});
  }

  async show(editor) {
    this.panel.reveal(this.panel.viewColumn,false);
    if (supports_source(editor?.document)) await this.sources.focus_editor(editor);
  }
}

module.exports={configured_application,selected_application,studio_application_panel};
