// The people-search report for the mock API (EXPO_PUBLIC_API_MOCK=1): a scan of the catalog's sites with one sure
// listing, one possible and the rest not found, so every state of the report screen can be seen without a server.

import type { ListingStatus, PeopleSearchListing, PeopleSearchReport, PeopleSearchSiteRow } from '@sepia/contracts'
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
]

interface MockPsState {
  scannedAt: number
  answers: Record<string, 'yes' | 'no'>
}

const state: MockPsState = { scannedAt: Date.now() - 2 * DAY, answers: {} }

function listing(id: string, siteId: string, verdict: 'match' | 'possible', name: string, city: string, age: number, reasons: string[]): PeopleSearchListing {
  const answer = state.answers[id]
  const status: ListingStatus = answer === 'no' ? 'rejected' : answer === 'yes' ? 'confirmed' : 'found'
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
    needs: null,
    screenshotUrl: MOCK_SCREENSHOT,
    firstSeenAt: state.scannedAt,
    lastSeenAt: state.scannedAt,
    optOut: answer === 'yes' ? { at: Date.now(), outcome: 'blocked', notes: 'Dry run: would submit the site’s opt-out for this listing with your name, location and your Sepia mailbox. Nothing was submitted.', screenshotUrl: null, dryRun: true } : null,
  }
}

export function mockPeopleSearchReport(legalName: string | null, city: string | null, region: string | null): PeopleSearchReport {
  const name = legalName || 'Jordan Testperson'
  const where = `${city || 'Oakland'}, ${region || 'CA'}`
  const found: Record<string, PeopleSearchListing[]> = {
    spokeo: [listing('mock-lst-0001', 'spokeo', 'match', name, where, 38, ['Name matches.', `Lists your city (${where}).`, 'Age 38 fits your birth year.'])],
    searchpeoplefree: [listing('mock-lst-0002', 'searchpeoplefree', 'possible', name, `Fresno, ${region || 'CA'}`, 41, ['Name matches.', 'Lists your state but not your city.', 'Not enough to be sure it is you.'])],
  }
  const sites: PeopleSearchSiteRow[] = SITES.map((s) => {
    const listings = (found[s.siteId] ?? []).filter((l) => l.status !== 'rejected')
    const status: PeopleSearchSiteRow['status'] = listings.some((l) => l.verdict === 'match' || l.status === 'confirmed') ? 'found' : listings.length ? 'possible' : s.searchable ? 'not_found' : 'skipped'
    return {
      siteId: s.siteId,
      name: s.name,
      domain: s.domain,
      status,
      note: status === 'not_found' ? 'Nothing found that looks like you.' : status === 'skipped' ? 'This site cannot be searched without an account, so it is not scanned yet.' : '',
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

export function mockAnswerListing(id: string, isMe: boolean) {
  state.answers[id] = isMe ? 'yes' : 'no'
}

export function mockRescan() {
  state.scannedAt = Date.now()
}
