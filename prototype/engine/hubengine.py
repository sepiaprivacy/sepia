"""The Broker Hub engine. It runs in the person's own browser tab (Pyodide) on top of the unchanged upstream
fuck_data_brokers tool, and answers the tools their agent calls through the website's MCP relay.

Each workspace is one person, with its own folder as FDB_HOME. The agent does the outside work with its own tools
(sends email, reads the inbox, fills forms in its browser); this engine decides what to do, writes every letter and
keeps the record. Every call is written to an activity log the dashboard shows."""

import email
import json
import os
import time
from email import policy

if not hasattr(os, 'geteuid'):  # Pyodide has no user ids; upstream checks that its folder belongs to "us"
    os.geteuid = lambda: os.stat('/').st_uid

ROOT = os.environ.get('BROKERHUB_DATA', '/data')
DAY = 86400

PLAYBOOK = """You are helping one person get their personal data deleted by data brokers, through Broker Hub.
Broker Hub keeps the record and writes every letter. You do the outside work with your own tools.

How to work:
1. Call next_steps. It always says what to do now, in order. Come back to it after each batch.
2. Setup: if the person is not set up, ask them for their full legal name, the email address YOU will send from
   (brokers reply there, so it must be a mailbox you can read), and where they live. Offer the optional fields.
   Never guess. Then call setup.
3. Before the first letters go out, tell the person that some companies may not hold them yet and the letter
   gives those companies their name and email. Only after they agree, call confirm_first_letters.
4. Sending: call letters_to_send, send each one EXACTLY as given (to, subject, body, plain text) from the person's
   mailbox with your email tool, then call mark_sent with the mark_as values of the ones that actually went.
   Never change the subject: the [req-...] reference in it is how replies are matched.
5. Replies: search the person's mailbox for the references and domains next_steps lists. Give each broker reply
   (subject + text) to read_reply. If it writes an answer, it shows up in letters_to_send.
6. Forms: some brokers only take a web form. forms lists them with the values to enter. If you have a browser,
   fill only those values while the person watches; the person does any CAPTCHA and presses submit. Then mark_sent.
   If a form demands an ID document, never upload one: call form_demands_id.
7. Never send an identity document, never click links in broker replies, never invent details, and never send
   anything the person has not agreed to. Ask when unsure.
8. Come back every few days (a scheduled task works well): call next_steps, send what is due, read new replies.
The person watches everything you do on their Broker Hub page."""

