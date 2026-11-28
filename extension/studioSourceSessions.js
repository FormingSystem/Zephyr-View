'use strict';

const {randomUUID}=require('node:crypto');

/** A replacement webview can recover only a document previously opened in the same design. */
class studio_source_sessions {
  constructor() {this.designs=new Map();}

  attach(folder,design) {
    const key=JSON.stringify([folder?.toString(),design.toString()]);
    const entry=this.designs.get(key) || {open:false};
    this.designs.delete(key);this.designs.set(key,entry);
    if (this.designs.size>40) this.designs.delete(this.designs.keys().next().value);
    const owner=entry.owner=Symbol(), current=()=>entry.owner===owner;
    return {
      key,
      read:()=>current() ? entry : undefined,
      update:fields=>{if (current()) Object.assign(entry,fields);},
      handshake:()=>current() ? (entry.token=randomUUID()) : undefined
    };
  }
}

module.exports={studio_source_sessions};
