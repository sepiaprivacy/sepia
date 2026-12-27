// What the API does for the iPhone and Android apps and for nobody else: the address in a sign-in email they asked for,
// and "this version is too old". The web app in people's browsers must notice nothing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APP_HEADER, type Me } from '@sepia/contracts'
import { appStatus, readAppVersion } from '../src/app-version.ts'
import { signInLink } from '../src/auth.ts'
import { loadEnv } from '../src/env.ts'
import { DATABASE_URL, setup, type Harness } from './helpers.ts'

const WEB = 'http://localhost:8081'

describe('the address in a sign-in email', () => {
  const verify = (callback: string) => `https://api.example.com/api/auth/magic-link/verify?token=abc&callbackURL=${encodeURIComponent(callback)}`

  it('is the one Better Auth made when the web app asked', () => {
    const url = verify('https://app.example.com/auth/callback?next=%2Ffamily')
    expect(signInLink(url, 'https://app.example.com')).toBe(url)
  })

  it('is a page of the web app when the phone app asked, with the token and where to go on', () => {
    expect(signInLink(verify('sepiaprivacy:///auth/callback'), 'https://app.example.com')).toBe('https://app.example.com/auth/open?token=abc')
    const link = new URL(signInLink(verify('sepiaprivacy:///auth/callback?next=%2Finvite%3Ftoken%3Dx%26y'), 'https://app.example.com'))
    expect(link.searchParams.get('next')).toBe('/invite?token=x&y')
    // The app's own value comes back, so that it knows its own request (apps/app/src/auth/memory.ts).
    expect(new URL(signInLink(verify('sepiaprivacy:///auth/callback?ask=f00d&next=%2Ffamily'), 'https://app.example.com')).search).toBe('?token=abc&ask=f00d&next=%2Ffamily')
    // Never the app's scheme: a mail app shows such an address as dead text.
    expect(link.href).not.toContain('sepiaprivacy:')
  })
})

describe('which app versions the API answers', () => {
  const env = (ios: string | null) => ({ appMinVersion: { ios, android: null }, appStoreUrl: { ios: 'https://apps.apple.com/app/id1', android: null } })

  it('compares numbers, not text', () => {
    const ok = (min: string | null, app: string) => appStatus(env(min), app).supported
    expect(ok('1.2.0', 'ios/1.2.0+3')).toBe(true)
    expect(ok('1.2.0', 'ios/1.10.0+3')).toBe(true)
    expect(ok('1.2.0', 'ios/2.0.0')).toBe(true)
    expect(ok('1.2.0', 'ios/1.1.9+900')).toBe(false)
    expect(ok('1.2.1', 'ios/1.2')).toBe(false)
    expect(ok(null, 'ios/0.0.1')).toBe(true)
    // The other platform has its own minimum.
    expect(ok('9.0.0', 'android/1.0.0+1')).toBe(true)
  })

  it('never locks out what it cannot read', () => {
    for (const h of [undefined, '', 'web', 'ios', 'ios/latest', 'windows/1.0.0', 'ios/1.0.0; x']) {
      expect(readAppVersion(h)).toBeNull()
      expect(appStatus(env('9.0.0'), h)).toEqual({ supported: true, storeUrl: null })
    }
  })

  it('refuses a minimum that is not a version at start-up', () => {
    expect(loadEnv({ MODE: 'dev', APP_MIN_VERSION_IOS: '1.2.0' }).appMinVersion).toEqual({ ios: '1.2.0', android: null })
    expect(() => loadEnv({ MODE: 'dev', APP_MIN_VERSION_ANDROID: 'v2' })).toThrow(/APP_MIN_VERSION_ANDROID/)
  })
})

