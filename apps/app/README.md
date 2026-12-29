# @sepia/app

The customer app for Sepia: iOS, Android and web from one Expo (expo-router) codebase. Customers sign up,
onboard, approve their first letters and watch their agent work. It talks to the API only through the types in
`@sepia/contracts`, and renders letter previews with `@sepia/core`'s `letter()`.

Expo SDK 58 (React Native 0.88, React 19.3), expo-router, Reanimated 4, react-native-svg, TanStack Query,
Better Auth (`better-auth/react` + `@better-auth/expo`).

## Run it

From the repo root, after `pnpm install`:

```sh
# Whole app on fixtures, no backend (cloud mode: magic-link sign-in is simulated)
EXPO_PUBLIC_API_MOCK=1 pnpm --filter @sepia/app web        # http://localhost:8081
# Jump straight to an established dashboard with a household (you, Sam with totals only, Maya a dependent child)
# (or open http://localhost:8081/?demo=dashboard on web)
EXPO_PUBLIC_API_MOCK=1 EXPO_PUBLIC_MOCK_START=dashboard pnpm --filter @sepia/app web
# Try accepting an invite: http://localhost:8081/invite?token=demo-invite-7Kq2xP9mW4rT
# The waitlist on /register (sign-ups closed): http://localhost:8081/register?waitlist=on (or EXPO_PUBLIC_WAITLIST=true)
# Self-hosted mode: no sign-in, no authorization step
EXPO_PUBLIC_API_MOCK=1 EXPO_PUBLIC_MODE=self pnpm --filter @sepia/app web

# Against the real API (apps/api on :8787)
EXPO_PUBLIC_API_URL=http://localhost:8787 EXPO_PUBLIC_MODE=cloud pnpm --filter @sepia/app web

# Static web build -> apps/app/dist
pnpm --filter @sepia/app export:web
pnpm --filter @sepia/app exec tsc --noEmit
```

### The iPhone app on a simulator

The app has native modules (purchases, the keychain, alerts), so Expo Go cannot run it. One command builds the real app
and starts it. It needs Xcode with a simulator runtime and CocoaPods, and no Apple account or signing identity:

```sh
apps/app/scripts/ios-sim.sh                                  # as shipped: Release, JS inside, no dev server
apps/app/scripts/ios-sim.sh --debug --metro 8094             # development build, then Metro in this terminal
apps/app/scripts/ios-sim.sh --mock                           # no API: the fixtures
apps/app/scripts/ios-sim.sh --name sepia-me --api http://localhost:8797   # your own simulator, another API
apps/app/scripts/ios-sim.sh --clean                          # after changing app.json or a native module
apps/app/scripts/ios-sim.sh --name sepia-me --delete         # remove that simulator and the build output
```

The first build takes about three minutes and 5 GB, later ones half a minute. `ios/` and `android/` are generated from
`app.json` (`expo prebuild`) and never committed: change `app.json`, `app.config.js` or a config plugin, never the
generated project.

