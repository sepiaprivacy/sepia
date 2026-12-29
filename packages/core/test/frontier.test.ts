import { describe, expect, it } from 'vitest'
import {
  companiesListing, directionKey, frontier, matchListing, nextDirections, plannedSearches, recheckDueAt,
  type FrontierCase, type FrontierListing, type FrontierSearch, type FrontierSite, type MissingFact,
} from '../src/index.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 21)
const site = (id: string, o: Partial<FrontierSite> = {}): FrontierSite => ({ id, owner: null, searchable: true, takesPlace: true, needsModel: false, answerRate: null, removal: 'form', letter: 'none', ...o })
const AGE: MissingFact = { kind: 'age', from: 'page' }
const FACT: MissingFact = { kind: 'telling_fact', from: 'page' }
const ANSWER: MissingFact = { kind: 'answer', from: 'person' }
const listing = (id: string, siteId: string, o: Partial<FrontierListing> = {}): FrontierListing => ({
  id, siteId, verdict: 'possible', missing: [AGE], agrees: ['name', 'current_city'], score: 4, pageRead: false, openFailures: 0, lastOpenAt: null, question: 'none', removal: 'none',
  submittedAt: null, retryAt: null, removalFailures: 0, removalTurnedAway: false, confirmLink: false, recheckedAt: null, rechecks: 0, lastRecheck: null, ...o,
})
const search = (siteId: string, end: FrontierSearch['end'], daysAgo: number, nameId = 'N1', cityId: string | null = 'C1'): FrontierSearch => ({ siteId, nameId, cityId, end, at: NOW - daysAgo * DAY })
const theCase = (o: Partial<FrontierCase> = {}): FrontierCase => ({
  now: NOW,
  consent: { search: true, remove: true },
  names: [{ id: 'N1', kind: 'legal', standing: 'given' }],
  cities: [{ id: 'C1', kind: 'current', standing: 'given' }],
  sites: [site('a')],
  searches: [],
  listings: [],
  ...o,
})
const lines = (f: ReturnType<typeof frontier>) => f.open.map((d) => `${d.kind} ${d.listingId ?? [d.siteId, d.nameId, d.cityId].filter(Boolean).join('/')}: ${d.reason}`)
const why = (f: ReturnType<typeof frontier>, kind: string) => f.closed.filter((d) => d.kind === kind).map((d) => d.why)
/** A site that needs no more searching, so that a test sees only its listings. */
const searched = (id: string) => search(id, 'answered', 1)

