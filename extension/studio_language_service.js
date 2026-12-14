'use strict';

const cpp_id='ms-vscode.cpptools';
const clangd_id='llvm-vs-code-extensions.vscode-clangd';

// Enabled extensions can still be inactive until the first C or C++ document opens.
function has_cpp_service(api,uri) {
  if (api.extensions?.getExtension(clangd_id)) return true;
  if (!api.extensions?.getExtension(cpp_id)) return false;
  const engine=api.workspace.getConfiguration('C_Cpp',uri).get('intelliSenseEngine','default');
  return !engine || String(engine).toLowerCase()==='default';
}

module.exports={has_cpp_service,cpp_id,clangd_id};
