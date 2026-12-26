// The billing state machine, without a database: how each RevenueCat webhook event and REST subscriber changes the
// cached entitlement, when a plan is in effect, and what a household gets.

import { describe, expect, it } from 'vitest'
import type { RevenueCatEvent, RevenueCatSubscriber } from '@sepia/contracts'
import type { EntitlementInput, EntitlementRecord } from '@sepia/db'
import { EMPTY_ENTITLEMENT, householdPlanFor, isEntitled, productPlan, RENEWAL_LEEWAY_MS, sourceOf, stateFromEvent, stateFromSubscriber, webhookAuthorized } from '../src/billing.ts'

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

describe('each store, as RevenueCat documents its events', () => {
  // https://www.revenuecat.com/docs/integrations/webhooks/event-flows and /event-types-and-fields
  const play = { store: 'PLAY_STORE', product_id: 'sepia:yearly' }
  const playFamily = { store: 'PLAY_STORE', product_id: 'family:yearly', entitlement_ids: ['sepia', 'family'] }

  it('App Store upgrade: PRODUCT_CHANGE and RENEWAL come together, in either order', () => {
    const change = (at: number) => ev('PRODUCT_CHANGE', { new_product_id: 'family_yearly', event_timestamp_ms: at })
    const renewal = (at: number) => ev('RENEWAL', { product_id: 'family_yearly', entitlement_ids: ['sepia', 'family'], event_timestamp_ms: at, expiration_at_ms: T + 366 * DAY })
    for (const events of [[change(T + DAY), renewal(T + DAY + 1)], [renewal(T + DAY), change(T + DAY + 1)]]) {
      expect(run(ev('INITIAL_PURCHASE'), ...events)).toMatchObject({ plan: 'family', productId: 'family_yearly', pendingProductId: null, status: 'active', expiresAt: T + 366 * DAY })
    }
  })

  it('Google Play upgrade: PRODUCT_CHANGE names no new product, INITIAL_PURCHASE brings the plan', () => {
    const before = run(ev('INITIAL_PURCHASE', play))!
    expect(before).toMatchObject({ plan: 'sepia', period: 'yearly', source: 'play_store' })
    expect(stateFromEvent(before, ev('PRODUCT_CHANGE', { ...play, event_timestamp_ms: T + DAY }), T)).toBeNull()
    const after = rec(stateFromEvent(before, ev('INITIAL_PURCHASE', { ...playFamily, event_timestamp_ms: T + DAY }), T))!
    expect(after).toMatchObject({ plan: 'family', period: 'yearly', productId: 'family:yearly' })
    // The old subscription ends beside it. That is not the end of the plan.
    expect(rec(stateFromEvent(after, ev('EXPIRATION', { ...play, event_timestamp_ms: T + DAY + 1 }), T))).toMatchObject({ plan: 'family', status: 'active' })
  })

  it('Google Play: a change that names its new product waits for the renewal, whichever way it goes', () => {
    const down = run(ev('INITIAL_PURCHASE', playFamily), ev('PRODUCT_CHANGE', { ...playFamily, new_product_id: 'sepia:yearly', event_timestamp_ms: T + DAY }))!
    expect(down).toMatchObject({ plan: 'family', pendingProductId: 'sepia:yearly' })
    expect(rec(stateFromEvent(down, ev('RENEWAL', { ...play, event_timestamp_ms: T + 365 * DAY, expiration_at_ms: T + 730 * DAY }), T))).toMatchObject({ plan: 'sepia', pendingProductId: null })
    expect(run(ev('INITIAL_PURCHASE', play), ev('PRODUCT_CHANGE', { ...play, new_product_id: 'family:yearly', event_timestamp_ms: T + DAY }))).toMatchObject({ plan: 'sepia', pendingProductId: 'family:yearly' })
  })

  it('Google Play pause: on until the period ends, off with the EXPIRATION', () => {
    const paused = run(ev('INITIAL_PURCHASE', play), ev('SUBSCRIPTION_PAUSED', { ...play, event_timestamp_ms: T + DAY }))!
    expect(paused).toMatchObject({ status: 'paused', willRenew: false })
    expect(isEntitled(paused, T + 300 * DAY)).toBe(true)
    const ended = rec(stateFromEvent(paused, ev('EXPIRATION', { ...play, expiration_reason: 'SUBSCRIPTION_PAUSED', event_timestamp_ms: T + 365 * DAY }), T))
    expect(isEntitled(ended, T + 365 * DAY)).toBe(false)
  })

  it('web: purchase, refund', () => {
    const web = run(ev('INITIAL_PURCHASE', { store: 'RC_BILLING' }))!
    expect(web).toMatchObject({ source: 'web', status: 'active' })
    expect(rec(stateFromEvent(web, ev('CANCELLATION', { store: 'RC_BILLING', cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: T + DAY }), T + DAY))!.status).toBe('refunded')
  })

  it('a renewal that is a little late does not switch a plan off; one that will not come does', () => {
    const end = T + 365 * DAY
    const renewing = run(ev('INITIAL_PURCHASE'))!
    expect(isEntitled(renewing, end + RENEWAL_LEEWAY_MS - 1)).toBe(true)
    expect(isEntitled(renewing, end + RENEWAL_LEEWAY_MS)).toBe(false)
    const cancelled = run(ev('INITIAL_PURCHASE'), ev('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: T + DAY }))!
    expect(isEntitled(cancelled, end)).toBe(false)
    const failed = run(ev('INITIAL_PURCHASE'), ev('BILLING_ISSUE', { event_timestamp_ms: end }))!
    expect(isEntitled(failed, end)).toBe(false)
  })
})

describe('a test purchase beside a real plan', () => {
  const test = { environment: 'SANDBOX' }

  it('never replaces or ends a plan that was bought', () => {
    const real = run(ev('INITIAL_PURCHASE'))!
    for (const e of [
      ev('INITIAL_PURCHASE', { ...test, product_id: 'family_yearly', entitlement_ids: ['sepia', 'family'], event_timestamp_ms: T + DAY }),
      ev('RENEWAL', { ...test, event_timestamp_ms: T + DAY }),
      ev('EXPIRATION', { ...test, event_timestamp_ms: T + DAY }),
      ev('CANCELLATION', { ...test, cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: T + DAY }),
    ]) expect(stateFromEvent(real, e, T + DAY), e.type).toBeNull()
  })

  it('makes way for a real purchase, also of a smaller plan', () => {
    const tested = run(ev('INITIAL_PURCHASE', { ...test, product_id: 'family_yearly', entitlement_ids: ['sepia', 'family'] }))!
    expect(tested).toMatchObject({ plan: 'family', sandbox: true })
    expect(rec(stateFromEvent(tested, ev('INITIAL_PURCHASE', { event_timestamp_ms: T + DAY }), T))).toMatchObject({ plan: 'sepia', productId: 'sepia_yearly', sandbox: false, status: 'active' })
  })

  it('RevenueCat’s Test Store charges nobody, whatever its environment says', () => {
    expect(run(ev('INITIAL_PURCHASE', { store: 'TEST_STORE' }))!.sandbox).toBe(true)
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

  it('reads Google Play’s base plan from its own field, so the plan is a yearly one and the events that follow match it', () => {
    // As RevenueCat answers for Google Play: https://github.com/RevenueCat/purchases-android, test Responses.kt
    const body = sub({
      entitlements: { sepia: { expires_date: iso(T + 300 * DAY), product_identifier: 'sepia', product_plan_identifier: 'yearly' } },
      subscriptions: { sepia: { expires_date: iso(T + 300 * DAY), store: 'play_store', is_sandbox: false, product_plan_identifier: 'yearly', management_url: 'https://play.google.com/store/account/subscriptions' } },
    })
    const e = stateFromSubscriber(body, null, T)
    expect(e).toMatchObject({ plan: 'sepia', period: 'yearly', productId: 'sepia:yearly', source: 'play_store', willRenew: true, sandbox: false, managementUrl: 'https://play.google.com/store/account/subscriptions' })
    // The webhook writes the same id: a pending change survives the read, and a cancellation is about this plan.
    const pending = rec({ ...e, pendingProductId: 'family:yearly' })
    expect(stateFromSubscriber(body, pending, T).pendingProductId).toBe('family:yearly')
    expect(stateFromEvent(rec(e), ev('CANCELLATION', { store: 'PLAY_STORE', product_id: 'sepia:yearly', cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: T + DAY }), T)!.status).toBe('cancelled')
  })

  it('a real plan goes before a test purchase of a bigger one', () => {
    const both = sub({
      entitlements: { family: { expires_date: iso(T + 9 * DAY), product_identifier: 'family_yearly' }, sepia: { expires_date: iso(T + 9 * DAY), product_identifier: 'family_yearly' } },
      subscriptions: { family_yearly: { expires_date: iso(T + 9 * DAY), store: 'app_store', is_sandbox: true }, sepia_yearly: { expires_date: iso(T + 5 * DAY), store: 'app_store', is_sandbox: false } },
    })
    expect(stateFromSubscriber(both, null, T)).toMatchObject({ plan: 'sepia', productId: 'sepia_yearly', sandbox: false, status: 'active', expiresAt: T + 5 * DAY })
    // A real one that was refunded, or is over, is no plan: the test purchase is what there is.
    both.subscriber.subscriptions.sepia_yearly!.refunded_at = iso(T - DAY)
    expect(stateFromSubscriber(both, null, T)).toMatchObject({ plan: 'family', sandbox: true })
  })

  it('a renewal on its way is not an end, unless something says that it is', () => {
    const end = T - 3_600_000
    const body = (s: Record<string, unknown> = {}) => sub({ entitlements: { sepia: { expires_date: iso(end), product_identifier: 'sepia_yearly' } }, subscriptions: { sepia_yearly: { expires_date: iso(end), store: 'app_store', is_sandbox: false, ...s } } })
    const was = run(ev('INITIAL_PURCHASE', { expiration_at_ms: end }))
    const now = stateFromSubscriber(body(), was, T)
    expect(now).toMatchObject({ status: 'active', willRenew: true })
    expect(isEntitled(now, T)).toBe(true)
    expect(stateFromSubscriber(body(), was, end + RENEWAL_LEEWAY_MS).status).toBe('expired')
    for (const s of [{ unsubscribe_detected_at: iso(T - DAY) }, { billing_issues_detected_at: iso(end) }]) expect(stateFromSubscriber(body(s), was, T).status).toBe('expired')
    expect(stateFromSubscriber(body({ refunded_at: iso(end) }), was, T).status).toBe('refunded')
    // The EXPIRATION came: it is over.
    expect(stateFromSubscriber(body(), rec({ ...was!, status: 'expired', willRenew: false }), T).status).toBe('expired')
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
