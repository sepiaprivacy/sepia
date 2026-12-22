# Pricing

The source of truth in code is `packages/brand/src/plans.ts`. It feeds the site, the app's `/pricing` page and the
plan step of onboarding. To add a feature row, add it there and mark it `soon` until it ships.

How the plans are sold and enforced (App Store, Google Play and the web, all through RevenueCat, one entitlement per
account): [billing.md](billing.md). Store product ids: `sepia_yearly`, `sepia_monthly`, `family_yearly`,
`family_monthly`. While `BILLING_MODE=beta` every plan is free and includes removal.

| Plan | Price | Who it's for |
|---|---|---|
| **Free audit** | $0, no card | Scan of the top people-search sites with screenshots, plus the registered-broker report |
| **Sepia Privacy** | **$69/year** or $8/month | Removal and maintenance for one person |
| **Sepia Family** | **$149/year** or $15/month | Everything in Sepia Privacy, up to 4 people |
| **Self-hosted** | Free, open source | The whole product on your own machine, with your own mailbox and model keys |

## What each plan includes

| Feature | Free | Sepia | Family | Self-hosted |
|---|---|---|---|---|
| Scan of the top people-search sites | ✓ | ✓ | ✓ | ✓ |
| Screenshots of every listing found | ✓ | ✓ | ✓ | ✓ |
| Report on the 600+ registered brokers | ✓ | ✓ | ✓ | ✓ |
| Data breach check *(coming soon)* | ✓ | ✓ | ✓ | ✓ |
| Legal deletion letters to every registered broker | — | ✓ | ✓ | ✓ |
| People-search opt-outs, forms and CAPTCHAs included | — | ✓ | ✓ | ✓ |
| Reads replies and answers every excuse | — | ✓ | ✓ | ✓ |
| Never sends your ID | ✓ | ✓ | ✓ | ✓ |
| Private mailbox brokers write to | — | ✓ | ✓ | your own |
| Legal deadlines, reminders, final notices | — | ✓ | ✓ | ✓ |
| Regulator complaint packets | — | ✓ | ✓ | ✓ |
| Monthly re-scan and re-removal | — | ✓ | ✓ | ✓ |
| Every letter, reply and screenshot in your dashboard | — | ✓ | ✓ | ✓ |
| Web app, on a phone or a computer | ✓ | ✓ | ✓ | ✓ |
| iPhone and Android apps (coming soon) | ✓ | ✓ | ✓ | — |
| People covered | 1 | 1 | up to 4 | you decide |

## How it compares

These figures come from independent reviews, December 2026: Gizmodo, Cyberpresso, offlist.me, Paperweight, TechRadar
and CrabClear. Verify each one on the provider's own site before publishing.

| Service | Price / person / year | Coverage | Family | Rescans | Open source |
|---|---|---|---|---|---|
| **Sepia Privacy** | **$69** | 600+ registered brokers + people-search sites | $149 for 4 | Monthly | Yes |
| EasyOptOuts | $20 | ~200 people-search sites | None | 3× a year | No |
| Optery | $39 Core / $149 Extended | Varies by tier | Add-on | Varies | No |
| Incogni | $96 | Hundreds of brokers | From $192 | Ongoing | No |
| Privacy Bee | $96 | Varies by tier | Higher tiers | Ongoing | No |
| DeleteMe | $129 | 850+ sites | $229 for 2, $329 for 4 | Quarterly reports | No |
| Aura | $144 | Part of an identity bundle | Bundles | Ongoing | No |

## Why these numbers

- **Cost per customer: not measured yet.** Nothing has run for a real customer, so no margin is claimed. What is
  known is the ceiling: a spend cap stops a profile's AI work at $3 in any 30 days and $25 in any 12 months, and
  a monthly plan works at a slower pace than a yearly one. What is measured, what is assumed, and what is left of
  each sale after store fees: [costs.md](costs.md).
- **Against EasyOptOuts:** its $20 price covers about 200 people-search sites, scanned three times a year. Sepia covers
  legal letters to every registered broker, monthly re-scans, follow-up and escalation, and proof of everything.
- **Against the big names:** Sepia costs less than Incogni, Privacy Bee and DeleteMe ($96–129) for more coverage.
- **Self-hosted is free:** it builds trust, and most people would rather pay $69 than run Docker.
