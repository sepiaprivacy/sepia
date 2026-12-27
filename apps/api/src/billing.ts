// Billing: one entitlement per account, from RevenueCat, enforced here (docs/billing.md).
//
// - RevenueCat is the single source of truth on iOS (App Store), Android (Google Play) and the web (Stripe, through
//   RevenueCat). The App User ID is the Better Auth user id, so whatever platform a plan was bought on, the
//   same account has it everywhere.
// - The webhook (POST /api/billing/revenuecat) applies each event at once, idempotently (by event id) and in order (an
//   event older than the last one applied is skipped). When REVENUECAT_SECRET_KEY is set it then queues a reconcile,
//   which re-reads the subscriber from the REST API and overwrites the cache: the REST state always wins, which covers
//   events we read differently, people with two subscriptions, and transfers. A daily tick re-reads paid accounts that
//   are about to expire or have not been read for a week.
// - Whether a plan is in effect is computed at read time (`isEntitled`) from status, expiry and grace period, so an
//   expiry takes effect without any job running.
// - Who gets removal (`removalAccess`): everyone while BILLING_MODE=beta and in self mode (nobody with AUDIT_ONLY); otherwise an account with
//   its own paid plan, or an active member (adult or dependent) of a household whose owner's plan has a place for them
//   (`coveredBy`, `placesOf`). There is one plan, for 1 to 5 people, and the product that was bought says how many. Free accounts
//   keep the audit: the people-search scan and the report. The answer carries how the plan is paid, which sets the
//   pace of the work (docs/billing.md, "Pacing").
// - A plan can also come from an access code (access-codes.ts): free, for a set time, with no store behind it. It is
//   kept in its own table (`access_grants`), never in `entitlements`, so no webhook and no reconcile can change or end
//   it. `entitlementOf` puts the two together: everything below that asks "what plan is on" asks it.
// - A test purchase (a store's sandbox) is recorded like any other but is not a plan on the production service
//   (`counted`): BILLING_SANDBOX, BILLING_SANDBOX_ALLOW.

import { timingSafeEqual } from 'node:crypto'
import { entitledPeople, planName, productPlan, RevenueCatSubscriber, RevenueCatWebhook, STORE_RETRY_MS, type RevenueCatSubscription, type BillingPeriod, type BillingSource, type BillingStatus, type PaidPlan, type RevenueCatEvent } from '@sepia/contracts'
import { MAX_PEOPLE } from '@sepia/core'
import type { SharedLimit } from '@sepia/agent'
import { SEAT_REPLACEMENTS, type AccessGrantRecord, type AppStore, type EntitlementInput, type EntitlementRecord, type MemberRecord, type OpenSubscription } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { listed, type Env } from './env.ts'
import { accountMail, type AccountMail } from './notice-email.ts'
import { factsOf } from './notice-facts.ts'
import { isReviewLogin } from './review-ids.ts'
import { ourEvent, ourSubscriber, webClosed } from './stripe.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

export { productPlan }

const DAY = 86_400_000
/**
 * A plan that is set to renew stays on this long past its end while the renewal is on its way. Google Play can report
 * one hours late, and until then RevenueCat says "nothing active" without having sent an EXPIRATION. Six hours is the
 * window RevenueCat names: https://www.revenuecat.com/docs/customers/google-play-renewal-extensions
 */
export const RENEWAL_LEEWAY_MS = 6 * 3_600_000
/**
 * On the web the news of a renewal waits until the invoice is paid, which can take longer. RevenueCat says not to end a plan
 * for that and to read the account first. The daily run reads every account that is due, so a day covers it.
 * https://www.revenuecat.com/docs/web/integrations/stripe "Renewal webhooks and access on your backend"
 */
export const WEB_RENEWAL_LEEWAY_MS = DAY
/** Asked wherever a late renewal is waited for, in the stored state and in a read of RevenueCat alike. */
const leewayOf = (source: BillingSource | null | undefined): number => (source === 'web' ? WEB_RENEWAL_LEEWAY_MS : RENEWAL_LEEWAY_MS)

// ───────────── products and plans ─────────────

/**
 * The size and period of what was bought. A product id we know says both, and Stripe's own are known from STRIPE_PRODUCTS
 * (stripe.ts). For one nobody named the size comes from the entitlements it grants (contracts `ENTITLEMENTS`), and the
 * period from how long was paid for. That is only a fallback: after people are added in the middle of a year, what was
 * paid for last is the rest of the year, and a month of it would read as a monthly plan.
 * If the two disagree about the size the bigger one counts: nobody gets fewer places than they paid for.
 */
function planOf(entitlementIds: readonly string[] | null | undefined, productId: string | null | undefined, from: number | null | undefined, to: number | null | undefined): { plan: PaidPlan; people: number; period: BillingPeriod | null } | null {
  const product = productPlan(productId)
  const people = Math.max(entitledPeople(entitlementIds) ?? 0, product?.people ?? 0)
  return people ? { plan: 'sepia', people, period: product ? product.period : periodBetween(from, to) } : null
}

function periodBetween(from: number | null | undefined, to: number | null | undefined): BillingPeriod | null {
  if (!from || !to) return null
  const days = (to - from) / DAY
  // Anything else (a day of grace, a trial) is not a period anybody bought.
  return days >= 300 ? 'yearly' : days >= 20 && days <= 45 ? 'monthly' : null
}

/** RevenueCat `store` values (webhook and REST). */
export function sourceOf(store: string | null | undefined): BillingSource | null {
  switch ((store ?? '').toUpperCase()) {
    case '':
      return null
    case 'APP_STORE':
    case 'MAC_APP_STORE':
      return 'app_store'
    case 'PLAY_STORE':
      return 'play_store'
    case 'RC_BILLING':
    case 'STRIPE':
    case 'PADDLE':
      return 'web'
    case 'PROMOTIONAL':
      return 'promotional'
    default:
      return 'other'
  }
}

/** A purchase nobody was charged for: a store's sandbox, or RevenueCat's own Test Store. */
const isTest = (environment: string | null | undefined, store: string | null | undefined): boolean => environment?.toUpperCase() === 'SANDBOX' || store?.toUpperCase() === 'TEST_STORE'

export const EMPTY_ENTITLEMENT: EntitlementInput = {
  plan: 'free',
  people: 0,
  period: null,
  status: 'none',
  source: null,
  productId: null,
  pendingProductId: null,
  expiresAt: null,
  graceExpiresAt: null,
  willRenew: false,
  managementUrl: null,
  sandbox: false,
  lastEventAt: null,
  refreshedAt: null,
}

/** Is this paid plan in effect at `now`? Expiry and the store's grace period are checked here, at read time. */
export function isEntitled(e: (Pick<EntitlementInput, 'plan' | 'status' | 'expiresAt' | 'graceExpiresAt'> & { willRenew?: boolean; source?: EntitlementInput['source'] }) | null | undefined, now: number): boolean {
  if (!e || e.plan === 'free' || e.status === 'none' || e.status === 'expired' || e.status === 'refunded') return false
  if (e.expiresAt === null) return true
  return now < Math.max(e.expiresAt + (e.status === 'active' && e.willRenew ? leewayOf(e.source) : 0), e.graceExpiresAt ?? 0)
}

const strip = (e: EntitlementRecord | null): EntitlementInput => {
  if (!e) return { ...EMPTY_ENTITLEMENT }
  const { userId: _u, updatedAt: _t, ...rest } = e
  return rest
}

// ───────────── webhook events ─────────────

