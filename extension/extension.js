'use strict';

const vscode = require('vscode');
const {registerWorkbench} = require('./workbench');
const {registerReleaseUpdates} = require('./releaseUpdate');
const {registerVisualProgram} = require('./visualProgramEditor');
const {register_uml_modeling} = require('./umlModeling');
const {register_live_source} = require('./liveSourcePreview');
const {openGuide, copyTutorialExamples} = require('./gettingStarted');
const {pickDirectory} = require('./fileDialogs');
const {path: displayPath, directory: directoryLabel} = require('./media/pathDisplay');
const path = require('node:path');
const {randomUUID}=require('node:crypto');
const {debugRunner, hasCurrentBuild, hasFile, lastBuildFailure, looksLikeZephyr, readTarget, readText} = require('./target');
const {imageDomains} = require('./sysbuild');
const {selectedTarget, applyLastConfigureResult} = require('./buildSetup');
const {register_editor_build_context} = require('./editorBuildContext');
const {cacheStatus} = require('./buildVariables');
const {containingCheckout} = require('./checkout');
const {explicitSource, workspaceManifest} = require('./workspace');
const {automatic_configuration,debug_text} = require('./automatic_debug');
const {Uri, TreeItem, ThemeIcon, l10n} = vscode;

function item(label, value, icon, command) {
  const row = new TreeItem(label);
  row.description = value;
  row.tooltip = value || label;
  row.iconPath = new ThemeIcon(icon);
  row.command = command;
  return row;
}

function openFileCommand(label, uri) {
  return {command:'vscode.open', title:label, arguments:[uri]};
}

function link(label, uri) {
  const row = item(label, displayPath(vscode.workspace.asRelativePath(uri)), 'file', openFileCommand(label,uri));
  row.kind = 'file';
  return row;
}

function sessionFor(folder) {
  const session = vscode.debug.activeDebugSession;
  return session?.workspaceFolder?.uri.toString() === folder.uri.toString() ? session : undefined;
}

function launchConfigurations(launch) {
  const entries = launch.get('configurations',[]);
  return Array.isArray(entries) ? entries.filter(c => typeof c?.name === 'string' && c.type && c.request) : [];
}

function launchOptions(folder) {
  const launch = vscode.workspace.getConfiguration('launch',folder.uri);
  const compounds = launch.get('compounds',[]);
  const entries = launchConfigurations(launch).filter(config => !config.presentation?.hidden);
  const names = new Set(entries.map(config => config.name));
  for (const compound of Array.isArray(compounds) ? compounds : []) {
    if (typeof compound?.name === 'string' && Array.isArray(compound.configurations) && !compound.presentation?.hidden) {
      names.add(compound.name);
    }
  }
  return Array.from(names,name => ({id:name,label:name}));
}

class DebugTarget {
  constructor(context) {
    this.context = context;
    this.changed = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.changed.event;
    this.manual = context.workspaceState.get('targetVisible', false);
    this.refreshNumber = 0;
    this.rescanPending = false;
    this.detectedFolders = new Set();
    this.pending_debug = new Set();
    this.automatic_launches = new Map();
    this.cancelled_launches = new Map();
    this.launchChanged = new vscode.EventEmitter();
    this.debug_sessions = new Map();
    context.subscriptions.push(vscode.debug.onDidStartDebugSession(session=>{
      if (!session.workspaceFolder) return;
      const folder=session.workspaceFolder.uri.toString();
      this.debug_sessions.set(session.id,folder);
      const id=session.configuration?.zephyrLaunchId;
      if (id && this.cancelled_launches.get(id)===folder) {
        this.cancelled_launches.delete(id);
        Promise.resolve(vscode.debug.stopDebugging(session)).catch(error=>vscode.window.showErrorMessage(error.message));
      }
    }),vscode.debug.onDidTerminateDebugSession(session=>{
      this.debug_sessions.delete(session.id);
      this.launchChanged.fire();
    }));
    this.targetChanged = new vscode.EventEmitter();
    this.onDidRefreshTarget = this.targetChanged.event;
    this.selectedRoot = context.workspaceState.get('debug.workspaceFolder');
    this.followEditor(vscode.window.activeTextEditor);
    this.followFolder(vscode.debug.activeDebugSession?.workspaceFolder);
    context.subscriptions.push(this.changed, this.targetChanged, this.launchChanged);
  }

