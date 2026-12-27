// The people-search report for the mock API (EXPO_PUBLIC_API_MOCK=1): a scan of the catalog's sites with one sure
// listing, one possible, one waiting for a birth year (MyLife's opt-out requires it) and the rest not found, so every
// state of the report screen can be seen without a server.

import type { ListingStatus, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow, SearchHintsInput, Task } from '@sepia/contracts'
import { missingBirthDetail, type BirthDetail } from '@sepia/core'
import { FIELDS } from '../privacy/fields'
import { config } from '../lib/config'

export const MOCK_SCREENSHOT = 'mock-asset://form-confirmation'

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
  { siteId: '411', name: '411.com', domain: '411.com', searchable: true, manual: true },
  { siteId: 'whitepages', name: 'Whitepages', domain: 'whitepages.com', searchable: false, manual: true },
  { siteId: 'beenverified', name: 'BeenVerified', domain: 'beenverified.com', searchable: false, manual: false },
]

/** As in the catalog (packages/broker-data): MyLife's opt-out will not go through without a birth year. */
const MYLIFE = { formRequires: ['birthYear'] as const }
const MYLIFE_TASK = 'mock-task-mylife-birth-year'

interface MockPsState {
  /** When the last scan started; null until the first one (a brand-new account has no results to show yet). */
  scannedAt: number | null
  answers: Record<string, 'yes' | 'no'>
  hints: SearchHintsInput
  /** The MyLife hand-off was answered "I did it". */
  mylifeDone: boolean
}

const state: MockPsState = { scannedAt: config.mockStart === 'dashboard' ? Date.now() - 2 * DAY : null, answers: {}, hints: {}, mylifeDone: false }

/** A mock scan takes a few seconds, so the "searching…" state can be seen. */
const SCAN_MS = 7000

/** MyLife's approved listing waits on the birth year until it is given. */
const mylifeNeeds = (): BirthDetail | null => (state.mylifeDone ? null : missingBirthDetail(MYLIFE, state.hints))

/** Asked to remove it, and a later scan read its page: gone. */
const GONE = new Set(['mock-lst-0004'])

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
    screenshotUrl: MOCK_SCREENSHOT,
    firstSeenAt: at,
    lastSeenAt: at,
    // The proof of an opt-out: what was sent, when, and a screenshot of the site's confirmation page.
    optOut: answer === 'yes' && !needs ? { at: Date.now(), outcome: 'submitted', notes: 'Submitted the site’s opt-out for this listing. The site showed a confirmation page.', screenshotUrl: MOCK_SCREENSHOT, dryRun: false } : null,
  }
}

export function mockPeopleSearchReport(legalName: string | null, city: string | null, region: string | null): PeopleSearchReport {
  const name = legalName || 'Jordan Testperson'
  const where = `${city || 'Oakland'}, ${region || 'CA'}`
  const searchable = SITES.filter((x) => x.searchable).length
  const elapsed = state.scannedAt == null ? 0 : Date.now() - state.scannedAt
  const running = state.scannedAt != null && elapsed < SCAN_MS
  const searched = state.scannedAt == null ? 0 : running ? Math.min(searchable - 1, Math.floor((elapsed / SCAN_MS) * searchable)) : searchable
  const all: Record<string, PeopleSearchListing[]> = {
    spokeo: [listing('mock-lst-0001', 'spokeo', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`, 'Age 38 fits your birth year.'])],
    searchpeoplefree: [listing('mock-lst-0002', 'searchpeoplefree', 'possible', name, `Fresno, ${region || 'CA'}`, 41, ['Name matches.', 'Lists your state but not your city.', 'Not enough to be sure it is you.'])],
    mylife: [listing('mock-lst-0003', 'mylife', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`, 'Lists a relative you named.'], true)],
    // An established account has one that is already proven gone.
    ...(config.mockStart === 'dashboard' ? { peoplesearchnow: [listing('mock-lst-0004', 'peoplesearchnow', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`], true)] } : {}),
  }
  let reached = 0
  const sites: PeopleSearchSiteRow[] = SITES.map((s) => {
    const done = s.searchable ? reached++ < searched : state.scannedAt != null && !running
    const listings = done ? (all[s.siteId] ?? []).filter((l) => l.status !== 'rejected') : []
    // As the API: a listing proven gone is not where the person is listed.
    const up = listings.filter((l) => l.status !== 'removed')
    const status: PeopleSearchSiteRow['status'] = !done && s.searchable ? 'pending' : up.some((l) => l.verdict === 'match' || l.status !== 'found') ? 'found' : up.length ? 'possible' : s.searchable ? 'not_found' : 'skipped'
    return {
      siteId: s.siteId,
      name: s.name,
      domain: s.domain,
      status,
      note: status === 'not_found' ? 'None of the listings we could read is clearly you. That does not prove you are not listed.' : status === 'skipped' ? 'This site cannot be searched without an account, so it is not scanned yet.' : '',
      searchedAt: done && s.searchable ? state.scannedAt : null,
      resultsScreenshotUrl: done && s.searchable ? MOCK_SCREENSHOT : null,
      manualOptOut: s.manual,
      optOutUrl: `https://www.${s.domain}/opt-out`,
      listings,
    }
  })
  const order = { found: 0, possible: 1, error: 2, pending: 3, not_found: 4, skipped: 5 }
  sites.sort((a, b) => order[a.status] - order[b.status])
  const listings = sites.flatMap((x) => x.listings)
  return {
    mode: 'approve',
    nextScanAt: state.scannedAt == null ? null : state.scannedAt + 90 * DAY,
    scan: state.scannedAt == null ? null : { id: 'mock-scan', status: running ? 'running' : 'done', trigger: 'audit', startedAt: state.scannedAt, finishedAt: running ? null : state.scannedAt + SCAN_MS, sitesSearched: searched, sitesTotal: searchable },
    totals: {
      sites: sites.filter((s) => s.status !== 'skipped').length,
      found: sites.filter((s) => s.status === 'found').length,
      possible: sites.filter((s) => s.status === 'possible').length,
      notFound: sites.filter((s) => s.status === 'not_found' && !s.listings.length).length,
      removed: listings.filter((l) => l.status === 'removed').length,
      checking: listings.filter((l) => l.status === 'submitted' || l.status === 'awaiting_email' || l.status === 'opted_out').length,
      optedOut: listings.filter((l) => l.status === 'opted_out' || l.status === 'removed').length,
    },
    sites,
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
  if (typeof next.birthDate === 'string') next.birthYear = Number(next.birthDate.slice(0, 4))
  state.hints = next as SearchHintsInput
}

/** The one "add it?" task while MyLife waits on a birth year (the server writes it from the same registry). */
export function mockPeopleSearchTasks(since: number | null): Task[] {
  const needs = mylifeNeeds()
  if (!needs) return []
  const f = FIELDS[needs]
  return [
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
  if (id !== MYLIFE_TASK) return null
  const [task] = mockPeopleSearchTasks(null)
  if (answer === 'I did it') state.mylifeDone = true
  return task ? { ...task, status: 'done' } : null
}

export function mockAnswerListing(id: string, isMe: boolean) {
  state.answers[id] = isMe ? 'yes' : 'no'
}

export function mockRescan() {
  state.scannedAt = Date.now()
}
