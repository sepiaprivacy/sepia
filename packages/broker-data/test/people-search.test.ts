import { describe, expect, it } from 'vitest'
import { linkAllowed } from '@sepia/core'
import {
  auditFacts,
  coveredWith,
  familyOf,
  fieldSites,
  fillSearchUrl,
  getSite,
  optOutAutomatable,
  peopleSearchSites,
  registryBrokerFor,
  searchable,
  sitesRequiringDetail,
  siteAsBroker,
  siteForHost,
  stateCode,
  urlOnSite,
  validateSite,
  type PeopleSearchSite,
} from '../src/people-search.ts'
import { FIELD_SITES } from '../../../apps/app/src/data/fieldSites.ts'

const TOP_30 = [
  'spokeo', 'whitepages', 'beenverified', 'truthfinder', 'intelius', 'peoplefinders', 'mylife', 'instantcheckmate', 'fastpeoplesearch', 'truepeoplesearch',
  'familytreenow', 'thatsthem', 'nuwber', '411', 'checkpeople', 'advancedbackgroundchecks', 'searchpeoplefree', 'cyberbackgroundchecks', 'radaris', 'peekyou',
  'ussearch', 'peoplelooker', 'zabasearch', 'clustrmaps', 'addresses-com', 'spydialer', 'peoplesearchnow', 'smartbackgroundchecks', 'usphonebook', 'veripages',
]

describe('what the free audit covers, from the data', () => {
  it('counts the sites the audit reads and names them, so copy can quote it', () => {
    const facts = auditFacts()
    const audit = peopleSearchSites.filter((s) => searchable(s) && s.plainSearch)
    expect(facts.auditSites).toEqual(audit.map((s) => s.name))
    expect(facts.auditSites.length).toBeGreaterThan(0)
    expect(facts).toMatchObject({ catalog: peopleSearchSites.length, active: peopleSearchSites.filter((s) => s.active).length, searchable: peopleSearchSites.filter(searchable).length })
    // FreePeopleDirectory runs on Spokeo's domain: one source, not two.
    expect(facts.auditSources).toBeLessThan(facts.auditSites.length)
    expect(facts.auditSites.length).toBeLessThan(facts.searchable) // the audit is a part of the catalog, never "every site"
  })

  it('brands that share an owner or a domain are one source', () => {
    const site = (id: string, domains: string[], parent: string | null): PeopleSearchSite => ({ ...getSite('spokeo')!, id, name: id, domains, parent, searchUrl: `https://${domains[0]}/`, optOutUrl: 'unknown', plainSearch: true })
    expect(auditFacts([site('a', ['a.com'], 'Acme'), site('b', ['b.com'], 'Acme'), site('c', ['c.com', 'a.com'], null), site('d', ['d.com'], null)]).auditSources).toBe(2)
  })

  it('a site may carry its own words for a record that is gone, and they must be real phrases', () => {
    const base = getSite('spokeo')!
    expect(() => validateSite({ ...base, goneText: ['This record is not available'] })).not.toThrow()
    expect(() => validateSite({ ...base, goneText: ['gone'] })).toThrow(/goneText/)
  })
})

