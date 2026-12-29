# Deploying

Production is one Lightsail instance running `docker-compose.prod.yml`: Caddy (HTTPS, web app), api, browser,
postgres and a backup container. The api and browser images are the same ones you run locally. Every push to `main`
runs the checks, and only when they pass builds the images, pushes them to GHCR and restarts the server.

```
 push to main ──▶ GitHub Actions ──checks──▶ build ──▶ ghcr.io/<owner>/<repo>-{api,browser,web,backup}:<sha>
                         │   (ci.yml)
                         └─ssh──▶ Lightsail /opt/sepia/deploy.sh <sha> ──▶ docker compose pull && up -d
```

**The checks** (`.github/workflows/ci.yml`): type check, every unit test against a Postgres service, the browser
service's tests, shellcheck, `scripts/check-compose.sh` and a backup-and-restore drill. They run on every pull
request and every branch push too. A failed check, build or deploy fails the workflow and GitHub emails whoever
pushed. To make the checks binding for everyone, protect `main` (Settings → Branches → add a rule: require a pull
request and the status checks `type check and unit tests`, `browser service tests` and `compose, shell scripts and
the backup drill`). That setting lives in GitHub, not in this repository.

If a new release does not come up healthy, `deploy.sh` starts the release that was running before and exits with
an error. The database is not rolled back.

## First deploy

1. **AWS and DNS:** [aws-setup.md](aws-setup.md) steps 1–3. `tofu output server_ip` is the server.
2. **Server bootstrap.** OpenTofu ran `deploy/bootstrap.sh` on first boot. Check, or run it by hand on a server you
   created yourself:
   ```sh
   ssh -i ~/.ssh/sepia ubuntu@<ip> 'docker --version && swapon --show && sudo ufw status'
   # by hand: scp deploy/bootstrap.sh ubuntu@<ip>: && ssh ubuntu@<ip> sudo bash bootstrap.sh
   ```
3. **Secrets on the server.** Start from `deploy/production.env.example`, paste in
   `tofu -chdir=infra/tofu output -raw env_file`, and fill the rest:
   ```sh
   openssl rand -hex 24      # POSTGRES_PASSWORD
   openssl rand -hex 32      # BETTER_AUTH_SECRET
   openssl rand -base64 32   # ENCRYPTION_KEY — also store it in your password manager
   openssl rand -hex 32      # BACKUP_PASSPHRASE — required; store it in your password manager too
   scp production.env ubuntu@<ip>:/opt/sepia/.env
   ssh ubuntu@<ip> chmod 600 /opt/sepia/.env
   ```
   Staging first: set `MAIL_REDIRECT_TO=you@yourmail` so no letter reaches a broker.
   Set `OPERATOR_EMAIL` to the address that should hear when something breaks (see "When something is wrong").
4. **GitHub settings** (repository → Settings → Secrets and variables → Actions):

   | Kind | Name | Value |
   |---|---|---|
   | Variable | `API_HOST` | `api.example.com` (baked into the web build as `EXPO_PUBLIC_API_URL`) |
   | Variable | `DEPLOY_ENABLED` | `true` (until set, the workflow only builds and pushes images) |
   | Variable | `DEPLOY_USER` | optional, default `ubuntu` |
   | Secret | `LIGHTSAIL_HOST` | the static IP |
   | Secret | `LIGHTSAIL_SSH_KEY` | private key matching `ssh_public_key` (contents of `~/.ssh/sepia`) |
   | Secret | `LIGHTSAIL_KNOWN_HOSTS` | required: output of `ssh-keyscan -t ed25519 <ip>`, after comparing its fingerprint with the one in the Lightsail console. The deploy job stops without it: it will not send the deploy key to a server it cannot identify |

   The workflow uses the built-in `GITHUB_TOKEN` to push to GHCR and to pull on the server for the length of the
   deploy; no registry secret is needed. Create a GitHub environment named `production` if you want manual approval
   before each deploy.
5. **Push to `main`** (or run the workflow by hand: Actions → deploy → Run workflow). Caddy gets the certificates on
   the first request; `https://api.<domain>/api/health` should answer within a minute.
6. **SNS subscription:** [aws-setup.md](aws-setup.md) step 5.

## Switching outbound to Postmark

SES denied production sending, so letters and customer email go out through Postmark's HTTP API, while SES keeps
**receiving** (receipt rule → S3 → SNS → `/api/inbound/ses`; the SES sandbox limits only sending). The two halves are
set apart: `MAIL_DRIVER=ses` receives, `MAIL_OUTBOUND_DRIVER=postmark` sends. Inbound authenticity checks are
unchanged, and mailboxes, MX and the SES receipt rule stay as they are.

**One server, two transactional streams.** Broker letters (`mail.sepiaprivacy.com`) go on a stream called
`broker-letters`; customer email (`notify.sepiaprivacy.com`: sign-in links, invites) on the server's default
`outbound` stream. In Postmark, each stream has its own suppression list, statistics and webhooks, and can be paused
on its own, so a broker that marks letters as spam never suppresses or pauses customer sign-in mail. Domain
reputation is kept apart by the domains themselves (each has its own DKIM key and Return-Path). Postmark describes
servers as folders for organizing sending (separate tokens and stats), and two transactional streams share the
transactional sending pool whether they sit on one server or two, so a second server adds no reputation isolation.
If you still want one (separate token, separate billing view), set `POSTMARK_NOTIFY_SERVER_TOKEN`; nothing else
changes.

