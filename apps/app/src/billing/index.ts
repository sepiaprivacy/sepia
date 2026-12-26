// The billing seam. Plans come from @sepia/brand (the one source for the site, the app and docs); prices and
// purchases come from RevenueCat, the single source of entitlements on every platform (docs/billing.md):
//
// - iOS / Android: `provider.native.ts`, react-native-purchases over StoreKit and Google Play Billing.
// - Web: `provider.web.ts`, @revenuecat/purchases-js (RevenueCat Web Billing, charging through Stripe).
// - Both are configured with the signed-in user's id as the RevenueCat App User ID, so a plan bought on one platform
//   is the same account's plan on the others. The API learns about purchases from RevenueCat (webhook + REST) and is
//   what enforces them; the app only shows and sells.
// - `beta`: no store. Used when the API says BILLING_MODE=beta (the default: every plan behaves as paid and nothing
//   is charged), when nothing is for sale (the API has no store: a plan comes from an access code only), when the
//   platform's EXPO_PUBLIC_REVENUECAT_*_KEY is absent, signed out, and in mock mode (which can
//   fake a store with EXPO_PUBLIC_MOCK_BILLING=live).
//
// The plan screens talk to `billing` (or `useBilling`) only, so switching providers never touches the UI.

import { useSyncExternalStore } from 'react'
import type { BillingMode } from '@sepia/contracts'
import { config } from '../lib/config'
import { mockStoreBilling } from './mock'
import { createStoreProvider } from './provider'
import { billablePlans, type BillingProvider, type PaidPlan } from './types'

export * from './types'

export const betaBilling: BillingProvider = {
  kind: 'beta',
  async configure() {},
  async offerings() {
    return billablePlans.map((p) => ({ ...p, priceNow: 'Free during beta', yearly: null }))
  },
  async purchase() {
    return { ok: true }
  },
  async restore() {
    return { ok: true, active: false }
  },
  async manageUrl() {
    return null
  },
}

/** The store for this platform, or null (no key for it, or mock mode without the fake store). */
const store: BillingProvider | null = config.mock ? (config.mockBilling === 'live' ? mockStoreBilling : null) : createStoreProvider()

let mode: BillingMode = 'beta'
let userId: string | null = null
let pending: Promise<void> = Promise.resolve()
/** What was asked for last, so that a second caller waits for the same answer. */
let wanted = ''
let state: StoreState = 'off'
const listeners = new Set<() => void>()

/** off: not asked to sell. connecting, then ready. failed: the store could not be reached; ask again. */
export type StoreState = 'off' | 'connecting' | 'ready' | 'failed'

const active = (): BillingProvider => (store && mode === 'live' && userId ? store : betaBilling)
const tell = (next: StoreState) => {
  state = next
  listeners.forEach((l) => l())
}

/**
 * Point billing at the API's mode and the signed-in user (null when signed out). Live mode with a store key
 * configures the store for that user; anything else falls back to beta. Safe to call on every render.
 */
export function bindBilling(next: { mode: BillingMode; userId: string | null }): Promise<void> {
  const key = `${next.mode}:${next.userId ?? ''}`
  if (key === wanted && state !== 'failed') return pending
  wanted = key
  const sells = !!store && next.mode === 'live' && !!next.userId
  if (sells) tell('connecting')
  // One after the other: two people signing in quickly on one phone must not leave the store on the first.
  pending = pending.then(async () => {
    if (key !== wanted) return
    if (sells) {
      try {
        await store!.configure(next.userId!)
      } catch {
        // The store is unreachable (offline, Expo Go): stay on beta rather than sell what we cannot.
        mode = 'beta'
        userId = null
        if (key === wanted) tell('failed')
        return
      }
      if (key !== wanted) return
    }
    mode = next.mode
    userId = next.userId
    tell(sells ? 'ready' : 'off')
  })
  return pending
}

/** Whether this build can sell at all on this platform (a store key is set, or mock mode's fake store). */
export const storeAvailable = !!store

export const billing: BillingProvider = {
  get kind() {
    return active().kind
  },
  configure: (id) => active().configure(id),
  offerings: () => active().offerings(),
  purchase: (plan) => active().purchase(plan),
  restore: () => active().restore(),
  manageUrl: () => active().manageUrl(),
  manageSheet: async () => (await active().manageSheet?.()) ?? false,
}

/** Phones: hear of every change the store reports, also of a purchase that ended while the app was closed. */
export const watchStore = (listener: (plan: 'free' | PaidPlan) => void) => store?.watch?.(listener)

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The provider in use right now, re-rendering when it changes (bindBilling). */
export function useBillingKind(): BillingProvider['kind'] {
  return useSyncExternalStore(subscribe, () => billing.kind, () => billing.kind)
}

export function useStoreState(): StoreState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}
