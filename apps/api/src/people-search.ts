// People-search: the free audit scan, the report, the customer's "Is this you?" answers, dry-run plans, and
// recognising a site's confirmation email. Every function acts on one profile id handed in by the caller (routes get
// it from tenancy.ts, jobs from their payload); no query here crosses profiles.
//
// Flow: POST /api/people-search/scan (or the daily tick, when a site's turn has come) → people-search-scan job → browser /search per catalog site,
// a few at a time → core.matchListing() scores each candidate → match/possible listings are stored with their
// screenshots and become "Is this you?" tasks → the customer confirms → (mode approve/auto) the agent's
// people_search_opt_out tool submits the site's form → the site's confirmation email is tagged here → the agent opens
// its link → a later scan reads the listing's own page; only when that page no longer shows the person is the listing
// called removed, and a removed listing that returns is opened again.

import { auditFacts, optOutAutomatable, optOutTarget, peopleSearchSites, searchable, siteNeeds, type PeopleSearchSite } from '@sepia/broker-data/people-search'
import { type AgainFor, AWAITING_MAIL, browserModelConfigured, checkScanBudget, formDoor, handoffTask, NEEDS_LABEL, noteBudgetStop, noteScanShare, OPT_OUT_DUE, OPT_OUT_ROUNDS, PEOPLE_SEARCH_TURN_NOTE, PS_REF_PREFIX, readConfig, removalWaitingUsd, researchListings, searchVariants, type SharedLimit, splitName } from '@sepia/agent'
import {
  ConfirmListingInput,
  HANDOVER_ANSWERS,
  LISTING_ANSWERS,
  LOOK_ANSWERS,
  NotReadyError,
  SearchHintsInput,
  type FillResult,
  type InboundMail,
  type ListingFact,
  type ListingStatus,
  SearchOutcome,
  type PeopleSearchAttempt,
  type PeopleSearchListing,
  type PeopleSearchMode,
  type PeopleSearchReport,
  type PeopleSearchSiteRow,
  type ScanTrigger,
  type SearchCandidate,
  type SearchRequest,
  type SearchResult,
  wantsFirst,
  type WantsFirst,
} from '@sepia/contracts'
import { domainMatches, domainOf, isCommonName, matchListing, missingBirthDetail, sameRecord, SEARCH_AGAIN_DAYS, type MatchProfile, type MatchResult } from '@sepia/core'
import { isHidden, normalizeListingUrl, OUTAGES, ProfileGoneError, type AttemptProof, type AttemptRecord, type ListingRecord, type SiteQuery } from '@sepia/db'
import type { Context, Hono } from 'hono'
import { mayAct, normName, startRefusal } from './authorization.ts'
import { aboutThem, dependentName, withoutBirthYearAsk } from './about.ts'
import { TURN_ON_REMOVAL } from './audit-only.ts'
import { removalAccess, sharedLimitOf } from './billing.ts'
import { pictureCache } from './app-version.ts'
import { allowOtherNames, allowRemoval, allowSearch, type Refusal } from './identity.ts'
import { listingPageLine, listingPageState, pagesShowManyNamesakes, samePage } from './people-search-proof.ts'
import { siteAsKnown, siteFormLink } from './playbook.ts'
import { isReviewProfile } from './review-ids.ts'
import { applyLookAnswer, wakeCase } from './case-removal.ts'
import { caseChanged, openRound, roomForRound } from './case-work.ts'
import { investigatorFor, webSwitched } from './investigator.ts'
import { caseNow } from './case-now.ts'
import { clearingSearches, FROM_PERSON, knownPerson, type KnownPerson } from './case-file.ts'
import { getSite, sitesOf } from './sites.ts'
import type { Vars } from './tenancy.ts'
import type { Deps } from './wiring.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** What a scan may be asked again after, in cloud (dev and self: any time). Gentle on the sites. */
export const MANUAL_SCAN_INTERVAL_MS = DAY
/** A free account that comes back this long after its last audit gets a fresh one (`rescanOnVisit`). */
export const FRESH_AUDIT_MS = 30 * DAY
const [USUAL_MS, SOON_MS, APART_MS] = [SEARCH_AGAIN_DAYS.usual * DAY, SEARCH_AGAIN_DAYS.soon * DAY, SEARCH_AGAIN_DAYS.apart * DAY]
/** For this long after an opt-out was sent its site is searched soon, to see whether the listing is gone. Then as usual. */
const WATCH_SENT_MS = 3 * SOON_MS
/** For this long after a listing came back its site is searched soon. */
const WATCH_RETURNED_MS = 365 * DAY
/**
 * Sites whose search failed are retried daily (stronger model), at most this many times and only this long after the
 * full scan they failed in. Counted from the full scan, not from the last try: every retry writes a fresh result, so
 * a window measured from the newest result never closes.
 */
const RETRY_WINDOW_MS = 4 * DAY
export const MAX_RETRY_SCANS = 3
/** A scan still "running" after this is treated as dead (the job expired). Counted from when the job began. */
const STALE_SCAN_MS = 2 * HOUR
/** An opt-out was sent, so the listing should disappear: a scan reads its page to see whether it has. */
export const SENT: readonly ListingStatus[] = ['submitted', 'awaiting_email', 'opted_out']
/** Sites take days to act on an opt-out. A listing still showing after this long counts as a failed try. */
export const STILL_LISTED_GRACE_MS = 7 * DAY
/** A confirmation email that has not come this long after the form was sent is not coming. */
export const CONFIRMATION_DEADLINE_MS = 2 * DAY
/** How long the email of an opt-out that was stopped after sending is still expected, so it is not given to another listing. */
const STOPPED_MAIL_MS = 7 * DAY
/**
 * An opt-out that was stopped after its form went out: the record could not be confirmed as the person's, or they
 * then said "Not me". Its confirmation email may still come, and must never be opened.
 */
const stoppedAfterSending = (l: ListingRecord, now: number) => ((l.status === 'manual' && l.needs === 'pick') || l.status === 'rejected') && l.submittedAt != null && now - l.submittedAt < STOPPED_MAIL_MS
/**
 * "Possibly you" listings nobody answered are other people's records until proven otherwise. One is deleted this long
 * after a scan last saw it. That is sooner than most sites are searched again: if it is still there then, it is asked anew.
 */
export const UNANSWERED_KEEP_MS = 35 * DAY
/** A scan may wait this long for its turn in the queue (one runs at a time) before it is treated as lost. */
const STALE_QUEUE_MS = DAY
/** A person whose round waits for others to end is looked at again after this long. */
const ROUND_WAIT_S = 60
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
 * sites take turns: in catalog order the same tail would be left out every time. Ties keep the catalog order.
 */
export function scanOrder(sites: readonly PeopleSearchSite[], listings: readonly { siteId: string; status: ListingStatus }[], searchedAt: ReadonlyMap<string, number>): PeopleSearchSite[] {
  const listed = new Set(listings.filter((l) => !SETTLED.includes(l.status)).map((l) => l.siteId))
  const rank = (s: PeopleSearchSite) => (listed.has(s.id) ? -1 : (searchedAt.get(s.id) ?? 0))
  return sites.map((site, i) => ({ site, i })).sort((a, b) => rank(a.site) - rank(b.site) || a.i - b.i).map((x) => x.site)
}

/** When a site was last searched for a profile (null: never, under the name it has now), and when its next turn comes. */
export interface SearchTurn {
  triedAt: number | null
  dueAt: number
}
/** A day early is on time: the sites of one scan are searched over an hour or more, and should stay together. */
export const isDue = (t: SearchTurn, now: number) => now >= t.dueAt - DAY

/**
 * When a site that was searched is searched again (docs/spend-limits.md "How often a site is searched again"): about every three
 * months, and after 30 days where there is something to see. That is: an opt-out was sent, a listing was just removed
 * (one more look, to see whether it is back), a listing came back within the last year, or the person took back a "Not me".
 */
export function searchAgainAt(triedAt: number, listings: readonly Pick<ListingRecord, 'status' | 'name' | 'submittedAt' | 'approvedAt' | 'removedAt' | 'returnedAt'>[]): number {
  let at = triedAt + USUAL_MS
  for (const l of listings) {
    if (l.status === 'rejected') continue
    if (l.returnedAt !== null && triedAt < l.returnedAt + WATCH_RETURNED_MS) at = Math.min(at, triedAt + SOON_MS)
    if (l.status === 'found' && !l.name) at = Math.min(at, triedAt + SOON_MS)
    if (SENT.includes(l.status)) {
      const sent = l.submittedAt ?? l.approvedAt ?? triedAt
      const from = Math.max(triedAt, sent)
      if (from < sent + WATCH_SENT_MS - DAY) at = Math.min(at, from + SOON_MS)
    }
    if (l.status === 'removed' && l.removedAt !== null && triedAt < l.removedAt + SOON_MS - DAY) at = Math.min(at, l.removedAt + SOON_MS)
  }
  return at
}

/** The turn of every searchable site for one profile. A changed legal name starts all of them again. */
export async function searchTurns(deps: Pick<Deps, 'store'>, userId: string): Promise<ReadonlyMap<string, SearchTurn>> {
  const since = (await deps.store.eventStats(userId, 'name_changed')).lastAt ?? 0
  const [searched, looked, listings] = await Promise.all([deps.store.lastSearchedAt(userId, [POSTPONED, NOT_SEARCHABLE], since), deps.store.lastSearchedAt(userId, [POSTPONED], since), deps.store.listListings(userId)])
  return new Map(
    scanSites().map((s): [string, SearchTurn] => {
      const triedAt = searched.get(s.id) ?? null
      if (triedAt !== null) return [s.id, { triedAt, dueAt: searchAgainAt(triedAt, listings.filter((l) => l.siteId === s.id)) }]
      // It could not be searched with the details on file: looked at again later, in case they are there by then.
      const at = looked.get(s.id)
      return [s.id, { triedAt, dueAt: at === undefined ? 0 : at + SOON_MS }]
    }),
  )
}

/** Has no search that needs a model been run for this profile (under its name)? Then the next full scan is its first. */
export const neverFullySearched = (turns: ReadonlyMap<string, SearchTurn>): boolean => !scanSites().some((s) => !s.plainSearch && turns.get(s.id)!.triedAt !== null)

/** Waiting for its turn or being worked on. A scan that is only waiting in line is not a failed scan. */
export const scanInProgress = (scan: { status: string; startedAt: number; round?: unknown } | null | undefined, now: number): boolean =>
  // A round of the investigator ends itself (case-work.ts), after hours if need be.
  !!scan && ((scan.status === 'queued' && now - scan.startedAt < STALE_QUEUE_MS) || (scan.status === 'running' && (!!scan.round || now - scan.startedAt < STALE_SCAN_MS)))
/**
 * Worth another try soon: the page gave no answer that could be read. Not a human check and not a refusal: those are the
 * site's answer to an automated browser. Asking again tomorrow gets the same one, so the site waits for its next turn.
 */
const TRY_AGAIN: ReadonlySet<string> = new Set(['failed'])
/**
 * A human check that comes and goes (catalog `humanCheck`, seen both ways): asked again on another day, and not sooner than this. Within the
 * days a failed site is retried (`RETRY_WINDOW_MS`) that is once. The check itself is left alone as ever.
 */
const CHECK_AGAIN_MS = 3 * DAY
export const worthAnotherTry = (site: Pick<PeopleSearchSite, 'humanCheck'> | undefined, r: { outcome: string; at: number }, now: number): boolean =>
  TRY_AGAIN.has(r.outcome) || (r.outcome === 'captcha_failed' && site?.humanCheck === 'sometimes' && now - r.at >= CHECK_AGAIN_MS - HOUR)
export const ANSWERED: ReadonlySet<string> = new Set(['found', 'none'])
/** A site that let us in and showed nothing before it gets something, in the person's report. */
export const WANTS_NOTE: Record<WantsFirst, string> = {
  wants_agreement: 'The site wants a legal agreement accepted before it shows anything. We accept none for you.',
  wants_email: 'The site wants an email address before it shows anything. We do not give it yours.',
  wants_card: 'The site wants a payment card before it shows anything. We give none.',
  wants_account: 'The site wants an account before it shows anything. We make none for you.',
  left_site: 'The site sends the search on to another company. We did not go there.',
}
/** The site turned the search away: the other names are not tried there either. */
const TURNED_AWAY: ReadonlySet<string> = new Set(['captcha_failed', 'blocked'])
/** Found or confirmed, but no opt-out is out for it: what a name change puts back to "is this you?". */
const NOT_SUBMITTED: readonly ListingStatus[] = ['found', 'confirmed', 'reappeared', 'manual', 'failed']
const OLD_NAME_REASON = 'Found under the name this profile had before.'
export const OTHER_PERSON_REASON = 'This address showed a different person when you confirmed it.'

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

interface MayUseAi {
  /** Only asking, so the person is not told (the daily tick asks every day). */
  quiet?: boolean
  /** The site was searched before: removal goes first (budget.ts `checkScanBudget`). */
  again?: boolean
}

/** What the removal work waiting now will cost: this person's, and that of everybody who shares the plan's limit. */
async function removalFirst(deps: Deps, userId: string, shared: SharedLimit | null, now: number): Promise<AgainFor> {
  const waiting = (id: string) => removalWaitingUsd({ store: deps.store, env: deps.env.raw }, id, now)
  const ownUsd = await waiting(userId)
  const others = await Promise.all((shared?.memberIds ?? []).filter((id) => id !== userId).map(waiting))
  return { ownUsd, planUsd: others.reduce((n, usd) => n + usd, ownUsd) }
}

/**
 * May a scan spend no more for this profile? True when the profile, the household whose plan pays for it, or the whole
 * service today is over a spend cap, when scanning has used its share of one (SPEND_CAP_SCAN_SHARE), or when a site
 * would be searched again with money that waiting removal work needs: then no search that calls a model is started.
 */
async function overSpendCap(deps: Deps, userId: string, opts: MayUseAi = {}): Promise<boolean> {
  const now = Date.now()
  const shared = await sharedLimitOf(deps, userId, now)
  const budget = await checkScanBudget(deps.store, readConfig(deps.env.raw).caps, userId, now, shared, opts.again ? await removalFirst(deps, userId, shared, now) : null)
  if (!opts.quiet) {
    if (budget.stop) await noteBudgetStop(deps.store, userId, budget, now, { sending: (await removalAccess(deps, userId)).removal })
    else await noteScanShare(deps.store, userId, budget, now)
  }
  return budget.stop !== null || budget.share !== null
}

