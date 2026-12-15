'use strict';

const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');

// Bump when the saved lexical graph or the parser's interpretation of a source file changes.
const parser_version='10';
const sha256=value=>createHash('sha256').update(value).digest('hex');
const valid_hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const local=uri=>uri?.scheme==='file' && !uri.authority && typeof uri.fsPath==='string' && path.isAbsolute(uri.fsPath) &&
  !(process.platform==='win32' && uri.fsPath.startsWith('\\\\'));
const same_path=(a,b)=>path.relative(a,b)==='';
const header_size=3*65; // Three ASCII hashes, each followed by a newline.
const lexical_graph=graph=>graph && ['entries','calls','signals','macroSites','symbols'].every(key=>Array.isArray(graph[key]));

class studio_index_cache {
  constructor(folder,trusted) {
    this.folder=folder;this.trusted=trusted;
  }

  allowed(uri,digest) {
    return this.trusted() && local(this.folder) && local(uri) && valid_hash(digest);
  }

  /** Resolve every directory before creating its child. Existing junctions must never redirect a write. */
  async directory(create) {
    const root=await fs.realpath(this.folder.fsPath);
    const parts=['.cache','zephyr-view','project-index-v'+parser_version];
    const expected=path.join(root,...parts);
    if (create) {
      let parent=root;
      for (const part of parts) {
        parent=path.join(parent,part);
        await fs.mkdir(parent).catch(error=>{if(error.code!=='EEXIST') throw error;});
        if (!same_path(await fs.realpath(parent),parent)) return;
      }
    } else if (!same_path(await fs.realpath(expected),expected)) return;
    return expected;
  }

  /** A missing, outdated or unreadable entry is a cache miss. Look up exactly one file by URI. */
  async read(uri,digest) {
    if (!this.allowed(uri,digest)) return;
    let handle;
    try {
      const dir=await this.directory(false);
      if (!dir) return;
      const key=sha256(uri.toString()),file=path.join(dir,key+'.idx');
      if (!same_path(await fs.realpath(file),file)) return;
      handle=await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      if (!(await handle.stat()).isFile()) return;
      const header=Buffer.alloc(header_size);
      if ((await handle.read(header)).bytesRead!==header_size) return;
      const [source,revision,checksum]=header.toString('ascii').split('\n');
      if (source!==key || revision!==digest || !valid_hash(checksum)) return;
      const payload=await handle.readFile();
      if (!this.trusted() || sha256(payload)!==checksum) return;
      const graph=JSON.parse(payload.toString('utf8'));
      return lexical_graph(graph)?graph:undefined;
    } catch {return undefined;}
    finally {await handle?.close().catch(()=>{});}
  }

  /** The caller supplies a graph and digest from a saved disk snapshot. Drafts belong in the in-memory index. */
  async write(uri,digest,graph) {
    if (!this.allowed(uri,digest) || !lexical_graph(graph)) return false;
    let temporary,dir;
    try {
      dir=await this.directory(true);
      if (!dir || !this.trusted()) return false;
      const key=sha256(uri.toString()),file=path.join(dir,key+'.idx');
      const existing=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT') throw error;});
      if (existing && !existing.isFile()) return false;
      const payload=Buffer.from(JSON.stringify(graph)),header=[key,digest,sha256(payload),''].join('\n');
      temporary=path.join(dir,key+'-'+randomUUID()+'.tmp');
      await fs.writeFile(temporary,Buffer.concat([Buffer.from(header),payload]),{flag:'wx',mode:0o600});
      if (!this.trusted() || !same_path(await fs.realpath(dir),dir)) return false;
      await fs.rename(temporary,file);
      temporary=undefined;
      return true;
    } catch {return false;}
    finally {
      if (temporary && await fs.realpath(dir).then(actual=>same_path(actual,dir),()=>false)) await fs.unlink(temporary).catch(()=>{});
    }
  }
}

module.exports={studio_index_cache};
