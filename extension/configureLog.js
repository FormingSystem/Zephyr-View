'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');

// CMake appends successful and failed probes across many configurations.
// Inspect only the end of this run, and only after a failed configure task.
async function watchConfigure(build) {
  const file=path.join(build,'CMakeFiles','CMakeConfigureLog.yaml');
  const before=await fs.stat(file).catch(()=>undefined);
  return async function lldCrashed() {
    let handle;
    try {
      handle=await fs.open(file,'r');
      const stat=await handle.stat();
      if (!stat.isFile()) return false;
      const start=before?.ino===stat.ino && before.size<=stat.size ? before.size : 0;
      const length=Math.min(stat.size-start,65536);
      if (!length) return false;
      const data=Buffer.alloc(length);
      const {bytesRead}=await handle.read(data,0,length,stat.size-length);
      const log=data.toString('utf8',0,bytesRead);
      const last=[...log.matchAll(/^\s*kind:\s*"?try_compile-v\d+"?\s*$/gm)].at(-1);
      if (!last) return false;
      const probe=log.slice(last.index);
      return /\bclang(?:\+\+)?(?:\.exe)?: error: ld\.lld(?:\.exe)? command failed due to signal\b/i.test(probe) &&
        /^\s*exitCode:\s*-?[1-9]\d*\s*$/m.test(probe);
    } catch {
      return false;
    } finally {
      await handle?.close().catch(()=>{});
    }
  };
}

module.exports={watchConfigure};
