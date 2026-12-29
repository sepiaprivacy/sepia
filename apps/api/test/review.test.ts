// The store reviewers' demo account (src/review.ts): who gets in, and everything it can never do.

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { brokers } from '@sepia/broker-data'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { PROFILE_HEADER, type BrowserClient, type Dashboard, type Household, type PeopleSearchReport } from '@sepia/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runAccountTick } from '../src/account-tick.ts'
import { counted, EMPTY_ENTITLEMENT, removalAccess } from '../src/billing.ts'
import { loadEnv } from '../src/env.ts'
import { startScan } from '../src/people-search.ts'
import { REVIEW_BROKERS, REVIEW_SITES } from '../src/review-fixtures.ts'
import { isReviewLogin, isReviewMailbox, isReviewProfile, newReviewDependent, newReviewLogin } from '../src/review-ids.ts'
import { newReviewKey, sameKey, weakKey } from '../src/review-key.ts'
import { createReviewSignIn, deleteReviewAccounts, findReviewLogins, MAY_CHANGE, REVIEW_BUILDS_PER_HOUR, REVIEW_TRIES_PER_HOUR, reviewMayChange, tidyReview } from '../src/review.ts'
import { sendUpdates } from '../src/notices.ts'
import { runAgentTurn, runScanOnce } from '../src/runtime.ts'
import { mailboxHint } from '../src/onboarding.ts'
import { newProfileId } from '@sepia/db'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const EMAIL = 'store-review@example.com'
const KEY = newReviewKey()
const ON = { REVIEW_EMAIL: EMAIL, REVIEW_KEY: KEY, BILLING_MODE: 'live' }

let network = 0
/** Each call from a network of its own unless one is given, so the tests do not use up each other's tries. */
const enter = (h: Harness, body: unknown, ip = `198.51.100.${++network}`) => h.callAs(null, 'POST', '/api/auth/sign-in/review', body, { 'x-forwarded-for': ip })
const open = async (h: Harness) => {
  const r = await enter(h, { email: EMAIL, key: KEY })
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  const token = r.res.headers.get('set-auth-token')!
  h.setToken(token)
  return { token, id: r.json.user.id as string }
}

describe('the key', () => {
  it('is long and random; a chosen word or a short key is refused at startup', () => {
    const keys = new Set(Array.from({ length: 200 }, newReviewKey))
    expect(keys.size).toBe(200)
    for (const k of keys) expect(weakKey(k)).toBeNull()
    for (const bad of ['letmein', 'A'.repeat(25), '22222-22222-33333-33333-44444', KEY.slice(0, 20)]) expect(weakKey(bad), bad).not.toBeNull()
  })
  it('is read however it is typed, and nothing close to it is accepted', () => {
    expect(sameKey(KEY.toLowerCase().replaceAll('-', ' '), KEY)).toBe(true)
    expect(sameKey(KEY.slice(0, -1), KEY)).toBe(false)
    expect(sameKey('', KEY)).toBe(false)
  })
  it('is compared in constant time', () => {
    // No other way to see it from outside: the comparison goes through timingSafeEqual on two digests of one length.
    const src = readFileSync(resolve(import.meta.dirname, '../src/review-key.ts'), 'utf8')
    expect(src).toMatch(/timingSafeEqual\(digest\(given\), digest\(key\)\)/)
  })
  it('settings: off by default, both or neither, never in self mode', () => {
    const env = (e: Record<string, string>) => loadEnv({ MODE: 'dev', ...e })
    expect(env({}).review).toBeNull()
    expect(env({ REVIEW_EMAIL: ' Store-Review@example.com ', REVIEW_KEY: KEY }).review).toEqual({ email: EMAIL, key: KEY })
    expect(() => env({ REVIEW_EMAIL: EMAIL })).toThrow(/both/)
    expect(() => env({ REVIEW_KEY: KEY })).toThrow(/both/)
    expect(() => env({ REVIEW_EMAIL: 'a@example.com, b@example.com', REVIEW_KEY: KEY })).toThrow(/one email/)
    expect(() => env({ REVIEW_EMAIL: EMAIL, REVIEW_KEY: 'password' })).toThrow(/review key/)
    expect(() => loadEnv({ MODE: 'self', FILES_DIR: '/tmp/none', ENCRYPTION_KEY: 'x', SELF_API_TOKEN: 'x', REVIEW_EMAIL: EMAIL, REVIEW_KEY: KEY })).toThrow(/hosted/)
  })
})

