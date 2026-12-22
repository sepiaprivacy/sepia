// Self mode has no sign-in, so the API must tell its own app from any other caller (src/local-guard.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Me } from '@sepia/contracts'
import { hostnameOf, localHostAllowed } from '../src/local-guard.ts'
import { DATABASE_URL, SELF_TOKEN, setup, type Harness } from './helpers.ts'

const APP = 'http://localhost:8081'
const auth = { authorization: `Bearer ${SELF_TOKEN}` }

describe('local guard: which hosts count as this computer', () => {
  it('reads the host out of a Host header', () => {
    expect(hostnameOf('localhost:8787')).toBe('localhost')
    expect(hostnameOf('LOCALHOST')).toBe('localhost')
    expect(hostnameOf('[::1]:8787')).toBe('[::1]')
    expect(hostnameOf('evil.example:8787')).toBe('evil.example')
  })

  it('allows loopback names and the host in PUBLIC_URL, nothing else', () => {
    const env = { publicUrl: 'http://sepia.home.example:8787' }
    for (const host of ['localhost:8787', '127.0.0.1:8787', '[::1]:8787', 'localhost', 'sepia.home.example:8787']) expect(localHostAllowed(env, host), host).toBe(true)
    for (const host of ['evil.example:8787', 'localhost.evil.example', '127.0.0.1.evil.example:8787', '192.168.1.20:8787', '', undefined]) expect(localHostAllowed(env, host), String(host)).toBe(false)
  })
})

describe.skipIf(!DATABASE_URL)('local guard: self mode', () => {
  let h: Harness
  /** A request exactly as given: no token, origin or content type unless the test adds one. */
  const raw = (url: string, init: RequestInit = {}) => h.app.request(url, init)

  beforeAll(async () => {
    h = await setup('self')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('refuses a request without the local token, and one with a wrong token', async () => {
    for (const headers of <Record<string, string>[]>[{}, { authorization: 'Bearer wrong' }, { authorization: `Basic ${SELF_TOKEN}` }, { authorization: `Bearer ${SELF_TOKEN}x` }]) {
      const res = await raw('/api/me', { headers })
      expect(res.status).toBe(401)
      expect(await res.json()).toMatchObject({ error: 'local_token_required' })
    }
    expect((await raw('/api/me', { headers: auth })).status).toBe(200)
  })

  it('a page on another site cannot change anything, with or without a pre-check', async () => {
    // The request a hostile page can send without the browser asking first: a form-style POST with a JSON body.
    const body = JSON.stringify({ legalName: 'Mallory Changed', jurisdiction: 'us-ca' })
    const simple = await raw('/api/onboarding/profile', { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example' }, body })
    expect(simple.status).toBe(403)
    expect(await simple.json()).toMatchObject({ error: 'origin_not_allowed' })
    // Even if it somehow had the token, its origin gives it away.
    expect((await raw('/api/onboarding/profile', { method: 'POST', headers: { ...auth, 'content-type': 'application/json', origin: 'https://evil.example' }, body })).status).toBe(403)
    // No Origin at all (an old browser, a plain form): still no token.
    expect((await raw('/api/onboarding/profile', { method: 'POST', headers: { 'content-type': 'text/plain' }, body })).status).toBe(401)
    // Routes that need no body are just as closed.
    expect((await raw('/api/agent/pause', { method: 'POST', headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect((await raw('/api/account/export', { headers: { origin: 'null' } })).status).toBe(403)
    expect((await h.call<Me>('GET', '/api/me')).json.customer?.legalName).toBeNull()

    const preflight = await raw('/api/onboarding/profile', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type' } })
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('another device on the home network is not the app', async () => {
    for (const origin of ['http://192.168.1.20:8081', 'http://10.0.0.7:8081', 'exp://']) {
      expect((await raw('/api/me', { headers: { ...auth, origin } })).status, origin).toBe(403)
    }
    for (const origin of [APP, 'http://127.0.0.1:8081', 'http://localhost:19006']) {
      expect((await raw('/api/me', { headers: { ...auth, origin } })).status, origin).toBe(200)
    }
  })

  it('refuses a request addressed to any other host name (DNS rebinding)', async () => {
    const res = await raw('http://evil.example:8787/api/me', { headers: auth })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'host_not_allowed' })
    expect((await raw('http://evil.example:8787/api/health')).status).toBe(403)
    expect((await raw('http://evil.example:8787/api/account/export', { headers: auth })).status).toBe(403)
    for (const host of ['127.0.0.1:8787', '[::1]:8787', 'localhost:8787']) expect((await raw(`http://${host}/api/me`, { headers: auth })).status, host).toBe(200)
  })

  it('the health probe and the confirmation link need no token', async () => {
    expect((await raw('/api/health')).status).toBe(200)
    const confirm = await raw('/api/emails/confirm?token=nope')
    expect(confirm.status).toBe(302)
    expect(confirm.headers.get('location')).toBe('http://localhost:8081/email-confirmed?status=invalid')
  })

  it('the mailbox Sepia sends from needs no confirmation link; any other address gets one from that mailbox', async () => {
    await h.call('POST', '/api/onboarding/profile', { legalName: 'Jordan Lee', jurisdiction: 'us-ca' })
    const me = (await h.call<Me>('POST', '/api/onboarding/emails', { address: 'Me@Example.com' })).json
    expect(me.customer?.knownEmails).toEqual([{ address: 'me@example.com', letters: true, verifiedAt: expect.any(Number) }])
    expect(h.mail.outbox).toEqual([])
    expect(me.customer?.onboardingStep).toBe('approve')
  })
})

describe.skipIf(!DATABASE_URL)('local guard: off outside self mode', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev')
  })
  afterAll(async () => {
    await h?.close()
  })

  it('dev mode keeps its own sign-in and is not host-checked', async () => {
    expect(h.deps.env.selfApiToken).toBeNull()
    expect((await h.app.request('http://api.internal:8787/api/health')).status).toBe(200)
    expect((await h.app.request('/api/me')).status).toBe(401)
    expect(await (await h.app.request('/api/me')).json()).toEqual({ error: 'unauthorized' })
  })
})
