// The report of one search: which sites it went to, what each said, whom they showed, and the proof. The counts are of that day and
// come from rows written that day (scans, results, attempts, sightings). Only "gone" is today's, and says so.

import type { NoAnswerWhy, SearchFinding, SearchReport, SearchSite, SearchSummary } from '@sepia/contracts'
import { SearchOutcome, wantsFirst, WEB_ENGINE_NAMES, type WebEngine } from '@sepia/contracts'
import type { AttemptRecord, ProgressRecord, ScanRecord, Sighting, SiteResultRecord } from '@sepia/db'
import { ANSWERED, attemptView, isOurs, NOT_SEARCHABLE, POSTPONED, scanInProgress } from './people-search.ts'
import { briefOf, hasStory, isMaybe, isMine, loadPages, siteName, storyPath, todayOf, type Pages } from './pages.ts'
import { getSite } from './sites.ts'
import { Count, join, Num } from './voice.ts'
import type { Deps } from './wiring.ts'

type Scan = ProgressRecord['scans'][number] & Partial<Pick<ScanRecord, 'round'>>

const NOT_REACHED: ReadonlySet<string> = new Set([POSTPONED, NOT_SEARCHABLE])
/** The newest result of each site in one scan: a second try replaces the first. */
const perSite = (results: readonly SiteResultRecord[]): SiteResultRecord[] => [...new Map(results.map((r) => [r.siteId, r])).values()]

export function summaryOf(p: Pages, scan: Scan, results: readonly SiteResultRecord[], sightings: readonly Sighting[], now: number): SearchSummary {
  const sites = perSite(results)
  const running = scanInProgress(scan, now)
  const status = running ? 'running' : scan.status === 'done' ? 'done' : 'stopped'
  const reached = sites.filter((r) => !NOT_REACHED.has(r.outcome))
  const answered = reached.filter((r) => ANSWERED.has(r.outcome)).length
  const total = Math.max(scan.sitesTotal, sites.length)
  const records = new Map(p.records.map((l) => [l.id, l]))
  const seen = sightings.filter((s) => s.scanId === scan.id).flatMap((s) => records.get(s.listingId) ?? [])
  const mine = seen.filter(isMine)
  const first = new Map<string, string>()
  for (const s of sightings) if (!first.has(s.listingId)) first.set(s.listingId, s.scanId)
  const gone = mine.filter((l) => l.status === 'removed' && l.removedAt != null).length
  const maybe = seen.filter(isMaybe).length
  const { you } = p.voice
  const said = running
    ? join(`${Count(reached.length, 'site')} of ${total} ${reached.length === 1 ? 'is' : 'are'} done.`, mine.length > 0 && `${Count(mine.length, 'page')} ${mine.length === 1 ? 'shows' : 'show'} ${you} so far.`)
    : !answered
      ? 'No site gave an answer.'
      : join(
          mine.length ? `${Count(mine.length, 'page')} showed ${you}.` : `No site that answered showed ${you}.`,
          mine.length > 0 && gone > 0 && (gone === mine.length ? (gone === 1 ? 'It is gone.' : 'All of them are gone.') : `${Num(gone)} of them ${gone === 1 ? 'is' : 'are'} gone.`),
          maybe > 0 && `${Num(maybe)} more may be ${you}.`,
        )
  return {
    id: scan.id,
    status,
    trigger: scan.trigger as SearchSummary['trigger'],
    startedAt: scan.startedAt,
    finishedAt: running ? null : scan.finishedAt,
    sites: total,
    answered,
    noAnswer: reached.length - answered,
    waiting: total - reached.length,
    pages: mine.length,
    pageSites: new Set(mine.map((l) => l.siteId)).size,
    newPages: mine.filter((l) => first.get(l.id) === scan.id).length,
    gone,
    maybe,
    said,
  }
}

/** Every search there was, newest first. */
export async function searchList(deps: Deps, p: Pages, scans: readonly Scan[], now: number): Promise<SearchSummary[]> {
  if (!scans.length) return []
  const [results, sightings] = await Promise.all([deps.store.scanResults(p.profileId), deps.store.sightings(p.profileId)])
  const byScan = new Map<string, SiteResultRecord[]>()
  for (const r of results) byScan.set(r.scanId, [...(byScan.get(r.scanId) ?? []), r])
  return [...scans].sort((a, b) => b.startedAt - a.startedAt).map((s) => summaryOf(p, s, byScan.get(s.id) ?? [], sightings, now))
}

