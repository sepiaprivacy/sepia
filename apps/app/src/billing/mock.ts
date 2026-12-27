// Mock mode's fake store (EXPO_PUBLIC_MOCK_BILLING=live, or `?billing=live` on the web): the plan screens run against
// localized-looking prices and a purchase changes the mock account's plan. Charges nothing, contacts nothing.

import { mockBillingPurchase } from '../api/mock'
import { productId } from '@sepia/contracts'
import { PLAN_SIZES, planPriceUsd } from '@sepia/core'
import { sizesFromPackages, type BillingProvider } from './types'

const PACKAGES = PLAN_SIZES.map((people) => ({ identifier: productId(people), productId: productId(people), price: `$${planPriceUsd(people)}.00`, amount: planPriceUsd(people), currency: 'USD' }))

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const mockStoreBilling: BillingProvider = {
  kind: 'mock',
  async configure() {},
  async offerings() {
    await wait(150)
    return sizesFromPackages(PACKAGES)
  },
  async purchase(people) {
    await wait(600)
    await mockBillingPurchase(people)
    return { ok: true }
  },
  async restore() {
    await wait(400)
    return { ok: true, active: false }
  },
  async manageUrl() {
    return null
  },
}
