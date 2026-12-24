// The waitlist (WAITLIST_MODE): POST /api/waitlist validation, honeypot, dedupe that never reveals who is on the list,
// the per-IP limit, the body cap, CORS for the marketing site, the no-JavaScript form post, deletion with the account,
// and sign-up closed while sign-in for existing accounts keeps working.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEnv } from '../src/env.ts'
import { createRateLimiter, WAITLIST_PER_IP } from '../src/waitlist.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const SITE = 'https://sepiaprivacy.com'
let ipSeq = 0
const freshIp = () => `203.0.113.${++ipSeq}`

describe('waitlist env', () => {
  it('is on in cloud and off in dev and self by default; SITE_ORIGIN adds origins', () => {
    const cloud = { MODE: 'cloud', BETTER_AUTH_SECRET: 'x'.repeat(32), ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), PUBLIC_URL: 'https://api.example.com', APP_URL: 'https://app.example.com' }
    expect(loadEnv(cloud).waitlistMode).toBe('on')
    // Opening sign-ups in cloud needs billing live or the explicit override (test/env.test.ts), and a named company.
    expect(loadEnv({ ...cloud, WAITLIST_MODE: 'off', ALLOW_OPEN_BETA: '1', COMPANY_POSTAL_ADDRESS: 'Example Labs LLC, 1 Example Street, Springfield, OH 45501' }).waitlistMode).toBe('off')
    expect(loadEnv(cloud).siteOrigins).toEqual([SITE])
    expect(loadEnv({ ...cloud, SITE_ORIGIN: 'https://a.example/, https://b.example' }).siteOrigins).toEqual(['https://a.example', 'https://b.example'])
    expect(loadEnv({ MODE: 'dev' }).waitlistMode).toBe('off')
    expect(loadEnv({ MODE: 'dev' }).siteOrigins).toContain('http://localhost:4321')
    expect(() => loadEnv({ MODE: 'dev', WAITLIST_MODE: 'maybe' })).toThrow(/WAITLIST_MODE/)
  })

  it('the hosted service cannot open sign-ups before the company is named', () => {
    const cloud = { MODE: 'cloud', BETTER_AUTH_SECRET: 'x'.repeat(32), ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), PUBLIC_URL: 'https://api.example.com', APP_URL: 'https://app.example.com' }
    // The site's own switch (PUBLIC_WAITLIST) is not what creates accounts: this one is, so it carries the same rule.
    expect(() => loadEnv({ ...cloud, WAITLIST_MODE: 'off' })).toThrow(/WAITLIST_MODE=off opens sign-ups.*COMPANY_POSTAL_ADDRESS/)
    expect(() => loadEnv({ ...cloud, WAITLIST_MODE: 'off', COMPANY_POSTAL_ADDRESS: '  ' })).toThrow(/COMPANY_POSTAL_ADDRESS/)
    // Closed sign-ups need no company yet. Outside cloud mode the rule does not apply (self mode shares that branch;
    // it is not loaded here because loading it writes a key file).
    expect(loadEnv(cloud).waitlistMode).toBe('on')
    expect(loadEnv({ MODE: 'dev', WAITLIST_MODE: 'off' }).waitlistMode).toBe('off')
  })

  it('rate limiter: a fixed window per key', () => {
    let t = 0
    const rl = createRateLimiter(2, 1000, () => t)
    expect(rl.take('a').ok).toBe(true)
    expect(rl.take('a').ok).toBe(true)
    expect(rl.take('a')).toEqual({ ok: false, retryAfter: 1 })
    expect(rl.take('b').ok).toBe(true)
    t = 1000
    expect(rl.take('a').ok).toBe(true)
  })
})