describe('which account it is', () => {
  it('no id and no mailbox of anybody else reads as the demo account', () => {
    expect(isReviewLogin(newReviewLogin())).toBe(true)
    expect(isReviewProfile(newReviewDependent())).toBe(true)
    for (let i = 0; i < 500; i++) expect(isReviewProfile(newProfileId())).toBe(false)
    for (const id of ['review_', 'local', 'a'.repeat(32), `xreview_${'0'.repeat(32)}`]) expect(isReviewProfile(id)).toBe(false)
    for (const a of [`${mailboxHint()}@mail.example.com`, 'store-demo@example.com', 'store-demo-me@example.com', 'demo.kim.ab12@mail.example.com']) expect(isReviewMailbox(a)).toBe(false)
  })
  it('its companies and sites exist nowhere: not in the registry, not at a real address', () => {
    const names = new Set([...brokers, ...peopleSearchSites].flatMap((b) => [b.id, b.name.toLowerCase().replace(/[^a-z0-9]/g, '')]))
    for (const b of [...REVIEW_BROKERS, ...REVIEW_SITES]) {
      expect(names.has(b.id), b.id).toBe(false)
      expect(names.has(b.name.toLowerCase().replace(/[^a-z0-9]/g, '')), b.name).toBe(false)
      expect(b.domains.every((d) => d.endsWith('.example'))).toBe(true)
    }
  })
})

describe.skipIf(!DATABASE_URL)('switched off, the default', () => {
  let h: Harness
  beforeAll(async () => void (h = await setup('dev', { env: { BILLING_MODE: 'live' } })))
  afterAll(() => h.close())

  it('no key opens anything, and the address is an address like any other', async () => {
    expect((await enter(h, { email: EMAIL, key: KEY })).status).toBe(404)
    const link = await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: EMAIL, callbackURL: 'http://localhost:8081/' })
    expect(link.json).toEqual({ status: true })
    expect(h.mail.lastTo(EMAIL)?.subject).toBe('Your sign-in link')
    expect(await findReviewLogins(h.deps.db)).toEqual([])
  })
})

