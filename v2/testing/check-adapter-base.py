#!/usr/bin/env python3
"""Offline, synthetic discovery test for the three local use adapters."""
import argparse
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import tempfile
import time

FIXTURE = Path(__file__).resolve().with_name('fixtures') / 'adapter-probe.mjs'


def check(home, binaries, scratch, catalog=None):
    node = Path(shutil.which('node')).resolve(strict=True)
    bwrap = shutil.which('bwrap')
    if not bwrap:
        raise RuntimeError('bubblewrap required; refusing an online or non-isolated fallback')

    with tempfile.TemporaryDirectory(prefix='adapter-base-', dir=scratch) as temp:
        root = Path(temp)
        private_home = root / 'home'
        workspace = root / 'workspace'
        invalid_home = root / 'release-missing'
        for directory in (private_home, workspace, invalid_home):
            directory.mkdir(mode=0o700)
        prefix = [bwrap, '--unshare-net', '--die-with-parent', '--ro-bind', '/', '/',
                  '--dev', '/dev', '--proc', '/proc', '--bind', temp, temp, '--chdir', str(workspace),
                  '--clearenv', '--setenv', 'HOME', str(private_home),
                  '--setenv', 'CODEX_HOME', str(private_home / '.codex'),
                  '--setenv', 'CLAUDE_CONFIG_DIR', str(private_home / '.claude'),
                  '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin',
                  '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'TMPDIR', temp]
        trace = root / 'methods'

        def command(client, *arguments):
            return [*prefix, str(binaries / client), *arguments]

        def run(client, *arguments):
            return subprocess.run(command(client, *arguments), input='', text=True,
                                  capture_output=True, timeout=20)

        def codex_catalog():
            with (root / 'codex-stage.log').open('wb') as err:
                proc = subprocess.Popen(command('codex', 'app-server', '--strict-config'),
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err,
                                        bufsize=0)
                def send(message):
                    proc.stdin.write((json.dumps(message) + '\n').encode())

                def reply(id_):
                    deadline = time.monotonic() + 15
                    while time.monotonic() < deadline:
                        if not select.select([proc.stdout], [], [], max(0, deadline - time.monotonic()))[0]:
                            break
                        row = proc.stdout.readline()
                        if not row:
                            break
                        payload = json.loads(row)
                        if payload.get('id') == id_:
                            return payload['result']
                    raise RuntimeError('Codex app-server did not return the expected result')

                try:
                    send({'method': 'initialize', 'id': 1, 'params': {
                        'clientInfo': {'name': 'cross-cli-step0', 'version': '1.0.0'}}})
                    reply(1)
                    send({'method': 'initialized'})
                    send({'method': 'mcpServerStatus/list', 'id': 2, 'params': {}})
                    return reply(2)['data']
                finally:
                    proc.stdin.close()
                    try:
                        proc.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                    proc.stdout.close()

        def write_config(path, text):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
            path.chmod(0o600)

        if catalog is not None:
            # Fixtures only. External readers are wrapped to observe the MCP
            # tool names each client actually received, never tool payloads.
            fixture_dir, catalog = catalog
            if (fixture_dir.parent != scratch or not fixture_dir.name.startswith('cross-cli-synthetic-')
                    or (fixture_dir / '.cross-cli-synthetic').read_text() != 'fixture only\n'):
                raise RuntimeError('Expected an isolated synthetic backend directory in scratch')
            # Mount after the read-only root, otherwise the root shadows it.
            pos = prefix.index('--chdir')
            prefix[pos:pos] = ['--bind', str(fixture_dir), str(fixture_dir)]
            if not catalog or not all(re.fullmatch(r'[a-z0-9_]+', name) for name in catalog):
                raise RuntimeError('Expected literal synthetic fixture server names')
            servers = {}
            for name, item in catalog.items():
                args = [str(FIXTURE.with_name('trace-mcp.py')), str(trace), name, item['command'], *item['args']]
                servers[name] = {'type': 'stdio', 'command': '/usr/bin/python3', 'args': args}
            write_config(private_home / '.codex/config.toml', '\n'.join(
                f'[mcp_servers.{name}]\ncommand = {json.dumps(item["command"])}\nargs = {json.dumps(item["args"])}'
                for name, item in servers.items()))
            write_config(private_home / '.gemini/config/mcp_config.json', json.dumps({'mcpServers': servers}))
            for name, item in servers.items():
                if run('claude', 'mcp', 'add-json', '--scope', 'user', name, json.dumps(item)).returncode:
                    raise RuntimeError(f'Could not register isolated fixture {name}')

            expected = {name: set(item['tools']) for name, item in catalog.items()}
            for client in ('codex', 'claude', 'agy'):
                trace.unlink(missing_ok=True)
                if client == 'codex':
                    reported = {row['name']: set(row['tools']) for row in codex_catalog()}
                    if reported != expected:
                        raise RuntimeError('Unexpected Codex tool catalog')
                elif client == 'claude':
                    result = run(client, 'mcp', 'list')
                    rows = [row for row in result.stdout.splitlines() if re.match(r'^\S+:\s', row)]
                    if result.returncode or set(row.split(':', 1)[0] for row in rows) != set(expected) or not all(
                            '✔ Connected' in row for row in rows):
                        raise RuntimeError('Unexpected Claude MCP health status')
                else:
                    result = run(client, 'mcp', 'list')
                    names = {row.split()[0] for row in result.stdout.splitlines() if row.strip()}
                    if result.returncode or names != {'NAME', *expected}:
                        raise RuntimeError('Unexpected agy MCP registration')
                    result = run(client, '--sandbox', '--print', '/mcp',
                                 '--output-format', 'stream-json', '--print-timeout', '8s')
                    events = [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{')]
                    outcome = next((row.get('result', {}) for row in events if row.get('event') == 'result'), {})
                    if outcome.get('num_turns') != 0 or outcome.get('usage', {}).get('total_tokens') != 0:
                        raise RuntimeError('agy dry discovery did not end before a model turn')
                seen = {}
                for row in trace.read_text().splitlines():
                    observed = json.loads(row)
                    name, tools = observed['name'], set(observed['tools'])
                    if name in seen and seen[name] != tools:
                        raise RuntimeError(f'{client}: inconsistent fixture catalog')
                    seen[name] = tools
                if seen != expected:
                    raise RuntimeError(f'{client}: unexpected effective fixture catalog')
                print(f'{client}: discovered {sum(map(len, seen.values()))} approved tools in {len(seen)} MCP servers', flush=True)
            return

        for ready, installation in ((True, home), (False, invalid_home)):
            args = [str(FIXTURE), str(installation), str(trace)]
            server = {'type': 'stdio', 'command': str(node), 'args': args}
            write_config(private_home / '.codex/config.toml',
                         f'[mcp_servers.step0]\ncommand = {json.dumps(str(node))}\nargs = {json.dumps(args)}\n')
            write_config(private_home / '.gemini/config/mcp_config.json',
                         json.dumps({'mcpServers': {'step0': server}}))
            if not ready:
                removed = run('claude', 'mcp', 'remove', '--scope', 'user', 'step0')
                if removed.returncode:
                    raise RuntimeError('Could not reset the isolated Claude fixture')
            registered = run('claude', 'mcp', 'add-json', '--scope', 'user', 'step0', json.dumps(server))
            if registered.returncode:
                raise RuntimeError('Could not register the isolated Claude fixture')

            for client in ('codex', 'claude', 'agy'):
                trace.unlink(missing_ok=True)
                if client == 'codex':
                    rows = codex_catalog()
                    if any(row['name'] != 'step0' for row in rows):
                        raise RuntimeError('Unexpected Codex MCP server')
                    advertised = {tool for row in rows for tool in row['tools']}
                    if advertised != ({'step0_status'} if ready else set()):
                        raise RuntimeError('Unexpected Codex tool catalog')
                elif client == 'claude':
                    result = run(client, 'mcp', 'list')
                    rows = [row for row in result.stdout.splitlines() if re.match(r'^\S+:\s', row)]
                    if not rows or any(not row.startswith('step0:') for row in rows) or (
                            any('✔ Connected' in row for row in rows) != ready):
                        raise RuntimeError('Unexpected Claude MCP health status')
                else:
                    result = run(client, 'mcp', 'list')
                    names = [row.split()[0] for row in result.stdout.splitlines() if row.strip()]
                    if result.returncode or names != ['NAME', 'step0']:
                        raise RuntimeError('Unexpected agy MCP registration')
                    # /mcp starts local discovery but is deliberately unsupported in print
                    # mode. Check the wire rather than treating its exit code as success.
                    result = run(client, '--sandbox', '--print', '/mcp',
                                 '--output-format', 'stream-json', '--print-timeout', '8s')
                    events = []
                    for line in result.stdout.splitlines():
                        try:
                            events.append(json.loads(line))
                        except ValueError:
                            continue
                    outcome = next((row.get('result', {}) for row in events if row.get('event') == 'result'), {})
                    if outcome.get('num_turns') != 0 or outcome.get('usage', {}).get('total_tokens') != 0:
                        raise RuntimeError('agy dry discovery did not end before a model turn')
                methods = trace.read_text().splitlines() if trace.exists() else []
                if ready:
                    if not {'initialize', 'tools/list'} <= set(methods) or 'refused-release' in methods:
                        raise RuntimeError(f'{client}: no successful native tool discovery')
                elif not methods or set(methods) != {'refused-release'}:
                    raise RuntimeError(f'{client}: missing release was not refused before initialization')
                print(f"{client}: {'initialize + tools/list' if ready else 'refused before MCP initialize'}", flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--installation-home', type=Path, default=Path.home())
    parser.add_argument('--bin-dir', type=Path, default=Path.home() / '.local/bin')
    parser.add_argument('--scratch', type=Path, required=True)
    parser.add_argument('--synthetic-catalog', type=Path, help='Test-only manifest, never use with live stores')
    opts = parser.parse_args()
    fixture = ((opts.synthetic_catalog.resolve(strict=True).parent,
                json.loads(opts.synthetic_catalog.read_text())) if opts.synthetic_catalog else None)
    check(opts.installation_home, opts.bin_dir, opts.scratch.resolve(strict=True), fixture)
