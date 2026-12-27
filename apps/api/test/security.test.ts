// Sign-in, request limits and what crosses the network boundary. Each case is the attack it stops: a copy of the
// database used to sign in, a huge request, a script asking for email after email, a page on another site calling
// the API.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { BrowserClient, Me } from '@sepia/contracts'
import { TOO_MANY_SIGNUPS } from '../src/auth.ts'
import { loadEnv } from '../src/env.ts'
import { MAX_BODY, MAX_WEBHOOK_BODY } from '../src/limits.ts'
import { runRetention } from '../src/retention.ts'
import { DATABASE_URL, setup, type Harness, SELF_TOKEN, whenIts } from './helpers.ts'
import { sendUpdates } from '../src/notices.ts'

const ORIGIN = 'http://localhost:8081'
const noBrowser: BrowserClient = {
  fill: async () => ({ outcome: 'failed', finalUrl: null, screenshot: null, notes: 'no browser in this test', steps: 0, model: '', seconds: 0 }),
  search: async () => ({ outcome: 'failed', candidates: [], finalUrl: null, screenshot: null, notes: 'no browser in this test', steps: 0, model: '', seconds: 0 }),
}

describe.skipIf(!DATABASE_URL)('sessions: a copy of the database is not a way in', () => {
  let h: Harness
  const pushes: unknown[] = []
  beforeAll(async () => {
    h = await setup('dev', {
      fetch: (async (_url: unknown, init?: RequestInit) => {
        pushes.push(JSON.parse(String(init?.body)))
        return new Response(JSON.stringify({ data: [{ status: 'ok' }] }), { headers: { 'content-type': 'application/json' } })
      }) as typeof fetch,
    })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('a session token read from the session table is refused, as a bearer token and as a cookie', async () => {
    const signed = await h.signIn('ada@example.com')
    expect((await h.callAs<Me>(signed, 'GET', '/api/me')).status).toBe(200)

    const [row] = await h.deps.db.$client`select token from session`
    const raw: string = row!.token
    expect(raw.length).toBeGreaterThan(20)
    expect(signed).not.toBe(raw) // what the client holds is the token plus a signature made with BETTER_AUTH_SECRET

    expect((await h.callAs(raw, 'GET', '/api/me')).status).toBe(401)
    for (const name of ['better-auth.session_token', '__Secure-better-auth.session_token']) {
      const res = await h.app.request('/api/me', { headers: { origin: ORIGIN, cookie: `${name}=${raw}` } })
      expect(res.status, name).toBe(401)
    }
    // And the export, which hands out everything decrypted, is behind the same check.
    expect((await h.app.request('/api/account/export', { headers: { origin: ORIGIN, authorization: `Bearer ${raw}` } })).status).toBe(401)
  })

  it('a pending sign-in link is stored as a hash: the row cannot be used to sign in', async () => {
    const email = 'grace@example.com'
    expect((await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email, callbackURL: `${ORIGIN}/` })).status).toBe(200)
    const link = new URL(h.mail.lastTo(email)!.text.match(/https?:\/\/\S+/)![0])
    const token = link.searchParams.get('token')!
    const rows = await h.deps.db.$client`select identifier from verification where identifier like 'magic-link:%'`
    const stored = rows.map((r) => String(r.identifier).slice('magic-link:'.length))
    expect(stored.length).toBeGreaterThan(0)
    expect(stored).not.toContain(token)

    const sessionsBefore = (await h.deps.db.$client`select count(*)::int as n from session`)[0]!.n
    for (const s of stored) {
      const forged = new URL(link)
      forged.searchParams.set('token', s)
      const res = await h.app.request(forged, { headers: { origin: ORIGIN } })
      expect(res.headers.get('set-auth-token')).toBeNull()
    }
    expect((await h.deps.db.$client`select count(*)::int as n from session`)[0]!.n).toBe(sessionsBefore)
    // The real link still works, once.
    const ok = await h.app.request(link, { headers: { origin: ORIGIN } })
    expect(ok.headers.get('set-auth-token')).toBeTruthy()
  })

  it('keeps only a device label and a network hint for a sign-in, never the browser string or the full address', async () => {
    const email = 'lin@example.com'
    await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email, callbackURL: `${ORIGIN}/` })
    const link = h.mail.lastTo(email)!.text.match(/https?:\/\/\S+/)![0]
    await h.app.request(link, { headers: { origin: ORIGIN, 'x-forwarded-for': '203.0.113.9', 'user-agent': 'TestPhone/1.0' } })
    const rows = await h.deps.db.$client`select ip_address, user_agent from session`
    expect(rows.length).toBeGreaterThan(0)
    // Only what the person needs to recognise their own device in Settings and in a new sign-in notice: a device
    // label and the network part of the address. Never the browser's own string, never the full address.
    for (const r of rows) {
      expect(r.ip_address ?? '').not.toMatch(/^\d+\.\d+\.\d+\.\d+$/)
      expect(r.ip_address ?? '').not.toContain('203.0.113.9')
      expect(r.user_agent ?? '').not.toMatch(/\/|TestPhone/)
    }
  })

  it('a device keeps its notifications when the session runs out, and loses them on sign-out', async () => {
    const sql = h.deps.db.$client
    const token = await h.signIn('nia@example.com')
    const userId = (await h.callAs<Me>(token, 'GET', '/api/me')).json.user!.id
    const register = (as: string) => h.callAs(as, 'POST', '/api/push-token', { token: 'ExponentPushToken[nia-phone]', platform: 'ios' })
    /** How many notifications one new card causes. */
    const pushesFor = async (title: string) => {
      pushes.length = 0
      await h.deps.store.addTask(userId, { ref: null, kind: 'question', title, body: 'With details.', options: ['Yes'] })
      // One alert a day at most: every card here comes on a day of its own.
      await sql`delete from customer_update_keys where user_id = ${userId}`
      await sendUpdates(h.deps, whenIts(10, 0.01, 'America/New_York'), userId)
      return pushes.length
    }
    expect((await register(token)).status).toBe(200)
    expect(await pushesFor('A question')).toBe(1)

    // A week passes without opening the app: the session has run out. A broker's reply comes now.
    await sql`update session set expires_at = now() - interval '1 minute' where user_id = ${userId}`
    expect((await h.callAs(token, 'GET', '/api/me')).status).toBe(401)
    expect(await pushesFor('A broker replied')).toBe(1)
    // The dead session row is removed (by the next request that presents it, or by the nightly clean-up). The device stays.
    await runRetention(h.deps)
    expect((await sql`select count(*)::int as n from session where user_id = ${userId}`)[0]!.n).toBe(0)
    expect(await pushesFor('Is this you?')).toBe(1)

    // They sign in again and the app registers the device again by itself: still one device, one notification.
    const again = await h.signIn('nia@example.com')
    expect((await register(again)).status).toBe(200)
    expect(await pushesFor('Another question')).toBe(1)

    // Signing out is what ends it.
    expect((await h.callAs(again, 'POST', '/api/auth/sign-out', {})).status).toBe(200)
    expect((await h.callAs(again, 'GET', '/api/me')).status).toBe(401)
    expect(await pushesFor('After sign-out')).toBe(0)
    expect((await sql`select count(*)::int as n from push_tokens where user_id = ${userId}`)[0]!.n).toBe(0)
  })

  it('signing out on one device leaves the other device notified; a device registered before sessions were recorded is kept', async () => {
    const sql = h.deps.db.$client
    const phone = await h.signIn('odo@example.com')
    const userId = (await h.callAs<Me>(phone, 'GET', '/api/me')).json.user!.id
    const tablet = await h.signIn('odo@example.com')
    await h.callAs(phone, 'POST', '/api/push-token', { token: 'ExponentPushToken[odo-phone]', platform: 'ios' })
    await h.callAs(tablet, 'POST', '/api/push-token', { token: 'ExponentPushToken[odo-tablet]', platform: 'ios' })
    // As the rows of people who registered before this release look: no session recorded.
    await sql`insert into push_tokens (user_id, token, platform, session_id, created_at) values (${userId}, 'ExponentPushToken[odo-old]', 'android', null, 1)`

    expect((await h.callAs(phone, 'POST', '/api/auth/sign-out', {})).status).toBe(200)
    await runRetention(h.deps)
    expect((await h.deps.store.listPushTokens(userId)).map((t) => t.token).sort()).toEqual(['ExponentPushToken[odo-old]', 'ExponentPushToken[odo-tablet]'])
  })

  it('answers only pages of the app: a request from another site is refused before it does anything', async () => {
    const token = await h.signIn('omar@example.com')
    const evil = { origin: 'https://evil.example' }
    expect((await h.callAs(token, 'POST', '/api/agent/pause', undefined, evil)).json).toEqual({ error: 'forbidden_origin' })
    expect((await h.callAs<Me>(token, 'GET', '/api/me')).json.customer?.status).not.toBe('paused')
    // Native apps send no Origin at all.
    const res = await h.app.request('/api/me', { headers: { authorization: `Bearer ${token}` } })
    expect(res.status).toBe(200)
  })

  it('caps the size of a request body before reading it', async () => {
    const token = await h.signIn('pia@example.com')
    const big = JSON.stringify({ legalName: 'Pia Stone', jurisdiction: 'us-ca', padding: 'x'.repeat(MAX_BODY) })
    const res = await h.callAs(token, 'POST', '/api/onboarding/profile', JSON.parse(big))
    expect(res.status).toBe(413)
    expect(res.json).toEqual({ error: 'payload_too_large' })
    expect((await h.callAs<Me>(token, 'GET', '/api/me')).json.customer?.legalName ?? null).toBeNull()

    // Webhooks may be larger (an SNS notification is up to 256 KB), but not unbounded.
    const hook = (bytes: number) => h.app.request('/api/inbound/ses', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mails: [], pad: 'x'.repeat(bytes) }) })
    expect((await hook(MAX_BODY + 1000)).status).toBe(200)
    expect((await hook(MAX_WEBHOOK_BODY + 1000)).status).toBe(413)
  })
})

