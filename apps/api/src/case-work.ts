// The investigator at work: rounds, the waking of the lead, and the workers (docs/ARCHITECTURE.md "The investigator").
//
// Removal is part of the same loop and goes on between rounds, for as long as a listing is up (`betweenRounds`): the yes of the
// person, a mail from a site or a day that has come wakes the lead, and case-removal.ts has the workers.
//
//   a scan is due -> `openRound` -> the lead is woken (`stepCase`) -> it plans the searches and hands out a few jobs, each with a
//   reason -> code works through the plan (`workPlan`) -> workers claim the jobs (`workCase`) and do one thing each -> what they
//   found is judged by code -> the lead is woken when there is something to decide, and changes the plan
//
// Whatever changes the case is looked at here: a job that ended, an answer of the person, a detail they added. It wakes the lead
// only when a decision follows from it (`newsOf`, `SHUT_TOGETHER`) or the plan runs out: forty sites that simply answer are not
// forty wakings. The lead decides what to try; this file holds what it may: sites of the round, consent, repeats, money,
// numbers and time. The first web query is started beside the first sites, whoever plans: engines are other hosts, so nothing waits for
// them (`nextOnWeb`). A planned search is checked when it is planned and again when its turn comes. When the lead is off, down or out of budget, the open directions are worked through in the default
// order, so a case never depends on a model.
//
// `stepCase` is the only place a round moves on or ends, under a lock per person, so two wakes at once are one after the
// other and the second sees what the first did.

import type { PeopleSearchSite } from '@sepia/broker-data/people-search'
import { LEAD_JOBS, readConfig, runLead, verifyPage, type LeadAction, type LeadDesk, type LeadRun } from '@sepia/agent'
import { NotReadyError, SearchOutcome, WEB_ENGINE_NAMES, type RoundState, type SearchCandidate, type SearchResult, wantsFirst, type WebEngine, type WebResult, type WebSearchResult } from '@sepia/contracts'
import { composeWebQuery, directionKey, ENGINE_PAUSE_MS, ENGINE_REST_MS, engineTurns, isShut, matchListing, nextDirections, pageFits, plannedSearches, readResult, sameRecord, unknownSiteDomain, WEB, webAddsNothing, webDirection, webQueryKey, WEB_QUERY_LIMITS, type Direction, type Judgement, type MatchCandidate, type WebQuery } from '@sepia/core'
import { normalizeListingUrl, ProfileGoneError, type ClaimedIntent, type FoundAs, type IntentResult, type ListingRecord, type NewIntent, type SiteQuery } from '@sepia/db'
import { createHash } from 'node:crypto'
import { normName } from './authorization.ts'
import { askedOnWeb, boardOf, byAnswers, closedSites, enginesFirst, givenFacts, isKinsName, judgeFor, keepWhy, loadCase, nameIsCommon, nameTextOf, MUST_DO, nextOnWeb, onSite, pagesShut, planKey, queryable, queryFacts, REMOVAL_KINDS, resting, SEARCHES_HANDED, searchesPerSite, searchesThere, SHUT_WORDS, shutBy, shortIds, shownFacts, siteOfHost, standings, isTheirs, takesCity, toView, unplanned, variantsFor, type Board, type CaseFile, type JobDetail, type Judge, type PlanStep, type SetAside, type ShortIds, type ShutBy } from './case-file.ts'
import { confirmLinkJob, handOverLookJob, handOverRemovalJob, handOverSearchJob, letterJob, noteMayHaveSent, optOutJob, recheckJob } from './case-removal.ts'
import { allowOtherNames } from './identity.ts'
import { INVESTIGATOR_STOP_STATE, investigatorFor, tellAboutWebSearch, WEB_ON_AGAIN, webStanding } from './investigator.ts'
import { listingPageState, pageIsAway, samePage } from './people-search-proof.ts'
import {
  ANSWERED, askIsThisYou, checkGone, dropApproval, isDue, isOurs, lastFullScanAt, MAX_LISTINGS, MAX_RETRY_SCANS, NOT_SEARCHABLE, onListingSeen, POSTPONED, scanMayUseAi, scanSites, searchTurns, searchWithRetry, startScan, tellScanDone, wakeAgentIfDue, type ScanCounts,
} from './people-search.ts'
import { runShadow } from './case-shadow.ts'
import { leadPlaybook } from './playbook-learn.ts'
import { getSite } from './sites.ts'
import { withLock } from './runtime.ts'
import type { LeadJobData } from './jobs.ts'
import type { Deps } from './wiring.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A worker keeps its job this long without a sign of life. */
const LEASE_MS = 3 * MINUTE
/** Jobs of one person at once. */
const PER_PERSON = 2
/** Model errors in a row after which this round goes on without the lead. */
const LEAD_ERRORS = 3
/** Times one job is tried when our own side is down, and the wait between. */
const OUR_TRIES = 3
const OUR_WAIT_MS = 3 * MINUTE
/** A removal step that was not started this long after its time is asked about anew. */
const REMOVAL_LATE_MS = 2 * 24 * HOUR
/** How often everybody's removals are looked through for a day that has come. */
const SWEEP_MS = 30 * MINUTE
/** A round that ended without the search engines is taken up again for them this long. After that the next full round is near. */
const WEB_LATE_MS = 21 * 24 * HOUR
/** What a listing's own page said counts beside a results page this long. */
const PAGE_COUNTS_MS = 30 * 24 * HOUR
/** Web queries that may wait at once. They run one after the other, and each answer can change the next. */
const WEB_WAITING = 2
/** With no more than this many jobs left the lead is asked for the next ones, also when nothing new was found. */
const FEW_LEFT = 2
/** Code adds from the plan while fewer jobs than this wait or run: what the workers do now and one more. The other places are free for what the lead decides. */
const PLAN_LIVE = PER_PERSON + 1
/** So many more sites that shut us out are a reason to ask for another way: one web query names as many. Fewer wait for the end of the plan. */
const SHUT_TOGETHER = WEB_QUERY_LIMITS.sites
/** Steps that went as they should. Nothing follows from them that needs a thought: what comes next has its day, or comes by mail. */
const ROUTINE: ReadonlySet<string> = new Set(['sent', 'confirmed', 'covered', 'letter_sent', 'handed_over', 'still_there'])
/** Model steps one site search is expected to take, for the money set aside before the first one shows what it costs. */
const SEARCH_STEPS = 8

/** The kinds of work this program has a worker for. A direction of another kind is not offered. */
const WORKERS: Partial<Record<Direction['kind'], (deps: Deps, job: ClaimedIntent, c: CaseFile) => Promise<IntentResult>>> = {
  search_site: searchSite, web_search: webSearch, open_listing: openListing, ask_person: askPerson,
  opt_out: optOutJob, confirm_link: confirmLinkJob, recheck: recheckJob, send_letter: letterJob, hand_over_removal: handOverRemovalJob, hand_over_look: handOverLookJob, hand_over_search: handOverSearchJob,
}
const KINDS: ReadonlySet<string> = new Set(Object.keys(WORKERS))

// ───────────── opening a round ─────────────

/**
 * May one more round open? The hours of a round count from its opening, and all of them share the same few browsers: opened all at
 * once, a busy day's rounds would all run out of time together. Free audits and people who paused take no place.
 */
export async function roomForRound(deps: Deps): Promise<boolean> {
  let open = 0
  for (const { userId, round } of await deps.store.runningRounds()) {
    if (round.plain) continue
    const c = await deps.store.getCustomer(userId)
    if (c && c.status !== 'paused' && c.stoppedByPersonAt == null) open++
  }
  return open < deps.env.investigator.openRounds
}

/** Turns a scan into a round of the case and wakes the lead. Called again for one that is open already, it only wakes it. */
export async function openRound(deps: Deps, o: { userId: string; scanId: string; siteIds?: string[]; plain: boolean }): Promise<void> {
  const { store } = deps
  const { userId, scanId } = o
  const scan = await store.getScan(userId, scanId)
  if (!scan) return
  if (!scan.round) {
    const now = Date.now()
    const wanted = scanSites().filter((s) => !o.siteIds || o.siteIds.includes(s.id))
    const turns = await searchTurns(deps, userId)
    const siteIds = wanted.filter((s) => !o.plain || s.plainSearch).map((s) => s.id)
    const early = scan.trigger === 'manual' && !!o.siteIds && deps.env.mode === 'cloud'
    const round: RoundState = {
      siteIds,
      // A follow-up goes on where the last full round stopped: what that one asked is not asked again.
      since: scan.trigger === 'retry' ? Math.min(now, await lastFullScanAt(deps, userId, { trigger: scan.trigger, startedAt: scan.startedAt })) || now : now,
      plain: o.plain,
      codeOnly: early ? siteIds.filter((id) => !isDue(turns.get(id)!, scan.startedAt)) : [],
      again: siteIds.filter((id) => turns.get(id)?.triedAt != null),
      wakes: 0, byLead: 0, byCode: 0, lastWakeAt: now, errors: 0,
    }
    await store.updateScan(userId, scanId, { status: 'running', startedAt: now, round })
    if (scan.trigger !== 'retry') await store.reviveDropped(userId, now)
    await store.openGoal(userId, { kind: 'find_listings', reason: 'round_opened' })
    if (!o.plain) await tellAboutWebSearch(deps, userId)
  }
  await deps.jobs.enqueueLead(userId)
}

/**
 * Something about the person changed: an answer, or a detail. A round that is open hears of it. Without one, a new round
 * starts only when the change opens a search nobody made: a city or a name found on a listing they just confirmed.
 */
export async function caseChanged(deps: Deps, userId: string, what: 'answer' | 'details'): Promise<void> {
  if ((await investigatorFor(deps, userId)) !== 'on') return
  const scan = await deps.store.latestScan(userId)
  if (!scan) return
  try {
    if (scan.status === 'queued') return
    if (scan.status === 'running') {
      await deps.jobs.enqueueLead(userId)
      return
    }
    // Their yes may start a removal, whether or not there is something new to search for.
    await deps.jobs.enqueueLead(userId)
    const known = new Set((await deps.store.factOutlines(userId)).filter((f) => f.standing !== 'lead').map((f) => f.id))
    // It was not worked on before: nothing to compare with, and the next round starts from everything.
    if (!known.size) return
    await learn(deps, userId)
    const facts = await deps.store.factOutlines(userId)
    const fresh = facts.some((f) => (f.kind === 'name' || f.kind === 'city') && f.standing !== 'lead' && f.standing !== 'rejected' && !known.has(f.id))
    if (fresh) await followUp(deps, userId, what === 'answer' ? 'Your answer gave us something new to search with.' : 'Your details gave us something new to search with.')
    else await webFollowUp(deps, userId)
  } catch (err) {
    if (err instanceof ProfileGoneError) return
    // The answer itself is saved. The daily tick opens the next round.
    deps.log.error('the case did not hear of a change', { userId, err })
  }
}

/** A short round that goes on where the last full one stopped, a few times per full round at most. */
async function followUp(deps: Deps, userId: string, why: string): Promise<boolean> {
  const scan = await deps.store.latestScan(userId)
  if (!scan || scan.trigger === 'audit' || scan.status === 'queued' || scan.status === 'running') return false
  const full = (await deps.store.latestFullScanAt(userId)) ?? 0
  if ((await deps.store.retryScansSince(userId, full)) >= MAX_RETRY_SCANS) return false
  const { sites: dead } = await deps.store.deadEnds()
  return (await startScan(deps, userId, 'retry', scanSites().filter((s) => !dead.has(s.id)).map((s) => s.id), { follow: why })) !== null
}

/**
 * The person turned search engines on again, and the last round went without them: it goes on there. Otherwise they would wait for the next full round, weeks away.
 */
async function webFollowUp(deps: Deps, userId: string): Promise<boolean> {
  const full = await deps.store.latestFullScanAt(userId)
  if (full === null || full < Date.now() - WEB_LATE_MS) return false
  // Turned on before that round: it had its chance to ask them.
  if ((await webStanding(deps, userId)) !== 'on' || ((await deps.store.eventStats(userId, WEB_ON_AGAIN)).lastAt ?? 0) <= full) return false
  if ((await deps.store.listIntents(userId, { since: full })).some((j) => j.kind === 'web_search' && j.status !== 'refused' && j.outcome !== 'round_ended')) return false
  return followUp(deps, userId, 'You turned search engines on again, so the search goes on there.')
}

// ───────────── facts and verdicts ─────────────

/** Brings the facts of the case up to date with what the person gives now, their answers and the listings that are theirs. */
async function learn(deps: Deps, userId: string): Promise<void> {
  const { store } = deps
  const customer = await store.getCustomer(userId)
  if (!customer?.legalName) return
  await store.syncGivenFacts(userId, givenFacts({ legalName: customer.legalName, city: customer.city, region: customer.region, emails: customer.knownEmails.filter((e) => e.verifiedAt != null).map((e) => e.address) }, await store.getSearchHints(userId)))
  const listings = await store.listListings(userId)
  const shown = new Set((await store.listFacts(userId)).flatMap((f) => f.sources.map((s) => s.listingId)))
  // A listing that became theirs (they said so) tells what it shows.
  for (const l of listings) if (isTheirs(l) && !shown.has(l.id) && l.name) await store.addListingFacts(userId, l.id, shownFacts(l, undefined, l.otherNames))
  for (const f of standings(await store.listFacts(userId), listings)) await store.setFactStanding(userId, f.id, f.standing)
}

/** Listings whose verdict rests on something that changed are judged again, from what they showed. */
async function judgeStale(deps: Deps, c: CaseFile): Promise<number> {
  const ids = new Set(await deps.store.listingsToJudge(c.userId))
  if (!ids.size) return 0
  const judge = judgeFor(deps, c)
  const out: string[] = []
  for (const l of c.listings.filter((x) => ids.has(x.id))) {
    if (l.approved || l.status !== 'found' || !l.name) {
      await deps.store.saveVerdict(c.userId, l.id, { verdict: l.verdict, score: l.score ?? 0, reasons: l.reasons, facts: l.facts ?? [], missing: l.missing ?? [], uses: [], readAt: c.now })
      continue
    }
    const { judgement: j } = judge.of({ id: l.siteId }, l.listingUrl, l, { engine: !!l.engine, readAt: l.lastSeenAt })
    if (j.verdict === 'no') out.push(l.id)
    await deps.store.saveVerdict(c.userId, l.id, { ...j, uses: judge.uses(j), readAt: c.now })
  }
  await deps.store.ruleOut(c.userId, out)
  return ids.size
}

