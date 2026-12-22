# Billing

Paid plans on iOS, Android and the web, with **one entitlement per account** that the API enforces. Plans and
prices: [PRICING.md](PRICING.md) (source of truth in code: `packages/brand/src/plans.ts`).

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
on top of Stripe's (check RevenueCat's pricing page before launch); Stripe Checkout features such as its own coupon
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

- the job runner skips agent turns (ticks, opt-out turns) for profiles without removal; inbound mail still runs so
  unverified mail is set aside for the person;
- inside the agent, every removal tool (`send_letters`, `record_reply`, `fill_form`, `open_verification_link`,
  `people_search_opt_out`, `open_people_search_link`) refuses without a plan, and a turn sends no reminders or final
  notices (`packages/agent/src/tools.ts` `removalTool`, `runner.ts`);
- people-search does not wake the agent for opt-outs without a plan.

In `self` mode everything is always on (self-hosting is free). Tests: `apps/api/test/billing.test.ts`,
`apps/api/test/billing-state.test.ts`, `packages/agent/test/billing.test.ts`.

## How each event is handled

| What happens | RevenueCat sends | Sepia does |
|---|---|---|
| Purchase | `INITIAL_PURCHASE` | Plan on; agent woken; Family sets the household to 4 seats |
| Renewal | `RENEWAL` | New expiry; a pending downgrade takes effect |
| Cancel (turn off auto-renew) | `CANCELLATION` (`UNSUBSCRIBE`) | Stays on until it expires; "will not renew" shown |
| Turn auto-renew back on | `UNCANCELLATION` | Renewing again |
| Payment fails | `BILLING_ISSUE` (`grace_period_expiration_at_ms`) | Stays on through the store's grace period; the person is told where to fix it |
| Ends | `EXPIRATION` | Removal off; the audit continues. Nothing already sent is undone |
| Refund | `CANCELLATION` (`CUSTOMER_SUPPORT`) | Off at once; `REFUND_REVERSED` turns it back on |
| Upgrade Sepia → Family | `PRODUCT_CHANGE` | Family now: 4 seats, members covered |
| Downgrade, or monthly ↔ yearly | `PRODUCT_CHANGE`, then `RENEWAL` of the new product | Shown as pending; applied at the renewal (household back to 1 seat: nobody is removed, members just stop being covered) |
| Restore with another Sepia account | `TRANSFER` | Both accounts re-read from RevenueCat |
| Store paused (Google Play) | `SUBSCRIPTION_PAUSED` | On until the period ends |

Delivery is **idempotent** (event ids are recorded; a redelivery is acknowledged and skipped) and **ordered** (an event
older than the last one applied is skipped). Unknown users and RevenueCat anonymous ids are acknowledged and ignored.
The REST read always wins over the event reading.

A plan is changed in the store it was bought in: the app disables changing a plan bought in another store (it would
charge twice). Sandbox purchases count (App Review buys in the sandbox against production builds); they are flagged
`sandbox` in the cache and shown as test purchases.

## Setup (by hand, once)

You need: Apple Developer account with the Paid Apps agreement signed, Google Play Console with a payments profile,
a Stripe account, and a RevenueCat account. Product ids below are the ones the code expects
(`packages/contracts` `PRODUCTS`; the app also accepts `sepia:yearly`-style Play ids).

### 1. RevenueCat project

1. Create a project "Sepia Privacy".
2. Add three apps: **App Store** (bundle id `com.sepiaprivacy.app`), **Play Store** (package `com.sepiaprivacy.app`)
   and **Web Billing** (see step 4).
3. **Entitlements** (Product catalog → Entitlements): create exactly `sepia` and `family`.

### 2. App Store Connect

1. App → Subscriptions → create one **subscription group** "Sepia". Put **Family above Sepia** in the group's level
   order (level 1 = Family), so Sepia → Family is an upgrade (immediate) and Family → Sepia a downgrade (at renewal).
2. Create four auto-renewable subscriptions in that group:

   | Product id | Duration | Price (US) |
   |---|---|---|
   | `family_yearly` | 1 year | $149.00 |
   | `family_monthly` | 1 month | $15.00 |
   | `sepia_yearly` | 1 year | $69.00 |
   | `sepia_monthly` | 1 month | $8.00 |

   Same level for the yearly and monthly of one plan (a duration change then takes effect at renewal).
