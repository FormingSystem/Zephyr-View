'use strict';
const setupViews=(()=>{
  let data,group=0;
  const expanded_prefixes = new Map();
  const sections=()=>[
    [tr('主机工具','Host tools'),data.hostPrograms.filter(name=>!['python','west'].includes(name))],
    [tr('Python 环境','Python environment'),['python','west']],
    [tr('源码与工具链','Source and toolchain'),['ZEPHYR_BASE','ZEPHYR_TOOLCHAIN_VARIANT']],
    [tr('探针与驱动','Probes and drivers'),[]]
  ];
  const variable=name=>data.environmentRows.find(field=>field.name===name);
  const invalid=name=>data.invalidTools?.includes(name);
  const usable=name=>!invalid(name)&&Boolean(data.tools[name]);
  const disabledActions=()=>!data.folder||!data.trusted||data.busy;
  function value(name){
    const field=variable(name);
    return data.tools[name]??field?.value??field?.cached;
  }
  function origin(name){
    const field=variable(name);
    if(field?.value!==undefined)return environment_value_origin(field.source);
    if(field?.cached!==undefined)return tr('进程未设置','Unset in process')+' · CMakeCache.txt';
    if(data.overrides.includes(name)||data.toolOrigins?.[name]==='override')return environment_value_origin('override');
    switch(data.toolOrigins?.[name]){
      case 'venv':return tr('项目虚拟环境','Project virtual environment');
      case 'sdk':return 'Zephyr SDK';
      case 'directory':return tr('工具搜索目录','Tool search directory');
      case 'path':return tr('继承的 PATH','Inherited PATH');
      case 'systemPath':return tr('最新的系统或用户 PATH','Updated PATH');
      case 'registered':return tr('系统登记的安装位置','Registered installation');
      case 'platform':return tr('系统默认位置','System location');
    }
    return data.tools[name]?tr('本机发现','Discovered'):'';
  }
  function variantSelect(field, disabled) {
    const variants = new Set(data.variants);
    if (field?.value) variants.add(field.value);
    const options = [...variants].map(v => '<option' + (v === field?.value ? ' selected' : '') + '>' + esc(v) + '</option>');
    return '<select id="variant-select" aria-label="ZEPHYR_TOOLCHAIN_VARIANT"' + (disabled ? ' disabled' : '') +
      '><option value="">' + tr('自动选择','Automatic selection') + '</option>' + options.join('') + '</select>';
  }
  function pythonSelect(){
    const choices=(data.pythonChoices||[]).filter(choice=>choice.file!==data.tools.python);
    if(!choices.length)return '';
    const label=tr('选择兼容的解释器','Choose interpreter');
    const options=choices.map(({file,version})=>'<option value="'+esc(file)+'">'+
      esc('Python '+version+' · '+ZephyrPathDisplay.path(file))+'</option>');
    return '<select id="python-select" aria-label="'+label+'"'+(disabledActions()?' disabled':'')+'>'+
      '<option value="">'+label+' ('+choices.length+')</option>'+options.join('')+'</select>';
  }
  function pythonField(){
    const ready=usable('python');
    const version=data.pythonVersion;
    const status=ready?tr('已识别','Detected'):version?tr('版本不兼容','Incompatible version'):
      invalid('python')?tr('解释器不可用','Interpreter unavailable'):tr('未找到','Not found');
    const file=data.invalidToolPaths?.python||data.tools.python;
    const minimum=data.pythonMinimum;
    const requirement=minimum?tr('需要 Python '+minimum+' 或更高版本。','Requires Python '+minimum+' or later.'):'';
    const hint=ready?'':tr('请选择兼容的解释器或安装 Python。','Select a compatible interpreter or install Python.');
    const disabled=disabledActions();
    const actions=pythonSelect()+b(tr('选择本地文件…','Browse…'),'setup:edit:python','plain','folder',disabled)+
      installActions('python',disabled)+(data.overrides.includes('python')?
        b(tr('恢复继承','Inherit'),'setup:inherit:python','plain','',disabled):'');
    return environmentField('Python',ZephyrPathDisplay.path(file),origin('python'),actions,
      badge([status,version].filter(Boolean).join(' · '),ready?'':'warn'),[requirement,hint].filter(Boolean).join(' '));
  }
  function entry(name){
    if(name==='python')return pythonField();
    const v=value(name),override=data.overrides.includes(name);
    const field=variable(name),cacheOnly=field?.value===undefined&&field?.cached!==undefined;
    const label=name;
    const source=origin(name);
    const variant=name==='ZEPHYR_TOOLCHAIN_VARIANT';
    const disabled=disabledActions();
    const directory=field?.toolchainDirectory || ['ZEPHYR_BASE','ZEPHYR_SDK_INSTALL_DIR','TOOLCHAIN_ROOT'].includes(name);
    const manual=directory?b(tr('输入路径…','Enter path…'),'setup:path:'+name,'plain','',disabled):'';
    const installable=data.hostPrograms.includes(name)||name==='ZEPHYR_SDK_INSTALL_DIR';
    const sourceAction=name==='ZEPHYR_BASE'?b(tr('获取源码…','Get source…'),'setup:acquireSource','plain','',disabled):'';
    const actions=(variant?variantSelect(field,disabled):b(tr('配置','Configure'),'setup:edit:'+name,'plain','',disabled))+manual+sourceAction+sdkAction(name)+
      (installable?installActions(name,disabled):'')+(override?b(tr('恢复继承','Inherit'),'setup:inherit:'+name,'plain','',disabled):'');
    if(invalid(name)){
      const path=ZephyrPathDisplay.path(data.invalidToolPaths?.[name]||v);
      const hint=tr('请重新选择可执行文件，或恢复继承后重新检测。',
        'Choose an executable or restore inheritance to detect the tool again.');
      return environmentField(label,path,source,actions,badge(tr('路径不可用','Path unavailable'),'warn'),hint);
    }
    const status=cacheOnly?tr('构建缓存','Build cache'):v?tr('已识别','Detected'):variant?tr('自动','Automatic'):
      data.hostPrograms.includes(name)?tr('未找到','Not found'):tr('未指定','Unset');
    const display = variant && !cacheOnly ? undefined : data.tools[name] ? ZephyrPathDisplay.path(v) : v;
    const note=variant?tr('在构建页核对当前目标可用的编译器。',
      'Check available compilers for this target on the Build page.'):toolchain_directory_hint(field);
    return environmentField(label,display||undefined,source,actions,badge(status,v?'':'neutral'),note);
  }
  function hostAction(action,label,description,title,icon=''){
    return '<button class="plain host-action" data-act="setup:'+esc(action)+'"'+
      ' aria-label="'+esc(description)+'" title="'+esc(title)+'"'+(disabledActions()?' disabled':'')+'>'+
      icon+esc(label)+'</button>';
  }
  function sdkAction(name){
    const file=data.sdkTools?.[name];
    if(!file||data.toolOrigins?.[name]==='sdk'||data.tools[name]===file)return '';
    return hostAction('useSdkTool:'+name,tr('使用 SDK 版本…','Use SDK version…'),
      tr('使用 SDK 中的 '+name,'Use '+name+' from the SDK'),ZephyrPathDisplay.path(file));
  }
  function downloadAction(name){
    const download=data.hostDownloads?.[name];
    if(!download)return '';
    const tool=name==='winget'?'WinGet':name;
    const label=name==='winget'?tr('下载 WinGet…','Download WinGet…'):tr('下载…','Download…');
    const description=tr('下载 ','Download ')+tool;
    const title=[description,download.version,download.filename].filter(Boolean).join(' · ');
    return hostAction('downloadComponent:'+name,label,description,title,
      '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>');
  }
  function installActions(name,disabled){
    return downloadAction(name)+b(tr('安装…','Install…'),'setup:installComponent:'+name,'plain','',disabled)+
      b(tr('官方来源','Official source'),'setup:componentSource:'+name,'plain','external');
  }
  function hostShortcuts(){
    const manager=data.hostManager;
    const status=manager?'<small title="'+esc(ZephyrPathDisplay.path(manager.file))+'">'+
      esc(tr('已识别 '+manager.name,manager.name+' detected'))+'</small>':downloadAction('winget');
    return '<div class="actions host-shortcuts">'+status+
      b(tr('从 SDK 获取…','From SDK…'),'setup:sdkHostTools','plain','modules',disabledActions())+
      b(tr('工具搜索目录…','Tool search directories…'),'setup:toolDirectories','plain','folder',disabledActions())+'</div>';
  }
  function runtimeVariable(field){
    const {name,value,source,cached,cacheKey,matches}=field;
    const shown=text=>text===''?tr('（空字符串）','(empty string)'):text;
    const recorded='CMakeCache.txt · '+cacheKey;
    if(value===undefined)return environmentField(name,shown(cached),recorded,'','',tr('进程未设置','Unset in process'));
    const same=matches&&source!=='cache'?tr('与构建缓存一致','Matches build cache'):'';
    const current=environmentField(name,shown(value),environment_value_origin(source),'','',same);
    if(cached===undefined||matches)return current;
    return current+environmentField(cacheKey,shown(cached),recorded,'','',tr('上次配置值','Last configured value'));
  }
  function processVariables(fields,cacheStatus){
    const visible=fields.filter(f=>f.value!==undefined||f.cached!==undefined);
    const unset=fields.filter(f=>f.value===undefined&&f.cached===undefined);
    const missing=unset.length?'<details class="detected-modules"><summary>'+
      tr('未设置的变量','Unset variables')+' · '+unset.length+'</summary><div class="environment-field"><div>'+
      unset.map(f=>'<code>'+esc(f.name)+'</code>').join(' · ')+'</div></div></details>':'';
    const empty=tr('当前构建环境和缓存中均未发现这些变量的值。','No values were found in the build environment or cache.');
    const notes={
      conflict:tr('缓存属于其他构建目标','Cache belongs to another target'),
      unknown:tr('缓存缺少目标信息','Cache target is unidentified')
    };
    return panel(tr('构建进程环境','Build environment'),(visible.map(runtimeVariable).join('')||wrap(empty))+missing,
      (notes[cacheStatus]?'<small>'+notes[cacheStatus]+'</small>':'')+
      (data.trusted&&data.folder&&data.environmentRegistration?
        b(tr('注册环境变量…','Register variable…'),'setup:registerEnvironment','plain'):''));
  }
  function environment(s){
    data=s;
    const groups=sections(),[title,names]=groups[group];
    const nav=groups.map(([label,entries],i)=>'<button data-act="setup:group:'+i+'" aria-pressed="'+(group===i)+'"><strong>'+esc(label)+'</strong>'+(i<2?'<small>'+entries.filter(usable).length+' / '+entries.length+'</small>':'')+'</button>').join('');
    let content=names.map(entry).join('');
    const shortcuts=group===0?hostShortcuts():'';
    if(group===1)content+=environmentField(tr('Zephyr 构建依赖','Zephyr build dependencies'),'scripts/requirements-base.txt','',
      installActions('dependencies',!s.folder||!s.trusted||s.busy));
    if(group===2){
      const active = s.environmentRows.find(field => field.toolchainDirectory === 'active');
      if (active) content += entry(active.name);
      content += entry('ZEPHYR_SDK_INSTALL_DIR') + entry('TOOLCHAIN_ROOT');
      const saved = s.environmentRows.filter(field => field.toolchainDirectory === 'saved');
      if (saved.length) content += '<details class="detected-modules"><summary>' +
        tr('其他方案的已保存目录','Other saved toolchain paths') + ' · ' + saved.length +
        '</summary>' + saved.map(field => entry(field.name)).join('') + '</details>';
      let prefix=external_prefix_details(s);
      if(expanded_prefixes.get(s.folder))prefix=prefix.replace('<details ','<details open ');
      content+=prefix;
    }
    const setup=b(tr('一键搭建…','Quick setup…'),'setup:quickSetup','primary','',disabledActions())+
      b(tr('自定义补齐…','Choose components…'),'setup:installMissing','plain','',disabledActions());
    const actions=group===3?'':setup+b(tr('重新检测','Detect again'),'setup:refresh','','refresh');
    return workspaceSection('environment',tr('环境搭建','Environment setup'),actions,
      environmentSections('<div class="envgroups">'+nav+'</div>',group===3?probeControls.render(s):panel(title,content,shortcuts),
        group===3?'':processVariables(s.environmentRows,s.environmentCacheStatus)));
  }
  function west(s){
    const missing=['west','git'].filter(name=>!usable(name));
    const open=b(tr('打开已有工作区','Open existing workspace'),'setup:westOpen','','folder')+
      (s.folder?b(tr('输入路径…','Enter path…'),'setup:westOpen:typed','plain'):'')+
      b(tr('初始化…','Initialize…'),'setup:westInit','','',!s.trusted||Boolean(missing.length))+
      (s.root?b(tr('重新读取','Reread workspace'),'setup:refresh','plain','refresh'):'');
    let content;
    if(s.root){
      const details=row('topdir',ZephyrPathDisplay.path(s.root))+row('manifest',ZephyrPathDisplay.path(s.manifest)||'—',s.manifest&&'setup:manifest',tr('打开','Open'))+
        row(tr('本地配置','Local configuration'),'.west/config','setup:westConfig',tr('打开','Open'));
      const revisions=s.projects.slice(0,5).map(p=>row(esc(p.name),p.revision)).join('');
      const empty=s.invalid?tr('请在工作区诊断中查看受影响的文件。','See workspace diagnostics for the affected file.')
        :tr('当前文件未读到直接声明的项目。','No project entries were read directly from this file.');
      const title=s.manifestScope==='effective'?tr('清单项目（含导入）','Resolved manifest projects'):
        tr('当前清单直接声明的项目','Projects declared in this manifest');
      const note=s.manifestScope==='partial'?wrap(tr('导入清单未解析，当前列表只包含直接声明的项目。','Imports are unresolved. Only directly declared projects are listed.')):'';
      content=panel(esc(s.root.split(/[\\/]/).pop()),wrap(details),(s.invalid?b(tr('修复清单位置…','Repair manifest location…'),'setup:westRepair','primary','',!s.trusted):
          b(tr('检查清单','Inspect manifest'),'setup:list','','',!s.tools.west||!s.trusted)))+
        panel(title+' · '+s.projects.length,note+wrap(revisions||esc(empty)),b(tr('管理模块','Manage modules'),'page:modules','plain'));
    }else{
      content=panel(tr('尚未关联 west 工作区','No linked west workspace'),wrap(tr('打开工作区或其子目录，或从本地、远程清单初始化。','Open a workspace or subdirectory, or initialize one from a local or remote manifest.')));
    }
    const prerequisites=missing.length ? '<div class="actions">'+tr('初始化需要','Initialization requires')+' '+esc(missing.join(' + '))+
      (s.folder && s.trusted ? missing.map(name=>b(tr('配置 ','Configure ')+name+'…','setup:edit:'+name,'plain','',s.busy)).join(''):'')+'</div>' : '';
    return workspaceSection('west-workspace',tr('west 工作区','west workspace'),open,prerequisites+content);
  }
  function foundLocation(group,folder){
    const label=group.key==='application'?tr('应用','Application'):group.key.replace(/^module:/,'');
    if(group.options.length===1){
      const item=group.options[0];
      return environmentField(label,ZephyrPathDisplay.directory(item.path,folder),item.evidence);
    }
    const placeholder='<option value="">'+tr('选择一个候选项','Select a candidate')+'</option>';
    const items=group.options.map(item=>'<option value="'+esc(item.path)+'" '+(item.path===group.selected?'selected':'')+'>'+esc(ZephyrPathDisplay.directory(item.path,folder))+'</option>');
    return '<label class="detected-choice"><strong>'+esc(label)+'</strong><select data-location="'+esc(group.key)+'">'+placeholder+items.join('')+
      '</select><small>'+esc(group.options[0].evidence)+'</small></label>';
  }
  function discoveryPanel(detected,folder){
    if(!detected || detected.hidden || (!detected.groups.length&&!detected.conflicts?.length))return '';
    const modules=detected.groups.filter(g=>g.key.startsWith('module:'));
    const fields=detected.groups.filter(g=>!g.key.startsWith('module:')).map(g=>foundLocation(g,folder));
    if(modules.length)fields.push('<details class="detected-modules" '+(modules.some(g=>!g.selected)?'open':'')+'><summary>'+
      tr('本地模块','Local modules')+' · '+modules.length+'</summary>'+modules.map(g=>foundLocation(g,folder)).join('')+'</details>');
    if(detected.conflicts?.length)fields.push('<details class="detected-modules"><summary>'+
      tr('同名模块沿用清单路径','Manifest paths used for duplicate modules')+'</summary>'+
      detected.conflicts.map(c=>environmentField(c.name,ZephyrPathDisplay.directory(c.path,folder),tr('另一个本地目录：','Other local directory: ')+ZephyrPathDisplay.directory(c.other,folder))).join('')+'</details>');
    if(!detected.groups.length)return fields.join('');
    const complete=detected.groups.every(g=>g.selected);
    const question=complete?tr('已临时采用能唯一识别的路径，是否保存到当前工作区？','Unambiguous paths are in use for this session. Save them to this workspace?'):tr('部分项目有多个候选。选定后可保存整组路径。','Some locations have multiple candidates. Select one for each before saving.');
    const save=b(tr('保存到工作区','Save to workspace'),'setup:locations:save','primary','',!complete);
    return panel(tr('自动识别','Detected locations'),fields.join(''),'',wrap('<p>'+question+'</p><div class="actions">'+save+
      b(tr('暂不保存','Not now'),'setup:locations:dismiss','plain')+'</div>'));
  }
  function workspace(s){
    if(s.openProbes)group=3;
    const jump=b(tr('定位 west 工作区','Go to west workspace'),'setup:west');
    const access=!s.folder ? b(tr('打开工程文件夹…','Open project folder…'),'setup:folder','primary') :
      !s.trusted ? b(tr('管理工作区信任','Manage workspace trust'),'setup:manageTrust','primary') : '';
    const hint=!s.folder ? tr('打开工程文件夹后可保存环境和目标设置。','Open a project folder to save environment and target settings.') :
      !s.trusted ? tr('工作区处于受限模式。配置工具和运行任务需要工作区信任。','Restricted mode is active. Configuring tools and running tasks require workspace trust.') : '';
    return heading(ZephyrPathDisplay.path(s.folder)||document.title,tr('工作区','Workspace'),hint,access+jump)+
      discovery_diagnostics(s.discoveryIssues)+discoveryPanel(s.detected,s.folder)+environment(s)+west(s);
  }
  document.addEventListener('click',e=>{
    const remove=e.target.closest('[data-remove-board-root]');
    if(remove&&!remove.disabled)return send('boardRootRemove',remove.dataset.removeBoardRoot);
    const item=e.target.closest('[data-act^="setup:"]');if(!item||item.disabled)return;
    const [,action,key]=item.dataset.act.split(':');
    if(action==='path')return send('environment',{name:key,typed:true});
    if(action==='group'){
      group=Number(key);
      document.getElementById('environment').outerHTML=environment(data);
      document.querySelector('[data-act="setup:group:'+group+'"]').focus({preventScroll:true});
      if(group===3)probeControls.enter({...data,openProbes:undefined});
    }else if(action==='west'){
      const section=document.getElementById('west-workspace');
      section.querySelector('button')?.focus({preventScroll:true});
      section.scrollIntoView({block:'start'});
    }
    else send(action==='edit'?'environment':action,key);
  });
  document.addEventListener('toggle',e=>{
    if(e.target.matches?.('[data-toolchain-details="prefix"]')&&e.target.isConnected)expanded_prefixes.set(data.folder,e.target.open);
  },true);
  document.addEventListener('change',e=>{
    if(e.target.id==='python-select'&&e.target.value&&!e.target.disabled)return send('usePython',e.target.value);
    if(e.target.dataset.location&&e.target.value)return send('locations',{key:e.target.dataset.location,value:e.target.value});
    if(e.target.id==='variant-select'){
      if(e.target.value)send('environment',{name:'ZEPHYR_TOOLCHAIN_VARIANT',value:e.target.value});
      else send('inherit','ZEPHYR_TOOLCHAIN_VARIANT');
    }
  });
  return {workspace};
})();
