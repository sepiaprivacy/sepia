"""Run the upstream fuck_data_brokers tool for one person: their folder as FDB_HOME, their mailbox password from the Keychain."""

import json
import os
import subprocess
import sys

from . import keychain, people


def env_for(person):
    env = {k: v for k, v in os.environ.items() if not k.startswith('FDB_')}
    env['FDB_HOME'] = str(people.home_of(person))
    password = keychain.get_password(person['id'])
    if password:
        env['FDB_SMTP_PASS'] = password
    return env


def tools():
    """The upstream MCP tool list, as (name, description, fields, required)."""
    from fuck_data_brokers import mcp_server
    return mcp_server.TOOLS


def call(person, name, arguments):
    """One upstream MCP tool call in a fresh process for this person. Returns (ok, text)."""
    messages = [
        {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'brokerhub', 'version': '0.1'}}},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': name, 'arguments': arguments or {}}},
    ]
    result = subprocess.run([sys.executable, '-m', 'fuck_data_brokers', 'mcp'], input=''.join(json.dumps(m) + '\n' for m in messages),
                            capture_output=True, text=True, env=env_for(person), timeout=900)
    for line in result.stdout.splitlines():
        try:
            reply = json.loads(line)
        except ValueError:
            continue
        if isinstance(reply, dict) and reply.get('id') == 2:
            if 'error' in reply:
                return False, reply['error'].get('message', 'It failed.')
            content = reply['result'].get('content') or [{}]
            return not reply['result'].get('isError'), content[0].get('text', '')
    return False, 'The tool gave no answer. ' + (result.stderr.strip()[-2000:] or '')


def cli(person, argv, timeout=1800):
    """The upstream command line for this person, e.g. ['auto', '--inbox']."""
    return subprocess.run([sys.executable, '-m', 'fuck_data_brokers', *argv], capture_output=True, text=True,
                          env=env_for(person), timeout=timeout, stdin=subprocess.DEVNULL)


def cli_interactive(person, argv):
    """For setup steps that ask questions in the terminal."""
    return subprocess.run([sys.executable, '-m', 'fuck_data_brokers', *argv], env=env_for(person)).returncode
