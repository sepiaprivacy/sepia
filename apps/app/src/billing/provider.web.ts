// Web: RevenueCat's web SDK (@revenuecat/purchases-js), which sells through Stripe and opens the checkout over the page.
// Without EXPO_PUBLIC_REVENUECAT_WEB_KEY this returns null and the app stays on the beta provider.
//
// A purchase here always starts a NEW subscription: the SDK cannot change one. So adding or taking off people on the web
// happens in the customer portal (offer.ts, step `portal`), and `purchase` refuses while one from the web runs, whatever
// the screen thought: the person would be charged for both.

import type { CustomerInfo, Package, Purchases } from '@revenuecat/purchases-js'
import { sizesFromPackages, yearlySize, type BillingProvider } from './types'

const API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_WEB_KEY

export const SECOND_SUBSCRIPTION = 'You have a plan bought on the web already. Nothing was bought, so you are not charged twice. Choose Manage subscription to change the number of people.'

/** Is one bought on the web still running? One from a phone store is not replaced here either, but the API knows about that. */
const hasWebSubscription = (info: CustomerInfo): boolean => Object.values(info.subscriptionsByProductIdentifier).some((s) => s.isActive && (s.store === 'stripe' || s.store === 'rc_billing'))

export function createStoreProvider(): BillingProvider | null {
  if (!API_KEY) return null
  const apiKey = API_KEY
  // Loaded on first use: the checkout code stays out of the first page load.
  let sdk: Promise<typeof import('@revenuecat/purchases-js')> | null = null
  const load = () => (sdk ??= import('@revenuecat/purchases-js'))
  let instance: Purchases | null = null
  /** The yearly package for each number of people: the only ones the app buys. */
  const packages = new Map<number, Package>()

  const ready = async (): Promise<Purchases> => {
    if (!instance) throw new Error('Billing is not set up for this account yet.')
    return instance
  }

  const provider: BillingProvider = {
    kind: 'revenuecat',

    async configure(userId) {
      const { Purchases } = await load()
      if (!Purchases.isConfigured()) instance = Purchases.configure({ apiKey, appUserId: userId })
      else {
        instance = Purchases.getSharedInstance()
        if (instance.getAppUserId() !== userId) await instance.changeUser(userId)
      }
    },

    async offerings() {
      const p = await ready()
      const offerings = await p.getOfferings()
      packages.clear()
      const list = (offerings.current?.availablePackages ?? []).map((p) => {
        const pkg = { identifier: p.identifier, productId: p.webBillingProduct.identifier, price: p.webBillingProduct.currentPrice.formattedPrice, amount: p.webBillingProduct.currentPrice.amountMicros / 1e6 || null, currency: p.webBillingProduct.currentPrice.currency ?? null }
        const people = yearlySize(pkg)
        if (people) packages.set(people, p)
        return pkg
      })
      return sizesFromPackages(list)
    },

    async purchase(people) {
      const p = await ready()
      if (!packages.size) await provider.offerings()
      const pkg = packages.get(people)
      if (!pkg) return { ok: false, cancelled: false, message: 'This plan is not available yet.' }
      try {
        if (hasWebSubscription(await p.getCustomerInfo())) return { ok: false, cancelled: false, message: SECOND_SUBSCRIPTION }
      } catch {
        return { ok: false, cancelled: false, message: 'Your current plan could not be checked, so nothing was bought. Try again in a few minutes.' }
      }
      const { ErrorCode, PurchasesError } = await load()
      try {
        await p.purchase({ rcPackage: pkg })
        return { ok: true }
      } catch (e) {
        if (e instanceof PurchasesError && e.errorCode === ErrorCode.UserCancelledError) return { ok: false, cancelled: true }
        return { ok: false, cancelled: false, message: (e as Error).message || 'The payment did not go through.' }
      }
    },

    async restore() {
      // Web purchases belong to the signed-in account already: reading them again is the restore.
      try {
        const info = await (await ready()).getCustomerInfo()
        return { ok: true, active: Object.keys(info.entitlements.active).length > 0 }
      } catch (e) {
        return { ok: false, message: (e as Error).message || 'Could not check your purchases.' }
      }
    },

    async manageUrl() {
      try {
        return (await (await ready()).getCustomerInfo()).managementURL
      } catch {
        return null
      }
    },
  }
  return provider
}
