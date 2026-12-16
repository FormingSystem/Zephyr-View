'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {DebugAdapter} = require('../extension/debug/adapter');
const {readMessages, writeMessage} = require('../extension/debug/protocol');

class Target extends EventEmitter {
  constructor() {
    super();
    this.breakpoints = new Map();
    this.nextBreakpoint = 1;
  }

  async start() { this.emit('stopped', {'thread-id': '3'}); }
  async interrupt() { this.emit('stopped', {reason:'signal-received', 'signal-name':'SIGINT', 'thread-id':'3'}); }
  async stop() {
    if (this.running) await this.interrupt();
    this.emit('exit', 0);
  }

  async command(mi) {
    if (mi.startsWith('-break-insert')) {
      if (mi.includes('bad_symbol')) throw Error('Undefined function');
      const id = this.nextBreakpoint++;
      this.breakpoints.set(id, mi);
      return {bkpt: {number:String(id), addr:'0x140', line:'17'}};
    }
    if (mi.startsWith('-break-delete ')) {
      for (const id of mi.slice(14).split(' ')) this.breakpoints.delete(Number(id));
      return {};
    }
    if (mi.startsWith('-exec-')) {
      this.running = true;
      this.emit('running', {});
      return {};
    }
    if (mi === '-data-evaluate-expression "(void *)&(sample)"') return {value:'0x20000400 <sample>'};
    if (mi === '-data-evaluate-expression "sizeof(sample)"') return {value:'4'};
    if (mi.startsWith('-break-watch ')) {
      const id = this.nextBreakpoint++;
      this.breakpoints.set(id, mi);
      return {wpt:{number:String(id)}};
    }
    if (mi.startsWith('-stack-list-frames')) return {stack:[{level:'0', func:'worker', line:'17', addr:'0x140', fullname:'a.c'}]};
    if (mi.startsWith('-stack-list-variables')) return {variables:[{name:'n',value:'42',type:'int'}]};
    throw Error('Unexpected GDB operation: ' + mi);
  }
}

function client() {
  const messages = [], targets = [];
  const adapter = new DebugAdapter(m => messages.push(m), () => { const t = new Target(); targets.push(t); return t; });
  let seq = 0;
  async function request(command, args) {
    const id = ++seq;
    await adapter.receive({type:'request', seq:id, command, arguments:args});
    return messages.find(m => m.request_seq === id);
  }
  return {adapter, messages, targets, request};
}

