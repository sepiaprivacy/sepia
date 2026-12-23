import { describe, expect, it } from 'vitest'
import { isCommonName, matchListing, nameParts, nameReadings, nameStrength, parsePlace, relatedName, sameRecord, surnameCore, toStateCode, type MatchCandidate, type MatchProfile, type MatchVerdictKind } from '../src/index.ts'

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
  })

  it('is a match when the name, city and age agree', () => {
    const r = m({ age: 38, locations: ['Oakland, CA', 'Fresno, CA'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/city/)
    expect(r.reasons.join(' ')).toMatch(/Age 38/)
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
    const r = m({ age: 38, locations: ['Portland, OR'], relatives: ['Riley Testperson', 'Sam Nobody'] })
    expect(r.verdict).toBe('match')
    expect(r.reasons.join(' ')).toMatch(/relative/)
  })

  it('uses other names (maiden names)', () => {
    const p = { ...jordan, otherNames: ['Jordan Maidenname'] }
    expect(m({ name: 'Jordan Maidenname', locations: ['Oakland, CA'], age: 38 }, p).verdict).toBe('match')
  })

  it('an email of theirs is a match; with a contradiction it is asked, with the contradiction stated', () => {
    expect(m({ emails: ['Jordan@Example.com'] }).verdict).toBe('match')
    const r = m({ age: 70, emails: ['Jordan@Example.com'] })
    expect(r.verdict).toBe('possible')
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
    expect(m({ age: 38, locations: ['Oakland, CA'], relatives: ['Riley Testperson'] }, { ...jordan, notMine }).verdict).toBe('match')
    const jr = { ...jordan, birthYear: null, legalName: 'Jordan Testperson Jr' }
    expect(m({ name: 'Jordan Testperson Jr', locations: ['Oakland, CA'], relatives: ['Riley Testperson'] }, jr).verdict).toBe('match')
    expect(m({ name: 'Jordan Testperson Jr', locations: ['Oakland, CA'], relatives: ['Riley Testperson'] }, { ...jr, notMine }).verdict).toBe('possible')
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
  const married: MatchProfile = { legalName: 'Mary Jones', otherNames: ['Mary Quillfeather'], birthYear: 1985, city: 'Austin', region: 'TX', pastCities: [{ city: 'Columbus', region: 'OH' }], relatives: ['Ruth Quillfeather'] }
  const hyphen: MatchProfile = { legalName: 'Mary Smith-Jones', birthYear: 1985, city: 'Columbus', region: 'OH' }
  const minh: MatchProfile = { legalName: 'Minh Van Nguyen', birthYear: 1990, city: 'Columbus', region: 'OH', relatives: ['Lan Nguyen'] }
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
    ['the customer himself, Jr shown', noYear, { name: 'John M Smith Jr', locations: HOME, relatives: [MOTHER] }, ['match']],
    ['the customer himself, age fits, rare-enough evidence', junior, { name: 'John Smith', age: 36, locations: HOME, relatives: [MOTHER] }, ['match']],
    ['the customer himself, his own email', junior, { name: 'John Smith', emails: ['JR@example.com'] }, ['match']],
    // Spouse, siblings, twins: same home, phone, relatives, and for twins the same age.
    ['wife', quill, { name: 'Carla Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['twin brother', quill, { name: 'Craig Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['twin with the same initial, shown as an initial', quill, { name: 'C Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['possible']],
    ['sister Danielle against Daniel', { ...quill, legalName: 'Daniel Quillfeather' }, { name: 'Danielle Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['no']],
    ['a different middle initial in the same home', { ...quill, legalName: 'Carl A Quillfeather' }, { name: 'Carl B Quillfeather', age: 36, locations: HOME }, ['no']],
    ['a different middle initial, but the family phone', { ...quill, legalName: 'Carl A Quillfeather' }, { name: 'Carl B Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE] }, ['possible', 'no']],
    ['the customer, rare name, age and city', quill, { name: 'Carl Quillfeather', age: 36, locations: HOME }, ['match']],
    // A first name plus a middle initial that spells another first name.
    ['wife Carla against Carl A', { ...quill, legalName: 'Carl A Quillfeather' }, { name: 'Carla Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['husband Paul A against Paula', { ...quill, legalName: 'Paula Quillfeather' }, { name: 'Paul A Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    ['daughter Roberta against Robert A', { ...quill, legalName: 'Robert A Quillfeather' }, { name: 'Roberta Quillfeather', age: 36, locations: HOME, phones: [FAMILY_PHONE], relatives: ['Ruth Quillfeather'] }, ['no']],
    // "Van" and "Le": a middle name on one side, left out or cut to an initial on the other.
    ['the customer, middle name Van left out by the site', minh, { name: 'Minh Nguyen', age: 36, locations: HOME, relatives: ['Lan Nguyen'] }, ['match']],
    ['the customer, middle name Van as an initial', minh, { name: 'Minh V Nguyen', age: 36, locations: HOME, relatives: ['Lan Nguyen'] }, ['match']],
    ['a brother with another middle name', minh, { name: 'Minh T Nguyen', age: 36, locations: HOME, relatives: ['Lan Nguyen'] }, ['no']],
    ['the customer, middle name Le left out by the site', { ...minh, legalName: 'Anna Le Tran', relatives: ['Lan Tran'] }, { name: 'Anna Tran', age: 36, locations: HOME, relatives: ['Lan Tran'] }, ['match']],
    ['a surname shown without its particles', { ...quill, legalName: 'Maria de la Cruz' }, { name: 'Maria Cruz', age: 36, locations: HOME }, ['possible']],
    // Common names: strangers in the same city.
    ['namesake, same city and age', noSuffix, { name: 'John Smith', age: 36, locations: HOME }, ['possible']],
    ['namesake, same city, age and middle name', { ...noSuffix, legalName: 'John Michael Smith' }, { name: 'John Michael Smith', age: 36, locations: HOME }, ['possible']],
    ['namesake elsewhere', noSuffix, { name: 'John Smith', age: 52, locations: ['Tampa, FL'] }, ['no']],
    ['common double surname and the city', { legalName: 'Maria Garcia Lopez', city: 'Columbus', region: 'OH' }, { name: 'Maria Garcia Lopez', locations: HOME }, ['possible']],
    ['the customer, common name, mother listed', noSuffix, { name: 'John Smith', age: 36, locations: HOME, relatives: [MOTHER] }, ['match']],
    // Married, maiden and hyphenated names; people who moved.
    ['maiden-name listing at the old address', married, { name: 'Mary Quillfeather', age: 41, locations: HOME, relatives: ['Ruth Quillfeather'] }, ['match']],
    ['maiden name never given', { ...married, otherNames: [] }, { name: 'Mary Quillfeather', age: 41, locations: HOME }, ['no']],
    ['old address never given', { ...married, pastCities: [] }, { name: 'Mary Jones', age: 41, locations: HOME }, ['possible']],
    ['mother-in-law with the same married name', married, { name: 'Mary Jones', age: 68, locations: ['Austin, TX'] }, ['no']],
    ['half of a hyphenated surname', hyphen, { name: 'Mary Smith', age: 41, locations: HOME }, ['possible']],
    ['the other half, with a middle initial', hyphen, { name: 'Mary A Jones', age: 41, locations: HOME }, ['possible']],
    ['hyphenated name written with a space', hyphen, { name: 'Mary Smith Jones', age: 41, locations: HOME }, ['match']],
    ['last name first', hyphen, { name: 'SMITH-JONES, MARY', age: 41, locations: HOME }, ['match']],
    // Nicknames.
    ['Bill for William, not listed by the customer', bill, { name: 'Bill Quillfeather', age: 66, locations: HOME }, ['possible']],
    ['Bill for William, listed by the customer', { ...bill, otherNames: ['Bill Quillfeather'] }, { name: 'Bill Quillfeather', age: 66, locations: HOME }, ['match']],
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
