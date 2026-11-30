"""End-to-end DAP checks with an ARM ELF, the production adapter, GDB and QEMU."""

import argparse
import asyncio
import base64
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess

from thread_firmware import ROOT, firmware_workspace


FIXTURE = Path(__file__).resolve().parent / 'fixtures' / 'gdb_probe.c'
TIMEOUT = 12


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def source_line(statement):
    lines = FIXTURE.read_text(encoding='utf-8').splitlines()
    return next(n for n, line in enumerate(lines, 1) if line.strip() == statement)


class Dap:
    """Read the adapter's public wire format; ignore unrelated events, never stale ones."""

    def __init__(self, process):
        self.process = process
        self.messages = []
        self.sequence = 0
        self.changed = asyncio.Event()
        self.ended = None
        self.reader = asyncio.create_task(self.read_messages())
        self.errors = asyncio.create_task(process.stderr.read())

    async def read_messages(self):
        try:
            while True:
                header = await self.process.stdout.readuntil(b'\r\n\r\n')
                size = re.search(rb'(?im)^Content-Length:\s*(\d+)', header)
                check(size, f'Invalid DAP header {header!r}')
                data = await self.process.stdout.readexactly(int(size[1]))
                self.messages.append(json.loads(data))
                self.changed.set()
        except (asyncio.IncompleteReadError, ValueError, AssertionError) as error:
            self.ended = error
            self.changed.set()

    async def wait(self, start, predicate, description):
        async def find():
            while True:
                self.changed.clear()
                for message in self.messages[start:]:
                    if predicate(message):
                        return message
                if self.ended is not None:
                    raise AssertionError(f'Adapter exited waiting for {description}: {self.ended}')
                await self.changed.wait()
        try:
            return await asyncio.wait_for(find(), TIMEOUT)
        except (TimeoutError, AssertionError) as error:
            tail = self.messages[-8:]
            raise AssertionError(f'{description}: {tail}') from error

    async def send(self, command, **arguments):
        self.sequence += 1
        packet = {'type': 'request', 'command': command, 'arguments': arguments, 'seq': self.sequence}
        data = json.dumps(packet).encode()
        self.process.stdin.write(f'Content-Length: {len(data)}\r\n\r\n'.encode() + data)
        await self.process.stdin.drain()
        return self.sequence

    async def response(self, request, start, expect_success=True):
        response = await self.wait(start, lambda m: m.get('request_seq') == request, f'request {request}')
        check(response['success'] is expect_success, f'Unexpected response: {response}')
        return response.get('body', {})

    async def request(self, command, **arguments):
        start = len(self.messages)
        return await self.response(await self.send(command, **arguments), start)

    async def event(self, name, start):
        message = await self.wait(start, lambda m: m.get('event') == name, name)
        return message.get('body', {})


def children_of(pid):
    if os.name == 'nt':
        script = (f'Get-CimInstance Win32_Process -Filter "ParentProcessId={pid}" | '
                  'Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress')
        result = subprocess.check_output(['powershell', '-NoProfile', '-Command', script], text=True)
        children = json.loads(result) if result.strip() else []
        if isinstance(children, dict):
            children = [children]
        return {entry['ProcessId']: entry['CommandLine'] for entry in children}
    result = subprocess.check_output(['ps', '-eo', 'pid=,ppid=,args='], text=True)
    return {int(parts[0]): parts[2] for row in result.splitlines()
            if len(parts := row.split(maxsplit=2)) == 3 and int(parts[1]) == pid}


