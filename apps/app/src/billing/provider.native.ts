// iOS and Android: RevenueCat over StoreKit and Google Play Billing (react-native-purchases). Needs a development or
// store build: Expo Go has no store access (the SDK then runs in its preview mode, which cannot charge anyone).
// Without EXPO_PUBLIC_REVENUECAT_IOS_KEY / _ANDROID_KEY this returns null and the app stays on the beta provider.

import { Platform } from 'react-native'
import type { CustomerInfo, PurchasesPackage } from 'react-native-purchases'
import { ENTITLEMENTS, productPlan } from '@sepia/contracts'
import { config } from '../lib/config'
import { purchaseProblem } from './problems'
import { PLAN_RANK, plansFromPackages, yearlyPlan, type BillingProvider, type PaidPlan } from './types'

const API_KEY = Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY : Platform.OS === 'android' ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY : undefined

/** Where people manage store subscriptions when RevenueCat has no URL for them yet. */
const STORE_MANAGE_URL = Platform.OS === 'ios' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions?package=com.sepiaprivacy.app'

const storePlan = (info: CustomerInfo): 'free' | PaidPlan => (info.entitlements.active[ENTITLEMENTS.family] ? 'family' : info.entitlements.active[ENTITLEMENTS.sepia] ? 'sepia' : 'free')

export function createStoreProvider(): BillingProvider | null {
  if (!API_KEY) return null
  const apiKey = API_KEY
  // Loaded on first use, so the native module is never touched in builds or modes that do not bill.
  let sdk: Promise<typeof import('react-native-purchases')> | null = null
  const load = () => (sdk ??= import('react-native-purchases'))
  let configuredFor: string | null = null
  let listener: ((plan: 'free' | PaidPlan) => void) | null = null
  /** The yearly package of each plan: the only ones the app buys. */
  const packages = new Map<PaidPlan, PurchasesPackage>()

  const provider: BillingProvider = {
    kind: 'revenuecat',

    watch(l) {
      listener = l
    },

    async configure(userId) {
      if (configuredFor === userId) return
      const { default: Purchases, LOG_LEVEL } = await load()
      if (configuredFor || (await Purchases.isConfigured())) {
        // Another person on the same phone: straight to their id. Never logOut(), which would make an anonymous
        // customer, and the plan of whoever buys next could end up with nobody.
        // https://www.revenuecat.com/docs/customers/identifying-customers "Do not Logout the User"
        await Purchases.logIn(userId)
      } else {
        // Its ordinary messages name the account and what it bought. Nothing of that belongs in a phone's log.
        await Purchases.setLogLevel(LOG_LEVEL.ERROR)
        if (config.storeProxy) await Purchases.setProxyURL(config.storeProxy)
        // An account id and the purchase are all RevenueCat gets: no advertising or device ids, no diagnostics.
        Purchases.configure({ apiKey, appUserID: userId, automaticDeviceIdentifierCollectionEnabled: false, diagnosticsEnabled: false })
        Purchases.addCustomerInfoUpdateListener((info) => listener?.(storePlan(info)))
      }
      configuredFor = userId
    },

    async offerings() {
      const { default: Purchases } = await load()
      const offerings = await Purchases.getOfferings()
      packages.clear()
      const list = (offerings.current?.availablePackages ?? []).map((p) => {
        const pkg = { identifier: p.identifier, productId: p.product.identifier, price: p.product.priceString }
        const plan = yearlyPlan(pkg)
        if (plan) packages.set(plan, p)
        return pkg
      })
      return plansFromPackages(list)
    },

    async purchase(planId) {
      if (planId === 'free') return { ok: true }
      const mod = await load()
      const Purchases = mod.default
      try {
        if (!packages.size) await provider.offerings()
      } catch {
        return { ok: false, cancelled: false, message: 'The store could not be reached. Nothing was charged. Try again in a few minutes.' }
      }
      try {
        const pkg = packages.get(planId)
        if (!pkg) return purchaseProblem(mod.PURCHASES_ERROR_CODE.PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR, Platform.OS)
        // Google Play keeps two subscriptions side by side unless told to replace one. (On iOS, Sepia and Family sit in
        // one subscription group, so StoreKit replaces the old one itself.)
        let change: { oldProductIdentifier: string; replacementMode: (typeof mod.STORE_REPLACEMENT_MODE)[keyof typeof mod.STORE_REPLACEMENT_MODE] } | null = null
        if (Platform.OS === 'android') {
          // Read now, not from the cache, and only what Google Play sold: it cannot replace another store's plan.
          await Purchases.invalidateCustomerInfoCache()
          const info = await Purchases.getCustomerInfo()
          const old = Object.values(info.subscriptionsByProductIdentifier).find((s) => s.isActive && s.store === 'PLAY_STORE' && productPlan(s.productIdentifier))
          if (old) {
            const up = PLAN_RANK[planId] > PLAN_RANK[productPlan(old.productIdentifier)!.plan]
            // An upgrade starts now and charges the difference; a downgrade or period change waits for the renewal.
            // https://developer.android.com/google/play/billing/subscriptions#replacement-recommendations
            change = { oldProductIdentifier: old.productIdentifier.split(':')[0]!, replacementMode: up ? mod.STORE_REPLACEMENT_MODE.CHARGE_PRORATED_PRICE : mod.STORE_REPLACEMENT_MODE.DEFERRED }
          }
        }
        await Purchases.purchasePackage(pkg, null, change)
        return { ok: true }
      } catch (e) {
        const err = e as { code?: string; userCancelled?: boolean | null }
        return purchaseProblem(err.userCancelled ? mod.PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR : err.code, Platform.OS)
      }
    },

    async restore() {
      try {
        const { default: Purchases } = await load()
        return { ok: true, active: storePlan(await Purchases.restorePurchases()) !== 'free' }
      } catch (e) {
        const p = purchaseProblem((e as { code?: string }).code, Platform.OS)
        // Closing Apple's sign-in sheet is not a failure to explain, but the button did nothing: say so.
        return { ok: false, message: p.cancelled ? 'Nothing was restored.' : p.unsure ? 'The store could not be reached. Try again in a few minutes.' : (p.message ?? 'Nothing was restored.') }
      }
    },

    async manageSheet() {
      if (Platform.OS !== 'ios' || !configuredFor) return false
      try {
        const { default: Purchases } = await load()
        await Purchases.showManageSubscriptions()
        return true
      } catch {
        return false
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