/**
 * May a scan for this profile use a model? PEOPLE_SEARCH_AI: `paid` (default: only for a plan that was bought, also
 * during the beta; self-hosted with a key counts), `on` (everyone) or `off` (nobody). Never without a model for the
 * browser service, never in an audit-only install, and never over the spend cap: the scan then reads what plain code
 * can, like the free audit, and the full scan follows when there is room.
 *
 * Asked when a scan starts and again before every search in it: a plan that ended, or somebody on it who was
 * removed, while the scan ran pays for no further search.
 */
export async function scanMayUseAi(deps: Deps, userId: string, opts: MayUseAi = {}): Promise<boolean> {
  if (deps.env.auditOnly || !browserModelConfigured(deps.env.raw)) return false
  const setting = deps.env.raw.PEOPLE_SEARCH_AI?.trim().toLowerCase() || 'paid'
  if (setting !== 'on') {
    if (setting !== 'paid') return false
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
/**
 * PEOPLE_SEARCH_EXTRA_SEARCHES: searches per site beyond the first, for the other names and past cities the person
 * listed (default 3, 0 turns them off). They run as plain code only (`useAi: false`), on the sites plain code can
 * read, so they cost no model call on any plan.
 *
 * PEOPLE_SEARCH_EXTRA_AI_SEARCHES: the same on sites only the model can read (default 0, at most 2). Each one is a
 * paid model run on every scan, and nothing here caps what a profile's searches cost, so it is off until the operator
 * turns it on.
 */
export const extraSearches = (deps: Deps, plain: boolean) => (plain ? num(deps.env.raw.PEOPLE_SEARCH_EXTRA_SEARCHES, 3, 0, 6) : Math.min(num(deps.env.raw.PEOPLE_SEARCH_EXTRA_SEARCHES, 3, 0, 6), num(deps.env.raw.PEOPLE_SEARCH_EXTRA_AI_SEARCHES, 0, 0, 2)))
/** Listings read per results page, and "Is this you?" questions asked per scan (the rest wait in the report). */
export const MAX_LISTINGS = 40
const MAX_QUESTIONS = 5
const strongModel = (deps: Deps) => deps.env.raw.BROWSER_MODEL_STRONG?.trim() || undefined
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const failedResult = (notes: string): SearchResult => ({ outcome: 'failed', candidates: [], finalUrl: null, screenshot: null, notes, steps: 0, model: '', seconds: 0 })

/** Our own browser or model was down: nothing the site did. */
export const isOurs = (reason: string | null | undefined): boolean => !!reason && OUTAGES.includes(reason)

/** What one search did, as the browser service reports it. An older service, or one that did not answer, sends no proof: then only what is known here. */
function proofOf(req: SearchRequest, res: SearchResult, startedAt: number): AttemptProof {
  return res.proof ?? { startUrl: req.url, finalUrl: res.finalUrl, pageTitle: null, searchedName: req.inputs.fullName, searchedPlace: null, startedAt, finishedAt: Date.now(), answer: null, browser: null }
}

/** What a job of the investigator adds to a search (case-work.ts). */
export interface SearchLimits {
  /** Where its cost is written. Default: the scan. */
  ref?: string
  /** Sets the money for one model search aside, right before each try. */
  room?: () => Promise<'ok' | 'busy' | 'none'>
  /** Asked after the wait for the site: is it still wanted? If not, NotReadyError. */
  ready?: () => Promise<boolean>
}

/**
 * One browser search, retried once after a pause on the stronger model when the page could not be read (timeout,
 * layout). A human check or a refusal is not retried. The spend cap is checked before each try that may use a model,
 * and what each try cost goes into the ledger. Every try is kept with its proof; `attemptId` is the last one's.
 */
export async function searchWithRetry(deps: Deps, site: PeopleSearchSite, req: SearchRequest, meter: { userId: string; scanId: string; again: boolean; label: string } & SearchLimits, tries = 2): Promise<{ res: SearchResult; attemptId?: string }> {
  const search = deps.browser.search?.bind(deps.browser)
  if (!search) return { res: failedResult('The browser service cannot search.') }
  let attemptId: string | undefined
  let res: SearchResult = failedResult('not searched')
  // What the site cost over both tries, so the stored result carries all of it.
  let spent: number | null = null
  for (let attempt = 0; attempt < (req.useAi === false ? 1 : tries); attempt++) {
    if (attempt === 1) await sleep(retryDelay(deps))
    // The cap was reached (or the plan ended) while this scan ran: the rest is read by plain code only.
    let useAi = req.useAi !== false && (await scanMayUseAi(deps, meter.userId, { again: meter.again }))
    if (useAi && meter.room && (await meter.room()) !== 'ok') {
      // The first try is still worth making by plain code. A second one was for a stronger model.
      if (attempt > 0) break
      useAi = false
    }
    const model = attempt === 1 && useAi ? strongModel(deps) : undefined
    const startedAt = Date.now()
    try {
      res = await search({ ...req, ...(useAi ? {} : { useAi: false }), ...(model ? { model } : {}) }, meter.ready ? { ready: meter.ready } : {})
    } catch (err) {
      if (err instanceof NotReadyError) throw err
      // The browser service could not be reached or did not answer: ours, not the site's.
      res = { ...failedResult(err instanceof Error ? err.message.slice(0, 300) : 'search failed'), reason: 'unreachable' }
    }
    if (res.costUsd != null) spent = (spent ?? 0) + res.costUsd
    await deps.store.addBrowserSpend(meter.userId, 'scan', res, { ref: meter.ref ?? meter.scanId, target: `ps:${site.id}` }).catch((err) => deps.log.error('spend not recorded', { err }))
    // Without its record a search counts for nothing: when this fails, the site has no result.
    attemptId = await deps.store.addSearchAttempt(meter.userId, { scanId: meter.scanId, siteId: site.id, label: meter.label, outcome: res.outcome, notes: res.notes, screenshot: res.screenshot, proof: proofOf(req, res, startedAt), listed: res.candidates.map((c) => c.listingUrl), ...(res.why ? { why: res.why } : {}), ...(res.reason ? { reason: res.reason } : {}) })
    // A search our own side could not run is kept off the site's record: it must not make a healthy site look broken.
    if (useAi && !res.reason) await deps.store.recordSiteStat(site.id, ANSWERED.has(res.outcome) ? 'searched' : res.outcome === 'captcha_failed' ? 'captcha_failed' : 'search_failed', res.model).catch(() => {})
    // No model on the browser service: a second try would be the same search again.
    if (!TRY_AGAIN.has(res.outcome) || !useAi || res.reason === 'no_model_key') break
  }
  return { res: { ...res, costUsd: spent }, attemptId }
}

/** What this profile's listings are matched against. `given`: with these details in place of the saved ones. */
export async function matchProfileFor(deps: Deps, userId: string, given?: SearchHintsInput): Promise<{ profile: MatchProfile; legalName: string; city: string | null; region: string | null; birthYear: number | null; hints: SearchHintsInput } | null> {
  const c = await deps.store.getCustomer(userId)
  if (!c?.legalName) return null
  const hints = given ?? (await deps.store.getSearchHints(userId))
  const phones = (hints.phones ?? []).filter((p): p is string => !!p)
  // A full date of birth, when given, stands in for the year.
  const birthYear = hints.birthYear ?? (hints.birthDate ? Number(hints.birthDate.slice(0, 4)) : null)
  return {
    legalName: c.legalName,
    city: c.city,
    region: c.region,
    birthYear,
    hints: { ...hints, birthYear },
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
      sameNameRelative: namesakeOf(hints),
    },
  }
}

/** The relative with the same name, as the matching takes it. Null when there is none, or nobody said. */
export const namesakeOf = (hints: SearchHintsInput): NonNullable<MatchProfile['sameNameRelative']> | null => (hints.sameNameRelative?.has ? { birthYear: hints.sameNameRelative.birthYear ?? null } : null)

/**
 * The sites whose turn has come and that may be searched now. A site only a model can read waits while there is no room for
 * it: a first search for room under the scans' share, a later one also until removal has what it needs. Sites plain code
 * reads cost no model money and never wait. `audit`: no model for any of them.
 */
async function dueSites(deps: Deps, userId: string, turns: ReadonlyMap<string, SearchTurn>, dead: ReadonlySet<string>, now: number): Promise<{ sites: PeopleSearchSite[]; audit: boolean }> {
  const due = scanSites().filter((s) => !dead.has(s.id) && isDue(turns.get(s.id)!, now))
  if (!due.length) return { sites: [], audit: true }
  const first = (s: PeopleSearchSite) => turns.get(s.id)!.triedAt === null
  const plain = due.filter((s) => s.plainSearch)
  if (due.some(first) && (await scanMayUseAi(deps, userId, { quiet: true }))) {
    const again = due.every(first) || (await scanMayUseAi(deps, userId, { quiet: true, again: true }))
    return { sites: again ? due : due.filter((s) => first(s) || s.plainSearch), audit: false }
  }
  if (!due.every(first) && (await scanMayUseAi(deps, userId, { quiet: true, again: true }))) return { sites: due, audit: false }
  return { sites: plain, audit: true }
}

/**
 * Queue a scan. Creates the scan row now (`queued`) so the report shows it at once; `runScan` marks it running. Null
 * when this profile may not be searched (identity.ts: a dependent nobody vouched for, or an account that has had too
 * many names searched), or when it is no site's turn.
 *
 * Which sites: the ones given; else all of them for a first full scan; else the ones whose turn has come. Somebody who asks
 * for a scan on the hosted service also gets the sites plain code reads, and on their own machine every site: it is their key.
 * `everything`: all the sites this profile can have searched, whosever turn it is.
 */
export async function startScan(deps: Deps, userId: string, trigger: ScanTrigger, siteIds?: string[], opts: { everything?: boolean; follow?: string } = {}): Promise<string | null> {
  // The store reviewers' demo account is never searched for (review.ts).
  if (isReviewProfile(userId)) return null
  if (!(await allowSearch(deps, userId)).ok) return null
  const mode = await deps.store.peopleSearchMode(userId)
  // Sites that turn every search away right now are left out: searching them costs money and finds nothing.
  const { sites: dead } = await deps.store.deadEnds()
  const turns = await searchTurns(deps, userId)
  const everything = opts.everything || neverFullySearched(turns) || (trigger === 'manual' && deps.env.mode !== 'cloud')
  let audit: boolean
  let chosen: PeopleSearchSite[]
  let skipped = 0
  let later = 0
  if (siteIds || everything || trigger === 'audit') {
    const again = (siteIds ?? scanSites().map((s) => s.id)).every((id) => turns.get(id)?.triedAt != null)
    audit = trigger === 'audit' || !(await scanMayUseAi(deps, userId, { again }))
    const all = audit ? auditSites() : scanSites()
    chosen = siteIds ? all.filter((s) => siteIds.includes(s.id)) : all.filter((s) => !dead.has(s.id))
    skipped = trigger === 'retry' ? 0 : all.length - chosen.length
  } else {
    const due = await dueSites(deps, userId, turns, dead, Date.now())
    audit = due.audit
    const wanted = new Set([...due.sites, ...(trigger === 'manual' ? auditSites() : [])].map((s) => s.id))
    chosen = scanSites().filter((s) => wanted.has(s.id) && !dead.has(s.id))
    if (!chosen.length) return null
    later = trigger === 'manual' ? scanSites().filter((s) => !wanted.has(s.id) && !dead.has(s.id)).length : 0
  }
  const total = chosen.length
  const by = trigger
  if (audit) trigger = 'audit'
  const scanId = await deps.store.createScan(userId, { trigger, mode, sitesTotal: total })
  const summary =
    { manual: 'You started a people-search scan.', scheduled: 'Scheduled people-search scan started.', audit: 'Scheduled people-search scan started.', retry: opts.follow ?? `Trying ${total} people-search site${total === 1 ? '' : 's'} again that could not be searched last time.` }[by] +
    (later ? ` ${later} other site${later === 1 ? ' is' : 's are'} searched when ${later === 1 ? 'its' : 'their'} turn comes.` : '') +
    (skipped ? ` ${skipped} site${skipped === 1 ? '' : 's'} could not be searched lately and will be tried again within a week.` : '')
  await deps.store.addEvent(userId, { actor: by === 'manual' ? 'user' : 'system', kind: 'ps_scan_queued', ref: null, summary, data: { scanId, mode, trigger } })
  await deps.jobs.enqueueScan({ userId, scanId, siteIds: chosen.map((s) => s.id), ...(audit ? { audit } : {}) })
  return scanId
}

/**
 * The daily people-search tick, per customer, like the letters' tick: the first scan, then a scan of the sites whose turn has
 * come (at most one a week), and a daily retry (stronger model) of sites whose search failed, a few times after each scan.
 * Nobody has to press anything.
 *
 * The scheduled scans and the retries are for profiles whose plan includes removal: it is how Sepia checks a listing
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
    // Deadlines do not wait for a scan: an opt-out whose confirmation email never came is settled every day.
    if (!deps.env.auditOnly) await settleWaiting(deps, userId, now)
    const last = await deps.store.latestScan(userId)
    if (scanInProgress(last, now)) continue
    if (last && !(await removalAccess(deps, userId)).removal) continue
    // The legal name changed after the last search began, and no search for the new name followed (the profile was
    // paused then, or the scan could not be queued): it is due now.
    const renamed = !!last && (await deps.store.countEvents(userId, 'name_changed', last.startedAt + 1)) > 0
    const turns = await searchTurns(deps, userId)
    // Someone who had the free audit and has since bought a plan gets the full scan now.
    const bought = last?.trigger === 'audit' && neverFullySearched(turns) && (await scanMayUseAi(deps, userId, { quiet: true }))
    if (!last || renamed || bought) {
      if (await startScan(deps, userId, 'scheduled')) queued++
      continue
    }
    const fullAt = await lastFullScanAt(deps, userId, last)
    if (now - fullAt >= APART_MS) {
      const due = await dueSites(deps, userId, turns, dead, now)
      if (due.sites.length) {
        if (await startScan(deps, userId, 'scheduled', due.sites.map((s) => s.id))) queued++
        continue
      }
    }
    // A free audit is not retried.
    if (last.trigger === 'audit') continue
    // A failed search is retried only in the days after the full scan. A postponed site did not fail: it waits for
    // room under the cap, whenever that comes. Both count against the same few retry scans per full scan.
    const failedOk = now - fullAt <= RETRY_WINDOW_MS
    const waiting = (await deps.store.latestSiteResults(userId)).filter((r) => {
      const site = getSite(r.siteId)
      return ((failedOk && worthAnotherTry(site, r, now)) || r.outcome === POSTPONED) && !dead.has(r.siteId) && now - r.at >= 20 * HOUR && !!site && searchable(site)
    })
    if (!waiting.length || (await deps.store.retryScansSince(userId, fullAt)) >= MAX_RETRY_SCANS) continue
    // Without a model (over the cap, or no key) only failed sites that plain code reads are worth another try. A site
    // that was searched before gives way to removal here too.
    const [first, again] = [await scanMayUseAi(deps, userId, { quiet: true }), await scanMayUseAi(deps, userId, { quiet: true, again: true })]
    const retry = waiting.filter((r) => (turns.get(r.siteId)?.triedAt == null ? first : again) || (r.outcome !== POSTPONED && !!getSite(r.siteId)!.plainSearch))
    if (retry.length && (await startScan(deps, userId, 'retry', retry.map((r) => r.siteId)))) queued++
  }
  const expired = await deps.store.expireUnanswered(now - UNANSWERED_KEEP_MS)
  await deps.store.forgetOldNames(now - 366 * DAY)
  if (expired) deps.log.info('unanswered possible listings deleted', { expired })
  return queued
}

/**
 * Opt-outs waiting on a confirmation email, checked daily. No email two days after the form was sent: a site that is
 * known to send one gets the form again, once, and then the listing is marked failed so the operator sees it (the
 * health check alerts, ops.ts); a site that may not send one at all moves on to "submitted". Either way a scan reads
 * the listing's page to see if it is gone. The person gets no card: the forms went out, and there is nothing only
 * they could do.
 */
export async function settleWaiting(deps: Deps, userId: string, now = Date.now()): Promise<number> {
  const { store } = deps
  let settled = 0
  // A case looks at the listing first, and then decides (case-file.ts `listingState`).
  if ((await investigatorFor(deps, userId)) === 'on') return 0
  const waiting = await store.listListings(userId, ['awaiting_email'])
  const all = waiting.length ? await store.listListings(userId) : []
  // Sites where a stopped opt-out may still get its email: mail from them that names no listing is closed unopened
  // (`peopleSearchRefFor`), so a missing email says nothing about the listings waiting there. They wait it out.
  const stoppedSites = waiting.length ? new Set((await store.listListings(userId, ['manual', 'rejected'])).filter((l) => stoppedAfterSending(l, now)).map((l) => l.siteId)) : new Set<string>()
  for (const l of waiting) {
    const since = Math.max(l.submittedAt ?? l.lastSeenAt, l.confirmMailAt ?? 0)
    if (now - since < CONFIRMATION_DEADLINE_MS || stoppedSites.has(l.siteId)) continue
    const site = getSite(l.siteId)
    if (!site) continue
    settled++
    const data = { listingId: l.id, siteId: site.id, mailSeen: l.confirmMailAt != null }
    if (site.confirmation !== 'email_link') {
      await store.setListingStatus(userId, l.id, 'submitted', { retryAt: null })
      await store.addEvent(userId, { actor: 'system', kind: 'ps_confirmation_not_needed', ref: null, summary: `${site.name} sent no confirmation email in two days. The request stands; a scan checks whether the listing is gone.`, data })
      continue
    }
    const attempts = l.attempts + 1
    const door = formDoor(l, all, now)
    if (door === 'card') {
      await store.setListingStatus(userId, l.id, 'confirmed', { attempts, retryAt: null, confirmMailAt: null })
      await store.addEvent(userId, { actor: 'system', kind: 'ps_confirmation_missing', ref: null, summary: `${site.name} sent no usable confirmation email in two days, and its form does not let Sepia's browser in. You get the form on a card.`, data: { ...data, gaveUp: false } })
      continue
    }
    if (attempts >= 2 || door === 'stuck') {
      await store.setListingStatus(userId, l.id, 'failed', { attempts, retryAt: null })
      await store.addEvent(userId, { actor: 'system', kind: 'ps_confirmation_missing', ref: null, summary: `${site.name} did not confirm the opt-out after two requests. Sepia stops here. A later scan shows whether your listing is gone.`, data: { ...data, gaveUp: true } })
      continue
    }
    await store.setListingStatus(userId, l.id, 'confirmed', { attempts, retryAt: null, confirmMailAt: null })
    await store.addEvent(userId, { actor: 'system', kind: 'ps_confirmation_missing', ref: null, summary: `${site.name} sent no usable confirmation email in two days. Your agent is sending the opt-out again.`, data: { ...data, gaveUp: false } })
  }
  if (settled) await wakeAgentIfDue(deps, userId, await store.peopleSearchMode(userId))
  return settled
}

export async function lastFullScanAt(deps: Deps, userId: string, latest: { trigger: ScanTrigger; startedAt: number }): Promise<number> {
  if (latest.trigger !== 'retry') return latest.startedAt
  return (await deps.store.latestFullScanAt(userId)) ?? 0
}

/** When the next people-search site is searched again for a profile with a plan; null while there has been no search. */
export async function nextFullScanAt(deps: Pick<Deps, 'store'>, userId: string): Promise<number | null> {
  const at = await deps.store.latestFullScanAt(userId)
  return at === null ? null : nextScanAt(deps, userId, at)
}

/**
 * A free account opened its audit and the last one is a month old or more: run it again. This is the only way a free
 * account is re-scanned without asking, so someone who never comes back is not looked up again.
 */
export async function rescanOnVisit(deps: Deps, userId: string, now = Date.now()): Promise<boolean> {
  const last = await deps.store.latestScan(userId)
  if (!last || scanInProgress(last, now) || now - (await lastFullScanAt(deps, userId, last)) < FRESH_AUDIT_MS) return false
  if ((await removalAccess(deps, userId)).removal) return false // the daily tick does these
  const customer = await deps.store.getCustomer(userId)
  if (!customer?.legalName || customer.status !== 'active') return false
  return (await startScan(deps, userId, 'scheduled', undefined, { everything: true })) !== null
}

/** The scan job: search every site (a few at a time), match, settle possibles, store, act, and check earlier opt-outs held. */
export async function runScan(deps: Deps, { userId, scanId, siteIds, audit }: ScanJob): Promise<void> {
  const { store, log } = deps
  // Ended before it began (the name changed while it was queued): the scan queued behind it does the work.
  const scan = await store.getScan(userId, scanId)
  if (scan?.status !== 'queued' && scan?.status !== 'running') return
  let who = await matchProfileFor(deps, userId)
  const customer = await store.getCustomer(userId)
  if (!who || !customer || customer.status === 'paused' || customer.status === 'deleting') {
    await store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now() })
    return
  }
  // The investigator works the case step by step instead (case-work.ts): this job only opens its round.
  if ((await investigatorFor(deps, userId)) === 'on') {
    // Opened only when the browsers can get to it: a round's hours count from its opening. A free audit is short and never waits.
    if (audit || scan.round || (await roomForRound(deps))) return openRound(deps, { userId, scanId, ...(siteIds ? { siteIds } : {}), plain: !!audit })
    if ((await store.latestScan(userId))?.id === scanId) await deps.jobs.enqueueScan({ userId, scanId, ...(siteIds ? { siteIds } : {}) }, ROUND_WAIT_S)
    else await store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now() })
    return
  }
  const { legalName } = who
  // Out of the queue: "running too long" is counted from here, not from when it was queued.
  await store.updateScan(userId, scanId, { status: 'running', startedAt: Date.now() })
  /**
   * Asked before every site and before anything is kept: is this scan still wanted? Not when it was ended (a name
   * change does that, profile.ts) or when the name on the profile is no longer the one it searches for.
   */
  const superseded = async () => (await store.getScan(userId, scanId))?.status !== 'running' || normName((await store.getCustomer(userId))?.legalName ?? '') !== normName(legalName)
  // Listings put back to "found" by a name change are asked about again when this name finds them too.
  const renamed = (await store.countEvents(userId, 'name_changed', 0)) > 0
  const mode = await store.peopleSearchMode(userId)
  const sites = siteIds ? scanSites().filter((s) => siteIds.includes(s.id)) : scanSites()
  const turns = await searchTurns(deps, userId)
  const again = (site: PeopleSearchSite) => turns.get(site.id)?.triedAt != null
  // Asked for on the hosted service before its turn: read by plain code, never by a model.
  const early = (site: PeopleSearchSite) => scan.trigger === 'manual' && !!siteIds && deps.env.mode === 'cloud' && !isDue(turns.get(site.id)!, scan.startedAt)
  /**
   * Read by plain code only because the model has to wait (its turn has not come, or removal needs the money), and code could
   * not read it. That is no search of the site: the last real result stands, its turn is not used up and nothing is retried.
   * A human check or a refusal is one: a model would meet the same, and the site must not be asked again every week.
   */
  const noSearch = (site: PeopleSearchSite, outcome: string) => (!!audit || early(site)) && again(site) && TRY_AGAIN.has(outcome) && !neverFullySearched(turns)
  let searched = 0
  const counts: ScanCounts = { found: 0, possible: 0, reappeared: 0, stillListed: 0, removed: 0, errors: 0, settled: 0, answered: 0, humanCheck: 0, wantsFirst: 0, turnedAway: 0, couldNotRead: 0, notSearched: 0 }
  const now = Date.now()
  const gathered: Gathered[] = []
  /** Approved listings whose address now shows another person than the one approved (site and address -> listing id). */
  const changed = new Map<string, string>()
  let commonName: boolean | null = null
  /** Sites that answered this scan's search. */
  const read = new Set<string>()
  let names = [legalName, ...(who.profile.otherNames ?? [])]
  const person = { legalName: who.legalName, ...(who.city ? { city: who.city } : {}), ...(who.region ? { region: who.region } : {}) }

  /**
   * Read one site's results: the legal name where they live now, then the other names and past cities they listed
   * (brokers mostly hold old names and old addresses). Nothing is decided yet: the other sites help tell namesakes apart.
   */
  async function gather(site: PeopleSearchSite) {
    const variants = searchVariants(site, person, who!.hints, extraSearches(deps, !!audit || !!site.plainSearch), now)
    if (!variants.length) {
      // Nothing was tried, so nothing failed: no retry tomorrow, no mark against the site for everyone else.
      await store.addSiteResult(userId, scanId, site.id, { outcome: NOT_SEARCHABLE, candidates: 0, notes: 'This site cannot be searched with the details in your profile.', finalUrl: null, screenshot: null })
      searched++
      await store.updateScan(userId, scanId, { sitesSearched: searched })
      return
    }
    if (!audit && !site.plainSearch && !(await scanMayUseAi(deps, userId, { again: again(site) }))) {
      // The cap was reached while this scan ran and only a model can read this site: it waits, it has not failed.
      await store.addSiteResult(userId, scanId, site.id, { outcome: POSTPONED, candidates: 0, notes: 'Not searched this time.', finalUrl: null, screenshot: null })
      searched++
      await store.updateScan(userId, scanId, { sitesSearched: searched })
      return
    }
    let res = failedResult('not searched')
    /** The search `res` is from. */
    let decidedBy: string | undefined
    let last: SearchResult['outcome'] | null = null
    const queries: SiteQuery[] = []
    const found = new Map<string, SearchCandidate>()
    /** How each search ended, by its label. */
    const ended = new Map<string, string>()
    // What every search of this site cost together (the extra ones are plain code and cost nothing).
    let spent: number | null = null
    for (const [i, v] of variants.entries()) {
      // A site that turned the first search away would turn the others away too.
      if (i > 0 && (!ANSWERED.has(res.outcome) || (last && TURNED_AWAY.has(last)))) break
      // The site said that it has nobody of that name at all. A short list says less: how many people we could read is not how many it has.
      if (v.narrower && ended.get(v.narrower) === 'none') continue
      // After the first search, a site plain code can read is read by plain code only: an old name mostly finds
      // nothing, and "nothing" must not fall through to a paid model run.
      const codeOnly = !!audit || (i > 0 && !!site.plainSearch) || early(site)
      const { res: r, attemptId } = await searchWithRetry(deps, site, { url: v.url, domains: site.domains, inputs: v.inputs, maxCandidates: MAX_LISTINGS, maxScreenshots: 3, timeoutSeconds: codeOnly ? 120 : 240, ...(codeOnly ? { useAi: false } : {}) }, { userId, scanId, again: again(site), label: v.label }, i === 0 ? 2 : 1)
      last = r.outcome
      ended.set(v.label, r.outcome)
      // Also the page of one city that could not be read: then the site is only partly searched, whatever it said for the whole country.
      queries.push({ label: v.label, outcome: r.outcome })
      if (r.costUsd != null) spent = (spent ?? 0) + r.costUsd
      for (const c of r.candidates) if (!found.has(normalizeListingUrl(c.listingUrl))) found.set(normalizeListingUrl(c.listingUrl), c)
      // The first search decides, unless only a later one found people: then its page is the one to show.
      if (i === 0 || (r.outcome === 'found' && res.outcome === 'none')) {
        res = i === 0 ? r : { ...r, steps: res.steps + r.steps }
        decidedBy = attemptId
      }
    }
    counts[ANSWERED.has(res.outcome) ? 'answered' : res.outcome === 'captcha_failed' ? 'humanCheck' : wantsFirst(res) ? 'wantsFirst' : res.outcome === 'blocked' ? 'turnedAway' : isOurs(res.reason) ? 'notSearched' : 'couldNotRead']++
    for (const c of found.values()) gathered.push({ id: `L${gathered.length + 1}`, site, listing: c, match: matchListing(who!.profile, c, { now }) })
    if (noSearch(site, res.outcome)) {
      searched++
      await store.updateScan(userId, scanId, { sitesSearched: searched })
      return
    }
    if (!ANSWERED.has(res.outcome)) counts.errors++
    const plausible = gathered.filter((g) => g.site.id === site.id && g.match.verdict !== 'no').length
    await store.addSiteResult(userId, scanId, site.id, { outcome: res.outcome, candidates: plausible, notes: res.notes, finalUrl: res.finalUrl, screenshot: null, ...(decidedBy ? { attemptId: decidedBy } : {}), queries, steps: res.steps, costUsd: spent, ...(res.reason ? { reason: res.reason } : {}) })
    if (ANSWERED.has(res.outcome)) {
      read.add(site.id)
      counts.removed += await checkGone(deps, { userId, scanId, names, site, listed: new Set(found.keys()), inputs: variants[0]?.inputs })
    }
    searched++
    await store.updateScan(userId, scanId, { sitesSearched: searched })
  }

  /**
   * Judge every listing with everything now known: whether the name is common (the bundled list, or what the sites'
   * own pages showed), what the customer already answered, and the phones on listings known to be theirs.
   */
  async function judge() {
    // The person may have given a birth year or a past city while the sites were read (setup asks for them right after
    // the scan starts). Judged by what they told us by now, or the report would list people those details rule out.
    const latest = await matchProfileFor(deps, userId)
    if (latest && normName(latest.legalName) === normName(legalName)) {
      who = latest
      names = [legalName, ...(who.profile.otherNames ?? [])]
    }
    const stored = await store.listListings(userId)
    const key = (siteId: string, url: string) => `${siteId}|${normalizeListingUrl(url)}`
    const rejected = stored.filter((l) => l.status === 'rejected')
    const mine = stored.filter((l) => l.approved && l.status !== 'rejected')
    // Already confirmed as theirs: still theirs, as long as the address still shows the record they confirmed.
    const known = new Map(mine.map((l) => [key(l.siteId, l.listingUrl), l]))
    const refused = new Set(rejected.map((l) => key(l.siteId, l.listingUrl)))
    // Decided once, from the result pages as the sites showed them (before any listing page added to a record).
    if (commonName === null) {
      const bySite = new Map<string, SearchCandidate[]>()
      for (const g of gathered) bySite.set(g.site.id, [...(bySite.get(g.site.id) ?? []), g.listing])
      commonName = names.some(isCommonName) || pagesShowManyNamesakes(who!.profile, [...bySite.values()])
    }
    const common = commonName
    // "Not me": that person's phones and relatives now count against other listings that show them. Only digests of
    // them were kept, so the comparison is made here, digest against digest.
    const sharesNotMine = notMineCheck(store, rejected)
    const decide = (g: Gathered, linked?: MatchProfile['linked']) => {
      const k = key(g.site.id, g.listing.listingUrl)
      if (refused.has(k)) return { verdict: 'no' as const, score: 0, reasons: ['You said this listing is not you.'] }
      const l = known.get(k)
      // The approval was for a person, not for an address. A site can put the next namesake at the same address
      // once a record is removed, so what it shows now is compared with what was approved. Another person there is
      // never removed on the old approval: the listing is asked about again (`keep`), whatever else fits.
      if (l && !changed.has(k) && !sameRecord(l, g.listing, { now, readAt: l.lastSeenAt })) changed.set(k, l.id)
      if (changed.has(k)) return { verdict: 'possible' as const, score: 0, reasons: [OTHER_PERSON_REASON] }
      if (l) return { verdict: 'match' as const, score: 100, reasons: l.reasons }
      return matchListing({ ...who!.profile, ...(linked ? { linked } : {}) }, g.listing, { now, commonName: common, sharesNotMine: sharesNotMine(g.listing) })
    }
    for (const g of gathered) g.match = decide(g)
    // One round of linking, from listings the customer confirmed and this scan's sure matches. Links never chain, and
    // a listing the customer rejected never anchors one.
    const sure = gathered.filter((g) => g.match.verdict === 'match').map((g) => g.listing)
    const linked = { phones: [...mine, ...sure].flatMap((l) => l.phones), relatives: [...mine, ...sure].flatMap((l) => l.relatives) }
    for (const g of gathered) if (g.match.verdict !== 'match') g.match = decide(g, linked)
  }

  /** The agent opens the unclear listings and reports what they show; code then judges them with those facts. */
  async function research() {
    // The free audit never calls a model. Elsewhere the spend is capped per scan and written on the scan.
    if (audit) return
    const unclear = gathered.filter((g) => g.match.verdict === 'possible').sort((a, b) => b.match.score - a.match.score)
    const maxCostUsd = researchBudget(deps)
    // The free audit never calls a model, and neither does a profile over its spend cap.
    if (audit || !unclear.length || !deps.harness || maxCostUsd <= 0 || !(await scanMayUseAi(deps, userId, { again: sites.every(again) }))) return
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
    await store.updateScan(userId, scanId, { costUsd: out.costUsd })
    await store.addSpend(userId, { kind: 'research', model: readConfig(deps.env.raw).model, usd: out.costUsd, ref: scanId }).catch((err) => log.error('spend not recorded', { err }))
    for (const g of unclear) {
      const r = out.results.get(g.id)
      if (r) g.listing = r.listing
    }
    await judge()
    counts.settled = unclear.filter((g) => g.match.verdict !== 'possible').length
    log.info('listing research done', { userId, scanId, unclear: unclear.length, opened: out.opened, settled: counts.settled, costUsd: out.costUsd, budgetUsd: maxCostUsd })
    await store.addEvent(userId, { actor: 'agent', kind: 'ps_research', ref: null, summary: `Compared ${gathered.length} listings with your name and opened ${out.opened}: ${counts.settled} settled, ${unclear.length - counts.settled} still unclear.`, data: { scanId, costUsd: out.costUsd, budgetUsd: maxCostUsd } })
  }

  async function keep() {
    let questions = MAX_QUESTIONS
    const key = (siteId: string, url: string) => `${siteId}|${normalizeListingUrl(url)}`
    // Kept as "possibly you" by an earlier scan, and ruled out by what is known now: it no longer waits in the report.
    // One the person's details had hidden goes for good too, unless this scan found it and it fits after all.
    const verdicts = new Map(gathered.map((g) => [key(g.site.id, g.listing.listingUrl), g.match.verdict]))
    const waiting = (await store.listListings(userId, ['found'])).filter(unanswered)
    const hidden = new Set(waiting.filter(isHidden).map((l) => l.id))
    await store.dropUnanswered(userId, waiting.filter((l) => (verdicts.get(key(l.siteId, l.listingUrl)) ?? (hidden.has(l.id) && read.has(l.siteId) ? 'no' : null)) === 'no').map((l) => l.id))
    const order = gathered.filter((g) => g.match.verdict !== 'no').sort((a, b) => Number(b.match.verdict === 'match') - Number(a.match.verdict === 'match') || b.match.score - a.match.score)
    for (const { site, listing: c, match } of order) {
      const other = changed.get(key(site.id, c.listingUrl))
      if (other) await dropApproval(deps, userId, other, site)
      const up = await store.upsertListing(userId, {
        siteId: site.id,
        listingUrl: c.listingUrl,
        verdict: match.verdict as 'match' | 'possible',
        details: { name: c.name, age: c.age, locations: c.locations, relatives: c.relatives, phones: c.phones, reasons: match.reasons, score: match.score, ...(commonName ? { commonName } : {}) },
        screenshot: c.screenshot,
        scanId,
        now,
      })
      counts[match.verdict === 'match' ? 'found' : 'possible']++
      if (other) {
        // Asked about what the address shows today, whatever else is waiting to be asked.
        await onListingSeen(deps, userId, site, up.listing, true, null, mode, now)
        continue
      }
      const fresh = up.created || hidden.has(up.listing.id) || (renamed && up.listing.status === 'found' && !up.listing.approved && !up.listing.taskId)
      const ask = match.verdict === 'match' || questions > 0
      if (fresh && match.verdict === 'possible') questions--
      const seen = await onListingSeen(deps, userId, site, up.listing, fresh && ask, up.previous, mode, now)
      if (seen === 'reappeared') counts.reappeared++
      if (seen === 'still_listed') counts.stillListed++
    }
  }

  try {
    // Searching again takes one browser at a time, so a web form or an opt-out never waits behind it for a free one.
    const atOnce = sites.every(again) ? 1 : concurrency(deps)
    const queue = scanOrder(sites, await store.listListings(userId), await store.lastSearchedAt(userId, [POSTPONED, NOT_SEARCHABLE]))
    await Promise.all(
      Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
        for (let site = queue.shift(); site; site = queue.shift()) {
          // The person deleted their account while the scan ran: search nothing more for them.
          const status = (await store.getCustomer(userId))?.status
          if (!status || status === 'deleting') throw new ProfileGoneError()
          if (await superseded()) return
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
    // Results read for a name the profile no longer has are thrown away: nothing is judged, stored or asked.
    if (await superseded()) {
      await store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now() })
      log.info('people-search scan stopped: superseded', { userId, scanId, sites: searched })
      return
    }
    await judge()
    await research().catch((err) => log.error('listing research failed', { userId, scanId, err }))
    await keep()
    await store.updateScan(userId, scanId, { status: 'done', finishedAt: Date.now(), sitesSearched: searched })
  } catch (err) {
    await store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now() })
    if (err instanceof ProfileGoneError) return log.info('people-search scan ended: profile deleted', { sites: searched })
    throw err
  }
  await tellScanDone(deps, userId, scanId, searched, counts, mode)
  await wakeAgentIfDue(deps, userId, mode)
  if (!audit && (await investigatorFor(deps, userId)) === 'shadow') await deps.jobs.enqueueLead(userId, scanId)
}

