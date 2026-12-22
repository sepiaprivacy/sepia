// The people-search report for the mock API (EXPO_PUBLIC_API_MOCK=1): a scan of the catalog's sites with one sure
// listing, one possible, one waiting for a birth year (MyLife's opt-out requires it) and the rest not found, so every
// state of the report screen can be seen without a server.

import type { ListingStatus, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow, SearchHintsInput, Task } from '@sepia/contracts'
import { missingBirthDetail, type BirthDetail } from '@sepia/core'
import { FIELDS } from '../privacy/fields'
import { MOCK_SCREENSHOT } from './mock'

const HOUR = 3_600_000
const DAY = 24 * HOUR

const SITES: { siteId: string; name: string; domain: string; searchable: boolean; manual: boolean }[] = [
  { siteId: 'spokeo', name: 'Spokeo', domain: 'spokeo.com', searchable: true, manual: false },
  { siteId: 'searchpeoplefree', name: 'SearchPeopleFree', domain: 'searchpeoplefree.com', searchable: true, manual: false },
  { siteId: 'checkpeople', name: 'CheckPeople', domain: 'checkpeople.com', searchable: true, manual: false },
  { siteId: 'advancedbackgroundchecks', name: 'AdvancedBackgroundChecks', domain: 'advancedbackgroundchecks.com', searchable: true, manual: false },
  { siteId: 'peoplesearchnow', name: 'PeopleSearchNow', domain: 'peoplesearchnow.com', searchable: true, manual: false },
  { siteId: 'usphonebook', name: 'US Phone Book', domain: 'usphonebook.com', searchable: true, manual: false },
  { siteId: '411', name: '411.com', domain: '411.com', searchable: true, manual: true },
  { siteId: 'whitepages', name: 'Whitepages', domain: 'whitepages.com', searchable: false, manual: true },
  { siteId: 'beenverified', name: 'BeenVerified', domain: 'beenverified.com', searchable: false, manual: false },
  { siteId: 'mylife', name: 'MyLife', domain: 'mylife.com', searchable: false, manual: false },
]

/** As in the catalog (packages/broker-data): MyLife's opt-out will not go through without a birth year. */
const MYLIFE = { formRequires: ['birthYear'] as const }
const MYLIFE_TASK = 'mock-task-mylife-birth-year'

interface MockPsState {
  scannedAt: number
  answers: Record<string, 'yes' | 'no'>
  hints: SearchHintsInput
  /** The MyLife hand-off was answered "I did it". */
  mylifeDone: boolean
}

const state: MockPsState = { scannedAt: Date.now() - 2 * DAY, answers: {}, hints: {}, mylifeDone: false }

/** MyLife's approved listing waits on the birth year until it is given. */
const mylifeNeeds = (): BirthDetail | null => (state.mylifeDone ? null : missingBirthDetail(MYLIFE, state.hints))

function listing(id: string, siteId: string, verdict: 'match' | 'possible', name: string, city: string, age: number, reasons: string[], approved = false): PeopleSearchListing {
  const answer = state.answers[id] ?? (approved ? 'yes' : undefined)
  const needs = siteId === 'mylife' && answer === 'yes' ? mylifeNeeds() : null
  const status: ListingStatus = answer === 'no' ? 'rejected' : needs ? 'manual' : siteId === 'mylife' && state.mylifeDone ? 'submitted' : answer === 'yes' ? 'confirmed' : 'found'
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
    firstSeenAt: state.scannedAt,
    lastSeenAt: state.scannedAt,
    optOut: answer === 'yes' && !needs ? { at: Date.now(), outcome: 'blocked', notes: 'Dry run: would submit the site’s opt-out for this listing with your name, location and your Sepia mailbox. Nothing was submitted.', screenshotUrl: null, dryRun: true } : null,
  }
}

export function mockPeopleSearchReport(legalName: string | null, city: string | null, region: string | null): PeopleSearchReport {
  const name = legalName || 'Jordan Testperson'
  const where = `${city || 'Oakland'}, ${region || 'CA'}`
  const found: Record<string, PeopleSearchListing[]> = {
    spokeo: [listing('mock-lst-0001', 'spokeo', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`, 'Age 38 fits your birth year.'])],
    searchpeoplefree: [listing('mock-lst-0002', 'searchpeoplefree', 'possible', name, `Fresno, ${region || 'CA'}`, 41, ['Name matches.', 'Lists your state but not your city.', 'Not enough to be sure it is you.'])],
    mylife: [listing('mock-lst-0003', 'mylife', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`, 'Lists a relative you named.'], true)],
  }
  const sites: PeopleSearchSiteRow[] = SITES.map((s) => {
    const listings = (found[s.siteId] ?? []).filter((l) => l.status !== 'rejected')
    const status: PeopleSearchSiteRow['status'] = listings.some((l) => l.verdict === 'match' || l.status === 'confirmed') ? 'found' : listings.length ? 'possible' : s.searchable ? 'not_found' : 'skipped'
    return {
      siteId: s.siteId,
      name: s.name,
      domain: s.domain,
      status,
      note: status === 'not_found' ? 'None of the listings we could read is clearly you. That does not prove you are not listed.' : status === 'skipped' ? 'This site cannot be searched without an account, so it is not scanned yet.' : '',
      searchedAt: s.searchable ? state.scannedAt : null,
      resultsScreenshotUrl: s.searchable ? MOCK_SCREENSHOT : null,
      manualOptOut: s.manual,
      optOutUrl: `https://www.${s.domain}/opt-out`,
      listings,
    }
  })
  const order = { found: 0, possible: 1, error: 2, pending: 3, not_found: 4, skipped: 5 }
  sites.sort((a, b) => order[a.status] - order[b.status])
  return {
    mode: 'dry_run',
    nextScanAt: state.scannedAt + 30 * DAY,
    scan: { id: 'mock-scan', status: 'done', trigger: 'scheduled', startedAt: state.scannedAt, finishedAt: state.scannedAt + 6 * 60_000, sitesSearched: 7, sitesTotal: 7 },
    totals: {
      sites: sites.filter((s) => s.status !== 'skipped').length,
      found: sites.filter((s) => s.status === 'found').length,
      possible: sites.filter((s) => s.status === 'possible').length,
      notFound: sites.filter((s) => s.status === 'not_found').length,
      optedOut: 0,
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