/** People set aside in this round because nothing tied them to the person: looked at again with what is known now. */
async function secondLook(deps: Deps, c: CaseFile): Promise<number> {
  const theirs = c.listings.filter(isTheirs).length
  if (!theirs) return 0
  let placed = 0
  const judge = judgeFor(deps, c)
  const seen = new Set(c.listings.map((l) => `${l.siteId}|${normalizeListingUrl(l.listingUrl)}`))
  for (const o of c.jobs.flatMap((j) => (j.detail as JobDetail | null)?.others ?? [])) {
    const site = getSite(o.siteId)
    const key = `${o.siteId}|${normalizeListingUrl(o.listingUrl)}`
    if (!site || seen.has(key)) continue
    seen.add(key)
    if (await place(deps, c, judge, site, { ...o, screenshot: null }, { ...(o.engine ? { engine: o.engine } : {}) })) placed++
  }
  return placed
}

const setAside = (site: PeopleSearchSite, x: MatchCandidate & { listingUrl: string }, engine?: string): SetAside => ({ siteId: site.id, listingUrl: x.listingUrl, name: x.name, age: x.age, locations: x.locations, relatives: x.relatives, phones: x.phones ?? [], ...(engine ? { engine } : {}) })

/**
 * A results page often says less than the listing's own page did when it was opened. What that page showed is not lost because a
 * later search shows the same record again with an age or a city missing.
 */
function withItsPage(c: CaseFile, site: PeopleSearchSite, shown: SearchCandidate, engine?: string): SearchCandidate {
  const known = c.listings.find((l) => l.siteId === site.id && normalizeListingUrl(l.listingUrl) === normalizeListingUrl(shown.listingUrl))
  if (!known || engine || known.engine || known.status === 'rejected' || !c.pageLooks.some((x) => x.listingId === known.id && x.outcome === 'read' && x.at > c.now - PAGE_COUNTS_MS)) return shown
  if (!sameRecord(known, shown, { now: c.now, readAt: known.lastSeenAt })) return shown
  const both = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])]
  return { ...shown, age: shown.age ?? known.age, locations: both(shown.locations, known.locations), relatives: both(shown.relatives, known.relatives), phones: both(shown.phones, known.phones) }
}

/**
 * Judges one person shown at one address and keeps the listing when it may be theirs. Null: it is somebody else, and
 * nothing about them is kept as a listing.
 */
export async function place(deps: Deps, c: CaseFile, judge: Judge, site: PeopleSearchSite, shown: SearchCandidate, o: { engine?: string; /** The search of the site that showed it. */ foundAs?: FoundAs; quotes?: ReadonlyMap<string, string>; otherNames?: readonly string[]; attemptId?: string; pageHash?: string | null } = {}): Promise<{ listing: ListingRecord; judgement: Judgement; created: boolean } | null> {
  const { store } = deps
  const { userId, scanId } = c
  shown = withItsPage(c, site, shown, o.engine)
  const { judgement, changed, known } = judge.of(site, shown.listingUrl, shown, { engine: !!o.engine })
  if (judgement.verdict === 'no') {
    // It waited to be asked about, and what is shown now rules it out.
    if (known && known.status === 'found' && !known.approved && !o.engine) await store.dropUnanswered(userId, [known.id])
    return null
  }
  // What the site itself showed says more than an engine's snippet about it.
  if (o.engine && known && (!known.engine || known.approved || known.status !== 'found')) return { listing: known, judgement, created: false }
  const mode = await store.peopleSearchMode(userId)
  if (changed) await dropApproval(deps, userId, changed, site)
  const names = o.otherNames ?? (changed ? undefined : known?.otherNames)
  const foundAs = [...new Map([...(changed ? [] : (known?.foundAs ?? [])), ...(o.foundAs ? [o.foundAs] : [])].map((f) => [`${f.name}|${f.place}`, f])).values()].slice(0, 4)
  const up = await store.upsertListing(userId, {
    siteId: site.id,
    listingUrl: shown.listingUrl,
    verdict: judgement.verdict,
    details: { name: shown.name, age: shown.age, locations: shown.locations, relatives: shown.relatives, phones: shown.phones, reasons: judgement.reasons, score: judgement.score, facts: judgement.facts, missing: judgement.missing, ...(judge.commonName ? { commonName: true } : {}), ...(o.engine ? { engine: o.engine } : {}), ...(names?.length ? { otherNames: [...names] } : {}), ...(foundAs.length ? { foundAs } : {}) },
    screenshot: shown.screenshot,
    scanId,
    now: c.now,
  })
  if (up.listing.status === 'rejected') return null
  await store.saveVerdict(userId, up.listing.id, { ...judgement, uses: judge.uses(judgement), readAt: c.now })
  if (isTheirs({ ...up.listing, verdict: judgement.verdict })) await store.addListingFacts(userId, up.listing.id, shownFacts(shown, o.quotes, o.otherNames), { ...(o.attemptId ? { attemptId: o.attemptId } : {}), ...(o.pageHash ? { pageHash: o.pageHash } : {}) })
  // Back after it was gone, or still up after an opt-out: as in a scan. Whether to ask is the lead's choice, except where
  // an address they confirmed shows somebody else now.
  await onListingSeen(deps, userId, site, up.listing, !!changed, changed ? null : up.previous, mode, c.now)
  return { listing: up.listing, judgement, created: up.created }
}

// ───────────── one waking ─────────────

const spentOn = async (deps: Pick<Deps, 'store'>, c: { userId: string; ref: string }) => {
  const by = await deps.store.spentFor(c.userId, c.ref)
  return { lead: by.lead ?? 0, all: Object.values(by).reduce((n: number, usd) => n + (usd ?? 0), 0) }
}

/** What one model search may cost, before and after the first of the round showed it. */
const searchUsd = async (deps: Deps, c: Pick<CaseFile, 'userId' | 'ref'>) => Math.max(SEARCH_STEPS * readConfig(deps.env.raw).browserStepUsd, await deps.store.dearestFor(c.userId, c.ref, 'scan'))
/** For the worker of a job: sets the money of one model search aside, right before it. The round's limit holds over all its jobs. */
export const roomFor = (deps: Deps, job: ClaimedIntent, c: Pick<CaseFile, 'ref'>) => () =>
  deps.store.reserveUsd(job.id, job.token, { ref: c.ref, searchUsd: SEARCH_STEPS * readConfig(deps.env.raw).browserStepUsd, limitUsd: deps.env.investigator.roundUsd })
/** A search that costs model money whatever happens: code cannot read that site. */
const needsMoney = (j: { kind: string | null; siteId: string | null }) => j.kind === 'search_site' && !!j.siteId && !getSite(j.siteId)?.plainSearch

/**
 * Everything of a case that can change what the lead would do, as a hash: facts, listings, the web search, and jobs whose result
 * is worth a thought. A link the site mailed is opened by code (`MUST_DO`). A site that has nobody of that name changes nothing, nor
 * does a query that brought nothing: such answers collect until few jobs are left. Sites that shut us out collect too (`SHUT_TOGETHER`).
 */
function newsOf(c: CaseFile): string {
  const told = c.jobs.filter((j) => j.finishedAt !== null && (j.status === 'done' || j.status === 'failed') && j.kind !== 'search_site' && j.kind !== 'ask_person' && !(j.kind === 'web_search' && j.outcome === 'none') && !ROUTINE.has(j.outcome ?? ''))
  return createHash('sha256').update(JSON.stringify([
    c.facts.map((f) => `${f.id}:${f.standing}`).sort(),
    c.listings.map((l) => `${l.id}:${l.verdict}:${l.status}:${l.approved}:${!!l.ruledOut}`).sort(),
    c.web.standing, c.web.engines.filter((e) => e.ready).map((e) => e.id), told.map((j) => j.id).sort(),
  ])).digest('hex')
}

export async function runLeadJob(deps: Deps, job: LeadJobData): Promise<void> {
  if (job.shadow) {
    if ((await investigatorFor(deps, job.userId)) !== 'shadow') return
    await runShadow(deps, job.userId, job.shadow)
    return
  }
  const ran = await withLock(deps, `sepia-lead:${job.userId}`, () => stepCase(deps, job.userId).catch((err) => {
    if (!(err instanceof ProfileGoneError)) throw err
  }))
  // Another waking is under way and may have looked before this change: once more, shortly.
  if (!ran) await new Promise((r) => setTimeout(r, 1000)).then(() => deps.jobs.enqueueLead(job.userId))
}

async function stepCase(deps: Deps, userId: string): Promise<void> {
  const { store, log } = deps
  const scan = await store.latestScan(userId)
  if (!scan?.round || scan.status !== 'running') {
    // Its round was ended from outside (the name changed, the scan failed): what still waits for it is called off.
    const goal = (await store.intentOutlines(userId, { statuses: ['open'], limit: 20 })).find((i) => i.kind === 'find_listings')
    if (goal) await store.closeGoal(userId, goal.id, { status: 'dropped', outcome: 'round_ended' })
    if (scan) await betweenRounds(deps, userId, scan.id)
    return
  }
  const round = scan.round
  const save = () => store.updateScan(userId, scan.id, { round })
  const mode = await investigatorFor(deps, userId)
  const customer = await store.getCustomer(userId)
  if (!customer?.legalName || customer.status === 'deleting') return
  const legalBefore = (await store.listFacts(userId)).find((f) => f.kind === 'name' && f.role === 'legal')?.text
  await learn(deps, userId)
  let c = await loadCase(deps, userId, scan.id, round)
  if (!c) return
  const cfg = deps.env.investigator
  const late = c.now - scan.startedAt > cfg.roundHours * HOUR
  if (mode !== 'on' || customer.stoppedByPersonAt != null) return endRound(deps, c, 'stopped')
  if (legalBefore && normName(legalBefore) !== normName(c.legalName)) return endRound(deps, c, 'renamed')
  // Paused: nothing runs, and the round waits for them as long as it may.
  if (!c.consent.search) return late ? endRound(deps, c, 'too_late') : undefined

  if ((await judgeStale(deps, c)) + (await secondLook(deps, c))) {
    await learn(deps, userId)
    c = (await loadCase(deps, userId, scan.id, round))!
  }
  // A plan that began while the round runs: nobody is searched for on the web before they were told.
  if (c.web.standing === 'on' && !round.plain) await tellAboutWebSearch(deps, userId)

  const spent = await spentOn(deps, c)
  const mayAi = !round.plain && (await scanMayUseAi(deps, userId, { quiet: true, again: round.siteIds.every((id) => round.again.includes(id)) }))
  const mayThink = mayAi && spent.all < cfg.roundUsd
  // Model searches that still fit into the round's money, with those handed out already.
  const each = await searchUsd(deps, c)
  const affordable = each > 0 ? Math.floor((cfg.roundUsd - spent.all) / each + 1e-9) : Infinity
  const pricedJobs = () => c!.taken.filter((j) => (j.status === 'queued' || j.status === 'running') && needsMoney(j)).length
  const searchesLeft = () => affordable - pricedJobs()
  const mayModel = mayThink && affordable > 0
  let board = boardOf(deps, c, KINDS, { allowModel: mayModel })
  /** The questions that are left when no page is read any more. */
  const asksNow = () => boardOf(deps, c!, KINDS, { allowModel: false, readFirst: false }).open.filter((d) => d.kind === 'ask_person')
  // What a round waits for is its searching. A removal takes weeks and never holds it open.
  const live = () => c!.taken.filter((j) => (j.status === 'queued' || j.status === 'running') && !REMOVAL_KINDS.has(j.kind as Direction['kind'])).length
  const jobsLeft = () => cfg.maxJobs - round.byLead - round.byCode
  if (late || jobsLeft() <= 0) {
    if (live()) return
    // Questions cost nothing and are what the round was for.
    if (await handOut(deps, c, asksNow(), 'code', LEAD_JOBS)) return
    return endRound(deps, c, late ? 'too_late' : 'jobs')
  }
  const reload = async () => {
    c = (await loadCase(deps, userId, scan.id, round))!
    board = boardOf(deps, c, KINDS, { allowModel: mayModel })
  }
  // The lead's plan goes on without it, also when it is not asked any more.
  const goOn = async () => {
    const n = await workPlan(deps, c!, board, Math.min(PLAN_LIVE - live(), jobsLeft()), searchesLeft())
    if (!n) return
    round.byLead += n
    await save()
    await reload()
  }
  if (c.plan.length) await goOn()
  // Removal is never kept waiting by a full round: there is always room for a step or two of it.
  const room = Math.max(Math.min(LEAD_JOBS - live(), jobsLeft()), board.removal.length ? 2 : 0)
  if (room <= 0) return

  if (await openLinks(deps, c, board)) await reload()

  // ── the lead ──
  if (!round.leadOff) {
    if (spent.lead >= cfg.leadUsd) round.leadOff = 'budget'
    // One waking per site on top: there is that much more to hear of.
    else if (round.wakes >= (cfg.maxWakes && cfg.maxWakes + round.siteIds.length)) round.leadOff = 'wakes'
    else if (round.errors >= LEAD_ERRORS) round.leadOff = 'errors'
    if (round.leadOff) log.info('the round goes on without the lead', { userId, scanId: scan.id, why: round.leadOff })
  }
  let finished = round.leadOff === 'finished'
  const seen = newsOf(c)
  // While something runs, few jobs left is a reason only when there is something to add to them.
  const more = board.open.length + board.web.length + board.removal.length > 0
  const shut = closedSites(c).size
  const another = board.web.length > 0 && shut - (round.closed ?? 0) >= SHUT_TOGETHER
  const news = seen !== round.seen || another || (!c.plan.length && live() <= (round.idle || !more ? 0 : FEW_LEFT))
  // What the lead may cost now: its own money, and what the searches under way leave of the round's.
  const purse = Math.min(cfg.leadUsd - spent.lead, cfg.roundUsd - spent.all - each * pricedJobs())
  if (deps.harness && mayThink && !round.leadOff && news && purse > 0 && (board.open.length || board.removal.length || board.web.length || c.web.standing === 'on' || c.jobs.some((j) => j.finishedAt !== null && j.finishedAt > round.lastWakeAt))) {
    const run = await askLead(deps, () => c!, () => board, room, reload, purse, async () => (await store.getScan(userId, scan.id))?.status !== 'running' || (await investigatorFor(deps, userId)) !== 'on', searchesLeft)
    // A model that did not answer has decided nothing: what woke it is asked about again.
    if (run.stop !== 'error') Object.assign(round, { seen, closed: shut })
    round.idle = run.sent === 0
    round.wakes++
    round.byLead += run.sent
    round.lastWakeAt = Date.now()
    round.errors = run.stop === 'error' ? round.errors + 1 : 0
    finished = run.finished
    if (finished) round.leadOff = 'finished'
    log.info('lead woken', { userId, scanId: scan.id, sent: run.sent, planned: c.plan.length, dropped: run.dropped, refused: run.refused, finished, stop: run.stop, costUsd: run.costUsd, ...(run.error ? { error: run.error.slice(0, 200) } : {}) })
    await save()
    await reload()
    // The web is asked beside the sites from the start. When the lead made no query of its own yet, and dropped none, code makes the first.
    if (run.stop !== 'error' && ![...c.jobs, ...c.taken].some((j) => j.kind === 'web_search' && j.status !== 'refused')) {
      const begun = await handOut(deps, c, nextOnWeb(c, board), 'code', 1, board)
      if (begun) {
        round.byCode += begun
        await save()
        await reload()
      }
    }
    if (run.sent) {
      await deps.jobs.nudgeCaseWork(run.sent)
      await handOut(deps, c, board.removal.filter((d) => MUST_DO.has(d.kind)), 'code', 2)
      return
    }
  }
  // The person said yes to these. They are done now, whatever else the round waits for. The rest of a removal follows
  // the lead, or the default order when there is none.
  if (board.removal.length) await handOut(deps, c, (round.leadOff && round.leadOff !== 'finished') || !deps.harness || !mayThink ? board.removal.filter((d) => d.kind !== 'hand_over_search') : board.removal.filter((d) => MUST_DO.has(d.kind)), 'code', 2)
  // It waits for what is running: it is woken when that ends.
  if (live() && !round.leadOff && !finished && round.wakes > 0 && (round.errors === 0 || c.plan.length)) return

  // ── the default order ──
  // One web query beside the searches of the sites, and the first of both at once.
  const plan = finished ? asksNow() : [...nextOnWeb(c, board), ...unplanned(c, board.open).sort((a, b) => b.rank - a.rank)]
  const n = await handOut(deps, c, plan, 'code', room, board, searchesLeft())
  if (n) {
    round.byCode += n
    await save()
    return
  }
  // A planned search whose site a removal is on now has its turn when that ends.
  const busy = new Set(soon(c).map((j) => j.siteId))
  if (live() || c.plan.some((s) => busy.has(s.siteId))) return
  // The web waited for more sites to close, and the sites that are left cannot be asked now: a query that names a few is better than none.
  if (!finished && board.web[0] && (await handOut(deps, c, [board.web[0].direction], 'code', 1, board))) {
    round.byCode++
    await save()
    return
  }
  if (!mayAi && !round.plain && spent.all < cfg.roundUsd) await scanMayUseAi(deps, userId) // tells the person, once, when a limit is why
  const short = mayAi && (spent.all >= cfg.roundUsd || affordable <= 0) && round.siteIds.some((id) => !getSite(id)?.plainSearch && !round.codeOnly.includes(id) && !c!.jobs.some((j) => j.kind === 'search_site' && j.siteId === id && j.finishedAt !== null && j.outcome !== 'budget'))
  await endRound(deps, c, finished ? 'lead_finished' : short || spent.all >= cfg.roundUsd ? 'budget' : 'nothing_left')
}

