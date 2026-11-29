'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {contains_uri,source_pattern,source_suffixes}=require('./sourceDocument');

const excluded='**/{.git,.hg,.svn,.west,.venv,.cache,node_modules,__pycache__,build,build-*,cmake-build-*}/**';
const binary_suffixes=new Set(('a axf bin bmp bz2 class dll doc docx elf exe gif gz hex ico jar jpeg jpg lib mp3 mp4 '
  +'o obj pdf png pyc so tar wasm webm webp xlsx xz zip 7z').split(' '));

/** Both designer file pickers share the same project roots and source-file policy. */
class studio_project_files {
  constructor(api,roots) {this.api=api;this.roots=roots;}

  scope() {
    const {project,application}=this.roots();
    const others=(this.api.workspace.workspaceFolders || []).map(folder=>folder.uri)
      .filter(uri=>uri.toString()!==project?.toString());
    const roots=project?[project]:[];
    if (application && !roots.some(root=>contains_uri(root,application)) &&
        !others.some(root=>contains_uri(root,application)) && !contains_uri(application,project)) roots.push(application);
    // A multi-root workspace can open a separate project under the current one.
    const nested=others.filter(uri=>roots.some(root=>contains_uri(root,uri)));
    return {roots,nested};
  }

  root_for(uri,{roots,nested}=this.scope(),kind='source') {
    if (!uri || !['file','vscode-remote'].includes(uri.scheme) || uri.query || uri.fragment ||
        nested.some(root=>contains_uri(root,uri))) return;
    const root=roots.find(root=>contains_uri(root,uri));
    if (!root) return;
    const relative=path.posix.relative(root.path,uri.path);
    if (!relative || /(^|\/)(\.git|\.hg|\.svn)(\/|$)/i.test(relative)) return;
    const extension=path.posix.extname(uri.path).slice(1).toLowerCase();
    if (kind==='project' ? !binary_suffixes.has(extension) : source_suffixes.includes(extension)) return root;
  }

  async list(kind='source',scope=this.scope()) {
    const {workspace,RelativePattern}=this.api;
    const pattern=kind==='project'?'**/*':source_pattern;
    // VS Code applies a provider default limit when maxResults is omitted. Page the full index in the host.
    const groups=await Promise.all(scope.roots.map(root=>workspace.findFiles(new RelativePattern(root,pattern),excluded,Number.MAX_SAFE_INTEGER)));
    const files=new Map();
    for (const group of groups) for (const uri of group) {
      if (this.root_for(uri,scope,kind)) files.set(uri.toString(),uri);
    }
    return files;
  }

  async authorized(uri,kind='source') {
    const scope=this.scope(), root=this.root_for(uri,scope,kind);
    if (!root) return false;
    if (uri.scheme==='file') {
      const [base,file]=await Promise.all([fs.realpath(root.fsPath),fs.realpath(uri.fsPath)]);
      const relative=path.relative(base,file);
      if (!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative)) return false;
      // Resolve the canonical target back into project coordinates to exclude links into nested workspaces.
      return !!this.root_for(this.api.Uri.file(path.join(root.fsPath,relative)),scope,kind);
    }
    const {workspace,FileType}=this.api;
    let current=uri;
    while (current.path!==root.path) {
      if ((await workspace.fs.stat(current)).type & FileType.SymbolicLink) return false;
      const parent=path.posix.dirname(current.path);
      if (parent===current.path) return false;
      current=current.with({path:parent});
    }
    return true;
  }
}

module.exports={studio_project_files};
