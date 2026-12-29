// The people-search report for the mock API (EXPO_PUBLIC_API_MOCK=1): a scan of the catalog's sites with one sure
// listing, one possible, one waiting for a birth year (MyLife's opt-out requires it), and one each that shows no match,
// asks for a human check, turns the search away and cannot be read, so every state of the report can be seen without a
// server. What the sites are made to say here is invented.

import type { ListingStatus, PeopleSearchAttempt, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow, SearchHintsInput, SearchOutcome, Task, WantsFirst } from '@sepia/contracts'
import { missingBirthDetail, nameParts, type BirthDetail } from '@sepia/core'
import { FIELDS } from '../privacy/fields'
import { config } from '../lib/config'
import { mockCaseNow, mockCaseTasks, mockCloseCaseTask, mockFacts, mockFormDone, mockSaveWeb, mockShownBy, MYLIFE_TASK } from './mock-case'

export const MOCK_SCREENSHOT = 'mock-asset://form-confirmation'
/** The page a site showed for a search. */
export const MOCK_SEARCH_PAGE = 'mock-asset://search-page'

const HOUR = 3_600_000
const DAY = 24 * HOUR

const SITES: { siteId: string; name: string; domain: string; searchable: boolean; manual: boolean }[] = [
  { siteId: 'spokeo', name: 'Spokeo', domain: 'spokeo.com', searchable: true, manual: false },
  { siteId: 'mylife', name: 'MyLife', domain: 'mylife.com', searchable: true, manual: false },
  { siteId: 'searchpeoplefree', name: 'SearchPeopleFree', domain: 'searchpeoplefree.com', searchable: true, manual: false },
  { siteId: 'checkpeople', name: 'CheckPeople', domain: 'checkpeople.com', searchable: true, manual: false },
  { siteId: 'advancedbackgroundchecks', name: 'AdvancedBackgroundChecks', domain: 'advancedbackgroundchecks.com', searchable: false, manual: false },
  { siteId: 'peoplesearchnow', name: 'PeopleSearchNow', domain: 'peoplesearchnow.com', searchable: true, manual: false },
  { siteId: 'usphonebook', name: 'US Phone Book', domain: 'usphonebook.com', searchable: true, manual: false },
  { siteId: 'clustal', name: 'Clustal', domain: 'clustal.org', searchable: true, manual: false },
  { siteId: '411', name: '411.com', domain: '411.com', searchable: true, manual: true },
  { siteId: 'whitepages', name: 'Whitepages', domain: 'whitepages.com', searchable: false, manual: true },
  { siteId: 'beenverified', name: 'BeenVerified', domain: 'beenverified.com', searchable: false, manual: false },
]

/** With the investigator on, sites that do not let us look were asked too, and two more have a removal under way. */
if (config.mockCase) {
  for (const s of SITES) if (['whitepages', 'beenverified', 'advancedbackgroundchecks'].includes(s.siteId)) s.searchable = true
  SITES.splice(7, 0, { siteId: 'peoplefinders', name: 'PeopleFinders', domain: 'peoplefinders.com', searchable: true, manual: false })
}

/** As in the catalog (packages/broker-data): MyLife's opt-out will not go through without a birth year. */
const MYLIFE = { formRequires: ['birthYear'] as const }

interface MockPsState {
  /** When the last scan started; null until the first one (a brand-new account has no results to show yet). */
  scannedAt: number | null
  answers: Record<string, 'yes' | 'no'>
  hints: SearchHintsInput
  /** The MyLife hand-off was answered "I did it". */
  mylifeDone: boolean
}

const state: MockPsState = {
  scannedAt: config.mockStart === 'dashboard' ? Date.now() - 2 * DAY : null,
  answers: {},
  // Their birth year is known, except in the middle, where a site waits for it.
  hints: config.mockCase && config.mockCase !== 'middle' ? { birthYear: new Date().getFullYear() - 38 } : {},
  mylifeDone: false,
}

