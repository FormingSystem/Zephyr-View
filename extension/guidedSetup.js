'use strict';

const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs/promises');
const execute = require('node:util').promisify(require('node:child_process').execFile);
const {t,select,checkout} = require('./installationDialogs');
const {install_one,with_install_lock} = require('./componentInstall');
const {useInstalled,compiler_choices} = require('./environment');
const {usableProgram} = require('./hostExecutables');
const {isZephyrSource} = require('./discoverLocations');

const sdk='ZEPHYR_SDK_INSTALL_DIR', source='ZEPHYR_BASE';
const targetTools=['dtc','gperf'];
const hostTools=['git','cmake','ninja','python',...targetTools];
function label(id){
  switch(id){
    case 'dependencies':return t('Zephyr 的 Python 依赖','Zephyr Python dependencies');
    case source:return t('Zephyr 源码','Zephyr source');
    case sdk:return 'Zephyr SDK';
    case 'git':return 'Git';
    case 'python':return 'Python';
    case 'cmake':return 'CMake';
    case 'ninja':return 'Ninja';
    default:return id;
  }
}
const fileExists=async file=>!!file && (await fs.stat(file).catch(()=>undefined))?.isFile();

async function inspect(s) {
  const tools={};
  await Promise.all([...hostTools,'west'].map(async name=>{
    const file=s.tools[name];
    tools[name]=!s.invalidTools?.includes(name) && !!file && await usableProgram(file,name,process.env,process.platform);
  }));
  const base=checkout(s);
  const requirements=base && path.join(base,'scripts','requirements-base.txt');
  const hasRequirements=await fileExists(requirements);
  let python={};
  if(tools.python){
    const args=[path.join(__dirname,'install_python.py'),'--inspect',...(hasRequirements?[requirements]:[])];
    try{python=JSON.parse((await execute(s.tools.python,args,{timeout:10000,windowsHide:true})).stdout);}
    catch{ /* Keep undetermined dependencies available for user selection. */ }
  }
  const cache=s.setup.cacheStatus==='current'?s.target?.cache:new Map();
  const sdkRoot=s.environment[sdk] || cache?.get(sdk);
  const sdkFound=await fileExists(sdkRoot && path.join(sdkRoot,'sdk_version'));
  const sourceFound=!!base && await isZephyrSource(base);
  for(const name of targetTools){
    const cached=cache?.get(name.toUpperCase());
    if(!tools[name] && cached && path.isAbsolute(cached))tools[name]=await fileExists(cached);
  }
  const makeProgram=cache?.get('CMAKE_MAKE_PROGRAM');
  const generator=cache?.get('CMAKE_GENERATOR') || s.setup.westGenerator || s.environment.CMAKE_GENERATOR;
  const validMakeProgram=makeProgram && path.isAbsolute(makeProgram) && await fileExists(makeProgram);
  return {tools,python,hasRequirements,sdkFound,sourceFound,generator,validMakeProgram};
}

function missingComponents(s,method,facts) {
  const {tools,python,sourceFound,hasRequirements}=facts;
  const west=method==='west';
  const items=[];
  const add=(id,description,picked=true)=>items.push({id,label:label(id),description,picked});
  if(!tools.git && (west || !sourceFound))add('git',t('用于获取源码和仓库模块','Used to fetch source and repository modules'),west);
  if(!tools.cmake)add('cmake',t('配置和构建','Configure and build'));
  if(!tools.ninja && !facts.validMakeProgram && /^Ninja(?: Multi-Config)?$/i.test(facts.generator || 'Ninja'))
    add('ninja',t('当前构建生成器','Current build generator'));
  if(!tools.python || python.venv===false)add('python',!tools.python?t('运行 Zephyr 构建脚本','Run Zephyr build scripts'):
    t('当前解释器缺少可用的 venv/pip','Current interpreter lacks venv/pip support'),!tools.python || west);
  if(west && !tools.west)add('west',t('所选构建方式','Selected build method'));
  if(!sourceFound)add(source,t('选择本地源码或获取官方仓库','Select local source or acquire the official checkout'));
  const missing=python.missing?.filter(name=>west || name.toLowerCase()!=='west');
  if((hasRequirements || !sourceFound) && missing?.length!==0){
    const detail=missing?.length?missing.join(', '):t('按源码的 requirements-base.txt 检查','Check requirements-base.txt from the checkout');
    add('dependencies',west?detail:detail+' · '+t('完整清单可能包含 west','The full list may include west'),west);
  }
  if(suggestSdk(s,facts)){
    const variant=s.compilerChoices?.variant || s.environment.ZEPHYR_TOOLCHAIN_VARIANT;
    const description=variant==='zephyr/llvm' ? 'LLVM · Clang' :
      s.compilerChoices?.triplet || t('使用 Zephyr SDK 的工具链','Toolchain using the Zephyr SDK');
    add(sdk,description,!!s.setup.board);
  }
  for(const id of targetTools)if(!tools[id])add(id,t('按目标需要选用','Optional for targets that use this tool'),false);
  return items;
}

