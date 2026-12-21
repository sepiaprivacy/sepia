# @brokerhub/app

The customer app for Broker Hub: iOS, Android and web from one Expo (expo-router) codebase. Customers sign up,
onboard, approve their first letters and watch their agent work. It talks to the API only through the types in
`@brokerhub/contracts`, and renders letter previews with `@brokerhub/core`'s `letter()`.

Expo SDK 58 (React Native 0.88, React 19.3), expo-router, Reanimated 4, react-native-svg, TanStack Query,
Better Auth (`better-auth/react` + `@better-auth/expo`).

## Run it

From the repo root, after `pnpm install`:

```sh
# Whole app on fixtures, no backend (cloud mode: magic-link sign-in is simulated)
EXPO_PUBLIC_API_MOCK=1 pnpm --filter @brokerhub/app web        # http://localhost:8081
# Jump straight to an established dashboard (or open http://localhost:8081/?demo=dashboard on web)
EXPO_PUBLIC_API_MOCK=1 EXPO_PUBLIC_MOCK_START=dashboard pnpm --filter @brokerhub/app web
# Self-hosted mode: no sign-in, no authorization step
EXPO_PUBLIC_API_MOCK=1 EXPO_PUBLIC_MODE=self pnpm --filter @brokerhub/app web

# Against the real API (apps/api on :8787)
EXPO_PUBLIC_API_URL=http://localhost:8787 EXPO_PUBLIC_MODE=cloud pnpm --filter @brokerhub/app web

# iOS simulator / Android emulator (Expo Go or a dev build; press i / a in the terminal)
EXPO_PUBLIC_API_MOCK=1 pnpm --filter @brokerhub/app ios
EXPO_PUBLIC_API_MOCK=1 pnpm --filter @brokerhub/app android

# Static web build -> apps/app/dist
pnpm --filter @brokerhub/app export:web
pnpm --filter @brokerhub/app exec tsc --noEmit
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
  `packages/broker-data` by `pnpm --filter @brokerhub/app gen:brokers`), and real letters from `core.letter()`.
  Emails "confirm" themselves a few seconds after you add them; the mailbox appears ~1.5 s after signing; resolving
  a task updates the dashboard. Settings has "Reset demo data".

## Auth

Cloud mode only. `src/auth/client.ts` creates the Better Auth client at `${EXPO_PUBLIC_API_URL}/api/auth` with the
`magicLinkClient()` and `expoClient({ scheme: 'brokerhub', storage: SecureStore })` plugins.

- **Web:** `signIn.magicLink({ email, callbackURL: <origin>/auth/callback })`; the link verifies on the API, which
  sets its cookie and redirects back. The API must allow the app's origin (CORS with credentials, `trustedOrigins`)
  and use `SameSite=None; Secure` cookies if the app and API are on different sites.
- **iOS/Android:** `callbackURL` is `brokerhub://auth/callback`. The API needs Better Auth's `expo()` server plugin
  and `brokerhub://` in `trustedOrigins`; the plugin appends the session cookie to the deep link, and
  `app/auth/callback.tsx` stores it.
- **Self / dev mode:** no sign-in at all; every request is the one local user.

Onboarding progress is saved on the device, so the magic-link round trip (or a restart) resumes on the same screen.

## Screens

Onboarding (`src/onboarding`, one route, 16 screens in cloud mode, 14 in self mode), in phases shown on the
progress bar:

1. **Welcome** — hook, Quill waving, "Your name is for sale. Let's take it back."
2. **Full legal name** (used in letters; first name personalises everything after)
3. **Quiz:** how old is your main email address
4. **Quiz:** which of these have you done (multi-select)
5. **Gut punch** — personal estimate of brokers holding a file on you (count-up), then the registry's own numbers:
   the brokers that denied the most deletion requests last year, and the hours it would take to do it yourself
6. **What your agent does** — letters, replies, forms, deadlines
7. **Where you live** — jurisdiction picker from `core.LAWS`, shows your law and its deadline; optional city
8. **Save your progress** (cloud) — magic link, "check your inbox", auto-continues when the link is opened
9. **Known emails** — add several; each gets a confirmation link; live confirmed/pending status
10. **Authorization** (cloud) — the one-page text, typed full legal name + checkbox
11. **Mailbox reveal** — "Your private privacy address is …" (waits for the server to create it)
12. **First letter preview** — the real letter from `core.letter()` to Acxiom, in your name, from your mailbox
13. **Approve first letters** — the first 20 brokers, `POST /api/onboarding/approve`
14. **Notifications** — expo-notifications permission, Expo push token, `POST /api/push-token` (web: email copy)
15. **Plan** — "Free while we're in beta"; `src/billing` is the seam for RevenueCat (native) and Stripe (web)
16. **Launch** — confetti, Quill celebrating, "Open my dashboard"

App (tabs; a left rail on wide screens): **Home** (progress ring, waiting / needs you / overdue / escalate tiles,
stacked bar by group, "Needs you" cards with answer buttons, live agent status, latest activity), **Requests**
(search, status filters, list → **request detail** with facts, letters and replies, form runs with screenshots, and
a timeline), **Activity** (the agent's feed by day), **Settings** (pause/resume, run now in dev/self, known emails,
mailbox, notifications, appearance, sign out, delete account placeholder, reset demo). Pull to refresh everywhere;
the dashboard refetches every 30 s while the app is in the foreground.

Also `sign-in` (returning customers) and `auth/callback`.

## What is stubbed

- **Paywall:** free during beta (`src/billing/index.ts` documents where RevenueCat and Stripe plug in).
- **Delete account:** shows a placeholder dialog; there is no API route yet.
- **Web push:** not implemented (needs a service worker and VAPID keys); web users are told they get email.
- **Push tokens on devices** need an EAS project id (`extra.eas.projectId` in app config) once the app is on EAS.
- **Authorization text** lives in `src/onboarding/authorizationText.ts` and needs legal review.

## Needed from the API beyond today's contracts

- `GET /api/authorization` returning the versioned authorization text, so the server stores exactly what was signed
  (today the app renders it locally and sends only `signedName` + `agree`).
- `DELETE /api/onboarding/emails/:address` (remove a known email) and a "resend confirmation" route.
- `DELETE /api/account` (account deletion: revoke authorization, close mailbox, erase mail and screenshots).
- `Task` could carry the broker name; `ActivityItem` could carry the broker name and a screenshot URL so the feed
  can show the "confirmation screenshot" inline.
- `formRuns[].screenshotUrl` should be an absolute or API-relative URL the app can load with the session cookie
  (the app prefixes relative paths with `EXPO_PUBLIC_API_URL`).
- A way to tell when onboarding's email step is "done" (the contract has no call; the app moves on itself).
- Better Auth server: `magicLink` plugin, `expo()` plugin, `trustedOrigins` with the web origin and `brokerhub://`.
