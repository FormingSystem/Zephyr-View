'use strict';

const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createReadStream} = require('node:fs');
const {createHash} = require('node:crypto');
const run = require('node:util').promisify(require('node:child_process').execFile);
const {t,select} = require('./installationDialogs');
const {saveFileAs} = require('./fileDialogs');
const {installerHost} = require('./componentCatalog');
const {hostDownload,pythonSeries} = require('./hostDownloads');
const {findProgram} = require('./hostExecutables');
const {readHostPaths} = require('./windowsHostPaths');
const {downloadFile} = require('./downloadFile');

async function hostManager() {
  const release=process.platform==='linux'?await fs.readFile('/etc/os-release','utf8').catch(()=>''):'';
  const host=installerHost(process.platform,release);
  if(!host.manager)return host;
  const paths=await readHostPaths();
  const program=host.manager==='apt'?'apt-get':host.manager;
  const file=await findProgram(program,{systemPath:paths.path});
  return {...host,file};
}

async function hostState(s) {
  const {manager,file}=await hostManager();
  const hostManagerInfo=file?{name:manager==='winget'?'WinGet':manager,file}:undefined;
  const hostDownloads={};
  const [series]=pythonSeries(s.pythonMinimum);
  for(const name of [...require('./environment').programs,'winget']){
    if((name==='winget' && file) || (name==='python' && !series))continue;
    const asset=hostDownload(name,series);
    if(asset)hostDownloads[name]={filename:asset.filename,version:asset.version};
  }
  return {hostManager:hostManagerInfo,hostDownloads};
}

async function chooseSeries(s,automatic) {
  const series=pythonSeries(s.pythonMinimum);
  if(!series.length)throw Error(t('没有匹配的安装包，请选择本地解释器。','No matching installer. Choose a local interpreter.')+
    ' Python ≥ '+(s.pythonMinimum||'3'));
  if(automatic)return series[0];
  const title=t('选择 Python 版本','Choose Python version')+' · ≥ '+(s.pythonMinimum||'3');
  return select(title,series.map(value=>[value,'Python '+hostDownload('python',value).version+' · '+process.arch]));
}

async function transfer(asset,file) {
  const title=t('下载并验证','Download and verify')+' · '+asset.filename;
  return vscode.window.withProgress({title,location:vscode.ProgressLocation.Notification,cancellable:true},async(reporter,token)=>{
    const controller=new AbortController();
    const subscription=token.onCancellationRequested(()=>controller.abort());
    let last=0;
    try {
      await downloadFile(asset,file,{signal:controller.signal,onProgress(bytes,size){
        const next=size?Math.floor(bytes*100/size):Math.floor(bytes/1048576);
        if(next>last)reporter.report(size?{increment:next-last,message:next+'%'}:{message:next+' MiB'});
        last=next;
      }});
      return true;
    } catch(error) {
      if(controller.signal.aborted)return false;
      if(error.code==='EEXIST')throw Error(t('文件已存在，请另选保存位置。','File already exists. Choose a new destination.'));
      throw Error(t('下载或校验失败','Download or verification failed')+' · '+asset.filename+' · '+error.message);
    } finally {subscription.dispose();}
  });
}

async function saveDownload(s,name,current) {
  const series=name==='python'?await chooseSeries(s,false):undefined;
  if(!current() || (name==='python' && !series))return;
  const asset=hostDownload(name,series);
  if(!asset)return;
  const uri=await saveFileAs({title:t('保存安装包','Save package')+' · '+asset.version,
    defaultUri:vscode.Uri.file(path.join(os.homedir(),'Downloads',asset.filename))});
  if(!uri || !current())return;
  if(uri.scheme!=='file' || path.extname(uri.fsPath).toLowerCase()!==path.extname(asset.filename))
    throw Error(t('请保留原文件扩展名并选择本地目录。','Keep the original file extension and choose a local folder.'));
  if(!await transfer(asset,uri.fsPath) || !current())return;
  const show=t('在文件夹中显示','Show in folder');
  const open=t('打开安装包','Open installer');
  const choice=await vscode.window.showInformationMessage(t('下载完成，SHA-256 校验通过','Downloaded and verified SHA-256')+
    ' · '+uri.fsPath,show,...(name==='winget'?[open]:[]));
  if(choice===show)await vscode.commands.executeCommand('revealFileInOS',uri);
  if(choice===open && current())await vscode.env.openExternal(uri);
}

async function extractWindows(file,dir) {
  const program=path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script='$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.IO.Compression.FileSystem; '+
    '[IO.Compression.ZipFile]::ExtractToDirectory($env:ZV_ARCHIVE,$env:ZV_TOOLS)';
  await run(program,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:60000,env:{...process.env,ZV_ARCHIVE:file,ZV_TOOLS:dir}});
}

async function unpack(file,dir,name) {
  if(process.platform==='win32')await extractWindows(file,dir);
  else {
    await fs.mkdir(dir);
    if(file.endsWith('.zip'))await run('/usr/bin/unzip',['-q',file,'-d',dir],{timeout:60000});
    else await run('/usr/bin/tar',['-xzf',file,'-C',dir],{timeout:60000});
  }
  // Keep the whole verified tree, including adjacent runtime DLLs.
  const executable=process.platform==='win32'?name+'.exe':name;
  const queue=[dir];
  for(const parent of queue){
    for(const item of await fs.readdir(parent,{withFileTypes:true})){
      if(item.isDirectory())queue.push(path.join(parent,item.name));
      if(item.isFile() && item.name.toLowerCase()===executable)return path.join(parent,item.name);
    }
  }
  throw Error(t('安装包中没有找到程序','Executable missing from package')+' · '+name);
}

// Keep portable binaries only after verification and workspace activation.
// The system installer itself is discarded on completion, failure or cancel.
async function installDownload(context,name,series,current,apply,local) {
  const asset=hostDownload(name,series);
  if(!asset || name==='winget' || !current())return;
  const root=context.globalStorageUri;
  if(root.scheme!=='file')throw Error(t('需要本地存储目录','Local storage required'));
  await fs.mkdir(root.fsPath,{recursive:true});
  const dir=await fs.mkdtemp(path.join(root.fsPath,name+'-'+asset.version+'-'));
  let keep=false;
  try {
    const file=path.join(dir,asset.filename);
    if(local){
      await fs.copyFile(local,file,fs.constants.COPYFILE_EXCL);
      const hash=createHash('sha256');
      for await(const chunk of createReadStream(file))hash.update(chunk);
      if(hash.digest('hex')!==asset.sha256)
        throw Error(t('请使用与目录版本匹配的本地包','Choose the exact package in the catalog')+' · '+asset.filename+' · SHA-256');
    }else if(!await transfer(asset,file))return;
    if(!current())return;
    const archive=/\.(?:zip|tar\.gz)$/.test(asset.filename);
    const portable=archive || name==='wget';
    const exe=archive?await unpack(file,path.join(dir,'bin'),name):file;
    if(archive)await fs.unlink(file);
    if(!current())return;
    const ok=await apply(exe,portable);
    keep=portable && ok;
    return ok;
  } finally {
    if(!keep)await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

module.exports={hostState,hostManager,chooseSeries,saveDownload,installDownload};