  folder() {
    const roots = vscode.workspace.workspaceFolders || [];
    return roots.find(folder => folder.uri.toString() === this.selectedRoot) || roots[0];
  }

  followFolder(folder) {
    if (folder && vscode.workspace.workspaceFolders?.some(root => root.uri.toString() === folder.uri.toString()))
      this.selectedRoot = folder.uri.toString();
  }

  followEditor(editor) {
    const previous = this.folder();
    if (editor) this.followFolder(vscode.workspace.getWorkspaceFolder(editor.document.uri));
    return previous?.uri.toString() !== this.folder()?.uri.toString();
  }

  async chooseFolder() {
    const folder = await vscode.window.showWorkspaceFolderPick({placeHolder:l10n.t('Select workspace folder')});
    if (folder) await this.selectWorkspace(folder.uri.toString());
  }

  async selectWorkspace(id) {
    const folder = vscode.workspace.workspaceFolders?.find(root => root.uri.toString() === id);
    if (!folder) return false;
    this.followFolder(folder);
    await this.context.workspaceState.update('debug.workspaceFolder',this.selectedRoot);
    await this.refresh();
    return true;
  }

  async buildDir(folder, {debugImage = false} = {}) {
    const stored = this.context.workspaceState.get('build:' + folder.uri.toString());
    const selected = stored ? Uri.parse(stored) : Uri.joinPath(folder.uri, 'build');
    const executable = sessionFor(folder)?.configuration.executable;
    if (typeof executable === 'string' && folder.uri.scheme === 'file' &&
        path.isAbsolute(executable) && !executable.includes('${')) {
      const dir = Uri.joinPath(Uri.file(executable), '..');
      for (const candidate of [dir, Uri.joinPath(dir, '..')]) {
        if (!await hasFile(Uri.joinPath(candidate, 'CMakeCache.txt'))) continue;
        if (debugImage || !path.relative(selected.fsPath,candidate.fsPath)) return candidate;
        const domains = imageDomains(await readText(Uri.joinPath(selected,'domains.yaml')),selected.fsPath);
        // Debugging one CPU must keep the main workbench's build action on the selected system.
        return domains?.domains.some(image => !path.relative(image.dir,candidate.fsPath)) ? selected : candidate;
      }
    }
    return selected;
  }

  invalidateTarget() {
    this.pendingSnapshot = undefined;
    this.ideTargetCache = undefined;
    this.workbenchSnapshot = undefined;
    return ++this.refreshNumber;
  }

  scheduleFileRefresh() {
    // Invalidate pending probes now. A fixed window batches build writes without
    // letting a continuous stream of changes postpone detection indefinitely.
    this.invalidateTarget();
    if (this.fileRefreshTimer !== undefined) return;
    this.fileRefreshTimer = setTimeout(() => {
      void this.refresh().catch(error => vscode.window.showErrorMessage(error.message));
    }, 75);
  }

  cancelFileRefresh() {
    clearTimeout(this.fileRefreshTimer);
    this.fileRefreshTimer = undefined;
  }

  async refresh(rescan = false) {
    this.cancelFileRefresh();
    const generation = this.invalidateTarget();
    this.rescanPending ||= rescan;
    const folders = vscode.workspace.workspaceFolders || [];
    const detected = this.manual ? [] : await Promise.all(folders.map(async folder =>
      await looksLikeZephyr(folder).catch(() => false) ? folder.uri.toString() : undefined));
    if (generation !== this.refreshNumber) return;
    this.detectedFolders = new Set(detected.filter(Boolean));
    const visible = this.manual || this.detectedFolders.size > 0;
    await vscode.commands.executeCommand('setContext', 'zephyrWorkbench.available', visible);
    if (generation !== this.refreshNumber) return;
    this.changed.fire();
    const rescanRequested = this.rescanPending;
    this.rescanPending = false;
    this.targetChanged.fire(rescanRequested);
  }

  showSelection(snapshot, method) {
    this.pendingSnapshot = undefined;
    this.ideTargetCache = undefined;
    this.workbenchSnapshot = snapshot;
    this.snapshotMethod = method;
    const selection = snapshot?.folder && {
      folder:snapshot.folder.uri.toString(), build:snapshot.build.toString(), app:snapshot.setup.app,
      board:snapshot.setup.board, projectBoard:snapshot.setup.projectBoard, boardFile:snapshot.devicetree.boardFile,
      source:snapshot.environment?.ZEPHYR_BASE || snapshot.checkout
    };
    if (!selection && !this.selection) return;
    this.selection = selection;
    this.changed.fire();
  }

