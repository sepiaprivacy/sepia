import { useCallback, useEffect } from 'react'
import { Linking, Platform } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { BillingSource, BillingStatus } from '@sepia/contracts'
import { api, useMe } from '../api'
import { useSession } from '../auth/session'
import { config } from '../lib/config'
import { billing, bindBilling, useBillingKind, type Plan } from './index'

export const billingKeys = { status: ['billing'] as const, offerings: (kind: string) => ['billing-offerings', kind] as const }

/** Store subscription pages, when RevenueCat has given us no management URL. */
const STORE_URL: Partial<Record<BillingSource, string>> = {
  app_store: 'https://apps.apple.com/account/subscriptions',
  play_store: 'https://play.google.com/store/account/subscriptions?package=com.sepiaprivacy.app',
}

/** Where a plan bought here can be changed: the store it was bought in. */
export function sourceHere(): BillingSource {
  return Platform.OS === 'ios' ? 'app_store' : Platform.OS === 'android' ? 'play_store' : 'web'
}

export const SOURCE_NAME: Record<BillingSource, string> = { app_store: 'the App Store', play_store: 'Google Play', web: 'the Sepia Privacy website', promotional: 'Sepia', code: 'Sepia', other: 'the store you bought it in' }
/** "in the App Store", "on the Sepia Privacy website": where a plan is changed or canceled. */
export const sourceAt = (s: BillingSource): string => `${s === 'web' ? 'on' : 'in'} ${SOURCE_NAME[s]}`

/**
 * The signed-in account's plan (from the API, which enforces it), the store's plans and prices (from RevenueCat), and
 * the actions around them. Binds the billing provider to the API's mode and the user id as soon as both are known.
 */
export function useBilling() {
  const session = useSession()
  const signedIn = session.status === 'signedIn' || (config.mock && session.status !== 'loading')
  const qc = useQueryClient()
  const me = useMe(signedIn)
  const status = useQuery({ queryKey: billingKeys.status, queryFn: () => api.billing(), enabled: signedIn, staleTime: 30_000 })
  const userId = me.data?.user?.id ?? (config.mock ? 'mock-user' : null)

  useEffect(() => {
    // Nothing for sale: no store is contacted, whatever keys this build has.
    void bindBilling({ mode: signedIn && status.data?.forSale ? status.data.mode : 'beta', userId: signedIn ? userId : null })
  }, [signedIn, status.data?.mode, status.data?.forSale, userId])

  const kind = useBillingKind()
  const offerings = useQuery({ queryKey: billingKeys.offerings(kind), queryFn: () => billing.offerings(), staleTime: 5 * 60_000 })

  /** After a purchase or restore: ask the API to re-read RevenueCat now, then show what it says. */
  const sync = useCallback(async (): Promise<BillingStatus> => {
    const s = await api.syncBilling()
    qc.setQueryData(billingKeys.status, s)
    void qc.invalidateQueries({ queryKey: ['household'] })
    return s
  }, [qc])

  const manage = useCallback(async () => {
    const s = status.data
    const url = s?.managementUrl ?? (await billing.manageUrl()) ?? (s?.source ? STORE_URL[s.source] : undefined) ?? STORE_URL[sourceHere()]
    if (url) await Linking.openURL(url)
  }, [status.data])

  const plans: Plan[] = offerings.data ?? []
  return {
    signedIn,
    status: status.data ?? null,
    /** The API enforces plans, and this platform can sell them. */
    live: status.data?.mode === 'live' && status.data.forSale && kind !== 'beta',
    /** The API enforces plans and none can be bought anywhere yet: only an access code gives one. */
    byCode: status.data?.mode === 'live' && !status.data.forSale,
    kind,
    plans,
    loading: offerings.isLoading || (signedIn && status.isLoading),
    sync,
    manage,
  }
}
