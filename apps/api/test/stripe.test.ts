// Selling on the web through Stripe: Stripe's own ids are read as our plans, a change of plan and a refund are read as
// what they are, and a sale that Stripe did not make as the seller closes the web's checkout and reaches the operator.
// Stripe's answers are made up, in the shapes it documents (https://docs.stripe.com/api/subscriptions/list). No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { entitlementsFor, type BillingStatus, type Me, type RevenueCatEvent, type RevenueCatSubscriber } from '@sepia/contracts'
import type { EntitlementRecord } from '@sepia/db'
import { isEntitled, stateFromEvent, stateFromSubscriber, subscriptionNotice, WEB_RENEWAL_LEEWAY_MS } from '../src/billing.ts'
import { loadEnv } from '../src/env.ts'
import { checkOps, REFUND_RENEWS_ALERT_MS, type OpsProbes } from '../src/ops.ts'
import { checkWebSales, createStripeClient, openWebSales, ourEvent, ourSubscriber, parseStripeProducts, webClosed, webSales, type StripeSale } from '../src/stripe.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const DAY = 86_400_000
const HOUR = 3_600_000
const T = Date.UTC(2027, 0, 10, 12)
const iso = (t: number) => new Date(t).toISOString()
const IDS = parseStripeProducts('prod_One=1, prod_Two=2,price_three=3')

let n = 0
const ev = (type: string, over: Partial<RevenueCatEvent> = {}): RevenueCatEvent => ({ id: `evt_s${++n}`, type, app_user_id: 'u1', product_id: 'prod_One', entitlement_ids: ['sepia'], event_timestamp_ms: T, purchased_at_ms: T, expiration_at_ms: T + 365 * DAY, environment: 'PRODUCTION', store: 'STRIPE', ...over })
const run = (...events: RevenueCatEvent[]) => events.reduce<EntitlementRecord | null>((prev, e) => {
  const next = stateFromEvent(prev, ourEvent(IDS, e), e.event_timestamp_ms!)
  return next ? { ...next, userId: 'u1', updatedAt: 0 } : prev
}, null)!

describe('STRIPE_PRODUCTS', () => {
  it('names product and price ids, and refuses what it cannot be sure of', () => {
    expect([...IDS]).toEqual([['prod_One', 1], ['prod_Two', 2], ['price_three', 3]])
    expect(parseStripeProducts(undefined).size).toBe(0)
    for (const wrong of ['prod_One', 'prod_One=6', 'prod_One=0', 'sepia=1', 'prod_One=1;prod_Two=2', 'prod_One=1,prod_One=2']) expect(() => parseStripeProducts(wrong), wrong).toThrow(/STRIPE_PRODUCTS/)
  })

  it('an event and a read get our own ids, so size and period are known', () => {
    expect(run(ev('INITIAL_PURCHASE'))).toMatchObject({ people: 1, period: 'yearly', productId: 'sepia_yearly', source: 'web' })
    // The size without any entitlement that says it: it was set up wrong, and the person still gets what they bought.
    expect(run(ev('INITIAL_PURCHASE', { product_id: 'prod_Two' }))).toMatchObject({ people: 2, productId: 'sepia_2_yearly' })
    // A setup that goes by price: the price says more than the product, which can be the same for all.
    expect(run(ev('INITIAL_PURCHASE', { product_id: 'prod_One', price_id: 'price_three' }))).toMatchObject({ people: 3, productId: 'sepia_3_yearly' })
    // Not ours to rename.
    expect(ourEvent(IDS, ev('RENEWAL', { product_id: 'sepia_5:yearly' })).product_id).toBe('sepia_5:yearly')
  })

  it('people added with a month of the year left: still a yearly plan, though only a month was paid for', () => {
    const left = { purchase_date: iso(T), expires_date: iso(T + 30 * DAY), store: 'stripe', is_sandbox: false }
    const about = { product_identifier: 'prod_Two', purchase_date: iso(T), expires_date: iso(T + 30 * DAY) }
    const body: RevenueCatSubscriber = { subscriber: { entitlements: { sepia: about, sepia_2: about }, subscriptions: { prod_One: { ...left, expires_date: iso(T) }, prod_Two: left } } }
    expect(stateFromSubscriber(ourSubscriber(IDS, body), null, T + DAY)).toMatchObject({ people: 2, period: 'yearly', productId: 'sepia_2_yearly', status: 'active', willRenew: true })
    // This is what goes wrong without the list.
    expect(stateFromSubscriber(body, null, T + DAY).period).toBe('monthly')
  })

  it('one plan under two names, its product and its price: the one that runs', () => {
    const ids = parseStripeProducts('prod_One=1,price_one=1')
    const sub = (end: number) => ({ expires_date: iso(end), purchase_date: iso(T), store: 'stripe', is_sandbox: false })
    const body = { subscriber: { entitlements: { sepia: { product_identifier: 'price_one', expires_date: iso(T + 365 * DAY) } }, subscriptions: { price_one: sub(T + 365 * DAY), prod_One: sub(T - DAY) } } }
    expect(stateFromSubscriber(ourSubscriber(ids, body), null, T)).toMatchObject({ status: 'active', expiresAt: T + 365 * DAY })
  })
})

