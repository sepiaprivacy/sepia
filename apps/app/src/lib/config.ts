import type { Mode } from '@brokerhub/contracts'

const rawMode = process.env.EXPO_PUBLIC_MODE
const mode: Mode = rawMode === 'self' || rawMode === 'dev' ? rawMode : 'cloud'

/** Build-time settings (Expo inlines EXPO_PUBLIC_* when bundling). */
export const config = {
  apiUrl: (process.env.EXPO_PUBLIC_API_URL || 'http://localhost:8787').replace(/\/+$/, ''),
  mode,
  /** Run against in-memory fixtures instead of the API. */
  mock: process.env.EXPO_PUBLIC_API_MOCK === '1' || process.env.EXPO_PUBLIC_API_MOCK === 'true',
  /** Mock only: start a fresh session in onboarding or on an established dashboard (web: also `?demo=dashboard`). */
  mockStart:
    process.env.EXPO_PUBLIC_MOCK_START === 'dashboard' || (typeof globalThis.location?.search === 'string' && globalThis.location.search.includes('demo=dashboard'))
      ? ('dashboard' as const)
      : ('onboarding' as const),
  scheme: 'brokerhub',
  /** Refresh cadence for the dashboard while the app is in the foreground. */
  refreshMs: 30_000,
} as const

/** Sign-in exists in cloud and dev (the API's dev mode is cloud with Mailpit). Self runs as the one local user. */
export const needsSignIn = config.mode !== 'self'
/** The signed authorization is skipped only in self mode, where the person is acting for themselves. */
export const needsAuthorization = config.mode !== 'self'
