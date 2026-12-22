// People-search: the free audit scan, the report, the customer's "Is this you?" answers, dry-run plans, and
// recognising a site's confirmation email. Every function acts on one profile id handed in by the caller (routes get
// it from tenancy.ts, jobs from their payload); no query here crosses profiles.
//
// Flow: POST /api/people-search/scan (or the monthly cron) → people-search-scan job → browser /search per catalog site,
// a few at a time → core.matchListing() scores each candidate → match/possible listings are stored with their
// screenshots and become "Is this you?" tasks → the customer confirms → (mode approve/auto) the agent's
// people_search_opt_out tool submits the site's form → the site's confirmation email is tagged here → the agent opens
// its link → the monthly re-scan checks the listing stays gone and re-submits when it returns.

import { getSite, optOutAutomatable, optOutTarget, peopleSearchSites, searchable, siteNeeds, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import { AWAITING_MAIL, checkScanBudget, handoffTask, NEEDS_LABEL, noteBudgetStop, noteScanShare, OPT_OUT_DUE, PEOPLE_SEARCH_TURN_NOTE, PS_REF_PREFIX, readConfig, researchListings, searchFor, splitName } from '@sepia/agent'
import {
  ConfirmListingInput,
  LISTING_ANSWERS,
  SearchHintsInput,
  type FillResult,
  type InboundMail,
  type ListingStatus,
  type PeopleSearchListing,
  type PeopleSearchMode,
  type PeopleSearchReport,
  type PeopleSearchSiteRow,
  type ScanTrigger,
  type SearchCandidate,
  type SearchRequest,
  type SearchResult,
} from '@sepia/contracts'
import { domainMatches, domainOf, matchListing, missingBirthDetail, nameStrength, normalizeText, parsePlace, type MatchProfile, type MatchResult } from '@sepia/core'
import { normalizeListingUrl, ProfileGoneError, type ListingRecord } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { removalAccess } from './billing.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** What a scan may be asked again after, in cloud (dev and self: any time). Gentle on the sites. */
export const MANUAL_SCAN_INTERVAL_MS = DAY
/** Scheduled re-scan interval: every customer is searched again monthly, and re-removed when a listing returns. */
export const RESCAN_INTERVAL_MS = 30 * DAY
/**
 * Sites whose search failed are retried daily (stronger model), at most this many times and only this long after the
 * full scan they failed in. Counted from the full scan, not from the last try: every retry writes a fresh result, so
 * a window measured from the newest result never closes.
 */
const RETRY_WINDOW_MS = 4 * DAY
export const MAX_RETRY_SCANS = 3
/** A scan still "running" after this is treated as dead (the job expired). Counted from when the job began. */
const STALE_SCAN_MS = 2 * HOUR
/** A scan may wait this long for its turn in the queue (one runs at a time) before it is treated as lost. */
const STALE_QUEUE_MS = DAY
/** Stored for a site whose search needs something the profile lacks (a city, say). Not a failure: never retried, never counted against the site. */
export const NOT_SEARCHABLE = 'not_searchable'
/**
 * Stored for a site only a model can read, when the spend cap (or the scans' share of it) was reached before its turn
 * came. Not a failure of the site: a retry scan searches it once there is room, however long after the full scan, and
 * it goes near the front of the next scan (`scanOrder`), so the same sites are not the ones left out every time.
 */
export const POSTPONED = 'postponed'
/** Listings a scan has nothing more to check: the person said it is not them, or the listing is confirmed gone. */
const SETTLED: readonly ListingStatus[] = ['rejected', 'removed']

/**
 * The order one profile's sites are searched in. A cap can end a scan early, so what matters most goes first: sites
 * with a listing that is open or was opted out of (the scan is how Sepia sees that it is gone), then the sites whose
 * last real search is oldest, never searched first. `searchedAt` leaves out the times a site was postponed, so the
 * sites take turns: in catalog order the same tail would be left out every month. Ties keep the catalog order.
 */
export function scanOrder(sites: readonly PeopleSearchSite[], listings: readonly { siteId: string; status: ListingStatus }[], searchedAt: ReadonlyMap<string, number>): PeopleSearchSite[] {
  const listed = new Set(listings.filter((l) => !SETTLED.includes(l.status)).map((l) => l.siteId))
  const rank = (s: PeopleSearchSite) => (listed.has(s.id) ? -1 : (searchedAt.get(s.id) ?? 0))
  return sites.map((site, i) => ({ site, i })).sort((a, b) => rank(a.site) - rank(b.site) || a.i - b.i).map((x) => x.site)
}

/** Waiting for its turn or being worked on. A scan that is only waiting in line is not a failed scan. */
export const scanInProgress = (scan: { status: string; startedAt: number } | null | undefined, now: number): boolean =>
  !!scan && ((scan.status === 'queued' && now - scan.startedAt < STALE_QUEUE_MS) || (scan.status === 'running' && now - scan.startedAt < STALE_SCAN_MS))
/** Statuses a re-scan checks: an opt-out was sent, so the listing should disappear. */
const OPTED: readonly ListingStatus[] = ['submitted', 'awaiting_email', 'opted_out']
const SEARCH_FAILED = new Set(['failed', 'captcha_failed'])

export interface ScanJob {
  userId: string
  scanId: string
  /** Only these sites (a retry of failed searches); all searchable sites when absent. */
  siteIds?: string[]
  /** The free audit: plain code only, never a model. */
  audit?: boolean
}

/** Sites the audit searches: active, with a no-account search URL. */
export const scanSites = (): PeopleSearchSite[] => peopleSearchSites.filter(searchable)

/** Sites the free audit searches: plain code reads them, so a free account costs no model calls. */
export const auditSites = (): PeopleSearchSite[] => scanSites().filter((s) => s.plainSearch)

/**
 * May a scan spend no more for this profile? True when the profile or the whole service today is over a spend cap, or
 * when scanning has used its share of one (SPEND_CAP_SCAN_SHARE): then no search that calls a model is started.
 * Removal keeps the rest. `quiet`: only asking, so the person is not told (the daily tick asks every day).
 */
async function overSpendCap(deps: Deps, userId: string, opts: { quiet?: boolean } = {}): Promise<boolean> {
  const now = Date.now()
  const budget = await checkScanBudget(deps.store, readConfig(deps.env.raw).caps, userId, now)
  if (!opts.quiet) {
    if (budget.stop) await noteBudgetStop(deps.store, userId, budget, now, { sending: (await removalAccess(deps, userId)).removal })
    else await noteScanShare(deps.store, userId, budget, now)
  }
  return budget.stop !== null || budget.share !== null
}

/**
 * May a scan for this profile use a model? PEOPLE_SEARCH_AI: `paid` (default: only for a plan that was bought, also
 * during the beta; self-hosted with a key counts), `on` (everyone) or `off` (nobody). Never over the spend cap: the
 * scan then reads what plain code can, like the free audit, and the full scan follows when there is room.
 *
 * Asked when a scan starts and again before every search in it: a plan that ended, or a family member who was
 * removed, while the scan ran pays for no further search.
 */
async function scanMayUseAi(deps: Deps, userId: string, opts: { quiet?: boolean } = {}): Promise<boolean> {
  const setting = deps.env.raw.PEOPLE_SEARCH_AI?.trim().toLowerCase() || 'paid'
  if (setting !== 'on') {
    if (setting !== 'paid' || !deps.env.raw.OPENROUTER_API_KEY?.trim()) return false
    if (!(await removalAccess({ env: { ...deps.env, billingMode: 'live' }, store: deps.store }, userId)).removal) return false
  }
  return !(await overSpendCap(deps, userId, opts))
}

const num = (v: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(v)
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback
}
/** PEOPLE_SEARCH_CONCURRENCY: sites searched at once per scan (default 2). */
const concurrency = (deps: Deps) => num(deps.env.raw.PEOPLE_SEARCH_CONCURRENCY, 2, 1, 4)
/** PEOPLE_SEARCH_RETRY_DELAY_MS: wait before re-trying a failed search within a scan (default 30 s). */
const retryDelay = (deps: Deps) => num(deps.env.raw.PEOPLE_SEARCH_RETRY_DELAY_MS, 30_000, 0, 600_000)
/** LISTING_RESEARCH_MAX_COST_USD: model spend per scan for telling namesakes apart (default 1 cent; 0 turns it off). */
const researchBudget = (deps: Deps) => {
  const n = Number(deps.env.raw.LISTING_RESEARCH_MAX_COST_USD?.trim() || '0.01')
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.01
}
/** Listings read per results page, and "Is this you?" questions asked per scan (the rest wait in the report). */
const MAX_LISTINGS = 40
const MAX_QUESTIONS = 5
const strongModel = (deps: Deps) => deps.env.raw.BROWSER_MODEL_STRONG?.trim() || undefined
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const failedResult = (notes: string): SearchResult => ({ outcome: 'failed', candidates: [], finalUrl: null, screenshot: null, notes, steps: 0, model: '', seconds: 0 })

/**
 * One browser search, retried once after a pause on the stronger model when it failed (CAPTCHA, timeout, layout).
 * The spend cap is checked before each try that may use a model, and what each try cost goes into the ledger.
 */
async function searchWithRetry(deps: Deps, site: PeopleSearchSite, req: SearchRequest, meter: { userId: string; scanId: string }): Promise<SearchResult> {
  const search = deps.browser.search?.bind(deps.browser)
  if (!search) return failedResult('The browser service cannot search.')
  let res: SearchResult = failedResult('not searched')
  for (let attempt = 0; attempt < (req.useAi === false ? 1 : 2); attempt++) {
    if (attempt === 1) await sleep(retryDelay(deps))
    // The cap was reached (or the plan ended) while this scan ran: the rest is read by plain code only.
    const useAi = req.useAi !== false && (await scanMayUseAi(deps, meter.userId))
    const model = attempt === 1 && useAi ? strongModel(deps) : undefined
    try {
      res = await search({ ...req, ...(useAi ? {} : { useAi: false }), ...(model ? { model } : {}) })
    } catch (err) {
      res = failedResult(err instanceof Error ? err.message.slice(0, 300) : 'search failed')
    }
    await deps.store.addBrowserSpend(meter.userId, 'scan', res, { ref: meter.scanId, target: `ps:${site.id}` }).catch((err) => deps.log.error('spend not recorded', { err }))
    if (useAi) await deps.store.recordSiteStat(site.id, SEARCH_FAILED.has(res.outcome) ? 'search_failed' : 'searched', res.model).catch(() => {})
    if (!SEARCH_FAILED.has(res.outcome) || !useAi) break
  }
  return res
}

async function matchProfileFor(deps: Deps, userId: string): Promise<{ profile: MatchProfile; legalName: string; city: string | null; region: string | null; phone: string | null; birthYear: number | null } | null> {
  const c = await deps.store.getCustomer(userId)
  if (!c?.legalName) return null
  const hints = await deps.store.getSearchHints(userId)
  const phones = [c.phone, ...(hints.phones ?? [])].filter((p): p is string => !!p)
  // A full date of birth, when given, stands in for the year.
  const birthYear = hints.birthYear ?? (hints.birthDate ? Number(hints.birthDate.slice(0, 4)) : null)
  return {
    legalName: c.legalName,
    city: c.city,
    region: c.region,
    phone: c.phone,
    birthYear,
    profile: {
      legalName: c.legalName,
      otherNames: hints.otherNames ?? [],
      birthYear,
      city: c.city,
      region: c.region,
      pastCities: hints.pastCities ?? [],
      phones,
      emails: c.knownEmails.filter((e) => e.verifiedAt != null).map((e) => e.address),
      relatives: hints.relatives ?? [],
    },
  }
}

/** Queue a scan. Creates the scan row now (`queued`) so the report shows it at once; `runScan` marks it running. */
export async function startScan(deps: Deps, userId: string, trigger: ScanTrigger, siteIds?: string[]): Promise<string> {
  const mode = await deps.store.peopleSearchMode(userId)
  const audit = trigger === 'audit' || !(await scanMayUseAi(deps, userId))
  // Sites that turn every search away right now are left out: searching them costs money and finds nothing.
  const { sites: dead } = await deps.store.deadEnds()
  const all = audit ? auditSites() : scanSites()
  const chosen = siteIds ? all.filter((s) => siteIds.includes(s.id)) : all.filter((s) => !dead.has(s.id))
  const skipped = trigger === 'retry' ? 0 : all.length - chosen.length
  const total = chosen.length
  const by = trigger
  if (audit) trigger = 'audit'
  const scanId = await deps.store.createScan(userId, { trigger, mode, sitesTotal: total })
  const summary = { manual: 'You started a people-search scan.', scheduled: 'Scheduled people-search scan started.', audit: 'Scheduled people-search scan started.', retry: `Trying ${total} people-search site${total === 1 ? '' : 's'} again that could not be searched last time.` }[by] + (skipped ? ` ${skipped} site${skipped === 1 ? '' : 's'} could not be searched lately and will be tried again within a week.` : '')
  await deps.store.addEvent(userId, { actor: by === 'manual' ? 'user' : 'system', kind: 'ps_scan_queued', ref: null, summary, data: { scanId, mode, trigger } })
  await deps.jobs.enqueueScan({ userId, scanId, siteIds: chosen.map((s) => s.id), ...(audit ? { audit } : {}) })
  return scanId
}

/**
 * The daily people-search tick, per customer, like the letters' tick: the first scan, the monthly re-scan, and a daily
 * retry (stronger model) of sites whose search failed, a few times after each full scan. Nobody has to press anything.
 *
 * The monthly re-scan and the retries are for profiles whose plan includes removal: it is how Sepia checks a listing
 * stays gone. A free account is not searched for on a schedule for ever: it gets a fresh audit when the person comes
 * back to it (`rescanOnVisit`) or asks for one.
 */
export async function scheduleScans(deps: Deps, now = Date.now()): Promise<number> {
  const ids = new Set([...(await deps.store.listActiveUserIds()), ...(await deps.store.profilesWithScans())])
  const { sites: dead } = await deps.store.deadEnds(now)
  let queued = 0
  for (const userId of ids) {
    const customer = await deps.store.getCustomer(userId)
    if (!customer?.legalName || customer.status === 'paused' || customer.status === 'deleting') continue
    const last = await deps.store.latestScan(userId)
    if (scanInProgress(last, now)) continue
    if (last && !(await removalAccess(deps, userId)).removal) continue
    const fullAt = last ? await lastFullScanAt(deps, userId, last) : 0
    if (!last || now - fullAt >= RESCAN_INTERVAL_MS) {
      await startScan(deps, userId, 'scheduled')
      queued++
      continue
    }
    // A free audit is not retried. Someone who has since bought a plan gets the full scan now, not next month.
    if (last.trigger === 'audit') {
      if (!(await scanMayUseAi(deps, userId, { quiet: true }))) continue
      await startScan(deps, userId, 'scheduled')
      queued++
      continue
    }
    // A failed search is retried only in the days after the full scan. A postponed site did not fail: it waits for
    // room under the cap, whenever that comes. Both count against the same few retry scans per full scan.
    const failedOk = now - fullAt <= RETRY_WINDOW_MS
    const waiting = (await deps.store.latestSiteResults(userId)).filter((r) => {
      const site = getSite(r.siteId)
      return ((failedOk && SEARCH_FAILED.has(r.outcome)) || r.outcome === POSTPONED) && !dead.has(r.siteId) && now - r.at >= 20 * HOUR && !!site && searchable(site)
    })
    if (!waiting.length || (await deps.store.retryScansSince(userId, fullAt)) >= MAX_RETRY_SCANS) continue
    // Without a model (over the cap, or no key) only failed sites that plain code reads are worth another try.
    const withModel = await scanMayUseAi(deps, userId, { quiet: true })
    const again = waiting.filter((r) => withModel || (r.outcome !== POSTPONED && !!getSite(r.siteId)!.plainSearch))
    if (again.length) {
      await startScan(deps, userId, 'retry', again.map((r) => r.siteId))
      queued++
    }
  }
  return queued
}

async function lastFullScanAt(deps: Deps, userId: string, latest: { trigger: ScanTrigger; startedAt: number }): Promise<number> {
  if (latest.trigger !== 'retry') return latest.startedAt
  return (await deps.store.latestFullScanAt(userId)) ?? 0
}

/**
 * A free account opened its audit and the last one is a month old or more: run it again. This is the only way a free
 * account is re-scanned without asking, so someone who never comes back is not looked up again.
 */
export async function rescanOnVisit(deps: Deps, userId: string, now = Date.now()): Promise<boolean> {
  const last = await deps.store.latestScan(userId)
  if (!last || scanInProgress(last, now) || now - (await lastFullScanAt(deps, userId, last)) < RESCAN_INTERVAL_MS) return false
  if ((await removalAccess(deps, userId)).removal) return false // the daily tick does these
  const customer = await deps.store.getCustomer(userId)
  if (!customer?.legalName || customer.status !== 'active') return false
  await startScan(deps, userId, 'scheduled')
  return true
}

/** The scan job: search every site (a few at a time), match, settle possibles, store, act, and check earlier opt-outs held. */
export async function runScan(deps: Deps, { userId, scanId, siteIds, audit }: ScanJob): Promise<void> {
  const { store, log } = deps
  const who = await matchProfileFor(deps, userId)
  const customer = await store.getCustomer(userId)
  if (!who || !customer || customer.status === 'paused' || customer.status === 'deleting') {
    await store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now() })
    return
  }
  // Out of the queue: "running too long" is counted from here, not from when it was queued.
  await store.updateScan(userId, scanId, { status: 'running', startedAt: Date.now() })
  const mode = await store.peopleSearchMode(userId)
  const sites = siteIds ? scanSites().filter((s) => siteIds.includes(s.id)) : scanSites()
  let searched = 0
  const counts = { found: 0, possible: 0, reappeared: 0, removed: 0, errors: 0, settled: 0 }
  const now = Date.now()
  const gathered: Gathered[] = []

  /** Read one site's results. Nothing is decided yet: the other sites help tell namesakes apart. */
  async function gather(site: PeopleSearchSite) {
    const job = searchFor(site, { legalName: who!.legalName, ...(who!.city ? { city: who!.city } : {}), ...(who!.region ? { region: who!.region } : {}), ...(who!.phone ? { phone: who!.phone } : {}) }, { birthYear: who!.birthYear })
    if (!job) {
      // Nothing was tried, so nothing failed: no retry tomorrow, no mark against the site for everyone else.
      await store.addSiteResult(userId, scanId, site.id, { outcome: NOT_SEARCHABLE, candidates: 0, notes: 'This site cannot be searched with the details in your profile.', finalUrl: null, screenshot: null })
      searched++
      await store.updateScan(userId, scanId, { sitesSearched: searched })
      return
    }
    if (!audit && !site.plainSearch && !(await scanMayUseAi(deps, userId))) {
      // The cap was reached while this scan ran and only a model can read this site: it waits, it has not failed.
      await store.addSiteResult(userId, scanId, site.id, { outcome: POSTPONED, candidates: 0, notes: 'Not searched this time.', finalUrl: null, screenshot: null })
      searched++
      await store.updateScan(userId, scanId, { sitesSearched: searched })
      return
    }
    const res = await searchWithRetry(deps, site, { url: job.url, domains: site.domains, inputs: job.inputs, maxCandidates: MAX_LISTINGS, maxScreenshots: 3, timeoutSeconds: audit ? 120 : 240, ...(audit ? { useAi: false } : {}) }, { userId, scanId })
    const commonName = isCommonName(who!.profile, res.candidates)
    for (const c of res.candidates) gathered.push({ id: `L${gathered.length + 1}`, site, commonName, listing: c, match: matchListing(who!.profile, c, { now, commonName }) })
    if (res.outcome !== 'found' && res.outcome !== 'none') counts.errors++
    const plausible = gathered.filter((g) => g.site.id === site.id && g.match.verdict !== 'no').length
    await store.addSiteResult(userId, scanId, site.id, { outcome: res.outcome, candidates: plausible, notes: res.notes, finalUrl: res.finalUrl, screenshot: res.screenshot })
    if (res.outcome === 'found' || res.outcome === 'none') await checkGone(site, new Set(res.candidates.map((c) => normalizeListingUrl(c.listingUrl))), job.inputs)
    searched++
    await store.updateScan(userId, scanId, { sitesSearched: searched })
  }

  /**
   * An opted-out listing missing from the results may only be further down the list, so its own page is opened. It is
   * gone only when that page loads and no longer names the person; when the page cannot be read, nothing is claimed.
   */
  async function checkGone(site: PeopleSearchSite, listed: ReadonlySet<string>, inputs: SearchRequest['inputs'] | undefined) {
    const missing = (await store.listListings(userId, OPTED)).filter((l) => l.siteId === site.id && !listed.has(normalizeListingUrl(l.listingUrl))).slice(0, 10)
    if (!missing.length || !inputs || !deps.browser.search) return
    const res = await deps.browser.search({ url: missing[0]!.listingUrl, domains: site.domains, inputs, maxCandidates: 1, timeoutSeconds: 200, readUrls: missing.map((l) => l.listingUrl), useAi: false }).catch(() => null)
    const last = normalizeText(inputs.lastName ?? who!.legalName.split(/\s+/).at(-1)!)
    for (const l of missing) {
      const page = res?.pages?.find((p) => p.url === l.listingUrl)
      if (!page || normalizeText(page.text).split(' ').includes(last)) continue
      await store.setListingStatus(userId, l.id, 'removed')
      counts.removed++
      await store.addEvent(userId, { actor: 'system', kind: 'ps_listing_removed', ref: null, summary: `Your listing on ${site.name} is gone.`, data: { listingId: l.id, siteId: site.id } })
    }
  }

  /** Judge every listing again, now also knowing the phones and relatives on listings already known to be theirs. */
  async function judge() {
    const mine = (await store.listListings(userId)).filter((l) => l.approved)
    // Already confirmed as theirs: still theirs, whatever the results page shows of it today.
    const known = new Map(mine.map((l) => [`${l.siteId}|${normalizeListingUrl(l.listingUrl)}`, l]))
    for (const g of gathered) {
      const l = known.get(`${g.site.id}|${normalizeListingUrl(g.listing.listingUrl)}`)
      if (l) g.match = { verdict: 'match', score: 100, reasons: l.reasons }
    }
    for (let round = 0; round < 2; round++) {
      const sure = gathered.filter((g) => g.match.verdict === 'match').map((g) => g.listing)
      const linked = { phones: [...mine, ...sure].flatMap((l) => l.phones), relatives: [...mine, ...sure].flatMap((l) => l.relatives) }
      for (const g of gathered) if (g.match.verdict !== 'match') g.match = matchListing({ ...who!.profile, linked }, g.listing, { now, commonName: g.commonName })
    }
  }

  /** The agent opens the unclear listings and reports what they show; code then judges them with those facts. */
  async function research() {
    const unclear = gathered.filter((g) => g.match.verdict === 'possible').sort((a, b) => b.match.score - a.match.score)
    const maxCostUsd = researchBudget(deps)
    // The free audit never calls a model, and neither does a profile over its spend cap.
    if (audit || !unclear.length || !deps.harness || maxCostUsd <= 0 || !(await scanMayUseAi(deps, userId))) return
    const { first, last } = splitName(who!.legalName)
    const out = await researchListings({
      browser: deps.browser,
      harness: deps.harness,
      model: readConfig(deps.env.raw).model,
      maxCostUsd,
      legalName: who!.legalName,
      inputs: { fullName: who!.legalName, firstName: first, lastName: last },
      items: unclear,
    })
    await store.addSpend(userId, { kind: 'research', model: readConfig(deps.env.raw).model, usd: out.costUsd, ref: scanId }).catch((err) => log.error('spend not recorded', { err }))
    for (const g of unclear) {
      const r = out.results.get(g.id)
      if (r) g.listing = r.listing
    }
    await judge()
    counts.settled = unclear.filter((g) => g.match.verdict !== 'possible').length
    log.info('listing research done', { userId, scanId, unclear: unclear.length, opened: out.opened, settled: counts.settled, costUsd: out.costUsd })
    await store.addEvent(userId, { actor: 'agent', kind: 'ps_research', ref: null, summary: `Compared ${gathered.length} listings with your name and opened ${out.opened}: ${counts.settled} settled, ${unclear.length - counts.settled} still unclear.`, data: { scanId, costUsd: out.costUsd } })
  }

  async function keep() {
    let questions = MAX_QUESTIONS
    const order = gathered.filter((g) => g.match.verdict !== 'no').sort((a, b) => Number(b.match.verdict === 'match') - Number(a.match.verdict === 'match') || b.match.score - a.match.score)
    for (const { site, listing: c, match } of order) {
      const up = await store.upsertListing(userId, {
        siteId: site.id,
        listingUrl: c.listingUrl,
        verdict: match.verdict as 'match' | 'possible',
        details: { name: c.name, age: c.age, locations: c.locations, relatives: c.relatives, phones: c.phones, reasons: match.reasons },
        screenshot: c.screenshot,
        scanId,
        now,
      })
      counts[match.verdict === 'match' ? 'found' : 'possible']++
      const ask = match.verdict === 'match' || questions > 0
      if (up.created && match.verdict === 'possible') questions--
      await onListingSeen(deps, userId, site, up.listing, up.created && ask, up.previous, mode)
      if (up.previous && OPTED.includes(up.previous)) counts.reappeared++
    }
  }

  try {
    const queue = scanOrder(sites, await store.listListings(userId), await store.lastSearchedAt(userId, [POSTPONED, NOT_SEARCHABLE]))
    await Promise.all(
      Array.from({ length: Math.min(concurrency(deps), queue.length) }, async () => {
        for (let site = queue.shift(); site; site = queue.shift()) {
          // The person deleted their account while the scan ran: search nothing more for them.
          const status = (await store.getCustomer(userId))?.status
          if (!status || status === 'deleting') throw new ProfileGoneError()
          try {
            await gather(site)
          } catch (err) {
            if (err instanceof ProfileGoneError) throw err
            counts.errors++
            log.error('people-search site failed', { userId, siteId: site.id, err })
          }
        }
      }),
    )
    await judge()
    await research().catch((err) => log.error('listing research failed', { userId, scanId, err }))
    await keep()
    await store.updateScan(userId, scanId, { status: 'done', finishedAt: Date.now(), sitesSearched: searched })
  } catch (err) {
    await store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now() })
    if (err instanceof ProfileGoneError) return log.info('people-search scan ended: profile deleted', { sites: searched })
    throw err
  }
  const parts = [`${counts.found} likely listing${counts.found === 1 ? '' : 's'}`, `${counts.possible} possible`]
  if (counts.reappeared) parts.push(`${counts.reappeared} back after an opt-out`)
  if (counts.removed) parts.push(`${counts.removed} confirmed gone`)
  await store.addEvent(userId, { actor: 'system', kind: 'ps_scan_done', ref: null, summary: `People-search scan of ${searched} sites: ${parts.join(', ')}.${mode === 'dry_run' ? ' (Dry run: nothing is submitted.)' : ''}`, data: { scanId, ...counts, mode } })
  log.info('people-search scan done', { userId, scanId, sites: searched, ...counts, mode })
  await wakeAgentIfDue(deps, userId, mode)
}

