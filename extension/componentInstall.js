'use strict';

const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {sources,hostPlan,systemPackage,localPackage,venvBinary} = require('./componentCatalog');
const {verifyHost} = require('./verifyHost');
const {hostManager,chooseSeries,saveDownload,installDownload} = require('./hostProvision');
const {hostDownload,pythonSeries} = require('./hostDownloads');
const {verifyPython} = require('./pythonDiscovery');
const {t,exists,directory,select,checkout,destination} = require('./installationDialogs');
const {taskEnvironment} = require('./buildSetup');
const {useInstalled} = require('./environment');
const {sdkPlan} = require('./sdkInstall');
const {pickFile} = require('./fileDialogs');
const busy = new Set();
const source = name => Object.hasOwn(sources,name) && vscode.env.openExternal(vscode.Uri.parse(sources[name]));
const official = t('打开官方下载页','Open official download page');

async function pythonPlan(s,name,activeVenv,automatic) {
  if(!s.tools.python)throw Error(t('请先安装或选择 Python 解释器','Install or select a Python interpreter first'));
  const requirements=name==='dependencies'&&checkout(s)&&path.join(checkout(s),'scripts','requirements-base.txt');
  if(name==='dependencies' && (!requirements || !await exists(requirements)))throw Error(t('请先配置包含 scripts/requirements-base.txt 的 Zephyr 源码目录','Select a Zephyr checkout containing scripts/requirements-base.txt first'));
  const target=path.join(s.folder.uri.fsPath,'.venv');
  const inWorkspace=activeVenv && !path.relative(target,activeVenv);
  const managed=automatic && (inWorkspace || !await exists(target));
  const mode=managed?'online':await select(t('安装 Python 包','Install Python packages'),[
    ['offline',t('本地 wheel 包目录（离线）','Local wheel directory (offline)')],
    ['online',t('从当前 pip 软件源安装','Install from the configured pip package index')] ]);
  if(!mode)return;
  const wheels=mode==='offline' && await directory(s,t('选择包含 .whl 的目录','Choose a directory containing .whl files'));
  if(mode==='offline'&&!wheels)return;
  const scope=managed?(inWorkspace?'active':'new'):await select(t('Python 虚拟环境','Python virtual environment'),[
    ...(activeVenv?[['active',t('使用当前虚拟环境','Use the current virtual environment')+' · '+activeVenv]]:[]),
    ['new',t('创建新环境','Create a new environment')],['existing',t('更新已有虚拟环境','Update an existing virtual environment')] ]);
  if(!scope)return;
  const location=managed?target:scope==='active'?activeVenv:scope==='new'?await destination(s,'.venv'):await directory(s,t('选择包含 pyvenv.cfg 的目录','Choose a directory containing pyvenv.cfg'));
  if(!location)return;
  if(scope!=='new' && !await verifyPython(venvBinary(location,'python'),s.pythonMinimum))
    throw Error(t('请选择 Python 版本兼容的虚拟环境。','Choose a virtual environment with a compatible Python version.')+' Python ≥ '+(s.pythonMinimum||'3'));
  const args=[path.join(__dirname,'install_python.py'),'--destination',location];
  if(scope!=='new')args.push('--existing');
  if(wheels)args.push('--wheels',wheels);
  if(requirements)args.push('--requirements',requirements);
  return {steps:[{program:s.tools.python,args}],managed,venv:location,patch:{python:venvBinary(location,'python')},
    detail:[requirements||'west',wheels||t('使用已配置的软件源（联网）','Use configured package index (network)'), '→ '+location].join('\n')};
}

