'use strict';

const {EventEmitter} = require('node:events');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const iconv = require('iconv-lite');
const {parse_mi, mi_quote, windows_mi_encoding} = require('./mi');
const {tcp_target, qemu_target, pyocd_target} = require('./debugServer');

function bounded(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(message)), ms);
  })]).finally(() => clearTimeout(timer));
}

/** One GDB/MI connection and its owned processes. Events describe the target as reported by GDB. */
class GdbSession extends EventEmitter {
  constructor({spawnProcess = spawn, stopTimeout = 2000} = {}) {
    super();
    this.spawn = spawnProcess;
    this.stop_timeout = stopTimeout;
    this.abort = new AbortController();
    this.children = new Map();
    this.pending = new Map();
    this.sequence = 0;
    this.encoding = 'utf8';
    this.phase = 'idle';
    this.motion = 'unknown';
  }

  own(program, args) {
    this.abort.signal.throwIfAborted();
    const child = this.spawn(program, args, {cwd:this.config.cwd, windowsHide:true, stdio:'pipe', shell:false});
    const closed = new Promise(resolve => child.once('close', (code, signal) => {
      this.children.delete(child);
      resolve(code);
      if (!this.stopping) this.failed(Error(program + ' exited (' + (code ?? signal) + ')'));
    }));
    this.children.set(child, closed);
    child.stdin.on('error', () => {}); // The command callback or process close rejects pending requests.
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', text => this.emit('output',text));
    child.on('error', error => this.failed(error));
    return child;
  }

  failed(error) {
    if (!this.abort.signal.aborted) this.abort.abort(error);
    this.reject_pending(error);
    if (this.phase === 'active' && !this.stopping) {
      this.emit('output',error.message + '\n');
      this.stop().catch(err => this.emit('output',err.message + '\n'));
    }
  }

