'use strict';

/** Pair a project diagram with one VS Code editor group. Keep other groups independent. */
class studio_native_editors {
  constructor(api,panel,follow,location) {
    this.api=api;this.panel=panel;this.pending=Promise.resolve();
    const {window}=api;
    this.listeners=[
      window.onDidChangeActiveTextEditor(editor=>{
        if (this.owns(editor) && !this.opening) void follow(editor).catch(error=>{
          if (this.owns(editor)) void panel.webview.postMessage({notice:error.message});
        });
      }),
      window.onDidChangeTextEditorSelection(({textEditor})=>{
        if (this.owns(textEditor) && !this.opening) location(textEditor);
      })
    ];
  }

  owns(editor) {
    const groups=this.api.window.tabGroups.all;
    return this.panel.visible && editor && this.group && groups.includes(this.group) &&
      this.origin===this.panel.viewColumn && editor.viewColumn===this.group.viewColumn;
  }

  /** Serialise group creation and drop requests superseded while a document was loading. */
  show(doc,range,current,preserveFocus=false) {
    const run=async()=>{
      if (!current() || !this.panel.visible || doc.isClosed) return;
      const {window,ViewColumn}=this.api;
      const paired=this.origin===this.panel.viewColumn && window.tabGroups.all.includes(this.group) &&
        this.group.viewColumn!==this.panel.viewColumn;
      const column=paired ? this.group.viewColumn : ViewColumn.Beside;
      if (!paired && !this.panel.active) this.panel.reveal(this.panel.viewColumn,false);
      this.opening=true;
      try {
        const editor=await window.showTextDocument(doc,{viewColumn:column,preview:false,selection:range,...(preserveFocus && {preserveFocus:true})});
        if (editor.viewColumn!==this.panel.viewColumn) {
          this.origin=this.panel.viewColumn;
          this.group=window.tabGroups.all.find(group=>group.viewColumn===editor.viewColumn);
        }
        return current() ? editor : undefined;
      } finally {this.opening=false;}
    };
    const request=this.pending.then(run);
    this.pending=request.catch(()=>{});
    return request;
  }

  dispose() {for (const listener of this.listeners) listener.dispose();}
}

module.exports={studio_native_editors};
