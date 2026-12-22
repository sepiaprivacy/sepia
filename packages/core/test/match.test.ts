import { describe, expect, it } from 'vitest'
import { matchListing, nameStrength, parsePlace, toStateCode, type MatchProfile } from '../src/index.ts'

const NOW = Date.UTC(2026, 11, 21)
const jordan: MatchProfile = {
  legalName: 'Jordan A Testperson',
  birthYear: 1988,
  city: 'Oakland',
  region: 'CA',
  pastCities: [{ city: 'Portland', region: 'OR' }],
  phones: ['(510) 555-0142'],
  emails: ['jordan@example.com'],
  relatives: ['Riley Testperson'],
}
const m = (c: Partial<Parameters<typeof matchListing>[1]>, p: MatchProfile = jordan) =>
  matchListing(p, { name: 'Jordan Testperson', age: null, locations: [], relatives: [], ...c }, { now: NOW })

describe('people-search matching', () => {
  it('parses places and states', () => {
    expect(parsePlace('Oakland, CA')).toEqual({ city: 'oakland', state: 'CA' })
    expect(parsePlace('San Francisco, California 94110')).toEqual({ city: 'san francisco', state: 'CA' })
    expect(parsePlace('Portland OR')).toEqual({ city: 'portland', state: 'OR' })
    expect(parsePlace('New York, NY')).toEqual({ city: 'new york', state: 'NY' })
    expect(toStateCode('new york')).toBe('NY')
    expect(toStateCode('XX')).toBeNull()
  })

  it('compares names', () => {
    expect(nameStrength('Jordan A Testperson', 'JORDAN TESTPERSON')).toBe(2)
    expect(nameStrength('Jordan Testperson', 'J Testperson')).toBe(1)
    expect(nameStrength('Katherine Example', 'Kate Example')).toBe(1)
    expect(nameStrength('Jordan Testperson', 'Jordan Otherperson')).toBe(0)
    expect(nameStrength('Jordan Testperson Jr', 'Jordan Testperson')).toBe(2)
  })

  it('is a match when the name, city and age agree', () => {
    const r = m({ age: 38, locations: ['Oakland, CA', 'Fresno, CA'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/city/)
    expect(r.reasons.join(' ')).toMatch(/Age 38/)
  })

  it('a known phone alone is a match', () => {
    expect(m({ phones: ['510-555-0142'] }).verdict).toBe('match')
  })

  it('is possible when only the name and state agree', () => {
    const r = m({ locations: ['Fresno, CA'] })
    expect(r.verdict).toBe('possible')
    expect(r.reasons.some((x) => /state/.test(x))).toBe(true)
  })

  it('is possible with a name only and nothing else shown', () => {
    expect(m({}).verdict).toBe('possible')
  })

  it('is no when the age is far off', () => {
    const r = m({ age: 71, locations: ['Oakland, CA'] })
    expect(r.verdict).toBe('no')
    expect(r.reasons.at(-1)).toMatch(/does not fit/)
  })

  it('is no when every place is elsewhere', () => {
    expect(m({ locations: ['Austin, TX', 'Dallas, TX'] }).verdict).toBe('no')
  })

  it('is no for a different name', () => {
    expect(m({ name: 'Morgan Testperson', locations: ['Oakland, CA'] }).verdict).toBe('no')
  })

  it('counts past cities and relatives', () => {
    const r = m({ locations: ['Portland, OR'], relatives: ['Riley Testperson', 'Sam Nobody'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/relative/)
  })

  it('uses other names (maiden names)', () => {
    const p = { ...jordan, otherNames: ['Jordan Maidenname'] }
    expect(m({ name: 'Jordan Maidenname', locations: ['Oakland, CA'], age: 38 }, p).verdict).toBe('match')
  })

  it('a strong fact survives a contradiction, with the contradiction stated', () => {
    const r = m({ age: 70, emails: ['Jordan@Example.com'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/does not fit/)
  })

  it('a different middle initial is someone else; the same middle name is a fact', () => {
    expect(m({ name: 'Jordan B Testperson', age: 38, locations: ['Oakland, CA'] }).verdict).toBe('no')
    expect(m({ name: 'Jordan A. Testperson', age: 38, locations: ['Oakland, CA'] }).verdict).toBe('match')
    expect(m({ name: 'Jordan B Testperson', age: 38, locations: ['Oakland, CA'] }, { ...jordan, legalName: 'Jordan Testperson' }).verdict).toBe('match') // theirs is unknown
  })

  it('with a common name, city and age are not enough; a past city, relative or phone is', () => {
    const john: MatchProfile = { ...jordan, legalName: 'John Smith' }
    const j = (c: object, p = john) => matchListing(p, { name: 'John Smith', age: 38, locations: ['Oakland, CA'], relatives: [], ...c }, { now: NOW, commonName: true })
    expect(j({}).verdict).toBe('possible')
    expect(j({}).reasons.at(-1)).toContain('share this name')
    expect(j({ locations: ['Oakland, CA', 'Portland, OR'] }).verdict).toBe('match')
    expect(j({ relatives: ['Riley Testperson'] }).verdict).toBe('match')
    const linked = { phones: ['510-555-0199'], relatives: [] }
    expect(j({ phones: ['(510) 555-0199'] }, { ...john, linked }).verdict).toBe('match')
    expect(matchListing({ ...john, linked }, { name: 'John Smith', age: null, locations: [], relatives: [], phones: ['5105550199'] }, { now: NOW, commonName: true }).verdict).toBe('possible') // a link alone is not proof
  })
})
