"""Build the C/C++ UML fixture, check its source diagrams and replay its UART calls."""

import asyncio
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from thread_firmware import ROOT, configure_project, firmware_options, read_serial_until


APP = ROOT / 'tests/fixtures/uml-firmware'
EXPECTED_CALLS = (
    'main -> pipeline_run: raw=21',
    'pipeline_run -> process: raw=21',
    'process -> c_sensor_read: raw=21',
    'c_sensor_read --> process: raw=21 gain=2 value=42',
    'process --> pipeline_run: value=43',
    'pipeline_run --> main: value=43',
)


def observed_calls(lines):
    calls = [line for line in lines if ' -> ' in line or ' --> ' in line]
    if tuple(calls) != EXPECTED_CALLS or lines[-1] != 'main: value=43 PASS':
        raise AssertionError('Unexpected C/C++ run:\n' + '\n'.join(lines))
    return calls


def save_capture(directory, lines, calls):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'firmware-uart.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    diagram = [
        '@startuml', 'title Zephyr C/C++ firmware - mps2/an386', 'hide footbox', 'autonumber',
        'participant "main (C)" as main', 'participant "pipeline_run (C++ / C ABI)" as pipeline_run',
        'participant "calibrated_pipeline::process (C++)" as process',
        'participant "c_sensor_read (C)" as c_sensor_read', *calls, '@enduml',
    ]
    (directory / 'firmware-sequence.puml').write_text('\n'.join(diagram) + '\n', encoding='utf-8')


def main():
    options = firmware_options(__doc__)
    with TemporaryDirectory(prefix='zephyr-uml-') as temporary:
        build = Path(temporary)
        elf = configure_project(APP, build, options, '-DCMAKE_EXPORT_COMPILE_COMMANDS=ON')
        subprocess.run(['cmake', '--build', build], check=True)
        subprocess.run(
            ['node', '--test', 'tests/umlFirmwareIntegration.test.js'], cwd=ROOT, check=True,
            env={**os.environ, 'ZEPHYR_UML_COMPILE_COMMANDS': str(build / 'compile_commands.json')})
        lines = asyncio.run(read_serial_until(options.qemu, elf,
                                              lambda output: output[-1].startswith('main: value='), options.timeout))
    calls = observed_calls(lines)
    if directory := os.environ.get('ZEPHYR_UML_EVIDENCE'):
        save_capture(Path(directory), lines, calls)
    print('\n'.join([*calls, lines[-1]]))


if __name__ == '__main__':
    main()
