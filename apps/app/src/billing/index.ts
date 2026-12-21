// The billing seam. Today Broker Hub is free during beta, so the only provider is `beta`.
//
// Later:
// - iOS/Android: RevenueCat (react-native-purchases). Add `provider.native.ts` exporting a BillingProvider whose
//   offerings() maps RevenueCat packages to Plan and purchase() calls Purchases.purchasePackage; configure it with the
//   signed-in user's id so entitlements follow the account. Metro picks `.native.ts` over this file automatically.
// - Web: Stripe Checkout. Add `provider.web.ts` whose purchase() asks the API for a Checkout Session URL
//   (e.g. POST /api/billing/checkout, not in the contracts yet) and redirects to it; the API's Stripe webhook flips the
//   entitlement.
// The paywall screen only talks to `billing`, so neither change touches the UI.

export interface Plan {
  id: string
  title: string
  price: string
  period: 'month' | 'year' | 'beta'
  highlight?: string
}

export type PurchaseResult = { ok: true } | { ok: false; cancelled: boolean; message?: string }

export interface BillingProvider {
  kind: 'beta' | 'revenuecat' | 'stripe'
  offerings(): Promise<Plan[]>
  purchase(planId: string): Promise<PurchaseResult>
  restore(): Promise<void>
}

export const betaBilling: BillingProvider = {
  kind: 'beta',
  async offerings() {
    return [{ id: 'beta', title: 'Beta', price: 'Free', period: 'beta', highlight: 'Everything included while we are in beta' }]
  },
  async purchase() {
    return { ok: true }
  },
  async restore() {},
}

export const billing: BillingProvider = betaBilling
