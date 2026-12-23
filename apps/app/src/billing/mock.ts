// Mock mode's fake store (EXPO_PUBLIC_MOCK_BILLING=live, or `?billing=live` on the web): the plan screens run against
// localized-looking prices and a purchase changes the mock account's plan. Charges nothing, contacts nothing.

import { mockBillingPurchase } from '../api/mock'
import { plansFromPackages, type BillingProvider } from './types'

const PACKAGES = [
  { identifier: 'sepia_yearly', productId: 'sepia_yearly', price: '$69.00' },
  { identifier: 'family_yearly', productId: 'family_yearly', price: '$149.00' },
]

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const mockStoreBilling: BillingProvider = {
  kind: 'mock',
  async configure() {},
  async offerings() {
    await wait(150)
    return plansFromPackages(PACKAGES)
  },
  async purchase(planId) {
    if (planId === 'free') return { ok: true }
    await wait(600)
    await mockBillingPurchase(planId)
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
