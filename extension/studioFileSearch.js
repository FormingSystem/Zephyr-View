'use strict';

const {matchingTargets}=require('./media/design/fuzzy');

/** Keep discovery local to one picker session. Only visible matches cross the webview boundary. */
class studio_file_search {
  constructor(catalog,label,open_files=()=>[]) {
    this.catalog=catalog;this.label=label;this.open_files=open_files;
  }

  async index(kind,scope) {
    const found=await this.catalog.list(kind,scope);
    for (const uri of this.open_files())
      if (this.catalog.root_for(uri,scope,kind)) found.set(uri.toString(),uri);
    return [...found.values()].map(uri=>{
      const path=this.label(uri).replaceAll('\\','/'), searchable=path.toLowerCase();
      return {uri,path,searchable,name:searchable.slice(searchable.lastIndexOf('/')+1)};
    }).sort((a,b)=>a.path.localeCompare(b.path));
  }

  // A longer query can only remove candidates. Re-rank in the original
  // catalog order so a former exact hit cannot win a later tie. Retain a
  // few prefixes for Backspace, bounded by this picker session and its size.
  matches(snapshot,index,term) {
    if (!term) return index;
    const cache=snapshot.searches;
    const previous=cache.get(term);
    if (previous) {
      cache.delete(term);
      cache.set(term,previous);
      return previous.ranked;
    }
    let candidates=index;
    for (const [prefix,{ordered}] of cache) {
      if (ordered.length<candidates.length && term.startsWith(prefix)) candidates=ordered;
    }
    const ordered=[];
    const ranked=matchingTargets(candidates,term,ordered);
    cache.set(term,{ordered,ranked});
    snapshot.retained+=ordered.length;
    while (cache.size>1 && (cache.size>8 || snapshot.retained>index.length*2)) {
      const key=cache.keys().next().value;
      snapshot.retained-=cache.get(key).ordered.length;
      cache.delete(key);
    }
    return ranked;
  }

  async page(kind,{session,request,query='',offset=0}) {
    const scope=this.catalog.scope();
    const key=JSON.stringify([kind,session??request,scope.roots.map(String),scope.nested.map(String)]);
    if (session===undefined || this.snapshot?.key!==key) this.snapshot={key,index:this.index(kind,scope),searches:new Map(),retained:0};
    const snapshot=this.snapshot;
    let index;
    try {index=await snapshot.index;}
    catch (error) {if (this.snapshot===snapshot) this.snapshot=undefined;throw error;}
    const term=typeof query==='string'?query.trim().toLowerCase().replaceAll('\\','/'):'';
    const matches=this.matches(snapshot,index,term);
    const start=Number.isSafeInteger(offset) && offset>=0?offset:0;
    return {files:matches.slice(start,start+32),offset:start,total:matches.length};
  }
}

module.exports={studio_file_search};
