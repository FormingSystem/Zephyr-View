'use strict';

const {quote, integer} = require('./inspection');

class Breakpoints {
  constructor(session) {
    this.session = session;
    this.groups = new Map();
    this.pending = Promise.resolve();
  }

  replace(kind, args) {
    const key = kind === 'source' ? args.source?.path : kind;
    if (!key) throw new Error('Missing breakpoint source path.');
    // Clients may replace one set several times before GDB replies.
    const op = this.pending.then(() => this.update(key, kind, args));
    this.pending = op.catch(() => {});
    return op;
  }

  async update(key, kind, args) {
    const old = this.groups.get(key);
    if (old?.ids.length) await this.session.command('-break-delete ' + old.ids.join(' '));
    const ids = [];
    this.groups.set(key, {kind, args, ids});
    const breakpoints = [];
    for (const point of args.breakpoints || []) {
      try {
        if (kind === 'data') {
          const watch = await this.watch(point);
          ids.push(String(watch.id));
          breakpoints.push(watch);
          continue;
        }
        let location;
        if (kind === 'source') location = '--source ' + quote(key) + ' --line ' + integer(point.line, 'line', 1);
        else if (kind === 'function') location = '--function ' + quote(point.name);
        else {
          if (!/^0x[\da-f]+$/i.test(point.instructionReference)) throw new Error('Invalid instruction address.');
          const addr = BigInt(point.instructionReference) + BigInt(integer(point.offset ?? 0, 'offset', Number.MIN_SAFE_INTEGER));
          if (addr < 0n) throw new Error('Invalid instruction address.');
          location = '*0x' + addr.toString(16);
        }
        const options = [];
        if (point.logMessage) throw new Error('Logpoints are unavailable.');
        if (point.condition) options.push('-c ' + quote(point.condition));
        if (point.hitCondition) {
          if (!/^[1-9]\d*$/.test(point.hitCondition)) throw new Error('Enter a positive integer hit count.');
          options.push('-i ' + (integer(Number(point.hitCondition), 'hit count', 1) - 1));
        }
        const {bkpt} = await this.session.command(['-break-insert', ...options, location].join(' '));
        const id = String(bkpt.number);
        ids.push(id);
        breakpoints.push({id: Number(id), verified: bkpt.addr !== '<PENDING>', line: Number(bkpt.line) || point.line,
          source: bkpt.fullname ? {path: bkpt.fullname} : undefined,
          instructionReference: /^0x/i.test(bkpt.addr) ? bkpt.addr : undefined});
      } catch (error) {
        breakpoints.push({verified: false, message: error.message, line: point.line});
      }
    }
    return {breakpoints};
  }

  async watch(point) {
    const parts = /^(0x[\da-f]+)\/([1-9]\d*)$/i.exec(point.dataId);
    if (!parts) throw new Error('Select an addressable object for a data breakpoint.');
    if (point.condition || point.hitCondition) throw new Error('Data breakpoint conditions are unavailable.');
    const access = {read:' -r', write:'', readWrite:' -a'}[point.accessType || 'write'];
    if (access === undefined) throw new Error('Unknown data breakpoint access type.');
    // An unsigned-byte array preserves the exact width including aggregates and unaligned objects.
    const expression = '*(unsigned char (*)[' + parts[2] + '])' + parts[1];
    const result = await this.session.command('-break-watch' + access + ' ' + quote(expression));
    const watch = result.wpt || result['hw-rwpt'] || result['hw-awpt'];
    if (!watch) throw new Error('Target did not install the data breakpoint.');
    return {verified:true, id:Number(watch.number)};
  }
}

module.exports = {Breakpoints};