describe.skipIf(!DATABASE_URL)('rate limits on the routes that send email', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev', { env: { RATE_LIMIT_SIGN_IN_PER_IP: '5', RATE_LIMIT_SIGN_UPS_PER_IP: '2', RATE_LIMIT_EMAILS_PER_ADDRESS: '2', RATE_LIMIT_EMAILS_PER_LOGIN: '4' } })
  })
  afterAll(async () => {
    await h?.close()
  })
  const ask = (email: string, ip?: string) => h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email, callbackURL: `${ORIGIN}/` }, ip ? { 'x-forwarded-for': ip } : {})
  const sentTo = (email: string) => h.mail.outbox.filter((m) => m.to === email).length

  it('sign-in links: five to one address in 15 minutes, then 429 and no more email', async () => {
    for (let i = 0; i < 5; i++) expect((await ask('target@example.com')).status, `request ${i + 1}`).toBe(200)
    const sixth = await ask('target@example.com')
    expect(sixth.status).toBe(429)
    expect(sixth.json).toMatchObject({ error: 'rate_limited' })
    expect(Number(sixth.res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(sentTo('target@example.com')).toBe(5)
    // The address is what is counted, however it is written.
    expect((await ask('  TARGET@example.com')).status).toBe(429)
    expect((await ask('someone.else@example.com')).status).toBe(200)
  })

  it('sign-in links: a limit per network address, whatever the email addresses', async () => {
    const ip = '198.51.100.20'
    for (let i = 0; i < 5; i++) expect((await ask(`victim${i}@example.com`, ip)).status).toBe(200)
    expect((await ask('victim5@example.com', ip)).status).toBe(429)
    expect(sentTo('victim5@example.com')).toBe(0)
    expect((await ask('victim5@example.com', '198.51.100.21')).status).toBe(200)
  })

  it('new accounts: a limit per network address per day, and the person is told the real reason', async () => {
    const ip = '198.51.100.30'
    const open = async (email: string) => {
      const link = h.mail.lastTo(email)!.text.match(/https?:\/\/\S+/)![0]
      return h.app.request(link, { headers: { origin: ORIGIN, 'x-forwarded-for': ip } })
    }
    // Three people on one carrier address ask for a link while the address still has room (the limit here is 2).
    const asked = await Promise.all(['new1@example.com', 'new2@example.com', 'new3@example.com'].map((email) => ask(email, ip)))
    for (const a of asked) expect(a.status).toBe(200)
    expect((await open('new1@example.com')).headers.get('set-auth-token')).toBeTruthy()
    expect((await open('new2@example.com')).headers.get('set-auth-token')).toBeTruthy()
    // The third link was sent in good faith but the address is now full: no account, and the app is told why
    // (it used to be told nothing, and showed "that link has expired").
    const third = await open('new3@example.com')
    expect(third.headers.get('set-auth-token')).toBeNull()
    expect(third.status).toBe(302)
    expect(new URL(third.headers.get('location')!).searchParams.get('error')).toBe(TOO_MANY_SIGNUPS)
    const users = await h.deps.db.$client`select email from "user" where email like 'new%@example.com' order by email`
    expect(users.map((u) => u.email)).toEqual(['new1@example.com', 'new2@example.com'])

    // From now on a new person on that address gets no dead link: the email itself says what happened. The API's
    // answer is the same as for anyone, so it cannot be used to find out who has an account.
    const fourth = await ask('new4@example.com', ip)
    expect(fourth.status).toBe(200)
    expect(fourth.json).toEqual(asked[0]!.json)
    const notice = h.mail.lastTo('new4@example.com')!
    expect(notice.text).toMatch(/Too many new accounts were started from this network today/)
    expect(notice.text).not.toMatch(/https?:\/\//)
    // Someone who already has an account still gets a working link from the same address.
    expect((await ask('new1@example.com', ip)).status).toBe(200)
    expect((await open('new1@example.com')).headers.get('set-auth-token')).toBeTruthy()
    // Asking did not use up the count: another network address is unaffected.
    expect((await ask('new5@example.com', '198.51.100.31')).status).toBe(200)
    expect(h.mail.lastTo('new5@example.com')!.text).toMatch(/https?:\/\//)
  })

  it('confirmation emails: a limit per address and per login', async () => {
    const token = await h.signIn('quinn@example.com')
    await h.callAs(token, 'POST', '/api/onboarding/profile', { legalName: 'Quinn Ray', jurisdiction: 'us-ca' })
    const add = (address: string) => h.callAs(token, 'POST', '/api/onboarding/emails', { address })
    expect((await add('stranger@example.org')).status).toBe(200)
    expect((await add('stranger@example.org')).status).toBe(200)
    const third = await add('stranger@example.org')
    expect(third.status).toBe(429)
    expect(third.json).toMatchObject({ error: 'rate_limited' })
    expect(sentTo('stranger@example.org')).toBe(2)

    // Per login: four an hour here. Three are used (a refused request counts too, so hammering gains nothing).
    expect((await add('a@example.org')).status).toBe(200)
    expect((await add('b@example.org')).status).toBe(429)
    expect(sentTo('b@example.org')).toBe(0)
    // An address that is already confirmed sends nothing, so asking again is not counted or refused.
    expect((await add('quinn@example.com')).status).toBe(200)
  })
})

describe.skipIf(!DATABASE_URL)('scans: a limit per login in the hosted service', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('cloud', {
      browser: noBrowser,
      env: { BETTER_AUTH_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), WAITLIST_MODE: 'off', ALLOW_OPEN_BETA: '1', COMPANY_POSTAL_ADDRESS: 'Example Labs LLC, 1 Example Street, Springfield, OH 45501', RATE_LIMIT_SCANS_PER_LOGIN: '2', PEOPLE_SEARCH_AI: 'off' },
    })
  })
  afterAll(async () => {
    await h?.close()
  })

  it('counts every scan a login starts, on any profile it manages', async () => {
    const token = await h.signIn('rosa@example.com')
    await h.callAs(token, 'POST', '/api/onboarding/profile', { legalName: 'Rosa Diaz', jurisdiction: 'us-ca', city: 'Fresno', region: 'CA' })
    const scan = () => h.callAs(token, 'POST', '/api/people-search/scan')
    expect((await scan()).status).toBe(200)
    // The second is this profile's own daily limit (people-search.ts); it still counts toward the login's.
    expect((await scan()).json).toMatchObject({ error: expect.stringMatching(/scan_running|scan_rate_limited/) })
    const third = await scan()
    expect(third.status).toBe(429)
    expect(third.json).toMatchObject({ error: 'rate_limited' })
  })
})

