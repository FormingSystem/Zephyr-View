'use strict';

const fs = require('node:fs/promises');
const readline = require('node:readline');
const {DebugAdapter} = require('./adapter');

const help = [
  'continue | pause | next | step | finish | stepi | restart | quit',
  'break FILE:LINE [if CONDITION] | delete ID | breaks',
  'threads | thread ID | bt | frame NUMBER | locals | regs',
  'print EXPR | watch EXPR | unwatch EXPR | x ADDRESS [BYTES] | disas ADDRESS [COUNT]',
  'watchwrite EXPR | unwatchwrite EXPR'
].join('\n');

/** Text frontend for the same DAP requests used by the editor. */
class DebugConsole {
  constructor(write, finished, makeAdapter = send => new DebugAdapter(send)) {
    this.write = write;
    this.finished = finished;
    this.pending = new Map();
    this.sequence = 0;
    this.sources = new Map();
    this.nextBreakpoint = 1;
    this.watches = new Set();
    this.dataWatches = new Map();
    this.adapter = makeAdapter(message => this.receive(message));
  }

  request(command, args = {}) {
    const seq = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(seq, {resolve, reject});
      void this.adapter.receive({seq, type: 'request', command, arguments: args});
    });
  }

  receive(message) {
    if (message.type === 'response') {
      const pending = this.pending.get(message.request_seq);
      this.pending.delete(message.request_seq);
      if (message.success) pending?.resolve(message.body);
      else pending?.reject(Error(message.message));
      return;
    }
    if (message.event === 'output') this.write(message.body.output);
    if (message.event === 'continued') { this.frameId = undefined; this.write('Running\n'); }
    if (message.event === 'terminated') this.finished();
    if (message.event !== 'stopped') return;
    this.thread = message.body.threadId || 1;
    this.frameId = undefined;
    this.write('Stopped (' + message.body.reason + '), thread ' + this.thread + '\n');
    if (!this.quitting) void this.showStop().catch(error => this.write(error.message + '\n'));
  }

  async showStop() {
    const {stackFrames} = await this.request('stackTrace', {threadId: this.thread, levels: 1});
    if (!stackFrames.length) return;
    this.frameId = stackFrames[0].id;
    this.showFrame(stackFrames[0], 0);
    for (const expression of this.watches) await this.printValue(expression);
  }

  showFrame(f, index) {
    this.write('#' + index + ' ' + f.name + '  ' + (f.source?.path || f.instructionPointerReference) +
      (f.source?.path ? ':' + f.line : '') + '\n');
  }

  async start(config) {
    await this.request('initialize', {adapterID: 'zephyr-gdb', linesStartAt1: true, columnsStartAt1: true});
    await this.request(config.request || 'launch', config);
    await this.request('configurationDone');
  }

  async printValue(expression) {
    const {result} = await this.request('evaluate', {expression, frameId: this.frameId});
    this.write(expression + ' = ' + result + '\n');
  }

  async updateBreaks(path, entries) {
    const specs = entries.map(e => e.spec);
    const {breakpoints} = await this.request('setBreakpoints', {source: {path}, breakpoints: specs});
    const updated = entries.map((entry, i) => ({...entry, point:breakpoints[i]}));
    this.sources.set(path, updated);
    for (const {id, point} of updated) this.write('#' + id + '  ' + path + ':' + point.line +
      (point.verified ? '' : '  ' + point.message) + '\n');
  }

  async command(line) {
    const [, op, rest = ''] = /^(\S+)(?:\s+(.*))?$/.exec(line.trim()) || [];
    if (!op) return;
    const word = op.toLowerCase();
    const control = {step: 'stepIn', finish: 'stepOut', next: 'next', stepi: 'stepIn', continue: 'continue', pause: 'pause'};
    if (Object.hasOwn(control, word)) {
      return this.request(control[word], {threadId: this.thread || 1, granularity: word === 'stepi' ? 'instruction' : 'line'});
    }
    switch (word) {
      case 'quit':
      case 'exit':
        this.quitting = true;
        return this.request('disconnect');
      case 'restart':
        await this.request('restart');
        this.dataWatches.clear();
        return;
      case 'help': return this.write(help + '\n');
      case 'threads': {
        const {threads} = await this.request('threads');
        for (const t of threads) this.write(t.id + '  ' + t.name + '\n');
        return;
      }
      case 'thread': {
        const id = Number(rest);
        const {threads} = await this.request('threads');
        if (!threads.some(t => t.id === id)) throw Error('Unknown thread.');
        this.thread = id;
        return this.showStop();
      }
      case 'frame':
      case 'bt': {
        const {stackFrames} = await this.request('stackTrace', {threadId: this.thread || 1});
        if (word === 'bt') return stackFrames.forEach((f, i) => this.showFrame(f, i));
        const index = Number(rest);
        const frame = stackFrames[index];
        if (!frame) throw Error('Unknown frame.');
        this.frameId = frame.id;
        return this.showFrame(frame, index);
      }
      case 'regs':
      case 'locals': {
        if (!this.frameId) await this.showStop();
        const {scopes} = await this.request('scopes', {frameId: this.frameId});
        const scope = scopes.find(s => s.presentationHint === (word === 'regs' ? 'registers' : 'locals'));
        const {variables} = await this.request('variables', {variablesReference: scope.variablesReference});
        for (const v of variables) this.write(v.name + ' = ' + v.value + '\n');
        return;
      }
      case 'watch':
        if (!rest) throw Error('Enter an expression to watch.');
        this.watches.add(rest);
        return this.printValue(rest);
      case 'unwatch': this.watches.delete(rest); return;
      case 'watchwrite':
      case 'unwatchwrite': {
        const updated = new Map(this.dataWatches);
        if (word === 'watchwrite') {
          const info = await this.request('dataBreakpointInfo', {name:rest, frameId:this.frameId});
          if (!info.dataId) throw Error(info.description);
          updated.set(rest, info.dataId);
        } else updated.delete(rest);
        const {breakpoints} = await this.request('setDataBreakpoints', {breakpoints:
          [...updated.values()].map(dataId => ({dataId, accessType:'write'}))});
        this.dataWatches.clear();
        let i = 0;
        for (const [name, dataId] of updated) {
          const bp = breakpoints[i++];
          if (bp.verified) this.dataWatches.set(name, dataId);
          this.write(name + '  ' + (bp.verified ? 'watching writes' : bp.message) + '\n');
        }
        return;
      }
      case 'print': return this.printValue(rest);
      case 'break': {
        const match = /^(.+?):(\d+)(?:\s+if\s+(.+))?$/.exec(rest);
        if (!match) throw Error('Use break FILE:LINE [if CONDITION].');
        const [, path, line, condition] = match;
        const entries = this.sources.get(path) || [];
        return this.updateBreaks(path, [...entries, {id:this.nextBreakpoint++, spec:{line:Number(line), condition}}]);
      }
      case 'delete':
        for (const [path, entries] of this.sources) {
          if (entries.some(b => b.id === Number(rest))) {
            return this.updateBreaks(path, entries.filter(b => b.id !== Number(rest)));
          }
        }
        throw Error('Unknown breakpoint ID.');
      case 'breaks':
        for (const [path, entries] of this.sources) for (const {id, point} of entries) {
          this.write('#' + id + '  ' + path + ':' + point.line + '\n');
        }
        return;
      case 'x':
      case 'disas': {
        const [memoryReference, size] = rest.split(/\s+/);
        if (word === 'x') {
          const result = await this.request('readMemory', {memoryReference, count: Number(size || 16)});
          const bytes = Buffer.from(result.data, 'base64').toString('hex').match(/../g) || [];
          this.write(result.address + '  ' + bytes.join(' ') + '\n');
        } else {
          const result = await this.request('disassemble', {memoryReference, instructionCount: Number(size || 8)});
          for (const i of result.instructions) this.write(i.address + '  ' + i.instruction + '\n');
        }
        return;
      }
      default: throw Error('Unknown command. Type help.');
    }
  }
}

async function main() {
  if (!process.argv[2] || process.argv[2] === '--help') {
    console.log('Usage: node debug/console.js <debug-config.json>\n' + help);
    return;
  }
  const config = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  const input = readline.createInterface({input: process.stdin, output: process.stdout, prompt: 'zephyr-gdb> '});
  const cli = new DebugConsole(s => process.stdout.write(s), () => input.close());
  const failure = error => {
    if (cli.quitting) process.exitCode = 1;
    process.stderr.write(error.message + '\n');
  };
  let queued = Promise.resolve();
  input.on('line', line => {
    // A slow query or launch must never block quit or pause.
    if (/^\s*(quit|exit|pause)\s*$/i.test(line)) void cli.command(line).catch(failure);
    else queued = queued.then(() => cli.command(line)).catch(failure).then(() => { if (input.terminal) input.prompt(); });
  });
  input.on('SIGINT', () => cli.command('pause').catch(failure));
  input.on('close', () => { if (!cli.quitting) void cli.command('quit').catch(failure); });
  process.once('SIGTERM', () => cli.command('quit').catch(failure));
  queued = cli.start(config);
  try { await queued; if (input.terminal) input.prompt(); }
  catch (error) { input.close(); throw error; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = {DebugConsole};
