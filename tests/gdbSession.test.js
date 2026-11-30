'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
const {GdbSession} = require('../extension/debug/gdbSession');
const {parse_mi, mi_quote, windows_mi_encoding} = require('../extension/debug/mi');

// A real pipe peer controls ordering independently of the engine. It deliberately delays
// the interrupt event; a client treating ^done as proof of halt will disconnect too early.
function session(mode = '') {
  const seen = [];
  let process_id;
  const peer = `
    const lines = require('node:readline').createInterface({input:process.stdin});
    const mode = process.argv[1];
    let moving = false;
    lines.on('line', line => {
      const [,token,cmd] = /^(\\d+)(.*)$/.exec(line);
      console.log('~' + JSON.stringify(cmd));
      const reply = value => console.log(token + value);
      if (cmd.startsWith('-target-select')) {
        if (mode === 'stall-start') return;
        if (mode === 'crash-start') return process.exit(9);
        console.log('*stopped,thread-id="1"');
        return reply('^connected');
      }
      if (cmd.startsWith('-exec-next')) {
        moving = true;
        if (mode === 'pending-step') return;
        reply('^running');
        return console.log('*running,thread-id="all"');
      }
      if (cmd.startsWith('-exec-interrupt')) {
        if (mode !== 'halt-without-reply') reply('^done');
        if (mode !== 'never-halt') setTimeout(() => {
          moving = false;
          console.log('*stopped,reason="signal-received",signal-name="SIGINT"');
        }, 25);
        return;
      }
      if (cmd.startsWith('-target-disconnect') && moving) return reply('^error,msg="disconnected before halt"');
      if (cmd === '-gdb-exit') { reply('^exit'); return lines.close(); }
      if (cmd.includes('invalid')) return reply('^error,msg="unknown symbol"');
      if (cmd.includes('slow')) return setTimeout(() => reply('^done,value="slow"'),20);
      if (cmd.includes('fast')) return reply('^done,value="fast"');
      reply('^done');
    });
  `;
  const engine = new GdbSession({spawnProcess:() => {
    const child = spawn(process.execPath, ['-e',peer,mode], {windowsHide:true, stdio:'pipe'});
    process_id = child.pid;
    return child;
  }});
  engine.on('output', text => seen.push(text));
  return {engine,seen,get pid() {return process_id;}};
}

const config = {gdbPath:'fixture-gdb',executable:'fixture.elf',gdbTarget:'localhost:12345'};

function terminated(fixture) {
  assert.equal(fixture.engine.children.size,0);
  assert.throws(() => process.kill(fixture.pid,0), {code:'ESRCH'});
}

function saw(engine, command) {
  return new Promise(resolve => {
    const listener = text => {
      if (text !== command) return;
      engine.off('output',listener);
      resolve();
    };
    engine.on('output',listener);
  });
}

test('MI handles repeated frames, nested lists and GDB UTF-8 octal escapes', () => {
  const data = parse_mi(String.raw`23^done,stack=[frame={level="0",func="one",args=[{name="x",value="7"}]},frame={level="1",func="two"}],fullname="F:\\src\\\344\270\255.c"`);
  assert.equal(data.token,23);
  assert.deepEqual(data.data.stack,[{level:'0',func:'one',args:[{name:'x',value:'7'}]},{level:'1',func:'two'}]);
  assert.equal(data.data.fullname,'F:\\src\\中.c');
  for (const value of ['a"b\nc\\d', '任务😀','\0\t']) assert.equal(parse_mi('~' + mi_quote(value)).text,value);
  assert.throws(() => parse_mi('1^done,stack=[frame={invalid="x"'));
});

test('MI2 multi-location breakpoints preserve every location and stay associated with one parent id', () => {
  const result = parse_mi('2^done,bkpt={number="1",addr="<MULTIPLE>"},{number="1.1",line="165"},{number="1.2",line="43"}');
  assert.deepEqual(result.data.bkpt, {number:'1',addr:'<MULTIPLE>',
    locations:[{number:'1.1',line:'165'}, {number:'1.2',line:'43'}]});
});

test('Windows MI uses the reported host code page and accepts UTF-8 DWARF paths in that same stream', () => {
  assert.equal(windows_mi_encoding('当前为 CP936'), 'cp936');
  for (const label of ['auto (CP65001)', 'UTF-8', 'ANSI_X3.4-1968']) assert.equal(windows_mi_encoding(label), 'utf8');
  const prefix = Buffer.from('1^done,fullname="');
  const suffix = Buffer.from('.c"');
  const host_bytes = Buffer.from([0xc8,0xeb,0xbf,0xda]); // 入口 in CP936
  const dwarf_bytes = Buffer.from('入口', 'utf8');
  for (const bytes of [host_bytes, dwarf_bytes]) {
    assert.equal(parse_mi(Buffer.concat([prefix, bytes, suffix]), 'cp936').data.fullname, '入口.c');
  }
  assert.equal(parse_mi(String.raw`1^done,fullname="\310\353\277\332.c"`, 'cp936').data.fullname, '入口.c');
});

