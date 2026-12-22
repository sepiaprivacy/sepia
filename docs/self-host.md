# Run Sepia for yourself

Sepia can run entirely on your own computer, for you or your household. Nobody else sees your data: letters go
out from a mailbox you own, replies come back to it, and forms are filled in a browser on your own internet
connection (which triggers fewer CAPTCHAs than a data-center server does). This is `MODE=self`.

## What you need

- **A computer that is on most of the day.** macOS, Linux or Windows (with WSL 2). 4 GB of free RAM and 5 GB of disk.
  The agent wakes up for new mail and deadlines; if the computer sleeps, it catches up when it wakes.
- **Docker Desktop** (macOS/Windows) or Docker Engine with the Compose plugin 2.24+ (Linux).
- **A dedicated mailbox** (strongly recommended, see below).
- **An OpenRouter API key**, or a local model (see below).
- `git`, `openssl` and `curl` (preinstalled on macOS and most Linux).

## 1. Make a mailbox just for this

Brokers will reply, send verification links and sometimes newsletters to whichever address sends the requests. Keep
that out of your personal inbox: create a new address, e.g. `jordan.privacy@fastmail.com`.

Any provider with SMTP and IMAP and app passwords works:

| Provider | SMTP | IMAP | App password |
|---|---|---|---|
| Gmail | `smtp.gmail.com:465` | `imap.gmail.com:993` | Turn on 2-Step Verification, then <https://myaccount.google.com/apppasswords> |
| Fastmail | `smtp.fastmail.com:465` | `imap.fastmail.com:993` | Settings → Privacy & Security → App passwords (IMAP + SMTP access) |
| iCloud | `smtp.mail.me.com:587` (STARTTLS) | `imap.mail.me.com:993` | appleid.apple.com → App-Specific Passwords |
| Proton | Proton Mail Bridge on this computer, `127.0.0.1:1025` | `127.0.0.1:1143` | Shown in Bridge (paid plans). From Docker use `host.docker.internal` as the host. |

Use an **app password**, never your main password. The app only needs this one mailbox.

## 2. An AI model

- **OpenRouter (recommended):** create a key at <https://openrouter.ai/keys> and add a few dollars of credit. What
  a real run costs is not measured yet ([costs.md](costs.md)). By default Sepia stops at $3 of model calls in any
  30 days and $25 in any 12 months; raise `SPEND_CAP_MONTH_USD` and `SPEND_CAP_YEAR_USD` to let it spend more.
  People-search scans may use half of each (`SPEND_CAP_SCAN_SHARE`), so a scan cannot use up what reading replies
  and filling forms need; a scan that stops there searches the sites it left out first next time.
  Leave `AGENT_MODEL`, `AGENT_MODEL_STRONG` and `BROWSER_MODEL` empty to use the defaults.
- **Local model through Ollama:** run Ollama on the same computer. Containers reach it at
  `http://host.docker.internal:11434`. Form filling needs a capable vision model, so expect a lower success rate on
  broker forms than with OpenRouter's larger models.

## 3. Configure and start

```sh
git clone <repo-url> sepia && cd sepia
scripts/dev.sh --self
```

The first run creates `.env` with self-mode defaults and fresh secrets, then stops and lists what is missing. Open
`.env` and fill in:

```ini
OPENROUTER_API_KEY=sk-or-...
SELF_MAILBOX=jordan.privacy@fastmail.com
SMTP_HOST=smtp.fastmail.com
SMTP_PORT=465
SMTP_SECURE=true          # false for port 587 (STARTTLS)
SMTP_USER=jordan.privacy@fastmail.com
SMTP_PASS=<app password>
IMAP_HOST=imap.fastmail.com
IMAP_PORT=993
IMAP_USER=jordan.privacy@fastmail.com
IMAP_PASS=<app password>
```

Run `scripts/dev.sh --self` again. It builds the containers (a few minutes the first time) and prints:

```
  API          http://localhost:8787
  Web app      http://localhost:8081
```

Open <http://localhost:8081>. There is no sign-in in self mode: the first-run wizard asks for your legal name, the
email addresses brokers may know, and your state. Approve the first letters and the agent starts.

## Day to day

```sh
scripts/dev.sh --self          # start (safe to run again; it only rebuilds what changed)
scripts/dev.sh --down          # stop (your data stays)
docker compose logs -f api     # what the agent is doing
```

