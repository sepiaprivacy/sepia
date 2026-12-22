// iOS and Android: RevenueCat over StoreKit and Google Play Billing (react-native-purchases). Needs a development or
// store build: Expo Go has no store access (the SDK then runs in its preview mode, which cannot charge anyone).
// Without EXPO_PUBLIC_REVENUECAT_IOS_KEY / _ANDROID_KEY this returns null and the app stays on the beta provider.

import { Platform } from 'react-native'
import type { PurchasesPackage } from 'react-native-purchases'
import { productPlan } from '@sepia/contracts'
import { PLAN_RANK, plansFromPackages, type BillingProvider } from './types'

const API_KEY = Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY : Platform.OS === 'android' ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY : undefined

/** Where people manage store subscriptions when RevenueCat has no URL for them yet. */
const STORE_MANAGE_URL = Platform.OS === 'ios' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions?package=com.sepiaprivacy.app'

export function createStoreProvider(): BillingProvider | null {
  if (!API_KEY) return null
  const apiKey = API_KEY
  // Loaded on first use, so the native module is never touched in builds or modes that do not bill.
  let sdk: Promise<typeof import('react-native-purchases')> | null = null
  const load = () => (sdk ??= import('react-native-purchases'))
  let configuredFor: string | null = null
  const packages = new Map<string, PurchasesPackage>()

  const provider: BillingProvider = {
    kind: 'revenuecat',

    async configure(userId) {
      if (configuredFor === userId) return
      const { default: Purchases } = await load()
      if (await Purchases.isConfigured()) await Purchases.logIn(userId)
      else Purchases.configure({ apiKey, appUserID: userId })
      configuredFor = userId
    },

    async offerings() {
      const { default: Purchases } = await load()
      const offerings = await Purchases.getOfferings()
      packages.clear()
      const list = (offerings.current?.availablePackages ?? []).map((p) => {
        const pp = productPlan(p.identifier)?.period ? productPlan(p.identifier) : productPlan(p.product.identifier)
        if (pp?.period) packages.set(`${pp.plan}:${pp.period}`, p)
        return { identifier: p.identifier, productId: p.product.identifier, price: p.product.priceString, perMonth: p.product.pricePerMonthString ?? null }
      })
      return plansFromPackages(list)
    },

    async purchase(planId, period = 'yearly') {
      if (planId === 'free') return { ok: true }
      if (!packages.size) await provider.offerings()
      const pkg = packages.get(`${planId}:${period}`)
      if (!pkg) return { ok: false, cancelled: false, message: 'This plan is not available in the store yet.' }
      const mod = await load()
      const Purchases = mod.default
      try {
        // Google Play keeps two subscriptions side by side unless told to replace one. (On iOS, Sepia and Family sit in
        // one subscription group, so StoreKit replaces the old one itself.)
        let change: { oldProductIdentifier: string; replacementMode: (typeof mod.STORE_REPLACEMENT_MODE)[keyof typeof mod.STORE_REPLACEMENT_MODE] } | null = null
        if (Platform.OS === 'android') {
          const info = await Purchases.getCustomerInfo()
          const old = info.activeSubscriptions.find((id) => productPlan(id) && id !== pkg.product.identifier)
          if (old) {
            const up = PLAN_RANK[planId] > PLAN_RANK[productPlan(old)!.plan]
            // An upgrade starts now (prorated); a downgrade or period change at the next renewal.
            change = { oldProductIdentifier: old.split(':')[0]!, replacementMode: up ? mod.STORE_REPLACEMENT_MODE.CHARGE_PRORATED_PRICE : mod.STORE_REPLACEMENT_MODE.DEFERRED }
          }
        }
        await Purchases.purchasePackage(pkg, null, change)
        return { ok: true }
      } catch (e) {
        const err = e as { code?: string; userCancelled?: boolean | null; message?: string }
        const cancelled = !!err.userCancelled || err.code === mod.PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR
        return { ok: false, cancelled, ...(cancelled ? {} : { message: err.message || 'The purchase did not go through.' }) }
      }
    },

    async restore() {
      try {
        const { default: Purchases } = await load()
        const info = await Purchases.restorePurchases()
        return { ok: true, active: Object.keys(info.entitlements.active).length > 0 }
      } catch (e) {
        return { ok: false, message: (e as Error).message || 'Could not restore purchases.' }
      }
    },

    async manageUrl() {
      try {
        const { default: Purchases } = await load()
        return (await Purchases.getCustomerInfo()).managementURL ?? STORE_MANAGE_URL
      } catch {
        return STORE_MANAGE_URL
      }
    },
  }
  return provider
}