interface Gathered {
  id: string
  site: PeopleSearchSite
  commonName: boolean
  listing: SearchCandidate
  match: MatchResult
}

/** Do several people on this site share the name, so that city and age could fit more than one of them? */
export function isCommonName(profile: MatchProfile, candidates: readonly SearchCandidate[]): boolean {
  const same = candidates.filter((c) => nameStrength(profile.legalName, c.name) === 2)
  const city = profile.city ? normalizeText(profile.city) : null
  return same.length >= 8 || (!!city && same.filter((c) => c.locations.some((l) => parsePlace(l).city === city)).length >= 2)
}

/**
 * Approved for removal (by the customer, or by auto mode for a sure match). Sepia then does it: the agent submits the
 * opt-out (not in dry_run, which only writes down the plan). A site whose opt-out needs a phone or an account becomes
 * a resumable blocker (`needs`) with one clear task, until those drivers exist.
 */
async function approveForRemoval(deps: Deps, userId: string, listing: ListingRecord, site: PeopleSearchSite, mode: PeopleSearchMode, by: 'user' | 'auto') {
  const { store } = deps
  await store.approveListing(userId, listing.id, true)
  const blocker = siteNeeds(site)
  if (blocker === 'inactive') {
    await store.setListingStatus(userId, listing.id, 'removed')
    return
  }
  if (blocker) {
    await store.setListingStatus(userId, listing.id, 'manual', { needs: blocker, retryAt: null })
    const taskId = await store.addTask(userId, { ref: null, ...handoffTask(blocker, site) })
    await store.setListingTask(userId, listing.id, taskId)
    await store.addEvent(userId, { actor: 'system', kind: 'ps_handoff', ref: null, summary: `${site.name}'s opt-out needs ${NEEDS_LABEL[blocker]}, which Sepia cannot do for you yet.`, data: { listingId: listing.id, siteId: site.id, reason: blocker } })
    return
  }
  // The site's opt-out requires a birth year or date the person has not given: one "add it?" task. Not in dry_run,
  // which never sends anything and so needs nothing.
  const missing = mode === 'dry_run' ? null : missingBirthDetail(site, await store.getSearchHints(userId))
  if (missing) {
    await store.setListingStatus(userId, listing.id, 'manual', { needs: missing, retryAt: null })
    const taskId = await store.addTask(userId, { ref: null, ...handoffTask(missing, site) })
    await store.setListingTask(userId, listing.id, taskId)
    await store.addEvent(userId, { actor: 'system', kind: 'ps_handoff', ref: null, summary: `${site.name} won't remove your listing without ${NEEDS_LABEL[missing]}. Add it and your agent finishes the removal.`, data: { listingId: listing.id, siteId: site.id, reason: missing } })
    return
  }
  await store.setListingStatus(userId, listing.id, 'confirmed', { needs: null })
  const next =
    mode === 'dry_run' ? ' Dry run: the opt-out was planned, not submitted.' : (await removalAccess(deps, userId)).removal ? ' Your agent is asking them to remove it.' : ' Your agent removes it once you choose a paid plan.'
  await store.addEvent(userId, {
    actor: by === 'user' ? 'user' : 'system',
    kind: by === 'user' ? 'ps_listing_confirmed' : 'ps_listing_auto_approved',
    ref: null,
    summary: by === 'user' ? `You confirmed your listing on ${site.name}.${next}` : `Found you on ${site.name} (a sure match).${next}`,
    data: { listingId: listing.id, siteId: site.id, mode },
  })
  if (mode === 'dry_run') await recordDryRunPlan(deps, userId, listing, site)
}