describe('what Stripe’s events mean', () => {
  it('a change of plan comes when it takes effect, whichever way it goes', () => {
    const three = run(ev('INITIAL_PURCHASE', { price_id: 'price_three' }), ev('PRODUCT_CHANGE', { price_id: 'price_three', new_price_id: 'prod_One', event_timestamp_ms: T + DAY }))
    expect(three).toMatchObject({ people: 1, productId: 'sepia_yearly', pendingProductId: null })
    // Without the new one's name it changes nothing: the read that follows every event brings it.
    expect(run(ev('INITIAL_PURCHASE'), ev('PRODUCT_CHANGE', { event_timestamp_ms: T + DAY }))).toMatchObject({ people: 1, productId: 'sepia_yearly' })
  })

  it('a refund ends the plan, and does not stop the renewal: that is remembered until it is canceled', () => {
    const refund = ev('CANCELLATION', { cancel_reason: 'CUSTOMER_SUPPORT', event_timestamp_ms: T + DAY })
    const refunded = run(ev('INITIAL_PURCHASE'), refund)
    expect(refunded).toMatchObject({ status: 'refunded', willRenew: true })
    expect(isEntitled(refunded, T + DAY)).toBe(false)
    // Canceled in Stripe afterwards: the plan does not come back for the days that were paid back.
    for (const end of [ev('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE', event_timestamp_ms: T + 2 * DAY }), ev('EXPIRATION', { event_timestamp_ms: T + 2 * DAY })]) {
      const over = run(ev('INITIAL_PURCHASE'), refund, end)
      expect(over, end.type).toMatchObject({ status: 'refunded', willRenew: false })
      expect(isEntitled(over, T + 2 * DAY)).toBe(false)
    }
    // Canceled first and refunded then: nothing is left to do.
    expect(run(ev('INITIAL_PURCHASE'), ev('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' }), refund).willRenew).toBe(false)
    // The phones' stores end what they refund.
    expect(run(ev('INITIAL_PURCHASE', { store: 'APP_STORE', product_id: 'sepia_yearly' }), { ...refund, store: 'APP_STORE', product_id: 'sepia_yearly' }).willRenew).toBe(false)
    // Bought again: a plan like any other.
    expect(run(ev('INITIAL_PURCHASE'), refund, ev('INITIAL_PURCHASE', { event_timestamp_ms: T + 3 * DAY }))).toMatchObject({ status: 'active', willRenew: true })
  })

  it('the same from a read, also when RevenueCat still gives the old last day', () => {
    const body = (over: object) => ({ subscriber: { entitlements: { sepia: { product_identifier: 'prod_One', expires_date: iso(T + 300 * DAY) } }, subscriptions: { prod_One: { expires_date: iso(T + 300 * DAY), purchase_date: iso(T - 65 * DAY), store: 'stripe', is_sandbox: false, ...over } } } })
    const read = (over: object) => stateFromSubscriber(ourSubscriber(IDS, body(over)), null, T)
    expect(read({ refunded_at: iso(T - DAY) })).toMatchObject({ status: 'refunded', willRenew: true })
    expect(read({ refunded_at: iso(T - DAY), unsubscribe_detected_at: iso(T) })).toMatchObject({ status: 'refunded', willRenew: false })
    // Refunded in an earlier year, and paid for since.
    expect(read({ refunded_at: iso(T - 100 * DAY) }).status).toBe('active')
  })

  it('a renewal whose invoice is not paid yet does not switch the plan off for a day', () => {
    const e = run(ev('INITIAL_PURCHASE'))
    expect(isEntitled(e, T + 365 * DAY + WEB_RENEWAL_LEEWAY_MS - 1)).toBe(true)
    expect(isEntitled(e, T + 365 * DAY + WEB_RENEWAL_LEEWAY_MS)).toBe(false)
    expect(isEntitled(run(ev('INITIAL_PURCHASE'), ev('CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' })), T + 365 * DAY)).toBe(false)
  })

  it('deleting the account says where a web plan is canceled, also one that was refunded and still renews', () => {
    const e = run(ev('INITIAL_PURCHASE'))
    expect(subscriptionNotice(e, T)!.message).toMatch(/does not cancel your subscription\..*link\.com with the email address you used at checkout/)
    expect(subscriptionNotice({ ...e, status: 'refunded' }, T)).not.toBeNull()
    expect(subscriptionNotice({ ...e, status: 'refunded', willRenew: false }, T)).toBeNull()
  })
})

