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

  async page(kind,{session,request,query='',offset=0}) {
    const scope=this.catalog.scope();
    const key=JSON.stringify([kind,session??request,scope.roots.map(String),scope.nested.map(String)]);
    if (session===undefined || this.snapshot?.key!==key) this.snapshot={key,index:this.index(kind,scope)};
    const snapshot=this.snapshot;
    let index;
    try {index=await snapshot.index;}
    catch (error) {if (this.snapshot===snapshot) this.snapshot=undefined;throw error;}
    const term=typeof query==='string'?query.trim().toLowerCase():'';
    if (snapshot.query!==term) {
      snapshot.matches=term?matchingTargets(index,term):index;
      snapshot.query=term;
    }
    const start=Number.isSafeInteger(offset) && offset>=0?offset:0;
    return {files:snapshot.matches.slice(start,start+32),offset:start,total:snapshot.matches.length};
  }
}

module.exports={studio_file_search};