/** A listing seen in a scan: approve a sure match (auto), ask about the rest, or re-open an opt-out that came back. */
async function onListingSeen(deps: Deps, userId: string, site: PeopleSearchSite, listing: ListingRecord, created: boolean, previous: ListingStatus | null, mode: PeopleSearchMode) {
  const { store } = deps
  if (previous && OPTED.includes(previous)) {
    // Back after an opt-out. Already approved, so it is re-submitted (never in dry_run).
    await store.setListingStatus(userId, listing.id, 'reappeared', { attempts: 0, retryAt: null })
    await store.addEvent(userId, { actor: 'system', kind: 'ps_listing_reappeared', ref: null, summary: `Your listing on ${site.name} is back after an opt-out.${mode === 'dry_run' ? '' : ' Your agent is removing it again.'}`, data: { listingId: listing.id, siteId: site.id } })
    if (siteNeeds(site)) await approveForRemoval(deps, userId, listing, site, mode, 'auto')
    return
  }
  if (!created) return
  if (mode === 'auto' && listing.verdict === 'match') return approveForRemoval(deps, userId, listing, site, mode, 'auto')
  const where = listing.locations.slice(0, 2).join('; ')
  const taskId = await store.addTask(userId, {
    ref: null,
    kind: 'confirm_listing',
    title: listing.verdict === 'match' ? `Found you on ${site.name}?` : `Is this you on ${site.name}?`,
    body: `${site.name} lists ${listing.name}${listing.age ? `, ${listing.age}` : ''}${where ? ` (${where})` : ''}. ${listing.reasons.slice(0, 3).join(' ')} If it is you, we ask ${site.name} to remove it.`,
    options: [LISTING_ANSWERS.yes, LISTING_ANSWERS.no],
  })
  await store.setListingTask(userId, listing.id, taskId)
}

