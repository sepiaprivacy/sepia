# From here to both stores

The exact path, who does each step, what the accounts cost and how long it takes. Sources were read on 2026-12-25. What the stores demand of
the app is in [store-review.md](store-review.md); how builds are set up is in [apps/app/README.md](../apps/app/README.md) "Store
builds"; products and RevenueCat are in [billing.md](billing.md).

**Who.** "Owner" is the person who can sign for the company: accounts, contracts, bank, tax and passwords cannot be done by anybody
else. "Operator" is whoever runs the commands.

## What the accounts cost

| What | Cost | Source |
|---|---|---|
| D-U-N-S number | free | [Apple](https://developer.apple.com/help/account/membership/D-U-N-S/), [Google](https://support.google.com/googleplay/android-developer/answer/13628312) |
| Apple Developer Program | $99 a year | [Apple](https://developer.apple.com/help/account/membership/program-enrollment/) |
| Google Play developer account | $25 once | [Google](https://support.google.com/googleplay/android-developer/answer/6112435) |
| Expo (EAS) | $0: 15 iPhone and 15 Android builds, 45 minutes each. Starter is $19 a month | [Expo](https://expo.dev/pricing) |

## Timeline

| Wait | How long |
|---|---|
| D-U-N-S number | Apple says up to 5 business days, and 2 more until Apple sees it. Google says up to 30 days |
| Apple organization account | Apple gives no time. It may call, and may ask for notarized papers |
| Google organization account | Several checks, each by a code or a document. The bank check takes up to 5 days |
| Google's 14-day closed test with 12 testers | Only for **personal** accounts made after 2023-11-13 ([Google](https://support.google.com/googleplay/android-developer/answer/14151465)). That page speaks of personal accounts alone. An organization account is the reason we do not plan for it; check the Console's dashboard once the account exists |
| App Review | Half within 24 hours, 90% within 48 ([Apple](https://developer.apple.com/distribute/app-review/)) |
| Google's review | Up to 7 days, longer in exceptional cases ([Google](https://support.google.com/googleplay/android-developer/answer/9859751)) |

Counting from the day the company exists: about three to six weeks. The accounts take most of it, so start them first.

## 1. The company (owner)

1. The company is registered, and has its EIN. Both stores check the legal name and address letter by letter against Dun & Bradstreet.
2. Look the company up, and ask for a D-U-N-S number, on [Apple's page](https://developer.apple.com/enroll/duns-lookup/). It is free: do
   not pay a service for it. Use the address the company is registered with.
3. A phone number and an email address at the company's own domain. Google shows an organization's legal name, D-U-N-S number, address,
   developer email and phone to everybody, so choose ones that may be public.

## 2. The accounts (owner)

1. **Apple Developer Program**, as an *organization*: an Apple Account with two-factor sign-in, the legal name, the D-U-N-S number, the
   website, a work email at its domain. Not as an individual: the app handles sensitive details, which guideline 5.1.1(ix) wants from a legal
   entity, and an individual's own name would be shown as the seller.
2. App Store Connect → Business: accept the **Paid Apps** agreement, bank and tax. Without it nothing can be sold or tested. Then
   the [Small Business Program](https://developer.apple.com/app-store/small-business-program/).
3. **Google Play Console**, as an *organization*, same legal name and address. Then a payments profile with bank and tax.
4. **Expo**: one organization account. **RevenueCat**: one project with both apps ([billing.md](billing.md)).
5. Two-factor sign-in on all of them, and a second person or a sealed recovery code: whoever loses the Apple account loses the app.

## 3. The apps in the stores (owner clicks, operator prepares)

1. App Store Connect → Apps → New: name `Sepia Privacy: Data Removal`, bundle id `com.sepiaprivacy.app`, SKU `sepia-ios`. The name is
   first come, first served, so do this as soon as the account is open.
2. Play Console → Create app: the same name, app, free. The package name is fixed by the first upload.
3. Fill in the forms from [apps/app/store](../apps/app/store/README.md): privacy, age, content, listing.
4. Products, offerings and keys: [billing.md](billing.md).

## 4. Signing and builds (operator, with the owner's sign-in)

EAS makes the certificates and keys and keeps them. Nobody makes them by hand, and none is ever on a computer of ours or in the repo.

```sh
cd apps/app
npx eas-cli@latest login                                   # the owner's Expo account
npx eas-cli@latest init                                    # prints the project id
npx eas-cli@latest env:create --name EAS_PROJECT_ID --value <id> --environment production --visibility plaintext   # and preview, development
npx eas-cli@latest build --profile preview --platform ios  # asks once for the Apple sign-in, then makes certificate and profile
npx eas-cli@latest build --profile production --platform all
```

- Apple wants a build made with Xcode 26 ([Apple](https://developer.apple.com/news/upcoming-requirements/)); Expo SDK 58 wants 26.4. EAS picks an image that has it. A build
  from `ios-sim.sh` is never uploaded.
- **Put these on the server before anybody installs a build.** `APPLE_TEAM_ID` (Membership details), and `ANDROID_CERT_SHA256`: the
  *app signing key* from Play Console → App integrity, not the upload key. Phones read them when the app is installed
  ([deploy.md](deploy.md) "The phone apps"). Without Apple's file nobody can sign in to the iPhone
  app: the emailed link opens a browser, and that page cannot hand it over (apps/app/README.md "Auth"). Then check, from outside:
  `curl -s https://app.sepiaprivacy.com/.well-known/apple-app-site-association` and `…/assetlinks.json`.
- Alerts: EAS makes Apple's push key. Android needs a Firebase project: its settings file in EAS as `GOOGLE_SERVICES_JSON` and its key uploaded with
  `eas credentials` ([apps/app/README.md](../apps/app/README.md) "Store builds"). Without them the Android app offers no alerts.
- Purchases: the two public RevenueCat keys go into the same EAS environments ([billing.md](billing.md#the-way-to-live), step 6). A build without one sells nothing,
  so an iPhone build for the App Store stops without its key.
- Before any Android build for people: `.github/workflows/mobile.yml` is green. It builds the release app and walks through it on an emulator, with no account.

## 5. Test on real phones

**TestFlight.** `npx eas-cli@latest submit --profile production --platform ios`, then App Store Connect → TestFlight.

- *Internal* testers (people in our App Store Connect account, up to 100) get a build once Apple has processed it, with no review.
- *External* testers (up to 10,000, by email or link) need the first build approved by App Review, with the demo account
  ([Apple](https://developer.apple.com/testflight/)).
- A build works for 90 days ([TestFlight](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview)). Purchases in it are test purchases.

**Google.** Once: a Google service account whose key EAS keeps ([Expo](https://docs.expo.dev/submit/android/)). Then `npx eas-cli@latest submit --profile
production --platform android` puts a draft on the *internal testing* track (`eas.json`): up to 100 people, minutes after it is released, usually with no
review ([Google](https://support.google.com/googleplay/android-developer/answer/9845334)).

Before a submission, on at least one real iPhone and one real Android phone:

- [ ] Sign up with an address of your own; the emailed link opens the app by itself
- [ ] The audit runs and shows results; a listing's screenshot opens
- [ ] Setup to the end, with a test plan; the first letter is right; one letter really arrives where it should on staging
- [ ] Buy, restore and cancel in the sandbox
- [ ] An alert arrives with the app closed, says nothing private, and opens the right page
- [ ] Export; delete the account; sign in again as new
- [ ] The demo account with its key, on a phone that never saw the app
- [ ] Airplane mode at start and in use; large text; VoiceOver or TalkBack through sign-in and one card
- [ ] Apple's mail after the upload names no missing purpose text. `expo-file-system` and `expo-secure-store` contain code for photos and Face ID
      that we never call. If Apple asks (ITMS-90683), add the text with `ios.infoPlist` in `app.json` and say what is true

## Reviewer access

Reviewers cannot open the emailed link. They get a demo account that opens with a key: `apps/api/src/review.ts`.

It holds a made-up person, her made-up child, and six weeks of made-up letters to companies that do not exist. It never sends a letter, a form
or an opt-out, never runs the agent or a search, never pays a model, and can reach no other account. A request that would is refused with a
message. Tests: `apps/api/test/review.test.ts`.

**Switch it on** (operator), before a submission and before the external TestFlight review:

```sh
pnpm --filter @sepia/api review key        # prints a new key. Put it in the server's .env and in the store forms; it is not kept anywhere else
# in the server's .env:  REVIEW_EMAIL=<an address at our domain that no account uses>   REVIEW_KEY=<the key>
# restart the API, then try it yourself: the app, "Sign in", the address, "Email me a sign-in link", the key
pnpm --filter @sepia/api review status     # on or off, and how many are signed in
```

- Each attempt is in the log (`review sign-in`, `review sign-in refused`), without the key. Ten wrong tries an hour per network; the right key is
  never counted or refused, because a store's reviewers and test devices can share one address.
- The account is made new when nobody is signed in to it, and at the latest after a week.
- **Leave it on while a version is in review or on sale.** Google signs in again at later checks, and a login that stopped working is a reason to
  be removed. It is safe to leave on: it opens nothing but itself.
- **Switch it off** (or change the key) at once if the key gets out: empty both, or set a new key, and restart. Every session ends and the account
  is deleted at that start. Then put the new key into both store forms.

## 6. Listing and submission

```sh
for p in / /support /delete-account /privacy /terms ; do curl -so /dev/null -w "%{http_code} $p\n" "https://sepiaprivacy.com$p"; done    # 200 five times, or stop
node apps/app/scripts/store-privacy.mjs                    # the privacy answers, if privacy.json changed
apps/app/store/screenshots/shots.sh                        # the pictures, from the running app
cd apps/app
export PUBLIC_LEGAL_ENTITY=… STORE_CONTACT_FIRST_NAME=… STORE_CONTACT_LAST_NAME=… STORE_CONTACT_PHONE=+1… STORE_CONTACT_EMAIL=… REVIEW_EMAIL=… REVIEW_KEY=… TRACKING_ANSWER_DATE=2027-…
npx eas-cli@latest metadata:push --profile production      # texts, age rating, review notes, demo account. Not pictures, not privacy
```

The stores open those five addresses: a page that is not there is a refusal (2.1(a)). They come from this repo, so **deploy the site and the API
first**. `metadata:push` stops while one of these is open, and names it:

| Set | Where | When it is true |
|---|---|---|
| `COUNSEL_REVIEWED` | `packages/brand/src/legal.ts` | A lawyer has read the terms, the privacy policy, the letters and the law table |
| `PROCESSORS_BOUND`, `MODEL_PROVIDERS` | the same file | The contracts with OpenRouter, Postmark, Amazon, RevenueCat and Expo were read, each binds them to protect the data as our policy does, and `OPENROUTER_PROVIDERS` on the server names the model providers |
| `PHONE_APPS = 'review'` | `packages/brand/src/plans.ts` | On the day of the first submission, then `'out'` once the apps are in the stores. Until then the site says that there are none |
| `TRACKING_ANSWER_DATE` | the shell | App Review answered [the question about data brokers](store-review.md#the-question-about-data-brokers). Do not submit without it |

1. App Store: pick the build, attach both subscriptions to the version, upload the pictures, answer App Privacy, **Submit for Review**
   (owner). Release is set to "manually", so approval alone puts nothing on sale.
2. Google: copy the texts from `store/google/en-US`, the pictures, the forms; promote the tested build from internal testing to
   Production; **Send for review** (owner). Switch *managed publishing* on, so that approval does not publish by itself.
3. Rejected? Read the rule named, answer in the store's own message thread with facts and file names from [store-review.md](store-review.md), or fix
   and send a new build. Do not send the same build again without an answer.
4. Approved in both: release on a weekday morning. Then set `APP_STORE_URL` and `PLAY_STORE_URL` on the server.

## 7. Releases after the first

| | App Store | Google Play |
|---|---|---|
| In steps | [Phased release](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases/): 1, 2, 5, 10, 20, 50, 100% over 7 days, for automatic updates. Anybody can still update by hand | [Staged rollout](https://support.google.com/googleplay/android-developer/answer/6346149): start at 5%, raise it by hand |
| The first version | goes to everybody | goes to everybody: "Staged rollouts can only be used for app updates" |
| Stop it | *Pause Phased Release*, 30 days in all | *Halt rollout* |
| Who has it already | keeps it | keeps it |

Neither store can take a version back from a phone. **The way out is always forward: a new version.**

**Each release:** raise `version` in `app.json`, write what is new in `store/apple.json` and `store/google/en-US/changelogs/default.txt`, build, test on both phones, submit.
Look at crashes (Xcode Organizer, Play Console → Android vitals; the app has no crash library of its own), at `ops status` and at mail to
support on each day of the rollout, before the next step.

## 8. Ship a fix

1. **Is it the server?** Most faults are, and an API fix reaches everybody at once. The apps keep old versions for months, so an API
   change must keep working for them.
2. **Stop the spread:** pause the phased release, halt the rollout.
3. Fix, with a test. Raise the last number of `version`. Build, and try it on the phone that failed.
4. Submit. App Store: [ask for an expedited review](https://developer.apple.com/distribute/app-review/) for a critical bug, with the steps to reproduce it. Google has none.
5. Release to everybody, not in steps, when the old version is the danger.
6. An old version that does harm: raise `APP_MIN_VERSION_IOS` or `APP_MIN_VERSION_ANDROID` on the server **after** the fix is in the store. The
   app then shows "Update the app to go on." and nothing else.
7. Letters must stop right now, whatever the app does: `pnpm --filter @sepia/api ops hold-letters on` ([deploy.md](deploy.md)).

There is no way to change the app's code without a store release: `expo-updates` is not in the app. That is a choice for the first releases. It is one more
service that could change what runs on a customer's phone.

**Take the app off sale:** App Store Connect → Pricing and Availability → remove from sale; Play Console → Advanced settings → Unpublish. People who have it keep it.
Subscriptions go on until they are canceled, so refund or keep serving them.
