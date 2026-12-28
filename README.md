# Sepia

Sepia asks data brokers and people-search sites to delete a person's data, follows up when they do not answer, and
searches people-search sites again about every three months, sooner after a removal or a return (some sites turn the
search away). An agent writes the requests, reads the replies, fills in the web forms and tracks every deadline. It
only ever acts for the person who asked, and it never sends an identity document.

There are two ways to use it, from this one codebase:

- **Hosted**, at [sepiaprivacy.com](https://sepiaprivacy.com): we run it for you. The site says whether sign-ups are
  open. The audit is free.
- **Self-hosted**: you run it on your own computer for yourself, free. One command shows where you are listed. Removal
  needs your own mailbox and model key. See [docs/self-host.md](docs/self-host.md).

The design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), the plan in [docs/ROADMAP.md](docs/ROADMAP.md) and
what changed in [CHANGELOG.md](CHANGELOG.md).

## Where it stands

Read this before you rely on it.

**Built and tested** (code and automated tests exist):

- The broker list, from the official California, Oregon and Texas registries and other public sources.
- Legal letters from fixed templates, sent from a mailbox that belongs to one person only. A model never writes
  legal text.
- Reading replies: a reply is trusted only if it threads to a letter we sent and comes from that broker's domain.
- A deadline engine: reminders and follow-ups on the dates the laws set.
- A browser agent for broker web forms, limited to the broker's own site and to the values it was given.
- A people-search audit (which sites list you) and opt-outs for those sites.
- A web app (the same Expo code targets iPhone and Android; no store apps yet, and the screens are type-checked,
  not yet run on a device); households; data export; account deletion.
- Self-hosting with Docker: one person, own mailbox over SMTP and IMAP, OpenRouter or any OpenAI-compatible model
  server.

**Not proven yet:**

- Nothing has run from start to finish against real brokers for a real person. That is the next milestone
  (ROADMAP "M0"). Until then every success rate is unknown.
- The law table and the letter wording are not yet reviewed by a lawyer. Laws whose citations are not verified are
  named in letters without a section number.

**Known gaps:**

- Many people-search sites turn away an automated browser. From the Docker browser, the code-only audit read 1 of 7
  sites in our own test. A browser on your own computer read all 7 (docs/self-host.md).
- Some broker forms stop an automated browser with a human check. When the agent cannot finish a form, the request
  goes on by letter where the broker has an address, and otherwise onto the operator's list. People-search opt-outs
  that need a phone call or an account are handed to the person.
- Self-hosting is for one person per install (a household runs one install each), web app only, and a local model is experimental.
- Plans on the hosted service cannot be bought yet. An access code gives one, free, for a set time.

## Just want to see where you are listed?

```sh
git clone https://github.com/sepiaprivacy/sepia.git && cd sepia
scripts/dev.sh --audit
```

Then open <http://localhost:8081> and type your name and where you live. It searches 7 people-search sites and shows
each listing with a screenshot. No mailbox, no model key, no account.

