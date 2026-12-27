// What the screens say, apart from how they draw it: the numbers next to each other agree, a child's card never says
// "me", a guess ends when the person has answered, and nobody in the US is left without their state.

import { describe, expect, it, vi } from 'vitest'
import { LISTING_ANSWERS, type PeopleSearchReport, type RequestRow } from '@sepia/contracts'
import { disclosureLine, LAWS } from '@sepia/core'
import { peopleSearchSites, stateCode } from '../../../packages/broker-data/src/people-search.ts'
import { isSafePath, signInAt, worthReturningTo } from '../src/auth/memory'
import { addressSize, brandName, dueDate } from '../src/lib/format'
import { AUDIT_ONLY_NOTE, auditConfirmedNote, byInterest, foldListings, hasDetails, householdLine, listingBadge, needsYouNote, optionLabel, peopleSearchLine, requestsLine, shortPhones, siteGone, splitLinks, tooManyMaybes } from '../src/lib/words'
import { disclosureFor } from '../src/privacy/fields'
import { mayKeepProfile } from '../src/profile/keep'
import { placeFor, placeOf, placesFor } from '../src/onboarding/places'
import { AUDIT_STEPS, EMPTY, isFinishing, reconcile, stepsFor } from '../src/onboarding/state'

const row = (ref: string, group: RequestRow['group'], over: Partial<RequestRow> = {}): RequestRow => ({ ref, brokerId: ref, broker: ref, site: '', state: 'sent', label: '', group, channel: 'email', sentAt: group === 'queued' ? null : 1, dueAt: null, overdue: false, ...over })

vi.mock('../src/lib/storage', () => ({ kv: {} }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

describe('the private address in setup', () => {
  it('stands on one line of a phone, whole, at a size that can be read', () => {
    const hosted = 'me0d583b82f.x7af@mail.sepiaprivacy.com' // as long as the real ones
    for (const width of [360, 375, 390, 412]) {
      const size = addressSize(hosted, width, false)
      expect(size * 0.6 * hosted.length, String(width)).toBeLessThanOrEqual(width - 48)
      expect(size, String(width)).toBeGreaterThanOrEqual(13)
    }
    expect(addressSize('box1@mail.localhost', 390, false)).toBe(18)
    expect(addressSize(hosted, 1280, true)).toBe(22)
    // Longer than any we make: it breaks over two lines before it gets too small to read.
    expect(addressSize(`${'x'.repeat(80)}@mail.example.com`, 360, false)).toBe(12)
  })
})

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
    expect(peopleSearchLine(report({ answered: 0, humanCheck: 7 }), null, now)).toBe('No site gave an answer this time. That says nothing about whether you are listed.')
    expect(peopleSearchLine(report({ notFound: 1, answered: 2, couldNotRead: 5 }), null, now)).toMatch(/^No clear listing on the 2 sites we could read\./)
    expect(peopleSearchLine(report({ notFound: 6, removed: 1 }), 'Maya', now)).toBe('No clear listing on the 6 sites we could read. 1 listing is gone. That does not prove Maya is not listed.')
  })
})

describe('the people on a plan', () => {
  it('counts only people who are set up as covered', () => {
    const m = (status: 'active' | 'invited', onboardingStep: string | null) => ({ status, onboardingStep }) as never
    expect(householdLine([m('active', 'done'), m('active', 'done'), m('active', 'authorize'), m('invited', null)])).toBe('2 covered · 1 setting up · 1 invite pending')
    // What a plain member gets: their own step, and nothing about how far the others are.
    expect(householdLine([m('active', 'done'), m('active', null), m('active', null), m('invited', null)])).toBe('3 members · 1 invite pending')
    // A smaller plan than there are people: whoever has no place is not called covered.
    const out = { status: 'active', onboardingStep: 'done', covered: false } as never
    expect(householdLine([m('active', 'done'), m('active', 'done'), out])).toBe('2 covered · 1 without a place')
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

describe('many people with one name', () => {
  const l = (id: string, over: Partial<PeopleSearchReport['sites'][number]['listings'][number]> = {}) => ({ id, status: 'found', verdict: 'possible', ...over }) as PeopleSearchReport['sites'][number]['listings'][number]
  const maybes = (n: number) => Array.from({ length: n }, (_, i) => l(`m${i}`))
  const report = (n: number) => ({ sites: [{ listings: maybes(n) }] }) as unknown as PeopleSearchReport

  it('shows the first few guesses and folds the rest, but never a listing that is theirs or likely', () => {
    const all = [l('mine', { status: 'confirmed' }), l('likely', { verdict: 'match' }), ...maybes(36), l('gone', { status: 'removed' })]
    const { first, more } = foldListings(all)
    expect(first.map((x) => x.id)).toEqual(['mine', 'likely', 'm0', 'm1', 'm2', 'gone'])
    expect(more).toHaveLength(33)
    expect(foldListings(maybes(3)).more).toEqual([])
  })

  it('asks for the details that would narrow it, and only for the ones not given', () => {
    expect(tooManyMaybes(report(5), {}, null)).toBeNull()
    expect(tooManyMaybes(report(66), {}, null)).toBe('66 listings could be you. Many people share this name, and the strongest come first. To narrow it down, add your birth year, which rules out people of another age. You can also add past cities, relatives or phone numbers, which move the listings that fit to the top.')
    expect(tooManyMaybes(report(66), { birthYear: 1961, pastCities: [{ city: 'Evanston' }] }, null)).toMatch(/To narrow it down, add relatives or phone numbers, which move the listings that fit to the top\.$/)
    expect(tooManyMaybes(report(66), { birthYear: 1961, pastCities: [{ city: 'Evanston' }], relatives: ['Mary Smith'], phones: ['3125550142'] }, null)).toMatch(/what is left needs a look from you\.$/)
    expect(tooManyMaybes(report(9), {}, 'Maya')).toContain("9 listings could be Maya. Many people share this name, and the strongest come first. To narrow it down, add Maya's birth year")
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
    expect(auditConfirmedNote({ manualOptOut: false, optOutUrl })).toBe('You said it is you. Nothing is sent now. Sepia asks the site to remove it once you turn on removal and approve. You can also ask the site yourself.')
    // A site that wants a phone call: nothing is promised.
    expect(auditConfirmedNote({ manualOptOut: true, optOutUrl })).toBe('You said it is you. Nothing is sent now. Sepia cannot ask this site for you. You can ask it yourself.')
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
    expect(stepsFor('self').at(-1)).toBe('launch')
  })
  it('resumes where it was, never on a step this install does not have', () => {
    // The API leaves the mailbox step open: there is no mailbox to make.
    for (const step of AUDIT_STEPS) expect(reconcile(at(step), 'mailbox', 'self', true)?.step).toBe(step)
    expect(reconcile(at('letter'), 'mailbox', 'self', true)?.step).toBe('audit')
    expect(reconcile(at('audit'), 'profile', 'self', true)).toBeNull()
    expect(isFinishing(at('audit'), 'self', true)).toBe(false)
  })
})