  getTreeItem(row) { return row; }

  async manualSource(folder,build) {
    const matches = item => item?.folder === folder.uri.toString() && item.build === build.toString();
    // The workbench already resolved this build. Its snapshot is authoritative.
    const current = this.workbenchSnapshot;
    if (current?.folder?.uri.toString() === folder.uri.toString() && current.build.toString() === build.toString()) return;
    const selected = matches(this.selection) ? this.selection.source : undefined;
    return selected || explicitSource(folder,this.context) || containingCheckout(folder.uri.fsPath);
  }

  async sidebarSnapshot(folder,build,target,selection) {
    const locations = vscode.workspace.getConfiguration('zephyrWorkbench',folder.uri).get('locations');
    const application = typeof locations?.application === 'string' && locations.application.trim()
      ? path.resolve(folder.uri.fsPath,locations.application) : undefined;
    const checkout = folder.uri.scheme === 'file' ? await containingCheckout(folder.uri.fsPath) : undefined;
    const explicit = explicitSource(folder,this.context);
    const source = selection?.source || explicit || checkout;
    const base = source ? path.resolve(folder.uri.fsPath,source) : undefined;
    const s = {folder,build,target,checkout,explicit,application:selection?.app || application,environment:{...process.env,ZEPHYR_BASE:base}};
    if (selection?.boardFile) s.devicetree = {boardFile:selection.boardFile};
    const inferred = selectedTarget(this.context,s);
    const {app,board,projectBoard} = selection || inferred;
    const status = inferred.sourceConflict ? 'conflict' : cacheStatus(target,app,board,build.fsPath);
    s.setup = {app,board,projectBoard,cacheStatus:status,readiness:{build:[]}};
    applyLastConfigureResult(s.setup,await lastBuildFailure(this.context,s));
    return s;
  }

  async getChildren(parent) {
    if (parent) return [];
    const folder = this.folder();
    if (!folder) return [item(l10n.t('Open a workspace folder'), '', 'folder-opened', {
      command: 'vscode.openFolder', title: l10n.t('Open a workspace folder')
    })];
    const build = await this.buildDir(folder,{debugImage:true});
    const s = await this.targetSnapshot(folder, build);
    return this.targetRows(s);
  }

  async targetSnapshot(folder, build) {
    const root = folder.uri.toString(), dir = build.toString();
    const snapshot = this.workbenchSnapshot;
    if (snapshot?.folder?.uri.toString() === root && snapshot.build.toString() === dir) return snapshot;
    // The tree, status and manual can request the same build simultaneously.
    // Share just one in-flight read. A later request must see new build outputs.
    const pending = this.pendingSnapshot;
    if (pending?.root === root && pending.dir === dir) return pending.read;
    const selection = this.selection?.folder === root && this.selection.build === dir ? this.selection : undefined;
    const read = readTarget(folder,build).then(target => this.sidebarSnapshot(folder,build,target,selection));
    this.pendingSnapshot = {root,dir,read};
    try {
      return await read;
    } finally {
      if (this.pendingSnapshot?.read === read) this.pendingSnapshot = undefined;
    }
  }

  directoryLabel(folder, uri) {
    return directoryLabel(path.relative(folder.uri.fsPath,uri.fsPath)
      ? vscode.workspace.asRelativePath(uri) : '.',undefined,l10n.t('Current directory'));
  }

  ideEntry(folder) {
    const id = folder.uri.toString();
    if (this.ideTargetCache?.id !== id) {
      const entry = {id};
      entry.failed = error => {
        if (this.ideTargetCache === entry) this.ideTargetCache = undefined;
        throw error;
      };
      entry.snapshot = this.buildDir(folder).then(build => this.targetSnapshot(folder,build)).then(snapshot => {
        // Only infer applications owned by this workspace folder. A copied
        // CMake cache cannot select another project on the user's behalf.
        const app = snapshot.target.app;
        if (hasCurrentBuild(snapshot) && app &&
            (app.toString() === id || vscode.workspace.getWorkspaceFolder(app)?.uri.toString() === id)) {
          entry.application = snapshot.setup.app;
        }
        return snapshot;
      }).catch(entry.failed);
      this.ideTargetCache = entry;
    }
    return this.ideTargetCache;
  }

