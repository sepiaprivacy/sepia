import { describe, expect, it } from 'vitest'
import { cleanEmail, mergeBrokers, parseCsv } from '../src/registry.ts'
import { brokers, registry } from '../src/index.ts'

describe('registry', () => {
  it('parses quoted CSV with commas, quotes and newlines', () => {
    expect(parseCsv('a,"b, c","say ""hi""\nthere"\r\n1,2,3\n')).toEqual([['a', 'b, c', 'say "hi"\nthere'], ['1', '2', '3']])
  })

  it('keeps one usable email', () => {
    expect(cleanEmail('mailto:Privacy@Acme.com; other@acme.com')).toBe('privacy@acme.com')
    expect(cleanEmail('see website')).toBeUndefined()
  })

  it('merges the same company across registries', () => {
    const merged = mergeBrokers([
      { source: 'ca', sourceId: '1', name: 'Acme Data, LLC', website: 'www.acme.com', email: 'privacy@acme.com', stats: { deleteMedianDays: 4 } },
      { source: 'or', sourceId: '', name: 'ACME DATA LLC', website: 'https://acme.com/', stats: {} },
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ id: 'acme-data-llc', sources: ['ca', 'or'], domains: ['acme.com'], website: 'https://www.acme.com' })
  })

  it('ships a broker list where every broker can be reached and matched', () => {
    expect(registry.length).toBeGreaterThan(500)
    expect(brokers.length).toBeGreaterThan(registry.length)
    for (const b of brokers) {
      expect(b.email || b.privacyUrl || b.website).toBeTruthy()
      expect(b.domains.length).toBeGreaterThan(0)
    }
    expect(new Set(brokers.map((b) => b.id)).size).toBe(brokers.length)
  })
})
