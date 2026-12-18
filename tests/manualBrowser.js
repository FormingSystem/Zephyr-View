'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');

// Chrome appends com.google.Chrome.XXXXXX/SingletonSocket to TMPDIR.
// Stay below the Unix socket path limit on hosted checkouts by using a
// short, isolated sibling of the test host's own temporary directory.
async function manualBrowserDirectory(t) {
  const cache=path.resolve(__dirname,'../.cache');
  await fs.mkdir(cache,{recursive:true});
  const dir=await fs.mkdtemp(path.join(cache,'m-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200}));
  return dir;
}

module.exports={manualBrowserDirectory};
