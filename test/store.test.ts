// What the App Store and Google Play are told about the app (apps/app/store) is held here to the code and to the stores'
// own limits, so a change that makes an answer untrue fails before a reviewer or a customer finds it.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { providerPreferences } from '../packages/agent/src/harness.ts'
import { brand, COUNSEL_REVIEWED, KEPT, MODEL_PROVIDERS, PHONE_APPS, PLANS, PROCESSORS_BOUND, SOME_SITES_NOTE } from '../packages/brand/src/index.ts'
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
type Pushed = { apple: { review: Record<string, unknown> & { notes: string }; copyright: string } }
const storeConfig = require('../apps/app/store/store.config.js') as (() => Pushed) & { withContact(env: Record<string, string>): Pushed; notReady(legal?: string, plans?: string): string[] }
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

  it('no picture of a listing is left in the system’s cache: none is asked for by its address with the session beside it', () => {
    const src = join(APP, 'src')
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))
    expect(files.length).toBeGreaterThan(20)
    for (const f of files) expect(readFileSync(join(src, f), 'utf8'), f).not.toMatch(/setSource\(\{[^}]*headers|source=\{\{[^}]*headers/)
    expect(readFileSync(join(src, 'components/ApiImage.tsx'), 'utf8')).toMatch(/setSource\(\{ uri: dataAddress|const uri = dataAddress\(/)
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

  it('never offers Google sign-in: its way back is an address of our scheme with the session in it', () => {
    vi.stubEnv('EXPO_PUBLIC_AUTH_GOOGLE', '1')
    vi.stubEnv('EXPO_PUBLIC_REVENUECAT_IOS_KEY', 'appl_x')
    for (const [k, v] of Object.entries({ EAS_BUILD_PROFILE: 'production', EXPO_PUBLIC_API_URL: 'https://api.example.com', EXPO_PUBLIC_MODE: 'cloud', EXPO_PUBLIC_API_MOCK: '', EXPO_PUBLIC_SELF_TOKEN: '' })) vi.stubEnv(k, v)
    for (const profile of ['preview', 'production'])
      for (const platform of ['ios', 'android']) {
        vi.stubEnv('EAS_BUILD_PROFILE', profile)
        vi.stubEnv('EAS_BUILD_PLATFORM', platform)
        expect(() => appConfig({ config: expo }), `${profile} ${platform}`).toThrow(/EXPO_PUBLIC_AUTH_GOOGLE/)
      }
    // store/privacy.json says the same of the apps.
    expect(Object.entries(privacy.recipients).find(([who]) => who.startsWith('Google'))![1]).toMatch(/not offered in the store apps/)
  })

  it('an iPhone build for the App Store that cannot sell the plans is not made', () => {
    for (const [k, v] of Object.entries({ EXPO_PUBLIC_AUTH_GOOGLE: '', EXPO_PUBLIC_API_URL: 'https://api.example.com', EXPO_PUBLIC_MODE: 'cloud', EXPO_PUBLIC_API_MOCK: '', EXPO_PUBLIC_SELF_TOKEN: '', EXPO_PUBLIC_REVENUECAT_IOS_KEY: '' })) vi.stubEnv(k, v)
    const build = (profile: string, platform: string) => () => {
      vi.stubEnv('EAS_BUILD_PROFILE', profile)
      vi.stubEnv('EAS_BUILD_PLATFORM', platform)
      return appConfig({ config: expo })
    }
    expect(build('production', 'ios')).toThrow(/EXPO_PUBLIC_REVENUECAT_IOS_KEY is missing/)
    // The team's own builds, and Android, where a code gives a plan, can be made before there is a store.
    expect(build('preview', 'ios')).not.toThrow()
    expect(build('production', 'android')).not.toThrow()
    vi.stubEnv('EXPO_PUBLIC_REVENUECAT_IOS_KEY', 'appl_x')
    expect(build('production', 'ios')).not.toThrow()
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
    expect(PLANS.find((p) => p.id === 'sepia')!.people).toBe('1 to 10 people')
    for (const text of [en.description!, google.full]) {
      expect(text).toMatch(/The audit is free\. Removal needs a yearly plan/)
      expect(text).toMatch(/for one person or for up to 10/)
      expect(text).toMatch(/nothing is charged per removal/)
      expect(text).not.toMatch(/Sepia Family/)
      // 3.1.2 and Schedule 2: what renews, how to cancel, and working links to the terms and the privacy policy.
      expect(text).toMatch(/renews each year/)
      expect(text).toContain(`https://${brand.domain}/terms`)
      expect(text).toContain(`https://${brand.domain}/privacy`)
      expect(text).toMatch(/not a law firm/)
      // The limit a buyer has to know, in the words of the plan table in the app.
      expect(text).toContain(`Web forms and people-search opt-outs do not work on every site. ${SOME_SITES_NOTE.split('. ').at(-1)}`)
    }
  })

  it('says that the free audit sends a name and a place to the sites, and never that nothing is sent', () => {
    for (const text of [en.description!, google.full, readFileSync(join(APP, 'src/onboarding/screens/Finish.tsx'), 'utf8')]) expect(text).toContain('The search types your name and place into those sites. No letter and no opt-out request is sent.')
    for (const text of everyWord) expect(text).not.toMatch(/nothing is sent to anyone|nothing is collected from the phone|no third-party data/i)
  })

  it('the notes to the reviewer say what the privacy answers say', () => {
    // RevenueCat's totals are declared as analytics, and the notification token as a device id.
    expect(privacy.types.some((t) => t.apple.type === 'PurchaseHistory' && t.apple.purposes.includes('Analytics'))).toBe(true)
    expect(notes).toContain('no analytics library and no advertising. RevenueCat shows us totals of purchases.')
    expect(privacy.types.some((t) => t.apple.type === 'DeviceID')).toBe(true)
    expect(notes).toContain('The app asks for no contacts, photos, location or advertising identifier. It sends a notification token only if alerts are turned on.')
    // "Not me", in the app's own words.
    expect(readFileSync(join(REPO, 'apps/api/src/cards.ts'), 'utf8')).toContain('Sepia deletes this listing and its screenshot, and does not ask about it again.')
    // The row a reviewer is sent to has that name.
    expect(notes).toContain('Home, People-search sites')
    expect(readFileSync(join(APP, 'app/(tabs)/home.tsx'), 'utf8')).toContain('<Row label="People-search sites"')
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
    for (const word of ['Sepia Privacy', 'In a browser, without the app', 'By email', 'What is deleted', 'What is kept, and for how long', 'not canceled']) expect(page).toContain(word)
    // What stays is one list, on the page and in the app (5.1.1(i), and Google's account deletion rule).
    expect(KEPT.map((k) => k.id)).toEqual(['requests', 'backups', 'mailbox', 'code', 'count', 'others'])
    const kept = KEPT.map((k) => k.text).join(' ')
    for (const word of ['cannot be recalled', 'about 30 days', 'up to a year', 'the law makes us keep', 'carried our email or your payment']) expect(kept).toContain(word)
    expect(page).toContain('{KEPT.map(')
    const inApp = readFileSync(join(APP, 'app/delete-account.tsx'), 'utf8')
    expect(inApp).toMatch(/const kept = KEPT\.filter/)
    // The iPhone app names no code.
    expect(inApp).toMatch(/k\.id === 'code' && !rules\.codes \? 'A free plan you used'/)
    expect(readFileSync(join(APP, 'app/(tabs)/settings.tsx'), 'utf8')).toContain('/delete-account')
  })

  it('rates the app for adults, as the terms do', () => {
    expect(readFileSync(join(REPO, 'apps/site/src/pages/terms.astro'), 'utf8')).toContain('You must be at least 18')
    expect(listing.advisory.ageRatingOverrideV2).toBe('EIGHTEEN_PLUS')
  })

  it('every address the stores open is checked before the listing is pushed', () => {
    const steps = readFileSync(join(REPO, 'docs/mobile-release.md'), 'utf8')
    const step6 = steps.slice(steps.indexOf('## 6. Listing and submission'), steps.indexOf('## 7.'))
    for (const url of [en.marketingUrl!, en.supportUrl!, en.privacyPolicyUrl!, en.privacyChoicesUrl!, `https://${brand.domain}/terms`]) expect(step6).toMatch(new RegExp(`${url.replace(/[.]/g, '\\.').replace(`https://${brand.domain.replace('.', '\\.')}`, '')}[ ;]`))
  })

  it('takes the contact, the company and the demo key from the environment, and stops without them', () => {
    const NEEDED = ['PUBLIC_LEGAL_ENTITY', 'STORE_CONTACT_FIRST_NAME', 'STORE_CONTACT_LAST_NAME', 'STORE_CONTACT_PHONE', 'STORE_CONTACT_EMAIL', 'REVIEW_EMAIL', 'REVIEW_KEY', 'TRACKING_ANSWER_DATE']
    for (const n of NEEDED) vi.stubEnv(n, '')
    expect(storeConfig).toThrow(/REVIEW_KEY, TRACKING_ANSWER_DATE/)
    const env = Object.fromEntries(NEEDED.map((n) => [n, `value of ${n}`]))
    const { review, copyright } = storeConfig.withContact(env).apple
    expect(review).toMatchObject({ demoRequired: true, demoUsername: 'value of REVIEW_EMAIL', demoPassword: 'value of REVIEW_KEY' })
    expect(copyright).toMatch(/^20\d\d value of PUBLIC_LEGAL_ENTITY$/)
    // The notes quote the day App Review answered the question about data brokers, and still fit.
    expect(review.notes).toContain('We asked App Review about this on value of TRACKING_ANSWER_DATE.')
    expect(review.notes.length).toBeLessThanOrEqual(4000)
    // And none of it is in the files.
    for (const text of everyWord) expect(text).not.toMatch(/[2-9A-Z]{5}-[2-9A-Z]{5}-|\+1\d{10}/)
  })
})

describe('the listing is not pushed while a page of ours would fail the review', () => {
  const legal = (counsel: boolean, bound: boolean) => `export const COUNSEL_REVIEWED = ${counsel}\nexport const PROCESSORS_BOUND = ${bound} as boolean\n`
  const apps = (s: string) => `export const PHONE_APPS = '${s}' as PhoneApps\n`

  it('names what is open, and lets it through once each line is true', () => {
    expect(storeConfig.notReady(legal(false, false), apps('none')).map((x) => x.match(/\((\w+)\)$/)![1])).toEqual(['COUNSEL_REVIEWED', 'PROCESSORS_BOUND', 'PHONE_APPS'])
    expect(storeConfig.notReady(legal(true, true), apps('review'))).toEqual([])
    // It reads the real files: as many are open as the code says.
    expect(storeConfig.notReady()).toHaveLength([COUNSEL_REVIEWED, PROCESSORS_BOUND, PHONE_APPS !== 'none'].filter((x) => !x).length)
  })

  it('the policy confirms equal protection only when that switch is on, and names the model providers with it (5.1.1(i))', () => {
    const page = readFileSync(join(REPO, 'apps/site/src/pages/privacy.astro'), 'utf8')
    expect(page).toMatch(/\{PROCESSORS_BOUND && <p>Each of these companies is bound by contract to give your information the same protection/)
    expect(page).toMatch(/\{!PROCESSORS_BOUND && ' They handle it under their own terms/)
    if (PROCESSORS_BOUND) expect(MODEL_PROVIDERS.length).toBeGreaterThan(0)
    // What it says today of every request is what every request really says.
    expect(page).toContain('Every request asks OpenRouter to use only providers that do not collect it for training and that keep no copy of it.')
    expect(providerPreferences({})).toMatchObject({ data_collection: 'deny', zdr: true })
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

  it('the free audit comes first, and every other one says that it needs a plan (2.3.2)', () => {
    const [first, ...rest] = LINES as [string, string][]
    expect(first![0]).toBe('people-search')
    expect(first![1]).not.toMatch(/plan/)
    for (const [name, line] of rest) expect(line, name).toMatch(/^With a plan: /)
  })

  it('say one short line each, and nothing the stores or our rules forbid', () => {
    for (const [, line] of LINES as [string, string][]) {
      expect(line.length).toBeLessThanOrEqual(56)
      expect(line).toMatch(/\.$/)
      expect(line).not.toMatch(/\bfree\b|\bbest\b|\btop\b|\bnew\b|\$|\u2014|!|install|download|erase|guarantee/i)
    }
  })
})
