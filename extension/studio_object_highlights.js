'use strict';

const {createHash}=require('node:crypto');

// All positions come from the object index. A declaration, a shadowing local
// and an alias can share a spelling, so never search the buffer by name.
function object_range(api,doc,row,name) {
  if (!row || row.line<1 || row.line>doc.lineCount) return;
  const start=row.column,word=row.spelling || name,end=row.endColumn ?? start+word.length;
  if (!Number.isInteger(start) || !Number.isInteger(end) || end<=start ||
      doc.lineAt(row.line-1).text.slice(start,end)!==word) return;
  return new api.Range(row.line-1,start,row.line-1,end);
}

class StudioObjectHighlights {
  constructor(api,owns) {
    this.api=api;this.owns=owns;this.snapshots=new WeakMap();
    const color=id=>new api.ThemeColor(id);
    const make=options=>api.window.createTextEditorDecorationType(options);
    const occurrence=(border,decoration)=>make({backgroundColor:color('editor.wordHighlightBackground'),
      borderWidth:'0 0 2px 0',borderStyle:decoration,borderColor:color(border)});
    this.styles={
      read:occurrence('editorInfo.foreground','solid'),
      write:occurrence('editorWarning.foreground','solid'),
      readwrite:occurrence('editorWarning.foreground','double'),
      reference:occurrence('editorInfo.foreground','dotted'),
      line:make({isWholeLine:true,backgroundColor:color('editor.rangeHighlightBackground'),
        overviewRulerColor:color('editorInfo.foreground'),overviewRulerLane:api.OverviewRulerLane.Right}),
      current:make({backgroundColor:color('editor.wordHighlightStrongBackground'),
        border:'1px solid',borderColor:color('focusBorder'),fontWeight:'bold'})
    };
    this.listeners=[api.window.onDidChangeVisibleTextEditors(()=>this.refresh()),
      api.workspace.onDidChangeTextDocument(e=>{if (e.contentChanges.length && this.byFile?.has(e.document.uri.toString())) this.refresh();})];
  }

  set(item,selected,files) {
    this.item=item;this.selected=selected;this.files=files;this.byFile=new Map();
    for (const row of item.uses) {
      if (!this.byFile.has(row.uri)) this.byFile.set(row.uri,[]);
      this.byFile.get(row.uri).push(row);
    }
    if (!this.byFile.has(selected.uri)) this.byFile.set(selected.uri,[]);
    this.refresh();
  }

  matches(doc,file) {
    if (!file || file.stale) return false;
    let saved=this.snapshots.get(doc);
    if (saved?.version!==doc.version || !saved) {
      saved={version:doc.version,digest:createHash('sha256').update(doc.getText()).digest('hex')};
      this.snapshots.set(doc,saved);
    }
    return saved.digest===file.digest;
  }

  refresh() {
    for (const editor of this.api.window.visibleTextEditors) {
      const doc=editor.document,uri=doc.uri.toString(),rows=this.byFile?.get(uri);
      const ranges={read:[],write:[],readwrite:[],reference:[],line:[],current:[]};
      if (rows && this.owns(editor) && this.matches(doc,this.files.get(uri))) {
        for (const row of rows) {
          const range=object_range(this.api,doc,row,this.item.name);
          if (!range) continue;
          const role=['read','write','readwrite'].includes(row.role)?row.role:'reference';
          ranges[role].push(range);
        }
        if (this.selected.uri===uri) {
          const range=object_range(this.api,doc,this.selected,this.item.name);
          if (range) {ranges.current.push(range);ranges.line.push(range);}
        }
      }
      for (const [key,style] of Object.entries(this.styles)) editor.setDecorations(style,ranges[key]);
    }
  }

  clear() {this.byFile=this.files=this.selected=this.item=undefined;this.refresh();}
  dispose() {
    for (const d of [...this.listeners,...Object.values(this.styles)]) d.dispose();
  }
}

module.exports={StudioObjectHighlights,object_range};
