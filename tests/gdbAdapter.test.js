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
