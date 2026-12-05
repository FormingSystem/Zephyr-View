'use strict';

const fs=require('node:fs/promises');
const path=require('node:path').posix;
const {Registry,parseRawGrammar,INITIAL}=require('vscode-textmate');
const {loadWASM,OnigScanner,OnigString}=require('vscode-oniguruma');
const {active_theme}=require('./studioSyntaxTheme');
const symbolScopes=new Map([['function','entity.name.function'],['type','entity.name.type'],['member','variable.other.property'],
  ['object','variable.other.readwrite'],['macro','entity.name.function.preprocessor']]);
let engine;
function oniguruma() {
  engine??=fs.readFile(require.resolve('vscode-oniguruma/release/onig.wasm')).then(bytes=>loadWASM(bytes))
    .then(()=>({createOnigScanner:patterns=>new OnigScanner(patterns),createOnigString:text=>new OnigString(text)}));
  return engine;
}

/** Use the languages, grammars and injections actually contributed to this VS Code installation. */
class grammar_catalog {
  constructor(api) {
    this.scopes=new Map();this.files=new Map();this.languages=new Map();this.injections=new Map();
    for (const extension of api.extensions.all) {
      const contributions=extension.packageJSON.contributes || {};
      for (const item of contributions.languages || [])
        for (const name of [...item.extensions || [],...item.filenames || []]) this.files.set(name.toLowerCase(),item.id);
      for (const item of contributions.grammars || []) {
        this.scopes.set(item.scopeName,api.Uri.joinPath(extension.extensionUri,item.path));
        if (item.language) this.languages.set(item.language,item.scopeName);
        for (const target of item.injectTo || []) {
          const injections=this.injections.get(target) || [];
          injections.push(item.scopeName);this.injections.set(target,injections);
        }
      }
    }
  }

  scope(file) {
    const name=path.basename(file.replaceAll('\\','/')).toLowerCase();
    return this.languages.get(this.files.get(name) || this.files.get(path.extname(name)));
  }

  registry(api,theme) {
    return new Registry({theme,onigLib:oniguruma(),getInjections:scope=>this.injections.get(scope),
      loadGrammar:async scope=>{
        // A resolved graph symbol has no surrounding declaration. Supply its known TextMate scope.
        const [language,role]=scope.split('.zephyr-symbol-');
        if (symbolScopes.has(role)) return {scopeName:scope,patterns:[{match:'[A-Za-z_]\\w*',name:symbolScopes.get(role)+'.'+language.split('.').at(-1)}]};
        const uri=this.scopes.get(scope);
        return uri ? parseRawGrammar(Buffer.from(await api.workspace.fs.readFile(uri)).toString('utf8'),uri.path) : null;
      }});
  }
}

/** Preserve grammar state across physical lines, including multiline comments and preprocessor bodies. */
async function tokenize(grammar,text,current) {
  let state=INITIAL,lastYield=Date.now();
  const lines=[];
  for (const line of text.split('\n')) {
    if (!current()) return;
    const result=grammar.tokenizeLine2(line,state,60);
    state=result.ruleStack;
    const spans=[];
    for (let i=0;i<result.tokens.length;i+=2) {
      // VS Code encodes the font style in bits 11–14 and foreground index in bits 15–23.
      const metadata=result.tokens[i+1],color=(metadata>>>15)&0x1ff,style=(metadata>>>11)&0xf;
      if (color>1 || style) spans.push(result.tokens[i],result.tokens[i+2]??line.length,color,style);
    }
    lines.push(spans);
    if (Date.now()-lastYield>12) {await new Promise(resolve=>setImmediate(resolve));lastYield=Date.now();}
  }
  return lines;
}

class studio_syntax {
  constructor(api,send) {
    this.api=api;this.send=send;this.requests=new Map();
    this.events=[
      api.workspace.onDidChangeConfiguration(e=>{
        if (['editor.tokenColorCustomizations','workbench.colorTheme'].some(key=>e.affectsConfiguration(key))) this.reset();
      }),
      api.extensions.onDidChange(()=>this.reset())
    ];
  }
  reset() {
    this.requests.clear();
    this.registry?.then(reg=>reg?.dispose()).catch(()=>{});
    this.registry=undefined;this.catalog=undefined;
    this.send({type:'syntaxRefresh'});
  }
  dispose() {
    this.send=()=>{};
    this.events.forEach(event=>event.dispose());this.reset();
  }
  async highlight({channel,request,file,text,theme,snippets}) {
    const diagram=channel==='diagram';
    if (!Number.isSafeInteger(request)) return;
    if (diagram) {
      if (!Array.isArray(snippets) || snippets.length>64 || snippets.some(s=>typeof s?.file!=='string' ||
          typeof s.text!=='string' || s.text.length>4096)) return;
    } else if (!['preview','draft','buffer','project','projectBuffer'].includes(channel) ||
        typeof file!=='string' || typeof text!=='string') return;
    this.requests.set(channel,request);
    const current=()=>this.requests.get(channel)===request;
    const result={type:'syntaxColors',channel,request};
    if (!diagram && text.length>256*1024) return this.send(result);
    try {
      const api=this.api,name=theme || api.workspace.getConfiguration('workbench').get('colorTheme');
      if (!this.registry || name!==this.name) {
        this.name=name;
        this.requests.clear();this.requests.set(channel,request);
        this.registry?.then(reg=>reg?.dispose()).catch(()=>{});
        this.catalog=new grammar_catalog(api);
        const catalog=this.catalog;
        this.registry=active_theme(api,name).then(theme=>theme && catalog.registry(api,theme));
      }
      const registry=await this.registry;
      if (registry && current()) {
        const color=async(file,source,role)=>{
          let scope=this.catalog.scope(file);
          if (scope && symbolScopes.has(role) && /^[A-Za-z_]\w*$/.test(source)) scope+='.zephyr-symbol-'+role;
          const grammar=scope && await registry.loadGrammar(scope);
          return grammar && current() ? tokenize(grammar,source,current) : undefined;
        };
        if (diagram) {
          result.snippets=[];
          // Each label is a separate source fragment. Comment and macro state end at the node boundary.
          for (const snippet of snippets) {
            if (!current()) return;
            result.snippets.push(await color(snippet.file,snippet.text,snippet.kind));
            if (result.snippets.length%8===0) await new Promise(resolve=>setImmediate(resolve));
          }
        } else result.lines=await color(file,text);
        result.palette=registry.getColorMap();
      }
    } catch {
      // Unavailable third-party grammars or themes leave the editable plain-text view intact.
    }
    if (current()) await this.send(result);
  }
}

module.exports={studio_syntax,grammar_catalog,tokenize};