/**
 * A listing we asked the site to remove and that the results no longer show may only be further down the list, so
 * its own page is opened. It is called removed only on proof (people-search-proof.ts): the page was read, says in
 * the site's words that the record is gone, and no longer shows the person. Anything else claims nothing: a search
 * that ended in `none` is only the reason to look, never the proof. Returns how many are gone.
 */
export async function checkGone(deps: Deps, o: { userId: string; scanId: string; names: readonly string[]; site: PeopleSearchSite; listed: ReadonlySet<string>; inputs: SearchRequest['inputs'] | undefined }): Promise<number> {
  const { store } = deps
  const { userId, scanId, names, site, listed, inputs } = o
  // Also a listing Sepia gave up on after its form went out: it may be gone all the same, and this is how that shows.
  const waiting = (await store.listListings(userId, [...SENT, 'failed'])).filter((l) => l.siteId === site.id && (l.status !== 'failed' || l.submittedAt != null) && !listed.has(normalizeListingUrl(l.listingUrl))).slice(0, 10)
  if (!waiting.length || !inputs || !deps.browser.search) return 0
  let removed = 0
  const startedAt = Date.now()
  const res = await deps.browser.search({ url: waiting[0]!.listingUrl, domains: site.domains, inputs, maxCandidates: 1, timeoutSeconds: 200, readUrls: waiting.map((l) => l.listingUrl), useAi: false }).catch(() => null)
  for (const l of waiting) {
    const page = res?.pages?.find((p) => normalizeListingUrl(p.url) === normalizeListingUrl(l.listingUrl))
    // A page that ended on another address (the home page, a search page) is not the listing's page any more.
    const moved = !page?.finalUrl || !samePage(page.finalUrl, l.listingUrl)
    const who_ = [...names, l.name]
    const verdict = page ? listingPageState(page.text, who_, site, moved) : 'unreadable'
    // Kept whatever it showed, and before anything is called gone: without the record there is no proof.
    await store.addSearchAttempt(userId, {
      scanId,
      siteId: site.id,
      listingId: l.id,
      label: l.name,
      outcome: verdict,
      notes: page ? '' : 'The page could not be opened, or asked for a human check.',
      screenshot: page?.screenshot ?? null,
      proof: { startUrl: l.listingUrl, finalUrl: page?.finalUrl ?? null, pageTitle: null, searchedName: l.name, searchedPlace: null, startedAt, finishedAt: Date.now(), answer: page ? listingPageLine(page.text, who_, site, verdict) : null, browser: null },
    })
    if (verdict !== 'gone') continue
    await store.setListingStatus(userId, l.id, 'removed')
    removed++
    await store.addEvent(userId, { actor: 'system', kind: 'ps_listing_removed', ref: null, summary: `Your listing on ${site.name} is gone: its page no longer shows you.`, data: { listingId: l.id, siteId: site.id } })
  }
  return removed
}

