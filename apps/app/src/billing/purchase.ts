// Buying and restoring, from the press of the button to what the person is told. The store takes the money, the API
// decides what is on: nothing here turns a plan on, it asks the API until it knows. Used by every screen that sells.

import type { BillingSource, BillingStatus } from '@sepia/contracts'
import { longDate } from '../lib/format'
import { buys, nameOf, paidPeople, planStep, settleNote, toSettle, WEB_CLOSED } from './offer'
import type { PurchaseResult, RestoreResult } from './types'

export interface Outcome {
  tone: 'brand' | 'warn' | 'danger'
  text: string
  /** The plan is on: a screen can go on to the next step. */
  on: boolean
  /** The size of the plan the API had when this was said (0: none). Once it says another, these words are old: do not show them. */
  people?: number
}

export interface Shop {
  here: BillingSource
  /** The API's answer after reading RevenueCat again. */
  sync(): Promise<BillingStatus>
  purchase(people: number): Promise<PurchaseResult>
  restore(): Promise<RestoreResult>
  /** A purchase was started and its end is not known yet: remembered on the phone, so the next start looks again. */
  open(on: boolean): Promise<void>
  wait(ms: number): Promise<void>
}

/** RevenueCat knows a purchase a moment after the store does. About 20 seconds in all, then the person is let go. */
const TRIES_MS = [0, 1500, 3000, 6000, 10_000]

export const PENDING = 'Your purchase is waiting for approval. The plan starts by itself once it is approved, and you can close the app until then.'
export const CONFIRMING = 'Your purchase is being confirmed. The plan starts by itself in a few minutes, and you can close the app.'
export const TEST_ONLY = 'This was a test purchase. Nobody was charged, and it does not turn on a plan here.'

/** The plan that was bought is what the API says this account pays for. One from a code is not it, however big. */
const has = (s: BillingStatus, people: number): boolean => paidPeople(s) >= people

/** Bought with a tester's account and still running, on a service where that is no plan (docs/billing.md "Test purchases"). */
const testOnly = (s: BillingStatus): boolean => s.sandbox && !s.people && (s.expiresAt ?? 0) > Date.now()

/** Null: the person closed the payment sheet. Nothing happened and nothing needs saying. */
export async function buyPlan(shop: Shop, people: number): Promise<Outcome | null> {
  let last: BillingStatus | null = null
  const out = await buySteps({ ...shop, sync: async () => (last = await shop.sync()) }, people)
  return out && { ...out, people: (last as BillingStatus | null)?.people }
}

async function buySteps(shop: Shop, people: number): Promise<Outcome | null> {
  // Asked again before any money moves: this screen may be hours old, and the plan bought on another device since.
  const before = await shop.sync()
  const step = planStep(people, before, { here: shop.here, sellable: true })
  if (!buys(step)) {
    if (step === 'covered') return { tone: 'brand', text: 'Your household’s plan covers you already. Nothing was bought.', on: true }
    if (step === 'pending') return { tone: 'brand', text: `${nameOf(people)} starts at your next renewal. Nothing more was bought.`, on: false }
    const open = paidPeople(before) ? null : toSettle(before, shop.here)
    if (open) return { tone: 'warn', text: `Nothing was bought. ${settleNote(open, shop.here)}`, on: false }
    if (step === 'elsewhere') return { tone: 'warn', text: 'You have a plan that was bought somewhere else. Nothing was bought here, so you are not charged twice.', on: true }
    if (step === 'portal') return { tone: 'warn', text: 'You have a plan bought on the web. Choose Manage subscription to change the number of people. Nothing was bought here, so you are not charged twice.', on: true }
    return { tone: 'brand', text: `${nameOf(people)} is on already. Nothing was bought.`, on: true }
  }

  if (shop.here === 'web' && before.webClosed) return { tone: 'warn', text: WEB_CLOSED, on: false }

  await shop.open(true)
  const res = await shop.purchase(people)
  if (!res.ok) {
    if (res.pending) return { tone: 'brand', text: PENDING, on: false }
    if (!res.unsure) {
      await shop.open(false)
      return res.cancelled ? null : { tone: 'danger', text: res.message ?? 'The purchase did not go through.', on: false }
    }
  }
  if (res.ok && step === 'fewer') {
    // Only the webhook tells of a change that waits, so it is a moment behind: without it the page would go on offering
    // what was just chosen.
    for (const ms of TRIES_MS.slice(0, 3)) {
      if (ms) await shop.wait(ms)
      if ((await shop.sync().catch(() => null))?.pending?.people === people) break
    }
    await shop.open(false)
    return { tone: 'brand', text: `${nameOf(people)} starts when your plan renews${before.expiresAt ? ` on ${longDate(before.expiresAt)}` : ''}. Until then ${nameOf(before.people)} stays on.`, on: true }
  }

  for (const ms of TRIES_MS) {
    if (ms) await shop.wait(ms)
    const s = await shop.sync().catch(() => null)
    if (!s) continue
    if (has(s, people)) {
      await shop.open(false)
      // The Apple or Google account had a bigger plan already, bought in another Sepia account: that is what is on.
      if (paidPeople(s) !== people) return { tone: 'brand', text: `${nameOf(paidPeople(s))} is on. The store says you had it already, from another Sepia account.`, on: true }
      if (s.source === 'code') return { tone: 'brand', text: `You bought ${nameOf(people)}. ${nameOf(s.people)} stays on, free, until ${longDate(s.expiresAt)}.`, on: true }
      return { tone: 'brand', text: `${nameOf(people)} is on.`, on: true }
    }
    if (testOnly(s)) {
      await shop.open(false)
      return { tone: 'warn', text: TEST_ONLY, on: false }
    }
    // The connection broke somewhere in between, and the store has nothing: one look is enough to say what is known.
    if (!res.ok) break
  }
  return res.ok ? { tone: 'brand', text: CONFIRMING, on: false } : { tone: 'warn', text: res.message ?? CONFIRMING, on: false }
}

export async function restorePlan(shop: Shop): Promise<Outcome> {
  const res = await shop.restore()
  if (!res.ok) return { tone: 'danger', text: res.message, on: false }
  const s = await shop.sync()
  if (paidPeople(s)) return { tone: 'brand', text: `Restored: ${nameOf(paidPeople(s))}.`, on: true, people: s.people }
  if (testOnly(s)) return { tone: 'warn', text: TEST_ONLY, on: false }
  if (res.active) return { tone: 'brand', text: CONFIRMING, on: false, people: s.people }
  return { tone: 'brand', text: 'No purchase was found for this account.', on: false, people: s.people }
}
