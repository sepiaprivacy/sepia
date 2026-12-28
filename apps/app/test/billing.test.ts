// Sepia sells yearly plans only (docs/billing.md, "Monthly plans are not sold"). The app must not show or buy a
// package for another period, even when the store's offering contains one: an old product, a mistake in a store.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { productId, type BillingStatus } from '@sepia/contracts'
import { sizeRows } from '../src/billing/offer'
import { sizesFromPackages, yearlySize } from '../src/billing/types'

const pkg = (identifier: string, productId: string, amount: number) => ({ identifier, productId, price: `$${amount.toFixed(2)}`, amount, currency: 'USD' })
/** An offering as a store could send it by mistake: both periods, three sizes, and a package that is no plan. */
const OFFERING = [
  pkg('sepia_monthly', 'sepia_monthly', 8),
  pkg('sepia_3_yearly', 'prod_Qx73Lm', 167),
  pkg('sepia_yearly', 'sepia_yearly', 69),
  pkg('$rc_monthly', 'sepia_2:monthly', 15),
  pkg('$rc_annual', 'sepia_2:yearly', 118),
  pkg('lifetime', 'sepia_lifetime', 300),
]

/** The mistake the other way round: the yearly package of a plan with the monthly product attached to it. */
const MISLABELLED = pkg('sepia_yearly', 'sepia_monthly', 8)

describe('store packages become sizes of the one plan, yearly only', () => {
  it('reads a package as a size only when it is that size’s yearly package', () => {
    expect(OFFERING.map(yearlySize)).toEqual([null, 3, 1, null, 2, null])
    // Google Play ids and RevenueCat's own package names. Stripe's product ids say nothing: there the package does.
    expect(yearlySize({ identifier: '$rc_annual', productId: 'sepia_5:yearly' })).toBe(5)
    expect(yearlySize({ identifier: 'sepia_4_yearly', productId: 'prod_Qx74Lm' })).toBe(4)
    expect(yearlySize({ identifier: '$rc_annual', productId: 'prod_Qx74Lm' })).toBeNull()
    expect(yearlySize({ identifier: '$rc_monthly', productId: 'sepia:monthly' })).toBeNull()
    expect(yearlySize({ identifier: 'sepia_2_monthly', productId: 'sepia_2_yearly' })).toBeNull()
    // A yearly package name on a monthly product is still a monthly product.
    expect(yearlySize({ identifier: 'sepia_yearly', productId: 'sepia_monthly' })).toBeNull()
    expect(yearlySize({ identifier: 'sepia_yearly', productId: 'sepia:monthly' })).toBeNull()
    expect(yearlySize({ identifier: '$rc_annual', productId: 'sepia_2_monthly' })).toBeNull()
    // A package for two with the product for three in it: shown as one thing and charged as another, so not sold.
    expect(yearlySize({ identifier: 'sepia_2_yearly', productId: 'sepia_3_yearly' })).toBeNull()
  })

  it('has one price for each number of people, smallest first, and nothing of a monthly package', () => {
    const sizes = sizesFromPackages(OFFERING)
    expect(sizes.map((s) => [s.people, s.packageId, s.price])).toEqual([[1, 'sepia_yearly', '$69.00'], [2, '$rc_annual', '$118.00'], [3, 'sepia_3_yearly', '$167.00']])
    expect(JSON.stringify(sizes)).not.toMatch(/month|\$8\.00|\$15\.00/i)
    expect(sizesFromPackages([MISLABELLED, OFFERING[4]!]).map((s) => s.people)).toEqual([2])
    expect(sizesFromPackages(OFFERING.filter((p) => !/yearly|annual/.test(`${p.identifier} ${p.productId}`)))).toEqual([])
  })
})

