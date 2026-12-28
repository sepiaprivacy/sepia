// The investigator's case on the people-search page: what it says is worked out apart from the drawing.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { CaseNow, CaseStep, PeopleSearchListing, PeopleSearchReport } from '@sepia/contracts'
import { caseLine, factRows, firstQuestion, removalSteps } from '../src/lib/case'
import { sinceThen } from '../src/lib/search-proof'
import { hasDetails } from '../src/lib/words'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-sharing', () => ({}))
vi.mock('../src/lib/storage', () => ({ kv: { get: async () => null, set: async () => {}, remove: async () => {} } }))
vi.mock('../src/lib/files', () => ({ deliverText: async () => ({}) }))

const AT = new Date(2026, 0, 12, 12).getTime()
const step = (over: Partial<CaseStep>): CaseStep => ({ id: 's', kind: 'recheck', siteId: 'a', listingId: 'l', what: 'Look whether the A listing is gone', why: null, chosenBy: 'lead', state: 'later', at: AT, result: null, ...over })
const none = { now: [], later: [] }
const listing = (over: Partial<PeopleSearchListing> = {}) => ({ id: 'l', status: 'submitted', optOut: { at: AT, outcome: 'submitted', notes: '', screenshotUrl: null, dryRun: false }, check: null, gone: null, removedAt: null, verdict: 'match', ...over }) as PeopleSearchListing
const site = { name: 'SiteA', searchedAt: AT }
const states = (l: PeopleSearchListing, c: Pick<CaseNow, 'now' | 'later'> = none) => removalSteps(l, site, c, null)!.map((s) => `${s.state}: ${s.label}`)

describe('right now', () => {
  it('names the day when there is nothing to do before it, and says who waits for whom', () => {
    expect(caseLine({ state: 'quiet', later: [step({})] }, null)).toBe('Nothing to do before Jan 12.')
    expect(caseLine({ state: 'quiet', later: [] }, null)).toBe('Nothing to do right now.')
    expect(caseLine({ state: 'needs_you', later: [] }, null)).toBe('Waiting for your answer.')
    expect(caseLine({ state: 'paused', later: [] }, 'Maya')).toBe('Paused. Nothing is searched or sent for Maya.')
  })
})

describe('the one question', () => {
  const l = (id: string, verdict: string, status = 'found') => ({ id, verdict, status }) as PeopleSearchListing
  const d = (...lists: PeopleSearchListing[][]) => ({ sites: lists.map((listings, i) => ({ siteId: `s${i}`, listings })) }) as unknown as PeopleSearchReport
  it('is a listing that fits before one that may, and counts the rest', () => {
    expect(firstQuestion(d([l('a', 'possible')], [l('b', 'match', 'submitted'), l('c', 'match')], [l('d', 'possible')]))).toMatchObject({ listing: { id: 'c' }, more: 2 })
    expect(firstQuestion(d([l('a', 'possible')]))).toMatchObject({ listing: { id: 'a' }, more: 0 })
    expect(firstQuestion(d([l('a', 'match', 'removed')]))).toBeNull()
  })
  it('puts what does not fit first, and never calls a hint a fit', () => {
    const rows = factRows([
      { kind: 'name', effect: 'agrees', ours: 'Q T', shown: 'Q T' },
      { kind: 'region', effect: 'hint', ours: 'NV', shown: 'Elko, NV' },
      { kind: 'relative', effect: 'agrees', ours: 'Orla T', shown: 'Orla T' },
      { kind: 'age', effect: 'conflicts', ours: '1980', shown: '71' },
    ])
    expect(rows.map((r) => [r.label, r.shown, r.says, r.fits])).toEqual([
      ['Age', '71', 'You told us born in 1980', false],
      ['Relative', 'Orla T', 'Fits what you told us', true],
      ['State', 'Elko, NV', 'The same state, another city', null],
    ])
  })
})

describe('how far a removal has come', () => {
  it('sent is not gone, and that page is not the whole site', () => {
    expect(states(listing())).toEqual(['done: You said it is you', 'done: Removal asked for', 'next: See whether its page is gone', 'next: No longer found on SiteA'])
    expect(states(listing({ status: 'removed', gone: 'page', removedAt: AT }))).toEqual(['done: You said it is you', 'done: Removal asked for', 'done: Its page no longer shows you', 'next: No longer found on SiteA'])
    expect(states(listing({ status: 'removed', gone: 'site', removedAt: AT })).at(-1)).toBe('done: No longer found on SiteA')
  })
  it('says when we look again, that the site did not let us look, and what waits for its email', () => {
    const later = { now: [], later: [step({})] }
    expect(removalSteps(listing(), site, later, null)![2]!.detail).toBe('On Jan 12')
    expect(removalSteps(listing({ gone: 'not_seen' }), site, later, null)![2]).toMatchObject({ state: 'now', detail: 'The site did not let us look. We try again on Jan 12' })
    expect(states(listing({ status: 'awaiting_email' }))).toContain('now: The site mails a link to confirm')
    expect(states(listing({ status: 'opted_out' }))).toContain('done: The site confirmed the request')
  })
  it('promises no date for a form nothing has planned, and has no steps for what is not being removed', () => {
    expect(removalSteps(listing({ status: 'confirmed', optOut: null }), site, none, 'Maya')!.slice(0, 2)).toEqual([{ label: 'You said it is Maya', detail: null, state: 'done' }, { label: 'Ask the site to remove it', detail: null, state: 'next' }])
    for (const status of ['found', 'rejected', 'manual', 'failed', 'id_refused'] as const) expect(removalSteps(listing({ status }), site, none, null)).toBeNull()
  })
})

it('a listing only a search engine showed is not said to be from an earlier search of the site', () => {
  const s = { status: 'possible', outcome: 'captcha_failed', ours: false, latest: null } as const
  expect(sinceThen({ ...s, listings: [listing({ status: 'found', shownBy: {} as never })] })).toBe('The site itself: asked for a human check. What is listed here comes from a search engine.')
  expect(sinceThen({ ...s, listings: [listing({ status: 'found' })] })).toMatch(/from an earlier one\.$/)
})

it('the answer about search engines is not a detail that tells namesakes apart', () => {
  expect(hasDetails({ webSearch: false })).toBe(false)
  expect(hasDetails({ sameNameRelative: { has: true } })).toBe(true)
})

describe('the example account with the investigator on', () => {
  let api: typeof import('../src/api/mock').mockApi
  beforeAll(async () => {
    for (const k of ['EXPO_PUBLIC_API_MOCK', 'EXPO_PUBLIC_MOCK_CASE']) vi.stubEnv(k, '1')
    vi.stubEnv('EXPO_PUBLIC_MOCK_START', 'dashboard')
    vi.resetModules()
    api = (await import('../src/api/mock')).mockApi
  })
  it('its cards are on the dashboard and in the case, and a pasted address closes one', async () => {
    const r = await api.peopleSearch()
    const [search, form] = r.case!.cards
    expect((await api.dashboard()).tasks.map((t) => t.id)).toEqual(expect.arrayContaining([search!.taskId, form!.taskId]))
    await expect(api.pasteListing(search!.taskId, 'https://example.com/x')).rejects.toThrow(/not the address of a listing on BeenVerified/)
    await api.pasteListing(search!.taskId, 'https://www.beenverified.com/people/x')
    expect((await api.peopleSearch()).case!.cards.map((c) => c.taskId)).toEqual([form!.taskId, 'mock-task-web'])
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