  ideTarget(folder) {
    const entry = this.ideEntry(folder);
    entry.target ??= entry.snapshot.then(snapshot => this.readIdeTarget(snapshot)).catch(entry.failed);
    return entry.target;
  }

  async prepareStudioApplication(folder) {
    if (this.folder()?.uri.toString() !== folder.uri.toString()) return;
    // Studio needs the validated build, not the west manifest or sidebar rows.
    await this.ideEntry(folder).snapshot;
  }

  sidebarApplication(folder) {
    if (this.ideTargetCache?.id === folder.uri.toString()) return this.ideTargetCache.application;
  }

  async readIdeTarget(snapshot) {
    const {folder,build} = snapshot;
    const manifest = snapshot.manifest || await workspaceManifest(folder,snapshot.checkout,snapshot.explicit,
      this.context.workspaceState.get('workbench.method:' + folder.uri.toString()));
    const evaluatedMethod = snapshot === this.workbenchSnapshot ? this.snapshotMethod : undefined;
    return {snapshot, evaluatedMethod, westDefault:Boolean(manifest.root),
      rows:await this.targetRows(snapshot,false),
      app:this.directoryLabel(folder,Uri.file(snapshot.setup.app)), buildDir:this.directoryLabel(folder,build)};
  }

  async targetRows(s, includeOverview = true) {
    const {folder,build,target} = s;
    const current = hasCurrentBuild(s), runner = debugRunner(s);
    const boardFile = s.devicetree?.boardFile || (current && target.devicetree.base?.fsPath);
    const app = Uri.file(s.setup.app);
    const session = sessionFor(folder);
    const choose = {command: 'zephyrWorkbench.chooseBuild', title: l10n.t('Select build directory')};
    const launch = {command: 'zephyrWorkbench.launch', title: l10n.t('Select launch configuration')};
    const config = Uri.joinPath(folder.uri, '.vscode', 'launch.json');
    const rows = [
      item(l10n.t('Debug runner'), runner.name || runner.message, 'debug-alt',
        runner.file ? openFileCommand('runners.yaml', target.runnersFile) : undefined),
      item(l10n.t('Debug session'), session?.name || l10n.t('Idle'), 'debug', launch)
    ];
    if (includeOverview) rows.unshift(
      item(l10n.t('Application'), this.directoryLabel(folder,app), 'project'),
      item(l10n.t('Board / CPU'), s.setup.board || l10n.t('Awaiting CMake configuration'), 'circuit-board'),
      item(l10n.t('Build directory'), this.directoryLabel(folder,build), 'folder-opened', choose));
    if (boardFile) {
      const source = item(l10n.t('Board devicetree'), path.basename(boardFile), 'file-symlink-file',
        {command:'zephyrWorkbench.inspectDevicetree', title:l10n.t('Board devicetree')});
      source.tooltip = displayPath(boardFile);
      rows.splice(includeOverview ? 2 : 0,0,source);
    }
    if (includeOverview && vscode.workspace.workspaceFolders?.length > 1) {
      const root = item(l10n.t('Workspace folder'),folder.name,'root-folder',
        {command:'zephyrWorkbench.chooseWorkspaceFolder',title:l10n.t('Select workspace folder')});
      root.tooltip = displayPath(folder.uri.fsPath);
      rows.unshift(root);
    }
    for (const uri of current ? target.files : []) rows.push(link(uri.path.split('/').pop(), uri));
    if (current && target.cacheFile) rows.push(link('CMakeCache.txt', target.cacheFile));
    if (await hasFile(config)) rows.push(link('launch.json', config));
    const refresh = l10n.t('Refresh debug target');
    if (includeOverview) rows.push(item(refresh, '', 'refresh', {command:'zephyrWorkbench.refresh', title:refresh}));
    return rows;
  }

  async chooseBuild() {
    const folder = this.folder();
    if (!folder) return;
    const location=await pickDirectory({defaultUri:await this.buildDir(folder),title:l10n.t('Select build directory')});
    if (!location || this.folder()?.uri.toString() !== folder.uri.toString()) return;
    await this.context.workspaceState.update('build:' + folder.uri.toString(), location.toString());
    await this.refresh();
  }

