# Spend limits

How Sepia keeps the money that AI work uses under control: where it is written down, what stops it, how the limit is shared, and what the
operator sees. For whoever runs Sepia, for themselves or for others.

Every model call and browser run is written to a spend ledger. Caps are checked against it before the next one starts, and a report reads
it. The caps count model spend only, not email, servers or a browser service. They are ceilings and no forecast.

## Where spending is written down

**The spend ledger** (`spend` table, `packages/db/src/spend.ts`) has one row for each batch of model calls (an agent turn, listing research)
and each browser run that used a model (a web form, a people-search search, an opt-out), with the profile, the kind, the model, the
dollars and how the run ended.

- Agent turns record what OpenRouter billed. What it adds when you buy credits is not in it.
- Browser runs record what the browser service reports, which is the model provider's own figure. When the provider gave none, the row is an
  **estimate**: model steps times `BROWSER_STEP_COST_USD`. It is marked `estimated`, and counted apart in the report.
- Work that uses no model has no row.
- The strategist's look at a company ([playbook.md](playbook.md), ledger kind `strategy`) is done for no customer. It counts toward the service's daily limit only.
- A local model (experimental: [self-host.md](self-host.md)) has no price, so its spending is 0 and no cap stops it, unless you set
  `BROWSER_STEP_COST_USD` yourself.
- When an account is deleted its rows stay as totals, under no one's id.

**The report:** `pnpm --filter @sepia/api removals` (`--days 30` for another window). It prints spend per customer (median, p90, p99, most), per
kind and per outcome, the most expensive profiles, brokers and sites, who a cap has stopped, which plans are at the limit their people share,
failures by reason per broker and site, and what is stuck by state and age. Read it after your first weeks, and set the caps from what
you see there.

`form_runs`, people-search searches and opt-out runs also keep what each run used, for the report per broker. The caps are counted from
the ledger only.

## Caps