describe('reading who sold it', () => {
  const sub = (id: string, at: number, managed: unknown) => ({ id, object: 'subscription', created: at / 1000, customer: 'cus_private', managed_payments: managed })

  it('lists every subscription, page by page, and takes only “enabled” for a Managed Payments sale', async () => {
    const asked: URL[] = []
    const fake: typeof fetch = async (input, init) => {
      asked.push(new URL(String(input)))
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer rk_test_x')
      expect(init?.method ?? 'GET').toBe('GET')
      return asked.length === 1 ? Response.json({ data: [sub('sub_3', T, { enabled: true }), sub('sub_2', T - 1000, null)], has_more: true }) : Response.json({ data: [sub('sub_1', T - 2000, { enabled: false })], has_more: false })
    }
    expect(await createStripeClient('rk_test_x', fake).salesSince(T - DAY)).toEqual([{ id: 'sub_3', at: T, managed: true }, { id: 'sub_2', at: T - 1000, managed: false }, { id: 'sub_1', at: T - 2000, managed: false }])
    expect(asked.map((u) => [u.pathname, u.searchParams.get('status'), u.searchParams.get('created[gte]'), u.searchParams.get('starting_after')])).toEqual([['/v1/subscriptions', 'all', String((T - DAY) / 1000), null], ['/v1/subscriptions', 'all', String((T - DAY) / 1000), 'sub_2']])
  })

  it('an answer it cannot read is a failure and not a verdict, and says no key', async () => {
    const answers: [Response, RegExp][] = [
      [Response.json({ data: [{ id: 'sub_1', created: 1 }] }), /no managed_payments/],
      [Response.json({ error: { message: 'Invalid API Key provided: rk_test_********SECRET' } }, { status: 401 }), /^Stripe GET subscriptions: 401$/],
      [Response.json({}), /not a list/],
    ]
    for (const [res, says] of answers) await expect(createStripeClient('rk_test_SECRET', async () => res).salesSince(null)).rejects.toThrow(says)
  })

  it('the key may be a restricted one only, and the live one where only real purchases count', () => {
    const cloud = { MODE: 'cloud', BETTER_AUTH_SECRET: 'x'.repeat(32), ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), PUBLIC_URL: 'https://api.example.com', APP_URL: 'https://app.example.com' }
    expect(loadEnv({ ...cloud, STRIPE_CHECK_KEY: 'rk_live_x', STRIPE_PRODUCTS: 'prod_a=1' })).toMatchObject({ stripeCheckKey: 'rk_live_x' })
    expect(() => loadEnv({ ...cloud, STRIPE_CHECK_KEY: 'rk_test_x' })).toThrow(/key of a Stripe sandbox/)
    expect(() => loadEnv({ ...cloud, STRIPE_CHECK_KEY: 'rk_test_x', BILLING_SANDBOX: 'on' })).not.toThrow()
    const full = () => loadEnv({ ...cloud, STRIPE_CHECK_KEY: 'sk_live_SECRET' })
    expect(full).toThrow(/must be a restricted Stripe key/)
    expect(full).not.toThrow(/SECRET/)
    expect(() => loadEnv({ ...cloud, STRIPE_PRODUCTS: 'prod_a' })).toThrow(/STRIPE_PRODUCTS/)
  })
})