describe.skipIf(!DATABASE_URL)('switched on', () => {
  let h: Harness
  const forms: unknown[] = []
  const searches: unknown[] = []
  const browser: BrowserClient = {
    fill: async (r) => (forms.push(r), { outcome: 'failed', finalUrl: null, screenshot: null, notes: '', steps: 0, model: '', seconds: 0 }),
    search: async (r) => (searches.push(r), { outcome: 'none', finalUrl: null, screenshot: null, notes: '', steps: 0, model: '', seconds: 0, candidates: [] }),
  }
  beforeAll(async () => void (h = await setup('dev', { env: ON, browser })))
  afterAll(() => h.close())

  it('the address gets no link: the answer says to ask for the key, and no email goes out', async () => {
    const r = await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: ` ${EMAIL.toUpperCase()} `, callbackURL: 'http://localhost:8081/' })
    expect(r.json).toEqual({ status: true, key: true })
    // Anybody else's answer has no such word in it.
    expect((await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: 'someone@example.com', callbackURL: 'http://localhost:8081/' })).json).toEqual({ status: true })
    expect(h.mail.lastTo(EMAIL)).toBeUndefined()
  })

  it('a wrong key and a wrong address get the same refusal, and neither makes an account', async () => {
    const wrongKey = await enter(h, { email: EMAIL, key: newReviewKey() })
    const wrongAddress = await enter(h, { email: 'someone@example.com', key: KEY })
    expect([wrongKey.status, wrongAddress.status]).toEqual([401, 401])
    expect(wrongKey.json).toEqual(wrongAddress.json)
    for (const body of [{}, { email: EMAIL }, { email: EMAIL, key: 7 }, { email: EMAIL, key: 'x'.repeat(101) }]) expect((await enter(h, body)).status).toBe(400)
    expect(await findReviewLogins(h.deps.db)).toEqual([])
  })

  it('wrong tries are limited per network. The right key is never counted and never refused', async () => {
    const ip = '203.0.113.9'
    for (let i = 0; i < REVIEW_TRIES_PER_HOUR; i++) expect((await enter(h, { email: EMAIL, key: 'no' }, ip)).status).toBe(401)
    expect((await enter(h, { email: EMAIL, key: 'no' }, ip)).status).toBe(429)
    // The stores' reviewers and test devices can share this address, and sign in again and again.
    for (let i = 0; i < REVIEW_TRIES_PER_HOUR + 2; i++) expect((await enter(h, { email: EMAIL, key: KEY }, ip)).status).toBe(200)
    // Another network is not locked out by it.
    expect((await enter(h, { email: EMAIL, key: 'no' })).status).toBe(401)
  })

  it('the account is made new only so often in an hour, for everybody together', async () => {
    await deleteReviewAccounts(h.deps)
    let made = 0
    // Makes no account that stays, so that each sign-in has to make one.
    const door = createReviewSignIn(() => h.deps, async () => `review_${String(++made).padStart(32, '0')}`)
    for (let i = 0; i < REVIEW_BUILDS_PER_HOUR; i++) await door.open(EMAIL, KEY, null, async (id) => id)
    await expect(door.open(EMAIL, KEY, null, async (id) => id)).rejects.toMatchObject({ statusCode: 429 })
    expect(made).toBe(REVIEW_BUILDS_PER_HOUR)
  })

  // After the test above there is none, so both of them come to an empty house.
  it('the key opens one account with finished work in it, and two reviewers share it', async () => {
    const [a, b] = await Promise.all([open(h), open(h)])
    expect(a.id).toBe(b.id)
    expect((await findReviewLogins(h.deps.db)).map((l) => l.id)).toEqual([a.id])
    const me = (await h.call('GET', '/api/me')).json
    expect(me.customer).toMatchObject({ legalName: 'Jordan Kim', onboardingStep: 'done', status: 'active' })
    const d = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    expect(d.totals.confirmedDeleted).toBeGreaterThan(5)
    expect(d.totals.stuck).toBe(0)
    expect(d.totals.overdue).toBe(0)
    expect(d.tasks.map((t) => t.kind).sort()).toEqual(['confirm_listing', 'unclear_reply'])
    // The registry's own number, not one with the made-up companies in it.
    expect(d.totals.brokersKnown).toBe(brokers.length)
    const ps = (await h.call<PeopleSearchReport>('GET', '/api/people-search')).json
    expect(ps.totals).toMatchObject({ removed: 2, checking: 1, possible: 1 })
    expect(ps.sites.every((s) => s.domain.endsWith('.example'))).toBe(true)
    expect(JSON.stringify([d, ps])).not.toMatch(/[a-z0-9-]+\.(com|net|org|io)\b/i)
    const home = (await h.call<Household>('GET', '/api/household')).json
    expect(home.members.map((m) => m.kind)).toEqual(['adult', 'dependent'])
    const child = home.members.find((m) => m.kind === 'dependent')!
    expect(isReviewProfile(child.profileId)).toBe(true)
    expect((await h.call('GET', '/api/me', undefined, { [PROFILE_HEADER]: child.profileId })).json.customer.legalName).toBe('Maya Kim')
    // Every letter is to an address that cannot exist.
    const out = (await h.deps.store.listMessages(a.id)).filter((m) => m.direction === 'out')
    expect(out.length).toBeGreaterThan(20)
    for (const m of out) expect(m.to).toMatch(/\.example$/)
  })

  it('writing it sent nothing, and nobody was told', () => {
    expect(h.mail.outbox.filter((m) => !m.subject.includes('sign-in link'))).toEqual([])
    expect(forms).toEqual([])
    expect(searches).toEqual([])
  })

  it('cards can be answered; an answer that would write to a company is refused and the card stays', async () => {
    await open(h)
    const d = (await h.call<Dashboard>('GET', '/api/dashboard')).json
    const reply = d.tasks.find((t) => t.kind === 'unclear_reply')!
    const refused = await h.call('POST', `/api/tasks/${reply.id}/resolve`, { answer: 'They refused' })
    expect([refused.status, refused.json.error]).toEqual([409, 'demo_account'])
    expect((await h.call('POST', `/api/tasks/${reply.id}/resolve`, { answer: 'They deleted my data' })).status).toBe(200)
    expect((await h.call('GET', `/api/requests/${reply.ref}`)).json.request.state).toBe('deleted')
    const listing = d.tasks.find((t) => t.kind === 'confirm_listing')!
    expect((await h.call('POST', `/api/tasks/${listing.id}/resolve`, { answer: 'Yes, that’s me' })).status).toBeLessThan(500)
    expect(h.mail.outbox.filter((m) => !m.subject.includes('sign-in link'))).toEqual([])
  })

  it('no agent turn and no scan ever runs for it or its dependent, whoever asks', async () => {
    const { id } = await open(h)
    const child = (await h.call<Household>('GET', '/api/household')).json.members.find((m) => m.kind === 'dependent')!.profileId
    for (const profile of [id, child]) {
      expect((await removalAccess(h.deps, profile)).removal).toBe(true) // so it is not the plan that stops it
      for (const trigger of [{ type: 'tick' }, { type: 'user', note: 'x' }, { type: 'inbound', messageId: 'm' }] as const) await runAgentTurn(h.deps, { userId: profile, trigger: trigger as never })
      await expect(h.deps.agent.runTurn(profile, { type: 'tick' })).rejects.toThrow(/demo account/)
      expect(await h.agentDeps.removal(profile)).toBe(false)
      expect(await startScan(h.deps, profile, 'manual')).toBeNull()
      const scan = await h.deps.store.createScan(profile, { trigger: 'manual', mode: 'approve', sitesTotal: 1 })
      await runScanOnce(h.deps, { userId: profile, scanId: scan, siteIds: [peopleSearchSites[0]!.id] })
    }
    expect(h.agent.calls).toEqual([])
    expect(searches).toEqual([])
  })

  it('the drivers refuse its mail and its forms, even when everything before them was forgotten', async () => {
    const { id } = await open(h)
    const mailbox = (await h.deps.store.getCustomer(id))!.mailbox!
    const send = (from: string, to: string) => h.deps.mail.send({ from, to, subject: 's', text: 't' })
    await expect(send(`Jordan Kim <${mailbox}>`, 'privacy@example.com')).rejects.toThrow(/demo account/)
    await expect(send('Sepia Privacy <no-reply@mail.localhost>', EMAIL)).rejects.toThrow(/demo account/)
    await expect(h.deps.browser.fill({ url: 'https://example.com/form', values: { name: 'Jordan Kim', email: mailbox }, goal: 'g', timeoutSeconds: 60 })).rejects.toThrow(/demo account/)
    expect(forms).toEqual([])
    // Anybody else's still goes.
    await send('Sepia Privacy <no-reply@mail.localhost>', 'someone@example.com')
  })

  it('mail that a stranger sends to it is dropped', async () => {
    const { id } = await open(h)
    const before = (await h.deps.store.listMessages(id)).length
    const { handleInbound } = await import('../src/inbound.ts')
    const to = (await h.deps.store.getCustomer(id))!.mailbox!
    expect((await handleInbound(h.deps, { to, from: 'x@example.com', subject: 's', text: 't', messageId: '<1@example.com>', references: [], spf: 'pass', dkim: 'pass', receivedAt: Date.now(), raw: '' })).status).toBe('discarded')
    expect((await h.deps.store.listMessages(id)).length).toBe(before)
  })

  it('it cannot reach another account: no invite in, none out, no profile, no code, no email to an address it names', async () => {
    const owner = await h.signIn('owner@example.com')
    const ownerId = (await h.callAs(owner, 'GET', '/api/me')).json.user.id
    const { token } = await open(h)
    expect((await h.callAs(token, 'GET', '/api/me', undefined, { [PROFILE_HEADER]: ownerId })).status).toBe(403)
    const mails = h.mail.outbox.length
    for (const [method, path, body] of [
      ['POST', '/api/household/invites/accept', { token: 'x'.repeat(20) }],
      ['POST', '/api/household/invites', { email: 'friend@example.com', role: 'member' }],
      ['POST', '/api/household/dependents', { legalName: 'Some One', relationship: 'child', statementVersion: 'x' }],
      ['POST', '/api/onboarding/emails', { address: 'friend@example.com' }],
      ['POST', '/api/billing/code', { code: 'SEPIA-22222-22222-222' }],
      ['POST', '/api/people-search/scan', {}],
      ['POST', '/api/profile', { jurisdiction: 'us-ca' }],
      ['POST', '/api/profile/name', { legalName: 'Somebody Real' }],
      ['POST', '/api/marketing/consent', { on: true }],
      ['POST', '/api/dev/reply', {}],
      ['POST', '/api/auth/link-social', { provider: 'google' }],
      ['POST', '/api/auth/update-user', { name: 'x' }],
      ['POST', '/api/auth/change-email', { newEmail: 'x@example.com' }],
      ['POST', '/api/auth/delete-user', {}],
    ] as const) {
      const r = await h.callAs(token, method, path, body)
      expect([r.status, r.json.error], path).toEqual([403, 'demo_account'])
    }
    expect(h.mail.outbox.length).toBe(mails)
    // The same routes still work for a person.
    expect((await h.callAs(owner, 'POST', '/api/notifications', { email: false })).status).toBe(200)
  })

  it('a link or any other way in never opens it: only the key does', async () => {
    const { id } = await open(h)
    const { review } = h.deps.env
    // A real link, asked for while the setting was off, and opened by whoever reads that inbox.
    h.deps.env.review = null
    await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email: EMAIL, callbackURL: 'http://localhost:8081/' })
    h.deps.env.review = review
    const link = h.mail.outbox.pop()!.text.match(/https?:\/\/\S+/)![0]
    const res = await h.app.request(link)
    expect(res.headers.get('set-auth-token')).toBeNull()
    expect(res.headers.get('set-cookie') ?? '').not.toMatch(/session_token=[^;]/)
    await expect(h.deps.auth!.$context.then((ctx) => ctx.internalAdapter.createSession(id))).resolves.toBeNull()
  })

  it('it can be deleted like any account, and the next sign-in makes a new one', async () => {
    const { id } = await open(h)
    expect((await h.call('GET', '/api/account/export')).status).toBe(200)
    const gone = await h.call('DELETE', '/api/account', { confirm: 'DELETE', deleteDependents: true })
    expect(gone.status, JSON.stringify(gone.json)).toBe(200)
    expect(await findReviewLogins(h.deps.db)).toEqual([])
    expect((await h.call('GET', '/api/me')).status).toBe(401)
    const next = await open(h)
    expect(next.id).not.toBe(id)
    expect(h.mail.lastTo(EMAIL)).toBeUndefined()
  })

  it('the daily work leaves it alone and sends it nothing', async () => {
    await open(h)
    const mails = h.mail.outbox.filter((m) => m.to === EMAIL).length
    await runAccountTick(h.deps)
    for (let hour = 0; hour < 24; hour++) await sendUpdates(h.deps, Date.now() + hour * 3_600_000)
    expect(h.mail.outbox.filter((m) => m.to === EMAIL).length).toBe(mails)
    expect(await findReviewLogins(h.deps.db)).toHaveLength(1)
    // Not even tried: a second sign-in, an export and the updates are all things a person is mailed about.
    const { id } = await open(h)
    expect((await h.deps.store.getNoticeState(id)).sentMonth).toBeUndefined()
    expect((await h.deps.store.listEvents(id, { limit: 500 })).some((e) => e.summary.startsWith('New sign-in'))).toBe(true)
  })

  it('a test purchase counts as its plan, so a reviewer can try buying; for anybody else it does not', async () => {
    const { id } = await open(h)
    const bought = { ...EMPTY_ENTITLEMENT, plan: 'sepia', people: 1, period: 'yearly', status: 'active', source: 'app_store', sandbox: true, expiresAt: Date.now() + 86_400_000 } as const
    const deps = { env: { ...h.deps.env, billingSandbox: false, billingSandboxAllow: [] }, store: h.deps.store }
    expect(await counted(deps, id, bought)).toEqual(bought)
    expect(await counted(deps, 'x'.repeat(32), bought)).toBeNull()
  })

  it('a new key ends every session and removes the account; so does switching it off', async () => {
    const { token } = await open(h)
    const { review } = h.deps.env
    await tidyReview(h.deps) // the same key: nothing changes
    expect((await h.callAs(token, 'GET', '/api/me')).status).toBe(200)
    h.deps.env.review = { email: EMAIL, key: newReviewKey() }
    await tidyReview(h.deps)
    expect((await h.callAs(token, 'GET', '/api/me')).status).toBe(401)
    h.deps.env.review = review
    const again = await open(h)
    h.deps.env.review = null
    // Refused at once, before anything was tidied up.
    expect((await h.callAs(again.token, 'GET', '/api/me')).status).toBe(401)
    await tidyReview(h.deps)
    expect(await findReviewLogins(h.deps.db)).toEqual([])
    h.deps.env.review = review
  })

  it('a person who already has that address keeps the account, and the reviewer is not let in to it', async () => {
    h.deps.env.review = null
    await h.signIn(EMAIL)
    const mine = (await h.call('GET', '/api/me')).json.user.id
    h.deps.env.review = { email: EMAIL, key: KEY }
    const r = await enter(h, { email: EMAIL, key: KEY })
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(r.res.headers.get('set-auth-token')).toBeNull()
    expect((await h.call('GET', '/api/me')).json.user.id).toBe(mine)
  })
})

