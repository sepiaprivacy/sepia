# Costs

Prices are AWS list prices in us-east-1, checked December 2026 (lightsail and SES pricing pages). Check
<https://aws.amazon.com/lightsail/pricing/> and <https://aws.amazon.com/ses/pricing/> before budgeting.

## Fixed monthly cost

| Item | Price | Monthly |
|---|---|---|
| Lightsail 2 GB plan (2 vCPU, 60 GB SSD, 3 TB transfer, public IPv4) | $12.00/mo | **$12.00** |
| Lightsail static IP (attached) | included | $0.00 |
| S3: database backups, 30 days × ~50–200 MB compressed dumps | $0.023/GB-month | ~$0.10 |
| S3: app files + raw inbound mail at launch (< 5 GB) | $0.023/GB-month | ~$0.10 |
| S3 requests (a few thousand PUT/GET) | $0.005 / 1,000 PUT, $0.0004 / 1,000 GET | ~$0.02 |
| SNS HTTPS notifications | first 100,000/month free, then $0.60/million | $0.00 |
| Route 53 hosted zones (only if your DNS is in Route 53) | $0.50 per zone | $0.00–1.00 |
| GitHub Actions + GHCR (private repo, within the free minutes/storage) | free tier | $0.00 |
| **Total** | | **≈ $12.25 (≈ $13.25 with two Route 53 zones)** |

Why not $10: since AWS started charging for public IPv4, the 2 GB plan with an IPv4 address costs $12; the $10 plan
is IPv6-only, and many broker websites, GitHub's registry and some mail servers are still IPv4-only. The 1 GB plan
($7) cannot hold Chromium, Postgres and the API together.

Not included: OpenRouter model calls (pay-as-you-go, see below) and the domains themselves (~$10–15/year each).

Optional extras: Lightsail automatic snapshots (`auto_snapshots = true`) at $0.05/GB-month of snapshot data — the
nightly S3 dump already covers the database; a dedicated SES IP ($24.95/mo) only makes sense well past 100,000
emails a month.

## Variable cost per customer

| Item | Unit price | Per customer, first month | Per customer, later months |
|---|---|---|---|
| SES outbound (letters, reminders, notices) | $0.10 / 1,000 emails | ~800 emails → $0.08 | ~150 → $0.02 |
| SES inbound (broker replies) | $0.10 / 1,000 emails + $0.09 / 1,000 256 KB chunks | ~600 replies → $0.12 | ~100 → $0.02 |
| S3 storage (raw mail, screenshots, authorization) | $0.023/GB-month | ~50 MB → $0.001 | grows slowly |
| Data transfer | 3 TB included in the plan; S3→server traffic within AWS's 100 GB/month free internet egress | $0.00 | $0.00 |
| **AWS subtotal** | | **≈ $0.20** | **≈ $0.05** |
| OpenRouter: agent turns (cheap model, escalation for unclear replies) | depends on model | $0.50–1.50 | $0.10–0.40 |
| OpenRouter: browser form runs (vision model, ~50–150 forms) | depends on model | $0.50–2.00 | $0.05–0.20 |
| **All in** | | **≈ $1–3.50** | **≈ $0.20–0.60** |

Model calls dominate. Every browser run stores what it cost (`form_runs.cost_usd`, and the same column on
people-search searches and opt-out runs), taken from OpenRouter's own usage figures, with the model and the step
count. `pnpm --filter @sepia/api removals` adds it up per broker. The cost of an agent turn is logged, not stored.

### What keeps it inside the price

Measured 2026-12-22: a people-search search that needs the model costs about $0.06; one read by code costs $0 in model
calls. Forty-three model searches with one retry each would be about $5 per customer per scan, which $69 a year cannot
carry every month. So:

- Code fills the search form and reads the results; the model runs only when that finds nothing.
- `store.deadEnds()`: a form or site that failed four times in a row, over all customers, while others worked is left
  alone for a week and then tried again. Customers do not each pay to rediscover it.
