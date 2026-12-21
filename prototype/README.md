# Broker Hub

Run data broker removals for yourself and the people you help, built on
[fuck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (pinned in `pyproject.toml`).

- **One MCP server for everyone.** It has hub tools (`hub_people`, `hub_add_person`, `hub_schedule`, …) plus all 22 upstream `fdb_*` tools. Each upstream tool takes an extra `person` argument.
- **A schedule per person.** Each schedule is a macOS LaunchAgent that runs `auto` (refresh the list, write letters and reminders) and can also read replies and send.
- **A local-first dashboard** (`web/`). It's a static site you host. It has no backend and no auth, and it never receives anyone's data.

## How data reaches the dashboard

| Path | Who | How |
|---|---|---|
| Live | You, on your machine | `brokerhub serve` is a read-only bridge on `127.0.0.1`. It allows only listed Origins, rejects non-loopback Host headers (which stops DNS rebinding), and sends Chrome's private-network header. |
| Share link | The person you run it for | `brokerhub share ID` puts the gzip-compressed snapshot in the URL `#fragment`. Browsers never send the fragment to the server. They can choose to keep it on their own device. |
| Snapshot file | Either | Drop the file on the People page. |
| Join page | New people | `#/join?from=Kai&to=you@x.com` builds a `bh1.` invite code in their browser. You import it with `brokerhub invite CODE` (or Claude's `hub_import_invite`). The code carries their consent text. |

Everyone's data stays in `~/.brokerhub/people/<id>/`. Each person's folder is the upstream `FDB_HOME`, and its permissions are 0700 (only you can open it).
Mailbox app passwords are stored in the macOS Keychain (`brokerhub-smtp`), never in files or chat.

## Setup

```sh
python3 -m venv .venv && .venv/bin/pip install -e .
claude mcp add brokerhub -- "$PWD/.venv/bin/brokerhub" mcp
.venv/bin/brokerhub serve --install          # bridge, always on
.venv/bin/brokerhub config --dashboard-url https://your-dashboard.example
.venv/bin/brokerhub origins add https://your-dashboard.example

cd web && pnpm install && pnpm dev           # or pnpm build and host dist/ anywhere static
```

Then tell Claude: *"Add me to brokerhub, set me up, and put me on a weekly schedule."*

Each person's mailbox: `brokerhub mail ID`. Run it in a terminal, because the password is typed at a prompt and kept out of chat.

## CLI

`list · add · invite · remove · schedule · run · run-all · mail · fdb ID -- <upstream args> · serve · open · share · config · origins · mcp`

## Rules this keeps

These come from the upstream tool and its policy, and the hub's MCP instructions repeat them:
- Act only for people who asked. Consent is recorded per person.
- Letters go out in the person's own name from their own mailbox.
- Ask before sending, and before turning on scheduled sending.
- Never send ID documents, and never follow links in broker replies.

## Development

`BROKERHUB_HOME=$PWD/.test-home` keeps test data out of `~/.brokerhub`. `scripts/demo_people.py` creates demo people whose requests cover every state. It needs a set-up `test-person` first.
