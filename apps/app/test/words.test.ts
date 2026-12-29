// What the screens say, apart from how they draw it: the numbers next to each other agree, a child's card never says
// "me", a guess ends when the person has answered, and nobody in the US is left without their state.

import { describe, expect, it, vi } from 'vitest'
import { LISTING_ANSWERS     } from '@sepia/contracts'
import { disclosureLine, LAWS } from '@sepia/core'
import { peopleSearchSites, stateCode } from '../../../packages/broker-data/src/people-search.ts'
import { isSafePath, signInAt, worthReturningTo } from '../src/auth/memory'
import { brandName  } from '../src/lib/format'
import { AUDIT_ONLY_NOTE, auditConfirmedNote, hasDetails, householdLine, optionLabel, shortPhones, splitLinks  } from '../src/lib/words'
import { disclosureFor } from '../src/privacy/fields'
import { mayKeepProfile } from '../src/profile/keep'
import { placeFor, placeOf, placesFor } from '../src/onboarding/places'
import { AUDIT_STEPS, EMPTY, isFinishing, reconcile, stepsFor } from '../src/onboarding/state'


vi.mock('../src/lib/storage', () => ({ kv: {} }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

describe('requests', () => {
  it('uses the name people know a company by', () => {
    expect(brandName('BeenVerified, LLC and its subsidiaries and affiliates')).toBe('BeenVerified')
  })
})

describe('listings', () => {
  it("asks a parent about the child, and sends the answer the API knows", () => {
    expect(optionLabel(LISTING_ANSWERS.yes, 'Maya')).toBe("Yes, that's Maya")
    expect(optionLabel(LISTING_ANSWERS.no, 'Maya')).toBe('Not Maya')
    expect(optionLabel(LISTING_ANSWERS.yes, null)).toBe(LISTING_ANSWERS.yes)
    expect(optionLabel('Skip this broker', 'Maya')).toBe('Stop writing to this company')
  })
})

describe('the people on a plan', () => {
  it('counts only people who are set up as covered', () => {
    const m = (status: 'active' | 'invited', onboardingStep: string | null) => ({ status, onboardingStep }) as never
    expect(householdLine([m('active', 'done'), m('active', 'done'), m('active', 'authorize'), m('invited', null)])).toBe('2 covered, 1 setting up, 1 invited.')
    // What a plain member gets: their own step, and nothing about how far the others are.
    expect(householdLine([m('active', 'done'), m('active', null), m('active', null), m('invited', null)])).toBe('3 people, 1 invited.')
    // A smaller plan than there are people: whoever has no place is not called covered.
    const out = { status: 'active', onboardingStep: 'done', covered: false } as never
    expect(householdLine([m('active', 'done'), m('active', 'done'), out])).toBe('2 covered, 1 without a place.')
  })
})

describe('the optional details', () => {
  it('taking everything out again is a change to save', () => {
    expect(hasDetails({ relatives: ['Dana Testperson'] })).toBe(true)
    expect(hasDetails({ birthYear: 1988 })).toBe(true)
    expect(hasDetails({ relatives: [], phones: [], birthYear: null })).toBe(false)
    expect(hasDetails(undefined)).toBe(false)
  })
  it('points out a number that is too short instead of dropping it', () => {
    expect(shortPhones('(510) 555-0142, 555-01, ')).toEqual(['555-01'])
  })
})

describe('where a person lives', () => {
  it('finds a state that has no privacy law on file, and keeps its code', () => {
    const [ohio] = placesFor('ohio')
    expect(ohio).toMatchObject({ label: 'Ohio', jurisdiction: 'us-other', region: 'OH' })
    expect(placeOf(ohio!.jurisdiction, ohio!.region)).toEqual({ region: 'OH', country: 'US' })
    expect(placeFor('us-other', 'OH')?.label).toBe('Ohio')
    expect(placesFor('tx').map((p) => p.label)).toContain('Texas')
  })
  it('gives every state with a law that law, and every place its own key', () => {
    const all = placesFor('')
    expect(new Set(all.map((p) => p.key)).size).toBe(all.length)
    for (const l of Object.values(LAWS)) expect(all.some((p) => p.jurisdiction === l.id), l.id).toBe(true)
    // The same codes the search URLs and the letters use.
    for (const p of all) if (p.region) expect(stateCode(p.label)).toBe(p.region)
    expect(all.filter((p) => p.region)).toHaveLength(51)
    expect(placeOf('us-ca', null)).toEqual({ region: 'CA', country: 'US' })
    expect(placeOf('uk')).toEqual({ country: 'United Kingdom' })
  })
  it('a profile saved before states were asked for is still a place', () => {
    expect(placeFor('us-other', null)).toMatchObject({ label: 'Elsewhere in the US', region: null })
  })
})

describe('web addresses in a text', () => {
  it('leaves the full stop of the sentence out of the address', () => {
    expect(splitLinks('File it at https://cppa.ca.gov/webapplications/complaint. Then tell us.')).toEqual(['File it at ', 'https://cppa.ca.gov/webapplications/complaint', '. Then tell us.'])
    expect(splitLinks('https://a.example/x?y=1, or (https://b.example/)')).toEqual(['', 'https://a.example/x?y=1', ', or (', 'https://b.example/', ')'])
    expect(splitLinks('No address here.')).toEqual(['No address here.'])
  })
})

describe('after signing in', () => {
  it('nobody is sent back to "your account is deleted"', () => {
    expect(worthReturningTo('/goodbye')).toBe(false)
    expect(worthReturningTo('/home')).toBe(false)
    expect(worthReturningTo('/request/req-1')).toBe(true)
    // A button in an email, opened where nobody has signed in before: sign in, not "create your account", and on to that page.
    expect(signInAt('/progress', false)).toEqual({ pathname: '/sign-in', next: '/progress' })
    expect(signInAt('/', false)).toEqual({ pathname: '/register', next: null })
    expect(signInAt('/', true)).toEqual({ pathname: '/sign-in', next: null })
    expect(signInAt('/home', false)).toEqual({ pathname: '/sign-in', next: null }) // "3 things need you" leads there
    expect(signInAt('//example.com', false)).toEqual({ pathname: '/register', next: null })
    expect(isSafePath('/request/req-1')).toBe(true)
  })
})

describe('the profile that is open', () => {
  const household = { members: [{ profileId: 'me', canManage: true, isMe: true }, { profileId: 'prf_maya', canManage: true, isMe: false }, { profileId: 'sam', canManage: false, isMe: false }] } as never
  const keep = (over: object) => mayKeepProfile({ activeId: 'prf_maya', session: 'signedIn', families: true, household, ...over })
  it("a reload does not put a parent back on their own profile while the session loads", () => {
    // ProfileProvider has no household to show before the session is known.
    expect(keep({ session: 'loading', household: null })).toBe(true)
    expect(keep({ household: undefined })).toBe(true)
    expect(keep({})).toBe(true)
  })
  it('one that is not yours to open is closed', () => {
    expect(keep({ activeId: 'sam' })).toBe(false)
    expect(keep({ household: null })).toBe(false)
    expect(keep({ session: 'signedOut' })).toBe(false)
  })
})

describe('what an audit-only install says it does with a detail', () => {
  it('names no letter, form or AI model, and calls a site a receiver only where the search types it in', () => {
    const ids = ['legalName', 'place', 'jurisdiction', 'birthYear', 'pastCities', 'relatives', 'otherNames', 'phones'] as const
    for (const id of ids) {
      const d = disclosureFor(id, true)
      const { usedFor, sentTo } = disclosureLine(d)
      expect(`${usedFor} ${sentTo} ${d.why} ${d.withoutIt}`, id).not.toMatch(/letter|opt-out|form|OpenRouter|AI model|every data broker|delete/i)
    }
    // The sites the audit reads are never given an age, so the birth year stays on this computer.
    const read = peopleSearchSites.filter((s) => s.plainSearch)
    expect(read.length).toBeGreaterThan(0)
    expect(read.some((s) => s.searchInputs.includes('age'))).toBe(false)
    expect([disclosureFor('birthYear', true).sentTo, disclosureFor('relatives', true).sentTo, disclosureFor('phones', true).sentTo]).toEqual([[], [], []])
    // The full install still says everything.
    expect(disclosureLine(disclosureFor('legalName')).usedFor).toMatch(/letters/)
  })
})

describe('what an audit-only install says about removal', () => {
  it('a confirmed listing: nothing now, and what turning removal on will do', () => {
    const optOutUrl = 'https://example.com/optout'
    expect(auditConfirmedNote({ manualOptOut: false, optOutUrl })).toBe('Nothing is sent now. Sepia asks the site to remove it once you turn on removal and approve. You can also ask the site yourself.')
    // A site that wants a phone call: nothing is promised.
    expect(auditConfirmedNote({ manualOptOut: true, optOutUrl })).toBe('Nothing is sent now. Sepia cannot ask this site for you. You can ask it yourself.')
    expect(auditConfirmedNote({ manualOptOut: false, optOutUrl: null })).not.toContain('yourself')
  })
  it('names the start that keeps the own browser, and that opt-outs follow the approval', () => {
    expect(AUDIT_ONLY_NOTE).toContain('scripts/dev.sh --self --own-browser')
    expect(AUDIT_ONLY_NOTE).toContain('get their opt-out once you approve')
  })
})

describe('setting up an audit-only install', () => {
  const at = (step: (typeof EMPTY)['step']) => ({ ...EMPTY, step })
  it('asks for the name, the place and the optional details, and ends at the results', () => {
    expect(stepsFor('self', true)).toEqual(['welcome', 'name', 'jurisdiction', 'details', 'audit'])
    expect(stepsFor('self').at(-1)).toBe('notifications')
  })
  it('resumes where it was, never on a step this install does not have', () => {
    // The API leaves the mailbox step open: there is no mailbox to make.
    for (const step of AUDIT_STEPS) expect(reconcile(at(step), 'mailbox', 'self', true)?.step).toBe(step)
    expect(reconcile(at('letter'), 'mailbox', 'self', true)?.step).toBe('audit')
    expect(reconcile(at('audit'), 'profile', 'self', true)).toBeNull()
    expect(isFinishing(at('audit'), 'self', true)).toBe(false)
  })
})