describe.skipIf(!DATABASE_URL)('waitlist API (sign-ups open: dev)', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(async () => {
    await h?.close()
  })

  /** POST /api/waitlist from the marketing site, from its own IP unless given. */
  const join = (body: unknown, headers: Record<string, string> = {}) => h.call('POST', '/api/waitlist', body, { origin: SITE, 'x-forwarded-for': freshIp(), ...headers })
  const rows = async () => (await h.deps.db.$client<{ email: string; email_hash: string; plan: string | null; source: string | null }[]>`select email, email_hash, plan, source from waitlist`)

  it('reports whether sign-ups are open', async () => {
    const r = await h.call('GET', '/api/waitlist/status', undefined, { origin: SITE })
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ open: true, plans: 'beta' })
  })

  it('validates the email, plan and source', async () => {
    for (const body of [{}, { email: 'not-an-email' }, { email: 'a@b' }, { email: `${'x'.repeat(250)}@example.com` }, { email: 'ok@example.com', plan: 'gold' }, { email: 'ok@example.com', source: 'Site Hero!' }]) {
      const r = await join(body)
      expect(r.status, JSON.stringify(body)).toBe(400)
      expect(r.json.error).toBe('invalid_input')
    }
    const bad = await h.app.request('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-forwarded-for': freshIp() }, body: '{"email":' })
    expect(bad.status).toBe(400)
    expect(await rows()).toEqual([])
  })

  it('stores one encrypted row, and a repeat sign-up gets the same answer without a second row', async () => {
    const first = await join({ email: 'Ann@Example.com', plan: 'sepia', source: 'site-pricing' })
    expect(first.status).toBe(200)
    expect(first.json).toEqual({ ok: true })
    const again = await join({ email: '  ann@example.COM ', plan: 'family', source: 'site-hero' })
    expect(again.status).toBe(first.status)
    expect(again.json).toEqual(first.json)
    expect(again.res.headers.get('content-length')).toBe(first.res.headers.get('content-length'))

    const all = await rows()
    expect(all).toHaveLength(1)
    expect(all[0]!.email.startsWith('enc:v1:')).toBe(true)
    expect(all[0]!.email).not.toMatch(/ann/i)
    expect(all[0]!.email_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(all[0]).toMatchObject({ plan: 'sepia', source: 'site-pricing' }) // the first sign-up is kept
    const [rec] = await h.deps.store.listWaitlist()
    expect(rec).toMatchObject({ email: 'ann@example.com', plan: 'sepia', source: 'site-pricing', invitedAt: null, notifiedAt: null })
  })

  it('accepts and drops a filled honeypot, with the same answer', async () => {
    const r = await join({ email: 'bot@example.com', website: 'https://spam.example' })
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ ok: true })
    expect((await h.deps.store.listWaitlist()).map((x) => x.email)).not.toContain('bot@example.com')
  })

  it(`limits sign-ups to ${WAITLIST_PER_IP} per IP per hour`, async () => {
    const ip = freshIp()
    for (let i = 0; i < WAITLIST_PER_IP; i++) expect((await join({ email: `rl${i}@example.com` }, { 'x-forwarded-for': ip })).status).toBe(200)
    const over = await join({ email: 'rl-over@example.com' }, { 'x-forwarded-for': ip })
    expect(over.status).toBe(429)
    expect(over.json.error).toBe('rate_limited')
    expect(Number(over.res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await h.deps.store.listWaitlist()).map((x) => x.email)).not.toContain('rl-over@example.com')
    expect((await join({ email: 'other-ip@example.com' })).status).toBe(200)
  })

  it('caps the body size', async () => {
    const r = await join({ email: 'big@example.com', website: '', source: 'site-hero', pad: 'x'.repeat(8 * 1024) })
    expect(r.status).toBe(413)
  })

  it('CORS: the site and the app may call it; other origins may not; app routes stay app-only', async () => {
    const preflight = (path: string, origin: string) =>
      h.app.request(path, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } })
    for (const origin of [SITE, 'http://localhost:4321', 'http://localhost:8081']) {
      const r = await preflight('/api/waitlist', origin)
      expect(r.headers.get('access-control-allow-origin'), origin).toBe(origin)
      expect(r.headers.get('access-control-allow-credentials')).toBeNull()
    }
    expect((await preflight('/api/waitlist', 'https://evil.example')).headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight('/api/me', SITE)).headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight('/api/me', 'http://localhost:8081')).headers.get('access-control-allow-origin')).toBe('http://localhost:8081')

    const status = await h.call('GET', '/api/waitlist/status', undefined, { origin: SITE })
    expect(status.res.headers.get('access-control-allow-origin')).toBe(SITE)

    const evil = await join({ email: 'evil@example.com' }, { origin: 'https://evil.example' })
    expect(evil.status).toBe(403)
    expect(evil.json.error).toBe('forbidden_origin')
    // A native app sends no Origin.
    const native = await h.app.request('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': freshIp() }, body: JSON.stringify({ email: 'phone@example.com', source: 'app-register' }) })
    expect(native.status).toBe(200)
  })

  it('a form post without JavaScript is sent back to the site', async () => {
    const post = (body: string) =>
      h.app.request('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: SITE, 'x-forwarded-for': freshIp() }, body })
    const ok = await post('email=form%40example.com&plan=&source=site-waitlist&website=')
    expect(ok.status).toBe(303)
    expect(ok.headers.get('location')).toBe(`${SITE}/waitlist#joined`)
    expect((await h.deps.store.listWaitlist()).find((x) => x.email === 'form@example.com')).toMatchObject({ plan: null, source: 'site-waitlist' })
    const bad = await post('email=nope')
    expect(bad.headers.get('location')).toBe(`${SITE}/waitlist#invalid`)
  })

  it('invite marks the oldest rows and sends nothing', async () => {
    const before = h.mail.outbox.length
    const marked = await h.deps.store.markWaitlistInvited(2)
    expect(marked).toHaveLength(2)
    expect(marked[0]!.email).toBe('ann@example.com') // oldest first
    expect(marked.every((m) => m.invitedAt)).toBe(true)
    expect((await h.deps.store.countWaitlist()).invited).toBe(2)
    const next = await h.deps.store.markWaitlistInvited(1)
    expect(next).toHaveLength(1)
    expect(marked.map((m) => m.email)).not.toContain(next[0]!.email)
    expect((await h.deps.store.countWaitlist()).invited).toBe(3)
    expect(h.mail.outbox.length).toBe(before)
  })

  it('deleting an account deletes its waitlist row, and only that one', async () => {
    await join({ email: 'Carol@Example.com', source: 'site-hero' })
    await join({ email: 'dan@example.com', source: 'site-hero' })
    const token = await h.signIn('carol@example.com')
    const del = await h.callAs(token, 'DELETE', '/api/account', { confirm: 'DELETE' })
    expect(del.status).toBe(200)
    const emails = (await h.deps.store.listWaitlist()).map((x) => x.email)
    expect(emails).not.toContain('carol@example.com')
    expect(emails).toContain('dan@example.com')
    const [log] = await h.deps.db.$client<{ counts: Record<string, number> }[]>`select counts from deletion_log order by at desc limit 1`
    expect(log!.counts.waitlist).toBe(1)
    expect(await h.deps.store.removeFromWaitlist('DAN@example.com')).toBe(1)
  })
})

