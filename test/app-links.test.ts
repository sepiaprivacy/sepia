// Which web addresses the installed app opens. The list lives in packages/contracts; Apple reads it from the web server
// (deploy/Caddyfile), Android from the app itself (app.json). One that leads to no page would open the app on "not found".

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_LINK_PATHS } from '../packages/contracts/src/index.ts'

const APP = join(import.meta.dirname, '../apps/app')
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
  const apple = served('apple-app-site-association', { APPLE_TEAM_ID: 'ABCDE12345' }).applinks.details[0] as { appIDs: string[]; components: { '/': string; '?'?: Record<string, string>; exclude?: boolean }[] }
  const listed = apple.components.filter((c) => !c.exclude).map((c) => c['/'])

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

  it('leaves a link with an access code in the browser on an iPhone, where the app may not take one', () => {
    // The first component that matches decides, so this one has to be the first, and it has to match every page.
    // https://developer.apple.com/documentation/bundleresources/applinks
    expect(apple.components[0]).toEqual({ '/': '*', '?': { code: '*' }, exclude: true })
    expect(apple.components.filter((c) => c.exclude)).toHaveLength(1)
  })

  it('leads to a page the app has', () => {
    const page = (path: string) => ['', '(tabs)/'].some((dir) => existsSync(join(APP, 'app', `${dir}${path.slice(1)}.tsx`)))
    for (const p of APP_LINK_PATHS) {
      if (p === '/request') expect(page('/requests') && page('/request/[ref]')).toBe(true)
      else expect(page(p) || page(`${p}[id]`) || page(`${p}[listingId]`), p).toBe(true)
    }
  })

  it('leaves the pages that belong to the browser there', () => {
    // A sign-in that began in the browser must end in it, or neither is signed in.
    for (const path of ['/auth/callback', '/email-confirmed', '/shared', '/sign-in', '/']) expect(listed.some((c) => matches(c, path)), path).toBe(false)
    expect(listed.some((c) => matches(c, '/auth/open'))).toBe(true)
    expect(listed.some((c) => matches(c, '/request/req-1a2b3c4d'))).toBe(true)
  })
})

// A browser that keeps the page keeps the whole old app, because the page names the files of one release.
describe('a new release shows at once', () => {
  for (const file of ['Caddyfile', 'Caddyfile.local']) {
    it(`${file}: the page is checked on every visit, and only files named by their content are kept`, () => {
      const text = readFileSync(join(APP, '../../deploy', file), 'utf8')
      expect(text).toMatch(/@page not path \/_expo\/static\/\* \/assets\/\*\n\s*header @page Cache-Control "no-cache"/)
      expect(text).toMatch(/@immutable path \/_expo\/static\/\* \/assets\/\*\n\s*header @immutable Cache-Control "public, max-age=31536000, immutable"/)
    })
  }
})