- **It needs** Docker, [uv](https://docs.astral.sh/uv/), a browser (Chrome, Brave, Edge or BrowserOS) and a few gigabytes
  of disk. Without uv or a browser it runs too, but reads few sites.
- **What leaves your computer:** your name and place, typed into the sites that are searched, and other names or past
  cities if you add them. Nothing goes to us.
- **It sends nothing:** no letter, no form, no opt-out.
- **In our test** (a Mac, a made-up "John Smith" in Chicago, 2026-12-23) it read all 7 sites in 2 to 2½ minutes. A name
  that common brings up dozens of other people. Your birth year and past cities put the likelier ones first.

`scripts/dev.sh --self` later turns the same install into the full version. More, with what does not work yet:
[docs/self-host.md](docs/self-host.md#just-want-to-see-where-you-are-listed).

## Run it yourself

```sh
git clone https://github.com/sepiaprivacy/sepia.git && cd sepia
scripts/dev.sh --self      # first run writes .env and tells you what to fill in; run it again to start
```

You need Docker, a mailbox made for this, and a model (an OpenRouter key or your own model server). The full guide,
including what leaves your computer, updating and removing everything, is [docs/self-host.md](docs/self-host.md).

## Develop

Requirements: Node 22, pnpm 10, Docker, and [uv](https://docs.astral.sh/uv/) for the browser service.

```sh
pnpm install
scripts/dev.sh              # dev mode: Postgres, the API, the browser service and Mailpit, which catches every letter
pnpm --filter @sepia/app web        # the app, http://localhost:8081
pnpm --filter @sepia/site dev       # the marketing site, http://localhost:4321
scripts/reply.sh <ref> "We have deleted your data."   # fake a broker's reply in dev mode
```

Dev mode never sends real mail. `.env.example` lists every setting with a one-line explanation.

### Tests

```sh
pnpm typecheck                                   # packages and the API
pnpm --filter @sepia/app exec tsc --noEmit       # the app
pnpm --filter @sepia/site build                  # the site (type check and build)

DATABASE_URL=postgres://... pnpm test            # vitest
cd services/browser && uv sync && uv run python -m pytest -q -m "not llm"
scripts/smoke-self.sh                            # the self-host path, start to finish, on a throwaway install
```

- **Most API and database tests need `DATABASE_URL`** (any Postgres 17 you can create databases on; each test file
  creates and drops its own). Without it those suites are skipped, and `pnpm test` still says green.
- The mail tests that need a real mail server start a GreenMail or Mailpit container, and are skipped without
  Docker. With `CI` set, a missing database or a missing Docker fails the run instead.
- Test files run six at a time, because each holds its own Postgres connections. If several runs share one database
  and you see `too many clients`, lower it: `pnpm test --maxWorkers=2`.
- No test calls a model provider, a mail provider or a real broker site. The few that would are marked `live` or
  `llm` and are off unless you turn them on with your own keys.
- `scripts/smoke-self.sh` needs a checkout without a `.env`. It builds the self-host stack as its own Docker project,
  runs an audit with nothing filled in, sets it up through the API against a throwaway mail server, sends the first letters there, answers one, has a
  stand-in model read the answer, restarts the stack and removes it again.

### Layout

| Path | What |
|---|---|
| `packages/core` | The law table, letter templates, the request state machine, checks on incoming mail. No I/O. |
| `packages/broker-data` | The broker list and the people-search catalog, with the scripts that build them. |
| `packages/contracts` | Types and route names shared by the API, the agent and the app. |
| `packages/db` | Postgres schema (Drizzle), the store, field encryption. |
| `packages/mail` | Mail drivers: Mailpit (dev), your own mailbox over SMTP and IMAP (self), SES and Postmark (hosted). |
| `packages/agent` | The agent: its tools, the model loop, people-search. |
| `packages/brand` | Name, colours, plans and the mascot artwork (see "The name and the mascot"). |
| `apps/api` | The HTTP API and background jobs (Hono, pg-boss). |
| `apps/app` | The app for iPhone, Android and web (Expo). |
| `apps/site` | The marketing site (Astro). |
| `services/browser` | The browser service (Python, Browser Use, Playwright). |
| `deploy`, `infra` | How the hosted service is deployed. Not needed to self-host. |

## Contributing and security

- [CONTRIBUTING.md](CONTRIBUTING.md): how to send a change, and how to correct a broker's contact details or a law
  entry.
- [SECURITY.md](SECURITY.md): how to report a vulnerability privately.
- [docs/CONVENTIONS.md](docs/CONVENTIONS.md): the rules the code follows.
- [docs/playbook.md](docs/playbook.md): what all agents know about each company, how it gets in, and how to add researched facts.
- [docs/investigator.md](docs/investigator.md): the model that leads a person's search and removals: limits, settings, reading a case, and its trial.

## Legal review

`packages/core/src/laws.ts` and `packages/core/src/letters.ts` contain statements about the law and the letters sent
in people's names. A lawyer reviews both before the hosted service opens. Until an entry is marked verified, treat
it as our reading of the law, not as legal advice.

## License and credits

The code is MIT-licensed, see [LICENSE](LICENSE). Use it, fork it, host it.

- The broker list includes data from [f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT,
  copyright the fuck_data_brokers contributors), vendored with its license in
  `packages/broker-data/data/vendor/f-ck_data_brokers`.
- Some entries in the people-search catalog (`packages/broker-data/data/people-search.json`, marked
  `"source": "big-ass-list"`) take facts, such as which sites exist and what their opt-out asks for, from the
  [Big-Ass Data Broker Opt-Out List](https://github.com/yaelwrites/Big-Ass-Data-Broker-Opt-Out-List) by Yael Grauer.
  That list is licensed CC BY-NC-SA, which is non-commercial. None of its text is copied here, and the entries are
  marked so they can be told apart. If you use the catalog commercially, read [TRADEMARKS.md](TRADEMARKS.md) first.
- Official registry data comes from the California, Oregon and Texas data broker registries.

### The name and the mascot

The MIT license covers the code. It does not cover the name "Sepia Privacy", the Sepia logo or the cuttlefish
mascot artwork in `packages/brand/assets`. Running Sepia for yourself with the name and artwork as they are is
fine. If you offer it to other people, as a service or a product, give it your own name and artwork so people can
tell the services apart. The details are in [TRADEMARKS.md](TRADEMARKS.md).
