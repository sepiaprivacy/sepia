// The billing state machine, without a database: how each RevenueCat webhook event and REST subscriber changes the
// cached entitlement, when a plan is in effect, and what a household gets.

import { describe, expect, it } from 'vitest'
import type { RevenueCatEvent, RevenueCatSubscriber } from '@sepia/contracts'
import type { EntitlementInput, EntitlementRecord } from '@sepia/db'
import { EMPTY_ENTITLEMENT, householdPlanFor, isEntitled, productPlan, sourceOf, stateFromEvent, stateFromSubscriber, webhookAuthorized } from '../src/billing.ts'

const DAY = 86_400_000
const T = Date.UTC(2027, 0, 10, 12)
let n = 0
const ev = (type: string, over: Partial<RevenueCatEvent> = {}): RevenueCatEvent => ({
  id: `evt_${++n}`,
  type,
  app_user_id: 'u1',
  product_id: 'sepia_yearly',
  entitlement_ids: ['sepia'],
  event_timestamp_ms: T,
  purchased_at_ms: T,
  expiration_at_ms: T + 365 * DAY,
  environment: 'PRODUCTION',
  store: 'APP_STORE',
  ...over,
})
const rec = (i: EntitlementInput | null): EntitlementRecord | null => (i ? { ...i, userId: 'u1', updatedAt: 0 } : null)
/** Apply events in order, as the webhook would. */
const run = (...events: RevenueCatEvent[]) => events.reduce<EntitlementRecord | null>((prev, e) => rec(stateFromEvent(prev, e, T)) ?? prev, null)

describe('products', () => {
  it('reads plan and period from App Store, Play (subscription:base plan) and web ids', () => {
    expect(productPlan('sepia_yearly')).toEqual({ plan: 'sepia', period: 'yearly' })
    expect(productPlan('sepia:monthly')).toEqual({ plan: 'sepia', period: 'monthly' })
    expect(productPlan('family:yearly')).toEqual({ plan: 'family', period: 'yearly' })
    expect(productPlan('com.sepiaprivacy.family.monthly')).toEqual({ plan: 'family', period: 'monthly' })
    expect(productPlan('sepia_annual')).toEqual({ plan: 'sepia', period: 'yearly' })
    expect(productPlan('coins_100')).toBeNull()
    expect(productPlan(null)).toBeNull()
  })

  it('maps RevenueCat stores to where the plan is managed', () => {
    expect([sourceOf('APP_STORE'), sourceOf('PLAY_STORE'), sourceOf('RC_BILLING'), sourceOf('STRIPE'), sourceOf('PROMOTIONAL'), sourceOf('AMAZON'), sourceOf(null)]).toEqual([
      'app_store', 'play_store', 'web', 'web', 'promotional', 'other', null,
    ])
  })
})

