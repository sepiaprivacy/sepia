// The plans of the local StoreKit environment are the ones we sell: same ids, prices and levels as docs/billing.md tells
// the operator to create in App Store Connect. No account in the file.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SIZES } from '../packages/brand/src/plans.ts'
import { planName, productId } from '../packages/contracts/src/index.ts'

const text = readFileSync(join(import.meta.dirname, '../apps/app/storekit/Sepia.storekit'), 'utf8')
const file = JSON.parse(text) as { products: unknown[]; nonRenewingSubscriptions: unknown[]; subscriptionGroups: { subscriptions: { productID: string; displayPrice: string; recurringSubscriptionPeriod: string; groupNumber: number; familyShareable: boolean; introductoryOffer: unknown; adHocOffers: unknown[]; codeOffers: unknown[]; localizations: { displayName: string }[] }[] }[] }

describe('storekit/Sepia.storekit', () => {
  it('has the plan once for each number of people, in one group, more people above fewer, at our prices, with nothing else', () => {
    expect(file.products).toEqual([])
    expect(file.nonRenewingSubscriptions).toEqual([])
    expect(file.subscriptionGroups).toHaveLength(1)
    const subs = file.subscriptionGroups[0]!.subscriptions
    // More people is the higher level: that makes adding somebody an upgrade, which starts at once, and fewer a downgrade.
    const biggestFirst = [...SIZES].reverse()
    expect(subs.map((s) => [s.productID, s.groupNumber, s.recurringSubscriptionPeriod])).toEqual(biggestFirst.map((x, i) => [productId(x.people), i + 1, 'P1Y']))
    for (const [i, s] of subs.entries()) {
      const size = biggestFirst[i]!
      expect(`$${Number(s.displayPrice)}/year`).toBe(size.price)
      expect(s.localizations[0]!.displayName).toBe(planName(size.people))
      // Shared in an Apple family, one plan would be six.
      expect(s.familyShareable).toBe(false)
      expect([s.introductoryOffer, s.adHocOffers, s.codeOffers]).toEqual([null, [], []])
    }
  })

  it('names no account', () => {
    expect(text).not.toMatch(/_developerTeamID|_applicationInternalID|teamID/i)
  })
})
