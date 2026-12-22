# Marketing email: opt-in product updates

Sepia may send occasional product email, mainly to nudge free accounts that ran the audit and have not upgraded. It
is **opt-in only**, sent on a path of its own that can never touch broker letters or customer email, and every
message carries the legal minimum (who we are, our postal address, a working one-click unsubscribe).

| Piece | Where |
|---|---|
| Consent records, suppressions, campaigns, sends | `packages/db/src/marketing.ts`, migration `0005_marketing.sql` |
| Sender (Postmark broadcast stream, Mailpit in dev) | `packages/mail/src/marketing.ts` |
| Consent routes, one-click unsubscribe, webhook events | `apps/api/src/marketing.ts` |
| Segments, campaigns, lifecycle email | `apps/api/src/marketing-campaigns.ts` |
| Rendering (markdown → HTML + text) | `apps/api/src/marketing-email.ts` |
| Operator CLI | `apps/api/src/marketing-cli.ts` |
| Campaign files | `apps/api/marketing/*.md` (lifecycle copy: `apps/api/marketing/lifecycle/`) |
| App: sign-up box, Settings toggle | `apps/app/src/auth/AuthForm.tsx`, `apps/app/app/(tabs)/settings.tsx` |
| Disclosure ("Used for … · Sent to …") | `packages/core/src/fields.ts`, field `productUpdates` |
| Tests | `apps/api/test/marketing.test.ts`, `packages/mail/test/marketing.test.ts` |

## How consent works

- **Off by default.** No consent record means opted out. Nobody is ever opted in by us, by an import we did not get
  consent for, or by Postmark reactivating an address.
- **Where people opt in:**
  - `/register`: an unticked box, "Send me occasional product updates and tips. Unsubscribe anytime." The account does
    not exist until the magic link (or Google) completes, so the app keeps the choice on the device and sends it once
    after sign-in (`SignupConsentSync`). The API records a `signup` choice only as an account's **first** record, so it
    never overrides a later choice. An unticked box is recorded too (`note: box left unticked`), as proof of the
    default.
  - Settings → **Email from Sepia → Product updates**, a switch, on any device, at any time.
- **What a record holds** (`marketing_consents`, one row per change, append-only: a database trigger refuses
  `UPDATE`): opted in yes/no, time, source (`signup`, `settings`, `import`, `unsubscribe_link`, `postmark`,
  `operator`), the wording version and its exact text (`MARKETING_CONSENT_WORDING` in `@sepia/contracts`), and the IP
  address and browser of the request when there was one (encrypted like other PII). The newest row is the current
  choice. A change to the state it is already in is not recorded again.
- **Changing the wording:** edit `MARKETING_CONSENT_WORDING.text` **and** bump its `version`. Records keep the version
  people actually saw; the API refuses an opt-in that names an old version.
- **Whose consent:** a login's (the Better Auth user). The routes always act on the signed-in login, never on the
  profile in `X-Sepia-Profile`: a guardian viewing a dependent changes only their own choice. Dependents have no login,
  so they can never be opted in; household members are emailed only if they have their own login and opted in
  themselves. Self mode has no marketing email at all.
- **Export and deletion:** `marketing.json` in the data export (current choice, every record with IP and browser,
  every product email sent). Account deletion deletes the records, the suppression and the send rows in the same
  transaction as everything else.

### Unsubscribing

Every way ends as a consent record, and the two sides (our database and Postmark's suppression list) are kept in step:

| How | What happens |
|---|---|
| Settings switch | `settings` record; if it turns email off after it was on, the address is added to the broadcast stream's suppressions in Postmark (and removed again when turned back on) |
| Our one-click link in the email | `GET /api/marketing/unsubscribe?token=…` (no sign-in) records `unsubscribe_link` and shows a short page; `POST` to the same URL is RFC 8058 one-click. The token is an HMAC (key derived from `BETTER_AUTH_SECRET`) of the account and campaign; it never expires and can only ever turn email off |
| Postmark's own link and `List-Unsubscribe` header | Postmark suppresses the address on the stream and sends a **SubscriptionChange** webhook; we record `postmark` |
| Spam complaint | suppressed (`spam_complaint`) and consent withdrawn |
| Hard bounce on the broadcast stream | suppressed (`hard_bounce`); consent is kept, nothing is sent while suppressed. A Postmark reactivation lifts the suppression but never opts anyone in |

A SubscriptionChange older than the account's newest consent record is ignored (for example Postmark confirming a
suppression we pushed just before the person opted back in). Events from any other stream never touch marketing.

