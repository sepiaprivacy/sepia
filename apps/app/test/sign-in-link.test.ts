// A sign-in link asked for in the phone app: how it gets from a browser into the app, which links the app trusts by itself,
// and what it says when one did not work. The API's half is in apps/api/test/phone-app.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = new Map<string, unknown>()
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../src/lib/secure', () => ({ secureStore: {} }))
vi.mock('../src/lib/storage', () => ({ kv: { get: async (k: string) => disk.get(k) ?? null, set: async (k: string, v: unknown) => void disk.set(k, v), remove: async (k: string) => void disk.delete(k) } }))
vi.mock('expo-linking', () => ({ createURL: (path: string, o: { queryParams?: Record<string, string> }) => `sepiaprivacy://${path}${o.queryParams ? `?${new URLSearchParams(o.queryParams)}` : ''}` }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.2.3', nativeBuildVersion: '45' }))
vi.mock('better-auth/react', () => ({ createAuthClient: () => ({}) }))
vi.mock('better-auth/client/plugins', () => ({ magicLinkClient: () => ({}) }))
vi.mock('@better-auth/expo/client', () => ({ expoClient: () => ({}), storageAdapter: () => ({}) }))

const { appSignInURL, authCallbackURL, signInFailure } = await import('../src/auth/client')
const { memory } = await import('../src/auth/memory')
const { appHeaders } = await import('../src/lib/version')

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_3 like Mac OS X) AppleWebKit/605.1.15 Version/26.3 Mobile/15E148 Safari/604.1'
const PIXEL = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36'
const link = { token: 'a+b/c', next: '/invite?token=x', ask: 'f00d' }

describe('from a browser into the app', () => {
  it('on Android the address names our app, so no other one can take the token', () => {
    const url = appSignInURL(link, PIXEL)!
    const [, query, intent] = url.match(/^intent:\/\/\/auth\/open\?(.+)#Intent;(.+);end$/)!
    expect(intent!.split(';')).toEqual(['scheme=sepiaprivacy', 'package=com.sepiaprivacy.app'])
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual(link)
    // Nothing in the token can end the query and write an intent of its own.
    expect(appSignInURL({ ...link, token: 'x#Intent;package=evil;end' }, PIXEL)!.match(/#Intent/g)).toHaveLength(1)
  })

  it('nowhere else is there such a way: an address of our scheme would hand the account to whichever app claims it', () => {
    for (const agent of [IPHONE, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) Safari/605.1.15', '']) expect(appSignInURL(link, agent)).toBeNull()
  })
})

describe('which link signs this phone in without asking', () => {
  let n = 0
  const make = () => `value-${++n}`
  beforeEach(() => {
    disk.clear()
    n = 0
  })

  it('only the one of its own request, for as long as links work', async () => {
    const ask = await memory.askForLink(make)
    expect(new URL(authCallbackURL('/invite?token=x', ask)).searchParams.get('ask')).toBe(ask)
    expect(await memory.isOwnLink(ask)).toBe(true)
    // Right after a request, somebody else's link comes in: with no value, or with one of their own.
    for (const theirs of [null, undefined, '', 'value-9']) expect(await memory.isOwnLink(theirs)).toBe(false)
    vi.useFakeTimers({ now: Date.now() + 16 * 60_000 })
    try {
      expect(await memory.isOwnLink(ask)).toBe(false)
      // The next request does not take up an old value.
      expect(await memory.askForLink(make)).not.toBe(ask)
    } finally {
      vi.useRealTimers()
    }
  })

  it('"Send it again" keeps the first email good too, and once signed in no link is expected', async () => {
    const ask = await memory.askForLink(make)
    expect(await memory.askForLink(make)).toBe(ask)
    await memory.forgetLink()
    expect(await memory.isOwnLink(ask)).toBe(false)
  })

  it('a phone that never asked trusts none, also not an empty one', async () => {
    expect(await memory.isOwnLink('')).toBe(false)
    disk.set('sepia.linkAsked', Date.now()) // what an earlier build kept
    expect(await memory.isOwnLink(String(Date.now()))).toBe(false)
  })
})

describe('what is said and sent', () => {
  it('says a link is used up only when the server said so', () => {
    expect(signInFailure(404, 'https://api.example.com/?error=INVALID_TOKEN')).toBe('expired')
    expect(signInFailure(404, 'https://api.example.com/?error=too_many_signups&error_description=x')).toBe('too_many')
    expect(signInFailure(0, '')).toBe('offline')
    expect(signInFailure(503, 'https://api.example.com/api/auth/magic-link/verify')).toBe('offline')
  })

  it('tells the API which version it is', () => {
    expect(appHeaders).toEqual({ 'x-sepia-app': 'ios/1.2.3+45' })
  })
})
