'use strict';

const languageDirectory=/\/(en|zh(?:-cn)?)(?=\/)/i;
const languageSuffix=/\.(en|zh(?:-cn)?)$/i;

/** Match explicit translations only. A lone source stays available in either UI. */
class ManualLocales {
  constructor(chinese) {
    this.order=chinese ? ['zh-cn','zh','','en'] : ['en','','zh-cn','zh'];
    this.hidden=new Set();
    this.links=new Map();
  }

  select(files) {
    if (files.length<2 || !files.some(file=>languageDirectory.test(file) || /\.(?:en|zh(?:-cn)?)\.(?:md|rst)$/i.test(file))) return files;
    const groups=new Map();
    for (const file of files) {
      const dot=file.lastIndexOf('.'),stem=file.slice(0,dot),ext=file.slice(dot);
      const suffix=languageSuffix.exec(stem);
      const tag=suffix || languageDirectory.exec(stem);
      // Keep the directory position in the key. doc/en/a and doc/zh/a can
      // be siblings without consuming an unrelated doc/a.
      const base=suffix ? stem.slice(0,suffix.index) : stem;
      const key=base.replace(languageDirectory,'/\0');
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push({file,ext,language:tag?.[1].toLowerCase() || '',base:suffix && base+ext});
    }
    for (const group of groups.values()) {
      if (group.length<2) continue;
      // A translated Markdown edition can accompany an RST original.
      // If two originals exist, pair by format instead of guessing.
      if (new Set(group.map(item=>item.language)).size===group.length) this.pair(group);
      else for (const ext of ['.md','.rst']) this.pair(group.filter(item=>item.ext===ext));
    }
    return files.filter(file=>!this.hidden.has(file));
  }

  pair(group) {
    if (group.length<2 || new Set(group.map(item=>item.language)).size!==group.length) return;
    const chosen=group.reduce((a,b)=>this.order.indexOf(a.language)<this.order.indexOf(b.language) ? a : b);
    for (const {file,base} of group) {
      if (file!==chosen.file) {
        this.hidden.add(file);
        this.links.set(file,chosen.file);
      }
      if (base) this.links.set(base,chosen.file);
    }
  }
}

module.exports={ManualLocales,languageDirectory};