describe('the bill a buyer sees before buying', () => {
  it('says the first person, what each added one costs, and the total for a year, from the store’s own prices', () => {
    expect(sizeRows(sizesFromPackages(OFFERING), true)).toEqual([
      { people: 1, total: '$69', added: null, each: null, step: null },
      { people: 2, total: '$118', added: '$49', each: '$49', step: '$49' },
      { people: 3, total: '$167', added: '$98', each: '$49', step: '$49' },
    ])
  })

  it('without a store: the published prices where they may stand, and nothing where they may not', () => {
    expect(sizeRows([], true).map((r) => [r.people, r.total, r.added, r.step])).toEqual([[1, '$69', null, null], [2, '$118', '$49', '$49'], [3, '$167', '$98', '$49'], [4, '$216', '$147', '$49'], [5, '$265', '$196', '$49'], [6, '$314', '$245', '$49'], [7, '$363', '$294', '$49'], [8, '$412', '$343', '$49'], [9, '$461', '$392', '$49'], [10, '$510', '$441', '$49']])
    expect(sizeRows([], false)).toEqual([])
  })

  it('in another currency, with uneven steps, or with no number from the store: only what is true', () => {
    const store = (list: [number, string, number | null, string | null][]) => list.map(([people, price, amount, currency]) => ({ people, price, amount, currency, packageId: 'x', productId: 'x' }))
    const uneven = sizeRows(store([[1, 'CHF 69.00', 69, 'CHF'], [2, 'CHF 109.00', 109, 'CHF'], [3, 'CHF 159.50', 159.5, 'CHF']]), false)
    expect(uneven.map((r) => r.total)).toEqual(['CHF 69', 'CHF 109', 'CHF 159.50'])
    expect(uneven[2]!.each).toBeNull() // two people at two prices: no "each"
    expect(uneven[2]!.step).toMatch(/50\.50/)
    // The account is in Canada and the phone is not: the added price is written like the total beside it.
    expect(sizeRows(store([[1, 'CA$89.00', 89, 'CAD'], [2, 'CA$139.00', 139, 'CAD']]), false)[1]).toMatchObject({ total: 'CA$139', added: 'CA$50' })
    // No numbers: the totals still stand, and no price is made up for a person.
    expect(sizeRows(store([[1, '69 kr', null, null], [2, '109 kr', null, null]]), false)[1]).toEqual({ people: 2, total: '109 kr', added: null, each: null, step: null })
    // A size that is not on sale yet is left out, and the step over it is not called one person's price.
    expect(sizeRows(store([[1, '$69.00', 69, 'USD'], [3, '$149.00', 149, 'USD']]), false)[1]).toMatchObject({ people: 3, added: '$80', step: null })
  })
})

