import { describe, expect, it } from 'vitest'
import { matchListing, oneFullStop, personalFields, shortName } from '../src/index.ts'

describe('words for people', () => {
  it('a company goes by its everyday name', () => {
    expect(shortName('BeenVerified, LLC and its subsidiaries and affiliates')).toBe('BeenVerified')
    expect(shortName('NumLookup LLC.')).toBe('NumLookup')
    expect(shortName('Alumni US')).toBe('Alumni US')
  })

  it('a name that ends in a full stop closes the sentence once', () => {
    expect(oneFullStop('Sent a deletion request to NumLookup LLC..')).toBe('Sent a deletion request to NumLookup LLC.')
    expect(oneFullStop('Waiting... done.')).toBe('Waiting... done.')
  })
})

describe('a detail is asked for only while it is missing', () => {
  const listing = { listingUrl: 'https://x.example/1', name: 'Jordan Testperson', age: 40, locations: ['Oakland, CA'], relatives: [], phones: [], screenshot: null }
  const me = { legalName: 'Jordan Testperson', city: 'Oakland', region: 'CA' }
  const now = Date.UTC(2026, 11, 22)

  it('"your birth year would settle it" is not said to someone whose birth year is known', () => {
    expect(matchListing(me, listing, { now }).reasons.join(' ')).toContain('Your birth year would settle it.')
    const known = matchListing({ ...me, birthYear: 1988 }, listing, { now })
    expect(known.verdict).toBe('possible')
    expect(known.reasons.at(-1)).toBe('Nothing here tells you apart from a relative with the same name.')
  })
})

describe('who gets the birth year', () => {
  it('a site that searches by age is named next to "only that one gets it"', () => {
    const why = personalFields([{ name: 'MyLife', formRequires: ['birthYear'] }, { name: 'PeopleFinders', searchInputs: ['name', 'age'] }]).birthYear.why
    expect(why).toContain('only that one gets it, and only the year.')
    expect(why).toContain('PeopleFinders gets your age, not the year, typed into the search.')
  })
})