/**
 * An approved listing whose address now shows someone else. The approval is dropped first, before anything about
 * the new person is stored on the listing, so no opt-out step can ever run on the old "yes" with the new person's
 * facts. Nothing is sent or sent again for it, its old card is closed, and the person is asked "Is this you?".
 */
export async function dropApproval(deps: Deps, userId: string, listingId: string, site: PeopleSearchSite): Promise<void> {
  const { store } = deps
  const before = await store.getListing(userId, listingId)
  if (!before) return
  if (before.taskId) await store.resolveTask(userId, before.taskId, null, 'dismissed')
  await store.reopenListing(userId, listingId, [OTHER_PERSON_REASON])
  await store.addEvent(userId, { actor: 'system', kind: 'ps_listing_changed', ref: null, summary: `A listing on ${site.name} that you confirmed now shows a different person at the same address. Sepia sends nothing for it until you say whether it is you.`, data: { listingId, siteId: site.id, was: before.status } })
}

export interface ScanCounts {
  found: number
  possible: number
  reappeared: number
  stillListed: number
  removed: number
  errors: number
  settled: number
  answered: number
  humanCheck: number
  wantsFirst: number
  turnedAway: number
  couldNotRead: number
  notSearched: number
}

/** What the feed says when a scan, or a round of the investigator, is over. */
export async function tellScanDone(deps: Deps, userId: string, scanId: string, searched: number, counts: ScanCounts, mode: PeopleSearchMode): Promise<void> {
  const noAnswer = [counts.humanCheck && `${counts.humanCheck} asked for a human check`, counts.wantsFirst && `${counts.wantsFirst} ${counts.wantsFirst === 1 ? 'wants' : 'want'} something first`, counts.turnedAway && `${counts.turnedAway} refused`, counts.couldNotRead && `${counts.couldNotRead} could not be read`, counts.notSearched && `${counts.notSearched} not searched because of a problem on our side`].filter(Boolean)
  const parts = [`${counts.found} likely listing${counts.found === 1 ? '' : 's'}`, `${counts.possible} possible`]
  if (counts.reappeared) parts.push(`${counts.reappeared} back after being removed`)
  if (counts.stillListed) parts.push(`${counts.stillListed} still listed after an opt-out`)
  if (counts.removed) parts.push(`${counts.removed} confirmed gone`)
  await deps.store.addEvent(userId, { actor: 'system', kind: 'ps_scan_done', ref: null, summary: `People-search scan of ${searched} sites${noAnswer.length ? ` (${counts.answered} answered, ${noAnswer.join(', ')})` : ''}: ${parts.join(', ')}.${mode === 'dry_run' ? ' (Dry run: nothing is submitted.)' : ''}`, data: { scanId, ...counts, mode } })
  deps.log.info('people-search scan done', { userId, scanId, sites: searched, ...counts, mode })
}

