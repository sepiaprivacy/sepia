# Trying purchases without a store account

The real app on an iPhone simulator, buying from Apple's local StoreKit environment. No Apple, Google or RevenueCat
account, no signing identity, no money.

```sh
export DATABASE_URL=postgres://…@127.0.0.1:55432/postgres        # any Postgres on this computer
pnpm --filter @sepia/api local-stack --port 8797 --store          # the API, and a stand-in for RevenueCat on 8799
apps/app/scripts/ios-store-test.sh --people SEPIA-… --shots /tmp/store-shots    # build the app for it, run every purchase test. The code: local-stack prints it
apps/app/scripts/ios-store-test.sh --skip-build --only testAskToBuyWaits
apps/app/scripts/ios-store-test.sh --delete                       # remove the simulator and the build output
```

It needs what `ios-sim.sh` needs, Mailpit, and the Ruby gem `xcodeproj`. After a run the app stays on the simulator, and
the plans stay for sale in it: open Your plan and press the buttons yourself. (A run with `--today` leaves none for sale.)

| File | What it is |
|---|---|
| `Sepia.storekit` | The five yearly products as App Store Connect will have them, one for each number of people: one group, more people above fewer, $69 to $229 (proposed), Family Sharing off, no offers. `test/store-kit.test.ts` compares it with the code |
| `PurchaseTests.swift` | Drives the app: signs up, presses the buttons, answers Apple's payment sheet |
| `../scripts/ios-store-test.sh` | Builds and runs it. Each test gets a new install |
| `apps/api/scripts/revenuecat-stand-in.ts` | Answers what the app's SDK and the API ask RevenueCat, reads what StoreKit signed, sends the webhooks RevenueCat documents. `POST /apple` with `refund`, `cancel`, `payment-fails` or `expire` says what Apple would tell RevenueCat's server |

**Only for debugging.** The app talks to the stand-in when `EXPO_PUBLIC_REVENUECAT_PROXY` was set as it was built. Only an
address on this computer is taken (`src/lib/config.ts`), and `app.config.js` refuses a `preview` or `production` build that has
it.

In Xcode itself: `expo prebuild`, open `ios/Sepia.xcworkspace`, Product → Scheme → Edit Scheme → Run → Options → StoreKit
Configuration → `storekit/Sepia.storekit`. Debug → StoreKit → Manage Transactions then refunds, approves and expires.

## What this proves, and what it cannot

Everything above ran on an iPhone 17 simulator, iOS 26.3, on 2026-12-25. `--today CODE`, against a local-stack without
`--store`, shows the state before there is a store.

It proves our side: the products are found by their ids, the page shows the store's price, the payment sheet opens, the SDK
posts the purchase for the right account, and the app says what the API decides, in every way a purchase can go.

Only real accounts can prove:

- that App Store Connect, Google Play Console and RevenueCat are set up as [docs/billing.md](../../../docs/billing.md#the-way-to-live)
  says (`pnpm --filter @sepia/api store-check` reads most of it);
- that RevenueCat behaves as its documentation says. The stand-in was written from that documentation and from what the SDK
  sends;
- anything on Google Play. There is no local store for Android;
- that an Ask to Buy approved by a parent, a renewal and a refund arrive from Apple's server as here;
- Apple's and Google's review.
