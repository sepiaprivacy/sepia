// Billing types and helpers shared by every provider (beta, RevenueCat native, RevenueCat web, mock).

import { productPlan } from '@sepia/contracts'

/** One size of the plan as the store sells it: for how many people, and what a year of it costs there. */
export interface SizePrice {
  people: number
  /** RevenueCat package identifier, e.g. `sepia_2_yearly`. */
  packageId: string
  /** Store product id: `sepia_2_yearly`, `sepia_2:yearly` on Google Play, `prod_…` at Stripe. */
  productId: string
  /** "$118.00", "118,00 €", as the store formats it. */
  price: string
  /** The same as a number, in units of `currency`: to say what one more person costs. null: the store gave none. */
  amount: number | null
  /** ISO 4217, e.g. "USD". */
  currency: string | null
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
  /** beta: no store, nothing is charged. revenuecat: App Store / Google Play / Stripe. mock: fake store (mock mode). */
  kind: 'beta' | 'revenuecat' | 'mock'
  /** Ties purchases to the signed-in account: the RevenueCat App User ID is the Better Auth user id. */
  configure(userId: string): Promise<void>
  /** The sizes the store sells, smallest first. Empty where nothing is sold. */
  offerings(): Promise<SizePrice[]>
  /** Buys the yearly plan for this many people: the only kind sold (docs/billing.md). */
  purchase(people: number): Promise<PurchaseResult>
  /** Re-reads purchases made with this Apple / Google account (or this web account) and attaches them to the user. */
  restore(): Promise<RestoreResult>
  /** Where to manage or cancel: App Store or Google Play subscriptions, or the web customer portal. */
  manageUrl(): Promise<string | null>
  /** iPhone: Apple's own subscriptions sheet over the app. Resolves when it is closed; false when it cannot be shown. */
  manageSheet?(): Promise<boolean>
  /**
   * Phones: called with the size of the plan the store knows (0: none), whenever that changes. This is how a purchase arrives that ended
   * while the app was closed: approved by a parent, or cut off by a lost connection.
   */
  watch?(listener: (people: number) => void): void
}

/** "$69.00" is shown as "$69", as on the site. A price with real cents stays as the store wrote it. */
export const shortPrice = (price: string) => price.replace(/[.,]00(?=\D*$)/, '')

/** A package as any SDK reports it. */
export type StorePackage = Omit<SizePrice, 'people' | 'packageId'> & { identifier: string }

/**
 * For how many people a store package sells the plan, or null when the app does not sell it. Sepia sells by the year only,
 * so a package for any other period is never shown or bought, even when the store's offering contains one. A package says
 * its size and period by its identifier or its product id (`sepia_2_yearly`, `sepia_2:yearly`, see docs/billing.md). It is
 * refused when either of the two reads as monthly, and when they name different sizes: what is shown and what is charged
 * would not be the same thing.
 */
export function yearlySize(pkg: { identifier: string; productId: string }): number | null {
  const byPackage = productPlan(pkg.identifier)
  const byProduct = productPlan(pkg.productId)
  // The product is what the store charges for: a monthly one is never sold, whatever its package is called.
  if (byPackage?.period === 'monthly' || byProduct?.period === 'monthly') return null
  if (byPackage && byProduct && byPackage.people !== byProduct.people) return null
  const pp = byPackage?.period ? byPackage : byProduct
  return pp?.period === 'yearly' ? pp.people : null
}

/** Store packages → the sizes of the plan, smallest first. Anything else in the offering is ignored. */
export function sizesFromPackages(packages: readonly StorePackage[]): SizePrice[] {
  const sizes = new Map<number, SizePrice>()
  for (const { identifier, ...pkg } of packages) {
    const people = yearlySize({ identifier, productId: pkg.productId })
    if (people) sizes.set(people, { ...pkg, people, packageId: identifier })
  }
  return [...sizes.values()].sort((a, b) => a.people - b.people)
}

export class BillingUnavailable extends Error {}
