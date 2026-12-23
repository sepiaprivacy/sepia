// Sepia sells yearly plans only (docs/billing.md, "Monthly plans are not sold"). The app must not show or buy a
// package for another period, even when the store's offering contains one: an old product, a mistake in a store.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { plansFromPackages, yearlyPlan } from '../src/billing/types'

/** An offering as a store could send it by mistake: both periods of both plans, and a package that is no plan. */
const OFFERING = [
  { identifier: 'sepia_monthly', productId: 'sepia_monthly', price: '$8.00' },
  { identifier: 'sepia_yearly', productId: 'sepia_yearly', price: '$69.00' },
  { identifier: '$rc_monthly', productId: 'family:monthly', price: '$15.00' },
  { identifier: '$rc_annual', productId: 'family:yearly', price: '$149.00' },
  { identifier: 'lifetime', productId: 'sepia_lifetime', price: '$300.00' },
]

/** The mistake the other way round: the yearly package of a plan with the monthly product attached to it. */
const MISLABELLED = { identifier: 'sepia_yearly', productId: 'sepia_monthly', price: '$8.00' }

describe('store packages become plans, yearly only', () => {
  it('reads a package as a plan only when it is that plan’s yearly package', () => {
    expect(OFFERING.map(yearlyPlan)).toEqual([null, 'sepia', null, 'family', null])
    // Google Play ids and RevenueCat's own package names.
    expect(yearlyPlan({ identifier: '$rc_annual', productId: 'sepia:yearly' })).toBe('sepia')
    expect(yearlyPlan({ identifier: '$rc_monthly', productId: 'sepia:monthly' })).toBeNull()
    expect(yearlyPlan({ identifier: 'family_monthly', productId: 'family_yearly' })).toBeNull()
    // A yearly package name on a monthly product is still a monthly product.
    expect(yearlyPlan({ identifier: 'sepia_yearly', productId: 'sepia_monthly' })).toBeNull()
    expect(yearlyPlan({ identifier: 'sepia_yearly', productId: 'sepia:monthly' })).toBeNull()
    expect(yearlyPlan({ identifier: '$rc_annual', productId: 'family_monthly' })).toBeNull()
  })

  it('shows the yearly price of each plan and nothing of a monthly package', () => {
    const plans = plansFromPackages(OFFERING)
    expect(plans.map((p) => [p.id, p.yearly?.packageId ?? null, p.priceNow])).toEqual([
      ['free', null, '$0'],
      ['sepia', 'sepia_yearly', '$69.00/year'],
      ['family', '$rc_annual', '$149.00/year'],
    ])
    expect(JSON.stringify(plans)).not.toMatch(/month|\$8\.00|\$15\.00/i)
  })

  it('shows no price for a yearly package that carries a monthly product', () => {
    const plans = plansFromPackages([MISLABELLED, OFFERING[3]!])
    expect(plans.map((p) => [p.id, p.yearly?.packageId ?? null, p.priceNow])).toEqual([
      ['free', null, '$0'],
      ['sepia', null, null],
      ['family', '$rc_annual', '$149.00/year'],
    ])
    expect(JSON.stringify(plans)).not.toMatch(/month|\$8\.00/i)
  })

  it('sells nothing for a plan whose only package is monthly', () => {
    const plans = plansFromPackages(OFFERING.filter((p) => !/yearly|annual/.test(`${p.identifier} ${p.productId}`)))
    expect(plans.map((p) => p.yearly)).toEqual([null, null, null])
    expect(plans.map((p) => p.priceNow)).toEqual(['$0', null, null])
  })
})

describe('the web store provider', () => {
  const bought: string[] = []
  const sdkPackage = (p: (typeof OFFERING)[number]) => ({ identifier: p.identifier, webBillingProduct: { identifier: p.productId, currentPrice: { formattedPrice: p.price } } })
  let offering = OFFERING

  beforeEach(() => {
    bought.length = 0
    offering = OFFERING
    vi.resetModules()
    vi.stubEnv('EXPO_PUBLIC_REVENUECAT_WEB_KEY', 'rcb_test')
    const instance = {
      getOfferings: async () => ({ current: { availablePackages: offering.map(sdkPackage) } }),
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

  it('buys the yearly package of the plan, whatever else the offering holds', async () => {
    const p = await provider()
    expect((await p.offerings()).map((plan) => plan.yearly?.price ?? null)).toEqual([null, '$69.00', '$149.00'])
    expect(await p.purchase('sepia')).toEqual({ ok: true })
    expect(await p.purchase('family')).toEqual({ ok: true })
    expect(bought).toEqual(['sepia_yearly', '$rc_annual'])
  })

  it('refuses to buy when the store has only a monthly package for the plan', async () => {
    offering = OFFERING.filter((p) => !/yearly|annual/.test(`${p.identifier} ${p.productId}`))
    const p = await provider()
    expect(await p.purchase('sepia')).toEqual({ ok: false, cancelled: false, message: 'This plan is not available yet.' })
    expect(bought).toEqual([])
  })

  it('refuses to buy a monthly product that sits in the plan’s yearly package', async () => {
    offering = [MISLABELLED, OFFERING[3]!]
    const p = await provider()
    expect((await p.offerings()).map((plan) => plan.priceNow)).toEqual(['$0', null, '$149.00/year'])
    expect(await p.purchase('sepia')).toEqual({ ok: false, cancelled: false, message: 'This plan is not available yet.' })
    expect(await p.purchase('family')).toEqual({ ok: true })
    expect(bought).toEqual(['$rc_annual'])
  })
})
