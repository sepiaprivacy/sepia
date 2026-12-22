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

# iOS simulator / Android emulator (Expo Go or a dev build; press i / a in the terminal)
EXPO_PUBLIC_API_MOCK=1 pnpm --filter @sepia/app ios
EXPO_PUBLIC_API_MOCK=1 pnpm --filter @sepia/app android

# Static web build -> apps/app/dist
pnpm --filter @sepia/app export:web
pnpm --filter @sepia/app exec tsc --noEmit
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

## Auth

Cloud mode only. `src/auth/client.ts` creates the Better Auth client at `${EXPO_PUBLIC_API_URL}/api/auth` with the
`magicLinkClient()` and `expoClient({ scheme: 'sepiaprivacy', storage: SecureStore })` plugins.

- **Web:** `signIn.magicLink({ email, callbackURL: <origin>/auth/callback })`; the link verifies on the API, which
  sets its cookie and redirects back. The API must allow the app's origin (CORS with credentials, `trustedOrigins`)
  and use `SameSite=None; Secure` cookies if the app and API are on different sites.
- **iOS/Android:** `callbackURL` is `sepiaprivacy://auth/callback`. The API needs Better Auth's `expo()` server plugin
  and `sepiaprivacy://` in `trustedOrigins`; the plugin appends the session cookie to the deep link, and
  `app/auth/callback.tsx` stores it.
- **Google:** "Continue with Google" (`signIn.social`) shows when `EXPO_PUBLIC_AUTH_GOOGLE=1` (always in mock mode);
  the API has no route that lists configured providers.
- **Self mode:** no sign-in at all; every request is the one local user. No families UI.

**Registration comes first.** In cloud/dev, every app route is behind `useAuthGate()` (`src/auth/guard.tsx`): signed-out
visitors go to `/register`, or `/sign-in` if this device has signed in before. Routes:

- `/register?intent=audit|protect|family` — "Create your account" (magic link, Google), copy tailored by `intent`; the
  intent also preselects the plan in onboarding. The marketing site links here.
