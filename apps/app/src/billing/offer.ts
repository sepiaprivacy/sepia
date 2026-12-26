// What a person can do about a plan right now, and the words beside it. Decided apart from how it is drawn: the plan
// page, the plan step of setup and Pricing agree, a button is offered only when it does something, and it is testable.

import type { BillingSource, BillingStatus, PaidPlan } from '@sepia/contracts'
import { longDate } from '../lib/format'
import { PLAN_RANK } from './types'

export const PLAN_NAME: Record<'free' | PaidPlan, string> = { free: 'Free audit', sepia: 'Sepia Privacy', family: 'Sepia Family' }

export const SOURCE_NAME: Record<BillingSource, string> = { app_store: 'the App Store', play_store: 'Google Play', web: 'the Sepia Privacy website', promotional: 'Sepia', code: 'Sepia', other: 'the store you bought it in' }
/** "in the App Store", "on the Sepia Privacy website": where a plan is changed or canceled. */
export const sourceAt = (s: BillingSource): string => `${s === 'web' ? 'on' : 'in'} ${SOURCE_NAME[s]}`

/** Where a plan bought in this app is changed: the store it was bought in. */
export const sourceOn = (os: string): BillingSource => (os === 'ios' ? 'app_store' : os === 'android' ? 'play_store' : 'web')

/**
 * The store a subscription is billed by. While a bigger plan from a code is on, `source` names the code, and the
 * subscription behind it is known by the address where it is managed.
 */
export function billedBy(s: Pick<BillingStatus, 'source' | 'managementUrl' | 'bought'>): BillingSource | null {
  if (s.bought) return s.bought.source
  if (s.source !== 'code' || !s.managementUrl) return s.source
  return s.managementUrl.startsWith('https://apps.apple.com/') ? 'app_store' : s.managementUrl.startsWith('https://play.google.com/') ? 'play_store' : 'web'
}

/** The plan this account pays for: not one a code gives, and also when it stands behind a bigger one from a code. */
export const paidPlan = (s: Pick<BillingStatus, 'plan' | 'source' | 'bought'>): BillingStatus['plan'] => s.bought?.plan ?? (s.source === 'code' ? 'free' : s.plan)

/** The subscription behind a bigger plan from a code, in words: it is billed all the same. */
export function boughtLine(b: NonNullable<BillingStatus['bought']>): string {
  const name = PLAN_NAME[b.plan]
  const start = b.source === 'app_store' || b.source === 'play_store' || b.source === 'web' ? `You also bought ${name} ${sourceAt(b.source)}.` : `You also have ${name}.`
  if (b.status === 'billing_issue') return `${start} A payment for it failed.`
  if (!b.expiresAt) return start
  return b.willRenew ? `${start} It renews on ${longDate(b.expiresAt)}.` : `${start} It ends on ${longDate(b.expiresAt)} and does not renew.`
}

export type PlanStep =
  /** They have it. */
  | 'mine'
  /** The household's plan covers them: a plan of their own would charge twice for one thing. */
  | 'covered'
  /** Chosen already: it starts at the next renewal. */
  | 'pending'
  /** Changed only in the store it was bought in: a second store would charge twice. */
  | 'elsewhere'
  /** This store has no price for it. */
  | 'unavailable'
  | 'buy'
  | 'upgrade'
  | 'downgrade'
  /** The same plan by the month (an old purchase): the yearly one replaces it. */
  | 'yearly'

export type Standing = Pick<BillingStatus, 'plan' | 'period' | 'source' | 'pending' | 'coveredBy' | 'bought'>

export function planStep(id: PaidPlan, status: Standing, at: { here: BillingSource; sellable: boolean }): PlanStep {
  if (status.coveredBy === 'household') return 'covered'
  // What can be bought depends on the subscription, also while a bigger plan from a code stands in front of it.
  const s = { ...status, ...status.bought }
  // Given and not bought: nothing is replaced in a store, and buying takes over at once.
  const given = s.source === 'code' || s.source === 'promotional'
  if (s.plan === id && s.period === 'yearly') return 'mine'
  if (s.pending?.plan === id) return 'pending'
  if (s.plan !== 'free' && !given && s.source && s.source !== at.here) return 'elsewhere'
  if (!at.sellable) return 'unavailable'
  if (s.plan === 'free' || given) return 'buy'
  if (s.plan === id) return 'yearly'
  return PLAN_RANK[id] > PLAN_RANK[s.plan] ? 'upgrade' : 'downgrade'
}

/** The steps that lead to the store's own payment sheet. Every other step has words and no button. */
export const buys = (step: PlanStep): boolean => step === 'buy' || step === 'upgrade' || step === 'downgrade' || step === 'yearly'

