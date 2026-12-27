import { describe, expect, it } from 'vitest'
import { getSite, peopleSearchSites, publicSearchPage, urlOnSite, type PeopleSearchSite } from '../src/people-search.ts'

describe('the public page a site check opens', () => {
  it('is a plain https address on the site itself, for every site', () => {
    for (const s of peopleSearchSites) {
      const page = publicSearchPage(s)
      expect(urlOnSite(page, s), page).toBe(true)
      expect(page, s.id).not.toMatch(/[{}?#]|%7b/i)
    }
  })
  it('is the search page, or the front page where the catalog has only a results address or none', () => {
    expect(publicSearchPage(getSite('privaterecords')!)).toBe('https://www.privaterecords.net/name/landing')
    expect(publicSearchPage(getSite('checkpeople')!)).toBe('https://checkpeople.com/')
    // Their searchUrl is the word "unknown", which no browser can open.
    for (const id of ['nuwber', 'clustrmaps', 'unpan']) expect(publicSearchPage(getSite(id)!)).toBe(`https://${getSite(id)!.domains[0]}/`)
    const site = (searchUrl: string | null) => ({ domains: ['people.example'], searchUrl }) as unknown as PeopleSearchSite
    expect(publicSearchPage(site(null))).toBe('https://people.example/')
    expect(publicSearchPage(site('https://{last}.people.example/{first}'))).toBe('https://people.example/')
    expect(publicSearchPage(site('https://www.people.example/search?name={name}'))).toBe('https://www.people.example/')
  })
})