async function wakeAgentIfDue(deps: Deps, userId: string, mode: PeopleSearchMode) {
  if (mode === 'dry_run') return
  // Opt-outs are removal: a paid plan's (the audit itself is free). Approved listings wait for the plan to start.
  if (!(await removalAccess(deps, userId)).removal) return
  const due = (await deps.store.listListings(userId, OPT_OUT_DUE)).filter((l) => l.approved)
  if (due.length) await deps.jobs.enqueueTurn(userId, { type: 'user', note: PEOPLE_SEARCH_TURN_NOTE })
}

/** "Is this you?" answered (from the report or the task card). */
export async function answerListing(deps: Deps, userId: string, listingId: string, isMe: boolean): Promise<ListingRecord | null> {
  const { store } = deps
  const listing = await store.getListing(userId, listingId)
  if (!listing) return null
  const site = getSite(listing.siteId)
  if (!site) return null
  if (listing.taskId) {
    const task = await store.getTask(userId, listing.taskId)
    if (task?.status === 'open') await store.resolveTask(userId, task.id, isMe ? LISTING_ANSWERS.yes : LISTING_ANSWERS.no)
  }
  if (!isMe) {
    await store.approveListing(userId, listingId, false)
    if (['found', 'confirmed', 'reappeared', 'manual'].includes(listing.status)) await store.setListingStatus(userId, listingId, 'rejected')
    await store.addEvent(userId, { actor: 'user', kind: 'ps_listing_rejected', ref: null, summary: `You said a listing on ${site.name} is not you.`, data: { listingId } })
    return store.getListing(userId, listingId)
  }
  if (!['found', 'rejected'].includes(listing.status)) {
    await store.approveListing(userId, listingId, true)
    return store.getListing(userId, listingId)
  }
  const mode = await store.peopleSearchMode(userId)
  await approveForRemoval(deps, userId, listing, site, mode, 'user')
  await wakeAgentIfDue(deps, userId, mode)
  return store.getListing(userId, listingId)
}

