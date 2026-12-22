import { allBrokers, brokers, type BrokerRecord } from '@sepia/broker-data'
import { describe, expect, it } from 'vitest'
import { draftsFor } from '../src/onboarding.ts'

const broker = (id: string, extra: Partial<BrokerRecord> = {}): BrokerRecord => ({
  id, name: id, email: `privacy@${id}.example.org`, domains: [`${id}.example.org`], sources: ['ca'], stats: {}, ...extra,
})

const list: BrokerRecord[] = [
  broker('anywhere'),
  broker('eu-only', { only: ['eu'], sources: ['reported', 'eu'] }),
  broker('us-only', { only: ['us-ca', 'us-tx', 'us-other'] }),
  broker('nowhere', { only: [], regions: ['china'] }),
  broker('form-only', { email: undefined, privacyUrl: 'https://form-only.example.org/privacy' }),
  broker('unreachable', { email: undefined }),
  broker('adobe', { kind: 'platform', sources: ['platform'] }),
  broker('carrier', { kind: 'telecom', sources: ['telecom'] }),
  broker('work-contacts', { business: true }),
  broker('closed', { excluded: 'Closed its data business.' }),
  broker('lookup', { kind: 'people_search' }),
]

const ids = (j: Parameters<typeof draftsFor>[0]['jurisdiction']) => draftsFor({ jurisdiction: j }, list).map((r) => r.brokerId)

describe('draftsFor', () => {
  it('writes only to brokers that hold data where the customer lives', () => {
    expect(ids('us-ca')).toEqual(['anywhere', 'us-only', 'form-only', 'lookup'])
    expect(ids('eu')).toEqual(['anywhere', 'eu-only', 'form-only', 'lookup'])
    expect(ids('canada')).toEqual(['anywhere', 'form-only', 'lookup'])
    expect(ids(null)).toEqual([])
  })

  it('leaves platforms, phone companies, work-contact lists and closed brokers out of the batch', () => {
    for (const j of ['us-ca', 'eu', 'uk'] as const) {
      expect(ids(j)).not.toContain('adobe')
      expect(ids(j)).not.toContain('carrier')
      expect(ids(j)).not.toContain('work-contacts')
      expect(ids(j)).not.toContain('closed')
    }
  })

  it('emails brokers with an address and uses the form otherwise', () => {
    const drafts = draftsFor({ jurisdiction: 'us-ca' }, list)
    expect(Object.fromEntries(drafts.map((r) => [r.brokerId, r.channel]))).toMatchObject({ anywhere: 'email', 'form-only': 'form' })
    expect(drafts.every((r) => r.jurisdiction === 'us-ca' && r.state === 'draft')).toBe(true)
  })

  it('applies to the shipped list', () => {
    const us = new Set(draftsFor({ jurisdiction: 'us-ca' }).map((r) => r.brokerId))
    const eu = new Set(draftsFor({ jurisdiction: 'eu' }).map((r) => r.brokerId))
    const byId = new Map(allBrokers.map((b) => [b.id, b]))
    expect(us.size).toBeGreaterThan(600)
    for (const id of us) {
      const b = byId.get(id)!
      expect(b.only === undefined || b.only.includes('us-ca')).toBe(true)
      expect(b.kind === undefined || b.kind === 'broker' || b.kind === 'people_search').toBe(true)
    }
    const euOnly = brokers.filter((b) => b.only?.length === 1 && b.only[0] === 'eu')
    expect(euOnly.length).toBeGreaterThan(0)
    for (const b of euOnly) {
      expect(us.has(b.id)).toBe(false)
      if (!b.excluded) expect(eu.has(b.id)).toBe(true)
    }
    const google = allBrokers.find((b) => b.name === 'Google')
    expect(google?.kind).toBe('platform')
    expect(us.has(google!.id) || eu.has(google!.id)).toBe(false)
  })
})
