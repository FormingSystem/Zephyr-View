'use strict';

const {mi_quote: quote} = require('./mi');

function integer(value, label, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) throw new Error('Invalid ' + label + '.');
  return value;
}

function frameOptions(frame) {
  return frame ? ' --thread ' + frame.thread + ' --frame ' + frame.level : '';
}

function address(reference, offset = 0) {
  if (!/^(?:0x[\da-f]+|\d+)$/i.test(String(reference))) throw new Error('Expected a memory address.');
  const result = BigInt(reference) + BigInt(integer(offset, 'offset', Number.MIN_SAFE_INTEGER));
  if (result < 0n) throw new Error('Address is below zero.');
  return '0x' + result.toString(16);
}

function pointer(value) {
  return /^(?:\([^()]+\)\s*)?(0x[\da-f]+)\b/i.exec(String(value))?.[1];
}

function slice(items, start, count) {
  const first = integer(start ?? 0, 'start');
  return items.slice(first, count ? first + integer(count, 'count') : undefined);
}

/** Frame and variable handles belong to one suspension, including while GDB requests are in flight. */
class Inspection {
  constructor(session, allocateHandle) {
    this.session = session;
    this.handles = new Map();
    this.allocateHandle = allocateHandle;
    this.objects = new Set();
    this.epoch = 0;
  }

  clear() {
    this.epoch++;
    this.handles.clear();
    for (const name of this.objects) this.session.command('-var-delete ' + quote(name)).catch(() => {});
    this.objects.clear();
  }

  ref(kind, data) {
    const id = this.allocateHandle();
    this.handles.set(id, {kind, ...data});
    return id;
  }

  handle(id, kind) {
    const value = this.handles.get(id);
    if (!value || (kind && value.kind !== kind)) throw new Error('Debug location has expired. Select a current frame.');
    return value;
  }

  async query(command) {
    const epoch = this.epoch;
    const result = await this.session.command(command);
    if (epoch !== this.epoch) throw new Error('Target resumed during inspection.');
    return result;
  }

  async threads() {
    const result = await this.session.command('-thread-info');
    return {threads: result.threads.map(t => ({id: Number(t.id), name: t.name || t['target-id'] || 'Thread ' + t.id}))};
  }

  async stackTrace(args) {
    const thread = integer(args.threadId, 'thread', 1);
    const result = await this.query('-stack-list-frames --thread ' + thread);
    const frames = slice(result.stack, args.startFrame, args.levels).map(f => {
      const file = f.fullname || f.file;
      return {id: this.ref('frame', {thread, level: integer(Number(f.level), 'frame level')}),
        name: f.func || f.addr, source: file ? {path: file, name: file.split(/[\\/]/).pop()} : undefined,
        line: Number(f.line) || 0, column: file ? 1 : 0, instructionPointerReference: f.addr};
    });
    return {stackFrames: frames, totalFrames: result.stack.length};
  }

  scopes({frameId}) {
    const frame = this.handle(frameId, 'frame');
    return {scopes: [
      {name: 'Locals', presentationHint: 'locals', variablesReference: this.ref('locals', {frame}), expensive: false},
      {name: 'Registers', presentationHint: 'registers', variablesReference: this.ref('registers', {frame}), expensive: true}
    ]};
  }

