import { describe, expect, it } from 'vitest'
import { comparison, COMPETITORS, FEATURES, HIGHLIGHT_LABEL, isSoon, LIMITS, optOutsSoon, PHONE_APPS, phoneAppsLimit, phoneAppsLine, PLANS, TESTING, type Competitor } from '../src/index.ts'

const copy = [...FEATURES.map((f) => f.label), ...PLANS.flatMap((p) => [p.tagline, p.cta]), ...LIMITS, HIGHLIGHT_LABEL]

describe('the plan table says only what the product does', () => {
  it('promises no result the code cannot keep', () => {
    for (const line of copy) {
      expect(line, line).not.toMatch(/CAPTCHAs? included|every people-search|most (popular|chosen)|keeps? (it|you) removed|registered[- ]broker report/i)
      // A plan can say what Sepia does (asks, writes, follows up), never that the data is gone.
      expect(line, line).not.toMatch(/\bremoves (it|them|everything)\b|\bguarantee/i)
      // A broker may never answer: Sepia follows up, it cannot promise an answer.
      expect(line, line).not.toMatch(/to an answer|until (it is|they are) answered/i)
    }
  })

  it('types no count of brokers or sites: those come from the data on each surface', () => {
    for (const line of copy) expect(line, line).not.toMatch(/\d{2,}/)
  })

  it('keeps prices the owner set: yearly plans only', () => {
    const price = Object.fromEntries(PLANS.map((p) => [p.id, `${p.price} ${p.priceNote}`]))
    expect(price).toEqual({ free: '$0 no card', sepia: '$69/year billed yearly', family: '$149/year billed yearly', self: 'Free open source' })
    // No plan is priced by the month, in any field.
    for (const p of PLANS) expect(JSON.stringify(p), p.id).not.toMatch(/month/i)
  })

  it('marks forms, opt-outs and the wider search as in testing, never as a plain yes', () => {
    for (const label of [/web forms/i, /people-search opt-outs/i, /search of the other people-search sites/i, /comes back after an opt-out/i]) {
      const row = FEATURES.find((f) => label.test(f.label))
      expect(row, String(label)).toBeDefined()
      for (const id of ['sepia', 'family', 'self'] as const) expect(row!.plans[id]).toBe(TESTING)
      expect(row!.plans.free).toBe(false)
    }
  })

  it('marks both opt-out rows soon together, and says so in the limits, until the hosted service submits them', () => {
    const rows = FEATURES.filter((f) => /opt-out/i.test(f.label))
    expect(rows.map((f) => f.soon === true)).toEqual([optOutsSoon(), optOutsSoon()])
    expect(LIMITS.some((l) => /does not send people-search opt-outs yet/.test(l))).toBe(optOutsSoon())
    // Either way the buyer learns that some opt-outs cannot be finished.
    expect(LIMITS.join(' ')).toMatch(/phone call, a text message or an account/)
  })

  it('says of the phone apps what is true, and not that there are none once the stores have them', () => {
    expect(isSoon(/no such row/)).toBe(false)
    expect(isSoon(/iPhone and Android/)).toBe(PHONE_APPS === 'none')
    expect(LIMITS.some((l) => /no iPhone or Android apps yet/.test(l))).toBe(PHONE_APPS === 'none')
    expect(phoneAppsLimit('review')).not.toMatch(/There are no/)
    expect(phoneAppsLine('review')).toMatch(/in review/)
    expect(phoneAppsLimit('out')).toBeNull()
    for (const s of ['review', 'out'] as const) expect(`${phoneAppsLimit(s)} ${phoneAppsLine(s)}`).not.toMatch(/come later|\bsoon\b/)
  })

  it('lists the limits a buyer must know before paying', () => {
    const all = LIMITS.join(' ')
    for (const must of [/cannot promise that a broker deletes/, /human check \(CAPTCHA\)/, /does not file regulator complaints/, /does not ask a broker again/, /phone call/]) expect(all).toMatch(must)
  })
})

describe('the comparison with other services', () => {
  const brokers = '700+'

  it('publishes nothing while no competitor figure was checked on the vendor’s own page', () => {
    expect(COMPETITORS.length).toBeGreaterThan(0)
    expect(COMPETITORS.every((c) => !c.source && !c.checkedAt)).toBe(true)
    expect(comparison(brokers)).toEqual([])
  })

  it('shows only rows with a first-hand source and date, under a Sepia row that claims no removals', () => {
    const rows: Competitor[] = [
      { name: 'Checked', price: '$1', coverage: 'x', family: 'x', openSource: false, rescans: 'x', source: 'https://vendor.example/pricing', checkedAt: '2027-01-10' },
      { name: 'Second-hand', price: '$2', coverage: 'x', family: 'x', openSource: false, rescans: 'x' },
      { name: 'No date', price: '$3', coverage: 'x', family: 'x', openSource: false, rescans: 'x', source: 'https://vendor.example/pricing' },
      { name: 'Not a link', price: '$4', coverage: 'x', family: 'x', openSource: false, rescans: 'x', source: 'a review', checkedAt: '2027-01-10' },
    ]
    const table = comparison(brokers, rows)
    expect(table.map((r) => r.name)).toEqual(['Sepia Privacy', 'Checked'])
    expect(table[0]).toMatchObject({ price: '$69', family: '$149 for 4', openSource: true })
    expect(table[0]!.coverage).toBe(`Letters to ${brokers} companies; people-search opt-outs ${optOutsSoon() ? 'coming soon' : TESTING}`)
    expect(table[0]!.rescans).toMatch(/people-search sites only/)
  })
})