/** Does a listing share a phone or a relative with one the person said is not them? Only digests of those were kept. */
export function notMineCheck(store: Deps['store'], rejected: readonly ListingRecord[]) {
  const phones = new Set(rejected.flatMap((l) => l.notMine?.phones ?? []))
  const relatives = new Set(rejected.flatMap((l) => l.notMine?.relatives ?? []))
  return (c: { phones?: string[]; relatives?: string[] }) => {
    const keys = store.personKeys(c)
    return keys.phones.some((k) => phones.has(k)) || keys.relatives.some((k) => relatives.has(k))
  }
}

/**
 * A listing that only waits for "Is this you?", with the facts to judge it by. Not one that was the person's or their
 * answer before (found under an old name, an address that changed hands, a "Not me" taken back): a scan settles those.
 */
const unanswered = (l: ListingRecord) => l.status === 'found' && !l.approved && !!l.name && !l.reasons.includes(OLD_NAME_REASON) && !l.reasons.includes(OTHER_PERSON_REASON)

/**
 * The person added or changed a detail that tells namesakes apart (`before`: the details until now): judge the listings
 * waiting for an answer again, at once, from the facts they already showed. No site is asked. The ones that now fit
 * best move to the top. The ones a detail rules out (another age, say) are hidden with their question, and come back
 * when it is corrected. Returns how many were ruled out.
 *
 * A scan saw more than what is stored: the namesakes it did not keep, an email address on a listing's own page. So each
 * listing is judged with the old details and with the new ones, and changes only where the two differ: what a scan
 * decided is never undone by judging with less.
 */
export async function judgeAgain(deps: Deps, userId: string, before: SearchHintsInput): Promise<number> {
  const { store } = deps
  const [who, was] = [await matchProfileFor(deps, userId), await matchProfileFor(deps, userId, before)]
  if (!who || !was || JSON.stringify(who.profile) === JSON.stringify(was.profile)) return 0
  const all = await store.listListings(userId)
  const open = all.filter(unanswered)
  if (!open.length) return 0
  const mine = all.filter((l) => l.approved && l.status !== 'rejected')
  const sharesNotMine = notMineCheck(store, all.filter((l) => l.status === 'rejected'))
  const bySite = new Map<string, SearchCandidate[]>()
  for (const l of all) bySite.set(l.siteId, [...(bySite.get(l.siteId) ?? []), { ...l, screenshot: null }])

  /** As a scan judges them (`judge` in runScan): each by itself, then once more with the links to the sure ones. */
  const judgeWith = (profile: MatchProfile): Map<string, MatchResult> => {
    const commonName = [profile.legalName, ...(profile.otherNames ?? [])].some(isCommonName) || open.some((l) => l.commonName) || pagesShowManyNamesakes(profile, [...bySite.values()])
    // The age was read when the listing was last seen, so it is compared with the age the person had then.
    const one = (l: ListingRecord, linked?: MatchProfile['linked']) => matchListing({ ...profile, ...(linked ? { linked } : {}) }, l, { now: l.lastSeenAt, commonName, sharesNotMine: sharesNotMine(l) })
    const out = new Map(open.map((l) => [l.id, one(l)]))
    const sure = open.filter((l) => out.get(l.id)!.verdict === 'match' || (l.verdict === 'match' && out.get(l.id)!.verdict !== 'no'))
    for (const l of open) {
      if (out.get(l.id)!.verdict === 'match') continue
      const known = [...mine, ...sure.filter((s) => s.id !== l.id)]
      out.set(l.id, one(l, { phones: known.flatMap((k) => k.phones), relatives: known.flatMap((k) => k.relatives) }))
    }
    return out
  }
  const [then, now] = [judgeWith(was.profile), judgeWith(who.profile)]
  const no: string[] = []
  for (const l of open) {
    const [a, b] = [then.get(l.id)!, now.get(l.id)!]
    if (b.verdict === 'no') {
      if (a.verdict !== 'no' && !isHidden(l)) no.push(l.id)
      continue
    }
    const same = a.verdict === b.verdict
    // Nothing about it changed, or a scan that knew more judged it otherwise: as it was.
    if (!isHidden(l) && same && (l.verdict !== b.verdict || JSON.stringify(a) === JSON.stringify(b))) continue
    await store.judgeListing(userId, l.id, { verdict: b.verdict, score: b.score, reasons: b.reasons })
    // It fits again. Its question was closed when it was hidden, so it is asked anew.
    const site = isHidden(l) && l.taskId ? getSite(l.siteId) : undefined
    if (site) await askIsThisYou(deps, userId, site, { ...l, ...b, verdict: b.verdict }, await store.peopleSearchMode(userId))
  }
  const ruledOut = await store.ruleOut(userId, no)
  if (ruledOut) await store.addEvent(userId, { actor: 'system', kind: 'ps_ruled_out', ref: null, summary: `Your details ruled out ${ruledOut} listing${ruledOut === 1 ? '' : 's'} that ${ruledOut === 1 ? 'does' : 'do'} not fit you. ${ruledOut === 1 ? 'It is' : 'They are'} no longer shown.`, data: { listings: ruledOut } })
  return ruledOut
}

interface Gathered {
  id: string
  site: PeopleSearchSite
  listing: SearchCandidate
  match: MatchResult
}

/**
 * Approved for removal (by the customer, or by auto mode for a sure match). Sepia then does it: the agent submits the
 * opt-out (not in dry_run, which only writes down the plan). A site whose opt-out needs a phone or an account becomes
 * a resumable blocker (`needs`) with one clear task, until those drivers exist.
 */
async function approveForRemoval(deps: Deps, userId: string, listing: ListingRecord, site: PeopleSearchSite, mode: PeopleSearchMode, by: 'user' | 'auto') {
  const { store } = deps
  // Removal is done in a person's name: only with their signed authorization (a dry run sends nothing, so needs none).
  if (mode !== 'dry_run') {
    const problem = await consentProblem(deps, userId)
    if (problem) throw new ConsentError(problem)
  }
  await store.approveListing(userId, listing.id, true)
  // Audit only: nothing follows the answer now, so nothing is asked for either. It is asked when removal is on (the
  // agent's opt-out tool checks the same two things).
  const blocker = deps.env.auditOnly && site.active ? null : siteNeeds(site)
  if (blocker === 'inactive') {
    // The site is off, so there is nobody to ask and no page to read. Settled, and never called gone.
    await store.setListingStatus(userId, listing.id, 'removed', { unproven: true })
    return
  }
  if (blocker) {
    await store.setListingStatus(userId, listing.id, 'manual', { needs: blocker, retryAt: null })
    const taskId = await store.addTask(userId, { ref: null, ...handoffTask(blocker, await siteAsKnown(deps, site)) })
    await store.setListingTask(userId, listing.id, taskId)
    await store.addEvent(userId, { actor: 'system', kind: 'ps_handoff', ref: null, summary: `${site.name}'s opt-out needs ${NEEDS_LABEL[blocker]}, which Sepia cannot do for you yet.`, data: { listingId: listing.id, siteId: site.id, reason: blocker } })
    return
  }
  // The site's opt-out requires a birth year or date the person has not given: one "add it?" task. Not in dry_run,
  // which never sends anything and so needs nothing.
  const missing = mode === 'dry_run' || deps.env.auditOnly ? null : missingBirthDetail(site, await store.getSearchHints(userId))
  if (missing) {
    await store.setListingStatus(userId, listing.id, 'manual', { needs: missing, retryAt: null })
    const taskId = await store.addTask(userId, { ref: null, ...handoffTask(missing, await siteAsKnown(deps, site)) })
    await store.setListingTask(userId, listing.id, taskId)
    await store.addEvent(userId, { actor: 'system', kind: 'ps_handoff', ref: null, summary: `${site.name} won't remove your listing without ${NEEDS_LABEL[missing]}. Add it and your agent finishes the removal${(await removalAccess(deps, userId)).removal ? '' : ' once you have a plan'}.`, data: { listingId: listing.id, siteId: site.id, reason: missing } })
    return
  }
  await store.setListingStatus(userId, listing.id, 'confirmed', { needs: null })
  const next = mode === 'dry_run' ? ' Dry run: the opt-out was planned, not submitted.' : ` ${await whatFollows(deps, userId)}`
  await store.addEvent(userId, {
    actor: by === 'user' ? 'user' : 'system',
    kind: by === 'user' ? 'ps_listing_confirmed' : 'ps_listing_auto_approved',
    ref: null,
    summary: by === 'user' ? `You confirmed your listing on ${site.name}.${next}` : `Found you on ${site.name} (a sure match).${next}`,
    data: { listingId: listing.id, siteId: site.id, mode },
  })
  if (mode === 'dry_run') await recordDryRunPlan(deps, userId, listing, site)
}

/** Refused: the signature on file does not cover this profile as it is now (identity.ts `allowRemoval`). */
export class ConsentError extends Error {}

/**
 * May "that's me" be taken for this profile? Before anything is signed, yes: the audit runs before the signature (and
 * on the free plan), the answer is kept, and nothing is sent until the authorization is signed (`wakeAgentIfDue`, and
 * the turn's own lock in runtime.ts). Refused when a signature is on file that does not cover the profile as it is
 * now, or a dependent has no statement from the adult who acts for them: then approving would look like consent that
 * nobody gave. Returns the reason, or null when it may.
 */
async function consentProblem(deps: Deps, userId: string): Promise<string | null> {
  const consent = await allowRemoval(deps, userId)
  if (consent.ok) return null
  if (consent.error === 'authorization_required' && !(await deps.store.getCustomer(userId))?.authorization) return null
  return consent.message
}

/**
 * What the feed says after a listing is approved. Only what is true right now: nothing is asked of a site before the
 * authorization is signed, or without a plan that includes removal.
 */
async function whatFollows(deps: Deps, userId: string): Promise<string> {
  if (deps.env.auditOnly) return `Sepia kept your answer. Nothing was sent. It asks them to remove it ${TURN_ON_REMOVAL}.`
  // The plan first, as on the cards (cards.ts): without one, signing or approving starts nothing.
  if (!(await removalAccess(deps, userId)).removal) return 'Your agent removes it once you have a plan.'
  const customer = await deps.store.getCustomer(userId)
  if (!mayAct(deps, customer)) return 'Your agent removes it once you sign the authorization.'
  if (awaitsApproval(deps, customer)) return 'Your agent asks them to remove it once you approve the first letters.'
  return (await deps.outbound.paused()) ? 'Your agent asks them to remove it as soon as letters and opt-outs start.' : 'Your agent is asking them to remove it.'
}

/**
 * A listing seen in a scan. One that was verified gone and is back is opened again. One we asked the site to remove
 * and that is still up after a week counts as a failed try and is sent again. Both only while the approval stands: a
 * name change drops it (`forgetOldName`), and then the listing is asked about again, never sent again. A sure match is
 * approved in auto mode (the operator's setting), whenever it is seen unanswered. Everything else becomes an "Is this
 * you?" question.
 */
export async function onListingSeen(deps: Deps, userId: string, site: PeopleSearchSite, listing: ListingRecord, ask: boolean, previous: ListingStatus | null, mode: PeopleSearchMode, now: number): Promise<'reappeared' | 'still_listed' | null> {
  const { store } = deps
  if (previous && (previous === 'removed' || SENT.includes(previous)) && !listing.approved) {
    // Back, or still up, but it was approved under a name the profile no longer has (forgetOldName): asked again,
    // never re-sent.
    await store.setListingStatus(userId, listing.id, 'found', { attempts: 0, retryAt: null })
    listing = { ...listing, status: 'found' }
    previous = null
    ask = true
  }
  if (previous === 'removed') {
    // Back after it was gone. Already approved, so it is submitted again (never in dry_run).
    await store.setListingStatus(userId, listing.id, 'reappeared', { attempts: 0, retryAt: null, returnedAt: now })
    await store.addEvent(userId, { actor: 'system', kind: 'ps_listing_reappeared', ref: null, summary: `Your listing on ${site.name} is back after it was removed.${mode === 'dry_run' || deps.env.auditOnly ? '' : ` ${await whatFollows(deps, userId)}`}`, data: { listingId: listing.id, siteId: site.id } })
    return 'reappeared'
  }
  if (previous && SENT.includes(previous)) {
    if (deps.env.auditOnly || now - (listing.submittedAt ?? listing.approvedAt ?? now) < STILL_LISTED_GRACE_MS) return null
    const { attempts, gaveUp, next } = await stillUp(deps, userId, listing)
    // Given up: no card. The opt-outs went out and the site did not act; that is ours to look at (the health check
    // alerts the operator), not a chore for the person.
    await store.addEvent(userId, { actor: 'system', kind: 'ps_still_listed', ref: null, summary: `Your listing on ${site.name} is still up after the opt-out.${gaveUp ? ' Sepia stops sending it. It is on our list to fix. You do not need to do anything.' : mode === 'dry_run' ? '' : ` ${next}`}`, data: { listingId: listing.id, siteId: site.id, attempts, gaveUp } })
    return 'still_listed'
  }
  if (listing.status !== 'found' || listing.approved) return null
  if (mode === 'auto' && listing.verdict === 'match') {
    try {
      await approveForRemoval(deps, userId, listing, site, mode, 'auto')
      if (listing.taskId && (await store.getTask(userId, listing.taskId))?.status === 'open') await store.resolveTask(userId, listing.taskId, 'A sure match')
      if (listing.taskId) await store.scrubListingQuestion(userId, listing.taskId)
      return null
    } catch (err) {
      if (!(err instanceof ConsentError)) throw err
      // Not signed for: fall through and ask, like any other listing.
    }
  }
  if (ask) await askIsThisYou(deps, userId, site, listing, mode)
  return null
}