async function hostInstaller(s,name,automatic,current) {
  const {manager,formats:installers,help,file}=await hostManager();
  const windows=manager==='winget';
  const python=(windows || manager==='brew') && name==='python';
  const series=python?pythonSeries(s.pythonMinimum)[0]:undefined;
  const executable=hostPlan(name,manager,undefined,series) && file;
  const asset=(!python || series) && hostDownload(name,series);
  const archive=asset && /\.(?:tar\.gz|zip)$/.test(asset.filename);
  const formats=archive?[...installers,path.extname(asset.filename).slice(1)]:installers;
  const direct=asset && (windows || archive || name==='python');
  if(automatic && executable)return packageInstaller(s,name,manager,executable,true,windows?series:undefined);
  if(automatic && direct)return {download:true,series};
  const choices=[];
  if(executable)choices.push(['package',t('用软件包管理器安装','Install with package manager')+' · '+manager]);
  if(direct)choices.push(['download',t('下载、校验并安装…','Download, verify and install…')]);
  if(formats.length)choices.push(['local',t('打开本地安装包','Open a local installer')+' (.'+formats.join(', .')+')…']);
  choices.push(['existing',t('选择已有程序…','Select an existing executable…')]);
  choices.push(['official',official]);
  if(help && !file)choices.push(['manager',windows?t('下载 WinGet…','Download WinGet…'):t('查看 Homebrew 安装说明 ↗','View Homebrew instructions ↗')]);
  const mode=await select(name,choices);
  if(!mode)return;
  if(mode==='local')return localInstaller(s,name,formats);
  if(mode==='existing'){
    const file=await pickFile({defaultUri:s.folder.uri,title:name});
    if(!file)return;
    return {steps:[],host:{name,file:file.fsPath},detail:file.fsPath};
  }
  if(mode==='official'){await source(name);return;}
  if(mode==='manager'){
    if(windows)await saveDownload(s,'winget',current);
    else await vscode.env.openExternal(vscode.Uri.parse(help));
    return;
  }
  const pickSeries=python && (windows || mode==='download');
  const selected=pickSeries?await chooseSeries(s,false):undefined;
  if(pickSeries && !selected)return;
  if(mode==='download')return {download:true,series:selected};
  return packageInstaller(s,name,manager,executable,false,selected);
}

async function packageInstaller(s,name,manager,executable,defaults,series) {
  let location;
  if(!defaults && manager==='winget'&&['cmake','git','python'].includes(name)){
    const mode=await select(t('安装路径','Installation location'),[['default',t('使用安装程序默认位置','Installer default')],['custom',t('选择安装位置','Choose installation location')] ]);
    if(!mode)return;
    if(mode==='custom'){location=await destination(s,name);if(!location)return;}
  }
  const plan=hostPlan(name,manager,location,series);
  plan.program=executable;
  const step=['apt','dnf'].includes(manager)?systemPackage(plan,process.getuid()===0):plan;
  return {steps:[step],managed:true,host:{name,location,series,brew:manager==='brew'?executable:undefined},detail:[step.program+' '+step.args.join(' '),
    t('宿主机软件包管理器将联网安装，可能修改 PATH 并请求管理员授权。','The host package manager downloads packages and may update PATH or request administrator approval.')].join('\n')};
}

async function localInstaller(s,name,formats){
  const uri=await pickFile({defaultUri:s.folder.uri,title:t('选择此工具的官方安装包','Choose the official installer for this tool'),filters:{[name]:formats}});
  if(!uri)return;
  const extension=path.extname(uri.fsPath).slice(1).toLowerCase();
  if(!formats.includes(extension))throw Error(t('安装包格式与宿主机不匹配','Installer format does not match the host'));
  if(['zip','gz'].includes(extension) || (name==='wget' && extension==='exe'))
    return {download:true,local:uri.fsPath};
  const step=localPackage(uri.fsPath,extension,process.getuid?.()===0);
  if(extension==='dmg')return {steps:[step],diskImage:true,detail:[uri.fsPath,
    t('打开磁盘映像，按映像中的说明安装。','Open the disk image and follow the installation instructions inside.')].join('\n')};
  return {steps:[step],host:{name},detail:[uri.fsPath,
    t('运行所选的本地安装程序。安装位置、联网行为和权限请求由该程序控制。','Run the selected local installer. It controls destination, network access and permission requests.')].join('\n')};
}

function osHost(){
  const os=require('node:os');
  return os.hostname()+' · '+os.platform()+' / '+os.machine();
}

async function runStep(folder,env,title,step,successCodes=[0]) {
  const id=randomUUID(),definition={type:'zephyrProvision',id};
  const task=new vscode.Task(definition,folder,title,'Zephyr',new vscode.ProcessExecution(step.program,step.args,{cwd:step.cwd||folder.uri.fsPath,env:{...env,...step.env}}));
  task.presentationOptions={reveal:vscode.TaskRevealKind.Always,panel:vscode.TaskPanelKind.Dedicated};
  const code = await require('./taskCompletion').executeAndWait(task);
  if (code === undefined) throw Error(t('任务已结束，未收到退出码','Task ended without an exit code'));
  if (!successCodes.includes(code)) throw Error(title+' · '+t('退出码','Exit code')+' '+code);
  return code;
}