describe('what it may change', () => {
  const src = resolve(import.meta.dirname, '../src')
  const routes = readdirSync(src)
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) => [...readFileSync(resolve(src, f), 'utf8').matchAll(/app\.(post|delete|put|patch)\(\s*'(\/api\/[^']+)'/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`))
  /** Refused on purpose, or no part of a signed-in account. A new route is in neither list and fails this test. */
  const REFUSED = [
    'POST /api/agent/run', 'POST /api/billing/code', 'POST /api/dev/reply', 'POST /api/emails/remove', 'POST /api/emails/resend',
    'POST /api/household', 'POST /api/household/invites', 'DELETE /api/household/invites/:profileId', 'POST /api/household/invites/accept', 'POST /api/household/dependents',
    'DELETE /api/household/members/:profileId', 'POST /api/household/members/:profileId/restore', 'POST /api/household/members/:profileId/share', 'POST /api/household/leave',
    'POST /api/mailbox/:id/genuine', 'POST /api/marketing/consent', 'POST /api/onboarding/approve', 'POST /api/onboarding/emails', 'POST /api/onboarding/profile',
    'POST /api/information/remove', 'POST /api/people-search/hints', 'POST /api/people-search/scan', 'POST /api/tasks/:id/listing', 'POST /api/profile', 'POST /api/profile/name',
    // The admin panel has a check of its own, before this one: the demo account gets a 404 there (admin.test.ts).
    'POST /api/admin/sites/:key/check', 'POST /api/admin/customers/:number/email', 'POST /api/admin/letters',
    'POST /api/admin/playbook/:key/facts', 'POST /api/admin/playbook/:key/decisions',
  ]
  const PUBLIC = ['POST /api/auth/sign-in/magic-link', 'POST /api/auth/sign-out', 'POST /api/billing/revenuecat', 'POST /api/inbound/ses', 'POST /api/mail/postmark', 'POST /api/marketing/unsubscribe', 'POST /api/shared', 'POST /api/shared/start', 'POST /api/shared/stop', 'POST /api/updates/stop', 'POST /api/waitlist']

  it('every route that changes something was decided about', () => {
    expect(routes.length).toBeGreaterThan(45)
    const decided = (r: string) => {
      const [method, path] = r.split(' ') as [string, string]
      return [reviewMayChange(method, path.replace(/:\w+/g, 'x')), REFUSED.includes(r), PUBLIC.includes(r)].filter(Boolean).length
    }
    expect(routes.filter((r) => decided(r) !== 1)).toEqual([])
    // And nothing on the list is a route that is gone.
    for (const m of MAY_CHANGE) expect(routes.some((r) => m.test(r.replace(/:\w+/g, 'x'))), String(m)).toBe(true)
    for (const r of [...REFUSED, ...PUBLIC]) expect(routes, r).toContain(r)
  })
})