**What is kept from the SES driver:** our own Message-ID (sent as a custom header with `X-PM-KeepID: true`; Postmark
documents custom Message-IDs, and step 6 checks that it really keeps it), `In-Reply-To`/`References`, plain text
only, `TrackOpens: false`, `TrackLinks: None`, the same sender-domain check, `MAIL_REDIRECT_TO`.

**Bounces.** A hard bounce or invalid address reported by Postmark's webhook, or a send Postmark refuses because the
recipient is inactive (error 406, after an earlier bounce or spam complaint), marks the broker's address dead:
`core.transition()` moves the request to the broker's web form, or closes it as bounced. Soft bounces, spam
complaints and deliveries are added to the request's timeline. HTTP 429 is retried with backoff.

### DNS records Postmark asks for

Add each domain under **Sender Signatures → Domains** in Postmark; its DNS Settings page shows the exact values.
They have this shape:

| Domain | Record | Name | Value | OpenTofu variable |
|---|---|---|---|---|
| `mail.sepiaprivacy.com` | TXT (DKIM) | `<selector>pm._domainkey.mail.sepiaprivacy.com` | `k=rsa;p=MIGf…` (from Postmark) | `postmark_dkim["mail.sepiaprivacy.com"]` |
| `mail.sepiaprivacy.com` | CNAME (Return-Path) | `pm-bounces.mail.sepiaprivacy.com` | `pm.mtasv.net` | `postmark_return_path_domains` |
| `notify.sepiaprivacy.com` | TXT (DKIM) | `<selector>pm._domainkey.notify.sepiaprivacy.com` | `k=rsa;p=MIGf…` (from Postmark) | `postmark_dkim["notify.sepiaprivacy.com"]` |
| `notify.sepiaprivacy.com` | CNAME (Return-Path) | `pm-bounces.notify.sepiaprivacy.com` | `pm.mtasv.net` | `postmark_return_path_domains` |
| `sepialetters.com` (later) | TXT (DKIM), CNAME (Return-Path) | the same two, on `sepialetters.com` | from Postmark | the same variables; listed in `tofu output dns_records`, created by hand until the zone is managed here |

The Return-Path host must be entered in Postmark as `pm-bounces` (Domains → Return-Path → Edit) for the CNAME to
verify. The custom Return-Path makes SPF pass and align with the From domain under DMARC's relaxed alignment
(`aspf=r`), so no SPF change is needed; the existing `include:amazonses.com` records and the SES MAIL FROM records stay
for SES. Both variables are empty by default, and a plan without them changes no resources.

```hcl
# infra/tofu/terraform.tfvars (not committed)
postmark_dkim = {
  "mail.sepiaprivacy.com"   = { selector = "20261221123456pm", value = "k=rsa;p=MIGf..." }
  "notify.sepiaprivacy.com" = { selector = "20261221123457pm", value = "k=rsa;p=MIGf..." }
}
postmark_return_path_domains = ["mail.sepiaprivacy.com", "notify.sepiaprivacy.com"]
```

### Switch-over, step by step

1. **Postmark account:** create the server (e.g. `sepia-production`), and in it a **Transactional** stream with the
   ID `broker-letters`. The default `outbound` stream carries customer email. Request account approval: until
   Postmark approves it, the server only sends to addresses on your own verified domains.
2. **Domains:** add `mail.sepiaprivacy.com` and `notify.sepiaprivacy.com` under Sender Signatures → Domains, set the
   Return-Path to `pm-bounces` on each, and copy their DKIM selector and value into `terraform.tfvars` as above.
3. **DNS:** `tofu -chdir=infra/tofu plan` should show only the new `aws_route53_record.this["pm-…"]` records (or
   create them at your DNS provider from `tofu output dns_records`). Apply, then press **Verify** for DKIM and
   Return-Path in Postmark until both are green.
4. **Webhook secret:** `openssl rand -hex 24`. In Postmark, on the `broker-letters` stream → Webhooks → Add webhook:
   URL `https://api.sepiaprivacy.com/api/mail/postmark`, HTTP Auth username `postmark`, password the secret; events
   **Bounce**, **Spam Complaint** and **Delivery** (leave Open and Click off). Add a second webhook on `outbound` with the same
   URL and password, for **Bounce** and **Spam Complaint**: only then does progress email stop for an address that bounces or
   reports it as spam, and only then does the app say so. A stream made for updates (`POSTMARK_UPDATES_STREAM`) needs the same one.
   An event that matches neither a letter nor a customer is acknowledged and changes nothing.
