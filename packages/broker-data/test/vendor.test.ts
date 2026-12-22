import { describe, expect, it } from 'vitest'
import type { BrokerRecord } from '../src/registry.ts'
import { allBrokers, brokers, coverage, firstParty, registry } from '../src/index.ts'
import { collapseAliases, coverageOf, jurisdictionOf, lettersFor, mergeVendor, registrableDomain, sourceTag, validEmail, type VendorEntry } from '../src/vendor.ts'

const ours = (id: string, name: string, website: string, extra: Partial<BrokerRecord> = {}): BrokerRecord => ({
  id, name, website, email: `privacy@${new URL(website).hostname.replace(/^www\./, '')}`, privacyUrl: `${website}/privacy`,
  domains: [new URL(website).hostname.replace(/^www\./, '')], sources: ['ca'], stats: { deleteRequests: 10 }, ...extra,
})
const entry = (name: string, extra: Partial<VendorEntry> = {}): VendorEntry => ({ name, website: '', email: '', rights_url: '', source: 'reported, with evidence', ...extra })
const merge = (registry: BrokerRecord[], entries: Record<string, VendorEntry>, more: Omit<Parameters<typeof mergeVendor>[1], 'brokers'> = {}) => mergeVendor(registry, { brokers: entries, ...more })

describe('vocabularies', () => {
  it('maps their sources and regions to ours', () => {
    expect(['california registry', 'oregon registry', 'texas registry', 'reported, with evidence', 'platform, read on its own pages', 'phone company, read on its own pages'].map(sourceTag))
      .toEqual(['ca', 'or', 'tx', 'reported', 'platform', 'telecom'])
    expect(['california', 'new_hampshire', 'us_other', 'eu', 'uk', 'quebec', 'canada_other', 'australia'].map(jurisdictionOf))
      .toEqual(['us-ca', 'us-nh', 'us-other', 'eu', 'uk', 'canada', 'canada', undefined])
  })

  it('finds the registrable domain', () => {
    expect(registrableDomain('privacy.www.acme.com')).toBe('acme.com')
    expect(registrableDomain('shop.acme.co.uk')).toBe('acme.co.uk')
    expect(registrableDomain('acme.de')).toBe('acme.de')
    expect(registrableDomain('localhost')).toBeUndefined()
  })

  it('rejects malformed and placeholder addresses', () => {
    expect(validEmail('Privacy@Acme.com')).toBe('privacy@acme.com')
    expect(validEmail('mailto:dpo@acme.co.uk')).toBe('dpo@acme.co.uk')
    for (const bad of ['privacy@example.com', 'noreply@acme.com', 'email@acme.com', 'privacy@acme', 'privacy at acme.com', 'a..b@acme.com', 'test@domain.com']) expect(validEmail(bad)).toBeUndefined()
  })
})

describe('same_as', () => {
  it('collapses chains of aliases onto the entry they name', () => {
    const groups = collapseAliases({ c: entry('C'), b: entry('B', { same_as: 'c' }), a: entry('A', { same_as: 'b' }), d: entry('D', { same_as: 'missing' }) })
    expect(groups.map((g) => [g.key, g.members.map((m) => m.id)])).toEqual([['c', ['c', 'a', 'b']], ['d', ['d']]])
  })

  it('makes one broker with every name, domain and source', () => {
    const { brokers } = merge([], {
      'tx-1': entry('Acme Data LLC', { source: 'texas registry', website: 'https://acme.com', email: 'privacy@acme.com' }),
      'or-1': entry('ACME DATA SVCS', { source: 'oregon registry', website: 'acme-data.net', same_as: 'tx-1' }),
      'more-1': entry('Acme Europe GmbH', { website: 'https://acme.de', email: 'dsgvo@acme.de', only: ['eu'], same_as: 'tx-1' }),
    })
    expect(brokers).toHaveLength(1)
    expect(brokers[0]).toMatchObject({
      name: 'Acme Data LLC', email: 'privacy@acme.com', aliases: ['ACME DATA SVCS', 'Acme Europe GmbH'],
      domains: ['acme.com', 'acme-data.net', 'acme.de'], sources: ['tx', 'or', 'reported', 'eu'],
    })
    // One listing open to everyone (a state registry) makes the company open to everyone.
    expect(brokers[0]!.only).toBeUndefined()
  })
})

