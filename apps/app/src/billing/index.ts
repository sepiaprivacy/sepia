// The billing seam. Plans come from @sepia/brand (the one source for the site, the app and docs). During the beta
// every plan is free, so the only provider is `beta`: choosing a plan records the choice and charges nothing.
//
// Later:
// - iOS/Android: RevenueCat (react-native-purchases). Add `provider.native.ts` exporting a BillingProvider whose
//   offerings() maps RevenueCat packages to Plan and purchase() calls Purchases.purchasePackage; configure it with the
//   signed-in user's id so entitlements follow the account. Metro picks `.native.ts` over this file automatically.
// - Web: Stripe Checkout. Add `provider.web.ts` whose purchase() asks the API for a Checkout Session URL
//   (e.g. POST /api/billing/checkout, not in the contracts yet) and redirects to it; the API's Stripe webhook flips the
//   entitlement.
// The plan screen only talks to `billing`, so neither change touches the UI.

import { PLANS, type PlanInfo } from '@sepia/brand'

export type BillablePlanId = 'free' | 'sepia' | 'family'

export interface Plan extends PlanInfo {
  id: BillablePlanId
  /** What it costs today: "Free during beta" while `billing.kind === 'beta'`. */
  priceNow: string | null
}

export type PurchaseResult = { ok: true } | { ok: false; cancelled: boolean; message?: string }

export interface BillingProvider {
  kind: 'beta' | 'revenuecat' | 'stripe'
  offerings(): Promise<Plan[]>
  purchase(planId: BillablePlanId): Promise<PurchaseResult>
  restore(): Promise<void>
}

const billable = PLANS.filter((p): p is PlanInfo & { id: BillablePlanId } => p.id !== 'self')

export const betaBilling: BillingProvider = {
  kind: 'beta',
  async offerings() {
    return billable.map((p) => ({ ...p, priceNow: 'Free during beta' }))
  },
  async purchase() {
    return { ok: true }
  },
  async restore() {},
}

export const billing: BillingProvider = betaBilling