function suggestSdk(s,facts){
  const compiler=s.compilerChoices || {};
  const variant=compiler.variant || s.environment.ZEPHYR_TOOLCHAIN_VARIANT;
  if(compiler.mode!=='sdk' && !/^zephyr(?:\/|$)/.test(variant || ''))return false;
  if(compiler.configured || s.environment.CROSS_COMPILE ||
    compiler.requestedDefinitions?.some(item=>/^(?:CMAKE_(?:TOOLCHAIN_FILE|C_COMPILER)|CROSS_COMPILE)(?::[^=]+)?=/.test(item)))return false;
  const family=variant?.split('/')[1];
  if(compiler.options?.some(o=>o.source==='sdk' && (!family || o.family===family)))return false;
  return !facts.sdkFound || compiler.reason==='unsupported' || !!compiler.triplet;
}

/** A new checkout can raise the Python minimum and change the required packages. */
function recheckRuntime(steps,index,rows){
  const runtime=new Set(['python','west','dependencies']);
  const required=rows.filter(row=>runtime.has(row.id));
  const later=steps.slice(index+1).filter(row=>!runtime.has(row.id));
  steps.splice(index+1,steps.length,...required,...later);
}

/** Recheck after each action. A custom selection must never grow after confirmation. */
async function applySelected(items,read,apply,current,{quick=false,progress}={}) {
  const steps=items.slice();
  let state=await read();
  for(const [i,item] of steps.entries()){
    if(!current() || !state)return steps.slice(i);
    progress?.report({message:t('步骤 ','Step ')+(i+1)+'/'+steps.length+' · '+item.label});
    if(state.rows.some(row=>row.id===item.id)){
      if(!await apply(item.id,state))return steps.slice(i);
      state=await read();
      if(!current() || !state || state.rows.some(row=>row.id===item.id))return steps.slice(i);
    }
    if(quick && item.id===source)recheckRuntime(steps,i,state.rows);
  }
  return [];
}

function recommended(rows,method){
  const needsSource=rows.some(row=>row.id===source);
  const steps=rows.filter(({id,picked})=>picked || id==='python' || id==='dependencies' || (needsSource && id==='git'));
  // Direct CMake can inspect the checkout first. west init needs Python to run.
  if(needsSource && method!=='west'){
    const python=steps.findIndex(row=>row.id==='python');
    if(python>=0){
      const checkout=steps.splice(steps.findIndex(row=>row.id===source),1);
      steps.splice(python,0,...checkout);
    }
  }
  return steps;
}

function setupDetail(s,method,rows){
  const names=new Set(rows.map(row=>row.id));
  const lines=[rows.map(row=>row.label).join(t('、',', '))];
  if(names.has(source) || hostTools.some(name=>names.has(name))){
    lines.push(t('使用系统包管理器和默认位置，可能联网、修改 PATH 或请求管理员权限。',
      'The package manager uses default locations and may access the network, update PATH or request administrator privileges.'));
    if(process.platform==='win32')lines.push(t('包管理器不可用时，优先下载并校验安装包的哈希值。部分安装程序需要按提示完成。',
      'If no package manager is available, direct downloads with verified hashes are preferred. Some installers require your input.'));
  }
  if(names.has(source))lines.push(t('获取源码后重新核对 Python 版本，按需补齐解释器和依赖。',
    'After acquiring the checkout, recheck its Python requirement and install a compatible interpreter and packages if needed.'));
  if(names.has(source) || names.has('west') || names.has('dependencies')){
    lines.push(t('使用或创建工作区专用的 .venv，通过 pip 联网安装依赖。',
      'Use or create the workspace .venv and install packages online with pip.'));
    if(method!=='west' && names.has('dependencies'))lines.push(t('源码的依赖清单可能包含 west。','The checkout requirements may include west.'));
  }
  if(names.has(source) || names.has(sdk))lines.push(t('获取源码或 SDK 时可能需要选择版本和目录。','You may need to select a version and directory for the checkout or SDK.'));
  if(s.invalidTools?.some(name=>names.has(name)))lines.push(t('手动指定的工具不可用时，请重新选择。','You will be asked to replace unavailable tool overrides.'));
  return lines.join('\n\n');
}