describe('which searches are open', () => {
  it('sites never searched rank by how often they answer; an unmeasured one stands in the middle', () => {
    const f = frontier(theCase({ sites: [site('rare', { answerRate: 0.1 }), site('new'), site('good', { answerRate: 0.9 })] }))
    expect(f.open.map((d) => d.siteId)).toEqual(['good', 'new', 'rare'])
    expect(f.open.every((d) => d.reason === 'never_searched' && d.visitsSite)).toBe(true)
  })

  it('every site gets its first search before any gets a second, and one thing changes at a time', () => {
    const c = theCase({
      sites: [site('a', { answerRate: 0.9 }), site('b', { answerRate: 0.1 })],
      names: [{ id: 'N1', kind: 'legal', standing: 'given' }, { id: 'N2', kind: 'other', standing: 'given' }],
      cities: [{ id: 'C1', kind: 'current', standing: 'given' }, { id: 'C2', kind: 'past', standing: 'given' }],
    })
    expect(lines(frontier(c)).slice(0, 4)).toEqual(['search_site a/N1/C1: never_searched', 'search_site b/N1/C1: never_searched', 'search_site a/N1/C2: past_city', 'search_site a/N2/C1: other_name'])
    expect(plannedSearches(c, true).map((p) => `${p.nameId}/${p.cityId}`)).toEqual(['N1/C1', 'N1/C2', 'N2/C1', 'N2/C2'])
    expect(plannedSearches(c, false).map((p) => `${p.nameId}/${p.cityId}`)).toEqual(['N1/null', 'N2/null'])
  })

  it('a fact found on a listing starts a search, two found facts never make one, and a rejected one starts none', () => {
    const c = theCase({
      names: [{ id: 'N1', kind: 'legal', standing: 'given' }, { id: 'N2', kind: 'other', standing: 'lead' }, { id: 'N3', kind: 'other', standing: 'rejected' }],
      cities: [{ id: 'C1', kind: 'current', standing: 'given' }, { id: 'C2', kind: 'past', standing: 'lead' }],
    })
    const p = plannedSearches(c, true)
    expect(p.map((x) => `${x.nameId}/${x.cityId} ${x.reason}`)).toEqual(['N1/C1 never_searched', 'N1/C2 found_fact', 'N2/C1 found_fact'])
  })

  it('no more searches on one site than the limit, counting those made this round', () => {
    const cities = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'].map((id, i) => ({ id, kind: i ? ('past' as const) : ('current' as const), standing: 'given' as const }))
    const f = frontier(theCase({ cities, searches: [search('a', 'answered', 2)] }))
    expect(f.open.map((d) => d.cityId)).toEqual(['C2', 'C3', 'C4'])
    expect(why(f, 'search_site')).toEqual(['already_searched', 'site_limit', 'site_limit'])
  })

  it('an answered search is not repeated until its round is over, and sooner where something was removed', () => {
    const c = theCase({ searches: [search('a', 'answered', 40)] })
    expect(frontier(c).open).toEqual([])
    expect(frontier(c).nextAt).toBe(NOW + 50 * DAY)
    expect(lines(frontier({ ...c, listings: [listing('L1', 'a', { question: 'yes', removal: 'gone' })] }))).toEqual(['search_site a/N1/C1: search_again'])
  })

  it('a search that could not be read rests, is tried again twice, and our own outage does not count', () => {
    expect(why(frontier(theCase({ searches: [search('a', 'failed', 0.5)] })), 'search_site')).toEqual(['resting'])
    expect(lines(frontier(theCase({ searches: [search('a', 'failed', 2)] })))).toEqual(['search_site a/N1/C1: retry_search'])
    expect(why(frontier(theCase({ searches: [6, 4, 2].map((d) => search('a', 'failed', d)) })), 'search_site')).toEqual(['retries_used'])
    expect(lines(frontier(theCase({ searches: [6, 4, 2, 0].map((d) => search('a', 'ours', d)) })))).toEqual(['search_site a/N1/C1: never_searched'])
  })

  it('a site that refuses or asks for a human check is left alone and handed to the person, for every name', () => {
    for (const end of ['refused', 'human_check'] as const) {
      const c = theCase({ searches: [search('a', end, 1)], names: [{ id: 'N1', kind: 'legal', standing: 'given' }, { id: 'N2', kind: 'other', standing: 'given' }] })
      const f = frontier(c)
      expect(lines(f)).toEqual(['hand_over_search a/N1/C1: site_turned_us_away'])
      expect(f.open[0]!.visitsSite).toBe(false)
      expect(f.closed[0]).toMatchObject({ kind: 'search_site', why: 'turned_away', until: NOW + 29 * DAY })
      expect(frontier({ ...c, handedOver: new Set(['a']) }).open).toEqual([])
      expect(lines(frontier({ ...c, now: NOW + 30 * DAY }))[0]).toBe('search_site a/N2/C1: other_name')
    }
  })

  it('a site that wants something first is closed too, and nobody is sent there to give it', () => {
    const f = frontier(theCase({ searches: [search('a', 'wants_first', 1)], names: [{ id: 'N1', kind: 'legal', standing: 'given' }, { id: 'N2', kind: 'other', standing: 'given' }] }))
    expect(f.open).toEqual([])
    expect(f.closed.map((d) => [d.kind, d.why])).toEqual([['search_site', 'wants_first']])
  })
})

