// Billing safety through the API with a database: test purchases never unlock the service where they do not count,
// how the plan is paid reaches the agent, a paused or lapsed account still gets its mail filed and nothing else,
// resuming does not force a model run, and deleting an account stops running work and says the subscription is not
// cancelled. No network.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ATTESTATION_VERSION } from '@sepia/contracts'
import type { AccountDeleted, BillingStatus, Household, LetterPreview, Me, RevenueCatEvent } from '@sepia/contracts'
import { createFakeBrowser } from '@sepia/agent/testing'
import { newRequest } from '@sepia/core'
import { ProfileGoneError } from '@sepia/db'
import { deleteProfileEverywhere } from '../src/account.ts'
import { expireLapsed, removalAccess } from '../src/billing.ts'
import { runScan } from '../src/people-search.ts'
import { noteGlobalStop, runAgentTurn } from '../src/runtime.ts'
import { DATABASE_URL, setup, signed, type Harness } from './helpers.ts'

const AUTH = 'Bearer whsec_test_only'
const DAY = 86_400_000

let seq = 0
function event(userId: string, type: string, over: Partial<RevenueCatEvent> = {}): RevenueCatEvent {
  const now = Date.now()
  return {
    id: `evt_${now}_${++seq}`,
    type,
    app_user_id: userId,
    original_app_user_id: userId,
    aliases: [userId],
    product_id: 'sepia_yearly',
    entitlement_ids: ['sepia'],
    event_timestamp_ms: now + seq,
    purchased_at_ms: now,
    expiration_at_ms: now + 365 * DAY,
    environment: 'PRODUCTION',
    store: 'APP_STORE',
    ...over,
  }
}

async function signUp(h: Harness, email: string, name = 'Test Person') {
  const token = await h.signIn(email)
  h.setToken(null)
  const id = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
  await h.callAs(token, 'POST', '/api/onboarding/profile', { legalName: name, jurisdiction: 'us-ca', city: 'Oakland', region: 'CA' })
  await h.deps.store.updateCustomer(id, { firstLettersApprovedAt: Date.now(), status: 'active', ...signed('Test Person') })
  return { token, id }
}