describe.skipIf(!DATABASE_URL)('a web sale that Stripe did not sell', { timeout: 60_000 }, () => {
  let h: Harness
  let who: { token: string; id: string }
  let sales: StripeSale[] | Error = []
  const asked: (number | null)[] = []
  const AUTH = 'Bearer whsec_test_only'
  const healthy: OpsProbes = { diskPercent: async () => 40, fetch: (async () => new Response('ok')) as typeof fetch, errors: () => ({}) }
  const stripe = { salesSince: async (at: number | null) => { asked.push(at); if (sales instanceof Error) throw sales; return sales } }
  const look = (now = Date.now()) => checkWebSales({ store: h.deps.store, log: h.deps.log, stripe }, now)
  const me = async () => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me')).json
  const alerts = async (now = Date.now()) => (await checkOps(h.deps, now, healthy)).filter((a) => /web_|refund/.test(a.id))
  const send = (event: RevenueCatEvent) => h.callAs(null, 'POST', '/api/billing/revenuecat', { event }, { authorization: AUTH })

  beforeAll(async () => {
    h = await setup('dev', { env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH, STRIPE_PRODUCTS: 'prod_One=1,prod_Two=2' } })
    const token = await h.signIn('wen@example.com')
    h.setToken(null)
    who = { token, id: (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id }
  })
  afterAll(async () => {
    await h?.close()
  })

  it('sales that Stripe made change nothing, and the next look starts where this one ended', async () => {
    const at = Date.now()
    sales = [{ id: 'sub_a', at, managed: true }]
    expect(await look()).toBe(0)
    expect(await look()).toBe(0)
    expect(asked).toEqual([null, at - HOUR])
    expect((await me()).webClosed).toBeUndefined()
    expect(await alerts()).toEqual([])
  })

  it('an ordinary sale closes the web, once, and the operator hears it without a word about who bought', async () => {
    sales = [{ id: 'sub_b', at: Date.now(), managed: false }]
    expect(await look()).toBe(1)
    expect(await look()).toBe(0)
    expect(await me()).toMatchObject({ forSale: true, webClosed: true })
    const [alert, ...more] = await alerts()
    expect(more).toEqual([])
    expect(alert).toMatchObject({ id: 'web_sale_not_managed', detail: expect.stringMatching(/^1 subscription was sold as an ordinary Stripe sale .* The sales tax on it is ours\. Nobody can start a purchase on the web/) })
    expect(JSON.stringify(alert)).not.toMatch(/sub_b|wen@|undefined/)
    // Put right by the operator: open again, and the same old sale does not close it once more.
    await openWebSales(h.deps)
    expect(await look()).toBe(0)
    expect((await me()).webClosed).toBeUndefined()
    expect((await webSales(h.deps)).ordinary.map((s) => s.id)).toEqual(['sub_b'])
  })

  it('Stripe that cannot be read closes nothing, and is said after an hour', async () => {
    sales = new Error('Stripe GET subscriptions: 401')
    const from = Date.now()
    await look(from)
    await look(from + HOUR)
    expect((await me()).webClosed).toBeUndefined()
    expect(await alerts(from + HOUR / 2)).toEqual([])
    expect((await alerts(from + 2 * HOUR)).map((a) => a.id)).toEqual(['web_sales_unchecked'])
    sales = []
    await look()
    expect(await alerts(from + 2 * HOUR)).toEqual([])
  })

  it('the hosted service sells nothing on the web without the key that would notice', async () => {
    expect(await webClosed({ env: { mode: 'cloud', stripeCheckKey: null }, store: h.deps.store })).toBe(true)
    expect(await webClosed({ env: { mode: 'cloud', stripeCheckKey: 'rk_live_x' }, store: h.deps.store })).toBe(false)
  })

  it('a refund without a cancellation reaches the operator until it is canceled', async () => {
    const now = Date.now()
    const e = (type: string, at: number, over: Partial<RevenueCatEvent> = {}) => ev(type, { app_user_id: who.id, original_app_user_id: who.id, product_id: 'prod_Two', entitlement_ids: entitlementsFor(2), purchased_at_ms: now, event_timestamp_ms: now + at, expiration_at_ms: now + 365 * DAY, ...over })
    await send(e('INITIAL_PURCHASE', 0))
    expect(await me()).toMatchObject({ plan: 'sepia', people: 2, period: 'yearly', source: 'web', productId: 'sepia_2_yearly' })
    await send(e('CANCELLATION', 1, { cancel_reason: 'CUSTOMER_SUPPORT' }))
    expect(await me()).toMatchObject({ plan: 'free', status: 'refunded', removal: false, willRenew: false })
    // RevenueCat can take two hours to see a cancellation.
    expect(await alerts(now + 2 * HOUR)).toEqual([])
    expect((await alerts(now + REFUND_RENEWS_ALERT_MS + HOUR)).map((a) => a.id)).toEqual(['refund_still_renews'])
    // It is read again every day, so that the alert ends by itself.
    expect(await h.deps.store.listEntitlementsToRefresh(now - DAY, now - DAY)).toContain(who.id)
    await send(e('EXPIRATION', 2))
    expect(await alerts(now + REFUND_RENEWS_ALERT_MS + HOUR)).toEqual([])
    expect(await h.deps.store.listEntitlementsToRefresh(now - DAY, now - DAY)).not.toContain(who.id)
    expect(await me()).toMatchObject({ plan: 'free', status: 'refunded' })
  })
})
