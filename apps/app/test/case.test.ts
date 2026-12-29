// What the people-search page says (src/lib/case.ts), in every case the report can be in. Times are built from local ones, so this
// holds in every time zone.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { LISTING_STATUSES, type CaseCard, type CaseNow, type CaseStep, type ListingNeeds, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow } from '@sepia/contracts'
import { answer, answersSaid, asks, byDay, dayHead, dayOf, factRows, fitSaid, handOver, inShort, inTurn, isAskedAbout, keepShown, live, moreAfter, notRead, picture, plans, provenGone, reasonsSaid, rest, restSaid, rows, searchedSaid, stands, story, timeline, webWords, type About, type Place } from '../src/lib/case'
import { sinceThen } from '../src/lib/search-proof'
import { hasDetails } from '../src/lib/words'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-sharing', () => ({}))
vi.mock('../src/lib/storage', () => ({ kv: { get: async () => null, set: async () => {}, remove: async () => {} } }))
vi.mock('../src/lib/files', () => ({ deliverText: async () => ({}) }))

/** Monday, noon, wherever this runs. */
const at = (day: number, h = 12) => new Date(2026, 11, day, h).getTime()
const NOW = at(28)
const on = { noPlan: false, held: false }
const about = (over: Partial<About> = {}): About => ({ name: null, mode: 'approve', standing: on, auditOnly: false, c: null, now: NOW, ...over })
const step = (over: Partial<CaseStep> = {}): CaseStep => ({ id: 's', kind: 'recheck', siteId: 'a', listingId: 'l', what: 'Check whether the SiteA listing is gone', why: 'It takes some days.', chosenBy: 'lead', state: 'later', at: at(32), result: null, ...over })
const cas = (over: Partial<CaseNow> = {}): CaseNow => ({ state: 'quiet', now: [], later: [], done: [], cards: [], web: null, ...over })
const sent = { at: at(21), outcome: 'submitted' as const, notes: '', screenshotUrl: '/sent', dryRun: false }
const listing = (over: Partial<PeopleSearchListing> = {}): PeopleSearchListing => ({ id: 'l', siteId: 'a', listingUrl: 'https://a.example/p1', name: 'Jo Sample', age: 40, locations: ['Reno, NV'], relatives: [], verdict: 'match', reasons: [], status: 'submitted', needs: null, screenshotUrl: '/found', firstSeenAt: at(19), lastSeenAt: at(19), approvedAt: at(20), askedAt: at(21), returnedAt: null, removedAt: null, optOut: sent, check: null, gone: null, ...over })
const check = (verdict: 'gone' | 'listed' | 'unreadable', day: number) => ({ verdict, startedAt: at(day), finishedAt: at(day), finalUrl: null, answer: null, screenshotUrl: '/check', screenshotSha256: null })
const gone = (over: Partial<PeopleSearchListing> = {}) => listing({ status: 'removed', gone: 'page', removedAt: at(26), check: check('gone', 26), ...over })
const site = (id: string, listings: PeopleSearchListing[] = [], over: Partial<PeopleSearchSiteRow> = {}): PeopleSearchSiteRow => ({ siteId: id, name: `Site${id.toUpperCase()}`, domain: `${id}.example`, status: listings.length ? 'found' : 'not_found', note: '', searchedAt: at(27), resultsScreenshotUrl: null, outcome: listings.length ? 'found' : 'none', attempts: [], ours: false, latest: null, manualOptOut: false, optOutUrl: `https://${id}.example/opt-out`, listings: listings.map((l, i) => ({ ...l, siteId: id, id: `${id}${i || ''}` })), ...over })
const scan = { id: 'x', status: 'done' as const, trigger: 'scheduled' as const, startedAt: at(27), finishedAt: at(27), sitesSearched: 7, sitesTotal: 7 }
const report = (sites: PeopleSearchSiteRow[], over: Partial<PeopleSearchReport> = {}): PeopleSearchReport => ({ mode: 'approve', nextScanAt: null, scan, totals: { sites: 7, found: 0, possible: 0, notFound: 0, optedOut: 0 }, sites, ...over })
const running = { ...scan, status: 'running' as const, finishedAt: null, sitesSearched: 3 }
const maybe = (over: Partial<PeopleSearchListing> = {}) => listing({ status: 'found', verdict: 'possible', approvedAt: null, askedAt: null, optOut: null, ...over })

const A = site('a')
const say = (l: PeopleSearchListing, x: Partial<About> = {}) => stands(l, A, about(x)).text

describe('days', () => {
  it('are named as somebody would, in the reader’s own time', () => {
    expect([at(28, 23), at(29, 1), at(27, 1), at(21), at(32)].map((t) => dayOf(t, NOW))).toEqual(['today', 'tomorrow', 'yesterday', 'Dec 21', 'Jan 1'])
    expect(dayOf(new Date(2025, 10, 3).getTime(), NOW)).toBe('Nov 3, 2025')
    expect([at(28, 1), at(26), at(10)].map((t) => dayHead(t, NOW))).toEqual(['Today', 'Saturday, Dec 26', 'Dec 10'])
  })
})