5. **Server `.env`** (`/opt/sepia/.env`; never in the repo or OpenTofu). Keep `MAIL_DRIVER=ses` and the SES lines,
   and add:
   ```sh
   MAIL_OUTBOUND_DRIVER=postmark
   POSTMARK_SERVER_TOKEN=<Server → API Tokens>
   POSTMARK_LETTERS_STREAM=broker-letters
   POSTMARK_NOTIFY_STREAM=outbound
   POSTMARK_WEBHOOK_SECRET=<the secret from step 4>
   MAIL_REDIRECT_TO=you@yourmail   # first, so no letter reaches a broker while you check
   ```
   Then `./deploy.sh`. In cloud mode the API refuses to start with `MAIL_OUTBOUND_DRIVER=postmark` and no token or
   a secret shorter than 24 characters.
6. **Check Message-ID and threading** from your laptop, with the same token, before any broker gets a letter. The
   test sends one message to Postmark's black-hole address and reads the raw message back from Postmark:
   ```sh
   POSTMARK_LIVE_TEST=1 POSTMARK_SERVER_TOKEN=… MAIL_DOMAIN=mail.sepiaprivacy.com \
     pnpm vitest run packages/mail/test/postmark.live.test.ts
   ```
   If it fails on `Message-ID`, Postmark rewrote our header: stop here, because broker replies would not thread.
7. **Staging round trip:** sign in (magic link from `notify.`), let a letter go out (redirected to you), reply to it
   from your mailbox and check that the reply is matched to the request. In Postmark → Activity, the letter shows on
   `broker-letters` and the webhook delivery shows as 200.
8. **Go live:** remove `MAIL_REDIRECT_TO`, `./deploy.sh`. Letters go to brokers from then on: hold them first
   ("Stop outgoing letters at once") if they should not yet.

**Roll back:** empty `MAIL_OUTBOUND_DRIVER` and `./deploy.sh`; SES sends again (once it is out of the sandbox).

**Marketing email** (opt-in product updates) uses a third stream on the same server, the **Broadcast** stream
`product-updates`, from `news.sepiaprivacy.com`. Its webhook (Bounce, Spam Complaint, Subscription Change) points at the
same URL with the same secret. Setup, sending and the legal checklist: [marketing.md](marketing.md).

## Everyday operations

All on the server, in `/opt/sepia`:

```sh
alias dc='docker compose --env-file .env --env-file release.env -f docker-compose.prod.yml'
dc ps                              # status and health
dc logs -f --tail 100 api          # logs (rotated: 10 MB × 5 per container)
dc exec -T api pnpm -s --filter @sepia/api ops status   # health check and the hold switch ("When something is wrong")
./deploy.sh                        # re-deploy the current release (e.g. after editing .env)
./deploy.sh <older-commit-sha>     # go back to an earlier release ("Releasing, and going back")
dc exec postgres psql -U sepia # database shell
docker stats --no-stream           # memory per container
```

`./deploy.sh` pulls from GHCR. Packages are private by default, and the workflow logs the server out after each deploy, so by hand
nothing can be pulled. For a release whose images are all on the server that does not matter: the script says so and goes on with
those. The running release and the one before it are always there. For an older one `docker login ghcr.io` first, with a personal
access token that has `read:packages`, or make the packages public (GitHub → Packages → package settings).

Images are tagged with the commit SHA and `latest`. `release.env` on the server records which SHA is running, and `previous.env`
which ran before it: its images are never cleaned up, however old they are.

## Releasing, and going back

A push to `main` deploys by itself, so everything that must be true before a release has to be true before the merge.

**Before the merge**

1. Every workflow is green on the exact commit that is merged. `deploy.yml` runs `ci.yml` alone: what `checks`, `mobile`, `infra-check`
   and `self-host-smoke` would have said is not asked again.
2. Compare the server's `.env` with `deploy/production.env.example` of the new release. A line in `.env` wins over a new default in the
   code. Change the file now and restart nothing: the deploy reads it. Keep a copy of the old one on the server.
3. Repository variables that go into the site. When the terms or the privacy policy changed in substance, `PUBLIC_LEGAL_EFFECTIVE` is the
   day of the release, and people who have an account are told first.
4. The email plan has room: `ops status` prints how many went out this month.
5. Take a backup and see it finish: `dc run --rm backup now`.
6. For a release that changes letters or forms, hold them so that none is cut in half: `ops hold-letters on "release"`, and wait two
   minutes. The hold is in the database and lasts through the deploy.
7. Pick a time after the daily jobs (they run between 03:00 and 16:30 UTC). Merge with a merge commit, not a squash: one revert undoes it.

**During it** Postgres keeps running. The site and the app are away for seconds, the API while the old one stops (up to 60 seconds) and the
new one migrates and starts. Mail that arrives in between is delivered again. A release that is not healthy within 180 seconds is taken
back by the script.

**Right after it**: the workflow is green, `https://api.<domain>/api/health` says `"ok":true` and `"email":"ok"`, `dc ps` shows every
container healthy, `ops status` has no new alert, `dc logs --since 15m api` has no errors. A browser that was signed in still is, and a
new sign-in link arrives. Then `ops hold-letters off`: the turns that waited are queued again.

**Go back**, when something is wrong that a setting cannot fix:

```sh
dc exec -T api pnpm -s --filter @sepia/api ops hold-letters on "rollback"
cat previous.env                        # the release that ran before
./deploy.sh <that sha>
```

