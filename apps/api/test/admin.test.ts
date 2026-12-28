// The admin panel's API: who gets in, what is written to the permanent log, and that nothing personal is in what it shows.
// Needs DATABASE_URL. Everybody and every amount here is made up.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ADMIN_ROUTES, type AdminActionRow, type AdminActivity, type AdminCustomerDetail, type AdminCustomers, type AdminMoney, type AdminOverview, type AdminSiteCheck, type AdminSiteDetail, type AdminSites, type Me } from '@sepia/contracts'
import { planPriceUsd } from '@sepia/core'
import { EMPTY_ENTITLEMENT, removalAccess } from '../src/billing.ts'
import { stateOf, withCheck } from '../src/admin-sites.ts'
import { loadEnv } from '../src/env.ts'
import { createAdminStore, createCipher } from '@sepia/db'
import { OUTBOUND_PAUSED_KEY } from '../src/ops.ts'
import { newReviewDependent, newReviewLogin } from '../src/review-ids.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const BOSS = 'boss@example.org'
const REASON = 'support ticket 1234'

/** Every admin route, as a call. A new line in ADMIN_ROUTES is tested here without being added. */
const calls = Object.entries(ADMIN_ROUTES).map(([name, route]) => {
  const [method, path] = route.split('?')[0]!.split(' ') as [string, string]
  return { name, method, path: path.replace(':key', encodeURIComponent('ps:spokeo')).replace(':number', '1') }
})
const bodyFor = (method: string) => (method === 'POST' ? { reason: REASON, hold: true, confirm: true } : undefined)

const logLines = async (h: Harness) => Number((await h.deps.db.$client`select count(*)::int as n from admin_log`)[0]!.n)
const verified = (h: Harness, email: string, yes: boolean) => h.deps.db.$client`update "user" set email_verified = ${yes} where email = ${email}`
const signedInAt = (h: Harness, email: string, at: number) => h.deps.db.$client`update session set created_at = ${new Date(at).toISOString()} where user_id in (select id from "user" where email = ${email})`
const numberOf = async (h: Harness, userId: string) => Number((await h.deps.db.$client`select number from customers where user_id = ${userId}`)[0]!.number)

describe('ADMIN_EMAILS and the costs', () => {
  it('takes whole addresses, and refuses a domain, self mode and the demo account', () => {
    expect(loadEnv({ MODE: 'dev' }).adminEmails).toEqual([])
    expect(loadEnv({ MODE: 'dev', ADMIN_EMAILS: ' Boss@Example.org, two@example.org ' }).adminEmails).toEqual(['boss@example.org', 'two@example.org'])
    expect(() => loadEnv({ MODE: 'dev', ADMIN_EMAILS: 'example.org' })).toThrow(/whole email addresses/)
    expect(() => loadEnv({ MODE: 'dev', ADMIN_EMAILS: '@example.org' })).toThrow(/whole email addresses/)
    expect(() => loadEnv({ MODE: 'self', SELF_API_TOKEN: 'x', ENCRYPTION_KEY: 'x', ADMIN_EMAILS: BOSS })).toThrow(/hosted service only/)
  })
  it('leaves a cost that is not set empty, and refuses a typo', () => {
    expect(loadEnv({ MODE: 'dev' }).adminCosts).toEqual({ fixedMonthUsd: null, perSaleUsd: null, perSalePercent: null })
    expect(loadEnv({ MODE: 'dev', ADMIN_COST_FIXED_MONTH_USD: '0', ADMIN_COST_PER_SALE_PERCENT: '10' }).adminCosts).toEqual({ fixedMonthUsd: 0, perSaleUsd: null, perSalePercent: 10 })
    expect(() => loadEnv({ MODE: 'dev', ADMIN_COST_PER_SALE_USD: 'ten' })).toThrow(/ADMIN_COST_PER_SALE_USD/)
  })
})