describe('which listings are open', () => {
  it('a page is read while it could change the verdict, the nearest to an answer first', () => {
    const f = frontier(theCase({ searches: [searched('a')], listings: [listing('far', 'a', { missing: [AGE, FACT], score: 9 }), listing('near', 'a', { score: 4 }), listing('settled', 'a', { verdict: 'no', missing: [] })] }))
    expect(lines(f)).toEqual(['open_listing near: page_may_settle_it', 'open_listing far: page_may_settle_it'])
  })

  it('a listing whose page was passed over is asked about, not left lying', () => {
    const c = theCase({ sites: [site('a')], searches: [search('a', 'answered', 0.1)], listings: [listing('L1', 'a', { verdict: 'possible', missing: [{ kind: 'age', from: 'page' }] })] })
    const [open] = frontier(c).open
    expect(open).toMatchObject({ kind: 'open_listing' })
    expect(lines(frontier({ ...c, taken: new Set([open!.key]) }))).toEqual([])
    expect(lines(frontier({ ...c, taken: new Set([open!.key]), dropped: new Set([open!.key]) }))).toEqual(['ask_person L1: only_person_can_say'])
  })

  it('the person is asked when no page can settle it, and about every sure match before anything is sent', () => {
    const f = frontier(theCase({
      searches: [searched('a'), search('shut', 'human_check', 1)],
      sites: [site('a'), site('shut')],
      handedOver: new Set(['shut']),
      listings: [listing('conflict', 'a', { missing: [ANSWER], score: 6 }), listing('read', 'a', { pageRead: true, score: 5 }), listing('sure', 'a', { verdict: 'match', missing: [] }), listing('closed', 'shut', { score: 3 }), listing('waiting', 'a', { question: 'open', missing: [ANSWER] }), listing('no', 'a', { question: 'no' })],
    }))
    expect(lines(f)).toEqual(['ask_person sure: confirm_match', 'ask_person conflict: only_person_can_say', 'ask_person read: page_did_not_settle_it', 'ask_person closed: page_cannot_be_read'])
    expect(why(f, 'ask_person')).toEqual(['question_open'])
  })

  it('a page is read before the question, for the names and places on it, while it can be read', () => {
    const c = theCase({ readFirst: true, searches: [searched('a')], listings: [listing('L1', 'a', { missing: [ANSWER] })] })
    const [open] = frontier(c).open
    expect(lines(frontier(c))).toEqual(['open_listing L1: page_may_show_more'])
    expect(lines(frontier({ ...c, taken: new Set([open!.key]) }))).toEqual([])
    expect(lines(frontier({ ...c, taken: new Set([open!.key]), dropped: new Set([open!.key]) }))).toEqual(['ask_person L1: only_person_can_say'])
    for (const o of [{ pageRead: true }, { openFailures: 3, lastOpenAt: NOW }, { awayUntil: NOW + DAY }]) expect(lines(frontier({ ...c, listings: [{ ...c.listings[0]!, ...o }] }))).toEqual(['ask_person L1: only_person_can_say'])
    expect(lines(frontier({ ...c, searches: [search('a', 'refused', 1)] }))[0]).toBe('ask_person L1: only_person_can_say')
    // Never more visits for this than there are questions.
    expect(frontier({ ...c, listings: [1, 2, 3].map((n) => listing(`L${n}`, 'a', { missing: [ANSWER], score: n })) }, { openQuestions: 2 }).open.map((d) => d.listingId)).toEqual(['L3', 'L2'])
  })

  it('only a few questions wait at once', () => {
    const f = frontier(theCase({ searches: [searched('a')], listings: [listing('open', 'a', { question: 'open', missing: [ANSWER] }), ...[1, 2, 3].map((n) => listing(`L${n}`, 'a', { missing: [ANSWER], score: n }))] }), { openQuestions: 3 })
    expect(f.open.map((d) => d.listingId)).toEqual(['L3', 'L2'])
    expect(f.closed.find((d) => d.why === 'question_limit')?.listingId).toBe('L1')
  })

  it('the matcher and the frontier fit together', () => {
    const profile = { legalName: 'John Smith', birthYear: 1988, city: 'Oakland', region: 'CA', pastCities: [{ city: 'Portland', region: 'OR' }], phones: ['510-555-0142'] }
    const of = (c: { age: number | null; locations: string[] }) => {
      const j = matchListing(profile, { name: 'John Smith', relatives: [], ...c }, { now: NOW })
      return lines(frontier(theCase({ searches: [searched('a')], listings: [listing('L1', 'a', { verdict: j.verdict, missing: j.missing, score: j.score })] })))
    }
    expect(of({ age: null, locations: ['Oakland, CA'] })).toEqual(['open_listing L1: page_may_settle_it'])
    expect(of({ age: 40, locations: ['Oakland, CA'] })).toEqual(['ask_person L1: only_person_can_say'])
    expect(of({ age: 71, locations: ['Oakland, CA'] })).toEqual([])
  })
})