/** Events that mean the subscription is (again) on. */
const ON = new Set(['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'NON_RENEWING_PURCHASE', 'SUBSCRIPTION_EXTENDED', 'TEMPORARY_ENTITLEMENT_GRANT', 'REFUND_REVERSED'])
/** Events about one subscription ending or failing. Ignored when they are about a product other than the one in effect. */
const OFF = new Set(['CANCELLATION', 'BILLING_ISSUE', 'SUBSCRIPTION_PAUSED', 'EXPIRATION'])

/**
 * The next cached state after one webhook event, or null when the event changes nothing we track. Pure. This is the
 * fallback reading; when the secret key is set, the REST reconcile that follows overwrites it.
 */
export function stateFromEvent(prev: EntitlementRecord | null, ev: RevenueCatEvent, now: number): EntitlementInput | null {
  const next = planFromEvent(prev, ev, now)
  const was = prev?.stillBilled ?? []
  const stillBilled = openAfterEvent(prev, ev, now)
  if (!next && JSON.stringify(stillBilled) === JSON.stringify(was)) return null
  return { ...(next ?? { ...strip(prev), lastEventAt: ev.event_timestamp_ms ?? now }), stillBilled }
}

/** The subscriptions that can still charge after one event, whatever plan is on beside them. */
function openAfterEvent(prev: EntitlementRecord | null, ev: RevenueCatEvent, now: number): readonly OpenSubscription[] {
  const open = prev?.stillBilled ?? []
  const source = sourceOf(ev.store) ?? prev?.source ?? null
  if (!source || source === 'code') return open
  const at = ev.event_timestamp_ms ?? now
  const sandbox = ev.environment || ev.store ? isTest(ev.environment, ev.store) : (prev?.sandbox ?? false)
  /** Without those of this store, all of them or those of one kind. */
  const without = (why?: OpenSubscription['why']) => open.filter((o) => o.source !== source || o.sandbox !== sandbox || (why && o.why !== why))
  const add = (why: OpenSubscription['why'], since: number): OpenSubscription[] => [...without(why), { why, source, since, sandbox, managementUrl: prev?.source === source ? (prev.managementUrl ?? null) : null }]
  switch (ev.type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'UNCANCELLATION':
    case 'SUBSCRIPTION_EXTENDED':
      return without('unpaid')
    case 'REFUND_REVERSED':
      return without('refunded')
    case 'CANCELLATION': {
      if (ev.cancel_reason === 'BILLING_ERROR') return open
      if (ev.cancel_reason !== 'CUSTOMER_SUPPORT') return without()
      // A refund. The phones' stores end what they refund. Stripe does not: "refunds can be given without canceling a
      // subscription". Unless it was canceled before, it still renews.
      const canceled = prev?.source === source && prev.productId === (ev.product_id ?? null) && !prev.willRenew && prev.status !== 'billing_issue'
      if (source !== 'web' || (canceled && !open.some((o) => o.source === source && o.why === 'refunded'))) return without()
      return open.some((o) => o.source === source && o.why === 'refunded') ? open : add('refunded', at)
    }
    case 'EXPIRATION':
      if (ev.expiration_reason === 'CUSTOMER_SUPPORT') return open
      return ev.expiration_reason === 'BILLING_ERROR' ? add('unpaid', ev.expiration_at_ms ?? at) : without()
    default:
      return open
  }
}

/** The plan after one event: `stateFromEvent` without the subscriptions beside it. */
function planFromEvent(prev: EntitlementRecord | null, ev: RevenueCatEvent, now: number): EntitlementInput | null {
  const stored = strip(prev)
  const at = ev.event_timestamp_ms ?? now
  const test = ev.environment || ev.store ? isTest(ev.environment, ev.store) : stored.sandbox
  // One account can have both, and there is one record: somebody who bought a plan and also tries a test build. A test
  // purchase never replaces or ends a plan that was really bought, and a real one never waits behind a test.
  if (test && !stored.sandbox && isEntitled(stored, at)) return null
  const base = !test && stored.sandbox ? { ...EMPTY_ENTITLEMENT, lastEventAt: stored.lastEventAt } : stored
  const product = ev.product_id ?? null
  const fromEvent = planOf(ev.entitlement_ids, product, ev.purchased_at_ms, ev.expiration_at_ms)
  const common = {
    lastEventAt: at,
    sandbox: test,
    source: sourceOf(ev.store) ?? base.source,
  }
  const inEffect = isEntitled(base, at)

  if (ON.has(ev.type)) {
    if (!fromEvent) return null
    const keepsPending = ev.type === 'UNCANCELLATION' || ev.type === 'SUBSCRIPTION_EXTENDED' || ev.type === 'TEMPORARY_ENTITLEMENT_GRANT'
    // A second, lesser subscription (say one for one person bought on the web while one for three runs on iOS) does not replace
    // the plan in effect: the REST reconcile sorts out who has what.
    // A pending downgrade's renewal is not such a subscription: it is the change taking effect.
    if (inEffect && base.productId && product !== base.productId && product !== base.pendingProductId && fromEvent.people < base.people) return { ...base, ...common, source: base.source }
    return {
      ...base,
      ...common,
      plan: fromEvent.plan,
      people: fromEvent.people,
      period: fromEvent.period,
      productId: product,
      pendingProductId: keepsPending && base.pendingProductId !== product ? base.pendingProductId : null,
      status: 'active',
      expiresAt: ev.expiration_at_ms ?? null,
      graceExpiresAt: null,
      willRenew: ev.type !== 'NON_RENEWING_PURCHASE' && ev.expiration_at_ms != null && (ev.type !== 'TEMPORARY_ENTITLEMENT_GRANT' || base.willRenew),
    }
  }

  if (ev.type === 'PRODUCT_CHANGE') {
    const next = productPlan(ev.new_product_id)
    if (!next || !ev.new_product_id) return null
    const current = base.plan !== 'free' ? base.people : (fromEvent?.people ?? 0)
    // Google Play names the new product only when the change waits for the renewal. An immediate one comes without it
    // and with an INITIAL_PURCHASE: https://www.revenuecat.com/docs/integrations/webhooks/event-types-and-fields
    // Stripe's comes when the change takes effect, whichever way it goes: https://www.revenuecat.com/docs/web/product-changes
    if (ev.store?.toUpperCase() === 'STRIPE' || (next.people > current && common.source !== 'play_store')) {
      // People were added: that takes effect now in the App Store: the person paid the difference.
      return { ...base, ...common, plan: next.plan, people: next.people, period: next.period, productId: ev.new_product_id, pendingProductId: null, status: 'active', willRenew: true, expiresAt: ev.expiration_at_ms ?? base.expiresAt }
    }
    // Fewer people, or another period, starts at the next renewal; the RENEWAL for the new product applies it.
    return { ...base, ...common, pendingProductId: ev.new_product_id === base.productId ? null : ev.new_product_id }
  }

  if (OFF.has(ev.type)) {
    if (base.productId && product && product !== base.productId && inEffect) return { ...base, lastEventAt: at }
    const plan = fromEvent ?? (base.plan !== 'free' ? { plan: base.plan, people: base.people, period: base.period } : null)
    if (!plan) return null
    // Refunded already. What follows (the operator cancels it in Stripe too) is about its renewal and brings nothing back.
    if (base.status === 'refunded' && ev.cancel_reason !== 'CUSTOMER_SUPPORT') return { ...base, lastEventAt: at }
    const own = { ...base, ...common, plan: plan.plan, people: plan.people, period: plan.period ?? base.period, productId: product ?? base.productId }
    switch (ev.type) {
      case 'CANCELLATION':
        // A refund (cancel_reason CUSTOMER_SUPPORT): RevenueCat revokes access at once. That a web plan can still renew
        // after it is kept apart (`openAfterEvent`).
        if (ev.cancel_reason === 'CUSTOMER_SUPPORT') return { ...own, status: 'refunded', willRenew: false, pendingProductId: null, graceExpiresAt: null, expiresAt: Math.min(ev.expiration_at_ms ?? at, at) }
        return { ...own, status: ev.cancel_reason === 'BILLING_ERROR' ? 'billing_issue' : 'cancelled', willRenew: false, expiresAt: ev.expiration_at_ms ?? base.expiresAt }
      case 'BILLING_ISSUE':
        // The store keeps retrying; with a grace period the plan stays on until it ends.
        return { ...own, status: 'billing_issue', expiresAt: ev.expiration_at_ms ?? base.expiresAt, graceExpiresAt: ev.grace_period_expiration_at_ms ?? null }
      case 'SUBSCRIPTION_PAUSED':
        return { ...own, status: 'paused', willRenew: false, expiresAt: ev.expiration_at_ms ?? base.expiresAt }
      default: // EXPIRATION
        return { ...own, status: 'expired', willRenew: false, pendingProductId: null, graceExpiresAt: null, expiresAt: ev.expiration_at_ms ?? at }
    }
  }
  return null
}

// ───────────── REST: the subscriber as RevenueCat has it ─────────────

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : null)

/** One plan a subscriber has: from an entitlement, or straight from a subscription. */
interface Owned {
  people: number
  period: BillingPeriod | null
  productId: string | null
  sub: RevenueCatSubscription | undefined
  expiresAt: number | null
  graceExpiresAt: number | null
}

/** Refunded since it was last paid for. A period paid for after a refund is a new one. */
const refunded = (s: RevenueCatSubscription | undefined): boolean => !!s?.refunded_at && ms(s.refunded_at)! >= (ms(s.purchase_date) ?? 0)
/** On the web a refund is the end, whatever the last day says. The phones' stores move that day themselves. */
const refundedOnWeb = (s: RevenueCatSubscription | undefined): boolean => refunded(s) && sourceOf(s!.store) === 'web'
const testSub = (s: RevenueCatSubscription | undefined): boolean => isTest(s?.is_sandbox ? 'SANDBOX' : null, s?.store)

/**
 * The subscriptions that give no plan and can still charge the card, from everything RevenueCat has about a person. One that
 * was changed into another (people added in the middle of a year) ended by that, and is none.
 */
function openOf(subscriptions: RevenueCatSubscriber['subscriber']['subscriptions'], managementUrl: string | null | undefined, on: RevenueCatSubscription | undefined, now: number): OpenSubscription[] {
  const subs = Object.values(subscriptions)
  const bought = (s: RevenueCatSubscription) => ms(s.purchase_date) ?? 0
  return subs.flatMap((s): OpenSubscription[] => {
    const source = sourceOf(s.store)
    const end = ms(s.expires_date)
    if (s === on || !source || source === 'code' || source === 'promotional' || s.unsubscribe_detected_at) return []
    const others = subs.filter((o) => o !== s && sourceOf(o.store) === source)
    const about = { source, sandbox: testSub(s), managementUrl: s.management_url ?? managementUrl ?? null }
    if (refunded(s)) {
      const changed = end !== null && others.some((o) => Math.abs(bought(o) - end) < 10 * 60_000)
      // It charges at the renewal, a year after it was last paid for. Long after that nothing is open any more.
      return source !== 'web' || changed || now > bought(s) + 366 * DAY + STORE_RETRY_MS ? [] : [{ why: 'refunded', since: ms(s.refunded_at)!, ...about }]
    }
    if (end === null || end > now || (ms(s.grace_period_expires_date) ?? 0) > now || now >= end + STORE_RETRY_MS) return []
    return others.some((o) => bought(o) > bought(s)) ? [] : [{ why: 'unpaid', since: end, ...about }]
  })
}

/**
 * The product id as the webhook and the app write it. Google Play's base plan comes in a field of its own here
 * (`sepia` and `yearly`), and as one id everywhere else (`sepia:yearly`). Without it the period would be unknown.
 */
const productIdOf = (id: string | null | undefined, basePlan: string | null | undefined): string | null => (!id ? null : basePlan && !id.includes(':') ? `${id}:${basePlan}` : id)

/** The cached state from a REST subscriber object. Pure. */
export function stateFromSubscriber(body: RevenueCatSubscriber, prev: EntitlementRecord | null, now: number): EntitlementInput {
  const { entitlements, subscriptions, management_url } = body.subscriber
  const live = (o: Owned | null) => !!o && !refundedOnWeb(o.sub) && (o.expiresAt === null || o.expiresAt > now || (o.graceExpiresAt ?? 0) > now)
  /** Its time is just up, it is set to renew, and nobody said it ended: the renewal is on its way (`leewayOf`). */
  const renewing = (o: Owned | null) =>
    !!o?.sub && !live(o) && !o.sub.unsubscribe_detected_at && !refunded(o.sub) && !o.sub.billing_issues_detected_at && prev?.status === 'active' && prev.productId === o.productId && o.expiresAt !== null && now < o.expiresAt + leewayOf(sourceOf(o.sub.store))
  const inEffect = (o: Owned | null) => live(o) || renewing(o)
  // Every product grants `sepia`, and one for several people `sepia_<people>` too: the biggest one in effect is the plan.
  const all = Object.entries(entitlements)
    .flatMap(([name, e]): Owned[] => {
      const id = e.product_identifier
      const sub = id ? (subscriptions[id] ?? subscriptions[productIdOf(id, e.product_plan_identifier)!]) : undefined
      const productId = productIdOf(id, e.product_plan_identifier ?? sub?.product_plan_identifier)
      const what = entitledPeople([name]) === null ? null : planOf([name], productId, ms(e.purchase_date ?? sub?.purchase_date), ms(e.expires_date))
      return what ? [{ ...what, sub, productId, expiresAt: ms(e.expires_date), graceExpiresAt: ms(e.grace_period_expires_date ?? sub?.grace_period_expires_date) }] : []
    })
    .sort((a, b) => b.people - a.people)
  // With nothing in effect: the most recent one, to show what ended and when.
  let own: Owned | null = all.find(inEffect) ?? [...all].sort((a, b) => (b.expiresAt ?? 0) - (a.expiresAt ?? 0))[0] ?? null
  if (own && (!inEffect(own) || testSub(own.sub))) {
    // An entitlement names one product, and here that one is over, refunded or a test purchase. A plan that runs beside it,
    // in another store, goes first; a real one before a test.
    const beside = Object.entries(subscriptions).flatMap(([id, sub]): Owned[] => {
      const productId = productIdOf(id, sub.product_plan_identifier)
      const plan = productPlan(productId)
      return plan && sub !== own!.sub && sub.expires_date && !refunded(sub) ? [{ ...plan, productId, sub, expiresAt: ms(sub.expires_date), graceExpiresAt: ms(sub.grace_period_expires_date) }] : []
    })
    const best = beside.filter(inEffect).sort((a, b) => Number(testSub(a.sub)) - Number(testSub(b.sub)) || b.people - a.people)[0]
    if (best && (!inEffect(own) || !testSub(best.sub))) own = best
  }
  const refreshed = { refreshedAt: now, managementUrl: own?.sub?.management_url ?? management_url ?? null, lastEventAt: prev?.lastEventAt ?? null }
  const stillBilled = openOf(subscriptions, management_url, inEffect(own) ? own!.sub : undefined, now)
  if (!own) return { ...EMPTY_ENTITLEMENT, ...refreshed, stillBilled }
  const { sub, productId, expiresAt } = own
  const stopped = !!sub?.unsubscribe_detected_at || refunded(sub)
  const on = inEffect(own)
  const status: EntitlementInput['status'] = !on ? (refunded(sub) ? 'refunded' : 'expired') : sub?.billing_issues_detected_at ? 'billing_issue' : sub?.unsubscribe_detected_at ? 'cancelled' : 'active'
  return {
    ...refreshed,
    plan: 'sepia',
    people: own.people,
    period: own.period,
    status,
    source: sourceOf(sub?.store) ?? (productId ? 'promotional' : null),
    productId,
    pendingProductId: prev?.productId === productId ? (prev?.pendingProductId ?? null) : null,
    expiresAt,
    graceExpiresAt: own.graceExpiresAt,
    willRenew: on && expiresAt !== null && !!sub && !stopped,
    sandbox: testSub(sub),
    stillBilled,
  }
}

export interface RevenueCatClient {
  /** The subscriber as RevenueCat has it (creates an empty one if the id is new). */
  getSubscriber(appUserId: string): Promise<RevenueCatSubscriber>
}

export const REVENUECAT_API = 'https://api.revenuecat.com/v1'

export function createRevenueCatClient(secretKey: string, fetchImpl: typeof fetch = fetch): RevenueCatClient {
  return {
    async getSubscriber(appUserId) {
      const res = await fetchImpl(`${REVENUECAT_API}/subscribers/${encodeURIComponent(appUserId)}`, {
        headers: { authorization: `Bearer ${secretKey}`, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error(`RevenueCat GET subscriber: ${res.status}`)
      return RevenueCatSubscriber.parse(await res.json())
    },
  }
}

// ───────────── who gets what ─────────────

/** `period`: how the covering plan is paid (null when no bought plan covers the profile: beta, self-hosted, free). */
export type Access = { removal: boolean; coveredBy: BillingStatus['coveredBy']; period: BillingPeriod | null }

type BillingDeps = { env: Pick<Env, 'mode' | 'auditOnly' | 'billingMode' | 'billingSandbox' | 'billingSandboxAllow'>; store: AppStore }

/**
 * The account's entitlement as far as it counts here. A test purchase (a store's sandbox, Stripe test mode) is not a
 * plan on the production service: anyone with a tester build would get the paid service for nothing. It counts where
 * BILLING_SANDBOX is on (dev, staging) and for the accounts in BILLING_SANDBOX_ALLOW (App Review buys in the sandbox).
 */
export async function counted<E extends Pick<EntitlementInput, 'sandbox'>>(deps: BillingDeps, userId: string, e: E | null): Promise<E | null> {
  // The store reviewers' demo account buys in the sandbox like App Review does; it can do no real work, so that costs nothing.
  if (!e || !e.sandbox || deps.env.billingSandbox || isReviewLogin(userId)) return e
  if (!deps.env.billingSandboxAllow.length) return null
  const email = (await deps.store.getUser(userId))?.email
  return email && listed(email, deps.env.billingSandboxAllow) ? e : null
}

/** When a plan from a code stops: on its day, or when the operator took it back. */
const endOf = (g: AccessGrantRecord) => Math.min(g.expiresAt, g.revokedAt ?? Number.MAX_SAFE_INTEGER)

/** A plan an access code gave, in the shape of an entitlement. It has an end, never renews and has no store. */
export function entitlementFromGrant(g: AccessGrantRecord): EntitlementInput {
  return { ...EMPTY_ENTITLEMENT, plan: g.plan, people: g.people, status: 'active', source: 'code', expiresAt: endOf(g) }
}

/**
 * Which of an account's plans counts at `now`. The plan for more people first; between equals the one that was bought, so a
 * purchase takes over from a code at once; then the one that lasts longest. With none on, the bought one if there
 * ever was one, else the code that ended last: it says what the account had.
 */
export function pickEntitlement(bought: EntitlementInput | null, grants: readonly AccessGrantRecord[], now: number): EntitlementInput | null {
  const end = (e: EntitlementInput) => e.expiresAt ?? Number.MAX_SAFE_INTEGER
  const codes = grants.map(entitlementFromGrant).sort((a, b) => end(b) - end(a))
  const on = [...(bought ? [bought] : []), ...codes].filter((e) => isEntitled(e, now))
  // A stable sort: of two equal plans the bought one stays first, then the longest code.
  if (on.length) return on.sort((a, b) => b.people - a.people)[0]!
  const last = codes[0] ?? null
  return bought && bought.plan !== 'free' && (!last || end(bought) >= end(last)) ? bought : (last ?? bought)
}

/** The account's plan as it counts here at `now`: what it bought (`counted`) or what a code gave it. */
export async function entitlementOf(deps: BillingDeps, userId: string, now = Date.now()): Promise<EntitlementInput | null> {
  const [bought, grants] = await Promise.all([deps.store.getEntitlement(userId), deps.store.listAccessGrants(userId)])
  return pickEntitlement(await counted(deps, userId, bought), grants, now)
}

/** THE check: may Sepia remove this profile's data (letters, web forms, people-search opt-outs)? */
export async function removalAccess(deps: BillingDeps, profileId: string, now = Date.now()): Promise<Access> {
  if (deps.env.auditOnly) return { removal: false, coveredBy: null, period: null }
  if (deps.env.mode === 'self') return { removal: true, coveredBy: 'self', period: null }
  if (deps.env.billingMode === 'beta') return { removal: true, coveredBy: 'beta', period: null }
  const own = await entitlementOf(deps, profileId, now)
  if (isEntitled(own, now)) return { removal: true, coveredBy: 'own', period: own!.period }
  const m = await deps.store.membershipOf(profileId)
  if (m?.status === 'active') {
    const people = (await deps.store.listMembers(m.householdId)).filter((x) => x.status === 'active')
    const owner = people.find((x) => x.role === 'owner')
    if (owner && owner.profileId !== profileId) {
      const e = await entitlementOf(deps, owner.profileId, now)
      if (isEntitled(e, now) && ((await everybodyFits(deps, people, e!.people)) || (await placesOf(deps, people, e!.people, now)).covered.includes(profileId))) return { removal: true, coveredBy: 'household', period: e!.period }
    }
  }
  return { removal: false, coveredBy: null, period: null }
}

/** How many people the plan covers that belongs to the owner of this person's household. 0: none is on. */
export async function householdPeople(deps: BillingDeps, profileId: string, now = Date.now()): Promise<number> {
  const m = await deps.store.membershipOf(profileId)
  const owner = m?.status === 'active' ? (await deps.store.listMembers(m.householdId)).find((x) => x.role === 'owner') : undefined
  const e = owner ? await entitlementOf(deps, owner.profileId, now) : null
  return isEntitled(e, now) ? e!.people : 0
}

/** A place for everybody, and no count of who had one: then there is no need to work out who has one. */
const everybodyFits = async (deps: BillingDeps, people: readonly MemberRecord[], places: number): Promise<boolean> => people.length <= places && (await deps.store.getHousehold(people[0]!.householdId))?.seatsSmallerAt == null

const coveredOf = async (deps: BillingDeps, people: readonly MemberRecord[], places: number, now: number): Promise<string[]> => (await placesOf(deps, people, places, now)).covered

/**
 * Whom a household's plan covers, by profile id: the owner first, then the others in the order they were added, until the
 * places are taken. There can be more people than places after the plan was made smaller. Nobody is removed then: whoever
 * has no place is on hold, and gets one when somebody ahead of them leaves or the plan grows. An adult with a plan of
 * their own needs no place. `people`: the active members.
 *
 * Moving up counts like adding somebody: a plan covers its people and `SEAT_REPLACEMENTS` more in 12 months, counted from the
 * change of size. Without that, a plan for two could serve five people in turn, by removing them one after the other.
 * `held`: a place is free and nobody may have it yet for that reason.
 */
async function placesOf(deps: BillingDeps, people: readonly MemberRecord[], places: number, now: number): Promise<{ covered: string[]; held: boolean }> {
  // Dependents have no login, so they never have a plan of their own.
  const ownPlan = async (x: MemberRecord) => x.role !== 'owner' && x.kind === 'adult' && isEntitled(await entitlementOf(deps, x.profileId, now), now)
  const need = (await Promise.all(people.map(async (x) => ((await ownPlan(x)) ? null : x)))).filter((x) => x !== null)
  const first = (x: MemberRecord) => (x.role === 'owner' ? 0 : 1)
  const line = need.sort((a, b) => first(a) - first(b) || a.createdAt - b.createdAt || (a.profileId < b.profileId ? -1 : 1))
  const log = people.length ? await deps.store.placesGiven(people[0]!.householdId, people.map((x) => x.profileId)) : null
  if (!log) return { covered: line.slice(0, places).map((x) => x.profileId), held: false }
  const had = new Set(log.given)
  let left = places + SEAT_REPLACEMENTS - log.gone - had.size
  const covered: string[] = []
  const fresh: MemberRecord[] = []
  let passed = false
  for (const x of line) {
    if (covered.length === places) break
    if (!had.has(x.profileId)) {
      // The owner always has a place: it is their plan.
      if (left <= 0 && x.role !== 'owner') {
        passed = true
        continue
      }
      left--
      fresh.push(x)
    }
    covered.push(x.profileId)
  }
  if (fresh.length) await deps.store.givePlaces(people[0]!.householdId, fresh)
  return { covered, held: passed && covered.length < places }
}

/** The active members of a household who have no place on the owner's plan. Nobody while no plan is on: then there are no places. `held`: see `placesOf`. */
export async function withoutPlace(deps: BillingDeps, members: readonly MemberRecord[], now = Date.now()): Promise<{ ids: Set<string>; held: boolean }> {
  const none = { ids: new Set<string>(), held: false }
  const people = members.filter((x) => x.status === 'active')
  const owner = people.find((x) => x.role === 'owner')
  if (!owner || deps.env.mode === 'self' || deps.env.billingMode === 'beta') return none
  const e = await entitlementOf(deps, owner.profileId, now)
  if (!isEntitled(e, now) || (await everybodyFits(deps, people, e!.people))) return none
  const { covered, held } = await placesOf(deps, people, e!.people, now)
  const out = await Promise.all(people.map(async (x) => (covered.includes(x.profileId) || (await removalAccess(deps, x.profileId, now)).removal ? null : x.profileId)))
  return { ids: new Set(out.filter((id) => id !== null)), held }
}

/**
 * A household's plan and seats from its owner's entitlement: as many seats as the plan is for people. Without a plan one
 * seat; during the beta FAMILY_BETA gives as many as a plan can have.
 */
export function householdPlanFor(env: Pick<Env, 'familyBeta' | 'billingMode'>, owner: EntitlementInput | null, now: number): { plan: 'free' | PaidPlan; seats: number } {
  const on = isEntitled(owner, now)
  if (on && (owner!.people > 1 || env.billingMode !== 'beta')) return { plan: 'sepia', seats: owner!.people }
  if (env.billingMode === 'beta') return { plan: 'sepia', seats: env.familyBeta ? MAX_PEOPLE : 1 }
  return { plan: 'free', seats: 1 }
}

/**
 * The household whose plan for several people pays for this profile's AI work, with everyone it covers and its size: they
 * share one limit (packages/agent/src/budget.ts). Null for everybody else: a plan for one, the free audit, a self-hosted
 * install, a member the plan has no place for, and one with a plan of their own, whose work that plan pays for. A plan from
 * an access code counts like a bought one, and so does a beta household with seats for several.
 */
export async function sharedLimitOf(deps: Omit<BillingDeps, 'env'> & { env: BillingDeps['env'] & Pick<Env, 'familyBeta'> }, profileId: string, now = Date.now()): Promise<SharedLimit | null> {
  if (deps.env.mode === 'self' || deps.env.auditOnly) return null
  const m = await deps.store.membershipOf(profileId)
  if (m?.status !== 'active') return null
  const people = (await deps.store.listMembers(m.householdId)).filter((x) => x.status === 'active')
  const payer = people.find((x) => x.role === 'owner')
  if (!payer) return null
  const { plan, seats } = householdPlanFor(deps.env, await entitlementOf(deps, payer.profileId, now), now)
  if (plan === 'free' || seats < 2) return null
  const covered = await coveredOf(deps, people, seats, now)
  if (!covered.includes(profileId)) return null
  const h = await deps.store.getHousehold(m.householdId)
  return { payerId: payer.profileId, memberIds: covered, people: seats, ...(h?.seatsBefore ? { peopleBefore: h.seatsBefore, beforeAt: h.seatsBeforeAt } : {}) }
}

/** Can a plan be bought? Only with a store behind the API: RevenueCat, which is told nothing without its key. */
export const plansForSale = (env: Pick<Env, 'mode' | 'revenuecatSecretKey' | 'revenuecatWebhookAuth'>): boolean => env.mode !== 'self' && !!(env.revenuecatSecretKey || env.revenuecatWebhookAuth)

export async function billingStatus(deps: Deps, userId: string, profileId: string, now = Date.now()): Promise<BillingStatus> {
  const [bought, grants] = await Promise.all([deps.store.getEntitlement(userId), deps.store.listAccessGrants(userId)])
  // Removal is about the open profile. What covers somebody is about themselves: the owner of a plan is not "covered by the
  // household" because a child's profile is open, and has to be able to add people then too.
  const access = await removalAccess(deps, profileId, now)
  const mine = profileId === userId ? access : await removalAccess(deps, userId, now)
  const real = await counted(deps, userId, bought)
  const open = (await Promise.all(openNow(bought, now).map((o) => counted(deps, userId, o)))).filter((o) => o !== null)
  const live = pickEntitlement(real, grants, now)
  const on = isEntitled(live, now)
  // With nothing on, what is shown is what ended. A test purchase that does not count here is still shown as one.
  const e = on ? live : pickEntitlement(bought, grants, now)
  const pending = e?.pendingProductId ? productPlan(e.pendingProductId) : null
  return {
    mode: deps.env.billingMode,
    plan: on && e ? e.plan : 'free',
    people: on && e ? e.people : 0,
    period: on ? (e?.period ?? null) : null,
    // A plan whose time ran out before its EXPIRATION event arrived reads as expired.
    status: !e ? 'none' : !on && e.plan !== 'free' && e.status !== 'refunded' ? 'expired' : e.status,
    source: e?.source ?? null,
    productId: e?.productId ?? null,
    pending,
    expiresAt: e?.expiresAt ?? null,
    graceExpiresAt: e?.graceExpiresAt ?? null,
    willRenew: on && !!e?.willRenew,
    // Also while a bigger plan from a code is on: a subscription that still renews must stay easy to find and cancel.
    managementUrl: bought?.managementUrl ?? null,
    sandbox: e?.sandbox ?? false,
    removal: access.removal,
    coveredBy: mine.coveredBy,
    ...(on && live?.source === 'code' && real && isEntitled(real, now) ? { bought: { plan: real.plan as PaidPlan, people: real.people, period: real.period, status: real.status, source: real.source, expiresAt: real.expiresAt, willRenew: real.willRenew } } : {}),
    forSale: plansForSale(deps.env),
    ...(plansForSale(deps.env) && (await webClosed(deps)) ? { webClosed: true as const } : {}),
    ...(open.length ? { stillBilled: open.map(({ why, source }) => ({ why, source })) } : {}),
  }
}

/**
 * The subscriptions of an account that can still charge and give no plan at `now`: what the last read or event left on
 * record, and the plan in the record itself when its time ran out since and nobody said that it was canceled.
 */
function openNow(e: EntitlementInput | null, now: number): readonly OpenSubscription[] {
  const known = (e?.stillBilled ?? []).filter((o) => o.why === 'refunded' || now < o.since + STORE_RETRY_MS)
  if (!e || !e.source || e.source === 'code' || e.source === 'promotional' || e.expiresAt === null || isEntitled(e, now)) return known
  const { source, expiresAt, sandbox, managementUrl } = e
  const tried = (e.status === 'active' && e.willRenew) || e.status === 'billing_issue'
  if (!tried || now >= expiresAt + STORE_RETRY_MS || known.some((o) => o.source === source && o.why === 'unpaid')) return known
  return [...known, { why: 'unpaid', source, since: expiresAt, sandbox, managementUrl }]
}

// ───────────── applying a new state ─────────────

const STORE_NAME: Record<BillingSource, string> = { app_store: 'the App Store', play_store: 'Google Play', web: 'your Sepia billing page', promotional: 'Sepia', code: 'Sepia', other: 'the store you bought it in' }

/** "in the App Store", "on your Sepia billing page". */
const storeAt = (s: BillingSource): string => `${s === 'web' ? 'on' : 'in'} ${STORE_NAME[s]}`

const CANCEL_WHERE: Record<BillingSource, string> = {
  app_store: 'It was bought in the App Store and renews there until you cancel it. On your iPhone: Settings, your name, Subscriptions.',
  play_store: 'It was bought on Google Play and renews there until you cancel it. In the Play Store app: your profile picture, Payments and subscriptions, Subscriptions.',
  web: 'It was bought on the web and renews until you cancel it. Link, a Stripe company, took the payment: sign in at link.com with the email address you used at checkout, or use the billing page.',
  promotional: 'It renews until it is canceled where it was set up.',
  code: 'It came from a code. It does not renew and nothing is charged.',
  other: 'It renews in the store you bought it in until you cancel it there.',
}

/**
 * Deleting an account deletes our record of the plan, not the subscription: Apple, Google and Stripe keep charging
 * until it is cancelled with them, and Sepia cannot do that for the person. When a subscription is still renewing,
 * this is what to tell them. Null when nothing will be charged again. It names every one there is: the plan that is on, one
 * whose renewal is still being tried, and one that was refunded and never canceled.
 */
export function subscriptionNotice(e: EntitlementInput | null, now: number): { store: BillingSource; managementUrl: string | null; message: string; /** The plan that is on renews. false: only one that gives nothing now can be charged. */ renews: boolean } | null {
  if (!e) return null
  const at = (store: BillingSource, url: string | null) => `${CANCEL_WHERE[store]}${url ? ` You can also manage it here: ${url}` : ''}`
  const all: { store: BillingSource; url: string | null; text: string }[] = openNow(e, now).map((o) => ({
    store: o.source,
    url: o.managementUrl,
    text: `${o.why === 'refunded' ? 'A plan of yours was refunded, and its subscription is not canceled, so your card would be charged for it again.' : 'A payment for a plan of yours did not go through, and it is still being tried.'} ${at(o.source, o.managementUrl)}`,
  }))
  const renews = isEntitled(e, now) && e.willRenew && e.source !== 'promotional'
  if (renews) all.unshift({ store: e.source ?? 'other', url: e.managementUrl, text: at(e.source ?? 'other', e.managementUrl) })
  if (!all.length) return null
  return { store: all[0]!.store, managementUrl: all.find((x) => x.url)?.url ?? null, renews, message: `Deleting your Sepia account does not cancel ${all.length > 1 ? 'your subscriptions' : 'your subscription'}. ${all.map((x) => x.text).join(' ')}` }
}

/** Profiles a plan covers: the account itself, and in a household it owns as many others as the plan has places for. */
async function coveredProfiles(deps: Deps, userId: string, people: number, now: number): Promise<string[]> {
  const m = people > 1 ? await deps.store.membershipOf(userId) : null
  if (m?.role !== 'owner' || m.status !== 'active') return [userId]
  return coveredOf(deps, (await deps.store.listMembers(m.householdId)).filter((x) => x.status === 'active'), people, now)
}

/**
 * Adults who had a place on somebody's plan and have none now: their agent stops, and nobody else would tell them. The
 * people an owner manages have no login; the owner is told about them.
 */
async function tellUncovered(deps: Deps, had: readonly string[], ended: boolean, now: number): Promise<void> {
  for (const id of had) {
    const m = await deps.store.membershipOf(id)
    if (m?.kind !== 'adult' || (await removalAccess(deps, id, now)).removal) continue
    const what = ended ? 'The plan that covered you has ended.' : 'The plan that covered you now covers fewer people, and you are not one of them.'
    const then = 'Your agent sends nothing new. Requests already sent keep their place, and what brokers answer is still filed.'
    await deps.store.addEvent(id, { actor: 'system', kind: 'plan_ended', ref: null, summary: `${what} ${then}`, data: { plan: 'free', status: 'none' } })
    await billingEmail(deps, id, {
      subject: 'Your place on a shared plan has ended',
      headline: ['Your place on a shared plan has ended.', 'Your record stays yours.'],
      intro: 'Nothing new is sent from here on.',
      paragraphs: [`${what} Whoever owns your household manages that plan.`, `${then} Your account and your data stay as they are. You can still run the free audit, and export or delete your data at any time.`],
      button: { label: 'Open your account', url: `${deps.env.appUrl}/home` },
    })
  }
}

/** What an account had just before a change, for `planChanged` to compare with what it has now. */
interface Before {
  /** The plan that was on right before, or null. */
  plan: EntitlementInput | null
  /** A plan was on at the last moment the changed record was in effect. */
  ran: boolean
  /** How many people the plan covered that was on then. */
  people: number
}

/**
 * Act on a change of an account's plan, wherever it came from (a store, or a code): the owner's household plan and
 * seats follow it; when a plan comes into effect every covered agent is woken (letters and opt-outs waiting since the
 * audit start now); the activity feed says what happened, and an end is also emailed. Returns whether it said so.
 */
async function planChanged(deps: Deps, userId: string, before: Before, live: EntitlementInput | null, now: number, moved = false): Promise<boolean> {
  const is = isEntitled(live, now)
  const billed = deps.env.billingMode === 'live'
  const had = billed ? (await coveredProfiles(deps, userId, before.people, now)).filter((id) => id !== userId) : []
  const m = await deps.store.membershipOf(userId)
  if (m?.role === 'owner' && m.status === 'active') {
    const h = await deps.store.getHousehold(m.householdId)
    const want = householdPlanFor(deps.env, live, now)
    if (h && (h.plan !== want.plan || h.seats !== want.seats)) {
      await deps.store.setHouseholdPlan(h.id, want.plan, want.seats)
      deps.log.info('household plan changed', { householdId: h.id, plan: want.plan, seats: want.seats })
    }
  }
  const data = { plan: live?.plan ?? 'free', people: live?.people ?? 0, status: live?.status ?? 'none' }
  if (is && live && (!before.plan || before.plan.people !== live.people || (before.plan.source === 'code' && live.source !== 'code'))) {
    const c = await deps.store.getCustomer(userId)
    // Only what is true now: before the first letters are approved, or while letters are held, the agent sends nothing.
    const working = billed && c?.firstLettersApprovedAt != null && c.status === 'active' && !(await deps.outbound.paused())
    // The plan was made smaller than the household. Nobody is removed, so the owner has to hear who is left out.
    const left = m?.role === 'owner' ? (await withoutPlace(deps, await deps.store.listMembers(m.householdId), now)).ids.size : 0
    const out = billed && left ? ` ${left === 1 ? 'One person' : `${left} people`} in your household ${left === 1 ? 'has' : 'have'} no place on it, and nothing new is sent for them. The People page shows who. There you can remove somebody, or add people to your plan.` : ''
    const free = live.source === 'code' && live.expiresAt ? ` It is free until ${dayOf(live.expiresAt)}. It does not renew, and nothing is charged for it.` : ''
    await deps.store.addEvent(userId, { actor: 'system', kind: 'plan_started', ref: null, summary: `${planName(live.people)} is on.${out}${free}${working ? ' Your agent is removing your data.' : ''}`, data })
    if (billed) {
      await tellUncovered(deps, had, false, now)
      for (const id of await coveredProfiles(deps, userId, live.people, now)) {
        const p = await deps.store.getCustomer(id)
        if (p?.firstLettersApprovedAt && p.status !== 'paused') await deps.jobs.enqueueTurn(id, { type: 'tick' })
      }
    }
    return true
  }
  // A failed payment is not an end yet: the store says so with an EXPIRATION. RevenueCat sends the two notices of a
  // failed payment at the same moment, and the one that brings the grace period can be the second.
  if (before.ran && !is && live?.status !== 'billing_issue' && !(await endAnnounced(deps, userId))) {
    // Its renewal was not paid, and the store goes on trying: another purchase would be charged beside it.
    const tried = !moved && live ? openNow(live, now).find((o) => o.why === 'unpaid' && o.source === live.source) : undefined
    const what = moved ? 'Your plan was moved to another Sepia account.' : tried ? 'Your plan has stopped, because its renewal has not been paid.' : live?.status === 'refunded' ? 'Your plan was refunded and has ended.' : live?.source === 'code' ? 'Your free plan has ended.' : 'Your plan has ended.'
    await deps.store.addEvent(userId, { actor: 'system', kind: 'plan_ended', ref: null, summary: billed ? `${what} Your agent sends nothing new. Requests already sent keep their place, and what brokers answer is still filed.` : what, data })
    // `?code`: an address with it stays in the browser on an iPhone, where the app has no field for one (deploy/Caddyfile).
    const next = moved
      ? 'A plan covers one Sepia account at a time. It moves when somebody chooses Restore purchases, or buys a plan, in another Sepia account on a phone with the same Apple or Google account. To bring it back, sign in to this account on that phone and choose Restore purchases under Your plan.'
      : tried
        ? `The payment is still being tried. Update your card ${storeAt(tried.source)}${tried.managementUrl ? ` (${tried.managementUrl})` : ''}, and the plan goes on by itself. Do not buy another one: both would be charged. If you do not want the plan any more, cancel it there.`
        : plansForSale(deps.env)
          ? `To carry on with removal, choose a plan in the app: ${deps.env.appUrl}`
          : `Plans cannot be bought yet. If you have another code, enter it here to carry on with removal: ${deps.env.appUrl}/plan?code=`
    const url = tried ? (tried.managementUrl ?? `${deps.env.appUrl}/plan`) : moved || plansForSale(deps.env) ? `${deps.env.appUrl}/plan` : `${deps.env.appUrl}/plan?code=`
    await billingEmail(deps, userId, {
      subject: moved ? 'Your plan was moved' : 'Your plan has ended',
      headline: [moved ? 'Your plan was moved.' : 'Your plan has ended.', 'Your record stays.'],
      intro: 'Nothing new is sent from here on.',
      paragraphs: [
        ...(what === 'Your plan has ended.' ? [] : [what]),
        ...(await recordLine(deps, userId)),
        'No new letters, web forms or opt-outs, and no reminders. Requests that were already sent keep their place, and what brokers answer is still filed, so you can see how each one ended. You can still run the free audit, and export or delete your data at any time.',
        next,
      ],
      button: { label: tried ? 'Update your card' : 'Open your plan', url },
    })
    await tellUncovered(deps, had, true, now)
    return true
  }
  return false
}

const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })

/**
 * A line in the activity feed is seen only by someone who is looking. A plan ending or a payment failing is also
 * emailed to the login's address: no removal results, no broker names, only what changed and what to do.
 */
async function billingEmail(deps: Deps, userId: string, mail: AccountMail): Promise<void> {
  const to = deps.env.billingMode === 'live' ? (await deps.store.getUser(userId))?.email : null
  if (!to) return
  const { discreet } = await deps.store.getNoticeState(userId)
  await deps.mail.send({ to, ...accountMail(deps, { why: 'This email is about your plan, so it always comes.', ...mail }, !!discreet) }).catch((err) => deps.log.warn('billing email not sent', { err }))
}

/** What was done until now, counted from the requests. Nothing when nothing was ever sent. */
async function recordLine(deps: Deps, userId: string): Promise<string[]> {
  const { standing: s } = factsOf(await deps.store.progressRecord(userId), await deps.store.listListings(userId), Date.now())
  if (!s.written) return []
  const parts = [`${s.written} ${s.written === 1 ? 'company was' : 'companies were'} written to`, ...(s.deleted ? [`${s.deleted} ${s.deleted === 1 ? 'says it' : 'say they'} deleted you`] : []), ...(s.pagesGone ? [`${s.pagesGone} ${s.pagesGone === 1 ? 'page is' : 'pages are'} gone`] : []), ...(s.waiting ? [`${s.waiting} ${s.waiting === 1 ? 'answer is' : 'answers are'} still due`] : [])]
  return [`${parts.join(', ')}.`]
}

/** Save a new state of what the account bought, and act on what changed (`planChanged`). */
export async function applyEntitlement(deps: Deps, userId: string, prev: EntitlementRecord | null, next: EntitlementInput, now = Date.now(), moved = false): Promise<EntitlementRecord> {
  const saved = await deps.store.saveEntitlement(userId, next)
  const grants = await deps.store.listAccessGrants(userId)
  const had = await counted(deps, userId, prev)
  const was = pickEntitlement(had, grants, now)
  // Was a plan on that now ends? Asked at the last moment the stored record was in effect, not now. A plan that
  // runs out at its normal end is reported after that moment (the store's EXPIRATION comes late, and so does one
  // after a cancellation or a failed payment), so asked "now" it was already off and its end was never announced.
  const last = Math.min(now, had?.expiresAt != null ? Math.max(had.expiresAt, had.graceExpiresAt ?? 0) - 1 : now)
  const bought = await counted(deps, userId, saved)
  const live = pickEntitlement(bought, grants, now)
  const said = await planChanged(deps, userId, { plan: isEntitled(was, now) ? was : null, ran: isEntitled(had, last), people: isEntitled(was, now) ? was!.people : isEntitled(had, last) ? had!.people : 0 }, isEntitled(live, now) ? live : bought, now, moved)
  if (said || !isEntitled(bought, now)) return saved

  const add = (summary: string, kind: string) => deps.store.addEvent(userId, { actor: 'system', kind, ref: null, summary, data: { plan: saved.plan, status: saved.status } })
  if (saved.status === 'billing_issue' && prev?.status !== 'billing_issue') {
    const until = Math.max(saved.expiresAt ?? 0, saved.graceExpiresAt ?? 0)
    // The email carries the address, also for a plan bought on the web: the phone apps may not link there and point to it.
    const fix = `Update it ${storeAt(saved.source ?? 'other')}${until ? `; your plan stays on until ${new Date(until).toISOString().slice(0, 10)}` : ''}.`
    await add(`A payment for your plan failed. ${fix}`, 'plan_billing_issue')
    await billingEmail(deps, userId, {
      subject: 'There is a problem with your plan',
      headline: ['Your card was not accepted.', until ? `The work carries on until ${dayOf(until)}.` : 'It is being tried again.'],
      intro: `The charge for your plan did not go through. ${fix}`,
      paragraphs: ['If it does not go through, the plan ends and your agent stops sending anything new. Requests already sent keep their place.'],
      button: { label: 'Update your card', url: saved.managementUrl ?? `${deps.env.appUrl}/plan` },
    })
  } else if (saved.status === 'cancelled' && prev?.status !== 'cancelled' && saved.expiresAt) {
    await add(`Your plan will not renew. It stays on until ${new Date(saved.expiresAt).toISOString().slice(0, 10)}.`, 'plan_cancelled')
    await billingEmail(deps, userId, {
      subject: 'Your plan will not renew',
      headline: ['Your plan will not renew.', `It runs until ${dayOf(saved.expiresAt)}.`],
      intro: 'We keep working until then.',
      paragraphs: ['After that nothing new is sent, and replies that still arrive are filed for you. Everything stays yours to read and download.'],
      button: { label: 'Open your plan', url: `${deps.env.appUrl}/plan` },
    })
  }
  return saved
}

/** A code was used: act on the plan it gave. A longer run of the plan already on is said too, so the use is on record. */
export async function grantStarted(deps: Deps, userId: string, grant: AccessGrantRecord, now = Date.now()): Promise<void> {
  const [record, grants] = await Promise.all([deps.store.getEntitlement(userId), deps.store.listAccessGrants(userId)])
  const bought = await counted(deps, userId, record)
  const was = pickEntitlement(bought, grants.filter((g) => g.id !== grant.id), now)
  const live = pickEntitlement(bought, grants, now)
  const on = isEntitled(was, now) ? was : null
  if (!(await planChanged(deps, userId, { plan: on, ran: false, people: on?.people ?? 0 }, live, now)))
    await deps.store.addEvent(userId, { actor: 'system', kind: 'plan_extended', ref: null, summary: `${planName(grant.people)} now stays on until ${dayOf(grant.expiresAt)}. It does not renew, and nothing is charged for it.`, data: { plan: grant.plan, people: grant.people } })
}

/** A plan from a code came to its day, or was taken back: tell the person and give the household its plan back. Once. */
export async function grantEnded(deps: Deps, grant: AccessGrantRecord, now = Date.now()): Promise<void> {
  if (!grant.userId || !(await deps.store.endAccessGrant(grant.id))) return
  const [record, grants] = await Promise.all([deps.store.getEntitlement(grant.userId), deps.store.listAccessGrants(grant.userId)])
  const bought = await counted(deps, grant.userId, record)
  const last = endOf(grant) - 1
  const was = pickEntitlement(bought, grants, last)
  await planChanged(deps, grant.userId, { plan: was, ran: isEntitled(was, last), people: isEntitled(was, last) ? was!.people : 0 }, pickEntitlement(bought, grants, now), now)
}

/** The daily tick: every plan from a code whose time is up. It was off from its last moment; this says so. */
export async function endGrants(deps: Deps, now = Date.now()): Promise<number> {
  const due = await deps.store.grantsToEnd()
  for (const g of due) await grantEnded(deps, g, now)
  return due.length
}

/** The end of the plan now in the record was already announced: said once, however many late events repeat it. */
async function endAnnounced(deps: Deps, userId: string): Promise<boolean> {
  const [ended, started] = await Promise.all([deps.store.eventStats(userId, 'plan_ended'), deps.store.eventStats(userId, 'plan_started')])
  return ended.lastAt !== null && ended.lastAt >= (started.lastAt ?? 0)
}

/**
 * The daily tick, for a lost webhook: a plan still marked on whose time (and grace) ran out more than a day ago is
 * marked expired here, so its end is announced and the record says what is true. A day of slack leaves room for the
 * store's own renewal event to arrive first.
 */
export async function expireLapsed(deps: Deps, now = Date.now()): Promise<number> {
  let n = 0
  for (const userId of await deps.store.listLapsedEntitlements(now - DAY)) {
    await inTurn(userId, async () => {
      const prev = await deps.store.getEntitlement(userId)
      // The day is the slack here, so the hours a renewal may be late are not added to it (RENEWAL_LEEWAY_MS).
      if (!prev || isEntitled({ ...prev, willRenew: false }, now - DAY)) return
      await applyEntitlement(deps, userId, prev, { ...strip(prev), status: 'expired', willRenew: false, stillBilled: openNow(prev, now) }, now)
      n++
    })
  }
  return n
}

const lanes = new Map<string, Promise<unknown>>()

/**
 * One change at a time per account. RevenueCat sends BILLING_ISSUE, CANCELLATION and EXPIRATION at the same moment, and
 * each is read, worked out and saved: side by side, the older one could be saved last and a person told twice. The API
 * is one process, so a queue in memory is enough. https://www.revenuecat.com/docs/integrations/webhooks/event-flows
 */
function inTurn<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const run = (lanes.get(userId) ?? Promise.resolve()).then(fn, fn)
  const settled = run.catch(() => {}).then(() => {
    if (lanes.get(userId) === settled) lanes.delete(userId)
  })
  lanes.set(userId, settled)
  return run
}

/** Re-read one account from RevenueCat and apply it. No-op (returns the cache) without REVENUECAT_SECRET_KEY. */
export async function reconcileBilling(deps: Deps, userId: string, now = Date.now()): Promise<EntitlementRecord | null> {
  const { revenuecat, store } = deps
  if (!revenuecat) return store.getEntitlement(userId)
  return inTurn(userId, async () => {
    const prev = await store.getEntitlement(userId)
    const next = stateFromSubscriber(ourSubscriber(deps.env.stripeProducts, await revenuecat.getSubscriber(userId)), prev, now)
    if (next.source === 'web' && next.productId && !productPlan(next.productId)) deps.log.warn('a web plan has a product id that STRIPE_PRODUCTS does not name', { productId: next.productId })
    if (!prev && next.status === 'none') return null
    return applyEntitlement(deps, userId, prev, next, now)
  })
}

/** The daily tick: queue a reconcile for paid accounts expiring within two days or not read for a week. */
export async function scheduleReconciles(deps: Deps, now = Date.now()): Promise<number> {
  if (!deps.revenuecat) return 0
  const ids = await deps.store.listEntitlementsToRefresh(now + 2 * DAY, now - 7 * DAY)
  for (const id of ids) await deps.jobs.enqueueReconcile(id)
  return ids.length
}

const ANON = /^\$RCAnonymousID:/

/** Our user for a RevenueCat event: the App User ID, else its original id or an alias that is one of our users. */
async function userFor(deps: Deps, ids: (string | null | undefined)[]): Promise<string | null> {
  for (const id of new Set(ids.filter((x): x is string => !!x && !ANON.test(x)))) if (await deps.store.getUser(id)) return id
  return null
}

export type WebhookOutcome = { status: 'applied' | 'duplicate' | 'stale' | 'ignored' | 'unknown_user' | 'test'; userId: string | null }

/** One webhook delivery. Idempotent: the event id is recorded after it is applied, and a seen id is skipped. */
export async function handleRevenueCatEvent(deps: Deps, sent: RevenueCatEvent, now = Date.now()): Promise<WebhookOutcome> {
  const ev = ourEvent(deps.env.stripeProducts, sent)
  if (ev.type === 'TEST') return { status: 'test', userId: null }
  if (await deps.store.billingEventSeen(ev.id)) return { status: 'duplicate', userId: null }
  const at = ev.event_timestamp_ms ?? now

  if (ev.type === 'TRANSFER') {
    // A restore moved the purchase to another App User ID (the same Apple or Google account signed into two Sepia
    // accounts). The losing side ends here, so its owner is told why. The REST state of both sides is the truth.
    const from = await Promise.all((ev.transferred_from ?? []).map((id) => userFor(deps, [id])))
    const to = await Promise.all((ev.transferred_to ?? []).map((id) => userFor(deps, [id])))
    for (const id of [...from, ...to]) {
      if (!id) continue
      if (from.includes(id) && !to.includes(id)) await inTurn(id, () => movedAway(deps, id, ev, at, now))
      if (deps.revenuecat) await deps.jobs.enqueueReconcile(id)
    }
    const first = [...to, ...from].find((x) => !!x) ?? null
    await deps.store.recordBillingEvent({ id: ev.id, userId: first, type: ev.type, at })
    return { status: first ? 'applied' : 'unknown_user', userId: first }
  }

  const userId = await userFor(deps, [ev.app_user_id, ev.original_app_user_id, ...(ev.aliases ?? [])])
  if (!userId) {
    await deps.store.recordBillingEvent({ id: ev.id, userId: null, type: ev.type, at })
    return { status: 'unknown_user', userId: null }
  }
  return inTurn(userId, async (): Promise<WebhookOutcome> => {
    // Again, now that it is this event's turn: the same delivery may have been waiting twice.
    if (await deps.store.billingEventSeen(ev.id)) return { status: 'duplicate', userId: null }
    const prev = await deps.store.getEntitlement(userId)
    let status: WebhookOutcome['status'] = 'ignored'
    if (prev?.lastEventAt != null && at < prev.lastEventAt) status = 'stale'
    else {
      const next = stateFromEvent(prev, ev, now)
      if (next) {
        await applyEntitlement(deps, userId, prev, next, now)
        status = 'applied'
      }
    }
    await deps.store.recordBillingEvent({ id: ev.id, userId, type: ev.type, at })
    // After any event, also one that says nothing by itself: a TEMPORARY_ENTITLEMENT_GRANT names no product, an
    // immediate change on Google Play names no new one, and types can be added at any time.
    // https://www.revenuecat.com/docs/integrations/webhooks "Syncing Subscription Status"
    if (deps.revenuecat) await deps.jobs.enqueueReconcile(userId)
    return { status, userId }
  })
}

/** The store moved this account's plan to another one. Only the plan the event is about, and not one bought since. */
async function movedAway(deps: Deps, userId: string, ev: RevenueCatEvent, at: number, now: number): Promise<void> {
  const prev = await deps.store.getEntitlement(userId)
  if (!prev || !isEntitled(prev, now) || (prev.lastEventAt !== null && at < prev.lastEventAt)) return
  if (ev.store && sourceOf(ev.store) !== prev.source) return
  if (ev.environment && isTest(ev.environment, ev.store) !== prev.sandbox) return
  await applyEntitlement(deps, userId, prev, { ...strip(prev), status: 'expired', willRenew: false, pendingProductId: null, expiresAt: Math.min(at, now), graceExpiresAt: null, lastEventAt: at, stillBilled: (prev.stillBilled ?? []).filter((o) => o.source !== prev.source) }, now, true)
}

/** Constant-time comparison of the Authorization header with REVENUECAT_WEBHOOK_AUTH. */
export function webhookAuthorized(expected: string | null, given: string | undefined): boolean {
  if (!expected || !given) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(given, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

// ───────────── routes ─────────────

/** Public: RevenueCat calls it with the shared secret in the Authorization header. Registered before sign-in. */
export function billingWebhookRoute(app: Hono<Vars>, deps: Deps) {
  app.post('/api/billing/revenuecat', async (c) => {
    if (deps.env.mode === 'self' || !deps.env.revenuecatWebhookAuth) return c.json({ error: 'not_found' }, 404)
    if (!webhookAuthorized(deps.env.revenuecatWebhookAuth, c.req.header('authorization'))) return c.json({ error: 'unauthorized' }, 401)
    let body: unknown
    try {
      body = JSON.parse(await c.req.text())
    } catch {
      return c.json({ error: 'invalid_json' }, 400)
    }
    const parsed = RevenueCatWebhook.safeParse(body)
    if (!parsed.success) return c.json({ error: 'invalid_input' }, 400)
    const ev = parsed.data.event
    const out = await handleRevenueCatEvent(deps, ev)
    // Ids and types only: never product prices or the person's details.
    deps.log.info('revenuecat webhook', { eventId: ev.id, type: ev.type, outcome: out.status, environment: ev.environment ?? null })
    return c.json({ ok: true, outcome: out.status })
  })
}

/** Signed in. GET is the account's billing state; POST /sync re-reads RevenueCat first (after a purchase or restore). */
export function billingRoutes(app: Hono<Vars>, deps: Deps) {
  const status = (c: Context<Vars>) => billingStatus(deps, c.get('userId'), c.get('profileId'))
  app.get('/api/billing/me', async (c) => c.json(await status(c)))
  app.post('/api/billing/sync', async (c) => {
    if (deps.env.mode !== 'self' && deps.revenuecat) {
      try {
        await reconcileBilling(deps, c.get('userId'))
      } catch (err) {
        deps.log.warn('billing sync failed', { err })
        return c.json({ error: 'billing_unavailable', message: 'Could not reach the billing service. Try again in a minute.' }, 503)
      }
    }
    return c.json(await status(c))
  })
}
