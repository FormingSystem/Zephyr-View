'use strict';

const {GdbSession} = require('./gdbSession');
const {Breakpoints} = require('./breakpoints');
const {Inspection, integer, quote} = require('./inspection');
const {readMessages, writeMessage} = require('./protocol');

const capabilities = {
  supportsConfigurationDoneRequest: true, supportsTerminateRequest: true, supportsRestartRequest: true,
  supportsConditionalBreakpoints: true, supportsHitConditionalBreakpoints: true, supportsFunctionBreakpoints: true,
  supportsInstructionBreakpoints: true, supportsSteppingGranularity: true, supportsEvaluateForHovers: true,
  supportsSetVariable: true, supportsReadMemoryRequest: true, supportsWriteMemoryRequest: true,
  supportsDisassembleRequest: true, supportsDataBreakpoints: true
};

function stoppedBody(record) {
  const reason = record.reason;
  let dapReason = 'pause';
  if (reason === 'breakpoint-hit') dapReason = 'breakpoint';
  else if (['watchpoint-trigger', 'read-watchpoint-trigger', 'access-watchpoint-trigger'].includes(reason)) dapReason = 'data breakpoint';
  else if (['end-stepping-range', 'function-finished', 'location-reached'].includes(reason)) dapReason = 'step';
  else if (reason === 'signal-received' && record['signal-name'] !== 'SIGINT') dapReason = 'exception';
  const tid = Number(record['thread-id']);
  const breakpoint = record.bkptno || record.wpt?.number || record['hw-awpt']?.number || record['hw-rwpt']?.number;
  return {reason: dapReason, threadId: Number.isInteger(tid) && tid > 0 ? tid : undefined, allThreadsStopped: true,
    description: record['signal-meaning'] || reason,
    hitBreakpointIds: breakpoint ? [Number(breakpoint)] : undefined};
}

/** One process per DAP connection. Stop/disconnect bypass outstanding configuration and inspection requests. */
class DebugAdapter {
  constructor(send, createSession = () => new GdbSession()) {
    this.send = send;
    this.createSession = createSession;
    this.seq = 1;
    this.nextHandle = 1;
    this.state = 'idle';
    this.breakpoints = undefined;
  }

  event(event, body) {
    this.send({seq: this.seq++, type: 'event', event, body});
  }

  async receive(request) {
    if (!request || request.type !== 'request') return;
    const response = {type: 'response', command: request.command, request_seq: request.seq};
    try {
      const body = await this.dispatch(request.command, request.arguments || {});
      this.send({...response, seq: this.seq++, success: true, body});
      if (['launch', 'attach'].includes(request.command) && this.state === 'configuring') this.event('initialized', {});
    } catch (error) {
      this.send({...response, seq: this.seq++, success: false, message: error.message || String(error)});
    }
  }

