'use strict';

function configuration_input_title(kind) {
  return {dts: tr('板级设备树', 'Board devicetree'), kconfig: tr('应用配置', 'Application configuration'),
    overlay: tr('设备树覆盖', 'Devicetree overlays')}[kind];
}

function configuration_input_status(group) {
  switch (group.status) {
    case 'missing': return tr('文件缺失', 'Missing file');
    case 'choose': return tr('多个候选，可手动选择', 'Multiple candidates · override available');
    case 'suggested': return tr('候选文件，尚未选用', 'Suggested file · not selected');
    case 'optional': return tr('可选', 'Optional');
    case 'configure': return tr('配置后确认', 'Configure to resolve');
    default: return {manual: tr('手动选择', 'Selected'), argument: tr('CMake 参数', 'CMake definition'),
      configured: tr('构建已确认', 'Confirmed by build'), environment: tr('环境变量', 'Environment'),
      automatic: tr('自动识别', 'Detected')}[group.source] || '';
  }
}

function configuration_input_row(kind, group, app, disabled) {
  const title = configuration_input_title(kind);
  const input_path = file => {
    const missing = group.missing.includes(file);
    const name = ZephyrPathDisplay.relative(file, app);
    return missing ? '<code class="missing-input" title="'+esc(ZephyrPathDisplay.path(file))+'">'+esc(name)+'</code>' :
      '<button type="button" class="plain input-path" data-input-path="'+esc(file)+'" title="'+esc(ZephyrPathDisplay.path(file))+'">'+esc(name)+'</button>';
  };
  const files = [...new Set([...group.files, ...group.missing])].map(input_path);
  const status = '<small>'+esc(configuration_input_status(group))+'</small>';
  const value = files.length > 1 ? '<details data-build-section="input-'+kind+'"><summary>'+
    esc(tr('共 '+files.length+' 个文件', files.length+' files'))+'</summary><ol>'+files.map(file=>'<li>'+file+'</li>').join('')+'</ol></details>' :
    files[0] || (group.suggestedFile ? '<code>'+esc(ZephyrPathDisplay.relative(group.suggestedFile,app))+'</code>' : '');
  const recorded = group.confirmedFiles;
  const previous = recorded ? '<details data-build-section="recorded-'+kind+'"><summary>'+tr('上次构建采用','Last configured inputs')+
    '</summary>'+(recorded.length ? '<ol>'+recorded.map(file=>'<li>'+input_path(file)+'</li>').join('')+'</ol>' :
      '<small>'+tr('未使用文件','No files used')+'</small>')+'</details>' : '';
  function control(action, label, unavailable = false) {
    return '<button type="button" data-input-kind="'+kind+'" data-input-action="'+action+'" title="'+
      esc(title+' · '+label)+'" aria-label="'+esc(title+' · '+label)+'"'+(disabled || unavailable ? ' disabled' : '')+'>'+esc(label)+'</button>';
  }
  const count = new Set([...group.candidates,...group.files].filter(file=>!group.missing.includes(file))).size;
  const buttons = control('list', tr('从列表选…','Choose from list…'), !count)+control('browse', tr('浏览…','Browse…'))+
    (kind !== 'dts' && files.length > 1 && !group.missing.length ? control('order', tr('调整顺序…','Merge order…')) : '')+
    (group.source === 'manual' ? control('reset', tr('恢复工程设置','Use project settings')) : '');
  return '<div class="target-field config-input" data-file-group="'+kind+'"><span class="target-label" title="'+esc(group.variable)+'">'+
    esc(title)+'</span><div class="config-input-value">'+value+status+previous+'</div><div class="config-input-actions">'+buttons+'</div></div>';
}

function configuration_input_rows(state, kinds) {
  const detected = state.configurationFiles;
  if (!detected) return '';
  const disabled = state.busy || !state.trusted || !state.folder || (!state.board && !state.projectBoard);
  return kinds.filter(kind => detected[kind]).map(kind =>
    configuration_input_row(kind, detected[kind], state.app, disabled)).join('');
}

/** Edit the build inputs as a draft. Both the build page and the configuration map use this form. */
class configuration_input_editor {
  constructor(state, apply, notice) {
    this.state = state;
    this.apply = apply;
    this.notice = notice;
    this.serial = 0;
    this.trackFocus = event => {
      if (this.form?.isConnected) this.focused = this.form.contains(event.target) ? event.target : undefined;
    };
  }