  variable(name, value, frame, expression, object, childCount, type) {
    const canExpand = childCount !== undefined ? Number(childCount) > 0 :
      Boolean(expression && (value === undefined || /^[{[]/.test(value) || pointer(value)));
    return {name, value: value ?? type ?? expression ?? '', type, evaluateName: expression,
      memoryReference: pointer(value),
      variablesReference: canExpand ? this.ref('children', {frame, expression, object}) : 0};
  }

  async variables(args) {
    const entry = this.handle(args.variablesReference);
    const options = frameOptions(entry.frame);
    if (entry.kind === 'locals') {
      const result = await this.query('-stack-list-variables' + options + ' --simple-values');
      return {variables: slice(result.variables, args.start, args.count).map(v =>
        this.variable(v.name, v.value, entry.frame, v.name, undefined, undefined, v.type))};
    }
    if (entry.kind === 'registers') {
      const names = (await this.query('-data-list-register-names'))['register-names'];
      const registers = slice(names.map((name, index) => ({name, index})).filter(r => r.name), args.start, args.count);
      if (!registers.length) return {variables: []};
      const result = await this.query('-data-list-register-values' + options + ' x ' + registers.map(r => r.index).join(' '));
      return {variables: result['register-values'].map(r => ({name: names[r.number], value: r.value,
        evaluateName: '$' + names[r.number], memoryReference: pointer(r.value), variablesReference: 0}))};
    }
    if (entry.kind !== 'children') throw new Error('Expected a variable reference.');
    if (!entry.object) {
      const result = await this.query('-var-create' + options + ' - * ' + quote(entry.expression));
      this.objects.add(result.name);
      entry.object = result.name;
    }
    const first = integer(args.start ?? 0, 'start');
    const range = args.count ? ' ' + first + ' ' + (first + integer(args.count, 'count')) : '';
    const result = await this.query('-var-list-children --all-values ' + quote(entry.object) + range);
    return {variables: (result.children || []).slice(range ? 0 : first).map(child =>
      this.variable(child.exp, child.value, entry.frame, undefined, child.name, child.numchild, child.type))};
  }

  async evaluate({expression, frameId}) {
    if (typeof expression !== 'string' || !expression.trim()) throw new Error('Enter a GDB expression.');
    const frame = frameId === undefined ? undefined : this.handle(frameId, 'frame');
    const {value} = await this.query('-data-evaluate-expression' + frameOptions(frame) + ' ' + quote(expression));
    const variable = this.variable(expression, value, frame, expression);
    return {result: value, variablesReference: variable.variablesReference, memoryReference: variable.memoryReference};
  }

  async setVariable({variablesReference, name, value}) {
    const entry = this.handle(variablesReference);
    if (typeof value !== 'string' || !value.trim()) throw new Error('Enter a value.');
    if (entry.kind === 'children' && entry.object) {
      const {children} = await this.query('-var-list-children ' + quote(entry.object));
      const child = children?.find(v => v.exp === name);
      if (!child) throw new Error('Unknown child variable.');
      const result = await this.query('-var-assign ' + quote(child.name) + ' ' + quote(value));
      return {value: result.value, variablesReference: Number(child.numchild) ? this.ref('children', {object:child.name, frame:entry.frame}) : 0};
    }
    if (!['registers', 'locals'].includes(entry.kind) || !/^[A-Za-z_]\w*$/.test(name)) throw new Error('Unknown variable.');
    const expression = (entry.kind === 'registers' ? '$' : '') + name;
    const result = await this.query('-data-evaluate-expression' + frameOptions(entry.frame) + ' ' + quote(expression + ' = (' + value + ')'));
    const variable = this.variable(name, result.value, entry.frame, expression);
    return {value: result.value, variablesReference: variable.variablesReference, memoryReference: variable.memoryReference};
  }

  async readMemory({memoryReference, offset, count}) {
    const location = address(memoryReference, offset);
    integer(count, 'byte count');
    if (!count) return {address: location, data: ''};
    const result = await this.query('-data-read-memory-bytes ' + location + ' ' + count);
    let next = BigInt(location);
    let hex = '';
    for (const block of result.memory) {
      if (BigInt(block.begin) !== next || !/^(?:[\da-f]{2})+$/i.test(block.contents)) break;
      hex += block.contents;
      next += BigInt(block.contents.length / 2);
    }
    const bytes = Buffer.from(hex, 'hex').subarray(0, count);
    return {address: location, data: bytes.toString('base64'), unreadableBytes: count - bytes.length};
  }

  async writeMemory({memoryReference, offset, data}) {
    const location = address(memoryReference, offset);
    if (typeof data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
      throw new Error('Expected base64 memory bytes.');
    }
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length) await this.query('-data-write-memory-bytes ' + location + ' ' + bytes.toString('hex'));
    return {bytesWritten: bytes.length};
  }

  async dataBreakpointInfo({name, frameId, variablesReference}) {
    const entry = variablesReference ? this.handle(variablesReference) : undefined;
    const frame = entry?.frame || (frameId !== undefined ? this.handle(frameId, 'frame') : undefined);
    if (!name || entry?.kind === 'registers') return {dataId: null, description: 'Select an addressable object.'};
    let expression = name;
    try {
      if (entry?.kind === 'children' && entry.object) {
        const {children} = await this.query('-var-list-children ' + quote(entry.object));
        const child = children?.find(v => v.exp === name);
        if (!child) throw new Error('Unknown child variable.');
        const path = await this.query('-var-info-path-expression ' + quote(child.name));
        expression = path.path_expr;
      }
      const evaluate = async expr => (await this.query('-data-evaluate-expression' + frameOptions(frame) + ' ' + quote(expr))).value;
      const location = pointer(await evaluate('(void *)&(' + expression + ')'));
      const size = Number(await evaluate('sizeof(' + expression + ')'));
      if (!location || !Number.isSafeInteger(size) || size < 1) throw Error('Object has no fixed memory location.');
      return {dataId: location + '/' + size, description: name + ' @ ' + location,
        accessTypes: ['write', 'read', 'readWrite'], canPersist: false};
    } catch (error) { return {dataId:null, description:error.message}; }
  }

  async disassemble({memoryReference, offset, instructionOffset = 0, instructionCount}) {
    const location = address(memoryReference, offset);
    integer(instructionOffset, 'instruction offset', Number.MIN_SAFE_INTEGER);
    integer(instructionCount, 'instruction count');
    if (!instructionCount) return {instructions: []};
    const base = BigInt(location);
    let before = [];
    if (instructionOffset < 0) {
      // Decode backwards only from a known instruction boundary of the enclosing symbol.
      const enclosing = await this.query('-data-disassemble -a ' + location + ' -- 0').catch(() => ({}));
      before = (enclosing.asm_insns || []).filter(i => BigInt(i.address) < base);
    }
    const countAfter = Math.max(0, instructionCount + instructionOffset);
    let after = [];
    if (countAfter) {
      const end = address(location, countAfter * 4); // Thumb instructions occupy two or four bytes.
      after = (await this.query('-data-disassemble -s ' + location + ' -e ' + end + ' -- 0')).asm_insns;
    }
    const items = [...before, ...after];
    const first = before.length + instructionOffset;
    return {instructions: Array.from({length: instructionCount}, (_, index) => {
      const item = items[first + index];
      return item ? {address: item.address, instruction: item.inst, symbol: item['func-name']} :
        {address: location, instruction: '<unavailable>', presentationHint: 'invalid'};
    })};
  }
}

module.exports = {Inspection, quote, integer};