describe('dedupe', () => {
  const registry = [ours('acme', 'Acme Data, LLC', 'https://www.acme.com'), ours('globex', 'Globex Corporation', 'https://globex.io')]

  it('joins our registry rows by registrable domain, then by name, and keeps our rows and stats', () => {
    const { brokers, report } = merge(registry, {
      'ca-1': entry('Acme Data LLC', { source: 'california registry', website: 'privacy.acme.com', email: 'other@acme.com' }),
      'tx-1': entry('ACME DATA', { source: 'texas registry', rights_url: 'https://acme.com/optout' }),
      'or-1': entry('GLOBEX CORP', { source: 'oregon registry', website: 'globex-marketing.com', delete_url: 'https://globex-marketing.com/delete' }),
      'more-1': entry('Initech', { website: 'https://initech.example.net', email: 'dpo@initech.example.net' }),
    })
    expect(report).toMatchObject({ matchedRegistry: 3, added: 1 })
    expect(brokers.map((b) => b.id)).toEqual(['acme', 'globex', 'initech'])
    expect(brokers[0]).toMatchObject({ email: 'privacy@acme.com', sources: ['ca', 'tx'], stats: { deleteRequests: 10 } })
    expect(brokers[1]).toMatchObject({ sources: ['ca', 'or'], deleteUrl: 'https://globex-marketing.com/delete' })
    expect(brokers[1]!.domains).toContain('globex-marketing.com')
    expect(brokers[2]).toMatchObject({ name: 'Initech', sources: ['reported'], stats: {} })
  })

  it('dedupes their entries among themselves', () => {
    const { brokers } = merge([], {
      'tx-1': entry('Initech Inc', { source: 'texas registry', website: 'www.initech.com', email: 'privacy@initech.com' }),
      'or-1': entry('INITECH INCORPORATED', { source: 'oregon registry', website: 'https://data.initech.com/' }),
      'or-2': entry('Initech, Inc.', { source: 'oregon registry', email: 'legal@initech-holdings.com' }),
    })
    expect(brokers).toHaveLength(1)
    expect(brokers[0]!.sources).toEqual(['or', 'tx'])
  })

  it('never matches on a shared privacy-form host', () => {
    const { brokers } = merge(registry, {
      'tx-1': entry('Hooli', { source: 'texas registry', website: 'hooli.xyz', rights_url: 'https://privacyportal.onetrust.com/webform/1' }),
      'tx-2': entry('Vehement Capital', { source: 'texas registry', website: 'vehement.biz', rights_url: 'https://privacyportal.onetrust.com/webform/2' }),
    })
    expect(brokers).toHaveLength(4)
  })

  it('keeps a regional arm apart from the company everyone may write to, unless they say same_as', () => {
    const { brokers } = merge(registry, { 'more-1': entry('Acme Data Ltd', { website: 'https://acme.co.uk', rights_url: 'https://acme.com/uk-rights', email: 'uk@acme.com', only: ['uk'] }) })
    expect(brokers.find((b) => b.name === 'Acme Data Ltd')).toMatchObject({ only: ['uk'], email: 'uk@acme.com' })
    expect(brokers.find((b) => b.id === 'acme')!.only).toBeUndefined()
  })

  it('does not fold a platform into a broker whose privacy page sits on the platform domain', () => {
    const vizio = ours('vizio', 'VIZIO Services, LLC', 'https://vizio.com', { privacyUrl: 'https://vizio.com/privacy; https://privacy.walmart.com/form' })
    const { brokers } = merge([vizio], { 'app-walmart': entry('Walmart', { source: 'platform, read on its own pages', website: 'https://www.walmart.com' }) })
    expect(brokers.map((b) => [b.name, b.kind])).toEqual([['VIZIO Services, LLC', undefined], ['Walmart', 'platform']])
  })
})

