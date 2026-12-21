"""The list of people this hub runs removals for. Each person gets a private folder that the upstream tool uses as FDB_HOME."""

import contextlib
import fcntl
import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path


class HubError(Exception):
    """A problem the operator can fix. The message says how."""


def hub_home():
    path = Path(os.environ.get('BROKERHUB_HOME') or Path.home() / '.brokerhub')
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.chmod(0o700)
    return path


def people_dir():
    path = hub_home() / 'people'
    path.mkdir(mode=0o700, exist_ok=True)
    return path


def logs_dir():
    path = hub_home() / 'logs'
    path.mkdir(mode=0o700, exist_ok=True)
    return path


def _write_json(path, data):
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump(data, out, indent=1, ensure_ascii=False)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


@contextlib.contextmanager
def locked():
    """One writer at a time: the MCP server, a scheduled run and the CLI can all touch the roster."""
    with open(hub_home() / '.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


DEFAULT_CONFIG = {
    'dashboard_url': 'http://localhost:5173',
    'port': 47321,
    'allowed_origins': ['http://localhost:5173', 'http://127.0.0.1:5173'],
}


def config():
    path = hub_home() / 'config.json'
    saved = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
    return {**DEFAULT_CONFIG, **saved}


def set_config(**changes):
    with locked():
        path = hub_home() / 'config.json'
        saved = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
        saved.update({k: v for k, v in changes.items() if v is not None})
        _write_json(path, saved)
    return config()


def _roster_file():
    return hub_home() / 'people.json'


def load():
    path = _roster_file()
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding='utf-8')).get('people', {})


def _save(people):
    _write_json(_roster_file(), {'people': people})


def slug(name):
    text = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:40]
    if not text:
        raise HubError('Give a name with at least one letter or number.')
    return text


def get(person_id):
    people = load()
    key = str(person_id or '').strip().lower()
    if key in people:
        return people[key]
    matches = [p for p in people.values() if p['name'].lower() == key]
    if len(matches) == 1:
        return matches[0]
    known = ', '.join(sorted(people)) or 'nobody yet'
    raise HubError('No person called "' + str(person_id) + '". Known: ' + known + '.')


def home_of(person):
    path = people_dir() / person['id']
    path.mkdir(mode=0o700, exist_ok=True)
    path.chmod(0o700)
    return path


def add(name, person_id=None, consent='', source='operator'):
    name = str(name or '').strip()
    if not name:
        raise HubError('A person needs a name.')
    with locked():
        people = load()
        base = slug(person_id or name)
        key, n = base, 2
        while key in people:
            if person_id:
                raise HubError('"' + key + '" is already on the list.')
            key, n = base + '-' + str(n), n + 1
        person = {
            'id': key, 'name': name, 'created_at': int(time.time()), 'source': source,
            'consent': {'note': str(consent or '').strip(), 'at': int(time.time())} if consent else None,
            'schedule': {'cadence': 'off', 'weekday': 1, 'hour': 9, 'minute': 0, 'send': False, 'inbox': False, 'limit': 20},
            'last_run': None,
        }
        people[key] = person
        _save(people)
    home_of(person)
    return person


def update(person_id, **changes):
    with locked():
        people = load()
        person = people.get(person_id)
        if not person:
            raise HubError('No person called "' + str(person_id) + '".')
        for key, value in changes.items():
            if isinstance(value, dict) and isinstance(person.get(key), dict):
                person[key] = {**person[key], **value}
            else:
                person[key] = value
        _save(people)
        return person


def remove(person_id, delete_data=False):
    with locked():
        people = load()
        person = people.pop(person_id, None)
        if not person:
            raise HubError('No person called "' + str(person_id) + '".')
        _save(people)
    folder = people_dir() / person_id
    if delete_data and folder.exists():
        shutil.rmtree(folder)
    return {'removed': person_id, 'data_deleted': bool(delete_data), 'data_folder': None if delete_data else str(folder)}