describe.skipIf(!DATABASE_URL)('test purchases', () => {
  let h: Harness
  const send = async (ev: RevenueCatEvent) => (await h.callAs<{ outcome: string }>(null, 'POST', '/api/billing/revenuecat', { api_version: '1.0', event: ev }, { authorization: AUTH })).json
  const status = async (who: { token: string }) => (await h.callAs<BillingStatus>(who.token, 'GET', '/api/billing/me')).json

  beforeAll(async () => {
    // As the hosted service runs: a store's sandbox does not count, except for the accounts named.
    h = await setup('dev', { env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH, BILLING_SANDBOX: 'off', BILLING_SANDBOX_ALLOW: 'review@example.com' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('a sandbox purchase is recorded but is not a plan: no removal, no agent, no family seats', async () => {
    const tester = await signUp(h, 'tester@example.com')
    expect(await send(event(tester.id, 'INITIAL_PURCHASE', { environment: 'SANDBOX', product_id: 'sepia_4_yearly', entitlement_ids: ['sepia', 'sepia_4'] }))).toMatchObject({ outcome: 'applied' })
    expect(await status(tester)).toMatchObject({ plan: 'free', sandbox: true, removal: false, coveredBy: null })
    expect((await removalAccess(h.deps, tester.id)).removal).toBe(false)
    await h.deps.jobs.drain('agent-turn')
    expect(h.agent.calls.filter((c) => c.userId === tester.id)).toHaveLength(0)
    expect((await h.deps.store.listEvents(tester.id, {})).some((e) => e.kind === 'plan_started')).toBe(false)
    expect((await h.callAs<Household>(tester.token, 'POST', '/api/household', { name: 'Testers' })).json).toMatchObject({ seats: 1 })
  })

  it('the same purchase made for real is a plan', async () => {
    const buyer = await signUp(h, 'buyer@example.com')
    await send(event(buyer.id, 'INITIAL_PURCHASE'))
    expect(await status(buyer)).toMatchObject({ plan: 'sepia', sandbox: false, removal: true, coveredBy: 'own' })
  })

  it('an account on the allow-list (App Review) is covered by its sandbox purchase', async () => {
    const review = await signUp(h, 'review@example.com')
    await send(event(review.id, 'INITIAL_PURCHASE', { environment: 'SANDBOX' }))
    expect(await status(review)).toMatchObject({ plan: 'sepia', sandbox: true, removal: true })
    await h.waitForTurn((c) => c.userId === review.id && c.trigger.type === 'tick')
  })
})

describe.skipIf(!DATABASE_URL)('plans, holds and deletion', () => {
  let h: Harness
  const fake = createFakeBrowser()
  const send = async (ev: RevenueCatEvent) => (await h.callAs<{ outcome: string }>(null, 'POST', '/api/billing/revenuecat', { api_version: '1.0', event: ev }, { authorization: AUTH })).json
  const turnsFor = (id: string) => h.agent.calls.filter((c) => c.userId === id)

  beforeAll(async () => {
    h = await setup('dev', { browser: fake, env: { BILLING_MODE: 'live', REVENUECAT_WEBHOOK_AUTH: AUTH } })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('how the plan is paid reaches the agent: monthly for the buyer and for the family it covers', async () => {
    const yearly = await signUp(h, 'yearly@example.com')
    const monthly = await signUp(h, 'monthly@example.com')
    const free = await signUp(h, 'free@example.com')
    await send(event(yearly.id, 'INITIAL_PURCHASE'))
    await send(event(monthly.id, 'INITIAL_PURCHASE', { product_id: 'sepia_4_monthly', entitlement_ids: ['sepia', 'sepia_4'], expiration_at_ms: Date.now() + 30 * DAY }))
    expect(await h.agentDeps.plan(yearly.id)).toEqual({ removal: true, period: 'yearly' })
    expect(await h.agentDeps.plan(monthly.id)).toEqual({ removal: true, period: 'monthly' })
    expect(await h.agentDeps.plan(free.id)).toEqual({ removal: false, period: null })
    // The approval screen asks the server how many letters go out a day, and the answer goes by the plan in effect.
    const perDay = async (token: string) => (await h.callAs<LetterPreview>(token, 'GET', '/api/onboarding/letter-preview')).json.perDay
    expect(await perDay(yearly.token)).toBe(20)
    expect(await perDay(monthly.token)).toBe(3)
    const hh = (await h.callAs<Household>(monthly.token, 'POST', '/api/household', { name: 'Monthly' })).json
    expect(hh.seats).toBe(4)
    const kid = (await h.callAs<Household>(monthly.token, 'POST', '/api/household/dependents', { legalName: 'Kid Person', relationship: 'child', attest: true, statementVersion: ATTESTATION_VERSION })).json.members.find((m) => m.kind === 'dependent')!.profileId
    expect(await h.agentDeps.plan(kid)).toEqual({ removal: true, period: 'monthly' })
  })

  it('a plan ending and a failed payment are emailed, not only written in the feed', async () => {
    const p = await signUp(h, 'lapsing@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    const grace = Date.now() + 10 * DAY
    await send(event(p.id, 'BILLING_ISSUE', { grace_period_expiration_at_ms: grace }))
    const failed = h.mail.lastTo('lapsing@example.com')!
    expect(failed.subject).toBe('There is a problem with your plan')
    expect(failed.text).toContain('Update your card in the App Store and nothing changes.')
    // The date once more in words, never as a machine writes it.
    expect(failed.text).toContain(`If the charge still fails on ${new Date(Date.now() + 365 * DAY).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })}, the plan ends`)
    expect(failed.text).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    await send(event(p.id, 'EXPIRATION', { expiration_at_ms: Date.now() - 1000 }))
    const ended = h.mail.lastTo('lapsing@example.com')!
    expect(ended.subject).toBe('Your plan has ended')
    expect(ended.text).toContain('Answers to letters already sent are still filed for you')
    expect(ended.from).toContain('no-reply@')
    const feed = await h.deps.store.listEvents(p.id, {})
    expect(feed.find((e) => e.kind === 'plan_ended')!.summary).toContain('Answers to letters already sent are still filed for you')
    // Neither names a broker or a result.
    expect(`${failed.text}${ended.text}`).not.toMatch(/deleted your|Acme|listing/i)
  })

  it('a plan that runs out at its normal end is announced, once: the store reports it after the time has passed', async () => {
    const p = await signUp(h, 'ran-out@example.com')
    // Bought, with an end a moment away.
    const ends = Date.now() + 400
    await send(event(p.id, 'INITIAL_PURCHASE', { expiration_at_ms: ends }))
    expect((await h.callAs<BillingStatus>(p.token, 'GET', '/api/billing/me')).json).toMatchObject({ plan: 'sepia', removal: true })
    const ended = async () => (await h.deps.store.listEvents(p.id, {})).filter((e) => e.kind === 'plan_ended')
    const mails = () => h.mail.outbox.filter((m) => m.to === 'ran-out@example.com' && m.subject === 'Your plan has ended')
    await new Promise((r) => setTimeout(r, 500))
    // The time is past and nothing has told Sepia yet. It is set to renew, and a renewal can be hours late: still on.
    expect((await h.callAs<BillingStatus>(p.token, 'GET', '/api/billing/me')).json).toMatchObject({ plan: 'sepia', removal: true })
    // One that was canceled ends at its last moment, by itself, and nothing was said.
    const gone = await signUp(h, 'canceled@example.com')
    await send(event(gone.id, 'INITIAL_PURCHASE', { expiration_at_ms: ends }))
    await send(event(gone.id, 'CANCELLATION', { expiration_at_ms: ends, cancel_reason: 'UNSUBSCRIBE' }))
    expect((await h.callAs<BillingStatus>(gone.token, 'GET', '/api/billing/me')).json).toMatchObject({ plan: 'free', status: 'expired', removal: false })
    await send(event(gone.id, 'EXPIRATION', { expiration_at_ms: ends }))
    expect(await ended()).toEqual([])
    // RevenueCat's EXPIRATION, as it really arrives: after the expiry.
    expect(await send(event(p.id, 'EXPIRATION', { expiration_at_ms: ends }))).toMatchObject({ outcome: 'applied' })
    expect(await ended()).toHaveLength(1)
    expect((await ended())[0]!.summary).toContain('Your plan has ended.')
    expect(mails()).toHaveLength(1)
    // A late repeat of the news is not a second ending.
    await send(event(p.id, 'EXPIRATION', { expiration_at_ms: ends }))
    await send(event(p.id, 'CANCELLATION', { expiration_at_ms: ends }))
    expect(await ended()).toHaveLength(1)
    expect(mails()).toHaveLength(1)

    // Bought again later: said as started, and its end is its own.
    const again = Date.now() + 400
    await send(event(p.id, 'INITIAL_PURCHASE', { expiration_at_ms: again }))
    expect((await h.deps.store.listEvents(p.id, {})).filter((e) => e.kind === 'plan_started')).toHaveLength(2)
    await new Promise((r) => setTimeout(r, 500))
    // This time the webhook is lost. The daily billing tick leaves a day for the store's own event, then settles it.
    expect(await expireLapsed(h.deps, Date.now())).toBe(0)
    expect(await ended()).toHaveLength(1)
    expect(await expireLapsed(h.deps, Date.now() + DAY + 1000)).toBe(1)
    expect(await h.deps.store.getEntitlement(p.id)).toMatchObject({ status: 'expired', willRenew: false })
    expect(await ended()).toHaveLength(2)
    expect(mails()).toHaveLength(2)
    expect(await expireLapsed(h.deps, Date.now() + 2 * DAY)).toBe(0)
    // A plan still running is never touched by the tick.
    const fine = await signUp(h, 'still-on@example.com')
    await send(event(fine.id, 'INITIAL_PURCHASE'))
    expect(await expireLapsed(h.deps, Date.now() + 2 * DAY)).toBe(0)
    expect(await h.deps.store.getEntitlement(fine.id)).toMatchObject({ status: 'active' })
  })

  it('the service-wide daily stop is logged for the operator once a day', async () => {
    const errors: unknown[] = []
    const log = { ...h.deps.log, error: (msg: string, data?: unknown) => void errors.push([msg, data]) }
    const deps = { ...h.deps, log, env: { ...h.deps.env, raw: { ...h.deps.env.raw, SPEND_CAP_GLOBAL_DAY_USD: '1' } } }
    const noon = Date.UTC(2030, 5, 1, 12)
    await noteGlobalStop(deps, noon)
    expect(errors).toHaveLength(0)
    const anyone = await signUp(h, 'spender@example.com')
    await h.deps.db.$client`insert into spend (id, user_id, kind, model, micro_usd, at) values ('spd_test', ${anyone.id}, 'form', 'vision', 1500000, ${noon - 1000})`
    await noteGlobalStop(deps, noon)
    await noteGlobalStop(deps, noon + 60_000)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject([expect.stringContaining('daily spend stop reached'), { spentUsd: 1.5, capUsd: 1 }])
    await h.deps.db.$client`delete from spend where id = 'spd_test'`
  })

  it('paused is a full stop: no turn runs, not for ticks or deadlines and not for new mail', async () => {
    const p = await signUp(h, 'paused@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    await h.waitForTurn((c) => c.userId === p.id)
    expect((await h.callAs<Me>(p.token, 'POST', '/api/agent/pause')).json.customer?.status).toBe('paused')
    const before = turnsFor(p.id).length
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'tick' } })
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'deadline', ref: 'req-00000000' } })
    expect(turnsFor(p.id).length).toBe(before)
    // New mail is kept, and no model is given it to read until the person resumes.
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'inbound', messageId: 'm1' } })
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'user', note: 'please' } })
    expect(turnsFor(p.id).length).toBe(before)
  })

  it('a plan that ended is different: new mail still runs a turn, which only files it', async () => {
    const p = await signUp(h, 'lapsed-mail@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    await h.waitForTurn((c) => c.userId === p.id)
    await send(event(p.id, 'EXPIRATION'))
    const before = turnsFor(p.id).length
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'tick' } })
    expect(turnsFor(p.id).length).toBe(before)
    // Only because a letter of theirs is out: a broker may be answering it.
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'inbound', messageId: 'm0' } })
    expect(turnsFor(p.id).length).toBe(before)
    await h.deps.store.saveRequest(p.id, { ...newRequest('req-1a2b3c4d5e6f7a8b', 'spokeo', 'us-ca', 'email'), state: 'sent', sentAt: Date.now() - DAY, dueAt: Date.now() + 44 * DAY })
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'inbound', messageId: 'm1' } })
    expect(turnsFor(p.id).length).toBe(before + 1)
  })

  it('resume queues an ordinary check, not a note that forces a model run', async () => {
    const p = await signUp(h, 'resumer@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    await h.waitForTurn((c) => c.userId === p.id)
    await h.callAs(p.token, 'POST', '/api/agent/pause')
    const before = turnsFor(p.id).length
    expect((await h.callAs<Me>(p.token, 'POST', '/api/agent/resume')).json.customer?.status).toBe('active')
    await h.waitForTurn((c) => c.userId === p.id && h.agent.calls.indexOf(c) >= 0 && turnsFor(p.id).length > before)
    const turn = turnsFor(p.id).at(-1)!
    expect(turn.trigger).toEqual({ type: 'tick' })
  })

  it('deleting an account with a renewing subscription says, in the answer and by email, that the store still charges', async () => {
    const p = await signUp(h, 'leaving@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    // First the person confirms they know the plan keeps renewing, with the link to cancel in hand.
    const asked = await h.callAs(p.token, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(asked.status).toBe(409)
    expect(asked.json).toMatchObject({ error: 'subscription_active', source: 'app_store' })
    expect(await h.deps.store.getCustomer(p.id)).not.toBeNull()
    const res = await h.callAs<AccountDeleted>(p.token, 'DELETE', '/api/account', { confirm: 'DELETE', subscriptionAcknowledged: true })
    expect(res.status).toBe(200)
    expect(res.json.subscription).toMatchObject({ store: 'app_store' })
    expect(res.json.subscription!.message).toContain('does not cancel your subscription')
    expect(res.json.subscription!.message).toContain('App Store')
    const mail = h.mail.lastTo('leaving@example.com')!
    expect(mail.subject).toContain('subscription still needs canceling')
    expect(mail.text).toContain('Settings, your name, Subscriptions')
    expect(await h.deps.store.getEntitlement(p.id)).toBeNull()
  })

  it('deleting an account without a renewing subscription sends one goodbye, and says nothing about a subscription', async () => {
    const p = await signUp(h, 'cancelled@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    await send(event(p.id, 'CANCELLATION', { cancel_reason: 'UNSUBSCRIBE' }))
    const sent = h.mail.outbox.length
    const res = await h.callAs<AccountDeleted>(p.token, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(res.json).toMatchObject({ deleted: true })
    expect(res.json.subscription).toBeUndefined()
    expect(h.mail.outbox.length).toBe(sent + 1)
    const last = h.mail.lastTo('cancelled@example.com')!
    expect(last.subject).toBe('Your account is deleted')
    expect(last.text).toMatch(/Backups that still hold a copy are overwritten within \d+ days/)
    expect(last.text).not.toMatch(/subscription|cancel/i)
  })

  it('a profile being deleted: no turn or scan runs, and nothing new is stored under its id', async () => {
    const p = await signUp(h, 'going@example.com')
    await send(event(p.id, 'INITIAL_PURCHASE'))
    await h.waitForTurn((c) => c.userId === p.id)
    const { store } = h.deps
    await store.saveRequest(p.id, newRequest('req-0000dddd', 'acme', 'us-ca'))
    await store.addSpend(p.id, { kind: 'form', model: 'vision', usd: 0.2, ref: 'req-0000dddd', target: 'acme' })
    await store.updateCustomer(p.id, { status: 'deleting' }) // what deletion does first

    const before = turnsFor(p.id).length
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'inbound', messageId: 'm1' } })
    await runAgentTurn(h.deps, { userId: p.id, trigger: { type: 'tick' } })
    expect(turnsFor(p.id).length).toBe(before)
    expect(await store.getProfile(p.id)).toBeNull() // the agent finds no one to work for
    // Nothing puts it back to work: a pause or a resume arriving late changes nothing.
    expect(await h.callAs(p.token, 'POST', '/api/agent/pause')).toMatchObject({ status: 410, json: { error: 'account_deleted' } })
    await h.callAs(p.token, 'POST', '/api/agent/resume')
    expect((await store.getCustomer(p.id))!.status).toBe('deleting')

    // A browser run that was on a page when the person pressed delete comes back: its result is refused.
    const run = { outcome: 'submitted' as const, finalUrl: null, screenshot: Buffer.from('png').toString('base64'), notes: '', steps: 5, model: 'vision', seconds: 9 }
    await expect(store.addFormRun(p.id, 'req-0000dddd', run)).rejects.toBeInstanceOf(ProfileGoneError)
    await expect(store.saveRequest(p.id, newRequest('req-0000eeee', 'other', 'us-ca'))).rejects.toBeInstanceOf(ProfileGoneError)
    await expect(store.addEvent(p.id, { actor: 'agent', kind: 'x', ref: null, summary: 'x' })).rejects.toBeInstanceOf(ProfileGoneError)
    await expect(store.addTask(p.id, { ref: null, kind: 'question', title: 't', body: 'b', options: [] })).rejects.toBeInstanceOf(ProfileGoneError)
    await expect(store.createScan(p.id, { trigger: 'manual', mode: 'dry_run', sitesTotal: 1 })).rejects.toBeInstanceOf(ProfileGoneError)
    // A turn that was still finishing cannot leave a wake-up behind either.
    await expect(store.scheduleWake(p.id, Date.now() + 60_000, { type: 'tick' })).rejects.toBeInstanceOf(ProfileGoneError)
    expect(await store.listFormRuns(p.id, 'req-0000dddd')).toEqual([])

    await deleteProfileEverywhere(h.deps, p.id, { login: true, kind: 'account' })
    // Gone for good, and still nothing can be written under the id afterwards: no row, and no job waiting to fire.
    await expect(store.addFormRun(p.id, 'req-0000dddd', run)).rejects.toBeInstanceOf(ProfileGoneError)
    await expect(store.scheduleWake(p.id, Date.now() + 60_000, { type: 'tick' })).rejects.toBeInstanceOf(ProfileGoneError)
    expect(await h.deps.jobs.forget(p.id)).toMatchObject({ deleted: 0, active: 0 })
    const left = await h.deps.db.$client`select (select count(*) from requests where user_id = ${p.id})::int + (select count(*) from form_runs where user_id = ${p.id})::int + (select count(*) from events where user_id = ${p.id})::int + (select count(*) from spend where user_id = ${p.id})::int as n`
    expect(left[0]!.n).toBe(0)
    // What the work cost is kept as a total, under no one's id and with no reference to the request.
    const kept = await h.deps.db.$client`select user_id, ref, target, micro_usd from spend where target = 'acme'`
    expect(kept).toEqual([{ user_id: 'deleted', ref: null, target: 'acme', micro_usd: '200000' }])
    // A cost that arrives after the deletion is counted the same way.
    await store.addSpend(p.id, { kind: 'form', model: 'vision', usd: 0.1, target: 'acme' })
    expect(await store.spentSince(p.id, 0)).toBe(0)
    expect(await store.spentSince('deleted', 0)).toBeCloseTo(0.3, 6)
  })

  it('a scan running when its profile is deleted stops searching and stores nothing', async () => {
    // The fake itself: `deps.browser` is a wrapper around it (the operator's hold on forms).
    const browser = fake
    const p = await signUp(h, 'scanned@example.com')
    const scanId = await h.deps.store.createScan(p.id, { trigger: 'manual', mode: 'dry_run', sitesTotal: 3 })
    browser.searches.length = 0
    // The person deletes their account while the first site is being searched.
    const search = browser.search.bind(browser)
    browser.search = async (req) => {
      await h.deps.store.updateCustomer(p.id, { status: 'deleting' })
      return search(req)
    }
    await runScan(h.deps, { userId: p.id, scanId, audit: true })
    expect(browser.searches.length).toBeLessThanOrEqual(2) // the one in flight (one per worker), nothing after
    const rows = await h.deps.db.$client`select count(*)::int as n from people_search_results where user_id = ${p.id}`
    expect(rows[0]!.n).toBe(0)
  })
})

describe.skipIf(!DATABASE_URL)('resume on the hosted service', () => {
  it('is limited to a few times a day', async () => {
    const h = await setup('cloud', { env: { BETTER_AUTH_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), WAITLIST_ALLOW: 'example.com' } })
    try {
      const p = await signUp(h, 'looper@example.com')
      const codes: number[] = []
      for (let i = 0; i < 7; i++) {
        await h.callAs(p.token, 'POST', '/api/agent/pause')
        codes.push((await h.callAs(p.token, 'POST', '/api/agent/resume')).status)
      }
      expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429])
    } finally {
      await h.close()
    }
  })
})
