"""Exercise the standalone terminal debugger against the same real ARM fixture as the DAP test."""

import asyncio
import json
import os
import re
import shutil
import subprocess

from gdb_adapter import (FIXTURE, ROOT, TIMEOUT, check, check_released, children_of,
                         listening_ports, pid_exists, source_line)


async def check_console(args, work):
    # Exercise a second ELF deliberately: both its filename and its embedded DWARF source path contain CJK text.
    source = work / '调试工程' / '入口.c'
    source.parent.mkdir()
    shutil.copyfile(FIXTURE, source)
    elf = source.parent / '固件.elf'
    subprocess.run([args.gcc, '-mcpu=cortex-m4', '-mthumb', '-g3', '-O0', '-ffreestanding', '-nostdlib',
                    '-T', str(FIXTURE.with_suffix('.ld')), str(source), '-o', str(elf)], cwd=work, check=True)
    trace = work / 'console-trace.log'
    config = work / 'console.json'
    config.write_text(json.dumps(dict(
        machine='mps2-an386', executable=str(elf), serverpath=args.qemu, gdbPath=args.gdb,
        cwd=str(work), runToEntryPoint='main', serverArgs=['-trace', 'enable=gdbstub*,file=' + trace.as_posix()]
    )), encoding='utf-8')
    process = await asyncio.create_subprocess_exec(
        'node', str(ROOT / 'extension/debug/console.js'), str(config), cwd=work,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    owned = {}
    transcript = []

    async def command(text):
        process.stdin.write((text + '\n').encode())
        await process.stdin.drain()

    async def expect(pattern):
        async def read():
            while data := await process.stdout.readline():
                line = data.decode(errors='replace').rstrip()
                transcript.append(line)
                if re.search(pattern, line):
                    return
            raise AssertionError(f'Console exited waiting for {pattern}')
        try:
            await asyncio.wait_for(read(), TIMEOUT)
        except (TimeoutError, AssertionError) as error:
            raise AssertionError(f'Expected {pattern} after {transcript[-10:]}') from error

    try:
        entry = source_line('observed = 0;')
        line = source_line('wait_for_gate();')
        frame_path = re.escape(str(source))
        await expect(rf'^#0 main\s+{frame_path}:{entry}$')
        owned.update(await asyncio.to_thread(children_of, process.pid))
        qemu = [pid for pid, cmd in owned.items() if 'qemu-system-arm' in cmd.lower()]
        check(len(qemu) == 1 and any('--interpreter=mi' in cmd for cmd in owned.values()), f'Children: {owned}')
        ports = await asyncio.to_thread(listening_ports, qemu[0])
        check(ports, 'Expected a live QEMU debug socket')
        await command(f'break {source}:{line}')
        await expect(rf'^#\d+\s+{frame_path}:{line}$')
        await command('continue')
        await expect(rf'^#0 main\s+{frame_path}:{line}$')
        await command('print observed')
        await expect(r'^observed = 42$')
        await command('next')
        await expect(r'^Running$')
        await command('quit')
        await expect(r'^Stopped \(pause\), thread \d+$')
        check(await asyncio.wait_for(process.wait(), TIMEOUT) == 0, 'Standalone debugger exited with an error')
        await check_released(owned, ports)
        text = trace.read_text(encoding='utf-8', errors='replace')
        moving = text.rfind('gdbstub_op_continue')
        check(moving >= 0 and re.search(r'gdbstub_hit_(?:paused|break)', text[moving:]),
              'QEMU did not confirm a halt after the final resume')
        print('console: breakpoint, print observed=42 and quit during step verified against ARM; processes and ports released',
              flush=True)
    finally:
        if process.returncode is None:
            owned.update(await asyncio.to_thread(children_of, process.pid))
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(), 3)
            except TimeoutError:
                process.kill()
                await process.wait()
        for pid in owned:
            if pid_exists(pid):
                os.kill(pid, 15 if os.name == 'nt' else 9)
