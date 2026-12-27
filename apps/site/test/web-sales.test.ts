// What the site says about buying on the web through Link (Stripe's Managed Payments) is true only once plans are for sale
// there. So every such sentence hangs on FOR_SALE, the switch the deploy sets together with the app's store key.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const src = join(import.meta.dirname, '../src')
const legal = { PUBLIC_LEGAL_ENTITY: 'Example Labs LLC', PUBLIC_LEGAL_ADDRESS: '1 Example Street, Springfield, OH 45501', PUBLIC_LEGAL_EFFECTIVE: '2027-01-15' }
const load = async (env: Record<string, string>) => {
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  const { recipients } = await import('../src/lib/security')
  vi.unstubAllEnvs()
  vi.resetModules()
  return recipients
}
const SAID = /\bLink\b(?!=)|link\.com|LINK\.COM|LINK_(TERMS|HELP)|[Ss]ales tax is added/

describe('buying on the web, on the site', () => {
  it('names Link nowhere but behind the switch', () => {
    const pages = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.astro'))
    expect(pages.length).toBeGreaterThan(10)
    const lines = pages.flatMap((f) => readFileSync(join(src, f), 'utf8').split('\n').filter((l) => SAID.test(l) && !/^import |^\s*(\/\/|\*)/.test(l)).map((l) => [f, l] as const))
    expect(new Set(lines.map(([f]) => f))).toEqual(new Set(['pages/terms.astro', 'pages/privacy.astro', 'pages/support.astro', 'components/PlanGrid.astro']))
    // What is left of a line without its `{FOR_SALE && …}` parts says nothing of it.
    for (const [f, l] of lines) expect(outside(l), f).not.toMatch(SAID)
  })

  it('the terms and the privacy policy say what a buyer has to know', () => {
    const terms = readFileSync(join(src, 'pages/terms.astro'), 'utf8')
    for (const said of [/sold through Link, a Stripe company/, /adds sales tax where it applies/, /LINK\.COM\* followed by our name/, /href=\{LINK_TERMS\}/, /canceled at link\.com/, /within 60 days/]) expect(terms).toMatch(said)
    // Our own promise stands as it was.
    expect(terms).toContain('email us within 14 days of buying it and we refund the full price, for any reason')
    const privacy = readFileSync(join(src, 'pages/privacy.astro'), 'utf8')
    for (const said of [/your name, email address, billing address and payment details/, /shares them with tax authorities/, /it also cancels the plan/]) expect(privacy).toMatch(said)
  })

  it('the security page lists Link as a recipient only while plans are for sale', async () => {
    const who = async (env: Record<string, string>) => (await load(env)).filter((r) => /^Link/.test(r.who)).length
    expect(await who({})).toBe(0)
    expect(await who({ PUBLIC_WAITLIST: 'false', ...legal })).toBe(0)
    expect(await who({ PUBLIC_PLANS_FOR_SALE: 'true' })).toBe(0)
    expect(await who({ PUBLIC_WAITLIST: 'false', PUBLIC_PLANS_FOR_SALE: 'true', ...legal })).toBe(1)
  })
})

/** The line without everything between `{FOR_SALE &&` and its own closing brace. */
function outside(line: string): string {
  let out = line
  for (let at = out.indexOf('{FOR_SALE &&'); at >= 0; at = out.indexOf('{FOR_SALE &&')) {
    let depth = 0
    let end = at
    do {
      if (out[end] === '{') depth++
      if (out[end] === '}') depth--
      end++
    } while (depth && end < out.length)
    out = out.slice(0, at) + out.slice(end)
  }
  return out
}
