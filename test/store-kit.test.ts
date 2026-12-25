// The plans of the local StoreKit environment are the ones we sell: same ids, prices and levels as docs/billing.md tells
// the operator to create in App Store Connect. No account in the file.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLANS } from '../packages/brand/src/plans.ts'
import { PRODUCTS } from '../packages/contracts/src/index.ts'

const text = readFileSync(join(import.meta.dirname, '../apps/app/storekit/Sepia.storekit'), 'utf8')
const file = JSON.parse(text) as { products: unknown[]; nonRenewingSubscriptions: unknown[]; subscriptionGroups: { subscriptions: { productID: string; displayPrice: string; recurringSubscriptionPeriod: string; groupNumber: number; familyShareable: boolean; introductoryOffer: unknown; adHocOffers: unknown[]; codeOffers: unknown[]; localizations: { displayName: string }[] }[] }[] }

describe('storekit/Sepia.storekit', () => {
  it('has the two yearly plans in one group, Family above Sepia, at our prices, with nothing else', () => {
    expect(file.products).toEqual([])
    expect(file.nonRenewingSubscriptions).toEqual([])
    expect(file.subscriptionGroups).toHaveLength(1)
    const subs = file.subscriptionGroups[0]!.subscriptions
    expect(subs.map((s) => [s.productID, s.groupNumber, s.recurringSubscriptionPeriod])).toEqual([
      [PRODUCTS.family.yearly, 1, 'P1Y'],
      [PRODUCTS.sepia.yearly, 2, 'P1Y'],
    ])
    for (const s of subs) {
      const plan = PLANS.find((p) => PRODUCTS[p.id as 'sepia' | 'family']?.yearly === s.productID)!
      expect(`$${Number(s.displayPrice)}/year`).toBe(plan.price)
      expect(s.localizations[0]!.displayName).toBe(plan.name)
      // Shared in an Apple family, one plan would be six.
      expect(s.familyShareable).toBe(false)
      expect([s.introductoryOffer, s.adHocOffers, s.codeOffers]).toEqual([null, [], []])
    }
  })

  it('names no account', () => {
    expect(text).not.toMatch(/_developerTeamID|_applicationInternalID|teamID/i)
  })
})
