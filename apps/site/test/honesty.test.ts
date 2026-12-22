// The honesty rule, as tests: every public and in-app sentence is true, or it is not there.
//
// Three kinds of check. (1) Numbers the copy says come from the same data and code the product runs on. (2) The words
// of claims this product once made and cannot keep are banned from every file a person reads. (3) The pages that list
// facts (what is encrypted, who receives data, the pricing table) match the lists they are written from.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { comparison, FEATURES, PLANS } from '@sepia/brand'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { auditSites as apiAuditSites } from '../../api/src/people-search.ts'
import { readConfig } from '../../../packages/agent/src/config.ts'
import { AUDIT_SITES, CATALOG_SITE_COUNT } from '../../app/src/data/fieldSites.ts'
import { audit, LETTERS_PER_DAY, LISTING_SHOTS, weeksToWriteAll } from '../src/lib/audit'
import { faq } from '../src/lib/faq'
import { legalFacts } from '../src/lib/legal'
import { coverage } from '../src/lib/registry'
import { encrypted, notEncrypted, recipients } from '../src/lib/security'

const root = join(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

function files(dir: string, ext: RegExp, skip: RegExp = /^$/): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`
    if (skip.test(path) || name === 'node_modules' || name === 'dist') return []
    return statSync(join(root, path)).isDirectory() ? files(path, ext, skip) : ext.test(name) ? [path] : []
  })
}

/** Every file whose words reach a visitor, a customer or a reader of the public docs this stream owns. */
const COPY = [
  ...files('apps/site/src', /\.(astro|ts)$/),
  // The app, except generated data and the developer-only mock.
  ...files('apps/app/app', /\.tsx$/),
  ...files('apps/app/src', /\.tsx?$/, /apps\/app\/src\/(data|api\/mock)/),
  ...files('packages/brand/src', /\.ts$/),
  'packages/core/src/fields.ts',
  ...files('apps/api/marketing', /\.md$/),
  'docs/PRICING.md',
  'docs/marketing.md',
  'docs/costs.md',
]

describe('numbers in the copy come from the data and the code', () => {
  it('counts the free audit’s sites the way the API picks them', () => {
    const api = apiAuditSites()
    expect(audit.names).toEqual(api.map((s) => s.name))
    expect(audit.count).toBe(api.length)
    expect(audit.count).toBeGreaterThan(0)
    expect(audit.catalog).toBe(peopleSearchSites.filter((s) => s.active).length)
    expect(audit.notScanned).toBe(audit.catalog - audit.count)
  })

  it('gives the app the same list (run `pnpm --filter @sepia/app gen:brokers` after a catalog change)', () => {
    expect(AUDIT_SITES).toEqual(apiAuditSites().map((s) => s.name))
    expect(CATALOG_SITE_COUNT).toBe(audit.catalog)
  })

  it('states the letter pace the agent really keeps by default', () => {
    expect(LETTERS_PER_DAY).toBe(readConfig({}).lettersPerDay)
    expect(weeksToWriteAll).toBe(Math.ceil(coverage.email / LETTERS_PER_DAY / 7))
    // The whole list is never reached "in the first week".
    expect(weeksToWriteAll).toBeGreaterThan(1)
  })

  it('splits the broker list into letters by email and form-only, and never rounds up', () => {
    expect(coverage.email + coverage.formOnly).toBe(coverage.us)
    expect(coverage.formOnly).toBeGreaterThan(0)
    expect(Number.parseInt(coverage.emailLabel.replace(/\D/g, ''), 10)).toBeLessThanOrEqual(coverage.email)
    expect(Number.parseInt(coverage.label.replace(/\D/g, ''), 10)).toBeLessThanOrEqual(coverage.us)
  })

  it('states the screenshot cap the scan really uses', () => {
    expect(read('apps/api/src/people-search.ts')).toContain(`maxScreenshots: ${LISTING_SHOTS}`)
    expect(FEATURES.some((f) => f.label.includes(`up to ${LISTING_SHOTS} listings per site`))).toBe(true)
  })

  it('never types a count of people-search sites or brokers into a page', () => {
    for (const path of COPY.filter((p) => /^apps\/(site|app)\//.test(p))) {
      const text = read(path)
      expect(text, path).not.toMatch(/\b\d+ (of the )?(biggest |largest |top )?people-search sites\b/i)
      expect(text, path).not.toMatch(/\b[1-9]\d{2}\+? (registered )?(data )?(brokers|companies)\b/i)
    }
  })

  it('says the number of audit sites in the FAQ', () => {
    const answer = faq.find((f) => /free audit/i.test(f.q))!.a
    expect(answer).toContain(`reads ${audit.count} people-search sites`)
    for (const name of audit.names) expect(answer).toContain(name)
    expect(answer).toMatch(/does not prove you are not listed/)
  })
})

describe('claims the product cannot keep are not made anywhere', () => {
  const banned: [RegExp, string][] = [
    [/CAPTCHAs? (included|solved)|gets? past the CAPTCHA|solv(es|ing) (the )?CAPTCHA/i, 'no promise to get past a human check'],
    [/every people-search site/i, 'the audit reads a few sites, not every one'],
    [/most (popular|chosen)/i, 'no popularity claim before there are customers'],
    [/ollama|local model through/i, 'only OpenRouter works'],
    [/only address brokers will ever see|brokers never see your (real )?(inbox|email)|never gets added to another list|no broker gets your everyday address/i, 'letters list the customer’s email addresses'],
    [/every personal field/i, 'not every field is encrypted'],
    [/nobody else ever sees your data/i, 'the AI and mail providers see it'],
    [/nothing left to sell|no longer for sale|it stays gone|keeps? you (removed|gone|off)|then keeps it removed/i, 'no promised outcome'],
    [/when it.s your turn/i, 'no invitation email exists: the copy says what we plan, not what is automatic'],
    [/install the phone app|iPhone, Android and web/i, 'there are no phone apps yet'],
    [/20–50 a day|few dozen a day|first week covers most/i, 'the real pace is the agent’s daily cap'],
    [/likely have a file on|Checking \{?[\w.]* ?brokers on/i, 'no invented scan or personal estimate'],
    [/large margin/i, 'nobody has compared Sepia with another service in a test'],
    [/asked again every 90 days|checks again on the next scan/i, 'closed requests are not reopened'],
    [/(and )?then a complaint to the regulator|review and file|file it in your name/i, 'Sepia never files a complaint'],
    [/never sent anywhere|It never leaves Sepia/i, 'a match can appear on a card and in a notification'],
    [/usually comply|many brokers comply|often honor/i, 'no compliance rate has been measured'],
    [/brokers must (answer|verify)|may not use it as an excuse|privacy laws let you name|your law decides what brokers must/i, 'no unreviewed statement of what the law requires'],
    [/exactly who receives/i, 'the in-app screen names brokers, sites and AI providers, and points to the policy for the rest'],
    [/we.ll email you when something needs you|we email you when something needs you/i, 'no such email is sent'],
    [/biggest names/i, 'letters do not go out in that order'],
    [/removes them for you|Remove my listings/i, 'a product email may not promise removal'],
  ]

  it('scans the site, the app, the plan table, the field disclosures, product emails and the owned docs', () => {
    expect(COPY.length).toBeGreaterThan(80)
    const hits: string[] = []
    for (const path of COPY) {
      const text = read(path)
      for (const [pattern, why] of banned) {
        const m = text.match(pattern)
        if (m) hits.push(`${relative(root, join(root, path))}: "${m[0]}" (${why})`)
      }
    }
    expect(hits).toEqual([])
  })

  it('does not tell search engines a plan is in stock while nobody can buy', () => {
    for (const path of files('apps/site/src/pages', /\.astro$/)) {
      const text = read(path)
      if (!text.includes('schema.org/')) continue
      expect(text, path).not.toMatch(/availability: 'https:\/\/schema\.org\/InStock'/)
      if (text.includes('availability')) expect(text, path).toContain("WAITLIST ? 'PreOrder' : 'InStock'")
    }
  })

  it('shows no competitor table until a figure was checked first-hand', () => {
    expect(comparison(coverage.label)).toEqual([])
    for (const path of ['apps/site/src/pages/index.astro', 'apps/site/src/pages/pricing.astro', 'apps/app/app/pricing.tsx']) {
      const text = read(path)
      expect(text, path).not.toMatch(/\bCOMPETITORS\b/)
      expect(text, path).toMatch(/rivals\.length > 0/)
    }
  })
})

describe('the security and privacy pages list the facts', () => {
  const security = read('apps/site/src/pages/security.astro')
  const privacy = read('apps/site/src/pages/privacy.astro')

  it('names every outside company that receives data, on both pages', () => {
    for (const company of ['OpenRouter', 'Postmark', 'Amazon Web Services', 'RevenueCat', 'Expo']) {
      expect(recipients.some((r) => r.who.includes(company)), `security: ${company}`).toBe(true)
      expect(privacy, `privacy: ${company}`).toContain(company)
    }
    for (const r of recipients) {
      expect(r.gets.length, r.who).toBeGreaterThan(20)
      expect(r.why.length, r.who).toBeGreaterThan(3)
    }
    expect(security).toContain('recipients.map')
    // What the AI providers get, said out loud: replies, the values typed into forms, and page screenshots.
    const ai = recipients.find((r) => r.who.includes('OpenRouter'))!
    expect(`${ai.gets} ${ai.why}`).toMatch(/broker replies.*forms.*screenshots.*cannot promise how long/s)
  })

  it('lists what is encrypted and what is not, and each line points at the code it was checked against', () => {
    expect(security).toContain('encrypted.map')
    expect(security).toContain('notEncrypted.map')
    for (const line of [...encrypted, ...notEncrypted]) {
      const file = line.where.split(/[ ,]/)[0]!
      expect(() => statSync(join(root, file)), `${line.what}: ${file}`).not.toThrow()
    }
    const plain = notEncrypted.map((l) => l.what).join(' ')
    for (const must of [/sign-in email/i, /Google/, /IP address/, /mailbox address/, /Needs you/, /activity log/i]) expect(plain).toMatch(must)
    // The sign-in tables really are plain columns: if they become encrypted, move the line (and this check).
    expect(read('packages/db/src/auth-schema.ts')).toMatch(/email: text\('email'\)/)
  })

  it('makes the never-sell commitment a standing one in the terms and the policy', () => {
    for (const page of [privacy, read('apps/site/src/pages/terms.astro')]) {
      expect(page).toMatch(/survives any later change/)
      expect(page).toMatch(/binds anyone who takes over the service/)
    }
  })
})

describe('terms and privacy policy name a real company before anyone can sign up', () => {
  const full = { PUBLIC_LEGAL_ENTITY: 'Example Labs LLC', PUBLIC_LEGAL_ADDRESS: '1 Example Street, Springfield, OH 45501', PUBLIC_LEGAL_EFFECTIVE: '2027-01-15' }

  it('fills the pages from the build environment', () => {
    expect(legalFacts(full, { waitlist: false })).toEqual({ entity: 'Example Labs LLC', address: '1 Example Street, Springfield, OH 45501', effective: 'January 15, 2027', email: 'privacy@sepiaprivacy.com', complete: true })
  })

  it('builds without them only while the waitlist is on, and says the pages are not in force', () => {
    expect(legalFacts({}, { waitlist: true })).toMatchObject({ entity: '', address: '', effective: '', complete: false })
    expect(read('apps/site/src/layouts/Legal.astro')).toMatch(/!legal\.complete[\s\S]*Not in force yet/)
  })

  it('fails the build, naming what is missing, when sign-ups are open', () => {
    expect(() => legalFacts({}, { waitlist: false })).toThrow(/PUBLIC_LEGAL_ENTITY, PUBLIC_LEGAL_ADDRESS, PUBLIC_LEGAL_EFFECTIVE/)
    expect(() => legalFacts({ ...full, PUBLIC_LEGAL_ADDRESS: ' ' }, { waitlist: false })).toThrow(/Set PUBLIC_LEGAL_ADDRESS for the site build/)
    // The local dev server may show the notice instead.
    expect(legalFacts({}, { waitlist: false, dev: true }).complete).toBe(false)
  })

  it('rejects a date that is not a real day, whatever the mode', () => {
    for (const bad of ['January 15, 2027', '2027-02-30', '2027-1-5']) expect(() => legalFacts({ ...full, PUBLIC_LEGAL_EFFECTIVE: bad }, { waitlist: true })).toThrow(/PUBLIC_LEGAL_EFFECTIVE must be a date/)
  })

  it('keeps the company’s name and address out of the repository', () => {
    const lib = read('apps/site/src/lib/legal.ts')
    expect(lib).not.toMatch(/entity: '[^']+'|address: '[^']+'/)
    expect(read('deploy/Dockerfile.web')).toMatch(/ARG PUBLIC_LEGAL_ENTITY=\nARG PUBLIC_LEGAL_ADDRESS=\nARG PUBLIC_LEGAL_EFFECTIVE=\n/)
  })
})

describe('docs/PRICING.md', () => {
  it('prints the same feature table as packages/brand', () => {
    const cell = (v: boolean | string) => (v === true ? '✓' : v === false ? '—' : v)
    const want = FEATURES.map((f) => `| ${f.label}${f.soon ? ' *(soon)*' : ''} | ${PLANS.map((p) => cell(f.plans[p.id])).join(' | ')} |`)
    const doc = read('docs/PRICING.md').split('\n')
    const start = doc.indexOf('| Feature | Free | Sepia | Family | Self-hosted |')
    expect(start).toBeGreaterThan(0)
    expect(doc.slice(start + 2, start + 2 + want.length)).toEqual(want)
    expect(doc[start + 2 + want.length]).toBe('')
  })

  it('carries the owner’s prices', () => {
    const doc = read('docs/PRICING.md')
    for (const p of PLANS.filter((x) => x.id === 'sepia' || x.id === 'family')) expect(doc).toContain(`**${p.price}** ${p.priceNote}`)
  })
})