/**
 * A listing that is still up after its opt-out: one more try did not work. It is due again, or, after the last round, given up. Where the
 * form turned our browser away it is never due for that: the person gets the form on a card, and when they had it, it is given up.
 */
export async function stillUp(deps: Deps, userId: string, listing: ListingRecord): Promise<{ attempts: number; gaveUp: boolean; next: string }> {
  const attempts = listing.attempts + 1
  const door = formDoor(listing, await deps.store.listListings(userId), Date.now())
  const gaveUp = door === 'stuck' || (door === 'open' && attempts >= OPT_OUT_ROUNDS)
  await deps.store.setListingStatus(userId, listing.id, gaveUp ? 'failed' : 'confirmed', { attempts, retryAt: null, confirmMailAt: null })
  return { attempts, gaveUp, next: door === 'card' ? "Its form does not let Sepia's browser in, so you get it on a card." : 'Your agent is sending it again.' }
}

/** Puts the "Is this you?" question about a listing in the person's queue. */
export async function askIsThisYou(deps: Deps, userId: string, site: PeopleSearchSite, listing: ListingRecord, mode: PeopleSearchMode): Promise<string> {
  const where = listing.locations.slice(0, 2).join('; ')
  const taskId = await deps.store.addTask(userId, {
    ref: null,
    kind: 'confirm_listing',
    title: listing.verdict === 'match' ? `Found you on ${site.name}?` : `Is this you on ${site.name}?`,
    // What only a search engine showed is not called the site's own word.
    body: `${listing.engine === FROM_PERSON ? `You gave us a page on ${site.name}. We could not read it ourselves, so it needs your word that it is about` : listing.engine ? `${listing.engine} shows a page on ${site.name} for` : `${site.name} lists`} ${listing.name}${listing.age ? `, ${listing.age}` : ''}${where ? ` (${where})` : ''}. ${listing.reasons.slice(0, 3).join(' ')} ${mode === 'dry_run' ? 'This is a test run: nothing is sent to the site.' : `If it is you, we ask ${site.name} to remove it.`}`,
    options: [LISTING_ANSWERS.yes, LISTING_ANSWERS.no],
  })
  await deps.store.setListingTask(userId, listing.id, taskId)
  return taskId
}

/**
 * Self mode has no authorization to sign, so approving the first letters is where the person says "go": until then no
 * opt-out is sent either. A "Yes, that's me" given in an audit (AUDIT_ONLY), where nothing could be sent, must not turn
 * into a request behind their back once the install becomes a full one.
 */
export const awaitsApproval = (deps: Deps, customer: { firstLettersApprovedAt: number | null } | null): boolean => deps.env.mode === 'self' && !customer?.firstLettersApprovedAt

/** Listings the person said are theirs whose opt-out Sepia starts once they approve (self mode). Not those that need a step or a detail only they can give. */
export async function optOutsAwaitingApproval(deps: Deps, userId: string): Promise<number> {
  if (deps.env.auditOnly || !awaitsApproval(deps, await deps.store.getCustomer(userId)) || (await deps.store.peopleSearchMode(userId)) === 'dry_run') return 0
  const hints = await deps.store.getSearchHints(userId)
  return (await deps.store.listListings(userId, OPT_OUT_DUE)).filter((l) => {
    const site = getSite(l.siteId)
    return l.approved && !!site && !siteNeeds(site) && !missingBirthDetail(site, hints)
  }).length
}

/**
 * Start an agent turn for approved listings whose opt-out is due. Called after a scan, after "that's me", and when
 * the authorization is signed (the audit runs before the signature, so confirmed listings may be waiting for it).
 */
export async function wakeAgentIfDue(deps: Deps, userId: string, mode?: PeopleSearchMode) {
  mode ??= await deps.store.peopleSearchMode(userId)
  if (mode === 'dry_run') return
  // Nothing is submitted in a person's name before they sign: no turn is started (or paid for) until then.
  const customer = await deps.store.getCustomer(userId)
  if (!mayAct(deps, customer) || awaitsApproval(deps, customer)) return
  // Opt-outs are removal: a paid plan's (the audit itself is free). Approved listings wait for the plan to start.
  if (!(await removalAccess(deps, userId)).removal || !(await allowRemoval(deps, userId)).ok) return
  const due = (await deps.store.listListings(userId, OPT_OUT_DUE)).filter((l) => l.approved)
  if (!due.length) return
  // Where the investigator is on, the person's case does it (case-removal.ts), and a turn leaves these listings alone.
  if (!(await wakeCase(deps, userId))) await deps.jobs.enqueueTurn(userId, { type: 'user', note: PEOPLE_SEARCH_TURN_NOTE })
}

/** "Is this you?" answered (from the report or the task card). */
export async function answerListing(deps: Deps, userId: string, listingId: string, isMe: boolean): Promise<ListingRecord | null> {
  const { store } = deps
  const listing = await store.getListing(userId, listingId)
  if (!listing) return null
  const site = getSite(listing.siteId)
  if (!site) return null
  // A rejected listing that retention has emptied (docs/retention.md) is only a hash now: there is nothing to confirm.
  if (!listing.listingUrl) return null
  const mode = await store.peopleSearchMode(userId)
  // Checked before anything is written, so a refusal leaves the question open.
  if (isMe && mode !== 'dry_run' && listing.status === 'found') {
    const problem = await consentProblem(deps, userId)
    if (problem) throw new ConsentError(problem)
  }
  if (listing.taskId) {
    const task = await store.getTask(userId, listing.taskId)
    if (task?.status === 'open') await store.resolveTask(userId, task.id, isMe ? LISTING_ANSWERS.yes : LISTING_ANSWERS.no)
    // The card named the person, their age and places. Answered either way, it keeps none of that.
    await store.scrubListingQuestion(userId, listing.taskId)
  }
  if (!isMe) {
    await store.approveListing(userId, listingId, false)
    // Whatever was already done: nothing more is sent, and no confirmation link is opened (the agent's tools require
    // the approval). A listing already proven gone stays as it is.
    const sent = SENT.includes(listing.status)
    const forget = sent || ['found', 'confirmed', 'reappeared', 'manual', 'failed'].includes(listing.status)
    if (forget) {
      await store.setListingStatus(userId, listingId, 'rejected')
      // Someone else's record: keep only what stops us asking again and taking their other listings for the customer's.
      await store.forgetListing(userId, listingId)
    }
    await caseChanged(deps, userId, 'answer')
    const summary = `You said a listing on ${site.name} is not you.${forget ? ' Its details and screenshot were deleted.' : ''}${sent ? ` A removal request had already been sent to ${site.name}; Sepia does not confirm it or follow it up.` : ''}`
    await store.addEvent(userId, { actor: 'user', kind: 'ps_listing_rejected', ref: null, summary, data: { listingId, afterSending: sent } })
    return store.getListing(userId, listingId)
  }
  if (listing.status === 'rejected') {
    // "Not me" deleted what the listing showed. Taking it back puts it up for the next scan to read again and ask about.
    await store.setListingStatus(userId, listingId, 'found')
    await store.addEvent(userId, { actor: 'user', kind: 'ps_listing_unrejected', ref: null, summary: `You took back "Not me" for a listing on ${site.name}. The next scan reads it again.`, data: { listingId } })
    return store.getListing(userId, listingId)
  }
  if (listing.status !== 'found') {
    await store.approveListing(userId, listingId, true)
    return store.getListing(userId, listingId)
  }
  await approveForRemoval(deps, userId, listing, site, mode, 'user')
  await wakeAgentIfDue(deps, userId, mode)
  await caseChanged(deps, userId, 'answer')
  return store.getListing(userId, listingId)
}

/**
 * The legal name on the profile changed. Every listing found under the old name that has no opt-out out goes back
 * to "found, not confirmed": its approval is dropped (auto mode approves sure matches without asking), its open card
 * is closed, and it is shown as a possible match until the person says "that's me" again or the new scan settles it.
 * Listings already submitted or removed keep their status and proof: that happened, and it is the record of it. Only
 * their standing approval is dropped, so one that comes back is asked about again instead of being sent again, and
 * its phones and relatives no longer count as "known to be theirs" when the new name is matched.
 */
export async function forgetOldName(deps: Deps, userId: string): Promise<number> {
  const { store } = deps
  // What the old name's details had already ruled out is nobody's question any more.
  await store.dropUnanswered(userId, (await store.listListings(userId, ['found'])).filter(isHidden).map((l) => l.id))
  const all = await store.listListings(userId)
  const stale = all.filter((l) => NOT_SUBMITTED.includes(l.status))
  for (const l of stale) {
    if (l.taskId) {
      await store.resolveTask(userId, l.taskId, null, 'dismissed')
      // The card named the person found, their age and places: closed, it keeps none of that.
      if ((await store.getTask(userId, l.taskId))?.kind === 'confirm_listing') await store.scrubListingQuestion(userId, l.taskId)
    }
    await store.reopenListing(userId, l.id, [OLD_NAME_REASON])
  }
  for (const l of all) if (l.approved && !NOT_SUBMITTED.includes(l.status)) await store.approveListing(userId, l.id, false)
  // Every "Is this you?" card of this profile, answered or not, described a listing found under the old name: none
  // stays open, and none keeps the name, age and places it showed.
  for (const t of await store.listTasks(userId)) {
    if (t.kind !== 'confirm_listing') continue
    if (t.status === 'open') await store.resolveTask(userId, t.id, null, 'dismissed')
    await store.scrubListingQuestion(userId, t.id)
  }
  if (stale.length) await store.addEvent(userId, { actor: 'system', kind: 'ps_listings_reset', ref: null, summary: `The name changed, so ${stale.length} listing${stale.length === 1 ? '' : 's'} found under the old name ${stale.length === 1 ? 'is' : 'are'} no longer treated as yours. Sepia searches again under the new name and asks you about what it finds.`, data: { listings: stale.length } })
  return stale.length
}

/**
 * The customer's one action on a hand-off task linked to a listing ("I did it"): the opt-out is theirs now, and the
 * later scan checks it worked. Returns true when the task belonged to a listing.
 */
export async function applyListingTaskAnswer(deps: Deps, userId: string, taskId: string, answer: string | null): Promise<boolean> {
  const listing = await deps.store.findListingByTask(userId, taskId)
  if (!listing) return false
  const site = getSite(listing.siteId)
  if (answer === LISTING_ANSWERS.yes || answer === LISTING_ANSWERS.no) {
    try {
      await answerListing(deps, userId, listing.id, answer === LISTING_ANSWERS.yes)
    } catch (err) {
      if (!(err instanceof ConsentError)) throw err
      await deps.store.addEvent(userId, { actor: 'system', kind: 'ps_consent_missing', ref: null, summary: err.message, data: { listingId: listing.id } })
    }
    return true
  }
  if ((Object.values(LOOK_ANSWERS) as (string | null)[]).includes(answer)) {
    await applyLookAnswer(deps, userId, listing, taskId, answer)
    // Still up: the removal goes on, in the case or, where the investigator is off, in a turn.
    if (!(await wakeCase(deps, userId))) await wakeAgentIfDue(deps, userId)
    return true
  }
  if (answer === HANDOVER_ANSWERS.couldNot && listing.status === 'manual') {
    await deps.store.setListingStatus(userId, listing.id, 'failed', { needs: null, retryAt: null })
    await deps.store.addEvent(userId, { actor: 'user', kind: 'ps_handoff_failed', ref: null, summary: `${site?.name ?? 'A site'}'s removal form did not work for you either. Your agent looks for another way.`, data: { listingId: listing.id, siteId: listing.siteId } })
  }
  if (answer === LISTING_ANSWERS.done && ['manual', 'failed', 'awaiting_email'].includes(listing.status)) {
    // On the site's own form the person picked their own record, so its email may be acted on.
    await deps.store.setListingStatus(userId, listing.id, listing.status === 'awaiting_email' ? 'opted_out' : 'submitted', { retryAt: null, submittedAt: Date.now(), ...(listing.needs === 'site' ? { needs: null, recordKnown: true, pickChecked: true } : {}) })
    // Their word that it was sent, not proof that it is gone: "removed" is only said once the listing's page shows it.
    await deps.store.addEvent(userId, { actor: 'user', kind: 'ps_listing_user_done', ref: null, summary: `You handled ${site?.name ?? 'a site'}'s opt-out yourself. A scan checks whether the listing is gone.`, data: { listingId: listing.id } })
  }
  await wakeCase(deps, userId)
  return true
}

/** An "other name" that may not be searched for this profile: the reason, as the API answers it. */
export class HintsRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message)
  }
}

/** The details that can tell two records with one name apart. Adding one is a reason to try a stopped opt-out again. */
const TELLING_DETAILS = ['birthYear', 'birthDate', 'relatives', 'pastCities'] as const

/**
 * Save the person's details: a field left out keeps its value, null clears it. A full date of birth sets the year
 * too. Listings waiting on a birth detail that is now given resume at once (their task closes, the agent wakes). An
 * opt-out stopped because the record could not be confirmed resumes only when a detail that tells records apart has
 * changed, and its failed rounds still count, so it cannot be sent again and again.
 *
 * Other names are searched like the legal name, so they are held to the same limits (identity.ts `allowOtherNames`):
 * one that is refused throws `HintsRefused`, and nothing is saved.
 */
