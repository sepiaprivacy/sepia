// The honesty rule, as tests: every public and in-app sentence is true, or it is not there.
//
// Three kinds of check. (1) Numbers the copy says come from the same data and code the product runs on. (2) The words
// of claims this product once made and cannot keep are banned from every file a person reads. (3) The pages that list
// facts (what is encrypted, who receives data, the pricing table) match the lists they are written from.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { comparison, FEATURES, LIMITS, optOutsSoon, PLANS } from '@sepia/brand'
import { DAY, letter, type LetterKind, type Profile, type Request } from '@sepia/core'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { auditSites as apiAuditSites } from '../../api/src/people-search.ts'
import { readConfig } from '../../../packages/agent/src/config.ts'
import { envPeopleSearchMode, searchFor } from '../../../packages/agent/src/people-search.ts'
import { AUDIT_SITES, CATALOG_SITE_COUNT } from '../../app/src/data/fieldSites.ts'
import { audit, AUDIT_MAY_USE_AI, LETTERS_PER_DAY, LISTING_SHOTS, SIGN_IN_EMAIL_IN_LETTERS, weeksToWriteAll } from '../src/lib/audit'
import { faq } from '../src/lib/faq'
import { legalFacts } from '../src/lib/legal'
import { coverage } from '../src/lib/registry'
import * as sample from '../src/lib/sample'
import { encrypted, notEncrypted, recipients } from '../src/lib/security'
import { CREDENTIALS, ENCRYPTED, MIXED, OTHER, PLAIN_PERSONAL } from './stored-columns'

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
  // The card a new customer approves is written by the API.
  'apps/api/src/onboarding.ts',
]

