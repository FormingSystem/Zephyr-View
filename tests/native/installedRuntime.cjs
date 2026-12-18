'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {Worker} = require('node:worker_threads');

async function verifyManual(file, extension, root, chinese) {
  const worker = new Worker(file, {
    workerData: {task: 'zephyr-view:manual', root, extension, chinese, request: {kind: 'guide', query: 'Zephyr'}}
  });
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Manual worker did not finish')), 30000);
      worker.once('error', reject);
      worker.once('exit', () => {
        clearTimeout(timer);
        reject(Error('Manual worker exited without results'));
      });
      worker.on('message', page => {
        if (page.error) reject(Error(page.error));
        else if (!page.loading) resolve(page);
      });
    });
    const suffix = chinese ? 'GETTING_STARTED.md' : 'GETTING_STARTED.en.md';
    assert.ok(result.items.some(item => item.file === suffix), 'Expected installed guide ' + suffix);
  } finally {
    await worker.terminate();
  }
}

async function verifyInstalledRuntime(extension, project) {
  const manifest = require(path.join(extension, 'package.json'));
  const out = path.dirname(path.join(extension, manifest.main));
  const files = await fs.readdir(extension, {recursive: true, withFileTypes: true});
  const scripts = files.filter(file => file.isFile() && file.name.endsWith('.js'));
  assert.ok(scripts.length <= 100, 'VSIX contains too many scripts: ' + scripts.length);
  await fs.access(path.join(extension, 'media', 'workbench.bundle.js'));
  for (const name of Object.keys(manifest.dependencies)) {
    const notices = await fs.readdir(path.join(extension, 'node_modules', name));
    assert.ok(notices.some(file => file.startsWith('LICENSE')), 'Missing license for ' + name);
  }

  // A failed source worker silently falls back to synchronous parsing.
  const {StudioIndexWorker} = require(path.join(out, 'studio_index_worker.js'));
  const index = new StudioIndexWorker();
  try {
    const graph = await index.index({path: 'main.c', text: 'int main(void) { return 0; }'});
    assert.ok(graph && index.worker?.threadId > 0 && !index.unavailable, 'Source indexing must run in a worker');
  } finally {
    index.dispose();
  }
  for (const chinese of [false, true]) {
    await verifyManual(path.join(out, 'manualIndex.js'), extension, project, chinese);
  }

  const adapter = manifest.contributes.debuggers.find(item => item.type === 'zephyr-gdb');
  const request = JSON.stringify({seq: 1, type: 'request', command: 'initialize', arguments: {}});
  const reply = execFileSync(process.execPath, [path.join(extension, adapter.program)], {
    input: 'Content-Length: ' + Buffer.byteLength(request) + '\r\n\r\n' + request,
    timeout: 15000, windowsHide: true, cwd: project
  });
  // Closing stdin can append a terminated event after the initialize response.
  const header = /^Content-Length: (\d+)\r\n\r\n/.exec(reply.toString('ascii', 0, 64));
  assert.ok(header, 'Missing debug protocol frame');
  const start = header[0].length;
  const message = JSON.parse(reply.toString('utf8', start, start + Number(header[1])));
  assert.equal(message.request_seq, 1);
  assert.equal(message.command, 'initialize');
  assert.equal(message.success, true);
  console.log('Installed VSIX verified:', scripts.length, 'scripts, both workers, both guide languages and debug adapter');
}

module.exports = {verifyInstalledRuntime};