/**
 * Starts the next searches of the lead's plan, in its order. Each is checked once more: a site may have shut us out since, a fact may
 * be gone. What is not allowed any more, or was done meanwhile, leaves the plan; what only has to wait, for its site or for money, stays. Returns how many.
 */
async function workPlan(deps: Deps, c: CaseFile, board: Board, count: number, searchesLeft: number): Promise<number> {
  if (!c.goalId || !c.plan.length || count <= 0) return 0
  const busy = new Set(soon(c).flatMap((j) => (j.siteId ? [j.siteId] : [])))
  const rest: PlanStep[] = []
  const start: NewIntent[] = []
  let priced = 0
  for (const step of c.plan) {
    if (start.length >= count || busy.has(step.siteId)) {
      rest.push(step)
      continue
    }
    const checked = checkSearch(deps, c, board, step)
    if (!('direction' in checked)) continue
    // The money may be back when the searches under way cost less than was set aside. When it is not, `checkSearch` says so.
    if (needsMoney(checked.direction) && priced >= searchesLeft) {
      rest.push(step)
      continue
    }
    if (needsMoney(checked.direction)) priced++
    busy.add(step.siteId)
    start.push(intent(deps, c, checked.direction, 'lead', c.goalId, { why: step.why }))
  }
  const n = (await deps.store.addIntents(c.userId, start)).filter((a) => a.result === 'added').length
  if (rest.length !== c.plan.length) await savePlan(deps, c, rest)
  if (n) await deps.jobs.nudgeCaseWork(n)
  return n
}
const savePlan = (deps: Deps, c: CaseFile, steps: readonly PlanStep[]) => deps.store.planGoal(c.userId, c.goalId!, { scanId: c.scanId, steps })

/** May this site be searched for this name and place now? `also`: other searches planned there, which count toward what one site gets. */
function checkSearch(deps: Deps, c: CaseFile, b: Board, s: { siteId: string; nameId: string | null; cityId: string | null }, also: readonly PlanStep[] = []): { direction: Direction } | { no: string } {
  const { round } = c
  const site = getSite(s.siteId)
  if (!site || !round.siteIds.includes(site.id)) return { no: site && b.case.sites.some((x) => x.id === site.id) ? 'other_round' : 'unknown_site' }
  const facts = queryFacts(c)
  const name = facts.find((f) => f.id === s.nameId)
  const meant = c.facts.find((f) => f.id === s.nameId)
  if (meant && isKinsName(meant, c)) return { no: 'relative_as_person' }
  if (!name || (s.cityId !== null && facts.find((f) => f.id === s.cityId)?.kind !== 'city')) return { no: 'unknown_fact' }
  if (name.kind !== 'name') return { no: name.kind === 'relative' ? 'relative_as_person' : 'not_a_name' }
  const place = takesCity(site) ? s.cityId : null
  const key = directionKey.search(site.id, name.id, place)
  const mine = b.case.searches.filter((x) => x.siteId === site.id)
  const most = Math.min(searchesPerSite(deps, site), searchesThere(deps, site))
  const under = c.taken.filter((j) => j.kind === 'search_site' && j.siteId === site.id && j.status !== 'dropped')
  const others = new Set([...mine, ...under, ...also].map((x) => `${x.nameId}|${x.cityId}`).filter((x) => x !== `${name.id}|${place}`))
  const planned = b.open.find((d) => d.key === key)
  if (planned && !also.length && planned.reason === 'never_searched') return { direction: planned }
  // One search is all it gets: that is the one for the name and place they are likeliest under, not an old address.
  if (most === 1 && !mine.length && planned?.reason !== 'never_searched' && b.open.some((d) => d.kind === 'search_site' && d.siteId === site.id && d.reason === 'never_searched')) return { no: 'home_first' }
  const full = others.size >= most
  if (planned) return also.length && full ? { no: 'site_limit' } : { direction: planned }
  // Not what code would do next, and allowed when no rule stands against it.
  const last = mine.at(-1)?.end
  if (last === 'wants_first') return { no: 'wants_first' }
  if (isShut(last)) return { no: 'turned_away' }
  const same = mine.filter((x) => x.nameId === name.id && x.cityId === place).at(-1)
  if (same) return { no: same.end === 'answered' ? 'already_done' : 'resting' }
  if (c.taken.some((j) => j.key === key)) return { no: 'already_there' }
  if (full) return { no: 'site_limit' }
  if (!site.plainSearch && (round.plain || round.codeOnly.includes(site.id) || !b.open.some((d) => d.needsModel))) return { no: 'no_model' }
  if (!variantsFor(c, site, name.id, place, c.now).length) return { no: takesCity(site) && !place ? 'needs_city' : 'not_searchable' }
  const city = facts.find((f) => f.id === place)
  const found = name.standing === 'lead' || city?.standing === 'lead' || name.standing === 'proven' || city?.standing === 'proven'
  return { direction: { key, kind: 'search_site', reason: found ? 'found_fact' : name.role === 'legal' ? 'past_city' : 'other_name', siteId: site.id, nameId: name.id, cityId: place, listingId: null, visitsSite: true, needsModel: !site.plainSearch, rank: 4000 } }
}

/** One waking of the lead, and its cost in the ledger. */
async function askLead(deps: Deps, file: () => CaseFile, board: () => Board, room: number, reload: () => Promise<void>, maxCostUsd: number, halt: () => Promise<boolean>, searchesLeft: () => number = () => Infinity): Promise<LeadRun> {
  const model = readConfig(deps.env.raw).investigatorModel
  const { userId, ref } = file()
  const run = await runLead({ harness: deps.harness!, model, desk: desk(deps, file, board, room, reload, searchesLeft), maxCostUsd, maxJobs: room, halt })
  await deps.store.addSpend(userId, { kind: 'lead', model, usd: run.costUsd, ref, outcome: run.stop, steps: run.sent }).catch((err) => deps.log.error('spend not recorded', { err }))
  return run
}

/** A link the site mailed is opened at once: the person asked for it, it cannot wait, and there is nothing to choose. */
const openLinks = (deps: Deps, c: CaseFile, board: Board) => handOut(deps, c, board.removal.filter((d) => d.kind === 'confirm_link'), 'code', 2)

/** Waits or runs now, or will within the hour. One the lead put off for days is in nobody's way. */
const soon = (c: CaseFile) => c.taken.filter((j) => j.status === 'running' || (j.status === 'queued' && j.runAfter <= c.now + HOUR))

/**
 * No search is under way: what is left is to get listings taken down and to see that they stay down. Woken by the person's
 * yes, a site's mail, a step that ended and, through `caseTick`, a day that has come. With nothing due it costs one look at
 * the database.
 */
async function betweenRounds(deps: Deps, userId: string, scanId: string): Promise<void> {
  const { store, log } = deps
  if ((await investigatorFor(deps, userId)) !== 'on') {
    // Switched off for this person: today's flow takes the open removals over (runner.ts).
    const { stopped } = await store.stopIntents(userId, { why: 'switched_off' })
    if (stopped) await wakeAgentIfDue(deps, userId)
    return
  }
  let c = await loadCase(deps, userId, scanId, null)
  if (!c?.consent.search) return
  let board = boardOf(deps, c, KINDS, { allowModel: false })
  if (!board.removal.length && !board.open.length) return
  await learn(deps, userId)
  const reload = async () => {
    c = (await loadCase(deps, userId, scanId, null))!
    board = boardOf(deps, c, KINDS, { allowModel: false })
  }
  await reload()
  const room = LEAD_JOBS - soon(c).length
  if (room <= 0) return

  if (await openLinks(deps, c, board)) {
    await reload()
    if (!board.removal.length && !board.open.length) return
  }

  // The money and the wakings of one round, for a month of this.
  const cfg = deps.env.investigator
  const wakes = await store.leadRuns(userId, c.ref)
  const spent = await spentOn(deps, c)
  const failing = wakes.length >= LEAD_ERRORS && wakes.slice(-LEAD_ERRORS).every((w) => w.outcome === 'error' && w.at > c!.now - 6 * HOUR)
  let left = false
  if (deps.harness && c.removal.model && wakes.length < cfg.maxWakes && spent.lead < cfg.leadUsd && !failing) {
    const run = await askLead(deps, () => c!, () => board, room, reload, cfg.leadUsd - spent.lead, async () => (await store.getCustomer(userId))?.status === 'paused' || (await investigatorFor(deps, userId)) !== 'on')
    log.info('lead woken', { userId, between: true, sent: run.sent, dropped: run.dropped, refused: run.refused, finished: run.finished, stop: run.stop, costUsd: run.costUsd, ...(run.error ? { error: run.error.slice(0, 200) } : {}) })
    if (run.sent) await deps.jobs.nudgeCaseWork(run.sent)
    await reload()
    // It has seen what is open and leaves the rest: said once, not asked about again every half hour.
    if (run.finished) for (const d of board.removal.filter(mayDrop)) await store.dropDirection(userId, intent(deps, c, d, 'lead', null, { why: 'Nothing more is worth trying for now.' }))
    left = run.finished || run.sent > 0
  }
  const plan = left ? board.removal.filter((d) => MUST_DO.has(d.kind)) : [...board.removal, ...board.open].sort((a, b) => b.rank - a.rank)
  await handOut(deps, c, plan, 'code', Math.max(0, LEAD_JOBS - soon(c).length))
}

/** What the lead may leave undone without a gap: asking the person for their time, and a letter that goes out by itself later. */
const mayDrop = (d: Direction) => d.kind === 'hand_over_removal' || d.kind === 'hand_over_look' || d.kind === 'hand_over_search' || d.kind === 'send_letter'

/** The goal a job serves. A step that belongs to none stands by itself. */
async function goalOf(deps: Deps, c: CaseFile, d: Pick<Direction, 'kind' | 'listingId'>): Promise<string | null> {
  if (REMOVAL_KINDS.has(d.kind) && d.listingId) return deps.store.openGoal(c.userId, { kind: d.kind === 'recheck' ? 'prove_gone' : 'remove_listing', listingId: d.listingId })
  return c.searching && !REMOVAL_KINDS.has(d.kind) ? deps.store.openGoal(c.userId, { kind: 'find_listings' }) : null
}