Expo SDK 58 asks for [Xcode 26.4 or newer](https://docs.expo.dev/versions/v58.0.0/). With 26.2 or 26.3 the script rewrites
one line of `expo-modules-jsi` in `node_modules`, says so, and the result is for this simulator only.

### The Android app on an emulator

`.github/workflows/mobile.yml` does this on every pull request that touches the app, on GitHub's runners: it builds the
release APK, looks into it, and lets a made-up person use it on an Android 16 emulator, against the API of the same
checkout. Its artifact has a screenshot of every step. To do the same on a computer with Java 17 and an Android SDK:

```sh
apps/app/scripts/android-apk.sh --abi arm64-v8a --out /tmp/apk --check    # release build, signed with a throwaway key
adb install /tmp/apk/sepia.apk && adb reverse tcp:8797 tcp:8797           # "localhost" on the phone is this computer
node apps/app/scripts/android-flow.mjs --code SEPIA-… --shots /tmp/shots  # the code local-stack printed (below)
```

- **What the app may do** is in `scripts/android-permissions.json`, each permission with its reason. Everything else that
  libraries ask for is blocked in `app.json` (`blockedPermissions`). `scripts/check-apk.mjs` compares the built app with the
  list, so an update that adds one stops the pull request. It also stops at a target or billing version Google Play no
  longer takes: look at its `PLAY` line each summer, when Google raises them.
- **`plugins/android.js`** sets what `app.json` has no setting for: no copy of the app's data in a backup or on the next phone,
  no unencrypted call (except to an API on this computer, which a store build refuses), no contact with Firebase before alerts
  are turned on, and our accent for the text cursor.
- **Versions:** Android 7 (API 24) and newer. Target API 36 and Play Billing 9 come with Expo SDK 58 and `react-native-purchases`.

### A throwaway API

For a simulator or an emulator: the real API with its own database, email in Mailpit (`http://localhost:8025`) and a stand-in
for the browser service, so that nothing reaches a broker, a people-search site or a model:

```sh
export DATABASE_URL=postgres://…@127.0.0.1:55432/postgres    # any Postgres on this computer
pnpm --filter @sepia/api local-stack --port 8797             # prints an access code; keeps its data between runs
pnpm --filter @sepia/api local-stack --port 8797 --set APP_MIN_VERSION_IOS=9.0.0    # try one more setting
pnpm --filter @sepia/api local-stack --port 8797 --drop      # remove its database and files
```

Buying a plan on it, without any store account: [storekit/README.md](storekit/README.md).

Useful with a running simulator (`xcrun simctl list devices booted` names it):

```sh
xcrun simctl openurl booted "sepiaprivacy:///auth/open?token=…&ask=…"   # everything after the ? of the emailed link: what tapping it does
xcrun simctl ui booted appearance dark
xcrun simctl push booted com.sepiaprivacy.app alert.json          # {"aps":{"alert":{…}},"body":{"ref":"req-…"}}
```

Put the variables in `apps/app/.env` instead if you prefer (see `.env.example`). Expo inlines `EXPO_PUBLIC_*` at
bundle time, so restart the bundler after changing them. On a phone, `localhost` is the phone: use your machine's
LAN IP in `EXPO_PUBLIC_API_URL`.

The web build is a single-page app (`web.output: "single"`): the host must rewrite unknown paths to `/index.html`
(magic links land on `/auth/callback`, and people reload `/requests`). `npx expo serve` does not do this; Vercel,
Netlify, Cloudflare Pages or an S3/CloudFront error-document rule do.

## Mock vs live

`src/api/index.ts` exports one `api` object that implements every route in `ROUTES`:

- **Live** (`src/api/http.ts`): `fetch(${EXPO_PUBLIC_API_URL}/api/...)`, JSON, `credentials: 'include'` on web; on
  iOS/Android the Better Auth cookie from SecureStore is sent as a `cookie` header.
- **Mock** (`src/api/mock.ts`, `EXPO_PUBLIC_API_MOCK=1`): in-memory, persisted to local storage, with realistic
  latency. Fixtures use real broker names and registry stats (`src/data/brokerFacts.ts`, generated from
  `packages/broker-data` by `pnpm --filter @sepia/app gen:brokers`), and real letters from `core.letter()`.
  Emails "confirm" themselves a few seconds after you add them; the mailbox appears ~1.5 s after signing; resolving
  a task updates the dashboard. Settings has "Reset demo data".
  `EXPO_PUBLIC_MOCK_CASE=middle` (web: `/people-search?demo=dashboard&case=middle`) shows the people-search page at one moment of a case
  (`src/api/mock-case.ts`): `start`, `question`, `middle`, `none`, `gone`, `closed`, or `off` for no investigator. Links at its foot switch between them.
  `EXPO_PUBLIC_MOCK_SCENE=busy` (web: `?demo=dashboard&scene=busy`) opens a made-up account in one state of the app (`src/api/mock-scenes.ts`): `searching`, `unsigned`,
  `first_week`, `busy`, `ask_first`, `quiet`, `nothing_found`, `came_back`, `forms_down`, `letters_held`, `email_bounced`, `paused`, `withdrawn`, `free_audit`, `family`, `stopped`. The files in
  `src/api/scenes` are real answers of the API; `pnpm --filter @sepia/api app-scenes` writes them. A build for people leaves them out.

## Auth

Cloud mode only. `src/auth/client.ts` creates the Better Auth client at `${EXPO_PUBLIC_API_URL}/api/auth` with the
`magicLinkClient()` and `expoClient({ scheme: 'sepiaprivacy', storage: SecureStore })` plugins.

- **Web:** `signIn.magicLink({ email, callbackURL: <origin>/auth/callback })`; the link verifies on the API, which
  sets its cookie and redirects back. The API must allow the app's origin (CORS with credentials, `trustedOrigins`)
  and use `SameSite=None; Secure` cookies if the app and API are on different sites.
- **iOS/Android:** the app asks with its own scheme as `callbackURL`, so the API puts a page of the web app into the email:
  `https://<app host>/auth/open?token=…` (`signInLink` in `apps/api/src/auth.ts`).
  - The installed app opens that address by itself once the domain names it (docs/deploy.md "The phone apps"), exchanges
    the one-time token for a session and keeps the cookie in the keychain. A session is never part of an address.
  - The token never goes into a `sepiaprivacy:` address on a web page: any app can claim that scheme, and the token is worth the
    account. A browser on Android offers "Open the app" with an `intent:` address that names our package. A browser on an iPhone has no such way:
    there the page says to tap the link in the email, and offers to sign in in the browser, as on a computer. So the iPhone app needs
    `APPLE_TEAM_ID` on the server before anybody can sign in to it. Nothing is used up until somebody presses a button.
  - The app puts a random value into its request (`ask`), keeps it in the keychain, and finds it in the link. Only that link signs in by
    itself, for 15 minutes. Any other asks first, also right after a request: it may be somebody else's (`src/auth/memory.ts`).
- **What stays on a phone:** the session and a few small settings in the keychain, for this device only. What the API answers is not
  kept: iOS would write it to a plain file with the session cookie, so every answer says `no-store` (`apps/api/src/app.ts`), and screenshots are
  shown from memory (`src/components/ApiImage.tsx`). A new install
  starts empty, also on iOS, which keeps an app's keychain when the app is deleted (`src/lib/secure.ts`).
- **Google:** on the web only. "Continue with Google" (`signIn.social`) shows when `EXPO_PUBLIC_AUTH_GOOGLE=1` (always in mock mode), and a store
  build with it is refused: Better Auth's way back to an app has the session in the address;
  the API has no route that lists configured providers.
- **Store reviewers:** the address in the API's `REVIEW_EMAIL` asks for a key instead of sending a link (`src/auth/ReviewKey.tsx`,
  `apps/api/src/review.ts`). Nobody else ever sees that page.
