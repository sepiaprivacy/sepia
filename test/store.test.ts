// What the App Store and Google Play are told about the app (apps/app/store) is held here to the code and to the stores'
// own limits, so a change that makes an answer untrue fails before a reviewer or a customer finds it.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brand, PLANS } from '../packages/brand/src/index.ts'
import { PERSONAL_FIELD_IDS, personalFields } from '../packages/core/src/index.ts'
import { fieldSites } from '../packages/broker-data/src/people-search.ts'
import { encrypted, notEncrypted, recipients } from '../apps/site/src/lib/security'
import { AGREE_TO_SHARE, AI_SHARING } from '../apps/app/src/lib/sharing.ts'
import { privacyAnswers, readPrivacy } from '../apps/app/scripts/store-privacy.mjs'
import { LINES } from '../apps/app/store/screenshots/frame.mjs'

const APP = join(import.meta.dirname, '../apps/app')
const REPO = join(import.meta.dirname, '..')
const STORE = join(APP, 'store')
const read = (path: string) => readFileSync(join(STORE, path), 'utf8')
const require = createRequire(import.meta.url)
const { expo } = JSON.parse(readFileSync(join(APP, 'app.json'), 'utf8'))
const appConfig = require('../apps/app/app.config.js') as (o: { config: typeof expo }) => typeof expo
const listing = JSON.parse(read('apple.json')).apple
const en = listing.info['en-US'] as Record<string, string> & { keywords: string[] }
const google = { title: read('google/en-US/title.txt').trim(), short: read('google/en-US/short_description.txt').trim(), full: read('google/en-US/full_description.txt').trim(), news: read('google/en-US/changelogs/default.txt').trim() }
const notes = read('apple-review-notes.txt').trim()
const everyWord = [...Object.values(en).flat(), ...Object.values(google), notes, read('google/app-access.txt')]

interface DataType { id: string; fields: string[]; apple: { type: string; purposes: string[] }; google: { label: string; purposes: string[]; shared: boolean; optional: boolean } }
const privacy = readPrivacy() as { tracking: boolean; types: DataType[]; stored: Record<string, string[]>; recipients: Record<string, string>; requiredReasonApis: Record<string, string[]> }

afterEach(() => vi.unstubAllEnvs())