# (name, description, fields, required). Fields are all strings, as upstream expects.
TOOLS = [
    ('start_here', 'Read this first. How to do this job well, plus where things stand and what to do now.', {}, []),
    ('next_steps', 'What to do now, in order: setup, sending, replies to look for, forms, follow-ups. Call it at the start of every session and after each batch.', {}, []),
    ('setup', 'Save who the person is. Ask them; never guess. email must be the mailbox you send from and can read. place is one of the jurisdictions listed in next_steps.',
     {'name': 'Full legal name', 'email': 'The mailbox you will send from; brokers reply here', 'email2': 'Optional other emails brokers may know, comma separated',
      'city': 'Optional', 'region': 'Optional state, province or county', 'country': 'Optional', 'place': 'Legal jurisdiction id'}, ['name', 'email', 'place']),
    ('confirm_first_letters', 'Call only after the person agreed that some companies may not hold them yet and that the letter gives them their name and email.', {}, []),
    ('write_letters', 'Write the next deletion letters (nothing is sent). Usually next_steps tells you when.', {'limit': 'How many (default 20)', 'match': 'Only brokers whose name contains this'}, []),
    ('letters_to_send', 'The emails to send now, follow-ups first. Send each exactly as given from the person\'s mailbox, then call mark_sent with their mark_as values.', {'limit': 'How many first letters (default 20); follow-ups always included'}, []),
    ('mark_sent', 'Record emails you sent or forms the person submitted. Only call it for ones that actually went.', {'refs': 'Comma-separated mark_as values from letters_to_send or forms'}, ['refs']),
    ('read_reply', 'Give it a broker\'s reply (subject and text). It works out what they mean and writes any answer needed. Never click links in replies.',
     {'text': 'The reply, including its subject line', 'ref': 'Request reference (req-...) if the subject does not contain it'}, ['text']),
    ('forms', 'Brokers that need their web form filled in, with the page and the exact values to enter. Never upload ID. The person does CAPTCHAs and submits.', {'limit': 'How many (default 10)'}, []),
    ('form_demands_id', 'A broker\'s form will not go through without an ID document. Never upload one; this carries the request on in writing.', {'ref': 'Request reference'}, ['ref']),
    ('form_problem', 'A form or verification link failed, or it demands details the person will not give. Drafts a follow-up email.', {'ref': 'Request reference', 'reason': 'broken, details or retry'}, ['ref', 'reason']),
    ('chase', 'Write reminders for brokers past their legal deadline and list where to complain about ones that refused.', {}, []),
    ('status', 'Where things stand, in numbers.', {}, []),
    ('find_brokers', 'Search the broker list by name.', {'text': 'Part of a broker name'}, []),
    ('skip_brokers', 'Never write to brokers whose name contains this text (the person decides). undo "yes" puts them back.', {'text': 'Part of a broker name, or a request reference', 'undo': '"yes" to undo'}, ['text']),
    ('add_broker', 'Add a broker by hand, using only a privacy email published on its own site.', {'name': 'Broker name', 'email': 'Privacy email', 'website': 'Website'}, ['name', 'email']),
    ('teach', 'When read_reply says "unclear" and you can tell what the reply means, teach it a few words from the reply. Ask the person first.', {'kind': 'What the reply means', 'phrase': '2 to 12 words copied from the reply'}, ['kind', 'phrase']),
    ('more_steps', 'Free extra privacy steps for where the person lives (do-not-call, credit freezes, ad ID opt-outs). Give them the links.', {}, []),
    ('platforms', 'Big platforms (social, shops, big tech) and their own privacy pages. Written to only if the person names one.', {'text': 'Part of a company name', 'on': '"no" to stop letters to platforms, "yes" to allow them when named'}, []),
    ('phone_company', 'The person\'s phone carrier (US/Canada): list carriers, or given the one they use, write its letter.', {'text': 'The carrier they named', 'phone': 'Optional number', 'drop': '"yes" if it is not theirs'}, []),
    ('business_contacts', 'Companies that sell people\'s work contact details. Off unless the person turns it on.', {'on': '"yes" or "no"'}, []),
]

UPSTREAM = {
    'setup': 'fdb_setup', 'write_letters': 'fdb_write_letters', 'mark_sent': 'fdb_mark_sent', 'read_reply': 'fdb_read_reply', 'forms': 'fdb_forms',
    'form_demands_id': 'fdb_form_demands_id', 'form_problem': 'fdb_form_problem', 'chase': 'fdb_chase', 'status': 'fdb_status',
    'find_brokers': 'fdb_find_brokers', 'skip_brokers': 'fdb_skip_brokers', 'add_broker': 'fdb_add_broker', 'teach': 'fdb_teach',
    'more_steps': 'fdb_more', 'platforms': 'fdb_apps', 'phone_company': 'fdb_telecom', 'business_contacts': 'fdb_business',
}


class EngineError(Exception):
    pass


def tools_json():
    return json.dumps([{'name': n, 'description': d, 'inputSchema': {'type': 'object', 'properties': {k: {'type': 'string', 'description': v} for k, v in f.items()}, 'required': r}}
                       for n, d, f, r in TOOLS])


# ---- workspace plumbing ----

def _use(ws):
    if not ws or '/' in ws or ws.startswith('.'):
        raise EngineError('Bad workspace id')
    home = os.path.join(ROOT, ws)
    os.makedirs(home, mode=0o700, exist_ok=True)
    os.chmod(home, 0o700)
    os.environ['FDB_HOME'] = home
    return home


def _state():
    from fuck_data_brokers import storage
    return storage.load()


def _activity_file(home):
    return os.path.join(home, 'activity.json')