const whyNot = (r: SiteResultRecord): NoAnswerWhy => (isOurs(r.reason) ? 'ours' : r.outcome === 'captcha_failed' ? 'human_check' : wantsFirst(r) ? 'wants_first' : r.outcome === 'blocked' ? 'turned_away' : 'unreadable')
const WHY_ORDER: readonly NoAnswerWhy[] = ['human_check', 'wants_first', 'turned_away', 'unreadable', 'ours']

export async function searchReport(deps: Deps, profileId: string, scanId: string, now = Date.now()): Promise<SearchReport | null> {
  const scan = await deps.store.getScan(profileId, scanId)
  if (!scan) return null
  const [p, results, attempts, sightings] = await Promise.all([loadPages(deps, profileId), deps.store.scanResults(profileId, scanId), deps.store.attemptsOf(profileId, { scanId }), deps.store.sightings(profileId)])
  const engines = attempts.filter((a) => a.siteId.startsWith('web-'))
  const own = attempts.filter((a) => !a.siteId.startsWith('web-'))
  const records = new Map(p.records.map((l) => [l.id, l]))
  const seen = sightings.filter((s) => s.scanId === scanId).flatMap((s) => records.get(s.listingId) ?? [])
  const shown = new Set(seen.map((l) => l.siteId))
  const row = (siteId: string, r: SiteResultRecord | null): SearchSite => {
    const site = getSite(siteId)
    return {
      siteId,
      name: siteName(siteId),
      domain: site?.domains[0] ?? '',
      outcome: SearchOutcome.safeParse(r?.outcome).data ?? null,
      wants: r ? wantsFirst(r) : null,
      at: r && !NOT_REACHED.has(r.outcome) ? r.at : null,
      attempts: own.filter((a) => a.siteId === siteId).map((a) => attemptView(deps, a, { domains: [...(site?.domains ?? [])] })),
      unanswered: r && ANSWERED.has(r.outcome) ? r.queries.filter((q) => !ANSWERED.has(q.outcome)).map((q) => q.label) : [],
    }
  }
  const byName = (a: SearchSite, b: SearchSite) => a.name.localeCompare(b.name)
  const sites = perSite(results)
  const rows = (which: (r: SiteResultRecord) => boolean) => sites.filter(which).map((r) => row(r.siteId, r)).sort(byName)
  const answered = (r: SiteResultRecord) => ANSWERED.has(r.outcome) && !shown.has(r.siteId)
  const finding = (l: (typeof seen)[number]): SearchFinding => ({ page: briefOf(deps, p, l), today: todayOf(p, l), to: hasStory(l) ? storyPath(l.id) : null })
  // Still up first, then what came of the rest.
  const last = (f: SearchFinding) => (f.today.standing === 'gone' ? 1 : 0)
  const findings = (which: (l: (typeof seen)[number]) => boolean) => seen.filter(which).map(finding).sort((a, b) => last(a) - last(b) || a.page.site.localeCompare(b.page.site))
  const asked = (pick: (a: AttemptRecord) => string | null) => [...new Set(own.filter((a) => a.nameSent !== false).map(pick).filter((x): x is string => !!x))]
  const summary = summaryOf(p, scan, results, sightings, now)
  const silent = sites.filter((r) => !ANSWERED.has(r.outcome) && !NOT_REACHED.has(r.outcome))
  return {
    ...summary,
    lookedFor: { names: asked((a) => a.searchedName), places: asked((a) => a.searchedPlace) },
    searches: own.length,
    found: findings(isMine),
    possible: findings((l) => !isMine(l)),
    nobody: rows((r) => answered(r) && r.candidates === 0),
    others: rows((r) => answered(r) && r.candidates > 0),
    noAnswerBy: WHY_ORDER.flatMap((why) => {
      const xs = silent.filter((r) => whyNot(r) === why)
      return xs.length ? [{ why, sites: xs.map((r) => row(r.siteId, r)).sort(byName) }] : []
    }),
    // Also a site that was visited and whose visit does not count as a search.
    notReached: [...rows((r) => NOT_REACHED.has(r.outcome)), ...[...new Set(own.map((a) => a.siteId))].filter((id) => !sites.some((r) => r.siteId === id)).map((id) => row(id, null)).sort(byName)],
    engines: engines.map((a) => ({ name: WEB_ENGINE_NAMES[a.siteId.slice(4) as WebEngine] ?? a.siteId.slice(4), query: a.label, outcome: a.outcome, at: a.finishedAt })),
    file: `${deps.env.publicUrl}/api/searches/${encodeURIComponent(scanId)}/file`,
  }
}