async function with_install_lock(folder,work) {
  const key=folder.uri.toString();
  if(busy.has(key)){void vscode.window.showInformationMessage(t('工作区已有安装任务','An installation is already active in this workspace'));return;}
  busy.add(key);
  try{return await work();}finally{busy.delete(key);}
}

async function install_one(context,s,name,current,options={}) {
  if(!Object.hasOwn(sources,name) || !current())return;
  try{
    const plan=options.plan || (name==='ZEPHYR_SDK_INSTALL_DIR'?await sdkPlan(context,s):
      ['west','dependencies'].includes(name)?await pythonPlan(s,name,options.activeVenv,options.automatic):await hostInstaller(s,name,options.automatic,current));
    if(!plan)return;
    if(plan.download){
      return await installDownload(context,name,plan.series,current,(file,portable)=>{
        const steps=portable?[]:[localPackage(file,path.extname(file).slice(1),false)];
        const host={name,series:plan.series,file:portable?file:undefined,expectedVersion:hostDownload(name,plan.series).version};
        return install_one(context,s,name,current,{...options,plan:{steps,host,managed:true,detail:plan.local||file}});
      },plan.local);
    }
    const accept=plan.diskImage?t('打开映像','Open disk image'):plan.steps.length?t('安装','Install'):t('用于此工作区','Use in this workspace');
    if(!current())return;
    if(!(options.automatic && plan.managed) &&
      await vscode.window.showInformationMessage(name,{modal:true,detail:osHost()+'\n'+plan.detail},accept)!==accept)return;
    if(!current())return;
    const env=taskEnvironment(context,s);
    if(plan.newLocation && await exists(plan.newLocation))throw Error(t('安装目录已存在，请重新选择','The installation directory already exists. Choose a new location.')+' · '+plan.newLocation);
    for(const step of plan.steps){
      if(!current())return;
      await runStep(s.folder,env,name,step);
    }
    if(!current())return;
    if(plan.diskImage){
      void vscode.window.showInformationMessage(t('完成映像中的安装后，可在工具行选择已有程序。','After installing from the image, select the executable in the tool row.'));
      return;
    }
    if(plan.host){
      const tool=await verifyHost(plan.host,env,s.pythonMinimum);
      if(!current())return;
      if(!tool){
        void vscode.window.showWarningMessage(t('未选定可用程序，请选择本地文件或重新检测。','No compatible executable selected. Browse for a local file or detect again.')+
          (name==='python'?' Python ≥ '+(s.pythonMinimum||'3'):'')+
          (plan.host.location?' · '+plan.host.location:''));
        return;
      }
      await useInstalled(context,s.folder,{[name]:tool.file});
      if(!options.guided)void vscode.window.showInformationMessage(tool.version+' · '+tool.file);
      return true;
    }
    if(plan.sdkVersion){
      const actual=await fs.readFile(path.join(plan.patch.ZEPHYR_SDK_INSTALL_DIR,'sdk_version'),'utf8');
      if(actual.trim()!==plan.sdkVersion)throw Error(t('所选目录中的 SDK 版本与安装计划不符','The SDK version in the selected directory differs from the install plan'));
    }
    if(plan.venv){
      if(!await verifyPython(plan.patch.python,s.pythonMinimum))throw Error(t('虚拟环境中的 Python 不兼容。','The virtual environment Python is incompatible.'));
      if(await exists(venvBinary(plan.venv,'west')))plan.patch.west=venvBinary(plan.venv,'west');
    }
    if(!current())return;
    if(plan.patch)await useInstalled(context,s.folder,plan.patch);
    if(!options.guided)void vscode.window.showInformationMessage(t('完成','Completed')+' · '+name);
    return true;
  }catch(error){
    if(await vscode.window.showErrorMessage(error.message,official)===official)await source(name);
  }
}
async function install(context,s,name,current) {
  if(!s.folder || !current())return;
  return with_install_lock(s.folder,()=>install_one(context,s,name,current));
}
module.exports={source,install,install_one,with_install_lock,runStep,verifyHost};