describe('kinds, jurisdictions and quality', () => {
  it('tags platforms, phone companies and people-search sites', () => {
    const { brokers } = merge([], {
      'app-adobe': entry('Adobe', { source: 'platform, read on its own pages', website: 'https://www.adobe.com', rights_url: 'https://www.adobe.com/privacy' }),
      'tel-at-t': entry('AT&T', { source: 'phone company, read on its own pages', website: 'https://www.att.com' }),
      'ca-9': entry('Spokeo, Inc.', { source: 'california registry', website: 'spokeo.com', email: 'privacy@spokeo.com' }),
      'ca-10': entry('Data Axle', { source: 'california registry', website: 'data-axle.com', email: 'privacy@data-axle.com' }),
    })
    expect(Object.fromEntries(brokers.map((b) => [b.name, b.kind]))).toEqual({ Adobe: 'platform', 'AT&T': 'telecom', 'Spokeo, Inc.': 'people_search', 'Data Axle': undefined })
  })

  it('maps `only` to our law ids and keeps the codes we have no law for', () => {
    const { brokers } = merge([], {
      'more-1': entry('Dati SRL', { website: 'dati.it', email: 'privacy@dati.it', only: ['eu', 'argentina'] }),
      'more-2': entry('Aussie Data', { website: 'aussie.com.au', email: 'privacy@aussie.com.au', only: ['australia'] }),
      'more-3': entry('Quebec Data', { website: 'qc-data.ca', email: 'privacy@qc-data.ca', only: ['quebec', 'canada_other'] }),
    })
    const by = Object.fromEntries(brokers.map((b) => [b.name, [b.only, b.regions]]))
    expect(by['Dati SRL']).toEqual([['eu'], ['argentina', 'eu']])
    expect(by['Aussie Data']).toEqual([[], ['australia']])
    expect(by['Quebec Data']).toEqual([['canada'], ['canada_other', 'quebec']])
    expect(lettersFor(brokers, 'eu').map((b) => b.name)).toEqual(['Dati SRL'])
    expect(lettersFor(brokers, 'us-ca')).toEqual([])
  })

  it('applies their dead, found and left_out fixes and drops what cannot be reached', () => {
    const registry = [ours('acme', 'Acme Data', 'https://acme.com', { email: 'sales@acme.com' }), ours('closed', 'Closed Co', 'https://closed.com')]
    const { brokers, report } = merge(registry, {
      'ca-1': entry('Acme Data', { source: 'california registry', website: 'acme.com', email: 'sales@acme.com' }),
      'ca-2': entry('Closed Co', { source: 'california registry', website: 'closed.com' }),
      'tx-1': entry('Dead Mail Inc', { source: 'texas registry', website: 'deadmail.com', email: 'gone@deadmail.com' }),
      'tx-2': entry('Nowhere LLC', { source: 'texas registry', email: 'not an address' }),
      'tx-3': entry('Placeholder LLC', { source: 'texas registry', email: 'privacy@example.com' }),
      'tx-4': entry('Personal Mailbox LLC', { source: 'texas registry', website: 'personal-mailbox.com', email: 'someone123@gmail.com' }),
    }, {
      fixes: {
        dead: { 'gone@deadmail.com': 'bounces' },
        found: { 'ca-1': { email: 'privacy@acme.com', rights_url: 'https://acme.com/optout', preferred: true } },
        left_out: { 'ca-2': { why: 'Closed its data business.' } },
      },
    })
    const by = new Map(brokers.map((b) => [b.name, b]))
    expect(by.get('Acme Data')).toMatchObject({ email: 'privacy@acme.com', privacyUrl: 'https://acme.com/optout' })
    expect(by.get('Closed Co')).toMatchObject({ excluded: 'Closed its data business.' })
    expect(by.get('Dead Mail Inc')!.email).toBeUndefined()
    expect(by.get('Personal Mailbox LLC')!.email).toBeUndefined()
    expect(by.get('Personal Mailbox LLC')!.domains).toEqual(['personal-mailbox.com'])
    expect(by.has('Nowhere LLC')).toBe(false)
    expect(by.has('Placeholder LLC')).toBe(false)
    expect(report).toMatchObject({ deadEmailsRemoved: 1, freeMailRemoved: 1, registryLeftOut: ['Closed Co'] })
    expect(lettersFor(brokers, 'us-ca').map((b) => b.name)).not.toContain('Closed Co')
  })

  it('counts coverage by kind and source', () => {
    const { brokers } = merge([ours('acme', 'Acme', 'https://acme.com')], {
      'app-1': entry('Shop', { source: 'platform, read on its own pages', website: 'shop.com' }),
      'more-1': entry('Euro Data', { website: 'euro.de', only: ['eu'] }),
    })
    expect(coverageOf(brokers)).toMatchObject({ total: 2, us: 1, byKind: { broker: 2, platform: 1 }, bySource: { ca: 1, platform: 1, reported: 1, eu: 1 }, email: 1, formOnly: 2 })
  })
})

describe('the shipped list', () => {
  it('keeps the registry rows and their California stats untouched', () => {
    expect(registry.length).toBe(603)
    const byId = new Map(allBrokers.map((b) => [b.id, b]))
    for (const r of registry) {
      expect(byId.get(r.id)?.stats).toEqual(r.stats)
      expect(byId.get(r.id)?.sources).toContain('ca')
    }
  })

  it('is reachable, matchable, uniquely keyed, and holds no personal free-mail addresses', () => {
    expect(new Set(allBrokers.map((b) => b.id)).size).toBe(allBrokers.length)
    for (const b of allBrokers) {
      expect(b.email || b.privacyUrl || b.website || b.deleteUrl).toBeTruthy()
      expect(b.domains.length).toBeGreaterThan(0)
      expect(b.domains).not.toContain('gmail.com')
      if (b.email) expect(validEmail(b.email)).toBe(b.email)
    }
  })

  it('keeps platforms and phone companies out of the broker list', () => {
    expect(firstParty.length).toBeGreaterThan(50)
    expect(brokers.some((b) => b.kind === 'platform' || b.kind === 'telecom' || b.business)).toBe(false)
    expect(coverage.total).toBe(coverageOf(allBrokers).total)
    expect(coverage.total).toBeGreaterThan(800)
  })
})
