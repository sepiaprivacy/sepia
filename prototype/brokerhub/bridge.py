"""A read-only local bridge so the hosted dashboard can show progress without the data ever leaving this computer.

It listens on 127.0.0.1 only, answers GETs only, accepts only allowed Origins and loopback Host headers (which stops
DNS rebinding), and sends the Private Network Access header Chrome needs before an https page may call localhost."""

import json
import os
import plistlib
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import people, snapshot

LABEL = 'com.brokerhub.bridge'
LOOPBACK = ('127.0.0.1', 'localhost')


class Handler(BaseHTTPRequestHandler):
    server_version = 'brokerhub'

    def log_message(self, *args):
        pass

    def _origin_ok(self):
        origin = self.headers.get('Origin')
        return origin is None or origin in people.config()['allowed_origins']

    def _host_ok(self):
        host = (self.headers.get('Host') or '').rsplit(':', 1)[0].strip('[]')
        return host in LOOPBACK

    def _cors(self):
        origin = self.headers.get('Origin')
        if origin and self._origin_ok():
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.send_header('Access-Control-Max-Age', '600')

    def _send(self, code, body):
        data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self._cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        if not (self._host_ok() and self._origin_ok()):
            return self._send(403, {'error': 'origin not allowed'})
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, {'error': 'bad host'})
        if not self._origin_ok():
            return self._send(403, {'error': 'origin not allowed', 'hint': 'brokerhub origins add ' + str(self.headers.get('Origin'))})
        parts = [p for p in self.path.split('?', 1)[0].split('/') if p]
        try:
            if parts == ['api', 'health']:
                return self._send(200, {'ok': True, 'at': int(time.time()), 'people': len(people.load())})
            if parts == ['api', 'people']:
                return self._send(200, {'people': [snapshot.summary(snapshot.build(p)) for p in sorted(people.load().values(), key=lambda p: p['name'].lower())]})
            if len(parts) == 3 and parts[:2] == ['api', 'people']:
                return self._send(200, snapshot.build(people.get(parts[2])))
        except people.HubError as problem:
            return self._send(404, {'error': str(problem)})
        except Exception as problem:
            return self._send(500, {'error': 'It failed: ' + str(problem)})
        return self._send(404, {'error': 'not found'})


def serve(port=None):
    port = int(port or people.config()['port'])
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print('brokerhub bridge on http://127.0.0.1:' + str(port) + ' (read-only). Allowed origins: ' + ', '.join(people.config()['allowed_origins']), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


def _plist():
    return Path.home() / 'Library' / 'LaunchAgents' / (LABEL + '.plist')


def install():
    """Keep the bridge running in the background, so the dashboard just works."""
    path, domain = _plist(), 'gui/' + str(os.getuid())
    if path.exists():
        subprocess.run(['launchctl', 'bootout', domain, str(path)], capture_output=True)
    env = {'PATH': '/usr/bin:/bin'}
    if os.environ.get('BROKERHUB_HOME'):
        env['BROKERHUB_HOME'] = os.environ['BROKERHUB_HOME']
    log = str(people.logs_dir() / 'bridge.log')
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('wb') as out:
        plistlib.dump({'Label': LABEL, 'ProgramArguments': [sys.executable, '-m', 'brokerhub', 'serve'], 'RunAtLoad': True, 'KeepAlive': True,
                       'StandardOutPath': log, 'StandardErrorPath': log, 'EnvironmentVariables': env}, out)
    loaded = subprocess.run(['launchctl', 'bootstrap', domain, str(path)], capture_output=True, text=True)
    return {'installed': loaded.returncode == 0, 'plist': str(path), **({'error': loaded.stderr.strip()} if loaded.returncode else {})}


def uninstall():
    path = _plist()
    if path.exists():
        subprocess.run(['launchctl', 'bootout', 'gui/' + str(os.getuid()), str(path)], capture_output=True)
        path.unlink()
    return {'installed': False}
