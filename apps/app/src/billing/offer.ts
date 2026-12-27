// What a person can do about a plan right now, and the words beside it. Decided apart from how it is drawn: the plan
// page, the plan step of setup and Pricing agree, a button is offered only when it does something, and it is testable.
//
// There is one plan. What is chosen is how many people it covers, so a "step" is about a number of people.

import { MAX_PEOPLE, PLAN_NUMBERS } from '@sepia/core'
import { brand, SIZES } from '@sepia/brand'
import { planName, type BillingSource, type BillingStatus, type StillBilled } from '@sepia/contracts'
import { longDate } from '../lib/format'
import type { SizePrice } from './types'

/** "Sepia Privacy for 3 people", or "Free audit" for nobody. */
export const nameOf = (people: number): string => (people ? planName(people) : 'Free audit')

// ───────────── what it costs ─────────────

/** The plan for one number of people, as it may be shown: the price of a year, and what the added people are of that. */
export interface SizeRow {
  people: number
  /** The store's own price of a year, or the published one. */
  total: string
  /** What the added people cost together. null for one person, and when the store gave no number to work it out from. */
  added: string | null
  /** What each of them costs, when all cost the same. */
  each: string | null
  /** What this person costs on top of the size before it. */
  step: string | null
}

/** An amount in the store's own way of writing a price: "$118.00" and 49 give "$49". */
function money(amount: number, like: string, currency: string | null): string | null {
  if (!currency) return null
  try {
    const cents = Math.round(amount * 100) % 100 !== 0
    // A dollar sign alone is what the store writes for the dollars of the country the account is in: write it the same way.
    const text = new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(amount)
    const symbol = (s: string) => s.replace(/[\d.,\s\u00a0\u202f'’]/g, '')
    return symbol(text) === symbol(like) ? text : text.replace(symbol(text), symbol(like))
  } catch {
    return null
  }
}

/** "$69.00" is shown as "$69", as on the site. A price with real cents stays as the store wrote it. */
export const shortPrice = (price: string) => price.replace(/[.,]00(?=\D*$)/, '')

/** The prices a screen may show: the store's, or where this app may (`published`) and no store sells, the published ones. */
export function sizeRows(store: readonly SizePrice[], published: boolean): SizeRow[] {
  if (!store.length) return published ? SIZES.map((s) => ({ people: s.people, total: `$${s.usd}`, added: s.people > 1 ? `$${s.usd - PLAN_NUMBERS.firstUsd}` : null, each: s.people > 1 ? `$${PLAN_NUMBERS.addedUsd}` : null, step: s.people > 1 ? `$${PLAN_NUMBERS.addedUsd}` : null })) : []
  const first = store.find((s) => s.people === 1)
  return store.map((s, i) => {
    const before = store[i - 1]
    const row = { people: s.people, total: shortPrice(s.price), added: null, each: null, step: null }
    if (s.people === 1 || s.amount === null || !first?.amount || !before?.amount) return row
    const added = s.amount - first.amount
    const each = added / (s.people - 1)
    const even = store.every((x) => x.people > s.people || x.people === 1 || x.amount === null || Math.abs(x.amount - first.amount! - each * (x.people - 1)) < 0.005)
    return { ...row, added: money(added, s.price, s.currency), each: even ? money(each, s.price, s.currency) : null, step: before.people === s.people - 1 ? money(s.amount - before.amount, s.price, s.currency) : null }
  })
}

// ───────────── what can be done ─────────────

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

/** How many people the plan this account pays for covers (0: it pays for none): not one a code gives, and also when it stands behind a bigger one from a code. */
export const paidPeople = (s: Pick<BillingStatus, 'people' | 'source' | 'bought'>): number => s.bought?.people ?? (s.source === 'code' ? 0 : s.people)

/** The subscription behind a bigger plan from a code, in words: it is billed all the same. */
export function boughtLine(b: NonNullable<BillingStatus['bought']>): string {
  const name = nameOf(b.people)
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
  /** Bought on the web and changed there on the billing page: another purchase would be a second subscription. */
  | 'portal'
  /** The renewal of the plan they had here is still being tried: another purchase would be charged beside it. */
  | 'unpaid'
  /** Web: the plan they had was refunded, and its subscription is not canceled. */
  | 'refunded'
  /** This store has no price for it. */
  | 'unavailable'
  | 'buy'
  /** More people: they are added now. */
  | 'more'
  /** Fewer people: from the next renewal. */
  | 'fewer'
  /** The same plan by the month (an old purchase): the yearly one replaces it. */
  | 'yearly'

export type Standing = Pick<BillingStatus, 'people' | 'period' | 'source' | 'pending' | 'coveredBy' | 'bought' | 'stillBilled'>

/** Somebody else's plan covers them. The owner of a plan has it themselves, also when an older API says "household" because a child's profile is open. */
export const coveredByOthers = (s: Pick<BillingStatus, 'people' | 'coveredBy' | 'bought'>): boolean => s.coveredBy === 'household' && !s.people && !s.bought

/** Whose plan is on where plans are enforced: setup has nothing to choose, to sell or to ask a code for then. */
export const planOn = (s: Pick<BillingStatus, 'mode' | 'plan' | 'people' | 'coveredBy' | 'bought'>): 'own' | 'theirs' | null => (s.mode !== 'live' ? null : coveredByOthers(s) ? 'theirs' : s.plan !== 'free' ? 'own' : null)

/**
 * The subscription that has to be settled before another one is bought in this app, for somebody who has no plan that was
 * bought. One whose renewal is still being tried stands in the way everywhere, except on an iPhone when it is Apple's own:
 * all sizes are in one group there, and the App Store runs one at a time. One that was refunded and not canceled is charged
 * again in a year, and only the web would show the two side by side.
 */
export function toSettle(s: Pick<BillingStatus, 'stillBilled'>, here: BillingSource): StillBilled | null {
  const open = s.stillBilled ?? []
  return open.find((o) => o.why === 'unpaid' && !(o.source === 'app_store' && here === 'app_store')) ?? open.find((o) => o.why === 'refunded' && here === 'web' && o.source === 'web') ?? null
}

export function planStep(people: number, status: Standing, at: { here: BillingSource; sellable: boolean }): PlanStep {
  if (coveredByOthers(status)) return 'covered'
  // What can be bought depends on the subscription, also while a bigger plan from a code stands in front of it.
  const s = { ...status, ...status.bought }
  // Given and not bought: nothing is replaced in a store, and buying takes over at once.
  const given = s.source === 'code' || s.source === 'promotional'
  // Only a period known to be monthly is another plan: a store's own id (Stripe) can leave it unsaid.
  if (!given && s.people === people && s.period !== 'monthly') return 'mine'
  if (s.pending?.people === people) return 'pending'
  if (s.people && !given && s.source && s.source !== at.here) return 'elsewhere'
  if (s.people && !given && at.here === 'web') return 'portal'
  const open = !s.people || given ? toSettle(status, at.here) : null
  if (open) return open.source === at.here ? open.why : 'elsewhere'
  if (!at.sellable) return 'unavailable'
  if (!s.people || given) return 'buy'
  if (s.people === people) return 'yearly'
  return people > s.people ? 'more' : 'fewer'
}

/** The steps that lead to the store's own payment sheet. Every other step has words and no button. */
export const buys = (step: PlanStep): boolean => step === 'buy' || step === 'more' || step === 'fewer' || step === 'yearly'
/** The steps whose button opens the place where the subscription is managed. Nothing is bought by them. */
export const manages = (step: PlanStep): boolean => step === 'portal' || step === 'unpaid' || step === 'refunded'

/** `now`: how many people the plan covers today, to say how many are added. */
export function stepLabel(step: PlanStep, people: number, now = 0): string {
  switch (step) {
    case 'buy':
      return `Choose ${nameOf(people)}`
    case 'more':
      return people - now === 1 ? 'Add a person' : `Add ${people - now} people`
    case 'fewer':
      return people === 1 ? 'Change to one person' : `Change to ${people} people`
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
    case 'portal':
      return 'Change it on your billing page'
    case 'unpaid':
      return 'Update your card'
    case 'refunded':
      return 'Open the billing page'
    case 'unavailable':
      return 'Not available here yet'
  }
}

/**
 * Who stays when a plan covers fewer people than are set up (apps/api/src/billing.ts `coveredOf`): the owner, then the
 * others in the order they were added. null when everybody fits.
 */
export function leftOut(people: number, setUp: number): string | null {
  if (setUp <= people) return null
  const stays = people === 1 ? 'only you' : `you and the ${people === 2 ? 'person' : `${people - 1} people`} you added first`
  return `${setUp} people are set up. A plan for ${people === 1 ? 'one person' : people} covers ${stays}. For the ${setUp - people === 1 ? 'other person' : 'others'} nothing new is sent until there is a place again, and nothing of theirs is deleted. To choose who stays, remove somebody from your household first.`
}

/**
 * When a change starts and what it costs, said before the button is pressed. App Store: more people start now and Apple
 * refunds the unused part, fewer wait (https://developer.apple.com/app-store/subscriptions/#ranking). Google Play:
 * the same by the replacement modes in provider.native.ts.
 */
export function changeNote(step: PlanStep, people: number, s: Pick<BillingStatus, 'people' | 'expiresAt' | 'source'>, os: string, /** How many people are set up now. */ setUp = 1): string | null {
  // A plan from a code is on, and buying one does not wait for its end.
  const free =
    buys(step) && s.source === 'code' && s.people && s.expiresAt
      ? `You have ${nameOf(s.people)} free until ${longDate(s.expiresAt)}. If you buy a plan now, you are charged today.${people < s.people ? ` After ${longDate(s.expiresAt)} the plan you buy covers ${people === 1 ? 'one person' : `${people} people`}.` : ''}`
      : null
  const change = changeWords(step, s, os)
  const out = step === 'fewer' || (step === 'portal' && people < s.people) || (free && people < s.people) ? leftOut(people, setUp) : null
  return [free, change, out].filter(Boolean).join(' ') || null
}

function changeWords(step: PlanStep, s: Pick<BillingStatus, 'people' | 'expiresAt'>, os: string): string | null {
  if (step === 'more') {
    if (os === 'ios') return 'It starts at once and lasts a year from then. Apple refunds the unused part of your current plan.'
    if (os === 'android') return 'It starts at once. Google Play charges the difference for the rest of your year, and your renewal date stays the same.'
    return 'It starts at once.'
  }
  if (step === 'portal') return `The billing page shows what a change costs before you confirm. ${BILLING_PAGE} More people start at once, fewer at the renewal. A change there can take up to two hours to show here.`
  if (step !== 'fewer') return null
  return `It starts when your plan renews${s.expiresAt && s.expiresAt > Date.now() ? ` on ${longDate(s.expiresAt)}` : ''}. Until then ${nameOf(s.people)} stays on.`
}

/**
 * What has to stand next to a button that sells a plan: how long it lasts, that it renews, at which price, who charges
 * and when, and how it is stopped. The name and the price are above it, the terms and the privacy policy linked below.
 * Apple: Developer Program License Agreement, Schedule 2, 3.8(b), and https://developer.apple.com/app-store/subscriptions/
 * Google: https://support.google.com/googleplay/android-developer/answer/9900533
 */
export function saleTerms(os: string): string {
  if (os === 'ios') return 'The plan lasts one year and renews every year at the price shown until you cancel. Apple charges your Apple Account when you confirm, and again within 24 hours before each renewal. Cancel at least 24 hours before the year ends: in Settings, tap your name, then Subscriptions. The free audit needs no plan.'
  if (os === 'android') return 'The plan lasts one year and renews every year at the price shown until you cancel. Google Play charges you when you confirm, and at each renewal. Cancel at any time in the Play Store app, under Payments and subscriptions. The free audit needs no plan.'
  return `The plan lasts one year and renews every year at the price shown until you cancel. ${TAX_AND_SELLER} You can cancel here at any time. The free audit needs no plan.`
}

/**
 * Web only: said before the checkout opens. Stripe's Managed Payments sells the plan under the name Link, adds the sales
 * tax to the price, and writes its own name first on the card statement:
 * https://docs.stripe.com/payments/managed-payments/how-it-works
 */
export const TAX_AND_SELLER = 'Sales tax may be added, and you see the total before you confirm. The plan is sold through Link, a Stripe company: it charges your card, sends the receipt, and your card statement shows LINK.COM* and our name.'

/** Stripe's customer portal knows a person by the address they gave at its checkout, which need not be the one they sign in with here. */
export const BILLING_PAGE = 'The billing page asks for the email address you used at checkout and sends a link there.'

/** Said where something was bought or could be: nothing new, and why. `at`: "on the Sepia Privacy website". */
export const settleNote = (open: StillBilled, here: BillingSource): string => {
  if (open.why === 'refunded') return REFUNDED_OPEN
  const where = open.source !== here ? `where you bought it, ${sourceAt(open.source)}` : here === 'web' ? 'on the billing page' : `in ${SOURCE_NAME[here]}`
  return `The payment for the renewal of your plan did not go through, and it is still being tried. Update your card ${where}, and the plan goes on by itself. If you do not want it any more, cancel it there. Until then no other plan is sold to you here, because both would be charged.${open.source === 'web' && here === 'web' ? ` ${BILLING_PAGE}` : ''}`
}
export const REFUNDED_OPEN = `Your earlier plan was refunded, but its subscription is not canceled yet, and it would be charged again at its renewal. Cancel it on the billing page, or write to privacy@${brand.domain} and we cancel it. After that you can choose a plan again.`
/** One from before that can still be charged, beside a plan that is on or on the way out. */
export const leftoverNote = (s: Pick<BillingStatus, 'stillBilled'>): string | null => {
  const open = s.stillBilled?.[0]
  if (!open) return null
  return `${open.why === 'refunded' ? `A plan you bought ${sourceAt(open.source)} was refunded, but its subscription is not canceled` : `The payment for a plan you bought ${sourceAt(open.source)} did not go through, and it is still being tried`}. Your card can still be charged for it. Cancel it there, or write to privacy@${brand.domain} for help.`
}
/** The plan has stopped only because its renewal is not paid yet. */
export const renewalUnpaid = (s: Pick<BillingStatus, 'status' | 'source' | 'stillBilled'>): boolean => s.status === 'expired' && !!s.stillBilled?.some((o) => o.why === 'unpaid' && o.source === s.source)

/** The web may not start a purchase now (BillingStatus.webClosed). A plan somebody has is not concerned. */
export const WEB_CLOSED = 'Plans cannot be bought on the web right now. A plan you have goes on, and so does the free audit.'

/** The most people one plan covers, said where nobody can be added any more. */
export const MOST_PEOPLE = `${MAX_PEOPLE} people is the most one plan covers.`

/** The shortest true version, for the place right at the button. The whole of it (`saleTerms`) is on the same page. */
export const renewsAt = (price: string, os: string): string => `${price} a year${os === 'web' ? ', plus sales tax where it applies' : ''}. Renews every year until you cancel.`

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

/** Why there is no button to add people: the plan belongs to another store. A fact, and no way to buy somewhere else (rules.ts). null: it is changed here. */
export function changedElsewhere(s: Pick<BillingStatus, 'people' | 'source' | 'bought'>, here: BillingSource): string | null {
  const { source } = s.bought ?? s
  if (!paidPeople(s) || !source || source === here || source === 'promotional') return null
  return `Your plan was bought ${source === 'other' ? 'somewhere else' : sourceAt(source)}, so the number of people is not changed in ${here === 'web' ? 'the web app' : 'this app'}.`
}

/** Where a failed payment is put right. The page for a card on the web is in the email, not in a phone app. */
export function paymentFailed(s: Pick<BillingStatus, 'source' | 'expiresAt' | 'graceExpiresAt'>, os: string, at: string): string {
  const until = s.expiresAt ? longDate(Math.max(s.expiresAt, s.graceExpiresAt ?? 0)) : null
  return `A payment failed. ${s.source === 'web' && os !== 'web' ? 'The email we sent you says where to update your card' : `Update it ${at}`}${until ? `. Your plan stays on until ${until}` : ''}.`
}
