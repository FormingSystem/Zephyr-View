'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {createInterface} = require('node:readline');

/** Accept TCP endpoints only. Other GDB remote syntaxes can spawn a shell. */
function tcp_target(value) {
  const match = /^(\[[0-9a-f:.]+\]|[a-z\d][a-z\d.-]*):(\d{1,5})$/i.exec(value || '');
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) throw Error('Expected a GDB server at host:port');
  return value;
}

/** Wait for a private server to advertise its bound port. Every listener and timer is released on cancellation. */
function server_ready(child, signal, register) {
  return new Promise((resolve, reject) => {
    const lines = [];
    const finished = (err, value) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancelled);
      child.off('error', failed);
      child.off('close', failed);
      lines.forEach(input => input.close());
      if (err) reject(err);
      else resolve(value);
    };
    const cancelled = () => finished(signal.reason);
    const failed = reason => finished(reason instanceof Error ? reason : Error('Debug server exited during startup (' + reason + ')'));
    const timer = setTimeout(() => finished(Error('Debug server startup timed out')), 15000);
    child.once('error', failed);
    child.once('close', failed);
    signal.addEventListener('abort', cancelled, {once:true});
    if (signal.aborted) return cancelled();
    const on_line = (stream, consume) => {
      const input = createInterface({input:stream});
      lines.push(input);
      input.on('line', line => {
        try { consume(line, value => finished(undefined, value)); } catch (error) { failed(error); }
      });
    };
    register(on_line);
  });
}

function qmp_port(devices, id) {
  const name = devices.find(device => device.label === id)?.filename;
  const port = /(?:^|:)tcp:127\.0\.0\.1:(\d+)(?:,|$)/.exec(name || '')?.[1];
  if (!port) throw Error('QEMU did not advertise its ' + id + ' socket');
  return Number(port);
}

async function qemu_target(config, own, signal, output, own_socket, set_halt) {
  const socket = id => 'socket,id=' + id + ',host=127.0.0.1,port=0,server=on,wait=off';
  const args = ['-S', '-machine', config.machine, ...(config.cpu ? ['-cpu', config.cpu] : []), ...(config.serverArgs || []),
    '-display','none','-monitor','none','-kernel',config.executable,'-qmp','stdio',
    '-chardev',socket('zephyr_gdb'),'-gdb','chardev:zephyr_gdb',
    '-chardev',socket('zephyr_uart'),'-serial','chardev:zephyr_uart'];
  const child = own(config.serverpath, args);
  const devices = await server_ready(child, signal, on_line => on_line(child.stdout, (line, ready) => {
    const reply = JSON.parse(line);
    if (reply.error) throw Error(reply.error.desc);
    let next;
    if (reply.QMP) next = {execute:'qmp_capabilities',id:'hello'};
    if (reply.id === 'hello') next = {execute:'query-chardev',id:'ports'};
    if (next) child.stdin.write(JSON.stringify(next) + '\n');
    if (reply.id === 'ports') ready(reply.return);
  }));
  signal.throwIfAborted();
  // The monitor belongs to this specific QEMU process; a lost GDB interrupt can still halt its CPU.
  child.stdout.resume();
  set_halt(() => child.stdin.write('{"execute":"stop"}\n'));
  // Both ports come from the QEMU process we own. Other workspace sessions can run concurrently.
  const port = qmp_port(devices, 'zephyr_gdb');
  const uart = net.createConnection(qmp_port(devices,'zephyr_uart'), '127.0.0.1');
  own_socket(uart);
  uart.setEncoding('utf8');
  uart.on('data', output);
  uart.on('error', error => output('QEMU UART: ' + error.message + '\n'));
  return '127.0.0.1:' + port;
}

async function pyocd_target(config, own, signal, output) {
  const args = config.serverArgs || [];
  const uid = args.indexOf('--uid');
  if (config.request !== 'attach' || !config.targetId || uid < 0 || !args[uid+1] || args[uid+1].startsWith('-')) {
    throw Error('pyOCD attach requires an explicitly selected probe UID and target');
  }
  const options = ['gdbserver','--target',config.targetId,...args,'--port','0','-O','serve_local_only=true',
    '-O','semihost_console_type=console','-O','resume_on_disconnect=false'];
  // A pip .exe launcher on Windows starts another Python process. Own Python directly.
  const python = path.join(path.dirname(config.serverpath), 'python.exe');
  const direct = process.platform === 'win32' && fs.existsSync(python);
  if (process.platform === 'win32' && !direct) throw Error('pyOCD attach requires python.exe beside the selected pyOCD launcher');
  const child = direct ? own(python, ['-B','-m','pyocd',...options]) : own(config.serverpath, options);
  return server_ready(child, signal, on_line => {
    const check = (line, ready) => {
      const port = /GDB server (?:started|listening) on port (\d+) \(core 0\)/i.exec(line)?.[1];
      if (port) ready(tcp_target('127.0.0.1:' + port));
    };
    on_line(child.stdout,(line, ready) => { output(line + '\n'); check(line, ready); });
    on_line(child.stderr, check);
  });
}

module.exports = {tcp_target, qemu_target, pyocd_target};