  target(state) {
    return JSON.stringify([state.page,state.folder,state.app,state.board,state.projectBoard,state.build,state.method]);
  }

  open(button) {
    this.close();
    this.kind = button.dataset.inputKind;
    const state = this.state();
    const group = state.configurationFiles[this.kind];
    this.scope = this.target(state);
    this.read(group);
    this.query = '';
    this.feedback = '';
    this.anchor = button.dataset.inputAction;
    this.mapEditor = Boolean(button.closest('.map-node-editor'));
    this.mount(button.closest('[data-file-group]'), group);
    document.addEventListener('focusin',this.trackFocus);
    const focus = this.anchor === 'order' && this.selected.length > 1 ?
      this.form.querySelector('[data-move="1"]:enabled') : this.search;
    focus?.focus();
    this.observer = new MutationObserver(() => this.restore());
    this.observer.observe(document.querySelector('main') || document.body, {childList:true,subtree:true});
  }

  read(group) {
    const missing = new Set(group.missing);
    this.paths = [...new Set([...group.files,...group.candidates])].filter(file => !missing.has(file));
    this.selected = group.files.filter(file => !missing.has(file));
    this.baseline = JSON.stringify([group.files,group.missing,group.source]);
  }

  mount(row, group) {
    this.row = row;
    const form = this.form = document.createElement('fieldset');
    form.className = 'input-editor';
    form.disabled = !!this.pending;
    const search = tr('搜索文件名或路径','Search by filename or path');
    form.innerHTML = '<legend>'+esc(group.variable)+'</legend><input type="search" class="input" data-file-search aria-label="'+
      search+'" placeholder="'+search+'"><div class="input-editor-list"></div><div class="input-editor-order"></div>'+
      '<div class="input-editor-footer"><button type="button" class="primary" data-file-apply>'+tr('应用','Apply')+'</button>'+
      '<button type="button" data-file-cancel>'+tr('取消','Cancel')+'</button><small role="status"></small></div>';
    row.append(form);
    this.search = form.querySelector('[data-file-search]');
    this.search.value = this.query;
    this.search.oninput = () => {this.query = this.search.value; this.renderChoices();};
    form.querySelector('[data-file-cancel]').onclick = () => this.close(true);
    form.querySelector('[data-file-apply]').onclick = () => this.submit();
    form.onkeydown = event => {
      if (event.key !== 'Escape' || this.pending) return;
      event.preventDefault(); event.stopPropagation(); this.close(true);
    };
    form.onchange = event => {
      const input = event.target.closest('input[data-file]');
      if (!input) return;
      const file = this.paths[Number(input.dataset.file)];
      this.selected = this.selected.filter(value => value !== file);
      if (input.checked) this.selected = this.kind === 'dts' ? [file] : [...this.selected,file];
      this.renderOrder();
    };
    this.renderChoices();
    this.renderOrder();
  }

  label(file) { return ZephyrPathDisplay.relative(file,this.state().app); }

  renderChoices() {
    const search = this.query.trim();
    const type = this.kind === 'dts' ? 'radio' : 'checkbox';
    const rows = this.paths.flatMap((file,index) => {
      if (search && !fuzzy(ZephyrPathDisplay.path(file),search)) return [];
      return '<label title="'+esc(ZephyrPathDisplay.path(file))+'"><input type="'+type+'" name="configuration-file" data-file="'+
        index+'"'+(this.selected.includes(file) ? ' checked' : '')+'><span>'+esc(this.label(file))+'</span></label>';
    });
    this.form.querySelector('.input-editor-list').innerHTML = rows.join('') ||
      '<small>'+tr('没有匹配的文件','No matching files')+'</small>';
  }

