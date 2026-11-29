'use strict';

const path = require('node:path');
const {inspect_buffer,max_bytes} = require('./liveSourceGraph');

const source_suffixes = ['c','h','cc','hh','cpp','hpp','cxx','hxx','ipp','inl','tcc','tpp'];
const source_pattern = '**/*.{'+source_suffixes.flatMap(suffix=>[suffix,suffix.toUpperCase()]).join(',')+'}';
const supports_source = doc => doc && (['c','cpp'].includes(doc.languageId) ||
  source_suffixes.includes(path.extname(doc.uri.path).slice(1).toLowerCase()));

function bounded_source_text(document) {
  const end = document.lineAt(document.lineCount - 1).range.end;
  if (document.offsetAt(end)>max_bytes) return;
  const text=document.getText();
  return Buffer.byteLength(text)<=max_bytes ? text : undefined;
}

function contains_uri(root, uri) {
  if (!root || !uri || root.scheme!==uri.scheme || root.authority!==uri.authority) return false;
  const paths=root.scheme==='file' ? path : path.posix;
  const relative=paths.relative(root.scheme==='file' ? root.fsPath : root.path,root.scheme==='file' ? uri.fsPath : uri.path);
  return relative!=='..' && !relative.startsWith('..'+paths.sep) && !paths.isAbsolute(relative);
}

/** Capture one buffer version and keep the last valid relationships only for that URI. */
function read_source_document(document, previous, options) {
  const uri = document.uri.toString(),text=options?.unlimited?document.getText():bounded_source_text(document);
  const result = text===undefined ? {issue:'size'} : inspect_buffer(document.fileName,text,options);
  const valid = result.graph ? {graph:result.graph,version:document.version} :
    previous?.uri===uri ? {graph:previous.graph,version:previous.version} : {};
  return {...valid, uri, name:path.basename(document.fileName), current:document.version,
    dirty:document.isDirty, issue:result.issue, line:result.line, text:result.issue==='size' ? '' : text};
}

module.exports = {bounded_source_text,read_source_document,source_pattern,source_suffixes,supports_source,contains_uri};
