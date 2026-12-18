'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

const maxSize = 512 * 1024 * 1024;

async function responseFor(source, signal, request) {
  let url = new URL(source);
  for (let hops = 0; hops <= 6; hops++) {
    if (url.protocol !== 'https:' || url.username || url.password) throw Error('HTTPS required');
    const response = await request(url.href, {signal, redirect:'manual', credentials:'omit',
      headers:{'Accept-Encoding':'identity','User-Agent':'Zephyr-View',Accept:'application/octet-stream'}});
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (!next || ![301,302,303,307,308].includes(response.status)) throw Error('HTTP ' + response.status);
    url = new URL(next, url);
  }
  throw Error('Too many redirects');
}

// Only publish a complete verified payload. Never replace an existing file.
async function downloadFile({url,sha256}, destination, {signal,onProgress,request=fetch} = {}) {
  if (!path.isAbsolute(destination) || !/^[a-f0-9]{64}$/.test(sha256)) throw Error('Invalid download');
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort',abort,{once:true});
  const timer = setTimeout(abort,45000);
  const partial = path.join(path.dirname(destination),'.zephyr-'+randomUUID()+'.part');
  let file;
  try {
    file = await fs.open(partial,'wx',0o600);
    const response = await responseFor(url, controller.signal, request);
    const total = Number(response.headers.get('content-length')) || undefined;
    if (total > maxSize) throw Error('Download too large');
    const hash = createHash('sha256');
    let received = 0;
    for await (const chunk of response.body) {
      controller.signal.throwIfAborted();
      timer.refresh();
      received += chunk.byteLength;
      if (received > maxSize) throw Error('Download too large');
      hash.update(chunk);
      await file.writeFile(chunk);
      onProgress?.(received,total);
    }
    await file.close();
    controller.signal.throwIfAborted();
    if (!received || (total && total !== received) || hash.digest('hex') !== sha256)
      throw Error('SHA-256 verification failed');
    await fs.copyFile(partial,destination,fs.constants.COPYFILE_EXCL);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
    controller.abort();
    if (file) {
      await file.close();
      await fs.rm(partial,{force:true});
    }
  }
}

module.exports = {downloadFile};
