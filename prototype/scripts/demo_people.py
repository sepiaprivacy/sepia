"""Make two demo people with requests in every state, for working on the dashboard. Uses BROKERHUB_HOME; never sends."""

import json
import random
import shutil
import time

from brokerhub import people

DAY = 86400
random.seed(7)


def demo(name, source, spread):
    try:
        person = people.add(name, consent='demo data', source=source)
    except people.HubError:
        return
    base = people.home_of(people.get('test-person')) / 'state.json'
    state = json.loads(base.read_text())
    state['profile'] = {**state['profile'], 'name': name, 'email': person['id'] + '@example.com'}
    now = time.time()
    for i, request in enumerate(state['requests'].values()):
        kind = spread[i % len(spread)]
        sent = now - random.randint(3, 80) * DAY
        request.update(state=kind, sent_at=0 if kind == 'draft' else sent, due_at=0 if kind == 'draft' else sent + 45 * DAY)
        request['log'] = ['%s  Letter sent.' % time.strftime('%Y-%m-%d', time.localtime(sent))] if kind != 'draft' else []
        if kind in ('done', 'no_record', 'acknowledged', 'refused', 'form'):
            request['log'].append('%s  Reply: %s.' % (time.strftime('%Y-%m-%d', time.localtime(sent + 6 * DAY)), {'done': 'they say deleted', 'no_record': 'they hold nothing', 'acknowledged': 'they said "received"', 'refused': 'refused twice', 'form': 'they want their form filled in'}[kind]))
    (people.home_of(person) / 'state.json').write_text(json.dumps(state))
    people.update(person['id'], schedule={'cadence': 'weekly', 'weekday': 1, 'hour': 9, 'send': True, 'inbox': True},
                  last_run={'at': int(now - 2 * DAY), 'ok': True, 'code': 0, 'argv': ['auto', '--inbox', '--send'], 'seconds': 41.2, 'output': 'Wrote 20 letters. Sent 20. 3 replies read.'})


demo('Maria Alvarez', 'operator', ['done', 'sent', 'no_record', 'acknowledged', 'done', 'sent', 'suppressed', 'form', 'done', 'refused', 'answered', 'bounced', 'draft', 'id_wall'])
demo('Sam Chen', 'invite', ['sent', 'sent', 'draft', 'acknowledged', 'done', 'form', 'draft'])
print('ok')
