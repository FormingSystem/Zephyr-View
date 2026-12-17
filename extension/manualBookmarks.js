'use strict';

const {createHash}=require('node:crypto');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const limit=80;

function bookmarkKey({kind,file,title,parents}) {
  // Match the heading path, never the current query hit or a volatile row ID.
  return digest([kind,file,title.slice(0,180),parents?.map(parent=>parent.title) || []]);
}

function valid(entry) {
  return ['guide','doc','api'].includes(entry?.kind) &&
    typeof entry.file==='string' && typeof entry.title==='string' &&
    Array.isArray(entry.parents) && entry.parents.every(parent=>typeof parent?.title==='string') &&
    entry.key===bookmarkKey(entry);
}

function resolveBookmark(index,entry) {
  const source=index.sources.get(entry.file);
  if (source?.kind!==entry.kind) return;
  let chapter;
  for (let i=0;i<source.count;i++) {
    const row=index.rows[source.start+i];
    if (row.title.slice(0,180)!==entry.title || bookmarkKey(row)!==entry.key) continue;
    // Two indistinguishable headings must not silently open the wrong section.
    if (chapter) return;
    chapter={...index.chapter(entry.file,i),kind:source.kind};
  }
  return chapter;
}

class ManualBookmarks {
  constructor(state,chinese) {
    this.state=state;
    this.language=chinese ? 'zh' : 'en';
    this.pending=Promise.resolve();
  }

  select(root) {
    const path=process.platform==='win32' ? root?.toLowerCase() : root;
    this.scope='zephyrView.manual.saved.'+this.language+'.'+digest(path || '');
    const saved=this.state?.get(this.scope);
    this.list=Array.isArray(saved) ? saved.filter(valid).slice(0,limit) : [];
  }

  get(key) {
    return this.list.find(entry=>entry.key===key);
  }

  // Serialize rapid clicks. Publish only successful writes to the active checkout.
  change(key,item) {
    const scope=this.scope;
    const write=async()=>{
      if (this.scope!==scope) return;
      const next=this.list.filter(entry=>entry.key!==key);
      if (item) {
        if (next.length===limit) return 'full';
        const {kind,file,title}=item;
        const parents=item.parents?.map(({title})=>({title})) || [];
        next.unshift({kind,file,title,parents,key});
      }
      await this.state?.update(scope,next.length ? next : undefined);
      if (this.scope===scope) this.list=next;
    };
    this.pending=this.pending.then(write).catch(()=>'write');
    return this.pending;
  }
}

module.exports={ManualBookmarks,bookmarkKey,resolveBookmark};
