'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {fileURLToPath, pathToFileURL} = require('node:url');
const {inspect_buffer} = require('../extension/liveSourceGraph');
const {studio_header_graph} = require('../extension/studioHeaderGraph');
const {export_class_diagram} = require('../extension/studioClassExport');

const firmware = path.join(__dirname, 'fixtures', 'uml-firmware');
const targets = [
  {
    source: 'c_sensor.c', owner: 'c_sensor', kind: 'struct', header: 'sensor_api.h',
    relations: [
      ['calibration', 'composition', 'sample_calibration', 'struct', 'gain'],
      ['input', 'association', 'sample_input', 'struct', 'raw']
    ]
  },
  {
    source: 'cpp_pipeline.cpp', owner: 'calibrated_pipeline', kind: 'class', header: 'pipeline_types.hpp',
    relations: [
      ['sample_stage', 'inheritance', 'sample_stage', 'class', 'process'],
      ['offset', 'composition', 'sample_offset', 'struct', 'bias'],
      ['limit', 'association', 'sample_ceiling', 'struct', 'maximum']
    ]
  }
];
const arrows = {inheritance: '--|>', composition: '*--', association: '-->'};

class FileUri extends URL {
  static file(name) { return new FileUri(pathToFileURL(name)); }
  static joinPath(base, ...parts) { return base.with({path: path.posix.join(base.path, ...parts)}); }
  get scheme() { return 'file'; }
  get authority() { return this.host; }
  get path() { return decodeURIComponent(this.pathname); }
  get fsPath() { return fileURLToPath(this.href); }
  with({path: pathname, authority = this.authority}) {
    const uri = new FileUri(this.href);
    uri.host = authority;
    uri.pathname = pathname.replace(/%/g, '%25');
    return uri;
  }
}

function local_host(document, outputDir) {
  return {
    Uri: FileUri, FileType: {File: 1},
    workspace: {
      isTrusted: true, textDocuments: [document],
      fs: {
        async stat(uri) {
          const stat = await fs.stat(uri.fsPath);
          return {type: stat.isFile() ? 1 : 2, size: stat.size, mtime: stat.mtimeMs};
        },
        readFile: uri => fs.readFile(uri.fsPath),
        writeFile: (uri, data) => fs.writeFile(uri.fsPath, data)
      }
    },
    window: {
      showSaveDialog: async ({defaultUri}) => FileUri.file(path.join(outputDir, path.posix.basename(defaultUri.path))),
      showInformationMessage: async () => undefined
    },
    extensions: {getExtension: () => undefined}
  };
}

async function compilation_directory(temp) {
  if (process.env.ZEPHYR_UML_COMPILE_COMMANDS) {
    const database = path.resolve(process.env.ZEPHYR_UML_COMPILE_COMMANDS);
    assert.equal(path.basename(database), 'compile_commands.json');
    await fs.access(database);
    return path.dirname(database);
  }
  // Exercise the same include resolver without requiring an SDK in the JS test suite.
  const entries = targets.map(({source}) => {
    const file = path.join('src', source);
    const compiler = source.endsWith('.cpp') ? 'c++' : 'cc';
    return {directory: firmware, file, arguments: [compiler, '-I', 'include', '-c', file]};
  });
  await fs.writeFile(path.join(temp, 'compile_commands.json'), JSON.stringify(entries));
  return temp;
}

function exported_alias(text, name, kind) {
  const declaration = text.match(new RegExp('^class "' + name + '" as (T\\d+) <<' + kind + '>> \\{$', 'm'));
  assert.ok(declaration, 'missing ' + kind + ' ' + name + ' in exported PlantUML');
  return declaration[1];
}

function verify_relations(target, diagram, puml, source, header) {
  const owner = diagram.nodes.find(node => node.name === target.owner && !node.file);
  assert.equal(owner?.kind, target.kind);
  assert.match(source[owner.line - 1], new RegExp('^\\s*' + owner.kind + '\\s+' + target.owner + '\\b'));
  const from = exported_alias(puml, target.owner, target.kind);
  const edges = diagram.edges.filter(edge => edge.from === owner.id);
  assert.equal(edges.length, target.relations.length);
  for (const [label, relation, name, kind, member] of target.relations) {
    const edge = edges.find(edge => edge.label === label && edge.kind === relation);
    assert.ok(edge, target.owner + ' ' + relation + ' ' + label);
    const use = relation === 'inheritance' ? new RegExp(':\\s*public\\s+' + name + '\\b') :
      new RegExp('\\b' + name + '\\b[^;]*\\b' + label + '\\s*;');
    assert.match(source[edge.line - 1], use);
    const definition = diagram.nodes.find(node => node.id === edge.to);
    assert.equal(definition?.name, name);
    assert.equal(definition.kind, kind);
    assert.equal(path.relative(path.join(firmware, 'include', target.header), fileURLToPath(definition.file)), '');
    assert.match(header[definition.line - 1], new RegExp('^\\s*' + kind + '\\s+' + name + '\\s*\\{'));
    const field = definition.members.find(entry => new RegExp('\\b' + member + '\\b').test(entry.name));
    assert.ok(field, name + '.' + member);
    assert.match(header[field.line - 1], new RegExp('\\b' + member + '\\b'));
    const to = exported_alias(puml, name, kind);
    assert.ok(puml.split('\n').includes(from + ' ' + arrows[relation] + ' ' + to + ' : ' + label));
  }
}

test('Zephyr C and C++ translation units export source-linked PlantUML using their compiler include paths', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'zephyr firmware uml '));
  t.after(() => fs.rm(temp, {recursive: true, force: true}));
  const build = FileUri.file(await compilation_directory(temp));
  const application = FileUri.file(firmware);
  for (const target of targets) {
    await t.test(target.source, async () => {
      const uri = FileUri.file(path.join(firmware, 'src', target.source));
      const text = await fs.readFile(uri.fsPath, 'utf8');
      const document = {uri, version: 1, getText: () => text};
      const vscode = local_host(document, temp);
      const local = inspect_buffer(uri.path, text);
      assert.ok(local.graph, local.issue);
      const studio = new studio_header_graph(vscode, () => assert.fail('fixture changed during analysis'));
      const result = await studio.analyze({...local, text, current: document.version}, document, () => ({
        application, folder: {uri: application}, build
      }));
      const diagram = result.graph.class_diagram;
      await export_class_diagram(vscode, uri, () => diagram, (_zh, en) => en);
      const puml = await fs.readFile(path.join(temp, path.parse(target.source).name + '.puml'), 'utf8');
      assert.match(puml, /^@startuml\n[\s\S]*\n@enduml\n$/);
      const header = await fs.readFile(path.join(firmware, 'include', target.header), 'utf8');
      verify_relations(target, diagram, puml, text.split(/\r?\n/), header.split(/\r?\n/));
    });
  }
});