test('manifest entry answers initialize when the Electron node launcher requires its module', () => {
  const extension = path.resolve(__dirname, '../extension');
  const {program} = require('../extension/package.json').contributes.debuggers.find(d => d.type === 'zephyr-gdb');
  const payload = JSON.stringify({type:'request', seq:11, command:'initialize', arguments:{adapterID:'zephyr-gdb'}});
  const input = 'Content-Length: ' + Buffer.byteLength(payload) + '\r\n\r\n' + payload;
  const result = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', path.resolve(extension, program)],
    {input, encoding:'utf8', timeout:4000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const frames = [];
  const reader = new PassThrough();
  readMessages(reader, frame => frames.push(frame), assert.fail);
  reader.end(Buffer.from(result.stdout));
  assert.equal(frames.find(f => f.request_seq === 11 && f.success)?.body.supportsTerminateRequest, true);
});

test('DAP wire reader preserves fragmented UTF-8 and treats invalid headers as a single fatal error', () => {
  const raw = new PassThrough(), parts = [];
  raw.on('data', b => parts.push(b));
  writeMessage(raw, {path:'工程/线程.c'});
  writeMessage(raw, {op:'stop'});
  const pipe = new PassThrough(), results = [], errors = [];
  readMessages(pipe, m => results.push(m), e => errors.push(e));
  const data = Buffer.concat(parts);
  const split = data.indexOf(Buffer.from('程')) + 1;
  pipe.write(data.subarray(0, split));
  assert.deepEqual(results, []);
  pipe.write(data.subarray(split));
  assert.deepEqual(results, [{path:'工程/线程.c'}, {op:'stop'}]);
  pipe.write('Content-Length: 3\r\nContent-Length: 4\r\n\r\n{}');
  pipe.write(data);
  assert.equal(errors.length, 1);
  assert.equal(results.length, 2);
});

test('breakpoint replacements remove old sites, keep independent files and report failed insertions', async () => {
  const cli = client();
  await cli.request('initialize', {linesStartAt1:false});
  await cli.request('launch', {stopOnEntry:true});
  const set = (path, breakpoints) => cli.request('setBreakpoints', {source:{path}, breakpoints});
  const one = await set('a.c', [{line:16, condition:'n == 42', hitCondition:'2'}]);
  const two = await set('b.c', [{line:16}]);
  assert.equal(one.body.breakpoints[0].line, 16);
  const active = cli.targets[0].breakpoints;
  assert.match(active.get(one.body.breakpoints[0].id), /-c "n == 42" -i 1 --source "a.c" --line 17/);
  const cleared = await set('a.c', []);
  assert.deepEqual(cleared.body.breakpoints, []);
  assert.deepEqual([...active.keys()], [two.body.breakpoints[0].id]);
  const replacement = await cli.request('setFunctionBreakpoints', {breakpoints:[{name:'bad_symbol'}, {name:'worker'}]});
  assert.deepEqual(replacement.body.breakpoints.map(b => b.verified), [false,true]);
  assert.match(replacement.body.breakpoints[0].message, /Undefined/);
});

test('frame and variable references expire after resume and stay invalid across restart', async () => {
  const cli = client();
  await cli.request('launch', {stopOnEntry:true});
  await cli.request('configurationDone');
  const frames = async () => (await cli.request('stackTrace', {threadId:3})).body.stackFrames;
  const frame = (await frames())[0];
  const locals = (await cli.request('scopes', {frameId:frame.id})).body.scopes[0];
  const vars = () => cli.request('variables', {variablesReference:locals.variablesReference});
  assert.equal((await vars()).body.variables[0].value, '42');
  await cli.request('next', {threadId:3});
  assert.equal((await vars()).success, false);
  const cursor = cli.messages.length;
  await cli.request('restart');
  assert.deepEqual(cli.messages.slice(cursor).filter(m => m.type === 'event').map(m => m.event), ['stopped']);
  assert.equal(cli.targets.length, 2);
  assert.notEqual((await frames())[0].id, frame.id);
  assert.equal((await vars()).success, false);
  assert.equal((await cli.request('scopes', {frameId:frame.id})).success, false);
});

test('fixed C and C++ arrays page independently and edit only the requested element', async () => {
  const cli = client();
  await cli.request('launch', {stopOnEntry:true});
  await cli.request('configurationDone');
  const frame = (await cli.request('stackTrace', {threadId:3})).body.stackFrames[0];
  const locals = (await cli.request('scopes', {frameId:frame.id})).body.scopes[0];
  const target = cli.targets[0], original = target.command.bind(target), commands = [];
  target.command = async mi => {
    commands.push(mi);
    if (mi.startsWith('-stack-list-variables ')) return {variables:[
      {name:'grid', type:'volatile int [2048][8]'},
      {name:'ptr', type:'int (*)[8]', value:'0x1234'},
      {name:'unsized', type:'int []'},
      {name:'object', type:'Buffer<int [2]>'}
    ]};
    if (mi.startsWith('-var-create ')) return {name:'v1'};
    if (mi === '-var-list-children --all-values "v1" 2047 2048')
      return {children:[{name:'v1.2047',exp:'2047',type:'volatile int [8]',numchild:'8'}]};
    if (mi === '-var-list-children --all-values "v1" 0 1')
      return {children:[{name:'v1.0',exp:'0',type:'volatile int [8]',numchild:'8'}]};
    if (/^-var-list-children (?:--all-values )?"v1\.2047" 7 8$/.test(mi))
      return {children:[{name:'v1.2047.7',exp:'7',type:'volatile int',value:'23',numchild:'0'}]};
    if (mi === '-var-assign "v1.2047.7" "44"') return {value:'44'};
    if (mi === '-var-info-path-expression "v1.2047.7"') return {path_expr:'grid[2047][7]'};
    if (mi.endsWith(' "(void *)&(grid[2047][7])"')) return {value:'0x20001234'};
    if (mi.endsWith(' "sizeof(grid[2047][7])"')) return {value:'4'};
    if (mi === '-var-delete "v1"') return {};
    return original(mi);
  };
  const rows = async (parent, args) => {
    const result = await cli.request('variables', {variablesReference:parent.variablesReference, ...args});
    assert.ok(result.success, result.message);
    return result.body.variables;
  };
  const [grid, ...others] = await rows(locals);
  assert.equal(grid.indexedVariables, 2048);
  assert.ok(others.every(item => item.indexedVariables === undefined));
  assert.deepEqual(await rows(grid, {filter:'named'}), []);
  assert.deepEqual(await rows(grid, {filter:'indexed', start:2048, count:1}), []);
  assert.equal(commands.length, 1);
  const [[first], [last]] = await Promise.all([
    rows(grid, {filter:'indexed', start:0, count:1}),
    rows(grid, {filter:'indexed', start:2047, count:100})
  ]);
  assert.equal(commands.filter(mi => mi.startsWith('-var-create ')).length, 1);
  assert.equal(first.evaluateName, 'grid[0]');
  assert.equal(last.indexedVariables, 8);
  const [item] = await rows(last, {start:7, count:0});
  assert.equal(item.evaluateName, 'grid[2047][7]');
  assert.equal(item.value, '23');
  const ref = {variablesReference:last.variablesReference, name:'7'};
  assert.equal((await cli.request('setVariable', {...ref,value:'44'})).body.value, '44');
  assert.equal((await cli.request('dataBreakpointInfo', ref)).body.dataId, '0x20001234/4');
  const count = commands.length;
  assert.equal((await cli.request('setVariable', {...ref,name:'8',value:'11'})).success, false);
  assert.equal(commands.length, count);
  await cli.request('continue', {threadId:3});
  assert.equal(commands.filter(mi => mi === '-var-delete "v1"').length, 1);
  assert.equal((await cli.request('variables', ref)).success, false);
});

test('C/C++ aggregate watches preserve member paths through arrays and GDB access groups without extra reads', async () => {
  const cli = client();
  await cli.request('launch', {stopOnEntry:true});
  await cli.request('configurationDone');
  const frame = (await cli.request('stackTrace', {threadId:3})).body.stackFrames[0];
  const locals = (await cli.request('scopes', {frameId:frame.id})).body.scopes[0];
  const target = cli.targets[0], commands = [];
  target.command = async mi => {
    commands.push(mi);
    if (mi.startsWith('-stack-list-variables ')) return {variables:[
      {name:'packet',type:'struct Packet'}, {name:'ptr',type:'Packet *',value:'0x1000'},
      {name:'shadow',type:'Packet'}, {name:'shadow',type:'Packet'}
    ]};
    if (mi.startsWith('-var-create ')) return {name:mi.endsWith('"packet"') ? 'a' : 'b'};
    if (mi === '-var-list-children --all-values "a"') return {children:[
      {name:'a.code',exp:'code',type:'int',numchild:'0',value:'3'},
      {name:'a.bad',exp:'x()',type:'int',numchild:'0',value:'1'},
      {name:'a.base',exp:'Base',type:'Base',numchild:'1',value:'{...}'}
    ]};
    if (mi === '-var-list-children --all-values "b"')
      return {children:[{name:'b.public',exp:'public',numchild:'1'}]};
    if (mi === '-var-list-children --all-values "b.public"')
      return {children:[{name:'b.public.bank',exp:'bank',numchild:'2',type:'Slot [2]',value:'[2]'}]};
    if (mi === '-var-list-children --all-values "b.public.bank" 1 2')
      return {children:[{name:'b.public.bank.1',exp:'1',numchild:'1',type:'Slot',value:'{...}'}]};
    if (mi === '-var-list-children --all-values "b.public.bank.1"')
      return {children:[{name:'b.public.bank.1.public',exp:'public',numchild:'1'}]};
    if (mi === '-var-list-children --all-values "b.public.bank.1.public"')
      return {children:[{name:'b.public.bank.1.public.samples',exp:'samples',numchild:'128',type:'int [128]',value:'[128]'}]};
    if (mi === '-var-list-children --all-values "b.public.bank.1.public.samples" 127 128')
      return {children:[{name:'b.public.bank.1.public.samples.127',exp:'127',numchild:'0',type:'int',value:'991'}]};
    throw Error(mi);
  };
  const rows = async ({variablesReference}, range) => {
    const result = await cli.request('variables', {variablesReference,...range});
    assert.ok(result.success, result.message);
    return result.body.variables;
  };
  const [packet, pointer, shadow] = await rows(locals, {count:3});
  assert.equal(shadow.evaluateName, undefined);
  assert.equal(shadow.variablesReference, 0);
  const duplicate = {variablesReference:locals.variablesReference, name:'shadow'};
  assert.equal((await cli.request('setVariable', {...duplicate, value:'42'})).success, false);
  assert.equal((await cli.request('dataBreakpointInfo', duplicate)).body.dataId, null);
  const [code, invalid, base] = await rows(packet);
  assert.equal(code.evaluateName, 'packet.code');
  assert.equal(invalid.evaluateName, undefined);
  assert.equal(base.evaluateName, undefined);
  const [group] = await rows(pointer);
  assert.equal(group.evaluateName, undefined);
  assert.deepEqual(group.presentationHint.attributes, ['readOnly']);
  const [bank] = await rows(group);
  const [slot] = await rows(bank, {start:1,count:1});
  const [fields] = await rows(slot);
  const [samples] = await rows(fields);
  const [leaf] = await rows(samples, {start:127,count:1});
  assert.equal(leaf.evaluateName, 'ptr->bank[1].samples[127]');
  assert.equal(commands.length, 10, 'one stack read, two MI variable objects and seven child reads');
});

test('running disconnect emits the target stop event before termination; two disconnects produce one termination', async () => {
  const cli = client();
  await cli.request('launch', {});
  await cli.request('configurationDone');
  const cursor = cli.messages.length;
  const result = await Promise.all([cli.request('terminate'), cli.request('disconnect')]);
  assert.ok(result.every(r => r.success));
  const events = cli.messages.slice(cursor).filter(m => m.type === 'event');
  assert.deepEqual(events.map(m => m.event), ['stopped','terminated']);
  assert.equal(events[0].body.reason, 'pause');
});

test('data breakpoints use the selected object address and width, and report the actual GDB watchpoint hit', async () => {
  const cli = client();
  await cli.request('launch', {stopOnEntry:true});
  await cli.request('configurationDone');
  const {dataId} = (await cli.request('dataBreakpointInfo', {name:'sample'})).body;
  assert.equal(dataId, '0x20000400/4');
  assert.equal((await cli.request('dataBreakpointInfo', {name:'unavailable'})).body.dataId, null);
  const {breakpoints} = (await cli.request('setDataBreakpoints', {breakpoints:[{dataId, accessType:'write'}]})).body;
  const point = breakpoints[0];
  assert.ok(point.verified);
  assert.match(cli.targets[0].breakpoints.get(point.id), /unsigned char \(\*\)\[4\]\)0x20000400/);
  await cli.request('continue', {threadId:3});
  cli.targets[0].emit('stopped', {reason:'watchpoint-trigger', wpt:{number:String(point.id)}, 'thread-id':'3'});
  assert.deepEqual(cli.messages.at(-1).body.hitBreakpointIds, [point.id]);
  assert.equal(cli.messages.at(-1).body.reason, 'data breakpoint');
  await cli.request('setDataBreakpoints', {breakpoints:[]});
  assert.equal(cli.targets[0].breakpoints.size, 0);
});

test('failed halt produces an unsuccessful stop response, without a fabricated CPU stopped event', async () => {
  const cli = client();
  await cli.request('launch', {});
  await cli.request('configurationDone');
  cli.targets[0].stop = async () => { throw Error('Target halt was not confirmed'); };
  const cursor = cli.messages.length;
  const result = await cli.request('disconnect');
  assert.equal(result.success, false);
  assert.match(result.message, /not confirmed/);
  assert.deepEqual(cli.messages.slice(cursor).filter(m => m.type === 'event').map(m => m.event), ['terminated']);
});
