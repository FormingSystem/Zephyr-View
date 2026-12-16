'use strict';

globalThis.ThreadStudioUI = (() => {
  function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children.filter(value => value !== undefined && value !== null));
    return node;
  }

  function button(label, click, className = '') {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', click);
    return node;
  }

  // As in the handbook, a range includes both ends. Only the start
  // of a source location counts, with one-based columns as displayed in the editor.
  function locationRange(token) {
    const match=/^l(\d+)(?::(\d+)(?:-(?:l?(\d+):)?(\d+))?|-l?(\d+))?$/.exec(token);
    if (!match) return;
    if (match.slice(1).some(n=>n!==undefined && (!Number.isSafeInteger(+n) || +n<1))) return {first:1,last:0};
    const [,line,column,endLine,endColumn,through]=match;
    return {first:+line,last:+(through ?? endLine ?? line),
      from:column ? +column-1 : 0,to:column ? +(endColumn ?? column)-1 : Infinity};
  }

  function inLocationRange(site,{first,last,from,to}) {
    const {line,column=0}=site;
    return line>=first && line<=last && (line!==first || column>=from) && (line!==last || column<=to);
  }

  function codeLabel(tag, className, text, file, kind) {
    const node=el(tag,className,text);
    return globalThis.ZephyrDiagramSyntax?.mark(node,file,kind) || node;
  }

  function toolIcon(name) {
    const mark = el('span', 'studio-tool-icon');
    mark.dataset.icon = name;
    mark.setAttribute('aria-hidden', 'true');
    return mark;
  }

  function select(label, entries, value, change) {
    const node = el('select', 'ts-select');
    node.setAttribute('aria-label', label);
    for (const [id, text] of entries) {
      const option = el('option', '', text);
      option.value = String(id);
      node.append(option);
    }
    node.value = String(value);
    node.addEventListener('change', () => change(node.value));
    return node;
  }

  const shapes = {
    msgq: ['M3 5h14v4H3z M3 12h14v4H3z'],
    sem: ['M5 18V3 M5 4h11l-3 3 3 3H5'],
    mutex: ['M5 9h11v9H5z M7 9V6a3.5 3.5 0 0 1 7 0v3 M10.5 12v3'],
    thread: ['M5 4h3v3H5z M13 13h3v3h-3z M8 5.5h4a3 3 0 1 1 0 6H9a3 3 0 0 0 0 6']
  };
  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 21 21');
    svg.setAttribute('class', 'ts-icon');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of shapes[id] || []) {
      const p = document.createElementNS(svg.namespaceURI, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  function section(title, ...content) {
    return el('section', 'ts-section', el('h3', 'ts-subtitle', title), ...content);
  }

  function details(title, ...content) {
    return el('details', 'ts-details', el('summary', '', title), ...content);
  }

  function codeBlock(text) {
    const pre = el('pre', 'ts-code', el('code', '', text));
    pre.tabIndex = 0;
    return pre;
  }
  return {el, button, select, icon, toolIcon, section, details, codeBlock, codeLabel, locationRange, inLocationRange};
})();