describe('the privacy answers', () => {
  const byField = new Map(privacy.types.flatMap((t) => t.fields.map((f) => [f, t] as const)))
  const fields = personalFields(fieldSites())

  it('cover every detail the app asks for (packages/core/src/fields.ts), once', () => {
    expect([...byField.keys()].sort()).toEqual([...PERSONAL_FIELD_IDS].sort())
    expect(privacy.types.flatMap((t) => t.fields)).toHaveLength(PERSONAL_FIELD_IDS.length)
  })

  it('say "shared" exactly where a detail goes to a broker or a site, and "required" where the app insists', () => {
    for (const t of privacy.types.filter((t) => t.fields.length)) {
      const own = t.fields.map((f) => fields[f as keyof typeof fields])
      const outside = own.some((f) => f.usedFor.some((u) => u === 'letters' || u === 'search' || u === 'opt_out_forms') && f.sentTo.length > 0)
      expect(t.google.shared, t.id).toBe(outside)
      // An address to sign in with is always needed, whatever the profile's own addresses are.
      expect(t.google.optional, t.id).toBe(t.id !== 'email' && own.every((f) => !f.required))
    }
  })

  it('name marketing for the one detail that is used for it, and no other', () => {
    for (const t of privacy.types) {
      const marketing = t.fields.some((f) => fields[f as keyof typeof fields].usedFor.includes('product_updates'))
      expect(t.apple.purposes.includes('DeveloperAdvertising'), t.id).toBe(marketing)
      expect(t.google.purposes.includes('Developer communications'), t.id).toBe(marketing)
    }
  })

  it('place everything the security page says is stored, and everybody it says receives data', () => {
    const ids = new Set(privacy.types.map((t) => t.id))
    for (const { what } of [...encrypted, ...notEncrypted]) {
      const hits = Object.entries(privacy.stored).filter(([start]) => what.startsWith(start))
      expect(hits, `say in store/privacy.json what this is: ${what}`).toHaveLength(1)
      for (const id of hits[0]![1]) expect(ids.has(id), id).toBe(true)
    }
    for (const { who } of recipients) expect(Object.keys(privacy.recipients).filter((start) => who.startsWith(start)).length, `say in store/privacy.json what they are: ${who}`).toBeGreaterThan(0)
  })

  it('are the ones written out for the two forms (run node apps/app/scripts/store-privacy.mjs)', () => {
    expect(read('privacy.md')).toBe(privacyAnswers(privacy))
  })

  it('are the iPhone app’s privacy manifest', () => {
    const m = appConfig({ config: expo }).ios.privacyManifests
    expect(m.NSPrivacyTracking).toBe(false)
    expect(m.NSPrivacyTrackingDomains).toEqual([])
    expect(m.NSPrivacyCollectedDataTypes.map((d: { NSPrivacyCollectedDataType: string }) => d.NSPrivacyCollectedDataType)).toEqual(privacy.types.map((t) => `NSPrivacyCollectedDataType${t.apple.type}`))
    // Apple's own words for them: a misspelled one is refused at upload.
    const TYPES = ['Name', 'EmailAddress', 'PhoneNumber', 'CoarseLocation', 'OtherDataTypes', 'EmailsOrTextMessages', 'OtherUserContent', 'UserID', 'DeviceID', 'PurchaseHistory']
    for (const t of privacy.types) expect(TYPES).toContain(t.apple.type)
    for (const p of privacy.types.flatMap((t) => t.apple.purposes)) expect(['AppFunctionality', 'Analytics', 'DeveloperAdvertising']).toContain(p)
  })

  it('repeat every reason the libraries in the app give for an API Apple asks about', () => {
    const used = Object.keys(JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).dependencies).filter((d) => existsSync(join(APP, 'node_modules', d, 'ios')) || d === 'react-native')
    const manifests = used.flatMap((d) => {
      const dir = join(APP, 'node_modules', d)
      return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('PrivacyInfo.xcprivacy')).map((f) => readFileSync(join(dir, f), 'utf8'))
    })
    expect(manifests.length).toBeGreaterThan(8)
    for (const xml of manifests)
      for (const [, api, reasons] of xml.matchAll(/NSPrivacyAccessedAPICategory(\w+)<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/g))
        for (const [, reason] of reasons!.matchAll(/<string>([\w.]+)<\/string>/g)) expect(privacy.requiredReasonApis[api!], `${api} ${reason}`).toContain(reason)
  })

  it('no advertising, analytics or crash library is in the app', () => {
    const deps = Object.keys(JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).dependencies)
    expect(deps.filter((d) => /analytics|sentry|bugsnag|firebase|segment|amplitude|mixpanel|posthog|appsflyer|adjust|branch|admob|facebook|fbsdk|tracking-transparency|datadog/i.test(d))).toEqual([])
  })
})

describe('the build', () => {
  it('answers the encryption question, runs on iPhone only for now, and asks for nothing on the phone', () => {
    expect(expo.ios.config.usesNonExemptEncryption).toBe(false)
    expect(expo.ios.supportsTablet).toBe(false)
    // No purpose string: nothing the app does needs one. expo-secure-store would bring Face ID along.
    expect(expo.ios.infoPlist).toBeUndefined()
    expect(expo.plugins.find((p: unknown[]) => p[0] === 'expo-secure-store')[1].faceIDPermission).toBe(false)
  })

  it('never offers Google sign-in on the iPhone: guideline 4.8 would then ask for a login that hides the address', () => {
    vi.stubEnv('EXPO_PUBLIC_AUTH_GOOGLE', '1')
    for (const [k, v] of Object.entries({ EAS_BUILD_PROFILE: 'production', EXPO_PUBLIC_API_URL: 'https://api.example.com', EXPO_PUBLIC_MODE: 'cloud', EXPO_PUBLIC_API_MOCK: '', EXPO_PUBLIC_SELF_TOKEN: '' })) vi.stubEnv(k, v)
    vi.stubEnv('EAS_BUILD_PLATFORM', 'ios')
    expect(() => appConfig({ config: expo })).toThrow(/4\.8/)
    vi.stubEnv('EAS_BUILD_PLATFORM', 'android')
    expect(() => appConfig({ config: expo })).not.toThrow()
  })
})

