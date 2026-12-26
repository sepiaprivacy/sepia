// Buying and restoring on a phone: what the person is told in every way it can end, and that the API alone decides
// what is on. The store and the API are stand-ins.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingStatus } from '@sepia/contracts'

const disk = new Map<string, unknown>()
const phone = vi.hoisted(() => ({ os: 'ios' }))
vi.mock('react-native', () => ({ Platform: { get OS() { return phone.os } } }))
vi.mock('../src/lib/storage', () => ({ kv: { get: async (k: string) => disk.get(k) ?? null, set: async (k: string, v: unknown) => void disk.set(k, v), remove: async (k: string) => void disk.delete(k) } }))

import { openPurchase } from '../src/billing/openPurchase'
import { purchaseProblem } from '../src/billing/problems'
import { buyPlan, CONFIRMING, PENDING, restorePlan, TEST_ONLY, type Shop } from '../src/billing/purchase'
import type { PurchaseResult, RestoreResult } from '../src/billing/types'

const DAY = 86_400_000
const status = (over: Partial<BillingStatus> = {}): BillingStatus => ({ mode: 'live', plan: 'free', period: null, status: 'none', source: null, productId: null, pending: null, expiresAt: null, graceExpiresAt: null, willRenew: false, managementUrl: null, sandbox: false, removal: false, coveredBy: null, forSale: true, ...over })
const bought = (plan: 'sepia' | 'family', over: Partial<BillingStatus> = {}) => status({ plan, period: 'yearly', status: 'active', source: 'app_store', expiresAt: Date.now() + 365 * DAY, willRenew: true, removal: true, coveredBy: 'own', ...over })

/** `api`: its answers in order; the last one repeats. */
function shop(api: (BillingStatus | Error)[], result: PurchaseResult = { ok: true }, restored: RestoreResult = { ok: true, active: false }) {
  const log = { bought: [] as string[], open: [] as boolean[], waited: 0, syncs: 0 }
  const s: Shop = {
    here: 'app_store',
    sync: async () => {
      const a = api[Math.min(log.syncs++, api.length - 1)]!
      if (a instanceof Error) throw a
      return a
    },
    purchase: async (id) => (log.bought.push(id), result),
    restore: async () => restored,
    open: async (on) => void log.open.push(on),
    wait: async (ms) => void (log.waited += ms),
  }
  return { s, log }
}

