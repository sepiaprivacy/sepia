"""A schedule per person, as a macOS LaunchAgent that runs `brokerhub run <id>`."""

import datetime as dt
import os
import plistlib
import subprocess
import sys
import time
from pathlib import Path

from . import people

CADENCES = ('off', 'daily', 'weekly')
WEEKDAYS = ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday')
PREFIX = 'com.brokerhub.run.'


def _plist(person_id):
    return Path.home() / 'Library' / 'LaunchAgents' / (PREFIX + person_id + '.plist')


def installed(person_id):
    return _plist(person_id).exists()


def next_run(sched, now=None):
    if not sched or sched.get('cadence', 'off') == 'off':
        return None
    current = dt.datetime.fromtimestamp(now or time.time())
    at = current.replace(hour=int(sched.get('hour', 9)), minute=int(sched.get('minute', 0)), second=0, microsecond=0)
    if sched['cadence'] == 'daily':
        if at <= current:
            at += dt.timedelta(days=1)
    else:
        # launchd counts Sunday as 0; Python's weekday() counts Monday as 0.
        wanted = int(sched.get('weekday', 1)) % 7
        days = (wanted - (current.weekday() + 1) % 7) % 7
        at += dt.timedelta(days=days)
        if at <= current:
            at += dt.timedelta(days=7)
    return int(at.timestamp())


def _launchctl(*args):
    return subprocess.run(['launchctl', *args], capture_output=True, text=True)


def apply(person):
    """Write or remove the LaunchAgent so it matches the person's saved schedule."""
    sched, path = person['schedule'], _plist(person['id'])
    domain = 'gui/' + str(os.getuid())
    if path.exists():
        _launchctl('bootout', domain, str(path))
        path.unlink()
    if sched.get('cadence', 'off') == 'off':
        return {'installed': False}
    if sys.platform != 'darwin':
        return {'installed': False, 'note': 'Automatic schedules are macOS-only for now. Run "brokerhub run ' + person['id'] + '" from cron.'}
    interval = {'Hour': int(sched.get('hour', 9)), 'Minute': int(sched.get('minute', 0))}
    if sched['cadence'] == 'weekly':
        interval['Weekday'] = int(sched.get('weekday', 1)) % 7
    log = str(people.logs_dir() / (person['id'] + '.log'))
    env = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin'}
    if os.environ.get('BROKERHUB_HOME'):
        env['BROKERHUB_HOME'] = os.environ['BROKERHUB_HOME']
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('wb') as out:
        plistlib.dump({'Label': PREFIX + person['id'], 'ProgramArguments': [sys.executable, '-m', 'brokerhub', 'run', person['id']],
                       'StartCalendarInterval': interval, 'StandardOutPath': log, 'StandardErrorPath': log,
                       'EnvironmentVariables': env, 'ProcessType': 'Background'}, out)
    loaded = _launchctl('bootstrap', domain, str(path))
    return {'installed': loaded.returncode == 0, 'plist': str(path), 'log': log, **({'error': loaded.stderr.strip()} if loaded.returncode else {})}


def describe(sched):
    if not sched or sched.get('cadence', 'off') == 'off':
        return 'off'
    when = '%02d:%02d' % (int(sched.get('hour', 9)), int(sched.get('minute', 0)))
    day = 'every day' if sched['cadence'] == 'daily' else 'every ' + WEEKDAYS[int(sched.get('weekday', 1)) % 7].capitalize()
    extras = [x for x, on in (('reads replies', sched.get('inbox')), ('sends letters', sched.get('send'))) if on]
    return day + ' at ' + when + (' (' + ', '.join(extras) + ')' if extras else ' (writes letters only)')
