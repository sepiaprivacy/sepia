# Contributing

Issues and pull requests are welcome. The most useful ones are small and concrete: a broker whose contact address
changed, a web form the agent no longer gets through, a wrong deadline in the law table, a step in the self-host
guide that did not work for you.

For a security problem, do not open an issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Node 22, pnpm 10, Docker, and [uv](https://docs.astral.sh/uv/) for the browser service.

```sh
pnpm install
scripts/dev.sh        # dev mode: every letter is caught by Mailpit (http://localhost:8025), nothing real is sent
```

## Before you open a pull request

```sh
pnpm typecheck
DATABASE_URL=postgres://... pnpm test      # most API tests are skipped without DATABASE_URL
pnpm --filter @sepia/app exec tsc --noEmit # if you touched the app
pnpm --filter @sepia/site build            # if you touched the site
cd services/browser && uv run python -m pytest -q -m "not llm"   # if you touched the browser service
```

- Every change in behaviour comes with a test that fails without it.
- Tests never call a real broker, people-search site, mail provider or model provider. Use the fakes and fixtures
  in the repo.
- Never put real personal data in the repo: no real names, addresses, mailboxes, IP addresses or account ids. Use
  `example.com`, `example.org` and made-up people.
- Follow [docs/CONVENTIONS.md](docs/CONVENTIONS.md): small files, no needless abstractions, comments that say why.
- A new setting goes into `.env.example` with a one-line explanation (a test checks this) and, if it changes what a
  self-hoster must do, into [CHANGELOG.md](CHANGELOG.md).
- Text people read is plain and short. No claim the code does not keep.

## Correcting a broker

The broker list is `packages/broker-data/data/brokers.json`. Most of it is generated from official registries
(`registry.json`, refreshed with `pnpm sync:brokers`), so a hand edit there is overwritten on the next sync.

- **Wrong or dead contact address, wrong opt-out link:** open an issue with the "Wrong broker contact" template, or
  send a pull request that changes the entry and says in the description where the new value comes from (a link to
  the broker's own privacy page). We check the source before merging: a wrong address sends people's requests to
  the wrong place.
- **A web form the agent fails on:** use the "Broker form broken" template. Say which broker, what you saw, and
  the date. Do not paste your own personal details or screenshots that show them.
- **A people-search site:** the catalog is `packages/broker-data/data/people-search.json`. Facts in it must come
  from the site's own pages, with `checkedAt` set to the day you read them.

## Correcting the law table or a letter

`packages/core/src/laws.ts` and `packages/core/src/letters.ts` state what the law says and what is sent in
people's names. Pull requests are welcome, with a link to the statute or the regulator's own page for every changed
fact. These changes are reviewed more slowly than others, and a lawyer signs off on them before they reach the
hosted service. An entry that is not verified must not be worded as if it were.

## What we will not merge

- Anything that sends, stores or asks for an identity document.
- Anything that makes the agent act for a person who did not ask, or on data that is not theirs.
- Anything new that solves, evades or works around CAPTCHAs, human checks or bot detection (solvers, stealth,
  fingerprint changes, proxies).
- Tracking, analytics or any call home.
- Selling, sharing or reusing people's data for anything but their own removal requests.

## Commits and license

Write commit messages that say what changed and why, in plain words. By contributing you agree that your
contribution is licensed under the MIT license of this repository ([LICENSE](LICENSE)). The name and mascot are
not part of that license: see [TRADEMARKS.md](TRADEMARKS.md).

Please be kind and specific in issues and reviews. People come here because their home address is for sale;
treat everyone accordingly.
