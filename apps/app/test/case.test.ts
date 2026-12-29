// What the people-search page says (src/lib/case.ts), in every case the report can be in. Times are built from local ones, so this
// holds in every time zone.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { LISTING_STATUSES, type CaseCard, type CaseNow, type CaseStep, type ListingNeeds, type PeopleSearchListing, type PeopleSearchReport, type PeopleSearchSiteRow } from '@sepia/contracts'
import { answersSaid, asks, handOver, live, provenGone, rows, stands, webWords, type About, type Place } from '../src/lib/case'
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
  it('hands a step over in one line, and leaves the rest to the card', () => {
    expect(handOver({ kind: 'search' }, 'SiteA')).toMatch(/^SiteA does not let our browser in.*tell us what you see/)
    expect(handOver({ kind: 'form' }, 'SiteA')).toMatch(/copy in what is below.*not your own/)
    expect(handOver({ kind: 'other' }, 'SiteA')).toBeNull()
  })
  it('says of search engines what they are told, and where to turn them off', () => {
    const { short, text } = webWords({ engines: ['Google', 'Startpage'] }, null)
    expect(short).toBe('We also search Google and Startpage for you: they see your name and, where it helps, your cities, your age and the relatives you name, and you can turn that off under Information.')
    expect(text).toBe('They can show your listings on sites that do not let us look. They see your name and, where it helps, your cities, your age and the relatives you named. We never give them a phone number or an email address.')
    expect(webWords({ engines: ['Google'] }, 'Maya')).toEqual({ short: expect.stringMatching(/^We also search Google for Maya: it sees Maya's name.*their cities, their age/), text: expect.stringMatching(/^It can show Maya's listings.*their cities, their age/) })
  })
  it('counts what sites did instead of answering by group', () => {
    const t = { sites: 9, found: 0, possible: 0, notFound: 0, optedOut: 0, answered: 3, humanCheck: 2, wantsFirst: 1, turnedAway: 1, couldNotRead: 0 }
    expect(answersSaid(t)).toBe('3 of 7 sites answered. 2 asked for a human check, 1 wants something first and 1 refused to let us look.')
    expect(answersSaid({ ...t, wantsFirst: 2 })).toContain('2 want something first')
  })
  it('the answer about search engines is not a detail that tells namesakes apart', () => {
    expect(hasDetails({ webSearch: false })).toBe(false)
    expect(hasDetails({ sameNameRelative: { has: true } })).toBe(true)
  })
})

describe('the other sites', () => {
  it('a listing only a search engine showed is not said to be from an earlier search of the site', () => {
    const s = { status: 'possible', outcome: 'captcha_failed', ours: false, latest: null } as const
    expect(sinceThen({ ...s, listings: [maybe({ shownBy: {} as never })] })).toBe('The site itself: asked for a human check. What is listed here comes from a search engine.')
    expect(sinceThen({ ...s, listings: [maybe()] })).toMatch(/from an earlier one\.$/)
  })
})

describe('the example account', () => {
  const load = async (scene: string) => {
    for (const [k, v] of Object.entries({ EXPO_PUBLIC_API_MOCK: '1', EXPO_PUBLIC_MOCK_CASE: scene, EXPO_PUBLIC_MOCK_START: 'dashboard' })) vi.stubEnv(k, v)
    vi.resetModules()
    return (await import('../src/api/mock')).mockApi
  }
  it('searches the sites the audit reads and those the investigator adds, and counts who answered', async () => {
    const sitesIn = async (scene: string) => (await (await load(scene)).peopleSearch()).sites
    expect((await sitesIn('start'))).toHaveLength(12)
    expect((await sitesIn('none')).filter((s) => s.status === 'not_found')).toHaveLength(10)
  })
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
    expect((await api.peopleSearch()).case!.cards).toEqual([])
  })
  it('no card asks about search engines: they are on, and a no is kept', async () => {
    const { web, cards } = (await api.peopleSearch()).case!
    expect([web, cards.map((c) => c.kind)]).toEqual([{ engines: ['Google', 'Startpage'], answer: true }, []])
    await api.saveSearchHints({ webSearch: false })
    expect((await api.peopleSearch()).case!.web!.answer).toBe(false)
  })
})