If its images are gone, run that commit's deploy again on GitHub: `gh run rerun <run id>`, possible for 30 days. It tests, builds and
deploys the old commit, the site and the compose file too. **The database stays as it is.** Migrations only add, and the older release runs
on them. Never restore a backup for a rollback: it would lose letters and replies. Put back the lines of `.env` and the repository
variables that belong to the old release, look as above, and let letters go.

Then make `main` match what runs: `git revert -m 1 <merge commit>` in a pull request. Until that is merged, the next push to `main`
brings the new release back. To release it later, revert the revert.

## Waitlist

Until sign-ups open, Sepia runs behind a waitlist. Two switches, both on in production by default:

| Switch | Where | Effect |
|---|---|---|
| `WAITLIST_MODE=on` | server `.env` (API) | No new account is created by any method (magic link or Google); an address without an account gets no sign-in email; existing accounts sign in as usual. `GET /api/waitlist/status` says `"open": false`, so the app's /register shows the waitlist form. |
| `PUBLIC_WAITLIST=true` | site build arg (repository variable `PUBLIC_WAITLIST`, default `true`) | Every "Free audit", "Run free audit" and plan CTA on sepiaprivacy.com opens the waitlist form; "Sign in" is hidden. With `false` there is no waitlist page, form or sentence on the site. |

Sign-ups go to `POST /api/waitlist` (one encrypted row per address, deduped by a keyed hash; `SITE_ORIGIN` sets which
site origins may call it). No email is sent to people on the list yet: outbound email is in test mode. The hook for a
"you're on the list" email is marked in `apps/api/src/waitlist.ts`.

On the server (or anywhere with `DATABASE_URL` and `ENCRYPTION_KEY`):

```sh
dc exec api pnpm --filter @sepia/api waitlist count               # totals, by plan and by source
dc exec api pnpm --filter @sepia/api waitlist list 20             # the 20 oldest
dc exec api pnpm --filter @sepia/api waitlist export /tmp/wl.csv  # every row (file 0600, addresses in the clear)
dc cp api:/tmp/wl.csv . && dc exec api rm /tmp/wl.csv             # copy it off, then delete it on the server
dc exec api pnpm --filter @sepia/api waitlist invite 50           # mark the 50 oldest invited (sends nothing yet)
dc exec api pnpm --filter @sepia/api waitlist remove a@example.com  # a deletion request by email
```

Deleting an account also deletes the waitlist row of its sign-in address.

**Legal identity:** the terms and the privacy policy take the company's name, its postal address and their effective
date from three repository variables, `PUBLIC_LEGAL_ENTITY`, `PUBLIC_LEGAL_ADDRESS` (one line) and
`PUBLIC_LEGAL_EFFECTIVE` (`YYYY-MM-DD`). They are build arguments of the web image and are never written into the
repository. While the waitlist is on they may be empty, and both pages then carry a notice that they are not in force
yet. Once `PUBLIC_WAITLIST=false`, the site build fails with a message naming the missing variable: nobody signs up
under terms that name no company.

The API holds the same line on its side, because `WAITLIST_MODE` is the switch that really creates accounts: in cloud
mode it refuses to start with `WAITLIST_MODE=off` until `COMPANY_POSTAL_ADDRESS` (the company's legal name and postal
address) is set in `/opt/sepia/.env`. The full list of what it refuses is in "Open sign-ups" below.

### Open sign-ups

What opens: anybody makes an account and gets the free audit. An access code gives a plan, free, for a set time. Plans
cannot be bought until RevenueCat is set up, and the site and the app say so. Letters can wait: with the hold on,
nothing goes to a broker, and what was approved is queued and starts by itself when the hold ends.

Names only below; values go in `/opt/sepia/.env` or in GitHub → Settings → Variables, never in the repository. `dc` is
the alias from "Everyday operations". Keep the order. First deploy this release with the settings you have: an older one
does not start with the settings below, so it could not be rolled back to.

1. **Email can reach everybody.** The Postmark account is approved (before that it sends only to your own domains), and
   its plan has room for sign-in and account email, and for up to `LETTERS_PER_DAY` letters a day for every person with
   a plan once letters go out. Marketing email is not in `MAIL_PLAN_PER_MONTH`: if
   it shares the plan, set that number lower.
2. **Hold the letters first:** `dc exec -T api pnpm -s --filter @sepia/api ops hold-letters on "not started yet"`, and
   check that `ops status` says ON HOLD. To be safe across a restore, put `OUTBOUND_PAUSED=1` in `.env` as well.
3. **Server `.env`:**
   - `MAIL_REDIRECT_TO` empty. With sign-ups open the API refuses to start with it: sign-in links would go to one address.
   - `BILLING_MODE=live`. Leave `REVENUECAT_SECRET_KEY` and `REVENUECAT_WEBHOOK_AUTH` both empty until there is a store.
   - `COMPANY_POSTAL_ADDRESS`, `OPERATOR_EMAIL`, `MAIL_PLAN_PER_MONTH` (what the Postmark plan includes).
   - `PEOPLE_SEARCH_AI` empty or `paid`.
   - `WAITLIST_MODE=off`.