def _activity(home):
    try:
        with open(_activity_file(home), encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def _log(home, entry):
    items = _activity(home)
    items.append(entry)
    with open(_activity_file(home), 'w', encoding='utf-8') as f:
        json.dump(items[-500:], f, ensure_ascii=False)


# ---- tools that are ours ----

def _letters_to_send(state, limit):
    from fuck_data_brokers import person, tracker
    profile = person.need_profile(state)
    held = tracker.needs_letters_warning(state)
    items = tracker.send_queue(state, limit, first_letters=not held)
    out = []
    for item in items:
        broker = state['brokers'][state['requests'][item['ref']]['broker']]
        out.append({'mark_as': item['ref'] if item['label'] == 'request' else item['ref'] + ':' + item['label'],
                    'kind': 'first letter' if item['label'] == 'request' else item['label'].replace('-', ' ').replace('_', ' '),
                    'broker': item['broker'], 'from': person.for_broker(profile, broker)['email'], 'to': item['to'], 'subject': item['subject'], 'body': item['body']})
    result = {'send_these': out, 'how': 'Send each as plain text exactly as given, from the "from" mailbox. Then call mark_sent with the mark_as values that went.'}
    if held and any(i['label'] == 'request' for i in tracker.send_queue(state, limit, first_letters=True)):
        result['first_letters_held'] = ('First letters are held until the person agrees: tell them some companies may not hold them yet and the letter '
                                        'gives those companies their name and email. If they agree, call confirm_first_letters, then letters_to_send again.')
    return result


def _next_steps(state):
    from fuck_data_brokers import laws, records, tracker
    profile = state.get('profile')
    if not profile:
        return {'steps': [{'do': 'setup', 'why': 'The person is not set up yet. Ask for their full legal name, the mailbox you will send from, and where they live.'}],
                'jurisdictions': {k: v[0] for k, v in laws.PLACES.items()}}
    steps = []
    if not state.get('brokers'):
        steps.append({'do': 'write_letters', 'why': 'No letters yet. This loads the broker list and writes the first 20.'})
    queue = records.unsent(state)
    if queue:
        held = tracker.needs_letters_warning(state) and any(i['label'] == 'request' for i in queue)
        steps.append({'do': 'confirm_first_letters' if held else 'letters_to_send',
                      'why': (str(len(queue)) + ' emails are ready to send.') + (' Ask the person first (see playbook step 3).' if held else '')})
    waiting = [r for r in state['requests'].values() if r['state'] in ('sent', 'acknowledged', 'answered')]
    if waiting:
        domains = sorted({state['brokers'][r['broker']].get('email', '').rpartition('@')[2] for r in waiting} - {''})
        steps.append({'do': 'check_replies', 'why': str(len(waiting)) + ' brokers may have answered. Search the person\'s mailbox (including spam) for mail whose subject has "req-" or that comes from these domains, then give each to read_reply.',
                      'search_subject': '[req-', 'from_domains': domains[:200], 'references': [r['ref'] for r in waiting][:200]})
    forms = records.forms_waiting(state)
    if forms:
        steps.append({'do': 'forms', 'why': str(len(forms)) + ' brokers only take a web form. Fill them with the person watching; they do CAPTCHAs and submit.'})
    now = time.time()
    late = [r for r in waiting if r.get('due_at') and r['due_at'] < now]
    if late:
        steps.append({'do': 'chase', 'why': str(len(late)) + ' brokers are past their legal deadline. This writes reminders; then send them.'})
    left = sum(1 for k, b in state['brokers'].items() if not b.get('left_out') and b.get('email') and not any(r['broker'] == k for r in state['requests'].values()))
    if left and not queue:
        steps.append({'do': 'write_letters', 'why': str(left) + ' brokers have not been written to yet. Write the next batch.'})
    if not steps:
        steps.append({'do': 'wait', 'why': 'Nothing to do right now. Come back in a few days and call next_steps.'})
    return {'steps': steps, 'tip': 'Do them in this order. Call next_steps again after each.'}


def _summary(tool, args, out, ok):
    if not ok:
        return str(out)[:200]
    o = out if isinstance(out, dict) else {}
    if tool == 'mark_sent':
        n = len(o.get('marked_sent') or [])
        return 'Sent ' + str(n) + (' email' if n == 1 else ' emails')
    if tool == 'write_letters':
        return 'Wrote ' + str(o.get('written', 0)) + ' letters'
    if tool == 'letters_to_send':
        return 'Picked up ' + str(len(o.get('send_these', []))) + ' emails to send'
    if tool == 'read_reply':
        return (o.get('broker') or 'A broker') + ': ' + str(o.get('meaning') or o.get('kind') or 'reply read')[:140]
    if tool == 'setup':
        return 'Set up ' + str(o.get('name', ''))
    if tool == 'forms':
        return 'Looked at ' + str(len(o.get('forms', []))) + ' broker forms'
    if tool == 'chase':
        return 'Checked for late brokers'
    if tool == 'next_steps':
        return 'Planned: ' + ', '.join(s['do'].replace('_', ' ') for s in o.get('steps', []))
    return tool.replace('_', ' ').capitalize()


def call(ws, tool, args_json='{}'):
    """One tool call from the agent. Returns JSON: {ok, result}."""
    home = _use(ws)
    args = json.loads(args_json or '{}')
    args = {k: str(v) if not isinstance(v, list) else v for k, v in args.items()}
    try:
        out = _dispatch(tool, args)
        ok = True
    except Exception as problem:  # the agent gets the reason; the engine stays up
        out, ok = str(problem), False
    if tool not in ('status',):
        _log(home, {'at': int(time.time()), 'tool': tool, 'ok': ok, 'summary': _summary(tool, args, out, ok)})
    return json.dumps({'ok': ok, 'result': out}, ensure_ascii=False)


def _dispatch(tool, args):
    from fuck_data_brokers import mcp_server, storage, tracker
    if tool == 'start_here':
        with storage.one_at_a_time():
            return {'playbook': PLAYBOOK, 'now': _next_steps(_state())}
    if tool == 'next_steps':
        with storage.one_at_a_time():
            return _next_steps(_state())
    if tool == 'confirm_first_letters':
        with storage.one_at_a_time():
            state = _state()
            tracker.accept_letters_warning(state)
            storage.save(state)
        return {'ok': 'First letters may go now. Call letters_to_send.'}
    if tool == 'letters_to_send':
        with storage.one_at_a_time():
            return _letters_to_send(_state(), int(args.get('limit') or 20))
    if tool == 'write_letters':
        state = _state()
        if not state.get('brokers'):
            mcp_server.call_tool('fdb_import_brokers', {})
        args = {**args, 'accept_warning': 'yes' if not tracker.needs_letters_warning(_state()) else ''}
        args = {k: v for k, v in args.items() if v}
    if tool not in UPSTREAM:
        raise EngineError('Unknown tool: ' + tool)
    return mcp_server.call_tool(UPSTREAM[tool], args)


# ---- what the dashboard shows ----

GROUPS = {'done': 'removed', 'no_record': 'removed', 'suppressed': 'removed', 'sent': 'waiting', 'acknowledged': 'waiting', 'answered': 'waiting',
          'draft': 'queued', 'form': 'needs_you', 'form_blocked': 'needs_you', 'id_wall': 'needs_you', 'form_followup': 'queued', 'refused': 'stuck', 'bounced': 'stuck'}
NEEDS = {
    'form': ('Fill in their web form', 'Open the broker form for {ref} and fill it in with me watching. I will do the CAPTCHA and submit.'),
    'form_blocked': ('Form failed, no email to follow up', 'Look at {ref} and find another way to reach this broker.'),
    'id_wall': ('Their form demands ID', 'Carry on {ref} in writing without sending ID (form_demands_id).'),
    'refused': ('Refused twice: ready for a complaint', 'Show me where to complain about {ref}.'),
    'first': ('Your OK before the first letters go', 'Show me what the first letters say, then send them once I agree.'),
}


def snapshot(ws):
    home = _use(ws)
    from fuck_data_brokers import tracker
    from urllib.parse import urlparse
    state = _state()
    now = time.time()
    words = tracker.request_states(state)
    waiting_answers = {m['ref'] for m in state.get('mail', []) if m.get('label', '').startswith('answer-')}
    held = tracker.needs_letters_warning(state)
    requests, needs = [], []
    for r in state['requests'].values():
        b = state['brokers'].get(r['broker'], {})
        key = r['state']
        group = 'off' if b.get('left_out') and key not in ('done', 'no_record', 'suppressed', 'bounced') else GROUPS.get(key, 'waiting')
        if key == 'draft' and r.get('via') == 'form':
            group = 'needs_you'
        if r['ref'] in waiting_answers:
            group = 'queued'
        site = ''
        for field in ('website', 'rights_url'):
            if b.get(field):
                site = (urlparse(b[field] if '//' in b[field] else 'https://' + b[field]).hostname or '').removeprefix('www.')
                break
        site = site or (b.get('email', '').rpartition('@')[2])
        log = [{'date': line.partition('  ')[0], 'text': line.partition('  ')[2] or line} for line in r.get('log') or []]
        item = {'ref': r['ref'], 'broker': b.get('name', r['broker']), 'site': site, 'state': key, 'label': words.get(r['ref'], key), 'group': group,
                'law': r.get('law', ''), 'sent_at': r.get('sent_at') or 0, 'due_at': r.get('due_at') or 0, 'reminded_at': r.get('reminded') or 0,
                'overdue': group == 'waiting' and bool(r.get('due_at')) and now > r['due_at'], 'via': r.get('via', 'email'), 'log': log}
        requests.append(item)
        kind = 'form' if group == 'needs_you' and key == 'draft' else key
        if group == 'needs_you' or key == 'refused':
            title, prompt = NEEDS.get(kind, NEEDS['form'])
            needs.append({'ref': r['ref'], 'broker': item['broker'], 'kind': kind, 'title': title, 'prompt': prompt.format(ref=r['ref'])})
    if held and any(r['state'] == 'draft' and r['group'] == 'queued' for r in requests):
        title, prompt = NEEDS['first']
        needs.insert(0, {'ref': None, 'broker': 'Before anything is sent', 'kind': 'first', 'title': title, 'prompt': prompt})
    count = lambda g: sum(1 for x in requests if x['group'] == g)
    profile = state.get('profile') or {}
    totals = {'brokers_known': sum(1 for b in state['brokers'].values() if not b.get('left_out')), 'requests': len(requests),
              'removed': count('removed'), 'waiting': count('waiting'), 'queued': count('queued'), 'needs_you': count('needs_you'),
              'stuck': count('stuck'), 'off': count('off'), 'overdue': sum(1 for x in requests if x['overdue']),
              'sent': sum(1 for x in requests if x['sent_at']), 'confirmed_deleted': sum(1 for x in requests if x['state'] == 'done'),
              'no_record': sum(1 for x in requests if x['state'] == 'no_record'), 'opted_out': sum(1 for x in requests if x['state'] == 'suppressed')}
    requests.sort(key=lambda x: (x['group'] != 'needs_you', not x['overdue'], -(x['sent_at'] or 0), x['broker'].lower()))
    activity = _activity(home)
    return json.dumps({'v': 1, 'generated_at': int(now),
                       'person': {'id': ws, 'name': profile.get('name', ''), 'place': profile.get('place', ''), 'city': profile.get('city', ''),
                                  'region': profile.get('region', ''), 'country': profile.get('country', ''), 'email': profile.get('email', ''),
                                  'set_up': bool(profile), 'source': 'self', 'mailbox_ready': True},
                       'schedule': {'cadence': 'off', 'weekday': 0, 'hour': 0, 'minute': 0, 'send': False, 'inbox': False, 'limit': 20, 'next_run': None, 'installed': False},
                       'last_run': None, 'first_letters_held': held, 'totals': totals, 'needs_you': needs, 'requests': requests,
                       'activity': activity[-200:][::-1], 'last_agent_at': activity[-1]['at'] if activity else None}, ensure_ascii=False)