export async function saveHints(deps: Deps, userId: string, input: SearchHintsInput): Promise<{ hints: SearchHintsInput; ruledOut: number }> {
  const { store } = deps
  if (input.otherNames?.length) {
    const names = await allowOtherNames(deps, userId, input.otherNames)
    if (!names.ok) throw new HintsRefused(names)
  }
  const before = await store.getSearchHints(userId)
  const merged: Record<string, unknown> = { ...before }
  for (const [k, v] of Object.entries(input)) {
    // A no to search engines is only taken back by a yes.
    if (v === undefined || (k === 'webSearch' && v === null)) continue
    if (v === null) delete merged[k]
    else merged[k] = v
  }
  const next = merged as SearchHintsInput
  if (next.birthDate) next.birthYear = Number(next.birthDate.slice(0, 4))
  await store.saveSearchHints(userId, next)
  await store.addEvent(userId, { actor: 'user', kind: 'ps_hints_saved', ref: null, summary: 'You updated the details that help recognize and remove your listings.' })
  if (typeof input.webSearch === 'boolean') await webSwitched(deps, userId, input.webSearch, before.webSearch)
  const told = TELLING_DETAILS.some((k) => next[k] != null && JSON.stringify(next[k]) !== JSON.stringify(before[k] ?? null))

  const ruledOut = await judgeAgain(deps, userId, before)
  await caseChanged(deps, userId, 'details')
  const waiting = (await store.listListings(userId, ['manual'])).filter((l) => l.needs === 'birthYear' || l.needs === 'birthDate' || l.needs === 'pick')
  let resumed = 0
  for (const l of waiting) {
    const site = getSite(l.siteId)
    if (!site || missingBirthDetail(site, next)) continue
    if (l.needs === 'pick') {
      // One more try with the new detail, as one more round: OPT_OUT_ROUNDS still ends it.
      if (!told) continue
      const attempts = l.attempts + 1
      if (attempts >= OPT_OUT_ROUNDS) {
        // Which record is theirs is the one thing only the person can settle: the listing and its card stay as they
        // are ("Which record is yours?"), and Sepia does not try again by itself.
        await store.addEvent(userId, { actor: 'system', kind: 'ps_detail_added', ref: null, summary: `Sepia could not tell which ${site.name} record is yours after several tries, so it does not try again by itself. You can still remove your own record on ${site.name}.`, data: { listingId: l.id, siteId: site.id, attempts: l.attempts, gaveUp: true } })
        continue
      }
      if (l.taskId && (await store.getTask(userId, l.taskId))?.status === 'open') await store.resolveTask(userId, l.taskId, 'Added')
      await store.setListingStatus(userId, l.id, 'confirmed', { needs: null, attempts, retryAt: null })
      await store.addEvent(userId, { actor: 'system', kind: 'ps_detail_added', ref: null, summary: `You added details. Your agent tries ${site.name}'s opt-out again with them.`, data: { listingId: l.id, siteId: site.id, attempts, gaveUp: false } })
      resumed++
      continue
    }
    await store.setListingStatus(userId, l.id, 'confirmed', { needs: null, attempts: 0, retryAt: null })
    if (l.taskId) {
      const task = await store.getTask(userId, l.taskId)
      if (task?.status === 'open') await store.resolveTask(userId, task.id, 'Added')
    }
    await store.addEvent(userId, { actor: 'system', kind: 'ps_detail_added', ref: null, summary: `You added ${NEEDS_LABEL[l.needs!]} for your listing on ${site.name}. ${await whatFollows(deps, userId)}`, data: { listingId: l.id, siteId: site.id, reason: l.needs } })
    resumed++
  }
  if (resumed) await wakeAgentIfDue(deps, userId, await store.peopleSearchMode(userId))
  return { hints: next, ruledOut }
}

/**
 * The operator fixed what made a site's opt-out fail (`people-search retry <site id>`): every approved listing on that
 * site that Sepia gave up on is due again, with its failed rounds forgotten, and its customer's agent is woken.
 */
export async function requeueFailedListings(deps: Deps, siteId: string): Promise<number> {
  const site = getSite(siteId)
  if (!site) return 0
  const failed = await deps.store.failedListings(siteId)
  for (const l of failed) {
    await deps.store.setListingStatus(l.userId, l.id, 'confirmed', { attempts: 0, retryAt: null, needs: null })
    // A form that turned our browser away stays closed to it, whoever asks. The person gets one more card.
    await deps.store.noteForm(l.userId, l.id, { cardAt: null })
    await deps.store.addEvent(l.userId, { actor: 'system', kind: 'ps_requeued', ref: null, summary: `We are trying ${site.name}'s opt-out again.${l.formClosedAt !== null ? " Its form does not let Sepia's browser in, so you get it on a card." : ''}`, data: { listingId: l.id, siteId } })
  }
  for (const userId of new Set(failed.map((l) => l.userId))) await wakeAgentIfDue(deps, userId)
  return failed.length
}

