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

✓ included, — not included, a word in a cell is a note. *(soon)* is not built yet.

| Feature | Free | Sepia | Family | Self-hosted |
|---|---|---|---|---|
| Audit of the people-search sites Sepia can read with plain code | ✓ | ✓ | ✓ | ✓ |
| A screenshot of each results page, and of up to 3 listings per site | ✓ | ✓ | ✓ | ✓ |
| Every site named in your report, including the ones not scanned | ✓ | ✓ | ✓ | ✓ |
| Search of the other people-search sites in the catalog | — | in testing | in testing | in testing |
| Data breach check for your emails *(soon)* | ✓ | ✓ | ✓ | ✓ |
| A deletion letter to every broker on Sepia’s list that takes email | — | ✓ | ✓ | ✓ |
| Reads replies and answers ID demands, “can’t find you” and refusals | — | ✓ | ✓ | ✓ |
| Never asks for an ID document, and never sends one | ✓ | ✓ | ✓ | ✓ |
| A private Sepia mailbox for broker replies | — | ✓ | ✓ | your own mailbox |
| Web forms for brokers that take no email | — | in testing | in testing | in testing |
| People-search opt-outs, after you confirm a listing is you | — | in testing | in testing | in testing |
| Deadlines tracked, with a reminder and a final notice, where a privacy law sets one | — | ✓ | ✓ | ✓ |
| Monthly re-check of people-search sites | — | ✓ | ✓ | ✓ |
| A listing that comes back after an opt-out is opened again | — | in testing | in testing | in testing |
| Complaint packet for the regulator, ready for you to file *(soon)* | — | ✓ | ✓ | ✓ |
| Every letter and reply in your dashboard | — | ✓ | ✓ | ✓ |
| A log of what your agent did | — | ✓ | ✓ | ✓ |
| Pause, data export and account deletion | ✓ | ✓ | ✓ | ✓ |
| Web app | ✓ | ✓ | ✓ | ✓ |
| iPhone and Android apps *(soon)* | ✓ | ✓ | ✓ | — |
| People covered | 1 | 1 | Up to 4 | 1 per install |

## What Sepia cannot do yet

The same list is printed on the site and in the app (`LIMITS` in `plans.ts`):

- It cannot promise that a broker deletes you. Brokers can refuse, ignore a letter or collect your data again.
- It cannot promise to get through a site's human check (CAPTCHA).
- It does not file regulator complaints. The customer files them.
- It does not ask a broker again once that broker has answered. Only people-search sites are re-checked each month.
- It cannot finish an opt-out that needs a phone call, a text message or an account on the site.
- There are no iPhone or Android apps yet.

## How it compares

No comparison table is published today.

`COMPETITORS` in `plans.ts` holds figures for six other services. They were collected from third-party reviews in
December 2026 (Gizmodo, Cyberpresso, offlist.me, Paperweight, TechRadar and CrabClear) and nobody has checked them
against the vendors' own pages. `comparison()` returns a row only when it has `source` (the vendor's own page) and
`checkedAt` (the day someone read it), and the site and the app show the table only when it returns rows. To bring
the table back, read each vendor's pricing page, correct the figures, and fill in both fields.

Sepia's own row is written by `comparison()`: letters to the number of companies on the list (from the data), people-
search opt-outs in testing, and a monthly re-check of people-search sites only. It never claims a count of removals.

## Why these numbers

The prices are the owner's. Whether they leave a margin is not proven yet. What is known, from
[costs.md](costs.md):

- **Fixed cost:** about $12 a month for the server, whatever the number of customers.
- **Email and storage per customer:** estimated at well under $1 a year. Not measured with real customers.
- **Model calls dominate, and they are only partly measured.** One people-search search that needs the model was
  measured at about $0.06 (2026-12-22). A scan of every site in the catalog with the model, with one retry each, would
  be about $5. $69 a year cannot carry that every month, which is why the free audit and the first pass of every scan
  use plain code. The cost of one broker web form with a real customer has not been measured.
- **The bound is a cap, not an estimate.** The design caps model spend per profile at $3 a month and $25 a year by
  default (set by env). Over the cap, AI work stops for that profile, code-only work continues, and the operator sees
  it. At the cap, one Sepia Privacy customer costs at most $25 a year in model calls against $69, less the store's
  fee (15 to 30 percent of a store purchase).
- **Family needs a decision.** Four profiles each at the $25 cap is $100 a year against $149 less the store's fee,
  which leaves little or nothing in the worst case. Either the household shares one cap or the per-profile cap is
  lower on Family. This is open.
- **Self-hosted is free** because the person pays their own AI provider. It also lets anyone check what the agent
  does.

Until a real month has been measured, no document should call the margin large.
