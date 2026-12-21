"""brokerhub: run data broker removals for yourself and the people you help."""

import argparse
import json
import subprocess
import sys
import time

from . import actions, bridge, keychain, mcp, people, schedule, upstream


def _print(data):
    print(data if isinstance(data, str) else json.dumps(data, indent=1, ensure_ascii=False))


def _table(rows):
    if not rows:
        print('Nobody on the list yet. Add someone: brokerhub add "Full Name" --consent "how they agreed"')
        return
    print('%-18s %-24s %7s %7s %7s %6s  %s' % ('ID', 'NAME', 'SENT', 'REMOVED', 'WAITING', 'NEEDS', 'SCHEDULE'))
    for r in rows:
        t = r['totals']
        print('%-18s %-24s %7d %7d %7d %6d  %s%s' % (r['id'][:18], r['name'][:24], t['sent'], t['removed'], t['waiting'], r['needs_you'], r['schedule'],
                                                    '' if r['mailbox_ready'] else '  [no mailbox]'))


def main(argv=None):
    parser = argparse.ArgumentParser(prog='brokerhub', description=__doc__)
    sub = parser.add_subparsers(dest='command')
    sub.add_parser('list', help='everyone on the list')
    p = sub.add_parser('add', help='add a person')
    p.add_argument('name')
    p.add_argument('--id')
    p.add_argument('--consent', required=True, help='how and when they agreed')
    p = sub.add_parser('invite', help='add someone from a Join-page invite code')
    p.add_argument('code')
    p = sub.add_parser('remove', help='take someone off the list')
    p.add_argument('person')
    p.add_argument('--delete-data', action='store_true')
    p = sub.add_parser('schedule', help='see or set when the routine runs')
    p.add_argument('person')
    p.add_argument('--cadence', choices=schedule.CADENCES)
    p.add_argument('--weekday', choices=schedule.WEEKDAYS)
    p.add_argument('--hour', type=int)
    p.add_argument('--minute', type=int)
    p.add_argument('--send', choices=('yes', 'no'))
    p.add_argument('--inbox', choices=('yes', 'no'))
    p.add_argument('--limit', type=int)
    p = sub.add_parser('run', help='run the routine for one person now (what the schedule runs)')
    p.add_argument('person')
    sub.add_parser('run-all', help='run the routine for everyone with a schedule')
    p = sub.add_parser('mail', help='set up a person\'s mailbox and save its app password in the Keychain')
    p.add_argument('person')
    p.add_argument('--forget', action='store_true')
    p = sub.add_parser('fdb', help='the upstream tool for one person: brokerhub fdb ID -- status')
    p.add_argument('person')
    p.add_argument('args', nargs=argparse.REMAINDER)
    p = sub.add_parser('serve', help='the read-only local bridge for the dashboard')
    p.add_argument('--port', type=int)
    p.add_argument('--install', action='store_true', help='keep it running in the background')
    p.add_argument('--uninstall', action='store_true')
    p = sub.add_parser('open', help='open the dashboard')
    p.add_argument('person', nargs='?')
    p = sub.add_parser('share', help='a snapshot link to send to one person')
    p.add_argument('person')
    p = sub.add_parser('config', help='where the dashboard lives')
    p.add_argument('--dashboard-url')
    p.add_argument('--port', type=int)
    p = sub.add_parser('origins', help='which dashboard sites may read the bridge')
    p.add_argument('action', choices=('list', 'add', 'remove'))
    p.add_argument('origin', nargs='?')
    sub.add_parser('mcp', help='run as an MCP server')
    args = parser.parse_args(argv)

    try:
        return _run(parser, args)
    except people.HubError as problem:
        print(problem, file=sys.stderr)
        return 1


def _run(parser, args):
    c = args.command
    if c in (None, 'list'):
        _table(actions.roster())
    elif c == 'add':
        _print(actions.add_person(args.name, args.id, args.consent))
        print('Next: ask Claude to "set up ' + args.name + ' with fdb_setup", or run: brokerhub fdb ' + people.slug(args.id or args.name) + ' -- setup')
    elif c == 'invite':
        _print(actions.import_invite(args.code))
    elif c == 'remove':
        person = people.get(args.person)
        person['schedule']['cadence'] = 'off'
        schedule.apply(person)
        if args.delete_data:
            if input('Erase ' + person['id'] + "'s folder and every record of letters sent? Type the id to confirm: ").strip() != person['id']:
                print('Nothing was removed.')
                return 1
            keychain.forget(person['id'])
        _print(people.remove(person['id'], args.delete_data))
    elif c == 'schedule':
        keys = ('cadence', 'weekday', 'hour', 'minute', 'send', 'inbox', 'limit')
        changes = {k: getattr(args, k) for k in keys if getattr(args, k) is not None}
        if changes:
            _print(actions.set_schedule(args.person, **changes))
        else:
            person = people.get(args.person)
            nxt = schedule.next_run(person['schedule'])
            print(schedule.describe(person['schedule']) + ('; next ' + time.strftime('%a %d %b %H:%M', time.localtime(nxt)) if nxt else ''))
    elif c == 'run':
        record = actions.run_now(args.person)
        print(record['output'])
        return 0 if record['ok'] else 1
    elif c == 'run-all':
        for person in people.load().values():
            if person['schedule'].get('cadence', 'off') != 'off':
                record = actions.run_now(person['id'])
                print('== ' + person['id'] + (' ok' if record['ok'] else ' FAILED'))
    elif c == 'mail':
        person = people.get(args.person)
        if args.forget:
            keychain.forget(person['id'])
            print('Forgot the saved password for ' + person['id'] + '.')
            return 0
        print('Mailbox for ' + person['name'] + '. Gmail, Yahoo and iCloud need no server setup: just an app password.')
        if input('Set up a different mail server first (Proton Bridge, Fastmail, ...)? [y/N] ').strip().lower() == 'y':
            kind = 'bridge' if input('Proton Mail Bridge? [y/N] ').strip().lower() == 'y' else 'smtp'
            upstream.cli_interactive(person, ['setup', '--mail', kind])
        print('Now paste the APP password for ' + person['name'] + "'s mailbox (it will not show):")
        keychain.prompt_and_store(person['id'])
        print('Saved in the Keychain as brokerhub-smtp / ' + person['id'] + '.')
    elif c == 'fdb':
        rest = args.args[1:] if args.args[:1] == ['--'] else args.args
        return upstream.cli_interactive(people.get(args.person), rest)
    elif c == 'serve':
        if args.install:
            _print(bridge.install())
        elif args.uninstall:
            _print(bridge.uninstall())
        else:
            bridge.serve(args.port)
    elif c == 'open':
        url = actions.dashboard_url(args.person)
        subprocess.run(['open', url]) if sys.platform == 'darwin' else print(url)
    elif c == 'share':
        _print(actions.share_link(args.person))
    elif c == 'config':
        _print(people.set_config(dashboard_url=args.dashboard_url, port=args.port))
    elif c == 'origins':
        origins = list(people.config()['allowed_origins'])
        if args.action == 'add' and args.origin and args.origin not in origins:
            origins.append(args.origin.rstrip('/'))
        elif args.action == 'remove' and args.origin in origins:
            origins.remove(args.origin)
        if args.action != 'list':
            people.set_config(allowed_origins=origins)
        print('\n'.join(origins))
    elif c == 'mcp':
        mcp.serve()
    return 0