/** A mock scan takes a few seconds, so the "searching…" state can be seen. In the middle of a case it stands still for long enough to look at. */
let scanMs = config.mockCase === 'middle' ? 15 * 60_000 : config.mockCase ? 60_000 : 7000
if (config.mockCase === 'start') state.scannedAt = Date.now()
if (config.mockCase === 'middle') state.scannedAt = Date.now() - 0.75 * scanMs
/** What is stored about somebody stays on the page while the sites are searched again. */
const known = config.mockStart === 'dashboard' && config.mockCase !== 'start'

/** MyLife's approved listing waits on the birth year until it is given. */
const mylifeNeeds = (): BirthDetail | null => (state.mylifeDone ? null : missingBirthDetail(MYLIFE, state.hints))

/** Asked to remove it, and a later scan read its page: gone. */
const GONE = new Set(['mock-lst-0004'])

/** How the searches of each site end, in order. A page that could not be read is tried a second time. */
const OUTCOMES: Record<string, SearchOutcome[]> = {
  spokeo: ['found'],
  mylife: ['found'],
  searchpeoplefree: ['found'],
  checkpeople: ['none'],
  peoplesearchnow: config.mockStart === 'dashboard' ? ['failed', 'none'] : ['failed', 'failed'],
  usphonebook: ['blocked'],
  clustal: ['none'],
  '411': ['captcha_failed'],
  ...(config.mockCase ? { whitepages: ['captcha_failed'], beenverified: ['blocked'], advancedbackgroundchecks: ['found'], peoplefinders: ['found'] } : null),
  ...(config.mockCase === 'middle' ? { checkpeople: ['blocked'], peoplesearchnow: ['none'] } : null),
  ...(config.mockCase === 'question' ? { mylife: ['none'], searchpeoplefree: ['none'], peoplefinders: ['none'], advancedbackgroundchecks: ['none'], usphonebook: ['none'] } : null),
  ...(config.mockCase === 'none' ? { spokeo: ['none'], mylife: ['none'], searchpeoplefree: ['none'], peoplefinders: ['none'], advancedbackgroundchecks: ['none'], usphonebook: ['none'], '411': ['none'] } : null),
  ...(config.mockCase === 'gone' ? { spokeo: ['none'], mylife: ['none'], searchpeoplefree: ['none'], peoplefinders: ['none'], advancedbackgroundchecks: ['none'], usphonebook: ['none'], peoplesearchnow: ['none'], checkpeople: ['blocked'] } : null),
  ...(config.mockCase === 'closed' ? { spokeo: ['captcha_failed'], mylife: ['blocked'], searchpeoplefree: ['none'], checkpeople: ['captcha_failed'], advancedbackgroundchecks: ['blocked'], peoplesearchnow: ['failed', 'failed'], peoplefinders: ['none'] } : null),
}

const NOTES: Partial<Record<SearchOutcome, string>> = {
  none: 'The site showed no match for this search. That does not prove you are not listed.',
  captcha_failed: 'A human check stopped the search. Sepia does not get around those.',
  blocked: 'The site refused to let us look. That says nothing about whether it lists you.',
  failed: 'The site could not be read this time. That says nothing about whether it lists you.',
}

/** As the server searches: first and last name, without the middle name. */
const searchedAs = (legalName: string): string => {
  const typed = nameParts(legalName)?.typed
  return typed ? `${typed.first} ${typed.last}` : legalName
}

/** One site that lets us in and wants something first. */
const wantsOf = (siteId: string, outcome: SearchOutcome): WantsFirst | null => (siteId === 'advancedbackgroundchecks' && outcome === 'blocked' ? 'wants_agreement' : null)

