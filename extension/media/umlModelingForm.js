'use strict';

(() => {
  const host=acquireVsCodeApi(), by_id=id=>document.getElementById(id);
  const form=by_id('uml-destination'), catalog=by_id('uml-catalog');
  const folder=by_id('uml-folder'), name=by_id('uml-name'), search=by_id('uml-search');
  const preview=by_id('uml-preview'), status=by_id('uml-status'), create=by_id('create-model');
  const conflict=by_id('uml-conflict'), useName=by_id('use-suggestion'), openConflict=by_id('open-conflict');
  const zh=document.documentElement.lang.startsWith('zh');
  const t=(chinese,english)=>zh ? chinese : english;
  const canvas={id:'umlet',group:'canvas',title:t('UMLet 画布','UMLet canvas'),alias:'UMLet UXF',
    description:t('拖放图元并连接它们，保存为可编辑画布。','Drag shapes and connect them on an editable canvas.')};
  const namespace='http://www.w3.org/2000/svg';
  let templates=[], selected, root, pending, suggestion, busy=false;
  const extension=id=>id==='umlet' ? '.uxf' : '.puml';

  function save_draft() {
    if (selected) host.setState({root,template:selected.id,folder:folder.value,name:name.value,
      preview:preview.checked,search:search.value});
  }

  function option(item) {
    const wrap=document.createElement('span'), radio=document.createElement('input'), label=document.createElement('label');
    wrap.className='choice';
    radio.id='uml-template-'+item.id;
    radio.type='radio';radio.name='template';radio.value=item.id;
    label.htmlFor=radio.id;label.title=item.description;
    const svg=document.createElementNS(namespace,'svg'), use=document.createElementNS(namespace,'use');
    svg.setAttribute('aria-hidden','true');svg.classList.add('icon');
    use.setAttribute('href','#icon-'+item.id);svg.append(use);
    label.append(svg,document.createTextNode(item.title));wrap.append(radio,label);
    return wrap;
  }

  function show_selected(item,old) {
    selected=item;
    if (!name.value || (old && name.value===old.id+extension(old.id))) name.value=item.id+extension(item.id);
    else if (old && extension(old.id)!==extension(item.id))
      name.value=name.value.replace(/\.(puml|plantuml|uxf)$/i,extension(item.id));
    by_id('uml-selected').textContent=item.title;
    by_id('uml-description').textContent=item.description;
    by_id('uml-format').textContent=item===canvas ? 'UMLet · .uxf' : 'PlantUML · .puml';
    by_id('preview-option').hidden=item===canvas;
    by_id('uml-template-'+item.id).checked=true;
    clear_error();
    update_create();
  }

  function filter_catalog() {
    const terms=search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    let count=0;
    for (const item of templates) {
      const radio=by_id('uml-template-'+item.id);
      const text=[item.title,item.alias,item.id,item.description].join(' ').toLocaleLowerCase();
      radio.parentElement.hidden=!terms.every(term=>text.includes(term));
      if (!radio.parentElement.hidden) count++;
    }
    for (const group of catalog.children) group.hidden=!group.querySelector('.choice:not([hidden])');
    by_id('uml-empty').hidden=count>0;
    by_id('clear-search').hidden=!search.value;
    clear_error();update_create();
  }

  function update_create() {
    const hidden=selected && by_id('uml-template-'+selected.id).parentElement.hidden;
    create.disabled=busy || !selected || hidden;
    if (hidden) status.textContent=t('请在搜索结果中选择图种，或清除搜索。','Select a matching diagram type or clear the search.');
  }

  function context(message) {
    if (root===message.folder && selected) return;
    root=message.folder;
    const stored=host.getState(), draft=stored?.root===root ? stored : {};
    templates=[...message.templates,canvas];
    for (const group of catalog.children) {
      const items=templates.filter(item=>item.group===group.dataset.group);
      group.querySelector('.options').replaceChildren(...items.map(option));
    }
    folder.value=draft.folder ?? root;search.value=draft.search ?? '';
    preview.checked=draft.preview ?? false;name.value=draft.name ?? '';
    const item=templates.find(entry=>entry.id===draft.template) ?? templates[0];
    show_selected(item);
    if (draft.name!==undefined) name.value=draft.name;
    filter_catalog();set_busy(false);save_draft();
  }

  function set_busy(value) {
    busy=value;
    form.setAttribute('aria-busy',String(value));
    for (const button of [by_id('open-model'),by_id('browse-folder'),by_id('source-activity'),by_id('source-communication')]) button.disabled=value || !selected;
    update_create();
  }

  function clear_error() {
    conflict.hidden=true;suggestion=undefined;
    status.textContent='';status.removeAttribute('data-error');
    for (const input of [folder,name]) input.removeAttribute('aria-invalid');
  }

  function field_error(input,message) {
    input.setAttribute('aria-invalid','true');
    status.textContent=message;status.dataset.error='true';input.focus();
  }

  function request(payload) {
    if (busy || !selected) return;
    pending=payload;
    clear_error();save_draft();set_busy(true);host.postMessage(payload);
  }

  function show_conflict(data) {
    name.setAttribute('aria-invalid','true');
    suggestion=data.suggestion;
    useName.hidden=!suggestion;
    useName.textContent=suggestion?t('使用 ','Use ')+suggestion:'';
    openConflict.hidden=!data.canOpen;
    conflict.hidden=useName.hidden && openConflict.hidden;
    const target=conflict.hidden?name:useName.hidden?openConflict:useName;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'center'});
  }

  useName.onclick=()=>{
    if (!suggestion || busy) return;
    name.value=suggestion;
    clear_error();update_create();save_draft();
    name.focus();
  };
  openConflict.onclick=()=>{
    if (!conflict.hidden && !openConflict.hidden) request({action:'openConflict'});
  };

  form.addEventListener('submit',event=>{
    event.preventDefault();
    if (create.disabled) return;
    if (!folder.value.trim()) return field_error(folder,t('请选择或输入存放目录。','Choose or enter a folder.'));
    if (!name.value.trim()) return field_error(name,t('请输入文件名。','Enter a file name.'));
    request({action:'create',folder:folder.value,name:name.value,template:selected.id,preview:selected!==canvas && preview.checked});
  });
  by_id('browse-folder').onclick=()=>request({action:'browseFolder',folder:folder.value});
  by_id('open-model').onclick=()=>request({action:'open',folder:folder.value});
  for (const kind of ['activity','communication'])
    by_id('source-'+kind).onclick=()=>request({action:'analyzeSource',kind});
  catalog.addEventListener('change',event=>{
    const item=templates.find(entry=>entry.id===event.target.value);
    if (item) {show_selected(item,selected);save_draft();}
  });
  search.addEventListener('input',()=>{filter_catalog();save_draft();});
  by_id('clear-search').onclick=()=>{search.value='';filter_catalog();save_draft();search.focus();};
  form.addEventListener('input',event=>{
    if (event.target!==preview) clear_error();
    update_create();save_draft();
  });
  window.addEventListener('message',({data})=>{
    if (data.type==='context') return context(data);
    if (data.type!=='folder' && data.type!=='result') return;
    const submitted=pending;
    pending=undefined;
    set_busy(false);
    if (data.type==='folder') {
      if (submitted?.folder===folder.value) {folder.value=data.value;save_draft();}
      return;
    }
    // The fields remain editable while a remote provider checks the name.
    if (data.conflict && (submitted?.action!=='create' || submitted.name!==name.value ||
      submitted.folder!==folder.value || submitted.template!==selected.id)) return;
    status.textContent=data.message;status.dataset.error=String(!data.ok);
    if (data.conflict) show_conflict(data.conflict);
  });
  host.postMessage({action:'ready'});
})();