## Who can be emailed

Every recipient is a login whose newest consent record says yes **and**: has a verified sign-in email, has its own
profile, is not a dependent, is not suppressed, and whose address is not on one of our own mail domains or any
broker's address. Deleted accounts have no login row, so they never appear. Nobody gets two marketing emails within
3 days (`MIN_GAP_MS`), and nobody gets the same campaign twice: every send is first claimed in `marketing_sends`
(unique per campaign and account). Consent and suppression are read again right before each send.

Segments (`selectSegment`):

- `all_opted_in`: everyone above.
- `free_not_upgraded`: of those, accounts without a paid plan (their own, or a Family owner's that covers them).
  While `BILLING_MODE=beta` everyone counts as paid, so this segment is **empty**; `MARKETING_BETA_FREE_SEGMENT=1`
  (testing only) counts accounts without a bought plan as free.

## Writing a campaign

A campaign is one markdown file in `apps/api/marketing/` with front matter:

```markdown
---
id: 2027-01-new-sites          # optional; default: the file name. Never reuse an id: it is what stops double sends
subject: Five more sites your audit now reads
preheader: The line inboxes show after the subject.
segment: free_not_upgraded     # optional, informational
---
Short paragraphs. **Bold**, *italic*, [links](https://…), `-` and `1.` lists, `##` headings.

[See the plans]({{pricing_url}}){.button}
```

- Variables: `{{app_url}}`, `{{pricing_url}}`, `{{audit_url}}`, `{{settings_url}}`. An unknown variable stops the send.
- Links must be `https://` (or `mailto:`); raw HTML is escaped. No images beyond the logo; no tracking: Postmark
  `TrackOpens: false`, `TrackLinks: None`, nothing in the email loads from a server (the logo is an inline image).
- The footer is added for you: why they get it, Postmark's unsubscribe link, our one-click link, Settings, and
  `COMPANY_POSTAL_ADDRESS`.
- Voice: calm and plain, like the site. Say what is true, no countdowns or fake scarcity. A product email is held to
  the same rule as the site: it describes only what the code does today, says "in testing" for what
  `packages/brand/src/plans.ts` marks that way, and never promises that a listing or a broker record will be removed.
  Calls to action name the next step ("See the plans", "See your audit"), never a result and never "pay to …".

## Sending a campaign

From the repo root (the API's environment, `.env` or the server's):

```sh
pnpm --filter @sepia/api marketing preview apps/api/marketing/2026-12-what-your-agent-does.md   # writes <tmp>/sepia-marketing/<id>.html and .txt
pnpm --filter @sepia/api marketing test apps/api/marketing/2026-12-what-your-agent-does.md --to you@yourmail.com
pnpm --filter @sepia/api marketing segments                                                    # how many each segment holds
pnpm --filter @sepia/api marketing send apps/api/marketing/2026-12-what-your-agent-does.md --segment free_not_upgraded             # dry run
pnpm --filter @sepia/api marketing send apps/api/marketing/2026-12-what-your-agent-does.md --segment free_not_upgraded --confirm   # send
pnpm --filter @sepia/api marketing status 2026-12-what-your-agent-does
```

- `test` sends one copy (subject prefixed `[Test]`) only to the **verified sign-in email of an existing account**, and
  records nothing.
- `send` is a dry run unless `--confirm`: it prints the segment size, how many already got this campaign, how many were
  emailed in the last 3 days, and how many it would send. With `--confirm` it sends at 2 per second; a run that stops
  half-way can simply be run again (sent accounts are skipped, failed ones retried).
- Every command refuses to send while `COMPANY_POSTAL_ADDRESS` is empty (`preview` shows a placeholder instead).
- In dev the same commands send to Mailpit (<http://localhost:8025>), which gets our own `List-Unsubscribe` headers.

On the server: `dc exec api pnpm --filter @sepia/api marketing send /repo/apps/api/marketing/<file>.md --segment …`.

## The lifecycle email

"Your audit found N listings" (`apps/api/marketing/lifecycle/audit-found-listings.md`, campaign id
`lifecycle-audit-listings`): once per account, to opted-in accounts in `free_not_upgraded`, at least a day after their
**first** people-search audit finished with at least one listing. Audits that finished more than 14 days ago are left
alone, so turning automations on later does not email anyone about an old audit. It runs hourly on pg-boss
(`marketing-tick`) only with `MARKETING_AUTOMATIONS=on` (default off; the API refuses to start with it on and no
postal address). In beta it sends nothing unless `MARKETING_BETA_FREE_SEGMENT=1`.

## Setup (owner)

Done already: the **Broadcast** stream `product-updates` on the production server, and the sending domain
`news.sepiaprivacy.com` with DKIM and Return-Path verified. Then:

1. **Webhook on the broadcast stream:** Postmark → server → `product-updates` → Webhooks → Add webhook: URL
   `https://api.sepiaprivacy.com/api/mail/postmark`, HTTP Auth user `postmark`, password `POSTMARK_WEBHOOK_SECRET` (the
   same secret as the letters' webhook); events **Bounce**, **Spam Complaint** and **Subscription Change**. Leave Open
   and Click off.
2. **Unsubscribe handling** on the stream stays Postmark's default (Postmark adds its link and the one-click
   `List-Unsubscribe` headers). Our own link is in every email too.
3. **Server `.env`:** `POSTMARK_BROADCAST_STREAM=product-updates`, `MARKETING_DOMAIN=news.sepiaprivacy.com`,
   `MARKETING_FROM=Sepia Privacy <updates@news.sepiaprivacy.com>`, `COMPANY_POSTAL_ADDRESS=<legal name, street, city,
   state, ZIP>`; later `MARKETING_AUTOMATIONS=on`. `./deploy.sh`.
4. Staging first: `MAIL_REDIRECT_TO` also redirects marketing email. Send a `test` to yourself and check it in Gmail and
   Apple Mail: the logo, both unsubscribe links, the address, and that Postmark shows it on `product-updates`.

## Legal checklist (before the first real campaign)

- [ ] **Consent (GDPR / UK GDPR, PECR, CASL):** opt-in box unticked, not bundled with the terms, wording recorded
      with version, time, source, IP and browser. Records kept as long as the account; withdrawal as easy as giving it.
- [ ] **CAN-SPAM:** true From (`Sepia Privacy`), honest subject lines, identified as a product email in the footer,
      valid physical postal address (`COMPANY_POSTAL_ADDRESS`: a street address, a registered PO box or a private
      mailbox), a working unsubscribe that needs nothing more than one click, honoured at once (well within 10 days),
      and kept working for at least 30 days after each send.
- [ ] **One-click (Gmail / Yahoo bulk-sender rules, RFC 8058):** `List-Unsubscribe` and `List-Unsubscribe-Post`
      (Postmark adds them on broadcast streams), DKIM on `news.sepiaprivacy.com`, DMARC on the parent domain, spam
      rate watched in Postmark.
- [ ] **No tracking** without consent: no pixels, no rewritten links (checked by tests).
- [ ] **Separation:** marketing only on `product-updates` from `news.sepiaprivacy.com`; letters and sign-in mail never
      share its stream, suppressions or reputation (the sender refuses otherwise).
- [ ] **Who:** only verified sign-in emails of accounts that opted in themselves; never dependents, never addresses a
      broker or a form gave us, never a purchased or imported list without proof of consent.
- [ ] **Privacy policy** says product email is optional, opt-in, sent through Postmark, never shared, and how to stop
      it (the "Product updates" disclosure in the app says the same).
- [ ] **Copy:** no fake urgency, no "pay to …"; claims about what the agent does match what it does today.
