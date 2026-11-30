'use strict';

/** Resize the open drawer relative to the editor, including after a window resize. */
class configuration_divider {
  attach(layout) {
    this.layout = layout;
    this.origin = undefined;
    this.handle = layout.querySelector('.canvas-divider');
    this.handle.onkeydown = event => this.keydown(event);
    this.handle.ondblclick = () => this.resize(undefined);
    this.handle.onpointerdown = event => this.begin_drag(event);
    this.handle.onpointermove = event => this.drag(event);
    this.handle.onlostpointercapture = () => { this.origin = undefined; };
    this.handle.onpointerup = event => {
      if (this.handle.hasPointerCapture(event.pointerId)) this.handle.releasePointerCapture(event.pointerId);
    };
    this.resize(this.percent);
  }

  show(pane) {
    if (!this.handle) return;
    this.handle.hidden = !pane;
    if (!pane) return;
    this.handle.setAttribute('aria-controls', 'canvas-'+pane);
    this.describe();
  }

  measured_percent() {
    const pane = this.layout.querySelector(':scope > section:not([hidden])');
    return pane && this.layout.clientHeight ? 100 * pane.offsetHeight / this.layout.clientHeight : 0;
  }

  describe() {
    const value = Math.round(this.measured_percent());
    this.handle.setAttribute('aria-valuenow', String(value));
    this.handle.setAttribute('aria-valuetext', this.percent === undefined ? tr('自动','Auto')+' ('+value+'%)' : value+'%');
  }

  resize(value) {
    this.percent = value === undefined ? undefined : Math.min(65, Math.max(15, value));
    if (this.percent === undefined) this.layout.style.removeProperty('--canvas-pane-size');
    else this.layout.style.setProperty('--canvas-pane-size', this.percent+'%');
    this.describe();
  }

  begin_drag(event) {
    if (event.button !== 0 || !event.isPrimary) return;
    this.origin = {id:event.pointerId, y:event.clientY, percent:this.measured_percent()};
    this.handle.setPointerCapture(event.pointerId);
    event.preventDefault();
    this.handle.focus({preventScroll:true});
  }

  drag(event) {
    if (this.origin?.id !== event.pointerId || !this.layout.clientHeight) return;
    this.resize(this.origin.percent + 100 * (this.origin.y - event.clientY) / this.layout.clientHeight);
  }

  keydown(event) {
    const current = this.measured_percent();
    const values = {ArrowUp:current+5, ArrowDown:current-5, Home:15, End:65, Enter:undefined};
    if (!Object.hasOwn(values,event.key)) return;
    this.resize(values[event.key]);
    event.preventDefault();
  }
}

/** Keep graph navigation, the inspector and draft review in one editor viewport. */
class ConfigurationWorkspace {
  constructor({toggleWindow, moveWindow, present, exitFullscreen, selectEditor, contextChanged = () => {}}) {
    this.toggleWindow = toggleWindow;
    this.moveWindow = moveWindow;
    this.present = present;
    this.exitFullscreen = exitFullscreen;
    this.selectEditor = selectEditor;
    this.contextChanged = contextChanged;
    this.expanded = false;
    this.detached = false;
    this.presentation = false;
    this.pane = '';
    this.divider = new configuration_divider();
  }

  setWindow(detached, pane, presentation = false) {
    this.presentation = presentation;
    if (this.detached !== detached) {
      this.detached = detached;
      this.expanded = detached;
      this.pane = '';
    }
    if (['', 'inspector', 'drafts'].includes(pane)) this.pane = pane;
  }

  controls() {
    const button = (id, caption, icon) =>
      '<button type="button" data-canvas-action="'+id+'" title="'+esc(caption)+'" aria-label="'+esc(caption)+'">'+
      '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="'+icon+'"/></svg><span>'+esc(caption)+'</span></button>';
    const fullscreen = 'M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6';
    const restore = 'M3 9h6V3m6 0v6h6M9 21v-6H3m12 6v-6h6';
    const move = 'M13 3h8v8m0-8L10 14M9 5H4v15h15v-5';
    return button('expand', tr('全屏配置','Full-screen configuration'), fullscreen)+
      button('window', tr('切换窗口全屏','Toggle window full screen'), fullscreen)+
      button('restore', tr('退出画布模式','Exit canvas mode'), restore)+
      button('detach', tr('在新窗口配置','Configure in new window'), move)+
      button('attach', this.presentation ? tr('退出全屏配置','Exit full-screen configuration') : tr('返回主窗口','Return to main window'),
        'M11 3H3v8m0-8 11 11m0-9h6v15H5v-6');
  }