/** Stores jobs from the list, in its order, one per site at most. Returns how many. */
async function handOut(deps: Deps, c: CaseFile, list: readonly Direction[], chosenBy: 'lead' | 'code', count: number, board?: Board, searchesLeft = Infinity): Promise<number> {
  const busy = new Set(soon(c).flatMap((j) => (j.siteId ? [j.siteId] : [])))
  let priced = 0
  const open = list.filter((d) => !needsMoney(d) || (!busy.has(d.siteId) && ++priced <= searchesLeft))
  const picks = nextDirections({ open }, { count, busySites: busy })
  if (!picks.length) return 0
  const queryOf = new Map(board?.web.map((w) => [w.direction.key, w.query]))
  const chosen: NewIntent[] = []
  for (const d of picks) chosen.push(intent(deps, c, d, chosenBy, await goalOf(deps, c, d), { ...(queryOf.has(d.key) ? { query: queryOf.get(d.key)! } : {}) }))
  const added = await deps.store.addIntents(c.userId, chosen)
  const n = added.filter((a) => a.result === 'added').length
  if (n) await deps.jobs.nudgeCaseWork(n)
  return n
}

const intent = (deps: Deps, c: CaseFile, direction: Direction, chosenBy: 'lead' | 'code', parentId: string | null, more: { why?: string; query?: WebQuery; runAfter?: number } = {}): NewIntent => ({
  direction, chosenBy, parentId, ...more,
  limits: REMOVAL_KINDS.has(direction.kind) ? { attempts: OUR_TRIES, seconds: 1800, deadlineAt: (more.runAfter ?? c.now) + REMOVAL_LATE_MS } : { attempts: OUR_TRIES, seconds: 900, deadlineAt: Math.max(c.now + HOUR, c.round.lastWakeAt + deps.env.investigator.roundHours * HOUR) },
})

// ───────────── what the lead may do ─────────────

const REFUSED: Record<string, string> = {
  round_over: 'No search is under way now, only the removals go on. The next round searches again.',
  unknown_site: 'That site is not in this round. Use a site id from the list.',
  unknown_fact: 'There is no such fact in this case, or it was rejected. Use the ids shown under Facts.',
  not_a_name: 'The name must be one of the name facts.',
  relative_as_person: 'A relative is not searched for. They can only narrow a search for the person: put them under all or any.',
  kind_not_shared: 'Phone numbers and email addresses are not given to a search engine. Use cities, relatives or the birth year.',
  relative_not_given: 'Only a listing shows that relative. A search engine is told only of relatives the person named themselves. Use another fact.',
  too_many_parts: 'Too many parts in one query. Use fewer facts, sites or words.',
  too_wide: 'The name is common: without a city, an age or a relative the query brings strangers. Add one.',
  lead_needs_anchor: 'That name is only shown by a listing. Add a fact the person gave or confirmed, so that it stays about them.',
  cannot_be_spelled: 'The name or a fact cannot be written that way: it has no such part. Use first_last.',
  too_long: 'The query is too long. Leave something out.',
  already_done: 'That was done in this round and gave its answer. Change something about it.',
  already_there: 'That is waiting or running already, or was dropped.',
  nothing_new: 'An earlier query had the same words, or was wider and brought nothing. This one would bring no more. Ask with a fact, a name or a site that was not in one yet, or leave the web.',
  busy: 'Another job is on that site or uses the search engines now. One at a time: try elsewhere, or wait.',
  wants_first: 'That site shows nothing before somebody accepts an agreement, gives an email address or a card, or makes an account, or it sends the search on. Nobody does that here. A web search with it under sites may show its listing.',
  turned_away: 'That site turned our browser away in this round. It is not asked again. A web search with it under sites may show its listing.',
  site_limit: 'That site had all the searches it gets in one round. Try another site.',
  home_first: 'That site gets one search in a round. That is the one for the legal name where the person lives now, and nothing else is asked there.',
  other_round: 'This round does not ask that site: it was asked not long ago, and its turn comes again by itself.',
  needs_city: 'That site only searches a name together with a city. Name a city fact.',
  resting: 'It could not be read a moment ago and rests for now.',
  no_model: 'Only a model can read that site, and there is no room for that now.',
  look_turned_away: 'The last look at that site ended in a human check or a refusal. Nobody goes back there for some weeks. A letter, or the person\'s own browser, is left.',
  not_searchable: 'That site cannot be searched with the details we have.',
  no_such_listing: 'There is no such listing, or the person answered about it already. Its page is read before the question, not after.',
  challenged_already: 'That listing was checked afresh in this round. Its verdict stands until something new is known.',
  page_unreachable: 'Its page could not be read, or the site turns us away. The person can be asked.',
  not_worth_asking: 'Its own page was not read yet. Use open_listing first: it may settle it, or show a name or a city to follow. Then ask.',
  asked_already: 'The person has that question already, or answered it.',
  question_limit: 'Enough questions are waiting for the person.',
  web_off: 'Web search is not available for this person.',
  web_used_up: 'The web searches of this round are used up.',
  engines_rest: 'Every engine asked for a human check, refused or was asked too often. They rest.',
  removal_off: 'Nothing may be done in their name now. See "Removal in the person\'s name".',
  not_theirs_yet: 'The person has not said that this listing is theirs. Ask them first.',
  removal_over: 'There is nothing left to do for that listing: it is gone, or with the person.',
  no_link: 'No confirmation email from that site waits to be opened.',
  look_first: 'Nobody knows whether the last form went out. Nothing is sent again before a recheck has looked.',
  sent_already: 'The form went out. Sites take days: look again later with recheck, or wait.',
  form_shut: "That site's form turned our browser away, or failed too often. Use a letter or hand it over.",
  form_first: 'Our own browser may still get through there. Try opt_out first.',
  same_request: 'One request to that owner covers this site as well, and it is under way.',
  too_soon: 'It was sent or looked at too short a time ago to have changed. Use wait.',
  nothing_sent: 'No opt-out went out for that listing, so there is nothing to look for.',
  no_letter: 'That company has a letter already, or no address for one, or no letters go out now.',
  handed_already: 'The person had a card for that lately. They are not asked for the same step twice.',
  went_out: 'The form went out and no look showed the listing still up. A card would ask the person to do again what is done. That a site does not let us look is no sign that it is still there.',
  look_ourselves: 'Our own looks come first. The person is asked only when the form went out, every planned look is over and the last one could not read the page.',
  not_closed: 'That site lets us in, or wants something first that nobody is asked for, or a listing there is known. Search it yourself, or ask the web for it.',
  engines_first: 'A search engine can still be asked about that site. The person comes after that.',
  enough_handed: 'The person has enough of these cards for now.',
  must_go_now: 'The person asked for this, and it was never tried. It is not put off.',
  no_money: 'The money for forms and links is used up for now. Letters, looks and cards still work.',
  must_be_done: 'That is not yours to drop: it has to be done, or the case would be left open without a reason.',
  no_such_direction: 'There is no such line. Use the ids shown there, like D2.',
}

