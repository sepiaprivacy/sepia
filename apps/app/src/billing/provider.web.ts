// Web: RevenueCat Web Billing (@revenuecat/purchases-js), which charges through the Stripe account connected to the
// RevenueCat project and shows its own checkout over the page. Without EXPO_PUBLIC_REVENUECAT_WEB_KEY this returns
// null and the app stays on the beta provider.

import type { Package, Purchases } from '@revenuecat/purchases-js'
import { productPlan } from '@sepia/contracts'
import { plansFromPackages, type BillingProvider } from './types'

const API_KEY = process.env.EXPO_PUBLIC_REVENUECAT_WEB_KEY

export function createStoreProvider(): BillingProvider | null {
  if (!API_KEY) return null
  const apiKey = API_KEY
  // Loaded on first use: the checkout code stays out of the first page load.
  let sdk: Promise<typeof import('@revenuecat/purchases-js')> | null = null
  const load = () => (sdk ??= import('@revenuecat/purchases-js'))
  let instance: Purchases | null = null
  const packages = new Map<string, Package>()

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
      const list = (offerings.current?.availablePackages ?? []).map((pkg) => {
        const product = pkg.webBillingProduct
        const pp = productPlan(pkg.identifier)?.period ? productPlan(pkg.identifier) : productPlan(product.identifier)
        if (pp?.period) packages.set(`${pp.plan}:${pp.period}`, pkg)
        return { identifier: pkg.identifier, productId: product.identifier, price: product.currentPrice.formattedPrice, perMonth: product.defaultSubscriptionOption?.base.pricePerMonth?.formattedPrice ?? null }
      })
      return plansFromPackages(list)
    },

    async purchase(planId, period = 'yearly') {
      if (planId === 'free') return { ok: true }
      const p = await ready()
      if (!packages.size) await provider.offerings()
      const pkg = packages.get(`${planId}:${period}`)
      if (!pkg) return { ok: false, cancelled: false, message: 'This plan is not available yet.' }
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