  async start(config) {
    if (this.phase !== 'idle' || this.abort.signal.aborted) throw Error('GDB session already used');
    this.phase = 'starting';
    this.config = config;
    try {
      const target = await this.endpoint(config);
      this.gdb = this.own(config.gdbPath, ['--nx','--quiet','--interpreter=mi2']);
      // Keep bytes intact across pipe chunks. Some Windows SDKs use the active ANSI code page.
      this.gdb.stdout.setEncoding('latin1');
      const lines = createInterface({input:this.gdb.stdout});
      lines.on('line', line => this.receive(line));
      if (process.platform === 'win32') {
        this.reading_charset = true;
        try { await this.command('-interpreter-exec console "show host-charset"'); }
        finally { this.reading_charset = false; }
      }
      await this.command('-gdb-set mi-async on');
      await this.command('-gdb-set pagination off');
      await this.command('-gdb-set confirm off');
      await this.command('-file-exec-and-symbols ' + mi_quote(config.executable));
      // The remote connection starts at the suspended target. Loading symbols never writes the image.
      await this.command('-target-select remote ' + target);
      this.abort.signal.throwIfAborted();
      this.connected = true;
      this.phase = 'active';
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async endpoint(config) {
    if (config.gdbTarget || config.target) return tcp_target(config.gdbTarget || config.target);
    const own = (program, args) => this.own(program, args);
    const output = text => this.emit('output',text);
    if (config.servertype === 'qemu' || (!config.servertype && config.machine)) {
      return qemu_target(config, own, this.abort.signal, output, socket => { this.uart = socket; },
        halt => { this.qemu_halt = halt; });
    }
    if (config.servertype === 'pyocd') return pyocd_target(config, own, this.abort.signal, output);
    throw Error('Select a QEMU target, a bound pyOCD probe or an explicit GDB server at host:port');
  }

  receive(line) {
    let record;
    try { record = parse_mi(Buffer.from(line,'latin1'), this.encoding); }
    catch (error) { this.failed(error); return; }
    if (!record) return;
    if (record.text !== undefined) {
      if (this.reading_charset && record.type === '~') this.encoding = windows_mi_encoding(record.text);
      else this.emit('output',record.text);
      return;
    }
    if (record.type === '^') {
      const request = this.pending.get(record.token);
      if (!request) return;
      this.pending.delete(record.token);
      if (record.name === 'error') request.reject(Object.assign(Error(record.data.msg || 'GDB command failed'), {mi_error:true}));
      else request.resolve(record.data);
    }
    if (record.type === '*' && ['running','stopped'].includes(record.name)) {
      this.motion = record.name;
      this.emit(record.name,record.data);
      if (record.name === 'stopped' && /^exited/.test(record.data.reason || '')) this.stop().catch(err => this.emit('output',err.message + '\n'));
    }
  }

  command(text) {
    if (this.abort.signal.aborted || this.stopping) return Promise.reject(Error('GDB session is closing'));
    if (!this.gdb) return Promise.reject(Error('GDB is not connected'));
    if (!/^-[a-z][a-z0-9-]*(?: [^\r\n\0]*)?$/.test(text)) return Promise.reject(Error('Invalid single GDB/MI command'));
    // A stop click can arrive even before the ^running acknowledgement.
    const resumes = /^-exec-(?:continue|run|step|step-instruction|next|next-instruction|finish|until|jump)(?: |$)/.test(text);
    const before = this.motion;
    if (resumes) this.motion = 'resuming';
    const source_break = this.encoding !== 'utf8' && /[^\x00-\x7f]/.test(text) && /^-break-insert .*--source /.test(text);
    const reply = source_break ? this.send(text, undefined, 'utf8').catch(error => {
      // A pre-UTF-8 compiler may instead have emitted its host code page into DWARF.
      if (!error.mi_error || this.stopping) throw error;
      return this.send(text);
    }) : this.send(text);
    return reply.catch(error => {
      if (resumes && this.motion === 'resuming' && !this.stopping) this.motion = before;
      throw error;
    });
  }

  send(text, timeout = 20000, encoding = this.encoding) {
    const token = ++this.sequence;
    const reply = new Promise((resolve,reject) => {
      const line = token + text + '\n';
      const bytes = iconv.encode(line,encoding);
      if (iconv.decode(bytes,encoding) !== line) {
        reject(Error('GDB host code page ' + encoding + ' cannot represent this path or expression'));
        return;
      }
      this.pending.set(token, {text,resolve,reject});
      this.gdb.stdin.write(bytes, error => { if (error) reject(error); });
    });
    return bounded(reply, timeout, 'GDB timed out: ' + text.split(' ')[0]).finally(() => this.pending.delete(token));
  }

  reject_pending(error, keep_interrupt = false) {
    for (const [token,request] of this.pending) {
      if (keep_interrupt && request.text === '-exec-interrupt --all') continue;
      request.reject(error);
      this.pending.delete(token);
    }
  }

  /** Wait for *stopped, since ^done on -exec-interrupt only acknowledges the request. */
  interrupt() {
    if (this.motion === 'stopped') return Promise.resolve();
    if (!this.gdb || !this.children.has(this.gdb)) return Promise.reject(Error('GDB is not connected'));
    if (this.interrupting) return this.interrupting;
    let on_stop;
    const halted = new Promise(resolve => { on_stop = resolve; this.once('stopped', on_stop); });
    const request = this.send('-exec-interrupt --all', this.stop_timeout);
    // GDB's acknowledgement can precede (or be lost during) the actual halt.
    let fallback;
    if (this.qemu_halt) {
      fallback = setTimeout(() => {
        if (this.motion !== 'stopped') this.qemu_halt();
      }, Math.floor(this.stop_timeout / 2));
    }
    const confirmed = this.qemu_halt ? halted : Promise.race([halted, request.then(() => halted)]);
    if (this.qemu_halt) request.catch(error => this.emit('output', 'GDB interrupt: ' + error.message + '\n'));
    this.interrupting = bounded(confirmed, this.stop_timeout, 'Target halt was not confirmed')
      .finally(() => { clearTimeout(fallback); this.off('stopped',on_stop); this.interrupting = undefined; });
    return this.interrupting;
  }

  stop() {
    if (!this.stopping) this.stopping = Promise.resolve().then(() => this.shutdown());
    return this.stopping;
  }

  async shutdown() {
    const reason = this.abort.signal.reason || Error('GDB session stopped');
    this.abort.abort(reason);
    this.reject_pending(reason, true);
    let failure;
    const gdb = this.gdb && this.children.has(this.gdb);
    try {
      if (gdb && this.connected) {
        if (this.motion !== 'stopped') {
          try { await this.interrupt(); }
          catch (error) {
            failure = error;
            this.emit('output','Debug shutdown: target halt was not confirmed: ' + error.message + '\n');
          }
        }
        await this.send('-target-disconnect', this.stop_timeout);
      }
      if (gdb && this.phase === 'active') await this.send('-gdb-exit', this.stop_timeout);
    } catch (error) {
      failure ||= error;
      this.emit('output', 'Debug shutdown: ' + error.message + '\n');
    } finally {
      this.uart?.destroy();
      try { await Promise.all(Array.from(this.children, ([child,closed]) => this.reap(child,closed))); }
      finally {
        this.reject_pending(reason);
        this.phase = 'closed';
        this.emit('exit', failure ? 1 : 0);
      }
    }
    if (failure) throw failure;
  }

  async reap(child, closed) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    try { await bounded(closed, this.stop_timeout, 'Debug process did not exit'); }
    catch {
      child.kill('SIGKILL');
      await bounded(closed, this.stop_timeout, 'Could not terminate owned debug process ' + child.pid);
    }
  }
}

module.exports = {GdbSession};