describe('removal in the same list', () => {
  const mine = (o: Partial<FrontierListing> = {}) => listing('L1', 'a', { verdict: 'match', missing: [], question: 'yes', ...o })
  const run = (o: Partial<FrontierListing>, c: Partial<FrontierCase> = {}) => frontier(theCase({ searches: [searched('a')], listings: [mine(o)], ...c }))

  it('a confirmed listing goes to its opt-out, ahead of all searching', () => {
    const f = frontier(theCase({ sites: [site('a'), site('b')], listings: [mine()] }))
    expect(lines(f)[0]).toBe('opt_out L1: person_confirmed')
  })

  it('nothing is done in the person\'s name without their signature, and nothing at all without consent', () => {
    expect(why(run({}, { consent: { search: true, remove: false } }), 'opt_out')).toEqual(['no_consent'])
    expect(run({ confirmLink: true, removal: 'sent', submittedAt: NOW }, { consent: { search: true, remove: false } }).open).toEqual([])
    const f = frontier(theCase({ consent: { search: false, remove: false }, listings: [mine(), listing('L2', 'a')] }))
    expect(f.open).toEqual([])
    expect(new Set(f.closed.map((d) => d.why))).toEqual(new Set(['no_consent']))
  })

  it('a confirmation link comes first, and the form is not sent again while it waits', () => {
    expect(lines(run({ confirmLink: true, removal: 'sent', submittedAt: NOW - 4 * DAY }))).toEqual(['confirm_link L1: confirmation_waits'])
  })

  it('looks again after about 3, 10 and 30 days, and sends again only when the listing outlived them all', () => {
    const at = (daysAgo: number, rechecks: number, lastRecheck: FrontierListing['lastRecheck'] = null) => ({ removal: 'sent' as const, submittedAt: NOW - daysAgo * DAY, rechecks, lastRecheck, recheckedAt: rechecks ? NOW - 0.5 * DAY : null })
    expect(run(at(1, 0)).open).toEqual([])
    expect(run(at(1, 0)).nextAt).toBe(NOW + 2 * DAY)
    expect(lines(run(at(4, 0)))).toEqual(['recheck L1: recheck_due'])
    expect(why(run(at(4, 1, 'still_there')), 'recheck')).toEqual(['not_due'])
    expect(lines(run(at(12, 1, 'still_there')))).toEqual(['recheck L1: recheck_due'])
    expect(lines(run(at(31, 3, 'still_there')))).toEqual(expect.arrayContaining(['opt_out L1: still_listed']))
    expect(lines(run(at(20, 3, 'cannot_confirm')))).toEqual(['hand_over_look L1: looks_unreadable'])
    expect(recheckDueAt(mine({ removal: 'gone', submittedAt: NOW }))).toBeNull()
  })

  it('an unclear submission is looked at before it is ever sent again', () => {
    const unclear = { removal: 'unclear' as const, submittedAt: NOW - 2 * DAY }
    expect(lines(run(unclear))).toEqual(['recheck L1: check_unclear_submission'])
    expect(lines(run({ ...unclear, rechecks: 1, recheckedAt: NOW - DAY, lastRecheck: 'still_there' }))).toEqual(['opt_out L1: still_listed'])
    expect(run({ ...unclear, rechecks: 1, recheckedAt: NOW - DAY, lastRecheck: 'cannot_confirm' }).open).toEqual([])
  })

  it('went out, and three looks could not read the page: the person may look, or the company gets a letter, and no form is sent again', () => {
    const blind = { removal: 'sent' as const, submittedAt: NOW - 31 * DAY, rechecks: 3, recheckedAt: NOW - DAY, lastRecheck: 'cannot_confirm' as const }
    expect(lines(run(blind))).toEqual(['hand_over_look L1: looks_unreadable'])
    const letter = { sites: [site('a', { letter: 'available' })] }
    expect(lines(run(blind, letter))).toEqual(['hand_over_look L1: looks_unreadable', 'send_letter L1: looks_unreadable'])
    // Asked once. What they saw decides: gone ends it, "could not tell" leaves the letter.
    expect(run({ ...blind, ownLook: 'open' }).open).toEqual([])
    expect(run({ ...blind, ownLook: 'gone' }, letter).open).toEqual([])
    expect(lines(run({ ...blind, ownLook: 'unsure' }, letter))).toEqual(['send_letter L1: looks_unreadable'])
    // Before the last look nobody is troubled, and a page that was read needs nobody's eyes.
    expect(run({ ...blind, rechecks: 2, submittedAt: NOW - 11 * DAY }).open).toEqual([])
    expect(lines(run({ ...blind, lastRecheck: 'still_there' }))).toEqual(['opt_out L1: still_listed'])
    expect(run(blind, { consent: { search: true, remove: false } }).open).toEqual([])
  })

  it('a failed opt-out rests, is tried again, and then goes to the person and by letter', () => {
    expect(why(run({ removal: 'failed', removalFailures: 1, retryAt: NOW + DAY }), 'opt_out')).toEqual(['resting'])
    expect(lines(run({ removal: 'failed', removalFailures: 1, retryAt: NOW - DAY }))).toEqual(['opt_out L1: retry_removal'])
    expect(lines(run({ removal: 'failed', removalFailures: 4 }, { sites: [site('a', { letter: 'available' })] }))).toEqual(['hand_over_removal L1: removal_keeps_failing', 'send_letter L1: removal_keeps_failing'])
  })

  it('when the company or the person was asked instead, the listing is still looked at on the same days', () => {
    const away = { removalTurnedAway: true, removal: 'failed' as const, removalFailures: 1, handedOver: true }
    expect(run({ ...away, askedOtherwiseAt: NOW - DAY }).nextAt).toBe(NOW + 2 * DAY)
    expect(lines(run({ ...away, askedOtherwiseAt: NOW - 4 * DAY }))).toEqual(['recheck L1: recheck_due'])
    expect(lines(run({ removal: 'person', handedOver: true, askedOtherwiseAt: NOW - 11 * DAY, rechecks: 1, lastRecheck: 'still_there', recheckedAt: NOW - 7 * DAY }))).toEqual(['recheck L1: recheck_due'])
    expect(run({ ...away, askedOtherwiseAt: NOW - 40 * DAY, rechecks: 3 }).open).toEqual([])
    expect(run({ ...away }).open).toEqual([])
  })

  it('a form that refuses our browser is not tried again; a refused search does not close the form', () => {
    expect(lines(run({ removalTurnedAway: true, removal: 'failed', removalFailures: 1 }))).toEqual(['hand_over_removal L1: site_turned_us_away'])
    expect(lines(run({}, { searches: [search('a', 'human_check', 1)] }))).toContain('opt_out L1: person_confirmed')
  })

  it('an unclear submission on a site that lets nobody look goes another way, never out a second time', () => {
    const unclear = listing('L1', 'a', { question: 'yes', removal: 'unclear', submittedAt: NOW - 2 * DAY })
    const f = frontier(theCase({ sites: [site('a', { letter: 'available' })], searches: [search('a', 'human_check', 1)], listings: [unclear] }))
    expect(lines(f)).toEqual(['hand_over_removal L1: site_turned_us_away', 'send_letter L1: site_turned_us_away'])
    expect(why(f, 'recheck')).toEqual(['turned_away'])
    // Let in, the look comes first and alone.
    expect(lines(frontier(theCase({ sites: [site('a', { letter: 'available' })], searches: [searched('a')], listings: [unclear] })))).toEqual(['recheck L1: check_unclear_submission'])
  })

  it('sites that one request covers get one opt-out and one card', () => {
    const sites = ['a', 'b', 'c'].map((id) => site(id, { optOutGroup: id === 'c' ? null : 'g' }))
    const yes = (id: string, siteId: string, o: Partial<FrontierListing> = {}) => listing(id, siteId, { question: 'yes', ...o })
    const c = theCase({ sites, searches: sites.map((s) => searched(s.id)), listings: [yes('L1', 'a'), yes('L2', 'b'), yes('L3', 'c')] })
    const f = frontier(c)
    expect(f.open.map((d) => d.listingId)).toEqual(['L1', 'L3'])
    expect(f.closed.filter((d) => d.why === 'same_request').map((d) => d.listingId)).toEqual(['L2'])
    // While the first is on its way, and while the person has it, the other waits.
    expect(frontier({ ...c, taken: new Set([directionKey.listing('opt_out', 'L1', '0.0')]) }).open.map((d) => d.listingId)).toEqual(['L3'])
    expect(frontier({ ...c, listings: [yes('L1', 'a', { removal: 'person' }), yes('L2', 'b', { removalTurnedAway: true })] }).open).toEqual([])
  })

  it('a step the person had lately is not put to them again', () => {
    const f = frontier(theCase({ searches: [searched('a')], listings: [listing('L1', 'a', { question: 'yes', removal: 'failed', removalFailures: 4, handedOver: true })] }))
    expect(f.open).toEqual([])
    expect(why(f, 'hand_over_removal')).toEqual(['handed_over'])
  })

  it('what only the person can finish is handed over once, and a dead end is named', () => {
    const person = { sites: [site('a', { removal: 'person' })] }
    expect(lines(run({}, person))).toEqual(['hand_over_removal L1: person_has_to_finish'])
    expect(run({ removal: 'person' }, person).open).toEqual([])
    expect(why(run({}, { sites: [site('a', { removal: 'none' })] }), 'opt_out')).toEqual(['no_route'])
  })
})

