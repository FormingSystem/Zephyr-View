'use strict';

/** Keep the explicitly detached configuration editor while the main window navigates other pages. */
class WorkbenchEditors {
  constructor(create_editor) {
    this.create_editor = create_editor;
    this.configuration = create_editor();
  }

  open(page = 'build', options = {}) {
    if (page === 'configuration') {
      const opened = this.configuration.open(page, options);
      this.rejoined();
      return opened;
    }
    if (!this.main && this.configuration.detached) {
      this.configuration.setConfigurationTitle(true);
      this.main = this.create_editor('zephyrWorkbench.main');
    }
    const editor = this.main || this.configuration;
    return editor.open(page, { ...options, column: this.configuration.originColumn });
  }

  rejoined() {
    if (this.configuration.detached || !this.main) return;
    const auxiliary = this.main;
    this.main = undefined;
    auxiliary.dispose();
    this.configuration.setConfigurationTitle(false);
  }

  each(callback) {
    return (this.main ? [this.configuration, this.main] : [this.configuration]).map(callback);
  }

  sidebarDestination(input) {
    const type = input?.viewType?.replace(/^mainThreadWebview-/, '');
    const pages = {build:'goBuild', workspace:'goWorkspace', configuration:'goConfiguration', modules:'goModules', threads:'studio'};
    if (type === 'zephyrWorkbench.home') return pages[this.configuration.page];
    if (type === 'zephyrWorkbench.main') return pages[this.main?.page];
    if (type === 'zephyrWorkbench.umlModeling') return 'uml';
    if (type === 'zephyrWorkbench.projectStudio' || type === 'zephyrWorkbench.visualProgram') return 'studio';
  }

  dispose() {
    this.each(editor => editor.dispose());
  }
}

module.exports = { WorkbenchEditors };