def pid_exists(pid):
    if os.name == 'nt':
        import ctypes
        kernel = ctypes.windll.kernel32
        handle = kernel.OpenProcess(0x100000, False, pid)
        if not handle:
            return False
        try:
            return kernel.WaitForSingleObject(handle, 0) == 258
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def listening_ports(pid):
    if os.name == 'nt':
        rows = subprocess.check_output(['netstat', '-ano', '-p', 'TCP'], text=True)
        return [int(fields[1].split(':')[-1]) for row in rows.splitlines()
                if len(fields := row.split()) == 5 and fields[-1] == str(pid)
                and fields[1].startswith('127.0.0.1:') and fields[2] == '0.0.0.0:0']
    rows = subprocess.check_output(['lsof', '-nP', '-a', '-p', str(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
                                   text=True)
    return [int(value) for value in re.findall(r'^n127\.0\.0\.1:(\d+)$', rows, re.M)]


def port_open(port):
    with socket.socket() as probe:
        probe.settimeout(0.4)
        return probe.connect_ex(('127.0.0.1', port)) == 0


async def check_released(pids, ports):
    for _ in range(60):
        if all(not pid_exists(pid) for pid in pids):
            if not any(port_open(port) for port in ports):
                return
        await asyncio.sleep(0.05)
    raise AssertionError(f'Debugger leaked a process or kept a port open: {pids}, {ports}')


@asynccontextmanager
async def adapter(work):
    process = await asyncio.create_subprocess_exec(
        'node', str(ROOT / 'extension/debug/adapter.js'), cwd=work,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    client = Dap(process)
    owned = {}
    try:
        yield client, owned
    finally:
        if process.returncode is None:
            process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), 3)
        except TimeoutError:
            owned.update(children_of(process.pid))
            process.kill()
            await process.wait()
        # Failure cleanup applies only to processes observed as children of this adapter.
        for pid in owned:
            if pid_exists(pid):
                os.kill(pid, 9 if os.name != 'nt' else 15)
        await client.reader
        stderr = (await client.errors).decode(errors='replace')
        if stderr.strip():
            print(stderr.strip(), flush=True)


async def initialize(client, args, work, elf, trace):
    caps = await client.request('initialize', clientID='zephyr-native-test', adapterID='zephyr-gdb',
                                linesStartAt1=True, columnsStartAt1=True, pathFormat='path')
    configuration = launch_configuration(args, work, elf)
    configuration['serverArgs'] = ['-trace', 'enable=gdbstub*,file=' + trace.as_posix()]
    return caps, configuration


def launch_configuration(args, work, elf):
    return dict(request='launch', name='ARM acceptance', type='zephyr-gdb',
                cwd=str(work), executable=str(elf), serverpath=args.qemu, gdbPath=args.gdb,
                servertype='qemu', machine='mps2-an386', cpu='cortex-m4', runToEntryPoint='main')


async def launch(client, args, work, elf, trace):
    caps, configuration = await initialize(client, args, work, elf, trace)
    start = len(client.messages)
    launch_seq = await client.send('launch', **configuration)
    await client.event('initialized', start)
    await client.request('configurationDone')
    await client.response(launch_seq, start)
    stopped = await client.event('stopped', start)
    return stopped['threadId'], caps


async def processes(client, owned):
    children = await asyncio.to_thread(children_of, client.process.pid)
    owned.update(children)
    qemus = [pid for pid, cmd in children.items() if 'qemu-system-arm' in cmd.lower()]
    gdbs = [pid for pid, cmd in children.items() if '--interpreter=mi' in cmd]
    check(len(qemus) == len(gdbs) == 1 and qemus != gdbs, f'Expected one QEMU and one GDB: {children}')
    ports = await asyncio.to_thread(listening_ports, qemus[0])
    check(ports, f'QEMU PID {qemus[0]} did not listen on localhost')
    return set(children), ports


async def frames_at(client, tid, function, line=None):
    body = await client.request('stackTrace', threadId=tid)
    frames = body['stackFrames']
    check(frames and frames[0]['name'] == function, f'Expected {function} at top: {frames}')
    frame = frames[0]
    check(Path(frame['source']['path']).resolve() == FIXTURE, f'Wrong source: {frame}')
    if line is not None:
        check(frame['line'] == line, f'Expected {function} on L{line}: {frame}')
    return frames


async def move(client, tid, operation, function, line=None):
    start = len(client.messages)
    await client.request(operation, threadId=tid)
    await client.event('stopped', start)
    return await frames_at(client, tid, function, line)


async def breakpoint(client, statement):
    line = source_line(statement)
    body = await client.request('setBreakpoints', source={'path': str(FIXTURE)}, breakpoints=[{'line': line}])
    points = body['breakpoints']
    check(len(points) == 1 and points[0].get('verified'), f'Breakpoint rejected at L{line}: {points}')
    return line


def expected_instructions(elf, pc, gcc):
    objdump = subprocess.check_output([gcc, '-print-prog-name=objdump'], text=True).strip()
    result = subprocess.check_output([objdump, '-d', '--start-address=' + hex(pc),
                                      '--stop-address=' + hex(pc+12), str(elf)], text=True)
    rows = re.findall(r'^\s*([0-9a-f]+):\s+(?:[0-9a-f]{4,8}\s+)+(\S+)', result, re.M)
    check(len(rows) >= 2, f'Expected two decoded ARM instructions at {hex(pc)}: {result}')
    return [(int(addr, 16), op) for addr, op in rows[:2]]


async def inspect_target(client, tid, caps, elf, gcc):
    line = await breakpoint(client, 'transform(35);')
    await move(client, tid, 'continue', 'main', line)
    frames = await move(client, tid, 'stepIn', 'transform', source_line('volatile uint32_t result = input + 7;'))
    check(len(frames) >= 2 and frames[1]['name'] == 'main', f'Broken call stack: {frames}')
    frame = (await move(client, tid, 'next', 'transform', source_line('observed = result;')))[0]
    scopes = (await client.request('scopes', frameId=frame['id']))['scopes']
    variables = []
    local_ref = None
    for scope in scopes:
        rows = (await client.request('variables', variablesReference=scope['variablesReference']))['variables']
        variables.extend(rows)
        if any(v['name'] == 'result' for v in rows):
            local_ref = scope['variablesReference']
    check(any(v['name'] == 'result' and v['value'] == '42' for v in variables), f'Missing real local: {variables}')
    registers = [v for v in variables if v['name'].lower() == 'pc']
    check(registers and int(registers[0]['value'].split()[0], 0) == int(frame['instructionPointerReference'], 0),
          f'Wrong PC for {frame}: {registers}')
    address = await client.request('evaluate', expression='&result', frameId=frame['id'], context='watch')
    pointer = re.search(r'0x[0-9a-f]+', address['result'], re.I)[0]
    for value in (43, 42):
        await client.request('setVariable', variablesReference=local_ref, name='result', value=str(value))
        memory = await client.request('readMemory', memoryReference=pointer, count=4)
        check(base64.b64decode(memory['data']) == value.to_bytes(4,'little'), f'Stack write failed: {memory}')
    await move(client, tid, 'stepOut', 'main', source_line('wait_for_gate();'))
    frame = (await frames_at(client, tid, 'main'))[0]
    value = await client.request('evaluate', expression='observed', frameId=frame['id'], context='watch')
    check(value['result'] == '42', f'Wrong global value after step-out: {value}')
    address = await client.request('evaluate', expression='&observed', frameId=frame['id'], context='watch')
    pointer = re.search(r'0x[0-9a-f]+', address['result'], re.I)[0]
    check(caps.get('supportsReadMemoryRequest') and caps.get('supportsDisassembleRequest'), f'Capabilities: {caps}')
    memory = await client.request('readMemory', memoryReference=pointer, count=4)
    check(base64.b64decode(memory['data']) == b'\x2a\x00\x00\x00', f'Wrong target bytes: {memory}')
    code = await client.request('disassemble', memoryReference=frame['instructionPointerReference'], instructionCount=2)
    decoded = [(int(i['address'], 0), i['instruction'].split()[0]) for i in code['instructions']]
    expected = expected_instructions(elf, int(frame['instructionPointerReference'], 0), gcc)
    check(decoded == expected, f'Disassembly mismatch: adapter {decoded}, objdump {expected}')


async def check_restart(client, tid, owned):
    old, old_ports = await processes(client, owned)
    start = len(client.messages)
    await client.request('restart')
    op = await client.event('stopped', start)
    check(op['threadId'] == tid, f'Restart did not select the new core: {op}')
    await frames_at(client, tid, 'main', source_line('observed = 0;'))
    new, ports = await processes(client, owned)
    check(not old.intersection(new), f'Restart retained old GDB/QEMU: {old}, {new}')
    await check_released(old, set(old_ports) - set(ports))
    # The breakpoint in the original session must survive a real debugger restart.
    await move(client, tid, 'continue', 'main', source_line('transform(35);'))
    return ports


async def cancel_launch(args, work, elf):
    async with adapter(work) as (client, _):
        _, configuration = await initialize(client, args, work, elf, work / 'cancel.log')
        start = len(client.messages)
        launch_id = await client.send('launch', **configuration)
        cancel = await client.send('disconnect')
        await client.response(launch_id, start, expect_success=False)
        await client.response(cancel, start)
        await client.event('terminated', start)
        check(not any(m.get('event') == 'initialized' for m in client.messages[start:]),
              'Cancelled launch published a usable session')
        residual = await asyncio.to_thread(children_of, client.process.pid)
        check(not residual, f'Cancelled launch left subprocesses: {residual}')
        print('startup: pending launch cancelled and no children survived', flush=True)


async def check_watchpoint(client, tid, caps):
    check(caps.get('supportsDataBreakpoints') and caps.get('supportsWriteMemoryRequest'),
          'Missing target memory or watchpoint capability')
    frame = (await frames_at(client, tid, 'main'))[0]
    address = await client.request('evaluate', expression='&observed', frameId=frame['id'], context='watch')
    pointer = re.search(r'0x[0-9a-f]+', address['result'], re.I)[0]
    for value in (0x01020304, 0):
        data = base64.b64encode(value.to_bytes(4, 'little')).decode()
        result = await client.request('writeMemory', memoryReference=pointer, data=data)
        check(result['bytesWritten'] == 4, f'Truncated target write: {result}')
        read = await client.request('evaluate', expression='observed', frameId=frame['id'], context='watch')
        check(int(read['result'], 0) == value, f'Wrong target word after writeMemory: {read}')
    info = await client.request('dataBreakpointInfo', name='observed', frameId=frame['id'])
    check(info['dataId'] and 'write' in info.get('accessTypes', ['write']), f'No data address: {info}')
    result = await client.request('setDataBreakpoints', breakpoints=[{'dataId': info['dataId'], 'accessType': 'write'}])
    check(result['breakpoints'][0]['verified'], f'Failed to install a target watchpoint: {result}')
    delayed = await breakpoint(client, 'wait_for_gate();')
    start = len(client.messages)
    await client.request('continue', threadId=tid)
    stopped = await client.event('stopped', start)
    check(stopped['reason'] == 'data breakpoint', f'Expected hardware watchpoint: {stopped}')
    frame = (await frames_at(client, tid, 'transform'))[0]
    read = await client.request('evaluate', expression='observed', frameId=frame['id'], context='watch')
    check(read['result'] == '42', f'Watchpoint did not follow the ARM word write: {read}')
    removed = await client.request('setDataBreakpoints', breakpoints=[])
    check(not removed['breakpoints'], f'Failed to clear watchpoint: {removed}')
    await move(client, tid, 'continue', 'main', delayed)


async def qmp_request(qemu, command):
    qemu.stdin.write(json.dumps({'execute': command, 'id': command}).encode() + b'\n')
    await qemu.stdin.drain()
    async with asyncio.timeout(TIMEOUT):
        while raw := await qemu.stdout.readline():
            reply = json.loads(raw)
            if reply.get('id') == command:
                return reply['return']
    raise AssertionError(f'QEMU exited during {command}')


async def wait_for_core_to_run(qemu):
    # GDB may momentarily halt the core while stepping past its own software breakpoint.
    # Issue Disconnect only once the independent QMP monitor has actually observed execution.
    async with asyncio.timeout(TIMEOUT):
        while not (await qmp_request(qemu, 'query-status'))['running']:
            await asyncio.sleep(0.02)


async def external_attach(args, work, elf):
    qemu = await asyncio.create_subprocess_exec(
        args.qemu, '-M', 'mps2-an386', '-cpu', 'cortex-m4', '-display', 'none', '-monitor', 'none',
        '-serial', 'none', '-qmp', 'stdio', '-chardev', 'socket,id=probe,host=127.0.0.1,port=0,server=on,wait=off',
        '-gdb', 'chardev:probe', '-S', '-kernel', str(elf), cwd=work,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    try:
        await qmp_request(qemu, 'qmp_capabilities')
        devices = await qmp_request(qemu, 'query-chardev')
        endpoint = next(device['filename'] for device in devices if device['label'] == 'probe')
        target = re.search(r'tcp:(127\.0\.0\.1:\d+)', endpoint)[1]
        async with adapter(work) as (client, owned):
            await client.request('initialize', adapterID='zephyr-gdb', linesStartAt1=True)
            start = len(client.messages)
            await client.request('attach', cwd=str(work), executable=str(elf), gdbPath=args.gdb, gdbTarget=target)
            await client.event('initialized', start)
            await client.request('configurationDone')
            tid = (await client.event('stopped', start))['threadId']
            owned.update(await asyncio.to_thread(children_of, client.process.pid))
            check(len(owned) == 1 and qemu.pid not in owned, f'External QEMU became debugger-owned: {owned}')
            await breakpoint(client, 'wait_for_gate();')
            await move(client, tid, 'continue', 'main', source_line('wait_for_gate();'))
            start = len(client.messages)
            await client.request('continue', threadId=tid)
            await client.event('continued', start)
            await wait_for_core_to_run(qemu)
            start = len(client.messages)
            await client.request('disconnect')
            stopped = await client.event('stopped', start)
            check(stopped['reason'] == 'pause', f'External disconnect missed halt: {stopped}')
            await client.event('terminated', start)
            await check_released(owned, [])
            check(not (await qmp_request(qemu, 'query-status'))['running'], 'External target resumed after disconnect')
            print('attach: external emulator survived disconnect, QMP independently confirms CPU halted', flush=True)
    finally:
        if qemu.returncode is None:
            qemu.kill()
        await qemu.wait()


async def run_case(mode, args, work, elf):
    trace = work / (mode + '.log')
    async with adapter(work) as (client, owned):
        tid, caps = await launch(client, args, work, elf, trace)
        await frames_at(client, tid, 'main', source_line('observed = 0;'))
        threads = (await client.request('threads'))['threads']
        check(any(t['id'] == tid for t in threads), f'Missing stopped thread {tid}: {threads}')
        _, ports = await processes(client, owned)
        if mode == 'paused':
            await inspect_target(client, tid, caps, elf, args.gcc)
            ports = await check_restart(client, tid, owned)
        elif mode == 'watchpoint':
            await check_watchpoint(client, tid, caps)
        else:
            line = await breakpoint(client, 'wait_for_gate();')
            await move(client, tid, 'continue', 'main', line)
            running = len(client.messages)
            await client.request('next' if mode == 'stepping' else 'continue', threadId=tid)
            await client.event('continued', running)
            if mode == 'running':
                start = len(client.messages)
                await client.request('pause', threadId=tid)
                stopped = await client.event('stopped', start)
                check(stopped['reason'] == 'pause', f'Unexpected stop: {stopped}')
                stack = await frames_at(client, tid, 'wait_for_gate')
                check(stack[1]['name'] == 'main', f'Wrong stack after interrupt: {stack}')
                running = len(client.messages)
                await client.request('continue', threadId=tid)
                await client.event('continued', running)
        start = len(client.messages)
        request = await client.send('terminate')
        if mode in ('running', 'stepping'):
            stopped = await client.event('stopped', start)
            check(stopped.get('reason') == 'pause', f'Expected target interrupt during stop: {stopped}')
        await client.event('terminated', start)
        await client.response(request, start)
        if mode in ('running', 'stepping'):
            events = [m['event'] for m in client.messages[start:] if 'event' in m]
            check(events.index('stopped') < events.index('terminated'), f'Exited before halt: {events}')
        await check_released(owned, ports)
        log = trace.read_text(encoding='utf-8', errors='replace')
        check('gdbstub_op_continue' in log, 'Simulator never resumed firmware')
        if mode in ('running', 'stepping'):
            tail = log[log.rfind('gdbstub_op_continue'):]
            check(re.search(r'gdbstub_hit_(?:paused|break)', tail), f'Simulator never observed stop: {tail[-1500:]}')
        print(f'{mode}: target verified, GDB/QEMU exited and ports {ports} closed', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--qemu', default='qemu-system-arm')
    parser.add_argument('--gdb', default='arm-zephyr-eabi-gdb')
    parser.add_argument('--gcc', default='arm-zephyr-eabi-gcc')
    parser.add_argument('--workbench', action='store_true',
                        help='Also test VS Code mouse controls; set VSCODE_EXECUTABLE_PATH and PLAYWRIGHT_PATH')
    args = parser.parse_args()
    for name in ('qemu', 'gdb', 'gcc'):
        resolved = shutil.which(getattr(args, name))
        if not resolved:
            parser.error(f'Missing {name}: {getattr(args, name)}')
        setattr(args, name, str(Path(resolved).resolve()))
    with firmware_workspace('gdb-adapter-') as directory:
        elf = directory / 'probe.elf'
        subprocess.run([args.gcc, '-mcpu=cortex-m4', '-mthumb', '-g3', '-O0', '-ffreestanding',
                        '-nostdlib', '-T', str(FIXTURE.with_suffix('.ld')), str(FIXTURE), '-o', str(elf)],
                       cwd=directory, check=True)
        asyncio.run(cancel_launch(args, directory, elf))
        for mode in ('paused', 'running', 'stepping', 'watchpoint'):
            asyncio.run(run_case(mode, args, directory, elf))
        asyncio.run(external_attach(args, directory, elf))
        from gdb_console import check_console
        asyncio.run(check_console(args, directory))
        if args.workbench:
            config = directory / 'debug-config.json'
            config.write_text(json.dumps(launch_configuration(args, directory, elf)), encoding='utf-8')
            subprocess.run(['node', str(Path(__file__).with_name('gdb_workbench.cjs')), str(directory),
                            str(config), str(FIXTURE)], check=True)


if __name__ == '__main__':
    main()
