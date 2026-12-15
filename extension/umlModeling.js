'use strict';

const {uml_templates}=require('./umlTemplates');
const {modeling_html}=require('./umlModelingView');
const {browse_folder,create_diagram,folder_text,open_existing,open_diagram,DiagramConflict}=require('./umlModelFiles');
const {preview_model}=require('./plantumlPreview');

function form_context(folder,t) {
  const templates=uml_templates.map(item=>({
    id:item.id,group:item.group,title:t(item.zh,item.en),alias:t(item.en,item.zh),
    description:t(item.descriptionZh,item.descriptionEn)
  }));
  return {type:'context',folder:folder_text(folder),language:t('zh','en'),templates};
}

/** 保留每个工作区目录的建模草稿；侧栏和工作室共用同一个入口。 */
class modeling_panels {
  constructor(vscode,extension_uri,t) {
    this.vscode=vscode;
    this.extension_uri=extension_uri;
    this.t=t;
    this.panels=new Map();
  }

  show(folder) {
    const key=folder?.toString() ?? '';
    const existing=this.panels.get(key);
    if (existing) { existing.reveal(existing.viewColumn); return; }

    const {vscode,extension_uri,t}=this;
    const panel=vscode.window.createWebviewPanel('zephyrWorkbench.umlModeling',t('UML 建模','UML Modeling'),
      vscode.ViewColumn.Active,{enableScripts:true,retainContextWhenHidden:true,
        localResourceRoots:[vscode.Uri.joinPath(extension_uri,'media')]});
    this.panels.set(key,panel);
    panel.onDidDispose(()=>this.panels.delete(key));
    this.connect(panel,folder);
    panel.webview.html=modeling_html(panel.webview,vscode,extension_uri,t);
  }

  connect(panel,folder) {
    const {t}=this, view=panel.webview;
    let busy=false, disposed=false, pending, conflict;
    panel.onDidDispose(()=>{disposed=true;});
    // 新建或打开文件会切走编辑器；返回表单时再交付操作结果。
    const deliver=async()=>{
      const message=pending;
      if (!message || disposed || !panel.visible) return;
      pending=undefined;
      if (!await view.postMessage(message) && !pending) pending=message;
    };
    panel.onDidChangeViewState(deliver);
    view.onDidReceiveMessage(async message=>{
      if (message?.action==='ready') {
        await view.postMessage(form_context(folder,t));
        return deliver();
      }
      if (busy || !['browseFolder','open','openConflict','create','analyzeSource'].includes(message?.action)) return;
      busy=true;
      const existing=conflict;
      conflict=undefined;
      try {
        pending=await this.perform(folder,message,existing);
      } catch (error) {
        const result={type:'result',ok:false,message:error.message || t('文件操作失败。','File operation failed.')};
        if (message.action==='create' && error instanceof DiagramConflict) {
          const suggestion=await error.suggest(this.vscode);
          if (error.canOpen) conflict=error.uri;
          result.message=error.canOpen?t('同名图文件已存在。','A diagram with this name already exists.'):
            t('此名称已被占用，请选择其他文件名。','This name is in use. Choose a different filename.');
          result.conflict={suggestion,canOpen:error.canOpen};
        }
        pending=result;
      } finally {
        busy=false;
      }
      await deliver();
    });
  }

  async perform(folder,message,existing) {
    const {vscode,t}=this;
    if (message.action==='analyzeSource') {
      if (!folder) throw Error(t('请先打开 Zephyr 应用工作区。','Open a Zephyr application workspace first.'));
      if (!vscode.workspace.isTrusted) throw Error(t('请信任工作区后分析源码。','Trust the workspace to analyze source.'));
      if (!['activity','communication'].includes(message.kind)) throw Error(t('请选择活动图或通信图。','Choose an activity or communication diagram.'));
      await vscode.commands.executeCommand('zephyrWorkbench.openProgrammingStudio',folder,{sourceUml:message.kind});
      return {type:'result',ok:true,message:''};
    }
    if (message.action==='openConflict') {
      // The host retains the exact local or remote URI for one retry.
      if (!existing) throw Error(t('请重新检查文件名。','Check the filename again.'));
      await open_diagram(vscode,existing,false,t);
      return {type:'result',ok:true,message:t('已打开','Opened')+' · '+folder_text(existing)};
    } else if (message.action==='browseFolder') {
      const chosen=await browse_folder(vscode,folder,message.folder,t);
      if (chosen) return {type:'folder',value:folder_text(chosen)};
    } else {
      const file=message.action==='open' ? await open_existing(vscode,folder,t,message.folder) :
        await create_diagram(vscode,folder,message,t);
      if (file) return {type:'result',ok:true,message:t('已打开','Opened')+' · '+folder_text(file)};
    }
    return {type:'result',ok:true,message:''};
  }

  dispose() {
    for (const panel of this.panels.values()) panel.dispose();
  }
}

function register_uml_modeling(vscode,register,target,context) {
  const t=(zh,en)=>vscode.env.language.startsWith('zh') ? zh : en;
  const panels=new modeling_panels(vscode,context.extensionUri,t);
  context.subscriptions.push(panels);
  register('umlModeling',folder=>panels.show(folder?.scheme ? folder : target.folder()?.uri));
  register('previewUml',uri=>preview_model(vscode,uri?.scheme ? uri : vscode.window.activeTextEditor?.document.uri,t));
}

module.exports={modeling_panels,register_uml_modeling};