- A failed form waits 1, 3 and 7 days per customer, then stops and goes to the operator's list; `FORMS_PER_DAY`
  caps the forms tried in a day. There is one run per try, not two: a second run in the same turn happens only
  after a plain failure and only on `BROWSER_MODEL_STRONG`.
- One browser job is stopped at `BROWSER_MAX_COST_USD` (default $0.50), or at `BROWSER_MAX_TOKENS` when the
  provider reports no cost.
- One profile is stopped at `SPEND_CAP_MONTH_USD` (default $3 in 30 days) and `SPEND_CAP_YEAR_USD` (default $25 in
  365 days): over either, no browser job is started for it until its spend is back under the cap. Counted today:
  the reported cost of every browser run (forms, confirmation links, people-search searches and opt-outs). The
  agent's own model calls per turn are capped by `AGENT_MAX_COST_USD` but are not yet stored, so they are not in
  this sum.
- An outage of our own browser or model costs one try and one agent turn per customer after 15 minutes, 1 hour,
  4 hours, and then once a day (a browser service that was only full is waited out for an hour at most). Wake-ups
  that fall inside a wait do not ask the model.
- A confirmation link whose page says the request itself is confirmed is read by code: no model call. So is one
  that says the link is dead.
- `pnpm --filter @sepia/api removals` lists what fails, worst first. Each fix removes a cost and adds a removal.

Not measured yet: the cost of one broker web form with a real customer, and browser time on a paid cloud browser.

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

The 2 GB instance runs one Chromium at a time comfortably (`BROWSER_CONCURRENCY` is 2 in production today: see
docker-compose.prod.yml). The browser is the bottleneck, not mail or the database:

- Agent turns, mail and the dashboard: thousands of customers (an idle customer is just rows in Postgres).
- Form filling: ~1–3 minutes per form, one at a time → roughly 500–1,000 forms a day → about 5–10 **new** customers
  a day during their first weeks, while hundreds of established customers need only occasional forms.
- Postgres: well under 1 GB of data per 1,000 customers.

Signs it is time to grow: forms queue for more than a day, `docker stats` shows the browser at its memory limit
often, or the instance's CPU burst capacity runs out (Lightsail console → Metrics → CPU burst capacity).

## Scaling

Each step changes configuration, never application code: the app talks to Postgres through `DATABASE_URL`, to the
browser through `BROWSER_URL`, to mail through SES, to files through S3, and its jobs live in Postgres (pg-boss), so
any number of API containers can share the work.

1. **Bigger instance** (4 GB, $24/mo): run two Chromium workers. Lightsail cannot resize in place and OpenTofu's
   `prevent_destroy` blocks a plan that would replace the server, so: take a snapshot (Lightsail console), create a
   new instance from it on the larger plan, move the static IP to it, then update `instance_bundle_id` and import or
   re-point the OpenTofu state. DNS does not change.
2. **Managed Postgres** (Lightsail managed database, ~$15/mo for 1 GB; or RDS / Neon): restore the latest backup into
   it (`pg_restore`, see deploy.md), set `DATABASE_URL` in `.env`, remove the `postgres` and `backup` services from
   the compose file (the provider backs up), `./deploy.sh`. Frees ~450 MB on the instance for Chromium.
3. **Separate browser workers:** start a second Lightsail instance (bootstrap.sh, same `browser` image), run only
   the browser service on it with port 8790 open to the first instance's **private** IP (Lightsail instances in one
   region can talk privately), and set `BROWSER_URL=http://<private-ip>:8790`. For several workers, put them behind
   a small Caddy `reverse_proxy` with multiple upstreams, or run `--scale browser=N` on a bigger box.
4. **More API containers / instances:** set `RUN_MIGRATIONS=false` on all but one, and either run more replicas
   behind Caddy on the same box or add instances behind a Lightsail load balancer ($18/mo) once there are two
   servers. pg-boss distributes jobs and timers across them.
5. **Beyond Lightsail:** the same images run on ECS Fargate or any container host; SES, S3 and SNS stay as they are.