describe('the answer', () => {
  const lead = (sites: PeopleSearchSiteRow[], x: Partial<About> = {}, over: Partial<PeopleSearchReport> = {}) => answer(report(sites, over), about(x))
  it('counts sites, and says of each what is proven', () => {
    expect(lead([site('a', [gone()]), site('b', [gone()]), site('c', [listing()]), site('d', [listing()])])).toEqual({ lead: 'We found you on 4 sites. 2 are gone, 2 were asked to remove you.', more: '', limit: '' })
    expect(lead([site('a', [listing()]), site('b', [listing()])]).lead).toBe('We found you on 2 sites. Both were asked to remove you.')
    expect(lead([site('a', [listing()]), site('b', [listing()]), site('c', [listing()])]).lead).toBe('We found you on 3 sites. All 3 were asked to remove you.')
    expect(lead([site('a', [listing()]), site('b', [listing({ status: 'manual', needs: 'birthYear' })]), site('c', [listing({ status: 'failed' })])]).lead).toBe('We found you on 3 sites. 1 was asked to remove you, 1 needs you, 1 is stuck.')
  })
  it('a site is gone only when every listing on it is', () => {
    expect(lead([site('a', [gone(), listing()]), site('b', [gone()])]).lead).toBe('We found you on 2 sites. 1 is gone, 1 was asked to remove you.')
  })
  it('one site is called by its name', () => {
    const one = (l: Partial<PeopleSearchListing>, x: Partial<About> = {}) => lead([site('a', [listing(l)])], x).lead
    expect(one({})).toBe('We found you on SiteA. It was asked to remove you.')
    // Said yes a minute ago: nothing was asked of the site yet, and that is not claimed.
    expect(one({ status: 'confirmed', optOut: null, askedAt: null })).toBe('We found you on SiteA. The removal goes out next.')
    expect(one({ status: 'manual', needs: 'birthYear' })).toBe('We found you on SiteA. The removal needs you.')
    expect(one({ status: 'failed' })).toBe('We found you on SiteA. We could not get it removed yet.')
    expect(one({ status: 'confirmed' }, { standing: { noPlan: true, held: false } })).toBe('We found you on SiteA. The removal has not started.')
  })
  it('gone is said of the listings, and of the site only after a new search', () => {
    expect(lead([site('a', [gone()]), site('b', [gone({ gone: 'site' })])])).toEqual({ lead: 'Both listings we found are gone.', more: 'We opened each page again, and none shows you any more.', limit: '' })
    expect(lead([site('a', [gone({ gone: 'site' })]), site('b', [gone({ gone: 'site' })])]).more).toBe('We opened each page again, and none shows you any more. A new search did not find you there either.')
    // Sites that gave no answer are named beside it.
    const shut = (id: string, outcome: 'blocked' | 'failed') => site(id, [], { status: 'error', outcome })
    expect(lead([site('a', [gone()]), shut('b', 'blocked'), shut('c', 'blocked'), site('d')]).limit).toBe('2 other sites would not let us look, so you may still be listed there.')
    expect(lead([site('a', [gone()]), shut('b', 'blocked'), shut('c', 'failed')]).limit).toMatch(/^2 other sites did not let us look or could not be read/)
    expect(lead([site('a', [gone()])])).toMatchObject({ lead: 'The listing we found on SiteA is gone.', more: 'We opened its page again, and it does not show you any more.' })
    // Settled because the site is off, and nobody read the page: never "gone".
    expect(lead([site('a', [gone({ removedAt: null, gone: null, check: null })])]).lead).not.toMatch(/gone/)
    // All gone, and somebody who may be them turned up.
    expect(lead([site('a', [gone(), maybe()])]).more).toBe('We opened its page again, and it does not show you any more. 1 more listing may be you.')
  })
  it('what nobody confirmed is only "may be"', () => {
    expect(lead([site('a', [maybe({ verdict: 'match' })])])).toEqual({ lead: 'You may be listed on SiteA.', more: '', limit: '' })
    expect(lead([site('a', [maybe()]), site('b', [maybe(), maybe()])], { name: 'Maya' })).toMatchObject({ lead: 'Maya may be listed on 2 sites.', more: '' })
    // Most sites gave no answer: that is part of the answer.
    const shut = (id: string) => site(id, [], { status: 'error', outcome: 'captcha_failed' })
    expect(lead([site('a', [maybe()]), shut('b'), shut('c'), site('d')]).more).toBe('')
    expect(lead([site('a', [maybe()]), shut('b'), shut('c'), shut('d'), site('e')]).more).toBe('3 of 5 sites would not let us look.')
    expect(lead([site('a', [listing()], { outcome: 'failed' }), shut('b')]).more).toBe('2 of 2 sites did not let us look or could not be read.')
  })
  it('does not call a removal under way where nothing goes out', () => {
    const two = [site('a', [listing({ status: 'confirmed', optOut: null, askedAt: null })]), site('b', [listing({ status: 'confirmed', optOut: null, askedAt: null })])]
    const more = { noPlan: { standing: { noPlan: true, held: false } }, held: { standing: { noPlan: false, held: true } }, audit: { auditOnly: true }, dry: { mode: 'dry_run' as const } }
    for (const x of Object.values(more)) expect(lead(two, x).lead).toBe('We found you on 2 sites. No removal has started.')
    expect(Object.values(more).map((x) => lead(two, x).more)).toEqual(['Removing them needs a plan.', 'Removals start when letters start.', 'We only search here.', 'This is test mode, so nothing is sent.'])
    // Letters alone wait: opt-outs go on.
    expect(lead(two, { standing: { noPlan: false, held: true, lettersOnly: true } }).lead).toMatch(/Both will be asked next/)
  })
  it('nothing found is never "not listed"', () => {
    expect(lead([site('a'), site('b')])).toMatchObject({ lead: 'We did not find you on the 2 sites that answered.', more: 'There are other sites, and a site can list you without showing it to us.' })
    expect(lead([site('a'), site('b', [], { status: 'error', outcome: 'blocked' })]).more).toBe('1 site would not let us look. You could still be listed there, or under another name or city.')
    expect(lead([site('a', [], { outcome: 'found' })]).lead).toBe('We found nobody who is clearly you on the one site that answered.')
    expect(lead([site('a', [], { unanswered: ['Jo Sample'] })]).lead).toMatch(/^We found nobody who is clearly you/)
    expect(lead([site('a', [], { status: 'error', outcome: 'blocked' })], { name: 'Maya' })).toMatchObject({ lead: 'No site gave an answer this time.', more: 'That says nothing about whether Maya is listed.' })
  })
  it('before and during the first search', () => {
    expect(lead([site('a', [], { status: 'pending', outcome: null })], {}, { scan: null }).lead).toBe('We have not searched for you yet.')
    expect(lead([], {}, { scan: { ...running, sitesSearched: 0 } })).toMatchObject({ lead: 'We are looking for you on 7 sites.', more: 'They publish people’s names, addresses and relatives.' })
    expect(lead([], {}, { scan: running }).more).toBe('3 searched, and nothing found.')
    expect(lead([site('a', [listing()])], {}, { scan: running }).more).toBe('3 of 7 sites searched.')
  })
  it('is the same line on the dashboard, with the limit where nothing was found', () => {
    expect(inShort(report([site('a')]), about())).toBe('We did not find you on the one site that answered. There are other sites, and a site can list you without showing it to us.')
    expect(inShort(report([site('a', [listing()])], { scan: running }), about())).toBe('We found you on SiteA. It was asked to remove you. We are still searching.')
  })
})

