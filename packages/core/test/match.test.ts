import { describe, expect, it } from 'vitest'
import { factProves, independentSources, isCommonName, listingGaps, matchListing, matchRecord, nameCommonness, nameParts, nameReadings, nameStrength, parsePlace, relatedName, sameRecord, surnameCore, toStateCode, type MatchCandidate, type MatchProfile, type MatchVerdictKind } from '../src/index.ts'

const NOW = Date.UTC(2026, 11, 21)
/** A name the frequency list does not have, so it needs as much proof as a common one. */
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
/** A name the list knows and that few people share. */
const brock: MatchProfile = { ...jordan, legalName: 'Jordan A Brock', relatives: ['Dana Brock'] }
const m = (c: Partial<Parameters<typeof matchListing>[1]>, p: MatchProfile = jordan) =>
  matchListing(p, { name: 'Jordan Testperson', age: null, locations: [], relatives: [], ...c }, { now: NOW })

const b = (c: Partial<MatchCandidate>, p: MatchProfile = brock) => m({ name: 'Jordan Brock', ...c }, p)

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
    // A different first name is a different person, however alike it looks.
    expect(nameStrength('Carl Example', 'Carla Example')).toBe(0)
    expect(nameStrength('Daniel Example', 'Danielle Example')).toBe(0)
    expect(nameStrength('William Example', 'Bill Example')).toBe(1)
    // The surname has to be the surname, not a word somewhere in the line.
    expect(nameStrength('John Smith', 'John Williams Smith Rd')).toBeLessThan(2)
    expect(nameStrength('John Smith', 'SMITH, JOHN B')).toBe(2)
    expect(nameStrength('Mary Smith-Jones', 'Mary Smith Jones')).toBe(2)
    expect(nameStrength('Mary Smith-Jones', 'Mary Jones')).toBe(1)
    expect(nameStrength('Maria Garcia Lopez', 'Maria Garcia-Lopez')).toBe(2)
    expect(nameStrength('Maria de la Cruz', 'Maria Delacruz')).toBe(2)
  })

  it('a first name and a middle initial are never read as a longer first name', () => {
    expect(nameStrength('Carl A Smith', 'Carla Smith')).toBe(0)
    expect(nameStrength('Carla Smith', 'Carl A Smith')).toBe(0)
    expect(nameStrength('Robert A Smith', 'Roberta Smith')).toBe(0)
    expect(nameStrength('Dana Smith', 'Dan A Smith')).toBe(0)
    // A whole middle name still joins: one name written two ways.
    expect(nameStrength('Mary Ann Smith', 'Maryann Smith')).toBe(2)
    expect(nameStrength('Maryann Smith', 'MARY ANN SMITH')).toBe(2)
  })

  it('"Van" and "Le" before the surname may be a middle name or part of the surname: both readings are compared', () => {
    expect(nameParts('Minh Van Nguyen')).toMatchObject({ first: 'minh', middle: ['van'], last: ['nguyen'], typed: { first: 'Minh', last: 'Nguyen', full: 'Minh Van Nguyen' }, alt: { middle: [], last: ['van', 'nguyen'], typed: { last: 'Van Nguyen' } } })
    expect(nameParts('Erik Van Dyke')).toMatchObject({ middle: [], last: ['van', 'dyke'], typed: { last: 'Van Dyke' }, alt: { middle: ['van'], last: ['dyke'], typed: { last: 'Dyke' } } })
    expect(nameParts('Erik van Dyke')).toMatchObject({ last: ['van', 'dyke'] })
    expect(nameParts('Erik van Dyke')!.alt).toBeUndefined()
    expect(nameParts('minh van nguyen')).toMatchObject({ middle: ['van'], last: ['nguyen'] })
    expect(nameParts('Van Nguyen')).toMatchObject({ first: 'van', last: ['nguyen'] })
    expect(nameReadings('Minh Van Nguyen').map((r) => r.typed.last)).toEqual(['Nguyen', 'Van Nguyen'])
    expect(nameReadings('John Smith')).toHaveLength(1)
    for (const shown of ['Minh Nguyen', 'Minh V Nguyen', 'MINH VAN NGUYEN', 'Nguyen, Minh Van', 'Minh Vannguyen']) expect(nameStrength('Minh Van Nguyen', shown), shown).toBe(2)
    expect(nameStrength('Anna Le Tran', 'Anna Tran')).toBe(2)
    expect(nameStrength('Anna Le Tran', 'Anna L Tran')).toBe(2)
    expect(nameStrength('Erik Van Dyke', 'Erik Vandyke')).toBe(2)
    expect(nameStrength('Minh Van Nguyen', 'Minh Tran')).toBe(0)
  })

  it('a surname shown without its particles is close, never the exact name', () => {
    expect(nameStrength('Maria de la Cruz', 'Maria Cruz')).toBe(1)
    expect(nameStrength('Maria De La Cruz', 'MARIA DE LA CRUZ')).toBe(2)
    expect(nameStrength('Carlo De Luca', 'Carlo Luca')).toBe(1)
    expect(nameStrength('Carlo De Luca', 'Carlo D Luca')).toBe(1)
    expect(nameStrength('Mary St John', 'Mary Stjohn')).toBe(2)
    expect(nameStrength('Mary St John', 'Mary John')).toBe(1)
    expect(nameStrength('Maria de la Cruz', 'Maria de la Rosa')).toBe(0)
    expect(surnameCore(['de', 'la', 'cruz'])).toEqual(['cruz'])
    expect(surnameCore(['le'])).toEqual(['le'])
    expect(isCommonName('Minh Van Nguyen')).toBe(isCommonName('Minh Nguyen'))
  })

  it('reads titles, suffixes, last-name-first and double surnames', () => {
    expect(nameParts('Dr. John A. Smith Jr.')).toMatchObject({ first: 'john', middle: ['a'], last: ['smith'], suffix: 'Jr', typed: { first: 'John', last: 'Smith' } })
    expect(nameParts('SMITH, JOHN B')).toMatchObject({ first: 'john', middle: ['b'], last: ['smith'], suffix: null })
    expect(nameParts('Smith Jr, John')).toMatchObject({ first: 'john', last: ['smith'], suffix: 'Jr' })
    expect(nameParts('John Smith, III')).toMatchObject({ first: 'john', last: ['smith'], suffix: 'III' })
    expect(nameParts('John V Smith')).toMatchObject({ middle: ['v'], suffix: null })
    expect(nameParts('Mary Smith-Jones')).toMatchObject({ first: 'mary', last: ['smith', 'jones'], typed: { first: 'Mary', last: 'Smith-Jones' } })
    expect(nameParts('María de la Cruz')).toMatchObject({ first: 'maria', middle: [], last: ['de', 'la', 'cruz'], typed: { last: 'de la Cruz' } })
    expect(nameParts("Sean O'Brien")).toMatchObject({ last: ['obrien'], typed: { last: "O'Brien" } })
    expect(nameParts('Cher')).toBeNull()
  })

  it('knows which names are common from the bundled list', () => {
    expect(isCommonName('John Smith')).toBe(true)
    expect(isCommonName('Maria Garcia')).toBe(true)
    expect(isCommonName('Jordan Testperson')).toBe(false)
    expect(isCommonName('Zebulon Smith')).toBe(false)
    expect(nameCommonness('John Smith')).toBe('common')
    expect(nameCommonness('Jordan Brock')).toBe('uncommon')
    for (const n of ['Zebulon Smith', 'Jordan Testperson', 'Mary Testperson-Smith', 'Cher']) expect(nameCommonness(n), n).toBe('unknown')
  })

  it('is a match when the name, city and age agree', () => {
    const r = b({ age: 38, locations: ['Oakland, CA', 'Fresno, CA'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/city/)
    expect(r.reasons.join(' ')).toMatch(/Age 38/)
    // The same with a name the list does not have: asked, because it may be a common one the list forgot.
    const unknown = m({ age: 38, locations: ['Oakland, CA', 'Fresno, CA'] })
    expect(unknown.verdict).toBe('possible')
    expect(unknown.missing).toEqual([{ kind: 'telling_fact', from: 'page' }])
  })

  it('a known phone with a fitting age is a match; a phone alone could be anyone in the household', () => {
    expect(m({ age: 38, phones: ['510-555-0142'] }).verdict).toBe('match')
    const alone = m({ phones: ['510-555-0142'] })
    expect(alone.verdict).toBe('possible')
    expect(alone.reasons.at(-1)).toMatch(/relative with the same name/)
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

  it('places they never told us about are asked about (an old address), not ruled out; for a common name they are noise', () => {
    const r = m({ locations: ['Austin, TX', 'Dallas, TX'] })
    expect(r.verdict).toBe('possible')
    expect(r.reasons.at(-1)).toMatch(/places you have not told us about/)
    const john = { ...jordan, legalName: 'John Smith' }
    expect(m({ name: 'John Smith', locations: ['Austin, TX'] }, john).verdict).toBe('no')
    expect(m({ name: 'John Smith', age: 38, locations: ['Austin, TX'] }, john).verdict).toBe('possible') // the age fits: ask
  })

  it('is no for a different name', () => {
    expect(m({ name: 'Morgan Testperson', locations: ['Oakland, CA'] }).verdict).toBe('no')
  })

  it('counts past cities and relatives', () => {
    const r = b({ age: 38, locations: ['Portland, OR'], relatives: ['Dana Brock', 'Sam Nobody'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/relative/)
  })

  it('uses other names (maiden names)', () => {
    const p = { ...brock, otherNames: ['Jordan Lindsey'] }
    expect(m({ name: 'Jordan Lindsey', locations: ['Oakland, CA'], age: 38 }, p).verdict).toBe('match')
  })

  it('an email of theirs never replaces an age; with a contradiction and a second fact it is asked, with the contradiction stated', () => {
    expect(b({ emails: ['Jordan@Example.com'] }).verdict).toBe('possible')
    expect(b({ age: 70, emails: ['Jordan@Example.com'] }).verdict).toBe('no')
    const r = b({ age: 70, emails: ['Jordan@Example.com'], phones: ['510-555-0142'] })
    expect(r.verdict).toBe('possible')
    expect(r.reasons.join(' ')).toMatch(/does not fit/)
  })

  it('a different middle initial is someone else; the same middle name is a fact', () => {
    expect(m({ name: 'Jordan B Testperson', age: 38, locations: ['Oakland, CA'] }).verdict).toBe('no')
    expect(b({ name: 'Jordan A. Brock', age: 38, locations: ['Oakland, CA'] }).verdict).toBe('match')
    expect(b({ name: 'Jordan B Brock', age: 38, locations: ['Oakland, CA'] }, { ...brock, legalName: 'Jordan Brock' }).verdict).toBe('match') // theirs is unknown
    // Giving the same name once more without its middle name does not excuse a wrong one.
    expect(b({ name: 'Jordan B Brock', age: 38, locations: ['Oakland, CA'] }, { ...brock, otherNames: ['Jordan Brock'] }).verdict).toBe('no')
    // Two whole middle names that only start alike are two people; a spelling of one name is not.
    const michael = { ...brock, legalName: 'Jordan Michael Brock' }
    expect(b({ name: 'Jordan Mark Brock', age: 38, locations: ['Oakland, CA'] }, michael).verdict).toBe('no')
    for (const n of ['Jordan M Brock', 'Jordan Micheal Brock', 'Jordan Mike Brock']) expect(b({ name: n, age: 38, locations: ['Oakland, CA'] }, michael).verdict, n).toBe('match')
  })

  it('with a common name, two different telling facts are needed, or their own phone and the age', () => {
    const john: MatchProfile = { ...jordan, legalName: 'John Smith' }
    const j = (c: object, p = john) => matchListing(p, { name: 'John Smith', age: 38, locations: ['Oakland, CA'], relatives: [], ...c }, { now: NOW, commonName: true })
    expect(j({}).verdict).toBe('possible')
    expect(j({}).reasons.at(-1)).toContain('share this name')
    expect(j({ locations: ['Oakland, CA', 'Portland, OR'] }).verdict).toBe('possible')
    expect(j({ relatives: ['Dana Brock'] }, { ...john, relatives: ['Dana Brock'] }).verdict).toBe('possible')
    expect(j({ locations: ['Portland, OR'], relatives: ['Dana Brock'] }, { ...john, relatives: ['Dana Brock'] }).verdict).toBe('match')
    expect(j({ locations: ['Portland, OR'], relatives: ['Mary Smith'] }, { ...john, relatives: ['Mary Smith'] }).verdict).toBe('possible') // half a fact
    expect(j({ phones: ['510-555-0142'] }).verdict).toBe('match')
    // Two common relatives stay half a fact, and one with his own name is none.
    expect(j({ locations: ['Portland, OR'], relatives: ['Mary Smith', 'Robert Smith', 'John Smith'] }, { ...john, relatives: ['Mary Smith', 'Robert Smith', 'John Smith'] }).verdict).toBe('possible')
    // Two past cities are one kind of fact: a namesake of one region shares both.
    expect(j({ locations: ['Portland, OR', 'Salem, OR'] }, { ...john, pastCities: [{ city: 'Portland', region: 'OR' }, { city: 'Salem', region: 'OR' }] }).verdict).toBe('possible')
    const linked = { phones: ['510-555-0199'], relatives: [] }
    expect(j({ phones: ['(510) 555-0199'] }, { ...john, linked }).verdict).toBe('possible') // numbers are recycled
    expect(matchListing({ ...john, linked }, { name: 'John Smith', age: null, locations: [], relatives: [], phones: ['5105550199'] }, { now: NOW, commonName: true }).verdict).toBe('possible') // a link alone is not proof
    // The bundled list decides when the caller does not say.
    expect(matchListing(john, { name: 'John Smith', age: 38, locations: ['Oakland, CA'], relatives: [] }, { now: NOW }).verdict).toBe('possible')
  })

  it('a relative shared with another listing of theirs only hints: possible, never match', () => {
    const p: MatchProfile = { ...jordan, relatives: [], linked: { phones: [], relatives: ['Riley Testperson'] } }
    const r = m({ age: 38, locations: ['Fresno, CA'], relatives: ['Riley Testperson'] }, p)
    expect(r.verdict).toBe('possible')
    expect(r.reasons.join(' ')).toMatch(/same relative as another listing/)
  })

  it('details shared with a listing they said is not them hold a listing back', () => {
    const notMine = { phones: ['510-555-0142'], relatives: ['Riley Testperson'] }
    const r = m({ locations: ['Oakland, CA'], relatives: ['Riley Testperson'], emails: [] }, { ...jordan, birthYear: null, legalName: 'Jordan Testperson Jr', notMine })
    expect(r.verdict).toBe('possible')
    // Their own listing, with their own age on it, is not held back by sharing the family's relatives.
    const family = { phones: [], relatives: ['Dana Brock'] }
    expect(b({ age: 38, locations: ['Oakland, CA'], relatives: ['Dana Brock'] }, { ...brock, notMine: family }).verdict).toBe('match')
    const jr = { ...brock, birthYear: null, legalName: 'Jordan Brock Jr' }
    expect(b({ name: 'Jordan Brock Jr', locations: ['Oakland, CA'], relatives: ['Dana Brock'] }, jr).verdict).toBe('match')
    expect(b({ name: 'Jordan Brock Jr', locations: ['Oakland, CA'], relatives: ['Dana Brock'] }, { ...jr, notMine: family }).verdict).toBe('possible')
  })
})

// People who are easily mistaken for the customer. Each row is one listing a site could show; none of the "not them"
// rows may ever come back as a sure match, and the "them" rows must not be thrown away.
describe('the right person: household and namesake cases', () => {
  const NOW = Date.UTC(2026, 11, 21)
  const HOME = ['Columbus, OH']
  const FAMILY_PHONE = '614-555-0100'
  const MOTHER = 'Mary Smith'
  // John Smith Jr, born 1990 (36), lives in Columbus with his parents' landline on file.
  const junior: MatchProfile = { legalName: 'John Michael Smith Jr', birthYear: 1990, city: 'Columbus', region: 'OH', phones: [FAMILY_PHONE], emails: ['jr@example.com'], relatives: [MOTHER] }
  const noYear: MatchProfile = { ...junior, birthYear: null }
  const noSuffix: MatchProfile = { ...junior, legalName: 'John Smith' }
  // A rare name, so only the household can confuse.
  const quill: MatchProfile = { legalName: 'Carl Quillfeather', birthYear: 1990, city: 'Columbus', region: 'OH', phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }
  const married: MatchProfile = { legalName: 'Mary Jones', otherNames: ['Mary Quillfeather'], birthYear: 1985, city: 'Austin', region: 'TX', pastCities: [{ city: 'Columbus', region: 'OH' }], relatives: ['Ruth Lindsey'] }
  const hyphen: MatchProfile = { legalName: 'Mary Smith-Jones', birthYear: 1985, city: 'Columbus', region: 'OH' }
  const minh: MatchProfile = { legalName: 'Minh Van Nguyen', birthYear: 1990, city: 'Columbus', region: 'OH', phones: ['614-555-0144'], relatives: ['Lan Nguyen'] }
  const bill: MatchProfile = { legalName: 'William Quillfeather', birthYear: 1960, city: 'Columbus', region: 'OH' }

  type Row = [what: string, profile: MatchProfile, listing: Partial<MatchCandidate> & { name: string }, allowed: MatchVerdictKind[]]
  const rows: Row[] = [
    // Parent and child with the same name.
    ['father, Sr written out', junior, { name: 'John Smith Sr', age: 71, locations: HOME, relatives: [MOTHER] }, ['no']],
    ['father, Sr, no age shown, family phone', junior, { name: 'John M Smith Sr', locations: HOME, relatives: [MOTHER], phones: [FAMILY_PHONE] }, ['no']],
    ['father, Sr, customer gave no birth year', noYear, { name: 'John Smith Sr', age: 71, locations: HOME, relatives: [MOTHER] }, ['no']],
    ['father, no suffix shown, age 71', junior, { name: 'John Smith', age: 71, locations: HOME, relatives: [MOTHER] }, ['no']],
    ['father, no suffix, age 71, family phone', junior, { name: 'John Smith', age: 71, locations: HOME, relatives: [MOTHER], phones: [FAMILY_PHONE] }, ['possible', 'no']],
    ['father, no suffix, no age shown', junior, { name: 'John M Smith', locations: HOME, relatives: [MOTHER], phones: [FAMILY_PHONE] }, ['possible']],
    ['father, customer gave no birth year', noYear, { name: 'John Smith', age: 71, locations: HOME, relatives: [MOTHER], phones: [FAMILY_PHONE] }, ['possible']],
    ['father, customer never said he is a Jr', noSuffix, { name: 'John Smith Sr', age: 71, locations: HOME, relatives: [MOTHER], phones: [FAMILY_PHONE] }, ['possible', 'no']],
    ['grandfather, the third against a junior', junior, { name: 'John Smith III', age: 12, locations: HOME }, ['no']],
    ['the customer himself, Jr shown, a common mother is half a fact', noYear, { name: 'John M Smith Jr', locations: HOME, relatives: [MOTHER] }, ['possible']],
    ['the customer himself, age fits, a common mother is half a fact', junior, { name: 'John Smith', age: 36, locations: HOME, relatives: [MOTHER] }, ['possible']],
    ['the customer himself, age and the phone he gave', junior, { name: 'John Smith', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['match']],
    ['his own email and no age', junior, { name: 'John Smith', emails: ['JR@example.com'] }, ['possible']],
    // Spouse, siblings, twins: same home, phone, relatives, and for twins the same age.
    ['wife', quill, { name: 'Carla Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['twin brother', quill, { name: 'Craig Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['twin with the same initial, shown as an initial', quill, { name: 'C Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['possible']],
    ['sister Danielle against Daniel', { ...quill, legalName: 'Daniel Quillfeather' }, { name: 'Danielle Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['no']],
    ['a different middle initial in the same home', { ...quill, legalName: 'Carl A Quillfeather' }, { name: 'Carl B Quillfeather', age: 36, locations: HOME }, ['no']],
    ['a different middle initial, but the family phone', { ...quill, legalName: 'Carl A Quillfeather' }, { name: 'Carl B Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['possible', 'no']],
    ['the customer, a name the list does not have, age and city', quill, { name: 'Carl Quillfeather', age: 36, locations: HOME }, ['possible']],
    ['the customer, an uncommon name, age and city', { ...quill, legalName: 'Carl Lindsey' }, { name: 'Carl Lindsey', age: 36, locations: HOME }, ['match']],
    // A first name plus a middle initial that spells another first name.
    ['wife Carla against Carl A', { ...quill, legalName: 'Carl A Quillfeather' }, { name: 'Carla Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['husband Paul A against Paula', { ...quill, legalName: 'Paula Quillfeather' }, { name: 'Paul A Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['daughter Roberta against Robert A', { ...quill, legalName: 'Robert A Quillfeather' }, { name: 'Roberta Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    // "Van" and "Le": a middle name on one side, left out or cut to an initial on the other.
    ['the customer, middle name Van left out by the site', minh, { name: 'Minh Nguyen', age: 36, locations: HOME, phones: ['614-555-0144'] }, ['match']],
    ['the customer, middle name Van as an initial', minh, { name: 'Minh V Nguyen', age: 36, locations: HOME, phones: ['614-555-0144'] }, ['match']],
    ['a brother with another middle name', minh, { name: 'Minh T Nguyen', age: 36, locations: HOME, relatives: ['Lan Nguyen'] }, ['no']],
    ['the customer, middle name Le left out by the site', { ...minh, legalName: 'Anna Le Tran', relatives: ['Lan Tran'] }, { name: 'Anna Tran', age: 36, locations: HOME, relatives: ['Lan Tran'], phones: ['614-555-0144'] }, ['match']],
    ['a surname shown without its particles', { ...quill, legalName: 'Maria de la Cruz' }, { name: 'Maria Cruz', age: 36, locations: HOME }, ['possible']],
    // Common names: strangers in the same city.
    ['namesake, same city and age', noSuffix, { name: 'John Smith', age: 36, locations: HOME }, ['possible']],
    ['namesake, same city, age and middle name', { ...noSuffix, legalName: 'John Michael Smith' }, { name: 'John Michael Smith', age: 36, locations: HOME }, ['possible']],
    ['namesake elsewhere', noSuffix, { name: 'John Smith', age: 52, locations: ['Tampa, FL'] }, ['no']],
    ['common double surname and the city', { legalName: 'Maria Garcia Lopez', city: 'Columbus', region: 'OH' }, { name: 'Maria Garcia Lopez', locations: HOME }, ['possible']],
    ['the customer, common name, common mother listed', noSuffix, { name: 'John Smith', age: 36, locations: HOME, relatives: [MOTHER] }, ['possible']],
    // Married, maiden and hyphenated names; people who moved.
    ['maiden-name listing at the old address', married, { name: 'Mary Quillfeather', age: 41, locations: HOME, relatives: ['Ruth Lindsey'] }, ['match']],
    ['maiden name never given', { ...married, otherNames: [] }, { name: 'Mary Quillfeather', age: 41, locations: HOME }, ['no']],
    ['old address never given', { ...married, pastCities: [] }, { name: 'Mary Jones', age: 41, locations: HOME }, ['possible']],
    ['mother-in-law with the same married name', married, { name: 'Mary Jones', age: 68, locations: ['Austin, TX'] }, ['no']],
    ['half of a hyphenated surname', hyphen, { name: 'Mary Smith', age: 41, locations: HOME }, ['possible']],
    ['the other half, with a middle initial', hyphen, { name: 'Mary A Jones', age: 41, locations: HOME }, ['possible']],
    ['hyphenated name written with a space', hyphen, { name: 'Mary Smith Jones', age: 41, locations: HOME }, ['match']],
    ['last name first', hyphen, { name: 'SMITH-JONES, MARY', age: 41, locations: HOME }, ['match']],
    // Nicknames.
    ['Bill for William, not listed by the customer', bill, { name: 'Bill Quillfeather', age: 66, locations: HOME }, ['possible']],
    ['Gene for Eugene, listed by the customer', { ...bill, legalName: 'Eugene Lancaster', otherNames: ['Gene Lancaster'] }, { name: 'Gene Lancaster', age: 66, locations: HOME }, ['match']],
    ['son who goes by Bill', bill, { name: 'Bill Quillfeather', age: 34, locations: HOME }, ['no']],
  ]

  it.each(rows)('%s', (_what, profile, listing, allowed) => {
    const r = matchListing(profile, { age: null, locations: [], relatives: [], ...listing }, { now: NOW })
    expect(allowed, r.reasons.join(' ')).toContain(r.verdict)
  })

  it('never calls anyone but the customer a sure match', () => {
    const sure = rows.filter(([, profile, listing]) => matchListing(profile, { age: null, locations: [], relatives: [], ...listing }, { now: NOW }).verdict === 'match')
    expect(sure.map(([what]) => what).every((what) => /customer|maiden-name listing|hyphenated name written|last name first|listed by the customer/.test(what))).toBe(true)
  })
})

describe('the rules of 2026-12: what each answer needs', () => {
  const john: MatchProfile = { legalName: 'John A Smith', birthYear: 1988, city: 'Oakland', region: 'CA', pastCities: [{ city: 'Portland', region: 'OR' }], phones: ['510-555-0142'], emails: ['john@example.com'], relatives: ['Mary Smith', 'Riley Testperson'] }
  const j = (c: Partial<MatchCandidate>, p: MatchProfile = john) => m({ name: 'John Smith', ...c }, p)

  it.each<[string, Partial<MatchCandidate>, MatchProfile, MatchVerdictKind]>([
    ['right age, one past city', { age: 38, locations: ['Portland, OR'] }, john, 'possible'],
    ['right age and city, relative "Mary Smith"', { age: 38, locations: ['Oakland, CA'], relatives: ['Mary Smith'] }, john, 'possible'],
    ['right age and city, phone known only from another listing', { age: 38, locations: ['Oakland, CA'], phones: ['510-555-0199'] }, { ...john, linked: { phones: ['510-555-0199'], relatives: [] } }, 'possible'],
    ['right city and email, no age', { locations: ['Oakland, CA'], emails: ['john@example.com'] }, john, 'possible'],
    ['right age, two cities and a relative, wrong middle initial', { name: 'John B Smith', age: 38, locations: ['Oakland, CA', 'Portland, OR'], relatives: ['Riley Testperson'] }, john, 'possible'],
  ])('John Smith: %s', (_what, listing, profile, verdict) => {
    expect(j(listing, profile).verdict).toBe(verdict)
  })

  it('says as data which facts it used and what is missing', () => {
    const r = j({ locations: ['Oakland, CA'], relatives: ['Mary Smith'] })
    expect(r.facts).toEqual([
      { kind: 'name', effect: 'agrees', telling: 0, ours: 'John A Smith', shown: 'John Smith' },
      { kind: 'current_city', effect: 'agrees', telling: 0, ours: 'Oakland, CA', shown: 'Oakland, CA' },
      { kind: 'relative', effect: 'agrees', telling: 0.5, ours: 'Mary Smith', shown: 'Mary Smith' },
    ])
    expect(r.missing).toEqual([{ kind: 'age', from: 'page' }, { kind: 'telling_fact', from: 'page' }])
    // What a model may read names kinds only: no value of the person's or the listing's.
    expect(listingGaps(r)).toEqual({ agrees: ['name', 'current_city', 'relative'], conflicts: [], hints: [], missing: ['age', 'telling_fact'] })
    expect(j({ age: 38, phones: ['510-555-0142'] }).missing).toEqual([])
    expect(j({ age: 71 }).missing).toEqual([])
  })

  it('a page is only worth reading when it could show something we can compare', () => {
    // No past city, relative or phone given: no page can tell this John Smith from another one of his age.
    const bare: MatchProfile = { legalName: 'John Smith', birthYear: 1988, city: 'Oakland', region: 'CA' }
    expect(j({ age: 38, locations: ['Oakland, CA'] }, bare).missing).toEqual([{ kind: 'telling_fact', from: 'person' }])
    expect(j({ locations: ['Oakland, CA'] }, { ...john, birthYear: null }).missing.map((x) => x.kind)).toEqual(['birth_year', 'age', 'telling_fact'])
    expect(j({ age: 40, locations: ['Portland, OR'], phones: ['510-555-0142'] }).missing).toEqual([{ kind: 'age', from: 'person' }])
  })

  it('a wrong age or one wrong letter in the surname is asked with two telling facts, and ruled out with fewer', () => {
    const two = { locations: ['Portland, OR'], relatives: ['Riley Testperson'] }
    expect(j({ age: 60, ...two }).verdict).toBe('possible')
    expect(j({ age: 60, locations: ['Portland, OR'] }).verdict).toBe('no')
    for (const name of ['John Smyth', 'John Smit', 'John Smiht', 'John Smithe']) {
      expect(j({ name, age: 38, ...two }).verdict, name).toBe('possible')
      expect(j({ name, age: 38, locations: ['Oakland, CA'] }).verdict, name).toBe('no')
    }
    expect(j({ name: 'John Smythe', age: 38, ...two }).verdict).toBe('no') // two letters
    expect(j({ name: 'Joan Smyth', age: 38, ...two }).verdict).toBe('no') // another first name
    expect(j({ name: 'John Smith Sr', age: 38, ...two, phones: ['510-555-0142'] }, { ...john, legalName: 'John A Smith Jr' }).verdict).toBe('no') // never asked
  })

  it('what a search engine shows is asked about, however much of it fits', () => {
    const c = { name: 'John Smith', age: 38, locations: ['Oakland, CA', 'Portland, OR'], relatives: [], phones: ['510-555-0142'] }
    expect(matchListing(john, c, { now: NOW }).verdict).toBe('match')
    const lead = matchListing(john, c, { now: NOW, searchResultOnly: true })
    expect(lead.verdict).toBe('possible')
    expect(lead.missing).toEqual([{ kind: 'page', from: 'page' }])
  })

  it('a city without its state proves nothing, and the current city given again is no past city', () => {
    const c = { age: 38, phones: [], relatives: [] }
    expect(b({ ...c, locations: ['Springfield, MO'] }, { ...brock, city: null, region: null, pastCities: [{ city: 'Springfield' }] }).verdict).toBe('possible')
    const twice = { ...john, relatives: ['Dana Brock'], pastCities: [{ city: 'Oakland', region: 'CA' }] }
    expect(j({ age: 38, locations: ['Oakland, CA'], relatives: ['Dana Brock'] }, twice).verdict).toBe('possible')
  })

  it('a caller can raise what a match needs and never lower it', () => {
    const c = { name: 'Jordan Brock', age: 38, locations: ['Oakland, CA'], relatives: [] }
    expect(matchListing(brock, c, { now: NOW }).verdict).toBe('match')
    expect(matchListing(brock, c, { now: NOW, commonName: true }).verdict).toBe('possible')
    expect(matchListing(john, { ...c, name: 'John Smith' }, { now: NOW, commonName: false }).verdict).toBe('possible')
  })

  it('a confirmed listing is found again among one site\'s records by its age and one more fact', () => {
    const record: MatchProfile = { legalName: 'John Smith', birthYear: 1988, city: 'Columbus', region: 'OH', pastCities: [{ city: 'Dayton', region: 'OH' }], relatives: ['Mary Smith'] }
    const again = (c: Partial<MatchCandidate>) => matchRecord(record, { name: 'John Smith', age: null, locations: [], relatives: [], ...c }, { now: NOW }).verdict
    expect(again({ age: 38, locations: ['Dayton, OH'], relatives: ['Mary Smith'] })).toBe('match')
    expect(again({ age: 38, locations: ['Columbus, OH'] })).toBe('possible')
    expect(again({ age: 71, locations: ['Columbus, OH'], relatives: ['Mary Smith'] })).toBe('no')
    expect(again({ locations: ['Columbus, OH'] })).toBe('possible')
  })

  it('sites with one owner are one source, and a found fact proves nothing until it is confirmed', () => {
    const [a, sameOwner, other] = [{ siteId: 'a', owner: 'Example Data, Inc.' }, { siteId: 'b', owner: 'example data inc' }, { siteId: 'c', owner: null }]
    expect(independentSources([a, sameOwner])).toBe(1)
    expect(independentSources([a, sameOwner, other])).toBe(2)
    expect(factProves({ confirmedByPerson: false, provenOn: [a, sameOwner] })).toBe(false)
    expect(factProves({ confirmedByPerson: false, provenOn: [a, other] })).toBe(true)
    expect(factProves({ confirmedByPerson: true, provenOn: [] })).toBe(true)
    expect(factProves({ confirmedByPerson: false, rejectedByPerson: true, provenOn: [a, other] })).toBe(false)
  })
})

describe('the record at an address, then and now', () => {
  const NOW = Date.UTC(2026, 11, 22)
  const was: MatchCandidate = { name: 'Alice Lee', age: 41, locations: ['Oakland, CA', 'Fresno, CA'], relatives: ['Maya Lee'] }
  const same = (now: Partial<MatchCandidate>, before: MatchCandidate = was) => sameRecord(before, { ...was, ...now }, { now: NOW, readAt: NOW - 40 * 86_400_000 })

  it('is the same record when it still shows the person who was approved', () => {
    expect(same({})).toBe(true)
    expect(same({ age: 42 })).toBe(true) // a birthday since
    expect(same({ name: 'Alice M Lee', locations: ['Fresno, CA'], relatives: [] })).toBe(true) // the site shows less today
    expect(same({ age: null, relatives: ['Maya Lee', 'Tom Lee'] })).toBe(true)
    // A record that showed nothing to compare by cannot be contradicted.
    expect(same({ age: null, locations: [], relatives: [] })).toBe(true)
  })

  it('is another record when the next person with that name has moved into the address', () => {
    // The probe: same address, same name, another age and another family.
    expect(same({ age: 73, relatives: ['Bob Stranger'] })).toBe(false)
    expect(same({ age: 73 })).toBe(false) // a parent: same home, same relatives
    expect(same({ name: 'Alice Lee Sr' }, { ...was, name: 'Alice Lee Jr' })).toBe(false)
    expect(same({ name: 'Alice B Lee' }, { ...was, name: 'Alice M Lee' })).toBe(false)
    expect(same({ name: 'Alicia Lee' })).toBe(false)
    expect(same({ name: 'Maya Lee' })).toBe(false)
    // Same name, no age to go by, and nothing in common: other places, other relatives.
    expect(same({ age: null, locations: ['Reno, NV'], relatives: ['Bob Stranger'] })).toBe(false)
  })

  it('a known detail that is on the page, though it is unclear whose, keeps it open; one that is clearly the person\'s still decides', () => {
    const after = { ...was, age: null, locations: ['Reno, NV'], relatives: ['Bob Stranger'] }
    const with_ = (elsewhere: { locations?: string[]; ages?: number[]; phones?: string[] }, a: MatchCandidate = after, before: MatchCandidate = was) => sameRecord(before, a, { now: NOW, readAt: NOW, elsewhere: { locations: [], ages: [], phones: [], ...elsewhere } })
    expect(with_({})).toBe(false)
    expect(with_({ locations: ['Tulsa, OK'], ages: [73] })).toBe(false)
    expect(with_({ locations: [was.locations[0]!] })).toBe(true)
    expect(with_({ ages: [was.age!] })).toBe(true)
    expect(with_({ phones: ['510.555.0100'] }, after, { ...was, phones: ['(510) 555-0100'] })).toBe(true)
    expect(with_({ locations: [was.locations[0]!] }, { ...after, age: 73 })).toBe(false)
  })
})

describe('another name of the same person', () => {
  it('keeps the first name or the surname of the legal name', () => {
    expect(relatedName('Alice Lee', 'Alice Marchetti')).toBe(true) // a maiden or married name
    expect(relatedName('Alice Lee', 'Allie Lee')).toBe(true) // the surname is kept
    expect(relatedName('Katherine Example', 'Kate Smith')).toBe(true)
    expect(relatedName('Mary Smith-Jones', 'Mary Jones')).toBe(true)
    expect(relatedName('Maria de la Cruz', 'Maria Cruz')).toBe(true)
    expect(relatedName('Katherine Example', 'Kate')).toBe(true) // one word: a nickname of the first name
    expect(relatedName('Alice Lee', 'Lee')).toBe(true)
  })

  it('a name that keeps neither is somebody else', () => {
    expect(relatedName('Alice Lee', 'Target Person')).toBe(false)
    expect(relatedName('Alice Lee', 'Bob Stranger')).toBe(false)
    // An initial alone keeps nothing.
    expect(relatedName('Alice Lee', 'A Stranger')).toBe(false)
    expect(relatedName('Alice Lee', 'Stranger')).toBe(false)
    expect(relatedName('Alice Lee', '')).toBe(false)
  })
})

describe('a relative with the same name', () => {
  const now = Date.UTC(2026, 5, 1)
  const me: MatchProfile = { legalName: 'Quill Tarrowby', birthYear: 1980, city: 'Reno', region: 'NV', pastCities: [{ city: 'Salem', region: 'OR' }], relatives: ['Orla Tarrowby'], phones: ['(775) 555-0142'] }
  const listed = (age: number | null) => ({ name: 'Quill Tarrowby', age, locations: ['Reno, NV', 'Salem, OR'], relatives: ['Orla Tarrowby'], phones: ['(775) 555-0142'] })
  const verdict = (p: Partial<MatchProfile>, age: number | null) => matchListing({ ...me, ...p }, listed(age), { now })

  it('their age rules a listing out, also when the shared home and relatives fit', () => {
    // Without knowing of them, two agreeing facts make it a question.
    expect(verdict({}, 71).verdict).toBe('possible')
    const r = verdict({ sameNameRelative: { birthYear: 1955 } }, 71)
    expect(r).toMatchObject({ verdict: 'no', facts: expect.arrayContaining([expect.objectContaining({ kind: 'age', effect: 'conflicts' })]) })
    expect(r.reasons.at(-1)).toBe('Age 71 fits your relative with the same name, not you.')
    // An age that fits neither is still a question.
    expect(verdict({ sameNameRelative: { birthYear: 1955 } }, 60).verdict).toBe('possible')
  })
  it("the person's own age still settles it, unless the two are nearly the same age", () => {
    expect(verdict({ sameNameRelative: { birthYear: 1955 } }, 46).verdict).toBe('match')
    expect(verdict({ sameNameRelative: { birthYear: null } }, 46).verdict).toBe('match')
    expect(verdict({ sameNameRelative: { birthYear: 1981 } }, 46).verdict).toBe('possible')
  })
  it('without an age it says that there are two of them', () => {
    expect(verdict({ sameNameRelative: { birthYear: null } }, null).reasons.at(-1)).toBe('You have a relative with the same name, and nothing here tells the two of you apart.')
    expect(verdict({ birthYear: null, sameNameRelative: { birthYear: 1955 } }, 71)).toMatchObject({ verdict: 'possible' })
  })
})
