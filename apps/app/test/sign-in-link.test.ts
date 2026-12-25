// A sign-in link asked for in the phone app: how it gets from a browser into the app, and what the app says when it did
// not work. The API's half is in apps/api/test/phone-app.test.ts.

import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../src/lib/secure', () => ({ secureStore: {} }))
vi.mock('expo-linking', () => ({ createURL: (path: string, o: { queryParams?: Record<string, string> }) => `sepiaprivacy://${path}${o.queryParams ? `?${new URLSearchParams(o.queryParams)}` : ''}` }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.2.3', nativeBuildVersion: '45' }))
vi.mock('better-auth/react', () => ({ createAuthClient: () => ({}) }))
vi.mock('better-auth/client/plugins', () => ({ magicLinkClient: () => ({}) }))
vi.mock('@better-auth/expo/client', () => ({ expoClient: () => ({}), storageAdapter: () => ({}) }))

const { appSignInURL, signInFailure } = await import('../src/auth/client')
const { appHeaders } = await import('../src/lib/version')

describe('a sign-in link in the app', () => {
  it('goes from a browser on the phone to the same page of the app, with its token', () => {
    const url = new URL(appSignInURL('a+b/c', '/invite?token=x'))
    expect(url.protocol).toBe('sepiaprivacy:')
    expect(url.pathname).toBe('/auth/open')
    expect(url.searchParams.get('token')).toBe('a+b/c')
    expect(url.searchParams.get('next')).toBe('/invite?token=x')
  })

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