describe.skipIf(!DATABASE_URL)('self mode: only this computer may talk to the API', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('self')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('refuses a request addressed to any other host name (DNS rebinding)', async () => {
    // With the local token, so that only the Host name decides (local-guard.ts checks the name first).
    const as = (host: string) => h.app.request('/api/me', { headers: { host, authorization: `Bearer ${SELF_TOKEN}` } })
    expect((await as('attacker.example')).status).toBe(403)
    expect((await as('attacker.example:8787')).status).toBe(403)
    for (const host of ['localhost:8787', '127.0.0.1:8787', 'localhost']) expect((await as(host)).status, host).toBe(200)
  })

  it('refuses a request sent by a page of another site, or of another device on the network', async () => {
    for (const origin of ['https://evil.example', 'http://192.168.1.50:8081', 'http://10.0.0.7:8081']) {
      const res = await h.app.request('/api/agent/pause', { method: 'POST', headers: { origin, 'content-type': 'text/plain' }, body: '{}' })
      expect(res.status, origin).toBe(403)
      // ...and CORS gives such a page nothing to read either.
      const read = await h.app.request('/api/me', { headers: { origin } })
      expect(read.headers.get('access-control-allow-origin'), origin).toBeNull()
    }
    expect((await h.call<Me>('GET', '/api/me')).json.customer?.status).not.toBe('paused')
    // The app itself, on this computer.
    expect((await h.app.request('/api/me', { headers: { origin: 'http://localhost:8081', authorization: `Bearer ${SELF_TOKEN}` } })).status).toBe(200)
    // And without the local token even this computer's own pages get nothing.
    expect((await h.app.request('/api/me', { headers: { origin: 'http://localhost:8081' } })).status).toBe(401)
  })
})

