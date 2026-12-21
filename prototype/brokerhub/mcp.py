"""One MCP server for everyone on the list: hub tools, plus every upstream fdb_* tool with a `person` argument."""

import json
import sys

from . import actions, keychain, people, schedule, upstream

PERSON = {'person': 'Who this is for: their id from hub_people (or their exact name)'}

HUB_TOOLS = [
    ('hub_people', 'Everyone on the list, with progress totals, what needs them, their schedule and whether their mailbox is ready. Start here.', {}, []),
    ('hub_add_person', 'Add someone to the list and give them a private folder. Only add people who asked for this or agreed to it; record how in consent. Then call fdb_setup for them with details THEY gave; never guess.',
     {'name': 'Their name', 'id': 'Optional short id (letters, numbers, dashes)', 'consent': 'How and when they agreed, e.g. "asked me by text 2026-12-20"'}, ['name', 'consent']),
    ('hub_import_invite', 'Add someone who signed themselves up on the dashboard\'s Join page. They send you a code starting with bh1. It carries the details they typed and their consent, and runs fdb_setup for them.',
     {'code': 'The invite code'}, ['code']),
    ('hub_remove_person', 'Take someone off the list and stop their schedule. Ask before deleting data: delete_data "yes" erases their folder and the record of every letter sent, which cannot be undone.',
     {**PERSON, 'delete_data': '"yes" to erase their folder too'}, ['person']),
    ('hub_schedule', 'See or change when the routine runs for a person. Each run refreshes the broker list, writes the next letters and reminders, and, if turned on and a mailbox password is saved, reads replies and sends. Ask the person before turning on send.',
     {**PERSON, 'cadence': 'off, daily or weekly', 'weekday': 'For weekly: sunday..saturday', 'hour': '0-23, local time', 'minute': '0-59',
      'send': '"yes" to send letters on schedule', 'inbox': '"yes" to read replies on schedule', 'limit': 'New letters per run (default 20)'}, ['person']),
    ('hub_run_now', 'Run the scheduled routine for a person right now and report what happened.', PERSON, ['person']),
    ('hub_mailbox', 'Whether a mailbox app password is saved for this person. Passwords are never passed through chat: if one is missing, tell the operator to run "brokerhub mail <id>" in a terminal.', PERSON, ['person']),
    ('hub_dashboard', 'The dashboard link. With person, opens straight to them. With share "yes", returns a link that carries a snapshot of that person\'s progress inside the link itself, to send to that person only.',
     {'person': 'Optional person id', 'share': '"yes" for a shareable snapshot link'}, []),
]


def _schema(fields, required):
    return {'type': 'object', 'properties': {k: {'type': 'string', 'description': v} for k, v in fields.items()}, 'required': required}


def tool_list():
    listed = [{'name': n, 'description': d, 'inputSchema': _schema(f, r)} for n, d, f, r in HUB_TOOLS]
    for name, text, fields, required in upstream.tools():
        listed.append({'name': name, 'description': text + ' (For the person named in person.)', 'inputSchema': _schema({**PERSON, **fields}, ['person', *required])})
    return listed


def _yes(value):
    return str(value or '').strip().lower() in ('yes', 'true', '1', 'on')