export function stepLabel(step: PlanStep, id: PaidPlan): string {
  const name = PLAN_NAME[id]
  switch (step) {
    case 'buy':
      return `Choose ${name}`
    case 'upgrade':
      return `Upgrade to ${name}`
    case 'downgrade':
      return `Switch to ${name}`
    case 'yearly':
      return 'Switch to yearly'
    case 'mine':
      return 'Your plan'
    case 'covered':
      return 'Included'
    case 'pending':
      return 'Starts at your next renewal'
    case 'elsewhere':
      return 'Change it where you bought it'
    case 'unavailable':
      return 'Not available here yet'
  }
}

/**
 * When a change starts and what it costs, said before the button is pressed. App Store: an upgrade starts now and Apple
 * refunds the unused part, a downgrade waits (https://developer.apple.com/app-store/subscriptions/#ranking). Google Play:
 * the same by the replacement modes in provider.native.ts.
 */
export function changeNote(step: PlanStep, s: Pick<BillingStatus, 'plan' | 'expiresAt' | 'source'>, os: string): string | null {
  // A plan from a code is on, and buying one does not wait for its end.
  const free = buys(step) && s.source === 'code' && s.plan !== 'free' && s.expiresAt ? `You have ${PLAN_NAME[s.plan]} free until ${longDate(s.expiresAt)}. If you buy a plan now, you are charged today.` : null
  const change = changeWords(step, s, os)
  return free && change ? `${free} ${change}` : (free ?? change)
}

function changeWords(step: PlanStep, s: Pick<BillingStatus, 'plan' | 'expiresAt'>, os: string): string | null {
  if (step === 'upgrade') {
    if (os === 'ios') return 'It starts at once and lasts a year from then. Apple refunds the unused part of your current plan.'
    if (os === 'android') return 'It starts at once. Google Play charges the difference for the rest of your year, and your renewal date stays the same.'
    return 'It starts at once.'
  }
  if (step !== 'downgrade') return null
  const family = s.plan === 'family' ? ' The other people in your household are not covered after that.' : ''
  return `It starts when your plan renews${s.expiresAt && s.expiresAt > Date.now() ? ` on ${longDate(s.expiresAt)}` : ''}. Until then ${PLAN_NAME[s.plan]} stays on.${family}`
}

/**
 * What has to stand next to a button that sells a plan: how long it lasts, that it renews, at which price, who charges
 * and when, and how it is stopped. The name and the price are above it, the terms and the privacy policy linked below.
 * Apple: Developer Program License Agreement, Schedule 2, 3.8(b), and https://developer.apple.com/app-store/subscriptions/
 * Google: https://support.google.com/googleplay/android-developer/answer/9900533
 */
export function saleTerms(os: string): string {
  if (os === 'ios') return 'Each plan lasts one year and renews every year at the price shown until you cancel. Apple charges your Apple Account when you confirm, and again within 24 hours before each renewal. Cancel at least 24 hours before the year ends: in Settings, tap your name, then Subscriptions. The free audit needs no plan.'
  if (os === 'android') return 'Each plan lasts one year and renews every year at the price shown until you cancel. Google Play charges you when you confirm, and at each renewal. Cancel at any time in the Play Store app, under Payments and subscriptions. The free audit needs no plan.'
  return 'Each plan lasts one year and renews every year at the price shown until you cancel. You can cancel here at any time. The free audit needs no plan.'
}

/** The shortest true version, for the place right at the button. The whole of it (`saleTerms`) is on the same page. */
export const renewsAt = (price: string): string => `${price} a year. Renews every year until you cancel.`

/**
 * How a subscription is changed or canceled from this app. `button`: one tap leads to the store. Otherwise the words say
 * where: a phone app cannot open another store, and does not link to a page where a card can be charged (rules.ts).
 */
export function manageAt(source: BillingSource | null, os: string): { button: boolean; text: string } {
  const own = sourceOn(os)
  if (os === 'web' || !source || source === own) return { button: true, text: '' }
  switch (source) {
    case 'app_store':
      return { button: false, text: 'You bought this plan in the App Store. To change or cancel it, use your iPhone or iPad: in Settings, tap your name, then Subscriptions.' }
    case 'play_store':
      return { button: false, text: 'You bought this plan on Google Play. To change or cancel it, use the Play Store app: tap your profile picture, then Payments and subscriptions.' }
    case 'web':
      return { button: false, text: 'You bought this plan on the web. To cancel it, sign in at app.sepiaprivacy.com and open Your plan.' }
    default:
      return { button: false, text: 'Nothing is charged for this plan.' }
  }
}

/** Where a failed payment is put right. The page for a card on the web is in the email, not in a phone app. */
export function paymentFailed(s: Pick<BillingStatus, 'source' | 'expiresAt' | 'graceExpiresAt'>, os: string, at: string): string {
  const until = s.expiresAt ? longDate(Math.max(s.expiresAt, s.graceExpiresAt ?? 0)) : null
  return `A payment failed. ${s.source === 'web' && os !== 'web' ? 'The email we sent you says where to update your card' : `Update it ${at}`}${until ? `. Your plan stays on until ${until}` : ''}.`
}
