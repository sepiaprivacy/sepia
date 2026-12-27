// iOS and Android: RevenueCat over StoreKit and Google Play Billing (react-native-purchases). Needs a development or
// store build: Expo Go has no store access (the SDK then runs in its preview mode, which cannot charge anyone).
// Without EXPO_PUBLIC_REVENUECAT_IOS_KEY / _ANDROID_KEY this returns null and the app stays on the beta provider.

import { Platform } from 'react-native'
import type { CustomerInfo, PurchasesPackage } from 'react-native-purchases'
import { entitledPeople, productPlan } from '@sepia/contracts'
import { config } from '../lib/config'
import { settleNote } from './offer'
import { inTheWay } from './open'
import { purchaseProblem } from './problems'
import { sizesFromPackages, yearlySize, type BillingProvider } from './types'

const API_KEY = Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY : Platform.OS === 'android' ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY : undefined

/** Where people manage store subscriptions when RevenueCat has no URL for them yet. */
const STORE_MANAGE_URL = Platform.OS === 'ios' ? 'https://apps.apple.com/account/subscriptions' : 'https://play.google.com/store/account/subscriptions?package=com.sepiaprivacy.app'

/** How many people the plan the store knows is for. 0: no plan. */
const storePeople = (info: CustomerInfo): number => entitledPeople(Object.keys(info.entitlements.active)) ?? 0

export function createStoreProvider(): BillingProvider | null {
  if (!API_KEY) return null
  const apiKey = API_KEY
  // Loaded on first use, so the native module is never touched in builds or modes that do not bill.
  let sdk: Promise<typeof import('react-native-purchases')> | null = null
  const load = () => (sdk ??= import('react-native-purchases'))
  let configuredFor: string | null = null
  let listener: ((people: number) => void) | null = null
  /** The yearly package for each number of people: the only ones the app buys. */
  const packages = new Map<number, PurchasesPackage>()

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
        Purchases.addCustomerInfoUpdateListener((info) => listener?.(storePeople(info)))
      }
      configuredFor = userId
    },

    async offerings() {
      const { default: Purchases } = await load()
      const offerings = await Purchases.getOfferings()
      packages.clear()
      const list = (offerings.current?.availablePackages ?? []).map((p) => {
        const pkg = { identifier: p.identifier, productId: p.product.identifier, price: p.product.priceString, amount: p.product.price ?? null, currency: p.product.currencyCode ?? null }
        const people = yearlySize(pkg)
        if (people) packages.set(people, p)
        return pkg
      })
      return sizesFromPackages(list)
    },

    async purchase(people) {
      const mod = await load()
      const Purchases = mod.default
      try {
        if (!packages.size) await provider.offerings()
      } catch {
        return { ok: false, cancelled: false, message: 'The store could not be reached. Nothing was charged. Try again in a few minutes.' }
      }
      try {
        const pkg = packages.get(people)
        if (!pkg) return purchaseProblem(mod.PURCHASES_ERROR_CODE.PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR, Platform.OS)
        // Google Play keeps two subscriptions side by side unless told to replace one. (On iOS all sizes sit in
        // one subscription group, so StoreKit replaces the old one itself.)
        let change: { oldProductIdentifier: string; replacementMode: (typeof mod.STORE_REPLACEMENT_MODE)[keyof typeof mod.STORE_REPLACEMENT_MODE] } | null = null
        if (Platform.OS === 'android') {
          // Read now, not from the cache, and only what Google Play sold: it cannot replace another store's plan.
          await Purchases.invalidateCustomerInfoCache()
          const info = await Purchases.getCustomerInfo()
          const mine = Object.values(info.subscriptionsByProductIdentifier).filter((s) => s.store === 'PLAY_STORE' && productPlan(s.productIdentifier))
          // On account hold: it gives nothing, cannot be replaced, and comes back when the card works again.
          if (inTheWay(mine) === 'unpaid') return { ok: false, cancelled: false, message: `Nothing was bought. ${settleNote({ why: 'unpaid', source: 'play_store' }, 'play_store')}` }
          const old = mine.find((s) => s.isActive)
          if (old) {
            const up = people > productPlan(old.productIdentifier)!.people
            // More people: now, for the difference. Fewer, or another period: at the renewal.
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
        return { ok: true, active: storePeople(await Purchases.restorePurchases()) > 0 }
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