describe('people-search catalog', () => {
  it('covers the top 30 sites, each valid, ids unique', () => {
    const ids = peopleSearchSites.map((s) => s.id)
    for (const id of TOP_30) expect(ids).toContain(id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(peopleSearchSites.length).toBeGreaterThanOrEqual(30)
  })

  it('marks provenance: site facts have checkedAt, list facts link the list', () => {
    for (const s of peopleSearchSites) {
      if (s.source.includes('big-ass-list')) expect(s.sources.some((u) => u.includes('Big-Ass-Data-Broker-Opt-Out-List'))).toBe(true)
      if (s.source === 'big-ass-list' || s.source === 'unverified') expect(s.checkedAt).toBeNull()
      if (s.source === 'unverified') expect([s.optOutUrl, s.searchUrl, s.confirmation]).toEqual(['unknown', 'unknown', 'unknown'])
    }
  })

  it('rejects malformed entries', () => {
    const ok = getSite('spokeo')!
    const bad = (patch: Partial<PeopleSearchSite>) => () => validateSite({ ...ok, ...patch })
    expect(bad({ optOutUrl: 'https://evil.example/optout' })).toThrow(/domains/)
    expect(bad({ optOutUrl: 'http://www.spokeo.com/optout' })).toThrow(/https/)
    expect(bad({ searchUrl: 'https://www.spokeo.com/{ssn}' })).toThrow(/placeholder/)
    expect(bad({ domains: ['www.spokeo.com'] })).toThrow(/www/)
    expect(bad({ source: 'site', checkedAt: null })).toThrow(/checkedAt/)
  })

  it('finds sites by host and keeps families together', () => {
    expect(siteForHost('www.spokeo.com')?.id).toBe('spokeo')
    expect(siteForHost('mail.peoplesearchnow.com')?.id).toBe('peoplesearchnow')
    expect(siteForHost('spokeo.com.evil.example')).toBeUndefined()
    // One request covers only the sites the owner's own page names: not every site of the owner.
    expect(coveredWith(getSite('intelius')!).map((s) => s.id).sort()).toEqual(['instantcheckmate', 'truthfinder', 'ussearch'])
    for (const id of ['zabasearch', 'spokeo', 'beenverified']) expect(coveredWith(getSite(id)!)).toEqual([])
    expect(() => validateSite({ ...getSite('spokeo')!, optOutGroup: 'x' })).toThrow(/one listing/)
    const pc = familyOf(getSite('intelius')!).map((s) => s.id)
    expect(pc).toEqual(expect.arrayContaining(['truthfinder', 'instantcheckmate', 'ussearch']))
  })

  it('confirmation links pass core.linkAllowed only on the site', () => {
    const b = siteAsBroker(getSite('spokeo')!)
    expect(linkAllowed('https://www.spokeo.com/optout/confirm?t=abc', b)).toBe(true)
    expect(linkAllowed('http://www.spokeo.com/optout/confirm?t=abc', b)).toBe(false)
    expect(linkAllowed('https://spokeo.com.evil.example/x', b)).toBe(false)
    expect(linkAllowed('https://suppression.peopleconnect.us/verify?t=1', siteAsBroker(getSite('truthfinder')!))).toBe(true)
    expect(urlOnSite('https://www.spokeo.com/Jane-Public/California/Oakland/p1', getSite('spokeo')!)).toBe(true)
  })

  it('fills search templates, encoding every value', () => {
    expect(fillSearchUrl('https://x.example/{first_slug}-{last_slug}/{state_lc}/{city_slug}', { first: 'José', last: "O'Neil", city: 'San Luis Obispo', state: 'CA' })).toBe('https://x.example/jose-o-neil/ca/san-luis-obispo')
    expect(fillSearchUrl('https://x.example/s?n={name}&l={city}%2C%20{state}', { first: 'Jane', last: 'Public', city: 'New York', state: 'ny' })).toBe('https://x.example/s?n=Jane%20Public&l=New%20York%2C%20NY')
    expect(fillSearchUrl('https://x.example/{name}', { first: 'a/../b', last: '?x=1' })).toBe('https://x.example/a%2F..%2Fb%20%3Fx%3D1')
    expect(fillSearchUrl('https://x.example/{first}/{city_slug}', { first: 'Jane', last: 'Public' })).toBeNull()
    expect(fillSearchUrl('https://x.example/{state_name_slug}', { first: 'J', last: 'P', state: 'NY' })).toBe('https://x.example/new-york')
    expect(stateCode('California')).toBe('CA')
    expect(stateCode('ON')).toBeNull()
  })

  it("a site's page for one city has the city and the state in its address", () => {
    const place = (id: string) => fillSearchUrl(getSite(id)!.placeUrl!, { first: 'José', last: "O'Neil", city: 'St. Louis Park', state: 'mn' })
    expect(place('spokeo')).toBe("https://www.spokeo.com/Jos%C3%A9-O'Neil/Minnesota/St-Louis-Park")
    expect(place('usphonebook')).toBe('https://www.usphonebook.com/jose-o-neil/minnesota/st-louis-park')
    expect(place('clustal')).toBe('https://nictusa.com/directory/o/jose-o-neil/mn/st-louis-park/')
    for (const s of peopleSearchSites.filter((x) => x.placeUrl)) {
      expect(searchable(s) && urlOnSite(fillSearchUrl(s.placeUrl!, { first: 'Jane', last: 'Public', city: 'New York', state: 'NY' })!, s), s.id).toBe(true)
      expect(fillSearchUrl(s.placeUrl!, { first: 'Jane', last: 'Public' })).toBeNull()
    }
    const ok = getSite('spokeo')!
    expect(() => validateSite({ ...ok, placeUrl: 'https://www.spokeo.com/{first}' })).toThrow(/placeUrl/)
    expect(() => validateSite({ ...ok, placeUrl: 'https://elsewhere.example/{state_lc}/{city_slug}' })).toThrow(/domains/)
    expect(() => validateSite({ ...ok, humanCheck: 'always' as never })).toThrow(/humanCheck/)
  })

  it('every searchable template fills for a typical profile', () => {
    for (const s of peopleSearchSites.filter(searchable)) {
      const url = fillSearchUrl(s.searchUrl!, { first: 'Jane', last: 'Public', city: 'Oakland', state: 'CA' })
      expect(url, s.id).not.toBeNull()
      expect(urlOnSite(url!, s), s.id).toBe(true)
    }
  })

  it('every active site can be searched, or says why not', () => {
    const cannot = peopleSearchSites.filter((s) => s.active && !searchable(s))
    expect(cannot.map((s) => s.id).sort()).toEqual(['clustrmaps', 'infotracer', 'nuwber', 'thatsthem', 'unpan'])
    for (const s of cannot) expect(s.noSearch, s.id).toMatch(/\.$/)
    const { noSearch: _, ...silent } = getSite('nuwber')!
    expect(() => validateSite(silent)).toThrow(/noSearch/)
  })

  it('a site whose owner is searched already is covered by that search, and by nothing more', () => {
    const covered = peopleSearchSites.filter((s) => s.coveredBy)
    expect(covered.map((s) => [s.id, s.coveredBy])).toEqual([['thatsthem', 'spokeo']])
    for (const s of covered) {
      const by = getSite(s.coveredBy!)!
      expect([searchable(s), searchable(by), by.parent === s.parent && s.parent !== null]).toEqual([false, true, true])
      // One search stands for both. One opt-out does not: nobody read that on the owner's own page.
      expect(coveredWith(s)).toEqual([])
    }
    expect(() => validateSite({ ...getSite('thatsthem')!, noSearch: undefined } as never)).toThrow(/coveredBy/)
  })

  it('never automates phone-confirmed, account-only or inactive opt-outs', () => {
    expect(optOutAutomatable(getSite('whitepages')!)).toBe(false)
    expect(optOutAutomatable(getSite('peekyou')!)).toBe(false)
    expect(searchable(getSite('peekyou')!)).toBe(false)
    expect(optOutAutomatable(getSite('spokeo')!)).toBe(true)
  })

  it('links to registry brokers by domain', () => {
    const registry = [{ id: 'spokeo-inc', domains: ['spokeo.com'] }, { id: 'other', domains: ['other.example'] }]
    expect(registryBrokerFor(getSite('spokeo')!, registry)?.id).toBe('spokeo-inc')
    expect(registryBrokerFor(getSite('mylife')!, registry)).toBeUndefined()
  })

  it('lists what an opt-out form requires, with its source', () => {
    const mylife = getSite('mylife')!
    expect(mylife.formRequires).toEqual(['birthYear'])
    expect(mylife.formRequiresSource).toBe('site')
    expect(mylife.checkedAt).not.toBeNull()
    const checkpeople = getSite('checkpeople')!
    expect(checkpeople.formRequires).toEqual(['birthDate'])
    expect(checkpeople.formRequiresSource).toBe('big-ass-list')
    expect(sitesRequiringDetail('birthYear').map((s) => s.id)).toEqual(['mylife'])
    expect(sitesRequiringDetail('birthDate').map((s) => s.id)).toEqual(['checkpeople'])
    // Every other site requires nothing more, and the field registry sees the same facts.
    expect(peopleSearchSites.filter((s) => s.formRequires).map((s) => s.id).sort()).toEqual(['checkpeople', 'mylife'])
    expect(fieldSites().find((s) => s.name === 'MyLife')?.formRequires).toEqual(['birthYear'])
  })

  it('rejects a malformed formRequires', () => {
    const ok = getSite('mylife')!
    const bad = (patch: Partial<PeopleSearchSite>) => () => validateSite({ ...ok, ...patch })
    expect(bad({ formRequires: ['ssn' as never] })).toThrow(/formRequires/)
    expect(bad({ formRequires: [] })).toThrow(/formRequires/)
    expect(bad({ formRequires: ['birthYear', 'birthDate'] })).toThrow(/birthDate already/)
    expect(bad({ formRequiresSource: undefined })).toThrow(/formRequiresSource/)
    expect(bad({ formRequires: undefined })).toThrow(/without formRequires/)
    expect(bad({ formRequiresSource: 'site', checkedAt: null, source: 'big-ass-list' })).toThrow(/checkedAt/)
    expect(bad({ formRequiresSource: 'big-ass-list', source: 'site' })).toThrow(/Big-Ass/)
  })

  it("the app's generated field sites match the catalog (run pnpm --filter @sepia/app gen:brokers after a change)", () => {
    const expected = fieldSites().filter((s) => s.formRequires?.length || s.searchInputs?.includes('age'))
    expect(FIELD_SITES).toEqual(expected)
  })
})
