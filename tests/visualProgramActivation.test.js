'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

test('activation and an unconfigured Studio open leave both editors unloaded', async t => {
  const callbacks = new Map();
  const folder = {name:'watch', uri:{path:'/watch', toString:()=>'file:///watch'}};
  let cmake = '', prompts = 0, provider;
  const panelRequest = Error('Stop at the panel creation boundary');
  const api = {
    env:{language:'en'}, ViewColumn:{Active:-1},
    Uri:{joinPath:(uri, name)=>({path:uri.path+'/'+name})},
    commands:{registerCommand:(id,run)=>callbacks.set(id,run)},
    workspace:{
      isTrusted:true, getConfiguration:()=>({get(){}}), onDidCloseTextDocument(){},
      fs:{readFile:async()=>Buffer.from(cmake)}
    },
    window:{
      showInformationMessage:async()=>{prompts++;},
      registerCustomEditorProvider:(_,editor)=>{provider=editor;},
      createWebviewPanel(type) {
        assert.equal(type,'zephyrWorkbench.projectStudio');
        throw panelRequest;
      }
    },
    languages:{registerCodeLensProvider(){}}
  };
  const load = Module._load;
  t.mock.method(Module, '_load', function(name,...rest) {
    return name==='vscode' ? api : load.call(this,name,...rest);
  });
  const loaded = name => Boolean(require.cache[require.resolve('../extension/'+name)]);
  const project = ['studio_application_panel','studio_project_flow','studio_editor_definitions','studioProjectSourceHost'];
  const designer = ['studioDesignerSource','studioProgramSymbols','visualProgramFiles','firmwareLog','program_source_preview'];
  const {registerVisualProgram} = require('../extension/visualProgramEditor');
  registerVisualProgram({subscriptions:[],extensionUri:folder.uri,workspaceState:{get(){}}},{folder:()=>folder});
  assert.equal(typeof provider.resolveCustomTextEditor,'function');
  assert.deepEqual(['studio_application_target',...project,...designer].filter(loaded),[]);
  const open = callbacks.get('zephyrWorkbench.openProgrammingStudio');
  await open();
  assert.equal(prompts,1);
  assert.deepEqual([...project,...designer].filter(loaded),[]);

  cmake = 'find_package(Zephyr REQUIRED)\nproject(watch)\n';
  await assert.rejects(open(),error=>error===panelRequest);
  assert.deepEqual(project.filter(loaded),project);
  assert.deepEqual(designer.filter(loaded),[]);
});