describe('buying a plan', () => {
  it('is on when the API says so, also when RevenueCat needs a moment', async () => {
    const { s, log } = shop([status(), status(), status(), bought('sepia')])
    expect(await buyPlan(s, 'sepia')).toEqual({ tone: 'brand', text: 'Sepia Privacy is on.', on: true, plan: 'sepia' })
    expect(log.bought).toEqual(['sepia'])
    expect(log.open).toEqual([true, false])
    expect(log.waited).toBeGreaterThan(0)
  })

  it('never says a plan is on because the store said so: it stops waiting, and looks again at the next start', async () => {
    const { s, log } = shop([status()])
    expect(await buyPlan(s, 'sepia')).toEqual({ tone: 'brand', text: CONFIRMING, on: false, plan: 'free' })
    expect(log.open).toEqual([true])
    // The same when the API cannot be reached after the purchase.
    const down = shop([status(), new Error('offline')])
    expect(await buyPlan(down.s, 'sepia')).toMatchObject({ text: CONFIRMING, on: false })
  })

  it('asks the API before any money moves, and buys nothing that would charge twice', async () => {
    for (const [before, on] of [[bought('sepia'), true], [bought('sepia', { source: 'web' }), true], [status({ removal: true, coveredBy: 'household' }), true], [bought('family', { pending: { plan: 'sepia', period: 'yearly' } }), false]] as const) {
      const { s, log } = shop([before])
      const out = await buyPlan(s, 'sepia')
      expect(out).toMatchObject({ on })
      expect(log.bought, out!.text).toEqual([])
      expect(log.open).toEqual([])
    }
    const elsewhere = shop([bought('sepia', { source: 'play_store' })])
    expect((await buyPlan(elsewhere.s, 'family'))!.text).toMatch(/not charged twice/)
    expect(elsewhere.log.bought).toEqual([])
    // The API is not there: nothing is bought blindly.
    const down = shop([new Error('Can’t reach Sepia.')])
    await expect(buyPlan(down.s, 'sepia')).rejects.toThrow('Can’t reach Sepia.')
    expect(down.log.bought).toEqual([])
  })

  it('an upgrade waits for Family; a downgrade says when it starts and what stays until then', async () => {
    expect(await buyPlan(shop([bought('sepia'), bought('sepia'), bought('family')]).s, 'family')).toMatchObject({ text: 'Sepia Family is on.', on: true })
    const end = Date.UTC(2027, 5, 1, 12)
    const family = bought('family', { expiresAt: end })
    const { s, log } = shop([family, family, { ...family, pending: { plan: 'sepia', period: 'yearly' } }])
    expect((await buyPlan(s, 'sepia'))!.text).toBe('Sepia Privacy starts when your plan renews on June 1, 2027. Until then Sepia Family stays on.')
    // It waited for the news of the change, which comes by webhook, and no longer.
    expect(log.syncs).toBe(3)
  })

  it('names the plan that is on, when the store account had a bigger one from another Sepia account', async () => {
    const out = (await buyPlan(shop([status(), bought('family')]).s, 'sepia'))!
    expect(out).toMatchObject({ on: true, plan: 'family' })
    expect(out.text).toMatch(/^Sepia Family is on\. The store says you had it already/)
  })

  it('a plan from a code is not mistaken for the one just bought', async () => {
    const code = status({ plan: 'sepia', status: 'active', source: 'code', expiresAt: Date.now() + DAY, coveredBy: 'own' })
    const { s, log } = shop([code, code, bought('sepia')])
    expect(await buyPlan(s, 'sepia')).toMatchObject({ on: true })
    expect(log.syncs).toBe(3)
  })

  it('bought behind a bigger plan from a code: it waits for the purchase itself, then says both', async () => {
    const code = status({ plan: 'family', status: 'active', source: 'code', expiresAt: Date.UTC(2099, 2, 25, 12), coveredBy: 'own' })
    const both = { ...code, bought: { plan: 'sepia' as const, period: 'yearly' as const, status: 'active' as const, source: 'app_store' as const, expiresAt: Date.now() + 365 * DAY, willRenew: true } }
    const { s, log } = shop([code, code, both])
    expect(await buyPlan(s, 'sepia')).toEqual({ tone: 'brand', text: 'You bought Sepia Privacy. Sepia Family stays on, free, until March 25, 2099.', on: true, plan: 'family' })
    expect(log.syncs).toBe(3)
    // Pressed once more, on a page that is hours old: nothing is bought twice.
    const again = shop([both])
    expect(await buyPlan(again.s, 'sepia')).toMatchObject({ on: true })
    expect(again.log.bought).toEqual([])
    expect((await restorePlan(shop([both], { ok: true }, { ok: true, active: true }).s)).text).toBe('Restored: Sepia Privacy.')
  })

  it('closed sheet: nothing happened, nothing is said, nothing is remembered', async () => {
    const { s, log } = shop([status()], { ok: false, cancelled: true })
    expect(await buyPlan(s, 'sepia')).toBeNull()
    expect(log.open).toEqual([true, false])
  })

  it('waiting for an approval: said, and remembered for the next start', async () => {
    const { s, log } = shop([status()], purchaseProblem('20', 'ios'))
    expect(await buyPlan(s, 'sepia')).toEqual({ tone: 'brand', text: PENDING, on: false, plan: 'free' })
    expect(log.open).toEqual([true])
  })

  it('a connection lost in between: found if the API has it, otherwise no promise and no second purchase', async () => {
    expect(await buyPlan(shop([status(), bought('sepia')], purchaseProblem('10', 'ios')).s, 'sepia')).toMatchObject({ on: true })
    const { s, log } = shop([status()], purchaseProblem('10', 'ios'))
    const out = (await buyPlan(s, 'sepia'))!
    expect(out).toMatchObject({ tone: 'warn', on: false })
    expect(out.text).toMatch(/If you were charged, the plan starts by itself/)
    expect(log.open).toEqual([true])
  })

  it('a tester is told that nobody was charged and nothing is on', async () => {
    const test = status({ sandbox: true, status: 'expired', source: 'app_store', expiresAt: Date.now() + DAY })
    expect(await buyPlan(shop([status(), test]).s, 'sepia')).toEqual({ tone: 'warn', text: TEST_ONLY, on: false, plan: 'free' })
  })
})