function attempts(siteId: string, domain: string, name: string, place: string, at: number): PeopleSearchAttempt[] {
  const said: Record<SearchOutcome, [title: string, answer: string | null]> = {
    found: [`${name} | People search`, `We found 3 people named ${name}`],
    none: ['Search results', `We could not find anyone named ${name}.`],
    captcha_failed: ['Just a moment...', 'Verify you are human by completing the action below.'],
    blocked: ['Access denied', 'You do not have access to this page.'],
    failed: ['People search', null],
  }
  return (OUTCOMES[siteId] ?? []).map((outcome, i) => {
    const startedAt = at + i * 40_000
    return {
      id: `mock-att-${siteId}-${i + 1}`,
      label: `${name} in ${place}`,
      outcome,
      reached: true,
      ours: false,
      startUrl: `https://www.${domain}/`,
      finalUrl: outcome === 'captcha_failed' ? `https://www.${domain}/` : `https://www.${domain}/search?name=${encodeURIComponent(name)}&place=${encodeURIComponent(place)}`,
      pageTitle: said[outcome][0],
      searchedName: name,
      nameSent: outcome !== 'captcha_failed',
      why: outcome === 'failed' ? ('no_answer' as const) : wantsOf(siteId, outcome),
      httpStatus: outcome === 'blocked' && !wantsOf(siteId, outcome) ? 403 : 200,
      searchedPlace: outcome === 'captcha_failed' ? null : place,
      startedAt,
      finishedAt: startedAt + 14_000,
      answer: said[outcome][1],
      browser: 'agentcore',
      screenshotUrl: MOCK_SEARCH_PAGE,
      screenshotSha256: '3f5a'.repeat(16),
    }
  })
}

function listing(id: string, siteId: string, verdict: 'match' | 'possible', name: string, city: string, age: number, reasons: string[], approved = false): PeopleSearchListing {
  const answer = state.answers[id] ?? (approved ? 'yes' : undefined)
  const needs = siteId === 'mylife' && answer === 'yes' ? mylifeNeeds() : null
  const status: ListingStatus = GONE.has(id) ? 'removed' : answer === 'no' ? 'rejected' : needs ? 'manual' : siteId === 'mylife' && state.mylifeDone ? 'submitted' : answer === 'yes' ? 'submitted' : 'found'
  const at = state.scannedAt ?? Date.now()
  return {
    id,
    siteId,
    listingUrl: `https://www.${siteId}.com/${name.replace(/\s+/g, '-')}/${city.replace(/[,\s]+/g, '-')}/p${id.slice(-4)}`,
    name,
    age,
    locations: [city],
    relatives: [],
    verdict,
    reasons,
    status,
    needs,
    screenshotUrl: MOCK_SEARCH_PAGE,
    firstSeenAt: GONE.has(id) ? Date.now() - 10 * DAY : at,
    lastSeenAt: GONE.has(id) ? Date.now() - 9 * DAY : at,
    approvedAt: GONE.has(id) ? Date.now() - 9 * DAY - HOUR : answer === 'yes' ? at + HOUR : null,
    askedAt: GONE.has(id) ? Date.now() - 9 * DAY : answer === 'yes' && !needs ? Date.now() : null,
    ...(GONE.has(id) ? { removedAt: Date.now() - DAY, gone: 'page' as const } : null),
    // The proof of an opt-out: what was sent, when, and a screenshot of the site's confirmation page.
    optOut: answer === 'yes' && !needs ? { at: GONE.has(id) ? Date.now() - 9 * DAY : Date.now(), outcome: 'submitted', notes: 'Submitted the site’s opt-out for this listing. The site showed a confirmation page.', screenshotUrl: MOCK_SCREENSHOT, dryRun: false } : null,
    check: GONE.has(id) ? { verdict: 'gone', startedAt: Date.now() - DAY - 12_000, finishedAt: Date.now() - DAY, finalUrl: `https://www.${siteId}.example/removed`, answer: 'This record is no longer available.', screenshotUrl: MOCK_SEARCH_PAGE, screenshotSha256: '7c1e'.repeat(16) } : null,
  }
}