describe('agreeing before details go to others (5.1.2(i))', () => {
  it('every page that signs says it, next to the box that agrees to it', () => {
    const sheet = readFileSync(join(APP, 'src/components/Signature.tsx'), 'utf8')
    expect(sheet).toMatch(/\{AI_SHARING\}/)
    expect(sheet).toMatch(/\{children\} \{AGREE_TO_SHARE\}/)
    // The one way to sign: no page draws its own box.
    for (const page of ['app/authorization.tsx', 'app/edit-profile.tsx', 'src/onboarding/screens/Setup.tsx']) expect(readFileSync(join(APP, page), 'utf8'), page).toContain('<SignSheet')
  })
  it('names what the security page says the AI companies get', () => {
    const { gets } = recipients.find((r) => r.who.startsWith('OpenRouter'))!
    expect(AI_SHARING).toContain('OpenRouter')
    for (const [theirs, ours] of [[/text of broker replies/i, /the replies/], [/pages the agent opens/, /pages the agent opens/], [/Sepia mailbox/, /Sepia mailbox/], [/emails confirmed for letters/, /emails chosen for letters/], [/birth year or date/, /birth year or date/]] as const) {
      expect(gets).toMatch(theirs)
      expect(AI_SHARING).toMatch(ours)
    }
    expect(AGREE_TO_SHARE).toMatch(/data brokers, people-search sites and those AI companies/)
  })
})