describe('webhook events', () => {
  it('purchase: active, renewing, until the period ends', () => {
    const e = run(ev('INITIAL_PURCHASE'))!
    expect(e).toMatchObject({ plan: 'sepia', period: 'yearly', status: 'active', willRenew: true, source: 'app_store', productId: 'sepia_yearly', expiresAt: T + 365 * DAY, sandbox: false })
    expect(isEntitled(e, T + DAY)).toBe(true)
    expect(isEntitled(e, T + 366 * DAY)).toBe(false) // expiry takes effect with no event at all
  })

  it('renewal moves the expiry forward', () => {
    const e = run(ev('INITIAL_PURCHASE'), ev('RENEWAL', { event_timestamp_ms: T + 365 * DAY, expiration_at_ms: T + 730 * DAY }))!
    expect(e).toMatchObject({ status: 'active', expiresAt: T + 730 * DAY, lastEventAt: T + 365 * DAY })
  })

  it('cancellation keeps the plan until it expires; uncancellation renews again; expiration ends it', () => {
    let e = run(ev('INITIAL_PURCHASE'), ev('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: T + DAY }))!
    expect(e).toMatchObject({ status: 'cancelled', willRenew: false, expiresAt: T + 365 * DAY })
    expect(isEntitled(e, T + 2 * DAY)).toBe(true)
    e = rec(stateFromEvent(e, ev('UNCANCELLATION', { event_timestamp_ms: T + 2 * DAY }), T))!
    expect(e).toMatchObject({ status: 'active', willRenew: true })
    e = rec(stateFromEvent(e, ev('EXPIRATION', { event_timestamp_ms: T + 365 * DAY, expiration_reason: 'UNSUBSCRIBE' }), T))!
    expect(e).toMatchObject({ status: 'expired', willRenew: false })
    expect(isEntitled(e, T)).toBe(false)
  })

  it('billing issue: the plan stays on through the grace period, then ends', () => {
    const grace = T + 365 * DAY + 16 * DAY
    const e = run(ev('INITIAL_PURCHASE'), ev('BILLING_ISSUE', { event_timestamp_ms: T + 365 * DAY, expiration_at_ms: T + 365 * DAY, grace_period_expiration_at_ms: grace }))!
    expect(e).toMatchObject({ status: 'billing_issue', graceExpiresAt: grace })
    expect(isEntitled(e, T + 370 * DAY)).toBe(true)
    expect(isEntitled(e, grace + 1)).toBe(false)
    // Paid after all: the renewal clears the issue.
    const ok = rec(stateFromEvent(e, ev('RENEWAL', { event_timestamp_ms: T + 371 * DAY, expiration_at_ms: T + 736 * DAY }), T))!
    expect(ok).toMatchObject({ status: 'active', graceExpiresAt: null })
    // A cancellation for a billing error is a billing issue too, not the person's choice.
    expect(run(ev('INITIAL_PURCHASE'), ev('CANCELLATION', { cancel_reason: 'BILLING_ERROR' }))!.status).toBe('billing_issue')
  })

  it('refund ends the plan at once; a reversed refund restores it', () => {
    const e = run(ev('INITIAL_PURCHASE'), ev('CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: T + 3 * DAY }))!
    expect(e).toMatchObject({ status: 'refunded', willRenew: false, expiresAt: T + 3 * DAY })
    expect(isEntitled(e, T + 3 * DAY)).toBe(false)
    expect(isEntitled(e, T)).toBe(false) // refunded is never in effect, whatever the dates
    const back = rec(stateFromEvent(e, ev('REFUND_REVERSED', { event_timestamp_ms: T + 4 * DAY }), T))!
    expect(back.status).toBe('active')
    expect(isEntitled(back, T + 5 * DAY)).toBe(true)
  })

  it('upgrade Sepia → Family takes effect now; downgrade Family → Sepia waits for the renewal', () => {
    const up = run(ev('INITIAL_PURCHASE'), ev('PRODUCT_CHANGE', { new_product_id: 'family_yearly', event_timestamp_ms: T + DAY }))!
    expect(up).toMatchObject({ plan: 'family', period: 'yearly', productId: 'family_yearly', pendingProductId: null, status: 'active' })

    const fam = { product_id: 'family_monthly', entitlement_ids: ['sepia', 'family'], expiration_at_ms: T + 30 * DAY }
    let down = run(ev('INITIAL_PURCHASE', fam), ev('PRODUCT_CHANGE', { ...fam, new_product_id: 'sepia_monthly', event_timestamp_ms: T + DAY }))!
    expect(down).toMatchObject({ plan: 'family', productId: 'family_monthly', pendingProductId: 'sepia_monthly' })
    expect(isEntitled(down, T + 2 * DAY)).toBe(true)
    down = rec(stateFromEvent(down, ev('RENEWAL', { product_id: 'sepia_monthly', entitlement_ids: ['sepia'], event_timestamp_ms: T + 30 * DAY, expiration_at_ms: T + 60 * DAY }), T))!
    expect(down).toMatchObject({ plan: 'sepia', period: 'monthly', productId: 'sepia_monthly', pendingProductId: null })
  })

  it('monthly ↔ yearly is a pending change until the renewal', () => {
    const m = { product_id: 'sepia_monthly', expiration_at_ms: T + 30 * DAY }
    let e = run(ev('INITIAL_PURCHASE', m), ev('PRODUCT_CHANGE', { ...m, new_product_id: 'sepia_yearly', event_timestamp_ms: T + DAY }))!
    expect(e).toMatchObject({ period: 'monthly', pendingProductId: 'sepia_yearly' })
    e = rec(stateFromEvent(e, ev('RENEWAL', { product_id: 'sepia_yearly', event_timestamp_ms: T + 30 * DAY, expiration_at_ms: T + 395 * DAY }), T))!
    expect(e).toMatchObject({ period: 'yearly', pendingProductId: null })
  })

  it('an event about another, lesser subscription does not replace or end the plan in effect', () => {
    const fam = run(ev('INITIAL_PURCHASE', { product_id: 'family_yearly', entitlement_ids: ['sepia', 'family'] }))!
    const both = rec(stateFromEvent(fam, ev('INITIAL_PURCHASE', { product_id: 'sepia_monthly', store: 'RC_BILLING', event_timestamp_ms: T + DAY }), T))!
    expect(both).toMatchObject({ plan: 'family', productId: 'family_yearly', source: 'app_store' })
    const after = rec(stateFromEvent(both, ev('EXPIRATION', { product_id: 'sepia_monthly', event_timestamp_ms: T + 40 * DAY }), T))!
    expect(after).toMatchObject({ plan: 'family', status: 'active' })
  })

  it('sandbox purchases are marked; unrelated event types change nothing', () => {
    expect(run(ev('INITIAL_PURCHASE', { environment: 'SANDBOX' }))!.sandbox).toBe(true)
    expect(stateFromEvent(null, ev('INVOICE_ISSUANCE'), T)).toBeNull()
    expect(stateFromEvent(null, ev('INITIAL_PURCHASE', { product_id: 'coins', entitlement_ids: [] }), T)).toBeNull()
  })

  it('entitlement ids win over the product id', () => {
    expect(run(ev('INITIAL_PURCHASE', { product_id: 'promo_1', entitlement_ids: ['family'] }))!.plan).toBe('family')
  })
})

describe('REST subscriber', () => {
  const iso = (t: number) => new Date(t).toISOString()
  const sub = (over: Partial<RevenueCatSubscriber['subscriber']> = {}): RevenueCatSubscriber => ({
    subscriber: { management_url: 'https://apps.apple.com/account/subscriptions', entitlements: {}, subscriptions: {}, ...over },
  })

  it('picks Family over Sepia when both are active', () => {
    const e = stateFromSubscriber(
      sub({
        entitlements: { sepia: { expires_date: iso(T + 300 * DAY), product_identifier: 'family:yearly' }, family: { expires_date: iso(T + 300 * DAY), product_identifier: 'family:yearly' } },
        subscriptions: { 'family:yearly': { expires_date: iso(T + 300 * DAY), store: 'PLAY_STORE', is_sandbox: true } },
      }),
      null,
      T,
    )
    expect(e).toMatchObject({ plan: 'family', period: 'yearly', status: 'active', source: 'play_store', willRenew: true, sandbox: true, refreshedAt: T, managementUrl: 'https://apps.apple.com/account/subscriptions' })
  })

  it('reads cancelled, billing issue with grace, refunded and expired', () => {
    const one = (s: Record<string, unknown>, expires = T + 10 * DAY, grace?: number) =>
      stateFromSubscriber(sub({ entitlements: { sepia: { expires_date: iso(expires), product_identifier: 'sepia_yearly', ...(grace ? { grace_period_expires_date: iso(grace) } : {}) } }, subscriptions: { sepia_yearly: { store: 'RC_BILLING', ...s } } }), null, T)
    expect(one({ unsubscribe_detected_at: iso(T - DAY) })).toMatchObject({ status: 'cancelled', willRenew: false, source: 'web' })
    const issue = one({ billing_issues_detected_at: iso(T - DAY) }, T - DAY, T + 5 * DAY)
    expect(issue).toMatchObject({ status: 'billing_issue', graceExpiresAt: T + 5 * DAY })
    expect(isEntitled(issue, T)).toBe(true)
    expect(one({ refunded_at: iso(T - DAY) }, T - DAY).status).toBe('refunded')
    expect(one({}, T - DAY)).toMatchObject({ status: 'expired', plan: 'sepia' })
  })

  it('no entitlements: free; a lifetime grant (no expiry) is in effect', () => {
    expect(stateFromSubscriber(sub(), null, T)).toMatchObject({ plan: 'free', status: 'none', refreshedAt: T })
    const life = stateFromSubscriber(sub({ entitlements: { sepia: { expires_date: null, product_identifier: 'rc_promo_sepia_lifetime' } } }), null, T)
    expect(life).toMatchObject({ plan: 'sepia', status: 'active', expiresAt: null, source: 'promotional' })
    expect(isEntitled(life, T + 9999 * DAY)).toBe(true)
  })
})

describe('households and the webhook secret', () => {
  const family = { ...EMPTY_ENTITLEMENT, plan: 'family' as const, status: 'active' as const, expiresAt: T + DAY }
  const sepia = { ...family, plan: 'sepia' as const }

  it('Family gives 4 seats; otherwise one (FAMILY_BETA still gives 4 during the beta)', () => {
    expect(householdPlanFor({ billingMode: 'live', familyBeta: false }, family, T)).toEqual({ plan: 'family', seats: 4 })
    expect(householdPlanFor({ billingMode: 'live', familyBeta: true }, sepia, T)).toEqual({ plan: 'sepia', seats: 1 })
    expect(householdPlanFor({ billingMode: 'live', familyBeta: true }, null, T)).toEqual({ plan: 'free', seats: 1 })
    expect(householdPlanFor({ billingMode: 'live', familyBeta: false }, family, T + 2 * DAY)).toEqual({ plan: 'free', seats: 1 }) // expired
    expect(householdPlanFor({ billingMode: 'beta', familyBeta: true }, null, T)).toEqual({ plan: 'family', seats: 4 })
    expect(householdPlanFor({ billingMode: 'beta', familyBeta: false }, null, T)).toEqual({ plan: 'sepia', seats: 1 })
  })

  it('compares the Authorization header exactly', () => {
    expect(webhookAuthorized('Bearer s3cret', 'Bearer s3cret')).toBe(true)
    expect(webhookAuthorized('Bearer s3cret', 'Bearer s3creT')).toBe(false)
    expect(webhookAuthorized('Bearer s3cret', undefined)).toBe(false)
    expect(webhookAuthorized(null, 'anything')).toBe(false)
  })
})
