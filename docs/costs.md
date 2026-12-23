# Costs

**Status, December 2026:** nothing has run for a real customer yet. Most numbers below are assumptions. No margin
is claimed on this page or anywhere else until the "Measured" column is filled from real runs.

What is certain is the ceiling: a spend cap stops the AI work for a profile at **$3 in any 30 days and $25 in any 12
months** (the defaults, see [Caps](#caps)). Every model call and browser run is written to a spend ledger, and the
operator's report reads it. So the unknowns below are bounded, and they stop being unknown as soon as someone uses
the product.

## How to read this page

Every number carries one of four labels.

| Label | Meaning |
|---|---|
| **Measured** | Observed in a run of this code, with the date. |
| **List price** | The provider's published price on the date given. A price, not our usage. |
| **Counted** | Counted from data in this repo. Reproducible. |
| **Assumed** | A guess. Nobody has checked it. Replace it from the ledger. |

## Where the measurements come from

- **The spend ledger** (`spend` table, `packages/db/src/spend.ts`). One row per batch of model calls (an agent turn,
  listing research) and per browser run that used a model (a web form, a people-search search, an opt-out), with
  the profile, the kind, the model, the dollars and how the run ended.
  - Agent turns record what OpenRouter billed.
  - Browser runs record the cost the browser service reports. The service does not report one yet, so those rows
    are **estimates**: model steps times `BROWSER_STEP_COST_USD` (default $0.01, assumed). They are marked
    `estimated` in the ledger and counted apart in the report.
- **The weekly report:** `pnpm --filter @sepia/api removals` (`--days 30` for another window). It prints cost per
  customer (median, p90, p99, most), cost per kind and per outcome (what a form that worked cost, and one that
  failed), the most expensive profiles, who a cap has stopped, failures by reason per broker and site, and what is
  stuck by state and age.

To fill this page: run one real removal end to end, then copy the report's numbers into the "Measured" column.

## What one customer costs: measured against assumed

Volumes are for one person in California, first year.

| Driver | Volume | Unit cost | Measured |
|---|---|---|---|
| First letters by email | 682 brokers. **Counted** (2026-12-22, `lettersFor(brokers, 'us-ca')`) | Outbound email through Postmark. Price not recorded in this repo: **unknown** | No |
| Reminders, final notices, answers | **Assumed**: about as many again as first letters. Depends on how many brokers stay silent | Same | No |
| Broker replies received | **Assumed**: several hundred | Inbound email through Amazon SES: $0.10 per 1,000 plus $0.09 per 1,000 chunks of 256 KB. **List price** (December 2026) | No |
| Model turns that read replies | One turn per batch of new mail | Default model `anthropic/claude-haiku-5.5`: $0.10 per million tokens in, $0.50 out. **List price** (the catalog bundled with the agent library). Cost per turn: **not measured** | No. Ledger kind `turn` |
| Second reading of unclear replies | **Assumed**: a small share of replies | `anthropic/claude-sonnet-5.5`: $2 in, $10 out per million tokens. **List price**. About 20 times the cheap model per token | No. Ledger kind `turn` |
| Broker web forms | 39 brokers take no email. **Counted**. Plus brokers whose letter bounces or who answer "use our form": **assumed**, could be 100 or more | Browser model `openai/gpt-6.1-terra`: $1 in, $5 out per million tokens. **List price**. Up to 40 steps with screenshots, two tries per round. Cost per try: **not measured** | No. Ledger kind `form` |
| People-search search that needs the model | Up to 43 sites a scan; plain code reads 7 of them. **Counted** | About $0.06 a search. **Measured** once, 2026-12-22 | One measurement |
| People-search search read by plain code | The 7 sites of the free audit | $0 in model calls. **Measured** 2026-12-22. Cloud browser time: **not measured** | Partly |
| A full paid scan | 43 sites, a second try on failure | $0 to about $5. **Computed** from the one $0.06 measurement, not measured as a whole | No. Ledger kind `scan` |
| Listing research (telling namesakes apart) | Once per scan when listings are unclear | Capped at $0.01 a scan (`LISTING_RESEARCH_MAX_COST_USD`). **By design** | No. Ledger kind `research` |
| People-search opt-outs | One per listing confirmed, two tries a round, four rounds (1, 3 and 7 days apart) | Same browser model as forms. **Not measured** | No. Ledger kind `opt_out` |
| Files (raw mail, screenshots) | **Assumed**: tens of megabytes | S3: $0.023 per GB a month. **List price** | No |

What this table does not support: any figure for "cost per customer". The earlier version of this page said $1 to
$3.50 in the first month. That was not measured, and the audit of 2026-12-22 found it likely low by several times
for web forms and scans. It has been removed.

### Known cost problems that are still open

These are in the code today and make the numbers above worse. The caps bound them; they do not fix them.

- **Every clean site costs a model search.** The code reader cannot tell "this person is not listed" from "I could
  not read the page", so a paid scan starts the model on every site where nothing was read. A customer whose
  listings are all gone costs the most to re-scan.
- **A failed broker form is run twice in a row on the same model**, then again after 1, 3, 7 and every 30 days.
- **Nothing is sent to a broker a second time.** If re-requests are built later (data comes back), letters, replies
  and forms per customer per year go up by a multiple. That is not priced anywhere on this page.
- **Browser runs have no dollar ceiling of their own.** A run can cost what its steps cost; the cap is checked
  before the next run, not during one.

## Caps

`packages/agent/src/budget.ts`, checked before every agent turn, web form, scan, listing research and opt-out.

| Setting | Default | What it does |
|---|---|---|
| `SPEND_CAP_MONTH_USD` | 3 | Model dollars per profile in any 30 days |
| `SPEND_CAP_YEAR_USD` | 25 | Model dollars per profile in any 365 days |
| `SPEND_CAP_GLOBAL_DAY_USD` | 20 | Model dollars for every profile together in one UTC day |
| `SPEND_CAP_SCAN_SHARE` | 0.5 | The part of the month's and the year's cap that people-search scans may use (0 to 1) |
| `BROWSER_STEP_COST_USD` | 0.01 | Assumed dollars per model step, for a browser run that reports no cost |
| `AGENT_MAX_COST_USD` | 0.25 | Model dollars for one agent turn |
| `AGENT_EARLY_STOPS_PER_DAY` | 4 | Turns cut short in 24 hours before retries wait for the daily check |

0 turns a cap off. The windows roll, so there is no reset day.

Over a profile's cap:

- No model call and no browser run is started for that profile. Other profiles are not affected.
- Work that needs no model goes on: first letters (code picks the brokers and writes them from templates),
  reminders and final notices at their deadlines, and setting unverified mail aside.
- Replies wait unread. A broker whose reply is waiting is not sent a reminder.
- A scan reads only what plain code can read. Sites only a model can read are marked as waiting, not as failed,
  and are searched once there is room.
- The person sees one line a day in their activity feed saying the AI part is waiting and what continues.
- The profile is listed in the weekly report under "Stopped by a spend cap now".

### Scans have a share, removal has the rest

Removal comes first. A full scan is about 40 model searches in an hour, and it starts the day a plan is approved.
Counted against the same pool as everything else, one scan could use the whole month and leave nothing to read what
brokers answer, open a confirmation link or fill a form.

So scans (each search, and the research that tells namesakes apart) may use only `SPEND_CAP_SCAN_SHARE` of each cap:
by default $1.50 in any 30 days and $12.50 in any 365 days. Agent turns, web forms and opt-outs can use the whole
cap. Scans can never take the other half.

At the scans' share:

- The scan in progress stops calling a model. Sites plain code can read are still read. The rest are marked as
  waiting ("Not scanned this time").
- Nothing else stops. The person gets one feed line a day (`scan_cap`) saying scans wait and that replies, forms
  and opt-outs are not affected. The weekly report counts these lines.
- Sites are searched in an order per profile, not in catalog order: first the sites where a listing is open or an
  opt-out was sent (the scan is how Sepia sees it is gone), then the sites whose last real search is oldest. So a
  capped scan leaves out different sites each time, and every site gets its turn.
- A site that waited is searched by a retry scan as soon as there is room (at most 3 retry scans per full scan),
  or at the front of the next full scan.

What this means with the numbers we have (**assumed**, from the one measurement of $0.06 a model search): a scan
that needs a model on all 40 sites costs $2.40, so at the default share it searches about 25 of them and the other
15 the month after. A person is fully re-checked about every two months, not every month, until the code reader
handles more sites or the share or the cap is raised. Sites with a known listing are always in the first 25. With
the step estimate (`BROWSER_STEP_COST_USD`, used while a run reports no cost) a search counts for more and a scan
covers fewer sites. Site and app copy does not promise that every site is searched every month.

Over the daily stop for the whole service, the same happens for everyone until the next UTC day, and the API logs
one error. Raise it as customers grow: $20 a day is about 200 customers at the monthly cap.

A turn that is cut short (model error, step limit, cost limit) is retried after 1, 2 and 4 hours, then waits for the
daily check. Before, it was retried every hour without end.

The caps are a ceiling on model spend, not a forecast. One overshoot is possible per check: the turn or browser run
in flight when the cap is crossed still finishes.

## What the caps bound, against the price

Model spend only. Email, browser time, files and fixed costs are on top.

| Plan | Price | Model spend at the cap, per year |
|---|---|---|
| Sepia Privacy, yearly | $69 | $25 |
| Sepia Family, yearly, 4 people | $149 | $100 (4 profiles at $25) |
| Sepia Privacy, monthly | $8 a month | $3 a month |
| Sepia Family, monthly, 4 people | $15 a month | $12 a month (4 profiles at $3) |

A family of four that reaches the cap on every profile costs two thirds of its yearly price in model calls alone,
and four fifths of a monthly payment. Whether real customers come near the cap is **not measured**. If they do,
Family is the plan that does not carry itself. The seat rule ([billing.md](billing.md#family-seats)) stops one plan
from serving more than its seats plus one replacement in a year, and a scan that used a model counts as serving.

### What is left of a sale after payment fees

Arithmetic from published rates. Confirm each before launch.

| Sale | Web: Stripe 2.9% + $0.30 (**list price**, US cards) | Store at 15% | Store at 30% |
|---|---|---|---|
| $69 | $66.70 | $58.65 | $48.30 |
| $149 | $144.38 | $126.65 | $104.30 |
| $8 | $7.47 | $6.80 | $5.60 |
| $15 | $14.27 | $12.75 | $10.50 |

Not included: RevenueCat's share of tracked revenue and any Web Billing fee (**unknown**, see billing.md), sales tax,
refunds and chargebacks. Apple takes 15% in its Small Business Program and for a subscription's second year, 30%
otherwise; Google Play takes 15% on subscriptions (**store terms as published; confirm**).

## Fixed monthly cost

| Item | Monthly | Label |
|---|---|---|
| Lightsail 2 GB instance (2 vCPU, 60 GB SSD, public IPv4) | $12.00 | **List price**, us-east-1, December 2026 |
| S3: database backups (30 days) and files at launch | about $0.20 | **Assumed** volume at $0.023 per GB a month |
| S3 requests, SNS notifications | under $0.10 | **Assumed** volume |
| Route 53 hosted zones, if DNS is there | $0.50 a zone | **List price** |
| Outbound email (Postmark) | not recorded here | **Unknown**: add the plan price |
| Domains | about $10 to $15 a year each | **Assumed** |
| Apple Developer Program | $99 a year | **List price** |
| Google Play developer account | $25 once | **List price** |
| Company costs: registered agent, accounting, legal review, company email | not recorded here | **Unknown** |
| OpenRouter | pay as you go | See the table above |

The AWS part is about $12.25 a month. The real total is higher by the rows marked unknown. The break-even number
of customers cannot be stated until those rows and the per-customer cost are filled in.

Why not the $10 plan: it is IPv6 only, and many broker websites and some mail servers are IPv4 only. The 1 GB plan
cannot hold Chromium, Postgres and the API together.

## Pacing

Work is spread so that money received and work delivered stay together. Details and the reasons:
[billing.md](billing.md#pacing).

| | Yearly plan, beta, self-hosted | Monthly plan |
|---|---|---|
| First letters a day | `LETTERS_PER_DAY`, 20 | `LETTERS_PER_DAY_MONTHLY`, 3 |
| Web forms a day | `FORMS_PER_DAY`, 5 | `FORMS_PER_DAY_MONTHLY`, 1 |

## What already keeps cost down

- Code fills the search form and reads the results on the sites it can; the model runs only when that reads nothing.
- `store.deadEnds()`: a form or site that failed four times in a row, over all customers, while others worked is
  left alone for a week. Customers do not each pay to rediscover it.
- A failed form waits 1, 3 and 7 days per customer and then stops: the request goes on by letter where the broker
  takes email, and to the operator's list otherwise. `FORMS_PER_DAY` caps the forms tried in a day. There is one run
  per try, not two: a second run in the same turn happens only after a plain failure and only on
  `BROWSER_MODEL_STRONG`.
- One browser job is stopped at `BROWSER_MAX_COST_USD` (default $0.50), or at `BROWSER_MAX_TOKENS` when the
  provider reports no cost.
- An outage of our own browser or model costs one try and one agent turn per customer after 15 minutes, 1 hour,
  4 hours, and then once a day (a browser service that was only full is waited out for an hour at most). Wake-ups
  that fall inside a wait do not ask the model.
- A confirmation link whose page says the request itself is confirmed is read by code: no model call. So is one
  that says the link is dead.
- Every browser run also keeps what it cost with the run itself (`form_runs.cost_usd`, and the same column on
  people-search searches and opt-out runs), so `pnpm --filter @sepia/api removals` can add it up per broker. The
  caps are not counted from those columns but from the spend ledger, where every model run of a turn and every
  browser run is written once.
- A failed site search is retried at most 3 times in the 4 days after the full scan it failed in.
- A site that cannot be searched with the profile's details (no city on file) is not tried and not counted as a
  failure.
- Free accounts get the audit by plain code, with no model. With `BILLING_MODE=live` they are not re-scanned on a
  schedule: a fresh audit runs when the person opens it a month or more later, or asks (once a day at most on the
  hosted service). In the beta every account counts as having removal and keeps the monthly code-only re-scan.
- The model is skipped on a wake-up with nothing to do.
- A reply with nothing to read (an attachment only) goes to the customer by code instead of to a model on every
  wake-up.

A reply that would close a request (deleted, no record found, not a broker) is read twice: the stronger model
confirms it before anything is closed (with one model configured, that model reads it twice). That is one extra
reading per closing reply, by design: a wrong "deleted" ends the chase for good. Replies set aside as junk cost no
model call and no agent run, and that includes a broker's own newsletters.

A reply that no model got to record (the turn ran out of steps or budget, or a model failed) is read again after an
hour, then at growing gaps of up to a day, and goes to the customer after three days. That is at most about eight
more readings of that reply, not one an hour.

### The yearly renewed request

`REREQUEST_AFTER_DAYS=365` is off by default. Sending it is code only: no model call. It is a new round of the same
request, so what it costs depends on how many brokers stay silent:

| Per customer per year, 680 emailed brokers | Emails | At SES's $0.10 per 1,000 |
|---|---|---|
| Every broker answers the renewed request | 680 | $0.07 |
| Worst case: none answers (a reminder each, and a final notice where a law binds) | about 2,000 | $0.20 |

Letters go out through Postmark today, not SES (docs/deploy.md), and Postmark charges more per email. Its price is
not checked in this repo: put the current one in before switching this on. As a guide, at $1.50 per 1,000 the worst
case is about $3 per customer per year, which is 4% of a $69 plan.

Each reply a renewed request brings costs a model reading like any other reply, and two when it closes the request.
With 680 brokers and the cheap model that is the larger part of the cost of this feature; it has not been measured.

## How far one server goes

**Assumed**, not measured under load.

- The browser is the bottleneck, not mail or the database. The browser service runs 2 jobs at a time.
- Scans run one at a time across all customers. A paid scan covers 43 sites, two at a time.
- Agent turns, mail and the dashboard: an idle customer is rows in Postgres.

Signs it is time to grow: forms or scans queue for more than a day, `docker stats` shows the browser at its memory
limit often, or the instance's CPU burst capacity runs out (Lightsail console, Metrics, CPU burst capacity).

## Scaling

Each step changes configuration, never application code: the app talks to Postgres through `DATABASE_URL`, to the
browser through `BROWSER_URL`, to mail through its drivers, to files through S3, and its jobs live in Postgres
(pg-boss), so any number of API containers can share the work.

1. **Bigger instance** (4 GB, $24/mo **list price**): run two Chromium workers. Lightsail cannot resize in place and
   OpenTofu's `prevent_destroy` blocks a plan that would replace the server, so: take a snapshot (Lightsail
   console), create a new instance from it on the larger plan, move the static IP to it, then update
   `instance_bundle_id` and import or re-point the OpenTofu state. DNS does not change.
2. **Managed Postgres** (Lightsail managed database, RDS or Neon): restore the latest backup into it
   (`pg_restore`, see deploy.md), set `DATABASE_URL` in `.env`, remove the `postgres` and `backup` services from
   the compose file (the provider backs up), `./deploy.sh`. Frees memory on the instance for Chromium.
3. **Separate browser workers:** start a second Lightsail instance (bootstrap.sh, same `browser` image), run only
   the browser service on it with port 8790 open to the first instance's **private** IP, and set
   `BROWSER_URL=http://<private-ip>:8790` on the first instance and `BROWSER_ALLOWED_HOSTS=<private-ip>` on the worker
   (the service refuses a request addressed to a name it does not know). For several workers, put them behind a small
   Caddy `reverse_proxy` with multiple upstreams, or run `--scale browser=N` on a bigger box.
4. **More API containers or instances:** set `RUN_MIGRATIONS=false` on all but one, and either run more replicas
   behind Caddy on the same box or add instances behind a load balancer. pg-boss distributes jobs and timers
   across them. Raise `SPEND_CAP_GLOBAL_DAY_USD` to match.
5. **Beyond Lightsail:** the same images run on ECS Fargate or any container host.
