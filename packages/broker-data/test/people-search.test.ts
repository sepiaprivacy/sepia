import { describe, expect, it } from 'vitest'
import { linkAllowed } from '@sepia/core'
import {
  familyOf,
  fillSearchUrl,
  getSite,
  optOutAutomatable,
  peopleSearchSites,
  registryBrokerFor,
  searchable,
  siteAsBroker,
  siteForHost,
  stateCode,
  urlOnSite,
  validateSite,
  type PeopleSearchSite,
} from '../src/people-search.ts'

const TOP_30 = [
  'spokeo', 'whitepages', 'beenverified', 'truthfinder', 'intelius', 'peoplefinders', 'mylife', 'instantcheckmate', 'fastpeoplesearch', 'truepeoplesearch',
  'familytreenow', 'thatsthem', 'nuwber', '411', 'checkpeople', 'advancedbackgroundchecks', 'searchpeoplefree', 'cyberbackgroundchecks', 'radaris', 'peekyou',
  'ussearch', 'peoplelooker', 'zabasearch', 'clustrmaps', 'addresses-com', 'spydialer', 'peoplesearchnow', 'smartbackgroundchecks', 'usphonebook', 'veripages',
]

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

  it('every searchable template fills for a typical profile', () => {
    for (const s of peopleSearchSites.filter(searchable)) {
      const url = fillSearchUrl(s.searchUrl!, { first: 'Jane', last: 'Public', city: 'Oakland', state: 'CA' })
      expect(url, s.id).not.toBeNull()
      expect(urlOnSite(url!, s), s.id).toBe(true)
    }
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
})