async function customize(items,method,current){
  const selected=await vscode.window.showQuickPick(items,{canPickMany:true,
    title:t('补齐缺失组件','Set up missing components')+' · '+method,
    placeHolder:t('勾选要安装或配置的组件，已有组件会自动跳过','Select components to install or configure. Existing components are skipped.')});
  if(!selected?.length || !current())return;
  const ids=new Set(selected.map(row=>row.id));
  const rows=items.filter(row=>ids.has(row.id));
  const route=rows.some(row=>hostTools.includes(row.id))?await select(t('主机工具安装方式','Host tool installation'),[
    ['auto',t('使用可用的软件包管理器和默认位置','Use the available package manager and default locations')],
    ['custom',t('逐项选择已有程序、本地安装包或安装位置','Choose existing programs, local installers or locations individually')]
  ]):'custom';
  if(!route || !current())return;
  if(route==='auto'){
    const names=rows.filter(row=>hostTools.includes(row.id)).map(row=>row.label).join(', ');
    const accept=t('安装主机工具','Install host tools');
    const detail=names+'\n'+t('使用宿主机的软件包管理器及默认目录，可能需要联网或管理员授权。系统缺少包管理器时可选本地文件。',
      'Use the host package manager and its default directories. It may use the network or request administrator access. A local installer can be selected when a manager is unavailable.');
    if(await vscode.window.showInformationMessage(accept,{modal:true,detail},accept)!==accept || !current())return;
  }
  return {rows,automatic:route==='auto'};
}

async function guide(context,s,method,refresh,current,quick) {
  async function state(snapshot) {
    if(!current() || !snapshot)return;
    // The workspace tab intentionally skips the Build page compiler scan.
    // Resolve it here only when the user asks for a setup plan.
    const [facts,compilerChoices]=await Promise.all([
      inspect(snapshot),snapshot.compilerChoices || compiler_choices(context,snapshot)
    ]);
    snapshot={...snapshot,compilerChoices};
    return {snapshot,facts,rows:missingComponents(snapshot,method,facts)};
  }
  const initial=await state(s);
  if(!current() || !initial)return;
  const defaults=quick?recommended(initial.rows,method):initial.rows;
  if(!defaults.length){
    const message=initial.rows.length?t('基础组件已就绪。其他可选组件可通过“自定义补齐…”选择。',
      'Base components are ready. Use Choose components… for optional tools.'):
      t('已检测到当前构建方式所需的基础组件。','The base components for this build method were detected.');
    void vscode.window.showInformationMessage(message);
    return;
  }
  let plan;
  if(quick){
    const start=t('开始搭建','Start setup');
    const detail=setupDetail(s,method,defaults);
    const answer=await vscode.window.showInformationMessage(t('一键搭建','Quick setup')+' · '+method,{modal:true,detail},start);
    if(answer!==start || !current())return;
    plan={rows:defaults,automatic:true};
  }else plan=await customize(initial.rows,method,current);
  if(!plan || !current())return;
  async function apply(id,{snapshot,facts}){
    const automatic=plan.automatic && (quick || hostTools.includes(id)) && !snapshot.invalidTools?.includes(id);
    if(id!==source)return install_one(context,snapshot,id,current,{guided:true,automatic,activeVenv:facts.python.activeVenv});
    try{
      const root=await require('./sourceSetup').acquireSource(snapshot,method,current);
      if(!root || !current())return false;
      await useInstalled(context,snapshot.folder,{[source]:root});
      return true;
    }catch(error){
      if(current())void vscode.window.showErrorMessage(error.message);
      return false;
    }
  }
  async function run(progress,token){
    // Finish recording any in-flight installation before honoring cancellation.
    const active=()=>current() && !token?.isCancellationRequested;
    const read=async()=>active()?state(await refresh()):undefined;
    const remaining=await applySelected(plan.rows,read,apply,active,{quick,progress});
    if(!token?.isCancellationRequested)return remaining;
  }
  const remaining=quick?await vscode.window.withProgress({
    title:t('一键搭建','Quick setup'),location:vscode.ProgressLocation.Notification,cancellable:true
  },run):await run();
  if(remaining && current()){
    const message=remaining.length?t('待处理：','Still to set up: ')+remaining.map(row=>row.label).join(', '):
      t('已重新检测选中的组件。','The selected components were verified.');
    void vscode.window.showInformationMessage(message);
  }
}

function installMissing(context,s,method,refresh,current,{quick=false}={}) {
  return with_install_lock(s.folder,()=>guide(context,s,method,refresh,current,quick));
}
module.exports={installMissing,missingComponents,applySelected};
