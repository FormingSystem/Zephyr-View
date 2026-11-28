'use strict';

const {parse}=require('jsonc-parser');
const {parseRawGrammar}=require('vscode-textmate');
const path=require('node:path').posix;

const groups={
  comments:['comment','punctuation.definition.comment'], strings:['string','meta.embedded.assembly'],
  keywords:['keyword - keyword.operator','keyword.control','storage','storage.type'], numbers:['constant.numeric'],
  types:['entity.name.type','entity.name.class','support.type','support.class'],
  functions:['entity.name.function','support.function'], variables:['variable','entity.name.variable']
};

function customization_rules(custom) {
  const rules=[];
  for (const [key,scope] of Object.entries(groups)) {
    const value=custom?.[key];
    if (value) rules.push({scope,settings:typeof value==='string'?{foreground:value}:value});
  }
  return rules.concat(custom?.textMateRules || []);
}

function matches_theme(selector,name) {
  return [...selector.matchAll(/\[([^\]]+)\]/g)].some(([,pattern])=>{
    const expression=pattern.split('*').map(part=>part.replace(/[.*+?^$()|[\]\\]/g,'\\$&')).join('.*');
    return new RegExp('^'+expression+'$').test(name);
  });
}

/** Only follow includes declared by an installed theme inside its own extension. */
async function theme_rules(root,file,read,join,seen=new Set()) {
  const uri=join(root,file);
  if (!uri.path.startsWith(root.path.replace(/\/$/,'')+'/') || seen.has(uri.path)) return [];
  seen.add(uri.path);
  const text=Buffer.from(await read(uri)).toString('utf8');
  if (/^\s*</.test(text)) return parseRawGrammar(text,'theme.tmTheme').settings || [];
  const theme=parse(text);
  const relative=name=>path.join(path.dirname(file),name);
  const base=theme.include ? await theme_rules(root,relative(theme.include),read,join,seen) : [];
  const rules=typeof theme.tokenColors==='string' ? await theme_rules(root,relative(theme.tokenColors),read,join,seen) : theme.tokenColors;
  return base.concat(rules || []);
}

async function active_theme(api,name) {
  const config=api.workspace.getConfiguration('editor').get('tokenColorCustomizations') || {};
  for (const extension of api.extensions.all) {
    const theme=extension.packageJSON.contributes?.themes?.find(item=>item.id===name || item.label===name);
    if (!theme) continue;
    const rules=await theme_rules(extension.extensionUri,theme.path,uri=>api.workspace.fs.readFile(uri),api.Uri.joinPath);
    rules.push(...customization_rules(config));
    for (const [selector,custom] of Object.entries(config)) {
      if (selector.startsWith('[') && matches_theme(selector,name)) rules.push(...customization_rules(custom));
    }
    return {name,settings:rules};
  }
}

module.exports={active_theme,theme_rules,customization_rules,matches_theme};
