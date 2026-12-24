# Billing

Paid plans on iOS, Android and the web, with **one entitlement per account** that the API enforces. Plans and
prices: [PRICING.md](PRICING.md) (source of truth in code: `packages/brand/src/plans.ts`).

**Plans are sold by the year only**: Sepia Privacy at $69 a year and Sepia Family at $149 a year. No monthly plan is
sold for now ([what the code still does about one, and how to add it back](#monthly-plans-are-not-sold)).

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
| Web | RevenueCat Web Billing, which charges through **your Stripe account** connected to RevenueCat | `@revenuecat/purchases-js` |

- The RevenueCat **App User ID is the Better Auth user id**. Every SDK is configured with it after sign-in, so a plan
  bought on the iPhone is the same account's plan on Android and the web, and the reverse.
- The API keeps a cached copy per account (`entitlements` table) and is the only thing that enforces it. It is written
  by the **webhook** (`POST /api/billing/revenuecat`) and corrected by a **reconcile** that reads RevenueCat's REST API
  (`GET /v1/subscribers/{id}`): after every webhook, from `POST /api/billing/sync` (the app calls it after a purchase
  or restore), and daily for paid accounts expiring within two days or not read for a week.

**Why not Stripe directly on the web plus RevenueCat on native?** That alternative works, but it means two sources of
truth that the API has to merge: two webhooks, two state machines, and the cases where they disagree (someone with an
App Store subscription buying again on the web; a refund on one side). RevenueCat already merges App Store and Google
Play into one customer; Web Billing puts the web in the same customer, with the same entitlement ids, the same
webhook and a hosted customer portal (cancel, update card, invoices). The money still goes through Stripe. Costs and
limits to weigh: RevenueCat charges a share of tracked revenue above its free tier and Web Billing may add its own fee
on top of Stripe's (check RevenueCat's pricing page before launch; what is left of each sale after store and card
fees is in [costs.md](costs.md#what-is-left-of-a-sale-after-payment-fees)); Stripe Checkout features such as its own coupon
and tax flows are not used. If we ever outgrow Web Billing, RevenueCat can also track subscriptions made directly in
Stripe Billing (its Stripe integration), so moving the web to Stripe Checkout later does not change the API: the
entitlement still comes from RevenueCat.

## What each plan unlocks (enforced server-side)

- **Free** (no plan): the audit. The people-search scan, its screenshots and the broker report. **No removal**: no
  letters, no web forms, no people-search opt-outs. Listings you confirm wait; removal starts the moment a plan does.
- **Sepia Privacy**: removal for the account's own profile.
- **Sepia Family**: removal for the owner and every active member and dependent of the owner's household; the
  household gets 4 seats. Members are covered by the **owner's** plan.

Where it is enforced (`apps/api/src/billing.ts` `removalAccess`, the one check):

- the job runner skips agent turns (ticks, deadlines, opt-out turns) for profiles without removal; a turn for new
  mail still runs, and only files it (see [When a plan ends, and when the agent is paused](#when-a-plan-ends-and-when-the-agent-is-paused));
- inside the agent, every tool that sends (`send_letters`, `fill_form`, `open_verification_link`,
  `people_search_opt_out`, `open_people_search_link`) refuses without a plan, and a turn sends no reminders or final
  notices (`packages/agent/src/tools.ts` `removalTool`, `runner.ts`);
- people-search does not wake the agent for opt-outs without a plan, and does not re-scan a free account on a
  schedule. (This needs `BILLING_MODE=live`. In the beta every account counts as having removal, so every account
  keeps the monthly re-scan, by plain code only unless a plan was bought.)

In `self` mode everything is always on (self-hosting is free). Tests: `apps/api/test/billing.test.ts`,
`apps/api/test/billing-state.test.ts`, `apps/api/test/money.test.ts`, `apps/api/test/seats.test.ts`,
`packages/agent/test/billing.test.ts`, `packages/agent/test/hold.test.ts`, `packages/agent/test/spend.test.ts`.

## Access codes

A code gives a person a plan free for a set time. No card, no store. It ends on its day like any plan, never renews and
never charges.

```sh
pnpm --filter @sepia/api codes create --plan sepia --uses 10 --days 90 --label friends
#   --plan sepia|family   --uses 1 to 10000   --days 1 to 1098   optional: --label TEXT
#   --code WORD (a word you choose, 8+ letters or digits)   --until YYYY-MM-DD (the last day it can be used; default 90 days)
pnpm --filter @sepia/api codes list               # uses left, how many people have a plan from it, last day, worst-case AI cost
pnpm --filter @sepia/api codes disable <code id>  # no further use; plans it gave go on until their day
pnpm --filter @sepia/api codes revoke <code id>   # the same, and end every plan it gave now; each person is told
```

- **The code is shown once**, with a link (`/register?code=…`). Only a keyed hash of it is stored. A code Sepia makes has
  more than 60 random bits. A word you choose can be guessed: give it few uses.
- **Limits.** Total uses (taken in one transaction with the code's row locked, so two people cannot take the last one),
  a last day, one use per account, and never twice for the same person: a new account with the same sign-in address, or
  another spelling of it, is refused. A person can use a second, different code when it gives more: a bigger plan, or a later end.
  One that gives nothing more is refused and not used up.
- **Guessing.** 10 tries a day per account and 50 per network address (`RATE_LIMIT_CODES_PER_LOGIN`,
  `RATE_LIMIT_CODES_PER_IP`). A wrong, used-up, disabled and expired code get the same answer. Codes are in no log.
- **Where it is entered.** On sign-up (also from the link: the code is read, taken out of the address and kept on the
  device until the sign-in link is opened there), on the plan step of setup, on Pricing and on Your plan.
- **One check.** The plan is a row in `access_grants`, never in `entitlements`, which is a copy of what the stores say.
  `entitlementOf` (`apps/api/src/billing.ts`) puts the two together and `removalAccess` asks it. So no webhook and no
  reconcile can change or erase a plan from a code. A purchase of the same or a bigger plan takes over at once, and if
  it is refunded the days left of the code still count.
- **A family code** gives the household its 4 seats, by the ordinary [seat rules](#family-seats), and its end takes
  them back.
- **The days run from the day it is used**, also while letters are held ([deploy.md](deploy.md#open-sign-ups)). Give enough
  days to cover a hold.
- **The end.** Off at its last moment, at read time. The daily tick then writes it in the feed and emails the person
  once ("Your plan with Sepia Privacy has ended"). Requests already sent keep their place.
- **Cost.** `codes list` names the most the AI work of the uses left can cost, from the [spend caps](costs.md#caps): at the
  default caps at most $9 for a person with 90 days and $25 with a year; a household counts as its seats plus a
  replacement a year, and all of it stays under the daily stop for everybody over the time plans from the code can run
  (until its last day, plus its days). People who have a plan from the code already come on top.
- **In the beta** (`BILLING_MODE=beta`) codes are refused and not used up: every plan is on anyway.

Code: `apps/api/src/access-codes.ts`, `apps/api/src/access-codes-cli.ts`, `packages/db/src/access-codes.ts`. Tests:
`apps/api/test/access-codes.test.ts`, `apps/api/test/open-signups.test.ts`.

### Before there is a store

`BILLING_MODE=live` with no RevenueCat keys is a complete state: plans are enforced, free accounts get the audit, and
only a code gives a plan. The API reports `forSale: false`; the app and the site show the prices, no buy button, and one
line that plans cannot be bought yet. Setting both keys (one alone is refused at startup) and the app's store key turns
the buying screens on. People on a code keep it.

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
people-search scan and opt-outs. Those follow what was already sent. The spend cap ($3 in any 30 days by default,
[costs.md](costs.md#caps)) bounds them for every plan.

Not solved: someone who is refunded by the store after two weeks has had two weeks of work at the full pace.

### Monthly plans are not sold

The owner's decision: no monthly plans for now. Nothing public offers or prices one, no store has a monthly product
(see [Setup](#setup-by-hand-once)), and the app shows and buys only a plan's yearly package, even when the store's
offering contains another (`apps/app/src/billing/types.ts` `yearlyPlan`, tested in `apps/app/test/billing.test.ts`).
A package is read by its name and by its product id, and it is refused when either one reads as monthly: a monthly
product attached to the `sepia_yearly` package by mistake is not shown or bought. The app goes by these ids alone.
It does not read the billing period a store has set on a product, so each yearly product must renew yearly in its
store ([Setup](#setup-by-hand-once)).
`apps/site/test/honesty.test.ts` bans the words of a monthly offer from the site, the app and the pricing docs.

**The safety net.** A monthly purchase could still arrive: an old product, a mistake in a store, a grant made by
hand in RevenueCat. The API does not reject it or mistake it for a yearly plan:

- the webhook and the reconcile record its period as `monthly` (`packages/contracts` `productPlan`,
  `apps/api/src/billing.ts`), and the app shows that account its plan as it is;
- it works at a slower pace, so one cheap month cannot buy most of a year's work:

  | | Per person per day, monthly period |
  |---|---|
  | First letters | 3 (`LETTERS_PER_DAY_MONTHLY`) |
  | Web forms | 1 (`FORMS_PER_DAY_MONTHLY`) |

  Neither can be set above the yearly pace. At 3 a day the list takes about eight months, by which time a monthly
  payer has paid about what a year costs. These two settings exist only for this case.
- the pace comes from the plan covering the profile, so a family member works at the pace of the owner's plan. A
  change to yearly takes effect when the store applies it (at renewal).

Code: `apps/api/src/billing.ts` `removalAccess` (the `period`), `apps/api/src/onboarding.ts` `letterPreview`,
`packages/agent/src/runner.ts`, `packages/agent/src/config.ts`. Tests: `apps/api/test/money.test.ts`,
`apps/api/test/billing.test.ts`, `apps/api/test/billing-state.test.ts`, `packages/agent/test/spend.test.ts`.

**To sell a monthly plan again:**

1. Decide the prices and the pace, and whether the slower pace above still fits them.
2. Stores: create `sepia_monthly` and `family_monthly` (App Store and Web Billing; on Google Play a `monthly` base
   plan, P1M, on each subscription), at the same subscription level as the yearly product of the same plan. Attach
   the entitlements and add the packages to the `default` offering, as in Setup step 5.
3. `packages/contracts` `PRODUCTS`: add the monthly ids.
4. App: let `yearlyPlan` (`apps/app/src/billing/types.ts`) accept the monthly period, give `purchase` the period
   back, and put a period choice on `apps/app/app/plan.tsx` and `apps/app/app/pricing.tsx`. Say the slower pace
   before anyone pays.
5. Copy: the price in `packages/brand/src/plans.ts`, [PRICING.md](PRICING.md), [costs.md](costs.md), the site's
   pricing page, its FAQ and the terms ("billed yearly"). Take the monthly phrases off the banned list in
   `apps/site/test/honesty.test.ts` in the same commit.

## Family seats

A household covers **its seats plus one replacement in any 12 months**. With 4 seats that is at most 5 different
people in a year.

- The count comes from a permanent record (`seat_log`), not from who is in the household today. Removing someone
  does not give their place back; it opens again a year after they left.
- The record is kept under the payer (the owner), so leaving and starting a new household changes nothing.
- A person only counts for the year once work was done for them: a letter, a form or an opt-out was sent, or any
  model money was spent (a people-search scan that used a model is work, and the dearest kind). Someone added by
  mistake and removed before that does not use up the replacement.
- Whatever was done, a payer may add at most seats plus one other people in any 30 days (`seat_month_limit`, 409).
  Without it, adding and removing people before any work was free and unlimited. The record keeps a person removed
  before any work, marked as not served.
- The record holds keyed hashes of profile ids, never the ids or names. It survives a member's deletion and names
  no one. It goes when the owner's account is deleted.
- An invited adult is counted when they accept. Over the limit the answer is `seat_year_limit` (409).

Why: each member gets the full service, and seats used to count only current members. An owner could add a person,
let their letters go out or their scan run, remove them and add the next, with no limit on how many people one plan
served in a year. A scan in progress asks again before every search whether a plan still covers the person, so a
member removed mid-scan costs no further search.

Code: `packages/db/src/households.ts` (`SEAT_REPLACEMENTS`, `SEAT_ADD_WINDOW_MS`, `seatWorked`, `logSeat`, `endSeat`).

Not solved: the same person removed and added again as a new profile counts twice. A person is recognised by their
profile, because Sepia collects no identity documents.

## When a plan ends, and when the agent is paused

**Pause is a full stop.** A person who presses Pause has no agent turn at all: nothing is sent, and no model reads
their mail. New mail is kept unread. When they resume, the first turn reads it before any deadline runs, so a broker
that answered during the pause is never sent a reminder saying it did not respond. The app and the site say "One tap
stops the agent"; this is what makes it true.

**A plan that ended puts the agent on hold.** The rule is the same for a plan that expired, a refund, a family member
whose owner downgraded, and an account that was never paid once billing is live.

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
- Filing costs model money for someone who is not paying. It is small and the spend cap bounds it.
- When a plan ends or a payment fails, the person gets an email as well as the line in their feed.

Resuming a paused agent queues an ordinary check: the model runs only if something is due. On the hosted service
a profile can resume 5 times a day.

Why the two differ: someone whose plan ended did not ask for anything to stop, and seeing "they deleted your data"
is the result of work they paid for. Someone who pressed Pause asked for the agent to stop, and each reply a model
reads goes to the model provider.

Code: `apps/api/src/runtime.ts` (`runAgentTurn`), `packages/agent/src/runner.ts` (`applyFiled`, `runDeadlines`),
`packages/agent/src/turn.ts` (`fileReply`).

Not done on hold: confirmation links are not opened (it costs a browser run and counts as sending). A link that
expires before the plan is back is lost. Say so to anyone who asks, and see "Go live" for beta users.

## How each event is handled

| What happens | RevenueCat sends | Sepia does |
|---|---|---|
| Purchase | `INITIAL_PURCHASE` | Plan on; agent woken; Family sets the household to 4 seats |
| Renewal | `RENEWAL` | New expiry; a pending downgrade takes effect |
| Cancel (turn off auto-renew) | `CANCELLATION` (`UNSUBSCRIBE`) | Stays on until it expires; "will not renew" shown |
| Turn auto-renew back on | `UNCANCELLATION` | Renewing again |
| Payment fails | `BILLING_ISSUE` (`grace_period_expiration_at_ms`) | Stays on through the store's grace period; the person is told where to fix it, in the feed and by email |
| Ends | `EXPIRATION` | On hold: nothing new is sent, requests keep their state, replies are still filed. The person is emailed |
| Refund | `CANCELLATION` (`CUSTOMER_SUPPORT`) | Off at once; `REFUND_REVERSED` turns it back on |
| Upgrade Sepia → Family | `PRODUCT_CHANGE` | Family now: 4 seats, members covered |
| Downgrade, or a change of period | `PRODUCT_CHANGE`, then `RENEWAL` of the new product | Shown as pending; applied at the renewal (household back to 1 seat: nobody is removed, members just stop being covered) |
| Restore with another Sepia account | `TRANSFER` | Both accounts re-read from RevenueCat |
| Store paused (Google Play) | `SUBSCRIPTION_PAUSED` | On until the period ends |

Delivery is **idempotent** (event ids are recorded; a redelivery is acknowledged and skipped) and **ordered** (an event
older than the last one applied is skipped). Unknown users and RevenueCat anonymous ids are acknowledged and ignored.
The REST read always wins over the event reading.

A plan is changed in the store it was bought in: the app disables changing a plan bought in another store (it would
charge twice).

## Test purchases

A purchase made in a store's sandbox (or Stripe test mode) is recorded and flagged `sandbox`, and **is not a plan on
the production service**: no removal, no agent, no family seats. Otherwise anyone with a tester build would get the
paid service for nothing.

| Setting | Default | Meaning |
|---|---|---|
| `BILLING_SANDBOX` | `off` in cloud, `on` in dev and self | `on`: test purchases count. Set it on a staging API |
| `BILLING_SANDBOX_ALLOW` | empty | Emails or domains whose test purchases count while it is off |

App Review buys in the sandbox against the production API. Put the review demo account's email in
`BILLING_SANDBOX_ALLOW` before submitting, or the reviewer's purchase will appear to do nothing.

## Safety check at start-up

The hosted API (`MODE=cloud`) refuses to start with `WAITLIST_MODE=off` and `BILLING_MODE=beta` together. Open
sign-ups while every account is treated as paid would give each new account the whole paid service at your cost.
Set `BILLING_MODE=live`, keep the waitlist on (`WAITLIST_ALLOW` lets testers in), or set `ALLOW_OPEN_BETA=1` to
accept the cost knowingly.

With sign-ups open it also refuses `PEOPLE_SEARCH_AI=on` (free accounts would spend model money), `MAIL_REDIRECT_TO`
(sign-in links of new people would go to one address) and an empty `COMPANY_POSTAL_ADDRESS`. A free account never
starts an agent turn, not even for mail to its Sepia address, until a request of its own was sent.

## Setup (by hand, once)

You need: Apple Developer account with the Paid Apps agreement signed, Google Play Console with a payments profile,
a Stripe account, and a RevenueCat account. Product ids below are the ones the code expects
(`packages/contracts` `PRODUCTS`; the app also accepts `sepia:yearly`-style Play ids). Create only the two yearly
products in each store: a monthly plan is not sold for now.

### 1. RevenueCat project

1. Create a project "Sepia Privacy".
2. Add three apps: **App Store** (bundle id `com.sepiaprivacy.app`), **Play Store** (package `com.sepiaprivacy.app`)
   and **Web Billing** (see step 4).
3. **Entitlements** (Product catalog → Entitlements): create exactly `sepia` and `family`.

### 2. App Store Connect

1. App → Subscriptions → create one **subscription group** "Sepia". Put **Family above Sepia** in the group's level
   order (level 1 = Family), so Sepia → Family is an upgrade (immediate) and Family → Sepia a downgrade (at renewal).
2. Create two auto-renewable subscriptions in that group, and no others (monthly plans are not sold):

   | Product id | Duration | Price (US) |
   |---|---|---|
   | `family_yearly` | 1 year | $149.00 |
   | `sepia_yearly` | 1 year | $69.00 |
3. Turn on **Billing Grace Period** (App → Subscriptions → Billing Grace Period, 16 days) so a failed payment does not
   cut anyone off at once.
4. Create an **In-App Purchase key** (Users and Access → Integrations → In-App Purchase) and upload it to the
   RevenueCat App Store app, with the App Store Connect API key and the shared secret RevenueCat asks for.
5. Set the **App Store Server Notifications** (v2) production and sandbox URLs to the ones RevenueCat shows for the app.
6. Add the subscriptions' review screenshots and the review notes App Review needs (it buys in the sandbox).

### 3. Google Play Console

1. Monetize → Subscriptions: create two subscriptions, **`sepia`** and **`family`**, each with one auto-renewing
   **base plan**: **`yearly`** (P1Y). RevenueCat names them `sepia:yearly` and `family:yearly`. Prices as above.
2. Turn on a **grace period** (and account hold) for each base plan.
3. Give RevenueCat access: a Google Cloud service account with the Play Console permissions RevenueCat lists, its
   JSON key uploaded to the RevenueCat Play Store app.
4. Real-time developer notifications: create the Pub/Sub topic RevenueCat shows and set it in Play Console.
5. Play needs an uploaded build that uses the Billing library before products can be bought: upload a development
   build (step 7) to the internal testing track first.

### 4. Stripe and RevenueCat Web Billing

1. In RevenueCat → Web Billing app: **connect your Stripe account** (RevenueCat charges through it).
2. Create two Web Billing products: `sepia_yearly` and `family_yearly`, prices as above, renewing yearly.
3. Set the customer portal / support email and the app name shown on the checkout and on receipts.
4. Plan changes on the web: check in RevenueCat's Web Billing docs whether product changes are enabled for your
   project. Until they are, a web subscriber changes plan from **Manage subscription** (cancel, then buy the new
   plan); the API's ordering and REST reconcile keep the overlap correct (the higher plan wins).

### 5. Products, entitlements and the offering

1. Import all six products (2 App Store, 2 Play, 2 Web) into RevenueCat.
2. Attach entitlements: every `sepia_*` product → **`sepia`**; every `family_*` product → **`family` and `sepia`**.
3. Create one offering, `default`, marked **current**, with two packages per platform. Use these **package
   identifiers** (custom packages), each pointing at the matching product on every store:
   `sepia_yearly`, `family_yearly`. The app maps packages to plans by these ids, and ignores a package that is not
   yearly.

### 6. Webhook and keys

1. RevenueCat → Integrations → **Webhooks**: URL `https://api.sepiaprivacy.com/api/billing/revenuecat`, all events,
   both environments. Set the **Authorization header value** to a long random string, e.g. `Bearer <openssl rand -hex 32>`.
2. Keys go here (no secret is ever in the repo):

   | Value | Where | Notes |
   |---|---|---|
   | `REVENUECAT_WEBHOOK_AUTH` | API `.env` on the server | Exactly the Authorization header value from step 1 |
   | `REVENUECAT_SECRET_KEY` | API `.env` on the server | RevenueCat → API keys → **secret** key (v1). Never in the app |
   | `EXPO_PUBLIC_REVENUECAT_IOS_KEY` | EAS environment variables (iOS builds) | Public `appl_…` key |
   | `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` | EAS environment variables (Android builds) | Public `goog_…` key |
   | `EXPO_PUBLIC_REVENUECAT_WEB_KEY` | GitHub → repository **variable** `REVENUECAT_WEB_KEY` | Public `rcb_…` key; the deploy workflow passes it to `deploy/Dockerfile.web` |
   | `BILLING_MODE` | API `.env` | `beta` until step 9 |

   With `BILLING_MODE=live` in cloud the API needs both secrets or neither: neither means there is no store yet.

### 7. Builds

- Native purchases need a **development build** or a store build (`eas build --profile development`), not Expo Go:
  Expo Go has no StoreKit or Play Billing (the SDK falls back to a preview mode that cannot charge).
- `app.json` declares the Play billing permission; `react-native-purchases` needs no config plugin.
- Without a platform's key the app keeps the `beta` provider on that platform.

### 8. Test

Keep `BILLING_MODE=beta` in production meanwhile; test against a staging API with `BILLING_MODE=live` and
`BILLING_SANDBOX=on` (test purchases do not count otherwise).

- **iOS**: a Sandbox Apple Account (App Store Connect → Users and Access → Sandbox). Sign into it on the device under
  Settings → App Store → Sandbox Account, install the development build, buy. Sandbox renewals are accelerated
  (a year renews every hour) and stop after a few renewals, which also exercises expiration.
  Test cancel and refund from the sandbox account settings; billing issues with the sandbox "fail renewals" toggle.
- **Android**: add license testers (Play Console → Setup → License testing) and install from the internal testing
  track. Test cards can be set to "always approves", "always declines" (billing issue) or "slow".
- **Web**: RevenueCat Web Billing sandbox uses Stripe test mode: card `4242 4242 4242 4242`, any future date and CVC;
  `4000 0000 0000 0341` fails on renewal (billing issue); `4000 0000 0000 9995` declines.
- **Webhook**: RevenueCat → Webhooks → "Send test event" must return 200 (`outcome: test`).
- Check after each step: `GET /api/billing/me` for the account, the activity feed ("Sepia Family is on", "Your plan has
  ended"), and the household's seats.
- Locally without any account: `EXPO_PUBLIC_API_MOCK=1 EXPO_PUBLIC_MOCK_BILLING=live pnpm --filter @sepia/app web`
  (or `?billing=live` on the web) shows the purchase screens against a fake store.

### 9. Go live

1. All of the above works on staging; App Review has approved the build with the subscriptions attached.
2. Ship the app builds with the public keys.
3. Set `BILLING_MODE=live` in the production API `.env` and restart the API (`docker compose up -d api`).
4. From that moment free accounts keep the audit and need a plan for removal. Accounts that were onboarded during the
   beta are free accounts too; tell them first (the app has said "When paid plans start, we'll ask first").
   Their agents go on hold: requests keep their state and replies are still filed, but no reminder or confirmation
   link goes out until they have a plan. To give them time, grant each a dated promotional entitlement in
   RevenueCat before the switch.
   Household seats are not rewritten on the switch: they follow each owner's next entitlement change; coverage
   follows the owner's plan at once.
5. To roll back, set `BILLING_MODE=beta` again: everyone is paid again immediately, and no billing data is lost.

## Account deletion

Deleting an account deletes our cached entitlement, but **not the subscription**: Apple, Google and Stripe keep
charging until it is cancelled there, and Sepia cannot cancel a store subscription for anyone.

When the account has a subscription that is still renewing, `DELETE /api/account`:

- returns `subscription` in its answer (`store`, `managementUrl`, `message`) so the app can show it, and
- sends one last email to the login's address saying the subscription is not cancelled and where to cancel it.

The deletion itself is not held back by this. Before the delete screen, the app can read the same facts from
`GET /api/billing/me` (`willRenew`, `source`, `managementUrl`) and warn first.

Deletion cancels running work first: the profile is marked `deleting`, no turn or scan starts for it, a running one
stops at its next step, and the store refuses every write under its id. One limit: a browser run that is already
on a page (up to five minutes) cannot be recalled. Whatever it returns is not stored.

Not done: cancelling a web (Stripe) subscription through RevenueCat's API in the same step.
