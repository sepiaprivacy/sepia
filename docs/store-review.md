# Store rules, one by one

Every rule of the App Store and Google Play that touches this app, how the app meets it, and where. Read against the live pages
on 2026-12-25: [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), Google Play's
[Developer Program Policies](https://play.google/developer-content-policy/) and the help pages linked below. Read them again
before each submission. What to do in which order is in [mobile-release.md](mobile-release.md); the texts for the forms are in
[apps/app/store](../apps/app/store/README.md).

**Do not submit yet** until every line marked **open** is closed.

## Open

| What | Why | Who |
|---|---|---|
| The privacy policy confirms equal protection | 5.1.1(i): the policy must "confirm that any third party with whom an app shares user data ... will provide the same or equal protection". Ours does not say it, because nobody has checked the contracts. It is one switch once it is true: `PROCESSORS_BOUND` ([mobile-release.md](mobile-release.md#6-listing-and-submission)) | owner, with counsel |
| Counsel reads the terms and the policy | Both say "A lawyer has not reviewed this text yet", and our terms are to be the app's license agreement (`apps/app/store/answers.md`). `COUNSEL_REVIEWED` | counsel |
| The pages are deployed | /support and /delete-account are 404 until the site is deployed from this branch | owner |
| Whose day a signature carries | The signed text and the letters write the date in UTC and say so. In the evening in the United States that is tomorrow's date | counsel |
| Plans can be bought in the app | An iPhone app may give access to a plan from the web or a code only if the same plan is for sale in the app (3.1.3(b)), and an app that says plans cannot be bought yet is not complete (2.1). So: products and RevenueCat first ([billing.md](billing.md)). `app.config.js` stops an App Store build that has no key to sell with | owner |
| Tracking is answered "no" | One sentence of Apple's definition can be read against us. See [the question about data brokers](#the-question-about-data-brokers) | owner, with App Review |
| Age laws for app stores in some US states | Texas, Utah and Louisiana have laws that give duties to developers too, and their status changed several times in 2026 ([Apple's notice](https://developer.apple.com/news/?id=8jzbigf4)). The app is rated 18+ and for adults only, and it does not read Apple's or Google's age signal | owner, with counsel |
| The signed text does not name AI companies | The app says it above the box and the box agrees to it. The stored authorization text itself (`apps/api/src/authorization.ts`) does not. Counsel should decide whether to put it there, with a new `AUTHORIZATION_VERSION` | counsel |
| Nobody has seen the Android app run | `.github/workflows/mobile.yml` builds it, looks into it and walks through it on an emulator, on every pull request that touches it. It has not had its first run yet, and no real phone has had the app. Pictures of the Android app come after that | first the pull request, then a real phone |

## App Store

| Rule | How the app meets it |
|---|---|
| 1.1.6 false information, 2.3.1 misleading | Every sentence is held to the code by `apps/site/test/honesty.test.ts` and `test/store.test.ts`. No promise that a company complies, "no record found" is never counted as a removal |
| 1.2 user-generated content | None is published. A household sees totals of each other, never content (`apps/api/src/tenancy.ts` `visibility`) |
| 1.5 contact | https://sepiaprivacy.com/support, and Help in the app (`apps/app/app/help.tsx`) |
| 1.6 security | Session in the keychain, this device only (`apps/app/src/lib/secure.ts`), and nothing of it in the system's cache: the API answers `no-store`; fields encrypted before they are stored (`apps/site/src/lib/security.ts` says which); https only (`app.config.js`) |
| 2.1(a) complete, demo account | [Reviewer access](mobile-release.md#reviewer-access): one demo account with a key (`apps/api/src/review.ts`). Crashes: the app was run on a simulator only; TestFlight on real phones comes before a submission |
| 2.1(b), 2.3.2 purchases | Both subscriptions must be attached to the version, with their review screenshot, and be buyable in the sandbox. The demo account's test purchases count by themselves (`apps/api/src/billing.ts` `counted`), and a plan bought behind its free one is shown beside it (`bought`). The pictures of what a plan gives say "With a plan" |
| 2.3.3, 2.3.9 screenshots | Taken of the running app, with a made-up person and made-up companies ([apps/app/store/screenshots](../apps/app/store/screenshots)) |
| 2.3.6 age rating | 18+, by our own choice over the questionnaire's 4+: the terms are for adults (`apple.json` `ageRatingOverrideV2`). Every content question is "none". Links to other companies open in the phone's browser after saying where they lead, so there is no unrestricted web access |
| 2.3.7 name, keywords | No price, no other product's name, no claim that cannot be checked. `test/store.test.ts` |
| 2.3.8 "For Kids" | Not used. A child's data is managed by the parent; children have no login |
| 2.3.10 other platforms | The iPhone listing names no other platform. Tested |
| 2.4.1 iPhone apps on an iPad | iPhone only for now ([why](../apps/app/store/README.md#pictures)). App Review may still open it on an iPad: it runs there in its own frame, looked at on an iPad Air 13-inch simulator |
| 2.5.1 public APIs, 2.5.4 background | Expo and React Native only. No background mode |
| 2.5.14 recording | None: no camera, microphone or session recording |
| 3.1.1 in-app purchase, codes | On the iPhone a plan is sold only through In-App Purchase. Access codes are "license keys" to Apple, so the iPhone app has no field for one and the API refuses one from it ([billing.md](billing.md#access-codes)) |
| 3.1.1(a) other ways to buy | None in the app. Our own pages open in it with `?app=1`, without the site's menu, footer and buttons (`apps/site/src/layouts/Base.astro`). Start in the United States only, as `answers.md` says |
| 3.1.2 subscriptions | Yearly, for continuing work. Price, period, what is included, how it renews and links to the terms and the privacy policy are on the buying screens and in the description |
| 3.1.3(b) other platforms | A plan bought on the web works in the app, because the same plan is for sale in it |
| 4.2 minimum functionality | Not a website in a frame: native screens, the share sheet, alerts, the keychain, links that open the app. 4.2.3: it needs no other app |
| 4.5.4 notifications | Optional, asked for after saying what they are, switched off in Settings, never marketing, and one fixed text that names nothing (`apps/api/src/push.ts` `PUSH_TEXT`) |
| 4.8 login services | Only our own emailed link. Google is not offered in the phone apps: the build stops if it is switched on (`apps/app/app.config.js`). Its way back would also carry the session in an address |
| 5.1.1(i) privacy policy | In the listing, on sign-up, and in Help. It names what is collected, who gets it, how long it is kept and how to withdraw consent |
| 5.1.1(ii), (iv) consent | Every form says under the field what a detail is for and who gets it (`packages/core/src/fields.ts`). The authorization can be withdrawn in Settings. No permission of the phone is needed, and refusing alerts changes nothing |
| 5.1.1(iii) minimum | Only a name and a place are required. The rest is optional and says what happens without it |
| 5.1.1(v) account deletion | Settings, Your data, Delete my account: deletes at once (`apps/app/app/delete-account.tsx`, `apps/api/src/account.ts`). Without the app: https://sepiaprivacy.com/delete-account |
| 5.1.1(v) use without a login | Everything the app does is about one person's own data, kept on their account. There is nothing to show without one |
| 5.1.1(viii) data not from the user | The app looks up only the person themselves, or somebody they confirm they may act for, with their explicit consent, to have it deleted. See [other people](#content-about-other-people) |
| 5.1.1(ix) by a legal entity | The developer account must be the company's, not a person's |
| 5.1.2(i) sharing, "including with third-party AI" | Said and agreed to on every page that signs, above the signature's box (`apps/app/src/lib/sharing.ts`), before anything is sent. The free audit uses no AI. The button that starts it says "Start the free audit", with the number of sites that get the name and place above it |
| 5.1.2(iii) profiles | None. Listings are compared with the person's own details, on our side, to ask "Is this you?" |
| 5.2.2 other sites | Sepia reads public pages and uses the companies' own request forms. It does not get past a human check or a wall (`docs/CONVENTIONS.md`, Rules) |
| 5.6 conduct, reviews | The app never asks for a rating |
| Privacy manifest, required-reason APIs | `apps/app/store/privacy.json` through `app.config.js`; the libraries' own reasons are repeated there and compared by `test/store.test.ts` ([Apple](https://developer.apple.com/documentation/bundleresources/privacy-manifest-files)) |
| Encryption export | `usesNonExemptEncryption: false` in `app.json`: the app uses https and the keychain, nothing of its own ([Apple](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations)) |

## Google Play

| Rule | How the app meets it |
|---|---|
| [User data](https://support.google.com/googleplay/android-developer/answer/9888076): disclosure and consent | The same words and the same box as on the iPhone. An affirmative tick, in the app, apart from the privacy policy |
| [Account deletion](https://support.google.com/googleplay/android-developer/answer/13327111) | In the app, and https://sepiaprivacy.com/delete-account, which needs no app: in a browser, or by email |
| [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469) | [apps/app/store/privacy.md](../apps/app/store/privacy.md) |
| Payments | Plans are sold through Google Play Billing. A free code is not a payment, so the Android app keeps the field |
| [App access](https://support.google.com/googleplay/android-developer/answer/9859455) | [app-access.txt](../apps/app/store/google/app-access.txt), with the demo account |
| Content rating (IARC), target audience | [answers.md](../apps/app/store/answers.md): nothing to rate, 18 and over, not for children |
| Ads, advertising id, health, financial features, government, news | No to all: [answers.md](../apps/app/store/answers.md) |
| Permissions | Seven, each with its reason in `apps/app/scripts/android-permissions.json`. `check-apk.mjs` stops a build that asks for another. None needs a declaration form |
| Deceptive behavior, legal claims | "Not a law firm" is in the listing. No claim to be from, or work for, a government body |
| [Target API level](https://developer.android.com/google/play/requirements/target-sdk) | New apps must target Android 16 (API 36) since 2026-08-31. Expo SDK 58 sets it, and `apps/app/scripts/check-apk.mjs` stops a build below it |
| Monitoring other people ("stalkerware") | A person can be added only by an adult who confirms the right to act for them; nothing is read from anybody's phone; a managed adult can be sent a link to see and stop it (`apps/api/src/shared-view.ts`) |

## Content about other people

Two things reviewers may stop at:

- **Namesakes.** A search for a name can return somebody else. The app shows a listing only to ask "Is this you?". "Not me" empties
  it at once, with its screenshot (`apps/api/src/people-search.ts` `answerListing`). One left alone is deleted
  ([retention.md](retention.md)).
- **Looking people up.** Sepia is no people search. One account may have only a few different names searched in a year, other names
  must belong to the same person, and a dependent needs a signed statement (`apps/api/src/identity.ts`).

## The question about data brokers

Apple: "Tracking also refers to sharing user or device data with data brokers"
([User privacy and data use](https://developer.apple.com/app-store/user-privacy-and-data-use/)). Sepia sends a person's name, place
and email addresses to data brokers, because that person signed a request to be deleted by them.

We answer **no tracking**. The rule is about data that is given to a broker to use, for advertising and profiles. A deletion request
is the opposite, it is made by the person under a law, and the letter allows no other use. An app of the same kind,
[Incogni](https://apps.apple.com/us/app/incogni-private-data-removal/id6747801342), lists no "Data Used to Track You".
[Another](https://apps.apple.com/us/app/id6503983126) does list identifiers there, so the reading is not settled.

What makes this safe: the review notes say it openly. Before the first submission, ask in a
[Meet with App Review](https://developer.apple.com/distribute/app-review/) appointment and keep the answer. If Apple reads it the
other way: `tracking` in `store/privacy.json`, the label, and the system's tracking question (`expo-tracking-transparency`) before
the authorization is signed. Removal must then still work for somebody who says no to that question (5.1.2(i)), so the wording has to be
agreed with Apple first. Do not change the answer without that.
