"""Run the extension regression suites on the current operating system."""

import argparse
import os
import platform
import shutil
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def verify_windows_desktop(expected):
    if sys.platform != 'win32' or sys.getwindowsversion().product_type != 1:
        raise SystemExit(f'This check requires a Windows {expected} client edition.')
    major, _, build = sys.getwindowsversion().platform_version
    actual = '11' if build >= 22000 else '10'
    if major != 10 or actual != expected:
        raise SystemExit(f'Expected Windows {expected}, detected NT {major} build {build}.')


def enclosing_marker(directory, *names):
    return any((parent / name).exists() for parent in (directory, *directory.parents) for name in names)


def link_directory():
    candidates = [Path(tempfile.gettempdir())]
    if os.name == 'nt' and os.environ.get('LOCALAPPDATA'):
        candidates.append(Path(os.environ['LOCALAPPDATA']) / 'Temp')
    elif os.name == 'posix':
        candidates.extend([Path('/tmp'), Path('/var/tmp')])
    for candidate in candidates:
        root = candidate.resolve()
        if root == root.parent or not root.is_dir() or enclosing_marker(root, '.west', '.git'):
            continue
        try:
            return tempfile.TemporaryDirectory(dir=root, prefix='zephyr-test-link-')
        except OSError:
            continue
    raise SystemExit('Set TMPDIR, TEMP, or TMP to a writable temporary directory outside a west or Git workspace.')


@contextmanager
def fixture_path(directory):
    if not enclosing_marker(directory, '.west'):
        yield directory
        return

    # west searches parents all the way to the filesystem root. Expose the fixture
    # through a directory link outside the enclosing workspace, keeping its data here.
    with link_directory() as alias:
        link = Path(alias) / 'fixtures'
        subprocess.run(['node', '-e', "require('node:fs').symlinkSync(process.argv[1], process.argv[2], 'junction')",
                        str(directory), str(link)], check=True)
        try:
            yield link
        finally:
            if os.name == 'nt':
                link.rmdir()  # Drop the junction, leaving its target for its owner.
            else:
                link.unlink()


def run_suites(directory, fixtures):
    env = os.environ.copy()
    for name in ('TMPDIR', 'TEMP', 'TMP'):
        env[name] = str(fixtures)
    env['GIT_CEILING_DIRECTORIES'] = os.pathsep.join(filter(None, [
        str(directory), str(fixtures), env.get('GIT_CEILING_DIRECTORIES')]))
    env['GIT_CONFIG_GLOBAL'] = str(directory / 'gitconfig')
    env['WEST_CONFIG_GLOBAL'] = str(directory / 'westconfig')
    if fixtures != directory:
        env['ZEPHYR_TEST_WEST_INIT_CWD'] = str(fixtures.parent)
    tests = sorted((ROOT / 'tests').glob('*.test.js'))
    javascript = subprocess.run(['node', '--test', *tests], cwd=ROOT, env=env, check=False)
    subprocess.run([sys.executable, '-B', '-m', 'unittest', 'discover', '-v', '-s', 'tests', '-p', 'test_*.py'],
                   cwd=ROOT, env=env, check=True)
    javascript.check_returncode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--windows-desktop', choices=['10', '11'])
    options = parser.parse_args()
    if options.windows_desktop:
        verify_windows_desktop(options.windows_desktop)
    print(f'{platform.platform()} ({platform.machine()}) · Python {platform.python_version()}', flush=True)
    for tool in ('cmake', 'node'):
        if not shutil.which(tool):
            raise SystemExit(f'{tool} is required on PATH')
        subprocess.run([tool, '--version'], check=True)
    cache = ROOT / '.cache'
    cache.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache, prefix='host-') as directory:
        with fixture_path(Path(directory)) as fixtures:
            run_suites(Path(directory), fixtures)


if __name__ == '__main__':
    main()
