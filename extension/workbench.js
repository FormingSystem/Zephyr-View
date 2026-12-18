'use strict';

const vscode = require('vscode');
const {randomBytes} = require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const modules=require('./modules');
const environmentConfig=require('./environment');
const {environmentRows}=require('./environmentValues');
const {registrationScopes, candidates:registrationCandidates} = require('./environmentRegistration');
const {createManifestResolver}=require('./effectiveManifest');
const {clearToolchainDiscovery}=require('./toolchainDiscoveryCache');
const studio=require('./studio');
const {ThreadStudioHost} = require('./threadStudioHost');
const {appearance_settings} = require('./appearance_settings');
const {readDevicetreeCatalog}=require('./devicetreeCatalog');
const setup = require('./buildSetup');
const {FlashTasks} = require('./flashTasks');
const {ProbeSupport, probeProfiles, runnerProfile} = require('./probeSupport');
const {previewPlan} = require('./buildVariables');
const {pickDirectory,inputDirectory}=require('./fileDialogs');
const {path: displayPath} = require('./media/pathDisplay');
const {ConfigurationWindow} = require('./configurationWindow');
const {WorkbenchEditors} = require('./workbenchEditors');
const {workbenchScriptTags} = require('./workbenchScripts');
const {describeFiles, acknowledgeFileReset, prepareFileConfigure} = require('./configurationFiles');
const {choose_configuration_files, apply_file_readiness} = require('./configurationFilePicker');
const {inspectWorkspace, buildFiles, applySdkHostTools} = require('./workspace');
const {readHostPaths,invalidateHostPaths} = require('./windowsHostPaths');
const {hostState} = require('./hostProvision');
const {targetChoiceReply} = require('./targetChoiceReply');
const {debugRunner, hasCurrentBuild, lastBuildFailure, taskScope} = require('./target');
const {configurationResetScope, clearConfiguration} = require('./buildConfigurationReset');
const {create_ide_sidebar} = require('./ideSidebar');
const {create_ide_context, target_read_error} = require('./ideContext');
const {create_ide_commands} = require('./ideCommands');
const {kconfig_command} = require('./sysbuild');
const {Uri, l10n} = vscode;
const running = new Set();
const configureLogs = new Map();
const sections = {build:'Build',workspace:'Workspace',configuration:'Project configuration',modules:'Modules',threads:'Concurrency analysis'};
const pageLinks = new Set([
  'manageTrust', 'showTerminal', 'devicetreeFile', 'viewConfigurationInput',
  'file', 'manifest', 'westConfig', 'openDiscoveryFile', 'componentSource'
]);
function documentHtml(view, base, title) {
  const nonce = randomBytes(20).toString('hex');
  const asset = name => view.asWebviewUri(Uri.joinPath(base, name));
  const shared='design/';
  const chinese=vscode.env.language.startsWith('zh');
  let template=fs.readFileSync(Uri.joinPath(base,shared,'index.html').fsPath,'utf8');
  // The design template is Chinese. Localize it before first paint, including
  // controls that the native scripts replace after the page has loaded.
  if (!chinese) template=template
    .replaceAll('运行和调试侧栏','Run and Debug sidebar')
    .replace('运行和调试','Run and Debug')
    .replaceAll('工作台外观','Workbench appearance')
    .replace('aria-label="工作台"','aria-label="Workbench"')
    .replace('aria-label="关闭"','aria-label="Close"')
    .replace('本地工作区','Local workspace');
  const policy=`default-src 'none'; img-src ${view.cspSource}; style-src ${view.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src https://api.github.com https://gitee.com`;
  const startup = chinese ? '正在打开工作台… 若长时间没有响应，请再次点击侧栏中的入口。' :
    'Opening the workbench… If it does not respond, select the page again in the sidebar.';
  const bundled = typeof ZEPHYR_BUNDLED !== 'undefined' && ZEPHYR_BUNDLED;
  return template.replace('lang="zh-CN"', `lang="${chinese?'zh-CN':'en'}" data-path-platform="${process.platform}"`).replace('<title>',`<meta http-equiv="Content-Security-Policy" content="${policy}"><title>`)
    .replace('href="marketplace-icon.png"',`href="${asset('marketplace-icon.png')}"`)
    .replace('href="appearance.css"',`href="${asset(shared+'appearance.css')}"`)
    .replace('href="workbench.css"',`href="${asset(shared+'workbench.css')}"`)
    .replace('href="module-lists.css"',`href="${asset(shared+'module-lists.css')}"`)
    .replace('href="build-panel.css"',`href="${asset(shared+'build-panel.css')}"`)
    .replace('href="configuration-map-navigation.css"',`href="${asset(shared+'configuration-map-navigation.css')}"`)
    .replace('href="configuration-workspace.css"',`href="${asset(shared+'configuration-workspace.css')}"`)
    
    .replace('<body>',`<link rel="stylesheet" href="${asset('workbench.css')}"><link rel="stylesheet" href="${asset('threadStudio/studio.css')}"><body>`)
    .replace(/<title>[^<]*<\/title>/,'<title>'+title+'</title>')
    .replace('交互设计稿 · 示例数据',title)
    .replace('<main id="main">', `<main id="main"><p class="workbench-loading" role="status">${startup}</p>`)
    .replace(/<script src=[\s\S]+?<\/body>/,workbenchScriptTags(asset, nonce, bundled)+'</body>');
}

async function devicetreeReferences(context, s) {
  const tree = hasCurrentBuild(s) && s.target.devicetree;
  if (tree?.sourcesKnown) {
    return {boardSource: 'configured', boardFile: tree.base.fsPath,
      overlays: tree.overlays.map(file => file.fsPath), generatedFile: tree.merged?.fsPath};
  }
  if (!s.folder || !s.setup.board) return {detectionStatus: 'selectBoard'};
  if (!vscode.workspace.isTrusted) return {detectionStatus: 'unavailable'};
  const detected = await require('./boardCatalog').detectBoardDts(s, setup.taskEnvironment(context, s), undefined, true);
  return {...detected, generatedFile: tree?.merged?.fsPath};
}

async function openDiscoveryIssue(filename) {
  let location = filename;
  for (;;) {
    try {
      const file = await fs.promises.stat(location);
      const command = file.isFile() ? 'vscode.open' : 'revealFileInOS';
      return vscode.commands.executeCommand(command, Uri.file(location));
    } catch (error) {
      if (!['ENOENT','ENOTDIR'].includes(error.code)) throw error;
      const parent = path.dirname(location);
      if (parent === location) return;
      location = parent;
    }
  }
}

