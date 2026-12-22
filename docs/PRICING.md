# Pricing

The source of truth in code is `packages/brand/src/plans.ts`. It feeds the site, the app's `/pricing` page and the
plan step of onboarding. `apps/site/test/honesty.test.ts` fails when the feature table below drifts from it.

The rule for every row and every sentence about the product: it says what the code does today. Something not built
is marked `soon`. Something built but not yet proven on real sites says "in testing". Numbers that come from data
(how many brokers, how many people-search sites the audit reads) are computed at build time, never typed into copy.

How the plans are sold and enforced (App Store, Google Play and the web, all through RevenueCat, one entitlement per
account): [billing.md](billing.md). Store product ids: `sepia_yearly`, `sepia_monthly`, `family_yearly`,
`family_monthly`. While `BILLING_MODE=beta` every plan is free and letters to brokers are included.

| Plan | Price | Who it's for |
|---|---|---|
| **Free audit** | $0, no card | A check of the people-search sites Sepia can read with plain code, with screenshots |
| **Sepia Privacy** | **$69/year** or $8/month | Letters to the brokers on Sepia's list and follow-up, for one person |
| **Sepia Family** | **$149/year** or $15/month | Everything in Sepia Privacy, up to 4 people |
| **Self-hosted** | Free, open source | The whole product on your own machine, with your own mailbox and OpenRouter key |

## What each plan includes

✓ included, — not included, a word in a cell is a note. *(soon)* is not built yet, or built and not switched on for
the hosted service. The two people-search opt-out rows are the second kind: the code exists, and the hosted default
`PEOPLE_SEARCH_MODE` is `dry_run`, which submits nothing. They lose *(soon)* in the commit that makes `approve` the
hosted default; the honesty test fails if the flag comes off while the default is still `dry_run`.

| Feature | Free | Sepia | Family | Self-hosted |
|---|---|---|---|---|
| Audit of the people-search sites Sepia can read with plain code | ✓ | ✓ | ✓ | ✓ |
| A screenshot of up to 3 listings per site that may be you | ✓ | ✓ | ✓ | ✓ |
| Every site named in your report, including the ones not scanned | ✓ | ✓ | ✓ | ✓ |
| Search of the other people-search sites in the catalog | — | in testing | in testing | in testing |
| Data breach check for your emails *(soon)* | ✓ | ✓ | ✓ | ✓ |
| A deletion letter to every broker on Sepia’s list that takes email | — | ✓ | ✓ | ✓ |
| Reads replies and answers ID demands, “can’t find you” and refusals | — | ✓ | ✓ | ✓ |
| Never asks for an ID document, and never sends one | ✓ | ✓ | ✓ | ✓ |
| A private Sepia mailbox for broker replies | — | ✓ | ✓ | your own mailbox |
| Web forms for brokers that take no email | — | in testing | in testing | in testing |
| People-search opt-outs, after you confirm a listing is you *(soon)* | — | in testing | in testing | in testing |
| Deadlines tracked, with a reminder and a final notice, where a privacy law sets one | — | ✓ | ✓ | ✓ |
| Monthly re-check of people-search sites | — | ✓ | ✓ | ✓ |
| A listing that comes back after an opt-out is opened again *(soon)* | — | in testing | in testing | in testing |
| Complaint packet for the regulator, ready for you to file *(soon)* | — | ✓ | ✓ | ✓ |
| Every letter and reply in your dashboard | — | ✓ | ✓ | ✓ |
| A log of what your agent did | — | ✓ | ✓ | ✓ |
| Pause, data export and account deletion | ✓ | ✓ | ✓ | ✓ |
| Web app | ✓ | ✓ | ✓ | ✓ |
| iPhone and Android apps *(soon)* | ✓ | ✓ | ✓ | — |
| People covered | 1 | 1 | Up to 4 | 1 per install |

## What Sepia cannot do yet

The same list, word for word, is printed on the site's pricing page, its walkthrough and its FAQ, and on the app's
pricing page (`LIMITS` in `plans.ts`; the honesty test holds this copy and those pages to it):

- It cannot promise that a broker deletes you. Brokers can refuse, ignore a letter or collect your data again.
- It cannot promise to get through a site’s human check (CAPTCHA). When a check stops a form, the attempt is recorded and tried again later.
- It does not file regulator complaints. You file them yourself.
- It does not ask a broker again once that broker has answered. Only people-search sites are re-checked each month.
- It does not send people-search opt-outs yet. It finds the listings and shows them to you. It will not be able to finish an opt-out that needs a phone call, a text message or an account on the site.
- There are no iPhone or Android apps yet. The web app works in a phone browser.

## How it compares

No comparison table is published today.

`COMPETITORS` in `plans.ts` holds figures for six other services. They were collected from third-party reviews in
December 2026 (Gizmodo, Cyberpresso, offlist.me, Paperweight, TechRadar and CrabClear) and nobody has checked them
against the vendors' own pages. `comparison()` returns a row only when it has `source` (the vendor's own page) and
`checkedAt` (the day someone read it), and the site and the app show the table only when it returns rows. To bring
the table back, read each vendor's pricing page, correct the figures, and fill in both fields.

Sepia's own row is written by `comparison()`: letters to the number of companies on the list (from the data), people-
search opt-outs as the plan table marks them (coming soon today, in testing once they are switched on), and a monthly
re-check of people-search sites only. It never claims a count of removals.

## Why these numbers

The prices are the owner's. Whether they leave a margin is not proven yet. What is known, from
[costs.md](costs.md):

- **Fixed cost:** about $12 a month for the server, whatever the number of customers.
- **Email and storage per customer:** estimated at well under $1 a year. Not measured with real customers.
- **Model calls dominate, and they are only partly measured.** One people-search search that needs the model was
  measured at about $0.06 (2026-12-22). A scan of every site in the catalog with the model, with one retry each, would
  be about $5. $69 a year cannot carry that every month, which is why the free audit and the first pass of every scan
  use plain code. The cost of one broker web form with a real customer has not been measured.
- **Decided, not built yet: a cap on model spend per profile** of $3 a month and $25 a year by default, set by env.
  Over the cap, AI work will stop for that profile, code-only work will continue, and the operator will see it. Today
  the only limits are per agent turn (`AGENT_MAX_COST_USD`, default $0.25), per scan for telling people with the same
  name apart (`LISTING_RESEARCH_MAX_COST_USD`, default $0.01), and the daily caps on letters and forms. Nothing yet
  bounds what one customer can cost in a year. Once the cap ships, one Sepia Privacy customer costs at most $25 a
  year in model calls against $69, less the store's fee (15 to 30 percent of a store purchase).
- **Family needs a decision.** Four profiles each at a $25 cap would be $100 a year against $149 less the store's
  fee, which leaves little or nothing in the worst case. Either the household shares one cap or the per-profile cap
  is lower on Family. This is open.
- **Self-hosted is free** because the person pays their own AI provider. It also lets anyone check what the agent
  does.

Until a real month has been measured, no document should call the margin large.