/** KEY=value lines of an env example file, as the process would see them. */
function envFile(path: string): NodeJS.ProcessEnv {
  const pairs = read(path).split('\n').map((l) => l.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)).filter((m) => m !== null)
  return Object.fromEntries(pairs.map((m) => [m[1]!, m[2]!]))
}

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

  it('offers the results-page screenshot only if a screen shows it', () => {
    // The scan saves one per site and the API returns its address, but the customer sees only listing screenshots
    // until the report screen uses that field. Saying Sepia "saves" it stays true either way.
    if (read('apps/app/app/people-search.tsx').includes('resultsScreenshotUrl')) return
    for (const f of FEATURES) expect(f.label).not.toMatch(/results page/i)
    for (const f of faq) expect(f.a, f.q).not.toMatch(/results page/i)
    for (const path of ['apps/site/src/pages/index.astro', 'apps/site/src/pages/pricing.astro', 'apps/app/app/pricing.tsx', 'apps/app/app/register.tsx', 'docs/PRICING.md']) expect(read(path), path).not.toMatch(/results page/i)
  })

  it('counts down letters left to send in the hero, from the number of brokers that take email', () => {
    const home = read('apps/site/src/pages/index.astro')
    expect(home.match(/<p class="label">Letters left to send<\/p><p class="hud__count num" data-points=\{coverage\.email\}>/g)).toHaveLength(2)
    expect(read('apps/site/src/scripts/hero.ts')).toMatch(/const letters = Number\(countEls\[0\]\?\.dataset\.points/)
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
    [/never sent anywhere|It never leaves Sepia/i, 'a match can appear on a card in the dashboard'],
    [/usually comply|many brokers comply|often honor/i, 'no compliance rate has been measured'],
    [/brokers must (answer|verify)|may not use it as an excuse|privacy laws let you name|your law decides what brokers must/i, 'no unreviewed statement of what the law requires'],
    [/exactly who receives/i, 'the in-app screen names brokers, sites and AI providers, and points to the policy for the rest'],
    [/biggest names/i, 'letters do not go out in that order'],
    [/removes them for you|Remove my listings/i, 'a product email may not promise removal'],
    [/data points for sale/i, 'a count of those that runs down to 0 promises that brokers delete'],
    [/to an answer|until (it is|they are) answered/i, 'a broker may never answer; Sepia follows up, it cannot promise an answer'],
    [/you picked .* kinds? of record/i, 'no quiz result: the answers fed nothing'],
    [/school, camps or sports leagues|enrolment data/i, 'no unsourced claim about what brokers hold on children'],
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

  it('mentions a local model only while the code can use one, and then calls it experimental', () => {
    // MODEL_BASE_URL: an OpenAI-compatible server instead of OpenRouter, in the agent and in the browser service.
    const built = /MODEL_BASE_URL/.test(read('packages/agent/src/endpoint.ts')) && /MODEL_BASE_URL/.test(read('services/browser/app/config.py'))
    const hits: string[] = []
    for (const path of COPY) {
      const text = read(path)
      if (!/ollama|local model/i.test(text)) continue
      if (!built) hits.push(`${path}: only OpenRouter works`)
      else if (!/experimental|not supported/i.test(text)) hits.push(`${path}: a local model is experimental, and the page must say so`)
    }
    expect(hits).toEqual([])
  })

  it('says "we email you when something needs you" only while that email is really sent', () => {
    const notices = read('apps/api/src/notices.ts')
    const sent = /export async function noticeTaskCreated/.test(notices) && /onTaskCreated[\s\S]{0,400}noticeTaskCreated\(/.test(read('apps/api/src/wiring.ts'))
    if (sent) return
    for (const path of COPY) expect(read(path), path).not.toMatch(/we.ll email you when something needs you|we email you when something needs you/i)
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

describe('copy that depends on a switch follows the code behind the switch', () => {
  it('sells people-search opt-outs only once the hosted service really submits them', () => {
    const rows = FEATURES.filter((f) => /opt-out/i.test(f.label))
    expect(rows).toHaveLength(2)
    expect(rows.every((f) => f.soon === true)).toBe(optOutsSoon())
    // The mode the hosted service runs in when the operator follows the production example.
    const hosted = envPeopleSearchMode(envFile('deploy/production.env.example'))
    // Take `soon` off the two rows only in the commit that makes the hosted default submit (approve).
    if (!optOutsSoon()) expect(hosted).not.toBe('dry_run')

    const emails = files('apps/api/marketing', /\.md$/).map((path) => [path, read(path)] as const)
    if (optOutsSoon()) {
      expect(LIMITS.join(' ')).toMatch(/does not send people-search opt-outs yet/)
      // Product emails are plain files with no switch: they may not say the agent tries an opt-out.
      for (const [path, text] of emails) expect(text, path).not.toMatch(/tries (each|the) site.s own opt-out|tries people-search opt-outs/i)
    }
    // The pages that mention opt-outs ask the plan table instead of typing its state.
    for (const path of ['apps/site/src/pages/how-it-works.astro', 'apps/site/src/pages/terms.astro', 'apps/site/src/components/AppUi.astro', 'apps/site/src/lib/faq.ts']) expect(read(path), path).toMatch(/optOutsSoon\(\)/)
  })

  it('says the sign-in address goes in every letter for as long as the API adds it', () => {
    // Does saving the profile put the sign-in address on the list without asking? (The route is in app.ts; what it
    // does is `saveProfile` in profile.ts.)
    const profile = read('apps/api/src/profile.ts')
    const save = profile.slice(profile.indexOf('export async function saveProfile'), profile.indexOf('async function repointUnsent'))
    expect(save.length).toBeGreaterThan(200)
    expect(SIGN_IN_EMAIL_IN_LETTERS).toBe(/addKnownEmail\(|addVerifiedEmail\(/.test(save) || /addKnownEmail\(profileId, user\.email/.test(read('apps/api/src/app.ts')))
    const emails = faq.find((f) => /real email address/i.test(f.q))!.a
    const row = recipients.find((r) => /^Data brokers/.test(r.who))!.gets
    expect(/includes the address you sign in with/.test(emails)).toBe(SIGN_IN_EMAIL_IN_LETTERS)
    expect(/includes the address you sign in with/.test(row)).toBe(SIGN_IN_EMAIL_IN_LETTERS)
    expect(read('apps/app/src/onboarding/screens/Setup.tsx').includes('The address you sign in with is already on the list and goes in every letter.')).toBe(SIGN_IN_EMAIL_IN_LETTERS)
    expect(read('apps/site/src/pages/how-it-works.astro')).toMatch(/SIGN_IN_EMAIL_IN_LETTERS \? /)
  })

  it('says an AI model may open an unclear listing for as long as an audit scan can do that', () => {
    const src = read('apps/api/src/people-search.ts')
    const research = src.slice(src.indexOf('async function research()'), src.indexOf('async function keep()'))
    expect(research.length).toBeGreaterThan(200)
    // Research runs at the end of every scan, audits included, unless the code keeps audits out of it.
    const auditsSkipIt = /\baudit\b/.test(research) || /audit[^\n]*research\(\)/.test(src)
    expect(AUDIT_MAY_USE_AI).toBe(!auditsSkipIt)
    const answer = faq.find((f) => /free audit/i.test(f.q))!.a
    expect(/an AI model may open it/.test(answer)).toBe(AUDIT_MAY_USE_AI)
    expect(read('apps/site/src/pages/how-it-works.astro')).toMatch(/AUDIT_MAY_USE_AI && /)
  })

  it('puts the audit where the code runs it: as soon as the name and place are saved, before the authorization', () => {
    // The app starts the first scan in the step that saves the profile (name and place), and that step comes before
    // the authorization in setup.
    const flow = read('apps/app/src/onboarding/Flow.tsx')
    expect(flow).toMatch(/api\.saveProfile\([\s\S]{0,600}api\.startScan\(\)/)
    const order = read('apps/app/src/onboarding/state.ts')
    expect(order.indexOf("'audit'")).toBeGreaterThan(order.indexOf("'jurisdiction'"))
    // And the API lets a scan run without a signature: searching needs none (identity.ts allowSearch), removal does.
    const search = read('apps/api/src/identity.ts')
    const allowSearch = search.slice(search.indexOf('export async function allowSearch'), search.indexOf('/**', search.indexOf('export async function allowSearch')))
    expect(allowSearch.length).toBeGreaterThan(200)
    expect(allowSearch).not.toMatch(/\.authorization\b|allowRemoval\(/)
    const home = read('apps/site/src/pages/index.astro')
    expect(home.indexOf("t: 'Audit'")).toBeGreaterThan(0)
    expect(home.indexOf("t: 'Audit'")).toBeLessThan(home.indexOf("t: 'Set up'"))
    expect(home).toMatch(/As soon as you give your name and where you live, Sepia runs a free check/)
    expect(faq.find((f) => /free audit/i.test(f.q))!.a).toMatch(/starts as soon as you give your name and where you live, before you sign anything/)
    expect(read('apps/site/src/pages/how-it-works.astro')).toMatch(/The audit starts as soon as you give your name and where you live, before you sign anything/)
    expect(read('apps/app/app/register.tsx')).toMatch(/starts as soon as you give your name and where you live, before you sign anything/)
  })

  it('prints the one list of limits wherever the plans are sold, word for word', () => {
    for (const path of ['apps/site/src/pages/pricing.astro', 'apps/site/src/pages/how-it-works.astro', 'apps/app/app/pricing.tsx']) expect(read(path), path).toMatch(/LIMITS\.map\(/)
    const answer = faq.find((f) => /can.t Sepia do yet/i.test(f.q))!.a
    const doc = read('docs/PRICING.md').split('\n')
    for (const limit of LIMITS) {
      expect(answer).toContain(limit)
      expect(doc, limit).toContain(`- ${limit}`)
    }
    expect(doc.filter((l) => l.startsWith('- It ') || l.startsWith('- There are no')).length).toBe(LIMITS.length)
  })

  it('does not describe the per-profile spend cap as built before a setting for it exists', () => {
    const settings = `${read('packages/agent/src/config.ts')}\n${read('.env.example')}`
    const built = /SPEND|_PER_(MONTH|YEAR)|perMonth|perYear|monthlyCap|yearlyCap/i.test(settings)
    if (built) return // Then hold the $3 and $25 in the docs to the defaults, like the letter pace above.
    for (const path of ['docs/PRICING.md', 'docs/costs.md']) {
      const text = read(path).replace(/\s+/g, ' ')
      const at = text.indexOf('$3 a month and $25 a year')
      expect(at, path).toBeGreaterThan(0)
      expect(text.slice(Math.max(0, at - 120), at), path).toMatch(/Decided, not built yet/)
      expect(text, path).not.toMatch(/AI work stops for that profile/)
    }
  })

  it('keeps phone numbers out of letters and searches the only way it can today: the app never saves one on the profile', () => {
    // The profile route still accepts `phone`, and core would put a stored one in two letters and in a search that
    // takes it. Until that path is removed, the claim "phone numbers are not sent to a broker or a site" rests on
    // the app's one saveProfile call. The phone numbers a person adds for matching are kept elsewhere (the hints).
    const callers = [...files('apps/app/app', /\.tsx$/), ...files('apps/app/src', /\.tsx?$/, /apps\/app\/src\/api\//)].filter((path) => read(path).includes('api.saveProfile('))
    expect(callers).toEqual(['apps/app/src/onboarding/Flow.tsx'])
    const call = read(callers[0]!).match(/api\.saveProfile\(\{[^\n]*\}\)/)![0]
    expect(call).not.toMatch(/phone/i)
    // A profile as that call saves it: no letter and no search carries a phone.
    const saved: Profile = { legalName: 'Jordan Kim', jurisdiction: 'us-ca', knownEmails: ['jordan@example.com'], replyTo: 'jordan.k7x2@mail.example.com', city: 'Oakland', region: 'California', country: 'United States' }
    const kinds: LetterKind[] = ['request', 'reminder', 'final_notice', 'refuse_id', 'more_info', 'refusal_response', 'deletion_followup']
    const sent = Date.UTC(2026, 10, 2)
    const request: Request = { ref: sample.REF, brokerId: sample.broker.id, jurisdiction: 'us-ca', channel: 'email', state: 'sent', escalation: 0, refusals: 0, sentAt: sent, dueAt: sent + 45 * DAY, answered: [], deletionChased: false }
    for (const kind of kinds) expect(letter({ kind, profile: saved, broker: sample.broker, request, now: sent + 50 * DAY }).body, kind).not.toMatch(/phone/i)
    for (const site of peopleSearchSites.filter((s) => s.searchInputs.includes('phone'))) expect(searchFor(site, saved)?.inputs ?? {}).not.toHaveProperty('phone')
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
    for (const must of [/sign-in email/i, /Google/, /network part of the IP address/, /mailbox address/]) expect(plain).toMatch(must)
    // Cards and the activity log are encrypted since the release that encrypts them (store.ts addTask, addEvent).
    const secret = encrypted.map((l) => l.what).join(' ')
    for (const must of [/Needs you/, /activity log/i, /from and to addresses/]) expect(secret).toMatch(must)
    // The sign-in tables really are plain columns: if they become encrypted, move the line (and this check).
    expect(read('packages/db/src/auth-schema.ts')).toMatch(/email: text\('email'\)/)
  })

  it('places every text and JSON column of the database under a line of the page', () => {
    const inSchema: string[] = []
    for (const path of ['packages/db/src/schema.ts', 'packages/db/src/auth-schema.ts']) {
      let table = ''
      for (const line of read(path).split('\n')) {
        const t = line.match(/^export const \w+ = pgTable\(\s*['"](\w+)['"]/)
        if (t) table = t[1]!
        const c = line.match(/^\s+(\w+): (?:text|jsonb)\(['"]\w+['"]/)
        if (c && table) inSchema.push(`${table}.${c[1]}`)
      }
    }
    expect(inSchema.length).toBeGreaterThan(150)
    const placed = [...Object.keys(ENCRYPTED), ...Object.keys(MIXED), ...Object.keys(PLAIN_PERSONAL), ...Object.entries(OTHER).flatMap(([t, cols]) => cols.split(' ').map((c) => `${t}.${c}`))]
    // A column in the schema and not in test/stored-columns.ts: decide what the security page says about it first.
    expect(inSchema.filter((c) => !placed.includes(c))).toEqual([])
    expect(placed.filter((c) => !inSchema.includes(c))).toEqual([])
    expect(new Set(placed).size).toBe(placed.length)

    const said = (list: { what: string }[], words: RegExp) => list.some((l) => new RegExp(words.source, 'i').test(l.what))
    for (const [column, e] of Object.entries({ ...ENCRYPTED, ...MIXED })) {
      expect(read(e.file), `${column} is encrypted in ${e.file}`).toMatch(e.proof)
      expect(said(encrypted, e.page), `${column}: no encrypted line says ${e.page}`).toBe(true)
    }
    for (const [column, words] of Object.entries({ ...PLAIN_PERSONAL, ...Object.fromEntries(Object.entries(MIXED).map(([c, m]) => [c, m.plain])) })) {
      expect(said(notEncrypted, words), `${column}: no not-encrypted line says ${words}`).toBe(true)
    }
  })

  it('names the company behind every credential the code reads', () => {
    const names = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|TOKEN|SECRET|PASS|AUTH|HEADERS|PASSPHRASE|KEY_ID|CLIENT_ID|DSN|CDP_URL)\b/g
    const code = [
      ...files('apps/api/src', /\.ts$/), ...files('apps/app/src', /\.tsx?$/), ...files('apps/app/app', /\.tsx$/), ...files('services/browser/app', /\.py$/),
      ...['agent', 'mail', 'db', 'core', 'contracts'].flatMap((p) => files(`packages/${p}/src`, /\.ts$/)),
      '.env.example', 'deploy/production.env.example',
    ]
    const found = [...new Set(code.flatMap((path) => read(path).match(names) ?? []))].sort()
    expect(found.length).toBeGreaterThan(15)
    // A credential that is not in test/stored-columns.ts CREDENTIALS: say on the security page who receives what.
    expect(found.filter((name) => !(name in CREDENTIALS))).toEqual([])
    const internal = ['ours', 'self', 'dev', 'not on the hosted service']
    for (const company of new Set(Object.values(CREDENTIALS).filter((c) => !internal.includes(c)))) expect(recipients.some((r) => r.who.includes(company)), company).toBe(true)
    // Expo's push service takes no key, so it is found by its address.
    expect(code.some((path) => read(path).includes('https://exp.host'))).toBe(recipients.some((r) => r.who.includes('Expo')))
    // A hosted browser from another company is on no list, so the hosted service's example may not turn one on.
    const hosted = envFile('deploy/production.env.example')
    expect(`${hosted.BROWSER_PROVIDER ?? ''} ${hosted.BROWSER_SEARCH_FALLBACKS ?? ''} ${hosted.BROWSER_CDP_URL ?? ''}`).not.toMatch(/cdp|wss?:/)
    // Nor a model server other than OpenRouter: the page names OpenRouter as the one that gets what the model reads.
    expect(hosted.MODEL_BASE_URL ?? '').toBe('')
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