describe('what went wrong, in words', () => {
  it('promises that nothing was charged only when that is certain, and shows no developer’s message', () => {
    for (const code of ['0', '8', '10', '12', '16', '35']) {
      const p = purchaseProblem(code, 'ios')
      expect(p, code).toMatchObject({ cancelled: false, unsure: true })
      expect(p.message, code).toMatch(/If you were charged/)
      expect(p.message, code).not.toMatch(/[Nn]othing was charged/)
    }
    expect(purchaseProblem('1', 'ios')).toEqual({ ok: false, cancelled: true })
    expect(purchaseProblem('20', 'ios')).toMatchObject({ pending: true })
    expect(purchaseProblem('6', 'ios').message).toMatch(/Restore purchases/)
    expect(purchaseProblem('7', 'android').message).toMatch(/Google account belongs to another Sepia account/)
    expect(purchaseProblem(undefined, 'ios').message).toBe('The purchase did not go through.')
    for (let c = 0; c <= 42; c++) expect(purchaseProblem(String(c), 'ios').message ?? '').not.toMatch(/error|receipt|sdk|undefined/i)
  })
})

describe('restoring', () => {
  it('says what the API found, not what the phone believes', async () => {
    expect(await restorePlan(shop([bought('family')], { ok: true }, { ok: true, active: true }).s)).toEqual({ tone: 'brand', text: 'Restored: Sepia Family.', on: true, plan: 'family' })
    expect((await restorePlan(shop([status()]).s)).text).toBe('No purchase was found for this account.')
    expect((await restorePlan(shop([status()], { ok: true }, { ok: true, active: true }).s)).text).toBe(CONFIRMING)
    expect((await restorePlan(shop([status()], { ok: true }, { ok: false, message: 'Nothing was restored.' }).s)).tone).toBe('danger')
  })
})