describe('what a site does, from its tries', () => {
  it('works when at least half of the newest tries did, else names the most common failure', () => {
    expect(stateOf([])).toBe('not_checked')
    expect(stateOf(['none'])).toBe('working')
    expect(stateOf(['blocked', 'found'])).toBe('working')
    expect(stateOf(['blocked', 'captcha_failed', 'captcha_failed', 'found'])).toBe('human_check')
    expect(stateOf(['blocked'])).toBe('turns_away')
    expect(stateOf(['failed', 'not_found', 'blocked'])).toBe('changed')
    expect(stateOf(['something_new'])).toBe('changed')
  })
  it('lets a check decide only where no real try says more', () => {
    const now = Date.now()
    const check = (result: NonNullable<AdminSiteCheck['site']>['result'], at = now, more: Partial<AdminSiteCheck> = {}): AdminSiteCheck => ({ at, result, reason: null, site: { at, result, reason: null }, failingSince: result === 'works' ? null : at, lastGoodAt: result === 'works' ? at : null, lastChangeAt: null, failedInARow: 0, screenshot: false, ...more })
    const tries = { tries: 1, worked: 1 }
    const h = (state: 'working' | 'turns_away' | 'not_checked', at: number | null) => ({ state, since: state === 'turns_away' ? at : null, lastSuccessAt: state === 'working' ? at : null, lastFailureAt: state === 'turns_away' ? at : null, workingSince: null, days30: tries })
    const state = (...a: Parameters<typeof withCheck>) => withCheck(...a).state
    expect(state(h('not_checked', null), check('works'), now)).toBe('working')
    expect(state(h('not_checked', null), check('works', now - 20 * DAY), now)).toBe('not_checked')
    expect(state(h('working', now - HOUR), check('human_check'), now)).toBe('human_check')
    expect(state(h('working', now), check('human_check', now - HOUR), now)).toBe('working')
    expect(state(h('turns_away', now - HOUR), check('works'), now)).toBe('turns_away')

    // A visit that failed on our side leaves what the one before it found.
    const ours = { at: now, result: 'our_error', reason: 'service_down' } as const
    expect(state(h('not_checked', null), check('turned_away', now - DAY, ours), now)).toBe('turns_away')
    expect(state(h('not_checked', null), check('works', now - DAY, ours), now)).toBe('working')
    expect(state(h('not_checked', null), { ...check('works'), ...ours, site: null }, now)).toBe('not_checked')
    // A customer's try that fails too, after the failed check, confirms it.
    expect(withCheck({ ...h('working', now - 2 * DAY), since: now - HOUR, lastFailureAt: now - HOUR }, check('turned_away', now - 2 * HOUR), now)).toMatchObject({ state: 'turns_away', since: now - 2 * HOUR, lastSuccessAt: now - 2 * DAY, lastFailureAt: now - HOUR })
  })
  it('says since when a site is broken, from tries and checks', () => {
    const now = Date.now()
    const none = { tries: 0, worked: 0 }
    const h = (state: 'working' | 'turns_away' | 'not_checked', since: number | null, ok: number | null) => ({ state, since, lastSuccessAt: ok, lastFailureAt: since, workingSince: null, days30: none })
    const failing = (since: number, good: number | null, at = now): AdminSiteCheck => ({ at, result: 'turned_away', reason: 'refused', site: { at, result: 'turned_away', reason: 'refused' }, failingSince: since, lastGoodAt: good, lastChangeAt: since, failedInARow: 4, screenshot: true })
    const of = (...a: Parameters<typeof withCheck>) => {
      const r = withCheck(...a)
      return [r.state, r.since, r.lastSuccessAt]
    }
    // Known from the checks only.
    expect(of(h('not_checked', null, null), failing(now - 4 * DAY, now - 5 * DAY), now)).toEqual(['turns_away', now - 4 * DAY, now - 5 * DAY])
    // Old failed tries, then good checks, then failed ones: since the checks failed.
    expect(of(h('not_checked', now - 40 * DAY, null), failing(now - DAY, now - 2 * DAY), now)).toEqual(['turns_away', now - DAY, now - 2 * DAY])
    // A try worked while the checks failed: since the check after it.
    expect(of(h('working', null, now - DAY), failing(now - 4 * DAY, now - 5 * DAY), now)).toEqual(['turns_away', now, now - DAY])
    // Searches fail while the page opens: broken since the first failed search, and the page is no proof that it worked.
    const opens: AdminSiteCheck = { ...failing(0, now), result: 'works', reason: null, site: { at: now, result: 'works', reason: null }, failingSince: null, failedInARow: 0 }
    expect(of(h('turns_away', now - 3 * DAY, null), opens, now)).toEqual(['turns_away', now - 3 * DAY, null])
    expect(of(h('working', now - HOUR, now - DAY), opens, now)).toEqual(['working', null, now])
    expect(of(h('working', now - HOUR, now - DAY), null, now)).toEqual(['working', null, now - DAY])
  })
  it('says since when a site works, and nothing where nobody knows', () => {
    const now = Date.now()
    const h = (workingSince: number | null, lastFailureAt: number | null) => ({ state: 'working' as const, since: null, workingSince, lastSuccessAt: now, lastFailureAt, days30: { tries: 1, worked: 1 } })
    const check = (result: 'works' | 'refused', lastChangeAt: number | null, at = now): AdminSiteCheck => ({ at, result: result === 'works' ? 'works' : 'turned_away', reason: null, site: { at, result: result === 'works' ? 'works' : 'turned_away', reason: null }, failingSince: null, lastGoodAt: at, lastChangeAt, failedInARow: 0, screenshot: true })
    const from = (...a: Parameters<typeof withCheck>) => withCheck(...a).workingSince
    expect(from(h(now - 3 * DAY, null), null, now)).toBe(now - 3 * DAY)
    // The checks worked before the first try did, and since then nothing failed.
    expect(from(h(now - DAY, now - 9 * DAY), check('works', now - 5 * DAY), now)).toBe(now - 5 * DAY)
    // Tries worked while checks failed: since the checks worked again.
    expect(from(h(now - 9 * DAY, null), check('works', now - 5 * DAY), now)).toBe(now - 5 * DAY)
    // A try failed after that: since the first one that worked again.
    expect(from(h(now - DAY, now - 2 * DAY), check('works', now - 5 * DAY), now)).toBe(now - DAY)
    // The newest try failed, or checks that never failed are all there is.
    expect(from(h(null, now - HOUR), check('works', now - 5 * DAY), now)).toBeNull()
    expect(from({ ...h(null, null), state: 'not_checked' }, check('works', null), now)).toBeNull()
    // A failed check, and a customer's search that worked after it.
    expect(from(h(now - HOUR, null), check('refused', now - 2 * HOUR, now - 2 * HOUR), now)).toBe(now - HOUR)
    // One that does not work has none.
    expect(withCheck({ ...h(now - DAY, null), state: 'turns_away' }, null, now).workingSince).toBeNull()
  })
})