/**
 * The customer's one action on a hand-off task linked to a listing ("I did it"): the opt-out is theirs now, and the
 * monthly re-scan checks it worked. Returns true when the task belonged to a listing.
 */
export async function applyListingTaskAnswer(deps: Deps, userId: string, taskId: string, answer: string | null): Promise<boolean> {
  const listing = await deps.store.findListingByTask(userId, taskId)
  if (!listing) return false
  const site = getSite(listing.siteId)
  if (answer === LISTING_ANSWERS.yes || answer === LISTING_ANSWERS.no) {
    await answerListing(deps, userId, listing.id, answer === LISTING_ANSWERS.yes)
    return true
  }
  if (answer === LISTING_ANSWERS.done && ['manual', 'failed', 'awaiting_email'].includes(listing.status)) {
    await deps.store.setListingStatus(userId, listing.id, listing.status === 'awaiting_email' ? 'opted_out' : 'submitted', { retryAt: null })
    await deps.store.addEvent(userId, { actor: 'user', kind: 'ps_listing_user_done', ref: null, summary: `You handled ${site?.name ?? 'a site'}'s opt-out yourself. The next scan checks the listing is gone.`, data: { listingId: listing.id } })
  }
  return true
}

/**
 * Save the person's details: a field left out keeps its value, null clears it. A full date of birth sets the year
 * too. Listings waiting on a birth detail that is now given resume at once (their task closes, the agent wakes).
 */
