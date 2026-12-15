'use strict';

const {randomBytes}=require('node:crypto');

// Small notation samples distinguish templates with similar names at a glance.
const icon_paths={
  class:'M2 2h12v12H2zM2 6h12M2 10h12',
  object:'M2 3h12v10H2zM4 7h8M4 9h8',
  component:'M5 2h9v12H5v-3m0-2V7m0-2V2M2 5h5v2H2zM2 9h5v2H2z',
  'composite-structure':'M1 3h14v10H1zM3 6h3v4H3zM10 6h3v4h-3zM6 8h4',
  deployment:'M2 5l4-3h8v9l-4 3H2zM2 5h8v9m0-9 4-3',
  package:'M1 4h5l2 2h7v7H1z',
  profile:'M2 4h12v9H2zM6 7 4 9l2 2m4-4 2 2-2 2',
  'use-case':'M14.5 8c0 3-3 5-6.5 5S1.5 11 1.5 8s3-5 6.5-5 6.5 2 6.5 5z',
  activity:'M8 1v3m0 0 4 4-4 4-4-4zM8 12v3M12 8h3',
  'state-machine':'M1 4h4v4H1zM11 9h4v4h-4zM5 6h3v5h3',
  sequence:'M3 2v12M13 2v12M3 5h9l-2-2m3 7H4l2 2',
  communication:'M1 2h4v4H1zM11 2h4v4h-4zM6 10h4v4H6zM5 4h6m-7 2 3 4m5-4-3 4',
  'interaction-overview':'M8 1v2M4 3h8v4H4zM8 7v2m0 0 3 3-3 3-3-3z',
  timing:'M1 12h4V5h5v5h5',
  umlet:'M2 2h5v4H2zM9 10h5v4H9zM4 6v6h5',
  folder:'M1 12V3h5l2 2h5v2M1 13l2-6h12l-2 6z',
  search:'M11 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0zm-1 3 4 4'
};

function symbols() {
  return Object.entries(icon_paths).map(([id,d])=>`<symbol id="icon-${id}" viewBox="0 0 16 16">
    <path d="${d}" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round"/></symbol>`).join('');
}

function icon(id) {
  return `<svg class="icon" aria-hidden="true" focusable="false"><use href="#icon-${id}"/></svg>`;
}

function group(id,name) {
  return `<div class="template-group" data-group="${id}"><h3>${name}</h3><div class="options"></div></div>`;
}

function catalog(t) {
  return `<section class="card" aria-labelledby="type-title">
    <header><h2 id="type-title">${t('图种','Diagram type')}</h2>
      <div class="catalog-search"><label class="search">${icon('search')}<input id="uml-search" type="search" placeholder="${t('搜索图种或用途','Find a type or purpose')}" aria-label="${t('搜索图种或用途','Find a type or purpose')}"></label>
        <button id="clear-search" type="button" class="text-button" hidden>${t('清除搜索','Clear search')}</button></div></header>
    <div id="uml-catalog" role="radiogroup" aria-labelledby="type-title">
      ${group('structure',t('结构','Structure'))}${group('behavior',t('行为','Behavior'))}
      ${group('interaction',t('交互','Interaction'))}${group('canvas',t('自由绘图','Free layout'))}
    </div>
    <p class="empty" id="uml-empty" role="status" hidden>${t('没有匹配的图种。','No matching diagram types.')}</p>
  </section>`;
}

function destination(t) {
  return `<section class="card" aria-labelledby="file-title">
    <header><h2 id="file-title">${t('新建文件','New file')}</h2><span id="uml-format"></span></header>
    <form id="uml-destination" novalidate>
      <p class="selection"><strong id="uml-selected"></strong> <span id="uml-description"></span></p>
      <div class="field"><label for="uml-folder">${t('存放目录','Folder')}</label>
        <div class="path-input"><input id="uml-folder" type="text" spellcheck="false" required
          placeholder="${t('选择目录，或输入绝对路径、工作区相对路径','Choose a folder, or enter an absolute or workspace-relative path')}">
          <button id="browse-folder" type="button" disabled>${icon('folder')}${t('浏览…','Browse…')}</button></div></div>
      <div class="field"><label for="uml-name">${t('文件名','File name')}</label>
        <input id="uml-name" type="text" required spellcheck="false" aria-describedby="uml-status">
        <div id="uml-conflict" hidden>
          <button id="use-suggestion" type="button" title="${t('填入建议名称，点击“创建图”后保存。','Fill in the suggested name. Choose Create diagram to save.')}"></button>
          <button id="open-conflict" type="button">${icon('folder')}${t('打开已有图','Open existing diagram')}</button>
        </div>
      </div>
      <label class="preview" id="preview-option"><input id="uml-preview" type="checkbox"> ${t('创建后预览','Preview after creating')}</label>
    </form></section>
    <footer><p id="uml-status" role="status" aria-live="polite"></p>
      <button id="create-model" class="primary" type="submit" form="uml-destination" disabled>${t('创建图','Create diagram')}</button></footer>`;
}

/** Build the editor-hosted form. All user-entered values are assigned through DOM properties. */
function modeling_html(webview,vscode,extension_uri,t) {
  const nonce=randomBytes(20).toString('hex');
  const asset=name=>webview.asWebviewUri(vscode.Uri.joinPath(extension_uri,'media',name));
  const title=t('UML 建模','UML modeling');
  return `<!doctype html><html lang="${t('zh-CN','en')}"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
  <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
  <link rel="stylesheet" href="${asset('umlModelingForm.css')}"></head><body>
  <svg class="symbols" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><defs>${symbols()}</defs></svg>
  <main><div class="page-heading"><h1>${title}</h1><button type="button" id="open-model" disabled>${icon('folder')}${t('打开已有图…','Open diagram…')}</button></div>
  <section class="card source-models" aria-labelledby="source-model-title">
    <div><h2 id="source-model-title">${t('从应用源码生成','Generate from application source')}</h2>
      <p>${t('查看函数执行路径，以及任务、回调和同步对象之间的通信。','Explore function paths and communication between tasks, callbacks and synchronization objects.')}</p></div>
    <div class="options">
      <button type="button" id="source-activity" disabled>${icon('activity')}${t('函数活动图','Function activity diagram')}</button>
      <button type="button" id="source-communication" disabled>${icon('communication')}${t('应用通信图','Application communication diagram')}</button>
    </div></section>
  ${catalog(t)}${destination(t)}</main>
  <script nonce="${nonce}" src="${asset('umlModelingForm.js')}"></script></body></html>`;
}

module.exports={modeling_html};