export function mockPeopleSearchReport(legalName: string | null, city: string | null, region: string | null): PeopleSearchReport {
  const name = legalName || 'Jordan Testperson'
  const where = `${city || 'Oakland'}, ${region || 'CA'}`
  const searchable = SITES.filter((x) => x.searchable).length
  const elapsed = state.scannedAt == null ? 0 : Date.now() - state.scannedAt
  const running = state.scannedAt != null && elapsed < scanMs
  const searched = state.scannedAt == null ? 0 : running ? Math.min(searchable - 1, Math.floor((elapsed / scanMs) * searchable)) : searchable
  const all: Record<string, PeopleSearchListing[]> = {
    spokeo: [listing('mock-lst-0001', 'spokeo', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`])],
    searchpeoplefree: [listing('mock-lst-0002', 'searchpeoplefree', 'possible', name, `Fresno, ${region || 'CA'}`, 41, ['Name matches.', 'Lists your state but not your city.', 'Not enough to be sure it is you.'])],
    mylife: [listing('mock-lst-0003', 'mylife', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`, 'Lists a relative you named.'], true)],
    // An established account has one that is already proven gone.
    ...(config.mockStart === 'dashboard' ? { peoplesearchnow: [listing('mock-lst-0004', 'peoplesearchnow', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`], true)] } : {}),
  }
  const shown = config.mockCase ? caseListings(all, name, where) : all
  let reached = 0
  const sites: PeopleSearchSiteRow[] = SITES.map((s) => {
    const done = s.searchable ? reached++ < searched : state.scannedAt != null && !running
    const listings = done || known ? (shown[s.siteId] ?? []).filter((l) => l.status !== 'rejected') : []
    // As the API: a listing proven gone is not where the person is listed.
    const up = listings.filter((l) => l.status !== 'removed')
    const outcome = done && s.searchable ? (OUTCOMES[s.siteId]?.at(-1) ?? null) : null
    const status: PeopleSearchSiteRow['status'] = up.some((l) => l.verdict === 'match' || l.status !== 'found') ? 'found' : up.length ? 'possible' : !done && s.searchable ? 'pending' : !s.searchable ? 'skipped' : outcome === 'found' || outcome === 'none' ? 'not_found' : 'error'
    return {
      siteId: s.siteId,
      name: s.name,
      domain: s.domain,
      status,
      note: outcome && (status === 'error' || (outcome === 'none' && !listings.length)) ? NOTES[outcome]! : status === 'not_found' ? 'None of the listings we could read is clearly you. That does not prove you are not listed.' : status === 'skipped' ? 'This site cannot be searched without an account, so it is not scanned yet.' : '',
      searchedAt: done && s.searchable ? state.scannedAt : null,
      resultsScreenshotUrl: done && s.searchable ? MOCK_SEARCH_PAGE : null,
      outcome,
      wants: outcome && wantsOf(s.siteId, outcome),
      attempts: outcome ? attempts(s.siteId, s.domain, searchedAs(name), where, state.scannedAt!) : [],
      manualOptOut: s.manual,
      optOutUrl: `https://www.${s.domain}/opt-out`,
      listings,
    }
  })
  const order = { found: 0, possible: 1, error: 2, pending: 3, not_found: 4, skipped: 5 }
  sites.sort((a, b) => order[a.status] - order[b.status])
  const listings = sites.flatMap((x) => x.listings)
  const ended = (...outcomes: SearchOutcome[]) => sites.filter((s) => s.outcome && outcomes.includes(s.outcome)).length
  return {
    mode: 'approve',
    nextScanAt: state.scannedAt == null ? null : state.scannedAt + 90 * DAY,
    scan: state.scannedAt == null ? null : { id: 'mock-scan', status: running ? 'running' : 'done', trigger: config.mockCase && config.mockCase !== 'start' ? 'scheduled' : 'audit', startedAt: state.scannedAt, finishedAt: running ? null : state.scannedAt + scanMs, sitesSearched: searched, sitesTotal: searchable },
    totals: {
      sites: sites.filter((s) => s.status !== 'skipped').length,
      found: sites.filter((s) => s.status === 'found').length,
      possible: sites.filter((s) => s.status === 'possible').length,
      notFound: sites.filter((s) => s.status === 'not_found' && !s.listings.length).length,
      removed: listings.filter((l) => l.status === 'removed').length,
      checking: listings.filter((l) => l.status === 'submitted' || l.status === 'awaiting_email' || l.status === 'opted_out').length,
      optedOut: listings.filter((l) => l.status === 'opted_out' || l.status === 'removed').length,
      answered: ended('found', 'none'),
      humanCheck: ended('captcha_failed'),
      wantsFirst: sites.filter((s) => s.wants).length,
      turnedAway: sites.filter((s) => s.outcome === 'blocked' && !s.wants).length,
      couldNotRead: ended('failed'),
    },
    sites,
    ...(config.mockCase && state.scannedAt != null ? { case: mockCaseNow({ name, where, running, scannedAt: state.scannedAt, sites }) } : null),
  }
}

/** The listings of each scene. In the middle there is one for nearly every way a removal can stand. */
function caseListings(all: Record<string, PeopleSearchListing[]>, name: string, where: string): Record<string, PeopleSearchListing[]> {
  for (const l of Object.values(all).flat()) if (l.status === 'found') Object.assign(l, { facts: mockFacts(l, where, state.hints.birthYear ?? null), relatives: l.verdict === 'match' ? ['Sam Rivera'] : [] })
  const now = Date.now()
  /** The person's own, asked for so many days ago. */
  const mine = (id: string, siteId: string, days: number | null, over: Partial<PeopleSearchListing>): PeopleSearchListing => {
    const at = now - (days ?? 2) * DAY
    return {
      ...listing(id, siteId, 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`], true),
      relatives: ['Sam Rivera'],
      firstSeenAt: at - DAY,
      lastSeenAt: at,
      approvedAt: at - 4 * HOUR,
      askedAt: days === null ? null : at,
      optOut: days === null ? null : { at, outcome: 'submitted', notes: 'Submitted the site’s opt-out for this listing. The site showed a confirmation page.', screenshotUrl: MOCK_SCREENSHOT, dryRun: false },
      ...over,
    }
  }
  const gone = (id: string, siteId: string, asked: number, read: number, how: 'page' | 'site') =>
    mine(id, siteId, asked, { status: 'removed', gone: how, removedAt: now - read * DAY, check: { verdict: 'gone', startedAt: now - read * DAY - 9_000, finishedAt: now - read * DAY, finalUrl: `https://www.${siteId}.example/removed`, answer: 'This record is no longer available.', screenshotUrl: MOCK_SEARCH_PAGE, screenshotSha256: '7c1e'.repeat(16) } })
  switch (config.mockCase) {
    case 'start':
      return { spokeo: all.spokeo!, searchpeoplefree: all.searchpeoplefree! }
    case 'question':
      return { spokeo: all.spokeo! }
    case 'gone':
      return { peoplesearchnow: [gone('mock-lst-0004', 'peoplesearchnow', 23, 12, 'site')], spokeo: [gone('mock-lst-0010', 'spokeo', 21, 9, 'site')], mylife: [gone('mock-lst-0011', 'mylife', 21, 9, 'site')], checkpeople: [gone('mock-lst-0007', 'checkpeople', 18, 6, 'page')] }
    case 'closed': {
      const shown = listing('mock-lst-0009', 'whitepages', 'possible', name, where, 38, ['Name matches.', `Lists your city (${where}).`, "Seen in a search engine only, not on the site's own page."])
      return { whitepages: [{ ...shown, shownBy: mockShownBy(name, where, (state.scannedAt ?? now) + 21 * 60_000, MOCK_SEARCH_PAGE), ...(shown.status === 'found' ? { facts: mockFacts({ verdict: 'match', age: 38, locations: [where] }, where, state.hints.birthYear ?? null) } : null) }] }
    }
    case 'middle':
      return {
        spokeo: [mine('mock-lst-0001', 'spokeo', 7, { status: 'submitted' })],
        searchpeoplefree: all.searchpeoplefree!,
        mylife: all.mylife!.map((l) => ({ ...l, firstSeenAt: now - 4 * DAY, approvedAt: now - 3 * DAY })),
        peoplefinders: [mine('mock-lst-0005', 'peoplefinders', 1, { status: 'awaiting_email' })],
        advancedbackgroundchecks: [mine('mock-lst-0008', 'advancedbackgroundchecks', 6, { status: 'submitted', gone: 'not_seen', check: { verdict: 'unreadable', startedAt: now - DAY - 9_000, finishedAt: now - DAY, finalUrl: null, answer: null, screenshotUrl: null, screenshotSha256: null } })],
        usphonebook: [mine('mock-lst-0006', 'usphonebook', null, mockFormDone() ? { status: 'submitted', askedAt: now } : { status: 'manual', needs: 'site' })],
        checkpeople: [gone('mock-lst-0007', 'checkpeople', 9, 1, 'page')],
        peoplesearchnow: [gone('mock-lst-0004', 'peoplesearchnow', 14, 2, 'site')],
      }
    default:
      return {}
  }
}

export function mockHints(): SearchHintsInput {
  return structuredClone(state.hints)
}

/** Merged like the server: omitted fields keep their value, null clears; a date of birth sets the year. */
export function mockSaveHints(input: SearchHintsInput) {
  const next: Record<string, unknown> = { ...state.hints }
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue
    if (v === null || (Array.isArray(v) && !v.length)) delete next[k]
    else next[k] = v
  }
  if (typeof input.webSearch === 'boolean') mockSaveWeb(input.webSearch)
  if (typeof next.birthDate === 'string') next.birthYear = Number(next.birthDate.slice(0, 4))
  state.hints = next as SearchHintsInput
}

/** The one "add it?" task while MyLife waits on a birth year (the server writes it from the same registry). */
export function mockPeopleSearchTasks(since: number | null, who: { legalName: string | null; city: string | null; region: string | null } | null = null): Task[] {
  const cards = config.mockCase && who ? mockCaseTasks(who.legalName || 'Jordan Testperson', `${who.city || 'Oakland'}, ${who.region || 'CA'}`).filter((t) => t.status === 'open') : []
  const needs = config.mockCase && config.mockCase !== 'middle' ? null : mylifeNeeds()
  if (!needs) return cards
  const f = FIELDS[needs]
  return [
    ...cards,
    {
      id: MYLIFE_TASK,
      ref: null,
      kind: 'add_detail',
      title: `MyLife won’t remove you without your ${needs === 'birthYear' ? 'birth year' : 'date of birth'}. Add it?`,
      body: `${f.why} ${f.storage} Add it and your agent finishes the removal, or remove the listing yourself at https://www.mylife.com/privacyrequest.`,
      options: ['I did it'],
      status: 'open',
      createdAt: (since ?? Date.now()) + 2 * DAY,
    },
  ]
}

export function mockResolvePeopleSearchTask(id: string, answer: string | undefined): Task | null {
  const card = config.mockCase ? mockCaseTasks('', ', ').find((t) => t.id === id) : undefined
  if (card && mockCloseCaseTask(id)) return { ...card, status: 'done' }
  if (id !== MYLIFE_TASK) return null
  const task = mockPeopleSearchTasks(null).find((t) => t.id === MYLIFE_TASK)
  if (answer === 'I did it') state.mylifeDone = true
  return task ? { ...task, status: 'done' } : null
}

export function mockAnswerListing(id: string, isMe: boolean) {
  state.answers[id] = isMe ? 'yes' : 'no'
}

export function mockRescan() {
  state.scannedAt = Date.now()
  if (config.mockCase) scanMs = 60_000
}
