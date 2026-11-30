'use strict';

const iconv = require('iconv-lite');
const {isUtf8} = require('node:buffer');

/** GDB/MI strings use C escapes in the host encoding. */
function mi_quote(value) {
  return '"' + String(value).replace(/[\\"\x00-\x1f\x7f]/g, c => {
    if (c === '"' || c === '\\') return '\\' + c;
    return '\\' + c.charCodeAt(0).toString(8).padStart(3, '0');
  }) + '"';
}

function windows_mi_encoding(report) {
  const labels = report.match(/\b(?:CP[-_ ]?\d+|windows-\d+|UTF[-_]?8)\b/ig) || [];
  const value = labels.pop()?.replace(/^CP[-_ ]?/i,'cp');
  if (!value || /^(?:cp65001|utf[-_]?8)$/i.test(value)) return 'utf8';
  return iconv.encodingExists(value) ? value : 'utf8';
}

class mi_reader {
  constructor(text, encoding, raw) { this.text = text; this.encoding = encoding; this.raw = raw; this.pos = 0; }

  expect(c) {
    if (this.text[this.pos++] !== c) throw Error('Invalid GDB/MI record');
  }

  string() {
    this.expect('"');
    const bytes = [];
    const escaped = {n:10, r:13, t:9, b:8, f:12, v:11, a:7, e:27};
    while (this.pos < this.text.length) {
      const start = this.pos;
      while (this.pos < this.text.length && !['"', '\\'].includes(this.text[this.pos])) this.pos++;
      if (this.pos > start) {
        const part = this.text.slice(start, this.pos);
        bytes.push(this.raw ? Buffer.from(part, 'latin1') : iconv.encode(part, this.encoding));
      }
      if (this.text[this.pos++] === '"') {
        const value = Buffer.concat(bytes);
        // New GCC emits UTF-8 DWARF paths even when the Windows GDB host uses a legacy code page.
        return iconv.decode(value, isUtf8(value) ? 'utf8' : this.encoding);
      }
      const c = this.text[this.pos++];
      if (c === undefined) break;
      const octal = /^[0-7]/.test(c);
      const digits = octal ? c + (/^[0-7]{0,2}/.exec(this.text.slice(this.pos))[0])
        : c === 'x' ? /^[\da-f]{1,2}/i.exec(this.text.slice(this.pos))?.[0] : undefined;
      if (digits) {
        this.pos += digits.length - (octal ? 1 : 0);
        bytes.push(Buffer.from([parseInt(digits, octal ? 8 : 16)]));
      } else bytes.push(Object.hasOwn(escaped,c) ? Buffer.from([escaped[c]]) : Buffer.from(c));
    }
    throw Error('Unterminated GDB/MI string');
  }

  key() {
    const start = this.pos;
    while (this.pos < this.text.length && /[\w.-]/.test(this.text[this.pos])) this.pos++;
    if (this.pos === start) throw Error('Expected GDB/MI result name');
    const name = this.text.slice(start, this.pos);
    this.expect('=');
    return name;
  }

  fields(end) {
    const result = {};
    let multiple_breakpoint;
    while (this.pos < this.text.length && this.text[this.pos] !== end) {
      // MI2 emits unnamed tuples after a multi-location breakpoint; MI3 puts them in locations=[].
      if (multiple_breakpoint && this.text[this.pos] === '{') {
        (multiple_breakpoint.locations ||= []).push(this.value());
      } else {
        const name = this.key();
        const value = this.value();
        Object.defineProperty(result, name, {value, enumerable:true, configurable:true});
        multiple_breakpoint = name === 'bkpt' && value.addr === '<MULTIPLE>' ? value : undefined;
      }
      if (this.text[this.pos] !== ',') break;
      this.pos++;
    }
    if (end) this.expect(end);
    return result;
  }

  value() {
    if (this.text[this.pos] === '"') return this.string();
    if (this.text[this.pos] === '{') { this.pos++; return this.fields('}'); }
    this.expect('[');
    const values = [];
    while (this.pos < this.text.length && this.text[this.pos] !== ']') {
      // Repeated names in lists (stack=[frame={...},frame={...}]) keep their order.
      if (!['"', '{', '['].includes(this.text[this.pos])) this.key();
      values.push(this.value());
      if (this.text[this.pos] !== ',') break;
      this.pos++;
    }
    this.expect(']');
    return values;
  }
}

function parse_mi(line, encoding = 'utf8') {
  const raw = Buffer.isBuffer(line);
  const head = /^(\d*)([~@&^*=+])(.*)$/.exec(raw ? line.toString('latin1') : line);
  if (!head) return;
  const [, token, type, body] = head;
  if ('~@&'.includes(type)) return {type, text:new mi_reader(body, encoding, raw).string()};
  const comma = body.indexOf(',');
  const reader = new mi_reader(comma < 0 ? '' : body.slice(comma + 1), encoding, raw);
  const data = reader.fields();
  if (reader.pos !== reader.text.length) throw Error('Invalid trailing GDB/MI data');
  return {type, token:Number(token), name:comma < 0 ? body : body.slice(0, comma), data};
}

module.exports = {parse_mi, mi_quote, windows_mi_encoding};