- **Self mode:** no sign-in at all; every request is the one local user. No families UI.

**Registration comes first.** In cloud/dev, every app route is behind `useAuthGate()` (`src/auth/guard.tsx`): signed-out
visitors go to `/register`, or `/sign-in` if this device has signed in before or they opened a page of the app itself (a button in
an email, a bookmark); after signing in they are on that page (`signInAt`). Routes:

- `/register?intent=audit|protect|people`: "Create your account" (magic link, Google), copy tailored by `intent`; the
  intent also preselects the plan in onboarding, and `&people=3` for how many. `family`, from older links, reads as `people`. The marketing site links here.
- `/sign-in` — returning customers. Both take `?next=<in-app path>` to continue after the link.
- `/invite?token=…` — from an invite email. Signed out: register or sign in, then return here (the path rides on the
  magic link's `callbackURL` as `?next=` and is also kept on the device). Signed in: an explicit "Accept and join"
  (it explains that the household sees totals only), then `/people`.
- `/auth/callback` — where links land; continues to `?next=` or the gate.

## People on a plan, and profiles

- **Active profile** (`src/api/profile.ts`, `src/profile/ProfileProvider.tsx`): null = your own profile, else a
  dependent's `profileId`. `src/api/http.ts` adds `X-Sepia-Profile` to every customer call when set, and never to
  household routes; `resourceHeaders()` gives the same headers to `ApiImage` for form-run screenshots (web fetches a
  blob, native passes `headers`). Persisted per device; cleared on sign-out; reset to you if the household no longer
  lists that profile as `canManage`. Switching cancels in-flight profile queries and resets them.
- **`/people`** (`/family` leads there): create a household; members with role/kind/status badges, your and your dependents' progress, other
  adults' totals only; "Open"/"Set up" a dependent (switches profile); invite an adult (member/admin) and revoke
  pending invites; add a dependent (legal name, child / adult I care for, legal attestation); remove; leave. Who has no place
  on a plan for fewer people is marked (`covered: false`). When every place is taken the page leads to the plan. Actions
  follow `role` and `canManage`; the owner sees why they can't leave while others remain (`owner_cannot_leave`).
- **Whose page**: their names stand in a row over the sentence of Home, Reports, Your information and What's new (`src/profile/People.tsx`). Home also
  has "Everyone". Settings has a People section.
- **Dependent onboarding**: the same flow with their copy ("What's Maya's full legal name?"), without notifications
  and plan; the guardian signs the authorization on their behalf with the guardian's own saved legal name. A child
  needs no email address.
- **Removed dependents** stay listed for the owner and admins with "Restore" and "Delete permanently" until they are
  deleted (automatically after 30 days). **An adult you manage** can be sent a private link (`/shared`).
- API errors carry `{ error: code, message }`; `ApiError` maps each code to friendly copy (`src/api/types.ts`).

## Screens

Onboarding (`src/onboarding`, one route, after registration; 11 screens in cloud mode, 9 in self mode, 9 for a
dependent), in phases shown in the bar. Progress is saved on the device per account and per profile, cleared
on sign-out, and trusted only as far as the server agrees with it (`reconcile` in `state.ts`):

1. **Welcome**
2. **Full legal name** (used in letters; prefilled for a dependent)
3. **Where you live** (jurisdiction from `core.LAWS`, optional city). Continuing saves the profile
   (`POST /api/onboarding/profile`) and starts the free audit (`POST /api/people-search/scan`)
4. **Your audit**: the real people-search results as they arrive. "Keep the free audit for now" leaves setup for
   the dashboard here; the rest of the flow sets up removal
5. **What your agent does**: letters, replies, forms, follow-up
6. **Plan** (hosted only, never for a dependent): from `@sepia/brand` through `src/billing`. With plans enforced,
   choosing the free audit ends setup here. Somebody whose plan is on already, their own or the household's they joined, is told so and chooses nothing
7. **Emails in your letters**: every address is a choice, the sign-in email too (one tap, no link); others get a
   confirmation link; any can be removed; none is required (`src/profile/EmailList.tsx`, also used in Settings)
8. **Details** (optional): what tells you apart from people with your name
9. **Authorization** (cloud): the text from `GET /api/authorization`; signing sends back the hash of what was shown
10. **The first letter**: says that the mailbox is being made until it is there (with a way back if a step before it is open), then shows the
    real letter from `GET /api/onboarding/letter-preview`, how many go today and after that, who gets one and which emails they list.
    `Send them` is the approval (`POST /api/onboarding/approve`): nothing goes out before it
11. **We email you when there is news.** The recommended pace, said in a sentence, and a way to choose another (`src/updates/Choices.tsx`, also used in
    Settings); on a phone, alerts (their text is fixed and names nothing). In self mode nothing is emailed, and it says so. Not for a dependent. Then
    Home, with the work under way. These two steps are drawn as the app itself (`src/onboarding/Last.tsx`), not in the frame of the steps before

**The signed-in app** stands on two materials: paper is what we tell you, ink is where the proof lies. `Screen` (`src/components/Screen.tsx`)
draws both: side by side on a wide screen, one page on a phone, where a proof opens under its row. Give it a sentence (`title`), and either
`ink` or `proof(id)` with rows made of `Statement` (`src/frame`). The sheets for a letter, a page of a site and a form are in
`src/frame/sheets.tsx`. The look: Geist in the sizes of `theme/tokens.ts`, sentence case everywhere, Geist Mono for letters and web addresses
only, no rules between rows, no boxes on paper, no dots or counters. A row that opens something ends in `›`, and no other does; words inside a
sentence that can be pressed are underlined. Ink is there only with a proof on it: Reports and Settings are paper alone, one column in the middle. A line on paper is something that can be filled in. Sepia is for the
caret after a running step, the line through a gone name, the line under a site just found, and the focus ring.

Four places, along the bottom on a phone and in a line at the top on a wide screen, with **What's new** at the top right of each:

- **Home** (`src/home`, words in `src/lib/home.ts`): where you are listed, the sites by name, at most one thing to do, and what runs now.
  The sentence is the standing answer and never the news. It counts pages as the emails do; "gone" means that we opened the page again.
  Somebody who looks after others also has a page for everyone (`src/lib/everyone.ts`).
- **Reports**: each search (`/search/[id]`), each page we work on (`/removal/[listingId]`), each company (`/request/[ref]`), findable,
  each with its dated steps, the proof of each step and a file to keep; the 90 days and the year (`/report/[kind]`); every mail (`/mailbox`)
- **Information** (`src/profile/Entry.tsx`): each thing given or missing, grouped by who gets to see it. Opened, it says who has had it, and is changed or
  removed there; the switch for search engines; what was
  signed, what is kept, the download, the deletion
- **Settings**: at work or paused, how often we write, alerts, people, plan, devices, light or dark

`/whats-new` is the only list of news: dated, with its proof, new until it has been on screen for two seconds. `/help-us` has what would help
(`src/asks`, `src/lib/asks.ts`), strongest first, one open at a time. A yes to pages is only taken for pages that are on screen (`src/frame/Seen.tsx`).

Other screens: `/task/[id]` (one card with its message and what each answer leads to), `/message/[id]`, `/update/[id]` and `/messages` (what we wrote
to you), `/authorization` (the text as signed, withdraw, sign again), `/plan`, `/people`, `/help`, `/email-confirmed` (where a confirmation link
lands), `/shared?token=` (no sign-in: what an adult who is managed sees, with a stop button). Older addresses lead on: `/progress` and `/activity` to What's new,
`/requests` to Reports, `/people-search` to the newest search, `/your-information` and `/edit-profile` to Information.

To see it in each state, open the mock with a scene: `?demo=dashboard&scene=busy` (names in `src/api/mock-scenes.ts`).

**The admin panel** (`/admin`, web only, [docs/admin.md](../../docs/admin.md)) is in `src/admin`. `Entry.web.tsx` is its door: it asks the server and
shows the "not here" page to everybody else. The rest (`Panel.tsx` and what it imports) is a file of its own that only staff
download, so nothing outside `src/admin` may import from it (`test/admin-app.test.ts` in the root). It runs in browsers only and uses real links, buttons
and dialogs, with the app's colours and type (`style.ts`, `parts.tsx`). What it says is in `say.ts`, `needs.ts` and `timeline.ts`, as tested functions. Its
fixtures are in `mock.ts`: open `http://localhost:8081/admin?scene=today` (or `trouble`, `busy`) in mock mode, with `?admin=no` or `?admin=again` for somebody who may not come in. Opening a customer
is a line in the permanent log, so that page is asked for once and never by itself again. What a try left behind (proof) goes into
`SiteProof.tsx`.

Also `/register`, `/sign-in`, `/invite`, `/people`, `/pricing`, `/delete-account`, `/goodbye` and `/auth/callback`.

## Your data (export and deletion)

**Information**, and **Delete my account** in Settings too (`ACCOUNT_ROUTES` in `@sepia/contracts`):

- **Download everything** (`GET /api/account/export`, for the active profile). Web: fetched with the session cookie and
  the `X-Sepia-Profile` header, then saved through an object-URL link with the name from `Content-Disposition`.
  iOS/Android: `expo-file-system` downloads it into the cache with the cookie and profile headers, then `expo-sharing`
  opens the share sheet (`src/lib/files.ts`). The server allows 3 exports per profile per hour (`export_rate_limited`).
- **Delete my account** → `/delete-account`: what is deleted, what stays (one list with the public page: `KEPT` in
  `packages/brand/src/deletion.ts`), the household consequences
  (an owner with other adults or invites must remove them first, `owner_must_transfer_or_remove`; an owner whose
  household holds only dependents ticks a box to delete their data too, `deleteDependents: true`; a member is just
  removed), "Download my data first", and DELETE typed before the button works. `DELETE /api/account` never carries
  `X-Sepia-Profile`. A plan set to renew is shown with "Manage subscription" and a box to tick: deleting the account
  does not cancel it (`subscription_active`). Afterwards the app forgets the session, active profile, cached queries,
  onboarding progress and "this device has an account" (`session.forgetLocally()`), and shows `/goodbye`, which is
  outside the auth gate.
- **Viewing a dependent** (guardian): "Download everything" and "Delete Maya’s data" on Maya's page →
  `/delete-account?profile=<id>` → `DELETE /api/household/members/:id?purge=1`, then back to your own profile and
  `/people` with a notice. Plain "Remove" there detaches a dependent and keeps their data for 30 days; the same
  delete screen works for someone removed earlier.

Mock mode implements the same rules against the fixtures, including the 3-per-hour limit and both 409s. The mock has
no ZIP writer, so its export is a JSON file named `sepia-export-<name>-<date>.json`, not a fake `.zip`.

## On a phone

- **Keyboard:** `KeyboardSafe` keeps a page and the button at its foot above the keyboard, and `keyboardScroll` lets a drag
  put it away. `Screen`, `AuthShell` and the setup steps have both. React Native's `KeyboardAvoidingView` measures from the
  parent and leaves the button covered under a header.
- **Android's back** button and gesture do what the page's own way back does. A page with something else to say uses `useBack`
  (`src/lib/back.ts`), never `BackHandler`: a page under another one must not answer.
- **Android's three buttons** lie over the app and have no colour of their own, so the app says how they are drawn
  (`src/lib/bars.ts`). Where our tab bar is not behind them, `UnderButtons` covers what scrolls there. The frame of
  sign-up and setup does that itself, in its own paper (`isFramed`).
- **Text fields:** use `Input` (or `Field`, `SignatureLine`), never `TextInput`. See the comment there. On an iPhone the native half
  of it is `modules/caret`, the app's only native code of its own. Read `Caret.m` when React Native changes.
- **Scrolling pages:** `Screen` or `PageScroll` inside a `KeyboardSafe`. They give the field somebody types in room for its help
  line, put the title into the bar once it has scrolled away, and go back to the top when the open tab is pressed again.
- **Things that fade in:** give `entering` and `exiting` through `useMotion` (`src/lib/motion.ts`), so that nothing animates for somebody who
  turned animations off. Reanimated's own way of skipping them left parts of a page invisible.
- **Dialogs:** use `useConfirm`, `Overlay` or `BottomSheet`: a pressable around a dialog hides its buttons from VoiceOver.
- **Links:** our own pages open over the app, with `?app=1` so that they come without the site's menu and buttons; anybody else's in the phone's browser, after saying where they lead.
- **Without a connection** a page says so and offers to try again. A server that takes the connection and never answers is given up after
  15 seconds and asked once more (the session at the start after 8, and the one in the keychain takes over); what changes something gets a minute and is not repeated (`src/lib/timeout.ts`). It loads by itself when the connection or the app is back.
- **An old version:** the app sends `x-sepia-app: ios/1.0.0+12` with every call. Below `APP_MIN_VERSION_IOS` or `_ANDROID` the
  API answers 426 and the app shows "Update the app to go on." (`apps/api/src/app-version.ts`, `src/lib/version.ts`).
- **Answers wait five seconds** (`src/lib/undo.ts`), and "Undo" takes one back before anybody is told. Leaving the app, opening
  another profile or signing out sends them at once. One that could not be sent opens the question again and says so.
- **Text size:** text follows the system up to 2.2 times (titles 1.8). From 1.5 (`large` in `useLayout`) labels and values stand
  one above the other. The pages to look at first, because they
  are where somebody starts or buys: "Check your inbox.", the audit's results, the plan step of setup, Your plan, Pricing. Look at new pages with
  `xcrun simctl ui booted content_size accessibility-extra-extra-extra-large`, on the smallest phone too (`--device "iPhone SE (3rd generation)"`).
- **VoiceOver** reads words, not what is drawn (`src/lib/speak.ts`). Give a line that is pressed as a whole one label. Names in a
  sentence are separate things to press, each with what it is: "Findwell, gone".
- **Haptics** for a changed value and for something sent, never for a plain press (`src/lib/haptics.ts`). Android plays its own
  touch feedback, which the person can turn off for the whole phone.
- **Reduce Motion:** pages fade instead of sliding.
- **What was typed** and not saved stays while the app is open (`src/lib/drafts.ts`), in memory only.
- **An alert about somebody you manage** opens their profile first (`src/lib/alert-target.ts`).
- **Only for phones:** `NATIVE` (`src/lib/platform.ts`) keeps what a phone needs out of the web app, which must not change with it.
- **Alerts** are asked for in two places only, the end of setup and Settings, each after saying what they are. On Android they
  also need Firebase's settings in the build ("Store builds"), and stay off until the person turns them on, also before
  Android 13, where the system allows them from the start.
- **Exports** are deleted from the phone when the share sheet closes.

## Store builds

`eas.json` has three profiles. No account, team or project id is in the repo:

| Profile | For | What it is |
|---|---|---|
| `development` | working on the app | Debug, simulator (iOS) or APK, loads its JS from Metro, calls `http://localhost:8787` |
| `preview` | the team's phones | Release, installed from a link, calls the hosted API |
| `production` | App Store, Google Play | Release, calls the hosted API; Google Play gets it as a draft on the internal track |

- **Values from EAS** (expo.dev → project → Environment variables, or `eas env:create`), in the environment of the same name:

  | Name | Needed for |
  |---|---|
  | `EAS_PROJECT_ID` | every EAS build, and alerts. `eas init` prints it. Also `export` it in the shell that runs `eas` |
  | `EXPO_PUBLIC_REVENUECAT_IOS_KEY`, `EXPO_PUBLIC_REVENUECAT_ANDROID_KEY` | buying a plan. Without a key nothing is for sale in that app |

  These are readable in the app, so "plain text" is right for them. Never put a secret here.
- **Alerts on Android** go through Firebase. Make a Firebase project with an Android app `com.sepiaprivacy.app` (no Analytics),
  give its `google-services.json` to EAS as a **file** variable named `GOOGLE_SERVICES_JSON`, and its service account key to
  Expo with `eas credentials` ([how](https://docs.expo.dev/push-notifications/fcm-credentials/)). Never in the repo. Without
  them the Android app is complete and offers no alerts.
- `app.config.js` stops a `preview` or `production` build that would call anything but an `https` API, run on fixtures or offer Google
  sign-in, and a `production` build for the iPhone that has no store key.
- **Version:** `version` in `app.json` is what people see (`1.0.0`). Raise it by hand for each store release, and it is what
  `APP_MIN_VERSION_*` compares. **Build numbers** are counted by EAS (`appVersionSource: remote`, `autoIncrement`): never put
  `buildNumber` or `versionCode` in `app.json`. https://docs.expo.dev/build-reference/app-versions/
- **First time:** `npx eas-cli@latest init`, then set the values above, then `eas build --profile preview --platform ios`. EAS
  picks an image with an Xcode that fits SDK 58, creates the signing keys and keeps them.

The listing, the privacy answers, the pictures and the reviewers' notes are in [store/](store/README.md). The way from here to both
stores, step by step: [docs/mobile-release.md](../../docs/mobile-release.md). The stores' rules, one by one:
[docs/store-review.md](../../docs/store-review.md).

## Design

The app follows sepiaprivacy.com. Theme tokens (`src/theme/tokens.ts`) come from `@sepia/brand`, which mirrors the
site's CSS: paper (`#F1EEE7`) and ink (`#1F1B18`) in light mode (the default), the site's ink panels in dark mode, one
muted sepia accent (`brand`) for dots, labels and links. The primary action (`accent`) is an ink button on paper, or a
paper button on ink; green and red appear only as status colours. Flat surfaces, hairline borders, 4 to 8 px radii, no
gradients, and no motion beyond short fades and the type pictures below. Every text/background pair is AA in both schemes.
Sign-up, sign-in and setup keep paper beside ink in both, as the site does.

Geist (text and headlines) and Geist Mono (labels, buttons, data) are bundled in `assets/fonts` (SIL OFL) and loaded
by `expo-font`: no runtime network fetch. `<Text>` maps a weight to the matching font file; the `micro` and `mono`
variants use Geist Mono. The logo (`src/components/Logo.tsx`) is drawn from `@sepia/brand`'s geometry. The cartoon
mascot (`src/guide/Sepia.tsx`) is a small static illustration for empty states only, never in sign-up, sign-in or setup.
Confirmations use an in-app dialog (`src/components/Confirm.tsx`), not `window.confirm`.

**Sign-up and setup are one frame** (`src/ink/Frame.tsx`), the site's: an ink bar with the line logo and the phases, then paper
with the words beside ink with a picture made of type. On a phone the ink is the top of the page and breaks into it
(`edge.ts`); on a short page it takes the room that is left, and on a small phone, at large text and while somebody types it
is a strip. A screen gives the frame a `scene`, a read-out and its buttons, and draws no layout of its own.

- **Scenes** (`src/ink/scene.ts`): the site's globe of made-up records, a line of it with the name that is typed, the place on a
  map, a shape or a number made of words, a globe of the companies that are written to. Only three things may be shown: what
  the person typed on this device, what the server said, and records that are plainly made up. The frame itself puts "Every
  record here is made up." beside every picture that has any. A company is struck through only when the server says its
  letter was sent.
- **Browser** (`stage.ts`): one canvas, 20 to 30 frames a second, none when it is out of sight, and none some 40 seconds after
  the last change. **Phone** (`still.ts`): still pictures with a fade between them, drawn as outlines and lines of text after
  the page itself, so a key press never waits for them. With reduced motion both stand still. Screen readers skip them.
- **Data:** `node apps/app/scripts/gen-ink.mjs` writes the glyph outlines from the bundled fonts, and with two public map files the
  map. `gen:brokers` writes the company names, and how many there are for each place (`src/data/letterCompanies.ts`).

`node apps/app/scripts/build-brand-assets.mjs` regenerates the fonts (from the site's `@fontsource` packages), the
icon, adaptive icon, splash and favicon PNGs (from `packages/brand/assets/logo-tile.svg`, with the site's `sharp`), and
`packages/brand/src/logo.ts`. The output is committed.

## What is stubbed

- **Purchases:** built, and tried only against Apple's local StoreKit environment ([storekit/README.md](storekit/README.md)). Without a
  store key an app sells nothing. What each platform may show: docs/billing.md "What each app may show".
- **Web push:** not implemented (needs a service worker and VAPID keys). Web users get email (apps/api notices.ts).
- **Store builds:** set up, never made: they need the Apple, Google and Expo accounts ("Store builds" above). Alerts need the
  Expo project too. Until then no screen offers them.
- **Mock export:** a JSON file, not the API's ZIP.

## What the app still needs from elsewhere

- A request state for "complaint filed by the person" (`core`): today "I filed the complaint" is recorded on the
  request's timeline and the request stays as it was.
- Answering a broker in free text from the Sepia mailbox: replies are written by the agent from fixed templates.
- No ownership-transfer route for households (an owner can't leave while others remain). No route listing the auth
  providers configured (Google is a build flag).