describe('where a listing stands', () => {
  const later = (day: number) => ({ c: cas({ later: [step({ at: at(day) })] }) })
  it('sent, and when we check', () => {
    expect(say(listing(), later(32))).toBe('Removal sent Dec 21. We check on Jan 1.')
    expect(say(listing(), { c: cas({ now: [step({ state: 'now' })] }) })).toBe('Removal sent Dec 21. We are checking now whether it is gone.')
    // A day that has passed is not announced.
    expect([say(listing(), later(27)), say(listing(), later(29))]).toEqual(['Removal sent Dec 21. We check next.', 'Removal sent Dec 21. We check tomorrow.'])
    expect(say(listing())).toBe('Removal sent Dec 21. Not confirmed gone yet.')
    expect(say(listing({ gone: 'not_seen', check: check('unreadable', 27) }), later(32))).toBe('Removal sent Dec 21. We could not check yet. We try again on Jan 1.')
    expect(say(listing({ check: check('listed', 27) }), later(32))).toBe('Removal sent Dec 21. The page was still up yesterday. We check again on Jan 1.')
    // A look from before the form went out says nothing about it.
    expect(say(listing({ check: check('listed', 20) }))).not.toMatch(/still up/)
    expect(say(listing({ optOut: null, askedAt: null }))).toBe('The removal was asked for. Not confirmed gone yet.')
  })
  it('the site’s own email', () => {
    const l = (over: Partial<PeopleSearchListing> = {}) => listing({ status: 'awaiting_email', ...over })
    expect(say(l())).toBe('Removal sent Dec 21. Not confirmed gone yet.')
    expect(say(l({ optOut: { ...sent, outcome: 'unconfirmed' } }))).toBe('The removal went out Dec 21, but the site did not say that it arrived. Not confirmed gone yet.')
    expect(say(l(), { c: cas({ now: [step({ kind: 'confirm_link', state: 'now' })] }) })).toBe('Removal sent Dec 21. Its email came, and we are opening the link in it.')
    const look: CaseCard = { taskId: 't', kind: 'look', title: '', siteId: 'a', listingId: 'l' }
    expect(stands(l(), A, about({ c: cas({ cards: [look] }) }))).toEqual({ place: 'you', text: 'We asked for its removal and could not read its page since. Your own browser may show whether it is still there.' })
    expect(asks(report([]), cas({ cards: [look] }))).toMatchObject([{ id: 't', kind: 'step' }])
    expect(stands(l(), A, about({ c: cas({ cards: [{ taskId: 't', kind: 'removal', title: '', siteId: 'a', listingId: 'l' }] }) }))).toMatchObject({ place: 'you' })
    expect(say(listing({ status: 'opted_out' }), later(29))).toBe('The site confirmed our request Dec 21. We check tomorrow.')
  })
  it('gone: what was read, and what was not searched yet', () => {
    expect(say(gone())).toBe('Its page no longer showed you on Dec 26. A new search of the site has not confirmed it yet.')
    expect(say(gone({ gone: 'site' }))).toBe('Its page no longer showed you on Dec 26, and a new search of the site did not find you.')
    const refused = (over: Partial<PeopleSearchSiteRow>) => stands(gone(), site('a', [], over), about()).text
    expect(refused({ outcome: 'blocked' })).toBe('Its page no longer showed you on Dec 26. The site did not let us search it again.')
    // A refusal from before the page was gone, or our own outage, is not the site refusing now.
    for (const over of [{ outcome: 'blocked' as const, searchedAt: at(20) }, { outcome: 'blocked' as const, ours: true }]) expect(refused(over)).toMatch(/has not confirmed it yet/)
    const off = gone({ removedAt: null, gone: null, check: null })
    expect(stands(off, A, about())).toEqual({ place: 'stuck', text: 'The site no longer runs a people search, so there is nobody to ask and no page to check.' })
    expect([provenGone(gone()), provenGone(gone({ gone: 'site' })), provenGone(off), provenGone(listing({ gone: 'site' }))]).toEqual([{ page: true, site: false }, { page: true, site: true }, { page: false, site: false }, { page: false, site: false }])
  })
  it('a yes, and what stands between it and the site', () => {
    const l = listing({ status: 'confirmed', optOut: null, askedAt: null })
    expect(say(l)).toBe('The removal goes out next.')
    expect(say(l, { name: 'Maya' })).toBe('The removal goes out next.')
    expect(say(l, { mode: 'auto' })).toBe('The removal goes out next.')
    expect(say(l, { c: cas({ later: [step({ kind: 'opt_out', at: at(30) })] }) })).toBe('The removal goes out on Dec 30.')
    expect(say(l, { c: cas({ now: [step({ kind: 'opt_out', state: 'now' })] }) })).toBe('We are sending the removal now.')
    expect(say(l, { c: cas({ state: 'paused' }) })).toBe('The removal waits while everything is paused.')
    expect(say(l, { standing: { noPlan: true, held: false } })).toBe('The removal waits for a plan.')
    expect(say(l, { standing: { noPlan: false, held: true } })).toBe('The removal waits until letters start.')
    expect(say(l, { mode: 'dry_run' })).toBe('This is test mode, so nothing is sent.')
    expect(say(l, { auditOnly: true })).toMatch(/^Nothing is sent now\./)
    expect(say(listing({ status: 'reappeared', returnedAt: at(27) }))).toBe('It was gone and came back yesterday. We are asking for its removal again.')
  })
  it('what Sepia cannot do, and whose turn it is', () => {
    const card: CaseCard = { taskId: 't', kind: 'removal', title: '', siteId: 'a', listingId: 'l' }
    const place = (needs: ListingNeeds, c: CaseNow | null = null) => stands(listing({ status: 'manual', needs, optOut: null, askedAt: null }), A, about({ c })).place
    // Only what the page then asks for is called the person's.
    expect((['birthYear', 'birthDate', 'site', 'phone', 'account', 'pick'] as const).map((n) => [place(n), place(n, cas({ cards: [card] }))])).toEqual([['you', 'you'], ['you', 'you'], ['stuck', 'you'], ['stuck', 'you'], ['stuck', 'you'], ['stuck', 'you']])
    expect(say(listing({ status: 'manual', needs: 'birthDate' }), { name: 'Maya' })).toBe("The site will not remove it without Maya's date of birth.")
    expect(stands(listing({ status: 'failed' }), A, about())).toEqual({ place: 'stuck', text: 'The removal did not go through. It is on our list to fix.', bad: true })
    expect(stands(listing({ status: 'failed' }), A, about({ c: cas({ later: [step({ kind: 'send_letter' })] }) })).place).toBe('next')
  })
  it('every state in every kind of install is a sentence, and only a page that was read is gone', () => {
    const needs: (ListingNeeds | null)[] = [null, 'phone', 'account', 'birthYear', 'birthDate', 'pick', 'site']
    for (const status of LISTING_STATUSES)
      for (const need of needs)
        for (const x of [about(), about({ auditOnly: true }), about({ mode: 'dry_run' }), about({ mode: 'auto', name: 'Maya' }), about({ standing: { noPlan: true, held: false }, c: cas() })]) {
          const s = stands(listing({ status, needs: need }), A, x)
          expect(s.text, status).toMatch(/^[A-Z].*\.$/)
          expect(s.text, status).not.toMatch(/undefined|null|—|[a-z]_[a-z]|\.\./)
          expect(s.place === 'gone', status).toBe(false)
        }
  })
  it('the lines come in the order they matter, and an answered "not me" is not one', () => {
    const d = report([site('a', [gone()]), site('b', [maybe()]), site('c', [listing()]), site('d', [listing({ status: 'manual', needs: 'birthYear' })]), site('e', [listing({ status: 'failed' })]), site('f', [listing({ status: 'rejected' })])])
    expect(rows(d, about()).map((r) => r.stand.place)).toEqual<Place[]>(['you', 'stuck', 'sent', 'maybe', 'gone'])
  })
})