  launch_profile(folder) {
    const choices = launchOptions(folder);
    const saved = this.context.workspaceState.get('debug.launch:' + folder.uri.toString());
    return {choices, selected:choices.find(choice => choice.id === saved)?.id,
      debugId:this.debug_identity(folder),starting:Boolean(this.pending_launch(folder) && !this.debug_runtime?.current(folder))};
  }

  async select_launch(id, displayed_folder) {
    const folder = this.folder();
    if (!folder || folder.uri.toString() !== displayed_folder) return;
    if (!launchOptions(folder).some(choice => choice.id === id)) return;
    await this.context.workspaceState.update('debug.launch:' + displayed_folder, id);
    return this.launch_profile(folder).selected;
  }

  async launchWorkspace(id, displayedFolder) {
    const folder = this.folder();
    if (!folder || folder.uri.toString() !== displayedFolder) return;
    return this.launch_profile_id(folder,id);
  }

  async launch_profile_id(folder,id) {
    if (!vscode.workspace.workspaceFolders?.some(root=>root.uri.toString()===folder.uri.toString())) return;
    const {choices,selected:saved} = this.launch_profile(folder);
    if (!choices.length && !id) return this.launch_automatic(folder);
    const selected = choices.find(choice => choice.id === (id || saved)) || (!id && choices.length === 1 && choices[0]);
    if (!selected) return;
    const key = JSON.stringify([folder.uri.toString(),selected.id]);
    if (this.pending_debug.has(key)) return;
    this.pending_debug.add(key);
    try { return await vscode.debug.startDebugging(folder,selected.id); }
    finally { this.pending_debug.delete(key); }
  }

  debug_selection(folder) {
    const key = folder.uri.toString(), state = this.context.workspaceState;
    const selection = this.selection?.folder === key ? this.selection : undefined;
    return JSON.stringify([this.folder()?.uri.toString(),selection?.app,selection?.board,selection?.build,
      state.get('build:'+key),state.get('buildSetup.app:'+key),state.get('buildSetup.board:'+key)]);
  }

  pending_launch(folder) {
    return this.automatic_launches.get(folder?.uri.toString());
  }

  host_session_active(folder) {
    return Boolean(folder && (sessionFor(folder) || [...this.debug_sessions.values()].includes(folder.uri.toString())));
  }

  cancel_launch(folder,id) {
    const started=this.debug_runtime?.matching(folder).find(({session})=>session.configuration?.zephyrLaunchId===id);
    if (started) return this.debug_runtime.stop(folder,started.session.id);
    const attempt=this.pending_launch(folder);
    if (!attempt || attempt.id!==id || attempt.cancelled) return;
    attempt.cancelled=true;
    if (attempt.submitted) this.cancelled_launches.set(id,folder.uri.toString());
    this.launchChanged.fire();
  }

  debug_identity(folder) {
    return this.debug_runtime?.current(folder)?.session.id || this.pending_launch(folder)?.id;
  }

  stop_debug(folder=this.folder(),id=this.debug_identity(folder)) {
    if (!folder || !id) return;
    if (this.debug_runtime?.matching(folder).some(({session})=>session.id===id)) return this.debug_runtime.stop(folder,id);
    return this.cancel_launch(folder,id);
  }

