// Billing through the API with a database: the RevenueCat webhook (auth, idempotency, ordering), GET /api/billing/me,
// enforcement (free accounts keep the audit, lose removal), Family households (4 seats, members covered by the
// owner's plan, downgrade), the REST reconcile, and BILLING_MODE=beta treating everyone as paid. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import { PROFILE_HEADER, type BillingStatus, type Household, type Me, type RevenueCatEvent } from '@sepia/contracts'
import { createFakeBrowser } from '@sepia/agent/testing'
import { PEOPLE_SEARCH_TURN_NOTE } from '@sepia/agent'
import { runAgentTurn } from '../src/runtime.ts'
import { DATABASE_URL, setup, signed, type Harness } from './helpers.ts'

const AUTH = 'Bearer whsec_test_only'
const DAY = 86_400_000
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex').toString('base64')
const browser = createFakeBrowser(undefined, () => ({ outcome: 'none', screenshot: PNG }))
const as = (profileId: string) => ({ [PROFILE_HEADER]: profileId })

let seq = 0
function event(userId: string, type: string, over: Partial<RevenueCatEvent> = {}): RevenueCatEvent {
  const now = Date.now()
  return {
    id: `evt_${Date.now()}_${++seq}`,
    type,
    app_user_id: userId,
    original_app_user_id: userId,
    aliases: [userId],
    product_id: 'family_yearly',
    entitlement_ids: ['sepia', 'family'],
    event_timestamp_ms: now + seq, // strictly increasing, as RevenueCat's are
    purchased_at_ms: now,
    expiration_at_ms: now + 365 * DAY,
    environment: 'SANDBOX',
    store: 'APP_STORE',
    ...over,
  }
}

async function signUp(h: Harness, email: string) {
  const token = await h.signIn(email)
  h.setToken(null)
  const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
  return { token, id }
}