Containers restart on their own after a reboot once Docker is running (`restart: unless-stopped`). On macOS, enable
"Start Docker Desktop when you sign in".

## Privacy and safety

- Everything listens on `127.0.0.1` only. Other devices on your network cannot reach the API, the web app or the
  database. There is no sign-in, so the API also refuses any request that is not addressed to `localhost` or
  `127.0.0.1`, and any request sent by a page of another website. If you move the API to another host name, set
  `PUBLIC_URL` to it.
- The browser container, which opens people-search and broker pages, gets only the settings it reads (the AI key,
  the model, where the browser runs). It never sees your mailbox password or the encryption key, and it runs with
  every Linux capability dropped.
- What goes to an AI provider is sent with the rules "no data collection" and "zero data retention only". Set
  `OPENROUTER_PROVIDERS` in `.env` to allow only providers you choose.
- Your data lives in Docker volumes on this computer (`sepia_pgdata`, `sepia_files`). Personal details are
  encrypted in the database with `ENCRYPTION_KEY` from `.env`: back up `.env` somewhere safe. Losing it means losing
  the encrypted data.
- Back up the database now and then:
  ```sh
  docker compose exec -T postgres pg_dump -U sepia -Fc sepia > sepia-$(date +%F).dump
  ```
- The agent sends legal requests in your name, only from fixed templates, and never uploads ID documents.

## Turn on people-search removals

Out of the box Sepia only looks: it searches people-search sites, keeps a screenshot of each listing and asks "Is this
you?". Nothing is submitted to a site (`PEOPLE_SEARCH_MODE=dry_run`), so you can see what it found first.

To have it send the opt-outs, set this in `.env` and start Sepia again:

```sh
PEOPLE_SEARCH_MODE=approve
```

From then on, each listing you confirm with "Yes, that's me" gets its opt-out form submitted, the confirmation email
is opened, and a later scan reads the listing's page. A listing is shown as gone only when that page says the record
is no longer there. Opt-out forms need an AI key (`OPENROUTER_API_KEY`); the search alone does not. Where a site's
form lists several people who could be you, Sepia stops and asks instead of guessing.

## Use your own browser (recommended)

The people-search audit reads sites with plain code and needs no AI key. Many of those sites turn away the browser
inside Docker, though. In a test on 2026-12-22 it read 1 of the 7 audit sites; a normal browser on the same computer
read all 7. To use yours (Chrome, Brave, Edge or BrowserOS, in a separate profile, in a visible window), install
[uv](https://docs.astral.sh/uv/) and keep this running:

```sh
cd services/browser && uv sync
BROWSER_PROVIDER=own uv run uvicorn app.main:app --port 8791
```

Then set `COMPOSE_BROWSER_URL=http://host.docker.internal:8791` in `.env` and start Sepia again. To use broker web
forms as well, export `OPENROUTER_API_KEY` in that terminal first.

## Troubleshooting

| Problem | Fix |
|---|---|
| `port is already allocated` | Something else uses 5432, 8787, 8790 or 8081. Set `POSTGRES_PORT`, `API_PORT`, `BROWSER_PORT` or `WEB_PORT` in `.env` (if you move `API_PORT`, also change `PUBLIC_URL` and `EXPO_PUBLIC_API_URL`, then run with `--self` again so the web app is rebuilt). |
| Gmail: `Username and Password not accepted` | Use an app password, and make sure 2-Step Verification is on. |
| Letters sent but no replies picked up | Check `IMAP_*`; some providers need IMAP enabled in their settings. |
| Forms keep failing | Check `docker compose logs browser`. Try a stronger `BROWSER_MODEL`. A form that keeps failing stops after a few rounds; `pnpm --filter @sepia/api removals stuck` lists it with the reason. |
| The feed says the agent "paused the work that uses AI" | A spend cap was reached: by default $3 of model calls in any 30 days and $25 in any 12 months, so a mistake cannot run up your OpenRouter bill. Letters and deadlines continue. To let it spend more, raise `SPEND_CAP_MONTH_USD` and `SPEND_CAP_YEAR_USD` in `.env` (0 turns a cap off) and start Sepia again. What a real run costs is not measured yet: [costs.md](costs.md). |
