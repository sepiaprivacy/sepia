// Which web addresses the installed app opens. The list lives in packages/contracts; Apple reads it from the web server
// (deploy/Caddyfile), Android from the app itself (app.json). One that leads to no page would open the app on "not found".

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { APP_LINK_PATHS } from '@sepia/contracts'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-secure-store', () => ({}))
vi.mock('expo-linking', () => ({ createURL: (path: string, o: { queryParams?: Record<string, string> }) => `sepiaprivacy://${path}${o.queryParams ? `?${new URLSearchParams(o.queryParams)}` : ''}` }))
vi.mock('expo-application', () => ({ nativeApplicationVersion: '1.2.3', nativeBuildVersion: '45' }))
vi.mock('better-auth/react', () => ({ createAuthClient: () => ({}) }))
vi.mock('better-auth/client/plugins', () => ({ magicLinkClient: () => ({}) }))
vi.mock('@better-auth/expo/client', () => ({ expoClient: () => ({}), storageAdapter: () => ({}) }))

const { appSignInURL, signInFailure } = await import('../src/auth/client')
const { appHeaders } = await import('../src/lib/version')

const APP = join(import.meta.dirname, '..')
const caddy = readFileSync(join(APP, '../../deploy/Caddyfile'), 'utf8')
const { expo } = JSON.parse(readFileSync(join(APP, 'app.json'), 'utf8')) as { expo: { scheme: string; ios: { bundleIdentifier: string; associatedDomains: string[] }; android: { package: string; intentFilters: { autoVerify: boolean; data: { scheme: string; host: string; pathPrefix: string }[] }[] } } }

/** The body the web server answers with, as JSON, with the operator's values filled in. */
const served = (file: string, values: Record<string, string>) => {
  const body = caddy.match(new RegExp(`path /\\.well-known/${file}[\\s\\S]*?respond \`([^\`]+)\``))![1]!
  return JSON.parse(body.replace(/\{\$(\w+):\}/g, (_, name: string) => values[name]!))
}
/** A path the web server lists: `/request*` means anything that starts with /request, `/home` only itself. */
const matches = (component: string, path: string) => (component.endsWith('*') ? path.startsWith(component.slice(0, -1)) : path === component)

describe('links that open the installed app', () => {
  const apple = served('apple-app-site-association', { APPLE_TEAM_ID: 'ABCDE12345' }).applinks.details[0] as { appIDs: string[]; components: { '/': string }[] }
  const listed = apple.components.map((c) => c['/'])

  it('names our app on both platforms', () => {
    expect(apple.appIDs).toEqual([`ABCDE12345.${expo.ios.bundleIdentifier}`])
    const google = served('assetlinks.json', { ANDROID_CERT_SHA256: 'AA:BB' })
    expect(google[0].target).toEqual({ namespace: 'android_app', package_name: expo.android.package, sha256_cert_fingerprints: ['AA:BB'] })
  })

  it('has the same paths in the contract, on the web server and in the Android app', () => {
    expect(listed.map((p) => p.replace(/\*$/, ''))).toEqual([...APP_LINK_PATHS])
    const filter = expo.android.intentFilters[0]!
    expect(filter.autoVerify).toBe(true)
    expect(filter.data.map((d) => d.pathPrefix)).toEqual([...APP_LINK_PATHS])
    expect(new Set(filter.data.map((d) => `applinks:${d.host}`))).toEqual(new Set(expo.ios.associatedDomains))
  })

  it('leads to a page the app has', () => {
    const page = (path: string) => ['', '(tabs)/'].some((dir) => existsSync(join(APP, 'app', `${dir}${path.slice(1)}.tsx`)))
    for (const p of APP_LINK_PATHS) {
      if (p === '/request') expect(page('/requests') && page('/request/[ref]')).toBe(true)
      else expect(page(p) || page(`${p}[id]`), p).toBe(true)
    }
  })

  it('leaves the pages that belong to the browser there', () => {
    // A sign-in that began in the browser must end in it, or neither is signed in.
    for (const path of ['/auth/callback', '/email-confirmed', '/shared', '/sign-in', '/']) expect(listed.some((c) => matches(c, path)), path).toBe(false)
    expect(listed.some((c) => matches(c, '/auth/open'))).toBe(true)
    expect(listed.some((c) => matches(c, '/request/req-1a2b3c4d'))).toBe(true)
  })
})

describe('a sign-in link in the app', () => {
  it('goes from a browser on the phone to the same page of the app, with its token', () => {
    const url = new URL(appSignInURL('a+b/c', '/invite?token=x'))
    expect(url.protocol).toBe(`${expo.scheme}:`)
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