function desk(deps: Deps, file: () => CaseFile, board: () => Board, room: number, reload: () => Promise<void>, searchesLeft: () => number = () => Infinity): LeadDesk {
  const { store } = deps
  const { round } = file()
  let ids: ShortIds = shortIds(file(), board())
  let sent = 0
  /** The ids stay those the lead was shown: they change only when it looks again. */
  const whyOf = (why: string) => keepWhy(why, ids, (key) => [...board().removal, ...board().open].find((d) => d.key === key)?.siteId ?? null)
  const refuse = async (action: LeadAction, why: string, siteId?: string) => {
    const { why: _, ...asked } = action.do === 'plan' ? { ...action, steps: action.steps.map(({ why: _w, ...s }) => s) } : action
    await store.refuseIntent(file().userId, { key: JSON.stringify(asked).slice(0, 500), chosenBy: 'lead', outcome: why, why: action.why, ...(siteId && getSite(siteId) ? { siteId } : {}), ...(action.do === 'drop' || action.do === 'wait' || action.do === 'finish' ? {} : { kind: action.do === 'challenge' ? 'open_listing' : action.do === 'plan' ? 'search_site' : action.do }) })
    return { ok: false, said: REFUSED[why] ?? `Not allowed: ${why.replace(/_/g, ' ')}.` }
  }
  const give = async (action: LeadAction, d: Direction, query?: WebQuery) => {
    const c = file()
    if (needsMoney(d) && searchesLeft() <= 0) return refuse(action, 'no_model', d.siteId)
    const waiting = soon(c).filter((j) => j.siteId === d.siteId).length
    if (d.visitsSite && waiting >= (d.siteId === WEB ? WEB_WAITING : 1)) return refuse(action, c.taken.some((j) => j.key === d.key) ? 'already_there' : 'busy', d.siteId)
    const [a] = await store.addIntents(c.userId, [intent(deps, c, d, 'lead', await goalOf(deps, c, d), { why: action.why, ...(query ? { query } : {}) })])
    if (a!.result === 'repeat') return refuse(action, 'already_there', d.siteId)
    if (a!.result !== 'added') return refuse(action, 'unknown_fact', d.siteId)
    sent++
    await reload()
    return { ok: true, said: `Handed out (${room - sent} more for now).` }
  }

  /** Puts searches into the plan, ahead of what is there, and starts as many as have a place. What a rule stands against is left out and said once. */
  const plan = async (action: Extract<LeadAction, { do: 'plan' | 'search_site' }>, groups: Extract<LeadAction, { do: 'plan' }>['steps'], instead: boolean): ReturnType<LeadDesk['act']> => {
    const c = file()
    if (!c.searching || !c.goalId) return refuse(action, 'round_over')
    const b = board()
    const rates = new Map(b.case.sites.map((s) => [s.id, s.answerRate]))
    const steps: PlanStep[] = []
    const left = new Map<string, string[]>()
    for (const g of groups) {
      for (const asked of byAnswers([...new Set(g.sites.map((s) => s.trim().toLowerCase()))], (s) => rates.get(s))) {
        const cityId = g.city ? (ids.factId(g.city) ?? '?') : null
        const checked = checkSearch(deps, c, b, { siteId: asked, nameId: ids.factId(g.name), cityId }, [...steps, ...(instead ? [] : c.plan)].filter((s) => s.siteId === asked))
        if ('no' in checked) left.set(checked.no, [...(left.get(checked.no) ?? []), asked])
        else if (c.taken.some((j) => j.key === checked.direction.key)) left.set('already_there', [...(left.get('already_there') ?? []), asked])
        else {
          const { siteId, nameId, cityId: place } = checked.direction
          const step: PlanStep = { siteId, nameId: nameId!, cityId: place, why: g.why }
          if (!steps.some((s) => planKey(s) === planKey(step))) steps.push(step)
        }
      }
    }
    // Named again although it is done or on its way: nothing is wrong with that, and nothing follows from it.
    const loud = [...left].filter(([why]) => why !== 'already_done' && why !== 'already_there')
    for (const [why, sites] of loud) if (steps.length) await refuse(action, why, sites[0])
    if (!steps.length && loud.length) {
      for (const [why, sites] of loud.slice(1)) await refuse(action, why, sites[0])
      return refuse(action, loud[0]![0], loud[0]![1][0])
    }
    const mine = new Set(steps.map(planKey))
    const old = instead ? [] : c.plan.filter((s) => !mine.has(planKey(s)))
    // Nothing usable in it: the plan stays as it is.
    if (!steps.length) return { ok: true, then: 'noted', said: 'All of that was done or is on its way.' }
    await savePlan(deps, c, [...steps, ...old])
    await reload()
    const running = soon(file()).filter((j) => j.kind === 'search_site').length
    const started = await workPlan(deps, file(), board(), Math.min(room - sent, PLAN_LIVE - running), searchesLeft())
    sent += started
    await reload()
    const out = loud.map(([why, sites]) => `Left out ${sites.slice(0, 8).join(', ')}${sites.length > 8 ? ` and ${sites.length - 8} more` : ''}: ${REFUSED[why] ?? why}`)
    return { ok: true, then: 'planned', started, said: [`Planned: ${count(steps.length, 'search', 'searches')}, ${started} of them now. Code starts the others as places get free.`, ...out].join(' ') }
  }

  /** Why a step toward a removal that is not on the list is not open, in the lead's words. Null: it may be done all the same. */
  const removalShut = (kind: Direction['kind'], id: string): string | null => {
    const c = file()
    const s = board().case.listings.find((l) => l.id === id)!
    if (s.removal === 'gone' || s.removal === 'person') return 'removal_over'
    if (c.taken.some((j) => j.kind === kind && j.listingId === id)) return 'already_there'
    const closed = board().frontier.closed.find((d) => d.kind === kind && d.listingId === id)?.why
    if (closed === 'same_request') return 'same_request'
    if (kind === 'recheck') {
      if (s.submittedAt === null && s.askedOtherwiseAt == null) return 'nothing_sent'
      if (closed === 'turned_away' || (s.awayUntil ?? 0) > c.now) return 'look_turned_away'
      if (pagesShut(c, { id: s.siteId })) return 'too_soon'
      return c.now - Math.max(s.submittedAt ?? 0, s.askedOtherwiseAt ?? 0, s.recheckedAt ?? 0) < 24 * HOUR ? 'too_soon' : null
    }
    if (c.removal.state !== 'on') return 'removal_off'
    if (kind === 'confirm_link') return !s.confirmLink ? 'no_link' : !c.removal.model ? 'no_money' : 'resting'
    if (kind === 'opt_out') return !c.removal.model ? 'no_money' : s.removalTurnedAway || closed === 'retries_used' ? 'form_shut' : s.removal === 'unclear' ? 'look_first' : s.removal === 'sent' ? 'sent_already' : 'resting'
    if (kind === 'send_letter') return c.letters.get(c.listings.find((l) => l.id === id)!.siteId) === 'available' ? null : 'no_letter'
    if (kind === 'hand_over_look') return s.ownLook ? 'handed_already' : 'look_ourselves'
    if (closed === 'handed_over' || s.handedOver) return 'handed_already'
    if (s.removal === 'sent' && s.lastRecheck !== 'still_there') return 'went_out'
    // Before our own browser has met any trouble there, the person's time is not asked for.
    return s.removalFailures > 0 || s.removalTurnedAway || (s.awayUntil ?? 0) > c.now || (s.removal === 'unclear' && s.rechecks > 0) ? null : 'form_first'
  }

  async function act(action: LeadAction): ReturnType<LeadDesk['act']> {
    const c = file()
    const b = board()
    switch (action.do) {
      case 'opt_out':
      case 'confirm_link':
      case 'recheck':
      case 'send_letter':
      case 'hand_over_look':
      case 'hand_over_removal': {
        const listing = c.listings.find((l) => l.id === ids.listingId(action.listing))
        if (!listing || listing.status === 'rejected') return refuse(action, 'no_such_listing')
        if (!listing.approved) return refuse(action, 'not_theirs_yet', listing.siteId)
        const planned = b.removal.find((d) => d.kind === action.do && d.listingId === listing.id)
        if (planned) return give(action, planned)
        const shut = removalShut(action.do, listing.id)
        if (shut) return refuse(action, shut, listing.siteId)
        const s = b.case.listings.find((l) => l.id === listing.id)!
        const key = directionKey.listing(action.do, listing.id, action.do === 'recheck' ? `${s.submittedAt ?? 0}.${s.rechecks}` : 0)
        if (resting(c, key)) return refuse(action, 'resting', listing.siteId)
        return give(action, { key, kind: action.do, reason: action.do === 'recheck' ? 'recheck_due' : s.removalFailures ? 'removal_keeps_failing' : 'person_confirmed', siteId: listing.siteId, nameId: null, cityId: null, listingId: listing.id, visitsSite: action.do === 'recheck', needsModel: false, rank: 5000 })
      }
      case 'hand_over_search': {
        const site = getSite(action.site.trim().toLowerCase())
        const planned = site && b.frontier.open.find((d) => d.kind === 'hand_over_search' && d.siteId === site.id)
        if (!site) return refuse(action, 'unknown_site')
        if (c.removal.state !== 'on') return refuse(action, 'removal_off', site.id)
        const handed = c.history.filter((j) => j.kind === 'hand_over_search' && j.status === 'done')
        if (handed.some((j) => j.siteId === site.id)) return refuse(action, 'handed_already', site.id)
        if (!planned) return refuse(action, c.taken.some((j) => j.kind === 'hand_over_search' && j.siteId === site.id) ? 'already_there' : 'not_closed', site.id)
        const waiting = handed.filter((j) => j.evidence && c.openTasks.has(j.evidence.id)).length + c.taken.filter((j) => j.kind === 'hand_over_search' && j.status !== 'dropped').length
        if (waiting >= SEARCHES_HANDED.open || handed.length >= SEARCHES_HANDED.all) return refuse(action, 'enough_handed', site.id)
        if (enginesFirst(deps, c) && !c.jobs.some((j) => j.query && j.finishedAt !== null && (j.query.sites.includes(site.id) || !j.query.sites.length))) return refuse(action, 'engines_first', site.id)
        return give(action, planned)
      }
      case 'wait': {
        const key = ids.directionKey(action.direction)
        const listing = c.listings.find((l) => l.id === ids.listingId(action.direction))
        const d = b.removal.find((x) => x.key === key) ?? (listing && b.removal.find((x) => x.listingId === listing.id))
        // Nothing to put off: that is what it wanted, and no rule stands against it.
        if (!d && listing) return { ok: true, then: 'noted', said: 'No step is open for that listing, so there is nothing to put off. Code looks at it on its day, and you are woken when the person answers or something ends.' }
        if (!d && key) return { ok: true, then: 'noted', said: 'Left as it is. Only a step of a removal is put off to a day. Searches and questions are simply left for now.' }
        if (!d) return refuse(action, 'no_such_direction')
        const s = b.case.listings.find((l) => l.id === d.listingId)
        if (MUST_DO.has(d.kind) && (d.kind === 'confirm_link' || !s?.removalFailures)) return refuse(action, 'must_go_now', d.siteId)
        const [a] = await store.addIntents(c.userId, [intent(deps, c, d, 'lead', await goalOf(deps, c, d), { why: action.why, runAfter: c.now + action.days * 24 * HOUR })])
        if (a!.result !== 'added') return refuse(action, 'already_there', d.siteId)
        await reload()
        return { ok: true, said: `Noted. It is done in ${count(action.days, 'day')}.` }
      }
      case 'search_site': {
        if (!c.searching) return refuse(action, 'round_over')
        const site = getSite(action.site.trim().toLowerCase())
        const nameId = ids.factId(action.name)
        const cityId = action.city ? ids.factId(action.city) : null
        const checked = checkSearch(deps, c, b, { siteId: site?.id ?? action.site, nameId, cityId: action.city ? (cityId ?? '?') : null })
        if ('no' in checked) return refuse(action, checked.no, site?.id)
        // No place, or a job is there already: it has its turn when there is one.
        const { direction: d } = checked
        if (c.goalId && (sent >= room || soon(c).some((j) => j.siteId === d.siteId)) && !c.taken.some((j) => j.key === d.key)) return plan(action, [{ sites: [d.siteId], name: action.name, city: action.city, why: action.why }], false)
        return give(action, d)
      }
      case 'plan':
        return plan(action, action.steps, action.instead)
      case 'web_search': {
        if (!c.searching) return refuse(action, 'round_over')
        if (c.web.standing !== 'on') return refuse(action, 'web_off')
        if (c.web.used + c.taken.filter((j) => j.kind === 'web_search' && j.status !== 'dropped').length >= deps.env.investigator.web.perRound) return refuse(action, 'web_used_up')
        if (!c.web.engines.some((e) => e.ready)) return refuse(action, 'engines_rest')
        const real = (xs: readonly string[]) => xs.map((x) => ids.factId(x) ?? x)
        const q: WebQuery = { ...action.query, name: ids.factId(action.query.name) ?? action.query.name, all: real(action.query.all), any: real(action.query.any), sites: action.query.sites.map((s) => s.trim().toLowerCase()), notSites: action.query.notSites.map((s) => s.trim().toLowerCase()) }
        const meant = c.facts.find((f) => f.id === q.name)
        if (meant && isKinsName(meant, c)) return refuse(action, 'relative_as_person')
        const ok = composeWebQuery(q, queryFacts(c), queryable(), { commonName: nameIsCommon(c.legalName), now: c.now })
        if (!ok.ok) return refuse(action, ok.why)
        const key = webQueryKey(q)
        if (c.jobs.some((j) => j.query && webQueryKey(j.query) === key && j.finishedAt !== null && j.status !== 'stopped' && !['our_side', 'our_error', 'spaced_out', 'called_off'].includes(j.outcome ?? ''))) return refuse(action, 'already_done')
        if (c.taken.some((j) => j.key === key)) return refuse(action, 'already_there')
        if (webAddsNothing(q, askedOnWeb(c), nameTextOf(c))) return refuse(action, 'nothing_new')
        return give(action, webDirection(q), q)
      }
      case 'open_listing':
      case 'challenge': {
        const listing = c.listings.find((l) => l.id === ids.listingId(action.listing))
        const state = b.case.listings.find((l) => l.id === listing?.id)
        const site = listing && getSite(listing.siteId)
        if (!listing || !state || !site || listing.status !== 'found' || listing.approved || listing.ruledOut) return refuse(action, 'no_such_listing')
        const last = b.case.searches.filter((s) => s.siteId === site.id).at(-1)?.end
        if (isShut(last) || state.openFailures) return refuse(action, 'page_unreachable', site.id)
        const key = directionKey.listing('open_listing', listing.id, action.do === 'challenge' ? 'challenge' : state.openFailures)
        const planned = action.do === 'open_listing' ? b.open.find((d) => d.kind === 'open_listing' && d.listingId === listing.id) : undefined
        if (planned) return give(action, planned)
        if (c.jobs.some((j) => j.key === key && j.finishedAt !== null)) return refuse(action, action.do === 'challenge' ? 'challenged_already' : 'already_done', site.id)
        if (action.do === 'open_listing' && state.pageRead) return refuse(action, 'already_done', site.id)
        return give(action, { key, kind: 'open_listing', reason: action.do === 'challenge' ? 'challenged' : 'page_may_show_more', siteId: site.id, nameId: null, cityId: null, listingId: listing.id, visitsSite: true, needsModel: false, rank: 5000 })
      }
      case 'ask_person': {
        const listing = c.listings.find((l) => l.id === ids.listingId(action.listing))
        const state = b.case.listings.find((l) => l.id === listing?.id)
        if (!listing || !state || listing.status !== 'found' || listing.ruledOut) return refuse(action, 'no_such_listing')
        if (state.question !== 'none') return refuse(action, 'asked_already', listing.siteId)
        const planned = b.open.find((d) => d.kind === 'ask_person' && d.listingId === listing.id)
        if (planned) return give(action, planned)
        const shut = b.frontier.closed.find((d) => d.kind === 'ask_person' && d.listingId === listing.id)
        return refuse(action, shut?.why === 'question_limit' ? 'question_limit' : b.open.some((d) => d.kind === 'open_listing' && d.listingId === listing.id) ? 'not_worth_asking' : 'asked_already', listing.siteId)
      }
      case 'drop': {
        const key = ids.directionKey(action.direction)
        const web = b.web.find((w) => w.direction.key === key)
        const d = b.open.find((x) => x.key === key) ?? b.removal.find((x) => x.key === key) ?? web?.direction
        if (!d) return refuse(action, 'no_such_direction')
        // Dropped with nothing left to show why, a site or a sure match would be missing from the report without a word.
        if (d.reason === 'never_searched' || d.kind === 'ask_person' || (REMOVAL_KINDS.has(d.kind) && !mayDrop(d))) return refuse(action, 'must_be_done', d.siteId)
        await store.dropDirection(c.userId, intent(deps, c, d, 'lead', await goalOf(deps, c, d), { why: action.why, ...(web ? { query: web.query } : {}) }))
        await reload()
        return { ok: true, said: 'Dropped. It is not offered again in this round.' }
      }
      case 'finish': {
        const n = (f: (d: Direction) => boolean) => b.open.filter(f).length
        const planned = new Set(c.plan.map(planKey))
        const [never, unopened] = [n((d) => d.kind === 'search_site' && d.reason === 'never_searched' && !planned.has(d.key)), n((d) => d.kind === 'open_listing')]
        const running = soon(c).length
        const removals = b.removal.filter((d) => !mayDrop(d)).length
        if (!never && !unopened && !removals && planned.size) return { ok: true, then: 'rest', said: `${count(planned.size, 'planned search is', 'planned searches are')} still to come. You are woken when there is something to decide.` }
        if (!never && !unopened && !running && !removals) return { ok: true, said: c.searching ? 'Agreed. The round ends once the person has their questions.' : 'Agreed.' }
        // Only its own jobs are on their way: it was a step too early, and there is nothing else to do.
        if (!never && !unopened && !removals) return { ok: true, then: 'rest', said: `${count(running, 'job')} still run${running === 1 ? 's' : ''}. You are woken with what they bring.` }
        const left = [never && `${never} site${never === 1 ? ' was' : 's were'} never searched`, unopened && `${unopened} unclear listing${unopened === 1 ? ' was' : 's were'} never opened`, removals && `${removals} step${removals === 1 ? '' : 's'} of a removal ${removals === 1 ? 'is' : 'are'} due`, running && `${running} job${running === 1 ? ' is' : 's are'} still running`].filter(Boolean)
        await refuse(action, 'not_finished')
        return { ok: false, said: `Not yet: ${left.join(', ')}.` }
      }
    }
  }
  const playbook = leadPlaybook(deps, file, (short) => ids.listingId(short) ?? undefined)
  return {
    ...(playbook ? { playbook } : {}),
    plans: file().goalId !== null,
    async view() {
      ids = shortIds(file(), board(), ids)
      return toView(deps, file(), board(), ids, { jobs: file().searching ? Math.max(0, deps.env.investigator.maxJobs - round.byLead - round.byCode - sent) : room - sent, ...(file().goalId ? { places: room - sent } : {}) })
    },
    async act(action) {
      return act(action.do === 'plan' ? { ...action, why: whyOf(action.why), steps: action.steps.map((s) => ({ ...s, why: whyOf(s.why) })) } : { ...action, why: whyOf(action.why) })
    },
  }
}

// ───────────── the end of a round ─────────────

