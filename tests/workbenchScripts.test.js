'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {pathToFileURL} = require('node:url');
const {promisify} = require('node:util');
const {Script} = require('node:vm');
const {workbenchScriptTags, writeWorkbenchBundle} = require('../extension/workbenchScripts');

function fixture(t) {
  const cache = path.resolve(__dirname, '../.cache');
  fs.mkdirSync(cache, {recursive:true});
  const root = fs.mkdtempSync(path.join(cache, 'w-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true, maxRetries:5, retryDelay:200}));
  const media = path.join(root, 'media');
  fs.cpSync(path.resolve(__dirname, '../extension/media'), media, {recursive:true});
  const excluded = writeWorkbenchBundle(media);
  return {root, media, excluded};
}

test('workbench packages classic scripts in development order and retains shared assets', t => {
  const {media, excluded} = fixture(t);
  const files = [];
  workbenchScriptTags(name => files.push(name), 'dev', false);
  assert.equal(new Set(files).size, files.length);
  assert.deepEqual(files.filter(name => !excluded.includes(name)), [
    'design/fuzzy.js', 'design/pathDisplay.js', 'kconfigFields.js', 'flashPlan.js',
    'threadStudio/model.js', 'threadStudio/ui.js'
  ]);
  assert.deepEqual(workbenchScriptTags(name => 'webview/' + name, 'release', true),
    '<script nonce="release" src="webview/workbench.bundle.js"></script>');
  const bundle = fs.readFileSync(path.join(media, 'workbench.bundle.js'), 'utf8');
  new Script(bundle);
  let offset = 0;
  for (const file of files) {
    const source = fs.readFileSync(path.join(media, file), 'utf8');
    const start = bundle.indexOf(source, offset);
    assert.ok(start >= offset, file);
    offset = start + source.length;
  }
});

const chrome = process.env.ZEPHYR_TEST_CHROME;
test('the bundled workbench initializes and sends navigation messages under the webview nonce',
  {skip:!chrome && 'Set ZEPHYR_TEST_CHROME to run the renderer'}, async t => {
    const {root, media, excluded} = fixture(t);
    for (const file of excluded) fs.unlinkSync(path.join(media, file));
    const nonce = 'workbench';
    const template = fs.readFileSync(path.join(media, 'design/index.html'), 'utf8');
    const page = template.replace('<title>',
      `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'"><title>`)
      .replace(/<script src=[\s\S]+?<\/body>/, `<pre id="report"></pre>
        <script nonce="${nonce}">
          const messages = [];
          window.onerror = error => messages.push(String(error));
          window.acquireVsCodeApi = () => ({getState(){}, setState(){}, postMessage:m=>messages.push(m)});
        </script>
        ${workbenchScriptTags(name => '../' + name, nonce, true)}
        <script nonce="${nonce}">
          document.querySelector('nav [data-page="build"]')?.click();
          document.querySelector('nav [data-page="threads"]')?.click();
          document.getElementById('report').textContent = JSON.stringify(messages);
        </script></body>`);
    const file = path.join(media, 'design/index.html');
    fs.writeFileSync(file, page);
    const {stdout} = await promisify(execFile)(chrome, [
      '--headless', '--disable-gpu', '--disable-extensions', '--no-first-run',
      '--user-data-dir=' + path.join(root, 'profile'), '--dump-dom', pathToFileURL(file).href
    ], {timeout:30000, windowsHide:true, env:{...process.env, TMPDIR:root, TEMP:root, TMP:root}});
    const messages = JSON.parse(stdout.match(/<pre id="report">([^<]*)<\/pre>/)?.[1] || '[]');
    assert.deepEqual(messages, [{action:'ready'}, {action:'page', id:'build'}, {action:'visualProgram'}]);
  });
