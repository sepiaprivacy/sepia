import { useCallback, useEffect } from 'react'
import { Linking, Platform } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { BillingSource, BillingStatus } from '@sepia/contracts'
import { api, queryKeys, useMe } from '../api'
import { useSession } from '../auth/session'
import { config } from '../lib/config'
import { SUPPORT_EMAIL } from '../lib/links'
import { billing, bindBilling, storeAvailable, useBillingKind, useStoreState, type SizePrice } from './index'
import { billedBy, manageAt, sizeRows, sourceOn } from './offer'
import { openPurchase } from './openPurchase'
import { buyPlan, restorePlan, type Outcome, type Shop } from './purchase'
import { rules } from './rules'

export const billingKeys = { status: ['billing'] as const, offerings: (kind: string) => ['billing-offerings', kind] as const }

/** Store subscription pages, when RevenueCat has given us no management URL. */
const STORE_URL: Partial<Record<BillingSource, string>> = {
  app_store: 'https://apps.apple.com/account/subscriptions',
  play_store: 'https://play.google.com/store/account/subscriptions?package=com.sepiaprivacy.app',
}

/** Nothing gave us the address of the billing page. Link has every plan bought through it. */
const NO_BILLING_PAGE = `The billing page could not be opened. You can cancel at link.com, signed in with the email address you used at checkout, or write to ${SUPPORT_EMAIL} and we cancel it for you.`

/** Where a plan bought here can be changed: the store it was bought in. */
export const sourceHere = (): BillingSource => sourceOn(Platform.OS)

export { SOURCE_NAME, sourceAt } from './offer'

/**
 * The signed-in account's plan (from the API, which enforces it) and what can be done about it in this app. With
 * `store`, for a screen that sells: also the store's prices, one for each number of people (from RevenueCat). Only such a screen contacts a
 * store: somebody on the free audit who never looks at the plans is not made known to one.
 */
export function useBilling({ store = false }: { store?: boolean } = {}) {
  const session = useSession()
  const signedIn = session.status === 'signedIn' || (config.mock && session.status !== 'loading')
  const qc = useQueryClient()
  const me = useMe(signedIn)
  const status = useQuery({ queryKey: billingKeys.status, queryFn: () => api.billing(), enabled: signedIn, staleTime: 30_000 })
  const userId = me.data?.user?.id ?? (config.mock ? 'mock-user' : null)
  const enforced = status.data?.mode === 'live'
  /** Plans are sold, and by this build too. */
  const sellsHere = enforced && status.data!.forSale && storeAvailable

  const bind = useCallback(() => {
    // Nothing for sale: no store is contacted, whatever keys this build has.
    void bindBilling({ mode: signedIn && sellsHere ? 'live' : 'beta', userId: signedIn ? userId : null })
  }, [signedIn, sellsHere, userId])
  useEffect(() => {
    if (store && status.data) bind()
  }, [store, !!status.data, bind])

  const kind = useBillingKind()
  const connection = useStoreState()
  const offerings = useQuery({ queryKey: billingKeys.offerings(kind), queryFn: () => billing.offerings(), staleTime: 5 * 60_000 })
  const sizes: SizePrice[] = offerings.data ?? []

  /** After a purchase or restore: ask the API to re-read RevenueCat now, then show what it says. */
  const sync = useCallback(async (): Promise<BillingStatus> => {
    const s = await api.syncBilling()
    qc.setQueryData(billingKeys.status, s)
    for (const queryKey of [queryKeys.household, queryKeys.dashboard, queryKeys.peopleSearch, queryKeys.firstLetters]) void qc.invalidateQueries({ queryKey })
    return s
  }, [qc])

  const shop = (): Shop => ({
    here: sourceHere(),
    sync,
    purchase: (people) => billing.purchase(people),
    restore: () => billing.restore(),
    open: (on) => openPurchase.set(on ? userId : null),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  })
  const buy = (people: number): Promise<Outcome | null> => buyPlan(shop(), people)
  const restore = (): Promise<Outcome> => restorePlan(shop())

  /** Where this account's subscription is changed or canceled: a button, or words when it belongs to another store. */
  const managing = manageAt(status.data ? billedBy(status.data) : null, Platform.OS)
  const manage = useCallback(async () => {
    const s = status.data
    // Apple's own sheet, over the app. What was changed in it is read when it closes.
    if (s && billedBy(s) === 'app_store' && (await billing.manageSheet?.())) return void (await sync().catch(() => null))
    const url = s?.managementUrl ?? (await billing.manageUrl()) ?? (s?.source ? STORE_URL[s.source] : undefined) ?? STORE_URL[sourceHere()]
    if (!url) throw new Error(NO_BILLING_PAGE)
    await Linking.openURL(url)
    // The billing page is in another tab. What was changed there is read when the person comes back to this one.
    if (Platform.OS === 'web') globalThis.addEventListener?.('focus', () => void sync().catch(() => null), { once: true })
  }, [status.data, sync])

  const retry = useCallback(() => {
    bind()
    void offerings.refetch()
  }, [bind, offerings.refetch])

  const live = sellsHere && kind !== 'beta'
  const byCode = enforced && !status.data!.forSale && rules.codes
  return {
    signedIn,
    status: status.data ?? null,
    /** The API enforces plans, and this platform can sell them. (Known only with `store`.) */
    live,
    /** Plans are sold here, but the web may not start a purchase now. What somebody has can still be managed. */
    closed: sellsHere && Platform.OS === 'web' && !!status.data!.webClosed,
    /** The API enforces plans and none can be bought anywhere yet: only an access code gives one. */
    byCode,
    /** In this app a plan can neither be bought nor unlocked: nothing may look as if it could. */
    shut: enforced && !sellsHere && !rules.codes,
    /** This app sells plans, and the store did not answer or has no price: say so, and offer to try again. */
    unreachable: store && sellsHere && (connection === 'failed' || (connection === 'ready' && !offerings.isFetching && !sizes.length)),
    kind,
    /** What the store sells: one entry for each number of people. */
    sizes,
    /** The prices this app may show, one for each number of people: the store's, else the published ones where those may stand. */
    prices: sizeRows(live ? sizes : [], rules.publishedPrices),
    loading: offerings.isLoading || (signedIn && status.isLoading) || (store && sellsHere && (connection === 'off' || connection === 'connecting')),
    sync,
    buy,
    restore,
    retry,
    manage,
    managing,
  }
}