  async connect(config) {
    const session = this.createSession();
    this.session = session;
    this.state = 'starting';
    this.threadId = undefined;
    this.lastStop = undefined;
    this.inspection = new Inspection(session, () => this.nextHandle++);
    this.breakpoints = new Breakpoints(session);
    session.on('output', output => this.event('output', {category: 'console', output: String(output)}));
    session.on('running', () => {
      if (this.session !== session || ['restarting', 'ended'].includes(this.state)) return;
      this.inspection.clear();
      if (this.state !== 'stopping') this.state = 'running';
      this.event('continued', {threadId: this.threadId || 1, allThreadsContinued: true});
    });
    session.on('stopped', record => {
      if (this.session !== session || ['restarting', 'ended'].includes(this.state)) return;
      if (String(record.reason).startsWith('exited')) {
        this.event('exited', {exitCode: Number(record['exit-code']) || 0});
        this.close().catch(error => this.event('output', {category: 'stderr', output: error.message + '\n'}));
        return;
      }
      this.lastStop = stoppedBody(record);
      this.threadId = this.lastStop.threadId || this.threadId;
      if (['starting', 'configuring'].includes(this.state)) return;
      if (this.state !== 'stopping') this.state = 'stopped';
      this.event('stopped', this.lastStop);
    });
    session.on('exit', () => {
      if (this.session === session && this.state !== 'restarting' && this.state !== 'stopping') this.ended();
    });
    try {
      await session.start(config);
      if (this.state !== 'starting' || this.session !== session) throw new Error('Debug start cancelled.');
      this.state = 'configuring';
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async configure() {
    if (this.state !== 'configuring') throw new Error('Target is not waiting for configuration.');
    await this.breakpoints.pending;
    if (this.state !== 'configuring') throw new Error('Debug start cancelled.');
    const {request, runToEntryPoint, stopOnEntry} = this.config;
    if (request === 'attach' || (stopOnEntry && !runToEntryPoint)) {
      this.state = 'stopped';
      this.event('stopped', {...this.lastStop, reason: 'entry', allThreadsStopped: true, threadId: this.threadId || 1});
      return {};
    }
    if (runToEntryPoint) await this.session.command('-break-insert -t --function ' + quote(runToEntryPoint));
    if (this.state !== 'configuring') throw new Error('Debug start cancelled.');
    // Let an immediate breakpoint event win the race with the continue reply.
    this.state = 'resuming';
    try { await this.session.command('-exec-continue'); }
    catch (error) {
      if (this.state === 'resuming') {
        this.state = 'stopped';
        this.event('stopped', {reason: 'pause', allThreadsStopped: true, threadId: this.threadId || 1});
      }
      throw error;
    }
    return {};
  }

  ended() {
    if (this.state === 'ended') return;
    this.state = 'ended';
    this.inspection?.clear();
    this.event('terminated', {});
  }

  close() {
    if (!this.closing) {
      this.state = 'stopping';
      this.closing = Promise.resolve().then(() => this.session?.stop()).finally(() => this.ended());
    }
    return this.closing;
  }

  async restart() {
    if (!['stopped', 'running', 'resuming'].includes(this.state)) throw new Error('Session is not ready to restart.');
    if (this.config.request === 'attach') throw new Error('An externally owned target can be disconnected and attached again.');
    this.state = 'restarting';
    const groups = [...this.breakpoints.groups.values()].filter(group => group.kind !== 'data');
    try { await this.session.stop(); }
    catch (error) { this.ended(); throw error; }
    if (this.closing) throw new Error('Restart cancelled.');
    await this.connect(this.config);
    for (const {kind, args} of groups) await this.breakpoints.replace(kind, args);
    return this.configure();
  }

  async dispatch(command, args) {
    switch (command) {
      case 'initialize':
        this.zeroBasedLines = args.linesStartAt1 === false;
        this.zeroBasedColumns = args.columnsStartAt1 === false;
        return capabilities;
      case 'launch':
      case 'attach':
        if (this.state !== 'idle') throw new Error('Session already started.');
        this.config = {servertype: 'qemu', ...args, request: command};
        await this.connect(this.config);
        return {};
      case 'disconnect':
      case 'terminate':
        await this.close();
        return {};
      case 'configurationDone': return this.configure();
      case 'restart': return this.restart();
      case 'setExceptionBreakpoints': return {breakpoints: []};
    }
    // Hosts can request a final refresh after seeing the halt that precedes teardown.
    if (['stopping','ended'].includes(this.state)) {
      if (command === 'threads') return {threads: []};
      if (command === 'stackTrace') return {stackFrames: [], totalFrames: 0};
    }
    if (!this.session || ['idle', 'starting', 'ended', 'stopping', 'restarting'].includes(this.state)) throw new Error('Session is not available.');
    if (command === 'setBreakpoints') {
      const points = args.breakpoints || [];
      const adjusted = this.zeroBasedLines ? {...args, breakpoints: points.map(p => ({...p, line: p.line + 1}))} : args;
      const result = await this.breakpoints.replace('source', adjusted);
      if (this.zeroBasedLines) for (const bp of result.breakpoints) if (bp.line) bp.line--;
      return result;
    }
    if (command === 'setFunctionBreakpoints') return this.breakpoints.replace('function', args);
    if (command === 'setInstructionBreakpoints') return this.breakpoints.replace('instruction', args);
    if (command === 'setDataBreakpoints') return this.breakpoints.replace('data', args);
    if (command === 'threads') return this.inspection.threads();
    if (command === 'pause') {
      if (this.state !== 'stopped') await this.session.interrupt();
      return {};
    }
    if (this.state !== 'stopped') throw new Error('Pause the target first.');
    if (command === 'stackTrace') {
      const result = await this.inspection.stackTrace(args);
      for (const frame of result.stackFrames) {
        if (this.zeroBasedLines && frame.line) frame.line--;
        if (this.zeroBasedColumns && frame.column) frame.column--;
      }
      return result;
    }
    if (['scopes', 'variables', 'evaluate', 'setVariable', 'readMemory', 'writeMemory', 'dataBreakpointInfo', 'disassemble'].includes(command)) {
      return this.inspection[command](args);
    }
    const instruction = args.granularity === 'instruction';
    const execution = {continue: '-exec-continue', next: instruction ? '-exec-next-instruction' : '-exec-next',
      stepIn: instruction ? '-exec-step-instruction' : '-exec-step', stepOut: '-exec-finish'}[command];
    if (!execution) throw new Error('Unsupported debug request: ' + command);
    const thread = args.threadId ? ' --thread ' + integer(args.threadId, 'thread', 1) : '';
    this.state = 'resuming';
    try { await this.session.command(execution + thread); }
    catch (error) {
      if (this.state === 'resuming') this.state = 'stopped';
      throw error;
    }
    return command === 'continue' ? {allThreadsContinued: true} : {};
  }
}

function runStdio() {
  const adapter = new DebugAdapter(message => writeMessage(process.stdout, message));
  let closing;
  const shutdown = () => {
    if (!closing) closing = adapter.close().catch(error => process.stderr.write(error.message + '\n'))
      .finally(() => { process.stdin.pause(); });
    return closing;
  };
  readMessages(process.stdin, message => { void adapter.receive(message); }, error => {
    process.stderr.write(error.message + '\n');
    void shutdown();
  });
  process.stdin.on('end', shutdown);
  process.stdin.on('error', shutdown);
  process.stdout.on('error', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (require.main === module) runStdio();
module.exports = {DebugAdapter, runStdio};