describe('what the agent does now', () => {
  const now = (c: Partial<CaseNow>, over: Partial<PeopleSearchReport> = {}, name: string | null = null) => live(report([], over), about({ c: cas(c), name }))
  it('the running step and why, else the next one, else the day it goes on', () => {
    const search = step({ id: 'n', kind: 'search_site', state: 'now', what: 'Searching SiteA for Jo Sample in Reno, NV', why: 'It answers often.' })
    expect(now({ state: 'working', now: [step({ state: 'next' }), search] })).toEqual({ id: 'n', what: 'Searching SiteA for Jo Sample in Reno, NV.', why: 'It answers often.', busy: true })
    expect(now({ state: 'working', now: [{ ...search, state: 'next' }] })!.what).toBe('Next: searching SiteA for Jo Sample in Reno, NV.')
    expect(now({ state: 'deciding' })).toMatchObject({ what: 'Reading what came back, to choose the next step.', busy: true })
    expect(now({ later: [step()] })).toMatchObject({ what: 'On Jan 1 we check whether the SiteA listing is gone.', busy: false })
    expect(now({ later: [step({ at: at(29) })] })!.what).toBe('Tomorrow we check whether the SiteA listing is gone.')
    expect(now({ state: 'paused', later: [step()] }, {}, 'Maya')!.what).toBe('Paused. Nothing is searched or sent for Maya.')
    expect(now({}, { nextScanAt: new Date(2027, 2, 26).getTime() })!.what).toBe('We search again after Mar 26.')
    expect(now({})).toBeNull()
  })
  it('without the investigator it says what the scan says', () => {
    expect(live(report([], { scan: running }), about())).toMatchObject({ busy: true, what: 'We are searching the sites now.' })
    expect(live(report([], { nextScanAt: at(20) }), about())!.what).toBe('We search again soon.')
    expect(live(report([]), about())).toBeNull()
  })
  it('names no far-off day while something is open', () => {
    const next = { nextScanAt: new Date(2027, 2, 26).getTime() }
    expect(live(report([site('a', [maybe()])], next), about())).toBeNull()
    expect(live(report([site('a', [listing()])], next), about())!.what).toBe('We will check whether it is gone.')
    expect(live(report([site('a', [listing()]), site('b', [listing()])], next), about())!.what).toBe('We will check whether they are gone.')
    expect(live(report([site('a', [gone()])], next), about())!.what).toBe('We search again after Mar 26.')
    // A step whose day has passed comes next, not "yesterday".
    expect(live(report([]), about({ c: cas({ later: [step({ at: at(27) })] }) }))!.what).toBe('Next we check whether the SiteA listing is gone.')
  })
})

