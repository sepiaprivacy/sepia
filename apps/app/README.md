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
  and plan; the guardian signs the authorization on their behalf with the guardian's own saved legal name.
- API errors carry `{ error: code, message }`; `ApiError` maps each code to friendly copy (`src/api/types.ts`).

## Screens

Onboarding (`src/onboarding`, one route, after registration; 15 screens in cloud mode, 14 in self mode, 13 for a
dependent), in phases shown on the progress bar. Progress is saved per profile on the device:

1. **Welcome** — "You're in. Now let's take your name back." (dependent: "Let's take Maya's name off the market.")
2. **Full legal name** (used in letters; prefilled for a dependent)
3. **Quiz:** how old is your main email address (dependent: "doesn't have one yet" option)
4. **Quiz:** which of these have you done (multi-select)
5. **Gut punch** — personal estimate of brokers holding a file on you (count-up), then the registry's own numbers:
   the brokers that denied the most deletion requests last year, and the hours it would take to do it yourself
6. **What your agent does** — letters, replies, forms, deadlines
7. **Where you live** — jurisdiction picker from `core.LAWS`; continuing saves the profile (`POST /api/onboarding/profile`)
8. **Known emails** — your sign-in email shows as already confirmed; others get a confirmation link (a dependent may
   have none)
9. **Authorization** (cloud) — the one-page text, typed full legal name + checkbox (guardian version for dependents)
10. **Mailbox reveal** — "Your private privacy address is …" (waits for the server to create it)
11. **First letter preview** — the real letter from `core.letter()` to Acxiom, in your name, from your mailbox
12. **Approve first letters** — the first 20 brokers, `POST /api/onboarding/approve`
13. **Notifications** — expo-notifications permission, Expo push token, `POST /api/push-token` (web: email copy)
14. **Plan** — Free audit / Sepia Privacy / Sepia Family from `@sepia/brand`, all free during beta via `src/billing`;
    choosing Family leads to creating the household after launch
15. **Launch** — Sepia celebrating (a small static illustration)

App (tabs; a left rail on wide screens): **Home** (progress ring, waiting / needs you / overdue / escalate tiles,
stacked bar by group, "Needs you" cards with answer buttons, live agent status, latest activity), **Requests**
(search, status filters, list → **request detail** with facts, letters and replies, form runs with screenshots, and
a timeline), **Activity** (the agent's feed by day), **Settings** (pause/resume, run now in dev/self, known emails,
mailbox, notifications, **Your data**, appearance, sign out, reset demo). Pull to refresh everywhere;
the dashboard refetches every 30 s while the app is in the foreground.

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
  `X-Sepia-Profile`. Afterwards the app forgets the session, active profile, cached queries, onboarding progress and
  "this device has an account" (`session.forgetLocally()`), and shows `/goodbye`, which is outside the auth gate.
- **Viewing a dependent** (guardian): "Download Maya's data" and "Delete Maya's data permanently" →
  `/delete-account?profile=<id>` → `DELETE /api/household/members/:id?purge=1`, then back to your own profile and
  `/family` with a notice. Plain "Remove" in Family only detaches a dependent and keeps their data.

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
- **Web push:** not implemented (needs a service worker and VAPID keys); web users are told they get email.
- **Push tokens on devices** need an EAS project id (`extra.eas.projectId` in app config) once the app is on EAS.
- **Authorization text** lives in `src/onboarding/authorizationText.ts` and needs legal review.

## Needed from the API beyond today's contracts

- `GET /api/authorization` returning the versioned authorization text, so the server stores exactly what was signed
  (today the app renders it locally and sends only `signedName` + `agree`).
- `DELETE /api/onboarding/emails/:address` (remove a known email) and a "resend confirmation" route.
- `Task` could carry the broker name; `ActivityItem` could carry the broker name and a screenshot URL so the feed
  can show the "confirmation screenshot" inline.
- `formRuns[].screenshotUrl` should be an absolute or API-relative URL the app can load with the session cookie
  (the app prefixes relative paths with `EXPO_PUBLIC_API_URL`).
- A way to tell when onboarding's email step is "done" (the contract has no call; the app moves on itself).
- Better Auth server: `magicLink` plugin, `expo()` plugin, `trustedOrigins` with the web origin and `sepiaprivacy://`.
- Households: `HouseholdMember` has no `relationship` (child / managed adult), so the authorization text can't say
  which, and lists can't label "Child". No ownership-transfer route (an owner can't leave while others remain). No
  route listing the auth providers configured (Google is a build flag). No plan/entitlement on `Me` and no billing
  route, so the plan chosen in onboarding is kept on the device. `AuthorizeInput` has no field saying who signed for
  a dependent (the server infers the guardian from the session). `core.letter()` has no guardian line for minors.