describe('env', () => {
  it('a production image without MODE refuses to start (it would otherwise run on the built-in dev secret and key)', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/MODE must be set/)
    expect(loadEnv({ NODE_ENV: 'production', MODE: 'dev' }).mode).toBe('dev')
    expect(loadEnv({}).mode).toBe('dev')
  })

  it('self mode listens on this computer only, unless HOST says otherwise (inside Docker)', () => {
    // (A key is given so loading the settings does not write a new key file into the working folder.)
    const self = { MODE: 'self', ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') }
    expect(loadEnv(self).hostname).toBe('127.0.0.1')
    expect(loadEnv({ ...self, HOST: '0.0.0.0' }).hostname).toBe('0.0.0.0')
    expect(loadEnv({ MODE: 'dev' }).hostname).toBe('0.0.0.0')
  })

  it('reads the operator settings', () => {
    const env = loadEnv({ MODE: 'dev', OPERATOR_EMAIL: ' ops@example.com ', OUTBOUND_PAUSED: '1', RETENTION_REJECTED_LISTING_DAYS: '3', RETENTION_RESULTS_SCREENSHOT_DAYS: 'forever' })
    expect(env).toMatchObject({ operatorEmail: 'ops@example.com', outboundPaused: true, retention: { rejectedListingDays: 3, resultsScreenshotDays: 30 } })
    expect(loadEnv({ MODE: 'dev' })).toMatchObject({ operatorEmail: null, outboundPaused: false, retention: { rejectedListingDays: 7, resultsScreenshotDays: 30 } })
  })
})