describe.skipIf(!DATABASE_URL)('who may use the admin panel', () => {
  let h: Harness
  let boss: string
  let customer: string
  beforeAll(async () => {
    h = await setup('dev', { env: { ADMIN_EMAILS: BOSS } })
    customer = await h.signIn('customer@example.com')
    boss = await h.signIn(BOSS)
  })
  afterAll(() => h?.close())

  const everyRoute = async (as: string | null, headers: Record<string, string> = {}) => {
    const before = await logLines(h)
    const out = []
    for (const r of calls) {
      const res = await h.callAs(as, r.method, r.path, bodyFor(r.method), headers)
      out.push({ status: res.status, json: res.json, cache: res.res.headers.get('cache-control') })
    }
    // Refused at the door: nothing was done and nothing opened.
    expect(await logLines(h)).toBe(before)
    expect((await h.deps.store.getOpsState(OUTBOUND_PAUSED_KEY))?.value.on ?? false).toBe(false)
    return out
  }
  const same404 = calls.map(() => ({ status: 404, json: { error: 'not_found' }, cache: 'no-store' }))

  it('covers every route', () => {
    expect(calls.length).toBeGreaterThan(10)
  })
  it('a signed-out person gets 404 everywhere', async () => expect(await everyRoute(null)).toEqual(same404))
  it('a made-up token gets 404 everywhere', async () => expect(await everyRoute('not-a-session')).toEqual(same404))
  it('a customer gets what a path that does not exist gives', async () => {
    const unknown = await h.callAs(customer, 'GET', '/api/no-such-thing')
    expect(await everyRoute(customer)).toEqual(calls.map(() => ({ status: unknown.status, json: unknown.json, cache: unknown.res.headers.get('cache-control') })))
  })
  it('an address on the list that is not verified gets 404 everywhere', async () => {
    await verified(h, BOSS, false)
    expect(await everyRoute(boss)).toEqual(same404)
    await verified(h, BOSS, true)
  })
  it('a page that is not the app cannot use the session of an admin', async () => {
    expect(await everyRoute(boss, { origin: 'https://evil.example.com' })).toEqual(same404)
  })
  it('a session older than 12 hours is asked to sign in again, everywhere, and only for somebody on the list', async () => {
    await signedInAt(h, BOSS, Date.now() - 12 * HOUR - 1000)
    await signedInAt(h, 'customer@example.com', Date.now() - 13 * HOUR)
    for (const r of await everyRoute(boss)) expect(r).toMatchObject({ status: 401, json: { error: 'sign_in_again' }, cache: 'no-store' })
    expect(await everyRoute(customer)).toEqual(same404)
    await signedInAt(h, BOSS, Date.now() - 11 * HOUR)
    const ok = await h.callAs(boss, 'GET', '/api/admin/access')
    expect(ok.status).toBe(200)
    expect(ok.json.signInAgainAt - Date.now()).toBeLessThan(HOUR + 5000)
    await signedInAt(h, BOSS, Date.now())
  })
  it('an admin gets in, is never cached, and unknown admin paths are 404', async () => {
    for (const path of ['access', 'overview', 'sites', 'customers', 'money', 'activity']) {
      const r = await h.callAs(boss, 'GET', `/api/admin/${path}`)
      expect([path, r.status, r.res.headers.get('cache-control')]).toEqual([path, 200, 'no-store'])
    }
    for (const path of ['', '/', '/nothing', '/customers/0', '/customers/abc', '/sites/ps:nowhere']) expect((await h.callAs(boss, 'GET', `/api/admin${path}`)).json).toEqual({ error: 'not_found' })
  })
  it('with an empty list there is no panel, for a listed address either', async () => {
    const list = h.deps.env.adminEmails
    h.deps.env.adminEmails = []
    try {
      expect(await everyRoute(boss)).toEqual(same404)
      expect(await everyRoute(null)).toEqual(same404)
    } finally {
      h.deps.env.adminEmails = list
    }
  })
  it('the demo account of the store reviewers never gets in', async () => {
    const [u] = await h.deps.db.$client`select id from "user" where email = ${BOSS}`
    const demo = newReviewLogin()
    const get = vi.spyOn(h.deps.auth!.api, 'getSession').mockResolvedValue({ user: { id: demo, email: BOSS, emailVerified: true }, session: { id: 's', userId: u!.id, createdAt: new Date() } } as never)
    expect(await everyRoute(boss)).toEqual(same404)
    get.mockRestore()
  })
})

describe.skipIf(!DATABASE_URL)('self mode', () => {
  it('has no panel', async () => {
    const h = await setup('self')
    try {
      for (const r of calls) expect((await h.call(r.method, r.path, bodyFor(r.method))).status).toBe(404)
    } finally {
      await h.close()
    }
  })
})