async function endRound(deps: Deps, c: CaseFile, why: NonNullable<RoundState['ended']>): Promise<void> {
  const { store } = deps
  const { userId, scanId, round } = c
  const goal = await store.openGoal(userId, { kind: 'find_listings' })
  const over = why === 'stopped' || why === 'renamed'
  // The search is done only with something to show for it. A row can be gone since: "not me" deletes the looks at that listing.
  let proven = false
  for (const e of over ? [] : c.jobs.flatMap((j) => (j.evidence ? [j.evidence] : []))) {
    proven = await store.closeGoal(userId, goal, { status: 'done', outcome: why, evidence: e }).catch(() => false)
    if (proven) break
  }
  if (!proven) await store.closeGoal(userId, goal, { status: 'dropped', outcome: why })

  // Sites nobody could ask: said as such, never as "not found".
  const results = new Map((await store.latestSiteResults(userId)).filter((r) => r.scanId === scanId).map((r) => [r.siteId, r]))
  if (!over) {
    const legal = c.facts.find((f) => f.role === 'legal')
    const home = c.facts.find((f) => f.role === 'current')
    const lastRound = await store.getScan(userId, scanId)
    for (const id of round.siteIds) {
      const site = getSite(id)
      // A follow-up leaves the answers of the round before as they are.
      if (!site || results.has(id) || lastRound?.trigger === 'retry') continue
      const can = !!legal && variantsFor(c, site, legal.id, takesCity(site) ? (home?.id ?? null) : null, c.now).length > 0
      await store.addSiteResult(userId, scanId, id, { outcome: can ? POSTPONED : NOT_SEARCHABLE, candidates: 0, notes: can ? 'Not searched this time.' : 'This site cannot be searched with the details in your profile.', finalUrl: null, screenshot: null })
    }
  }
  if (!over) await noteSkipped(deps, c)
  // Strangers on result pages, and people set aside in the round, are not kept beyond it.
  await store.forgetWebPages(userId, scanId)
  await store.forgetDetails(userId, round.since)

  const listings = await store.listListings(userId)
  const started = (await store.getScan(userId, scanId))?.startedAt ?? round.since
  const of = (f: (outcome: string, ours: boolean) => boolean) => [...results.values()].filter((r) => f(r.outcome, isOurs(r.reason))).length
  const seen = listings.filter((l) => l.lastScanId === scanId && l.status !== 'rejected' && !l.ruledOut)
  const counts: ScanCounts = {
    found: seen.filter((l) => l.verdict === 'match' || l.approved).length,
    possible: seen.filter((l) => l.verdict !== 'match' && !l.approved).length,
    reappeared: listings.filter((l) => (l.returnedAt ?? 0) >= started).length,
    stillListed: await store.countEvents(userId, 'ps_still_listed', started),
    removed: listings.filter((l) => (l.removedAt ?? 0) >= started).length,
    errors: of((o) => !ANSWERED.has(o)),
    settled: c.jobs.filter((j) => j.kind === 'open_listing' && ['settled_yes', 'settled_no'].includes(j.outcome ?? '')).length,
    answered: of((o) => ANSWERED.has(o)),
    humanCheck: of((o) => o === 'captcha_failed'),
    wantsFirst: [...results.values()].filter((r) => wantsFirst(r)).length,
    turnedAway: [...results.values()].filter((r) => r.outcome === 'blocked' && !wantsFirst(r)).length,
    couldNotRead: of((o, ours) => o === 'failed' && !ours),
    notSearched: of((o, ours) => o === 'failed' && ours),
  }
  const spent = await spentOn(deps, c)
  round.ended = why
  await store.updateScan(userId, scanId, { status: over ? 'failed' : 'done', finishedAt: Date.now(), sitesSearched: results.size, costUsd: spent.lead, round })
  deps.log.info('round ended', { userId, scanId, why, wakes: round.wakes, byLead: round.byLead, byCode: round.byCode, ...(round.leadOff ? { leadOff: round.leadOff } : {}), costUsd: spent.all })
  if (over) return
  const mode = await store.peopleSearchMode(userId)
  await tellScanDone(deps, userId, scanId, results.size, counts, mode)
  await wakeAgentIfDue(deps, userId, mode)
  // What the round leaves for removal and for the person's own browser.
  await deps.jobs.enqueueLead(userId)
}

// ───────────── the workers ─────────────

/** Claims jobs and does them until there are none that may run now. Every ended job wakes its person's lead. */
export async function workCase(deps: Deps): Promise<void> {
  const worker = `${process.pid}`
  for (;;) {
    const job = await deps.store.claimIntent({ worker, leaseMs: LEASE_MS, kinds: [...KINDS] as Direction['kind'][], perPerson: PER_PERSON })
    if (!job) return
    await runJob(deps, job)
    await deps.jobs.enqueueLead(job.userId)
    // A second job of the same person, or one that waited for this site, may run now.
    await deps.jobs.nudgeCaseWork()
  }
}

async function runJob(deps: Deps, job: ClaimedIntent): Promise<void> {
  const { store, log } = deps
  let lost = false
  const beat = setInterval(() => void store.renewIntent(job.id, job.token, LEASE_MS).then((r) => (lost ||= r.state === 'lost'), () => {}), LEASE_MS / 3)
  const finish = (r: IntentResult) => (lost ? Promise.resolve(false) : store.finishIntent(job.id, job.token, r))
  try {
    if ((await investigatorFor(deps, job.userId)) !== 'on') {
      await finish({ status: 'failed', outcome: 'switched_off' })
      return
    }
    const scan = (await store.latestScan(job.userId)) ?? null
    const round = scan?.round && scan.status === 'running' ? scan.round : null
    // Searching belongs to a round. Everything about a listing that is known goes on without one.
    const c = scan && (round || job.listingId || job.kind === 'hand_over_search') ? await loadCase(deps, job.userId, scan.id, round) : null
    if (!c) {
      await finish({ status: 'failed', outcome: 'round_ended' })
      return
    }
    const r = await WORKERS[job.kind]!(deps, job, c)
    const kept = await finish(r)
    log.info('case job done', { userId: job.userId, kind: job.kind, siteId: job.siteId, status: r.status, outcome: r.outcome, kept })
  } catch (err) {
    if (err instanceof ProfileGoneError) return
    // Called off while it waited for its site: nothing was opened.
    if (err instanceof NotReadyError) {
      await finish(calledOff())
      return
    }
    log.error('case job failed', { userId: job.userId, kind: job.kind, siteId: job.siteId, err })
    await finish({ status: 'retry', outcome: 'our_error', retryAt: Date.now() + OUR_WAIT_MS }).catch((e) => log.error('case job not ended', { err: e }))
  } finally {
    clearInterval(beat)
  }
}

/** Asked right before a site or an engine is visited: is this job still wanted? */
export const stillWanted = async (deps: Deps, job: ClaimedIntent) => (await deps.store.renewIntent(job.id, job.token, LEASE_MS)).state === 'ok'
/** Our own side failed: said in the log, without the text of an answer, which can hold what was asked. */
export const noAnswer = (deps: Pick<Deps, 'log'>, job: Pick<ClaimedIntent, 'kind' | 'siteId'>) => (err: unknown): null => {
  if (err instanceof NotReadyError) throw err
  deps.log.warn('the browser service did not do a job', { kind: job.kind, siteId: job.siteId, why: (err instanceof Error ? err.message : 'unknown').split(':')[0]!.slice(0, 80) })
  return null
}
/** The person paused: it waits. Called off for good, it ends there (cases.ts). */
export const calledOff = (): IntentResult => ({ status: 'put_back', outcome: 'called_off', retryAt: Date.now() + 5 * MINUTE })

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Search one site with one name and place, keep what may be theirs, and set the others aside until the round ends. */
async function searchSite(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const { store } = deps
  const { userId, scanId, round } = c
  const site = getSite(job.siteId!)!
  if (job.nameId && c.facts.find((f) => f.id === job.nameId)?.standing === 'lead') {
    // A name only a listing showed counts like any other name an account has searched (identity.ts).
    const may = await allowOtherNames(deps, userId, [c.facts.find((f) => f.id === job.nameId)!.text!])
    if (!may.ok) return { status: 'failed', outcome: 'name_not_allowed' }
  }
  // Known since to be a relative's, or shown by a listing that is not theirs after all.
  if (!queryFacts(c).some((f) => f.id === job.nameId)) return { status: 'failed', outcome: 'fact_withdrawn' }
  const variants = variantsFor(c, site, job.nameId!, job.cityId, c.now)
  if (!variants.length) return { status: 'failed', outcome: 'not_searchable' }
  if (!(await stillWanted(deps, job))) return calledOff()
  const again = round.again.includes(site.id)
  const first = !c.jobs.some((j) => j.kind === 'search_site' && j.siteId === site.id && j.id !== job.id && j.finishedAt !== null)
  const codeOnly = round.plain || round.codeOnly.includes(site.id) || (!first && !!site.plainSearch)
  const room = roomFor(deps, job, c)
  if (!codeOnly && !site.plainSearch) {
    const money = await room()
    if (money === 'busy') return { status: 'put_back', outcome: 'budget', retryAt: Date.now() + 45_000 }
    if (money === 'none') return { status: 'failed', outcome: 'budget', detail: { said: 'the money of this round does not reach for another search by a model' } satisfies JobDetail }
  }
  let attemptId: string | undefined
  let deciding: { outcome: SearchOutcome; reason?: string; why?: string } | null = null
  /** How the newest visit closed the site, if it did. */
  let shutNow: ShutBy | null = null
  let spent = 0
  // The page for the whole country is the same for every city, and is read once in a round. Only what a finished search for another city read
  // counts: one that was cut off, this job's own too, has kept nobody of whom it saw.
  const readBefore = c.jobs.some((j) => j.kind === 'search_site' && j.siteId === site.id && j.nameId === job.nameId && j.cityId !== job.cityId && j.status === 'done')
  const before = new Map(readBefore ? (await store.latestAttempts(userId)).filter((a) => a.siteId === site.id && a.scanId === scanId && ANSWERED.has(a.outcome)).map((a) => [a.label, a]) : [])
  let reused: { outcome: SearchOutcome; id: string } | null = null
  const ended = new Map<string, string>()
  const found = new Map<string, SearchCandidate>()
  const by = new Map<SearchCandidate, FoundAs>()
  let closed: SearchResult['listingsClosed']
  for (const [i, v] of variants.entries()) {
    // The site closed on the search before this one: it would close on this one too.
    if (shutNow || (deciding && !ANSWERED.has(deciding.outcome))) break
    // Nobody of that name in the whole country, by the site's own word. A list says less, however short: it is what could be read.
    if (v.narrower && ended.get(v.narrower) === 'none') continue
    const same = v.narrower ? undefined : before.get(v.label)
    if (same) {
      ended.set(v.label, same.outcome)
      reused ??= { outcome: SearchOutcome.parse(same.outcome), id: same.id }
      continue
    }
    const plain = codeOnly || i > 0
    if (i > 0 && !site.plainSearch) break
    const { res, attemptId: id } = await searchWithRetry(deps, site, { url: v.url, domains: site.domains, inputs: v.inputs, maxCandidates: MAX_LISTINGS, maxScreenshots: closed || pagesShut(c, site) ? 0 : 3, timeoutSeconds: plain ? 120 : 240, ...(plain ? { useAi: false } : {}) }, { userId, scanId, again, label: v.label, ref: c.ref, room, ready: () => stillWanted(deps, job) }, i === 0 ? 2 : 1)
    spent += res.costUsd ?? 0
    closed ??= res.listingsClosed
    shutNow = shutBy(res)
    ended.set(v.label, res.outcome)
    for (const x of res.candidates) if (!found.has(normalizeListingUrl(x.listingUrl))) (found.set(normalizeListingUrl(x.listingUrl), x), by.set(x, { name: v.inputs.fullName, place: placeOf(v) }))
    if (!deciding || (res.outcome === 'found' && deciding.outcome === 'none')) {
      deciding = { outcome: res.outcome, ...(res.reason ? { reason: res.reason } : {}), ...(res.why ? { why: res.why } : {}) }
      attemptId = id
    }
  }
  // What this job read itself decides. When there was nothing left to read, the page from before does.
  const made = deciding !== null
  if (!deciding) {
    deciding = { outcome: reused!.outcome }
    attemptId = reused!.id
  }
  const { outcome, reason, why } = deciding
  const evidence = attemptId ? { evidence: { kind: 'attempt' as const, id: attemptId } } : {}
  if (isOurs(reason) && job.attempts < OUR_TRIES) return { status: 'retry', outcome: 'our_side', retryAt: Date.now() + OUR_WAIT_MS, costUsd: spent }

  // Judged now, with all that is known now: nobody waits for the other sites.
  const people = [...found.values()]
  const judge = judgeFor(deps, c, people)
  const others: SetAside[] = []
  const kept: string[] = []
  const tally = { match: 0, possible: 0 }
  for (const x of people) {
    const p = await place(deps, c, judge, site, x, { foundAs: by.get(x)!, ...(attemptId ? { attemptId } : {}) })
    if (!p) others.push(setAside(site, x))
    else {
      kept.push(`{L:${p.listing.id}}`)
      if (closed && p.listing.status === 'found') await pageClosed(deps, c, site, p.listing, closed)
      tally[p.judgement.verdict as 'match' | 'possible']++
    }
  }
  // A code-only read that failed is no search of a site whose last answer still stands (people-search.ts `noSearch`).
  if (!((round.plain || round.codeOnly.includes(site.id)) && again && outcome === 'failed')) await siteResult(deps, c, site, spent)
  // The recheck of an opt-out is a job of its own. A page that did not let us look today is not tried once more for this.
  // Neither is a site opened again that closed on the last page, nor one this job did not open at all.
  const shown = [...found.keys(), ...(reused ? c.listings.filter((l) => l.siteId === site.id && l.lastScanId === scanId).map((l) => normalizeListingUrl(l.listingUrl)) : [])]
  if (made && !shutNow && ANSWERED.has(outcome) && !pagesShut(c, site)) await checkGone(deps, { userId, scanId, names: [c.legalName, ...(c.hints.otherNames ?? [])], site, listed: new Set(shown), inputs: variants[0]!.inputs })
  if (!ANSWERED.has(outcome)) {
    const shut = shutBy({ outcome, why })
    const word = shut ?? (isOurs(reason) ? 'our_side' : 'unreadable')
    return { status: 'failed', outcome: word, ...evidence, costUsd: spent, detail: { said: shut ? `the site ${SHUT_WORDS[shut]}; it is closed for this round` : word === 'our_side' ? 'our own browser was down' : 'the page could not be read' } satisfies JobDetail }
  }
  const said = !made ? 'its page for the whole country was read in this round, and there is no other to read for that city' : people.length ? `${count(people.length, 'person', 'people')} shown: ${tally.match} sure, ${tally.possible} possible${kept.length ? ` (${kept.slice(0, 8).join(', ')})` : ''}, ${others.length} not fitting` : 'the site says it has nobody of that name there'
  const closing = shutNow ? `. Then the site ${SHUT_WORDS[shutNow]}; it is closed for this round` : ''
  if (!attemptId) return { status: 'failed', outcome: 'not_recorded', costUsd: spent }
  return { status: 'done', outcome, ...evidence, costUsd: spent, detail: { said: said + closing, kept: kept.length, others: others.slice(0, MAX_LISTINGS), ...(shutNow ? { shut: shutNow } : {}) } satisfies JobDetail }
}

/** The place a search asked for, as a listing keeps it (`FoundAs`). */
export const placeOf = (v: { inputs: { city?: string | undefined; state?: string | undefined } }): string | null => (v.inputs.city ? [v.inputs.city, v.inputs.state].filter(Boolean).join(', ') : null)