/** dry_run: write down exactly what would be submitted, with no browser and no network. */
async function recordDryRunPlan(deps: Deps, userId: string, listing: ListingRecord, site: PeopleSearchSite) {
  const result: FillResult = {
    outcome: 'blocked',
    finalUrl: null,
    screenshot: null,
    notes: `Dry run: would open ${optOutTarget(await siteAsKnown(deps, site))} and submit its opt-out for this listing with your name, location and your Sepia mailbox${site.confirmation === 'email_link' ? ', then open the confirmation link it emails' : ''}. Nothing was submitted.`,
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
 *
 * Several listings can wait on one sender (two listings on one site; brands that share a mail domain). An email that
 * contains a waiting listing's own link is that listing's. Otherwise each waiting listing gets its own email, in the
 * order the opt-outs were sent, so a second email is never spent on a listing that already has one. The page behind
 * the link is then checked against the listing like any opt-out (the agent's pick check).
 *
 * A listing whose opt-out was stopped after the form went out, or that the customer has since said is not them, may
 * still get its email, and that link must never be opened. Emails arrive in any order and most do not say which
 * record they are for. So for a week after such a stop, every email from that sender that names no listing goes to
 * the stopped listing, and the agent closes it unopened. An approved listing waiting on the same site gets no email
 * meanwhile; it waits the week out and is then sent again (`settleWaiting`).
 */
export async function peopleSearchRefFor(deps: Deps, userId: string, mail: Pick<InboundMail, 'from' | 'spf' | 'dkim'> & Partial<Pick<InboundMail, 'text' | 'html'>>, now = Date.now()): Promise<string | null> {
  if (mail.spf === 'fail' || mail.dkim === 'fail' || (mail.spf !== 'pass' && mail.dkim !== 'pass')) return null
  const sender = domainOf(mail.from)
  if (!sender) return null
  const stopped = (l: ListingRecord) => stoppedAfterSending(l, now)
  const waiting = (await deps.store.listListings(userId, [...AWAITING_MAIL, 'manual', 'rejected'])).filter((l) => (AWAITING_MAIL.includes(l.status) || stopped(l)) && getSite(l.siteId)?.domains.some((d) => domainMatches(sender, d)))
  if (!waiting.length) return null
  const body = `${mail.text ?? ''}\n${mail.html ?? ''}`.toLowerCase()
  const bare = (url: string) => normalizeListingUrl(url).replace(/^https?:\/\/(www\.)?/i, '').toLowerCase()
  const named = waiting.find((l) => !!l.listingUrl && body.includes(bare(l.listingUrl)))
  const sentAt = (l: ListingRecord) => l.submittedAt ?? l.lastSeenAt
  const expectsMail = (l: ListingRecord) => l.status !== 'submitted'
  // While a stopped opt-out's email may still come, it takes every email that does not say whose it is, whatever
  // order they arrive in and however many came before.
  const pool = waiting.some(stopped) ? waiting.filter(stopped) : waiting
  const next = [...pool].sort((a, b) => Number(a.confirmMailAt != null) - Number(b.confirmMailAt != null) || Number(expectsMail(b)) - Number(expectsMail(a)) || sentAt(a) - sentAt(b))[0]!
  const hit = named ?? next
  await deps.store.setListingStatus(userId, hit.id, hit.status, { confirmMailAt: now })
  return `${PS_REF_PREFIX}${hit.id}`
}

/** When the next scheduled scan starts, if there is room for it: the first site's turn, and not within a week of the last scan. */
async function nextScanAt(deps: Pick<Deps, 'store'>, userId: string, fullAt: number, now = Date.now()): Promise<number> {
  const turns = await searchTurns(deps, userId)
  const sites = neverFullySearched(turns) ? auditSites() : scanSites()
  const known = sites.map((s) => turns.get(s.id)!).filter((t) => t.dueAt > 0)
  return Math.max(now, fullAt + APART_MS, known.length ? Math.min(...known.map((t) => t.dueAt)) : fullAt + USUAL_MS)
}

// ───────────── report ─────────────

/**
 * The order a site's listings are shown in: the ones that are the person's or need them, then the likely ones, then
 * the possible ones, each by how strongly they fit. What is gone comes last.
 */
const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}
/** Hints from other listings are left out: they are not something the person told us. */
const SHOWN_FACTS = ['name', 'middle_name', 'surname_spelling', 'suffix', 'age', 'current_city', 'past_city', 'region', 'other_place', 'relative', 'phone', 'email'] as const satisfies readonly ListingFact['kind'][]
const isShownFact = (kind: string): kind is ListingFact['kind'] => (SHOWN_FACTS as readonly string[]).includes(kind)
const place = (l: ListingRecord) => (l.status === 'removed' ? 3 : l.status !== 'found' ? 0 : l.verdict === 'match' ? 1 : 2)
const strongestFirst = (a: ListingRecord, b: ListingRecord) => place(a) - place(b) || (b.score ?? 0) - (a.score ?? 0) || a.firstSeenAt - b.firstSeenAt || a.listingUrl.localeCompare(b.listingUrl)

/** Notes stay out of it: they are the browser's own words, for the operator and the export. */
export const attemptView = (deps: Pick<Deps, 'env'>, a: AttemptRecord, site: Pick<PeopleSearchSite, 'domains'>): PeopleSearchAttempt => ({
  id: a.id,
  scanId: a.scanId,
  label: a.label,
  outcome: SearchOutcome.catch('failed').parse(a.outcome),
  reached: !!a.finalUrl && site.domains.some((d) => domainMatches(hostOf(a.finalUrl!), d)),
  ours: isOurs(a.reason),
  startUrl: a.startUrl,
  finalUrl: a.finalUrl,
  pageTitle: a.pageTitle,
  searchedName: a.searchedName,
  nameSent: a.nameSent ?? null,
  searchedPlace: a.searchedPlace,
  startedAt: a.startedAt,
  finishedAt: a.finishedAt,
  answer: a.answer,
  why: a.why ?? null,
  httpStatus: a.httpStatus ?? null,
  browser: a.browser,
  screenshotUrl: a.screenshotKey ? `${deps.env.publicUrl}/api/people-search/attempts/${a.id}/screenshot` : null,
  screenshotSha256: a.screenshotSha256,
})

export async function buildPeopleSearchReport(deps: Deps, userId: string): Promise<PeopleSearchReport> {
  const { store } = deps
  const [mode, scan, results, stored, runs, customer, hints, searches, checks, shown, now] = await Promise.all([store.peopleSearchMode(userId), store.latestScan(userId), store.latestSiteResults(userId), store.listListings(userId), store.listOptOutRuns(userId), store.getCustomer(userId), store.getSearchHints(userId), store.latestAttempts(userId), store.latestPageChecks(userId), store.latestShown(userId), caseNow(deps, userId)])
  const listings = stored.filter((l) => !isHidden(l))
  const about = dependentName(userId, customer?.legalName)
  const reason = (r: string) => aboutThem(hints.birthYear ? withoutBirthYearAsk(r) : r, about)
  const base = `${deps.env.publicUrl}/api/people-search`
  const resultBySite = new Map(results.map((r) => [r.siteId, r]))
  const lastRun = new Map<string, (typeof runs)[number]>()
  for (const r of runs) if (r.kind === 'opt_out' || r.outcome === 'submitted') lastRun.set(r.listingId, r)

  // What is known to be theirs: where the investigator works, with the names and places their listings proved.
  const known: KnownPerson | null = !customer?.legalName ? null
    : now ? knownPerson({ facts: await store.listFacts(userId), listings: stored, legalName: customer.legalName, region: customer.region })
    : { names: [customer.legalName, ...(hints.otherNames ?? [])], cities: [...(customer.city ? [{ city: customer.city, region: customer.region }] : []), ...(hints.pastCities ?? []).map((p) => ({ city: p.city, region: p.region ?? null }))], region: customer.region, birthYear: hints.birthYear ?? null }

  /** Did the site answer, since `after`, every search that would show this listing's person if they were still there? */
  const askedAll = (l: ListingRecord, after: number): boolean => {
    const site = getSite(l.siteId)
    const wanted = site && known && clearingSearches(site, l, known, Date.now())
    return !!wanted && wanted.every((v) => ANSWERED.has(searches.filter((a) => a.siteId === l.siteId && a.label === v.label && a.at >= after).at(-1)?.outcome ?? ''))
  }

  /** How far "gone" is shown for a listing (contracts `PeopleSearchListing.gone`). */
  const goneOf = (l: ListingRecord, check: AttemptRecord | undefined): PeopleSearchListing['gone'] => {
    if (l.status === 'removed') {
      if (l.removedAt === null) return null
      const r = resultBySite.get(l.siteId)
      // Searches made with the look or after it, as the listing was found and as they are called now, that found nobody who may be
      // them: no listing of the site is still up.
      const clear = !!r && askedAll(l, l.removedAt - HOUR) && ANSWERED.has(r.outcome) && r.at >= l.removedAt - HOUR && r.candidates === 0 && !listings.some((x) => x.siteId === l.siteId && x.id !== l.id && x.status !== 'removed' && x.status !== 'rejected')
      return clear ? 'site' : 'page'
    }
    return SENT.includes(l.status) && check?.outcome === 'unreadable' && check.at > (l.submittedAt ?? 0) ? 'not_seen' : null
  }

  const toListing = (l: ListingRecord): PeopleSearchListing => {
    const run = lastRun.get(l.id)
    const check = checks.find((x) => x.listingId === l.id)
    const seen = l.engine && l.engine !== FROM_PERSON ? shown.find((x) => x.listingId === l.id) : undefined
    return {
      id: l.id,
      siteId: l.siteId,
      listingUrl: l.listingUrl,
      name: l.name,
      age: l.age,
      locations: l.locations,
      relatives: l.relatives,
      verdict: l.verdict,
      reasons: l.reasons.map(reason),
      status: l.status,
      needs: l.needs,
      screenshotUrl: l.screenshotKey ? `${base}/listings/${l.id}/screenshot` : null,
      firstSeenAt: l.firstSeenAt,
      lastSeenAt: l.lastSeenAt,
      removedAt: l.status === 'removed' ? l.removedAt : null,
      approvedAt: l.approvedAt,
      askedAt: l.submittedAt,
      returnedAt: l.returnedAt,
      gone: goneOf(l, check),
      ...(seen ? { shownBy: toShownBy(seen) } : {}),
      ...(l.engine === FROM_PERSON ? { givenByYou: true } : {}),
      ...(now && l.status === 'found' && !l.approved ? { facts: (l.facts ?? []).flatMap((f) => (isShownFact(f.kind) && (f.ours !== null || f.shown !== null) ? [{ kind: f.kind, effect: f.effect, ours: f.ours, shown: f.shown }] : [])) } : {}),
      optOut: run ? { at: run.at, outcome: run.outcome, notes: run.notes, screenshotUrl: run.screenshotKey ? `${base}/listings/${l.id}/opt-out/screenshot` : null, dryRun: run.dryRun } : null,
      check: check
        ? {
            verdict: check.outcome === 'gone' || check.outcome === 'listed' ? check.outcome : 'unreadable',
            startedAt: check.startedAt,
            finishedAt: check.finishedAt,
            finalUrl: check.finalUrl,
            answer: check.answer,
            screenshotUrl: check.screenshotKey ? `${base}/attempts/${check.id}/screenshot` : null,
            screenshotSha256: check.screenshotSha256,
          }
        : null,
    }
  }

  /** Of an engine's result: `notes` is the engine, `label` the query, and the lines are its title, address and snippet (case-work.ts `useResults`). */
  const toShownBy = (a: AttemptRecord): PeopleSearchListing['shownBy'] => {
    const words = (a.pageLines ?? []).map((x) => x.text).filter((t) => !/^https?:\/\/\S+$/.test(t))
    return { engine: a.notes, query: a.label, at: a.finishedAt, title: words[0] ?? '', snippet: words.slice(1).join(' '), screenshotUrl: a.screenshotKey ? `${base}/attempts/${a.id}/screenshot` : null, screenshotSha256: a.screenshotSha256, textSha256: a.pageHash ?? null }
  }

  /** The site that stands for this one was asked and gave no answer. */
  const coverMissing = (site: PeopleSearchSite) => {
    const r = site.coveredBy ? resultBySite.get(site.coveredBy) : undefined
    return !!r && !ANSWERED.has(r.outcome)
  }

  const toProof = (a: AttemptRecord, site: PeopleSearchSite): PeopleSearchAttempt => attemptView(deps, a, site)

  // The last scan was the free audit, and a plan has started since: the full scan comes with the next daily run.
  const fullScanComes = scan?.trigger === 'audit' && (await removalAccess(deps, userId)).removal && (await scanMayUseAi(deps, userId, { quiet: true }))
  // Where the app offers the person the site's form themselves, it is the one that works now, as on a card.
  const offered = new Set(listings.flatMap((l) => (['confirmed', 'manual', 'failed', 'id_refused'].includes(l.status) ? [l.siteId] : [])))
  const forms = new Map(await Promise.all(sitesOf(userId).filter((s) => offered.has(s.id)).map(async (s) => [s.id, await siteFormLink(deps, s)] as const)))
  const sites: PeopleSearchSiteRow[] = sitesOf(userId)
    .filter((s) => s.active)
    .map((site) => {
      const r = resultBySite.get(site.id)
      const mine = listings.filter((l) => l.siteId === site.id && l.status !== 'rejected').sort(strongestFirst)
      let status: PeopleSearchSiteRow['status']
      // A listing proven gone is not where the person is listed: the site counts by what is still up.
      const up = mine.filter((l) => l.status !== 'removed')
      if (up.some((l) => l.verdict === 'match' || l.approved)) status = 'found'
      else if (up.length) status = 'possible'
      else if (!searchable(site)) status = 'skipped'
      else if (!r && scan?.trigger === 'audit' && !site.plainSearch) status = 'skipped'
      else if (r?.outcome === NOT_SEARCHABLE) status = 'skipped'
      else if (!r || r.outcome === POSTPONED) status = 'pending'
      else if (r.outcome === 'found' || r.outcome === 'none') status = 'not_found'
      else status = 'error'
      const attempts = searches.filter((a) => a.siteId === site.id)
      // A newer scan looked again and does not count as a search (`noSearch`): said, so that an older answer is not taken for today's.
      const newest = attempts.at(-1)
      const latest = r && newest && newest.scanId !== r.scanId && newest.at > r.at && !(scan?.id === newest.scanId && scanInProgress(scan, Date.now())) ? { outcome: SearchOutcome.catch('failed').parse(newest.outcome), at: newest.at, ours: isOurs(newest.reason), wants: wantsFirst(newest) } : null
      // Searches this answer does not speak for: the page of their city that could not be read, or what an investigator's round planned and did not make.
      const unanswered = r && status === 'not_found' ? r.queries.filter((q) => !ANSWERED.has(q.outcome)).map((q) => q.label) : []
      const answered = r?.queries.filter((q) => ANSWERED.has(q.outcome)).map((q) => q.label) ?? []
      const note =
        status === 'skipped'
          ? r?.outcome === NOT_SEARCHABLE
            ? 'Not scanned. Its search needs a detail your profile does not have, such as your city and state.'
            : searchable(site) && fullScanComes
              ? 'Not scanned yet. It is part of your plan, and this search is in testing.'
              : `Not scanned. ${searchable(site) ? 'It is not part of the free audit.' : site.noSearch ?? 'It cannot be searched without an account.'}${coverMissing(site) ? ` ${getSite(site.coveredBy!)?.name ?? 'That site'} gave no answer this time.` : ''}`
          : status === 'error'
            ? isOurs(r!.reason)
              ? 'Sepia’s own browser or model was down, so this site was not searched. That says nothing about whether it lists you.'
              : wantsFirst(r!)
              ? WANTS_NOTE[wantsFirst(r!)!]
              : r!.outcome === 'blocked'
              ? 'The site refused to let us look. That says nothing about whether it lists you.'
              : r!.outcome === 'captcha_failed'
                ? 'A human check stopped the search. Sepia does not get around those.'
                : 'The site could not be read this time. That says nothing about whether it lists you.'
            : unanswered.length
              ? `No match for ${answered.join('; ') || 'the searches it answered'}. No answer for ${unanswered.join('; ')}. So this site is only partly searched.`
            : status === 'not_found'
              ? r?.outcome === 'none' && !mine.length
                ? 'The site showed no match for this search. That does not prove you are not listed.'
                : 'None of the listings we could read is clearly you. That does not prove you are not listed.'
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
        // Only searches the site answered: an extra search plain code could not read is not called a search.
        ...(unanswered.length ? { unanswered } : {}),
        searched: r?.queries.filter((q, i) => (i === 0 && !unanswered.length) || q.outcome === 'found' || q.outcome === 'none').map((q) => q.label) ?? [],
        resultsScreenshotUrl: r?.screenshotKey ? `${base}/sites/${site.id}/screenshot` : null,
        // Null for a site that waits or cannot be searched: that is not an outcome of a search.
        outcome: SearchOutcome.safeParse(r?.outcome).data ?? null,
        wants: r ? wantsFirst(r) : null,
        attempts: attempts.map((a) => toProof(a, site)),
        ours: isOurs(r?.reason),
        latest,
        manualOptOut: !optOutAutomatable(site),
        optOutUrl: forms.has(site.id) ? forms.get(site.id)! : site.optOutUrl === 'unknown' ? null : site.optOutUrl,
        listings: mine.map(toListing),
      }
    })
  const lastSearch = sites.flatMap((s): NonNullable<PeopleSearchSiteRow['latest']>[] => (s.latest ? [s.latest] : s.outcome ? [{ outcome: s.outcome, at: s.searchedAt ?? 0, ours: !!s.ours, wants: s.wants ?? null }] : []))
  const ended = (...outcomes: SearchOutcome[]) => lastSearch.filter((x) => !x.ours && outcomes.includes(x.outcome)).length
  const order: Record<PeopleSearchSiteRow['status'], number> = { found: 0, possible: 1, error: 2, pending: 3, not_found: 4, skipped: 5 }
  // Within "found" and "possible", the site with the strongest listing comes first.
  const best = new Map(sites.map((s) => [s.siteId, Math.max(-1, ...listings.filter((l) => l.siteId === s.siteId && l.status !== 'rejected').map((l) => l.score ?? 0))]))
  sites.sort((a, b) => order[a.status] - order[b.status] || best.get(b.siteId)! - best.get(a.siteId)! || a.name.localeCompare(b.name))

  // A scan waiting in line reads as running, never as failed: the app has no word for "queued" yet.
  const status = !scan ? null : scan.status === 'done' || scan.status === 'failed' ? scan.status : scanInProgress(scan, Date.now()) ? 'running' : 'failed'
  const fullAt = scan ? await lastFullScanAt(deps, userId, scan) : null
  return {
    mode,
    // Only a profile with removal is re-scanned on a schedule; a free account has no next date to show.
    nextScanAt: fullAt && (await removalAccess(deps, userId)).removal ? await nextScanAt(deps, userId, fullAt) : null,
    scan: scan && status ? { id: scan.id, status, trigger: scan.trigger, startedAt: scan.startedAt, finishedAt: scan.finishedAt, sitesSearched: scan.sitesSearched, sitesTotal: scan.sitesTotal } : null,
    totals: {
      sites: sites.filter((s) => s.status !== 'skipped').length,
      found: sites.filter((s) => s.status === 'found').length,
      possible: sites.filter((s) => s.status === 'possible').length,
      // A site whose listing is gone is counted under `removed`, not here as well.
      notFound: sites.filter((s) => s.status === 'not_found' && !s.listings.length && !s.unanswered?.length).length,
      // "Removed" means proven: the listing's own page was read and no longer shows the person.
      removed: listings.filter((l) => l.status === 'removed' && l.removedAt !== null).length,
      // Sent to the site, not yet proven gone.
      checking: listings.filter((l) => SENT.includes(l.status)).length,
      optedOut: listings.filter((l) => l.status === 'removed' && l.removedAt !== null).length,
      answered: ended('found', 'none'),
      humanCheck: ended('captcha_failed'),
      wantsFirst: lastSearch.filter((x) => !x.ours && x.wants).length,
      turnedAway: lastSearch.filter((x) => !x.ours && x.outcome === 'blocked' && !x.wants).length,
      couldNotRead: ended('failed'),
      notSearched: lastSearch.filter((x) => x.ours).length,
    },
    sites,
    case: now,
  }
}

// ───────────── routes ─────────────

type Input = <T>(c: Context, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } } }) => Promise<T>

export function peopleSearchRoutes(app: Hono<Vars>, deps: Deps, input: Input) {
  const { store } = deps
  const png = async (c: Context, key: string | null) => {
    const data = key ? await store.readFile(key) : null
    if (!data) return c.json({ error: 'not_found' }, 404)
    return c.body(new Uint8Array(data), 200, { 'content-type': 'image/png', 'cache-control': pictureCache(c) })
  }

  app.get('/api/people-search', async (c) => {
    await rescanOnVisit(deps, c.get('profileId')).catch((err) => deps.log.error('re-scan on visit failed', { err }))
    return c.json(await buildPeopleSearchReport(deps, c.get('profileId')))
  })

  /** What the catalog and the free audit cover, counted from the data, so the app never has to quote a number by hand. */
  app.get('/api/people-search/coverage', (c) => c.json(auditFacts()))

  app.post('/api/people-search/scan', async (c) => {
    const profileId = c.get('profileId')
    const customer = await store.getCustomer(profileId)
    if (!customer?.legalName) return c.json({ error: 'profile_incomplete', message: 'Add your legal name (and city and state) first.' }, 409)
    const last = await store.latestScan(profileId)
    if (scanInProgress(last, Date.now())) return c.json({ error: 'scan_running', message: 'A scan is already running.' }, 409)
    if (deps.env.mode === 'cloud' && last && Date.now() - last.startedAt < MANUAL_SCAN_INTERVAL_MS) return c.json({ error: 'scan_rate_limited', message: 'You can scan once a day.' }, 429)
    // Only the account holder, and dependents an adult vouched for; and only a few different names per account.
    const allowed = await allowSearch(deps, profileId)
    if (!allowed.ok) return c.json({ error: allowed.error, message: allowed.message }, allowed.status)
    await startScan(deps, profileId, 'manual')
    return c.json(await buildPeopleSearchReport(deps, profileId))
  })

  app.post('/api/people-search/listings/:id/confirm', async (c) => {
    const profileId = c.get('profileId')
    const { isMe } = await input(c, ConfirmListingInput)
    // "That's me" asks for a removal. "Not me" stops one, and is always accepted.
    const stopped = isMe ? startRefusal(deps, await store.getCustomer(profileId)) : null
    if (stopped) return c.json(stopped, 409)
    const done = await answerListing(deps, profileId, c.req.param('id'), isMe).catch((err) => {
      if (err instanceof ConsentError) return err
      throw err
    })
    if (done instanceof ConsentError) return c.json({ error: 'authorization_required', message: done.message }, 403)
    if (!done) return c.json({ error: 'not_found' }, 404)
    return c.json(await buildPeopleSearchReport(deps, profileId))
  })

  app.get('/api/people-search/hints', async (c) => c.json(await store.getSearchHints(c.get('profileId'))))

  app.post('/api/people-search/hints', async (c) => {
    const profileId = c.get('profileId')
    const hints = await input(c, SearchHintsInput)
    let ruledOut = 0
    try {
      ruledOut = (await saveHints(deps, profileId, hints)).ruledOut
    } catch (err) {
      if (!(err instanceof HintsRefused)) throw err
      return c.json({ error: err.refusal.error, message: err.refusal.message }, err.refusal.status)
    }
    return c.json({ ok: true, ruledOut })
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

  app.get('/api/people-search/attempts/:id/screenshot', async (c) => {
    const a = await store.getAttempt(c.get('profileId'), c.req.param('id'))
    return png(c, a?.screenshotKey ?? null)
  })

  app.get('/api/people-search/sites/:siteId/screenshot', async (c) => {
    const r = (await store.latestSiteResults(c.get('profileId'))).find((x) => x.siteId === c.req.param('siteId'))
    return png(c, r?.screenshotKey ?? null)
  })
}
