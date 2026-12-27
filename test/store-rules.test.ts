// The screens of the app keep to what each store allows (apps/app/src/billing/rules.ts, docs/billing.md "What each app
// may show"). Apple 3.1.1 forbids an app's own codes, Google wants the store's price: a screen that forgets either is a
// rejection, or an app taken down. Read from the source, because no test here can draw a phone's screen.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FEATURES, SOME_SITES_NOTE } from '../packages/brand/src/index.ts'

const root = join(import.meta.dirname, '../apps/app')
const read = (p: string) => readFileSync(join(root, p), 'utf8')
const screens = (dir: string): string[] => readdirSync(join(root, dir)).flatMap((n) => (statSync(join(root, dir, n)).isDirectory() ? screens(`${dir}/${n}`) : /\.tsx?$/.test(n) ? [`${dir}/${n}`] : []))

describe('the screens and the stores’ rules', () => {
  it('every place that takes a code, or uses one that waits, asks the rules first', () => {
    const takes = [...screens('app'), ...screens('src')].filter((f) => /<CodeField|<CodeInput|codeFor\(|memory\.code\(\)/.test(read(f)) && !/src\/(auth\/(memory|AuthForm)|billing\/CodeField)\.tsx?$/.test(f))
    expect(takes.sort()).toEqual(['app/plan.tsx', 'app/pricing.tsx', 'src/auth/CodeSync.tsx', 'src/billing/useRedeemCode.ts', 'src/onboarding/screens/Finish.tsx'])
    expect(read('app/plan.tsx')).toMatch(/\{!rules\.codes \|\| [^\n]*\? null : \(\s*<Section title=\{s\.source/)
    expect(read('app/pricing.tsx')).toMatch(/\{web && b\.signedIn && b\.status\?\.mode === 'live'[\s\S]{0,300}<CodeField/)
    expect(read('src/auth/CodeSync.tsx')).toContain('if (!rules.codes ||')
    expect(read('src/billing/useRedeemCode.ts')).toContain('enabled: rules.codes')
    // Setup and the rest go by `byCode`, which is never true on an iPhone. Sign-up gets no field at all.
    expect(read('src/onboarding/screens/Finish.tsx')).toMatch(/\{byCode \? \(\s*<CodeField/)
    expect(read('src/billing/useBilling.ts')).toMatch(/const byCode = [^\n]*&& rules\.codes/)
    expect(read('app/register.tsx')).toContain('code={!rules.codes ||')
  })

  it('removal is not offered in an app where it cannot be had', () => {
    const audit = read('src/onboarding/screens/Audit.tsx')
    expect(audit).toContain('const noOffer = billing.shut && billing.status?.removal === false')
    expect(audit).toMatch(/\) : noOffer \? \(\s*<Cta label="Open my dashboard" onPress=\{onAuditOnly\} \/>\s*\) : \(\s*<Pair>\s*<Cta label=\{hits \? 'Have Sepia remove them'/)
  })

  it('a phone’s table of plans has nothing in it that a plan bought there does not give', () => {
    const pricing = read('app/pricing.tsx')
    expect(pricing).toContain("const COLUMNS = web ? PLANS : PLANS.filter((p) => p.id !== 'self')")
    expect(pricing).toContain("web || !(f.soon || ABOUT_APPS.test(f.label) || f.label === 'Web app')")
    expect(pricing).toContain('const features = FEATURES.filter(inThisApp)')
    expect(pricing).toMatch(/\{web \? <Pressable\s+role="link"\s+accessibilityLabel=\{`\$\{self\.name\}/)
    // The rows those filters look for are there.
    for (const gone of [/iPhone (or|and) Android/, /^Web app$/]) expect(FEATURES.some((f) => gone.test(f.label)), String(gone)).toBe(true)
    // A limit instead of a stage: stores take no test versions (2.2), and it promises no more than "in testing" does.
    expect(pricing).toContain('v === TESTING && !web ? SOME_SITES')
    expect(SOME_SITES_NOTE).toMatch(/^It does not work on every site\./)
    for (const f of [...screens('app'), ...screens('src')]) for (const line of read(f).split('\n')) if (/\bin testing\b/i.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line)) expect(line, f).toMatch(/NATIVE \?|web \?/)
  })

  it('the button that starts the search says so, and who gets the name and place stands above it', () => {
    const plan = read('src/onboarding/screens/Plan.tsx')
    expect(plan).toMatch(/This types \{who\.your\} name and place into \{AUDIT_SITES\.length\} people-search sites\.\s*<\/Text>\s*<Cta label="Start the free audit"/)
  })

  it('a button that charges says "Choose", for every number of people, and a page of ours opened in the app has no way to a checkout', () => {
    expect(read('src/onboarding/screens/Finish.tsx')).toContain("beta ? `Continue with ${plan.name}` : `Choose ${nameOf(people)}`")
    expect(read('src/lib/links.ts')).toMatch(/openBrowserAsync\(inApp\(url\)\)/)
    const site = join(root, '../site/src')
    expect(readFileSync(join(site, 'layouts/Base.astro'), 'utf8')).toMatch(/app=1[^\n]*classList\.add\('in-app'\)/)
    expect(readFileSync(join(site, 'styles/global.css'), 'utf8')).toMatch(/html\.in-app :is\(\.nav, \.ftr, \.cta, \.edge, \.ph__panel\) \{ display: none; \}/)
    expect(readFileSync(join(site, 'scripts/site.ts'), 'utf8')).toMatch(/to\.pathname === '\/pricing'\) \{\s*a\.removeAttribute\('href'\)/)
    for (const [file, name] of [['Nav', 'nav'], ['Footer', 'ftr'], ['Cta', 'cta']] as const) expect(readFileSync(join(site, `components/${file}.astro`), 'utf8'), file).toMatch(new RegExp(`<(header|footer|section) class="${name}[ "]`))
  })

  it('at the largest text sizes names and prices, sites and results stand one above the other', () => {
    const finish = read('src/onboarding/screens/Finish.tsx')
    expect(finish).toMatch(/style=\{large \? \{ flex: 1 \} : \{ display: 'contents' \}\}>\s*<Text variant="headline" role=\{undefined\} style=\{large \? undefined : \{ flex: 1 \}\}>\s*\{p\.name\}/)
    expect(read('src/onboarding/screens/Audit.tsx')).toMatch(/large \? \{ gap: 2 \} : \{ flexDirection: 'row'[\s\S]{0,400}adjustsFontSizeToFit: true/)
    // The page after "Create my account" starts at its heading, not where the form was scrolled to.
    expect(read('src/auth/AuthShell.tsx')).toContain('<Frame page={title}')
    expect(read('src/ink/Frame.tsx').match(/<PageScroll key=\{page\}/g)).toHaveLength(2)
  })

  it('no web page writes a sign-in token into an address of our scheme, which any app can claim', () => {
    for (const f of [...screens('app'), ...screens('src')]) expect(read(f), f).not.toMatch(/(sepiaprivacy|\$\{config\.scheme\}):\/\/[^`'"\n]*token/)
    expect(read('app/auth/open.tsx')).not.toMatch(/Linking/)
    // Two links after each other: each is judged by itself.
    expect(read('app/auth/open.tsx')).toContain('<InApp key={`${link.token} ${link.ask}`}')
  })

  it('no screen types a price for a phone', () => {
    for (const f of [...screens('app'), ...screens('src')].filter((f) => !/api\/mock|billing\/mock|data\//.test(f))) {
      for (const line of read(f).split('\n')) if (/\$(69|149)/.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line)) expect(line, f).toContain('rules.publishedPrices')
    }
  })

  it('both screens that sell on a phone have the terms beside the button, the two links and a way to restore', () => {
    const box = read('src/billing/SaleTerms.tsx')
    expect(box).toContain('TERMS_URL')
    expect(box).toContain('PRIVACY_URL')
    // Both screens that sell on a phone have it, and a way to restore.
    for (const f of ['app/plan.tsx', 'src/onboarding/screens/Finish.tsx']) {
      expect(read(f), f).toContain('<SaleTerms />')
      // The price and the renewal right at the button: in setup it stands at the foot, and the rest is a scroll away.
      expect(read(f), f).toContain('renewsAt(')
      expect(read(f), f).toContain('Restore purchases')
    }
  })
})