describe('starting the work without a model, and with one', () => {
  const c = theCase({
    sites: [site('a'), site('b'), site('c', { needsModel: true })],
    names: [{ id: 'N1', kind: 'legal', standing: 'given' }, { id: 'N2', kind: 'other', standing: 'given' }],
    listings: [listing('L1', 'a', { verdict: 'match', missing: [], question: 'yes' })],
  })

  it('takes the best, one visit at a time on each site', () => {
    const next = nextDirections(frontier(c), { count: 6 })
    expect(next.map((d) => `${d.kind} ${d.siteId}`)).toEqual(['opt_out a', 'search_site b', 'search_site c'])
    expect(nextDirections(frontier(c), { count: 6, busySites: new Set(['a', 'b']) }).map((d) => d.siteId)).toEqual(['c'])
    expect(nextDirections(frontier(c), { count: 6, allowModel: false }).map((d) => `${d.kind} ${d.siteId}`)).toEqual(['search_site b', 'search_site a'].sort((x, y) => (x < y ? -1 : 1)))
    expect(nextDirections(frontier(c), { count: 1 })).toHaveLength(1)
  })

  it('a choice from the list goes first; a choice that is not on it does nothing', () => {
    const key = directionKey.search('b', 'N2', 'C1')
    const next = nextDirections(frontier(c), { count: 2, prefer: ['search_site|evil|N1|C1', key, key] })
    expect(next.map((d) => d.key)).toEqual([key, frontier(c).open[0]!.key])
  })

  it('work that is queued or dropped is not offered again', () => {
    const first = frontier(c).open[0]!
    const f = frontier({ ...c, taken: new Set([first.key]) })
    expect(f.open.map((d) => d.key)).not.toContain(first.key)
    expect(f.closed).toContainEqual(expect.objectContaining({ key: first.key, why: 'already_taken' }))
  })

  it('the same case gives the same order, whatever order it is written down in, and no key twice', () => {
    const turned = { ...c, sites: [...c.sites].reverse(), listings: [...c.listings].reverse() }
    expect(frontier(turned).open).toEqual(frontier(c).open)
    const keys = frontier(c).open.map((d) => d.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('working through it always ends: no loop when every search is answered', () => {
    let state = c
    let rounds = 0
    for (; rounds < 50; rounds++) {
      const next = nextDirections(frontier(state), { count: 6 })
      if (!next.length) break
      state = {
        ...state,
        searches: [...state.searches, ...next.filter((d) => d.kind === 'search_site').map((d) => ({ siteId: d.siteId, nameId: d.nameId!, cityId: d.cityId, end: 'answered' as const, at: NOW }))],
        listings: state.listings.map((l) => (next.some((d) => d.kind === 'opt_out' && d.listingId === l.id) ? { ...l, removal: 'sent' as const, submittedAt: NOW } : l)),
      }
    }
    expect(rounds).toBeLessThan(6)
    expect(state.searches).toHaveLength(6)
  })

  it('companies are counted once per owner', () => {
    const own = theCase({ sites: [site('a', { owner: 'Example Data' }), site('b', { owner: 'Example Data' }), site('c')], listings: ['a', 'b', 'c'].map((s) => listing(`L-${s}`, s, { question: 'yes' })) })
    expect(companiesListing(own)).toBe(2)
  })
})

describe('a site that turned the last look away', () => {
  const sent = (days: number, o: Partial<FrontierListing> = {}) => theCase({ sites: [site('a', { letter: 'available' })], searches: [searched('a')], listings: [listing('L1', 'a', { question: 'yes', removal: 'sent', submittedAt: NOW - days * DAY, awayUntil: NOW + 20 * DAY, ...o })] })
  it('says so also before the next look is due, and until when', () => {
    const f = frontier(sent(1))
    expect(f.closed.find((d) => d.kind === 'recheck')).toMatchObject({ why: 'turned_away', until: NOW + 20 * DAY })
    expect(f.open).toEqual([])
    expect(why(frontier(sent(1, { awayUntil: NOW - DAY })), 'recheck')).toEqual(['not_due'])
  })
  it('once the look is due the company is written to instead', () => {
    expect(lines(frontier(sent(4)))).toEqual(['send_letter L1: site_turned_us_away'])
    const asked = frontier(theCase({ searches: [searched('a')], listings: [listing('L1', 'a', { question: 'yes', removal: 'failed', removalFailures: 9, askedOtherwiseAt: NOW - DAY, awayUntil: NOW + 20 * DAY })] }))
    expect(why(asked, 'recheck')).toEqual(['turned_away'])
  })
})
