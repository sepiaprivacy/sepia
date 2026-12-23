// What the screens say, apart from how they draw it: the numbers next to each other agree, a child's card never says
// "me", a guess ends when the person has answered, and nobody in the US is left without their state.

import { describe, expect, it, vi } from 'vitest'
import { LISTING_ANSWERS, type PeopleSearchReport, type RequestRow } from '@sepia/contracts'
import { LAWS } from '@sepia/core'
import { stateCode } from '../../../packages/broker-data/src/people-search.ts'
import { isSafePath, worthReturningTo } from '../src/auth/memory'
import { brandName, dueDate } from '../src/lib/format'
import { byInterest, hasDetails, householdLine, listingBadge, needsYouNote, optionLabel, peopleSearchLine, requestsLine, shortPhones, siteGone, splitLinks } from '../src/lib/words'
import { mayKeepProfile } from '../src/profile/keep'
import { placeFor, placeOf, placesFor } from '../src/onboarding/places'

const row = (ref: string, group: RequestRow['group'], over: Partial<RequestRow> = {}): RequestRow => ({ ref, brokerId: ref, broker: ref, site: '', state: 'sent', label: '', group, channel: 'email', sentAt: group === 'queued' ? null : 1, dueAt: null, overdue: false, ...over })

vi.mock('../src/lib/storage', () => ({ kv: {} }))

describe('"Needs you" on the dashboard', () => {
  it('says why the number of cards and the companies in the bar differ', () => {
    const cards = [{ ref: 'a' }, { ref: 'b' }, { ref: 'c' }, { ref: null }]
    expect(needsYouNote(cards)).toBe('questions below: 3 about a company, 1 about something else')
    expect(needsYouNote(cards.slice(0, 2))).toBe('one company each, questions below')
    expect(needsYouNote([{ ref: null }])).toBe('see the question below')
    expect(needsYouNote([{ ref: null }, { ref: null }])).toBe('see the questions below')
    expect(needsYouNote([{ ref: 'a' }])).toBe('one company, question below')
    expect(needsYouNote([])).toBe('nothing right now')
  })
  it('two cards about one company are two cards about one company', () => {
    expect(needsYouNote([{ ref: 'a' }, { ref: 'a' }])).toBe('questions below, about 1 company')
    expect(needsYouNote([{ ref: 'a' }, { ref: 'a' }, { ref: 'b' }])).toBe('questions below, about 2 companies')
    expect(needsYouNote([{ ref: 'a' }, { ref: 'a' }, { ref: null }])).toBe('questions below: 2 about a company, 1 about something else')
  })
})

describe('requests', () => {
  it('shows what was sent before hundreds that only wait their turn', () => {
    const rows = [row('q1', 'queued'), row('w1', 'waiting'), row('q2', 'queued'), row('n1', 'needs_you'), row('late', 'waiting', { overdue: true }), row('s1', 'stuck')]
    expect(byInterest(rows).map((r) => r.ref)).toEqual(['late', 'n1', 's1', 'w1', 'q1', 'q2'])
  })
  it('does not call a queued request a letter', () => {
    expect(requestsLine([row('a', 'waiting'), row('b', 'queued')])).toBe('2 companies, 1 written to so far')
    expect(requestsLine([row('b', 'queued')])).toBe('1 company, none written to yet')
  })
  it('names the same day a letter names as the deadline, wherever the person is', () => {
    // 2027-02-06 04:41 UTC: still the evening of the 5th in the US, and the letter says "by 2027-02-06".
    expect(dueDate(Date.UTC(2027, 1, 6, 4, 41))).toBe('Feb 6')
  })
  it('uses the name people know a company by', () => {
    expect(brandName('BeenVerified, LLC and its subsidiaries and affiliates')).toBe('BeenVerified')
  })
})

describe('listings', () => {
  it('stops guessing once the person has said it is them', () => {
    expect(listingBadge({ status: 'found', verdict: 'possible' }, null)).toMatchObject({ label: 'Maybe you', guess: true })
    expect(listingBadge({ status: 'found', verdict: 'match' }, 'Maya')).toMatchObject({ label: 'Likely Maya', guess: true })
    expect(listingBadge({ status: 'awaiting_email', verdict: 'possible' }, null)).toMatchObject({ label: 'Yours', guess: false })
    expect(listingBadge({ status: 'removed', verdict: 'match' }, null)).toMatchObject({ label: 'Gone', guess: false })
  })
  it("asks a parent about the child, and sends the answer the API knows", () => {
    expect(optionLabel(LISTING_ANSWERS.yes, 'Maya')).toBe("Yes, that's Maya")
    expect(optionLabel(LISTING_ANSWERS.no, 'Maya')).toBe('Not Maya')
    expect(optionLabel(LISTING_ANSWERS.yes, null)).toBe(LISTING_ANSWERS.yes)
    expect(optionLabel('Skip this broker', 'Maya')).toBe('Skip this broker')
  })
  it('a site is gone when every listing on it is', () => {
    const l = (status: string) => ({ status }) as never
    expect(siteGone({ listings: [l('removed'), l('removed')] })).toBe(true)
    expect(siteGone({ listings: [l('removed'), l('found')] })).toBe(false)
    expect(siteGone({ listings: [] })).toBe(false)
  })
  it('the dashboard line never says "found on 0 sites", and tells what is gone', () => {
    const now = 1_000_000_000
    const report = (totals: Partial<PeopleSearchReport['totals']>) => ({ mode: 'approve', nextScanAt: null, sites: [], scan: { id: 's', status: 'done', trigger: 'audit', startedAt: now, finishedAt: now, sitesSearched: 7, sitesTotal: 7 }, totals: { sites: 7, found: 0, possible: 0, notFound: 0, optedOut: 0, ...totals } }) as unknown as PeopleSearchReport
    expect(peopleSearchLine(report({ possible: 4 }), null, now)).toBe('Maybe on 4 sites. Last scan just now.')
    expect(peopleSearchLine(report({ found: 1, possible: 2, removed: 1 }), null, now)).toBe('Found on 1 site, maybe on 2 more. 1 listing is gone. Last scan just now.')
    expect(peopleSearchLine(report({ notFound: 6, removed: 1 }), 'Maya', now)).toBe('No clear listing on the 6 sites we could read. 1 listing is gone. That does not prove Maya is not listed.')
  })
})

describe('family', () => {
  it('counts only people who are set up as protected', () => {
    const m = (status: 'active' | 'invited', onboardingStep: string | null) => ({ status, onboardingStep }) as never
    expect(householdLine([m('active', 'done'), m('active', 'done'), m('active', 'authorize'), m('invited', null)])).toBe('2 protected · 1 setting up · 1 invite pending')
    // What a plain member gets: their own step, and nothing about how far the others are.
    expect(householdLine([m('active', 'done'), m('active', null), m('active', null), m('invited', null)])).toBe('3 members · 1 invite pending')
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
