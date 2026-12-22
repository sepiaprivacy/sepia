import { describe, expect, it } from 'vitest'
import { birthValues, disclosureLine, groupDisclosure, missingBirthDetail, PERSONAL_FIELD_IDS, personalFields, validBirthDate, type FieldSite } from '../src/index.ts'

const SITES: FieldSite[] = [
  { name: 'MyLife', formRequires: ['birthYear'], searchInputs: [] },
  { name: 'CheckPeople', formRequires: ['birthDate'], searchInputs: ['name', 'city', 'state'] },
  { name: 'Spokeo', searchInputs: ['name', 'city', 'state'] },
]

describe('personal field registry', () => {
  it('covers every field, each with a reason, a storage note and what happens without it', () => {
    const f = personalFields(SITES)
    expect(Object.keys(f).sort()).toEqual([...PERSONAL_FIELD_IDS].sort())
    for (const id of PERSONAL_FIELD_IDS) {
      expect(f[id].id).toBe(id)
      expect(f[id].label.length).toBeGreaterThan(2)
      expect(f[id].why).toMatch(/\.$/)
      expect(f[id].withoutIt.length).toBeGreaterThan(5)
      expect(f[id].storage).toMatch(/Encrypted/)
      expect(f[id].storage).toMatch(/with your account/)
    }
  })

  it('says who receives name and email, and that matching-only details go nowhere', () => {
    const f = personalFields(SITES)
    expect(disclosureLine(f.legalName).sentTo).toBe('Sent to every data broker we write to; people-search sites, to find your listing and remove it')
    expect(f.emails.sentTo).toEqual(['Every data broker we write to (confirmed addresses only)'])
    for (const id of ['relatives', 'phones'] as const) {
      expect(f[id].sentTo).toEqual([])
      expect(f[id].usedFor).toEqual(['matching'])
      expect(disclosureLine(f[id]).sentTo).toBe('Never sent anywhere')
    }
    // Other names and past cities are searched for (apps/api people-search), so the sites' search boxes receive them.
    for (const id of ['otherNames', 'pastCities'] as const) {
      expect(f[id].usedFor).toEqual(['search', 'matching'])
      expect(f[id].sentTo).toEqual(['People-search sites, typed into their search to find your listings'])
      expect(f[id].storage).not.toMatch(/Never sent/)
    }
  })

  it('computes who gets a birth year or date from the catalog, not from the copy', () => {
    const f = personalFields(SITES)
    expect(f.birthYear.sites).toEqual(['MyLife'])
    expect(f.birthYear.sentTo).toEqual(['MyLife, whose opt-out requires it'])
    expect(f.birthYear.usedFor).toEqual(['matching', 'opt_out_forms'])
    expect(f.birthDate.sites).toEqual(['CheckPeople'])
    expect(disclosureLine(f.birthDate)).toEqual({ usedFor: 'Used for opt-out forms', sentTo: 'Sent to CheckPeople, whose opt-out requires it' })

    const none = personalFields([{ name: 'Spokeo' }])
    expect(none.birthYear.sentTo).toEqual([])
    expect(none.birthYear.usedFor).toEqual(['matching'])
    expect(none.birthDate.usedFor).toEqual([])
    expect(disclosureLine(none.birthDate).usedFor).toBe('Not used today')

    const age = personalFields([{ name: 'AgeSite', searchInputs: ['name', 'age'] }])
    expect(age.birthYear.usedFor).toContain('search')
    expect(age.birthYear.sentTo).toEqual(['AgeSite, as an age in the search'])
  })

  it('groups fields under one line', () => {
    const f = personalFields(SITES)
    const g = groupDisclosure([f.place, f.jurisdiction])
    expect(g.label).toBe('City and state and where you live')
    expect(g.usedFor).toEqual(['letters', 'search', 'matching', 'opt_out_forms'])
    expect(g.required).toBe(true)
  })
})

describe('birth details on opt-out forms', () => {
  const mylife = { formRequires: ['birthYear'] as const }
  const checkpeople = { formRequires: ['birthDate'] as const }
  const spokeo = {}

  it('sends nothing to a site that requires nothing', () => {
    expect(birthValues(spokeo, { birthYear: 1988, birthDate: '1988-03-14' })).toEqual({})
    expect(missingBirthDetail(spokeo, {})).toBeNull()
  })

  it('sends only the year when the year suffices, even if the full date is known', () => {
    expect(birthValues(mylife, { birthYear: 1988, birthDate: '1988-03-14' })).toEqual({ birthYear: '1988' })
    expect(birthValues(mylife, { birthDate: '1988-03-14' })).toEqual({ birthYear: '1988' })
    expect(birthValues(mylife, { birthYear: 1990 })).toEqual({ birthYear: '1990' })
  })

  it('sends the full date only to a site that requires it', () => {
    expect(birthValues(checkpeople, { birthDate: '1988-03-14' })).toEqual({ dateOfBirth: '03/14/1988', dateOfBirthIso: '1988-03-14', birthYear: '1988', birthMonth: '03', birthDay: '14' })
    expect(birthValues(checkpeople, { birthYear: 1988 })).toEqual({})
  })

  it('names what is missing, and only if the person has not given it', () => {
    expect(missingBirthDetail(mylife, {})).toBe('birthYear')
    expect(missingBirthDetail(mylife, { birthYear: 1988 })).toBeNull()
    expect(missingBirthDetail(mylife, { birthDate: '1988-03-14' })).toBeNull()
    expect(missingBirthDetail(checkpeople, { birthYear: 1988 })).toBe('birthDate')
    expect(missingBirthDetail(checkpeople, { birthDate: '1988-03-14' })).toBeNull()
  })

  it('validates a date of birth', () => {
    const now = Date.UTC(2026, 11, 21)
    expect(validBirthDate('1988-03-14', now)).toBe(true)
    expect(validBirthDate('1988-02-30', now)).toBe(false)
    expect(validBirthDate('03/14/1988', now)).toBe(false)
    expect(validBirthDate('2030-01-01', now)).toBe(false)
    expect(validBirthDate('1850-01-01', now)).toBe(false)
  })
})