function result_view(context) {
  const resultFiles = new Map();
  const resultChanges=new vscode.EventEmitter();
  context.subscriptions.push(resultChanges,vscode.workspace.registerTextDocumentContentProvider('zephyr-build-result',{
    onDidChange:resultChanges.event,
    provideTextDocumentContent:async uri=>{
      const file=resultFiles.get(uri.toString());
      return file?Buffer.from(await vscode.workspace.fs.readFile(file)).toString('utf8'):'';
    }
  }));
  function openBuildReference(file) {
    const result = file.with({scheme:'zephyr-build-result', query:file.scheme});
    resultFiles.set(result.toString(), file);
    resultChanges.fire(result);
    return vscode.commands.executeCommand('vscode.open', result);
  }
  return openBuildReference;
}

// Each editor owns its page, webview, generation and draft checkpoint.
function create_workbench_editor(context, provider, services, viewType = 'zephyrWorkbench.home') {
  const {ide, storedMethod, build_method, openBuildReference, threadHost, openPage} = services;
  let configurationTitle = false;
  const flash = new FlashTasks(context,running);
  let flashScope;
  const title = context.extension.packageJSON.displayName;
  const base = Uri.joinPath(context.extensionUri, 'media');
  const appearance = new appearance_settings(vscode.workspace, vscode.ConfigurationTarget.Global);
  const send_appearance = () => panel?.webview.postMessage({appearanceSettings: appearance.read()});
  const {discovery, manifests} = services;
  const probes = new ProbeSupport(context, update => {
    if (page === 'workspace' && update.folder === provider.folder()?.uri.fsPath) {
      return panel?.webview.postMessage({probeList: update});
    }
  });
  function resetDiscovery(folder) {
    invalidateHostPaths();
    probes.reset();
    manifests.clear();
    discovery.reset(folder);
    modules.clearStatusCache();
    clearToolchainDiscovery();
  }
  const studioFiles=new Map();
  const studio_scope = s => JSON.stringify([s?.folder?.uri.fsPath, s?.setup?.app, s?.setup?.board, s?.build?.fsPath]);
  function openedInputs(s){
    const scope=studio_scope(s);
    if(!studioFiles.has(scope))studioFiles.set(scope,new Map());
    return studioFiles.get(scope);
  }
  let panel, ready = false, page = 'build', snapshot, displayed, generation = 0;
  let requestedInspector, returnColumn;
  let requestedProbes;
  const configurationWindow = new ConfigurationWindow();
  const execute = (...args) => vscode.commands.executeCommand(...args);
  const activateConfigurationWindow = () => panel && configurationWindow.activate(panel,vscode.window.tabGroups,execute);
  const method = s => build_method(s.folder, Boolean(s.manifest.root));
  async function prepare_target(with_files, current, progress) {
    const paths = vscode.workspace.isTrusted && provider.folder() ? await readHostPaths() : {};
    if (!current()) return;
    const s = await inspectWorkspace(provider,context,discovery,paths);
    if (!current()) return;
    Object.assign(s,environmentConfig.resolve(context,s));
    if (s.folder) {
      progress?.('manifest');
      const west = vscode.workspace.isTrusted ? s.tools.west : undefined;
      s.manifest = await manifests.resolve(s.manifest, west, setup.taskEnvironment(context,s));
    }
    if (!current()) return;
    progress?.('tools');
    await discovery.apply(context,s);
    if (!current()) return;
    await applySdkHostTools(s);
    if (!current()) return;
    progress?.('plan');
    s.setup = await setup.describe(context,s,method(s));
    if (!current()) return;
    s.lastFailure=await lastBuildFailure(context,s);
    setup.applyLastConfigureResult(s.setup,s.lastFailure);
    if (!current()) return;
    // The shared sidebar also needs the board source on non-build pages.
    progress?.('board');
    s.devicetree = await devicetreeReferences(context, s);
    if (!current()) return;
    if (s.folder && vscode.workspace.isTrusted && with_files) {
      progress?.('files');
      s.configurationFiles = await describeFiles(context, s, setup.taskEnvironment(context, s));
      apply_file_readiness(s.setup,s.configurationFiles);
    }
    return current() ? s : undefined;
  }

  let requestedReadiness, boardPickerFolder;
  async function refresh() {
    if (!panel?.visible || !ready) return;
    const version = ++generation;
    const current = () => version === generation && panel?.visible;
    // Workspace, task and settings notifications can arrive together. Let
    // the newest request win before doing any I/O. Sidebar tasks bypass this.
    await new Promise(resolve=>setImmediate(resolve));
    if (!current()) return;
    // Never flash a busy banner on a warm refresh. Once the wait is visible
    // report only the stage actually in flight, not an estimated percentage.
    let stage='target', visible=false;
    const progress=next=>{
      stage=next;
      if (visible && current()) void panel.webview.postMessage({targetProgress:stage,destination:page,version});
    };
    const timer=setTimeout(()=>{visible=true;progress(stage);},250);
    try {
      await refreshVisible(version,current,progress);
    } catch (error) {
      if (!current()) return;
      if (snapshot) void panel.webview.postMessage({targetLoadFailed:true,destination:page,version});
      throw target_read_error(vscode,error);
    } finally {
      clearTimeout(timer);
    }
  }

  // The build inputs are settled. File existence, optional runner metadata
  // and compiler discovery all read the same target independently. Publish
  // just one snapshot so the form never mixes different target revisions.
  async function readBuildPage(s,current,progress) {
    s.flashLoaded=flashScope===studio_scope(s);
    let findingCompiler=Boolean(s.folder && vscode.workspace.isTrusted);
    async function compilers() {
      if (!findingCompiler) return;
      try { return await environmentConfig.compiler_choices(context,s); }
      finally { findingCompiler=false; }
    }
    const contents=Promise.all([
      buildFiles(s),
      s.flashLoaded ? flash.describe(s) : undefined,
      s.folder ? setup.variables(context,s,method(s)) : undefined
    ]).then(rows=>{
      if (findingCompiler && current()) progress('compiler');
      return rows;
    });
    const [rows,choices]=await Promise.all([contents,compilers()]);
    [s.files,s.flash,s.buildVariables]=rows;
    return choices;
  }

  async function refreshVisible(version,current,progress) {
    const s = await prepare_target(['build','configuration'].includes(page),current,progress);
    if (!s || !current()) return;
    progress('contents');
    s.files=[];
    s.flashLoaded=false;
    const compilerChoices=page==='build' ? await readBuildPage(s,current,progress) : undefined;
    if (!current()) return;
    if(page==='configuration'&&s.folder)s.inputs=await studio.inputs(s,[...openedInputs(s).values()]);
    if (!current()) return;
    let symbols, selectedModules, graphProjects;
    if (s.inputs) {
      const env = setup.taskEnvironment(context,s);
      [symbols, s.devicetree.catalog] = await Promise.all([studio.symbols(s, env), readDevicetreeCatalog(s, env)]);
      if (!current()) return;
      const record = modules.selectedState(context,s,method(s));
      selectedModules = record.selected;
      graphProjects = modules.entries(s,record);
    }
    const moduleBuild = page==='modules' && s.folder ? await modules.moduleBuildRecord(s) : undefined;
    if (!current()) return;
    const moduleRows = moduleBuild ? await modules.rows(context,s,method(s),moduleBuild.modules) : undefined;
    if (!current()) return;
    if (moduleBuild?.file) s.files=[Uri.file(moduleBuild.file)];
    const variants=page==='workspace'?await environmentConfig.variants(s):[];
    if (!current()) return;
    const host=page==='workspace' && vscode.workspace.isTrusted && s.folder ?
      await hostState(s):{};
    if (!current()) return;
    const show_toolchain = page === 'workspace' || page === 'build';
    const variables = show_toolchain ? environmentRows(s,s.folder ? setup.taskEnvironment(context,s) : s.environment) : [];
    snapshot = s;
    services.showSelection(editor,s,method(s));
    s.compilerChoices = compilerChoices;
    const transfer = page === 'configuration' && configurationWindow.forTarget(panel,studio_scope(s));
    const currentSystem = s.setup.cacheStatus === 'current' ? s.target?.system : undefined;
    s.discoveryIssues = [...(s.manifest.diagnostics || []), ...(s.locations?.diagnostics || [])];
    const probeRequest = page === 'workspace' ? requestedProbes : undefined;
    const threadScope = page === 'threads' ? studio_scope(s) : undefined;
    const threadState = services.threadState(editor, s, threadScope);
    const readinessRequest = page === 'build' ? requestedReadiness : undefined;
    const pickBoard = page === 'build' && Boolean(boardPickerFolder) && boardPickerFolder === s.folder?.uri.toString();
    const owner = panel, destination = page;
    const contents = {page,readinessRequest,pickBoard,threadScope,threadState,studioDetached:configurationWindow.detached,studioPresentation:configurationWindow.presentation,studioRestore:transfer?.state,inspector:requestedInspector,version,language:vscode.env.language,method:method(s),
      folder:s.folder?.uri.fsPath, app:s.setup.app, board:s.setup.board, projectBoard:s.setup.projectBoard, build:s.build?.fsPath,
      system:s.setup.system,defaultImage:currentSystem?.main?.name,images:currentSystem?.domains?.map(image=>image.name),
      plan:previewPlan(s.setup.plan), parallelism:s.setup.parallelism, argsText:s.setup.argsText,error:s.setup.error, conflict:s.setup.conflict, canConfigure:s.setup.canConfigure, canBuild:s.setup.canBuild,
      kconfigFile:page==='configuration' ? kconfig_command(s,method(s),'menuconfig')?.file : undefined,
      buildVariables:s.buildVariables,devicetree:s.devicetree,configurationFiles:s.configurationFiles,
      launch:page === 'build' && s.folder ? provider.launch_profile(s.folder) : undefined,
      readiness:s.setup.readiness,missingModules:s.setup.missingModules||[],lastFailure:s.lastFailure,
      busy:running.has(s.build?.toString()),flash:s.flash,flashLoaded:s.flashLoaded,
      clearScope:page === 'build' && vscode.workspace.isTrusted ? configurationResetScope(s) : undefined,
      hostPrograms:environmentConfig.programs,...host,
      toolOrigins:s.toolOrigins, invalidTools:s.invalidTools,
      invalidToolPaths:Object.fromEntries((s.invalidTools||[]).map(name=>[name,s.saved?.[name]])),
      sdkTools:s.sdkTools, pythonMinimum:s.pythonMinimum, pythonVersion:s.pythonVersion, pythonChoices:s.pythonChoices,
      probeProfiles:page === 'workspace' ? probeProfiles() : undefined, openProbes:probeRequest,
      detected:s.locations && {groups:s.locations.groups,origins:s.locations.origins,conflicts:s.locations.conflicts,hidden:s.locations.hidden},
      discoveryIssues:s.discoveryIssues,
      runner:debugRunner(s), configured:Boolean(s.target?.cacheFile) && s.setup.cacheStatus !== 'conflict', tools:s.tools, environmentRows:variables,
      compilerChoices, extraRoots:require('./boardRoots').board_roots(s.saved.BOARD_ROOT),
      environmentRegistration:registrationScopes().length > 0 && registrationCandidates(variables).length > 0,
      environmentCacheStatus:s.setup.cacheStatus,overrides:Object.keys(s.saved),inputs:s.inputs||[],symbols,selectedModules,includedInputs:s.setup.includedFragments||[],
      root:s.manifest.root?.fsPath, manifest:s.manifest.uri?.fsPath, invalid:s.manifest.invalid, manifestScope:s.manifest.scope,
      variants,moduleScope:s.folder?modules.scope(s,method(s)):null,moduleRows,moduleBuild,projects:graphProjects||s.manifest.projects, files:s.files.map(f=>f.fsPath), trusted:vscode.workspace.isTrusted};
    let delivered = await owner.webview.postMessage(contents);
    // A reveal can race the renderer coming back. Retry once without re-reading
    // the SDK or delivering an obsolete page to a replacement editor.
    if (delivered === false && current()) {
      await new Promise(resolve => setImmediate(resolve));
      if (!current() || owner !== panel) return;
      delivered = await owner.webview.postMessage(contents);
    }
    // A later refresh can start before the webview acknowledges this page.
    // Keep the identities and file indices of the last delivered page together.
    if (delivered && owner === panel && (!displayed || version > displayed.version)) {
      displayed = {version, page:destination, snapshot:s};
    }
    if (delivered && version===generation) boardPickerFolder = undefined;
    if (delivered && readinessRequest === requestedReadiness) requestedReadiness = undefined;
    if (delivered && transfer) configurationWindow.delivered(transfer);
    if (delivered && probeRequest === requestedProbes) requestedProbes = undefined;
    if (version === generation) requestedInspector = undefined;
  }

  async function runTask(action, s) {
    if (!vscode.workspace.isTrusted || !s.folder) return;
    const listing=action==='list';
    const key=s.build.toString();
    if(!listing && running.has(key)) return;
    const plan=s.setup.plan;
    const executable=listing?s.tools.west:plan.executable;
    if(!executable || (listing&&!s.manifest.root))return;
    if(!listing && !(action==='configure'?s.setup.canConfigure:s.setup.canBuild))return;
    let args=listing?['list']:(action==='configure'?plan.configure:plan.build);
    if (action === 'menuconfig' || action === 'guiconfig') {
      const command=kconfig_command(s,method(s),action);
      if (!command) return;
      args=command.args;
    }
    const env=setup.taskEnvironment(context,s);
    if(s.setup.system && Number.isInteger(s.setup.parallelism?.jobs)) env.CMAKE_BUILD_PARALLEL_LEVEL=String(s.setup.parallelism.jobs);
    const exec=new vscode.ProcessExecution(executable,args,{cwd:(s.manifest.root||s.folder.uri).fsPath,env});
    const name=['Zephyr',method(s),action,path.basename(s.setup.app)].join(' · ');
    const task=new vscode.Task({type:'zephyrWorkbench',action,buildKey:key,method:method(s),targetScope:taskScope(s),
      overlayDiscovery:action==='configure'?s.setup.overlayDiscovery:undefined,
      fileReset:action==='configure'?s.setup.fileReset:undefined},s.folder,name,'Zephyr',exec);
    task.presentationOptions={reveal:vscode.TaskRevealKind.Always,panel:vscode.TaskPanelKind.Dedicated};
    if(!listing) { running.add(key); ide.refresh(); }
    let restore;
    try {
      if(action==='configure') {
        restore=await prepareFileConfigure(s);
        if(process.platform==='win32') {
          const probe=await require('./configureLog').watchConfigure(s.target.buildDir?.fsPath || s.build.fsPath);
          configureLogs.set(key,probe);
        }
      }
      await vscode.tasks.executeTask(task);
    } catch(error) {
      if(!listing) { configureLogs.delete(key); running.delete(key); ide.refresh(); }
      if(restore)await restore();
      throw error;
    }
    await refresh();
  }

  async function clear_current_configuration(s, expected, current) {
    const key = s.build?.toString();
    if (!key || !expected || expected !== configurationResetScope(s) || running.has(key)) return;
    running.add(key);
    try {
      void ide.refresh();
      await clearConfiguration(s, () => current() && vscode.workspace.isTrusted);
      await setup.rememberClearedTarget(context,s);
      vscode.window.setStatusBarMessage(l10n.t('Configuration cleared for {0}', path.basename(s.setup.app)), 4000);
    } finally {
      running.delete(key);
      await provider.refresh();
    }
  }

  async function run_current_task(action, scope) {
    const folder = provider.folder();
    const revision = provider.refreshNumber;
    const selected_method = () => context.workspaceState.get(storedMethod(folder));
    const original_method = selected_method();
    const current = () => provider.refreshNumber === revision && selected_method() === original_method &&
      provider.folder()?.uri.toString() === folder?.uri.toString();
    if (folder && vscode.workspace.isTrusted) {
      const s = await prepare_target(true,current);
      if (!s || !current()) return;
      if (action === 'clearConfiguration') return clear_current_configuration(s,scope,current);
      if (action === 'configure' ? s.setup.canConfigure : s.setup.canBuild) return runTask(action,s);
    }
    if (action !== 'clearConfiguration') return openPage('build',{readiness:action});
  }

  async function save_studio_input(s, message) {
    const view = panel, draft = message.id;
    if (!view || !Number.isSafeInteger(draft?.request)) return;
    const scope = s && studio_scope(s);
    const reply = result => view === panel && view.webview.postMessage({draft_reply:draft.request, ...result});
    const still_current = () => view === panel && page === 'configuration' && s?.folder &&
      scope === studio_scope(snapshot) && provider.folder()?.uri.toString() === s.folder.uri.toString() &&
      vscode.workspace.isTrusted && !running.has(s.build?.toString());
    if (message.version !== generation || !still_current()) {
      return reply({error:l10n.t('The target is refreshing. Review the current draft and save again.')});
    }
    try {
      if (message.action === 'studioSaveAs') {
        const location = await studio.save_copy(s, draft, still_current);
        return await reply(location ? {copy:displayPath(location)} : {cancelled:true});
      }
      const base = await studio.save(s, draft, still_current);
      const input = openedInputs(s).get(draft.file);
      if (input) input.creating = false;
      await reply({base});
      try {await setup.remember_new_overlay(context,s,s.inputs.find(file=>file.file===draft.file));}
      catch (error) {report(error);}
    } catch (error) {
      await reply({error:error.message});
    }
    if (message.action === 'studioSave') await safeRefresh();
  }

  async function edit_configuration_inputs(message) {
    const view = panel, target = snapshot, origin = page;
    const request = message.id;
    const inline = request?.action === 'apply';
    const buildMethod = target?.folder && method(target);
    const current = () => view === panel && origin === page && target?.folder &&
      (!inline || message.version === generation) && method(target) === buildMethod &&
      studio_scope(target) === studio_scope(snapshot) && target.setup.projectBoard === snapshot?.setup?.projectBoard &&
      target.folder.uri.toString() === provider.folder()?.uri.toString() &&
      vscode.workspace.isTrusted && !running.has(target.build?.toString());
    const reply = error => view === panel && view?.webview.postMessage({configurationInputReply:request.request, error});
    if (!['build','configuration'].includes(origin) || message.version !== generation || !current() || !target.configurationFiles) {
      if (inline) await reply(l10n.t('The build target changed. Reopen the file list and review your selection.'));
      return;
    }
    let applied;
    try {
      applied = await choose_configuration_files(context, target, request, current);
    } catch (error) {
      if (inline) return reply(error.message);
      throw error;
    }
    if (inline) await reply(applied ? undefined : l10n.t('The file selection is no longer available. Reopen the list to choose again.'));
    if (applied && current()) await refresh();
  }

  async function message(m) {
    if (m?.action === 'appearance') {
      try { await appearance.update(m.changes); }
      finally { await send_appearance(); }
      return;
    }
    if(m?.action==='module' && panel){
      const view=panel,s=snapshot,currentMethod=s&&method(s);
      const run=async()=>{
        if (!s?.folder || m.scope!==modules.scope(s,currentMethod) ||
            s.folder.uri.toString()!==provider.folder()?.uri.toString() ||
            !snapshot?.folder || m.scope!==modules.scope(snapshot,method(snapshot))) {
          throw Error(l10n.t('The selected project has changed. Retry in the current project.'));
        }
        return modules.operate(context,s,currentMethod,m);
      };
      const result=services.queueModule(run);
      try{const value=await result;await view.webview.postMessage({reply:m.request,value});}
      catch(e){await view.webview.postMessage({reply:m.request,error:e.message});}
      if (m.op==='apply' && s?.folder) resetDiscovery(s.folder);
      if(['apply','select','add'].includes(m.op))await services.refreshEditors();
      return;
    }
    if (m?.action === 'ready') {
      ready = true;
      await send_appearance();
      configurationWindow.ready(panel);
      await activateConfigurationWindow();
      return refresh();
    }
    if (m?.action === 'page' && Object.hasOwn(sections,m.id)) {
      requestedInspector = requestedProbes = requestedReadiness = undefined;
      return openPage(m.id);
    }
    if (m?.action === 'refresh') {resetDiscovery(provider.folder());return refresh();}
    const link = pageLinks.has(m.action);
    const s = link ? displayed?.snapshot : snapshot;
    if (m.action === 'visualProgram') return execute('zephyrWorkbench.openProgrammingStudio');
    if (m.action === 'threadStudio') {
      if (page === 'threads' && m.scope === threadHost.scope && m.input && typeof m.input === 'object')
        return threadHost.handle(m.input);
      return;
    }
    if (m.action === 'studioCheckpoint' && page === 'configuration' && s) {
      configurationWindow.remember(panel,studio_scope(s),m.id);
      return;
    }
    if (page === 'configuration' && s && m.action === 'attach') {
      returnColumn = configurationWindow.returnColumn(panel,vscode.window.tabGroups,studio_scope(s),m.id);
      if (returnColumn !== undefined) panel.dispose();
      return;
    }
    if (page === 'configuration' && panel?.active) {
      if (m.action === 'studioWindowFullscreen') return vscode.commands.executeCommand('workbench.action.toggleFullScreen');
      if (['detach','studioPresentation'].includes(m.action)) {
        if (!s || m.id?.studioMapView?.scope !== studio_scope(s)) return;
        await configurationWindow.move({detach:true,presentation:m.action === 'studioPresentation',
          panel,groups:vscode.window.tabGroups,scope:studio_scope(s),state:m.id,execute});
        await activateConfigurationWindow();
        services.rejoined();
        return refresh();
      }
    }
    if (m?.action === 'chooseConfigurationInput') return edit_configuration_inputs(m);
    if (m?.action === 'studioSaveAs' || m?.action === 'studioSave') return save_studio_input(s,m);
    if (!panel?.visible || !s || m.version !== displayed?.version) return;
    if (s.folder?.uri.toString() !== provider.folder()?.uri.toString()) return;
    // The old page remains visible while refreshing or waiting for a retry.
    // Only its navigation links can run against that exact delivered snapshot.
    if (!link && m.version !== generation) return;
    if(m.action==='manageTrust')return vscode.commands.executeCommand('workbench.trust.manage');
    if (m.action === 'probeList' || m.action === 'probeAction') {
      const owner = panel;
      const current = () => owner === panel && page === 'workspace' && s.folder?.uri.toString() === provider.folder()?.uri.toString();
      if (!current()) return;
      if (m.action === 'probeList') return probes.list(s);
      return probes.act(s, m.id, () => current() && vscode.workspace.isTrusted && !running.has(s.build?.toString()));
    }
    if(m.action==='showTerminal'){
      const name=s.lastFailure?.terminalName;
      const terminal=name && vscode.window.terminals.find(t=>t.name.includes(name));
      if(terminal)return terminal.show();
      return vscode.commands.executeCommand('workbench.action.terminal.focus');
    }
    if (m.action==='locations' && s.locations && vscode.workspace.isTrusted && s.folder.uri.toString()===provider.folder()?.uri.toString()){
      if(m.id==='save') {
        if(!await discovery.save(s))return;
        void vscode.window.showInformationMessage(l10n.t('Detected locations saved to this workspace.'));
      }
      else if(m.id==='dismiss') discovery.dismiss(s);
      else {
        const group=s.locations.groups.find(g=>g.key===m.id?.key);
        if(!group||!group.options.some(o=>o.path===m.id?.value))return;
        discovery.choose(s.folder,group.key,m.id.value);
      }
      return refresh();
    }
    if (m.action === 'devicetreeFile') {
      const {boardFile, overlays = [], generatedFile} = s.devicetree;
      if (typeof m.id === 'string' && [boardFile, ...overlays, generatedFile].includes(m.id)) {
        return openBuildReference(Uri.file(m.id));
      }
      return;
    }
    if (m.action === 'viewConfigurationInput') {
      const known = Object.values(s.configurationFiles || {}).some(group =>
        (group.files.includes(m.id) || group.confirmedFiles?.includes(m.id)) && !group.missing.includes(m.id));
      if (known) return openBuildReference(Uri.file(m.id));
      return;
    }
    if (m.action==='file' && Number.isInteger(m.id) && s.files[m.id]) {
      const file=s.files[m.id];
      if (displayed.page==='modules') return openBuildReference(file);
      if(file.path.endsWith('/zephyr/zephyr.elf'))return vscode.commands.executeCommand('revealInExplorer',file);
      const image=s.target.buildDir || s.build;
      const generated=['.config','zephyr.dts'].some(name=>Uri.joinPath(image,'zephyr',name).toString()===file.toString());
      if (generated || file.fsPath === s.devicetree.boardFile || s.devicetree.overlays?.includes(file.fsPath)) return openBuildReference(file);
      return vscode.commands.executeCommand('vscode.open',file);
    }
    if (m.action==='manifest' && s.manifest.uri) return vscode.commands.executeCommand('vscode.open',s.manifest.uri);
    if (m.action==='westConfig' && s.manifest.config) return vscode.commands.executeCommand('vscode.open',s.manifest.config);
    if (m.action==='folder') {
      const {inputDirectory,pickDirectory}=require('./fileDialogs');
      const options={title:l10n.t('Open workspace folder'),defaultUri:s.folder?.uri,baseUri:s.folder?.uri};
      const uri=m.id==='typed' ? await inputDirectory(options) : await pickDirectory({title:options.title,defaultUri:options.defaultUri});
      if(uri)return vscode.commands.executeCommand('vscode.openFolder',uri);
      return;
    }
    if (m.action === 'stopDebug' && page==='build' && s.folder && m.id)
      return services.dispatch('stopDebug',m.id,s.folder.uri.toString());
    if (m.action === 'launch' || m.action === 'selectLaunch') {
      if (page !== 'build' || !s.folder || !vscode.workspace.isTrusted || running.has(s.build?.toString())) return;
      return services.dispatch(m.action === 'launch' ? 'debug' : m.action, m.id, s.folder.uri.toString());
    }
    if(m.action==='studioOpen'||m.action==='studioNew'){
      if(page!=='configuration'||!s.folder)return;
      const view=panel;
      const input=await studio.pickInput(s,m.id,m.action==='studioNew');
      if(!input||view!==panel||page!=='configuration'||studio_scope(snapshot)!==studio_scope(s)||
        provider.folder()?.uri.toString()!==s.folder.uri.toString())return;
      openedInputs(s).set(input.file,input);
      await view.webview.postMessage({studioPicked:input,studioScope:studio_scope(s)});
      return refresh();
    }
    if(m.action==='studioDiscardNew'&&s.folder){
      if(openedInputs(s).get(m.id)?.creating)openedInputs(s).delete(m.id);
      return refresh();
    }
    if (m.action === 'studioInclude' && page === 'configuration' && s.folder && s.inputs) {
      const scope = studio_scope(s);
      const current = () => page === 'configuration' && scope === studio_scope(snapshot) &&
        provider.folder()?.uri.toString() === s.folder.uri.toString() && vscode.workspace.isTrusted;
      if (!current()) return;
      const added = await setup.includeFragment(context,s,m.id,current);
      if (added) void vscode.window.showInformationMessage(l10n.t('Fragment added to this target. Configure again to apply it.'));
      return refresh();
    }
    const same_folder = () => Boolean(s.folder && s.folder.uri.toString() === provider.folder()?.uri.toString());
    if (m.action === 'clearConfiguration' && page === 'build' && same_folder() && vscode.workspace.isTrusted) {
      return run_current_task('clearConfiguration',m.id);
    }
    const westEntry = page === 'workspace' || (['build','modules'].includes(page) && m.action !== 'westInit');
    if (['westOpen','westInit','westRepair'].includes(m.action) && westEntry) {
      const actions = require('./westWorkspaceActions');
      const owner = panel, origin = page;
      const current = () => owner === panel && page === origin &&
        provider.folder()?.uri.toString() === s.folder?.uri.toString() &&
        (m.action === 'westOpen' || vscode.workspace.isTrusted);
      if (!current()) return;
      if (m.action === 'westRepair') {
        await actions.repair(s,current);
        if (current()) {resetDiscovery(s.folder);return refresh();}
        return;
      }
      const root = m.action === 'westOpen' ? await actions.openExisting(s,m.id === 'typed',current) :
        await actions.initialize(s,current);
      if (root && current()) {
        if (!s.folder || path.relative(root,s.folder.uri.fsPath)) return vscode.commands.executeCommand('vscode.openFolder',Uri.file(root));
        resetDiscovery(s.folder);
        return refresh();
      }
      return;
    }
    if (m.action === 'openDiscoveryFile' && same_folder() && vscode.workspace.isTrusted) {
      const issues = [...(s.discoveryIssues || []), ...(s.boardIssues || [])];
      if (typeof m.id !== 'string' || !path.isAbsolute(m.id) || !issues.some(issue => issue.path === m.id)) return;
      return openDiscoveryIssue(m.id);
    }
    if (m.action === 'registerEnvironment' && registrationScopes().length > 0) {
      const current = () => page==='workspace' && m.version===generation && same_folder() && vscode.workspace.isTrusted;
      if (current()) await require('./registerEnvironment').registerEnvironment(environmentRows(s,setup.taskEnvironment(context,s)),current);
      return;
    }
    if (['flashLoad','flashAction'].includes(m.action)) {
      const current=()=>page==='build' && same_folder() && vscode.workspace.isTrusted && generation===m.version && snapshot===s;
      if (!current()) return;
      if (m.action==='flashLoad') {flashScope=studio_scope(s);return refresh();}
      return flash.act(s,m.id,current,safeRefresh,value=>panel?.webview.postMessage(value));
    }
    if (m.action === 'acquireSource') {
      const current = () => same_folder() && vscode.workspace.isTrusted && !running.has(s.build?.toString());
      const source = await require('./sourceSetup').acquireSource(s,method(s),current);
      if (source && current()) await environmentConfig.useInstalled(context,s.folder,{ZEPHYR_BASE:source});
      resetDiscovery(s.folder);
      return refresh();
    }
    if (m.action === 'toolDirectories') {
      await require('./toolDirectories').manage(context,s.folder,() => same_folder() && vscode.workspace.isTrusted);
      return refresh();
    }
    if (m.action === 'componentSource') return require('./componentInstall').source(m.id);
    if (m.action === 'installMissing' || m.action === 'quickSetup') {
      const selectedMethod=method(s),owner=panel;
      const current=()=>owner===panel && page==='workspace' && same_folder() && method(s)===selectedMethod &&
        vscode.workspace.isTrusted && !running.has(s.build?.toString());
      if(!current())return;
      const recheck=async()=>{
        if(!current())return;
        resetDiscovery(s.folder);
        await refresh();
        if(current() && snapshot?.folder?.uri.toString()===s.folder.uri.toString())return snapshot;
      };
      await require('./guidedSetup').installMissing(context,s,selectedMethod,recheck,current,{quick:m.action==='quickSetup'});
      return refresh();
    }
    if (['downloadComponent','sdkHostTools','useSdkTool','usePython'].includes(m.action)) {
      const owner=panel;
      const current=()=>owner===panel && page==='workspace' && same_folder() && vscode.workspace.isTrusted &&
        !running.has(s.build?.toString());
      if(!s.folder || !current())return;
      await require('./componentInstall').with_install_lock(s.folder,async()=>{
        if(m.action==='downloadComponent'){
          if(m.id==='winget' || environmentConfig.programs.includes(m.id))
            await require('./hostProvision').saveDownload(s,m.id,current);
        }else if(m.action==='usePython'){
          if(!s.pythonChoices?.some(item=>item.file===m.id))return;
          const version=await require('./pythonDiscovery').verifyPython(m.id,s.pythonMinimum);
          if(version && current())await environmentConfig.useInstalled(context,s.folder,{python:m.id});
        }else{
          if(m.action==='useSdkTool' && !environmentConfig.programs.includes(m.id))return;
          await require('./sdkToolImport').importSdkTools(context,s,current,m.action==='useSdkTool'?m.id:undefined);
        }
      });
      if(current()){resetDiscovery(s.folder);return refresh();}
      return;
    }
    if (m.action === 'installComponent') {
      await require('./componentInstall').install(context,s,m.id,() => same_folder() && vscode.workspace.isTrusted && !running.has(s.build?.toString()));
      resetDiscovery(provider.folder());
      return refresh();
    }
    if (['compiler','compilerBrowse','compilerPrefix'].includes(m.action)) {
      const current_target = () => page === 'build' && same_folder() && vscode.workspace.isTrusted &&
        snapshot?.compilerChoices?.scope === m.scope && !running.has(s.build?.toString());
      if (!s.compilerChoices || s.compilerChoices.scope !== m.scope || !current_target()) return;
      if (m.action === 'compiler') await environmentConfig.select_compiler(context,s,m.id,m.scope,current_target);
      else await environmentConfig.choose_external_compiler(context,s,m.scope,m.action === 'compilerPrefix',current_target);
      return refresh();
    }
    if (m.action === 'boardRootRemove' && typeof m.id === 'string') {
      await environmentConfig.change_board_roots(context,s,{remove:m.id},same_folder);
      return refresh();
    }
    if(m.action==='environment'||m.action==='inherit'){
      if (!same_folder()) return;
      await environmentConfig.configure(context,s,m.id?.name||m.id,m.action==='inherit',m.id?.value,m.id?.typed,same_folder);
      return refresh();
    }
    if(m.action==='arguments' && s.folder){await setup.saveArguments(context,s,m.id);return refresh();}
    if (m.action === 'parallelJobs' && page === 'build' && same_folder() && vscode.workspace.isTrusted && !running.has(s.build?.toString())) {
      await setup.save_parallelism(context,s,m.id);
      return refresh();
    }
    if (m.action==='sysbuild' && page==='build' && same_folder() && vscode.workspace.isTrusted && !running.has(s.build?.toString())) {
      await setup.saveSystem(context,s,m.id);
      return refresh();
    }
    if(['targetList','targetSelect','targetBrowse','targetBoard'].includes(m.action)){
      const kind=m.id?.kind;
      if(!s.folder||!vscode.workspace.isTrusted||!['app','board','build'].includes(kind))return;
      if(m.action==='targetList'){
        const load = async () => kind === 'board' ? setup.boardChoicesResult(context,s,method(s)) :
          {items:await setup.choices(context,s,method(s),kind)};
        const reply = await targetChoiceReply(s,m.id,load,()=>snapshot===s && same_folder());
        if (reply) return panel?.webview.postMessage(reply);
        return;
      }
      let value=m.id.value;
      if(m.action==='targetBoard'){
        if(kind!=='board' || (value!==null && (typeof value!=='string' || !value.trim() || /[\x00-\x1f]/.test(value))))return;
      }else if(m.action==='targetBrowse'){
        if(kind==='board')return;
        const application=kind==='app';
        const defaultUri=application?Uri.file(s.setup.app):s.build;
        const title=application?l10n.t('Browse for application…'):l10n.t('Select build directory');
        const uri=m.id.typed===true
          ?await inputDirectory({baseUri:s.folder.uri,defaultUri,title,allowCreate:!application})
          :await pickDirectory({defaultUri,title});
        value=uri?.fsPath;
        if(!value)return;
      }else if(!s.choices?.[kind]?.includes(value))return;
      if(snapshot!==s||s.folder.uri.toString()!==provider.folder()?.uri.toString()||running.has(s.build.toString()))return;
      await setup.applyChoice(context,s,kind,value);
      return provider.refresh();
    }
    if (m.action==='method' && ['CMake','west'].includes(m.id)) {
      if (!same_folder() || !vscode.workspace.isTrusted || running.has(s.build?.toString())) return;
      await context.workspaceState.update(storedMethod(s.folder),m.id);
      ide.refresh();
      return refresh();
    }
    if (['configure','build','menuconfig','guiconfig','list'].includes(m.action)) return runTask(m.action,s);
  }

  function open(id = 'build', {inspector, probes:probe, readiness, column, pickBoard} = {}) {
    boardPickerFolder=pickBoard ? provider.folder()?.uri.toString() : undefined;
    requestedInspector = inspector;
    requestedProbes = probe;
    requestedReadiness = readiness;
    ide.enter();
    if (Object.hasOwn(sections,id)) page=id;
    if (panel) {
      const alreadyVisible = panel.visible;
      panel.reveal(panel.viewColumn);
      // Only an explicit open may restart an interrupted first load. Retained
      // editors that already signalled ready own their unsaved form state.
      if (!ready) {
        panel.webview.html = documentHtml(panel.webview, base, title);
        return;
      }
      if (alreadyVisible) return safeRefresh();
      return;
    }
    panel=vscode.window.createWebviewPanel(viewType,title,column ?? vscode.ViewColumn.Active,
      {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[base]});
    setConfigurationTitle(configurationTitle);
    panel.iconPath=Uri.joinPath(base,'marketplace-icon.png');
    let wasVisible = panel.visible;
    let focusTimer;
    const focus = vscode.window.onDidChangeWindowState?.(({focused})=>{
      clearTimeout(focusTimer);
      if (!focused || !panel?.visible || page !== 'workspace') return;
      focusTimer = setTimeout(()=>{
        if (!panel?.visible || page !== 'workspace') return;
        invalidateHostPaths();
        void safeRefresh();
      }, 250);
    });
    panel.onDidChangeViewState(async ({webviewPanel}) => {
      if (webviewPanel !== panel) return;
      const revealed = webviewPanel.visible && !wasVisible;
      wasVisible = webviewPanel.visible;
      if (!webviewPanel.visible) {
        ++generation;
        return;
      }
      try {
        if (await activateConfigurationWindow()) {
          if (webviewPanel !== panel) return;
          services.rejoined();
          await safeRefresh();
        } else if (revealed) {
          if (page === 'workspace') invalidateHostPaths();
          await safeRefresh();
        }
      }
      catch (error) { report(error); }
    });
    panel.onDidDispose(()=>{
      clearTimeout(focusTimer);
      focus?.dispose();
      services.threadState(editor);
      if (!configurationWindow.close()) studioFiles.clear();
      probes.reset();requestedProbes=undefined;
      panel=undefined;ready=false;snapshot=displayed=undefined;++generation;services.clearSelection(editor);
      if (returnColumn !== undefined) {
        const column = returnColumn;
        returnColumn = undefined;
        open('configuration',{column});
        services.rejoined();
      }
    });
    const owner = panel;
    panel.webview.onDidReceiveMessage(m=>{ if (owner === panel) return message(m).catch(report); });
    panel.webview.html=documentHtml(panel.webview,base,title);
  }
  function report(e) {
    if (panel && !snapshot) void panel.webview.postMessage({targetLoadFailed:true});
    void vscode.window.showErrorMessage(title+' · '+e.message);
  }
  function safeRefresh() {return refresh().catch(report);}
  function setConfigurationTitle(enabled) {
    configurationTitle = enabled;
    if (panel) panel.title = enabled ? title + ' · ' + l10n.t('Project configuration') : title;
  }

  const editor = {
    open, run:run_current_task, refresh:safeRefresh, sendAppearance:send_appearance, setConfigurationTitle,
    get page() { return page; },
    get detached() { return configurationWindow.detached; },
    get originColumn() { return configurationWindow.homeGroup?.viewColumn; },
    postThread:patch => panel?.webview.postMessage({threadPatch:patch,threadScope:threadHost.scope}),
    update_launch(folder, id) {
      if (page === 'build' && snapshot?.folder?.uri.toString() === folder) {
        return panel?.webview.postMessage({selectedLaunch:id, version:generation});
      }
    },
    threadCurrent:scope => page === 'threads' && panel && snapshot && studio_scope(snapshot) === scope &&
      snapshot.folder?.uri.toString() === provider.folder()?.uri.toString(),
    rescan() { resetDiscovery(provider.folder()); },
    dispose() { panel?.dispose(); }
  };
  return editor;
}