describe('what needs the person', () => {
  const card = (kind: CaseCard['kind'], id: string, listingId: string | null = null): CaseCard => ({ taskId: id, kind, title: id, siteId: 'c', listingId })
  it('one thing after the other: questions that fit first, then what holds up a removal, then the rest', () => {
    const d = report([site('a', [maybe()]), site('b', [maybe({ verdict: 'match' })]), site('c', [listing({ status: 'manual', needs: 'site' })]), site('d', [listing({ status: 'manual', needs: 'birthYear' })]), site('e', [listing({ status: 'manual', needs: 'birthYear' })])])
    const c = cas({ cards: [card('search', 'look'), card('web', 'web'), card('removal', 'form', 'c'), card('removal', 'year', 'd')], web: { engines: ['Google'], answer: null } })
    const all = asks(d, c)
    // One birth year for two sites is asked for once, and its card is not a second question.
    expect(all.map((a) => a.id)).toEqual(['b', 'a', 'birthYear', 'form', 'web', 'look'])
    expect(all[2]).toMatchObject({ detail: 'birthYear', site: { siteId: 'd' }, taskId: 'year' })
    expect(asks(d, { ...c, web: { engines: ['Google'], answer: false } }).map((a) => a.kind)).not.toContain('web')
    expect(asks(d, null).map((a) => a.id)).toEqual(['b', 'a', 'birthYear'])
    expect(inTurn(all, ['b']).map((a) => a.id)).toEqual(['a', 'birthYear', 'form', 'web', 'look', 'b'])
    expect(inTurn(all.slice(0, 2), ['b', 'a']).map((a) => a.id)).toEqual(['b', 'a'])
  })
  it('the question on screen stays when a stronger one comes in, until it is answered or put off', () => {
    const q = (id: string, verdict: 'match' | 'possible') => site(id, [maybe({ verdict })])
    const before = asks(report([q('a', 'possible')]), null)
    const after = asks(report([q('a', 'possible'), q('b', 'match')]), null)
    expect(after.map((a) => a.id)).toEqual(['b', 'a'])
    expect(keepShown(before, null)!.id).toBe('a')
    expect(keepShown(after, 'a')!.id).toBe('a')
    expect(keepShown(after, null)!.id).toBe('b')
    // It is gone from the report: the next one takes its place.
    expect(keepShown(asks(report([q('b', 'match')]), null), 'a')!.id).toBe('b')
    expect(keepShown([], 'a')).toBeUndefined()
  })
  it('what is asked on top is not a line below as well', () => {
    const d = report([site('a', [maybe()]), site('b', [listing({ status: 'manual', needs: 'birthYear' })]), site('c', [listing({ status: 'manual', needs: 'site' })])])
    const all = asks(d, cas({ cards: [card('removal', 'form', 'c')] }))
    const hidden = all.map((a) => rows(d, about()).filter((r) => isAskedAbout(a, r)).map((r) => r.site.siteId))
    expect(hidden).toEqual([['a'], ['b'], ['c']])
    expect([moreAfter(all.slice(0, 1)), moreAfter(all.slice(1)), moreAfter([])]).toEqual(['1 more question after this.', '2 more things after this.', ''])
  })
  it('what does not fit stands first with why, and what fits is said once', () => {
    const facts: PeopleSearchListing['facts'] = [
      { kind: 'name', effect: 'agrees', ours: 'Jo Sample', shown: 'Jo Sample' },
      { kind: 'region', effect: 'hint', ours: 'NV', shown: 'Elko, NV' },
      { kind: 'relative', effect: 'agrees', ours: 'Orla Sample', shown: 'Orla Sample' },
      { kind: 'age', effect: 'conflicts', ours: '1980', shown: '71' },
    ]
    const r = factRows({ facts, locations: [], relatives: [] }, null, NOW)
    expect(r.map((x) => [x.label, x.shown, x.says, x.fits])).toEqual([['Age', '71', 'but you would be 45 or 46', false], ['Relative', 'Orla Sample', null, true], ['City', 'Elko, NV', 'not a city you told us', null]])
    expect(fitSaid(r)).toBe('Relative matches what you told us.')
    expect(factRows({ facts, locations: [], relatives: [] }, 'Maya', NOW)[0]!.says).toBe('but Maya would be 45 or 46')
    expect(fitSaid(factRows({ facts: [facts[2]!, { kind: 'current_city', effect: 'agrees', ours: 'Reno', shown: 'Reno, NV' }], locations: [], relatives: [] }))).toBe('This matches what you told us.')
    // Not compared: as the site prints it, and nothing is said to fit.
    const plain = factRows({ locations: ['Reno, NV', 'Elko, NV'], relatives: ['Orla Sample'] })
    expect([plain.map((x) => `${x.label}: ${x.shown}`), fitSaid(plain)]).toEqual([['Cities: Reno, NV; Elko, NV', 'Relative: Orla Sample'], ''])
  })
  it('the matcher’s reasons are one sentence where all of them are plain matches, and stay as they are otherwise', () => {
    expect(reasonsSaid(['Name matches.', 'Lists your city (Reno, NV).', 'Age 40 fits your birth year.'])).toBe('The name, city and age match what you told us.')
    expect(reasonsSaid(['Name matches.', 'Lists your state but not your city.'])).toBe('Name matches. Lists your state but not your city.')
  })
  it('says of a page we did not read that we did not, and blames the site only where it refused', () => {
    const shownBy = { engine: 'Google' } as never
    expect(notRead(maybe(), A)).toBeNull()
    expect(notRead(maybe({ shownBy }), A)).toBe('We saw this in Google. We have not read the page itself.')
    expect(notRead(maybe({ shownBy }), site('a', [], { outcome: 'captcha_failed' }))).toBe('We saw this in Google. SiteA did not let us in, so we have not read the page itself.')
  })
  it('hands a step over in one line, and leaves the rest to the card', () => {
    expect(handOver({ kind: 'search' }, 'SiteA')).toMatch(/^SiteA does not let our browser in.*tell us what you see/)
    expect(handOver({ kind: 'form' }, 'SiteA')).toMatch(/copy in what is below.*not your own/)
    expect(handOver({ kind: 'other' }, 'SiteA')).toBeNull()
  })
  it('asks about search engines with everything they are told', () => {
    expect(webWords({ engines: ['Google', 'Startpage'] }, null)).toEqual({ question: 'May we search Google and Startpage for you?', text: 'They can show your listings on sites that do not let us in. They would see your name and, where it helps, your cities, your age and the relatives you named. We never give them a phone number or an email address.' })
    expect(webWords({ engines: ['Google'] }, 'Maya').text).toMatch(/^It can show Maya's listings.*their cities, their age/)
  })
  it('the answer about search engines is not a detail that tells namesakes apart', () => {
    expect(hasDetails({ webSearch: false })).toBe(false)
    expect(hasDetails({ sameNameRelative: { has: true } })).toBe(true)
  })
})

describe('the story of a listing', () => {
  const told = (l: PeopleSearchListing, x: Partial<About> = {}) => story(l, A, about(x)).map((e) => `${e.at ? dayOf(e.at, NOW) : '?'}: ${e.say}`)
  it('goes from the first sight of it to the proof', () => {
    expect(told(gone({ gone: 'site' }))).toEqual(['Dec 19: We found it on SiteA.', 'Dec 20: It was approved for removal.', 'Dec 21: We asked the site to remove it.', 'Dec 26: We opened the page again. It no longer shows you.', 'yesterday: We searched SiteA again. It showed nobody who may be you.'])
    expect(told(listing(), { c: cas({ later: [step()] }) }).at(-1)).toBe('Jan 1: We check whether it is gone.')
    expect(told(listing({ status: 'opted_out', optOut: { ...sent, at: at(22) } })).slice(2)).toEqual(['Dec 21: We asked the site to remove it.', 'Dec 22: The site mailed a link. We opened it, and the site confirmed our request.'])
  })
  it('does not call a try a request, or a look an answer', () => {
    expect(told(listing({ status: 'confirmed', askedAt: null, optOut: { ...sent, outcome: 'captcha_failed' } }))).toContain('Dec 21: We opened the site’s form. It asked for a human check, and we stop there.')
    expect(told(listing({ status: 'awaiting_email', optOut: { ...sent, outcome: 'unconfirmed' } }))).toContain('Dec 21: We sent the removal, but the site did not say that it arrived.')
    expect(told(listing({ status: 'confirmed', askedAt: null, optOut: { ...sent, dryRun: true } })).join()).toMatch(/Test mode sends nothing/)
    // The person sent it after our own try had failed.
    expect(told(listing({ askedAt: at(24), optOut: { ...sent, outcome: 'blocked' } })).slice(2)).toEqual(['Dec 21: We opened the site’s form. It did not let us finish.', 'Dec 24: The removal was asked for.'])
    expect(told(listing({ check: check('unreadable', 27) })).at(-1)).toBe('yesterday: We opened the page again. The site did not let us read it.')
  })
  it('claims no yes from the person, whatever the setting is today, and names no day that has passed', () => {
    for (const mode of ['auto', 'approve'] as const) expect(told(listing(), { mode }).join()).not.toMatch(/You said|for sure/)
    expect(told(listing({ status: 'awaiting_email' }), { c: cas({ later: [step({ at: at(27) })] }) }).slice(-2)).toEqual(['?: The site may still mail us a link to confirm it.', '?: We check whether it is gone.'])
  })
  it('says where it comes from when we did not read it ourselves', () => {
    const shownBy = { engine: 'Google', query: '', at: at(19), title: '', snippet: '', screenshotUrl: '/google', screenshotSha256: null, textSha256: null }
    expect(told(maybe({ shownBy }))).toEqual(['Dec 19: Google showed this page on SiteA. We have not read the page itself.'])
    expect(told(maybe({ givenByYou: true }))[0]).toMatch(/You gave us the address/)
    expect(picture(maybe({ shownBy }), A, NOW)).toMatchObject({ of: 'engine', caption: 'What Google showed Dec 19.' })
  })
  it('shows the picture that says most', () => {
    expect([gone(), listing(), listing({ screenshotUrl: null }), listing({ screenshotUrl: null, optOut: null })].map((l) => picture(l, A, NOW)?.of ?? null)).toEqual(['check', 'listing', 'sent', null])
  })
})

describe('the other sites', () => {
  const refused = (id: string) => site(id, [], { status: 'error', outcome: 'captcha_failed' })
  it('are a sentence for each thing they did', () => {
    const d = report([site('a', [listing()]), site('b'), site('c'), refused('d'), site('e', [], { status: 'error', outcome: 'failed' }), site('f', [], { status: 'error', outcome: 'failed', ours: true }), site('g', [], { status: 'skipped', outcome: null }), site('h', [], { unanswered: ['x'] })])
    expect(restSaid(d)).toBe('2 other sites showed no match. 1 answered only part of our search. 1 would not let us look. 1 could not be read. 1 was not searched, because our own browser was down. 1 was not searched.')
    expect(restSaid(report([refused('d')]))).toBe('1 site would not let us look.')
    expect(restSaid(report([site('b', [], { outcome: 'found' })]))).toBe('1 site showed no clear match.')
    expect(restSaid(report([site('b', [], { status: 'pending', outcome: null }), site('c', [], { status: 'pending', outcome: null })], { scan: running }))).toBe('See all 2 sites')
    expect(restSaid(report([site('a', [listing()]), site('b'), site('c')], { scan: running }))).toBe('See the 2 other sites')
    // The top of the page has said which gave no answer.
    expect([restSaid(report([site('a', [listing()]), site('b'), refused('d')]), true), restSaid(report([site('b'), refused('d')]), true), restSaid(report([site('a', [listing()]), refused('d')]), true)]).toEqual(['1 other site showed no match.', 'See all 2 sites', 'See the other site'])
    expect(restSaid(report([site('a', [listing()])]))).toBe('')
  })
  it('each stands in one group, and one with a listing in none', () => {
    const d = report([site('a', [gone()]), site('b'), refused('c'), site('d', [], { status: 'pending', outcome: null })])
    expect(rest(d).flatMap((g) => g.sites.map((s) => `${g.kind} ${s.siteId}`))).toEqual(['none b', 'refused c', 'pending d'])
  })
  it('says when they were searched, and which ones the free audit covers', () => {
    expect(searchedSaid(report([], { nextScanAt: at(32) }), NOW)).toBe('Last searched yesterday. That search covered 7 people-search sites. There are others. We search again after Jan 1.')
    expect(searchedSaid(report([], { nextScanAt: at(32) }), NOW, true)).toBe('Last searched yesterday. That search covered 7 people-search sites. There are others.')
    expect(searchedSaid(report([], { scan: { ...scan, status: 'failed' } }), NOW)).toBe('The last search, yesterday, broke off before it was finished.')
    expect(searchedSaid(report([], { scan: running }), NOW)).toBe('')
  })
  it('counts how they answered, refusals too, and does not blame them for our own outage', () => {
    const t = { sites: 7, found: 1, possible: 1, notFound: 1, optedOut: 0, answered: 3, humanCheck: 2, turnedAway: 1, couldNotRead: 1, notSearched: 0 }
    expect(answersSaid(t)).toBe('3 of 7 sites answered. 2 asked for a human check, 1 turned us away and 1 could not be read.')
    expect(answersSaid({ ...t, answered: 7, humanCheck: 0, turnedAway: 0, couldNotRead: 0 })).toBe('All 7 sites answered.')
    expect(answersSaid({ ...t, answered: 0, humanCheck: 0, turnedAway: 0, couldNotRead: 0, notSearched: 7 })).toBe('7 sites could not be searched, because our own browser was down.')
    expect(answersSaid({ ...t, answered: 0 })).toMatch(/^None of 4 sites answered\./)
    expect(answersSaid({ sites: 7, found: 1, possible: 0, notFound: 6, optedOut: 0 })).toBe('')
  })
  it('a listing only a search engine showed is not said to be from an earlier search of the site', () => {
    const s = { status: 'possible', outcome: 'captcha_failed', ours: false, latest: null } as const
    expect(sinceThen({ ...s, listings: [maybe({ shownBy: {} as never })] })).toBe('The site itself: asked for a human check. What is listed here comes from a search engine.')
    expect(sinceThen({ ...s, listings: [maybe()] })).toMatch(/from an earlier one\.$/)
  })
})

describe('what was done, and why', () => {
  it('is the case’s own steps, by day', () => {
    const done = [step({ id: '1', state: 'done', at: at(28, 9), what: 'Searched SiteA', result: 'It showed no match.' }), step({ id: '2', state: 'failed', at: at(26), what: 'Searched SiteB', result: null })]
    const x = about({ c: cas({ done, later: [step()] }) })
    expect(byDay(timeline(report([]), x)).map((d) => d.lines.map((l) => [l.what, l.result, l.why]))).toEqual([[['Searched SiteA.', 'It showed no match.', 'It takes some days.']], [['Searched SiteB.', null, 'It takes some days.']]])
    expect(plans(x).map((l) => l.what)).toEqual(['On Jan 1 we check whether the SiteA listing is gone.'])
  })
  it('without the investigator it comes from the searches and the listings, newest first', () => {
    const attempt = { id: 'x', label: 'Jo Sample in Reno, NV', outcome: 'blocked', ours: false, finishedAt: at(25) } as never
    expect(timeline(report([site('a', [gone()], { attempts: [attempt] })]), about()).map((l) => [l.what, l.result])).toEqual([
      ['SiteA: we opened the page again. It no longer shows you.', null],
      ['Searched SiteA for Jo Sample in Reno, NV.', 'The site did not let us in.'],
      ['SiteA: we asked the site to remove it.', null],
      ['SiteA: it was approved for removal.', null],
    ])
  })
})

describe('the example account', () => {
  const load = async (scene: string) => {
    for (const [k, v] of Object.entries({ EXPO_PUBLIC_API_MOCK: '1', EXPO_PUBLIC_MOCK_CASE: scene, EXPO_PUBLIC_MOCK_START: 'dashboard' })) vi.stubEnv(k, v)
    vi.resetModules()
    return (await import('../src/api/mock')).mockApi
  }
  const saidIn = async (scene: string) => {
    const r = await (await load(scene)).peopleSearch()
    return { r, x: about({ c: r.case ?? null, now: Date.now() }) }
  }
  it('has a scene for each way the page can look', async () => {
    const leads: Record<string, string> = {}
    for (const s of ['start', 'question', 'middle', 'none', 'gone', 'closed', 'off']) {
      const { r, x } = await saidIn(s)
      leads[s] = answer(r, x).lead
    }
    expect(leads).toEqual({
      start: 'We are looking for you on 12 sites.',
      question: 'You may be listed on Spokeo.',
      middle: 'We found you on 7 sites. 2 are gone, 3 were asked to remove you, 2 need you.',
      none: 'We did not find you on the 10 sites that answered.',
      gone: 'All 4 listings we found are gone.',
      closed: 'You may be listed on Whitepages.',
      off: 'We found you on 2 sites. 1 is gone, 1 needs you.',
    })
  }, 20_000)
  it('in the middle there is one question, one detail and one step, and each card is on the dashboard too', async () => {
    const api = await load('middle')
    const r = await api.peopleSearch()
    expect(asks(r, r.case!).map((a) => a.kind)).toEqual(['question', 'detail', 'step'])
    expect((await api.dashboard()).tasks.map((t) => t.id)).toEqual(expect.arrayContaining(r.case!.cards.map((c) => c.taskId)))
  })

  let api: typeof import('../src/api/mock').mockApi
  beforeAll(async () => {
    api = await load('closed')
  })
  it('a pasted address closes the card that asked for it', async () => {
    const card = (await api.peopleSearch()).case!.cards.find((c) => c.kind === 'search')!
    await expect(api.pasteListing(card.taskId, 'https://example.com/x')).rejects.toThrow(/not the address of a listing on BeenVerified/)
    await api.pasteListing(card.taskId, 'https://www.beenverified.com/people/x')
    expect((await api.peopleSearch()).case!.cards.map((c) => c.kind)).toEqual(['web'])
  })
  it('keeps the yes or no to search engines', async () => {
    const card = (await api.peopleSearch()).case!.cards.find((c) => c.kind === 'web')!
    expect(await api.task(card.taskId)).toMatchObject({ title: 'May we search Google and Startpage for you?', status: 'open' })
    expect((await api.peopleSearch()).case!.web!.answer).toBeNull()
    await api.saveSearchHints({ webSearch: false })
    const { web, cards } = (await api.peopleSearch()).case!
    expect([web!.answer, cards.some((c) => c.kind === 'web')]).toEqual([false, false])
  })
})
