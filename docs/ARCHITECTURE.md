# Sepia — Architecture

A hosted service that gets people's personal data deleted from data brokers. Each customer has an AI agent that
works for them continuously. It sends the legal requests from a mailbox we host for them, reads and answers the
replies, fills in broker web forms (CAPTCHAs included) in its own browser, chases deadlines and escalates to
regulators. The customer watches it on a dashboard.

Design goals: **agent-first**, **cheap** (about $10/month fixed), **runs the same locally and in the cloud**, and
**built on AWS**.

---

## 1. The picture

```
                        ONE SERVER (AWS Lightsail, 2 GB, ~$10/mo) — same docker-compose as your laptop
 ┌────────────────────────────────────────────────────────────────────────────────────────────────┐
 │  app (Node/TypeScript)                                   browser (Python)                        │
 │  ┌────────────────────────────────────────────────┐     ┌──────────────────────────────────┐    │
 │  │ API + dashboard (Hono + React)                 │     │ Browser Use agent                │    │
 │  │ Auth (Better Auth, magic link)                 │     │ + Playwright Chromium            │    │
 │  │ Scheduler (pg-boss: jobs + timers in Postgres) │     │ fills forms, solves CAPTCHAs,    │    │
 │  │ Agent runner: Pi harness ─ tools ─────────────────▶ │ submits, screenshots             │    │
 │  │   core (letters, laws, state machine) ✅       │     └──────────────────────────────────┘    │
 │  │   mail (send / inbound)                        │                                             │
 │  │   db (customer record)                         │     postgres                                │
 │  └────────────────────────────────────────────────┘     (customers, requests, messages, jobs)   │
 └────────────────────────────────────────────────────────────────────────────────────────────────┘
        │  models                    │  email out / in                       │ backups, raw mail
        ▼                            ▼                                       ▼
   OpenRouter                   AWS SES  ◀──── brokers reply ────        AWS S3
   (any model)                  (customer mailboxes on your mail domain)
```

Locally the same compose file runs with **Mailpit** (a fake mail server with a web inbox) in place of SES, and the
local disk in place of S3.

---

## 2. Components