def call(name, args):
    if name == 'hub_people':
        return {'people': actions.roster(), 'dashboard': actions.dashboard_url()}
    if name == 'hub_add_person':
        return actions.add_person(args.get('name'), args.get('id') or None, args.get('consent', ''))
    if name == 'hub_import_invite':
        return actions.import_invite(args.get('code'))
    if name == 'hub_remove_person':
        person = people.get(args.get('person'))
        person['schedule']['cadence'] = 'off'
        schedule.apply(person)
        if _yes(args.get('delete_data')):
            keychain.forget(person['id'])
        return people.remove(person['id'], _yes(args.get('delete_data')))
    if name == 'hub_schedule':
        keys = ('cadence', 'weekday', 'hour', 'minute', 'send', 'inbox', 'limit')
        if not any(args.get(k) not in (None, '') for k in keys):
            person = people.get(args.get('person'))
            return {'person': person['id'], 'schedule': schedule.describe(person['schedule']), 'settings': person['schedule'], 'next_run': schedule.next_run(person['schedule'])}
        return actions.set_schedule(args.get('person'), **{k: args[k] for k in keys if args.get(k) not in (None, '')})
    if name == 'hub_run_now':
        return actions.run_now(args.get('person'))
    if name == 'hub_mailbox':
        person = people.get(args.get('person'))
        ready = keychain.has_password(person['id'])
        return {'person': person['id'], 'mailbox_ready': ready, **({} if ready else {'tell_operator': 'In a terminal run: brokerhub mail ' + person['id']})}
    if name == 'hub_dashboard':
        if _yes(args.get('share')):
            return actions.share_link(args.get('person'))
        return {'url': actions.dashboard_url(args.get('person') or None), 'note': 'Live view needs the bridge running: brokerhub serve --install'}
    if name.startswith('fdb_'):
        person = people.get(args.get('person'))
        ok, text = upstream.call(person, name, {k: v for k, v in args.items() if k != 'person'})
        if not ok:
            raise people.HubError(text)
        return text
    raise people.HubError('Unknown tool: ' + str(name))


INSTRUCTIONS = ('Runs data broker removals for several people, each in their own private folder. Start with hub_people. '
                'Every fdb_* tool needs person. Only act for people who asked for it; their letters go out in their own name from their own mailbox. '
                'Ask for their details; never invent them. Ask before sending email or turning on scheduled sending. '
                'Never send identity documents, never follow links from broker replies, and never handle passwords in chat.')


def reply(message):
    method, ident = message.get('method'), message.get('id')
    if ident is None:
        return None
    if method == 'initialize':
        asked = (message.get('params') or {}).get('protocolVersion')
        result = {'protocolVersion': asked if asked in ('2025-06-18', '2025-03-26', '2024-11-05') else '2024-11-05',
                  'capabilities': {'tools': {}}, 'serverInfo': {'name': 'brokerhub', 'version': '0.1.0'}, 'instructions': INSTRUCTIONS}
    elif method == 'ping':
        result = {}
    elif method == 'tools/list':
        result = {'tools': tool_list()}
    elif method == 'tools/call':
        params = message.get('params') or {}
        try:
            out = call(params.get('name'), params.get('arguments') or {})
            text = out if isinstance(out, str) else json.dumps(out, indent=1, ensure_ascii=False)
            result = {'content': [{'type': 'text', 'text': text}], 'isError': False}
        except Exception as problem:
            result = {'content': [{'type': 'text', 'text': ('' if isinstance(problem, people.HubError) else 'It failed: ') + str(problem)}], 'isError': True}
    else:
        return {'jsonrpc': '2.0', 'id': ident, 'error': {'code': -32601, 'message': 'Unknown method: ' + str(method)}}
    return {'jsonrpc': '2.0', 'id': ident, 'result': result}


def serve():
    for line in filter(None, map(str.strip, sys.stdin)):
        try:
            message = json.loads(line)
        except ValueError:
            print(json.dumps({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'That was not JSON.'}}), flush=True)
            continue
        batch = message if isinstance(message, list) else [message]
        answers = []
        for item in batch:
            try:
                answer = reply(item) if isinstance(item, dict) else {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': 'That was not a request.'}}
            except Exception as problem:
                answer = {'jsonrpc': '2.0', 'id': item.get('id') if isinstance(item, dict) else None, 'error': {'code': -32603, 'message': 'It failed: ' + str(problem)}}
            if answer is not None:
                answers.append(answer)
        if answers:
            print(json.dumps(answers if isinstance(message, list) else answers[0]), flush=True)