/** The site showed the listing in its search and then did not let us open its page: written down like a look that failed, so nobody goes back today. */
async function pageClosed(deps: Deps, c: CaseFile, site: PeopleSearchSite, listing: ListingRecord, outcome: 'captcha_failed' | 'blocked'): Promise<void> {
  if (c.pageLooks.some((x) => x.listingId === listing.id && x.outcome === outcome && x.at > c.round.since)) return
  await deps.store.addSearchAttempt(c.userId, { scanId: c.scanId, siteId: site.id, listingId: listing.id, label: listing.name, outcome, notes: '', screenshot: null, proof: { startUrl: listing.listingUrl, finalUrl: null, pageTitle: null, searchedName: listing.name, searchedPlace: null, startedAt: Date.now(), finishedAt: Date.now(), answer: null, browser: null } })
}

/**
 * What this round's searches of one site came to together: the first that found people decides, else the first that got an answer.
 * `queries` holds every one with how it ended, those of the round this one goes on from too: one empty answer does not speak for a
 * search that was refused.
 */
export async function siteResult(deps: Deps, c: CaseFile, site: PeopleSearchSite, costUsd: number): Promise<void> {
  const { store } = deps
  const mine = (await store.latestAttempts(c.userId)).filter((a) => a.siteId === site.id && a.scanId === c.scanId)
  const decides = mine.find((a) => a.outcome === 'found') ?? mine.find((a) => a.outcome === 'none') ?? mine.at(-1)
  if (!decides) return
  const before = (await store.latestSiteResults(c.userId)).find((r) => r.siteId === site.id && r.at >= c.round.since)
  const queries = [...new Map([...(before?.queries ?? []), ...mine.map((a) => ({ label: a.label, outcome: a.outcome as string }))].map((q): [string, SiteQuery] => [q.label, q])).values()]
  const listed = (await store.listListings(c.userId)).filter((l) => l.siteId === site.id && l.lastScanId === c.scanId && l.status !== 'rejected' && l.status !== 'removed').length
  await store.addSiteResult(c.userId, c.scanId, site.id, { outcome: decides.outcome, candidates: listed, notes: decides.notes, finalUrl: decides.finalUrl, screenshot: null, attemptId: decides.id, queries, costUsd, ...(decides.reason ? { reason: decides.reason } : {}) })
  await store.updateScan(c.userId, c.scanId, { sitesSearched: new Set((await store.latestSiteResults(c.userId)).filter((r) => r.scanId === c.scanId).map((r) => r.siteId)).size })
}

/**
 * The searches a planned one stands for, by label: the first, and the page for the city after it, unless the first said that the site has
 * nobody of that name at all.
 */
const plannedLabels = (variants: ReturnType<typeof variantsFor>, made: readonly SiteQuery[]): string[] => {
  const [first] = variants
  if (!first) return []
  const none = made.some((q) => q.label === first.label && q.outcome === 'none')
  return [first.label, ...(none ? [] : variants.filter((v) => v.narrower === first.label).map((v) => v.label))]
}

/** Searches the round planned for a site that answered, and did not make: put with its result, so that it does not speak for them. */
async function noteSkipped(deps: Deps, c: CaseFile): Promise<void> {
  const board = boardOf(deps, c, KINDS, { allowModel: false })
  for (const r of await deps.store.latestSiteResults(c.userId)) {
    const site = getSite(r.siteId)
    if (!site || r.scanId !== c.scanId || !c.round.siteIds.includes(site.id) || !ANSWERED.has(r.outcome)) continue
    // As many as the round may make on one site (`boardOf`): what lies beyond that was never planned.
    const most = c.round.plain || site.plainSearch ? searchesPerSite(deps) : searchesPerSite(deps, site)
    const planned = plannedSearches(board.case, takesCity(site)).slice(0, most).flatMap((p) => plannedLabels(variantsFor(c, site, p.nameId, p.cityId, c.now), r.queries))
    const missing = [...new Set(planned)].filter((label) => !r.queries.some((q) => q.label === label))
    if (missing.length) await deps.store.setSiteQueries(c.userId, r.id, [...r.queries, ...missing.map((label) => ({ label, outcome: 'skipped' }))])
  }
}

/** Open one listing's own page, save it, have it checked by somebody who has not seen our opinion, and judge again. */
async function openListing(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const { store } = deps
  const { userId, scanId } = c
  const listing = c.listings.find((l) => l.id === job.listingId)
  const site = getSite(job.siteId!)!
  if (!listing || listing.status !== 'found' || listing.approved) return { status: 'failed', outcome: 'answered_meanwhile' }
  if (!deps.browser.page) return { status: 'failed', outcome: 'our_side' }
  if (!(await stillWanted(deps, job))) return calledOff()
  const startedAt = Date.now()
  const page = await deps.browser.page({ url: listing.listingUrl, domains: site.domains }, { ready: () => stillWanted(deps, job) }).catch(noAnswer(deps, job))
  if (!page || page.reason) return job.attempts < OUR_TRIES ? { status: 'retry', outcome: 'our_side', retryAt: Date.now() + OUR_WAIT_MS } : { status: 'failed', outcome: 'our_side' }
  const names = [listing.name, c.legalName, ...(c.hints.otherNames ?? [])].filter(Boolean)
  const proof = { startUrl: listing.listingUrl, finalUrl: page.proof?.finalUrl ?? null, pageTitle: page.proof?.pageTitle ?? null, searchedName: listing.name, searchedPlace: null, startedAt: page.proof?.startedAt ?? startedAt, finishedAt: page.proof?.finishedAt ?? Date.now(), answer: page.proof?.answer ?? null, httpStatus: page.proof?.httpStatus ?? null, browser: page.proof?.browser ?? null }
  /** `keep`: the page may be about them, so its text and picture are proof. A stranger's page leaves only that it was opened. */
  const record = (outcome: string, keep: boolean) =>
    store.addSearchAttempt(userId, { scanId, siteId: site.id, listingId: listing.id, label: keep ? listing.name : '', outcome, notes: '', screenshot: keep ? page.screenshot : null, ...(keep ? { page: { lines: page.lines, textHash: page.textHash } } : {}), proof: keep ? proof : { ...proof, pageTitle: null, answer: null } })
  if (page.outcome !== 'read') {
    const id = await record(page.outcome, true)
    const away = page.outcome === 'captcha_failed' ? 'human_check' : page.outcome === 'blocked' ? 'refused' : 'unreadable'
    return { status: 'failed', outcome: away, evidence: { kind: 'attempt', id }, detail: { said: away === 'unreadable' ? 'its page could not be read' : 'the site turned our browser away from its page' } satisfies JobDetail }
  }
  const text = page.lines.map((l) => l.text).join('\n')
  const moved = !proof.finalUrl || !samePage(proof.finalUrl, listing.listingUrl)
  const drop = async (outcome: string, said: string): Promise<IntentResult> => {
    const id = await record('read', false)
    await store.dropUnanswered(userId, [listing.id])
    return { status: 'done', outcome, evidence: { kind: 'attempt', id }, detail: { said } satisfies JobDetail }
  }
  if (listingPageState(text, names, site, moved) === 'gone' || pageIsAway(proof.httpStatus, text, names)) return drop('not_there_now', 'the page says there is no such listing any more')

  const cfg = deps.env.investigator
  const spent = await spentOn(deps, c)
  const model = readConfig(deps.env.raw).investigatorModel
  const may = !c.round.plain && !!deps.harness && spent.lead < cfg.leadUsd && spent.all < cfg.roundUsd && (await scanMayUseAi(deps, userId, { quiet: true, again: c.round.again.includes(site.id) }))
  const relatives = queryFacts(c).filter((f) => f.kind === 'relative').map((f) => f.text!)
  const checked = await verifyPage({ harness: may ? deps.harness : null, model, maxCostUsd: Math.min(cfg.leadUsd - spent.lead, cfg.roundUsd - spent.all, 0.05), lines: page.lines, names: [c.legalName, ...names], relatives })
  if (checked.costUsd) await store.addSpend(userId, { kind: 'lead', model, usd: checked.costUsd, ref: c.ref, target: `ps:${site.id}`, outcome: 'checked' }).catch((err) => deps.log.error('spend not recorded', { err }))
  const cost = { costUsd: checked.costUsd }
  /** Two readings of the page do not agree: nothing is deleted on one of them. It stays, unclear, for the person to say. */
  const disputed = async (): Promise<IntentResult> => {
    const id = await record('read', true)
    if (listing.verdict === 'match') await store.saveVerdict(userId, listing.id, { verdict: 'possible', score: listing.score ?? 0, reasons: ['Two readings of its own page do not agree.'], facts: listing.facts ?? [], missing: [{ kind: 'answer', from: 'person' }], uses: [], readAt: c.now })
    return { status: 'done', outcome: 'still_unclear', evidence: { kind: 'attempt', id }, ...cost, detail: { said: `the checker says the page of {L:${listing.id}} is not about them, but it names them, so it stays unclear` } satisfies JobDetail }
  }
  if (!checked.candidate) {
    if (checked.why === 'disputed') return disputed()
    if (checked.why === 'other_person') return { ...(await drop('settled_no', 'the page is about somebody with another name')), ...cost }
    if (listing.engine) return { ...(await drop('not_a_listing', checked.why === 'several_people' ? 'the page is a list of several people, not a listing' : 'the page does not show the name')), ...cost }
    const id = await record('read', true)
    return { status: 'done', outcome: 'page_says_little', evidence: { kind: 'attempt', id }, ...cost, detail: { said: `the page of {L:${listing.id}} was read and does not say whom it is about` } satisfies JobDetail }
  }
  const now = checked.candidate
  const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])]
  // What the site's own results already showed counts too. What only an engine showed does not.
  const shown: SearchCandidate = {
    listingUrl: listing.listingUrl,
    name: now.name,
    age: now.age ?? (listing.engine ? null : listing.age),
    locations: listing.engine ? now.locations : union(listing.locations, now.locations),
    relatives: listing.engine ? now.relatives : union(listing.relatives, now.relatives),
    phones: listing.engine ? (now.phones ?? []) : union(listing.phones, now.phones ?? []),
    screenshot: page.screenshot,
  }
  const judge = judgeFor(deps, c)
  const { judgement } = judge.of(site, listing.listingUrl, shown)
  if (judgement.verdict === 'no' && checked.by === 'model') {
    // A listing falls, sure match or not, only when plain code reads the same on the page. Otherwise the person says whether it is them.
    const { candidate } = await verifyPage({ harness: null, model, maxCostUsd: 0, lines: page.lines, names: [c.legalName, ...names], relatives })
    if (!candidate || judge.of(site, listing.listingUrl, { ...shown, name: candidate.name, age: candidate.age, locations: candidate.locations, relatives: candidate.relatives, phones: candidate.phones ?? [] }).judgement.verdict !== 'no') return disputed()
  }
  if (judgement.verdict === 'no') return { ...(await drop('settled_no', `the page rules it out (${judgement.facts.filter((f) => f.effect === 'conflicts').map((f) => f.kind).join(', ') || 'nothing on it fits'})`)), ...cost }
  const attemptId = await record('read', true)
  const p = await place(deps, c, judge, site, shown, { quotes: checked.quotes, otherNames: checked.otherNames, attemptId, pageHash: page.textHash })
  const verdict = p?.judgement.verdict ?? 'no'
  const lacks = p?.judgement.missing.map((m) => m.kind).join(', ')
  return { status: 'done', outcome: verdict === 'match' ? 'settled_yes' : 'still_unclear', evidence: { kind: 'attempt', id: attemptId }, ...cost, detail: { said: verdict === 'match' ? `{L:${listing.id}} is a sure match now` : `{L:${listing.id}} is still unclear, missing: ${lacks || 'nothing more to read'}` } satisfies JobDetail }
}

/** Put one "Is this you?" question to the person. The words come from a template. */
async function askPerson(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const listing = c.listings.find((l) => l.id === job.listingId)
  const site = getSite(job.siteId!)!
  if (!listing || listing.status !== 'found' || listing.approved || listing.ruledOut || (listing.taskId && c.openTasks.has(listing.taskId))) return { status: 'failed', outcome: 'answered_meanwhile' }
  const id = await askIsThisYou(deps, c.userId, site, listing, await deps.store.peopleSearchMode(c.userId))
  return { status: 'done', outcome: 'asked', evidence: { kind: 'task', id }, detail: { said: `the person was asked about {L:${listing.id}}` } satisfies JobDetail }
}