describe.skipIf(!DATABASE_URL)('waitlist mode on: sign-ups closed', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev', { env: { WAITLIST_MODE: 'on', WAITLIST_ALLOW: 'team.example.com,tester@example.org' } })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('says sign-ups are closed', async () => {
    expect((await h.call('GET', '/api/waitlist/status')).json).toEqual({ open: false, plans: 'beta' })
  })

  it('a new address gets no sign-in link and no account; the answer is the same', async () => {
    const r = await h.call('POST', '/api/auth/sign-in/magic-link', { email: 'newcomer@example.com', callbackURL: 'http://localhost:8081/' })
    expect(r.status).toBe(200)
    expect(h.mail.outbox.filter((m) => m.to === 'newcomer@example.com')).toHaveLength(0)
    const [n] = await h.deps.db.$client<{ n: number }[]>`select count(*)::int as n from "user" where email = 'newcomer@example.com'`
    expect(n!.n).toBe(0)
  })

  it('an existing account still signs in', async () => {
    await h.deps.store.ensureUser({ id: 'owner-1', email: 'owner@example.com', name: null })
    const token = await h.signIn('owner@example.com')
    const me = await h.callAs(token, 'GET', '/api/me')
    expect(me.status).toBe(200)
    expect(me.json.user.id).toBe('owner-1')
  })

  it('an allowed address or domain can still create an account', async () => {
    for (const email of ['founder@team.example.com', 'tester@example.org']) {
      const token = await h.signIn(email)
      const me = await h.callAs(token, 'GET', '/api/me')
      expect(me.status).toBe(200)
    }
    const r = await h.call('POST', '/api/auth/sign-in/magic-link', { email: 'other@example.org', callbackURL: 'http://localhost:8081/' })
    expect(r.status).toBe(200)
    expect(h.mail.outbox.filter((m) => m.to === 'other@example.org')).toHaveLength(0)
  })
})