describe.skipIf(!DATABASE_URL)('the phone app against the API', () => {
  let h: Harness
  beforeAll(async () => {
    h = await setup('dev', { env: { APP_MIN_VERSION_IOS: '1.2.0', APP_STORE_URL: 'https://apps.apple.com/app/id1' } })
  })
  afterAll(async () => {
    await h?.close()
  })
  const app = { origin: '', 'expo-origin': 'sepiaprivacy://', [APP_HEADER]: 'ios/1.2.0+1' }

  it('signs in with the token of the link: the session is in the answer, never in an address', async () => {
    const email = 'phone@example.com'
    const callbackURL = 'sepiaprivacy:///auth/callback'
    const asked = await h.app.request('/api/auth/sign-in/magic-link', { method: 'POST', headers: { 'content-type': 'application/json', 'expo-origin': 'sepiaprivacy://' }, body: JSON.stringify({ email, callbackURL, newUserCallbackURL: callbackURL }) })
    expect(asked.status).toBe(200)
    const link = new URL(h.mail.lastTo(email)!.text.match(/https?:\/\/\S+/)![0])
    expect(link.origin + link.pathname).toBe(`${WEB}/auth/open`)

    const verify = `/api/auth/magic-link/verify?token=${link.searchParams.get('token')}`
    const ok = await h.app.request(verify, { headers: { 'expo-origin': 'sepiaprivacy://', [APP_HEADER]: 'ios/1.2.0+1' } })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('location')).toBeNull()
    const cookie = ok.headers.get('set-cookie')!.split(';')[0]!
    expect(((await (await h.app.request('/api/me', { headers: { cookie } })).json()) as Me).user?.email).toBe(email)

    // Once: the second try is told why, in the address the app reads it from (src/auth/client.ts signInFailure).
    const again = await h.app.request(verify, { headers: { 'expo-origin': 'sepiaprivacy://' } })
    expect(again.status).toBe(302)
    expect(again.headers.get('location')).toContain('error=INVALID_TOKEN')
  })

  it('signs a browser in with the same link, the way a link asked for on the web does', async () => {
    const email = 'elsewhere@example.com'
    await h.callAs(null, 'POST', '/api/auth/sign-in/magic-link', { email, callbackURL: 'sepiaprivacy:///auth/callback' })
    const token = new URL(h.mail.lastTo(email)!.text.match(/https?:\/\/\S+/)![0]).searchParams.get('token')
    const res = await h.app.request(`/api/auth/magic-link/verify?token=${token}&callbackURL=${encodeURIComponent(`${WEB}/auth/callback`)}`)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(`${WEB}/auth/callback`)
    expect(res.headers.get('set-cookie')).toContain('session_token')
  })

  it('lets no phone or browser keep an answer: a cached one would hold the session cookie too', async () => {
    const token = await h.signIn('kept@example.com')
    h.setToken(null)
    for (const path of ['/api/me', '/api/dashboard', '/api/billing/me', '/api/people-search', '/api/authorization', '/api/messages', '/api/account/sessions', '/api/auth/get-session', '/api/nothing-here']) {
      expect((await h.callAs(token, 'GET', path)).res.headers.get('cache-control'), path).toMatch(/no-store/)
    }
    expect((await h.callAs(null, 'GET', '/api/me')).res.headers.get('cache-control')).toBe('no-store')
    // A route that says how long keeps its word. Pictures: people-search.test.ts and dev.test.ts.
    expect((await h.callAs(null, 'GET', '/api/waitlist/status')).res.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('tells an old app to update, on every route, and says so before anyone signs in', async () => {
    const old = { [APP_HEADER]: 'ios/1.1.0+7' }
    const status = await h.callAs(null, 'GET', '/api/app/status', undefined, old)
    expect(status.json).toEqual({ supported: false, storeUrl: 'https://apps.apple.com/app/id1' })
    for (const [method, path] of [['GET', '/api/me'], ['GET', '/api/waitlist/status'], ['POST', '/api/auth/sign-in/magic-link']] as const) {
      const res = await h.callAs(null, method, path, method === 'POST' ? {} : undefined, old)
      expect(res.status, path).toBe(426)
      expect(res.json).toMatchObject({ error: 'app_outdated', storeUrl: 'https://apps.apple.com/app/id1' })
    }
    expect((await h.callAs(null, 'GET', '/api/me', undefined, { [APP_HEADER]: app[APP_HEADER]! })).status).toBe(401)
  })

  it('asks nothing of the web app, which sends no version', async () => {
    expect((await h.callAs(null, 'GET', '/api/app/status')).json).toEqual({ supported: true, storeUrl: null })
    expect((await h.callAs(null, 'GET', '/api/waitlist/status')).status).toBe(200)
  })
})
