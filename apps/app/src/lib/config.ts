import type { Mode } from '@sepia/contracts'

const rawMode = process.env.EXPO_PUBLIC_MODE
const mode: Mode = rawMode === 'self' || rawMode === 'dev' ? rawMode : 'cloud'
const mock = process.env.EXPO_PUBLIC_API_MOCK === '1' || process.env.EXPO_PUBLIC_API_MOCK === 'true'

/** The moments of a people-search case the mock can show. */
export const MOCK_SCENES = ['start', 'question', 'middle', 'none', 'gone', 'closed', 'off'] as const
export type MockScene = (typeof MOCK_SCENES)[number]
const asked = (typeof globalThis.location?.search === 'string' && /[?&]case=(\w+)/.exec(globalThis.location.search)?.[1]) || process.env.EXPO_PUBLIC_MOCK_CASE || ''
const scene: MockScene | null = asked === '1' ? 'middle' : (MOCK_SCENES.find((s) => s === asked) ?? null)

/** Build-time settings (Expo inlines EXPO_PUBLIC_* when bundling). */
export const config = {
  apiUrl: (process.env.EXPO_PUBLIC_API_URL || 'http://localhost:8787').replace(/\/+$/, ''),
  mode,
  /**
   * Self mode only: the local token the API asks for on every request, since self mode has no sign-in
   * (EXPO_PUBLIC_SELF_TOKEN, the API's SELF_API_TOKEN). scripts/dev.sh puts it into the web build.
   */
  selfToken: mode === 'self' ? process.env.EXPO_PUBLIC_SELF_TOKEN || null : null,
  /** Run against in-memory fixtures instead of the API. */
  mock,
  /** Mock only: start a fresh session in onboarding or on an established dashboard (web: also `?demo=dashboard`). */
  mockStart:
    process.env.EXPO_PUBLIC_MOCK_START === 'dashboard' || (typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('demo=dashboard'))
      ? ('dashboard' as const)
      : ('onboarding' as const),
  /**
   * Show "Continue with Google". The API has no route that lists configured providers, so this is a build flag
   * (EXPO_PUBLIC_AUTH_GOOGLE=1) and on in mock mode.
   */
  google: process.env.EXPO_PUBLIC_AUTH_GOOGLE === '1' || process.env.EXPO_PUBLIC_AUTH_GOOGLE === 'true' || mock,
  /**
   * Mock only: how the fake billing behaves. beta (default): every plan free, as in production today. live: a fake
   * store with real-looking prices, purchases and a current plan (EXPO_PUBLIC_MOCK_BILLING=live, web: `?billing=live`).
   * code: plans enforced and none for sale, so only an access code gives one (`?billing=code`). Any code works except
   * ones that start with NO.
   */
  mockBilling:
    process.env.EXPO_PUBLIC_MOCK_BILLING === 'live' || (typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('billing=live'))
      ? ('live' as const)
      : process.env.EXPO_PUBLIC_MOCK_BILLING === 'code' || (typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('billing=code'))
        ? ('code' as const)
        : ('beta' as const),
  /** Mock only: letters are held for everyone, as when sign-ups open before letters start (`?held=1`). */
  mockHeld: process.env.EXPO_PUBLIC_MOCK_HELD === '1' || (typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('held=1')),
  /**
   * Mock only: which moment of a people-search case the example account shows (`MOCK_SCENES`), by
   * EXPO_PUBLIC_MOCK_CASE or, on the web, `?case=middle`. `1` is `middle`. Null: the investigator is off.
   */
  mockCase: scene === 'off' ? null : scene,
  /** Mock only: a scene was asked for, so the page offers the others too. */
  mockScenes: scene !== null,
  /**
   * Trying purchases on a simulator without a store account (apps/app/storekit/README.md): a stand-in for RevenueCat on
   * this computer. Only an address on this computer is taken, and app.config.js refuses a build for people that has one.
   */
  storeProxy: /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(process.env.EXPO_PUBLIC_REVENUECAT_PROXY ?? '') ? process.env.EXPO_PUBLIC_REVENUECAT_PROXY! : null,
  scheme: 'sepiaprivacy',
  /** Refresh cadence for the dashboard while the app is in the foreground. */
  refreshMs: 30_000,
} as const

/** Sign-in exists in cloud and dev (the API's dev mode is cloud with Mailpit). Self runs as the one local user. */
export const needsSignIn = config.mode !== 'self'
/** The signed authorization is skipped only in self mode, where the person is acting for themselves. */
export const needsAuthorization = config.mode !== 'self'
/** Households, invites, dependents and the profile switcher: cloud and dev only. */
export const familiesEnabled = needsSignIn
