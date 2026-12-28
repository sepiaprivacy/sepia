import { describe, expect, it } from 'vitest'
import { AI_RECIPIENT, birthValues, disclosureLine, formValues, groupDisclosure, missingBirthDetail, newRequest, PERSONAL_FIELD_IDS, personalFields, validBirthDate, withSearchEngines, type FieldSite, type PersonalFieldId, type Profile } from '../src/index.ts'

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
      // Where someone lives is stored as a country and a law id, readable: the disclosure must not call it encrypted.
      if (id === 'jurisdiction') expect(f[id].storage).toMatch(/not encrypted/)
      else expect(f[id].storage).toMatch(/Encrypted/)
      expect(f[id].storage).toMatch(/with your account/)
    }
  })

  it('says who receives name and email, and that matching-only details go to no broker or site', () => {
    const f = personalFields(SITES)
    expect(disclosureLine(f.legalName).sentTo).toBe(`Sent to every data broker we write to; people-search sites, to find your listing and remove it; ${AI_RECIPIENT}`)
    expect(f.emails.sentTo).toEqual(['Every data broker we write to (only the addresses confirmed for letters)', AI_RECIPIENT])
    for (const id of ['relatives', 'phones'] as const) {
      expect(f[id].sentTo).toEqual([])
      expect(f[id].usedFor).toEqual(['matching'])
      expect(disclosureLine(f[id]).sentTo).toBe('Not sent to a data broker or a people-search site')
    }
    // Other names and past cities are searched for (apps/api people-search), so the sites' search boxes receive them.
    for (const id of ['otherNames', 'pastCities'] as const) {
      expect(f[id].usedFor).toEqual(['search', 'matching'])
      expect(f[id].sentTo).toEqual(['People-search sites, typed into their search to find your listings'])
      expect(f[id].storage).not.toMatch(/Never sent/)
    }
  })

  it('names the search engines where they can be asked, on what a web search may be made of and nothing else', () => {
    const f = personalFields(SITES)
    const on = (id: PersonalFieldId) => withSearchEngines(f[id], ['Google', 'Startpage'])
    expect(disclosureLine(on('relatives'))).toEqual({ usedFor: 'Used for recognizing your listings and web searches you allow', sentTo: 'Sent to Google and Startpage, only if you say yes to searching there' })
    expect(on('birthYear').sentTo.at(-1)).toBe('Google and Startpage, as an age, only if you say yes to searching there')
    for (const id of PERSONAL_FIELD_IDS) {
      expect(withSearchEngines(f[id], [])).toEqual(f[id])
      expect(on(id).sentTo.join(' ').includes('Google'), id).toBe(['legalName', 'place', 'otherNames', 'pastCities', 'relatives', 'birthYear'].includes(id))
    }
  })

  it('never says a detail is sent nowhere at all, or that brokers do not see the emails in letters', () => {
    // A match can put a past city or a relative's name on an "Is this you?" card in the dashboard. Notifications
    // and emails about a card carry fixed words only (apps/api/src/push.ts, notices.ts).
    const f = personalFields(SITES)
    const all = PERSONAL_FIELD_IDS.map((id) => [f[id].why, f[id].withoutIt, f[id].storage, disclosureLine(f[id]).sentTo].join(' ')).join(' ')
    expect(all).not.toMatch(/never sent anywhere/i)
    expect(all).not.toMatch(/only (that|those) sites? gets? it[;.]/i)
    expect(f.emails.why).toMatch(/brokers see these addresses/)
    for (const id of ['pastCities', 'relatives', 'phones', 'otherNames'] as const) expect(f[id].storage).toMatch(/card in your dashboard says what matched.*notification or an email about the card never shows it/)
  })

  it('names the AI providers on every field whose value is put in a model prompt', () => {
    // The values a broker's web form may be filled with go to the model word for word (services/browser prompt).
    // Each key belongs to a disclosed field; a new key here without an owner fails this test.
    const owner: Record<string, PersonalFieldId | null> = {
      fullName: 'legalName', firstName: 'legalName', lastName: 'legalName', otherEmails: 'emails', city: 'place', region: 'place', country: 'jurisdiction',
      email: null, // the Sepia mailbox, not something the person gave
      requestText: 'jurisdiction', // names the law for where they live
      submitterRole: null, // who submits (the person, their guardian or their agent): a fixed phrase, nothing they typed
      reference: null, // the request's random reference, so a reply can be matched to it
      requestSubject: null, // a fixed subject with that reference
    }
    const profile: Profile = { legalName: 'Jordan Kim', replyTo: 'jordan.k7x2@mail.example', knownEmails: ['jordan@example.com'], city: 'Oakland', region: 'CA', country: 'US', jurisdiction: 'us-ca' }
    const f = personalFields(SITES)
    for (const key of Object.keys(formValues(profile, newRequest('req-1a2b3c4d', 'northwind', 'us-ca')))) {
      expect(owner, `formValues.${key} has no disclosed field`).toHaveProperty(key)
      const id = owner[key]
      if (id) expect(f[id].sentTo, `${id} goes into a form prompt`).toContain(AI_RECIPIENT)
    }
    // Birth details reach a model only through the form of a site that requires them (birthValues), or an age search.
    expect(f.birthYear.sentTo.join(' ')).toMatch(/AI model provider/)
    expect(f.birthDate.sentTo.join(' ')).toMatch(/AI model provider/)
    expect(personalFields([{ name: 'Spokeo' }]).birthYear.sentTo).toEqual([])
  })

  it('computes who gets a birth year or date from the catalog, not from the copy', () => {
    const f = personalFields(SITES)
    expect(f.birthYear.sites).toEqual(['MyLife'])
    expect(f.birthYear.sentTo).toEqual(['MyLife, whose opt-out requires it', 'The AI model provider (through OpenRouter) that fills that form or runs that search'])
    expect(f.birthYear.usedFor).toEqual(['matching', 'opt_out_forms'])
    expect(f.birthDate.sites).toEqual(['CheckPeople'])
    expect(disclosureLine(f.birthDate)).toEqual({ usedFor: 'Used for opt-out forms', sentTo: 'Sent to CheckPeople, whose opt-out requires it; the AI model provider (through OpenRouter) that fills that form or runs that search' })

    const none = personalFields([{ name: 'Spokeo' }])
    expect(none.birthYear.sentTo).toEqual([])
    expect(none.birthYear.usedFor).toEqual(['matching'])
    expect(none.birthDate.usedFor).toEqual([])
    expect(disclosureLine(none.birthDate).usedFor).toBe('Not used today')

    const age = personalFields([{ name: 'AgeSite', searchInputs: ['name', 'age'] }])
    expect(age.birthYear.usedFor).toContain('search')
    expect(age.birthYear.sentTo).toEqual(['AgeSite, as an age in the search', 'The AI model provider (through OpenRouter) that fills that form or runs that search'])
  })

  it('groups fields under one line', () => {
    const f = personalFields(SITES)
    // The state goes to the sites that search by place, and on that page the search is a press away (App Review 5.1.2(i)).
    expect(disclosureLine(f.jurisdiction)).toEqual({ usedFor: 'Used for letters to data brokers, searching people-search sites, recognizing your listings and opt-out forms', sentTo: `Sent to every data broker we write to; people-search sites, to find your listing and remove it; ${AI_RECIPIENT}` })
    const g = groupDisclosure([f.place, f.jurisdiction])
    expect(g.label).toBe('City and state and where you live')
    expect(g.usedFor).toEqual(['letters', 'search', 'matching', 'opt_out_forms'])
    expect(g.required).toBe(true)
  })

  it('never calls a whole group encrypted when one of its fields is not', () => {
    const f = personalFields(SITES)
    // The group Settings shows as one line.
    const g = groupDisclosure([f.legalName, f.place, f.jurisdiction]).storage
    expect(g).toBe(
      'Full legal name and city and state: encrypted before it is stored. Where you live: stored as a country and a law, not encrypted. In your data export; deleted from Sepia with your account. Requests already sent cannot be recalled.',
    )
    expect(g).toMatch(/not encrypted/)
    expect(g).toMatch(/cannot be recalled/)
    // Fields that are stored the same way keep the one plain text.
    expect(groupDisclosure([f.legalName, f.place]).storage).toBe(f.legalName.storage)
    // A sentence only one field has is not said of the others.
    expect(groupDisclosure([f.legalName, f.phones]).storage).toMatch(/^Full legal name: requests already sent cannot be recalled\. Phone numbers: never sent to a data broker or a people-search site\. Your agent compares it .* Encrypted before it is stored\./)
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