  renderOrder() {
    const order = this.form.querySelector('.input-editor-order');
    order.replaceChildren();
    this.form.querySelector('[data-file-apply]').disabled = !this.selected.length;
    if (this.kind === 'dts' || !this.selected.length) return;
    const buttons = (file,index) => [-1,1].map(step => {
      const name = (step < 0 ? tr('上移','Move up') : tr('下移','Move down'))+' · '+this.label(file);
      const blocked = index+step < 0 || index+step >= this.selected.length;
      return '<button type="button" data-index="'+index+'" data-move="'+step+'" aria-label="'+esc(name)+
        '" title="'+esc(name)+'"'+(blocked ? ' disabled' : '')+'>'+(step < 0 ? '↑' : '↓')+'</button>';
    }).join('');
    order.innerHTML = '<strong>'+tr('合并顺序','Merge order')+'</strong><ol>'+this.selected.map((file,i) =>
      '<li><span>'+esc(this.label(file))+'</span><span>'+buttons(file,i)+'</span></li>').join('')+'</ol>';
    order.onclick = ({target}) => {
      const button = target.closest('[data-move]');
      if (!button || button.disabled) return;
      const from = Number(button.dataset.index), step = Number(button.dataset.move), to = from+step;
      [this.selected[from],this.selected[to]] = [this.selected[to],this.selected[from]];
      this.renderOrder();
      const controls = this.form.querySelectorAll('[data-index="'+to+'"]:enabled');
      ([...controls].find(control => Number(control.dataset.move) === step) || controls[0])?.focus();
    };
  }

  restore() {
    if (!this.form || this.form.isConnected) return;
    const state = this.state();
    const row = [...document.querySelectorAll('[data-file-group="'+this.kind+'"]')].find(node =>
      Boolean(node.closest('.map-node-editor')) === this.mapEditor);
    const group = state?.configurationFiles?.[this.kind];
    if (!row || !group || this.scope !== this.target(state) || row.querySelector('[data-input-action="browse"]')?.disabled) {
      this.close(); return;
    }
    const available = new Set([...group.files,...group.candidates].filter(file => !group.missing.includes(file)));
    const changed = this.baseline !== JSON.stringify([group.files,group.missing,group.source]) ||
      this.selected.some(file => !available.has(file));
    const previous = this.selected;
    const focus = this.bookmark();
    this.read(group);
    if (!changed) this.selected = previous;
    this.mount(row,group);
    this.message(changed ? tr('工程输入已更改，请重新核对选择。','Project inputs changed. Review your selection.') : this.feedback);
    this.restoreFocus(focus);
  }

  bookmark() {
    const control = this.focused;
    if (!control || !this.form.contains(control)) return;
    if (control === this.search) return {search:true,start:control.selectionStart,end:control.selectionEnd};
    if (control.hasAttribute('data-file')) return {choice:this.paths[Number(control.dataset.file)]};
    if (control.dataset.move) return {file:this.selected[Number(control.dataset.index)],move:control.dataset.move};
    return {footer:control.hasAttribute('data-file-apply') ? 'apply' : 'cancel'};
  }

  restoreFocus(focus) {
    if (!focus || document.activeElement !== document.body || !this.form.getClientRects().length) return;
    let control = this.search;
    if (focus.choice) control = this.form.querySelector('[data-file="'+this.paths.indexOf(focus.choice)+'"]');
    if (focus.file) control = this.form.querySelector('[data-index="'+this.selected.indexOf(focus.file)+'"][data-move="'+focus.move+'"]');
    if (focus.footer) control = this.form.querySelector('[data-file-'+focus.footer+']');
    if (!control || control.disabled) control = this.search;
    control.focus({preventScroll:true});
    if (focus.search) control.setSelectionRange(focus.start,focus.end);
  }

  submit() {
    if (this.pending || !this.selected.length) return;
    if (this.scope !== this.target(this.state())) {this.close(); return;}
    this.pending = ++this.serial;
    this.form.disabled = true;
    this.message(tr('正在应用…','Applying…'));
    this.apply({kind:this.kind,action:'apply',files:[...this.selected],request:this.pending});
  }

  reply(id, error) {
    if (!id || id !== this.pending) return;
    this.pending = undefined;
    if (!error) {this.close(true); return;}
    if (!this.form?.isConnected) this.restore();
    if (!this.form) return this.notice?.(error);
    this.form.disabled = false;
    this.message(error);
  }

  message(text) {
    this.feedback = text;
    this.form.querySelector('[role="status"]').textContent = text;
  }

  close(focus = false) {
    this.observer?.disconnect();
    document.removeEventListener('focusin',this.trackFocus);
    this.form?.remove();
    if (focus) this.row?.querySelector('[data-input-action="'+this.anchor+'"]')?.focus();
    this.form = this.row = this.pending = this.focused = undefined;
  }
}
