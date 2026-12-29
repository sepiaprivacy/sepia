// The honesty rule, as tests: every public and in-app sentence is true, or it is not there.
//
// Three kinds of check. (1) Numbers the copy says come from the same data and code the product runs on. (2) The words
// of claims this product once made and cannot keep are banned from every file a person reads. (3) The pages that list
// facts (what is encrypted, who receives data, the pricing table) match the lists they are written from.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ADDED_PRICE, AI_LIMIT_LINE, ANYBODY, comparison, COUNSEL_REVIEWED, FEATURES, LIMITS, optOutsSoon, PLANS, SEARCHED_AGAIN, TESTING } from '@sepia/brand'
import { ProfileInput, SearchInputs } from '../../../packages/contracts/src/index.ts'
import { DAY, LAWS, letter, MAX_PEOPLE, PLAN_SIZES, planPriceUsd, sharedLimitUsd, type LetterKind, type Profile, type Request } from '@sepia/core'
import { peopleSearchSites } from '@sepia/broker-data/people-search'
import { EXPORT_COVERAGE } from '../../api/src/account.ts'
import { auditSites as apiAuditSites, searchAgainAt } from '../../api/src/people-search.ts'
import { PUSH_TEXT } from '../../api/src/push.ts'
import { readConfig } from '../../../packages/agent/src/config.ts'
import { envPeopleSearchMode, searchFor } from '../../../packages/agent/src/people-search.ts'
import { AUDIT_SITES, CATALOG_SITE_COUNT } from '../../app/src/data/fieldSites.ts'
import { audit, AUDIT_MAY_USE_AI, LETTERS_PER_DAY, LISTING_SHOTS, SIGN_IN_EMAIL_IN_LETTERS, weeksToWriteAll } from '../src/lib/audit'
import { faq } from '../src/lib/faq'
import { listing, lookers, SOURCES } from '../src/lib/harm'
import { legalFacts } from '../src/lib/legal'
import { coverage } from '../src/lib/registry'
import { availability } from '../src/lib/site'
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
  'docs/spend-limits.md',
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
    if (read('apps/app/app/search/[id].tsx').includes('resultsScreenshotUrl')) return
    for (const f of FEATURES) expect(f.label).not.toMatch(/results page/i)
    for (const f of faq) expect(f.a, f.q).not.toMatch(/results page/i)
    for (const path of ['apps/site/src/pages/index.astro', 'apps/site/src/pages/pricing.astro', 'apps/app/app/pricing.tsx', 'apps/app/app/register.tsx', 'docs/PRICING.md']) expect(read(path), path).not.toMatch(/results page/i)
  })

  it('counts nothing down to zero in the hero: that would promise that brokers delete', () => {
    expect(read('apps/site/src/pages/index.astro')).not.toMatch(/data-points|data-status/)
    expect(read('apps/site/src/scripts/hero.ts')).not.toMatch(/data-points|data-status/)
  })

  it('gives every fact about harm on the home page a first-hand source, and says the listing is made up', () => {
    const home = read('apps/site/src/pages/index.astro')
    for (const s of Object.values(SOURCES)) {
      expect(s.url).toMatch(/^https:\/\/([\w-]+\.)*(justice\.gov|ojp\.gov|ftc\.gov|techsafety\.org)\//)
      expect(s.readAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
    for (const l of lookers) expect(Object.values(SOURCES), l.t).toContain(l.source)
    // The page draws the fact and its link together, and one shape for each person.
    expect(home).toContain('{l.fact} <a href={l.source.url}')
    expect(home.match(/data-shapes="([^"]+)"/)![1]!.split(',')).toHaveLength(lookers.length)
    expect(home).toContain('An example with a made-up person.')
    expect(listing.find((l) => l.field === 'Phone')!.value).toMatch(/555-01\d\d$/) // reserved for fiction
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
    expect(answer).toContain(`searches ${audit.count} people-search sites`)
    for (const name of audit.names) expect(answer).toContain(name)
    expect(answer).toMatch(/does not prove you are not listed/)
  })

  it('says the audit searches its sites, and that a site can turn the search away, wherever the number is given', () => {
    // The number is how many sites are searched. How many of them let the hosted browser read them is not measured:
    // the repo's own record is 1 of 7 from the Docker browser (README, docs/ROADMAP.md "Find your listing"). So no
    // page says the audit "reads" them (the banned phrases below), and the pages that explain the audit say what
    // happens when a site refuses. Lift this only with a measured hosted read rate on file in docs/ROADMAP.md.
    const hedge = 'A site that asks for a human check, wants something first, refuses or cannot be read is shown as such.'
    for (const path of ['apps/site/src/pages/index.astro', 'apps/site/src/pages/pricing.astro', 'apps/site/src/pages/how-it-works.astro', 'apps/site/src/lib/faq.ts', 'apps/app/app/pricing.tsx']) expect(read(path), path).toContain(hedge)
    // The app shows those states under these words.
    const shown = read('apps/app/src/lib/search-proof.ts')
    for (const words of ["none: 'No match shown'", "captcha_failed: 'Asked for a human check'", "blocked: 'Refused to let us look'", "wants_email: 'Wants an email address'", "failed: 'Could not be read'"]) expect(shown).toContain(words)
    // What one page said on one day is never turned into this.
    for (const path of ['apps/app/src/lib/search-proof.ts', 'apps/app/src/components/SiteProof.tsx']) expect(read(path), path).not.toMatch(/(you are|is) not listed/i)
    expect(read('docs/ROADMAP.md')).toMatch(/Find your listing/)
  })

  it('says how many listings get a screenshot wherever the app mentions listing screenshots', () => {
    for (const path of ['apps/app/src/onboarding/screens/Audit.tsx', 'apps/app/src/onboarding/screens/Finish.tsx', 'apps/app/src/frame/sheets.tsx']) expect(read(path), path).toContain(`up to ${LISTING_SHOTS} listings`)
  })

  it('says which sites the free audit covers the way the code picks them: plain code, not "no account"', () => {
    // 43 catalog sites can be searched without an account; the audit covers the ones marked plainSearch.
    expect(apiAuditSites().length).toBeLessThan(peopleSearchSites.filter((s) => s.active && typeof s.searchUrl === 'string' && s.searchUrl !== 'unknown' && s.needsAccount !== true).length)
    for (const path of ['apps/app/src/onboarding/screens/Finish.tsx']) expect(read(path), path).toMatch(/Sepia can search with plain code/)
    // Where the results are shown it is said in plain words, with the number: these sites, and there are others.
    for (const path of ['apps/app/src/onboarding/screens/Audit.tsx', 'apps/app/app/search/[id].tsx']) {
      expect(read(path), path).toMatch(/There are other(s| sites we do not search)/)
      expect(read(path), path).not.toMatch(/(without|no|need) an? account/i)
    }
    expect(FEATURES[0]!.label).toBe('Audit of the people-search sites Sepia can search with plain code')
  })
})

describe('claims the product cannot keep are not made anywhere', () => {
  const NO_MONTHLY = 'Sepia sells yearly plans only: no monthly plan is offered, priced or named as a choice'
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
    [/\breads? (\$?\{[\w.]+\}|\d+) (people-search )?sites|sites (it|Sepia) can read\b|sites read, \d/i, 'no measured hosted read rate is on file: the audit searches a site, and the site may turn it away'],
    [/(read|searched) without an account/i, 'the free audit covers the sites marked for plain code, not every site with a no-account search'],
    [/every listing|each listing found|Each listing, with/i, 'a scan screenshots at most 3 listings per site'],
    [/takes a minute|Nothing is sent to anyone/i, 'the audit sends the name and place to the sites before any approval, and its time is not measured'],
    [/Before the audit runs/i, 'the audit runs before the authorization is signed'],
    [/first part of the card|can see each other.s names|see each other.s totals|within about 90 days|we keep those too/i, 'the privacy policy says what the code does: fixed push text, names for owner and admins only, a "not me" listing emptied at once, inbound originals deleted on handling'],
    [/sessions with IP address and browser|its IP address and its browser|does not yet include people-search screenshots/i, 'sessions keep a device label and the network part of the address; the export holds screenshots, devices and the plan'],
    [/a right to (have personal data deleted|deletion)|is the strongest for this|makes registered brokers publish/i, 'no unreviewed statement of what a law gives or requires'],
    [/kept failing\. Open|Remove your \$\{[\w.]+\} listing yourself|over several hours/i, 'a failed opt-out goes to the operator, not to the customer as a chore'],
    // The owner's decision: yearly plans only. A cap "in a month" and what somebody else sells by the month are not
    // offers, and stay.
    [/\/\s?month\b|\bor \$\d[\d.,]* (a|per) month\b/i, NO_MONTHLY],
    [/\b(billed|bills?|billing|charged|paid|pay|renew(s|ing)?) (monthly|by the month|each month|every month|month to month)\b|\bmonth-to-month\b/i, NO_MONTHLY],
    [/\bmonthly (plan|price|pricing|billing|subscription|payment|option|rate)s?\b/i, NO_MONTHLY],
    [/label: 'Monthly'|>\s*Monthly\s*<|\b(yearly|annual(ly)?) (or|and) monthly\b|\bmonthly (or|and) (yearly|annual(ly)?)\b/i, NO_MONTHLY],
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

  it('catches the words of a monthly offer, and leaves honest uses of the word alone', () => {
    const hit = (text: string) => banned.some(([pattern, why]) => why === NO_MONTHLY && pattern.test(text))
    for (const offer of ['or $8/month', '$15/month', '$8.00 /month', '${price}/month', 'or $8 a month', 'billed monthly', 'A plan paid by the month sends 3 a day', "{ id: 'monthly', label: 'Monthly' }", 'Yearly or monthly', 'for the same period, monthly or yearly', 'a day on a monthly plan']) expect(hit(offer), offer).toBe(true)
    for (const honest of ['$11 of model calls in any 30 days', 'Starter is $19 a month', 'Raise the daily stop, also when nobody is at the monthly cap', 'We have not measured a typical month yet', "s.period === 'monthly' ? 'Monthly' : 'Yearly'", '$69/year', 'billed yearly']) expect(hit(honest), honest).toBe(false)
  })

  /**
   * "Monthly" and searching or checking in one sentence, in either order. Line breaks and dashes count as spaces. That a
   * site is looked at 30 days after a removal is true and may be said; that the sites are searched every month is not.
   */
  const MONTHLY_SEARCH = [
    /\b(monthly|(every|each|once a|per) (calendar )?month)\b[^.|!?;:]{0,60}\b(re ?check|re ?scan|scan|check|search)/i,
    /\b(re ?check|re ?scan|scan|check|search)(s|ed|es|ing|ning)?\b[^.|!?;:]{0,70}\b(monthly|(every|each|once a|per) (calendar )?month)\b/i,
  ]
  const claimsMonthly = (text: string) => {
    const flat = text.replace(/\n\s*(\/\/|\*)/g, ' ').replace(/[-‑\s]+/g, ' ')
    return MONTHLY_SEARCH.map((p) => flat.match(p)?.[0]).find(Boolean) ?? null
  }

  it('never says that people-search sites are searched every month: the limits do not allow it', () => {
    const told = [
      ...COPY,
      'README.md',
      'docs/ROADMAP.md',
      'docs/ARCHITECTURE.md',
      'docs/billing.md',
      'docs/self-host.md',
      ...files('apps/app/store', /\.(json|txt|md)$/),
      // What the cards, the feed and the report say.
      'apps/api/src/cards.ts',
      'apps/api/src/people-search.ts',
      'packages/agent/src/people-search.ts',
      'packages/agent/src/tools.ts',
    ]
    const hits = told.flatMap((path) => (claimsMonthly(read(path)) ? [`${path}: "${claimsMonthly(read(path))}"`] : []))
    // One file says it is not so.
    expect(hits.filter((h) => !/^packages\/brand\/src\/plans\.ts: .*(no copy says|searched every month)/.test(h))).toEqual([])
    expect(read('packages/brand/src/plans.ts')).toContain('So no copy says that the sites are searched every month.')
  })

  it('catches the old wording wherever it comes back, and leaves a month that is about something else alone', () => {
    for (const lie of ['Monthly re-check of people-search sites', "rescans: 'Monthly, people-search scans only'", 'Only people-search sites are re-checked each month.', 'checks people-search sites again every month', 'The people-search sites are checked again\n  every month.', 'so with a plan Sepia searches again each month', ' A new scan runs every month.', 'We check that it is gone at the next monthly scan.', 'Monthly check: 7 people-search sites searched', 'and re-checks monthly', '| Monthly re-scan and re-removal | built |', 'Every month your agent searches the sites again']) expect(claimsMonthly(lie), lie).not.toBeNull()
    for (const fine of [SEARCHED_AGAIN, 'Starter is $19 a month', '$11 of model calls in any 30 days', 'We have not measured a typical month yet', 'The $11 limit is for 30 days. Scans have 30 percent of it.', 'A site is searched again about every three months', 'A free account that comes back a month later gets one fresh audit']) expect(claimsMonthly(fine), fine).toBeNull()
  })

  it('says how often a site is searched again as the scheduler and the limits make it', () => {
    const T = Date.UTC(2027, 0, 4)
    const gone = { status: 'removed' as const, name: 'x', submittedAt: null, approvedAt: null, removedAt: T, returnedAt: null }
    // "About every three months, and sooner where a listing was just removed or came back."
    expect((searchAgainAt(T, []) - T) / DAY).toBe(90)
    expect((searchAgainAt(T, [gone]) - T) / DAY).toBe(30)
    expect((searchAgainAt(T, [{ ...gone, status: 'opted_out', removedAt: null, returnedAt: T }]) - T) / DAY).toBe(30)
    expect(SEARCHED_AGAIN).toBe('People-search sites are searched again about every three months, and sooner where a listing was just removed or came back. Removal work goes first, and some sites turn the search away.')
    // "Removal work goes first": for a site searched before, what waiting removal costs is asked before each search.
    expect(read('apps/api/src/people-search.ts')).toMatch(/opts\.again \? await removalFirst\(/)
    // Told beside the plans, in the table, in the limits and on the pages, and marked as in testing.
    const row = FEATURES.find((f) => /searched again/.test(f.label))!
    expect(row.label).toMatch(/about every three months, sooner after a removal or a return/)
    expect(row.plans).toEqual({ free: false, sepia: TESTING, self: TESTING })
    expect(LIMITS.some((l) => /about every three months, sooner where a listing was just removed or came back, and some sites turn every search away\. Removal goes first, so searching again waits/.test(l))).toBe(true)
    for (const path of ['apps/site/src/pages/index.astro', 'apps/site/src/pages/how-it-works.astro']) expect(read(path), path).toContain('{SEARCHED_AGAIN}')
    const pages = ['README.md', 'docs/ROADMAP.md', 'docs/ARCHITECTURE.md', 'docs/self-host.md', 'apps/site/src/pages/pricing.astro', 'apps/app/store/apple.json', 'apps/app/store/google/en-US/full_description.txt', 'apps/api/marketing/2026-12-what-your-agent-does.md', 'apps/api/marketing/lifecycle/audit-found-listings.md']
    for (const path of pages) {
      const text = read(path).replace(/\s+/g, ' ')
      expect(text, path).toMatch(/again,?(\*\*)? about every three months/)
      expect(text, path).not.toMatch(/two months or longer|again,? in turns/)
    }
  })

  it('says one thing about who can be added: anybody, wherever they live', () => {
    // The code asks for no address and compares none (apps/api/src/household.ts).
    expect(read('apps/api/src/household.ts')).not.toMatch(/\.(city|region|postalCode|street)\b/)
    for (const path of ['apps/site/src/pages/pricing.astro', 'apps/site/src/lib/faq.ts', 'apps/app/app/(tabs)/settings.tsx']) expect(read(path), path).toMatch(/\$?\{ANYBODY\}/)
    expect(ANYBODY).toBe('They do not have to live with you or be related to you.')
    expect(read('apps/site/src/pages/terms.astro')).toContain('They do not have to live together or be related.')
    for (const path of COPY) expect(read(path), path).not.toMatch(/adults you live with|people in one household|a family member/i)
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
    // Also while the rest of the updates are switched off (CUSTOMER_UPDATES), and from the job that really runs.
    const notices = read('apps/api/src/notices.ts')
    const sent = /updatesOnFor\(deps\.env, s\.email\) \? dueNow\(s\) : questionsOnly\(s\)/.test(notices) && /updatesTick: async \(\) => \{\s+const report = await sendUpdates\(deps\)/.test(read('apps/api/src/runtime.ts'))
    expect(sent).toBe(true)
    if (sent) return
    for (const path of COPY) expect(read(path), path).not.toMatch(/we.ll email you when something needs you|we email you when something needs you/i)
  })

  it('does not tell search engines a plan is in stock while nobody can buy', () => {
    for (const path of files('apps/site/src/pages', /\.astro$/)) {
      const text = read(path)
      if (!text.includes('schema.org/')) continue
      expect(text, path).not.toMatch(/schema\.org\/InStock/)
      if (text.includes('availability')) expect(text, path).toContain('availability: availability(p)')
    }
    // Vitest builds nothing, so the switch is on its default here: closed.
    for (const p of PLANS) expect(availability(p)).toBe('https://schema.org/PreOrder')
    // With sign-ups open and nothing for sale, only what a person can have now is in stock (checked on the build, below).
    expect(read('apps/site/src/lib/site.ts')).toMatch(/WAITLIST \? 'PreOrder' : FOR_SALE \|\| p\.id === 'free' \|\| p\.id === 'self' \? 'InStock' : 'OutOfStock'/)
  })

  it('never shows a button that sells a plan nobody can buy, and says so in one line', () => {
    const lib = read('apps/site/src/lib/site.ts')
    expect(lib).toMatch(/FOR_SALE = !WAITLIST && import\.meta\.env\.PUBLIC_PLANS_FOR_SALE === 'true'/)
    // The plan buttons take their words and their link from the one switch, never from the plan table directly.
    const grid = read('apps/site/src/components/PlanGrid.astro')
    expect(grid).toContain('{planCta(p)}')
    expect(grid).not.toMatch(/ctaLabel\(p\.cta\)|>\{p\.cta\}/)
    expect(grid).toContain("{BY_CODE && 'Plans cannot be bought yet. A code unlocks removal, free, for a set time. '}")
    // The site and the app are built together, from one repository variable: they cannot disagree.
    expect(read('.github/workflows/deploy.yml')).toMatch(/PUBLIC_PLANS_FOR_SALE=\$\{\{ vars\.REVENUECAT_WEB_KEY && 'true' \|\| 'false' \}\}/)
    // The app shows the same line, and offers no plan to buy, when the API says nothing is for sale.
    for (const path of ['apps/app/app/plan.tsx', 'apps/app/app/pricing.tsx', 'apps/app/src/onboarding/screens/Finish.tsx']) expect(read(path), path).toMatch(/NOT_FOR_SALE/)
    expect(read('apps/app/src/lib/words.ts')).toContain('Plans cannot be bought yet. A code unlocks removal')
  })

  describe('built with sign-ups open, plans by code and letters held', () => {
    const load = async (env: Record<string, string>) => {
      vi.resetModules()
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
      const site = await import('../src/lib/site')
      const { faq: questions } = await import('../src/lib/faq')
      vi.unstubAllEnvs()
      vi.resetModules()
      return { site, questions }
    }
    const legal = { PUBLIC_LEGAL_ENTITY: 'Example Labs LLC', PUBLIC_LEGAL_ADDRESS: '1 Example Street, Springfield, OH 45501', PUBLIC_LEGAL_EFFECTIVE: '2027-01-15' }
    const open = { PUBLIC_WAITLIST: 'false', ...legal }

    it('says where a code comes from, and search engines are not told of an offer that does not exist', async () => {
      const { site, questions } = await load(open)
      expect(site.BY_CODE).toBe(true)
      expect(questions.find((f) => f.q === 'How do I get removal today?')!.a).toMatch(/Plans cannot be bought yet, so for now we give codes to a limited number of people\./)
      expect(PLANS.map((p) => site.availability(p).split('/').pop())).toEqual(['InStock', 'OutOfStock', 'InStock'])
      // The plan is an offer for each number of people, at its own price, and none of them can be had yet.
      const offers = PLANS.filter((p) => p.id === 'sepia').flatMap((p) => site.offersOf(p, 'https://example.com/pricing'))
      expect(offers.map((o) => Number(o.price))).toEqual(PLAN_SIZES.map(planPriceUsd))
      expect(new Set(offers.map((o) => o.availability))).toEqual(new Set(['https://schema.org/OutOfStock']))
      // Once there is a store the question is gone, and so it is while the waitlist is on.
      const sale = await load({ ...open, PUBLIC_PLANS_FOR_SALE: 'true' })
      expect(sale.questions.some((f) => /access code/i.test(f.a))).toBe(false)
      expect(faq.some((f) => /access code/i.test(f.a))).toBe(false)
      expect(read('apps/site/src/pages/self-host.astro')).toContain("BY_CODE ? 'the hosted audit is free. Hosted plans cannot be bought yet'")
    })

    it('says that letters have not started wherever it says how fast they go, only while they are held', async () => {
      const time = (q: typeof faq) => q.find((f) => f.q === 'How long does it take?')!.a
      const held = await load({ ...open, PUBLIC_LETTERS_HELD: 'true' })
      expect(time(held.questions)).toContain(held.site.LETTERS_HELD_LINE)
      expect(time((await load(open)).questions)).not.toMatch(/have not started/)
      for (const path of ['index.astro', 'how-it-works.astro']) expect(read(`apps/site/src/pages/${path}`), path).toContain('{LETTERS_HELD && ` ${LETTERS_HELD_LINE}`}')
      expect(read('apps/site/src/components/PlanGrid.astro')).toContain('{LETTERS_HELD && LETTERS_HELD_LINE}')
      expect(read('deploy/Dockerfile.web')).toMatch(/PUBLIC_LETTERS_HELD=\$\{PUBLIC_LETTERS_HELD\}/)
      expect(read('.github/workflows/deploy.yml')).toMatch(/PUBLIC_LETTERS_HELD=\$\{\{ vars\.PUBLIC_LETTERS_HELD \|\| 'false' \}\}/)
    })

    it('loads no waitlist script, and the app shows no waitlist section', () => {
      expect(read('apps/site/src/layouts/Base.astro')).toContain('{WAITLIST && <Waitlist />}')
      expect(read('apps/app/app/(tabs)/information.tsx')).toContain('{waitlist ? <DisclosureEntry field="waitlistEmail" /> : null}')
    })

    it('the app ties a code to whoever typed it, and puts using a typed code first', () => {
      const form = read('apps/app/src/auth/AuthForm.tsx')
      expect(form).toContain('await remember({ email })')
      expect(form).toContain("await remember('google')")
      expect(read('apps/app/src/auth/CodeSync.tsx')).toContain('await memory.codeFor(email)')
      expect(read('apps/app/src/onboarding/screens/Finish.tsx')).toContain("variant={byCode && codeTyped ? 'ghost' : 'primary'}")
      expect(read('apps/app/src/billing/CodeField.tsx')).toContain("variant={typed ? 'primary' : 'secondary'}")
    })

    it('an old waitlist link in the app ends on our own page, not on a list of routes', () => {
      expect(read('apps/app/app/+not-found.tsx')).toContain('title="This page" quiet="isn\'t here."')
      const { plugins } = JSON.parse(read('apps/app/app.json')).expo as { plugins: (string | [string, Record<string, unknown>])[] }
      expect(plugins.find((p) => p[0] === 'expo-router')).toEqual(['expo-router', { sitemap: false }])
    })

    it('"code" on a plan means the access code: the source is called the source', () => {
      expect(PLANS.find((p) => p.id === 'self')!.cta).toBe('View the source')
      for (const path of COPY.filter((p) => /\.(astro|tsx?)$/.test(p) && p !== 'apps/site/src/pages/self-host.astro')) expect(read(path), path).not.toMatch(/get the code/i)
    })
  })

  it('leaves no waitlist behind when sign-ups are open: every mention hangs on the switch', () => {
    // A page or component that says the word must read the switch (or be the form itself, drawn only by one that does).
    const only = new Set(['apps/site/src/components/WaitlistForm.astro'])
    const says = files('apps/site/src', /\.(astro|ts)$/).filter((path) => /waitlist|not open yet|early 2027|sign-ups open/i.test(read(path)))
    expect(says.length).toBeGreaterThan(5)
    for (const path of says.filter((x) => !only.has(x) && x !== 'apps/site/src/layouts/Base.astro' && x !== 'apps/site/src/scripts/engine.ts' && x !== 'apps/site/src/layouts/Legal.astro')) expect(read(path), path).toMatch(/\bWAITLIST\b/)
    // The legal pages' notice hangs on the legal facts, which a build with sign-ups open cannot be without.
    expect(read('apps/site/src/layouts/Legal.astro')).toMatch(/!legal\.complete && <><strong>Not in force yet/)
    // And the page itself is not built.
    expect(read('apps/site/src/pages/[waitlist].astro')).toMatch(/getStaticPaths = \(\) => \(WAITLIST \? \[/)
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
    expect(flow).toMatch(/const startAudit = [\s\S]{0,200}api\.startScan\(\)/)
    // (An audit-only install asks for the optional details in between. The site describes the hosted flow here.)
    expect(flow).toMatch(/api\.saveProfile\([\s\S]{0,600}if \(!ctl\.auditOnly\) await startAudit\(\)/)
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
    const how = read('apps/site/src/pages/how-it-works.astro')
    expect(how).toMatch(/The audit starts as soon as you give your name and where you live, before you sign anything/)
    // The same page may not say the opposite further down: the signature comes before anything is sent, not before the audit.
    expect(how).toMatch(/Before any letter, form or opt-out goes out, you sign a one-page authorization/)
    expect(how).not.toMatch(/Before the audit runs/)
    expect(read('apps/app/app/register.tsx')).toMatch(/starts as soon as you give your name and where you live, before you sign anything/)
    // The first screen of setup says what the audit sends, and what waits for approval.
    expect(read('apps/app/src/onboarding/screens/Hook.tsx')).toContain('The audit is free. It searches people-search sites for your name and place. No letter or opt-out is sent until you approve it.')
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
    if (built) return // Then hold the figures in the docs to the defaults, like the letter pace above.
    for (const path of ['docs/PRICING.md', 'docs/spend-limits.md']) {
      const text = read(path).replace(/\s+/g, ' ')
      const at = text.indexOf('$3 a month and $25 a year')
      expect(at, path).toBeGreaterThan(0)
      expect(text.slice(Math.max(0, at - 120), at), path).toMatch(/Decided, not built yet/)
      expect(text, path).not.toMatch(/AI work stops for that profile/)
    }
  })

  it('keeps phone numbers out of letters and searches by having nowhere to put one', () => {
    // A profile holds no phone number: the route's input has no such field, the stored profile no such column, and
    // the search inputs no such value. The phone numbers a person adds for matching are kept elsewhere (the hints)
    // and never leave Sepia.
    expect(Object.keys(ProfileInput.shape)).not.toContain('phone')
    expect(Object.keys(SearchInputs.shape)).not.toContain('phone')
    expect(read('packages/db/src/schema.ts').match(/export const customers = pgTable[\s\S]*?\n\}, /)![0]).not.toMatch(/phone/i)
    // And one smuggled into the object is read by nothing: no letter of any kind and no search carries it.
    const saved = { legalName: 'Jordan Kim', jurisdiction: 'us-ca', knownEmails: ['jordan@example.com'], replyTo: 'jordan.k7x2@mail.example.com', city: 'Oakland', region: 'California', country: 'United States', phone: '+1 510 555 0100' } as Profile
    const kinds: LetterKind[] = ['request', 'reminder', 'final_notice', 'refuse_id', 'more_info', 'refusal_response', 'deletion_followup', 'confirm_by_reply', 'form_fallback', 'rerequest']
    const sent = Date.UTC(2026, 10, 2)
    const request: Request = { ref: sample.REF, brokerId: sample.broker.id, jurisdiction: 'us-ca', channel: 'email', state: 'sent', escalation: 0, refusals: 0, sentAt: sent, dueAt: sent + 45 * DAY, answered: [], deletionChased: false }
    for (const kind of kinds) expect(letter({ kind, profile: saved, broker: sample.broker, request, now: sent + 50 * DAY }).body, kind).not.toMatch(/phone|555/i)
    const takesPhone = peopleSearchSites.filter((s) => s.searchInputs.includes('phone'))
    expect(takesPhone.length).toBeGreaterThan(0)
    for (const site of takesPhone) {
      const search = searchFor(site, saved)
      expect(search?.inputs ?? {}).not.toHaveProperty('phone')
      expect(JSON.stringify(search ?? {}), site.id).not.toMatch(/555/)
    }
  })

  it('tells buyers that AI work has a limit per person, for as long as the caps exist', () => {
    const caps = readConfig({}).caps
    const capped = caps.monthUsd > 0 || caps.yearUsd > 0
    const line = LIMITS.find((l) => /limit on AI use per person/.test(l))
    expect(!!line).toBe(capped)
    if (!capped) return
    expect(line).toBe('It works within a limit on AI use per person. The people on one plan also share a limit, which grows with each person added, so there can be less AI work for each of them than on a plan for one. At a limit, reading replies, web forms and scans wait until there is room. Letters and deadlines continue, and your activity log says so.')
    // What the line promises is what the code does: the activity line exists, and letters still go out over the cap.
    expect(read('packages/agent/src/budget.ts')).toMatch(/Your agent paused the work that uses AI: reading replies, web forms and scans\./)
    expect(read('apps/site/src/pages/terms.astro')).toMatch(/AI work has a limit per person/)
    // The limit the people on a plan share: said before anybody buys, on the plans, beside the button and in the terms.
    // "It grows with each person added" and "there can be less for each" are arithmetic, for every size.
    expect(caps.addedMonthUsd > 0 && caps.addedYearUsd > 0).toBe(true)
    for (const [first, added] of [[caps.monthUsd, caps.addedMonthUsd], [caps.yearUsd, caps.addedYearUsd]] as const) {
      for (const n of PLAN_SIZES.slice(1)) {
        expect(sharedLimitUsd(first, added, n)).toBeGreaterThan(sharedLimitUsd(first, added, n - 1))
      }
    }
    for (const n of PLAN_SIZES.slice(1)) expect(n * caps.yearUsd).toBeGreaterThan(sharedLimitUsd(caps.yearUsd, caps.addedYearUsd, n))
    expect(read('apps/site/src/pages/terms.astro')).toContain('The people on one plan also share a limit, which grows with each person added, so there can be less AI work for each of them than on a plan for one.')
    expect(AI_LIMIT_LINE).toBe('There is a limit on AI work, which the people on a plan share. At the limit, reading replies, web forms and scans wait until there is room. Letters and deadlines continue.')
    // On the two screens where the plan is bought it stands with the button: in one caption with the price that renews.
    for (const path of ['apps/app/app/plan.tsx', 'apps/app/src/onboarding/screens/Finish.tsx']) expect(read(path), path).toMatch(/\{renewsAt\([^\n]*\)\} \{AI_LIMIT_LINE\}/)
    expect(read('apps/app/app/pricing.tsx')).toContain('{AI_LIMIT_LINE}')
    expect(read('packages/agent/src/budget.ts')).toMatch(/Your household shares one limit on AI work/)
    // The page for whoever runs Sepia has the default of each setting.
    const settings = read('docs/spend-limits.md')
    for (const [name, value] of [['SPEND_CAP_MONTH_USD', caps.monthUsd], ['SPEND_CAP_YEAR_USD', caps.yearUsd], ['SPEND_CAP_ADDED_MONTH_USD', caps.addedMonthUsd], ['SPEND_CAP_ADDED_YEAR_USD', caps.addedYearUsd], ['SPEND_CAP_GLOBAL_DAY_USD', caps.globalDayUsd], ['SPEND_CAP_SCAN_SHARE', caps.scanShare]] as const) expect(settings).toContain(`| \`${name}\` | ${value} |`)
    expect(settings).toContain(`$${caps.addedYearUsd} and $${caps.addedMonthUsd} more for each person added`)
    // The self-host page names both caps, with the defaults the code uses.
    expect(read('apps/site/src/pages/self-host.astro')).toContain(`$${caps.monthUsd} of model calls in any 30 days and $${caps.yearUsd} in any 365 days`)
    expect(read('apps/site/src/pages/pricing.astro')).toContain(`$${caps.monthUsd} of model calls in any 30 days`)
  })

  it('names a law without saying what it gives, until a lawyer has reviewed the law table', () => {
    if (COUNSEL_REVIEWED) return
    expect(Object.values(LAWS).some((l) => l.verified)).toBe(false)
    expect(read('apps/app/src/profile/NameAndPlace.tsx')).toMatch(/Your letters name the \$\{law\.name\}\.\$\{COUNSEL_REVIEWED \? '' : ' A lawyer has not reviewed Sepia’s law table yet\.'\}/)
    expect(read('apps/app/src/profile/NameAndPlace.tsx')).toContain('Sepia has no privacy law on file for this place, so letters are polite requests.')
    expect(read('apps/app/app/(tabs)/information.tsx')).toMatch(/!law\.binding \? <Text variant="small">We have no privacy law on file for this place/)
    // The hero attributes the figures to the registry that publishes them.
    expect(read('apps/site/src/pages/index.astro')).toContain('California’s data broker registry publishes these figures. They are the brokers’ own.')
  })

  it('says the self-hosted audit needs what the start command really asks for', () => {
    // scripts/dev.sh --self refuses to start without a mailbox and a model. Only --audit does without, and it sends
    // nothing (audit-only.ts), so only next to that command may the page say so.
    const script = read('scripts/dev.sh')
    expect(script).toMatch(/self mode needs these in \.env/)
    expect(script).toMatch(/if \[ "\$audit" = true \]; then[\s\S]{0,400}set_env AUDIT_ONLY 1/)
    expect(read('apps/api/src/wiring.ts')).toMatch(/env\.auditOnly \? noMail\(\)/)
    const page = read('apps/site/src/pages/self-host.astro')
    expect(page).toMatch(/<code>scripts\/dev\.sh --audit<\/code>[^<]*needs no mailbox and no model key, and sends no letter, form or opt-out/)
    expect(page.match(/no mailbox|no model key|without a key/gi)).toHaveLength(2)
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

  it('the privacy policy says what a notification carries, who sees a name, what happens to a "not me" listing and to mail originals', () => {
    // Push: fixed words only (apps/api/src/push.ts), never a card's title or body.
    expect(PUSH_TEXT.own).toBe('Something in your account needs you.')
    expect(PUSH_TEXT.result).toBe('There is a result to see.')
    // Only the sentences of PUSH_TEXT can be sent (the type of `body`), with a card's id or nothing.
    expect(read('apps/api/src/push.ts')).toMatch(/type PushBody = Exclude<\(typeof PUSH_TEXT\)\[keyof typeof PUSH_TEXT\], typeof PUSH_TEXT\.title>/)
    expect(read('apps/api/src/push.ts')).toMatch(/notify\(loginId: string, alert: \{ body: PushBody; channel: string; taskId\?: string \}\)/)
    expect(privacy).toContain('A notification carries one fixed line, saying that something needs you or that there is a result to see, and at most an id the app uses to open the right card. Never what the card says, or what the result is.')
    // Household: a legal name goes to the person and to the owner and admins (who see progress), not to every member.
    expect(read('apps/api/src/household.ts')).toMatch(/name: v\.isMe \|\| v\.progress \? \(customer\?\.legalName \?\? null\) : null/)
    expect(privacy).toContain('The owner and admins of a household see each member’s name and progress totals. Other members do not.')
    // "Not me": emptied when the person says so (people-search.ts answerListing calls forgetListing at once).
    expect(read('apps/api/src/people-search.ts')).toMatch(/setListingStatus\(userId, listingId, 'rejected'\)[\s\S]{0,200}forgetListing\(userId, listingId\)/)
    expect(privacy).toContain('A listing you say is not you is emptied at once, with its screenshot. Only a scrambled record that cannot be read back is kept')
    // Inbound originals: deleted on handling; the bucket rule is the outer limit, in days.
    const days = Number(read('infra/tofu/variables.tf').match(/variable "inbound_retention_days" \{[\s\S]*?default\s*=\s*(\d+)/)![1])
    expect(days).toBeGreaterThan(0)
    expect(privacy).toContain(`One we could not read or handle is deleted by a storage rule after ${days} days.`)
  })

  it('the security page says what the export holds and what it leaves out, as the code lists it', () => {
    const left = Object.entries(EXPORT_COVERAGE).filter(([, where]) => where.startsWith('not exported'))
    expect(left.map(([table]) => table).sort()).toEqual(['billing_events', 'customer_update_keys', 'held_turns', 'profile_view_links', 'spend'])
    const said = security.match(/It leaves out (\w+) internal records: ([^<]+)/)!
    expect(said[1]).toBe('five')
    for (const words of [/AI work for your account cost/, /keeps us from sending an update twice/, /operator hold put aside/, /payment notices already processed/, /private link sent to an adult you manage/]) expect(said[2]).toMatch(words)
    // What it holds: screenshots of people-search too, the devices and the plan (account.ts).
    for (const table of ['people_search_listings', 'session', 'entitlements']) expect(EXPORT_COVERAGE[table], table).not.toMatch(/^not exported/)
    for (const words of [/your sign-in and devices/, /your plan/, /every screenshot/, /the people-search results/]) expect(security).toMatch(words)
    // Sessions: a label and the network part, in the table at the top of the page and in the app.
    expect(security).toContain('for each sign-in session a device label such as “Chrome on Mac” and the network part of the IP address')
    expect(read('apps/app/app/(tabs)/information.tsx')).toContain('a device label such as “Chrome on Mac” and the network part of its IP address')
    expect(read('apps/api/src/auth.ts')).toMatch(/ipAddress: ipHint\(session\.ipAddress \?\? null\), userAgent: session\.userAgent \? describeDevice\(session\.userAgent\) : null/)
  })

  it('makes the never-sell commitment a standing one in the terms and the policy', () => {
    for (const page of [privacy, read('apps/site/src/pages/terms.astro')]) {
      expect(page).toMatch(/survives any later change/)
      expect(page).toMatch(/binds anyone who takes over the service/)
    }
  })
})

it('the terms state the refund rule: 14 days, full price, for plans bought on the website', () => {
  const terms = read('apps/site/src/pages/terms.astro')
  expect(terms).toMatch(/within 14 days of buying it and we refund the full price, for any reason/)
  expect(terms).toContain('Apple and Google decide refunds for purchases made in their stores')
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

describe('an access code and held letters, in the app', () => {
  it('leaves the address at once, and is in no link, no path to come back to and no log', () => {
    expect(read('apps/app/app/register.tsx')).toContain('router.setParams({ code: undefined })')
    // What goes into the email and the server's address: the callback, which carries only `next`.
    expect(read('apps/app/src/auth/client.ts')).not.toMatch(/code\b/)
    expect(read('apps/app/src/auth/session.tsx')).toMatch(/await memory\.setCode\(null\)/) // signing out forgets it
    for (const path of ['apps/app/app/register.tsx', 'apps/app/src/auth/CodeSync.tsx', 'apps/app/src/billing/CodeField.tsx', 'apps/app/src/billing/useRedeemCode.ts']) expect(read(path), path).not.toMatch(/console\.|\?code=\$\{|pathname:[^}]*code: code/)
    // Used by a press of a button, never by opening a link.
    expect(read('apps/app/app/register.tsx')).toMatch(/setCode\(\{ code, use: false \}\)/)
  })

  it('no plan is offered for sale when the API has none to sell: the store is not even contacted', () => {
    const b = read('apps/app/src/billing/useBilling.ts')
    expect(b).toMatch(/const enforced = status\.data\?\.mode === 'live'\n/)
    expect(b).toMatch(/const sellsHere = enforced && status\.data!\.forSale && storeAvailable\n/)
    expect(b).toMatch(/bindBilling\(\{ mode: signedIn && sellsHere \? 'live' : 'beta'/)
    expect(b).toMatch(/const live = sellsHere && kind !== 'beta'\n/)
    // And only by a screen that shows plans: looking at the audit makes nobody known to a store.
    expect(b).toMatch(/if \(store && status\.data\) bind\(\)/)
  })

  it('explains on Home, and nowhere else, that letters have not started', () => {
    const says = ['apps/app/src/lib/home.ts', 'apps/app/app/(tabs)/home.tsx', 'apps/app/app/(tabs)/reports.tsx', 'apps/app/app/(tabs)/information.tsx', 'apps/app/app/whats-new.tsx', 'apps/app/app/request/[ref].tsx', 'apps/app/app/(tabs)/settings.tsx', 'apps/app/app/plan.tsx', 'apps/app/src/onboarding/screens/Finish.tsx', 'apps/app/src/onboarding/screens/FirstLetters.tsx'].filter((path) => /lettersHeld\(/.test(read(path)))
    expect(says).toEqual(['apps/app/src/lib/home.ts'])
  })
})

describe('docs/PRICING.md', () => {
  it('prints the same feature table as packages/brand', () => {
    const cell = (v: boolean | string) => (v === true ? '✓' : v === false ? '—' : v)
    const want = FEATURES.map((f) => `| ${f.label}${f.soon ? ' *(soon)*' : ''} | ${PLANS.map((p) => cell(f.plans[p.id])).join(' | ')} |`)
    const doc = read('docs/PRICING.md').split('\n')
    const start = doc.indexOf('| Feature | Free | Sepia | Self-hosted |')
    expect(start).toBeGreaterThan(0)
    expect(doc.slice(start + 2, start + 2 + want.length)).toEqual(want)
    expect(doc[start + 2 + want.length]).toBe('')
  })

  it('carries the owner’s prices', () => {
    const doc = read('docs/PRICING.md')
    const plan = PLANS.find((p) => p.id === 'sepia')!
    expect(doc).toContain(`**${plan.price}** ${plan.priceNote}, and ${ADDED_PRICE} for each person added`)
  })
})