describe('the listing', () => {
  it('fits both stores', () => {
    expect(en.title!.length).toBeLessThanOrEqual(30)
    expect(en.subtitle!.length).toBeLessThanOrEqual(30)
    expect(en.promoText!.length).toBeLessThanOrEqual(170)
    expect(en.description!.length).toBeLessThanOrEqual(4000)
    expect(en.keywords.join(',').length).toBeLessThanOrEqual(100)
    expect(notes.length).toBeLessThanOrEqual(4000)
    expect(google.title.length).toBeLessThanOrEqual(30)
    expect(google.short.length).toBeLessThanOrEqual(80)
    expect(google.full.length).toBeLessThanOrEqual(4000)
    expect(google.news.length).toBeLessThanOrEqual(500)
  })

  it('has no word twice in the fields the App Store searches, and no plural of one', () => {
    const words = `${en.title} ${en.subtitle}`.toLowerCase().split(/\W+/)
    for (const k of en.keywords) for (const w of k.split(' ')) expect(words, k).not.toContain(w)
    expect(new Set(en.keywords).size).toBe(en.keywords.length)
  })

  it('keeps the owner’s rules: yearly only, no price, no promise, no other store’s name, no long dash', () => {
    for (const text of everyWord) {
      expect(text).not.toMatch(/\u2014|\u2013/)
      expect(text).not.toMatch(/\bper month\b|\/month|monthly/i)
      expect(text).not.toMatch(/guarantee|100%|#1|\bbest\b|every trace|completely (removed|deleted)|erase you/i)
    }
    // 2.3.7: no price in the name or subtitle; and the price differs by country, so it is nowhere.
    for (const text of [...Object.values(en).flat(), ...Object.values(google)]) expect(text).not.toMatch(/\$\d/)
    for (const text of Object.values(en).flat()) expect(text).not.toMatch(/Google|Android|Play Store/i)
    for (const text of Object.values(google)) expect(text).not.toMatch(/Apple|iPhone|App Store/i)
    // Play forbids these in a title and short description.
    for (const text of [google.title, google.short]) expect(text).not.toMatch(/\bfree\b|\bnew\b|\btop\b|!/i)
  })

  it('says of the plans what is true', () => {
    const family = PLANS.find((p) => p.id === 'family')!
    expect(family.people).toMatch(/4/)
    for (const text of [en.description!, google.full]) {
      expect(text).toMatch(/The audit is free\. Removal needs a yearly plan/)
      expect(text).toMatch(/for up to 4/)
      // 3.1.2 and Schedule 2: what renews, how to cancel, and working links to the terms and the privacy policy.
      expect(text).toMatch(/renews each year/)
      expect(text).toContain(`https://${brand.domain}/terms`)
      expect(text).toContain(`https://${brand.domain}/privacy`)
      expect(text).toMatch(/not a law firm/)
    }
  })

  it('points to pages the site has', () => {
    for (const url of [en.supportUrl!, en.privacyPolicyUrl!, en.privacyChoicesUrl!, `https://${brand.domain}/terms`]) {
      const path = url.replace(`https://${brand.domain}/`, '')
      expect(existsSync(join(REPO, `apps/site/src/pages/${path}.astro`)), url).toBe(true)
    }
    expect(en.marketingUrl).toBe(`https://${brand.domain}`)
  })

  it('the deletion page says what the app and the API really do', () => {
    const page = readFileSync(join(REPO, 'apps/site/src/pages/delete-account.astro'), 'utf8')
    for (const word of ['Sepia Privacy', 'In a browser, without the app', 'By email', 'What is deleted', 'What is kept, and for how long', 'about 30 days', 'up to a year', 'not canceled']) expect(page).toContain(word)
    expect(existsSync(join(APP, 'app/delete-account.tsx'))).toBe(true)
    expect(readFileSync(join(APP, 'app/(tabs)/settings.tsx'), 'utf8')).toContain('/delete-account')
  })

  it('rates the app for adults, as the terms do', () => {
    expect(readFileSync(join(REPO, 'apps/site/src/pages/terms.astro'), 'utf8')).toContain('You must be at least 18')
    expect(listing.advisory.ageRatingOverrideV2).toBe('EIGHTEEN_PLUS')
  })

  it('takes the contact, the company and the demo key from the environment, and stops without them', () => {
    const NEEDED = ['PUBLIC_LEGAL_ENTITY', 'STORE_CONTACT_FIRST_NAME', 'STORE_CONTACT_LAST_NAME', 'STORE_CONTACT_PHONE', 'STORE_CONTACT_EMAIL', 'REVIEW_EMAIL', 'REVIEW_KEY']
    const config = require('../apps/app/store/store.config.js') as () => { apple: { review: Record<string, unknown>; copyright: string } }
    for (const n of NEEDED) vi.stubEnv(n, '')
    expect(config).toThrow(/REVIEW_KEY/)
    for (const n of NEEDED) vi.stubEnv(n, `value of ${n}`)
    expect(config().apple.review).toMatchObject({ demoRequired: true, demoUsername: 'value of REVIEW_EMAIL', demoPassword: 'value of REVIEW_KEY', notes })
    expect(config().apple.copyright).toMatch(/^20\d\d value of PUBLIC_LEGAL_ENTITY$/)
    // And none of it is in the files.
    for (const text of everyWord) expect(text).not.toMatch(/[2-9A-Z]{5}-[2-9A-Z]{5}-|\+1\d{10}/)
  })
})

describe('the pictures', () => {
  /** Width, height and whether anything can be transparent, from the PNG's own header. */
  const png = (path: string) => {
    const b = readFileSync(join(STORE, 'screenshots', path))
    const colour = b[25]!
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length, alpha: colour === 4 || colour === 6 || b.includes('tRNS') }
  }

  it('are there at every size, one for each line, without transparency', () => {
    for (const dir of ['ios/1320x2868', 'ios/1206x2622', 'android/1080x2340']) {
      const files = readdirSync(join(STORE, 'screenshots', dir)).filter((f) => f.endsWith('.png'))
      expect(files, dir).toEqual((LINES as [string, string][]).map(([name], i) => `0${i + 1}-${name}.png`))
      for (const f of files) {
        const p = png(`${dir}/${f}`)
        expect(`${p.width}x${p.height}`, f).toBe(dir.split('/')[1])
        expect(p.alpha, f).toBe(false)
        // Play: at most 8 MB, and no side longer than 2.3 times the other.
        expect(p.bytes).toBeLessThan(8 * 1024 * 1024)
        if (dir.startsWith('android')) expect(p.height / p.width).toBeLessThanOrEqual(2.3)
      }
    }
    expect(png('android/feature-graphic.png')).toMatchObject({ width: 1024, height: 500, alpha: false })
    expect(png('android/icon-512.png')).toMatchObject({ width: 512, height: 512 })
    // The App Store refuses an icon with an alpha channel.
    expect(png('../../assets/icon.png')).toMatchObject({ width: 1024, height: 1024, alpha: false })
  })

  it('say one short line each, and nothing the stores or our rules forbid', () => {
    for (const [, line] of LINES as [string, string][]) {
      expect(line.length).toBeLessThanOrEqual(48)
      expect(line).toMatch(/\.$/)
      expect(line).not.toMatch(/\bfree\b|\bbest\b|\btop\b|\bnew\b|\$|\u2014|!|install|download|erase|guarantee/i)
    }
  })
})
