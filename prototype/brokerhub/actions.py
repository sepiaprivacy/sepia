"""Everything the hub does, shared by the command line and the MCP server."""

import base64
import gzip
import json
import time

from . import keychain, people, schedule, snapshot, upstream

INVITE_PREFIX = 'bh1.'
PROFILE_FIELDS = ('name', 'email', 'email2', 'reply_only', 'city', 'region', 'country', 'place')


def _b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def _unb64(text):
    text = text.strip()
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def roster():
    out = []
    for person in sorted(people.load().values(), key=lambda p: p['name'].lower()):
        snap = snapshot.build(person)
        out.append({'id': person['id'], 'name': snap['person']['name'], 'set_up': snap['person']['set_up'],
                    'mailbox_ready': snap['person']['mailbox_ready'], 'schedule': schedule.describe(person['schedule']),
                    'totals': snap['totals'], 'needs_you': len(snap['needs_you'])})
    return out


def add_person(name, person_id=None, consent=''):
    person = people.add(name, person_id, consent)
    return {'added': person['id'], 'folder': str(people.home_of(person)),
            'next': 'Call fdb_setup with person "' + person['id'] + '" using details the person gave you. Never guess them.'}


def decode_invite(code):
    code = str(code or '').strip()
    if not code.startswith(INVITE_PREFIX):
        raise people.HubError('That is not a brokerhub invite code. It should start with ' + INVITE_PREFIX)
    try:
        data = json.loads(_unb64(code[len(INVITE_PREFIX):]))
    except ValueError:
        raise people.HubError('The invite code is damaged. Ask the person to copy it again.')
    if not isinstance(data, dict) or not data.get('name') or not data.get('email') or not data.get('place'):
        raise people.HubError('The invite is missing a name, email or jurisdiction.')
    return data


def import_invite(code):
    from fuck_data_brokers import laws
    data = decode_invite(code)
    if data['place'] not in laws.PLACES:
        raise people.HubError('Unknown jurisdiction "' + str(data['place']) + '".')
    consent = data.get('consent') or {}
    person = people.add(data['name'], None, 'Self sign-up ' + time.strftime('%Y-%m-%d', time.localtime(consent.get('at') or time.time())) + ': ' + str(consent.get('text', '')), source='invite')
    fields = {k: str(data[k]) for k in PROFILE_FIELDS if data.get(k) not in (None, '', False)}
    if data.get('reply_only'):
        fields['reply_only'] = 'yes'
    ok, text = upstream.call(person, 'fdb_setup', fields)
    return {'added': person['id'], 'setup_ok': ok, 'setup': text}


def set_schedule(person_id, cadence=None, weekday=None, hour=None, minute=None, send=None, inbox=None, limit=None):
    person = people.get(person_id)
    changes = {}
    if cadence is not None:
        if cadence not in schedule.CADENCES:
            raise people.HubError('cadence is one of: ' + ', '.join(schedule.CADENCES))
        changes['cadence'] = cadence
    if weekday is not None:
        day = str(weekday).strip().lower()
        changes['weekday'] = schedule.WEEKDAYS.index(day) if day in schedule.WEEKDAYS else int(day) % 7
    for key, value, low, high in (('hour', hour, 0, 23), ('minute', minute, 0, 59), ('limit', limit, 1, 500)):
        if value is not None:
            number = int(value)
            if not low <= number <= high:
                raise people.HubError(key + ' must be from ' + str(low) + ' to ' + str(high))
            changes[key] = number
    for key, value in (('send', send), ('inbox', inbox)):
        if value is not None:
            changes[key] = value if isinstance(value, bool) else str(value).strip().lower() in ('yes', 'true', '1', 'on')
    person = people.update(person['id'], schedule=changes)
    result = schedule.apply(person)
    notes = []
    if (person['schedule']['send'] or person['schedule']['inbox']) and not keychain.has_password(person['id']):
        notes.append('No mailbox password saved for ' + person['id'] + ': runs will only write letters. In a terminal run: brokerhub mail ' + person['id'])
    return {'person': person['id'], 'schedule': schedule.describe(person['schedule']), 'next_run': schedule.next_run(person['schedule']), **result, 'notes': notes}


def run_now(person_id):
    person = people.get(person_id)
    sched = person['schedule']
    mailbox = keychain.has_password(person['id'])
    argv = ['auto', '--limit', str(sched.get('limit', 20))]
    if sched.get('inbox') and mailbox:
        argv.append('--inbox')
    if sched.get('send') and mailbox:
        argv.append('--send')
    started = time.time()
    if not (people.home_of(person) / 'state.json').exists():
        result = None
        record = {'at': int(started), 'ok': False, 'code': None, 'argv': argv, 'seconds': 0, 'output': 'Not set up yet: call fdb_setup for this person first.'}
    else:
        result = upstream.cli(person, argv)
        output = (result.stdout + ('\n' + result.stderr if result.stderr.strip() else '')).strip()
        record = {'at': int(started), 'ok': result.returncode == 0, 'code': result.returncode, 'argv': argv,
                  'seconds': round(time.time() - started, 1), 'output': output[-6000:]}
    people.update(person['id'], last_run=record)
    return record


def share_link(person_id):
    """A dashboard link that carries the person's progress in the #fragment. Browsers never send the fragment to the
    server, so the hosted dashboard never sees it, but anyone holding the link can read it."""
    person = people.get(person_id)
    snap = snapshot.build(person)
    for request in snap['requests']:
        request.pop('subject', None)
    blob = _b64(gzip.compress(json.dumps(snap, separators=(',', ':'), ensure_ascii=False).encode('utf-8'), 9))
    base = people.config()['dashboard_url'].rstrip('/')
    return {'url': base + '/#/s/' + blob, 'characters': len(blob),
            'note': 'Anyone with this link can see this progress. Send it only to ' + snap['person']['name'] + '. It is a snapshot; make a new one to update it.'}


def dashboard_url(person_id=None):
    base = people.config()['dashboard_url'].rstrip('/')
    return base + ('/#/p/' + people.get(person_id)['id'] if person_id else '/#/')