  layout(map, drafts, inspector, kind) {
    this.kind = kind;
    const toggle = (id, label) => '<button type="button" id="canvas-toggle-'+id+'" data-canvas-pane="'+id+'" aria-controls="canvas-'+id+'" aria-expanded="false">'+
      esc(label)+(id==='drafts'?' <span data-pending-drafts></span>':'')+'</button>';
    const grip = esc(tr('调整下方面板高度','Resize bottom panel'));
    const help = esc(tr('画布操作','Canvas controls'));
    return '<div class="studio-layout"><div class="canvas-diagram">'+map+'</div>'+
      '<div class="canvas-divider" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="'+grip+
      '" title="'+grip+'" aria-valuemin="0" aria-valuemax="65" aria-valuenow="0" hidden></div>'+
      '<div class="canvas-dock">'+this.editorButton('kconfig','Kconfig')+this.editorButton('device',tr('设备树覆盖','Devicetree overlays'))+
      toggle('drafts', tr('配置草稿','Drafts'))+'<button class="canvas-help" type="button" popovertarget="canvas-help" aria-label="'+help+'" title="'+help+'">?</button>'+
      '<div id="canvas-help" popover="auto"></div></div>'+
      '<section id="canvas-drafts" aria-labelledby="canvas-toggle-drafts" hidden>'+drafts+'</section>'+
      '<section id="canvas-inspector" aria-labelledby="canvas-toggle-'+kind+'" hidden>'+inspector+'</section></div>';
  }

  editorButton(kind,label) {
    return '<button type="button" id="canvas-toggle-'+kind+'" data-canvas-pane="inspector" data-fragment-kind="'+kind+
      '" aria-controls="canvas-inspector" aria-expanded="false">'+esc(label)+'</button>';
  }

  attach(count) {
    this.main = document.getElementById('main');
    document.documentElement.setAttribute('data-configuration-workspace','');
    this.divider.attach(this.main.querySelector('.studio-layout'));
    const hint = this.main.querySelector('.map-help');
    if (hint) this.main.querySelector('#canvas-help').append(hint);
    this.main.addEventListener('click', this.handleClick);
    document.addEventListener('keydown', this.handleEscape);
    this.update();
    this.showCount(count);
  }

  showCount(count) {
    const badge = this.main?.querySelector('[data-pending-drafts]');
    if (badge) badge.textContent = count ? String(count) : '';
  }

  leave() {
    this.main?.removeEventListener('click', this.handleClick);
    document.removeEventListener('keydown', this.handleEscape);
    this.main = undefined;
    this.divider = new configuration_divider();
    this.expanded = this.detached = this.presentation = false;
    this.pane = '';
    document.documentElement.removeAttribute('data-studio-expanded');
    document.documentElement.removeAttribute('data-configuration-workspace');
  }

  openPane(pane) {
    if (pane === this.pane) return;
    this.pane = pane;
    this.update();
    this.contextChanged();
  }

  update() {
    const root = document.documentElement;
    root.toggleAttribute('data-studio-expanded', this.expanded);
    if (!this.main) return;
    const visible = {expand:!this.expanded, window:this.expanded && !this.presentation, restore:this.expanded && !this.detached,
      detach:!this.detached, attach:this.detached};
    for (const button of this.main.querySelectorAll('[data-canvas-action]')) button.hidden = !visible[button.dataset.canvasAction];
    for (const button of this.main.querySelectorAll('[data-canvas-pane]')) {
      const pane = button.dataset.canvasPane;
      const open = pane === this.pane;
      button.setAttribute('aria-expanded', String(open && (!button.dataset.fragmentKind || button.dataset.fragmentKind===this.kind)));
      this.main.querySelector('#canvas-'+pane).hidden = !open;
      if (pane==='inspector' && button.dataset.fragmentKind===this.kind)
        this.main.querySelector('#canvas-inspector').setAttribute('aria-labelledby', button.id);
    }
    this.divider.show(this.pane);
  }

  handleClick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    const kind = button.dataset.fragmentKind;
    if (kind && (this.pane!=='inspector' || kind!==this.kind)) {
      this.selectEditor(kind);
      return;
    }
    if (button.dataset.canvasPane) {
      this.openPane(this.pane === button.dataset.canvasPane ? '' : button.dataset.canvasPane);
      return;
    }
    const action = button.dataset.canvasAction;
    if (action === 'detach' || action === 'attach') return this.moveWindow(action);
    if (action === 'window') return this.toggleWindow();
    if (action !== 'expand' && action !== 'restore') return;
    if (action === 'expand' && this.present) return this.present();
    this.expanded = action === 'expand';
    this.pane = '';
    this.update();
    this.main.querySelector('[data-canvas-action="'+(this.expanded?'restore':'expand')+'"]')?.focus({preventScroll:true});
    if (this.expanded) this.toggleWindow(); else this.exitFullscreen?.();
    this.contextChanged();
  };

  handleEscape = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open],:popover-open')) return;
    if (!event.target.isConnected || event.target.closest('.target-picker,.map-node-editor')) return;
    if (!this.expanded && !(this.pane && event.target.closest('#canvas-inspector,#canvas-drafts,.canvas-dock,.canvas-divider'))) return;
    if (this.pane) {
      const previous = this.pane;
      this.openPane('');
      const id = previous==='inspector' ? this.kind : previous;
      this.main.querySelector('#canvas-toggle-'+id).focus({preventScroll:true});
    } else if (this.presentation) {
      this.moveWindow('attach');
    } else if (!this.detached) {
      this.expanded = false;
      this.update();
      this.main.querySelector('[data-canvas-action="expand"]').focus({preventScroll:true});
      this.exitFullscreen?.();
    } else return;
    event.preventDefault();
  };
}
