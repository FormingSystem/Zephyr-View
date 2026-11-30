'use strict';

(() => {
  const vscode = acquireVsCodeApi();
  const by_id = suffix => document.getElementById('ide-' + suffix);
  const unset = document.querySelector('main').dataset.unset;
  const groups = ['details', 'tools'];
  let snapshot;
  let folders_signature;
  let rows_signature;
  let launches_signature;

  function send(action, id = '') {
    vscode.postMessage({ action, id, folder: snapshot?.folder || '' });
  }

  function value_field(name, value) {
    const element = by_id(name);
    element.textContent = value || unset;
    element.title = value || '';
  }

  function set_folders(next) {
    const field = by_id('folder');
    const signature = JSON.stringify(next.folders);
    if (signature !== folders_signature) {
      const options = next.folders.map(folder => new Option(folder.label, folder.id));
      field.replaceChildren(...options);
      folders_signature = signature;
    }
    field.value = next.folder;
    field.title = field.selectedOptions[0]?.label || '';
  }

  function extra_row(row) {
    const label = document.createElement('dt');
    label.textContent = row.label;
    const value = document.createElement('dd');
    const can_open = row.action && typeof row.id === 'string';
    const file = can_open && row.kind === 'file';
    const element = document.createElement(can_open ? 'button' : 'span');
    if (can_open) {
      element.type = 'button';
      element.className = 'link';
      element.dataset.action = 'openRow';
      element.dataset.id = row.id;
      element.setAttribute('aria-label', [row.label, row.value].filter(Boolean).join(' · '));
    }
    element.textContent = file ? row.label : row.value || (can_open ? row.label : unset);
    element.title = row.value || element.textContent;
    if (file) {
      label.className = 'sr-only';
      value.className = 'file-row';
    }
    value.append(element);
    return [label, value];
  }

  function set_rows(rows) {
    const signature = JSON.stringify(rows);
    if (signature === rows_signature) return;
    by_id('rows').replaceChildren(...rows.flatMap(extra_row));
    rows_signature = signature;
  }

  function set_launches(next) {
    const launches = next.launches || [];
    const field = by_id('launch');
    const signature = JSON.stringify([next.folder, launches, next.selectedLaunch]);
    by_id('launch-field').hidden = launches.length < 2;
    if (signature === launches_signature) return;
    field.replaceChildren(...launches.map(item => new Option(item.label, item.id)));
    const state = vscode.getState();
    const legacy = state?.launchByFolder?.[next.folder];
    if (next.selectedLaunch) {
      field.value = next.selectedLaunch;
      if (legacy) {
        const remaining = {...state.launchByFolder};
        delete remaining[next.folder];
        vscode.setState({...state, launchByFolder:remaining});
      }
    } else if (launches.some(item => item.id === legacy)) {
      field.value = legacy;
      send('selectLaunch', legacy);
    }
    launches_signature = signature;
  }

  function display(next) {
    snapshot = next;
    by_id('loading').hidden = by_id('error').hidden = true;
    by_id('empty').hidden = Boolean(next.folder);
    by_id('project').hidden = !next.folder;
    if (!next.folder) return;
    set_folders(next);
    set_launches(next);
    value_field('app', next.app);
    value_field('board', next.board);
    value_field('method', next.method);
    value_field('build-dir', next.buildDir);
    by_id('state').textContent = next.state || '';
    by_id('state').hidden = !next.state;
    for (const control of document.querySelectorAll('.actions button')) control.disabled = Boolean(next.busy);
    const stop=document.querySelector('[data-action="stopDebug"]');
    document.querySelector('[data-action="debug"]').hidden=Boolean(next.debugId);
    stop.hidden=!next.debugId;stop.disabled=!next.debugId;stop.dataset.id=next.debugId || '';
    stop.textContent=next.starting ? stop.dataset.cancel : stop.dataset.stop;
    set_rows(next.rows || []);
  }

  for (const group of groups) {
    const details = by_id(group);
    details.open = Boolean(vscode.getState()?.[group]);
    details.addEventListener('toggle', () => {
      vscode.setState({ ...vscode.getState(), [group]: details.open });
    });
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    send(action, action === 'debug' ? by_id('launch').value : button.dataset.id);
  });
  by_id('launch').addEventListener('change', event => {
    send('selectLaunch', event.target.value);
  });
  by_id('folder').addEventListener('change', event => {
    const selected = event.target.value;
    event.target.value = snapshot.folder;
    send('selectFolder', selected);
  });
  window.addEventListener('message', event => {
    if (event.data?.type === 'state') display(event.data.snapshot);
    if (event.data?.type === 'error') {
      by_id('loading').hidden = true;
      by_id('error-text').textContent = event.data.message;
      by_id('error').hidden = false;
    }
  });
  send('ready');
})();