describe('a purchase that is still open', () => {
  beforeEach(() => disk.clear())
  it('is looked for by the account that started it, for two weeks, and by nobody else', async () => {
    await openPurchase.set('user-a')
    expect(await openPurchase.for('user-b')).toBe(false)
    expect(await openPurchase.for('user-a')).toBe(true)
    vi.useFakeTimers({ now: Date.now() + 15 * DAY })
    try {
      expect(await openPurchase.for('user-a')).toBe(false)
      expect(disk.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the phone’s store provider', () => {
  const calls: unknown[][] = []
  const state = { active: {} as Record<string, unknown>, fail: null as { code?: string; userCancelled?: boolean } | null, subs: {} as Record<string, unknown>, configured: false }
  let listener: (info: unknown) => void = () => {}
  const note = (name: string) => async (...a: unknown[]) => void calls.push([name, ...a])
  const info = () => ({ entitlements: { active: state.active }, subscriptionsByProductIdentifier: state.subs, managementURL: null })
  const pkg = (id: string) => ({ identifier: id, product: { identifier: phone.os === 'android' ? id.replace('_', ':') : id, priceString: '$69.00' } })

  const provider = async (os = 'ios') => {
    phone.os = os
    vi.resetModules()
    vi.stubEnv('EXPO_PUBLIC_REVENUECAT_IOS_KEY', 'appl_test')
    vi.stubEnv('EXPO_PUBLIC_REVENUECAT_ANDROID_KEY', 'goog_test')
    vi.doMock('react-native-purchases', () => ({
      default: {
        isConfigured: async () => state.configured,
        configure: (o: unknown) => ((state.configured = true), void calls.push(['configure', o])),
        setLogLevel: note('setLogLevel'),
        setProxyURL: note('setProxyURL'),
        logIn: note('logIn'),
        logOut: note('logOut'),
        invalidateCustomerInfoCache: note('invalidate'),
        addCustomerInfoUpdateListener: (l: typeof listener) => (listener = l),
        getCustomerInfo: async () => info(),
        getOfferings: async () => ({ current: { availablePackages: [pkg('sepia_yearly'), pkg('family_yearly')] } }),
        purchasePackage: async (p: { identifier: string }, _u: unknown, change: unknown) => {
          calls.push(['purchase', p.identifier, change])
          if (state.fail) throw state.fail
        },
        restorePurchases: async () => info(),
      },
      LOG_LEVEL: { ERROR: 'ERROR' },
      STORE_REPLACEMENT_MODE: { CHARGE_PRORATED_PRICE: 'prorated', DEFERRED: 'deferred' },
      PURCHASES_ERROR_CODE: { PURCHASE_CANCELLED_ERROR: '1', PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR: '5' },
    }))
    const { createStoreProvider } = await import('../src/billing/provider.native')
    return createStoreProvider()!
  }
  beforeEach(() => {
    calls.length = 0
    Object.assign(state, { active: {}, fail: null, subs: {}, configured: false })
  })

  it('tells RevenueCat the account id and nothing else, and logs no purchase', async () => {
    const p = await provider()
    await p.configure('user-a')
    expect(calls).toEqual([['setLogLevel', 'ERROR'], ['configure', { apiKey: 'appl_test', appUserID: 'user-a', automaticDeviceIdentifierCollectionEnabled: false, diagnosticsEnabled: false }]])
  })

  it('another person on the same phone: their own id, and never an anonymous one in between', async () => {
    const p = await provider()
    for (const id of ['user-a', 'user-a', 'user-b']) await p.configure(id)
    expect(calls.map((c) => c[0])).toEqual(['setLogLevel', 'configure', 'logIn'])
    expect(calls.at(-1)).toEqual(['logIn', 'user-b'])
  })

  it('reports what the store knows, whenever it changes', async () => {
    const p = await provider()
    const heard: string[] = []
    p.watch!((plan) => heard.push(plan))
    await p.configure('user-a')
    state.active = { sepia: {} }
    listener(info())
    state.active = { sepia: {}, family: {} }
    listener(info())
    expect(heard).toEqual(['sepia', 'family'])
  })

  it('Google Play: an upgrade replaces the old plan now, a downgrade at the renewal, and only its own plans are replaced', async () => {
    const p = await provider('android')
    await p.configure('user-a')
    const sub = (id: string, store = 'PLAY_STORE') => ({ [id]: { productIdentifier: id, isActive: true, store } })
    state.subs = sub('sepia')
    await p.purchase('family')
    state.subs = sub('family:yearly')
    await p.purchase('sepia')
    state.subs = sub('sepia_yearly', 'APP_STORE')
    await p.purchase('family')
    expect(calls.filter((c) => c[0] === 'purchase')).toEqual([
      ['purchase', 'family_yearly', { oldProductIdentifier: 'sepia', replacementMode: 'prorated' }],
      ['purchase', 'sepia_yearly', { oldProductIdentifier: 'family', replacementMode: 'deferred' }],
      ['purchase', 'family_yearly', null],
    ])
  })

  it('turns the SDK’s errors into our words', async () => {
    const p = await provider()
    await p.configure('user-a')
    state.fail = { userCancelled: true, code: '1' }
    expect(await p.purchase('sepia')).toEqual({ ok: false, cancelled: true })
    state.fail = { code: '20' }
    expect(await p.purchase('sepia')).toMatchObject({ pending: true })
  })
})
