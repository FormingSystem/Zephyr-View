'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {parentPort, workerData} = require('node:worker_threads');

const aliases = new Map(Object.entries({
  互斥锁:'mutex', 信号量:'semaphore', 消息队列:'message queue', 工作队列:'workqueue',
  定时器:'timer', 中断:'interrupt', 线程:'thread', 调度:'scheduling', 设备树:'devicetree',
  串口:'uart', 蓝牙:'bluetooth', 调试:'debug', 构建:'build', 内存:'memory'
}));

function parseGuide(file, text, emit) {
  const lines = text.split(/\r?\n/);
  const rst = file.endsWith('.rst');
  let title = path.basename(file, path.extname(file)), start = 0, fence;
  function flush(end) {
    if (end <= start) return;
    const body = lines.slice(start, end).join('\n');
    if (!body.trim() || (rst && !start && !body.replace(/^\s*\.\. _.*:\s*$/gm, '').trim())) return;
    emit({title, body, line:start + 1});
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = !rst && line.match(/^ {0,3}(\x60{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = rst
      ? (/^\S/.test(line) && /^([=~^*#"+_-])\1{2,}\s*$/.test(lines[i+1] || '') && line.trim())
      : line.match(/^#{1,6}\s+(.+)/)?.[1];
    if (!heading) continue;
    flush(i);
    title = heading;
    start = i;
  }
  flush(lines.length);
}

// Documentation anchors only. Type resolution and definition lookup remain
// with the C/C++ providers. Never treat a function call as an API declaration.
function parseHeader(text, emit) {
  let offset = 0, line = 1;
  for (const match of text.matchAll(/\/\*\*([\s\S]*?)\*\//g)) {
    const after = match.index + match[0].length;
    const tail = text.slice(after, after + 800);
    const declaration = tail.match(/^\s*(#\s*define\s+[A-Za-z_]\w*[^\n]*|[^#;{}\/]*?[;{])/);
    if (!declaration) continue;
    const signature = declaration[1].trim();
    const name = signature.match(/^#\s*define\s+(\w+)/)?.[1] ||
      signature.match(/^([a-zA-Z_][\w\s*]*?[\s*])([A-Za-z_]\w*)\s*\(/)?.[2] ||
      signature.match(/^(?:struct|enum|union)\s+(\w+)\s*\{/)?.[1];
    if (!name) continue;
    const position = after + tail.search(/\S/);
    while (offset < position) if (text[offset++] === '\n') line++;
    const comment = match[1].replace(/^\s*\* ?/gm, '').replace(/@brief\s+/, '').trim();
    emit({title:name, line, body:signature.replace(/\s*\{$/, '') + '\n\n' + comment});
  }
}

const normalize = value => value.trim().toLowerCase().replace(/\(\s*\)$/, '').replace(/\s+/g, ' ');

function excerpt(body, found) {
  const start = found > 90 ? found - 65 : 0;
  let text = body.slice(start,start+280);
  if (start) text = '… '+text.replace(/^\S*\s+/,'');
  return text.replace(/^([=~^*#"+_-])\1{2,}\s*$/gm,'')
    .replace(/:[\w:]+:\x60([^\x60]+)\x60/g,'$1')
    .replace(/\s+/g,' ').trim().slice(0,200);
}

class ManualIndex {
  constructor() {
    this.rows = [];
    this.cache = new Map();
    this.contents = {all:[], api:[], doc:[], guide:[]};
    this.files = 0;
    this.partial = false;
  }

  add(kind, file, text) {
    this.files++;
    this.cache.clear();
    const emit = ({title, line, body}) => {
      if (this.rows.length >= 50000) { this.partial = true; return; }
      const name = normalize(title);
      const chapter = kind === 'doc' && path.basename(file,path.extname(file)).replace(/[_-]/g,' ') === name;
      this.contents.all.push(this.rows.length);
      this.contents[kind].push(this.rows.length);
      this.rows.push({kind, file, title, line, body, name, chapter, search:(file+'\n'+body).toLowerCase()});
    };
    if (kind === 'api') parseHeader(text, emit);
    else parseGuide(file, text, emit);
  }

  rank(query) {
    if (!query) return this.contents;
    if (this.cache.has(query)) return this.cache.get(query);
    const terms = query.split(' ').filter(Boolean).slice(0, 12);
    const translated = terms.map(term=>aliases.get(term) || term);
    const hits = {all:[], api:[], doc:[], guide:[]};
    const buckets = Array.from({length:7}, () => []);
    const original = terms.join(' '), english = translated.join(' ');
    for (const [id, row] of this.rows.entries()) {
      const words = row.kind === 'guide' ? terms : translated;
      if (!words.every(word => row.search.includes(word) || row.name.includes(word))) continue;
      const phrase = row.kind === 'guide' ? original : english;
      // Prefer the relevant chapter over short headings in unrelated guides.
      const chapter = row.chapter && (row.name === phrase || row.name === phrase+'s' || row.name === phrase+'es');
      const score = chapter || (row.kind === 'api' && row.name === phrase) ? 0 :
        row.name === phrase ? 1 : row.name.startsWith(phrase) ? 2 : row.name.includes(phrase) ? 3 :
        words.every(word => row.name.includes(word)) ? 4 : row.search.includes(phrase) ? 5 : 6;
      buckets[score].push(id);
    }
    for (const bucket of buckets) for (const id of bucket) {
      hits.all.push(id);
      hits[this.rows[id].kind].push(id);
    }
    if (this.cache.size >= 24) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(query, hits);
    return hits;
  }

  search({query = '', kind = 'all', page = 0} = {}) {
    const term = normalize(query.slice(0, 120));
    const hits = this.rank(term);
    const ids = Object.hasOwn(hits, kind) ? hits[kind] : hits.all;
    const counts = Object.fromEntries(Object.entries(hits).map(([key,list]) => [key,list.length]));
    const start = Math.max(0, Math.min(Math.ceil(ids.length / 20) - 1, Math.trunc(page) || 0)) * 20;
    const terms = term.split(' ').slice(0,12);
    const translated = terms.map(word => aliases.get(word) || word);
    const items = ids.slice(start, start+20).map(id => {
      const {kind, file, title, line, body} = this.rows[id];
      const words = kind === 'guide' ? terms : translated;
      const lower = body.toLowerCase();
      let match = words.join(' ');
      let found = lower.indexOf(match);
      if (found < 0) {
        match = words.find(word=>lower.includes(word)) || '';
        found = match ? lower.indexOf(match) : -1;
      }
      const location = kind === 'api' || found < 0 ? line : line + body.slice(0, found).split('\n').length - 1;
      return {id, kind, file, title:title.slice(0,180), line:location, match,
        snippet:excerpt(body,found),
        preview:body.slice(Math.max(0, found-600), Math.max(0, found-600)+3400)};
    });
    return {counts, items, start, files:this.files, partial:this.partial};
  }
}

async function collect(index, {root, extension, chinese}, progress) {
  const suffix = chinese ? '.md' : '.en.md';
  const guides = (await fs.readdir(path.join(extension, 'guides'))).filter(file =>
    chinese ? file.endsWith('.md') && !file.endsWith('.en.md') : file.endsWith(suffix));
  for (const file of ['GETTING_STARTED'+suffix, ...guides.map(name=>'guides/'+name)]) {
    index.add('guide',file,await fs.readFile(path.join(extension,file),'utf8'));
  }
  if (!root) return;
  progress();
  const dirs = ['include/zephyr','doc'];
  const realRoot = await fs.realpath(root);
  const pending = [];
  let bytes = 0, last = Date.now();
  const read = async file => {
    const full = path.join(root,file);
    try {
      const info = await fs.stat(full);
      if (info.size > 1024*1024 || bytes + info.size > 48*1024*1024) {index.partial = true;return;}
      bytes += info.size;
      return await fs.readFile(full,'utf8');
    } catch { index.partial = true; }
  };
  async function flush() {
    const files = pending.splice(0);
    const texts = await Promise.all(files.map(read));
    for (const [i,file] of files.entries()) {
      if (texts[i] !== undefined) index.add(file.endsWith('.h')?'api':'doc',file,texts[i]);
    }
    if (Date.now()-last >= 350) {last = Date.now();progress();}
  }
  for (const dir of dirs) {
    let entries;
    try {
      const full = path.join(root,dir);
      const relative = path.relative(realRoot,await fs.realpath(full));
      if (relative.startsWith('..') || path.isAbsolute(relative)) {index.partial = true;continue;}
      entries = await fs.readdir(full,{withFileTypes:true});
      entries.sort((a,b)=>a.name.localeCompare(b.name,'en'));
    } catch { index.partial = true;continue; }
    for (const entry of entries) {
      const file = dir+'/'+entry.name;
      if (entry.isDirectory() && !/^[._]|^(build|releases|images)$/.test(entry.name)) {
        if (dirs.length < 4096) dirs.push(file);
        else index.partial = true;
      }
      if (!entry.isFile() || !(file.startsWith('doc/') ? /\.(rst|md)$/.test(file) : file.endsWith('.h'))) continue;
      pending.push(file);
      if (pending.length === 12) await flush();
      if (index.files >= 5000 || bytes >= 48*1024*1024 || index.rows.length >= 50000) {
        index.partial = true;
        return;
      }
    }
  }
  await flush();
}

// One worker per open manual. The host never copies the complete documentation
// into a webview. Only the requested page crosses the worker boundary.
if (parentPort && workerData?.task === 'zephyr-view:manual') {
  const index = new ManualIndex();
  let request = workerData.request;
  let loading = true;
  const reply = () => parentPort.postMessage({...index.search(request),loading,sequence:request.sequence});
  parentPort.on('message', next => {request = next;reply();});
  collect(index,workerData,reply).then(()=>{loading=false;reply();},error=>parentPort.postMessage({error:error.message}));
}

module.exports = {ManualIndex, collect};
