'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {locatePython, pythonMinimum, verifyPython} = require('../extension/pythonDiscovery');
const {host, uri, vscode, workspace_state} = require('./integration/adaptive-build-host.cjs');
const {resolve} = require('../extension/environment');

async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'Python tests '));
  t.after(() => fs.rm(root,{recursive:true, force:true}));
  return root;
}

test('read the selected checkout requirement as data, including older literal find_package calls',async t => {
  const root = await temporary(t);
  const file = path.join(root,'cmake/modules/python.cmake');
  assert.equal(await pythonMinimum(root), '3');
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,'#[=[\nset(PYTHON_MINIMUM_REQUIRED 3.7)\n]=]\nset(PYTHON_MINIMUM_REQUIRED "3.13.2" CACHE STRING "")');
  assert.equal(await pythonMinimum(root), '3.13.2');
  await fs.writeFile(file,'# set(PYTHON_MINIMUM_REQUIRED 3.9)\nfind_package(Python3 3.10 REQUIRED)');
  assert.equal(await pythonMinimum(root), '3.10');
});

function fakeHost(t, files, folders = {}) {
  const calls = [];
  t.mock.method(fs,'readdir',async dir => folders[dir] || []);
  t.mock.method(fs,'access',async () => {});
  t.mock.method(fs,'stat',async file => {
    if (!files.has(file)) throw Error('not present');
    return {isFile:() => true, size:1, mtimeMs:files.get(file).length};
  });
  t.mock.method(childProcess,'execFile',(file,args,options,done) => {
    calls.push({file,args,options});
    done(null, 'Python ' + files.get(file) + '\n');
  });
  return calls;
}

test('Windows discovers PEP 514 executables and versioned installs without a fixed Python series',async t => {
  const old = 'D:\\path\\python.exe', registered = 'E:\\custom\\pypy\\python.exe';
  const local = 'C:\\profile\\Programs\\Python';
  const current = local + '\\Python315\\python.exe';
  const files = new Map([[old,'3.9.9'], [registered,'3.13.1'], [current,'3.15.0']]);
  const calls = fakeHost(t, files, {[local]:['Python315','Python310','unrelated']});
  const options = {platform:'win32', env:{Path:'D:\\path', LOCALAPPDATA:'C:\\profile'},
    minimum:'3.12', registered:[registered, registered]};
  const first = await locatePython(options);
  assert.equal(first.origin, 'registered');
  assert.equal(first.file, registered);
  assert.deepEqual(first.choices, [{file:registered,version:'3.13.1'},{file:current,version:'3.15.0'}]);
  const explicit = await locatePython({...options, override:old});
  assert.equal(explicit.origin,'override');
  assert.equal(explicit.version,'3.9.9');
  assert.equal(explicit.file, undefined);
  assert.deepEqual(explicit.choices, first.choices);
  assert.equal(calls.length, 3);
  for (const {args,options} of calls) {
    assert.deepEqual(args, ['--version']);
    assert.ok(options.windowsHide && options.timeout > 0 && !options.shell);
  }
  files.delete(registered);
  assert.equal((await locatePython(options)).file, current);
  assert.equal((await locatePython({...options,override:registered})).file, undefined);
});

test('Unix versioned executables, virtual environments, and macOS framework installs respect the minimum',async t => {
  const python = '/project/.venv/bin/python3', system = '/usr/bin/python3.12';
  const framework = '/Library/Frameworks/Python.framework/Versions';
  const mac = framework + '/3.14/bin/python3';
  const files = new Map([[python,'3.11.8'],[system,'3.12.10'],[mac,'3.14.0']]);
  fakeHost(t,files,{'/usr/bin':['python3.12','python3.12-config'],[framework]:['Current','3.14']});
  const options = {env:{PATH:'/usr/bin'}, platform:'linux', venvDirectories:['/project/.venv/bin']};
  const current = await locatePython({...options,minimum:'3.11'});
  assert.equal(current.origin,'venv');
  assert.equal(current.file,python);
  assert.equal((await locatePython({...options,minimum:'3.12.9'})).file, system);
  assert.equal((await locatePython({...options,minimum:'3.13'})).file,undefined);
  assert.equal((await locatePython({...options,platform:'darwin',minimum:'3.13'})).file, mac);
});

test('installation verification always probes again and rejects failed or unrelated output',async t => {
  const root = await temporary(t);
  const file = path.join(root, process.platform === 'win32' ? 'python.exe' : 'python3');
  await fs.writeFile(file, 'fixture', {mode:0o755});
  let output = 'Python 3.14.2', failure;
  t.mock.method(childProcess,'execFile',(_file,_args,_opts,done) => done(failure,'',output));
  assert.equal(await verifyPython(file,'3.14'), '3.14.2');
  assert.equal(await verifyPython(file,'3.14.3'), undefined);
  output = 'Store: Python 3.14.2';
  assert.equal(await verifyPython(file),undefined);
  output = 'Python 3.14.2';
  failure = Error('timeout');
  assert.equal(await verifyPython(file),undefined);
  assert.equal(await verifyPython('python'),undefined);
});

test('untrusted workspaces never execute Python and explicitly selected interpreters reach CMake',async t => {
  const root = await temporary(t);
  const python = path.join(root, process.platform === 'win32' ? 'python.exe' : 'python3.14');
  await fs.writeFile(python,'fixture',{mode:0o755});
  await fs.writeFile(path.join(root,'CMakeLists.txt'),'find_package(Zephyr REQUIRED)');
  const folder = {uri:uri(root)};
  const context = workspace_state();
  const provider = {folder:()=>folder,buildDir:()=>uri(path.join(root,'build'))};
  context.workspaceState.update('environment.v1:' + folder.uri.toString(), {python});
  vscode.workspace.getConfiguration = () => ({get:(_,fallback) => fallback});
  const calls = t.mock.method(childProcess,'execFile',(_file,_args,_options,done) => done(null,'Python 3.14.1')).mock;
  vscode.workspace.isTrusted = false;
  t.after(() => { vscode.workspace.isTrusted = true; });
  assert.equal((await host.inspectWorkspace(provider,context)).tools.python,undefined);
  assert.equal(calls.callCount(),0);
  vscode.workspace.isTrusted = true;
  const s = await host.inspectWorkspace(provider,context);
  Object.assign(s,resolve(context,s));
  assert.equal(s.tools.python,python);
  assert.equal(s.pythonVersion,'3.14.1');
  const setup = await host.describe(context,s,'cmake');
  assert.ok(setup.plan.configure.includes('-DPython3_EXECUTABLE:FILEPATH=' + python.split(path.sep).join('/')));
  const explicit = 'Python3_EXECUTABLE:FILEPATH=custom';
  await host.saveArguments(context,{...s, setup}, explicit);
  const custom = await host.describe(context,s,'cmake');
  assert.deepEqual(custom.plan.configure.filter(arg => arg.startsWith('-DPython3_EXECUTABLE')), ['-D' + explicit]);
});