describe('the web store provider', () => {
  const DAY = 86_400_000
  const ago = (days: number) => new Date(Date.now() - days * DAY)
  const bought: string[] = []
  const sdkPackage = (p: (typeof OFFERING)[number] & { period?: string }) => ({ identifier: p.identifier, webBillingProduct: { identifier: p.productId, normalPeriodDuration: p.period ?? null, currentPrice: { formattedPrice: p.price, amountMicros: p.amount * 1e6, currency: p.currency } } })
  let offering: ((typeof OFFERING)[number] & { period?: string })[] = OFFERING
  let subscriptions: Record<string, { isActive: boolean; store: string; purchaseDate?: Date; expiresDate?: Date | null; refundedAt?: Date | null; unsubscribeDetectedAt?: Date | null; billingIssuesDetectedAt?: Date | null }> | null = {}

  beforeEach(() => {
    bought.length = 0
    offering = OFFERING
    subscriptions = {}
    vi.unstubAllEnvs()
    vi.resetModules()
    vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_KEY', 'strp_test')
    const instance = {
      getOfferings: async () => ({ current: { availablePackages: offering.map(sdkPackage) } }),
      getCustomerInfo: async () => {
        if (!subscriptions) throw new Error('offline')
        return { subscriptionsByProductIdentifier: subscriptions }
      },
      purchase: async ({ rcPackage }: { rcPackage: { identifier: string } }) => void bought.push(rcPackage.identifier),
    }
    vi.doMock('@revenuecat/purchases-js', () => ({
      Purchases: { isConfigured: () => false, configure: () => instance },
      ErrorCode: { UserCancelledError: 1 },
      PurchasesError: class extends Error {},
    }))
  })

  const provider = async () => {
    const { createStoreProvider } = await import('../src/billing/provider.web')
    const p = createStoreProvider()!
    await p.configure('user-1')
    return p
  }

  it('buys the yearly package for the number of people, whatever else the offering holds', async () => {
    const p = await provider()
    expect((await p.offerings()).map((s) => s.price)).toEqual(['$69.00', '$118.00', '$167.00'])
    for (const people of [1, 2, 3]) expect(await p.purchase(people)).toEqual({ ok: true })
    expect(bought).toEqual(['sepia_yearly', '$rc_annual', 'sepia_3_yearly'])
  })

  it('refuses to buy when the store has only a monthly package, or a monthly product in the yearly one', async () => {
    for (const wrong of [OFFERING.filter((p) => !/yearly|annual/.test(`${p.identifier} ${p.productId}`)), [MISLABELLED]]) {
      offering = wrong
      vi.resetModules()
      expect(await (await provider()).purchase(1)).toEqual({ ok: false, cancelled: false, message: 'This plan is not available yet.' })
    }
    expect(bought).toEqual([])
  })

  it('takes only a package that Stripe charges by the year, whatever its name says', async () => {
    offering = [{ ...pkg('sepia_yearly', 'prod_Qx71Lm', 69), period: 'P1M' }, { ...pkg('sepia_2_yearly', 'prod_Qx72Lm', 109), period: 'P1Y' }]
    const p = await provider()
    expect((await p.offerings()).map((s) => s.people)).toEqual([2])
    expect(await p.purchase(1)).toMatchObject({ ok: false, message: 'This plan is not available yet.' })
  })

  it('sells with a Stripe Billing key only, and never with a sandbox key in a build for people', async () => {
    const sells = async (key: string, env: Record<string, string> = {}) => {
      vi.resetModules()
      vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_KEY', key)
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
      return (await import('../src/billing/provider.web')).createStoreProvider() !== null
    }
    expect(await sells('strp_live')).toBe(true)
    expect(await sells('strp_sb_x')).toBe(true) // on this computer
    expect(await sells('rcb_x')).toBe(false)
    expect(await sells('')).toBe(false)
    expect(await sells('strp_live', { NODE_ENV: 'production' })).toBe(true)
    expect(await sells('strp_sb_x', { NODE_ENV: 'production' })).toBe(false)
    expect(await sells('strp_sb_x', { NODE_ENV: 'production', EXPO_PUBLIC_REVENUECAT_WEB_SANDBOX: '1' })).toBe(true)
  })

  it('changing a web plan never reaches the checkout, from no size to no other, even if the screen is wrong', async () => {
    const { buyPlan } = await import('../src/billing/purchase')
    const p = await provider()
    for (const now of [1, 2, 3, 4, 5]) {
      subscriptions = { [`prod_Qx7${now}Lm`]: { isActive: true, store: 'stripe' } }
      const status = { mode: 'live', plan: 'sepia', people: now, period: 'yearly', status: 'active', source: 'web', productId: productId(now), pending: null, expiresAt: Date.now() + 9e9, graceExpiresAt: null, willRenew: true, managementUrl: 'https://billing.stripe.com/p/login/x', sandbox: false, removal: true, coveredBy: 'own', forSale: true } satisfies BillingStatus
      for (const people of [1, 2, 3, 4, 5]) {
        // Also behind a bigger plan from a code, and with a period nobody could tell.
        for (const s of [status, { ...status, period: null }, { ...status, people: 5, source: 'code' as const, bought: { plan: 'sepia' as const, people: now, period: 'yearly' as const, status: 'active' as const, source: 'web' as const, expiresAt: null, willRenew: true } }]) {
          const out = await buyPlan({ here: 'web', sync: async () => s, purchase: (n) => p.purchase(n), restore: () => p.restore(), open: async () => {}, wait: async () => {} }, people)
          expect(out!.on, out!.text).toBe(true)
        }
        // The API has not heard of the plan yet: the provider still knows.
        const none = { ...status, plan: 'free' as const, people: 0, source: null, coveredBy: null }
        const out = await buyPlan({ here: 'web', sync: async () => none, purchase: (n) => p.purchase(n), restore: () => p.restore(), open: async () => {}, wait: async () => {} }, people)
        expect(out).toMatchObject({ on: false })
      }
    }
    expect(bought).toEqual([])
  })

  it('never starts a second subscription beside one bought on the web: the SDK cannot replace it, and both would be charged', async () => {
    const p = await provider()
    for (const store of ['stripe', 'rc_billing']) {
      subscriptions = { prod_Qx71Lm: { isActive: true, store } }
      expect(await p.purchase(2)).toMatchObject({ ok: false, cancelled: false, message: expect.stringMatching(/not charged twice\. Choose Manage subscription/) })
    }
    // Not known is not the same as none.
    subscriptions = null
    expect(await p.purchase(2)).toMatchObject({ ok: false, message: expect.stringMatching(/nothing was bought/) })
    expect(bought).toEqual([])
  })

  const old = { store: 'stripe', isActive: false, purchaseDate: ago(367), expiresDate: ago(2) }

  it('nor while the renewal of the old one can still be paid: its time is up, and nobody canceled it', async () => {
    const p = await provider()
    for (const [what, sub] of [
      ['the card failed and Stripe tries again', { ...old, billingIssuesDetectedAt: ago(2) }],
      ['the renewal invoice is not paid yet', old],
      ['two months later, the longest Stripe tries', { ...old, expiresDate: ago(61), billingIssuesDetectedAt: ago(61) }],
      ['nothing says when it ended', { store: 'stripe', isActive: false }],
    ] as const) {
      subscriptions = { prod_Qx71Lm: sub }
      expect(await p.purchase(2), what).toEqual({ ok: false, cancelled: false, message: 'Nothing was bought. The payment for the renewal of your plan did not go through, and it is still being tried. Update your card on the billing page, and the plan goes on by itself. If you do not want it any more, cancel it there. Until then no other plan is sold to you here, because both would be charged. The billing page asks for the email address you used at checkout and sends a link there.' })
    }
    expect(bought).toEqual([])
    // Canceled, or past every try: in nobody's way.
    for (const sub of [{ ...old, unsubscribeDetectedAt: ago(30) }, { ...old, billingIssuesDetectedAt: ago(2), unsubscribeDetectedAt: ago(1) }, { ...old, expiresDate: ago(63) }]) {
      subscriptions = { prod_Qx71Lm: sub }
      expect(await p.purchase(2)).toEqual({ ok: true })
    }
    // People were added in the middle of the year, and the bigger plan was canceled since: the smaller one ended by the change.
    subscriptions = { prod_Qx71Lm: { ...old, purchaseDate: ago(100), expiresDate: ago(40) }, prod_Qx72Lm: { ...old, purchaseDate: ago(40), expiresDate: ago(1), unsubscribeDetectedAt: ago(20) } }
    expect(await p.purchase(2)).toEqual({ ok: true })
  })

  it('refunded and never canceled: says exactly that, and does not call it a plan they have', async () => {
    const p = await provider()
    for (const isActive of [false, true]) {
      subscriptions = { prod_Qx71Lm: { ...old, isActive, purchaseDate: ago(5), expiresDate: ago(-360), refundedAt: ago(1) } }
      expect(await p.purchase(2)).toEqual({ ok: false, cancelled: false, message: 'Nothing was bought. Your earlier plan was refunded, but its subscription is not canceled yet, and it would be charged again at its renewal. Cancel it on the billing page, or write to privacy@sepiaprivacy.com and we cancel it. After that you can choose a plan again.' })
    }
    expect(bought).toEqual([])
    subscriptions = { prod_Qx71Lm: { ...old, purchaseDate: ago(5), expiresDate: ago(-360), refundedAt: ago(1), unsubscribeDetectedAt: ago(0) } }
    expect(await p.purchase(2)).toEqual({ ok: true })
    // Refunded in an earlier year and paid for since: a plan that runs.
    subscriptions = { prod_Qx71Lm: { ...old, isActive: true, purchaseDate: ago(5), expiresDate: ago(-360), refundedAt: ago(200) } }
    expect(await p.purchase(2)).toMatchObject({ ok: false, message: expect.stringMatching(/^You have a plan bought on the web already/) })
  })
})
