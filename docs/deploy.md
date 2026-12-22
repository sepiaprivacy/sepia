# Deploying

Production is one Lightsail instance running `docker-compose.prod.yml`: Caddy (HTTPS, web app), api, browser,
postgres and a backup container. The api and browser images are the same ones you run locally. Every push to `main`
builds the images, pushes them to GHCR and restarts the server.

```
 push to main ──▶ GitHub Actions ──build──▶ ghcr.io/<owner>/<repo>-{api,browser,web,backup}:<sha>
                         │
                         └─ssh──▶ Lightsail /opt/sepia/deploy.sh <sha> ──▶ docker compose pull && up -d
```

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
   scp production.env ubuntu@<ip>:/opt/sepia/.env
   ssh ubuntu@<ip> chmod 600 /opt/sepia/.env
   ```
   Staging first: set `MAIL_REDIRECT_TO=you@yourmail` so no letter reaches a broker.
4. **GitHub settings** (repository → Settings → Secrets and variables → Actions):

   | Kind | Name | Value |
   |---|---|---|
   | Variable | `API_HOST` | `api.example.com` (baked into the web build as `EXPO_PUBLIC_API_URL`) |
   | Variable | `DEPLOY_ENABLED` | `true` (until set, the workflow only builds and pushes images) |
   | Variable | `DEPLOY_USER` | optional, default `ubuntu` |
   | Secret | `LIGHTSAIL_HOST` | the static IP |
   | Secret | `LIGHTSAIL_SSH_KEY` | private key matching `ssh_public_key` (contents of `~/.ssh/sepia`) |
   | Secret | `LIGHTSAIL_KNOWN_HOSTS` | optional, recommended: output of `ssh-keyscan -t ed25519 <ip>` |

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
   **Bounce**, **Spam Complaint** and **Delivery** (leave Open and Click off). A webhook on `outbound` is optional: the
   API acknowledges events it cannot match to a letter and changes nothing for them.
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
8. **Go live:** remove `MAIL_REDIRECT_TO`, `./deploy.sh`.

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
./deploy.sh                        # re-deploy the current release (e.g. after editing .env)
./deploy.sh <older-commit-sha>     # roll back
dc exec postgres psql -U sepia # database shell
docker stats --no-stream           # memory per container
```

`./deploy.sh` pulls from GHCR. Packages are private by default: either make them public (GitHub → Packages →
package settings) or `docker login ghcr.io` on the server with a personal access token that has `read:packages`
before running it by hand.

Images are tagged with the commit SHA and `latest`; `release.env` on the server records which SHA is running.

## Waitlist

Until sign-ups open, Sepia runs behind a waitlist. Two switches, both on in production by default:

| Switch | Where | Effect |
|---|---|---|
| `WAITLIST_MODE=on` | server `.env` (API) | No new account is created by any method (magic link or Google); an address without an account gets no sign-in email; existing accounts sign in as usual. `GET /api/waitlist/status` says `{ "open": false }`, so the app's /register shows the waitlist form. |
| `PUBLIC_WAITLIST=true` | site build arg (repository variable `PUBLIC_WAITLIST`, default `true`) | Every "Free audit", "Run free audit" and plan CTA on sepiaprivacy.com opens the waitlist form; "Sign in" is hidden. |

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
address) is set in `/opt/sepia/.env`.

**Open sign-ups:** set the three legal variables above and `COMPANY_POSTAL_ADDRESS`, set `WAITLIST_MODE=off` in
`/opt/sepia/.env` and the repository variable `PUBLIC_WAITLIST=false`, then redeploy (push to `main`, or re-run the deploy workflow, so the site is rebuilt; `./deploy.sh` alone restarts the
API with the new `.env`). Invite links or an operator override that let one person past the waitlist are not built
yet; until then, the owner tests with an account that already exists.

## Backups

The `backup` container runs `pg_dump` every night at 03:17 UTC (`BACKUP_SCHEDULE`) and streams it to
`s3://<files bucket>/backups/sepia-<timestamp>.dump` (SSE-S3 encrypted; also AES-256 client-side when
`BACKUP_PASSPHRASE` is set). S3 deletes backups after 30 days.

This is the promise behind account deletion (docs/ARCHITECTURE.md 6d): deleted accounts are removed from the live
database and files at once, and leave the backups when they expire, so within 30 days. Do not raise
`backup_retention_days` without changing that promise (the API reports `BACKUP_RETENTION_DAYS`, default 30, to the
app). If you restore a backup, deletions made after its timestamp are undone: re-run them.

```sh
dc run --rm backup now                        # back up right now
dc logs backup                                # last runs
aws s3 ls s3://<files bucket>/backups/        # from your laptop (admin credentials)
```

Keep `ENCRYPTION_KEY` (and `BACKUP_PASSPHRASE`) outside the server too: the PII columns in a dump cannot be read
without it.

### Restore a backup

```sh
# on your laptop, with admin AWS credentials
aws s3 cp s3://<files bucket>/backups/sepia-20261221T031700Z.dump .
# only if it ends in .enc:
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in sepia-….dump.enc -out sepia.dump
scp sepia.dump ubuntu@<ip>:/tmp/

# on the server
dc stop api
dc exec -T postgres pg_restore -U sepia -d sepia --clean --if-exists --no-owner < /tmp/sepia.dump
dc start api
rm /tmp/sepia.dump
```

Test a restore once a quarter: run the stack locally (`scripts/dev.sh`), and restore into the local Postgres with
the same `pg_restore` line using `docker compose exec -T postgres`.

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
API and Postgres keep running. When `docker stats` shows the browser at its limit often, it is time for a second
instance (see [costs.md](costs.md#scaling)).

## Security notes

- Only 22, 80 and 443 are open (Lightsail firewall and `ufw`). Postgres, the API port and the browser service are
  reachable only inside the Docker network.
- SSH: keys only, root login off, fail2ban on. To restrict SSH to your IP, set `ssh_allowed_cidrs` in OpenTofu —
  but GitHub-hosted runners deploy over SSH from changing addresses, so you would need a self-hosted runner or the
  published GitHub IP ranges.
- The browser container gets only `OPENROUTER_API_KEY` and `BROWSER_MODEL`, never database, mail or AWS secrets:
  it visits untrusted websites.
- Ubuntu installs security updates daily and reboots at 04:30 UTC when a kernel update requires it; containers come
  back with `restart: unless-stopped`.