/** One query, asked of the first engine that lets us in and answers what was asked. */
async function webSearch(deps: Deps, job: ClaimedIntent, c: CaseFile): Promise<IntentResult> {
  const { store } = deps
  const { userId, scanId } = c
  const { web } = deps.env.investigator
  const facts = queryFacts(c)
  if (c.web.standing !== 'on') return { status: 'failed', outcome: 'web_off' }
  if (!deps.browser.webSearch || !job.query) return { status: 'failed', outcome: 'our_side' }
  const made = composeWebQuery(job.query, facts, queryable(), { commonName: nameIsCommon(c.legalName), now: c.now })
  if (!made.ok) return { status: 'failed', outcome: 'fact_withdrawn' }
  const name = facts.find((f) => f.id === job.query!.name)!
  if (name.standing === 'lead' && !(await allowOtherNames(deps, userId, [name.text!])).ok) return { status: 'failed', outcome: 'name_not_allowed' }
  let left = web.perRound - c.web.used
  if (left <= 0) return { status: 'failed', outcome: 'web_used_up' }

  // Whatever way this query came up: they are told before the first one goes out.
  await tellAboutWebSearch(deps, userId)
  const people = { names: facts.filter((f) => f.kind === 'name').map((f) => f.text!), relatives: facts.filter((f) => f.kind === 'relative').map((f) => f.text!) }
  const told: string[] = []
  let answer: { res: WebSearchResult; attemptId: string; read: Read[] } | null = null
  let lastAttempt: string | undefined
  let turnedAway = 0
  const open = new Set(c.web.engines.filter((e) => e.ready).map((e) => e.id))
  while (left > 0 && open.size) {
    // Spaced out, over everybody's searches: an engine is a guest house, not a warehouse. The one that was not asked just now goes first, one
    // that said "too many" pauses, and one that wants to see a person rests.
    const turn = engineTurns([...open], await store.webSearches(Date.now() - ENGINE_REST_MS), { now: Date.now(), gapMs: web.gapSeconds * 1000 })[0]!
    const engine = turn.engine as WebEngine
    const wait = turn.readyAt - Date.now()
    if (wait > 0) {
      if (wait > ENGINE_PAUSE_MS) break
      if (!lastAttempt) return { status: 'put_back', outcome: 'spaced_out', retryAt: turn.readyAt }
      // The pause between two questions is waited out here. A longer one is not: the next query comes to that engine by itself.
      if (turn.rests) break
      await new Promise((r) => setTimeout(r, wait))
    }
    open.delete(engine)
    // The person may have said no since the job began, also while it waited: asked before every engine, and once more in its line.
    const mayAsk = async () => (await webStanding(deps, userId)) === 'on' && (await stillWanted(deps, job))
    if (!(await mayAsk())) return calledOff()
    left--
    const startedAt = Date.now()
    const res = await deps.browser.webSearch({ query: made.query.text, engine, names: people.names.slice(0, 6) }, { ready: mayAsk }).catch(noAnswer(deps, job))
    if (!res || res.reason) {
      if (res) deps.log.warn('the browser service failed a web search', { engine, why: res.why ?? null, reason: res.reason })
      if (job.attempts < OUR_TRIES && !lastAttempt) return { status: 'retry', outcome: 'our_side', retryAt: Date.now() + OUR_WAIT_MS }
      told.push(`${engine}: our own browser was down`)
      continue
    }
    const read = res.outcome === 'read' ? readAll(res, people) : []
    const fits = res.outcome === 'read' && pageFits(read.map((r) => ({ about: r.read.about, siteId: r.site?.id ?? null })), job.query.sites)
    const outcome = res.outcome === 'read' ? (fits ? 'found' : 'none') : res.outcome
    lastAttempt = await store.addSearchAttempt(userId, {
      scanId, siteId: `web-${engine}`, label: made.query.text, outcome, notes: res.outcome === 'read' && !fits ? 'Nothing on the page fits the query.' : '', screenshot: res.screenshot,
      ...(res.results.length ? { page: { lines: res.results.map((r) => ({ text: `${r.title}\n${r.url ?? ''}\n${r.snippet}`, kind: 'main' as const })), textHash: res.textHash } } : {}),
      proof: { startUrl: res.proof?.startUrl ?? '', finalUrl: res.proof?.finalUrl ?? null, pageTitle: res.proof?.pageTitle ?? null, searchedName: made.query.name, nameSent: true, searchedPlace: made.query.place, startedAt: res.proof?.startedAt ?? startedAt, finishedAt: res.proof?.finishedAt ?? Date.now(), answer: res.proof?.answer ?? null, httpStatus: res.proof?.httpStatus ?? null, browser: res.proof?.browser ?? null },
    })
    if (res.outcome === 'captcha_failed' || res.outcome === 'blocked') {
      turnedAway++
      told.push(`${WEB_ENGINE_NAMES[engine]} ${res.outcome === 'captcha_failed' ? 'asked for a human check and rests for this round' : res.proof?.httpStatus === 429 ? 'was asked too often and pauses' : 'refused and rests for this round'}`)
      continue
    }
    if (res.outcome === 'failed') {
      told.push(`${WEB_ENGINE_NAMES[engine]}'s page could not be read`)
      continue
    }
    if (!fits && res.outcome === 'read') {
      // It answered something else. Its page counts for nothing, and the next engine is asked.
      told.push(`${WEB_ENGINE_NAMES[engine]} showed ${count(res.results.length, 'result')}, none of them about this`)
      continue
    }
    answer = { res, attemptId: lastAttempt, read }
    break
  }
  const evidence = lastAttempt ? { evidence: { kind: 'attempt' as const, id: answer?.attemptId ?? lastAttempt } } : {}
  if (!answer || answer.res.outcome === 'none') {
    const nothing = !!answer || told.some((t) => t.includes('none of them'))
    const said = [...told, ...(answer ? [`${WEB_ENGINE_NAMES[answer.res.engine as keyof typeof WEB_ENGINE_NAMES]} found nothing for this query`] : [])].join('. ')
    if (nothing && lastAttempt) return { status: 'done', outcome: 'none', ...evidence, detail: { said } satisfies JobDetail }
    return { status: 'failed', outcome: turnedAway || !lastAttempt ? 'engines_rest' : 'unreadable', ...evidence, detail: { said: said || 'no engine could be asked' } satisfies JobDetail }
  }
  return { status: 'done', outcome: 'found', ...evidence, detail: await useResults(deps, c, answer, made.query.text, told, people) }
}

interface Read {
  result: WebResult
  site: PeopleSearchSite | null
  read: ReturnType<typeof readResult>
}
const readAll = (res: WebSearchResult, people: { names: readonly string[]; relatives: readonly string[] }): Read[] => res.results.map((result) => ({ result, site: siteOfHost(result.host), read: readResult(result, people) }))

/** Turns what an engine showed into leads: listings on sites we know, and domains of sites we do not. */
async function useResults(deps: Deps, c: CaseFile, answer: { res: WebSearchResult; read: Read[] }, query: string, told: readonly string[], people: { names: readonly string[]; relatives: readonly string[] }): Promise<JobDetail> {
  const { store } = deps
  const { userId, scanId } = c
  const engine = WEB_ENGINE_NAMES[answer.res.engine as keyof typeof WEB_ENGINE_NAMES]
  const judge = judgeFor(deps, c)
  const closed = closedSites(c)
  const said: string[] = [...told, `${engine} showed ${count(answer.read.length, 'result')}`]
  const others: SetAside[] = []
  const unknown = new Set<string>()
  for (const { result, site, read } of answer.read) {
    if (read.about === 'other') continue
    if (!site) {
      const domain = read.peopleSearch ? unknownSiteDomain(result.host, [...people.names, ...people.relatives]) : null
      if (domain) unknown.add(domain)
      continue
    }
    const where = `${site.id}${closed.has(site.id) ? ' (closed to us)' : ''}`
    if (read.about === 'list' || !read.candidate) {
      said.push(`${where}: a page listing several people of that name`)
      continue
    }
    // An address the engine only prints may be simplified. We can try it where we are let in; nobody is sent to a guess.
    const sure = result.quality === 'exact' || result.quality === 'resolved' || (result.quality === 'display' && !closed.has(site.id))
    if (!result.url || !sure || !onSite(result.url, site)) {
      const v = matchListing({ legalName: c.legalName, city: c.city, region: c.region, relatives: [...people.relatives] }, read.candidate, { now: c.now, searchResultOnly: true }).verdict
      said.push(`${where}: one person of that name, ${v === 'no' ? 'not fitting' : 'may fit'}, but the engine cut the address off`)
      continue
    }
    const shown: SearchCandidate = { ...read.candidate, phones: [], listingUrl: result.url, screenshot: result.screenshot }
    const p = await place(deps, c, judge, site, shown, { engine })
    if (!p) {
      others.push(setAside(site, shown, engine))
      said.push(`${where}: one person of that name, not fitting so far`)
      continue
    }
    // What the engine showed about this one listing, alone: its words, its picture, when and for which query.
    await store.addSearchAttempt(userId, {
      scanId, siteId: site.id, listingId: p.listing.id, label: query, outcome: 'shown', notes: engine, screenshot: result.screenshot,
      page: { lines: [result.title, result.url, result.snippet].filter(Boolean).map((text) => ({ text, kind: 'main' as const })), textHash: createHash('sha256').update(`${result.title}\n${result.url}\n${result.snippet}`).digest('hex') },
      proof: { startUrl: answer.res.proof?.startUrl ?? '', finalUrl: answer.res.proof?.finalUrl ?? null, pageTitle: null, searchedName: p.listing.name, searchedPlace: null, startedAt: answer.res.proof?.startedAt ?? c.now, finishedAt: answer.res.proof?.finishedAt ?? c.now, answer: null, browser: answer.res.proof?.browser ?? null },
    })
    said.push(`${where}: {L:${p.listing.id}} ${p.created ? 'is new' : 'was known already'}`)
  }
  if (unknown.size) {
    await store.noteUnknownSites([...unknown])
    said.push(`sites we do not know, noted for staff, nothing more to do there: ${[...unknown].slice(0, 6).join(', ')}`)
  }
  return { said: said.slice(0, 16).join('. '), others: others.slice(0, MAX_LISTINGS) }
}

// ───────────── switched off ─────────────

/** The investigator was switched off for everybody: rounds that were open end here, or their scans would show as running for ever. */
export async function endOpenRounds(deps: Deps): Promise<number> {
  const open = await deps.store.runningRounds()
  for (const r of open) await endStopped(deps, r)
  if (open.length) deps.log.info('open rounds ended: the investigator is off', { rounds: open.length })
  // Steps toward removals too. Whoever ran one is gone with the last process: what may have been sent is written on its
  // listing, and today's flow, which goes by the listings, takes over from there.
  await deps.store.stopAllIntents('switched_off', { workersGone: true })
  await noteMayHaveSent(deps, await deps.store.recoverIntents())
  return open.length
}

async function endStopped(deps: Deps, { userId, scanId, round }: { userId: string; scanId: string; round: RoundState }): Promise<void> {
  const goal = (await deps.store.intentOutlines(userId, { statuses: ['open'], limit: 20 })).find((i) => i.kind === 'find_listings')
  if (goal) await deps.store.closeGoal(userId, goal.id, { status: 'dropped', outcome: 'switched_off' })
  await deps.store.forgetWebPages(userId, scanId)
  await deps.store.forgetDetails(userId, round.since)
  await deps.store.updateScan(userId, scanId, { status: 'failed', finishedAt: Date.now(), round: { ...round, ended: 'stopped' } })
}

/** How long the stop waits for a lead that is choosing its next steps. It is told to end before the next one. */
const LEAD_WAIT_MS = 5_000

/**
 * The operator stops it for everybody at once, also for accounts on INVESTIGATOR_ALLOW, while the service runs (ops-cli.ts). The switch comes
 * first: from then on no step begins, in any process. What waits is called off. A form that is in the browser already ends by itself and
 * writes down how; nothing that has not gone out goes out. Then today's flow takes the open removals over.
 * `left`: rounds whose lead was still busy. They end with its next step.
 */
export async function stopInvestigator(deps: Deps, reason = ''): Promise<{ rounds: number; left: number; called: number; running: number }> {
  const { store, log } = deps
  await store.setOpsState(INVESTIGATOR_STOP_STATE, { on: true, reason: reason.slice(0, 200), at: Date.now() })
  log.warn('the investigator is stopped for everybody', { reason: reason.slice(0, 200) })
  const { stopped: called, asked: running } = await store.stopAllIntents('switched_off')
  const open = await store.runningRounds()
  let left = 0
  for (const { userId, scanId } of open) {
    const end = async () => {
      const r = (await store.runningRounds()).find((x) => x.scanId === scanId)
      if (r) await endStopped(deps, r)
    }
    const until = Date.now() + LEAD_WAIT_MS
    let done = await withLock(deps, `sepia-lead:${userId}`, end)
    while (!done && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 250))
      done = await withLock(deps, `sepia-lead:${userId}`, end)
    }
    if (done) continue
    left++
    await deps.jobs.enqueueLead(userId)
  }
  for (const userId of await store.removalsUnderWay()) await wakeAgentIfDue(deps, userId)
  return { rounds: open.length - left, left, called, running }
}

/** Lets it go again, for whom the settings say. Open removals go on in the case; a new round opens on its day. Returns how many were woken. */
export async function startInvestigator(deps: Deps): Promise<number> {
  await deps.store.setOpsState(INVESTIGATOR_STOP_STATE, { on: false, reason: '', at: Date.now() })
  deps.log.warn('the investigator may work again')
  let woken = 0
  for (const userId of await deps.store.removalsUnderWay()) {
    if ((await investigatorFor(deps, userId)) !== 'on') continue
    await deps.jobs.enqueueLead(userId)
    woken++
  }
  return woken
}

// ───────────── every minute ─────────────

/** When everybody's removals were last looked through, per process. */
const swept = new WeakMap<object, number>()

/** Jobs whose worker died, jobs whose time came, rounds nobody woke, and removals whose day has come. */
export async function caseTick(deps: Deps, now = Date.now()): Promise<void> {
  const { store } = deps
  const lost = await store.recoverIntents()
  if (lost.length) deps.log.warn('case jobs lost their worker', { jobs: lost.length, mayHaveSent: lost.filter((l) => l.mayHaveSent).length })
  await noteMayHaveSent(deps, lost)
  const wake = new Set(lost.map((l) => l.userId))
  if (now - (swept.get(deps.db) ?? 0) >= SWEEP_MS) {
    swept.set(deps.db, now)
    for (const id of await store.removalsUnderWay()) if ((await investigatorFor(deps, id)) === 'on') wake.add(id)
    // Those who turned search engines on at a bad moment, such as while a round was ending.
    const { web } = deps.env.investigator
    if (web.on) for (const id of await store.usersWithEvent(WEB_ON_AGAIN, now - WEB_LATE_MS, now)) if ((await investigatorFor(deps, id)) === 'on') await webFollowUp(deps, id)
  }
  let waiting = 0
  for (const { userId, round } of await store.runningRounds()) {
    const live = await store.intentOutlines(userId, { statuses: ['queued', 'running'] })
    waiting += live.filter((j) => j.status === 'queued' && j.runAfter <= now).length
    if (!live.filter((j) => !j.goal).length || now - round.lastWakeAt > 15 * MINUTE) wake.add(userId)
  }
  for (const userId of wake) await deps.jobs.enqueueLead(userId)
  // One at least: a step that was put off may be due today, and an idle worker finds out for itself.
  await deps.jobs.nudgeCaseWork(Math.min(Math.max(1, waiting), deps.env.investigator.workers))
}