describe.skipIf(!DATABASE_URL)('what the panel shows', () => {
  let h: Harness
  /** Everything personal that was put in. None of it may come out. */
  const PERSONAL = ['zebulon', 'quackenbush', 'marigold', 'wintergreen', 'example.com', 'mail.localhost', '555-0142', 'tiny town', 'secret letter', 'secret listing', 'secret card', 'secret note', 'secret-url']
  let a: string
  let b: string
  let child: string
  let demo: string
  const nr = new Map<string, number>()
  const now = Date.now()
  const get = async <T>(path: string) => {
    const r = await h.call<T>('GET', `/api/admin/${path}`)
    expect([path, r.status]).toEqual([path, 200])
    return r.json
  }
  /** The newest lines of the admin log, as the activity shows them. */
  const adminLines = async () => (await get<AdminActivity>('activity?kind=customer_opened,email_revealed,letters_held,letters_resumed,site_check')).rows as ({ log: 'admin' } & AdminActionRow)[]
  const paid = { ...EMPTY_ENTITLEMENT, plan: 'sepia' as const, people: 1, period: 'yearly' as const, status: 'active' as const, source: 'web' as const, productId: 'sepia_1_yearly', expiresAt: now + 100 * DAY, willRenew: true }

  beforeAll(async () => {
    h = await setup('dev', {
      env: { ADMIN_EMAILS: BOSS, BILLING_MODE: 'live', MAIL_PLAN_PER_MONTH: '1000', SPEND_CAP_MONTH_USD: '10', SPEND_CAP_YEAR_USD: '100', SPEND_CAP_ADDED_MONTH_USD: '10', SPEND_CAP_ADDED_YEAR_USD: '100', SPEND_CAP_GLOBAL_DAY_USD: '50', ADMIN_COST_PER_SALE_USD: '1', ADMIN_COST_PER_SALE_PERCENT: '10' },
    })
    const { store, db } = h.deps
    const q = db.$client
    const join = async (first: string, last: string) => {
      await h.signIn(`${first}.${last}@example.com`)
      const id = (await h.call<Me>('GET', '/api/me')).json.user!.id
      await h.call('POST', '/api/onboarding/profile', { legalName: `${first} ${last}`, jurisdiction: 'us-ca', city: 'Tiny Town' })
      await store.updateCustomer(id, { mailbox: `${first}@mail.localhost`, status: 'active', firstLettersApprovedAt: now })
      return id
    }
    a = await join('Zebulon', 'Quackenbush')
    b = await join('Marigold', 'Wintergreen')
    await store.saveEntitlement(a, { ...paid, people: 2 })
    child = 'prf_0123456789abcdef0123456789abcdef'
    await store.ensureCustomer(child)
    await q`insert into households (id, name, plan, seats, created_by, created_at) values ('hh_1', 'x', 'sepia', 2, ${a}, ${now})`
    await q`insert into household_members (profile_id, household_id, role, kind, status, created_at) values (${a}, 'hh_1', 'owner', 'adult', 'active', ${now}), (${child}, 'hh_1', 'member', 'dependent', 'active', ${now + 1})`

    // The demo account, which is nobody.
    demo = newReviewDependent()
    await store.ensureCustomer(demo)

    for (const [ref, broker, state] of [['SEP-1', 'acxiom-deutschland-gmbh', 'deleted'], ['SEP-2', 'spokeo', 'stuck']] as const)
      await q`insert into requests (ref, user_id, broker_id, jurisdiction, channel, state, updated_at, closed_at) values (${ref}, ${a}, ${broker}, 'us-ca', 'email', ${state}, ${now}, ${now})`
    await store.addMessage(a, { ref: 'SEP-1', direction: 'out', messageId: '<1@mail.localhost>', mail: { from: 'Zebulon <zebulon@mail.localhost>', to: 'privacy@broker.example', subject: 'Secret letter', text: 'Secret letter of Zebulon Quackenbush, 555-0142' } })
    await store.addEvent(a, { actor: 'system', kind: 'letter_failed', ref: 'SEP-2', summary: 'A letter for Zebulon Quackenbush failed.', data: { to: 'zebulon.quackenbush@example.com' } })
    await store.addEvent(b, { actor: 'agent', kind: 'agent_error', ref: null, summary: 'Marigold Wintergreen: secret note' })
    await store.addEvent(demo, { actor: 'agent', kind: 'agent_error', ref: null, summary: 'Demo' })
    await store.addTask(a, { kind: 'confirm_listing', ref: null, title: 'Secret card: is this you, Zebulon?', body: 'Secret card', options: ['Yes'] }, { quiet: true })

    const scan = await store.createScan(a, { trigger: 'audit', mode: 'dry_run', sitesTotal: 3 })
    const search = await store.createScan(b, { trigger: 'manual', mode: 'dry_run', sitesTotal: 3 })
    const result = (user: string, site: string, outcome: string, reason?: string, by = search) => store.addSiteResult(user, by, site, { outcome, candidates: 0, notes: 'secret note about Zebulon Quackenbush', finalUrl: 'https://www.spokeo.com/secret-url', screenshot: null, ...(reason ? { reason } : {}) })
    await result(a, 'spokeo', 'found')
    await result(b, 'spokeo', 'none')
    await result(b, 'spokeo', 'failed', 'unreachable') // ours: says nothing about the site
    await result(demo, 'spokeo', 'blocked')
    await result(a, 'whitepages', 'captcha_failed')
    await result(b, 'whitepages', 'captcha_failed', 'Zebulon Quackenbush') // not a fixed word
    await result(b, 'whitepages', 'postponed')
    // Free audits read by plain code only: what they cannot read says nothing about a site, what they find does.
    for (let i = 0; i < 4; i++) await result(a, 'radaris', 'failed', undefined, scan)
    await result(b, 'radaris', 'found')
    await result(a, 'radaris', 'none', undefined, scan)
    const { listing } = await store.upsertListing(a, { siteId: 'spokeo', listingUrl: 'https://www.spokeo.com/secret-url', verdict: 'match', details: { name: 'Zebulon Quackenbush', age: 44, locations: ['Tiny Town'], relatives: [], phones: ['555-0142'], reasons: ['secret listing'] }, screenshot: null, scanId: scan, now })
    await store.addOptOutRun(a, listing.id, { kind: 'opt_out', dryRun: false, result: { outcome: 'blocked', finalUrl: 'https://www.spokeo.com/secret-url', screenshot: null, notes: 'secret note', steps: 1, model: 'test/model', seconds: 1 } as never })
    await q`insert into form_runs (id, user_id, ref, outcome, model, steps, seconds, notes, reason, at) values ('run_1', ${a}, 'SEP-1', 'needs_id', 'test/model', 1, 1, 'secret note', 'id_demanded', ${now})`

    await store.addSpend(a, { kind: 'turn', model: 'test/model', usd: 2 })
    await store.addSpend(child, { kind: 'form', model: 'test/model', usd: 3 })
    await store.addSpend(b, { kind: 'scan', model: 'test/model', usd: 11 })

    for (const id of [a, b, child, demo]) nr.set(id, await numberOf(h, id))
    await h.signIn(BOSS)
  })
  afterAll(() => h?.close())

  it('nothing personal is in any list or detail', async () => {
    const paths = [
      'overview', 'sites', 'sites?q=spokeo', `sites/${encodeURIComponent('ps:spokeo')}`, `sites/${encodeURIComponent('ps:whitepages')}`, `sites/${encodeURIComponent('broker:acxiom-deutschland-gmbh')}`,
      'customers', ...[a, b, child].map((id) => `customers/${nr.get(id)}`), 'money', 'activity',
    ]
    for (const path of paths) {
      const text = JSON.stringify(await get(path)).toLowerCase()
      for (const word of PERSONAL) expect(text.includes(word), `${path} holds "${word}"`).toBe(false)
      for (const id of [a, b, child, demo]) expect(text.includes(id.toLowerCase()), `${path} holds a profile id`).toBe(false)
    }
  })

  it('overview: today, email, AI spend and the health check', async () => {
    const o = await get<AdminOverview>('overview')
    // The two customers and the employee's own account. The dependent has no sign-in, and the demo account is nobody.
    expect(o.today).toEqual({ searches: 4, forms: 0, signUps: 3, audits: 1, requestsDone: 1, listingsGone: 0 })
    expect(o.letters).toMatchObject({ state: 'going', hold: null, today: 1, failedToday: 1 })
    expect(o.email.plan).toBe(1000)
    expect(o.email.month).toBeGreaterThan(0)
    expect(o.ai).toEqual({ todayUsd: 16, stopUsd: 50 })
    expect(o.backup).toEqual({ lastGoodAt: null, failed: false })
    // The reader's own day, which cannot begin later than now or more than a day ago.
    expect((await get<AdminOverview>(`overview?since=${Date.now()}`)).today).toMatchObject({ searches: 0, signUps: 0 })
    for (const since of [Date.now() + HOUR, 1]) expect((await get<AdminOverview>(`overview?since=${since}`)).today.signUps).toBe(3)
    expect((await h.call('GET', '/api/admin/overview?since=today')).status).toBe(400)
    expect(o.alerts.list?.map((x) => x.id)).toContain('letters_failing')
    await h.deps.store.setOpsState('heartbeat:backup', { ok: false, okAt: 1000, at: 2000 })
    expect((await get<AdminOverview>('overview')).backup).toEqual({ lastGoodAt: 1000, failed: true })
  })

  it('sites: states from real tries, without ours and without the demo account', async () => {
    const all = await get<AdminSites>('sites')
    const site = (key: string) => all.sites.find((s) => s.key === key)!
    expect(site('ps:spokeo')).toMatchObject({ kind: 'people_search', state: 'working', days30: { tries: 2, worked: 2 }, workingSince: expect.any(Number), lastFailureAt: null, check: null, optOut: { state: 'turns_away', since: expect.any(Number) } })
    expect(site('ps:radaris')).toMatchObject({ state: 'working', since: null, days30: { tries: 2, worked: 2 } })
    expect(site('ps:whitepages')).toMatchObject({ state: 'human_check', days30: { tries: 2, worked: 0 }, workingSince: null, lastSuccessAt: null, since: expect.any(Number) })
    expect(site('broker:acxiom-deutschland-gmbh')).toMatchObject({ kind: 'broker_form', state: 'turns_away', optOut: null })
    expect(Object.values(all.counts).reduce((n, x) => n + x, 0)).toBe(all.sites.length)
    expect(all.counts.not_checked).toBeGreaterThan(10)

    expect((await get<AdminSites>('sites?state=human_check')).sites.map((s) => s.key)).toEqual(['ps:whitepages'])
    expect((await get<AdminSites>('sites?q=SPOKEO&kind=people_search&state=')).sites.map((s) => s.key)).toEqual(['ps:spokeo'])
    expect((await h.call('GET', '/api/admin/sites?state=broken')).status).toBe(400)
    // What web searches showed: the address alone, and not one the catalog has.
    await h.deps.store.noteUnknownSites(['find-folks.example', 'spokeo.com'])
    expect((await h.call('GET', '/api/admin/sites')).json.unknown).toEqual([{ domain: 'find-folks.example', seen: 1 }])

    const one = await get<AdminSiteDetail>(`sites/${encodeURIComponent('ps:whitepages')}`)
    expect(one.recent.map((r) => [r.page, r.outcome, r.reason])).toEqual([['search', 'captcha_failed', null], ['search', 'captcha_failed', null]])
    expect(new Set(one.recent.map((r) => r.customer))).toEqual(new Set([nr.get(a), nr.get(b)]))
    expect(one.optOutRoute.url).toMatch(/^https:\/\/www\.whitepages\.com/)
    expect(one.proof).toBeNull()
    const audited = await get<AdminSiteDetail>(`sites/${encodeURIComponent('ps:radaris')}`)
    expect(audited.recent.filter((r) => r.outcome === 'failed').map((r) => r.page)).toEqual(['audit', 'audit', 'audit', 'audit'])
  })

  it('a form whose result our own browser service lost says nothing about the site', async () => {
    const q = h.deps.db.$client
    const lost = { outcome: 'unconfirmed', finalUrl: null, screenshot: null, notes: 'lost', steps: 0, model: '', seconds: 0 } as const
    const form = (await get<AdminSites>('sites?kind=broker_form&state=not_checked')).sites[0]!.key
    await q`insert into requests (ref, user_id, broker_id, jurisdiction, channel, state, updated_at) values ('SEP-9', ${a}, ${form.slice('broker:'.length)}, 'us-ca', 'form', 'sent', ${now})`
    await h.deps.store.addFormRun(a, 'SEP-9', { ...lost, reason: 'lost' } as never)
    await h.deps.store.addFormRun(a, 'SEP-9', { ...lost, reason: 'invalid_result', model: 'test/model' } as never)
    const { listing } = await h.deps.store.upsertListing(a, { siteId: 'radaris', listingUrl: 'https://radaris.example/1', verdict: 'match', details: { name: 'x', age: null, locations: [], relatives: [], phones: [], reasons: [] }, screenshot: null, scanId: 's', now } as never)
    await h.deps.store.addOptOutRun(a, listing.id, { kind: 'opt_out', dryRun: false, result: lost as never })
    const { sites } = await get<AdminSites>('sites')
    expect(sites.find((s) => s.key === 'ps:radaris')!.optOut).toMatchObject({ state: 'not_checked', days30: { tries: 0 } })
    expect(sites.find((s) => s.key === form)).toMatchObject({ state: 'not_checked', days30: { tries: 0 } })
    // It is still in the logs, with the reason.
    expect((await get<AdminActivity>(`activity?kind=opt_out_failed&site=${encodeURIComponent('ps:radaris')}`)).rows).toMatchObject([{ outcome: 'unconfirmed', reason: 'lost' }])
    await q`delete from form_runs where ref = 'SEP-9'`
    await q`delete from requests where ref = 'SEP-9'`
    await q`delete from people_search_opt_outs where listing_id = ${listing.id}`
    await q`delete from people_search_listings where id = ${listing.id}`
  })

  it('customers: plan, work, counts and AI cost, by number', async () => {
    const list = await get<AdminCustomers>('customers')
    const of = (id: string) => list.customers.find((c) => c.number === nr.get(id))
    expect(list.total).toBe(4)
    expect(of(demo)).toBeUndefined()
    expect(of(a)).toMatchObject({ kind: 'login', plan: 'bought', people: 2, payer: null, work: 'working', joined: new Date(now).toISOString().slice(0, 7), counts: { requests: 2, requestsDone: 1, requestsStuck: 1, listings: 1, listingsFailed: 0, openTasks: 1 }, ai: { days30Usd: 2, days365Usd: 2 } })
    expect(of(child)).toMatchObject({ kind: 'dependent', plan: 'covered', people: 0, payer: nr.get(a) })
    expect(of(b)).toMatchObject({ plan: 'free', work: 'audit_only', ai: { days30Usd: 11 } })
    expect((await get<AdminCustomers>('customers?plan=covered')).customers.map((c) => c.number)).toEqual([nr.get(child)])
    expect((await get<AdminCustomers>(`customers?number=${nr.get(b)}`)).total).toBe(1)
    expect((await get<AdminCustomers>('customers?sort=ai')).customers[0]!.number).toBe(nr.get(b))
    // What needs a look, and who pays, are counted over everybody.
    expect(list.all).toEqual({ customers: 4, paying: 1, trouble: 1 })
    expect(of(a)).toMatchObject({ trouble: ['stuck'], money: { paysUsd: planPriceUsd(2) } })
    expect(of(b)).toMatchObject({ trouble: [], money: { paysUsd: 0, costUsd: 11, leftUsd: -11 } })
    expect(of(child)!.money).toBeNull()
    // The sale has a cost here, and the one who needs a look comes before the newer ones.
    expect([list.feesSet, list.customers[0]!.number]).toEqual([true, nr.get(a)])
    // A removal that was given up on needs a look too, and each kind has a list of its own.
    const q = h.deps.db.$client
    const numbers = async (show: string) => (await get<AdminCustomers>(`customers?show=${show}`)).customers.map((c) => c.number)
    expect([await numbers('stuck'), await numbers('gave_up')]).toEqual([[nr.get(a)], []])
    await q`update people_search_listings set status = 'failed' where user_id = ${a}`
    expect(await numbers('gave_up')).toEqual([nr.get(a)])
    expect((await get<AdminCustomers>(`customers?number=${nr.get(a)}`)).customers[0]).toMatchObject({ trouble: ['stuck', 'gave_up'], counts: { listingsFailed: 1 } })
    expect((await get<AdminOverview>('overview')).waits).toEqual({ stuck: { n: 1, oldestAt: now }, gaveUp: { n: 1, oldestAt: expect.any(Number) } })
    await q`update people_search_listings set status = 'found' where user_id = ${a}`
    for (const show of ['trouble', 'paying']) expect(await get<AdminCustomers>(`customers?show=${show}`)).toMatchObject({ total: 1, all: list.all, customers: [{ number: nr.get(a) }] })
    expect((await get<AdminCustomers>('customers?page=9')).customers).toEqual([])
    // The plan the panel names is the one the rest of the API goes by.
    for (const id of [a, b, child]) expect(['free'].includes(of(id)!.plan)).toBe(!(await removalAccess(h.deps, id)).removal)
  })

  it('one customer: progress, open cards, failures, limits and the result, and it is logged', async () => {
    const before = await logLines(h)
    const d = await get<AdminCustomerDetail>(`customers/${nr.get(a)}`)
    expect(d.progress).toMatchObject({ requests: { deleted: 1, stuck: 1 }, listings: { found: 1 }, lastScan: { sitesTotal: 3 } })
    expect(d.openTasks).toEqual([{ kind: 'confirm_listing', n: 1, oldestAt: expect.any(Number) }])
    expect(d.done.map((x) => [x.kind, x.n]).sort()).toEqual([['letter', 1], ['request_done', 1], ['search', 2]])
    // The list and the page of one customer say the same.
    expect((await get<AdminCustomers>(`customers?number=${nr.get(a)}`)).customers[0]).toMatchObject({ trouble: d.trouble, money: { paysUsd: d.result!.incomeUsd, costUsd: d.result!.aiUsd + d.result!.saleCostsUsd!, leftUsd: d.result!.leftUsd } })
    expect(new Set(d.failures.map((f) => f.kind))).toEqual(new Set(['letter_failed', 'search_failed', 'audit_failed', 'opt_out_failed', 'form_failed']))
    // Two people share the limit of the plan: what the child's work cost is in it, and not in the customer's own.
    expect(d.limits).toEqual({ days30Usd: 10, days365Usd: 100, shared: { people: 2, days30Usd: 5, days30LimitUsd: 20, days365Usd: 5, days365LimitUsd: 200 }, stop: null })
    expect(d.aiByKind).toEqual([{ kind: 'turn', days30Usd: 2, days365Usd: 2, runs365: 1 }])
    const price = planPriceUsd(2)
    const costs = Math.round((1 + price / 10) * 100) / 100
    expect(d.pays).toMatchObject({ people: 2, yearUsd: price, store: 'web', renews: true })
    expect(d.result).toEqual({ incomeUsd: price, saleCostsUsd: costs, aiUsd: 5, leftUsd: Math.round((price - costs - 5) * 100) / 100 })
    expect((await get<AdminCustomerDetail>(`customers/${nr.get(child)}`)).result).toBeNull()
    expect((await get<AdminCustomerDetail>(`customers/${nr.get(b)}`)).result).toEqual({ incomeUsd: 0, saleCostsUsd: 0, aiUsd: 11, leftUsd: -11 })
    expect(await logLines(h)).toBe(before + 3)

    // The plan is made smaller and then ends: what it paid for the child stays in the result.
    const spentOn = async (people: number, more = {}) => {
      await h.deps.store.saveEntitlement(a, { ...paid, people, ...more })
      return (await get<AdminCustomerDetail>(`customers/${nr.get(a)}`)).result!.aiUsd
    }
    expect([await spentOn(1), await spentOn(1, { status: 'expired', expiresAt: now - DAY }), await spentOn(2)]).toEqual([5, 5, 5])

    // The demo account and a number nobody has: not found, and logged as such.
    for (const n of [nr.get(demo), 999_999]) expect((await h.call('GET', `/api/admin/customers/${n}`)).status).toBe(404)
    expect((await adminLines()).slice(0, 2)).toMatchObject([{ action: 'customer_opened', customer: 999_999, outcome: 'not_found', who: BOSS }, { customer: nr.get(demo), outcome: 'not_found' }])
  })

  it('money: list prices of real purchases, code customers unpaid, costs that are not set say so', async () => {
    const { store, db } = h.deps
    await db.$client`insert into access_grants (id, code_id, user_id, person_key, plan, people, starts_at, expires_at) values ('g1', 'c1', ${b}, 'k', 'sepia', 1, ${now - DAY}, ${now + DAY})`
    let m = await get<AdminMoney>('money')
    const price = planPriceUsd(2)
    expect(m.paying).toEqual({ customers: 1, yearUsd: price, monthUsd: Math.round((price / 12) * 100) / 100, byPlan: [{ people: 2, store: 'web', customers: 1, yearUsd: price }], priceUnknown: 0 })
    expect(m.unpaid).toEqual({ code: 1, given: 0, test: 0, covered: 1, open: 0 })
    expect(m.free).toBe(1)
    expect(m.ai).toMatchObject({ todayUsd: 16, days30Usd: 16, days365Usd: 16 })
    expect(m.costs).toEqual({ fixedMonthUsd: null, perSaleUsd: 1, perSalePercent: 10 })
    expect(m.result.fixedUsd).toBeNull()
    expect(m.result.leftUsd).toBeCloseTo(price / 12 - (1 + price / 10) / 12 - 16, 1)

    // Bought beside the code, by the month: paying, at a price the code does not know. A test purchase pays nothing.
    await store.saveEntitlement(b, { ...paid, period: 'monthly' })
    m = await get<AdminMoney>('money')
    expect(m.paying).toMatchObject({ customers: 2, yearUsd: price, priceUnknown: 1 })
    await store.saveEntitlement(b, { ...paid, sandbox: true })
    m = await get<AdminMoney>('money')
    expect(m.paying.customers).toBe(1)
    expect(m.unpaid).toMatchObject({ test: 1, code: 0 })
  })

  it('activity: what went wrong, by kind, site, customer and time', async () => {
    const wrong = async (q = '') => (await get<AdminActivity>(`activity?${q}`)).rows.filter((r) => r.log === 'trouble')
    const all = await wrong()
    expect(all.length).toBe(11)
    expect(all.find((r) => r.kind === 'letter_failed')).toMatchObject({ site: 'broker:spokeo', customer: nr.get(a) })
    expect(all.find((r) => r.kind === 'form_failed')).toMatchObject({ site: 'broker:acxiom-deutschland-gmbh', outcome: 'needs_id', reason: 'id_demanded' })
    expect((await get<AdminActivity>('activity?kind=search_failed')).rows.length).toBe(3)
    expect((await get<AdminActivity>('activity?kind=audit_failed,search_failed')).rows.length).toBe(7)
    expect((await wrong(`site=${encodeURIComponent('ps:whitepages')}`)).map((r) => r.siteName)).toEqual(['Whitepages', 'Whitepages'])
    expect((await wrong(`site=${encodeURIComponent('ps:whitepages,broker:spokeo')}`)).length).toBe(3)
    expect((await wrong(`customer=${nr.get(b)}&kind=agent_error`)).length).toBe(1)
    expect((await wrong(`from=${now - DAY}&until=${Date.now() + DAY}`)).length).toBe(11)
    expect((await get<AdminActivity>(`activity?from=1&until=${now - DAY}`)).rows).toEqual([])
    for (const bad of ['kind=letter_sent', 'kind=search_failed,x', 'from=today', 'customer=x', 'cursor=1']) expect((await h.call('GET', `/api/admin/activity?${bad}`)).status).toBe(400)
  })

  it('activity: joins the admin log, newest first, by the same filters', async () => {
    await h.call('GET', `/api/admin/customers/${nr.get(b)}`)
    const { rows } = await get<AdminActivity>('activity')
    expect(rows[0]).toMatchObject({ log: 'admin', action: 'customer_opened', customer: nr.get(b), who: BOSS })
    expect(rows.map((r) => r.at)).toEqual(rows.map((r) => r.at).sort((x, y) => y - x))
    const own = (await get<AdminActivity>(`activity?customer=${nr.get(b)}`)).rows
    expect(new Set(own.map((r) => r.log))).toEqual(new Set(['admin', 'trouble']))
    expect(own.every((r) => r.customer === nr.get(b))).toBe(true)
    expect((await get<AdminActivity>('activity?kind=customer_opened')).rows.every((r) => r.log === 'admin')).toBe(true)
  })

  it('activity goes back page by page, with no line lost or shown twice', async () => {
    const q = h.deps.db.$client
    await q`insert into events (id, user_id, actor, kind, summary, at) select 'evt_bulk_' || i, ${b}, 'system', 'browser_outage', 'x', ${now - DAY}::bigint - (i / 3) from generate_series(1, 230) i`
    const store = createAdminStore(h.deps.db, createCipher(h.deps.env.encryptionKey), () => now - 2 * DAY)
    for (let i = 0; i < 40; i++) await store.addAdminLog({ who: BOSS, action: 'site_check', site: 'ps:radaris', outcome: 'done' })
    const seen: AdminActivity['rows'] = []
    let cursor: string | null = ''
    let pages = 0
    while (cursor !== null) {
      const p: AdminActivity = await get<AdminActivity>(`activity?kind=browser_outage,site_check&cursor=${encodeURIComponent(cursor)}`)
      seen.push(...p.rows)
      cursor = p.next
      // A line that is written while somebody reads on does not land among the old ones.
      if (!pages++) await h.call('POST', `/api/admin/sites/${encodeURIComponent('ps:radaris')}/check`)
    }
    expect([pages, seen.length]).toEqual([3, 270])
    expect(seen.map((r) => r.at)).toEqual(seen.map((r) => r.at).sort((x, y) => y - x))
    await q`delete from events where kind = 'browser_outage'`
  })

  it('an address needs a reason, shows only itself, and every try is logged', async () => {
    const path = `/api/admin/customers/${nr.get(a)}/email`
    const last = async () => (await adminLines())[0]
    const ok = await h.call('POST', path, { reason: REASON })
    expect(ok.json).toEqual({ number: nr.get(a), email: 'zebulon.quackenbush@example.com' })
    expect(ok.res.headers.get('cache-control')).toBe('no-store')
    expect(await last()).toMatchObject({ who: BOSS, action: 'email_revealed', customer: nr.get(a), reason: REASON, outcome: 'done' })

    for (const body of [undefined, {}, { reason: '    ' }, { reason: 'x' }, { reason: '\u200b'.repeat(5) }, { reason: '.....' }, { reason: '\0'.repeat(5) }, { reason: '\u3164'.repeat(5) }, { reason: 'ticket\u200b 12' }]) {
      const r = await h.call('POST', path, body)
      expect(r.status).toBe(400)
      expect(JSON.stringify(r.json)).not.toContain('example.com')
      expect(await last()).toMatchObject({ action: 'email_revealed', customer: nr.get(a), outcome: 'refused' })
    }
    // A dependent has no address to sign in with, and nobody has this number.
    for (const n of [nr.get(child)!, 999_999]) {
      expect((await h.call('POST', `/api/admin/customers/${n}/email`, { reason: REASON })).status).toBe(404)
      expect(await last()).toMatchObject({ customer: n, reason: REASON, outcome: 'not_found' })
    }
    expect((await h.call('POST', '/api/admin/customers/abc/email', { reason: REASON })).status).toBe(404)
    expect(await last()).toMatchObject({ customer: null, outcome: 'not_found' })
  })

  it('a reveal that breaks is logged, and one that cannot be logged shows nothing', async () => {
    const q = h.deps.db.$client
    const path = `/api/admin/customers/${nr.get(a)}/email`
    await q`alter table customers rename column number to number_away`
    const broken = await h.call('POST', path, { reason: REASON })
    await q`alter table customers rename column number_away to number`
    expect(broken.status).toBe(500)
    expect((await adminLines())[0]).toMatchObject({ action: 'email_revealed', outcome: 'failed', reason: REASON })

    await q`alter table admin_log rename to admin_log_away`
    const unlogged = [await h.call('POST', path, { reason: REASON }), await h.call('GET', `/api/admin/customers/${nr.get(a)}`), await h.call('POST', '/api/admin/letters', { hold: true, reason: REASON, confirm: true })]
    await q`alter table admin_log_away rename to admin_log`
    for (const r of unlogged) expect([r.status, r.json]).toEqual([500, { error: 'internal_error' }])
    expect((await get<AdminOverview>('overview')).letters.state).toBe('going')
  })

  it('the admin log is encrypted where it names somebody, and cannot be changed, emptied or deleted', async () => {
    const q = h.deps.db.$client
    const rows = await q`select who, reason from admin_log where reason is not null`
    expect(rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(rows)).not.toContain('boss')
    expect(JSON.stringify(rows)).not.toContain('ticket')
    const n = await logLines(h)
    await expect(q`update admin_log set outcome = 'done'`).rejects.toThrow(/append-only/)
    await expect(q`delete from admin_log`).rejects.toThrow(/append-only/)
    await expect(q`truncate admin_log`).rejects.toThrow(/append-only/)
    expect(await logLines(h)).toBe(n)
  })

  it('letters: held and resumed with a reason and a confirmation, once each', async () => {
    const post = (body: unknown) => h.call('POST', '/api/admin/letters', body)
    const last = async () => (await adminLines())
    expect((await post({ hold: true, reason: REASON })).status).toBe(400)
    expect((await post({ hold: true, confirm: true })).status).toBe(400)
    expect((await last())[0]).toMatchObject({ action: 'letters_held', outcome: 'refused' })
    expect((await post({ hold: false, reason: REASON, confirm: true })).json.error).toBe('not_held')
    expect(await h.deps.outbound.paused()).toBe(false)

    const held = await post({ hold: true, reason: REASON, confirm: true })
    expect(held.json).toEqual({ state: 'held', hold: { since: expect.any(Number), reason: REASON, environment: false } })
    expect(await h.deps.outbound.paused()).toBe(true)
    expect((await last()).slice(0, 2)).toMatchObject([{ action: 'letters_held', outcome: 'done', reason: REASON }, { action: 'letters_held', outcome: 'asked', reason: REASON }])
    expect((await post({ hold: true, reason: REASON, confirm: true })).json.error).toBe('already_held')

    h.deps.env.outboundPaused = true
    expect((await post({ hold: false, reason: REASON, confirm: true })).json.error).toBe('held_by_environment')
    h.deps.env.outboundPaused = false
    expect((await post({ hold: false, reason: REASON, confirm: true })).json).toEqual({ state: 'going', hold: null })
    expect(await h.deps.outbound.paused()).toBe(false)
    expect((await last())[0]).toMatchObject({ action: 'letters_resumed', outcome: 'done' })
  })

  it('check now: off without site checks, and with them the check, its picture and the log', async () => {
    const path = `/api/admin/sites/${encodeURIComponent('ps:spokeo')}`
    expect((await h.call('POST', `${path}/check`)).json.error).toBe('site_checks_off')
    expect((await h.call('GET', `${path}/check.png`)).status).toBe(404)
    const check: AdminSiteCheck = { at: Date.now(), result: 'human_check', reason: 'check_page', site: { at: Date.now(), result: 'human_check', reason: 'check_page' }, failingSince: 6, lastGoodAt: 5, lastChangeAt: 6, failedInARow: 2, screenshot: true }
    const asked: string[] = []
    h.deps.siteChecks = { latest: async () => new Map([['ps:spokeo', check]]), checkNow: async (key) => (asked.push(key), (['started', 'busy', 'browsers_busy'] as const)[asked.length - 1]!), screenshot: async () => new Uint8Array([1, 2, 3]), page: () => 'https://people.example/', checkNext: async () => null, news: async () => [] }
    try {
      expect(await get<AdminSiteDetail>(`sites/${encodeURIComponent('ps:spokeo')}`)).toMatchObject({ state: 'human_check', check, checkPage: 'https://people.example/' })
      expect((await h.call('POST', `${path}/check`)).status).toBe(202)
      expect((await h.call('POST', `${path}/check`)).json.error).toBe('site_check_busy')
      expect(asked).toEqual(['ps:spokeo', 'ps:spokeo'])
      expect((await adminLines()).slice(0, 4).map((r) => [r.site, r.outcome])).toEqual([['ps:spokeo', 'refused'], ['ps:spokeo', 'asked'], ['ps:spokeo', 'done'], ['ps:spokeo', 'asked']])
      expect(await h.call('POST', `${path}/check`)).toMatchObject({ status: 409, json: { error: 'browsers_busy' } })
      expect((await adminLines())[0]).toMatchObject({ action: 'site_check', outcome: 'refused' })
      const png = await h.call('GET', `${path}/check.png`)
      expect([png.status, png.res.headers.get('content-type'), png.res.headers.get('cache-control')]).toEqual([200, 'image/png', 'no-store'])
    } finally {
      h.deps.siteChecks = null
    }
  })

  it('a deleted customer is gone from the panel, and the log keeps only the number', async () => {
    const n = nr.get(b)!
    await h.deps.store.deleteProfile(b, { login: true, kind: 'account', tombstoneDays: 30 })
    expect((await get<AdminCustomers>(`customers?number=${n}`)).total).toBe(0)
    expect((await h.call('POST', `/api/admin/customers/${n}/email`, { reason: REASON })).status).toBe(404)
    // The number is not given to somebody else.
    await h.deps.store.ensureCustomer('prf_ffffffffffffffffffffffffffffffff')
    expect(await numberOf(h, 'prf_ffffffffffffffffffffffffffffffff')).toBeGreaterThan(n)
  })
})