| Part | What it is | Local | Cloud |
|---|---|---|---|
| **App** | One Node/TypeScript container: API, dashboard, auth, scheduler, agent runner | Docker | Same image on Lightsail |
| **Agent brain** | [Pi](https://pi.dev/) harness with OpenRouter models. Its shell and file tools are off; it only gets our tools. | OpenRouter | OpenRouter |
| **Core** ✅ | `packages/core`: law table, letter templates, request state machine, deadline engine, anti-spoofing check | — | — |
| **Broker list** ✅ | `packages/broker-data`: 603 brokers from California's official registry (plus Oregon and Texas exports) | — | — |
| **Browser** | Python container: open-source Browser Use agent with Playwright Chromium, behind a small HTTP API (`POST /fill`) | Docker | Same image |
| **Database** | Postgres: customers, requests, messages, events, plus the job queue (pg-boss) | Docker | Same container, backed up nightly to S3 |
| **Email** | One mailbox per customer on your mail domain, behind a `MAIL_DRIVER` setting | Mailpit | AWS SES (send and receive) |
| **Files** | Raw emails, confirmation screenshots, signed authorizations | Local volume | S3 |

**Fixed cost: about $10/month.** Variable cost is roughly $1–2 per customer: SES at about $0.10 per 1,000 emails,
plus model calls.

---

## 3. "One agent per customer"

A customer's agent is not a running process. It is their record in Postgres plus scheduled jobs. Something wakes it:

- **New mail** arrives at their address.
- **The daily tick** says it is time for the next batch of letters.
- **A deadline** passes on one of their requests.
- **The customer** asks for something in the dashboard.

Each wake-up runs one **agent turn**:

1. Load the customer's state.
2. Start Pi with their context and our tools.
3. Pi decides what to do and calls tools.
4. Every tool call is checked by `core` and written to the activity feed.
5. Save the state and schedule the next wake-up.

It behaves like an always-on agent (the Grok Bot or Muse pattern) but costs nothing while idle, and thousands of
customers fit on one server.

### The agent's tools

| Tool | What it does | Guardrail |
|---|---|---|
| `next_steps` | What is due for this customer now | Computed by `core` |
| `write_and_send_letter(broker, kind)` | Writes the letter from fixed templates and sends it from the customer's mailbox | The agent never writes legal text itself |
| `read_inbox` | Unread broker mail for this customer | Only mail that passed the anti-spoofing check |
| `record_reply(ref, kind, quote)` | Says what a reply means | `kind` must be one of the fixed list, `quote` must appear in the mail, and `core` decides what follows |
| `fill_form(ref)` | Sends the browser service to the broker's form with the allowed values | Values come only from `core.formValues`; no ID uploads; screenshot required |
| `open_verification_link(ref, url)` | Confirms a broker's "verify your request" email | Only `https` links on the broker's own domain |
| `people_search_opt_out(listing)` | Submits a people-search site's own opt-out form for one approved listing | Never in `dry_run`; only approved listings; values from code; two tries (second on the stronger model), then backoff; phone/account steps become resumable blockers; ID demands are refused through the letters |
| `open_people_search_link(message, url)` | Opens the confirmation link in a people-search site's email and finishes the removal | Only `https` links on that site's own domains, only in mail tagged to a pending opt-out on that site |
| `ask_customer(question)` | Puts a card in the customer's "Needs you" queue | Used for decisions, or a form that keeps failing |
| `schedule(when, why)` | Wakes the agent later | — |

The browser agent handles CAPTCHAs itself as part of filling the form. Each run records the outcome (submitted,
blocked, or needs the customer) by broker and model, so the best model for forms is chosen from data.

---

## 4. A customer's life

1. **Sign up:** magic link. Profile: legal name, every email brokers may know (each confirmed by a link), and state.
2. **Authorize:** a one-page signed authorization letting us act for them.
3. **Mailbox:** a random address such as `m4c9e1a07b2.k7x2@yourbrand-mail.com` is created, with nothing of the
   person's name in it. Everything with brokers goes through it.
4. **Agent starts:**
   - **Day 1 onward:** 20–50 letters a day.
   - **Replies:** read and answered as they arrive.
   - **Forms:** filled as brokers ask for them.
   - **Silence:** the deadline brings a reminder, then a final notice, then a complaint packet for the regulator.
5. **Every 90 days:** brokers that said "deleted" are asked again, because data comes back.
6. **Dashboard:** progress, every request with its timeline and evidence, the agent's activity feed, and the rare
   "Needs you" card.

---

## 5. Email: local vs cloud

| | Local (`MAIL_DRIVER=mailpit`) | Cloud (`MAIL_DRIVER=ses`) |
|---|---|---|
| Sending | Caught by Mailpit and viewable at `localhost:8025`; never reaches a broker | SES, from the customer's address |
| Receiving | Reply in Mailpit, or `pnpm reply <ref> "<text>"` | SES receive rule stores the mail in S3 and notifies the app's `/inbound` endpoint. Amazon retries a failed notification for about an hour; what is still in the bucket after that (the API was down) is collected by the API itself and, by default, shown to the customer as unverified mail. Once handled, Amazon's copy is deleted |
| Safety | — | `MAIL_REDIRECT_TO=you@…` on staging sends every letter to you instead |

Sending and receiving are configured apart: `MAIL_OUTBOUND_DRIVER=postmark` sends through Postmark's HTTP API while
`MAIL_DRIVER=ses` keeps receiving (SES denied production sending; receiving is not limited by the sandbox).
Postmark's bounce, spam-complaint and delivery webhooks arrive at `POST /api/mail/postmark` and are matched to the
letter by our own Message-ID: a hard bounce (or a send refused because the address is inactive) moves the request
to the broker's web form, or closes it as bounced. Setup: [deploy.md](deploy.md#switching-outbound-to-postmark).

Both paths turn mail into the same format and go through the same anti-spoofing check, the same agent and the same
`core`.

**Marketing email** (opt-in product updates) is a separate path: its own Postmark Broadcast stream (`product-updates`)
and domain (`news.sepiaprivacy.com`), consent recorded per login as append-only proof, segments that never include
dependents, suppressed or deleted accounts, and an operator CLI. [marketing.md](marketing.md).

**One-time cloud setup:**
1. A separate mail domain, to protect your brand domain's reputation.
2. Its MX record pointed at SES.
3. SPF, DKIM and DMARC records.
4. A request to AWS to lift the SES sandbox.

---

## 6. Deploying

- **Local:** `docker compose up`.
- **Cloud:**
  - **The server:** a Lightsail instance with Docker.
  - **Deploying:** a GitHub Action on every push to `main`: the checks run first (type check, unit tests, browser
    service tests, a restore drill), then the images are built and the server restarted.
  - **Secrets:** an `.env` file on the server.
- **One-time AWS resources:** SES domain, receive rule, S3 bucket and an IAM user. They are a checklist in
  `docs/aws-setup.md`, and can become a small OpenTofu file later.
- **Growing out of one server:**
  1. Move Postgres to RDS or Neon.
  2. Run more app and browser containers.

  The app does not change.

---

## 6a. Three ways to run it (one codebase, `MODE` setting)

| | `MODE=dev` | `MODE=self` (anyone, on their own machine) | `MODE=cloud` (your hosted service) |
|---|---|---|---|
| Who | Us, building it | Anyone who runs `docker compose up` (later a desktop app) | Your customers |
| Users | Test customers | One person, or a household | Many, with accounts |
| Login | None | None. Bound to `localhost`, with an optional local password. | Better Auth: magic link, Google, passkeys |
| Onboarding | Seed script | First-run setup wizard (the same screens, no account or authorization) | Sign up, profile, confirm emails, sign authorization, mailbox created, (payment later) |
| Email | Mailpit (fake) | **Their own mailbox over SMTP and IMAP.** Ideally a new address made just for this (Gmail, Fastmail or Proton Bridge with an app password). | SES mailbox on our mail domain |
| AI | Our OpenRouter key | **Their** OpenRouter key, or a local model through Ollama | Our OpenRouter key |
| Browser | Local Chromium | Local Chromium on their home connection, which triggers fewer CAPTCHAs than a server does | Chromium on the server |
| Cost to us | — | Nothing | ~$10/mo plus usage |

The agent, the tools, `core` and the dashboard are identical in all three modes. Only the adapters for login, email
and keys change.

## 6b. Mobile

- **Now: a Progressive Web App.** The dashboard is built mobile-first and can be installed to the home screen.
  - **Push notifications** for "Needs you" cards, which work on iOS once the app is installed.
  - **Phone-first tasks:** approving the first letters, answering a question from the agent, and the rare "finish
    this form" fallback.
  - **No extra codebase and no app store.**
- **Later, if needed: a native app with Expo (React Native)** on the same API, for App Store presence and more
  reliable push. Nothing in the backend changes.

## 6c. Accounts, households and tenancy

- **Logins and profiles:** a *login* (Better Auth user) owns one *profile*, the person whose data we remove. A
  *dependent* (a child, or an adult managed with their consent) is a profile with no login, managed by a household
  owner or admin. Domain tables are keyed by the profile id.
- **Households:** they group up to `seats` profiles under one plan. `plan` and `seats` follow the owner's entitlement
  (Sepia Family: 4 seats); every active member and dependent is covered by the owner's Family plan (docs/billing.md).
  Adults join only by invite and keep their own data private: owners see only their progress totals.
- **The single check:** `apps/api/src/tenancy.ts` resolves the profile each request acts on, from the session plus an
  optional `X-Sepia-Profile` header. It allows only your own profile or a dependent you manage; anything else gets
  403 `profile_forbidden`. `apps/api/test/tenancy.test.ts` proves every rule.
- **Removing a dependent:** this detaches and pauses the profile but keeps its data. A guardian (owner or admin)
  deletes it permanently with `DELETE /api/household/members/:profileId?purge=1` and `{ "confirm": "DELETE" }`,
  which also works on a dependent removed earlier (section 6d).

## 6d. Your data: export and deletion

`apps/api/src/account.ts`, routes in contracts `ACCOUNT_ROUTES`, tests in `apps/api/test/account.test.ts`.

**Export** (`GET /api/account/export`): a ZIP streamed as it is built, for the profile the request acts on (your own,
or a dependent you manage through `X-Sepia-Profile`; never another adult). Inside `sepia-export/`: `README.txt`,
`profile.json`, `emails.json`, `authorization.json`, `requests.json`, `requests/<ref>_<broker>.json` (timeline,
messages, form runs per request), `messages/*.eml` (replies byte for byte as received; letters rebuilt from the stored
text, since no raw copy of outgoing mail is kept) with `messages/index.txt` and `index.json`, `form-runs/` (index and
screenshots), `tasks.json`, `activity.json` and `household.json` (your membership only). Three exports per profile
per hour; each writes "You exported your data." to the activity feed.

**Deletion** (`DELETE /api/account` with `{ "confirm": "DELETE" }`): the signed-in login's own account only, whatever
the header says. One routine (`deleteProfileEverywhere`) serves accounts and dependents:

1. Pause the profile, delete its pg-boss jobs (queued turns, scheduled wake-ups, finished jobs), wait up to 30 s for a
   running turn to end.
2. Delete its files: `raw/<id>/` and `screenshots/<id>/` in `FILES_DIR`, or in S3 every object *version* under those
   prefixes (the files bucket is versioned; a plain delete would leave the data as a noncurrent version for 30 days).
3. In one transaction: requests, messages, form runs, tasks, events, push tokens, the customer row and the household
   membership; for an account also the Better Auth user (sessions and accounts cascade, so every device is signed out)
   and pending magic links for its email. Mentions of the id in other rows (a guardian's "added a dependent" event, a
   dependent's guardian signature, `invited_by`, `households.created_by`) are replaced with `deleted`.
4. The mailbox is **tombstoned** for 365 days: `mailbox_tombstones` keeps only an HMAC of the address (key derived from
   `ENCRYPTION_KEY`). Inbound mail to it is dropped before lookup, unstored and unlogged, and onboarding never hands the
   address to anyone else. Self mode never tombstones (the mailbox is the person's own).
5. `deletion_log` gets one row: time, kind (`account` / `dependent`) and row counts. No ids, names or addresses. Logs
   carry the same counts only.

Households: an owner with other adults or pending invites gets 409 `owner_must_transfer_or_remove` (there is no
ownership transfer yet: remove them first). An owner whose household holds only dependents they manage (active or
removed earlier) gets 409 `dependents_need_confirmation` until they send `"deleteDependents": true`; then the
dependents, the household and the account are deleted. A member or admin is just removed from their household.

**What deletion cannot reach, stated honestly:**

- **Database backups.** The nightly `pg_dump` in `s3://<files bucket>/backups/` is kept for 30 days
  (`backup_retention_days`) and is not edited: deleted data leaves backups when they expire, 30 days after deletion
  at most. Dumps are encrypted with `BACKUP_PASSPHRASE` before they leave the server. If a backup is restored,
  everyone who deleted their data after it was taken is deleted again, with or without a Sepia mailbox, from the
  keyed hashes of deleted profile ids and mailboxes kept by the database being replaced (`ops tombstones`, then
  `ops redo-deletions`; [deploy.md](deploy.md) "Restore a backup"). If that database is lost, they cannot be.
- **The SES inbound bucket** is no longer one of these. SES writes the original of each inbound message there
  before the API sees it; the API deletes it as soon as it has handled the message (stored under its own key, or
  dropped because the mailbox belongs to a deleted account or to nobody). Mail that arrived while the API was down
  is collected from the bucket when it is back. Only what cannot be handled at all stays, for 7 days
  (`inbound_retention_days`). `apps/api/src/inbound-copy.ts`, [retention.md](retention.md).
- **Brokers and regulators** keep their own records of the requests we sent.
- **Encryption:** PII uses one global key (`ENCRYPTION_KEY`), not per-profile keys, so there is no crypto-shredding.
  Deletion is row and file deletion. Per-profile keys would let deletion make backup copies unreadable at once.

Every retention period, and what is and is not encrypted, is in [retention.md](retention.md).

## 6d-2. Running it: sessions, limits, alerts and the hold switch

- **Sessions.** A session is accepted only as the cookie value signed with `BETTER_AUTH_SECRET`; a token read from the
  session table does not sign anyone in, and sign-in link tokens are stored hashed. Where or on what device someone
  signed in is not kept. `apps/api/src/auth.ts`, tests in `apps/api/test/security.test.ts`.
- **Limits.** Every request body is capped (256 KB; 1 MB for webhooks). Sign-in links, sign-ups, confirmation emails
  and scans are rate limited. Signed-in routes answer only the app's own pages. `apps/api/src/limits.ts`.
- **Long jobs.** Turns and scans keep a heartbeat instead of a short time limit: a turn that runs for an hour is not
  started a second time, and a job whose worker died is retried within about a minute. A database lock per customer
  (and per scan) backs this up. The lock is checked every 30 seconds: if its connection dropped, the turn is told to
  stop before its next step, and the retry cannot start beside it in the same process. `apps/api/src/jobs.ts`,
  `runtime.ts`.
- **Alerts.** Every 10 minutes the API checks the job queue, the model, spend, its own error log, the mail webhooks,
  the nightly backup, the browser service and the disk, and emails `OPERATOR_EMAIL` when something is wrong.
  `apps/api/src/ops.ts`. It cannot report that the server itself is down: that needs a monitor outside it.
- **The hold switch.** `pnpm --filter @sepia/api ops hold-letters on` (or `OUTBOUND_PAUSED=1`) stops every outgoing
  letter, every new web form and every new agent turn at once, and a running turn before its next step, while
  inbound mail is still received and stored. A refused letter is not recorded as failed: the request goes back, and
  the turns that were skipped are queued again when the hold is cleared. A form already being filled still
  finishes. [deploy.md](deploy.md).
- **Push notifications** carry the same fixed words for every task and no personal data. A device is notified until
  its sign-in signs out, someone else signs in on the same phone, or the account is deleted. A session that only ran
  out does not end them: the card a customer must answer often comes weeks after they last opened the app, and the
  notification is the only way they hear of it. The app registers the device again on every launch and sign-in.
  `apps/api/src/push.ts`, `apps/app/src/lib/push.ts`.
- **AI providers.** Every request to OpenRouter, from the agent and from the browser service, carries
  `data_collection: deny`, zero data retention, and the `OPENROUTER_PROVIDERS` allow-list. If no provider meets the
  rules the request fails. `packages/agent/src/harness.ts`, `services/browser/app/config.py`.

---

## 6e. People-search sites: the audit scan and opt-outs

People-search sites (Spokeo, Whitepages, FastPeopleSearch, ...) publish a page per person, and most opt-outs need that
page's URL. So Sepia searches first, matches, then submits each site's own opt-out, then clicks the emailed
confirmation, and re-checks monthly.

- **Catalog:** `packages/broker-data/data/people-search.json` (loader `@sepia/broker-data/people-search`): 47 sites with
  their search URL template, opt-out URL, whether the opt-out takes the listing URL, how it is confirmed (email link,
  phone, none), whether it needs an account, the company family, and where each fact came from (`source`, `checkedAt`,
  `sources`). Unverified facts are `unknown`. Sites link to registry brokers by domain at runtime (`registryBrokerFor`).
- **Search:** `POST /search` on the browser service (same queue, limits and guard as `/fill`). It opens the site's
  results page, may type only the person's name, city and state, never leaves the site's domains, never visits opt-out,
  account, sign-up or payment pages (refused, or undone by going back), and returns candidates as validated
  structured output. Code, not the model, then opens each listing and screenshots it.
- **Matching:** `core.matchListing()` scores each candidate against the profile and optional hints (birth year, past
  cities, relatives, phones, other names): `match`, `possible` or `no`, with reasons. No model decides.
- **Scan job** (`apps/api/src/people-search.ts`, pg-boss `people-search-scan`, one scan per customer at a time, two
  sites at a time): searches every searchable site, retries a failed search once on `BROWSER_MODEL_STRONG`, opens a
  `possible` listing's own page to compare more detail (a "deep check"), stores results (`people_search_*` tables, PII
  encrypted, screenshots under `screenshots/<profile>/ps/`), records `broker_stats` per site (`ps:<site>`).
- **Schedule:** a daily `people-search-tick` queues each customer's first scan, the monthly re-scan, and a daily retry
  of sites whose search failed in the last four days. The first scan also starts when first letters are approved.
- **Modes** (`PEOPLE_SEARCH_MODE`, per-profile override by the operator only: `pnpm --filter @sepia/api people-search
  mode <email> approve`):
  - `auto` (the product): sure matches are removed without asking; a possible match gets a deep check first, and only
    a still-ambiguous one becomes an "Is this you?" task. Everything else runs unattended: opt-out, confirmation
    email, evidence, monthly re-scan, re-removal of a listing that comes back.
  - `approve` (testing): every listing waits for the customer's "Yes, that's me".
  - `dry_run` (default for now): search, match and screenshot only. A confirmed listing gets a written plan of what
    would be submitted; nothing is ever sent to a site.
- **Confirmation mail:** mail that names none of our requests is tagged `ps-<listing>` only if the sender is on that
  site's domains, SPF or DKIM passed (neither failed), and the customer has an opt-out on that site waiting for mail.
  The agent opens a link only from such mail, only on the site's own domains (`core.linkAllowed` on the site).
- **Hand-offs, only when Sepia truly cannot:** a phone call or SMS (`needs: 'phone'`) or an account with a password
  (`needs: 'account'`). These are resumable blockers: the listing keeps its approval, URL and evidence so a future
  phone driver (per-customer numbers) or account driver (encrypted vault) can resume without re-searching. Until then
  the customer gets one task with one button. After three failed rounds (six tries, backoff 1 h then 6 h) the customer
  gets one task too. **An ID demand is never a hand-off:** it is refused in writing to the site's registry broker
  through the letters' `refuse_id` → reminder → final notice → complaint path where a law applies, and recorded
  otherwise.
- **Birth details:** a site whose opt-out will not proceed without a birth year or date of birth lists it in the
  catalog's `formRequires` (with `formRequiresSource`: MyLife `birthYear` from its own form, CheckPeople `birthDate`
  from the Big-Ass list). The opt-out gets it only for that site, only at that precision (`core.birthValues`: the year
  alone when the year suffices) and only if the person gave it (encrypted with the people-search details, exported,
  deleted with the account). Without it the listing waits (`manual`, `needs: birthYear|birthDate`) on one "add it?"
  task and resumes when it is saved. The browser prompt treats a date-of-birth field as `needs_id` unless the run
  supplied one; ID numbers, SSNs, licenses, passports, photos and selfies stay `needs_id` and are refused.
- **What people are told:** `core/src/fields.ts` is the registry of every personal field (label, why, used for, sent
  to, required, storage). "Sent to" is computed from the catalog. Every app form shows its line and "Why?" from it, and
  so does the "What we do with your information" screen.
- **Today's split** (catalog of 2026-12-21): searchable without an account: 8 sites. Opt-out fully automatable: 39
  sites with a known form, plus 5 where the agent starts from the home page. Needs a person for now: Whitepages and
  411.com (phone confirmation). PeekYou no longer runs (its domain was taken over after a Daniel's Law settlement).

## 7. Repository

```
sepia/
  packages/core          ✅ letters, laws, state machine, deadlines, anti-spoofing
  packages/broker-data   ✅ 603 brokers from official registries
  packages/mail          send + inbound adapters (mailpit, ses)
  packages/agent         Pi runner, tools, SKILL.md (the agent's playbook)
  services/browser       Python: Browser Use + Chromium behind POST /fill
  apps/web               API, dashboard, auth, scheduler
  docker-compose.yml     app, browser, postgres, mailpit
  docs/
```

---

## 8. Build order

| Step | Deliverable | Needs |
|---|---|---|
| 1 ✅ | Core and broker list | — |
| 2 | Docker Compose, Postgres schema, mail adapters with Mailpit, Pi agent turn with tools, one test customer end to end locally | OpenRouter key |
| 3 | Browser service: Browser Use and Chromium. Measure form and CAPTCHA success across models on real broker forms | OpenRouter key |
| 4 | Dashboard and auth: signup, authorization, progress, activity feed, "Needs you" | — |
| 5 | Cloud: Lightsail and SES, staging with redirected mail, then production | AWS account, mail domain |
| 6 | Escalation packets, 90-day re-requests, billing | Stripe (later) |

---

## 9. Before launch

- Legal review of `packages/core/src/laws.ts` and `letters.ts`, which are sent in customers' names.
- A signed authorization from every customer. Registration as an authorized agent where required, such as the
  California Secretary of State.
- A privacy policy and terms of service. Customer data export and deletion exist (section 6d); the privacy policy must
  say what they cannot reach: backups for up to 30 days. Raw inbound mail at SES is now deleted once handled (7 days
  at most), so the policy's "up to 90 days" can come down.
- Healthy SES reputation: warm up gradually and keep an eye on bounces.