3. Turn on **Billing Grace Period** (App → Subscriptions → Billing Grace Period, 16 days) so a failed payment does not
   cut anyone off at once.
4. Create an **In-App Purchase key** (Users and Access → Integrations → In-App Purchase) and upload it to the
   RevenueCat App Store app, with the App Store Connect API key and the shared secret RevenueCat asks for.
5. Set the **App Store Server Notifications** (v2) production and sandbox URLs to the ones RevenueCat shows for the app.
6. Add the subscriptions' review screenshots and the review notes App Review needs (it buys in the sandbox).

### 3. Google Play Console

1. Monetize → Subscriptions: create two subscriptions, **`sepia`** and **`family`**, each with two auto-renewing
   **base plans**: **`yearly`** (P1Y) and **`monthly`** (P1M). RevenueCat names them `sepia:yearly`, `sepia:monthly`,
   `family:yearly`, `family:monthly`. Prices as above.
2. Turn on a **grace period** (and account hold) for each base plan.
3. Give RevenueCat access: a Google Cloud service account with the Play Console permissions RevenueCat lists, its
   JSON key uploaded to the RevenueCat Play Store app.
4. Real-time developer notifications: create the Pub/Sub topic RevenueCat shows and set it in Play Console.
5. Play needs an uploaded build that uses the Billing library before products can be bought: upload a development
   build (step 7) to the internal testing track first.

### 4. Stripe and RevenueCat Web Billing

1. In RevenueCat → Web Billing app: **connect your Stripe account** (RevenueCat charges through it).
2. Create four Web Billing products: `sepia_yearly`, `sepia_monthly`, `family_yearly`, `family_monthly`, prices as
   above, renewing yearly or monthly.
3. Set the customer portal / support email and the app name shown on the checkout and on receipts.
4. Plan changes on the web: check in RevenueCat's Web Billing docs whether product changes are enabled for your
   project. Until they are, a web subscriber changes plan from **Manage subscription** (cancel, then buy the new
   plan); the API's ordering and REST reconcile keep the overlap correct (the higher plan wins).

### 5. Products, entitlements and the offering

1. Import all twelve products (4 App Store, 4 Play, 4 Web) into RevenueCat.
2. Attach entitlements: every `sepia_*` product → **`sepia`**; every `family_*` product → **`family` and `sepia`**.
3. Create one offering, `default`, marked **current**, with four packages per platform. Use these **package
   identifiers** (custom packages), each pointing at the matching product on every store:
   `sepia_yearly`, `sepia_monthly`, `family_yearly`, `family_monthly`. The app maps packages to plans by these ids.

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

   With `BILLING_MODE=live` in cloud the API refuses to start without both secrets.

### 7. Builds

- Native purchases need a **development build** or a store build (`eas build --profile development`), not Expo Go:
  Expo Go has no StoreKit or Play Billing (the SDK falls back to a preview mode that cannot charge).
- `app.json` declares the Play billing permission; `react-native-purchases` needs no config plugin.
- Without a platform's key the app keeps the `beta` provider on that platform.

### 8. Test

Keep `BILLING_MODE=beta` in production meanwhile; test against a staging API with `BILLING_MODE=live`.

- **iOS**: a Sandbox Apple Account (App Store Connect → Users and Access → Sandbox). Sign into it on the device under
  Settings → App Store → Sandbox Account, install the development build, buy. Sandbox renewals are accelerated
  (a month renews every 5 minutes, a year every hour) and stop after a few renewals, which also exercises expiration.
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
   Household seats are not rewritten on the switch: they follow each owner's next entitlement change; coverage
   follows the owner's plan at once.
5. To roll back, set `BILLING_MODE=beta` again: everyone is paid again immediately, and no billing data is lost.

## Account deletion

Deleting an account deletes our cached entitlement, but **not the subscription**: Apple, Google and Stripe keep
charging until it is cancelled there. Tell people to cancel under Manage subscription before deleting their account
(and do it for them on the web through RevenueCat if they ask support).
