'use strict';

const path = require('node:path');
const {packageDesign} = require('./packageDesign');
const {writeWorkbenchBundle} = require('./workbenchScripts');

async function compile() {
  // The board catalog job installs runtime dependencies only, without the compiler.
  if (process.env.npm_lifecycle_event === 'prepare' && process.env.NODE_ENV === 'production') return;
  const esbuild = require('esbuild');
  const media = path.join(__dirname, 'media');
  if (process.env.npm_lifecycle_event !== 'prepare') packageDesign(media);
  writeWorkbenchBundle(media);

  // Each worker runs without VS Code. Keep both as real CommonJS modules so
  // require.resolve and the indexer's new Worker(__filename) start the right file.
  const options = {
    absWorkingDir: __dirname,
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    outdir: 'out',
    outbase: '.',
    legalComments: 'inline'
  };
  await esbuild.build({
    ...options,
    entryPoints: {extension: 'hostEntry.js', manualIndex: 'manualIndex.js', studio_index_worker: 'studio_index_worker.js'},
    // The UMD factory aliases require and leaves ./impl/* unresolved in a
    // single-file build. Use the package's statically linked ESM entry.
    alias: {'jsonc-parser': 'jsonc-parser/lib/esm/main.js'},
    external: ['vscode', 'vscode-oniguruma', './manualIndex', './studio_index_worker'],
    // Source modules read guides, Python helpers and media from the extension root.
    define: {__dirname: 'extensionRoot', ZEPHYR_BUNDLED: 'true'},
    banner: {js: "const extensionRoot = require('node:path').dirname(__dirname);"}
  });
  await esbuild.build({...options, entryPoints: ['debug/entry.js']});
}

compile().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