test('correlates concurrent out-of-order replies and propagates GDB errors', async t => {
  const f = session();
  t.after(() => f.engine.stop());
  await f.engine.start(config);
  const slow = f.engine.command('-data-evaluate-expression slow');
  assert.deepEqual(await f.engine.command('-data-evaluate-expression fast'),{value:'fast'});
  assert.deepEqual(await slow,{value:'slow'});
  await assert.rejects(f.engine.command('-data-evaluate-expression invalid'),/unknown symbol/);
  await assert.rejects(f.engine.command('-thread-info\n-gdb-exit'),/single/);
  await f.engine.stop();
  assert.deepEqual(f.seen.slice(-2),['-target-disconnect','-gdb-exit']);
  terminated(f);
});

test('stop interrupts an unacknowledged step, waits for *stopped and exits once', async t => {
  const f = session('pending-step');
  t.after(() => f.engine.stop());
  await f.engine.start(config);
  const pending = saw(f.engine,'-exec-next');
  const step = assert.rejects(f.engine.command('-exec-next'),/stopped/);
  await pending;
  const events = [];
  f.engine.on('stopped', event => events.push(event['signal-name']));
  f.engine.on('exit', code => events.push(code));
  const stopping = f.engine.stop();
  assert.equal(stopping,f.engine.stop());
  await Promise.all([step,stopping]);
  assert.deepEqual(events,['SIGINT',0]);
  assert.deepEqual(f.seen.slice(-3),['-exec-interrupt --all','-target-disconnect','-gdb-exit']);
  terminated(f);
});

test('pause in progress and stop share the same target interruption', async t => {
  const f = session();
  t.after(() => f.engine.stop());
  await f.engine.start(config);
  const moving = once(f.engine,'running');
  await f.engine.command('-exec-next');
  await moving;
  const sent = saw(f.engine,'-exec-interrupt --all');
  const pausing = f.engine.interrupt();
  await sent;
  await Promise.all([pausing,f.engine.stop()]);
  assert.equal(f.seen.filter(cmd => cmd === '-exec-interrupt --all').length,1);
  terminated(f);
});

test('an unconfirmed halt reports failure and still reaps the GDB process', async () => {
  // Use the production deadline for this real child process, including OS termination.
  const f = session('never-halt');
  await f.engine.start(config);
  const moving = once(f.engine,'running');
  await f.engine.command('-exec-next');
  await moving;
  const exited = once(f.engine,'exit');
  await assert.rejects(f.engine.stop(),/halt was not confirmed/);
  assert.deepEqual(await exited,[1]);
  assert.ok(f.seen.includes('-target-disconnect'));
  terminated(f);
});

test('an external target that reports its halt can disconnect even if the interrupt reply is lost', async t => {
  const f=session('halt-without-reply');
  t.after(()=>f.engine.stop());
  await f.engine.start(config);
  const moving=once(f.engine,'running');
  await f.engine.command('-exec-next');
  await moving;
  const events=[];
  f.engine.on('stopped',()=>events.push('halted'));
  f.engine.on('exit',code=>events.push(code));
  await f.engine.stop();
  assert.deepEqual(events,['halted',0]);
  assert.deepEqual(f.seen.slice(-3),['-exec-interrupt --all','-target-disconnect','-gdb-exit']);
  terminated(f);
});

test('stop cancels a pending connection without waiting for the connection timeout', {timeout:3000}, async () => {
  const f = session('stall-start');
  const connecting = saw(f.engine,'-target-select remote localhost:12345');
  const starting = assert.rejects(f.engine.start(config),/stopped/);
  await connecting;
  await Promise.all([starting,f.engine.stop()]);
  terminated(f);
});

test('startup notices unexpected GDB process exit immediately', {timeout:3000}, async () => {
  const f = session('crash-start');
  await assert.rejects(f.engine.start(config),/exited \(9\)/);
  terminated(f);
});

test('invalid TCP endpoint and unbound probe never launch a program', async () => {
  const f = session();
  await assert.rejects(f.engine.start({...config,gdbTarget:'| other-process'}),/host:port/);
  assert.equal(f.pid,undefined);
  const hw = session();
  await assert.rejects(hw.engine.start({...config,gdbTarget:undefined,servertype:'pyocd',request:'attach',targetId:'chip'}),/probe UID/);
  assert.equal(hw.pid,undefined);
});