describe.skipIf(!DATABASE_URL)('billing (BILLING_MODE=live)', () => {
  let h: Harness
  let alice: { token: string; id: string }
  let bob: { token: string; id: string }
  let carol: { token: string; id: string }
  let sam = ''

  const webhook = (body: unknown, auth: string | null = AUTH) => h.callAs<{ ok: boolean; outcome: string }>(null, 'POST', '/api/billing/revenuecat', body, auth ? { authorization: auth } : {})
  const send = async (ev: RevenueCatEvent) => (await webhook({ api_version: '1.0', event: ev })).json
  const status = async (who: { token: string }, headers: Record<string, string> = {}) => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me', undefined, headers)).json
  const household = async (who: { token: string }) => (await h.callAs<Household | null>(who.token, 'GET', '/api/household')).json
  const turnsFor = (id: string) => h.agent.calls.filter((c) => c.userId === id)

  beforeAll(async () => {
    h = await setup('dev', { browser, env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH } })
    alice = await signUp(h, 'alice@example.com')
    bob = await signUp(h, 'bob@example.com')
    carol = await signUp(h, 'carol@example.com')
    for (const [who, name] of [[alice, 'Alice Lee'], [bob, 'Bob Lee'], [carol, 'Carol Free']] as const) {
      await h.callAs(who.token, 'POST', '/api/onboarding/profile', { legalName: name, jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
      // Approved, as after onboarding (approving here would also start the audit scan; that is tested below).
      await h.deps.store.updateCustomer(who.id, { firstLettersApprovedAt: Date.now(), status: 'active', ...signed(name) })
    }
  })
  afterAll(async () => {
    await h?.close()
  })

  it('the webhook needs the shared secret and a well-formed body', async () => {
    expect((await webhook({ event: event(alice.id, 'TEST') }, null)).status).toBe(401)
    expect((await webhook({ event: event(alice.id, 'TEST') }, 'Bearer wrong')).status).toBe(401)
    expect((await webhook({ nope: true })).status).toBe(400)
    expect((await h.app.request('/api/billing/revenuecat', { method: 'POST', headers: { authorization: AUTH }, body: '{not json' })).status).toBe(400)
    expect(await send(event(alice.id, 'TEST'))).toEqual({ ok: true, outcome: 'test' })
    // A user we do not know is acknowledged (so RevenueCat stops retrying) and changes nothing.
    expect(await send(event('someone-else', 'INITIAL_PURCHASE'))).toMatchObject({ outcome: 'unknown_user' })
    expect(await send(event('$RCAnonymousID:abc', 'INITIAL_PURCHASE'))).toMatchObject({ outcome: 'unknown_user' })
  })

  it('a free account: no plan, no removal; GET /api/billing/me says so', async () => {
    expect(await status(carol)).toMatchObject({ mode: 'live', plan: 'free', status: 'none', removal: false, coveredBy: null, managementUrl: null })
  })

  it('free accounts keep the audit but the agent removes nothing (ticks, opt-out turns) ', async () => {
    const before = turnsFor(carol.id).length
    await runAgentTurn(h.deps, { userId: carol.id, trigger: { type: 'tick' } })
    await runAgentTurn(h.deps, { userId: carol.id, trigger: { type: 'user', note: PEOPLE_SEARCH_TURN_NOTE } })
    expect(turnsFor(carol.id).length).toBe(before)
    // Nor does mail to her Sepia address start one: nothing was ever sent for her, so no model is paid to read it.
    await runAgentTurn(h.deps, { userId: carol.id, trigger: { type: 'inbound', messageId: 'm1' } })
    expect(turnsFor(carol.id).length).toBe(before)
    // The audit: the people-search scan runs for a free account.
    const scan = await h.callAs(carol.token, 'POST', '/api/people-search/scan')
    expect(scan.status).toBe(200)
    expect(await h.deps.store.latestScan(carol.id)).not.toBeNull()
  })

  it('a Family purchase turns removal on and wakes the agent', async () => {
    expect(await send(event(alice.id, 'INITIAL_PURCHASE'))).toMatchObject({ outcome: 'applied' })
    expect(await status(alice)).toMatchObject({ plan: 'family', period: 'yearly', status: 'active', source: 'app_store', willRenew: true, sandbox: true, removal: true, coveredBy: 'own' })
    await h.waitForTurn((c) => c.userId === alice.id && c.trigger.type === 'tick')
    expect((await h.deps.store.listEvents(alice.id, {})).some((e) => e.kind === 'plan_started' && e.summary.startsWith('Sepia Family is on'))).toBe(true)
  })

  it('is idempotent: a redelivered event is acknowledged and skipped; an older event is not applied', async () => {
    const cancel = event(alice.id, 'CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' })
    expect(await send(cancel)).toMatchObject({ outcome: 'applied' })
    expect(await send(cancel)).toMatchObject({ outcome: 'duplicate' })
    const [row] = await h.deps.db.$client`select count(*)::int as n from billing_events where id = ${cancel.id}`
    expect(row!.n).toBe(1)
    expect(await status(alice)).toMatchObject({ status: 'cancelled', willRenew: false, removal: true })
    expect(await send(event(alice.id, 'UNCANCELLATION'))).toMatchObject({ outcome: 'applied' })
    // Delivered late: an expiration stamped before the uncancellation.
    expect(await send(event(alice.id, 'EXPIRATION', { event_timestamp_ms: Date.now() - DAY }))).toMatchObject({ outcome: 'stale' })
    expect(await status(alice)).toMatchObject({ plan: 'family', status: 'active', removal: true })
  })

  it('Family: the household gets 4 seats and every member is covered by the owner', async () => {
    const hh = (await h.callAs<Household>(alice.token, 'POST', '/api/household', { name: 'The Lees' })).json
    expect(hh).toMatchObject({ plan: 'family', seats: 4 })
    sam = (await h.callAs<Household>(alice.token, 'POST', '/api/household/dependents', { legalName: 'Sam Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json.members.find((m) => m.kind === 'dependent')!.profileId
    await h.callAs(alice.token, 'POST', '/api/household/invites', { email: 'bob@example.com' })
    const link = [...h.mail.outbox].reverse().find((m) => m.to === 'bob@example.com' && /invite\?token=/.test(m.text))!.text.match(/https?:\/\/\S+invite\?token=\S+/)![0]
    await h.callAs(bob.token, 'POST', '/api/household/invites/accept', { token: decodeURIComponent(new URL(link).searchParams.get('token')!) })

    expect(await status(bob)).toMatchObject({ plan: 'free', removal: true, coveredBy: 'household' })
    expect(await status(alice, as(sam))).toMatchObject({ plan: 'family', removal: true, coveredBy: 'household' })
    expect(await status(carol)).toMatchObject({ removal: false })
  })

  it('a downgrade waits for the renewal, then the household drops to one seat and members lose removal', async () => {
    const change = event(alice.id, 'PRODUCT_CHANGE', { new_product_id: 'sepia_monthly' })
    expect(await send(change)).toMatchObject({ outcome: 'applied' })
    expect(await status(alice)).toMatchObject({ plan: 'family', pending: { plan: 'sepia', period: 'monthly' } })
    expect((await household(alice))!.seats).toBe(4)

    await send(event(alice.id, 'RENEWAL', { product_id: 'sepia_monthly', entitlement_ids: ['sepia'], expiration_at_ms: Date.now() + 30 * DAY }))
    expect(await status(alice)).toMatchObject({ plan: 'sepia', period: 'monthly', pending: null, removal: true, coveredBy: 'own' })
    expect(await household(alice)).toMatchObject({ plan: 'sepia', seats: 1 })
    // Nobody is removed from the household; they are just no longer covered, and no new seat can be taken.
    expect((await household(alice))!.members).toHaveLength(3)
    expect(await status(bob)).toMatchObject({ removal: false, coveredBy: null })
    expect(await status(alice, as(sam))).toMatchObject({ removal: false })
    expect((await h.callAs(alice.token, 'POST', '/api/household/dependents', { legalName: 'Max Lee', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json).toMatchObject({ error: 'seats_full' })

    // Upgrade back: Family again, 4 seats, members covered.
    await send(event(alice.id, 'PRODUCT_CHANGE', { product_id: 'sepia_monthly', entitlement_ids: ['sepia'], new_product_id: 'family_monthly' }))
    expect(await household(alice)).toMatchObject({ plan: 'family', seats: 4 })
    expect(await status(bob)).toMatchObject({ removal: true, coveredBy: 'household' })
  })

  it('billing issue keeps the plan through the grace period; a refund ends it at once', async () => {
    const now = Date.now()
    await send(event(alice.id, 'BILLING_ISSUE', { product_id: 'family_monthly', expiration_at_ms: now - 1000, grace_period_expiration_at_ms: now + 6 * DAY }))
    expect(await status(alice)).toMatchObject({ plan: 'family', status: 'billing_issue', graceExpiresAt: now + 6 * DAY, removal: true })
    expect((await h.deps.store.listEvents(alice.id, {})).some((e) => e.kind === 'plan_billing_issue')).toBe(true)

    await send(event(alice.id, 'CANCELLATION', { product_id: 'family_monthly', cancel_reason: 'CUSTOMER_SUPPORT' }))
    expect(await status(alice)).toMatchObject({ plan: 'free', status: 'refunded', removal: false })
    expect(await status(bob)).toMatchObject({ removal: false })
    expect(await household(alice)).toMatchObject({ plan: 'free', seats: 1 })
    expect((await h.deps.store.listEvents(alice.id, {})).some((e) => e.kind === 'plan_ended' && e.summary.includes('refunded'))).toBe(true)
    const before = turnsFor(alice.id).length
    await runAgentTurn(h.deps, { userId: alice.id, trigger: { type: 'tick' } })
    expect(turnsFor(alice.id).length).toBe(before)
  })

  it('an expiration ends a plan; a new purchase on another platform brings it back', async () => {
    await send(event(carol.id, 'INITIAL_PURCHASE', { product_id: 'sepia_yearly', entitlement_ids: ['sepia'], store: 'RC_BILLING', environment: 'PRODUCTION' }))
    expect(await status(carol)).toMatchObject({ plan: 'sepia', source: 'web', sandbox: false, removal: true })
    await send(event(carol.id, 'EXPIRATION', { product_id: 'sepia_yearly', entitlement_ids: ['sepia'], expiration_reason: 'UNSUBSCRIBE' }))
    expect(await status(carol)).toMatchObject({ plan: 'free', status: 'expired', removal: false })
    await send(event(carol.id, 'INITIAL_PURCHASE', { product_id: 'sepia:monthly', entitlement_ids: ['sepia'], store: 'PLAY_STORE' }))
    expect(await status(carol)).toMatchObject({ plan: 'sepia', period: 'monthly', source: 'play_store', removal: true })
  })

  it('account deletion removes the cached entitlement', async () => {
    const dana = await signUp(h, 'dana@example.com')
    await send(event(dana.id, 'INITIAL_PURCHASE'))
    expect(await h.deps.store.getEntitlement(dana.id)).not.toBeNull()
    // A plan set to renew is not cancelled by deleting the account: the person has to say they know.
    const held = await h.callAs(dana.token, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(held.status).toBe(409)
    expect(held.json).toMatchObject({ error: 'subscription_active', source: 'app_store' })
    expect(await h.deps.store.getEntitlement(dana.id)).not.toBeNull()
    expect((await h.callAs(dana.token, 'DELETE', '/api/account', { confirm: 'DELETE', subscriptionAcknowledged: true })).status).toBe(200)
    expect(await h.deps.store.getEntitlement(dana.id)).toBeNull()
  })
})

describe.skipIf(!DATABASE_URL)('billing reconcile from the RevenueCat REST API', () => {
  let h: Harness
  let user: { token: string; id: string }
  const calls: { url: string; auth: string | null }[] = []
  let subscriber: unknown = null
  let down = false
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    if (!url.startsWith('https://api.revenuecat.com/')) throw new Error('unexpected fetch ' + url)
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') })
    if (down) return new Response('nope', { status: 503 })
    return Response.json(subscriber)
  }

  beforeAll(async () => {
    h = await setup('dev', { fetch: fakeFetch, env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH, REVENUECAT_SECRET_KEY: 'sk_test_only' } })
    user = await signUp(h, 'erin@example.com')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('POST /api/billing/sync reads the subscriber now (after a purchase on the web)', async () => {
    const exp = new Date(Date.now() + 30 * DAY).toISOString()
    subscriber = {
      request_date_ms: Date.now(),
      subscriber: {
        original_app_user_id: user.id,
        management_url: 'https://billing.revenuecat.com/manage/abc',
        entitlements: { sepia: { expires_date: exp, product_identifier: 'sepia_monthly', purchase_date: new Date().toISOString() } },
        subscriptions: { sepia_monthly: { expires_date: exp, store: 'RC_BILLING', is_sandbox: false } },
        non_subscriptions: {},
      },
    }
    const res = await h.callAs<BillingStatus>(user.token, 'POST', '/api/billing/sync')
    expect(res.json).toMatchObject({ plan: 'sepia', period: 'monthly', source: 'web', status: 'active', managementUrl: 'https://billing.revenuecat.com/manage/abc', removal: true })
    expect(calls.at(-1)).toEqual({ url: `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(user.id)}`, auth: 'Bearer sk_test_only' })
  })

  it('a webhook queues a reconcile, and the REST state wins over the event', async () => {
    // RevenueCat says the plan was refunded; the event we receive is just a renewal.
    subscriber = {
      subscriber: {
        entitlements: { sepia: { expires_date: new Date(Date.now() - 1000).toISOString(), product_identifier: 'sepia_monthly' } },
        subscriptions: { sepia_monthly: { store: 'RC_BILLING', refunded_at: new Date().toISOString() } },
      },
    }
    const n = calls.length
    expect((await h.callAs(null, 'POST', '/api/billing/revenuecat', { event: event(user.id, 'RENEWAL', { product_id: 'sepia_monthly', entitlement_ids: ['sepia'] }) }, { authorization: AUTH })).status).toBe(200)
    for (let i = 0; i < 50 && calls.length === n; i++) {
      await h.deps.jobs.drain('billing-reconcile')
      await new Promise((r) => setTimeout(r, 100))
    }
    expect(calls.length).toBe(n + 1)
    const s = (await h.callAs<BillingStatus>(user.token, 'GET', '/api/billing/me')).json
    expect(s).toMatchObject({ plan: 'free', status: 'refunded', removal: false })
    expect((await h.deps.store.getEntitlement(user.id))?.refreshedAt).toEqual(expect.any(Number))
  })

  it('reports the billing service being down instead of guessing', async () => {
    down = true
    const res = await h.callAs(user.token, 'POST', '/api/billing/sync')
    expect(res.status).toBe(503)
    expect(res.json).toMatchObject({ error: 'billing_unavailable' })
    down = false
  })
})

describe.skipIf(!DATABASE_URL)('billing (BILLING_MODE=beta, the default)', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev', { browser })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('every account behaves as paid and the webhook is off until its secret is set', async () => {
    const u = await signUp(h, 'free@example.com')
    expect((await h.callAs<BillingStatus>(u.token, 'GET', '/api/billing/me')).json).toMatchObject({ mode: 'beta', plan: 'free', removal: true, coveredBy: 'beta' })
    await h.callAs(u.token, 'POST', '/api/onboarding/profile', { legalName: 'Free Person', jurisdiction: 'us-ca' })
    await h.deps.store.updateCustomer(u.id, { firstLettersApprovedAt: Date.now(), status: 'active', ...signed('Free Person') })
    await runAgentTurn(h.deps, { userId: u.id, trigger: { type: 'tick' } })
    expect(h.agent.calls.some((c) => c.userId === u.id && c.trigger.type === 'tick')).toBe(true)
    expect((await h.callAs(null, 'POST', '/api/billing/revenuecat', { event: event(u.id, 'TEST') }, { authorization: AUTH })).status).toBe(404)
  })
})