  async launch_automatic(folder) {
    const key = folder.uri.toString(), selection = this.debug_selection(folder);
    if (this.automatic_launches.has(key) || this.host_session_active(folder)) return;
    const attempt={id:randomUUID(),cancelled:false,submitted:false};
    this.automatic_launches.set(key,attempt);
    this.launchChanged.fire();
    try {
      if (!vscode.workspace.isTrusted) throw Error(debug_text(vscode,'Trust this workspace before debugging.','请先信任当前工作区再启动调试。'));
      const build = await this.buildDir(folder);
      const selected = this.selection?.folder === key && this.selection?.build === build.toString() ? this.selection : undefined;
      const snapshot = await this.sidebarSnapshot(folder,build,await readTarget(folder,build),selected);
      const failure = await lastBuildFailure(this.context,snapshot);
      if (failure?.action === 'build') throw Error(debug_text(vscode,'The last build failed. Build this application successfully before debugging.',
        '上次构建失败，请先成功构建当前应用后再调试。'));
      if (attempt.cancelled) return;
      const config = await automatic_configuration(vscode,this.context,snapshot);
      if (attempt.cancelled || !config || selection !== this.debug_selection(folder) || launchOptions(folder).length || !vscode.workspace.isTrusted ||
          !vscode.workspace.workspaceFolders?.some(root=>root.uri.toString()===key) || this.host_session_active(folder)) return;
      attempt.submitted=true;
      const started=await vscode.debug.startDebugging(folder,{...config,zephyrLaunchId:attempt.id});
      if (!started) this.cancelled_launches.delete(attempt.id);
      return started;
    } catch (error) {
      this.cancelled_launches.delete(attempt.id);
      if (!attempt.cancelled) void vscode.window.showWarningMessage(error.message);
    } finally { this.automatic_launches.delete(key);this.launchChanged.fire(); }
  }

  async launch(studioFolder) {
    const folder = studioFolder ?? this.folder();
    if (!folder) return;
    const {choices:picks,selected:saved} = this.launch_profile(folder);
    if (!picks.length) return this.launch_automatic(folder);
    if (saved || picks.length === 1) return this.launch_profile_id(folder,saved || picks[0].id);
    const selected = await vscode.window.showQuickPick(picks, {placeHolder:l10n.t('Select launch configuration')});
    if (!selected) return;
    const target = studioFolder
      ? vscode.workspace.workspaceFolders?.find(root => root.uri.toString() === studioFolder.uri.toString())
      : this.folder();
    if (target?.uri.toString() === folder.uri.toString()) {
      await this.select_launch(selected.id,folder.uri.toString());
      return this.launch_profile_id(folder,selected.id);
    }
  }
}

function activate(context) {
  registerReleaseUpdates(context);
  const target = new DebugTarget(context);
  register_editor_build_context(vscode, context, target, readTarget);
  const debug_runtime = registerWorkbench(context, target);
  target.debug_runtime=debug_runtime;
  registerVisualProgram(context, target, debug_runtime);
  register_live_source(context);
  const register = (name, fn) => context.subscriptions.push(vscode.commands.registerCommand('zephyrWorkbench.' + name, fn));
  context.subscriptions.push(vscode.window.registerTreeDataProvider('zephyrWorkbench.target', target));
  register_uml_modeling(vscode,register,target,context);
  register('refresh', () => target.refresh(true));
  register('gettingStarted', () => openGuide(context.extensionUri));
  let manual;
  register('searchManual', resource => {
    if (!manual) {
      manual = require('./manualSearch').createManual(vscode,context,target);
      context.subscriptions.push(manual);
    }
    return manual.open(resource);
  });
  register('copyExamples', () => copyTutorialExamples(context.extensionUri));
  register('chooseWorkspaceFolder', () => target.chooseFolder());
  register('chooseBuild', () => target.chooseBuild());
  register('launch', () => target.launch());
  register('stopDebugging', () => target.stop_debug());
  register('open', async () => {
    target.manual = true;
    await context.workspaceState.update('targetVisible', true);
    await target.refresh();
    await vscode.commands.executeCommand('zephyrWorkbench.target.focus');
  });
  const refresh = () => target.refresh();
  const filesChanged = () => target.scheduleFileRefresh();
  const changes = vscode.workspace.createFileSystemWatcher('**/{CMakeCache.txt,build_info.yml,domains.yaml,zephyr.dts,runners.yaml,prj.conf,launch.json}');
  context.subscriptions.push(changes, changes.onDidCreate(filesChanged), changes.onDidChange(filesChanged), changes.onDidDelete(filesChanged),
    {dispose: () => target.cancelFileRefresh()},
    vscode.workspace.onDidChangeWorkspaceFolders(refresh),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('launch')) refresh(); }),
    vscode.window.onDidChangeActiveTextEditor(editor => { if (target.followEditor(editor)) refresh(); }),
    vscode.debug.onDidChangeActiveDebugSession(session => { target.followFolder(session?.workspaceFolder); refresh(); }),
    vscode.debug.onDidStartDebugSession(refresh),
    vscode.debug.onDidTerminateDebugSession(refresh));
  void refresh();
  return {target};
}

module.exports = {activate};