export async function saveHints(deps: Deps, userId: string, input: SearchHintsInput): Promise<SearchHintsInput> {
  const { store } = deps
  const merged: Record<string, unknown> = { ...(await store.getSearchHints(userId)) }
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue
    if (v === null) delete merged[k]
    else merged[k] = v
  }
  const next = merged as SearchHintsInput
  if (next.birthDate) next.birthYear = Number(next.birthDate.slice(0, 4))
  await store.saveSearchHints(userId, next)
  await store.addEvent(userId, { actor: 'user', kind: 'ps_hints_saved', ref: null, summary: 'You updated the details that help recognise and remove your listings.' })

  const waiting = (await store.listListings(userId, ['manual'])).filter((l) => l.needs === 'birthYear' || l.needs === 'birthDate')
  let resumed = 0
  for (const l of waiting) {
    const site = getSite(l.siteId)
    if (!site || missingBirthDetail(site, next)) continue
    await store.setListingStatus(userId, l.id, 'confirmed', { needs: null, attempts: 0, retryAt: null })
    if (l.taskId) {
      const task = await store.getTask(userId, l.taskId)
      if (task?.status === 'open') await store.resolveTask(userId, task.id, 'Added')
    }
    await store.addEvent(userId, { actor: 'system', kind: 'ps_detail_added', ref: null, summary: `You added ${NEEDS_LABEL[l.needs!]}. Your agent is asking ${site.name} to remove your listing.`, data: { listingId: l.id, siteId: site.id } })
    resumed++
  }
  if (resumed) await wakeAgentIfDue(deps, userId, await store.peopleSearchMode(userId))
  return next
}