function registerWorkbench(context, provider) {
  const storedMethod = folder => 'workbench.method:' + (folder?.uri.toString() || '');
  const build_method = (folder, has_west) => context.workspaceState.get(storedMethod(folder), has_west ? 'west' : 'CMake');
  const open = (page,options) => editors.open(page,options);
  const execute = (...args) => vscode.commands.executeCommand(...args);
  const ide = create_ide_context(vscode, context, provider, {
    method:build_method, busy:build => running.has(build?.toString()), openBuild:() => open('build')
  });
  let threadEditor, selectionEditor;
  const threadHost = new ThreadStudioHost(
    patch => threadEditor?.postThread(patch), scope => threadEditor?.threadCurrent(scope),provider);
  function threadState(editor, state, scope) {
    if (scope) {
      threadEditor = editor;
      return threadHost.enter(state,scope);
    }
    if (threadEditor === editor) {
      threadHost.leave();
      threadEditor = undefined;
    }
  }
  const services = {
    ide, storedMethod, build_method, openBuildReference:result_view(context), threadHost, threadState, openPage:open,
    discovery:require('./workspaceLocations').createDiscovery(), manifests:createManifestResolver(),
    refreshEditors:() => safeRefresh(),
    queueModule(run) {
      const result = moduleQueue.then(run);
      moduleQueue = result.catch(() => {});
      return result;
    },
    dispatch:(...args) => commands(...args),
    rejoined:() => editors.rejoined(),
    showSelection(editor,s,method) { selectionEditor = editor; provider.showSelection(s,method); },
    clearSelection(editor) {
      if (editor === selectionEditor) { selectionEditor = undefined; provider.showSelection(undefined); }
    }
  };
  let moduleQueue = Promise.resolve();
  const editors = new WorkbenchEditors(viewType => create_workbench_editor(context,provider,services,viewType));
  const safeRefresh = () => Promise.all(editors.each(editor => editor.refresh()));
  const report = error => { void vscode.window.showErrorMessage(context.extension.packageJSON.displayName+' · '+error.message); };
  const commands = create_ide_commands({
    folder:() => provider.folder()?.uri.toString() || '', selectFolder:id => provider.selectWorkspace(id),
    open, run:(...args) => (editors.main || editors.configuration).run(...args), execute,
    debug:(id,folder) => provider.launchWorkspace(id,folder),
    stopDebug:(id)=>provider.stop_debug(provider.folder(),id),
    controlDebug:(action,token)=>threadHost.runtime.control(provider.folder(),action,token),
    async selectLaunch(id,folder) {
      const selected = await provider.select_launch(id,folder);
      if (!selected) return;
      await Promise.all([sidebar.refresh(), ...editors.each(editor => editor.update_launch(folder,selected))]);
    },
    openRow:(id,folder) => ide.open_row(id,folder)
  });
  const tabs=vscode.window.tabGroups;
  function sidebarNavigation() {
    const folder=provider.folder();
    const record=folder && threadHost.runtime.current(folder);
    const motion=record ? {name:record.session.name,token:record.token,phase:record.phase,stopping:Boolean(record.stopping)} : undefined;
    const debugId=folder && provider.debug_identity?.(folder);
    return {...ide.navigation(),motion,debugId,starting:Boolean(debugId && !record),
      destination:editors.sidebarDestination(tabs.activeTabGroup?.activeTab?.input)};
  }
  const sidebar = create_ide_sidebar(vscode,{
    navigation:sidebarNavigation,
    async read() {
      // Switching roots does not recreate the retained sidebar.
      ide.enter();
      const model=await ide.read();
      return {...sidebarNavigation(),...model};
    },
    dispatch:commands,onVisible:ide.enter
  });
  context.subscriptions.push(tabs.onDidChangeTabs(()=>sidebar.refresh()),tabs.onDidChangeTabGroups(()=>sidebar.refresh()),
    threadHost.runtime.onDidChange(()=>sidebar.refresh()));
  context.subscriptions.push(ide,sidebar,ide.onDidChange(() => sidebar.refresh()),
    vscode.commands.registerCommand('zephyrWorkbench.show',open),
    vscode.commands.registerCommand('zephyrWorkbench.showWorkspace', () => open('workspace')),
    vscode.commands.registerCommand('zephyrWorkbench.build',() => Promise.resolve(commands('build','',provider.folder()?.uri.toString() || '')).catch(report)),
    vscode.commands.registerCommand('zephyrWorkbench.threads', () => open('threads')),
    vscode.commands.registerCommand('zephyrWorkbench.probeSupport', runner => open('workspace',{probes:{id:runnerProfile(runner)}})),
    vscode.commands.registerCommand('zephyrWorkbench.kconfig', () => open('configuration',{inspector:'kconfig'})),
    vscode.commands.registerCommand('zephyrWorkbench.inspectDevicetree', () => open('configuration',{inspector:'device'})),
    provider.onDidRefreshTarget(rescan => {
      if (rescan === true) editors.each(editor => editor.rescan());
      return safeRefresh();
    }),
    threadHost,editors);
  if (provider.launchChanged) context.subscriptions.push(provider.launchChanged.event(()=>{
    void Promise.all(editors.each(editor=>editor.page==='build' && editor.refresh())).catch(report);
  }));
  context.subscriptions.push(vscode.tasks.onDidEndTaskProcess(async event=>{
    const task=event.execution.task.definition;
    if (task.type !== 'zephyrWorkbench' || event.exitCode === undefined) return;
    if ((task.action === 'menuconfig' || task.action === 'guiconfig') && event.exitCode !== 0) {
      const message = task.action === 'guiconfig' ?
        l10n.t('guiconfig exited with code {0}. Check the task output. The build Python needs Tk and a graphical display.', event.exitCode) :
        l10n.t('menuconfig exited with code {0}. Check the task output. The build Python needs curses and an interactive terminal.', event.exitCode);
      void vscode.window.showErrorMessage(message);
    }
    if (!['configure','build'].includes(task.action)) return;
    if(!task.targetScope)return;
    const probe=task.action==='configure' && configureLogs.get(task.buildKey);
    if (event.exitCode === 0 && task.overlayDiscovery) await context.workspaceState.update(task.overlayDiscovery,undefined);
    if (event.exitCode === 0 && task.fileReset) {
      await acknowledgeFileReset(context, task.fileReset);
      await safeRefresh();
    }
    const outcome=event.exitCode===0?undefined:{action:task.action,method:task.method,code:event.exitCode,
      time:Date.now(),terminalName:event.execution.task.name};
    if(outcome && probe && await probe())outcome.lldCrash=true;
    if(outcome || context.workspaceState.get(task.targetScope)){
      await context.workspaceState.update(task.targetScope,outcome);
      await provider.refresh();
    }
  }));
  context.subscriptions.push(vscode.tasks.onDidEndTask(e=>{
    const def=e.execution.task.definition;
    if(def.type==='zephyrWorkbench' && def.action!=='list'){configureLogs.delete(def.buildKey);running.delete(def.buildKey);ide.refresh();safeRefresh();}
  }));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e=>{
    if(e.affectsConfiguration('zephyrWorkbench.locations')) {editors.each(editor => editor.rescan());safeRefresh();}
    if(e.affectsConfiguration('zephyrWorkbench.appearance')) editors.each(editor => editor.sendAppearance());
  }));
  return threadHost.runtime;
}
module.exports={registerWorkbench};
