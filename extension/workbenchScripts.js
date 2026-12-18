'use strict';

const fs = require('node:fs');
const path = require('node:path');

const bundle = 'workbench.bundle.js';
const scripts = [
  'design/fuzzy.js', 'design/pathDisplay.js', 'design/vendor/js-yaml/js-yaml.min.js',
  'design/appearance.js', 'design/build-context.js', 'design/configuration-inputs.js',
  'design/build-panel.js', 'design/toolchain-controls.js', 'design/configuration-tree.js',
  'design/configuration-workspace.js', 'design/module-identification.js',
  'design/module-pagination.js', 'design/module-lists.js', 'design/module-sources.js',
  'design/probe-list.js', 'nativeModules.js', 'kconfigFields.js', 'fragmentFields.js',
  'deviceTreeDraft.js', 'studioMap.js', 'configuration_draft.js', 'studioView.js',
  'discoveryDiagnostics.js', 'probeControls.js', 'setupViews.js', 'targetPicker.js',
  'buildControls.js', 'flashPlan.js', 'flashPanel.js', 'buildLaunch.js', 'build_page.js',
  'threadStudio/model.js', 'threadStudio/ui.js', 'threadStudio/draftView.js',
  'threadStudio/evidenceView.js', 'threadStudio/studio.js', 'workbench.js'
];

// The extension host and other webviews also load these files independently.
const shared = new Set([
  'design/fuzzy.js', 'design/pathDisplay.js', 'kconfigFields.js', 'flashPlan.js',
  'threadStudio/model.js', 'threadStudio/ui.js'
]);

function workbenchScriptTags(asset, nonce, bundled) {
  const files = bundled ? [bundle] : scripts;
  return files.map(name => `<script nonce="${nonce}" src="${asset(name)}"></script>`).join('');
}

function writeWorkbenchBundle(media) {
  // Classic scripts share top-level bindings. Keep their execution order and
  // terminate each file even when it ends with a line comment or an expression.
  const sources = scripts.map(name => fs.readFileSync(path.join(media, name), 'utf8'));
  fs.writeFileSync(path.join(media, bundle), sources.join('\n;\n'));
  return scripts.filter(name => !shared.has(name));
}

module.exports = {workbenchScriptTags, writeWorkbenchBundle};