4. **GitHub variables:** `PUBLIC_LEGAL_ENTITY`, `PUBLIC_LEGAL_ADDRESS`, `PUBLIC_LEGAL_EFFECTIVE` (the site build fails
   without all three), `PUBLIC_LETTERS_HELD=true` (the site says that letters have not started), then
   `PUBLIC_WAITLIST=false`. `EXPO_PUBLIC_WAITLIST` and `REVENUECAT_WEB_KEY` empty.
5. **Deploy:** run the deploy workflow, so the site and the app are rebuilt and the API starts with the new `.env`. A
   setting that is missing or unsafe stops the API: `dc logs api` names it. Fix `.env` and run `./deploy.sh`.
6. **Look:** `https://api.<domain>/api/waitlist/status` says `{"open":true,"plans":"code"}`. Sign up with an address that
   has no account. `ops status` still says ON HOLD.
7. **Codes:** `dc exec -T api pnpm -s --filter @sepia/api codes create --people 1 --uses 10 --days 90 --label friends`.
   It prints the code and a link, once ([billing.md](billing.md#access-codes)). **A code's days run while letters are
   held**: 90 days used during a 60-day hold leave 30 days of removal. Give enough days to cover the hold, or hand codes
   out when letters are about to start.

**Start the letters** (separately, whenever you are ready): take `OUTBOUND_PAUSED=1` out of `.env` and `./deploy.sh`, then
`ops hold-letters off`. Everything queued goes out at the daily pace, and Home stops saying that letters have not started.
Then set `PUBLIC_LETTERS_HELD=false` and run the deploy workflow, so the site stops saying it too.

**Close sign-ups again:** `WAITLIST_MODE=on` in `.env` and `./deploy.sh`. From that moment no new account is made;
people who have one sign in as before, and their plans and codes go on. Then `PUBLIC_WAITLIST=true` and the deploy
workflow, so the site shows the waitlist again. To stop the codes too: `codes disable <code id>` for each.

**Progress email** to customers is off until you turn it on: docs/customer-updates.md "Switching it on".

What the operator hears: the health check emails `OPERATOR_EMAIL` when four fifths of `MAIL_PLAN_PER_MONTH` are used (from
there progress email waits, and from nine tenths letters to brokers do, and only letters, so that sign-in links keep room) and
when the provider refuses to send. In the second case that email may not arrive either (an account that is not approved
yet can write to your own domains and to nobody else, and that does not clear the alert): `/api/health` then says
`"email":"refused"`, so have your outside monitor alert when the answer does not contain `"email":"ok"`. A phone that is
signed in to the app with `OPERATOR_EMAIL` is notified too (once there is a phone app).

### The investigator and web search

Both are off until you turn them on (docs/ARCHITECTURE.md "The investigator").

1. Deploy. The migration only adds columns and one table.
2. `INVESTIGATOR=shadow` for a few days, if you want to compare first: it costs model money and visits nothing. Look for "shadow
   round done" in the API log.
3. `INVESTIGATOR_ALLOW=<your own address>` runs it for one account while everybody else keeps today's scans. Then `INVESTIGATOR=on`.
4. For web search: set the workflow variable `PUBLIC_WEB_SEARCH_ENGINES=Google,Startpage` and deploy the site, so that the privacy
   policy names them. Read the engines' terms first: Google's do not allow automated searches. Do you have customers already? The policy
   promises to tell them before a significant change takes effect: write to them, and give them time to turn it off. Then `WEB_SEARCH=on`.
   It is on for everybody with removal until they turn it off under Information. A no from before stays a no, and cards that still ask are closed
   with a note when the service starts. Setup says it in one sentence. The free audit asks no engine.

Turning a switch off again needs a restart, which ends the rounds that were open. The daily run then searches in the ordinary way. `INVESTIGATOR=off` leaves
it on for the accounts in `INVESTIGATOR_ALLOW`. To stop it for everybody at once, without a restart:

```sh
dc exec -T api pnpm -s --filter @sepia/api ops investigator stop "why"
```

No step begins after that, waiting steps are called off and open rounds end. A form the browser is filling at that moment ends by itself (some minutes
at most). Searches and removals go on without the investigator. It stays stopped over restarts and updates until `ops investigator start`. It does not hold letters or
forms: that is `ops hold-letters on`.

## The phone apps

The iPhone and Android apps are built by EAS, not by this workflow (`apps/app/README.md` "Store builds"). They call the same API.
Four things about them are set in `/opt/sepia/.env`. All may stay empty, and nothing breaks:

| Setting | Read by | What it does |
|---|---|---|
| `APPLE_TEAM_ID` | caddy | The 10-character team id (developer.apple.com → Membership). Serves `/.well-known/apple-app-site-association` on the app host, so the installed iPhone app opens sign-in links and invites by itself |
| `ANDROID_CERT_SHA256` | caddy | The SHA-256 fingerprint of the **app signing key** (Play Console → Test and release → App integrity → App signing), as `AA:BB:…`. Serves `/.well-known/assetlinks.json` |
| `APP_MIN_VERSION_IOS`, `APP_MIN_VERSION_ANDROID` | api | The oldest version still answered, like `1.2.0`. An older app shows "Update the app to go on." |
| `APP_STORE_URL`, `PLAY_STORE_URL` | api | Where its button leads |

Then `docker compose --env-file .env --env-file release.env -f docker-compose.prod.yml up -d` (a changed value recreates the
container). Check:

```sh
curl -i https://app.<domain>/.well-known/apple-app-site-association   # 200 and JSON with your team id; 404 while it is not set
curl -i https://app.<domain>/.well-known/assetlinks.json
```

Do this **before** the first build people install: a phone reads the file when the app is installed and when it is updated,
and [seldom in between](https://docs.expo.dev/linking/ios-universal-links/). Until it is set, links open in the browser, which offers the app.

The app host in `apps/app/app.json` (`associatedDomains`, `intentFilters`) is `app.sepiaprivacy.com`. If you host this for other
people, change it there, with the bundle id and package, and in `deploy/Caddyfile`.

**Raising the minimum version** locks people out until they update. Do it only when an API change breaks an old app, after the
new version has been in both stores for a while.

## Backups

The `backup` container runs `pg_dump` every night at 03:17 UTC (`BACKUP_SCHEDULE`), encrypts the dump with
`BACKUP_PASSPHRASE` (AES-256) and streams it to `s3://<files bucket>/backups/sepia-<timestamp>.dump.enc`. Nothing
is written to the server's disk. S3 deletes backups after 30 days.

- **The passphrase is required.** The stack does not start without it and `backup.sh` refuses to run without it,
  so a dump never leaves the server readable. Whoever can read the bucket cannot read the database.
- **Keep `BACKUP_PASSPHRASE` and `ENCRYPTION_KEY` outside the server**, in a password manager. Without the first
  no backup can be restored. Without the second a restored database cannot be read.
- **Each run reports itself** in the database (`ops_state`, key `heartbeat:backup`). The health check emails
  `OPERATOR_EMAIL` when a run failed or the last good backup is older than 26 hours.
- The API container never sees the passphrase or the backup job's AWS key.

This is the promise behind account deletion (docs/ARCHITECTURE.md 6d): deleted accounts are removed from the live
database and files at once, and leave the backups when they expire, so within 30 days. Do not raise
`backup_retention_days` without changing that promise (the API reports `BACKUP_RETENTION_DAYS`, default 30, to the
app).

```sh
dc run --rm backup now                        # back up right now
dc run --rm backup drill                      # rehearse a restore (below)
dc logs backup                                # last runs
aws s3 ls s3://<files bucket>/backups/        # from your laptop (admin credentials)
```

### Rehearse a restore

A backup nobody has restored is a hope, not a backup. The drill dumps the database exactly as the nightly job does,
restores the dump into a new throwaway database on the same server, compares every table, checks that a wrong
passphrase cannot read the dump, and drops the throwaway database. It only reads the real one.

```sh
# on the server (uses the real passphrase, so it proves that passphrase works)
dc run --rm -e DRILL_STRICT=0 backup drill
# on a laptop, against the local stack or any DATABASE_URL
scripts/restore-drill.sh
```

`DRILL_STRICT=0` accepts row counts that moved while the drill ran, which they do on a database in use. It needs
room for one dump and one more copy of the database. It ends with `drill: PASSED` or a line saying what differed.
Run it before the first paying customer and after every change to `deploy/backup/`; CI runs it on every push
against a small database.

### Restore a backup

The backup job's AWS key can only write, and the app's key cannot read `backups/` at all, so a restore needs your
own admin AWS credentials. Do these in order.

```sh
# 1. On the server, while the old database still answers: note who deleted their data since the backup.
#    The file holds keyed hashes of deleted profile ids (p:) and mailboxes (m:). No ids, no addresses.
dc exec -T api pnpm -s --filter @sepia/api ops tombstones > tombstones.txt

# 2. Hold outgoing letters for the whole restore (in .env, so the restored database starts held too), stop the
#    API, and move the old database aside. It is your way back.
echo 'OUTBOUND_PAUSED=1' >> .env
dc stop api
dc exec postgres psql -U sepia -d postgres -c 'alter database sepia rename to sepia_before_restore'
dc exec postgres psql -U sepia -d postgres -c 'create database sepia'

# 3. Restore. The dump is streamed from S3, decrypted and loaded; it never lands on a disk.
#    AWS_* here are your admin credentials, for this one command.
dc run --rm -e AWS_ACCESS_KEY_ID=... -e AWS_SECRET_ACCESS_KEY=... -e AWS_SESSION_TOKEN=... \
  backup restore s3://<files bucket>/backups/sepia-20261221T031700Z.dump.enc

# 4. Start the API again (it applies any newer migrations; letters stay held), then delete again everyone who
#    had deleted their data after the backup was taken, whether or not they ever had a Sepia mailbox (someone who
#    only ran the free audit has none and is found by the hash of their id). Their data must not come back.
dc up -d api
dc cp tombstones.txt api:/tmp/tombstones.txt
dc exec -T api pnpm -s --filter @sepia/api ops redo-deletions /tmp/tombstones.txt

# 5. Look. When it is right, take the OUTBOUND_PAUSED=1 line out of .env again and let letters go. Turns that
#    were skipped while held (new mail, timers that came due) are queued again by the health check, within 10
#    minutes of the restart; everything else follows at the next daily run.
dc exec -T api pnpm -s --filter @sepia/api ops status
sed -i '/^OUTBOUND_PAUSED=1$/d' .env && ./deploy.sh
# when you are sure: dc exec postgres psql -U sepia -d postgres -c 'drop database sepia_before_restore'
```

What a restore loses: everything after the backup was taken, up to 24 hours. Letters sent in that window are
unknown to the restored database and may be sent again; replies received in that window are gone from it (the
agent's files in S3 are not rolled back). If the old database is lost entirely, step 1 is impossible, and the
deletions since the backup cannot be redone from anything Sepia keeps. A profile deleted before the release that
added the `p:` lines is in the file only if it had a mailbox.

### After deploying a release that encrypts more

A release that starts encrypting a column encrypts what it writes from then on. Rows written before stay readable
until this is run, once, after the deploy (it can run while the API is up, and running it again changes nothing):

```sh
dc exec -T api pnpm -s --filter @sepia/api ops encrypt-existing
# {"tasks":12,"events":340,"formRuns":8,"messages":51,"authorizations":3,"sessions":4}   rows changed, by table
```

It covers cards (title, text, answer), activity lines and their data, form-run notes and final addresses, message
sender, recipient, subject, text and quote, and the authorization's signed name, IP address and browser. It also
shortens sign-in sessions created before the API did that itself: the full IP address becomes its network part and
the browser's own string a label such as "Chrome on Mac". Every write is "only if the row still holds what was
read", so a person who withdraws an authorization or answers a card while it runs keeps what they did. Backups
taken before it ran still hold the readable rows until they expire.

## When something is wrong

**You are told.** Every 10 minutes the API checks itself and emails `OPERATOR_EMAIL` (through the same mail path as
sign-in links) when something is wrong: once when a problem starts, again every 12 hours while it lasts, and once
when everything is fine again. It reports: background jobs that failed for good or hang; the daily run not
happening; model errors (key, credit, provider); letters that failed to send; the mail provider refusing to send
(its limit, a blocked account) and an email plan nearly used up; an AI spend cap reached; a run of
errors in the API log; no inbound mail or no delivery reports arriving; a failed or missing backup; the browser
service not answering; the disk filling up; the hold switch still being on; and what waits on you for three days
or more: requests on the stuck list (`removals stuck`), broker replies held until you approve or reject their
sender (`removals senders`), and people-search opt-outs Sepia gave up on (`removals`, then `people-search retry
<site id>` after a fix). Nothing else moves those, and their customers were told it is on our list. Alerts carry
counts, queue names and times, never a customer.

```sh
dc exec -T api pnpm -s --filter @sepia/api ops status     # what the check sees right now
dc exec -T api pnpm -s --filter @sepia/api ops check      # run it now and email
dc exec -T api pnpm -s --filter @sepia/api removals       # which brokers and sites removal is stuck on
```

The check runs inside the API, so it cannot tell you that the whole server is down or that mail itself is broken.
For that, point an uptime monitor outside the server at `https://api.<domain>/api/health` and have it alert a
different address or your phone when it does not answer or the answer lacks `"email":"ok"`. That is the one piece this repository cannot provide.

**Stop outgoing letters at once** (a wrong template, a bad release, anything going out in customers' names that
should not):

```sh
dc exec -T api pnpm -s --filter @sepia/api ops hold-letters on "why"
```

Within 5 seconds no letter leaves, no web form, opt-out or confirmation link is started and no agent turn starts. A turn that is already
running stops before its next step. Inbound mail is still received, checked and stored, customers can still sign
in, and people-search scans still search (a scan submits nothing).

While it is on, Home tells each customer whose letters wait that letters are held and go out by themselves. A card
answer that would make Sepia write at once is refused with that reason, and the card stays open.

What was due stays due. A reminder, final notice or answer to a broker that the hold refuses is not recorded as
sent or as failed: the request goes back to where it was. Every turn that was skipped or stopped is remembered
with what woke it (new mail, a timer, an answer). `ops hold-letters off` queues those turns again and wakes every
active customer. If the API cannot be reached, set `OUTBOUND_PAUSED=1` in `.env` and run `./deploy.sh`; when you
take the line out again and redeploy, the health check queues the remembered turns within 10 minutes.

**Letters also wait when the email plan is nearly used up** (nine tenths of `MAIL_PLAN_PER_MONTH`). That is not this switch: replies
are still read, and web forms, opt-outs and confirmation links go on. `ops status` says WAITING, the health check says why, and the
letters go out with the first daily run of the next month, or after you have raised the plan and the number (`./deploy.sh`). To send them at once after
that, run `ops hold-letters off`: it wakes every active customer.

What the switch cannot stop: a letter already handed to the mail provider, and a web form the browser was
already filling when the switch was thrown (one form, a few minutes at most). Nothing new starts after it.

**If the server may have been broken into:** hold letters, then treat every secret in `.env` as known. Rotate the
Postgres password, `BETTER_AUTH_SECRET` (signs everyone out), the Postmark, OpenRouter, RevenueCat and AWS keys
(`tofu apply -replace` the two IAM access keys) and the deploy SSH key. `ENCRYPTION_KEY` and `BACKUP_PASSPHRASE`
cannot be rotated yet: there is no tool to re-encrypt existing rows, so data and backups written before stay
readable to whoever copied the old key. Tell affected customers what was exposed; the law of most states sets a
deadline for that.

## Resource limits

The instance has 2 GB RAM plus a 2 GB swap file. Limits in `docker-compose.prod.yml`:

| Container | Memory limit | CPU | OOM priority |
|---|---|---|---|
| postgres | 448 MB | 1.0 | protected (`oom_score_adj -800`) |
| api | 512 MB | 1.0 | normal |
| browser (Chromium) | 896 MB, 512 processes | 1.25 | killed first (`oom_score_adj 800`) |
| caddy | 128 MB | 0.5 | normal |
| backup | 128 MB | 0.5 | normal |

If Chromium runs out of memory, only the browser container restarts and the form run is reported as failed; the
API and Postgres keep running. When `docker stats` shows the browser at its limit often, it is time to
[grow](#growing-past-one-server).

## Growing past one server

- The browser is the bottleneck, not mail or the database. The browser service runs 2 jobs at a time (`BROWSER_CONCURRENCY`) and
  keeps one of the two free for removal, so searches get one. Scans run one at a time across all customers. An idle customer is rows in Postgres.
- Signs that it is time: forms or scans queue for more than a day, `docker stats` shows the browser at its memory limit often, or the
  instance's CPU burst capacity runs out (Lightsail console, Metrics, CPU burst capacity).
- Do not go below 2 GB or to a plan with IPv6 only: a smaller instance cannot hold Chromium, Postgres and the API together, and many
  broker websites and some mail servers are IPv4 only.

Each step changes configuration, never application code: the app talks to Postgres through `DATABASE_URL`, to the
browser through `BROWSER_URL`, to mail through its drivers, to files through S3, and its jobs live in Postgres
(pg-boss), so any number of API containers can share the work.

1. **Bigger instance** (4 GB): run two Chromium workers. Lightsail cannot resize in place and
   OpenTofu's `prevent_destroy` blocks a plan that would replace the server, so: take a snapshot (Lightsail
   console), create a new instance from it on the larger plan, move the static IP to it, then update
   `instance_bundle_id` and import or re-point the OpenTofu state. DNS does not change.
2. **Managed Postgres** (Lightsail managed database, RDS or Neon): restore the latest backup into it
   (`pg_restore`, [above](#restore-a-backup)), set `DATABASE_URL` in `.env`, remove the `postgres` and `backup` services from
   the compose file (the provider backs up), `./deploy.sh`. Frees memory on the instance for Chromium.
3. **Separate browser workers:** start a second Lightsail instance (bootstrap.sh, same `browser` image), run only
   the browser service on it with port 8790 open to the first instance's **private** IP, and set
   `BROWSER_URL=http://<private-ip>:8790` on the first instance and `BROWSER_ALLOWED_HOSTS=<private-ip>` on the worker
   (the service refuses a request addressed to a name it does not know). For several workers, put them behind a small
   Caddy `reverse_proxy` with multiple upstreams, or run `--scale browser=N` on a bigger box.
4. **More API containers or instances:** set `RUN_MIGRATIONS=false` on all but one, and either run more replicas
   behind Caddy on the same box or add instances behind a load balancer. pg-boss distributes jobs and timers
   across them. Raise `SPEND_CAP_GLOBAL_DAY_USD` to match ([spend-limits.md](spend-limits.md#caps)).
5. **Beyond Lightsail:** the same images run on ECS Fargate or any container host.

## Security notes

- Only 22, 80 and 443 are open (Lightsail firewall and `ufw`). Postgres, the API port and the browser service are
  reachable only inside the Docker network.
- SSH: keys only, root login off, fail2ban on. To restrict SSH to your IP, set `ssh_allowed_cidrs` in OpenTofu —
  but GitHub-hosted runners deploy over SSH from changing addresses, so you would need a self-hosted runner or the
  published GitHub IP ranges.
- The browser container gets only its own settings (the model key, the model, where the browser runs), never
  database, mail or AWS secrets: it visits untrusted websites. It shares a Docker network with the API only, so it
  has no route to Postgres, and it runs with every Linux capability dropped. `scripts/check-compose.sh` fails if a
  secret reaches it.
- Encryption protects what leaves the server: a stolen backup or a copied bucket shows no names, addresses, letters
  or replies (docs/retention.md lists what is encrypted and what is not). It does not protect against a break-in on
  the server itself, where the key sits next to the data.
- A session is accepted only as the cookie signed with `BETTER_AUTH_SECRET`; a token read from the database does
  not sign anyone in. Sign-in link tokens are stored hashed.
- Ubuntu installs security updates daily and reboots at 04:30 UTC when a kernel update requires it; containers come
  back with `restart: unless-stopped`.
