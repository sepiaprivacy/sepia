# Run Sepia for yourself

Sepia can run on your own computer for one person. Letters go out from a mailbox you own, replies come back to it,
and the browser that reads people-search sites and fills in broker forms runs on your own internet connection. This is
`MODE=self`. It is the same code as the hosted service, with no account, no payment and nobody else's server holding
your data.

**One install is for one person.** It has no accounts, one mailbox and one set of letters, all in one name. For a
household, run one install per person on the same computer: see [A household](#a-household).

Read "What works and what does not" before you start. Some things are rough, and this guide says which.

## Just want to see where you are listed?

One command. No mailbox, no model key, no account.

```sh
git clone <repo-url> sepia && cd sepia
scripts/dev.sh --audit
```

Then open <http://localhost:8081> and type your name and where you live. Sepia searches the people-search sites it can
read with plain code (7 today) and shows what it finds: each listing with the reason it may be you, and a screenshot of
up to 3 per site. You answer "Is this you?".

**What it needs**

- Docker, `git`, `openssl` and `curl`, as [below](#what-you-need).
- [uv](https://docs.astral.sh/uv/) and a browser: Google Chrome, Brave, Microsoft Edge or BrowserOS. Sepia opens it in a
  window of its own, with a profile of its own, never yours. Without them it uses the browser inside Docker, says so,
  and reads few sites. `scripts/dev.sh --audit --docker-browser` asks for that.
- About 2 GB of disk: 1.4 GB of images, half a gigabyte for the browser service, and 200 MB for the browser profile and
  the data. Docker needs a few gigabytes more while it builds. The first build takes several minutes; with everything
  downloaded before, it took 1 minute from `git clone` to running. With the browser inside Docker it is 7 GB of images.

**What leaves your computer**

Your name, city and state are typed into the sites that are searched, and so are other names and past cities if you add
them. Like any website you visit, those sites see your internet address. Your birth year, relatives and phone numbers
stay here: they are only compared with what the sites show. Nothing goes to Sepia Privacy, and no AI model is used.

**What it does not do**

It sends no letter and submits no form or opt-out. That is not only hidden in the app: in this mode the API has no way
to send mail or to submit a site's form (`AUDIT_ONLY=1` in `.env`). If you say "Yes, that's me", the answer is kept, and the app
links the site's own opt-out page so you can ask yourself.

**What to expect**

We ran it on a Mac on 2026-12-23 with a made-up person with a very common name, John Smith in Chicago:

- With a browser on the computer it read all 7 sites in each of four runs, in 106 to 146 seconds. An earlier run that
  day read 5 of 7: Sepia looked at two sites before their page had loaded. That is fixed.
- The browser inside Docker read 1 of the 7 (2026-12-22).
- With only the name and place it found 47 listings that could be him, on 6 sites. That is what a common name looks like.
  With a birth year and a past city from the start it found 72 on the same 6 sites, because it also searched the past
  city, and put the ones of the right age first. Two such runs in a row gave the same counts. A rarer name should give a
  much shorter list.
- Nothing went out: after each run the database held no letter, no request, no form, no opt-out and no model call.
- Two of the sites first show a page that checks the browser and goes away by itself. On a very slow connection it can
  take longer than Sepia waits, and the report then says the site was not read. Sepia does not get around such checks.
- Not tested yet: Linux and Windows with a browser on the computer.

Seven sites are not all of them, and "not found" does not prove you are not listed.

**When you want them to remove you**

Fill in a mailbox and a model in `.env` (steps 1 to 3 below), then run `scripts/dev.sh --self --own-browser` (or
`--self` for the browser inside Docker). It is the same install: your details, listings and answers stay. Nothing goes
out before you approve the first letters in the app. **Your approval also starts the opt-outs for the listings you said
are you**, where Sepia can send one. If you had approved before you switched to an audit, they start at once.
`scripts/dev.sh --audit` turns everything but the search off again.

To stop, run `scripts/dev.sh --down`. To remove it, see [Removing everything](#removing-everything).

The rest of this guide is about the full version.

## What leaves your computer

Running it yourself does not mean nothing leaves the machine. This does:

| What | Goes to | Why |
|---|---|---|
| Your legal name, the email addresses you chose, your city and state, in a letter | Each data broker Sepia writes to | That is the request |
| Your name, city and state as a search | The people-search sites Sepia checks | To find your listings |
| Broker replies, your name and details, and images of web pages | **OpenRouter and the model company behind the model you pick**, unless you use a local model (below) | The agent reads replies and fills in forms with a model |
| All mail in and out | Your mail provider | It is your mailbox |

Nothing goes to Sepia Privacy. There is no analytics and no phoning home in this code.

## What you need

- **A computer that is on most of the day.** macOS, Linux or Windows (with WSL 2). 4 GB of free RAM and 15 GB of
  free disk (the images take about 7 GB, and building them needs more). The agent wakes up for new mail and deadlines;
  if the computer sleeps, it catches up when it wakes.
- **Docker Desktop** (macOS/Windows) or Docker Engine with the Compose plugin 2.24+ (Linux).
- **A dedicated mailbox** (strongly recommended, see below).
- **A model**: an OpenRouter API key, or a model server of your own (see below).
- `git`, `openssl` and `curl` (preinstalled on macOS and most Linux).

## 1. Make a mailbox just for this

Brokers will reply, send verification links and sometimes newsletters to whichever address sends the requests. Keep
that out of your personal inbox: create a new address, e.g. `jordan.privacy@fastmail.com`.

Any provider with SMTP and IMAP and app passwords should work:

| Provider | SMTP | IMAP | App password |
|---|---|---|---|
| Gmail | `smtp.gmail.com:465` | `imap.gmail.com:993` | Turn on 2-Step Verification, then <https://myaccount.google.com/apppasswords> |
| Fastmail | `smtp.fastmail.com:465` | `imap.fastmail.com:993` | Settings → Privacy & Security → App passwords (IMAP + SMTP access) |
| iCloud | `smtp.mail.me.com:587` (STARTTLS, `SMTP_SECURE=false`) | `imap.mail.me.com:993` | appleid.apple.com → App-Specific Passwords |

Use an **app password**, never your main password. Sepia only needs this one mailbox. It reads it read-only, and it
ignores (does not store, does not log) any mail that is not about one of your requests or from a known broker.

**Proton Mail** needs Proton Mail Bridge running on the same computer (paid plans). We have not tested it. The
settings that should work on macOS and Windows: `SMTP_HOST=host.docker.internal`, `SMTP_PORT=1025`,
`SMTP_SECURE=false`, `IMAP_HOST=host.docker.internal`, `IMAP_PORT=1143`, `IMAP_SECURE=false`, and the user and password
Bridge shows. Sepia accepts Bridge's self-signed certificate only because that host name is this computer. On Linux,
Bridge listens where a container cannot reach it, so this does not work with Docker there.

## 2. A model

The agent uses a model to read broker replies, decide the next step, and fill in web forms. Letters themselves are
fixed templates; a model never writes legal text.

**OpenRouter (recommended).** Create a key at <https://openrouter.ai/keys>, add a little credit and put the key in
`OPENROUTER_API_KEY`. Leave `AGENT_MODEL`, `AGENT_MODEL_STRONG` and `BROWSER_MODEL` empty to use the defaults.

What it costs is **not measured yet** for a real person from start to finish, so there is no honest number to give
you ([costs.md](costs.md)). What limits it: the agent stops asking the model after `AGENT_MAX_COST_USD` per turn
(default $0.25), sends at most `LETTERS_PER_DAY` first letters (20) and tries at most `FORMS_PER_DAY` web forms (5) a
day. By default it also stops all work that uses a model at $11 of model calls in any 30 days and $40 in any 12
months; letters and deadlines go on. Raise `SPEND_CAP_MONTH_USD` and `SPEND_CAP_YEAR_USD` to let it spend more (0
turns a cap off). People-search scans may use at most 30 percent of each (`SPEND_CAP_SCAN_SHARE`), and searching a site
again waits while replies and forms need the money. The daily check searches a site again about every three months; a scan you
start yourself searches all of them. Set
a spending limit on the key itself at OpenRouter as well.

**A local model.** Set `MODEL_BASE_URL` to any server that speaks the OpenAI chat-completions API: Ollama, LM Studio,
llama.cpp, vLLM. Then no model call goes to OpenRouter.

```ini
MODEL_BASE_URL=http://host.docker.internal:11434/v1   # Ollama on this computer, as seen from Docker
AGENT_MODEL=<a model your server has, e.g. from "ollama list">
BROWSER_MODEL=<a model that can read images, for web forms>
# MODEL_API_KEY=   only if your server asks for a key
```

Be clear about what you give up:

- We have tested this path against a stand-in server only, not against a particular local model. Treat it as
  experimental.
- The agent works by calling tools. Models that do this unreliably (most small ones) end their turn without doing
  anything, or make calls that Sepia's checks reject. Nothing wrong gets sent, because letters are templates and every
  tool call is validated, but less gets done: replies stay unread and follow-ups wait.
- Web forms and model-driven people-search need a model that reads images. Without `BROWSER_MODEL`, web forms fail with
  a message saying so, and brokers that only take a web form are not reached. People-search then keeps to the sites
  plain code can read. `PEOPLE_SEARCH_AI=off` does the same when you do have such a model.
- With one local model, the "second look" at unclear replies uses the same model, so it adds little.
- Give the model a context window of at least 16,000 tokens. The agent's instructions and tool list alone take
  several thousand, and Ollama's default window is smaller than that: the model would silently lose part of them.
- On Linux, Ollama listens on 127.0.0.1 by default, which a container cannot reach. Start it with
  `OLLAMA_HOST=0.0.0.0` only if your firewall keeps other devices out, or run it in a container on the same Docker
  network.
- Spending is reported as $0, since a local model has no price. The spend caps therefore never stop a local
  model, unless you set `BROWSER_STEP_COST_USD` to a price per model step yourself.

## 3. Configure and start

```sh
git clone <repo-url> sepia && cd sepia
scripts/dev.sh --self
```

The first run creates `.env` with self-mode defaults and fresh secrets, then stops and lists what is missing. Open
`.env` and fill in:

```ini
OPENROUTER_API_KEY=sk-or-...          # or MODEL_BASE_URL and AGENT_MODEL for a local model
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

If a password contains `$` or `#`, put it in single quotes: `SMTP_PASS='ab$cd'`. Without them Docker may read part of
it as something else, and the login fails.

Run `scripts/dev.sh --self` again. It builds the containers (several minutes the first time) and prints:

```
  API          http://localhost:8787
  Web app      http://localhost:8081
  Mailbox      working
```

If it prints `Mailbox      NOT working`, the web app shows a card that names the settings to check. Sending (SMTP)
and reading (IMAP) are checked separately, so the card says which one fails.

Open <http://localhost:8081>. There is no sign-in in self mode: the first-run wizard asks for your legal name, the
email addresses brokers may know you by, and your state. Each address you add gets a confirmation link, sent from
your Sepia mailbox (the Sepia mailbox itself needs none). Approve the first letters and the agent starts.

## People-search sites

People-search sites (the ones that show your address and relatives to anyone) take opt-outs through web forms, not
letters. `PEOPLE_SEARCH_MODE` in `.env` decides how far Sepia goes:

| Mode | What happens |
|---|---|
| `dry_run` | Search, match and screenshot only. Nothing is ever sent to a site. |
| `approve` | The default `scripts/dev.sh --self` writes. Sepia shows each listing it found and asks "Is this you?". It submits the opt-out only for listings you confirm. |

Change the value in `.env` and run `scripts/dev.sh --self` again. Two people with the same name are a real risk
here: an opt-out for the wrong person removes a stranger's listing, not yours. The optional details in setup (birth
year, other names, past cities, relatives, phone numbers) exist to tell namesakes apart.

With `approve`, each listing you confirm with "Yes, that's me" gets its opt-out form submitted, the site's
confirmation email is opened, and a later scan reads the listing's own page. This starts once you have approved the
first letters; until then your answer is kept. A listing is shown as gone only when
that page says the record is no longer there. Opt-out forms need a model (`OPENROUTER_API_KEY` or `MODEL_BASE_URL`);
the search on the sites plain code can read does not. Where a site's form lists several people who could be you, or
nothing shows which record the form acted on, Sepia stops and asks instead of guessing.

There is a third mode, `auto`: Sepia submits the opt-out for listings it is sure are you without asking, and asks
only about unclear ones. It is never read from `.env` (written there, it means `approve`). Once you have seen the
matching get your listings right, switch it on for your profile:

```sh
docker compose exec api pnpm --filter @sepia/api people-search mode local auto
```

`mode local default` at the end instead goes back to what `.env` says.

### Use your own browser (recommended)

Many people-search sites turn away the browser inside Docker. In a test on 2026-12-22 the Docker browser could
read 1 of the 7 sites the code-only audit covers; a normal browser on the same computer read all 7. So with the
default setup, expect to see listings from very few sites. (`scripts/dev.sh --audit` uses your own browser by itself
when it can. `--self` only when you ask, as here.)

To use a browser installed on your computer (Chrome, Brave, Edge or BrowserOS), install
[uv](https://docs.astral.sh/uv/) and start Sepia with:

```sh
scripts/dev.sh --self --own-browser
```

This runs the browser service on your computer instead of in Docker, in a visible window, with a profile of its own
(`~/.sepia/browser-profile`, never your normal profile, logins or tabs). `scripts/dev.sh --down` stops it, and
running the command again restarts it with the settings `.env` has now. Its log is `.data/own-browser.log`. On macOS with Docker Desktop, starting it this way and the containers reaching it is
tested (`SMOKE_OWN_BROWSER=1 scripts/smoke-self.sh`). On Linux the script binds the service to Docker's bridge
address so containers can reach it and your network cannot; that path is not tested yet.

The browser service has no password of its own. Never start it on an address other devices can reach. It answers
only when it is addressed as this computer (`localhost`, `127.0.0.1`) or by the names the containers use, so a web
page that points its own domain at your computer is refused. If you reach it by another name or address, list that
in `BROWSER_ALLOWED_HOSTS`.

## A household

One install cannot hold two people. Each person gets a copy of their own: another folder, another mailbox, another
name in Docker and other ports. Do it together with the person, because the letters go out in their name.

For a second person, here called Sam:

```sh
git clone <repo-url> sepia-sam && cd sepia-sam
COMPOSE_PROJECT_NAME=sepia-sam API_PORT=8887 WEB_PORT=8181 BROWSER_PORT=8890 POSTGRES_PORT=5532 scripts/dev.sh --self
```

This writes Sam's name and ports into Sam's `.env`, with keys of its own, and lists what is missing. Fill in Sam's
mailbox and a model as in step 3, then run the plain command in that folder:

```sh
scripts/dev.sh --self
```

Sam's web app is then on <http://localhost:8181> and yours stays on <http://localhost:8081>. For a third person choose
another name and four other free ports. What to know:

- Everything is separate: database, files, keys, letters, spend caps. One install does not accept the other's token
  or web app. But anyone who uses this computer can open both web apps, because there is no sign-in.
- Do not share a mailbox between two people. Both installs would read it, and brokers would mix the two up.
- Installs may share an OpenRouter key or a local model. Each one counts its own spending.
- In each folder, `scripts/dev.sh` and `docker compose` work on that person's install only. The name must not change
  later: the data stays under the old one.
- Each install uses about half a gigabyte of memory while idle, and more while its browser works. The second one needs
  little extra disk, because the images share most of their content.
- With `--own-browser`, also give each install its own `OWN_BROWSER_PORT` in `.env` (the first uses 8791). Each gets a
  browser profile of its own (`~/.sepia/browser-profile-sepia-sam`).

If you forget the name, the start script stops and says which folder the running install belongs to. It does not touch
that install. We have run two installs side by side this way on macOS, from setup to a recorded reply, and removed one
while the other kept working. With `--own-browser` we have run only one at a time.

## Day to day

```sh
scripts/dev.sh --self          # start (safe to run again; it only rebuilds what changed). An audit: --audit
scripts/dev.sh --down          # stop (your data stays)
docker compose logs -f api     # what the agent is doing
```

Containers restart on their own after a reboot once Docker is running (`restart: unless-stopped`). On macOS, enable
"Start Docker Desktop when you sign in". The own-browser service does not restart by itself: run
`scripts/dev.sh --self --own-browser` again after a reboot.

## When something fails

- **A letter bounces.** Your mail provider writes a failure notice to the mailbox. Sepia reads it, marks the letter
  as bounced and moves that broker to its web form (or closes the request if it has none). You see it on the
  request's timeline.
- **The mailbox stops working** (changed password, IMAP turned off). After three failed mail checks a "Needs you"
  card appears on the dashboard with the settings to check. A wrong sending (SMTP) setting is found when Sepia
  starts and gets the same card. The card stays while the mailbox does not work: if you tap "Got it", it comes back
  within a minute. It closes by itself when the mailbox works again. Sepia tries the login again every 15 minutes;
  after you change `.env`, run `scripts/dev.sh --self` to apply it.
- **A web form does not go through.** Sepia tries it again on later days, a few rounds in all. Then the request
  goes on by letter where the broker takes email. Where it does not, the request is marked as one Sepia could not
  finish, with the reason, and `docker compose exec api pnpm --filter @sepia/api removals stuck` lists it. You are
  not asked to fill in a broker's form yourself.
- **A broker does not answer.** The deadline engine sends the follow-ups by itself. Each request's timeline shows
  what was sent and when.

## Updating

Versions are listed in [CHANGELOG.md](../CHANGELOG.md), which calls out security fixes and new settings. Releases
are tagged `vMAJOR.MINOR.PATCH`, starting with `v0.1.0`; until you see a tag, follow `main`. Corrections to the
broker list ship as code too, so an install that is never updated slowly goes stale.

```sh
cd sepia
docker compose exec -T postgres pg_dump -U sepia -Fc sepia > sepia-$(date +%F).dump   # back up first
git fetch --tags && git checkout <the new tag>      # or: git pull, to follow main
scripts/dev.sh --self                               # add --own-browser if you use it
```

The start script rebuilds the images, the API applies database migrations when it starts, and the script tells you
if `.env.example` has settings your `.env` does not (they use their defaults until you add them). Watch the
repository's releases on GitHub to hear about new versions.

Docker keeps the old images after an update. `docker image prune` removes the ones nothing uses, of every project on
this computer.

To go back, check out the old tag and restore the dump you made before the update, as below. Migrations only go
forward.

## Back up

- `.env` holds `ENCRYPTION_KEY`. Personal details in the database are encrypted with it. **Losing it means losing
  that data.** Keep a copy somewhere safe, apart from the database.
- The database: `docker compose exec -T postgres pg_dump -U sepia -Fc sepia > sepia-$(date +%F).dump`
- The files (raw mail, screenshots), while Sepia runs:
  `docker compose exec -T api tar -C /data -cf - files > sepia-files-$(date +%F).tar`

The personal details in both are encrypted with that key, but the database shows in plain text which brokers you wrote
to. Keep both somewhere safe, outside the project folder.

To restore both, with the same `.env` in place:

```sh
scripts/dev.sh --down
docker compose up -d --wait postgres
docker compose exec -T postgres dropdb -U sepia --force sepia     # deletes what is in the database now
docker compose exec -T postgres createdb -U sepia sepia
docker compose exec -T postgres pg_restore -U sepia -d sepia < sepia-<date>.dump
scripts/dev.sh --self
docker compose exec -T api tar -C /data -xf - < sepia-files-<date>.tar   # raw mail, screenshots, how far the mailbox was read
docker compose restart api
```

## Removing everything

In the web app, Settings → Delete my account → "Delete everything on this computer" removes your profile, requests,
mail and screenshots from the database and the files volume. To remove the install itself:

```sh
scripts/dev.sh --down
docker compose --profile self down -v        # deletes the database and files volumes. There is no undo.
docker image rm sepia-api:local sepia-browser:local sepia-web:local
rm -rf ~/.sepia/browser-profile              # the own-browser profile, if you used it
cd .. && rm -rf sepia                        # the code and .env
```

For an install with a name of its own, the images and the profile carry it: `sepia-sam-api:local`,
`~/.sepia/browser-profile-sepia-sam`. Removing one install leaves the others alone. Docker also keeps a build cache of
several gigabytes. `docker builder prune` clears it, for every project on this computer.

BrowserOS can leave a small helper program (`browseros-claw-server`) running after its window closes. It ends when you
restart the computer.

Deleting the install does not withdraw requests already sent, and brokers that deleted your data may collect it
again later. Delete the mailbox at your mail provider last, once replies have stopped.

## Privacy and safety

- Every port listens on `127.0.0.1` only. Other devices on your network cannot reach the API, the web app or the
  database.
- There is no sign-in, so the API protects itself another way: every request must carry a local token
  (`SELF_API_TOKEN` in `.env`, generated on first run and built into the web app), must be addressed to this
  computer by name, and must not come from another website. A web page you visit cannot read or drive your Sepia.
  The web image contains that token, so do not push it to a registry. Other user accounts on the same computer can
  reach `127.0.0.1` too; anyone who can read your `.env` can use the API.
- The browser container opens untrusted sites. It gets only the model settings and browser settings, never the
  mailbox password, the database or the encryption key, it runs with every Linux capability dropped, and in self
  mode it refuses addresses on your own computer and network.
- What goes to OpenRouter is sent with the rules "no data collection" and "zero data retention only". Set
  `OPENROUTER_PROVIDERS` in `.env` to allow only providers you choose. With `MODEL_BASE_URL` nothing goes to
  OpenRouter at all.
- Your data lives in Docker volumes on this computer (`sepia_pgdata` and `sepia_files`, or your install's own name in
  front). Personal details are
  encrypted in the database with `ENCRYPTION_KEY`.
- The agent sends legal requests in your name, only from fixed templates, and never uploads ID documents.

## What works and what does not

| | Self mode today |
|---|---|
| Letters to brokers by email, replies, deadlines, follow-ups | Works. Tested end to end against a local mail server; not yet measured with a real mailbox over months. |
| Bounced letters and a broken mailbox | Noticed and shown in the app. Sending is checked by logging in when Sepia starts and every 15 minutes while something is wrong, not by sending a test message. |
| Broker web forms | Work when the site lets the browser in. Many forms ask for a human; with `--own-browser` you can pass that check in the window yourself. A form that never goes through ends by letter, or on the `removals stuck` list. |
| People-search audit | Works with your own browser: 7 of 7 sites in our test. From the Docker browser 1 of 7. |
| People-search opt-outs | In testing. Use your own browser. |
| A local model | Wired and tested against a stand-in server, in the same Docker network and on the computer itself (macOS). No particular local model is tested. |
| More than one person | One install, one person. A household runs [one install per person](#a-household), which is tested with two. |
| iPhone and Android apps | Not for self mode. Web app only. |
| Proton Mail | Not tested. |
| Linux with `--own-browser` | Not tested. |

## Troubleshooting

| Problem | Fix |
|---|---|
| `port is already allocated` | Something else uses 5432, 8787, 8790 or 8081. Set `POSTGRES_PORT`, `API_PORT`, `BROWSER_PORT` or `WEB_PORT` in `.env`, then run `scripts/dev.sh --self` again. It changes the addresses in `.env` to match and rebuilds the web app. |
| "The Docker project 'sepia' belongs to the copy of Sepia in ..." | Another folder on this computer already runs an install with this name. Start it from there, or give this one its own name and ports: [A household](#a-household). |
| "Docker already holds a Sepia database" | There is data under this name, but no `.env` here. It may belong to another person's install that is stopped now. If this install is for someone else, give it its own name and ports: [A household](#a-household). If the data is yours, put that install's `.env` back: its data can only be read with the key in it. Only if you are sure nobody needs the data, delete it with `docker compose --profile self down -v`. There is no undo. |
| "This folder is a copy of the install in ..." | The folder was copied with its `.env`, so both would use one database. For another person, delete `.env` in the copy and follow [A household](#a-household). If you moved your install, move the old folder away and start again. |
| The web app says the request did not carry the local token | Start it with `scripts/dev.sh --self`, which builds the token into the web app. If you changed `SELF_API_TOKEN`, run it again. |
| Gmail: `Username and Password not accepted` | Use an app password, and make sure 2-Step Verification is on. Put a password with `$` or `#` in single quotes in `.env`. |
| "Sepia cannot use your mailbox" card | It names the settings. `docker compose logs api \| grep 'mailbox problem'` shows the same. Some providers need IMAP enabled in their settings. |
| Adding an email address says the confirmation could not be sent | Sepia could not send from your mailbox. Check `SMTP_*`, then add the address again. |
| Forms keep failing | Check `docker compose logs browser`. Try a stronger `BROWSER_MODEL`. A form that keeps failing stops after a few rounds: the request goes on by letter where the broker takes email, and otherwise `docker compose exec api pnpm --filter @sepia/api removals stuck` lists it with the reason. |
| A people-search scan finds almost nothing | Expected with the Docker browser. Use `--own-browser`. |
| The report lists dozens of people who are not you | Many people share your name. Add your birth year (it rules out other ages), past cities, relatives and phone numbers under "Add details". The listings are judged again at once. |
| "This install is an audit only" | You started it with plain `scripts/dev.sh`, which is for developing. Use `--audit`, or `--self` for everything. |
| The feed says the agent "paused the work that uses AI" | A spend cap was reached: by default $11 of model calls in any 30 days and $40 in any 12 months, so a mistake cannot run up your OpenRouter bill. Letters and deadlines continue. To let it spend more, raise `SPEND_CAP_MONTH_USD` and `SPEND_CAP_YEAR_USD` in `.env` (0 turns a cap off) and start Sepia again. What a real run costs is not measured yet: [costs.md](costs.md). |
