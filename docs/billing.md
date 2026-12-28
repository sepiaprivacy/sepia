# Billing

One plan on iOS, Android and the web, with **one entitlement per account** that the API enforces. Its price and what it
includes: [PRICING.md](PRICING.md). The numbers in code: `packages/core/src/plan.ts`.

**One plan, for 1 to 10 people, by the year only.** A starting price, on sale on the web since 2026-12-28: $69 a year for one person and $49 for each
person added ($118 for two, and so on to $510 for ten). The product that was bought says how many people it covers, and the API decides from that who
is covered. A plan called Family, for four people, was planned once and never sold: its codes, product ids and entitlement are
still read as "4 people" ([below](#names-from-before)). No monthly plan is sold for now
([what the code still does about one, and how to add it back](#monthly-plans-are-not-sold)).

**A plan can also come from an access code**: free, for a set time, with no store ([Access codes](#access-codes)). That is how
people get removal before RevenueCat and Stripe are set up.

Nothing changes in production until you set `BILLING_MODE=live`. Until then (`beta`, the default) every account
behaves as paid, as it always has, and the app shows "Free during beta".

## The design, and why

**RevenueCat is the single source of entitlements on all three platforms.**

| Platform | How people pay | SDK |
|---|---|---|
| iOS | App Store in-app subscription (Apple requires IAP for digital subscriptions) | `react-native-purchases` |
| Android | Google Play subscription | `react-native-purchases` |
| Web | Stripe, through RevenueCat's **Stripe Billing** connection (not its own engine, "Web Billing") | `@revenuecat/purchases-js` |

- **What each app may show** differs by store: [the rules](#what-each-app-may-show).
- The RevenueCat **App User ID is the Better Auth user id**. Every SDK is configured with it after sign-in, so a plan
  bought on the iPhone is the same account's plan on Android and the web, and the reverse.
- The API keeps a cached copy per account (`entitlements` table) and is the only thing that enforces it. It is written
  by the **webhook** (`POST /api/billing/revenuecat`) and corrected by a **reconcile** that reads RevenueCat's REST API
  (`GET /v1/subscribers/{id}`): after every webhook, from `POST /api/billing/sync` (the app calls it after a purchase
  or restore), and daily for paid accounts expiring within two days or not read for a week.

**Why not Stripe directly on the web plus RevenueCat on native?** That means two sources of truth that the API has to merge:
two webhooks, two state machines, and the cases where they disagree (someone with an App Store subscription buying again on
the web; a refund on one side). RevenueCat already merges App Store and Google Play into one customer, and its Stripe
connection puts the web in the same customer, with the same entitlement ids and the same webhook.

**Why Stripe Billing and not RevenueCat's own Web Billing** (read 2026-12-26): only with Stripe Billing can Stripe's *Managed
Payments* be the seller and file the US sales tax. Stripe has to confirm in writing that this product is
eligible: **open**. How it works, and what our code does about it: [Stripe](#stripe).

## Sizes, products and entitlements

Apple and Google sell a subscription once: there is no quantity. So each number of people is a product of its own, all in one
group.

| People | App Store product and RevenueCat package | Google Play | Stripe | Entitlements it grants | App Store level |
|---|---|---|---|---|---|
| 1 | `sepia_yearly` | `sepia:yearly` | `sepia_yearly_web` | `sepia` | 10 |
| 2 | `sepia_2_yearly` | `sepia_2:yearly` | `sepia_2_yearly_web` | `sepia`, `sepia_2` | 9 |
| 3 | `sepia_3_yearly` | `sepia_3:yearly` | `sepia_3_yearly_web` | `sepia`, `sepia_3` | 8 |
| 4 | `sepia_4_yearly` | `sepia_4:yearly` | `sepia_4_yearly_web` | `sepia`, `sepia_4` | 7 |
| 5 | `sepia_5_yearly` | `sepia_5:yearly` | `sepia_5_yearly_web` | `sepia`, `sepia_5` | 6 |
| 6 | `sepia_6_yearly` | `sepia_6:yearly` | `sepia_6_yearly_web` | `sepia`, `sepia_6` | 5 |
| 7 | `sepia_7_yearly` | `sepia_7:yearly` | `sepia_7_yearly_web` | `sepia`, `sepia_7` | 4 |
| 8 | `sepia_8_yearly` | `sepia_8:yearly` | `sepia_8_yearly_web` | `sepia`, `sepia_8` | 3 |
| 9 | `sepia_9_yearly` | `sepia_9:yearly` | `sepia_9_yearly_web` | `sepia`, `sepia_9` | 2 |
| 10 | `sepia_10_yearly` | `sepia_10:yearly` | `sepia_10_yearly_web` | `sepia`, `sepia_10` | 1 |

**Never give a Stripe product the App Store's id.** RevenueCat lists what a person has by product id. With one id in both
stores, somebody who has both looks as if they had one, and a refund of the one would read as the end of the other. With ids of
Stripe's own (`prod_…`), [STRIPE_PRODUCTS](#names) says which is which. `store-check` finds an id that is used twice.

- `sepia` means "removal is on". `sepia_<people>` says how many, also where the product id cannot. When the two disagree the
  bigger number counts. Code: `packages/contracts` `productPlan`, `entitledPeople`, `entitlementsFor`; `apps/api/src/billing.ts`
  `planOf`.
- The app sells a package only when its name and its product do not contradict each other
  (`apps/app/src/billing/types.ts` `yearlySize`).
- The buyer sees the price of the first person, the price of each added one and the total for a year
  (`PeoplePicker.tsx`). In a phone app all three are worked out from the store's own prices.

### Adding and taking off people

| What happens | What it does |
|---|---|
| Add a person, on a phone | The next bigger product replaces the old one at once. Apple refunds the unused part, Google charges the difference |
| Fewer people, on a phone | The smaller product starts at the renewal. Until then everybody stays covered |
| Either, for a plan bought on the web | On the billing page, Stripe's customer portal. **The app never starts a purchase for it** ([why](#changing-a-web-plan)) |
| More people are set up than the plan covers | The owner has a place, then the others in the order they were added. **Nobody is removed and nothing is deleted.** Whoever has no place is on hold like at the end of a plan. The People page and the owner's feed say who; an adult who lost their place is emailed. When somebody ahead leaves, or people are added to the plan, the next one is covered at once and their agent works again with the next daily check. Moving up after somebody left is the [one replacement](#places-on-a-plan) of the year |
| An adult in the household has a plan of their own | They need no place, so the next person gets it |
| An invitation is accepted after the plan was made smaller | Refused when no place is left (`seats_full`) |
| Somebody leaves or is removed | Their place is free, within the [limit on replacements](#places-on-a-plan) |
| The plan ends or is refunded | Nobody is covered. The owner and every adult who was covered are told, once |
| On a code, and buys | For at least as many people: the bought plan takes over at once. For fewer: the code's plan stays until its day, and the bought one stands behind it |

Code: `apps/api/src/billing.ts` `coveredOf`, `withoutPlace`, `tellUncovered`. Tests: `apps/api/test/plan-people.test.ts`.

### Names from before

`family` is still read in four places, always as 4 people: the `plan` column of old codes, grants, entitlements and households (rows
with no number of people); product ids with `family` in them; the entitlement `family`; and the operator's `codes create --plan
family`. Nothing writes it any more, except that a grant from an old code copies the code's row. New rows have the number in
`people` (migration `0011_plan_sizes`, columns only).

## Stripe

What was read is linked, and was read on 2026-12-26. What was **tried** was tried that day in a Stripe sandbox with test cards and
without RevenueCat. Nothing was tried through RevenueCat, and nothing with real money.

### Names

RevenueCat gives a product [the id it has in Stripe](https://www.revenuecat.com/docs/web/integrations/stripe/multi-price-migration):
the product's (`prod_…`), or the price's (`price_…`) in a setup that goes by price. Neither says anything about a plan.

- **Better: ids of ours,** `sepia_yearly_web` to `sepia_10_yearly_web`. Stripe's API takes an id of your own for a product, and sold
  products with such ids as Managed Payments (tried with the names without `_web`). A price's id cannot be chosen, and which of the
  two RevenueCat then reports is **not tried**: `store-check` shows it.
- **Else `STRIPE_PRODUCTS`** on the API: `prod_abc=1,prod_def=2,…`, product or price ids, each with its number of people. All are
  yearly. The API turns them into the same ids of ours as an event or a read comes in (`apps/api/src/stripe.ts` `ourEvent`,
  `ourSubscriber`), so nothing behind it knows Stripe's. A malformed list stops the start.
- For an id nobody named, the size still comes from the [entitlements](#sizes-products-and-entitlements) and the period from how long
  was paid for. That is a guess: people added with a month of the year left are paid for by the month that is left, and that
  reads as a monthly plan. The API logs a warning, and `store-check` prints the line to set.

### Who sold it

With Managed Payments, Stripe is the seller under the name **Link**: it adds the sales tax to the price, files it, sends the receipt, and
the card statement shows [`LINK.COM*` and our descriptor](https://docs.stripe.com/payments/managed-payments/how-it-works). If a
product, its tax code or the account does not qualify, "the checkout session will proceed in non-managed payments mode. This means that
[you'll take on merchant responsibility](https://www.revenuecat.com/docs/web/integrations/stripe/stripe-managed-payments)". The sale
goes through, nobody is told, and the tax is ours.

- **RevenueCat gives no signal.** Nothing in its events, its REST API or its web SDK that we found says which of the two a sale was.
- **Stripe does:** [`managed_payments.enabled`](https://docs.stripe.com/api/subscriptions/object) on the subscription (tried: `true` for
  a Managed Payments sale). It is known after the sale and not before, because RevenueCat makes the checkout. So the first wrong
  sale cannot be stopped, and the second one is.
- **The check.** Every 10 minutes the health check lists the subscriptions made since the last look, with `STRIPE_CHECK_KEY`. One that
  is not a Managed Payments sale **closes the web's checkout** (`webClosed` in `GET /api/billing/me`: the web app says that plans cannot be
  bought on the web right now) and emails the operator. The phones' stores are not concerned, and plans people have go on.
- **Without the key the hosted service sells nothing on the web.** Stripe not answering closes nothing; after an hour the operator is told.
- The key is a [restricted key](https://docs.stripe.com/keys/restricted-api-keys) with **Subscriptions: Read** and nothing else. The API
  refuses to start with a full key, and with a sandbox key while test purchases do not count. We keep the ids and dates of wrong
  sales, never who bought.

**When it closed:**

1. `pnpm --filter @sepia/api ops web-sales` lists the ordinary sales by their Stripe ids. The sales tax on them is ours: ask the tax adviser.
   A subscription [cannot be moved into Managed Payments](https://docs.stripe.com/payments/managed-payments/update-checkout) later, and
   its renewals will be ordinary sales too. The way out is to refund and cancel it, and ask the person to buy again.
2. Find out why: Stripe → Settings → Managed Payments (still on? a message from Stripe?), the tax code on each product, and "Use Managed
   Payments when available" in RevenueCat's Stripe app.
3. Buy once in the sandbox and see "Sold through Link" on the checkout page.
4. `pnpm --filter @sepia/api ops web-sales open`. A next wrong sale closes it again.

### Changing a web plan

"[The standard purchase flow always starts a new subscription](https://www.revenuecat.com/docs/web/product-changes)": a plain purchase
for more people would charge for both plans. So:

- **On the web a change is made in [Stripe's customer portal](https://docs.stripe.com/customer-management/configure-portal)**, which RevenueCat
  names as [the place for it](https://www.revenuecat.com/docs/web/integrations/stripe) with Stripe Billing. The button opens the portal's
  login link, which RevenueCat gives as the management address. The person types the email address they used at the checkout, and
  Stripe [sends a link there](https://docs.stripe.com/no-code/customer-portal). We do not know that address, so the page says it.
- **Three things stand in the way of a second subscription**: `offer.ts` gives the step `portal` and no buying button; `purchase.ts` asks
  the API first and stops; `provider.web.ts` asks RevenueCat and refuses while a web subscription runs or
  [can still be charged](#a-subscription-that-can-still-be-charged). `apps/app/test/billing.test.ts` goes through every change from every size and fails if one reaches the checkout.
- **More people**: charged at once for the rest of the year, on the same subscription. **Fewer**: from the renewal (both tried, with the
  portal's API and the settings of step 4).
- Not used: RevenueCat's own way of changing a plan from the web app (`productChangeInfo`). It is a beta whose API "may change in any release",
  it needs a secret key that can issue tokens for anybody, and where no path is set between two products "the flow falls back to a
  regular purchase".
- RevenueCat can take up to two hours to see a change. When the person comes back from the billing page the app has the API read again.
  A smaller plan that waits for the renewal is not shown: RevenueCat has it only in its REST API v2.

### A subscription that can still be charged

A subscription can give no plan any more and still charge the card. A new purchase beside it would then be paid for twice. There are two kinds,
and the API keeps them apart from the plan the person has now (`entitlements.still_billed`), so that a plan bought in another store does
not hide them. `GET /api/billing/me` has them in `stillBilled`.

| | `unpaid` | `refunded` |
|---|---|---|
| What happened | The year is over, the renewal was not paid, nobody canceled it. The store goes on trying: up to [two months](https://docs.stripe.com/billing/revenue-recovery/smart-retries) at Stripe, [60 days](https://developer.apple.com/documentation/storekit/reducing-involuntary-subscriber-churn) at Apple | Refunded in Stripe and [not canceled](#refunds): it would be charged at the next renewal |
| The plan | Off a day after the end on the web, 6 hours after it on a phone, or when the store's grace period ends. On again by itself when it is paid | Off |
| Buying in the app | Not offered in any app. The page says to update the card, or to cancel there. An iPhone may buy again when the old plan is Apple's own: all sizes are in one group, and the App Store runs one of them at a time | Not offered on the web. The page says that the old subscription has to be canceled, or to write to us. A phone may buy |
| The operator | Nothing to do | The alert "A refunded web plan still renews", also when the person has another plan by now |
| It is over | When it is paid or canceled, when something else is bought in the same store, or 62 days after the end | When it is canceled |

Read again every day while there is one. The notice before and after an account is deleted names each of them. Code:
`apps/api/src/billing.ts` `openOf`, `openAfterEvent`, `openNow`; `apps/app/src/billing/open.ts` asks the store itself right before a
checkout. Tests: `apps/api/test/stripe.test.ts`, `apps/app/test/billing.test.ts`. **Not tried with a real renewal:** RevenueCat does
not follow Stripe's test clocks.

### Canceling a web plan

In the customer portal, or at [link.com](https://docs.stripe.com/payments/managed-payments/how-it-works) under the person's orders. It stays
on until the paid year ends. If the address of the billing page is missing, the app says link.com and our email address.
A person who asks **Link** to delete their data loses the subscription too: Stripe cancels it. Deleting the **Sepia** account cancels
nothing, and the app, the answer and the last email say where to cancel.

### Refunds

Ours: the full price within 14 days, for any reason. Made in Stripe, not in RevenueCat.

**A refund alone does not cancel** (tried: the subscription stays active and would charge again in a year). So never use "Refund" on the
payment by itself:

1. Stripe → the customer → the subscription → **Cancel subscription** → *Immediately* → refund *the last payment*
   ([both in one step](https://docs.stripe.com/billing/subscriptions/cancel)).
2. If people were added since the purchase there are two payments. Refund the other one under Payments.

What follows by itself: the plan ends when RevenueCat reports the refund, and the person is told. A plan that was refunded and still
renews is [remembered](#a-subscription-that-can-still-be-charged), and after three hours the operator gets the alert "A
refunded web plan still renews". A cancellation that comes after a refund does not switch the plan on again. A plan from a phone's store
that the person has beside it stays on.

- The buyer gets the sales tax back too. The card fee stays with Stripe (tried).
- **Link can refund on its own**, within 60 days "in certain cases". Requests are approved without asking us unless Managed Payments →
  Settings says otherwise, and an email to us that gets no answer in 48 hours may be decided without us. Read the support inbox.
- **Any refund ends the whole plan, for everybody on it.** What RevenueCat says about a refund has no amount, so the API cannot tell a
  part from the whole. Never refund one of two payments by itself while the plan should go on.

#### Money back for one added person

"I added my mother last week, take her off and refund that part." The terms promise it for 14 days from the day she was added.
Ask first whether a smaller plan from the next renewal is enough: that the person does on the billing page, and nothing is
refunded. If they want the money back:

1. In Stripe cancel the subscription *immediately*, and refund only the payment for the person who was added. The first payment stays.
2. The plan ends for everybody when RevenueCat reports it, and the emails about that go out. Tell the buyer before you start.
3. Give them a code for the people who stay, for as many days as were left of the year they paid for:
   `pnpm --filter @sepia/api codes create --people 1 --uses 1 --days 300 --label refund`. It works only after step 2, because a code that
   gives no more than the plan that is on is refused.
4. The code's plan does not renew. The buyer chooses a plan again when it ends, at the price of that day.

The API's part of this is tested (`apps/api/test/plan-people.test.ts`). **The Stripe part was not tried**: do it once in the sandbox
([step 8](#8-try-it-with-test-accounts)) before the first sale. Changing the subscription to the smaller size in Stripe with a credit instead is the
shorter way for somebody who takes the credit at the next renewal; it was not tried either.

## What each app may show

Read in the stores' own words on 2026-12-25. They change: read them again before the first submission and before changing
`apps/app/src/billing/rules.ts`, the one place in the code. Tests: `apps/app/test/store-rules.test.ts`,
`test/store-rules.test.ts`.

| | iPhone | Android | Web |
|---|---|---|---|
| Buying a plan | App Store only | Google Play only | our checkout |
| Prices | the App Store's own, or none | Google Play's own, or none | published, or the checkout's |
| Entering an access code | **no**, and a code is not named | yes | yes |
| A plan from the web or a code | works | works | works |
| A link or button to buy or change on the web | no | no | it is the web |
| Canceling a plan bought here | one tap, Apple's own sheet | one tap, Google Play | the billing page, by a link Stripe emails, or link.com |
| Canceling a plan bought elsewhere | words that say where | words that say where | a link |

**Apple** ([App Review Guidelines, 3.1](https://developer.apple.com/app-store/review/guidelines/#payments)):

- *3.1.1*: "If you want to unlock features or functionality within your app [...] you must use in-app purchase. Apps may
  not use their own mechanisms to unlock content or functionality, such as license keys [...]". An access code is such a
  mechanism, also when it is free. So the iPhone app has no field for one, no line that says one exists, and the API
  refuses one that comes from it (`code_not_in_app`). A sign-up link with a code stays in Safari
  (`deploy/Caddyfile`), where it works.
- *3.1.3(b)*: apps that run on several platforms "may allow users to access content, subscriptions, or features they have
  acquired [...] on other platforms or your web site [...] provided those items are also available as in-app purchases
  within the app". So a plan from the web or a code works on the iPhone, and **the plans have to be for sale in the iPhone
  app before plans are sold on the web while that app is in the store**. The order of the steps below follows from this.
- *3.1.1(a)*: outside the United States an app may not include "buttons, external links, or other calls to action that
  direct customers to purchasing mechanisms other than in-app purchase". In the United States it may, without an
  entitlement. **We do not use that**: the app would have to tell storefronts apart, what Apple may charge for such a sale
  is still in the courts, and a second way to buy is a second way to be charged twice. It does not touch the first rule: a
  link is allowed there, a license key is not.
- *3.1.2(c)*, [Schedule 2, 3.8(b)](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/)
  and [subscriptions](https://developer.apple.com/app-store/subscriptions/): next to the button stand the name, the length,
  the full price (the largest number), what one gets, the terms and the privacy policy, and a way to restore
  (`src/billing/SaleTerms.tsx`).
- *2.3.10* asks apps not to name other platforms. Only somebody whose own plan is on Google Play reads that name, because
  they have to know where to cancel it.

**Google** ([Payments](https://support.google.com/googleplay/android-developer/answer/9858738),
[its explanation](https://support.google.com/googleplay/android-developer/answer/10281818),
[Subscriptions](https://support.google.com/googleplay/android-developer/answer/9900533)):

- Features that are paid for in the app need Google Play's billing. The rule is about "requiring or accepting payment".
  Our codes are given and never sold, and nothing in the policy forbids an app's own free codes as Apple does. So the
  Android app takes them. **Never sell a code**, and never write that one can be bought: that would be another way to pay.
- "Within an app, developers may not lead users to a payment method other than Google Play's billing system". Hence no link
  to the web's billing. Google has a program for links in the United States (with reporting and fees since October 2026). We
  are not in it.
- Prices "must match the pricing displayed in the user-facing Play billing interface": the app shows the one Google Play
  returns and never the one from our site.
- The terms, the renewal and the price are visible without another tap, and canceling is linked from the plan page.

**Today, with no store keys.** The iPhone app has the free audit and says "plans are not in this app yet": no price, no
button, no code. Android says that plans cannot be bought yet and takes a code. A plan somebody has works in both. This
breaks no rule we found, but Apple decides at review, and an app that unlocks something it does not sell invites a question.
**Our advice: submit the iPhone app for the first time together with the ten subscriptions**, not before.

**The stores' own codes**, for giving a plan away inside their rules:

- *App Store*: [offer codes](https://developer.apple.com/documentation/storekit/supporting-offer-codes-in-your-app) on
  any of the ten subscriptions, for example free for a year. Single-use or one word for many, up to 1,000,000 a quarter
  per app. People redeem them in the App Store or with a link. The plan **renews at the full price** unless they cancel,
  which our own codes never do: say so wherever you give one out. Afterwards they open Your plan in the app, which picks it up.
- *Google Play*: [promo codes](https://support.google.com/googleplay/android-developer/answer/6321495) give a free trial
  of 3 to 90 days (10,000 single-use codes a quarter per subscription). They renew too.

## What the plan unlocks (enforced server-side)

- **Free** (no plan): the audit. The people-search scan, its screenshots and the broker report. **No removal**: no
  letters, no web forms, no people-search opt-outs. Listings you confirm wait; removal starts the moment a plan does.
- **Sepia Privacy**: removal for the account's own profile, and for as many active members and dependents of the household it
  owns as the plan has places for. The household has as many seats as the plan is for people. Members are covered by the
  **owner's** plan.

Where it is enforced (`apps/api/src/billing.ts` `removalAccess`, the one check):

- the job runner skips agent turns (ticks, deadlines, opt-out turns) for profiles without removal; a turn for new
  mail still runs, and only files it (see [When a plan ends, and when the agent is paused](#when-a-plan-ends-and-when-the-agent-is-paused));
- inside the agent, every tool that sends (`send_letters`, `fill_form`, `open_verification_link`,
  `people_search_opt_out`, `open_people_search_link`) refuses without a plan, and a turn sends no reminders or final
  notices (`packages/agent/src/tools.ts` `removalTool`, `runner.ts`);
- people-search does not wake the agent for opt-outs without a plan, and does not re-scan a free account on a
  schedule. (This needs `BILLING_MODE=live`. In the beta every account counts as having removal, so every account
  keeps the scheduled scans, by plain code only unless a plan was bought.)

In `self` mode everything is always on (self-hosting is free). Tests: `apps/api/test/billing.test.ts`,
`apps/api/test/billing-state.test.ts`, `apps/api/test/money.test.ts`, `apps/api/test/seats.test.ts`, `apps/api/test/plan-people.test.ts`,
`packages/agent/test/billing.test.ts`, `packages/agent/test/hold.test.ts`, `packages/agent/test/spend.test.ts`.

## Access codes

A code gives a person a plan free for a set time. No card, no store. It ends on its day like any plan, never renews and
never charges.

```sh
pnpm --filter @sepia/api codes create --people 1 --uses 10 --days 90 --label friends
#   --people 1 to 10   --uses 1 to 10000   --days 1 to 1098   optional: --label TEXT
#   --code WORD (a word you choose, 8+ letters or digits)   --until YYYY-MM-DD (the last day it can be used; default 90 days)
pnpm --filter @sepia/api codes list               # uses left, how many people have a plan from it, last day, worst-case AI cost
pnpm --filter @sepia/api codes disable <code id>  # no further use; plans it gave go on until their day
pnpm --filter @sepia/api codes revoke <code id>   # the same, and end every plan it gave now; each person is told
```

- **The code is shown once**, with a link (`/register?code=…`). Only a keyed hash of it is stored. A code Sepia makes has
  more than 60 random bits. A word you choose can be guessed: give it few uses.
- **Limits.** Total uses (taken in one transaction with the code's row locked, so two people cannot take the last one),
  a last day, one use per account, and never twice for the same person: a new account with the same sign-in address, or
  another spelling of it, is refused. A person can use a second, different code when it gives more: more people, or a later end.
  Somebody covered by another person's plan can use one for more people than that plan has, and then has a plan of their own.
  One that gives nothing more is refused and not used up.
- **Guessing.** 10 tries a day per account and 50 per network address (`RATE_LIMIT_CODES_PER_LOGIN`,
  `RATE_LIMIT_CODES_PER_IP`). A wrong, used-up, disabled and expired code get the same answer. Codes are in no log.
- **Where it is entered.** On the web and in the Android app, never in the iPhone app ([why](#what-each-app-may-show)). On sign-up (also from the link: the code is read, taken out of the address and kept on the
  device until the sign-in link is opened there), on the plan step of setup, on Pricing and on Your plan.
- **One check.** The plan is a row in `access_grants`, never in `entitlements`, which is a copy of what the stores say.
  `entitlementOf` (`apps/api/src/billing.ts`) puts the two together and `removalAccess` asks it. So no webhook and no
  reconcile can change or erase a plan from a code. A purchase for the same number of people or more takes over at once, and if
  it is refunded the days left of the code still count. A plan for fewer people bought meanwhile stands behind the code's until its day:
  `GET /api/billing/me` has it in `bought`, and the app says both, does not offer it again and never says that nothing is charged.
- **A code for several people** gives the household that many seats, by the ordinary [rules](#places-on-a-plan), and its end
  takes them back. A code made as a "family" code gives four.
- **The days run from the day it is used**, also while letters are held ([deploy.md](deploy.md#open-sign-ups)). Give enough
  days to cover a hold.
- **The end.** Off at its last moment, at read time. The daily tick then writes it in the feed and emails the person
  once ("Your plan with Sepia Privacy has ended"). Answers to letters already sent are still filed.
- **What the caps allow.** `codes list` names the most the AI work of the uses left can spend, from the
  [spend caps](spend-limits.md#caps) you have set. A code for several people counts as one plan, whose people share one limit, and all of it
  stays under the daily stop for everybody over the time plans from the code can run
  (until its last day, plus its days). People who have a plan from the code already come on top.
- **In the beta** (`BILLING_MODE=beta`) codes are refused and not used up: every plan is on anyway.

Code: `apps/api/src/access-codes.ts`, `apps/api/src/access-codes-cli.ts`, `packages/db/src/access-codes.ts`. Tests:
`apps/api/test/access-codes.test.ts`, `apps/api/test/open-signups.test.ts`.

### Before there is a store

`BILLING_MODE=live` with no RevenueCat keys is a complete state: plans are enforced, free accounts get the audit, and
only a code gives a plan. The API reports `forSale: false`; the web app and the site show the prices, no buy button, and
one line that plans cannot be bought yet. The phone apps show no price ([the rules](#what-each-app-may-show)). Setting both keys (one alone is refused at startup) and the app's store key turns
the buying screens on. People on a code keep it.

## Buying on a phone

`apps/app/src/billing/`: `purchase.ts` (the steps and the words), `offer.ts` (what can be done about a plan),
`problems.ts` (what went wrong, in our words), `provider.native.ts` (RevenueCat's SDK). The plan page and the plan step of
setup share them.

| What happens | What the person sees |
|---|---|
| Purchase | The API reads RevenueCat before the payment sheet opens (a plan bought elsewhere since is not bought twice) and after it, up to 20 seconds. "Sepia Privacy is on" is said when the API says so, never because the store did |
| Add people | At once. Apple refunds the unused part; Google charges the difference and keeps the renewal date |
| Fewer people | At the renewal, with the date, and who would have no place after it |
| Sheet closed | Nothing |
| Ask to Buy, a slow card | "Waiting for approval". The phone remembers that a purchase is open, for this account, and asks the store at every start until it has ended |
| Connection lost after the money | "If you were charged, the plan starts by itself." Never "nothing was charged", never "try again". Same memory as above |
| Refused, not allowed, not available | One sentence, and the button is back |
| A plan from another store | No button to buy or to add people. Where it was bought, in words |
| A renewal that is not paid yet (account hold on Google Play) | No button to buy: [both would be charged](#a-subscription-that-can-still-be-charged). "Update your card" where that is in this app |
| Covered by a household | No button to buy: a plan of their own would charge twice |
| Store not reachable | "The prices could not be read", and Try again |
| Another person signs in on the phone | RevenueCat is switched to their id. The plan stays with the account that bought it, until somebody presses Restore |
| Restore in another Sepia account | The plan moves there. The account that lost it gets an email that says what happened and how to bring it back |
| Test purchase on the live service | "Nobody was charged, and it does not turn on a plan here" |

- **Who is made known to RevenueCat.** Only somebody who opens a page that sells plans, or has a purchase open. Not
  everybody who has the app. It gets the account id, the purchase, the store's country and the fixed value that tracking
  was never asked for (`$attConsentStatus`, sent by the SDK), and it sees the IP address of the phone. Device ids and
  diagnostics are switched off, and the SDK logs errors only.
- **Trying it without accounts**: [apps/app/storekit/README.md](../apps/app/storekit/README.md).

## Pacing

First letters and web forms are spread over days. Every plan sold works at one pace, and so do the beta and a
self-hosted install:

| | Per person per day |
|---|---|
| First letters | 20 (`LETTERS_PER_DAY`) |
| Web forms | 5 (`FORMS_PER_DAY`) |

About 680 brokers take a first letter by email. At 20 a day a customer is through them in five weeks. Letters go to
the most-requested brokers first.

What is not paced: reading replies, answering them, reminders and final notices at their deadlines, and the
people-search scan and opt-outs. Those follow what was already sent. The [spend caps](spend-limits.md#caps) bound
them for every plan.

Not solved: someone who is refunded by the store after two weeks has had two weeks of work at the full pace.

### Monthly plans are not sold

The owner's decision: no monthly plans for now. Nothing public offers or prices one, no store has a monthly product
(see [The way to live](#the-way-to-live)), and the app shows and buys only a plan's yearly package, even when the store's
offering contains another (`apps/app/src/billing/types.ts` `yearlySize`, tested in `apps/app/test/billing.test.ts`).
A package is read by its name and by its product id, and it is refused when either one reads as monthly: a monthly
product attached to the `sepia_yearly` package by mistake is not shown or bought. The app goes by these ids alone.
It does not read the billing period a store has set on a product, so each yearly product must renew yearly in its
store ([The way to live](#the-way-to-live)).
`apps/site/test/honesty.test.ts` bans the words of a monthly offer from the site, the app and the pricing docs.

**The safety net.** A monthly purchase could still arrive: an old product, a mistake in a store, a grant made by
hand in RevenueCat. The API does not reject it or mistake it for a yearly plan:

- the webhook and the reconcile record its period as `monthly` (`packages/contracts` `productPlan`,
  `apps/api/src/billing.ts`), and the app shows that account its plan as it is;
- it works at a slower pace:

  | | Per person per day, monthly period |
  |---|---|
  | First letters | 3 (`LETTERS_PER_DAY_MONTHLY`) |
  | Web forms | 1 (`FORMS_PER_DAY_MONTHLY`) |

  Neither can be set above the yearly pace. At 3 a day the list takes about eight months.
  These two settings exist only for this case.
- the pace comes from the plan covering the profile, so somebody added to a plan works at the pace of the owner's plan. A
  change to yearly takes effect when the store applies it (at renewal).

Code: `apps/api/src/billing.ts` `removalAccess` (the `period`), `apps/api/src/onboarding.ts` `letterPreview`,
`packages/agent/src/runner.ts`, `packages/agent/src/config.ts`. Tests: `apps/api/test/money.test.ts`,
`apps/api/test/billing.test.ts`, `apps/api/test/billing-state.test.ts`, `packages/agent/test/spend.test.ts`.

**To sell a monthly plan again:**

1. Decide the prices and the pace, and whether the slower pace above still fits them.
2. Stores: create a monthly product for each size (`sepia_monthly`, `sepia_2_monthly` and so on; on Google Play a `monthly`
   base plan, P1M, on each subscription), at the same subscription level as the yearly product of the same size. Attach
   the entitlements and add the packages to the `default` offering, as in step 5 of [The way to live](#the-way-to-live).
3. `packages/contracts` `productId`, `playProductId`: add the monthly ids.
4. App: let `yearlySize` (`apps/app/src/billing/types.ts`) accept the monthly period, give `purchase` the period
   back, and put a period choice on `apps/app/app/plan.tsx` and `apps/app/app/pricing.tsx`. Say the slower pace
   before anyone pays.
5. Copy: the price in `packages/core/src/plan.ts`, [PRICING.md](PRICING.md), the site's
   pricing page, its FAQ and the terms ("billed yearly"). Take the monthly phrases off the banned list in
   `apps/site/test/honesty.test.ts` in the same commit.

## Places on a plan

A plan covers **its people plus one replacement in any 12 months**. A plan for 4 is at most 5 different people in a year.

- The count comes from a permanent record (`seat_log`), not from who is in the household today. Removing someone
  does not give their place back; it opens again a year after they left.
- The record is kept under the payer (the owner), so leaving and starting a new household changes nothing.
- A person only counts for the year once work was done for them: a letter, a form or an opt-out was sent, or any
  model money was spent (a people-search scan that used a model is work). Someone added by
  mistake and removed before that does not use up the replacement.
- Whatever was done, a payer may add at most seats plus one other people in any 30 days (`seat_month_limit`, 409).
  Without it, adding and removing people before any work was free and unlimited. The record keeps a person removed
  before any work, marked as not served.
- The record holds keyed hashes of profile ids, never the ids or names. It survives a member's deletion and names
  no one. It goes when the owner's account is deleted.
- An invited adult is counted when they accept. Over the limit the answer is `seat_year_limit` (409).
- **Moving up counts too.** After a plan was made smaller, people can be waiting for a place. When somebody with a place leaves, the
  next one gets it, and that is the replacement, counted from the change of size (`seat_log.placed_at`). After it a free place stays free
  until a year after somebody left; the People page says so. Without this a plan for two could serve five people in turn. A plan that
  was made bigger again has as many places as it is for, and one replacement.

Why: each member gets the full service, and seats used to count only current members. An owner could add a person,
let their letters go out or their scan run, remove them and add the next, with no limit on how many people one plan
served in a year. A scan in progress asks again before every search whether a plan still covers the person, so a
member removed mid-scan costs no further search.

Code: `packages/db/src/households.ts` (`SEAT_REPLACEMENTS`, `SEAT_ADD_WINDOW_MS`, `seatWorked`, `logSeat`, `endSeat`, `placesGiven`), and
`apps/api/src/billing.ts` `placesOf`.

Not solved: the same person removed and added again as a new profile counts twice. A person is recognised by their
profile, because Sepia collects no identity documents.

## When a plan ends, and when the agent is paused

**Pause is a full stop.** A person who presses Pause has no agent turn at all: nothing is sent, and no model reads
their mail. New mail is kept unread. When they resume, the first turn reads it before any deadline runs, so a broker
that answered during the pause is never sent a reminder saying it did not respond. The app and the site say "One tap
stops the agent"; this is what makes it true.

**A plan that ended puts the agent on hold.** The rule is the same for a plan that expired, a refund, somebody who
has no place on a smaller plan any more, and an account that was never paid once billing is live.

- **Requests keep their state.** Nothing is undone and nothing is closed.
- **Nothing new is sent.** No letters, reminders, final notices, forms, opt-outs or confirmation links.
- **Replies are still filed.** New mail still runs a turn. Unverified mail is set aside for the person as always.
  A verified broker reply is read by the cheap model only (no second reading by the stronger model, no browser):
  - an answer that closes the request ("deleted", "no record", "not a broker") or changes nothing (an
    acknowledgement, an auto-reply) is recorded at once;
  - an answer that calls for a letter, a form, a link or the customer is kept with its classification and waits.
- **On resume**, the waiting answers are acted on first, by code and before any deadline runs. (Two kinds are read
  again by the agent in the same turn instead: an unclear answer, which now gets its second reading, and a
  confirmation link, which is opened.) A broker whose reply is waiting, read or not, is never sent a reminder
  saying it did not respond. Then deadlines run as usual.
- Filing uses the model, and the spend caps count it.
- When a plan ends or a payment fails, the person gets an email as well as the line in their feed.

Resuming a paused agent queues an ordinary check: the model runs only if something is due. On the hosted service
a profile can resume 5 times a day.

Why the two differ: someone whose plan ended did not ask for anything to stop, and seeing "they deleted your data"
is the result of work they paid for. Someone who pressed Pause asked for the agent to stop, and each reply a model
reads goes to the model provider.

Code: `apps/api/src/runtime.ts` (`runAgentTurn`), `packages/agent/src/runner.ts` (`applyFiled`, `runDeadlines`),
`packages/agent/src/turn.ts` (`fileReply`).

Not done on hold: confirmation links are not opened (it costs a browser run and counts as sending). A link that
expires before the plan is back is lost. Say so to anyone who asks, and see step 10 of [The way to live](#the-way-to-live) for beta users.

## How each event is handled

| What happens | RevenueCat sends | Sepia does |
|---|---|---|
| Purchase | `INITIAL_PURCHASE` | Plan on; agent woken; the household gets as many seats as were bought |
| Renewal | `RENEWAL` | New expiry; a pending downgrade takes effect |
| Cancel (turn off auto-renew) | `CANCELLATION` (`UNSUBSCRIBE`) | Stays on until it expires; "will not renew" shown |
| Turn auto-renew back on | `UNCANCELLATION` | Renewing again |
| Payment fails | `BILLING_ISSUE` (`grace_period_expiration_at_ms`) | Stays on through the store's grace period; the person is told where to fix it, in the feed and by email |
| Ends | `EXPIRATION` | On hold: nothing new is sent, requests keep their state, replies are still filed. The person is emailed |
| Refund | `CANCELLATION` (`CUSTOMER_SUPPORT`) | Off at once; `REFUND_REVERSED` turns it back on. On the web the renewal is [canceled separately](#refunds) |
| People added | App Store: `PRODUCT_CHANGE` and `RENEWAL`. Google Play: `PRODUCT_CHANGE` without `new_product_id`, and `INITIAL_PURCHASE` | Bigger now: more seats, and whoever waited for a place is covered |
| Fewer people, or a change of period | `PRODUCT_CHANGE` with `new_product_id`, then `RENEWAL` of the new product | Shown as pending; applied at the renewal ([who stays covered](#adding-and-taking-off-people)). Stripe's comes when the change takes effect, without `new_product_id` (`new_price_id` in a setup that goes by price): it is never shown as pending, and the read of RevenueCat that follows every event applies it |
| Restore with another Sepia account | `TRANSFER` | The plan ends for the one and starts for the other; the first is told why. Both are re-read from RevenueCat |
| Store paused (Google Play) | `SUBSCRIPTION_PAUSED` | On until the period ends |
| RevenueCat cannot reach the store | `TEMPORARY_ENTITLEMENT_GRANT` (names no product) | Re-read from RevenueCat, which has it for a day |
| The renewal is late | nothing yet | A plan set to renew stays on 6 hours past its end ([RevenueCat's own advice](https://www.revenuecat.com/docs/customers/google-play-renewal-extensions)), one from the web 24 hours: there the event waits until the invoice is paid, and RevenueCat [asks to read the account before ending it](https://www.revenuecat.com/docs/web/integrations/stripe#renewal-webhooks-and-access-on-your-backend), which the daily run does. After that it is [still being tried](#a-subscription-that-can-still-be-charged) |

Delivery is **idempotent** (event ids are recorded; a redelivery is acknowledged and skipped) and **ordered** (an event
older than the last one applied is skipped). Events of one account are handled one after the other, because RevenueCat sends
the notices of a failed payment at the same moment. Every event of a known account is followed by a read. Unknown users and RevenueCat anonymous ids are acknowledged and ignored.
The REST read always wins over the event reading. It names a Google Play plan in two fields (`sepia` and `yearly`), which the
API puts together to the id everything else uses (`sepia:yearly`). Checked against RevenueCat's
[events](https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields),
[flows](https://www.revenuecat.com/docs/integrations/webhooks/event-flows) and
[customer](https://www.revenuecat.com/docs/api-v1/customer-info-model) pages on 2026-12-25.

A plan is changed in the store it was bought in: the app disables changing a plan bought in another store (it would
charge twice).

## Test purchases

A purchase made in a store's sandbox (or Stripe test mode) is recorded and flagged `sandbox`, and **is not a plan on
the production service**: no removal, no agent, no seats. Otherwise anyone with a tester build would get the
paid service for nothing. One account can have both, such as a customer who also tries a test build: the test purchase never
replaces or ends the real plan. RevenueCat's Test Store counts as a test, whatever it says about itself.

| Setting | Default | Meaning |
|---|---|---|
| `BILLING_SANDBOX` | `off` in cloud, `on` in dev and self | `on`: test purchases count. Set it on a staging API |
| `BILLING_SANDBOX_ALLOW` | empty | Emails or domains whose test purchases count while it is off |

App Review buys in the sandbox against the production API. The stores' demo account needs no entry here: its test purchases always
count, because that account can send and spend nothing ([mobile-release.md](mobile-release.md#reviewer-access)).

## Safety check at start-up

The hosted API (`MODE=cloud`) refuses to start with `WAITLIST_MODE=off` and `BILLING_MODE=beta` together. Open
sign-ups while every account is treated as paid would give each new account the whole paid service at your cost.
Set `BILLING_MODE=live`, keep the waitlist on (`WAITLIST_ALLOW` lets testers in), or set `ALLOW_OPEN_BETA=1` to
accept the cost knowingly.

With sign-ups open it also refuses `PEOPLE_SEARCH_AI=on` (free accounts would spend model money), `MAIL_REDIRECT_TO`
(sign-in links of new people would go to one address) and an empty `COMPANY_POSTAL_ADDRESS`. A free account never
starts an agent turn, not even for mail to its Sepia address, until a request of its own was sent.

## The way to live

In this order: each step needs the one before it. You do the steps with accounts, contracts, passwords and money. Product
ids are the ones the code expects (`packages/contracts` `productId`, `playProductId`). Create only the ten yearly products in each store. **Use the
prices as they are on that day** ([PRICING.md](PRICING.md)): a product's price can be changed later, but people who bought keep the old one or have to agree.

### 1. Accounts and contracts

1. **Apple Developer Program**, as the company. App Store Connect → Business: sign the **Paid Apps agreement**, add the bank
   account and the tax forms. Until it says *Active* no product loads in any build, also not in a test. This can take days.
2. **Apple Small Business Program**, if the company qualifies (lower commission): apply before the first sale.
3. **Google Play Console**, as the company, with a **payments profile** (bank account, tax).
4. **Stripe**, for the web.
5. **RevenueCat**: a project "Sepia Privacy" on the **Pro plan**, because webhooks are part of that one
   ([pricing](https://www.revenuecat.com/pricing)).

### 2. App Store Connect

1. The app with bundle id `com.sepiaprivacy.app`. App → Subscriptions → one **subscription group**, "Sepia".
2. Ten auto-renewable subscriptions, and no others:

   | Product id | Level | Duration | Price (US) | Display name |
   |---|---|---|---|---|
   | `sepia_10_yearly` | **1** | 1 year | $510.00 | Sepia Privacy for 10 people |
   | `sepia_9_yearly` | **2** | 1 year | $461.00 | Sepia Privacy for 9 people |
   | `sepia_8_yearly` | **3** | 1 year | $412.00 | Sepia Privacy for 8 people |
   | `sepia_7_yearly` | **4** | 1 year | $363.00 | Sepia Privacy for 7 people |
   | `sepia_6_yearly` | **5** | 1 year | $314.00 | Sepia Privacy for 6 people |
   | `sepia_5_yearly` | **6** | 1 year | $265.00 | Sepia Privacy for 5 people |
   | `sepia_4_yearly` | **7** | 1 year | $216.00 | Sepia Privacy for 4 people |
   | `sepia_3_yearly` | **8** | 1 year | $167.00 | Sepia Privacy for 3 people |
   | `sepia_2_yearly` | **9** | 1 year | $118.00 | Sepia Privacy for 2 people |
   | `sepia_yearly` | **10** | 1 year | $69.00 | Sepia Privacy |

   More people have to be **above** fewer: that makes adding a person an upgrade (now) and the other way a downgrade (at renewal).
3. **Family Sharing: off** for all of them. Shared, one $69 plan would be a plan for six Sepia accounts.
4. No introductory offer or free trial: the app says nothing about one, and Apple asks for it.
5. **Billing Grace Period**: 16 days, all renewals.
6. **In-App Purchase key** (Users and Access → Integrations → In-App Purchase): make it, for step 5.
7. For review: a screenshot of the plan page for each subscription, and notes with the demo account
   ([mobile-release.md](mobile-release.md#reviewer-access)). Review buys in the sandbox against the live API, and the demo
   account's test purchases count there by themselves: it needs no place in `BILLING_SANDBOX_ALLOW`.

### 3. Google Play Console

1. Play needs an uploaded build that has the billing library before products can be made: upload a `production` build to the
   internal testing track first (apps/app/README.md "Store builds").
2. Monetize → Subscriptions: ten subscriptions, **`sepia`** and **`sepia_2`** to **`sepia_10`**, each with
   one auto-renewing **base plan** with the id **`yearly`** (P1Y) at the prices above. RevenueCat calls them `sepia:yearly`,
   `sepia_2:yearly` and so on. No offers.
3. On each base plan: a **grace period**, and account hold.
4. A Google Cloud **service account** with the permissions RevenueCat lists, and its JSON key, for step 5.
5. **Real-time developer notifications** to the topic RevenueCat shows. A downgrade on Google Play
   [does not work without them](https://www.revenuecat.com/docs/subscription-guidance/managing-subscriptions).

### 4. Stripe: the sandbox first, then live

Do all of it in a **sandbox** first (account switcher → Sandboxes; it is an account of its own), with steps 5 to 8 for the web. Then do
the same list again in the **live** account. Nothing is copied from one to the other.

1. **Live only, first of all:** Stripe's **written answer** that Managed Payments takes this product. Describe what it is: software that
   sends data removal requests by itself. It is not identity protection, which Stripe prohibits.
2. Settings → **Managed Payments** → read the terms → Get started. Under its settings choose who answers refund requests: approved by itself,
   or an email to us, answered within 48 hours.
3. Settings → Business → Public details: the support email address somebody reads, and the **statement descriptor `SEPIAPRIVACY`** in one
   word. Behind `LINK.COM* ` there is room for 12 characters, and `SEPIA PRIVACY` is cut (tried).
4. **Ten products**, each with one yearly price and the tax code `txcd_10103000` (software as a service, personal use; the closest
   one, to be confirmed with Stripe's answer). With our own ids, which the dashboard cannot give. This script was not run as it stands:

   ```sh
   # STRIPE_KEY: a restricted key with "Products: Write" and "Prices: Write". Type it in, and delete it in Stripe afterwards.
   for p in 'sepia_yearly_web|Sepia Privacy|6900' 'sepia_2_yearly_web|Sepia Privacy for 2 people|11800' 'sepia_3_yearly_web|Sepia Privacy for 3 people|16700' \
            'sepia_4_yearly_web|Sepia Privacy for 4 people|21600' 'sepia_5_yearly_web|Sepia Privacy for 5 people|26500' \
            'sepia_6_yearly_web|Sepia Privacy for 6 people|31400' 'sepia_7_yearly_web|Sepia Privacy for 7 people|36300' 'sepia_8_yearly_web|Sepia Privacy for 8 people|41200' 'sepia_9_yearly_web|Sepia Privacy for 9 people|46100' 'sepia_10_yearly_web|Sepia Privacy for 10 people|51000'; do
     IFS='|' read -r id name cents <<< "$p"
     curl -fsS https://api.stripe.com/v1/products -u "$STRIPE_KEY:" -d id="$id" --data-urlencode name="$name" -d tax_code=txcd_10103000
     curl -fsS https://api.stripe.com/v1/prices -u "$STRIPE_KEY:" -d product="$id" -d currency=usd -d unit_amount="$cents" \
       -d 'recurring[interval]=year' -d tax_behavior=exclusive
   done
   ```

   `exclusive`: the tax comes on top of the price, as the app and the site say.
5. Settings → Billing → **Customer portal**:

   | Setting | Value | Why |
   |---|---|---|
   | Login link | **Activate** and copy it (`https://billing.stripe.com/p/login/…`) | For RevenueCat, step 5 |
   | Switch plan | **On**, with the ten products (the most it takes) | Off by default: nobody could add a person |
   | Prorate subscription updates | **On, invoiced immediately** | Off by default: more people would cost nothing until the renewal |
   | Manage downgrades | **At the end of the billing period** | "Update immediately" by default |
   | Update quantities, promotion codes, pause | Off | Not sold. A pause looks like a failed payment to RevenueCat |
   | Cancel subscription | On, **at the end of the billing period** | The terms say so |
   | Default redirect link | `https://app.sepiaprivacy.com/plan` | The way back |

6. Settings → Billing → Subscriptions and emails: **Upcoming renewals** on. Stripe sends one before each yearly renewal anyway. Under
   failed payments: Smart Retries for at most two months, and **when all retries fail, cancel the subscription**. The other choices
   ("mark as unpaid", "leave past-due") [go on making invoices](https://docs.stripe.com/billing/revenue-recovery/smart-retries), and the app lets
   people buy again 62 days after the end.
7. Developers → API keys: a **restricted key** with **Subscriptions: Read** and nothing else. It is `STRIPE_CHECK_KEY`.

### 5. RevenueCat

1. Apps: **App Store** (bundle id `com.sepiaprivacy.app`, the In-App Purchase key and an App Store Connect API key),
   **Play Store** (package `com.sepiaprivacy.app`, the service account key), and **Stripe** (Stripe Billing, not "Web Billing"), one
   for the sandbox and later one for the live account:
   - Install RevenueCat's app in that Stripe account. Look at the permissions it asks for and compare them with what the privacy
     policy says it can see (`apps/site/src/pages/privacy.astro`, "Link").
   - Tick **"Use Managed Payments when available"**.
   - **Stripe Customer Portal URL**: the login link of step 4. Without it nobody can change or cancel a web plan from the app.
   - Tax behavior: exclusive.
   - Webhook Configuration: put its address into Stripe → Webhooks with exactly
     [these four events](https://www.revenuecat.com/docs/platform-resources/server-notifications/stripe-server-notifications):
     `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`, `invoice.updated`. Its signing secret goes back
     into RevenueCat. News of changes and refunds then comes sooner.
2. App Store Connect → App Information → **App Store Server Notifications**: version 2, both URLs as RevenueCat shows them.
3. **Entitlements**: exactly `sepia` and `sepia_2` to `sepia_10`.
4. Import the thirty products. Every one → **`sepia`**, and each one for more than one person → the entitlement of its size too
   ([the table](#sizes-products-and-entitlements)). A Stripe product with no entitlement would take the money and give nothing.
5. One **offering**, `default`, current, with ten custom packages: **`sepia_yearly`**, **`sepia_2_yearly`** to
   **`sepia_10_yearly`**, each with the matching product of all three stores (and of the Stripe sandbox).
6. Project settings → General → Transferring purchases: **Transfer to new App User ID** (the default). A plan then goes to who
   restores it with the Apple or Google account that is charged for it, also after they deleted their Sepia account.
   "Keep with original" would leave those people charged with no plan. The price of it: one plan can be moved from person to
   person. Each move is a `TRANSFER` in the log.
7. **Webhook** (Integrations → Webhooks): `https://api.sepiaprivacy.com/api/billing/revenuecat`, both environments, all apps, all
   events. Authorization header value: `Bearer ` and the output of `openssl rand -hex 32`.

### 6. Keys, and where each goes

| Value | Where | Notes |
|---|---|---|
| `REVENUECAT_WEBHOOK_AUTH` | API `.env` on the server | Exactly the Authorization header value of the webhook |
| `REVENUECAT_SECRET_KEY` | API `.env` on the server | RevenueCat → API keys → **secret** key, API **v1**. Never in an app |
| `EXPO_PUBLIC_REVENUECAT_IOS_KEY` | EAS environment variables, `production` (and `preview`) | Public, `appl_…`. A build refuses anything else |
| `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` | the same | Public, `goog_…`. A build refuses anything else |
| `STRIPE_PRODUCTS` | API `.env` on the server | Only when `store-check` prints a line for it ([Names](#names)) |
| `STRIPE_CHECK_KEY` | API `.env` on the server | Restricted, `rk_live_…`. Without it the web sells nothing ([Who sold it](#who-sold-it)) |
| `EXPO_PUBLIC_REVENUECAT_WEB_KEY` | GitHub → repository **variable** `REVENUECAT_WEB_KEY` | Public, `strp_…`. **Not yet**: step 10. It turns on buying on the web, and the site's words about it with it: Link, sales tax, `LINK.COM*`. A build with a sandbox key (`strp_sb_…`) stops |
| `REVENUECAT_CHECK_KEY` | nowhere: only in the shell, for step 7 | Secret key, API **v2**, read-only on project configuration. Delete it afterwards |

The API needs both secrets or neither, or it does not start. **With both set the API says that plans are for sale**, and an
app without its own store key then says that plans cannot be bought in it yet. Codes go on working.

### 7. The check

```sh
REVENUECAT_CHECK_KEY=… REVENUECAT_SECRET_KEY=… REVENUECAT_WEBHOOK_AUTH=… EXPO_PUBLIC_REVENUECAT_IOS_KEY=… \
  EXPO_PUBLIC_REVENUECAT_WEB_KEY=… STRIPE_CHECK_KEY=… STRIPE_PRODUCTS=… pnpm --filter @sepia/api store-check
```

Reads the project and asks our webhook. It says what is right and what is not (products, periods, prices, entitlements, the
offering, the webhook, whose key is whose, whether Stripe sold every web subscription so far), prints no key, and changes nothing; RevenueCat makes one empty customer called
`sepia-setup-check`. At the end it lists what no key can read. Go on when it says "Nothing wrong".
For the Stripe sandbox give the sandbox's two keys (`strp_sb_…` and `rk_test_…`): it then looks at that app.

### 8. Try it with test accounts

Against a staging API with `BILLING_MODE=live` and `BILLING_SANDBOX=on`, or against the live one with the testers' emails in
`BILLING_SANDBOX_ALLOW`. "Me" is `GET /api/billing/me`.

**The web's part, on your own computer**, with no deploy: the API with `BILLING_MODE=live`, `BILLING_SANDBOX=on` and the sandbox's
`STRIPE_CHECK_KEY`, and `pnpm --filter @sepia/app web` with the sandbox's web key (`strp_sb_…`). RevenueCat's webhook does not reach
it, and does not have to: the app has the API read RevenueCat after a purchase. A staging build of the web app takes a sandbox key
only with `EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX=1`. Before anything else, buy one plan and look at three things:

1. The checkout page says **"Sold through Link"** and adds tax for a New York address.
2. `ops web-sales` says "No ordinary sale was found. The web may sell." within 10 minutes (or after `store-check`).
3. Me says `people` and `period: yearly` rightly, and `managementUrl` is the portal's login link.

Then make one product ineligible (a tax code for a physical good), buy it, and see the web close and the alert arrive. Put it back.

| Do | App Store | Google Play | Web | Expected |
|---|---|---|---|---|
| Set up | A Sandbox Apple Account, a TestFlight or `preview` build on a real iPhone | A license tester, the build from the internal track | A Stripe sandbox | Prices in the tester's currency, on the plan page and in setup |
| Buy for one person | Confirm | "Test card, always approves" | `4242 4242 4242 4242` | "Sepia Privacy is on." Me: `plan: sepia`, `people: 1`, `period: yearly`, the right `source`, `sandbox: true` |
| Close the sheet | Cancel | Back | Close | Nothing is said |
| Decline | Sandbox account settings: Allow Purchases & Renewals off | "Test card, always declines" | `4000 0000 0000 9995` | One sentence, the button is back, Me unchanged |
| Wait for approval | [Enable Ask to Buy](https://developer.apple.com/documentation/storekit/testing-ask-to-buy-in-the-sandbox-environment) in the sandbox account's settings (iOS 27.2 or later) | "Slow test card, approves after a few minutes" | | "Waiting for approval". Close the app. Approved: the plan is there at the next start |
| Add two people | "Add 2 people" | the same | "Change it on your billing page", in the portal | "Sepia Privacy for 3 people" at once, 3 seats. Web: **one** subscription in Stripe, charged for the difference |
| Take them off | "Change to one person" | the same | in the portal | It stays, "Changes to Sepia Privacy at the next renewal" (not shown for the web), then it does |
| Cancel | Manage or cancel subscription | the same | the same, and once at link.com | "Canceled. It stays on until …" (web: within two hours) |
| Fail a renewal | Allow Purchases & Renewals off, after buying | switch the card to "always declines" | `4000 0000 0000 0341` | "A payment failed", an email, the plan on through the grace period, then "has ended" |
| Refund | not in the sandbox: with the real purchase of step 9 | Play Console → Orders | Stripe, [as described](#refunds). Once also without canceling, and once [for one added person](#money-back-for-one-added-person) | Off, "Your plan was refunded". Without canceling: the alert after three hours, and the web offers no plan until it is canceled |
| Two accounts, one phone | sign out, sign in as another, Restore | the same | | The plan moves, the first account gets the email |
| Reinstall | delete, install, sign in | the same | | The plan is there without Restore |

Renewals are faster there: a year is an hour in Apple's sandbox and half an hour in Google's, and they stop by themselves after
some renewals, which also tries the end. A Stripe sandbox runs in real time, and RevenueCat does not follow Stripe's test clocks: a
web renewal cannot be tried. RevenueCat → Webhooks → "Send test event" answers 200 with `outcome: test`.

### 9. The phone apps go to the stores, with the subscriptions

1. `production` builds with both keys. In App Store Connect, **add all ten subscriptions to the version** before submitting: the
   first subscriptions are reviewed with an app version, and a build whose products are not approved shows "The prices could
   not be read".
2. App Privacy and Data safety: Purchases and User ID, linked to the person, for app functionality, not for tracking
   ([what RevenueCat says](https://www.revenuecat.com/docs/platform-resources/apple-platform-resources/apple-app-privacy)).
   Its page asks to tick Analytics for its own charts too.
3. Release by hand, and wait a day: a new product can take
   [about 24 hours](https://www.revenuecat.com/docs/test-and-launch/launch-checklist) to reach every App Store.
4. Buy one plan with a real card on each platform, see it in Me with `sandbox: false`, and refund it.

### 10. The switch

`BILLING_MODE=live` is on already since sign-ups opened. What is left is the web:

1. Steps 4 to 7 are done **in the live Stripe account**, and `store-check` with the live values says "Nothing wrong". The server has
   `STRIPE_CHECK_KEY` (and `STRIPE_PRODUCTS`, if asked for) and was restarted.
2. Read the parts of the terms, the privacy policy, the security, support and pricing pages that a build with
   `PUBLIC_PLANS_FOR_SALE=true` adds, and let a lawyer read them. They name Link, sales tax and the statement.
3. Set the GitHub variable `REVENUECAT_WEB_KEY` and deploy. The web app's plan page and the site then sell, together. Not
   before the iPhone app with its subscriptions is in the store ([3.1.3(b)](#what-each-app-may-show)).
4. Buy one plan on the web with a real card. The receipt comes from Link, `ops web-sales` finds no ordinary sale, and Stripe lists the
   payment as a Managed Payments one. Then refund it [as described](#refunds).
5. **What people see that day.**
   - *On a code*: nothing changes. The plan goes on, free, until its day. Buying takes over at once, and the page offers it.
   - *On the free audit*: "See plans" and prices where it said that plans cannot be bought yet. Nobody is charged by itself.
   - *Beta users of a service that still runs `BILLING_MODE=beta`* (not ours any more): they become free accounts at the
     switch, and their agents go on hold. Requests keep their state and replies are filed. Tell them first, and give each a
     code (`codes create`), so that nothing stops.
   - *Old phone apps built without a store key*: they say that plans are not in this app yet. Raise `APP_MIN_VERSION_*` only
     if you want them gone.
6. **Back**: remove the GitHub variable and deploy, and the web sells nothing. In the stores: remove the subscriptions from
   sale. Plans that were bought go on. Never go back to `BILLING_MODE=beta` with sign-ups open: every account would be paid,
   and the API refuses to start that way.

### Builds

- Purchases need a real build: Expo Go has no StoreKit or Play Billing. `app.json` declares the Play billing permission;
  `react-native-purchases` needs no config plugin.
- Locally without any account, on the web: `EXPO_PUBLIC_API_MOCK=1 EXPO_PUBLIC_MOCK_BILLING=live pnpm --filter @sepia/app web`
  (or `?billing=live`) shows the purchase screens against a fake store.

## Account deletion

Deleting an account deletes our cached entitlement, but **not the subscription**: Apple, Google and Stripe keep
charging until it is cancelled there, and Sepia cannot cancel a store subscription for anyone.

When the account has a subscription that is still renewing, `DELETE /api/account`:

- returns `subscription` in its answer (`store`, `managementUrl`, `message`) so the app can show it, and
- sends one last email to the login's address saying the subscription is not cancelled and where to cancel it (on the web: link.com,
  with the address used at the checkout, or the billing page).

It names every subscription that [can still be charged](#a-subscription-that-can-still-be-charged), not only the plan that is on.

The deletion itself is not held back by this. Before the delete screen, the app can read the same facts from
`GET /api/billing/me` (`willRenew`, `source`, `managementUrl`) and warn first.

Deletion cancels running work first: the profile is marked `deleting`, no turn or scan starts for it, a running one
stops at its next step, and the store refuses every write under its id. One limit: a browser run that is already
on a page (up to five minutes) cannot be recalled. Whatever it returns is not stored.

Not done: cancelling a web (Stripe) subscription through RevenueCat's API in the same step.