- `/sign-in` — returning customers. Both take `?next=<in-app path>` to continue after the link.
- `/invite?token=…` — from an invite email. Signed out: register or sign in, then return here (the path rides on the
  magic link's `callbackURL` as `?next=` and is also kept on the device). Signed in: an explicit "Accept and join"
  (it explains that the household sees totals only), then `/family`.
- `/auth/callback` — where links land; continues to `?next=` or the gate.

## Families and profiles

- **Active profile** (`src/api/profile.ts`, `src/profile/ProfileProvider.tsx`): null = your own profile, else a
  dependent's `profileId`. `src/api/http.ts` adds `X-Sepia-Profile` to every customer call when set, and never to
  household routes; `resourceHeaders()` gives the same headers to `ApiImage` for form-run screenshots (web fetches a
  blob, native passes `headers`). Persisted per device; cleared on sign-out; reset to you if the household no longer
  lists that profile as `canManage`. Switching cancels in-flight profile queries and resets them.
- **`/family`**: create a household; members with role/kind/status badges, your and your dependents' progress, other
  adults' totals only; "Open"/"Set up" a dependent (switches profile); invite an adult (member/admin) and revoke
  pending invites; add a dependent (legal name, child / adult I care for, legal attestation); remove; leave. Actions
  follow `role` and `canManage`; the owner sees why they can't leave while others remain (`owner_cannot_leave`).
- **Switcher**: "Viewing: Maya ▾" at the top of Home when you manage dependents; other screens show a "viewing Maya"
  banner with "Back to me". Home shows the household card; Settings has a Family section.
- **Dependent onboarding**: the same flow with their copy ("What's Maya's full legal name?"), without notifications
  and plan; the guardian signs the authorization on their behalf with the guardian's own saved legal name. A child
  needs no email address.
- **Removed dependents** stay listed for the owner and admins with "Restore" and "Delete permanently" until they are
  deleted (automatically after 30 days). **An adult you manage** can be sent a private link (`/shared`).
- API errors carry `{ error: code, message }`; `ApiError` maps each code to friendly copy (`src/api/types.ts`).

## Screens

Onboarding (`src/onboarding`, one route, after registration; 14 screens in cloud mode, 12 in self mode, 12 for a
dependent), in phases shown on the progress bar. Progress is saved on the device per account and per profile, cleared
on sign-out, and trusted only as far as the server agrees with it (`reconcile` in `state.ts`):

1. **Welcome**
2. **Full legal name** (used in letters; prefilled for a dependent)
3. **Where you live** (jurisdiction from `core.LAWS`, optional city). Continuing saves the profile
   (`POST /api/onboarding/profile`) and starts the free audit (`POST /api/people-search/scan`)
4. **Your audit**: the real people-search results as they arrive. "Keep the free audit for now" leaves setup for
   the dashboard here; the rest of the flow sets up removal
5. **What your agent does**: letters, replies, forms, follow-up
6. **Plan** (hosted only, never for a dependent): from `@sepia/brand` through `src/billing`. With plans enforced,
   choosing the free audit ends setup here
7. **Emails in your letters**: every address is a choice, the sign-in email too (one tap, no link); others get a
   confirmation link; any can be removed; none is required (`src/profile/EmailList.tsx`, also used in Settings)
8. **Details** (optional): what tells you apart from people with your name
9. **Authorization** (cloud): the text from `GET /api/authorization`; signing sends back the hash of what was shown
10. **Mailbox**: waits for the server to create it, and says so (with a way back) if a step before it is open
11. **First letter**: the real letter from `core.letter()` to the first company `GET /api/onboarding/first-letters` names
12. **Approve**: the companies and the number the server really sends on day one, and the emails each letter lists
13. **Notifications**: what Sepia emails; on a phone, alerts (their text is fixed and names nothing)
14. **Launch**

App (tabs; a left rail on wide screens): **Home** (confirmed deletions, with "no data held" and opt-outs listed
apart; waiting / with Sepia / needs you / stuck; "Needs you" cards; the audit; the mailbox; states for no plan,
unfinished setup, a withdrawn authorization and a paused agent), **Requests** (search, status filters, list →
**request detail** with what happens next, open cards, letters and replies with tappable links, form attempts with
screenshots, a timeline, and where to complain yourself), **Activity**, **Settings** (edit name or place, family,
pause, authorization, mailbox, emails, details, plan, email notices and phone alerts, signed-in devices, appearance,
your data, help, sign out).

Other screens: `/task/[id]` (one card: the message it is about, each choice and what follows), `/mailbox` and
`/message/[id]` (everything sent and received, in full), `/authorization` (the text as signed, withdraw, sign again),
`/edit-profile` (place; a name change with a new signature), `/plan` (buy, change, restore, cancel; self-hosted: no
plans), `/people-search` (the audit with listing, results-page and opt-out screenshots), `/help`,
`/email-confirmed` (where a confirmation link lands), `/shared?token=` (no sign-in: what an adult who is managed sees,
with a stop button), `/your-information`.

Also `/register`, `/sign-in`, `/invite`, `/family`, `/pricing`, `/delete-account`, `/goodbye` and `/auth/callback`.

## Your data (export and deletion)

Settings → **Your data** (`ACCOUNT_ROUTES` in `@sepia/contracts`):

- **Download my data** (`GET /api/account/export`, for the active profile). Web: fetched with the session cookie and
  the `X-Sepia-Profile` header, then saved through an object-URL link with the name from `Content-Disposition`.
  iOS/Android: `expo-file-system` downloads it into the cache with the cookie and profile headers, then `expo-sharing`
  opens the share sheet (`src/lib/files.ts`). The server allows 3 exports per profile per hour (`export_rate_limited`).
- **Delete my account** → `/delete-account`: what is deleted, what deletion can't reach (requests already sent,
  brokers' own records, backups expiring within 30 days, an anonymous deletion count), the household consequences
  (an owner with other adults or invites must remove them first, `owner_must_transfer_or_remove`; an owner whose
  household holds only dependents ticks a box to delete their data too, `deleteDependents: true`; a member is just
  removed), "Download my data first", and DELETE typed before the button works. `DELETE /api/account` never carries
  `X-Sepia-Profile`. A plan set to renew is shown with "Manage subscription" and a box to tick: deleting the account
  does not cancel it (`subscription_active`). Afterwards the app forgets the session, active profile, cached queries,
  onboarding progress and "this device has an account" (`session.forgetLocally()`), and shows `/goodbye`, which is
  outside the auth gate.
- **Viewing a dependent** (guardian): "Download Maya's data" and "Delete Maya's data permanently" →
  `/delete-account?profile=<id>` → `DELETE /api/household/members/:id?purge=1`, then back to your own profile and
  `/family` with a notice. Plain "Remove" in Family detaches a dependent and keeps their data for 30 days; the same
  delete screen works for someone removed earlier.

Mock mode implements the same rules against the fixtures, including the 3-per-hour limit and both 409s. The mock has
no ZIP writer, so its export is a JSON file named `sepia-export-<name>-<date>.json`, not a fake `.zip`.

## Design

The app follows sepiaprivacy.com. Theme tokens (`src/theme/tokens.ts`) come from `@sepia/brand`, which mirrors the
site's CSS: paper (`#F1EEE7`) and ink (`#1F1B18`) in light mode (the default), the site's ink panels in dark mode, one
muted sepia accent (`brand`) for dots, labels and links. The primary action (`accent`) is an ink button on paper, or a
paper button on ink; green and red appear only as status colours. Flat surfaces, hairline borders, 4 to 8 px radii, no
gradients, and no motion beyond short fades. Every text/background pair is AA in both schemes.

Geist (text and headlines) and Geist Mono (labels, buttons, data) are bundled in `assets/fonts` (SIL OFL) and loaded
by `expo-font`: no runtime network fetch. `<Text>` maps a weight to the matching font file; the `micro` and `mono`
variants use Geist Mono. The logo (`src/components/Logo.tsx`) is drawn from `@sepia/brand`'s geometry. The cartoon
mascot (`src/guide/Sepia.tsx`) is a small static illustration for onboarding and empty states only, never on the auth
screens. Confirmations use an in-app dialog (`src/components/Confirm.tsx`), not `window.confirm`.

`node apps/app/scripts/build-brand-assets.mjs` regenerates the fonts (from the site's `@fontsource` packages), the
icon, adaptive icon, splash and favicon PNGs (from `packages/brand/assets/logo-tile.svg`, with the site's `sharp`), and
`packages/brand/src/logo.ts`. The output is committed.

## What is stubbed

- **Paywall:** free during beta (`src/billing/index.ts` documents where RevenueCat and Stripe plug in).
- **Web push:** not implemented (needs a service worker and VAPID keys). Web users get email (apps/api notices.ts).
- **iPhone and Android builds:** not shippable yet. There is no `eas.json`, no Expo project id and no build numbers,
  so push tokens cannot be issued on a device and nothing has run on one. The app says nothing that needs them:
  the feature table marks the store apps "coming soon".
- **Mock export:** a JSON file, not the API's ZIP.

## What the app still needs from elsewhere

- A request state for "complaint filed by the person" (`core`): today "I filed the complaint" is recorded on the
  request's timeline and the request stays as it was.
- Answering a broker in free text from the Sepia mailbox: replies are written by the agent from fixed templates.
- No ownership-transfer route for households (an owner can't leave while others remain). No route listing the auth
  providers configured (Google is a build flag).
