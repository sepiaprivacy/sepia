// The screens of the app keep to what each store allows (apps/app/src/billing/rules.ts, docs/billing.md "What each app
// may show"). Apple 3.1.1 forbids an app's own codes, Google wants the store's price: a screen that forgets either is a
// rejection, or an app taken down. Read from the source, because no test here can draw a phone's screen.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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