/** dry_run: write down exactly what would be submitted, with no browser and no network. */
async function recordDryRunPlan(deps: Deps, userId: string, listing: ListingRecord, site: PeopleSearchSite) {
  const result: FillResult = {
    outcome: 'blocked',
    finalUrl: null,
    screenshot: null,
    notes: `Dry run: would open ${optOutTarget(site)} and submit its opt-out for this listing with your name, location and your Sepia mailbox${site.confirmation === 'email_link' ? ', then open the confirmation link it emails' : ''}. Nothing was submitted.`,
    steps: 0,
    model: 'dry-run',
    seconds: 0,
  }
  await deps.store.addOptOutRun(userId, listing.id, { kind: 'opt_out', result, dryRun: true })
}

/**
 * Mail that names none of our requests may still be a people-search site's confirmation email for an opt-out we
 * submitted. It is accepted only when: the sender's domain is the site's own, SPF or DKIM passed and neither failed,
 * and this customer has a listing on that site waiting for the email. Returns the message ref (`ps-<listingId>`).
 */
export async function peopleSearchRefFor(deps: Deps, userId: string, mail: Pick<InboundMail, 'from' | 'spf' | 'dkim'>): Promise<string | null> {
  if (mail.spf === 'fail' || mail.dkim === 'fail' || (mail.spf !== 'pass' && mail.dkim !== 'pass')) return null
  const sender = domainOf(mail.from)
  if (!sender) return null
  const waiting = await deps.store.listListings(userId, AWAITING_MAIL)
  const hit = waiting
    .filter((l) => getSite(l.siteId)?.domains.some((d) => domainMatches(sender, d)))
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0]
  return hit ? `${PS_REF_PREFIX}${hit.id}` : null
}

// ───────────── report ─────────────

