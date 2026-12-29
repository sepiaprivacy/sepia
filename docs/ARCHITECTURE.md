# Sepia — Architecture

A service, hosted or run yourself, that asks data brokers to delete people's personal data. Each customer has an AI
agent that works for them continuously. It sends the requests from a mailbox we host for them, reads and answers the
replies, tries broker web forms in its own browser (in testing; a site's human check can stop a form), tracks
deadlines and puts a request that is still refused into a complaint packet, which the customer files. The customer
watches it on a dashboard. What is proven and what is not: ROADMAP.md.

Design goals: **agent-first**, **small** (one server), **runs the same locally and in the cloud**, and
**built on AWS**.

---

## 1. The picture

```
                        ONE SERVER (AWS Lightsail, 2 GB), same docker-compose as your laptop
 ┌────────────────────────────────────────────────────────────────────────────────────────────────┐
 │  app (Node/TypeScript)                                   browser (Python)                        │
 │  ┌────────────────────────────────────────────────┐     ┌──────────────────────────────────┐    │
 │  │ API + dashboard (Hono + React)                 │     │ Browser Use agent                │    │
 │  │ Auth (Better Auth, magic link)                 │     │ + Playwright Chromium            │    │
 │  │ Scheduler (pg-boss: jobs + timers in Postgres) │     │ fills forms, stops at a human    │    │
 │  │ Agent runner: Pi harness ─ tools ─────────────────▶ │ check it cannot pass, screenshots│    │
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

**Spending:** every model call and browser run is written to a spend ledger and capped per customer:
[spend-limits.md](spend-limits.md).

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
| `send_letters(count)` | Sends the next first letters, written by code from fixed templates, from the customer's mailbox | The agent never writes legal text; code picks the brokers (people-search sites first, then the most requested) and keeps to `LETTERS_PER_DAY`. The runner calls it by code at the start of every turn, before any model runs: the day's letters never depend on a model choosing to send them |
| `read_inbox` | Unread broker mail for this customer | Only mail that passed the sender check (section 5a); the text is fenced as untrusted data |
| `record_reply(messageId, kind, quote, url?)` | Says what a reply means | `kind` is one of the fixed list; `quote` must be in the mail; a kind that closes the request needs a whole phrase of the broker's own and a second reading (by `AGENT_MODEL_STRONG`; with one model configured it reads twice); `url` is the link to the form or the confirmation, kept only if code finds it in that mail on the broker's own domains; `core` decides what follows |
| `fill_form(ref)` | Sends the browser service to the broker's form (the address the broker gave first) with the allowed values | Values come only from `core.formValues`; no ID uploads; "submitted" only with a confirmation found in the visible text of the final page, new since the button press, and a screenshot; otherwise `unconfirmed` (or `failed` when no button was pressed); a few rounds, then by letter where the broker takes email, else the operator's list |
| `open_verification_link(ref)` | Opens a broker's "confirm your request" link | Only `https` links on the broker's own domains, stored when the reply was recorded (the model's pick and links whose path says "confirm"; never a cancel or "not me" link); each opened once; code opens it if the model does not; when no link works within three days the request is confirmed by letter |
| `people_search_opt_out(listing)` | Submits a people-search site's own opt-out form for one approved listing | Never in `dry_run`; only approved listings; values from code; two tries (second on the stronger model), then again after 1, 3 and 7 days, then `failed` for the operator, with no card; a form that asks for a human check or refuses the browser is not gone back to, that day or later (`form_closed_at` on the listing, `formDoor`): the person gets it on a card for their own browser, once (`form_card_at`), after the wait for the site's email when something had been pressed; still up after that, it is `failed` for the operator; a submit the page did not confirm waits five days for the site's email and is tried once more; every run that may have been sent is checked for the right record; phone/account steps become resumable blockers; ID demands are refused through the letters |
| `open_people_search_link(message, url)` | Opens the confirmation link in a people-search site's email and finishes the removal | Only `https` links on that site's own domains, only in mail tagged to a pending opt-out on that site |
| `ask_customer(question)` | Puts a card in the customer's "Needs you" queue | For decisions only they can make; their answer is shown to the agent at its next turn. A form or link that does not work is never the customer's job |
| `read_playbook(ref)` | What all agents know about the company of one request ([playbook.md](playbook.md)) | Trusted facts and counts only; nothing of any customer |
| `note_playbook(ref, from, kind, value)` | Writes down one thing about how a company works | The store opens the message or form run behind it and checks that it shows this; others see it once a second customer's case does too |
| `schedule_wake(at, reason)` | Wakes the agent later | — |

Each browser run records its outcome, the reason, the model, the steps and what it cost. The browser service
decides the outcome in code from what it observed, not from the model's word (`services/browser/README.md`), and sends the
proof with it, as for a search. It refuses the addresses, fields and buttons of a sign-up, a login or a payment (`services/browser/app/walls.py`). A human check stops the job: nothing on it is clicked or typed, and no other browser is
tried. One browser is always kept free for these jobs, also while a scan runs. A form
is tried again after 1, 3 and 7 days; then the request becomes `stuck` with a plain reason and waits on the
operator's list (`removals stuck`), with no deadline running against the broker and no card for the customer. The
exception is a reminder or final notice that has to go through the form of a broker with no email address: when
that cannot be delivered, the request goes back to waiting with its deadline intact (the first request did reach
the broker), so it still ends at the complaint. An outage on our side (`unavailable`) is never counted against the
broker. It is tried again after 15 minutes, an hour, four hours and then once a day, no other browser job starts
for that customer meanwhile, and after eight in a row the operator's report says so. A profile over its spend cap
(`SPEND_CAP_MONTH_USD`, `SPEND_CAP_YEAR_USD`), or whose plan is at the limit its people share
(`SPEND_CAP_ADDED_…`), gets no browser jobs until there is room again. A form speaks in the
same voice as the letters for that reference (`core.formVoice`). A form has no
letter to thread a reply on, so mail that answers one is matched by the reference typed into the form, or by the
sender's own domain plus a form this customer sent that broker (`packages/agent/src/form-mail.ts`). The model that
works best per broker is not chosen from this data yet.

---

## 4. A customer's life

1. **Sign up:** magic link. Profile: legal name and state (city optional). The free people-search audit starts here.
   Email addresses are a choice: each one listed in letters is confirmed by a link (the sign-in address needs none),
   any can be removed, and none is required.
2. **Authorize:** a one-page authorization, written by the API (`apps/api/src/authorization.ts`) and stored exactly as
   signed. A signature carries the hash of the text that was on screen; one without it, or on other words, is
   refused. Before it is signed nothing is done in the person's name: no agent turn runs, and "that's me" on an audit
   listing is recorded and waits. It can be withdrawn in Settings: that pauses the agent, deletes queued work and
   refuses everything that would start work until a new one is signed. That includes a card answer that would make
   Sepia write to a broker (`apps/api/src/answers.ts` `workRefusal`: the same locks as an agent turn, so also while
   paused and without a plan). Answers that only close or record are always taken. The legal name is locked once
   signed and changes only with a new signature on the text for the new name. After a name change, listings found
   under the old name that have no opt-out out are no longer treated as the person's, a scan still running is ended,
   and the search runs again and asks again.
3. **Mailbox:** a random address such as `m4c9e1a07b2.k7x2@yourbrand-mail.com` is created, with nothing of the
   person's name in it. Everything with brokers goes through it.
4. **Agent starts:**
   - **Day 1 onward:** 20 letters a day (`LETTERS_PER_DAY`, [billing.md](billing.md#pacing)),
     people-search sites first, then the brokers with the most delete requests on record.
   - **Replies:** read and answered as they arrive, at the address the broker answered from.
   - **Forms:** filled as brokers ask for them.
   - **Silence:** the deadline brings a reminder, then a final notice, then the request goes into a complaint packet
     for the regulator (section 4a).
5. **A year on (optional):** with `REREQUEST_AFTER_DAYS=365`, brokers that confirmed deletion or never answered are
   asked again, by code, from the fixed `rerequest` letter. Off by default. It is a new round of the same request,
   so one that stays unanswered is chased like the first: a reminder, and a final notice where a law binds the
   broker. Volume: one renewed request per broker per period, counted against `LETTERS_PER_DAY`, plus up to two
   chasers for each one that stays unanswered. For a customer with 680 emailed brokers that is 680 letters a year
   if every broker answers and about 2,000 in the worst case (none does).
6. **Dashboard:** every request with its timeline and evidence, a progress page with proof, dates and every message to the person,
   the log of every step, and the rare "Needs you" card.

### 4a. How a request ends

`core.transition()` is the only way a request changes. Every state has a way out, and code takes it by itself when
its time is up, with three exceptions that wait on someone:

- **A broker that only has a web form, and the form never submits.** The request stays queued and the form is tried
  again after 1, 3, 7 and then every 30 days, with no last try. It has no deadline, because nothing was ever sent.
  The operator's `removals` report lists the broker until the form is fixed.
- **A complaint packet the person does not file.** The request stays "in your complaint packet". The card comes
  back every 30 days; only the person can file, so only they can end it ("I filed it", or skip the broker).
- **A held reply nobody decides about.** The broker may have answered, so its request stands still while the reply
  is held: no reminder, no final notice, no complaint packet. The operator approves or rejects the sender domain
  (`removals senders` lists it, also when the domain is approved and an answer could not be sent yet); rejected,
  the chase goes on from where it stopped. The health check emails the operator once a reply has been held for
  three days.

The health check also says when requests have sat on the stuck list, or people-search listings in `failed`, for
three days (`apps/api/src/ops.ts`): nothing else moves those.

| Ending | When | Shown as |
|---|---|---|
| `deleted` | The broker says it deleted the data. Needs a whole phrase of the broker's own as evidence, read twice | Removed: "Broker says deleted" |
| `opted_out` | The broker opted the person out and, asked once more, still did not confirm deletion | Removed: "Opted out" |
| `no_record` | The broker says it found nothing with the details given. Not proof that it holds nothing | Closed: "No record found" (never counted as removed) |
| `not_a_broker` | The company says it is not a data broker | Off list |
| `no_answer`, `refused` | No law binds the broker where the person lives. One polite reminder, then the request closes. No final notice, no regulator, no complaint | Closed |
| `complaint_filed` | A law binds the broker and it ignored the reminder and final notice, or refused twice. The person filed the packet | Closed: "Complaint filed" |
| `bounced` | No address that takes mail, and no web form or one that never went through. Never a complaint: the failure may be our browser's. The operator's `removals` report lists it | Could not reach the broker |
| `skipped` | The person chose to stop | Off list |

On the way there:

- **A letter that fails to send is not counted.** The step (reminder, final notice, an answer) is recorded only after
  its letter has gone; a failed send leaves the request as it was and is tried again an hour later.
- **A lawful extension is respected.** A broker that says it needs the extra time the law allows gets it, once: the
  deadline moves to the first period plus the extension, and the reminder then says so.
- **Confirmation links** are kept with the request when the reply is read, so any later turn can open one. A failing
  link is retried twice more over 12 hours; after three failures, or three days, the request is confirmed by a fixed
  letter instead. Nobody is asked to click a link.
- **A web form that never goes through** falls back at the deadline: where the broker also takes email, a fixed letter
  says the emailed request stands and the chase goes on by email; where the form was the only channel, the request
  closes as "could not reach the broker".
- **Complaint packets.** Sepia prepares one packet per regulator: each broker that did not comply, with the dated
  letters, delivery records and verified replies, and the regulator's own filing page. The person downloads it, files
  it themselves and taps "I filed it", which closes those requests. Sepia never files in anyone's name. One card per
  regulator, rewritten as brokers join it; "Not now" hides it for 30 days.
- **Who speaks.** Letters are the person's own requests, sent for them by their authorized agent. The first letter
  says so once and offers the signed authorization: a copy when its text is stored with the signature
  (`customers.authorization.text`), its details otherwise. When a broker asks for proof, the `authorization` letter
  states when and how it was signed, and includes the text when it is stored. For a child or an adult under care the guardian who signed
  speaks, about the person by name. Self-hosted, the person writes for themselves and no agent is named.
- **Replies nobody read.** A reply stays in the inbox until a model has recorded what it means. If a turn runs out
  of steps or budget, or a model fails, it is read again: after an hour, then at growing gaps of up to a day. It
  becomes a card only when the second reading calls it unclear, or after three days.
- **Cards.** Every button on every card has an effect (`apps/api/src/answers.ts` lists them, and a test reads the
  option lists out of the code and tries each one). A card about a request is closed when the request closes by
  itself.
- **What is approved is what is sent.** The first letter and the list of brokers on the approval screen come from
  `GET /api/onboarding/letter-preview`, made by the same queue, profile and template the agent sends from.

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

Both paths turn mail into the same format and go through the same sender check, the same agent and the same `core`.

### 5a. What becomes of inbound mail

| Mail | What happens |
|---|---|
| Signed (SPF or DKIM, aligned with From), on our thread or naming one reference, from a domain accepted for that broker | Verified. The agent reads it |
| Signed and on our thread, from a domain not seen for that broker (a helpdesk, a parent company) | Provisional. The agent reads it. Anything that would close the request, open a link or move a deadline is held, and the chase stands still until the sender is decided (the health check alerts after three days). The operator approves or rejects the domain once, for every customer (`removals senders`, `removals approve <broker id> <domain>`); approving applies the held replies by code |
| Signed, from a broker's own domain, no reference | A reply to that customer's one open request for that broker in two cases: the request is with the broker's web form or confirmation link (a form cannot carry our reference), or the subject reads like a privacy desk's ("request", "ticket", a case number). The agent reads it. The broker's newsletters and offers are junk like any other: no model reads them |
| Names one of the customer's requests but fails the check | Kept under that request, marked "not verified". The agent never sees it. One card asks the customer; "It is genuine" puts it in the agent's inbox on their word |
| Anything else (ads, newsletters, automatic replies) | Stored so the customer can read it (`GET /api/mailbox`). No card, no notification, no agent run. One line in the activity feed a week |
| A virus, by the receiving provider's verdict | Dropped, not stored, whoever sent it |
| Marked spam by the receiving provider | A hint only. Mail of the first four kinds is kept as above, so a real reply cannot vanish. Junk so marked is dropped, not stored; from a known broker's domain it is kept set aside with the reason `spam`, so the operator's report shows that domain |

The operator's `removals` report lists mail that failed the check by sender domain, never by address.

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
| Users | Test customers | One person per install (no households yet) | Many, with accounts |
| Login | Better Auth, as in cloud | None. Published on `127.0.0.1` only; every request must carry the local token and pass the Host and Origin checks (`apps/api/src/local-guard.ts`). | Better Auth: magic link, Google, passkeys |
| Onboarding | Seed script | First-run setup wizard (the same screens, no account or authorization) | Sign up, profile, confirm emails, sign authorization, mailbox created, (payment later) |
| Email | Mailpit (fake) | **Their own mailbox over SMTP and IMAP.** Ideally a new address made just for this (Gmail, Fastmail or iCloud with an app password). Failure notices in that mailbox are read as bounces. | SES mailbox on our mail domain |
| AI | Our OpenRouter key | **Their** OpenRouter key, or any OpenAI-compatible server through `MODEL_BASE_URL` (Ollama and the like; experimental) | Our OpenRouter key |
| Browser | Local Chromium | Local Chromium on their home connection | Chromium on the server |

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
  (1 to 10 people, by the product that was bought); the owner and then the members in the order they were added are
  covered, as far as the seats go (docs/billing.md).
  Adults join only by invite and keep their own data private: owners see only their progress totals.
- **The single check:** `apps/api/src/tenancy.ts` resolves the profile each request acts on, from the session plus an
  optional `X-Sepia-Profile` header. It allows only your own profile or a dependent you manage; anything else gets
  403 `profile_forbidden`. `apps/api/test/tenancy.test.ts` proves every rule.
- **Removing a dependent:** this detaches and pauses the profile, deletes its queued work and stops storing mail for
  it. Its data is kept for 30 days: the owner and admins still see it listed (`Household.removed`) and can restore it
  (`POST /api/household/members/:profileId/restore`) or delete it for good (`DELETE
  /api/household/members/:profileId?purge=1` with `{ "confirm": "DELETE" }`, section 6d). After 30 days the daily
  account tick deletes it. An owner cannot close a household while a removed dependent's data is still held.
- **An adult who is managed** has no login. The person managing them can mail them a private link
  (`POST /api/household/members/:profileId/share`); the page behind it (`POST /api/shared`, no session) shows who
  acts for them, the authorization signed in their name and every request made, and has one button that stops it all
  (`apps/api/src/shared-view.ts`). Only a hash of the link's token is stored. The stop is theirs, not a pause: the
  authorization signed for them is withdrawn and recorded, queued work is deleted, and `customers.stopped_by_person_at`
  is set. While it stands nobody can sign for them, resume the agent or start a scan (409 `stopped_by_person`), and
  a new link does not clear it. Only they lift it, from their page (`POST /api/shared/start`), or the operator at
  their request (`ops clear-stop <profile id>`); a new signature is still needed after that.

## 6d. Your data: export and deletion

`apps/api/src/account.ts`, routes in contracts `ACCOUNT_ROUTES`, tests in `apps/api/test/account.test.ts`.

**Export** (`GET /api/account/export`): a ZIP streamed as it is built, for the profile the request acts on (your own,
or a dependent you manage through `X-Sepia-Profile`; never another adult). Inside `sepia-export/`: `README.txt`,
`account.json` (the login: sign-in email, name and picture from Google, signed-in devices, phones registered for
alerts, plan, notice choices; not in a dependent's export), `profile.json`, `emails.json`, `authorization.json` (the
text exactly as signed, and every signature, replacement and withdrawal), `requests.json`,
`requests/<ref>_<broker>.json` (timeline, messages, form runs per request), `messages/*.eml` (replies byte for byte
as received; letters rebuilt from the stored text, since no raw copy of outgoing mail is kept) with
`messages/index.txt` and `index.json`, `form-runs/` (index and screenshots), `tasks.json`, `updates.json` (every
message Sepia wrote about the work), `case.json` (the facts of
the case and their sources, every step tried, everything sent in the person's name), `people-search.json`
(listings with the phone numbers on them, opt-outs, every scan and site result, and every single search with its proof) with `people-search/` (listing,
results-page and opt-out screenshots), `activity.json` (with the detail stored per entry), `household.json` (your
membership only) and `marketing.json`. `EXPORT_COVERAGE` in account.ts maps every table that holds a person's rows to
its export file, and a test fails when a new such table is not in it. Three exports per profile per hour; each writes
"You exported your data." to the activity feed and is emailed to the account.

**Deletion** (`DELETE /api/account` with `{ "confirm": "DELETE" }`): the signed-in login's own account only, whatever
the header says. One routine (`deleteProfileEverywhere`) serves accounts and dependents:

1. Pause the profile, delete its pg-boss jobs (queued turns, scheduled wake-ups, finished jobs), wait up to 30 s for a
   running turn to end.
2. Delete its files: `raw/<id>/` and `screenshots/<id>/` in `FILES_DIR`, or in S3 every object *version* under those
   prefixes (the files bucket is versioned; a plain delete would leave the data as a noncurrent version for 30 days).
3. In one transaction: requests, messages, form runs, tasks, events, the case with its facts and jobs, push tokens, the customer row and the household
   membership; for an account also the Better Auth user (sessions and accounts cascade, so every device is signed out)
   and pending magic links for its email. Mentions of the id in other rows (a guardian's "added a dependent" event, a
   dependent's guardian signature, `invited_by`, `households.created_by`) are replaced with `deleted`.
4. The mailbox is **tombstoned** for 365 days: `mailbox_tombstones` keeps only an HMAC of the address (key derived from
   `ENCRYPTION_KEY`). Inbound mail to it is dropped before lookup, unstored and unlogged, and onboarding never hands the
   address to anyone else. Self mode never tombstones (the mailbox is the person's own).
5. `deletion_log` gets one row: time, kind (`account` / `dependent`) and row counts. No ids, names or addresses. Logs
   carry the same counts only.
6. A job that was still running (a scan can run for an hour) may write rows and screenshots under the deleted id
   afterwards. An orphan sweep deletes every row and file that has no profile behind it. It runs 20 minutes and
   about two hours after each deletion (a delayed job that names no profile) and once a day.

A plan set to renew is not cancelled by deleting the account: `DELETE /api/account` answers 409
`subscription_active` (with where to cancel) until the person sends `"subscriptionAcknowledged": true`.

Households: an owner with other adults or pending invites gets 409 `owner_must_transfer_or_remove` (there is no
ownership transfer yet: remove them first). An owner whose household holds only dependents they manage (active or
removed earlier) gets 409 `dependents_need_confirmation` until they send `"deleteDependents": true`; then the
dependents, the household and the account are deleted. A member or admin is just removed from their household.

**What deletion cannot reach, stated honestly:**

- **Work in flight.** A web form the browser is filling at the very moment of deletion is not cancelled: it may still
  be submitted. Nothing new starts after it: the agent asks "may I still act?" before every letter, every reminder
  and every form try (`packages/agent` `stopped`), not once per turn. What the job writes is swept. Cancelling a
  running browser job needs a cancel call the browser service does not have yet.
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
  session table does not sign anyone in, and sign-in link tokens are stored hashed. Of where and on what device
  someone signed in, only a device label ("Chrome on Mac") and the network part of the address are kept, so the
  person can recognise their own devices in Settings and in a new sign-in notice; never the browser's own string or
  the full address. `apps/api/src/auth.ts`, tests in `apps/api/test/security.test.ts`.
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
- **The admin panel** (`/admin` in the web app, `/api/admin`, hosted only, off without `ADMIN_EMAILS`) shows the people who run the service which sites work,
  customers by number, money and trouble. Every look at one customer is written to a log that cannot be changed.
  [admin.md](admin.md).
- **Site checks** (`SITE_CHECKS`, off by default) open each people-search site's own search page about once a day, with no name typed, and
  tell the operator when a site that worked stops working or comes back. `apps/api/src/site-checks.ts`.
- **The hold switch.** `pnpm --filter @sepia/api ops hold-letters on` (or `OUTBOUND_PAUSED=1`) stops every outgoing
  letter, every new web form and every new agent turn at once, and a running turn before its next step, while
  inbound mail is still received and stored. A refused letter is not recorded as failed: the request goes back, and
  the turns that were skipped are queued again when the hold is cleared. A form already being filled still
  finishes. [deploy.md](deploy.md).
- **Email about the work and phone alerts** are decided by one job that writes from the record alone, in each person's own
  morning, and never twice: [customer-updates.md](customer-updates.md). Alerts carry a few fixed sentences and no personal data. A device is notified until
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
confirmation, and searches the sites again about every three months, sooner after a removal or a return, with the
money that removal does not need ([spend-limits.md](spend-limits.md#how-often-a-site-is-searched-again)).

- **Catalog:** `packages/broker-data/data/people-search.json` (loader `@sepia/broker-data/people-search`): 47 sites with
  their search URL template, opt-out URL, whether the opt-out takes the listing URL, how it is confirmed (email link,
  phone, none), whether it needs an account, the company family, and where each fact came from (`source`, `checkedAt`,
  `sources`). Unverified facts are `unknown`. Sites link to registry brokers by domain at runtime (`registryBrokerFor`).
- **Search:** `POST /search` on the browser service (same queue, limits and guard as `/fill`). It opens the site's
  results page, may type only the person's name, city and state, never leaves the site's domains, never visits opt-out,
  account, sign-up or payment pages (refused, or undone by going back), and returns candidates as validated
  structured output. A model that reads a page code cannot is held against what the page printed (`printed.py`): an address that was no link, or a fact that
  does not stand beside it, is dropped, and a link with exactly the searched name that it left out is added. Code, not the model, then opens each listing and screenshots it;
  when the site lets us in no further there (`listingsClosed`), nobody goes back that day. `POST /page` opens one listing's own
  page and returns its visible text line by line, the picture and the proof, for whoever checks it.
- **Matching:** `core.matchListing()` judges each candidate against the profile and what the person told us: `match`,
  `possible` or `no`, with reasons, the facts it used and what is missing, as data. No model decides. Two questions must be
  settled. A relative with the same name: the age fits within a year, or the same Jr/Sr. A stranger with the same name:
  telling facts (a past city, a relative they named, their own phone). An uncommon name needs one, or the current city. A
  common name, or one the bundled list (`core/src/name-frequency.ts`) does not know, needs two of different kinds, or
  their own phone and the age. An email never replaces an age. A phone or relative known only from another listing is a hint.
  A conflict (a wrong age or middle name, one wrong letter) is asked about when two telling facts agree, else it is "no".
  Anything only a search engine showed is asked about. A relative with the same name, as the person told us (`sameNameRelative`): an
  age that fits that relative and not the person is "no", and when both are nearly the same age no age settles it. `core.matchRecord()` finds an approved listing again among a site's
  records. The cases that must never come out as a sure match are in `packages/core/test/match.test.ts` and
  `match-cases.test.ts`.
- **The case, as two linked graphs** (`packages/db/src/cases.ts`; words in `packages/contracts/src/case.ts`):
  - *What is known:* `case_facts` holds each fact as `given`, `proven`, `lead` or `rejected`. `case_fact_links` says which
    listing showed it, with the words on the page, and which verdict used it. When a fact changes, the listings that used it
    are marked to be judged again (`listingsToJudge`).
  - *What was tried:* `case_intents` holds goals and jobs, each with its parent, reason, limits, result and the row that
    proves it. A job is `done` only with that row. The same work is there once, recognised by a keyed hash over the values.
  - *Claiming:* a worker holds a job for a limited time and renews it. One visit at a time per site is a unique index, over
    all customers. A holder that lost its job can write nothing. `recoverIntents` puts back jobs whose worker died.
  - *Sending:* before anything goes out in the person's name, `beginSubmission` reads their consent with their row locked and
    hands out a key, which goes to the browser service as `jobKey`. If nobody saw how it ended, it counts as `unclear`,
    and nothing more is sent for that listing until a look settles it.
  - Withdrawing the authorization, "Stop", or deleting the profile calls the jobs off in the same transaction.
- **The playbook** (`PLAYBOOK`, `PLAYBOOK_LEARN`; [playbook.md](playbook.md)) holds what all agents know about each site and broker: how to reach it, what its form
  asks, how requests ended. One gate in `packages/db/src/playbook.ts` writes it: it opens the stored record a note names, lets nothing about a person in, and
  passes a fact on once two customers' cases, a public page or staff bear it out. `teach` (`apps/api/src/playbook-learn.ts`) wraps the store, so whoever records a
  reply, form run, bounce or end of a request teaches it. `chooseWays` (`packages/agent/src/playbook.ts`) sets the way of each first request from it. The strategist
  (`packages/agent/src/strategist.ts`) proposes approaches; the rules, the draw and the comparison are in `packages/core/src/approach.ts`.
  - *Forms learned once:* `fillOnce` sends the known steps of a form along (`FillRequest.recipes`), the browser service takes them without a model or hands over midway
    (`services/browser/app/replay.py`), and a proven run brings new ones back (`FillResult.recipe`). `packages/db/src/playbook-recipes.ts` keeps, counts and retires them.
- **The investigator** (`INVESTIGATOR=off|shadow|on`, `INVESTIGATOR_ALLOW`; how to run it, read a case and repeat its trial: [investigator.md](investigator.md)). On, a scan is a
  *round* that a model, the lead, works step by step (`apps/api/src/case-work.ts`). Off, the scan job below runs as before.
  - *The loop:* a scan that is due opens a round and wakes the lead. It reads the case, plans the searches in groups, best first, each
    group with a reason that is kept, hands out what else is worth doing (six jobs at most wait at once), and stops. Code works through the plan
    (`workPlan`): three searches wait or run at a time, so that places stay free for what the lead decides next. Workers do one job each. What they find is judged at once, by code. Then the
    lead is woken when there is something to decide (`newsOf`: a listing, a fact, a page that was read), when six more sites shut us out and an engine can be asked (`SHUT_TOGETHER`),
    or when the plan has run out and few jobs are left. A site that has nobody wakes nobody. An answer of the person or a new detail wakes it too; without an open round, a city or
    name that an answer proved starts a short one that searches only with that.
  - *The lead* (`packages/agent/src/lead.ts`) sees ids and gaps (`case-file.ts` `toView`): "L4 on that site: city agrees, age
    missing". Never a name, an age, a place, an address or page text. It may search a site, compose a web search, open a
    listing, have a doubtful one checked afresh, ask the person, drop a direction, or say that nothing is left. It does not
    have to follow the default order. A line of the case says what can be done with it, so that the lead need not find out by being refused:
    what a site takes, whether it had its searches, when a listing's next look is planned, what is running. `look` answers in full only when a job ended.
  - *The plan* is kept encrypted on the round's goal (`planGoal`) and is gone when the goal closes. What the lead plans later goes ahead of the rest, or takes its place. Within
    a group the sites that answer often go first. A search the lead asks for by itself when no place is free goes into the plan too. Each is checked when it is planned
    and again when its turn comes (`checkSearch`). A site that gets one search a round is asked for the legal name and the current city.
  - *Code decides* what is allowed (`desk` in case-work.ts): sites of the round, facts of the case, one visit per site, no
    repeats, numbers, money, time. A refused job is written down with why and the lead is told. Three answers with a refusal in them end a waking: the calls of one answer
    were all written before the first was refused, so they count once. The
    lead can drop only what leaves no gap in the report, and a round ends early only when every site was asked and every
    unclear listing was opened.
  - *The checker* (`verifier.ts`) reads the saved page in a run of its own: the page and the name, not who asked or why. A
    value counts only when it stands in the page's main text, and an age, a city or a phone only in the part of it that is clearly the person's
    (`whose.ts`): not on somebody else's line or below another name, with or without a heading or an age, and not where it could be either's. What was left out
    (`elsewhere`) proves nothing, and a recheck does not hold its absence against an approved listing (`sameRecord`). Then code judges. A listing, sure match or not, is deleted
    only when plain code reads the same on the page; else the person is asked. Another name needs a line that says so and is never a relative's.
  - *Page before question:* a listing's own page is read once before the person is asked (`readFirst` in `core.frontier()`), also when it
    cannot change the verdict. A name on it that proves nothing yet is searched again on that site once the person said yes (`askedTooEarly`).
  - *Default order:* without a lead (a free audit, no model, a model that fails three times, or the money for it used up) the
    open directions of `core.frontier()` are worked through in its order, so a round never depends on a model.
  - *Following facts:* a city or name that only a listing of theirs shows is a `lead` and may start a search. It helps to
    prove another listing once the person confirmed that listing or an unrelated company shows it too.
  - *Money and stops:* `INVESTIGATOR_LEAD_USD`, `INVESTIGATOR_ROUND_USD`, `INVESTIGATOR_MAX_JOBS`, `_MAX_WAKES`,
    `_ROUND_HOURS`, `_OPEN_ROUNDS` (`roomForRound`: others wait as queued scans), inside the spend caps of docs/spend-limits.md (the lead counts as searching). Costs are in the ledger
    under the scan's id; those of removal forms and links name their listing and count for the round that was open then (`spentUnder`). They stop paid searching, and are
    never held back by the round. Right before each model search `reserveUsd` sets its likely cost aside, so jobs that run at once stay inside too.
  - *Removal* is in the same loop (`case-removal.ts`), and goes on between rounds for as long as a listing is up. The person's yes, a
    site's mail, a step that ended or a day that has come wakes the lead. It picks among: the site's own form (`opt_out`), the
    link the site mailed (`confirm_link`), another look (`recheck`), a letter ahead of its turn (`send_letter`), the person's own
    browser (`hand_over_removal`, `hand_over_look`, `hand_over_search`), or to wait some days and say why. A form the person said yes to and a
    link that came are done at once, also when the lead says nothing. It cannot drop them.
  - *Before anything goes out* the worker reads the yes to the listing, consent, plan, hold and money again, for letters too, and the store gives one key per
    submission, or none. `VisitOptions.ready` asks once more inside the site's lock, and the form waits a minute at most for a browser. One try per job; the next one comes days later. Within a job the browser service refuses to send the same form with the same values twice. When nobody saw how it ended, or the site mailed no
    link in two days, a look comes before anything is sent again. If the site does not let us look, another way is taken. Where no form of ours is out and the
    company got a letter, or the person a card, the listing is looked at on the same days all the same.
  - *A yes taken back,* by the person or by code (`reopenListing`, `approveListing`), calls off every job of that listing in the same transaction.
  - *No look could read the page:* the form went out, the planned looks are over and the last one saw nothing. The person gets a card with the listing's address
    (`hand_over_look`), and the company a letter where it takes one. Still there: that try did not work. Gone: noted as their word, never as proof.
    The store closes the card with whatever ends the question (`setListingStatus`, `approveListing`, `reopenListing`), and an answer older than the last request is ignored.
  - *Gone* is what the page says, or a 404 or 410 on a page that names nobody of that surname and is no wall (`pageIsAway`).
  - *A form that asks for a human check or refuses us* is not tried again. The person gets a card: the page, what to type (made
    when the card is opened, never stored on it) and two buttons. For a search it is a ready search on the site and on an
    engine, which they open on their own device (`readySearch`, the only place to add another kind). The address they paste
    (`POST /api/tasks/:id/listing`) is a lead like any other: on that site only, opened where we are let in, and asked about.
    Two such searches are open at most.
  - *Sister sites:* sites with the same `optOutGroup` in the catalog get one request, because the owner's own page names them
    all. The same owner alone is not enough. Each listing is still looked at by itself.
  - *What the person sees* (`case-now.ts`, `case` in `GET /api/people-search`, null where the investigator is off): the running step, those that wait,
    those planned for a day, the last finished ones with their result, the open cards, and their answer about search engines. Fixed
    sentences filled with the person's own details. The lead's reason is the one text of a model's. It is kept with ids in brackets
    (`keepWhy`), which are written out when it is shown (`plainWhy`), without the kind the lead put before them. One with machine words, an unknown id or a doubled word gives way to the step's fixed reason.
    The screen is `apps/app/app/people-search.tsx` with `src/case/`, the same with the investigator off. Every sentence on it (the answer, where a listing
    stands, its story, the other sites) is a function in `src/lib/case.ts`, and "gone" is said only on `provenGone`.
  - *Letters* are not the lead's to hold back: they start with the signature, in agent turns, whatever the case is doing. A turn
    of somebody whose case is on leaves people-search listings alone (`Turn.caseWork`).
  - *Off again:* waiting steps are called off, what may have been sent is written on its listing, and the flow below goes on. `ops investigator stop` does it for
    everybody while the service runs (`stopInvestigator`, a switch in `ops_state` that `investigatorFor` reads): running jobs are told to end and write down themselves how
    they did, and an agent turn leaves a listing alone while its form is on its way (`underWay`). `ops investigator start` lets it go; the case then waits for a turn that still runs.
  - *Sites closed to everybody:* from `siteAnswers`, which counts real answers and refusals and never our own outages. Closed after three
    refusals and no answer, for a week from the last one. Then one search goes there again.
  - *One visit per site* holds over everything that runs, opt-outs and site checks too (`one-visit.ts`).
  - *Queues:* `case-lead` (one runs and one waits per person), `case-work` (nudges; the jobs are in `case_intents`),
    `case-tick` (every minute: jobs whose worker died, rounds nobody woke).
  - *Shadow* (`case-shadow.ts`): after an ordinary scan the lead works the case on paper and gets the answers that scan
    recorded. No site is visited and nothing is shown. The log line "shadow round done" compares it with the fixed order.
  - A model provider's own web search is refused for every model call (`harness.ts` `refuseHostedSearch`).
- **Web search** (`WEB_SEARCH=on`, off by default): one of the lead's tools, done in our own browser, no search service.
  - *The query:* the lead names facts by id, a spelling, sites and a few fixed words. `core.composeWebQuery()` checks it, fills
    in the text and quotes it. A relative can narrow a search and never be its subject. Phones and emails are never sent.
  - *The engines:* `POST /web-search` opens one results page and reads it (`services/browser/app/websearch.py`, `serp.js`). The
    order is `WEB_SEARCH_ENGINES`. One that shows a human check or refuses rests for the round, at least six hours for
    everybody, and nothing is done to get past it. "Too many" (429) without a check is a pause of half an hour (`core.engineTurns`). One that answers something else is passed over. Queries are few and spaced.
    Where an engine hides the address behind its own link, the browser reads where the link leads and stops before the site
    is visited.
  - *What it proves:* that the engine showed it (engine, query, time, a picture of that result alone, its text and sha256). It
    can make a listing "possibly you" and give its address on a site that is closed to us. It never makes one "this is you"
    or "gone".
  - *What is kept:* result pages and the strangers on them go when the round ends. Domains that look like people-search sites
    we do not know are kept for staff (`unknown_sites`, the panel's Sites page): the domain alone, and none with a name in it.
  - *Whose choice:* on for everybody with removal until the person turns it off (`webStanding`), under Information. Setup says it in a sentence, and a note stands in
    the record before the first query (`tellAboutWebSearch`). A no from the time when a card asked stays a no, and cards still open are closed when the service starts
    (`closeWebQuestions`). Turned on again after a round, a short one follows for the engines (`webFollowUp`). The switch is read again right before each query. The privacy policy names the engines when the site is built with `PUBLIC_WEB_SEARCH_ENGINES`.
- **Who may be searched** (`apps/api/src/identity.ts`): the account holder, and dependents an adult vouched for (the
  statement stored is always the server's own text, `contracts ATTESTATION_TEXT`, encrypted; the client only says
  which version it showed, and another version is refused). The legal name locks once the authorization is signed; changing it takes
  a new signature on the text for the new name (`apps/api/src/profile.ts`), puts what was found under the old name
  back to "not confirmed", searches again, and is allowed twice in 90 days (`NAME_CHANGES_PER_90_DAYS`). One account
  may have six different names searched in a year, and that counts every name a search runs for: each profile's
  legal name and each "other name" listed on it. An other name must keep the first name (or a nickname of it) or the
  surname of the legal name, or be a name the account already had searched (`allowOtherNames`). "That's me" before anything is signed is kept and waits; removal
  needs a signature that names the profile as it is now. None of this applies in `self`.
- **Scan job** (`apps/api/src/people-search.ts`, pg-boss `people-search-scan`, one scan per customer at a time, two
  sites at a time): searches every searchable site under the legal name, then under the other names and past cities
  the person listed (capped, only where the first search got an answer, and by plain code only: an extra search
  never calls the model, so sites only the model can read get none unless `PEOPLE_SEARCH_EXTRA_AI_SEARCHES` is set),
  retries a search whose page could not be read once on `BROWSER_MODEL_STRONG` (never one that met a human check or a refusal), opens a `possible` listing's own page to compare more detail (a "deep check", never in the
  free audit; its spend is capped per scan and stored on the scan), stores results (`people_search_*` tables, PII
  encrypted, screenshots under `screenshots/<profile>/ps/`), records `broker_stats` per site (`ps:<site>`).
- **How a search ended** is one of five, and each has to be shown, not assumed: `found`, `none` (the page says in words that it
  has nothing for the name searched), `captcha_failed` (the page is a human check), `blocked` (access denied, too many
  requests, a paywall) and `failed` (nothing on the page could be read as an answer). `none` is about one page on one day: it
  never settles a listing (see "Removed" below) and is never worded as "you are not listed".
- **The record of every search** (`people_search_attempts`): one row for each name, each place and each second try, written as
  soon as the search is over. It holds what the browser service reports (`contracts SearchProof`): the name and place searched, start and
  end time, the web address it started and ended on, the page title, the sentence that decided the outcome (word for word, or none), why
  there is none (`contracts SearchWhy`), whether the name was sent at all, the HTTP status and which browser it was,
  plus the sha256 of the screenshot, all encrypted. A service that is down or too old to report leaves a record with those
  fields empty. `people_search_results` stays the one outcome per site and scan, and names the screenshot of the search
  that decided it. `GET /api/people-search` returns per site `outcome` and `attempts` (the newest scan's), and in `totals` how many
  sites answered, asked for a human check, want something first (`wantsFirst`), refused (`turnedAway`) or could not be read;
  `GET /api/people-search/attempts/<id>/screenshot` is the picture. Only for the profile the request acts on. All of it is in the export
  (`people-search.json`, `searches`). Each look at a listing's own page after an opt-out has a row too, with `listing_id` and
  the verdict (`gone`, `listed`, `unreadable`): it is what "Removed" rests on, shown as the listing's `check` and exported as
  `listingChecks`. A deep check has none. A search that failed on our side is counted as `notSearched`, never against the site. A newer
  search that could not be read and does not replace the result is given as the site's `latest`.
- **Schedule:** a daily `people-search-tick` queues each customer's first scan, then a scan of the sites whose turn has come (at most one a
  week; `searchAgainAt`: 90 days after a site's last search, 30 where an opt-out was sent, a listing was just removed or one came
  back within a year), and a daily retry of sites that could not be read in the last four days. It also settles opt-outs whose confirmation email never came
  (two days: sent again once, then marked failed) and deletes "possibly you" listings nobody answered and no scan
  has seen for 35 days.
  The first scan also starts when first letters are approved.
- **Modes** (`PEOPLE_SEARCH_MODE`, per-profile override by the operator only: `pnpm --filter @sepia/api people-search
  mode <email> approve`):
  - `approve` (the hosted default): every listing waits for the customer's "Yes, that's me". Then Sepia does the
    rest: opt-out, confirmation email, evidence, re-scan, re-removal of a listing that comes back.
  - `dry_run` (the default in `dev` and `self`): search, match and screenshot only. A confirmed listing gets a written
    plan of what would be submitted; nothing is ever sent to a site.
  - `auto` (operator only, one profile at a time, never an environment default): sure matches are approved without
    asking, whenever they are seen unanswered; a possible match still asks.
- **The record acted on:** where an opt-out form lists several people, the browser gets what the approved listing
  showed (name, age, places, relatives) as read-only facts it can never type, and reports the record it chose. The
  model's report alone counts for nothing (it was handed the listing's link and facts and could repeat them), so the
  browser service also reports what its own code saw (`services/browser/app/seen.py`): which values were really
  typed, whether a page of the run printed the reported record (its name with the age, places and relatives close
  by, and its link among the page's links) with no click of the run inside another person's row or card, and how
  many people of that name a page showed. Code then decides
  (`agent/src/people-search.ts checkPick`). A run counts when the listing's link was typed into the form, or the
  reported record was on a page and is the listing (its own link, or a match by `core.matchListing()`), or no page
  of the run showed anyone of that surname (a form that only takes an email address). The page behind a confirmation
  link may name one person without a report only if the form before it told the site which record
  (`people_search_listings.record_known`), and may name nobody only if the form before it passed this check
  (`pick_checked`). Every run that may have been sent is checked, also one the page did not confirm. The service
  also refuses a click inside another person's row or card before it happens (`seen.py another_record`: the
  listing's link decides; without it, a record with another first name, an age more than a year off, or places of
  which none is the listing's). More than one fitting record, an unconfirmed one, or nothing to go by
  stops the opt-out (`needs: pick`) and asks the customer once; the rule is the same on every site, whatever the
  catalog says about its form. A form already sent is not counted and its confirmation is not opened: for a week
  every email from that site that names no listing is tied to the stopped listing and closed unopened, by code,
  whatever order the emails arrive in. Another listing waiting on that site waits the week out and is then sent
  again. Adding a birth year, a relative or a past city tries a stopped opt-out again, as one more of its four
  rounds.
- **An address is not a person:** a listing the customer approved is trusted at its address only while the address
  still shows that record (`core.sameRecord`: the same name, an age within two years, no other middle name or
  suffix, a shared place or relative where both show any). A site can put the next namesake at the same address.
  When it shows somebody else, the approval is dropped, nothing is sent or sent again, and the customer is asked
  "Is this you?" about what the address shows now.
- **"Removed" needs proof:** `submitted` and `opted_out` (the site confirmed the request) are shown as sent, not as
  removed. A listing becomes `removed` only when a scan opened its own page, the browser ended on that address, and
  the page says that the record is not there and no longer names the person
  (`apps/api/src/people-search-proof.ts`). The common wordings ("page not found", "this record is no longer
  available") count only when they name the page or the record and the page says little else (400 characters or
  fewer). On a longer page, or one the browser was redirected to, only the site's own wording counts, which is added
  to the catalog as `goneText` once it has been read on the site. A block or firewall page, an error, a blank page,
  the home page, a search page or a page that mentions "404" or "removed" in passing proves nothing; the listing
  then stays "sent, checking". A removed listing seen again is opened again; one still up a week after the opt-out
  counts as a failed try, and the fourth such round ends in `failed`: no card, a line in the feed, and the
  operator's alert. A `failed` listing whose form went out is still read by later scans, and becomes `removed` if
  its page says so.
- **Two levels of "gone"** (`PeopleSearchListing.gone`): `page`, that page says so. `site`, the site's own searches with the look or
  after it, by the name and place the listing was found under and by those of today (`searchesForGone`), were all answered and show no
  listing that may be them either; only then the app says "no longer found". `not_seen`: an opt-out went out and
  the site did not let us look. The investigator searches afresh as soon as a page is gone; otherwise the next scan does.
- **Confirmation mail:** mail that names none of our requests is tagged `ps-<listing>` only if the sender is on that
  site's domains, SPF or DKIM passed (neither failed), and the customer has an opt-out on that site waiting for mail.
  Each waiting listing gets its own email (an email that contains a listing's link is that listing's; otherwise in
  the order the opt-outs were sent), also across brands that share a mail domain. The agent opens a link only from
  such mail, only on the site's own domains (`core.linkAllowed` on the site), and only for a listing that is still
  approved and still waiting.
- **"Not me":** stops everything for that listing at any step, also after the form was sent (no confirmation link is
  opened). The listing's name, age, places, relatives, phones, reasons and screenshot are deleted. What stays is the
  listing's address (so it is not asked again) and keyed digests of its phones and relatives, which cannot be read
  back and only count against other listings that show the same ones. It never ties another listing to the
  customer. An "Is this you?" card keeps no details of the listing once it is answered or expires.
- **Hand-offs, only when Sepia truly cannot:** a phone call or SMS (`needs: 'phone'`) or an account with a password
  (`needs: 'account'`), or a form that asks our browser for a human check or refuses it (`needs: 'site'`, the person sends it from their own
  browser). These are resumable blockers: the listing keeps its approval, URL and evidence so a future
  phone driver (per-customer numbers) or account driver (encrypted vault) can resume without re-searching. Until then
  the customer gets one task with one button. An opt-out that keeps failing is not a hand-off: after four failed
  rounds (two tries each, 1, 3 and 7 days apart) the listing is `failed`, the feed says it is on our list, and the
  operator is alerted; `people-search retry <site id>` puts every such listing on a site back to work after a fix (where the form is closed to our browser, with one more card for the person).
  **An ID demand is never a hand-off:** it is refused in writing to the site's registry broker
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
- **Today's split:** counted from the catalog by `auditFacts()` (`@sepia/broker-data/people-search`): how many sites
  are listed, how many can be searched, and which ones the free audit reads. No opt-out has been proven on a real
  site yet (docs/ROADMAP.md, M0). Whitepages and 411.com need a person for now (phone confirmation). PeekYou no
  longer runs (its domain was taken over after a Daniel's Law settlement).
- **What the operator sees:** `pnpm --filter @sepia/api removals` prints, per site and over all customers, searches
  by outcome (the free audit's too), opt-outs and why they failed, and where listings are stuck.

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
| 3 | Browser service: Browser Use and Chromium. Measure, on real broker forms and across models, how often a form goes through and how often a human check stops it | OpenRouter key |
| 4 | Dashboard and auth: signup, authorization, progress, activity feed, "Needs you" | — |
| 5 | Cloud: Lightsail and SES, staging with redirected mail, then production | AWS account, mail domain |
| 6 | Complaint packets, yearly re-requests, billing | Stripe (later) |

---

## 9. Before launch

- Legal review of `packages/core/src/laws.ts` and `letters.ts`, which are sent in customers' names.
- A signed authorization from every customer. Registration as an authorized agent where required, such as the
  California Secretary of State.
- A privacy policy and terms of service. Customer data export and deletion exist (section 6d); the privacy policy must
  say what they cannot reach: backups for up to 30 days. Raw inbound mail at SES is now deleted once handled (7 days
  at most), so the policy's "up to 90 days" can come down.
- Healthy SES reputation: warm up gradually and keep an eye on bounces.
