'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const known_boards = new Map([
  ['mps2/an385',{machine:'mps2-an385',cpu:'cortex-m3'}],
  ['mps2/an386',{machine:'mps2-an386',cpu:'cortex-m4'}]
]);

// Cortex-Debug owns the debug socket and stdio. Only remove the matching Zephyr defaults.
const managed = new Map([['-pidfile',/^qemu\.pid$/],['-chardev',/^stdio,id=con,mux=on$/],
  ['-serial',/^chardev:con$/],['-mon',/^chardev=con,mode=readline$/],['-gdb',/^tcp::\d+$/]]);
const preserved = new Map([['-vga',/^none$/],['-net',/^none$/],['-rtc',/^clock=vm$/],
  ['-icount',/^shift=\d+,align=(?:on|off),sleep=(?:on|off)$/],['-m',/^\d+[kmg]?$/i]]);

function qemu_arguments(command, executable, directory) {
  const program = /(?:^|[\s"])(?:[^"]*?[\\/])?qemu-system-arm(?:\.exe)?["']?\s+(?=-)/i.exec(command);
  if (!program) return;
  let args = command.slice(program.index + program[0].length).trim();
  if (/cmd\.exe\s+\/C\s+"/i.test(command) && args.endsWith('"')) args = args.slice(0,-1);
  if (/[;&|`$<>]/.test(args)) return;
  const tokens = args.match(/"[^"]*"|'[^']*'|[^\s"']+/g)?.map(value=>/^["']/.test(value)?value.slice(1,-1):value) || [];
  const flags = new Map(), serverArgs = [];
  for (let index=0; index<tokens.length; index++) {
    const flag = tokens[index];
    if (flag === '-nographic' || flag === '-S') continue;
    const value = tokens[++index];
    if (!value || flags.has(flag)) return;
    flags.set(flag,value);
    if (['-machine','-M','-cpu','-kernel'].includes(flag)) continue;
    if (managed.get(flag)?.test(value)) continue;
    if (!preserved.get(flag)?.test(value)) return;
    serverArgs.push(flag,value);
  }
  const machine = flags.get('-machine') || flags.get('-M'), cpu = flags.get('-cpu'), kernel = flags.get('-kernel');
  if (!/^[\w.-]+(?:,[\w.-]+=[\w.-]+)*$/.test(machine || '') || !/^cortex-m[\w.-]+$/.test(cpu || '') ||
      !kernel || path.relative(executable,path.resolve(directory,kernel)) || (flags.has('-M') && flags.has('-machine'))) return;
  return {machine,cpu,serverArgs};
}

/** Read the generated ARM debug target as data; never execute a Ninja shell command. */
async function qemu_debug_target(target,executable) {
  const directory = target.buildDir.fsPath;
  const file = path.join(directory,'build.ninja');
  const ninja = await fs.readFile(file,'utf8').catch(()=>undefined);
  const command = ninja && /^build [^\r\n]*\/CMakeFiles\/debugserver_qemu\b[^\r\n]*: CUSTOM_COMMAND[^\r\n]*\r?\n  COMMAND = ([^\r\n]+)/m.exec(ninja)?.[1];
  if (command) return qemu_arguments(command,executable,directory) || {unsupported:true};
  return known_boards.get(target.board);
}

module.exports = {qemu_debug_target,qemu_arguments};