`packages/agent/src/budget.ts`, checked before every agent turn, web form, scan, listing research and opt-out.
The investigator's lead and its checker (`INVESTIGATOR`, ledger kind `lead`) count as searching, inside the scans' share. One round of it has
two limits of its own, `INVESTIGATOR_LEAD_USD` and `INVESTIGATOR_ROUND_USD`. Between rounds, when only removal is worked on, the first holds
for a calendar month. The forms and links themselves count as opt-outs, as they do without it. Those of an open round count towards
`INVESTIGATOR_ROUND_USD` too: paid searching stops sooner for them, and no approved removal waits for that limit
([investigator.md](investigator.md#what-a-round-may-cost)).

The numbers are the defaults for somebody who runs Sepia with their own AI key. Whoever runs it as a service sets their own.

| Setting | Default | What it does |
|---|---|---|
| `SPEND_CAP_MONTH_USD` | 15 | Model dollars per profile in any 30 days |
| `SPEND_CAP_YEAR_USD` | 60 | Model dollars per profile in any 365 days |
| `SPEND_CAP_ADDED_MONTH_USD` | 15 | What each person added to a plan adds, in any 30 days, to the limit its people share |
| `SPEND_CAP_ADDED_YEAR_USD` | 50 | The same in any 365 days |
| `SPEND_CAP_GLOBAL_DAY_USD` | 20 | Model dollars for every profile together in one UTC day |
| `SPEND_CAP_SCAN_SHARE` | 0.3 | The most of every cap, also of the day's, that people-search scans may use (0 to 1) |
| `BROWSER_STEP_COST_USD` | 0.01 | Dollars counted per model step, for a browser run that reports no figure |
| `BROWSER_MAX_COST_USD` | 0.5 | Model dollars for one browser run |
| `BROWSER_MAX_TOKENS` | 1000000 | Tokens for one browser run: the stop that still works when the provider reports no figure |
| `AGENT_MAX_COST_USD` | 0.25 | Model dollars for one agent turn |
| `AGENT_EARLY_STOPS_PER_DAY` | 4 | Turns cut short in 24 hours before retries wait for the daily check |
| `LISTING_RESEARCH_MAX_COST_USD` | 0.01 | Model dollars per scan for telling people with the same name apart (0 = off) |

0 turns a cap off (for the two of an added person: 0 adds nothing, and as much as the person's own two caps means that the
shared limit never bites). The windows roll, so there is no reset day. The defaults of the plan stand in one place,
`packages/core/src/plan.ts`; a variable replaces its default. How the money is shared out between removing and searching stands there too.

The two windows work together. The 30-day cap is higher than a twelfth of the year, because most of the work comes at the beginning. It is still a
brake: a loop that spends all it may needs four windows, more than 90 days, to empty the year (`packages/agent/test/spend.test.ts` runs that,
for one person and for five).

Over a profile's cap:

- No model call and no browser run is started for that profile. Other profiles are not affected.
- Work that needs no model goes on: first letters (code picks the brokers and writes them from templates),
  reminders and final notices at their deadlines, and setting unverified mail aside.
- Replies wait unread. A broker whose reply is waiting is not sent a reminder.
- A scan reads only what plain code can read. Sites only a model can read are marked as waiting, not as failed,
  and are searched once there is room.
- The person sees one line a day in their activity feed saying the AI part is waiting and what continues.
- The profile is listed in the report under "Stopped by a spend cap now".

Over the daily stop for the whole service, the same happens for everyone until the next UTC day, and the API logs one error. Raise it as the
number of people grows, and when you add API containers.

A cap is checked before a run, not during one: the turn or browser run in flight when the cap is crossed still finishes, within its own ceiling.
A turn that is cut short (model error, step limit, spend limit) is retried after 1, 2 and 4 hours, then waits for the daily check.

### People on one plan share one limit

Only on a service you host for others. The people one plan covers share one limit on top of their own caps. It grows with the plan: the first
person's $60 in any 12 months and $15 in any 30 days, and **$50 and $15 more for each person added**, with the default settings:

| People | 12 months | 30 days | Kept for each person, 12 months and 30 days |
|---|---|---|---|
| 2 | $110 | $30 | $27.50, $7.50 |
| 3 | $160 | $45 | $26.67, $7.50 |
| 4 | $210 | $60 | $26.25, $7.50 |
| 5 | $260 | $75 | $26.00, $7.50 |
| 6 | $310 | $90 | $25.83, $7.50 |
| 7 | $360 | $105 | $25.71, $7.50 |
| 8 | $410 | $120 | $25.63, $7.50 |
| 9 | $460 | $135 | $25.56, $7.50 |
| 10 | $510 | $150 | $25.50, $7.50 |

- **Who shares it:** the person who has the plan, and every dependent and adult with a place on it. A plan from an access code
  counts like a bought one. A member with a plan of their own is not in it: that plan pays for them. Nor is somebody the plan
  has no place for.
- **Each person's own caps hold inside it.** From two people on, everybody at their own yearly cap would pass the
  shared limit. That is what it is for, and the plan page and the terms say so.
- **One member cannot leave the others with nothing.** Half of an equal share is kept for each person covered. Whoever has
  used their own kept part goes on only with what is not kept for somebody else.
- **Scans** have `SPEND_CAP_SCAN_SHARE` of this limit too.
- **A plan made smaller** has the limit of its new size for new work. What was spent before the change was within the bigger
  plan, so for as long as it is in the window it comes on top, and never past the bigger plan's limit. The windows look back, and
  without this what five people used before the renewal would stop two people for months after it.
- **Leaving gives nothing back.** Each ledger row says which payer's plan it was for, by a keyed hash. Rows stay with
  that household when the person leaves, is removed or is deleted, and when the payer closes the household and starts
  another. What a person spent also stays on their own caps wherever they go. What the payer spent on a plan for one
  before counts; what a member spent on a plan of their own does not.
- **At the limit** the same happens as at a person's own cap: AI work waits, letters and deadlines go on, and each
  person is told once a day in their own feed, with no figures about the others.
- **Two people at the same moment.** Every check reads the whole household's rows, and every run adds a row of its own,
  so nothing is lost or counted twice. What can go past the limit is the runs already under way when it is reached:
  up to four agent turns and two searches with the default settings and one API container. No other run starts after that. A run
  under way when a person leaves the household is counted for that person only.

A plan for one person and a self-hosted install have no shared limit. The report names the plans at the limit.

### Removal goes before searching

AI money goes to replies, web forms, opt-outs and confirmation links before it goes to searching people-search sites again
(`packages/agent/src/budget.ts` `checkScanBudget`, asked before every search that may use a model):

1. **A first search counts as part of the cleanup.** Nothing can be removed before it is found. So a site that was never searched for this person
   waits for nothing but rule 4.
2. **After that a site has its turn** ([below](#how-often-a-site-is-searched-again)): about every three months, sooner where there is something to
   see.
3. **Searching a site again leaves removal its money.** A fixed amount is set aside first for each web form, opt-out, confirmation link and reply that
   is waiting right now (`REMOVAL_WORK_USD` in `packages/core/src/plan.ts`). Forms that wait for another day's `FORMS_PER_DAY` count. For a
   plan with several people it is the waiting work of all of them. Never less than 5 percent of each limit is set aside, so that a reply that
   comes tomorrow can still be read.
4. **All searching together stops at `SPEND_CAP_SCAN_SHARE`** of every cap: a person's, a plan's and the service's day. Agent turns, web forms and
   opt-outs can use the whole cap.

Searching again also takes one browser at a time, so a form or an opt-out does not wait behind it for a free one.

When searching has to wait:

- No search that uses a model starts. Sites plain code can read are still read when it is their turn. In a scan that was already running, the rest are marked
  as waiting ("Not scanned this time").
- Nothing else stops. The person gets one feed line in 30 days at most (`scan_cap`), which says that removal comes first, or that
  scans used their share, and that replies, forms and opt-outs go on. The report counts these lines.
- The daily check asks again every day, and the sites are searched when there is room.
- Sites are searched in an order per profile, not in catalog order: first the sites where a listing is open or an
  opt-out was sent (the scan is how Sepia sees it is gone), then the sites whose last real search is oldest.
- A site that waited in a scan is searched by a retry scan as soon as there is room (at most 3 retry scans per full scan), or in the next scan.

### How often a site is searched again

On plans that include removal, a daily check starts a scan of the sites whose turn has come, at most one scan a week
(`apps/api/src/people-search.ts` `searchAgainAt`, the days in `packages/core/src/plan.ts`):

| Site | Searched again after its last search |
|---|---|
| Any site | 90 days, so about every three months |
| An opt-out was sent | 30 days after it was sent, up to three times, to see whether the listing is gone |
| A listing was just removed | 30 days after it was seen to be gone, once, to see whether it is back |
| A listing came back | 30 days, for a year after the return |

- **A search is not an answer.** Many sites turn an automated browser away ([ROADMAP.md](ROADMAP.md)). A site
  that failed four times in a row for everybody is left out for up to a week at a time. A search whose page could not be read is tried again on up to three of the next four
  days, and then waits for its next turn. A site that asked for a human check, or refused, is not tried again before that: not on the stronger
  model, not under the person's other names, and not the next day. Its answer would be the same.
- With the step estimate (`BROWSER_STEP_COST_USD`, used while a run reports no figure) a search can count for more, and a scan covers fewer
  sites.
- **A scan the person asks for** reads the sites plain code can read, which uses no model, and any site whose turn has come. When you run Sepia for
  yourself it searches every site: it is your key.
- **A changed legal name** starts every site again.
- A "possibly you" listing nobody answered is deleted 35 days after it was last seen, so it can go before its site is searched again. If it is
  still there then, the person is asked anew.

So every page says "about every three months", that removal goes first and that some sites turn the search away. The honesty test holds
that to the numbers in the code.

## What uses no model, and what stops a run early

- Code fills the search form and reads the results on the sites it can; the model runs only when that reads nothing.
- `store.deadEnds()`: a form or site that failed four times in a row, over all customers, while others worked is
  left alone for a week. Customers do not each rediscover it.
- A failed form waits 1, 3 and 7 days per customer and then stops: the request goes on by letter where the broker
  takes email, and to the operator's list otherwise. `FORMS_PER_DAY` caps the forms tried in a day. There is one run
  per try, not two: a second run in the same turn happens only after a plain failure and only on
  `BROWSER_MODEL_STRONG`.
- An outage of our own browser or model uses one try and one agent turn per customer after 15 minutes, 1 hour,
  4 hours, and then once a day (a browser service that was only full is waited out for an hour at most). Wake-ups
  that fall inside a wait do not ask the model.
- A confirmation link whose page says the request itself is confirmed is read by code: no model call. So is one
  that says the link is dead.
- A site that cannot be searched with the profile's details (no city on file) is not tried and not counted as a
  failure.
- Free accounts get the audit by plain code, with no model. With `BILLING_MODE=live` they are not re-scanned on a
  schedule: a fresh audit runs when the person opens it a month or more later, or asks (once a day at most on the
  hosted service). In the beta every account counts as having removal and keeps the scheduled scans, by plain code only.
- The model is skipped on a wake-up with nothing to do.
- A reply with nothing to read (an attachment only) goes to the customer by code instead of to a model on every
  wake-up. Replies set aside as junk, a broker's own newsletters too, use no model call and no agent run.
- A reply that would close a request (deleted, no record found, not a broker) is read twice: the stronger model
  confirms it before anything is closed (with one model configured, that model reads it twice). That is by design: a wrong "deleted" ends the
  chase for good.
- A reply that no model got to record (the turn ran out of steps or budget, or a model failed) is read again after an
  hour, then at growing gaps of up to a day, and goes to the customer after three days.

## The yearly renewed request

`REREQUEST_AFTER_DAYS=365` is off by default. Sending it is code only: no model call. It is a new round of the same request: one letter to each broker
that confirmed deletion or never answered, and for a broker that stays silent a reminder, and a final notice where a law binds it. Plan your
email volume for that before you switch it on. Each reply it brings is read by a model like any other reply, and counts against the caps.
