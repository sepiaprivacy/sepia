"""What the dashboard shows for one person, built read-only from their state.json. Letter bodies stay out: the
dashboard needs where things stand, not the letters themselves."""

import json
import time
from urllib.parse import urlparse

from . import keychain, people, schedule

VERSION = 1

# Where each upstream request state sits on the dashboard.
GROUPS = {
    'done': 'removed', 'no_record': 'removed', 'suppressed': 'removed',
    'sent': 'waiting', 'acknowledged': 'waiting', 'answered': 'waiting',
    'draft': 'queued',
    'form': 'needs_you', 'form_blocked': 'needs_you', 'id_wall': 'needs_you', 'form_followup': 'queued',
    'refused': 'stuck', 'bounced': 'stuck',
}

HINTS = {
    'form': ('Fill in their web form', 'Open the broker form for {ref} in the browser and fill it with me. I will do the CAPTCHA and submit.'),
    'form_blocked': ('Form failed with no email to follow up', 'Look at {ref} and tell me another way to reach this broker.'),
    'id_wall': ('Their form demands ID', 'Carry on {ref} in writing without sending ID.'),
    'refused': ('Refused twice: ready for a complaint', 'Show me where to complain about {ref}.'),
    'unsent_first': ('First letters waiting for your OK', 'Show me the letters waiting to send and send them after I agree.'),
    'answer': ('An answer is written and waiting to send', 'Send the answer written for {ref}.'),
}


def _site(broker):
    for key in ('website', 'rights_url', 'privacy_url', 'url'):
        value = broker.get(key)
        if value:
            host = urlparse(value if '//' in value else 'https://' + value).hostname
            if host:
                return host.removeprefix('www.')
    email = broker.get('email') or ''
    return email.split('@', 1)[1] if '@' in email else ''


def _log(request):
    entries = []
    for line in request.get('log') or []:
        day, _, text = str(line).partition('  ')
        entries.append({'date': day.strip(), 'text': text.strip() or day.strip()})
    return entries


def _read_state(person):
    path = people.home_of(person) / 'state.json'
    if not path.exists():
        return {'profile': None, 'brokers': {}, 'requests': {}}
    return json.loads(path.read_text(encoding='utf-8'))


def build(person, now=None):
    from fuck_data_brokers import tracker

    now = now or time.time()
    state = _read_state(person)
    state.setdefault('brokers', {})
    state.setdefault('requests', {})
    words = tracker.request_states(state)
    answers_waiting = {item['ref'] for item in state.get('mail', []) if item.get('label', '').startswith('answer-')}
    first_letters_held = tracker.needs_letters_warning(state)

    requests, needs = [], []
    for request in state['requests'].values():
        broker = state['brokers'].get(request['broker'], {})
        key = request['state']
        group = 'off' if broker.get('left_out') and key not in ('done', 'no_record', 'suppressed', 'bounced') else GROUPS.get(key, 'waiting')
        if key == 'draft' and request.get('via') == 'form':
            group = 'needs_you'
        if request['ref'] in answers_waiting:
            group = 'queued'
        due = request.get('due_at') or 0
        overdue = group == 'waiting' and bool(due) and now > due
        item = {
            'ref': request['ref'], 'broker': broker.get('name', request['broker']), 'site': _site(broker),
            'state': key, 'label': words.get(request['ref'], key), 'group': group, 'law': request.get('law', ''),
            'sent_at': request.get('sent_at') or 0, 'due_at': due, 'reminded_at': request.get('reminded') or 0,
            'overdue': overdue, 'via': request.get('via', 'email'), 'subject': request.get('subject', ''), 'log': _log(request),
        }
        requests.append(item)
        kind = 'form' if group == 'needs_you' and key == 'draft' else key
        if group == 'needs_you' or key == 'refused':
            title, prompt = HINTS.get(kind, HINTS['form'])
            needs.append({'ref': item['ref'], 'broker': item['broker'], 'kind': kind, 'title': title, 'prompt': prompt.format(ref=item['ref'])})
        elif request['ref'] in answers_waiting and not person['schedule'].get('send'):
            title, prompt = HINTS['answer']
            needs.append({'ref': item['ref'], 'broker': item['broker'], 'kind': 'answer', 'title': title, 'prompt': prompt.format(ref=item['ref'])})

    unsent_first = [r for r in requests if r['state'] == 'draft' and r['group'] == 'queued' and not r['sent_at']]
    if unsent_first and (first_letters_held or not person['schedule'].get('send')):
        title, prompt = HINTS['unsent_first']
        needs.insert(0, {'ref': None, 'broker': str(len(unsent_first)) + ' letters', 'kind': 'unsent_first', 'title': title, 'prompt': prompt})

    count = lambda g: sum(1 for r in requests if r['group'] == g)
    profile = state.get('profile') or {}
    totals = {
        'brokers_known': sum(1 for b in state['brokers'].values() if not b.get('left_out')),
        'requests': len(requests), 'removed': count('removed'), 'waiting': count('waiting'), 'queued': count('queued'),
        'needs_you': count('needs_you'), 'stuck': count('stuck'), 'off': count('off'),
        'overdue': sum(1 for r in requests if r['overdue']),
        'sent': sum(1 for r in requests if r['sent_at']),
        'confirmed_deleted': sum(1 for r in requests if r['state'] == 'done'),
        'no_record': sum(1 for r in requests if r['state'] == 'no_record'),
        'opted_out': sum(1 for r in requests if r['state'] == 'suppressed'),
    }
    requests.sort(key=lambda r: (r['group'] != 'needs_you', not r['overdue'], -(r['sent_at'] or 0), r['broker'].lower()))
    sched = person.get('schedule') or {}
    return {
        'v': VERSION, 'generated_at': int(now),
        'person': {
            'id': person['id'], 'name': profile.get('name') or person['name'], 'place': profile.get('place', ''),
            'city': profile.get('city', ''), 'region': profile.get('region', ''), 'country': profile.get('country', ''),
            'email': profile.get('email', ''), 'set_up': bool(profile), 'source': person.get('source', 'operator'),
            'mailbox_ready': keychain.has_password(person['id']),
        },
        'schedule': {**sched, 'next_run': schedule.next_run(sched, now), 'installed': schedule.installed(person['id'])},
        'last_run': person.get('last_run'),
        'first_letters_held': first_letters_held,
        'totals': totals, 'needs_you': needs, 'requests': requests,
    }


def summary(snap):
    """The roster row: enough to draw one card per person."""
    return {k: snap[k] for k in ('v', 'generated_at', 'person', 'schedule', 'last_run', 'totals')} | {'needs_you_count': len(snap['needs_you'])}