export async function buildPeopleSearchReport(deps: Deps, userId: string): Promise<PeopleSearchReport> {
  const { store } = deps
  const [mode, scan, results, listings, runs] = await Promise.all([store.peopleSearchMode(userId), store.latestScan(userId), store.latestSiteResults(userId), store.listListings(userId), store.listOptOutRuns(userId)])
  const base = `${deps.env.publicUrl}/api/people-search`
  const resultBySite = new Map(results.map((r) => [r.siteId, r]))
  const lastRun = new Map<string, (typeof runs)[number]>()
  for (const r of runs) if (r.kind === 'opt_out' || r.outcome === 'submitted') lastRun.set(r.listingId, r)

  const toListing = (l: ListingRecord): PeopleSearchListing => {
    const run = lastRun.get(l.id)
    return {
      id: l.id,
      siteId: l.siteId,
      listingUrl: l.listingUrl,
      name: l.name,
      age: l.age,
      locations: l.locations,
      relatives: l.relatives,
      verdict: l.verdict,
      reasons: l.reasons,
      status: l.status,
      needs: l.needs,
      screenshotUrl: l.screenshotKey ? `${base}/listings/${l.id}/screenshot` : null,
      firstSeenAt: l.firstSeenAt,
      lastSeenAt: l.lastSeenAt,
      optOut: run ? { at: run.at, outcome: run.outcome, notes: run.notes, screenshotUrl: run.screenshotKey ? `${base}/listings/${l.id}/opt-out/screenshot` : null, dryRun: run.dryRun } : null,
    }
  }

  const sites: PeopleSearchSiteRow[] = peopleSearchSites
    .filter((s) => s.active)
    .map((site) => {
      const r = resultBySite.get(site.id)
      const mine = listings.filter((l) => l.siteId === site.id && l.status !== 'rejected')
      let status: PeopleSearchSiteRow['status']
      if (mine.some((l) => l.verdict === 'match' || l.approved)) status = 'found'
      else if (mine.length) status = 'possible'
      else if (!searchable(site)) status = 'skipped'
      else if (!r && scan?.trigger === 'audit' && !site.plainSearch) status = 'skipped'
      else if (r?.outcome === NOT_SEARCHABLE) status = 'skipped'
      else if (!r || r.outcome === POSTPONED) status = 'pending'
      else if (r.outcome === 'found' || r.outcome === 'none') status = 'not_found'
      else status = 'error'
      const note =
        status === 'skipped'
          ? r?.outcome === NOT_SEARCHABLE
            ? 'Not scanned. Its search needs a detail your profile does not have, such as your city and state.'
            : `Not scanned. ${searchable(site) ? 'It is not part of the free audit.' : site.noSearch ?? 'It cannot be searched without an account.'}`
          : status === 'error'
            ? r!.outcome === 'blocked'
              ? 'The site would not show results: it blocked the search or asked for payment.'
              : `The search did not complete (${r!.outcome.replace('_', ' ')}).`
            : status === 'not_found'
              ? 'None of the listings we could read is clearly you. That does not prove you are not listed.'
              : r?.outcome === POSTPONED
                ? 'Not scanned this time. It goes near the front of the next scan.'
                : ''
      return {
        siteId: site.id,
        name: site.name,
        domain: site.domains[0]!,
        status,
        note,
        searchedAt: r?.at ?? null,
        resultsScreenshotUrl: r?.screenshotKey ? `${base}/sites/${site.id}/screenshot` : null,
        manualOptOut: !optOutAutomatable(site),
        optOutUrl: site.optOutUrl === 'unknown' ? null : site.optOutUrl,
        listings: mine.map(toListing),
      }
    })
  const order: Record<PeopleSearchSiteRow['status'], number> = { found: 0, possible: 1, error: 2, pending: 3, not_found: 4, skipped: 5 }
  sites.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name))

  // A scan waiting in line reads as running, never as failed: the app has no word for "queued" yet.
  const status = !scan ? null : scan.status === 'done' || scan.status === 'failed' ? scan.status : scanInProgress(scan, Date.now()) ? 'running' : 'failed'
  const fullAt = scan ? await lastFullScanAt(deps, userId, scan) : null
  return {
    mode,
    // Only a profile with removal is re-scanned on a schedule; a free account has no next date to show.
    nextScanAt: fullAt && (await removalAccess(deps, userId)).removal ? fullAt + RESCAN_INTERVAL_MS : null,
    scan: scan && status ? { id: scan.id, status, trigger: scan.trigger, startedAt: scan.startedAt, finishedAt: scan.finishedAt, sitesSearched: scan.sitesSearched, sitesTotal: scan.sitesTotal } : null,
    totals: {
      sites: sites.filter((s) => s.status !== 'skipped').length,
      found: sites.filter((s) => s.status === 'found').length,
      possible: sites.filter((s) => s.status === 'possible').length,
      notFound: sites.filter((s) => s.status === 'not_found').length,
      optedOut: listings.filter((l) => l.status === 'opted_out' || l.status === 'removed').length,
    },
    sites,
  }
}

// ───────────── routes ─────────────

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export function peopleSearchRoutes(app: Hono<Vars>, deps: Deps, input: Input) {
  const { store } = deps
  const png = async (c: Context, key: string | null) => {
    const data = key ? await store.readFile(key) : null
    if (!data) return c.json({ error: 'not_found' }, 404)
    return c.body(new Uint8Array(data), 200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' })
  }

  app.get('/api/people-search', async (c) => {
    await rescanOnVisit(deps, c.get('profileId')).catch((err) => deps.log.error('re-scan on visit failed', { err }))
    return c.json(await buildPeopleSearchReport(deps, c.get('profileId')))
  })

  app.post('/api/people-search/scan', async (c) => {
    const profileId = c.get('profileId')
    const customer = await store.getCustomer(profileId)
    if (!customer?.legalName) return c.json({ error: 'profile_incomplete', message: 'Add your legal name (and city and state) first.' }, 409)
    const last = await store.latestScan(profileId)
    if (scanInProgress(last, Date.now())) return c.json({ error: 'scan_running', message: 'A scan is already running.' }, 409)
    if (deps.env.mode === 'cloud' && last && Date.now() - last.startedAt < MANUAL_SCAN_INTERVAL_MS) return c.json({ error: 'scan_rate_limited', message: 'You can scan once a day.' }, 429)
    await startScan(deps, profileId, 'manual')
    return c.json(await buildPeopleSearchReport(deps, profileId))
  })

  app.post('/api/people-search/listings/:id/confirm', async (c) => {
    const profileId = c.get('profileId')
    const { isMe } = await input(c, ConfirmListingInput)
    const done = await answerListing(deps, profileId, c.req.param('id'), isMe)
    if (!done) return c.json({ error: 'not_found' }, 404)
    return c.json(await buildPeopleSearchReport(deps, profileId))
  })

  app.get('/api/people-search/hints', async (c) => c.json(await store.getSearchHints(c.get('profileId'))))

  app.post('/api/people-search/hints', async (c) => {
    const profileId = c.get('profileId')
    const hints = await input(c, SearchHintsInput)
    await saveHints(deps, profileId, hints)
    return c.json({ ok: true })
  })

  app.get('/api/people-search/listings/:id/screenshot', async (c) => {
    const l = await store.getListing(c.get('profileId'), c.req.param('id'))
    return png(c, l?.screenshotKey ?? null)
  })

  app.get('/api/people-search/listings/:id/opt-out/screenshot', async (c) => {
    const runs = await store.listOptOutRuns(c.get('profileId'), c.req.param('id'))
    const last = [...runs].reverse().find((r) => r.screenshotKey)
    return png(c, last?.screenshotKey ?? null)
  })

  app.get('/api/people-search/sites/:siteId/screenshot', async (c) => {
    const r = (await store.latestSiteResults(c.get('profileId'))).find((x) => x.siteId === c.req.param('siteId'))
    return png(c, r?.screenshotKey ?? null)
  })
}
