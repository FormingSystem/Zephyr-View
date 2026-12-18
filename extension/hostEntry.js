'use strict';

// The installed workbench checks use the very same modules as activation.
// Keep optional services lazy and separate from the public activate() result.
module.exports = {
  activate: require('./extension').activate,
  get gettingStarted() { return require('./gettingStarted'); },
  get umlModelFiles() { return require('./umlModelFiles'); },
  get umlTemplates() { return require('./umlTemplates'); },
  get threadStudioHost() { return require('./threadStudioHost'); },
  get threadAnalysis() { return require('./threadAnalysis'); },
  get visualProgramFiles() { return require('./visualProgramFiles'); },
  get program_source_preview() { return require('./program_source_preview'); },
  get workspace() { return require('./workspace'); },
  get studioSyntax() { return require('./studioSyntax'); },
  get programStudioWindow() { return require('./programStudioWindow'); },
  get threadDebug() { return require('./threadDebug'); },
  get programDebugControls() { return require('./programDebugControls'); }
};
