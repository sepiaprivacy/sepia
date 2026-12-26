// Billing types and helpers shared by every provider (beta, RevenueCat native, RevenueCat web, mock).

import { PLANS, type PlanInfo } from '@sepia/brand'
import { productPlan, type PaidPlan } from '@sepia/contracts'

export type { PaidPlan }
export type BillablePlanId = 'free' | PaidPlan

/** A plan's yearly price, localized by the store (App Store, Google Play, or RevenueCat Web Billing). */
export interface StorePrice {
  /** RevenueCat package identifier, e.g. `sepia_yearly`. */
  packageId: string
  /** Store product id, e.g. `sepia_yearly` or `sepia:yearly` on Google Play. */
  productId: string
  /** "$69.00", "69,00 €", as the store formats it. */
  price: string
}

export interface Plan extends PlanInfo {
  id: BillablePlanId
  /** What it costs today: "Free during beta" while billing is in beta, else the store's yearly price. */
  priceNow: string | null
  /** The store's real yearly price. Null in beta and when the store has no yearly product for the plan. */
  yearly: StorePrice | null
}

export type PurchaseResult =
  | { ok: true }
  | {
      ok: false
      cancelled: boolean
      message?: string
      /** Waiting for somebody else: a parent's approval, a slow card. The store finishes it later, by itself. */
      pending?: boolean
      /** It broke on the way, and the money may have been taken. */
      unsure?: boolean
    }
export type RestoreResult = { ok: true; active: boolean } | { ok: false; message: string }

export interface BillingProvider {
  /** beta: no store, nothing is charged. revenuecat: App Store / Google Play / Web Billing. mock: fake store (mock mode). */
  kind: 'beta' | 'revenuecat' | 'mock'
  /** Ties purchases to the signed-in account: the RevenueCat App User ID is the Better Auth user id. */
  configure(userId: string): Promise<void>
  offerings(): Promise<Plan[]>
  /** Buys the plan's yearly package: the only one sold (docs/billing.md). */
  purchase(planId: BillablePlanId): Promise<PurchaseResult>
  /** Re-reads purchases made with this Apple / Google account (or this web account) and attaches them to the user. */
  restore(): Promise<RestoreResult>
  /** Where to manage or cancel: App Store or Google Play subscriptions, or the web customer portal. */
  manageUrl(): Promise<string | null>
  /** iPhone: Apple's own subscriptions sheet over the app. Resolves when it is closed; false when it cannot be shown. */
  manageSheet?(): Promise<boolean>
  /**
   * Phones: called with the plan the store knows, whenever that changes. This is how a purchase arrives that ended
   * while the app was closed: approved by a parent, or cut off by a lost connection.
   */
  watch?(listener: (plan: 'free' | PaidPlan) => void): void
}

/** "$69.00" is shown as "$69", as on the site. A price with real cents stays as the store wrote it. */
export const shortPrice = (price: string) => price.replace(/[.,]00(?=\D*$)/, '')

export const billablePlans = PLANS.filter((p): p is PlanInfo & { id: BillablePlanId } => p.id !== 'self')

export const PLAN_RANK: Record<BillablePlanId, number> = { free: 0, sepia: 1, family: 2 }

/** A package as any SDK reports it, reduced to what the plan cards show. */
export interface StorePackage {
  identifier: string
  productId: string
  price: string
}

/**
 * The plan a store package sells, or null when the app does not sell it. Sepia sells yearly plans only, so a package
 * for any other period is never shown or bought, even when the store's offering contains one. A package belongs to a
 * plan and period by its identifier or its product id (`sepia_yearly`, `family:yearly`, see docs/billing.md), and it
 * is refused when either of the two reads as monthly.
 */
export function yearlyPlan(pkg: { identifier: string; productId: string }): PaidPlan | null {
  const byPackage = productPlan(pkg.identifier)
  const byProduct = productPlan(pkg.productId)
  // The product is what the store charges for: a monthly one is never sold, whatever its package is called.
  if (byPackage?.period === 'monthly' || byProduct?.period === 'monthly') return null
  const pp = byPackage?.period ? byPackage : byProduct
  return pp?.period === 'yearly' ? pp.plan : null
}

/** Store packages → plans, each with its yearly price. Anything else in the offering is ignored. */
export function plansFromPackages(packages: readonly StorePackage[]): Plan[] {
  const yearly: Partial<Record<PaidPlan, StorePrice>> = {}
  for (const pkg of packages) {
    const plan = yearlyPlan(pkg)
    if (plan) yearly[plan] = { packageId: pkg.identifier, productId: pkg.productId, price: pkg.price }
  }
  return billablePlans.map((p) => {
    const own = p.id === 'free' ? null : (yearly[p.id] ?? null)
    return { ...p, yearly: own, priceNow: p.id === 'free' ? p.price : own ? `${own.price}/year` : null }
  })
}

export class BillingUnavailable extends Error {}
